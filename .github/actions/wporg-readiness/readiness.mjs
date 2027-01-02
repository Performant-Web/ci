// The WordPress.org readiness check: a deterministic
// scan of the exact release zip for what a plugin reviewer would bounce. No AI,
// no WordPress. Plugin Check (all categories) runs beside it in CI.
//
// As a script:
//   node readiness.mjs --zip plugin.zip [--config .wporg-readiness.json] [--distignore .distignore]
// prints each failure (as a GitHub error annotation in Actions) and exits 1 if any.
//
// The config (optional, in the plugin repo) holds what only the plugin knows:
//   { "bannedTags": ["other-plugin-name"], "allowedHosts": ["www.youtube.com"] }
// bannedTags: competitors' names, never used as readme tags.
// allowedHosts: hosts the code may name without an "External services" entry
// (allowed oEmbed providers, documentation links shown to the user).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export const RULES = {
	'header-complete': 'The main file has every required header: Plugin Name, Description, Version, Requires at least, Requires PHP, Author, License, Text Domain.',
	'main-file': 'The zip holds one folder named for the slug, with <slug>/<slug>.php as the main file.',
	'stable-tag': 'readme.txt "Stable tag" equals the header Version, and is never "trunk".',
	'text-domain': 'The Text Domain header equals the slug.',
	license: 'One GPL-compatible licence, the same in the header and readme.txt.',
	'tags-count': 'readme.txt has at most 5 tags.',
	'tags-banned': 'No readme tag names a competitor (bannedTags).',
	'external-services': 'Every outbound host in the code is listed in readme.txt "== External services ==", and every service host listed there is in the code (terms and privacy links aside).',
	'dev-files': 'No tests, dev configs, node_modules, .git*, demos or vendor tooling in the zip.',
	distignore: 'Nothing that .distignore excludes is in the zip.',
	'minified-source': 'Minified JS or CSS ships with its source, or readme.txt links to it.',
	abspath: 'Every PHP file that runs code checks ABSPATH (or WPINC, or WP_UNINSTALL_PLUGIN in uninstall.php) first.',
	heredoc: 'No heredoc or nowdoc.',
	'short-tags': 'No short open tags (<? or <?=).',
	'global-ini': 'No ini_set(), date_default_timezone_set() or error_reporting( $level ). Reading the level with error_reporting() is fine.',
	'bundled-libs': 'No bundled copies of libraries WordPress ships (jQuery, PHPMailer, SimplePie and others).',
	'remote-assets': 'No scripts, styles or images loaded from remote URLs.',
	'premium-code': 'No __premium_only code in the free zip.',
	'update-checker': 'No update checkers: WordPress.org delivers updates.',
	'powered-by': 'No "powered by" output.',
};

const REQUIRED_HEADERS = [ 'Plugin Name', 'Description', 'Version', 'Requires at least', 'Requires PHP', 'Author', 'License', 'Text Domain' ];

// Licences WordPress.org accepts, normalised: the key is what we compare.
const LICENSES = [
	[ 'gpl-2.0-or-later', /^(gpl-?2\.0-or-later|gplv2\+|gplv2 or later|gpl v2 or later|gnu general public license v2(\.0)? or later|gpl-2\.0\+)$/ ],
	[ 'gpl-2.0-only', /^(gpl-?2\.0(-only)?|gplv2|gpl v2)$/ ],
	[ 'gpl-3.0-or-later', /^(gpl-?3\.0-or-later|gplv3\+|gplv3 or later|gpl v3 or later|gpl-3\.0\+)$/ ],
	[ 'gpl-3.0-only', /^(gpl-?3\.0(-only)?|gplv3|gpl v3)$/ ],
	[ 'mit', /^(mit|expat)$/ ],
];

// Hosts that need no "External services" entry: WordPress.org itself, licence
// and standards URLs, and placeholders.
const QUIET_HOSTS = [ /(^|\.)wordpress\.org$/, /(^|\.)w\.org$/, /(^|\.)gnu\.org$/, /(^|\.)w3\.org$/, /(^|\.)schema\.org$/, /(^|\.)example\.(com|org|net)$/, /^localhost$/, /(^|\.)php\.net$/ ];

