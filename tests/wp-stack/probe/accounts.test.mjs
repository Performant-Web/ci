// Self-test: one account per role on both sites, with a
// Playwright storageState and a REST application password each, available as
// files and never printed. Runs inside wp-stack.yml's test step.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { chromium } from 'playwright';

import { launchOptions } from './browser.mjs';

const dir = process.env.WP_STACK_DIR ?? '';
const accountsDir = join( dir, 'accounts' );
const ROLES = [ 'administrator', 'editor', 'author', 'subscriber', 'shop_manager' ];
const SITES = { development: 'cli', tests: 'tests-cli' };

function accounts() {
	const file = join( accountsDir, 'accounts.json' );
	assert.ok( dir && existsSync( file ), `accounts.json missing (WP_STACK_DIR="${ dir }")` );
	return JSON.parse( readFileSync( file, 'utf8' ) );
}

function wp( container, ...args ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', container, 'wp', ...args ], {
		encoding: 'utf8',
		stdio: [ 'ignore', 'pipe', 'pipe' ],
	} ).trim();
}

test( 'WP_STACK_DIR is exported for later steps', () => {
	assert.ok( dir, 'WP_STACK_DIR not set' );
	assert.ok( existsSync( dir ) );
} );

test( 'credential files are readable by the runner user only', () => {
	accounts();
	for ( const name of readdirSync( accountsDir, { recursive: true } ) ) {
		const path = join( accountsDir, name );
		if ( statSync( path ).isFile() ) {
			assert.equal( statSync( path ).mode & 0o077, 0, `${ name } is readable by others` );
		}
	}
} );

test( 'every role has an account on both sites (shop_manager with WooCommerce)', () => {
	const a = accounts();
	for ( const [ site, cli ] of Object.entries( SITES ) ) {
		assert.match( a[ site ].url, /^http:\/\/localhost:\d+$/ );
		for ( const role of ROLES ) {
			const user = a[ site ].users[ role ];
			assert.ok( user, `${ site } has no ${ role }` );
			assert.ok( user.password.length >= 24, `${ site } ${ role } password too short` );
			assert.ok( user.application_password.length >= 24, `${ site } ${ role } application password too short` );
			assert.equal( wp( cli, 'user', 'get', user.username, '--field=roles' ), role );
		}
	}
} );

test( 'passwords differ per account', () => {
	const a = accounts();
	const all = Object.values( a ).flatMap( ( s ) => Object.values( s.users ).flatMap( ( u ) => [ u.password, u.application_password ] ) );
	assert.equal( new Set( all ).size, all.length );
} );

test( 'each storageState logs a browser in as its role', async () => {
	const a = accounts();
	const browser = await chromium.launch( launchOptions );
	try {
		for ( const [ site, { url, users } ] of Object.entries( a ) ) {
			for ( const [ role, user ] of Object.entries( users ) ) {
				assert.ok( existsSync( user.storage_state ), `${ site } ${ role } storageState missing` );
				const context = await browser.newContext( { storageState: user.storage_state } );
				const page = await context.newPage();
				await page.goto( `${ url }/wp-admin/profile.php` );
				assert.doesNotMatch( page.url(), /wp-login\.php/, `${ site } ${ role } was sent to the login page` );
				if ( /\/wp-admin\/profile\.php/.test( page.url() ) ) {
					assert.equal( await page.inputValue( '#user_login' ), user.username, `${ site } ${ role } logged in as someone else` );
				} else {
					// WooCommerce keeps customers and subscribers out of wp-admin
					// and sends them to My Account: logged in, on the front end.
					assert.ok( await page.evaluate( () => document.body.classList.contains( 'logged-in' ) ), `${ site } ${ role } at ${ page.url() } is not logged in` );
					const session = ( await context.cookies() ).find( ( c ) => c.name.startsWith( 'wordpress_logged_in_' ) );
					assert.equal( decodeURIComponent( session?.value ?? '' ).split( '|' )[ 0 ], user.username, `${ site } ${ role } session belongs to someone else` );
				}
				await context.close();
			}
		}
	} finally {
		await browser.close();
	}
} );

