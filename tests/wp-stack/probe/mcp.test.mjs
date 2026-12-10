// Self-test for the MCP tool servers. Starts every MCP server in
// $WP_STACK_DIR/mcp.json the way an MCP client does (stdio) and uses it against
// the development site: Playwright MCP once per role, Chrome DevTools MCP for
// the console and network, and Query Monitor on the development site only.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const dir = process.env.WP_STACK_DIR ?? '';
// The development site's URL as the accounts helper wrote it (it honours WP_ENV_PORT).
const DEV = existsSync( join( dir, 'accounts', 'accounts.json' ) )
	? JSON.parse( readFileSync( join( dir, 'accounts', 'accounts.json' ), 'utf8' ) ).development.url
	: 'http://localhost:8888';
const clients = [];

function config() {
	const file = join( dir, 'mcp.json' );
	assert.ok( dir && existsSync( file ), `mcp.json missing (WP_STACK_DIR="${ dir }")` );
	return JSON.parse( readFileSync( file, 'utf8' ) ).mcpServers;
}

function secrets() {
	const accounts = JSON.parse( readFileSync( join( dir, 'accounts', 'accounts.json' ), 'utf8' ) );
	return Object.values( accounts ).flatMap( ( s ) => Object.values( s.users ).flatMap( ( u ) => [ u.password, u.application_password ] ) );
}

async function connect( name ) {
	const server = config()[ name ];
	assert.ok( server, `no "${ name }" server in mcp.json` );
	const client = new Client( { name: 'wp-stack-selftest', version: '1.0.0' } );
	await client.connect( new StdioClientTransport( { command: server.command, args: server.args, env: { ...process.env, ...( server.env ?? {} ) }, stderr: 'inherit' } ) );
	clients.push( client );
	return client;
}

async function call( client, name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 120000 } );
	const text = ( result.content ?? [] ).filter( ( c ) => c.type === 'text' ).map( ( c ) => c.text ).join( '\n' );
	assert.ok( ! result.isError, `${ name } failed: ${ text.slice( 0, 500 ) }` );
	for ( const secret of secrets() ) {
		assert.ok( ! text.includes( secret ), `${ name } returned a credential` );
	}
	return text;
}

function wp( container, ...args ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', container, 'wp', ...args ], { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'pipe' ] } ).trim();
}

after( async () => {
	await Promise.allSettled( clients.map( ( c ) => c.close() ) );
} );

test( 'mcp.json lists Playwright per role and Chrome DevTools, with local commands', () => {
	const servers = config();
	for ( const role of [ 'administrator', 'editor', 'author', 'subscriber', 'shop-manager' ] ) {
		assert.ok( servers[ `playwright-${ role }` ], `no playwright-${ role }` );
	}
	assert.ok( servers[ 'chrome-devtools' ], 'no chrome-devtools' );
	for ( const [ name, server ] of Object.entries( servers ) ) {
		assert.equal( server.command, 'node', `${ name } should run a locally installed server, not npx` );
		assert.ok( existsSync( server.args[ 0 ] ), `${ name } entry point missing: ${ server.args[ 0 ] }` );
	}
	assert.ok( servers[ 'chrome-devtools' ].args.includes( '--no-usage-statistics' ), 'DevTools MCP must not send usage statistics' );
	assert.ok( servers[ 'chrome-devtools' ].args.includes( '--no-performance-crux' ), 'DevTools MCP must not send trace URLs to CrUX' );
} );

test( 'Playwright MCP as administrator sees the dashboard with Query Monitor', async () => {
	const client = await connect( 'playwright-administrator' );
	const tools = ( await client.listTools() ).tools.map( ( t ) => t.name );
	for ( const name of [ 'browser_navigate', 'browser_snapshot', 'browser_console_messages', 'browser_network_requests', 'browser_take_screenshot' ] ) {
		assert.ok( tools.includes( name ), `Playwright MCP has no ${ name }` );
	}
	const page = await call( client, 'browser_navigate', { url: `${ DEV }/wp-admin/` } );
	assert.doesNotMatch( page, /wp-login\.php/, 'administrator was sent to the login page' );
	assert.match( page, /Dashboard/ );
	const qm = await call( client, 'browser_evaluate', { function: "() => !! document.getElementById( 'wp-admin-bar-query-monitor' )" } );
	assert.match( qm, /true/, 'Query Monitor is not on the admin bar' );
} );

