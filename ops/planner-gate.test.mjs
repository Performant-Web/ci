// Tests for the planner's script gate (factory#328): the queue count, Mike's
// answers, the decision to run the model or not, and one whole pass over the
// recorded cm issues (ops/fixtures/cm-open-issues.json, 2026-12-12). Also the
// contract planner.yml keeps. Run: node --test ops
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { answerOf, collectRepo, decide, pick, factsMarkdown, proposedAt, queueState, RULES, run, exhaustedFrom, exhaustedTimes, stillExhausted, afterReset } from './planner-gate.mjs';

const fixture = ( name ) => JSON.parse( readFileSync( new URL( `./fixtures/${ name }.json`, import.meta.url ), 'utf8' ) );
const CM = 'Performant-Web/performant-cron-manager';
const ISSUES = fixture( 'cm-open-issues' );
const label = ( ...names ) => names.map( ( name ) => ( { name } ) );
const comment = ( login, body, created_at = '2026-12-12T01:00:00Z' ) => ( { user: { login }, body, created_at } );

test( 'rules: one queue per repo with a depth, approvers, the yes words, the log issue', () => {
	// Every plugin repo the developer runs on, each kept at 10 ready issues
	// (2026-12-15, factory row 111; 25 before).
	assert.deepEqual( RULES.queues, {
		[ CM ]: { depth: 10 },
		'Performant-Web/performant-3d-viewer': { depth: 10 },
		'Performant-Web/performant-pdf-invoices': { depth: 10 },
		'Performant-Web/performant-activity-log': { depth: 10 },
		'Performant-Web/performant-broken-link-checker': { depth: 10 },
		'Performant-Web/performant-click-to-load-embeds': { depth: 10 },
		'Performant-Web/performant-spam-protection': { depth: 10 },
		'Performant-Web/performant-order-export': { depth: 10 },
		'Performant-Web/performant-dealer-locator': { depth: 10 },
		'Performant-Web/performant-ab-testing': { depth: 10 },
		'Performant-Web/performant-accessibility-checker': { depth: 10 },
		'Performant-Web/performant-content-decay-alerts': { depth: 10 },
		'Performant-Web/performant-core-web-vitals-monitor': { depth: 10 },
		'Performant-Web/performant-document-library': { depth: 10 },
		'Performant-Web/performant-email-log': { depth: 10 },
		'Performant-Web/performant-forms-to-crm': { depth: 10 },
		'Performant-Web/performant-header-footer-code': { depth: 10 },
		'Performant-Web/performant-headless-toolkit': { depth: 10 },
		'Performant-Web/performant-indexing-status': { depth: 10 },
		'Performant-Web/performant-internal-linking': { depth: 10 },
		'Performant-Web/performant-llms-txt': { depth: 10 },
		'Performant-Web/performant-pdf-viewer': { depth: 10 },
		'Performant-Web/performant-schema-markup': { depth: 10 },
		'Performant-Web/performant-seo-title-testing': { depth: 10 },
		'Performant-Web/performant-site-search': { depth: 10 },
		'Performant-Web/performant-visual-regression-testing': { depth: 10 },
		'Performant-Web/performant-accounting-sync': { depth: 10 },
		'Performant-Web/performant-customer-portal': { depth: 10 },
		'Performant-Web/performant-dropshipping-guard': { depth: 10 },
		'Performant-Web/performant-made-to-order': { depth: 10 },
		'Performant-Web/performant-product-feed-diagnostics': { depth: 10 },
		'Performant-Web/performant-quantity-calculator': { depth: 10 },
		'Performant-Web/performant-failure-drills': { depth: 10 },
		'Performant-Web/performant-maintenance-mode': { depth: 10 },
		'Performant-Web/performant-circuit-breaker': { depth: 10 },
		'Performant-Web/performant-conflict-finder': { depth: 10 },
		'Performant-Web/performant-webp-and-avif-converter': { depth: 10 },
		'Performant-Web/performant-script-manager': { depth: 10 },
		'Performant-Web/performant-local-fonts': { depth: 10 },
		'Performant-Web/performant-plugin-rollback': { depth: 10 },
		'Performant-Web/performant-launch-checklist': { depth: 10 },
		'Performant-Web/performant-duplicate-page': { depth: 10 },
		'Performant-Web/performant-private-analytics': { depth: 10 },
		'Performant-Web/performant-admin-notices-manager': { depth: 10 },
		'Performant-Web/performant-disable-comments': { depth: 10 },
		'Performant-Web/performant-site-notice': { depth: 10 },
		'Performant-Web/performant-error-log-viewer': { depth: 10 },
		'Performant-Web/performant-slow-plugin-finder': { depth: 10 },
		'Performant-Web/performant-request-a-quote': { depth: 10 },
		'Performant-Web/performant-purchase-orders': { depth: 10 },
		'Performant-Web/performant-quantity-rules': { depth: 10 },
		'Performant-Web/performant-scheduled-prices': { depth: 10 },
		'Performant-Web/performant-delivery-date': { depth: 10 },
		'Performant-Web/performant-warranty-registration': { depth: 10 },
		'Performant-Web/performant-careers': { depth: 10 },
		'Performant-Web/performant-opening-hours': { depth: 10 },
		'Performant-Web/performant-team-directory': { depth: 10 },
		'Performant-Web/performant-redirects': { depth: 10 },
		'Performant-Web/performant-table-of-contents': { depth: 10 },
		'Performant-Web/performant-checkout-test': { depth: 10 },
		'Performant-Web/performant-checkout-fields': { depth: 10 },
		'Performant-Web/performant-sequential-order-numbers': { depth: 10 },
		'Performant-Web/performant-webhook-log': { depth: 10 },
		'Performant-Web/performant-database-cleanup': { depth: 10 },
		'Performant-Web/performant-unused-media': { depth: 10 },
		'Performant-Web/performant-temporary-login': { depth: 10 },
		'Performant-Web/performant-back-in-stock': { depth: 10 },
		'Performant-Web/performant-lead-source': { depth: 10 },
		'Performant-Web/performant-wholesale-prices': { depth: 10 },
		'Performant-Web/performant-quick-order': { depth: 10 },
		'Performant-Web/performant-incoming-stock': { depth: 10 },
		'Performant-Web/performant-custom-order-statuses': { depth: 10 },
		'Performant-Web/performant-product-labels': { depth: 10 },
		'Performant-Web/performant-dealer-applications': { depth: 10 },
		'Performant-Web/performant-customer-shipping-account': { depth: 10 },
		'Performant-Web/performant-serial-numbers': { depth: 10 },
		'Performant-Web/performant-media-replace': { depth: 10 },
		'Performant-Web/performant-post-expiry': { depth: 10 },
	} );
	for ( const [ repo, q ] of Object.entries( RULES.queues ) ) {
		assert.match( repo, /^Performant-Web\/[a-z0-9-]+$/ );
		assert.ok( Number.isInteger( q.depth ) && q.depth > 0, repo );
	}
	assert.deepEqual( RULES.approvers, [ 'Mike-pw' ] );
	assert.ok( RULES.yes.includes( 'yes' ) );
	assert.match( RULES.log, /^Performant-Web\/factory#\d+$/ );
} );

test( 'the recorded cm queue: 3 unclaimed ready, 2 claimed, none proposed, needs 7', () => {
	const s = queueState( { repo: CM, depth: 10, issues: ISSUES, answers: {} } );
	assert.equal( s.ready, 3, '#51, #34, #6' );
	assert.equal( s.claimed, 2, '#7, #3' );
	assert.equal( s.proposed, 0 );
	assert.equal( s.need, 7 );
	assert.deepEqual( s.flips, [] );
	assert.deepEqual( s.fold, [] );
	assert.ok( ISSUES.some( ( i ) => i.pull_request ), 'the issues endpoint lists PRs too; they are skipped' );
	const withPr = [ ...ISSUES, { number: 999, state: 'open', labels: label( 'ready' ), pull_request: { url: 'x' } } ];
	assert.equal( queueState( { repo: CM, depth: 10, issues: withPr, answers: {} } ).ready, 3, 'a PR labelled ready is not an issue' );
} );

test( 'answerOf: Mike\'s latest comment since the issue was proposed; a bare yes flips, anything else folds, nobody else counts', () => {
	assert.equal( answerOf( [ comment( 'Mike-pw', 'Yes.' ) ] ), 'yes' );
	assert.equal( answerOf( [ comment( 'Mike-pw', '  go ahead! ' ) ] ), 'yes' );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'yes, but keep the old route too' ) ] ), 'fold' );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'No: use options, not a table.' ) ] ), 'fold' );
	assert.equal( answerOf( [ comment( 'performant-agent[bot]', 'yes' ) ] ), null, 'an agent cannot answer for Mike' );
	assert.equal( answerOf( [ comment( 'someone', 'yes' ) ] ), null );
	// The IDE agent posts from Mike's account (#308): its marked comments are never an answer,
	// and never hide the real one before them. The planning chat's delegated answer counts (row 89).
	assert.equal( answerOf( [ comment( 'Mike-pw', 'IDE: yes' ) ] ), null, 'an IDE comment is not an answer' );
	assert.equal( answerOf( [ comment( 'Mike-pw', '  IDE: **status** on this issue' ) ] ), null );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'yes' ), comment( 'Mike-pw', 'IDE: noted, the PR follows' ) ] ), 'yes', 'the answer before an IDE comment still counts' );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'Decided by the planning chat on Mike\'s delegation: use options, not a table.' ) ] ), 'fold' );
	assert.equal( RULES.ideMarker, 'IDE:' );
	assert.equal( answerOf( [] ), null );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'yes', '2026-12-10T00:00:00Z' ) ], { since: '2026-12-11T00:00:00Z' } ), null, 'an answer to an earlier draft does not carry over' );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'no', '2026-12-12T01:00:00Z' ), comment( 'Mike-pw', 'yes', '2026-12-12T02:00:00Z' ) ] ), 'yes', 'the latest decides' );
	assert.equal( answerOf( [ comment( 'Mike-pw', 'yes', '2026-12-12T01:00:00Z' ), comment( 'Mike-pw', 'wait', '2026-12-12T02:00:00Z' ) ] ), 'fold' );
} );

