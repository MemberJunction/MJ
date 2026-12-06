import { defineConfig } from '@playwright/test';

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();

export default defineConfig({
  testDir: '.',
  testMatch: ['g6-surfaces-a11y.spec.ts', 'forced-colors-focus.spec.ts'],
  timeout: 60000,
  retries: 0,
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    headless: true,
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
});
