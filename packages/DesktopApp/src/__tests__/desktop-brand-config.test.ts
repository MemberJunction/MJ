import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_DESKTOP_BRAND_DISPLAY_NAME,
    DEFAULT_DESKTOP_BRAND_SCHEME,
    ResolveDesktopRuntimeBrandBundle,
    SanitizeDesktopRuntimeBrandConfig,
} from '../main/desktop-brand-config.js';
import { CreateDefaultLocalAssetProtocolHandler } from '../main/electron-main.js';
import { DEFAULT_SHELL_CONTENT_SECURITY_POLICY } from '../main/local-asset-protocol.js';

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
    });

    it('sanitizes runtime brand config to exclude Apple Team IDs, signing secrets, and host paths', () => {
        const fixture = createStampedFixtureDir();
        const bundle = ResolveDesktopRuntimeBrandBundle({ BrandConfigPath: fixture.StampedPath });
        const serialized = JSON.stringify(bundle.RuntimeConfig);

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
});
