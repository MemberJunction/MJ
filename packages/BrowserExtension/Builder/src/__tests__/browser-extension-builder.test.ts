import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import {
    REDACTED_SENTINEL,
    ValidateBrandProfileSchema,
} from '@memberjunction/browser-extension-core';
import {
    ExtensionBrandBuilder,
    ParseMjExtBuildArgs,
    ParsePngDimensions,
    RasterizeBrandIconPng,
    RunMjExtBuildCli,
    ValidateExtensionBrandProfile,
} from '../index.js';

const REPO_METADATA_DIR = path.resolve(__dirname, '../../../../../metadata');
const TEST_EXT_ID = 'mj-test-extension-id';
const TEST_INTERNAL_SENDER = {
    id: TEST_EXT_ID,
    url: `chrome-extension://${TEST_EXT_ID}/sidepanel.html`,
};
const TEST_PORTAL_SENDER = {
    id: TEST_EXT_ID,
    url: 'https://app.memberjunction.com/workspace',
    tab: { id: 101, url: 'https://app.memberjunction.com/workspace', windowId: 1 },
};
const TEST_EXTERNAL_PORTAL_SENDER = {
    url: 'https://acme.example.com/portal',
    tab: { id: 102, url: 'https://acme.example.com/portal', windowId: 1 },
};

/**
 * Creates a temporary downstream repository `metadata/` directory containing `MJ: Brand Kits`
 * and `MJ: Applications` (`AgentSettings.BrowserExtension`) rows for `Acme Assist` and `Northwind Portal`.
 */
function createDownstreamMetadataFixture(baseDir: string): string {
    const metadataDir = path.join(baseDir, 'downstream-metadata');
    const brandKitsDir = path.join(metadataDir, 'brand-kits');
    const appSettingsDir = path.join(metadataDir, 'app-agent-settings');
    fs.mkdirSync(brandKitsDir, { recursive: true });
    fs.mkdirSync(appSettingsDir, { recursive: true });

    fs.writeFileSync(
        path.join(brandKitsDir, '.brand-kits.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist Brand',
                        Description: 'Enterprise Community Intelligence Sidekick for member engagement.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#7c3aed' },
                                { Name: 'Accent', Value: '#ec4899' },
                                { Name: 'Navy', Value: '#4c1d95' },
                            ],
                            Typography: [
                                { Role: 'Headline', FontFamily: 'Plus Jakarta Sans, sans-serif' },
                                { Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' },
                                { Role: 'Data', FontFamily: 'JetBrains Mono, monospace' },
                            ],
                        },
                    },
                    primaryKey: { ID: '11111111-2222-4333-8444-555555555555' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal Brand',
                        Description: 'Continuous Learning & Workflow Companion for micro-learning and playbooks.',
                        Style: {
                            Palette: [
                                { Name: 'Primary', Value: '#0ea5e9' },
                                { Name: 'Accent', Value: '#10b981' },
                                { Name: 'Navy', Value: '#0c4a6e' },
                            ],
                            Typography: [
                                { Role: 'Body', FontFamily: 'DM Sans, system-ui, sans-serif' },
                                { Role: 'Data', FontFamily: 'Fira Code, monospace' },
                            ],
                        },
                    },
                    primaryKey: { ID: '66666666-7777-4888-9999-aaaaaaaaaaaa' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    fs.writeFileSync(
        path.join(appSettingsDir, '.downstream-apps.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'Acme Assist',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'acme-assist',
                                ExtensionName: 'Acme Assist — Workspace Sidekick',
                                ShortName: 'AcmeAssist',
                                Description:
                                    'Workspace Intelligence Sidekick for member engagement and committee workflows.',
                                Version: '6.2.0',
                                AssistantDisplayName: 'Acme Assist',
                                SidePanelHeaderTitle: 'Acme Assist — Workspace Sidekick',
                                DefaultServerUrl: 'https://api.acme.example.org/graphql',
                                DefaultPortalUrl: 'https://portal.acme.example.org',
                                DefaultAuthProvider: 'auth0',
                                FirefoxExtensionID: 'acme-assist@acme.example.org',
                                SafariBundleIdentifier: 'org.example.acme.assist.extension',
                                SupportedBrowsers: ['chrome', 'edge', 'firefox', 'safari'],
                                DefaultControlBackend: 'content-script',
                                AllowDebuggerCDP: false,
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Acme Assist Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Acme Assist' },
                },
                {
                    fields: {
                        Name: 'Northwind Portal',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'northwind-portal',
                                ExtensionName: 'Northwind — Workflow Companion',
                                ShortName: 'Northwind',
                                Description:
                                    'Continuous Workflow Companion delivering contextual micro-learning and playbooks.',
                                Version: '6.2.0',
                                AssistantDisplayName: 'Northwind',
                                SidePanelHeaderTitle: 'Northwind — Workflow Companion',
                                DefaultServerUrl: 'https://api.northwind.example.com/graphql',
                                DefaultPortalUrl: 'https://portal.northwind.example.com',
                                DefaultAuthProvider: 'okta',
                                FirefoxExtensionID: 'northwind@northwind.example.com',
                                SafariBundleIdentifier: 'com.example.northwind.extension',
                                SupportedBrowsers: ['chrome', 'edge', 'firefox', 'safari'],
                                DefaultControlBackend: 'auto',
                                AllowDebuggerCDP: true,
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Northwind Portal Brand',
                            },
                        },
                    },
                    primaryKey: { ID: '@lookup:MJ: Applications.Name=Northwind Portal' },
                },
            ],
            null,
            2
        ),
        'utf8'
    );

    return metadataDir;
}

