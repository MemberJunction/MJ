import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, resolve } from 'node:path';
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

function resolveFontawesomeDir() {
    const explorerDist = resolve(repoRoot, 'packages', 'Angular', 'Explorer', 'explorer-app', 'dist', 'styles', 'fontawesome');
    if (existsSync(resolve(explorerDist, 'css', 'all.min.css'))) {
        return explorerDist;
    }
    const pkgFa = resolve(pkgRoot, 'node_modules', '@fortawesome', 'fontawesome-free');
    if (existsSync(resolve(pkgFa, 'css', 'all.min.css'))) {
        return pkgFa;
    }
    return resolve(repoRoot, 'node_modules', '@fortawesome', 'fontawesome-free');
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

async function bundleHarnessJs(outfile) {
    const esbuild = resolveEsbuildModule();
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
    const fontawesomeDir = resolveFontawesomeDir();
    const bundleJs = readFileSync(bundlePath, 'utf8');
    const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>MJ Core Home — S5 Pluggable Home Widget Catalog Browser Smoke</title>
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
    const tempBundlePath = resolve(tmpdir(), `mj-home-widget-catalog-${process.pid}.bundle.js`);

    const harnessCss = compileHarnessCss();
    const bundlePath = await bundleHarnessJs(tempBundlePath);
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
        await page.waitForSelector('.card-grid-container .card-grid-item', { timeout: 15000 });

        // Open Customize & Reorder mode, then click '+ Add Widget'
        await page.click('.home-card-grid-customize-btn');
        await page.waitForSelector('button.customize-add-widget-btn', { timeout: 10000 });
        await page.click('button.customize-add-widget-btn');
        await page.waitForSelector('mj-surface.widget-catalog-picker', { timeout: 10000 });
        await page.waitForSelector('mj-card.widget-catalog-card', { timeout: 10000 });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(350);

        const catalogOpenDiag = await page.evaluate(() => {
            const cards = Array.from(document.querySelectorAll('mj-card.widget-catalog-card'));
            const rows = document.querySelectorAll('mj-surface.widget-catalog-picker mj-row').length;
            const badges = Array.from(document.querySelectorAll('mj-card.widget-catalog-card mj-badge.widget-catalog-kind-badge'))
                .map((el) => (el.textContent ?? '').trim());
            const pickerText = document.querySelector('mj-surface.widget-catalog-picker')?.textContent ?? '';
            const rawMarkdownLeaks = /(?:^|\s)#{1,6}\s|\*\*[^*]+\*\*|```|\[[^\]]+\]\([^)]+\)/.test(pickerText);
            const iconEl = document.querySelector('.customize-add-widget-btn i');
            const iconFont = iconEl ? getComputedStyle(iconEl).fontFamily : '';
            return {
                cardIds: cards.map((el) => el.getAttribute('data-widget-id') ?? ''),
                rows,
                badges,
                rawMarkdownLeaks,
                iconFontLoaded: iconFont.toLowerCase().includes('font awesome'),
            };
        });

        if (
            !catalogOpenDiag.cardIds.includes('PlaywrightVelocityWidget') ||
            !catalogOpenDiag.cardIds.includes('crm/RevenuePulseWidget') ||
            !catalogOpenDiag.cardIds.includes('ops/SupportQueueWidget')
        ) {
            throw new Error(`Expected compiled + TSX + JSX widgets in catalog, found ${JSON.stringify(catalogOpenDiag)}`);
        }
        if (
            !catalogOpenDiag.badges.includes('Angular') ||
            !catalogOpenDiag.badges.includes('TSX') ||
            !catalogOpenDiag.badges.includes('JSX')
        ) {
            throw new Error(`Expected Angular / TSX / JSX kind badges, found ${JSON.stringify(catalogOpenDiag.badges)}`);
        }
        if (catalogOpenDiag.rows < 3 || catalogOpenDiag.rawMarkdownLeaks || !catalogOpenDiag.iconFontLoaded) {
            throw new Error(`Unexpected catalog diagnostics: ${JSON.stringify(catalogOpenDiag)}`);
        }

        const openAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of openAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`catalog-open: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const catalogOpenShot = resolve(artifactsDir, 'home-widget-catalog-open.png');
        await page.screenshot({ path: catalogOpenShot, fullPage: true });
        screenshots.push({
            viewport: 'desktop-catalog-open',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-widget-catalog-open.png',
            ...sha256File(catalogOpenShot),
        });

        // Verify filter tabs + search input
        await page.click('.widget-catalog-tab:has-text("Runtime ComponentSpec (JSX / TSX)")');
        await page.waitForTimeout(150);
        const runtimeFilteredIds = await page.evaluate(() =>
            Array.from(document.querySelectorAll('mj-card.widget-catalog-card')).map((el) => el.getAttribute('data-widget-id') ?? ''),
        );
        if (runtimeFilteredIds.length !== 2 || !runtimeFilteredIds.includes('crm/RevenuePulseWidget') || !runtimeFilteredIds.includes('ops/SupportQueueWidget')) {
            throw new Error(`Expected only 2 runtime widgets after tab switch, got ${JSON.stringify(runtimeFilteredIds)}`);
        }

        await page.fill('input.widget-catalog-search-input', 'pipeline');
        await page.waitForTimeout(150);
        const searchFilteredIds = await page.evaluate(() =>
            Array.from(document.querySelectorAll('mj-card.widget-catalog-card')).map((el) => el.getAttribute('data-widget-id') ?? ''),
        );
        if (searchFilteredIds.length !== 1 || searchFilteredIds[0] !== 'crm/RevenuePulseWidget') {
            throw new Error(`Expected search 'pipeline' to isolate crm/RevenuePulseWidget, got ${JSON.stringify(searchFilteredIds)}`);
        }

        // Clear search, switch to Compiled Widgets, and add PlaywrightVelocityWidget to Home
        await page.fill('input.widget-catalog-search-input', '');
        await page.click('.widget-catalog-tab:has-text("Compiled Widgets")');
        await page.waitForSelector('mj-card.widget-catalog-card[data-widget-id="PlaywrightVelocityWidget"] .widget-catalog-add-btn', {
            timeout: 10000,
        });
        await page.click('mj-card.widget-catalog-card[data-widget-id="PlaywrightVelocityWidget"] .widget-catalog-add-btn');

        try {
            await page.waitForSelector('mj-playwright-velocity-widget .pw-velocity-widget', { timeout: 10000 });
            await page.waitForFunction(() => document.querySelectorAll('.card-grid-container .card-grid-item').length === 4);
        } catch (waitErr) {
            const diag = await page.evaluate(() => ({
                cardIds: Array.from(document.querySelectorAll('.card-grid-item')).map(el => el.getAttribute('data-placement-id')),
                velocityEl: document.querySelector('mj-playwright-velocity-widget')?.outerHTML ?? null,
                overlaySetting: document.body.getAttribute('data-overlay-setting'),
                partErrors: Array.from(document.querySelectorAll('.error-container, .part-error, mj-component-part')).map(el => el.textContent?.trim()),
            }));
            console.error('DEBUG ADD WIDGET:', JSON.stringify({ diag, pageErrors, consoleErrors }, null, 2));
            throw waitErr;
        }
        await page.mouse.move(0, 0);
        await page.waitForTimeout(350);

        const afterAddDiag = await page.evaluate(() => ({
            cardCount: document.querySelectorAll('.card-grid-container .card-grid-item').length,
            velocityText: (document.querySelector('mj-playwright-velocity-widget .pw-velocity-widget')?.textContent ?? '').trim(),
            removeBtnVisible: Boolean(
                document.querySelector('mj-card.widget-catalog-card[data-widget-id="PlaywrightVelocityWidget"] .widget-catalog-remove-btn'),
            ),
            overlaySetting: document.body.getAttribute('data-overlay-setting') ?? '',
        }));
        if (
            afterAddDiag.cardCount !== 4 ||
            !afterAddDiag.removeBtnVisible ||
            !afterAddDiag.overlaySetting.includes('"addedPlacements"') ||
            !afterAddDiag.overlaySetting.includes('PlaywrightVelocityWidget')
        ) {
            throw new Error(`Unexpected state after adding widget: ${JSON.stringify(afterAddDiag)}`);
        }

        const addedAxe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
            .analyze();
        for (const v of addedAxe.violations) {
            const details = v.nodes.map((n) => `${n.target.join(' ')} (${n.failureSummary ?? ''})`).join(' | ');
            accessibilityViolations.push(`widget-added: [${v.impact ?? 'unknown'}] ${v.id} - ${v.description} :: ${details}`);
        }

        const addedShot = resolve(artifactsDir, 'home-widget-catalog-added.png');
        await page.screenshot({ path: addedShot, fullPage: true });
        screenshots.push({
            viewport: 'desktop-widget-added',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-widget-catalog-added.png',
            ...sha256File(addedShot),
        });

        // Mobile viewport verification with widget added & catalog open
        await page.click('.widget-catalog-tab:has-text("All")');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForTimeout(150);
        const mobileShot = resolve(artifactsDir, 'home-widget-catalog-mobile.png');
        await page.screenshot({ path: mobileShot, fullPage: true });
        screenshots.push({
            viewport: 'mobile-widget-catalog',
            path: 'packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/__artifacts__/home-widget-catalog-mobile.png',
            ...sha256File(mobileShot),
        });

        // Remove the user-added widget back from Home
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.click('mj-card.widget-catalog-card[data-widget-id="PlaywrightVelocityWidget"] .widget-catalog-remove-btn');
        await page.waitForFunction(() => document.querySelectorAll('.card-grid-container .card-grid-item').length === 3);
        const afterRemoveDiag = await page.evaluate(() => ({
            cardCount: document.querySelectorAll('.card-grid-container .card-grid-item').length,
            addBtnRestored: Boolean(
                document.querySelector('mj-card.widget-catalog-card[data-widget-id="PlaywrightVelocityWidget"] .widget-catalog-add-btn'),
            ),
            overlaySetting: document.body.getAttribute('data-overlay-setting') ?? '',
        }));
        if (afterRemoveDiag.cardCount !== 3 || !afterRemoveDiag.addBtnRestored || afterRemoveDiag.overlaySetting.includes('addedPlacements')) {
            throw new Error(`Expected clean widget removal, got ${JSON.stringify(afterRemoveDiag)}`);
        }

        await context.close();

        const passed =
            pageErrors.length === 0 &&
            consoleErrors.length === 0 &&
            httpErrors.length === 0 &&
            accessibilityViolations.length === 0 &&
            !catalogOpenDiag.rawMarkdownLeaks;

        const report = {
            schemaVersion: 'sf-browser-smoke/v1',
            pillar: 'browserSmoke',
            passed,
            exitCode: passed ? 0 : 1,
            realComponentMounted: true,
            rawMarkdownLeaks: catalogOpenDiag.rawMarkdownLeaks,
            pageErrors,
            consoleErrors,
            httpErrors,
            accessibilityViolations,
            assertions: {
                discoveredCatalogIds: catalogOpenDiag.cardIds,
                kindBadgesRendered: catalogOpenDiag.badges,
                runtimeTabFilterCount: runtimeFilteredIds.length,
                searchFilterResultIds: searchFilteredIds,
                addedCardCount: afterAddDiag.cardCount,
                removedCardCount: afterRemoveDiag.cardCount,
                iconFontLoaded: catalogOpenDiag.iconFontLoaded,
                wcag21aaViolations: accessibilityViolations.length,
            },
            screenshots,
            durationMs: Date.now() - startMs,
        };

        const reportPath = resolve(artifactsDir, 'widget-catalog-smoke-report.json');
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(JSON.stringify(report, null, 2));
        if (!passed) {
            process.exitCode = 1;
        }
    } finally {
        await browser.close();
        await new Promise((resolveClose) => server.close(() => resolveClose()));
        rmSync(tempBundlePath, { force: true });
    }
}

run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
