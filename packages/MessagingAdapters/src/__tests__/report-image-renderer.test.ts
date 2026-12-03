/**
 * Unit tests for report-image-renderer.ts — the picture of a report, made in a headless browser.
 * The browser is replaced with a fake that records what the renderer asked for.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { UserInfo } from '@memberjunction/core';
import { ReportImageRenderer } from '../base/report-image-renderer.js';

interface FakeRunResult {
    success: boolean;
    codeExecutionSuccess?: boolean;
    screenshot?: Buffer;
    errors: Array<{ message: string }>;
}

interface Box { x: number; y: number; width: number; height: number }

const harness = vi.hoisted(() => ({
    managers: [] as Array<{ options: Record<string, unknown>; closed: boolean }>,
    executions: [] as Array<Record<string, unknown>>,
    run: (async () => ({ success: true, errors: [] })) as (options: Record<string, unknown>) => Promise<unknown>,
    /** What the renderer did on each page: the HTML it loaded, the element it measured, the area it captured. */
    pages: [] as Array<{ content?: string; measured?: string; clip?: Box; type?: string; quality?: number }>,
    mockupBox: { x: 0, y: 0, width: 400, height: 300 } as Box,
    /** The bytes each page screenshot returns. */
    screenshotBytes: Buffer.from('mockup-png'),
}));

vi.mock('@memberjunction/react-test-harness', () => {
    class BrowserManager {
        public closed = false;
        constructor(public options: Record<string, unknown>) {
            harness.managers.push(this);
        }
        async Initialize(): Promise<void> {}
        async GetPage(): Promise<unknown> {
            const record: { content?: string; measured?: string; clip?: Box; type?: string; quality?: number } = {};
            harness.pages.push(record);
            return {
                setContent: async (html: string) => { record.content = html; },
                locator: (selector: string) => ({
                    boundingBox: async () => { record.measured = selector; return harness.mockupBox; },
                }),
                screenshot: async (options: { clip: Box; type?: string; quality?: number }) => {
                    record.clip = options.clip;
                    record.type = options.type;
                    record.quality = options.quality;
                    return harness.screenshotBytes;
                },
            };
        }
        async Close(): Promise<void> {
            this.closed = true;
        }
    }
    class ComponentRunner {
        async ExecuteComponent(options: Record<string, unknown>): Promise<unknown> {
            harness.executions.push(options);
            return harness.run(options);
        }
    }
    return { BrowserManager, ComponentRunner };
});

/** The registry fetch: records each call, and returns `embedded.result` or the spec as it is. */
const embedded = vi.hoisted(() => ({
    calls: [] as Array<{ spec: unknown; contextUser: unknown }>,
    result: null as unknown,
}));

