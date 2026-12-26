// Tests for the alarm rules (factory#313): each rule firing and clearing, the
// keep-list match, the dedup in reconcile(), and one whole pass over recorded
// API fixtures (ops/fixtures/, recorded 2026-12-12 from cm and the factory).
// Run: node --test ops
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { collectRepo, evaluateDeveloper, evaluateGuardrail, evaluateMainRed, evaluateRelease, evaluateSecurity, evaluateSite, hashOf, issueBody, LABEL, onKeepList, parseMarker, reconcile, RULES, run } from './alarms.mjs';

const NOW = Date.parse( '2026-12-12T12:00:00Z' );
const h = ( n ) => new Date( NOW - n * 36e5 ).toISOString();
const run_ = ( name, conclusion, hoursAgo, extra = {} ) => ( { name, status: 'completed', conclusion, updated_at: h( hoursAgo ), html_url: `https://x/${ name }/${ hoursAgo }`, ...extra } );
const REPO = 'Performant-Web/performant-cron-manager';
const fixture = ( name ) => JSON.parse( readFileSync( new URL( `./fixtures/${ name }.json`, import.meta.url ), 'utf8' ) );

test( 'rules.json has every rule, with a comment each', () => {
	for ( const k of [ 'mainRed', 'developer', 'guardrail', 'release', 'security' ] ) {
		assert.equal( typeof RULES[ k ]._, 'string', k );
	}
	assert.equal( RULES.assignee, 'Mike-pw' );
	assert.equal( LABEL, 'alarm' );
	// Rule 2 watches every plugin repo with a developer run (factory#402, round 3: it watched cron-manager only).
	assert.deepEqual( RULES.developer.repos, [ 'Performant-Web/performant-cron-manager', 'Performant-Web/performant-3d-viewer', 'Performant-Web/performant-pdf-invoices', 'Performant-Web/performant-activity-log', 'Performant-Web/performant-broken-link-checker', 'Performant-Web/performant-click-to-load-embeds', 'Performant-Web/performant-spam-protection', 'Performant-Web/performant-order-export', 'Performant-Web/performant-dealer-locator', 'Performant-Web/performant-ab-testing', 'Performant-Web/performant-accessibility-checker', 'Performant-Web/performant-content-decay-alerts', 'Performant-Web/performant-core-web-vitals-monitor', 'Performant-Web/performant-document-library', 'Performant-Web/performant-email-log', 'Performant-Web/performant-forms-to-crm', 'Performant-Web/performant-header-footer-code', 'Performant-Web/performant-headless-toolkit', 'Performant-Web/performant-indexing-status', 'Performant-Web/performant-internal-linking', 'Performant-Web/performant-llms-txt', 'Performant-Web/performant-pdf-viewer', 'Performant-Web/performant-schema-markup', 'Performant-Web/performant-seo-title-testing', 'Performant-Web/performant-site-search', 'Performant-Web/performant-visual-regression-testing', 'Performant-Web/performant-accounting-sync', 'Performant-Web/performant-customer-portal', 'Performant-Web/performant-dropshipping-guard', 'Performant-Web/performant-made-to-order', 'Performant-Web/performant-product-feed-diagnostics', 'Performant-Web/performant-quantity-calculator', 'Performant-Web/performant-failure-drills', 'Performant-Web/performant-maintenance-mode', 'Performant-Web/performant-circuit-breaker', 'Performant-Web/performant-plugin-conflict-finder', 'Performant-Web/performant-webp-and-avif-converter', 'Performant-Web/performant-script-manager', 'Performant-Web/performant-local-fonts', 'Performant-Web/performant-plugin-rollback', 'Performant-Web/performant-launch-checklist', 'Performant-Web/performant-duplicate-page', 'Performant-Web/performant-private-analytics', 'Performant-Web/performant-admin-notices-manager', 'Performant-Web/performant-disable-comments', 'Performant-Web/performant-site-notice', 'Performant-Web/performant-error-log-viewer', 'Performant-Web/performant-slow-plugin-finder', 'Performant-Web/performant-request-a-quote', 'Performant-Web/performant-purchase-orders', 'Performant-Web/performant-quantity-rules', 'Performant-Web/performant-scheduled-prices', 'Performant-Web/performant-delivery-date', 'Performant-Web/performant-warranty-registration', 'Performant-Web/performant-careers', 'Performant-Web/performant-opening-hours', 'Performant-Web/performant-team-directory', 'Performant-Web/performant-redirects', 'Performant-Web/performant-table-of-contents', 'Performant-Web/performant-checkout-test', 'Performant-Web/performant-checkout-fields', 'Performant-Web/performant-sequential-order-numbers', 'Performant-Web/performant-webhook-log', 'Performant-Web/performant-database-cleanup', 'Performant-Web/performant-unused-media', 'Performant-Web/performant-temporary-login', 'Performant-Web/performant-back-in-stock', 'Performant-Web/performant-lead-source', 'Performant-Web/performant-wholesale-prices', 'Performant-Web/performant-quick-order', 'Performant-Web/performant-incoming-stock', 'Performant-Web/performant-custom-order-statuses', 'Performant-Web/performant-product-labels', 'Performant-Web/performant-dealer-applications', 'Performant-Web/performant-customer-shipping-account', 'Performant-Web/performant-serial-numbers', 'Performant-Web/performant-media-replace', 'Performant-Web/performant-post-expiry' ] );
} );

