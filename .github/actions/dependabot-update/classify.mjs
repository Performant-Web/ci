// Is a Dependabot PR a patch or minor update that may merge itself when CI
// is green (factory#248, DECISIONS row 65)? Pure; classify.test.mjs.
//
// Yes only when every update in the PR is a semver patch or minor, a minor
// of a 0.x version counts as major, and no update is a GitHub Actions or
// Docker bump (they run with secrets). Majors, and anything unknown, wait
// for review. The input is dependabot/fetch-metadata's
// updated-dependencies-json, read from Dependabot's signed commit, not the
// PR title.

const SMALL = [ 'version-update:semver-patch', 'version-update:semver-minor' ];
const PRIVILEGED = [ 'github_actions', 'github-actions', 'docker', 'docker_compose', 'docker-compose' ];

const major = ( v ) => Number( String( v ?? '' ).replace( /^v/, '' ).split( '.' )[ 0 ] );

/** { small: boolean, reason: string } for a list of updated dependencies. */
export function classify( updates ) {
	if ( ! Array.isArray( updates ) || ! updates.length ) {
		return { small: false, reason: 'no update metadata' };
	}
	for ( const u of updates ) {
		const name = u?.dependencyName ?? '?';
		if ( PRIVILEGED.includes( u?.packageEcosystem ) ) {
			return { small: false, reason: `${ name } is a ${ u.packageEcosystem } update (runs with secrets): review` };
		}
		if ( ! SMALL.includes( u?.updateType ) ) {
			return { small: false, reason: `${ name } is ${ u?.updateType || 'an unknown update type' }: review` };
		}
		if ( u.updateType === 'version-update:semver-minor' && major( u.prevVersion ) === 0 ) {
			return { small: false, reason: `${ name } ${ u.prevVersion } -> ${ u.newVersion } is a 0.x minor, which counts as major: review` };
		}
	}
	return { small: true, reason: `${ updates.length } patch or minor update${ updates.length > 1 ? 's' : '' }` };
}

if ( import.meta.url === `file://${ process.argv[ 1 ] }` ) {
	const { appendFileSync } = await import( 'node:fs' );
	let updates = null;
	try {
		updates = JSON.parse( process.env.UPDATES || 'null' );
	} catch {}
	const r = classify( updates );
	console.log( `${ r.small ? 'Patch/minor' : 'Not patch/minor' }: ${ r.reason }` );
	appendFileSync( process.env.GITHUB_OUTPUT, `small=${ r.small }\nreason=${ r.reason.replace( /\n/g, ' ' ) }\n` );
}
