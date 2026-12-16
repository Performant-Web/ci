// Tests for the per-PR review's script gate (factory#305, #328): the guard that
// decides whether a PR is reviewed at all, before any key is minted or any
// model starts, and the post step that turns a verdict into a comment and at
// most one label. Fixtures: ops/fixtures/cm-pr-117* (recorded 2026-12-12).
// The workflow contract (which job holds which secret) is tested in the repo
// that runs review.yml. Run: node --test ops
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { AGENT_BOT, diffKey, eligible, RETRY, TEAM, TEAM_LOGINS } from './review-guard.mjs';
import { parseVerdict, plan, VERDICTS } from './review-post.mjs';

const REPO = 'Performant-Web/performant-cron-manager';
const REVIEWER = 'performant-reviewer[bot]';
const fixture = ( name ) => JSON.parse( readFileSync( new URL( `./fixtures/${ name }.json`, import.meta.url ), 'utf8' ) );
const PR117 = fixture( 'cm-pr-117' );
const CHECKS117 = fixture( 'cm-pr-117-check-runs' ).check_runs;
const SHA = PR117.head.sha;

const check = ( over = {}, checks = CHECKS117, reviews = fixture( 'cm-pr-117-reviews' ) ) => eligible( { pr: { ...PR117, ...over }, repo: REPO, headSha: SHA, checks, reviews, reviewer: REVIEWER } );

test( 'the recorded PR (a member\'s, from this repo, CI green, risk:high) is eligible as high', () => {
	assert.equal( PR117.author_association, 'MEMBER' );
	assert.ok( CHECKS117.some( ( c ) => c.name === 'risk-gate' && c.conclusion === 'failure' ), 'the old gate job is red while it waits, and must not count as CI' );
	assert.deepEqual( check(), { ok: true, reason: 'ok', tier: 'high' } );
} );

// The fork-PR guard (#305's security comment): the same payload with the head
// on a fork is refused before anything else is looked at.
test( 'a fork PR is never reviewed, whatever else is true', () => {
	const r = check( { head: { ...PR117.head, repo: { full_name: 'someone/performant-cron-manager' } } } );
	assert.equal( r.ok, false );
	assert.match( r.reason, /not Performant-Web\/performant-cron-manager: Mike reviews outside PRs/ );
	assert.equal( check( { head: { ...PR117.head, repo: null } } ).ok, false, 'a deleted fork' );
} );

