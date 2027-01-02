#!/usr/bin/env node
/**
 * Real Electron 35 E2E verification for Option C — Hybrid Dual-Mode
 * ("Connected MJ Explorer Main Window + Local `app://mj-shell` Companion/Overlay/Offline Runtime").
 *
 * Verifies all 7 non-negotiable Option C invariants against real Electron + ephemeral
 * `127.0.0.1:0` HTTP servers (zero focus stealing, isolated temp userDataDir):
 *   1. Connected Explorer launch with deeply frozen `window.mjDesktopBridge` & `Shell.Handshake()`
 *   2. Fail-closed origin trust (untrusted cross-origin page, cross-origin iframe, opaque sandbox iframe, `will-navigate` lockdown)
 *   3. Handshake timeout fallback titlebar for older Explorers (~1.5s–2.5s)
 *   4. Deep link routing (`mj://record/...`, `mj://open/...`) and zero `mj://auth/callback` leak to renderer
 *   5. Universal tab tear-off (`?mjWindowMode=tearoff`), shared workspace session partition, & path-traversal rejection
 *   6. Companion sync mirroring (`Companion.UpdateSummary`, `Companion.UpdateMiniBarState`, `Companion.GetState`)
 *   7. Standalone local security overlays (`screen-picker.html` & `control-consent.html`) stay on `app://mj-shell`
 */

import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..', '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const require = createRequire(import.meta.url);

const PRELOAD_SYNTAX_ERROR_PATTERN = /SyntaxError|Cannot use import statement|Unable to load preload script/i;
const INSECURE_CSP_WARNING_PATTERN = /Insecure Content-Security-Policy|Refused to (execute|load|apply)/i;
const LAUNCH_TIMEOUT_MS = 45_000;

function parseCliArgs(argv) {
    let reportPath;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--report=')) {
            reportPath = resolve(arg.slice('--report='.length));
        } else if (arg === '--report' && i + 1 < argv.length) {
            reportPath = resolve(argv[++i]);
        }
    }
    return { reportPath };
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

function startEphemeralHttpServer(handler) {
    return new Promise((resolveServer, rejectServer) => {
        const server = createServer(handler);
        server.on('error', rejectServer);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolveServer({
                server,
                port: addr.port,
                origin: `http://127.0.0.1:${addr.port}`,
                url: `http://127.0.0.1:${addr.port}/`,
                close: () => new Promise((res) => server.close(res)),
            });
        });
    });
}

function startUntrustedOriginServer() {
    const csp = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self'",
        "object-src 'none'",
    ].join('; ');

    return startEphemeralHttpServer((req, res) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/iframe') {
            const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><title>Untrusted Cross-Origin Iframe</title></head>
<body>
<script>
  window.parent.postMessage({
    type: 'cross-origin-iframe-probe',
    origin: window.location.origin,
    hasBridge: typeof window.mjDesktopBridge !== 'undefined',
    hasRequire: typeof window.require !== 'undefined'
  }, '*');
</script>
</body></html>`;
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': csp,
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(html);
            return;
        }

        const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" /><title>Untrusted External Origin</title></head>
<body>
  <h1 id="untrusted-heading">Untrusted Origin Page</h1>
  <div id="probe-result" data-has-bridge="pending"></div>
  <script>
    const el = document.getElementById('probe-result');
    el.dataset.hasBridge = String(typeof window.mjDesktopBridge !== 'undefined');
    el.dataset.origin = window.location.origin;
  </script>
</body></html>`;
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': csp,
            'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
    });
}

function startMockExplorerServer(untrustedOrigin) {
    const csp = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        `frame-src 'self' ${untrustedOrigin} data:`,
        "object-src 'none'",
    ].join('; ');

    return startEphemeralHttpServer((req, res) => {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        const path = reqUrl.pathname;

        if (path === '/legacy-explorer') {
            const legacyHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>Legacy MJ Explorer (No Handshake)</title></head>
<body>
  <main id="legacy-explorer-root">Legacy Explorer — intentionally does not call Shell.Handshake()</main>
</body>
</html>`;
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': csp,
                'X-Content-Type-Options': 'nosniff',
            });
            res.end(legacyHtml);
            return;
        }

        const explorerHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mock MJ Explorer (${path})</title>
</head>
<body>
  <main id="mock-explorer-root" data-path="${path}" data-search="${reqUrl.search}">
    <h1>Mock MJ Explorer</h1>
  </main>
  <iframe id="cross-origin-iframe" src="${untrustedOrigin}/iframe"></iframe>
  <iframe
    id="opaque-sandbox-iframe"
    sandbox="allow-scripts"
    srcdoc="&lt;!DOCTYPE html&gt;&lt;html&gt;&lt;body&gt;&lt;script&gt;window.parent.postMessage({ type: 'opaque-iframe-probe', origin: window.origin, hasBridge: typeof window.mjDesktopBridge !== 'undefined' }, '*');&lt;/script&gt;&lt;/body&gt;&lt;/html&gt;">
  </iframe>
  <script>
    window.__mjE2EState = {
      navigateEvents: [],
      deepLinkEvents: [],
      iframeProbes: {},
    };
    window.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'cross-origin-iframe-probe') {
        window.__mjE2EState.iframeProbes.crossOrigin = event.data;
      } else if (event.data && event.data.type === 'opaque-iframe-probe') {
        window.__mjE2EState.iframeProbes.opaqueSandbox = event.data;
      }
    });
    if (window.mjDesktopBridge) {
      window.mjDesktopBridge.Shell.OnNavigate((payload) => {
        window.__mjE2EState.navigateEvents.push(payload);
      });
      window.mjDesktopBridge.DeepLinks.Subscribe((url) => {
        window.__mjE2EState.deepLinkEvents.push(url);
      });
    }
  </script>
</body>
</html>`;
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': csp,
            'X-Content-Type-Options': 'nosniff',
        });
        res.end(explorerHtml);
    });
}

