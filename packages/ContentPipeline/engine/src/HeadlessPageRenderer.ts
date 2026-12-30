/**
 * @fileoverview {@link HeadlessPageRenderer} — loads a page in a headless Chromium, so a page built by script
 * in the browser is read as a visitor sees it.
 *
 * Selected per source with `Configuration.PageRenderer: 'Headless'`. Playwright is an optional peer dependency,
 * imported only when a page is first rendered; a deployment that never selects this renderer never needs it.
 * One browser is shared by the process and closed after a minute with nothing to render; each page gets a
 * context of its own, closed when the page is read.
 *
 * Every request the page makes (the page, its scripts, images and frames) goes through a route that refuses
 * private and non-web addresses (MJ's SSRF guard) and adds the source's session headers only for the
 * session's own origins, so a third-party script host never sees them.
 *
 * Redirects are checked hop by hop. A route sees only the first request of a redirect: the browser follows the
 * rest itself (Playwright: "The handler will only be called for the first url if the response is a redirect").
 * So the route fetches every request itself without following redirects ({@link HeadlessPageRenderer.RouteRequest}):
 * - the page's own navigation stops at a redirect; {@link HeadlessPageRenderer.Render} checks where it points
 *   and navigates there, a new navigation that goes through the route again (and keeps the page's URL right);
 * - anything else (scripts, images, frames, the page's own fetches) has its redirects followed by the route,
 *   each hop checked, and the browser is handed the last answer. Each hop goes as a browser's would
 *   ({@link NextHopRequest}): the browser's `Cookie` is for the first address only (the context adds each hop's
 *   own), a hop to another origin carries no `Authorization`, and a request turned into a GET drops its body.
 *
 * WebSockets do not go through the route at all, so the page may open none: reading a page never needs a live
 * connection.
 *
 * A session whose artifact carries a browser storage state (`AccessArtifact.Extensions.StorageState`, from the
 * `BrowserLogin` Access driver) is restored into each page's context, cookies and `localStorage` both, when the
 * page is on one of the session's origins. Only what belongs to the render's access origins is restored, and every
 * cookie as a host-only cookie of one of their hosts ({@link RestorableStorageState}), so Chromium sends none to
 * another subdomain; an origin whose cookies were restored is not sent the session's `Cookie` header again. How a
 * page is loaded is the source's `PageRendererOptions` (`WaitUntil`, `WaitSelector`, `ScrollToBottom`, `UserAgent`),
 * all of it within the render's `TimeoutMs`; how Chromium is launched is the deployment's
 * ({@link HeadlessPageRenderer.LaunchArgs}, or `MJ_HEADLESS_CHROMIUM_ARGS`).
 *
 * Not covered: the address is checked by name before each request is fetched, so a DNS server that answers
 * differently between the check and the fetch could still reach a private address. Closing that needs every
 * connection made to an address checked at connect time (a proxy of our own).
 *
 * @module @memberjunction/content-pipeline
 */

import type { APIRequestContext, APIResponse, Browser, BrowserContextOptions, Page, Route } from 'playwright';
import { LogError } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { AssertPublicUrl } from '@memberjunction/network-utils';
import {
    AccessHeadersFor,
    BasePageRenderer,
    PageRenderOptions,
    PageRenderRequest,
    PageRenderResult,
    SessionStorageCookie,
    SessionStorageState,
    SessionStorageStateOf,
} from '@memberjunction/content-pipeline-base';

/** The registered key. */
export const HEADLESS_PAGE_RENDERER = 'Headless';

/** How long a page may take to load and settle when the source sets no limit. */
const DEFAULT_TIMEOUT_MS = 30_000;
/** How long the shared browser stays open with nothing to render. */
const IDLE_CLOSE_MS = 60_000;
/** The most redirects one request may take (Chromium's own limit). */
const MAX_REDIRECTS = 20;
/** How long `WaitSelector` may take to appear when the source sets no `WaitSelectorTimeoutMs`. */
const DEFAULT_WAIT_SELECTOR_TIMEOUT_MS = 10_000; // content that arrives after load usually does within seconds
/** The most scroll steps `ScrollToBottom` takes, so an endless feed cannot hold a render forever. */
const MAX_SCROLL_STEPS = 50; // fifty screens of lazy content; the render's own timeout still bounds it
/** The longest pause between scroll steps, for content loaded on scroll to arrive. */
const SCROLL_PAUSE_MS = 250;
/** Headers that carry the browser's credentials, dropped on a hop to another origin. `Cookie` and `Host` are dropped on every hop. */
const CROSS_ORIGIN_DROPPED_HEADERS: readonly string[] = ['authorization', 'proxy-authorization'];
/** Headers that describe a body, dropped with it when a redirect turns the request into a GET. */
const BODY_HEADERS: readonly string[] = ['content-type', 'content-length'];
/** The environment variable that adds Chromium launch arguments (space-separated), e.g. `--no-sandbox` in a container. */
export const HEADLESS_CHROMIUM_ARGS_ENV = 'MJ_HEADLESS_CHROMIUM_ARGS';

