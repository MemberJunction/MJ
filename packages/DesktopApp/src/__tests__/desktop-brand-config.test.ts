import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_DESKTOP_BRAND_DISPLAY_NAME,
    DEFAULT_DESKTOP_BRAND_SCHEME,
    NormalizeDesktopExplorerUrl,
    ResolveDesktopRuntimeBrandBundle,
    SanitizeDesktopRuntimeBrandConfig,
} from '../main/desktop-brand-config.js';
import { KeychainAuthAdapter } from '../adapters/keychain-auth-adapter.js';
import {
    CreateDefaultLocalAssetProtocolHandler,
    StartDesktopElectronApp,
    type RawElectronBrowserWindow,
    type RawElectronMainModule,
} from '../main/electron-main.js';
import { DEFAULT_SHELL_CONTENT_SECURITY_POLICY } from '../main/local-asset-protocol.js';
import { ExtractMjDeepLinkFromArgv, ParseMjDeepLink } from '../main/notifications-and-deeplinks.js';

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

function createStampedFixtureDir(): {
    readonly RootDir: string;
    readonly StampedPath: string;
    readonly IcnsPath: string;
    readonly IcoPath: string;
    readonly IconsDir: string;
} {
    const rootDir = mkdtempSync(join(tmpdir(), 'mj-desktop-brand-3a-'));
    tempDirs.push(rootDir);

    const desktopAssetsDir = join(rootDir, 'assets', 'desktop');
    const iconsDir = join(desktopAssetsDir, 'icons');
    mkdirSync(iconsDir, { recursive: true });
    const icnsPath = join(desktopAssetsDir, 'icon.icns');
    const icoPath = join(desktopAssetsDir, 'icon.ico');
    writeFileSync(icnsPath, Buffer.from('icns\x00\x00\x00\x08', 'binary'));
    writeFileSync(icoPath, Buffer.from([0, 0, 1, 0, 1, 0]));

    const stampedPath = join(rootDir, 'brand-stamped.json');
    writeFileSync(
        stampedPath,
        JSON.stringify(
            {
                schemaVersion: '1.0',
                target: 'all',
                slug: 'acme-member-hub',
                displayName: 'Acme Member Hub',
                brandKitId: null,
                distributionTier: 'client-store',
                api: {
                    defaultServerUrl: 'https://api.acme-assoc.org',
                    allowServerSwitching: false,
                    authDiscoveryMode: 'catalog',
                },
                identity: {
                    urlScheme: 'acmemembers',
                    associatedDomains: ['app.acme-assoc.org'],
                    ios: {
                        bundleIdentifier: 'org.acmeassoc.members',
                        appleTeamId: 'SECRETTEAM',
                        appStoreId: '9876543210',
                    },
                    android: { package: 'org.acmeassoc.members' },
                    desktop: {
                        appId: 'org.acmeassoc.desktop',
                        productName: 'Acme Member Hub',
                        executableName: 'acme-member-hub',
                        linuxDesktopName: 'Acme Member Hub',
                    },
                },
                themeFallback: {
                    primary: '#0F2A44',
                    accent: '#E86F3A',
                    neutralChroma: 0.025,
                    radius: 10,
                },
                capabilities: {
                    tabs: ['home', 'chats', 'apps', 'you'],
                    desktopControlEnabled: false,
                    realtimeVoiceEnabled: true,
                },
                updates: {
                    mobileChannel: 'acme-member-hub-prod',
                    desktopFeedUrl: 'https://updates.acme-assoc.org/desktop',
                    desktopChannel: 'stable',
                },
                openApps: [
                    {
                        packageName: '@acme-assoc/ng-member-directory',
                        moduleName: 'MemberDirectoryModule',
                        displayName: 'Member Directory',
                        routePath: 'member-directory',
                        enabled: true,
                    },
                ],
                assets: {
                    splashBackgroundColor: '#0F2A44',
                    desktop: {
                        buildResourcesDir: desktopAssetsDir,
                        icnsPath,
                        icoPath,
                        linuxIconsDir: iconsDir,
                    },
                },
            },
            null,
            2
        ),
        'utf8'
    );

    return { RootDir: rootDir, StampedPath: stampedPath, IcnsPath: icnsPath, IcoPath: icoPath, IconsDir: iconsDir };
}

