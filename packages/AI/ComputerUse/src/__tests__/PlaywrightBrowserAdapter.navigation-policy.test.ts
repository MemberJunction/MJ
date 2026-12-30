import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { launch, mockDnsLookup } = vi.hoisted(() => ({
    launch: vi.fn(),
    mockDnsLookup: vi.fn(async (host: string) => {
        if (host === 'rebind.attacker.example' || host === '127.0.0.1.nip.io') {
            return [{ address: '127.0.0.1', family: 4 }];
        }
        if (host === 'imds.attacker.example') {
            return [{ address: '169.254.169.254', family: 4 }];
        }
        if (host === 'dualstack.attacker.example') {
            return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }];
        }
        if (host === 'nxdomain.attacker.example') {
            throw Object.assign(new Error('getaddrinfo ENOTFOUND nxdomain.attacker.example'), { code: 'ENOTFOUND' });
        }
        return [{ address: '93.184.216.34', family: 4 }];
    }),
}));
vi.mock('node:dns/promises', () => ({ lookup: mockDnsLookup }));
vi.mock('playwright', () => ({ chromium: { launch, connect: vi.fn(), connectOverCDP: vi.fn() } }));

import { chromium } from 'playwright';
import { PlaywrightBrowserAdapter } from '../browser/PlaywrightBrowserAdapter.js';
import { ComputerUseEngine } from '../engine/ComputerUseEngine.js';
import { NavigationGuard } from '../browser/NavigationGuard.js';
import { BrowserConfig, NavigateAction } from '../types/browser.js';

type RouteHandler = (route: { request: () => { url: () => string }; abort: (code: string) => Promise<void>; continue: () => Promise<void> }) => Promise<void>;
type WsRouteHandler = (ws: { url: () => string; close: (opts?: { code?: number; reason?: string }) => Promise<void>; connectToServer: () => void }) => Promise<void>;

let events: EventEmitter;
const mainFrame = { url: () => currentUrl };
let currentUrl = 'about:blank';
/** Whether a navigation is in flight: a second one started meanwhile collides with it, as in Chromium. */
let inFlight = false;
/** Where a goto to each URL lands, standing in for a server's redirect. */
let redirects: Record<string, string> = {};
let page: {
    goto: ReturnType<typeof vi.fn>; route: ReturnType<typeof vi.fn>; routeWebSocket: ReturnType<typeof vi.fn>; on: EventEmitter['on']; off: EventEmitter['off']; mainFrame: () => typeof mainFrame;
    url: () => string; close: () => Promise<void>; setDefaultNavigationTimeout: () => void; setDefaultTimeout: () => void;
};

let context: { newPage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; addCookies: ReturnType<typeof vi.fn>; route: ReturnType<typeof vi.fn>; routeWebSocket: ReturnType<typeof vi.fn> };

beforeEach(() => {
    events = new EventEmitter();
    currentUrl = 'about:blank';
    inFlight = false;
    redirects = {};
    page = {
        // Like Chromium: a navigation takes a moment, commits (firing framenavigated) before goto resolves with
        // the landing's response, and one started while another is in flight is interrupted.
        goto: vi.fn(async (url: string) => {
            if (inFlight) {
                throw new Error('page.goto: Navigation is interrupted by another navigation');
            }
            inFlight = true;
            await new Promise((resolve) => setTimeout(resolve, 0));
            inFlight = false;
            const landed = redirects[url] ?? url;
            currentUrl = landed;
            events.emit('framenavigated', mainFrame);
            return landed === 'about:blank' ? null : { url: () => landed };
        }),
        route: vi.fn().mockResolvedValue(undefined),
        routeWebSocket: vi.fn().mockResolvedValue(undefined),
        on: events.on.bind(events),
        off: events.off.bind(events),
        mainFrame: () => mainFrame,
        url: () => currentUrl,
        close: async () => { events.emit('close'); },
        setDefaultNavigationTimeout: () => undefined,
        setDefaultTimeout: () => undefined,
    };
    context = { newPage: vi.fn().mockResolvedValue(page), close: vi.fn().mockResolvedValue(undefined), addCookies: vi.fn(), route: vi.fn().mockResolvedValue(undefined), routeWebSocket: vi.fn().mockResolvedValue(undefined) };
    launch.mockResolvedValue({ newContext: vi.fn().mockResolvedValue(context), contexts: () => [], close: vi.fn().mockResolvedValue(undefined), isConnected: () => true });
});