/** What one render's route knows: the page whose navigation it watches, and how subsequent hops are fetched. */
export interface HeadlessRenderState {
    /** The page being rendered; its main frame's navigations stop at a redirect (see `Render`). */
    Page: Page | null;
    /** Where the page's navigation was last redirected; `Render` checks it and navigates there. */
    RedirectTo: string | null;
    /** Fetches a redirect's later hops, with the context's cookies. */
    Requests: APIRequestContext;
    /**
     * The origins (scheme and host) the restored session cookies go to: their requests already carry the cookies, so
     * the session's `Cookie` header is not added for them. Unset: none was restored.
     */
    RestoredCookieOrigins?: ReadonlySet<string>;
}

/** One request of a redirect chain followed by hand: where it goes, how, and with what. */
export interface RedirectHopRequest {
    URL: string;
    Method: string;
    Body: Buffer | null;
    Headers: Record<string, string>;
}

@RegisterClass(BasePageRenderer, HEADLESS_PAGE_RENDERER)
export class HeadlessPageRenderer extends BasePageRenderer {
    public readonly Key: string = HEADLESS_PAGE_RENDERER;

    /**
     * Extra Chromium launch arguments for this process (e.g. `['--no-sandbox', '--disable-dev-shm-usage']` in a
     * container), added to those in {@link HEADLESS_CHROMIUM_ARGS_ENV}. Read when the shared browser launches.
     */
    public static LaunchArgs: string[] = [];

    private static browser: Promise<Browser> | null = null;
    private static inUse = 0;
    private static idleTimer: ReturnType<typeof setTimeout> | null = null;

    public async Render(request: PageRenderRequest): Promise<PageRenderResult> {
        if (request.Signal.aborted) {
            throw new Error('Render aborted before starting');
        }
        await this.AssertAllowed(request.URL);
        // One deadline for loading and settling both, so the options cannot hold a render past TimeoutMs.
        const deadline = Date.now() + (request.TimeoutMs ?? DEFAULT_TIMEOUT_MS);
        const browser = await HeadlessPageRenderer.acquire();
        let context: Awaited<ReturnType<Browser['newContext']>> | null = null;
        const abort = () => void context?.close().catch(() => undefined);
        request.Signal.addEventListener('abort', abort, { once: true });
        try {
            if (request.Signal.aborted) {
                throw new Error('Render aborted before navigation');
            }
            const storage = this.storageStateFor(request);
            context = await browser.newContext(this.contextOptions(request, storage));
            const state: HeadlessRenderState = {
                Page: null,
                RedirectTo: null,
                Requests: context.request,
                RestoredCookieOrigins: RestoredCookieOrigins(storage, request.AccessOrigins),
            };
            await context.route('**/*', (route) => this.RouteRequest(route, request, state));
            await context.routeWebSocket(/.*/, (socket) => socket.close({ code: 1008, reason: 'WebSockets are not allowed when rendering a page' }));
            const page = await context.newPage();
            state.Page = page;
            const response = await this.navigate(page, this.withAccessQuery(request), request, state, deadline);
            await this.settle(page, request, deadline);
            const finalUrl = page.url();
            if (/^https?:/i.test(finalUrl)) {
                await this.AssertAllowed(finalUrl);
            }
            const html = await page.content();
            const screenshot = await this.captureScreenshotIfRequested(page, request, deadline);
            return {
                Html: html,
                FinalURL: finalUrl,
                Status: response?.status() ?? 0,
                ...(screenshot ? { Screenshot: screenshot, ScreenshotMimeType: 'image/png' } : {}),
            };
        } finally {
            request.Signal.removeEventListener('abort', abort);
            await context?.close().catch(() => undefined);
            HeadlessPageRenderer.release();
        }
    }

