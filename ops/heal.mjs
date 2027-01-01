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
//   2. Dependabot PR without auto-merge: armed (squash); the gate decides. One that
//      can already merge cannot be armed: it is merged if the gate's status is success.
//   3. An issue the agent bot opened with no state label at all (not ready,
//      proposed, needs-human, triage or agent-filed): labelled `agent-filed`,
//      so the planner reads it (prompts/planner.md).
//   4. A PR waiting for the lead with no review: the reviewer starts only when
//      ci.yml finishes on a PR, so a PR that was `needs-human` or a draft at
//      that moment, or whose CI event was missed, waits for ever once the
//      label comes off (12-14: eleven PRs). When the gate says "Waiting for
//      the lead", every check on the head has finished green, and the
//      reviewer app has no review on that head, review.yml is dispatched
//      for it (its guard still decides; a skip costs one script job).
//
//   7. An approved PR (mike-approved or lead-approved) with no auto-merge whose
//      gate status is success is merged at its head. GitHub refuses to arm
//      auto-merge on a PR that can already merge, so a PR approved after its
//      checks finished would otherwise wait for ever (12-27: five v0.2 specs,
//      ci#94). The gate is the authority; merging at the head SHA means a
//      later push can't ride on the approval.
//
//   6. A required check that failed (or was left cancelled) on an agent PR, on its first attempt:
//      its workflow run's failed jobs are re-run once (rerun-failed-jobs),
//      before the picker wakes a model to fix a red that was only a flake
//      (the Action Scheduler query budget, runner timeouts). A second failure
//      is the picker's, as before. Checks: heal.rules.json `rerun`.
//
//   5. A failing nightly nobody works on: dev-nightly.yml files its issue with
//      no label and from GitHub's own bot, which the picker doesn't trust, so no
//      agent ever took one (cron-manager had five). Heal files its own issue
//      with Decisions, `ready` and `priority:1`, so the fix goes before new
//      features. One per repo at a time, and the next only after a newer failure.
//
// Pure: staleClaims(), unarmedDependabot(), unlabelledAgentIssues(),
// unreviewed(), failedRequiredRuns(), firstAttempts(), nightlyToFix(), triesFor(),
// mergedSince(). main() wires the token. Env: TOKEN (the agent app's, issues +
// pull-requests write, actions write for the dispatch, on the repos),
// GITHUB_STEP_SUMMARY, DRY_RUN=true to print only.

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

/**
 * Which Dependabot PR to arm (12-26: two lock-file bumps built on the old main merged six minutes
 * apart and broke `npm ci` on main in ~73 repos). One at a time per repo: none while one is armed;
 * else the oldest built on the current main; else the oldest GitHub Actions bump, which changes no
 * lock file, so the 12-26 race can't happen and main doesn't require branches to be up to date.
 * A lock-file bump behind main waits for Dependabot's own rebase. Heal never pushes to a Dependabot
 * branch: on 01-01 an update-branch by the agent re-tiered 19 approved bumps high (risk-gate labels
 * only non-Dependabot pushes, and a push drops `lead-approved`), and @dependabot commands from an
 * app are refused ("only users with push access").
 */
export function dependabotPlan( pulls, mainSha ) {
	const dep = pulls.filter( ( p ) => p.state === 'open' && ! p.draft && p.user?.login === 'dependabot[bot]' );
	if ( dep.some( ( p ) => p.auto_merge ) ) {
		return { arm: [], waiting: [] };
	}
	const oldest = [ ...dep ].sort( ( a, b ) => a.number - b.number );
	const next = oldest.find( ( p ) => p.base?.sha === mainSha ) || oldest.find( ( p ) => p.head?.ref?.startsWith( 'dependabot/github_actions/' ) );
	if ( next ) {
		return { arm: [ next ], waiting: [] };
	}
	return { arm: [], waiting: oldest.slice( 0, 1 ) };
}

