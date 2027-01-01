// Tests for ops/heal.mjs: the three mechanical fixes, and that nothing else is touched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { approvedUnarmed, dependabotPlan, failedRequiredRuns, firstAttempts, gatePassed, graphql, healRepo, mergedSince, nightlyToFix, RULES, run, staleClaims, unarmedDependabot, unlabelledAgentIssues, runIdOf, unreviewed } from './heal.mjs';

const NOW = Date.parse( '2026-12-14T03:00:00Z' );
const H = 36e5;
const label = ( ...names ) => names.map( ( name ) => ( { name } ) );
const issue = ( number, labels, over = {} ) => ( { number, state: 'open', labels: label( ...labels ), user: { login: 'performant-agent[bot]' }, updated_at: new Date( NOW - 5 * H ).toISOString(), ...over } );
const claimed = ( number, hoursAgo, over = {} ) => issue( number, [ 'ready', 'agent-working' ], { events: [ { event: 'labeled', label: { name: 'agent-working' }, created_at: new Date( NOW - hoursAgo * H ).toISOString() } ], ...over } );
const agentPr = ( number, over = {} ) => ( { number: 90 + number, state: 'open', draft: false, head: { ref: `agent/${ number }-x` }, user: { login: 'performant-agent[bot]' }, auto_merge: null, ...over } );

test( 'rules: the 78 plugin repos, the bot, the developer workflow, 1 h, the state labels', () => {
	assert.equal( RULES.repos.length, 78 );
	assert.equal( RULES.bot, 'performant-agent[bot]' );
	assert.equal( RULES.workflow, 'developer.yml' );
	assert.equal( RULES.staleHours, 1 );
	assert.ok( RULES.stateLabels.includes( 'agent-filed' ) );
} );

test( 'a stale claim is one with no open agent PR, no run in flight, older than staleHours', () => {
	const issues = [ claimed( 1, 4 ), claimed( 2, 4 ), claimed( 3, 0.5 ), issue( 4, [ 'ready' ] ) ];
	const pulls = [ agentPr( 2 ) ];
	assert.deepEqual( staleClaims( { issues, pulls, runs: [], now: NOW } ).map( ( i ) => i.number ), [ 1 ], '#2 has a PR, #3 is fresh, #4 is not claimed' );
	assert.deepEqual( staleClaims( { issues, pulls, runs: [ { status: 'in_progress' } ], now: NOW } ), [], 'a run in flight may own any claim: free nothing' );
	assert.deepEqual( staleClaims( { issues, pulls, runs: [ { status: 'completed' } ], now: NOW } ).map( ( i ) => i.number ), [ 1 ] );
} );

test( 'Dependabot PRs without auto-merge are armed; drafts, armed ones and other authors are not', () => {
	const pulls = [
		{ number: 7, state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null },
		{ number: 8, state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: { merge_method: 'squash' } },
		{ number: 9, state: 'open', draft: true, user: { login: 'dependabot[bot]' }, auto_merge: null },
		agentPr( 5 ),
	];
	assert.deepEqual( unarmedDependabot( pulls ).map( ( p ) => p.number ), [ 7 ] );
} );

test( 'an issue the bot opened with no state label gets agent-filed; labelled ones and other authors are left', () => {
	const issues = [ issue( 10, [] ), issue( 11, [ 'bug' ] ), issue( 12, [ 'ready' ] ), issue( 13, [ 'agent-filed' ] ), issue( 14, [], { user: { login: 'Mike-pw' } } ), issue( 15, [], { pull_request: {} } ) ];
	assert.deepEqual( unlabelledAgentIssues( issues, 'performant-agent[bot]' ).map( ( i ) => i.number ), [ 10, 11 ] );
} );

const waiting = ( n, { desc = 'Waiting for the lead', checks = [ { name: 'dev-check', status: 'completed', conclusion: 'success' } ], reviews = [], labels = [], draft = false, sha = 'abc1234def' } = {} ) => ( {
	pr: { number: n, state: 'open', draft, labels: labels.map( ( name ) => ( { name } ) ), head: { ref: `agent/${ n }-x`, sha } },
	gate: { statuses: [ { context: 'risk-gate', state: 'pending', description: desc } ] },
	checks: { check_runs: checks },
	reviews,
} );