test( 'rule 1: main red for over 2 h fires; a fresh failure, a fixed one, cancelled or skipped does not', () => {
	const red = evaluateMainRed( { repo: REPO, headSha: 'abcdef0123', runs: [ run_( 'ci', 'failure', 3 ), run_( 'security', 'success', 3 ) ] }, NOW );
	assert.ok( red );
	assert.equal( red.key, `main-red:${ REPO }` );
	assert.match( red.title, /main is red \(performant-cron-manager\)/ );
	assert.match( red.body, /\*\*ci\*\*: failure, 3 h ago/ );
	assert.doesNotMatch( red.body, /security/ );
	assert.equal( evaluateMainRed( { repo: REPO, headSha: 'a', runs: [ run_( 'ci', 'failure', 1 ) ] }, NOW ), null, 'under 2 h' );
	assert.equal( evaluateMainRed( { repo: REPO, headSha: 'a', runs: [ run_( 'ci', 'failure', 5 ), run_( 'ci', 'success', 3 ) ] }, NOW ), null, 'the newest run is green' );
	assert.equal( evaluateMainRed( { repo: REPO, headSha: 'a', runs: [ run_( 'ci', 'cancelled', 5 ), run_( 'x', 'skipped', 5 ) ] }, NOW ), null, 'cancelled and skipped are neither pass nor fail' );
	assert.equal( evaluateMainRed( { repo: REPO, headSha: 'a', runs: [] }, NOW ), null );
} );

test( 'rule 2: three failures in a row, or idle 24 h with ready work; a disabled workflow never alarms', () => {
	const fails = [ run_( 'developer', 'failure', 1 ), run_( 'developer', 'failure', 2 ), run_( 'developer', 'failure', 3 ), run_( 'developer', 'success', 4 ) ];
	const a = evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: fails, readyCount: 0 }, NOW );
	assert.ok( a );
	assert.match( a.title, /keeps failing/ );
	assert.equal( evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [ run_( 'developer', 'failure', 1 ), run_( 'developer', 'success', 2 ), run_( 'developer', 'failure', 3 ) ], readyCount: 0 }, NOW ), null, 'a success breaks the streak' );
	assert.equal( evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [ run_( 'developer', 'failure', 1 ), run_( 'developer', 'cancelled', 2 ), run_( 'developer', 'failure', 3 ), run_( 'developer', 'failure', 4 ) ], readyCount: 0 }, NOW )?.title, 'Alarm: the developer keeps failing (performant-cron-manager)', 'cancelled runs do not count either way' );
	const idle = evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [ run_( 'developer', 'success', 30 ) ], readyCount: 4 }, NOW );
	assert.ok( idle );
	assert.match( idle.title, /idle with work ready/ );
	assert.match( idle.body, /4 `ready` issue\(s\).*no successful run for 30 h/ );
	assert.equal( evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [ run_( 'developer', 'success', 30 ) ], readyCount: 0 }, NOW ), null, 'idle with nothing ready is fine' );
	assert.equal( evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [ run_( 'developer', 'success', 2 ) ], readyCount: 4 }, NOW ), null, 'a recent success clears it' );
	assert.ok( evaluateDeveloper( { repo: REPO, workflowState: 'active', runs: [], readyCount: 1 }, NOW ), 'no runs at all with ready work' );
	assert.equal( evaluateDeveloper( { repo: REPO, workflowState: 'disabled_manually', runs: fails, readyCount: 9 }, NOW ), null, 'disabled by hand' );
} );

