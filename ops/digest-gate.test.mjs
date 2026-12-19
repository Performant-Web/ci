// Tests for the daily digest's script gate (factory#328): each fact from the
// recorded API responses and feeds (ops/fixtures/, 2026-12-12), the STATUS.md
// refresh, the decision to run the model or not, the composed comment, and
// digest.yml's contract. The factory is private, so its fixtures keep the
// shape (numbers, labels, dates, markers) and not the text. Run: node --test ops
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parseModel } from './digest-compose.mjs';
import { agentRuns, collect, developerRows, developerRuns, contactHealth, decide, digestMarkdown, factsMarkdown, inFlightRows, failedRuns, openAsks, firstLine, forMikeAsks, forumItems, isSlot, mergedSince, previewOf, refsOf, rumQuery, rumViews, RULES, sitemapUpdates, statusUpdate, topicText, toronto, trafficLine, trafficWindows, trialApprovals, usageAlert, waiting, windowHours } from './digest-gate.mjs';

const fx = ( name ) => JSON.parse( readFileSync( new URL( `./fixtures/${ name }.json`, import.meta.url ), 'utf8' ) );
const text = ( name ) => readFileSync( new URL( `./fixtures/${ name }`, import.meta.url ), 'utf8' );
// The recording: 2026-12-12 04:35 UTC, 23:35 Toronto on Friday the 11th.
const NOW = Date.parse( '2026-12-12T04:35:00Z' );
const SINCE = NOW - 24 * 36e5;

test( 'Toronto: the date, weekday and the Monday window', () => {
	assert.deepEqual( toronto( NOW ), { date: '2026-12-11', weekday: 'Fri', time: '23:35' } );
	assert.equal( windowHours( NOW ), 24 );
	assert.equal( windowHours( Date.parse( '2026-12-14T12:41:00Z' ) ), 72, 'Monday morning' );
} );

test( 'merged PRs in the window: the factory\'s five from the night of 12-12, none older', () => {
	const m = mergedSince( fx( 'factory-closed-pulls' ), SINCE );
	assert.deepEqual( m.map( ( p ) => p.number ).sort(), [ 312, 320, 322, 323, 326 ].concat( m.map( ( p ) => p.number ).filter( ( n ) => ! [ 312, 320, 322, 323, 326 ].includes( n ) ) ).sort() );
	assert.ok( m.every( ( p ) => Date.parse( p.merged_at ) >= SINCE ) );
	assert.ok( m.every( ( p ) => p.url && p.title ) );
	assert.deepEqual( mergedSince( fx( 'cm-closed-pulls' ), 0 ), [], 'the recorded cm page is closed-unmerged only' );
} );

test( 'waiting: high without mike-approved waits for Mike (the highest risk label wins), drafts never, medium or unlabelled counts for the lead', () => {
	const w = waiting( fx( 'factory-open-pulls' ) );
	assert.deepEqual( w.mike.map( ( p ) => p.number ).sort(), [ 324, 335 ], '#335 carries risk:low and risk:high: high wins; #205 is a draft' );
	assert.equal( w.lead, 0 );
	const cm = waiting( fx( 'cm-open-pulls' ) );
	assert.deepEqual( cm.mike.map( ( p ) => p.number ).sort(), [ 114, 118, 76 ].sort() );
	const synth = waiting( [
		{ number: 1, state: 'open', draft: false, labels: [ { name: 'risk:high' }, { name: 'mike-approved' } ], head: { ref: 'x' }, user: { login: 'a' }, html_url: 'u', title: 't' },
		{ number: 2, state: 'open', draft: false, labels: [ { name: 'risk:high' } ], head: { ref: 'wp-release/7.3' }, user: { login: 'a' }, html_url: 'u', title: 't' },
		{ number: 3, state: 'open', draft: false, labels: [], head: { ref: 'x' }, user: { login: 'dependabot[bot]' }, html_url: 'u', title: 't' },
		{ number: 4, state: 'open', draft: false, labels: [ { name: 'risk:medium' }, { name: 'lead-approved' } ], head: { ref: 'x' }, user: { login: 'a' }, html_url: 'u', title: 't' },
		{ number: 5, state: 'open', draft: false, labels: [ { name: 'risk:low' }, { name: 'needs-human' } ], head: { ref: 'x' }, user: { login: 'a' }, html_url: 'u', title: 't' },
	] );
	assert.deepEqual( synth.mike.map( ( p ) => [ p.number, p.why ] ), [ [ 5, 'needs-human' ] ], 'approved high, a release bump and an approved medium wait for nobody' );
	assert.equal( synth.lead, 1, 'the unlabelled Dependabot PR' );
} );

test( 'failed runs on main: in the window, not the gate workflows, not Dependabot\'s own update runs', () => {
	const runs = fx( 'factory-main-failures' ).workflow_runs;
	assert.ok( runs.some( ( r ) => r.event === 'dynamic' ), 'the recording has Dependabot update runs' );
	const all = failedRuns( runs, { since: 0 } );
	assert.ok( all.length >= 1 );
	assert.ok( all.every( ( r ) => ! /^npm_and_yarn/.test( r.name ) && ! /^risk-gate/.test( r.name ) ) );
	assert.deepEqual( failedRuns( runs, { since: SINCE } ).map( ( r ) => r.name ), [ 'agent-selftest' ], 'one real failure of main in the last 24 h; the Dependabot runs beside it are not' );
	assert.deepEqual( failedRuns( [ { name: 'risk-gate', conclusion: 'failure', created_at: new Date( NOW ).toISOString(), event: 'pull_request' } ], { since: SINCE } ), [] );
} );

test( 'agent runs: the <!-- agent-run --> comments and their cost; unfinished runs', () => {
	const comments = [ ...fx( 'factory-comments-24h' ), ...fx( 'cm-comments-24h' ) ];
	const a = agentRuns( comments, SINCE );
	assert.equal( a.count, 0, 'the recording mentions "<!-- agent-run -->" in prose on #328 but carries no report: a mention without JSON is not a run' );
	assert.ok( comments.some( ( c ) => /<!-- agent-run/.test( c.body ) ) );
	assert.equal( a.costUsd, 0 );
	const synth = agentRuns( [
		{ created_at: new Date( NOW ).toISOString(), html_url: 'u1', body: 'Report\n<!-- agent-run {"cost_usd": 1.25, "repo": "x", "issue": 3, "subtype": "success"} -->' },
		{ created_at: new Date( NOW ).toISOString(), html_url: 'u2', body: '<!-- agent-run {"cost_usd": 0.5} -->' },
		{ created_at: new Date( NOW ).toISOString(), html_url: 'u3', body: 'Agent run did not finish: https://x. The issue keeps agent-working.' },
		{ created_at: '2026-12-01T00:00:00Z', html_url: 'u4', body: '<!-- agent-run {"cost_usd": 99} -->' },
	], SINCE );
	assert.equal( synth.count, 2 );
	assert.equal( synth.costUsd, 1.75 );
	assert.deepEqual( synth.blocked, [ 'u3' ] );
} );

