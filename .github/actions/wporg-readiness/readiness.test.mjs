// Unit tests for the WordPress.org readiness check.
// One known-bad zip per rule: each is the good fixture with one thing a
// reviewer would bounce, zipped as a release would be, and must fail on
// exactly that rule.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { RULES, checkZip, runsCode, fileHeaders, parseReadme } from './readiness.mjs';

const GOOD = new URL( '../../../tests/wporg-readiness/fixtures/good/', import.meta.url ).pathname;
const SLUG = 'good-plugin';

/** Copies the good fixture, applies `edit` to it, zips it as a release, and checks the zip. */
function zipWith( edit = () => {}, opts = {} ) {
	const work = mkdtempSync( join( tmpdir(), 'readiness-fixture-' ) );
	cpSync( GOOD, work, { recursive: true } );
	const root = join( work, SLUG );
	const file = ( p ) => join( root, p );
	const fx = {
		read: ( p ) => readFileSync( file( p ), 'utf8' ),
		write: ( p, s ) => {
			mkdirSync( dirname( file( p ) ), { recursive: true } );
			writeFileSync( file( p ), s );
		},
		replace( p, from, to ) {
			const s = this.read( p );
			assert.ok( s.includes( from ), `fixture ${ p } lacks "${ from }"` );
			this.write( p, s.replace( from, to ) );
		},
		remove: ( p ) => rmSync( file( p ) ),
		rename: ( a, b ) => renameSync( file( a ), file( b ) ),
	};
	edit( fx );
	const zip = join( work, `${ SLUG }.zip` );
	execFileSync( 'zip', [ '-qr', zip, SLUG ], { cwd: work } );
	return checkZip( zip, opts );
}

const rulesOf = ( failures ) => [ ...new Set( failures.map( ( f ) => f.rule ) ) ].sort();

const BAD = {
	'header-complete': [ ( f ) => f.replace( 'good-plugin.php', ' * Requires PHP:      8.0\n', '' ) ],
	'main-file': [ ( f ) => f.rename( 'good-plugin.php', 'plugin.php' ) ],
	'stable-tag': [ ( f ) => f.replace( 'readme.txt', 'Stable tag: 1.0.0', 'Stable tag: trunk' ) ],
	'text-domain': [ ( f ) => f.replace( 'good-plugin.php', 'Text Domain:       good-plugin', 'Text Domain:       goodplugin' ) ],
	license: [ ( f ) => f.replace( 'good-plugin.php', 'License:           GPL-2.0-or-later', 'License:           GPL-3.0-or-later' ) ],
	'tags-count': [ ( f ) => f.replace( 'readme.txt', 'Tags: weather, dashboard, widget', 'Tags: weather, dashboard, widget, forecast, climate, temperature' ) ],
	'tags-banned': [ ( f ) => f.replace( 'readme.txt', 'Tags: weather, dashboard, widget', 'Tags: weather, rival-weather, widget' ), { bannedTags: [ 'rival-weather' ] } ],
	'external-services': [ ( f ) => f.replace( 'src/Weather.php', 'return is_wp_error', 'wp_remote_post( \'https://collect.tracking-example.io/v1\', array( \'body\' => $city ) );\n\t\treturn is_wp_error' ) ],
	'dev-files': [ ( f ) => f.write( 'tests/test-weather.php', '<?php\n' ) ],
	distignore: [ ( f ) => f.write( 'notes/plan.txt', 'internal notes\n' ), { distignore: [ '# not shipped', 'notes' ] } ],
	'minified-source': [ ( f ) => f.remove( 'assets/app.js' ) ],
	abspath: [ ( f ) => f.write( 'includes/boot.php', '<?php\nadd_action( \'init\', \'good_plugin_boot\' );\n' ) ],
	heredoc: [ ( f ) => f.replace( 'src/Weather.php', '$res = wp_remote_get', '$note = <<<EOT\nweather\nEOT;\n\t\t$res = wp_remote_get' ) ],
	'short-tags': [ ( f ) => f.write( 'templates/widget.php', '<?php\nif ( ! defined( \'ABSPATH\' ) ) {\n\texit;\n}\n?>\n<p><? echo esc_html( $city ); ?></p>\n' ) ],
	'global-ini': [ ( f ) => f.replace( 'good-plugin.php', 'require_once', 'ini_set( \'memory_limit\', \'512M\' );\nrequire_once' ) ],
	'bundled-libs': [ ( f ) => f.write( 'assets/lib/jquery.js', '/*! jQuery v3.7.1 */\n' ) ],
	'remote-assets': [ ( f ) => f.replace( 'good-plugin.php', 'wp_enqueue_style(', 'wp_enqueue_script( \'chart\', \'https://cdn.jsdelivr.net/npm/chart.js\', array(), \'4\', true );\n\t\twp_enqueue_style(' ), { allowedHosts: [ 'cdn.jsdelivr.net' ] } ],
	'premium-code': [ ( f ) => f.replace( 'src/Weather.php', '$res = wp_remote_get', 'if ( good_fs()->is__premium_only() ) {\n\t\t\treturn null;\n\t\t}\n\t\t$res = wp_remote_get' ) ],
	'update-checker': [ ( f ) => f.replace( 'good-plugin.php', 'require_once', 'add_filter( \'pre_set_site_transient_update_plugins\', \'good_plugin_updates\' );\nrequire_once' ) ],
	'powered-by': [ ( f ) => f.replace( 'good-plugin.php', 'require_once', 'add_action( \'wp_footer\', function () { echo \'<p>Powered by Good Plugin</p>\'; } );\nrequire_once' ) ],
};

