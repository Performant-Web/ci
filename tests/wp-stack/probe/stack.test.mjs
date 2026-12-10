// Self-test for .github/workflows/wp-stack.yml: does the running stack match
// the matrix entry this job asked for? Runs inside the reusable workflow's test
// step, with the entry in WP_STACK_ENTRY and the stack report in WP_STACK_REPORT.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const entry = JSON.parse( process.env.WP_STACK_ENTRY ?? '{}' );
const reportPath = process.env.WP_STACK_REPORT ?? '';

function report() {
	assert.ok( reportPath && existsSync( reportPath ), `stack report missing (WP_STACK_REPORT="${ reportPath }")` );
	return JSON.parse( readFileSync( reportPath, 'utf8' ) );
}

function wp( container, ...args ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', container, 'wp', ...args ], {
		encoding: 'utf8',
		stdio: [ 'ignore', 'pipe', 'pipe' ],
	} ).trim();
}

const sites = [ 'development', 'tests' ];

test( 'the job knows which entry it runs', () => {
	for ( const key of [ 'name', 'php', 'db', 'object_cache', 'plugins', 'size' ] ) {
		assert.ok( key in entry, `WP_STACK_ENTRY has no "${ key }"` );
	}
} );

test( 'PHP and WordPress versions match the entry', () => {
	const r = report();
	for ( const site of sites ) {
		assert.match( r[ site ].php, new RegExp( `^${ entry.php.replace( '.', '\\.' ) }\\.` ), `${ site } PHP` );
		const wpVersion = r[ site ].wordpress;
		const zip = /wordpress-(\d+\.\d+(?:\.\d+)?)\.zip/.exec( entry.core ?? '' );
		if ( zip ) {
			assert.ok( wpVersion.startsWith( zip[ 1 ] ), `${ site } WordPress ${ wpVersion }, expected ${ zip[ 1 ] }` );
		} else if ( /#(master|trunk)$/.test( entry.core ?? '' ) ) {
			assert.match( wpVersion, /-(alpha|beta|RC)/i, `${ site } WordPress ${ wpVersion } should be a development version` );
		} else {
			assert.match( wpVersion, /^\d+\.\d+(\.\d+)?$/, `${ site } WordPress ${ wpVersion } should be a stable release` );
		}
	}
} );

test( 'the database server is the one asked for', () => {
	const r = report();
	for ( const site of sites ) {
		const server = r[ site ].db_server;
		if ( entry.db === 'mariadb' || entry.db.startsWith( 'mariadb-' ) ) {
			assert.match( server, /MariaDB/i, `${ site } db_server "${ server }"` );
			if ( entry.db.startsWith( 'mariadb-' ) ) {
				assert.ok( server.includes( entry.db.slice( 'mariadb-'.length ) ), `${ site } MariaDB version "${ server }"` );
			}
		} else {
			const version = entry.db.replace( /^mysql-/, '' );
			assert.doesNotMatch( server, /MariaDB/i, `${ site } db_server "${ server }" should be MySQL` );
			assert.ok( server.startsWith( version + '.' ), `${ site } MySQL "${ server }", expected ${ version }.x` );
		}
	}
} );

test( 'WP-CLI can query the database directly', () => {
	const version = wp( 'tests-cli', 'db', 'query', 'SELECT VERSION()', '--skip-column-names' );
	assert.equal( version, report().tests.db_server );
} );

test( 'the object cache is the one asked for, and persists between requests', () => {
	const r = report();
	for ( const site of sites ) {
		if ( entry.object_cache === 'none' ) {
			assert.equal( r[ site ].object_cache.external, false, `${ site } should have no persistent object cache` );
		} else {
			assert.equal( r[ site ].object_cache.external, true, `${ site } persistent object cache` );
			assert.equal( r[ site ].object_cache.dropin, entry.object_cache, `${ site } drop-in` );
			assert.equal( r[ site ].object_cache.persisted, true, `${ site } value written by one request read by the next` );
		}
	}
} );

test( 'companion plugins are active on both sites', () => {
	const r = report();
	for ( const plugin of entry.plugins ) {
		const slug = /\/plugin\/([a-z0-9-]+?)(?:\.[\d.]+)?\.zip$/.exec( plugin )?.[ 1 ] ?? plugin;
		for ( const site of sites ) {
			assert.ok(
				r[ site ].active_plugins.some( ( p ) => p.startsWith( slug + '/' ) ),
				`${ slug } not active on ${ site }. Installed: ${ JSON.stringify( r[ site ].plugins ) }`
			);
		}
	}
} );

test( 'the fixture for this run size was built', () => {
	assert.equal( wp( 'tests-cli', 'option', 'get', 'wp_stack_probe_fixture' ), entry.size );
} );

test( 'the report names the web server', () => {
	assert.match( report().tests.web_server, /Apache/i );
} );

test( 'PHP memory_limit is the one asked for, in web requests and in WP-CLI, on both sites', () => {
	const r = report();
	assert.match( entry.memory ?? '', /^\d+[MG]$/, 'WP_STACK_ENTRY has no memory' );
	for ( const site of sites ) {
		assert.deepEqual( r[ site ].memory_limit, { web: entry.memory, cli: entry.memory }, `${ site } memory_limit` );
	}
} );