test( 'each application password authenticates REST as its role', async () => {
	const a = accounts();
	for ( const [ site, { url, users } ] of Object.entries( a ) ) {
		for ( const [ role, user ] of Object.entries( users ) ) {
			const auth = Buffer.from( `${ user.username }:${ user.application_password }` ).toString( 'base64' );
			const res = await fetch( `${ url }/wp-json/wp/v2/users/me?context=edit`, { headers: { Authorization: `Basic ${ auth }` } } );
			assert.equal( res.status, 200, `${ site } ${ role } REST status ${ res.status }` );
			const me = await res.json();
			assert.equal( me.username, user.username );
			assert.deepEqual( me.roles, [ role ] );
		}
	}
} );

test( 'no password or application password appears in the logs, the stack report or the job summary', () => {
	const a = accounts();
	const secrets = Object.values( a ).flatMap( ( s ) => Object.values( s.users ).flatMap( ( u ) => [ u.password, u.application_password ] ) );
	const run = ( args ) => execFileSync( 'npx', [ 'wp-env', ...args ], { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'pipe' ] } );
	// The same sources the workflow uploads.
	const sources = {
		'debug.log (tests)': run( [ 'run', 'tests-cli', 'sh', '-c', 'cat wp-content/debug.log 2>/dev/null || true' ] ),
		'debug.log (development)': run( [ 'run', 'cli', 'sh', '-c', 'cat wp-content/debug.log 2>/dev/null || true' ] ),
		'wp-env logs': run( [ 'logs', 'all', '--watch=false' ] ),
	};
	for ( const file of [ process.env.GITHUB_STEP_SUMMARY, process.env.WP_STACK_REPORT ] ) {
		if ( file && existsSync( file ) ) {
			sources[ file ] = readFileSync( file, 'utf8' );
		}
	}
	for ( const [ name, text ] of Object.entries( sources ) ) {
		for ( const secret of secrets ) {
			assert.ok( ! text.includes( secret ), `a secret appears in ${ name }` );
		}
	}
} );

// The helper takes longer than Apache's 5 s keep-alive, so fetch's pooled
// connection from the tests above may be closed under it: retry once on a
// socket error only, and show the cause of anything else.
async function get( url, init ) {
	for ( let attempt = 0; ; attempt++ ) {
		try {
			return await fetch( url, init );
		} catch ( error ) {
			const code = error.cause?.code ?? '';
			if ( attempt === 0 && /^(UND_ERR_SOCKET|ECONNRESET|EPIPE)$/.test( code ) ) {
				continue;
			}
			throw new Error( `GET ${ url }: ${ error.message } (${ code || error.cause?.message || 'no cause' })` );
		}
	}
}

// Repos rerun the accounts helper after reinstalling WordPress for PHPUnit
// (README): a second run must give new, working credentials and no new users.
// Last in this file, so the tests above check the first run.
test( 'running the accounts helper again is safe: new credentials, one user per role, old ones stop working', async () => {
	const before = accounts();
	execFileSync( process.execPath, [ join( dir, 'bin', 'accounts.mjs' ) ], { stdio: [ 'ignore', 'ignore', 'inherit' ] } );
	const after = accounts();
	for ( const [ site, cli ] of Object.entries( SITES ) ) {
		for ( const role of Object.keys( after[ site ].users ) ) {
			const old = before[ site ].users[ role ];
			const now = after[ site ].users[ role ];
			assert.equal( now.username, old.username );
			assert.notEqual( now.password, old.password, `${ site } ${ role } password unchanged` );
			assert.notEqual( now.application_password, old.application_password, `${ site } ${ role } application password unchanged` );
			const logins = wp( cli, 'user', 'list', `--search=${ old.username }`, '--search-columns=user_login', '--field=user_login' ).split( '\n' );
			assert.deepEqual( logins, [ old.username ], `${ site } ${ role }: one user` );
			const status = async ( password ) => ( await get( `${ after[ site ].url }/wp-json/wp/v2/users/me`, {
				headers: { Authorization: `Basic ${ Buffer.from( `${ now.username }:${ password }` ).toString( 'base64' ) }` },
			} ) ).status;
			assert.equal( await status( now.application_password ), 200, `${ site } ${ role } new application password` );
			assert.equal( await status( old.application_password ), 401, `${ site } ${ role } old application password still works` );
		}
	}
} );
