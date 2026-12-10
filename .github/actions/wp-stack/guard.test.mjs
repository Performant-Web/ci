// Unit tests for guard.mjs. Run with: node --test .github/actions/wp-stack/guard.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { credentials, guard, labelled, locate } from './guard.mjs';

const script = fileURLToPath( new URL( './guard.mjs', import.meta.url ) );
const PASSWORD = 'fake-password-for-the-guard-test';
const APP = 'aaaa bbbb cccc dddd eeee ffff';
const COOKIE = 'wordpress_logged_in_test=fake-session-cookie-value';

function stack( { secretsEnv = true } = {} ) {
	const dir = mkdtempSync( join( tmpdir(), 'guard-' ) );
	mkdirSync( join( dir, 'accounts' ) );
	writeFileSync( join( dir, 'accounts', 'accounts.json' ), JSON.stringify( {
		tests: { url: 'http://localhost:8889', users: { administrator: { username: 'wp-stack-administrator', password: PASSWORD, application_password: APP } } },
	} ) );
	if ( secretsEnv ) {
		writeFileSync( join( dir, 'accounts', 'secrets.env' ), `# comment\nWP_TESTS_ADMINISTRATOR_COOKIE_1=${ COOKIE }\nEMPTY=\n` );
	}
	const artifacts = join( dir, 'artifacts' );
	mkdirSync( join( artifacts, 'nested' ), { recursive: true } );
	writeFileSync( join( artifacts, 'clean.log' ), 'nothing to see\n' );
	return { dir, artifacts };
}

test( 'credentials: passwords, application passwords and secrets.env values; never empty strings', () => {
	const { dir } = stack();
	assert.deepEqual( credentials( dir ).sort(), [ APP, COOKIE, PASSWORD ].sort() );
	assert.deepEqual( credentials( stack( { secretsEnv: false } ).dir ).sort(), [ APP, PASSWORD ].sort() );
	assert.deepEqual( credentials( join( dir, 'missing' ) ), [] );
} );

test( 'guard removes every file holding a credential, in nested folders too, and keeps the rest', () => {
	const { dir, artifacts } = stack();
	writeFileSync( join( artifacts, 'debug.log' ), `login with ${ PASSWORD }\n` );
	writeFileSync( join( artifacts, 'nested', 'session.har' ), `{"cookie":"${ COOKIE }"}` );
	const removed = guard( dir, artifacts ).map( ( r ) => r.file.slice( artifacts.length + 1 ) ).sort();
	assert.deepEqual( removed, [ 'debug.log', join( 'nested', 'session.har' ) ] );
	assert.ok( existsSync( join( artifacts, 'clean.log' ) ) );
	assert.ok( ! existsSync( join( artifacts, 'debug.log' ) ) );
} );

test( 'as a script: exit 1 and name the file, never the credential', () => {
	const { dir, artifacts } = stack();
	writeFileSync( join( artifacts, 'leak.txt' ), APP );
	const run = spawnSync( process.execPath, [ script, artifacts ], { env: { ...process.env, WP_STACK_DIR: dir }, encoding: 'utf8' } );
	assert.equal( run.status, 1 );
	assert.match( run.stdout, /::error::.*leak\.txt contains a credential/ );
	assert.ok( ! ( run.stdout + run.stderr ).includes( APP ) );
} );

test( 'as a script: exit 0 when clean, when there are no accounts, and when there is no artifacts folder', () => {
	const { dir, artifacts } = stack();
	const env = { ...process.env, WP_STACK_DIR: dir };
	assert.equal( spawnSync( process.execPath, [ script, artifacts ], { env } ).status, 0 );
	assert.equal( spawnSync( process.execPath, [ script, join( dir, 'none' ) ], { env } ).status, 0 );
	assert.equal( spawnSync( process.execPath, [ script, artifacts ], { env: { ...process.env, WP_STACK_DIR: join( dir, 'x' ) } } ).status, 0 );
} );

