// Failure annotations for the agent. The agent can't
// download job logs (their host is outside its allowlist), but it can read a
// check run's annotations through api.github.com. So when a job fails, this
// writes each failed step's last relevant lines as an error annotation:
// PHPUnit failures, Playwright errors, node:test failures, or the step's last
// lines, and the PHP fatals from the job's debug.log files. Credentials are
// redacted first: the stack's own (guard.mjs) and anything that looks like a
// cookie, an auth header, a token or a password.
//
// GitHub gives no step its own output, so each step the annotations cover
// writes it to <logs dir>/<step id>.log as it runs (wp-stack.yml).
//
// Env: STEPS (toJSON(steps) of the job), LOGS_DIR (default
// $RUNNER_TEMP/failure-logs), DEBUG_DIR (searched for debug.log files),
// STACK_DIR (default $WP_STACK_DIR, for its credentials).

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { credentials } from '../wp-stack/guard.mjs';

export const MAX_LINES = 50;
const MAX_LINE = 500;
// GitHub shows at most 10 error annotations per step.
const MAX_ANNOTATIONS = 8;
const TAIL_BYTES = 2 * 1024 * 1024;

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const BOX_ONLY = /^\s*[─━═-]{8,}\s*$/;

/** Lines without colour codes, trailing space or runaway length. */
function clean( text ) {
	return text
		.replace( ANSI, '' )
		.split( /\r?\n/ )
		.map( ( l ) => l.replace( /\s+$/, '' ) )
		.map( ( l ) => ( l.length > MAX_LINE ? `${ l.slice( 0, MAX_LINE - 1 ) }…` : l ) );
}

/** Drops leading, trailing and repeated blank lines. */
function tidy( lines ) {
	const out = [];
	for ( const l of lines ) {
		if ( l === '' && ( out.length === 0 || out.at( -1 ) === '' ) ) {
			continue;
		}
		out.push( l );
	}
	while ( out.at( -1 ) === '' ) {
		out.pop();
	}
	return out;
}

// PHPUnit (9 and later): "There was 1 failure:" ... "FAILURES!" "Tests: …".
function phpunit( lines ) {
	const body = [];
	const summary = [];
	let on = false;
	for ( let i = 0; i < lines.length; i++ ) {
		const l = lines[ i ];
		if ( /^There (?:was|were) \d+ (?:errors?|failures?|warnings?):$/.test( l ) ) {
			on = true;
		}
		if ( /^(?:FAILURES|ERRORS|WARNINGS)!$/.test( l ) ) {
			on = false;
			summary.push( l );
			if ( /^Tests: \d+/.test( lines[ i + 1 ] ?? '' ) ) {
				summary.push( lines[ i + 1 ] );
			}
			continue;
		}
		if ( on ) {
			body.push( l );
		}
	}
	return { body, summary };
}

// Playwright's list, line and dot reporters: "  1) [chromium] › a.spec.ts:18:5 › …"
// blocks, then "  1 failed" and the failed tests' names.
const PW_BLOCK = /^ {2}\d+\) .*:\d+:\d+ › /;
const PW_SUMMARY = /^ {2}\d+ (?:failed|flaky|passed|skipped|did not run|interrupted)\b/;
function playwright( lines ) {
	const body = [];
	const summary = [];
	let on = false;
	let inSummary = false;
	for ( const l of lines ) {
		if ( PW_BLOCK.test( l ) ) {
			on = true;
			inSummary = false;
		} else if ( PW_SUMMARY.test( l ) ) {
			on = false;
			inSummary = true;
		}
		if ( inSummary ) {
			if ( PW_SUMMARY.test( l ) || /^ {4}\S/.test( l ) ) {
				summary.push( l.replace( / ─+$/, '' ) );
			} else {
				inSummary = false;
			}
		} else if ( on && ! BOX_ONLY.test( l ) ) {
			body.push( l.replace( / ─+$/, '' ) );
		}
	}
	return { body, summary };
}

