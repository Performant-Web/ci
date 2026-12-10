// Unit tests for the CI plan: what a plugin's CI runs for an event,
// so spend drops without losing coverage.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { docsOnly, planFor } from './plan.mjs';

const MONDAY = 1;
const TUESDAY = 2;

test( 'docs-only: every changed file is Markdown, docs/ or research/', () => {
	assert.equal( docsOnly( [ 'README.md', 'docs/setup.md', 'research/notes.json', 'sub/dir/NOTES.MD' ] ), true );
	assert.equal( docsOnly( [ 'README.md', 'src/Plugin.php' ] ), false );
	// readme.txt is what WordPress.org and Plugin Check read: not docs.
	assert.equal( docsOnly( [ 'readme.txt' ] ), false );
	// No file list (the API failed): never treated as docs-only.
	assert.equal( docsOnly( [] ), false );
} );

test( 'a pull request runs the PR matrix; docs-only PRs say so; .github changes are flagged', () => {
	assert.deepEqual( planFor( { event: 'pull_request', files: [ 'src/a.php' ] } ), { mode: 'pr', docs_only: false, github_changed: false, reason: 'pull request' } );
	assert.deepEqual( planFor( { event: 'pull_request', files: [ 'README.md' ] } ), { mode: 'pr', docs_only: true, github_changed: false, reason: 'pull request, docs only' } );
	assert.equal( planFor( { event: 'pull_request', files: [ '.github/workflows/ci.yml' ] } ).github_changed, true );
} );

test( 'a push to main runs lint and the most-common stack only', () => {
	assert.equal( planFor( { event: 'push', files: [] } ).mode, 'push' );
} );

test( 'the nightly runs only if main changed since the last successful nightly', () => {
	assert.deepEqual( planFor( { event: 'schedule', weekday: TUESDAY, sha: 'b', lastNightlySha: 'a' } ), { mode: 'nightly', docs_only: false, github_changed: true, reason: 'main changed since the last successful nightly (a)' } );
	assert.deepEqual( planFor( { event: 'schedule', weekday: TUESDAY, sha: 'a', lastNightlySha: 'a' } ), { mode: 'skip', docs_only: false, github_changed: true, reason: 'main unchanged since the last successful nightly (a)' } );
	// Never a successful nightly yet, or it couldn't be read: run it.
	assert.equal( planFor( { event: 'schedule', weekday: TUESDAY, sha: 'a', lastNightlySha: null } ).mode, 'nightly' );
} );

test( 'the full nightly runs weekly regardless, for new WordPress and PHP releases', () => {
	assert.deepEqual( planFor( { event: 'schedule', weekday: MONDAY, sha: 'a', lastNightlySha: 'a' } ), { mode: 'nightly', docs_only: false, github_changed: true, reason: 'weekly full run' } );
	assert.equal( planFor( { event: 'schedule', weekday: 3, weeklyDay: 3, sha: 'a', lastNightlySha: 'a' } ).mode, 'nightly' );
} );

test( 'a manual run is the full nightly', () => {
	assert.equal( planFor( { event: 'workflow_dispatch' } ).mode, 'nightly' );
} );
