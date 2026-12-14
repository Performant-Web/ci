// The six numbers (factory DECISIONS row 104; daily since Mike, 12-14 16:21:
// "do the 6 weekly numbers every day, since we are now wide open") and the
// stage timing that names the slow spot. A script, no model; the digest
// gathers the facts (digest-gate.mjs collect) and this file turns them into
// one block of the brief.
//
//   1. Distance to ship: open scope per plugin repo (ready, being worked on,
//      proposed, in a PR). Until issues carry a ship marker this is all open
//      scope, not v0.1 alone; the weekly change is the trend.
//   2. Merged PRs per repo in the window.
//   3. Cost per merged agent PR (list-price dollars from the run reports).
//   4. Wasted-run share: model runs that ended without success or in under
//      ten turns (a re-pick, a dead slot, a refused model call).
//   5. Waiting on the Owner: count and the oldest.
//   6. Quality: first-try merge rate (a merged agent PR whose issue needed no
//      follow-up run), defects found after merge (agent-filed issues and
//      reverts in the window), failed runs on main.
//   Stage timing, median minutes over the window's merged agent PRs:
//      ready → picked (queue), picked → PR open (developer), PR open →
//      verdict (reviewer), verdict → merged (gate and CI).
//
// Pure: numbers(), stageTimes(), median(), numbersMarkdown(). I/O in
// collectStages(). numbers.test.mjs covers them with fixtures.

const label = ( x, name ) => ( x.labels || [] ).some( ( l ) => ( l.name ?? l ) === name );
const short = ( repo ) => repo.split( '/' )[ 1 ];
const minutes = ( a, b ) => ( a && b ? Math.round( ( Date.parse( b ) - Date.parse( a ) ) / 6e4 ) : null );

export function median( xs ) {
	const v = xs.filter( ( x ) => typeof x === 'number' && ! Number.isNaN( x ) ).sort( ( a, b ) => a - b );
	if ( ! v.length ) return null;
	const m = Math.floor( v.length / 2 );
	return v.length % 2 ? v[ m ] : Math.round( ( v[ m - 1 ] + v[ m ] ) / 2 );
}

/** The issue a PR closes, from its body ("Closes #n"). */
export function closesIssue( body ) {
	const m = /\b(?:closes|fixes|resolves)\s+#(\d+)/i.exec( body || '' );
	return m ? Number( m[ 1 ] ) : null;
}

/**
 * One merged PR's stage times in minutes. issueEvents: the issue's timeline
 * (label events); reviews: the PR's reviews; pr: created_at, merged_at.
 * ready → picked uses the newest `ready` before the newest `agent-working`.
 */
export function stageTimes( { pr, issueEvents = [], reviews = [] } ) {
	const at = ( name ) => issueEvents.filter( ( e ) => e.event === 'labeled' && e.label?.name === name ).map( ( e ) => e.created_at ).sort();
	const picked = at( 'agent-working' ).filter( ( t ) => t <= pr.created_at ).at( -1 ) ?? null;
	const ready = at( 'ready' ).filter( ( t ) => ! picked || t <= picked ).at( -1 ) ?? null;
	const verdict = reviews.map( ( r ) => r.submitted_at ).filter( Boolean ).sort().find( ( t ) => t >= pr.created_at ) ?? null;
	return {
		queue: minutes( ready, picked ),
		developer: minutes( picked, pr.created_at ),
		reviewer: minutes( pr.created_at, verdict ),
		gate: minutes( verdict ?? pr.created_at, pr.merged_at ),
	};
}

/**
 * The six numbers from the digest's facts. f: merged (repo, author), agentRuns
 * (runs with repo, issue, mode, turns, outcome, cost), inFlight (repo, ready,
 * working, prs), needsHuman, waitingMike, failedMain, now; extras: proposed
 * per repo, agentFiled and reverts in the window, stages (stageTimes list),
 * plugins (the repos counted as plugins), bot (the agent login).
 */
export function numbers( f, { proposed = {}, agentFiled = 0, reverts = 0, stages = [], plugins = [], bot = 'performant-agent[bot]' } = {} ) {
	const runs = f.agentRuns?.runs ?? [];
	const mergedAgent = f.merged.filter( ( p ) => p.author === bot );
	const perRepo = ( repo ) => f.merged.filter( ( p ) => p.repo === repo ).length;
	const scope = plugins.map( ( repo ) => {
		const i = ( f.inFlight || [] ).find( ( x ) => x.repo === repo ) || { ready: [], working: 0, prs: [] };
		return { repo: short( repo ), open: i.ready.length + i.working + ( proposed[ repo ] ?? 0 ) + i.prs.length, ready: i.ready.length, working: i.working, proposed: proposed[ repo ] ?? 0, prs: i.prs.length, merged: perRepo( repo ) };
	} );
	const cost = runs.reduce( ( n, r ) => n + ( r.cost || 0 ), 0 );
	const wasted = runs.filter( ( r ) => ( r.outcome && r.outcome !== 'success' ) || ( typeof r.turns === 'number' && r.turns < 10 ) ).length;
	const followUps = new Set( runs.filter( ( r ) => r.mode && r.mode !== 'new' ).map( ( r ) => `${ r.repo }#${ r.issue }` ) );
	const firstTry = mergedAgent.filter( ( p ) => p.issue && ! followUps.has( `${ p.repo }#${ p.issue }` ) ).length;
	const waiting = [ ...( f.needsHuman || [] ), ...( f.waitingMike || [] ) ];
	const oldest = waiting.map( ( w ) => w.created_at ).filter( Boolean ).sort()[ 0 ] ?? null;
	return {
		scope,
		merged: { total: f.merged.length, agent: mergedAgent.length, byRepo: Object.fromEntries( scope.map( ( s ) => [ s.repo, s.merged ] ) ) },
		cost: { total: Math.round( cost * 100 ) / 100, perMergedPr: mergedAgent.length ? Math.round( ( cost / mergedAgent.length ) * 100 ) / 100 : null, runs: runs.length },
		wasted: { count: wasted, share: runs.length ? Math.round( ( wasted / runs.length ) * 100 ) : null },
		waiting: { count: waiting.length, oldestDays: oldest ? Math.round( ( f.now - Date.parse( oldest ) ) / 864e5 ) : null },
		quality: { firstTry, of: mergedAgent.filter( ( p ) => p.issue ).length, rate: mergedAgent.filter( ( p ) => p.issue ).length ? Math.round( ( firstTry / mergedAgent.filter( ( p ) => p.issue ).length ) * 100 ) : null, agentFiled, reverts, failedMain: ( f.failedMain || [] ).length },
		stages: { n: stages.length, queue: median( stages.map( ( s ) => s.queue ) ), developer: median( stages.map( ( s ) => s.developer ) ), reviewer: median( stages.map( ( s ) => s.reviewer ) ), gate: median( stages.map( ( s ) => s.gate ) ) },
	};
}

