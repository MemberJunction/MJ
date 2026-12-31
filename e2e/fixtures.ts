/**
 * Shared Playwright fixtures for MJ Explorer e2e specs.
 *
 * Supports two authentication modes:
 *   1. **Local dev auth (`PW_AUTH_MODE=local`, default when no persistent profile exists)**:
 *      Uses a clean ephemeral browser context against an MJAPI running with
 *      `MJ_DEV_AUTH_ENABLED=true` and MJExplorer built with `AUTH_TYPE: 'local'`.
 *      `MJLocalDevProvider` acquires a short-lived localhost-only RS256 JWT from
 *      `POST /auth/dev-login` automatically on boot — zero Entra secrets required.
 *   2. **Persistent MSAL/cookie profile (`PW_AUTH_MODE=msal`, or auto-selected when
 *      `.playwright-cli/profile` / `PW_USER_DATA_DIR` exists on disk)**:
 *      Launches a persistent Chromium context bound to the primed profile directory
 *      so every spec starts already signed in to Entra/Auth0.
 */
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';

const DEFAULT_USER_DATA_DIR = path.resolve(__dirname, '..', '.playwright-cli', 'profile');

function resolveUserDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PW_USER_DATA_DIR ?? DEFAULT_USER_DATA_DIR;
}

const HEADED = process.env.PW_HEADED === '1' || process.env.PWDEBUG === '1';

export type E2EAuthMode = 'local' | 'msal';

/** Resolve whether to use local dev auth (ephemeral context) or a persistent browser profile. */
export function ResolveE2EAuthMode(
  env: NodeJS.ProcessEnv = process.env,
  profileExists: (dirPath: string) => boolean = (dirPath) => fs.existsSync(dirPath)
): E2EAuthMode {
  const explicit = env.PW_AUTH_MODE?.trim().toLowerCase();
  if (explicit === 'local') {
    return 'local';
  }
  if (explicit === 'msal') {
    return 'msal';
  }
  return profileExists(resolveUserDataDir(env)) ? 'msal' : 'local';
}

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
  context: async ({ playwright, browser }, use) => {
    const mode = ResolveE2EAuthMode();
    if (mode === 'local') {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      await use(context);
      await context.close();
      return;
    }

    const context = await playwright.chromium.launchPersistentContext(resolveUserDataDir(), {
      headless: !HEADED,
      viewport: { width: 1440, height: 900 },
    });
    await use(context);
    await context.close();
  },
  page: async ({ context, allowPageErrors }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await RunWithPageErrorGuard(page, allowPageErrors, use);
  },
});

export { expect };