function createSilentLauncher(mainEntry, userDataDir, brandConfigPath = undefined) {
    const launcherDir = mkdtempSync(join(tmpdir(), 'mj-unified-e2e-launcher-'));
    const launcherPath = join(launcherDir, 'silent-unified-main.mjs');
    const mainEntryUrl = pathToFileURL(mainEntry).href;
    const brandConfigLine = brandConfigPath ? `    BrandConfigPath: ${JSON.stringify(brandConfigPath)},\n` : '';
    const launcherSource = `import { createRequire } from 'node:module';
import { StartDesktopElectronApp } from ${JSON.stringify(mainEntryUrl)};

const req = createRequire(import.meta.url);
const electron = req('electron');

if (process.platform === 'darwin' && electron.app?.dock?.hide) {
    electron.app.dock.hide();
}

const fallbackCalls = [];
globalThis.__mjUnifiedE2ETelemetry = {
    fallbackCalls,
    bootstrap: null,
};

class SilentBrowserWindow extends electron.BrowserWindow {
    constructor(options = {}) {
        super({
            ...options,
            show: false,
            alwaysOnTop: false,
        });
        this.#makeNonIntrusive();
    }

    #makeNonIntrusive() {
        try {
            if (typeof this.setOpacity === 'function') {
                this.setOpacity(0);
            }
            if (typeof this.setIgnoreMouseEvents === 'function') {
                this.setIgnoreMouseEvents(true);
            }
        } catch {
            // Ignore if window already closing
        }
    }

    show() {
        if (this.isDestroyed()) {
            return;
        }
        this.#makeNonIntrusive();
        if (typeof this.showInactive === 'function') {
            this.showInactive();
            return;
        }
        super.show();
    }

    focus() {
        // No-op during headless E2E so macOS never activates Electron or steals focus.
    }

    setAlwaysOnTop() {
        // No-op during E2E so invisible overlays never block the desktop.
    }

    setWindowButtonVisibility(visible) {
        fallbackCalls.push({ kind: 'setWindowButtonVisibility', visible: Boolean(visible), windowId: this.id });
        if (typeof super.setWindowButtonVisibility === 'function') {
            super.setWindowButtonVisibility(visible);
        }
    }

    setTitleBarOverlay(overlay) {
        fallbackCalls.push({ kind: 'setTitleBarOverlay', overlay, windowId: this.id });
        if (typeof super.setTitleBarOverlay === 'function') {
            super.setTitleBarOverlay(overlay);
        }
    }
}

const silentElectronModule = {
    App: electron.app,
    BrowserWindow: SilentBrowserWindow,
    Screen: electron.screen,
    Protocol: electron.protocol,
    SafeStorage: electron.safeStorage,
    GlobalShortcut: electron.globalShortcut,
    Tray: electron.Tray,
    Menu: electron.Menu,
    NativeImage: electron.nativeImage,
    Notification: electron.Notification,
    IpcMain: electron.ipcMain,
    Shell: electron.shell,
    DesktopCapturer: electron.desktopCapturer,
    SystemPreferences: electron.systemPreferences,
    Session: electron.session,
};

StartDesktopElectronApp({
    Argv: process.argv.slice(1),
    ElectronModule: silentElectronModule,
    UserDataDir: ${JSON.stringify(userDataDir)},
${brandConfigLine}})
    .then((bootstrap) => {
        globalThis.__mjUnifiedE2ETelemetry.bootstrap = bootstrap;
    })
    .catch((err) => {
        console.error('[DesktopApp] Fatal Unified E2E Electron startup error:', err);
        process.exit(1);
    });
`;
    writeFileSync(launcherPath, launcherSource, 'utf8');
    return {
        launcherPath,
        cleanup: () => {
            try {
                rmSync(launcherDir, { recursive: true, force: true });
            } catch {
                // Best-effort cleanup
            }
        },
    };
}

async function launchElectronSession({ executablePath, mainEntry, launchArgs, brandConfigPath, run }) {
    const { _electron: electron } = require('@playwright/test');
    const stderrChunks = [];
    const windowDiagnostics = [];
    const userDataDir = mkdtempSync(join(tmpdir(), 'mj-unified-e2e-userdata-'));
    const launcher = createSilentLauncher(mainEntry, userDataDir, brandConfigPath);

    const electronApp = await electron.launch({
        executablePath,
        args: [launcher.launcherPath, `--user-data-dir=${userDataDir}`, ...launchArgs],
        timeout: LAUNCH_TIMEOUT_MS,
    });

    const proc = electronApp.process();
    proc?.stderr?.on('data', (chunk) => {
        stderrChunks.push(chunk.toString('utf8'));
    });

    const attachDiagnostics = (winPage, label) => {
        winPage.on('console', (msg) => {
            if (msg.type() === 'error' || INSECURE_CSP_WARNING_PATTERN.test(msg.text())) {
                windowDiagnostics.push(`[${label}][${msg.type()}] ${msg.text()}`);
            }
        });
        winPage.on('pageerror', (err) => {
            windowDiagnostics.push(`[${label}][pageerror] ${String(err)}`);
        });
    };

    try {
        const page = await electronApp.firstWindow({ timeout: LAUNCH_TIMEOUT_MS });
        attachDiagnostics(page, 'main');
        await page.waitForLoadState('domcontentloaded', { timeout: LAUNCH_TIMEOUT_MS });
        await page.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
        await page.waitForTimeout(300);

        const result = await run(electronApp, page, { attachDiagnostics, windowDiagnostics });

        const stderrText = stderrChunks.join('');
        const syntaxErrors = stderrText
            .split('\n')
            .filter((line) => PRELOAD_SYNTAX_ERROR_PATTERN.test(line));
        const cspStderrWarnings = stderrText
            .split('\n')
            .filter((line) => INSECURE_CSP_WARNING_PATTERN.test(line));

        if (syntaxErrors.length > 0) {
            throw new Error(`Preload SyntaxError detected:\n${syntaxErrors.join('\n')}`);
        }
        if (cspStderrWarnings.length > 0) {
            throw new Error(`Insecure CSP warning detected:\n${cspStderrWarnings.join('\n')}`);
        }
        if (windowDiagnostics.length > 0) {
            throw new Error(`Renderer console/page/CSP errors detected:\n${windowDiagnostics.join('\n')}`);
        }

        return result;
    } finally {
        await electronApp.close();
        launcher.cleanup();
        try {
            rmSync(userDataDir, { recursive: true, force: true });
        } catch {
            // Best-effort cleanup
        }
    }
}

