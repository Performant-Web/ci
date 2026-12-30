// The planner's script gate (factory#328 step 2: "AI only for judgement").
// Runs first in planner.yml and decides whether the model runs at all:
//
// 1. For every queue in planner.rules.json, counts the unclaimed `ready`
//    issues (open, labelled ready, not agent-working) against its depth.
// 2. On every open `proposed` issue, reads Mike's latest comment since it was
//    proposed. A plain "yes" (rules.yes) accepts the recommended answers as
//    written: this script removes proposed and needs-human, adds ready, and
//    says so in a comment. Any other answer of his is judgement: the model
//    folds it into the issue's Decisions block ("fold").
// 3. Work for the model = a queue below depth, an answer to fold, or a parked
//    proposed issue (no needs-human, no answer) the planner decides itself. Nothing
//    to do → `work=false` and the job ends before the model starts.
//
// Output: facts.json and facts.md (what the model gets), `work`, `repos`
// (the short names, for the token) and `count` on GITHUB_OUTPUT, and a step
// summary. Pure functions above, I/O in run(); planner-gate.test.mjs replays
// recorded API responses (ops/fixtures/).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { makeApi } from './alarms.mjs';

export const RULES = JSON.parse( readFileSync( new URL( './planner.rules.json', import.meta.url ), 'utf8' ) );

const has = ( issue, name ) => ( issue.labels || [] ).some( ( l ) => ( l.name ?? l ) === name );
const isIssue = ( x ) => ! x.pull_request;

// The answer on a proposed issue: 'yes', 'fold' (something else to work in),
// or null (none since the issue was proposed / last planned). An answer is a
// comment from an approver's account: Mike's own, or the planning chat's on
// his delegation (factory DECISIONS row 89), which posts from the same account.
// The IDE agent posts from it too (#308): its comments start with ideMarker
// and are never an answer.
export function answerOf( comments, { approvers = RULES.approvers, yes = RULES.yes, since = null, ideMarker = RULES.ideMarker } = {} ) {
	const sinceAt = since ? Date.parse( since ) : 0;
	const ide = ( c ) => Boolean( ideMarker ) && String( c.body || '' ).trimStart().startsWith( ideMarker );
	const his = comments.filter( ( c ) => approvers.includes( c.user?.login ) && Date.parse( c.created_at ) > sinceAt && ! ide( c ) );
	const last = his[ his.length - 1 ];
	if ( ! last ) {
		return null;
	}
	const word = String( last.body || '' ).trim().toLowerCase().replace( /[.!,\s]+$/g, '' ).replace( /\s+/g, ' ' );
	return yes.includes( word ) ? 'yes' : 'fold';
}

// When the issue was last proposed: the newest `labeled proposed` event, else
// the issue's creation. Comments before that answered an earlier draft.
export function proposedAt( issue, events = [] ) {
	const adds = events.filter( ( e ) => e.event === 'labeled' && e.label?.name === 'proposed' );
	return adds.length ? adds[ adds.length - 1 ].created_at : issue.created_at;
}