test( 'proposedAt: the newest proposed label, else the issue\'s creation', () => {
	const issue = { created_at: '2026-12-01T00:00:00Z' };
	assert.equal( proposedAt( issue, [] ), '2026-12-01T00:00:00Z' );
	const ev = ( at ) => ( { event: 'labeled', label: { name: 'proposed' }, created_at: at } );
	assert.equal( proposedAt( issue, [ ev( '2026-12-05T00:00:00Z' ), { event: 'labeled', label: { name: 'ready' }, created_at: '2026-12-09T00:00:00Z' }, ev( '2026-12-10T00:00:00Z' ) ] ), '2026-12-10T00:00:00Z' );
} );

test( 'decide: a full queue with nothing to fold means no model run', () => {
	const full = queueState( { repo: CM, depth: 3, issues: ISSUES, answers: {} } );
	assert.equal( full.need, 0 );
	assert.deepEqual( decide( [ full ] ), { work: false, reasons: [] } );
	const d = decide( [ queueState( { repo: CM, depth: 10, issues: ISSUES, answers: {} } ) ] );
	assert.equal( d.work, true );
	assert.deepEqual( d.reasons, [ `${ CM }: 3 ready of 10, needs 7` ] );
} );

// The recorded issues with #37 (needs-human, triage) re-labelled as a proposed
// draft: once with a plain yes from Mike, once with a real answer.
const proposed37 = ( ...extra ) => ISSUES.map( ( i ) => ( i.number === 37 ? { ...i, labels: label( 'proposed', 'needs-human', ...extra ) } : i ) );

