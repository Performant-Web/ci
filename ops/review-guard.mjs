// The first job of a plugin repo's review.yml (factory#305, #328): decides whether a PR gets the
// per-PR review, before any key is minted or any model starts.
//
// review.yml runs on `workflow_run`, which runs here with secrets even when the
// CI run came from a fork. So only PRs from this repo, by the team or our
// agent, are ever reviewed; everything else is Mike's (AGENTS.md, "Community
// contributions"). It reads the PR through the API and never checks it out.
//
// Env: GH_TOKEN (read-only), REPO, PR (number, may be empty), HEAD_SHA (the CI
// run's head; empty for workflow_dispatch). Writes ok, pr, sha, tier, reason
// to GITHUB_OUTPUT.

export const TEAM = Object.freeze( [ 'OWNER', 'MEMBER', 'COLLABORATOR' ] );
export const AGENT_BOT = 'performant-agent[bot]';
// author_association is relative to the asking token: the workflow's own
// GITHUB_TOKEN is not an org member, so a private membership shows as
// CONTRIBUTOR. The team by login, too (TEAM_LOGINS, comma-separated).
export const TEAM_LOGINS = Object.freeze( ( process.env.TEAM_LOGINS || 'Mike-pw' ).split( ',' ).map( ( s ) => s.trim() ).filter( Boolean ) );
// This workflow's own jobs, ci.yml's dispatching job and the gate's job never
// count as CI; the gate's verdict is a commit status, read by the merge box.
const OWN = /^(?:guard|review|post|request-review|re-run risk-gate|risk-gate(?: \(decide\))?)$/;
export const RETRY = /^(?:CI still running|no CI on the head yet)/;
const BAD = [ 'failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale' ];

/**
 * @param {object}   a
 * @param {object}   a.pr        GET pulls/<n>.
 * @param {string}   a.repo      owner/name of this repo.
 * @param {string}   a.headSha   The CI run's head SHA ('' for a manual run).
 * @param {object[]} a.checks    Check runs on the PR's head.
 * @param {object[]} a.reviews   The PR's reviews.
 * @param {string}   a.reviewer  The reviewer app's bot login.
 * @param {string}   [a.sameDiffAs] An earlier head the reviewer reviewed whose diff is this head's (main finds it with diffKey).
 * @return {{ok: boolean, reason: string, tier?: string}}
 */
export function eligible( { pr, repo, headSha, checks, reviews = [], reviewer, sameDiffAs = '' } ) {
	// A merged PR is reviewed too (factory DECISIONS row 111: before a plugin's
	// first release a medium PR merges on green and the review follows).
	if ( ! pr || ( pr.state !== 'open' && ! pr.merged_at ) ) {
		return { ok: false, reason: 'not an open or merged PR' };
	}
	if ( pr.head?.repo?.full_name !== repo ) {
		return { ok: false, reason: `from ${ pr.head?.repo?.full_name ?? 'a deleted fork' }, not ${ repo }: Mike reviews outside PRs` };
	}
	const login = pr.user?.login;
	// Dependabot's PRs are medium (factory rows 65, 85) and nobody else reviews them in the plugin repos (round 5, factory#402).
	if ( ! TEAM.includes( pr.author_association ) && login !== AGENT_BOT && login !== 'dependabot[bot]' && ! TEAM_LOGINS.includes( login ) ) {
		return { ok: false, reason: `author ${ login } (${ pr.author_association }) is not the team or our agent` };
	}
	if ( pr.draft ) {
		return { ok: false, reason: 'draft' };
	}
	if ( headSha && pr.head.sha !== headSha ) {
		return { ok: false, reason: `CI ran on ${ headSha.slice( 0, 7 ) }, but the head is now ${ pr.head.sha.slice( 0, 7 ) }` };
	}
	const labels = ( pr.labels ?? [] ).map( ( l ) => l.name );
	if ( labels.includes( 'needs-human' ) ) {
		return { ok: false, reason: 'needs-human: Mike decides' };
	}
	// Mike's label settles the PR; a review would change nothing (lead 12-15).
	if ( labels.includes( 'mike-approved' ) ) {
		return { ok: false, reason: 'mike-approved: Mike has already approved it' };
	}
	if ( labels.includes( 'risk:low' ) && ! labels.includes( 'risk:medium' ) && ! labels.includes( 'risk:high' ) ) {
		return { ok: false, reason: 'low risk: no review needed' };
	}
	const ci = checks.filter( ( c ) => ! OWN.test( c.name ) );
	if ( ! ci.length ) {
		return { ok: false, reason: 'no CI on the head yet' };
	}
	// A check run that already has a conclusion is finished, whatever its status
	// says: GitHub leaves some `in_progress` with `success` (activity-log#78 sat
	// 14 h on one; Fable as Operator, 12-14).
	const running = ci.filter( ( c ) => c.status !== 'completed' && ! c.conclusion );
	if ( running.length ) {
		return { ok: false, reason: `CI still running: ${ running.map( ( c ) => c.name ).join( ', ' ) }` };
	}
	const failed = ci.filter( ( c ) => BAD.includes( c.conclusion ) );
	if ( failed.length ) {
		return { ok: false, reason: `CI failed: ${ failed.map( ( c ) => c.name ).join( ', ' ) }` };
	}
	if ( reviews.some( ( r ) => r.user?.login === reviewer && r.commit_id === pr.head.sha ) ) {
		return { ok: false, reason: 'already reviewed at this head' };
	}
	if ( sameDiffAs ) {
		return { ok: false, reason: `already reviewed this diff at ${ sameDiffAs.slice( 0, 7 ) } (the head moved by a rebase or a merge from main)` };
	}
	return { ok: true, reason: 'ok', tier: labels.includes( 'risk:high' ) ? 'high' : 'medium' };
}