/** Dependabot's open, non-draft PRs that nobody armed. */
export function unarmedDependabot( pulls ) {
	return pulls.filter( ( p ) => p.state === 'open' && ! p.draft && p.user?.login === 'dependabot[bot]' && ! p.auto_merge );
}

/** Issues the agent opened that carry no state label, so no role reads them. */
export function unlabelledAgentIssues( issues, bot, rules = RULES ) {
	return issues.filter( isIssue ).filter( ( i ) => i.state === 'open' && i.user?.login === bot && ! rules.stateLabels.some( ( l ) => has( i, l ) ) );
}

/**
 * The nightly failure to hand to the developer: the oldest, unless a fix issue
 * of ours is open, or was closed after the newest failure (the next nightly
 * decides then). `fixes`: the bot's issues in any state. `failedAt`: issue
 * number → time of its newest failure report.
 */
export function nightlyToFix( { issues, fixes, failedAt, rules = RULES } ) {
	const nightly = issues.filter( isIssue ).filter( ( i ) => i.state === 'open' && i.user?.login === rules.nightly.author && i.title?.startsWith( rules.nightly.title ) ).sort( ( a, b ) => a.number - b.number );
	const ours = fixes.filter( isIssue ).filter( ( i ) => i.user?.login === rules.bot && i.title?.startsWith( rules.nightly.fixTitle ) );
	if ( ! nightly.length || ours.some( ( i ) => i.state === 'open' ) ) return null;
	const newest = Math.max( ...nightly.map( ( i ) => Date.parse( failedAt[ i.number ] ?? i.created_at ) ) );
	return ours.some( ( i ) => Date.parse( i.closed_at ) >= newest ) ? null : nightly[ 0 ];
}

/** How many fix issues this nightly issue has had. It closes when the nightly passes, so a new failure starts again at 0. */
export function triesFor( fixes, nightly, rules = RULES ) {
	return fixes.filter( ( f ) => isIssue( f ) && f.user?.login === rules.bot && f.title === `${ rules.nightly.fixTitle } (#${ nightly.number })` ).length;
}

/**
 * What merged since the last passing nightly, newest first: the fixer starts
 * with no memory of it, and its checkout has no history. In code spans, so the
 * list puts no cross-reference on each PR.
 */