const DEV_FILES = [
	/(^|\/)(tests?|__tests__|e2e)\//,
	/(^|\/)node_modules\//,
	/(^|\/)\.git(\/|ignore$|attributes$|modules$)/,
	/(^|\/)\.github\//,
	/(^|\/)(demo|demos|examples?)\//,
	/(^|\/)\.(distignore|editorconfig|wp-env(\.override)?\.json|phpcs\.xml(\.dist)?|eslintrc(\.\w+)?|prettierrc(\.\w+)?|stylelintrc(\.\w+)?|nvmrc|travis\.yml)$/,
	/(^|\/)(phpunit|phpcs)\.xml(\.dist)?$/,
	/(^|\/)phpstan\.neon(\.dist)?$/,
	/(^|\/)playwright\.config\.\w+$/,
	/(^|\/)(package|package-lock)\.json$/,
	/(^|\/)(webpack|vite|rollup)\.config\.\w+$/,
	/^[^/]+\/vendor\/bin\//,
];

// Third-party code a plugin bundles: Composer's vendor/, Strauss's
// vendor-prefixed/ (how the factory's plugins bundle a library, CORE.md
// Packaging) and node_modules/. The first-party code rules (ABSPATH, heredoc,
// short tags, PHP settings, "powered by") don't apply to it; the zip audit,
// bundled-libs, remote-assets and outbound-host rules do.
const VENDORED = /(^|\/)(vendor|vendor-prefixed|node_modules)\//;

