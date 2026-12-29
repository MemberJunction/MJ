/**
 * Shared Playwright fixtures for MJ Explorer e2e specs.
 *
 * The key job here is to launch a **persistent browser context** bound to the
 * primed `.playwright-cli/profile` directory (see playwright.config.ts header),
 * so every spec starts already signed in to MJExplorer — no login automation,
 * no secrets in code. This mirrors the `--profile` approach documented in the
 * repo CLAUDE.md "Browser Testing with Playwright CLI" section.
 *
 * Standard `@playwright/test` projects create *ephemeral* contexts; to reuse an
 * on-disk MSAL/cookie profile we override the `context` + `page` fixtures with
 * `browserType.launchPersistentContext(userDataDir, ...)`.
 *
 * If credentials ever need to be supplied programmatically, read them from
 * `process.env` (populated from .env via dotenv in the config) — NEVER hardcode.
 */
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import * as path from 'path';

const USER_DATA_DIR =
  process.env.PW_USER_DATA_DIR ?? path.resolve(__dirname, '..', '.playwright-cli', 'profile');

const HEADED = process.env.PW_HEADED === '1' || process.env.PWDEBUG === '1';

/** Minimal EventEmitter surface needed to monitor uncaught `pageerror` events. */
export interface PageErrorEmitter {
  on(event: 'pageerror', listener: (error: Error) => void): this;
  off(event: 'pageerror', listener: (error: Error) => void): this;
}

/**
 * Runs a Playwright fixture `use` callback while capturing uncaught runtime `pageerror` events.
 * Always removes its listener in `finally` so persistent-context pages never accumulate handlers
 * or bleed errors across tests, and fails in teardown unless `allowPageErrors` is true.
 */
export async function RunWithPageErrorGuard<TPage extends PageErrorEmitter>(
  page: TPage,
  allowPageErrors: boolean,
  use: (page: TPage) => Promise<void>
): Promise<void> {
  const pageErrors: string[] = [];
  const onPageError = (error: Error): void => {
    pageErrors.push(error.stack || error.message);
  };
  page.on('pageerror', onPageError);
  try {
    await use(page);
  } finally {
    page.off('pageerror', onPageError);
  }
  if (!allowPageErrors && pageErrors.length > 0) {
    expect(pageErrors, 'Uncaught runtime pageerror(s) during test').toEqual([]);
  }
}

export const test = base.extend<{
  context: BrowserContext;
  page: Page;
  /** Opt-out for a test that intentionally triggers uncaught runtime page errors. */
  allowPageErrors: boolean;
}>({
  allowPageErrors: [false, { option: true }],
  // Replace the default ephemeral context with a persistent one bound to the signed-in profile.
  context: async ({ playwright }, use) => {
    const context = await playwright.chromium.launchPersistentContext(USER_DATA_DIR, {
      headless: !HEADED,
      viewport: { width: 1440, height: 900 },
      // Inherit timeouts from config defaults via context options where applicable.
    });
    await use(context);
    await context.close();
  },
  // Use the first page from the persistent context (or open one) instead of a fresh context page.
  page: async ({ context, allowPageErrors }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await RunWithPageErrorGuard(page, allowPageErrors, use);
  },
});

export { expect };
