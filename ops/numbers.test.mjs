import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closesIssue, collectStages, median, numbers, numbersMarkdown, stageTimes } from './numbers.mjs';

const NOW = Date.parse( '2026-12-15T13:38:00Z' );
const CM = 'Performant-Web/performant-cron-manager';
const BOT = 'performant-agent[bot]';

test( 'median and closesIssue', () => {
	assert.equal( median( [] ), null );
	assert.equal( median( [ 5, 1, 3 ] ), 3 );
	assert.equal( median( [ 4, 1, 3, 2 ] ), 3 );
	assert.equal( median( [ null, 7 ] ), 7 );
	assert.equal( closesIssue( 'What and why\n\nCloses #127\n' ), 127 );
	assert.equal( closesIssue( 'Part of #126' ), null );
} );

test( 'stageTimes: ready → picked → PR → verdict → merged, in minutes', () => {
	const pr = { created_at: '2026-12-15T10:20:00Z', merged_at: '2026-12-15T10:40:00Z' };
	const issueEvents = [
		{ event: 'labeled', label: { name: 'ready' }, created_at: '2026-12-15T09:00:00Z' },
		{ event: 'labeled', label: { name: 'agent-working' }, created_at: '2026-12-15T10:05:00Z' },
	];
	const reviews = [ { submitted_at: '2026-12-15T10:30:00Z' } ];
	assert.deepEqual( stageTimes( { pr, issueEvents, reviews } ), { queue: 65, developer: 15, reviewer: 10, gate: 10 } );
	// No review (low tier): the gate stage runs from the PR's opening; no events: nulls.
	assert.deepEqual( stageTimes( { pr, issueEvents, reviews: [] } ), { queue: 65, developer: 15, reviewer: null, gate: 20 } );
	assert.deepEqual( stageTimes( { pr } ), { queue: null, developer: null, reviewer: null, gate: 20 } );
} );

const facts = () => ( {
	now: NOW,
	merged: [
		{ repo: CM, number: 1, title: 'F7', author: BOT, issue: 11 },
		{ repo: CM, number: 2, title: 'F8', author: BOT, issue: 12 },
		{ repo: CM, number: 3, title: 'Revert "F6"', author: 'Mike-pw' },
		{ repo: 'Performant-Web/factory', number: 4, title: 'rows', author: 'Mike-pw' },
	],
	agentRuns: { runs: [
		{ repo: CM, issue: 11, mode: 'new', turns: 40, outcome: 'success', cost: 1.5 },
		{ repo: CM, issue: 12, mode: 'new', turns: 50, outcome: 'success', cost: 2 },
		{ repo: CM, issue: 12, mode: 'follow-up', turns: 20, outcome: 'success', cost: 0.5 },
		{ repo: CM, issue: 13, mode: 'new', turns: 4, outcome: 'success', cost: 0.2 },
		{ repo: CM, issue: 14, mode: 'new', turns: 30, outcome: 'error', cost: 0.8 },
	] },
	inFlight: [ { repo: CM, ready: [ { number: 20 }, { number: 21 } ], working: 1, prs: [ { number: 5 } ] } ],
	needsHuman: [ { repo: CM, number: 30, created_at: '2026-12-12T13:00:00Z' } ],
	waitingMike: [ { repo: CM, number: 31, created_at: '2026-12-14T13:00:00Z' } ],
	failedMain: [ { id: 1 } ],
} );

