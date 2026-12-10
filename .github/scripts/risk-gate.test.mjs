// Unit tests for the risk gate, and the contract between its two workflows.
// Run: node --test '.github/scripts/*.test.mjs'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { APPROVAL, GATE_LABELS, decide } from './risk-gate.mjs';

const approvers = [ 'Mike-pw' ];
const add = ( name, login ) => ( { event: 'labeled', label: { name }, actor: { login } } );
const remove = ( name, login ) => ( { event: 'unlabeled', label: { name }, actor: { login } } );

test( 'no approval: waits', () => {
	const r = decide( { labels: [], events: [], approvers } );
	assert.equal( r.ok, false );
	assert.match( r.message, /mike-approved/ );
} );

test( 'mike-approved added by an approver passes', () => {
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'Mike-pw' ) ], approvers } ).ok, true );
} );

test( 'mike-approved added by anyone else fails, and the last add decides', () => {
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'some-bot[bot]' ) ], approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'Mike-pw' ), remove( APPROVAL, 'x' ), add( APPROVAL, 'x' ) ], approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ add( APPROVAL, 'x' ), remove( APPROVAL, 'x' ), add( APPROVAL, 'Mike-pw' ) ], approvers } ).ok, true );
} );

test( 'needs-human blocks, and only an approver can lift it', () => {
	const approved = [ add( APPROVAL, 'Mike-pw' ) ];
	assert.equal( decide( { labels: [ APPROVAL, 'needs-human' ], events: approved, approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ ...approved, add( 'needs-human', 'x' ), remove( 'needs-human', 'x' ) ], approvers } ).ok, false );
	assert.equal( decide( { labels: [ APPROVAL ], events: [ ...approved, add( 'needs-human', 'x' ), remove( 'needs-human', 'Mike-pw' ) ], approvers } ).ok, true );
} );

test( 'other labels never change the decision', () => {
	assert.equal( decide( { labels: [ 'risk:low', 'lead-approved' ], events: [ add( 'lead-approved', 'Mike-pw' ) ], approvers } ).ok, false );
} );

// risk-gate-labels.yml runs the gate only for GATE_LABELS, and its steps must
// match risk-gate.yml's.
const read = ( f ) => readFileSync( new URL( `../workflows/${ f }`, import.meta.url ), 'utf8' );
const steps = ( yml ) => yml.slice( yml.indexOf( '    steps:' ) );

test( 'risk-gate-labels.yml filters on exactly the gate labels', () => {
	const yml = read( 'risk-gate-labels.yml' );
	const lists = [ ...yml.matchAll( /fromJSON\('(\[[^\]]*\])'\)/g ) ].map( ( m ) => JSON.parse( m[ 1 ] ) );
	assert.ok( lists.length >= 3, 'name, if and concurrency each filter on the labels' );
	for ( const list of lists ) {
		assert.deepEqual( [ ...list ].sort(), [ ...GATE_LABELS ].sort() );
	}
} );

test( 'both gate workflows run the same steps', () => {
	assert.equal( steps( read( 'risk-gate-labels.yml' ) ), steps( read( 'risk-gate.yml' ) ) );
} );