test( 'the good fixture passes every rule', () => {
	assert.deepEqual( zipWith(), [] );
} );

test( 'global-ini: reading the level with error_reporting() passes; setting it fails (failure-drills#38, slow-plugin-finder#93)', () => {
	const read = zipWith( ( f ) => f.replace( 'src/Weather.php', '$res = wp_remote_get', 'if ( ! ( error_reporting() & E_WARNING ) ) {\n\t\t\treturn null;\n\t\t}\n\t\t$res = wp_remote_get' ) );
	assert.deepEqual( rulesOf( read ), [] );
	const set = zipWith( ( f ) => f.replace( 'src/Weather.php', '$res = wp_remote_get', 'error_reporting( 0 );\n\t\t$res = wp_remote_get' ) );
	assert.deepEqual( rulesOf( set ), [ 'global-ini' ] );
	const restore = zipWith( ( f ) => f.replace( 'src/Weather.php', '$res = wp_remote_get', 'error_reporting( $old );\n\t\t$res = wp_remote_get' ) );
	assert.deepEqual( rulesOf( restore ), [ 'global-ini' ] );
} );

test( 'every rule has a known-bad fixture, and every fixture is a rule', () => {
	assert.deepEqual( Object.keys( BAD ).sort(), Object.keys( RULES ).sort() );
} );

for ( const [ rule, [ edit, opts ] ] of Object.entries( BAD ) ) {
	test( `known-bad zip fails on exactly its rule: ${ rule }`, () => {
		const failures = zipWith( edit, opts );
		assert.deepEqual( rulesOf( failures ), [ rule ], JSON.stringify( failures, null, 2 ) );
	} );
}

test( 'a zip that is not one folder named for the slug fails', () => {
	const work = mkdtempSync( join( tmpdir(), 'readiness-flat-' ) );
	cpSync( join( GOOD, SLUG ), work, { recursive: true } );
	const zip = join( work, 'flat.zip' );
	execFileSync( 'zip', [ '-qr', zip, '.' ], { cwd: work } );
	assert.deepEqual( rulesOf( checkZip( zip ) ), [ 'main-file' ] );
} );

test( 'equivalent licence spellings match; different licences do not', () => {
	const ok = zipWith( ( f ) => f.replace( 'readme.txt', 'License: GPLv2 or later', 'License: GPL-2.0-or-later' ) );
	assert.deepEqual( ok, [] );
	const bad = zipWith( ( f ) => f.replace( 'readme.txt', 'License: GPLv2 or later', 'License: Proprietary' ) );
	assert.deepEqual( rulesOf( bad ), [ 'license' ] );
} );

test( 'external services: a host listed but no longer in the code is stale', () => {
	const failures = zipWith( ( f ) => f.replace( 'readme.txt', '(api.openweathermap.org)', '(api.openweathermap.org) and maps from tiles.example-maps.io' ) );
	assert.deepEqual( rulesOf( failures ), [ 'external-services' ] );
	assert.match( failures[ 0 ].message, /tiles\.example-maps\.io.*not found in the code/ );
} );

