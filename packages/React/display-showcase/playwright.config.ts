import { defineConfig, devices } from '@playwright/test';

const SHOWCASE_PORT = 4385; // Dedicated S11B showcase port
const SHOWCASE_URL = process.env['SHOWCASE_URL'] ?? `http://127.0.0.1:${SHOWCASE_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: [['list']],
  timeout: 45_000,
  use: {
    baseURL: SHOWCASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  webServer: process.env['SHOWCASE_URL']
    ? undefined
    : {
        command: `pnpm exec vite preview --port ${SHOWCASE_PORT} --host 127.0.0.1 --strictPort`,
        url: SHOWCASE_URL,
        reuseExistingServer: !process.env['CI'],
        timeout: 30_000,
      },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