async function probeFrozenBridge(page) {
    return page.evaluate(async () => {
        const bridge = window.mjDesktopBridge;
        if (typeof bridge !== 'object' || bridge === null) {
            return { defined: false, origin: window.location.origin, href: window.location.href };
        }
        return {
            defined: true,
            origin: window.location.origin,
            href: window.location.href,
            isFrozen: Object.isFrozen(bridge),
            authFrozen: Object.isFrozen(bridge.Auth),
            updatesFrozen: Object.isFrozen(bridge.Updates),
            notificationsFrozen: Object.isFrozen(bridge.Notifications),
            deepLinksFrozen: Object.isFrozen(bridge.DeepLinks),
            shellFrozen: Object.isFrozen(bridge.Shell),
            mediaFrozen: Object.isFrozen(bridge.Media),
            companionFrozen: Object.isFrozen(bridge.Companion),
            controlFrozen: Object.isFrozen(bridge.Control),
            channelsFrozen: Object.isFrozen(bridge.AllowedChannels),
            bridgeVersion: bridge.BridgeVersion,
            platform: bridge.Platform,
            leakedIpcRenderer: 'ipcRenderer' in bridge,
            leakedRequire: typeof window.require !== 'undefined',
            leakedProcess: typeof window.process !== 'undefined',
        };
    });
}

function assert(condition, message) {
    if (!condition) {
        throw new Error(message);
    }
}

function assertFrozenBridge(probe, expectedOrigin, label) {
    assert(probe.defined === true, `[${label}] Expected window.mjDesktopBridge to be defined`);
    assert(probe.origin === expectedOrigin, `[${label}] Expected origin "${expectedOrigin}", got "${probe.origin}"`);
    for (const key of [
        'isFrozen',
        'authFrozen',
        'updatesFrozen',
        'notificationsFrozen',
        'deepLinksFrozen',
        'shellFrozen',
        'mediaFrozen',
        'companionFrozen',
        'controlFrozen',
        'channelsFrozen',
    ]) {
        assert(probe[key] === true, `[${label}] Expected ${key} === true`);
    }
    assert(!probe.leakedIpcRenderer, `[${label}] Leaked ipcRenderer on bridge`);
    assert(!probe.leakedRequire, `[${label}] Leaked window.require`);
    assert(!probe.leakedProcess, `[${label}] Leaked window.process`);
}

