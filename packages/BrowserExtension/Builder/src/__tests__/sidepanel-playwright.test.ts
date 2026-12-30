import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright';
import { ExtensionBrandBuilder } from '../index.js';

const REPO_METADATA_DIR = path.resolve(__dirname, '../../../../../metadata');
const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
};

const hasPlaywrightChromium = (() => {
    try {
        const execPath = chromium.executablePath();
        return Boolean(execPath && fs.existsSync(execPath));
    } catch {
        return false;
    }
})();

describe('ExtensionBrandBuilder Side Panel Playwright Smoke', () => {
    it.skipIf(!hasPlaywrightChromium)(
        'mounts stamped mj-copilot Angular 21 Side Panel in headless Chromium with 0 pageErrors and 0 consoleErrors',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-sidepanel-smoke-'));
            let server: http.Server | null = null;
            let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
            try {
                const builder = new ExtensionBrandBuilder();
                const res = builder.BuildFromMetadata({
                    MetadataDir: REPO_METADATA_DIR,
                    ApplicationName: 'Data Explorer',
                    TargetBrowsers: ['chrome'],
                    OutputRootDir: outDir,
                });
                const unpackedDir = res.PrimaryResult.UnpackedDir;

                server = http.createServer((req, rsp) => {
                    const cleanUrl = (req.url ?? '/').split('?')[0];
                    const rel = cleanUrl === '/' ? '/sidepanel.html' : cleanUrl;
                    const filePath = path.join(unpackedDir, rel);
                    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                        const ext = path.extname(filePath).toLowerCase();
                        rsp.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
                        fs.createReadStream(filePath).pipe(rsp);
                    } else {
                        rsp.writeHead(404);
                        rsp.end('Not found');
                    }
                });

                await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
                const addr = server.address();
                if (!addr || typeof addr === 'string') {
                    throw new Error('Failed to bind local smoke HTTP server port');
                }

                browser = await chromium.launch({ headless: true });
                const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });

                await page.goto(`http://127.0.0.1:${addr.port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('mj-extension-sidepanel-app', { timeout: 10000 });
                await page.waitForTimeout(500);

                const metrics = await page.evaluate(() => {
                    const root = document.querySelector('mj-extension-sidepanel-app');
                    const brandMark = document.querySelector('.mj-brand-mark');
                    const brandTitle = document.querySelector('.mj-sidepanel-title')?.textContent?.trim() ?? '';
                    const brokenImgs = Array.from(document.querySelectorAll('img')).filter(
                        (img) => !img.complete || img.naturalWidth === 0
                    ).length;
                    const primaryToken = getComputedStyle(document.documentElement)
                        .getPropertyValue('--mj-brand-primary')
                        .trim();
                    const shellStyle = Array.from(document.querySelectorAll('style'))
                        .map((s) => s.textContent ?? '')
                        .find((txt) => txt.includes('.mj-sidepanel-shell'));
                    return {
                        title: document.title,
                        rootHtmlLength: root?.innerHTML.length ?? 0,
                        bodyTextLength: document.body.innerText.trim().length,
                        brokenImgs,
                        hasBrandMark: Boolean(brandMark),
                        brandMarkText: brandMark?.textContent?.trim() ?? '',
                        brandTitle,
                        primaryToken,
                        shellStyleHasRawHex: /#[0-9a-fA-F]{3,8}\b/.test(shellStyle ?? ''),
                    };
                });

                expect(metrics.title).toBe('MemberJunction Agent');
                expect(metrics.rootHtmlLength).toBeGreaterThan(1000);
                expect(metrics.bodyTextLength).toBeGreaterThan(100);
                expect(metrics.brokenImgs).toBe(0);
                expect(metrics.hasBrandMark).toBe(true);
                expect(metrics.primaryToken.length).toBeGreaterThan(0);
                expect(metrics.shellStyleHasRawHex).toBe(false);
                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);

                // Verify HeaderLogoUrl + white-label PortalDisplayName/PlatformDisplayName hydration in headless Chromium
                const whiteLabelOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-whitelabel-smoke-'));
                let wlServer: http.Server | null = null;
                try {
                    const wlBuilt = builder.BuildBrandedExtension({
                        BrandSource: {
                            BrandSlug: 'white-label-smoke',
                            BrandName: 'Acme Browser Agent',
                            ShortName: 'AC',
                            Version: '2.0.0',
                            Description: 'White-label verification brand',
                            AssistantDisplayName: 'Acme Assist',
                            AgentTabLabel: 'Assist',
                            SidePanelHeaderTitle: 'Acme Sidekick',
                            PortalDisplayName: 'Acme Portal',
                            PlatformDisplayName: 'Acme Cloud',
                            HeaderLogoUrl: 'icons/icon-32.png',
                            Tagline: 'Acme Intelligence',
                            DefaultServerUrl: 'https://api.acme.example.com/graphql',
                            DefaultAuthProvider: 'msal',
                            UseChromeIdentityRedirect: true,
                            OAuthProviders: [
                                {
                                    Type: 'msal',
                                    DisplayName: 'Acme SSO',
                                    ClientId: '11111111-2222-3333-4444-555555555555',
                                    Authority: 'https://login.microsoftonline.com/common',
                                    Scopes: ['openid', 'profile'],
                                },
                            ],
                            DefaultControlBackend: 'content-script',
                            IncludeDebuggerPermission: false,
                            HostPermissions: ['<all_urls>'],
                            ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                            BlockedDomains: [],
                            ThemeSeeds: { primary: '#0f766e', accent: '#14b8a6', tertiary: '#134e4a', radius: 8 },
                            Icons: {
                                Icon16: 'icons/icon-16.png',
                                Icon32: 'icons/icon-32.png',
                                Icon48: 'icons/icon-48.png',
                                Icon128: 'icons/icon-128.png',
                            },
                        },
                        TargetBrowser: 'chrome',
                        OutputRootDir: whiteLabelOutDir,
                        CreateZipArchive: false,
                    });
                    const wlUnpackedDir = wlBuilt.UnpackedDir;
                    wlServer = http.createServer((req, rsp) => {
                        const cleanUrl = (req.url ?? '/').split('?')[0];
                        const rel = cleanUrl === '/' ? '/sidepanel.html' : cleanUrl;
                        const filePath = path.join(wlUnpackedDir, rel);
                        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                            const ext = path.extname(filePath).toLowerCase();
                            rsp.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
                            fs.createReadStream(filePath).pipe(rsp);
                        } else {
                            rsp.writeHead(404);
                            rsp.end('Not found');
                        }
                    });
                    await new Promise<void>((resolve) => wlServer!.listen(0, '127.0.0.1', resolve));
                    const wlAddr = wlServer.address();
                    if (!wlAddr || typeof wlAddr === 'string') {
                        throw new Error('Failed to bind white-label smoke server port');
                    }

                    const wlPage = await browser.newPage({ viewport: { width: 420, height: 800 } });
                    const wlPageErrors: string[] = [];
                    const wlConsoleErrors: string[] = [];
                    wlPage.on('pageerror', (err) => wlPageErrors.push(err.message));
                    wlPage.on('console', (msg) => {
                        if (msg.type() === 'error') {
                            wlConsoleErrors.push(msg.text());
                        }
                    });

                    await wlPage.goto(`http://127.0.0.1:${wlAddr.port}/sidepanel.html`, { waitUntil: 'networkidle' });
                    await wlPage.waitForSelector('mj-extension-sidepanel-app', { timeout: 10000 });
                    await wlPage.waitForSelector('[data-oauth-provider="msal"]', { timeout: 5000 });

                    const wlMetrics = await wlPage.evaluate(() => {
                        const markImg = document.querySelector('.mj-brand-mark .mj-brand-mark-img') as HTMLImageElement | null;
                        const oauthBtnText = document.querySelector('[data-oauth-provider="msal"]')?.textContent?.trim() ?? '';
                        const bodyText = document.body.innerText;
                        return {
                            title: document.title,
                            hasMarkImg: Boolean(markImg),
                            markImgNaturalWidth: markImg?.naturalWidth ?? 0,
                            oauthBtnText,
                            bodyText,
                            containsPortalName: bodyText.includes('Acme Portal'),
                            containsMemberJunction: bodyText.includes('MemberJunction'),
                        };
                    });

                    expect(wlMetrics.title).toBe('Acme Sidekick');
                    expect(wlMetrics.hasMarkImg).toBe(true);
                    expect(wlMetrics.markImgNaturalWidth).toBeGreaterThan(0);
                    expect(wlMetrics.oauthBtnText).toContain('Acme SSO');
                    expect(wlMetrics.containsPortalName).toBe(true);
                    expect(wlMetrics.containsMemberJunction).toBe(false);
                    expect(wlPageErrors).toEqual([]);
                    expect(wlConsoleErrors).toEqual([]);
                    await wlPage.close();
                } finally {
                    if (wlServer) wlServer.close();
                    fs.rmSync(whiteLabelOutDir, { recursive: true, force: true });
                }
            } finally {
                if (browser) await browser.close();
                if (server) server.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );
});

