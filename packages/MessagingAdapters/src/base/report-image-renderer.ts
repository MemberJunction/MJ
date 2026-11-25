/**
 * @module @memberjunction/messaging-adapters
 * @description Makes a PNG picture of a report in a headless browser: it runs the report
 * component, or draws the report's HTML mockup.
 */

import { LogError, LogStatus, UserInfo } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { BrowserManager, ComponentExecutionResult } from '@memberjunction/react-test-harness';
import { EmbedRegistryComponents } from './registry-components.js';

type TestHarnessModule = typeof import('@memberjunction/react-test-harness');
type HarnessPage = Awaited<ReturnType<BrowserManager['GetPage']>>;
type PageArea = { x: number; y: number; width: number; height: number };

/** The element that holds a mockup on its page. */
const MOCKUP_ELEMENT_ID = 'mj-mockup';

/** Allows inline styles and `data:` images and fonts only: no scripts, frames or network requests. */
const MOCKUP_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** A page that shows only the mockup, with the content security policy before the mockup. */
function mockupDocument(mockupHtml: string): string {
    return '<!doctype html><html><head><meta charset="utf-8">'
        + `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CONTENT_SECURITY_POLICY}">`
        + `<style>body { margin: 0; } #${MOCKUP_ELEMENT_ID} { display: inline-block; padding: 16px; }</style>`
        + `</head><body><div id="${MOCKUP_ELEMENT_ID}">${mockupHtml}</div></body></html>`;
}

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
     * A report that points to a component registry is fetched from that registry first.
     *
     * @returns The PNG as base64, or `null` when the report fails, the picture is larger than
     * {@link MAX_IMAGE_BYTES}, or no browser can start.
     */
    public Render(spec: ComponentSpec, contextUser: UserInfo): Promise<string | null> {
        return this.enqueue(() => this.renderOnce(spec, contextUser));
    }

    /**
     * Draws an HTML mockup and returns a picture of it, cropped to the mockup and to the first
     * screen. The mockup comes from the agent, so its page runs no scripts and makes no network
     * requests. It reads no data.
     *
     * @returns The PNG as base64, or `null` when the mockup cannot be drawn or the picture is
     * larger than {@link MAX_IMAGE_BYTES}.
     */
    public RenderMockup(mockupHtml: string): Promise<string | null> {
        return this.enqueue(() => this.renderMockupOnce(mockupHtml));
    }

    private enqueue(render: () => Promise<string | null>): Promise<string | null> {
        const next = this.queue.then(render);
        this.queue = next;
        return next;
    }

    private async renderOnce(spec: ComponentSpec, contextUser: UserInfo): Promise<string | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await loadHarness();
            browser = new harness.BrowserManager({ viewport: ReportImageRenderer.VIEWPORT });
            await browser.Initialize();
            const result = await new harness.ComponentRunner(browser).ExecuteComponent({
                componentSpec: await EmbedRegistryComponents(spec, contextUser),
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

    private async renderMockupOnce(mockupHtml: string): Promise<string | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await loadHarness();
            browser = new harness.BrowserManager({ viewport: ReportImageRenderer.VIEWPORT });
            await browser.Initialize();
            const page = await browser.GetPage();
            await page.setContent(mockupDocument(mockupHtml), { waitUntil: 'load', timeout: ReportImageRenderer.RENDER_TIMEOUT_MS });
            return await this.captureMockup(page);
        } catch (error) {
            LogError('Could not make a picture of the mockup', undefined, error);
            return null;
        } finally {
            await this.closeBrowser(browser);
        }
    }

    /** Takes a picture of the mockup element, cropped to the first screen. */
    private async captureMockup(page: HarnessPage): Promise<string | null> {
        const box = await page.locator(`#${MOCKUP_ELEMENT_ID}`).boundingBox({ timeout: ReportImageRenderer.RENDER_TIMEOUT_MS });
        if (!box) {
            LogStatus('No picture of the mockup: it has no visible content');
            return null;
        }
        const screenshot = await page.screenshot({ type: 'png', clip: this.firstScreenOf(box) });
        return this.withinSizeLimit(screenshot, 'the mockup');
    }

    /** The part of an area that is inside the browser window. */
    private firstScreenOf(area: PageArea): PageArea {
        const x = Math.max(0, Math.floor(area.x));
        const y = Math.max(0, Math.floor(area.y));
        return {
            x,
            y,
            width: Math.min(Math.ceil(area.width), ReportImageRenderer.VIEWPORT.width - x),
            height: Math.min(Math.ceil(area.height), ReportImageRenderer.VIEWPORT.height - y),
        };
    }

    /** Returns the screenshot as base64 when the report ran without errors and fits the size limit. */
    private pictureFrom(result: ComponentExecutionResult, spec: ComponentSpec): string | null {
        if (!result.success || !result.screenshot) {
            const reasons = result.errors.map((e) => e.message).join('; ') || 'no screenshot';
            LogStatus(`No picture of report "${spec.name}": ${reasons}`);
            return null;
        }
        return this.withinSizeLimit(result.screenshot, `report "${spec.name}"`);
    }

    /** Returns the picture as base64, or `null` when it is larger than {@link MAX_IMAGE_BYTES}. */
    private withinSizeLimit(screenshot: Buffer, subject: string): string | null {
        if (screenshot.length > ReportImageRenderer.MAX_IMAGE_BYTES) {
            LogStatus(`No picture of ${subject}: ${screenshot.length} bytes is more than the ${ReportImageRenderer.MAX_IMAGE_BYTES} byte limit`);
            return null;
        }
        return Buffer.from(screenshot).toString('base64');
    }

    private async closeBrowser(browser: BrowserManager | null): Promise<void> {
        try {
            await browser?.Close();
        } catch (error) {
            LogError('Could not close the report picture browser', undefined, error);
        }
    }
}
