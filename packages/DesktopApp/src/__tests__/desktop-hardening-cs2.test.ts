import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '@memberjunction/interactive-component-types';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { DesktopControlHostManager } from '../control/desktop-control-host-manager.js';
import type { INativeDesktopInputBackend } from '../control/desktop-control-contracts.js';
import { DesktopAppShell } from '../main/desktop-app-shell.js';
import { DesktopRealtimeMiniBarController } from '../main/desktop-companion-windows.js';
import { BuildExcludedCaptureWindowTitles } from '../main/desktop-media-permissions.js';
import { BuildDesktopApplicationMenuTemplate } from '../main/desktop-menu.js';
import {
    DEFAULT_DESKTOP_CONTROL_ENABLED,
    IsDesktopControlEnabled,
} from '../main/desktop-runtime-policy.js';
import { DesktopStandaloneConsentController } from '../main/desktop-standalone-consent.js';
import {
    CreateDefaultLocalAssetProtocolHandler,
    StartDesktopElectronApp,
    type RawElectronBrowserWindow,
    type RawElectronMainModule,
} from '../main/electron-main.js';
import { RegisterDesktopIpcHandlers } from '../main/ipc-router.js';
import { DesktopNotetakerController } from '../main/notetaker-capture-controller.js';
import {
    DesktopDeepLinkRouter,
    DesktopNotificationManager,
    ExtractMjDeepLinkFromArgv,
    ParseMjDeepLink,
} from '../main/notifications-and-deeplinks.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import {
    DESKTOP_IPC_CHANNELS,
    ParsePreloadAllowDevAuth,
    PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX,
    ShouldAllowDesktopDevAuth,
} from '../preload/desktop-preload-bridge.js';
import { DesktopBrandLogoComponent } from '../../renderer-app/app/desktop-brand-logo.component.js';
import {
    FakeApplicationMenuHost,
    FakeBrowserWindowFactory,
    FakeElectronAppHost,
    FakeGlobalShortcutHost,
    FakeIpcMainHost,
    FakeNotificationFactory,
    FakeProtocolHost,
    FakeScreenHost,
    FakeShellExternalHost,
    FakeTrayHost,
} from './test-fakes.js';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..', '..');

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            rmSync(dir, { recursive: true, force: true });
        }
    }
});

function createMoreCheeseBrandFixture(options: { readonly DesktopControlEnabled?: boolean } = {}): {
    readonly RootDir: string;
    readonly StampedPath: string;
} {
    const rootDir = mkdtempSync(join(tmpdir(), 'mj-desktop-cs2-morecheese-'));
    tempDirs.push(rootDir);
    const stampedPath = join(rootDir, 'brand-stamped.json');
    writeFileSync(
        stampedPath,
        JSON.stringify(
            {
                schemaVersion: '1.0',
                slug: 'more-cheese-icf',
                displayName: 'More Cheese',
                productName: 'More Cheese Desktop',
                distributionTier: 'client-store',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['app.morecheese.example'],
                    desktop: {
                        appId: 'org.morecheese.desktop',
                        productName: 'More Cheese',
                        executableName: 'more-cheese',
                        linuxDesktopName: 'More Cheese',
                        protocolScheme: 'morecheese',
                        maintainer: 'More Cheese Engineering <ops@morecheese.example>',
                    },
                },
                themeFallback: {
                    primary: '#C47D0E',
                    accent: '#3B2814',
                },
                capabilities: {
                    tabs: ['home', 'chats', 'apps', 'you'],
                    ...(options.DesktopControlEnabled !== undefined
                        ? { desktopControlEnabled: options.DesktopControlEnabled }
                        : {}),
                    realtimeVoiceEnabled: true,
                },
                links: {
                    homepageUrl: 'https://morecheese.example',
                    docsUrl: 'https://docs.morecheese.example',
                    supportUrl: 'https://support.morecheese.example',
                    privacyPolicyUrl: 'https://morecheese.example/privacy',
                },
                updates: {
                    desktopFeedUrl: 'https://updates.morecheese.example/desktop',
                    desktopChannel: 'stable',
                },
                openApps: [],
            },
            null,
            2
        ),
        'utf8'
    );
    return { RootDir: rootDir, StampedPath: stampedPath };
}

function createStubInputBackend(): INativeDesktopInputBackend {
    return {
        Platform: 'darwin',
        CheckAccessibilityPermission: async () => true,
        RequestAccessibilityPermission: async () => true,
        GetCursorPosition: async () => ({ X: 100, Y: 100 }),
        GetActiveWindowInfo: async () => ({
            AppName: 'Notes',
            BundleId: 'com.apple.Notes',
            WindowTitle: 'Draft',
        }),
        CaptureScreenSnapshot: async () => 'iVBORw0KGgo=',
        GetAccessibilityTree: async () => null,
        MoveMouse: async () => undefined,
        Click: async () => undefined,
        DoubleClick: async () => undefined,
        Drag: async () => undefined,
        Scroll: async () => undefined,
        TypeText: async () => undefined,
        KeyPress: async () => undefined,
    };
}

