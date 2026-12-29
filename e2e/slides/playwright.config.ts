// Standalone visual matrix. Only Chromium implements Playwright's physical PDF capture.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '../specs',
  testMatch: 'mj-slides-visual.spec.ts',
  timeout: 60_000,
  use: { screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
    {
      name: 'firefox',
      // Hosts newer than the pinned Firefox build can supply a compatible Playwright Nightly.
      use: { browserName: 'firefox', launchOptions: { executablePath: process.env.PW_FIREFOX_EXECUTABLE } },
      grep: /contains text|drawer, split pane/,
    },
  ],
});