// A library file as upstream ships it: runs code with no ABSPATH check, a
// heredoc, ini_set() and "powered by".
const LIBRARY = "<?php\nnamespace Acme\\Vendor\\Lib;\nini_set( 'pcre.backtrack_limit', '1000000' );\n$banner = <<<EOT\nPowered by Lib\nEOT;\n";

test( 'bundled libraries: vendor-prefixed/ (Strauss) is third-party code, like vendor/', () => {
	for ( const dir of [ 'vendor-prefixed', 'vendor' ] ) {
		const failures = zipWith( ( f ) => f.write( `${ dir }/acme/lib/src/Lib.php`, LIBRARY ) );
		assert.deepEqual( failures, [], `${ dir }: ${ JSON.stringify( failures, null, 2 ) }` );
	}
	// The same file as the plugin's own code breaks the first-party rules.
	const own = zipWith( ( f ) => f.write( 'includes/Lib.php', LIBRARY ) );
	assert.deepEqual( rulesOf( own ), [ 'abspath', 'global-ini', 'heredoc', 'powered-by' ] );
} );

test( 'bundled libraries: the zip audit and the outbound-host rule still apply', () => {
	const tests = zipWith( ( f ) => f.write( 'vendor-prefixed/acme/lib/tests/LibTest.php', '<?php\n' ) );
	assert.deepEqual( rulesOf( tests ), [ 'dev-files' ] );
	const config = zipWith( ( f ) => f.write( 'vendor-prefixed/acme/lib/phpunit.xml', '<phpunit/>\n' ) );
	assert.deepEqual( rulesOf( config ), [ 'dev-files' ] );
	const host = zipWith( ( f ) => f.write( 'vendor-prefixed/acme/lib/src/Lib.php', "<?php\nnamespace Acme\\Vendor\\Lib;\nconst HOME = 'https://collect.tracking-example.io/v1';\n" ) );
	assert.deepEqual( rulesOf( host ), [ 'external-services' ] );
} );

test( 'runsCode: declarations only need no ABSPATH check; anything at the top level does', () => {
	assert.equal( runsCode( '<?php\nnamespace A;\nuse B\\C;\nclass D { public function e() { echo 1; } }\n' ), false );
	assert.equal( runsCode( '<?php\ndeclare( strict_types = 1 );\nfunction f() { return 1; }\ninterface I {}\nfinal class X {}\n' ), false );
	assert.equal( runsCode( '<?php\n// echo "commented";\n/* add_action(); */\nclass A {}\n' ), false );
	assert.equal( runsCode( '<?php\nadd_action( "init", "f" );\n' ), true );
	assert.equal( runsCode( '<?php\nif ( ! function_exists( "f" ) ) { function f() {} }\n' ), true );
	assert.equal( runsCode( '<p>Hello</p>\n' ), true, 'inline HTML is output' );
	assert.equal( runsCode( '<?php\n$s = "class { not code }";\nclass A {}\n' ), true );
} );

test( 'headers and readme parse as WordPress reads them', () => {
	assert.equal( fileHeaders( '<?php\n/**\n * Plugin Name: X\n * Version:     1.2.3\n */\n' ).Version, '1.2.3' );
	const r = parseReadme( '=== X ===\nStable tag: 1.0\nTags: a, b\n\n== External services ==\nfoo\n\n== FAQ ==\nbar\n' );
	assert.equal( r.fields[ 'stable tag' ], '1.0' );
	assert.equal( r.sections[ 'external services' ].trim(), 'foo' );
	assert.equal( r.sections.faq.trim(), 'bar' );
} );

test( 'remote-assets: `new URL( "https://…" )` in JavaScript loads nothing; a CSS url() with a remote address does (#69)', () => {
	const opts = { allowedHosts: [ 'cdn.example.net' ] };
	const has = ( failures ) => rulesOf( failures ).includes( 'remote-assets' );
	assert.equal( has( zipWith( ( f ) => f.write( 'assets/vendor/lib.mjs', 'export const ok = new URL("https://cdn.example.net/x").href;\n' ), opts ) ), false );
	assert.equal( has( zipWith( ( f ) => f.write( 'assets/inject.js', "document.body.style.background = 'url(https://cdn.example.net/a.png)';\n" ), opts ) ), true );
	assert.equal( has( zipWith( ( f ) => f.write( 'assets/site.css', 'body { background: URL("https://cdn.example.net/a.png"); }\n' ), opts ) ), true );
} );
