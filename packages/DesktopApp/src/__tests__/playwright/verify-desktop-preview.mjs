import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const artifactsDir = resolve(here, '__artifacts__');
const require = createRequire(import.meta.url);

const MIME_BY_EXT = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
};

function startStaticServer() {
    const previewHtmlPath = resolve(pkgRoot, 'src', 'renderer', 'desktop-preview.html');
    const previewJsPath = resolve(pkgRoot, 'src', 'renderer', 'desktop-preview.js');
    const tokensCssPath = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'tokens.css');
    const primitivesCssPath = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'primitives.css');

    const routes = new Map([
        ['/', previewHtmlPath],
        ['/desktop-preview.js', previewJsPath],
        ['/packages/DesktopApp/src/renderer/desktop-preview.html', previewHtmlPath],
        ['/packages/DesktopApp/src/renderer/desktop-preview.js', previewJsPath],
        ['/packages/UI/primitives-core/styles/tokens.css', tokensCssPath],
        ['/packages/UI/primitives-core/styles/primitives.css', primitivesCssPath],
    ]);

    return new Promise((resolveServer, rejectServer) => {
        const server = createServer((req, res) => {
            const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
            const filePath = routes.get(urlPath);
            if (!filePath || !existsSync(filePath)) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end(`Not found: ${urlPath}`);
                return;
            }
            const ext = extname(filePath).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream' });
            res.end(readFileSync(filePath));
        });
        server.on('error', rejectServer);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolveServer({
                server,
                baseUrl: `http://127.0.0.1:${addr.port}`,
            });
        });
    });
}

