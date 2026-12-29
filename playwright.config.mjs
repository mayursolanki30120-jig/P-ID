// End-to-end tests drive the real app from file:// (exactly how users open it).
// Chromium: locally the installed Microsoft Edge (or PW_CHANNEL=chrome), on CI Playwright's own Chromium. Firefox: Playwright's build.
import { defineConfig } from '@playwright/test';

const channel = process.env.CI ? undefined : (process.env.PW_CHANNEL || 'msedge');

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000, // a test needs 10 to 40 seconds; the rest is for a computer that is busy
  expect: { timeout: 15_000 },
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  // a local web server for the tests that need http(s) (installable app / service worker); the rest use file://
  webServer: { command: 'node tests/serve.mjs 4173', url: 'http://127.0.0.1:4173/index.html', reuseExistingServer: !process.env.CI },
  // Chromium (Edge locally) and Firefox: Firefox gives file:// pages an opaque origin, which the CSP must allow for.
  // Firefox runs on CI, and locally with PW_FIREFOX=1 (after `npx playwright install firefox`).
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', channel } },
    ...(process.env.CI || process.env.PW_FIREFOX ? [{ name: 'firefox', use: { browserName: 'firefox', launchOptions: { firefoxUserPrefs: { 'webgl.force-enabled': true } } } }] : []),
  ],
  use: {
    viewport: { width: 1600, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
