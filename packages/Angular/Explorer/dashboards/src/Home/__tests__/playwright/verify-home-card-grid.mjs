import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..', '..', '..');
const artifactsDir = resolve(here, '__artifacts__');
const require = createRequire(import.meta.url);

function resolveEsbuildModule() {
    const pnpmDir = resolve(repoRoot, 'node_modules', '.pnpm');
    const candidates = [
        resolve(pnpmDir, 'esbuild@0.28.2', 'node_modules', 'esbuild', 'lib', 'main.js'),
        resolve(pnpmDir, 'esbuild@0.27.3', 'node_modules', 'esbuild', 'lib', 'main.js'),
        resolve(pnpmDir, 'esbuild@0.26.0', 'node_modules', 'esbuild', 'lib', 'main.js'),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return require(candidate);
        }
    }
    return require('esbuild');
}

function resolveSassModule() {
    const pkgSass = resolve(pkgRoot, 'node_modules', 'sass', 'sass.node.js');
    if (existsSync(pkgSass)) {
        return require(pkgSass);
    }
    return require('sass');
}

function compileHarnessCss() {
    const sass = resolveSassModule();
    const tokensScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'shared', 'dist', 'lib', '_tokens.scss');
    const buttonScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'ui-components', 'dist', 'lib', 'button', 'button.scss');
    const cardGridScss = resolve(repoRoot, 'packages', 'Angular', 'Generic', 'ui-components', 'dist', 'lib', 'card-grid', 'card-grid.scss');
    const uiTokensCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'tokens.css');
    const uiPrimitivesCss = resolve(repoRoot, 'packages', 'UI', 'primitives-core', 'styles', 'primitives.css');

    const compiledScss = sass.compileString(
        `
@use "${tokensScss}";
@use "${buttonScss}";
@use "${cardGridScss}";
html, body {
  margin: 0;
  padding: 0;
  background: var(--mj-bg-page, var(--mj-bg-canvas));
  color: var(--mj-text-primary);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.pw-home-shell {
  min-height: 100vh;
}
`,
        {
            loadPaths: [resolve(pkgRoot, 'node_modules'), resolve(repoRoot, 'node_modules')],
        },
    ).css;

    const primitiveTokens = existsSync(uiTokensCss) ? readFileSync(uiTokensCss, 'utf8') : '';
    const primitiveStyles = existsSync(uiPrimitivesCss) ? readFileSync(uiPrimitivesCss, 'utf8') : '';
    return `${primitiveTokens}\n${primitiveStyles}\n${compiledScss}`;
}

async function bundleHarnessJs() {
    const esbuild = resolveEsbuildModule();
    const outfile = resolve(here, 'dist', 'harness.bundle.js');
    mkdirSync(dirname(outfile), { recursive: true });

    const distRedirectPlugin = {
        name: 'ng-dashboards-dist-redirect',
        setup(build) {
            build.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/(core-dashboards\.module|public-api)$/ }, (args) => {
                const target = args.path.replace('../../../', '');
                return { path: resolve(pkgRoot, 'dist', `${target}.js`) };
            });
        },
    };

    await esbuild.build({
        entryPoints: [resolve(here, 'harness-app.ts')],
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'browser',
        target: ['es2022'],
        sourcemap: false,
        absWorkingDir: pkgRoot,
        nodePaths: [resolve(pkgRoot, 'node_modules'), resolve(repoRoot, 'node_modules')],
        define: {
            'process.env.NODE_ENV': '"production"',
        },
        plugins: [distRedirectPlugin],
    });
    return outfile;
}

function getContentType(filePath) {
    const ext = extname(filePath).toLowerCase();
    if (ext === '.css') return 'text/css; charset=utf-8';
    if (ext === '.woff2') return 'font/woff2';
    if (ext === '.woff') return 'font/woff';
    if (ext === '.ttf') return 'font/ttf';
    if (ext === '.js') return 'application/javascript; charset=utf-8';
    if (ext === '.html') return 'text/html; charset=utf-8';
    return 'application/octet-stream';
}

