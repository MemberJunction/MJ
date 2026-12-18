/**
 * Unit tests for headless-pdf-printer.ts — PDF files printed in a headless browser.
 * The browser is replaced with a fake that records what the printer asked for.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { UserInfo } from '@memberjunction/core';
import { HeadlessPdfPrinter } from '../base/headless-pdf-printer.js';

interface FakeRunResult {
    success: boolean;
    errors: Array<{ message: string }>;
}

/** What the printer did on one page. */
interface PageRecord {
    content?: string;
    media?: string;
    pdfOptions?: Record<string, unknown>;
}

const harness = vi.hoisted(() => ({
    managers: [] as Array<{ options: Record<string, unknown>; closed: boolean }>,
    executions: [] as Array<Record<string, unknown>>,
    pages: [] as PageRecord[],
    /** Browser starts and closes, in order. */
    events: [] as string[],
    runResult: { success: true, errors: [] } as { success: boolean; errors: Array<{ message: string }> },
    pdfError: null as Error | null,
}));

vi.mock('@memberjunction/react-test-harness', () => {
    function fakePage(record: PageRecord): Record<string, unknown> {
        harness.pages.push(record);
        return {
            setContent: async (html: string) => { record.content = html; },
            emulateMedia: async (options: { media: string }) => { record.media = options.media; },
            pdf: async (options: Record<string, unknown>) => {
                record.pdfOptions = options;
                await new Promise((resolve) => setTimeout(resolve, 5));
                if (harness.pdfError) {
                    throw harness.pdfError;
                }
                return Buffer.from('pdf-bytes');
            },
        };
    }
    class BrowserManager {
        public closed = false;
        constructor(public options: Record<string, unknown>) {
            harness.managers.push(this);
        }
        async Initialize(): Promise<void> {
            harness.events.push('start');
        }
        async GetPage(): Promise<unknown> {
            return fakePage({});
        }
        async Close(): Promise<void> {
            this.closed = true;
            harness.events.push('close');
        }
    }
    class ComponentRunner {
        async ExecuteComponent(options: { onPageReady?: (page: unknown, result: unknown) => Promise<void> } & Record<string, unknown>): Promise<unknown> {
            harness.executions.push(options);
            const result = harness.runResult;
            if (result.success) {
                await options.onPageReady?.(fakePage({}), result);
            }
            return result;
        }
    }
    return { BrowserManager, ComponentRunner };
});

const embedded = vi.hoisted(() => ({ calls: [] as Array<{ spec: unknown; contextUser: unknown }> }));

vi.mock('../base/registry-components.js', () => ({
    EmbedRegistryComponents: async (spec: unknown, contextUser: unknown) => {
        embedded.calls.push({ spec, contextUser });
        return spec;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogError: vi.fn(), LogStatus: vi.fn() };
});

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;
const spec = { name: 'SalesByRegion', title: 'Sales by Region', code: 'function SalesByRegion() {}' } as unknown as ComponentSpec;
const DOCUMENT = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Plan</title></head><body><h1>Plan</h1></body></html>';
const A4_MARGINS = { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' };

function returns(result: FakeRunResult): void {
    harness.runResult = result;
}

beforeEach(() => {
    harness.managers = [];
    harness.executions = [];
    harness.pages = [];
    harness.events = [];
    harness.pdfError = null;
    embedded.calls = [];
    returns({ success: true, errors: [] });
});

describe('HeadlessPdfPrinter.PrintHtml', () => {
    it('prints the document with the page size its CSS sets, and closes the browser', async () => {
        const pdf = await HeadlessPdfPrinter.Instance.PrintHtml(DOCUMENT);

        expect(pdf && Buffer.from(pdf).toString()).toBe('pdf-bytes');
        expect(harness.pages[0].pdfOptions).toEqual({ preferCSSPageSize: true, printBackground: true });
        expect(harness.managers[0].closed).toBe(true);
    });

    it('loads the document with a policy that blocks scripts and network requests', async () => {
        await HeadlessPdfPrinter.Instance.PrintHtml(DOCUMENT);

        const content = harness.pages[0].content ?? '';
        expect(content).toMatch(/^<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">/);
        expect(content).toContain('<h1>Plan</h1>');
    });

    it('prints one document at a time', async () => {
        await Promise.all([HeadlessPdfPrinter.Instance.PrintHtml(DOCUMENT), HeadlessPdfPrinter.Instance.PrintHtml(DOCUMENT)]);

        expect(harness.events).toEqual(['start', 'close', 'start', 'close']);
    });

    it('returns null and closes the browser when the page cannot be printed', async () => {
        harness.pdfError = new Error('Printing failed');

        expect(await HeadlessPdfPrinter.Instance.PrintHtml(DOCUMENT)).toBeNull();
        expect(harness.managers[0].closed).toBe(true);
    });
});

describe('HeadlessPdfPrinter.PrintReport', () => {
    it('runs the report as the user at the printable size of an A4 landscape page and prints it on A4 pages', async () => {
        const pdf = await HeadlessPdfPrinter.Instance.PrintReport(spec, sender, 'landscape');

        expect(pdf && Buffer.from(pdf).toString()).toBe('pdf-bytes');
        expect(embedded.calls).toEqual([{ spec, contextUser: sender }]);
        expect(harness.executions[0].contextUser).toBe(sender);
        expect(harness.executions[0].waitForDataIdle).toBe(true);
        expect(harness.managers[0].options.viewport).toEqual({ width: 1047, height: 718 });
        expect(harness.pages[0].media).toBe('screen');
        expect(harness.pages[0].pdfOptions).toEqual({ format: 'A4', landscape: true, printBackground: true, margin: A4_MARGINS });
        expect(harness.managers[0].closed).toBe(true);
    });

    it('lays out a portrait report at the printable size of an A4 portrait page', async () => {
        await HeadlessPdfPrinter.Instance.PrintReport(spec, sender, 'portrait');

        expect(harness.managers[0].options.viewport).toEqual({ width: 718, height: 1047 });
        expect(harness.pages[0].pdfOptions).toEqual({ format: 'A4', landscape: false, printBackground: true, margin: A4_MARGINS });
    });

    it('returns null when the report fails, so an error page is never sent', async () => {
        returns({ success: false, errors: [{ message: 'x is undefined' }] });

        expect(await HeadlessPdfPrinter.Instance.PrintReport(spec, sender, 'landscape')).toBeNull();
        expect(harness.managers[0].closed).toBe(true);
    });
});
