<?php
/**
 * Plugin Name: WP Stack Probe
 * Description: Test-only plugin for the wp-stack self-test. Does nothing; its repo folder gives wp-env a plugin to map.
 * Version: 0.0.0
 * Requires PHP: 8.0
 * License: GPL-2.0-or-later
 *
 * @package WpStackProbe
 */

defined( 'ABSPATH' ) || exit;

/*
 * ?wp-stack-probe=errors makes one console error and one failed request, so
 * the self-test can check that Chrome DevTools MCP sees both.
 */
add_action(
	'wp_footer',
	static function () {
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- test-only switch, read-only.
		if ( ! isset( $_GET['wp-stack-probe'] ) || 'errors' !== $_GET['wp-stack-probe'] ) {
			return;
		}
		echo '<script>console.error( "wp-stack-probe console error" ); fetch( "/wp-stack-probe-missing" );</script>';
	}
);

/*
 * ?wp-stack-probe=<kind>&marker=<text> writes one marked line to one log
 * source, so the self-test can check each reaches $WP_STACK_DIR/logs:
 * notice (debug.log), stderr (the web server's error log), slow (the database
 * slow query log) and cache (Redis, through the object cache).
 */
add_action(
	'init',
	static function () {
		// phpcs:disable WordPress.Security.NonceVerification.Recommended -- test-only switches.
		if ( ! isset( $_GET['wp-stack-probe'], $_GET['marker'] ) ) {
			return;
		}
		$marker = preg_replace( '/[^a-z0-9-]/', '', strtolower( sanitize_text_field( wp_unslash( $_GET['marker'] ) ) ) );
		$kind   = sanitize_key( wp_unslash( $_GET['wp-stack-probe'] ) );
		// phpcs:enable
		global $wpdb;
		switch ( $kind ) {
			case 'notice':
				// phpcs:ignore WordPress.PHP.DevelopmentFunctions.error_log_trigger_error -- the point of the probe.
				trigger_error( esc_html( "wp-stack-probe notice $marker" ), E_USER_NOTICE );
				break;
			case 'stderr':
				// phpcs:ignore WordPress.WP.AlternativeFunctions.file_system_operations_file_put_contents -- writes to the server's error log.
				file_put_contents( 'php://stderr', "wp-stack-probe stderr $marker\n" );
				break;
			case 'slow':
				// phpcs:ignore WordPress.DB.DirectDatabaseQuery -- a deliberately slow query.
				$wpdb->query( $wpdb->prepare( 'SELECT %s, SLEEP(0.5)', "wp-stack-probe slow $marker" ) );
				break;
			case 'cache':
				wp_cache_set( "wp-stack-probe-$marker", 1, 'wp-stack' );
				break;
		}
	}
);
