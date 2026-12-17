/**
 * @module @memberjunction/messaging-adapters
 * @description Loads the React test harness, which runs a headless Chromium browser for report
 * pictures and PDF files.
 */

import { LogError } from '@memberjunction/core';
import type { BrowserManager } from '@memberjunction/react-test-harness';

/** The test harness module. */
export type TestHarnessModule = typeof import('@memberjunction/react-test-harness');

/** A page in the harness browser. */
export type HarnessPage = Awaited<ReturnType<BrowserManager['GetPage']>>;

/**
 * The test harness, loaded on first use. Bundle-size deferral: it brings the TypeScript compiler,
 * Babel and Playwright, measured at about 1.5 s and 400 MB of memory when loaded. A server that
 * never makes report pictures or PDF files does not pay that at startup.
 */
let harnessModule: Promise<TestHarnessModule> | null = null;

/** Loads the test harness once. A failed load is tried again on the next call. */
export function LoadTestHarness(): Promise<TestHarnessModule> {
    harnessModule ??= import('@memberjunction/react-test-harness').catch((error: unknown) => {
        harnessModule = null;
        throw error;
    });
    return harnessModule;
}

/** Closes the browser, and logs a failure instead of throwing it. */
export async function CloseHarnessBrowser(browser: BrowserManager | null, subject: string): Promise<void> {
    try {
        await browser?.Close();
    } catch (error) {
        LogError(`Could not close the ${subject} browser`, undefined, error);
    }
}
