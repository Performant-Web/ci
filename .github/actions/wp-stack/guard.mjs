// Credentials stay on the runner. Before the upload, removes every
// artifact file that contains a credential from $WP_STACK_DIR/accounts:
// passwords and application passwords from accounts.json, and every value in
// secrets.env (session cookies and the rest). Prints which files went, and
// for each match its type and where it was (the transcript line and tool
// call), never the value; exits 1 if any file went.
//
//   node guard.mjs <artifacts folder>

import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Every credential the stack created, with what it is: { value, kind }. */
export function labelled( stackDir ) {
	const dir = join( stackDir, 'accounts' );
	const found = new Map();
	const add = ( value, kind ) => {
		if ( typeof value === 'string' && value.length > 0 && ! found.has( value ) ) {
			found.set( value, kind );
		}
	};
	const json = join( dir, 'accounts.json' );
	if ( existsSync( json ) ) {
		for ( const [ site, { users = {} } ] of Object.entries( JSON.parse( readFileSync( json, 'utf8' ) ) ) ) {
			for ( const [ role, user ] of Object.entries( users ) ) {
				add( user.password, `password (${ site }, ${ role })` );
				add( user.application_password, `application password (${ site }, ${ role })` );
			}
		}
	}
	const env = join( dir, 'secrets.env' );
	if ( existsSync( env ) ) {
		for ( const line of readFileSync( env, 'utf8' ).split( '\n' ) ) {
			const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec( line );
			if ( m ) {
				add( m[ 2 ], `secrets.env ${ m[ 1 ] }` );
			}
		}
	}
	return [ ...found ].map( ( [ value, kind ] ) => ( { value, kind } ) );
}

/** Every credential the stack created, as strings; never an empty one. */
export function credentials( stackDir ) {
	return labelled( stackDir ).map( ( c ) => c.value );
}

const redact = ( text, creds ) => creds.reduce( ( t, c ) => t.split( c.value ).join( '[credential]' ), text );

// A tool call as `Name (key: value, ...)`, credentials replaced first, then cut.
function describe( use, creds ) {
	const args = Object.entries( use.input ?? {} ).map( ( [ k, v ] ) => `${ k }: ${ typeof v === 'string' ? v : JSON.stringify( v ) }` ).join( ', ' );
	const text = redact( args, creds ).replace( /\s+/g, ' ' );
	return `${ use.name } (${ text.length > 160 ? text.slice( 0, 160 ) + '…' : text })`;
}

// Where in a stream-json transcript line a credential sits.
function whereInTranscript( entry, value, uses, creds ) {
	const has = ( x ) => JSON.stringify( x ?? '' ).includes( value );
	const blocks = Array.isArray( entry?.message?.content ) ? entry.message.content : [];
	for ( const b of blocks ) {
		if ( ! has( b ) ) {
			continue;
		}
		if ( b.type === 'tool_use' ) {
			return `the input of ${ describe( b, creds ) }`;
		}
		if ( b.type === 'tool_result' ) {
			const use = uses.get( b.tool_use_id );
			return use ? `the result of ${ describe( use.block, creds ) }, called on line ${ use.line }` : 'a tool result';
		}
		if ( b.type === 'text' ) {
			return entry.type === 'assistant' ? "the agent's text" : 'a user message';
		}
		if ( b.type === 'thinking' ) {
			return "the agent's thinking";
		}
	}
	// Outside the content blocks, e.g. a user line's tool_use_result copy.
	const results = blocks.filter( ( b ) => b.type === 'tool_result' );
	if ( results.length === 1 && uses.has( results[ 0 ].tool_use_id ) ) {
		const use = uses.get( results[ 0 ].tool_use_id );
		return `the result of ${ describe( use.block, creds ) }, called on line ${ use.line }`;
	}
	return `a ${ entry?.type ?? 'unknown' }${ entry?.subtype ? ` (${ entry.subtype })` : '' } entry`;
}

/**
 * Each credential in `text`, by line: { line, kind, where }. For a .jsonl
 * transcript, `where` names the tool call (its input redacted); for other
 * files, the line. Never returns a credential.
 */
export function locate( text, file, creds ) {
	const lines = text.split( '\n' );
	const transcript = file.endsWith( '.jsonl' );
	const uses = new Map();
	const found = [];
	lines.forEach( ( raw, i ) => {
		let entry = null;
		if ( transcript ) {
			try {
				entry = JSON.parse( raw );
			} catch {}
			for ( const b of Array.isArray( entry?.message?.content ) ? entry.message.content : [] ) {
				if ( b.type === 'tool_use' ) {
					uses.set( b.id, { block: b, line: i + 1 } );
				}
			}
		}
		for ( const c of creds ) {
			if ( raw.includes( c.value ) ) {
				found.push( { line: i + 1, kind: c.kind, where: entry ? whereInTranscript( entry, c.value, uses, creds ) : `line ${ i + 1 }` } );
			}
		}
	} );
	return found;
}

/** Removes the files under artifactsDir that contain a credential; returns { file, matches } for each. */
export function guard( stackDir, artifactsDir ) {
	const creds = labelled( stackDir );
	if ( ! creds.length || ! existsSync( artifactsDir ) ) {
		return [];
	}
	const removed = [];
	for ( const name of readdirSync( artifactsDir, { recursive: true } ) ) {
		const file = join( artifactsDir, name );
		if ( ! statSync( file ).isFile() ) {
			continue;
		}
		const text = readFileSync( file, 'utf8' );
		if ( creds.some( ( c ) => text.includes( c.value ) ) ) {
			const matches = locate( text, file, creds );
			unlinkSync( file );
			removed.push( { file, matches } );
		}
	}
	return removed;
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	const removed = guard( process.env.WP_STACK_DIR ?? '', process.argv[ 2 ] ?? 'artifacts' );
	for ( const { file, matches } of removed ) {
		console.log( `::error::${ file } contains a credential; removed from the upload.` );
		for ( const m of matches ) {
			console.log( m.where === `line ${ m.line }` ? `  line ${ m.line }: ${ m.kind }` : `  line ${ m.line }: ${ m.kind } in ${ m.where }` );
		}
	}
	process.exit( removed.length ? 1 : 0 );
}
