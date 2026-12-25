import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    GenerateExtensionIconSet,
    GenerateNativeBrandAssets,
    ParsePngDimensions,
    RasterizeBrandSourceToPng,
} from '../AssetGenerator.js';
import {
    IsValidChromeManifestVersion,
    ValidateNativeBrandConfig,
    ValidateNativeBrandConfigSafe,
} from '../BrandAppSchema.js';
import {
    AssertNoBroadExternallyConnectableMatches,
    AssertValidExternallyConnectableMatches,
    FilterLoopbackMatchPatterns,
    IsBroadHostMatchPattern,
    IsLoopbackMatchPattern,
    IsSingleLabelWildcardMatchPattern,
    IsValidExtensionMatchPattern,
    IsValidExternallyConnectableMatchPattern,
    ParseExtensionMatchPattern,
    ResolvePublicCwsHostPermissions,
} from '../ExtensionMatchPatterns.js';
import {
    BuildSafeDesktopRuntimeConfig,
    BuildStampedExtensionBrandProfile,
    BuildStampedExtensionManifest,
    StampNativeBrand,
    type StampedExtensionBrandProfile,
    type StampedNativeExtensionManifest,
} from '../NativeBrandStamper.js';
import { ParseMjNativeBrandArgs, RunMjNativeBrandCli } from '../cli.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..', '..');
const exampleAssetsDir = path.join(pkgRoot, 'examples', 'acme-member-hub');

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

function createMoreCheeseTier3Fixture(): Record<string, unknown> {
    return {
        slug: 'more-cheese-icf',
        displayName: 'More Cheese — ICF',
        brandKitId: null,
        distributionTier: 'client-store',
        api: {
            defaultServerUrl: 'https://api.morecheese.example/graphql',
            allowServerSwitching: false,
            authDiscoveryMode: 'catalog',
            explorerUrl: 'https://Portal.MoreCheese.example/',
            allowedExplorerOrigins: ['https://portal.morecheese.example/', 'http://localhost:4201'],
        },
        identity: {
            urlScheme: 'morecheese',
            associatedDomains: ['portal.morecheese.example'],
            ios: {
                bundleIdentifier: 'org.morecheese.icf',
                appleTeamId: 'MCICF12345',
                appStoreId: '6501234567',
            },
            android: {
                package: 'org.morecheese.icf',
            },
            desktop: {
                appId: 'org.morecheese.desktop',
                productName: 'More Cheese Desktop',
                executableName: 'more-cheese-desktop',
                linuxDesktopName: 'More Cheese',
                maintainer: 'More Cheese <ops@morecheese.example>',
                protocolScheme: 'morecheesedesktop',
            },
            browserExtension: {
                slug: 'more-cheese-sidekick',
                shortName: 'MoreCheese',
                brandName: 'More Cheese ICF Sidekick',
                version: '6.3.0',
                description: 'AI Workspace Sidekick for More Cheese ICF chapters and member coaching.',
                tagline: 'More Cheese Contextual Sidekick',
                portalDisplayName: 'More Cheese Portal',
                platformDisplayName: 'More Cheese Cloud',
                assistantDisplayName: 'Cheese Assist',
                distributionFlavor: 'public-cws',
                hostPermissions: ['<all_urls>', 'https://portal.morecheese.example/*', 'http://localhost:4201/*'],
                optionalHostPermissions: ['https://*.linkedin.com/*', 'https://*/*'],
                externallyConnectableMatches: [
                    'https://portal.morecheese.example/*',
                    'http://localhost:4201/*',
                    'http://127.0.0.1:4201/*',
                ],
                enabledContextProviders: ['linkedin', 'hubspot'],
                minimumChromeVersion: '122',
                firefoxExtensionId: 'sidekick@morecheese.example',
                safariBundleIdentifier: 'org.morecheese.sidekick.extension',
            },
        },
        assets: {
            iconSourceSvgOrPng: './icon.svg',
            adaptiveForeground: './adaptive-fg.svg',
            splashBackgroundColor: '#1E293B',
            trayTemplateIcon: './trayTemplate.svg',
        },
        themeFallback: {
            primary: '#B45309',
            accent: '#F59E0B',
            neutralChroma: 0.02,
            radius: 12,
        },
        capabilities: {
            tabs: ['home', 'inbox', 'chats', 'apps', 'you'],
            realtimeVoiceEnabled: true,
            appleSignInEnabled: true,
            enabledModules: ['MJHome', 'MJInbox', 'MJChatVoice', 'MJSearchRecords', 'MJApps'],
        },
        updates: {
            mobileChannel: 'more-cheese-prod',
            easProjectId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            desktopFeedUrl: 'https://updates.morecheese.example/desktop',
            desktopChannel: 'latest',
        },
        links: {
            privacyPolicyUrl: 'https://morecheese.example/privacy',
            termsOfServiceUrl: 'https://morecheese.example/terms',
            supportUrl: 'https://support.morecheese.example',
            docsUrl: 'https://docs.morecheese.example',
            homepageUrl: 'https://morecheese.example',
        },
    };
}