test( 'For Mike asks: open unless Mike answered later; the IDE\'s own comments through his account are not answers', () => {
	const comments = fx( 'factory-comments-24h' );
	const asks = forMikeAsks( comments );
	assert.ok( asks.length >= 3, `the recording holds the IDE's asks on #305, #248, #310, #308, #313: got ${ asks.length }` );
	assert.ok( asks.every( ( a ) => a.url && a.line.length > 0 ) );
	const t = ( at ) => `2026-12-12T0${ at }:00:00Z`;
	const mk = ( login, body, at, issue = 'https://api.github.com/repos/o/r/issues/1' ) => ( { user: { login }, body, created_at: t( at ), html_url: `h${ at }`, issue_url: issue } );
	const ask = mk( 'Mike-pw', 'IDE: done.\n\n**For Mike:** approve #5, or say what to change.\n2. Second ask.', 1 );
	assert.deepEqual( forMikeAsks( [ ask ] ).map( ( a ) => a.line ), [ 'approve #5, or say what to change.' ] );
	assert.deepEqual( forMikeAsks( [ ask, mk( 'Mike-pw', 'IDE: still working on it.', 2 ) ] ).length, 1, 'a later IDE comment is not an answer' );
	assert.deepEqual( forMikeAsks( [ ask, mk( 'Mike-pw', 'Approved.', 2 ) ] ), [], 'Mike answered' );
	assert.deepEqual( forMikeAsks( [ ask, mk( 'someone', 'Approved.', 2 ) ] ).length, 1, 'only an approver answers' );
	assert.deepEqual( forMikeAsks( [ ask ], { openUrls: new Set() } ), [], 'a closed thread has no open asks' );
	// An ask about pull requests is done once every one it names is merged or closed.
	const P = 'https://github.com/Performant-Web/ci/pull/';
	const two = forMikeAsks( [ mk( 'Mike-pw', `IDE: done.\n\n**For Mike:**\n\n1. ${ P }3 and ${ P }4: approve, then say "swap". ${ P }3 again.\n2. ${ P }9: later.`, 1 ) ] );
	assert.deepEqual( two.map( ( a ) => a.pulls ), [ [ `${ P }3`, `${ P }4` ] ], 'the first line\'s pull requests, each once' );
	assert.deepEqual( openAsks( two, new Set( [ `${ P }3` ] ) ).length, 1, 'one of two still open' );
	assert.deepEqual( openAsks( two, new Set( [ `${ P }3`, `${ P }4` ] ) ), [], 'both closed: done' );
	assert.deepEqual( openAsks( forMikeAsks( [ ask ] ), new Set( [ `${ P }3` ] ) ).length, 1, 'an ask that names no pull request stays until Mike answers' );
} );

test( 'trial approvals until 12-23, usage alert in the window, contact health', () => {
	const c = [ { created_at: new Date( NOW ).toISOString(), html_url: 'u', body: 'Trial approval: cm#99, a readme fix.' } ];
	assert.deepEqual( trialApprovals( c, { since: SINCE, now: NOW } ), [ { url: 'u', line: 'cm#99, a readme fix.' } ] );
	assert.deepEqual( trialApprovals( c, { since: SINCE, now: Date.parse( '2026-12-24T12:00:00Z' ) } ), [] );
	const u = usageAlert( fx( 'factory-188-comments' ), Date.parse( '2026-12-12T00:00:00Z' ) );
	assert.ok( u && /on track to cost/.test( u.line ), u?.line );
	assert.equal( usageAlert( fx( 'factory-188-comments' ), NOW ), null, 'nothing new since 04:35' );
	assert.deepEqual( contactHealth( fx( 'contact' ) ), { ok: true, text: 'open, Brevo ok' } );
	assert.equal( contactHealth( { enabled: false, brevo: 'ok' } ).ok, false );
	assert.match( contactHealth( { enabled: true, brevo: 'rejected' } ).text, /new one/ );
	assert.match( contactHealth( null ).text, /did not answer/ );
} );

test( 'forum: feed items in the window, no replies, the WooCommerce title filter, another author\'s forum marked', () => {
	const cron = RULES.feeds.find( ( f ) => f.name === 'Topic tag: cron' );
	const xml = text( 'feed-topic-tag-cron.xml' );
	const all = forumItems( xml, { feed: cron, since: 0 } );
	assert.ok( all.length >= 5 );
	assert.ok( all.every( ( t ) => ! /^Reply To:/.test( t.title ) && t.link.startsWith( 'https://wordpress.org/support/topic/' ) && t.ours ) );
	const day = forumItems( xml, { feed: cron, since: Date.parse( '2026-12-10T00:00:00Z' ) } );
	assert.deepEqual( day.map( ( t ) => t.title ), [ 'Handover webhook stores full WC_Order in cron, causing fatal error' ] );
	assert.deepEqual( forumItems( xml, { feed: cron, since: SINCE } ), [], 'nothing new in the recorded 24 h' );
	const woo = RULES.feeds.find( ( f ) => f.name === 'WooCommerce' );
	const wooAll = forumItems( text( 'feed-woocommerce.xml' ), { feed: { ...woo, titleMatch: undefined }, since: 0 } );
	const wooCron = forumItems( text( 'feed-woocommerce.xml' ), { feed: woo, since: 0 } );
	assert.ok( wooAll.length > wooCron.length, 'the filter drops the threads that are not about cron' );
	assert.ok( wooCron.every( ( t ) => /past[- ]due|scheduled action|action scheduler|\bcron\b/i.test( t.title ) ) );
	assert.ok( wooCron.every( ( t ) => t.ours === false ) );
	const html = '<html><body><div class="bbp-reply-content"><p>My cron <b>stopped</b>.</p><p>Help &amp; thanks</p></div></div><div class="bbp-reply-content"><p>Reply one</p></div></div></body></html>';
	assert.equal( topicText( html ), 'My cron stopped.\nHelp & thanks\n\n---\n\nReply one' );
} );