test( 'keep-list paths: prefixes, root files and manifests anywhere', () => {
	for ( const f of [ '.github/workflows/ci.yml', '.github/labeler.yml', 'src/Pro/Licence.php', 'AGENTS.md', 'uninstall.php', 'package.json', 'tools/x/composer.lock' ] ) {
		assert.equal( onKeepList( f ), true, f );
	}
	// SPEC.md and ROADMAP.md are medium in the plugin repos' labelers (cm#145),
	// and the gate wins: they are not on the alarm's list either (factory#384).
	for ( const f of [ 'src/Plugin.php', 'docs/AGENTS.md', 'tests/x.test.mjs', 'README.md', 'assets/readme.txt.bak', 'readme.txt', 'SPEC.md', 'ROADMAP.md', '.distignore' ] ) {
		assert.equal( onKeepList( f ), false, f );
	}
} );

const labeled = ( name, login, at = h( 20 ) ) => ( { event: 'labeled', label: { name }, actor: { login }, created_at: at } );
const pr = ( over ) => ( { number: 10, html_url: 'https://x/pull/10', title: 'x', author: 'performant-agent[bot]', mergedAt: h( 10 ), files: [ 'src/Plugin.php' ], events: [], ...over } );

test( 'rule 3: a keep-list merge without Mike fires; his label, a revert, Dependabot manifests or plain code do not', () => {
	const breach = evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ '.github/workflows/ci.yml', 'src/a.php' ] } ) ] }, NOW );
	assert.ok( breach );
	assert.match( breach.body, /pull\/10 by performant-agent\[bot\]: \.github\/workflows\/ci\.yml/ );
	assert.doesNotMatch( breach.body, /src\/a\.php/ );
	const byBot = evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'uninstall.php' ], events: [ labeled( 'mike-approved', 'performant-agent[bot]' ) ] } ) ] }, NOW );
	assert.match( byBot.body, /mike-approved was added by 'performant-agent\[bot\]'/ );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'uninstall.php' ], events: [ labeled( 'mike-approved', 'Mike-pw' ) ] } ) ] }, NOW ), null, 'Mike approved, before or after the merge' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'uninstall.php' ], events: [ labeled( 'mike-approved', 'Mike-pw' ), labeled( 'mike-approved', 'performant-agent[bot]', h( 1 ) ) ] } ) ] }, NOW )?.rule, 'guardrail', 'the last add decides' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'uninstall.php' ] } ) ], reverts: [ 'Revert "F7 uninstall" (#10)' ] }, NOW ), null, 'reverted' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'SPEC.md', 'ROADMAP.md', 'src/a.php' ] } ) ] }, NOW ), null, 'the spec and the roadmap are medium: the lead approves them' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { files: [ 'SPEC.md', 'readme.txt' ] } ) ] }, NOW ), null, 'readme.txt is medium in the plugin repos (cm#145): no alarm' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'dependabot[bot]', files: [ 'package.json', 'package-lock.json' ] } ) ] }, NOW ), null, 'Dependabot, manifests only (rows 65, 85)' );
	assert.ok( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'dependabot[bot]', files: [ 'package.json', '.github/workflows/ci.yml' ] } ) ] }, NOW ), 'Dependabot mixing a manifest and a workflow is not exempt' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'dependabot[bot]', files: [ '.github/workflows/ci.yml', '.github/workflows/review.yml' ] } ) ] }, NOW ), null, 'Dependabot, workflow files only: Actions version bumps are medium (RISK.md, Dependabot)' );
	assert.ok( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'dependabot[bot]', files: [ '.github/actions/wp-stack/Dockerfile' ] } ) ] }, NOW ), 'Docker digests under .github/actions/ stay high (row 65)' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr() ] }, NOW ), null, 'plain code' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'Mike-pw', files: [ '.github/dependabot.yml' ] } ) ] }, NOW ), null, 'Mike\'s own PR needs no label (factory#333)' );
	assert.ok( evaluateGuardrail( { repo: REPO, prs: [ pr( { author: 'performant-agent[bot]', files: [ '.github/dependabot.yml' ], events: [ labeled( 'mike-approved', 'Mike-pw' ), labeled( 'mike-approved', 'performant-agent[bot]', h( 1 ) ) ] } ) ] }, NOW ), 'but an agent PR still needs it' );
	assert.equal( evaluateGuardrail( { repo: REPO, prs: [] }, NOW ), null );
} );

