// Self-test: full log visibility. Every log source streams into
// $WP_STACK_DIR/logs while the job runs, so the agent can read them as it
// works, and `logs.mjs collect` copies them for upload with cookies redacted.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const entry = JSON.parse( process.env.WP_STACK_ENTRY ?? '{}' );
const dir = process.env.WP_STACK_DIR ?? '';
const logs = join( dir, 'logs' );
const SITES = { development: 'http://localhost:8888', tests: 'http://localhost:8889' };

const marker = () => `m${ Date.now().toString( 36 ) }${ Math.floor( Math.random() * 1e6 ).toString( 36 ) }`;

async function hit( site, kind, m ) {
	const res = await fetch( `${ SITES[ site ] }/?wp-stack-probe=${ kind }&marker=${ m }` );
	await res.arrayBuffer();
	return res.status;
}

async function waitFor( file, text, timeout = 20000 ) {
	const path = join( logs, file );
	const deadline = Date.now() + timeout;
	while ( Date.now() < deadline ) {
		if ( existsSync( path ) && readFileSync( path, 'utf8' ).includes( text ) ) {
			return;
		}
		await new Promise( ( r ) => setTimeout( r, 250 ) );
	}
	assert.fail( `"${ text }" did not reach logs/${ file } within ${ timeout } ms` );
}

test( 'the log folder has every source for this stack', () => {
	assert.ok( dir && existsSync( logs ), `logs folder missing (WP_STACK_DIR="${ dir }")` );
	const want = [];
	for ( const site of Object.keys( SITES ) ) {
		want.push( `debug-${ site }.log`, `web-access-${ site }.log`, `web-error-${ site }.log`, `db-slow-${ site }.log` );
	}
	if ( entry.object_cache === 'redis' ) {
		want.push( 'redis-monitor.log' );
	}
	const have = readdirSync( logs );
	for ( const file of want ) {
		assert.ok( have.includes( file ), `logs/${ file } missing (have: ${ have.join( ', ' ) })` );
	}
	assert.ok( existsSync( join( logs, 'README.md' ) ), 'logs/README.md missing' );
} );

for ( const site of Object.keys( SITES ) ) {
	test( `${ site }: a PHP notice reaches debug.log live`, async () => {
		const m = marker();
		await hit( site, 'notice', m );
		await waitFor( `debug-${ site }.log`, `wp-stack-probe notice ${ m }` );
	} );

	test( `${ site }: each request reaches the web server's access log`, async () => {
		const m = marker();
		await hit( site, 'none', m );
		await waitFor( `web-access-${ site }.log`, `marker=${ m }` );
	} );

	test( `${ site }: PHP output to stderr reaches the web server's error log`, async () => {
		const m = marker();
		await hit( site, 'stderr', m );
		await waitFor( `web-error-${ site }.log`, `wp-stack-probe stderr ${ m }` );
	} );

	test( `${ site }: a slow query reaches the slow query log`, async () => {
		const m = marker();
		await hit( site, 'slow', m );
		await waitFor( `db-slow-${ site }.log`, `wp-stack-probe slow ${ m }` );
	} );
}

test( 'Redis MONITOR shows object cache writes', { skip: entry.object_cache !== 'redis' }, async () => {
	const m = marker();
	await hit( 'development', 'cache', m );
	await waitFor( 'redis-monitor.log', `wp-stack-probe-${ m }` );
} );

test( 'Playwright MCP records the browser\'s network as HAR', async () => {
	const server = JSON.parse( readFileSync( join( dir, 'mcp.json' ), 'utf8' ) ).mcpServers[ 'playwright-administrator' ];
	const client = new Client( { name: 'wp-stack-selftest', version: '1.0.0' } );
	await client.connect( new StdioClientTransport( { command: server.command, args: server.args, stderr: 'inherit' } ) );
	try {
		await client.callTool( { name: 'browser_navigate', arguments: { url: `${ SITES.development }/?wp-stack-probe=errors` } }, undefined, { timeout: 120000 } );
		await client.callTool( { name: 'browser_close', arguments: {} }, undefined, { timeout: 60000 } );
	} finally {
		await client.close();
	}
	await waitFor( join( 'har', 'playwright-administrator.har' ), 'wp-stack-probe-missing' );
} );

test( 'collect copies the logs for upload, with cookies and authorization redacted', () => {
	const out = mkdtempSync( join( tmpdir(), 'wp-stack-collect-' ) );
	execFileSync( 'node', [ join( dir, 'bin', 'logs.mjs' ), 'collect', out ], { stdio: 'inherit' } );
	for ( const file of [ 'debug-development.log', 'web-access-tests.log', 'db-slow-development.log', 'README.md' ] ) {
		assert.ok( existsSync( join( out, file ) ), `collect did not copy ${ file }` );
	}
	const harFile = join( out, 'har', 'playwright-administrator.har' );
	assert.ok( existsSync( harFile ), 'collect did not copy the HAR' );
	const har = JSON.parse( readFileSync( harFile, 'utf8' ) );
	const headers = har.log.entries.flatMap( ( e ) => [ ...e.request.headers, ...e.response.headers ] );
	const sensitive = headers.filter( ( h ) => /^(cookie|set-cookie|authorization)$/i.test( h.name ) );
	assert.ok( sensitive.length > 0, 'expected the logged-in requests to carry cookies' );
	for ( const h of sensitive ) {
		assert.equal( h.value, '[redacted]', `${ h.name } not redacted` );
	}
	for ( const e of har.log.entries ) {
		for ( const c of [ ...( e.request.cookies ?? [] ), ...( e.response.cookies ?? [] ) ] ) {
			assert.equal( c.value, '[redacted]', `cookie ${ c.name } not redacted` );
		}
	}
} );
