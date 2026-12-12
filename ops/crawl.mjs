// The nightly live crawl (crawl.yml; website#110): pages never quietly
// disappear. No AI. It fetches the live sitemap, requests every URL once
// (one at a time, a pause between, our own User-Agent) and compares with the
// list of URLs it knew the night before. Alarm rule 6 (ops/alarms.mjs) reads
// the result.
//
// A problem is:
//   missing    a URL the sitemap listed before is no longer in it
//   status     a URL doesn't answer 200 (404, 410, 5xx, or a redirect)
//   canonical  a page's canonical now points somewhere else than before
//   sitemap    the sitemap itself didn't load, or is empty
//
// The known list carries forward: a URL stays on it until it is back, or its
// path is in the website's content/plan/removed.txt (an intended removal).
// So a missing page keeps the alarm open night after night; it can't clear
// itself by being compared with the night it went missing.
//
// evaluate() and the parsers are pure; crawl() takes `fetch` and `sleep`, so
// the tests run it against made-up sites. Settings: ops/crawl.rules.json.
//
// Env: KNOWN_FILE (last night's known.json, optional), REMOVED_FILE (the
// website's removed.txt, optional), OUT (folder for known.json and
// result.json), GITHUB_STEP_SUMMARY.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULES = JSON.parse( readFileSync( new URL( './crawl.rules.json', import.meta.url ), 'utf8' ) );

/** One spelling per URL: no trailing slash (the site serves none), no query or fragment. */
export function normalise( url ) {
	const u = new URL( url );
	const path = u.pathname.replace( /\/+$/, '' );
	return `${ u.origin }${ path === '' ? '/' : path }`;
}

/** The <loc> URLs of a sitemap. */
export function sitemapUrls( xml ) {
	return [ ...new Set( [ ...String( xml ).matchAll( /<loc>\s*([^<\s]+)\s*<\/loc>/g ) ].map( ( m ) => normalise( m[ 1 ] ) ) ) ];
}

/**
 * The paths in removed.txt: one per line, then the reason. # starts a comment.
 *     /blog/old-post  merged into /guides/new-guide
 */
export function removedPaths( text ) {
	const paths = new Set();
	for ( const raw of String( text ?? '' ).split( '\n' ) ) {
		const line = raw.trim();
		if ( line.startsWith( '/' ) ) {
			const path = line.split( /\s+/ )[ 0 ].replace( /\/+$/, '' );
			paths.add( path === '' ? '/' : path );
		}
	}
	return paths;
}