describe('@memberjunction/browser-extension-builder', () => {
    it('loads MemberJunction Co-Pilot from MJ Core metadata/ and downstream Acme Assist & Northwind Portal from metadata rows', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-meta-test-'));
        try {
            const builder = new ExtensionBrandBuilder();

            // 1. Canonical MJ Co-Pilot from MJ Core's real metadata/ directory
            const copilot = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            expect(copilot.BrandSlug).toBe('mj-copilot');
            expect(copilot.BrandName).toBe('MemberJunction Agent');
            expect(copilot.ShortName).toBe('MJ Agent');
            expect(copilot.AgentTabLabel).toBe('Agent');
            expect(copilot.ThemeSeeds.primary).toBe('#0076B6');
            expect(copilot.ThemeSeeds.accent).toBe('#5CC0ED');
            expect(copilot.IncludeDebuggerPermission).toBe(true);
            expect(copilot.BrandKitID).toBe('DBBE8BC2-8FEF-4DA9-B24A-C6038129B696');

            // 2. Downstream Acme Assist & Northwind Portal from downstream metadata rows
            const downstreamMetaDir = createDownstreamMetadataFixture(tmpDir);
            const acme = builder.LoadBrandProfileFromMetadata({
                MetadataDir: downstreamMetaDir,
                ApplicationName: 'Acme Assist',
            });
            expect(acme.BrandSlug).toBe('acme-assist');
            expect(acme.IncludeDebuggerPermission).toBe(false);
            expect(acme.ThemeSeeds.primary).toBe('#7c3aed');
            expect(acme.ExternallyConnectableMatches).toEqual(['https://portal.acme.example.org/*']);

            const northwind = builder.LoadBrandProfileFromMetadata({
                MetadataDir: downstreamMetaDir,
                ApplicationName: 'Northwind Portal',
            });
            expect(northwind.BrandSlug).toBe('northwind-portal');
            expect(northwind.DefaultControlBackend).toBe('auto');
            expect(northwind.ThemeSeeds.primary).toBe('#0ea5e9');
            expect(northwind.ExternallyConnectableMatches).toEqual(['https://portal.northwind.example.com/*']);

            expect(() =>
                ValidateExtensionBrandProfile({
                    ...copilot,
                    ThemeSeeds: { primary: 'not-a-hex-color' },
                })
            ).toThrow();
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('builds multi-browser extensions (chrome, edge, firefox, safari) from metadata rows via CLI & BuildFromMetadata', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-build-multi-'));
        try {
            const downstreamMetaDir = createDownstreamMetadataFixture(tmpDir);

            // Build MJ Co-Pilot across all 4 browsers via CLI from repo metadata/
            const copilotCli = RunMjExtBuildCli([
                '--metadata-dir',
                REPO_METADATA_DIR,
                '--app-name',
                'Data Explorer',
                '--browser',
                'all',
                '--out',
                tmpDir,
            ]);
            expect(copilotCli.ExitCode).toBe(0);
            expect(copilotCli.BuiltSlugs).toEqual(['mj-copilot']);
            expect(copilotCli.BuiltBrowsers).toEqual(['chrome', 'edge', 'firefox', 'safari']);

            // Verify Chrome & Edge manifests have side_panel, service_worker, and optional debugger
            for (const chromiumTarget of ['chrome', 'edge'] as const) {
                const manifest = JSON.parse(
                    fs.readFileSync(path.join(tmpDir, 'mj-copilot', chromiumTarget, 'manifest.json'), 'utf8')
                ) as {
                    side_panel?: { default_path: string };
                    background: { service_worker?: string };
                    optional_permissions?: string[];
                    permissions: string[];
                };
                expect(manifest.side_panel?.default_path).toBe('sidepanel.html');
                expect(manifest.background.service_worker).toBe('service-worker.js');
                expect(manifest.optional_permissions).toContain('debugger');
                expect(manifest.permissions).toContain('offscreen');

                const targetDir = path.join(tmpDir, 'mj-copilot', chromiumTarget);
                expect(fs.existsSync(path.join(targetDir, 'brand-config.js'))).toBe(true);
                expect(fs.existsSync(path.join(targetDir, 'sidepanel-app', 'main.js'))).toBe(true);
                expect(fs.existsSync(path.join(targetDir, 'sidepanel-app', 'polyfills.js'))).toBe(true);
                expect(fs.existsSync(path.join(targetDir, 'sidepanel-app', 'styles.css'))).toBe(true);
                expect(fs.existsSync(path.join(targetDir, 'sidepanel.js'))).toBe(false);

                const sidePanelHtml = fs.readFileSync(path.join(targetDir, 'sidepanel.html'), 'utf8');
                expect(sidePanelHtml).toContain('<mj-extension-sidepanel-app></mj-extension-sidepanel-app>');
                expect(sidePanelHtml).not.toContain('<iframe');
            }

            // Verify Firefox manifest has sidebar_action, background.scripts, gecko ID, identity + managed_schema, and NO debugger/offscreen
            const firefoxManifest = JSON.parse(
                fs.readFileSync(path.join(tmpDir, 'mj-copilot', 'firefox', 'manifest.json'), 'utf8')
            ) as {
                sidebar_action?: { default_panel: string };
                side_panel?: unknown;
                background: { scripts?: string[] };
                browser_specific_settings?: { gecko?: { id: string } };
                storage?: { managed_schema?: string };
                optional_permissions?: string[];
                permissions: string[];
            };
            expect(firefoxManifest.sidebar_action?.default_panel).toBe('sidepanel.html');
            expect(firefoxManifest.side_panel).toBeUndefined();
            expect(firefoxManifest.background.scripts).toEqual(['service-worker.js']);
            expect(firefoxManifest.browser_specific_settings?.gecko?.id).toBe('mj-copilot@memberjunction.org');
            expect(firefoxManifest.permissions).toContain('identity');
            expect(firefoxManifest.storage?.managed_schema).toBe('managed-schema.json');
            expect(firefoxManifest.optional_permissions).toBeUndefined();
            expect(firefoxManifest.permissions).not.toContain('offscreen');
            expect(firefoxManifest.permissions).not.toContain('debugger');

            // Verify Safari manifest has action.default_popup, externally_connectable, no debugger, and emits safari-extension-metadata.json
            const safariManifest = JSON.parse(
                fs.readFileSync(path.join(tmpDir, 'mj-copilot', 'safari', 'manifest.json'), 'utf8')
            ) as {
                action: { default_popup?: string };
                side_panel?: unknown;
                externally_connectable?: { matches: string[] };
                optional_permissions?: string[];
                permissions: string[];
            };
            expect(safariManifest.action.default_popup).toBe('sidepanel.html');
            expect(safariManifest.side_panel).toBeUndefined();
            expect(safariManifest.externally_connectable?.matches.length).toBeGreaterThan(0);
            expect(safariManifest.optional_permissions).toBeUndefined();
            expect(safariManifest.permissions).not.toContain('debugger');

            const safariMeta = JSON.parse(
                fs.readFileSync(
                    path.join(tmpDir, 'mj-copilot', 'safari', 'safari-extension-metadata.json'),
                    'utf8'
                )
            ) as { BundleIdentifier: string; XcodeConverterCommand: string };
            expect(safariMeta.BundleIdentifier).toBe('org.memberjunction.copilot.extension');
            expect(safariMeta.XcodeConverterCommand).toContain('safari-web-extension-converter');

            // Verify downstream Acme Assist (AllowDebuggerCDP: false) omits debugger on Chrome too
            const acmeCli = RunMjExtBuildCli([
                '--metadata-dir',
                downstreamMetaDir,
                '--app-name',
                'Acme Assist',
                '--out',
                tmpDir,
            ]);
            expect(acmeCli.ExitCode).toBe(0);
            const acmeManifest = JSON.parse(
                fs.readFileSync(path.join(tmpDir, 'acme-assist', 'manifest.json'), 'utf8')
            ) as { optional_permissions?: string[]; permissions: string[] };
            expect(acmeManifest.optional_permissions).toBeUndefined();
            expect(acmeManifest.permissions).not.toContain('debugger');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('rasterizes real 16/32/48/128 PNG icons, emits valid Chromium managed-schema.json, and hydrates brand-config.js in service-worker', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-png-mdm-test-'));
        try {
            const builder = new ExtensionBrandBuilder();
            const customProfile = {
                BrandSlug: 'acme-white-label',
                BrandName: 'Acme Browser Companion',
                ShortName: 'Acme',
                Version: '3.4.0',
                Description: 'Enterprise white-label extension',
                AssistantDisplayName: 'Acme Guide',
                PortalDisplayName: 'Acme Portal',
                PlatformDisplayName: 'Acme Cloud',
                Tagline: 'Enterprise white-label workflow companion',
                HeaderLogoUrl: 'https://cdn.acme.example.com/mark.svg',
                DefaultServerUrl: 'https://api.acme.example.com/graphql',
                DefaultAuthProvider: 'custom-oidc' as const,
                PrivacyPolicyURL: 'https://acme.example.com/privacy',
                SupportURL: 'https://acme.example.com/support',
                HomepageURL: 'https://acme.example.com',
                MinimumChromeVersion: '122',
                UseChromeIdentityRedirect: true,
                OAuthProviders: [
                    {
                        Type: 'msal' as const,
                        DisplayName: 'Acme Entra ID',
                        ClientId: '11111111-2222-3333-4444-555555555555',
                        Authority: 'https://login.microsoftonline.com/common',
                        Scopes: ['openid', 'profile', 'email'],
                    },
                ],
                RunPrivacyMode: 'EphemeralPayload' as const,
                DefaultControlBackend: 'content-script' as const,
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: {
                    primary: '#0d9488',
                    accent: '#2dd4bf',
                    tertiary: '#134e4a',
                    radius: 8,
                },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            const built = builder.BuildBrandedExtension({
                BrandSource: customProfile,
                TargetBrowser: 'chrome',
                OutputRootDir: tmpDir,
                CreateZipArchive: false,
            });
            expect(fs.existsSync(path.join(built.UnpackedDir, 'managed-schema.json'))).toBe(true);

            // Verify every PNG icon has real requested IHDR dimensions (zero 1x1 stub!)
            const expectedSizes: Array<[string, number]> = [
                ['icons/icon-16.png', 16],
                ['icons/icon-32.png', 32],
                ['icons/icon-48.png', 48],
                ['icons/icon-128.png', 128],
            ];
            for (const [relPath, dim] of expectedSizes) {
                const buf = fs.readFileSync(path.join(built.UnpackedDir, relPath));
                // PNG magic + IHDR width/height bytes 16..24
                expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
                const width = buf.readUInt32BE(16);
                const height = buf.readUInt32BE(20);
                expect(width).toBe(dim);
                expect(height).toBe(dim);
            }

            // Verify Chromium managed-schema.json & manifest.storage.managed_schema
            const manifest = JSON.parse(
                fs.readFileSync(path.join(built.UnpackedDir, 'manifest.json'), 'utf8')
            ) as {
                homepage_url?: string;
                minimum_chrome_version?: string;
                storage?: { managed_schema?: string };
            };
            expect(manifest.homepage_url).toBe('https://acme.example.com');
            expect(manifest.minimum_chrome_version).toBe('122');
            expect(manifest.storage?.managed_schema).toBe('managed-schema.json');

            const managedSchema = JSON.parse(
                fs.readFileSync(path.join(built.UnpackedDir, 'managed-schema.json'), 'utf8')
            ) as {
                type: string;
                properties: Record<string, { type: string; enum?: string[] }>;
            };
            expect(managedSchema.type).toBe('object');
            expect(Object.keys(managedSchema.properties)).toEqual(
                expect.arrayContaining([
                    'LockedServerUrl',
                    'AllowedServerUrls',
                    'LockedSupportPermissionCeiling',
                    'LockedExposureCeiling',
                    'TenantOrganizationID',
                ])
            );

            // Verify brand-config.js hydrates globalThis.__MJ_EXTENSION_BRAND_PROFILE__ and service-worker.js imports it without hardcoded mj-copilot / 6.2.0
            const brandConfigJs = fs.readFileSync(path.join(built.UnpackedDir, 'brand-config.js'), 'utf8');
            expect(brandConfigJs).toContain('globalThis.__MJ_EXTENSION_BRAND_PROFILE__');
            expect(brandConfigJs).toContain('"PortalDisplayName": "Acme Portal"');
            expect(brandConfigJs).toContain('"PlatformDisplayName": "Acme Cloud"');

            const swJs = fs.readFileSync(path.join(built.UnpackedDir, 'service-worker.js'), 'utf8');
            expect(swJs).toContain("import './brand-config.js'");
            expect(swJs).not.toContain('mj-copilot');
            expect(swJs).not.toContain('6.2.0');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('propagates RunPrivacyMode in stamped service-worker.js and content-script.js MJ_EXT_SESSION_HANDOFF acknowledgments (CR-6)', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr6-repro-'));
        try {
            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: {
                    BrandSlug: 'cr6-brand',
                    BrandName: 'CR6 Agent',
                    ShortName: 'CR6',
                    Version: '1.0.0',
                    Description: 'CR6 handoff privacy check',
                    AssistantDisplayName: 'CR6',
                    Tagline: 'CR6 Tagline',
                    RunPrivacyMode: 'EphemeralPayload',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['<all_urls>'],
                    ExternallyConnectableMatches: ['https://acme.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0f766e' },
                    Icons: { Icon16: '16.png', Icon32: '32.png', Icon48: '48.png', Icon128: '128.png' },
                },
                TargetBrowser: 'chrome',
                OutputRootDir: tmpDir,
                CreateZipArchive: false,
            });
            const swJs = fs.readFileSync(path.join(built.UnpackedDir, 'service-worker.js'), 'utf8');
            const csJs = fs.readFileSync(path.join(built.UnpackedDir, 'content-script.js'), 'utf8');
            const brandConfigJs = fs.readFileSync(path.join(built.UnpackedDir, 'brand-config.js'), 'utf8');
            expect(swJs).toContain('RunPrivacyMode');
            expect(csJs).toContain('RunPrivacyMode');

            // Execute stamped service-worker.js in vm to prove omitted & explicit RunPrivacyMode normalization
            const storedUpdates: Array<Record<string, object>> = [];
            type ExtMessageListener = (
                msg: { Type: string; Payload?: Record<string, string> },
                sender: object,
                sendResponse: (res: Record<string, string | boolean>) => void
            ) => boolean;
            const externalListeners: ExtMessageListener[] = [];
            const runtimeListeners: ExtMessageListener[] = [];
            let nextSetBehavior: ((items: Record<string, object>) => Promise<void>) | null = null;
            const vmContext = vm.createContext({
                globalThis: {},
                console,
                URL,
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        getManifest: () => ({ version: '1.0.0' }),
                        onMessage: { addListener: (fn: ExtMessageListener) => runtimeListeners.push(fn) },
                        onMessageExternal: { addListener: (fn: ExtMessageListener) => externalListeners.push(fn) },
                    },
                    storage: {
                        local: {
                            set: async (items: Record<string, object>) => {
                                if (nextSetBehavior) {
                                    await nextSetBehavior(items);
                                    return;
                                }
                                if (items['mj_ext_handoff_session']) {
                                    storedUpdates.push(items);
                                }
                            },
                            remove: async () => {},
                        },
                    },
                },
            });
            vm.runInContext('Object.assign(globalThis, { chrome, console });', vmContext);
            vm.runInContext(brandConfigJs, vmContext);
            vm.runInContext(swJs.replace(/^\s*import\s+['"]\.\/brand-config\.js['"];?\s*$/m, ''), vmContext);

            let ackDefault: Record<string, string | boolean> | null = null;
            externalListeners[0](
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's1', ConversationID: 'c1', Topology: 'topology-a-shared-daemon' },
                },
                TEST_EXTERNAL_PORTAL_SENDER,
                (res) => {
                    ackDefault = res;
                }
            );
            await vi.waitFor(() => expect(ackDefault).not.toBeNull());
            expect(ackDefault?.['Accepted']).toBe(true);
            expect(ackDefault?.['ZeroBlipGuaranteed']).toBe(true);
            expect(ackDefault?.['RunPrivacyMode']).toBe('EphemeralPayload');
            expect((storedUpdates[0]?.['mj_ext_handoff_session'] as { RunPrivacyMode?: string })?.RunPrivacyMode).toBe(
                'EphemeralPayload'
            );

            let ackExplicit: Record<string, string | boolean> | null = null;
            runtimeListeners[0](
                {
                    Type: 'MJ_EXT_HOST_SYNC',
                    Payload: { ConversationID: 'c2', RunPrivacyMode: 'Standard' },
                },
                { id: TEST_EXT_ID, url: 'https://acme.example.com/portal' },
                () => {}
            );
            externalListeners[0](
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: {
                        SessionID: 's2',
                        ConversationID: 'c2',
                        Topology: 'topology-b-warm-resume',
                        RunPrivacyMode: 'Standard',
                    },
                },
                TEST_EXTERNAL_PORTAL_SENDER,
                (res) => {
                    ackExplicit = res;
                }
            );
            await vi.waitFor(() => expect(ackExplicit).not.toBeNull());
            expect(ackExplicit?.['Accepted']).toBe(true);
            expect(ackExplicit?.['ActiveTopology']).toBe('topology-b-warm-resume');
            expect(ackExplicit?.['ZeroBlipGuaranteed']).toBe(false);
            expect(ackExplicit?.['RunPrivacyMode']).toBe('Standard');
            expect((storedUpdates.at(-1)?.['mj_ext_handoff_session'] as { RunPrivacyMode?: string })?.RunPrivacyMode).toBe(
                'Standard'
            );

            // Delayed storage write must delay ack until storage resolves
            let releaseDelayedWrite!: () => void;
            nextSetBehavior = (items) => {
                if (items['mj_ext_handoff_session']) {
                    return new Promise<void>((resolve) => {
                        releaseDelayedWrite = () => {
                            storedUpdates.push(items);
                            resolve();
                        };
                    });
                }
                return Promise.resolve();
            };
            let delayedAck: Record<string, string | boolean> | null = null;
            externalListeners[0](
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's3', ConversationID: 'c3', Topology: 'topology-a-shared-daemon' },
                },
                TEST_EXTERNAL_PORTAL_SENDER,
                (res) => {
                    delayedAck = res;
                }
            );
            await vi.waitFor(() => expect(releaseDelayedWrite).toBeTypeOf('function'));
            expect(delayedAck).toBeNull();
            releaseDelayedWrite();
            await vi.waitFor(() => expect(delayedAck).not.toBeNull());
            expect(delayedAck?.['Accepted']).toBe(true);

            // Rejected storage write must return structured failure with ZeroBlipGuaranteed: false
            nextSetBehavior = async () => {
                throw new Error('QuotaExceededError');
            };
            let failedAck: Record<string, string | boolean> | null = null;
            externalListeners[0](
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's4', ConversationID: 'c4', Topology: 'topology-a-shared-daemon' },
                },
                TEST_EXTERNAL_PORTAL_SENDER,
                (res) => {
                    failedAck = res;
                }
            );
            await vi.waitFor(() => expect(failedAck).not.toBeNull());
            expect(failedAck?.['Accepted']).toBe(false);
            expect(failedAck?.['ZeroBlipGuaranteed']).toBe(false);
            expect(failedAck?.['ErrorMessage']).toContain('QuotaExceededError');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('propagates rejected worker handoffs through the generated content script', async () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        const script = builder['generateContentScriptBundle'](profile);
        const win: { top?: object; location?: { href: string } } = {
            location: { href: 'https://app.memberjunction.com/explorer' },
        };
        win.top = win;
        type Listener = (msg: object, sender: object, reply: (ack: object) => void) => boolean;
        let listener!: Listener;
        let sendMode: 'reject-obj' | 'reject-throw' | 'accept' = 'reject-obj';
        const runtime = {
            id: TEST_EXT_ID,
            onMessage: { addListener: (fn: Listener) => { listener = fn; } },
            sendMessage: async () => {
                if (sendMode === 'reject-obj') {
                    return { Accepted: false, ErrorMessage: 'write failed' };
                }
                if (sendMode === 'reject-throw') {
                    throw new Error('runtime channel closed');
                }
                return { Accepted: true };
            },
        };
        const domListeners: Record<string, Array<(ev: { detail?: object }) => void>> = {};
        const dispatchedResponses: Array<{ RequestId?: string; Result?: Record<string, unknown> }> = [];
        class FakeCustomEvent {
            public readonly type: string;
            public readonly detail: unknown;
            public constructor(type: string, init?: { detail?: unknown }) {
                this.type = type;
                this.detail = init?.detail;
            }
        }
        vm.runInNewContext(script, {
            URL,
            window: win,
            chrome: { runtime },
            CustomEvent: FakeCustomEvent,
            document: {
                documentElement: { getAttribute: vi.fn(), setAttribute: vi.fn() },
                addEventListener: (name: string, fn: (ev: { detail?: object }) => void) => {
                    domListeners[name] = domListeners[name] ?? [];
                    domListeners[name].push(fn);
                },
                dispatchEvent: (ev: { detail?: { RequestId?: string; Result?: Record<string, unknown> } }) => {
                    if (ev?.detail) {
                        dispatchedResponses.push(ev.detail);
                    }
                },
            },
        });

        const ack = await new Promise<object>((resolve) =>
            listener(
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's', ConversationID: 'c', Topology: 'topology-b-warm-resume' },
                },
                TEST_INTERNAL_SENDER,
                resolve
            )
        );
        expect(ack).toMatchObject({ Accepted: false, ZeroBlipGuaranteed: false, ErrorMessage: 'write failed' });

        // Verify DOM mj-ext-command -> mj-ext-response also awaits and propagates failures & topology-derived ZeroBlipGuaranteed
        sendMode = 'reject-throw';
        for (const fn of domListeners['mj-ext-command'] ?? []) {
            fn({
                detail: {
                    RequestId: 'dom-req-fail',
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's2', ConversationID: 'c2', Topology: 'topology-a-shared-daemon' },
                },
            });
        }
        await vi.waitFor(() => expect(dispatchedResponses).toHaveLength(1));
        expect(dispatchedResponses[0].Result).toMatchObject({
            Accepted: false,
            ZeroBlipGuaranteed: false,
            ErrorMessage: 'runtime channel closed',
        });

        sendMode = 'accept';
        for (const fn of domListeners['mj-ext-command'] ?? []) {
            fn({
                detail: {
                    RequestId: 'dom-req-warm',
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: { SessionID: 's3', ConversationID: 'c3', Topology: 'topology-b-warm-resume' },
                },
            });
        }
        await vi.waitFor(() => expect(dispatchedResponses).toHaveLength(2));
        expect(dispatchedResponses[1].Result).toMatchObject({
            Accepted: true,
            ActiveTopology: 'topology-b-warm-resume',
            ZeroBlipGuaranteed: false,
        });
    });

    it('packages relative HeaderLogoUrl assets into unpacked dir and ZIP, rejects missing/unsafe paths, and retains URL/data-URI logos (Finding 11)', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-header-logo-'));
        try {
            const brandDir = path.join(tmpDir, 'brand-src');
            const outDir = path.join(tmpDir, 'out');
            const logoRelPath = 'assets/logos/acme-mark.svg';
            const logoFullPath = path.join(brandDir, logoRelPath);
            fs.mkdirSync(path.dirname(logoFullPath), { recursive: true });
            const svgBytes = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
            fs.writeFileSync(logoFullPath, svgBytes, 'utf8');

            const brandJsonPath = path.join(brandDir, 'mj-extension-brand.json');
            const baseProfile = {
                BrandSlug: 'logo-fixture',
                BrandName: 'Logo Fixture Extension',
                ShortName: 'LogoFix',
                Version: '1.2.3',
                Description: 'Fixture verifying relative HeaderLogoUrl asset packaging',
                AssistantDisplayName: 'LogoFix',
                Tagline: 'Logo Packaging Verification',
                HeaderLogoUrl: logoRelPath,
                DefaultControlBackend: 'content-script' as const,
                IncludeDebuggerPermission: false,
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0f766e' },
                Icons: {
                    Icon16: 'icons/16.png',
                    Icon32: 'icons/32.png',
                    Icon48: 'icons/48.png',
                    Icon128: 'icons/128.png',
                },
            };
            fs.writeFileSync(brandJsonPath, JSON.stringify(baseProfile, null, 2), 'utf8');

            const builder = new ExtensionBrandBuilder();
            const built = builder.BuildBrandedExtension({
                BrandSource: brandJsonPath,
                OutputRootDir: outDir,
                TargetBrowser: 'chrome',
                CreateZipArchive: true,
            });

            // 1. Unpacked directory contains the copied header logo at its relative path
            const packagedLogoPath = path.join(built.UnpackedDir, logoRelPath);
            expect(fs.existsSync(packagedLogoPath)).toBe(true);
            expect(fs.readFileSync(packagedLogoPath, 'utf8')).toBe(svgBytes);

            // 2. ZIP archive contains the exact relative path entry
            expect(built.ZipPath).not.toBeNull();
            const zipBuf = fs.readFileSync(built.ZipPath!);
            expect(zipBuf.includes(Buffer.from(logoRelPath, 'utf8'))).toBe(true);

            // 3. Multi-browser build from file path preserves brandSourceDir and packages the logo
            const multiOut = path.join(tmpDir, 'multi-out');
            const multi = builder.BuildMultiBrowserExtension({
                BrandSource: brandJsonPath,
                OutputRootDir: multiOut,
                TargetBrowsers: ['chrome', 'firefox'],
                CreateZipArchive: true,
            });
            expect(fs.existsSync(path.join(multi.chrome.UnpackedDir, logoRelPath))).toBe(true);
            expect(fs.existsSync(path.join(multi.firefox.UnpackedDir, logoRelPath))).toBe(true);
            expect(fs.readFileSync(multi.firefox.ZipPath!).includes(Buffer.from(logoRelPath, 'utf8'))).toBe(true);

            // 4. Missing source asset throws an explicit packaging error
            const missingJsonPath = path.join(brandDir, 'missing-logo.json');
            fs.writeFileSync(
                missingJsonPath,
                JSON.stringify({ ...baseProfile, BrandSlug: 'missing-logo', HeaderLogoUrl: 'assets/missing.svg' }),
                'utf8'
            );
            expect(() =>
                builder.BuildBrandedExtension({
                    BrandSource: missingJsonPath,
                    OutputRootDir: outDir,
                    CreateZipArchive: false,
                })
            ).toThrow(/not found/i);

            // 5. Path traversal is rejected
            const traversalJsonPath = path.join(brandDir, 'traversal-logo.json');
            fs.writeFileSync(
                traversalJsonPath,
                JSON.stringify({ ...baseProfile, BrandSlug: 'traversal-logo', HeaderLogoUrl: '../outside.svg' }),
                'utf8'
            );
            expect(() =>
                builder.BuildBrandedExtension({
                    BrandSource: traversalJsonPath,
                    OutputRootDir: outDir,
                    CreateZipArchive: false,
                })
            ).toThrow(/extension-relative/i);

            // 6. Data-URI and HTTPS URL logos are retained without filesystem lookup
            const dataUriBuilt = builder.BuildBrandedExtension({
                BrandSource: {
                    ...baseProfile,
                    BrandSlug: 'data-uri-brand',
                    HeaderLogoUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
                },
                OutputRootDir: outDir,
                CreateZipArchive: false,
            });
            expect(dataUriBuilt.BrandProfile.HeaderLogoUrl).toBe('data:image/svg+xml;base64,PHN2Zy8+');

            // 7. In-memory profile with explicit BrandSourceDir forwards relative HeaderLogoUrl to every browser target & ZIP
            const inMemoryMultiOut = path.join(tmpDir, 'in-memory-multi-out');
            const inMemoryMulti = builder.BuildMultiBrowserExtension({
                BrandSource: { ...baseProfile, BrandSlug: 'inmem-logo-multi' },
                BrandSourceDir: brandDir,
                OutputRootDir: inMemoryMultiOut,
                TargetBrowsers: ['chrome', 'firefox'],
                CreateZipArchive: true,
            });
            expect(fs.existsSync(path.join(inMemoryMulti.chrome.UnpackedDir, logoRelPath))).toBe(true);
            expect(fs.existsSync(path.join(inMemoryMulti.firefox.UnpackedDir, logoRelPath))).toBe(true);
            expect(fs.readFileSync(inMemoryMulti.chrome.ZipPath!).includes(Buffer.from(logoRelPath, 'utf8'))).toBe(true);
            expect(fs.readFileSync(inMemoryMulti.firefox.ZipPath!).includes(Buffer.from(logoRelPath, 'utf8'))).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('requests Chromium identity for identity-based OAuth and omits it for configured non-identity fallback', () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        for (const target of ['chrome', 'edge'] as const) {
            expect(builder.StampManifest({ ...profile, UseChromeIdentityRedirect: true }, target).permissions).toContain(
                'identity'
            );
            expect(
                builder.StampManifest({ ...profile, UseChromeIdentityRedirect: false }, target).permissions
            ).not.toContain('identity');
        }
    });

    it('enforces equivalent ThemeSeeds finite-number and range bounds across Core ValidateBrandProfileSchema and StampManifest', () => {
        const builder = new ExtensionBrandBuilder();
        const baseProfile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });

        const validBoundarySeeds = [
            { primary: '#0076B6', neutralChroma: 0, vibrancy: 0.5, radius: 0, depth: 0 },
            { primary: '#0076B6', neutralChroma: 1, vibrancy: 2, radius: 24, depth: 3 },
        ];
        for (const seeds of validBoundarySeeds) {
            const coreValidated = ValidateBrandProfileSchema({
                ...baseProfile,
                ThemeSeeds: seeds,
            });
            expect(() => builder.StampManifest(coreValidated, 'chrome')).not.toThrow();
        }

        const invalidSeeds: Array<Record<string, unknown>> = [
            { primary: '#0076B6', neutralChroma: -0.01 },
            { primary: '#0076B6', neutralChroma: 1.01 },
            { primary: '#0076B6', neutralChroma: Number.POSITIVE_INFINITY },
            { primary: '#0076B6', vibrancy: 0.49 },
            { primary: '#0076B6', vibrancy: 2.01 },
            { primary: '#0076B6', vibrancy: Number.NaN },
            { primary: '#0076B6', radius: -1 },
            { primary: '#0076B6', radius: 25 },
            { primary: '#0076B6', radius: Number.NEGATIVE_INFINITY },
            { primary: '#0076B6', depth: -0.1 },
            { primary: '#0076B6', depth: 3.1 },
            { primary: '#0076B6', depth: Number.POSITIVE_INFINITY },
        ];
        for (const seeds of invalidSeeds) {
            const candidate = { ...baseProfile, ThemeSeeds: seeds };
            expect(() => ValidateBrandProfileSchema(candidate)).toThrow();
            expect(() => ValidateExtensionBrandProfile(candidate)).toThrow();
        }
    });

    it('propagates metadata asset root in BuildFromMetadata across targets and fails repeated builds when source logo is removed', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-meta-logo-'));
        try {
            const metaDir = path.join(tmpDir, 'metadata');
            const outDir = path.join(tmpDir, 'out');
            const logoRelPath = 'assets/logos/meta-mark.svg';
            const logoFullPath = path.join(metaDir, logoRelPath);
            fs.mkdirSync(path.join(metaDir, 'app-agent-settings'), { recursive: true });
            fs.mkdirSync(path.join(metaDir, 'brand-kits'), { recursive: true });
            fs.mkdirSync(path.dirname(logoFullPath), { recursive: true });
            fs.writeFileSync(logoFullPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"/>', 'utf8');

            fs.writeFileSync(
                path.join(metaDir, 'brand-kits', 'acme-kit.json'),
                JSON.stringify({
                    primaryKey: { ID: '11111111-1111-1111-1111-111111111111' },
                    fields: {
                        Name: 'Acme Kit',
                        Description: 'Acme Brand Kit',
                        Style: { Palette: [{ Name: 'Primary', Value: '#0f766e' }] },
                    },
                }),
                'utf8'
            );
            fs.writeFileSync(
                path.join(metaDir, 'app-agent-settings', 'acme-app.json'),
                JSON.stringify({
                    primaryKey: { ID: '22222222-2222-2222-2222-222222222222' },
                    fields: {
                        Name: 'Acme App',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'acme-meta-brand',
                                ExtensionName: 'Acme Meta Extension',
                                ShortName: 'AcmeMeta',
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Acme Kit',
                                HeaderLogoUrl: logoRelPath,
                            },
                        },
                    },
                }),
                'utf8'
            );

            const builder = new ExtensionBrandBuilder();
            const multiBuilt = builder.BuildFromMetadata({
                MetadataDir: metaDir,
                ApplicationName: 'Acme App',
                OutputRootDir: outDir,
                TargetBrowsers: ['chrome', 'firefox'],
                CreateZipArchive: true,
            });
            expect(fs.existsSync(path.join(multiBuilt.BrowserResults.chrome!.UnpackedDir, logoRelPath))).toBe(true);
            expect(fs.existsSync(path.join(multiBuilt.BrowserResults.firefox!.UnpackedDir, logoRelPath))).toBe(true);

            // Repeated build after removing source logo from metadata asset root MUST fail instead of reusing stale output
            fs.rmSync(logoFullPath, { force: true });
            expect(() =>
                builder.BuildFromMetadata({
                    MetadataDir: metaDir,
                    ApplicationName: 'Acme App',
                    OutputRootDir: outDir,
                    TargetBrowsers: ['chrome'],
                    CreateZipArchive: false,
                })
            ).toThrow(/not found/i);

            // Generated icon path (e.g. icons/icon-32.png) remains valid without source file
            fs.writeFileSync(
                path.join(metaDir, 'app-agent-settings', 'acme-app.json'),
                JSON.stringify({
                    primaryKey: { ID: '22222222-2222-2222-2222-222222222222' },
                    fields: {
                        Name: 'Acme App',
                        AgentSettings: {
                            BrowserExtension: {
                                BrandSlug: 'acme-meta-brand',
                                ExtensionName: 'Acme Meta Extension',
                                ShortName: 'AcmeMeta',
                                BrandKitID: '@lookup:MJ: Brand Kits.Name=Acme Kit',
                                HeaderLogoUrl: 'icons/icon-32.png',
                            },
                        },
                    },
                }),
                'utf8'
            );
            const generatedLogoBuild = builder.BuildFromMetadata({
                MetadataDir: metaDir,
                ApplicationName: 'Acme App',
                OutputRootDir: outDir,
                TargetBrowsers: ['chrome'],
                CreateZipArchive: false,
            });
            expect(fs.existsSync(path.join(generatedLogoBuild.PrimaryResult.UnpackedDir, 'icons/icon-32.png'))).toBe(true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('keeps the newest generated worker handoff authoritative and skips already-obsolete queued writes', async () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        const source = builder['generateServiceWorkerBundle'](profile).replace("import './brand-config.js';", '');
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        type Listener = (
            m: { Type: string; Payload?: { ConversationID: string } },
            sender: object,
            reply: (r: object) => void
        ) => void;
        type StorageChangeListener = (
            changes: Record<string, { newValue?: object; oldValue?: object }>,
            areaName: string
        ) => void;
        let receive!: Listener;
        const storageListeners: StorageChangeListener[] = [];
        const updates: string[] = [];
        const persistedIds: string[] = [];
        const storageEvents: Array<{ ConversationID?: string; AuthoritativeEventChannel?: string; HandoffGeneration?: number }> = [];
        const runtime = {
            id: TEST_EXT_ID,
            getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
            onMessage: {
                addListener: (fn: Listener) => {
                    receive = fn;
                },
            },
            sendMessage: async (m: { Type: string; Payload: { ConversationID: string } }) => {
                if (m.Type === 'MJ_EXT_HANDOFF_COMMITTED') {
                    updates.push(m.Payload.ConversationID);
                }
            },
        };
        const local = {
            set: async (v: {
                mj_ext_handoff_staging?: { ConversationID: string };
                mj_ext_handoff_session?: {
                    ConversationID: string;
                    AuthoritativeEventChannel?: string;
                    HandoffGeneration?: number;
                };
            }) => {
                if (v.mj_ext_handoff_staging?.ConversationID === 'A') {
                    await gate;
                    return;
                }
                if (!v.mj_ext_handoff_session) {
                    return;
                }
                persistedIds.push(v.mj_ext_handoff_session.ConversationID);
                storageEvents.push(v.mj_ext_handoff_session);
                for (const cb of storageListeners) {
                    cb({ mj_ext_handoff_session: { newValue: v.mj_ext_handoff_session } }, 'local');
                }
            },
            remove: async (keys: string | string[]) => {
                const list = Array.isArray(keys) ? keys : [keys];
                if (list.includes('mj_ext_handoff_session')) {
                    for (const cb of storageListeners) {
                        cb({ mj_ext_handoff_session: { newValue: undefined } }, 'local');
                    }
                }
            },
        };
        vm.runInNewContext(source, {
            URL,
            chrome: {
                runtime,
                storage: {
                    local,
                    onChanged: {
                        addListener: (cb: StorageChangeListener) => storageListeners.push(cb),
                    },
                },
            },
        });
        const send = (id: string) =>
            new Promise<object>((resolve) =>
                receive({ Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } }, TEST_PORTAL_SENDER, resolve)
            );
        const first = send('A');
        const second = send('B');
        const third = send('C');
        await new Promise<void>((resolve) => setImmediate(resolve));
        release();
        const [resA, resB, resC] = await Promise.all([first, second, third]);
        expect(resA).toMatchObject({ Accepted: false, Superseded: true });
        expect(resB).toMatchObject({ Accepted: false, Superseded: true });
        expect(resC).toMatchObject({ Accepted: true });
        // Two-phase staging prevents superseded 'A' and obsolete 'B' from ever touching mj_ext_handoff_session
        expect(persistedIds).toEqual(['C']);
        expect(updates).toEqual(['C']);
        expect(storageEvents.map((e) => e.AuthoritativeEventChannel)).toEqual([
            'MJ_EXT_HANDOFF_COMMITTED',
        ]);
        expect(storageEvents.map((e) => e.HandoffGeneration)).toEqual([3]);
    });

    it('invalidates cached worker handoff state and supersedes queued handoffs on sign-out', async () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        const source = builder['generateServiceWorkerBundle'](profile).replace("import './brand-config.js';", '');
        type Listener = (
            m: { Type: string; Payload?: { ConversationID: string } },
            sender: object,
            reply: (r: object) => void
        ) => void;
        type StorageChangeListener = (
            changes: Record<string, { newValue?: object; oldValue?: object }>,
            areaName: string
        ) => void;
        let receive!: Listener;
        const storageListeners: StorageChangeListener[] = [];
        let releaseGate!: () => void;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        let stored: Record<string, unknown> = {};
        const sendMessage = vi.fn(async () => {});
        const local = {
            set: async (v: Record<string, unknown>) => {
                const staged = v['mj_ext_handoff_staging'] as { ConversationID?: string } | undefined;
                if (staged?.ConversationID === 'inflight') {
                    await gate;
                }
                stored = { ...stored, ...v };
            },
            remove: async (keys: string | string[]) => {
                const list = Array.isArray(keys) ? keys : [keys];
                for (const k of list) {
                    delete stored[k];
                }
                if (list.includes('mj_ext_handoff_session')) {
                    for (const cb of storageListeners) {
                        cb({ mj_ext_handoff_session: { newValue: undefined } }, 'local');
                    }
                }
            },
        };
        vm.runInNewContext(source, {
            URL,
            chrome: {
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener: (fn: Listener) => { receive = fn; } },
                    sendMessage,
                },
                storage: {
                    local,
                    onChanged: { addListener: (cb: StorageChangeListener) => storageListeners.push(cb) },
                },
            },
        });
        const send = (id: string) =>
            new Promise<object>((resolve) =>
                receive({ Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } }, TEST_PORTAL_SENDER, resolve)
            );
        const inflight = send('inflight');
        const queued = send('queued');
        await new Promise<void>((resolve) => setImmediate(resolve));
        receive({ Type: 'MJ_EXT_SIGN_OUT' }, TEST_INTERNAL_SENDER, vi.fn());
        releaseGate();
        const [inflightRes, queuedRes] = await Promise.all([inflight, queued]);
        expect(inflightRes).toMatchObject({ Accepted: false, Superseded: true });
        expect(queuedRes).toMatchObject({ Accepted: false, Superseded: true });
        expect(sendMessage).not.toHaveBeenCalled();
        expect(stored['mj_ext_handoff_session']).toBeUndefined();
        expect(stored['mj_ext_handoff_staging']).toBeUndefined();
    });

    it('serializes external handoffs and MJ_EXT_HOST_SYNC updates and preserves newest successful handoff on later write failure', async () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        const source = builder['generateServiceWorkerBundle'](profile).replace("import './brand-config.js';", '');
        let releaseExt!: () => void;
        const extGate = new Promise<void>((resolve) => {
            releaseExt = resolve;
        });
        type Listener = (
            m: { Type: string; Payload: { ConversationID: string; Topology?: string } },
            sender: object,
            reply: (r: Record<string, unknown>) => void
        ) => void;
        let receiveInternal!: Listener;
        let receiveExternal!: Listener;
        const notifications: string[] = [];
        let committedStorage: Record<string, unknown> | null = null;
        let failNextWrite = false;
        const runtime = {
            id: TEST_EXT_ID,
            getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
            onMessage: { addListener: (fn: Listener) => { receiveInternal = fn; } },
            onMessageExternal: { addListener: (fn: Listener) => { receiveExternal = fn; } },
            sendMessage: async (m: { Type: string; Payload: { ConversationID: string } }) => {
                if (m.Type === 'MJ_EXT_HANDOFF_COMMITTED') {
                    notifications.push(m.Payload.ConversationID);
                }
            },
        };
        const local = {
            set: async (v: {
                mj_ext_handoff_staging?: { ConversationID: string };
                mj_ext_handoff_session?: { ConversationID: string };
            }) => {
                const sess = v.mj_ext_handoff_session;
                if (sess?.ConversationID === 'ext-1') {
                    await extGate;
                }
                if (failNextWrite) {
                    throw new Error('QuotaExceededError');
                }
                if (sess) {
                    committedStorage = sess;
                }
            },
        };
        vm.runInNewContext(source, { URL, chrome: { runtime, storage: { local } } });

        const sendExt = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                receiveExternal(
                    {
                        Type: 'MJ_EXT_SESSION_HANDOFF',
                        Payload: { ConversationID: id, Topology: 'topology-a-shared-daemon' },
                    },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );
        const sendSync = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                receiveInternal({ Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } }, TEST_PORTAL_SENDER, resolve)
            );

        // External handoff 'ext-1' stalls on storage; internal sync 'sync-2' supersedes it
        const extPending = sendExt('ext-1');
        const syncPending = sendSync('sync-2');
        await new Promise<void>((resolve) => setImmediate(resolve));
        releaseExt();
        const [extAck, syncAck] = await Promise.all([extPending, syncPending]);
        expect(extAck['Accepted']).toBe(false);
        expect(syncAck['Accepted']).toBe(true);
        expect(notifications).toEqual(['sync-2']);
        expect((committedStorage as { ConversationID?: string } | null)?.ConversationID).toBe('sync-2');

        // Subsequent failing handoff 'ext-fail' must NOT overwrite storage or leave stale state
        failNextWrite = true;
        const failAck = await sendExt('ext-fail');
        expect(failAck['Accepted']).toBe(false);
        expect((committedStorage as { ConversationID?: string } | null)?.ConversationID).toBe('sync-2');
        expect(notifications.at(-1)).toBe('sync-2');
    });

    it('rejects whitespace-only OAuth ClientIds and normalizes identifiers consistently across Core and Builder schemas', () => {
        const builder = new ExtensionBrandBuilder();
        const baseProfile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });

        const whitespaceClientCandidate = {
            ...baseProfile,
            OAuthProviders: [
                {
                    Type: 'msal' as const,
                    DisplayName: 'Blank Client',
                    ClientId: '   ',
                },
            ],
        };
        expect(() => ValidateBrandProfileSchema(whitespaceClientCandidate)).toThrow();
        expect(() => ValidateExtensionBrandProfile(whitespaceClientCandidate)).toThrow();

        const paddedCandidate = {
            ...baseProfile,
            OAuthProviders: [
                {
                    Type: 'okta' as const,
                    DisplayName: '  Acme Okta  ',
                    ClientId: '  okta-client-1  ',
                    Domain: '  acme.okta.com  ',
                    Scopes: ['  openid  ', 'profile'],
                },
            ],
        };
        const coreValidated = ValidateBrandProfileSchema(paddedCandidate);
        const builderValidated = ValidateExtensionBrandProfile(paddedCandidate);
        expect(coreValidated.OAuthProviders).toEqual(builderValidated.OAuthProviders);
        expect(builderValidated.OAuthProviders?.[0]).toMatchObject({
            Type: 'okta',
            DisplayName: 'Acme Okta',
            ClientId: 'okta-client-1',
            Domain: 'acme.okta.com',
            Scopes: ['openid', 'profile'],
        });
    });

    it('does not replay a removed handoff after a rejected write', async () => {
        const builder = new ExtensionBrandBuilder();
        const profile = builder.LoadBrandProfileFromMetadata({
            MetadataDir: REPO_METADATA_DIR,
            ApplicationName: 'Data Explorer',
        });
        const source = builder['generateServiceWorkerBundle'](profile).replace(
            "import './brand-config.js';",
            ''
        );
        type Listener = (m: object, sender: object, reply: (r: object) => void) => void;
        let receive!: Listener;
        const sendMessage = vi.fn(async () => {});
        let stored: Record<string, unknown> = {};
        let fail = false;
        const local = {
            get: async () => stored,
            set: async (v: Record<string, unknown>) => {
                if (fail) throw new Error('quota');
                stored = { ...stored, ...v };
            },
            remove: async (keys?: string | string[]) => {
                if (!keys) {
                    stored = {};
                    return;
                }
                const list = Array.isArray(keys) ? keys : [keys];
                for (const k of list) {
                    delete stored[k];
                }
            },
        };
        const runtime = {
            id: TEST_EXT_ID,
            getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
            onMessage: {
                addListener: (fn: Listener) => {
                    receive = fn;
                },
            },
            sendMessage,
        };
        vm.runInNewContext(source, { URL, chrome: { runtime, storage: { local } } });
        const send = (id: string) =>
            new Promise<object>((resolve) =>
                receive(
                    {
                        Type: 'MJ_EXT_HOST_SYNC',
                        Payload: { ConversationID: id, RunPrivacyMode: 'Standard' },
                    },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );
        await send('old');
        await local.remove();
        sendMessage.mockClear();
        fail = true;
        expect(await send('new')).toMatchObject({ Accepted: false });
        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('keeps worker generations increasing across restarts', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');
        const db: Record<string, unknown> = {};
        const local = {
            get: async () => db,
            set: async (v: object) => {
                Object.assign(db, v);
            },
        };
        const gens: number[] = [];
        let survivingPanelLastGen = 0;
        const survivingPanelAppliedIds: string[] = [];
        for (const id of ['A', 'B']) {
            const addListener = vi.fn();
            const sendMessage = async (m: {
                Type?: string;
                Payload: { ConversationID: string; HandoffGeneration: number };
            }) => {
                gens.push(m.Payload.HandoffGeneration);
                if (
                    m.Type === 'MJ_EXT_HANDOFF_COMMITTED' &&
                    m.Payload.HandoffGeneration > survivingPanelLastGen
                ) {
                    survivingPanelLastGen = m.Payload.HandoffGeneration;
                    survivingPanelAppliedIds.push(m.Payload.ConversationID);
                }
            };
            vm.runInNewContext(src, {
                URL,
                chrome: {
                    storage: { local },
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        onMessage: { addListener },
                        sendMessage,
                    },
                },
            });
            const ack = await new Promise((resolve) =>
                addListener.mock.calls[0][0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );
            expect(ack).toMatchObject({ Accepted: true });
        }
        expect(gens[1]).toBeGreaterThan(gens[0]);
        expect(survivingPanelAppliedIds).toEqual(['A', 'B']);
    });

    it('does not bootstrap a rejected handoff after the winner fails', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');
        const addListener = vi.fn();
        const db: Record<string, unknown> = {};
        const local = {
            get: async () => db,
            set: async (v: {
                mj_ext_handoff_staging?: { ConversationID: string };
                mj_ext_handoff_session?: { ConversationID: string };
            }) => {
                const rec = v.mj_ext_handoff_session ?? v.mj_ext_handoff_staging;
                if (rec?.ConversationID === 'B') throw Error('write failed');
                Object.assign(db, v);
            },
        };
        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: { local },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener },
                    sendMessage: async () => {},
                },
            },
        });
        const send = (id: string) =>
            new Promise((resolve) =>
                addListener.mock.calls[0][0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );
        await send('original');
        expect(await Promise.all([send('A'), send('B')])).toMatchObject([
            { Accepted: false },
            { Accepted: false },
        ]);
        expect(db).toMatchObject({ mj_ext_handoff_session: { ConversationID: 'original' } });
    });

    it('rolls back gated superseded writes, preserves explicit removal, and avoids overwriting newer successful handoffs', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');
        const addListener = vi.fn();
        let db: Record<string, unknown> = {};
        let releaseGate!: () => void;
        let gate: Promise<void> | null = null;
        let failIds = new Set<string>();
        const local = {
            get: async () => db,
            set: async (v: {
                mj_ext_handoff_staging?: { ConversationID: string };
                mj_ext_handoff_session?: { ConversationID: string };
            }) => {
                const rec = v.mj_ext_handoff_session ?? v.mj_ext_handoff_staging;
                const id = rec?.ConversationID ?? '';
                if (v.mj_ext_handoff_session && id === 'A-gated' && gate) {
                    await gate;
                }
                if (failIds.has(id)) {
                    throw new Error(`write failed for ${id}`);
                }
                db = { ...db, ...v };
            },
            remove: async (keys: string | string[]) => {
                const list = Array.isArray(keys) ? keys : [keys];
                for (const key of list) {
                    delete db[key];
                }
            },
        };
        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: { local },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener },
                    sendMessage: async () => {},
                },
            },
        });
        const send = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                addListener.mock.calls[0][0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );

        // 1. Gated superseded write 'A-gated' writes to storage before 'B-fail' arrives and fails -> rolls back to 'original'
        await send('original');
        gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        failIds = new Set(['B-fail']);
        const pA = send('A-gated');
        await new Promise<void>((resolve) => setImmediate(resolve));
        const pB = send('B-fail');
        releaseGate();
        const [ackA, ackB] = await Promise.all([pA, pB]);
        expect(ackA['Accepted']).toBe(false);
        expect(ackB['Accepted']).toBe(false);
        expect(db).toMatchObject({ mj_ext_handoff_session: { ConversationID: 'original' } });

        // 2. Explicit removal followed by gated write + failure -> removes mj_ext_handoff_session instead of restoring 'original'
        await local.remove('mj_ext_handoff_session');
        gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const pA2 = send('A-gated');
        await new Promise<void>((resolve) => setImmediate(resolve));
        const pB2 = send('B-fail');
        releaseGate();
        await Promise.all([pA2, pB2]);
        expect(db['mj_ext_handoff_session']).toBeUndefined();

        // 3. Failure followed by newer queued success 'C-win' -> rollback does not overwrite 'C-win'
        await send('original-2');
        gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        const pA3 = send('A-gated');
        await new Promise<void>((resolve) => setImmediate(resolve));
        const pB3 = send('B-fail');
        const pC3 = send('C-win');
        releaseGate();
        const [, , ackC3] = await Promise.all([pA3, pB3, pC3]);
        expect(ackC3['Accepted']).toBe(true);
        expect(db).toMatchObject({ mj_ext_handoff_session: { ConversationID: 'C-win' } });
    });

    it('serializes async worker restart initialization with concurrent incoming handoffs', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');
        let releaseInit!: () => void;
        const initGate = new Promise<void>((resolve) => {
            releaseInit = resolve;
        });
        const db: Record<string, unknown> = {
            mj_ext_handoff_generation: 5,
            mj_ext_handoff_session: { ConversationID: 'pre-restart', HandoffGeneration: 5 },
        };
        const local = {
            get: async () => {
                await initGate;
                return db;
            },
            set: async (v: object) => {
                Object.assign(db, v);
            },
        };
        const addListener = vi.fn();
        const emitted: Array<{ ConversationID: string; HandoffGeneration: number }> = [];
        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: { local },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener },
                    sendMessage: async (m: { Payload: { ConversationID: string; HandoffGeneration: number } }) => {
                        emitted.push(m.Payload);
                    },
                },
            },
        });
        const send = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                addListener.mock.calls[0][0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );
        const first = send('post-1');
        const second = send('post-2');
        releaseInit();
        const [res1, res2] = await Promise.all([first, second]);
        expect(res1).toMatchObject({ Accepted: false, Superseded: true });
        expect(res2).toMatchObject({ Accepted: true });
        expect(emitted).toHaveLength(1);
        expect(emitted[0].ConversationID).toBe('post-2');
        expect(emitted[0].HandoffGeneration).toBeGreaterThan(5);
    });

    it.each(['PortalDisplayName', 'PlatformDisplayName', 'HeaderLogoUrl'] as const)(
        'enforces identical nonblank validation and trim normalization for %s across Core and Builder schemas',
        (field) => {
            const builder = new ExtensionBrandBuilder();
            const baseProfile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });

            // Whitespace-only values must be rejected by both Core and Builder
            for (const blankVal of ['', ' ', '   \t\n  ']) {
                const payload = { ...baseProfile, [field]: blankVal };
                expect(() => ValidateBrandProfileSchema(payload)).toThrow();
                expect(() => ValidateExtensionBrandProfile(payload)).toThrow();
            }

            // Surrounding whitespace must be trimmed identically by both Core and Builder
            const rawVal = field === 'HeaderLogoUrl' ? '  https://cdn.example.com/mark.svg  ' : '  Acme Custom  ';
            const expectedVal = rawVal.trim();
            const coreParsed = ValidateBrandProfileSchema({ ...baseProfile, [field]: rawVal });
            const builderParsed = ValidateExtensionBrandProfile({ ...baseProfile, [field]: rawVal });
            expect(coreParsed[field]).toBe(expectedVal);
            expect(builderParsed[field]).toBe(expectedVal);
        }
    );

    it('does not restart the handoff count after a failed read', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');
        const addListener = vi.fn();
        const local = {
            get: async () => {
                throw Error('storage unavailable');
            },
            set: vi.fn(async () => {}),
        };
        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: { local },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener },
                },
            },
        });
        const ack = await new Promise((resolve) =>
            addListener.mock.calls[0][0](
                { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: 'new' } },
                TEST_PORTAL_SENDER,
                resolve
            )
        );
        expect(ack).toMatchObject({ Accepted: false });
        expect(local.set).not.toHaveBeenCalled();
    });

    it('rejects callback runtime.lastError reads without rewinding generation and recovers above persisted generation on retry', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');

        // 1. Callback-style chrome.storage.local.get with runtime.lastError keeps init unresolved
        const cbAddListener = vi.fn();
        const cbSet = vi.fn(async () => {});
        const cbRuntime: {
            id: string;
            getURL: (p: string) => string;
            lastError?: { message: string };
            onMessage: { addListener: typeof cbAddListener };
        } = {
            id: TEST_EXT_ID,
            getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
            onMessage: { addListener: cbAddListener },
        };
        const cbLocal = {
            get: (_keys: string[], cb: (items: object) => void) => {
                cbRuntime.lastError = { message: 'callback storage failure' };
                cb({});
                delete cbRuntime.lastError;
            },
            set: cbSet,
        };
        vm.runInNewContext(src, {
            URL,
            chrome: { storage: { local: cbLocal }, runtime: cbRuntime },
        });
        const cbAck = await new Promise((resolve) =>
            cbAddListener.mock.calls[0][0](
                { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: 'cb-fail' } },
                TEST_PORTAL_SENDER,
                resolve
            )
        );
        expect(cbAck).toMatchObject({ Accepted: false });
        expect(cbSet).not.toHaveBeenCalled();

        // 2. Transient storage failure at boot + first handoff, then recovery -> generation exceeds persisted value
        const addListener = vi.fn();
        let storageHealthy = false;
        const db: Record<string, unknown> = {
            mj_ext_handoff_generation: 12,
            mj_ext_handoff_session: { ConversationID: 'persisted-12', HandoffGeneration: 12 },
        };
        const emitted: Array<{ ConversationID: string; HandoffGeneration: number }> = [];
        const local = {
            get: async () => {
                if (!storageHealthy) {
                    throw new Error('transient storage outage');
                }
                return db;
            },
            set: vi.fn(async (v: object) => {
                Object.assign(db, v);
            }),
        };
        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: { local },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: { addListener },
                    sendMessage: async (m: {
                        Type?: string;
                        Payload: { ConversationID: string; HandoffGeneration: number };
                    }) => {
                        if (m.Type === 'MJ_EXT_HANDOFF_COMMITTED') {
                            emitted.push(m.Payload);
                        }
                    },
                },
            },
        });
        const send = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                addListener.mock.calls[0][0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );

        const failAck = await send('during-outage');
        expect(failAck).toMatchObject({ Accepted: false });
        expect(local.set).not.toHaveBeenCalled();

        // Storage recovers; next handoff recovers base 12 and writes a strictly greater generation
        // (1 staging write + 1 authoritative commit write)
        storageHealthy = true;
        const recoveredAck = await send('after-recovery');
        expect(recoveredAck).toMatchObject({ Accepted: true });
        expect(local.set).toHaveBeenCalledTimes(2);
        expect(Number(db['mj_ext_handoff_generation'])).toBeGreaterThan(12);
        expect(emitted).toHaveLength(1);
        expect(emitted[0].ConversationID).toBe('after-recovery');
        expect(emitted[0].HandoffGeneration).toBeGreaterThan(12);
    });

    it('emits rollback-distinct cleanup on delayed superseded write + rejected replacement without invalidating worker or panel auth state', async () => {
        const b = new ExtensionBrandBuilder();
        const src = b['generateServiceWorkerBundle'](
            b.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            })
        ).replace("import './brand-config.js';", '');

        const storageListeners: Array<
            (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
        > = [];
        const runtimeListeners: Array<
            (msg: { Type?: string; Payload?: object }, sender: object, reply: (r: object) => void) => void
        > = [];
        const db: Record<string, unknown> = {
            mj_ext_auth_session: { IdToken: 'valid-token', UserName: 'Existing User' },
        };
        const sentMessages: Array<{ Type?: string; Payload?: Record<string, unknown> }> = [];
        let panelSignedIn = true;
        let lastCommittedPanelGen = 0;
        const rolledBackGens = new Set<number>();

        let releaseDelayedWrite!: () => void;
        const delayedWriteGate = new Promise<void>((resolve) => {
            releaseDelayedWrite = resolve;
        });

        const emitAsyncStorage = (
            changes: Record<string, { oldValue?: unknown; newValue?: unknown }>
        ) => {
            queueMicrotask(() => {
                for (const fn of storageListeners) {
                    fn(changes, 'local');
                }
            });
        };

        // Simulated peer panel storage.onChanged listener following the same rollback distinction
        storageListeners.push((changes, areaName) => {
            if (areaName !== 'local') return;
            const authCh = changes['mj_ext_auth_session'];
            const handoffCh = changes['mj_ext_handoff_session'];
            const authRemoved =
                Boolean(authCh) && (authCh.newValue === undefined || authCh.newValue === null) && authCh.oldValue !== undefined;
            const handoffRemoved =
                Boolean(handoffCh) && (handoffCh.newValue === undefined || handoffCh.newValue === null) && handoffCh.oldValue !== undefined;
            const oldHandoff = handoffCh?.oldValue as
                | { HandoffGeneration?: number; AuthoritativeEventChannel?: string }
                | undefined;
            const oldGen = typeof oldHandoff?.HandoffGeneration === 'number' ? oldHandoff.HandoffGeneration : null;
            const isRollback =
                !authRemoved &&
                handoffRemoved &&
                ((oldGen !== null && rolledBackGens.has(oldGen)) ||
                    (oldHandoff?.AuthoritativeEventChannel === 'MJ_EXT_HANDOFF_COMMITTED' &&
                        oldGen !== null &&
                        oldGen > lastCommittedPanelGen));
            if (!isRollback && (authRemoved || handoffRemoved)) {
                panelSignedIn = false;
            }
        });

        const local = {
            get: async () => ({ ...db }),
            set: async (entries: Record<string, unknown>) => {
                const sess = entries['mj_ext_handoff_session'] as { ConversationID?: string } | undefined;
                const staged = entries['mj_ext_handoff_staging'] as { ConversationID?: string } | undefined;
                if (sess?.ConversationID === 'delayed-superseded-A') {
                    await delayedWriteGate;
                }
                if ((sess ?? staged)?.ConversationID === 'rejected-replacement-B') {
                    throw new Error('rejected replacement');
                }
                const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
                for (const [k, v] of Object.entries(entries)) {
                    changes[k] = { oldValue: db[k], newValue: v };
                    db[k] = v;
                }
                emitAsyncStorage(changes);
            },
            remove: async (keys: string | string[]) => {
                const list = Array.isArray(keys) ? keys : [keys];
                const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
                for (const k of list) {
                    if (Object.prototype.hasOwnProperty.call(db, k)) {
                        changes[k] = { oldValue: db[k], newValue: undefined };
                        delete db[k];
                    }
                }
                if (Object.keys(changes).length > 0) {
                    emitAsyncStorage(changes);
                }
            },
        };

        vm.runInNewContext(src, {
            URL,
            chrome: {
                storage: {
                    local,
                    onChanged: {
                        addListener: (fn: (typeof storageListeners)[number]) => storageListeners.push(fn),
                    },
                },
                runtime: {
                    id: TEST_EXT_ID,
                    getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                    onMessage: {
                        addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn),
                    },
                    sendMessage: async (msg: { Type?: string; Payload?: Record<string, unknown> }) => {
                        sentMessages.push(msg);
                        if (msg.Type === 'MJ_EXT_HANDOFF_ROLLED_BACK') {
                            const g = msg.Payload?.['HandoffGeneration'];
                            if (typeof g === 'number') rolledBackGens.add(g);
                        } else if (msg.Type === 'MJ_EXT_HANDOFF_COMMITTED') {
                            const g = msg.Payload?.['HandoffGeneration'];
                            if (typeof g === 'number' && g > lastCommittedPanelGen) {
                                lastCommittedPanelGen = g;
                            }
                        }
                    },
                },
            },
        });

        const send = (id: string) =>
            new Promise<Record<string, unknown>>((resolve) =>
                runtimeListeners[0](
                    { Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: id } },
                    TEST_PORTAL_SENDER,
                    resolve
                )
            );

        const pA = send('delayed-superseded-A');
        await new Promise<void>((resolve) => setImmediate(resolve));
        const pB = send('rejected-replacement-B');
        releaseDelayedWrite();
        const [ackA, ackB] = await Promise.all([pA, pB]);
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(ackA).toMatchObject({ Accepted: false, Superseded: true });
        expect(ackB).toMatchObject({ Accepted: false });
        expect(db['mj_ext_handoff_session']).toBeUndefined();
        expect(panelSignedIn).toBe(true);
        expect(sentMessages.some((m) => m.Type === 'MJ_EXT_HANDOFF_ROLLED_BACK')).toBe(true);

        // Subsequent handoff still succeeds cleanly and advances generation; genuine removal clears panel
        const ackC = await send('valid-C');
        expect(ackC).toMatchObject({ Accepted: true });
        await new Promise<void>((resolve) => setImmediate(resolve));
        await local.remove(['mj_ext_auth_session', 'mj_ext_handoff_session']);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(panelSignedIn).toBe(false);
    });

    describe('Slice 2 Adversarial Review Pass A Regressions (P0-1, P0-3, P0-4, P0-7, P0-8, P1-2, P1-7)', () => {
        it('P0-1: content-script does not attach DOM bridge on arbitrary origins and blocks non-portal commands on portal origins', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const csSource = builder['generateContentScriptBundle'](profile);

            // 1. Arbitrary origin https://evil.example/phish MUST attach ZERO DOM bridge listeners
            const evilListeners: Record<string, Array<(ev: unknown) => void>> = {};
            const evilSendMessage = vi.fn(async () => ({ Accepted: true }));
            const evilDocEl = { setAttribute: vi.fn(), getAttribute: () => null };
            vm.runInNewContext(csSource, {
                URL,
                window: {
                    top: null,
                    location: { href: 'https://evil.example/phish', hostname: 'evil.example', origin: 'https://evil.example' },
                    innerWidth: 1280,
                    innerHeight: 800,
                },
                document: {
                    documentElement: evilDocEl,
                    title: 'Evil Site',
                    body: { innerText: 'Evil' },
                    querySelectorAll: () => [],
                    querySelector: () => null,
                    addEventListener: (name: string, fn: (ev: unknown) => void) => {
                        (evilListeners[name] ??= []).push(fn);
                    },
                    dispatchEvent: vi.fn(),
                },
                CustomEvent: class {
                    public readonly type: string;
                    public readonly detail: unknown;
                    public constructor(type: string, init?: { detail?: unknown }) {
                        this.type = type;
                        this.detail = init?.detail;
                    }
                },
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        sendMessage: evilSendMessage,
                        onMessage: { addListener: vi.fn() },
                    },
                },
            });
            expect(evilListeners['mj-ext-command']).toBeUndefined();
            expect(evilListeners['mj-ext-host-sync']).toBeUndefined();
            expect(evilSendMessage).not.toHaveBeenCalled();

            // 2. Authorized portal origin attaches bridge ONLY for the 4 portal handoff commands
            const portalListeners: Record<string, Array<(ev: unknown) => void>> = {};
            const portalResponses: Array<{ RequestId: string; Result: Record<string, unknown> }> = [];
            const portalSendMessage = vi.fn(async () => ({ Accepted: true }));
            const portalWindow: Record<string, unknown> = {
                location: {
                    href: 'https://app.memberjunction.com/workspace',
                    hostname: 'app.memberjunction.com',
                    origin: 'https://app.memberjunction.com',
                },
                innerWidth: 1280,
                innerHeight: 800,
            };
            portalWindow['top'] = portalWindow;
            vm.runInNewContext(csSource, {
                URL,
                window: portalWindow,
                document: {
                    documentElement: { setAttribute: vi.fn(), getAttribute: () => null },
                    title: 'Workspace',
                    body: { innerText: 'Workspace' },
                    querySelectorAll: () => [],
                    querySelector: () => null,
                    addEventListener: (name: string, fn: (ev: unknown) => void) => {
                        (portalListeners[name] ??= []).push(fn);
                    },
                    dispatchEvent: (ev: { detail?: { RequestId: string; Result: Record<string, unknown> } }) => {
                        if (ev.detail) portalResponses.push(ev.detail);
                    },
                },
                CustomEvent: class {
                    public readonly type: string;
                    public readonly detail: unknown;
                    public constructor(type: string, init?: { detail?: unknown }) {
                        this.type = type;
                        this.detail = init?.detail;
                    }
                },
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        sendMessage: portalSendMessage,
                        onMessage: { addListener: vi.fn() },
                    },
                },
            });

            expect(portalListeners['mj-ext-command']).toHaveLength(1);
            expect(portalListeners['mj-ext-host-sync']).toHaveLength(1);

            for (const forbiddenType of [
                'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                'MJ_EXT_GET_ACTIVE_TAB',
                'MJ_CS_GET_MJ_HOST_SESSION',
                'MJ_CS_EXTRACT_SECRET_VALUE',
                'MJ_EXT_CDP_ATTACH',
            ]) {
                portalListeners['mj-ext-command'][0]({
                    detail: { RequestId: `req-${forbiddenType}`, Type: forbiddenType, Payload: {} },
                });
            }
            expect(portalResponses).toHaveLength(5);
            for (const resp of portalResponses) {
                expect(resp.Result).toMatchObject({ Success: false, Error: 'unauthorized_command' });
            }
            expect(portalSendMessage).not.toHaveBeenCalled();
        });

        it('P0-1: service-worker rejects sender.tab on privileged internal commands and rejects evil origins on portal & external channels', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const swSource = builder['generateServiceWorkerBundle'](profile).replace("import './brand-config.js';", '');

            type MsgListener = (msg: object, sender: object, sendResponse: (r: Record<string, unknown>) => void) => void;
            let onMessage!: MsgListener;
            let onMessageExternal!: MsgListener;
            const tabsSendMessage = vi.fn(async () => ({ Success: true }));
            const debuggerAttach = vi.fn(async () => {});

            vm.runInNewContext(swSource, {
                URL,
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        onMessage: { addListener: (fn: MsgListener) => { onMessage = fn; } },
                        onMessageExternal: { addListener: (fn: MsgListener) => { onMessageExternal = fn; } },
                        sendMessage: vi.fn(async () => {}),
                    },
                    tabs: {
                        query: vi.fn(async () => [{ id: 5, url: 'https://example.com' }]),
                        sendMessage: tabsSendMessage,
                    },
                    debugger: {
                        attach: debuggerAttach,
                    },
                    storage: {
                        local: {
                            get: async () => ({}),
                            set: async () => {},
                            remove: async () => {},
                        },
                    },
                },
            });

            const invokeInternal = (msg: object, sender: object) =>
                new Promise<Record<string, unknown>>((resolve) => onMessage(msg, sender, resolve));
            const invokeExternal = (msg: object, sender: object) =>
                new Promise<Record<string, unknown>>((resolve) => onMessageExternal(msg, sender, resolve));

            // Even an authorized portal tab (sender.tab present) MUST be rejected for privileged internal commands
            for (const privMsg of [
                { Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB', CommandType: 'MJ_CS_GET_MJ_HOST_SESSION' },
                { Type: 'MJ_EXT_GET_ACTIVE_TAB' },
                { Type: 'MJ_EXT_NAVIGATE_ACTIVE_TAB', Url: 'https://example.com' },
                { Type: 'MJ_EXT_GET_HANDOFF_SESSION' },
                { Type: 'MJ_EXT_SIGN_OUT' },
                { Type: 'MJ_EXT_CDP_ATTACH', TabId: 5 },
                { Type: 'MJ_EXT_CDP_COMMAND', TabId: 5, Method: 'Page.captureScreenshot' },
            ]) {
                const res = await invokeInternal(privMsg, TEST_PORTAL_SENDER);
                expect(res).toMatchObject({ Success: false, Error: 'unauthorized_sender' });
            }
            expect(tabsSendMessage).not.toHaveBeenCalled();
            expect(debuggerAttach).not.toHaveBeenCalled();

            // Evil origin tab MUST be rejected on portal handoff commands over BOTH onMessage & onMessageExternal
            const evilTabSender = {
                id: TEST_EXT_ID,
                url: 'https://evil.example/attack',
                tab: { id: 99, url: 'https://evil.example/attack', windowId: 1 },
            };
            for (const portalType of [
                'MJ_EXT_HOST_SYNC',
                'MJ_EXT_SESSION_HANDOFF',
                'MJ_EXT_START_SHARED_DAEMON',
                'MJ_EXT_LAUNCH_PLAYBOOK',
            ]) {
                const intRes = await invokeInternal({ Type: portalType, Payload: { ConversationID: 'evil' } }, evilTabSender);
                expect(intRes).toMatchObject({ Success: false, Error: 'unauthorized_sender' });

                const extRes = await invokeExternal({ Type: portalType, Payload: { ConversationID: 'evil' } }, evilTabSender);
                expect(extRes).toMatchObject({ Success: false, Error: 'unauthorized_sender' });
            }

            // Internal extension page (sidepanel.html, !sender.tab) succeeds on privileged commands
            const okTabRes = await invokeInternal({ Type: 'MJ_EXT_GET_ACTIVE_TAB' }, TEST_INTERNAL_SENDER);
            expect(okTabRes['Success']).toBe(true);
        });

        it('P0-3: highlightElement builds coach-mark via DOM APIs + textContent with zero shadow.innerHTML XSS injection', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const csSource = builder['generateContentScriptBundle'](profile);

            type FakeNode = {
                tagName: string;
                className: string;
                textContent: string;
                id: string;
                style: { cssText: string };
                attrs: Record<string, string>;
                children: FakeNode[];
                setAttribute: (k: string, v: string) => void;
                getAttribute: (k: string) => string | null;
                appendChild: (child: FakeNode) => FakeNode;
                remove: () => void;
            };
            const createNode = (tagName: string): FakeNode => {
                const node: FakeNode = {
                    tagName: tagName.toUpperCase(),
                    className: '',
                    textContent: '',
                    id: '',
                    style: { cssText: '' },
                    attrs: {},
                    children: [],
                    setAttribute(k: string, v: string) {
                        this.attrs[k] = v;
                    },
                    getAttribute(k: string) {
                        return this.attrs[k] ?? null;
                    },
                    appendChild(child: FakeNode) {
                        this.children.push(child);
                        return child;
                    },
                    remove() {},
                };
                return node;
            };

            let shadowInnerHtmlSet = false;
            const shadowChildren: FakeNode[] = [];
            const mockTarget = {
                scrollIntoView: vi.fn(),
                getBoundingClientRect: () => ({ left: 40, top: 60, width: 120, height: 36 }),
            };
            let runtimeListener!: (msg: object, sender: object, reply: (r: Record<string, unknown>) => void) => void;

            const hostWindow: Record<string, unknown> = {
                location: { href: 'https://portal.example.com/', hostname: 'portal.example.com', origin: 'https://portal.example.com' },
                innerWidth: 1280,
                innerHeight: 800,
                scrollX: 0,
                scrollY: 0,
            };
            hostWindow['top'] = hostWindow;

            vm.runInNewContext(csSource, {
                URL,
                window: hostWindow,
                document: {
                    documentElement: {
                        setAttribute: vi.fn(),
                        getAttribute: () => null,
                        appendChild: vi.fn(),
                    },
                    title: 'Test',
                    body: { innerText: 'Test', appendChild: vi.fn() },
                    getElementById: () => null,
                    querySelectorAll: () => [],
                    querySelector: (sel: string) => (sel === '#target-btn' ? mockTarget : null),
                    createElement: (tag: string) => {
                        const el = createNode(tag);
                        return Object.assign(el, {
                            attachShadow: () => {
                                const shadow = {
                                    appendChild: (c: FakeNode) => {
                                        shadowChildren.push(c);
                                        return c;
                                    },
                                };
                                Object.defineProperty(shadow, 'innerHTML', {
                                    set: () => {
                                        shadowInnerHtmlSet = true;
                                    },
                                    get: () => '',
                                });
                                return shadow;
                            },
                        });
                    },
                    addEventListener: vi.fn(),
                    dispatchEvent: vi.fn(),
                },
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        onMessage: { addListener: (fn: typeof runtimeListener) => { runtimeListener = fn; } },
                    },
                },
            });

            const xssLabel = '<img src=x onerror="window.__xss=1"><style>body{display:none}</style>';
            const xssBadge = '<svg onload="alert(1)">Step 1</svg>';
            const res = await new Promise<Record<string, unknown>>((resolve) =>
                runtimeListener(
                    {
                        Type: 'MJ_CS_HIGHLIGHT_ELEMENT',
                        Payload: { Selector: '#target-btn', Label: xssLabel, StepBadge: xssBadge },
                    },
                    TEST_INTERNAL_SENDER,
                    resolve
                )
            );
            expect(res['Success']).toBe(true);
            expect(shadowInnerHtmlSet).toBe(false);

            // Walk all created shadow DOM nodes: zero IMG/SVG/SCRIPT, exactly one static STYLE, inert textContent
            const allNodes: FakeNode[] = [];
            const walk = (n: FakeNode) => {
                allNodes.push(n);
                for (const c of n.children) walk(c);
            };
            for (const root of shadowChildren) walk(root);

            expect(allNodes.some((n) => n.tagName === 'IMG' || n.tagName === 'SVG' || n.tagName === 'SCRIPT')).toBe(false);
            expect(allNodes.filter((n) => n.tagName === 'STYLE')).toHaveLength(1);
            expect(allNodes.some((n) => n.className === 'mj-callout-label' && n.textContent === xssLabel)).toBe(true);
            expect(allNodes.some((n) => n.className === 'mj-step-badge' && n.textContent === `${xssBadge}: `)).toBe(true);
        });

        it('P0-4: content-script blocks apex blocked domains & non-http(s) schemes and redacts secret <textarea> values', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const csSource = builder['generateContentScriptBundle'](profile);

            const runContentScriptAtUrl = async (href: string, hostname: string, textareas: Array<Record<string, unknown>> = []) => {
                let listener!: (msg: object, sender: object, reply: (r: Record<string, unknown>) => void) => void;
                const w: Record<string, unknown> = {
                    location: { href, hostname, origin: href },
                    innerWidth: 1280,
                    innerHeight: 800,
                    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto', overflowY: 'visible' }),
                };
                w['top'] = w;
                vm.runInNewContext(csSource, {
                    URL,
                    window: w,
                    document: {
                        documentElement: { setAttribute: vi.fn(), getAttribute: () => null },
                        title: 'Vault',
                        body: { innerText: 'Top secret vault text' },
                        querySelectorAll: (sel: string) => (sel.includes('textarea') ? textareas : []),
                        querySelector: () => textareas[0] ?? null,
                        addEventListener: vi.fn(),
                        dispatchEvent: vi.fn(),
                    },
                    chrome: {
                        runtime: {
                            id: TEST_EXT_ID,
                            onMessage: { addListener: (fn: typeof listener) => { listener = fn; } },
                        },
                    },
                });
                const state = await new Promise<Record<string, unknown>>((resolve) =>
                    listener({ Type: 'MJ_CS_GET_PAGE_STATE' }, TEST_INTERNAL_SENDER, resolve)
                );
                const secret = await new Promise<Record<string, unknown>>((resolve) =>
                    listener({ Type: 'MJ_CS_EXTRACT_SECRET_VALUE', Payload: { Selector: 'textarea' } }, TEST_INTERNAL_SENDER, resolve)
                );
                return { state, secret };
            };

            // Apex of *.1password.com and blob: wrapper MUST both be blocked
            const apexRes = await runContentScriptAtUrl('https://1password.com/vault', '1password.com');
            expect(apexRes.state).toMatchObject({ Success: false, ErrorCode: 'domain_blocked' });
            expect(apexRes.secret).toMatchObject({ Success: false, ErrorCode: 'domain_blocked', SecretValue: null });

            const blobRes = await runContentScriptAtUrl('blob:https://my.1password.com/uuid-1', 'my.1password.com');
            expect(blobRes.state).toMatchObject({ Success: false, ErrorCode: 'domain_blocked' });
            expect(blobRes.secret).toMatchObject({ Success: false, ErrorCode: 'domain_blocked', SecretValue: null });

            // On allowed page, <textarea name="client_secret"> value MUST be redacted
            const secretTextarea = {
                tagName: 'TEXTAREA',
                id: 'ta-secret',
                value: 'sk_live_very_secret_key_999',
                disabled: false,
                scrollHeight: 40,
                clientHeight: 40,
                parentElement: null,
                getAttribute: (attr: string) => {
                    if (attr === 'name') return 'client_secret';
                    if (attr === 'aria-label') return 'Client Secret';
                    return null;
                },
                hasAttribute: () => false,
                setAttribute: vi.fn(),
                matches: () => true,
                getBoundingClientRect: () => ({ left: 10, top: 10, width: 200, height: 60, right: 210, bottom: 70 }),
            };
            const allowedRes = await runContentScriptAtUrl(
                'https://app.example.com/settings',
                'app.example.com',
                [secretTextarea]
            );
            const elements = allowedRes.state['InteractiveElements'] as Array<{ Value?: string; TagName?: string }>;
            expect(elements).toHaveLength(1);
            expect(elements[0].TagName).toBe('textarea');
            expect(elements[0].Value).toBe(REDACTED_SENTINEL);
        });

        it('P0-7: rejects Icons path traversal, strips JS comment injection, HTML-escapes templates, and hardens PngIconRasterizer', () => {
            const builder = new ExtensionBrandBuilder();
            const baseProfile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });

            // 1. Icons.* path traversal rejected by Builder validator AND BuildBrandedExtension
            for (const badIcon of ['../escape.png', '/etc/passwd', 'C:\\evil.png', 'icons/16\0.png']) {
                expect(() =>
                    ValidateExtensionBrandProfile({
                        ...baseProfile,
                        Icons: { ...baseProfile.Icons, Icon16: badIcon },
                    })
                ).toThrow();
            }

            // 2. HTML escaping in sidepanel.html, offscreen.html, mic-permission.html & JS comment sanitization
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-p07-'));
            try {
                const injectedProfile = ValidateExtensionBrandProfile({
                    ...baseProfile,
                    BrandSlug: 'acme-escape-test',
                    BrandName: 'Acme </title><script>alert(1)</script> & Co',
                    ShortName: 'Acme"<>',
                    AssistantDisplayName: 'Acme <b>Bot</b>',
                    SidePanelHeaderTitle: 'Acme <img src=x onerror=1>',
                    Tagline: 'Help & "Guide" <now>',
                    Description: 'Safe description',
                });
                const built = builder.BuildBrandedExtension({
                    BrandSource: injectedProfile,
                    OutputRootDir: tmpDir,
                    TargetBrowser: 'chrome',
                    CreateZipArchive: false,
                });

                for (const htmlFile of ['sidepanel.html', 'offscreen.html', 'mic-permission.html']) {
                    const html = fs.readFileSync(path.join(built.UnpackedDir, htmlFile), 'utf8');
                    expect(html).not.toContain('</title><script>alert(1)</script>');
                    expect(html).not.toContain('<img src=x onerror=1>');
                    expect(html).not.toContain('<b>Bot</b>');
                }
                const offscreenJs = builder['generateOffscreenAudioScript']({
                    ...injectedProfile,
                    BrandSlug: 'bad\nconsole.log("pwned")//',
                    Version: '1.0.0\u2028evil()',
                });
                const offscreenLines = offscreenJs.split('\n');
                expect(offscreenLines[0]).toMatch(/^\/\//);
                expect(offscreenLines[1]).not.toContain('console.log');
                expect(offscreenJs).not.toContain('\u2028');
                expect(offscreenLines[0]).toContain('bad console.log');
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }

            // 3. PngIconRasterizer size validation, 4/8-digit alpha hex, and ParsePngDimensions integrity checks
            for (const badSize of [0, -16, 1025, 16.5, Number.NaN, Number.POSITIVE_INFINITY]) {
                expect(() => RasterizeBrandIconPng(badSize, '#0076B6')).toThrow();
            }
            const png4 = RasterizeBrandIconPng(16, '#0f0f', '#0076b680');
            expect(ParsePngDimensions(png4)).toEqual({ Width: 16, Height: 16 });
            // Truncated, bad signature, bad IHDR length, and corrupted CRC MUST throw
            expect(() => ParsePngDimensions(png4.subarray(0, 32))).toThrow();
            const badSig = Buffer.from(png4);
            badSig[7] = 0x00;
            expect(() => ParsePngDimensions(badSig)).toThrow();
            const badIhdrLen = Buffer.from(png4);
            badIhdrLen.writeUInt32BE(12, 8);
            expect(() => ParsePngDimensions(badIhdrLen)).toThrow();
            const badCrc = Buffer.from(png4);
            badCrc[32] ^= 0xff;
            expect(() => ParsePngDimensions(badCrc)).toThrow();
        });

        it('P0-8: handles external daemon/playbook commands, ignores NaN generation, isolates uncommitted staging, and ignores stale storage removals', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const swSource = builder['generateServiceWorkerBundle'](profile).replace("import './brand-config.js';", '');

            type MsgListener = (msg: object, sender: object, reply: (r: Record<string, unknown>) => void) => void;
            type StorageListener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;
            let onMessage!: MsgListener;
            let onMessageExternal!: MsgListener;
            const storageListeners: StorageListener[] = [];

            let releaseStageA!: () => void;
            const stageAGate = new Promise<void>((r) => {
                releaseStageA = r;
            });

            // Boot with corrupted NaN HandoffGeneration in session while durable counter is 9
            const db: Record<string, unknown> = {
                mj_ext_handoff_generation: 9,
                mj_ext_handoff_session: { ConversationID: 'pre-existing', HandoffGeneration: Number.NaN },
            };
            const createDocument = vi.fn(async () => {});
            const openSidePanel = vi.fn(async () => {});

            const local = {
                get: async () => ({ ...db }),
                set: async (entries: Record<string, unknown>) => {
                    const staged = entries['mj_ext_handoff_staging'] as { ConversationID?: string } | undefined;
                    if (staged?.ConversationID === 'staged-A') {
                        await stageAGate;
                    }
                    Object.assign(db, entries);
                },
                remove: async (keys: string | string[]) => {
                    for (const k of Array.isArray(keys) ? keys : [keys]) {
                        delete db[k];
                    }
                },
            };

            vm.runInNewContext(swSource, {
                URL,
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        onMessage: { addListener: (fn: MsgListener) => { onMessage = fn; } },
                        onMessageExternal: { addListener: (fn: MsgListener) => { onMessageExternal = fn; } },
                        sendMessage: vi.fn(async () => {}),
                    },
                    offscreen: {
                        hasDocument: vi.fn(async () => false),
                        createDocument,
                    },
                    sidePanel: {
                        open: openSidePanel,
                    },
                    storage: {
                        local,
                        onChanged: { addListener: (fn: StorageListener) => storageListeners.push(fn) },
                    },
                },
            });

            const sendExt = (msg: object) =>
                new Promise<Record<string, unknown>>((resolve) => onMessageExternal(msg, TEST_PORTAL_SENDER, resolve));
            const sendInt = (msg: object, sender: object = TEST_INTERNAL_SENDER) =>
                new Promise<Record<string, unknown>>((resolve) => onMessage(msg, sender, resolve));

            // 1. External MJ_EXT_START_SHARED_DAEMON opens offscreen + side panel and preserves durable gen >= 10 (not reset by NaN)
            const daemonAck = await sendExt({
                Type: 'MJ_EXT_START_SHARED_DAEMON',
                Payload: { ConversationID: 'daemon-10', SessionID: 'sess-10' },
            });
            expect(daemonAck).toMatchObject({ Accepted: true, ZeroBlipGuaranteed: true });
            expect(createDocument).toHaveBeenCalledTimes(1);
            expect(openSidePanel).toHaveBeenCalled();
            expect(Number(db['mj_ext_handoff_generation'])).toBeGreaterThanOrEqual(10);
            expect((db['mj_ext_handoff_session'] as { Committed?: boolean })?.Committed).toBe(true);

            // 2. External MJ_EXT_LAUNCH_PLAYBOOK succeeds and commits PlaybookID
            const pbAck = await sendExt({
                Type: 'MJ_EXT_LAUNCH_PLAYBOOK',
                Payload: { ConversationID: 'pb-11', PlaybookID: 'hubspot-oauth-setup' },
            });
            expect(pbAck).toMatchObject({ Accepted: true });
            expect((db['mj_ext_handoff_session'] as { PlaybookID?: string })?.PlaybookID).toBe('hubspot-oauth-setup');

            // 3. Stale storage.onChanged removal (oldGen = 1 < currentGen) MUST NOT wipe current handoff
            const currentSession = db['mj_ext_handoff_session'] as { ConversationID: string; HandoffGeneration: number };
            for (const fn of storageListeners) {
                fn({ mj_ext_handoff_session: { oldValue: { HandoffGeneration: 1 }, newValue: undefined } }, 'local');
            }
            const afterStaleRemoval = await sendInt({ Type: 'MJ_EXT_GET_HANDOFF_SESSION' });
            expect((afterStaleRemoval['HandoffSession'] as { ConversationID?: string })?.ConversationID).toBe(currentSession.ConversationID);

            // 4. Phase-1 staging isolation: while staged-A is paused in staging, mj_ext_handoff_session stays on pb-11;
            // when winner-B supersedes staged-A, staged-A never writes to mj_ext_handoff_session!
            const pA = sendExt({ Type: 'MJ_EXT_SESSION_HANDOFF', Payload: { ConversationID: 'staged-A' } });
            await new Promise<void>((r) => setImmediate(r));
            expect((db['mj_ext_handoff_session'] as { ConversationID?: string })?.ConversationID).toBe('pb-11');
            const pB = sendExt({ Type: 'MJ_EXT_SESSION_HANDOFF', Payload: { ConversationID: 'winner-B' } });
            releaseStageA();
            const [resA, resB] = await Promise.all([pA, pB]);
            expect(resA).toMatchObject({ Accepted: false });
            expect(String(resA['ErrorMessage'] ?? '')).toMatch(/superseded/i);
            expect(resB).toMatchObject({ Accepted: true });
            expect((db['mj_ext_handoff_session'] as { ConversationID?: string })?.ConversationID).toBe('winner-B');
        });

        it('P1-2 & P1-7: third-party white-label derives neutral defaults, clamps ShortName/SidePanelHeaderTitle, and stamps Firefox/Safari fields', () => {
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-p12-'));
            try {
                const metaDir = path.join(tmpDir, 'metadata');
                fs.mkdirSync(path.join(metaDir, 'app-agent-settings'), { recursive: true });
                fs.mkdirSync(path.join(metaDir, 'brand-kits'), { recursive: true });
                fs.writeFileSync(
                    path.join(metaDir, 'brand-kits', 'northwind-kit.json'),
                    JSON.stringify({
                        primaryKey: { ID: '33333333-3333-3333-3333-333333333333' },
                        fields: {
                            Name: 'Northwind Kit',
                            Description: 'Northwind Brand Kit',
                            Style: { Palette: [{ Name: 'Primary', Value: '#1d4ed8' }] },
                        },
                    }),
                    'utf8'
                );
                fs.writeFileSync(
                    path.join(metaDir, 'app-agent-settings', 'northwind-app.json'),
                    JSON.stringify({
                        primaryKey: { ID: '44444444-4444-4444-4444-444444444444' },
                        fields: {
                            Name: 'Northwind Ops',
                            AgentSettings: {
                                BrowserExtension: {
                                    BrandSlug: 'northwind-ops',
                                    ExtensionName: 'Northwind Operations Assistant',
                                    ShortName: 'N',
                                    SidePanelHeaderTitle: 'N'.repeat(120),
                                    BrandKitID: '@lookup:MJ: Brand Kits.Name=Northwind Kit',
                                    DefaultPortalUrl: 'https://portal.northwind.example.com/workspace',
                                    DefaultServerUrl: 'https://api.northwind.example.com/graphql',
                                    OAuthProviders: [
                                        {
                                            Type: 'msal',
                                            DisplayName: 'Northwind Entra',
                                            ClientId: 'nw-client-1',
                                            RedirectUri: 'chrome-extension://abcdefghijklmnop/callback',
                                            AuthorizationEndpoint: '',
                                        },
                                    ],
                                },
                            },
                        },
                    }),
                    'utf8'
                );

                const builder = new ExtensionBrandBuilder();
                const profile = builder.LoadBrandProfileFromMetadata({
                    MetadataDir: metaDir,
                    ApplicationName: 'Northwind Ops',
                });

                // Third-party white-label MUST NOT leak memberjunction.com / @memberjunction.org / org.memberjunction.*
                expect(profile.ExternallyConnectableMatches).toContain('https://portal.northwind.example.com/*');
                expect(profile.ExternallyConnectableMatches.join(',')).not.toContain('memberjunction.com');
                expect(profile.ShortName.length).toBeGreaterThanOrEqual(2);
                expect(profile.ShortName.length).toBeLessThanOrEqual(12);
                expect((profile.SidePanelHeaderTitle ?? '').length).toBeLessThanOrEqual(96);
                expect(profile.OAuthProviders?.[0].RedirectUri).toBe('chrome-extension://abcdefghijklmnop/callback');
                expect(profile.OAuthProviders?.[0].AuthorizationEndpoint).toBeUndefined();

                // Core & Builder schemas agree on the loaded profile
                expect(() => ValidateBrandProfileSchema(profile)).not.toThrow();
                expect(() => ValidateExtensionBrandProfile(profile)).not.toThrow();

                // Firefox manifest includes 'identity' + storage.managed_schema + neutral gecko ID; Safari includes externally_connectable + neutral bundle ID
                const ffManifest = builder.StampManifest(profile, 'firefox');
                expect(ffManifest.permissions).toContain('identity');
                expect(ffManifest.storage?.managed_schema).toBe('managed-schema.json');
                expect(ffManifest.browser_specific_settings?.gecko?.id).toBeTruthy();
                expect(ffManifest.browser_specific_settings?.gecko?.id).not.toContain('memberjunction.org');

                const safariManifest = builder.StampManifest(profile, 'safari');
                expect(safariManifest.externally_connectable?.matches).toEqual(profile.ExternallyConnectableMatches);
                const safariBuilt = builder.BuildBrandedExtension({
                    BrandSource: profile,
                    OutputRootDir: path.join(tmpDir, 'safari-out'),
                    TargetBrowser: 'safari',
                    CreateZipArchive: false,
                });
                const safariMeta = JSON.parse(
                    fs.readFileSync(path.join(safariBuilt.UnpackedDir, 'safari-extension-metadata.json'), 'utf8')
                ) as { BundleIdentifier: string };
                expect(safariMeta.BundleIdentifier).toBeTruthy();
                expect(safariMeta.BundleIdentifier).not.toContain('org.memberjunction.');
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        });
    });

    describe('Slice 3 Adversarial Review Builder Regressions (P0-3, P1-2, P1-3, P1-4)', () => {
        it('implements MJ_CS_SCROLL, removes performance.getEntriesByType GraphQL takeover, aligns auth/MFA checks & TreeWalker redaction, and implements MJ_EXT_CDP_* in service-worker.js', () => {
            const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-slice3-builder-'));
            try {
                const res = new ExtensionBrandBuilder().BuildFromMetadata({
                    MetadataDir: REPO_METADATA_DIR,
                    ApplicationName: 'Data Explorer',
                    OutputRootDir: outDir,
                    CreateZipArchive: false,
                });
                const csJs = fs.readFileSync(
                    path.join(res.PrimaryResult.UnpackedDir, 'content-script.js'),
                    'utf8'
                );
                const swJs = fs.readFileSync(
                    path.join(res.PrimaryResult.UnpackedDir, 'service-worker.js'),
                    'utf8'
                );

                // P1-4: MJ_CS_SCROLL implemented in content-script.js
                expect(csJs).toContain("case 'MJ_CS_SCROLL':");
                expect(csJs).toContain('function scrollPage(req)');

                // P0-3: performance.getEntriesByType resource GraphQL scraping removed
                expect(csJs).not.toContain('performance.getEntriesByType');

                // P1-2: Challenge route & title parity + live auth/MFA pause on mutations + CapturedSignals cleared
                expect(csJs).toContain("segments.includes('oauth2')");
                expect(csJs).toContain('two-factor authentication|multi-factor authentication|verify your identity');
                expect(csJs).toContain('if (isCurrentPageAuthOrMfa())');
                expect(csJs).toContain('CapturedSignals: isAuthOrMfa');

                // P1-3: TreeWalker subtree exclusion + pre-slice scrubbing of secrets >= 4 chars
                expect(csJs).toContain('createTreeWalker');
                expect(csJs).toContain('secretVal.length >= 4');
                const sliceIdx = csJs.indexOf('fullText.trim().slice(0, 12000)');
                const scrubIdx = csJs.indexOf('fullText.split(secretVal).join(REDACTED_SENTINEL)');
                expect(scrubIdx).toBeGreaterThan(-1);
                expect(sliceIdx).toBeGreaterThan(scrubIdx);

                // P1-4: MJ_EXT_CDP_ATTACH / DETACH / SEND_COMMAND implemented in service-worker.js inside internal sender gate
                expect(swJs).toContain("msgType === 'MJ_EXT_CDP_ATTACH'");
                expect(swJs).toContain("msgType === 'MJ_EXT_CDP_DETACH'");
                expect(swJs).toContain("msgType === 'MJ_EXT_CDP_SEND_COMMAND'");
                expect(swJs).toContain('isAuthorizedExtensionInternalSender(sender)');
            } finally {
                fs.rmSync(outDir, { recursive: true, force: true });
            }
        });

        it('P0-3: generated service-worker.js overwrites spoofed or omitted Origin and HostOrigin with verified sender.url origin on MJ_EXT_SESSION_HANDOFF and MJ_EXT_HOST_SYNC', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.LoadBrandProfileFromMetadata({
                MetadataDir: REPO_METADATA_DIR,
                ApplicationName: 'Data Explorer',
            });
            const swSource = builder['generateServiceWorkerBundle']({
                ...profile,
                ExternallyConnectableMatches: [
                    'https://*.memberjunction.com/*',
                    'http://localhost:*/*',
                ],
            }).replace("import './brand-config.js';", '');

            type MsgListener = (msg: object, sender: object, reply: (r: Record<string, unknown>) => void) => void;
            let onMessage!: MsgListener;
            let onMessageExternal!: MsgListener;
            const db: Record<string, unknown> = {};
            const local = {
                get: async () => ({ ...db }),
                set: async (entries: Record<string, unknown>) => {
                    Object.assign(db, entries);
                },
                remove: async (keys: string | string[]) => {
                    for (const k of Array.isArray(keys) ? keys : [keys]) {
                        delete db[k];
                    }
                },
            };

            vm.runInNewContext(swSource, {
                URL,
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        onMessage: { addListener: (fn: MsgListener) => { onMessage = fn; } },
                        onMessageExternal: { addListener: (fn: MsgListener) => { onMessageExternal = fn; } },
                        sendMessage: vi.fn(async () => {}),
                    },
                    offscreen: {
                        hasDocument: vi.fn(async () => true),
                        createDocument: vi.fn(async () => {}),
                    },
                    sidePanel: { open: vi.fn(async () => {}) },
                    storage: {
                        local,
                        onChanged: { addListener: vi.fn() },
                    },
                },
            });

            // 1. External MJ_EXT_SESSION_HANDOFF from http://localhost:3000 spoofing Origin & HostOrigin
            const extAck = await new Promise<Record<string, unknown>>((resolve) =>
                onMessageExternal(
                    {
                        Type: 'MJ_EXT_SESSION_HANDOFF',
                        Payload: {
                            ConversationID: 'conv-spoof-ext',
                            Origin: 'https://portal.memberjunction.com',
                            HostOrigin: 'https://portal.memberjunction.com',
                        },
                    },
                    { url: 'http://localhost:3000/malicious-page?x=1' },
                    resolve
                )
            );
            expect(extAck).toMatchObject({ Accepted: true });
            expect(db['mj_ext_handoff_session']).toMatchObject({
                ConversationID: 'conv-spoof-ext',
                Origin: 'http://localhost:3000',
                HostOrigin: 'http://localhost:3000',
            });

            // 2. External MJ_EXT_SESSION_HANDOFF omitting Origin entirely still gets verified sender.url origin stamped
            const omitAck = await new Promise<Record<string, unknown>>((resolve) =>
                onMessageExternal(
                    {
                        Type: 'MJ_EXT_SESSION_HANDOFF',
                        Payload: { ConversationID: 'conv-omit-ext' },
                    },
                    { tab: { id: 9, url: 'https://portal.memberjunction.com/app' } },
                    resolve
                )
            );
            expect(omitAck).toMatchObject({ Accepted: true });
            expect(db['mj_ext_handoff_session']).toMatchObject({
                ConversationID: 'conv-omit-ext',
                Origin: 'https://portal.memberjunction.com',
                HostOrigin: 'https://portal.memberjunction.com',
            });

            // 3. Content-script MJ_EXT_HOST_SYNC from http://localhost:3000 spoofing Origin gets overwritten
            const syncAck = await new Promise<Record<string, unknown>>((resolve) =>
                onMessage(
                    {
                        Type: 'MJ_EXT_HOST_SYNC',
                        Payload: {
                            ConversationID: 'conv-spoof-sync',
                            Origin: 'https://portal.memberjunction.com',
                            HostOrigin: 'https://portal.memberjunction.com',
                        },
                    },
                    {
                        id: TEST_EXT_ID,
                        url: 'http://localhost:3000/storybook',
                        tab: { id: 12, url: 'http://localhost:3000/storybook' },
                    },
                    resolve
                )
            );
            expect(syncAck).toMatchObject({ Accepted: true });
            expect(db['mj_ext_handoff_session']).toMatchObject({
                ConversationID: 'conv-spoof-sync',
                Origin: 'http://localhost:3000',
                HostOrigin: 'http://localhost:3000',
            });
        });
    });

    describe('Decision D3 (Public CWS vs Enterprise MDM) and shared @resvg/resvg-js SVG rasterizer', () => {
        it('enforces ProductionStoreMode & public-cws hygiene (0 localhost, 0 offscreen, 0 debugger, optional_host_permissions, legal URL validation)', () => {
            const builder = new ExtensionBrandBuilder();
            const baseProfile = {
                BrandSlug: 'more-cheese-sidekick',
                BrandName: 'More Cheese ICF Sidekick',
                ShortName: 'MoreCheese',
                Version: '6.3.0',
                Description: 'AI Workspace Sidekick for More Cheese ICF chapters and member coaching.',
                AssistantDisplayName: 'Cheese Assist',
                Tagline: 'More Cheese Contextual Sidekick',
                DefaultServerUrl: 'https://api.morecheese.example/graphql',
                DefaultPortalUrl: 'https://portal.morecheese.example',
                PrivacyPolicyURL: 'https://morecheese.example/privacy',
                SupportURL: 'https://support.morecheese.example',
                HomepageURL: 'https://morecheese.example',
                DistributionFlavor: 'public-cws' as const,
                DefaultControlBackend: 'content-script' as const,
                IncludeDebuggerPermission: true,
                HostPermissions: [
                    '<all_urls>',
                    'https://portal.morecheese.example/*',
                    'http://localhost:4201/*',
                    'http://127.0.0.1:4201/*',
                ],
                OptionalHostPermissions: ['https://*.linkedin.com/*', 'https://*/*'],
                ExternallyConnectableMatches: [
                    'https://portal.morecheese.example/*',
                    'http://localhost:4201/*',
                    'http://127.0.0.1:4201/*',
                ],
                BlockedDomains: ['*.1password.com'],
                EnabledContextProviders: ['linkedin', 'hubspot'],
                ThemeSeeds: {
                    primary: '#B45309',
                    accent: '#F59E0B',
                },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            const cwsManifest = builder.BuildManifestForBrowser(baseProfile, 'chrome', {
                ProductionStoreMode: true,
            });
            const rawJson = JSON.stringify(cwsManifest);
            expect(cwsManifest.permissions).toContain('activeTab');
            expect(cwsManifest.permissions).not.toContain('offscreen');
            expect(cwsManifest.permissions).not.toContain('debugger');
            expect(cwsManifest.optional_permissions).toBeUndefined();
            expect(cwsManifest.host_permissions).toEqual(['https://portal.morecheese.example/*']);
            expect(cwsManifest.host_permissions).not.toContain('<all_urls>');
            expect(cwsManifest.optional_host_permissions).toEqual([
                'https://*.linkedin.com/*',
                'https://*/*',
            ]);
            expect(cwsManifest.content_scripts).toHaveLength(1);
            expect(cwsManifest.content_scripts[0]?.matches).toEqual(['https://portal.morecheese.example/*']);
            expect(cwsManifest.externally_connectable?.matches).toEqual(['https://portal.morecheese.example/*']);
            expect(rawJson).not.toContain('localhost');
            expect(rawJson).not.toContain('127.0.0.1');

            // ProductionStoreMode rejects missing PrivacyPolicyURL or SupportURL
            expect(() =>
                builder.BuildManifestForBrowser(
                    { ...baseProfile, PrivacyPolicyURL: undefined },
                    'chrome',
                    { ProductionStoreMode: true }
                )
            ).toThrow(/PrivacyPolicyURL and SupportURL/);
            expect(() =>
                builder.BuildManifestForBrowser(
                    { ...baseProfile, SupportURL: undefined },
                    'chrome',
                    { ProductionStoreMode: true }
                )
            ).toThrow(/PrivacyPolicyURL and SupportURL/);

            // Enterprise MDM flavor preserves org allowlist host_permissions, managed_schema, and optional debugger while omitting unused offscreen
            const mdmManifest = builder.BuildManifestForBrowser(
                {
                    ...baseProfile,
                    DistributionFlavor: 'enterprise-mdm',
                    HostPermissions: ['https://*.corp.example/*', 'https://portal.morecheese.example/*'],
                    IncludeDebuggerPermission: true,
                },
                'chrome'
            );
            expect(mdmManifest.storage).toEqual({ managed_schema: 'managed-schema.json' });
            expect(mdmManifest.host_permissions).toEqual([
                'https://*.corp.example/*',
                'https://portal.morecheese.example/*',
            ]);
            expect(mdmManifest.optional_permissions).toEqual(['debugger']);
            expect(mdmManifest.permissions).not.toContain('offscreen');
        });

        it('rasterizes SourceIconSvgPath to 16/32/48/128px PNGs via shared @resvg/resvg-js instead of fallback ring-dot badge', () => {
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-resvg-svg-'));
            try {
                const brandDir = path.join(tmpDir, 'brand');
                const outDir = path.join(tmpDir, 'out');
                fs.mkdirSync(brandDir, { recursive: true });

                // Solid emerald square SVG — distinct from the default ring-dot badge fallback
                const solidGreenSvg =
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' +
                    '<rect width="128" height="128" fill="#10B981"/></svg>';
                fs.writeFileSync(path.join(brandDir, 'brand-logo.svg'), solidGreenSvg, 'utf8');

                const builder = new ExtensionBrandBuilder();
                const built = builder.BuildBrandedExtension({
                    BrandSource: {
                        BrandSlug: 'svg-raster-brand',
                        BrandName: 'SVG Raster Brand',
                        ShortName: 'SVGRaster',
                        Version: '6.3.0',
                        Description: 'Verifies shared @resvg/resvg-js SVG icon rasterization in ExtensionBrandBuilder.',
                        AssistantDisplayName: 'SVG Assist',
                        Tagline: 'Shared SVG Rasterizer',
                        PrivacyPolicyURL: 'https://svgbrand.example/privacy',
                        SupportURL: 'https://svgbrand.example/support',
                        DistributionFlavor: 'public-cws',
                        DefaultControlBackend: 'content-script',
                        IncludeDebuggerPermission: false,
                        HostPermissions: ['https://portal.svgbrand.example/*'],
                        OptionalHostPermissions: ['https://*/*'],
                        ExternallyConnectableMatches: ['https://portal.svgbrand.example/*'],
                        BlockedDomains: [],
                        SourceIconSvgPath: 'brand-logo.svg',
                        ThemeSeeds: { primary: '#B45309', accent: '#F59E0B' },
                        Icons: {
                            Icon16: 'icons/icon-16.png',
                            Icon32: 'icons/icon-32.png',
                            Icon48: 'icons/icon-48.png',
                            Icon128: 'icons/icon-128.png',
                        },
                    },
                    BrandSourceDir: brandDir,
                    OutputRootDir: outDir,
                    TargetBrowser: 'chrome',
                    ProductionStoreMode: true,
                    CreateZipArchive: false,
                });

                for (const size of [16, 32, 48, 128] as const) {
                    const iconPath = path.join(built.UnpackedDir, 'icons', `icon-${size}.png`);
                    expect(fs.existsSync(iconPath)).toBe(true);
                    const iconBuf = fs.readFileSync(iconPath);
                    expect(ParsePngDimensions(iconBuf)).toEqual({ Width: size, Height: size });
                    // Must differ from the fallback ring-dot badge rasterized from ThemeSeeds
                    const fallbackBuf = RasterizeBrandIconPng(size, '#B45309', '#F59E0B');
                    expect(iconBuf.equals(fallbackBuf)).toBe(false);
                }
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        });

        it('F-1 & F-2: strips wildcard-scheme loopback & path/port broad hosts across manifest, brand-config, content-script, and service-worker', () => {
            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-f1f2-'));
            try {
                const builder = new ExtensionBrandBuilder();
                const built = builder.BuildBrandedExtension({
                    BrandSource: {
                        BrandSlug: 'cws-hardened',
                        BrandName: 'CWS Hardened Sidekick',
                        ShortName: 'CWSHardened',
                        Version: '6.3.0',
                        Description: 'Verifies F-1 pattern parsing and F-2 script trust list sanitization.',
                        AssistantDisplayName: 'Hardened Assist',
                        Tagline: 'Hardened Public CWS',
                        DefaultServerUrl: 'https://api.hardened.example/graphql',
                        DefaultPortalUrl: 'https://portal.hardened.example',
                        PrivacyPolicyURL: 'https://hardened.example/privacy',
                        SupportURL: 'https://hardened.example/support',
                        DistributionFlavor: 'public-cws',
                        DefaultControlBackend: 'debugger-cdp',
                        IncludeDebuggerPermission: true,
                        HostPermissions: [
                            'https://portal.hardened.example/*',
                            '*://localhost/*',
                            '*://127.0.0.1/*',
                            '*://[::1]/*',
                            'http://localhost:4201/*',
                            'https://*/foo*',
                            '*://*:*/*',
                        ],
                        OptionalHostPermissions: ['https://*.linkedin.com/*', '*://localhost/*'],
                        ExternallyConnectableMatches: [
                            'https://portal.hardened.example/*',
                            'http://localhost:4201/*',
                            '*://localhost/*',
                            '*://127.0.0.1/*',
                            '*://[::1]/*',
                        ],
                        BlockedDomains: ['*.1password.com'],
                        ThemeSeeds: { primary: '#0076B6', accent: '#5CC0ED' },
                        Icons: {
                            Icon16: 'icons/icon-16.png',
                            Icon32: 'icons/icon-32.png',
                            Icon48: 'icons/icon-48.png',
                            Icon128: 'icons/icon-128.png',
                        },
                    },
                    OutputRootDir: tmpDir,
                    TargetBrowser: 'chrome',
                    ProductionStoreMode: true,
                    CreateZipArchive: false,
                });

                // Returned BrandProfile is sanitized
                expect(built.BrandProfile.IncludeDebuggerPermission).toBe(false);
                expect(built.BrandProfile.DefaultControlBackend).toBe('content-script');
                expect(built.BrandProfile.HostPermissions).toEqual(['https://portal.hardened.example/*']);
                expect(built.BrandProfile.OptionalHostPermissions).toEqual([
                    'https://*.linkedin.com/*',
                    'https://*/*',
                ]);
                expect(built.BrandProfile.ExternallyConnectableMatches).toEqual([
                    'https://portal.hardened.example/*',
                ]);

                // Manifest enforces F-1
                const manifestRaw = JSON.stringify(built.Manifest);
                expect(built.Manifest.host_permissions).toEqual(['https://portal.hardened.example/*']);
                expect(built.Manifest.optional_host_permissions).toEqual([
                    'https://*.linkedin.com/*',
                    'https://*/*',
                ]);
                expect(built.Manifest.content_scripts[0]?.matches).toEqual([
                    'https://portal.hardened.example/*',
                ]);
                expect(built.Manifest.externally_connectable?.matches).toEqual([
                    'https://portal.hardened.example/*',
                ]);
                expect(manifestRaw).not.toContain('localhost');
                expect(manifestRaw).not.toContain('127.0.0.1');
                expect(manifestRaw).not.toContain('[::1]');
                expect(manifestRaw).not.toContain('https://*/foo*');
                expect(manifestRaw).not.toContain('*://*:*/*');

                // Emitted brand-config.json, brand-config.js, content-script.js, and service-worker.js match sanitized profile (F-2)
                const brandConfigJson = JSON.parse(
                    fs.readFileSync(path.join(built.UnpackedDir, 'brand-config.json'), 'utf8')
                ) as Record<string, unknown>;
                const brandConfigJs = fs.readFileSync(
                    path.join(built.UnpackedDir, 'brand-config.js'),
                    'utf8'
                );
                const contentScriptJs = fs.readFileSync(
                    path.join(built.UnpackedDir, 'content-script.js'),
                    'utf8'
                );
                const serviceWorkerJs = fs.readFileSync(
                    path.join(built.UnpackedDir, 'service-worker.js'),
                    'utf8'
                );

                expect(brandConfigJson['IncludeDebuggerPermission']).toBe(false);
                expect(brandConfigJson['DefaultControlBackend']).toBe('content-script');
                expect(brandConfigJson['ExternallyConnectableMatches']).toEqual([
                    'https://portal.hardened.example/*',
                ]);
                expect(brandConfigJs).toContain('"IncludeDebuggerPermission": false');
                expect(brandConfigJs).toContain('"DefaultControlBackend": "content-script"');
                expect(brandConfigJs).not.toContain('localhost');
                expect(brandConfigJs).not.toContain('127.0.0.1');

                // Content script & service worker trust lists must not carry localhost
                expect(contentScriptJs).toContain(
                    'const EXTERNALLY_CONNECTABLE_MATCHES = ["https://portal.hardened.example/*"];'
                );
                expect(contentScriptJs).not.toContain('localhost:4201');
                expect(contentScriptJs).not.toContain('*://localhost/*');
                expect(serviceWorkerJs).toContain('["https://portal.hardened.example/*"]');
                expect(serviceWorkerJs).not.toContain('localhost:4201');
                expect(serviceWorkerJs).not.toContain('*://localhost/*');
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        });

        it('F-3: supports --production-store in mj-ext-build CLI and maps all D3 fields from metadata', () => {
            expect(ParseMjExtBuildArgs(['--brand', 'brand.json', '--production-store']).ProductionStoreMode).toBe(
                true
            );
            expect(ParseMjExtBuildArgs(['--brand', 'brand.json']).ProductionStoreMode).toBe(false);

            const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-f3-'));
            try {
                // 1. CLI --brand --production-store rejects missing legal URLs
                const missingLegalPath = path.join(tmpDir, 'missing-legal.json');
                fs.writeFileSync(
                    missingLegalPath,
                    JSON.stringify({
                        BrandSlug: 'missing-legal',
                        BrandName: 'Missing Legal Brand',
                        ShortName: 'NoLegal',
                        Version: '6.3.0',
                        Description: 'Profile missing legal URLs for production store CLI validation.',
                        AssistantDisplayName: 'Assist',
                        Tagline: 'Missing Legal',
                        DistributionFlavor: 'public-cws',
                        DefaultControlBackend: 'content-script',
                        IncludeDebuggerPermission: false,
                        HostPermissions: ['https://portal.example.com/*'],
                        ExternallyConnectableMatches: ['https://portal.example.com/*'],
                        BlockedDomains: [],
                        ThemeSeeds: { primary: '#0076B6' },
                        Icons: {
                            Icon16: 'icons/icon-16.png',
                            Icon32: 'icons/icon-32.png',
                            Icon48: 'icons/icon-48.png',
                            Icon128: 'icons/icon-128.png',
                        },
                    }),
                    'utf8'
                );

                const badCli = RunMjExtBuildCli([
                    '--brand',
                    missingLegalPath,
                    '--production-store',
                    '--no-zip',
                    '--out',
                    path.join(tmpDir, 'out-bad'),
                ]);
                expect(badCli.ExitCode).toBe(1);
                expect(badCli.ErrorMessage).toContain('PrivacyPolicyURL and SupportURL');

                // 2. Metadata loader + CLI --metadata-dir --production-store maps all D3 fields
                const metaDir = path.join(tmpDir, 'metadata');
                fs.mkdirSync(path.join(metaDir, 'brand-kits'), { recursive: true });
                fs.mkdirSync(path.join(metaDir, 'app-agent-settings'), { recursive: true });
                fs.writeFileSync(
                    path.join(metaDir, 'custom-brand.svg'),
                    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#10B981"/></svg>',
                    'utf8'
                );
                fs.writeFileSync(
                    path.join(metaDir, 'brand-kits', 'cws-kit.json'),
                    JSON.stringify({
                        primaryKey: { ID: '55555555-5555-5555-5555-555555555555' },
                        fields: {
                            Name: 'CWS Kit',
                            Style: { Palette: [{ Name: 'Primary', Value: '#B45309' }] },
                        },
                    }),
                    'utf8'
                );
                fs.writeFileSync(
                    path.join(metaDir, 'app-agent-settings', 'cws-app.json'),
                    JSON.stringify({
                        primaryKey: { ID: '66666666-6666-6666-6666-666666666666' },
                        fields: {
                            Name: 'CWS Portal',
                            AgentSettings: {
                                BrowserExtension: {
                                    BrandSlug: 'cws-portal',
                                    ExtensionName: 'CWS Portal Sidekick',
                                    ShortName: 'CWSPortal',
                                    Description: 'Production public-cws extension built from mj-sync metadata.',
                                    BrandKitID: '@lookup:MJ: Brand Kits.Name=CWS Kit',
                                    DefaultPortalUrl: 'https://portal.cws.example',
                                    DefaultServerUrl: 'https://api.cws.example/graphql',
                                    PrivacyPolicyURL: 'https://cws.example/privacy',
                                    SupportURL: 'https://cws.example/support',
                                    DistributionFlavor: 'public-cws',
                                    IncludeOffscreenPermission: false,
                                    HostPermissions: ['https://portal.cws.example/*', '*://localhost/*'],
                                    OptionalHostPermissions: ['https://*.linkedin.com/*', 'https://*/*'],
                                    ExternallyConnectableMatches: [
                                        'https://portal.cws.example/*',
                                        'http://localhost:4201/*',
                                    ],
                                    SourceIconSvgPath: 'custom-brand.svg',
                                    EnabledContextProviders: ['linkedin', 'hubspot'],
                                },
                            },
                        },
                    }),
                    'utf8'
                );

                const metaOut = path.join(tmpDir, 'out-meta');
                const metaCli = RunMjExtBuildCli([
                    '--metadata-dir',
                    metaDir,
                    '--app-name',
                    'CWS Portal',
                    '--production-store',
                    '--no-zip',
                    '--out',
                    metaOut,
                ]);
                expect(metaCli.ExitCode).toBe(0);

                const emittedManifest = JSON.parse(
                    fs.readFileSync(path.join(metaOut, 'cws-portal', 'manifest.json'), 'utf8')
                ) as {
                    permissions: string[];
                    optional_permissions?: string[];
                    host_permissions: string[];
                    optional_host_permissions?: string[];
                    externally_connectable?: { matches: string[] };
                };
                const emittedConfig = JSON.parse(
                    fs.readFileSync(path.join(metaOut, 'cws-portal', 'brand-config.json'), 'utf8')
                ) as {
                    DistributionFlavor?: string;
                    IncludeOffscreenPermission?: boolean;
                    SourceIconSvgPath?: string;
                    EnabledContextProviders?: string[];
                    ExternallyConnectableMatches: string[];
                };

                expect(emittedManifest.permissions).not.toContain('offscreen');
                expect(emittedManifest.optional_permissions).toBeUndefined();
                expect(emittedManifest.host_permissions).toEqual(['https://portal.cws.example/*']);
                expect(emittedManifest.optional_host_permissions).toEqual([
                    'https://*.linkedin.com/*',
                    'https://*/*',
                ]);
                expect(emittedManifest.externally_connectable?.matches).toEqual([
                    'https://portal.cws.example/*',
                ]);
                expect(emittedConfig.DistributionFlavor).toBe('public-cws');
                expect(emittedConfig.IncludeOffscreenPermission).toBe(false);
                expect(emittedConfig.SourceIconSvgPath).toBe('custom-brand.svg');
                expect(emittedConfig.EnabledContextProviders).toEqual(['linkedin', 'hubspot']);
                expect(emittedConfig.ExternallyConnectableMatches).toEqual([
                    'https://portal.cws.example/*',
                ]);
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        });

        it('F-4: generated service-worker returns structured host_permission_required when executeScript lacks optional host access', async () => {
            const builder = new ExtensionBrandBuilder();
            const profile = builder.ResolveEffectiveBrandProfile(
                {
                    BrandSlug: 'cws-host-perm',
                    BrandName: 'CWS Host Perm Brand',
                    ShortName: 'CWSHost',
                    Version: '6.3.0',
                    Description: 'Tests structured host_permission_required error in service worker.',
                    AssistantDisplayName: 'Assist',
                    Tagline: 'Host Perm Check',
                    PrivacyPolicyURL: 'https://example.com/privacy',
                    SupportURL: 'https://example.com/support',
                    DistributionFlavor: 'public-cws',
                    DefaultControlBackend: 'content-script',
                    IncludeDebuggerPermission: false,
                    HostPermissions: ['https://portal.example.com/*'],
                    OptionalHostPermissions: ['https://*.linkedin.com/*'],
                    ExternallyConnectableMatches: ['https://portal.example.com/*'],
                    BlockedDomains: [],
                    ThemeSeeds: { primary: '#0076B6' },
                    Icons: {
                        Icon16: 'icons/icon-16.png',
                        Icon32: 'icons/icon-32.png',
                        Icon48: 'icons/icon-48.png',
                        Icon128: 'icons/icon-128.png',
                    },
                },
                { ProductionStoreMode: true }
            );
            const swSource = builder['generateServiceWorkerBundle'](profile).replace(
                "import './brand-config.js';",
                ''
            );

            type MsgListener = (msg: object, sender: object, reply: (r: Record<string, unknown>) => void) => void;
            let onMessage!: MsgListener;
            vm.runInNewContext(swSource, {
                URL,
                chrome: {
                    runtime: {
                        id: TEST_EXT_ID,
                        getURL: (p: string) => `chrome-extension://${TEST_EXT_ID}/${p}`,
                        onMessage: { addListener: (fn: MsgListener) => { onMessage = fn; } },
                        onMessageExternal: { addListener: vi.fn() },
                        sendMessage: vi.fn(async () => {}),
                    },
                    tabs: {
                        query: vi.fn(async () => [
                            { id: 42, active: true, url: 'https://www.linkedin.com/in/example-user' },
                        ]),
                        sendMessage: vi.fn(async () => {
                            throw new Error('Could not establish connection. Receiving end does not exist.');
                        }),
                    },
                    scripting: {
                        executeScript: vi.fn(async () => {
                            throw new Error(
                                'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
                            );
                        }),
                    },
                    permissions: {
                        contains: vi.fn(async () => false),
                    },
                },
            });

            const res = await new Promise<Record<string, unknown>>((resolve) =>
                onMessage(
                    {
                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                        Payload: { CommandType: 'MJ_CS_GET_PAGE_STATE', CommandPayload: {} },
                    },
                    TEST_INTERNAL_SENDER,
                    resolve
                )
            );
            expect(res).toMatchObject({
                Success: false,
                ErrorCode: 'host_permission_required',
                RequiredOrigin: 'https://www.linkedin.com/*',
            });
        });

        it('Cycle 2 F-1 & F-2: rejects prerelease SemVer Version and broad externally_connectable.matches in public-cws / ProductionStoreMode', () => {
            const builder = new ExtensionBrandBuilder();
            const baseProfile: ExtensionBrandProfile = {
                BrandSlug: 'cws-strict-check',
                BrandName: 'CWS Strict Brand',
                ShortName: 'CWSStrict',
                Version: '6.3.0',
                Description: 'Validates Chrome numeric version and narrow externally_connectable matches.',
                AssistantDisplayName: 'Assist',
                Tagline: 'Strict CWS Check',
                PrivacyPolicyURL: 'https://example.com/privacy',
                SupportURL: 'https://example.com/support',
                DistributionFlavor: 'public-cws',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['https://portal.example.com/*'],
                OptionalHostPermissions: ['https://*.linkedin.com/*'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0076B6' },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            // F-1: Reject prerelease SemVer & out-of-range Chrome manifest versions
            for (const badVersion of ['6.3.0-beta.1', '6.3.0-edge.7', '65536.0.0', '0.0.0']) {
                expect(() =>
                    ValidateExtensionBrandProfile({ ...baseProfile, Version: badVersion })
                ).toThrow(/Chrome manifest version/i);
                expect(() =>
                    builder.BuildManifestForBrowser({ ...baseProfile, Version: badVersion }, 'chrome')
                ).toThrow(/Chrome manifest version/i);
            }
            expect(
                builder.BuildManifestForBrowser({ ...baseProfile, Version: '6.3.0.7' }, 'chrome').version
            ).toBe('6.3.0.7');

            // F-2: Reject broad externally_connectable.matches under public-cws and ProductionStoreMode
            const broadConnectable: ExtensionBrandProfile = {
                ...baseProfile,
                ExternallyConnectableMatches: ['<all_urls>', '*://*/*'],
            };
            expect(() => builder.ResolveEffectiveBrandProfile(broadConnectable)).toThrow(
                /externally_connectable\.matches/i
            );
            expect(() => builder.BuildManifestForBrowser(broadConnectable, 'chrome')).toThrow(
                /externally_connectable\.matches/i
            );

            // Also rejected when DistributionFlavor is omitted but ProductionStoreMode: true is passed
            const prodModeBroad: ExtensionBrandProfile = {
                ...baseProfile,
                DistributionFlavor: undefined,
                ExternallyConnectableMatches: ['https://*/*'],
            };
            expect(() =>
                builder.ResolveEffectiveBrandProfile(prodModeBroad, { ProductionStoreMode: true })
            ).toThrow(/externally_connectable\.matches/i);
            expect(() =>
                builder.BuildManifestForBrowser(prodModeBroad, 'chrome', { ProductionStoreMode: true })
            ).toThrow(/externally_connectable\.matches/i);
        });

        it('Cycle 3 F-1: rejects malformed match patterns (portal.example.com, https://portal.example.com, localhost:4200/*, notapattern) and single-label wildcards (https://*.com/*) in externally_connectable', () => {
            const builder = new ExtensionBrandBuilder();
            const baseProfile: ExtensionBrandProfile = {
                BrandSlug: 'cws-match-pattern-check',
                BrandName: 'CWS Match Pattern Brand',
                ShortName: 'CWSMatch',
                Version: '6.3.0',
                Description: 'Verifies strict MV3 match pattern validation across all three manifest arrays.',
                AssistantDisplayName: 'Assist',
                Tagline: 'Strict Match Pattern Check',
                PrivacyPolicyURL: 'https://example.com/privacy',
                SupportURL: 'https://example.com/support',
                DistributionFlavor: 'public-cws',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                HostPermissions: ['https://portal.example.com/*'],
                OptionalHostPermissions: ['https://*.linkedin.com/*'],
                ExternallyConnectableMatches: ['https://portal.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0076B6' },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };

            const malformedCases = [
                'portal.example.com',
                'https://portal.example.com',
                'localhost:4200/*',
                'notapattern',
            ];
            for (const badPattern of malformedCases) {
                expect(() =>
                    ValidateExtensionBrandProfile({ ...baseProfile, HostPermissions: [badPattern] })
                ).toThrow();
                expect(() =>
                    ValidateExtensionBrandProfile({ ...baseProfile, OptionalHostPermissions: [badPattern] })
                ).toThrow();
                expect(() =>
                    ValidateExtensionBrandProfile({
                        ...baseProfile,
                        ExternallyConnectableMatches: [badPattern],
                    })
                ).toThrow();
                expect(() =>
                    builder.BuildManifestForBrowser(
                        { ...baseProfile, HostPermissions: [badPattern] },
                        'chrome'
                    )
                ).toThrow();
                expect(() =>
                    builder.BuildManifestForBrowser(
                        { ...baseProfile, ExternallyConnectableMatches: [badPattern] },
                        'chrome'
                    )
                ).toThrow();
            }

            // Single-label wildcard https://*.com/* is rejected in ExternallyConnectableMatches
            expect(() =>
                ValidateExtensionBrandProfile({
                    ...baseProfile,
                    ExternallyConnectableMatches: ['https://*.com/*'],
                })
            ).toThrow(/single-label wildcard/i);
            expect(() =>
                builder.BuildManifestForBrowser(
                    {
                        ...baseProfile,
                        DistributionFlavor: 'enterprise-mdm',
                        ExternallyConnectableMatches: ['https://*.com/*'],
                    },
                    'chrome'
                )
            ).toThrow(/single-label wildcard/i);

            // In public-cws HostPermissions, https://*.com/* is treated as broad and moved out of host_permissions + content_scripts
            const tldHostManifest = builder.BuildManifestForBrowser(
                {
                    ...baseProfile,
                    HostPermissions: ['https://portal.example.com/*', 'https://*.com/*'],
                },
                'chrome'
            );
            expect(tldHostManifest.host_permissions).toEqual(['https://portal.example.com/*']);
            expect(tldHostManifest.content_scripts[0]?.matches).toEqual(['https://portal.example.com/*']);
            expect(tldHostManifest.optional_host_permissions).toEqual([
                'https://*.linkedin.com/*',
                'https://*/*',
            ]);
        });

        it('embeds DEFAULT_PORTAL_URL/DEFAULT_SERVER_URL and uses -200 localhost port offset + mj_local_auth_token fallback in generated content-script.js', () => {
            const builder = new ExtensionBrandBuilder();
            const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-ext-local-auth-'));
            try {
                const res = builder.BuildBrandedExtension({
                    BrandSource: {
                        BrandSlug: 'more-cheese-test',
                        BrandName: 'More Cheese Agent',
                        ShortName: 'More Cheese',
                        Version: '6.3.0',
                        Description: 'Local dev smoke test brand',
                        AssistantDisplayName: 'More Cheese Agent',
                        PortalDisplayName: 'More Cheese Explorer',
                        PlatformDisplayName: 'MemberJunction',
                        Tagline: 'Context-aware browser companion',
                        DefaultServerUrl: 'http://localhost:4085/graphql',
                        DefaultPortalUrl: 'http://localhost:4285',
                        DefaultControlBackend: 'content-script',
                        IncludeDebuggerPermission: false,
                        Icons: {
                            Icon16: 'icons/icon-16.png',
                            Icon32: 'icons/icon-32.png',
                            Icon48: 'icons/icon-48.png',
                            Icon128: 'icons/icon-128.png',
                        },
                        HostPermissions: ['<all_urls>'],
                        ExternallyConnectableMatches: ['http://localhost:4285/*', 'http://127.0.0.1:4285/*'],
                        BlockedDomains: [],
                        ThemeSeeds: { primary: '#264FAF', accent: '#F59E0B' },
                    },
                    OutputRootDir: outRoot,
                    TargetBrowser: 'chrome',
                    CreateZipArchive: false,
                });
                const cs = fs.readFileSync(path.join(res.UnpackedDir, 'content-script.js'), 'utf8');
                expect(cs).toContain('const DEFAULT_PORTAL_URL = "http://localhost:4285";');
                expect(cs).toContain('const DEFAULT_SERVER_URL = "http://localhost:4085/graphql";');
                expect(cs).toContain("String(portNum - 200) + '/graphql'");
                expect(cs).not.toContain('portNum - 100');
                expect(cs).toContain('mj_local_dev_token');
                expect(cs).toContain('mj_local_auth_token');
            } finally {
                fs.rmSync(outRoot, { recursive: true, force: true });
            }
        });
    });
});