test( 'only the team or our agent is reviewed', () => {
	assert.deepEqual( TEAM, [ 'OWNER', 'MEMBER', 'COLLABORATOR' ] );
	for ( const a of TEAM ) {
		assert.equal( check( { author_association: a, user: { login: 'someone' } } ).ok, true, a );
	}
	assert.equal( AGENT_BOT, 'performant-agent[bot]' );
	assert.equal( check( { author_association: 'NONE', user: { login: AGENT_BOT } } ).ok, true, 'our agent' );
	assert.equal( check( { author_association: 'CONTRIBUTOR', user: { login: 'dependabot[bot]' } } ).ok, true, 'Dependabot: medium, and nobody else reviews it in plugin repos (round 5, factory#402)' );
	for ( const a of [ 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE' ] ) {
		const r = check( { author_association: a, user: { login: 'outsider' } } );
		assert.equal( r.ok, false, a );
		assert.match( r.reason, /outsider \(.*\) is not the team or our agent/ );
	}
	// The first live run: GITHUB_TOKEN saw Mike as CONTRIBUTOR (cm run 48932416932).
	assert.deepEqual( TEAM_LOGINS, [ 'Mike-pw' ] );
	assert.equal( check( { author_association: 'CONTRIBUTOR', user: { login: 'Mike-pw' } } ).ok, true, 'the team by login, whatever the token sees' );
	assert.equal( check( { author_association: 'CONTRIBUTOR', user: { login: 'mike-pw-fan' } } ).ok, false );
	assert.equal( check( { author_association: 'CONTRIBUTOR', user: { login: 'Mike-pw' }, head: { ...PR117.head, repo: { full_name: 'someone/x' } } } ).ok, false, 'a fork is refused before the author is looked at' );
} );

test( 'not open, draft, needs-human and low are skipped; no risk label is medium', () => {
	assert.match( check( { state: 'closed' } ).reason, /not an open or merged PR/ );
	assert.match( check( { draft: true } ).reason, /draft/ );
	assert.match( check( { labels: [ { name: 'risk:medium' }, { name: 'needs-human' } ] } ).reason, /needs-human/ );
	assert.match( check( { labels: [ { name: 'risk:low' } ] } ).reason, /low risk/ );
	assert.equal( check( { labels: [] } ).tier, 'medium' );
	assert.equal( check( { labels: [ { name: 'risk:medium' } ] } ).tier, 'medium' );
} );

test( 'CI must be finished and green on the very head CI ran on; the gate and this workflow are not CI', () => {
	const moved = eligible( { pr: PR117, repo: REPO, headSha: 'b'.repeat( 40 ), checks: CHECKS117, reviews: [], reviewer: REVIEWER } );
	assert.match( moved.reason, /head is now/ );
	assert.equal( eligible( { pr: PR117, repo: REPO, headSha: '', checks: CHECKS117, reviews: [], reviewer: REVIEWER } ).ok, true, 'a manual run takes the head as it is' );
	const running = check( {}, [ ...CHECKS117, { name: 'security', status: 'in_progress' } ] );
	assert.match( running.reason, /CI still running: security/ );
	assert.match( running.reason, RETRY, 'the guard waits for this one' );
	assert.match( check( {}, [] ).reason, RETRY, 'and for CI that has not started' );
	assert.equal( check( {}, [ ...CHECKS117, { name: 'agent-files', status: 'in_progress', conclusion: 'success' } ] ).ok, true, 'a conclusion means finished, whatever the status (activity-log#78)' );
	for ( const c of [ 'failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure' ] ) {
		assert.match( check( {}, [ ...CHECKS117, { name: 'stack / tests (newest)', status: 'completed', conclusion: c } ] ).reason, /CI failed: stack \/ tests \(newest\)/, c );
	}
	const own = [ 'risk-gate', 'risk-gate (decide)', 'request-review', 're-run risk-gate', 'guard', 'review', 'post' ].map( ( name ) => ( { name, status: 'completed', conclusion: 'failure' } ) );
	assert.equal( check( {}, own ).reason, 'no CI on the head yet' );
	assert.equal( check( {}, CHECKS117.filter( ( c ) => c.conclusion !== 'failure' ) ).ok, true, 'skipped jobs (plan, add-to-board) are not failures' );
} );

test( 'one review per head', () => {
	assert.match( check( {}, CHECKS117, [ { user: { login: REVIEWER }, commit_id: SHA } ] ).reason, /already reviewed/ );
	assert.equal( check( {}, CHECKS117, [ { user: { login: REVIEWER }, commit_id: 'b'.repeat( 40 ) } ] ).ok, true, 'an older head' );
	assert.equal( check( {}, CHECKS117, [ { user: { login: 'Mike-pw' }, commit_id: SHA } ] ).ok, true, 'someone else' );
} );

test( 'parseVerdict: the last json block, one of three verdicts, a body', () => {
	assert.deepEqual( VERDICTS, [ 'good', 'not-good', 'needs-human' ] );
	const text = 'Thinking...\n```json\n{"verdict":"not-good","body":"draft"}\n```\nmore\n```json\n{"verdict": "good", "body": "Checked X.\\nY passed."}\n```\n';
	assert.deepEqual( parseVerdict( text ), { verdict: 'good', body: 'Checked X.\nY passed.' } );
	assert.throws( () => parseVerdict( 'no block' ), /no ```json verdict block/ );
	assert.throws( () => parseVerdict( '```json\n{"verdict":"approve","body":"x"}\n```' ), /verdict must be one of/ );
	assert.throws( () => parseVerdict( '```json\n{"verdict":"good","body":""}\n```' ), /no review body/ );
	assert.throws( () => parseVerdict( '```json\n{"verdict":"good"}\n```' ), /no review body/ );
} );

test( 'plan: lead-approved only for a good medium; high is for Mike; needs-human labels; not-good labels changes-requested; never mike-approved', () => {
	const good = plan( { tier: 'medium', verdict: 'good', body: 'ok', sha: SHA } );
	assert.equal( good.label, 'lead-approved' );
	assert.match( good.body, new RegExp( `^\\*\\*Lead: review\\*\\* at ${ SHA.slice( 0, 7 ) }\\. Good: approved\\.` ) );
	const high = plan( { tier: 'high', verdict: 'good', body: 'ok', sha: SHA } );
	assert.equal( high.label, null, 'the app never approves high' );
	assert.match( high.body, /^\*\*Lead: for Mike\*\* .* Recommend approve\./ );
	assert.equal( plan( { tier: 'medium', verdict: 'not-good', body: 'fix', sha: SHA } ).label, 'changes-requested', 'factory#412: a changes verdict is a label the picker resumes' );
	assert.equal( plan( { tier: 'high', verdict: 'not-good', body: 'fix', sha: SHA } ).label, 'changes-requested' );
	assert.equal( plan( { tier: 'medium', verdict: 'needs-human', body: 'why', sha: SHA } ).label, 'needs-human' );
	assert.equal( plan( { tier: 'high', verdict: 'needs-human', body: 'why', sha: SHA } ).label, 'needs-human' );
	assert.throws( () => plan( { tier: 'low', verdict: 'good', body: 'x', sha: SHA } ), /tier must be/ );
	assert.throws( () => plan( { tier: 'medium', verdict: 'mike-approved', body: 'x', sha: SHA } ), /unknown verdict/ );
	for ( const v of VERDICTS ) {
		for ( const t of [ 'medium', 'high' ] ) {
			assert.notEqual( plan( { tier: t, verdict: v, body: 'x', sha: SHA } ).label, 'mike-approved', `${ t } ${ v }` );
		}
	}
} );

// Lead 12-15 (factory#328): no review that can't change anything. Mike's label
// already settles a high PR, and a rebase or a merge from main gives a new
// head with the same diff, which the reviewer has already read.
test( 'a PR Mike has approved is not reviewed again', () => {
	const r = check( { labels: [ ...PR117.labels, { name: 'mike-approved' } ] } );
	assert.equal( r.ok, false );
	assert.match( r.reason, /mike-approved/ );
} );

test( 'a new head with the diff already reviewed is skipped', () => {
	const r = eligible( { pr: PR117, repo: REPO, headSha: SHA, checks: CHECKS117, reviews: [], reviewer: REVIEWER, sameDiffAs: 'c'.repeat( 40 ) } );
	assert.deepEqual( r, { ok: false, reason: 'already reviewed this diff at ccccccc (the head moved by a rebase or a merge from main)' } );
	assert.equal( eligible( { pr: PR117, repo: REPO, headSha: SHA, checks: CHECKS117, reviews: [], reviewer: REVIEWER, sameDiffAs: '' } ).ok, true );
} );

test( 'diffKey: the same changes give the same key, whatever the hunk positions or file order', () => {
	const a = [
		{ filename: 'src/A.php', status: 'modified', patch: '@@ -10,3 +10,4 @@ class A\n context\n+added\n-removed' },
		{ filename: 'src/B.php', status: 'added', patch: '@@ -0,0 +1,2 @@\n+one\n+two' },
	];
	const moved = [
		{ filename: 'src/B.php', status: 'added', patch: '@@ -0,0 +1,2 @@\n+one\n+two' },
		{ filename: 'src/A.php', status: 'modified', patch: '@@ -40,3 +40,4 @@ class A\n context\n+added\n-removed' },
	];
	assert.equal( diffKey( a ), diffKey( moved ) );
	assert.notEqual( diffKey( a ), diffKey( [ a[ 0 ] ] ), 'a file fewer' );
	assert.notEqual( diffKey( a ), diffKey( [ { ...a[ 0 ], patch: a[ 0 ].patch.replace( '+added', '+changed' ) }, a[ 1 ] ] ), 'a line changed' );
	assert.equal( diffKey( [ { filename: 'img.png', status: 'modified' } ] ), null, 'no patch (binary or too large): never the same' );
	assert.equal( diffKey( [] ), null, 'an empty diff is never the same' );
} );

// Factory DECISIONS row 111: before a plugin's first release a medium PR merges
// on green, and the review follows. A merged PR is still reviewed, and what the
// review finds becomes an issue, since there is no PR left to send back.
test( 'a merged PR is reviewed; a closed, unmerged one is not', () => {
	assert.equal( check( { state: 'closed', merged_at: '2026-12-16T01:00:00Z' } ).ok, true );
	assert.deepEqual( check( { state: 'closed', merged_at: null } ), { ok: false, reason: 'not an open or merged PR' } );
} );

test( 'after a merge: no label; "not good" and a direction call become an issue for the planner', () => {
	const good = plan( { tier: 'medium', verdict: 'good', body: 'ok', sha: SHA, merged: true, pr: 7, title: 'Add X' } );
	assert.equal( good.label, null );
	assert.equal( good.issue, null );
	assert.match( good.body, /^\*\*Lead: review after merge\*\* at /);
	const bad = plan( { tier: 'medium', verdict: 'not-good', body: 'Line 12 drops the nonce check.', sha: SHA, merged: true, pr: 7, title: 'Add X' } );
	assert.equal( bad.label, null );
	assert.equal( bad.issue.title, 'Review finding on #7: Add X' );
	assert.deepEqual( bad.issue.labels, [ 'agent-filed', 'review-finding' ] );
	assert.match( bad.issue.body, /Line 12 drops the nonce check\./ );
	assert.match( bad.issue.body, /#7/ );
	assert.equal( plan( { tier: 'medium', verdict: 'needs-human', body: 'q', sha: SHA, merged: true, pr: 7, title: 'Add X' } ).issue.labels[ 0 ], 'agent-filed' );
	assert.equal( plan( { tier: 'medium', verdict: 'not-good', body: 'fix', sha: SHA } ).issue, null, 'an open PR: the label, as before' );
} );
