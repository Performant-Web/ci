// Reports what is actually running, on both wp-env sites: PHP, WordPress,
// database server, object cache (and whether a value survives between two
// requests), PHP memory_limit (web and CLI), active plugins and the web server. Writes JSON to
// $REPORT_PATH and a table to the job summary. Run from the repo's
// wp-env directory after `wp-env start`.

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SITES = {
	development: { cli: 'cli', port: process.env.WP_ENV_PORT || '8888' },
	tests: { cli: 'tests-cli', port: process.env.WP_ENV_TESTS_PORT || '8889' },
};

function wpEval( container, code ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', container, 'wp', 'eval', code ], {
		encoding: 'utf8',
		stdio: [ 'ignore', 'pipe', 'inherit' ],
	} );
}

const token = `wp-stack-${ process.pid }-${ Date.now() }`;

// No single quotes inside: the code is one argument, passed as is.
const probe = `
global $wpdb;
$file = WP_CONTENT_DIR . "/object-cache.php";
$head = file_exists( $file ) ? (string) file_get_contents( $file, false, null, 0, 8192 ) : "";
require_once ABSPATH . "wp-admin/includes/plugin.php";
$installed = array();
foreach ( get_plugins() as $plugin_file => $data ) {
	$installed[ $plugin_file ] = $data["Version"] . ( is_plugin_active( $plugin_file ) ? "" : " (inactive)" );
}
$dropin = "" === $head ? "none" : ( false !== stripos( $head, "redis" ) ? "redis" : ( false !== stripos( $head, "memcache" ) ? "memcached" : "other" ) );
echo "@@WP_STACK@@" . wp_json_encode( array(
	"php"            => PHP_VERSION,
	"wordpress"      => get_bloginfo( "version" ),
	"db_server"      => $wpdb->db_server_info(),
	"object_cache"   => array(
		"external"  => (bool) wp_using_ext_object_cache(),
		"dropin"    => $dropin,
		"persisted" => "${ token }" === wp_cache_get( "probe", "wp-stack" ),
	),
	"active_plugins" => array_values( (array) get_option( "active_plugins", array() ) ),
	"plugins"        => $installed,
) ) . "@@END@@";
`;

function cliMemory( container ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', container, 'php', '-r', 'echo "@@WP_STACK@@", ini_get("memory_limit"), "@@END@@";' ], {
		encoding: 'utf8',
		stdio: [ 'ignore', 'pipe', 'inherit' ],
	} ).match( /@@WP_STACK@@(.*?)@@END@@/ )?.[ 1 ] ?? 'unknown';
}

// The web SAPI's own memory_limit: a bare PHP file (no WordPress, which may
// raise the limit itself) served once by the web container, then removed.
async function webMemory( container, port ) {
	const file = `wp-stack-ini-${ token }.php`;
	wpEval( container, `file_put_contents( WP_CONTENT_DIR . "/${ file }", "<?php echo ini_get(\\"memory_limit\\");" );` );
	try {
		const res = await fetch( `http://localhost:${ port }/wp-content/${ file }` );
		return res.ok ? ( await res.text() ).trim() : `HTTP ${ res.status }`;
	} catch ( error ) {
		return `unreachable: ${ error.message }`;
	} finally {
		wpEval( container, `unlink( WP_CONTENT_DIR . "/${ file }" );` );
	}
}

// The Chrome the MCP servers and e2e tests run (Google Chrome stable).
function chromeVersion() {
	try {
		const out = execFileSync( '/opt/google/chrome/chrome', [ '--version' ], { encoding: 'utf8' } );
		return /(\d+\.\d+\.\d+\.\d+)/.exec( out )?.[ 1 ] ?? out.trim();
	} catch {
		return 'not installed';
	}
}

async function webServer( port ) {
	try {
		const res = await fetch( `http://localhost:${ port }/`, { method: 'HEAD', redirect: 'manual' } );
		return res.headers.get( 'server' ) ?? '';
	} catch ( error ) {
		return `unreachable: ${ error.message }`;
	}
}

const report = { generated: new Date().toISOString(), browser: { chrome: chromeVersion() } };
for ( const [ site, { cli, port } ] of Object.entries( SITES ) ) {
	// Write in one request, read in the next: only a persistent cache keeps it.
	wpEval( cli, `wp_cache_set( "probe", "${ token }", "wp-stack", 600 );` );
	const out = wpEval( cli, probe );
	const json = /@@WP_STACK@@(.*?)@@END@@/s.exec( out );
	if ( ! json ) {
		throw new Error( `No report from ${ site }:\n${ out }` );
	}
	report[ site ] = {
		...JSON.parse( json[ 1 ] ),
		memory_limit: { web: await webMemory( cli, port ), cli: cliMemory( cli ) },
		web_server: await webServer( port ),
	};
}

const path = process.env.REPORT_PATH;
mkdirSync( dirname( path ), { recursive: true } );
writeFileSync( path, JSON.stringify( report, null, 2 ) + '\n' );
console.log( JSON.stringify( report, null, 2 ) );

const row = ( label, fn ) => `| ${ label } | ${ fn( report.development ) } | ${ fn( report.tests ) } |`;
const cache = ( s ) => ( s.object_cache.external ? `${ s.object_cache.dropin }${ s.object_cache.persisted ? ', persists' : ', NOT persisting' }` : 'none' );
const summary = [
	`### Stack: ${ process.env.ENTRY_NAME || 'wp-stack' }`,
	'',
	'| | development (8888) | tests (8889) |',
	'| --- | --- | --- |',
	row( 'PHP', ( s ) => s.php ),
	row( 'WordPress', ( s ) => s.wordpress ),
	row( 'Database', ( s ) => s.db_server ),
	row( 'Object cache', cache ),
	row( 'memory_limit (web / CLI)', ( s ) => `${ s.memory_limit.web } / ${ s.memory_limit.cli }` ),
	row( 'Web server', ( s ) => s.web_server ),
	row( 'Chrome (MCP and e2e)', () => report.browser.chrome ),
	row( 'Plugins', ( s ) => Object.entries( s.plugins ).map( ( [ f, v ] ) => `${ f.split( '/' )[ 0 ] } ${ v }` ).join( ', ' ) ),
	'',
].join( '\n' );
if ( process.env.GITHUB_STEP_SUMMARY ) {
	appendFileSync( process.env.GITHUB_STEP_SUMMARY, summary + '\n' );
}