test( 'Playwright MCP as subscriber is logged in, and kept out of wp-admin by WooCommerce', async () => {
	const client = await connect( 'playwright-subscriber' );
	const page = await call( client, 'browser_navigate', { url: `${ DEV }/wp-admin/` } );
	assert.doesNotMatch( page, /wp-login\.php/, 'subscriber was sent to the login page' );
	assert.match( page, /my-account/, 'subscriber should land on My Account' );
} );

test( 'Playwright MCP as editor can open the post editor', async () => {
	const client = await connect( 'playwright-editor' );
	const page = await call( client, 'browser_navigate', { url: `${ DEV }/wp-admin/edit.php` } );
	assert.doesNotMatch( page, /wp-login\.php/ );
	assert.match( page, /Posts/ );
} );

test( 'Chrome DevTools MCP reads a console error and a failed request', async () => {
	const client = await connect( 'chrome-devtools' );
	const tools = ( await client.listTools() ).tools.map( ( t ) => t.name );
	for ( const name of [ 'new_page', 'list_pages', 'navigate_page', 'list_console_messages', 'list_network_requests', 'performance_start_trace', 'take_screenshot' ] ) {
		assert.ok( tools.includes( name ), `DevTools MCP has no ${ name }` );
	}
	// Page-scoped tools take the page's id (DevTools MCP's pageIdRouting).
	const url = `${ DEV }/?wp-stack-probe=errors`;
	await call( client, 'new_page', { url } );
	const pages = await call( client, 'list_pages' );
	const pageId = Number( new RegExp( `(\\d+):[^\\n]*${ url.replace( /[?.]/g, '\\$&' ) }` ).exec( pages )?.[ 1 ] );
	assert.ok( pageId, `probe page not in list_pages:\n${ pages }` );
	const deadline = Date.now() + 15000;
	let consoleText = '';
	let network = '';
	while ( Date.now() < deadline ) {
		consoleText = await call( client, 'list_console_messages', { pageId } );
		network = await call( client, 'list_network_requests', { pageId } );
		// Wait for the response, not only the request: it shows as [pending] first.
		if ( consoleText.includes( 'wp-stack-probe console error' ) && /wp-stack-probe-missing.*404/.test( network ) ) {
			break;
		}
		await new Promise( ( r ) => setTimeout( r, 500 ) );
	}
	assert.match( consoleText, /wp-stack-probe console error/ );
	assert.match( network, /wp-stack-probe-missing.*404/ );
} );

test( 'Query Monitor runs on the development site only', () => {
	assert.equal( wp( 'cli', 'plugin', 'get', 'query-monitor', '--field=status' ), 'active' );
	assert.throws( () => wp( 'tests-cli', 'plugin', 'is-installed', 'query-monitor' ), 'Query Monitor must not be on the tests site' );
} );

test( 'Playwright MCP redacts a credential the page shows', async () => {
	const file = join( dir, 'accounts', 'secrets.env' );
	assert.ok( existsSync( file ), 'secrets.env missing' );
	const listed = readFileSync( file, 'utf8' );
	for ( const secret of secrets() ) {
		assert.ok( listed.includes( `=${ secret }` ), 'a credential is missing from secrets.env' );
	}
	for ( const server of Object.values( config() ).filter( ( s ) => s.args.some( ( a ) => a.includes( 'playwright' ) ) ) ) {
		assert.ok( server.args.includes( '--secrets' ) && server.args.includes( file ), 'Playwright MCP is not given secrets.env' );
	}
	// Make the page hand back a real password, as a careless page or log might.
	const { development } = JSON.parse( readFileSync( join( dir, 'accounts', 'accounts.json' ), 'utf8' ) );
	const password = development.users.administrator.password;
	const name = listed.split( '\n' ).find( ( l ) => l.endsWith( `=${ password }` ) ).split( '=' )[ 0 ];
	const client = await connect( 'playwright-administrator' );
	await call( client, 'browser_navigate', { url: `${ DEV }/` } );
	const text = await call( client, 'browser_evaluate', { function: `() => 'shown: ' + ${ JSON.stringify( password ) }` } );
	// call() already failed if the password itself came back.
	assert.ok( text.includes( `<secret>${ name }</secret>` ), `the password was not replaced by its name (${ name })` );
} );