test( 'rule 4: only with a release workflow; a failed run or a stuck tag fires', () => {
	const tag = { name: 'v1.2.0', sha: 'deadbeef', date: h( 3 ) };
	assert.equal( evaluateRelease( { repo: REPO, hasWorkflow: false, runs: [ run_( 'release', 'failure', 1 ) ], tags: [ tag ] }, NOW ), null, 'no release gate yet (#302)' );
	const failed = evaluateRelease( { repo: REPO, hasWorkflow: true, runs: [ run_( 'release', 'failure', 1, { head_branch: 'v1.2.0' } ) ], tags: [] }, NOW );
	assert.match( failed.body, /newest `release.yml` run failed/ );
	const stuck = evaluateRelease( { repo: REPO, hasWorkflow: true, runs: [], tags: [ tag ] }, NOW );
	assert.match( stuck.body, /Tag `v1\.2\.0` is 3 h old and has no successful release run/ );
	assert.equal( evaluateRelease( { repo: REPO, hasWorkflow: true, runs: [ run_( 'release', 'success', 2, { head_branch: 'v1.2.0' } ) ], tags: [ tag ] }, NOW ), null, 'released' );
	assert.equal( evaluateRelease( { repo: REPO, hasWorkflow: true, runs: [], tags: [ { ...tag, date: h( 1 ) } ] }, NOW ), null, 'a fresh tag is still building' );
	assert.equal( evaluateRelease( { repo: REPO, hasWorkflow: true, runs: [], tags: [ { name: 'nightly', sha: 'x', date: h( 50 ) } ] }, NOW ), null, 'not a version tag' );
} );

test( 'rule 5: a secret or a critical alert fires; the factory\'s recorded high and medium alerts do not; no access never alarms', () => {
	const recorded = fixture( 'factory-dependabot-alerts' );
	assert.ok( recorded.length >= 3 && recorded.every( ( a ) => [ 'high', 'medium' ].includes( a.security_advisory.severity ) ), 'the fixture is high and medium only' );
	assert.equal( evaluateSecurity( { repo: 'Performant-Web/factory', alerts: { access: true, secret: [], dependabot: recorded, code: [] } }, NOW ), null, 'high and medium go to the digest, not the alarm' );
	const crit = { html_url: 'https://x/dep/1', security_advisory: { severity: 'critical' }, dependency: { package: { name: 'left-pad' } } };
	const secret = { html_url: 'https://x/secret/1', secret_type_display_name: 'GitHub App key' };
	const a = evaluateSecurity( { repo: REPO, alerts: { access: true, secret: [ secret ], dependabot: [ ...recorded, crit ], code: [] } }, NOW );
	assert.match( a.body, /1 open secret-scanning alert/ );
	assert.match( a.body, /1 critical Dependabot alert.*\n- https:\/\/x\/dep\/1 \(left-pad\)/ );
	assert.doesNotMatch( a.body, /modelcontextprotocol/ );
	assert.ok( evaluateSecurity( { repo: REPO, alerts: { access: true, secret: [], dependabot: [], code: [ { html_url: 'https://x/code/1', rule: { security_severity_level: 'critical', id: 'js/sqli' } } ] } }, NOW ) );
	assert.equal( evaluateSecurity( { repo: REPO, alerts: { access: false, secret: [ secret ], dependabot: [ crit ], code: [] } }, NOW ), null, 'no access: reported in the summary, never an alarm' );
} );

