// Unit tests for the risk gate, and the contract between its two workflows.
// Run: node --test '.github/scripts/*.test.mjs'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { APPROVAL, CONTEXT, GATE_LABELS, decide, exitCode, statusFor } from './risk-gate.mjs';

const approvers = [ 'Mike-pw' ];
const add = ( name, login ) => ( { event: 'labeled', label: { name }, actor: { login } } );
const remove = ( name, login ) => ( { event: 'unlabeled', label: { name }, actor: { login } } );

test( 'no approval: waits, as pending', () => {
	const r = decide( { labels: [], events: [], approvers } );
	assert.equal( r.ok, false );
	assert.equal( r.state, 'pending' );
	assert.match( r.message, /mike-approved/ );
} );

test( 'mike-approved added by an approver passes', () => {
	const r = decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'Mike-pw' ) ], approvers } );
	assert.equal( r.ok, true );
	assert.equal( r.state, 'success' );
} );

test( 'mike-approved added by anyone else fails (red, a real problem), and the last add decides', () => {
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'some-bot[bot]' ) ], approvers } ).state, 'failure' );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'some-bot[bot]' ) ], approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'Mike-pw' ), remove( APPROVAL, 'x' ), add( APPROVAL, 'x' ) ], approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'x' ), remove( APPROVAL, 'x' ), add( APPROVAL, 'Mike-pw' ) ], approvers } ).ok, true );
} );

test( 'needs-human blocks, and only an approver can lift it', () => {
	const approved = [ add( APPROVAL, 'Mike-pw' ) ];
	assert.equal( decide( { labels: [ APPROVAL, 'needs-human' ], events: approved, approvers } ).state, 'pending', 'present: waiting' );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ ...approved, add( 'needs-human', 'x' ), remove( 'needs-human', 'x' ) ], approvers } ).state, 'failure', 'lifted by someone else: a problem' );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ ...approved, add( 'needs-human', 'x' ), remove( 'needs-human', 'Mike-pw' ) ], approvers } ).ok, true );
} );

test( 'other labels never change the decision', () => {
	assert.equal( decide( { labels: [ 'risk:low', 'lead-approved' ], events: [ add( 'lead-approved', 'Mike-pw' ) ], approvers } ).state, 'pending' );
} );

test( 'the commit status: success or pending pass the job, failure fails it; never neutral; description fits', () => {
	assert.equal( CONTEXT, 'risk-gate' );
	assert.deepEqual( [ 'success', 'pending', 'failure', 'neutral', undefined ].map( exitCode ), [ 0, 0, 1, 1, 1 ] );
	const s = statusFor( decide( { labels: [], events: [], approvers } ), 'https://x/run/1' );
	assert.equal( s.state, 'pending' );
	assert.equal( s.context, 'risk-gate' );
	assert.equal( s.target_url, 'https://x/run/1' );
	assert.match( s.description, /^High risk/ );
	assert.equal( statusFor( { state: 'neutral', message: 'x' } ).state, 'failure' );
	assert.equal( statusFor( { state: 'skipped', message: 'x' } ).state, 'failure' );
	assert.ok( ! ( 'target_url' in statusFor( { state: 'success', message: 'ok' } ) ) );
	const long = statusFor( { state: 'success', message: 'y'.repeat( 200 ) } );
	assert.equal( long.description.length, 140 );
} );

// risk-gate-labels.yml runs the gate only for GATE_LABELS, and its steps must
// match risk-gate.yml's.
const read = ( f ) => readFileSync( new URL( `../workflows/${ f }`, import.meta.url ), 'utf8' );
const steps = ( yml ) => yml.slice( yml.indexOf( '    steps:' ) );

test( 'risk-gate-labels.yml filters on exactly the gate labels', () => {
	const yml = read( 'risk-gate-labels.yml' );
	const lists = [ ...yml.matchAll( /fromJSON\('(\[[^\]]*\])'\)/g ) ].map( ( m ) => JSON.parse( m[ 1 ] ) );
	assert.ok( lists.length >= 2, 'if and concurrency each filter on the labels' );
	for ( const list of lists ) {
		assert.deepEqual( [ ...list ].sort(), [ ...GATE_LABELS ].sort() );
	}
} );

test( 'both gate workflows run the same steps', () => {
	assert.equal( steps( read( 'risk-gate-labels.yml' ) ), steps( read( 'risk-gate.yml' ) ) );
} );

test( 'the verdict is the risk-gate commit status: no job is named risk-gate, both workflows may write statuses, and the pending mark comes first', () => {
	for ( const f of [ 'risk-gate.yml', 'risk-gate-labels.yml' ] ) {
		const yml = read( f );
		assert.doesNotMatch( yml, /^ {4}name: risk-gate$/m, `${ f }: a job named risk-gate would be a second verdict` );
		assert.doesNotMatch( yml, /^ {2}risk-gate:$/m, `${ f }: a job id risk-gate is a job named risk-gate` );
		assert.match( yml, /^ {2}statuses: write/m, f );
		const s = steps( yml );
		assert.match( s, /^ {4}steps:\n(?: {6}#.*\n)* {6}- name: Mark deciding\n/m, `${ f }: the pending mark is the first step` );
		assert.match( s, /-f state=pending -f context=risk-gate/ );
		assert.match( s, /RISK_GATE_POSTED: \$\{\{ runner\.temp \}\}\/risk-gate-posted/ );
		assert.match( s, /if: always\(\) && steps\.mark\.outcome != 'skipped'/, `${ f }: the fallback runs even when Decide failed` );
	}
} );