test( 'numbers: the six, from the digest facts and the extras', () => {
	const n = numbers( facts(), { proposed: { [ CM ]: 2 }, agentFiled: 3, reverts: 1, plugins: [ CM ], stages: [ { queue: 10, developer: 20, reviewer: 5, gate: 7 }, { queue: 30, developer: 10, reviewer: null, gate: 9 } ] } );
	assert.deepEqual( n.scope, [ { repo: 'performant-cron-manager', open: 6, ready: 2, working: 1, proposed: 2, prs: 1, merged: 3 } ] );
	assert.deepEqual( n.merged, { total: 4, agent: 2, byRepo: { 'performant-cron-manager': 3 } } );
	assert.deepEqual( n.cost, { total: 5, perMergedPr: 2.5, runs: 5 } );
	assert.deepEqual( n.wasted, { count: 2, share: 40 } );
	assert.deepEqual( n.waiting, { count: 2, oldestDays: 3 } );
	assert.deepEqual( n.quality, { firstTry: 1, of: 2, rate: 50, agentFiled: 3, reverts: 1, failedMain: 1 } );
	assert.deepEqual( n.stages, { n: 2, queue: 20, developer: 15, reviewer: 5, gate: 8 } );
	const md = numbersMarkdown( n ).join( '\n' );
	assert.match( md, /^## Numbers \(last 24 h\)\n- \*\*Distance to ship\*\*[^\n]*performant-cron-manager 6 \(2\/1\/2\/1\)/ );
	assert.match( md, /\*\*Cost per merged PR:\*\* \$2\.50 list price \(5 runs, \$5\.00\)/ );
	assert.match( md, /\*\*Wasted runs:\*\* 2 of 5 \(40%\)/ );
	assert.match( md, /\*\*Waiting on you:\*\* 2, oldest 3 d/ );
	assert.match( md, /first-try merges 1 of 2 \(50%\); after merge: 3 agent-filed, 1 reverts, 1 failed runs on main/ );
	assert.match( md, /ready → picked 20 min, picked → PR 15 min, PR → verdict 5 min, verdict → merged 8 min/ );
} );

test( 'numbers: an empty day gives dashes, not errors', () => {
	const n = numbers( { now: NOW, merged: [], agentRuns: { runs: [] }, inFlight: [], needsHuman: [], waitingMike: [], failedMain: [] }, { plugins: [ CM ] } );
	assert.equal( n.cost.perMergedPr, null );
	assert.equal( n.wasted.share, null );
	assert.match( numbersMarkdown( n ).join( '\n' ), /\*\*Cost per merged PR:\*\* – list price \(0 runs, \$0\.00\)/ );
	assert.match( numbersMarkdown( n ).join( '\n' ), /ready → picked –, picked → PR –/ );
} );

test( 'collectStages: reads proposed, agent-filed, the PR, its issue events and reviews, GET only', async () => {
	const f = { since: '2026-12-14T13:38:00Z', merged: [ { repo: CM, number: 1, author: BOT, title: 'F7' }, { repo: CM, number: 3, author: 'Mike-pw', title: 'Revert "x"' } ] };
	const calls = [];
	const api = async ( path, opts = {} ) => {
		calls.push( `${ opts.method || 'GET' } ${ path }` );
		if ( /labels=proposed/.test( path ) ) return [ { number: 40 }, { number: 41, pull_request: {} } ];
		if ( /labels=agent-filed/.test( path ) ) return [ { number: 50, created_at: '2026-12-15T01:00:00Z' }, { number: 51, created_at: '2026-12-10T01:00:00Z' } ];
		if ( /pulls\/1$/.test( path ) ) return { body: 'Closes #11', created_at: '2026-12-15T10:20:00Z', merged_at: '2026-12-15T10:40:00Z' };
		if ( /issues\/11\/events/.test( path ) ) return [ { event: 'labeled', label: { name: 'ready' }, created_at: '2026-12-15T09:00:00Z' }, { event: 'labeled', label: { name: 'agent-working' }, created_at: '2026-12-15T10:05:00Z' } ];
		if ( /pulls\/1\/reviews/.test( path ) ) return [ { submitted_at: '2026-12-15T10:30:00Z' } ];
		throw new Error( `no fixture for ${ path }` );
	};
	const x = await collectStages( { api, f, plugins: [ CM ] } );
	assert.deepEqual( x, { stages: [ { queue: 65, developer: 15, reviewer: 10, gate: 10 } ], proposed: { [ CM ]: 1 }, agentFiled: 1, reverts: 1 } );
	assert.equal( f.merged[ 0 ].issue, 11 );
	assert.ok( calls.every( ( c ) => c.startsWith( 'GET ' ) ), 'reads only' );
} );