    /**
     * Load the page, following its redirects one navigation at a time: the route stops the page's navigation at
     * a redirect and says where it points, and each hop is checked here before the page goes there.
     */
    private async navigate(page: Page, url: string, request: PageRenderRequest, state: HeadlessRenderState, deadline: number) {
        for (let hops = 0; ; hops++) {
            state.RedirectTo = null;
            const response = await page.goto(url, { waitUntil: request.Options?.WaitUntil ?? 'networkidle', timeout: Math.max(1, deadline - Date.now()) });
            const next = state.RedirectTo as string | null;
            if (!next) {
                return response;
            }
            if (hops >= MAX_REDIRECTS) {
                throw new Error(`'${request.URL}' redirected more than ${MAX_REDIRECTS} times`);
            }
            await this.AssertAllowed(next);
            url = next;
        }
    }

    /** The page's context: no service workers, the source's User-Agent, and the session's browser state when it is for this page. */
    private contextOptions(request: PageRenderRequest, storage: SessionStorageState | null): BrowserContextOptions {
        return {
            serviceWorkers: 'block',
            ...(request.Options?.UserAgent ? { userAgent: request.Options.UserAgent } : {}),
            ...(storage ? { storageState: ToPlaywrightStorageState(storage) } : {}),
        };
    }

    /**
     * The session's browser state, when it carries one and the page is on one of the session's origins, cut to the
     * render's access origins ({@link RestorableStorageState}).
     */
    private storageStateFor(request: PageRenderRequest): SessionStorageState | null {
        const state = SessionStorageStateOf(request.Access);
        if (!state) {
            return null;
        }
        try {
            return this.isAccessOrigin(new URL(request.URL).origin, request) ? RestorableStorageState(state, request.AccessOrigins) : null;
        } catch {
            return null;
        }
    }

    /**
     * After navigation: wait for the source's selector, and scroll to the bottom when asked, so late content is
     * there; both within the render's deadline and its signal.
     */
    private async settle(page: Page, request: PageRenderRequest, deadline: number): Promise<void> {
        const options: PageRenderOptions | undefined = request.Options;
        if (options?.WaitSelector) {
            const configured = options.WaitSelectorTimeoutMs;
            // 0 or less would turn Playwright's timeout off: treat it as unset.
            const timeout = configured !== undefined && configured > 0 ? configured : DEFAULT_WAIT_SELECTOR_TIMEOUT_MS;
            await page.waitForSelector(options.WaitSelector, { state: 'visible', timeout: Math.max(1, Math.min(timeout, deadline - Date.now())) });
        }
        if (options?.ScrollToBottom) {
            await ScrollToBottom(page, deadline, request.Signal);
        }
    }

    /**
     * Captures a PNG screenshot within the render's remaining deadline when requested via `Options.CaptureScreenshot`.
     * Screenshot failure is non-fatal (returns undefined so the rendered HTML is preserved), except when the render's
     * cancellation signal aborted.
     */
    private async captureScreenshotIfRequested(page: Page, request: PageRenderRequest, deadline: number): Promise<Uint8Array | undefined> {
        if (!request.Options?.CaptureScreenshot) {
            return undefined;
        }
        if (request.Signal.aborted) {
            throw new Error('Render aborted before capturing screenshot');
        }
        try {
            const buffer = await page.screenshot({
                type: 'png',
                fullPage: request.Options.ScreenshotFullPage === true,
                timeout: Math.max(1, deadline - Date.now()),
            });
            if (request.Signal.aborted) {
                throw new Error('Render aborted while capturing screenshot');
            }
            return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        } catch (error) {
            if (request.Signal.aborted) {
                throw error;
            }
            LogError(`HeadlessPageRenderer: screenshot capture failed for '${request.URL}': ${error instanceof Error ? error.message : String(error)}`);
            return undefined;
        }
    }

    /**
     * Run `work` with the shared browser, which stays open (and is closed after a while idle) like a render's. For
     * other browser work of the pipeline, such as a browser login, so it launches no second Chromium.
     */
    public static async WithBrowser<T>(work: (browser: Browser) => Promise<T>): Promise<T> {
        const browser = await HeadlessPageRenderer.acquire();
        try {
            return await work(browser);
        } finally {
            HeadlessPageRenderer.release();
        }
    }