async function launched(): Promise<PlaywrightBrowserAdapter> {
    const adapter = new PlaywrightBrowserAdapter();
    await adapter.Launch(new BrowserConfig());
    return adapter;
}

describe('NavigationGuard.IsPrivateNetworkHost', () => {
    it('flags this machine and private networks, trailing dot or not, and IPv6 literals by their prefix', () => {
        for (const host of ['localhost', 'localhost.', 'api.localhost', 'intranet', '127.0.0.1', '127.0.0.1.', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[fd00::1]', '[fc00::1]', '[fe80::1]', '[::ffff:7f00:1]']) {
            expect([host, NavigationGuard.IsPrivateNetworkHost(host)]).toEqual([host, true]);
        }
    });

    it('flags private-network names and the remaining special-use ranges', () => {
        for (const host of ['metadata.google.internal', 'host.docker.internal', 'gateway.docker.internal', 'kubernetes.default.svc', 'db.internal', 'printer.local', 'nas.lan', 'wiki.corp', 'router.home.arpa', 'api.payments.svc', 'localhost.localdomain', 'nas.localdomain', 'router.home', 'wiki.intranet', 'db.private', '[fec0::1]', '[::7f00:1]', '[64:ff9b::7f00:1]', '[64:ff9b::a00:1]', '192.0.0.192', '198.18.0.1', '198.19.255.1']) {
            expect([host, NavigationGuard.IsPrivateNetworkHost(host)]).toEqual([host, true]);
        }
        // NAT64 to a public IPv4 is public.
        expect(NavigationGuard.IsPrivateNetworkHost('[64:ff9b::808:808]')).toBe(false);
    });

    it('lets public names through, including ones that merely start like an IPv6 prefix', () => {
        for (const host of ['example.com', 'fda.gov', 'fdic.gov', 'fcc.gov', 'fe80.example.com', '8.8.8.8', '172.32.0.1', '[2606:4700::1]', 'home.com', 'private.io', 'local.example.com', 'corp.example.org', 'intranet.example.net']) {
            expect([host, NavigationGuard.IsPrivateNetworkHost(host)]).toEqual([host, false]);
        }
    });
});

describe('PlaywrightBrowserAdapter data requests', () => {
    it('ages out a stuck fetch so repeated replay waits return immediately', async () => {
        const adapter = await launched();
        const engine = new ComputerUseEngine();
        engine.SetBrowserAdapter(adapter);
        vi.useFakeTimers();
        try {
            events.emit('request', { resourceType: () => 'fetch' });
            vi.advanceTimersByTime(29_999); // Just before the 30-second stale-request threshold.
            expect(adapter.IsNetworkQuiet).toBe(false);
            vi.advanceTimersByTime(1);
            expect(adapter.IsNetworkQuiet).toBe(true);
            const start = performance.now();
            for (const budget of [500, 1_000]) {
                const wait = engine['waitForReplayNetwork'](budget);
                await vi.runAllTimersAsync();
                await wait;
            }
            expect(performance.now()).toBe(start);
        } finally {
            vi.useRealTimers();
        }
    });

    it('clears pending requests on main-frame navigation only and detaches listeners on close', async () => {
        const adapter = await launched();
        const request = { resourceType: () => 'xhr' };
        events.emit('request', request);
        events.emit('framenavigated', { url: () => 'https://example.org/frame' });
        expect(adapter.IsNetworkQuiet).toBe(false);
        events.emit('framenavigated', mainFrame);
        events.emit('requestfailed', request);
        expect(adapter.IsNetworkQuiet).toBe(true);
        await adapter.Close();
        expect(events.eventNames()).toEqual([]);
    });

    it('tracks overlapping fetch and XHR requests through failures and chained responses', async () => {
        const adapter = await launched();
        const emit = events.emit.bind(events);
        const fetch = { resourceType: () => 'fetch' };
        const xhr = { resourceType: () => 'xhr' };
        vi.useFakeTimers();
        try {
            emit('request', { resourceType: () => 'image' });
            expect(adapter.IsNetworkQuiet).toBe(true);
            emit('request', fetch);
            emit('request', xhr);
            emit('requestfinished', fetch);
            vi.advanceTimersByTime(500); // The other request still blocks quiet after the paint window.
            expect(adapter.IsNetworkQuiet).toBe(false);
            emit('requestfailed', xhr);
            expect(adapter.IsNetworkQuiet).toBe(false);
            vi.advanceTimersByTime(500); // A failed request must release its slot too.
            expect(adapter.IsNetworkQuiet).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('PlaywrightBrowserAdapter.RestrictNavigation', () => {
    it('leaves an unrestricted adapter as it was', async () => {
        const adapter = await launched();
        await adapter.Navigate('file:///tmp/x.html');
        expect(page.goto).toHaveBeenCalledWith('file:///tmp/x.html', { waitUntil: 'load', timeout: 60_000 });
    });

    it('uses the configured navigation budget for both the start URL and replayed navigation', async () => {
        const adapter = new PlaywrightBrowserAdapter();
        const config = new BrowserConfig();
        config.NavigationTimeoutMs = 75_000; // Distinct from both the default navigation and action budgets.
        await adapter.Launch(config);
        await adapter.Navigate('https://example.com/');
        await adapter.ExecuteAction(Object.assign(new NavigateAction(), { Url: 'https://example.com/next' }));
        expect(page.goto.mock.calls.map(call => call[1])).toEqual([
            { waitUntil: 'load', timeout: config.NavigationTimeoutMs },
            { waitUntil: 'load', timeout: config.NavigationTimeoutMs },
        ]);
    });

    it('opens only http(s) and about:blank, through Navigate and through a Navigate action alike', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation(null);
        await expect(adapter.Navigate('file:///proc/self/environ')).rejects.toThrow('only http and https');
        const action = Object.assign(new NavigateAction(), { Url: 'chrome://settings' });
        expect((await adapter.ExecuteAction(action)).Success).toBe(false);
        await adapter.Navigate('about:blank');
        await adapter.Navigate('http://localhost:4000/'); // no private-network rule without an allow-list
        expect(page.goto.mock.calls.map((c) => c[0])).toEqual(['about:blank', 'http://localhost:4000/']);
    });

    it('with an allow-list, refuses private hosts except those listed, and aborts their requests', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation(['localhost:4200']);
        await expect(adapter.Navigate('http://localhost:4000/graphql')).rejects.toThrow('private network');
        await expect(adapter.Navigate('http://169.254.169.254/latest/meta-data')).rejects.toThrow('private network');
        await adapter.Navigate('http://localhost:4200/app');
        await adapter.Navigate('https://example.com/');
        expect(page.goto.mock.calls.map((c) => c[0])).toEqual(['http://localhost:4200/app', 'https://example.com/']);

        // A link the page follows, a fetch it makes, or a popup it opens goes through the context's route.
        expect(page.route).not.toHaveBeenCalled();
        const handler = context.route.mock.calls[0][1] as RouteHandler;
        const request = async (url: string) => {
            const route = { request: () => ({ url: () => url, headers: () => ({}) }), abort: vi.fn().mockResolvedValue(undefined), continue: vi.fn().mockResolvedValue(undefined) };
            await handler(route);
            return route.abort.mock.calls.length > 0 ? 'aborted' : 'continued';
        };
        expect(await request('http://10.0.0.5/admin')).toBe('aborted');
        expect(await request('https://example.com/a.js')).toBe('continued');
        // SEC-27: DNS-resolved private IPs are blocked on BOTH Navigate() and route interception
        expect(await request('http://127.0.0.1.nip.io/admin')).toBe('aborted');
        expect(await request('https://imds.attacker.example/latest/meta-data')).toBe('aborted');
        expect(await request('https://dualstack.attacker.example/api')).toBe('aborted');
        expect(await request('https://nxdomain.attacker.example/api')).toBe('aborted');
        // Non-http(s) schemes (file://, ftp://, ws://) are aborted cleanly in route()
        expect(await request('file:///etc/passwd')).toBe('aborted');
        expect(await request('ftp://internal.example/file')).toBe('aborted');
        expect(await request('ws://127.0.0.1:8080/socket')).toBe('aborted');

        // SEC-27: WebSocket route interceptor blocks private/DNS-rebound WS targets and allows public WS
        expect(context.routeWebSocket).toHaveBeenCalledTimes(1);
        const wsHandler = context.routeWebSocket.mock.calls[0][1] as WsRouteHandler;
        const testWs = async (url: string) => {
            const ws = { url: () => url, close: vi.fn().mockResolvedValue(undefined), connectToServer: vi.fn() };
            await wsHandler(ws);
            return ws.close.mock.calls.length > 0 ? 'closed' : ws.connectToServer.mock.calls.length > 0 ? 'connected' : 'none';
        };
        expect(await testWs('ws://127.0.0.1:8080/admin')).toBe('closed');
        expect(await testWs('wss://169.254.169.254/latest')).toBe('closed');
        expect(await testWs('wss://imds.attacker.example/ws')).toBe('closed');
        expect(await testWs('wss://example.com/ws')).toBe('connected');
        expect(await testWs('ws://localhost:4200/hmr')).toBe('connected');

        await expect(adapter.Navigate('http://rebind.attacker.example/secret')).rejects.toThrow('private network');
        await expect(adapter.Navigate('https://imds.attacker.example/latest/meta-data')).rejects.toThrow('private network');
    });

    it('on a context it attached to rather than created, intercepts only its own page', async () => {
        vi.mocked(chromium.connectOverCDP).mockResolvedValue({ contexts: () => [context], close: vi.fn(), isConnected: () => true } as never);
        const adapter = new PlaywrightBrowserAdapter();
        await adapter.Launch(Object.assign(new BrowserConfig(), { Connect: 'http://127.0.0.1:9222', ReuseExistingContext: true }));
        await adapter.RestrictNavigation([]);
        expect(context.route).not.toHaveBeenCalled();
        expect(page.route).toHaveBeenCalledTimes(1);
    });

    it('refuses a navigation a redirect lands on a private host, even after the listener has moved the page away', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation([]);
        redirects['https://short.example/x'] = 'http://169.254.169.254/latest/meta-data';
        await expect(adapter.Navigate('https://short.example/x')).rejects.toThrow('redirected to 169.254.169.254');
        expect(page.url()).toBe('about:blank');
        const action = Object.assign(new NavigateAction(), { Url: 'https://short.example/x' });
        const result = await adapter.ExecuteAction(action);
        expect(result.Success).toBe(false);
        expect(result.Error).toContain('redirected to 169.254.169.254');
    });

    it('a refused redirect leaves the next navigation free to run (its about:blank has finished first)', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation([]);
        redirects['https://short.example/x'] = 'http://169.254.169.254/latest/meta-data';
        await expect(adapter.Navigate('https://short.example/x')).rejects.toThrow('redirected to 169.254.169.254');
        await adapter.Navigate('https://example.com/');
        expect(page.url()).toBe('https://example.com/');
        const action = Object.assign(new NavigateAction(), { Url: 'https://short.example/x' });
        expect((await adapter.ExecuteAction(action)).Error).toContain('redirected to');
        expect((await adapter.ExecuteAction(Object.assign(new NavigateAction(), { Url: 'https://example.org/' }))).Success).toBe(true);
    });

    it('refuses a landing on any scheme other than http(s), as for a page that sends itself to data:', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation([]);
        redirects['https://example.com/go'] = 'data:text/html,<h1>x</h1>';
        await expect(adapter.Navigate('https://example.com/go')).rejects.toThrow('redirected to a data: page');
        currentUrl = 'blob:https://example.com/123';
        events.emit('framenavigated', mainFrame);
        expect(page.goto).toHaveBeenLastCalledWith('about:blank');
    });

    it('sends the page back when a main-frame navigation it did not start (a followed link) lands on a private host', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation([]);
        currentUrl = 'http://localhost:4000/graphql';
        events.emit('framenavigated', mainFrame);
        expect(page.goto).toHaveBeenLastCalledWith('about:blank');
    });

    it('SEC-27: sends the page back via async DNS check when a followed link lands on a public hostname resolving to a private IP', async () => {
        const adapter = await launched();
        await adapter.RestrictNavigation([]);
        currentUrl = 'http://127.0.0.1.nip.io/admin';
        events.emit('framenavigated', mainFrame);
        await vi.waitFor(() => {
            expect(page.url()).toBe('about:blank');
        });
        expect(page.goto).toHaveBeenLastCalledWith('about:blank');
    });
});
