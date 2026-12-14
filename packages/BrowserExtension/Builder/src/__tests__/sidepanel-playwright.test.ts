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
                    const brokenImgs = Array.from(document.querySelectorAll('img')).filter(
                        (img) => !img.complete || img.naturalWidth === 0
                    ).length;
                    return {
                        title: document.title,
                        rootHtmlLength: root?.innerHTML.length ?? 0,
                        bodyTextLength: document.body.innerText.trim().length,
                        brokenImgs,
                    };
                });

                expect(metrics.title).toBe('MemberJunction Agent');
                expect(metrics.rootHtmlLength).toBeGreaterThan(1000);
                expect(metrics.bodyTextLength).toBeGreaterThan(100);
                expect(metrics.brokenImgs).toBe(0);
                expect(pageErrors).toEqual([]);
                expect(consoleErrors).toEqual([]);
            } finally {
                if (browser) await browser.close();
                if (server) server.close();
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        }
    );
});