interface MockSentMessage {
    Type: string;
    Payload?: Record<string, string | number | boolean | undefined>;
}

interface MockTestWindow {
    __sent?: MockSentMessage[];
    __tabListeners?: Array<
        (id: number, info: { url: string }, tab: { id: number; active: boolean }) => void
    >;
    chrome?: Record<string, object>;
}

function startStaticUnpackedServer(unpackedDir: string): Promise<{ server: http.Server; port: number }> {
    const srv = http.createServer((req, rsp) => {
        const cleanUrl = (req.url ?? '/').split('?')[0];
        const rel = cleanUrl === '/' ? '/sidepanel.html' : cleanUrl;
        const fp = path.join(unpackedDir, rel);
        if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
            const ext = path.extname(fp).toLowerCase();
            rsp.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
            fs.createReadStream(fp).pipe(rsp);
        } else {
            rsp.writeHead(404);
            rsp.end();
        }
    });
    return new Promise((resolve, reject) => {
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            if (!addr || typeof addr === 'string') {
                reject(new Error('Failed to bind local HTTP server port'));
                return;
            }
            resolve({ server: srv, port: addr.port });
        });
    });
}

describe('CR-1 Side Panel Browser Tool Bridge Contract & Fail-Closed Permission Gate', () => {
    it.skipIf(!hasPlaywrightChromium)(
        'preserves InteractiveElements on GetActiveTabPageState, forwards PressEnter on FillInputOnPage, and blocks unmapped MJ_CS_SCROLL when Disabled',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1-repro-'));
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'cr1-brand',
                    BrandName: 'CR1 Agent',
                    ShortName: 'CR1',
                    Version: '1.0.0',
                    Description: 'CR1 verification profile',
                    AssistantDisplayName: 'CR1',
                    Tagline: 'CR1 Tagline',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            const { server: srv, port } = await startStaticUnpackedServer(built.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.__sent = [];
                    w.chrome = {
                        storage: {
                            local: {
                                get: (_k: string[], cb: (v: object) => void) => cb({}),
                                set: () => {},
                                remove: () => {},
                            },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [{ id: 1, active: true, url: 'https://acme.example.com/app' }],
                            sendMessage: async (_id: number, msg: MockSentMessage) => {
                                w.__sent?.push(msg);
                                if (msg.Type === 'MJ_CS_GET_PAGE_STATE') {
                                    return {
                                        Url: 'https://acme.example.com/app',
                                        Title: 'App',
                                        Hostname: 'acme.example.com',
                                        ViewportWidth: 1280,
                                        ViewportHeight: 800,
                                        InteractiveElements: [
                                            {
                                                Index: 0,
                                                Role: 'textbox',
                                                Name: 'Search',
                                                Selector: '#q',
                                                Disabled: false,
                                                BoundingBox: { XMin: 0, YMin: 0, XMax: 10, YMax: 10 },
                                            },
                                        ],
                                        VisibleTextExcerpt: 'Hello World',
                                        OpenGraph: { 'og:title': 'App' },
                                        SchemaOrgEntities: [],
                                        MetaTags: {},
                                        CapturedSignals: {},
                                        IsAuthOrMfaScreen: false,
                                        ActiveBackend: 'content-script',
                                        CapturedAtIso: new Date().toISOString(),
                                    };
                                }
                                return { Success: true };
                            },
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: { onMessage: { addListener: () => {} } },
                    };
                });
                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                const stateRes = await page.evaluate(
                    () =>
                        new Promise<Record<string, string | number | boolean | object | null>>((resolve) => {
                            document.addEventListener('mj-ext-response', (e: Event) => {
                                const d = (e as CustomEvent<{ RequestId?: string; Result?: Record<string, string | number | boolean | object | null> }>).detail;
                                if (d?.RequestId === 'r1' && d.Result) resolve(d.Result);
                            });
                            document.dispatchEvent(
                                new CustomEvent('mj-ext-command', {
                                    detail: {
                                        RequestId: 'r1',
                                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                                        Payload: { CommandType: 'MJ_CS_GET_PAGE_STATE', CommandPayload: {} },
                                    },
                                })
                            );
                        })
                );
                expect(Array.isArray(stateRes['InteractiveElements'])).toBe(true);
                expect(stateRes['VisibleTextExcerpt']).toBe('Hello World');
                await page.evaluate(
                    () =>
                        new Promise<void>((resolve) => {
                            document.addEventListener('mj-ext-response', (e: Event) => {
                                const d = (e as CustomEvent<{ RequestId?: string }>).detail;
                                if (d?.RequestId === 'r2') resolve();
                            });
                            document.dispatchEvent(
                                new CustomEvent('mj-ext-command', {
                                    detail: {
                                        RequestId: 'r2',
                                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                                        Payload: {
                                            CommandType: 'MJ_CS_FILL_INPUT',
                                            CommandPayload: { Selector: '#q', Value: 'abc', PressEnter: true },
                                        },
                                    },
                                })
                            );
                        })
                );
                const fillSent = await page.evaluate(() =>
                    (window as MockTestWindow).__sent?.find((m) => m.Type === 'MJ_CS_FILL_INPUT')
                );
                expect(fillSent?.Payload?.['PressEnter']).toBe(true);
                await page.click('#mj-btn-toggle-settings');
                await page.selectOption('#mj-select-support-permission', 'Disabled');
                const scrollRes = await page.evaluate(
                    () =>
                        new Promise<Record<string, string | number | boolean | object | null>>((resolve) => {
                            document.addEventListener('mj-ext-response', (e: Event) => {
                                const d = (e as CustomEvent<{ RequestId?: string; Result?: Record<string, string | number | boolean | object | null> }>).detail;
                                if (d?.RequestId === 'r3' && d.Result) resolve(d.Result);
                            });
                            document.dispatchEvent(
                                new CustomEvent('mj-ext-command', {
                                    detail: {
                                        RequestId: 'r3',
                                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                                        Payload: {
                                            CommandType: 'MJ_CS_SCROLL',
                                            CommandPayload: { Direction: 'down', AmountPx: 200 },
                                        },
                                    },
                                })
                            );
                        })
                );
                expect(scrollRes['Success']).toBe(false);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );
});

