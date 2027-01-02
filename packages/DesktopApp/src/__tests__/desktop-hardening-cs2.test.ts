import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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
    type RawElectronAutoUpdater,
    type RawElectronBrowserWindow,
    type RawElectronMainModule,
} from '../main/electron-main.js';
import { ResolveDesktopRuntimeBrandBundle } from '../main/desktop-brand-config.js';
import { RegisterDesktopIpcHandlers } from '../main/ipc-router.js';
import {
    BuildScopedNotetakerScratchpadKey,
    DEFAULT_NOTETAKER_HUD_SHORTCUT,
    DesktopNotetakerController,
    NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID,
} from '../main/notetaker-capture-controller.js';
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
    ValidateTearOffRelativePath,
} from '../preload/desktop-preload-bridge.js';
import { DesktopBrandLogoComponent } from '../../renderer-app/app/desktop-brand-logo.component.js';
import {
    BuildQuickJumpSubmitPayload,
    DEFAULT_QUICK_JUMPS,
    FilterQuickJumpPresets,
    HasInboxApplication,
} from '../main/desktop-quick-summon-presets.js';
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

function createMoreCheeseBrandFixture(options: {
    readonly DesktopControlEnabled?: boolean;
    readonly IncludeUpdates?: boolean;
    readonly DesktopFeedUrl?: string;
    readonly IncludeMaintainer?: boolean;
    readonly IncludeLinks?: boolean;
} = {}): {
    readonly RootDir: string;
    readonly StampedPath: string;
} {
    const rootDir = mkdtempSync(join(tmpdir(), 'mj-desktop-cs2-morecheese-'));
    tempDirs.push(rootDir);
    const stampedPath = join(rootDir, 'brand-stamped.json');
    const includeUpdates = options.IncludeUpdates !== false;
    const includeMaintainer = options.IncludeMaintainer !== false;
    const includeLinks = options.IncludeLinks !== false;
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
                    associatedDomains: includeLinks ? ['app.morecheese.example'] : [],
                    desktop: {
                        appId: 'org.morecheese.desktop',
                        productName: 'More Cheese',
                        executableName: 'more-cheese',
                        linuxDesktopName: 'More Cheese',
                        protocolScheme: 'morecheese',
                        ...(includeMaintainer
                            ? { maintainer: 'More Cheese Engineering <ops@morecheese.example>' }
                            : {}),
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
                ...(includeLinks
                    ? {
                          links: {
                              homepageUrl: 'https://morecheese.example',
                              docsUrl: 'https://docs.morecheese.example',
                              supportUrl: 'https://support.morecheese.example',
                              privacyPolicyUrl: 'https://morecheese.example/privacy',
                          },
                      }
                    : {}),
                ...(includeUpdates
                    ? {
                          updates: {
                              desktopFeedUrl:
                                  options.DesktopFeedUrl ?? 'https://updates.morecheese.example/desktop',
                              desktopChannel: 'stable',
                          },
                      }
                    : {}),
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
    readonly SentMessages: Array<{ readonly WindowId: number; readonly Channel: string; readonly Payload?: JsonValue }>;
    readonly TrayTooltips: string[];
    readonly TrayMenus: Array<readonly Record<string, unknown>[]>;
    readonly AppMenus: Array<readonly Record<string, unknown>[]>;
    readonly RegisteredShortcuts: Map<string, () => void>;
    readonly CreatedWindows: RawElectronBrowserWindow[];
    readonly IpcHandlers: Map<
        string,
        (event: { readonly senderFrame?: { readonly origin?: string; readonly url?: string } | null; readonly sender?: object }, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
    >;
} {
    const openedExternalUrls: string[] = [];
    const createdWindowOptions: Array<Record<string, unknown>> = [];
    const createdWindows: RawElectronBrowserWindow[] = [];
    const sentMessages: Array<{ readonly WindowId: number; readonly Channel: string; readonly Payload?: JsonValue }> = [];
    const trayTooltips: string[] = [];
    const trayMenus: Array<readonly Record<string, unknown>[]> = [];
    const appMenus: Array<readonly Record<string, unknown>[]> = [];
    const registeredShortcuts = new Map<string, () => void>();
    const ipcHandlers = new Map<
        string,
        (event: { readonly senderFrame?: { readonly origin?: string; readonly url?: string } | null; readonly sender?: object }, payload?: JsonValue) => Promise<JsonValue | void> | JsonValue | void
    >();
    let nextWindowId = 1;

    class MockRawWindow implements RawElectronBrowserWindow {
        public readonly id = nextWindowId++;
        private currentUrl = '';
        public readonly webContents = {
            send: (channel: string, payload?: JsonValue) => {
                sentMessages.push({ WindowId: this.id, Channel: channel, Payload: payload });
            },
            capturePage: async () => ({ toPNG: () => Uint8Array.from([137, 80, 78, 71]) }),
            getURL: () => this.currentUrl,
            setWindowOpenHandler: () => undefined,
            on: () => undefined,
        };
        private destroyed = false;
        private visible = true;
        private readonly listeners = new Map<string, Array<() => void>>();
        constructor(opts: object) {
            createdWindowOptions.push(opts as Record<string, unknown>);
            createdWindows.push(this);
        }
        public async loadURL(url: string): Promise<void> {
            this.currentUrl = url;
        }
        public show(): void { this.visible = true; }
        public hide(): void { this.visible = false; }
        public focus(): void {}
        public close(): void {
            if (this.destroyed) {
                return;
            }
            this.destroyed = true;
            this.visible = false;
            for (const fn of this.listeners.get('closed') ?? []) {
                fn();
            }
        }
        public destroy(): void {
            if (this.destroyed) {
                return;
            }
            this.destroyed = true;
            this.visible = false;
            for (const fn of this.listeners.get('closed') ?? []) {
                fn();
            }
        }
        public isDestroyed(): boolean { return this.destroyed; }
        public isVisible(): boolean { return this.visible; }
        public getBounds() { return { x: 0, y: 0, width: 1280, height: 820 }; }
        public setBounds(): void {}
        public setAlwaysOnTop(): void {}
        public on(event: string, listener: () => void): void {
            const list = this.listeners.get(event) ?? [];
            list.push(listener);
            this.listeners.set(event, list);
        }
        public removeListener(event: string, listener: () => void): void {
            const list = this.listeners.get(event) ?? [];
            this.listeners.set(event, list.filter((fn) => fn !== listener));
        }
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
            register: (accelerator: string, callback: () => void) => {
                registeredShortcuts.set(accelerator, callback);
                return true;
            },
            unregister: (accelerator: string) => {
                registeredShortcuts.delete(accelerator);
            },
            unregisterAll: () => {
                registeredShortcuts.clear();
            },
            isRegistered: (accelerator: string) => registeredShortcuts.has(accelerator),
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
            handle: (channel, listener) => {
                ipcHandlers.set(channel, listener);
            },
            removeHandler: (channel) => {
                ipcHandlers.delete(channel);
            },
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
        RegisteredShortcuts: registeredShortcuts,
        CreatedWindows: createdWindows,
        IpcHandlers: ipcHandlers,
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

    it('wires DesktopNotetakerController honestly in electron-main & ipc-router: fails audio capture loudly, supports standalone scratchpad anchors, registers HUD hotkey, and tracks HUD close/restore state (F-2, F-6)', async () => {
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

            // F-6: Startup registers the global HUD shortcut
            expect(harness.RegisteredShortcuts.has(DEFAULT_NOTETAKER_HUD_SHORTCUT)).toBe(true);

            const initialState = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(initialState['Status']).toBe('idle');
            expect(initialState['ScratchpadHudVisible']).toBe(false);

            // F-2: Until a native OS audio capture backend exists, StartCapture rejects loudly and returns state cleanly to idle
            await expect(
                booted.NotetakerController!.StartCapture({
                    SessionId: 'nt-sess-99',
                    Title: 'Q4 Cheese Strategy',
                    Disclosure: {
                        DisclosureMethod: 'Posted To Meeting',
                        DisclosureNoticeText: 'Recording private meeting notes.',
                        DisclosurePostedAt: new Date(),
                    },
                })
            ).rejects.toThrow(/audio capture is not available in this build/i);
            const afterFailedStart = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(afterFailedStart['Status']).toBe('idle');
            expect(afterFailedStart['SessionId']).toBeNull();
            expect(afterFailedStart['Title']).toBeNull();

            // F-2: Standalone scratchpad anchor works end-to-end through the real production IPC path (no StartCapture required)
            const anchor = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Confirm cheddar supply schedule'
            )) as Record<string, unknown>;
            expect(anchor['NoteLine']).toBe('Confirm cheddar supply schedule');
            expect(anchor['RecordingOffsetMs']).toBe(0);
            expect(String(anchor['AnchorId'])).toContain('anchor-scratchpad-');
            const stateAfterAnchor = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(stateAfterAnchor['AnchorCount']).toBe(1);

            // F-6: Global shortcut toggles HUD open, and closing via WidgetUnpinDesktop syncs visibility + emits state
            const hudHotkeyCb = harness.RegisteredShortcuts.get(DEFAULT_NOTETAKER_HUD_SHORTCUT);
            hudHotkeyCb?.();
            await new Promise((r) => setTimeout(r, 10));
            const stateAfterHotkey = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(stateAfterHotkey['ScratchpadHudVisible']).toBe(true);

            // Close HUD through PinnedDesktopWidgetsManager (simulating widget's own close button)
            const preCloseEvents = harness.SentMessages.filter(
                (m) => m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            ).length;
            await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.WidgetUnpinDesktop,
                NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID
            );
            const postCloseState = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(postCloseState['ScratchpadHudVisible']).toBe(false);
            const postCloseEvents = harness.SentMessages.filter(
                (m) => m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            );
            expect(postCloseEvents.length).toBeGreaterThan(preCloseEvents);
            expect((postCloseEvents.at(-1)?.Payload as Record<string, unknown>)['ScratchpadHudVisible']).toBe(false);

            // Very next toggle reopens HUD in ONE toggle (not two)
            expect(
                await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud)
            ).toBe(true);

            // Also test OS window close event directly on the HUD BrowserWindow
            const hudWin = harness.CreatedWindows.at(-1);
            hudWin?.close();
            expect(
                ((await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerGetState)) as Record<
                    string,
                    unknown
                >)['ScratchpadHudVisible']
            ).toBe(false);

            // Leave HUD open so it persists in userDataDir for restore-then-toggle verification below
            expect(
                await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud)
            ).toBe(true);

            const stopped = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerStopCapture
            )) as Record<string, unknown>;
            expect(stopped['Status']).toBe('idle');
        } finally {
            booted.Dispose();
        }

        // F-6: Restore-then-toggle across restart — restored HUD reports ScratchpadHudVisible: true and first toggle hides it
        const harness2 = createRawElectronMock(userDataDir);
        const rebooted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: harness2.ElectronMod,
            UserDataDir: userDataDir,
        });
        try {
            const restoredState = (await rebooted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as Record<string, unknown>;
            expect(restoredState['ScratchpadHudVisible']).toBe(true);

            // First toggle hides the restored HUD instead of re-pinning it
            const toggledAfterRestore = await rebooted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud
            );
            expect(toggledAfterRestore).toBe(false);
            expect(
                ((await rebooted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerGetState)) as Record<
                    string,
                    unknown
                >)['ScratchpadHudVisible']
            ).toBe(false);
        } finally {
            rebooted.Dispose();
        }

        // F-2: Branded Notetaker controller with a throwing shard uploader fails loudly instead of discarding shards
        const trayHost = new FakeTrayHost();
        const winFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const stateStore = new InMemoryDesktopStateStore();
        let capturedOnShard: ((ev: {
            SessionId: string;
            Track: 'Mic';
            ShardIndex: number;
            StartSample: number;
            SampleCount: number;
            ShardBytes: Uint8Array;
            RecordedAt: Date;
        }) => Promise<void> | void) | null = null;
        const unitNotetaker = new DesktopNotetakerController({
            AudioCaptureHost: {
                Backend: 'macos-core-audio-tap',
                CheckPermissions: async () => ({ MicGranted: true, SystemAudioGranted: true }),
                StartCapture: async (opts) => {
                    capturedOnShard = opts.OnShard;
                },
                PauseCapture: async () => undefined,
                ResumeCapture: async () => undefined,
                StopCapture: async () => undefined,
            },
            TrayHost: trayHost,
            PinnedWidgetsManager: new PinnedDesktopWidgetsManager({
                WindowFactory: winFactory,
                ScreenHost: screenHost,
                StateStore: stateStore,
            }),
            ShortcutHost: new FakeGlobalShortcutHost(),
            NotificationManager: new DesktopNotificationManager({
                NotificationFactory: new FakeNotificationFactory(),
                AppHost: new FakeElectronAppHost('darwin', '6.3.0'),
            }),
            AppName: 'More Cheese',
            ProtocolScheme: 'morecheese',
            OnUploadShard: async () => {
                throw new Error('Notetaker audio shard upload is not available in this build.');
            },
        });
        await unitNotetaker.StartCapture({
            SessionId: 'nt-brand-1',
            Title: 'Cheese Standup',
            Disclosure: {
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording notes.',
                DisclosurePostedAt: new Date('2026-12-05T14:00:00Z'),
            },
        });
        expect(trayHost.ToolTip).toContain('More Cheese Notetaker');
        expect(trayHost.ToolTip).not.toMatch(/MemberJunction/i);
        await expect(
            capturedOnShard!({
                SessionId: 'nt-brand-1',
                Track: 'Mic',
                ShardIndex: 0,
                StartSample: 0,
                SampleCount: 960,
                ShardBytes: new Uint8Array([1, 2, 3]),
                RecordedAt: new Date('2026-12-05T14:00:05Z'),
            })
        ).rejects.toThrow(/shard upload is not available/i);
        expect(unitNotetaker.GetState().ShardsUploaded).toBe(0);
        await unitNotetaker.StopCapture();
        expect(trayHost.ToolTip).toBe('More Cheese — Notetaker Idle');
        unitNotetaker.Dispose();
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
                WebPath: '/app/inbox?thread=thread-99',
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

            // F-1: Every Quick Summon preset produces a valid destination handled by Connected Explorer's
            // DispatchDesktopMainNavigateEvent rules, and never references non-existent 'MJ: Approvals'.
            const dispatchExplorerRules = (nav: Record<string, unknown>): string | null => {
                if (typeof nav['WebPath'] === 'string') {
                    const validated = ValidateTearOffRelativePath(nav['WebPath']);
                    return `NavigateByUrl:${validated}`;
                }
                if (typeof nav['EntityName'] === 'string' && typeof nav['RecordKey'] === 'string') {
                    return `OpenEntityRecord:${nav['EntityName']}:${nav['RecordKey']}`;
                }
                if (typeof nav['ApprovalId'] === 'string') {
                    return `Approval:${nav['ApprovalId']}`;
                }
                if (typeof nav['DashboardId'] === 'string') {
                    return `OpenDashboard:${nav['DashboardId']}`;
                }
                if (typeof nav['AppSlug'] === 'string') {
                    return `SwitchAppBySlug:${nav['AppSlug']}`;
                }
                if (nav['Route'] === 'chat' || nav['ChatConversationId'] || nav['PromptText'] || nav['VoiceSessionActive']) {
                    return 'OpenChat';
                }
                if (nav['Route'] === 'dashboards') {
                    return 'SwitchAppBySlug:Home';
                }
                return null;
            };

            const handledByPresetId = new Map<string, string>();
            for (const preset of DEFAULT_QUICK_JUMPS) {
                expect(preset.EntityName).not.toBe('MJ: Approvals');
                await shell.SubmitQuickSummon(BuildQuickJumpSubmitPayload(preset));
                const mainWin = shell.MainWindow!;
                const sent = mainWin.SentMessages.filter((m) => m.Channel === 'mj:shell:navigate').at(-1);
                expect(sent, `Preset ${preset.Id} must emit mj:shell:navigate`).toBeDefined();
                const dispatched = dispatchExplorerRules(sent!.Payload as Record<string, unknown>);
                expect(dispatched, `Preset ${preset.Id} must be handled by Connected Explorer`).not.toBeNull();
                handledByPresetId.set(preset.Id, dispatched!);
            }

            expect(handledByPresetId.get('jump-chat')).toBe('OpenChat');
            expect(handledByPresetId.get('jump-inbox')).toBe('NavigateByUrl:/app/inbox');
            expect(handledByPresetId.get('jump-approvals')).toBe(
                'NavigateByUrl:/app/Data%20Explorer/view/dynamic/MJ%3A%20AI%20Agent%20Requests'
            );
            expect(handledByPresetId.get('jump-notetaker')).toBe('NavigateByUrl:/app/Notetaker');
            expect(handledByPresetId.get('jump-dashboards')).toBe('SwitchAppBySlug:Home');
            expect(handledByPresetId.get('jump-explorer')).toBe('NavigateByUrl:/app/Data%20Explorer');

            // Verify Quick Summon & Tray Popover components wire the shared presets and carry zero MemberJunction leaks
            const quickSummonSrc = readFileSync(
                join(pkgRoot, 'renderer-app', 'app', 'desktop-quick-summon.component.ts'),
                'utf8'
            );
            expect(quickSummonSrc).toContain('DEFAULT_QUICK_JUMPS');
            expect(quickSummonSrc).toContain('BuildQuickJumpSubmitPayload');
            expect(quickSummonSrc).not.toContain('MemberJunction entity records');
            expect(quickSummonSrc).not.toContain('MJ: Approvals');
            expect(DEFAULT_QUICK_JUMPS.map((p) => p.Id)).toEqual([
                'jump-chat',
                'jump-inbox',
                'jump-approvals',
                'jump-notetaker',
                'jump-dashboards',
                'jump-explorer',
            ]);

            const trayPopoverSrc = readFileSync(
                join(pkgRoot, 'renderer-app', 'app', 'desktop-tray-popover.component.ts'),
                'utf8'
            );
            expect(trayPopoverSrc).toContain('data-testid="tray-inbox-btn"');
        } finally {
            shell.Dispose();
        }
    });

    it('prevents MemberJunction update feed leaks, validates feed URLs, derives branded Linux maintainer, and keeps D1 entitlements and runtime config in sync (F-3, F-4, F-5)', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const builderMod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, unknown>,
                env?: Record<string, string | undefined>
            ) => {
                publish: Array<Record<string, unknown>> | null;
                mac: {
                    entitlements: string;
                    extendInfo: Record<string, string | undefined>;
                };
                linux: { maintainer: string };
            };
        };
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            PrepareDesktopPackageStage: (opts: {
                pkgRoot?: string;
                stageDir?: string;
                brandConfigPath?: string;
                env?: Record<string, string | undefined>;
            }) => { stageDir: string; runtimePackageJson: Record<string, unknown> };
        };

        // F-3 / Cycle 4 F-1: Brand without updates block must set publish: null (explicit do-not-publish in electron-builder,
        // preventing app-builder-lib from falling back to package.json repository and emitting MemberJunction/MJ in app-update.yml)
        const noFeedFixture = createMoreCheeseBrandFixture({ IncludeUpdates: false });
        const noFeedCfg = builderMod.BuildElectronBuilderConfig(
            {},
            { MJ_BRAND_CONFIG: noFeedFixture.StampedPath }
        );
        expect(noFeedCfg.publish).toBeNull();

        // F-3: Brand with explicit GitHub owner/repo override is allowed
        const explicitGhCfg = builderMod.BuildElectronBuilderConfig(
            { githubOwner: 'MoreCheeseOrg', githubRepo: 'cheese-desktop' },
            { MJ_BRAND_CONFIG: noFeedFixture.StampedPath }
        );
        expect(explicitGhCfg.publish).toEqual([
            expect.objectContaining({
                provider: 'github',
                owner: 'MoreCheeseOrg',
                repo: 'cheese-desktop',
            }),
        ]);

        // F-3: Unsafe desktopFeedUrl (non-loopback http, credentials, javascript:) is rejected at build time
        const insecureFeedFixture = createMoreCheeseBrandFixture({
            DesktopFeedUrl: 'http://updates.morecheese.example/desktop',
        });
        expect(() =>
            builderMod.BuildElectronBuilderConfig({}, { MJ_BRAND_CONFIG: insecureFeedFixture.StampedPath })
        ).toThrow(/Invalid desktop update feed URL/i);
        expect(() =>
            builderMod.BuildElectronBuilderConfig(
                { desktopFeedUrl: 'https://user:pass@updates.morecheese.example/desktop' },
                {}
            )
        ).toThrow(/Invalid desktop update feed URL/i);

        // F-3: At runtime, a packaged branded build with no update feed disables the auto-updater cleanly (never polls MJ)
        const checkUpdatesSpy = vi.fn(async () => ({ isUpdateAvailable: false }));
        const setFeedSpy = vi.fn();
        const mockRawUpdater: RawElectronAutoUpdater = {
            autoDownload: true,
            autoInstallOnAppQuit: false,
            setFeedURL: setFeedSpy,
            checkForUpdates: checkUpdatesSpy,
            downloadUpdate: async () => undefined,
            quitAndInstall: () => undefined,
            on: () => undefined,
        };
        const noFeedUserData = join(noFeedFixture.RootDir, 'userdata-nofeed');
        const noFeedHarness = createRawElectronMock(noFeedUserData, { IsPackaged: true });
        const noFeedBoot = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: noFeedFixture.StampedPath,
            ElectronModule: noFeedHarness.ElectronMod,
            AutoUpdaterModule: mockRawUpdater,
            AutoCheckUpdatesDelayMs: 0,
            UserDataDir: noFeedUserData,
        });
        try {
            await new Promise((r) => setTimeout(r, 20));
            await noFeedBoot.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateCheck);
            expect(setFeedSpy).not.toHaveBeenCalled();
            expect(checkUpdatesSpy).not.toHaveBeenCalled();
        } finally {
            noFeedBoot.Dispose();
        }

        // F-3: Branded build WITH valid desktopFeedUrl stamps it into packaged brand-config.json for runtime hydration
        const withFeedFixture = createMoreCheeseBrandFixture({ IncludeUpdates: true });
        const withFeedStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(withFeedFixture.RootDir, '.stage-feed'),
            brandConfigPath: withFeedFixture.StampedPath,
            env: {},
        });
        const stagedFeedBundle = ResolveDesktopRuntimeBrandBundle({
            BrandConfigPath: join(withFeedStage.stageDir, 'assets', 'brand-config.json'),
        });
        expect(stagedFeedBundle.UpdateDefaults).toEqual({
            FeedUrl: 'https://updates.morecheese.example/desktop',
            Channel: 'stable',
        });

        // F-4: Brand omitting identity.desktop.maintainer derives branded Linux maintainer (zero MemberJunction leak)
        const noMaintainerWithLinks = createMoreCheeseBrandFixture({ IncludeMaintainer: false, IncludeLinks: true });
        const noMaintainerLinksCfg = builderMod.BuildElectronBuilderConfig(
            {},
            { MJ_BRAND_CONFIG: noMaintainerWithLinks.StampedPath }
        );
        expect(noMaintainerLinksCfg.linux.maintainer).toBe('More Cheese <support@morecheese.example>');
        expect(noMaintainerLinksCfg.linux.maintainer).not.toMatch(/MemberJunction/i);

        const noMaintainerNoLinks = createMoreCheeseBrandFixture({ IncludeMaintainer: false, IncludeLinks: false });
        const noMaintainerNoLinksCfg = builderMod.BuildElectronBuilderConfig(
            {},
            { MJ_BRAND_CONFIG: noMaintainerNoLinks.StampedPath }
        );
        expect(noMaintainerNoLinksCfg.linux.maintainer).toBe('More Cheese');
        expect(noMaintainerNoLinksCfg.linux.maintainer).not.toMatch(/MemberJunction/i);

        // Default unbranded build retains MemberJunction maintainer
        expect(builderMod.BuildElectronBuilderConfig({}, {}).linux.maintainer).toBe(
            'MemberJunction <maintainers@memberjunction.org>'
        );

        // F-5: Mismatch case 1 — brand desktopControlEnabled: false + MJ_DESKTOP_CONTROL_ENABLED=1
        const brandOffFixture = createMoreCheeseBrandFixture({ DesktopControlEnabled: false });
        const overrideOnEnv = {
            MJ_BRAND_CONFIG: brandOffFixture.StampedPath,
            MJ_DESKTOP_CONTROL_ENABLED: '1',
        };
        const overrideOnBuilderCfg = builderMod.BuildElectronBuilderConfig({}, overrideOnEnv);
        expect(overrideOnBuilderCfg.mac.entitlements).toMatch(/entitlements\.mac\.desktop-control\.plist$/);
        expect(overrideOnBuilderCfg.mac.extendInfo.NSAppleEventsUsageDescription).toContain('More Cheese');

        const overrideOnStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(brandOffFixture.RootDir, '.stage-d1-on'),
            brandConfigPath: brandOffFixture.StampedPath,
            env: overrideOnEnv,
        });
        const overrideOnRuntime = ResolveDesktopRuntimeBrandBundle({
            BrandConfigPath: join(overrideOnStage.stageDir, 'assets', 'brand-config.json'),
        });
        expect(overrideOnRuntime.RuntimeConfig.capabilities.desktopControlEnabled).toBe(true);

        // F-5: Mismatch case 2 — brand desktopControlEnabled: true + MJ_DESKTOP_CONTROL_ENABLED=0
        const brandOnFixture = createMoreCheeseBrandFixture({ DesktopControlEnabled: true });
        const overrideOffEnv = {
            MJ_BRAND_CONFIG: brandOnFixture.StampedPath,
            MJ_DESKTOP_CONTROL_ENABLED: '0',
        };
        const overrideOffBuilderCfg = builderMod.BuildElectronBuilderConfig({}, overrideOffEnv);
        expect(overrideOffBuilderCfg.mac.entitlements).toMatch(/entitlements\.mac\.plist$/);
        expect(overrideOffBuilderCfg.mac.extendInfo.NSAppleEventsUsageDescription).toBeUndefined();

        const overrideOffStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(brandOnFixture.RootDir, '.stage-d1-off'),
            brandConfigPath: brandOnFixture.StampedPath,
            env: overrideOffEnv,
        });
        const overrideOffRuntime = ResolveDesktopRuntimeBrandBundle({
            BrandConfigPath: join(overrideOffStage.stageDir, 'assets', 'brand-config.json'),
        });
        expect(overrideOffRuntime.RuntimeConfig.capabilities.desktopControlEnabled).toBe(false);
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

    it('resolves CS2 cycle 2 review findings: GitHub Releases auto-updater stamping (F-1), durable scratchpad anchors across failed StartCapture and restart (F-2), and non-colliding HUD hotkey + real scratchpad HUD UI (F-3)', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const builderMod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, unknown>,
                env?: Record<string, string | undefined>
            ) => {
                publish: Array<Record<string, unknown>>;
            };
        };
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            PrepareDesktopPackageStage: (opts: {
                pkgRoot?: string;
                stageDir?: string;
                brandConfigPath?: string;
                env?: Record<string, string | undefined>;
            }) => { stageDir: string; runtimePackageJson: Record<string, unknown> };
        };

        // F-1: Package a custom brand with NO desktopFeedUrl and WITH GitHub owner/repo in the build env
        // (matching .github/workflows/native-brand-release.yml). Boot the staged brand-config.json with
        // MJ_DESKTOP_GITHUB_OWNER / MJ_DESKTOP_GITHUB_REPO absent from the runtime env and assert
        // electron-updater checkForUpdates() runs cleanly without setFeedURL().
        const ghBrandFixture = createMoreCheeseBrandFixture({ IncludeUpdates: false });
        const buildEnvWithGitHub = {
            MJ_BRAND_CONFIG: ghBrandFixture.StampedPath,
            MJ_DESKTOP_GITHUB_OWNER: 'MoreCheeseOrg',
            MJ_DESKTOP_GITHUB_REPO: 'more-cheese-desktop',
        };
        const ghBuilderCfg = builderMod.BuildElectronBuilderConfig({}, buildEnvWithGitHub);
        expect(ghBuilderCfg.publish).toEqual([
            expect.objectContaining({
                provider: 'github',
                owner: 'MoreCheeseOrg',
                repo: 'more-cheese-desktop',
            }),
        ]);
        const ghStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(ghBrandFixture.RootDir, '.stage-gh-releases'),
            brandConfigPath: ghBrandFixture.StampedPath,
            env: buildEnvWithGitHub,
        });
        const stagedGhConfigPath = join(ghStage.stageDir, 'assets', 'brand-config.json');
        const stagedGhJson = JSON.parse(readFileSync(stagedGhConfigPath, 'utf8')) as {
            updates?: { desktopProvider?: string; autoUpdateEnabled?: boolean; desktopFeedUrl?: string };
        };
        expect(stagedGhJson.updates?.desktopProvider).toBe('github');
        expect(stagedGhJson.updates?.autoUpdateEnabled).toBe(true);
        expect(stagedGhJson.updates?.desktopFeedUrl).toBeUndefined();

        const stagedGhBundle = ResolveDesktopRuntimeBrandBundle({
            BrandConfigPath: stagedGhConfigPath,
            Env: {},
        });
        expect(stagedGhBundle.AutoUpdateEnabled).toBe(true);
        expect(stagedGhBundle.UpdateProvider).toBe('github');

        // Ensure runtime env has NO MJ_DESKTOP_GITHUB_* variables (simulating an end-user machine)
        const prevOwner = process.env.MJ_DESKTOP_GITHUB_OWNER;
        const prevRepo = process.env.MJ_DESKTOP_GITHUB_REPO;
        delete process.env.MJ_DESKTOP_GITHUB_OWNER;
        delete process.env.MJ_DESKTOP_GITHUB_REPO;
        try {
            const ghCheckUpdatesSpy = vi.fn(async () => ({ isUpdateAvailable: false }));
            const ghSetFeedSpy = vi.fn();
            const ghRawUpdater: RawElectronAutoUpdater = {
                autoDownload: true,
                autoInstallOnAppQuit: false,
                setFeedURL: ghSetFeedSpy,
                checkForUpdates: ghCheckUpdatesSpy,
                downloadUpdate: async () => undefined,
                quitAndInstall: () => undefined,
                on: () => undefined,
            };
            const ghUserData = join(ghBrandFixture.RootDir, 'userdata-gh');
            const ghHarness = createRawElectronMock(ghUserData, { IsPackaged: true });
            const ghBoot = await StartDesktopElectronApp({
                Argv: ['more-cheese'],
                BrandConfigPath: stagedGhConfigPath,
                ElectronModule: ghHarness.ElectronMod,
                AutoUpdaterModule: ghRawUpdater,
                AutoCheckUpdatesDelayMs: 0,
                UserDataDir: ghUserData,
            });
            try {
                await vi.waitFor(
                    async () => {
                        expect(ghCheckUpdatesSpy).toHaveBeenCalled();
                        const snap = (await ghBoot.IpcRouter.InvokeChannel(
                            DESKTOP_IPC_CHANNELS.UpdateGetSnapshot,
                        )) as { status?: string; lastCheckedAt?: string };
                        expect(snap.status).not.toBe('checking');
                        expect(snap.lastCheckedAt).toBeTruthy();
                    },
                    { timeout: 10000, interval: 25 },
                );
                // Yield one macrotask so CheckForUpdates().finally(() => { this.inFlightCheck = null }) completes
                // even after post-check refreshPolicy() finishes on slower Linux CI runners.
                await new Promise((r) => setTimeout(r, 0));
                const callsBeforeManual = ghCheckUpdatesSpy.mock.calls.length;
                await ghBoot.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateCheck);
                expect(ghCheckUpdatesSpy.mock.calls.length).toBeGreaterThan(callsBeforeManual);
                expect(ghSetFeedSpy).not.toHaveBeenCalled();
            } finally {
                ghBoot.Dispose();
            }

            // Counter-check: brand packaged with publish: null stamps autoUpdateEnabled: false and keeps updater OFF
            const disabledStage = prepareMod.PrepareDesktopPackageStage({
                pkgRoot,
                stageDir: join(ghBrandFixture.RootDir, '.stage-no-publish'),
                brandConfigPath: ghBrandFixture.StampedPath,
                env: {},
            });
            const disabledConfigPath = join(disabledStage.stageDir, 'assets', 'brand-config.json');
            const disabledJson = JSON.parse(readFileSync(disabledConfigPath, 'utf8')) as {
                updates?: { desktopProvider?: string; autoUpdateEnabled?: boolean };
            };
            expect(disabledJson.updates?.autoUpdateEnabled).toBe(false);
            expect(disabledJson.updates?.desktopProvider).toBeUndefined();

            const disabledCheckSpy = vi.fn(async () => ({ isUpdateAvailable: false }));
            const disabledRawUpdater: RawElectronAutoUpdater = {
                autoDownload: true,
                autoInstallOnAppQuit: false,
                setFeedURL: vi.fn(),
                checkForUpdates: disabledCheckSpy,
                downloadUpdate: async () => undefined,
                quitAndInstall: () => undefined,
                on: () => undefined,
            };
            const disabledUserData = join(ghBrandFixture.RootDir, 'userdata-disabled');
            const disabledHarness = createRawElectronMock(disabledUserData, { IsPackaged: true });
            const disabledBoot = await StartDesktopElectronApp({
                Argv: ['more-cheese'],
                BrandConfigPath: disabledConfigPath,
                ElectronModule: disabledHarness.ElectronMod,
                AutoUpdaterModule: disabledRawUpdater,
                AutoCheckUpdatesDelayMs: 0,
                UserDataDir: disabledUserData,
            });
            try {
                await new Promise((r) => setTimeout(r, 25));
                await disabledBoot.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.UpdateCheck);
                expect(disabledCheckSpy).not.toHaveBeenCalled();
            } finally {
                disabledBoot.Dispose();
            }
        } finally {
            if (prevOwner !== undefined) {
                process.env.MJ_DESKTOP_GITHUB_OWNER = prevOwner;
            }
            if (prevRepo !== undefined) {
                process.env.MJ_DESKTOP_GITHUB_REPO = prevRepo;
            }
        }

        // F-2: Standalone scratchpad notes persist via DesktopStateStore, are readable via NotetakerGetState,
        // and survive both a failed StartCapture() AND a full app restart.
        const persistFixture = createMoreCheeseBrandFixture();
        const persistUserData = join(persistFixture.RootDir, 'userdata-scratchpad-persist');
        const persistHarness1 = createRawElectronMock(persistUserData);
        const persistBoot1 = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: persistFixture.StampedPath,
            ElectronModule: persistHarness1.ElectronMod,
            UserDataDir: persistUserData,
        });
        let firstAnchorId = '';
        try {
            const added = (await persistBoot1.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Bring aged gouda samples to Q1 review'
            )) as Record<string, unknown>;
            firstAnchorId = String(added['AnchorId']);
            expect(added['NoteLine']).toBe('Bring aged gouda samples to Q1 review');

            const stateAfterAdd = (await persistBoot1.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as { AnchorCount: number; Anchors: Array<{ AnchorId: string; NoteLine: string }> };
            expect(stateAfterAdd.AnchorCount).toBe(1);
            expect(stateAfterAdd.Anchors).toHaveLength(1);
            expect(stateAfterAdd.Anchors[0]?.NoteLine).toBe('Bring aged gouda samples to Q1 review');

            // Failed StartCapture must NOT discard persisted standalone scratchpad notes
            await expect(
                persistBoot1.NotetakerController!.StartCapture({
                    SessionId: 'fail-sess-1',
                    Title: 'Unavailable Native Audio',
                    Disclosure: {
                        DisclosureMethod: 'Posted To Meeting',
                        DisclosureNoticeText: 'Recording notes.',
                        DisclosurePostedAt: new Date(),
                    },
                })
            ).rejects.toThrow(/audio capture is not available/i);

            const stateAfterFailedStart = (await persistBoot1.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as { AnchorCount: number; Anchors: Array<{ AnchorId: string; NoteLine: string }> };
            expect(stateAfterFailedStart.AnchorCount).toBe(1);
            expect(stateAfterFailedStart.Anchors).toHaveLength(1);
            expect(stateAfterFailedStart.Anchors[0]?.NoteLine).toBe('Bring aged gouda samples to Q1 review');
        } finally {
            persistBoot1.Dispose();
        }

        // Restart app against the same UserDataDir: note survives restart and new notes get unique IDs
        const persistHarness2 = createRawElectronMock(persistUserData);
        const persistBoot2 = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: persistFixture.StampedPath,
            ElectronModule: persistHarness2.ElectronMod,
            UserDataDir: persistUserData,
        });
        try {
            const stateAfterRestart = (await persistBoot2.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as { AnchorCount: number; Anchors: Array<{ AnchorId: string; NoteLine: string }> };
            expect(stateAfterRestart.AnchorCount).toBe(1);
            expect(stateAfterRestart.Anchors).toHaveLength(1);
            expect(stateAfterRestart.Anchors[0]?.AnchorId).toBe(firstAnchorId);
            expect(stateAfterRestart.Anchors[0]?.NoteLine).toBe('Bring aged gouda samples to Q1 review');

            const secondAdded = (await persistBoot2.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Confirm delivery window with logistics'
            )) as Record<string, unknown>;
            expect(secondAdded['AnchorId']).not.toBe(firstAnchorId);

            const stateWithTwo = (await persistBoot2.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerGetState
            )) as { AnchorCount: number; Anchors: Array<{ AnchorId: string; NoteLine: string }> };
            expect(stateWithTwo.AnchorCount).toBe(2);
            expect(stateWithTwo.Anchors.map((a) => a.NoteLine)).toEqual([
                'Bring aged gouda samples to Q1 review',
                'Confirm delivery window with logistics',
            ]);
        } finally {
            persistBoot2.Dispose();
        }

        // F-3: Default Notetaker HUD accelerator must NOT hijack Cmd/Ctrl+Shift+N (Finder/Chrome Incognito)
        // and DesktopPinnedWidgetComponent must render a real interactive scratchpad UI for the HUD placement.
        expect(DEFAULT_NOTETAKER_HUD_SHORTCUT).toBe('CommandOrControl+Alt+Shift+N');
        expect(DEFAULT_NOTETAKER_HUD_SHORTCUT).not.toBe('CommandOrControl+Shift+N');

        const pinnedWidgetSrc = readFileSync(
            join(pkgRoot, 'renderer-app', 'app', 'desktop-pinned-widget.component.ts'),
            'utf8'
        );
        expect(pinnedWidgetSrc).toContain(NOTETAKER_SCRATCHPAD_HUD_PLACEMENT_ID);
        expect(pinnedWidgetSrc).toContain('data-testid="notetaker-scratchpad-hud"');
        expect(pinnedWidgetSrc).toContain('data-testid="notetaker-scratchpad-input"');
        expect(pinnedWidgetSrc).toContain('data-testid="notetaker-scratchpad-submit"');
        expect(pinnedWidgetSrc).toContain('data-testid="notetaker-scratchpad-list"');
        expect(pinnedWidgetSrc).toContain('AddNotetakerScratchpadAnchor');
    });

    it('Cycle 4 F-1: returns publish: null for feed-less brands so app-builder-lib generates no app-update.yml and never falls back to MemberJunction/MJ', async () => {
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const builderMod = (await import(configUrl)) as {
            BuildDesktopPublishConfig: (
                options?: Record<string, unknown>,
                env?: Record<string, string | undefined>
            ) => Array<Record<string, unknown>> | null;
            BuildElectronBuilderConfig: (
                options?: Record<string, unknown>,
                env?: Record<string, string | undefined>
            ) => {
                publish: Array<Record<string, unknown>> | null;
            };
        };

        const noFeedFixture = createMoreCheeseBrandFixture({ IncludeUpdates: false });
        const noFeedPublish = builderMod.BuildDesktopPublishConfig(
            {},
            { MJ_BRAND_CONFIG: noFeedFixture.StampedPath }
        );
        expect(noFeedPublish).toBeNull();

        const noFeedCfg = builderMod.BuildElectronBuilderConfig(
            {},
            { MJ_BRAND_CONFIG: noFeedFixture.StampedPath }
        );
        expect(noFeedCfg.publish).toBeNull();

        // Exercise the real installed app-builder-lib PublishManager resolution pipeline
        // with DesktopApp's actual package.json repository (MemberJunction/MJ) to prove
        // that publish: null produces null (no app-update.yml written).
        const pkgReq = createRequire(join(pkgRoot, 'package.json'));
        const electronBuilderEntry = pkgReq.resolve('electron-builder');
        const ebReq = createRequire(electronBuilderEntry);
        const publishManager = ebReq('app-builder-lib/out/publish/PublishManager.js') as {
            getPublishConfigs: (
                platformPackager: Record<string, unknown>,
                targetSpecificOptions: Record<string, unknown> | null,
                arch: number | null,
                errorIfCannot: boolean
            ) => Promise<Array<Record<string, unknown>> | null>;
            getPublishConfigsForUpdateInfo: (
                packager: Record<string, unknown>,
                publishConfigs: Array<Record<string, unknown>> | null,
                arch: number | null
            ) => Promise<Array<Record<string, unknown>> | null>;
            getAppUpdatePublishConfiguration: (
                packager: Record<string, unknown>,
                targetSpecificOptions: Record<string, unknown> | null,
                arch: number | null,
                errorIfCannot: boolean
            ) => Promise<Record<string, unknown> | null>;
        };

        const fakePackager = {
            config: noFeedCfg,
            platformSpecificBuildOptions: {},
            appInfo: {
                channel: null,
                updaterCacheDirName: 'more-cheese-updater',
            },
            info: {
                config: noFeedCfg,
                appInfo: { channel: null },
                repositoryInfo: Promise.resolve({
                    type: 'github',
                    user: 'MemberJunction',
                    project: 'MJ',
                }),
            },
            expandMacro: (value: string) => value,
        };

        const resolvedConfigs = await publishManager.getPublishConfigs(fakePackager, null, null, false);
        expect(resolvedConfigs).toBeNull();

        const updateInfoConfigs = await publishManager.getPublishConfigsForUpdateInfo(
            fakePackager,
            resolvedConfigs,
            null
        );
        expect(updateInfoConfigs).toBeNull();

        const appUpdateConfig = await publishManager.getAppUpdatePublishConfiguration(
            fakePackager,
            null,
            null,
            false
        );
        expect(appUpdateConfig).toBeNull();

        // Guard contrast: prove that the old `publish: []` would have leaked MemberJunction/MJ
        const leakyPackager = {
            ...fakePackager,
            config: { ...noFeedCfg, publish: [] },
            info: { ...fakePackager.info, config: { ...noFeedCfg, publish: [] } },
        };
        const leakyAppUpdateConfig = await publishManager.getAppUpdatePublishConfiguration(
            leakyPackager,
            null,
            null,
            false
        );
        expect(leakyAppUpdateConfig).toMatchObject({
            provider: 'github',
            owner: 'MemberJunction',
            repo: 'MJ',
        });
    });

    it('Cycle 4 F-2: broadcasts NotetakerStateChanged to the open Scratchpad HUD pinned-widget window when another window adds a scratchpad anchor', async () => {
        const fixture = createMoreCheeseBrandFixture();
        const userDataDir = join(fixture.RootDir, 'userdata-hud-broadcast');
        const harness = createRawElectronMock(userDataDir);

        const booted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: harness.ElectronMod,
            UserDataDir: userDataDir,
        });
        try {
            const mainWindowId = harness.CreatedWindows[0]?.id;
            const mainWindowCount = harness.CreatedWindows.length;
            expect(
                await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud)
            ).toBe(true);
            expect(harness.CreatedWindows.length).toBe(mainWindowCount + 1);

            const hudWindow = harness.CreatedWindows.at(-1);
            expect(hudWindow).toBeDefined();
            const hudWindowId = hudWindow!.id;
            expect(hudWindowId).not.toBe(mainWindowId);

            const priorHudEvents = harness.SentMessages.filter(
                (m) =>
                    m.WindowId === hudWindowId &&
                    m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            ).length;

            // Add an anchor from another window (main window IPC path) while the Scratchpad HUD is open
            await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Broadcast note from main window'
            );

            const hudEventsAfterAdd = harness.SentMessages.filter(
                (m) =>
                    m.WindowId === hudWindowId &&
                    m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            );
            expect(hudEventsAfterAdd.length).toBeGreaterThan(priorHudEvents);

            const latestPayload = hudEventsAfterAdd.at(-1)?.Payload as {
                AnchorCount?: number;
                ScratchpadHudVisible?: boolean;
                Anchors?: Array<{ NoteLine?: string }>;
            };
            expect(latestPayload?.AnchorCount).toBe(1);
            expect(latestPayload?.ScratchpadHudVisible).toBe(true);
            expect(latestPayload?.Anchors).toEqual([
                expect.objectContaining({ NoteLine: 'Broadcast note from main window' }),
            ]);

            // Closing the HUD window must keep future broadcasts safe (no throws on destroyed pinned window)
            hudWindow!.close();
            await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'Second note after HUD closed'
            );
            const postCloseHudEvents = harness.SentMessages.filter(
                (m) =>
                    m.WindowId === hudWindowId &&
                    m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            );
            expect(postCloseHudEvents.length).toBe(hudEventsAfterAdd.length);
        } finally {
            booted.Dispose();
        }
    });

    it('Cycle 2 F-1: hides Inbox quick-launch entries when a connected workspace lacks an active Inbox app and restores them when available or disconnected', async () => {
        // Pure workspace application catalog detection
        expect(
            HasInboxApplication([
                { Name: 'Home', Path: 'home', Status: 'Active' },
                { Name: 'Data Explorer', Path: 'data-explorer', Status: 'Active' },
                { Name: 'Notetaker', Path: 'notetaker', Status: 'Active' },
            ])
        ).toBe(false);
        expect(
            HasInboxApplication([{ Name: 'Inbox', Path: 'inbox', Status: 'Disabled' }])
        ).toBe(false);
        expect(
            HasInboxApplication([{ Name: 'Unified Inbox', Path: 'inbox', Status: 'Active' }])
        ).toBe(true);
        expect(
            HasInboxApplication([{ Name: 'Inbox', Path: 'custom-inbox', Status: 'Active' }])
        ).toBe(true);

        // Quick Summon preset filtering hides jump-inbox only when InboxAvailable === false
        expect(FilterQuickJumpPresets(DEFAULT_QUICK_JUMPS).map((p) => p.Id)).toContain('jump-inbox');
        expect(
            FilterQuickJumpPresets(DEFAULT_QUICK_JUMPS, '', { InboxAvailable: true }).map((p) => p.Id)
        ).toContain('jump-inbox');
        expect(
            FilterQuickJumpPresets(DEFAULT_QUICK_JUMPS, '', { InboxAvailable: false }).map((p) => p.Id)
        ).not.toContain('jump-inbox');
        expect(
            FilterQuickJumpPresets(DEFAULT_QUICK_JUMPS, 'inbox', { InboxAvailable: false })
        ).toEqual([]);
        expect(
            FilterQuickJumpPresets(DEFAULT_QUICK_JUMPS, 'notetaker', { InboxAvailable: false }).map((p) => p.Id)
        ).toEqual(['jump-notetaker']);

        // End-to-end main-process IPC + Tray menu gating
        const fixture = createMoreCheeseBrandFixture();
        const userDataDir = join(fixture.RootDir, 'userdata-inbox-gating');
        const harness = createRawElectronMock(userDataDir);
        const booted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: harness.ElectronMod,
            UserDataDir: userDataDir,
        });
        try {
            const getLatestTrayIds = (): string[] =>
                (harness.TrayMenus.at(-1) ?? []).map((item) => String(Reflect.get(item, 'id') ?? ''));

            // Initial disconnected state exposes Open Inbox until workspace capabilities say otherwise
            expect(getLatestTrayIds()).toContain('tray-open-inbox');

            // Invalid non-boolean InboxAvailable payload is rejected
            await expect(
                booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, {
                    ConnectionStatus: 'connected',
                    InboxAvailable: 'no',
                })
            ).rejects.toThrow(/InboxAvailable/i);

            // Connected workspace without Inbox hides tray-open-inbox and broadcasts InboxAvailable: false
            const hiddenSummary = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionUpdateSummary,
                {
                    ConnectionStatus: 'connected',
                    InboxAvailable: false,
                }
            )) as Record<string, unknown>;
            expect(hiddenSummary['InboxAvailable']).toBe(false);
            expect(getLatestTrayIds()).not.toContain('tray-open-inbox');

            // Connected workspace with Inbox restores tray-open-inbox
            const shownSummary = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionUpdateSummary,
                {
                    ConnectionStatus: 'connected',
                    InboxAvailable: true,
                }
            )) as Record<string, unknown>;
            expect(shownSummary['InboxAvailable']).toBe(true);
            expect(getLatestTrayIds()).toContain('tray-open-inbox');

            // Hide again, then disconnect: InboxAvailable clears back to unknown (tray-open-inbox restored)
            await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, {
                ConnectionStatus: 'connected',
                InboxAvailable: false,
            });
            expect(getLatestTrayIds()).not.toContain('tray-open-inbox');

            const disconnectedSummary = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionUpdateSummary,
                {
                    ConnectionStatus: 'disconnected',
                }
            )) as Record<string, unknown>;
            expect(disconnectedSummary['InboxAvailable']).toBeUndefined();
            expect(getLatestTrayIds()).toContain('tray-open-inbox');

            // Hide again, then switch workspace: OnWorkspaceChanged resets InboxAvailable cleanly
            await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.CompanionUpdateSummary, {
                ConnectionStatus: 'connected',
                InboxAvailable: false,
            });
            expect(getLatestTrayIds()).not.toContain('tray-open-inbox');

            await booted.AppShell.SwitchWorkspace();
            const afterSwitchState = (await booted.IpcRouter.InvokeChannel(
                DESKTOP_IPC_CHANNELS.CompanionGetState
            )) as { Summary?: Record<string, unknown> };
            expect(afterSwitchState.Summary?.['InboxAvailable']).toBeUndefined();
            expect(getLatestTrayIds()).toContain('tray-open-inbox');
        } finally {
            booted.Dispose();
        }

        // Verify Quick Summon, Tray Popover, and Shell App wire capability gating cleanly
        const quickSummonSrc = readFileSync(
            join(pkgRoot, 'renderer-app', 'app', 'desktop-quick-summon.component.ts'),
            'utf8'
        );
        expect(quickSummonSrc).toContain('FilterQuickJumpPresets');
        expect(quickSummonSrc).toContain('InboxAvailable: summary.InboxAvailable');

        const trayPopoverSrc = readFileSync(
            join(pkgRoot, 'renderer-app', 'app', 'desktop-tray-popover.component.ts'),
            'utf8'
        );
        expect(trayPopoverSrc).toContain('summary.InboxAvailable !== false');

        const shellAppSrc = readFileSync(
            join(pkgRoot, 'renderer-app', 'app', 'desktop-shell-app.component.ts'),
            'utf8'
        );
        expect(shellAppSrc).toContain('HasInboxApplication(state.Applications)');

        const presetsSrc = readFileSync(
            join(pkgRoot, 'src', 'main', 'desktop-quick-summon-presets.ts'),
            'utf8'
        );
        expect(presetsSrc).not.toContain('Every entry targets a real MemberJunction Explorer route');
    });

    it('resolves branded package.json homepage via docsUrl -> associatedDomains -> explorerUrl and fails fast instead of falling back to memberjunction.org (Cycle 3 F-1)', async () => {
        const prepareUrl = pathToFileURL(join(pkgRoot, 'scripts', 'prepare-package.mjs')).href;
        const prepareMod = (await import(prepareUrl)) as {
            PrepareDesktopPackageStage: (opts: {
                pkgRoot?: string;
                stageDir?: string;
                brandConfigPath?: string;
                env?: Record<string, string | undefined>;
            }) => { stageDir: string; runtimePackageJson: Record<string, unknown> };
            ResolveDesktopPackageHomepage: (opts: {
                loadedBrand: { payload: Record<string, unknown> } | null;
                safeBrandRuntime: Record<string, unknown>;
                env?: Record<string, string | undefined>;
                sourcePkg?: Record<string, unknown>;
            }) => string;
        };

        const tempRoot = mkdtempSync(join(tmpdir(), 'mj-desktop-cs2-homepage-f1-'));
        tempDirs.push(tempRoot);

        // 1. Brand with no homepageUrl/supportUrl falls back to links.docsUrl
        const docsOnlyPath = join(tempRoot, 'brand-docs-only.json');
        writeFileSync(
            docsOnlyPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'more-cheese-docs',
                displayName: 'More Cheese',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['app.morecheese.example'],
                },
                links: {
                    docsUrl: 'https://docs.morecheese.example',
                },
            }),
            'utf8'
        );
        const docsOnlyStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(tempRoot, '.stage-docs-only'),
            brandConfigPath: docsOnlyPath,
            env: {},
        });
        expect(docsOnlyStage.runtimePackageJson['homepage']).toBe('https://docs.morecheese.example');
        expect(String(docsOnlyStage.runtimePackageJson['homepage'])).not.toMatch(/memberjunction/i);

        // 2. Brand with NO links falls back to https://<first associatedDomain> (including applinks: normalization)
        const noLinksWithDomainPath = join(tempRoot, 'brand-no-links-domain.json');
        writeFileSync(
            noLinksWithDomainPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'more-cheese-domain',
                displayName: 'More Cheese',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['applinks:portal.morecheese.example'],
                },
            }),
            'utf8'
        );
        const noLinksDomainStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(tempRoot, '.stage-no-links-domain'),
            brandConfigPath: noLinksWithDomainPath,
            env: {},
        });
        expect(noLinksDomainStage.runtimePackageJson['homepage']).toBe('https://portal.morecheese.example');
        const stagedPkgDisk = JSON.parse(
            readFileSync(join(noLinksDomainStage.stageDir, 'package.json'), 'utf8')
        ) as { homepage?: string };
        expect(stagedPkgDisk.homepage).toBe('https://portal.morecheese.example');

        // 3. Brand with NO links and NO associatedDomains falls back to non-loopback https api.explorerUrl origin
        const explorerOnlyPath = join(tempRoot, 'brand-explorer-only.json');
        writeFileSync(
            explorerOnlyPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'more-cheese-explorer',
                displayName: 'More Cheese',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                    explorerUrl: 'https://explorer.morecheese.example/workspace',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: [],
                },
            }),
            'utf8'
        );
        const explorerOnlyStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(tempRoot, '.stage-explorer-only'),
            brandConfigPath: explorerOnlyPath,
            env: {},
        });
        expect(explorerOnlyStage.runtimePackageJson['homepage']).toBe('https://explorer.morecheese.example');

        // 4. Brand with NO links, NO associatedDomains, and NO https explorerUrl fails fast at staging time
        //    instead of dropping `homepage` and letting electron-builder inherit devMetadata.homepage (memberjunction.org)
        const bareBrandFixture = createMoreCheeseBrandFixture({ IncludeLinks: false });
        expect(() =>
            prepareMod.PrepareDesktopPackageStage({
                pkgRoot,
                stageDir: join(tempRoot, '.stage-bare-fail'),
                brandConfigPath: bareBrandFixture.StampedPath,
                env: {},
            })
        ).toThrow(/without a resolvable homepage URL/i);

        // 5. Explicit MJ_DESKTOP_HOMEPAGE env override satisfies a brand with no links/domains cleanly
        const envOverrideStage = prepareMod.PrepareDesktopPackageStage({
            pkgRoot,
            stageDir: join(tempRoot, '.stage-env-override'),
            brandConfigPath: bareBrandFixture.StampedPath,
            env: { MJ_DESKTOP_HOMEPAGE: 'https://custom.morecheese.example' },
        });
        expect(envOverrideStage.runtimePackageJson['homepage']).toBe('https://custom.morecheese.example');

        // 6. Invalid MJ_DESKTOP_HOMEPAGE is rejected loudly
        expect(() =>
            prepareMod.ResolveDesktopPackageHomepage({
                loadedBrand: { payload: { slug: 'more-cheese-icf' } },
                safeBrandRuntime: { slug: 'more-cheese-icf' },
                env: { MJ_DESKTOP_HOMEPAGE: 'javascript:alert(1)' },
                sourcePkg: { homepage: 'https://memberjunction.org' },
            })
        ).toThrow(/Invalid MJ_DESKTOP_HOMEPAGE/i);

        // 7. Unbranded default build retains MemberJunction homepage
        expect(
            prepareMod.ResolveDesktopPackageHomepage({
                loadedBrand: null,
                safeBrandRuntime: { slug: 'memberjunction' },
                env: {},
                sourcePkg: { homepage: 'https://memberjunction.org' },
            })
        ).toBe('https://memberjunction.org');
    });

    it('Cycle 4 F-1: isolates Notetaker scratchpad notes per workspace partition, redacts Anchors from remote Explorer origins, and deletes notes on RemoveWorkspace', async () => {
        const rootDir = mkdtempSync(join(tmpdir(), 'mj-desktop-cs2-nt-isolation-'));
        tempDirs.push(rootDir);
        const brandPath = join(rootDir, 'brand-multi-ws.json');
        writeFileSync(
            brandPath,
            JSON.stringify({
                schemaVersion: '1.0',
                slug: 'more-cheese-multi',
                displayName: 'More Cheese',
                productName: 'More Cheese Desktop',
                distributionTier: 'client-store',
                api: {
                    defaultServerUrl: 'https://api.morecheese.example/graphql',
                    allowServerSwitching: true,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['ws-a.morecheese.example', 'ws-b.morecheese.example'],
                },
                links: {
                    homepageUrl: 'https://morecheese.example',
                },
                openApps: [],
            }),
            'utf8'
        );
        const userDataDir = join(rootDir, 'userdata-nt-iso');
        const harness = createRawElectronMock(userDataDir);

        const booted = await StartDesktopElectronApp({
            Argv: ['more-cheese'],
            BrandConfigPath: brandPath,
            ElectronModule: harness.ElectronMod,
            UserDataDir: userDataDir,
        });

        const invokeAsOrigin = async (
            channel: string,
            origin: string,
            payload?: JsonValue,
            senderWebContents?: object
        ): Promise<JsonValue | void> => {
            const handler = harness.IpcHandlers.get(channel);
            expect(handler).toBeDefined();
            return handler!(
                {
                    senderFrame: { origin, url: `${origin}/` },
                    ...(senderWebContents ? { sender: senderWebContents } : {}),
                },
                payload
            );
        };

        try {
            // Connect to Workspace A and open the always-on-top Scratchpad HUD (app://mj-shell/widget.html)
            const wsA = await booted.AppShell.ConnectToWorkspace('https://ws-a.morecheese.example');
            const wsAMainWin = booted.AppShell.MainWindow!;
            expect(
                await booted.IpcRouter.InvokeChannel(DESKTOP_IPC_CHANNELS.NotetakerToggleScratchpadHud)
            ).toBe(true);
            const hudWin = harness.CreatedWindows.at(-1)!;
            expect(hudWin.webContents.getURL?.()).toMatch(/^app:\/\/mj-shell\/widget\.html/i);

            // Add a private scratchpad note while connected to Workspace A
            const addedA = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'app://mj-shell',
                'Secret Q4 acquisition target in Workspace A',
                hudWin.webContents
            )) as Record<string, unknown>;
            expect(addedA['NoteLine']).toBe('Secret Q4 acquisition target in Workspace A');

            // Local HUD (app://mj-shell) reads full Anchors for Workspace A
            const hudStateA = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                'app://mj-shell',
                undefined,
                hudWin.webContents
            )) as { AnchorCount: number; Anchors?: Array<{ NoteLine: string }> };
            expect(hudStateA.AnchorCount).toBe(1);
            expect(hudStateA.Anchors?.map((a) => a.NoteLine)).toEqual([
                'Secret Q4 acquisition target in Workspace A',
            ]);

            // Defense in depth: Workspace A's own remote Explorer origin receives AnchorCount only — never Anchors text
            const remoteStateA = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                wsA.ExplorerOrigin,
                undefined,
                wsAMainWin
            )) as Record<string, unknown>;
            expect(remoteStateA['AnchorCount']).toBe(1);
            expect(remoteStateA).not.toHaveProperty('Anchors');

            // Switch to Workspace B on a different origin
            const preSwitchMsgCount = harness.SentMessages.length;
            const wsB = await booted.AppShell.ConnectToWorkspace('https://ws-b.morecheese.example');
            const wsBMainWinId = booted.AppShell.MainWindow!.Id;
            expect(wsB.PartitionId).not.toBe(wsA.PartitionId);

            // Workspace B's remote Explorer GetState sees 0 anchors and NO Anchors property
            const remoteStateB = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                wsB.ExplorerOrigin
            )) as Record<string, unknown>;
            expect(remoteStateB['AnchorCount']).toBe(0);
            expect(remoteStateB).not.toHaveProperty('Anchors');
            expect(JSON.stringify(remoteStateB)).not.toContain('Secret Q4 acquisition target');

            // Local HUD GetState on Workspace B also contains NONE of A's notes
            const hudStateB = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                'app://mj-shell',
                undefined,
                hudWin.webContents
            )) as { AnchorCount: number; Anchors?: Array<{ NoteLine: string }> };
            expect(hudStateB.AnchorCount).toBe(0);
            expect(hudStateB.Anchors).toEqual([]);

            // Add a Workspace B note and verify broadcasts to Workspace B's remote window never carry Anchors
            await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerAddScratchpadAnchor,
                'app://mj-shell',
                'Public roadmap note in Workspace B',
                hudWin.webContents
            );

            const postSwitchNotetakerBroadcasts = harness.SentMessages.slice(preSwitchMsgCount).filter(
                (m) => m.Channel === DESKTOP_IPC_CHANNELS.NotetakerStateChanged
            );
            expect(postSwitchNotetakerBroadcasts.length).toBeGreaterThan(0);
            for (const msg of postSwitchNotetakerBroadcasts) {
                expect(JSON.stringify(msg.Payload)).not.toContain('Secret Q4 acquisition target');
            }
            const wsBRemoteBroadcasts = postSwitchNotetakerBroadcasts.filter((m) => m.WindowId === wsBMainWinId);
            expect(wsBRemoteBroadcasts.length).toBeGreaterThan(0);
            for (const msg of wsBRemoteBroadcasts) {
                expect(msg.Payload as Record<string, unknown>).not.toHaveProperty('Anchors');
            }
            const hudBroadcastsInB = postSwitchNotetakerBroadcasts.filter((m) => m.WindowId === hudWin.id);
            expect(hudBroadcastsInB.length).toBeGreaterThan(0);
            const latestHudInB = hudBroadcastsInB.at(-1)?.Payload as {
                AnchorCount?: number;
                Anchors?: Array<{ NoteLine: string }>;
            };
            expect(latestHudInB.AnchorCount).toBe(1);
            expect(latestHudInB.Anchors?.map((a) => a.NoteLine)).toEqual([
                'Public roadmap note in Workspace B',
            ]);

            // Switch back to Workspace A: A's original note returns in the HUD, B's note is absent,
            // and remote Explorer still receives AnchorCount only
            await booted.AppShell.SwitchWorkspace(wsA.Id);
            const hudStateBackInA = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                'app://mj-shell',
                undefined,
                hudWin.webContents
            )) as { AnchorCount: number; Anchors?: Array<{ NoteLine: string }> };
            expect(hudStateBackInA.AnchorCount).toBe(1);
            expect(hudStateBackInA.Anchors?.map((a) => a.NoteLine)).toEqual([
                'Secret Q4 acquisition target in Workspace A',
            ]);
            const remoteStateBackInA = (await invokeAsOrigin(
                DESKTOP_IPC_CHANNELS.NotetakerGetState,
                wsA.ExplorerOrigin
            )) as Record<string, unknown>;
            expect(remoteStateBackInA['AnchorCount']).toBe(1);
            expect(remoteStateBackInA).not.toHaveProperty('Anchors');

            // Verify persisted scoped file exists on disk for Workspace A before removal
            const wsAFilePath = join(
                userDataDir,
                `${BuildScopedNotetakerScratchpadKey(wsA.PartitionId)}.json`
            );
            const wsBFilePath = join(
                userDataDir,
                `${BuildScopedNotetakerScratchpadKey(wsB.PartitionId)}.json`
            );
            expect(existsSync(wsAFilePath)).toBe(true);
            expect(existsSync(wsBFilePath)).toBe(true);

            // Restart directly into active Workspace A to verify initial workspace scope loads at boot
            booted.Dispose();
            const harnessRestart = createRawElectronMock(userDataDir);
            const rebooted = await StartDesktopElectronApp({
                Argv: ['more-cheese'],
                BrandConfigPath: brandPath,
                ElectronModule: harnessRestart.ElectronMod,
                UserDataDir: userDataDir,
            });
            try {
                const rebootHudState = (await rebooted.IpcRouter.InvokeChannel(
                    DESKTOP_IPC_CHANNELS.NotetakerGetState,
                    undefined,
                    { SenderOrigin: 'app://mj-shell' }
                )) as { AnchorCount: number; Anchors?: Array<{ NoteLine: string }> };
                expect(rebootHudState.AnchorCount).toBe(1);
                expect(rebootHudState.Anchors?.map((a) => a.NoteLine)).toEqual([
                    'Secret Q4 acquisition target in Workspace A',
                ]);

                // Remove Workspace A: its scoped scratchpad notes are deleted from disk while B's remain intact
                expect(await rebooted.AppShell.RemoveWorkspace(wsA.Id)).toBe(true);
                expect(existsSync(wsAFilePath)).toBe(false);
                expect(existsSync(wsBFilePath)).toBe(true);

                // Active workspace switched to B after removing A, so B's note is now active in the HUD
                const afterRemoveHudState = (await rebooted.IpcRouter.InvokeChannel(
                    DESKTOP_IPC_CHANNELS.NotetakerGetState,
                    undefined,
                    { SenderOrigin: 'app://mj-shell' }
                )) as { AnchorCount: number; Anchors?: Array<{ NoteLine: string }> };
                expect(afterRemoveHudState.AnchorCount).toBe(1);
                expect(afterRemoveHudState.Anchors?.map((a) => a.NoteLine)).toEqual([
                    'Public roadmap note in Workspace B',
                ]);
            } finally {
                rebooted.Dispose();
            }
        } finally {
            booted.Dispose();
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    });
});
