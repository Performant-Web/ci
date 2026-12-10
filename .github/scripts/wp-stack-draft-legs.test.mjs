// Contract tests for wp-stack.yml's draft legs:
// on a draft PR, a caller that opts in tests only the most-common entry; the
// other legs report their required names and skip their steps, never by a
// job-level `if`. Marking the PR ready and every push to a ready PR run the
// full matrix. Run: node --test '.github/scripts/*.test.mjs'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const yml = readFileSync( new URL( '../workflows/wp-stack.yml', import.meta.url ), 'utf8' );
const job = ( id ) => {
	const rest = yml.slice( yml.search( new RegExp( `^ {2}${ id }:$`, 'm' ) ) + 1 );
	const end = rest.search( /^ {2}[A-Za-z0-9_-]+:$/m );
	return end >= 0 ? rest.slice( 0, end ) : rest;
};

test( 'drafts-most-common-only is an opt-in boolean input, off by default', () => {
	assert.match( yml, /^ {6}drafts-most-common-only:\n {8}description: .+\n {8}type: boolean\n {8}default: false$/m );
} );

test( 'the draft reason is set only for a draft pull request, and only when the caller opts in', () => {
	const matrix = job( 'matrix' );
	assert.match( matrix, /^ {6}draft-reason: \$\{\{ steps\.skip\.outputs\.draft-reason \}\}$/m );
	assert.match( matrix, /DRAFT: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.draft == true && inputs\.drafts-most-common-only \}\}/ );
	assert.match( matrix, /echo "draft-reason=\$draft" >> "\$GITHUB_OUTPUT"/ );
} );

test( 'each leg skips by its own reason: most-common never takes the draft reason', () => {
	const tests = job( 'tests' );
	assert.doesNotMatch( tests, /^ {4}if:/m, 'no job-level if: a skipped job reports success under its required name' );
	assert.match( tests, /^ {6}SKIP_REASON: \$\{\{ needs\.matrix\.outputs\.skip-reason \|\| \(matrix\.name != 'most-common' && needs\.matrix\.outputs\.draft-reason \|\| ''\) \}\}$/m );
	// Every step decides by the leg's reason, not the matrix-wide one.
	assert.doesNotMatch( tests, /if: .*needs\.matrix\.outputs\.skip-reason/ );
	const ifs = [ ...tests.matchAll( /^ {8}if: (.*)$/gm ) ].map( ( m ) => m[ 1 ] );
	assert.ok( ifs.length >= 10 );
	for ( const cond of ifs ) {
		assert.match( cond, /env\.SKIP_REASON (==|!=) ''/, cond );
	}
} );
