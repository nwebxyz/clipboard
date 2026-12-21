import { defineConfig, devices } from '@playwright/test';
import { readSmokeEnv } from './src/env';

/*
 * Run through .ci/scripts/smoke.sh, which starts the API, Redis, storage and
 * the built web app first. SMOKE_ENV_FILE names the suite's env file and
 * SMOKE_TESTS which tests run (default: the happy suite).
 */

const env = readSmokeEnv();

export default defineConfig({
  testDir: 'tests',
  testMatch: process.env.SMOKE_TESTS ?? 'happy/**/*.spec.ts',
  // One worker: every tab shares this machine's IP, and the API's limits and
  // "On this network" are per IP.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: process.env.CI === 'true',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir: 'test-results',
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: env.webUrl,
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
