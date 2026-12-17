#!/usr/bin/env node
/**
 * Real Electron E2E verification for `@memberjunction/desktop-app` preload, unified origin
 * allowlist, Playwright `_electron.launch()` entrypoint detection, and strict `app://mj-shell` CSP.
 *
 * Proves end-to-end against real Electron (never mocked):
 *  1. `--preview` (`app://mj-shell/desktop-preview.html`) exposes deeply frozen `window.mjDesktopBridge`,
 *     completes real IPC round-trips, renders brand-neutral UI, and emits zero `SyntaxError` or
 *     `Electron Security Warning (Insecure Content-Security-Policy)` messages.
 *  2. `--url=http://127.0.0.1:<port>/` exposes deeply frozen `window.mjDesktopBridge` on the
 *     allowlisted local dev origin, completes real IPC round-trips, and denies bridge access inside
 *     nested opaque-origin `sandbox="allow-scripts"` iframes.
 */

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const artifactsDir = resolve(here, '__artifacts__');
const require = createRequire(import.meta.url);

const PRELOAD_SYNTAX_ERROR_PATTERN = /SyntaxError|Cannot use import statement|Unable to load preload script/i;
const INSECURE_CSP_WARNING_PATTERN = /Insecure Content-Security-Policy|Content-Security-Policy/i;
const LAUNCH_TIMEOUT_MS = 30_000; // 30s upper bound for Electron window startup in E2E verification

function parseCliArgs(argv) {
    let screenshotPath = resolve(artifactsDir, 'proof-desktop-0a.png');
    let reportPath;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--screenshot=')) {
            screenshotPath = resolve(arg.slice('--screenshot='.length));
        } else if (arg === '--screenshot' && i + 1 < argv.length) {
            screenshotPath = resolve(argv[++i]);
        } else if (arg.startsWith('--report=')) {
            reportPath = resolve(arg.slice('--report='.length));
        } else if (arg === '--report' && i + 1 < argv.length) {
            reportPath = resolve(argv[++i]);
        }
    }
    return { screenshotPath, reportPath };
}

function resolveElectronExecutable() {
    if (process.env.ELECTRON_BIN && existsSync(process.env.ELECTRON_BIN)) {
        return process.env.ELECTRON_BIN;
    }

    const binName = process.platform === 'win32' ? 'electron.cmd' : 'electron';
    const localCandidates = [
        join(pkgRoot, 'node_modules', '.bin', binName),
        join(repoRoot, 'node_modules', '.bin', binName),
    ];
    for (const candidate of localCandidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }

    // Check cached npx electron installs (e.g. `npx --yes electron@35`)
    const npxCacheDir = join(homedir(), '.npm', '_npx');
    if (existsSync(npxCacheDir)) {
        for (const entry of readdirSync(npxCacheDir)) {
            const electronPkgDir = join(npxCacheDir, entry, 'node_modules', 'electron');
            const electronIndex = join(electronPkgDir, 'index.js');
            if (existsSync(electronIndex)) {
                try {
                    const resolvedBin = require(electronIndex);
                    if (typeof resolvedBin === 'string' && existsSync(resolvedBin)) {
                        return resolvedBin;
                    }
                } catch {
                    // Continue scanning cached npx directories
                }
            }
        }
    }

    throw new Error(
        'Could not locate Electron binary. Set ELECTRON_BIN or run `npx --yes electron@35 --version` first.'
    );
}

function startLocalDevOriginServer() {
    const devHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Desktop Local Dev Origin E2E</title>
</head>
<body>
  <h1 id="dev-origin-heading">DesktopApp Local Dev Origin</h1>
  <iframe
    id="opaque-sandbox-iframe"
    sandbox="allow-scripts"
    srcdoc="&lt;!DOCTYPE html&gt;&lt;html&gt;&lt;body&gt;&lt;script&gt;window.parent.postMessage({ type: 'iframe-bridge-probe', origin: window.origin, hasBridge: typeof window.mjDesktopBridge !== 'undefined' }, '*');&lt;/script&gt;&lt;/body&gt;&lt;/html&gt;">
  </iframe>
</body>
</html>`;

    const devCsp = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self'",
        "frame-src 'self' data:",
        "object-src 'none'",
    ].join('; ');

    return new Promise((resolveServer, rejectServer) => {
        const server = createServer((req, res) => {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': devCsp,
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(devHtml);
        });
        server.on('error', rejectServer);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolveServer({
                server,
                origin: `http://127.0.0.1:${addr.port}`,
                url: `http://127.0.0.1:${addr.port}/`,
            });
        });
    });
}

