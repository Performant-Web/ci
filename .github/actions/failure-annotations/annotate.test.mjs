// Unit tests for the failure annotations.
// Run: node --test .github/actions/failure-annotations/annotate.test.mjs
//
// The fixtures in tests/failure-annotations/fixtures are output in the formats
// the plugins' CI prints: PHPUnit 9.6 (as wp-env runs it), Playwright's list
// reporter, node:test's TAP, a WordPress debug.log and a Composer error. They
// carry planted credentials, all fake, that must never reach an annotation.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { credentials } from '../wp-stack/guard.mjs';
import { annotations, command, debugFilesIn, extract, extractFatals, MAX_LINES, redact } from './annotate.mjs';

const FIXTURES = new URL( '../../../tests/failure-annotations/fixtures/', import.meta.url ).pathname;
const fixture = ( name ) => readFileSync( join( FIXTURES, name ), 'utf8' );
const STACK = join( FIXTURES, 'stack' );
// The stack's own credentials (fixtures/stack/accounts), redacted by value
// wherever they appear; and a cookie and an auth header, redacted by context.
const STACK_VALUES = [ 'Fixture-Pass-91kd-not-real', 'abcd EFGH ijkl MNOP qrst UVWX', 'fixture-session-cookie-0f3e9a' ];
const PLANTED = [ ...STACK_VALUES, 'fixture-admin%7C1765250000%7Cabc123', 'Zml4dHVyZS1hZG1pbjpGaXh0dXJlLVBhc3MtOTFrZA==' ];

const has = ( lines, text ) => lines.some( ( l ) => l.includes( text ) );

test( 'PHPUnit: the errors and failures with their files, and the summary; not the preamble', () => {
	const lines = extract( fixture( 'phpunit.log' ) );
	for ( const want of [ 'There was 1 error:', 'Call to undefined method Performant\\CronManager\\Schedule::remove()', 'ScheduleTest.php:41', 'There was 1 failure:', 'Failed asserting that 401 is identical to 200.', 'RestTest.php:27', 'ERRORS!', 'Tests: 9, Assertions: 14, Errors: 1, Failures: 1.' ] ) {
		assert.ok( has( lines, want ), want );
	}
	for ( const not of [ 'Installing...', 'Runtime:', '9 / 9 (100%)' ] ) {
		assert.ok( ! has( lines, not ), not );
	}
} );

test( 'Playwright: each failed test\'s error, source and location, and the summary; not the passing tests', () => {
	const lines = extract( fixture( 'playwright.log' ) );
	for ( const want of [ '1) [chromium] › tests/e2e/admin.spec.ts:18:5 › Cron Manager › runs an event now', 'Error: expect(locator).toHaveText(expected) failed', 'Expected: "Event ran."', 'Received: "Event queued."', "> 21 |       .toHaveText( 'Event ran.' );", 'admin.spec.ts:21:8', '1 failed' ] ) {
		assert.ok( has( lines, want ), want );
	}
	assert.ok( ! has( lines, '✓  1 [chromium]' ), 'passing tests' );
} );

test( 'node:test (TAP): each failed test with its error and stack, and the counts; not the passing ones', () => {
	const lines = extract( fixture( 'node-test.log' ) );
	for ( const want of [ 'not ok 2 - the accounts can log in', '401 !== 200', 'accounts.test.mjs:22:9', '# fail 1' ] ) {
		assert.ok( has( lines, want ), want );
	}
	assert.ok( ! has( lines, 'ok 1 - the stack report' ), 'passing tests' );
} );

test( 'anything else: the last lines', () => {
	const lines = extract( fixture( 'composer.log' ) );
	assert.ok( has( lines, 'Problem 1' ) );
	assert.ok( has( lines, 'requires php >=8.4' ) );
} );

test( 'one step\'s output in several formats keeps every format\'s failures', () => {
	const lines = extract( fixture( 'phpunit.log' ) + fixture( 'playwright.log' ) );
	assert.ok( has( lines, 'Failed asserting that 401 is identical to 200.' ) );
	assert.ok( has( lines, 'Received: "Event queued."' ) );
} );