// node:test: TAP's "not ok" with its YAML block, or the spec reporter's
// "✖ failing tests:" section; and TAP's counts.
const TAP_NOISE = /^\s*(?:duration_ms|type|failureType):/;
function nodeTest( lines ) {
	const body = [];
	const summary = [];
	const spec = lines.findIndex( ( l ) => /^✖ failing tests:$/.test( l ) );
	if ( spec >= 0 ) {
		body.push( ...lines.slice( spec ) );
	}
	for ( let i = 0; spec < 0 && i < lines.length; i++ ) {
		const m = /^(\s*)not ok \d+ - /.exec( lines[ i ] );
		if ( ! m ) {
			continue;
		}
		body.push( lines[ i ] );
		for ( i++; i < lines.length && lines[ i ] !== `${ m[ 1 ] }  ...`; i++ ) {
			if ( lines[ i ] !== `${ m[ 1 ] }  ---` && ! TAP_NOISE.test( lines[ i ] ) ) {
				body.push( lines[ i ] );
			}
		}
	}
	summary.push( ...lines.filter( ( l ) => /^# (?:tests|pass|fail) \d+$/.test( l ) ) );
	return { body, summary };
}

const FATAL = /PHP (?:Fatal error|Parse error|Recoverable fatal error|Compile error|Core error):|^(?:Fatal error|Parse error): /;

/**
 * The PHP fatals in a debug.log (or any output), each once with its stack
 * trace, a repeat counted; the latest kept if there are too many.
 */
export function extractFatals( text, max = MAX_LINES ) {
	const lines = clean( text );
	const entries = new Map();
	for ( let i = 0; i < lines.length; i++ ) {
		if ( ! FATAL.test( lines[ i ] ) ) {
			continue;
		}
		const entry = [ lines[ i ] ];
		// A fatal's stack trace follows on lines without a [timestamp].
		while ( i + 1 < lines.length && lines[ i + 1 ] !== '' && ! lines[ i + 1 ].startsWith( '[' ) && ! FATAL.test( lines[ i + 1 ] ) ) {
			entry.push( lines[ ++i ] );
		}
		const key = entry.join( '\n' ).replace( /^\[[^\]]*\] /, '' );
		const seen = entries.get( key );
		entries.set( key, { lines: seen?.lines ?? entry, count: ( seen?.count ?? 0 ) + 1 } );
	}
	const out = [];
	for ( const { lines: entry, count } of entries.values() ) {
		out.push( count > 1 ? `${ entry[ 0 ] } (${ count } times)` : entry[ 0 ], ...entry.slice( 1 ) );
	}
	return out.length > max ? [ `… ${ out.length - max + 1 } earlier lines`, ...out.slice( -( max - 1 ) ) ] : out;
}

/**
 * The relevant lines of a step's output: test failures with their summaries,
 * PHP fatals, or else its last lines. At most MAX_LINES; summaries are kept.
 */
export function extract( text, max = MAX_LINES ) {
	const lines = clean( text );
	const parts = [ phpunit( lines ), playwright( lines ), nodeTest( lines ) ];
	const fatals = extractFatals( text );
	let body = tidy( [ ...parts.flatMap( ( p ) => [ ...p.body, '' ] ), ...fatals ] );
	const summary = parts.flatMap( ( p ) => p.summary );
	if ( ! body.length && ! summary.length ) {
		return tidy( lines ).slice( -max );
	}
	if ( body.length + summary.length > max ) {
		const keep = Math.max( 0, max - summary.length - 1 );
		body = [ ...body.slice( 0, keep ), `… ${ body.length - keep } more lines` ];
	}
	return [ ...body, ...summary ];
}

// key=value and "key": "value" pairs whose value is a secret.
const SECRET_KEYS = 'password|passwd|pass|pwd|user_pass|application_password|app_password|secret|client_secret|token|access_token|refresh_token|api_key|apikey|_wpnonce|nonce';
const SECRET_PAIR = new RegExp( `((?:^|[\\s?&;,{("'])["']?(?:${ SECRET_KEYS })["']?\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s&;,"'})]+)`, 'gi' );
const quoted = ( v ) => ( /^["']/.test( v ) ? `${ v[ 0 ] }[redacted]${ v[ 0 ] }` : '[redacted]' );

/**
 * Text with credentials replaced by [redacted]: the given values (the stack's
 * accounts, plain and URL-encoded), cookie values, Authorization headers,
 * GitHub and Anthropic tokens, password-like pairs and URL credentials.
 */
export function redact( text, values = [] ) {
	let out = text;
	const exact = [ ...new Set( values.filter( ( v ) => typeof v === 'string' && v.length >= 4 ).flatMap( ( v ) => [ v, encodeURIComponent( v ) ] ) ) ];
	for ( const v of exact.sort( ( a, b ) => b.length - a.length ) ) {
		out = out.split( v ).join( '[redacted]' );
	}
	return out
		.replace( /(\b(?:set-)?cookie\s*[:=]\s*)(.*)$/gim, ( _, head, pairs ) => head + pairs.replace( /([^=;,\s]+)=([^;,\s]*)/g, '$1=[redacted]' ) )
		.replace( /\b(wordpress_(?:logged_in_|sec_)?[0-9a-f]{32}|wordpress_test_cookie|wp-settings-(?:time-)?\d+)=(?!\[redacted\])[^;\s&,"']+/g, '$1=[redacted]' )
		.replace( /(\bauthorization["']?\s*[:=]\s*["']?)(?:(basic|bearer|token|digest)\s+)?[^\s"',;]+/gi, ( _, head, scheme ) => `${ head }${ scheme ? `${ scheme } ` : '' }[redacted]` )
		.replace( /\b(Bearer|Basic)\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]{8,}/g, '$1 [redacted]' )
		.replace( /\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]' )
		.replace( /\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]' )
		.replace( /\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[redacted]' )
		.replace( SECRET_PAIR, ( _, head, value ) => head + quoted( value ) )
		.replace( /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[redacted]@' );
}

const data = ( s ) => s.replace( /%/g, '%25' ).replace( /\r/g, '%0D' ).replace( /\n/g, '%0A' );
const property = ( s ) => data( s ).replace( /:/g, '%3A' ).replace( /,/g, '%2C' );

/** The `::error` workflow command for one annotation, on one line. */
export function command( title, lines ) {
	return `::error title=${ property( title ) }::${ data( lines.join( '\n' ) ) }`;
}

/** The end of a file: a debug.log can be large, and only its end matters. */
function readTail( file ) {
	const size = statSync( file ).size;
	if ( size <= TAIL_BYTES ) {
		return readFileSync( file, 'utf8' );
	}
	const fd = openSync( file, 'r' );
	try {
		const buf = Buffer.alloc( TAIL_BYTES );
		readSync( fd, buf, 0, TAIL_BYTES, size - TAIL_BYTES );
		return buf.toString( 'utf8' ).replace( /^[^\n]*\n/, '' );
	} finally {
		closeSync( fd );
	}
}

/**
 * The annotations for a failed job: one per failed step (from steps with an
 * id), one per debug.log with PHP fatals; every message redacted.
 */
export function annotations( { steps, logsDir, debugFiles = [], debugRoot = '', secrets = [] } ) {
	const notes = [];
	for ( const [ id, step ] of Object.entries( steps ?? {} ) ) {
		if ( step?.outcome !== 'failure' ) {
			continue;
		}
		const file = join( logsDir, `${ id }.log` );
		const lines = existsSync( file ) && statSync( file ).size > 0
			? extract( readTail( file ) )
			: [ "No output was captured for this step: it is only in the job's log, which the agent can't download." ];
		notes.push( { title: `${ id } failed`, message: redact( lines.join( '\n' ), secrets ) } );
	}
	for ( const file of debugFiles ) {
		const lines = extractFatals( readTail( file ) );
		if ( lines.length ) {
			notes.push( { title: `PHP fatal errors in ${ debugRoot ? relative( debugRoot, file ) : basename( file ) }`, message: redact( lines.join( '\n' ), secrets ) } );
		}
	}
	return notes.slice( 0, MAX_ANNOTATIONS );
}

/**
 * The WordPress debug logs under `dir`: debug-<site>.log as the stack's
 * logs.mjs collects them, or a plain debug.log.
 */
export function debugFilesIn( dir ) {
	if ( ! dir || ! existsSync( dir ) ) {
		return [];
	}
	return readdirSync( dir, { recursive: true } )
		.map( String )
		.filter( ( n ) => /^debug(?:-[\w-]+)?\.log$/.test( basename( n ) ) )
		.map( ( n ) => join( dir, n ) )
		.filter( ( f ) => statSync( f ).isFile() )
		.sort();
}

function main() {
	const { STEPS = '{}', LOGS_DIR = '', DEBUG_DIR = '', STACK_DIR = '', WP_STACK_DIR = '', RUNNER_TEMP = '' } = process.env;
	const debugFiles = debugFilesIn( DEBUG_DIR );
	const stackDir = STACK_DIR || WP_STACK_DIR;
	const notes = annotations( {
		steps: JSON.parse( STEPS ),
		logsDir: LOGS_DIR || join( RUNNER_TEMP, 'failure-logs' ),
		debugFiles,
		debugRoot: DEBUG_DIR,
		secrets: stackDir ? credentials( stackDir ) : [],
	} );
	// Only escaped workflow commands go to stdout: no log line is printed raw.
	for ( const n of notes ) {
		console.log( command( n.title, n.message.split( '\n' ) ) );
	}
	console.log( notes.length ? `Wrote ${ notes.length } failure annotation(s).` : 'No failure output to annotate.' );
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	main();
}
