// The nightly crawl's rules (website#110), against made-up sites.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalOf, crawl, evaluate, normalise, plan, removedPaths, RULES, sitemapUrls, summary } from './crawl.mjs';

const SITE = 'https://example.test';
const NOW = Date.parse( '2026-12-13T07:23:00Z' );
const rules = { ...RULES, site: SITE, pauseMs: 0, retryPauseMs: 0 };
const xml = ( ...paths ) => `<urlset>${ paths.map( ( p ) => `<url><loc>${ SITE }${ p }</loc></url>` ).join( '' ) }</urlset>`;
const page = ( canonical ) => `<html><head><link rel="canonical" href="${ canonical }"/></head><body></body></html>`;

// A site as { path: [status, body or headers] }; counts every request.
function site( routes ) {
	const asked = [];
	const fetch = async ( url, init ) => {
		asked.push( { url, init } );
		const hit = routes[ new URL( url ).pathname ];
		if ( hit === 'down' ) {
			throw Object.assign( new Error( 'fetch failed' ), { cause: { code: 'ECONNREFUSED' } } );
		}
		const [ status, extra = '' ] = hit ?? [ 404 ];
		const headers = typeof extra === 'string' ? { 'content-type': url.endsWith( '.xml' ) ? 'application/xml' : 'text/html' } : extra;
		return new Response( typeof extra === 'string' && status === 200 ? extra : null, { status, headers } );
	};
	return { fetch, asked, sleep: async () => {} };
}
const known = ( ...paths ) => ( { urls: Object.fromEntries( paths.map( ( p ) => [ `${ SITE }${ p }`, { canonical: `${ SITE }${ p }`, firstSeen: '2026-12-01' } ] ) ) } );
const healthy = { '/sitemap.xml': [ 200, xml( '/', '/a', '/b' ) ], '/': [ 200, page( `${ SITE }/` ) ], '/a': [ 200, page( `${ SITE }/a` ) ], '/b': [ 200, page( '/b' ) ] };

test( 'URLs have one spelling', () => {
	assert.equal( normalise( `${ SITE }/a/?x=1#y` ), `${ SITE }/a` );
	assert.equal( normalise( SITE ), `${ SITE }/` );
	assert.deepEqual( sitemapUrls( xml( '/', '/a/', '/a' ) ), [ `${ SITE }/`, `${ SITE }/a` ] );
} );

test( 'removed.txt: a path per line, then the reason; comments and blanks are skipped', () => {
	assert.deepEqual( [ ...removedPaths( '# why\n\n/blog/old  merged into /guides/new\n/x/\nnot a path\n' ) ], [ '/blog/old', '/x' ] );
	assert.deepEqual( [ ...removedPaths( undefined ) ], [] );
} );

test( 'the canonical is read whatever the attribute order, relative or absolute', () => {
	assert.equal( canonicalOf( page( `${ SITE }/a/` ), `${ SITE }/a` ), `${ SITE }/a` );
	assert.equal( canonicalOf( '<link href="/b" rel=canonical>', `${ SITE }/a` ), `${ SITE }/b` );
	assert.equal( canonicalOf( '<link rel="stylesheet" href="/s.css">', `${ SITE }/a` ), null );
} );

test( 'the plan: tonight asks the sitemap and every known URL, minus the removed ones', () => {
	const todo = plan( { known: known( '/', '/a', '/old' ), sitemap: [ `${ SITE }/`, `${ SITE }/new`, `${ SITE }/gone` ], removed: new Set( [ '/old', '/gone' ] ) } );
	assert.deepEqual( todo, {
		check: [ `${ SITE }/`, `${ SITE }/a`, `${ SITE }/new` ],
		missing: [ `${ SITE }/a` ],
		added: [ `${ SITE }/new` ],
		retired: [ `${ SITE }/old` ],
	} );
} );

test( 'a healthy site: no problems, polite requests, and the first night lists every page as new', async () => {
	const s = site( healthy );
	const { result, known: next } = await crawl( { ...s, known: { urls: {} }, now: NOW, rules } );
	assert.deepEqual( result.problems, [] );
	assert.equal( result.listed, 3 );
	assert.equal( result.checked, 3 );
	assert.deepEqual( result.added, [ `${ SITE }/`, `${ SITE }/a`, `${ SITE }/b` ] );
	assert.deepEqual( Object.keys( next.urls ), result.added );
	assert.equal( next.urls[ `${ SITE }/b` ].canonical, `${ SITE }/b` );
	assert.equal( s.asked.length, 4, 'the sitemap and each page once' );
	for ( const { init } of s.asked ) {
		assert.match( init.headers[ 'user-agent' ], /^PerformantSiteCheck\/[\d.]+ \(.*\+https:\/\/performantweb\.com\/contact\)$/ );
		assert.doesNotMatch( init.headers[ 'user-agent' ], /@/, 'no email address' );
		assert.equal( init.redirect, 'manual' );
	}
	const again = await crawl( { ...site( healthy ), known: next, now: NOW, rules } );
	assert.deepEqual( [ again.result.problems, again.result.added ], [ [], [] ], 'the second night is quiet' );
} );

