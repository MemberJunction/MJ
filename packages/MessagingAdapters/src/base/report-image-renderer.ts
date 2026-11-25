/**
 * @module @memberjunction/messaging-adapters
 * @description Makes a PNG picture of a report by running its component in a headless browser.
 */

import { LogError, LogStatus, UserInfo } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { BrowserManager, ComponentExecutionResult } from '@memberjunction/react-test-harness';

type TestHarnessModule = typeof import('@memberjunction/react-test-harness');

/**
 * The test harness, loaded on first use. Bundle-size deferral: it brings the TypeScript compiler,
 * Babel and Playwright, measured at about 1.5 s and 400 MB of memory when loaded. A server that
 * never makes report pictures does not pay that at startup.
 */
let harnessModule: Promise<TestHarnessModule> | null = null;

function loadHarness(): Promise<TestHarnessModule> {
    harnessModule ??= import('@memberjunction/react-test-harness').catch((error: unknown) => {
        harnessModule = null;
        throw error;
    });
    return harnessModule;
}

/**
 * Runs a report component in a headless Chromium browser as the user and returns a picture of its
 * first screen. The browser can reach only the runtime and component-library CDNs, and the
 * component reads data through MJ with the user's permissions.
 */
export class ReportImageRenderer {
    /** Teams shows inline images up to 1 MB. */
    public static readonly MAX_IMAGE_BYTES = 1024 * 1024;

    /** Teams shows inline images up to 1024 x 1024 pixels; 4:3 fits a typical report. */
    private static readonly VIEWPORT = { width: 1024, height: 768 };

    /** Total time for one render, the test harness default. */
    private static readonly RENDER_TIMEOUT_MS = 30_000;

    /** Time to wait for the report's data calls to finish, the test harness default. */
    private static readonly DATA_IDLE_TIMEOUT_MS = 15_000;

    /** The render in progress. Renders run one at a time to limit server memory. */
    private queue: Promise<string | null> = Promise.resolve(null);

    /**
     * Renders the report as the user. Each render uses a new browser, which is closed after.
     *
     * @returns The PNG as base64, or `null` when the report fails, the picture is larger than
     * {@link MAX_IMAGE_BYTES}, or no browser can start.
     */
    public Render(spec: ComponentSpec, contextUser: UserInfo): Promise<string | null> {
        const render = this.queue.then(() => this.renderOnce(spec, contextUser));
        this.queue = render;
        return render;
    }

    private async renderOnce(spec: ComponentSpec, contextUser: UserInfo): Promise<string | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await loadHarness();
            browser = new harness.BrowserManager({ viewport: ReportImageRenderer.VIEWPORT });
            await browser.Initialize();
            const result = await new harness.ComponentRunner(browser).ExecuteComponent({
                componentSpec: spec,
                contextUser,
                isRootComponent: true,
                debug: false,
                timeout: ReportImageRenderer.RENDER_TIMEOUT_MS,
                waitForDataIdle: true,
                dataIdleTimeoutMs: ReportImageRenderer.DATA_IDLE_TIMEOUT_MS,
            });
            return this.pictureFrom(result, spec);
        } catch (error) {
            LogError(`Could not make a picture of report "${spec.name}"`, undefined, error);
            return null;
        } finally {
            await this.closeBrowser(browser);
        }
    }

    /** Returns the screenshot as base64 when the report ran without errors and fits the size limit. */
    private pictureFrom(result: ComponentExecutionResult, spec: ComponentSpec): string | null {
        if (!result.success || !result.screenshot) {
            const reasons = result.errors.map((e) => e.message).join('; ') || 'no screenshot';
            LogStatus(`No picture of report "${spec.name}": ${reasons}`);
            return null;
        }
        if (result.screenshot.length > ReportImageRenderer.MAX_IMAGE_BYTES) {
            LogStatus(`No picture of report "${spec.name}": ${result.screenshot.length} bytes is more than the ${ReportImageRenderer.MAX_IMAGE_BYTES} byte limit`);
            return null;
        }
        return Buffer.from(result.screenshot).toString('base64');
    }

    private async closeBrowser(browser: BrowserManager | null): Promise<void> {
        try {
            await browser?.Close();
        } catch (error) {
            LogError('Could not close the report picture browser', undefined, error);
        }
    }
}