test( 'unreviewed: pending "Waiting for the lead", every check green, no reviewer review on the head', () => {
	const ok = waiting( 1 );
	const reviewed = waiting( 2, { reviews: [ { user: { login: 'performant-reviewer[bot]' }, commit_id: 'abc1234def' } ] } );
	const oldReview = waiting( 3, { reviews: [ { user: { login: 'performant-reviewer[bot]' }, commit_id: 'older' } ] } );
	const red = waiting( 4, { checks: [ { name: 'dev-check', status: 'completed', conclusion: 'failure' } ] } );
	const running = waiting( 5, { checks: [ { name: 'lint', status: 'in_progress', conclusion: null } ] } );
	const forMike = waiting( 6, { desc: 'Waiting for Mike' } );
	const draft = waiting( 7, { draft: true } );
	const gateRunning = waiting( 8, { checks: [ { name: 'risk-gate (decide)', status: 'queued', conclusion: null }, { name: 'review / guard', status: 'in_progress', conclusion: null }, { name: 'dev-check', status: 'completed', conclusion: 'success' } ] } );
	assert.deepEqual( unreviewed( [ ok, reviewed, oldReview, red, running, forMike, draft, gateRunning ] ).map( ( p ) => p.number ), [ 1, 3, 8 ] );
} );

test( 'healRepo does the four things with one write each, and a dry run writes nothing', async () => {
	const issues = [ claimed( 1, 4 ), issue( 10, [] ) ];
	const pulls = [
		{ number: 7, node_id: 'PR_7', state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/x', sha: 'd1' }, base: { sha: 'm1' }, labels: [] },
		{ number: 8, state: 'open', draft: false, user: { login: 'performant-agent[bot]' }, auto_merge: {}, head: { ref: 'agent/5-x', sha: 'a8' }, labels: [] },
	];
	const writes = [];
	const api = async ( path, { method = 'GET', body } = {} ) => {
		if ( method !== 'GET' ) {
			writes.push( { method, path, body } );
			return {};
		}
		if ( /issues\?state=open/.test( path ) ) {
			return issues;
		}
		if ( /pulls\?state=open/.test( path ) ) {
			return pulls;
		}
		if ( /runs\?per_page/.test( path ) ) {
			return { workflow_runs: [ { status: 'completed' } ] };
		}
		if ( /issues\/1\/events/.test( path ) ) {
			return issues[ 0 ].events;
		}
		if ( /commits\/d1\/status/.test( path ) ) {
			return { statuses: [ { context: 'risk-gate', state: 'pending', description: 'Waiting for the lead' } ] };
		}
		if ( /commits\/a8\/status/.test( path ) ) {
			return { statuses: [ { context: 'risk-gate', state: 'pending', description: 'Waiting for the lead' } ] };
		}
		if ( /check-runs/.test( path ) ) {
			return { check_runs: [ { name: 'dev-check', status: 'completed', conclusion: 'success' } ] };
		}
		if ( /pulls\/7\/reviews/.test( path ) ) {
			return [];
		}
		if ( /pulls\/8\/reviews/.test( path ) ) {
			return [ { user: { login: 'performant-reviewer[bot]' }, commit_id: 'a8' } ];
		}
		if ( /commits\/HEAD$/.test( path ) ) return { sha: 'm1' };
		throw new Error( `no fixture for ${ path }` );
	};
	const did = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW } );
	assert.equal( did.length, 4, did.join( '; ' ) );
	assert.deepEqual( writes.map( ( w ) => `${ w.method } ${ w.path.replace( 'repos/Performant-Web/x/', '' ) }` ), [
		'DELETE issues/1/labels/agent-working', 'POST issues/1/comments', 'POST https://api.github.com/graphql', 'POST actions/workflows/review.yml/dispatches', 'POST issues/10/labels',
	] );
	assert.match( writes[ 2 ].body.query, /enablePullRequestAutoMerge/ );
	assert.deepEqual( writes[ 2 ].body.variables, { id: 'PR_7' } );
	assert.deepEqual( writes[ 3 ].body, { ref: 'main', inputs: { pr: '7' } } );
	writes.length = 0;
	const dry = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW, dry: true } );
	assert.equal( dry.length, 4 );
	assert.equal( writes.length, 0, 'a dry run only reads' );
	const md = await run( { api, repos: [ 'Performant-Web/x' ], now: NOW, dry: true } );
	assert.match( md, /### Heal, 2026-12-14T03:00:00.000Z \(dry run\)\n\n- Performant-Web\/x: freed #1/ );
} );