function createMjTier1ContainerFixture(): Record<string, unknown> {
    return {
        slug: 'memberjunction',
        displayName: 'MemberJunction',
        brandKitId: null,
        distributionTier: 'container',
        api: {
            defaultServerUrl: 'https://api.memberjunction.org/graphql',
            allowServerSwitching: true,
            authDiscoveryMode: 'catalog',
            explorerUrl: 'https://app.memberjunction.org',
            allowedExplorerOrigins: ['https://app.memberjunction.org'],
        },
        identity: {
            urlScheme: 'memberjunction',
            associatedDomains: ['app.memberjunction.org'],
            ios: {
                bundleIdentifier: 'org.memberjunction.mobile',
            },
            android: {
                package: 'org.memberjunction.mobile',
            },
            desktop: {
                appId: 'org.memberjunction.desktop',
                productName: 'MemberJunction Desktop',
            },
            browserExtension: {
                slug: 'mj-enterprise',
                shortName: 'MJ Ent',
                brandName: 'MemberJunction Enterprise Sidekick',
                distributionFlavor: 'enterprise-mdm',
                allowDebuggerCDP: true,
                hostPermissions: ['https://*.memberjunction.org/*', 'https://crm.corp.example/*'],
                externallyConnectableMatches: ['https://app.memberjunction.org/*'],
            },
        },
        assets: {
            iconSourceSvgOrPng: './icon.svg',
            splashBackgroundColor: '#0F2A44',
        },
        themeFallback: {
            primary: '#0076B6',
            accent: '#5CC0ED',
        },
        capabilities: {
            tabs: ['home', 'inbox', 'chats', 'apps', 'you'],
            realtimeVoiceEnabled: true,
        },
        updates: {
            mobileChannel: 'production',
        },
        links: {
            privacyPolicyUrl: 'https://memberjunction.org/privacy',
            supportUrl: 'https://memberjunction.org/support',
            docsUrl: 'https://docs.memberjunction.org',
        },
    };
}

function createIcfSummitEventsOpenAppFixture(): Record<string, unknown> {
    return {
        slug: 'icf-summit-2027',
        displayName: 'ICF Summit 2027',
        brandKitId: null,
        distributionTier: 'client-store',
        api: {
            defaultServerUrl: 'https://api.icfsummit2027.example/graphql',
            allowServerSwitching: false,
            authDiscoveryMode: 'catalog',
            explorerUrl: 'https://summit.icfsummit2027.example',
        },
        identity: {
            urlScheme: 'icfsummit2027',
            associatedDomains: ['summit.icfsummit2027.example'],
            ios: {
                bundleIdentifier: 'org.icf.summit2027',
                appStoreId: '6509998887',
            },
            android: {
                package: 'org.icf.summit2027',
            },
            desktop: {
                appId: 'org.icf.summit2027.desktop',
                productName: 'ICF Summit 2027',
            },
        },
        assets: {
            iconSourceSvgOrPng: './icon.svg',
            splashBackgroundColor: '#172554',
        },
        themeFallback: {
            primary: '#1D4ED8',
            accent: '#38BDF8',
        },
        capabilities: {
            tabs: ['home', 'inbox', 'chats', 'apps'],
            realtimeVoiceEnabled: true,
            enabledModules: ['BizAppsEvents', 'MJChatVoice', 'MJInbox'],
        },
        updates: {
            mobileChannel: 'icf-summit-2027-prod',
        },
        links: {
            privacyPolicyUrl: 'https://icfsummit2027.example/privacy',
            termsOfServiceUrl: 'https://icfsummit2027.example/terms',
            supportUrl: 'https://icfsummit2027.example/support',
        },
        openApps: [
            {
                packageName: '@memberjunction/bizapps-events',
                moduleName: 'BizAppsEventsModule',
                displayName: 'ICF Summit 2027',
                routePath: 'events',
                enabled: true,
            },
        ],
    };
}

