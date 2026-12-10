// Contract tests: wp-stack.yml and the wp-stack action feed the failure
// annotations. Run: node --test .github/actions/failure-annotations
//
// GitHub gives no step its own output, so each step whose failure the agent
// must read writes its output to $RUNNER_TEMP/failure-logs/<step id>.log as it
// runs, and the annotations step reads the failed steps' files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = ( path ) => readFileSync( new URL( `../../${ path }`, import.meta.url ), 'utf8' );
const workflow = read( 'workflows/wp-stack.yml' );
const action = read( 'actions/wp-stack/action.yml' );

// The text of the step with `id`, or named `name`, up to the next step.
function step( yml, { id, name } ) {
	const lines = yml.split( '\n' );
	const at = lines.findIndex( ( l ) => ( id && [ `id: ${ id }`, `- id: ${ id }` ].includes( l.trim() ) ) || ( name && l.trim() === `- name: ${ name }` ) );
	assert.ok( at >= 0, `step ${ id ?? name }` );
	let start = at;
	while ( ! lines[ start ].trim().startsWith( '- ' ) ) {
		start--;
	}
	const indent = lines[ start ].indexOf( '-' );
	let end = start + 1;
	while ( end < lines.length && ! ( lines[ end ].indexOf( '-' ) === indent && lines[ end ].trim().startsWith( '- ' ) ) && ! /^ {0,2}\S/.test( lines[ end ] ) ) {
		end++;
	}
	return lines.slice( start, end ).join( '\n' );
}

const tees = ( text, file ) => new RegExp( `2>&1 \\| tee -a "\\$RUNNER_TEMP/failure-logs/${ file }"` ).test( text );

test( 'wp-stack.yml: Composer, npm and the tests write their output for the annotations', () => {
	for ( const id of [ 'composer', 'npm', 'tests' ] ) {
		const s = step( workflow, { id } );
		assert.ok( tees( s, `${ id }.log` ), `${ id } tees to failure-logs/${ id }.log:\n${ s }` );
		assert.match( s, /set -o pipefail/, `${ id }: the step still fails when its command does` );
	}
	assert.match( step( workflow, { id: 'stack' } ), /uses: \$\/\.github\/actions\/wp-stack/ );
} );

test( 'the wp-stack action: the steps that run plugin code write to stack.log', () => {
	for ( const name of [ 'Start wp-env', 'Activate companion plugins', 'Build the fixture' ] ) {
		assert.ok( tees( step( action, { name } ), 'stack.log' ), name );
	}
	assert.match( step( action, { name: 'Stack folder' } ), /mkdir -p "\$RUNNER_TEMP\/failure-logs"/ );
} );

test( 'wp-stack.yml annotates a failed job, after the logs are collected and before the upload', () => {
	const s = step( workflow, { name: 'Failure annotations' } );
	assert.match( s, /if: failure\(\) && env\.SKIP_REASON == ''/ );
	assert.match( s, /uses: \$\/\.github\/actions\/failure-annotations/ );
	assert.match( s, /steps: \$\{\{ toJSON\(steps\) \}\}/ );
	assert.match( s, /debug-dir: \$\{\{ inputs\.working-directory \}\}\/artifacts\/logs/ );
	const order = [ '- name: Collect logs', '- name: Failure annotations', '- name: No credentials in the upload', '- name: Upload stack report and logs' ].map( ( n ) => workflow.indexOf( n ) );
	assert.ok( order.every( ( at, i ) => at > 0 && ( i === 0 || at > order[ i - 1 ] ) ), `order: ${ order }` );
} );

test( 'the steps whose output is written are not docs-only skips: they run with a checkout', () => {
	for ( const id of [ 'composer', 'npm', 'tests' ] ) {
		assert.match( step( workflow, { id } ), /env\.SKIP_REASON == ''/, id );
	}
} );
