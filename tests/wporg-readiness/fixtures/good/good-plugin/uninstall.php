<?php
/**
 * Removes the plugin's options.
 *
 * @package GoodPlugin
 */

if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'good_plugin_city' );
