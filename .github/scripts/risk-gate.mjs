// The risk gate for this repo. Everything here runs in other repos' CI, so
// every change is high risk: a pull request passes only once `mike-approved`
// was last added by an approver (APPROVERS, comma-separated logins).
// `needs-human` keeps the gate closed until an approver removes it.
//
// risk-gate.yml runs this file as it is on the PR's base commit, never the
// PR's own copy, so a PR cannot change the rules it is judged by.
//
// The verdict is posted as the `risk-gate` commit status on the head, which is
// the required check (factory#305, DECISIONS row 82): pending (yellow) while
// the PR waits for its approval, success once approved, failure only for a
// real problem (the label from someone else, needs-human lifted by someone
// else). Pending blocks the merge just as failure does. One status context per
// head means the two gate workflows never leave two verdicts standing.

export const APPROVAL = 'mike-approved';

// The labels decide() reads. No other label can change the decision, so
// risk-gate-labels.yml runs the gate only for these; keep its filter in step
// (risk-gate.test.mjs checks it).
export const GATE_LABELS = Object.freeze( [ APPROVAL, 'needs-human' ] );

// The last labeled/unlabeled event for `name`, or null.
function lastChange( events, name ) {
	const changes = events.filter( ( e ) => ( e.event === 'labeled' || e.event === 'unlabeled' ) && e.label?.name === name );
	return changes.length ? changes[ changes.length - 1 ] : null;
}

/**
 * @param {object}   args
 * @param {string[]} args.labels    The PR's labels now.
 * @param {object[]} args.events    The PR's issue events (labeled / unlabeled, with actor).
 * @param {string[]} args.approvers Logins whose approval counts.
 * @return {{ok: boolean, state: 'success'|'pending'|'failure', message: string}}
 */
export function decide( { labels, events, approvers } ) {
	const who = approvers.join( ' or ' );
	const needsHuman = lastChange( events, 'needs-human' );
	if ( labels.includes( 'needs-human' ) ) {
		return { ok: false, state: 'pending', message: `needs-human: waiting for ${ who } to remove it.` };
	}
	if ( needsHuman?.event === 'unlabeled' && ! approvers.includes( needsHuman.actor?.login ) ) {
		return { ok: false, state: 'failure', message: `needs-human was removed by '${ needsHuman.actor?.login }', not ${ who }.` };
	}
	if ( ! labels.includes( APPROVAL ) ) {
		return { ok: false, state: 'pending', message: `High risk (every change to this repo): waiting for ${ who } (label ${ APPROVAL }).` };
	}
	const added = lastChange( events, APPROVAL );
	const actor = added?.event === 'labeled' ? added.actor?.login : null;
	if ( ! approvers.includes( actor ) ) {
		return { ok: false, state: 'failure', message: `${ APPROVAL } was added by '${ actor }', not ${ who }.` };
	}
	return { ok: true, state: 'success', message: `Approved by ${ actor }.` };
}

// The job fails only for a real problem: waiting is pending, and the pending
// status blocks the merge on its own. Anything unknown fails.
export function exitCode( state ) {
	return state === 'success' || state === 'pending' ? 0 : 1;
}

// The `risk-gate` commit status for a verdict. Only success, pending and
// failure: never neutral or skipped, which required checks treat as passing.
export const CONTEXT = 'risk-gate';
export function statusFor( r, targetUrl ) {
	const state = [ 'success', 'pending' ].includes( r.state ) ? r.state : 'failure';
	const text = String( r.message || state ).replace( /\s+/g, ' ' ).trim();
	return {
		state,
		context: CONTEXT,
		description: text.length > 140 ? `${ text.slice( 0, 139 ) }…` : text,
		...( targetUrl ? { target_url: targetUrl } : {} ),
	};
}

// Posts the status on the head commit. Throws if GitHub refuses, so the job
// fails and the "Deciding…" pending status stays: never a stale success.
async function postStatus( sha, body ) {
	const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/statuses/${ sha }`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
		body: JSON.stringify( body ),
	} );
	if ( ! res.ok ) {
		throw new Error( `POST statuses/${ sha }: ${ res.status } ${ await res.text() }` );
	}
}

async function api( path ) {
	const out = [];
	for ( let page = 1; ; page++ ) {
		const res = await fetch( `https://api.github.com/repos/${ process.env.REPO }/${ path }?per_page=100&page=${ page }`, {
			headers: { Authorization: `Bearer ${ process.env.GH_TOKEN }`, Accept: 'application/vnd.github+json' },
		} );
		if ( ! res.ok ) {
			throw new Error( `GET ${ path }: ${ res.status } ${ await res.text() }` );
		}
		const items = await res.json();
		out.push( ...items );
		if ( items.length < 100 ) {
			return out;
		}
	}
}

async function main() {
	const { PR, APPROVERS, GITHUB_STEP_SUMMARY } = process.env;
	const [ labels, events ] = await Promise.all( [
		api( `issues/${ PR }/labels` ).then( ( l ) => l.map( ( x ) => x.name ) ),
		api( `issues/${ PR }/events` ),
	] );
	const r = decide( { labels, events, approvers: APPROVERS.split( ',' ).map( ( s ) => s.trim() ).filter( Boolean ) } );
	const { appendFileSync } = await import( 'node:fs' );
	if ( GITHUB_STEP_SUMMARY ) {
		appendFileSync( GITHUB_STEP_SUMMARY, `### Risk tier: high\n\n${ r.message }\n` );
	}
	const { HEAD_SHA, GITHUB_SERVER_URL, GITHUB_RUN_ID, RISK_GATE_POSTED } = process.env;
	const status = statusFor( r, GITHUB_RUN_ID ? `${ GITHUB_SERVER_URL || 'https://github.com' }/${ process.env.REPO }/actions/runs/${ GITHUB_RUN_ID }` : '' );
	await postStatus( HEAD_SHA, status );
	if ( RISK_GATE_POSTED ) {
		// Tells the workflow's fallback step that this run posted the verdict.
		appendFileSync( RISK_GATE_POSTED, `${ status.state }\n` );
	}
	console.log( `Posted ${ CONTEXT }: ${ status.state } (${ status.description })` );
	process.exitCode = exitCode( r.state );
	if ( r.state === 'success' ) {
		console.log( r.message );
	} else if ( r.state === 'pending' ) {
		console.log( `::notice::${ r.message }` );
	} else {
		console.log( `::error::${ r.message }` );
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
