// Unit tests for the effort rollup and the what-broke log (factory#385).
// Hand-built shapes, as the API and the run report give them: nothing here is
// copied from a private repo.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RULES, appendRows, broke, join, logRow, median, parseReport, rollup, run, signals } from './effort.mjs';

const REPO = 'Performant-Web/performant-example';
const runUrl = ( id ) => `https://github.com/${ REPO }/actions/runs/${ id }`;
const wfRun = ( id, at, minutes, conclusion = 'success' ) => ( { id, status: 'completed', conclusion, created_at: at, run_started_at: at, updated_at: new Date( new Date( at ).getTime() + minutes * 6e4 ).toISOString(), html_url: runUrl( id ) } );
const data = ( issue, cost, extra = {} ) => ( { finished: true, outcome: 'success', model: 'claude-opus-5-5', turns: 40, minutes: 10, model_minutes: 8, parts: 1, tokens: { total: 1000 }, cost_usd: cost, tool_calls: {}, tool_errors: 0, rereads: 0, repo: REPO, issue, mode: 'new', effort: 'medium', ...extra } );
const comment = ( id, on, number, json ) => ( { html_url: `https://github.com/${ REPO }/${ on }/${ number }#issuecomment-${ id }`, created_at: '2026-12-12T10:00:00Z', body: `### Agent run report\n\nRun: ${ runUrl( id ) }\n\n<!-- agent-run ${ JSON.stringify( json ) } -->\n` } );
const pull = ( number, issue, merged ) => ( { number, state: merged ? 'closed' : 'open', merged_at: merged ? '2026-12-12T12:00:00Z' : null, head: { ref: `agent/${ issue }-thing` } } );

test( 'median: odd, even, and nothing', () => {
	assert.equal( median( [ 3, 1, 2 ] ), 2 );
	assert.equal( median( [ 4, 1, 2, 3 ] ), 2.5 );
	assert.equal( median( [ null ] ), null );
} );

test( 'parseReport reads the JSON, the run and where it was posted; other comments are null', () => {
	const r = parseReport( comment( 7, 'pull', 12, data( 5, 1.5 ) ) );
	assert.equal( r.run, 7 );
	assert.equal( r.runRepo, REPO );
	assert.equal( r.on, 'pull' );
	assert.equal( r.number, 12 );
	assert.equal( r.cost_usd, 1.5 );
	assert.equal( parseReport( { body: 'Agent run started', html_url: '' } ), null );
	assert.equal( parseReport( { body: '<!-- agent-run {not json} -->', html_url: '' } ), null );
} );

test( 'join: a run with a report worked, one without was idle or failed; the PR is the issue\'s agent branch', () => {
	const entries = join( {
		repo: REPO,
		runs: [ wfRun( 1, '2026-12-12T10:00:00Z', 20 ), wfRun( 2, '2026-12-12T10:30:00Z', 0.4 ), wfRun( 3, '2026-12-12T11:00:00Z', 5, 'failure' ) ],
		reports: [
			parseReport( comment( 1, 'pull', 12, data( 5, 1.5 ) ) ),
			// Another repo's run with the same id is not this run's report.
			{ ...parseReport( comment( 2, 'pull', 12, data( 5, 9 ) ) ), runRepo: 'Performant-Web/other' },
		],
		pulls: [ pull( 12, 5, true ), pull( 13, 50, false ) ],
		jobs: { 3: [ { name: `run (${ REPO })`, steps: [ { name: 'Dev stack', conclusion: 'failure' }, { name: 'Agent', conclusion: 'skipped' } ] } ] },
	} );
	assert.deepEqual( entries.map( ( e ) => e.kind ), [ 'worked', 'idle', 'failed' ] );
	assert.equal( entries[ 0 ].units, 1.5 );
	assert.equal( entries[ 0 ].jobMinutes, 20 );
	assert.deepEqual( entries[ 0 ].pr, { number: 12, merged: true, state: 'closed' } );
	assert.equal( entries[ 2 ].failedStep, 'run: Dev stack' );
} );

