/**
 * @module @memberjunction/messaging-adapters
 * @description Makes a picture of a report in a headless browser: it runs the report component,
 * or draws the report's HTML mockup. It also draws a smaller copy of an image.
 */

import { LogError, LogStatus, UserInfo } from '@memberjunction/core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { BrowserManager, ComponentExecutionResult } from '@memberjunction/react-test-harness';
import { CloseHarnessBrowser, HarnessPage, LoadTestHarness } from './headless-harness.js';
import { EmbedRegistryComponents } from './registry-components.js';

type PageArea = { x: number; y: number; width: number; height: number };

/** The file type of a screenshot, and the JPEG quality (0 to 100) when it is a JPEG. */
type PictureFormat = { type: 'png' } | { type: 'jpeg'; quality: number };

/** The element that holds a mockup on its page. */
const MOCKUP_ELEMENT_ID = 'mj-mockup';

/** Allows inline styles and `data:` images and fonts only: no scripts, frames or network requests. */
const MOCKUP_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** The element that holds an image on its page. */
const IMAGE_ELEMENT_ID = 'mj-image';

/** An image MIME type that is safe to put in a `data:` URL attribute. */
const SAFE_IMAGE_MIME_TYPE = /^image\/[a-z0-9.+-]+$/i;

/** Base64 data that is safe to put in a `data:` URL attribute. */
const SAFE_BASE64 = /^[A-Za-z0-9+/=\s]*$/;

/**
 * JPEG quality of an image copy. Photos and charts stay sharp at 80, and a full 1024 x 768 copy
 * is usually 100 to 300 KB, well below the 1 MB inline image limit.
 */
const IMAGE_COPY_JPEG_QUALITY = 80;

/** A page that shows only the image, scaled down to fit the window, on a white background. */
function imageDocument(mimeType: string, base64: string, viewport: { width: number; height: number }): string {
    return '<!doctype html><html><head><meta charset="utf-8">'
        + `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CONTENT_SECURITY_POLICY}">`
        + '<style>body { margin: 0; background: #fff; } '
        + `#${IMAGE_ELEMENT_ID} { display: block; max-width: ${viewport.width}px; max-height: ${viewport.height}px; object-fit: contain; }</style>`
        + `</head><body><img id="${IMAGE_ELEMENT_ID}" src="data:${mimeType};base64,${base64}" alt=""></body></html>`;
}

/** A page that shows only the mockup, with the content security policy before the mockup. */
function mockupDocument(mockupHtml: string): string {
    return '<!doctype html><html><head><meta charset="utf-8">'
        + `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CONTENT_SECURITY_POLICY}">`
        + `<style>body { margin: 0; } #${MOCKUP_ELEMENT_ID} { display: inline-block; padding: 16px; }</style>`
        + `</head><body><div id="${MOCKUP_ELEMENT_ID}">${mockupHtml}</div></body></html>`;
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

    /**
     * Draws a smaller copy of an image as a JPEG that fits the 1024 x 768 window. The image comes
     * from an artifact, so its page runs no scripts and makes no network requests. SVG, WebP and
     * other types a chat cannot show inline come out as a JPEG too.
     *
     * @param mimeType - The image MIME type, for example `image/svg+xml`.
     * @param base64 - The image file as base64.
     * @returns The JPEG as base64, or `null` when the image cannot be drawn or the copy is larger
     * than {@link MAX_IMAGE_BYTES}.
     */
    public RenderImage(mimeType: string, base64: string): Promise<string | null> {
        if (!SAFE_IMAGE_MIME_TYPE.test(mimeType) || !SAFE_BASE64.test(base64)) {
            LogStatus(`No copy of the image: "${mimeType}" is not an image type, or the data is not base64`);
            return Promise.resolve(null);
        }
        const html = imageDocument(mimeType, base64, ReportImageRenderer.VIEWPORT);
        const format: PictureFormat = { type: 'jpeg', quality: IMAGE_COPY_JPEG_QUALITY };
        return this.enqueue(() => this.drawPageOnce(html, IMAGE_ELEMENT_ID, format, 'the image'));
    }

    private enqueue(render: () => Promise<string | null>): Promise<string | null> {
        const next = this.queue.then(render);
        this.queue = next;
        return next;
    }

    private async renderOnce(spec: ComponentSpec, contextUser: UserInfo): Promise<string | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await LoadTestHarness();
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

    private renderMockupOnce(mockupHtml: string): Promise<string | null> {
        return this.drawPageOnce(mockupDocument(mockupHtml), MOCKUP_ELEMENT_ID, { type: 'png' }, 'the mockup');
    }

    /** Opens a new browser, loads the page, and takes a picture of one element on it. */
    private async drawPageOnce(html: string, elementId: string, format: PictureFormat, subject: string): Promise<string | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await LoadTestHarness();
            browser = new harness.BrowserManager({ viewport: ReportImageRenderer.VIEWPORT });
            await browser.Initialize();
            const page = await browser.GetPage();
            await page.setContent(html, { waitUntil: 'load', timeout: ReportImageRenderer.RENDER_TIMEOUT_MS });
            return await this.captureElement(page, elementId, format, subject);
        } catch (error) {
            LogError(`Could not make a picture of ${subject}`, undefined, error);
            return null;
        } finally {
            await this.closeBrowser(browser);
        }
    }

    /** Takes a picture of an element, cropped to the first screen. */
    private async captureElement(page: HarnessPage, elementId: string, format: PictureFormat, subject: string): Promise<string | null> {
        const box = await page.locator(`#${elementId}`).boundingBox({ timeout: ReportImageRenderer.RENDER_TIMEOUT_MS });
        if (!box) {
            LogStatus(`No picture of ${subject}: it has no visible content`);
            return null;
        }
        const screenshot = await page.screenshot({ ...format, clip: this.firstScreenOf(box) });
        return this.withinSizeLimit(screenshot, subject);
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
        await CloseHarnessBrowser(browser, 'report picture');
    }
}
