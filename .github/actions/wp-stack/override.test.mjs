// Unit tests for override.mjs. Run with: node --test .github/actions/wp-stack/override.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { IMAGES, memoryLimit, overrideFor } from './override.mjs';

const DIGEST = /@sha256:[0-9a-f]{64}$/;

test( 'the MySQL and Redis images are pinned by digest', () => {
	for ( const name of [ 'mysql-8.0', 'mysql-8.4', 'redis' ] ) {
		assert.match( IMAGES[ name ] ?? '', DIGEST, name );
	}
	assert.match( IMAGES[ 'mysql-8.0' ], /^mysql:8\.0@/ );
	assert.match( IMAGES[ 'mysql-8.4' ], /^mysql:8\.4@/ );
	assert.match( IMAGES.redis, /^redis:7\.4-alpine@/ );
} );

test( 'a MySQL stack pulls the pinned image and tags it as the MariaDB version wp-env asks for', () => {
	const { override, mysql } = overrideFor( {}, { php: '8.3', core: '', db: 'mysql-8.4', objectCache: 'none', plugins: [] } );
	assert.equal( override.mariadbVersion, '8.4.0' );
	assert.deepEqual( mysql, { image: IMAGES[ 'mysql-8.4' ], alias: 'mariadb:8.4.0' } );
} );

test( 'memory_limit accepts what php.ini accepts for a host limit, nothing else', () => {
	assert.equal( memoryLimit( '256M' ), '256M' );
	assert.equal( memoryLimit( '128M' ), '128M' );
	assert.equal( memoryLimit( '1G' ), '1G' );
	for ( const bad of [ '', '-1', '256', '256 M', '256M; x', 'lots' ] ) {
		assert.throws( () => memoryLimit( bad ), bad );
	}
} );