const m = ( x ) => ( x === null || x === undefined ? '–' : `${ x } min` );

/** The brief's "Numbers" block: one line per number, the stage line last. */
export function numbersMarkdown( n, hours = 24 ) {
	const L = [ `## Numbers (last ${ hours } h)` ];
	L.push( `- **Distance to ship** (open scope: ready / working / proposed / in PR): ${ n.scope.map( ( s ) => `${ s.repo } ${ s.open } (${ s.ready }/${ s.working }/${ s.proposed }/${ s.prs })` ).join( ', ' ) || 'no plugin repos' }` );
	L.push( `- **Merged PRs:** ${ n.merged.total } (${ n.merged.agent } by the developer): ${ Object.entries( n.merged.byRepo ).map( ( [ r, c ] ) => `${ r } ${ c }` ).join( ', ' ) }` );
	L.push( `- **Cost per merged PR:** ${ n.cost.perMergedPr === null ? '–' : `$${ n.cost.perMergedPr.toFixed( 2 ) }` } list price (${ n.cost.runs } runs, $${ n.cost.total.toFixed( 2 ) })` );
	L.push( `- **Wasted runs:** ${ n.wasted.count } of ${ n.cost.runs }${ n.wasted.share === null ? '' : ` (${ n.wasted.share }%)` }: ended without success or under ten turns` );
	L.push( `- **Waiting on you:** ${ n.waiting.count }${ n.waiting.oldestDays === null ? '' : `, oldest ${ n.waiting.oldestDays } d` }` );
	L.push( `- **Quality:** first-try merges ${ n.quality.firstTry } of ${ n.quality.of }${ n.quality.rate === null ? '' : ` (${ n.quality.rate }%)` }; after merge: ${ n.quality.agentFiled } agent-filed, ${ n.quality.reverts } reverts, ${ n.quality.failedMain } failed runs on main` );
	L.push( `- **Stage times** (median over ${ n.stages.n } merged PRs): ready → picked ${ m( n.stages.queue ) }, picked → PR ${ m( n.stages.developer ) }, PR → verdict ${ m( n.stages.reviewer ) }, verdict → merged ${ m( n.stages.gate ) }` );
	L.push( '' );
	return L;
}

/**
 * Stage times for the window's merged agent PRs (at most `max`, the newest),
 * and the counts the six numbers need beyond the digest's own facts.
 */
export async function collectStages( { api, f, plugins, bot = 'performant-agent[bot]', max = 40 } ) {
	const stages = [];
	const proposed = {};
	let agentFiled = 0;
	let reverts = 0;
	for ( const repo of plugins ) {
		const prop = await api( `repos/${ repo }/issues?state=open&labels=proposed&per_page=100`, { paginate: true } );
		proposed[ repo ] = prop.filter( ( i ) => ! i.pull_request ).length;
		const filed = await api( `repos/${ repo }/issues?state=all&labels=agent-filed&since=${ encodeURIComponent( f.since ) }&per_page=100`, { paginate: true } );
		agentFiled += filed.filter( ( i ) => ! i.pull_request && Date.parse( i.created_at ) >= Date.parse( f.since ) ).length;
	}
	reverts = f.merged.filter( ( p ) => /^revert\b/i.test( p.title || '' ) ).length;
	const mine = f.merged.filter( ( p ) => p.author === bot && plugins.includes( p.repo ) ).slice( 0, max );
	for ( const p of mine ) {
		const pr = await api( `repos/${ p.repo }/pulls/${ p.number }` );
		p.issue = closesIssue( pr.body );
		const issueEvents = p.issue ? await api( `repos/${ p.repo }/issues/${ p.issue }/events?per_page=100`, { paginate: true } ) : [];
		const reviews = await api( `repos/${ p.repo }/pulls/${ p.number }/reviews?per_page=100` );
		stages.push( stageTimes( { pr: { created_at: pr.created_at, merged_at: pr.merged_at }, issueEvents, reviews } ) );
	}
	return { stages, proposed, agentFiled, reverts };
}

export { label };
