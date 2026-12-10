<?php
/**
 * The weather for the dashboard widget. Documented in readme.txt, External services.
 *
 * @package GoodPlugin
 */

namespace GoodPlugin;

/**
 * Reads the weather for a city.
 */
class Weather {
	const API = 'https://api.openweathermap.org/data/2.5/weather';

	/**
	 * The weather for a city, or null.
	 *
	 * @param string $city City name.
	 */
	public static function for_city( string $city ): ?array {
		$res = wp_remote_get( add_query_arg( 'q', rawurlencode( $city ), self::API ) );
		return is_wp_error( $res ) ? null : json_decode( wp_remote_retrieve_body( $res ), true );
	}
}
