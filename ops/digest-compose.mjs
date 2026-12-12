// digest.yml's post job: the digest comment from the script's facts and the
// model's answer (one json block: { summary, drafts }). If the model's answer
// cannot be read, the digest posts without it rather than not at all.
//
//   node ops/digest-compose.mjs <facts.json> <model.md>   (markdown on stdout)
import { readFileSync } from 'node:fs';

import { digestMarkdown } from './digest-gate.mjs';

export function parseModel( text ) {
	const blocks = [ ...String( text ).matchAll( /```json\s*\n([\s\S]*?)\n```/g ) ];
	if ( ! blocks.length ) {
		return { error: 'no json block' };
	}
	try {
		const m = JSON.parse( blocks[ blocks.length - 1 ][ 1 ] );
		return {
			summary: typeof m.summary === 'string' ? m.summary.split( '\n' ).slice( 0, 3 ).join( '\n' ) : '',
			drafts: Array.isArray( m.drafts ) ? m.drafts.filter( ( d ) => d && typeof d.link === 'string' && typeof d.reply === 'string' ) : [],
		};
	} catch ( e ) {
		return { error: `bad json: ${ e.message }` };
	}
}

if ( process.argv[ 1 ] && import.meta.url === new URL( `file://${ process.argv[ 1 ] }` ).href ) {
	const facts = JSON.parse( readFileSync( process.argv[ 2 ], 'utf8' ) );
	const model = parseModel( readFileSync( process.argv[ 3 ], 'utf8' ) );
	if ( model.error ) {
		facts.errors = [ ...( facts.errors || [] ), `the model's answer: ${ model.error }` ];
	}
	process.stdout.write( digestMarkdown( facts, model.error ? null : model ) + '\n' );
}