async function startHarnessServer(bundlePath, harnessCss) {
    const fontawesomeDir = resolve(repoRoot, 'packages', 'Angular', 'Explorer', 'explorer-app', 'dist', 'styles', 'fontawesome');
    const bundleJs = readFileSync(bundlePath, 'utf8');
    const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MJ Core Home — S2 Layered Card Grid Browser Smoke</title>
    <link rel="icon" href="data:," />
    <link rel="stylesheet" href="/fontawesome/css/all.min.css" />
    <link rel="stylesheet" href="/mj-tokens.css" />
  </head>
  <body>
    <mj-home-playwright-harness></mj-home-playwright-harness>
    <script type="module" src="/harness.bundle.js"></script>
  </body>
</html>`;

    const server = createServer((req, res) => {
        const reqPath = (req.url ?? '/').split('?')[0];
        if (reqPath === '/' || reqPath === '/index.html') {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(indexHtml);
            return;
        }
        if (reqPath === '/mj-tokens.css') {
            res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
            res.end(harnessCss);
            return;
        }
        if (reqPath === '/harness.bundle.js') {
            res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
            res.end(bundleJs);
            return;
        }
        if (reqPath.startsWith('/fontawesome/')) {
            const rel = reqPath.slice('/fontawesome/'.length);
            const target = resolve(fontawesomeDir, rel);
            if (target.startsWith(fontawesomeDir) && existsSync(target) && statSync(target).isFile()) {
                res.writeHead(200, { 'content-type': getContentType(target) });
                res.end(readFileSync(target));
                return;
            }
        }
        if (reqPath === '/favicon.ico') {
            res.writeHead(204, { 'content-length': '0' });
            res.end();
            return;
        }
        res.writeHead(404);
        res.end('Not found');
    });

    await new Promise((resolveListen) => {
        server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const addr = server.address();
    return {
        server,
        url: `http://127.0.0.1:${addr.port}`,
    };
}

function sha256File(filePath) {
    const bytes = readFileSync(filePath);
    return {
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
    };
}