test( 'STATUS.md: the stamp, and In flight rows whose every number is closed', () => {
	const md = text( 'factory-STATUS.md' );
	assert.deepEqual( refsOf( '| IDE agent | #248 Dependabot hands-off | #320, ci#2 |' ), [ { repo: 'Performant-Web/factory', number: 248 }, { repo: 'Performant-Web/factory', number: 320 }, { repo: 'Performant-Web/ci', number: 2 } ] );
	assert.deepEqual( refsOf( 'no refs here, and foo#3 is not an alias' ), [] );
	const closed = ( ref ) => ( { 'Performant-Web/factory#308': true, 'Performant-Web/factory#322': true, 'Performant-Web/factory#248': false, 'Performant-Web/factory#320': true, 'Performant-Web/ci#2': false }[ `${ ref.repo }#${ ref.number }` ] ?? null );
	const r = statusUpdate( md, { stamp: '2026-12-12 07:41 ET, by the digest.', closed } );
	assert.match( r.text, /^\*\*Last updated:\*\* 2026-12-12 07:41 ET, by the digest\.$/m );
	assert.equal( r.dropped.length, 1, 'only the #308 row (#308 closed, #322 merged); #248 stays (ci#2 open); #310 and #305 rows keep unresolved refs' );
	assert.match( r.dropped[ 0 ], /#308 working mode/ );
	assert.doesNotMatch( r.text, /#308 working mode/ );
	assert.match( r.text, /#248 Dependabot hands-off/ );
	assert.equal( r.text.split( '\n## ' ).length, md.split( '\n## ' ).length, 'every section is still there' );
} );

// A fake api over the fixtures for collect(): the factory and cm as recorded,
// the other repos empty.
function fakeApi( over = {} ) {
	const F = 'repos/Performant-Web/factory', C = 'repos/Performant-Web/performant-cron-manager';
	const routes = [
		...Object.entries( over ).map( ( [ k, v ] ) => [ new RegExp( k ), v ] ),
		[ /^orgs\/Performant-Web\/repos/, fx( 'org-repos' ) ],
		[ new RegExp( `^${ F }/pulls\\?state=closed` ), fx( 'factory-closed-pulls' ) ],
		[ new RegExp( `^${ F }/pulls\\?state=open` ), fx( 'factory-open-pulls' ) ],
		[ new RegExp( `^${ C }/pulls\\?state=open` ), fx( 'cm-open-pulls' ) ],
		[ new RegExp( `^${ F }/issues\\?state=open&labels=needs-human` ), fx( 'factory-needs-human' ) ],
		[ new RegExp( `^${ F }/actions/runs\\?branch=main&status=failure` ), fx( 'factory-main-failures' ) ],
		[ new RegExp( `^${ F }/issues/comments\\?since=` ), fx( 'factory-comments-24h' ) ],
		[ new RegExp( `^${ C }/issues/comments\\?since=` ), fx( 'cm-comments-24h' ) ],
		[ new RegExp( `^${ F }/issues\\?state=open&labels=alarm` ), fx( 'factory-alarm-issues-open' ) ],
		[ new RegExp( `^${ F }/issues\\?state=open&per_page` ), fx( 'factory-open-issues' ) ],
		[ new RegExp( `^${ F }/issues/188/comments` ), fx( 'factory-188-comments' ) ],
	];
	const log = [];
	const api = async ( path ) => {
		log.push( path );
		const hit = routes.find( ( [ re ] ) => re.test( path ) );
		if ( hit ) {
			return typeof hit[ 1 ] === 'function' ? hit[ 1 ]( path ) : hit[ 1 ];
		}
		if ( /\/actions\/runs\?/.test( path ) ) {
			return { total_count: 0, workflow_runs: [] };
		}
		return [];
	};
	api.log = log;
	return api;
}
const fakeFetch = ( map ) => async ( url ) => {
	if ( url in map ) {
		return map[ url ];
	}
	throw new Error( `404 ${ url }` );
};
const FEEDS = { ...Object.fromEntries( RULES.feeds.map( ( f ) => [ f.url, f.name === 'Topic tag: cron' ? text( 'feed-topic-tag-cron.xml' ) : f.name === 'WooCommerce' ? text( 'feed-woocommerce.xml' ) : '<rss><channel></channel></rss>' ] ) ), [ RULES.sitemap ]: text( 'sitemap.xml' ) };

test( 'collect over the recording: the facts Mike would have read on the morning of 12-12, and no model needed: nothing in the forum', async () => {
	const api = fakeApi();
	const f = await collect( { api, fetchText: fakeFetch( { ...FEEDS, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ) } ), now: NOW } );
	assert.equal( f.date, '2026-12-11' );
	assert.ok( f.merged.some( ( p ) => p.repo === 'Performant-Web/factory' && p.number === 323 ) );
	assert.deepEqual( f.waitingMike.map( ( p ) => `${ p.repo.split( '/' )[ 1 ] }#${ p.number }` ).sort(), [ 'factory#324', 'factory#335', 'performant-cron-manager#114', 'performant-cron-manager#118', 'performant-cron-manager#76' ].sort() );
	assert.deepEqual( f.needsHuman.map( ( i ) => i.number ).sort( ( a, b ) => a - b ), [ 19, 47, 48, 191, 200 ] );
	assert.deepEqual( f.failedMain.map( ( r ) => r.name ), [ 'agent-selftest' ] );
	assert.deepEqual( f.alarms.map( ( a ) => a.number ), [ 333 ] );
	assert.ok( f.forMike.length >= 3 );
	assert.deepEqual( f.forum, [], 'no thread in the recorded 24 h' );
	assert.equal( f.contact.ok, true );
	assert.match( f.usageAlert.line, /on track to cost/, 'the 00:27 usage alert is inside the window' );
	assert.deepEqual( f.errors, [] );
	// Items waiting for Mike are in the brief; they are not work for a model.
	assert.deepEqual( decide( f ), { work: false, reasons: [] } );
	const md = digestMarkdown( f );
	assert.match( md, /^# Today — Friday 2026-12-11\n\n_Rewritten every morning by `ci`'s digest workflow, from the last 24 h\. Facts only\._\n/ );
	assert.match( md, /\*\*Alarms:\*\*\n- \[factory#333\]/, 'alarms come first' );
	assert.match( md, /## Needs you\n- \[factory#3(24|35)\]/ );
	// The layout of the pinned issue (factory#358), every section present.
	const order = [ '# Today', '**Alarms:**', '## Needs you', '## Numbers', '**Forum:**', '## Content to preview', '**Request indexing**', '## Shipped (last 24 h)', '**Removed URLs:**', '## In flight', '## Working / not', '**Going well:**', '**Not so well:**', '## Traffic', '## Spend and minutes', 'Scorecard:' ].map( ( s ) => md.indexOf( s ) );
	assert.ok( order.every( ( at, i ) => at >= 0 && ( i === 0 || at > order[ i - 1 ] ) ), `the issue's order, every section present: ${ order }` );
	assert.doesNotMatch( md, /\*\*Broken:\*\*|\*\*Scorecard:\*\*/, 'the old section names are gone' );
	assert.match( md, /\*\*Request indexing\*\* \(paste into Search Console → URL inspection\):\n- https:\/\/performantweb\.com\// );
	assert.deepEqual( f.indexing.map( ( u ) => u.lastmod ).filter( ( d ) => d < '2026-12-10' ), [], 'only lastmod on or after the window\'s Toronto date' );
	assert.deepEqual( f.previews, [], 'no website PR in the recording' );
	assert.match( md, /## Content to preview\n- none\n/ );
	assert.match( md, /## Shipped \(last 24 h\)\n- \[factory#/ );
	assert.match( md, /- \*\*Removed URLs:\*\* not checked yet \(the nightly crawl is ci#13\)\.\n\n## In flight\n\| Lane \| State \| Next \|\n\|---\|---\|---\|\n\| Cron Manager \| /, 'Removed URLs closes Shipped; the table follows' );
	assert.equal( ( md.match( /^\| (Cron Manager|3D viewer, PDF invoices, Activity log|Website|Factory) \|/gm ) || [] ).length, 4, 'a row per lane, also when a lane has nothing open' );
	assert.match( md, /\*\*Going well:\*\* \d+ PR\(s\) merged in the last 24 h; contact form open\.\n\*\*Not so well:\*\*\n- factory: agent-selftest failed on main \(\[run\]\(https:\/\/github\.com\/Performant-Web\/factory\/actions\/runs\/\d+\)\)/ );
	assert.doesNotMatch( md, /`main` green in every repo/, 'not claimed on a day main failed' );
	assert.match( md, /<!-- digest date=2026-12-11 -->$/ );
	const facts = factsMarkdown( f );
	assert.match( facts, /No new forum threads: no drafts\./ );
	assert.match( facts, /Waiting for Mike: 5 PR\(s\), 5 needs-human issue\(s\)/ );
} );

test( 'collect: a quiet morning posts itself; a feed failure is reported, not fatal; topic texts are fetched for the model', async () => {
	// Nothing waiting: the open PRs approved, no needs-human, no asks, no alarms.
	const quietApi = fakeApi( {
		'^repos/Performant-Web/factory/pulls\\?state=open': [],
		'^repos/Performant-Web/performant-cron-manager/pulls\\?state=open': [],
		'^repos/Performant-Web/factory/issues\\?state=open&labels=needs-human': [],
		'^repos/Performant-Web/factory/issues\\?state=open&labels=alarm': [],
		'^repos/Performant-Web/factory/issues/comments\\?since=': [],
	} );
	const quiet = await collect( { api: quietApi, fetchText: fakeFetch( { ...FEEDS, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ) } ), now: NOW } );
	assert.deepEqual( decide( quiet ), { work: false, reasons: [] } );
	assert.match( digestMarkdown( quiet ), /\*\*Alarms:\*\* none open\.\n\n## Needs you\n- none\n\n## Numbers \(last 24 h\)\n(- [^\n]+\n){7}\n\*\*Forum:\*\* none new\.\n/ );

	// A thread in the window (the clock moved to 12-10), a broken feed, a topic page.
	const topicDir = new URL( './fixtures/', import.meta.url ).pathname + '../../' + 'node_modules/.tmp-digest-topics';
	const { mkdirSync, existsSync, readFileSync: read } = await import( 'node:fs' );
	mkdirSync( topicDir, { recursive: true } );
	const link = 'https://wordpress.org/support/topic/handover-webhook-stores-full-wc_order-in-cron-causing-fatal-error/';
	const fetchText = fakeFetch( { ...FEEDS, [ RULES.feeds[ 0 ].url ]: undefined, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ), [ link ]: '<div class="bbp-reply-content"><p>Our handover webhook stores the full order.</p></div></div>' } );
	const f = await collect( { api: quietApi, fetchText: async ( u, i ) => { if ( u === RULES.feeds[ 0 ].url ) { throw new Error( '503' ); } return fetchText( u, i ); }, now: Date.parse( '2026-12-10T12:41:00Z' ), topicDir } );
	assert.deepEqual( f.forum.map( ( t ) => t.title ), [ 'Handover webhook stores full WC_Order in cron, causing fatal error' ] );
	assert.ok( f.forum[ 0 ].file && existsSync( f.forum[ 0 ].file ) );
	assert.match( read( f.forum[ 0 ].file, 'utf8' ), /Our handover webhook stores the full order\./ );
	assert.deepEqual( f.errors, [ 'feed WP Crontrol: 503' ] );
	assert.deepEqual( decide( f ), { work: true, reasons: [ '1 new forum thread(s)' ] } );
	assert.match( factsMarkdown( f ), /Forum threads \(1\); draft for at most 2/ );
	const md = digestMarkdown( f, { summary: 'Nothing needs you.\nOne new cron thread.\n', drafts: [ { link, reply: 'Hi,\nCheck WP_CRON.' } ] } );
	// A summary the model sends anyway is not printed: the brief is facts (factory#328, 12-12).
	assert.doesNotMatch( md, /Nothing needs you|One new cron thread/ );
	assert.match( md, /^# Today — Thursday 2026-12-10\n\n_Rewritten[^\n]*\n\n\*\*Alarms:\*\* none open\.\n\n## Needs you/ );
	assert.match( md, /\*\*Forum:\*\*\n- \[Handover webhook[^\]]*\]\(https:\/\/wordpress\.org\/support\/topic\/handover[^)]*\) \(Topic tag: cron\)\n\n {2}Draft reply:\n\n {2}> Hi,\n {2}> Check WP_CRON\./ );
	assert.match( md, /\*\*Could not read:\*\* feed WP Crontrol: 503/ );
} );

test( 'compose: the last json block; a bad answer leaves the digest without the model\'s part', () => {
	assert.deepEqual( parseModel( 'thinking\n```json\n{"summary":"a\\nb\\nc\\nd","drafts":[{"link":"L","reply":"R"},{"bad":1}]}\n```\n' ), { summary: 'a\nb\nc', drafts: [ { link: 'L', reply: 'R' } ] } );
	assert.equal( parseModel( 'no block' ).error, 'no json block' );
	assert.match( parseModel( '```json\n{oops}\n```' ).error, /^bad json/ );
} );

// digest.yml: schedule + dispatch only; the model after the gate, only when
// it found work, with Read/Grep/Glob and no GitHub token; writes only in
// gather (factory) and post (factory issues).
const yml = readFileSync( new URL( '../.github/workflows/digest.yml', import.meta.url ), 'utf8' );
const job = ( id ) => {
	const at = yml.indexOf( `\n  ${ id }:\n` );
	assert.ok( at >= 0, `a job ${ id }` );
	const rest = yml.slice( at + 1 );
	const next = rest.slice( 1 ).search( /\n {2}[A-Za-z0-9_-]+:\n/ );
	return next < 0 ? rest : rest.slice( 0, next + 2 );
};

test( 'digest.yml: the gate first and alone on a quiet day; the model reads only; one write job after it', () => {
	const on = yml.slice( yml.search( /^on:$/m ), yml.search( /^permissions:/m ) );
	assert.match( on, /^ {2}schedule:$/m );
	assert.match( on, /^ {2}workflow_dispatch:$/m );
	assert.doesNotMatch( on, /pull_request|workflow_run|issue_comment|issues:|push:/ );
	assert.match( yml, /^permissions: \{\}$/m );
	const gather = job( 'gather' );
	assert.match( gather, /run: node ops\/digest-gate\.mjs/ );
	assert.doesNotMatch( gather, /CLAUDE_CODE_OAUTH_TOKEN|run\.sh|setup\.sh/ );
	assert.match( gather, /if: steps\.gate\.outputs\.slot == 'true' && steps\.gate\.outputs\.work != 'true'\n\s+name: Post the digest \(no model needed\)/ );
	assert.match( gather, /if: steps\.gate\.outputs\.slot == 'true'\n\s+name: Refresh STATUS\.md/, 'the DST twin touches nothing' );
	assert.deepEqual( [ ...on.matchAll( /cron: "([^"]+)"/g ) ].map( ( m ) => m[ 1 ] ).sort(), [ '38 12 * * *', '38 13 * * *' ], '08:38 Toronto in both DST states' );
	// The scheduler Worker dispatches both slots with no inputs: force must default to false,
	// or the gate is skipped and the brief posts twice a day.
	assert.match( on, /force:\n(?: {8}.*\n)*? {8}default: false\n/ );
	assert.doesNotMatch( on, /default: true/ );
	const draft = job( 'draft' );
	assert.match( draft, /^ {4}if: needs\.gather\.outputs\.work == 'true'$/m );
	assert.match( draft, /AGENT_MODEL: claude-sonnet-5-5/ );
	assert.match( draft, /run\.sh "\$RUNNER_TEMP\/prompt\.md" \d+ "Read,Grep,Glob" / );
	assert.doesNotMatch( draft, /GH_TOKEN|permission-issues: write|permission-contents: write/, 'the model has no GitHub token at all' );
	assert.match( draft, /cat _factory\/prompts\/daily-digest\.md/ );
	const post = job( 'post' );
	assert.match( post, /needs: \[gather, draft\]/ );
	assert.match( post, /node ops\/digest-compose\.mjs/ );
	assert.doesNotMatch( post, /CLAUDE_CODE_OAUTH_TOKEN|run\.sh|permission-contents/ );
	for ( const j of [ gather, post ] ) {
		assert.match( j, /repositories: factory/ );
		// The pinned "Today" issue (Mike, 12-12): rewritten and pinged, never a comment thread.
		assert.match( j, /ops\/brief-post\.sh / );
		assert.doesNotMatch( j, /gh issue comment/ );
	}
	const post_sh = readFileSync( new URL( './brief-post.sh', import.meta.url ), 'utf8' );
	assert.match( post_sh, /title="Factory \$\{BASH_REMATCH\[3\]\}\/\$\{BASH_REMATCH\[2\]\}\/\$\{BASH_REMATCH\[1\]\}"\ngh issue edit "\$\{ref#\*#\}" -R "\$\{ref%#\*\}" --title "\$title" --body-file "\$1"\ngh issue comment "\$\{ref#\*#\}" -R "\$\{ref%#\*\}" --body "Brief for \$2 ready\."/ );
	assert.match( RULES.brief, /^Performant-Web\/factory#\d+$/ );
	assert.equal( ( yml.match( /zizmor: ignore\[github-app\]/g ) || [] ).length, 1, 'one org-wide token, read-only, with its reason' );
} );

test( 'the 08:38 Toronto slot: 13:38 UTC in winter, 12:38 in summer; the twin cron does nothing; the recording time is not a slot', () => {
	assert.equal( isSlot( Date.parse( '2026-12-12T13:38:00Z' ) ), true );
	assert.equal( isSlot( Date.parse( '2026-12-12T12:38:00Z' ) ), false );
	assert.equal( isSlot( Date.parse( '2026-07-14T12:38:00Z' ) ), true );
	assert.equal( isSlot( Date.parse( '2026-07-14T13:38:00Z' ) ), false );
	assert.equal( isSlot( NOW ), false );
} );

test( 'content to preview: the Cloudflare bot\'s Preview link and the PR body\'s first line', async () => {
	const comments = fx( 'website-pr-comments' );
	assert.equal( previewOf( comments ), 'https://ccf52b0b-performant-website.example.workers.dev' );
	assert.equal( previewOf( [ comments[ 1 ] ] ), null, 'a person\'s comment is never a preview' );
	assert.equal( previewOf( [ { user: { login: 'someone' }, body: comments[ 0 ].body } ] ), null, 'only the Cloudflare bot' );
	assert.equal( firstLine( '<!-- note -->\n\n## What\n\nThe screenshots in [/guides/x](https://performantweb.com/guides/x) looked **fuzzy**.\n\nMore.' ), 'The screenshots in /guides/x looked fuzzy.' );
	assert.equal( firstLine( 'x'.repeat( 200 ) ).length, 140 );
	assert.equal( firstLine( null ), '' );
	const pr = { number: 106, state: 'open', draft: false, title: 'Past-due guide: retina screenshots', html_url: 'https://github.com/Performant-Web/website/pull/106', body: 'The screenshots looked fuzzy on retina screens.\n\n## What changed', labels: [] };
	const api = fakeApi( {
		'^repos/Performant-Web/website/pulls\\?state=open': [ pr, { ...pr, number: 107, draft: true } ],
		'^repos/Performant-Web/website/issues/106/comments': comments,
		'^repos/Performant-Web/website/issues/107/comments': comments,
	} );
	const f = await collect( { api, fetchText: fakeFetch( { ...FEEDS, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ) } ), now: NOW } );
	assert.deepEqual( f.previews, [ { repo: 'Performant-Web/website', number: 106, title: pr.title, url: pr.html_url, preview: 'https://ccf52b0b-performant-website.example.workers.dev', line: 'The screenshots looked fuzzy on retina screens.' } ], 'drafts are not previewed' );
	const md = digestMarkdown( f );
	assert.match( md, /## Content to preview\n- \[website#106\]\(https:\/\/github\.com\/Performant-Web\/website\/pull\/106\) Past-due guide: retina screenshots: \[preview\]\(https:\/\/ccf52b0b-performant-website\.example\.workers\.dev\) · The screenshots looked fuzzy on retina screens\./ );
	assert.ok( md.indexOf( '## Needs you' ) < md.indexOf( '## Content to preview' ) && md.indexOf( '## Content to preview' ) < md.indexOf( '**Request indexing' ) && md.indexOf( '**Request indexing' ) < md.indexOf( '## Shipped' ) );
	// The website's open PR is in its lane; the draft is not counted.
	assert.match( md, /^\| Website \| 1 open PR\(s\): \[website#106\]\(https:\/\/github\.com\/Performant-Web\/website\/pull\/106\) \| nothing queued \|$/m );
} );

test( 'request indexing: lastmod on or after the window\'s date, URLs without lastmod never; Shipped caps at maxShipped', () => {
	const xml = '<urlset><url><loc>https://x.test/</loc></url><url><loc>https://x.test/a</loc><lastmod>2026-12-10</lastmod></url><url><loc> https://x.test/b </loc><lastmod>2026-12-11T05:00:00+00:00</lastmod></url><url><loc>https://x.test/c</loc><lastmod>2026-12-09</lastmod></url></urlset>';
	assert.deepEqual( sitemapUpdates( xml, { sinceDate: '2026-12-10' } ), [ { loc: 'https://x.test/a', lastmod: '2026-12-10' }, { loc: 'https://x.test/b', lastmod: '2026-12-11' } ] );
	assert.deepEqual( sitemapUpdates( xml, { sinceDate: '2026-12-12' } ), [] );
	const many = Array.from( { length: RULES.maxShipped + 3 }, ( _, i ) => ( { repo: 'Performant-Web/factory', number: i + 1, title: `PR ${ i + 1 }`, url: `https://github.com/Performant-Web/factory/pull/${ i + 1 }` } ) );
	const f = { date: '2026-12-12', windowHours: 24, alarms: [], waitingMike: [], needsHuman: [], forMike: [], p0: [], forum: [], previews: [], indexing: [], merged: many, failedMain: [], agentRuns: { count: 0, costUsd: 0, blocked: [] }, contact: { ok: true }, waitingLead: 0, usageAlert: null, trialApprovals: [], ideas: [], errors: [] };
	const md = digestMarkdown( f );
	assert.equal( ( md.match( /^- \[factory#\d+\]/gm ) || [] ).length, RULES.maxShipped );
	assert.match( md, /^- \+3 more$/m );
	// The pinned brief keeps every section (Mike, 12-12): "none" when empty, the forum "none new".
	assert.match( md, /\*\*Forum:\*\* none new\.\n\n## Content to preview\n- none\n\n\*\*Request indexing:\*\* none\.\n/ );
	assert.match( md, /## Traffic\nnot wired yet: the Cloudflare analytics token and site tag are For Mike on factory#328\n/ );
	assert.match( md, /## Spend and minutes\n- 0 agent run\(s\), 0\.00 effort units \(\$ of tokens at list price\); \[what broke, and the weekly rollup\]\(https:\/\/github\.com\/Performant-Web\/factory\/issues\/\d+\)\n- Scorecard: not built yet \(factory#328 step 4\)\n/ );
	// No repo with a developer workflow: the table says so, and the section stays.
	assert.match( md, /\n\*\*Developers\*\* \(times in UTC; one effort unit is \$1 of tokens at list price\):\nnone\n\n## Working \/ not\n/ );
	assert.match( md, /\*\*Going well:\*\* 11 PR\(s\) merged in the last 24 h; `main` green in every repo; contact form open\.\n\*\*Not so well:\*\* nothing broken\.\n/ );
	// Removed URLs: not checked, none, or the list.
	assert.match( digestMarkdown( { ...f, removedUrls: [] } ), /- \*\*Removed URLs:\*\* none\.\n/ );
	assert.match( digestMarkdown( { ...f, removedUrls: [ 'https://x.test/gone' ] } ), /- \*\*Removed URLs:\*\* https:\/\/x\.test\/gone\n/ );
	assert.match( digestMarkdown( { ...f, merged: [], contact: { ok: false, text: 'closed' } } ), /\*\*Going well:\*\* `main` green in every repo\.\n\*\*Not so well:\*\*\n- Contact form: closed\n/ );
} );

test( 'traffic: Cloudflare Web Analytics page loads, this week vs the week before; a failed query is reported, not fatal', async () => {
	assert.deepEqual( trafficWindows( Date.parse( '2026-12-12T13:38:00Z' ) ), { cur: [ '2026-12-05', '2026-12-11' ], prev: [ '2026-11-28', '2026-12-04' ] } );
	const answer = ( count, visits ) => ( { data: { viewer: { accounts: [ { rumPageloadEventsAdaptiveGroups: [ { count, sum: { visits } } ] } ] } } } );
	const q = rumQuery( { account: 'a'.repeat( 32 ), site: 'b'.repeat( 32 ), from: '2026-12-05', to: '2026-12-11' } );
	assert.match( q, /accountTag: "a{32}"/ );
	assert.match( q, /date_geq: "2026-12-05", date_leq: "2026-12-11", siteTag: "b{32}"/ );
	assert.doesNotMatch( q, /\$/, 'no variables, so no scalar type names to get wrong' );
	assert.throws( () => rumQuery( { account: 'x" } evil', site: 'b'.repeat( 32 ), from: '2026-12-05', to: '2026-12-11' } ), /32 hex/ );
	assert.throws( () => rumQuery( { account: 'a'.repeat( 32 ), site: 'b'.repeat( 32 ), from: 'today', to: '2026-12-11' } ), /YYYY-MM-DD/ );
	assert.deepEqual( rumViews( answer( 120, 80 ) ), { views: 120, visits: 80 } );
	assert.deepEqual( rumViews( { data: { viewer: { accounts: [ { rumPageloadEventsAdaptiveGroups: [] } ] } } } ), { views: 0, visits: 0 } );
	assert.throws( () => rumViews( { errors: [ { message: 'not authorized' } ] } ), /not authorized/ );
	assert.equal( trafficLine( { cur: { views: 120, visits: 80 }, prev: { views: 100, visits: 70 } } ), '120 page views, 80 visits in the last 7 days (the 7 before: 100 views, +20%); Cloudflare Web Analytics' );
	assert.equal( trafficLine( { cur: { views: 5, visits: 4 }, prev: { views: 0, visits: 0 } } ), '5 page views, 4 visits in the last 7 days (the 7 before: 0 views); Cloudflare Web Analytics' );
	const quietApi = fakeApi( {} );
	const fetchText = fakeFetch( { ...FEEDS, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ) } );
	const asked = [];
	const rum = async ( w ) => {
		asked.push( w );
		return w[ 0 ] === '2026-12-05' ? answer( 120, 80 ) : answer( 100, 70 );
	};
	const f = await collect( { api: quietApi, fetchText, rum, now: Date.parse( '2026-12-12T13:38:00Z' ) } );
	assert.deepEqual( asked, [ [ '2026-12-05', '2026-12-11' ], [ '2026-11-28', '2026-12-04' ] ] );
	assert.match( digestMarkdown( f ), /## Traffic\n120 page views, 80 visits in the last 7 days \(the 7 before: 100 views, \+20%\)/ );
	const g = await collect( { api: quietApi, fetchText, rum: async () => ( { errors: [ { message: 'bad token' } ] } ), now: Date.parse( '2026-12-12T13:38:00Z' ) } );
	assert.equal( g.traffic, null );
	assert.ok( g.errors.includes( 'traffic: bad token' ) );
} );

test( 'in flight: a row per lane in rules order; counts, the first three PRs, the next ready issue; unlaned repos under Other', () => {
	const O = 'Performant-Web';
	const pr = ( repo, n ) => ( { number: n, url: `https://github.com/${ O }/${ repo }/pull/${ n }` } );
	const issue = ( repo, n, title ) => ( { number: n, title, url: `https://github.com/${ O }/${ repo }/issues/${ n }` } );
	const lanes = [ { name: 'Cron Manager', repos: [ `${ O }/performant-cron-manager` ] }, { name: 'Factory', repos: [ `${ O }/factory`, `${ O }/ci` ] }, { name: 'Website', repos: [ `${ O }/website` ] } ];
	const rows = inFlightRows( [
		{ repo: `${ O }/performant-cron-manager`, prs: [ 138, 139, 140, 141 ].map( ( n ) => pr( 'performant-cron-manager', n ) ), ready: [ issue( 'performant-cron-manager', 120, 'F5: lists | clean-up' ), issue( 'performant-cron-manager', 121, 'F7' ) ], working: 2 },
		{ repo: `${ O }/factory`, prs: [ pr( 'factory', 357 ) ], ready: [], working: 0 },
		{ repo: `${ O }/ci`, prs: [ pr( 'ci', 11 ) ], ready: [ issue( 'ci', 9, 'Scorecard' ) ], working: 0 },
		{ repo: `${ O }/sitesignals`, prs: [ pr( 'sitesignals', 2 ) ], ready: [], working: 0 },
		{ repo: `${ O }/.github`, prs: [], ready: [], working: 0 },
	], lanes );
	assert.deepEqual( rows, [
		{ lane: 'Cron Manager', state: `4 open PR(s): [performant-cron-manager#138](https://github.com/${ O }/performant-cron-manager/pull/138), [performant-cron-manager#139](https://github.com/${ O }/performant-cron-manager/pull/139), [performant-cron-manager#140](https://github.com/${ O }/performant-cron-manager/pull/140) +1 more; 2 issue(s) being worked on; 2 issue(s) ready`, next: `[performant-cron-manager#120](https://github.com/${ O }/performant-cron-manager/issues/120) F5: lists / clean-up` },
		{ lane: 'Factory', state: `2 open PR(s): [factory#357](https://github.com/${ O }/factory/pull/357), [ci#11](https://github.com/${ O }/ci/pull/11); 1 issue(s) ready`, next: `[ci#9](https://github.com/${ O }/ci/issues/9) Scorecard` },
		{ lane: 'Website', state: 'nothing open', next: 'nothing queued' },
		{ lane: 'Other (sitesignals)', state: `1 open PR(s): [sitesignals#2](https://github.com/${ O }/sitesignals/pull/2)`, next: 'nothing queued' },
	] );
	// The rules name every lane's repos in full, so a renamed repo is noticed here.
	assert.ok( RULES.lanes.every( ( l ) => l.name && l.repos.length && l.repos.every( ( r ) => /^Performant-Web\/[\w.-]+$/.test( r ) ) ) );
	assert.match( RULES.brief, /^Performant-Web\/factory#358$/ );
} );

test( 'asks: one about a pull request leaves the brief when that pull request is merged or closed', async () => {
	const issue = 'https://api.github.com/repos/Performant-Web/factory/issues/313';
	const ask = { user: { login: 'Mike-pw' }, body: 'IDE: built.\n\n**For Mike:** https://github.com/Performant-Web/ci/pull/3: approve, or say what to change.', created_at: '2026-12-11T10:00:00Z', html_url: 'https://github.com/Performant-Web/factory/issues/313#issuecomment-1', issue_url: issue };
	const run = async ( state ) => {
		const api = fakeApi( {
			'^repos/Performant-Web/factory/issues/comments\\?since=': [ ask ],
			'^repos/Performant-Web/factory/issues\\?state=open&per_page': [ { url: issue } ],
			'^repos/Performant-Web/ci/pulls/3$': { state },
		} );
		const f = await collect( { api, fetchText: fakeFetch( { ...FEEDS, [ RULES.contact ]: JSON.stringify( fx( 'contact' ) ) } ), now: NOW } );
		assert.ok( api.log.includes( 'repos/Performant-Web/ci/pulls/3' ), 'the pull request the ask names is looked up' );
		return f.forMike.map( ( a ) => a.url );
	};
	assert.deepEqual( await run( 'open' ), [ ask.html_url ] );
	assert.deepEqual( await run( 'closed' ), [] );
} );

// factory#386: the brief carries each developer repo's queue and last runs,
// so the task that renders Mike's doc needs no access to those repos.
test( 'developers: the last three runs with their issue and effort; a run that left no comment found nothing to do', () => {
	const run = ( id, at, conclusion = 'success' ) => ( { id, created_at: at, conclusion, status: 'completed', html_url: `https://github.com/o/r/actions/runs/${ id }` } );
	const comments = [
		{ html_url: 'https://github.com/o/r/issues/4#issuecomment-1', body: 'Agent run started: https://github.com/o/r/actions/runs/30' },
		{ html_url: 'https://github.com/o/r/issues/4#issuecomment-2', created_at: '2026-12-13T13:28:00Z', body: '### Agent run report\n\nRun: https://github.com/o/r/actions/runs/30\n\n<!-- agent-run {"outcome":"success","cost_usd":0.24} -->' },
		{ html_url: 'https://github.com/o/r/issues/7#issuecomment-3', body: 'Agent follow-up 2 of 4 started: https://github.com/o/r/actions/runs/20 (CI finished on #9)' },
		{ html_url: 'https://github.com/o/r/issues/8#issuecomment-4', body: 'Someone mentions https://github.com/o/r/actions/runs/10 in passing' },
	];
	const runs = developerRuns( [ run( 30, '2026-12-13T13:26:00Z' ), run( 20, '2026-12-13T12:56:00Z', 'failure' ), run( 10, '2026-12-13T12:26:00Z' ), run( 5, '2026-12-13T11:56:00Z' ) ], comments );
	assert.deepEqual( runs.map( ( r ) => [ r.issue, r.units, r.conclusion ] ), [ [ 4, 0.24, 'success' ], [ 7, null, 'failure' ], [ null, null, 'success' ] ] );

	const [ row ] = developerRows( [ { repo: 'o/r', ready: 5, working: 1, agentPrs: 3, runs } ], Date.parse( '2026-12-13T16:30:00Z' ) );
	assert.deepEqual( { ...row, runs: undefined }, { repo: 'r', ready: 5, working: 1, prs: 3, last: '3 h ago', runs: undefined } );
	assert.equal( row.runs, '[13:26](https://github.com/o/r/actions/runs/30) #4 (0.24 units) · [12:56](https://github.com/o/r/actions/runs/20) #7 **failure** · [12:26](https://github.com/o/r/actions/runs/10) nothing to do' );
	assert.equal( developerRows( [ { repo: 'o/r', ready: 0, working: 0, agentPrs: 0, runs: [] } ], 0 )[ 0 ].last, 'never' );
} );

test( 'collect: a repo with a developer workflow gets a Developers row, one without is only named as read', async () => {
	const NOW = Date.parse( '2026-12-13T13:40:00Z' );
	const api = async ( path, { allow404 = false } = {} ) => {
		if ( path.startsWith( 'orgs/' ) ) {
			return [ { full_name: 'o/plugin', default_branch: 'main' }, { full_name: 'o/docs', default_branch: 'main' } ];
		}
		if ( path.includes( 'workflows/developer.yml/runs' ) ) {
			if ( path.includes( 'o/docs' ) ) {
				assert.ok( allow404, 'a repo without the workflow must not be an error' );
				return null;
			}
			return { workflow_runs: [ { id: 30, created_at: '2026-12-13T13:26:00Z', conclusion: 'success', status: 'completed', html_url: 'https://github.com/o/plugin/actions/runs/30' } ] };
		}
		if ( path.includes( 'o/plugin/pulls?state=open' ) ) {
			return [ { number: 9, html_url: 'u9', draft: false, labels: [], head: { ref: 'agent/4-recorder' } }, { number: 10, html_url: 'u10', draft: false, labels: [], head: { ref: 'dependabot/npm/x' } } ];
		}
		if ( path.includes( 'o/plugin/issues?state=open&labels=ready' ) ) {
			return [ { number: 4, title: 'a', html_url: 'i4', labels: [ { name: 'ready' }, { name: 'agent-working' } ] }, { number: 5, title: 'b', html_url: 'i5', labels: [ { name: 'ready' } ] } ];
		}
		if ( path.includes( 'o/plugin/issues/comments' ) ) {
			return [ { html_url: 'https://github.com/o/plugin/issues/4#issuecomment-1', created_at: '2026-12-13T13:26:30Z', body: 'Agent run started: https://github.com/o/plugin/actions/runs/30' } ];
		}
		return path.includes( 'actions/runs?' ) ? { workflow_runs: [] } : [];
	};
	const f = await collect( { api, fetchText: async () => '{}', now: NOW, rules: { ...RULES, feeds: [], contentRepo: '', sitemap: '' }, org: 'o' } );
	assert.deepEqual( f.repos, [ 'plugin', 'docs' ] );
	assert.equal( f.developers.length, 1 );
	assert.deepEqual( { ...f.developers[ 0 ], runs: f.developers[ 0 ].runs.length }, { repo: 'o/plugin', ready: 1, working: 1, agentPrs: 1, runs: 1 } );
	assert.deepEqual( f.errors, [] );
	const md = digestMarkdown( f );
	assert.match( md, /\| Repo \| Ready \| Being worked on \| Open agent PRs \| Last run \| Last 3 runs \|\n\|---\|---\|---\|---\|---\|---\|\n\| plugin \| 1 \| 1 \| 1 \| under 1 h ago \| \[13:26\]\(https:\/\/github\.com\/o\/plugin\/actions\/runs\/30\) #4 \|\n/ );
	assert.match( md, /\n_Repos read \(2\): plugin, docs\._\n\n<!-- digest date=2026-12-13 -->$/ );
} );
