// Creates one account per role on both wp-env sites: a random
// password, a REST application password and a Playwright storageState each.
// Test values only, new every run, and never printed: passwords are made by
// PHP inside the container and reach only files in $WP_STACK_DIR/accounts
// (owner-only), and each is masked in the job log in case anything echoes it.
//
// Run from the repo's wp-env directory after `wp-env start`. Safe to run
// again, e.g. after PHPUnit has reinstalled the tests site (it then also
// re-activates the plugins the development site has active):
//   node "$WP_STACK_DIR/bin/accounts.mjs"

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROLES = [ 'administrator', 'editor', 'author', 'subscriber', 'shop_manager' ];
const SITES = {
	development: { cli: 'cli', url: `http://localhost:${ process.env.WP_ENV_PORT || '8888' }` },
	tests: { cli: 'tests-cli', url: `http://localhost:${ process.env.WP_ENV_TESTS_PORT || '8889' }` },
};

// No single quotes inside: the code is one argument, passed as is. Roles that
// don't exist on the site (shop_manager without WooCommerce) are skipped.
const php = `
$out = array();
foreach ( ${ JSON.stringify( ROLES ) } as $role ) {
	if ( ! get_role( $role ) ) {
		continue;
	}
	$login    = "wp-stack-" . str_replace( "_", "-", $role );
	$password = wp_generate_password( 32, false );
	$user     = get_user_by( "login", $login );
	if ( $user ) {
		wp_update_user( array( "ID" => $user->ID, "user_pass" => $password, "role" => $role ) );
		$id = $user->ID;
	} else {
		$id = wp_insert_user( array(
			"user_login"   => $login,
			"user_pass"    => $password,
			"user_email"   => $login . "@example.test",
			"display_name" => "wp-stack " . $role,
			"role"         => $role,
		) );
		if ( is_wp_error( $id ) ) {
			WP_CLI::error( $id );
		}
	}
	foreach ( WP_Application_Passwords::get_user_application_passwords( $id ) as $item ) {
		if ( "wp-stack" === $item["name"] ) {
			WP_Application_Passwords::delete_application_password( $id, $item["uuid"] );
		}
	}
	$app = WP_Application_Passwords::create_new_application_password( $id, array( "name" => "wp-stack" ) );
	if ( is_wp_error( $app ) ) {
		WP_CLI::error( $app );
	}
	$out[ $role ] = array( "username" => $login, "password" => $password, "application_password" => $app[0] );
}
echo "@@WP_STACK@@" . wp_json_encode( $out ) . "@@END@@";
`;

function createUsers( cli ) {
	const stdout = execFileSync( 'npx', [ 'wp-env', 'run', cli, 'wp', 'eval', php ], {
		encoding: 'utf8',
		stdio: [ 'ignore', 'pipe', 'inherit' ],
	} );
	const json = /@@WP_STACK@@(.*?)@@END@@/s.exec( stdout );
	if ( ! json ) {
		// Don't print stdout: it may hold passwords.
		throw new Error( `Creating accounts on ${ cli } returned no result.` );
	}
	return JSON.parse( json[ 1 ] );
}

