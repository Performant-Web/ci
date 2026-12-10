// Writes $WP_STACK_DIR/mcp.json: the MCP servers the agent uses
// against the development site, for any MCP client (`claude --mcp-config`,
// claude-code-action, Codex, Cursor...).
//
//   playwright-<role>  Playwright MCP, headless Chrome, logged in as that role
//                      (its storageState); credentials redacted from responses;
//                      network recorded to logs/har/<server>.har.
//   chrome-devtools    Chrome DevTools MCP, headless: console, network,
//                      performance traces. No usage statistics, no CrUX lookups.
//
// Both run Google Chrome stable from /opt/google/chrome with Chrome's sandbox
// on, as users run it. Ubuntu 24.04 lets only binaries with an AppArmor
// profile use the unprivileged user namespaces the sandbox needs, and it ships
// one for that path (Chrome for Testing has none). Never --no-sandbox, and
// never the machine-wide apparmor_restrict_unprivileged_userns switch.
//
// The servers are installed from mcp-servers/package-lock.json into
// $WP_STACK_DIR/mcp-servers by the action; mcp.json runs them with node, so
// nothing is fetched when a client starts them.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.WP_STACK_DIR;
const modules = join( dir, 'mcp-servers', 'node_modules' );
const accountsFile = join( dir, 'accounts', 'accounts.json' );
const secrets = join( dir, 'accounts', 'secrets.env' );
const output = join( dir, 'mcp-output' );
const configs = join( dir, 'mcp-config' );
mkdirSync( output, { recursive: true } );
mkdirSync( configs, { recursive: true } );
mkdirSync( join( dir, 'logs', 'har' ), { recursive: true } );

export const CHROME = '/opt/google/chrome/chrome';
if ( ! existsSync( CHROME ) ) {
	throw new Error( `Google Chrome stable is not at ${ CHROME }; the MCP servers need it (sandboxed).` );
}

const playwright = join( modules, '@playwright', 'mcp', 'cli.js' );
const devtools = join( modules, 'chrome-devtools-mcp', 'out', 'Default', 'gen', 'src', 'bin', 'chrome-devtools-mcp.js' );
for ( const entry of [ playwright, devtools ] ) {
	if ( ! existsSync( entry ) ) {
		throw new Error( `MCP server not installed: ${ entry }` );
	}
}

const servers = {};
if ( existsSync( accountsFile ) ) {
	const { development } = JSON.parse( readFileSync( accountsFile, 'utf8' ) );
	for ( const [ role, user ] of Object.entries( development.users ) ) {
		const name = `playwright-${ role.replace( /_/g, '-' ) }`;
		// The role's login, and the browser's network recorded as HAR into
		// logs/har (written when the browser closes; response bodies omitted).
		const configFile = join( configs, `${ name }.json` );
		writeFileSync( configFile, JSON.stringify( {
			browser: {
				contextOptions: {
					storageState: user.storage_state,
					recordHar: { path: join( dir, 'logs', 'har', `${ name }.har` ), content: 'omit' },
				},
			},
		}, null, 2 ) + '\n', { mode: 0o600 } );
		servers[ name ] = {
			command: 'node',
			args: [
				playwright,
				'--config', configFile,
				'--headless',
				'--browser', 'chrome',
				'--executable-path', CHROME,
				'--sandbox',
				'--isolated',
				'--secrets', secrets,
				'--output-dir', join( output, name ),
			],
		};
	}
}
servers[ 'chrome-devtools' ] = {
	command: 'node',
	args: [
		devtools,
		'--headless',
		'--isolated',
		'--executablePath', CHROME,
		'--no-usage-statistics',
		'--no-performance-crux',
	],
};

const file = join( dir, 'mcp.json' );
writeFileSync( file, JSON.stringify( { mcpServers: servers }, null, 2 ) + '\n' );
console.log( `MCP servers: ${ Object.keys( servers ).join( ', ' ) }` );
console.log( `Config: ${ file }` );
