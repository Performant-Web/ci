// Builds the wp-stack test matrix: the version entries (PHP and WordPress
// versions) crossed with the stack variants in variants.json. The version
// entries are the caller's (the `versions` input) or, by default, the ones in
// versions.json: oldest supported, most common and newest. See the README.
//
// As a script: reads MODE, EVENT, COMPANIONS and VERSIONS from the environment
// and writes `matrix=<json>` to $GITHUB_OUTPUT.

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname( fileURLToPath( import.meta.url ) );

const DB = /^(mariadb(-\d+\.\d+)?|mysql-8\.[04])$/;
const OBJECT_CACHES = [ 'none', 'redis' ];
const SIZES = { pr: 'small', push: 'small', nightly: 'large' };
// php.ini memory_limit: 256M by default (most hosts), less for a low-memory
// host variant.
const MEMORY = /^[1-9]\d*[MG]$/;
const DEFAULT_MEMORY = '256M';

/**
 * The run mode: the one given, else nightly for scheduled and manual runs.
 *
 * @param {string} mode  "pr", "push", "nightly" or "".
 * @param {string} event github.event_name.
 */
export function modeFor( mode, event ) {
	if ( mode ) {
		if ( ! ( mode in SIZES ) ) {
			throw new Error( `Unknown mode "${ mode }": use "pr", "push" or "nightly".` );
		}
		return mode;
	}
	return [ 'schedule', 'workflow_dispatch' ].includes( event ) ? 'nightly' : 'pr';
}

/**
 * @param {object}   args
 * @param {object[]} args.versions   Version entries: { name, phpVersion, core }.
 * @param {object}   args.variants   variants.json: { pr: [...], push: [...], nightly: [...] }.
 * @param {string}   args.mode       "pr", "push" or "nightly".
 * @param {object}   [args.companions] Plugin zips per version entry name, or "*".
 * @return {{include: object[]}} A GitHub Actions matrix.
 */
export function buildMatrix( { versions, variants, mode, companions = {} } ) {
	const byName = new Map( versions.map( ( v ) => [ v.name, v ] ) );
	for ( const key of Object.keys( companions ) ) {
		if ( key !== '*' && ! byName.has( key ) ) {
			throw new Error( `companions key "${ key }" is not a version entry (${ [ ...byName.keys() ].join( ', ' ) }) or "*".` );
		}
	}

	const include = [];
	for ( const variant of variants[ mode ] ?? [] ) {
		const db = variant.db ?? 'mariadb';
		const objectCache = variant.object_cache ?? 'none';
		const memory = variant.memory ?? DEFAULT_MEMORY;
		if ( ! MEMORY.test( memory ) ) {
			throw new Error( `memory "${ memory }" is not a php.ini memory_limit like 256M.` );
		}
		if ( ! DB.test( db ) ) {
			throw new Error( `db "${ db }" is not supported: use mariadb, mariadb-<version>, mysql-8.0 or mysql-8.4.` );
		}
		if ( ! OBJECT_CACHES.includes( objectCache ) ) {
			throw new Error( `object_cache "${ objectCache }" is not supported yet: use ${ OBJECT_CACHES.join( ' or ' ) }.` );
		}
		const names = variant.versions === '*' ? [ ...byName.keys() ] : variant.versions;
		for ( const name of names ) {
			const version = byName.get( name );
			if ( ! version ) {
				throw new Error( `version entry "${ name }" is not in the version entries (${ [ ...byName.keys() ].join( ', ' ) }).` );
			}
			const differs = [
				db !== 'mariadb' && db,
				objectCache !== 'none' && objectCache,
				memory !== DEFAULT_MEMORY && `${ memory } memory`,
			].filter( Boolean );
			include.push( {
				name: [ name, ...differs ].join( ', ' ),
				slug: [ name, ...differs ].join( '-' ).toLowerCase().replace( /\s+/g, '-' ),
				version: name,
				php: version.phpVersion,
				core: version.core ?? '',
				db,
				object_cache: objectCache,
				memory,
				plugins: companions[ name ] ?? companions[ '*' ] ?? [],
				size: SIZES[ mode ],
			} );
		}
	}
	return { include };
}

// What builds or varies the stacks: a change here runs the wp-stack
// self-test's full nightly matrix on the PR, not only the PR matrix.
const STACK_FILES = [
	/^\.github\/actions\/wp-matrix\/(versions\.json|variants\.json|matrix\.mjs)$/,
	/^\.github\/actions\/wp-stack\/(action\.yml|override\.mjs|images\/)/,
	/^\.github\/workflows\/wp-stack\.yml$/,
];

/**
 * The wp-stack self-test's mode: "pr" for a PR that leaves the stack's build
 * and variants alone, else "nightly". Scheduled and manual runs, and a PR
 * whose file list couldn't be read, run everything.
 *
 * @param {string}   event github.event_name.
 * @param {string[]} files The PR's changed files.
 */
export function selftestMode( event, files ) {
	if ( event !== 'pull_request' || ! files.length ) {
		return 'nightly';
	}
	return files.some( ( f ) => STACK_FILES.some( ( re ) => re.test( f ) ) ) ? 'nightly' : 'pr';
}

/**
 * Version entries from the `versions` input: a JSON array of entries, or an
 * object with a "matrix" array (the shape of versions.json). Empty: the
 * defaults in versions.json.
 *
 * @param {string} json The input, or "".
 * @return {object[]} Version entries.
 */
export function parseVersions( json ) {
	const value = json && json.trim() ? JSON.parse( json ) : JSON.parse( readFileSync( join( here, 'versions.json' ), 'utf8' ) );
	const entries = Array.isArray( value ) ? value : value?.matrix;
	if ( ! Array.isArray( entries ) || ! entries.length ) {
		throw new Error( 'versions must be a non-empty JSON array of { name, phpVersion, core } entries, or an object with a "matrix" array.' );
	}
	for ( const e of entries ) {
		if ( typeof e?.name !== 'string' || ! e.name || typeof e.phpVersion !== 'string' ) {
			throw new Error( `Each version entry needs a "name" and a "phpVersion" string: ${ JSON.stringify( e ) }` );
		}
		if ( e.core != null && typeof e.core !== 'string' ) {
			throw new Error( `"core" must be a string or null (latest stable): ${ JSON.stringify( e ) }` );
		}
	}
	if ( ! entries.some( ( e ) => e.name === 'most-common' ) ) {
		throw new Error( 'The version entries need one named "most-common": pushes and draft pull requests run only that one.' );
	}
	return entries;
}

/** Builds the matrix from the given (or default) version entries and variants.json. */
export function loadMatrix( { mode, companions = {}, versions = '' } ) {
	return buildMatrix( {
		versions: parseVersions( versions ),
		variants: JSON.parse( readFileSync( join( here, 'variants.json' ), 'utf8' ) ),
		mode,
		companions,
	} );
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	const mode = modeFor( process.env.MODE ?? '', process.env.EVENT ?? '' );
	const matrix = loadMatrix( { mode, companions: JSON.parse( process.env.COMPANIONS || '{}' ), versions: process.env.VERSIONS ?? '' } );
	console.log( `Mode: ${ mode }` );
	for ( const e of matrix.include ) {
		console.log( `  ${ e.name }: PHP ${ e.php }, WordPress ${ e.core || 'latest' }, ${ e.db }, object cache ${ e.object_cache }, memory_limit ${ e.memory }, ${ e.plugins.length } companion(s), ${ e.size } fixture` );
	}
	appendFileSync( process.env.GITHUB_OUTPUT, `matrix=${ JSON.stringify( matrix ) }\n` );
}