export function mergedSince( pulls, since, max = RULES.nightly.maxMerged ) {
	const merged = pulls.filter( ( p ) => p.merged_at && p.user?.login !== 'dependabot[bot]' && ( ! since || p.merged_at > since ) ).sort( ( a, b ) => ( a.merged_at < b.merged_at ? 1 : -1 ) );
	const lines = merged.slice( 0, max ).map( ( p ) => `- \`#${ p.number }\` ${ p.title.replace( /[`\r\n]/g, ' ' ) }` );
	if ( merged.length > max ) lines.push( `- and ${ merged.length - max } older` );
	return lines;
}

/**
 * PRs the gate holds for the lead that no review has reached: the gate status
 * on the head is pending "Waiting for the lead", every check run on the head
 * finished without failure, and the reviewer app has no review on that head.
 * Inputs are per PR: { pr, gate: the combined status, checks: check-runs, reviews }.
 */
export function unreviewed( items, rules = RULES ) {
	return items.filter( ( { pr, gate, checks, reviews } ) => {
		if ( pr.state !== 'open' || pr.draft ) return false;
		const g = ( gate?.statuses ?? [] ).find( ( s ) => s.context === 'risk-gate' );
		if ( ! g || g.state !== 'pending' || ! /Waiting for the lead/.test( g.description ?? '' ) ) return false;
		const runs = ( checks?.check_runs ?? [] ).filter( ( c ) => ! rules.ignoreChecks.some( ( n ) => c.name.startsWith( n ) ) );
		// A check run with a conclusion is finished, whatever its status says (review-guard.mjs).
		if ( runs.some( ( c ) => ( c.status !== 'completed' && ! c.conclusion ) || [ 'failure', 'timed_out', 'cancelled', 'action_required' ].includes( c.conclusion ) ) ) return false;
		return ! ( reviews ?? [] ).some( ( v ) => v.user?.login === rules.reviewer && v.commit_id === pr.head?.sha );
	} ).map( ( x ) => x.pr );
}

/** One GraphQL call through the same token; api() is REST, so the URL is absolute. */
export async function graphql( api, query, variables ) {
	const res = await api( 'https://api.github.com/graphql', { method: 'POST', body: { query, variables } } );
	// GraphQL answers 200 with `errors`: without this a refused mutation read as done (12-25: 171 PRs "armed", none was).
	if ( res?.errors?.length ) {
		throw new Error( `graphql: ${ res.errors.map( ( e ) => e.message ).join( '; ' ) }` );
	}
	return res;
}

/** Whether the gate's status on a commit is success: the only thing that lets heal merge. */
export function gatePassed( status ) {
	return ( status?.statuses ?? [] ).some( ( s ) => s.context === 'risk-gate' && s.state === 'success' );
}

/** Open, non-draft PRs with an approval label and no auto-merge armed (Dependabot's have their own rule): the gate decides each. */
export function approvedUnarmed( pulls ) {
	return pulls.filter( ( p ) => p.state === 'open' && ! p.draft && ! p.auto_merge && p.user?.login !== 'dependabot[bot]' && ( p.labels ?? [] ).some( ( l ) => [ 'mike-approved', 'lead-approved' ].includes( l.name ) ) );
}

/** A check run's workflow run id, from its details_url; null for checks that aren't Actions jobs. */
export function runIdOf( check ) {
	return Number( /\/actions\/runs\/(\d+)\//.exec( check?.details_url ?? '' )?.[ 1 ] ) || null;
}

/**
 * Required checks (rules.rerun.checks) that failed, timed out or were left cancelled on an open,
 * non-draft agent PR (branch agent/…), one entry per workflow run.
 * Inputs are per PR: { pr, checks: check-runs on its head }.
 */
export function failedRequiredRuns( items, rules = RULES ) {
	const seen = new Set();
	const out = [];
	for ( const { pr, checks } of items ) {
		if ( pr.state !== 'open' || pr.draft || ! pr.head?.ref?.startsWith( 'agent/' ) ) continue;
		for ( const c of checks?.check_runs ?? [] ) {
			const runId = runIdOf( c );
			if ( ! rules.rerun.checks.includes( c.name ) || ! [ 'failure', 'timed_out', 'cancelled' ].includes( c.conclusion ) || ! runId || seen.has( runId ) ) continue;
			// A cancelled check is stuck only if no other run of it on this head passed or is still going
			// (a newer run in the same concurrency group cancels the older one). Nine PRs sat for days on
			// a cancelled dev-check before this (12-29).
			if ( c.conclusion === 'cancelled' && checks.check_runs.some( ( o ) => o !== c && o.name === c.name && ( o.conclusion === 'success' || o.status !== 'completed' ) ) ) continue;
			seen.add( runId );
			out.push( { pr, runId, check: c.name } );
		}
	}
	return out;
}

/** Of those, the ones still on their first attempt (attempts: runId → run_attempt); unknown is not re-run. */
export function firstAttempts( failed, attempts, rules = RULES ) {
	return failed.filter( ( f ) => ( attempts[ f.runId ] ?? Infinity ) <= rules.rerun.maxAttempt );
}

export async function healRepo( { api, repo, bot, now, rules = RULES, dry = false } ) {
	const r = `repos/${ repo }`;
	// Each rule runs on its own: one failing rule is one line in the summary,
	// never the end of healing for the repo (heal was dead on cron-manager for
	// 14 h behind one 404; Fable as Operator, 12-14).
	const step = async ( name, fn ) => {
		try {
			await fn();
		} catch ( e ) {
			did.push( `${ name }: error: ${ e.message.slice( 0, 160 ) }` );
		}
	};
	const issues = await api( `${ r }/issues?state=open&per_page=100`, { paginate: true } );
	const pulls = await api( `${ r }/pulls?state=open&per_page=100`, { paginate: true } );
	const runs = ( await api( `${ r }/actions/workflows/${ rules.workflow }/runs?per_page=10`, { allow404: true } ) )?.workflow_runs ?? [];
	const did = [];
	// Check runs per head, read once: the reviewer and rerun rules both need them.
	const checkCache = new Map();
	const checksOf = async ( sha ) => {
		if ( ! checkCache.has( sha ) ) {
			checkCache.set( sha, await api( `${ r }/commits/${ sha }/check-runs?per_page=100` ) );
		}
		return checkCache.get( sha );
	};
	for ( const i of issues.filter( ( x ) => isIssue( x ) && has( x, 'agent-working' ) ) ) {
		i.events = await api( `${ r }/issues/${ i.number }/events?per_page=100`, { paginate: true } );
	}
	await step( 'stale claims', async () => { for ( const i of staleClaims( { issues, pulls, runs, now, rules } ) ) {
		did.push( `freed #${ i.number }: agent-working for ${ Math.round( ( now - new Date( claimedAt( i ) ).getTime() ) / HOUR ) } h with no PR and no run` );
		if ( ! dry ) {
			await api( `${ r }/issues/${ i.number }/labels/agent-working`, { method: 'DELETE', allow404: true } );
			await api( `${ r }/issues/${ i.number }/comments`, { method: 'POST', body: { body: `Heal: \`agent-working\` removed after ${ rules.staleHours } h with no open PR and no run in flight; the picker may take this again. (ci alarms.yml, heal; factory#402)` } } );
		}
	} } );
	await step( 'dependabot', async () => {
	if ( ! unarmedDependabot( pulls ).length ) {
		return;
	}
	const mainSha = ( await api( `${ r }/commits/HEAD` ) )?.sha;
	const plan = dependabotPlan( pulls, mainSha );
	for ( const p of plan.waiting ) {
		// Behind main is only a risk when main changed the same files since the PR's base (12-26:
		// two lock-file bumps on one old base). If main didn't touch them, the PR is as good as
		// rebased: arm it (01-01, click-to-load-embeds#107 waited, approved, behind workflow changes only).
		const onMain = ( await api( `${ r }/compare/${ p.base.sha }...${ mainSha }` ) )?.files?.map( ( f ) => f.filename ) ?? null;
		const mine = onMain && ( await api( `${ r }/pulls/${ p.number }/files?per_page=100` ) ).map( ( f ) => f.filename );
		if ( onMain && mine.length && ! mine.some( ( f ) => onMain.includes( f ) ) ) {
			plan.arm.push( p );
			continue;
		}
		did.push( `Dependabot #${ p.number } is behind main, which changed its files: it waits for Dependabot to rebase it` );
	}

	for ( const p of plan.arm ) {
		if ( dry ) {
			did.push( `armed auto-merge on Dependabot #${ p.number }` );
			continue;
		}
		try {
			// REST has no auto-merge call; GraphQL does (gh pr merge --auto does the same).
			await graphql( api, 'mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { clientMutationId } }', { id: p.node_id } );
			did.push( `armed auto-merge on Dependabot #${ p.number }` );
		} catch ( e ) {
			// GitHub refuses auto-merge on a PR that can already merge ("clean status"), so an
			// approved, green PR would wait for ever. The gate has passed it: merge it, at this head only.
			if ( ! /clean status/i.test( e.message ) || ! gatePassed( await api( `${ r }/commits/${ p.head.sha }/status` ) ) ) {
				// One line per PR, and the next PR still gets its turn.
				did.push( `dependabot: error: ${ e.message.slice( 0, 160 ) }` );
				continue;
			}
			await api( `${ r }/pulls/${ p.number }/merge`, { method: 'PUT', body: { merge_method: 'squash', sha: p.head.sha } } );
			did.push( `merged Dependabot #${ p.number } (the gate had passed it; auto-merge cannot be armed on a mergeable PR)` );
		}
	} } );
	await step( 'approved', async () => {
		for ( const p of approvedUnarmed( pulls ) ) {
			if ( ! gatePassed( await api( `${ r }/commits/${ p.head.sha }/status` ) ) ) {
				continue;
			}
			did.push( `merged approved #${ p.number } (the gate had passed it; auto-merge cannot be armed on a mergeable PR)` );
			if ( ! dry ) {
				try {
					await api( `${ r }/pulls/${ p.number }/merge`, { method: 'PUT', body: { merge_method: 'squash', sha: p.head.sha } } );
				} catch ( e ) {
					// Not mergeable yet (behind, conflict, a check still running): next pass.
					did[ did.length - 1 ] = `approved #${ p.number }: not merged: ${ e.message.slice( 0, 120 ) }`;
				}
			}
		}
	} );
	await step( 'reviewer', async () => {
	const waiting = [];
	for ( const p of pulls.filter( ( x ) => x.state === 'open' && ! x.draft && ! [ 'lead-approved', 'mike-approved', 'needs-human', 'changes-requested' ].some( ( l ) => has( x, l ) ) ) ) {
		const sha = p.head?.sha;
		waiting.push( {
			pr: p,
			gate: await api( `${ r }/commits/${ sha }/status` ),
			checks: await checksOf( sha ),
			reviews: await api( `${ r }/pulls/${ p.number }/reviews?per_page=100` ),
		} );
	}
	for ( const p of unreviewed( waiting, rules ) ) {
		did.push( `dispatched the reviewer for #${ p.number } (waiting for the lead, green, no review on ${ p.head.sha.slice( 0, 7 ) })` );
		if ( ! dry ) {
			await api( `${ r }/actions/workflows/${ rules.review }/dispatches`, { method: 'POST', body: { ref: 'main', inputs: { pr: String( p.number ) } } } );
		}
	}
	} );
	await step( 'rerun', async () => {
		const agentPrs = pulls.filter( ( x ) => x.state === 'open' && ! x.draft && x.head?.ref?.startsWith( 'agent/' ) );
		const items = [];
		for ( const p of agentPrs ) {
			items.push( { pr: p, checks: await checksOf( p.head.sha ) } );
		}
		const failed = failedRequiredRuns( items, rules );
		const attempts = {};
		for ( const f of failed ) {
			attempts[ f.runId ] = ( await api( `${ r }/actions/runs/${ f.runId }`, { allow404: true } ) )?.run_attempt ?? Infinity;
		}
		for ( const f of firstAttempts( failed, attempts, rules ) ) {
			did.push( `re-ran the failed jobs of ${ f.check } on #${ f.pr.number } once (run ${ f.runId })` );
			if ( ! dry ) {
				await api( `${ r }/actions/runs/${ f.runId }/rerun-failed-jobs`, { method: 'POST' } );
			}
		}
	} );
	await step( 'agent-filed', async () => { for ( const i of unlabelledAgentIssues( issues, bot, rules ) ) {
		did.push( `labelled #${ i.number } agent-filed` );
		if ( ! dry ) {
			await api( `${ r }/issues/${ i.number }/labels`, { method: 'POST', body: { labels: [ 'agent-filed' ] } } );
		}
	} } );
	await step( 'nightly', async () => {
		const failing = issues.filter( ( i ) => isIssue( i ) && i.user?.login === rules.nightly.author && i.title?.startsWith( rules.nightly.title ) );
		if ( ! failing.length ) return;
		const fixes = await api( `${ r }/issues?state=all&creator=${ encodeURIComponent( bot ) }&labels=${ rules.nightly.labels.map( encodeURIComponent ).join( ',' ) }&per_page=100` );
		const failedAt = {};
		for ( const i of failing ) {
			const reports = ( await api( `${ r }/issues/${ i.number }/comments?per_page=100`, { paginate: true } ) ).filter( ( c ) => c.user?.login === rules.nightly.author );
			failedAt[ i.number ] = reports.at( -1 )?.created_at ?? i.created_at;
		}
		const i = nightlyToFix( { issues, fixes, failedAt, rules } );
		if ( ! i ) return;
		// A failure that outlives its fixes would buy an Opus run every night: it goes to a person instead.
		if ( triesFor( fixes, i, rules ) >= rules.nightly.maxTries ) {
			if ( has( i, 'needs-human' ) ) return;
			did.push( `gave #${ i.number } to a person: still failing after ${ rules.nightly.maxTries } fixes` );
			if ( ! dry ) {
				await api( `${ r }/issues/${ i.number }/comments`, { method: 'POST', body: { body: `Heal: still failing after ${ rules.nightly.maxTries } fixes by the agent, so no more are filed. A person decides what is next. (ci alarms.yml, heal)` } } );
				await api( `${ r }/issues/${ i.number }/labels`, { method: 'POST', body: { labels: [ 'needs-human' ] } } );
			}
			return;
		}
		did.push( `filed a fix issue for the nightly failure #${ i.number }: nobody was on it` );
		if ( ! dry ) {
			const also = failing.filter( ( f ) => f !== i ).map( ( f ) => `#${ f.number }` ).join( ', ' );
			const why = `The nightly \`bin/check --full\` fails on \`main\`: #${ i.number }${ also ? ` (also open: ${ also })` : '' }. The newest run linked there has the logs. Don't close those issues: the nightly does when it passes.`;
			const passed = ( await api( `${ r }/actions/workflows/${ rules.nightly.workflow }/runs?branch=main&status=success&per_page=1`, { allow404: true } ) )?.workflow_runs?.[ 0 ]?.created_at ?? null;
			const closed = await api( `${ r }/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100` );
			const merged = [ '## Merged since the last passing nightly', passed ? `Last pass: ${ passed }.` : 'It has never passed here.', '', ...mergedSince( closed, passed, rules.nightly.maxMerged ) ];
			await api( `${ r }/issues`, { method: 'POST', body: { title: `${ rules.nightly.fixTitle } (#${ i.number })`, body: [ '## Why', why, '', ...rules.nightly.decisions, '', ...merged, '', '_Filed by ci alarms.yml, heal._' ].join( '\n' ), labels: rules.nightly.labels } } );
		}
	} );
	return did;
}

export async function run( { api, repos = RULES.repos, bot = RULES.bot, now = Date.now(), dry = false, rules = RULES } ) {
	const lines = [ `### Heal, ${ new Date( now ).toISOString() }${ dry ? ' (dry run)' : '' }`, '' ];
	// A few repos at a time (rules.concurrency, default 1): one by one took about 200 s a run,
	// 48 runs a day, most of the alarms job's private-repo minutes (12-30). Each repo's own steps
	// stay in order, and the report keeps the repos' order.
	const results = new Array( repos.length );
	let next = 0;
	const worker = async () => {
		while ( next < repos.length ) {
			const k = next++;
			try {
				results[ k ] = await healRepo( { api, repo: repos[ k ], bot, now, rules, dry } );
			} catch ( e ) {
				results[ k ] = [ `error: ${ e.message }` ];
			}
		}
	};
	await Promise.all( Array.from( { length: Math.max( 1, rules.concurrency ?? 1 ) }, worker ) );
	repos.forEach( ( repo, k ) => lines.push( `- ${ repo }: ${ results[ k ].length ? results[ k ].join( '; ' ) : 'nothing to heal' }` ) );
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
