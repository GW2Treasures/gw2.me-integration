import { defineConfig, devices } from '@playwright/test';

const ci = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  globalSetup: './src/global-setup.ts',
  globalTeardown: './src/global-teardown.ts',

  // the tests of one adapter instance run in order (see adapters.spec.ts), different instances run in parallel
  // every worker runs a browser and an adapter, so the default is low
  workers: Number(process.env.WORKERS) || 2,
  timeout: 45_000,
  expect: { timeout: 10_000 },

  // no retries: a flaky flow is something we want to know about
  retries: 0,
  forbidOnly: ci,

  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['./src/summary-reporter.ts'],
    ...(ci ? [['github'] as const] : []),
  ],

  use: {
    ...devices['Desktop Chrome'],
    // The browser runs in a container, see `getBrowserService` in src/docker.ts.
    // The endpoint is set by the global setup, before the workers load this config.
    connectOptions: { wsEndpoint: process.env.BROWSER_WS_ENDPOINT ?? '' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