// alarms.yml's heal job: the token's repos equal the rules' repos; write only on issues and PRs; reads actions.
test( 'one failing rule is one line; the other rules still run', async () => {
	const issues = [ claimed( 1, 4 ), issue( 10, [] ) ];
	const writes = [];
	const api = async ( path, { method = 'GET', body } = {} ) => {
		if ( /graphql/.test( path ) ) throw new Error( 'POST graphql: 404 not found' );
		if ( method !== 'GET' ) { writes.push( path ); return {}; }
		if ( /issues\?state=open/.test( path ) ) return issues;
		if ( /pulls\?state=open/.test( path ) ) return [ { number: 7, node_id: 'PR_7', state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/x', sha: 'd1' }, base: { sha: 'm1' }, labels: [] } ];
		if ( /runs\?per_page/.test( path ) ) return { workflow_runs: [] };
		if ( /issues\/1\/events/.test( path ) ) return issues[ 0 ].events;
		if ( /commits\/d1\/status/.test( path ) ) return { statuses: [] };
		if ( /check-runs/.test( path ) ) return { check_runs: [] };
		if ( /reviews/.test( path ) ) return [];
		if ( /commits\/HEAD$/.test( path ) ) return { sha: 'm1' };
		throw new Error( `no fixture for ${ path }` );
	};
	const did = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW } );
	assert.ok( did.some( ( d ) => /^dependabot: error: POST graphql: 404/.test( d ) ), did.join( '; ' ) );
	assert.ok( writes.some( ( w ) => /issues\/10\/labels/.test( w ) ), 'agent-filed still ran after the failure' );
} );

test( 'unreviewed: a check run with a conclusion counts as finished even if its status is in_progress', () => {
	const w = waiting( 9, { checks: [ { name: 'agent-files', status: 'in_progress', conclusion: 'success' } ] } );
	assert.deepEqual( unreviewed( [ w ] ).map( ( p ) => p.number ), [ 9 ] );
} );

test( 'alarms.yml heal job: token repos match the rules; writes issues, pull requests and the one merge', () => {
	const yml = readFileSync( new URL( '../.github/workflows/alarms.yml', import.meta.url ), 'utf8' );
	const at = yml.indexOf( '\n  heal:\n' );
	assert.ok( at >= 0, 'a heal job' );
	const job = yml.slice( at );
	const repos = /repositories: ([^\n]+)/.exec( job )[ 1 ].split( ',' ).map( ( r ) => `Performant-Web/${ r.trim() }` );
	assert.deepEqual( repos, RULES.repos );
	assert.match( job, /permission-issues: write/ );
	assert.match( job, /permission-pull-requests: write/ );
	assert.match( job, /permission-actions: write/, 'dispatches review.yml (rule 4)' );
	assert.match( job, /permission-contents: write/, 'merges a Dependabot PR the gate has passed (rule 2)' );
	assert.doesNotMatch( job, /permission-workflows/ );
	assert.match( job, /run: node ops\/heal\.mjs/ );
} );

const nightly = ( number, labels = [], over = {} ) => issue( number, labels, { title: 'Nightly: bin/check --full fails on main', user: { login: 'github-actions[bot]' }, body: 'The log.', ...over } );

const fix = ( number, state, closed_at = null ) => issue( number, [ 'ready', 'priority:1' ], { state, closed_at, title: 'Fix the failing nightly (#4)' } );
const at = { 4: '2026-12-14T01:00:00Z', 9: '2026-12-14T02:00:00Z' };

