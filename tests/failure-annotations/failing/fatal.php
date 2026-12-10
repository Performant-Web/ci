<?php
// A real PHP fatal for debug.log: an uncaught Error with a stack trace.
function performant_selftest_handle() {
	performant_selftest_missing_function();
}
performant_selftest_handle();
