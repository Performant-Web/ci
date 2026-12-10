// Full log visibility.
//
//   node logs.mjs start           Streams every log source into $WP_STACK_DIR/logs
//                                 in the background, for the rest of the job, so
//                                 the agent can read them while it works.
//   node logs.mjs collect <dest>  Copies the logs for upload, with cookies,
//                                 Authorization headers and every credential in
//                                 accounts/secrets.env redacted.
//
// Sources, per site (development, tests): debug.log, the web server's access
// and error logs (PHP errors outside WordPress land there too) and the
// database slow query log (queries over 0.2 s); a Redis MONITOR sample when the
// stack has Redis; and a HAR per Playwright MCP server (written by the server,
// see mcp.mjs). logs/README.md describes them for whoever reads the folder.

import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.WP_STACK_DIR;
const logs = join( dir, 'logs' );
const SLOW_QUERY_SECONDS = 0.2;
const SLOW_LOG = '/tmp/wp-stack-slow.log';
// About 25 MB: MONITOR lines carry whole serialized values.
const REDIS_SAMPLE_LINES = 20000;
const SITES = {
	development: { web: 'wordpress', db: 'mysql' },
	tests: { web: 'tests-wordpress', db: 'tests-mysql' },
};

function container( service ) {
	const id = execFileSync( 'docker', [ 'ps', '-q', '--filter', `label=com.docker.compose.service=${ service }` ], { encoding: 'utf8' } ).trim().split( '\n' )[ 0 ];
	if ( ! id ) {
		throw new Error( `No running container for the wp-env service "${ service }".` );
	}
	return id;
}

// Runs in the background for the rest of the job; the runner stops it at the end.
function stream( args, stdoutFile, stderrFile = stdoutFile ) {
	const out = openSync( join( logs, stdoutFile ), 'a' );
	const err = stderrFile === stdoutFile ? out : openSync( join( logs, stderrFile ), 'a' );
	spawn( 'docker', args, { detached: true, stdio: [ 'ignore', out, err ] } ).unref();
}

function start() {
	mkdirSync( join( logs, 'har' ), { recursive: true } );
	for ( const [ site, { web, db } ] of Object.entries( SITES ) ) {
		const webId = container( web );
		const dbId = container( db );

		// tail -F waits for debug.log to appear (WP_DEBUG_LOG in .wp-env.json).
		stream( [ 'exec', webId, 'tail', '-n', '+1', '-F', '/var/www/html/wp-content/debug.log' ], `debug-${ site }.log`, `debug-${ site }.tail-errors.log` );

		// The web server writes its access log to stdout and its error log
		// (with PHP's own errors) to stderr.
		stream( [ 'logs', '--follow', webId ], `web-access-${ site }.log`, `web-error-${ site }.log` );

		// Same statements on MariaDB and MySQL; the server keeps them until it
		// restarts, so PHPUnit reinstalling the tests site doesn't undo them.
		execFileSync( 'docker', [
			'exec', '-e', 'MYSQL_PWD=password', dbId, 'sh', '-c',
			`"$(command -v mariadb || command -v mysql)" -uroot -e "SET GLOBAL slow_query_log_file = '${ SLOW_LOG }'; SET GLOBAL long_query_time = ${ SLOW_QUERY_SECONDS }; SET GLOBAL log_output = 'FILE'; SET GLOBAL slow_query_log = 1;"`,
		], { stdio: 'inherit' } );
		stream( [ 'exec', dbId, 'tail', '-n', '+1', '-F', SLOW_LOG ], `db-slow-${ site }.log`, `db-slow-${ site }.tail-errors.log` );
	}

	const redis = execFileSync( 'docker', [ 'ps', '-q', '--filter', 'name=^wp-stack-redis$' ], { encoding: 'utf8' } ).trim();
	if ( redis ) {
		stream( [ 'exec', redis, 'sh', '-c', `redis-cli monitor | head -n ${ REDIS_SAMPLE_LINES }` ], 'redis-monitor.log' );
	}

	writeFileSync( join( logs, 'README.md' ), `# Logs

Live for the whole job, and uploaded with the job's artifacts (credentials redacted).

| File | What |
| --- | --- |
| \`debug-<site>.log\` | WordPress \`debug.log\` (needs \`WP_DEBUG\` and \`WP_DEBUG_LOG\` in \`.wp-env.json\`) |
| \`web-access-<site>.log\` | Apache access log: every request, with status |
| \`web-error-<site>.log\` | Apache error log, including PHP errors WordPress doesn't catch |
| \`db-slow-<site>.log\` | Database slow query log: queries over ${ SLOW_QUERY_SECONDS } s |
| \`redis-monitor.log\` | Redis \`MONITOR\`: every cache command, first ${ REDIS_SAMPLE_LINES.toLocaleString( 'en' ) } lines (Redis stacks only) |
| \`har/<server>.har\` | Browser network per Playwright MCP server, written when its browser closes (response bodies omitted) |

Sites: \`development\` (http://localhost:8888, the agent's site) and \`tests\` (http://localhost:8889, the test suites' site).
` );
	console.log( `Logs: ${ logs }` );
}

function secrets() {
	const file = join( dir, 'accounts', 'secrets.env' );
	if ( ! existsSync( file ) ) {
		return [];
	}
	return readFileSync( file, 'utf8' ).split( '\n' ).map( ( l ) => l.slice( l.indexOf( '=' ) + 1 ) ).filter( ( v ) => v.length >= 8 );
}

const SENSITIVE_HEADER = /^(cookie|set-cookie|authorization)$/i;

function redactHar( har ) {
	for ( const e of har.log?.entries ?? [] ) {
		for ( const part of [ e.request, e.response ] ) {
			for ( const h of part?.headers ?? [] ) {
				if ( SENSITIVE_HEADER.test( h.name ) ) {
					h.value = '[redacted]';
				}
			}
			for ( const c of part?.cookies ?? [] ) {
				c.value = '[redacted]';
			}
		}
	}
	return har;
}

function collect( dest ) {
	if ( ! existsSync( logs ) ) {
		console.log( 'No logs to collect.' );
		return;
	}
	cpSync( logs, dest, { recursive: true } );
	const values = secrets();
	let redacted = 0;
	for ( const name of readdirSync( dest, { recursive: true } ) ) {
		const file = join( dest, name );
		if ( ! statSync( file ).isFile() ) {
			continue;
		}
		// A tail's own error file is empty unless the tail itself failed.
		if ( name.endsWith( '.tail-errors.log' ) && statSync( file ).size === 0 ) {
			rmSync( file );
			continue;
		}
		let text = readFileSync( file, 'utf8' );
		if ( file.endsWith( '.har' ) ) {
			try {
				text = JSON.stringify( redactHar( JSON.parse( text ) ), null, 2 );
			} catch {
				// A HAR still being written isn't valid JSON yet; the value pass below still runs.
			}
		}
		for ( const value of values ) {
			if ( text.includes( value ) ) {
				text = text.split( value ).join( '[redacted]' );
				redacted++;
			}
		}
		writeFileSync( file, text );
	}
	if ( redacted ) {
		console.log( `::warning::Redacted ${ redacted } credential value(s) from the collected logs.` );
	}
	console.log( `Collected logs into ${ dest }` );
}

const [ command, arg ] = process.argv.slice( 2 );
if ( command === 'start' ) {
	start();
} else if ( command === 'collect' && arg ) {
	collect( arg );
} else {
	console.error( 'Usage: node logs.mjs start | collect <dest>' );
	process.exit( 2 );
}