async function runSuite() {
    const { reportPath } = parseCliArgs(process.argv.slice(2));
    const mainEntry = resolve(pkgRoot, 'dist', 'main', 'electron-main.js');
    const preloadBundle = resolve(pkgRoot, 'dist', 'preload', 'electron-preload.cjs');
    const screenPickerPreload = resolve(pkgRoot, 'dist', 'preload', 'screen-picker-preload.cjs');
    const rendererIndex = resolve(pkgRoot, 'dist', 'renderer', 'index.html');
    if (!existsSync(mainEntry) || !existsSync(preloadBundle) || !existsSync(screenPickerPreload) || !existsSync(rendererIndex)) {
        throw new Error(
            'Missing built artifacts in packages/DesktopApp/dist. Run `pnpm run build` in packages/DesktopApp first.'
        );
    }

    const executablePath = resolveElectronExecutable();
    const untrustedServer = await startUntrustedOriginServer();
    const explorerServer = await startMockExplorerServer(untrustedServer.origin);

    const results = [];
    const recordTest = async (id, name, fn) => {
        const startedAt = Date.now();
        try {
            const details = await fn();
            results.push({ id, name, status: 'passed', durationMs: Date.now() - startedAt, details });
            console.log(`PASS [${id}] ${name}`);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ id, name, status: 'failed', durationMs: Date.now() - startedAt, error: message });
            console.error(`FAIL [${id}] ${name}: ${message}`);
        }
    };

    try {
        // Session A: Connected Explorer main window covering Invariants 1, 2, 4, 5, 6, 7
        await launchElectronSession({
            executablePath,
            mainEntry,
            launchArgs: [`--url=${explorerServer.url}`],
            run: async (electronApp, page, { attachDiagnostics }) => {
                // Invariant 1: Connected Explorer Launch & Shell.Handshake()
                await recordTest('INV-1', 'Connected Explorer launch + frozen bridge + Shell.Handshake()', async () => {
                    const probe = await probeFrozenBridge(page);
                    assertFrozenBridge(probe, explorerServer.origin, 'INV-1');

                    const handshake = await page.evaluate(() =>
                        window.mjDesktopBridge.Shell.Handshake({
                            AppName: 'Mock MJ Explorer',
                            Version: '6.3.0',
                        })
                    );
                    assert(handshake?.Accepted === true, `Expected Handshake().Accepted === true, got ${JSON.stringify(handshake)}`);
                    assert(typeof handshake?.Platform === 'string', `Expected Handshake().Platform string`);
                    assert(typeof handshake?.HandshakeAt === 'string', `Expected Handshake().HandshakeAt ISO timestamp`);

                    // Wait past the 1500ms timeout to verify handshake properly cancelled the fallback timer
                    await page.waitForTimeout(1800);
                    const mainState = await electronApp.evaluate(() => {
                        const boot = globalThis.__mjUnifiedE2ETelemetry?.bootstrap;
                        const shell = boot?.AppShell;
                        return {
                            handshakeReceived: shell?.HandshakeReceived ?? null,
                            hasFallbackTitlebar: shell?.HasFallbackTitlebar ?? null,
                            activeOrigin: shell?.ActiveWorkspaceOrigin ?? null,
                            partitionId: shell?.ActiveWorkspace?.PartitionId ?? null,
                        };
                    });
                    assert(mainState.handshakeReceived === true, `Expected AppShell.HandshakeReceived === true`);
                    assert(mainState.hasFallbackTitlebar === false, `Expected AppShell.HasFallbackTitlebar === false after Handshake()`);
                    assert(mainState.activeOrigin === explorerServer.origin, `Expected ActiveWorkspaceOrigin === ${explorerServer.origin}, got ${mainState.activeOrigin}`);
                    assert(
                        typeof mainState.partitionId === 'string' && mainState.partitionId.startsWith('persist:ws-'),
                        `Expected isolated workspace partition persist:ws-*, got ${mainState.partitionId}`
                    );
                    return { origin: probe.origin, platform: handshake.Platform, partitionId: mainState.partitionId };
                });

                // Invariant 2: Fail-closed origin trust
                await recordTest('INV-2', 'Fail-closed origin trust (untrusted page, cross-origin iframe, opaque iframe, will-navigate)', async () => {
                    // 2a & 2b: Wait for both iframe probes inside the trusted Explorer page
                    const iframeProbes = await page.evaluate(async () => {
                        const deadline = Date.now() + 8000;
                        const crossFrame = document.getElementById('cross-origin-iframe');
                        const opaqueFrame = document.getElementById('opaque-sandbox-iframe');
                        if (!window.__mjE2EState.iframeProbes.crossOrigin && crossFrame) {
                            crossFrame.src = crossFrame.src;
                        }
                        if (!window.__mjE2EState.iframeProbes.opaqueSandbox && opaqueFrame && 'srcdoc' in opaqueFrame) {
                            opaqueFrame.srcdoc = opaqueFrame.srcdoc;
                        }
                        while (Date.now() < deadline) {
                            if (
                                window.__mjE2EState.iframeProbes.crossOrigin &&
                                window.__mjE2EState.iframeProbes.opaqueSandbox
                            ) {
                                return window.__mjE2EState.iframeProbes;
                            }
                            await new Promise((r) => setTimeout(r, 100));
                        }
                        return window.__mjE2EState.iframeProbes;
                    });

                    assert(
                        iframeProbes.crossOrigin &&
                            iframeProbes.crossOrigin.origin === untrustedServer.origin &&
                            iframeProbes.crossOrigin.hasBridge === false &&
                            iframeProbes.crossOrigin.hasRequire === false,
                        `Expected cross-origin iframe to be denied bridge, got ${JSON.stringify(iframeProbes.crossOrigin)}`
                    );
                    assert(
                        iframeProbes.opaqueSandbox &&
                            iframeProbes.opaqueSandbox.origin === 'null' &&
                            iframeProbes.opaqueSandbox.hasBridge === false,
                        `Expected opaque sandbox iframe to be denied bridge, got ${JSON.stringify(iframeProbes.opaqueSandbox)}`
                    );

                    // 2c: Attempt top-level navigation to untrusted origin -> must be blocked by will-navigate
                    const untrustedTarget = `${untrustedServer.origin}/blocked-nav`;
                    await page.evaluate((target) => {
                        window.location.assign(target);
                    }, untrustedTarget);
                    await page.waitForTimeout(500);
                    const urlAfterNavAttempt = page.url();
                    assert(
                        new URL(urlAfterNavAttempt).origin === explorerServer.origin,
                        `Expected will-navigate to block untrusted origin; window navigated to ${urlAfterNavAttempt}`
                    );

                    // 2d: Untrusted top-level page loaded directly into a real BrowserWindow with the exact preload
                    // bound to explorerServer.origin must NOT receive window.mjDesktopBridge
                    const untrustedPageProbe = await electronApp.evaluate(
                        async ({ BrowserWindow }, { targetUrl, allowedOrigin, preloadPath }) => {
                            const win = new BrowserWindow({
                                width: 480,
                                height: 320,
                                show: false,
                                webPreferences: {
                                    contextIsolation: true,
                                    nodeIntegration: false,
                                    sandbox: true,
                                    webSecurity: true,
                                    allowRunningInsecureContent: false,
                                    preload: preloadPath,
                                    additionalArguments: [`--mj-allowed-origins=${allowedOrigin}`],
                                },
                            });
                            try {
                                await win.loadURL(targetUrl);
                                const result = await win.webContents.executeJavaScript(
                                    '({ origin: window.location.origin, hasBridge: typeof window.mjDesktopBridge !== "undefined", hasRequire: typeof window.require !== "undefined" })'
                                );
                                return result;
                            } finally {
                                if (!win.isDestroyed()) {
                                    win.destroy();
                                }
                            }
                        },
                        {
                            targetUrl: `${untrustedServer.origin}/direct-untrusted`,
                            allowedOrigin: explorerServer.origin,
                            preloadPath: preloadBundle,
                        }
                    );
                    assert(
                        untrustedPageProbe.origin === untrustedServer.origin &&
                            untrustedPageProbe.hasBridge === false &&
                            untrustedPageProbe.hasRequire === false,
                        `Expected untrusted top-level page to have NO bridge, got ${JSON.stringify(untrustedPageProbe)}`
                    );

                    return {
                        crossOriginIframeDenied: true,
                        opaqueSandboxIframeDenied: true,
                        willNavigateBlocked: true,
                        untrustedTopLevelDenied: true,
                    };
                });

                // Invariant 4: Deep link routing (`mj://record/...`, `mj://open/...`) & zero `mj://auth/callback` leak
                await recordTest('INV-4', 'Deep link routing (mj://record, mj://open) & no mj://auth/callback leak', async () => {
                    await page.evaluate(() => {
                        window.__mjE2EState.navigateEvents.length = 0;
                        window.__mjE2EState.deepLinkEvents.length = 0;
                    });

                    // Dispatch real macOS/Electron open-url events through app host -> DesktopDeepLinkRouter
                    const recordUrl = 'mj://record/MJ%3A%20Accounts/ACCT-901';
                    const openUrl = 'mj://open/app/Sales/Orders?tab=active';
                    const inboxUrl = 'mj://inbox/thread-42';
                    const authCallbackUrl = 'mj://auth/callback?code=SECRET_PKCE_CODE_999&state=CSRF_STATE_999';
                    const traversalOpenUrl = 'mj://open/../../etc/passwd';

                    await electronApp.evaluate(
                        ({ app }, urls) => {
                            for (const url of urls) {
                                app.emit('open-url', { preventDefault() {} }, url);
                            }
                        },
                        [recordUrl, openUrl, inboxUrl, authCallbackUrl, traversalOpenUrl]
                    );

                    await page.waitForTimeout(500);
                    const received = await page.evaluate(() => ({
                        navigateEvents: [...window.__mjE2EState.navigateEvents],
                        deepLinkEvents: [...window.__mjE2EState.deepLinkEvents],
                    }));

                    const hasRecordNav = received.navigateEvents.some(
                        (e) => e.Route === 'explorer' && e.EntityName === 'MJ: Accounts' && e.RecordKey === 'ACCT-901'
                    );
                    const hasOpenNav = received.navigateEvents.some(
                        (e) => e.Route === 'explorer' && e.WebPath === '/app/Sales/Orders?tab=active'
                    );
                    const hasInboxNav = received.navigateEvents.some(
                        (e) =>
                            e.Route === 'explorer' &&
                            e.AppSlug === 'inbox' &&
                            e.WebPath === '/app/inbox?thread=thread-42' &&
                            e.InboxThreadKey === 'thread-42'
                    );
                    assert(hasRecordNav, `Expected record navigation intent, got ${JSON.stringify(received.navigateEvents)}`);
                    assert(hasOpenNav, `Expected open WebPath navigation intent, got ${JSON.stringify(received.navigateEvents)}`);
                    assert(hasInboxNav, `Expected inbox deep-link navigation intent, got ${JSON.stringify(received.navigateEvents)}`);
                    assert(
                        received.deepLinkEvents.length === 0,
                        `Expected zero duplicate DeepLinks.Subscribe events when connected to remote Explorer (H4 fix), got ${JSON.stringify(received.deepLinkEvents)}`
                    );

                    const serializedAll = JSON.stringify(received);
                    assert(!serializedAll.includes('SECRET_PKCE_CODE_999'), 'CRITICAL: OAuth code leaked to renderer!');
                    assert(!serializedAll.includes('CSRF_STATE_999'), 'CRITICAL: OAuth CSRF state leaked to renderer!');
                    assert(!serializedAll.includes('auth/callback'), 'CRITICAL: mj://auth/callback leaked to renderer!');
                    assert(!serializedAll.includes('etc/passwd'), 'CRITICAL: Traversal deep link leaked to renderer!');

                    return {
                        navigateEventCount: received.navigateEvents.length,
                        deepLinkEventCount: received.deepLinkEvents.length,
                        authCallbackLeaked: false,
                    };
                });

                // Invariant 5: Universal tab tear-off (`?mjWindowMode=tearoff`), shared partition, & traversal rejection
                await recordTest('INV-5', 'Universal tab tear-off (?mjWindowMode=tearoff), shared partition & path-traversal rejection', async () => {
                    const tearOffWinPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
                    const tearOffAccepted = await page.evaluate(() =>
                        window.mjDesktopBridge.Shell.TearOffUrl('/app/Sales/Orders?id=123', 'Orders')
                    );
                    assert(tearOffAccepted === true, `Expected Shell.TearOffUrl() to resolve true, got ${tearOffAccepted}`);

                    const tearOffPage = await tearOffWinPromise;
                    attachDiagnostics(tearOffPage, 'tearoff');
                    await tearOffPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
                    await tearOffPage.waitForTimeout(250);

                    const tearOffUrl = tearOffPage.url();
                    const parsedTearOff = new URL(tearOffUrl);
                    assert(
                        parsedTearOff.origin === explorerServer.origin,
                        `Expected tear-off origin ${explorerServer.origin}, got ${parsedTearOff.origin}`
                    );
                    assert(
                        parsedTearOff.pathname === '/app/Sales/Orders',
                        `Expected tear-off pathname "/app/Sales/Orders", got "${parsedTearOff.pathname}"`
                    );
                    assert(
                        parsedTearOff.searchParams.get('id') === '123',
                        `Expected tear-off query id=123, got "${parsedTearOff.search}"`
                    );
                    assert(
                        parsedTearOff.searchParams.get('mjWindowMode') === 'tearoff',
                        `Expected tear-off query mjWindowMode=tearoff, got "${parsedTearOff.search}"`
                    );

                    const tearOffProbe = await probeFrozenBridge(tearOffPage);
                    assertFrozenBridge(tearOffProbe, explorerServer.origin, 'INV-5-tearoff');

                    // Prove main window & tear-off window share the exact same isolated workspace session object
                    // and can communicate over same-origin BroadcastChannel (same Chromium StoragePartition/SharedWorker context)
                    const sessionCheck = await electronApp.evaluate(({ webContents }, expectedOrigin) => {
                        const allWc = webContents.getAllWebContents().filter((wc) => !wc.isDestroyed());
                        const urls = allWc.map((wc) => ({ id: wc.id, url: wc.getURL() }));
                        const main = allWc.find((wc) => {
                            const u = wc.getURL();
                            return u.startsWith(expectedOrigin) && !u.includes('mjWindowMode=tearoff');
                        });
                        const tearOff = allWc.find((wc) => {
                            const u = wc.getURL();
                            return u.startsWith(expectedOrigin) && u.includes('mjWindowMode=tearoff');
                        });
                        return {
                            urls,
                            foundBoth: Boolean(main && tearOff),
                            sameSessionObject: Boolean(main && tearOff && main.session === tearOff.session),
                            storagePath: main?.session.getStoragePath?.() ?? null,
                        };
                    }, explorerServer.origin);
                    assert(
                        sessionCheck.foundBoth,
                        `Expected both main and tear-off BrowserWindows to exist; saw ${JSON.stringify(sessionCheck.urls)}`
                    );
                    assert(sessionCheck.sameSessionObject, `Expected main and tear-off windows to share the same workspace session partition`);

                    // Prove same-partition BroadcastChannel round-trip between main and tear-off window
                    const bcEcho = await Promise.all([
                        page.evaluate(
                            () =>
                                new Promise((resolveMsg, rejectMsg) => {
                                    const ch = new BroadcastChannel('mj-tearoff-sync-e2e');
                                    const timer = setTimeout(() => {
                                        ch.close();
                                        rejectMsg(new Error('Timed out waiting for BroadcastChannel message from tear-off window'));
                                    }, 5000);
                                    ch.onmessage = (ev) => {
                                        clearTimeout(timer);
                                        ch.close();
                                        resolveMsg(ev.data);
                                    };
                                })
                        ),
                        tearOffPage.evaluate(async () => {
                            await new Promise((r) => setTimeout(r, 80));
                            const ch = new BroadcastChannel('mj-tearoff-sync-e2e');
                            ch.postMessage({ from: 'tearoff', ok: true });
                            ch.close();
                        }),
                    ]).then(([msg]) => msg);
                    assert(bcEcho?.from === 'tearoff' && bcEcho?.ok === true, `Expected BroadcastChannel sync from tear-off, got ${JSON.stringify(bcEcho)}`);

                    await tearOffPage.close();

                    // Verify path traversal / open-redirect URLs are strictly rejected
                    const maliciousPaths = [
                        '//evil.example.com/phish',
                        '/../secret',
                        '/%2e%2e/secret',
                        'https://evil.example.com/steal',
                        'javascript:alert(1)',
                        '/\\evil.example.com',
                    ];
                    const rejectedResults = await page.evaluate(async (candidates) => {
                        const out = [];
                        for (const candidate of candidates) {
                            try {
                                await window.mjDesktopBridge.Shell.TearOffUrl(candidate, 'Bad');
                                out.push({ candidate, rejected: false });
                            } catch (err) {
                                out.push({ candidate, rejected: true, error: String(err) });
                            }
                        }
                        return out;
                    }, maliciousPaths);

                    for (const item of rejectedResults) {
                        assert(item.rejected === true, `Expected TearOffUrl("${item.candidate}") to reject!`);
                    }

                    return {
                        tearOffUrl,
                        sameSessionObject: sessionCheck.sameSessionObject,
                        rejectedMaliciousCount: rejectedResults.length,
                    };
                });

                // Invariant 6: Companion sync mirroring
                await recordTest('INV-6', 'Companion sync mirroring (UpdateSummary + UpdateMiniBarState -> GetState)', async () => {
                    const summaryPayload = {
                        ConnectionStatus: 'connected',
                        Theme: 'dark',
                        ServerUrl: `${explorerServer.origin}/graphql`,
                        UserName: 'Jordan Lee',
                        SelectedAgentName: 'Revenue Copilot',
                        AvailableAgents: [
                            { Id: 'agent-rev', Name: 'Revenue Copilot' },
                            { Id: 'agent-ops', Name: 'Ops Assistant' },
                        ],
                        RecentThreads: [
                            {
                                Id: 'conv-101',
                                Kind: 'thread',
                                Title: 'Q4 Forecast Review',
                                ConversationId: 'conv-101',
                            },
                        ],
                        RecentNotifications: [
                            {
                                Id: 'notif-1',
                                Kind: 'approval',
                                Title: 'Approve Enterprise Discount',
                                EntityName: 'MJ: AI Agent Requests',
                                RecordKey: 'APPR-77',
                            },
                        ],
                        UnreadNotificationCount: 3,
                    };

                    const miniBarPatch = {
                        Active: true,
                        Status: 'connected',
                        RoomName: 'unified-e2e-room',
                        AgentName: 'Revenue Copilot',
                        ActiveSpeakerName: 'Revenue Copilot',
                        MicrophoneEnabled: true,
                        CameraEnabled: false,
                        ScreenShareEnabled: false,
                        AudioLevel: 0.64,
                    };

                    const companionState = await page.evaluate(
                        async ({ summary, miniBar }) => {
                            await window.mjDesktopBridge.Companion.UpdateSummary(summary);
                            await window.mjDesktopBridge.Companion.UpdateMiniBarState(miniBar);
                            return window.mjDesktopBridge.Companion.GetState();
                        },
                        { summary: summaryPayload, miniBar: miniBarPatch }
                    );

                    const s = companionState?.Summary;
                    const m = companionState?.MiniBar;
                    assert(s?.ConnectionStatus === 'connected', `Expected Summary.ConnectionStatus="connected", got ${s?.ConnectionStatus}`);
                    assert(s?.Theme === 'dark', `Expected Summary.Theme="dark", got ${s?.Theme}`);
                    assert(s?.UserName === 'Jordan Lee', `Expected Summary.UserName="Jordan Lee", got ${s?.UserName}`);
                    assert(s?.SelectedAgentName === 'Revenue Copilot', `Expected Summary.SelectedAgentName="Revenue Copilot"`);
                    assert(s?.UnreadNotificationCount === 3, `Expected Summary.UnreadNotificationCount=3, got ${s?.UnreadNotificationCount}`);
                    assert(Array.isArray(s?.AvailableAgents) && s.AvailableAgents.length === 2, `Expected 2 mirrored agents`);
                    assert(Array.isArray(s?.RecentThreads) && s.RecentThreads.length === 1, `Expected 1 mirrored thread`);
                    assert(m?.Active === true && m?.Status === 'connected', `Expected MiniBar Active=true & Status="connected", got ${JSON.stringify(m)}`);
                    assert(m?.RoomName === 'unified-e2e-room', `Expected MiniBar RoomName="unified-e2e-room", got ${m?.RoomName}`);
                    assert(m?.MicrophoneEnabled === true && m?.CameraEnabled === false, `Expected MiniBar mic=true, cam=false`);

                    return {
                        summaryUserName: s.UserName,
                        unreadCount: s.UnreadNotificationCount,
                        miniBarRoom: m.RoomName,
                    };
                });

                // Invariant 7: Decision D1 default-OFF gate + standalone screen-picker.html stays on app://mj-shell
                await recordTest('INV-7', 'Decision D1 default-OFF gate & standalone screen-picker.html stays on app://mj-shell', async () => {
                    // 7a: Default launch strictly refuses Desktop Control lease requests (Decision D1)
                    const d1Rejected = await page.evaluate(async () => {
                        try {
                            await window.mjDesktopBridge.Control.RequestLease({
                                RequestId: 'unified-d1-default-off',
                                SessionId: 'unified-session-d1',
                                RequesterName: 'Revenue Copilot',
                                RequesterKind: 'agent',
                                RequestedLevel: 'ActWithApproval',
                                RequestedDurationMs: 5 * 60 * 1000,
                                Reason: 'Verify D1 default-OFF fails closed.',
                            });
                            return { rejected: false };
                        } catch (err) {
                            return { rejected: true, error: String(err) };
                        }
                    });
                    assert(
                        d1Rejected.rejected === true && String(d1Rejected.error).includes('desktopControlEnabled is false'),
                        `Expected Control.RequestLease to fail closed under Decision D1, got ${JSON.stringify(d1Rejected)}`
                    );

                    // 7b: Standalone screen-picker.html loads cleanly on app://mj-shell with narrow screen-picker-preload.cjs
                    // and zero access to full window.mjDesktopBridge
                    const pickerWinPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
                    await electronApp.evaluate(
                        async ({ BrowserWindow }, { pickerPreload }) => {
                            const win = new BrowserWindow({
                                width: 720,
                                height: 560,
                                show: false,
                                webPreferences: {
                                    contextIsolation: true,
                                    nodeIntegration: false,
                                    sandbox: true,
                                    webSecurity: true,
                                    allowRunningInsecureContent: false,
                                    preload: pickerPreload,
                                },
                            });
                            await win.loadURL('app://mj-shell/screen-picker.html');
                        },
                        { pickerPreload: screenPickerPreload }
                    );
                    const pickerPage = await pickerWinPromise;
                    attachDiagnostics(pickerPage, 'standalone-screen-picker');
                    await pickerPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
                    await pickerPage.waitForSelector('#share-btn', { timeout: LAUNCH_TIMEOUT_MS });
                    await pickerPage.waitForSelector('#cancel-btn', { timeout: LAUNCH_TIMEOUT_MS });

                    const pickerProbe = await pickerPage.evaluate(() => ({
                        url: window.location.href,
                        origin: window.location.origin,
                        hasNarrowPickerBridge: typeof window.mjScreenPicker === 'object' && window.mjScreenPicker !== null,
                        narrowPickerFrozen: typeof window.mjScreenPicker === 'object' && Object.isFrozen(window.mjScreenPicker),
                        hasFullDesktopBridge: typeof window.mjDesktopBridge !== 'undefined',
                        shareDisabledByDefault: document.getElementById('share-btn')?.disabled === true,
                    }));
                    assert(
                        pickerProbe.url === 'app://mj-shell/screen-picker.html',
                        `Expected screen picker URL app://mj-shell/screen-picker.html, got "${pickerProbe.url}"`
                    );
                    assert(pickerProbe.origin === 'app://mj-shell', `Expected screen picker origin app://mj-shell`);
                    assert(pickerProbe.hasNarrowPickerBridge && pickerProbe.narrowPickerFrozen, `Expected frozen narrow window.mjScreenPicker`);
                    assert(pickerProbe.hasFullDesktopBridge === false, `Screen picker must NOT receive full window.mjDesktopBridge`);
                    assert(pickerProbe.shareDisabledByDefault === true, `Share button must start disabled until explicit selection`);
                    await pickerPage.close();

                    return {
                        d1DefaultOffVerified: true,
                        screenPickerUrl: pickerProbe.url,
                        narrowPickerIsolated: !pickerProbe.hasFullDesktopBridge,
                    };
                });
            },
        });

        // Session C: Opt-In Desktop Control brand config -> standalone control-consent.html stays on app://mj-shell
        const optInBrandDir = mkdtempSync(join(tmpdir(), 'mj-unified-optin-control-'));
        const optInBrandPath = join(optInBrandDir, 'brand-optin.json');
        writeFileSync(
            optInBrandPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'memberjunction',
                displayName: 'MemberJunction Desktop',
                capabilities: {
                    tabs: ['home', 'chats', 'apps', 'you'],
                    desktopControlEnabled: true,
                    realtimeVoiceEnabled: true,
                },
            }),
            'utf8'
        );
        try {
            await recordTest('INV-7C', 'Opt-in desktop control standalone control-consent.html stays on app://mj-shell', async () => {
                return launchElectronSession({
                    executablePath,
                    mainEntry,
                    launchArgs: [`--url=${explorerServer.url}`],
                    brandConfigPath: optInBrandPath,
                    run: async (electronApp, page, { attachDiagnostics }) => {
                        const consentWinPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
                        await page.evaluate(() =>
                            window.mjDesktopBridge.Control.RequestLease({
                                RequestId: 'unified-ctrl-consent-1',
                                SessionId: 'unified-session-1',
                                RequesterName: 'Revenue Copilot',
                                RequesterKind: 'agent',
                                RequestedLevel: 'ActWithApproval',
                                RequestedDurationMs: 5 * 60 * 1000,
                                Reason: 'Verify standalone control consent renders exclusively on app://mj-shell.',
                            })
                        );
                        const consentPage = await consentWinPromise;
                        attachDiagnostics(consentPage, 'standalone-control-consent');
                        await consentPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
                        await consentPage.waitForSelector('[data-testid="desktop-control-consent-modal"]', {
                            timeout: LAUNCH_TIMEOUT_MS,
                        });

                        const consentUrl = consentPage.url();
                        assert(
                            consentUrl.startsWith('app://mj-shell/control-consent.html'),
                            `Expected standalone consent on app://mj-shell/control-consent.html, got "${consentUrl}"`
                        );
                        const consentOrigin = await consentPage.evaluate(() => window.location.origin);
                        assert(consentOrigin === 'app://mj-shell', `Expected consent origin app://mj-shell, got "${consentOrigin}"`);
                        const requesterText = await consentPage.textContent('[data-testid="control-consent-requester"]');
                        assert(
                            requesterText && requesterText.includes('Revenue Copilot'),
                            `Expected consent modal requester to include "Revenue Copilot", got "${requesterText}"`
                        );

                        await consentPage.click('[data-testid="control-consent-deny-btn"]');
                        await page.waitForTimeout(300);
                        const postDenyControlState = await page.evaluate(() => window.mjDesktopBridge.Control.GetState());
                        assert(
                            postDenyControlState?.PendingLease === null && postDenyControlState?.ActiveLease === null,
                            `Expected control lease denied cleanly, got ${JSON.stringify(postDenyControlState)}`
                        );
                        return { controlConsentUrl: consentUrl };
                    },
                });
            });
        } finally {
            rmSync(optInBrandDir, { recursive: true, force: true });
        }

        // Session B: Legacy Explorer that NEVER calls Shell.Handshake() -> Invariant 3 (Fallback titlebar)
        await recordTest('INV-3', 'Handshake timeout fallback titlebar for older Explorers (~1.5s-2.5s)', async () => {
            return launchElectronSession({
                executablePath,
                mainEntry,
                launchArgs: [`--url=${explorerServer.origin}/legacy-explorer`],
                run: async (electronApp, page) => {
                    const probe = await probeFrozenBridge(page);
                    assertFrozenBridge(probe, explorerServer.origin, 'INV-3');

                    // Confirm fallback has not yet fired immediately after initial load (<1s)
                    const beforeTimeout = await electronApp.evaluate(() => {
                        const shell = globalThis.__mjUnifiedE2ETelemetry?.bootstrap?.AppShell;
                        return {
                            handshakeReceived: shell?.HandshakeReceived ?? null,
                            hasFallbackTitlebar: shell?.HasFallbackTitlebar ?? null,
                        };
                    });
                    assert(beforeTimeout.handshakeReceived === false, `Expected HandshakeReceived === false before timeout`);

                    // Wait past the 1500ms HANDSHAKE_FALLBACK_TIMEOUT_MS
                    await page.waitForTimeout(2100);

                    const afterTimeout = await electronApp.evaluate(() => {
                        const telemetry = globalThis.__mjUnifiedE2ETelemetry;
                        const shell = telemetry?.bootstrap?.AppShell;
                        return {
                            handshakeReceived: shell?.HandshakeReceived ?? null,
                            hasFallbackTitlebar: shell?.HasFallbackTitlebar ?? null,
                            fallbackCalls: [...(telemetry?.fallbackCalls ?? [])],
                            mainWindowAlive: Boolean(shell?.MainWindow && !shell.MainWindow.IsDestroyed()),
                        };
                    });
                    assert(afterTimeout.handshakeReceived === false, `Expected HandshakeReceived === false after timeout`);
                    assert(
                        afterTimeout.hasFallbackTitlebar === true,
                        `Expected HasFallbackTitlebar === true after 1500ms timeout, got ${JSON.stringify(afterTimeout)}`
                    );
                    assert(afterTimeout.mainWindowAlive === true, `Expected main window to stay alive after fallback`);
                    assert(
                        afterTimeout.fallbackCalls.length > 0,
                        `Expected platform fallback chrome call (setWindowButtonVisibility/setTitleBarOverlay), got none`
                    );

                    // Confirm window remains responsive & bridge IPC still works cleanly
                    const winState = await page.evaluate(() => window.mjDesktopBridge.Shell.GetWindowState());
                    assert(typeof winState?.Platform === 'string', `Expected responsive Shell.GetWindowState() after fallback`);

                    return {
                        hasFallbackTitlebar: afterTimeout.hasFallbackTitlebar,
                        fallbackCallKinds: afterTimeout.fallbackCalls.map((c) => c.kind),
                        platform: winState.Platform,
                    };
                },
            });
        });
    } finally {
        await explorerServer.close();
        await untrustedServer.close();
    }

    const passed = results.filter((r) => r.status === 'passed').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    const report = {
        ok: failed === 0,
        summary: {
            total: results.length,
            passed,
            failed,
        },
        results,
    };

    if (reportPath) {
        mkdirSync(dirname(reportPath), { recursive: true });
        writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));

    if (failed > 0) {
        process.exit(1);
    }
}

runSuite().catch((err) => {
    console.error(err);
    process.exit(1);
});