async function run() {
    const startMs = Date.now();
    mkdirSync(artifactsDir, { recursive: true });

    const harnessCss = compileHarnessCss();
    const bundlePath = await bundleHarnessJs();
    const { server, url } = await startHarnessServer(bundlePath, harnessCss);

    const pw = require(resolve(repoRoot, 'node_modules', '@playwright', 'test'));
    const axeMod = require(resolve(repoRoot, 'node_modules', '@axe-core', 'playwright'));
    const AxeBuilder = axeMod.default ?? axeMod.AxeBuilder ?? axeMod;

    const browser = await pw.chromium.launch({ headless: true });
    const pageErrors = [];
    const consoleErrors = [];
    const httpErrors = [];
    const accessibilityViolations = [];
    const screenshots = [];

    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();

        page.on('pageerror', (err) => pageErrors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                consoleErrors.push(msg.text());
            }
        });
        page.on('response', (res) => {
            if (res.status() >= 400) {
                httpErrors.push(`HTTP ${res.status()} ${res.url()}`);
            }
        });
        page.on('requestfailed', (req) => {
            httpErrors.push(`Request failed: ${req.url()} (${req.failure()?.errorText ?? 'failed'})`);
        });

        await page.goto(url, { waitUntil: 'networkidle' });
        await page.waitForSelector('body[data-harness-ready="true"]', { timeout: 20000 });
        try {
            await page.waitForSelector('.card-grid-container .card-grid-item', { timeout: 15000 });
        } catch (waitErr) {
            const diag = await page.evaluate(() => ({
                viewerHtml: document.querySelector('mj-dashboard-viewer')?.innerHTML?.slice(0, 2000) ?? 'NO_VIEWER',
                pageBodyHtml: document.querySelector('mj-page-body')?.innerHTML?.slice(0, 1000) ?? 'NO_PAGE_BODY',
                ready: document.body.getAttribute('data-harness-ready'),
                err: document.body.getAttribute('data-harness-error'),
            }));
            console.error('DEBUG HARNESS STATE:', JSON.stringify({ diag, pageErrors, consoleErrors, httpErrors }, null, 2));
            throw waitErr;
        }
        await page.waitForSelector('mj-home-quick-access-widget .qa-app-card', { timeout: 20000 });
        await page.waitForSelector('mj-home-pinned-shortcuts-widget .ps-card', { timeout: 20000 });
        await page.waitForSelector('mj-home-notifications-summary-widget .ns-row', { timeout: 20000 });

        const defaultDiagnostics = await page.evaluate(() => {
            const items = Array.from(document.querySelectorAll('.card-grid-item'));
            const containerText = document.querySelector('.card-grid-container')?.textContent ?? '';
            const rawMarkdownLeaks = /(?:^|\s)#{1,6}\s|\*\*[^*]+\*\*|```/.test(containerText);
            const imgs = Array.from(document.querySelectorAll('img'));
            const brokenImagesCount = imgs.filter((img) => !img.complete || img.naturalWidth === 0).length;
            const iconEl = document.querySelector('.qa-app-icon i');
            const iconFont = iconEl ? getComputedStyle(iconEl).fontFamily : '';
            const bgSurface = getComputedStyle(document.documentElement).getPropertyValue('--mj-bg-surface').trim();
            const hasRolePill = Boolean(document.querySelector('.home-card-grid-pill--role'));
            const statTiles = document.querySelectorAll('mj-surface.home-kpi-strip mj-stat-tile').length;
            const primitiveCards = document.querySelectorAll('mj-card').length;
            const primitiveBadges = document.querySelectorAll('mj-badge').length;
            const primitiveRows = document.querySelectorAll('mj-row').length;
            const primitiveIcons = document.querySelectorAll('mj-icon').length;
            return {
                cardCount: items.length,
                statTiles,
                primitiveCards,
                primitiveBadges,
                primitiveRows,
                primitiveIcons,
                winningScope: hasRolePill ? 'role' : 'global',
                hasRolePill,
                hasRestrictedApp: containerText.includes('Restricted Admin'),
                hasCrmApp: containerText.includes('Customer Growth'),
                rawMarkdownLeaks,
                brokenImagesCount,
                iconFontLoaded: iconFont.toLowerCase().includes('font awesome'),
                mjTokenResolved: bgSurface.length > 0,
            };
        });

        if (defaultDiagnostics.cardCount !== 3) {
            throw new Error(`Expected 3 default card-grid items, found ${defaultDiagnostics.cardCount}`);
        }
        if (defaultDiagnostics.statTiles !== 4) {
            throw new Error(`Expected 4 <mj-stat-tile> KPI tiles inside <mj-surface>, found ${defaultDiagnostics.statTiles}`);
        }
        if (defaultDiagnostics.primitiveCards < 1 || defaultDiagnostics.primitiveBadges < 1 || defaultDiagnostics.primitiveRows < 1 || defaultDiagnostics.primitiveIcons < 1) {
            throw new Error(`Expected live UI primitives in Home Card Grid, got ${JSON.stringify(defaultDiagnostics)}`);
        }
        if (defaultDiagnostics.hasRestrictedApp || !defaultDiagnostics.hasCrmApp) {
            throw new Error(`Unexpected app access filtering state: ${JSON.stringify(defaultDiagnostics)}`);
        }
        if (defaultDiagnostics.rawMarkdownLeaks) {
            throw new Error('Detected raw Markdown syntax leak in Core Home Card Grid DOM text.');
        }
        if (defaultDiagnostics.brokenImagesCount > 0) {
            throw new Error(`Detected ${defaultDiagnostics.brokenImagesCount} broken <img> elements.`);
        }
        if (!defaultDiagnostics.iconFontLoaded) {
            throw new Error('FontAwesome icon font stylesheet failed to load.');
        }

        const defaultAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of defaultAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`default: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const defaultShotPath = resolve(artifactsDir, 'home-card-grid-default.png');
        await page.screenshot({ path: defaultShotPath, fullPage: true });
        screenshots.push({
            viewport: 'desktop-default',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-card-grid-default.png',
            ...sha256File(defaultShotPath),
        });

        // Activate Customize & Reorder mode, resize first unlocked card to 1/3, and verify persistence + Reset button
        await page.click('.home-card-grid-customize-btn');
        await page.waitForSelector('.home-card-grid-customize-bar');
        const resizeBtns = page.locator('.customize-placement-row[data-placement-id="home-pinned-shortcuts"] .customize-size-group button');
        await resizeBtns.first().click();
        await page.waitForSelector('.home-card-grid-reset-btn');
        await page.waitForSelector('.home-card-grid-pill--custom');
        await page.waitForTimeout(300);

        const customizedDiagnostics = await page.evaluate(() => {
            const cardEl = document.querySelector('.card-grid-item[data-placement-id="home-pinned-shortcuts"]');
            return {
                overlaySetting: document.body.getAttribute('data-overlay-setting') ?? '',
                pinnedGridColumn: cardEl ? getComputedStyle(cardEl).gridColumnStart + ' / ' + cardEl.getAttribute('style') : '',
                pinnedStyleGridColumn: cardEl instanceof HTMLElement ? cardEl.style.gridColumn : '',
                resetBtnVisible: Boolean(document.querySelector('.home-card-grid-reset-btn')),
            };
        });

        if (!customizedDiagnostics.overlaySetting.includes('home-pinned-shortcuts') || !customizedDiagnostics.pinnedStyleGridColumn.includes('4')) {
            throw new Error(`Expected customized placement persistence & span 4, got ${JSON.stringify(customizedDiagnostics)}`);
        }

        const customizedAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of customizedAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`customized: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const customizedShotPath = resolve(artifactsDir, 'home-card-grid-customized.png');
        await page.screenshot({ path: customizedShotPath, fullPage: true });
        screenshots.push({
            viewport: 'desktop-customized',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-card-grid-customized.png',
            ...sha256File(customizedShotPath),
        });

        // Click Reset to default and verify clean base layout restored
        await page.click('.home-card-grid-reset-btn');
        await page.waitForFunction(() => !document.querySelector('.home-card-grid-reset-btn'));
        await page.waitForFunction(() => !document.querySelector('.home-card-grid-pill--custom'));
        await page.waitForTimeout(300);

        const resetDiagnostics = await page.evaluate(() => {
            const cardEl = document.querySelector('.card-grid-item[data-placement-id="home-pinned-shortcuts"]');
            return {
                overlaySetting: document.body.getAttribute('data-overlay-setting') ?? '',
                pinnedStyleGridColumn: cardEl instanceof HTMLElement ? cardEl.style.gridColumn : '',
                cardCount: document.querySelectorAll('.card-grid-item').length,
            };
        });
        if (resetDiagnostics.overlaySetting !== '' || !resetDiagnostics.pinnedStyleGridColumn.includes('6') || resetDiagnostics.cardCount !== 3) {
            throw new Error(`Expected Reset to default to restore clean state, got ${JSON.stringify(resetDiagnostics)}`);
        }

        const resetAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of resetAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`reset: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const resetShotPath = resolve(artifactsDir, 'home-card-grid-reset.png');
        await page.screenshot({ path: resetShotPath, fullPage: true });
        screenshots.push({
            viewport: 'desktop-reset',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-card-grid-reset.png',
            ...sha256File(resetShotPath),
        });

        // Mobile viewport verification
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(150);
        const mobileShotPath = resolve(artifactsDir, 'home-card-grid-mobile.png');
        await page.screenshot({ path: mobileShotPath, fullPage: true });
        screenshots.push({
            viewport: 'mobile',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-card-grid-mobile.png',
            ...sha256File(mobileShotPath),
        });

        await context.close();

        const passed =
            pageErrors.length === 0 &&
            consoleErrors.length === 0 &&
            httpErrors.length === 0 &&
            accessibilityViolations.length === 0 &&
            !defaultDiagnostics.rawMarkdownLeaks &&
            defaultDiagnostics.brokenImagesCount === 0;

        const report = {
            schemaVersion: 'sf-browser-smoke/v1',
            pillar: 'browserSmoke',
            passed,
            exitCode: passed ? 0 : 1,
            realComponentMounted: true,
            rawMarkdownLeaks: defaultDiagnostics.rawMarkdownLeaks,
            brokenImagesCount: defaultDiagnostics.brokenImagesCount,
            pageErrors,
            pageErrorsCount: pageErrors.length,
            consoleErrors,
            consoleErrorsCount: consoleErrors.length,
            httpErrors,
            accessibilityViolations,
            verifiedElements: [
                'mj-home-dashboard',
                'mj-page-layout',
                'mj-dashboard-viewer',
                'mj-home-quick-access-widget',
                'mj-home-pinned-shortcuts-widget',
                'mj-home-notifications-summary-widget',
                '.home-card-grid-customize-btn',
                '.home-card-grid-reset-btn',
            ],
            assertions: {
                defaultCardCount: defaultDiagnostics.cardCount,
                winningScope: defaultDiagnostics.winningScope,
                rolePillRendered: defaultDiagnostics.hasRolePill,
                appAccessFiltered: !defaultDiagnostics.hasRestrictedApp && defaultDiagnostics.hasCrmApp,
                iconFontLoaded: defaultDiagnostics.iconFontLoaded,
                mjTokensResolved: defaultDiagnostics.mjTokenResolved,
                customizedGridColumn: customizedDiagnostics.pinnedStyleGridColumn,
                resetRestoredGridColumn: resetDiagnostics.pinnedStyleGridColumn,
                wcag21aaViolations: accessibilityViolations.length,
            },
            screenshots,
            durationMs: Date.now() - startMs,
        };

        const reportPath = resolve(artifactsDir, 'browser-smoke-report.json');
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify(report, null, 2));
        if (!passed) {
            process.exitCode = 1;
        }
    } finally {
        await browser.close();
        await new Promise((resolveClose) => server.close(() => resolveClose()));
    }
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