/** The page's <link rel="canonical">, absolute against `url`; null without one. */
export function canonicalOf( html, url ) {
	for ( const m of String( html ).matchAll( /<link\b[^>]*>/gi ) ) {
		if ( /\brel=["']?canonical["']?/i.test( m[ 0 ] ) ) {
			const href = /\bhref=["']([^"']+)["']/i.exec( m[ 0 ] )?.[ 1 ];
			if ( href ) {
				try {
					return normalise( new URL( href, url ).href );
				} catch {
					return null;
				}
			}
		}
	}
	return null;
}

const pathOf = ( url ) => new URL( url ).pathname;

/** Which URLs to request tonight, and which the removed list retires. */
export function plan( { known, sitemap, removed } ) {
	const gone = ( url ) => removed.has( pathOf( url ) );
	const before = Object.keys( known?.urls ?? {} );
	const listed = new Set( sitemap );
	return {
		check: [ ...new Set( [ ...sitemap, ...before ] ) ].filter( ( url ) => ! gone( url ) ).sort(),
		missing: before.filter( ( url ) => ! listed.has( url ) && ! gone( url ) ).sort(),
		added: sitemap.filter( ( url ) => ! ( url in ( known?.urls ?? {} ) ) && ! gone( url ) ).sort(),
		retired: before.filter( gone ).sort(),
	};
}

/**
 * Tonight's result and the known list for tomorrow.
 * `pages` is { url: { status, location, canonical, error } } for every URL in plan().check.
 */
export function evaluate( { known, sitemap, sitemapError = '', removed, pages, now, site } ) {
	const at = new Date( now ).toISOString();
	const before = known?.urls ?? {};
	if ( sitemapError || ! sitemap.length ) {
		// Nothing to compare with: keep the known list as it is.
		const problems = [ { kind: 'sitemap', url: `${ site }/sitemap.xml`, detail: sitemapError || 'the sitemap lists no URLs' } ];
		return { result: { at, site, listed: 0, checked: 0, problems, added: [], removed: [] }, known: { at, urls: before } };
	}
	const todo = plan( { known, sitemap, removed } );
	const problems = [];
	const urls = {};
	const answer = ( url ) => {
		const page = pages[ url ] ?? { error: 'not requested' };
		if ( page.error ) {
			return `no answer (${ page.error })`;
		}
		return page.location ? `answers ${ page.status }, to ${ page.location }` : `answers ${ page.status }`;
	};
	for ( const url of todo.check ) {
		const page = pages[ url ] ?? { error: 'not requested' };
		const was = before[ url ];
		const missing = todo.missing.includes( url );
		if ( missing ) {
			problems.push( { kind: 'missing', url, detail: `no longer in the sitemap; the URL ${ answer( url ) }` } );
		} else if ( page.status !== 200 ) {
			problems.push( { kind: 'status', url, detail: answer( url ) } );
		}
		// The canonical a page had when first seen is the accepted one.
		const accepted = was ? was.canonical : ( page.status === 200 ? page.canonical ?? null : null );
		if ( ! missing && page.status === 200 && was && ( page.canonical ?? null ) !== ( was.canonical ?? null ) ) {
			problems.push( { kind: 'canonical', url, detail: `canonical is now ${ page.canonical ?? 'absent' }, was ${ was.canonical ?? 'absent' }` } );
		}
		// A new URL joins the known list once it has answered 200.
		if ( was || page.status === 200 ) {
			urls[ url ] = { canonical: accepted ?? null, firstSeen: was?.firstSeen ?? at.slice( 0, 10 ) };
		}
	}
	return {
		result: { at, site, listed: sitemap.length, checked: todo.check.length, problems, added: todo.added, removed: todo.retired },
		known: { at, urls },
	};
}

/** One polite GET: no redirects followed, one retry on a 5xx or no answer. */
export async function request( url, { fetch, sleep, rules } ) {
	let last = { error: 'not requested' };
	for ( let attempt = 0; attempt <= rules.retries; attempt++ ) {
		if ( attempt ) {
			await sleep( rules.retryPauseMs );
		}
		try {
			const res = await fetch( url, {
				redirect: 'manual',
				headers: { 'user-agent': rules.userAgent, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
				signal: AbortSignal.timeout( rules.timeoutMs ),
			} );
			const html = res.status === 200 && /html/i.test( res.headers.get( 'content-type' ) ?? '' );
			last = {
				status: res.status,
				location: res.headers.get( 'location' ) ?? undefined,
				canonical: html ? canonicalOf( await res.text(), url ) : undefined,
				body: html ? undefined : res,
			};
			if ( res.status < 500 ) {
				break;
			}
		} catch ( e ) {
			last = { error: e.name === 'TimeoutError' ? `timed out after ${ rules.timeoutMs / 1000 } s` : String( e.cause?.code ?? e.message ).slice( 0, 80 ) };
		}
	}
	return last;
}

/** The whole pass against one site. Returns { result, known }. */
export async function crawl( { fetch, sleep, known, removedText = '', now = Date.now(), rules = RULES } ) {
	const site = rules.site.replace( /\/+$/, '' );
	const removed = removedPaths( removedText );
	const first = await request( `${ site }${ rules.sitemap }`, { fetch, sleep, rules } );
	let sitemap = [];
	let sitemapError = '';
	if ( first.status === 200 && first.body ) {
		// Only this site's URLs: a sitemap never sends the crawl elsewhere.
		sitemap = sitemapUrls( await first.body.text() ).filter( ( url ) => new URL( url ).origin === site );
	} else {
		sitemapError = first.error ? `no answer (${ first.error })` : `answers ${ first.status }`;
	}
	const pages = {};
	if ( ! sitemapError && sitemap.length ) {
		for ( const url of plan( { known, sitemap, removed } ).check.slice( 0, rules.maxUrls ) ) {
			await sleep( rules.pauseMs );
			const { body, ...page } = await request( url, { fetch, sleep, rules } );
			await body?.body?.cancel();
			pages[ url ] = page;
		}
	}
	return evaluate( { known, sitemap, sitemapError, removed, pages, now, site } );
}

/** The run summary: what Mike reads if he opens the run. */
export function summary( result ) {
	const lines = [ `### Site crawl, ${ result.at }`, '', `${ result.site }: ${ result.listed } URLs in the sitemap, ${ result.checked } requested, ${ result.problems.length } problem(s).` ];
	const list = ( title, items ) => ( items.length ? [ '', `${ title }:`, ...items ] : [] );
	lines.push( ...list( 'Problems', result.problems.map( ( p ) => `- **${ p.kind }** ${ p.url }: ${ p.detail }` ) ) );
	lines.push( ...list( 'New in the sitemap', result.added.map( ( u ) => `- ${ u }` ) ) );
	lines.push( ...list( 'Retired by removed.txt', result.removed.map( ( u ) => `- ${ u }` ) ) );
	return lines.join( '\n' ) + '\n';
}

async function main() {
	const { KNOWN_FILE, REMOVED_FILE, OUT = 'crawl-out', GITHUB_STEP_SUMMARY } = process.env;
	const read = ( file ) => ( file && existsSync( file ) ? readFileSync( file, 'utf8' ) : '' );
	const knownText = read( KNOWN_FILE );
	const { result, known } = await crawl( {
		fetch,
		sleep: ( ms ) => new Promise( ( done ) => setTimeout( done, ms ) ),
		known: knownText ? JSON.parse( knownText ) : { urls: {} },
		removedText: read( REMOVED_FILE ),
	} );
	mkdirSync( OUT, { recursive: true } );
	writeFileSync( join( OUT, 'result.json' ), JSON.stringify( result, null, '\t' ) + '\n' );
	writeFileSync( join( OUT, 'known.json' ), JSON.stringify( known, null, '\t' ) + '\n' );
	const text = summary( result );
	if ( GITHUB_STEP_SUMMARY ) {
		writeFileSync( GITHUB_STEP_SUMMARY, text, { flag: 'a' } );
	}
	console.log( text );
}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {
	await main();
}
