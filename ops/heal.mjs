// Heal (alarms.yml, the `heal` job; factory#402 round 5, Mike 12-13: "not
// everything needs an alarm, it might just need to be self healing"). Every
// 30 minutes, on each plugin repo in heal.rules.json, the three stuck states
// that are mechanical to fix are fixed, with one comment each. What a rule
// already owns is left to it: a red check, a conflict or `changes-requested`
// to the picker; a keep-list question to Mike. Whatever is still stuck after
// healing is counted in the step summary (the digest reads it), never alarmed.
//
//   1. Stale claim: `agent-working` on an open issue with no open agent PR
//      (branch agent/<n>-…) and no developer run in flight, older than
//      staleHours: the label comes off, so the picker can take it again.
//   2. Dependabot PR without auto-merge: armed (squash); the gate decides.
//   3. An issue the agent bot opened with no state label at all (not ready,
//      proposed, needs-human, triage or agent-filed): labelled `agent-filed`,
//      so the planner reads it (prompts/planner.md).
//
// Pure: staleClaims(), unarmedDependabot(), unlabelledAgentIssues(). main()
// wires the token. Env: TOKEN (the agent app's, issues + pull-requests write
// on the repos), GITHUB_STEP_SUMMARY, DRY_RUN=true to print only.

import { appendFileSync, readFileSync } from 'node:fs';
import { makeApi } from './alarms.mjs';

export const RULES = JSON.parse( readFileSync( new URL( './heal.rules.json', import.meta.url ), 'utf8' ) );
const HOUR = 36e5;
const has = ( i, name ) => ( i.labels ?? [] ).some( ( l ) => ( typeof l === 'string' ? l : l.name ) === name );
const isIssue = ( i ) => ! i.pull_request;

/** Issues claimed by the agent with nothing behind the claim. */
export function staleClaims( { issues, pulls, runs, now, rules = RULES } ) {
	const withPr = new Set( pulls.filter( ( p ) => p.state === 'open' ).map( ( p ) => Number( ( /^agent\/(\d+)-/.exec( p.head?.ref ?? '' ) ?? [] )[ 1 ] ) ) );
	const running = runs.some( ( r ) => [ 'in_progress', 'queued', 'waiting', 'requested', 'pending' ].includes( r.status ) );
	return issues.filter( isIssue ).filter( ( i ) => i.state === 'open' && has( i, 'agent-working' ) && ! withPr.has( i.number ) )
		.filter( ( i ) => ! running && now - new Date( claimedAt( i ) ).getTime() >= rules.staleHours * HOUR );
}

/** When the claim was made: the newest `labeled agent-working` event, else the issue's update time. */
function claimedAt( issue ) {
	const adds = ( issue.events ?? [] ).filter( ( e ) => e.event === 'labeled' && e.label?.name === 'agent-working' );
	return adds.length ? adds[ adds.length - 1 ].created_at : issue.updated_at;
}

/** Dependabot's open, non-draft PRs that nobody armed. */
export function unarmedDependabot( pulls ) {
	return pulls.filter( ( p ) => p.state === 'open' && ! p.draft && p.user?.login === 'dependabot[bot]' && ! p.auto_merge );
}

/** Issues the agent opened that carry no state label, so no role reads them. */
export function unlabelledAgentIssues( issues, bot, rules = RULES ) {
	return issues.filter( isIssue ).filter( ( i ) => i.state === 'open' && i.user?.login === bot && ! rules.stateLabels.some( ( l ) => has( i, l ) ) );
}

export async function healRepo( { api, repo, bot, now, rules = RULES, dry = false } ) {
	const r = `repos/${ repo }`;
	const issues = await api( `${ r }/issues?state=open&per_page=100`, { paginate: true } );
	const pulls = await api( `${ r }/pulls?state=open&per_page=100`, { paginate: true } );
	const runs = ( await api( `${ r }/actions/workflows/${ rules.workflow }/runs?per_page=10`, { allow404: true } ) )?.workflow_runs ?? [];
	const did = [];
	for ( const i of issues.filter( ( x ) => isIssue( x ) && has( x, 'agent-working' ) ) ) {
		i.events = await api( `${ r }/issues/${ i.number }/events?per_page=100`, { paginate: true } );
	}
	for ( const i of staleClaims( { issues, pulls, runs, now, rules } ) ) {
		did.push( `freed #${ i.number }: agent-working for ${ Math.round( ( now - new Date( claimedAt( i ) ).getTime() ) / HOUR ) } h with no PR and no run` );
		if ( ! dry ) {
			await api( `${ r }/issues/${ i.number }/labels/agent-working`, { method: 'DELETE', allow404: true } );
			await api( `${ r }/issues/${ i.number }/comments`, { method: 'POST', body: { body: `Heal: \`agent-working\` removed after ${ rules.staleHours } h with no open PR and no run in flight; the picker may take this again. (ci alarms.yml, heal; factory#402)` } } );
		}
	}
	for ( const p of unarmedDependabot( pulls ) ) {
		did.push( `armed auto-merge on Dependabot #${ p.number }` );
		if ( ! dry ) {
			await api( `${ r }/pulls/${ p.number }/ccr/auto_merge`, { method: 'PUT', body: { merge_method: 'squash' } } );
		}
	}
	for ( const i of unlabelledAgentIssues( issues, bot, rules ) ) {
		did.push( `labelled #${ i.number } agent-filed` );
		if ( ! dry ) {
			await api( `${ r }/issues/${ i.number }/labels`, { method: 'POST', body: { labels: [ 'agent-filed' ] } } );
		}
	}
	return did;
}

export async function run( { api, repos = RULES.repos, bot = RULES.bot, now = Date.now(), dry = false, rules = RULES } ) {
	const lines = [ `### Heal, ${ new Date( now ).toISOString() }${ dry ? ' (dry run)' : '' }`, '' ];
	for ( const repo of repos ) {
		let did;
		try {
			did = await healRepo( { api, repo, bot, now, rules, dry } );
		} catch ( e ) {
			did = [ `error: ${ e.message }` ];
		}
		lines.push( `- ${ repo }: ${ did.length ? did.join( '; ' ) : 'nothing to heal' }` );
	}
	return lines.join( '\n' );
}

async function main() {
	const api = makeApi( process.env.TOKEN );
	const md = await run( { api, dry: process.env.DRY_RUN === 'true' } );
	console.log( md );
	if ( process.env.GITHUB_STEP_SUMMARY ) {
		appendFileSync( process.env.GITHUB_STEP_SUMMARY, `${ md }\n` );
	}
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	await main();
}
