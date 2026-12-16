// The last job of a plugin repo's review.yml (factory#305, #328): posts the reviewer's verdict with
// the performant-reviewer app's token. The only job that holds that key. It
// never runs the PR's code or the model: it reads verdict.json (the review
// job's output, treated as data) and acts on its one enum field.
//
//   medium + good        -> a "Lead review" comment, then `lead-approved`
//   high   + good        -> a "Lead review (for Mike)" comment; Mike approves
//   not-good             -> the comment only (what to change)
//   needs-human          -> the comment, then `needs-human`
//
// Env: GH_TOKEN (the reviewer app's), REPO, PR, SHA (the head the review saw),
// TIER, VERDICT (path to verdict.json).

export const VERDICTS = Object.freeze( [ 'good', 'not-good', 'needs-human' ] );
const MAX_BODY = 60000;

// Pulls the verdict out of the model's final message: the last ```json block.
export function parseVerdict( text ) {
	const blocks = [ ...String( text ?? '' ).matchAll( /```json\s*\n([\s\S]*?)\n```/g ) ];
	if ( ! blocks.length ) {
		throw new Error( 'no ```json verdict block in the review' );
	}
	const v = JSON.parse( blocks[ blocks.length - 1 ][ 1 ] );
	if ( ! VERDICTS.includes( v?.verdict ) ) {
		throw new Error( `verdict must be one of ${ VERDICTS.join( ', ' ) }; got ${ JSON.stringify( v?.verdict ) }` );
	}
	if ( typeof v.body !== 'string' || ! v.body.trim() ) {
		throw new Error( 'the verdict has no review body' );
	}
	return { verdict: v.verdict, body: v.body.trim().slice( 0, MAX_BODY ) };
}

/**
 * What to post for a verdict. High tier is never approved here.
 *
 * @param {{tier: string, verdict: string, body: string, sha: string}} a
 * @return {{body: string, label: string|null}}
 */
export function plan( { tier, verdict, body, sha, merged = false, pr = null, title = '' } ) {
	if ( ! [ 'medium', 'high' ].includes( tier ) ) {
		throw new Error( `tier must be medium or high; got ${ tier }` );
	}
	if ( ! VERDICTS.includes( verdict ) ) {
		throw new Error( `unknown verdict ${ verdict }` );
	}
	const heading = tier === 'high' ? 'Lead: for Mike' : 'Lead: review';
	const outcome = { good: tier === 'high' ? 'Recommend approve.' : 'Good: approved.', 'not-good': 'Not good: changes needed.', 'needs-human': 'Needs a direction call: Mike decides.' }[ verdict ];
	let label = null;
	if ( verdict === 'needs-human' ) {
		label = 'needs-human';
	} else if ( verdict === 'good' && tier === 'medium' ) {
		label = 'lead-approved';
	} else if ( verdict === 'not-good' ) {
		// factory#412: the picker resumes a PR with this label before any new issue
		// and removes it as it does; nothing else brings a "changes" verdict back.
		label = CHANGES;
	}
	const note = '<sub>Per-PR review by the performant-reviewer app (factory#305). It reads the diff; it doesn\'t run the code.</sub>';
	// After a merge (factory DECISIONS row 111) no label can send the PR back:
	// what the review found becomes an issue the planner turns into work.
	if ( merged ) {
		const found = verdict !== 'good';
		return {
			body: `**Lead: review after merge** at ${ sha.slice( 0, 7 ) }. ${ found ? `${ outcome } Filed as an issue.` : 'Good.' }\n\n${ body }\n\n${ note }`,
			label: null,
			issue: found ? {
				title: `Review finding on #${ pr }: ${ title }`.slice( 0, 240 ),
				body: `The review of #${ pr }, made after it merged (factory DECISIONS row 111), found this at ${ sha.slice( 0, 7 ) }. ${ outcome }\n\n${ body }\n\n${ note }`,
				labels: [ 'agent-filed', 'review-finding' ],
			} : null,
		};
	}
	return {
		body: `**${ heading }** at ${ sha.slice( 0, 7 ) }. ${ outcome }\n\n${ body }\n\n${ note }`,
		label,
		issue: null,
	};
}

export const CHANGES = 'changes-requested';

/** Create a repo label if it is missing (422 = exists). */
async function ensureLabel( name, color, description ) {
	try {
		await gh( 'POST', 'labels', { name, color, description } );
	} catch ( e ) {
		if ( ! /422/.test( String( e.message ) ) ) {
			throw e;
		}
	}
}

async function gh( method, path, body ) {
	const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/${ path }`, {
		method,
		headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
		body: body ? JSON.stringify( body ) : undefined,
	} );
	if ( ! res.ok ) {
		throw new Error( `${ method } ${ path }: ${ res.status } ${ await res.text() }` );
	}
	return res.json();
}

async function main() {
	const { PR, SHA, TIER, VERDICT } = process.env;
	const { readFileSync } = await import( 'node:fs' );
	const v = parseVerdict( readFileSync( VERDICT, 'utf8' ) );
	// The head must still be the one reviewed: a push since means a new review.
	const pr = await gh( 'GET', `pulls/${ PR }` );
	const merged = Boolean( pr.merged_at );
	if ( ( pr.state !== 'open' && ! merged ) || pr.head.sha !== SHA ) {
		console.log( `PR #${ PR } moved on (state ${ pr.state }, head ${ pr.head.sha.slice( 0, 7 ) }, reviewed ${ SHA.slice( 0, 7 ) }): nothing posted.` );
		return;
	}
	const p = plan( { tier: TIER, verdict: v.verdict, body: v.body, sha: SHA, merged, pr: PR, title: pr.title } );
	await gh( 'POST', `pulls/${ PR }/reviews`, { commit_id: SHA, event: 'COMMENT', body: p.body } );
	if ( p.label ) {
		if ( p.label === CHANGES ) {
			await ensureLabel( CHANGES, 'e11d21', 'The reviewer asked for changes; the next developer run on this repo resumes it (factory#412)' );
		}
		await gh( 'POST', `issues/${ PR }/labels`, { labels: [ p.label ] } );
	}
	if ( p.issue ) {
		await ensureLabel( 'agent-filed', 'd4c5f9', 'Filed by an agent; the planner gives it Decisions and ready' );
		await ensureLabel( 'review-finding', 'e99695', 'Found by the review of a merged PR (factory row 111)' );
		const issue = await gh( 'POST', 'issues', p.issue );
		console.log( `Filed #${ issue.number }: ${ p.issue.title }` );
	}
	console.log( `PR #${ PR }: ${ TIER } tier, ${ v.verdict }${ merged ? ', after merge' : '' }${ p.label ? `, added ${ p.label }` : '' }.` );
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
