// The risk gate for this repo. Everything here runs in other repos' CI, so
// every change is high risk: a pull request passes only once `mike-approved`
// was last added by an approver (APPROVERS, comma-separated logins).
// `needs-human` keeps the gate closed until an approver removes it.
//
// risk-gate.yml runs this file as it is on the PR's base commit, never the
// PR's own copy, so a PR cannot change the rules it is judged by.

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
 * @return {{ok: boolean, message: string}}
 */
export function decide( { labels, events, approvers } ) {
	const needsHuman = lastChange( events, 'needs-human' );
	if ( labels.includes( 'needs-human' ) || ( needsHuman?.event === 'unlabeled' && ! approvers.includes( needsHuman.actor?.login ) ) ) {
		return { ok: false, message: 'needs-human: waiting for an approver to remove it.' };
	}
	if ( ! labels.includes( APPROVAL ) ) {
		return { ok: false, message: `High risk (every change to this repo): waiting for ${ approvers.join( ' or ' ) } (label ${ APPROVAL }).` };
	}
	const added = lastChange( events, APPROVAL );
	const actor = added?.event === 'labeled' ? added.actor?.login : null;
	if ( ! approvers.includes( actor ) ) {
		return { ok: false, message: `${ APPROVAL } was added by '${ actor }', not ${ approvers.join( ' or ' ) }.` };
	}
	return { ok: true, message: `Approved by ${ actor }.` };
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
	if ( GITHUB_STEP_SUMMARY ) {
		const { appendFileSync } = await import( 'node:fs' );
		appendFileSync( GITHUB_STEP_SUMMARY, `### Risk tier: high\n\n${ r.message }\n` );
	}
	if ( r.ok ) {
		console.log( r.message );
	} else {
		console.log( `::error::${ r.message }` );
		process.exitCode = 1;
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