    /** Close the shared browser now (a worker shutting down, a test). */
    public static async Shutdown(): Promise<void> {
        const browser = HeadlessPageRenderer.browser;
        HeadlessPageRenderer.browser = null;
        if (HeadlessPageRenderer.idleTimer) {
            clearTimeout(HeadlessPageRenderer.idleTimer);
            HeadlessPageRenderer.idleTimer = null;
        }
        await (await browser?.catch(() => null))?.close().catch(() => undefined);
    }

    /**
     * Refuse an address the page may not load: anything but http(s) (data: and blob: are the page's own), and
     * any host that resolves to a private or reserved address.
     */
    protected async AssertAllowed(url: string): Promise<void> {
        await AssertPublicUrl(url);
    }

    /**
     * One request the page makes. It is refused when its address may not be loaded; otherwise it is fetched
     * here, never letting the browser follow a redirect unchecked:
     * - the page's own navigation that is redirected is answered with an empty page, and `RedirectTo` says where
     *   it points
     *   ({@link HeadlessPageRenderer.navigate} checks it and goes there);
     * - any other request has its redirects followed here, each hop checked, and the browser gets the last answer.
     * The session's headers go only to the session's own origins, hop by hop.
     */
    protected async RouteRequest(route: Route, request: PageRenderRequest, state: HeadlessRenderState): Promise<void> {
        const sent = route.request();
        const target = sent.url();
        if (target.startsWith('data:') || target.startsWith('blob:')) {
            return route.continue();
        }
        if (!(await this.allowed(target))) {
            return route.abort('blockedbyclient');
        }
        const pageNavigation = sent.isNavigationRequest() && state.Page !== null && this.frameOf(route) === state.Page.mainFrame();
        let response: APIResponse;
        try {
            response = await route.fetch({ maxRedirects: 0, headers: this.headersFor(target, sent.headers(), request, state) });
            let hop = FirstHopRequest(target, sent.method(), sent.postDataBuffer(), sent.headers());
            let hops = 0;
            for (let next = this.redirectOf(response, hop.URL); next; next = this.redirectOf(response, hop.URL)) {
                if (sent.isNavigationRequest() && !pageNavigation && new URL(next).origin !== new URL(hop.URL).origin) {
                    return await this.navigateFrameOn(route, response, hop, next);
                }
                if (pageNavigation) {
                    // An empty page, not an abort: an abort sends the browser to its error page, which races
                    // the navigation to the next hop.
                    state.RedirectTo = next;
                    return route.fulfill({ status: 200, contentType: 'text/html', body: '' });
                }
                if (++hops > MAX_REDIRECTS || !(await this.allowed(next))) {
                    return route.abort('blockedbyclient');
                }
                hop = NextHopRequest(hop, response.status(), next);
                response = await state.Requests.fetch(hop.URL, {
                    method: hop.Method,
                    headers: this.headersFor(hop.URL, hop.Headers, request, state),
                    ...(hop.Body ? { data: hop.Body } : {}),
                    maxRedirects: 0,
                });
            }
        } catch {
            return route.abort('failed');
        }
        return route.fulfill({ response });
    }

    /**
     * A frame's navigation redirected to another origin: answered with a page that sends the frame there itself
     * ({@link NavigateOnPage}), so the other origin's page loads in its own origin, never fulfilled under this
     * address (where its scripts would act as this origin). The new navigation comes through the route and is
     * checked; a body (a form post) is not carried to another origin.
     */
    private async navigateFrameOn(route: Route, redirect: APIResponse, hop: RedirectHopRequest, next: string): Promise<void> {
        const keepsBody = (redirect.status() === 307 || redirect.status() === 308) && hop.Body !== null;
        if (keepsBody || !(await this.allowed(next))) {
            return route.abort('blockedbyclient');
        }
        return route.fulfill({ status: 200, headers: NavigateOnHeaders(redirect), body: NavigateOnPage(next) });
    }

    /** Whether an address may be loaded; checked on every request and every hop so an origin check is never cached. */
    private async allowed(url: string): Promise<boolean> {
        try {
            new URL(url);
        } catch {
            return false;
        }
        return this.AssertAllowed(url).then(() => true, () => false);
    }

    /** Where a redirect answer points (absolute), or null when it is not a redirect. */
    private redirectOf(response: APIResponse, url: string): string | null {
        const location = response.headers()['location'];
        if (response.status() < 300 || response.status() > 399 || !location) {
            return null;
        }
        try {
            return new URL(location, url).href;
        } catch {
            return null;
        }
    }