// CSS's url( with a remote address. Outside a stylesheet only the lower-case form
// counts: JavaScript's `new URL( 'https://…' )` parses an address and loads
// nothing, and an unchanged PDF.js has several (#69).
const CSS_URL = /url\(\s*['"]?https?:/;
const CSS_URL_ANY_CASE = new RegExp( CSS_URL, 'i' );

// Libraries WordPress ships: a plugin uses core's copy.
const CORE_LIBS = [
	/(^|\/)jquery([.-][\w.-]*)?\.js$/i,
	/(^|\/)jquery-ui([.-][\w.-]*)?\.js$/i,
	/(^|\/)(class\.)?phpmailer(\.class)?\.php$/i,
	/(^|\/)phpmailer\//i,
	/(^|\/)simplepie(\.inc|\.php|\/)/i,
	/(^|\/)(underscore|backbone|lodash|moment|react|react-dom|json2|thickbox|swfupload|masonry|imagesloaded|clipboard|hoverintent)([.-][\w.-]*)?\.js$/i,
	/(^|\/)tinymce\//i,
	/(^|\/)getid3\//i,
	/(^|\/)pclzip(\.lib)?\.php$/i,
	/(^|\/)class-pclzip\.php$/i,
];

const UPDATE_CHECKERS = /(plugin-update-checker|Puc_v\d|PucFactory|YahnisElsts\\PluginUpdateChecker|pre_set_site_transient_update_plugins|site_transient_update_plugins|['"]update_plugins_)/;

// ---- Parsing ----

/** WordPress-style headers from the first 8 KB of a PHP file. */
export function fileHeaders( php ) {
	const out = {};
	for ( const line of php.slice( 0, 8192 ).split( '\n' ) ) {
		const m = /^[\s*/#@]*([A-Z][\w ]+?):\s*(.+?)\s*(\*\/)?$/.exec( line );
		if ( m && ! ( m[ 1 ] in out ) ) {
			out[ m[ 1 ] ] = m[ 2 ];
		}
	}
	return out;
}

/** readme.txt: its header fields and its sections, by lower-case name. */
export function parseReadme( txt ) {
	const fields = {};
	const sections = {};
	let section = null;
	for ( const line of txt.split( '\n' ) ) {
		const h = /^==\s*(.+?)\s*==\s*$/.exec( line );
		if ( h && ! /^===/.test( line ) ) {
			section = h[ 1 ].toLowerCase();
			sections[ section ] = '';
			continue;
		}
		if ( section ) {
			sections[ section ] += `${ line }\n`;
			continue;
		}
		const f = /^([A-Za-z][\w ]+?):\s*(.*?)\s*$/.exec( line );
		if ( f ) {
			fields[ f[ 1 ].toLowerCase() ] = f[ 2 ];
		}
	}
	return { fields, sections };
}

const licenseKey = ( s ) => {
	const v = ( s ?? '' ).trim().toLowerCase();
	return LICENSES.find( ( [ , re ] ) => re.test( v ) )?.[ 0 ] ?? null;
};

/**
 * Splits PHP source into code with comments removed. Inline HTML (outside
 * <?php … ?>) is kept as output. With `blankStrings`, string contents are
 * blanked too, leaving the structure.
 */
export function phpCode( src, { blankStrings = false } = {} ) {
	let out = '';
	let i = 0;
	let inPhp = false;
	const n = src.length;
	while ( i < n ) {
		if ( ! inPhp ) {
			const open = src.indexOf( '<?', i );
			const end = open === -1 ? n : open;
			const html = src.slice( i, end );
			// For structure, inline HTML is one output statement.
			out += blankStrings ? ( /\S/.test( html ) ? ' __html__; ' : html ) : html;
			if ( open === -1 ) {
				break;
			}
			const tag = /^<\?(php|=)?/i.exec( src.slice( open ) )[ 0 ];
			out += blankStrings ? ( tag === '<?=' ? ' echo ' : ' ' ) : tag;
			i = open + tag.length;
			inPhp = true;
			continue;
		}
		const c = src[ i ];
		const two = src.slice( i, i + 2 );
		if ( two === '?>' ) {
			out += blankStrings ? ' ; ' : '?>';
			i += 2;
			inPhp = false;
		} else if ( two === '//' || ( c === '#' && src[ i + 1 ] !== '[' ) ) {
			while ( i < n && src[ i ] !== '\n' && src.slice( i, i + 2 ) !== '?>' ) {
				i++;
			}
		} else if ( two === '/*' ) {
			const end = src.indexOf( '*/', i + 2 );
			i = end === -1 ? n : end + 2;
			out += ' ';
		} else if ( c === '\'' || c === '"' ) {
			let j = i + 1;
			while ( j < n && src[ j ] !== c ) {
				j += src[ j ] === '\\' ? 2 : 1;
			}
			const body = src.slice( i + 1, j );
			out += c + ( blankStrings ? body.replace( /[^\n]/g, ' ' ) : body ) + c;
			i = j + 1;
		} else if ( src.slice( i, i + 3 ) === '<<<' ) {
			const m = /^<<<\s*(['"]?)(\w+)\1/.exec( src.slice( i ) );
			if ( ! m ) {
				out += c;
				i++;
				continue;
			}
			const close = new RegExp( `\\n\\s*${ m[ 2 ] }\\b` ).exec( src.slice( i ) );
			const end = close ? i + close.index + close[ 0 ].length : n;
			out += blankStrings ? `''${ src.slice( i, end ).replace( /[^\n]/g, ' ' ).slice( 2 ) }` : src.slice( i, end );
			i = end;
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

const DECLARATION = /^((namespace|use|declare|(abstract\s+|final\s+|readonly\s+)*class|interface|trait|enum|function)\b|#\[)/i;

/** True when a PHP file does more than declare: it runs code or prints output. */
export function runsCode( src ) {
	const s = phpCode( src, { blankStrings: true } );
	let depth = 0;
	let stmt = '';
	for ( let i = 0; i < s.length; i++ ) {
		const c = s[ i ];
		if ( c === '{' ) {
			if ( depth === 0 && ! DECLARATION.test( stmt.trim() ) ) {
				return true;
			}
			depth++;
		} else if ( c === '}' ) {
			depth--;
			if ( depth === 0 ) {
				stmt = '';
			}
		} else if ( depth === 0 ) {
			if ( c === ';' ) {
				const t = stmt.trim();
				if ( t && ! DECLARATION.test( t ) ) {
					return true;
				}
				stmt = '';
			} else {
				stmt += c;
			}
		}
	}
	return stmt.trim() !== '';
}

/** Hosts named by URLs in a text. */
export function hostsIn( text ) {
	return [ ...text.matchAll( /\bhttps?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?=[:/'"?#\s)]|$)/gi ) ].map( ( m ) => m[ 1 ].toLowerCase() );
}

const jsCode = ( src ) => src.replace( /\/\*[\s\S]*?\*\//g, ' ' ).replace( /(^|[^:'"\\])\/\/.*$/gm, '$1' );

// ---- The check ----

/**
 * @param {Map<string,string|null>} files Paths in the zip (folder/…) to text, or null for binary.
 * @param {object} [opts]
 * @param {string[]} [opts.bannedTags]
 * @param {string[]} [opts.allowedHosts]
 * @param {string[]} [opts.distignore] Lines of the repo's .distignore.
 * @return {{rule: string, file?: string, message: string}[]}
 */
export function check( files, { bannedTags = [], allowedHosts = [], distignore = [] } = {} ) {
	const fail = [];
	const add = ( rule, message, file ) => fail.push( { rule, message, ...( file ? { file } : {} ) } );
	const paths = [ ...files.keys() ];
	const tops = new Set( paths.map( ( p ) => p.split( '/' )[ 0 ] ) );
	if ( tops.size !== 1 || paths.some( ( p ) => ! p.includes( '/' ) ) ) {
		add( 'main-file', `the zip must hold exactly one folder; it has ${ [ ...tops ].join( ', ' ) }` );
		return fail;
	}
	const slug = [ ...tops ][ 0 ];
	const inside = ( p ) => p.slice( slug.length + 1 );
	const text = ( p ) => files.get( p ) ?? '';

	// Headers and readme.
	const mainPath = `${ slug }/${ slug }.php`;
	const main = files.get( mainPath );
	const headers = main ? fileHeaders( main ) : {};
	if ( ! main || ! headers[ 'Plugin Name' ] ) {
		add( 'main-file', `${ mainPath } is missing or has no Plugin Name header` );
	} else {
		const missing = REQUIRED_HEADERS.filter( ( h ) => ! headers[ h ] );
		if ( missing.length ) {
			add( 'header-complete', `missing header(s): ${ missing.join( ', ' ) }`, mainPath );
		}
		if ( headers[ 'Text Domain' ] && headers[ 'Text Domain' ] !== slug ) {
			add( 'text-domain', `Text Domain "${ headers[ 'Text Domain' ] }" is not the slug "${ slug }"`, mainPath );
		}
	}
	const readmePath = `${ slug }/readme.txt`;
	const readme = parseReadme( text( readmePath ) );
	if ( ! files.has( readmePath ) ) {
		add( 'stable-tag', 'readme.txt is missing' );
	} else {
		const stable = readme.fields[ 'stable tag' ];
		// Without a main file, main-file has already failed: compare nothing to it.
		if ( main && ( ! stable || stable.toLowerCase() === 'trunk' || stable !== headers.Version ) ) {
			add( 'stable-tag', `Stable tag "${ stable ?? '' }" must equal Version "${ headers.Version ?? '' }" and not be trunk`, readmePath );
		}
		const tags = ( readme.fields.tags ?? '' ).split( ',' ).map( ( t ) => t.trim().toLowerCase() ).filter( Boolean );
		if ( tags.length > 5 ) {
			add( 'tags-count', `${ tags.length } tags; at most 5`, readmePath );
		}
		const banned = tags.filter( ( t ) => bannedTags.map( ( b ) => b.toLowerCase() ).includes( t ) );
		if ( banned.length ) {
			add( 'tags-banned', `competitor tag(s): ${ banned.join( ', ' ) }`, readmePath );
		}
	}
	const hl = licenseKey( headers.License );
	const rl = licenseKey( readme.fields.license );
	if ( main && ( ! hl || ! rl || hl !== rl ) ) {
		add( 'license', `header "${ headers.License ?? '' }" and readme "${ readme.fields.license ?? '' }" must be the same GPL-compatible licence`, mainPath );
	}

	// Zip audit.
	for ( const p of paths ) {
		const rel = inside( p );
		if ( DEV_FILES.some( ( re ) => re.test( rel ) || re.test( p ) ) || /(^|\/)vendor(-prefixed)?\/[^/]+\/[^/]+\/(tests?|docs?|\.github)\//.test( rel ) ) {
			add( 'dev-files', 'development file in the release zip', p );
		}
	}
	const ignore = distignore.map( ( l ) => l.trim() ).filter( ( l ) => l && ! l.startsWith( '#' ) );
	for ( const p of paths ) {
		const rel = inside( p );
		const hit = ignore.find( ( pat ) => {
			const clean = pat.replace( /^\/+|\/+$/g, '' );
			return rel === clean || rel.startsWith( `${ clean }/` );
		} );
		if ( hit ) {
			add( 'distignore', `.distignore excludes "${ hit }"`, p );
		}
	}
	const readmeLinksSource = /\bsource\b[^\n]*https?:\/\//i.test( text( readmePath ) );
	for ( const p of paths.filter( ( x ) => /\.min\.(js|css)$/.test( x ) ) ) {
		if ( ! files.has( p.replace( /\.min\.(js|css)$/, '.$1' ) ) && ! readmeLinksSource ) {
			add( 'minified-source', 'minified file without its source in the zip or a source link in readme.txt', p );
		}
	}

	// Code scan.
	const codeHosts = new Map();
	const uriHosts = [ headers[ 'Plugin URI' ], headers[ 'Author URI' ] ].flatMap( ( u ) => ( u ? hostsIn( u ) : [] ) );
	for ( const p of paths ) {
		const src = files.get( p );
		if ( src == null ) {
			continue;
		}
		const rel = inside( p );
		const vendored = VENDORED.test( rel );
		if ( CORE_LIBS.some( ( re ) => re.test( rel ) ) ) {
			add( 'bundled-libs', 'a library WordPress already ships', p );
		}
		const isPhp = p.endsWith( '.php' );
		const isJs = /\.(js|mjs)$/.test( p );
		const isCss = p.endsWith( '.css' );
		if ( ! isPhp && ! isJs && ! isCss && ! /\.(html?|twig)$/.test( p ) ) {
			continue;
		}
		const code = isPhp ? phpCode( src ) : isJs ? jsCode( src ) : src.replace( /\/\*[\s\S]*?\*\//g, ' ' );
		if ( /__premium_only|@fs_premium_only/.test( src ) ) {
			add( 'premium-code', '__premium_only code', p );
		}
		if ( UPDATE_CHECKERS.test( code ) ) {
			add( 'update-checker', 'an update checker', p );
		}
		if ( /powered\s+by/i.test( code.replace( /^<\?php/, '' ) ) && ! vendored ) {
			add( 'powered-by', '"powered by" output', p );
		}
		if ( /(wp_(enqueue|register)_(script|style)\s*\([^;]*?['"]https?:\/\/)|(<script[^>]+src=["']https?:)|(<link[^>]+href=["']https?:[^"']+\.css)|(<img[^>]+src=["']https?:)|(@import\s+(url\()?\s*['"]?https?:)/i.test( code ) || ( /\.css$/i.test( p ) ? CSS_URL_ANY_CASE : CSS_URL ).test( code ) ) {
			add( 'remote-assets', 'a script, style or image loaded from a remote URL', p );
		}
		for ( const h of hostsIn( code ) ) {
			if ( ! QUIET_HOSTS.some( ( re ) => re.test( h ) ) && ! uriHosts.includes( h ) && ! allowedHosts.includes( h ) ) {
				codeHosts.set( h, codeHosts.get( h ) ?? p );
			}
		}
		if ( ! isPhp || vendored ) {
			continue;
		}
		if ( /<<</.test( phpCode( src, { blankStrings: true } ) ) || /<<<\s*['"]?\w+/.test( code ) ) {
			add( 'heredoc', 'heredoc or nowdoc', p );
		}
		if ( /<\?(?!php\b|xml\b)/i.test( src.replace( /<\?php/gi, '' ) ) ) {
			add( 'short-tags', 'a short open tag', p );
		}
		// error_reporting() with no argument only reads the level: an error handler needs it to
		// tell an @-silenced error (ini_get() doesn't see @). Two plugins sat blocked on this from
		// 12-25 (failure-drills#38, slow-plugin-finder#93). With an argument it sets, and fails.
		if ( /\b(ini_set|date_default_timezone_set)\s*\(/.test( code ) || /\berror_reporting\s*\(\s*[^)\s]/.test( code ) ) {
			add( 'global-ini', 'changes PHP settings for the whole site', p );
		}
		const guarded = /defined\s*\(\s*['"](ABSPATH|WPINC|WP_UNINSTALL_PLUGIN)['"]\s*\)/.test( code );
		if ( ! guarded && runsCode( src ) ) {
			add( 'abspath', 'runs code without an ABSPATH check', p );
		}
	}

	const section = readme.sections[ 'external services' ] ?? '';
	const listed = new Set( [ ...hostsIn( section ), ...[ ...section.matchAll( /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi ) ].map( ( m ) => m[ 1 ].toLowerCase() ) ] );
	for ( const [ h, p ] of codeHosts ) {
		if ( ! listed.has( h ) ) {
			add( 'external-services', `${ h } is not in readme.txt "== External services =="`, p );
		}
	}
	// Terms and privacy links may be on another domain than the service.
	const named = section.split( '\n' ).filter( ( l ) => ! /terms|privacy|policy|legal|conditions/i.test( l ) ).join( '\n' );
	for ( const h of new Set( [ ...hostsIn( named ), ...[ ...named.matchAll( /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi ) ].map( ( m ) => m[ 1 ].toLowerCase() ) ] ) ) {
		const used = [ ...codeHosts.keys() ].some( ( c ) => c === h || c.endsWith( `.${ h }` ) );
		if ( ! used && ! QUIET_HOSTS.some( ( re ) => re.test( h ) ) ) {
			add( 'external-services', `${ h } is listed in "== External services ==" but not found in the code`, readmePath );
		}
	}
	return fail;
}

// ---- Script ----

function readTree( dir ) {
	const files = new Map();
	const walk = ( d ) => {
		for ( const name of readdirSync( d ) ) {
			const full = join( d, name );
			if ( statSync( full ).isDirectory() ) {
				walk( full );
				continue;
			}
			const buf = readFileSync( full );
			files.set( relative( dir, full ), buf.includes( 0 ) ? null : buf.toString( 'utf8' ) );
		}
	};
	walk( dir );
	return files;
}

/** Unzips and checks a release zip. */
export function checkZip( zip, opts ) {
	const dir = mkdtempSync( join( tmpdir(), 'wporg-readiness-' ) );
	execFileSync( 'unzip', [ '-q', zip, '-d', dir ] );
	return check( readTree( dir ), opts );
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	const { values: args } = parseArgs( { options: { zip: { type: 'string' }, config: { type: 'string' }, distignore: { type: 'string' } } } );
	if ( ! args.zip ) {
		console.error( 'Usage: node readiness.mjs --zip plugin.zip [--config .wporg-readiness.json] [--distignore .distignore]' );
		process.exit( 2 );
	}
	const read = ( p ) => {
		try {
			return readFileSync( p, 'utf8' );
		} catch {
			return null;
		}
	};
	const config = args.config && read( args.config ) ? JSON.parse( read( args.config ) ) : {};
	const distignore = args.distignore ? ( read( args.distignore ) ?? '' ).split( '\n' ) : [];
	const failures = checkZip( args.zip, { ...config, distignore } );
	const actions = !! process.env.GITHUB_ACTIONS;
	for ( const f of failures ) {
		const msg = `${ f.rule }: ${ f.message }${ f.file ? ` (${ f.file })` : '' }. Rule: ${ RULES[ f.rule ] }`;
		console.log( actions ? `::error title=WordPress.org readiness::${ msg }` : msg );
	}
	console.log( failures.length ? `${ failures.length } readiness failure(s). Each failure names its rule; RULES in readiness.mjs lists them all.` : `Ready for WordPress.org review: all ${ Object.keys( RULES ).length } rules pass.` );
	process.exit( failures.length ? 1 : 0 );
}
