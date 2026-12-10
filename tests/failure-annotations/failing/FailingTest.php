<?php
/**
 * Fails on purpose: failure-annotations-selftest.yml checks that the
 * failure reaches an annotation, and that the planted credentials (fake) don't.
 */

use PHPUnit\Framework\TestCase;

final class FailingTest extends TestCase {

	public function test_admin_can_run_event(): void {
		$cookie = 'wordpress_logged_in_0123456789abcdef0123456789abcdef=fixture-admin%7C1765250000%7Cabc123';
		$this->assertSame( 200, 401, "Request with Cookie: $cookie and password Fixture-Pass-91kd-not-real" );
	}

	public function test_passes(): void {
		$this->assertTrue( true );
	}
}
