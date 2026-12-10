// Writes .wp-env.override.json in the current directory for one stack entry,
// on top of the repo's own .wp-env.json. Reads PHP, CORE, DB, OBJECT_CACHE and
// PLUGINS (JSON array of zips or paths) from the environment. Prints the MySQL
// image swap, if any, the pinned Redis image and the validated MEMORY
// (php.ini memory_limit, default 256M) to $GITHUB_OUTPUT.
//
// MySQL: wp-env 12 runs only MariaDB, as the image `mariadb:<mariadbVersion>`,
// and uses a locally cached image when the pull fails. So for mysql-8.x the
// action tags the official `mysql:8.x` image as `mariadb:8.x.0`, a version
// MariaDB never released, and sets mariadbVersion to it. The stack report
// reads the server version back, so a wrong database can't pass unnoticed.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Pinned images from images/Dockerfile, by stage name: `mysql-8.0`, `mysql-8.4`, `redis`. */
export const IMAGES = Object.fromEntries(
	[ ...readFileSync( new URL( './images/Dockerfile', import.meta.url ), 'utf8' ).matchAll( /^FROM\s+(\S+)\s+AS\s+(\S+)\s*$/gm ) ]
		.map( ( [ , image, name ] ) => [ name, image ] )
);

/** A php.ini memory_limit for a host: a whole number of M or G. */
export function memoryLimit( value ) {
	if ( ! /^[1-9]\d*[MG]$/.test( value ?? '' ) ) {
		throw new Error( `memory "${ value }" is not a host memory_limit: use e.g. 256M or 1G.` );
	}
	return value;
}

export const REDIS_CACHE_PLUGIN = 'https://downloads.wordpress.org/plugin/redis-cache.3.0.2.zip';

/** Plugin folder name from a wordpress.org zip URL or a path. */
export function pluginSlug( plugin ) {
	const zip = /\/plugin\/([a-z0-9-]+?)(?:\.\d[\d.]*)?\.zip$/.exec( plugin );
	return zip ? zip[ 1 ] : plugin.replace( /\/+$/, '' ).split( '/' ).pop().replace( /\.zip$/, '' );
}

export function overrideFor( base, { php, core, db, objectCache, plugins } ) {
	const override = { phpVersion: php };
	if ( core ) {
		override.core = core;
	}

	const extra = [ ...plugins ];
	const config = { ...( base.config ?? {} ) };
	if ( objectCache === 'redis' ) {
		extra.push( REDIS_CACHE_PLUGIN );
		// One Redis server, a database per site, as hosts give each site its
		// own: both sites use the `wp_` table prefix, so sharing one database
		// would mix their cached options.
		Object.assign( config, { WP_REDIS_HOST: 'redis', WP_REDIS_PORT: 6379, WP_REDIS_DATABASE: 0 } );
	}
	if ( extra.length ) {
		override.plugins = [ ...( base.plugins ?? [] ), ...extra ];
	}
	// Log everything, show nothing, as on a production server with logging on.
	// wp-env's own default turns WP_DEBUG off on the tests site, which would
	// hide notices from debug.log there (a debug-log check reads it).
	config.WP_DEBUG_LOG = config.WP_DEBUG_LOG ?? true;
	override.config = config;
	const tests = { WP_DEBUG: true, WP_DEBUG_LOG: true, WP_DEBUG_DISPLAY: false };
	if ( objectCache === 'redis' ) {
		tests.WP_REDIS_DATABASE = 1;
	}
	override.env = { tests: { config: tests } };

	let mysql = null;
	const mariadb = /^mariadb-(.+)$/.exec( db );
	const mysqlMatch = /^mysql-(8\.[04])$/.exec( db );
	if ( mariadb ) {
		override.mariadbVersion = mariadb[ 1 ];
	} else if ( mysqlMatch ) {
		override.mariadbVersion = `${ mysqlMatch[ 1 ] }.0`;
		mysql = { image: IMAGES[ db ], alias: `mariadb:${ override.mariadbVersion }` };
	} else if ( db !== 'mariadb' ) {
		throw new Error( `Unsupported db "${ db }".` );
	}
	return { override, mysql, slugs: extra.map( pluginSlug ) };
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	if ( ! existsSync( '.wp-env.json' ) ) {
		throw new Error( `No .wp-env.json in ${ process.cwd() }.` );
	}
	const base = JSON.parse( readFileSync( '.wp-env.json', 'utf8' ) );
	const { override, mysql, slugs } = overrideFor( base, {
		php: process.env.PHP,
		core: process.env.CORE ?? '',
		db: process.env.DB || 'mariadb',
		objectCache: process.env.OBJECT_CACHE || 'none',
		plugins: JSON.parse( process.env.PLUGINS || '[]' ),
	} );
	const memory = memoryLimit( process.env.MEMORY || '256M' );
	writeFileSync( '.wp-env.override.json', JSON.stringify( override, null, '\t' ) + '\n' );
	console.log( JSON.stringify( override, null, 2 ) );
	appendFileSync(
		process.env.GITHUB_OUTPUT,
		`mysql-image=${ mysql?.image ?? '' }\nmysql-alias=${ mysql?.alias ?? '' }\nplugin-slugs=${ slugs.join( ' ' ) }\n` +
			`redis-image=${ IMAGES.redis }\nmemory=${ memory }\n`
	);
}
