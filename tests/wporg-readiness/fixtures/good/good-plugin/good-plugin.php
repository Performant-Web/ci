<?php
/**
 * Plugin Name:       Good Plugin
 * Plugin URI:        https://good-plugin.dev/
 * Description:       A fixture that passes every readiness rule.
 * Version:           1.0.0
 * Requires at least: 6.8
 * Requires PHP:      8.0
 * Author:            Performant
 * Author URI:        https://performantweb.dev/
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       good-plugin
 *
 * @package GoodPlugin
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

require_once __DIR__ . '/src/Weather.php';

add_action(
	'wp_enqueue_scripts',
	function () {
		wp_enqueue_script( 'good-plugin', plugins_url( 'assets/app.min.js', __FILE__ ), array(), '1.0.0', true );
		wp_enqueue_style( 'good-plugin', plugins_url( 'assets/style.css', __FILE__ ), array(), '1.0.0' );
	}
);
