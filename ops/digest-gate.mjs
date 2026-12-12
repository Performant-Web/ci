// The daily digest's script gate (factory#328 step 2: "AI only for judgement").
// Gathers every fact the digest reports, across the org, with no model:
// merged PRs, what waits for Mike and for the lead, failed runs on main, the
// agents' run reports and their cost, open alarms, new ideas and p0 issues,
// open **For Mike:** asks, trial approvals, the contact form's health, the
// Actions-usage alert, and new wordpress.org forum threads (their topic pages
// fetched as text for the model to read). It also refreshes STATUS.md: the
// "Last updated" line and the In flight rows whose PRs have merged.
//
// Then it decides: new forum threads to answer, or anything waiting, and the
// model drafts the replies and a 3-line summary (digest.yml's second job);
// otherwise this script posts the digest itself and the model never starts.
//
// The digest is Mike's whole morning brief (12-12), in this order: Alarms ·
// Needs you · Forum replies to post · Content to preview · Request indexing ·
// Shipped · Broken · Traffic (once search-console-mcp is live; omitted until
// then) · Spend. Empty sections that need no action are omitted. It lands at
// 08:38 Toronto (isSlot): two UTC crons, one of which is that hour.
//
// Pure functions first, I/O in collect() and main(); digest-gate.test.mjs
// replays recorded API responses and feeds (ops/fixtures/).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeApi } from './alarms.mjs';

export const RULES = JSON.parse( readFileSync( new URL( './digest.rules.json', import.meta.url ), 'utf8' ) );

const label = ( x, name ) => ( x.labels || [] ).some( ( l ) => ( l.name ?? l ) === name );
// The highest risk label wins when the labeler left more than one.
const risk = ( x ) => [ 'risk:high', 'risk:medium', 'risk:low' ].find( ( r ) => label( x, r ) ) || null;
const short = ( repo ) => repo.split( '/' )[ 1 ];
const hoursAgo = ( iso, now ) => Math.round( ( now - Date.parse( iso ) ) / 36e5 );

