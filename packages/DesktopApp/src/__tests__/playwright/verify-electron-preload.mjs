#!/usr/bin/env node
/**
 * Real Electron 35 E2E verification for `@memberjunction/desktop-app`:
 *
 * Proves end-to-end against real Electron (never mocked):
 *  1. Default launch (`app://mj-shell/index.html`) loads the real bundled Angular 21 L3
 *     desktop renderer, exposes deeply frozen `window.mjDesktopBridge`, completes real IPC
 *     round-trips (`Auth.HasSession`, `Updates.GetSnapshot`, `Shell.GetWindowState`), installs
 *     the native OS application menu (`Menu.getApplicationMenu()`), toggles Light/Dark themes
 *     cleanly, spawns a real secondary tear-off Dashboard window (`#/tearoff/dashboard/:id`),
 *     loads `app://mj-shell/offline.html`, and emits ZERO console errors, ZERO pageerrors,
 *     and ZERO `Electron Security Warning (Insecure Content-Security-Policy)` messages.
 *  2. `--url=http://127.0.0.1:<port>/` exposes deeply frozen `window.mjDesktopBridge` on the
 *     allowlisted local dev origin and denies bridge access inside nested opaque-origin
 *     `sandbox="allow-scripts"` iframes.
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
const artifactsDir = resolve(here, '__artifacts__');
const require = createRequire(import.meta.url);

const PRELOAD_SYNTAX_ERROR_PATTERN = /SyntaxError|Cannot use import statement|Unable to load preload script/i;
const INSECURE_CSP_WARNING_PATTERN = /Insecure Content-Security-Policy|Refused to (execute|load|apply)/i;
const LAUNCH_TIMEOUT_MS = 45_000; // 45s upper bound for Electron + Angular cold start

function parseCliArgs(argv) {
    let screenshotsDir = artifactsDir;
    let reportPath;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--screenshots-dir=')) {
            screenshotsDir = resolve(arg.slice('--screenshots-dir='.length));
        } else if (arg === '--screenshots-dir' && i + 1 < argv.length) {
            screenshotsDir = resolve(argv[++i]);
        } else if (arg.startsWith('--screenshot=')) {
            screenshotsDir = dirname(resolve(arg.slice('--screenshot='.length)));
        } else if (arg.startsWith('--report=')) {
            reportPath = resolve(arg.slice('--report='.length));
        } else if (arg === '--report' && i + 1 < argv.length) {
            reportPath = resolve(argv[++i]);
        }
    }
    return { screenshotsDir, reportPath };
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
        const server = createServer((_req, res) => {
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

function createSilentLauncher(mainEntry, userDataDir, brandConfigPath = undefined) {
    const launcherDir = mkdtempSync(join(tmpdir(), 'mj-desktop-e2e-launcher-'));
    const launcherPath = join(launcherDir, 'silent-main.mjs');
    const mainEntryUrl = pathToFileURL(mainEntry).href;
    const brandConfigLine = brandConfigPath ? `    BrandConfigPath: ${JSON.stringify(brandConfigPath)},\n` : '';
    const launcherSource = `import { createRequire } from 'node:module';
import { StartDesktopElectronApp } from ${JSON.stringify(mainEntryUrl)};

const req = createRequire(import.meta.url);
const electron = req('electron');

if (process.platform === 'darwin' && electron.app?.dock?.hide) {
    electron.app.dock.hide();
}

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
        // Intentional no-op in E2E harness to avoid stealing OS focus.
    }

    setAlwaysOnTop() {
        // Intentional no-op in E2E harness so invisible overlays never block the desktop.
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
${brandConfigLine}}).catch((err) => {
    console.error('[DesktopApp] Fatal E2E Electron startup error:', err);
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
                // Best-effort temp cleanup
            }
        },
    };
}

async function launchAndInspectElectron({ executablePath, mainEntry, launchArgs, brandConfigPath, onAppReady }) {
    const { _electron: electron } = require('@playwright/test');
    const stderrChunks = [];
    const consoleMessages = [];
    const pageErrors = [];
    const userDataDir = mkdtempSync(join(tmpdir(), 'mj-desktop-e2e-userdata-'));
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
        await page.waitForTimeout(600);

        const result = await onAppReady(electronApp, page);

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
        const consoleErrors = consoleMessages
            .filter((m) => m.type === 'error')
            .map((m) => m.text);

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
        launcher.cleanup();
        try {
            rmSync(userDataDir, { recursive: true, force: true });
        } catch {
            // Best-effort temp cleanup
        }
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
        const winState = await bridge.Shell.GetWindowState();
        const allPerms = await bridge.Media.GetAllPermissions();
        const companionState = await bridge.Companion.GetState();
        const controlState = await bridge.Control.GetState();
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
            mediaFrozen: Object.isFrozen(bridge.Media),
            companionFrozen: Object.isFrozen(bridge.Companion),
            controlFrozen: Object.isFrozen(bridge.Control),
            channelsFrozen: Object.isFrozen(bridge.AllowedChannels),
            bridgeVersion: bridge.BridgeVersion,
            platform: bridge.Platform,
            channelCount: bridge.AllowedChannels.length,
            leakedIpcRenderer: 'ipcRenderer' in bridge,
            leakedRequire: typeof window.require !== 'undefined',
            leakedProcess: typeof window.process !== 'undefined',
            ipcAuthHasSession: hasSession,
            ipcUpdateStatus: updateSnapshot?.status ?? null,
            ipcWindowPlatform: winState?.Platform ?? null,
            ipcMediaPermissions: allPerms,
            ipcCompanionHasMiniBar: typeof companionState?.MiniBar === 'object' && companionState.MiniBar !== null,
            ipcControlDefaultOff: controlState?.OverlayState === 'off' && controlState?.ActiveLease === null,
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
        ['mediaFrozen', probe.mediaFrozen],
        ['companionFrozen', probe.companionFrozen],
        ['controlFrozen', probe.controlFrozen],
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
    const { screenshotsDir, reportPath } = parseCliArgs(process.argv.slice(2));
    const mainEntry = resolve(pkgRoot, 'dist', 'main', 'electron-main.js');
    const preloadBundle = resolve(pkgRoot, 'dist', 'preload', 'electron-preload.cjs');
    const rendererIndex = resolve(pkgRoot, 'dist', 'renderer', 'index.html');
    if (!existsSync(mainEntry) || !existsSync(preloadBundle) || !existsSync(rendererIndex)) {
        throw new Error(
            `Missing built artifacts (${mainEntry}, ${preloadBundle}, or ${rendererIndex}). Run \`pnpm run build\` in packages/DesktopApp first.`
        );
    }

    const executablePath = resolveElectronExecutable();
    mkdirSync(screenshotsDir, { recursive: true });

    const bootLightPath = resolve(screenshotsDir, '1a-desktop-boot.png');
    const bootDarkPath = resolve(screenshotsDir, '1a-desktop-dark.png');
    const tearOffPath = resolve(screenshotsDir, '1a-desktop-tearoff.png');
    const offlinePath = resolve(screenshotsDir, '1a-desktop-offline.png');
    const quickSummonPath = resolve(screenshotsDir, '1c-quick-summon.png');
    const trayPopoverPath = resolve(screenshotsDir, '1c-tray-popover.png');
    const miniBarPath = resolve(screenshotsDir, '1c-realtime-minibar.png');
    const scratchpadHudPath = resolve(screenshotsDir, '1c-notetaker-scratchpad-hud.png');
    const screenPickerPath = resolve(screenshotsDir, '1c-screen-picker.png');
    const controlConsentModalPath = resolve(screenshotsDir, '1d-control-consent-modal.png');
    const controlHudActivePath = resolve(screenshotsDir, '1d-control-hud-active.png');
    const controlHudPausedPath = resolve(screenshotsDir, '1d-control-hud-paused.png');
    const controlBorderPath = resolve(screenshotsDir, '1d-control-border-overlay.png');

    // Scenario 1: Default real bundled Angular 21 renderer (app://mj-shell/index.html)
    const angularAppReport = await launchAndInspectElectron({
        executablePath,
        mainEntry,
        launchArgs: [],
        onAppReady: async (electronApp, page) => {
            await page.waitForSelector('[data-testid="desktop-shell-root"]', { timeout: LAUNCH_TIMEOUT_MS });
            await page.waitForSelector('[data-testid="desktop-titlebar"]', { timeout: LAUNCH_TIMEOUT_MS });
            await page.waitForSelector('[data-testid="desktop-connect-shell"]', { timeout: LAUNCH_TIMEOUT_MS });
            await page.waitForSelector('[data-testid="desktop-connect-screen"]', { timeout: LAUNCH_TIMEOUT_MS });

            const bridgeProbe = await probeBridgeInPage(page);
            assertBridgeProbe(bridgeProbe, 'app://mj-shell', 'angular-shell');

            // Verify native OS application menu was installed via Menu.setApplicationMenu(...)
            const menuLabels = await electronApp.evaluate(({ Menu }) => {
                const appMenu = Menu.getApplicationMenu();
                return appMenu ? appMenu.items.map((item) => item.label) : [];
            });
            for (const expectedMenu of ['File', 'Edit', 'View', 'Window', 'Help']) {
                if (!menuLabels.includes(expectedMenu)) {
                    throw new Error(`[angular-shell] Expected native OS menu "${expectedMenu}", got ${JSON.stringify(menuLabels)}`);
                }
            }

            // Ensure Light mode first and capture real Electron 35 screenshot
            const currentTheme = await page.getAttribute('html', 'data-theme');
            if (currentTheme === 'dark') {
                await page.click('[data-testid="desktop-theme-toggle"]');
                await page.waitForTimeout(200);
            }
            const lightTheme = await page.getAttribute('html', 'data-theme');
            if (lightTheme !== 'light') {
                throw new Error(`[angular-shell] Expected light theme, got "${lightTheme}"`);
            }
            await page.screenshot({ path: bootLightPath, animations: 'disabled' });

            // Toggle to Dark mode and verify + capture real screenshot
            await page.click('[data-testid="desktop-theme-toggle"]');
            await page.waitForTimeout(250);
            const darkTheme = await page.getAttribute('html', 'data-theme');
            if (darkTheme !== 'dark') {
                throw new Error(`[angular-shell] Expected theme toggle to set data-theme="dark", got "${darkTheme}"`);
            }
            await page.screenshot({ path: bootDarkPath, animations: 'disabled' });

            // Toggle back to light to prove round-trip
            await page.click('[data-testid="desktop-theme-toggle"]');
            await page.waitForTimeout(150);

            // Prove multi-window Dashboard tear-off spawns a real second BrowserWindow on #/tearoff/dashboard/:id
            const tearOffWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            await page.evaluate(() => window.mjDesktopBridge.Shell.TearOffDashboard('ops-overview'));
            const tearOffPage = await tearOffWindowPromise;
            await tearOffPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            await tearOffPage.waitForSelector('[data-testid="desktop-shell-root"][data-tearoff="true"]', {
                timeout: LAUNCH_TIMEOUT_MS,
            });
            await tearOffPage.waitForSelector('[data-testid="desktop-connect-shell"]', { timeout: LAUNCH_TIMEOUT_MS });
            await tearOffPage.waitForTimeout(300);
            const tearOffUrl = tearOffPage.url();
            if (!tearOffUrl.includes('#/tearoff/dashboard/ops-overview')) {
                throw new Error(`[angular-shell] Expected tear-off URL to contain "#/tearoff/dashboard/ops-overview", got "${tearOffUrl}"`);
            }
            await tearOffPage.screenshot({ path: tearOffPath, animations: 'disabled' });
            await tearOffPage.close();

            // Seed realistic synthetic workspace companion summary for Quick Summon & Tray Popover
            await page.evaluate(() =>
                window.mjDesktopBridge.Companion.UpdateSummary({
                    ConnectionStatus: 'connected',
                    ServerUrl: 'https://api.northstar-ops.example/graphql',
                    UserName: 'Alex Rivera',
                    SelectedAgentName: 'Northstar Ops Assistant',
                    AvailableAgents: [
                        { Id: 'agent-ops', Name: 'Northstar Ops Assistant' },
                        { Id: 'agent-support', Name: 'Contoso Support Specialist' },
                    ],
                    RecentThreads: [
                        {
                            Id: 'thread-q4',
                            Kind: 'thread',
                            Title: 'Q4 Pipeline & Renewal Forecast',
                            Subtitle: 'Updated 4m ago · Northstar Ops Assistant',
                            ConversationId: 'conv-q4',
                        },
                        {
                            Id: 'thread-incident',
                            Kind: 'record',
                            Title: 'Acme Member Hub — Account Health',
                            Subtitle: 'MJ: Accounts · ACCT-402',
                            EntityName: 'MJ: Accounts',
                            RecordKey: 'ACCT-402',
                        },
                    ],
                    RecentNotifications: [
                        {
                            Id: 'notif-appr-1',
                            Kind: 'approval',
                            Title: 'Approval Needed: Q4 Renewal Discount',
                            Subtitle: 'Acme Member Hub · Requested by Alex Rivera',
                            EntityName: 'MJ: Approvals',
                            RecordKey: 'APPR-209',
                        },
                        {
                            Id: 'notif-sync-2',
                            Kind: 'notification',
                            Title: 'Nightly Warehouse Sync Completed',
                            Subtitle: '14,280 records indexed with 0 warnings',
                        },
                    ],
                    UnreadNotificationCount: 2,
                })
            );

            // Helper to attach per-window console/pageerror collectors for companion windows
            const companionDiagnostics = [];
            const attachWindowCollectors = (winPage, label) => {
                winPage.on('console', (msg) => {
                    if (msg.type() === 'error' || INSECURE_CSP_WARNING_PATTERN.test(msg.text())) {
                        companionDiagnostics.push(`[${label}][${msg.type()}] ${msg.text()}`);
                    }
                });
                winPage.on('pageerror', (err) => {
                    companionDiagnostics.push(`[${label}][pageerror] ${String(err)}`);
                });
            };

            // Slice 1C: Quick Summon overlay (`app://mj-shell/quick-summon.html`)
            const qsWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            await page.evaluate(() => window.mjDesktopBridge.Companion.ToggleQuickSummon(false));
            const qsPage = await qsWindowPromise;
            attachWindowCollectors(qsPage, 'quick-summon');
            await qsPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            await qsPage.waitForSelector('[data-testid="desktop-quick-summon"]', { timeout: LAUNCH_TIMEOUT_MS });
            await qsPage.waitForSelector('[data-testid="jump-inbox"]', { timeout: LAUNCH_TIMEOUT_MS });
            await qsPage.waitForTimeout(350);
            const qsProbe = await probeBridgeInPage(qsPage);
            assertBridgeProbe(qsProbe, 'app://mj-shell', 'quick-summon');
            if (!qsPage.url().includes('quick-summon.html')) {
                throw new Error(`[quick-summon] Unexpected URL "${qsPage.url()}"`);
            }
            await qsPage.screenshot({ path: quickSummonPath, animations: 'disabled' });
            await page.evaluate(() => window.mjDesktopBridge.Companion.HideQuickSummon());

            // Slice 1C: Tray / Menu-Bar Popover (`app://mj-shell/tray.html`)
            const trayWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            await page.evaluate(() => window.mjDesktopBridge.Shell.EmitWidgetIntent('TrayShowPopover', {}));
            const trayPage = await trayWindowPromise;
            attachWindowCollectors(trayPage, 'tray-popover');
            await trayPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            await trayPage.waitForSelector('[data-testid="desktop-tray-popover"]', { timeout: LAUNCH_TIMEOUT_MS });
            await trayPage.waitForSelector('[data-testid="tray-inbox-btn"]', { timeout: LAUNCH_TIMEOUT_MS });
            await trayPage.waitForTimeout(350);
            const trayProbe = await probeBridgeInPage(trayPage);
            assertBridgeProbe(trayProbe, 'app://mj-shell', 'tray-popover');
            if (!trayPage.url().includes('tray.html')) {
                throw new Error(`[tray-popover] Unexpected URL "${trayPage.url()}"`);
            }
            await trayPage.screenshot({ path: trayPopoverPath, animations: 'disabled' });
            await page.evaluate(() => window.mjDesktopBridge.Shell.EmitWidgetIntent('TrayHidePopover', {}));

            // Slice 1C: Floating Realtime Mini-Bar (`app://mj-shell/mini-bar.html`)
            const miniBarWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            await page.evaluate(() =>
                window.mjDesktopBridge.Companion.ShowMiniBar({
                    Active: true,
                    Status: 'connected',
                    RoomName: 'northstar-ops-live',
                    AgentName: 'Northstar Ops Assistant',
                    ActiveSpeakerName: 'Northstar Ops Assistant',
                    MicrophoneEnabled: true,
                    CameraEnabled: true,
                    ScreenShareEnabled: false,
                    AudioLevel: 0.78,
                    DesktopControlActive: false,
                    DesktopControlAvailable: true,
                    StartedAtEpochMs: Date.now() - 83_000,
                })
            );
            const miniBarPage = await miniBarWindowPromise;
            attachWindowCollectors(miniBarPage, 'mini-bar');
            await miniBarPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            await miniBarPage.waitForSelector('[data-testid="desktop-realtime-minibar"]', { timeout: LAUNCH_TIMEOUT_MS });
            await miniBarPage.waitForTimeout(350);
            const miniBarProbe = await probeBridgeInPage(miniBarPage);
            assertBridgeProbe(miniBarProbe, 'app://mj-shell', 'mini-bar');
            if (!miniBarPage.url().includes('mini-bar.html')) {
                throw new Error(`[mini-bar] Unexpected URL "${miniBarPage.url()}"`);
            }
            await miniBarPage.screenshot({ path: miniBarPath, animations: 'disabled' });
            // Verify interactive mic mute toggle works over IPC
            await miniBarPage.click('[data-testid="minibar-btn-mic"]');
            await miniBarPage.waitForTimeout(200);
            const micMutedClass = await miniBarPage.getAttribute('[data-testid="minibar-btn-mic"]', 'class');
            if (!micMutedClass || !micMutedClass.includes('is-muted')) {
                throw new Error(`[mini-bar] Expected mic button to toggle muted state, got class="${micMutedClass}"`);
            }
            await page.evaluate(() => window.mjDesktopBridge.Companion.HideMiniBar());

            // Slice 1C: Real desktopCapturer display sources & getDisplayMedia in-app screen picker
            const captureSources = await page.evaluate(() => window.mjDesktopBridge.Media.ListDisplaySources());
            let screenPickerVerified = false;
            if (Array.isArray(captureSources) && captureSources.length > 0) {
                // Trigger real navigator.mediaDevices.getDisplayMedia(...) which invokes session.setDisplayMediaRequestHandler
                const displayMediaPromise = page.evaluate(async () => {
                    try {
                        await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
                        return 'granted';
                    } catch (err) {
                        return `cancelled:${err?.name ?? 'error'}`;
                    }
                });
                await page.waitForSelector('[data-testid="desktop-screen-picker-modal"]', { timeout: 10_000 });
                await page.waitForTimeout(350);
                await page.screenshot({ path: screenPickerPath, animations: 'disabled' });
                await page.click('[data-testid="screen-picker-cancel-btn"]');
                const displayMediaOutcome = await displayMediaPromise;
                if (!String(displayMediaOutcome).startsWith('cancelled:')) {
                    throw new Error(`[screen-picker] Expected cancel to reject getDisplayMedia cleanly, got ${displayMediaOutcome}`);
                }
                screenPickerVerified = true;
            }

            // Slice 1C: Pinned Widget (`app://mj-shell/widget.html#/widget/ops-kpi`) zero 404/CSP
            const widgetWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            await page.evaluate(() =>
                window.mjDesktopBridge.Shell.PinDesktopWidget({
                    PlacementId: 'ops-kpi',
                    ComponentName: 'Metrics.Pipeline',
                    Title: 'Pipeline KPI',
                    SizeClass: 'sm',
                    PinMode: 'floating-hud',
                    Bounds: { X: 80, Y: 80, Width: 320, Height: 200 },
                })
            );
            const widgetPage = await widgetWindowPromise;
            attachWindowCollectors(widgetPage, 'pinned-widget');
            await widgetPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            await widgetPage.waitForSelector('[data-testid="desktop-pinned-widget"]', { timeout: LAUNCH_TIMEOUT_MS });
            const widgetProbe = await probeBridgeInPage(widgetPage);
            assertBridgeProbe(widgetProbe, 'app://mj-shell', 'pinned-widget');
            await page.evaluate(() => window.mjDesktopBridge.Shell.UnpinDesktopWidget('ops-kpi'));

            // Decision D1: Default desktop build strictly disables OS desktop control fail-closed
            const d1Rejection = await page.evaluate(async () => {
                try {
                    await window.mjDesktopBridge.Control.RequestLease({
                        RequestId: 'e2e-d1-default-off',
                        SessionId: 'e2e-d1-session',
                        RequesterName: 'Assistant',
                        RequesterKind: 'agent',
                        RequestedLevel: 'ActWithApproval',
                        Reason: 'Verify D1 default-OFF gate.',
                    });
                    return { rejected: false };
                } catch (err) {
                    return { rejected: true, error: String(err) };
                }
            });
            if (!d1Rejection.rejected || !String(d1Rejection.error).includes('desktopControlEnabled is false')) {
                throw new Error(
                    `[desktop-control-d1] Expected RequestLease to fail closed by default, got ${JSON.stringify(d1Rejection)}`
                );
            }

            // CS2: Real Notetaker IPC & Floating Scratchpad HUD UI round-trip works end-to-end
            const notetakerInitial = await page.evaluate(() => window.mjDesktopBridge.Notetaker.GetState());
            if (notetakerInitial?.Status !== 'idle') {
                throw new Error(`[notetaker] Expected initial Status="idle", got ${JSON.stringify(notetakerInitial)}`);
            }
            const scratchpadWindowPromise = electronApp.waitForEvent('window', { timeout: LAUNCH_TIMEOUT_MS });
            const notetakerHudOpened = await page.evaluate(() => window.mjDesktopBridge.Notetaker.ToggleScratchpadHud());
            if (notetakerHudOpened !== true) {
                throw new Error(`[notetaker] Expected ToggleScratchpadHud() === true, got ${notetakerHudOpened}`);
            }
            const scratchpadPage = await scratchpadWindowPromise;
            attachWindowCollectors(scratchpadPage, 'notetaker-scratchpad-hud');
            await scratchpadPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
            if (!scratchpadPage.url().includes('/widget/notetaker-scratchpad-hud')) {
                throw new Error(`[notetaker] Unexpected Scratchpad HUD URL "${scratchpadPage.url()}"`);
            }
            await scratchpadPage.waitForSelector('[data-testid="notetaker-scratchpad-hud"]', {
                timeout: LAUNCH_TIMEOUT_MS,
            });
            await scratchpadPage.fill('[data-testid="notetaker-scratchpad-input"]', 'Follow up on Q4 schedule');
            await scratchpadPage.click('[data-testid="notetaker-scratchpad-submit"]');
            await scratchpadPage.waitForFunction(
                () =>
                    document
                        .querySelector('[data-testid="notetaker-scratchpad-list"]')
                        ?.textContent?.includes('Follow up on Q4 schedule'),
                null,
                { timeout: LAUNCH_TIMEOUT_MS }
            );
            // Cross-window broadcast check (F-2): adding an anchor from the main window must update the open HUD live
            await page.evaluate(() =>
                window.mjDesktopBridge.Notetaker.AddScratchpadAnchor('Broadcast from main window')
            );
            await scratchpadPage.waitForFunction(
                () =>
                    document
                        .querySelector('[data-testid="notetaker-scratchpad-list"]')
                        ?.textContent?.includes('Broadcast from main window'),
                null,
                { timeout: LAUNCH_TIMEOUT_MS }
            );
            const notetakerAfterAdd = await page.evaluate(() => window.mjDesktopBridge.Notetaker.GetState());
            if (
                notetakerAfterAdd?.AnchorCount !== 2 ||
                !Array.isArray(notetakerAfterAdd?.Anchors) ||
                notetakerAfterAdd.Anchors[0]?.NoteLine !== 'Follow up on Q4 schedule' ||
                notetakerAfterAdd.Anchors[1]?.NoteLine !== 'Broadcast from main window'
            ) {
                throw new Error(
                    `[notetaker] Expected persisted scratchpad anchors in GetState(), got ${JSON.stringify(notetakerAfterAdd)}`
                );
            }
            await scratchpadPage.waitForTimeout(150);
            await scratchpadPage.screenshot({ path: scratchpadHudPath, animations: 'disabled' });
            const notetakerHudClosed = await page.evaluate(() => window.mjDesktopBridge.Notetaker.ToggleScratchpadHud());
            if (notetakerHudClosed !== false) {
                throw new Error(`[notetaker] Expected second ToggleScratchpadHud() === false, got ${notetakerHudClosed}`);
            }

            if (companionDiagnostics.length > 0) {
                throw new Error(`Companion window errors/CSP warnings detected:\n${companionDiagnostics.join('\n')}`);
            }

            // Prove real offline fallback page loads cleanly over app://mj-shell/offline.html
            await page.click('[data-testid="desktop-offline-fallback-btn"]');
            await page.waitForSelector('[data-testid="offline-shell-card"]', { timeout: LAUNCH_TIMEOUT_MS });
            await page.waitForTimeout(250);
            await page.screenshot({ path: offlinePath, animations: 'disabled' });

            return {
                bridgeProbe,
                menuLabels,
                tearOffUrl,
                d1DefaultOffVerified: true,
                notetakerIpcVerified: true,
                companionSurfaces: {
                    quickSummonUrl: qsPage.url(),
                    trayPopoverUrl: trayPage.url(),
                    miniBarUrl: miniBarPage.url(),
                    widgetUrl: widgetPage.url(),
                    captureSourceCount: Array.isArray(captureSources) ? captureSources.length : 0,
                    screenPickerVerified,
                },
                screenshots: {
                    bootLightPath,
                    bootDarkPath,
                    tearOffPath,
                    offlinePath,
                    quickSummonPath,
                    trayPopoverPath,
                    miniBarPath,
                    scratchpadHudPath,
                    ...(screenPickerVerified ? { screenPickerPath } : {}),
                },
            };
        },
    });

    // Scenario 1D (Opt-In): Real Opt-In Agent Desktop Control Consent Modal, Border Overlay & Pause/Stop HUD
    const optInBrandDir = mkdtempSync(join(tmpdir(), 'mj-desktop-e2e-optin-control-'));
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
    let optInControlReport;
    try {
        optInControlReport = await launchAndInspectElectron({
            executablePath,
            mainEntry,
            launchArgs: [],
            brandConfigPath: optInBrandPath,
            onAppReady: async (electronApp, page) => {
                await page.waitForSelector('[data-testid="desktop-shell-root"]', { timeout: LAUNCH_TIMEOUT_MS });
                const controlDiagnostics = [];
                const attachControlCollectors = (winPage, label) => {
                    winPage.on('console', (msg) => {
                        if (msg.type() === 'error' || INSECURE_CSP_WARNING_PATTERN.test(msg.text())) {
                            controlDiagnostics.push(`[${label}][${msg.type()}] ${msg.text()}`);
                        }
                    });
                    winPage.on('pageerror', (err) => {
                        controlDiagnostics.push(`[${label}][pageerror] ${String(err)}`);
                    });
                };

                await page.evaluate(() =>
                    window.mjDesktopBridge.Control.RequestLease({
                        RequestId: 'e2e-ctrl-1',
                        SessionId: 'northstar-support-session',
                        RequesterName: 'Northstar Ops Assistant',
                        RequesterKind: 'agent',
                        RequestedLevel: 'ActWithApproval',
                        RequestedDurationMs: 5 * 60 * 1000,
                        Reason: 'Assist Alex Rivera with configuring Acme Member Hub renewal settings.',
                    })
                );
                await page.waitForSelector('[data-testid="desktop-control-consent-modal"]', { timeout: LAUNCH_TIMEOUT_MS });
                await page.waitForTimeout(300);
                await page.screenshot({ path: controlConsentModalPath, animations: 'disabled' });

                // A reload of the main window shows the request that still waits for an answer again
                await page.reload({ waitUntil: 'load' });
                await page.waitForSelector('[data-testid="desktop-control-consent-modal"]', { timeout: 10_000 });

                const spawnedControlWindows = [];
                const onControlWindow = (win) => {
                    spawnedControlWindows.push(win);
                };
                electronApp.on('window', onControlWindow);
                await page.click('[data-testid="control-consent-allow-btn"]');

                const waitForControlSurface = async (urlSuffix) => {
                    const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
                    while (Date.now() < deadline) {
                        const match = spawnedControlWindows.find((w) => w.url().includes(urlSuffix));
                        if (match) {
                            return match;
                        }
                        await page.waitForTimeout(100);
                    }
                    throw new Error(`[desktop-control] Timed out waiting for real Electron window "${urlSuffix}"`);
                };

                const borderPage = await waitForControlSurface('control-border.html');
                const hudPage = await waitForControlSurface('control-hud.html');
                electronApp.off('window', onControlWindow);

                attachControlCollectors(borderPage, 'control-border');
                attachControlCollectors(hudPage, 'control-hud');
                await borderPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
                await borderPage.waitForSelector('[data-testid="desktop-control-border-overlay"]', { timeout: LAUNCH_TIMEOUT_MS });
                await hudPage.waitForLoadState('load', { timeout: LAUNCH_TIMEOUT_MS });
                await hudPage.waitForSelector('[data-testid="desktop-control-hud"]', { timeout: LAUNCH_TIMEOUT_MS });
                await hudPage.waitForTimeout(350);

                const hudProbe = await probeBridgeInPage(hudPage);
                assertBridgeProbe(hudProbe, 'app://mj-shell', 'control-hud');
                const borderOverlayAttr = await borderPage.getAttribute('[data-testid="desktop-control-border-overlay"]', 'data-overlay-state');
                if (borderOverlayAttr !== 'controlling') {
                    throw new Error(`[control-border] Expected data-overlay-state="controlling", got "${borderOverlayAttr}"`);
                }
                await borderPage.screenshot({ path: controlBorderPath, animations: 'disabled' });
                await hudPage.screenshot({ path: controlHudActivePath, animations: 'disabled' });

                await hudPage.click('[data-testid="control-hud-pause-btn"]');
                await hudPage.waitForSelector('[data-testid="control-hud-resume-btn"]', { timeout: 10_000 });
                await hudPage.waitForTimeout(250);
                const pausedBorderAttr = await borderPage.getAttribute('[data-testid="desktop-control-border-overlay"]', 'data-overlay-state');
                if (pausedBorderAttr !== 'paused') {
                    throw new Error(`[control-border] Expected data-overlay-state="paused", got "${pausedBorderAttr}"`);
                }
                await hudPage.screenshot({ path: controlHudPausedPath, animations: 'disabled' });

                await hudPage.click('[data-testid="control-hud-stop-btn"]');
                await page.waitForTimeout(250);
                const postStopState = await page.evaluate(() => window.mjDesktopBridge.Control.GetState());
                const controlAuditLog = await page.evaluate(() => window.mjDesktopBridge.Control.GetAuditLog());
                if (postStopState?.ActiveLease !== null || postStopState?.OverlayState !== 'off') {
                    throw new Error(`[desktop-control] Expected ActiveLease=null & OverlayState="off" after Stop Now, got ${JSON.stringify(postStopState)}`);
                }
                if (!Array.isArray(controlAuditLog) || controlAuditLog.length < 3) {
                    throw new Error(`[desktop-control] Expected >= 3 audit entries after Request/Approve/Pause/Stop, got ${JSON.stringify(controlAuditLog)}`);
                }
                if (controlDiagnostics.length > 0) {
                    throw new Error(`Control window errors/CSP warnings detected:\n${controlDiagnostics.join('\n')}`);
                }

                return {
                    controlConsentVerified: true,
                    controlBorderUrl: borderPage.url(),
                    controlHudUrl: hudPage.url(),
                    controlAuditCount: controlAuditLog.length,
                    screenshots: {
                        controlConsentModalPath,
                        controlHudActivePath,
                        controlHudPausedPath,
                        controlBorderPath,
                    },
                };
            },
        });
    } finally {
        rmSync(optInBrandDir, { recursive: true, force: true });
    }

    // Scenario 2: --url local dev origin + opaque-origin iframe isolation
    const devServer = await startLocalDevOriginServer();
    let devOriginReport;
    try {
        devOriginReport = await launchAndInspectElectron({
            executablePath,
            mainEntry,
            launchArgs: [`--url=${devServer.url}`],
            onAppReady: async (_electronApp, page) => {
                const bridgeProbe = await probeBridgeInPage(page);
                assertBridgeProbe(bridgeProbe, devServer.origin, 'local-dev-url');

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

    // Scenario 4: White-label branded "More Cheese" Option C boot — zero "MemberJunction" leaks + monogram logo
    const brandedScreenshotPath = resolve(screenshotsDir, 'cs2-branded-morecheese.png');
    const brandedApiServer = await new Promise((resolveServer, rejectServer) => {
        const srv = createServer((req, res) => {
            const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
            const corsHeaders = {
                'Content-Type': 'application/json; charset=utf-8',
                'Access-Control-Allow-Origin': '*',
            };
            if (reqUrl.pathname === '/auth/login-screen') {
                res.writeHead(200, corsHeaders);
                res.end(
                    JSON.stringify({
                        ThemeName: 'More Cheese',
                        DisplayName: 'More Cheese',
                        Design: null,
                        Seeds: { primary: '#D97706', accent: '#1F2937', radius: 10 },
                        Logos: {},
                        AuthProviders: [],
                    })
                );
                return;
            }
            if (reqUrl.pathname === '/client-version-policy') {
                res.writeHead(200, corsHeaders);
                res.end(
                    JSON.stringify({
                        minSupportedVersion: '6.0.0',
                        recommendedVersion: '6.3.0',
                        updateUrl: null,
                        releaseNotesUrl: null,
                        forceUpdate: false,
                        message: null,
                    })
                );
                return;
            }
            res.writeHead(404, corsHeaders);
            res.end(JSON.stringify({ error: 'Not found' }));
        });
        srv.on('error', rejectServer);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolveServer({
                server: srv,
                url: `http://127.0.0.1:${addr.port}`,
            });
        });
    });
    const brandedDir = mkdtempSync(join(tmpdir(), 'mj-desktop-e2e-branded-'));
    const brandedConfigPath = join(brandedDir, 'brand-morecheese.json');
    writeFileSync(
        brandedConfigPath,
        JSON.stringify({
            schemaVersion: '1.0',
            slug: 'more-cheese',
            displayName: 'More Cheese',
            productName: 'More Cheese Desktop',
            api: {
                defaultServerUrl: brandedApiServer.url,
                allowServerSwitching: false,
                authDiscoveryMode: 'catalog',
            },
            identity: {
                urlScheme: 'morecheese',
                associatedDomains: [],
            },
            themeFallback: {
                primary: '#D97706',
                accent: '#1F2937',
                radius: 10,
            },
            logos: {},
            links: {
                docsUrl: 'https://docs.morecheese.example',
                supportUrl: 'https://support.morecheese.example',
            },
            capabilities: {
                tabs: ['home', 'chats', 'apps', 'you'],
                desktopControlEnabled: false,
                realtimeVoiceEnabled: true,
            },
        }),
        'utf8'
    );
    let brandedReport;
    try {
        brandedReport = await launchAndInspectElectron({
            executablePath,
            mainEntry,
            launchArgs: [],
            brandConfigPath: brandedConfigPath,
            onAppReady: async (electronApp, page) => {
                await page.waitForSelector('[data-testid="desktop-connect-screen"]', { timeout: LAUNCH_TIMEOUT_MS });
                await page.waitForSelector('[data-testid="brand-monogram-logo"]', { timeout: LAUNCH_TIMEOUT_MS });
                await page.waitForTimeout(300);

                const brandedCheck = await page.evaluate(() => ({
                    title: document.title,
                    bodyText: document.body.innerText,
                    monogramText: document.querySelector('[data-testid="brand-monogram-logo"]')?.textContent?.trim() ?? '',
                    hasBowtieSvg: document.querySelector('.mj-bowtie-logo') !== null,
                }));
                if (!brandedCheck.bodyText.includes('More Cheese')) {
                    throw new Error(`[branded] Expected "More Cheese" in Connect screen, got: ${brandedCheck.bodyText.slice(0, 300)}`);
                }
                if (/MemberJunction/i.test(brandedCheck.bodyText) || /MemberJunction/i.test(brandedCheck.title)) {
                    throw new Error(`[branded] Hardcoded "MemberJunction" leaked on branded Connect screen (title="${brandedCheck.title}")`);
                }
                if (brandedCheck.monogramText !== 'MC' || brandedCheck.hasBowtieSvg) {
                    throw new Error(`[branded] Expected monogram "MC" without MJ bowtie SVG, got ${JSON.stringify(brandedCheck)}`);
                }

                // Verify Help menu item uses branded displayName
                const helpLabels = await electronApp.evaluate(({ Menu }) => {
                    const appMenu = Menu.getApplicationMenu();
                    const helpMenu = appMenu?.items.find((item) => item.label === 'Help');
                    return helpMenu?.submenu ? helpMenu.submenu.items.map((i) => i.label) : [];
                });
                if (!helpLabels.includes('More Cheese Documentation') || helpLabels.some((l) => /MemberJunction/i.test(l))) {
                    throw new Error(`[branded] Expected branded Help menu without MemberJunction leak, got ${JSON.stringify(helpLabels)}`);
                }

                await page.screenshot({ path: brandedScreenshotPath, animations: 'disabled' });

                // Navigate to offline.html and verify zero MemberJunction leaks there too
                await page.goto('app://mj-shell/offline.html', { waitUntil: 'load', timeout: LAUNCH_TIMEOUT_MS });
                await page.waitForTimeout(250);
                const offlineBrandCheck = await page.evaluate(() => ({
                    title: document.title,
                    bodyText: document.body.innerText,
                }));
                if (!offlineBrandCheck.bodyText.includes('More Cheese') || /MemberJunction/i.test(offlineBrandCheck.bodyText) || /MemberJunction/i.test(offlineBrandCheck.title)) {
                    throw new Error(`[branded-offline] Unexpected offline screen branding: ${JSON.stringify(offlineBrandCheck)}`);
                }

                return {
                    brandedVerified: true,
                    monogramText: brandedCheck.monogramText,
                    helpLabels,
                    brandedScreenshotPath,
                };
            },
        });
    } finally {
        rmSync(brandedDir, { recursive: true, force: true });
        await new Promise((res) => brandedApiServer.server.close(res));
    }

    const report = {
        ok: true,
        angularShell: angularAppReport,
        optInControl: optInControlReport,
        brandedMoreCheese: brandedReport,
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
