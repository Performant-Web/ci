// Live self-test, second half (failure-annotations-selftest.yml): reads
// the annotations of the "failing fixture" job through the API the agent uses
// (`gh api repos/<owner>/<repo>/check-runs/<id>/annotations`) and checks that
// they carry the failures and none of the planted credentials.
//
// Env: GH_TOKEN, REPO (owner/name), RUN_ID, RUN_ATTEMPT.

const { GH_TOKEN, REPO, RUN_ID, RUN_ATTEMPT = '1' } = process.env;
const JOB = 'failing fixture';
const PLANTED = [ 'Fixture-Pass-91kd-not-real', 'fixture-admin%7C1765250000%7Cabc123', 'Zml4dHVyZS1hZG1pbjpGaXh0dXJlLVBhc3MtOTFrZA==' ];

async function get( path ) {
	const res = await fetch( `https://api.github.com/repos/${ REPO }/${ path }`, {
		headers: { Authorization: `Bearer ${ GH_TOKEN }`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
	} );
	if ( ! res.ok ) {
		throw new Error( `GET ${ path }: ${ res.status } ${ await res.text() }` );
	}
	return res.json();
}

const { jobs } = await get( `actions/runs/${ RUN_ID }/attempts/${ RUN_ATTEMPT }/jobs?per_page=100` );
const job = jobs.find( ( j ) => j.name === JOB );
if ( ! job ) {
	throw new Error( `No "${ JOB }" job in run ${ RUN_ID }: ${ jobs.map( ( j ) => j.name ).join( ', ' ) }` );
}
// A job's id is its check run's id.
const notes = await get( `check-runs/${ job.id }/annotations?per_page=100` );
for ( const n of notes ) {
	console.log( `--- ${ n.annotation_level }: ${ n.title }\n${ n.message }` );
}

const failures = [];
const expect = ( ok, what ) => ok || failures.push( what );
const note = ( title ) => notes.find( ( n ) => n.title === title && n.annotation_level === 'failure' );
const tests = note( 'tests failed' );
expect( tests, 'an error annotation titled "tests failed"' );
expect( tests?.message.includes( 'Failed asserting that 401 is identical to 200.' ), 'the PHPUnit failure' );
expect( tests?.message.includes( 'FailingTest.php:' ), 'the PHPUnit failure\'s file and line' );
expect( tests?.message.includes( 'runs an event now' ) && tests?.message.includes( 'Event queued.' ), 'the Playwright failure' );
expect( tests?.message.includes( 'failing.spec.mjs:' ), 'the Playwright failure\'s file and line' );
const fatal = note( 'PHP fatal errors in debug-tests.log' );
expect( fatal, 'an error annotation titled "PHP fatal errors in debug-tests.log"' );
expect( fatal?.message.includes( 'Call to undefined function performant_selftest_missing_function()' ), 'the PHP fatal' );
expect( fatal?.message.includes( 'thrown in' ), 'the fatal\'s stack trace' );
for ( const n of notes ) {
	for ( const p of PLANTED ) {
		expect( ! `${ n.title }\n${ n.message }`.includes( p ), `no planted credential in "${ n.title }"` );
	}
}
expect( notes.some( ( n ) => n.message.includes( '[redacted]' ) ), 'the planted credentials show as [redacted]' );

if ( failures.length ) {
	console.log( `::error::Missing from the annotations: ${ failures.join( '; ' ) }` );
	process.exit( 1 );
}
console.log( `Passed: ${ notes.length } annotations on ${ job.html_url }, readable through the API, credentials redacted.` );
