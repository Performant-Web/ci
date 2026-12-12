import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classify } from './classify.mjs';

const npm = ( updateType, prevVersion = '1.2.3', newVersion = '1.2.4' ) => ( { dependencyName: 'pkg', packageEcosystem: 'npm_and_yarn', updateType, prevVersion, newVersion } );

test( 'patch and minor merge themselves', () => {
	assert.equal( classify( [ npm( 'version-update:semver-patch' ) ] ).small, true );
	assert.equal( classify( [ npm( 'version-update:semver-minor', '1.2.3', '1.3.0' ) ] ).small, true );
} );

test( 'a 0.x minor counts as major', () => {
	const r = classify( [ npm( 'version-update:semver-minor', '0.4.2', '0.5.0' ) ] );
	assert.equal( r.small, false );
	assert.match( r.reason, /0\.x minor/ );
	assert.equal( classify( [ npm( 'version-update:semver-patch', '0.4.2', '0.4.3' ) ] ).small, true, 'a 0.x patch is still a patch' );
} );

test( 'a major waits for review', () => {
	assert.equal( classify( [ npm( 'version-update:semver-major', '1.0.0', '2.0.0' ) ] ).small, false );
} );

test( 'a group with one major waits for review', () => {
	const r = classify( [ npm( 'version-update:semver-patch' ), { ...npm( 'version-update:semver-major', '6.0.0', '7.0.0' ), dependencyName: 'typescript' } ] );
	assert.equal( r.small, false );
	assert.match( r.reason, /typescript/ );
} );

test( 'GitHub Actions and Docker bumps wait for review, even patches', () => {
	for ( const eco of [ 'github_actions', 'docker' ] ) {
		assert.equal( classify( [ { ...npm( 'version-update:semver-patch' ), packageEcosystem: eco } ] ).small, false, eco );
	}
} );

test( 'missing or unknown metadata waits for review', () => {
	for ( const u of [ null, [], [ { dependencyName: 'x' } ], [ npm( '' ) ] ] ) {
		assert.equal( classify( u ).small, false, JSON.stringify( u ) );
	}
} );