test( `at most ${ MAX_LINES } lines, the summary kept, colour codes and long lines trimmed`, () => {
	assert.equal( MAX_LINES, 50 );
	const many = Array.from( { length: 40 }, ( _, i ) => `${ i + 1 }) Tests\\T::test_${ i }\nFailed asserting that false is true.\n\n/var/www/html/t.php:${ i }\n` ).join( '\n' );
	const out = `PHPUnit 9.6.39\n\nThere were 40 failures:\n\n${ many }\nFAILURES!\nTests: 40, Assertions: 40, Failures: 40.\n`;
	const lines = extract( out );
	assert.ok( lines.length <= MAX_LINES, `${ lines.length } lines` );
	assert.equal( lines.at( -1 ), 'Tests: 40, Assertions: 40, Failures: 40.' );
	assert.ok( has( lines, 'more lines' ), 'says what was cut' );
	assert.deepEqual( extract( '\u001b[31mFAILED\u001b[39m thing\n' ), [ 'FAILED thing' ] );
	assert.ok( extract( `x${ 'y'.repeat( 5000 ) }\n` )[ 0 ].length <= 500 );
} );

test( 'debug.log: each PHP fatal once, with its stack trace; not notices or warnings', () => {
	const lines = extractFatals( fixture( 'debug.log' ) );
	assert.equal( lines.filter( ( l ) => l.includes( 'PHP Fatal error:  Uncaught TypeError' ) ).length, 1, 'the repeated fatal once' );
	assert.ok( has( lines, '(2 times)' ) );
	for ( const want of [ 'Stack trace:', '#0 /var/www/html/wp-content/plugins/performant-cron-manager/src/Admin/Page.php(88)', 'thrown in /var/www/html/wp-content/plugins/performant-cron-manager/src/Runner.php on line 21', 'PHP Parse error:  syntax error, unexpected token "}"' ] ) {
		assert.ok( has( lines, want ), want );
	}
	for ( const not of [ 'PHP Deprecated', 'PHP Warning' ] ) {
		assert.ok( ! has( lines, not ), not );
	}
	assert.deepEqual( extractFatals( '[09-Dec-2026 04:31:12 UTC] PHP Notice:  x\n' ), [] );
} );

