import { defineConfig, devices } from '@playwright/test';

/**
 * The built web app in a real browser against a live server
 * (`live-screens.spec.ts`), apart from the screen suites, whose API is a
 * stand-in: no web server is started here, and one worker shares the session
 * `first-admin-key.mjs` saved.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /live-screens\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env['CI'],
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env['ATTOME_E2E_URL'],
    storageState: process.env['ATTOME_STORAGE_STATE'],
  },
});
