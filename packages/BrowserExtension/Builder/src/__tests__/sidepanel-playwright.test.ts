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