    /**
     * The request's headers, with the session's for this address's origin ({@link AccessHeadersFor}) added when it
     * is one of the session's own origins; a session header replaces the browser's of the same name.
     */
    private headersFor(url: string, headers: Record<string, string>, request: PageRenderRequest, state: HeadlessRenderState): Record<string, string> {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return headers;
        }
        const sessionHeaders = this.isAccessOrigin(parsed.origin, request) ? AccessHeadersFor(request.Access, url) : undefined;
        if (!sessionHeaders) {
            return headers;
        }
        // Where the browser state's cookies were restored the context sends them; a Cookie header would replace them.
        const restored = state.RestoredCookieOrigins?.has(parsed.origin) ?? false;
        const session = restored ? WithoutHeaders(sessionHeaders, ['cookie']) : sessionHeaders;
        return { ...WithoutHeaders(headers, Object.keys(session).map((name) => name.toLowerCase())), ...session };
    }

    /** The frame a request came from; a request with none (a service worker's) is never the page's. */
    private frameOf(route: Route) {
        try {
            return route.request().frame();
        } catch {
            return null;
        }
    }

    /** The page's URL with the session's query parameters, when the page's own origin may have them. */
    private withAccessQuery(request: PageRenderRequest): string {
        const query = request.Access?.QueryParameters;
        if (!query || Object.keys(query).length === 0) {
            return request.URL;
        }
        const url = new URL(request.URL);
        if (!this.isAccessOrigin(url.origin, request)) {
            return request.URL;
        }
        for (const [name, value] of Object.entries(query)) {
            url.searchParams.set(name, value);
        }
        return url.toString();
    }

    private isAccessOrigin(origin: string, request: PageRenderRequest): boolean {
        return request.AccessOrigins.some((allowed) => {
            try {
                return new URL(allowed).origin === origin;
            } catch {
                return false;
            }
        });
    }

    /** The shared browser, launched on first use; kept open while pages render. */
    private static async acquire(): Promise<Browser> {
        HeadlessPageRenderer.inUse++;
        if (HeadlessPageRenderer.idleTimer) {
            clearTimeout(HeadlessPageRenderer.idleTimer);
            HeadlessPageRenderer.idleTimer = null;
        }
        const existingPromise = HeadlessPageRenderer.browser;
        if (existingPromise) {
            const existing = await existingPromise.catch(() => null);
            if ((!existing || !existing.isConnected()) && HeadlessPageRenderer.browser === existingPromise) {
                HeadlessPageRenderer.browser = null;
            }
        }
        const launchPromise = HeadlessPageRenderer.browser ?? (HeadlessPageRenderer.browser = HeadlessPageRenderer.launch());
        try {
            return await launchPromise;
        } catch (error) {
            if (HeadlessPageRenderer.browser === launchPromise) {
                HeadlessPageRenderer.browser = null;
            }
            HeadlessPageRenderer.release();
            throw error;
        }
    }

    private static launch(): Promise<Browser> {
        const launchPromise: Promise<Browser> = (async () => {
            let chromium: Awaited<typeof import('playwright')>['chromium'];
            try {
                ({ chromium } = await import('playwright'));
            } catch (error) {
                throw new Error(
                    `The Headless page renderer needs the 'playwright' package (and a Chromium for it: npx playwright install chromium): ${error instanceof Error ? error.message : String(error)}`,
                );
            }
            const browser = await chromium.launch({ headless: true, args: HeadlessPageRenderer.launchArgs() });
            browser.once('disconnected', () => {
                if (HeadlessPageRenderer.browser === launchPromise) {
                    HeadlessPageRenderer.browser = null;
                }
            });
            if (!browser.isConnected() && HeadlessPageRenderer.browser === launchPromise) {
                HeadlessPageRenderer.browser = null;
            }
            return browser;
        })();
        return launchPromise;
    }

    /** {@link LaunchArgs} plus those in {@link HEADLESS_CHROMIUM_ARGS_ENV}, each once. */
    private static launchArgs(): string[] {
        const fromEnv = (process.env[HEADLESS_CHROMIUM_ARGS_ENV] ?? '').split(/\s+/).filter((a) => a.length > 0);
        return [...new Set([...fromEnv, ...HeadlessPageRenderer.LaunchArgs])];
    }

    /** One render done; close the browser once nothing has used it for a while. */
    private static release(): void {
        HeadlessPageRenderer.inUse = Math.max(0, HeadlessPageRenderer.inUse - 1);
        if (HeadlessPageRenderer.inUse > 0 || !HeadlessPageRenderer.browser) {
            return;
        }
        if (HeadlessPageRenderer.idleTimer) {
            clearTimeout(HeadlessPageRenderer.idleTimer);
        }
        HeadlessPageRenderer.idleTimer = setTimeout(() => {
            HeadlessPageRenderer.Shutdown().catch((error) => LogError(`HeadlessPageRenderer: closing the browser failed: ${String(error)}`));
        }, IDLE_CLOSE_MS);
        HeadlessPageRenderer.idleTimer.unref?.();
    }
}