async function launchAndInspectElectron({ executablePath, mainEntry, launchArgs, onPageReady }) {
    const { _electron: electron } = require('@playwright/test');
    const stderrChunks = [];
    const consoleMessages = [];
    const pageErrors = [];

    const electronApp = await electron.launch({
        executablePath,
        args: [mainEntry, ...launchArgs],
        timeout: LAUNCH_TIMEOUT_MS,
    });

    const proc = electronApp.process();
    proc?.stderr?.on('data', (chunk) => {
        stderrChunks.push(chunk.toString('utf8'));
    });

    try {
        const page = await electronApp.firstWindow({ timeout: LAUNCH_TIMEOUT_MS });
        page.on('console', (msg) => {
            consoleMessages.push({ type: msg.type(), text: msg.text() });
        });
        page.on('pageerror', (err) => {
            pageErrors.push(String(err));
        });
        await page.waitForLoadState('domcontentloaded', { timeout: LAUNCH_TIMEOUT_MS });
        await page.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });

        // Give Electron security warning logger a brief tick to flush any warnings
        await page.waitForTimeout(400);

        const result = await onPageReady(page);

        const stderrText = stderrChunks.join('');
        const allDiagnosticText = [
            stderrText,
            ...consoleMessages.map((m) => `[${m.type}] ${m.text}`),
            ...pageErrors,
        ].join('\n');

        const syntaxErrors = allDiagnosticText
            .split('\n')
            .filter((line) => PRELOAD_SYNTAX_ERROR_PATTERN.test(line));
        const cspWarnings = allDiagnosticText
            .split('\n')
            .filter((line) => INSECURE_CSP_WARNING_PATTERN.test(line));
        const consoleErrors = consoleMessages.filter((m) => m.type === 'error').map((m) => m.text);

        if (syntaxErrors.length > 0) {
            throw new Error(`Preload SyntaxError detected:\n${syntaxErrors.join('\n')}`);
        }
        if (cspWarnings.length > 0) {
            throw new Error(`Insecure CSP warning or CSP violation detected:\n${cspWarnings.join('\n')}`);
        }
        if (pageErrors.length > 0) {
            throw new Error(`Renderer pageerror detected:\n${pageErrors.join('\n')}`);
        }
        if (consoleErrors.length > 0) {
            throw new Error(`Renderer console error detected:\n${consoleErrors.join('\n')}`);
        }

        return {
            ...result,
            syntaxErrorCount: syntaxErrors.length,
            cspWarningCount: cspWarnings.length,
            consoleErrorCount: consoleErrors.length,
            pageErrorCount: pageErrors.length,
        };
    } finally {
        await electronApp.close();
    }
}

async function probeBridgeInPage(page) {
    return page.evaluate(async () => {
        const bridge = window.mjDesktopBridge;
        const defined = typeof bridge === 'object' && bridge !== null;
        if (!defined) {
            return {
                origin: window.location.origin,
                href: window.location.href,
                defined: false,
            };
        }

        const hasSession = await bridge.Auth.HasSession();
        const updateSnapshot = await bridge.Updates.GetSnapshot();
        return {
            origin: window.location.origin,
            href: window.location.href,
            defined: true,
            isFrozen: Object.isFrozen(bridge),
            authFrozen: Object.isFrozen(bridge.Auth),
            updatesFrozen: Object.isFrozen(bridge.Updates),
            notificationsFrozen: Object.isFrozen(bridge.Notifications),
            deepLinksFrozen: Object.isFrozen(bridge.DeepLinks),
            shellFrozen: Object.isFrozen(bridge.Shell),
            channelsFrozen: Object.isFrozen(bridge.AllowedChannels),
            bridgeVersion: bridge.BridgeVersion,
            platform: bridge.Platform,
            channelCount: bridge.AllowedChannels.length,
            leakedIpcRenderer: 'ipcRenderer' in bridge,
            leakedRequire: typeof window.require !== 'undefined',
            leakedProcess: typeof window.process !== 'undefined',
            ipcAuthHasSession: hasSession,
            ipcUpdateStatus: updateSnapshot?.status ?? null,
        };
    });
}

function assertBridgeProbe(probe, expectedOrigin, scenarioName) {
    if (probe.origin !== expectedOrigin) {
        throw new Error(`[${scenarioName}] Expected origin "${expectedOrigin}", got "${probe.origin}"`);
    }
    if (!probe.defined) {
        throw new Error(`[${scenarioName}] Expected window.mjDesktopBridge to be defined, got undefined`);
    }
    const frozenChecks = [
        ['isFrozen', probe.isFrozen],
        ['authFrozen', probe.authFrozen],
        ['updatesFrozen', probe.updatesFrozen],
        ['notificationsFrozen', probe.notificationsFrozen],
        ['deepLinksFrozen', probe.deepLinksFrozen],
        ['shellFrozen', probe.shellFrozen],
        ['channelsFrozen', probe.channelsFrozen],
    ];
    for (const [name, passed] of frozenChecks) {
        if (passed !== true) {
            throw new Error(`[${scenarioName}] Expected ${name} === true`);
        }
    }
    if (probe.leakedIpcRenderer || probe.leakedRequire || probe.leakedProcess) {
        throw new Error(`[${scenarioName}] Sandbox leak detected: ${JSON.stringify(probe)}`);
    }
    if (typeof probe.ipcAuthHasSession !== 'boolean') {
        throw new Error(`[${scenarioName}] Expected boolean IPC Auth.HasSession() response`);
    }
    if (probe.ipcUpdateStatus !== 'idle') {
        throw new Error(`[${scenarioName}] Expected IPC Updates.GetSnapshot().status === "idle", got ${probe.ipcUpdateStatus}`);
    }
}

