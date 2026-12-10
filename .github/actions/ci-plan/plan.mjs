// The CI plan for a plugin repo: what its CI runs for an event, so
// spend drops without losing coverage.
//
//   pull_request       the PR matrix. A docs-only PR keeps every job (the
//                      required checks need their names) but skips their work.
//   push to main       lint and the most-common stack only: the PR ran every
//                      version on the same code.
//   schedule           the full nightly, only if main changed since the last
//                      successful nightly, and weekly regardless (new WordPress
//                      and PHP releases, upstream breakage).
//   workflow_dispatch  the full nightly.
//
// As a script (the ci-plan action): reads the event from the environment,
// asks GitHub for the PR's files or the last successful nightly, and writes
// mode, docs-only, github-changed and reason to $GITHUB_OUTPUT. When the API
// can't be read it picks the plan that runs more, never less.

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DOCS = [ /\.md$/i, /^docs\//, /^research\// ];

/** True when every changed file is Markdown, docs/ or research/. */
export function docsOnly( files ) {
	return files.length > 0 && files.every( ( f ) => DOCS.some( ( re ) => re.test( f ) ) );
}

/**
 * @param {object}      args
 * @param {string}      args.event          github.event_name.
 * @param {string[]}    [args.files]        A PR's changed files.
 * @param {number}      [args.weekday]      Today, UTC: 0 Sunday … 6 Saturday.
 * @param {number}      [args.weeklyDay]    The day the full nightly always runs.
 * @param {string}      [args.sha]          The commit this run is for.
 * @param {string|null} [args.lastNightlySha] The last successful nightly's commit.
 * @return {{mode: string, docs_only: boolean, github_changed: boolean, reason: string}}
 */
export function planFor( { event, files = [], weekday, weeklyDay = 1, sha, lastNightlySha = null } ) {
	if ( event === 'pull_request' ) {
		const docs = docsOnly( files );
		return {
			mode: 'pr',
			docs_only: docs,
			github_changed: files.some( ( f ) => f.startsWith( '.github/' ) ),
			reason: docs ? 'pull request, docs only' : 'pull request',
		};
	}
	const plan = ( mode, reason ) => ( { mode, docs_only: false, github_changed: true, reason } );
	if ( event === 'push' ) {
		return plan( 'push', 'push to main' );
	}
	if ( event === 'schedule' ) {
		if ( weekday === weeklyDay ) {
			return plan( 'nightly', 'weekly full run' );
		}
		if ( lastNightlySha && sha === lastNightlySha ) {
			return plan( 'skip', `main unchanged since the last successful nightly (${ lastNightlySha })` );
		}
		return plan( 'nightly', lastNightlySha
			? `main changed since the last successful nightly (${ lastNightlySha })`
			: 'no successful nightly found' );
	}
	return plan( 'nightly', `${ event }: full run` );
}

// ---- Script ----

async function api( path ) {
	const res = await fetch( `${ process.env.GITHUB_API_URL || 'https://api.github.com' }${ path }`, {
		headers: {
			authorization: `Bearer ${ process.env.GITHUB_TOKEN }`,
			accept: 'application/vnd.github+json',
			'x-github-api-version': '2022-11-28',
		},
	} );
	if ( ! res.ok ) {
		throw new Error( `${ path }: ${ res.status } ${ res.statusText }` );
	}
	return res.json();
}

async function prFiles( repo, number ) {
	const files = [];
	// The API lists at most 3,000 files; a PR that big is never docs-only.
	for ( let page = 1; page <= 30; page++ ) {
		const batch = await api( `/repos/${ repo }/pulls/${ number }/files?per_page=100&page=${ page }` );
		files.push( ...batch.map( ( f ) => f.filename ), ...batch.filter( ( f ) => f.previous_filename ).map( ( f ) => f.previous_filename ) );
		if ( batch.length < 100 ) {
			return files;
		}
	}
	return [ ...files, '(more than 3,000 files)' ];
}

async function lastNightly( repo, workflowRef, branch ) {
	// GITHUB_WORKFLOW_REF: owner/repo/.github/workflows/ci.yml@refs/heads/main
	const file = /\/\.github\/workflows\/([^@/]+)@/.exec( workflowRef )?.[ 1 ];
	if ( ! file ) {
		throw new Error( `can't read the workflow file from "${ workflowRef }"` );
	}
	const { workflow_runs: runs } = await api( `/repos/${ repo }/actions/workflows/${ file }/runs?event=schedule&status=success&branch=${ encodeURIComponent( branch ) }&per_page=1` );
	return runs[ 0 ]?.head_sha ?? null;
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	const env = process.env;
	const event = env.EVENT;
	const args = { event, sha: env.SHA, weekday: new Date().getUTCDay(), weeklyDay: Number( env.WEEKLY_DAY || 1 ) };
	try {
		if ( event === 'pull_request' ) {
			args.files = await prFiles( env.REPO, env.PR_NUMBER );
		}
		if ( event === 'schedule' ) {
			args.lastNightlySha = await lastNightly( env.REPO, env.WORKFLOW_REF, env.DEFAULT_BRANCH );
		}
	} catch ( e ) {
		// Fail open towards coverage: no file list is not docs-only, and no
		// last nightly runs the nightly.
		console.log( `::warning::CI plan: ${ e.message }; running the full plan for this event.` );
	}
	const plan = planFor( args );
	console.log( `CI plan: ${ plan.mode }${ plan.docs_only ? ', docs only' : '' }${ plan.github_changed ? ', .github changed' : '' } (${ plan.reason })` );
	appendFileSync( env.GITHUB_OUTPUT, [
		`mode=${ plan.mode }`,
		`docs-only=${ plan.docs_only }`,
		`github-changed=${ plan.github_changed }`,
		`reason=${ plan.reason }`,
	].join( '\n' ) + '\n' );
	if ( env.GITHUB_STEP_SUMMARY ) {
		appendFileSync( env.GITHUB_STEP_SUMMARY, `CI plan: **${ plan.mode }**${ plan.docs_only ? ', docs only' : '' }. ${ plan.reason }.\n` );
	}
}