describe('CR-2 Active-Tab MFA Guard & Supervisor Context Synchronization', () => {
    it.skipIf(!hasPlaywrightChromium)(
        'refuses autonomous agent ClickElementOnPage with auth_screen_paused immediately after ScanActiveTab detects an Auth/MFA screen',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr2-repro-'));
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'cr2-brand',
                    BrandName: 'CR2 Agent',
                    ShortName: 'CR2',
                    Version: '1.0.0',
                    Description: 'CR2 MFA sync verification',
                    AssistantDisplayName: 'CR2',
                    Tagline: 'CR2 Tagline',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            const { server: srv, port } = await startStaticUnpackedServer(built.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                await page.addInitScript(() => {
                    (window as MockTestWindow).chrome = {
                        storage: {
                            local: {
                                get: (_k: string[], cb: (v: object) => void) => cb({}),
                                set: () => {},
                                remove: () => {},
                            },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [
                                {
                                    id: 101,
                                    active: true,
                                    url: 'https://login.microsoftonline.com/common/oauth2/authorize',
                                },
                            ],
                            sendMessage: async (_id: number, msg: { Type: string }) =>
                                msg.Type === 'MJ_CS_GET_PAGE_STATE'
                                    ? {
                                          Url: 'https://login.microsoftonline.com/common/oauth2/authorize',
                                          Title: 'Sign in',
                                          Hostname: 'login.microsoftonline.com',
                                          ViewportWidth: 1280,
                                          ViewportHeight: 800,
                                          InteractiveElements: [
                                              {
                                                  Index: 0,
                                                  Role: 'button',
                                                  Name: 'Approve MFA',
                                                  Selector: '#mfa-btn',
                                                  Disabled: false,
                                                  BoundingBox: { XMin: 0, YMin: 0, XMax: 10, YMax: 10 },
                                              },
                                          ],
                                          VisibleTextExcerpt: 'MFA',
                                          OpenGraph: {},
                                          SchemaOrgEntities: [],
                                          MetaTags: {},
                                          CapturedSignals: {},
                                          IsAuthOrMfaScreen: true,
                                          ActiveBackend: 'content-script',
                                          CapturedAtIso: new Date().toISOString(),
                                      }
                                    : { Success: true },
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: { onMessage: { addListener: () => {} } },
                    };
                });
                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('.mj-sensitive-banner', { timeout: 10000 });
                const clickRes = await page.evaluate(
                    () =>
                        new Promise<Record<string, string | number | boolean | object | null>>((resolve) => {
                            document.addEventListener('mj-ext-response', (e: Event) => {
                                const d = (e as CustomEvent<{ RequestId?: string; Result?: Record<string, string | number | boolean | object | null> }>).detail;
                                if (d?.RequestId === 'mfa-1' && d.Result) resolve(d.Result);
                            });
                            document.dispatchEvent(
                                new CustomEvent('mj-ext-command', {
                                    detail: {
                                        RequestId: 'mfa-1',
                                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                                        Payload: {
                                            CommandType: 'MJ_CS_CLICK_ELEMENT',
                                            CommandPayload: { Selector: '#mfa-btn', Index: 0 },
                                        },
                                    },
                                })
                            );
                        })
                );
                expect(clickRes['Success']).toBe(false);
                expect(clickRes['ErrorCode']).toBe('auth_screen_paused');
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );
});

describe('CR-3 MDM Server Lock Enforcement & OAuth PKCE State Verification', () => {
    it.skipIf(!hasPlaywrightChromium)(
        'blocks localhost /auth/providers & Bearer fallback probing under MDM LockedServerUrl and rejects OAuth callbacks with forged state',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr3-repro-'));
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'cr3-brand',
                    BrandName: 'CR3 Agent',
                    ShortName: 'CR3',
                    Version: '1.0.0',
                    Description: 'CR3 MDM & OAuth verification',
                    AssistantDisplayName: 'CR3',
                    Tagline: 'CR3 Tagline',
                    DefaultServerUrl: 'http://127.0.0.1:59999/graphql',
                    UseChromeIdentityRedirect: false,
                    OAuthProviders: [
                        {
                            Type: 'auth0',
                            DisplayName: 'Enterprise Auth0',
                            ClientId: 'ent-cid',
                            Domain: 'auth.acme.example.com',
                            RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                        },
                    ],
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            const { server: srv, port } = await startStaticUnpackedServer(built.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                const externalRequests: string[] = [];
                await page.route('**/*', async (route) => {
                    const u = route.request().url();
                    if (u.startsWith(`http://127.0.0.1:${port}/`)) {
                        await route.continue();
                        return;
                    }
                    externalRequests.push(u);
                    await route.fulfill({ status: 404, body: 'not found' });
                });
                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.__tabListeners = [];
                    w.chrome = {
                        storage: {
                            managed: {
                                get: (_k: string[] | null, cb: (v: object) => void) =>
                                    cb({ LockedServerUrl: 'https://locked.mdm.acme.example.com/graphql' }),
                            },
                            local: {
                                get: (_k: string[], cb: (v: object) => void) => cb({}),
                                set: () => {},
                                remove: () => {},
                            },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [],
                            sendMessage: async () => null,
                            onActivated: { addListener: () => {} },
                            onUpdated: {
                                addListener: (
                                    fn: (id: number, info: { url: string }, tab: { id: number; active: boolean }) => void
                                ) => w.__tabListeners?.push(fn),
                            },
                        },
                        windows: { create: async () => ({ id: 55 }), remove: async () => {} },
                        runtime: { getURL: (p: string) => `chrome-extension://test/${p}`, onMessage: { addListener: () => {} } },
                    };
                });
                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.click('#mj-auth-advanced-details > summary');
                await page.click('#mj-btn-discover-catalog');
                await page.waitForTimeout(200);
                expect(externalRequests.every((u) => u.startsWith('https://locked.mdm.acme.example.com/'))).toBe(true);
                await page.click('[data-oauth-provider="auth0"]');
                const forgedJwt =
                    'eyJhbGciOiJIUzI1NiJ9.' +
                    Buffer.from(JSON.stringify({ name: 'Forged User' })).toString('base64url') +
                    '.sig';
                await page.evaluate((jwt) => {
                    const listeners = (window as MockTestWindow).__tabListeners ?? [];
                    for (const fn of listeners) {
                        fn(
                            99,
                            { url: `https://portal.acme.example.com/oauth-callback?state=WRONG_STATE#id_token=${jwt}` },
                            { id: 99, active: false }
                        );
                    }
                }, forgedJwt);
                await page.waitForTimeout(200);
                expect(await page.locator('.mj-auth-pill-name').count()).toBe(0);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'connects generated service-worker handoff writes and storage.onChanged to the real panel listener and rejects superseded handoff deliveries',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-panel-ordering-'));
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'worker-order-brand',
                    BrandName: 'Worker Order Agent',
                    ShortName: 'WO',
                    Version: '1.0.0',
                    Description: 'Worker handoff ordering verification',
                    AssistantDisplayName: 'WO',
                    Tagline: 'WO Tagline',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            const workerSource = fs
                .readFileSync(path.join(built.UnpackedDir, 'service-worker.js'), 'utf8')
                .replace("import './brand-config.js';", '');
            const { server: srv, port } = await startStaticUnpackedServer(built.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                await page.addInitScript(() => {
                    const storageListeners: Array<
                        (changes: Record<string, { newValue?: object }>, areaName: string) => void
                    > = [];
                    const runtimeListeners: Array<
                        (msg: { Type?: string; Payload?: Record<string, unknown> }, sender: object, reply: (r: object) => void) => boolean | void
                    > = [];
                    let releaseFirstWrite: (() => void) | null = null;
                    const firstWriteGate = new Promise<void>((resolve) => {
                        releaseFirstWrite = resolve;
                    });
                    const observedStorageChanges: string[] = [];
                    const observedPanelHandoffs: string[] = [];
                    const observedPanelFetchedConvs: string[] = [];
                    const persistedIds: string[] = [];

                    interface WorkerPanelTestWindow extends MockTestWindow {
                        __releaseFirstWrite?: () => void;
                        __observedStorageChanges?: string[];
                        __observedPanelHandoffs?: string[];
                        __observedPanelFetchedConvs?: string[];
                        __persistedIds?: string[];
                        __dispatchWorkerSync?: (convId: string) => Promise<object>;
                    }
                    const win = window as WorkerPanelTestWindow;
                    win.__releaseFirstWrite = () => releaseFirstWrite?.();
                    win.__observedStorageChanges = observedStorageChanges;
                    win.__observedPanelHandoffs = observedPanelHandoffs;
                    win.__observedPanelFetchedConvs = observedPanelFetchedConvs;
                    win.__persistedIds = persistedIds;
                    win.__dispatchWorkerSync = (convId: string) =>
                        new Promise<object>((resolve) => {
                            for (const fn of runtimeListeners) {
                                fn(
                                    {
                                        Type: 'MJ_EXT_HOST_SYNC',
                                        Payload: { ConversationID: convId, RunPrivacyMode: 'EphemeralPayload' },
                                    },
                                    {
                                        id: 'test',
                                        url: 'https://acme.example.com/workspace',
                                        tab: { id: 1, url: 'https://acme.example.com/workspace' },
                                    },
                                    resolve
                                );
                            }
                        });

                    const origFetch = window.fetch.bind(window);
                    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
                        const urlStr = typeof input === 'string' ? input : input.toString();
                        const bodyStr = typeof init?.body === 'string' ? init.body : '';
                        if (urlStr.includes('/graphql')) {
                            if (bodyStr.includes('__typename')) {
                                return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
                            }
                            if (bodyStr.includes('RunViewsQuery')) {
                                const idMatch = bodyStr.match(/ID = '([^']+)'/);
                                if (idMatch?.[1]) {
                                    observedPanelFetchedConvs.push(idMatch[1]);
                                    return new Response(
                                        JSON.stringify({
                                            data: {
                                                RunViews: [
                                                    { Success: true, TotalRowCount: 1, Results: [{ ID: idMatch[1], Name: `Conv ${idMatch[1]}` }] },
                                                    { Success: true, TotalRowCount: 1, Results: [{ ID: 'm-1', Role: 'AI', Message: `Loaded ${idMatch[1]}` }] },
                                                ],
                                            },
                                        }),
                                        { status: 200 }
                                    );
                                }
                                return new Response(
                                    JSON.stringify({ data: { RunViews: [{ Success: true, TotalRowCount: 0, Results: [] }] } }),
                                    { status: 200 }
                                );
                            }
                        }
                        return origFetch(input, init);
                    };

                    const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' }));
                    const payload = btoa(
                        JSON.stringify({ name: 'Worker Order User', email: 'wo@example.org', exp: Math.floor(Date.now() / 1000) + 3600 })
                    );
                    const validJwt = `${header}.${payload}.sig`;

                    win.chrome = {
                        storage: {
                            local: {
                                get: (_k: string[], cb: (v: object) => void) =>
                                    cb({
                                        mj_ext_auth_session: {
                                            Provider: 'Bearer Token',
                                            IdToken: validJwt,
                                            UserName: 'Worker Order User',
                                            Email: 'wo@example.org',
                                            GraphQLUrl: 'https://api.example.com/graphql',
                                        },
                                    }),
                                set: async (items: Record<string, { ConversationID?: string }>) => {
                                    if (items['mj_ext_handoff_staging']?.ConversationID === 'conv-superseded-A') {
                                        await firstWriteGate;
                                        return;
                                    }
                                    if (!('mj_ext_handoff_session' in items)) {
                                        return;
                                    }
                                    const convId = items['mj_ext_handoff_session']?.ConversationID ?? '';
                                    persistedIds.push(convId);
                                    observedStorageChanges.push(convId);
                                    for (const cb of storageListeners) {
                                        cb({ mj_ext_handoff_session: { newValue: items['mj_ext_handoff_session'] } }, 'local');
                                    }
                                },
                                remove: () => {},
                            },
                            onChanged: {
                                addListener: (fn: (changes: Record<string, { newValue?: object }>, areaName: string) => void) => {
                                    storageListeners.push(fn);
                                },
                            },
                        },
                        tabs: {
                            query: async () => [],
                            sendMessage: async () => null,
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: {
                            id: 'test',
                            getURL: (p: string) => `chrome-extension://test/${p}`,
                            sendMessage: async (msg: { Type?: string; Payload?: { ConversationID?: string } }) => {
                                if (msg.Type === 'MJ_EXT_HANDOFF_COMMITTED' && msg.Payload?.ConversationID) {
                                    observedPanelHandoffs.push(msg.Payload.ConversationID);
                                }
                                for (const fn of runtimeListeners) {
                                    fn(msg, { id: 'test', url: 'chrome-extension://test/service-worker.js' }, () => {});
                                }
                            },
                            onMessage: {
                                addListener: (fn: (msg: { Type?: string; Payload?: Record<string, unknown> }, sender: object, reply: (r: object) => void) => boolean | void) => {
                                    runtimeListeners.push(fn);
                                },
                            },
                        },
                    };
                });

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('mj-extension-sidepanel-app', { timeout: 10000 });
                await page.waitForSelector('.mj-auth-pill-name', { timeout: 5000 });
                await page.waitForSelector('#mj-signed-in-user-bar', { state: 'attached', timeout: 5000 });

                // Evaluate the generated service-worker bundle in the same runtime so both real listeners share chrome.storage & chrome.runtime
                const history = await page.evaluate(async (swCode: string) => {
                    interface WorkerEvalWindow extends Window {
                        __releaseFirstWrite: () => void;
                        __observedStorageChanges: string[];
                        __observedPanelHandoffs: string[];
                        __observedPanelFetchedConvs: string[];
                        __persistedIds: string[];
                        __dispatchWorkerSync: (id: string) => Promise<object>;
                    }
                    const win = window as Partial<WorkerEvalWindow>;

                    // Run generated service-worker code against the shared chrome runtime/storage
                    const fn = new Function(swCode);
                    fn();

                    const pA = win.__dispatchWorkerSync!('conv-superseded-A');
                    const pB = win.__dispatchWorkerSync!('conv-skipped-B');
                    const pC = win.__dispatchWorkerSync!('conv-winner-C');
                    await new Promise((r) => setTimeout(r, 20));
                    win.__releaseFirstWrite!();
                    const [ackA, ackB, ackC] = await Promise.all([pA, pB, pC]);
                    await new Promise((r) => setTimeout(r, 100));
                    return {
                        ackA,
                        ackB,
                        ackC,
                        persistedIds: win.__persistedIds,
                        observedStorageChanges: win.__observedStorageChanges,
                        observedPanelHandoffs: win.__observedPanelHandoffs,
                        observedPanelFetchedConvs: win.__observedPanelFetchedConvs,
                    };
                }, workerSource);

                expect(history.ackA).toMatchObject({ Accepted: false, Superseded: true });
                expect(history.ackB).toMatchObject({ Accepted: false, Superseded: true });
                expect(history.ackC).toMatchObject({ Accepted: true });
                expect(history.persistedIds).toEqual(['conv-winner-C']);
                expect(history.observedPanelHandoffs).toEqual(['conv-winner-C']);
                expect(history.observedPanelFetchedConvs).toEqual(['conv-winner-C']);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'renders valid discovered OAuth providers from mixed malformed and wrong-type /auth/providers metadata with zero page or console errors',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oauth-malformed-render-'));
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'oauth-catalog-brand',
                    BrandName: 'OAuth Catalog Agent',
                    ShortName: 'OC',
                    Version: '1.0.0',
                    Description: 'OAuth catalog resilience verification',
                    AssistantDisplayName: 'OC',
                    Tagline: 'OC Tagline',
                    DefaultServerUrl: 'https://catalog.acme.example.com/graphql',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            const { server: srv, port } = await startStaticUnpackedServer(built.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage();
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });
                await page.route('https://catalog.acme.example.com/auth/providers', async (route) => {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            providers: [
                                null,
                                { name: 99, driverClass: 'okta', clientId: 'bad-1', domain: 'bad.okta.com' },
                                { name: 'BadDriver', driverClass: 123, clientId: 'bad-2', domain: 'bad.okta.com' },
                                { name: 'BadClientId', driverClass: 'okta', clientId: { id: 'x' }, domain: 'bad.okta.com' },
                                { name: 'BadScopes', driverClass: 'okta', clientId: 'bad-3', domain: 'bad.okta.com', scopes: ['openid', 42] },
                                { name: 'BadEndpoint', driverClass: 'custom-oidc', clientId: 'bad-4', clientConfiguration: { authorizationEndpoint: 777, tokenEndpoint: 'https://idp.acme.example.com/token' } },
                                {
                                    name: 'Valid Okta',
                                    displayName: 'Acme Okta',
                                    driverClass: 'okta',
                                    clientId: 'okta-live-client',
                                    domain: 'acme.okta.com',
                                    scopes: ['openid', 'profile'],
                                },
                                {
                                    name: 'Valid Entra',
                                    displayName: 'Microsoft Entra',
                                    driverClass: 'msal',
                                    clientId: 'entra-live-client',
                                },
                            ],
                        }),
                    });
                });
                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.chrome = {
                        storage: {
                            local: { get: (_k: string[], cb: (v: object) => void) => cb({}), set: () => {}, remove: () => {} },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [],
                            sendMessage: async () => null,
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: { getURL: (p: string) => `chrome-extension://test/${p}`, onMessage: { addListener: () => {} } },
                    };
                });

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('mj-extension-sidepanel-app', { timeout: 10000 });
                await page.click('#mj-auth-advanced-details > summary');
                await page.click('#mj-btn-discover-catalog');
                await page.waitForSelector('[data-discovered-provider="okta"]', { timeout: 5000 });
                const renderedProviders = await page.locator('[data-discovered-provider]').allTextContents();
                expect(renderedProviders).toHaveLength(2);
                expect(renderedProviders.join(' ')).toContain('Acme Okta');
                expect(renderedProviders.join(' ')).toContain('Microsoft Entra');
                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'Cycle 3 F-6: displays exact registered DriverClassName values (never bundler-mangled *2 names) in Under the Hood on the compiled stamped Side Panel',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs4-f6-driver-names-'));
            const builder = new ExtensionBrandBuilder();
            const res = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                TargetBrowsers: ['chrome'],
                OutputRootDir: outDir,
            });
            const { server: srv, port } = await startStaticUnpackedServer(res.PrimaryResult.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });
                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.chrome = {
                        storage: {
                            local: { get: (_k: string[], cb: (v: object) => void) => cb({}), set: () => {}, remove: () => {} },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [
                                { id: 1, active: true, url: 'https://www.linkedin.com/in/henri-dubois' },
                            ],
                            sendMessage: async () => ({
                                Url: 'https://www.linkedin.com/in/henri-dubois',
                                Title: 'Henri Dubois - Master Affineur | LinkedIn',
                                Hostname: 'www.linkedin.com',
                                ViewportWidth: 1280,
                                ViewportHeight: 800,
                                InteractiveElements: [],
                                VisibleTextExcerpt: 'Henri Dubois',
                                OpenGraph: {},
                                SchemaOrgEntities: [],
                                MetaTags: {},
                                CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
                                IsAuthOrMfaScreen: false,
                                ActiveBackend: 'content-script',
                                CapturedAtIso: new Date().toISOString(),
                            }),
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: { getURL: (p: string) => `chrome-extension://test/${p}`, onMessage: { addListener: () => {} } },
                    };
                });

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('mj-extension-sidepanel-app', { timeout: 10000 });
                await page.click('#mj-btn-toggle-settings');
                await page.click('#mj-switch-under-the-hood');
                await page.waitForSelector('[data-under-the-hood="true"]', { timeout: 5000 });

                const drawerDriverCodes = await page
                    .locator('#mj-settings-drawer .mj-mono-code')
                    .allTextContents();
                const trimmedDrawerDrivers = drawerDriverCodes.map((s) => s.trim());
                expect(trimmedDrawerDrivers).toContain(
                    'LinkedInPersonContextProvider · CompanyWebsiteOrgProvider'
                );
                expect(trimmedDrawerDrivers).toContain('SalesDealsFacetProvider');
                expect(trimmedDrawerDrivers).toContain('EventsRegistrationsFacetProvider');
                expect(trimmedDrawerDrivers).toContain('InboxCaptureProvider');
                expect(trimmedDrawerDrivers).toContain('CoachMarkPlaybookProvider');
                for (const code of trimmedDrawerDrivers) {
                    expect(code).not.toMatch(/Provider\d+\b/);
                }

                // Close Connected Apps drawer and verify exact driver class in Overview Under the Hood card
                await page.click('#mj-btn-toggle-settings');
                await page.waitForSelector('#mj-overview-tech-inspector .mj-mono-code', { timeout: 5000 });
                const overviewDriverCodes = (
                    await page.locator('#mj-overview-tech-inspector .mj-mono-code').allTextContents()
                ).map((s) => s.trim());
                expect(overviewDriverCodes).toContain('LinkedInPersonContextProvider');
                for (const code of overviewDriverCodes) {
                    expect(code).not.toMatch(/Provider\d+\b/);
                }
                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'Cycle 5 F-4 & F-8: permission select equals SupportPermissionLevel on first render and company website hero renders exactly one primary CTA',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs4-f4-f8-dom-'));
            const builder = new ExtensionBrandBuilder();
            const res = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                TargetBrowsers: ['chrome'],
                OutputRootDir: outDir,
            });
            const { server: srv, port } = await startStaticUnpackedServer(res.PrimaryResult.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });
                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.chrome = {
                        storage: {
                            local: { get: (_k: string[], cb: (v: object) => void) => cb({}), set: () => {}, remove: () => {} },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [
                                { id: 1, active: true, url: 'https://fromageriesaintclair.fr/' },
                            ],
                            sendMessage: async () => ({
                                Url: 'https://fromageriesaintclair.fr/',
                                Title: 'Fromagerie Saint-Clair',
                                Hostname: 'fromageriesaintclair.fr',
                                ViewportWidth: 1280,
                                ViewportHeight: 800,
                                InteractiveElements: [],
                                VisibleTextExcerpt: 'Fromagerie Saint-Clair artisan dairy',
                                OpenGraph: { 'og:site_name': 'Fromagerie Saint-Clair' },
                                SchemaOrgEntities: [],
                                MetaTags: {},
                                CapturedSignals: {},
                                IsAuthOrMfaScreen: false,
                                ActiveBackend: 'content-script',
                                CapturedAtIso: new Date().toISOString(),
                            }),
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: { getURL: (p: string) => `chrome-extension://test/${p}`, onMessage: { addListener: () => {} } },
                    };
                });

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('.mj-hero-card', { timeout: 10000 });

                // F-4: Hero card on a company website MUST have exactly ONE primary CTA (Log Note)
                const heroPrimaryCount = await page.locator('.mj-hero-card .mj-ext-btn-primary').count();
                expect(heroPrimaryCount).toBe(1);
                const heroPrimaryText = (
                    await page.locator('.mj-hero-card .mj-ext-btn-primary').first().textContent()
                )?.trim();
                expect(heroPrimaryText).toBe('Log Note');

                // F-8: Open Connected Apps drawer and verify #mj-select-support-permission matches default SupportPermissionLevel ('ActSupervised'), NOT 'Disabled'
                await page.click('#mj-btn-toggle-settings');
                await page.waitForSelector('#mj-select-support-permission', { timeout: 5000 });
                const permSelectValue = await page.locator('#mj-select-support-permission').inputValue();
                expect(permSelectValue).toBe('ActSupervised');

                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'Cycle 6 F-2: clicking #mj-btn-quick-full-record on a matched LinkedIn person opens routable /resource/record/:entity/:id URL',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs4-f2-full-record-'));
            const builder = new ExtensionBrandBuilder();
            const res = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                TargetBrowsers: ['chrome'],
                OutputRootDir: outDir,
            });
            const { server: srv, port } = await startStaticUnpackedServer(res.PrimaryResult.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });

                const personRecordId = '33333333-3333-4333-8333-333333333333';
                await page.route(/\/auth\/login-screen(?:\?|$)/, async (route) => {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({}),
                    });
                });
                await page.route(/\/graphql$/, async (route) => {
                    const postData = route.request().postData() ?? '';
                    const parsed = JSON.parse(postData || '{}') as {
                        query?: string;
                        variables?: { input?: Array<{ EntityName?: string }> };
                    };
                    const gql = parsed.query ?? '';
                    if (gql.includes('__typename')) {
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: JSON.stringify({ data: { __typename: 'Query' } }),
                        });
                        return;
                    }
                    if (/\bRunViews\s*\(/.test(gql)) {
                        const inputs = parsed.variables?.input ?? [];
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: JSON.stringify({
                                data: {
                                    RunViews: inputs.map((inp) => {
                                        if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                            return {
                                                Success: true,
                                                TotalRowCount: 1,
                                                Results: [
                                                    {
                                                        Data: JSON.stringify({
                                                            ID: 'cm-henri-1',
                                                            PersonID: personRecordId,
                                                            Person: 'Henri Dubois',
                                                            ContactType: 'LinkedIn',
                                                            Value: 'https://www.linkedin.com/in/henri-dubois',
                                                        }),
                                                    },
                                                ],
                                            };
                                        }
                                        if (inp.EntityName === 'MJ_BizApps_Common: People') {
                                            return {
                                                Success: true,
                                                TotalRowCount: 1,
                                                Results: [
                                                    {
                                                        Data: JSON.stringify({
                                                            ID: personRecordId,
                                                            DisplayName: 'Henri Dubois',
                                                        }),
                                                    },
                                                ],
                                            };
                                        }
                                        return { Success: true, TotalRowCount: 0, Results: [] };
                                    }),
                                },
                            }),
                        });
                        return;
                    }
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ data: {} }),
                    });
                });

                await page.addInitScript(
                    ({ srvPort }: { srvPort: number }) => {
                        const w = window as MockTestWindow & { __openedUrls?: string[] };
                        w.__openedUrls = [];
                        w.chrome = {
                            storage: {
                                local: {
                                    get: (_k: string[], cb: (v: Record<string, unknown>) => void) =>
                                        cb({
                                            mj_ext_auth_session: {
                                                Provider: 'Portal Handoff',
                                                IdToken:
                                                    'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20iLCJleHAiOjQxMDI0NDQ4MDB9.sig',
                                                UserName: 'Alice',
                                                Email: 'alice@example.com',
                                                GraphQLUrl: `http://127.0.0.1:${srvPort}/graphql`,
                                                ExplorerOrigin: 'https://explorer.example.com',
                                            },
                                        }),
                                    set: () => {},
                                    remove: () => {},
                                },
                                onChanged: { addListener: () => {} },
                            },
                            tabs: {
                                query: async () => [
                                    { id: 1, active: true, url: 'https://www.linkedin.com/in/henri-dubois' },
                                ],
                                sendMessage: async () => ({
                                    Url: 'https://www.linkedin.com/in/henri-dubois',
                                    Title: 'Henri Dubois - Master Affineur | LinkedIn',
                                    Hostname: 'www.linkedin.com',
                                    ViewportWidth: 1280,
                                    ViewportHeight: 800,
                                    InteractiveElements: [],
                                    VisibleTextExcerpt: 'Henri Dubois',
                                    OpenGraph: { 'og:title': 'Henri Dubois - Master Affineur | LinkedIn' },
                                    SchemaOrgEntities: [],
                                    MetaTags: {},
                                    CapturedSignals: { PrimaryHeading: 'Henri Dubois' },
                                    IsAuthOrMfaScreen: false,
                                    ActiveBackend: 'content-script',
                                    CapturedAtIso: new Date().toISOString(),
                                }),
                                create: async (opts: { url?: string }) => {
                                    if (opts.url) {
                                        w.__openedUrls!.push(opts.url);
                                    }
                                    return { id: 2, url: opts.url };
                                },
                                onActivated: { addListener: () => {} },
                                onUpdated: { addListener: () => {} },
                            },
                            runtime: {
                                getURL: (p: string) => `chrome-extension://test/${p}`,
                                onMessage: { addListener: () => {} },
                            },
                        };
                    },
                    { srvPort: port }
                );

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('#mj-btn-quick-full-record', { timeout: 10000 });
                await page.waitForFunction(
                    () => document.body.innerText.includes('Matched on LinkedIn'),
                    null,
                    { timeout: 10000 }
                );

                await page.click('#mj-btn-quick-full-record');
                await page.waitForFunction(
                    () =>
                        ((window as unknown as { __openedUrls?: string[] }).__openedUrls?.length ?? 0) > 0,
                    null,
                    { timeout: 5000 }
                );

                const openedUrls = await page.evaluate(
                    () => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []
                );
                const expectedOrigin = (
                    res.PrimaryResult.BrandProfile.DefaultPortalUrl || 'http://localhost:4201'
                ).replace(/\/+$/, '');
                expect(openedUrls).toEqual([
                    `${expectedOrigin}/resource/record/${encodeURIComponent('MJ_BizApps_Common: People')}/${encodeURIComponent(personRecordId)}`,
                ]);
                expect(pageErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'Cycle 2 F-2 & F-3: hides Share With Team on Overview hero, marks Share With Team unavailable/disabled on Inbox tab, and labels Log Note composer and empty state as private panel notes',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs4-c2-f2-f3-'));
            const builder = new ExtensionBrandBuilder();
            const res = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                TargetBrowsers: ['chrome'],
                OutputRootDir: outDir,
            });
            const { server: srv, port } = await startStaticUnpackedServer(res.PrimaryResult.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
                const pageErrors: string[] = [];
                const consoleErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));
                page.on('console', (msg) => {
                    if (msg.type() === 'error') {
                        consoleErrors.push(msg.text());
                    }
                });

                await page.addInitScript(() => {
                    const w = window as MockTestWindow;
                    w.chrome = {
                        storage: {
                            local: {
                                get: (_k: string[], cb: (v: object) => void) => cb({}),
                                set: () => {},
                                remove: () => {},
                            },
                            onChanged: { addListener: () => {} },
                        },
                        tabs: {
                            query: async () => [
                                { id: 1, active: true, url: 'https://www.acme.co.za/about' },
                            ],
                            sendMessage: async () => ({
                                Url: 'https://www.acme.co.za/about',
                                Title: 'Acme South Africa',
                                Hostname: 'www.acme.co.za',
                                ViewportWidth: 1280,
                                ViewportHeight: 800,
                                InteractiveElements: [],
                                VisibleTextExcerpt: 'Acme South Africa',
                                OpenGraph: { 'og:site_name': 'Acme South Africa' },
                                SchemaOrgEntities: [],
                                MetaTags: {},
                                CapturedSignals: {},
                                IsAuthOrMfaScreen: false,
                                ActiveBackend: 'content-script',
                                CapturedAtIso: new Date().toISOString(),
                            }),
                            onActivated: { addListener: () => {} },
                            onUpdated: { addListener: () => {} },
                        },
                        runtime: {
                            getURL: (p: string) => `chrome-extension://test/${p}`,
                            onMessage: { addListener: () => {} },
                        },
                    };
                });

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'networkidle' });
                await page.waitForSelector('.mj-hero-card', { timeout: 10000 });

                // F-2: Overview hero card MUST NOT render a dead-end "Share With Team" button
                const heroText = await page.locator('.mj-hero-card').innerText();
                expect(heroText).not.toContain('Share With Team');
                expect(await page.locator('[data-provider-action="inbox-share-team"]').count()).toBe(0);

                // F-3: Log Note composer & Recent Notes disclosure clearly indicate private panel-only notes
                await page.click('#mj-btn-log-note');
                await page.waitForSelector('#mj-input-inline-note', { timeout: 5000 });
                const placeholder = await page.locator('#mj-input-inline-note').getAttribute('placeholder');
                expect(placeholder?.toLowerCase()).toContain('private note');

                await page.locator('details[data-disclosure="notes"] summary').click();
                const notesDisclosureText = await page.locator('details[data-disclosure="notes"]').innerText();
                expect(notesDisclosureText.toLowerCase()).toContain('private to you');
                expect(notesDisclosureText.toLowerCase()).toContain('only visible in this panel');

                // F-2: Inbox tab marks Share With Team segmented button disabled & Unavailable before click
                await page.click('button[data-tab="inbox"]');
                await page.waitForSelector('[data-capture-mode="shared"]', { timeout: 5000 });
                const sharedBtn = page.locator('[data-capture-mode="shared"]');
                expect(await sharedBtn.isDisabled()).toBe(true);
                expect(await sharedBtn.getAttribute('aria-disabled')).toBe('true');
                expect(await sharedBtn.innerText()).toContain('Unavailable');

                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );

    it.skipIf(!hasPlaywrightChromium)(
        'Cycle 4 F-2: hides Create button and shows neutral Could not confirm status in compiled Side Panel DOM when Stage 1 lookup is truncated',
        async () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs4-c4-f2-trunc-'));
            const builder = new ExtensionBrandBuilder();
            const res = builder.BuildFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
                TargetBrowsers: ['chrome'],
                OutputRootDir: outDir,
            });
            const { server: srv, port } = await startStaticUnpackedServer(res.PrimaryResult.UnpackedDir);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 420, height: 840 } });
                const pageErrors: string[] = [];
                page.on('pageerror', (err) => pageErrors.push(err.message));

                await page.route(/\/auth\/login-screen(?:\?|$)/, async (route) => {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({}),
                    });
                });
                const truncatedRows = Array.from({ length: 25 }, (_, i) => ({
                    Data: JSON.stringify({
                        ID: `cm-trunc-pw-${i}`,
                        PersonID: `person-mirror-${i}`,
                        Person: `Mirror Contact ${i}`,
                        ContactType: 'LinkedIn',
                        Value: `https://mirror-${i}.example.com/in/john`,
                    }),
                }));
                await page.route(/\/graphql$/, async (route) => {
                    const postData = route.request().postData() ?? '';
                    const parsed = JSON.parse(postData || '{}') as {
                        query?: string;
                        variables?: { input?: Array<{ EntityName?: string }> };
                    };
                    const gql = parsed.query ?? '';
                    if (gql.includes('__typename')) {
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: JSON.stringify({ data: { __typename: 'Query' } }),
                        });
                        return;
                    }
                    if (/\bRunViews\s*\(/.test(gql)) {
                        const inputs = parsed.variables?.input ?? [];
                        await route.fulfill({
                            status: 200,
                            contentType: 'application/json',
                            body: JSON.stringify({
                                data: {
                                    RunViews: inputs.map((inp) => {
                                        if (inp.EntityName === 'MJ_BizApps_Common: Contact Methods') {
                                            return {
                                                Success: true,
                                                TotalRowCount: 40,
                                                Results: truncatedRows,
                                            };
                                        }
                                        return { Success: true, TotalRowCount: 0, Results: [] };
                                    }),
                                },
                            }),
                        });
                        return;
                    }
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({ data: {} }),
                    });
                });

                await page.addInitScript(
                    ({ srvPort }: { srvPort: number }) => {
                        const w = window as MockTestWindow;
                        w.chrome = {
                            storage: {
                                local: {
                                    get: (_k: string[], cb: (v: Record<string, unknown>) => void) =>
                                        cb({
                                            mj_ext_auth_session: {
                                                Provider: 'Portal Handoff',
                                                IdToken:
                                                    'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1MSIsImVtYWlsIjoiYWxpY2VAZXhhbXBsZS5jb20iLCJleHAiOjQxMDI0NDQ4MDB9.sig',
                                                UserName: 'Alice',
                                                Email: 'alice@example.com',
                                                GraphQLUrl: `http://127.0.0.1:${srvPort}/graphql`,
                                                ExplorerOrigin: 'https://explorer.example.com',
                                            },
                                        }),
                                    set: () => {},
                                    remove: () => {},
                                },
                                onChanged: { addListener: () => {} },
                            },
                            tabs: {
                                query: async () => [
                                    { id: 1, active: true, url: 'https://www.linkedin.com/in/john' },
                                ],
                                sendMessage: async () => ({
                                    Url: 'https://www.linkedin.com/in/john',
                                    Title: 'John Doe - Staff Engineer | LinkedIn',
                                    Hostname: 'www.linkedin.com',
                                    ViewportWidth: 1280,
                                    ViewportHeight: 800,
                                    InteractiveElements: [],
                                    VisibleTextExcerpt: 'John Doe Staff Engineer',
                                    OpenGraph: { 'og:title': 'John Doe - Staff Engineer | LinkedIn' },
                                    SchemaOrgEntities: [],
                                    MetaTags: {},
                                    CapturedSignals: { PrimaryHeading: 'John Doe' },
                                    IsAuthOrMfaScreen: false,
                                    ActiveBackend: 'content-script',
                                    CapturedAtIso: new Date().toISOString(),
                                }),
                                onActivated: { addListener: () => {} },
                                onUpdated: { addListener: () => {} },
                            },
                            runtime: {
                                getURL: (p: string) => `chrome-extension://test/${p}`,
                                onMessage: { addListener: () => {} },
                            },
                        };
                    },
                    { srvPort: port }
                );

                await page.goto(`http://127.0.0.1:${port}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
                await page.waitForSelector('.mj-hero-card', { timeout: 10000 });
                await page.waitForFunction(
                    () => document.body.innerText.includes('Could not confirm'),
                    null,
                    { timeout: 10000 }
                );

                const heroText = await page.locator('.mj-hero-card').innerText();
                expect(heroText).toContain('Could not confirm');
                expect(heroText).not.toContain('Not in ');
                expect(await page.locator('#mj-btn-create-in-platform').count()).toBe(0);
                expect(pageErrors).toEqual([]);
            } finally {
                await browser.close();
                srv.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );
});