/**
 * A key for what a PR changes, so a head that only moved (a rebase, a merge
 * from main) is known to carry the diff already reviewed: each file's name,
 * status and changed lines, hunk positions left out, in file order. Null when
 * a file has no patch (binary, or too large for the API), so such a diff is
 * always reviewed.
 *
 * @param {object[]} files The `files` of a compare or of pulls/N/files.
 * @return {string|null}
 */
export function diffKey( files ) {
	if ( ! files?.length || files.some( ( f ) => typeof f.patch !== 'string' ) ) {
		return null;
	}
	return files
		.map( ( f ) => `${ f.status } ${ f.filename }\n${ f.patch.split( '\n' ).filter( ( l ) => ! l.startsWith( '@@' ) ).join( '\n' ) }` )
		.sort()
		.join( '\n\0\n' );
}

async function get( path ) {
	const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/${ path }`, {
		headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
	} );
	if ( ! res.ok ) {
		throw new Error( `GET ${ path }: ${ res.status }` );
	}
	return res.json();
}

// The newest earlier head the reviewer reviewed, when its diff against main is
// this head's; '' otherwise. Two compare calls, made only for a PR about to be
// reviewed that the reviewer has seen before. A failed call means review.
async function reviewedSameDiff( pr, reviews, reviewer ) {
	const last = reviews.filter( ( r ) => r.user?.login === reviewer && r.commit_id && r.commit_id !== pr.head.sha ).at( -1 );
	if ( ! last ) {
		return '';
	}
	try {
		const base = encodeURIComponent( pr.base.ref );
		const [ before, now ] = await Promise.all( [
			get( `compare/${ base }...${ last.commit_id }` ),
			get( `compare/${ base }...${ pr.head.sha }` ),
		] );
		const key = diffKey( now.files );
		return key !== null && key === diffKey( before.files ) ? last.commit_id : '';
	} catch ( e ) {
		console.log( `Could not compare with ${ last.commit_id.slice( 0, 7 ) } (${ e.message }): reviewing.` );
		return '';
	}
}

async function main() {
	const { REPO, PR, HEAD_SHA = '', GITHUB_OUTPUT, REVIEWER = 'performant-reviewer[bot]' } = process.env;
	const { appendFileSync } = await import( 'node:fs' );
	const out = ( k, v ) => GITHUB_OUTPUT && appendFileSync( GITHUB_OUTPUT, `${ k }=${ String( v ).replace( /[\r\n]+/g, ' ' ) }\n` );
	let r = { ok: false, reason: 'no PR number given' };
	let pr = null;
	let input = null;
	if ( /^\d+$/.test( PR ?? '' ) ) {
		// Other workflows (dev-check, security, checks) may still be running
		// when ci.yml asks for the review: wait for the head to settle.
		const deadline = Date.now() + Number( process.env.WAIT_MINUTES || 0 ) * 60000;
		for ( ;; ) {
			pr = await get( `pulls/${ PR }` );
			const [ { check_runs: checks }, reviews ] = await Promise.all( [
				get( `commits/${ pr.head.sha }/check-runs?per_page=100` ),
				get( `pulls/${ PR }/reviews?per_page=100` ),
			] );
			input = { pr, repo: REPO, headSha: HEAD_SHA, checks, reviews, reviewer: REVIEWER };
			r = eligible( input );
			if ( ! RETRY.test( r.reason ) || Date.now() > deadline ) {
				break;
			}
			console.log( `${ r.reason }; waiting.` );
			await new Promise( ( done ) => setTimeout( done, 30000 ) );
		}
	}
	if ( r.ok ) {
		r = eligible( { ...input, sameDiffAs: await reviewedSameDiff( pr, input.reviews, REVIEWER ) } );
	}
	console.log( `PR ${ PR || '(none)' }: ${ r.ok ? `review, ${ r.tier } tier` : `skip, ${ r.reason }` }` );
	out( 'ok', r.ok );
	out( 'reason', r.reason );
	if ( r.ok ) {
		out( 'pr', pr.number );
		out( 'sha', pr.head.sha );
		out( 'tier', r.tier );
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
