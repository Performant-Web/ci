// Unit tests for matrix.mjs. Run with: node --test .github/actions/wp-matrix/matrix.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildMatrix, loadMatrix, modeFor, parseVersions, selftestMode } from './matrix.mjs';

const versions = [
	{ name: 'oldest-supported', phpVersion: '8.0', core: 'https://wordpress.org/wordpress-6.8.zip' },
	{ name: 'most-common', phpVersion: '8.3', core: null },
	{ name: 'newest', phpVersion: '8.5', core: 'WordPress/WordPress#master' },
];

const variants = {
	pr: [ { versions: '*' } ],
	nightly: [
		{ versions: '*' },
		{ versions: [ 'most-common' ], db: 'mysql-8.0' },
		{ versions: [ 'most-common' ], object_cache: 'redis' },
		{ versions: [ 'most-common' ], memory: '128M' },
	],
};

test( 'a PR runs each version entry on the default stack with the small fixture', () => {
	const { include } = buildMatrix( { versions, variants, mode: 'pr' } );
	assert.deepEqual(
		include.map( ( e ) => [ e.name, e.php, e.core, e.db, e.object_cache, e.size ] ),
		[
			[ 'oldest-supported', '8.0', 'https://wordpress.org/wordpress-6.8.zip', 'mariadb', 'none', 'small' ],
			[ 'most-common', '8.3', '', 'mariadb', 'none', 'small' ],
			[ 'newest', '8.5', 'WordPress/WordPress#master', 'mariadb', 'none', 'small' ],
		]
	);
} );

test( 'nightly adds the stack variants, named after what differs, with the large fixture', () => {
	const { include } = buildMatrix( { versions, variants, mode: 'nightly' } );
	assert.deepEqual(
		include.map( ( e ) => [ e.name, e.slug, e.db, e.object_cache, e.size ] ),
		[
			[ 'oldest-supported', 'oldest-supported', 'mariadb', 'none', 'large' ],
			[ 'most-common', 'most-common', 'mariadb', 'none', 'large' ],
			[ 'newest', 'newest', 'mariadb', 'none', 'large' ],
			[ 'most-common, mysql-8.0', 'most-common-mysql-8.0', 'mysql-8.0', 'none', 'large' ],
			[ 'most-common, redis', 'most-common-redis', 'mariadb', 'redis', 'large' ],
			[ 'most-common, 128M memory', 'most-common-128m-memory', 'mariadb', 'none', 'large' ],
		]
	);
} );

test( 'memory_limit is 256M unless a variant asks for less (low-memory host)', () => {
	const nightly = buildMatrix( { versions, variants, mode: 'nightly' } ).include;
	assert.deepEqual(
		nightly.map( ( e ) => [ e.name, e.memory ] ),
		[
			[ 'oldest-supported', '256M' ],
			[ 'most-common', '256M' ],
			[ 'newest', '256M' ],
			[ 'most-common, mysql-8.0', '256M' ],
			[ 'most-common, redis', '256M' ],
			[ 'most-common, 128M memory', '128M' ],
		]
	);
	assert.ok( buildMatrix( { versions, variants, mode: 'pr' } ).include.every( ( e ) => e.memory === '256M' ) );
	assert.throws( () => buildMatrix( { versions, variants: { pr: [ { versions: '*', memory: 'lots' } ] }, mode: 'pr' } ), /memory/ );
} );

test( 'the default nightly runs include the 128M host', () => {
	const nightly = loadMatrix( { mode: 'nightly' } ).include;
	assert.ok( nightly.some( ( e ) => e.memory === '128M' ), 'no 128M entry in variants.json nightly' );
	assert.ok( loadMatrix( { mode: 'pr' } ).include.every( ( e ) => e.memory === '256M' ) );
} );

test( 'companion plugins: per version entry first, then "*", then none', () => {
	const companions = { '*': [ 'a.zip' ], 'oldest-supported': [ 'a-old.zip' ] };
	const { include } = buildMatrix( { versions, variants, mode: 'nightly', companions } );
	assert.deepEqual( include.find( ( e ) => e.name === 'oldest-supported' ).plugins, [ 'a-old.zip' ] );
	assert.deepEqual( include.find( ( e ) => e.name === 'most-common, redis' ).plugins, [ 'a.zip' ] );
	assert.deepEqual( buildMatrix( { versions, variants, mode: 'pr' } ).include[ 0 ].plugins, [] );
} );

test( 'the mode follows the event unless one is given', () => {
	assert.equal( modeFor( '', 'pull_request' ), 'pr' );
	assert.equal( modeFor( '', 'push' ), 'pr' );
	assert.equal( modeFor( '', 'schedule' ), 'nightly' );
	assert.equal( modeFor( '', 'workflow_dispatch' ), 'nightly' );
	assert.equal( modeFor( 'pr', 'schedule' ), 'pr' );
	assert.throws( () => modeFor( 'weekly', 'push' ), /mode/ );
} );