function createRawElectronMock(
    userDataDir: string,
    options: { readonly IsPackaged?: boolean } = {}
): {
    readonly ElectronMod: RawElectronMainModule;
    readonly OpenedExternalUrls: string[];
    readonly CreatedWindowOptions: Array<Record<string, unknown>>;
    readonly SentMessages: Array<{ readonly Channel: string; readonly Payload?: JsonValue }>;
    readonly TrayTooltips: string[];
    readonly TrayMenus: Array<readonly Record<string, unknown>[]>;
    readonly AppMenus: Array<readonly Record<string, unknown>[]>;
} {
    const openedExternalUrls: string[] = [];
    const createdWindowOptions: Array<Record<string, unknown>> = [];
    const sentMessages: Array<{ readonly Channel: string; readonly Payload?: JsonValue }> = [];
    const trayTooltips: string[] = [];
    const trayMenus: Array<readonly Record<string, unknown>[]> = [];
    const appMenus: Array<readonly Record<string, unknown>[]> = [];
    let nextWindowId = 1;

    class MockRawWindow implements RawElectronBrowserWindow {
        public readonly id = nextWindowId++;
        public readonly webContents = {
            send: (channel: string, payload?: JsonValue) => {
                sentMessages.push({ Channel: channel, Payload: payload });
            },
            capturePage: async () => ({ toPNG: () => Uint8Array.from([137, 80, 78, 71]) }),
            setWindowOpenHandler: () => undefined,
            on: () => undefined,
        };
        private destroyed = false;
        private visible = true;
        constructor(opts: object) {
            createdWindowOptions.push(opts as Record<string, unknown>);
        }
        public async loadURL(): Promise<void> {}
        public show(): void { this.visible = true; }
        public hide(): void { this.visible = false; }
        public focus(): void {}
        public close(): void { this.destroyed = true; }
        public destroy(): void { this.destroyed = true; }
        public isDestroyed(): boolean { return this.destroyed; }
        public isVisible(): boolean { return this.visible; }
        public getBounds() { return { x: 0, y: 0, width: 1280, height: 820 }; }
        public setBounds(): void {}
        public setAlwaysOnTop(): void {}
        public on(): void {}
    }

    const display = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 24, width: 1920, height: 1056 },
        scaleFactor: 2,
    };

    const electronMod: RawElectronMainModule = {
        App: {
            getVersion: () => '6.3.0',
            getPath: () => userDataDir,
            isPackaged: options.IsPackaged === true,
            getLocale: () => 'en-US',
            setAsDefaultProtocolClient: () => true,
            requestSingleInstanceLock: () => true,
            quit: () => undefined,
            relaunch: () => undefined,
            whenReady: async () => undefined,
            on: () => undefined,
        },
        BrowserWindow: MockRawWindow,
        Screen: {
            getAllDisplays: () => [display],
            getPrimaryDisplay: () => display,
            getDisplayMatching: () => display,
        },
        Protocol: {
            registerSchemesAsPrivileged: () => undefined,
            handle: () => undefined,
        },
        SafeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (t) => Buffer.from(t, 'utf8'),
            decryptString: (b) => Buffer.from(b).toString('utf8'),
        },
        GlobalShortcut: {
            register: () => true,
            unregister: () => undefined,
            unregisterAll: () => undefined,
            isRegistered: () => false,
        },
        Tray: class MockTray {
            public setToolTip(text: string): void { trayTooltips.push(text); }
            public setTitle(): void {}
            public setContextMenu(menu: object): void {
                const tpl = Reflect.get(menu, 'template');
                if (Array.isArray(tpl)) {
                    trayMenus.push(tpl as readonly Record<string, unknown>[]);
                }
            }
            public getBounds() { return { x: 10, y: 10, width: 22, height: 22 }; }
            public on(): void {}
            public destroy(): void {}
        },
        Menu: {
            buildFromTemplate: (template) => ({ template }),
            setApplicationMenu: (menu) => {
                if (menu) {
                    const tpl = Reflect.get(menu, 'template');
                    if (Array.isArray(tpl)) {
                        appMenus.push(tpl as readonly Record<string, unknown>[]);
                    }
                }
            },
        },
        NativeImage: {
            createEmpty: () => ({}),
        },
        Notification: class MockNotification {
            public static isSupported(): boolean { return true; }
            public show(): void {}
            public close(): void {}
            public on(): void {}
        },
        IpcMain: {
            handle: () => undefined,
            removeHandler: () => undefined,
            on: () => undefined,
        },
        Shell: {
            openExternal: async (url: string) => {
                openedExternalUrls.push(url);
            },
        },
        SystemPreferences: {
            getMediaAccessStatus: () => 'granted',
            askForMediaAccess: async () => true,
            isTrustedAccessibilityClient: () => true,
        },
    };

    return {
        ElectronMod: electronMod,
        OpenedExternalUrls: openedExternalUrls,
        CreatedWindowOptions: createdWindowOptions,
        SentMessages: sentMessages,
        TrayTooltips: trayTooltips,
        TrayMenus: trayMenus,
        AppMenus: appMenus,
    };
}