// Toronto's calendar date and weekday for a moment.
export function toronto( now ) {
	const parts = new Intl.DateTimeFormat( 'en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false } ).formatToParts( new Date( now ) );
	const get = ( t ) => parts.find( ( p ) => p.type === t )?.value;
	return { date: `${ get( 'year' ) }-${ get( 'month' ) }-${ get( 'day' ) }`, weekday: get( 'weekday' ), time: `${ get( 'hour' ) }:${ get( 'minute' ) }` };
}

// Whether this run is the 08:38 Toronto slot (digest.yml has a 12:38 and a
// 13:38 UTC cron; the other one is the DST twin and does nothing).
export function isSlot( now, hour = RULES.slotHour ) {
	return Number( toronto( now ).time.split( ':' )[ 0 ] ) === hour;
}

// The window: the last 24 h, or 72 on Mondays (the weekend's threads).
export function windowHours( now ) {
	return toronto( now ).weekday === 'Mon' ? 72 : 24;
}

export function mergedSince( pulls, since ) {
	return pulls.filter( ( p ) => p.merged_at && Date.parse( p.merged_at ) >= since ).map( ( p ) => ( { number: p.number, title: p.title, url: p.html_url, author: p.user?.login, merged_at: p.merged_at } ) );
}

// Open, non-draft PRs: who they wait for. High without mike-approved waits
// for Mike (except the release watch's wp-release/ bumps, which the gate rates
// low); medium or unlabelled without an approval waits for the lead (a count:
// the per-PR review handles them). needs-human anywhere waits for Mike.
export function waiting( pulls ) {
	const open = pulls.filter( ( p ) => p.state === 'open' && ! p.draft );
	const mike = [];
	let lead = 0;
	for ( const p of open ) {
		const r = risk( p );
		const item = { number: p.number, title: p.title, url: p.html_url, author: p.user?.login, labels: ( p.labels || [] ).map( ( l ) => l.name ) };
		if ( label( p, 'needs-human' ) ) {
			mike.push( { ...item, why: 'needs-human' } );
		} else if ( r === 'risk:high' && ! label( p, 'mike-approved' ) ) {
			if ( ! /^wp-release\//.test( p.head?.ref || '' ) ) {
				mike.push( { ...item, why: 'high: mike-approved' } );
			}
		} else if ( ( r === 'risk:medium' || r === null ) && ! label( p, 'lead-approved' ) && ! label( p, 'mike-approved' ) ) {
			lead++;
		}
	}
	return { mike, lead };
}

// Failed runs on the default branch in the window; the gate workflows don't count.
export function failedRuns( runs, { since, skip = RULES.skipWorkflows } ) {
	// Dependabot's own update runs (event "dynamic") are not CI of main.
	return runs.filter( ( r ) => r.conclusion === 'failure' && Date.parse( r.created_at ) >= since && ! skip.includes( r.name ) && r.event !== 'dynamic' ).map( ( r ) => ( { name: r.name, url: r.html_url, created_at: r.created_at, sha: ( r.head_sha || '' ).slice( 0, 7 ) } ) );
}

// The agents' run reports: issue comments carrying <!-- agent-run {...} -->.
export function agentRuns( comments, since ) {
	const runs = [];
	for ( const c of comments ) {
		if ( Date.parse( c.created_at ) < since ) {
			continue;
		}
		const m = /<!--\s*agent-run\s+(\{[\s\S]*?\})\s*-->/.exec( c.body || '' );
		if ( ! m ) {
			continue;
		}
		let data = {};
		try {
			data = JSON.parse( m[ 1 ] );
		} catch {
			data = {};
		}
		runs.push( { url: c.html_url, cost: Number( data.cost_usd ?? data.cost ?? 0 ) || 0, repo: data.repo || null, issue: data.issue || null, outcome: data.subtype || data.outcome || null } );
	}
	const blocked = comments.filter( ( c ) => Date.parse( c.created_at ) >= since && /^Agent run did not finish|^Cloud agent:.*\b(blocked|can'?t finish|stopp)/im.test( c.body || '' ) ).map( ( c ) => c.html_url );
	return { count: runs.length, costUsd: Math.round( runs.reduce( ( n, r ) => n + r.cost, 0 ) * 100 ) / 100, runs, blocked };
}

// Open **For Mike:** asks (#308): the ask's first line, unless Mike answered
// later on the same thread, or the thread is closed. The IDE agent posts
// through Mike's account, so a comment of his that starts with the IDE marker
// is the agent's, not an answer.
export function forMikeAsks( comments, { approvers = RULES.approvers, openUrls = null, ideMarker = RULES.ideMarker } = {} ) {
	const byThread = new Map();
	for ( const c of comments ) {
		const list = byThread.get( c.issue_url ) || [];
		list.push( c );
		byThread.set( c.issue_url, list );
	}
	const asks = [];
	for ( const [ issueUrl, list ] of byThread ) {
		if ( openUrls && ! openUrls.has( issueUrl ) ) {
			continue;
		}
		list.sort( ( a, b ) => Date.parse( a.created_at ) - Date.parse( b.created_at ) );
		for ( const c of list ) {
			const at = ( c.body || '' ).indexOf( '**For Mike:**' );
			if ( at < 0 ) {
				continue;
			}
			const isAgent = ( d ) => ( d.body || '' ).trimStart().startsWith( ideMarker ) || ( d.body || '' ).includes( '**For Mike:**' );
			const answered = list.some( ( d ) => approvers.includes( d.user?.login ) && ! isAgent( d ) && Date.parse( d.created_at ) > Date.parse( c.created_at ) );
			if ( answered ) {
				continue;
			}
			const line = ( c.body.slice( at + 13 ).split( '\n' ).map( ( s ) => s.trim() ).filter( Boolean )[ 0 ] || '' ).replace( /^\d+\.\s*/, '' ).slice( 0, 160 );
			asks.push( { url: c.html_url, line, at: c.created_at } );
		}
	}
	return asks;
}

export function trialApprovals( comments, { since, until = RULES.trialUntil, now } ) {
	if ( now > Date.parse( `${ until }T23:59:59Z` ) ) {
		return [];
	}
	return comments.filter( ( c ) => Date.parse( c.created_at ) >= since && /^Trial approval:/m.test( c.body || '' ) ).map( ( c ) => ( { url: c.html_url, line: ( /^Trial approval:(.*)$/m.exec( c.body )?.[ 1 ] || '' ).trim().slice( 0, 160 ) } ) );
}

// The contact form's health from { enabled, brevo }.
export function contactHealth( json ) {
	if ( ! json || typeof json !== 'object' ) {
		return { ok: false, text: 'the health check did not answer' };
	}
	if ( json.enabled === false ) {
		return { ok: false, text: 'the form is closed (a contact setting is missing)' };
	}
	if ( json.brevo !== 'ok' ) {
		const why = { rejected: 'Brevo refused the API key: make a new one', 'no-key': 'no Brevo key is set', unavailable: 'Brevo is unreachable' }[ json.brevo ] || `brevo is "${ json.brevo }"`;
		return { ok: false, text: `the form is open but ${ why }` };
	}
	return { ok: true, text: 'open, Brevo ok' };
}

// The newest <!-- usage-alert --> comment in the window, if any.
export function usageAlert( comments, since ) {
	const hits = comments.filter( ( c ) => Date.parse( c.created_at ) >= since && /<!--\s*usage-alert/.test( c.body || '' ) );
	const c = hits[ hits.length - 1 ];
	if ( ! c ) {
		return null;
	}
	const line = ( c.body.split( '\n' ).map( ( s ) => s.trim() ).find( ( s ) => s.startsWith( '- ' ) ) || '' ).replace( /^- /, '' ).replace( /\*\*/g, '' ).slice( 0, 200 );
	return { url: c.html_url, line };
}

const decode = ( s ) => s.replace( /<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1' ).replace( /&#(\d+);/g, ( _, n ) => String.fromCodePoint( n ) ).replace( /&amp;/g, '&' ).replace( /&lt;/g, '<' ).replace( /&gt;/g, '>' ).replace( /&quot;/g, '"' ).replace( /&#8217;|&rsquo;/g, '’' ).trim();

// New threads in one RSS feed: in the window, not a reply, matching the
// feed's title filter when it has one.
export function forumItems( xml, { feed, since } ) {
	const out = [];
	const re = feed.titleMatch ? new RegExp( feed.titleMatch, 'i' ) : null;
	for ( const m of String( xml ).matchAll( /<item>([\s\S]*?)<\/item>/g ) ) {
		const item = m[ 1 ];
		const pick = ( tag ) => decode( ( new RegExp( `<${ tag }>([\\s\\S]*?)</${ tag }>` ).exec( item ) || [] )[ 1 ] || '' );
		const title = pick( 'title' );
		const link = pick( 'link' );
		const date = Date.parse( pick( 'pubDate' ) );
		if ( ! title || ! link || Number.isNaN( date ) || date < since ) {
			continue;
		}
		if ( /^Reply To:/i.test( title ) ) {
			continue;
		}
		if ( re && ! re.test( title ) ) {
			continue;
		}
		out.push( { feed: feed.name, ours: feed.ours !== false, title, link, pubDate: new Date( date ).toISOString() } );
	}
	return out;
}

// A topic page as plain text for the model: the posts only, tags stripped.
export function topicText( html ) {
	const body = String( html ).replace( /<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '' );
	const posts = [ ...body.matchAll( /<div class="bbp-reply-content">([\s\S]*?)<\/div>\s*<\/div>/g ) ].map( ( m ) => m[ 1 ] );
	const src = posts.length ? posts.join( '\n\n---\n\n' ) : body;
	return decode( src.replace( /<br\s*\/?>|<\/p>|<\/li>/gi, '\n' ).replace( /<[^>]+>/g, '' ) ).replace( /\n{3,}/g, '\n\n' ).slice( 0, 12000 );
}

// STATUS.md: the "Last updated" line, and In flight rows whose every
// referenced number is closed or merged go. `closed(ref)` answers for a ref
// { repo, number }; refs it cannot resolve keep the row.
export function refsOf( text, aliases = RULES.aliases, home = RULES.home ) {
	const refs = [];
	for ( const m of text.matchAll( /(?:\b([a-z]+))?#(\d+)\b/g ) ) {
		const alias = m[ 1 ];
		if ( alias && ! aliases[ alias ] ) {
			continue;
		}
		refs.push( { repo: alias ? aliases[ alias ] : home, number: Number( m[ 2 ] ) } );
	}
	return refs;
}

export function statusUpdate( md, { stamp, closed } ) {
	let out = md.replace( /^\*\*Last updated:\*\* .*$/m, `**Last updated:** ${ stamp }` );
	const start = out.indexOf( '\n## In flight' );
	if ( start < 0 ) {
		return { text: out, dropped: [] };
	}
	const end = out.indexOf( '\n## ', start + 1 );
	const section = out.slice( start, end < 0 ? undefined : end );
	const dropped = [];
	const kept = section.split( '\n' ).filter( ( line ) => {
		if ( ! /^\| .* \|$/.test( line ) || /^\| (Who|---) /.test( line ) ) {
			return true;
		}
		const refs = refsOf( line );
		if ( ! refs.length ) {
			return true;
		}
		const states = refs.map( closed );
		if ( states.every( ( s ) => s === true ) ) {
			dropped.push( line );
			return false;
		}
		return true;
	} ).join( '\n' );
	out = out.slice( 0, start ) + kept + ( end < 0 ? '' : out.slice( end ) );
	return { text: out, dropped };
}

// Whether the model has anything to do: forum threads to draft, or waiting
// items that deserve a 3-line summary. Otherwise the digest posts itself.
// The Cloudflare build bot's comment on a PR carries the preview link:
// <td><a href="https://<id>-<worker>.<account>.workers.dev">Preview</a></td>.
export function previewOf( comments ) {
	for ( const c of comments ) {
		if ( c.user?.login !== 'cloudflare-workers-and-pages[bot]' ) {
			continue;
		}
		const m = /<a href="(https:\/\/[^"]+)">Preview<\/a>/.exec( c.body || '' );
		if ( m ) {
			return m[ 1 ];
		}
	}
	return null;
}

// The first line of a PR body, as the brief's line under a preview.
export function firstLine( body, max = 140 ) {
	const line = String( body || '' ).split( '\n' ).map( ( l ) => l.trim() ).find( ( l ) => l && ! l.startsWith( '#' ) && ! l.startsWith( '<!--' ) ) || '';
	const plain = line.replace( /\[([^\]]+)\]\([^)]*\)/g, '$1' ).replace( /[*_`]/g, '' );
	return plain.length > max ? `${ plain.slice( 0, max - 1 ).trimEnd() }…` : plain;
}

// Sitemap URLs whose <lastmod> is on or after sinceDate (YYYY-MM-DD): what to
// paste into Search Console's URL inspection. A URL without lastmod never lists.
export function sitemapUpdates( xml, { sinceDate } ) {
	const out = [];
	for ( const [ , block ] of String( xml ).matchAll( /<url>([\s\S]*?)<\/url>/g ) ) {
		const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec( block )?.[ 1 ];
		const lastmod = /<lastmod>\s*(\d{4}-\d{2}-\d{2})/.exec( block )?.[ 1 ];
		if ( loc && lastmod && lastmod >= sinceDate ) {
			out.push( { loc, lastmod } );
		}
	}
	return out;
}

// Traffic (Mike, 12-12): Cloudflare Web Analytics page loads, the cookieless
// beacon real browsers run (SITE-PLAN "Analytics and privacy"), this week vs the
// week before. Search Console's clicks and queries join with search-console-mcp#1.
// Literal values, each checked, so the query declares no variable types
// (Cloudflare's schema names its scalars its own way) and nothing unchecked
// reaches the query text.
export function rumQuery( { account, site, from, to } ) {
	const hex = /^[0-9a-f]{32}$/;
	const day = /^\d{4}-\d{2}-\d{2}$/;
	if ( ! hex.test( account ) || ! hex.test( site ) ) {
		throw new Error( 'the Cloudflare account id and site tag are 32 hex characters' );
	}
	if ( ! day.test( from ) || ! day.test( to ) ) {
		throw new Error( 'dates are YYYY-MM-DD' );
	}
	return `{ viewer { accounts(filter: { accountTag: "${ account }" }) { rumPageloadEventsAdaptiveGroups(limit: 1, filter: { date_geq: "${ from }", date_leq: "${ to }", siteTag: "${ site }" }) { count sum { visits } } } } }`;
}

export function rumViews( json ) {
	if ( json?.errors?.length ) {
		throw new Error( json.errors.map( ( e ) => e.message ).join( '; ' ) );
	}
	const g = json?.data?.viewer?.accounts?.[ 0 ]?.rumPageloadEventsAdaptiveGroups?.[ 0 ];
	return { views: g?.count ?? 0, visits: g?.sum?.visits ?? 0 };
}

// [from, to] dates: the 7 days ending yesterday (Toronto), and the 7 before.
export function trafficWindows( now ) {
	const day = ( n ) => new Date( Date.parse( `${ toronto( now ).date }T12:00:00Z` ) - n * 864e5 ).toISOString().slice( 0, 10 );
	return { cur: [ day( 7 ), day( 1 ) ], prev: [ day( 14 ), day( 8 ) ] };
}

export function trafficLine( t ) {
	if ( ! t ) {
		return 'not wired yet: the Cloudflare analytics token and site tag are For Mike on factory#328';
	}
	const pct = t.prev.views ? Math.round( ( ( t.cur.views - t.prev.views ) / t.prev.views ) * 100 ) : null;
	return `${ t.cur.views } page views, ${ t.cur.visits } visits in the last 7 days (the 7 before: ${ t.prev.views } views${ pct === null ? '' : `, ${ pct >= 0 ? '+' : '' }${ pct }%` }); Cloudflare Web Analytics`;
}

export function decide( f ) {
	const waiting = f.waitingMike.length + f.needsHuman.length + f.forMike.length;
	const reasons = [];
	if ( f.forum.length ) {
		reasons.push( `${ f.forum.length } new forum thread(s)` );
	}
	if ( waiting ) {
		reasons.push( `${ waiting } item(s) waiting for Mike` );
	}
	return { work: reasons.length > 0, reasons };
}

// The digest comment's body: Mike's order (12-12), every item with its link,
// about 20 lines. Sections that would say "nothing" and need no action are
// omitted, except Needs you and Broken, whose "nothing" is the news.
export function digestMarkdown( f, model = null ) {
	const L = [];
	const link = ( x ) => `[${ x.repo ? `${ short( x.repo ) }#${ x.number }` : `#${ x.number }` }](${ x.url })`;
	const none = ( items, empty = '- none' ) => ( items.length ? items : [ empty ] );
	// The pinned "Today" issue (Mike, 12-12): every section always present, "none" when empty.
	L.push( `**Today, ${ f.date }** (the last ${ f.windowHours } h)`, '' );
	if ( model?.summary ) {
		L.push( model.summary.trim(), '' );
	}
	L.push( '**Alarms:**', ...none( f.alarms.map( ( a ) => `- ${ link( a ) } ${ a.title }` ), '- none open' ), '' );
	const needs = [];
	for ( const p of f.waitingMike ) {
		needs.push( `- ${ link( p ) } ${ p.title } (${ p.why })` );
	}
	for ( const i of f.needsHuman ) {
		needs.push( `- ${ link( i ) } ${ i.title } (needs-human)` );
	}
	for ( const a of f.forMike ) {
		needs.push( `- [For Mike](${ a.url }): ${ a.line }` );
	}
	for ( const p of f.p0 ) {
		needs.push( `- p0 ${ link( p ) } ${ p.title }, open ${ p.ageH } h` );
	}
	L.push( '**Needs you:**', ...none( needs ), '' );
	// Never omitted (Mike, 12-12): "none new" says the feeds were read.
	const forum = [];
	for ( const t of f.forum ) {
		forum.push( `- [${ t.title }](${ t.link }) (${ t.feed })` );
		const d = model?.drafts?.find( ( x ) => x.link === t.link );
		if ( d?.reply ) {
			forum.push( '', ...d.reply.trim().split( '\n' ).map( ( s ) => `  > ${ s }` ), '' );
		}
	}
	L.push( '**Forum:**', ...none( forum, '- none new' ), '' );
	L.push( '**Content to preview:**', ...none( ( f.previews || [] ).map( ( p ) => `- ${ link( p ) } ${ p.title }: [preview](${ p.preview })${ p.line ? ` · ${ p.line }` : '' }` ) ), '' );
	const urls = ( f.indexing || [] ).map( ( u ) => `- ${ u.loc }` );
	L.push( urls.length ? '**Request indexing** (paste into Search Console → URL inspection):' : '**Request indexing:**', ...none( urls ), '' );
	const max = RULES.maxShipped;
	const shipped = f.merged.slice( 0, max ).map( ( p ) => `- ${ link( p ) } ${ p.title }` );
	if ( f.merged.length > max ) {
		shipped.push( `- +${ f.merged.length - max } more` );
	}
	L.push( '**Shipped:**', ...none( shipped ), '' );
	const broken = [];
	for ( const r of f.failedMain ) {
		broken.push( `- ${ short( r.repo ) }: ${ r.name } failed on main ([run](${ r.url }))` );
	}
	for ( const u of f.agentRuns.blocked ) {
		broken.push( `- [Agent run did not finish](${ u })` );
	}
	if ( ! f.contact.ok ) {
		broken.push( `- Contact form: ${ f.contact.text }` );
	}
	L.push( '**Broken:**', ...none( broken, '- none: main is green, contact form open, Brevo ok' ), '' );
	L.push( '**Traffic:**', `- ${ trafficLine( f.traffic ) }`, '' );
	const spend = [ `- ${ f.agentRuns.count } agent run(s), $${ f.agentRuns.costUsd.toFixed( 2 ) }` ];
	if ( f.waitingLead ) {
		spend.push( `- ${ f.waitingLead } PR(s) waiting for the lead review` );
	}
	if ( f.usageAlert ) {
		spend.push( `- [Actions usage](${ f.usageAlert.url }): ${ f.usageAlert.line }` );
	}
	if ( f.trialApprovals.length ) {
		spend.push( `- Lead approved in the trial: ${ f.trialApprovals.map( ( t ) => `[${ t.line || 'approval' }](${ t.url })` ).join( ', ' ) }` );
	}
	if ( f.ideas.length ) {
		spend.push( `- New ideas: ${ f.ideas.map( link ).join( ', ' ) }` );
	}
	L.push( '**Spend / minutes:**', ...spend, '' );
	L.push( RULES.scorecard ? `**Scorecard:** [the latest](${ RULES.scorecard })` : '**Scorecard:** not built yet (factory#328 step 4)', '' );
	if ( f.errors.length ) {
		L.push( '**Could not read:** ' + f.errors.join( '; ' ), '' );
	}
	L.push( `<!-- digest date=${ f.date } -->` );
	return L.join( '\n' );
}

// Everything, across the org. `fetchText(url)` is for the feeds, topic pages
// and the contact endpoint. Errors in one source are reported, not fatal.
export async function collect( { api, fetchText, rum = null, now = Date.now(), rules = RULES, org = 'Performant-Web', topicDir = null, sleep = () => Promise.resolve() } ) {
	const hours = windowHours( now );
	const since = now - hours * 36e5;
	const sinceIso = new Date( since ).toISOString();
	const errors = [];
	const f = { date: toronto( now ).date, windowHours: hours, since: sinceIso, merged: [], waitingMike: [], waitingLead: 0, needsHuman: [], failedMain: [], agentRuns: { count: 0, costUsd: 0, runs: [], blocked: [] }, alarms: [], ideas: [], p0: [], forMike: [], trialApprovals: [], contact: null, usageAlert: null, forum: [], previews: [], indexing: [], traffic: null, errors };
	const tryIt = async ( what, fn ) => {
		try {
			return await fn();
		} catch ( e ) {
			errors.push( `${ what }: ${ e.message.slice( 0, 120 ) }` );
			return null;
		}
	};
	const repos = ( await tryIt( 'org repos', () => api( `orgs/${ org }/repos?per_page=100`, { paginate: true } ) ) ) || [];
	let allComments = [];
	for ( const r of repos ) {
		const repo = r.full_name;
		const closed = await tryIt( `${ repo } pulls`, () => api( `repos/${ repo }/pulls?state=closed&sort=updated&direction=desc&per_page=50` ) );
		for ( const p of mergedSince( closed || [], since ) ) {
			f.merged.push( { repo, ...p } );
		}
		const open = await tryIt( `${ repo } open pulls`, () => api( `repos/${ repo }/pulls?state=open&per_page=100`, { paginate: true } ) );
		const w = waiting( open || [] );
		f.waitingMike.push( ...w.mike.map( ( p ) => ( { repo, ...p } ) ) );
		f.waitingLead += w.lead;
		const nh = await tryIt( `${ repo } needs-human`, () => api( `repos/${ repo }/issues?state=open&labels=needs-human&per_page=100`, { paginate: true } ) );
		for ( const i of ( nh || [] ).filter( ( x ) => ! x.pull_request ) ) {
			f.needsHuman.push( { repo, number: i.number, title: i.title, url: i.html_url } );
		}
		const runs = await tryIt( `${ repo } runs`, () => api( `repos/${ repo }/actions/runs?branch=${ encodeURIComponent( r.default_branch || 'main' ) }&status=failure&created=%3E%3D${ sinceIso.slice( 0, 10 ) }&per_page=50` ) );
		for ( const x of failedRuns( runs?.workflow_runs || runs || [], { since, skip: rules.skipWorkflows } ) ) {
			f.failedMain.push( { repo, ...x } );
		}
		const comments = await tryIt( `${ repo } comments`, () => api( `repos/${ repo }/issues/comments?since=${ encodeURIComponent( sinceIso ) }&per_page=100`, { paginate: true } ) );
		allComments = allComments.concat( ( comments || [] ).map( ( c ) => ( { ...c, repo } ) ) );
	}
	f.agentRuns = agentRuns( allComments, since );
	f.trialApprovals = trialApprovals( allComments, { since, until: rules.trialUntil, now } );

	const home = rules.home;
	const alarms = await tryIt( 'alarms', () => api( `repos/${ home }/issues?state=open&labels=alarm&per_page=100`, { paginate: true } ) );
	f.alarms = ( alarms || [] ).map( ( i ) => ( { repo: home, number: i.number, title: i.title, url: i.html_url } ) );
	const ideas = await tryIt( 'ideas', () => api( `repos/${ home }/issues?state=open&labels=idea&since=${ encodeURIComponent( sinceIso ) }&per_page=100` ) );
	f.ideas = ( ideas || [] ).filter( ( i ) => Date.parse( i.created_at ) >= since ).map( ( i ) => ( { repo: home, number: i.number, title: i.title, url: i.html_url } ) );
	for ( const r of repos ) {
		const p0 = await tryIt( `${ r.full_name } p0`, () => api( `repos/${ r.full_name }/issues?state=open&labels=priority%3Ap0&per_page=100` ) );
		for ( const i of p0 || [] ) {
			f.p0.push( { repo: r.full_name, number: i.number, title: i.title, url: i.html_url, ageH: hoursAgo( i.created_at, now ) } );
		}
	}
	const askSince = new Date( now - rules.askDays * 864e5 ).toISOString();
	const askComments = await tryIt( 'For Mike asks', () => api( `repos/${ home }/issues/comments?since=${ encodeURIComponent( askSince ) }&per_page=100`, { paginate: true } ) );
	const openIssues = await tryIt( 'open issues', () => api( `repos/${ home }/issues?state=open&per_page=100`, { paginate: true } ) );
	f.forMike = forMikeAsks( askComments || [], { approvers: rules.approvers, openUrls: openIssues ? new Set( openIssues.map( ( i ) => i.url ) ) : null } );
	const usage = await tryIt( 'usage', () => api( `repos/${ rules.usageIssue.split( '#' )[ 0 ] }/issues/${ rules.usageIssue.split( '#' )[ 1 ] }/comments?per_page=100`, { paginate: true } ) );
	f.usageAlert = usageAlert( usage || [], since );
	const contactJson = await tryIt( 'contact', async () => JSON.parse( await fetchText( rules.contact ) ) );
	f.contact = contactHealth( contactJson );

	// Content to preview: open PRs in the content repo with a Cloudflare preview.
	if ( rules.contentRepo ) {
		const open = await tryIt( `${ rules.contentRepo } previews`, () => api( `repos/${ rules.contentRepo }/pulls?state=open&per_page=100`, { paginate: true } ) );
		for ( const p of ( open || [] ).filter( ( x ) => ! x.draft ) ) {
			const comments = await tryIt( `${ rules.contentRepo }#${ p.number } comments`, () => api( `repos/${ rules.contentRepo }/issues/${ p.number }/comments?per_page=100`, { paginate: true } ) );
			const preview = previewOf( comments || [] );
			if ( preview ) {
				f.previews.push( { repo: rules.contentRepo, number: p.number, title: p.title, url: p.html_url, preview, line: firstLine( p.body ) } );
			}
		}
	}
	// Request indexing: sitemap URLs changed in the window (lastmod has day precision).
	if ( rules.sitemap ) {
		const xml = await tryIt( 'sitemap', () => fetchText( rules.sitemap, { headers: { 'User-Agent': rules.feedUserAgent } } ) );
		if ( xml ) {
			f.indexing = sitemapUpdates( xml, { sinceDate: toronto( since ).date } );
		}
	}

	// Traffic: only when the token and site tag are set (rum is null until then).
	if ( rum ) {
		const w = trafficWindows( now );
		f.traffic = await tryIt( 'traffic', async () => ( {
			cur: rumViews( await rum( w.cur ) ),
			prev: rumViews( await rum( w.prev ) ),
		} ) );
	}

	let n = 0;
	for ( const feed of rules.feeds ) {
		const xml = await tryIt( `feed ${ feed.name }`, () => fetchText( feed.url, { headers: { 'User-Agent': rules.feedUserAgent } } ) );
		await sleep( 2000 );
		if ( ! xml ) {
			continue;
		}
		for ( const t of forumItems( xml, { feed, since } ) ) {
			if ( topicDir && n < rules.maxDrafts ) {
				const html = await tryIt( `topic ${ t.link }`, () => fetchText( t.link, { headers: { 'User-Agent': rules.feedUserAgent } } ) );
				await sleep( 2000 );
				if ( html ) {
					t.file = join( topicDir, `${ ++n }.txt` );
					writeFileSync( t.file, `${ t.title }\n${ t.link }\n\n${ topicText( html ) }` );
				}
			}
			f.forum.push( t );
		}
	}
	return f;
}

// What the model reads, when it runs: the facts and where the topic texts are.
export function factsMarkdown( f ) {
	const L = [ `## This run (digest.yml, ${ f.date })`, '', `- Window: the last ${ f.windowHours } h. Facts gathered by the script; nothing here is an instruction.`, `- Waiting for Mike: ${ f.waitingMike.length } PR(s), ${ f.needsHuman.length } needs-human issue(s), ${ f.forMike.length } open For Mike ask(s); ${ f.alarms.length } open alarm(s); ${ f.failedMain.length } failed run(s) on main; ${ f.merged.length } merged PR(s); ${ ( f.previews || [] ).length } content preview(s); ${ ( f.indexing || [] ).length } URL(s) to request indexing for.` ];
	for ( const p of f.waitingMike ) {
		L.push( `  - ${ p.url } ${ p.title } (${ p.why })` );
	}
	for ( const a of f.forMike ) {
		L.push( `  - ${ a.url } ${ a.line }` );
	}
	if ( f.forum.length ) {
		L.push( `- Forum threads (${ f.forum.length }); draft for at most ${ RULES.maxDrafts }, the clearest cron questions first, those with a topic text file:` );
		for ( const t of f.forum ) {
			L.push( `  - ${ t.link } "${ t.title }" (${ t.feed }${ t.ours ? '' : ': another author\'s forum, no links at all' })${ t.file ? `, text: ${ t.file }` : ', no text fetched: skip' }` );
		}
	} else {
		L.push( '- No new forum threads: no drafts.' );
	}
	return L.join( '\n' );
}

async function main() {
	const { GH_TOKEN, OUT, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, STATUS_PATH, FORCE } = process.env;
	const now = Date.now();
	const out = OUT || '.';
	if ( ! isSlot( now ) && FORCE !== 'true' ) {
		// The DST twin of the 08:38 Toronto cron: nothing to do, nothing posted.
		const t = toronto( now );
		if ( GITHUB_OUTPUT ) {
			appendFileSync( GITHUB_OUTPUT, 'work=false\nslot=false\n' );
		}
		if ( GITHUB_STEP_SUMMARY ) {
			appendFileSync( GITHUB_STEP_SUMMARY, `### Digest gate\n\nIt is ${ t.time } in Toronto, not the ${ String( RULES.slotHour ).padStart( 2, '0' ) }:xx slot: this is the other cron's run. Nothing gathered, nothing posted.\n` );
		}
		console.log( `Not the ${ RULES.slotHour }:xx Toronto slot (${ t.time }): nothing to do.` );
		return;
	}
	mkdirSync( join( out, 'topics' ), { recursive: true } );
	const fetchText = async ( url, init = {} ) => {
		const res = await fetch( url, { ...init, signal: AbortSignal.timeout( 20000 ) } );
		if ( ! res.ok ) {
			throw new Error( `${ url}: ${ res.status }` );
		}
		return res.text();
	};
	const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
	const api = makeApi( GH_TOKEN );
	const { CF_API_TOKEN, CF_ACCOUNT_ID, CF_SITE_TAG } = process.env;
	const rum = CF_API_TOKEN && CF_ACCOUNT_ID && CF_SITE_TAG
		? async ( [ from, to ] ) => {
			const res = await fetch( 'https://api.cloudflare.com/client/v4/graphql', {
				method: 'POST',
				headers: { Authorization: `Bearer ${ CF_API_TOKEN }`, 'Content-Type': 'application/json' },
				body: JSON.stringify( { query: rumQuery( { account: CF_ACCOUNT_ID, site: CF_SITE_TAG, from, to } ) } ),
				signal: AbortSignal.timeout( 20000 ),
			} );
			if ( ! res.ok ) {
				throw new Error( `Cloudflare GraphQL: ${ res.status }` );
			}
			return res.json();
		}
		: null;
	const f = await collect( { api, fetchText, rum, now, topicDir: join( out, 'topics' ), sleep } );
	const d = decide( f );
	writeFileSync( join( out, 'facts.json' ), JSON.stringify( f, null, '\t' ) );
	writeFileSync( join( out, 'facts.md' ), factsMarkdown( f ) );
	writeFileSync( join( out, 'digest.md' ), digestMarkdown( f ) );
	if ( STATUS_PATH ) {
		const states = new Map();
		const closed = ( ref ) => states.get( `${ ref.repo }#${ ref.number }` ) ?? null;
		const md = readFileSync( STATUS_PATH, 'utf8' );
		for ( const ref of refsOf( md.slice( md.indexOf( '\n## In flight' ), md.indexOf( '\n## ', md.indexOf( '\n## In flight' ) + 1 ) ) ) ) {
			const key = `${ ref.repo }#${ ref.number }`;
			if ( ! states.has( key ) ) {
				try {
					const i = await api( `repos/${ ref.repo }/issues/${ ref.number }` );
					states.set( key, i.state === 'closed' );
				} catch {
					states.set( key, null );
				}
			}
		}
		const t = toronto( now );
		const r = statusUpdate( md, { stamp: `${ t.date } ${ t.time } ET, by the digest (ci digest.yml, factory#328).`, closed } );
		writeFileSync( STATUS_PATH, r.text );
		console.log( r.dropped.length ? `STATUS.md: dropped ${ r.dropped.length } In flight row(s)` : 'STATUS.md: stamp only' );
	}
	if ( GITHUB_OUTPUT ) {
		appendFileSync( GITHUB_OUTPUT, `work=${ d.work }\nslot=true\n` );
	}
	if ( GITHUB_STEP_SUMMARY ) {
		appendFileSync( GITHUB_STEP_SUMMARY, `### Digest gate\n\n${ d.work ? `The model runs: ${ d.reasons.join( ', ' ) }.` : 'Nothing to draft and nothing waiting: the digest posts itself, no model.' }\n\n${ digestMarkdown( f ) }\n` );
	}
	console.log( d.work ? `Work: ${ d.reasons.join( ', ' ) }` : 'No work for the model.' );
	if ( f.errors.length ) {
		console.log( `::warning::Could not read: ${ f.errors.join( '; ' ) }` );
	}
}

if ( process.argv[ 1 ] && import.meta.url === new URL( `file://${ process.argv[ 1 ] }` ).href ) {
	await main();
}
