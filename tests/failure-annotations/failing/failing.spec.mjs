// Fails on purpose, without a browser: only Playwright's error format
// matters here. The Authorization value is planted and fake; it must not
// reach the annotation.
import { expect, test } from '@playwright/test';

test( 'runs an event now', async () => {
	const status = { text: 'Event queued.', auth: 'Basic Zml4dHVyZS1hZG1pbjpGaXh0dXJlLVBhc3MtOTFrZA==' };
	expect( status.text, `status after Run now (Authorization: ${ status.auth })` ).toBe( 'Event ran.' );
} );

test( 'lists events', async () => {
	expect( [ 'a', 'b' ] ).toHaveLength( 2 );
} );