test( 'a page that left the sitemap is a problem every night until it is back or in removed.txt', async () => {
	const dropped = { ...healthy, '/sitemap.xml': [ 200, xml( '/', '/b' ) ], '/a': [ 404 ] };
	const first = await crawl( { ...site( dropped ), known: known( '/', '/a', '/b' ), now: NOW, rules } );
	assert.deepEqual( first.result.problems, [ { kind: 'missing', url: `${ SITE }/a`, detail: 'no longer in the sitemap; the URL answers 404' } ] );
	assert.ok( first.known.urls[ `${ SITE }/a` ], 'still on the known list' );

	const second = await crawl( { ...site( dropped ), known: first.known, now: NOW, rules } );
	assert.equal( second.result.problems.length, 1, 'the alarm does not clear itself' );

	const declared = await crawl( { ...site( dropped ), known: second.known, removedText: '/a  merged into /b\n', now: NOW, rules } );
	assert.deepEqual( declared.result.problems, [] );
	assert.deepEqual( declared.result.removed, [ `${ SITE }/a` ] );
	assert.equal( declared.known.urls[ `${ SITE }/a` ], undefined );

	const back = await crawl( { ...site( healthy ), known: second.known, now: NOW, rules } );
	assert.deepEqual( back.result.problems, [] );
} );

test( 'a sitemap URL that is gone, erroring or redirecting is a problem; a 5xx is asked twice first', async () => {
	const s = site( { ...healthy, '/sitemap.xml': [ 200, xml( '/', '/a', '/b', '/c' ) ], '/a': [ 410 ], '/b': [ 301, { location: '/a' } ], '/c': [ 503 ] } );
	const { result, known: next } = await crawl( { ...s, known: known( '/', '/a', '/b' ), now: NOW, rules } );
	assert.deepEqual( result.problems, [
		{ kind: 'status', url: `${ SITE }/a`, detail: 'answers 410' },
		{ kind: 'status', url: `${ SITE }/b`, detail: 'answers 301, to /a' },
		{ kind: 'status', url: `${ SITE }/c`, detail: 'answers 503' },
	] );
	assert.equal( s.asked.filter( ( r ) => r.url.endsWith( '/c' ) ).length, 2 );
	assert.equal( s.asked.filter( ( r ) => r.url.endsWith( '/a' ) ).length, 1 );
	assert.equal( next.urls[ `${ SITE }/c` ], undefined, 'a new URL joins the list once it answers 200' );
} );

test( 'a canonical that now points elsewhere is a problem until it goes back', async () => {
	const moved = { ...healthy, '/a': [ 200, page( `${ SITE }/b` ) ] };
	const first = await crawl( { ...site( moved ), known: known( '/', '/a', '/b' ), now: NOW, rules } );
	assert.deepEqual( first.result.problems, [ { kind: 'canonical', url: `${ SITE }/a`, detail: `canonical is now ${ SITE }/b, was ${ SITE }/a` } ] );
	const second = await crawl( { ...site( moved ), known: first.known, now: NOW, rules } );
	assert.equal( second.result.problems.length, 1 );
	const back = await crawl( { ...site( healthy ), known: second.known, now: NOW, rules } );
	assert.deepEqual( back.result.problems, [] );
} );

test( 'a sitemap that fails or is empty is one problem, and the known list is kept', async () => {
	const before = known( '/', '/a' );
	for ( const [ routes, detail ] of [
		[ { '/sitemap.xml': [ 500 ] }, 'answers 500' ],
		[ { '/sitemap.xml': 'down' }, 'no answer (ECONNREFUSED)' ],
		[ { '/sitemap.xml': [ 200, '<urlset></urlset>' ] }, 'the sitemap lists no URLs' ],
	] ) {
		const s = site( routes );
		const { result, known: next } = await crawl( { ...s, known: before, now: NOW, rules } );
		assert.deepEqual( result.problems, [ { kind: 'sitemap', url: `${ SITE }/sitemap.xml`, detail } ] );
		assert.deepEqual( next.urls, before.urls );
		assert.ok( s.asked.every( ( r ) => r.url.endsWith( '/sitemap.xml' ) ), 'no page is requested' );
	}
} );

test( "the crawl never follows the sitemap to another site", async () => {
	const s = site( { ...healthy, '/sitemap.xml': [ 200, xml( '/' ) + '<url><loc>https://elsewhere.test/x</loc></url>' ] } );
	const { result } = await crawl( { ...s, known: { urls: {} }, now: NOW, rules } );
	assert.equal( result.listed, 1 );
	assert.ok( s.asked.every( ( r ) => new URL( r.url ).origin === SITE ), 'every request went to this site' );
} );

test( 'evaluate is pure: the same input gives the same result', () => {
	const input = { known: known( '/' ), sitemap: [ `${ SITE }/` ], removed: new Set(), pages: { [ `${ SITE }/` ]: { status: 200, canonical: `${ SITE }/` } }, now: NOW, site: SITE };
	assert.deepEqual( evaluate( input ), evaluate( input ) );
	assert.equal( evaluate( input ).result.at, '2026-12-13T07:23:00.000Z' );
} );

test( 'the summary names each problem', () => {
	const text = summary( { at: 'now', site: SITE, listed: 3, checked: 3, problems: [ { kind: 'status', url: `${ SITE }/a`, detail: 'answers 404' } ], added: [ `${ SITE }/n` ], removed: [] } );
	assert.match( text, /3 URLs in the sitemap, 3 requested, 1 problem/ );
	assert.match( text, /- \*\*status\*\* https:\/\/example\.test\/a: answers 404/ );
	assert.match( text, /New in the sitemap:\n- https:\/\/example\.test\/n/ );
} );
