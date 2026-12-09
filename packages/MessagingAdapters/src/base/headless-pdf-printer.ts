/**
 * @module @memberjunction/messaging-adapters
 * @description Prints PDF files in a headless Chromium browser: an HTML document, or a report
 * component run as the user.
 */

import { LogError, LogStatus, UserInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { BrowserManager } from '@memberjunction/react-test-harness';
import { CloseHarnessBrowser, HarnessPage, LoadTestHarness, TestHarnessModule } from './headless-harness.js';
import { EmbedRegistryComponents } from './registry-components.js';

/** The page orientation of a printed report. */
export type PdfOrientation = 'portrait' | 'landscape';

/** Allows inline styles and `data:` images and fonts only: no scripts, frames or network requests. */
const PRINT_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** The short side of an A4 page, in millimeters (ISO 216). */
const A4_SHORT_MM = 210;

/** The long side of an A4 page, in millimeters (ISO 216). */
const A4_LONG_MM = 297;

/** The page margin of a printed report, the same as MJ Explorer's report PDF. */
const PAGE_MARGIN_MM = 10;

/** CSS pixels in one millimeter: 96 CSS pixels to the inch, 25.4 mm to the inch. */
const CSS_PX_PER_MM = 96 / 25.4;

/** A browser started for one print, with the harness module that made it. */
interface PrintBrowser {
    Browser: BrowserManager;
    Harness: TestHarnessModule;
}

/**
 * Prints PDF files in a headless Chromium browser. Each print starts a new browser and closes it
 * after. Prints run one at a time to limit server memory: a browser uses about 400 MB.
 */
export class HeadlessPdfPrinter extends BaseSingleton<HeadlessPdfPrinter> {
    /** Total time for one print, the same as one report picture. */
    private static readonly PRINT_TIMEOUT_MS = 30_000;

    /** Time to wait for a report's data calls to finish, the test harness default. */
    private static readonly DATA_IDLE_TIMEOUT_MS = 15_000;

    /** The print in progress. */
    private queue: Promise<Uint8Array | null> = Promise.resolve(null);

    public constructor() {
        super();
    }

    public static get Instance(): HeadlessPdfPrinter {
        return HeadlessPdfPrinter.getInstance<HeadlessPdfPrinter>();
    }

    /**
     * Prints a complete HTML document, with the page size and margins its CSS `@page` rule sets.
     * The page runs no scripts and makes no network requests.
     *
     * @returns The PDF, or `null` when the document cannot be printed.
     */
    public PrintHtml(html: string): Promise<Uint8Array | null> {
        return this.enqueue(() => this.printHtmlOnce(html));
    }

    /**
     * Runs the report component as the user, laid out at the printable size of an A4 page, and
     * prints it on A4 pages. The component reads data through MJ with the user's permissions. A
     * report that points to a component registry is fetched from that registry first.
     *
     * @returns The PDF, or `null` when the report fails or cannot be printed.
     */
    public PrintReport(spec: ComponentSpec, contextUser: UserInfo, orientation: PdfOrientation): Promise<Uint8Array | null> {
        return this.enqueue(() => this.printReportOnce(spec, contextUser, orientation));
    }

    private enqueue(print: () => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
        const next = this.queue.then(print);
        this.queue = next;
        return next;
    }

    private async printHtmlOnce(html: string): Promise<Uint8Array | null> {
        return this.withBrowser('the document', { width: printableWidth('portrait'), height: printableHeight('portrait') }, async ({ Browser }) => {
            const page = await Browser.GetPage();
            await page.setContent(withContentSecurityPolicy(html), { waitUntil: 'load', timeout: HeadlessPdfPrinter.PRINT_TIMEOUT_MS });
            return page.pdf({ preferCSSPageSize: true, printBackground: true });
        });
    }

    private async printReportOnce(spec: ComponentSpec, contextUser: UserInfo, orientation: PdfOrientation): Promise<Uint8Array | null> {
        const viewport = { width: printableWidth(orientation), height: printableHeight(orientation) };
        return this.withBrowser(`report "${spec.name}"`, viewport, async ({ Browser, Harness }) => {
            let pdf: Buffer | null = null;
            const result = await new Harness.ComponentRunner(Browser).ExecuteComponent({
                componentSpec: await EmbedRegistryComponents(spec, contextUser),
                contextUser,
                isRootComponent: true,
                debug: false,
                timeout: HeadlessPdfPrinter.PRINT_TIMEOUT_MS,
                waitForDataIdle: true,
                dataIdleTimeoutMs: HeadlessPdfPrinter.DATA_IDLE_TIMEOUT_MS,
                onPageReady: async (page: HarnessPage) => {
                    pdf = await printPage(page, orientation);
                },
            });
            if (!result.success) {
                const reasons = result.errors.map((e) => e.message).join('; ') || 'no page';
                LogStatus(`No PDF of report "${spec.name}": ${reasons}`);
                return null;
            }
            return pdf;
        });
    }

    /** Starts a browser, prints with it, and closes it. Returns `null` when anything fails. */
    private async withBrowser(
        subject: string,
        viewport: { width: number; height: number },
        print: (browser: PrintBrowser) => Promise<Buffer | null>,
    ): Promise<Uint8Array | null> {
        let browser: BrowserManager | null = null;
        try {
            const harness = await LoadTestHarness();
            browser = new harness.BrowserManager({ viewport });
            await browser.Initialize();
            const pdf = await print({ Browser: browser, Harness: harness });
            return pdf ? new Uint8Array(pdf) : null;
        } catch (error) {
            LogError(`Could not print ${subject} to PDF`, undefined, error);
            return null;
        } finally {
            await CloseHarnessBrowser(browser, 'PDF');
        }
    }
}

/** Prints the page as the screen shows it, on A4 pages with MJ Explorer's report margins. */
async function printPage(page: HarnessPage, orientation: PdfOrientation): Promise<Buffer> {
    await page.emulateMedia({ media: 'screen' });
    const margin = `${PAGE_MARGIN_MM}mm`;
    return page.pdf({
        format: 'A4',
        landscape: orientation === 'landscape',
        printBackground: true,
        margin: { top: margin, right: margin, bottom: margin, left: margin },
    });
}

/** The width inside the margins of an A4 page, in CSS pixels. */
function printableWidth(orientation: PdfOrientation): number {
    const pageMM = orientation === 'landscape' ? A4_LONG_MM : A4_SHORT_MM;
    return Math.round((pageMM - 2 * PAGE_MARGIN_MM) * CSS_PX_PER_MM);
}

/** The height inside the margins of an A4 page, in CSS pixels. */
function printableHeight(orientation: PdfOrientation): number {
    return printableWidth(orientation === 'landscape' ? 'portrait' : 'landscape');
}

/** The document with the content security policy first in its head. */
function withContentSecurityPolicy(html: string): string {
    const policy = `<meta http-equiv="Content-Security-Policy" content="${PRINT_CONTENT_SECURITY_POLICY}">`;
    const head = /<head[^>]*>/i.exec(html);
    if (!head) {
        return `${policy}${html}`;
    }
    const end = head.index + head[0].length;
    return `${html.slice(0, end)}${policy}${html.slice(end)}`;
}