describe('Slice 3A: DesktopApp MJ_BRAND_CONFIG & app://mj-shell/brand-config.json', () => {
    it('stamps electron-builder.config.mjs from MJ_BRAND_CONFIG with zero edits to MJ Core', async () => {
        const fixture = createStampedFixtureDir();
        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const mod = (await import(configUrl)) as {
            BuildElectronBuilderConfig: (
                options?: Record<string, string>,
                env?: Record<string, string | undefined>
            ) => {
                appId: string;
                productName: string;
                protocols: Array<{ schemes: string[] }>;
                publish: Array<{ provider: string; url?: string; channel?: string }>;
                mac: { icon: string };
                win: { icon: string };
                linux: { executableName: string; icon: string; desktop: { entry: { Name: string; MimeType: string } } };
            };
        };

        const stampedCfg = mod.BuildElectronBuilderConfig({}, { MJ_BRAND_CONFIG: fixture.StampedPath });
        expect(stampedCfg.appId).toBe('org.acmeassoc.desktop');
        expect(stampedCfg.productName).toBe('Acme Member Hub');
        expect(stampedCfg.protocols[0]?.schemes).toEqual(['acmemembers']);
        expect(stampedCfg.publish[0]).toMatchObject({
            provider: 'generic',
            url: 'https://updates.acme-assoc.org/desktop',
            channel: 'stable',
        });
        expect(stampedCfg.mac.icon).toBe(fixture.IcnsPath);
        expect(stampedCfg.win.icon).toBe(fixture.IcoPath);
        expect(stampedCfg.linux.icon).toBe(fixture.IconsDir);
        expect(stampedCfg.linux.executableName).toBe('acme-member-hub');
        expect(stampedCfg.linux.desktop.entry.Name).toBe('Acme Member Hub');
        expect(stampedCfg.linux.desktop.entry.MimeType).toBe('x-scheme-handler/acmemembers;');

        // Opus P1-3 round-trip: packaged assets/brand-config.json written by BuildSafeDesktopBrandRuntimeConfig
        // preserves exact builder appId parity with ResolveDesktopRuntimeBrandBundle().AppId (even with empty runtime env).
        const fullMod = (await import(configUrl)) as {
            LoadDesktopBrandConfig: (env?: Record<string, string | undefined>, explicitPath?: string) => unknown;
            BuildSafeDesktopBrandRuntimeConfig: (
                loadedBrand: unknown,
                options?: Record<string, string>,
                env?: Record<string, string | undefined>
            ) => Record<string, unknown>;
        };
        const loaded = fullMod.LoadDesktopBrandConfig({ MJ_BRAND_CONFIG: fixture.StampedPath });
        const packagedJson = fullMod.BuildSafeDesktopBrandRuntimeConfig(loaded, {}, {});
        const packagedPath = join(fixture.RootDir, 'packaged-brand-config.json');
        writeFileSync(packagedPath, JSON.stringify(packagedJson, null, 2), 'utf8');
        expect(ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: packagedPath, Env: {} }).AppId).toBe(
            stampedCfg.appId
        );

        // Also verify MJ_DESKTOP_APP_ID override round-trips cleanly through the packaged projection
        const envOverride = { MJ_BRAND_CONFIG: fixture.StampedPath, MJ_DESKTOP_APP_ID: 'org.acme.override.desktop' };
        const overrideBuilderCfg = mod.BuildElectronBuilderConfig({}, envOverride);
        const overridePackagedJson = fullMod.BuildSafeDesktopBrandRuntimeConfig(loaded, {}, envOverride);
        const overridePackagedPath = join(fixture.RootDir, 'packaged-override-brand-config.json');
        writeFileSync(overridePackagedPath, JSON.stringify(overridePackagedJson, null, 2), 'utf8');
        expect(overrideBuilderCfg.appId).toBe('org.acme.override.desktop');
        expect(ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: overridePackagedPath, Env: {} }).AppId).toBe(
            overrideBuilderCfg.appId
        );
    });

    it('sanitizes runtime brand config to exclude Apple Team IDs, signing secrets, and host paths', () => {
        const fixture = createStampedFixtureDir();
        const bundle = ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: fixture.StampedPath });
        const serialized = JSON.stringify(bundle.RuntimeConfig);

        expect(bundle.AppId).toBe('org.acmeassoc.desktop');
        expect(bundle.RuntimeConfig.slug).toBe('acme-member-hub');
        expect(bundle.RuntimeConfig.displayName).toBe('Acme Member Hub');
        expect(bundle.RuntimeConfig.api.defaultServerUrl).toBe('https://api.acme-assoc.org');
        expect(bundle.RuntimeConfig.api.allowServerSwitching).toBe(false);
        expect(bundle.RuntimeConfig.identity.urlScheme).toBe('acmemembers');
        expect(bundle.RuntimeConfig.themeFallback.primary).toBe('#0F2A44');
        expect(bundle.RuntimeConfig.openApps).toHaveLength(1);
        expect(bundle.UpdateDefaults).toEqual({
            FeedUrl: 'https://updates.acme-assoc.org/desktop',
            Channel: 'stable',
        });

        expect(serialized).not.toContain('SECRETTEAM');
        expect(serialized).not.toContain('9876543210');
        expect(serialized).not.toContain(fixture.RootDir);

        // Fallback when raw input is null/invalid
        const fallback = SanitizeDesktopRuntimeBrandConfig(null);
        expect(fallback.displayName).toBe(DEFAULT_DESKTOP_BRAND_DISPLAY_NAME);
        expect(fallback.identity.urlScheme).toBe(DEFAULT_DESKTOP_BRAND_SCHEME);
    });

    it('serves app://mj-shell/brand-config.json and open-apps-manifest.json with strict CSP and SHA-384 SRI', async () => {
        const fixture = createStampedFixtureDir();
        const defaultHandler = await CreateDefaultLocalAssetProtocolHandler();
        const defaultRes = await defaultHandler.HandleRequest({
            Url: 'app://mj-shell/brand-config.json',
            Method: 'GET',
        });
        expect(defaultRes.StatusCode).toBe(200);
        expect(defaultRes.Headers['Content-Type']).toBe('application/json; charset=utf-8');
        expect(defaultRes.Headers['Content-Security-Policy']).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);
        expect(defaultRes.Headers['X-MJ-SRI-Verified']).toMatch(/^sha384-/);
        const defaultBody = JSON.parse(new TextDecoder().decode(defaultRes.Body)) as {
            displayName: string;
            identity: { urlScheme: string };
        };
        expect(defaultBody.displayName).toBe('MemberJunction Desktop');
        expect(defaultBody.identity.urlScheme).toBe('mj');

        const brandedHandler = await CreateDefaultLocalAssetProtocolHandler({
            BrandConfigPath: fixture.StampedPath,
        });
        const brandRes = await brandedHandler.HandleRequest({
            Url: 'app://mj-shell/brand-config.json',
            Method: 'GET',
        });
        expect(brandRes.StatusCode).toBe(200);
        const brandText = new TextDecoder().decode(brandRes.Body);
        expect(brandText).not.toContain('SECRETTEAM');
        const brandJson = JSON.parse(brandText) as {
            slug: string;
            displayName: string;
            api: { defaultServerUrl: string };
        };
        expect(brandJson.slug).toBe('acme-member-hub');
        expect(brandJson.displayName).toBe('Acme Member Hub');
        expect(brandJson.api.defaultServerUrl).toBe('https://api.acme-assoc.org');

        const appsRes = await brandedHandler.HandleRequest({
            Url: 'app://mj-shell/open-apps-manifest.json',
            Method: 'GET',
        });
        expect(appsRes.StatusCode).toBe(200);
        const appsJson = JSON.parse(new TextDecoder().decode(appsRes.Body)) as {
            brandSlug: string;
            openApps: Array<{ packageName: string }>;
        };
        expect(appsJson.brandSlug).toBe('acme-member-hub');
        expect(appsJson.openApps[0]?.packageName).toBe('@acme-assoc/ng-member-directory');
    });

    it('sanitizes CSS-breaking slug, fontFamily, fontFamilyMono, and invalid urlScheme', () => {
        const sanitized = SanitizeDesktopRuntimeBrandConfig({
            slug: 'acme"] { display: none; } [x="',
            displayName: 'Acme Test',
            identity: {
                urlScheme: 'javascript:alert(1)',
                associatedDomains: [],
            },
            themeFallback: {
                primary: '#0F2A44',
                fontFamily: 'Inter; } body { display: none',
                fontFamilyMono: 'JetBrains Mono; color: red',
            },
        });
        expect(sanitized.slug).toBe('memberjunction');
        expect(sanitized.identity.urlScheme).toBe(DEFAULT_DESKTOP_BRAND_SCHEME);
        expect(sanitized.themeFallback.fontFamily).toBeUndefined();
        expect(sanitized.themeFallback.fontFamilyMono).toBeUndefined();

        const validFonts = SanitizeDesktopRuntimeBrandConfig({
            slug: 'acme-member-hub',
            displayName: 'Acme Test',
            identity: { urlScheme: 'acmemembers', associatedDomains: [] },
            themeFallback: {
                primary: '#0F2A44',
                fontFamily: "'Inter', system-ui, sans-serif",
                fontFamilyMono: "'JetBrains Mono', monospace",
            },
        });
        expect(validFonts.slug).toBe('acme-member-hub');
        expect(validFonts.identity.urlScheme).toBe('acmemembers');
        expect(validFonts.themeFallback.fontFamily).toBe("'Inter', system-ui, sans-serif");
        expect(validFonts.themeFallback.fontFamilyMono).toBe("'JetBrains Mono', monospace");
    });

    it('routes branded urlScheme deep links/PKCE and fails closed when desktopControlEnabled is false', async () => {
        const fixture = createStampedFixtureDir();
        const userDataDir = join(fixture.RootDir, 'userdata');
        const registeredSchemes: string[] = [];
        const openedExternalUrls: string[] = [];

        class FakeBrowserWindow implements RawElectronBrowserWindow {
            public readonly id = 1;
            public readonly webContents = {
                send: () => undefined,
                capturePage: async () => ({ toPNG: () => Uint8Array.from([137, 80, 78, 71]) }),
                setWindowOpenHandler: () => undefined,
                on: () => undefined,
            };
            private destroyed = false;
            public async loadURL(): Promise<void> {
                return;
            }
            public show(): void {
                return;
            }
            public hide(): void {
                return;
            }
            public focus(): void {
                return;
            }
            public close(): void {
                this.destroyed = true;
            }
            public destroy(): void {
                this.destroyed = true;
            }
            public isDestroyed(): boolean {
                return this.destroyed;
            }
            public isVisible(): boolean {
                return true;
            }
            public getBounds(): { x: number; y: number; width: number; height: number } {
                return { x: 0, y: 0, width: 1280, height: 800 };
            }
            public setBounds(): void {
                return;
            }
            public setAlwaysOnTop(): void {
                return;
            }
            public on(): void {
                return;
            }
        }

        const display = {
            id: 1,
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            workArea: { x: 0, y: 24, width: 1920, height: 1056 },
            scaleFactor: 2,
        };
        const fakeElectron: RawElectronMainModule = {
            App: {
                getVersion: () => '6.3.0',
                getPath: () => userDataDir,
                isPackaged: false,
                getLocale: () => 'en-US',
                setAsDefaultProtocolClient: (protocol: string) => {
                    registeredSchemes.push(protocol);
                    return true;
                },
                requestSingleInstanceLock: () => true,
                quit: () => undefined,
                relaunch: () => undefined,
                whenReady: async () => undefined,
                on: () => undefined,
            },
            BrowserWindow: FakeBrowserWindow,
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
                encryptString: (text) => Buffer.from(text, 'utf8'),
                decryptString: (bytes) => Buffer.from(bytes).toString('utf8'),
            },
            GlobalShortcut: {
                register: () => true,
                unregister: () => undefined,
                unregisterAll: () => undefined,
                isRegistered: () => false,
            },
            Notification: class FakeNotification {
                public static isSupported(): boolean {
                    return true;
                }
                public show(): void {
                    return;
                }
                public close(): void {
                    return;
                }
                public on(): void {
                    return;
                }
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
        };

        const booted = await StartDesktopElectronApp({
            Argv: ['acme-member-hub', 'acmemembers://dashboard/acme-board-1'],
            BrandConfigPath: fixture.StampedPath,
            ElectronModule: fakeElectron,
            UserDataDir: userDataDir,
        });
        try {
            // Branded OS protocol scheme registered and cold-start branded deep link routed
            expect(registeredSchemes).toEqual(['acmemembers']);
            expect(booted.AppShell.CurrentNavigation.Route).toBe('dashboards');
            expect(booted.AppShell.CurrentNavigation.DashboardId).toBe('acme-board-1');
            expect(ParseMjDeepLink('acmemembers://chat/c-1', ['acmemembers'])?.Kind).toBe('chat');
            expect(ParseMjDeepLink('mj://chat/c-1', ['acmemembers'])).toBeNull();
            expect(ExtractMjDeepLinkFromArgv(['app', 'acmemembers://chat/c-2'], ['acmemembers'])).toBe(
                'acmemembers://chat/c-2'
            );

            // Branded PKCE login uses acmemembers://auth/callback even if renderer sends foreign RedirectUri
            await booted.IpcRouter.InvokeChannel('mj:auth:start-pkce-login', {
                ClientId: 'acme-client',
                ServerUrl: 'https://api.acme-assoc.org/graphql',
                Provider: 'oidc',
                AuthorizationEndpoint: 'https://idp.acme-assoc.org/authorize',
                TokenEndpoint: 'https://idp.acme-assoc.org/token',
                RedirectUri: 'mj://auth/callback',
            });
            expect(openedExternalUrls).toHaveLength(1);
            const authUrl = new URL(openedExternalUrls[0]);
            expect(authUrl.searchParams.get('redirect_uri')).toBe('acmemembers://auth/callback');

            // Direct KeychainAuthAdapter with branded ProtocolScheme accepts acmemembers://auth/callback and rejects mj://auth/callback
            const brandedAuth = new KeychainAuthAdapter({
                SafeStorage: booted.Adapters.SafeStorageHost,
                StateStore: {
                    ReadItem: async () => null,
                    WriteItem: async () => undefined,
                    DeleteItem: async () => undefined,
                },
                ProtocolScheme: 'acmemembers',
            });
            expect(brandedAuth.ExpectedPkceRedirectUri).toBe('acmemembers://auth/callback');
            const startedBranded = await brandedAuth.BeginInteractivePkceLogin({
                ClientId: 'acme-client',
                ServerUrl: 'https://api.acme-assoc.org/graphql',
                Provider: 'oidc',
                AuthorizationEndpoint: 'https://idp.acme-assoc.org/authorize',
                TokenEndpoint: 'https://idp.acme-assoc.org/token',
                RedirectUri: 'acmemembers://auth/callback',
            });
            expect(new URL(startedBranded.AuthorizationUrl).searchParams.get('redirect_uri')).toBe(
                'acmemembers://auth/callback'
            );
            await expect(
                brandedAuth.BeginInteractivePkceLogin({
                    ClientId: 'acme-client',
                    ServerUrl: 'https://api.acme-assoc.org/graphql',
                    Provider: 'oidc',
                    AuthorizationEndpoint: 'https://idp.acme-assoc.org/authorize',
                    TokenEndpoint: 'https://idp.acme-assoc.org/token',
                    RedirectUri: 'mj://auth/callback',
                })
            ).rejects.toThrow(/acmemembers:\/\/auth\/callback/);

            // desktopControlEnabled: false fails closed across ControlManager, IPC router, and Mini-Bar
            expect(booted.ControlManager.GetStateSnapshot().MdmDesktopControlPermitted).toBe(false);
            expect(booted.ControlManager.GetStateSnapshot().MdmPermissionCeiling).toBe('Disabled');
            await expect(
                booted.IpcRouter.InvokeChannel('mj:control:request-lease', {
                    RequestId: 'r1',
                    SessionId: 's1',
                    RequesterName: 'Agent',
                    RequesterKind: 'agent',
                    RequestedLevel: 'ActWithApproval',
                    Reason: 'test',
                })
            ).rejects.toThrow(/desktopControlEnabled is false/);
            await expect(booted.IpcRouter.InvokeChannel('mj:control:request-accessibility')).rejects.toThrow(
                /desktopControlEnabled is false/
            );
            expect(await booted.IpcRouter.InvokeChannel('mj:control:check-accessibility')).toBe(false);
        } finally {
            booted.Dispose();
        }
    });

    it('normalizes and validates api.explorerUrl and api.allowedExplorerOrigins fail-closed', () => {
        expect(NormalizeDesktopExplorerUrl('https://App.Acme.org/')).toBe('https://app.acme.org');
        expect(NormalizeDesktopExplorerUrl('https://app.acme.org/explorer/')).toBe('https://app.acme.org/explorer');
        expect(NormalizeDesktopExplorerUrl('http://localhost:4201/')).toBe('http://localhost:4201');
        expect(NormalizeDesktopExplorerUrl('http://127.0.0.1:4201')).toBe('http://127.0.0.1:4201');
        expect(NormalizeDesktopExplorerUrl('http://[::1]:4201/')).toBe('http://[::1]:4201');

        expect(NormalizeDesktopExplorerUrl('http://app.acme.org')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('https://user:pass@app.acme.org')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('https://@app.acme.org')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('https://*.acme.org')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('https://app.acme.org?foo=1')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('https://app.acme.org#top')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('javascript:alert(1)')).toBeNull();
        expect(NormalizeDesktopExplorerUrl('app://mj-shell')).toBeNull();

        const valid = SanitizeDesktopRuntimeBrandConfig({
            slug: 'acme-hub',
            displayName: 'Acme Hub',
            api: {
                defaultServerUrl: 'https://api.acme.org/graphql',
                allowServerSwitching: false,
                authDiscoveryMode: 'catalog',
                explorerUrl: 'https://App.Acme.org/',
                allowedExplorerOrigins: [
                    'https://app.acme.org/',
                    'https://APP.acme.org',
                    'http://localhost:4201/',
                    'http://insecure.acme.org',
                    'https://*.acme.org',
                    'https://user:pass@app.acme.org',
                    'https://app.acme.org?x=1',
                    'https://app.acme.org/with-path',
                ],
            },
        });
        expect(valid.api.explorerUrl).toBe('https://app.acme.org');
        expect(valid.api.allowedExplorerOrigins).toEqual([
            'https://app.acme.org',
            'http://localhost:4201',
        ]);

        // Fail-closed: explicit allowedExplorerOrigins with only invalid/wildcard entries stays [] (NOT undefined)
        const invalid = SanitizeDesktopRuntimeBrandConfig({
            api: {
                explorerUrl: 'http://insecure.acme.org',
                allowedExplorerOrigins: ['https://*.acme.org', 'javascript:alert(1)'],
            },
        });
        expect(invalid.api.explorerUrl).toBeUndefined();
        expect(invalid.api.allowedExplorerOrigins).toEqual([]);

        // Fail-closed: valid explorerUrl is dropped when explicit allowedExplorerOrigins had zero valid entries
        const validExplorerWithAllInvalidAllowlist = SanitizeDesktopRuntimeBrandConfig({
            api: {
                explorerUrl: 'https://app.acme.org',
                allowedExplorerOrigins: ['https://*.acme.org'],
            },
        });
        expect(validExplorerWithAllInvalidAllowlist.api.explorerUrl).toBeUndefined();
        expect(validExplorerWithAllInvalidAllowlist.api.allowedExplorerOrigins).toEqual([]);

        // Omitted allowedExplorerOrigins stays undefined and preserves a valid explorerUrl
        const omittedAllowlist = SanitizeDesktopRuntimeBrandConfig({
            api: {
                explorerUrl: 'https://app.acme.org/',
            },
        });
        expect(omittedAllowlist.api.explorerUrl).toBe('https://app.acme.org');
        expect(omittedAllowlist.api.allowedExplorerOrigins).toBeUndefined();

        // Fail-closed: drops explorerUrl when outside allowedExplorerOrigins
        const outsideAllowlist = SanitizeDesktopRuntimeBrandConfig({
            api: {
                explorerUrl: 'https://other.acme.org',
                allowedExplorerOrigins: ['https://app.acme.org'],
            },
        });
        expect(outsideAllowlist.api.explorerUrl).toBeUndefined();
        expect(outsideAllowlist.api.allowedExplorerOrigins).toEqual(['https://app.acme.org']);
    });

    it('propagates links, identity.desktop.maintainer, protocolScheme, and Decision D1 default desktopControlEnabled=false', async () => {
        // Decision D1: omitting desktopControlEnabled defaults to false in SanitizeDesktopRuntimeBrandConfig
        const defaultSanitized = SanitizeDesktopRuntimeBrandConfig(null);
        expect(defaultSanitized.capabilities.desktopControlEnabled).toBe(false);

        const withLinksAndScheme = SanitizeDesktopRuntimeBrandConfig({
            slug: 'more-cheese-icf',
            displayName: 'More Cheese Desktop',
            identity: {
                urlScheme: 'morecheese',
                associatedDomains: ['portal.morecheese.example'],
                desktop: {
                    protocolScheme: 'morecheesedesktop',
                    maintainer: 'More Cheese <ops@morecheese.example>',
                },
            },
            links: {
                privacyPolicyUrl: 'https://morecheese.example/privacy',
                termsOfServiceUrl: 'https://morecheese.example/terms',
                supportUrl: 'https://support.morecheese.example',
                docsUrl: 'https://docs.morecheese.example',
                homepageUrl: 'https://morecheese.example',
            },
        });
        expect(withLinksAndScheme.capabilities.desktopControlEnabled).toBe(false);
        expect(withLinksAndScheme.identity.urlScheme).toBe('morecheesedesktop');
        expect(withLinksAndScheme.links).toEqual({
            privacyPolicyUrl: 'https://morecheese.example/privacy',
            termsOfServiceUrl: 'https://morecheese.example/terms',
            supportUrl: 'https://support.morecheese.example',
            docsUrl: 'https://docs.morecheese.example',
            homepageUrl: 'https://morecheese.example',
        });

        // Unsafe links are stripped fail-closed
        const unsafeLinks = SanitizeDesktopRuntimeBrandConfig({
            slug: 'more-cheese-icf',
            links: {
                privacyPolicyUrl: 'javascript:alert(1)',
                supportUrl: 'https://support.morecheese.example',
            },
        });
        expect(unsafeLinks.links).toEqual({
            supportUrl: 'https://support.morecheese.example',
        });

        // Parity in electron-builder.config.mjs (BuildSafeDesktopBrandRuntimeConfig & BuildElectronBuilderConfig)
        const dir = mkdtempSync(join(tmpdir(), 'mj-desktop-d1-links-'));
        tempDirs.push(dir);
        const brandPath = join(dir, 'brand-stamped.json');
        writeFileSync(
            brandPath,
            JSON.stringify({
                slug: 'more-cheese-icf',
                displayName: 'More Cheese Desktop',
                identity: {
                    urlScheme: 'morecheese',
                    associatedDomains: ['portal.morecheese.example'],
                    desktop: {
                        appId: 'org.morecheese.desktop',
                        productName: 'More Cheese Desktop',
                        maintainer: 'More Cheese <ops@morecheese.example>',
                        protocolScheme: 'morecheesedesktop',
                    },
                },
                links: {
                    privacyPolicyUrl: 'https://morecheese.example/privacy',
                    termsOfServiceUrl: 'https://morecheese.example/terms',
                    supportUrl: 'https://support.morecheese.example',
                    docsUrl: 'https://docs.morecheese.example',
                    homepageUrl: 'https://morecheese.example',
                },
            }),
            'utf8'
        );

        const configUrl = pathToFileURL(join(pkgRoot, 'electron-builder.config.mjs')).href;
        const mod = (await import(configUrl)) as {
            BuildSafeDesktopBrandRuntimeConfig: (loadedBrand?: { payload: Record<string, unknown> } | null) => {
                capabilities: { desktopControlEnabled: boolean };
                identity: { urlScheme: string };
                links?: Record<string, string>;
            };
            BuildElectronBuilderConfig: (
                options?: Record<string, string>,
                env?: Record<string, string | undefined>
            ) => {
                protocols: Array<{ schemes: string[] }>;
                linux: { maintainer: string };
            };
        };

        const safeRuntime = mod.BuildSafeDesktopBrandRuntimeConfig({
            payload: JSON.parse(
                JSON.stringify({
                    slug: 'more-cheese-icf',
                    displayName: 'More Cheese Desktop',
                    identity: {
                        urlScheme: 'morecheese',
                        desktop: { protocolScheme: 'morecheesedesktop' },
                    },
                    links: {
                        docsUrl: 'https://docs.morecheese.example',
                        supportUrl: 'https://support.morecheese.example',
                        privacyPolicyUrl: 'https://morecheese.example/privacy',
                    },
                })
            ),
        });
        expect(safeRuntime.capabilities.desktopControlEnabled).toBe(false);
        expect(safeRuntime.identity.urlScheme).toBe('morecheesedesktop');
        expect(safeRuntime.links).toEqual({
            docsUrl: 'https://docs.morecheese.example',
            supportUrl: 'https://support.morecheese.example',
            privacyPolicyUrl: 'https://morecheese.example/privacy',
        });

        const builderCfg = mod.BuildElectronBuilderConfig({}, { MJ_BRAND_CONFIG: brandPath });
        expect(builderCfg.protocols[0]?.schemes).toEqual(['morecheesedesktop']);
        expect(builderCfg.linux.maintainer).toBe('More Cheese <ops@morecheese.example>');
    });
});