describe('BrandManifest v2 — Matt Jan 1 Brand Builder & Decisions D1-D3', () => {
    it('validates Option C Desktop api.explorerUrl + api.allowedExplorerOrigins under .strict() and rejects unsafe URLs', () => {
        const moreCheese = ValidateNativeBrandConfig(createMoreCheeseTier3Fixture());
        expect(moreCheese.api.explorerUrl).toBe('https://portal.morecheese.example');
        expect(moreCheese.api.allowedExplorerOrigins).toEqual([
            'https://portal.morecheese.example',
            'http://localhost:4201',
        ]);

        // Decision D1: desktopControlEnabled defaults to false when omitted
        expect(moreCheese.capabilities.desktopControlEnabled).toBe(false);
        // Decision D2: inbox tab + appleSignInEnabled + enabledModules
        expect(moreCheese.capabilities.tabs).toContain('inbox');
        expect(moreCheese.capabilities.appleSignInEnabled).toBe(true);
        expect(moreCheese.capabilities.enabledModules).toEqual([
            'MJHome',
            'MJInbox',
            'MJChatVoice',
            'MJSearchRecords',
            'MJApps',
        ]);
        expect(moreCheese.identity.desktop.maintainer).toBe('More Cheese <ops@morecheese.example>');
        expect(moreCheese.identity.desktop.protocolScheme).toBe('morecheesedesktop');

        const runtime = BuildSafeDesktopRuntimeConfig(moreCheese);
        expect(runtime.api.explorerUrl).toBe('https://portal.morecheese.example');
        expect(runtime.api.allowedExplorerOrigins).toEqual([
            'https://portal.morecheese.example',
            'http://localhost:4201',
        ]);
        expect(runtime.capabilities.desktopControlEnabled).toBe(false);
        expect(runtime.identity.urlScheme).toBe('morecheesedesktop');
        expect(runtime.links).toEqual({
            privacyPolicyUrl: 'https://morecheese.example/privacy',
            termsOfServiceUrl: 'https://morecheese.example/terms',
            supportUrl: 'https://support.morecheese.example',
            docsUrl: 'https://docs.morecheese.example',
            homepageUrl: 'https://morecheese.example',
        });

        // Rejects insecure non-loopback http, wildcards, credentials, query, fragment, and path-carrying origins
        const invalidCases = [
            { explorerUrl: 'http://portal.morecheese.example' },
            { explorerUrl: 'https://user:pass@portal.morecheese.example' },
            { explorerUrl: 'https://*.morecheese.example' },
            { explorerUrl: 'https://portal.morecheese.example?token=1' },
            { explorerUrl: 'https://portal.morecheese.example#hash' },
            { allowedExplorerOrigins: ['https://portal.morecheese.example/subpath'] },
            { allowedExplorerOrigins: ['http://insecure.example'] },
        ];
        for (const badApi of invalidCases) {
            const base = createMoreCheeseTier3Fixture();
            const res = ValidateNativeBrandConfigSafe({
                ...base,
                api: { ...(base.api as Record<string, unknown>), ...badApi },
            });
            expect(res.Valid).toBe(false);
        }
    });

    it('enforces Decision D3 validation invariant rejecting allowDebuggerCDP: true in public-cws flavor', () => {
        const base = createMoreCheeseTier3Fixture();
        const identity = base.identity as Record<string, unknown>;
        const ext = identity.browserExtension as Record<string, unknown>;
        const bad = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: {
                    ...ext,
                    distributionFlavor: 'public-cws',
                    allowDebuggerCDP: true,
                },
            },
        });
        expect(bad.Valid).toBe(false);
        expect(bad.Errors.join('\n')).toContain('allowDebuggerCDP');
        expect(bad.Errors.join('\n')).toContain('public-cws');

        // Enterprise MDM flavor allows allowDebuggerCDP: true cleanly
        const enterprise = ValidateNativeBrandConfig(createMjTier1ContainerFixture());
        expect(enterprise.identity.browserExtension?.distributionFlavor).toBe('enterprise-mdm');
        expect(enterprise.identity.browserExtension?.allowDebuggerCDP).toBe(true);
        expect(enterprise.distributionTier).toBe('container');
        expect(enterprise.api.allowServerSwitching).toBe(true);
        expect(enterprise.capabilities.appleSignInEnabled).toBe(false);
        expect(enterprise.capabilities.desktopControlEnabled).toBe(false);
    });

    it('stamps More Cheese (Tier 3), MemberJunction (Tier 1 Container), and ICF Summit 2027 across all targets including --target extension', async () => {
        const outMoreCheese = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-brand-v2-morecheese-'));
        const outContainer = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-brand-v2-container-'));
        const outSummit = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-brand-v2-summit-'));
        const outExtOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-brand-v2-extonly-'));
        tempDirs.push(outMoreCheese, outContainer, outSummit, outExtOnly);

        // 1. More Cheese — ICF (Tier 3, public-cws) with Target: 'all'
        const mcResult = StampNativeBrand({
            ConfigSource: ValidateNativeBrandConfig(createMoreCheeseTier3Fixture()),
            ConfigDir: exampleAssetsDir,
            Target: 'all',
            OutputDir: outMoreCheese,
        });

        expect(mcResult.DesktopRuntimeConfigPath && fs.existsSync(mcResult.DesktopRuntimeConfigPath)).toBe(true);
        expect(mcResult.ExtensionBrandProfilePath && fs.existsSync(mcResult.ExtensionBrandProfilePath)).toBe(true);
        expect(mcResult.ExtensionManifestPath && fs.existsSync(mcResult.ExtensionManifestPath)).toBe(true);
        expect(mcResult.StampedConfig.links?.privacyPolicyUrl).toBe('https://morecheese.example/privacy');
        expect(mcResult.StampedConfig.identity.ios.appStoreId).toBe('6501234567');
        expect(mcResult.StampedConfig.extensionAssets).toBeDefined();

        // Desktop brand-config.json carries explorerUrl + allowedExplorerOrigins + links, and strips secrets
        const mcDesktopJson = JSON.parse(fs.readFileSync(mcResult.DesktopRuntimeConfigPath!, 'utf8')) as {
            api: { explorerUrl?: string; allowedExplorerOrigins?: string[] };
            capabilities: { desktopControlEnabled: boolean };
            links?: { privacyPolicyUrl?: string; docsUrl?: string };
        };
        expect(mcDesktopJson.api.explorerUrl).toBe('https://portal.morecheese.example');
        expect(mcDesktopJson.api.allowedExplorerOrigins).toEqual([
            'https://portal.morecheese.example',
            'http://localhost:4201',
        ]);
        expect(mcDesktopJson.capabilities.desktopControlEnabled).toBe(false);
        expect(mcDesktopJson.links?.docsUrl).toBe('https://docs.morecheese.example');
        expect(fs.readFileSync(mcResult.DesktopRuntimeConfigPath!, 'utf8')).not.toContain('MCICF12345');

        // Public CWS extension manifest enforces Decision D3: 0 localhost, 0 offscreen, 0 debugger, activeTab + optional_host_permissions
        const mcExtProfile = JSON.parse(
            fs.readFileSync(mcResult.ExtensionBrandProfilePath!, 'utf8')
        ) as StampedExtensionBrandProfile;
        expect(mcExtProfile.DistributionFlavor).toBe('public-cws');
        expect(mcExtProfile.IncludeDebuggerPermission).toBe(false);
        expect(mcExtProfile.IncludeOffscreenPermission).toBe(false);
        expect(mcExtProfile.PrivacyPolicyURL).toBe('https://morecheese.example/privacy');
        expect(mcExtProfile.SupportURL).toBe('https://support.morecheese.example');
        expect(mcExtProfile.HomepageURL).toBe('https://morecheese.example');
        expect(mcExtProfile.EnabledContextProviders).toEqual(['linkedin', 'hubspot']);

        const mcExtManifest = JSON.parse(
            fs.readFileSync(mcResult.ExtensionManifestPath!, 'utf8')
        ) as StampedNativeExtensionManifest;
        const mcExtManifestRaw = JSON.stringify(mcExtManifest);
        expect(mcExtManifest.permissions).toEqual(['sidePanel', 'activeTab', 'scripting', 'storage', 'tabs', 'identity']);
        expect(mcExtManifest.permissions).not.toContain('offscreen');
        expect(mcExtManifest.permissions).not.toContain('debugger');
        expect(mcExtManifest.optional_permissions).toBeUndefined();
        expect(mcExtManifest.host_permissions).toEqual(['https://portal.morecheese.example/*']);
        expect(mcExtManifest.host_permissions).not.toContain('<all_urls>');
        expect(mcExtManifest.optional_host_permissions).toEqual(['https://*.linkedin.com/*', 'https://*/*']);
        expect(mcExtManifest.externally_connectable?.matches).toEqual(['https://portal.morecheese.example/*']);
        expect(mcExtManifestRaw).not.toContain('localhost');
        expect(mcExtManifestRaw).not.toContain('127.0.0.1');
        expect(mcExtManifest.homepage_url).toBe('https://morecheese.example');

        // Extension PNG icons rasterized to exact 16/32/48/128px dimensions via shared @resvg/resvg-js
        for (const [size, iconPath] of [
            [16, mcResult.StampedConfig.extensionAssets!.icon16Path],
            [32, mcResult.StampedConfig.extensionAssets!.icon32Path],
            [48, mcResult.StampedConfig.extensionAssets!.icon48Path],
            [128, mcResult.StampedConfig.extensionAssets!.icon128Path],
        ] as const) {
            expect(ParsePngDimensions(fs.readFileSync(iconPath))).toEqual({ Width: size, Height: size });
        }

        // 2. MemberJunction Tier 1 Container (enterprise-mdm flavor)
        const containerResult = StampNativeBrand({
            ConfigSource: ValidateNativeBrandConfig(createMjTier1ContainerFixture()),
            ConfigDir: exampleAssetsDir,
            Target: 'extension',
            OutputDir: outContainer,
        });
        expect(containerResult.DesktopRuntimeConfigPath).toBeUndefined();
        const entManifest = JSON.parse(
            fs.readFileSync(containerResult.ExtensionManifestPath!, 'utf8')
        ) as StampedNativeExtensionManifest;
        expect(entManifest.storage).toEqual({ managed_schema: 'managed-schema.json' });
        expect(entManifest.host_permissions).toEqual([
            'https://*.memberjunction.org/*',
            'https://crm.corp.example/*',
        ]);
        expect(entManifest.optional_permissions).toEqual(['debugger']);
        expect(entManifest.permissions).not.toContain('offscreen');

        // 3. ICF Summit 2027 custom Events OpenApp
        const summitResult = StampNativeBrand({
            ConfigSource: ValidateNativeBrandConfig(createIcfSummitEventsOpenAppFixture()),
            ConfigDir: exampleAssetsDir,
            Target: 'all',
            OutputDir: outSummit,
        });
        expect(summitResult.StampedConfig.capabilities.enabledModules).toEqual([
            'BizAppsEvents',
            'MJChatVoice',
            'MJInbox',
        ]);
        expect(summitResult.StampedConfig.openApps[0]?.packageName).toBe('@memberjunction/bizapps-events');

        // 4. CLI accepts --target extension
        const parsedExtArgs = ParseMjNativeBrandArgs(['stamp', 'cfg.json', '--target', 'extension', '--out', outExtOnly]);
        expect(parsedExtArgs.Target).toBe('extension');

        const cliConfigPath = path.join(outExtOnly, 'brand-app.config.json');
        fs.copyFileSync(path.join(exampleAssetsDir, 'icon.svg'), path.join(outExtOnly, 'icon.svg'));
        fs.copyFileSync(path.join(exampleAssetsDir, 'adaptive-fg.svg'), path.join(outExtOnly, 'adaptive-fg.svg'));
        fs.copyFileSync(path.join(exampleAssetsDir, 'trayTemplate.svg'), path.join(outExtOnly, 'trayTemplate.svg'));
        fs.writeFileSync(cliConfigPath, JSON.stringify(createMoreCheeseTier3Fixture(), null, 2), 'utf8');

        const cliOutcome = await RunMjNativeBrandCli([
            'stamp',
            cliConfigPath,
            '--target',
            'extension',
            '--out',
            path.join(outExtOnly, 'stamped'),
            '--json',
        ]);
        expect(cliOutcome.ExitCode).toBe(0);
        const cliPayload = JSON.parse(cliOutcome.Output) as {
            stamped: boolean;
            target: string;
            extensionBrandProfilePath: string | null;
            extensionManifestPath: string | null;
        };
        expect(cliPayload.stamped).toBe(true);
        expect(cliPayload.target).toBe('extension');
        expect(cliPayload.extensionBrandProfilePath).toBeTruthy();
        expect(cliPayload.extensionManifestPath).toBeTruthy();
    });

    it('exports reusable @resvg/resvg-js helpers RasterizeBrandSourceToPng and GenerateExtensionIconSet', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-resvg-helpers-'));
        tempDirs.push(outDir);
        const svgPath = path.join(exampleAssetsDir, 'icon.svg');

        const single48 = RasterizeBrandSourceToPng(svgPath, 48, '#0076B6', '#5CC0ED');
        expect(ParsePngDimensions(single48)).toEqual({ Width: 48, Height: 48 });

        const iconSet = GenerateExtensionIconSet({
            SourcePath: svgPath,
            OutputDir: path.join(outDir, 'ext-icons'),
            FallbackPrimaryColor: '#0076B6',
            FallbackAccentColor: '#5CC0ED',
        });
        expect(ParsePngDimensions(fs.readFileSync(iconSet.icon16Path))).toEqual({ Width: 16, Height: 16 });
        expect(ParsePngDimensions(fs.readFileSync(iconSet.icon32Path))).toEqual({ Width: 32, Height: 32 });
        expect(ParsePngDimensions(fs.readFileSync(iconSet.icon48Path))).toEqual({ Width: 48, Height: 48 });
        expect(ParsePngDimensions(fs.readFileSync(iconSet.icon128Path))).toEqual({ Width: 128, Height: 128 });

        // GenerateNativeBrandAssets with Target: 'extension' emits only extension icons
        const assetsRes = GenerateNativeBrandAssets({
            Config: ValidateNativeBrandConfig(createMoreCheeseTier3Fixture()),
            ConfigDir: exampleAssetsDir,
            OutputDir: path.join(outDir, 'ext-target'),
            Target: 'extension',
        });
        expect(assetsRes.Mobile).toBeUndefined();
        expect(assetsRes.Desktop).toBeUndefined();
        expect(assetsRes.Extension).toBeDefined();
        expect(ParsePngDimensions(fs.readFileSync(assetsRes.Extension!.icon128Path))).toEqual({
            Width: 128,
            Height: 128,
        });
    });

    it('F-1 & F-5: strips wildcard-scheme loopback and path/port broad hosts, and maps <all_urls> to https://*/* alongside narrow optional hosts', () => {
        // Direct parser & classifier unit invariants (F-1)
        expect(ParseExtensionMatchPattern('<all_urls>')?.IsAllUrls).toBe(true);
        expect(ParseExtensionMatchPattern('*://localhost/*')).toMatchObject({
            Scheme: '*',
            Host: 'localhost',
            Path: '/*',
        });
        expect(IsLoopbackMatchPattern('*://localhost/*')).toBe(true);
        expect(IsLoopbackMatchPattern('*://127.0.0.1/*')).toBe(true);
        expect(IsLoopbackMatchPattern('*://[::1]/*')).toBe(true);
        expect(IsLoopbackMatchPattern('http://localhost:4201/*')).toBe(true);
        expect(IsLoopbackMatchPattern('https://app.localhost/*')).toBe(true);
        expect(IsLoopbackMatchPattern('https://portal.morecheese.example/*')).toBe(false);

        expect(IsBroadHostMatchPattern('<all_urls>')).toBe(true);
        expect(IsBroadHostMatchPattern('*://*/*')).toBe(true);
        expect(IsBroadHostMatchPattern('*://*:*/*')).toBe(true);
        expect(IsBroadHostMatchPattern('https://*/foo*')).toBe(true);
        expect(IsBroadHostMatchPattern('http://*:8080/api/*')).toBe(true);
        expect(IsBroadHostMatchPattern('https://*.linkedin.com/*')).toBe(false);

        expect(
            FilterLoopbackMatchPatterns([
                'https://portal.morecheese.example/*',
                '*://localhost/*',
                '*://127.0.0.1/*',
                '*://[::1]/*',
                'http://localhost:4201/*',
            ])
        ).toEqual(['https://portal.morecheese.example/*']);

        expect(
            ResolvePublicCwsHostPermissions({
                HostPermissions: [
                    '<all_urls>',
                    'https://*/foo*',
                    '*://*:*/*',
                    '*://localhost/*',
                    '*://127.0.0.1/*',
                ],
                OptionalHostPermissions: ['https://*.linkedin.com/*', '*://localhost/*'],
                FallbackHostPermissions: ['https://portal.morecheese.example/*', '*://127.0.0.1/*'],
            })
        ).toEqual({
            HostPermissions: ['https://portal.morecheese.example/*'],
            OptionalHostPermissions: ['https://*.linkedin.com/*', 'https://*/*'],
        });

        // End-to-end stamper check (F-1 + F-5): <all_urls> + narrow optional list preserves https://*/* AND strips *://localhost/* / https://*/foo*
        const base = createMoreCheeseTier3Fixture();
        const identity = base.identity as Record<string, unknown>;
        const ext = identity.browserExtension as Record<string, unknown>;
        const config = ValidateNativeBrandConfig({
            ...base,
            identity: {
                ...identity,
                browserExtension: {
                    ...ext,
                    distributionFlavor: 'public-cws',
                    hostPermissions: [
                        '<all_urls>',
                        'https://*/foo*',
                        '*://*:*/*',
                        '*://localhost/*',
                        '*://127.0.0.1/*',
                    ],
                    optionalHostPermissions: ['https://*.linkedin.com/*'],
                    externallyConnectableMatches: [
                        'https://portal.morecheese.example/*',
                        '*://localhost/*',
                        '*://127.0.0.1/*',
                        '*://[::1]/*',
                    ],
                },
            },
        });

        const stampedProfile = BuildStampedExtensionBrandProfile(config);
        expect(stampedProfile.HostPermissions).toEqual(['https://portal.morecheese.example/*']);
        expect(stampedProfile.OptionalHostPermissions).toEqual([
            'https://*.linkedin.com/*',
            'https://*/*',
        ]);
        expect(stampedProfile.ExternallyConnectableMatches).toEqual([
            'https://portal.morecheese.example/*',
        ]);

        const stampedManifest = BuildStampedExtensionManifest(stampedProfile);
        const rawManifest = JSON.stringify(stampedManifest);
        expect(stampedManifest.host_permissions).toEqual(['https://portal.morecheese.example/*']);
        expect(stampedManifest.optional_host_permissions).toEqual([
            'https://*.linkedin.com/*',
            'https://*/*',
        ]);
        expect(stampedManifest.externally_connectable?.matches).toEqual([
            'https://portal.morecheese.example/*',
        ]);
        expect(rawManifest).not.toContain('localhost');
        expect(rawManifest).not.toContain('127.0.0.1');
        expect(rawManifest).not.toContain('[::1]');
        expect(rawManifest).not.toContain('https://*/foo*');
        expect(rawManifest).not.toContain('*://*:*/*');
    });

    it('Cycle 2 F-1: restricts identity.browserExtension.version to Chrome MV3 numeric format (1-4 ints 0..65535, no prerelease)', () => {
        expect(IsValidChromeManifestVersion('6.3.0')).toBe(true);
        expect(IsValidChromeManifestVersion('6.3.0.7')).toBe(true);
        expect(IsValidChromeManifestVersion('0.1.0')).toBe(true);
        expect(IsValidChromeManifestVersion('65535.0.0.1')).toBe(true);
        expect(IsValidChromeManifestVersion('1')).toBe(true);

        const invalidVersions = [
            '6.3.0-beta.1',
            '6.3.0-edge.7',
            '6.3.0+build.1',
            '65536.0.0',
            '1.2.3.4.5',
            '01.0.0',
            '0.0.0',
            '0',
        ];
        for (const badVersion of invalidVersions) {
            expect(IsValidChromeManifestVersion(badVersion)).toBe(false);
            const base = createMoreCheeseTier3Fixture();
            const identity = base.identity as Record<string, unknown>;
            const ext = identity.browserExtension as Record<string, unknown>;
            const result = ValidateNativeBrandConfigSafe({
                ...base,
                identity: {
                    ...identity,
                    browserExtension: { ...ext, version: badVersion },
                },
            });
            expect(result.Valid).toBe(false);
            expect(result.Errors.join(' ')).toMatch(/Chrome manifest version/i);
        }

        const base = createMoreCheeseTier3Fixture();
        const identity = base.identity as Record<string, unknown>;
        const ext = identity.browserExtension as Record<string, unknown>;
        const fourPart = ValidateNativeBrandConfig({
            ...base,
            identity: {
                ...identity,
                browserExtension: { ...ext, version: '6.3.0.7' },
            },
        });
        expect(fourPart.identity.browserExtension?.version).toBe('6.3.0.7');
    });

    it('Cycle 2 F-2: rejects broad patterns in externallyConnectableMatches under public-cws', () => {
        expect(() =>
            AssertNoBroadExternallyConnectableMatches(['<all_urls>', '*://*/*'])
        ).toThrow(/externally_connectable\.matches/i);
        expect(() =>
            AssertNoBroadExternallyConnectableMatches(['https://*/*'])
        ).toThrow(/externally_connectable\.matches/i);
        expect(() =>
            AssertNoBroadExternallyConnectableMatches(['https://portal.morecheese.example/*'])
        ).not.toThrow();

        const base = createMoreCheeseTier3Fixture();
        const identity = base.identity as Record<string, unknown>;
        const ext = identity.browserExtension as Record<string, unknown>;

        // 1. Zod schema rejects broad externallyConnectableMatches in public-cws
        const invalid = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: {
                    ...ext,
                    distributionFlavor: 'public-cws',
                    externallyConnectableMatches: ['<all_urls>', '*://*/*'],
                },
            },
        });
        expect(invalid.Valid).toBe(false);
        expect(invalid.Errors.join(' ')).toMatch(/externallyConnectableMatches/i);

        // 2. BuildStampedExtensionManifest directly rejects a hand-crafted public-cws profile with broad matches
        const validConfig = ValidateNativeBrandConfig(base);
        const validProfile = BuildStampedExtensionBrandProfile(validConfig);
        expect(() =>
            BuildStampedExtensionManifest({
                ...validProfile,
                DistributionFlavor: 'public-cws',
                ExternallyConnectableMatches: ['<all_urls>', '*://*/*'],
            })
        ).toThrow(/externally_connectable\.matches/i);

        // 3. BuildStampedExtensionBrandProfile also rejects broad matches if bypassed past Zod
        expect(() =>
            BuildStampedExtensionBrandProfile({
                ...validConfig,
                identity: {
                    ...validConfig.identity,
                    browserExtension: {
                        ...validConfig.identity.browserExtension!,
                        distributionFlavor: 'public-cws',
                        externallyConnectableMatches: ['*://*/*'],
                    },
                },
            })
        ).toThrow(/externally_connectable\.matches/i);
    });

    it('Cycle 2 F-3: rejects api.explorerUrl outside api.allowedExplorerOrigins and round-trips stamped config cleanly into Desktop', async () => {
        const base = createMoreCheeseTier3Fixture();
        const api = base.api as Record<string, unknown>;

        // 1. Validation fails with actionable diagnostic when explorerUrl origin is missing from allowedExplorerOrigins
        const mismatched = ValidateNativeBrandConfigSafe({
            ...base,
            api: {
                ...api,
                explorerUrl: 'https://a.example.com/workspace',
                allowedExplorerOrigins: ['https://b.example.com'],
            },
        });
        expect(mismatched.Valid).toBe(false);
        expect(mismatched.Errors.join(' ')).toContain('https://a.example.com');
        expect(mismatched.Errors.join(' ')).toContain('allowedExplorerOrigins');

        // 2. Omitting allowedExplorerOrigins still allows explorerUrl
        const omittedAllowlist = ValidateNativeBrandConfigSafe({
            ...base,
            api: {
                defaultServerUrl: api.defaultServerUrl,
                allowServerSwitching: api.allowServerSwitching,
                authDiscoveryMode: api.authDiscoveryMode,
                explorerUrl: 'https://a.example.com/workspace',
            },
        });
        expect(omittedAllowlist.Valid).toBe(true);

        // 3. Stamp-to-Desktop round-trip: stamped brand-stamped.json preserves explorerUrl + allowedExplorerOrigins in DesktopApp
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-stamp-desktop-roundtrip-'));
        tempDirs.push(outDir);
        const stamped = StampNativeBrand({
            ConfigSource: ValidateNativeBrandConfig(base),
            ConfigDir: exampleAssetsDir,
            Target: 'desktop',
            OutputDir: outDir,
        });

        const desktopBuilderConfigUrl = pathToFileURL(
            path.resolve(pkgRoot, '..', 'DesktopApp', 'electron-builder.config.mjs')
        ).href;
        const desktopMod = (await import(desktopBuilderConfigUrl)) as {
            LoadDesktopBrandConfig: (
                env?: Record<string, string | undefined>,
                explicitPath?: string
            ) => { payload: Record<string, unknown> } | null;
            BuildSafeDesktopBrandRuntimeConfig: (
                loadedBrand?: { payload: Record<string, unknown> } | null
            ) => {
                api: {
                    explorerUrl?: string;
                    allowedExplorerOrigins?: string[];
                };
                capabilities: { desktopControlEnabled: boolean };
                links?: Record<string, string>;
            };
        };

        const loadedByDesktop = desktopMod.LoadDesktopBrandConfig({}, stamped.StampedConfigPath);
        expect(loadedByDesktop).not.toBeNull();
        const desktopRuntime = desktopMod.BuildSafeDesktopBrandRuntimeConfig(loadedByDesktop);
        expect(desktopRuntime.api.explorerUrl).toBe('https://portal.morecheese.example');
        expect(desktopRuntime.api.allowedExplorerOrigins).toEqual([
            'https://portal.morecheese.example',
            'http://localhost:4201',
        ]);
        expect(desktopRuntime.capabilities.desktopControlEnabled).toBe(false);
        expect(desktopRuntime.links?.privacyPolicyUrl).toBe('https://morecheese.example/privacy');
    });

    it('Cycle 3 F-1: strictly validates extension match patterns, rejects unparseable/scheme-less loopback patterns, and rejects single-label wildcards like https://*.com/* in externally_connectable', () => {
        // 1. Strict parser & validator accept valid MV3 match patterns and reject malformed ones
        expect(IsValidExtensionMatchPattern('<all_urls>')).toBe(true);
        expect(IsValidExtensionMatchPattern('https://portal.example.com/*')).toBe(true);
        expect(IsValidExtensionMatchPattern('https://*.linkedin.com/*')).toBe(true);
        expect(IsValidExtensionMatchPattern('http://localhost:4200/*')).toBe(true);
        expect(IsValidExtensionMatchPattern('http://localhost:*/*')).toBe(true);
        expect(IsValidExtensionMatchPattern('*://[::1]/*')).toBe(true);
        expect(IsValidExtensionMatchPattern('https://*.com/*')).toBe(true);

        const malformedPatterns = [
            'portal.example.com',
            'https://portal.example.com',
            'localhost:4200/*',
            'notapattern',
            'ftp://portal.example.com/*',
            'https://user:pass@portal.example.com/*',
            'https://foo.*.example.com/*',
            'https://portal.example.com:99999/*',
            'https://portal.example.com/#frag',
            '',
        ];
        for (const bad of malformedPatterns) {
            expect(IsValidExtensionMatchPattern(bad)).toBe(false);
            expect(ParseExtensionMatchPattern(bad)).toBeNull();
        }

        // Single-label wildcards are flagged as broad & invalid for externally_connectable
        expect(IsSingleLabelWildcardMatchPattern('https://*.com/*')).toBe(true);
        expect(IsSingleLabelWildcardMatchPattern('*://*.org/*')).toBe(true);
        expect(IsSingleLabelWildcardMatchPattern('https://*.example.com/*')).toBe(false);
        expect(IsBroadHostMatchPattern('https://*.com/*')).toBe(true);
        expect(IsValidExternallyConnectableMatchPattern('https://*.com/*')).toBe(false);
        expect(IsValidExternallyConnectableMatchPattern('https://*.example.com/*')).toBe(true);
        expect(IsValidExternallyConnectableMatchPattern('https://portal.example.com/*')).toBe(true);

        // 2. Public-CWS host resolver and connectable filters fail closed on unparseable inputs
        for (const bad of ['portal.example.com', 'https://portal.example.com', 'localhost:4200/*', 'notapattern']) {
            expect(() =>
                ResolvePublicCwsHostPermissions({ HostPermissions: [bad] })
            ).toThrow(/Invalid host_permissions/i);
            expect(() =>
                ResolvePublicCwsHostPermissions({
                    HostPermissions: ['https://portal.example.com/*'],
                    OptionalHostPermissions: [bad],
                })
            ).toThrow(/Invalid optional_host_permissions/i);
            expect(() => FilterLoopbackMatchPatterns([bad])).toThrow(/Invalid match pattern/i);
            expect(() => AssertNoBroadExternallyConnectableMatches([bad])).toThrow(
                /Invalid externally_connectable\.matches/i
            );
        }

        // Single-label wildcard https://*.com/* is rejected in externally_connectable (both flavors)
        expect(() => AssertNoBroadExternallyConnectableMatches(['https://*.com/*'])).toThrow(
            /single-label wildcard/i
        );
        expect(() =>
            AssertValidExternallyConnectableMatches(['https://*.com/*'], { AllowBroadPatterns: true })
        ).toThrow(/single-label wildcard/i);

        // And in public-cws hostPermissions, https://*.com/* is treated as broad (never stays in host_permissions)
        expect(
            ResolvePublicCwsHostPermissions({
                HostPermissions: ['https://*.com/*'],
                FallbackHostPermissions: ['https://portal.morecheese.example/*'],
            })
        ).toEqual({
            HostPermissions: ['https://portal.morecheese.example/*'],
            OptionalHostPermissions: ['https://*/*'],
        });

        // 3. Zod schema rejects malformed patterns across all three arrays & single-label wildcards in externallyConnectableMatches
        const base = createMoreCheeseTier3Fixture();
        const identity = base.identity as Record<string, unknown>;
        const ext = identity.browserExtension as Record<string, unknown>;

        const badHost = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: { ...ext, hostPermissions: ['localhost:4200/*', 'https://*.com/*'] },
            },
        });
        expect(badHost.Valid).toBe(false);
        expect(badHost.Errors.join(' ')).toMatch(/hostPermissions/i);

        const badPathlessHost = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: { ...ext, hostPermissions: ['https://portal.example.com'] },
            },
        });
        expect(badPathlessHost.Valid).toBe(false);
        expect(badPathlessHost.Errors.join(' ')).toMatch(/hostPermissions/i);

        const badSchemelessHost = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: { ...ext, hostPermissions: ['portal.example.com'] },
            },
        });
        expect(badSchemelessHost.Valid).toBe(false);
        expect(badSchemelessHost.Errors.join(' ')).toMatch(/hostPermissions/i);

        const badOptional = ValidateNativeBrandConfigSafe({
            ...base,
            identity: {
                ...identity,
                browserExtension: { ...ext, optionalHostPermissions: ['notapattern'] },
            },
        });
        expect(badOptional.Valid).toBe(false);
        expect(badOptional.Errors.join(' ')).toMatch(/optionalHostPermissions/i);

        for (const flavor of ['public-cws', 'enterprise-mdm'] as const) {
            const badConnectableTld = ValidateNativeBrandConfigSafe({
                ...base,
                identity: {
                    ...identity,
                    browserExtension: {
                        ...ext,
                        distributionFlavor: flavor,
                        externallyConnectableMatches: ['https://*.com/*'],
                    },
                },
            });
            expect(badConnectableTld.Valid).toBe(false);
            expect(badConnectableTld.Errors.join(' ')).toMatch(/externallyConnectableMatches/i);

            const badConnectableLoopback = ValidateNativeBrandConfigSafe({
                ...base,
                identity: {
                    ...identity,
                    browserExtension: {
                        ...ext,
                        distributionFlavor: flavor,
                        externallyConnectableMatches: ['localhost:4200/*'],
                    },
                },
            });
            expect(badConnectableLoopback.Valid).toBe(false);
            expect(badConnectableLoopback.Errors.join(' ')).toMatch(/externallyConnectableMatches/i);
        }

        // 4. Bypassing Zod directly into BuildStampedExtensionManifest still fails closed
        const validConfig = ValidateNativeBrandConfig(base);
        const validProfile = BuildStampedExtensionBrandProfile(validConfig);
        expect(() =>
            BuildStampedExtensionManifest({
                ...validProfile,
                DistributionFlavor: 'public-cws',
                HostPermissions: ['localhost:4200/*'],
            })
        ).toThrow(/Invalid host_permissions/i);
        expect(() =>
            BuildStampedExtensionManifest({
                ...validProfile,
                DistributionFlavor: 'public-cws',
                ExternallyConnectableMatches: ['https://*.com/*'],
            })
        ).toThrow(/single-label wildcard/i);
    });
});