test( 'a yes counts toward the depth and flips; a real answer folds and does not count yet', () => {
	const yes = queueState( { repo: CM, depth: 4, issues: proposed37(), answers: { 37: 'yes' } } );
	assert.deepEqual( yes.flips, [ 37 ] );
	assert.equal( yes.need, 0, '3 ready + 1 flipped = 4' );
	assert.equal( yes.waiting, 0 );
	assert.deepEqual( decide( [ yes ] ), { work: false, reasons: [] }, 'the gate did the whole job itself' );
	const fold = queueState( { repo: CM, depth: 4, issues: proposed37(), answers: { 37: 'fold' } } );
	assert.deepEqual( fold.fold, [ 37 ] );
	assert.equal( fold.need, 1 );
	assert.deepEqual( decide( [ fold ] ).reasons, [ `${ CM }: 3 ready of 4, needs 1`, `${ CM }: answers to fold on #37` ] );
	const silent = queueState( { repo: CM, depth: 3, issues: proposed37(), answers: {} } );
	assert.equal( silent.waiting, 1 );
	assert.equal( decide( [ silent ] ).work, false, 'a proposed issue waiting for Mike is not work for the model' );
} );

test( 'the facts the model reads name the repo, the counts, the issues to fold and how many to draft', () => {
	const md = factsMarkdown( [ queueState( { repo: CM, depth: 10, issues: proposed37(), answers: { 37: 'fold' } } ) ], new Date( '2026-12-12T11:53:00Z' ) );
	assert.match( md, /^## This run \(planner\.yml, 2026-12-12\)/ );
	assert.match( md, /3 unclaimed `ready` \(2 claimed\), 1 `proposed` \(0 waiting for Mike\)\. Depth 10\./ );
	assert.match( md, /\*\*Answers to fold\*\*.*issues\/37/ );
	assert.match( md, /\*\*Draft 7 new issue\(s\)\*\* from ROADMAP order\. The repo is checked out read-only in repos\/performant-cron-manager\// );
	const full = factsMarkdown( [ queueState( { repo: CM, depth: 3, issues: ISSUES, answers: {} } ) ] );
	assert.match( full, /The queue is full: draft nothing here\./ );
} );

// A fake api over the fixtures, recording writes.
function fakeApi( issues, { comments = {}, events = {} } = {}, log = [] ) {
	return async ( path, { method = 'GET', body } = {} ) => {
		log.push( { method, path, body } );
		if ( method !== 'GET' ) {
			return {};
		}
		if ( /\/issues\?state=open/.test( path ) ) {
			return issues;
		}
		if ( /\/contents\/(SPEC|ROADMAP)\.md$/.test( path ) ) {
			return { sha: /SPEC/.test( path ) ? 'aaaaaaa1111' : 'bbbbbbb2222' };
		}
		if ( /factory\/issues\/334\/comments/.test( path ) ) {
			return comments.log || [];
		}
		const m = path.match( /\/issues\/(\d+)\/(events|comments)/ );
		if ( m ) {
			return ( m[ 2 ] === 'events' ? events : comments )[ m[ 1 ] ] || [];
		}
		throw new Error( `no fixture for ${ path }` );
	};
}

test( 'collectRepo on the recorded cm: no proposed issue, so no comment is read; needs 7', async () => {
	const log = [];
	const s = await collectRepo( { api: fakeApi( ISSUES, {}, log ), repo: CM, depth: 10 } );
	assert.equal( s.need, 7 );
	assert.equal( log.length, 3, 'three requests: the issues page and the two scope blobs (SPEC.md, ROADMAP.md)' );
} );

test( 'run: a yes is applied (labels and one comment), a fold is left to the model, outputs say so', async () => {
	const log = [];
	const comments = { 37: [ comment( 'Mike-pw', 'Yes' ) ] };
	const api = fakeApi( proposed37(), { comments }, log );
	const r = await run( { api, rules: { ...RULES, queues: { [ CM ]: { depth: 4 } } }, runUrl: 'https://x/run/1' } );
	assert.equal( r.work, false );
	const writes = log.filter( ( l ) => l.method !== 'GET' );
	assert.deepEqual( writes.map( ( w ) => `${ w.method } ${ w.path.replace( `repos/${ CM }/issues/37/`, '' ) }` ), [ 'DELETE labels/proposed', 'DELETE labels/needs-human', 'POST labels', 'POST comments' ] );
	assert.deepEqual( writes[ 2 ].body, { labels: [ 'ready' ] } );
	assert.match( writes[ 3 ].body.body, /^Planner gate: Mike said yes.*https:\/\/x\/run\/1$/ );

	const log2 = [];
	const r2 = await run( { api: fakeApi( proposed37(), { comments: { 37: [ comment( 'Mike-pw', 'Yes, but the table name is wrong' ) ] } }, log2 ), rules: { ...RULES, queues: { [ CM ]: { depth: 4 } } } } );
	assert.equal( r2.work, true );
	assert.deepEqual( r2.states[ 0 ].fold, [ 37 ] );
	assert.equal( log2.filter( ( l ) => l.method !== 'GET' ).length, 0, 'the gate changes nothing the model must judge' );
} );

test( 'run over the four queues: each repo is counted against its own depth, and only the short ones go to the model', async () => {
	const ready = ( n, ...extra ) => Array.from( { length: n }, ( _, k ) => ( { number: k + 2, state: 'open', labels: label( 'ready', ...extra ) } ) );
	const byRepo = {
		[ CM ]: ISSUES,
		'Performant-Web/performant-3d-viewer': ready( 6 ),
		'Performant-Web/performant-pdf-invoices': [ ...ready( 4 ), { number: 9, state: 'open', labels: label( 'ready', 'agent-working' ) }, { number: 10, state: 'open', pull_request: {}, labels: label( 'ready' ) } ],
		'Performant-Web/performant-activity-log': [],
	};
	const asked = [];
	const api = async ( path, { method = 'GET' } = {} ) => {
		const m = path.match( /^repos\/(Performant-Web\/[a-z0-9-]+)\/issues\?state=open/ );
		assert.ok( m && method === 'GET', `only the issues pages are read: ${ method } ${ path }` );
		asked.push( m[ 1 ] );
		return byRepo[ m[ 1 ] ];
	};
	const githubOutput = join( mkdtempSync( join( tmpdir(), 'planner-' ) ), 'out' );
	// Depths are fixed here: this tests counting, not what planner.rules.json asks for today.
	const rules = { ...RULES, low: undefined, queues: Object.fromEntries( Object.keys( byRepo ).map( ( repo ) => [ repo, { depth: repo === CM ? 10 : 6 } ] ) ) };
	const r = await run( { api, rules, out: { githubOutput } } );
	assert.deepEqual( asked, Object.keys( byRepo ) );
	assert.deepEqual( r.states.map( ( s ) => [ s.repo.split( '/' )[ 1 ], s.depth, s.ready, s.need ] ), [
		[ 'performant-cron-manager', 10, 3, 7 ],
		[ 'performant-3d-viewer', 6, 6, 0 ],
		[ 'performant-pdf-invoices', 6, 4, 2 ],
		[ 'performant-activity-log', 6, 0, 6 ],
	] );
	// Shortest queue first (ci#66); a full queue isn't sent to the model at all.
	assert.equal( readFileSync( githubOutput, 'utf8' ), 'work=true\nrepos=performant-activity-log,performant-cron-manager,performant-pdf-invoices\ncount=15\n' );
	assert.doesNotMatch( r.md, /performant-3d-viewer/ );
	assert.match( r.md, /\*\*Draft 6 new issue\(s\)\*\* from ROADMAP order\. The repo is checked out read-only in repos\/performant-activity-log\// );
} );

test( 'an answer from before the issue was (re)proposed is ignored', async () => {
	const comments = { 37: [ comment( 'Mike-pw', 'yes', '2026-12-10T00:00:00Z' ) ] };
	const events = { 37: [ { event: 'labeled', label: { name: 'proposed' }, created_at: '2026-12-11T00:00:00Z' } ] };
	const s = await collectRepo( { api: fakeApi( proposed37(), { comments, events } ), repo: CM, depth: 10 } );
	assert.deepEqual( s.flips, [] );
	assert.equal( s.waiting, 1 );
} );

// planner.yml: dispatch only, the gate before the model, the
// token's repos equal to the rules' queues, read-only checkouts, no secret in the gate.
const yml = readFileSync( new URL( '../.github/workflows/planner.yml', import.meta.url ), 'utf8' );
const job = ( id ) => {
	const at = yml.indexOf( `\n  ${ id }:\n` );
	assert.ok( at >= 0, `a job ${ id }` );
	const rest = yml.slice( at + 1 );
	const next = rest.slice( 1 ).search( /\n {2}[A-Za-z0-9_-]+:\n/ );
	return next < 0 ? rest : rest.slice( 0, next + 2 );
};

test( 'planner.yml: dispatch only (the scheduler Worker, row 88; GitHub cron fired 15 h late on 12-13), gate first, the model only when the gate found work', () => {
	const on = yml.slice( yml.search( /^on:$/m ), yml.search( /^permissions:/m ) );
	assert.doesNotMatch( on, /^ {2}schedule:$/m, 'no GitHub cron: a late firing is an Opus run outside the guard' );
	assert.match( on, /^ {2}workflow_dispatch:$/m );
	assert.doesNotMatch( on, /pull_request|workflow_run|issue_comment|issues:|push:/ );
	assert.match( yml, /^permissions: \{\}$/m );
	const gate = job( 'gate' );
	assert.match( gate, /run: node ops\/planner-gate\.mjs/ );
	assert.doesNotMatch( gate, /CLAUDE_CODE_OAUTH_TOKEN|run\.sh|setup\.sh/, 'no model in the gate' );
	const plan = job( 'plan' );
	assert.match( plan, /^ {4}needs: gate$/m );
	assert.match( plan, /^ {4}if: needs\.gate\.outputs\.work == 'true'$/m );
	assert.match( plan, /AGENT_MODEL: claude-opus-5-5/ );
	assert.match( plan, /run\.sh "\$RUNNER_TEMP\/prompt\.md" \d+ "Bash,Read,Grep,Glob" / );
	assert.match( plan, /egress\.sh "\$\$"/ );
	assert.match( plan, /cat _factory\/prompts\/planner\.md/ );
} );

test( 'planner.yml: the tokens name exactly the rules\' queue repos, and the model never gets contents: write', () => {
	const want = Object.keys( RULES.queues ).map( ( r ) => r.split( '/' )[ 1 ] ).sort().join( ',' );
	const lists = [ ...yml.matchAll( /^ {10}repositories: ([a-z0-9,-]+)$/gm ) ].map( ( m ) => m[ 1 ] ).filter( ( l ) => l !== 'factory' );
	assert.equal( want.split( ',' ).length, 78, 'the 78 plugin repos (12-19: 24 more; 12-24: three; 12-25: thirty-three from the backlog and ten B2B and site-operations plugins)' );
	assert.ok( lists.length >= 2, 'the gate and the plan job each mint a token for the queue repos' );
	for ( const l of lists ) {
		assert.equal( l.split( ',' ).sort().join( ',' ), want );
	}
	assert.doesNotMatch( yml, /permission-contents: write|permission-workflows|permission-actions: write/ );
} );

// factory row 92: a `proposed` issue without `needs-human` and without an answer
// is a spec gap the planner decides itself, so it is work for the model even
// when the queue is full, and it is listed for it; `needs-human` ones still wait.
test( 'a parked proposed issue (no needs-human, no answer) is work for the model; a needs-human one waits', () => {
	const parked = ISSUES.map( ( i ) => ( i.number === 37 ? { ...i, labels: label( 'proposed' ) } : i ) );
	const s = queueState( { repo: CM, depth: 3, issues: parked, answers: {} } );
	assert.deepEqual( s.parked, [ 37 ] );
	assert.equal( s.waiting, 0 );
	assert.equal( decide( [ s ] ).work, true );
	assert.match( factsMarkdown( [ s ] ), /\*\*Decide the parked ones\*\*.*issues\/37/ );
	const waits = queueState( { repo: CM, depth: 3, issues: proposed37(), answers: {} } );
	assert.deepEqual( waits.parked, [] );
	assert.equal( waits.waiting, 1 );
	assert.equal( decide( [ waits ] ).work, false );
} );

// Round 5 of factory#402: the gate counts pickable work, and stops asking for issues a SPEC does not contain.
test( 'ready excludes needs-human; an EXHAUSTED line for the current scope sha sets need to 0 until SPEC or ROADMAP changes', async () => {
	const base = queueState( { repo: CM, depth: 10, issues: ISSUES, answers: {} } ).ready;
	const first = ISSUES.find( ( i ) => i.state === 'open' && ! i.pull_request && i.labels.some( ( l ) => l.name === 'ready' ) && ! i.labels.some( ( l ) => [ 'agent-working', 'needs-human' ].includes( l.name ) ) );
	const withNh = ISSUES.map( ( i ) => ( i.number === first.number ? { ...i, labels: [ ...i.labels, { name: 'needs-human' } ] } : i ) );
	assert.equal( queueState( { repo: CM, depth: 10, issues: withNh, answers: {} } ).ready, base - 1, 'a ready issue waiting on a person is not pickable' );
	assert.deepEqual( exhaustedFrom( [ { body: 'report\nEXHAUSTED: performant-cron-manager@aaaaaaa+bbbbbbb, Performant-Web/performant-3d-viewer@ccccccc+ddddddd' } ] ), { 'performant-cron-manager': 'aaaaaaa+bbbbbbb', 'performant-3d-viewer': 'ccccccc+ddddddd' } );
	const s = await collectRepo( { api: fakeApi( ISSUES, { comments: {} } ), repo: CM, depth: 10, exhausted: { 'performant-cron-manager': 'aaaaaaa+bbbbbbb' } } );
	assert.equal( s.scope, 'aaaaaaa+bbbbbbb' );
	assert.equal( s.exhausted, true );
	assert.equal( s.need, 0 );
	assert.match( factsMarkdown( [ s ] ), /scope exhausted at this sha/ );
	const changed = await collectRepo( { api: fakeApi( ISSUES, { comments: {} } ), repo: CM, depth: 10, exhausted: { 'performant-cron-manager': 'old0000+old0000' } } );
	assert.equal( changed.exhausted, false );
	assert.equal( changed.need, 7 );
	assert.match( factsMarkdown( [ changed ] ), /EXHAUSTED: performant-cron-manager@aaaaaaa\+bbbbbbb/ );
} );

// Round 7 of factory#402: ten agent-filed defects sat unread through six planner runs.
test( 'an agent-filed issue is work for the model and is listed for it', () => {
	const withFiled = [ ...ISSUES, { number: 99, state: 'open', labels: label( 'agent-filed' ), created_at: '2026-12-13T16:01:00Z', user: { login: 'performant-agent[bot]' } } ];
	const s = queueState( { repo: CM, depth: 3, issues: withFiled, answers: {} } );
	assert.deepEqual( s.filed, [ 99 ] );
	assert.equal( decide( [ { ...s, need: 0, fold: [], parked: [] } ] ).work, true );
	assert.match( factsMarkdown( [ s ] ), /\*\*Read what the agent filed\*\*.*issues\/99/ );
} );

// 12-15 (factory#328): one agent-filed issue at a time started a $4.50 run.
test( 'agent-filed issues start the model as a batch: enough of them, or one that has waited', () => {
	const now = new Date( '2026-12-16T12:00:00Z' );
	const s = ( n, oldest ) => [ { repo: 'o/r', need: 0, fold: [], flips: [], parked: [], filed: Array.from( { length: n }, ( _, i ) => i + 1 ), filedOldest: oldest } ];
	const batch = { min: 3, hours: 6 };
	assert.equal( decide( s( 1, '2026-12-16T11:00:00Z' ), { now, batch } ).work, false );
	assert.equal( decide( s( 3, '2026-12-16T11:00:00Z' ), { now, batch } ).work, true );
	assert.equal( decide( s( 1, '2026-12-16T05:00:00Z' ), { now, batch } ).work, true );
	assert.equal( decide( s( 0, null ), { now, batch } ).work, false );
} );

// 12-16 (factory#328): the planner ran every two hours overnight with nothing to draft.
test( 'an agent-filed issue that is already labelled is not waiting for the planner', () => {
	const filed = ( number, ...names ) => ( { number, state: 'open', created_at: '2026-12-15T00:00:00Z', labels: [ 'agent-filed', ...names ].map( ( name ) => ( { name } ) ) } );
	const issues = [ filed( 1 ), filed( 2, 'ready' ), filed( 3, 'hardening', 'ready' ), filed( 4, 'owner-does' ), filed( 5, 'triage' ), filed( 6, 'ready', 'agent-working' ), filed( 7, 'needs-human' ), filed( 8, 'review-finding' ) ];
	const s = queueState( { repo: 'Performant-Web/x', depth: 0, issues, answers: {} } );
	assert.deepEqual( s.filed, [ 1, 8 ] );
	const none = queueState( { repo: 'Performant-Web/x', depth: 0, issues: issues.filter( ( i ) => ! [ 1, 8 ].includes( i.number ) ), answers: {} } );
	assert.deepEqual( none.filed, [] );
	assert.equal( none.filedOldest, null );
	assert.equal( decide( [ none ] ).work, false );
} );

// Factory row 131 (12-24): hardening runs after features, so one without Decisions is the planner's to write up.
test( 'a hardening issue without ready is waiting for the planner', () => {
	const issue = { number: 1, state: 'open', created_at: '2026-12-15T00:00:00Z', labels: [ { name: 'agent-filed' }, { name: 'hardening' } ] };
	assert.deepEqual( queueState( { repo: 'Performant-Web/x', depth: 0, issues: [ issue ], answers: {} } ).filed, [ 1 ] );
} );

test( 'exhausted holds through SPEC edits for a day, and ends when ROADMAP changes', () => {
	const at = '2026-12-16T02:57:00Z';
	const now = new Date( '2026-12-16T10:53:00Z' );
	assert.equal( stillExhausted( { scope: 'aaa+rrr', was: 'aaa+rrr', at, now, hours: 24 } ), true, 'same files' );
	assert.equal( stillExhausted( { scope: 'bbb+rrr', was: 'aaa+rrr', at, now, hours: 24 } ), true, 'SPEC edited by a feature PR' );
	assert.equal( stillExhausted( { scope: 'bbb+sss', was: 'aaa+rrr', at, now, hours: 24 } ), false, 'ROADMAP changed' );
	assert.equal( stillExhausted( { scope: 'bbb+rrr', was: 'aaa+rrr', at, now: new Date( '2026-12-17T03:00:00Z' ), hours: 24 } ), false, 'a day later: look again' );
	assert.equal( stillExhausted( { scope: 'bbb+rrr', was: undefined, at, now, hours: 24 } ), false );
	assert.deepEqual( exhaustedTimes( [ { created_at: '2026-12-16T02:57:00Z', body: 'x\nEXHAUSTED: a@1+2, b@3+4' }, { created_at: '2026-12-16T04:57:00Z', body: 'EXHAUSTED: b@5+4' } ] ), { a: '2026-12-16T02:57:00Z', b: '2026-12-16T04:57:00Z' } );
	const s = queueState( { repo: 'Performant-Web/a', depth: 10, issues: [], answers: {}, scope: '9+2', exhausted: { a: '1+2' }, exhaustedAt: { a: at }, now } );
	assert.equal( s.need, 0 );
	assert.equal( decide( [ s ] ).work, false );
} );

// 12-16: the gate's token named only the plugin repos, so reading the private
// factory's log issue failed, the error was swallowed, and the planner ran every
// two hours to find nothing. The log has its own token, and a failure is said.
test( 'the EXHAUSTED log is read with its own client, and an unreadable log is a warning', async () => {
	const log = [ { body: 'EXHAUSTED: performant-cron-manager@aaaaaaa+bbbbbbb', created_at: new Date().toISOString() } ];
	const rules = { ...RULES, queues: { [ CM ]: { depth: 10 } } };
	const api = async ( path ) => {
		if ( path.includes( '/contents/' ) ) {
			return { sha: path.endsWith( 'SPEC.md' ) ? 'aaaaaaa1' : 'bbbbbbb1' };
		}
		if ( path.includes( 'factory' ) ) {
			throw new Error( 'GET: 404 Not Found' );
		}
		return [];
	};
	const quiet = await run( { api, logApi: async () => log, rules: { ...rules, exhaustedReset: undefined }, warn: assert.fail } );
	assert.equal( quiet.work, false, 'nothing left to draft: the model does not run' );
	const said = [];
	const loud = await run( { api, rules, warn: ( m ) => said.push( m ) } );
	assert.equal( loud.work, true );
	assert.match( said.join(), /^::warning title=planner log unreadable::/ );
	assert.match( yml, /LOG_TOKEN: \$\{\{ steps\.log\.outputs\.token \}\}/ );
	assert.match( yml, /repositories: factory\n {10}permission-issues: read/ );
} );

// ci#66: one run across 32 plugins hit the 60-turn cap and drafted nothing.
test( 'pick: at most maxReposPerRun repos with work, the shortest queues first; the rest wait for the next run', () => {
	const st = ( name, ready, need ) => ( { repo: `Performant-Web/${ name }`, depth: 10, ready, need, flips: [], fold: [], parked: [], filed: [] } );
	const states = [ st( 'a', 9, 1 ), st( 'full', 10, 0 ), st( 'b', 0, 10 ), st( 'c', 5, 5 ), st( 'd', 0, 10 ) ];
	const { picked, deferred } = pick( states, { max: 2 } );
	assert.deepEqual( picked.map( ( s ) => s.repo.split( '/' )[ 1 ] ), [ 'b', 'd' ], 'empty queues first, ties in rules order' );
	assert.deepEqual( deferred.map( ( s ) => s.repo.split( '/' )[ 1 ] ), [ 'c', 'a' ] );
	assert.equal( pick( states ).picked.length, 4, 'no cap: every repo with work, never a full one' );
	assert.equal( RULES.maxReposPerRun, 6 );
} );

test( 'run: repos past the cap are left out of the facts and the token, and named for the next run', async () => {
	const repos = [ 'one', 'two', 'three' ].map( ( n ) => `Performant-Web/performant-${ n }` );
	const api = async () => [];
	const out = mkdtempSync( join( tmpdir(), 'planner-' ) );
	const r = await run( { api, rules: { ...RULES, maxReposPerRun: 2, queues: Object.fromEntries( repos.map( ( x ) => [ x, { depth: 3 } ] ) ) }, out: { githubOutput: join( out, 'o' ), summary: join( out, 's' ) } } );
	assert.equal( readFileSync( join( out, 'o' ), 'utf8' ), 'work=true\nrepos=performant-one,performant-two\ncount=6\n' );
	assert.doesNotMatch( r.md, /performant-three/ );
	assert.match( readFileSync( join( out, 's' ), 'utf8' ), /Next run \(at most 2 repos a run, shortest queues first\): performant-three\./ );
} );

// factory docs/waste-audit.md (12-25): 94 Opus planner runs in two days, 29% of list cost, because a
// queue one issue short of its depth counted as work.
test( 'low-water mark: a queue above it is left alone; below it, it is filled to depth; the rules set 4', () => {
	const ready = ( n ) => Array.from( { length: n }, ( _, i ) => ( { number: i + 1, state: 'open', labels: [ { name: 'ready' } ] } ) );
	const at = ( n, low ) => queueState( { repo: 'Performant-Web/x', depth: 10, low, issues: ready( n ), answers: {} } ).need;
	assert.equal( at( 9, 4 ), 0, 'one short is not work' );
	assert.equal( at( 4, 4 ), 0, 'at the mark is not work' );
	assert.equal( at( 3, 4 ), 7, 'below the mark: fill to depth' );
	assert.equal( at( 9 ), 1, 'no mark given: the old behaviour' );
	assert.equal( RULES.low, 4 );
} );

test( 'an agent-filed issue held with blocked is not work for the model (12-27: 27 Opus runs in 14 hours for 19 held v0.2 issues)', () => {
	const held = [ { number: 98, state: 'open', labels: [ { name: 'agent-filed' }, { name: 'blocked' }, { name: 'priority:2' } ] } ];
	assert.deepEqual( queueState( { repo: 'Performant-Web/performant-scheduled-prices', depth: 10, issues: held, answers: {} } ).filed, [] );
} );

test( 'afterReset: EXHAUSTED reports before the reset no longer count (factory#1218)', () => {
	const log = [ { created_at: '2026-12-29T10:00:00Z', body: 'EXHAUSTED: a@1+2' }, { created_at: '2026-12-30T04:00:00Z', body: 'EXHAUSTED: b@3+4' } ];
	assert.deepEqual( exhaustedFrom( afterReset( log, '2026-12-30T03:00:00Z' ) ), { b: '3+4' } );
	assert.deepEqual( exhaustedFrom( afterReset( log, undefined ) ), { a: '1+2', b: '3+4' } );
} );
