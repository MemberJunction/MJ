/**
 * @fileoverview The headless renderer's Render, against a stand-in for Playwright, so it runs everywhere (the
 * real-browser tests in HeadlessPageRenderer.test.ts skip without Chromium).
 *
 * The stand-in browser sends each navigation through the route the renderer registered, as Chromium does, and
 * the route's fetches answer from a table of addresses. What is checked: the page may open no WebSocket, a
 * redirect of the page is checked before the page goes there, and a page whose address is refused once it
 * has loaded is not returned.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Route } from 'playwright';

const INTERNAL = 'http://10.0.0.5';

/** What each address answers: a status, and where it redirects. */
let answers: Record<string, { status: number; location?: string }> = {};
/** Where the page ends up, when a test wants it somewhere the route never saw. */
let landOn: string | null = null;
const fetched: string[] = [];
let socketHandler: ((socket: { close: (o: unknown) => void }) => void) | null = null;
const screenshotCalls: Array<{ type?: string; fullPage?: boolean; timeout?: number }> = [];
let screenshotError: Error | null = null;
let onScreenshot: (() => void) | null = null;
let contextClosed = 0;
const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

function apiResponse(url: string) {
    const a = answers[url] ?? { status: 200 };
    return { status: () => a.status, headers: () => (a.location ? { location: a.location } : {}) };
}

vi.mock('playwright', () => {
    const makeContext = () => {
        let handler: ((route: Route) => Promise<void>) | null = null;
        const mainFrame = {};
        let current = 'about:blank';
        const page = {
            mainFrame: () => mainFrame,
            url: () => current,
            content: async () => '<html><body>page</body></html>',
            screenshot: async (opts?: { type?: string; fullPage?: boolean; timeout?: number }) => {
                screenshotCalls.push(opts ?? {});
                onScreenshot?.();
                if (screenshotError) {
                    throw screenshotError;
                }
                return FAKE_PNG;
            },
            goto: async (url: string) => {
                let fulfilled: { status?: number } | undefined;
                let aborted = false;
                const route = {
                    request: () => ({
                        url: () => url,
                        method: () => 'GET',
                        headers: () => ({}),
                        postDataBuffer: () => null,
                        isNavigationRequest: () => true,
                        frame: () => mainFrame,
                    }),
                    fetch: async () => {
                        fetched.push(url);
                        return apiResponse(url);
                    },
                    fulfill: async (o: { response?: { status: () => number }; status?: number }) => {
                        fulfilled = { status: o.response ? o.response.status() : o.status };
                    },
                    abort: async () => {
                        aborted = true;
                    },
                    continue: async () => undefined,
                };
                await handler!(route as unknown as Route);
                if (aborted) {
                    throw new Error(`net::ERR_BLOCKED_BY_CLIENT at ${url}`);
                }
                current = landOn ?? url;
                return { status: () => fulfilled?.status ?? 0 };
            },
        };
        return {
            request: { fetch: async (url: string) => (fetched.push(url), apiResponse(url)) },
            route: async (_pattern: string, h: (route: Route) => Promise<void>) => {
                handler = h;
            },
            routeWebSocket: async (_pattern: RegExp, h: typeof socketHandler) => {
                socketHandler = h;
            },
            newPage: async () => page,
            close: async () => {
                contextClosed++;
            },
        };
    };
    const browser = { newContext: async () => makeContext(), isConnected: () => true, close: async () => undefined, once: () => undefined };
    return { chromium: { launch: async () => browser } };
});

import { HeadlessPageRenderer } from '../HeadlessPageRenderer.js';

class TestRenderer extends HeadlessPageRenderer {
    protected override async AssertAllowed(url: string): Promise<void> {
        if (url.startsWith(INTERNAL)) {
            throw new Error(`refused ${url}`);
        }
    }
}

const render = (url: string, options?: { CaptureScreenshot?: boolean; ScreenshotFullPage?: boolean }) =>
    new TestRenderer().Render({ URL: url, AccessOrigins: [], Options: options, Signal: new AbortController().signal });

afterEach(async () => {
    answers = {};
    landOn = null;
    fetched.length = 0;
    screenshotCalls.length = 0;
    screenshotError = null;
    onScreenshot = null;
    contextClosed = 0;
    socketHandler = null;
    await HeadlessPageRenderer.Shutdown();
});

describe('Render', () => {
    it('closes every WebSocket the page opens', async () => {
        await render('https://site.test/page');
        const close = vi.fn();
        socketHandler!({ close });
        expect(close).toHaveBeenCalled();
    });

    it("follows the page's redirect, each hop through the route", async () => {
        answers = { 'https://site.test/old': { status: 301, location: '/new' } };
        const result = await render('https://site.test/old');
        expect(fetched).toEqual(['https://site.test/old', 'https://site.test/new']);
        expect(result.FinalURL).toBe('https://site.test/new');
        expect(result.Status).toBe(200);
    });

    it('refuses a redirect of the page to a refused address, naming it, without going there', async () => {
        answers = { 'https://site.test/old': { status: 302, location: `${INTERNAL}/secret` } };
        await expect(render('https://site.test/old')).rejects.toThrow(`refused ${INTERNAL}/secret`);
        expect(fetched).toEqual(['https://site.test/old']);
    });

    it('refuses a page whose address is refused once it has loaded', async () => {
        landOn = `${INTERNAL}/landed`;
        await expect(render('https://site.test/page')).rejects.toThrow(`refused ${INTERNAL}/landed`);
    });

    it('captures a PNG screenshot only when Options.CaptureScreenshot is enabled', async () => {
        const plain = await render('https://site.test/page');
        expect(plain.Screenshot).toBeUndefined();
        expect(plain.ScreenshotMimeType).toBeUndefined();
        expect(screenshotCalls).toHaveLength(0);

        const withShot = await render('https://site.test/page', { CaptureScreenshot: true, ScreenshotFullPage: true });
        expect(withShot.Screenshot).toBeInstanceOf(Uint8Array);
        expect(Buffer.from(withShot.Screenshot!)).toEqual(FAKE_PNG);
        expect(withShot.ScreenshotMimeType).toBe('image/png');
        expect(screenshotCalls).toHaveLength(1);
        expect(screenshotCalls[0]).toMatchObject({ type: 'png', fullPage: true });
    });

    it('preserves rendered HTML and closes the browser context when optional screenshot capture throws', async () => {
        screenshotError = new Error('screenshot timeout');
        const result = await render('https://site.test/page', { CaptureScreenshot: true });
        expect(result.Html).toBe('<html><body>page</body></html>');
        expect(result.Status).toBe(200);
        expect(result.Screenshot).toBeUndefined();
        expect(contextClosed).toBe(1);
    });

    it('rejects and closes the browser context if the signal aborts while screenshot capture is resolving', async () => {
        const controller = new AbortController();
        onScreenshot = () => controller.abort();
        await expect(
            new TestRenderer().Render({
                URL: 'https://site.test/page',
                AccessOrigins: [],
                Options: { CaptureScreenshot: true },
                Signal: controller.signal,
            }),
        ).rejects.toThrow(/aborted/i);
        expect(contextClosed).toBeGreaterThanOrEqual(1);
    });
});