/**
 * Scroll a page to its bottom a screen at a time until it stops growing (or {@link MAX_SCROLL_STEPS}), for content
 * loaded on scroll. Stops at the render's deadline (the page is read as far as it got); an abort fails the render.
 */
async function ScrollToBottom(page: Page, deadline: number, signal: AbortSignal): Promise<void> {
    let height = -1;
    for (let step = 0; step < MAX_SCROLL_STEPS && Date.now() < deadline; step++) {
        if (signal.aborted) {
            throw new Error('Render aborted while scrolling');
        }
        const { Height, AtBottom } = await page.evaluate(() => {
            window.scrollBy(0, window.innerHeight);
            // An XML or SVG document has no body; a frameset's does not scroll.
            const scroller = document.scrollingElement ?? document.body ?? document.documentElement;
            const scrollHeight = scroller ? scroller.scrollHeight : 0;
            return { Height: scrollHeight, AtBottom: window.scrollY + window.innerHeight >= scrollHeight - 2 };
        });
        if (AtBottom && Height === height) {
            return;
        }
        height = Height;
        await page.waitForTimeout(Math.max(0, Math.min(SCROLL_PAUSE_MS, deadline - Date.now())));
    }
}

/** The first request of a chain the route follows: the browser's `Cookie` and `Host` are for its address alone. */
export function FirstHopRequest(url: string, method: string, body: Buffer | null, headers: Record<string, string>): RedirectHopRequest {
    return { URL: url, Method: method, Body: body, Headers: WithoutHeaders(headers, ['cookie', 'host']) };
}

/**
 * The request a redirect leads to, as a browser sends it: a 303 (and a 301/302 answering a POST) goes on as a GET
 * without the body or the headers describing it; a 307/308 keeps both, but only if the request still has its body
 * (a POST turned into a GET stays bodiless). A hop to another origin drops the credentials
 * ({@link CROSS_ORIGIN_DROPPED_HEADERS}), and they stay dropped for the rest of the chain.
 */
export function NextHopRequest(previous: RedirectHopRequest, status: number, next: string): RedirectHopRequest {
    const toGet = status === 303 ? previous.Method !== 'HEAD' : (status === 301 || status === 302) && previous.Method === 'POST';
    const crossOrigin = new URL(next).origin !== new URL(previous.URL).origin;
    const dropped = [...(crossOrigin ? CROSS_ORIGIN_DROPPED_HEADERS : []), ...(toGet ? BODY_HEADERS : [])];
    return {
        URL: next,
        Method: toGet ? 'GET' : previous.Method,
        Body: toGet ? null : previous.Body,
        Headers: WithoutHeaders(previous.Headers, dropped),
    };
}

/** `headers` without the named ones (lower-case names; matched without case). */
function WithoutHeaders(headers: Record<string, string>, names: readonly string[]): Record<string, string> {
    return Object.fromEntries(Object.entries(headers).filter(([name]) => !names.includes(name.toLowerCase())));
}

/**
 * The part of a session's browser state a render may restore: the `localStorage` of its access origins, and the
 * cookies that go to their hosts, each as a host-only cookie of that host. A `.example.com` cookie restored as it is
 * would go to every subdomain, including ones not in the access origins; so it becomes one host-only copy per
 * access host it covers. A host-only cookie of the same host, path and name wins over such a copy.
 */