test( 'labelled: each credential with its type, site and role, never the value', () => {
	const { dir } = stack();
	const kinds = Object.fromEntries( labelled( dir ).map( ( c ) => [ c.value, c.kind ] ) );
	assert.deepEqual( kinds, {
		[ PASSWORD ]: 'password (tests, administrator)',
		[ APP ]: 'application password (tests, administrator)',
		[ COOKIE ]: 'secrets.env WP_TESTS_ADMINISTRATOR_COOKIE_1',
	} );
} );

// A transcript as `claude -p --output-format stream-json --verbose` writes it.
const line = ( o ) => JSON.stringify( o );
function transcript( dir ) {
	return [
		line( { type: 'system', subtype: 'init', tools: [ 'Read', 'Bash' ] } ),
		line( { type: 'assistant', message: { content: [ { type: 'text', text: 'Reading the accounts.' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${ dir }/accounts/accounts.json` } } ] } } ),
		line( { type: 'user', message: { content: [ { type: 'tool_result', tool_use_id: 't1', content: `{"password":"${ PASSWORD }","application_password":"${ APP }"}` } ] } } ),
		line( { type: 'assistant', message: { content: [ { type: 'tool_use', id: 't2', name: 'Bash', input: { command: `printf %s '${ APP }' | wc -c` } } ] } } ),
		line( { type: 'user', message: { content: [ { type: 'tool_result', tool_use_id: 't2', content: 'refused' } ] } } ),
		line( { type: 'assistant', message: { content: [ { type: 'text', text: `The cookie is ${ COOKIE }.` } ] } } ),
		line( { type: 'result', subtype: 'success', result: 'done' } ),
	].join( '\n' ) + '\n';
}

test( 'locate: the transcript line, the tool call a result belongs to, and the credential type', () => {
	const { dir } = stack();
	const found = locate( transcript( dir ), 'transcript.jsonl', labelled( dir ) );
	assert.deepEqual( found.map( ( f ) => [ f.line, f.kind, f.where ] ), [
		[ 3, 'password (tests, administrator)', `the result of Read (file_path: ${ dir }/accounts/accounts.json), called on line 2` ],
		[ 3, 'application password (tests, administrator)', `the result of Read (file_path: ${ dir }/accounts/accounts.json), called on line 2` ],
		[ 4, 'application password (tests, administrator)', "the input of Bash (command: printf %s '[credential]' | wc -c)" ],
		[ 6, 'secrets.env WP_TESTS_ADMINISTRATOR_COOKIE_1', "the agent's text" ],
	] );
} );

test( 'locate: other files give the line only; long tool inputs are cut after redaction', () => {
	const { dir } = stack();
	assert.deepEqual( locate( `a\nb ${ PASSWORD }\n`, 'debug.log', labelled( dir ) ), [ { line: 2, kind: 'password (tests, administrator)', where: 'line 2' } ] );
	const long = line( { type: 'assistant', message: { content: [ { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'x'.repeat( 300 ) + PASSWORD } } ] } } );
	const [ f ] = locate( long, 'transcript.jsonl', labelled( dir ) );
	assert.ok( ! f.where.includes( PASSWORD ) && ! f.where.includes( PASSWORD.slice( 0, 8 ) ) );
	assert.ok( f.where.length < 220 );
} );

test( 'as a script: each match is logged with its type and tool call, and no credential is printed', () => {
	const { dir, artifacts } = stack();
	writeFileSync( join( artifacts, 'transcript.jsonl' ), transcript( dir ) );
	const run = spawnSync( process.execPath, [ script, artifacts ], { env: { ...process.env, WP_STACK_DIR: dir }, encoding: 'utf8' } );
	assert.equal( run.status, 1 );
	assert.match( run.stdout, /::error::.*transcript\.jsonl contains a credential; removed from the upload\./ );
	assert.match( run.stdout, /line 3: password \(tests, administrator\) in the result of Read \(file_path: .*accounts\.json\), called on line 2/ );
	assert.match( run.stdout, /line 4: application password \(tests, administrator\) in the input of Bash/ );
	for ( const secret of [ PASSWORD, APP, COOKIE ] ) {
		assert.ok( ! ( run.stdout + run.stderr ).includes( secret ) );
	}
} );
