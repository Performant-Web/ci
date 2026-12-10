// Launch options for the probe's own e2e tests (Playwright library), the same
// as templates/playwright.config.ts gives plugin repos: Google Chrome stable
// (/opt/google/chrome, which Ubuntu's AppArmor profile covers) with Chrome's
// sandbox on. Playwright turns the sandbox off by default.
export const launchOptions = { channel: 'chrome', chromiumSandbox: true };
