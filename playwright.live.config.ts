import { defineConfig, devices } from '@playwright/test';

// Live checks (2026-12-21; app smoke test 2026-12-22): read-only, against the real site epicvans.sk and the live
// widget on app.camperflow.io. Nothing is sent: every widget send is blocked in the spec.
// Run by .github/workflows/live-widget-check.yml; not part of the e2e suite (playwright.config.ts).
export default defineConfig({
  testDir: './tests/live',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 1, // the live internet, not a preview: one retry for a slow page
  workers: 3,
  timeout: 120_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report-live' }]],
  outputDir: 'test-results-live',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', locale: 'sk-SK', timezoneId: 'Europe/Bratislava' },
  projects: [
    { name: 'live-pixel7', use: { ...devices['Pixel 7'] } },
    { name: 'live-iphone13', use: { ...devices['iPhone 13'] } },
    { name: 'live-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } } },
  ],
});