test( 'nightlyToFix: the oldest; none while our fix is open, or closed after the newest failure', () => {
	const issues = [ nightly( 9 ), nightly( 4 ) ];
	const pick = ( fixes ) => nightlyToFix( { issues, fixes, failedAt: at } )?.number ?? null;
	assert.equal( pick( [] ), 4 );
	assert.equal( pick( [ fix( 20, 'open' ) ] ), null );
	assert.equal( pick( [ fix( 20, 'closed', '2026-12-14T02:30:00Z' ) ] ), null, 'the next nightly decides' );
	assert.equal( pick( [ fix( 20, 'closed', '2026-12-14T01:30:00Z' ) ] ), 4, '#9 failed again after the fix' );
	assert.equal( pick( [ { ...fix( 20, 'open' ), user: { login: 'someone' } } ] ), 4, "an outsider's issue doesn't hold it back" );
	const other = [ nightly( 4, [], { user: { login: 'someone' } } ), nightly( 5, [], { title: 'A bug' } ), nightly( 6, [], { state: 'closed' } ), nightly( 7, [], { pull_request: {} } ) ];
	assert.equal( nightlyToFix( { issues: other, fixes: [], failedAt: {} } ), null );
} );

test( 'healRepo files one fix issue for the nightly failures, and writes nothing on a dry run', async () => {
	for ( const dry of [ false, true ] ) {
		const writes = [];
		const api = async ( path, o = {} ) => {
			if ( o.method ) return void writes.push( [ o.method, path, o.body ] );
			return path.includes( '/issues?state=open' ) ? [ nightly( 9 ), nightly( 4 ) ] : path.includes( 'dev-nightly.yml/runs?' ) ? { workflow_runs: [ { created_at: '2026-12-13T00:00:00Z' } ] } : path.includes( '/runs?' ) ? { workflow_runs: [] } : path.includes( '/pulls?state=closed' ) ? [ { number: 31, title: 'Adds a route', merged_at: '2026-12-13T05:00:00Z', user: { login: RULES.bot } } ] : path.includes( '/comments' ) ? [ { user: { login: 'github-actions[bot]' }, created_at: at[ 4 ] } ] : [];
		};
		const did = await healRepo( { api, repo: 'o/r', bot: RULES.bot, now: NOW, dry } );
		assert.deepEqual( did, [ 'filed a fix issue for the nightly failure #4: nobody was on it' ] );
		assert.equal( writes.length, dry ? 0 : 1 );
		if ( dry ) continue;
		const [ method, path, body ] = writes[ 0 ];
		assert.deepEqual( [ method, path, body.title, body.labels ], [ 'POST', 'repos/o/r/issues', 'Fix the failing nightly (#4)', [ 'ready', 'priority:1', 'effort:high' ] ] );
		assert.match( body.body, /#4 \(also open: #9\)/ );
		assert.match( body.body, /\n## Decisions\n/ );
		assert.match( body.body, /Last pass: 2026-12-13T00:00:00Z\.\n\n- `#31` Adds a route\n/ );
	}
} );

test( 'mergedSince: newest first, after the last pass, no Dependabot, capped; everything when it never passed', () => {
	const pr = ( number, merged_at, login = RULES.bot ) => ( { number, merged_at, title: `T\`${ number }\nx`, user: { login } } );
	const pulls = [ pr( 1, '2026-12-13T01:00:00Z' ), pr( 2, '2026-12-13T03:00:00Z' ), pr( 3, '2026-12-13T04:00:00Z' ), pr( 4, null ), pr( 5, '2026-12-13T05:00:00Z', 'dependabot[bot]' ) ];
	assert.deepEqual( mergedSince( pulls, '2026-12-13T02:00:00Z' ), [ '- `#3` T 3 x', '- `#2` T 2 x' ] );
	assert.deepEqual( mergedSince( pulls, null, 1 ), [ '- `#3` T 3 x', '- and 2 older' ] );
} );

test( 'healRepo stops after maxTries fixes of one nightly issue: a person gets it, once', async () => {
	for ( const labels of [ [], [ 'needs-human' ] ] ) {
		const writes = [];
		const done = [ 20, 21, 22 ].map( ( n ) => fix( n, 'closed', '2026-12-13T00:00:00Z' ) );
		const api = async ( path, o = {} ) => {
			if ( o.method ) return void writes.push( [ path, o.body.labels ?? 'comment' ] );
			return path.includes( '/issues?state=open' ) ? [ nightly( 4, labels ) ] : path.includes( '/issues?state=all' ) ? done : path.includes( '/runs?' ) ? { workflow_runs: [] } : path.includes( '/comments' ) ? [ { user: { login: 'github-actions[bot]' }, created_at: at[ 4 ] } ] : [];
		};
		await healRepo( { api, repo: 'o/r', bot: RULES.bot, now: NOW } );
		assert.deepEqual( writes, labels.length ? [] : [ [ 'repos/o/r/issues/4/comments', 'comment' ], [ 'repos/o/r/issues/4/labels', [ 'needs-human' ] ] ] );
	}
} );

// 12-25: GitHub answered the auto-merge mutation with 200 and `errors` ("Pull request is in clean status") for 171
// approved, green Dependabot PRs; heal reported them armed and none merged.
test( 'graphql throws on errors; a Dependabot PR that can already merge is merged only when the gate passed', async () => {
	await assert.rejects( graphql( async () => ( { errors: [ { message: 'Pull request Pull request is in clean status' } ] } ), 'q', {} ), /clean status/ );
	assert.equal( gatePassed( { statuses: [ { context: 'risk-gate', state: 'success' } ] } ), true );
	assert.equal( gatePassed( { statuses: [ { context: 'risk-gate', state: 'pending' }, { context: 'other', state: 'success' } ] } ), false );
	const heal = async ( gate, error = 'Pull request Pull request is in clean status' ) => {
		const writes = [];
		const api = async ( path, { method = 'GET', body } = {} ) => {
			if ( /graphql/.test( path ) ) return { errors: [ { message: error } ] };
			if ( method !== 'GET' ) { writes.push( { path, body } ); return {}; }
			if ( /issues\?state=open/.test( path ) ) return [];
			if ( /pulls\?state=open/.test( path ) ) return [ { number: 7, node_id: 'PR_7', state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/x', sha: 'd1' }, base: { sha: 'm1' }, labels: [ { name: 'lead-approved' } ] } ];
			if ( /runs\?per_page/.test( path ) ) return { workflow_runs: [] };
			if ( /commits\/d1\/status/.test( path ) ) return { statuses: [ { context: 'risk-gate', state: gate } ] };
			if ( /commits\/HEAD$/.test( path ) ) return { sha: 'm1' };
		throw new Error( `no fixture for ${ path }` );
		};
		return { did: await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW } ), writes };
	};
	const ok = await heal( 'success' );
	assert.deepEqual( ok.writes, [ { path: 'repos/Performant-Web/x/pulls/7/merge', body: { merge_method: 'squash', sha: 'd1' } } ] );
	assert.match( ok.did.join( '; ' ), /merged Dependabot #7/ );
	const held = await heal( 'pending' );
	assert.deepEqual( held.writes, [], 'the gate has not passed it: nothing is merged' );
	assert.match( held.did.join( '; ' ), /dependabot: error: graphql: .*clean status/ );
	const other = await heal( 'success', 'Something else' );
	assert.deepEqual( other.writes, [], 'any other refusal is reported, not merged' );
} );

// 12-26: two Dependabot npm PRs, each built on the old main, both armed and merged six minutes apart;
// together they left package-lock.json out of sync, and `npm ci` failed on main in ~73 repos.
test( 'dependabotPlan: one Dependabot PR at a time, and only one built on the current main', () => {
	const dep = ( number, base, extra = {} ) => ( { number, state: 'open', draft: false, user: { login: 'dependabot[bot]' }, base: { sha: base }, auto_merge: null, ...extra } );
	assert.deepEqual( dependabotPlan( [ dep( 5, 'main1' ), dep( 4, 'main1' ) ], 'main1' ).arm.map( ( p ) => p.number ), [ 4 ], 'the oldest up-to-date one, alone' );
	const npm = ( n, base ) => dep( n, base, { head: { ref: `dependabot/npm_and_yarn/x-${ n }` } } );
	const gha = ( n, base ) => dep( n, base, { head: { ref: `dependabot/github_actions/x-${ n }` } } );
	assert.deepEqual( dependabotPlan( [ npm( 4, 'old' ), npm( 5, 'old' ) ], 'main1' ), { arm: [], waiting: [ npm( 4, 'old' ) ] }, 'lock-file bumps behind main: arm nothing, wait for Dependabot' );
	assert.deepEqual( dependabotPlan( [ npm( 4, 'old' ), gha( 6, 'old' ), gha( 7, 'old' ) ], 'main1' ).arm.map( ( p ) => p.number ), [ 6 ], '01-01: the oldest GitHub Actions bump is armed even behind main (no lock file, main not strict)' );
	assert.deepEqual( dependabotPlan( [ gha( 6, 'old' ), npm( 8, 'main1' ) ], 'main1' ).arm.map( ( p ) => p.number ), [ 8 ], 'one built on the current main comes first' );
	assert.deepEqual( dependabotPlan( [ dep( 4, 'main1', { auto_merge: {} } ), dep( 5, 'main1' ) ], 'main1' ), { arm: [], waiting: [] }, 'one already armed: wait for it' );
	assert.deepEqual( dependabotPlan( [ { number: 9, state: 'open', draft: false, user: { login: 'performant-agent[bot]' }, base: { sha: 'x' } } ], 'main1' ), { arm: [], waiting: [] }, 'not Dependabot: nothing' );
} );

const check = ( name, conclusion, runId ) => ( { name, status: 'completed', conclusion, details_url: `https://github.com/o/r/actions/runs/${ runId }/job/1` } );

test( 'rerun: a failed required check on an agent PR, once per workflow run, first attempt only', () => {
	const items = [
		{ pr: agentPr( 1 ), checks: { check_runs: [ check( 'dev-check', 'failure', 11 ), check( 'lint', 'success', 12 ) ] } },
		{ pr: agentPr( 2 ), checks: { check_runs: [ check( 'dev-check', 'timed_out', 21 ), check( 'plugin-check', 'failure', 21 ) ] } },
		{ pr: agentPr( 3 ), checks: { check_runs: [ check( 'CodeQL', 'failure', 31 ), check( 'risk-gate (decide)', 'failure', 32 ) ] } },
		{ pr: agentPr( 4 ), checks: { check_runs: [ check( 'dev-check', 'cancelled', 41 ) ] } },
		{ pr: agentPr( 7 ), checks: { check_runs: [ check( 'dev-check', 'cancelled', 71 ), check( 'dev-check', 'success', 72 ) ] } },
		{ pr: agentPr( 8 ), checks: { check_runs: [ check( 'dev-check', 'cancelled', 81 ), { ...check( 'dev-check', null, 82 ), status: 'in_progress' } ] } },
		{ pr: agentPr( 5, { draft: true } ), checks: { check_runs: [ check( 'dev-check', 'failure', 51 ) ] } },
		{ pr: agentPr( 6, { head: { ref: 'lead/x' } } ), checks: { check_runs: [ check( 'dev-check', 'failure', 61 ) ] } },
	];
	const failed = failedRequiredRuns( items );
	assert.deepEqual( failed.map( ( f ) => [ f.pr.number, f.runId ] ), [ [ 91, 11 ], [ 92, 21 ], [ 94, 41 ] ], 'one entry per run; a cancelled check with no other run (#4), not one a newer run replaced (#7, #8); not CodeQL or the gate, drafts or non-agent branches' );
	assert.deepEqual( firstAttempts( failed, { 11: 1, 21: 2 } ).map( ( f ) => f.runId ), [ 11 ], 'run 21 was already re-run' );
	assert.deepEqual( firstAttempts( failed, {} ), [], 'an unknown attempt is not re-run' );
} );

test( 'rerun: the run id comes from the check run details_url; non-Actions checks have none', () => {
	assert.equal( runIdOf( check( 'lint', 'failure', 123 ) ), 123 );
	assert.equal( runIdOf( { details_url: 'https://github.com/o/r/runs/9' } ), null );
	assert.deepEqual( RULES.rerun.checks, [ 'lint', 'plugin-check', 'scripts', 'dev-check', 'secrets', 'workflows' ] );
	assert.equal( RULES.rerun.maxAttempt, 1 );
} );

test( 'approved: an open, non-draft PR with mike-approved or lead-approved and no auto-merge', () => {
	const pr = ( n, o = {} ) => ( { number: n, state: 'open', draft: false, auto_merge: null, labels: [], ...o } );
	const got = approvedUnarmed( [
		pr( 1, { labels: [ { name: 'mike-approved' } ] } ),
		pr( 2, { labels: [ { name: 'lead-approved' } ] } ),
		pr( 3, { labels: [ { name: 'mike-approved' } ], auto_merge: { merge_method: 'squash' } } ),
		pr( 4, { labels: [ { name: 'mike-approved' } ], draft: true } ),
		pr( 5, { labels: [ { name: 'needs-human' } ] } ),
		pr( 6, { labels: [ { name: 'mike-approved' } ], state: 'closed' } ),
		pr( 7, { labels: [ { name: 'mike-approved' } ], user: { login: 'dependabot[bot]' } } ),
	] );
	assert.deepEqual( got.map( ( p ) => p.number ), [ 1, 2 ] );
} );

test( 'run: repos healed a few at a time, the report in the repos\' order (rules.concurrency)', async () => {
	let inFlight = 0, peak = 0;
	const api = async ( path ) => {
		inFlight++; peak = Math.max( peak, inFlight );
		await new Promise( ( r ) => setTimeout( r, 2 ) );
		inFlight--;
		return path.includes( '/runs' ) ? { workflow_runs: [] } : path.includes( '/commits/HEAD' ) ? { sha: 'x' } : [];
	};
	const repos = [ 'O/a', 'O/b', 'O/c', 'O/d', 'O/e' ];
	const out = await run( { api, repos, bot: 'b', now: Date.now(), dry: true, rules: { ...RULES, concurrency: 3 } } );
	assert.ok( peak > 1 && peak <= 3 * 4, `ran at once: ${ peak }` );
	assert.deepEqual( out.split( '\n' ).filter( ( l ) => l.startsWith( '- ' ) ).map( ( l ) => l.slice( 2, 5 ) ), repos );
} );

test( 'heal never pushes to a Dependabot branch: a push re-tiers it and drops its approval (01-01)', async () => {
	const writes = [];
	const api = async ( path, { method = 'GET', body } = {} ) => {
		if ( method !== 'GET' ) { writes.push( `${ method } ${ path }` ); return {}; }
		if ( /issues\?state=open/.test( path ) ) return [];
		if ( /pulls\?state=open/.test( path ) ) return [ { number: 7, node_id: 'PR_7', state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/npm_and_yarn/x', sha: 'd1' }, base: { sha: 'old' }, labels: [] } ];
		if ( /runs\?per_page/.test( path ) ) return { workflow_runs: [] };
		if ( /check-runs/.test( path ) ) return { check_runs: [] };
		if ( /reviews/.test( path ) ) return [];
		if ( /commits\/HEAD$/.test( path ) ) return { sha: 'main1' };
		if ( /status$/.test( path ) ) return { statuses: [] };
		if ( /compare\/old\.\.\.main1/.test( path ) ) return { files: [ { filename: 'package-lock.json' } ] };
		if ( /pulls\/7\/files/.test( path ) ) return [ { filename: 'package.json' }, { filename: 'package-lock.json' } ];
		throw new Error( `no fixture for ${ path }` );
	};
	const did = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW } );
	assert.ok( did.some( ( d ) => /#7 is behind main, which changed its files/.test( d ) ), did.join( '; ' ) );
	assert.ok( ! writes.some( ( w ) => /update-branch|issues\/7\/comments/.test( w ) ), writes.join( '\n' ) );
} );

test( 'a lock-file bump behind main is armed when main changed none of its files (01-01, click-to-load-embeds#107)', async () => {
	const did = await healRepo( { api: async ( path, { method = 'GET' } = {} ) => {
		if ( method !== 'GET' ) return {};
		if ( /issues\?state=open/.test( path ) ) return [];
		if ( /pulls\?state=open/.test( path ) ) return [ { number: 7, node_id: 'PR_7', state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/npm_and_yarn/x', sha: 'd1' }, base: { sha: 'old' }, labels: [] } ];
		if ( /runs\?per_page/.test( path ) ) return { workflow_runs: [] };
		if ( /check-runs/.test( path ) ) return { check_runs: [] };
		if ( /reviews/.test( path ) ) return [];
		if ( /commits\/HEAD$/.test( path ) ) return { sha: 'main1' };
		if ( /status$/.test( path ) ) return { statuses: [] };
		if ( /compare\/old\.\.\.main1/.test( path ) ) return { files: [ { filename: '.github/workflows/ci.yml' } ] };
		if ( /pulls\/7\/files/.test( path ) ) return [ { filename: 'package.json' }, { filename: 'package-lock.json' } ];
		throw new Error( `no fixture for ${ path }` );
	}, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW, dry: true } );
	assert.ok( did.some( ( d ) => /armed auto-merge on Dependabot #7/.test( d ) ), did.join( '; ' ) );
} );