async function runVerification() {
    const { screenshotPath, reportPath } = parseCliArgs(process.argv.slice(2));
    const mainEntry = resolve(pkgRoot, 'dist', 'main', 'electron-main.js');
    const preloadBundle = resolve(pkgRoot, 'dist', 'preload', 'electron-preload.cjs');
    if (!existsSync(mainEntry) || !existsSync(preloadBundle)) {
        throw new Error(
            `Missing built artifacts (${mainEntry} or ${preloadBundle}). Run \`pnpm run build\` in packages/DesktopApp first.`
        );
    }

    const executablePath = resolveElectronExecutable();
    mkdirSync(dirname(screenshotPath), { recursive: true });

    // Scenario 1: --preview (app://mj-shell/desktop-preview.html)
    const previewReport = await launchAndInspectElectron({
        executablePath,
        mainEntry,
        launchArgs: ['--preview'],
        onPageReady: async (page) => {
            const bridgeProbe = await probeBridgeInPage(page);
            assertBridgeProbe(bridgeProbe, 'app://mj-shell', 'preview');

            const uiCheck = await page.evaluate(() => {
                const badge = document.querySelector('[data-testid="agent-status-badge"]');
                const rootStyles = getComputedStyle(document.documentElement);
                return {
                    badgeText: badge?.textContent?.trim() ?? '',
                    bgCanvasToken: rootStyles.getPropertyValue('--mj-bg-canvas').trim(),
                };
            });
            if (uiCheck.badgeText !== 'Assistant · Ready') {
                throw new Error(`[preview] Expected brand-neutral badge "Assistant · Ready", got "${uiCheck.badgeText}"`);
            }
            if (!uiCheck.bgCanvasToken) {
                throw new Error('[preview] Expected tokens.css --mj-bg-canvas token to load over app://mj-shell');
            }

            // Prove externalized desktop-preview.js runs cleanly under strict CSP
            await page.click('[data-testid="theme-toggle-pill"]');
            const darkTheme = await page.getAttribute('html', 'data-theme');
            if (darkTheme !== 'dark') {
                throw new Error(`[preview] Expected theme toggle to set data-theme="dark", got "${darkTheme}"`);
            }
            await page.click('[data-testid="theme-toggle-pill"]');
            const lightTheme = await page.getAttribute('html', 'data-theme');
            if (lightTheme !== 'light') {
                throw new Error(`[preview] Expected second theme toggle to restore data-theme="light", got "${lightTheme}"`);
            }

            await page.screenshot({ path: screenshotPath, animations: 'disabled' });
            return { bridgeProbe, uiCheck, screenshotPath };
        },
    });

    // Scenario 2: --url local dev origin + opaque-origin iframe isolation
    const devServer = await startLocalDevOriginServer();
    let devOriginReport;
    try {
        devOriginReport = await launchAndInspectElectron({
            executablePath,
            mainEntry,
            launchArgs: [`--url=${devServer.url}`],
            onPageReady: async (page) => {
                const bridgeProbe = await probeBridgeInPage(page);
                assertBridgeProbe(bridgeProbe, devServer.origin, 'local-dev-url');

                // Verify nested opaque-origin sandbox="allow-scripts" iframe has NO window.mjDesktopBridge
                const iframeProbe = await page.evaluate(
                    () =>
                        new Promise((resolveProbe, rejectProbe) => {
                            const timer = setTimeout(() => rejectProbe(new Error('Timed out waiting for iframe probe')), 5000);
                            window.addEventListener(
                                'message',
                                (event) => {
                                    if (event.data && event.data.type === 'iframe-bridge-probe') {
                                        clearTimeout(timer);
                                        resolveProbe(event.data);
                                    }
                                },
                                { once: true }
                            );
                            const frame = document.getElementById('opaque-sandbox-iframe');
                            if (frame && 'srcdoc' in frame) {
                                frame.srcdoc = frame.srcdoc;
                            }
                        })
                );

                if (iframeProbe.origin !== 'null' || iframeProbe.hasBridge !== false) {
                    throw new Error(`[local-dev-url] Expected opaque iframe to be denied bridge, got ${JSON.stringify(iframeProbe)}`);
                }

                return { bridgeProbe, iframeProbe };
            },
        });
    } finally {
        await new Promise((res) => devServer.server.close(res));
    }

    const report = {
        ok: true,
        preview: previewReport,
        localDevUrl: devOriginReport,
    };
    if (reportPath) {
        mkdirSync(dirname(reportPath), { recursive: true });
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
}

runVerification().catch((err) => {
    console.error(err);
    process.exit(1);
});