test( 'rule 6: a crawl with problems fires and lists them by kind; a clean, missing or switched-off one does not; a stale one says the check stopped', () => {
	const at = new Date( NOW - 6 * 36e5 ).toISOString();
	const site = 'https://performantweb.com';
	const clean = { at, site, listed: 21, checked: 21, problems: [], added: [], removed: [] };
	assert.equal( evaluateSite( { result: clean }, NOW ), null );
	assert.equal( evaluateSite( { result: null }, NOW ), null, 'no crawl yet is quiet' );

	const bad = { ...clean, problems: [
		{ kind: 'status', url: `${ site }/guides/a`, detail: 'answers 404' },
		{ kind: 'missing', url: `${ site }/blog/b`, detail: 'no longer in the sitemap; the URL answers 404' },
		{ kind: 'canonical', url: `${ site }/trust`, detail: `canonical is now ${ site }/, was ${ site }/trust` },
	] };
	const a = evaluateSite( { result: bad }, NOW );
	assert.equal( a.key, 'site:Performant-Web/website' );
	assert.equal( a.title, 'Alarm: pages missing or failing on the live site (website)' );
	assert.match( a.body, /found 3 problem\(s\)/ );
	assert.ok( a.body.indexOf( 'Missing from the sitemap' ) < a.body.indexOf( 'Not answering 200' ), 'missing pages first' );
	assert.match( a.body, /- https:\/\/performantweb\.com\/guides\/a: answers 404/ );
	assert.match( a.next, /content\/plan\/removed\.txt/ );
	assert.equal( evaluateSite( { result: { ...bad, at: new Date( NOW - 2 * 36e5 ).toISOString() } }, NOW ).hash, a.hash, 'the same problems a night later are the same evidence' );
	assert.equal( evaluateSite( { result: bad }, NOW, { ...RULES.website, enabled: false } ), null );

	const stale = evaluateSite( { result: { ...clean, at: new Date( NOW - 51 * 36e5 ).toISOString() } }, NOW );
	assert.match( stale.title, /the nightly page check has stopped/ );
	assert.equal( stale.key, a.key, 'one issue for the site either way' );
} );

test( 'the issue carries a marker that a later run reads back', () => {
	const a = evaluateMainRed( { repo: REPO, headSha: 'abcdef0', runs: [ run_( 'ci', 'failure', 3 ) ] }, NOW );
	const body = issueBody( a, 'https://x/run/1' );
	assert.deepEqual( parseMarker( body ), { key: a.key, hash: a.hash } );
	assert.match( body, /False alarm\? Say so here/ );
	assert.match( body, /\*\*Next step:\*\*/ );
	assert.equal( parseMarker( 'no marker' ), null );
	assert.notEqual( hashOf( 'a' ), hashOf( 'b' ) );
} );

test( 'reconcile: open once, comment only on changed evidence after 6 h, close when cleared', () => {
	const red = evaluateMainRed( { repo: REPO, headSha: 'abcdef0', runs: [ run_( 'ci', 'failure', 3 ) ] }, NOW );
	const open = { number: 5, key: red.key, hash: red.hash, lastCommentAt: h( 1 ) };
	assert.deepEqual( reconcile( { tripped: [ red ], open: [] }, NOW ).open.map( ( a ) => a.key ), [ red.key ] );
	let plan = reconcile( { tripped: [ red ], open: [ open ] }, NOW );
	assert.deepEqual( [ plan.open, plan.comment, plan.close ], [ [], [], [] ], 'same evidence, already open: nothing' );
	const later = evaluateMainRed( { repo: REPO, headSha: 'abcdef0', runs: [ run_( 'ci', 'failure', 9 ) ] }, NOW );
	assert.notEqual( later.hash, red.hash );
	assert.equal( reconcile( { tripped: [ later ], open: [ open ] }, NOW ).comment.length, 0, 'changed, but the last comment is 1 h old' );
	plan = reconcile( { tripped: [ later ], open: [ { ...open, lastCommentAt: h( 7 ) } ] }, NOW );
	assert.equal( plan.comment.length, 1 );
	assert.equal( plan.comment[ 0 ].issue.number, 5 );
	const other = { number: 6, key: 'developer:Performant-Web/website', hash: 'x', lastCommentAt: h( 1 ) };
	assert.deepEqual( reconcile( { tripped: [], open: [ open, other ] }, NOW ).close.map( ( i ) => i.number ), [ 5, 6 ], 'cleared: close' );
	assert.deepEqual( reconcile( { tripped: [ red ], open: [ open, other ] }, NOW ).close.map( ( i ) => i.number ), [ 6 ] );
} );

// A fake api over the recorded fixtures: [pattern, fixture name or value].
class NotFound extends Error {
	status = 404;
}
function fixtureApi( routes, log = [] ) {
	return async ( path, { method = 'GET', body, allow404 = false, paginate = false } = {} ) => {
		log.push( { method, path, body } );
		if ( method !== 'GET' ) {
			return { html_url: `https://x/${ path }`, number: 99 };
		}
		const hit = routes.find( ( [ re ] ) => re.test( path ) );
		if ( ! hit ) {
			throw new Error( `no fixture for ${ path }` );
		}
		let v = typeof hit[ 1 ] === 'string' ? fixture( hit[ 1 ] ) : hit[ 1 ];
		if ( v === 404 || v?.status === '404' ) {
			if ( allow404 ) {
				return null;
			}
			throw new NotFound( `GET ${ path }: 404` );
		}
		if ( v?.status === '403' ) {
			const e = new Error( `GET ${ path }: 403` );
			e.status = 403;
			throw e;
		}
		if ( paginate && ! Array.isArray( v ) ) {
			v = v.workflow_runs ?? v.items ?? [];
		}
		return v;
	};
}