function parseSetCookie( header ) {
	const [ pair, ...attrs ] = header.split( ';' ).map( ( s ) => s.trim() );
	const eq = pair.indexOf( '=' );
	const cookie = { name: pair.slice( 0, eq ), value: pair.slice( eq + 1 ), domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
	for ( const attr of attrs ) {
		const [ key, value = '' ] = attr.split( '=' );
		switch ( key.toLowerCase() ) {
			case 'path':
				cookie.path = value;
				break;
			case 'expires':
				cookie.expires = Math.floor( new Date( value ).getTime() / 1000 );
				break;
			case 'httponly':
				cookie.httpOnly = true;
				break;
			case 'secure':
				cookie.secure = true;
				break;
			case 'samesite':
				cookie.sameSite = value.charAt( 0 ).toUpperCase() + value.slice( 1 ).toLowerCase();
				break;
		}
	}
	return cookie;
}

// Logs in through wp-login.php, as a browser would, and returns the cookies
// in Playwright's storageState format.
async function storageState( url, username, password ) {
	const testCookie = { name: 'wordpress_test_cookie', value: 'WP%20Cookie%20check', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
	const res = await fetch( `${ url }/wp-login.php`, {
		method: 'POST',
		redirect: 'manual',
		headers: { Cookie: `${ testCookie.name }=${ testCookie.value }` },
		body: new URLSearchParams( { log: username, pwd: password, rememberme: 'forever', 'wp-submit': 'Log In', redirect_to: `${ url }/wp-admin/`, testcookie: '1' } ),
	} );
	const cookies = res.headers.getSetCookie().map( parseSetCookie ).filter( ( c ) => c.value && c.value !== 'deleted' && c.value !== '+' );
	if ( res.status !== 302 || ! cookies.some( ( c ) => c.name.startsWith( 'wordpress_logged_in_' ) ) ) {
		throw new Error( `Login as ${ username } at ${ url } failed (HTTP ${ res.status }).` );
	}
	return { cookies: [ testCookie, ...cookies ], origins: [] };
}

const dir = join( process.env.WP_STACK_DIR, 'accounts' );
mkdirSync( join( dir, 'storage-states' ), { recursive: true } );
chmodSync( dir, 0o700 );
chmodSync( join( dir, 'storage-states' ), 0o700 );
const write = ( path, data ) => {
	writeFileSync( path, JSON.stringify( data, null, 2 ) + '\n', { mode: 0o600 } );
	chmodSync( path, 0o600 );
};

// PHPUnit's install script reinstalls the tests site, which leaves every plugin
// inactive there: ours and the companions (WooCommerce and the rest). The e2e
// specs run against the tests site, so they then failed with "requires
// WooCommerce" or a 404 from our own REST route. Make the tests site's active
// plugins match the development site's again before the accounts (whose roles,
// like shop_manager, can come from those plugins).
function wpCli( cli, args ) {
	return execFileSync( 'npx', [ 'wp-env', 'run', cli, 'wp', ...args ], { encoding: 'utf8', stdio: [ 'ignore', 'pipe', 'inherit' ] } );
}
const names = ( cli, status ) => wpCli( cli, [ 'plugin', 'list', ...( status ? [ `--status=${ status }` ] : [] ), '--field=name' ] ).split( '\n' ).map( ( s ) => s.trim() ).filter( ( s ) => /^[a-z0-9._-]+$/.test( s ) );
// Only plugins the tests site has: some (Query Monitor) are installed on the
// development site alone.
const onTests = names( SITES.tests.cli );
const activeOnTests = names( SITES.tests.cli, 'active' );
const missing = names( SITES.development.cli, 'active' ).filter( ( name ) => onTests.includes( name ) && ! activeOnTests.includes( name ) );
if ( missing.length ) {
	console.log( `Activating on the tests site (as on the development site): ${ missing.join( ' ' ) }` );
	wpCli( SITES.tests.cli, [ 'plugin', 'activate', ...missing ] );
}

const accounts = {};
// dotenv for Playwright MCP's --secrets: it replaces these values in its tool
// responses, so they don't reach the agent's context by accident.
const dotenv = [];
for ( const [ site, { cli, url } ] of Object.entries( SITES ) ) {
	const users = createUsers( cli );
	for ( const [ role, user ] of Object.entries( users ) ) {
		if ( process.env.GITHUB_ACTIONS ) {
			console.log( `::add-mask::${ user.password }` );
			console.log( `::add-mask::${ user.application_password }` );
		}
		user.storage_state = join( dir, 'storage-states', `${ site }-${ role }.json` );
		const state = await storageState( url, user.username, user.password );
		write( user.storage_state, state );
		const key = `WP_${ site }_${ role }`.toUpperCase();
		dotenv.push( `${ key }_PASSWORD=${ user.password }`, `${ key }_APPLICATION_PASSWORD=${ user.application_password }` );
		state.cookies.filter( ( c ) => /^wordpress_(logged_in_|sec_|[0-9a-f]{32}$)/.test( c.name ) ).forEach( ( c, i ) => {
			dotenv.push( `${ key }_COOKIE_${ i }=${ c.value }` );
		} );
	}
	accounts[ site ] = { url, users };
	console.log( `${ site }: ${ Object.values( users ).map( ( u ) => u.username ).join( ', ' ) }` );
}
write( join( dir, 'accounts.json' ), accounts );
// The same without credentials, for the agent, which can't read accounts/.
const roles = Object.fromEntries( Object.entries( accounts ).map( ( [ site, { url, users } ] ) => [
	site,
	{ url, users: Object.fromEntries( Object.entries( users ).map( ( [ role, u ] ) => [ role, u.username ] ) ) },
] ) );
writeFileSync( join( process.env.WP_STACK_DIR, 'roles.json' ), JSON.stringify( roles, null, 2 ) + '\n' );
writeFileSync( join( dir, 'secrets.env' ), dotenv.join( '\n' ) + '\n', { mode: 0o600 } );
chmodSync( join( dir, 'secrets.env' ), 0o600 );
console.log( `Credentials: ${ join( dir, 'accounts.json' ) } (not uploaded)` );