test( 'unknown stacks are refused with a clear message', () => {
	const bad = ( v ) => () => buildMatrix( { versions, variants: { pr: [ v ] }, mode: 'pr' } );
	assert.throws( bad( { versions: '*', db: 'postgres' } ), /db "postgres"/ );
	assert.throws( bad( { versions: '*', object_cache: 'memcached' } ), /object_cache "memcached"/ );
	assert.throws( bad( { versions: [ 'ancient' ] } ), /version entry "ancient"/ );
	assert.throws( () => buildMatrix( { versions, variants, mode: 'pr', companions: { ancient: [] } } ), /companions key "ancient"/ );
} );

test( 'mariadb versions and both MySQL lines are accepted', () => {
	for ( const db of [ 'mariadb', 'mariadb-10.11', 'mariadb-11.4', 'mysql-8.0', 'mysql-8.4' ] ) {
		buildMatrix( { versions, variants: { pr: [ { versions: '*', db } ] }, mode: 'pr' } );
	}
} );

test( 'the default files build a valid matrix in both modes', () => {
	for ( const mode of [ 'pr', 'nightly' ] ) {
		const { include } = loadMatrix( { mode } );
		assert.ok( include.length >= 3 );
		assert.equal( new Set( include.map( ( e ) => e.slug ) ).size, include.length, 'slugs are unique' );
	}
} );

// A push to main runs the most-common stack only; the PR already ran
// every version on the same code, and the nightly keeps full coverage.
test( 'a push runs the most-common entry on the default stack with the small fixture', () => {
	const m = loadMatrix( { mode: 'push' } );
	assert.deepEqual( m.include.map( ( e ) => [ e.name, e.db, e.object_cache, e.size ] ), [ [ 'most-common', 'mariadb', 'none', 'small' ] ] );
	assert.equal( modeFor( 'push', 'push' ), 'push' );
} );

// The wp-stack self-test runs the PR matrix on PRs, and the full nightly
// (every variant, large fixture) when what builds or varies the stacks changed.
test( 'the self-test scope: the full nightly only when variant code or the matrix changed', () => {
	assert.equal( selftestMode( 'pull_request', [ 'tests/wp-stack/probe/accounts.test.mjs', '.github/actions/wp-stack/accounts.mjs' ] ), 'pr' );
	for ( const file of [
		'.github/actions/wp-matrix/versions.json',
		'.github/actions/wp-matrix/variants.json',
		'.github/actions/wp-matrix/matrix.mjs',
		'.github/actions/wp-stack/action.yml',
		'.github/actions/wp-stack/override.mjs',
		'.github/actions/wp-stack/images/mysql.json',
		'.github/workflows/wp-stack.yml',
	] ) {
		assert.equal( selftestMode( 'pull_request', [ 'README.md', file ] ), 'nightly', file );
	}
	assert.equal( selftestMode( 'pull_request', [] ), 'nightly', 'no file list: run everything' );
	assert.equal( selftestMode( 'schedule', [] ), 'nightly' );
	assert.equal( selftestMode( 'workflow_dispatch', [] ), 'nightly' );
} );

test( 'versions: the caller\'s entries replace the defaults, as an array or a {matrix} object', () => {
	const mine = [ { name: 'most-common', phpVersion: '8.2', core: null }, { name: 'legacy', phpVersion: '7.4', core: 'https://wordpress.org/wordpress-6.4.zip' } ];
	for ( const versions of [ JSON.stringify( mine ), JSON.stringify( { matrix: mine } ) ] ) {
		const { include } = loadMatrix( { mode: 'pr', versions } );
		assert.deepEqual( include.map( ( e ) => [ e.name, e.php ] ), [ [ 'most-common', '8.2' ], [ 'legacy', '7.4' ] ] );
	}
	assert.deepEqual( loadMatrix( { mode: 'push', versions: JSON.stringify( mine ) } ).include.map( ( e ) => e.name ), [ 'most-common' ] );
} );

test( 'versions: empty means the defaults; bad input fails with a clear message', () => {
	assert.deepEqual( parseVersions( '' ).map( ( e ) => e.name ), [ 'oldest-supported', 'most-common', 'newest' ] );
	assert.deepEqual( parseVersions( '  ' ).map( ( e ) => e.name ), [ 'oldest-supported', 'most-common', 'newest' ] );
	assert.throws( () => parseVersions( '[]' ), /non-empty/ );
	assert.throws( () => parseVersions( '{"x": 1}' ), /non-empty/ );
	assert.throws( () => parseVersions( '[{"name": "most-common"}]' ), /phpVersion/ );
	assert.throws( () => parseVersions( '[{"name": "most-common", "phpVersion": "8.3", "core": 6}]' ), /core/ );
	assert.throws( () => parseVersions( '[{"name": "only", "phpVersion": "8.3"}]' ), /most-common/ );
	assert.throws( () => parseVersions( 'not json' ) );
} );