// One queue's state and what to do about it.
/** The latest `EXHAUSTED: repo@sha, …` line in the log issue's comments, as { repo: sha }. */
export function exhaustedFrom( comments ) {
	const out = {};
	for ( const c of comments ) {
		const m = /^EXHAUSTED:\s*(.+)$/m.exec( c.body ?? '' );
		if ( ! m ) {
			continue;
		}
		for ( const part of m[ 1 ].split( ',' ) ) {
			const [ repo, sha ] = part.trim().split( '@' );
			if ( repo && sha ) {
				out[ repo.replace( /^Performant-Web\//, '' ) ] = sha.trim();
			}
		}
	}
	return out;
}

/** The log comments at or after `reset` (an ISO time); all of them when there is no reset. */
export function afterReset( comments, reset ) {
	return reset ? comments.filter( ( c ) => ! c.created_at || c.created_at >= reset ) : comments;
}

/** When each repo was last reported exhausted: { repo: ISO time of the newest EXHAUSTED line naming it }. */
export function exhaustedTimes( comments ) {
	const out = {};
	for ( const c of comments ) {
		for ( const repo of Object.keys( exhaustedFrom( [ c ] ) ) ) {
			out[ repo ] = c.created_at ?? out[ repo ];
		}
	}
	return out;
}

// Whether "nothing left to draft" still holds. Exactly the same SPEC and ROADMAP:
// yes. A changed SPEC with the same ROADMAP: yes for rules.exhaustedHours after
// the report, because the developer edits SPEC.md in most feature PRs and that
// alone woke the planner every two hours on 12-16 to find nothing again
// (factory#328). New scope arrives through ROADMAP.md, which ends it at once.
export function stillExhausted( { scope, was, at, now = new Date(), hours = RULES.exhaustedHours ?? 0 } ) {
	if ( ! scope || ! was ) {
		return false;
	}
	if ( was === scope ) {
		return true;
	}
	const roadmap = ( s ) => s.split( '+' )[ 1 ];
	return roadmap( was ) === roadmap( scope ) && Boolean( at ) && ( now - new Date( at ) ) / 3600000 < hours;
}

// An agent-filed issue the planner has already dealt with, or may not touch.
const handled = ( i, labels = RULES.filedHandled ?? [] ) => labels.some( ( l ) => has( i, l ) );

export function queueState( { repo, depth, low = depth, issues, answers, scope = null, exhausted = {}, exhaustedAt = {}, now = new Date() } ) {
	const open = issues.filter( isIssue ).filter( ( i ) => i.state === 'open' );
	// Pickable: ready, unclaimed, and not waiting on a person (round 5 of factory#402:
	// counting labels called cron-manager full while the picker could take nothing).
	const ready = open.filter( ( i ) => has( i, 'ready' ) && ! has( i, 'agent-working' ) && ! has( i, 'needs-human' ) );
	const claimed = open.filter( ( i ) => has( i, 'ready' ) && has( i, 'agent-working' ) );
	const proposed = open.filter( ( i ) => has( i, 'proposed' ) );
	const flips = proposed.filter( ( i ) => answers[ i.number ] === 'yes' ).map( ( i ) => i.number );
	const fold = proposed.filter( ( i ) => answers[ i.number ] === 'fold' ).map( ( i ) => i.number );
	// Parked: proposed without needs-human and no answer yet. Since factory row 92
	// the planner decides these itself (spec gaps), so they are work for the model.
	const parked = proposed.filter( ( i ) => ! has( i, 'needs-human' ) && ! answers[ i.number ] ).map( ( i ) => i.number );
	// Defects the developer filed (ci heal labels them agent-filed): the planner reads them (prompts/planner.md 1a).
	// Only the ones still to read: one already labelled (rules.filedHandled) stays
	// open for the developer or Mike, and counting it started a
	// run every two hours with nothing to do (12-16).
	const toRead = open.filter( ( i ) => has( i, 'agent-filed' ) && ! handled( i ) );
	const filed = toRead.map( ( i ) => i.number );
	const readyAfter = ready.length + flips.length;
	// The planner said this repo's SPEC and ROADMAP hold nothing more, and neither has changed since.
	const short = repo.split( '/' )[ 1 ];
	const done = stillExhausted( { scope, was: exhausted[ short ], at: exhaustedAt[ short ], now } );
	return {
		repo,
		depth,
		scope,
		exhausted: done,
		ready: ready.length,
		claimed: claimed.length,
		proposed: proposed.length,
		waiting: proposed.length - flips.length - fold.length - parked.length,
		flips,
		fold,
		parked,
		filed,
		filedOldest: toRead.map( ( i ) => i.created_at ).filter( Boolean ).sort()[ 0 ] ?? null,
		// Low-water mark (rules.low): a queue is topped up only once it has fallen below `low`, and then
		// all the way to `depth`. Topping up one or two issues at a time made the planner 29% of list
		// cost on 12-24 and 12-25 (94 Opus runs in two days; factory docs/waste-audit.md).
		need: done || readyAfter >= low ? 0 : Math.max( 0, depth - readyAfter ),
	};
}

// Whether the model has anything to do, and why.
// Agent-filed issues alone start the model only as a batch (rules.filedBatch:
// `min` of them in a repo, or the oldest waiting `hours`): each run costs about
// $4.50 at list price, and one filed issue at a time made the planner 22% of
// the factory's usage (factory#328, 12-15). Any other work takes them along.
export function decide( states, { now = new Date(), batch = RULES.filedBatch ?? { min: 1, hours: 0 } } = {} ) {
	const reasons = [];
	for ( const s of states ) {
		if ( s.need > 0 ) {
			reasons.push( `${ s.repo }: ${ s.ready + s.flips.length } ready of ${ s.depth }, needs ${ s.need }` );
		}
		if ( s.fold.length ) {
			reasons.push( `${ s.repo }: answers to fold on #${ s.fold.join( ', #' ) }` );
		}
		if ( s.parked?.length ) {
			reasons.push( `${ s.repo }: ${ s.parked.length } parked issue(s) to decide` );
		}
		const waited = s.filedOldest ? ( now - new Date( s.filedOldest ) ) / 3600000 : Infinity;
		if ( s.filed?.length && ( s.filed.length >= batch.min || waited >= batch.hours ) ) {
			reasons.push( `${ s.repo }: ${ s.filed.length } agent-filed issue(s) to read` );
		}
	}
	return { work: reasons.length > 0, reasons };
}

// At most `max` repos per run, the shortest queues first (ci#66, Mike 12-23 00:40):
// one run across 32 plugins hit the planner's 60-turn cap and drafted nothing.
// The rest wait for the next run, two hours later. Only repos decide() would
// start the model for are picked, so a full queue never takes a slot.
export function pick( states, { max = RULES.maxReposPerRun ?? Infinity, now = new Date(), batch = RULES.filedBatch ?? { min: 1, hours: 0 } } = {} ) {
	const withWork = states
		.map( ( s, i ) => ( { s, i } ) )
		.filter( ( { s } ) => decide( [ s ], { now, batch } ).work )
		.sort( ( a, b ) => ( a.s.ready + a.s.flips.length ) - ( b.s.ready + b.s.flips.length ) || a.i - b.i );
	return { picked: withWork.slice( 0, max ).map( ( x ) => x.s ), deferred: withWork.slice( max ).map( ( x ) => x.s ) };
}

// What the model reads. Facts only; the prompt (factory/prompts/planner.md) says what to do with them.
export function factsMarkdown( states, now = new Date() ) {
	const lines = [ `## This run (planner.yml, ${ now.toISOString().slice( 0, 10 ) })`, '' ];
	for ( const s of states ) {
		const url = `https://github.com/${ s.repo }`;
		lines.push( `### ${ s.repo }`, '' );
		lines.push( `- Queue: ${ s.ready } unclaimed \`ready\` (${ s.claimed } claimed), ${ s.proposed } \`proposed\` (${ s.waiting } waiting for Mike). Depth ${ s.depth }.` );
		if ( s.filed?.length ) {
			lines.push( `- **Read what the agent filed** (defects found while working; give each a Decisions block and \`ready\` with a priority, close it as a duplicate, or \`needs-human\` if keep-list): ${ s.filed.map( ( n ) => `${ url }/issues/${ n }` ).join( ', ' ) }` );
		}
		if ( s.parked?.length ) {
			lines.push( `- **Decide the parked ones** (spec gaps you parked as \`proposed\`; decide each from SPEC and label \`ready\`, or \`needs-human\` if it is keep-list): ${ s.parked.map( ( n ) => `${ url }/issues/${ n }` ).join( ', ' ) }` );
		}
		if ( s.flips.length ) {
			lines.push( `- Already moved to \`ready\` by the gate (Mike said yes; nothing to do): ${ s.flips.map( ( n ) => `${ url }/issues/${ n }` ).join( ', ' ) }` );
		}
		if ( s.fold.length ) {
			lines.push( `- **Answers to fold** (the latest answer from Mike's account, his or the planning chat's; update the Decisions block, then label \`ready\`): ${ s.fold.map( ( n ) => `${ url }/issues/${ n }` ).join( ', ' ) }` );
		}
		if ( s.scope ) {
			lines.push( `- Scope sha (SPEC.md + ROADMAP.md): \`${ s.scope }\`. If nothing in them is left uncovered, end your report with \`EXHAUSTED: ${ s.repo.split( '/' )[ 1 ] }@${ s.scope }\` and draft nothing here.` );
		}
		lines.push( s.exhausted ? '- The planner found this scope exhausted at this sha: draft nothing here until SPEC.md or ROADMAP.md changes.' : s.need > 0 ? `- **Draft ${ s.need } new issue(s)** from ROADMAP order. The repo is checked out read-only in repos/${ s.repo.split( '/' )[ 1 ] }/.` : '- The queue is full: draft nothing here.' );
		lines.push( '' );
	}
	return lines.join( '\n' );
}

export async function collectRepo( { api, repo, depth, low = depth, rules = RULES, now = new Date(), exhausted = {}, exhaustedAt = {} } ) {
	const issues = await api( `repos/${ repo }/issues?state=open&per_page=100`, { paginate: true } );
	let scope = null;
	try {
		const [ spec, roadmap ] = await Promise.all( [ api( `repos/${ repo }/contents/SPEC.md` ), api( `repos/${ repo }/contents/ROADMAP.md` ) ] );
		scope = `${ spec.sha.slice( 0, 7 ) }+${ roadmap.sha.slice( 0, 7 ) }`;
	} catch {
		scope = null; // a repo without both files: the planner just drafts
	}
	const answers = {};
	for ( const i of issues.filter( isIssue ).filter( ( x ) => has( x, 'proposed' ) ) ) {
		const [ events, comments ] = await Promise.all( [
			api( `repos/${ repo }/issues/${ i.number }/events?per_page=100`, { paginate: true } ),
			api( `repos/${ repo }/issues/${ i.number }/comments?per_page=100`, { paginate: true } ),
		] );
		const a = answerOf( comments, { approvers: rules.approvers, yes: rules.yes, since: proposedAt( i, events ) } );
		if ( a ) {
			answers[ i.number ] = a;
		}
	}
	return queueState( { repo, depth, low, issues, answers, now, scope, exhausted, exhaustedAt } );
}

// Applies a plain yes: labels, and one comment saying what happened and why.
export async function applyFlips( { api, state, runUrl } ) {
	for ( const n of state.flips ) {
		const base = `repos/${ state.repo }/issues/${ n }`;
		for ( const name of [ 'proposed', 'needs-human' ] ) {
			await api( `${ base }/labels/${ encodeURIComponent( name ) }`, { method: 'DELETE', allow404: true } );
		}
		await api( `${ base }/labels`, { method: 'POST', body: { labels: [ 'ready' ] } } );
		await api( `${ base }/comments`, { method: 'POST', body: { body: `Planner gate: Mike said yes, so the recommended answers in the Decisions block stand as written and this is \`ready\`. ${ runUrl || '' }`.trim() } } );
	}
}

export async function run( { api, logApi = api, warn = console.log, rules = RULES, now = new Date(), runUrl = '', out = {} } ) {
	const states = [];
	let exhausted = {};
	let exhaustedAt = {};
	try {
		const [ logRepo, logNumber ] = rules.log.split( '#' );
		const all = await logApi( `repos/${ logRepo }/issues/${ logNumber }/comments?per_page=100`, { paginate: true } );
		// rules.exhaustedReset: EXHAUSTED reports from before it no longer count, so every repo is
		// looked at again once after a change to what the planner may file (factory#1218, banking).
		const log = afterReset( all, rules.exhaustedReset );
		exhausted = exhaustedFrom( log );
		exhaustedAt = exhaustedTimes( log );
	} catch ( e ) {
		// Without the log every queue looks short and the model runs for nothing:
		// say so where alarms and people see it, never silently.
		exhausted = {};
		warn( `::warning title=planner log unreadable::${ rules.log }: ${ String( e.message ).split( '\n' )[ 0 ].slice( 0, 160 ) }. The EXHAUSTED back-off is off for this run.` );
	}
	for ( const [ repo, q ] of Object.entries( rules.queues ) ) {
		const s = await collectRepo( { api, repo, depth: q.depth, low: Math.min( q.depth, q.low ?? rules.low ?? q.depth ), rules, now, exhausted, exhaustedAt } );
		await applyFlips( { api, state: s, runUrl } );
		states.push( s );
	}
	const { picked, deferred } = pick( states, { max: rules.maxReposPerRun ?? Infinity, now, batch: rules.filedBatch } );
	const d = decide( picked, { now, batch: rules.filedBatch } );
	const md = factsMarkdown( picked, now );
	const later = deferred.length ? `\n\nNext run (at most ${ rules.maxReposPerRun } repos a run, shortest queues first): ${ deferred.map( ( s ) => s.repo.split( '/' )[ 1 ] ).join( ', ' ) }.` : '';
	if ( out.facts ) {
		writeFileSync( `${ out.facts }.json`, JSON.stringify( { states: picked, deferred: deferred.map( ( s ) => s.repo ), ...d, at: now.toISOString() }, null, '\t' ) );
		writeFileSync( `${ out.facts }.md`, md );
	}
	if ( out.githubOutput ) {
		const repos = picked.map( ( s ) => s.repo.split( '/' )[ 1 ] ).join( ',' );
		appendFileSync( out.githubOutput, `work=${ d.work }\nrepos=${ repos }\ncount=${ picked.reduce( ( n, s ) => n + s.need, 0 ) }\n` );
	}
	if ( out.summary ) {
		appendFileSync( out.summary, `### Planner gate\n\n${ d.work ? `Work for the model:\n${ d.reasons.map( ( r ) => `- ${ r }` ).join( '\n' ) }` : 'Every queue is at depth and nothing to fold: the model does not run.' }${ later }\n\n${ md }\n` );
	}
	return { states, picked, deferred, ...d, md };
}

async function main() {
	const { GH_TOKEN, LOG_TOKEN, FACTS, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, RUN_URL } = process.env;
	const r = await run( { api: makeApi( GH_TOKEN ), logApi: makeApi( LOG_TOKEN || GH_TOKEN ), runUrl: RUN_URL, out: { facts: FACTS, githubOutput: GITHUB_OUTPUT, summary: GITHUB_STEP_SUMMARY } } );
	console.log( r.work ? `Work: ${ r.reasons.join( '; ' ) }` : 'No work: the model does not run.' );
}

if ( process.argv[ 1 ] && import.meta.url === new URL( `file://${ process.argv[ 1 ] }` ).href ) {
	await main();
}
export const __file = fileURLToPath( import.meta.url );
