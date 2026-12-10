// Chrome's sandbox is on in every browser the stack drives: each Playwright MCP server and the e2e runner open chrome://sandbox,
// which must report every layer sandboxed. Chrome DevTools MCP refuses chrome://
// URLs, so for it we read /proc for the Chrome it launched instead: every
// renderer must run under seccomp-bpf in its own PID namespace, the two layers
// chrome://sandbox checks. All of them run
// Google Chrome stable from /opt/google/chrome, the build Ubuntu's AppArmor
// profile lets use unprivileged user namespaces, so we test the browser setup
// users have. Runs inside wp-stack.yml's test step.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright';

import { launchOptions } from './browser.mjs';

const dir = process.env.WP_STACK_DIR ?? '';
const CHROME = '/opt/google/chrome/chrome';
const clients = [];

function servers() {
	const file = join( dir, 'mcp.json' );
	assert.ok( dir && existsSync( file ), `mcp.json missing (WP_STACK_DIR="${ dir }")` );
	return JSON.parse( readFileSync( file, 'utf8' ) ).mcpServers;
}

async function connect( name, server ) {
	const client = new Client( { name: 'wp-stack-sandbox-test', version: '1.0.0' } );
	const transport = new StdioClientTransport( { command: server.command, args: server.args, env: { ...process.env, ...( server.env ?? {} ) }, stderr: 'inherit' } );
	await client.connect( transport );
	clients.push( client );
	return { client, pid: transport.pid };
}

// Every process below root: [ { pid, args } ].
function descendants( root ) {
	const rows = execFileSync( 'ps', [ '-eo', 'pid=,ppid=,args=' ], { encoding: 'utf8' } )
		.trim().split( '\n' ).map( ( line ) => {
			const [ , pid, ppid, args ] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec( line );
			return { pid: Number( pid ), ppid: Number( ppid ), args };
		} );
	const found = [];
	const queue = [ root ];
	while ( queue.length ) {
		const parent = queue.shift();
		for ( const row of rows.filter( ( r ) => r.ppid === parent ) ) {
			found.push( row );
			queue.push( row.pid );
		}
	}
	return found;
}

function status( pid ) {
	return readFileSync( `/proc/${ pid }/status`, 'utf8' );
}

async function call( client, name, args = {} ) {
	const result = await client.callTool( { name, arguments: args }, undefined, { timeout: 120000 } );
	const text = ( result.content ?? [] ).filter( ( c ) => c.type === 'text' ).map( ( c ) => c.text ).join( '\n' );
	assert.ok( ! result.isError, `${ name } failed: ${ text.slice( 0, 500 ) }` );
	return text;
}

// chrome://sandbox ends with this verdict when every layer is on.
function assertSandboxed( text, who ) {
	assert.doesNotMatch( text, /not adequately sandboxed/i, `${ who }: Chrome reports it is NOT sandboxed` );
	assert.match( text, /You are adequately sandboxed/i, `${ who }: no sandbox verdict on chrome://sandbox` );
}

after( async () => {
	await Promise.allSettled( clients.map( ( c ) => c.close() ) );
} );

test( 'Playwright MCP, every role: Chrome stable with its sandbox on', async () => {
	const playwright = Object.entries( servers() ).filter( ( [ name ] ) => name.startsWith( 'playwright-' ) );
	assert.ok( playwright.length >= 4, 'no Playwright MCP servers in mcp.json' );
	for ( const [ name, server ] of playwright ) {
		assert.ok( server.args.includes( '--sandbox' ), `${ name } is not started with --sandbox` );
		assert.ok( ! server.args.includes( '--no-sandbox' ), `${ name } is started with --no-sandbox` );
		const { client } = await connect( name, server );
		await call( client, 'browser_navigate', { url: 'chrome://sandbox' } );
		assertSandboxed( await call( client, 'browser_snapshot' ), name );
		await client.close();
	}
} );

test( 'Chrome DevTools MCP: Chrome stable with its sandbox on', async () => {
	const server = servers()[ 'chrome-devtools' ];
	assert.ok( server, 'no chrome-devtools server in mcp.json' );
	assert.ok( ! server.args.some( ( a ) => a.includes( 'no-sandbox' ) ), 'DevTools MCP is started with --no-sandbox' );
	const { client, pid } = await connect( 'chrome-devtools', server );
	await call( client, 'new_page', { url: 'about:blank' } );

	const chrome = descendants( pid ).filter( ( p ) => p.args.startsWith( CHROME ) );
	const browser = chrome.find( ( p ) => ! p.args.includes( '--type=' ) );
	assert.ok( browser, `DevTools MCP did not start ${ CHROME }` );
	assert.doesNotMatch( browser.args, /--no-sandbox|--disable-seccomp|--no-zygote-sandbox/, 'DevTools Chrome runs with a sandbox switch off' );

	const renderers = chrome.filter( ( p ) => p.args.includes( '--type=renderer' ) );
	assert.ok( renderers.length > 0, 'DevTools Chrome has no renderer process' );
	for ( const { pid: renderer } of renderers ) {
		const s = status( renderer );
		assert.match( s, /^Seccomp:\s*2$/m, `renderer ${ renderer } is not under seccomp-bpf` );
		const nspid = /^NSpid:\s*(.*)$/m.exec( s )?.[ 1 ].trim().split( /\s+/ ) ?? [];
		assert.ok( nspid.length > 1, `renderer ${ renderer } is not in its own PID namespace` );
	}
} );

test( 'the e2e runner: Chrome stable with its sandbox on, the version the stack report records', async () => {
	const browser = await chromium.launch( launchOptions );
	try {
		const page = await browser.newPage();
		await page.goto( 'chrome://sandbox' );
		assertSandboxed( await page.locator( 'body' ).innerText(), 'e2e runner' );
		const report = JSON.parse( readFileSync( process.env.WP_STACK_REPORT ?? '', 'utf8' ) );
		assert.match( report.browser?.chrome ?? '', /^\d+\.\d+\.\d+\.\d+$/, 'stack report has no Chrome version' );
		assert.equal( browser.version(), report.browser.chrome, `the e2e runner is not ${ CHROME }` );
	} finally {
		await browser.close();
	}
} );