vi.mock('../base/registry-components.js', () => ({
    EmbedRegistryComponents: async (spec: unknown, contextUser: unknown) => {
        embedded.calls.push({ spec, contextUser });
        return embedded.result ?? spec;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogError: vi.fn(), LogStatus: vi.fn() };
});

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;
const spec = { name: 'SalesByRegion', title: 'Sales by Region', code: 'function SalesByRegion() {}' } as unknown as ComponentSpec;
/** One byte more than the 1 MB Teams accepts for an inline image. */
const TOO_LARGE_BYTES = 1024 * 1024 + 1;

function returns(result: FakeRunResult): void {
    harness.run = async () => result;
}

beforeEach(() => {
    harness.managers = [];
    harness.executions = [];
    harness.pages = [];
    embedded.calls = [];
    embedded.result = null;
    harness.mockupBox = { x: 0, y: 0, width: 400, height: 300 };
    harness.screenshotBytes = Buffer.from('mockup-png');
    returns({ success: true, codeExecutionSuccess: true, screenshot: Buffer.from('png-bytes'), errors: [] });
});

describe('ReportImageRenderer', () => {
    it('renders the report as the sender in a 1024 x 768 window and returns the picture as base64', async () => {
        const image = await new ReportImageRenderer().Render(spec, sender);

        expect(image).toBe(Buffer.from('png-bytes').toString('base64'));
        expect(harness.executions[0].componentSpec).toBe(spec);
        expect(harness.executions[0].contextUser).toBe(sender);
        expect(harness.managers[0].options.viewport).toEqual({ width: 1024, height: 768 });
        expect(harness.managers[0].closed).toBe(true);
    });

    it('returns null when the report code fails, so an error screen is never posted', async () => {
        returns({ success: false, codeExecutionSuccess: false, screenshot: Buffer.from('error-screen'), errors: [{ message: 'x is undefined' }] });

        expect(await new ReportImageRenderer().Render(spec, sender)).toBeNull();
    });

    it('returns null for a picture larger than Teams accepts (1 MB)', async () => {
        returns({ success: true, codeExecutionSuccess: true, screenshot: Buffer.alloc(TOO_LARGE_BYTES), errors: [] });

        expect(await new ReportImageRenderer().Render(spec, sender)).toBeNull();
    });

    it('closes the browser and returns null when the render throws', async () => {
        harness.run = async () => { throw new Error('Chromium is not installed'); };

        expect(await new ReportImageRenderer().Render(spec, sender)).toBeNull();
        expect(harness.managers[0].closed).toBe(true);
    });

    it('runs one render at a time', async () => {
        let running = 0;
        let mostAtOnce = 0;
        harness.run = async () => {
            running++;
            mostAtOnce = Math.max(mostAtOnce, running);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running--;
            return { success: true, codeExecutionSuccess: true, screenshot: Buffer.from('png'), errors: [] };
        };
        const renderer = new ReportImageRenderer();

        await Promise.all([renderer.Render(spec, sender), renderer.Render(spec, sender), renderer.Render(spec, sender)]);

        expect(mostAtOnce).toBe(1);
        expect(harness.executions).toHaveLength(3);
    });

    it('runs a registry report with the components fetched from its registry', async () => {
        const reference = { name: 'AgentsByStatus', location: 'registry', registry: 'Skip', namespace: 'operations/ai-agents' } as unknown as ComponentSpec;
        const withCode = { ...reference, location: 'embedded', code: 'function AgentsByStatus() {}' } as unknown as ComponentSpec;
        embedded.result = withCode;

        await new ReportImageRenderer().Render(reference, sender);

        expect(embedded.calls).toEqual([{ spec: reference, contextUser: sender }]);
        expect(harness.executions[0].componentSpec).toBe(withCode);
    });

    describe('RenderMockup', () => {
        it('draws the mockup HTML with scripts and network turned off, cropped to the mockup', async () => {
            const image = await new ReportImageRenderer().RenderMockup('<div>Mockup</div>');

            expect(image).toBe(Buffer.from('mockup-png').toString('base64'));
            expect(harness.pages[0].content).toContain('<div>Mockup</div>');
            expect(harness.pages[0].content).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'`);
            expect(harness.pages[0].clip).toEqual(harness.mockupBox);
            expect(harness.managers[0].closed).toBe(true);
        });

        it('crops a mockup larger than the window to the first screen', async () => {
            harness.mockupBox = { x: 0, y: 0, width: 2000, height: 3000 };

            await new ReportImageRenderer().RenderMockup('<div>Tall mockup</div>');

            expect(harness.pages[0].clip).toEqual({ x: 0, y: 0, width: 1024, height: 768 });
        });
    });

    describe('RenderImage', () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>').toString('base64');

        it('draws the image scaled to fit the window, with scripts and network turned off, as a JPEG', async () => {
            harness.screenshotBytes = Buffer.from('image-jpeg');

            const image = await new ReportImageRenderer().RenderImage('image/svg+xml', svg);

            expect(image).toBe(Buffer.from('image-jpeg').toString('base64'));
            const page = harness.pages[0];
            expect(page.content).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'`);
            expect(page.content).toContain(`<img id="mj-image" src="data:image/svg+xml;base64,${svg}"`);
            expect(page.content).toContain('max-width: 1024px');
            expect(page.content).toContain('max-height: 768px');
            expect(page.measured).toBe('#mj-image');
            expect(page.clip).toEqual(harness.mockupBox);
            expect(page.type).toBe('jpeg');
            expect(page.quality).toBe(80);
            expect(harness.managers[0].closed).toBe(true);
        });

        it('returns null when the copy is larger than Teams accepts (1 MB)', async () => {
            harness.screenshotBytes = Buffer.alloc(TOO_LARGE_BYTES);

            expect(await new ReportImageRenderer().RenderImage('image/png', 'iVBORw0KGgo=')).toBeNull();
        });

        it('returns null without opening a browser for a MIME type or data that could break out of the page', async () => {
            const renderer = new ReportImageRenderer();

            expect(await renderer.RenderImage('image/png" onerror="x', 'iVBORw0KGgo=')).toBeNull();
            expect(await renderer.RenderImage('text/html', 'PGgxPg==')).toBeNull();
            expect(await renderer.RenderImage('image/png', 'abc"><script>')).toBeNull();
            expect(harness.managers).toHaveLength(0);
        });
    });
});