describe('CS2: Desktop Option C Hardening, D1 Default-OFF Gate, Zero-Leak Branding, Notetaker & Inbox', () => {
    it('enforces Decision D1 default-OFF gate across runtime policy, ControlHostManager, IPC router, MiniBar, and split macOS entitlements', async () => {
        expect(DEFAULT_DESKTOP_CONTROL_ENABLED).toBe(false);
        expect(IsDesktopControlEnabled(null)).toBe(false);
        expect(IsDesktopControlEnabled(undefined)).toBe(false);
        expect(IsDesktopControlEnabled({})).toBe(false);
        expect(IsDesktopControlEnabled({ desktopControlEnabled: false })).toBe(false);
        expect(IsDesktopControlEnabled({ desktopControlEnabled: true })).toBe(true);

        // Split macOS entitlements verification
        const safePlistPath = join(pkgRoot, 'build', 'entitlements.mac.plist');
        const optInPlistPath = join(pkgRoot, 'build', 'entitlements.mac.desktop-control.plist');
        expect(existsSync(safePlistPath)).toBe(true);
        expect(existsSync(optInPlistPath)).toBe(true);

        const safePlist = readFileSync(safePlistPath, 'utf8');
        const optInPlist = readFileSync(optInPlistPath, 'utf8');
        expect(safePlist).not.toContain('com.apple.security.automation.apple-events');
        expect(optInPlist).toContain('com.apple.security.automation.apple-events');

        // electron-builder.config.mjs selects safe entitlements by default and desktop-control entitlements ONLY when opted in
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const builderMod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, unknown>,
                env?: Record<string, string | undefined>
            ) => {
                mac: {
                    entitlements: string;
                    extendInfo: Record<string, string | undefined>;
                };
            };
        };

        const defaultCfg = builderMod.BuildElectronBuilderConfig({}, {});
        expect(defaultCfg.mac.entitlements).toMatch(/entitlements\.mac\.plist$/);
        expect(defaultCfg.mac.extendInfo.NSAppleEventsUsageDescription).toBeUndefined();

        const brandDefaultOff = createMoreCheeseBrandFixture();
        const brandOffCfg = builderMod.BuildElectronBuilderConfig({}, { MJ_BRAND_CONFIG: brandDefaultOff.StampedPath });
        expect(brandOffCfg.mac.entitlements).toMatch(/entitlements\.mac\.plist$/);
        expect(brandOffCfg.mac.extendInfo.NSAppleEventsUsageDescription).toBeUndefined();

        const brandOptIn = createMoreCheeseBrandFixture({ DesktopControlEnabled: true });
        const brandOnCfg = builderMod.BuildElectronBuilderConfig({}, { MJ_BRAND_CONFIG: brandOptIn.StampedPath });
        expect(brandOnCfg.mac.entitlements).toMatch(/entitlements\.mac\.desktop-control\.plist$/);
        expect(brandOnCfg.mac.extendInfo.NSAppleEventsUsageDescription).toContain('More Cheese');

        // DesktopControlHostManager defaults to OFF and refuses leases & runtime policy escalation
        const defaultOffManager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: createStubInputBackend(),
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
        });
        try {
            expect(defaultOffManager.DesktopControlEnabled).toBe(false);
            expect(defaultOffManager.GetStateSnapshot().MdmDesktopControlPermitted).toBe(false);
            expect(defaultOffManager.GetStateSnapshot().MdmPermissionCeiling).toBe('Disabled');

            const deniedLease = await defaultOffManager.RequestControlLease({
                RequestId: 'd1-req-1',
                SessionId: 'd1-sess-1',
                RequesterName: 'Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActWithApproval',
            });
            expect(deniedLease.Status).toBe('denied');

            await defaultOffManager.UpdateManagedPolicy({ AllowDesktopControl: true });
            expect(defaultOffManager.GetStateSnapshot().MdmDesktopControlPermitted).toBe(false);
        } finally {
            defaultOffManager.Dispose();
        }

        // DesktopRealtimeMiniBarController defaults to DesktopControlAvailable: false
        const defaultMiniBar = new DesktopRealtimeMiniBarController({
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
        });
        expect(defaultMiniBar.CurrentState.DesktopControlAvailable).toBe(false);
        const afterToggle = await defaultMiniBar.DispatchAction('toggle-desktop-control');
        expect(afterToggle.DesktopControlActive).toBe(false);
        defaultMiniBar.Dispose();

        // RegisterDesktopIpcHandlers defaults to OFF when DesktopControlEnabled is omitted
        const ipcMain = new FakeIpcMainHost();
        const router = RegisterDesktopIpcHandlers({
            IpcMain: ipcMain,
            AppShell: { MainWindow: null, ActiveWorkspaceOrigin: null } as never,
            AuthAdapter: {} as never,
            UpdateAdapter: { Subscribe: () => () => undefined } as never,
            NotificationManager: { UnreadBadgeCount: 0 } as never,
            DeepLinkRouter: { ProtocolScheme: 'mj' } as never,
            TrayController: {} as never,
            PinnedWidgetsManager: {} as never,
            ControlManager: defaultOffManager,
        });
        try {
            await expect(
                router.InvokeChannel(DESKTOP_IPC_CHANNELS.ControlRequestLease, {
                    RequestId: 'r-d1',
                    SessionId: 's-d1',
                    RequesterName: 'Agent',
                    RequesterKind: 'agent',
                    RequestedLevel: 'ActWithApproval',
                })
            ).rejects.toThrow(/desktopControlEnabled is false/);
            expect(await router.InvokeChannel(DESKTOP_IPC_CHANNELS.ControlCheckAccessibility)).toBe(false);
        } finally {
            router.Dispose();
        }
    });

    it('eliminates MemberJunction leaks on a branded More Cheese config across tray, menu, offline, window titles, notetaker, brand logo, packaging, and packaged dev-auth gating', async () => {
        const fixture = createMoreCheeseBrandFixture();
        const userDataDir = join(fixture.RootDir, 'userdata');
        const harness = createRawElectronMock(userDataDir, { IsPackaged: true });

        // 1. Static offline.html & renderer-app/index.html carry zero hardcoded "MemberJunction"
        const offlineHtml = readFileSync(join(pkgRoot, 'src', 'renderer', 'offline.html'), 'utf8');
        const rendererIndexHtml = readFileSync(join(pkgRoot, 'renderer-app', 'index.html'), 'utf8');
        expect(offlineHtml).not.toMatch(/MemberJunction/i);
        expect(rendererIndexHtml).not.toMatch(/MemberJunction/i);

        // 2. offline.js dynamically hydrates "More Cheese" from app://mj-shell/brand-config.json
        const offlineJs = readFileSync(join(pkgRoot, 'src', 'renderer', 'offline.js'), 'utf8');
        const brandTitleEl = { textContent: 'Desktop Workspace' };
        const headingEl = { textContent: 'Cannot reach your server' };
        const diagnosticsEl = { textContent: '' };
        const styleProps = new Map<string, string>();
        const fakeDocument = {
            title: 'Offline — Workspace Unavailable',
            documentElement: {
                getAttribute: () => 'light',
                setAttribute: () => undefined,
                style: { setProperty: (k: string, v: string) => styleProps.set(k, v) },
            },
            getElementById: (id: string) => {
                if (id === 'offline-brand-title') return brandTitleEl;
                if (id === 'offline-heading') return headingEl;
                if (id === 'offline-diagnostics') return diagnosticsEl;
                return { addEventListener: () => undefined };
            },
        };
        const sandbox = {
            document: fakeDocument,
            window: {
                location: { search: '', href: 'app://mj-shell/offline.html', reload: () => undefined },
                matchMedia: () => ({ matches: false }),
                addEventListener: () => undefined,
            },
            navigator: { onLine: true },
            URL,
            URLSearchParams,
            fetch: async () => ({
                ok: true,
                json: async () => ({
                    displayName: 'More Cheese',
                    themeFallback: { primary: '#C47D0E' },
                }),
            }),
        };
        vm.runInNewContext(offlineJs, sandbox);
        await new Promise((r) => setTimeout(r, 10));
        expect(fakeDocument.title).toBe('More Cheese — Offline');
        expect(brandTitleEl.textContent).toBe('More Cheese');
        expect(headingEl.textContent).toBe('Cannot reach your More Cheese server');
        expect(diagnosticsEl.textContent).toContain('More Cheese server unreachable');
        expect(diagnosticsEl.textContent).not.toMatch(/MemberJunction|MJAPI/i);
        expect(styleProps.get('--mj-brand-primary')).toBe('#C47D0E');

        // 3. Companion surface HTML documents served via app://mj-shell carry branded titles & zero MemberJunction
        const protocolHandler = await CreateDefaultLocalAssetProtocolHandler({
            BrandConfigPath: fixture.StampedPath,
            AllowDevAuth: false,
        });
        for (const doc of [
            'quick-summon.html',
            'tray.html',
            'mini-bar.html',
            'widget.html',
            'control-border.html',
            'control-hud.html',
            'control-consent.html',
        ]) {
            const res = await protocolHandler.HandleRequest({ Url: `app://mj-shell/${doc}`, Method: 'GET' });
            const html = new TextDecoder().decode(res.Body);
            const titleMatch = /<title>([^<]+)<\/title>/i.exec(html);
            expect(titleMatch?.[1], `Expected branded title in ${doc}`).toContain('More Cheese');
            expect(titleMatch?.[1], `Expected zero MemberJunction in ${doc}`).not.toMatch(/MemberJunction/i);
        }
        const brandConfigRes = await protocolHandler.HandleRequest({
            Url: 'app://mj-shell/brand-config.json',
            Method: 'GET',
        });
        const servedBrandJson = JSON.parse(new TextDecoder().decode(brandConfigRes.Body)) as {
            displayName: string;
            allowDevAuth?: boolean;
        };
        expect(servedBrandJson.displayName).toBe('More Cheese');
        expect(servedBrandJson.allowDevAuth).toBe(false);

        // 4. DesktopMenu, Tray, Standalone Consent, ControlHostManager, Notetaker, Exclusion titles
        const menuTemplate = BuildDesktopApplicationMenuTemplate({
            Platform: 'darwin',
            AppName: 'More Cheese',
            OnNewWindow: () => undefined,
            OnQuickSummon: () => undefined,
            OnNavigateRoute: () => undefined,
            OnTearOffActiveDashboard: () => undefined,
            OnCheckForUpdates: () => undefined,
            OnOpenDocs: () => undefined,
        });
        expect(JSON.stringify(menuTemplate)).not.toMatch(/MemberJunction/i);
        const helpMenu = menuTemplate.find((m) => m.Id === 'menu-help');
        expect(helpMenu?.Submenu?.find((i) => i.Id === 'help-docs')?.Label).toBe('More Cheese Documentation');

        const excluded = BuildExcludedCaptureWindowTitles('More Cheese');
        expect(excluded).toContain('More Cheese Quick Chat & Voice');
        expect(excluded).toContain('More Cheese Tray');
        expect(excluded).toContain('More Cheese Realtime Mini-Bar');
        expect(excluded).toContain('More Cheese Desktop Control Indicator');
        expect(excluded).toContain('More Cheese Desktop Control HUD');

        const consentWinFactory = new FakeBrowserWindowFactory();
        const consentCtrl = new DesktopStandaloneConsentController({
            WindowFactory: consentWinFactory,
            ScreenHost: new FakeScreenHost(),
            PreloadScriptPath: '/tmp/preload.cjs',
            AppName: 'More Cheese',
            DenyPending: () => undefined,
        });
        await consentCtrl.Present({
            LeaseId: 'lease-mc',
            RequestId: 'req-mc',
            SessionId: 'sess-mc',
            RequesterName: 'Cheese Assistant',
            RequesterKind: 'agent',
            RequestedLevel: 'ActWithApproval',
            EffectiveLevel: 'ActWithApproval',
            RequestedDurationMs: 60_000,
            ApprovedDurationMs: 0,
            Status: 'pending',
            CreatedAtEpochMs: Date.now(),
        });
        expect(consentWinFactory.CreatedWindows[0]?.Options.Title).toBe('More Cheese Desktop Control Request');
        consentCtrl.Dispose();

        // 5. DesktopBrandLogoComponent renders monogram for custom brand without remote logos (never MJ bowtie)
        const brandLogo = new DesktopBrandLogoComponent();
        brandLogo.DisplayName = 'More Cheese';
        brandLogo.BrandSlug = 'more-cheese-icf';
        brandLogo.Logos = {};
        expect(brandLogo.ActiveLogoUrl).toBeNull();
        expect(brandLogo.IsCustomBrand).toBe(true);
        expect(brandLogo.BrandMonogram).toBe('MC');

        const defaultLogo = new DesktopBrandLogoComponent();
        defaultLogo.DisplayName = 'MemberJunction Desktop';
        defaultLogo.BrandSlug = 'memberjunction';
        defaultLogo.Logos = {};
        expect(defaultLogo.IsCustomBrand).toBe(false);

        // 6. Production auth gating helper & preload parsing
        expect(ShouldAllowDesktopDevAuth(false, {})).toBe(true);
        expect(ShouldAllowDesktopDevAuth(true, {})).toBe(false);
        expect(ShouldAllowDesktopDevAuth(true, { MJ_DESKTOP_ALLOW_DEV_AUTH: '1' })).toBe(true);
        expect(ParsePreloadAllowDevAuth([])).toBe(false);
        expect(ParsePreloadAllowDevAuth([`${PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX}0`])).toBe(false);
        expect(ParsePreloadAllowDevAuth([`${PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX}1`])).toBe(true);

        const connectSource = readFileSync(
            join(pkgRoot, 'renderer-app', 'app', 'desktop-connect-screen.component.ts'),
            'utf8'
        );
        expect(connectSource).toContain('@if (State.AllowDevAuth)');
        expect(connectSource).toContain('desktop-local-dev-auth-section');
        expect(connectSource).toContain('desktop-direct-bearer-section');

        // 7. Full packaged StartDesktopElectronApp on More Cheese brand
        const booted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: harness.ElectronMod,
            UserDataDir: userDataDir,
        });
        try {
            // Tray tooltip & menu items carry More Cheese, zero MemberJunction
            expect(harness.TrayTooltips[0]).toBe('More Cheese');
            const trayLabels = (harness.TrayMenus[0] ?? []).map((i) => String(i['label'] ?? ''));
            expect(trayLabels).toContain('Open More Cheese Window');
            expect(trayLabels).toContain('Quit More Cheese');
            expect(trayLabels).toContain('Open Inbox');
            expect(trayLabels.join(' ')).not.toMatch(/MemberJunction/i);

            // Packaged app passes --mj-allow-dev-auth=0 to app://mj-shell window
            const mainWebPrefs = harness.CreatedWindowOptions[0]?.['webPreferences'] as {
                additionalArguments?: string[];
            };
            expect(mainWebPrefs?.additionalArguments).toContain(`${PRELOAD_ALLOW_DEV_AUTH_ARG_PREFIX}0`);

            // Help -> Documentation opens brand docsUrl instead of docs.memberjunction.org
            const helpSubmenu = (harness.AppMenus[0] ?? []).find((m) => m['id'] === 'menu-help')?.[
                'submenu'
            ] as Array<Record<string, unknown>> | undefined;
            const docsItem = helpSubmenu?.find((i) => i['id'] === 'help-docs');
            expect(docsItem?.['label']).toBe('More Cheese Documentation');
            const docsClick = docsItem?.['click'];
            if (typeof docsClick === 'function') {
                docsClick();
            }
            await Promise.resolve();
            expect(harness.OpenedExternalUrls).toContain('https://docs.morecheese.example');
            expect(harness.OpenedExternalUrls).not.toContain('https://docs.memberjunction.org');
        } finally {
            booted.Dispose();
        }

        // 8. prepare-package.mjs honors identity.desktop.maintainer & links.homepageUrl
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            PrepareDesktopPackageStage: (opts: {
                pkgRoot?: string;
                stageDir?: string;
                brandConfigPath?: string;
                env?: Record<string, string | undefined>;
            }) => { runtimePackageJson: Record<string, unknown> };
        };
        const stageDir = join(fixture.RootDir, '.package-stage');
        const staged = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir,
            brandConfigPath: fixture.StampedPath,
            env: {},
        });
        expect(staged.runtimePackageJson['name']).toBe('more-cheese-icf');
        expect(staged.runtimePackageJson['author']).toBe('More Cheese Engineering <ops@morecheese.example>');
        expect(staged.runtimePackageJson['homepage']).toBe('https://morecheese.example');
        expect(String(staged.runtimePackageJson['description'])).toContain('More Cheese');
        expect(String(staged.runtimePackageJson['description'])).not.toMatch(/MemberJunction/i);
    });

    it('wires DesktopNotetakerController in electron-main & ipc-router for end-to-end Notetaker IPC round-trips', async () => {
        const fixture = createMoreCheeseBrandFixture();
        const userDataDir = join(fixture.RootDir, 'userdata-nt');
        const harness = createRawElectronMock(userDataDir);

        const booted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: harness.ElectronMod,
            UserDataDir: userDataDir,
        });
        try {
            expect(booted.NotetakerController).toBeDefined();

            const initialState = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(initialState['Status']).toBe('idle');
            expect(initialState['ScratchpadHudVisible']).toBe(false);

            // Toggle Scratchpad HUD works end-to-end (no "NotetakerController is not configured" error) and emits state change
            const hudVisible = await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud
            );
            expect(hudVisible).toBe(true);
            const stateChangedEvents = harness.SentMessages.filter(
                (m) => m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            );
            expect(stateChangedEvents.length).toBeGreaterThanOrEqual(1);

            // Start capture, add scratchpad anchor over IPC, verify branded tooltip, then stop capture over IPC
            await booted.NotetakerController!.StartCapture({
                SessionId: 'nt-sess-99',
                Title: 'Q4 Cheese Strategy',
                Disclosure: {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording private meeting notes.',
                    DisclosurePostedAt: new Date(),
                },
            });
            expect(harness.TrayTooltips.at(-1)).toContain('More Cheese Notetaker');
            expect(harness.TrayTooltips.at(-1)).not.toMatch(/MemberJunction/i);

            const anchor = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Confirm cheddar supply schedule'
            )) as Record<string, unknown>;
            expect(anchor['NoteLine']).toBe('Confirm cheddar supply schedule');

            const stopped = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerStopCapture
            )) as Record<string, unknown>;
            expect(stopped['Status']).toBe('idle');
            expect(harness.TrayTooltips.at(-1)).toBe('More Cheese — Notetaker Idle');
        } finally {
            booted.Dispose();
        }
    });

    it('routes <scheme>://inbox and <scheme>://inbox/:threadKey deep links and surfaces Inbox in Quick Summon & System Tray', async () => {
        expect(ParseMjDeepLink('mj://inbox')).toEqual({
            Kind: 'inbox',
            RawUrl: 'mj://inbox',
        });
        expect(ParseMjDeepLink('mj://inbox/thread-42')).toEqual({
            Kind: 'inbox',
            RawUrl: 'mj://inbox/thread-42',
            ThreadKey: 'thread-42',
        });
        expect(ParseMjDeepLink('morecheese://inbox/thread-99', ['morecheese'])).toEqual({
            Kind: 'inbox',
            RawUrl: 'morecheese://inbox/thread-99',
            ThreadKey: 'thread-99',
        });
        expect(ParseMjDeepLink('mj://inbox/../secret')).toBeNull();
        expect(ParseMjDeepLink('mj://inbox/a/b')).toBeNull();
        expect(
            ExtractMjDeepLinkFromArgv(['more-cheese', 'morecheese://inbox/thread-99'], ['morecheese'])
        ).toBe('morecheese://inbox/thread-99');

        const appHost = new FakeElectronAppHost('darwin', '6.3.0');
        const windowFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const trayHost = new FakeTrayHost();
        const menuHost = new FakeApplicationMenuHost();
        const shellExternal = new FakeShellExternalHost();
        const stateStore = new InMemoryDesktopStateStore();
        let shellRef: DesktopAppShell | null = null;

        const deepLinkRouter = new DesktopDeepLinkRouter({
            AppHost: appHost,
            ShellExternalHost: shellExternal,
            ProtocolScheme: 'morecheese',
            OnRoute: (link) => shellRef?.HandleDeepLink(link),
        });
        const trayController = new DesktopTrayController({
            TrayHost: trayHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            AppName: 'More Cheese',
            OnOpenMainShell: () => void shellRef?.EnsureMainWindow(),
            OnOpenInbox: () => void shellRef?.OpenInbox(),
        });
        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            ProtocolHost: new FakeProtocolHost(),
            AssetProtocol: await CreateDefaultLocalAssetProtocolHandler(),
            DeepLinkRouter: deepLinkRouter,
            TrayController: trayController,
            PinnedWidgetsManager: new PinnedDesktopWidgetsManager({
                WindowFactory: windowFactory,
                ScreenHost: screenHost,
                StateStore: stateStore,
            }),
            MenuHost: menuHost,
            AppName: 'More Cheese',
        });
        shellRef = shell;
        await shell.Start();

        try {
            // Branded inbox deep link with threadKey
            expect(await deepLinkRouter.HandleIncomingUrl('morecheese://inbox/thread-99')).toBe(true);
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'inbox',
                WebPath: '/app/inbox/thread-99',
                InboxThreadKey: 'thread-99',
            });

            // System tray "Open Inbox" menu item navigates cleanly to /app/inbox
            const inboxTrayItem = trayHost.MenuItems.find((i) => i.Id === 'tray-open-inbox');
            expect(inboxTrayItem?.Label).toBe('Open Inbox');
            inboxTrayItem?.OnClick?.();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(shell.CurrentNavigation).toMatchObject({
                Route: 'explorer',
                AppSlug: 'inbox',
                WebPath: '/app/inbox',
            });

            // Quick Summon submission for Inbox routes cleanly
            await shell.SubmitQuickSummon({
                Route: 'explorer',
                AppSlug: 'inbox',
                WebPath: '/app/inbox',
            });
            expect(shell.CurrentNavigation.WebPath).toBe('/app/inbox');

            // Verify Quick Summon & Tray Popover components expose Inbox entry points and zero MemberJunction leaks
            const quickSummonSrc = readFileSync(
                join(pkgRoot, 'renderer-app', 'app', 'desktop-quick-summon.component.ts'),
                'utf8'
            );
            expect(quickSummonSrc).toContain("Id: 'jump-inbox'");
            expect(quickSummonSrc).toContain("Id: 'jump-approvals'");
            expect(quickSummonSrc).toContain("Id: 'jump-notetaker'");
            expect(quickSummonSrc).not.toContain('MemberJunction entity records');

            const trayPopoverSrc = readFileSync(
                join(pkgRoot, 'renderer-app', 'app', 'desktop-tray-popover.component.ts'),
                'utf8'
            );
            expect(trayPopoverSrc).toContain('data-testid="tray-inbox-btn"');
        } finally {
            shell.Dispose();
        }
    });

    it('resolves App Store Connect API Key auth (ASC_API_KEY*) preferentially in notarize.mjs with Apple ID fallback and outer artifact stapling', async () => {
        const notarizeUrl = pathToFileURL(join(pkgRoot, 'build', 'notarize.mjs')).href;
        const mod = (await import(notarizeUrl)) as {
            ResolveMacNotarizeCredentials: (env?: Record<string, string | undefined>) => Record<string, string> | null;
            ResolveMacNotarizeOptions: (
                ctx: {
                    electronPlatformName: string;
                    appOutDir: string;
                    packager: { appInfo: { productFilename: string } };
                },
                env?: Record<string, string | undefined>
            ) => Record<string, string> | null;
            NotarizeMacApp: (
                ctx: {
                    electronPlatformName: string;
                    appOutDir: string;
                    packager: { appInfo: { productFilename: string } };
                },
                env?: Record<string, string | undefined>,
                notarizeFn?: (opts: Record<string, string>) => Promise<void>
            ) => Promise<boolean>;
            NotarizeMacArtifact: (
                artifactPath: string,
                env?: Record<string, string | undefined>,
                options?: {
                    platform?: string;
                    notarizeFn?: (opts: Record<string, string>) => Promise<void>;
                    stapleFn?: (path: string) => Promise<void>;
                    staple?: boolean;
                }
            ) => Promise<boolean>;
        };

        const macCtx = {
            electronPlatformName: 'darwin',
            appOutDir: '/tmp/out/mac-universal',
            packager: { appInfo: { productFilename: 'More Cheese' } },
        };

        // Preferred ASC API Key path (even when legacy APPLE_ID env vars are also present)
        const ascOpts = mod.ResolveMacNotarizeOptions(macCtx, {
            ASC_API_KEY: '/secrets/AuthKey_ABC123.p8',
            ASC_API_KEY_ID: 'ABC123DEF4',
            ASC_API_ISSUER: 'c055ca8c-e5a8-4836-b61d-aa5794eeb3f4',
            APPLE_ID: 'legacy@example.com',
            APPLE_APP_SPECIFIC_PASSWORD: 'pass',
            APPLE_TEAM_ID: 'TEAM99',
        });
        expect(ascOpts).toEqual({
            appPath: join('/tmp/out/mac-universal', 'More Cheese.app'),
            appleApiKey: '/secrets/AuthKey_ABC123.p8',
            appleApiKeyId: 'ABC123DEF4',
            appleApiIssuer: 'c055ca8c-e5a8-4836-b61d-aa5794eeb3f4',
        });

        // Individual ASC key without issuer
        expect(
            mod.ResolveMacNotarizeCredentials({
                ASC_API_KEY: '/secrets/AuthKey_IND.p8',
                ASC_API_KEY_ID: 'IND999',
            })
        ).toEqual({
            appleApiKey: '/secrets/AuthKey_IND.p8',
            appleApiKeyId: 'IND999',
        });

        // Fallback to Apple ID when ASC_API_KEY* is absent
        const legacyOpts = mod.ResolveMacNotarizeOptions(macCtx, {
            APPLE_ID: 'bot@morecheese.example',
            APPLE_APP_SPECIFIC_PASSWORD: 'app-specific-password',
            APPLE_TEAM_ID: 'TEAMMC123',
        });
        expect(legacyOpts).toEqual({
            appPath: join('/tmp/out/mac-universal', 'More Cheese.app'),
            appleId: 'bot@morecheese.example',
            appleIdPassword: 'app-specific-password',
            teamId: 'TEAMMC123',
        });

        // Outer .dmg notarization + stapling helper
        const notarizeSpy = vi.fn(async () => undefined);
        const stapleSpy = vi.fn(async () => undefined);
        expect(
            await mod.NotarizeMacArtifact('/tmp/out/More Cheese.dmg', {}, {
                platform: 'darwin',
                notarizeFn: notarizeSpy,
                stapleFn: stapleSpy,
            })
        ).toBe(false);
        expect(notarizeSpy).not.toHaveBeenCalled();

        expect(
            await mod.NotarizeMacArtifact(
                '/tmp/out/More Cheese.dmg',
                {
                    ASC_API_KEY: '/secrets/AuthKey_ABC123.p8',
                    ASC_API_KEY_ID: 'ABC123DEF4',
                    ASC_API_ISSUER: 'c055ca8c-e5a8-4836-b61d-aa5794eeb3f4',
                },
                {
                    platform: 'darwin',
                    notarizeFn: notarizeSpy,
                    stapleFn: stapleSpy,
                }
            )
        ).toBe(true);
        expect(notarizeSpy).toHaveBeenCalledWith({
            appPath: '/tmp/out/More Cheese.dmg',
            appleApiKey: '/secrets/AuthKey_ABC123.p8',
            appleApiKeyId: 'ABC123DEF4',
            appleApiIssuer: 'c055ca8c-e5a8-4836-b61d-aa5794eeb3f4',
        });
        expect(stapleSpy).toHaveBeenCalledWith('/tmp/out/More Cheese.dmg');
    });
});