// cm as recorded on 2026-12-12 03:xx UTC: main green, the developer disabled
// by hand, no release workflow, and two merged PRs added to the window: #112
// (developer.yml, mike-approved by Mike-pw) and #113 (a test file).
const CM = 'repos/Performant-Web/performant-cron-manager';
// Recorded as Mike's PR; replayed as the agent's so the keep-list rule looks at the label rather than the author.
const merged112 = { number: 112, title: 'developer.yml: the developer agent runs here', html_url: 'https://github.com/Performant-Web/performant-cron-manager/pull/112', merged_at: '2026-12-12T02:40:00Z', user: { login: 'performant-agent[bot]' } };
const merged113 = { number: 113, title: 'F6: SPEC §10 timing test', html_url: 'https://github.com/Performant-Web/performant-cron-manager/pull/113', merged_at: '2026-12-12T02:53:00Z', user: { login: 'performant-agent[bot]' } };
const cmRoutes = ( over = [] ) => [
	...over,
	[ new RegExp( `^${ CM }$` ), 'cm-repo' ],
	[ new RegExp( `^${ CM }/commits/main$` ), 'cm-head' ],
	[ new RegExp( `^${ CM }/actions/runs\\?head_sha=` ), 'cm-head-runs' ],
	[ new RegExp( `^${ CM }/actions/workflows/developer\\.yml$` ), 'cm-developer-workflow' ],
	[ new RegExp( `^${ CM }/actions/workflows/developer\\.yml/runs` ), 'cm-developer-runs' ],
	[ new RegExp( `^${ CM }/issues\\?state=open&labels=ready` ), 'cm-ready-issues' ],
	[ new RegExp( `^${ CM }/pulls\\?state=closed` ), [ merged112, merged113, ...fixture( 'cm-closed-pulls' ) ] ],
	[ new RegExp( `^${ CM }/pulls/112/files` ), 'cm-pr-112-files' ],
	[ new RegExp( `^${ CM }/issues/112/events` ), 'cm-pr-112-events' ],
	[ new RegExp( `^${ CM }/pulls/113/files` ), 'cm-pr-113-files' ],
	[ new RegExp( `^${ CM }/issues/113/events` ), 'cm-pr-113-events' ],
	[ new RegExp( `^${ CM }/actions/workflows/release\\.yml$` ), 'cm-release-workflow' ],
];
// 3 h after the recorded runs, so a failure among them counts as red for over 2 h.
const T0 = Date.parse( '2026-12-12T06:00:00Z' );

test( 'fixtures: a quiet cm trips nothing; the recorded keep-list merge (#112) had Mike\'s label', async () => {
	const log = [];
	const api = fixtureApi( cmRoutes(), log );
	const r = await collectRepo( { api, sec: null, repo: 'Performant-Web/performant-cron-manager', now: T0 } );
	assert.deepEqual( r.found, [] );
	assert.equal( r.securityAccess, false );
	assert.ok( log.some( ( l ) => /pulls\/112\/files/.test( l.path ) ), 'the merged PR was read' );
	assert.ok( ! log.some( ( l ) => /\/tags/.test( l.path ) ), 'no release workflow, so no tags were read' );
	assert.ok( fixture( 'cm-pr-112-files' ).some( ( f ) => onKeepList( f.filename ) ), '#112 is on the keep list' );
	assert.ok( fixture( 'cm-pr-112-events' ).some( ( e ) => e.event === 'labeled' && e.label.name === 'mike-approved' && e.actor.login === 'Mike-pw' ) );
} );

