// Tests for ops/heal.mjs: the three mechanical fixes, and that nothing else is touched.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { healRepo, RULES, run, staleClaims, unarmedDependabot, unlabelledAgentIssues } from './heal.mjs';

const NOW = Date.parse( '2026-12-14T03:00:00Z' );
const H = 36e5;
const label = ( ...names ) => names.map( ( name ) => ( { name } ) );
const issue = ( number, labels, over = {} ) => ( { number, state: 'open', labels: label( ...labels ), user: { login: 'performant-agent[bot]' }, updated_at: new Date( NOW - 5 * H ).toISOString(), ...over } );
const claimed = ( number, hoursAgo, over = {} ) => issue( number, [ 'ready', 'agent-working' ], { events: [ { event: 'labeled', label: { name: 'agent-working' }, created_at: new Date( NOW - hoursAgo * H ).toISOString() } ], ...over } );
const agentPr = ( number, over = {} ) => ( { number: 90 + number, state: 'open', draft: false, head: { ref: `agent/${ number }-x` }, user: { login: 'performant-agent[bot]' }, auto_merge: null, ...over } );

test( 'rules: the four plugin repos, the bot, the developer workflow, 3 h, the state labels', () => {
	assert.equal( RULES.repos.length, 4 );
	assert.equal( RULES.bot, 'performant-agent[bot]' );
	assert.equal( RULES.workflow, 'developer.yml' );
	assert.equal( RULES.staleHours, 3 );
	assert.ok( RULES.stateLabels.includes( 'agent-filed' ) );
} );

test( 'a stale claim is one with no open agent PR, no run in flight, older than staleHours', () => {
	const issues = [ claimed( 1, 4 ), claimed( 2, 4 ), claimed( 3, 1 ), issue( 4, [ 'ready' ] ) ];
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

test( 'healRepo does the three things with one write each, and a dry run writes nothing', async () => {
	const issues = [ claimed( 1, 4 ), issue( 10, [] ) ];
	const pulls = [ { number: 7, state: 'open', draft: false, user: { login: 'dependabot[bot]' }, auto_merge: null, head: { ref: 'dependabot/x' } } ];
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
		throw new Error( `no fixture for ${ path }` );
	};
	const did = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW } );
	assert.equal( did.length, 3, did.join( '; ' ) );
	assert.deepEqual( writes.map( ( w ) => `${ w.method } ${ w.path.replace( 'repos/Performant-Web/x/', '' ) }` ), [
		'DELETE issues/1/labels/agent-working', 'POST issues/1/comments', 'PUT pulls/7/ccr/auto_merge', 'POST issues/10/labels',
	] );
	writes.length = 0;
	const dry = await healRepo( { api, repo: 'Performant-Web/x', bot: 'performant-agent[bot]', now: NOW, dry: true } );
	assert.equal( dry.length, 3 );
	assert.equal( writes.length, 0, 'a dry run only reads' );
	const md = await run( { api, repos: [ 'Performant-Web/x' ], now: NOW, dry: true } );
	assert.match( md, /### Heal, 2026-12-14T03:00:00.000Z \(dry run\)\n\n- Performant-Web\/x: freed #1/ );
} );

// alarms.yml's heal job: the token's repos equal the rules' repos; write only on issues and PRs; reads actions.
test( 'alarms.yml heal job: token repos match the rules, writes issues and pull-requests only', () => {
	const yml = readFileSync( new URL( '../.github/workflows/alarms.yml', import.meta.url ), 'utf8' );
	const at = yml.indexOf( '\n  heal:\n' );
	assert.ok( at >= 0, 'a heal job' );
	const job = yml.slice( at );
	const repos = /repositories: ([^\n]+)/.exec( job )[ 1 ].split( ',' ).map( ( r ) => `Performant-Web/${ r.trim() }` );
	assert.deepEqual( repos, RULES.repos );
	assert.match( job, /permission-issues: write/ );
	assert.match( job, /permission-pull-requests: write/ );
	assert.doesNotMatch( job, /permission-contents: write|permission-workflows/ );
	assert.match( job, /run: node ops\/heal\.mjs/ );
} );