const entry = ( id, issue, cost, { at = '2026-12-12T10:00:00Z', job = 12, on = 'pull', conclusion = 'success', pr = { number: 100 + issue, merged: false, state: 'open' }, ...extra } = {} ) => ( {
	repo: REPO, id, url: runUrl( id ), at, conclusion, jobMinutes: job, kind: 'worked', failedStep: null,
	report: { ...data( issue, cost, extra ), on }, issue, units: cost, pr: on === 'pull' ? pr : null,
} );

test( 'broke: a failed run, a bad ending, a follow-up, a long wait, and runs without a PR', () => {
	const rows = broke( [
		{ repo: REPO, id: 1, url: runUrl( 1 ), at: '2026-12-12T09:00:00Z', conclusion: 'failure', jobMinutes: 3, kind: 'failed', failedStep: 'run: Dev stack', report: null, issue: null, units: null, pr: null },
		entry( 2, 5, 2, { outcome: 'error_max_turns', turns: 80 } ),
		entry( 3, 5, 0.5, { mode: 'resume' } ),
		entry( 4, 6, 1, { job: 40, minutes: 6, parts: 2 } ),
		entry( 5, 7, 0.2, { on: 'issues' } ),
		entry( 6, 8, 1 ), // nothing wrong
	] );
	assert.deepEqual( rows.map( ( r ) => r.key ), [ 1, 2, 3, 4, 5 ] );
	assert.match( rows[ 0 ].what, /ended as `failure` before the model reported/ );
	assert.equal( rows[ 0 ].why, 'Step: run: Dev stack.' );
	assert.match( rows[ 1 ].what, /`error_max_turns` after 80 turns \(2 units\)/ );
	assert.match( rows[ 2 ].what, /Reworked: a follow-up run on PR #105/ );
	assert.match( rows[ 3 ].what, /The job ran 40 min; the agent worked 6\. The other 34 min were waiting \(a background task woke it 1 time\)/ );
	assert.match( rows[ 4 ].what, /^A run ended without a PR \(0\.2 units\)/ );
	assert.equal( rows[ 4 ].issue, 'example#7' );
} );

// factory#387: activity-log#4 was picked 32 times in a row.
test( 'broke: an issue picked again and again is one row, under its first run', () => {
	const picks = [ 0, 1, 2, 3 ].map( ( i ) => entry( 10 + i, 4, 0.2, { on: 'issues', at: `2026-12-12T1${ i }:28:00Z` } ) );
	const rows = broke( picks );
	assert.equal( rows.length, 1 );
	assert.equal( rows[ 0 ].key, 10 );
	assert.match( rows[ 0 ].what, /^Picked 4 times up to 12-12 13:28 UTC; each run stopped without a PR \(0\.8 units in all\)/ );
} );

test( 'broke: an old report (no parts) is not judged on waiting', () => {
	const old = entry( 4, 6, 1, { job: 40, minutes: 0.3 } );
	delete old.report.parts;
	assert.deepEqual( broke( [ old ] ), [] );
} );

test( 'appendRows: new rows go after the table, a run already there is skipped, nothing else changes', () => {
	const row = { key: 5, at: '2026-12-12T10:00:00Z', url: runUrl( 5 ), issue: 'example#7', what: 'A | pipe\nand a line', why: 'a \\ backslash' };
	const body = [ 'Intro.', '', '| Date | Run | Issue | What happened | Why | Fix or rule |', '| --- | --- | --- | --- | --- | --- |', `| 12-11 | [1](${ runUrl( 1 ) }) | example#1 | Old. | A person wrote this. | A rule. |`, '', '---', 'Footer' ].join( '\n' );
	const next = appendRows( body, [ row, { ...row, key: 1 } ] );
	assert.equal( next.added, 1 );
	const lines = next.body.split( '\n' );
	assert.equal( lines[ 4 ], body.split( '\n' )[ 4 ], 'the old row is untouched' );
	assert.equal( lines[ 5 ], logRow( row ) );
	assert.match( lines[ 5 ], /A \\\| pipe and a line/ );
	assert.ok( lines[ 5 ].includes( 'a \\\\ backslash' ), 'a backslash is escaped too' );
	assert.deepEqual( lines.slice( 6 ), [ '', '---', 'Footer' ] );
	assert.deepEqual( appendRows( next.body, [ row ] ), { body: next.body, added: 0 } );
	// A body without a table gets one.
	assert.match( appendRows( 'Intro.', [ row ] ).body, /\| Date \| Run \|[\s\S]*\| 12-12 \| \[5\]/ );
} );

test( 'signals: what a heavy run\'s report says', () => {
	assert.deepEqual( signals( entry( 1, 5, 2 ) ), [] );
	assert.deepEqual( signals( entry( 1, 5, 2, { mode: 'resume', turns: 80, job: 50, minutes: 30, model_minutes: 9, tool_calls: { 'mcp__dev-tools__check': 5, Bash: 30 }, tool_errors: 9, rereads: 8 } ) ),
		[ 'follow-up', 'at the turn limit', 'waited 20 min', 'tools ran 21 of its 30 min', '5 check runs', '9 failed tool calls', '8 repeat reads' ] );
	const old = entry( 1, 5, 2 );
	delete old.report.parts;
	assert.deepEqual( signals( old ), [ 'old report (last part only)' ] );
} );

test( 'rollup: totals, per merged PR, the heavy share, by repo and by issue', () => {
	const entries = [
		entry( 1, 5, 4, { pr: { number: 12, merged: true, state: 'closed' } } ),
		entry( 2, 5, 1, { mode: 'resume', pr: { number: 12, merged: true, state: 'closed' } } ),
		entry( 3, 6, 0.5 ),
		entry( 4, 7, 0.5, { on: 'issues' } ),
		{ ...entry( 5, 8, null ), units: null },
		{ repo: REPO, id: 6, url: runUrl( 6 ), at: '2026-12-12T09:00:00Z', conclusion: 'success', jobMinutes: 0.4, kind: 'idle', failedStep: null, report: null, issue: null, units: null, pr: null },
	];
	const md = rollup( entries, { from: '2026-12-07T00:00:00Z', to: '2026-12-14T00:00:00Z', logUrl: 'https://example.test/log' } );
	for ( const want of [
		/^## Effort: 2026-12-07 to 2026-12-14 \(UTC\)$/m,
		/\*\*1 effort unit = \$1 of tokens at list price\*\*/,
		/^\| Developer runs \| 6: 5 started the model, 1 found nothing to do, 0 stopped before a report \|$/m,
		/^\| Effort \| 6 units; 50 agent min; 60 job min \|$/m,
		/^\| Per merged PR \| 6 units \(all effort ÷ 1 merged PRs\) \|$/m,
		/^\| Median run \| 0\.75 units; median issue 0\.5 units \|$/m,
		/^\| The heavy 20% \| 1 runs used 67% of the effort \|$/m,
		/^\| Above 2× the median \| 1 runs, 67% of the effort \|$/m,
		/^\| Without a cost \| 1 runs did not finish/m,
		/^\| example \| 5 \| 1 \| 0 \| 6 \| 50 \| 60 \| 4 \| 1 \| 6 \|$/m,
		/^\| example#5 \| 2 \| 5 \| 10× \| 80 \| 20 \| 24 \| #12 merged \|$/m,
		/^\| example#7 \| 1 \| 0\.5 \| 1× \| 40 \| 10 \| 12 \| none \|$/m,
		/^\| \[1\]\(https:\/\/github\.com\/Performant-Web\/performant-example\/actions\/runs\/1\) \| example#5 \| 4 \| 5\.3× \| 40 \| 10 \| 12 \| nothing unusual \|$/m,
		/What broke, one row per run: https:\/\/example\.test\/log/,
		/<!-- effort-rollup to=2026-12-14 -->$/,
	] ) {
		assert.match( md, want, String( want ) );
	}
} );

// run() end to end against a fake API: the log gets its new row, and the
// rollup is one comment per week (updated, not posted twice).
function fakeApi( { logBody, comments = [] } ) {
	const calls = [];
	const api = async ( path, { method = 'GET', body } = {} ) => {
		calls.push( { method, path, body } );
		if ( method !== 'GET' ) {
			return { html_url: 'https://example.test/posted' };
		}
		if ( /actions\/workflows\/developer\.yml\/runs/.test( path ) ) {
			return path.includes( 'performant-cron-manager' ) ? [ wfRun( 1, '2026-12-13T10:00:00Z', 20 ) ] : [];
		}
		if ( /factory\/issues\/393\/comments/.test( path ) ) {
			return comments;
		}
		if ( /factory\/issues\/393$/.test( path ) ) {
			return { body: logBody };
		}
		if ( /issues\/comments/.test( path ) ) {
			const c = comment( 1, 'issues', 9, { ...data( 9, 0.3 ), repo: 'Performant-Web/performant-cron-manager' } );
			return path.includes( 'performant-cron-manager' ) ? [ { ...c, body: c.body.replace( REPO, 'Performant-Web/performant-cron-manager' ) } ] : [];
		}
		return [];
	};
	return { api, calls };
}
const NOW = Date.parse( '2026-12-14T06:15:00Z' );

test( 'run: appends the new row to the log and posts the week\'s rollup', async () => {
	const { api, calls } = fakeApi( { logBody: '| Date | Run |\n| --- | --- |' } );
	const r = await run( { read: api, write: api, now: NOW, postRollup: true } );
	assert.equal( r.added, 1 );
	const writes = calls.filter( ( c ) => c.method !== 'GET' );
	assert.deepEqual( writes.map( ( c ) => `${ c.method } ${ c.path }` ), [ 'PATCH repos/Performant-Web/factory/issues/393', 'POST repos/Performant-Web/factory/issues/393/comments' ] );
	assert.match( writes[ 0 ].body.body, /cron-manager#9 \| A run ended without a PR \(0\.3 units\)/ );
	assert.match( writes[ 1 ].body.body, /^## Effort: 2026-12-07 to 2026-12-14/ );
} );

test( 'run: a row already logged is not written again, the week\'s comment is updated, and a dry run writes nothing', async () => {
	const logged = `| Date | Run |\n| --- | --- |\n| 12-13 | [1](https://github.com/Performant-Web/performant-cron-manager/actions/runs/1) |`;
	const { api, calls } = fakeApi( { logBody: logged, comments: [ { id: 77, body: 'old\n<!-- effort-rollup to=2026-12-14 -->' } ] } );
	const r = await run( { read: api, write: api, now: NOW, postRollup: true } );
	assert.equal( r.added, 0 );
	assert.deepEqual( calls.filter( ( c ) => c.method !== 'GET' ).map( ( c ) => `${ c.method } ${ c.path }` ), [ 'PATCH repos/Performant-Web/factory/issues/comments/77' ] );

	const dry = fakeApi( { logBody: '' } );
	const d = await run( { read: dry.api, write: null, now: NOW, postRollup: true } );
	assert.equal( dry.calls.filter( ( c ) => c.method !== 'GET' ).length, 0 );
	assert.match( d.summary, /dry run: not written/ );
	assert.match( d.summary, /## Effort/ );
} );

test( 'run: a repo that can\'t be read is named, and the rest still counts', async () => {
	const { api } = fakeApi( { logBody: '' } );
	const flaky = ( path, opts ) => ( path.includes( 'performant-3d-viewer' ) ? Promise.reject( new Error( '403' ) ) : api( path, opts ) );
	const r = await run( { read: flaky, write: null, now: NOW, postRollup: true } );
	assert.equal( r.errors.length, 1 );
	assert.match( r.rollup, /\*\*Could not read:\*\* Performant-Web\/performant-3d-viewer: 403/ );
	assert.equal( r.entries.length, 1 );
} );

test( 'the rules name the repos, the workflow and the log issue', () => {
	assert.ok( RULES.repos.length >= 4 );
	assert.equal( RULES.workflow, 'developer.yml' );
	assert.match( RULES.log, /^Performant-Web\/factory#\d+$/ );
	assert.notEqual( RULES.log.split( '#' )[ 1 ], '0' );
} );