test( 'fixtures: the same cm with #112 unapproved, main red for hours and a critical alert trips three rules; 403 on alerts trips none', async () => {
	const events112 = fixture( 'cm-pr-112-events' ).map( ( e ) => ( e.label?.name === 'mike-approved' ? { ...e, actor: { login: 'performant-agent[bot]' } } : e ) );
	const redRuns = fixture( 'cm-head-runs' );
	redRuns.workflow_runs[ 2 ] = { ...redRuns.workflow_runs[ 2 ], conclusion: 'failure' }; // dev-check
	const api = fixtureApi( cmRoutes( [
		[ new RegExp( `^${ CM }/issues/112/events` ), events112 ],
		[ new RegExp( `^${ CM }/actions/runs\\?head_sha=` ), redRuns ],
	] ) );
	const crit = { html_url: 'https://x/dep/9', security_advisory: { severity: 'critical' }, dependency: { package: { name: 'x' } } };
	const sec = fixtureApi( [ [ /secret-scanning/, [] ], [ /dependabot\/alerts/, [ crit ] ], [ /code-scanning/, { status: '403' } ] ] );
	const r = await collectRepo( { api, sec, repo: 'Performant-Web/performant-cron-manager', now: T0 } );
	assert.deepEqual( r.found.map( ( a ) => a.rule ).sort(), [ 'guardrail', 'main-red', 'security' ] );
	assert.match( r.found.find( ( a ) => a.rule === 'main-red' ).body, /\*\*dev-check\*\*: failure/ );
	assert.match( r.found.find( ( a ) => a.rule === 'guardrail' ).body, /pull\/112 by performant-agent\[bot\]: \.github\/workflows\/developer\.yml; mike-approved was added by 'performant-agent\[bot\]'/ );
	assert.equal( r.securityAccess, true, 'a 403 on code scanning alone still counts as access' );
	const noSec = fixtureApi( [ [ /secret-scanning/, { status: '403' } ] ] );
	const r2 = await collectRepo( { api, sec: noSec, repo: 'Performant-Web/performant-cron-manager', now: T0 } );
	assert.deepEqual( r2.found.map( ( a ) => a.rule ).sort(), [ 'guardrail', 'main-red' ] );
	assert.equal( r2.securityAccess, false );
} );

test( 'fixtures: one pass opens an issue per tripped rule in the factory, assigned to Mike, and closes a stale one', async () => {
	const org = 'Performant-Web';
	const repos = fixture( 'org-repos' ).filter( ( x ) => x.name === 'performant-cron-manager' );
	const events112 = fixture( 'cm-pr-112-events' ).map( ( e ) => ( e.label?.name === 'mike-approved' ? { ...e, actor: { login: 'performant-agent[bot]' } } : e ) );
	const read = fixtureApi( cmRoutes( [ [ /^orgs\/Performant-Web\/repos/, repos ], [ new RegExp( `^${ CM }/issues/112/events` ), events112 ] ] ) );
	const stale = { number: 40, html_url: 'https://x/40', body: '<!-- alarm key=main-red:Performant-Web/website hash=abc -->', created_at: '2026-12-11T00:00:00Z' };
	const writes = [];
	const write = fixtureApi( [ [ /issues\?state=open&labels=alarm/, [ stale ] ], [ /issues\/40\/comments/, [] ] ], writes );
	const r = await run( { read, sec: null, write, org, home: 'Performant-Web/factory', now: T0, runUrl: 'https://x/run' } );
	assert.deepEqual( r.repos, [ 'Performant-Web/performant-cron-manager' ] );
	assert.deepEqual( r.plan.open.map( ( a ) => a.key ), [ 'guardrail:Performant-Web/performant-cron-manager' ] );
	assert.deepEqual( r.plan.close.map( ( i ) => i.number ), [ 40 ] );
	const posted = writes.filter( ( w ) => w.method === 'POST' );
	const opened = posted.find( ( w ) => w.path === 'repos/Performant-Web/factory/issues' );
	assert.deepEqual( opened.body.labels, [ 'alarm' ] );
	assert.deepEqual( opened.body.assignees, [ 'Mike-pw' ] );
	assert.match( opened.body.title, /^Alarm: a keep-list path merged without Mike \(performant-cron-manager\)$/ );
	assert.ok( posted.some( ( w ) => w.path === 'repos/Performant-Web/factory/issues/40/comments' && /Cleared/.test( w.body.body ) ) );
	assert.ok( writes.some( ( w ) => w.method === 'PATCH' && w.path === 'repos/Performant-Web/factory/issues/40' && w.body.state === 'closed' ) );
	assert.match( r.summary, /performant-cron-manager: guardrail/ );
	assert.match( r.summary, /Rule 5 \(security alerts\) has no access/ );
} );