async function runVerification() {
    mkdirSync(artifactsDir, { recursive: true });
    const { chromium } = require('@playwright/test');
    const { server, baseUrl } = await startStaticServer();
    const browser = await chromium.launch({ headless: true });

    const pageErrors = [];
    const consoleErrors = [];
    const failedResponses = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
        const page = await context.newPage();

        page.on('pageerror', (err) => pageErrors.push(String(err)));
        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                consoleErrors.push(msg.text());
            }
        });
        page.on('response', (res) => {
            if (res.status() >= 400) {
                failedResponses.push(`${res.status()} ${res.url()}`);
            }
        });

        await page.goto(`${baseUrl}/packages/DesktopApp/src/renderer/desktop-preview.html`, {
            waitUntil: 'networkidle',
        });

        // 1. Verify titlebar drag / no-drag CSS and tokens.css hydration
        const titlebarCheck = await page.evaluate(() => {
            const titlebar = document.querySelector('[data-testid="custom-titlebar"]');
            const updatePill = document.querySelector('[data-testid="update-ready-pill"]');
            const rootStyles = getComputedStyle(document.documentElement);
            const titlebarDrag = titlebar ? getComputedStyle(titlebar).getPropertyValue('-webkit-app-region').trim() : '';
            const pillNoDrag = updatePill ? getComputedStyle(updatePill).getPropertyValue('-webkit-app-region').trim() : '';
            const bgCanvas = rootStyles.getPropertyValue('--mj-bg-canvas').trim();
            const brokenImages = Array.from(document.querySelectorAll('img')).filter((img) => img.naturalWidth === 0).length;
            return {
                titlebarDrag,
                pillNoDrag,
                bgCanvas,
                brokenImages,
                pillText: updatePill?.textContent?.trim() || '',
            };
        });

        if (titlebarCheck.titlebarDrag !== 'drag') {
            throw new Error(`Expected custom titlebar -webkit-app-region: drag, got "${titlebarCheck.titlebarDrag}"`);
        }
        if (titlebarCheck.pillNoDrag !== 'no-drag') {
            throw new Error(`Expected update pill -webkit-app-region: no-drag, got "${titlebarCheck.pillNoDrag}"`);
        }
        if (!titlebarCheck.bgCanvas) {
            throw new Error('Expected tokens.css --mj-bg-canvas token to be loaded.');
        }
        if (titlebarCheck.brokenImages !== 0) {
            throw new Error(`Expected 0 broken <img> elements, found ${titlebarCheck.brokenImages}`);
        }

        const lightPath = resolve(artifactsDir, 'desktop-preview-light.png');
        await page.screenshot({ path: lightPath, fullPage: true, animations: 'disabled' });

        // 2. Toggle Dark Mode via tokens.css [data-theme="dark"]
        await page.click('[data-testid="theme-toggle-pill"]');
        const themeAfterToggle = await page.getAttribute('html', 'data-theme');
        if (themeAfterToggle !== 'dark') {
            throw new Error(`Expected data-theme="dark", got "${themeAfterToggle}"`);
        }
        await page.evaluate(() => Promise.all(document.getAnimations().map((anim) => anim.finished)));
        const darkPath = resolve(artifactsDir, 'desktop-preview-dark.png');
        await page.screenshot({ path: darkPath, fullPage: true, animations: 'disabled' });

        // Switch back to light mode and test Dashboards + Tear-off + Update Restart pill
        await page.click('[data-testid="theme-toggle-pill"]');
        await page.evaluate(() => Promise.all(document.getAnimations().map((anim) => anim.finished)));
        await page.click('[data-testid="nav-dashboards"]');
        await page.click('[data-testid="btn-tearoff-dashboard"]');
        await page.click('[data-testid="update-ready-pill"]');

        const statusText = await page.textContent('[data-testid="shell-status-text"]');
        if (!statusText?.includes('quitAndInstall')) {
            throw new Error(`Expected quitAndInstall banner after clicking update pill, got "${statusText}"`);
        }
        const dashUpdatePath = resolve(artifactsDir, 'desktop-preview-dashboards-update.png');
        await page.screenshot({ path: dashUpdatePath, fullPage: true, animations: 'disabled' });

        // 3. Click Pinned Desktop Widget -> RecordOpenRequested routes to Explorer
        await page.click('[data-testid="pinned-widget-open-record-btn"]');
        const explorerEntity = await page.textContent('[data-testid="explorer-entity-badge"]');
        const explorerRecordTitle = await page.textContent('[data-testid="explorer-record-title"]');
        if (explorerEntity?.trim() !== 'MJ: Opportunities' || !explorerRecordTitle?.includes('Northwind')) {
            throw new Error(`Unexpected Explorer state after RecordOpenRequested: ${explorerEntity} / ${explorerRecordTitle}`);
        }
        const explorerPath = resolve(artifactsDir, 'desktop-preview-explorer-record.png');
        await page.screenshot({ path: explorerPath, fullPage: true, animations: 'disabled' });

        if (pageErrors.length > 0 || consoleErrors.length > 0 || failedResponses.length > 0) {
            throw new Error(
                `Runtime errors detected: pageErrors=${JSON.stringify(pageErrors)}, consoleErrors=${JSON.stringify(consoleErrors)}, failedResponses=${JSON.stringify(failedResponses)}`
            );
        }

        const report = {
            tool: '@playwright/test (Chromium headless)',
            route: 'packages/DesktopApp/src/renderer/desktop-preview.html',
            customElementsVerified: true,
            pageErrors: pageErrors.length,
            consoleErrors: consoleErrors.length,
            failedResponses: failedResponses.length,
            titlebarCheck,
            screenshots: [
                'packages/DesktopApp/src/__tests__/playwright/__artifacts__/desktop-preview-light.png',
                'packages/DesktopApp/src/__tests__/playwright/__artifacts__/desktop-preview-dark.png',
                'packages/DesktopApp/src/__tests__/playwright/__artifacts__/desktop-preview-dashboards-update.png',
                'packages/DesktopApp/src/__tests__/playwright/__artifacts__/desktop-preview-explorer-record.png',
            ],
        };
        writeFileSync(resolve(artifactsDir, 'browser-smoke-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify(report, null, 2));
    } finally {
        await browser.close();
        await new Promise((res) => server.close(res));
    }
}

runVerification().catch((err) => {
    console.error(err);
    process.exit(1);
});