test( 'redaction: the stack\'s credentials, cookies, auth headers and tokens', () => {
	const values = credentials( STACK );
	assert.ok( values.includes( 'Fixture-Pass-91kd-not-real' ), 'reads the stack\'s accounts' );
	// Built at run time, so the secret scan never sees a token-shaped string here.
	const tokens = [ `gh${ 'p' }_${ 'A1b2'.repeat( 9 ) }`, `github_${ 'pat' }_${ 'X9'.repeat( 20 ) }`, `sk-${ 'ant' }-api03-${ 'k'.repeat( 30 ) }` ];
	const text = [
		...STACK_VALUES.map( ( p ) => `planted ${ p } here` ),
		`url-encoded ${ encodeURIComponent( 'Fixture-Pass-91kd-not-real' ) }`,
		'Cookie: wordpress_logged_in_0123456789abcdef0123456789abcdef=fixture-admin%7C1765250000%7Cabc123; wp-settings-1=libraryContent%3Dbrowse',
		'Set-Cookie: wordpress_sec_0123456789abcdef0123456789abcdef=s3cr3t-value; path=/wp-admin',
		'Authorization: Basic Zml4dHVyZS1hZG1pbjpGaXh0dXJlLVBhc3MtOTFrZA==',
		'headers: { authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-DEF_123" }',
		...tokens.map( ( t ) => `token ${ t } end` ),
		'POST /wp-login.php log=admin&pwd=hunter2-not-real&rememberme=forever',
		'{"username":"admin","password":"json-pass-not-real","application_password":"wxyz ABCD"}',
		'git clone https://x-access-token:url-token-not-real@github.com/Performant-Web/example',
		'/wp-admin/admin.php?page=cron&_wpnonce=0a1b2c3d4e',
	].join( '\n' );
	const out = redact( text, values );
	for ( const secret of [ ...PLANTED, 's3cr3t-value', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-DEF_123', ...tokens, 'hunter2-not-real', 'json-pass-not-real', 'wxyz ABCD', 'url-token-not-real', '0a1b2c3d4e', 'libraryContent' ] ) {
		assert.ok( ! out.includes( secret ), `${ secret } is redacted` );
	}
	assert.match( out, /\[redacted\]/ );
	assert.match( out, /wordpress_logged_in_0123456789abcdef0123456789abcdef=\[redacted\]/, 'keeps the cookie\'s name' );
	assert.match( out, /POST \/wp-login\.php log=admin&pwd=\[redacted\]&rememberme=forever/, 'keeps the rest of the line' );
} );

test( 'the workflow command: one line, data and title escaped, so a log line can\'t start a command of its own', () => {
	const c = command( 'Tests failed: most-common, php 8.3', [ 'line 1 %0A::add-mask::x', 'line 2\r' ] );
	assert.equal( c.split( '\n' ).length, 1 );
	assert.equal( c, '::error title=Tests failed%3A most-common%2C php 8.3::line 1 %250A::add-mask::x%0Aline 2%0D' );
} );

function logs( files ) {
	const dir = mkdtempSync( join( tmpdir(), 'failure-logs-' ) );
	for ( const [ name, from ] of Object.entries( files ) ) {
		writeFileSync( join( dir, name ), from.map( fixture ).join( '' ) );
	}
	return dir;
}

test( 'an annotation per failed step, and one for PHP fatals; every one redacted', () => {
	const dir = logs( { 'tests.log': [ 'phpunit.log', 'playwright.log' ], 'composer.log': [ 'composer.log' ] } );
	const debug = join( dir, 'debug.log' );
	copyFileSync( join( FIXTURES, 'debug.log' ), debug );
	const steps = { composer: { outcome: 'success' }, stack: { outcome: 'failure' }, tests: { outcome: 'failure' }, report: { outcome: 'skipped' } };
	const notes = annotations( { steps, logsDir: dir, debugFiles: [ debug ], secrets: credentials( STACK ) } );
	assert.deepEqual( notes.map( ( n ) => n.title ), [ 'stack failed', 'tests failed', 'PHP fatal errors in debug.log' ] );
	assert.match( notes[ 0 ].message, /No output was captured/ );
	assert.match( notes[ 1 ].message, /Failed asserting that 401 is identical to 200\./ );
	assert.match( notes[ 1 ].message, /Received: "Event queued\."/ );
	assert.match( notes[ 2 ].message, /Uncaught TypeError/ );
	for ( const n of notes ) {
		for ( const p of PLANTED ) {
			assert.ok( ! n.message.includes( p ), `${ n.title }: ${ p }` );
		}
		assert.ok( n.message.split( '\n' ).length <= MAX_LINES, n.title );
	}
} );

test( 'PHP fatals are annotated even when no step with an id failed; nothing to say, nothing written', () => {
	const dir = logs( {} );
	const debug = join( dir, 'debug.log' );
	copyFileSync( join( FIXTURES, 'debug.log' ), debug );
	assert.deepEqual( annotations( { steps: { tests: { outcome: 'success' } }, logsDir: dir, debugFiles: [ debug ], secrets: [] } ).map( ( n ) => n.title ), [ 'PHP fatal errors in debug.log' ] );
	assert.deepEqual( annotations( { steps: { tests: { outcome: 'success' } }, logsDir: dir, debugFiles: [], secrets: [] } ), [] );
} );

test( 'the debug logs as the stack collects them: debug-<site>.log, and a plain debug.log; not the tails\' own errors', () => {
	const dir = mkdtempSync( join( tmpdir(), 'logs-' ) );
	mkdirSync( join( dir, 'more' ) );
	for ( const name of [ 'debug-development.log', 'debug-tests.log', 'debug-tests.tail-errors.log', 'access-tests.log', 'more/debug.log', 'not-debug.log' ] ) {
		writeFileSync( join( dir, name ), 'x\n' );
	}
	assert.deepEqual( debugFilesIn( dir ).map( ( f ) => f.slice( dir.length + 1 ) ), [ 'debug-development.log', 'debug-tests.log', 'more/debug.log' ] );
	assert.deepEqual( debugFilesIn( join( dir, 'missing' ) ), [] );
	assert.deepEqual( debugFilesIn( '' ), [] );
} );