export function RestorableStorageState(state: SessionStorageState, accessOrigins: readonly string[]): SessionStorageState {
    const origins = accessOrigins.map((o) => OriginOrNull(o)).filter((o): o is URL => o !== null);
    const hosts = [...new Set(origins.map((o) => o.hostname))];
    const kept = new Map<string, SessionStorageCookie>();
    const keep = (cookie: SessionStorageCookie, host: string) => {
        const restored = SchemeSafeCookie(cookie, host, origins);
        if (restored) {
            kept.set(`${host}|${cookie.Path}|${cookie.Name}`, restored);
        }
    };
    // Domains are matched without regard to case; a URL's hostname is already lower-case.
    for (const cookie of state.Cookies.filter((c) => !c.Domain.startsWith('.') && hosts.includes(c.Domain.toLowerCase()))) {
        keep(cookie, cookie.Domain.toLowerCase());
    }
    for (const cookie of state.Cookies.filter((c) => c.Domain.startsWith('.'))) {
        const domain = cookie.Domain.slice(1).toLowerCase();
        for (const host of hosts.filter((h) => h === domain || h.endsWith(`.${domain}`))) {
            if (!kept.has(`${host}|${cookie.Path}|${cookie.Name}`)) {
                keep(cookie, host);
            }
        }
    }
    const originNames = new Set(origins.map((o) => o.origin));
    return { Cookies: [...kept.values()], Origins: state.Origins.filter((o) => originNames.has(o.Origin)) };
}

/**
 * A cookie as it may be restored for `host`, given the schemes the access origins allow on that host, or null when it
 * may not be: a `Secure` cookie needs an https origin; a cookie for a host the session reaches only over https is
 * restored `Secure`, so the browser never sends it over plain http to that host.
 */
function SchemeSafeCookie(cookie: SessionStorageCookie, host: string, origins: readonly URL[]): SessionStorageCookie | null {
    const schemes = new Set(origins.filter((o) => o.hostname === host).map((o) => o.protocol));
    if (cookie.Secure && !schemes.has('https:')) {
        return null;
    }
    return { ...cookie, Domain: host, Secure: cookie.Secure || !schemes.has('http:') };
}

/**
 * The access origins the restored cookies go to (an https origin gets every restored cookie of its host, an http one
 * only the cookies that are not `Secure`): for these the session's `Cookie` header is left to the browser.
 */
export function RestoredCookieOrigins(storage: SessionStorageState | null, accessOrigins: readonly string[]): ReadonlySet<string> {
    const restored = new Set<string>();
    for (const origin of accessOrigins.map((o) => OriginOrNull(o)).filter((o): o is URL => o !== null)) {
        // Domains match without regard to case: an exported helper may be handed state no restore has normalized.
        if (storage?.Cookies.some((c) => c.Domain.toLowerCase() === origin.hostname && (!c.Secure || origin.protocol === 'https:'))) {
            restored.add(origin.origin);
        }
    }
    return restored;
}

/** The headers of a page standing in for a redirect: HTML, uncached, and the redirect's own cookies (one per line). */
export function NavigateOnHeaders(redirect: APIResponse): Record<string, string> {
    const cookies = redirect.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value);
    return { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(cookies.length > 0 ? { 'set-cookie': cookies.join('\n') } : {}) };
}

/**
 * A page that navigates on to `target` at once: a new navigation, which the route sees and checks. `marker`, when
 * given, names a `<meta>` placed before the script so a caller can tell the stand-in from the page it leads to.
 */
export function NavigateOnPage(target: string, marker?: string): string {
    const literal = JSON.stringify(target).replace(/</g, '\\u003c');
    const meta = marker ? `<meta name="${marker}">` : '';
    return `<!doctype html><html><head>${meta}<script>location.replace(${literal});</script></head><body></body></html>`;
}

function OriginOrNull(url: string): URL | null {
    try {
        return new URL(url);
    } catch {
        return null;
    }
}

/** A {@link SessionStorageState} in Playwright's `storageState` shape. */
export function ToPlaywrightStorageState(state: SessionStorageState): Exclude<BrowserContextOptions['storageState'], string | undefined> {
    return {
        cookies: state.Cookies.map((c) => ({
            name: c.Name,
            value: c.Value,
            domain: c.Domain,
            path: c.Path,
            expires: c.Expires,
            httpOnly: c.HttpOnly,
            secure: c.Secure,
            sameSite: c.SameSite,
        })),
        origins: state.Origins.map((o) => ({ origin: o.Origin, localStorage: o.LocalStorage.map((e) => ({ name: e.Name, value: e.Value })) })),
    };
}
