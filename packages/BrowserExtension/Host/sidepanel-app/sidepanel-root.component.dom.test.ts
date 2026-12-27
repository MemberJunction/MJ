import '@angular/compiler';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import type { GraphQLDataProvider, GraphQLProviderConfigData } from '@memberjunction/graphql-dataprovider';

interface MockGraphQLProviderShape {
    sessionId: string;
    CurrentUser: UserInfo;
    Entities: [];
}

function createMockGraphQLProvider(
    sessionId: string,
    id: string,
    name: string,
    email: string
): GraphQLDataProvider {
    const mock: MockGraphQLProviderShape = {
        sessionId,
        CurrentUser: new UserInfo(null, { ID: id, Name: name, Email: email, IsActive: true }),
        Entities: [],
    };
    return mock as Partial<GraphQLDataProvider> as GraphQLDataProvider;
}

const graphqlTestMocks = vi.hoisted(() => ({
    setupClientOverride: null as
        | ((config: GraphQLProviderConfigData) => Promise<GraphQLDataProvider>)
        | null,
}));

vi.mock('@memberjunction/graphql-dataprovider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/graphql-dataprovider')>();
    return {
        ...actual,
        SetupGraphQLClient: async (config: Parameters<typeof actual.SetupGraphQLClient>[0]) => {
            if (graphqlTestMocks.setupClientOverride) {
                return (await graphqlTestMocks.setupClientOverride(config)) as Awaited<
                    ReturnType<typeof actual.SetupGraphQLClient>
                >;
            }
            return actual.SetupGraphQLClient(config);
        },
    };
});
import { BrowserContextEngine, DomainPolicyPreferencesStore, type BrowserPageStateSnapshot, type ExtensionBrandProfile } from '@memberjunction/browser-extension-core';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { RealtimeSessionService } from '@memberjunction/ng-conversations';
import { ExtensionSidePanelRootComponent, ExtractHostSessionInMainWorld } from './sidepanel-root.component.js';
import { ExtensionSidePanelController } from '../src/sidepanel-bootstrap.js';

const SIDEPANEL_ROOT_PATH = path.resolve(
    __dirname,
    './sidepanel-root.component.ts'
);

const WHITE_LABEL_PROFILE: ExtensionBrandProfile = {
    BrandSlug: 'acme-assist',
    BrandName: 'Acme Companion',
    ShortName: 'Acme',
    Version: '3.2.0',
    Description: 'White-label enterprise extension',
    AssistantDisplayName: 'Acme Guide',
    PortalDisplayName: 'Acme Portal',
    PlatformDisplayName: 'Acme Cloud',
    HeaderLogoUrl: 'https://cdn.acme.example.com/mark.svg',
    Tagline: 'Enterprise Workflows',
    DefaultServerUrl: 'https://api.acme.example.com/graphql',
    DefaultAuthProvider: 'msal',
    UseChromeIdentityRedirect: true,
    OAuthProviders: [
        {
            Type: 'msal',
            DisplayName: 'Acme Entra ID',
            ClientId: '11111111-2222-3333-4444-555555555555',
            Authority: 'https://login.microsoftonline.com/common',
            Scopes: ['openid', 'profile'],
        },
    ],
    RunPrivacyMode: 'EphemeralPayload',
    DefaultControlBackend: 'content-script',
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

describe('Side Panel Root DOM, OAuth, MDM & Brandability Verification', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="mj-extension-sidepanel-root"></div>`;
        document.head.innerHTML = '';
    });

    it('mounts ExtensionSidePanelController into DOM with --mj-* theme tokens and enforces MDM policy', () => {
        const controller = new ExtensionSidePanelController(WHITE_LABEL_PROFILE);
        controller.ApplyManagedPolicy({
            LockedServerUrl: 'https://mdm.acme.example.com/graphql',
            LockedSupportPermissionCeiling: 'SeeOnly',
            LockedExposureCeiling: 'state',
            TenantOrganizationID: 'tenant-acme-99',
        });

        const theme = controller.Mount(document);
        expect(theme.BrandSlug).toBe('acme-assist');
        expect(theme.StylesheetCss).toContain('--mj-brand-primary');

        const rootEl = document.getElementById('mj-extension-sidepanel-root');
        expect(rootEl?.getAttribute('data-brand-slug')).toBe('acme-assist');
        expect(rootEl?.getAttribute('data-assistant-name')).toBe('Acme Guide');
        expect(rootEl?.querySelector('.mj-sidepanel-assistant-name')?.textContent).toBe('Acme Guide');
        expect(rootEl?.querySelector('.mj-sidepanel-tagline')?.textContent).toBe('Enterprise Workflows');
    });

    it('verifies sidepanel-root.component.ts strips hardcoded dev OAuth, uses --mj-* tokens, parameterizes PortalDisplayName/PlatformDisplayName, and wires MDM + Permission Ladder + PreActSupervisorHook', () => {
        const source = fs.readFileSync(SIDEPANEL_ROOT_PATH, 'utf8');

        // REQ-2.1.1: Zero hardcoded dev OAuth/URLs; typed BrandProfile.OAuthProviders + chrome.identity.getRedirectURL() + /auth/providers discovery
        expect(source).not.toContain('bluecypress-dev.us.auth0.com');
        expect(source).not.toContain('DEFAULT_OAUTH_CONFIG');
        expect(source).not.toContain('http://localhost:4200');
        expect(source).toContain('UseChromeIdentityRedirect');
        expect(source).toContain('getRedirectURL');
        expect(source).toContain('/auth/providers');
        expect(source).toContain('EffectiveOAuthProviders');
        expect(source).toContain('AdditionalDiscoveredProviders');
        expect(source).toContain('data-discovered-provider');

        // REQ-2.1.3 & REQ-2.1.4: HeaderLogoUrl inside .mj-brand-mark, --mj-* CSS tokens only, parameterized display names, UserInfoEngine persistence
        expect(source).toContain('.mj-brand-mark');
        expect(source).toContain('HeaderLogoUrl');
        expect(source).toContain('PortalDisplayName');
        expect(source).toContain('PlatformDisplayName');
        expect(source).toContain('DomainPolicyPreferencesStore');

        // Template & style sections must have zero raw hex/rgba color literals
        const styleMatch = source.match(/styles:\s*\[\s*`([\s\S]*?)`[\s,]*\]/);
        const styleBlock = styleMatch?.[1] ?? '';
        expect(styleBlock.length).toBeGreaterThan(200);
        expect(styleBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(styleBlock).not.toMatch(/\brgba?\s*\(/i);

        // REQ-2.1.5, REQ-2.1.6, REQ-2.1.7: MDM precedence, SupportPermissionLadder, PreActSupervisorHook, EphemeralPayload
        expect(source).toContain('chrome.storage.managed');
        expect(source).toContain('ResolveManagedServerUrlPolicy');
        expect(source).toContain('LockedSupportPermissionCeiling');
        expect(source).toContain('LockedExposureCeiling');
        expect(source).toContain('SupportPermissionLadder');
        expect(source).toContain('SetPreActSupervisorHook');
        expect(source).toContain('RunPrivacyMode');
        expect(source).toContain("'EphemeralPayload'");

        // CR-7: Zero unparameterized abbreviated 'MJ' UI badge or fallback strings
        expect(source).not.toContain('✓ MJ Linked');
        expect(source).not.toContain("'MJ Open App'");
        expect(source).not.toContain('in MJ`');
        expect(source).not.toContain("'MJ Live'");
        expect(source).not.toContain("'MJ User'");
    });

    it('aborts in-flight ScanActiveTab when ExposureMode pauses to none or OnSignOut runs mid-await', async () => {
        const injector = Injector.create({
            providers: [
                {
                    provide: ChangeDetectorRef,
                    useValue: {
                        markForCheck: vi.fn(),
                        detectChanges: vi.fn(),
                        detach: vi.fn(),
                        checkNoChanges: vi.fn(),
                        reattach: vi.fn(),
                    },
                },
                {
                    provide: RealtimeSessionService,
                    useValue: { UpdateAppContext: vi.fn() },
                },
                {
                    provide: AgentClientService,
                    useValue: { StopSession: vi.fn() },
                },
            ],
        });

        const globalObj = globalThis as Record<string, unknown>;
        const prevChrome = globalObj['chrome'];
        let resolveSendMessage!: (snap: BrowserPageStateSnapshot) => void;
        const pendingSnap = new Promise<BrowserPageStateSnapshot>((resolve) => {
            resolveSendMessage = resolve;
        });

        globalObj['chrome'] = {
            tabs: {
                query: vi.fn(async () => [{ id: 10, url: 'https://sensitive.example.com/secret', active: true }]),
                sendMessage: vi.fn(() => pendingSnap),
            },
            storage: {
                local: {
                    remove: vi.fn(),
                },
            },
        };

        try {
            const component = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
            component.ExposureMode = 'state';

            const scanPromise = component.ScanActiveTab();

            // Yield microtasks so sendToActiveTab advances to tabs.sendMessage await
            await Promise.resolve();
            await Promise.resolve();

            const select = document.createElement('select');
            const opt = document.createElement('option');
            opt.value = 'none';
            select.appendChild(opt);
            select.value = 'none';
            let changeEvent!: Event;
            select.addEventListener('change', (ev) => {
                changeEvent = ev;
            });
            select.dispatchEvent(new Event('change'));

            // Transition ExposureMode to 'none' while ScanActiveTab is in-flight
            component.OnExposureChange(changeEvent);
            expect(component.ExposureMode).toBe('none');
            expect(component.PageSnapshot).toBeNull();

            resolveSendMessage({
                Url: 'https://sensitive.example.com/secret',
                Title: 'Sensitive Secret Page',
                Hostname: 'sensitive.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Confidential content',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });

            await scanPromise;
            expect(component.PageSnapshot).toBeNull();
            expect(component.PageDossier).toBeNull();
            expect(component.AgentAppContext.Capabilities?.Tools).toEqual([]);
        } finally {
            if (prevChrome === undefined) {
                delete globalObj['chrome'];
            } else {
                globalObj['chrome'] = prevChrome;
            }
        }
    });

    it('aborts in-flight ScanActiveTab when MDM LockedExposureCeiling=none or OnSignOut fires mid-await', async () => {
        const injector = Injector.create({
            providers: [
                {
                    provide: ChangeDetectorRef,
                    useValue: {
                        markForCheck: vi.fn(),
                        detectChanges: vi.fn(),
                        detach: vi.fn(),
                        checkNoChanges: vi.fn(),
                        reattach: vi.fn(),
                    },
                },
                {
                    provide: RealtimeSessionService,
                    useValue: { UpdateAppContext: vi.fn() },
                },
                {
                    provide: AgentClientService,
                    useValue: { StopSession: vi.fn() },
                },
            ],
        });

        const globalObj = globalThis as Record<string, unknown>;
        const prevChrome = globalObj['chrome'];
        let resolveSendMessage!: (snap: BrowserPageStateSnapshot) => void;

        globalObj['chrome'] = {
            tabs: {
                query: vi.fn(async () => [{ id: 11, url: 'https://mdm-locked.example.com/app', active: true }]),
                sendMessage: vi.fn(
                    () =>
                        new Promise<BrowserPageStateSnapshot>((resolve) => {
                            resolveSendMessage = resolve;
                        })
                ),
            },
            storage: {
                local: { remove: vi.fn() },
                managed: {
                    get: vi.fn((_keys: null, cb: (items: Record<string, unknown>) => void) => {
                        cb({ LockedExposureCeiling: 'none', LockedSupportPermissionCeiling: 'Disabled' });
                    }),
                },
            },
        };

        try {
            const component = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
            component.ExposureMode = 'state';

            // Case A: MDM policy locks exposure to 'none' while ScanActiveTab is awaiting active tab
            const scanPromise = component.ScanActiveTab();
            await Promise.resolve();
            await Promise.resolve();

            component.ManagedPolicy = { LockedExposureCeiling: 'none', LockedSupportPermissionCeiling: 'Disabled' };
            Reflect.apply(Reflect.get(component, 'applyMdmPolicyPrecedence') as () => void, component, []);

            resolveSendMessage({
                Url: 'https://mdm-locked.example.com/app',
                Title: 'MDM Locked Page',
                Hostname: 'mdm-locked.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Should never be stored after MDM lock',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });

            await scanPromise;
            expect(component.ExposureMode).toBe('none');
            expect(component.PageSnapshot).toBeNull();
            expect(component.PageDossier).toBeNull();

            // Case B: OnSignOut fires while ScanActiveTab is awaiting active tab -> stale pre-signout snapshot rejected
            component.ManagedPolicy = null;
            component.ExposureCeiling = null;
            component.ExposureMode = 'state';
            component.SupportPermissionCeiling = null;
            component.SupportPermissionLevel = 'ActSupervised';
            component.IsSignedIn = true;

            let resolvePreSignOut!: (snap: BrowserPageStateSnapshot) => void;
            let resolvePostSignOut!: (snap: BrowserPageStateSnapshot) => void;
            let callCount = 0;
            (globalObj['chrome'] as { tabs: { sendMessage: () => Promise<BrowserPageStateSnapshot> } }).tabs.sendMessage =
                vi.fn(() => {
                    callCount += 1;
                    return new Promise<BrowserPageStateSnapshot>((resolve) => {
                        if (callCount === 1) {
                            resolvePreSignOut = resolve;
                        } else {
                            resolvePostSignOut = resolve;
                        }
                    });
                });

            const preSignOutScan = component.ScanActiveTab();
            await Promise.resolve();
            await Promise.resolve();

            component.OnSignOut();
            await Promise.resolve();
            await Promise.resolve();

            resolvePreSignOut({
                Url: 'https://stale-presignout.example.com/',
                Title: 'Stale Pre-Signout',
                Hostname: 'stale-presignout.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Stale pre-signout',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });
            await preSignOutScan;

            expect(component.PageSnapshot).toBeNull();

            resolvePostSignOut({
                Url: 'https://fresh-postsignout.example.com/',
                Title: 'Fresh Post-Signout',
                Hostname: 'fresh-postsignout.example.com',
                ViewportWidth: 1280,
                ViewportHeight: 720,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Fresh post-signout',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });
            await Promise.resolve();
            await Promise.resolve();
        } finally {
            if (prevChrome === undefined) {
                delete globalObj['chrome'];
            } else {
                globalObj['chrome'] = prevChrome;
            }
        }
    });

    it('enforces declaration-level JSDoc on every exported interface and type in sidepanel-app declarations', () => {
        const declFiles = [
            path.resolve(__dirname, './chrome-extension-ambient.d.ts'),
            path.resolve(__dirname, './chrome-extension-types.ts'),
        ];
        for (const filePath of declFiles) {
            const content = fs.readFileSync(filePath, 'utf8');
            const matches = Array.from(content.matchAll(/export (?:interface|type) ([A-Za-z0-9_]+)/g));
            expect(matches.length).toBeGreaterThan(0);
            for (const m of matches) {
                const idx = m.index ?? 0;
                const preceding = content.slice(Math.max(0, idx - 400), idx);
                expect(
                    /\/\*\*[\s\S]*?\*\/\s*$/.test(preceding),
                    `Missing declaration-level JSDoc on ${m[1]} in ${path.basename(filePath)}`
                ).toBe(true);
            }
        }
    });

    it('discovers the MJAPI public provider catalog', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    providers: [
                        {
                            name: 'Contoso',
                            driverClass: 'msal',
                            displayName: 'Contoso Login',
                            sequence: 1,
                            isDefault: true,
                            clientId: 'sample',
                        },
                    ],
                }),
            }))
        );
        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.DiscoveredProviders).toHaveLength(1);
            expect(panel.DiscoveredProviders[0].Type).toBe('msal');
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('suppresses automatic perception when only support permission is Disabled', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.ManagedPolicy = { LockedSupportPermissionCeiling: 'Disabled' };
        Reflect.apply(Reflect.get(panel, 'applyMdmPolicyPrecedence') as () => void, panel, []);
        const read = vi.fn(async () => null);
        vi.stubGlobal('chrome', {
            tabs: { query: async () => [{ id: 1, url: 'https://example.com/' }], sendMessage: read },
        });
        try {
            await panel.ScanActiveTab();
            expect(read).not.toHaveBeenCalled();
            expect(panel.AgentAppContext.Capabilities?.Tools).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('persists resume against the paused domain', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const snap: BrowserPageStateSnapshot = {
            Url: 'https://example.com/',
            Hostname: 'example.com',
            Title: 'Example',
            ViewportWidth: 800,
            ViewportHeight: 600,
            InteractiveElements: [],
            VisibleTextExcerpt: '',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        vi.stubGlobal('chrome', {
            tabs: { query: async () => [{ id: 1, url: snap.Url }], sendMessage: async () => snap },
        });
        const change = (value: string) => {
            const input = document.createElement('input');
            input.value = value;
            input.onchange = (event) => panel.OnExposureChange(event);
            input.dispatchEvent(new Event('change'));
        };
        try {
            await panel.ScanActiveTab();
            change('none');
            change('state');
            await panel.ScanActiveTab();
            expect(panel.ExposureMode).toBe('state');
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('ignores stale out-of-order OAuth discovery responses and clears catalog on server change or failed rediscovery (ADV-7)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        let resolveServerA!: (val: { ok: boolean; json: () => Promise<unknown> }) => void;
        let resolveServerB!: (val: { ok: boolean; json: () => Promise<unknown> }) => void;
        vi.stubGlobal(
            'fetch',
            vi.fn((url: string) => {
                if (url.startsWith('https://server-a.example.com')) {
                    return new Promise((resolve) => {
                        resolveServerA = resolve;
                    });
                }
                if (url.startsWith('https://server-b.example.com')) {
                    return new Promise((resolve) => {
                        resolveServerB = resolve;
                    });
                }
                return Promise.resolve({ ok: false, json: async () => ({}) });
            })
        );

        try {
            panel.ConnectedServerUrl = 'https://server-a.example.com/graphql';
            const reqA = panel.OnDiscoverAuthProviders();

            // Switch server to B via input and trigger discovery B
            const input = document.createElement('input');
            input.value = 'https://server-b.example.com/graphql';
            let inputEvent!: Event;
            input.addEventListener('input', (ev) => {
                inputEvent = ev;
            });
            input.dispatchEvent(new Event('input'));
            panel.OnServerUrlInput(inputEvent);
            const reqB = panel.OnDiscoverAuthProviders();

            // Server B resolves first, then stale Server A resolves later
            resolveServerB({
                ok: true,
                json: async () => ({
                    providers: [
                        {
                            name: 'Server B Okta',
                            driverClass: 'okta',
                            displayName: 'Okta B',
                            sequence: 1,
                            isDefault: true,
                            clientId: 'okta-b',
                            issuer: 'https://b.okta.com',
                        },
                    ],
                }),
            });
            await reqB;
            expect(panel.DiscoveredProviders).toHaveLength(1);
            expect(panel.DiscoveredProviders[0].Name).toBe('Server B Okta');

            resolveServerA({
                ok: true,
                json: async () => ({
                    providers: [
                        {
                            name: 'Server A MSAL',
                            driverClass: 'msal',
                            displayName: 'MSAL A',
                            sequence: 1,
                            isDefault: true,
                            clientId: 'msal-a',
                        },
                    ],
                }),
            });
            await reqA;

            // Catalog must still hold Server B's providers, never overwritten by stale Server A
            expect(panel.ConnectedServerUrl).toBe('https://server-b.example.com/graphql');
            expect(panel.DiscoveredProviders).toHaveLength(1);
            expect(panel.DiscoveredProviders[0].Name).toBe('Server B Okta');

            // Failed rediscovery after MDM lock to Server C clears stale Server B entries
            panel.ManagedPolicy = { LockedServerUrl: 'https://server-c.example.com/graphql' };
            Reflect.apply(Reflect.get(panel, 'applyMdmPolicyPrecedence') as () => void, panel, []);
            expect(panel.DiscoveredProviders).toEqual([]);
            await panel.OnDiscoverAuthProviders();
            expect(panel.DiscoveredProviders).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('preserves Issuer on configured BrandProfile.OAuthProviders through schema validation and OAuth launch (ADV-8)', async () => {
        const { ValidateBrandProfileSchema } = await import('@memberjunction/browser-extension-core');
        const validated = ValidateBrandProfileSchema({
            ...WHITE_LABEL_PROFILE,
            UseChromeIdentityRedirect: false,
            OAuthProviders: [
                {
                    Type: 'auth0',
                    DisplayName: 'Issuer Auth0',
                    ClientId: 'auth0-cid-1',
                    Issuer: 'https://issuer-tenant.us.auth0.com/',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
                {
                    Type: 'msal',
                    DisplayName: 'Issuer MSAL',
                    ClientId: 'msal-cid-1',
                    Issuer: 'https://login.microsoftonline.com/tenant-xyz/v2.0',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
                {
                    Type: 'custom-oidc',
                    DisplayName: 'Issuer OIDC',
                    ClientId: 'oidc-cid-1',
                    Issuer: 'https://sso.acme.example.com',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
            ],
        });

        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = validated;

        const openedUrls: string[] = [];
        vi.stubGlobal('chrome', {
            windows: {
                create: vi.fn(async (opts: { url: string }) => {
                    openedUrls.push(opts.url);
                    return { id: 10 };
                }),
            },
        });

        try {
            panel.OnLaunchOAuthProvider(validated.OAuthProviders![0]);
            await vi.waitFor(() => expect(openedUrls.length).toBe(1));
            expect(openedUrls[0]).toContain('https://issuer-tenant.us.auth0.com/authorize');

            panel.OnLaunchOAuthProvider(validated.OAuthProviders![1]);
            await vi.waitFor(() => expect(openedUrls.length).toBe(2));
            expect(openedUrls[1]).toContain('https://login.microsoftonline.com/tenant-xyz/oauth2/v2.0/authorize');

            panel.OnLaunchOAuthProvider(validated.OAuthProviders![2]);
            await vi.waitFor(() => expect(openedUrls.length).toBe(3));
            expect(openedUrls[2]).toContain('https://sso.acme.example.com/oauth2/v1/authorize');
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('clears prior perception on Disabled support permission and restores when permission returns (ADV-3)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const snap: BrowserPageStateSnapshot = {
            Url: 'https://portal.example.com/accounts',
            Hostname: 'portal.example.com',
            Title: 'Portal Accounts',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Account overview content',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const sendMessage = vi.fn(async () => snap);
        vi.stubGlobal('chrome', {
            tabs: { query: async () => [{ id: 7, url: snap.Url }], sendMessage },
        });
        try {
            await panel.ScanActiveTab();
            expect(panel.PageSnapshot?.Url).toBe(snap.Url);
            expect(panel.AgentAppContext.AdditionalContext?.['VisiblePageExcerpt']).toContain('Account overview');
            expect(panel.AgentAppContext.Capabilities?.Tools?.length).toBe(5);

            // Enforce only SupportPermissionCeiling = Disabled (ExposureMode stays 'state')
            panel.ManagedPolicy = { LockedSupportPermissionCeiling: 'Disabled' };
            Reflect.apply(Reflect.get(panel, 'applyMdmPolicyPrecedence') as () => void, panel, []);
            expect(panel.ExposureMode).toBe('state');
            expect(panel.SupportPermissionLevel).toBe('Disabled');
            expect(panel.PageSnapshot).toBeNull();
            expect(panel.PageDossier).toBeNull();
            expect(panel.ActiveTabUrl).toBe('');
            expect(panel.AgentAppContext.AdditionalContext?.['VisiblePageExcerpt']).toBeUndefined();
            expect(panel.AgentAppContext.AdditionalContext?.['ActiveBrowserTab']).toBeUndefined();
            expect(panel.AgentAppContext.Capabilities?.Tools).toEqual([]);

            // Restore support permission ceiling -> perception resumes cleanly
            panel.ManagedPolicy = { LockedSupportPermissionCeiling: 'SeeOnly' };
            Reflect.apply(Reflect.get(panel, 'applyMdmPolicyPrecedence') as () => void, panel, []);
            await panel.ScanActiveTab();
            expect(panel.SupportPermissionLevel).toBe('SeeOnly');
            expect(panel.PageSnapshot?.Url).toBe(snap.Url);
            expect(panel.AgentAppContext.Capabilities?.Tools?.length).toBe(5);
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('prevents outdated tab queries from overwriting ActiveTabId and clears stale state on unavailable tabs (ADV-6)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const tab1Snap: BrowserPageStateSnapshot = {
            Url: 'https://tab1.example.com/',
            Hostname: 'tab1.example.com',
            Title: 'Tab 1',
            ViewportWidth: 800,
            ViewportHeight: 600,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Tab 1 excerpt',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const tab2Snap: BrowserPageStateSnapshot = {
            ...tab1Snap,
            Url: 'https://tab2.example.com/',
            Hostname: 'tab2.example.com',
            Title: 'Tab 2',
            VisibleTextExcerpt: 'Tab 2 excerpt',
        };

        let resolveTab1Query!: (tabs: Array<{ id: number; url: string }>) => void;
        let queryCall = 0;
        let currentMode: 'reversed' | 'unavailable' = 'reversed';

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(() => {
                    if (currentMode === 'unavailable') {
                        return Promise.resolve([]);
                    }
                    queryCall += 1;
                    if (queryCall === 1) {
                        return new Promise<Array<{ id: number; url: string }>>((resolve) => {
                            resolveTab1Query = resolve;
                        });
                    }
                    return Promise.resolve([{ id: 2, url: tab2Snap.Url }]);
                }),
                sendMessage: vi.fn(async (tabId: number) => (tabId === 1 ? tab1Snap : tab2Snap)),
            },
        });

        try {
            // Start Scan 1 (tabs.query pends on tab 1), then start & finish Scan 2 (tab 2)
            const scan1 = panel.ScanActiveTab();
            await Promise.resolve();
            const scan2 = panel.ScanActiveTab();
            await scan2;

            expect(panel.ActiveTabId).toBe(2);
            expect(panel.PageSnapshot?.Url).toBe(tab2Snap.Url);

            // Now resolve older Scan 1 query for tab 1 -> ActiveTabId and PageSnapshot MUST remain on tab 2
            resolveTab1Query([{ id: 1, url: tab1Snap.Url }]);
            await scan1;

            expect(panel.ActiveTabId).toBe(2);
            expect(panel.PageSnapshot?.Url).toBe(tab2Snap.Url);
            expect(panel.ActiveHostLabel).toBe('tab2.example.com');

            // Switch to unavailable tab (no http/https tab / null snapshot) -> clears obsolete state
            currentMode = 'unavailable';
            await panel.ScanActiveTab();

            expect(panel.ActiveTabId).toBeNull();
            expect(panel.PageSnapshot).toBeNull();
            expect(panel.PageDossier).toBeNull();
            expect(panel.ActiveTabUrl).toBe('');
            expect(panel.ActiveHostLabel).toBe('Ready');
            expect(panel.AgentAppContext.AdditionalContext?.['ActiveBrowserTab']).toBeUndefined();
            expect(panel.AgentAppContext.AdditionalContext?.['ExtractedPageSignals']).toBeUndefined();
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('hydrates and clears RunPrivacyMode from mj_ext_handoff_session on bootstrap, storage updates, and sign-out (ADV-9)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...panel.BrandProfile,
            ExternallyConnectableMatches: ['https://portal.handoff.example.com/*'],
        };

        const storageListeners: Array<
            (changes: Record<string, { newValue?: object; oldValue?: object }>, areaName: string) => void
        > = [];
        const removedKeys: string[] = [];

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => []),
            },
            storage: {
                onChanged: {
                    addListener: vi.fn((cb) => storageListeners.push(cb)),
                },
                local: {
                    get: vi.fn(
                        (
                            _keys: string[],
                            cb: (items: Record<string, object>) => void
                        ) => {
                            cb({
                                mj_ext_handoff_session: {
                                    SessionID: 'handoff-1',
                                    ConversationID: 'conv-handoff-1',
                                    Origin: 'https://portal.handoff.example.com',
                                    RunPrivacyMode: 'Standard',
                                },
                            });
                        }
                    ),
                    remove: vi.fn((keys: string | string[]) => {
                        if (Array.isArray(keys)) {
                            removedKeys.push(...keys);
                        } else {
                            removedKeys.push(keys);
                        }
                    }),
                },
            },
        });

        try {
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            await (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);

            const channel = Reflect.get(panel, 'browserChannel') as { GetRunPrivacyMode: () => string };
            expect(panel.RunPrivacyMode).toBe('Standard');
            expect(channel.GetRunPrivacyMode()).toBe('Standard');
            expect(panel.ActiveConversationId).toBe('conv-handoff-1');
            expect(panel.ExplorerOrigin).toBe('https://portal.handoff.example.com');

            // Local storage update flips RunPrivacyMode to EphemeralPayload live
            expect(storageListeners.length).toBeGreaterThan(0);
            storageListeners[0](
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            Origin: 'https://portal.handoff.example.com',
                            RunPrivacyMode: 'EphemeralPayload',
                        },
                    },
                },
                'local'
            );
            await Promise.resolve();
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');
            expect(channel.GetRunPrivacyMode()).toBe('EphemeralPayload');

            // Sign-out removes both mj_ext_auth_session and mj_ext_handoff_session and resets RunPrivacyMode
            panel.RunPrivacyMode = 'Standard';
            panel.OnSignOut();
            expect(removedKeys).toContain('mj_ext_auth_session');
            expect(removedKeys).toContain('mj_ext_handoff_session');
            expect(panel.RunPrivacyMode).toBe(panel.BrandProfile.RunPrivacyMode ?? 'EphemeralPayload');
        } finally {
            vi.unstubAllGlobals();
            panel.ngOnDestroy();
        }
    });

    it('discards pending context when support becomes Disabled', async () => {
        const engine = BrowserContextEngine.Instance;
        const rules = [...engine.GetContextRules()];
        try {
            engine.Configure({ ContextRules: [] });
            const controller = new ExtensionSidePanelController(WHITE_LABEL_PROFILE);
            const pending = controller.RefreshPageContext({
                Url: 'https://example.org/',
                Hostname: 'example.org',
                Title: 'Example',
                ViewportWidth: 800,
                ViewportHeight: 600,
                InteractiveElements: [],
                VisibleTextExcerpt: 'private',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });
            controller.ApplyManagedPolicy({ LockedSupportPermissionCeiling: 'Disabled' });
            expect(await pending).toBeNull();
            expect(controller.LatestBraidedContext).toBeNull();

            // Also verify SetExposure('none') and SetSupportPermissionLevel('Disabled') discard pending context
            const controller2 = new ExtensionSidePanelController(WHITE_LABEL_PROFILE);
            const pendingExposure = controller2.RefreshPageContext({
                Url: 'https://example.org/exposure',
                Hostname: 'example.org',
                Title: 'Example Exposure',
                ViewportWidth: 800,
                ViewportHeight: 600,
                InteractiveElements: [],
                VisibleTextExcerpt: 'private-exposure',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            });
            controller2.SetExposure('none');
            expect(await pendingExposure).toBeNull();
            expect(controller2.LatestBraidedContext).toBeNull();
        } finally {
            engine.Configure({ ContextRules: rules });
        }
    });

    it('preserves disabled support on the previous domain after a tab switch', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let active = 1;
        const snap = (id: number): BrowserPageStateSnapshot => ({
            Url: `https://tab${id}.example.org/`,
            Hostname: `tab${id}.example.org`,
            Title: 'Example',
            ViewportWidth: 800,
            ViewportHeight: 600,
            InteractiveElements: [],
            VisibleTextExcerpt: '',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: active, url: snap(active).Url }],
                sendMessage: async (id: number) => snap(id),
            },
        });
        const change = (value: string) => {
            const input = document.createElement('input');
            input.value = value;
            input.onchange = (event) => panel.OnSupportPermissionChange(event);
            input.dispatchEvent(new Event('change'));
        };
        try {
            await panel.ScanActiveTab();
            change('Disabled');
            active = 2;
            await panel.ScanActiveTab();
            change('ActSupervised');
            await panel.ScanActiveTab();
            expect(
                DomainPolicyPreferencesStore.Instance.GetDomainPolicy('tab1.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel
            ).toBe('Disabled');
            expect(
                DomainPolicyPreferencesStore.Instance.GetDomainPolicy('tab2.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel
            ).toBe('ActSupervised');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves paused exposure on the previous domain after a tab switch (ADV-12)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let active = 1;
        const snap = (id: number): BrowserPageStateSnapshot => ({
            Url: `https://exp-tab${id}.example.org/`,
            Hostname: `exp-tab${id}.example.org`,
            Title: 'Example',
            ViewportWidth: 800,
            ViewportHeight: 600,
            InteractiveElements: [],
            VisibleTextExcerpt: '',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: active, url: snap(active).Url }],
                sendMessage: async (id: number) => snap(id),
            },
        });
        const changeExposure = (value: string) => {
            const input = document.createElement('input');
            input.value = value;
            input.onchange = (event) => panel.OnExposureChange(event);
            input.dispatchEvent(new Event('change'));
        };
        try {
            await panel.ScanActiveTab();
            changeExposure('none');
            active = 2;
            await panel.ScanActiveTab();
            changeExposure('state');
            await panel.ScanActiveTab();
            expect(
                DomainPolicyPreferencesStore.Instance.GetDomainPolicy('exp-tab1.example.org', panel.Provider, panel.CurrentUser)?.Exposure
            ).toBe('none');
            expect(
                DomainPolicyPreferencesStore.Instance.GetDomainPolicy('exp-tab2.example.org', panel.Provider, panel.CurrentUser)?.Exposure
            ).toBe('state');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('rejects out-of-order GetPageContext reads and clears stale snapshot & channel state on null response via LocalBrowserChannel.ApplyVerb (ADV-6)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);
        const channel = Reflect.get(panel, 'browserChannel') as {
            ApplyVerb: (verb: string, args: Record<string, unknown>, actor: 'user' | 'agent') => Promise<{ Success: boolean; ErrorCode?: string; Result?: Record<string, unknown> }>;
            GetLastPageState: () => BrowserPageStateSnapshot | null;
        };

        const tab1Snap: BrowserPageStateSnapshot = {
            Url: 'https://verb-tab1.example.org/orders',
            Hostname: 'verb-tab1.example.org',
            Title: 'Verb Tab 1',
            ViewportWidth: 1024,
            ViewportHeight: 768,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Tab 1 secret content',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const tab2Snap: BrowserPageStateSnapshot = {
            ...tab1Snap,
            Url: 'https://verb-tab2.example.org/home',
            Hostname: 'verb-tab2.example.org',
            Title: 'Verb Tab 2',
            VisibleTextExcerpt: 'Tab 2 current content',
        };

        const resolvers = new Map<number, (snap: BrowserPageStateSnapshot | null) => void>();
        let currentTab = 1;
        let unavailableMode = false;

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => {
                    if (unavailableMode) {
                        return [];
                    }
                    return currentTab === 1
                        ? [{ id: 101, url: tab1Snap.Url }]
                        : [{ id: 102, url: tab2Snap.Url }];
                }),
                sendMessage: vi.fn((tabId: number) => {
                    if (unavailableMode) {
                        return Promise.resolve(null);
                    }
                    if (tabId === 101) {
                        return new Promise<BrowserPageStateSnapshot | null>((resolve) => {
                            resolvers.set(101, resolve);
                        });
                    }
                    return Promise.resolve(tab2Snap);
                }),
            },
        });

        try {
            // Start two concurrent GetPageContext verbs; tab 2 starts second and resolves first
            const verb1 = channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            await vi.waitFor(() => expect(resolvers.has(101)).toBe(true));
            currentTab = 2;
            const verb2 = channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');

            const res2 = await verb2;
            expect(res2.Success).toBe(true);
            expect(panel.ActiveTabId).toBe(102);
            expect(panel.PageSnapshot?.Url).toBe(tab2Snap.Url);
            expect(channel.GetLastPageState()?.Url).toBe(tab2Snap.Url);

            // Now resolve older verb 1 -> MUST NOT overwrite tab 2 state or channel cache
            resolvers.get(101)!(tab1Snap);
            const res1 = await verb1;
            expect(res1.Success).toBe(false);
            expect(panel.ActiveTabId).toBe(102);
            expect(panel.PageSnapshot?.Url).toBe(tab2Snap.Url);
            expect(channel.GetLastPageState()?.Url).toBe(tab2Snap.Url);

            // Subsequent null / unavailable response -> clears ActiveTabId, PageSnapshot, PageDossier, and channel cache
            unavailableMode = true;
            const res3 = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(res3.Success).toBe(false);
            expect(panel.ActiveTabId).toBeNull();
            expect(panel.PageSnapshot).toBeNull();
            expect(panel.PageDossier).toBeNull();
            expect(panel.ActiveTabUrl).toBe('');
            expect(channel.GetLastPageState()).toBeNull();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('clears DiscoveredProviders when selected server B fails even if brand-default server A is reachable (ADV-7)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultServerUrl: 'https://brand-default-a.example.com/graphql',
        };
        panel.ConnectedServerUrl = 'https://selected-b.example.com/graphql';
        panel.DiscoveredProviders = [
            {
                Name: 'Stale Prior Entry',
                DisplayName: 'Stale Prior Entry',
                Type: 'msal',
                ClientId: 'stale-cid',
            },
        ];

        const requestedUrls: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                requestedUrls.push(url);
                if (url.startsWith('https://brand-default-a.example.com')) {
                    return {
                        ok: true,
                        json: async () => ({
                            providers: [
                                {
                                    name: 'Brand Default A MSAL',
                                    driverClass: 'msal',
                                    displayName: 'Brand Default A',
                                    sequence: 1,
                                    isDefault: true,
                                    clientId: 'default-a-cid',
                                },
                            ],
                        }),
                    };
                }
                return { ok: false, status: 503, json: async () => ({}) };
            })
        );

        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.ConnectedServerUrl).toBe('https://selected-b.example.com/graphql');
            expect(panel.DiscoveredProviders).toEqual([]);
            expect(requestedUrls).toEqual(['https://selected-b.example.com/auth/providers']);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('rejects delayed bootstrap storage hydration after a newer live handoff or sign-out (ADV-9)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });

        // Case 1: Newer EphemeralPayload handoff arrives before delayed Standard storage read resolves
        const panel1 = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const storageListeners1: Array<
            (changes: Record<string, { newValue?: object; oldValue?: object }>, areaName: string) => void
        > = [];
        let resolveDelayedGet1!: (items: Record<string, object>) => void;

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                onChanged: {
                    addListener: vi.fn((cb) => storageListeners1.push(cb)),
                },
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        resolveDelayedGet1 = cb;
                    }),
                    remove: vi.fn(),
                },
            },
        });

        try {
            Reflect.apply(Reflect.get(panel1, 'wireChromeExtensionListeners') as () => void, panel1, []);
            const boot1 = (
                Reflect.get(panel1, 'initializeMdmAndSession') as () => Promise<void>
            ).call(panel1);
            await vi.waitFor(() => expect(resolveDelayedGet1).toBeDefined());

            // Deliver newer EphemeralPayload handoff while bootstrap storage read is still pending
            storageListeners1[0](
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            SessionID: 'handoff-new',
                            ConversationID: 'conv-new-ephemeral',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'EphemeralPayload',
                        },
                    },
                },
                'local'
            );
            await Promise.resolve();
            expect(panel1.RunPrivacyMode).toBe('EphemeralPayload');
            expect(panel1.ActiveConversationId).toBe('conv-new-ephemeral');

            // Resolve older delayed storage read with Standard + conv-old -> MUST be discarded
            resolveDelayedGet1({
                mj_ext_handoff_session: {
                    SessionID: 'handoff-old',
                    ConversationID: 'conv-old-standard',
                    Origin: 'http://localhost:4201',
                    RunPrivacyMode: 'Standard',
                },
            });
            await boot1;

            const channel1 = Reflect.get(panel1, 'browserChannel') as { GetRunPrivacyMode: () => string };
            expect(panel1.RunPrivacyMode).toBe('EphemeralPayload');
            expect(channel1.GetRunPrivacyMode()).toBe('EphemeralPayload');
            expect(panel1.ActiveConversationId).toBe('conv-new-ephemeral');
        } finally {
            panel1.ngOnDestroy();
            vi.unstubAllGlobals();
        }

        // Case 2: OnSignOut fires before delayed Standard storage read (auth + handoff) resolves
        const panel2 = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let resolveDelayedGet2!: (items: Record<string, object>) => void;
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                name: 'Delayed Storage User',
                email: 'delayed@example.org',
                exp: Math.floor(Date.now() / 1000) + 3600,
            })
        ).toString('base64url');
        const validJwt = `${header}.${payload}.sig`;

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        resolveDelayedGet2 = cb;
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            const boot2 = (
                Reflect.get(panel2, 'initializeMdmAndSession') as () => Promise<void>
            ).call(panel2);
            await vi.waitFor(() => expect(resolveDelayedGet2).toBeDefined());

            panel2.IsSignedIn = true;
            panel2.ActiveConversationId = 'conv-pre-signout';
            panel2.RunPrivacyMode = 'Standard';
            panel2.OnSignOut();

            // Delayed storage read resolves AFTER sign-out -> must NOT restore auth, conversation, or Standard privacy mode
            resolveDelayedGet2({
                mj_ext_auth_session: {
                    Provider: 'Bearer Token',
                    IdToken: validJwt,
                    UserName: 'Delayed Storage User',
                    Email: 'delayed@example.org',
                    GraphQLUrl: 'https://api.acme.example.com/graphql',
                    ActiveConversationId: 'conv-stale-auth',
                },
                mj_ext_handoff_session: {
                    SessionID: 'handoff-stale',
                    ConversationID: 'conv-stale-handoff',
                    Origin: 'http://localhost:4201',
                    RunPrivacyMode: 'Standard',
                },
            });
            await boot2;

            const channel2 = Reflect.get(panel2, 'browserChannel') as { GetRunPrivacyMode: () => string };
            expect(panel2.IsSignedIn).toBe(false);
            expect(panel2.ActiveConversationId).toBeNull();
            expect(panel2.RunPrivacyMode).toBe(panel2.BrandProfile.RunPrivacyMode ?? 'EphemeralPayload');
            expect(channel2.GetRunPrivacyMode()).toBe(panel2.BrandProfile.RunPrivacyMode ?? 'EphemeralPayload');
        } finally {
            panel2.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves the paused domain when resume races a tab switch', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        store.SetDomainPolicy('one.example.org', { SupportPermissionLevel: 'Disabled' }, panel.Provider, panel.CurrentUser);
        let id = 1;
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id, url: id === 1 ? 'https://one.example.org/' : 'https://two.example.org/' }],
                sendMessage: async () => null,
            },
        });
        try {
            await panel.ScanActiveTab();
            id = 2;
            const pending = panel.ScanActiveTab();
            const input = document.createElement('input');
            input.value = 'ActSupervised';
            input.onchange = (e) => panel.OnSupportPermissionChange(e);
            input.dispatchEvent(new Event('change'));
            await pending;
            expect(store.GetDomainPolicy('one.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel).toBe('Disabled');
            await vi.waitFor(() =>
                expect(store.GetDomainPolicy('two.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel).toBe('ActSupervised')
            );
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
            store.ClearCache();
        }
    });

    it('preserves the paused domain exposure when resume races a tab switch (ADV-12)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        store.SetDomainPolicy('exp-one.example.org', { Exposure: 'none' }, panel.Provider, panel.CurrentUser);
        let id = 1;
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [
                    { id, url: id === 1 ? 'https://exp-one.example.org/' : 'https://exp-two.example.org/' },
                ],
                sendMessage: async () => null,
            },
        });
        try {
            await panel.ScanActiveTab();
            id = 2;
            const pending = panel.ScanActiveTab();
            const input = document.createElement('input');
            input.value = 'state';
            input.onchange = (e) => panel.OnExposureChange(e);
            input.dispatchEvent(new Event('change'));
            await pending;
            expect(store.GetDomainPolicy('exp-one.example.org', panel.Provider, panel.CurrentUser)?.Exposure).toBe('none');
            await vi.waitFor(() => expect(store.GetDomainPolicy('exp-two.example.org', panel.Provider, panel.CurrentUser)?.Exposure).toBe('state'));
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
            store.ClearCache();
        }
    });

    it('invalidates stale preference write when active tab switches before tab query resolves (ADV-12)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        store.SetDomainPolicy('first.example.org', { SupportPermissionLevel: 'ActSupervised', Exposure: 'state' }, panel.Provider, panel.CurrentUser);
        store.SetDomainPolicy('second.example.org', { SupportPermissionLevel: 'ActSupervised', Exposure: 'state' }, panel.Provider, panel.CurrentUser);

        let resolveDelayedQuery: ((tabs: Array<{ id: number; url: string }>) => void) | null = null;
        let queryCount = 0;
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(() => {
                    queryCount += 1;
                    if (queryCount === 1) {
                        return Promise.resolve([{ id: 1, url: 'https://first.example.org/' }]);
                    }
                    if (queryCount === 2) {
                        return new Promise<Array<{ id: number; url: string }>>((resolve) => {
                            resolveDelayedQuery = resolve;
                        });
                    }
                    return Promise.resolve([{ id: 2, url: 'https://second.example.org/' }]);
                }),
                sendMessage: async () => null,
            },
        });

        try {
            await panel.ScanActiveTab();

            // User starts preference change on first.example.org while tab query pends
            const input = document.createElement('input');
            input.value = 'Disabled';
            input.onchange = (e) => panel.OnSupportPermissionChange(e);
            input.dispatchEvent(new Event('change'));
            await vi.waitFor(() => expect(resolveDelayedQuery).not.toBeNull());

            // Tab switches to second.example.org before the delayed query finishes
            await panel.ScanActiveTab();
            resolveDelayedQuery!([{ id: 1, url: 'https://first.example.org/' }]);
            await Promise.resolve();
            await Promise.resolve();

            expect(store.GetDomainPolicy('first.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel).toBe('ActSupervised');
            expect(store.GetDomainPolicy('second.example.org', panel.Provider, panel.CurrentUser)?.SupportPermissionLevel).toBe('ActSupervised');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
            store.ClearCache();
        }
    });

    it('cancels delayed connectMjGraphQLProvider completion and error handlers after sign-out (ADV-9)', async () => {
        const startSessionMock = vi.fn();
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: startSessionMock, StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                name: 'Delayed Provider User',
                email: 'provider-user@example.org',
                exp: Math.floor(Date.now() / 1000) + 3600,
            })
        ).toString('base64url');
        const validJwt = `${header}.${payload}.sig`;

        let resolveSetup!: (provider: GraphQLDataProvider) => void;
        let rejectSetup!: (err: Error) => void;
        let setupMode: 'resolve' | 'reject' = 'resolve';
        graphqlTestMocks.setupClientOverride = vi.fn(
            () =>
                new Promise<GraphQLDataProvider>((resolve, reject) => {
                    if (setupMode === 'resolve') {
                        resolveSetup = resolve;
                    } else {
                        rejectSetup = reject;
                    }
                })
        );

        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: { __typename: 'Query' } }) })));
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        cb({
                            mj_ext_auth_session: {
                                Provider: 'Bearer Token',
                                IdToken: validJwt,
                                UserName: 'Delayed Provider User',
                                Email: 'provider-user@example.org',
                                GraphQLUrl: 'https://api.acme.example.com/graphql',
                                ActiveConversationId: 'conv-stale-provider',
                            },
                        });
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            const boot = (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);
            await vi.waitFor(() => expect(resolveSetup).toBeDefined());

            // Sign out while SetupGraphQLClient is still pending
            panel.OnSignOut();
            expect(panel.IsSignedIn).toBe(false);

            const fakeProvider = createMockGraphQLProvider(
                'sess-stale-bootstrap',
                'user-stale-1',
                'Delayed Provider User',
                'provider-user@example.org'
            );
            resolveSetup(fakeProvider);
            await boot;

            expect(panel.IsSignedIn).toBe(false);
            expect(panel.GraphQLProvider).toBeNull();
            expect(panel.Provider).toBeNull();
            expect(panel.CurrentUser).toBeNull();
            expect(panel.IsProviderReady).toBe(false);
            expect(startSessionMock).not.toHaveBeenCalled();

            // Also verify stale rejection cannot clobber a newer ready session
            setupMode = 'reject';
            const staleConnect = (
                Reflect.get(panel, 'connectMjGraphQLProvider') as (
                    idToken: string,
                    preferredUrl: string,
                    expectedHydrationSeq?: number
                ) => Promise<void>
            ).call(panel, validJwt, 'https://api.acme.example.com/graphql');
            await vi.waitFor(() => expect(rejectSetup).toBeDefined());

            // Newer session supersedes and is already marked ready before old SetupGraphQLClient rejects
            Reflect.set(
                panel,
                'sessionHydrationSeq',
                (Reflect.get(panel, 'sessionHydrationSeq') as number) + 1
            );
            panel.IsProviderReady = true;
            panel.ProviderConnectionError = null;
            rejectSetup(new Error('stale setup failure'));
            await staleConnect;

            expect(panel.IsProviderReady).toBe(true);
            expect(panel.ProviderConnectionError).toBeNull();
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('discards delayed connectMjGraphQLProvider completion when a newer handoff supersedes it (ADV-9)', async () => {
        const startSessionMock = vi.fn();
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: startSessionMock, StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...panel.BrandProfile,
            DefaultServerUrl: 'https://old.example.com/graphql',
            ExternallyConnectableMatches: ['https://*.example.com/*'],
        };

        const makeJwt = (name: string) => {
            const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
            const payload = Buffer.from(
                JSON.stringify({
                    name,
                    email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.org`,
                    exp: Math.floor(Date.now() / 1000) + 3600,
                })
            ).toString('base64url');
            return `${header}.${payload}.sig`;
        };
        const oldJwt = makeJwt('Old Bootstrap User');
        const newJwt = makeJwt('New Handoff User');

        const deferredSetupResolvers: Array<(provider: GraphQLDataProvider) => void> = [];
        graphqlTestMocks.setupClientOverride = vi.fn(
            () =>
                new Promise<GraphQLDataProvider>((resolve) => {
                    deferredSetupResolvers.push(resolve);
                })
        );

        const storageListeners: Array<
            (changes: Record<string, { newValue?: object; oldValue?: object }>, areaName: string) => void
        > = [];
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: { __typename: 'Query' } }) })));
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                onChanged: {
                    addListener: vi.fn((cb) => storageListeners.push(cb)),
                },
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        cb({
                            mj_ext_auth_session: {
                                Provider: 'Bearer Token',
                                IdToken: oldJwt,
                                UserName: 'Old Bootstrap User',
                                Email: 'old@example.org',
                                GraphQLUrl: 'https://old.example.com/graphql',
                                ActiveConversationId: 'conv-old-session',
                            },
                        });
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            panel.BrandProfile = {
                ...panel.BrandProfile,
                ExternallyConnectableMatches: ['https://*.example.com/*'],
            };
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            const boot = (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);
            await vi.waitFor(() => expect(deferredSetupResolvers.length).toBe(1));

            // Deliver newer handoff while old SetupGraphQLClient is still pending
            storageListeners[0](
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            SessionID: 'handoff-new-2',
                            IdToken: newJwt,
                            ConversationID: 'conv-new-session',
                            Origin: 'https://portal.example.com',
                            GraphQLUrl: 'https://new.example.com/graphql',
                            RunPrivacyMode: 'EphemeralPayload',
                        },
                    },
                },
                'local'
            );
            await vi.waitFor(() => expect(deferredSetupResolvers.length).toBe(2));

            // Complete newer provider setup first
            const newProvider = createMockGraphQLProvider(
                'sess-new-handoff',
                'user-new-2',
                'New Handoff User',
                'new@example.org'
            );
            deferredSetupResolvers[1](newProvider);
            await vi.waitFor(() => expect(panel.IsProviderReady).toBe(true));

            // Now resolve old SetupGraphQLClient -> MUST NOT overwrite newer session or call StartSession('sess-old-boot')
            const oldProvider = createMockGraphQLProvider(
                'sess-old-boot',
                'user-old-1',
                'Old Bootstrap User',
                'old@example.org'
            );
            deferredSetupResolvers[0](oldProvider);
            await boot;

            expect(panel.GraphQLProvider).toBe(newProvider);
            expect(panel.CurrentUser?.Name).toBe('New Handoff User');
            expect(panel.ActiveConversationId).toBe('conv-new-session');
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');
            expect(startSessionMock).toHaveBeenCalledTimes(1);
            expect(startSessionMock).toHaveBeenCalledWith('sess-new-handoff');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('clears obsolete dossier, match, and braided channel state on same-host tab switch via ApplyVerb(GetPageContext) (ADV-13)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);
        const channel = Reflect.get(panel, 'browserChannel') as {
            ApplyVerb: (
                verb: string,
                args: Record<string, unknown>,
                actor: 'user' | 'agent'
            ) => Promise<{ Success: boolean; ErrorCode?: string; Result?: Record<string, unknown> }>;
            UpdateBraidedContext: (ctx: {
                PageSnapshot: BrowserPageStateSnapshot;
                Matches: Array<{
                    Anchor: { EntityName: string; RecordID: string; RecordDisplayName: string };
                    Facets: Array<{ HeaderTitle: string; EntityName: string; TotalCount: number }>;
                }>;
            }) => void;
        };

        const customer1Snap: BrowserPageStateSnapshot = {
            Url: 'https://crm.example.com/customers/1',
            Hostname: 'crm.example.com',
            Title: 'Customer 1 - Acme Corp',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Customer 1 Acme Corp account profile',
            OpenGraph: { site_name: 'Customer 1' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'crm.example.com' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const customer2Snap: BrowserPageStateSnapshot = {
            Url: 'https://crm.example.com/customers/2',
            Hostname: 'crm.example.com',
            Title: 'Customer 2 - Globex Inc',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Customer 2 Globex Inc account profile',
            OpenGraph: { site_name: 'Customer 2' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'crm.example.com' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };

        let activeTab = 1;
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () =>
                    activeTab === 1
                        ? [{ id: 1, url: customer1Snap.Url }]
                        : [{ id: 2, url: customer2Snap.Url }]
                ),
                sendMessage: vi.fn(async (tabId: number) => (tabId === 1 ? customer1Snap : customer2Snap)),
            },
        });

        try {
            await panel.ScanActiveTab();
            panel.MatchedEntityId = 'entity-cust-1';
            channel.UpdateBraidedContext({
                PageSnapshot: customer1Snap,
                Matches: [
                    {
                        Anchor: {
                            EntityName: 'Customers',
                            RecordID: 'cust-1',
                            RecordDisplayName: 'Customer 1 - Acme Corp',
                        },
                        Facets: [],
                    },
                ],
            });
            expect(panel.PageDossier?.DisplayName).toBe('Customer 1');

            // Switch to tab 2 on the SAME hostname
            activeTab = 2;
            const res = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(res.Success).toBe(true);
            expect(panel.ActiveTabId).toBe(2);
            expect(panel.PageSnapshot?.Url).toBe(customer2Snap.Url);
            expect(panel.PageDossier).toBeNull();
            expect(panel.MatchedEntityId).toBeNull();
            expect(res.Result?.['braidedEntities']).toEqual([]);

            const extra = panel.AgentAppContext.AdditionalContext;
            expect((extra?.['ActiveBrowserTab'] as { Url?: string; Title?: string })?.Url).toBe(customer2Snap.Url);
            expect((extra?.['ActiveBrowserTab'] as { Url?: string; Title?: string })?.Title).toBe(customer2Snap.Title);
            expect(extra?.['VisiblePageExcerpt']).toBe(customer2Snap.VisibleTextExcerpt);
            expect(extra?.['ExtractedPageSignals']).toBeUndefined();
            expect(extra?.['MatchedMemberJunctionRecord']).toBeUndefined();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('clears obsolete dossier, match, and braided channel state on same-tab URL change via ApplyVerb(GetPageContext) (ADV-13)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);
        const channel = Reflect.get(panel, 'browserChannel') as {
            ApplyVerb: (
                verb: string,
                args: Record<string, unknown>,
                actor: 'user' | 'agent'
            ) => Promise<{ Success: boolean; ErrorCode?: string; Result?: Record<string, unknown> }>;
            UpdateBraidedContext: (ctx: {
                PageSnapshot: BrowserPageStateSnapshot;
                Matches: Array<{
                    Anchor: { EntityName: string; RecordID: string; RecordDisplayName: string };
                    Facets: Array<{ HeaderTitle: string; EntityName: string; TotalCount: number }>;
                }>;
            }) => void;
        };

        const page1Snap: BrowserPageStateSnapshot = {
            Url: 'https://crm.example.com/customers/1',
            Hostname: 'crm.example.com',
            Title: 'Customer 1 - Acme Corp',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Customer 1 page text',
            OpenGraph: { site_name: 'Customer 1' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'crm.example.com' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const page2Snap: BrowserPageStateSnapshot = {
            ...page1Snap,
            Url: 'https://crm.example.com/customers/2',
            Title: 'Customer 2 - Globex Inc',
            VisibleTextExcerpt: 'Customer 2 page text',
            OpenGraph: { site_name: 'Customer 2' },
        };

        let currentPage = 1;
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, url: currentPage === 1 ? page1Snap.Url : page2Snap.Url }]),
                sendMessage: vi.fn(async () => (currentPage === 1 ? page1Snap : page2Snap)),
            },
        });

        try {
            await panel.ScanActiveTab();
            panel.MatchedEntityId = 'entity-cust-1';
            channel.UpdateBraidedContext({
                PageSnapshot: page1Snap,
                Matches: [
                    {
                        Anchor: {
                            EntityName: 'Customers',
                            RecordID: 'cust-1',
                            RecordDisplayName: 'Customer 1 - Acme Corp',
                        },
                        Facets: [],
                    },
                ],
            });
            expect(panel.PageDossier?.DisplayName).toBe('Customer 1');

            // Navigate SAME tab 1 to a different URL on the same hostname
            currentPage = 2;
            const res = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(res.Success).toBe(true);
            expect(panel.ActiveTabId).toBe(1);
            expect(panel.PageSnapshot?.Url).toBe(page2Snap.Url);
            expect(panel.PageDossier).toBeNull();
            expect(panel.MatchedEntityId).toBeNull();
            expect(res.Result?.['braidedEntities']).toEqual([]);

            const extra = panel.AgentAppContext.AdditionalContext;
            expect((extra?.['ActiveBrowserTab'] as { Url?: string; Title?: string })?.Url).toBe(page2Snap.Url);
            expect(extra?.['VisiblePageExcerpt']).toBe(page2Snap.VisibleTextExcerpt);
            expect(extra?.['ExtractedPageSignals']).toBeUndefined();
            expect(extra?.['MatchedMemberJunctionRecord']).toBeUndefined();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('publishes allowed server OAuth catalog on first discovery after entering a disallowed server under MDM (ADV-14)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.ManagedPolicy = {
            AllowedServerUrls: ['https://allowed.example.com/graphql'],
        };
        panel.ConnectedServerUrl = 'https://disallowed.example.com/graphql';
        panel.DiscoveredProviders = [
            {
                Name: 'Stale Prior Provider',
                DisplayName: 'Stale Prior Provider',
                Type: 'msal',
                ClientId: 'stale-cid',
            },
        ];

        const requestedUrls: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                requestedUrls.push(url);
                if (url === 'https://allowed.example.com/auth/providers') {
                    return {
                        ok: true,
                        json: async () => ({
                            providers: [
                                {
                                    name: 'Allowed Okta',
                                    driverClass: 'okta',
                                    displayName: 'Allowed Okta SSO',
                                    sequence: 1,
                                    isDefault: true,
                                    clientId: 'okta-allowed-cid',
                                    issuer: 'https://allowed.okta.com',
                                },
                            ],
                        }),
                    };
                }
                return { ok: false, status: 404, json: async () => ({}) };
            })
        );

        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.ConnectedServerUrl).toBe('https://allowed.example.com/graphql');
            expect(requestedUrls).toEqual(['https://allowed.example.com/auth/providers']);
            expect(panel.DiscoveredProviders).toHaveLength(1);
            expect(panel.DiscoveredProviders[0].Name).toBe('Allowed Okta');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('does not resume a background domain from a non-web tab (ADV-12)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        const a = { id: 1, url: 'https://paused.example.org/' };
        const b = { id: 2, url: 'chrome://newtab/' };
        let active = a;
        vi.stubGlobal('chrome', {
            tabs: {
                query: async (q: { active?: boolean }) => (q.active ? [active] : [a, b]),
                sendMessage: async () => null,
            },
        });
        try {
            store.SetDomainPolicy('paused.example.org', { SupportPermissionLevel: 'Disabled' }, p.Provider, p.CurrentUser);
            await p.ScanActiveTab();
            active = b;
            const pending = p.ScanActiveTab();
            const input = document.createElement('input');
            input.value = 'ActSupervised';
            input.onchange = (e) => p.OnSupportPermissionChange(e);
            input.dispatchEvent(new Event('change'));
            await pending;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(store.GetDomainPolicy('paused.example.org', p.Provider, p.CurrentUser)?.SupportPermissionLevel).toBe('Disabled');
        } finally {
            p.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('does not resume a background domain exposure from a non-web tab (ADV-12)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        const a = { id: 1, url: 'https://paused-exp.example.org/' };
        const b = { id: 2, url: 'chrome://newtab/' };
        let active = a;
        vi.stubGlobal('chrome', {
            tabs: {
                query: async (q: { active?: boolean }) => (q.active ? [active] : [a, b]),
                sendMessage: async () => null,
            },
        });
        try {
            store.SetDomainPolicy('paused-exp.example.org', { Exposure: 'none' }, p.Provider, p.CurrentUser);
            await p.ScanActiveTab();
            active = b;
            const pending = p.ScanActiveTab();
            const input = document.createElement('input');
            input.value = 'state';
            input.onchange = (e) => p.OnExposureChange(e);
            input.dispatchEvent(new Event('change'));
            await pending;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(store.GetDomainPolicy('paused-exp.example.org', p.Provider, p.CurrentUser)?.Exposure).toBe('none');
        } finally {
            p.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('clears obsolete dossier, match, and braided state after a preference change between a same-URL tab switch and ApplyVerb(GetPageContext) (ADV-13)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);
        const channel = Reflect.get(panel, 'browserChannel') as {
            ApplyVerb: (
                verb: string,
                args: Record<string, unknown>,
                actor: 'user' | 'agent'
            ) => Promise<{ Success: boolean; ErrorCode?: string; Result?: Record<string, unknown> }>;
            UpdateBraidedContext: (ctx: {
                PageSnapshot: BrowserPageStateSnapshot;
                Matches: Array<{
                    Anchor: { EntityName: string; RecordID: string; RecordDisplayName: string };
                    Facets: Array<{ HeaderTitle: string; EntityName: string; TotalCount: number }>;
                }>;
            }) => void;
        };

        const sharedUrl = 'https://crm.example.com/record';
        const customer1Snap: BrowserPageStateSnapshot = {
            Url: sharedUrl,
            Hostname: 'crm.example.com',
            Title: 'Customer 1 - Acme Corp',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Customer 1 Acme Corp account profile',
            OpenGraph: { site_name: 'Customer 1' },
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: { HostnameRoot: 'crm.example.com' },
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const customer2Snap: BrowserPageStateSnapshot = {
            ...customer1Snap,
            Title: 'Customer 2 - Globex Inc',
            VisibleTextExcerpt: 'Customer 2 Globex Inc account profile',
            OpenGraph: { site_name: 'Customer 2' },
        };

        let activeTab = 1;
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: activeTab, url: sharedUrl }]),
                sendMessage: vi.fn(async (tabId: number) => (tabId === 1 ? customer1Snap : customer2Snap)),
            },
        });

        try {
            await panel.ScanActiveTab();
            panel.MatchedEntityId = 'entity-cust-1';
            channel.UpdateBraidedContext({
                PageSnapshot: customer1Snap,
                Matches: [
                    {
                        Anchor: {
                            EntityName: 'Customers',
                            RecordID: 'cust-1',
                            RecordDisplayName: 'Customer 1 - Acme Corp',
                        },
                        Facets: [],
                    },
                ],
            });
            expect(panel.PageDossier?.DisplayName).toBe('Customer 1');

            // Switch to Tab 2 at the SAME URL, then change permission to SeeOnly before ApplyVerb refresh
            activeTab = 2;
            const input = document.createElement('input');
            input.value = 'SeeOnly';
            input.onchange = (e) => panel.OnSupportPermissionChange(e);
            input.dispatchEvent(new Event('change'));
            await new Promise<void>((resolve) => setTimeout(resolve, 0));

            const res = await channel.ApplyVerb('GetPageContext', { refresh: true }, 'agent');
            expect(res.Success).toBe(true);
            expect(panel.ActiveTabId).toBe(2);
            expect(panel.PageSnapshot?.Title).toBe(customer2Snap.Title);
            expect(panel.PageDossier).toBeNull();
            expect(panel.MatchedEntityId).toBeNull();
            expect(res.Result?.['braidedEntities']).toEqual([]);

            const extra = panel.AgentAppContext.AdditionalContext;
            expect((extra?.['ActiveBrowserTab'] as { Title?: string })?.Title).toBe(customer2Snap.Title);
            expect(extra?.['VisiblePageExcerpt']).toBe(customer2Snap.VisibleTextExcerpt);
            expect(extra?.['ExtractedPageSignals']).toBeUndefined();
            expect(extra?.['MatchedMemberJunctionRecord']).toBeUndefined();
        } finally {
            panel.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('keeps perception paused while the preference query is pending (ADV-15)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        const rows = [{ id: 1, url: 'https://pause.example.org/' }];
        const query = vi.fn(async () => rows);
        const sendMessage = vi.fn(async () => ({
            Url: rows[0].url,
            Hostname: 'pause.example.org',
            Title: 'Case',
            InteractiveElements: [],
            VisibleTextExcerpt: 'Case',
        }));
        vi.stubGlobal('chrome', { tabs: { query, sendMessage } });
        try {
            store.SetDomainPolicy('pause.example.org', { Exposure: 'state' }, p.Provider, p.CurrentUser);
            await p.ScanActiveTab();
            sendMessage.mockClear();
            let finish!: (value: typeof rows) => void;
            query.mockImplementationOnce(
                () =>
                    new Promise<typeof rows>((resolve) => {
                        finish = resolve;
                    })
            );
            const input = document.createElement('input');
            input.value = 'none';
            input.onchange = (e) => p.OnExposureChange(e);
            input.dispatchEvent(new Event('change'));
            const scan = p.ScanActiveTab();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            finish(rows);
            await scan;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(p.ExposureMode).toBe('none');
            expect(sendMessage).not.toHaveBeenCalled();
            expect(p.PageSnapshot).toBeNull();
        } finally {
            p.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('keeps support permission disabled while the preference query is pending (ADV-15)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        const rows = [{ id: 1, url: 'https://pause-perm.example.org/' }];
        const query = vi.fn(async () => rows);
        const sendMessage = vi.fn(async () => ({
            Url: rows[0].url,
            Hostname: 'pause-perm.example.org',
            Title: 'Case',
            InteractiveElements: [],
            VisibleTextExcerpt: 'Case',
        }));
        vi.stubGlobal('chrome', { tabs: { query, sendMessage } });
        try {
            store.SetDomainPolicy('pause-perm.example.org', { SupportPermissionLevel: 'ActSupervised' }, p.Provider, p.CurrentUser);
            await p.ScanActiveTab();
            sendMessage.mockClear();
            let finish!: (value: typeof rows) => void;
            query.mockImplementationOnce(
                () =>
                    new Promise<typeof rows>((resolve) => {
                        finish = resolve;
                    })
            );
            const input = document.createElement('input');
            input.value = 'Disabled';
            input.onchange = (e) => p.OnSupportPermissionChange(e);
            input.dispatchEvent(new Event('change'));
            const scan = p.ScanActiveTab();
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            finish(rows);
            await scan;
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(p.SupportPermissionLevel).toBe('Disabled');
            expect(sendMessage).not.toHaveBeenCalled();
            expect(p.PageSnapshot).toBeNull();
            expect(store.GetDomainPolicy('pause-perm.example.org', p.Provider, p.CurrentUser)?.SupportPermissionLevel).toBe('Disabled');
        } finally {
            p.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('completes provider initialization across a tokenless handoff during setup (ADV-16)', async () => {
        const startSessionMock = vi.fn();
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: startSessionMock, StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                name: 'Setup Handoff User',
                email: 'setup-handoff@example.org',
                exp: Math.floor(Date.now() / 1000) + 3600,
            })
        ).toString('base64url');
        const validJwt = `${header}.${payload}.sig`;

        let resolveSetup!: (provider: GraphQLDataProvider) => void;
        let capturedConfig: GraphQLProviderConfigData | null = null;
        graphqlTestMocks.setupClientOverride = vi.fn(
            (config: GraphQLProviderConfigData) =>
                new Promise<GraphQLDataProvider>((resolve) => {
                    capturedConfig = config;
                    resolveSetup = resolve;
                })
        );

        const storageListeners: Array<
            (changes: Record<string, { newValue?: object; oldValue?: object }>, areaName: string) => void
        > = [];
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: { __typename: 'Query' } }) })));
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                onChanged: {
                    addListener: vi.fn((cb) => storageListeners.push(cb)),
                },
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        cb({
                            mj_ext_auth_session: {
                                Provider: 'Bearer Token',
                                IdToken: validJwt,
                                UserName: 'Setup Handoff User',
                                Email: 'setup-handoff@example.org',
                                GraphQLUrl: 'https://api.acme.example.com/graphql',
                                ActiveConversationId: 'conv-initial',
                            },
                        });
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            const boot = (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);
            await vi.waitFor(() => expect(resolveSetup).toBeDefined());

            expect(panel.IsSignedIn).toBe(true);
            expect(panel.IsConnectingProvider).toBe(true);
            expect(panel.IsProviderReady).toBe(false);

            // Deliver tokenless metadata-only handoff while SetupGraphQLClient is pending
            storageListeners[0](
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            SessionID: 'handoff-meta-setup',
                            ConversationID: 'conv-meta-during-setup',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'EphemeralPayload',
                        },
                    },
                },
                'local'
            );
            await Promise.resolve();
            expect(panel.ActiveConversationId).toBe('conv-meta-during-setup');
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');

            const fakeProvider = createMockGraphQLProvider(
                'sess-tokenless-setup',
                'user-setup-1',
                'Setup Handoff User',
                'setup-handoff@example.org'
            );
            resolveSetup(fakeProvider);
            await boot;

            expect(panel.IsSignedIn).toBe(true);
            expect(panel.IsConnectingProvider).toBe(false);
            expect(panel.IsProviderReady).toBe(true);
            expect(panel.GraphQLProvider).toBe(fakeProvider);
            expect(panel.Provider).toBe(fakeProvider);
            expect(panel.ActiveConversationId).toBe('conv-meta-during-setup');
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');
            expect(startSessionMock).toHaveBeenCalledWith('sess-tokenless-setup');
            expect(capturedConfig).not.toBeNull();
            const refreshFn1 = (
                capturedConfig!.Data as { RefreshTokenFunction: () => Promise<string> }
            ).RefreshTokenFunction;
            const refreshed = await refreshFn1();
            expect(refreshed).toBe(validJwt);
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves active refresh callback across a tokenless handoff after provider readiness (ADV-16)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: vi.fn(), StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                name: 'Ready Handoff User',
                email: 'ready-handoff@example.org',
                exp: Math.floor(Date.now() / 1000) + 3600,
            })
        ).toString('base64url');
        const validJwt = `${header}.${payload}.sig`;

        let capturedConfig: GraphQLProviderConfigData | null = null;
        const fakeProvider = createMockGraphQLProvider(
            'sess-ready-1',
            'user-ready-1',
            'Ready Handoff User',
            'ready-handoff@example.org'
        );
        graphqlTestMocks.setupClientOverride = vi.fn(async (config: GraphQLProviderConfigData) => {
            capturedConfig = config;
            return fakeProvider;
        });

        const storageListeners: Array<
            (changes: Record<string, { newValue?: object; oldValue?: object }>, areaName: string) => void
        > = [];
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ data: { __typename: 'Query' } }) })));
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                onChanged: {
                    addListener: vi.fn((cb) => storageListeners.push(cb)),
                },
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        cb({
                            mj_ext_auth_session: {
                                Provider: 'Bearer Token',
                                IdToken: validJwt,
                                UserName: 'Ready Handoff User',
                                Email: 'ready-handoff@example.org',
                                GraphQLUrl: 'https://api.acme.example.com/graphql',
                                ActiveConversationId: 'conv-ready-1',
                            },
                        });
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            await (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);

            expect(panel.IsProviderReady).toBe(true);
            expect(capturedConfig).not.toBeNull();

            // Deliver tokenless metadata-only handoff after provider is ready
            storageListeners[0](
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            SessionID: 'handoff-meta-ready',
                            ConversationID: 'conv-ready-2',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'Standard',
                        },
                    },
                },
                'local'
            );
            await Promise.resolve();

            expect(panel.ActiveConversationId).toBe('conv-ready-2');
            expect(panel.RunPrivacyMode).toBe('Standard');
            expect(panel.IsProviderReady).toBe(true);

            // Refresh callback MUST still return the active token rather than ''
            const refreshFn = (
                capturedConfig!.Data as { RefreshTokenFunction: () => Promise<string> }
            ).RefreshTokenFunction;
            const refreshedActive = await refreshFn();
            expect(refreshedActive).toBe(validJwt);

            // Signing out MUST invalidate the refresh callback
            panel.OnSignOut();
            const refreshedAfterSignOut = await refreshFn();
            expect(refreshedAfterSignOut).toBe('');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('keeps the newest managed policy when reads finish out of order', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const reads: Array<(p: { LockedExposureCeiling: 'none' | 'state' }) => void> = [];
        let changed!: (changes: object, area: string) => void;
        vi.stubGlobal('chrome', {
            storage: {
                managed: { get: (_keys: null, cb: (typeof reads)[number]) => reads.push(cb) },
                onChanged: { addListener: (cb: typeof changed) => { changed = cb; } },
            },
        });
        try {
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            changed({}, 'managed');
            changed({}, 'managed');
            reads[1]({ LockedExposureCeiling: 'none' });
            await vi.waitFor(() => expect(panel.ExposureMode).toBe('none'));
            reads[0]({ LockedExposureCeiling: 'state' });
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(panel.ExposureMode).toBe('none');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('discards superseded initialization and failure managed-policy callbacks', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const callbacks: Array<(p?: { LockedExposureCeiling?: 'none' | 'state' }) => void> = [];
        let changed!: (changes: object, area: string) => void;
        let lastErr: { message?: string } | undefined;
        vi.stubGlobal('chrome', {
            runtime: {
                get lastError() {
                    return lastErr;
                },
            },
            tabs: { query: vi.fn(async () => []) },
            storage: {
                managed: { get: (_keys: null, cb: (typeof callbacks)[number]) => callbacks.push(cb) },
                onChanged: { addListener: (cb: typeof changed) => { changed = cb; } },
            },
        });
        try {
            Reflect.apply(Reflect.get(panel, 'wireChromeExtensionListeners') as () => void, panel, []);
            const bootPromise = (
                Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>
            ).call(panel);

            // Live managed update supersedes initialization read
            changed({}, 'managed');
            expect(callbacks).toHaveLength(2);

            // Live update resolves with restrictive policy
            callbacks[1]({ LockedExposureCeiling: 'none' });
            await vi.waitFor(() => expect(panel.ExposureMode).toBe('none'));

            // Superseded initialization read fails with runtime.lastError -> must NOT clear ManagedPolicy
            lastErr = { message: 'Managed storage read failed' };
            callbacks[0](undefined);
            lastErr = undefined;
            await bootPromise;

            expect(panel.ManagedPolicy?.LockedExposureCeiling).toBe('none');
            expect(panel.ExposureMode).toBe('none');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('isolates per-domain preferences when switching from a customized domain to an unconfigured domain and back', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        store.ClearCache();

        let activeTab: { id: number; url: string } = { id: 1, url: 'https://custom.example.org/app' };
        const snapFor = (tab: { id: number; url: string }): BrowserPageStateSnapshot => ({
            Url: tab.url,
            Hostname: new URL(tab.url).hostname,
            Title: 'Page',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Body',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        });

        vi.stubGlobal('chrome', {
            debugger: {},
            tabs: {
                query: async () => [activeTab],
                sendMessage: async () => snapFor(activeTab),
            },
        });

        const dispatchSelect = (handler: (ev: Event) => void, value: string): void => {
            const sel = document.createElement('select');
            const opt = document.createElement('option');
            opt.value = value;
            sel.appendChild(opt);
            sel.value = value;
            sel.onchange = handler;
            sel.dispatchEvent(new Event('change'));
        };

        try {
            await panel.ScanActiveTab();
            expect(panel.ExposureMode).toBe('state');
            expect(panel.SupportPermissionLevel).toBe('ActSupervised');
            expect(panel.ControlBackendMode).toBe('content-script');

            // Customize custom.example.org
            dispatchSelect((e) => panel.OnExposureChange(e), 'pixels');
            dispatchSelect((e) => panel.OnSupportPermissionChange(e), 'SeeOnly');
            dispatchSelect((e) => panel.OnBackendModeChange(e), 'auto');
            await vi.waitFor(() => {
                const saved = store.GetDomainPolicy('custom.example.org', panel.Provider, panel.CurrentUser);
                expect(saved?.Exposure).toBe('pixels');
                expect(saved?.SupportPermissionLevel).toBe('SeeOnly');
                expect(saved?.ControlBackend).toBe('auto');
            });

            // Switch to unconfigured.example.org -> immutable defaults must apply without carryover
            activeTab = { id: 2, url: 'https://unconfigured.example.org/home' };
            await panel.ScanActiveTab();
            expect(panel.ExposureMode).toBe('state');
            expect(panel.SupportPermissionLevel).toBe('ActSupervised');
            expect(panel.ControlBackendMode).toBe('content-script');
            expect(store.GetDomainPolicy('unconfigured.example.org', panel.Provider, panel.CurrentUser)).toBeNull();

            // Switch back to custom.example.org -> customized settings must restore
            activeTab = { id: 1, url: 'https://custom.example.org/app' };
            await panel.ScanActiveTab();
            expect(panel.ExposureMode).toBe('pixels');
            expect(panel.SupportPermissionLevel).toBe('SeeOnly');
            expect(panel.ControlBackendMode).toBe('auto');
        } finally {
            panel.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('clears page, dossier, channel, and contextual selection state on non-web active tab without selecting a background web tab', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const store = DomainPolicyPreferencesStore.Instance;
        store.ClearCache();

        Reflect.set(panel, 'allConfiguredPlaybooks', [
            {
                Id: 'pb-crm',
                Name: 'CRM Sync',
                Description: 'Sync account',
                Steps: [{ StepId: 's1', Title: 'Step 1', Instruction: 'Wait', Kind: 'WaitForUserAction' }],
            },
        ]);

        let currentWindowTabs: Array<{ id: number; active: boolean; url: string }> = [
            { id: 10, active: true, url: 'https://crm.example.org/accounts' },
        ];
        const backgroundTabs = [{ id: 99, active: false, url: 'https://background.example.org/secret' }];

        const sendMessage = vi.fn(async (tabId: number) => {
            if (tabId === 10) {
                return {
                    Url: 'https://crm.example.org/accounts',
                    Hostname: 'crm.example.org',
                    Title: 'CRM Accounts',
                    ViewportWidth: 1280,
                    ViewportHeight: 800,
                    InteractiveElements: [],
                    VisibleTextExcerpt: 'CRM account details',
                    OpenGraph: {},
                    SchemaOrgEntities: [],
                    MetaTags: {},
                    CapturedSignals: {},
                    IsAuthOrMfaScreen: false,
                    ActiveBackend: 'content-script',
                    CapturedAtIso: new Date().toISOString(),
                } satisfies BrowserPageStateSnapshot;
            }
            throw new Error(`Unexpected sendMessage to background tab ${tabId}`);
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async (filter?: { active?: boolean; currentWindow?: boolean }) => {
                    if (filter?.active && filter?.currentWindow) {
                        return currentWindowTabs;
                    }
                    return [...currentWindowTabs, ...backgroundTabs];
                }),
                sendMessage,
            },
        });

        try {
            await panel.ScanActiveTab();
            expect(panel.ActiveTabId).toBe(10);
            expect(panel.PageSnapshot?.Hostname).toBe('crm.example.org');
            expect(panel.PageDossier?.DisplayName).toBe('CRM Accounts');
            expect(Reflect.get(panel, 'browserChannel')).toBeDefined();
            expect(
                (Reflect.get(panel, 'browserChannel') as { GetLastPageState: () => BrowserPageStateSnapshot | null }).GetLastPageState()?.Hostname
            ).toBe('crm.example.org');
            expect(panel.ContextualQuickActions.length).toBeGreaterThan(0);
            expect(panel.AvailablePlaybooks).toHaveLength(1);
            expect(panel.SelectedPlaybook?.Id).toBe('pb-crm');

            // Switch focused tab in current window to non-web chrome://settings/ while background web tab exists
            currentWindowTabs = [{ id: 11, active: true, url: 'chrome://settings/' }];
            sendMessage.mockClear();

            await panel.ScanActiveTab();
            expect(sendMessage).not.toHaveBeenCalled();
            expect(panel.ActiveTabId).toBeNull();
            expect(panel.PageSnapshot).toBeNull();
            expect(panel.PageDossier).toBeNull();
            expect(panel.ActiveTabUrl).toBe('');
            expect(panel.ActiveHostLabel).toBe('Ready');
            expect(
                (Reflect.get(panel, 'browserChannel') as { GetLastPageState: () => BrowserPageStateSnapshot | null }).GetLastPageState()
            ).toBeNull();
            expect(panel.ContextualQuickActions).toEqual([]);
            expect(panel.AvailablePlaybooks).toEqual([]);
            expect(panel.SelectedPlaybook).toBeNull();
            expect(panel.AgentAppContext.View.Selection).toBeNull();
            expect(panel.AgentAppContext.AdditionalContext?.['ActiveBrowserTab']).toBeUndefined();

            // Preference changes while focused on non-web tab must never touch background web tab
            const sel = document.createElement('select');
            const opt = document.createElement('option');
            opt.value = 'none';
            sel.appendChild(opt);
            sel.value = 'none';
            sel.onchange = (e) => panel.OnExposureChange(e);
            sel.dispatchEvent(new Event('change'));
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            expect(store.GetDomainPolicy('background.example.org', panel.Provider, panel.CurrentUser)).toBeNull();
        } finally {
            panel.ngOnDestroy();
            store.ClearCache();
            vi.unstubAllGlobals();
        }
    });

    it('routes executable playbook steps through GuidedPlaybookRunner and channel policy without advancing unsupported steps (Finding 7)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const sendMessage = vi.fn(async (_tabId: number, msg: { Type: string }) => {
            if (msg.Type === 'MJ_CS_HIGHLIGHT_ELEMENT') {
                return { Success: true };
            }
            if (msg.Type === 'MJ_CS_CLICK_ELEMENT') {
                return { Success: true };
            }
            return null;
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, url: 'https://app.example.com/' }]),
                sendMessage,
            },
        });

        try {
            // 1. Without configured adapter/executor, executable steps must fail explicitly and never advance
            panel.SelectPlaybook({
                Id: 'pb-unwired',
                Name: 'Unwired Playbook',
                Description: 'Missing executor',
                Steps: [
                    { StepId: 's-click', Title: 'Click', Instruction: 'Click', Kind: 'ClickElement', TargetSelector: '#go' },
                    { StepId: 's-wait', Title: 'Manual Wait', Instruction: 'Confirm manually', Kind: 'WaitForUserAction' },
                ],
            });
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-unwired', StepID: 's-click', StepIndex: 0, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(0);
            expect(panel.ToastMessage).toContain('executor');

            // 2. Manual WaitForUserAction preserves intentional manual completion semantics when permitted
            panel.SelectPlaybook({
                Id: 'pb-wait',
                Name: 'Wait Playbook',
                Description: 'Manual step',
                Steps: [
                    { StepId: 's-wait', Title: 'Manual Wait', Instruction: 'Confirm manually', Kind: 'WaitForUserAction' },
                    { StepId: 's-done', Title: 'Done', Instruction: 'Done', Kind: 'WaitForUserAction' },
                ],
            });
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-wait', StepID: 's-wait', StepIndex: 0, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(1);

            // 3. Configure adapter & GuidedPlaybookRunner on LocalBrowserChannel
            Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);

            // CopySecretToMJVault runs through wired ModelBlindSecretVaultPipe and fails explicitly when no secret is present
            panel.SelectPlaybook({
                Id: 'pb-vault',
                Name: 'Vault Playbook',
                Description: 'Copy secret',
                Steps: [
                    {
                        StepId: 's-secret',
                        Title: 'Copy Secret',
                        Instruction: 'Vault secret',
                        Kind: 'CopySecretToMJVault',
                        TargetSelector: '#secret',
                        VaultCredentialName: 'Cred',
                        VaultTargetFieldName: 'ClientSecret',
                    },
                    { StepId: 's-after', Title: 'After', Instruction: 'After', Kind: 'WaitForUserAction' },
                ],
            });
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-vault', StepID: 's-secret', StepIndex: 0, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(0);
            expect(panel.ToastMessage).toContain('No secret value found');

            // Navigate without NavigateUrl/StartUrl must fail explicitly and NOT advance
            panel.SelectPlaybook({
                Id: 'pb-nav-empty',
                Name: 'Empty Nav',
                Description: 'Missing URL',
                Steps: [
                    { StepId: 's-nav', Title: 'Navigate', Instruction: 'Navigate', Kind: 'Navigate' },
                    { StepId: 's-after', Title: 'After', Instruction: 'After', Kind: 'WaitForUserAction' },
                ],
            });
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-nav-empty', StepID: 's-nav', StepIndex: 0, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(0);

            // CoBrowseHighlight allows HighlightElement but blocks mutating ClickElement
            panel.SupportPermissionLevel = 'CoBrowseHighlight';
            Reflect.get(panel, 'browserChannel') &&
                (Reflect.get(panel, 'browserChannel') as {
                    SetSupportPermissionPolicy: (p: { UserRequestedLevel: 'CoBrowseHighlight' }) => void;
                }).SetSupportPermissionPolicy({ UserRequestedLevel: 'CoBrowseHighlight' });

            panel.SelectPlaybook({
                Id: 'pb-mixed',
                Name: 'Mixed Playbook',
                Description: 'Highlight then click',
                Steps: [
                    { StepId: 's-hl', Title: 'Highlight', Instruction: 'Look here', Kind: 'HighlightElement', TargetSelector: '#btn' },
                    { StepId: 's-clk', Title: 'Click', Instruction: 'Click here', Kind: 'ClickElement', TargetSelector: '#btn' },
                ],
            });
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-mixed', StepID: 's-hl', StepIndex: 0, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(1);
            await panel.OnExecutePlaybookStep({ PlaybookID: 'pb-mixed', StepID: 's-clk', StepIndex: 1, ConfirmedByUser: true });
            expect(panel.ActivePlaybookStepIndex).toBe(1);
            expect(sendMessage).not.toHaveBeenCalledWith(1, expect.objectContaining({ Type: 'MJ_CS_CLICK_ELEMENT' }), expect.anything());
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('prevents duplicate step execution and invalidates in-flight playbook steps on selection switch or suppression (Finding 8)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        let resolveClick!: (res: { Success: boolean }) => void;
        let clickDispatchCount = 0;
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, url: 'https://app.example.com/' }]),
                sendMessage: vi.fn((_tabId: number, msg: { Type: string }) => {
                    if (msg.Type === 'MJ_CS_CLICK_ELEMENT') {
                        clickDispatchCount += 1;
                        return new Promise<{ Success: boolean }>((resolve) => {
                            resolveClick = resolve;
                        });
                    }
                    return Promise.resolve(null);
                }),
            },
        });

        try {
            Reflect.apply(Reflect.get(panel, 'configureBrowserChannelAdapter') as () => void, panel, []);
            const playbookA = {
                Id: 'pb-a',
                Name: 'Playbook A',
                Description: 'First playbook',
                Steps: [
                    { StepId: 'a-1', Title: 'Click A1', Instruction: 'Click A1', Kind: 'ClickElement' as const, TargetSelector: '#a1' },
                    { StepId: 'a-2', Title: 'Wait A2', Instruction: 'Wait A2', Kind: 'WaitForUserAction' as const },
                ],
            };
            const playbookB = {
                Id: 'pb-b',
                Name: 'Playbook B',
                Description: 'Second playbook',
                Steps: [
                    { StepId: 'b-1', Title: 'Wait B1', Instruction: 'Wait B1', Kind: 'WaitForUserAction' as const },
                    { StepId: 'b-2', Title: 'Wait B2', Instruction: 'Wait B2', Kind: 'WaitForUserAction' as const },
                ],
            };

            panel.SelectPlaybook(playbookA);
            const firstRun = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-a',
                StepID: 'a-1',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            // Duplicate click while firstRun is in-flight must NOT dispatch a second click
            const duplicateRun = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-a',
                StepID: 'a-1',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            await vi.waitFor(() => expect(clickDispatchCount).toBe(1));

            // Switch to Playbook B before Playbook A's click finishes
            panel.SelectPlaybook(playbookB);
            expect(panel.SelectedPlaybook?.Id).toBe('pb-b');
            expect(panel.ActivePlaybookStepIndex).toBe(0);

            resolveClick({ Success: true });
            await Promise.all([firstRun, duplicateRun]);

            // Playbook B MUST stay at step 0 and never advance from Playbook A's stale completion
            expect(panel.SelectedPlaybook?.Id).toBe('pb-b');
            expect(panel.ActivePlaybookStepIndex).toBe(0);
            expect(clickDispatchCount).toBe(1);

            // Also verify perception suppression mid-flight prevents step advancement
            panel.SelectPlaybook(playbookA);
            const suppressedRun = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-a',
                StepID: 'a-1',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            await vi.waitFor(() => expect(clickDispatchCount).toBe(2));
            panel.ExposureMode = 'none';
            Reflect.apply(Reflect.get(panel, 'invalidatePendingPlaybookExecutions') as () => void, panel, []);
            resolveClick({ Success: true });
            await suppressedRun;
            expect(panel.ActivePlaybookStepIndex).toBe(0);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('discovers and launches domain-only and explicit-endpoint OAuth providers across configured and /auth/providers catalogs (Finding 9)', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            UseChromeIdentityRedirect: false,
            OAuthProviders: [
                {
                    Type: 'okta',
                    DisplayName: 'Configured Bare Okta',
                    ClientId: 'cfg-okta-1',
                    Domain: 'configured-org.okta.com',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
                {
                    Type: 'cognito',
                    DisplayName: 'Configured Bare Cognito',
                    ClientId: 'cfg-cog-1',
                    Domain: 'configured-pool.auth.us-west-2.amazoncognito.com',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
            ],
        };
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';

        const launchedUrls: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    providers: [
                        {
                            name: 'Okta Domain Only',
                            driverClass: 'okta',
                            displayName: 'Okta SSO',
                            clientId: 'disc-okta-1',
                            domain: 'dev-12345.okta.com',
                        },
                        {
                            name: 'Cognito Domain Only',
                            driverClass: 'cognito',
                            displayName: 'Cognito Hosted',
                            clientId: 'disc-cog-1',
                            domain: 'acme-portal.auth.us-east-1.amazoncognito.com',
                        },
                        {
                            name: 'Auth0 Domain Only',
                            driverClass: 'auth0',
                            displayName: 'Auth0 Tenant',
                            clientId: 'disc-auth0-1',
                            domain: 'acme-tenant.us.auth0.com',
                        },
                        {
                            name: 'Custom OIDC Explicit',
                            driverClass: 'custom-oidc',
                            displayName: 'Custom Explicit',
                            clientId: 'disc-custom-1',
                            clientConfiguration: {
                                authorizationEndpoint: 'https://idp.explicit.example.com/auth/start',
                                tokenEndpoint: 'https://idp.explicit.example.com/auth/token',
                            },
                        },
                    ],
                }),
            }))
        );
        vi.stubGlobal('chrome', {
            runtime: {
                getURL: (p: string) => `chrome-extension://ext-test/${p}`,
            },
            windows: {
                create: vi.fn(async (opts: { url: string }) => {
                    launchedUrls.push(opts.url);
                    return { id: launchedUrls.length };
                }),
            },
        });

        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.AdditionalDiscoveredProviders).toHaveLength(4);

            // Launch discovered domain-only Okta, Cognito, Auth0, and explicit-endpoint custom OIDC sequentially
            // so async PKCE key generation preserves assertion order deterministically
            for (const entry of panel.AdditionalDiscoveredProviders) {
                const countBefore = launchedUrls.length;
                panel.OnLaunchCatalogProvider(entry);
                await vi.waitFor(() => expect(launchedUrls).toHaveLength(countBefore + 1));
            }
            // Launch configured domain-only Okta and Cognito via the same resolver
            for (const cfg of panel.EffectiveOAuthProviders) {
                const countBefore = launchedUrls.length;
                panel.OnLaunchOAuthProvider(cfg);
                await vi.waitFor(() => expect(launchedUrls).toHaveLength(countBefore + 1));
            }

            expect(launchedUrls[0]).toContain('https://dev-12345.okta.com/oauth2/v1/authorize');
            expect(launchedUrls[1]).toContain('https://acme-portal.auth.us-east-1.amazoncognito.com/oauth2/authorize');
            expect(launchedUrls[2]).toContain('https://acme-tenant.us.auth0.com/authorize');
            expect(launchedUrls[3]).toContain('https://idp.explicit.example.com/auth/start');
            expect(launchedUrls[4]).toContain('https://configured-org.okta.com/oauth2/v1/authorize');
            expect(launchedUrls[5]).toContain('https://configured-pool.auth.us-west-2.amazoncognito.com/oauth2/authorize');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels a playbook click superseded during supervision', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const sendMessage = vi.fn(async () => ({ Success: true }));
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: 1, active: true, url: 'https://app.example.com/' }],
                sendMessage,
            },
        });
        try {
            panel['configureBrowserChannelAdapter']();
            let release!: (decision: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        release = resolve;
                    })
            );
            const book = (Id: string) => ({
                Id,
                Name: Id,
                Description: Id,
                Steps: [
                    {
                        StepId: 's',
                        Title: 'Click',
                        Instruction: 'Click',
                        Kind: 'ClickElement' as const,
                        TargetSelector: '#go',
                    },
                ],
            });
            panel.SelectPlaybook(book('A'));
            const pending = panel.OnExecutePlaybookStep({
                PlaybookID: 'A',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            panel.SelectPlaybook(book('B'));
            release({ Allow: true });
            await pending;
            expect(sendMessage).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels a pending playbook click when perception is suppressed during supervision', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const sendMessage = vi.fn(async () => ({ Success: true }));
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: 1, active: true, url: 'https://app.example.com/' }],
                sendMessage,
            },
        });
        try {
            panel['configureBrowserChannelAdapter']();
            let release!: (decision: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        release = resolve;
                    })
            );
            const book = {
                Id: 'pb-suppress',
                Name: 'Suppress Book',
                Description: 'Suppress test',
                Steps: [
                    {
                        StepId: 's',
                        Title: 'Click',
                        Instruction: 'Click',
                        Kind: 'ClickElement' as const,
                        TargetSelector: '#go',
                    },
                ],
            };
            panel.SelectPlaybook(book);
            const pending = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-suppress',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            panel.OnExposureChange({ target: { value: 'none' } } as unknown as Event);
            release({ Allow: true });
            await pending;
            expect(sendMessage).not.toHaveBeenCalled();

            // Also verify SupportPermissionLevel='Disabled' during supervision cancels dispatch
            panel.OnExposureChange({ target: { value: 'state' } } as unknown as Event);
            let release2!: (decision: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise<{ Allow: boolean }>((resolve) => {
                        release2 = resolve;
                    })
            );
            panel.SelectPlaybook(book);
            const pending2 = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-suppress',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            panel.OnSupportPermissionChange({ target: { value: 'Disabled' } } as unknown as Event);
            release2({ Allow: true });
            await pending2;
            expect(sendMessage).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('scopes conversation hydration to conversation ID and generation and keeps duplicate handoffs idempotent', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let releaseConvA!: () => void;
        const convAGate = new Promise<void>((resolve) => {
            releaseConvA = resolve;
        });
        let releaseConvB!: () => void;
        const convBGate = new Promise<void>((resolve) => {
            releaseConvB = resolve;
        });
        let convBFetchCount = 0;

        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            const bodyStr = typeof init?.body === 'string' ? init.body : '';
            if (urlStr.includes('/graphql') && bodyStr.includes('__typename')) {
                return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
            }
            if (urlStr.includes('/graphql') && bodyStr.includes('RunViewsQuery')) {
                if (bodyStr.includes('MJ: Applications')) {
                    return new Response(
                        JSON.stringify({ data: { RunViews: [{ Success: true, TotalRowCount: 0, Results: [] }] } }),
                        { status: 200 }
                    );
                }
                if (bodyStr.includes("ID = 'conv-a'")) {
                    await convAGate;
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    { Success: true, TotalRowCount: 1, Results: [{ ID: 'conv-a', Name: 'Conversation A' }] },
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [{ ID: 'm-a1', Role: 'AI', Message: 'Stale A message' }],
                                    },
                                ],
                            },
                        }),
                        { status: 200 }
                    );
                }
                if (bodyStr.includes("ID = 'conv-b'")) {
                    convBFetchCount += 1;
                    await convBGate;
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    { Success: true, TotalRowCount: 1, Results: [{ ID: 'conv-b', Name: 'Conversation B' }] },
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [{ ID: 'm-b1', Role: 'User', Message: 'Fresh B message' }],
                                    },
                                ],
                            },
                        }),
                        { status: 200 }
                    );
                }
            }
            return new Response(JSON.stringify({ data: {} }), { status: 200 });
        });

        let runtimeListener:
            | ((msg: { Type: string; Payload?: Record<string, unknown> }, sender: object, reply: (r: object) => void) => void)
            | null = null;
        let storageListener:
            | ((changes: Record<string, { newValue?: Record<string, unknown> }>, area: string) => void)
            | null = null;

        vi.stubGlobal('chrome', {
            runtime: {
                onMessage: {
                    addListener: (
                        fn: (
                            msg: { Type: string; Payload?: Record<string, unknown> },
                            sender: object,
                            reply: (r: object) => void
                        ) => void
                    ) => {
                        runtimeListener = fn;
                    },
                },
            },
            storage: {
                local: { set: vi.fn(), get: (_k: string[], cb: (items: object) => void) => cb({}) },
                onChanged: {
                    addListener: (
                        fn: (changes: Record<string, { newValue?: Record<string, unknown> }>, area: string) => void
                    ) => {
                        storageListener = fn;
                    },
                },
            },
        });

        try {
            panel['wireChromeExtensionListeners']();
            graphqlTestMocks.setupClientOverride = async () => {
                throw new Error('Lightweight mode');
            };
            panel.ConnectedServerUrl = 'https://api.example.com/graphql';
            const initialHydration = panel['applyAuthenticatedSession']({
                Provider: 'Bearer Token',
                IdToken: 'token-1',
                GraphQLUrl: 'https://api.example.com/graphql',
                ActiveConversationId: 'conv-a',
            });

            // Wait until conv-a lightweight fetch is in flight
            await vi.waitFor(() => {
                expect(panel.ActiveConversationId).toBe('conv-a');
                expect(panel.IsConnectingProvider).toBe(false);
            });

            // Worker-committed handoff notification switches to conv-b, followed by duplicate storage.onChanged delivery for conv-b
            runtimeListener!(
                {
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-b',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'EphemeralPayload',
                    },
                },
                {},
                vi.fn()
            );
            expect(panel.ActiveConversationId).toBe('conv-b');
            expect(panel.SyncedLightweightMessages).toEqual([]);
            expect(panel.ActiveConversationName).toBeNull();

            storageListener!(
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            ConversationID: 'conv-b',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'EphemeralPayload',
                        },
                    },
                },
                'local'
            );

            // Resolve conv-a late AFTER conv-b is active -> conv-a messages must be discarded
            releaseConvA();
            await initialHydration;
            expect(panel.ActiveConversationId).toBe('conv-b');
            expect(panel.SyncedLightweightMessages).toEqual([]);
            expect(panel.ActiveConversationName).toBeNull();

            // Resolve conv-b -> duplicate handoff must NOT have cancelled conv-b's load
            releaseConvB();
            await vi.waitFor(() => expect(panel.SyncedLightweightMessages).toHaveLength(1));
            expect(convBFetchCount).toBe(1);
            expect(panel.ActiveConversationName).toBe('Conversation B');
            expect(panel.SyncedLightweightMessages[0].Message).toBe('Fresh B message');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            releaseConvA();
            releaseConvB();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('restricts configured OAuth fallback to exact type and ClientId match across endpoints, scopes, and redirectUri', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            UseChromeIdentityRedirect: false,
            OAuthProviders: [
                {
                    Type: 'okta',
                    DisplayName: 'Explicit Configured Okta',
                    ClientId: 'cfg-okta-explicit',
                    AuthorizationEndpoint: 'https://cfg-explicit.example.com/oauth2/authorize',
                    TokenEndpoint: 'https://cfg-explicit.example.com/oauth2/token',
                    Scopes: ['openid', 'cfg:custom'],
                    RedirectUri: 'https://cfg-explicit.example.com/callback',
                },
            ],
        };
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';

        const launchedUrls: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    providers: [
                        {
                            name: 'Discovered Okta Domain Only',
                            driverClass: 'okta',
                            displayName: 'Discovered Okta',
                            clientId: 'disc-okta-domain-only',
                            domain: 'tenant-discovered.okta.com',
                        },
                    ],
                }),
            }))
        );
        vi.stubGlobal('chrome', {
            runtime: {
                getURL: (p: string) => `chrome-extension://ext-disc/${p}`,
            },
            windows: {
                create: vi.fn(async (opts: { url: string }) => {
                    launchedUrls.push(opts.url);
                    return { id: launchedUrls.length };
                }),
            },
        });

        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.AdditionalDiscoveredProviders).toHaveLength(1);
            await panel.OnLaunchOAuthPopup('okta', panel.AdditionalDiscoveredProviders[0]);

            expect(launchedUrls).toHaveLength(1);
            const parsed = new URL(launchedUrls[0]);
            expect(parsed.origin).toBe('https://tenant-discovered.okta.com');
            expect(parsed.pathname).toBe('/oauth2/v1/authorize');
            expect(parsed.searchParams.get('client_id')).toBe('disc-okta-domain-only');
            expect(parsed.searchParams.get('scope')).toBe('openid profile email');
            expect(parsed.searchParams.get('redirect_uri')).toBe('chrome-extension://ext-disc/oauth-callback');
            expect(launchedUrls[0]).not.toContain('cfg-explicit.example.com');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels a playbook click superseded during tabs.query', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let release!: (tabs: { id: number; url: string }[]) => void;
        const query = vi.fn(
            () =>
                new Promise<{ id: number; url: string }[]>((resolve) => {
                    release = resolve;
                })
        );
        const sendMessage = vi.fn(async () => ({ Success: true }));
        vi.stubGlobal('chrome', { tabs: { query, sendMessage } });
        try {
            panel['configureBrowserChannelAdapter']();
            const book = {
                Id: 'A',
                Name: 'A',
                Description: 'A',
                Steps: [
                    {
                        StepId: 's',
                        Title: 'Click',
                        Instruction: 'Click',
                        Kind: 'ClickElement' as const,
                        TargetSelector: '#go',
                    },
                ],
            };
            panel.SelectPlaybook(book);
            const pending = panel.OnExecutePlaybookStep({
                PlaybookID: 'A',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            await vi.waitFor(() => expect(query).toHaveBeenCalled());
            panel.SelectPlaybook({ ...book, Id: 'B' });
            release([{ id: 1, url: 'https://app.example.org/' }]);
            await pending;
            expect(sendMessage).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels playbook dispatch on tab identity divergence and during content-script reinjection', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let releaseInject!: (res: Array<{ frameId: number }>) => void;
        let queryResult = [{ id: 2, url: 'https://other.example.org/' }];
        const sendMessage = vi.fn(async () => {
            throw new Error('Receiving end does not exist');
        });
        const executeScript = vi.fn(
            () =>
                new Promise<Array<{ frameId: number }>>((resolve) => {
                    releaseInject = resolve;
                })
        );
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => queryResult),
                sendMessage,
            },
            scripting: { executeScript },
        });
        try {
            panel['configureBrowserChannelAdapter']();
            const book = {
                Id: 'TabCheck',
                Name: 'TabCheck',
                Description: 'TabCheck',
                Steps: [
                    {
                        StepId: 's',
                        Title: 'Click',
                        Instruction: 'Click',
                        Kind: 'ClickElement' as const,
                        TargetSelector: '#go',
                    },
                ],
            };
            // Case 1: ActiveTabId was 1 when step started, tabs.query resolves tab 2 -> must NOT sendMessage
            panel.ActiveTabId = 1;
            panel.SelectPlaybook(book);
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'TabCheck',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(sendMessage).not.toHaveBeenCalled();

            // Case 2: Tab matches (id 1), first sendMessage fails, superseded during executeScript reinjection -> no retry sendMessage
            queryResult = [{ id: 1, url: 'https://app.example.org/' }];
            const pendingReinject = panel.OnExecutePlaybookStep({
                PlaybookID: 'TabCheck',
                StepID: 's',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(1));
            expect(sendMessage).toHaveBeenCalledTimes(1);
            panel.SelectPlaybook({ ...book, Id: 'Other' });
            releaseInject([{ frameId: 0 }]);
            await pendingReinject;
            expect(sendMessage).toHaveBeenCalledTimes(1);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('leaves the durable host-sync reply to the worker', () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        type Listener = (
            msg: { Type: string; Payload: { ConversationID: string } },
            sender: object,
            reply: (result: object) => void
        ) => void;
        let listener!: Listener;
        vi.stubGlobal('chrome', {
            runtime: {
                onMessage: {
                    addListener: (fn: Listener) => {
                        listener = fn;
                    },
                },
            },
        });
        try {
            panel['wireChromeExtensionListeners']();
            const reply = vi.fn();
            listener({ Type: 'MJ_EXT_HOST_SYNC', Payload: { ConversationID: 'conv-a' } }, {}, reply);
            expect(reply).not.toHaveBeenCalled();
            expect(panel.ActiveConversationId).toBeNull();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('gives the worker exclusive durable reply ownership when both panel and worker listeners are installed and delays panel update until storage commit', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        type Listener = (
            msg: { Type: string; Payload?: Record<string, unknown> },
            sender: object,
            reply: (result: object) => void
        ) => boolean | void;
        const listeners: Listener[] = [];
        const storageListeners: Array<
            (changes: Record<string, { newValue?: object }>, areaName: string) => void
        > = [];
        let releasePersist!: () => void;
        const persistGate = new Promise<void>((resolve) => {
            releasePersist = resolve;
        });
        const persistedItems: Array<Record<string, object>> = [];

        vi.stubGlobal('chrome', {
            runtime: {
                onMessage: {
                    addListener: (fn: Listener) => {
                        listeners.push(fn);
                    },
                },
            },
            storage: {
                local: {
                    set: vi.fn(async (items: Record<string, object>) => {
                        await persistGate;
                        persistedItems.push(items);
                        for (const sl of storageListeners) {
                            sl({ mj_ext_handoff_session: { newValue: items['mj_ext_handoff_session'] } }, 'local');
                        }
                    }),
                },
                onChanged: {
                    addListener: (
                        fn: (changes: Record<string, { newValue?: object }>, areaName: string) => void
                    ) => {
                        storageListeners.push(fn);
                    },
                },
            },
        });

        try {
            // Install panel listener FIRST, then worker listener SECOND (worst-case race order)
            panel['wireChromeExtensionListeners']();
            const workerListener: Listener = (msg, _sender, sendResponse) => {
                if (msg.Type === 'MJ_EXT_HOST_SYNC' && msg.Payload) {
                    const normalized = { ...msg.Payload, RunPrivacyMode: 'EphemeralPayload' };
                    void Promise.resolve(
                        (globalThis as { chrome?: { storage?: { local?: { set: (items: Record<string, object>) => Promise<void> } } } })
                            .chrome?.storage?.local?.set({ mj_ext_handoff_session: normalized })
                    ).then(() => sendResponse({ Accepted: true, RunPrivacyMode: 'EphemeralPayload' }));
                    return true;
                }
                return false;
            };
            listeners.push(workerListener);

            const acks: Array<object> = [];
            for (const fn of listeners) {
                fn(
                    {
                        Type: 'MJ_EXT_HOST_SYNC',
                        Payload: { ConversationID: 'conv-durable', Origin: 'http://localhost:4201' },
                    },
                    {},
                    (res) => acks.push(res)
                );
            }

            // Before storage persistence finishes: zero replies and panel must NOT have applied uncommitted state
            await Promise.resolve();
            expect(acks).toHaveLength(0);
            expect(panel.ActiveConversationId).toBeNull();

            // Complete worker storage write -> worker emits sole Accepted:true ack and panel receives committed state
            releasePersist();
            await vi.waitFor(() => expect(acks).toHaveLength(1));
            expect(acks[0]).toEqual({ Accepted: true, RunPrivacyMode: 'EphemeralPayload' });
            expect(persistedItems).toHaveLength(1);
            await vi.waitFor(() => expect(panel.ActiveConversationId).toBe('conv-durable'));
        } finally {
            releasePersist();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('re-hydrates same conversation across reauthentication, retries failed queries, and deduplicates provider-ready loads', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: vi.fn(), StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let failFirstLoad = true;
        let convAFetchCount = 0;
        let releaseConfig!: () => void;
        let configCalls = 0;

        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            const bodyStr = typeof init?.body === 'string' ? init.body : '';
            if (urlStr.includes('/graphql') && bodyStr.includes('__typename')) {
                return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
            }
            if (urlStr.includes('/graphql') && bodyStr.includes('RunViewsQuery')) {
                if (bodyStr.includes('MJ: Applications')) {
                    return new Response(
                        JSON.stringify({ data: { RunViews: [{ Success: true, TotalRowCount: 0, Results: [] }] } }),
                        { status: 200 }
                    );
                }
                if (bodyStr.includes("ID = 'conv-a'")) {
                    convAFetchCount += 1;
                    if (failFirstLoad) {
                        return new Response(
                            JSON.stringify({
                                data: {
                                    RunViews: [
                                        { Success: false, ErrorMessage: 'Transient DB error', Results: [] },
                                        { Success: false, ErrorMessage: 'Transient DB error', Results: [] },
                                    ],
                                },
                            }),
                            { status: 200 }
                        );
                    }
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    { Success: true, TotalRowCount: 1, Results: [{ ID: 'conv-a', Name: 'Conv A' }] },
                                    {
                                        Success: true,
                                        TotalRowCount: 1,
                                        Results: [{ ID: 'm-1', Role: 'AI', Message: `Msg ${convAFetchCount}` }],
                                    },
                                ],
                            },
                        }),
                        { status: 200 }
                    );
                }
            }
            return new Response(JSON.stringify({ data: {} }), { status: 200 });
        });

        vi.stubGlobal('chrome', {
            storage: { local: { set: vi.fn(), get: (_k: string[], cb: (items: object) => void) => cb({}) } },
        });

        const configSpy = vi.spyOn(ConversationEngine.Instance, 'Config').mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    configCalls += 1;
                    releaseConfig = () => resolve();
                })
        );

        try {
            graphqlTestMocks.setupClientOverride = async () => {
                throw new Error('Lightweight mode');
            };
            panel.ConnectedServerUrl = 'https://api.example.com/graphql';

            // 1. Failed lightweight RunViews query must NOT mark conv-a loaded -> retry re-fetches
            await panel['applyAuthenticatedSession']({
                Provider: 'Bearer Token',
                IdToken: 'token-1',
                GraphQLUrl: 'https://api.example.com/graphql',
                ActiveConversationId: 'conv-a',
            });
            expect(convAFetchCount).toBe(1);
            expect(panel.SyncedLightweightMessages).toEqual([]);

            failFirstLoad = false;
            await panel['applyHandoffSessionPayload']({
                ConversationID: 'conv-a',
                Origin: 'http://localhost:4201',
            });
            await vi.waitFor(() => expect(panel.SyncedLightweightMessages).toHaveLength(1));
            expect(convAFetchCount).toBe(2);
            expect(panel.SyncedLightweightMessages[0].Message).toBe('Msg 2');

            // 2. Reauthentication with token-2 on the SAME conv-a must reload under new auth generation
            await panel['applyAuthenticatedSession']({
                Provider: 'Bearer Token',
                IdToken: 'token-2',
                GraphQLUrl: 'https://api.example.com/graphql',
                ActiveConversationId: 'conv-a',
            });
            expect(convAFetchCount).toBe(3);

            // 3. Duplicate provider-ready notifications for conv-p while Config(true) is in flight only call Config(true) once
            panel.IsProviderReady = true;
            void panel['applyHandoffSessionPayload']({
                ConversationID: 'conv-p',
                Origin: 'http://localhost:4201',
            });
            void panel['applyHandoffSessionPayload']({
                ConversationID: 'conv-p',
                Origin: 'http://localhost:4201',
            });
            await vi.waitFor(() => expect(configCalls).toBe(1));
            releaseConfig();
            await Promise.resolve();
            expect(configCalls).toBe(1);
        } finally {
            configSpy.mockRestore();
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves persisted handoff ConversationID over older mj_ext_auth_session ConversationID on bootstrap', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StartSession: vi.fn(), StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({
                name: 'Boot User',
                email: 'boot@example.org',
                exp: Math.floor(Date.now() / 1000) + 3600,
            })
        ).toString('base64url');
        const validJwt = `${header}.${payload}.sig`;
        const queriedConvIds: string[] = [];

        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            const bodyStr = typeof init?.body === 'string' ? init.body : '';
            if (urlStr.includes('/graphql') && bodyStr.includes('__typename')) {
                return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
            }
            if (urlStr.includes('/graphql') && bodyStr.includes('RunViewsQuery')) {
                if (bodyStr.includes("ID = 'conv-auth-older'")) {
                    queriedConvIds.push('conv-auth-older');
                }
                if (bodyStr.includes("ID = 'conv-handoff-newer'")) {
                    queriedConvIds.push('conv-handoff-newer');
                }
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: [
                                { Success: true, TotalRowCount: 1, Results: [{ ID: 'conv-handoff-newer', Name: 'Newer Handoff' }] },
                                { Success: true, TotalRowCount: 1, Results: [{ ID: 'm-hn', Role: 'AI', Message: 'Handoff Wins' }] },
                            ],
                        },
                    }),
                    { status: 200 }
                );
            }
            return new Response(JSON.stringify({ data: {} }), { status: 200 });
        });

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                local: {
                    get: vi.fn((_keys: string[], cb: (items: Record<string, object>) => void) => {
                        cb({
                            mj_ext_auth_session: {
                                Provider: 'Bearer Token',
                                IdToken: validJwt,
                                UserName: 'Boot User',
                                Email: 'boot@example.org',
                                GraphQLUrl: 'https://api.example.com/graphql',
                                ActiveConversationId: 'conv-auth-older',
                            },
                            mj_ext_handoff_session: {
                                SessionID: 'sess-handoff',
                                ConversationID: 'conv-handoff-newer',
                                Origin: 'http://localhost:4201',
                                RunPrivacyMode: 'EphemeralPayload',
                            },
                        });
                    }),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
            },
        });

        try {
            graphqlTestMocks.setupClientOverride = async () => {
                throw new Error('Lightweight mode');
            };
            await (Reflect.get(panel, 'initializeMdmAndSession') as () => Promise<void>).call(panel);
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.ActiveConversationId).toBe('conv-handoff-newer');
            expect(queriedConvIds).not.toContain('conv-auth-older');
            expect(queriedConvIds).toContain('conv-handoff-newer');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('rejects omitted and blank catalog client IDs during discovery and launch without inheriting configured providers', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            UseChromeIdentityRedirect: false,
            OAuthProviders: [
                {
                    Type: 'okta',
                    DisplayName: 'Configured Okta',
                    ClientId: 'cfg-okta-id',
                    AuthorizationEndpoint: 'https://cfg-okta.example.com/oauth2/authorize',
                    TokenEndpoint: 'https://cfg-okta.example.com/oauth2/token',
                    Scopes: ['openid', 'cfg:scope'],
                    RedirectUri: 'https://cfg-okta.example.com/callback',
                },
            ],
        };
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';

        const launchedUrls: string[] = [];
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    providers: [
                        { name: 'Okta Omitted ID', driverClass: 'okta', domain: 'omitted.okta.com' },
                        { name: 'Okta Blank ID', driverClass: 'okta', clientId: '   ', domain: 'blank.okta.com' },
                        {
                            name: 'Okta Mismatched ID',
                            driverClass: 'okta',
                            clientId: 'disc-other-id',
                            domain: 'disc-other.okta.com',
                        },
                    ],
                }),
            }))
        );
        vi.stubGlobal('chrome', {
            runtime: { getURL: (p: string) => `chrome-extension://ext-id/${p}` },
            windows: {
                create: vi.fn(async (opts: { url: string }) => {
                    launchedUrls.push(opts.url);
                    return { id: launchedUrls.length };
                }),
            },
        });

        try {
            await panel.OnDiscoverAuthProviders();
            // Omitted and blank client ID entries must not be exposed as discovered providers
            expect(panel.AdditionalDiscoveredProviders.map((d) => d.ClientId)).toEqual(['disc-other-id']);

            // Direct launch of omitted or blank clientId catalog entries must refuse and never inherit cfg-okta-id
            await panel.OnLaunchOAuthPopup('okta', {
                Name: 'Omitted ID',
                Type: 'okta',
                Domain: 'omitted.okta.com',
            });
            await panel.OnLaunchOAuthPopup('okta', {
                Name: 'Blank ID',
                Type: 'okta',
                ClientId: '   ',
                Domain: 'blank.okta.com',
            });
            expect(launchedUrls).toHaveLength(0);

            // Mismatched catalog ClientId launches solely with its own endpoints, never cfg-okta.example.com
            await panel.OnLaunchOAuthPopup('okta', panel.AdditionalDiscoveredProviders[0]);
            expect(launchedUrls).toHaveLength(1);
            expect(launchedUrls[0]).toContain('disc-other.okta.com');
            expect(launchedUrls[0]).not.toContain('cfg-okta.example.com');

            // Intentional configuration-only launch path remains functional
            panel.OnLaunchOAuthProvider(panel.EffectiveOAuthProviders[0]);
            await vi.waitFor(() => expect(launchedUrls).toHaveLength(2));
            expect(launchedUrls[1]).toContain('cfg-okta.example.com');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels a grounded click when its original tab changes during supervision', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let active = 1;
        const sendMessage = vi.fn(async () => ({ Success: false }));
        vi.stubGlobal('chrome', {
            tabs: { query: async () => [{ id: active, url: 'https://example.org/' }], sendMessage },
        });
        try {
            panel['configureBrowserChannelAdapter']();
            panel.ActiveTabId = 1;
            let release!: (value: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise((resolve) => {
                        release = resolve;
                    })
            );
            const pending = panel.OnClickGroundedElement({
                Index: 1,
                Selector: '#go',
            } as Parameters<typeof panel.OnClickGroundedElement>[0]);
            panel.ActiveTabId = active = 2;
            panel['tabActivatedEpoch']++;
            release({ Allow: true });
            await pending;
            expect(sendMessage).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels grounded actions and playbook steps when same-tab navigation occurs during supervision or reinjection', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let currentTabUrl = 'https://example.org/page-1';
        let updatedListener!: (
            tabId: number,
            changeInfo: { status?: string; url?: string },
            tab: { id: number; active: boolean; url: string }
        ) => void;
        let releaseInject!: (res: Array<{ frameId: number }>) => void;
        let shouldThrowFirstSend = false;
        const sendMessage = vi.fn(async () => {
            if (shouldThrowFirstSend) {
                shouldThrowFirstSend = false;
                throw new Error('Receiving end does not exist');
            }
            return { Success: true };
        });
        const executeScript = vi.fn(
            () =>
                new Promise<Array<{ frameId: number }>>((resolve) => {
                    releaseInject = resolve;
                })
        );
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: 1, active: true, url: currentTabUrl }],
                sendMessage,
                onUpdated: {
                    addListener: (fn: typeof updatedListener) => {
                        updatedListener = fn;
                    },
                },
            },
            scripting: { executeScript },
        });

        try {
            panel['wireChromeExtensionListeners']();
            panel['configureBrowserChannelAdapter']();
            panel.ActiveTabId = 1;
            panel.ActiveTabUrl = currentTabUrl;

            // Case 1: Same-tab navigation during supervision of grounded click -> must cancel before sendMessage
            let releaseClickHook!: (value: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise((resolve) => {
                        releaseClickHook = resolve;
                    })
            );
            const pendingClick = panel.OnClickGroundedElement({
                Index: 1,
                Selector: '#go',
            } as Parameters<typeof panel.OnClickGroundedElement>[0]);
            currentTabUrl = 'https://example.org/page-2';
            updatedListener(
                1,
                { status: 'loading', url: currentTabUrl },
                { id: 1, active: true, url: currentTabUrl }
            );
            releaseClickHook({ Allow: true });
            await pendingClick;
            expect(sendMessage).not.toHaveBeenCalled();

            // Case 2: Same-tab navigation during content-script reinjection of playbook step -> must cancel retry sendMessage
            panel.SetPreActSupervisorHook(null);
            panel.ActiveTabUrl = currentTabUrl;
            shouldThrowFirstSend = true;
            panel.SelectPlaybook({
                Id: 'pb-nav',
                Name: 'Same Tab Nav',
                Description: 'Nav guard',
                Steps: [
                    {
                        StepId: 's-1',
                        Title: 'Click',
                        Instruction: 'Click',
                        Kind: 'ClickElement',
                        TargetSelector: '#go',
                    },
                ],
            });
            const pendingStep = panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav',
                StepID: 's-1',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(1));
            expect(sendMessage).toHaveBeenCalledTimes(1);

            currentTabUrl = 'https://example.org/page-3';
            updatedListener(
                1,
                { status: 'loading', url: currentTabUrl },
                { id: 1, active: true, url: currentTabUrl }
            );
            releaseInject([{ frameId: 0 }]);
            await pendingStep;
            expect(sendMessage).toHaveBeenCalledTimes(1);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('clears previous messages when same-conversation reauthentication fails to reload', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        try {
            panel.IsSignedIn = true;
            panel['setActiveConversationSelection']('conv-a');
            panel.SyncedLightweightMessages = [{ ID: 'm', Role: 'AI', Message: 'previous' }];
            panel['connectMjGraphQLProvider'] = async () => {};
            panel['loadInstalledOpenAppMetadata'] = async () => {};
            panel['runViewsViaGraphQL'] = async () => null;
            panel.ScanActiveTab = async () => {};
            await panel['applyAuthenticatedSession']({
                Provider: 'test',
                IdToken: 'second',
                ActiveConversationId: 'conv-a',
            });
            expect(panel.SyncedLightweightMessages).toEqual([]);
            expect(panel.ActiveConversationId).toBe('conv-a');
        } finally {
            panel.ngOnDestroy();
        }
    });

    it('retries lightweight conversation hydration after empty, missing, null, malformed, or mismatched parent rows and caches zero-detail existing conversations', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        type ParentRowCandidate =
            | undefined
            | { ID?: unknown; Name?: string }
            | Record<string, unknown>;
        const scriptedParents: ParentRowCandidate[] = [
            undefined, // empty results
            { Name: 'Missing ID Row' }, // missing ID
            { ID: null, Name: 'Null ID Row' }, // null ID
            { ID: '   ', Name: 'Blank ID Row' }, // whitespace ID
            { ID: 12345, Name: 'Numeric ID Row' }, // malformed non-string ID
            { ID: 'conv-other-id', Name: 'Mismatched ID Row' }, // mismatched ID
            { ID: 'conv-empty-parent', Name: 'Existing Empty Conv' }, // valid matching ID
        ];
        let queryCount = 0;

        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const urlStr = typeof input === 'string' ? input : input.toString();
            const bodyStr = typeof init?.body === 'string' ? init.body : '';
            if (urlStr.includes('/graphql') && bodyStr.includes('RunViewsQuery')) {
                const candidate = scriptedParents[Math.min(queryCount, scriptedParents.length - 1)];
                queryCount += 1;
                if (!candidate) {
                    return new Response(
                        JSON.stringify({
                            data: {
                                RunViews: [
                                    { Success: true, TotalRowCount: 0, Results: [] },
                                    { Success: true, TotalRowCount: 0, Results: [] },
                                ],
                            },
                        }),
                        { status: 200 }
                    );
                }
                return new Response(
                    JSON.stringify({
                        data: {
                            RunViews: [
                                {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [candidate],
                                },
                                {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [{ ID: 'm-detail', Role: 'AI', Message: 'Should not publish on invalid parent' }],
                                },
                            ],
                        },
                    }),
                    { status: 200 }
                );
            }
            return new Response(JSON.stringify({ data: {} }), { status: 200 });
        });

        try {
            panel.IsSignedIn = true;
            panel.IsProviderReady = false;
            panel.ConnectedServerUrl = 'https://api.example.com/graphql';

            // 1-6: Empty, missing, null, blank, malformed, and mismatched parent rows must NOT publish or mark loaded
            for (let attempt = 1; attempt <= 6; attempt++) {
                await panel['applyHandoffSessionPayload']({
                    ConversationID: 'conv-empty-parent',
                    Origin: 'http://localhost:4201',
                });
                await vi.waitFor(() => {
                    expect(queryCount).toBe(attempt);
                    expect(panel['inFlightConversationLoad']).toBeNull();
                });
                expect(panel.ActiveConversationName).toBeNull();
                expect(panel.SyncedLightweightMessages).toEqual([]);
                expect(panel['loadedConversationKey']).toBeNull();
            }

            // 7. Subsequent same-ID notification with matching parent ID retries and publishes
            await panel['applyHandoffSessionPayload']({
                ConversationID: 'conv-empty-parent',
                Origin: 'http://localhost:4201',
            });
            await vi.waitFor(() => expect(panel.ActiveConversationName).toBe('Existing Empty Conv'));
            expect(queryCount).toBe(7);
            expect(panel.SyncedLightweightMessages).toHaveLength(1);
            expect(panel['loadedConversationKey']).not.toBeNull();

            // 8. Final same-ID notification deduplicates now that matching parent row is loaded
            await panel['applyHandoffSessionPayload']({
                ConversationID: 'conv-empty-parent',
                Origin: 'http://localhost:4201',
            });
            await Promise.resolve();
            expect(queryCount).toBe(7);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('filters unusable OAuth providers and normalizes identifiers consistently before rendering', async () => {
        const { ValidateBrandProfileSchema } = await import('@memberjunction/browser-extension-core');
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        try {
            // 1. Direct BrandProfile assignment with whitespace-only ID, endpoint-less auth0, and padded valid okta
            panel.BrandProfile = {
                ...WHITE_LABEL_PROFILE,
                OAuthProviders: [
                    { Type: 'msal', DisplayName: 'Whitespace ID', ClientId: '   ' },
                    { Type: 'auth0', DisplayName: 'Missing Domain Auth0', ClientId: 'auth0-no-domain' },
                    {
                        Type: 'okta',
                        DisplayName: '  Valid Trimmed Okta  ',
                        ClientId: '  okta-client-123  ',
                        Domain: '  tenant.okta.com  ',
                    },
                ],
            };
            panel.DiscoveredProviders = [
                { Name: 'Blank Discovered', Type: 'msal', ClientId: '   ' },
                { Name: 'No Domain Auth0', Type: 'auth0', ClientId: 'disc-auth0-no-domain' },
                {
                    Name: 'Valid Discovered Cognito',
                    Type: 'cognito',
                    ClientId: '  cog-client-456  ',
                    Domain: 'pool.auth.us-east-1.amazoncognito.com',
                },
            ];

            const effective = panel.EffectiveOAuthProviders;
            expect(effective).toHaveLength(1);
            expect(effective[0].ClientId).toBe('okta-client-123');
            expect(effective[0].DisplayName).toBe('Valid Trimmed Okta');
            expect(effective[0].Domain).toBe('tenant.okta.com');
            expect(panel.AdditionalDiscoveredProviders.map((d) => d.Name)).toEqual([
                'Valid Discovered Cognito',
            ]);

            // 2. Core ValidateBrandProfileSchema rejects whitespace-only ClientId and feeds normalized profile into panel
            expect(() =>
                ValidateBrandProfileSchema({
                    ...WHITE_LABEL_PROFILE,
                    OAuthProviders: [{ Type: 'msal', ClientId: '   ' }],
                })
            ).toThrow();
            const validated = ValidateBrandProfileSchema({
                ...WHITE_LABEL_PROFILE,
                OAuthProviders: [
                    {
                        Type: 'okta',
                        DisplayName: '  Normalized Core Okta  ',
                        ClientId: '  norm-okta-cid  ',
                        Domain: '  core.okta.com  ',
                    },
                ],
            });
            panel.BrandProfile = validated;
            expect(panel.EffectiveOAuthProviders).toHaveLength(1);
            expect(panel.EffectiveOAuthProviders[0]).toMatchObject({
                Type: 'okta',
                DisplayName: 'Normalized Core Okta',
                ClientId: 'norm-okta-cid',
                Domain: 'core.okta.com',
            });
        } finally {
            panel.ngOnDestroy();
        }
    });

    it('does not redirect an agent click to a new tab during supervision', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const sendMessage = vi.fn(async () => ({ Success: false }));
        vi.stubGlobal('chrome', {
            tabs: { query: async () => [{ id: 2, url: 'https://example.org/' }], sendMessage },
        });
        try {
            panel['configureBrowserChannelAdapter']();
            panel['wireInProcessBrowserToolBridge']();
            panel.ActiveTabId = 1;
            panel.ActiveTabUrl = 'https://example.org/';
            panel.SetPreActSupervisorHook(async () => {
                panel.ActiveTabId = 2;
                panel['tabActivatedEpoch']++;
                return { Allow: true };
            });
            const done = new Promise<void>((resolve) =>
                document.addEventListener('mj-ext-response', () => resolve(), { once: true })
            );
            document.dispatchEvent(
                new CustomEvent('mj-ext-command', {
                    detail: {
                        RequestId: 'r',
                        Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                        Payload: { CommandType: 'MJ_CS_CLICK_ELEMENT', CommandPayload: { Index: 1 } },
                    },
                })
            );
            await done;
            expect(sendMessage).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('cancels reinjection retry during tabs.get', async () => {
        const panel: ExtensionSidePanelRootComponent = Object.create(
            ExtensionSidePanelRootComponent.prototype
        );
        const url = 'https://example.org/';
        panel.ActiveTabId = 1;
        panel.ActiveTabUrl = url;
        let cancelled = false;
        const sendMessage = vi
            .fn()
            .mockRejectedValueOnce(new Error('missing receiver'))
            .mockResolvedValue({ Success: true });
        vi.stubGlobal('chrome', {
            tabs: {
                sendMessage,
                get: async () => {
                    cancelled = true;
                    return { id: 1, url, active: true };
                },
            },
            scripting: { executeScript: async () => [] },
        });
        try {
            await panel['sendMessageToTab'](
                1,
                url,
                'MJ_CS_CLICK_ELEMENT',
                {},
                { ExpectedTabId: 1, ExpectedUrl: url, IsCancelled: () => cancelled }
            );
            expect(sendMessage).toHaveBeenCalledTimes(1);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('advances a Navigate playbook step when expected navigation fires before tabs.update resolves while rejecting unrelated navigation, tab switches, permission downgrades, and superseded playbooks', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let updatedListener!: (
            tabId: number,
            changeInfo: { status?: string; url?: string },
            tab: { id: number; active: boolean; url: string; windowId?: number }
        ) => void;
        let activeTabUrl = 'https://example.org/start';
        let pendingUpdateCallback: ((tabId: number, url: string) => void) | null = null;
        const tabsUpdate = vi.fn(async (tabId: number, props: { url: string }) => {
            pendingUpdateCallback?.(tabId, props.url);
            return { id: tabId, url: props.url, active: true, windowId: 10 };
        });
        vi.stubGlobal('chrome', {
            tabs: {
                get: async (id: number) => ({ id, url: activeTabUrl, active: true, windowId: 10 }),
                query: async () => [{ id: 1, url: activeTabUrl, active: true, windowId: 10 }],
                update: tabsUpdate,
                sendMessage: vi.fn(async () => null),
                onUpdated: {
                    addListener: (fn: typeof updatedListener) => {
                        updatedListener = fn;
                    },
                },
            },
        });

        try {
            panel['wireChromeExtensionListeners']();
            panel['configureBrowserChannelAdapter']();
            const playbook = {
                Id: 'pb-nav-step',
                Name: 'Nav Flow',
                Description: 'Intentional navigate',
                Steps: [
                    {
                        StepId: 'step-nav',
                        Title: 'Go to Dest',
                        Instruction: 'Navigate',
                        Kind: 'Navigate' as const,
                        NavigateUrl: 'https://example.org/dest',
                    },
                    {
                        StepId: 'step-done',
                        Title: 'Final Step',
                        Instruction: 'Done',
                        Kind: 'HighlightElement' as const,
                        TargetSelector: '#done',
                    },
                ],
            };

            // 1. Expected navigation event fires BEFORE tabs.update resolves -> step advances cleanly
            panel.ActiveTabId = 1;
            panel.ActiveTabUrl = activeTabUrl;
            panel['activeWindowId'] = 10;
            panel.SelectPlaybook(playbook);
            pendingUpdateCallback = (tabId, destUrl) => {
                activeTabUrl = destUrl;
                updatedListener(
                    tabId,
                    { status: 'loading', url: destUrl },
                    { id: tabId, active: true, url: destUrl, windowId: 10 }
                );
            };
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav-step',
                StepID: 'step-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(tabsUpdate).toHaveBeenCalledTimes(1);
            expect(panel.ActivePlaybookStepIndex).toBe(1);

            // 2. Unrelated navigation before tabs.update resolves -> step must NOT advance
            activeTabUrl = 'https://example.org/start';
            panel.ActiveTabUrl = activeTabUrl;
            panel.SelectPlaybook(playbook);
            pendingUpdateCallback = (tabId) => {
                activeTabUrl = 'https://evil.example.org/hijack';
                updatedListener(
                    tabId,
                    { status: 'loading', url: activeTabUrl },
                    { id: tabId, active: true, url: activeTabUrl, windowId: 10 }
                );
            };
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav-step',
                StepID: 'step-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(0);

            // 3. Tab switch during tabs.update -> step must NOT advance
            activeTabUrl = 'https://example.org/start';
            panel.ActiveTabUrl = activeTabUrl;
            panel.SelectPlaybook(playbook);
            pendingUpdateCallback = () => {
                panel.ActiveTabId = 2;
                panel['tabActivatedEpoch'] += 1;
            };
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav-step',
                StepID: 'step-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(0);

            // 4. Permission downgrade during tabs.update -> step must NOT advance
            panel.ActiveTabId = 1;
            activeTabUrl = 'https://example.org/start';
            panel.ActiveTabUrl = activeTabUrl;
            panel.SupportPermissionLevel = 'ActSupervised';
            panel.SelectPlaybook(playbook);
            const dispatchSupportChange = (value: string): void => {
                const select = document.createElement('select');
                const opt = document.createElement('option');
                opt.value = value;
                select.appendChild(opt);
                select.value = value;
                const changeEv = new Event('change');
                Object.defineProperty(changeEv, 'target', { value: select });
                panel.OnSupportPermissionChange(changeEv);
            };
            pendingUpdateCallback = (tabId, destUrl) => {
                updatedListener(
                    tabId,
                    { status: 'loading', url: destUrl },
                    { id: tabId, active: true, url: destUrl, windowId: 10 }
                );
                dispatchSupportChange('SeeOnly');
            };
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav-step',
                StepID: 'step-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(0);

            // 5. Superseded playbook during tabs.update -> step must NOT advance
            panel.SupportPermissionLevel = 'ActSupervised';
            (
                Reflect.get(panel, 'browserChannel') as {
                    SetSupportPermissionPolicy: (p: { UserRequestedLevel: 'ActSupervised' }) => void;
                }
            ).SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised' });
            activeTabUrl = 'https://example.org/start';
            panel.ActiveTabUrl = activeTabUrl;
            panel.SelectPlaybook(playbook);
            pendingUpdateCallback = () => {
                panel.SelectPlaybook({ ...playbook, Id: 'pb-other' });
            };
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'pb-nav-step',
                StepID: 'step-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.SelectedPlaybook?.Id).toBe('pb-other');
            expect(panel.ActivePlaybookStepIndex).toBe(0);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves an in-flight active-tab action when background tabs or other windows navigate', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let updatedListener!: (
            tabId: number,
            changeInfo: { status?: string; url?: string },
            tab: { id: number; active: boolean; url: string; windowId?: number }
        ) => void;
        let runtimeListener!: (
            message: {
                Type?: string;
                Reason?: 'activated' | 'updated';
                Active?: boolean;
                TabId?: number;
                WindowId?: number;
                Url?: string;
            },
            sender: object,
            sendResponse: () => void
        ) => void;
        const sendMessage = vi.fn(async () => ({ Success: true }));
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [{ id: 1, active: true, windowId: 10, url: 'https://example.org/active' }],
                sendMessage,
                onUpdated: {
                    addListener: (fn: typeof updatedListener) => {
                        updatedListener = fn;
                    },
                },
            },
            runtime: {
                onMessage: {
                    addListener: (fn: typeof runtimeListener) => {
                        runtimeListener = fn;
                    },
                },
            },
        });

        try {
            panel['wireChromeExtensionListeners']();
            panel['configureBrowserChannelAdapter']();
            panel.ActiveTabId = 1;
            panel.ActiveTabUrl = 'https://example.org/active';
            panel['activeWindowId'] = 10;

            let releaseSupervisor!: (decision: { Allow: boolean }) => void;
            panel.SetPreActSupervisorHook(
                () =>
                    new Promise((resolve) => {
                        releaseSupervisor = resolve;
                    })
            );

            const pendingClick = panel.OnClickGroundedElement({
                Index: 1,
                Selector: '#submit',
            } as Parameters<typeof panel.OnClickGroundedElement>[0]);

            // Background tab #2 in same window navigates
            updatedListener(
                2,
                { status: 'loading', url: 'https://bg.example.org/' },
                { id: 2, active: false, windowId: 10, url: 'https://bg.example.org/' }
            );
            // Active tab #99 in a different window #20 navigates
            updatedListener(
                99,
                { status: 'loading', url: 'https://other-win.example.org/' },
                { id: 99, active: true, windowId: 20, url: 'https://other-win.example.org/' }
            );
            // Worker notification for background tab #2 or other window #20
            runtimeListener(
                {
                    Type: 'MJ_EXT_ACTIVE_TAB_UPDATED',
                    Reason: 'updated',
                    Active: false,
                    TabId: 2,
                    WindowId: 10,
                    Url: 'https://bg.example.org/',
                },
                {},
                vi.fn()
            );
            runtimeListener(
                {
                    Type: 'MJ_EXT_ACTIVE_TAB_UPDATED',
                    Reason: 'activated',
                    TabId: 99,
                    WindowId: 20,
                    Url: 'https://other-win.example.org/',
                },
                {},
                vi.fn()
            );

            releaseSupervisor({ Allow: true });
            await pendingClick;
            expect(sendMessage).toHaveBeenCalledTimes(1);
            expect(sendMessage).toHaveBeenCalledWith(
                1,
                expect.objectContaining({ Type: 'MJ_CS_CLICK_ELEMENT' }),
                { frameId: 0 }
            );
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('rejects superseded worker handoff storage events and records only authoritative committed handoff state in panel history', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const observedConversationIds: Array<string | null> = [];
        const originalApply = panel['applyHandoffSessionPayload'].bind(panel);
        panel['applyHandoffSessionPayload'] = async (
            payload: Parameters<typeof originalApply>[0],
            opts?: Parameters<typeof originalApply>[1]
        ) => {
            await originalApply(payload, opts);
            observedConversationIds.push(panel.ActiveConversationId);
        };

        let storageListener!: (
            changes: Record<string, { newValue?: object }>,
            areaName: string
        ) => void;
        let runtimeListener!: (
            msg: { Type?: string; Payload?: Record<string, unknown> },
            sender: object,
            reply: () => void
        ) => void;
        vi.stubGlobal('chrome', {
            storage: {
                onChanged: {
                    addListener: (fn: typeof storageListener) => {
                        storageListener = fn;
                    },
                },
            },
            runtime: {
                onMessage: {
                    addListener: (fn: typeof runtimeListener) => {
                        runtimeListener = fn;
                    },
                },
            },
        });

        try {
            panel['wireChromeExtensionListeners']();

            // 1. Superseded worker storage.onChanged event for 'A' arrives first -> must NOT reach panel state
            storageListener(
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            ConversationID: 'conv-superseded-A',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'EphemeralPayload',
                            HandoffGeneration: 1,
                            AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
                        },
                    },
                },
                'local'
            );
            await Promise.resolve();
            expect(observedConversationIds).toEqual([]);
            expect(panel.ActiveConversationId).toBeNull();

            // 2. Authoritative storage.onChanged + MJ_EXT_HANDOFF_COMMITTED for 'C' arrives
            storageListener(
                {
                    mj_ext_handoff_session: {
                        newValue: {
                            ConversationID: 'conv-winner-C',
                            Origin: 'http://localhost:4201',
                            RunPrivacyMode: 'EphemeralPayload',
                            HandoffGeneration: 3,
                            AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
                        },
                    },
                },
                'local'
            );
            runtimeListener(
                {
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-winner-C',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'EphemeralPayload',
                        HandoffGeneration: 3,
                        AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
                    },
                },
                {},
                vi.fn()
            );
            await Promise.resolve();

            // 3. Stale out-of-order MJ_EXT_HANDOFF_COMMITTED with lower generation is also rejected
            runtimeListener(
                {
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-stale-B',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'Standard',
                        HandoffGeneration: 2,
                        AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
                    },
                },
                {},
                vi.fn()
            );
            await Promise.resolve();

            expect(observedConversationIds).toEqual(['conv-winner-C']);
            expect(panel.ActiveConversationId).toBe('conv-winner-C');
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('skips malformed and wrong-type OAuth catalog entries during discovery and getter evaluation while retaining valid providers', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            OAuthProviders: [],
        };
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';

        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: true,
                json: async () => ({
                    providers: [
                        null,
                        42,
                        { name: 123, driverClass: 'okta', clientId: 'bad-name', domain: 'bad.okta.com' },
                        { name: 'BadDriverType', driverClass: { kind: 'okta' }, clientId: 'bad-driver', domain: 'bad.okta.com' },
                        { name: 'BadClientIdType', driverClass: 'okta', clientId: 999, domain: 'bad.okta.com' },
                        { name: 'BadScopesType', driverClass: 'okta', clientId: 'bad-scopes', domain: 'bad.okta.com', scopes: 'openid' },
                        { name: 'BadScopeElem', driverClass: 'okta', clientId: 'bad-scope-el', domain: 'bad.okta.com', scopes: ['openid', 123] },
                        { name: 'BadEndpointType', driverClass: 'custom-oidc', clientId: 'bad-ep', clientConfiguration: { authorizationEndpoint: 123, tokenEndpoint: 'https://idp.example.com/token' } },
                        { name: 'BadMsalAuthority', driverClass: 'msal', clientId: 'bad-msal', clientConfiguration: { authority: 'javascript:alert(1)' } },
                        {
                            name: 'Valid Okta',
                            displayName: '  Acme Okta SSO  ',
                            driverClass: 'okta',
                            clientId: '  valid-okta-1  ',
                            domain: '  acme.okta.com  ',
                            scopes: [' openid ', 'profile'],
                        },
                        {
                            name: 'Valid Entra',
                            displayName: 'Microsoft Entra',
                            driverClass: 'msal',
                            clientId: 'valid-msal-1',
                        },
                    ],
                }),
            }))
        );

        try {
            await panel.OnDiscoverAuthProviders();
            expect(panel.AdditionalDiscoveredProviders.map((d) => d.Name)).toEqual([
                'Valid Okta',
                'Valid Entra',
            ]);
            expect(panel.AdditionalDiscoveredProviders[0]).toMatchObject({
                DisplayName: 'Acme Okta SSO',
                ClientId: 'valid-okta-1',
                Domain: 'acme.okta.com',
                Scopes: ['openid', 'profile'],
            });

            // Also verify direct malformed entries in DiscoveredProviders do not crash AdditionalDiscoveredProviders
            const tamperedEntry: Record<string, string | number | number[]> = {
                Name: 'Tampered',
                Type: 'okta',
                ClientId: 12345,
                Scopes: [42],
            };
            Reflect.set(panel, 'DiscoveredProviders', [...panel.DiscoveredProviders, tamperedEntry]);
            expect(panel.AdditionalDiscoveredProviders.map((d) => d.Name)).toEqual([
                'Valid Okta',
                'Valid Entra',
            ]);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('clears a peer panel when shared sessions are removed', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const p = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const changed = vi.fn();
        const message = vi.fn();
        const sendMessage = vi.fn(async () => undefined);
        const removeStorage = vi.fn();
        vi.stubGlobal('chrome', {
            storage: {
                local: { remove: removeStorage },
                onChanged: { addListener: changed },
            },
            runtime: {
                sendMessage,
                onMessage: { addListener: message },
            },
        });
        try {
            p['wireChromeExtensionListeners']();
            p.IsSignedIn = true;
            p.ActiveConversationId = 'shared';
            p.RunPrivacyMode = 'Standard';
            const preSignOutHydrationSeq = p['sessionHydrationSeq'];
            const preSignOutConvLoadSeq = p['conversationLoadSeq'];
            changed.mock.calls[0][0](
                {
                    mj_ext_auth_session: { oldValue: {} },
                    mj_ext_handoff_session: { oldValue: { ConversationID: 'shared' } },
                },
                'local'
            );
            message.mock.calls[0][0]({ Type: 'MJ_EXT_SIGN_OUT' }, {}, vi.fn());
            await Promise.resolve();
            expect(p.IsSignedIn).toBe(false);
            expect(p.ActiveConversationId).toBeNull();
            expect(p.RunPrivacyMode).toBe('EphemeralPayload');
            expect(p['sessionHydrationSeq']).toBeGreaterThan(preSignOutHydrationSeq);
            expect(p['conversationLoadSeq']).toBeGreaterThan(preSignOutConvLoadSeq);
            expect(sendMessage).not.toHaveBeenCalled();
            expect(removeStorage).not.toHaveBeenCalled();

            // Also verify MJ_EXT_SIGN_OUT alone clears peer panel without rebroadcasting
            p.IsSignedIn = true;
            p.ActiveConversationId = 'shared-2';
            p.RunPrivacyMode = 'Standard';
            message.mock.calls[0][0]({ Type: 'MJ_EXT_SIGN_OUT' }, {}, vi.fn());
            expect(p.IsSignedIn).toBe(false);
            expect(p.ActiveConversationId).toBeNull();
            expect(p.RunPrivacyMode).toBe('EphemeralPayload');
            expect(sendMessage).not.toHaveBeenCalled();
            expect(removeStorage).not.toHaveBeenCalled();
        } finally {
            p.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('accepts intentional agent navigation when loading fires before tabs.update resolves while rejecting hijacks, tab switches, pre-dispatch drift, and policy downgrades', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let updatedListener!: (
            tabId: number,
            changeInfo: { status?: string; url?: string },
            tab: { id: number; active: boolean; url: string; windowId?: number }
        ) => void;
        let activeTabUrl = 'https://agent-nav.example.org/start';
        let pendingUpdateCallback: ((tabId: number, url: string) => void) | null = null;
        const tabsUpdate = vi.fn(async (tabId: number, props: { url: string }) => {
            pendingUpdateCallback?.(tabId, props.url);
            return { id: tabId, url: props.url, active: true, windowId: 10 };
        });
        vi.stubGlobal('chrome', {
            tabs: {
                get: async (id: number) => ({ id, url: activeTabUrl, active: true, windowId: 10 }),
                query: async () => [{ id: 1, url: activeTabUrl, active: true, windowId: 10 }],
                update: tabsUpdate,
                sendMessage: vi.fn(async () => null),
                onUpdated: {
                    addListener: (fn: typeof updatedListener) => {
                        updatedListener = fn;
                    },
                },
            },
        });

        const dispatchAgentNavigate = (url: string): Promise<Record<string, unknown>> =>
            new Promise((resolve) => {
                const reqId = `nav-${Math.random().toString(36).slice(2)}`;
                const handler = (ev: Event) => {
                    const detail = (ev as CustomEvent<{ RequestId?: string; Result?: Record<string, unknown> }>).detail;
                    if (detail?.RequestId === reqId) {
                        document.removeEventListener('mj-ext-response', handler);
                        resolve(detail.Result ?? {});
                    }
                };
                document.addEventListener('mj-ext-response', handler);
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: reqId,
                            Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                            Payload: {
                                CommandType: 'MJ_CS_NAVIGATE',
                                CommandPayload: { Url: url },
                            },
                        },
                    })
                );
            });

        try {
            panel['wireChromeExtensionListeners']();
            panel['wireInProcessBrowserToolBridge']();
            panel['configureBrowserChannelAdapter']();

            const resetSupervised = (url: string): void => {
                activeTabUrl = url;
                panel.ActiveTabId = 1;
                panel.ActiveTabUrl = url;
                panel['activeWindowId'] = 10;
                panel['committedSnapshotUrl'] = url;
                panel['domainRequestedContextHostname'] = 'agent-nav.example.org';
                panel['requestedExposureMode'] = 'pixels';
                panel['requestedSupportPermissionLevel'] = 'ActSupervised';
                panel.SupportPermissionLevel = 'ActSupervised';
                panel.ExposureMode = 'pixels';
                (
                    Reflect.get(panel, 'browserChannel') as {
                        ApplyExposure: (p: { User: 'pixels' }) => void;
                        SetSupportPermissionPolicy: (p: { UserRequestedLevel: 'ActSupervised' }) => void;
                    }
                ).ApplyExposure({ User: 'pixels' });
                (
                    Reflect.get(panel, 'browserChannel') as {
                        SetSupportPermissionPolicy: (p: { UserRequestedLevel: 'ActSupervised' }) => void;
                    }
                ).SetSupportPermissionPolicy({ UserRequestedLevel: 'ActSupervised' });
            };

            // 1. Expected loading event fires before tabs.update resolves -> succeeds cleanly
            resetSupervised('https://agent-nav.example.org/start');
            pendingUpdateCallback = (tabId, destUrl) => {
                activeTabUrl = destUrl;
                updatedListener(
                    tabId,
                    { status: 'loading', url: destUrl },
                    { id: tabId, active: true, url: destUrl, windowId: 10 }
                );
            };
            const okResult = await dispatchAgentNavigate('https://agent-nav.example.org/dest');
            expect(okResult).toMatchObject({ url: 'https://agent-nav.example.org/dest' });
            expect(okResult['Success']).not.toBe(false);
            expect(okResult['ErrorCode']).toBeUndefined();

            // 2. Original page drifted before dispatch -> rejected before tabs.update is called
            resetSupervised('https://agent-nav.example.org/start');
            const callsBeforeDrift = tabsUpdate.mock.calls.length;
            activeTabUrl = 'https://agent-nav.example.org/already-navigated-away';
            const driftResult = await dispatchAgentNavigate('https://agent-nav.example.org/dest');
            expect(driftResult).toMatchObject({
                Success: false,
                ErrorCode: 'operation_superseded',
            });
            expect(tabsUpdate.mock.calls.length).toBe(callsBeforeDrift);

            // 3. Unrelated navigation before tabs.update resolves -> rejected as superseded
            resetSupervised('https://agent-nav.example.org/start');
            pendingUpdateCallback = (tabId) => {
                activeTabUrl = 'https://evil.example.org/hijack';
                updatedListener(
                    tabId,
                    { status: 'loading', url: activeTabUrl },
                    { id: tabId, active: true, url: activeTabUrl, windowId: 10 }
                );
            };
            const hijackResult = await dispatchAgentNavigate('https://agent-nav.example.org/dest');
            expect(hijackResult).toMatchObject({
                Success: false,
                ErrorCode: 'operation_superseded',
            });

            // 4. Tab switch before tabs.update resolves -> rejected as superseded
            resetSupervised('https://agent-nav.example.org/start');
            pendingUpdateCallback = () => {
                panel.ActiveTabId = 2;
                panel['tabActivatedEpoch'] += 1;
            };
            const tabSwitchResult = await dispatchAgentNavigate('https://agent-nav.example.org/dest');
            expect(tabSwitchResult).toMatchObject({
                Success: false,
                ErrorCode: 'operation_superseded',
            });

            // 5. Policy downgrade before tabs.update resolves -> rejected
            resetSupervised('https://agent-nav.example.org/start');
            pendingUpdateCallback = (tabId, destUrl) => {
                updatedListener(
                    tabId,
                    { status: 'loading', url: destUrl },
                    { id: tabId, active: true, url: destUrl, windowId: 10 }
                );
                const select = document.createElement('select');
                const opt = document.createElement('option');
                opt.value = 'SeeOnly';
                select.appendChild(opt);
                select.value = 'SeeOnly';
                const changeEv = new Event('change');
                Object.defineProperty(changeEv, 'target', { value: select });
                panel.OnSupportPermissionChange(changeEv);
            };
            const downgradeResult = await dispatchAgentNavigate('https://agent-nav.example.org/dest');
            expect(downgradeResult).toMatchObject({ Success: false });
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('keeps progress after a cross-site Navigate', async () => {
        const i = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(i, () => new ExtensionSidePanelRootComponent());
        let url = 'https://a.example/start';
        const tab = () => ({ id: 1, active: true, url });
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [tab()],
                get: async () => tab(),
                update: async (_id: number, x: { url: string }) => {
                    url = x.url;
                    return tab();
                },
                sendMessage: async () => ({
                    Url: url,
                    Hostname: new URL(url).hostname,
                    Title: 'Demo',
                    InteractiveElements: [],
                    CapturedSignals: {},
                }),
            },
        });
        try {
            p['configureBrowserChannelAdapter']();
            p['allConfiguredPlaybooks'] = [
                {
                    Id: 'p',
                    Name: 'P',
                    Description: 'Demo',
                    Steps: [
                        {
                            Kind: 'Navigate',
                            StepId: 'go',
                            Title: 'Go',
                            Instruction: 'Go',
                            NavigateUrl: 'https://b.example/end',
                        },
                        {
                            Kind: 'WaitForUserAction',
                            StepId: 'done',
                            Title: 'Done',
                            Instruction: 'Done',
                        },
                    ],
                },
            ];
            await p.ScanActiveTab();
            await p.OnExecutePlaybookStep({
                PlaybookID: 'p',
                StepID: 'go',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(p.ActivePlaybookStepIndex).toBe(1);
            await p.ScanActiveTab();
            expect(p.ActivePlaybookStepIndex).toBe(1);
        } finally {
            p.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves cross-site Navigate progress across origin UrlPatterns while resetting on unrelated navigation, selection change, unavailable tab, and permission downgrade', async () => {
        const i = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: {} },
            ],
        });
        const p = runInInjectionContext(i, () => new ExtensionSidePanelRootComponent());
        let url: string | null = 'https://a.example/start';
        let activeTabId = 1;
        const makeTab = () => (url ? { id: activeTabId, active: true, url } : null);
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => {
                    const t = makeTab();
                    return t ? [t] : [];
                },
                get: async () => makeTab(),
                update: async (_id: number, x: { url: string }) => {
                    url = x.url;
                    return makeTab();
                },
                sendMessage: async () =>
                    url
                        ? {
                              Url: url,
                              Hostname: new URL(url).hostname,
                              Title: 'Demo',
                              InteractiveElements: [],
                              CapturedSignals: {},
                          }
                        : null,
            },
        });
        try {
            p['configureBrowserChannelAdapter']();
            const originScopedPlaybook = {
                Id: 'p-cross',
                Name: 'Cross',
                Description: 'Cross-site demo',
                UrlPatterns: ['a.example'],
                Steps: [
                    {
                        Kind: 'Navigate' as const,
                        StepId: 'go',
                        Title: 'Go',
                        Instruction: 'Go',
                        NavigateUrl: 'https://b.example/end',
                    },
                    {
                        Kind: 'WaitForUserAction' as const,
                        StepId: 'done',
                        Title: 'Done',
                        Instruction: 'Done',
                    },
                ],
            };
            p['allConfiguredPlaybooks'] = [originScopedPlaybook];

            // 1. Expected cross-site Navigate preserves origin-scoped playbook and step index
            await p.ScanActiveTab();
            await p.OnExecutePlaybookStep({
                PlaybookID: 'p-cross',
                StepID: 'go',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(p.ActivePlaybookStepIndex).toBe(1);
            await p.ScanActiveTab();
            expect(p.SelectedPlaybook?.Id).toBe('p-cross');
            expect(p.ActivePlaybookStepIndex).toBe(1);

            // 2. Unrelated navigation resets progress
            url = 'https://unrelated.example/away';
            await p.ScanActiveTab();
            expect(p.ActivePlaybookStepIndex).toBe(0);

            // 3. Selection change resets progress
            url = 'https://a.example/start';
            await p.ScanActiveTab();
            await p.OnExecutePlaybookStep({
                PlaybookID: 'p-cross',
                StepID: 'go',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(p.ActivePlaybookStepIndex).toBe(1);
            p.SelectPlaybook({ ...originScopedPlaybook, Id: 'p-other' });
            expect(p.SelectedPlaybook?.Id).toBe('p-other');
            expect(p.ActivePlaybookStepIndex).toBe(0);

            // 4. Unavailable tab clears playbook and progress
            p.SelectPlaybook(originScopedPlaybook);
            url = null;
            await p.ScanActiveTab();
            expect(p.SelectedPlaybook).toBeNull();
            expect(p.ActivePlaybookStepIndex).toBe(0);

            // 5. Permission downgrade to Disabled clears playbook and progress
            url = 'https://a.example/start';
            await p.ScanActiveTab();
            await p.OnExecutePlaybookStep({
                PlaybookID: 'p-cross',
                StepID: 'go',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(p.ActivePlaybookStepIndex).toBe(1);
            p.ManagedPolicy = { LockedSupportPermissionCeiling: 'Disabled' };
            p['applyMdmPolicyPrecedence']();
            expect(p.SelectedPlaybook).toBeNull();
            expect(p.ActivePlaybookStepIndex).toBe(0);
        } finally {
            p.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('orders persisted bootstrap handoffs against live events before and after bootstrap while honoring explicit sign-out', async () => {
        const makePanel = () => {
            const i = Injector.create({
                providers: [
                    { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                    { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                    { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
                ],
            });
            return runInInjectionContext(i, () => new ExtensionSidePanelRootComponent());
        };

        // Case A: Stale live event (gen 2) arrives BEFORE bootstrap storage.get resolves with newer persisted gen 7;
        // then stale live event (gen 4) arrives AFTER bootstrap completes -> both stale events lose to gen 7
        {
            const p = makePanel();
            let runtimeListener!: (m: { Type?: string; Payload?: object }) => void;
            let resolveStorage!: (items: Record<string, object>) => void;
            vi.stubGlobal('chrome', {
                tabs: { query: async () => [] },
                runtime: {
                    onMessage: {
                        addListener: (fn: typeof runtimeListener) => {
                            runtimeListener = fn;
                        },
                    },
                },
                storage: {
                    local: {
                        get: (_keys: string[], cb: (items: Record<string, object>) => void) => {
                            resolveStorage = cb;
                        },
                    },
                },
            });
            try {
                p['wireChromeExtensionListeners']();
                const bootPromise = p['initializeSessionAndScan']();
                await vi.waitFor(() => expect(resolveStorage).toBeTypeOf('function'));

                // Stale live event before bootstrap completes
                runtimeListener({
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-stale-2',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'Standard',
                        HandoffGeneration: 2,
                    },
                });
                await Promise.resolve();
                expect(p.ActiveConversationId).toBe('conv-stale-2');

                resolveStorage({
                    mj_ext_handoff_session: {
                        ConversationID: 'conv-persisted-7',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'EphemeralPayload',
                        HandoffGeneration: 7,
                    },
                });
                await bootPromise;

                expect(p.ActiveConversationId).toBe('conv-persisted-7');
                expect(p.RunPrivacyMode).toBe('EphemeralPayload');

                // Stale live event after bootstrap completes (gen 4 < persisted gen 7) is rejected
                runtimeListener({
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-stale-4',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'Standard',
                        HandoffGeneration: 4,
                    },
                });
                await Promise.resolve();
                expect(p.ActiveConversationId).toBe('conv-persisted-7');
                expect(p.RunPrivacyMode).toBe('EphemeralPayload');
            } finally {
                p.ngOnDestroy();
                vi.unstubAllGlobals();
            }
        }

        // Case B: Newer live event (gen 9) arrives BEFORE bootstrap resolves with stale persisted gen 3 -> live gen 9 wins
        {
            const p = makePanel();
            let runtimeListener!: (m: { Type?: string; Payload?: object }) => void;
            let resolveStorage!: (items: Record<string, object>) => void;
            vi.stubGlobal('chrome', {
                tabs: { query: async () => [] },
                runtime: {
                    onMessage: {
                        addListener: (fn: typeof runtimeListener) => {
                            runtimeListener = fn;
                        },
                    },
                },
                storage: {
                    local: {
                        get: (_keys: string[], cb: (items: Record<string, object>) => void) => {
                            resolveStorage = cb;
                        },
                    },
                },
            });
            try {
                p['wireChromeExtensionListeners']();
                const bootPromise = p['initializeSessionAndScan']();
                await vi.waitFor(() => expect(resolveStorage).toBeTypeOf('function'));

                runtimeListener({
                    Type: 'MJ_EXT_HANDOFF_COMMITTED',
                    Payload: {
                        ConversationID: 'conv-live-9',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'EphemeralPayload',
                        HandoffGeneration: 9,
                    },
                });
                await Promise.resolve();

                resolveStorage({
                    mj_ext_handoff_session: {
                        ConversationID: 'conv-persisted-3',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'Standard',
                        HandoffGeneration: 3,
                    },
                });
                await bootPromise;

                expect(p.ActiveConversationId).toBe('conv-live-9');
                expect(p.RunPrivacyMode).toBe('EphemeralPayload');
            } finally {
                p.ngOnDestroy();
                vi.unstubAllGlobals();
            }
        }

        // Case C: Explicit sign-out during bootstrap prevents persisted handoff from restoring session
        {
            const p = makePanel();
            let resolveStorage!: (items: Record<string, object>) => void;
            vi.stubGlobal('chrome', {
                tabs: { query: async () => [] },
                runtime: { onMessage: { addListener: vi.fn() } },
                storage: {
                    local: {
                        get: (_keys: string[], cb: (items: Record<string, object>) => void) => {
                            resolveStorage = cb;
                        },
                        remove: vi.fn(),
                    },
                },
            });
            try {
                const bootPromise = p['initializeSessionAndScan']();
                await vi.waitFor(() => expect(resolveStorage).toBeTypeOf('function'));
                p.OnSignOut();
                resolveStorage({
                    mj_ext_handoff_session: {
                        ConversationID: 'conv-signed-out',
                        Origin: 'http://localhost:4201',
                        RunPrivacyMode: 'Standard',
                        HandoffGeneration: 15,
                    },
                });
                await bootPromise;
                expect(p.ActiveConversationId).toBeNull();
                expect(p.IsSignedIn).toBe(false);
            } finally {
                p.ngOnDestroy();
                vi.unstubAllGlobals();
            }
        }
    });

    it('preserves preexisting authenticated panel state when worker rolls back a delayed superseded write after replacement rejection', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());

        const storageListeners: Array<
            (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
        > = [];
        const runtimeListeners: Array<
            (msg: { Type?: string; Payload?: object }, sender: object, reply: (r: object) => void) => void
        > = [];
        const db: Record<string, unknown> = {
            mj_ext_auth_session: {
                Provider: 'Entra',
                IdToken: 'token-valid',
                UserName: 'Alice',
                Email: 'alice@example.com',
                GraphQLUrl: 'https://api.example.com/graphql',
                ExplorerOrigin: 'https://portal.example.com',
            },
        };

        const emitStorageChanged = (
            changes: Record<string, { oldValue?: unknown; newValue?: unknown }>
        ) => {
            for (const fn of storageListeners) {
                fn(changes, 'local');
            }
        };

        vi.stubGlobal('chrome', {
            tabs: { query: async () => [] },
            storage: {
                onChanged: {
                    addListener: (fn: (typeof storageListeners)[number]) => storageListeners.push(fn),
                },
                local: {
                    get: async () => ({ ...db }),
                    remove: async () => {},
                },
            },
            runtime: {
                onMessage: {
                    addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn),
                },
                sendMessage: async () => {},
            },
        });

        try {
            panel['wireChromeExtensionListeners']();

            // Preexisting authenticated panel state
            panel.IsSignedIn = true;
            panel.SignedInUserDisplay = 'Alice';
            panel.ActiveConversationId = 'conv-preexisting';

            const stagedSupersededHandoff = {
                ConversationID: 'conv-delayed-A',
                RunPrivacyMode: 'EphemeralPayload',
                HandoffGeneration: 1,
                AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
            };

            // 1. Delayed superseded write lands in storage (authoritative channel never emits MJ_EXT_HANDOFF_COMMITTED for it)
            db['mj_ext_handoff_session'] = stagedSupersededHandoff;
            emitStorageChanged({
                mj_ext_handoff_session: { oldValue: undefined, newValue: stagedSupersededHandoff },
            });
            await Promise.resolve();
            expect(panel.ActiveConversationId).toBe('conv-preexisting');

            // 2. Replacement fails -> worker emits rollback notification and removes uncommitted mj_ext_handoff_session
            for (const fn of runtimeListeners) {
                fn(
                    {
                        Type: 'MJ_EXT_HANDOFF_ROLLED_BACK',
                        Payload: { HandoffGeneration: 1 },
                    },
                    {},
                    vi.fn()
                );
            }
            delete db['mj_ext_handoff_session'];
            emitStorageChanged({
                mj_ext_handoff_session: { oldValue: stagedSupersededHandoff, newValue: undefined },
            });
            await Promise.resolve();

            // Preexisting authenticated panel state MUST be preserved
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.SignedInUserDisplay).toBe('Alice');
            expect(panel.ActiveConversationId).toBe('conv-preexisting');

            // Also verify rollback removal without prior runtime message still preserves preexisting panel state
            const stagedSecond = {
                ConversationID: 'conv-delayed-A2',
                RunPrivacyMode: 'EphemeralPayload',
                HandoffGeneration: 2,
                AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
            };
            emitStorageChanged({
                mj_ext_handoff_session: { oldValue: stagedSecond, newValue: undefined },
            });
            await Promise.resolve();
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.ActiveConversationId).toBe('conv-preexisting');

            // 3. Subsequent genuine sign-out still clears peer panel state
            emitStorageChanged({
                mj_ext_auth_session: { oldValue: db['mj_ext_auth_session'], newValue: undefined },
                mj_ext_handoff_session: { oldValue: { ConversationID: 'conv-preexisting' }, newValue: undefined },
            });
            for (const fn of runtimeListeners) {
                fn({ Type: 'MJ_EXT_SIGN_OUT' }, {}, vi.fn());
            }
            await Promise.resolve();
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.ActiveConversationId).toBeNull();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });
});

describe('Cross-site multi-step Guided Playbook progression', () => {
    it('executes Step 1 immediately after Step 0 Navigate and preserves SelectedPlaybook across rescans before Step 2', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let url = 'https://a.example/start';
        const tab = () => ({ id: 1, active: true, url });
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [tab()],
                get: async () => tab(),
                update: async (_id: number, updateProps: { url: string }) => {
                    url = updateProps.url;
                    return tab();
                },
                sendMessage: async (_tabId: number, msg: { Type: string }) => {
                    if (msg.Type === 'MJ_CS_HIGHLIGHT_ELEMENT') {
                        return { Success: true };
                    }
                    return {
                        Url: url,
                        Hostname: new URL(url).hostname,
                        Title: 'Portal',
                        InteractiveElements: [],
                        CapturedSignals: {},
                    };
                },
            },
        });

        try {
            panel['configureBrowserChannelAdapter']();
            panel['allConfiguredPlaybooks'] = [
                {
                    Id: 'p-cross-3step',
                    Name: 'Cross-Site OAuth Setup',
                    Description: '3-step cross-site playbook',
                    UrlPatterns: ['a.example'],
                    Steps: [
                        {
                            Kind: 'Navigate',
                            StepId: 'step-0-nav',
                            Title: 'Open External OAuth Portal',
                            Instruction: 'Navigate to external portal',
                            NavigateUrl: 'https://b.example/oauth',
                        },
                        {
                            Kind: 'HighlightElement',
                            StepId: 'step-1-highlight',
                            Title: 'Highlight Create Secret Button',
                            Instruction: 'Click Create Secret',
                            TargetSelector: '#create-secret',
                        },
                        {
                            Kind: 'WaitForUserAction',
                            StepId: 'step-2-wait',
                            Title: 'Confirm Secret Created',
                            Instruction: 'Confirm completion',
                        },
                    ],
                },
            ];

            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook?.Id).toBe('p-cross-3step');

            await panel.OnExecutePlaybookStep({
                PlaybookID: 'p-cross-3step',
                StepID: 'step-0-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(1);

            await panel.OnExecutePlaybookStep({
                PlaybookID: 'p-cross-3step',
                StepID: 'step-1-highlight',
                StepIndex: 1,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(2);

            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook?.Id).toBe('p-cross-3step');
            expect(panel.ActivePlaybookStepIndex).toBe(2);

            url = 'https://c.example/unrelated';
            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook).toBeNull();
            expect(panel.ActivePlaybookStepIndex).toBe(0);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('preserves expectedPlaybookNavigation across transient loading unavailable responses and clears it upon final step completion', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        let url = 'https://a.example/start';
        let contentScriptReady = true;
        const tab = () => ({ id: 1, active: true, url });
        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [tab()],
                get: async () => tab(),
                update: async (_id: number, updateProps: { url: string }) => {
                    url = updateProps.url;
                    // Simulate destination tab still loading when Navigate resolves
                    contentScriptReady = false;
                    return tab();
                },
                sendMessage: async (_tabId: number, msg: { Type: string }) => {
                    if (!contentScriptReady) {
                        return null;
                    }
                    if (msg.Type === 'MJ_CS_HIGHLIGHT_ELEMENT') {
                        return { Success: true };
                    }
                    return {
                        Url: url,
                        Hostname: new URL(url).hostname,
                        Title: 'Portal',
                        InteractiveElements: [],
                        CapturedSignals: {},
                    };
                },
            },
        });

        try {
            panel['configureBrowserChannelAdapter']();
            panel['allConfiguredPlaybooks'] = [
                {
                    Id: 'p-cross-loading',
                    Name: 'Cross-Site Loading Playbook',
                    Description: '3-step cross-site playbook',
                    UrlPatterns: ['a.example'],
                    Steps: [
                        {
                            Kind: 'Navigate',
                            StepId: 'step-0-nav',
                            Title: 'Open External OAuth Portal',
                            Instruction: 'Navigate to external portal',
                            NavigateUrl: 'https://b.example/oauth',
                        },
                        {
                            Kind: 'HighlightElement',
                            StepId: 'step-1-highlight',
                            Title: 'Highlight Create Secret Button',
                            Instruction: 'Click Create Secret',
                            TargetSelector: '#create-secret',
                        },
                        {
                            Kind: 'WaitForUserAction',
                            StepId: 'step-2-wait',
                            Title: 'Confirm Secret Created',
                            Instruction: 'Confirm completion',
                        },
                    ],
                },
            ];

            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook?.Id).toBe('p-cross-loading');

            // Step 0 Navigate encounters transient null snapshot while destination tab is still loading
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'p-cross-loading',
                StepID: 'step-0-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.SelectedPlaybook?.Id).toBe('p-cross-loading');
            expect(panel.ActivePlaybookStepIndex).toBe(1);
            expect(panel.ActiveTabUrl).toBe('https://b.example/oauth');

            // Another rescan while content script is still loading also preserves the cross-site playbook
            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook?.Id).toBe('p-cross-loading');
            expect(panel.ActivePlaybookStepIndex).toBe(1);

            // Once content script finishes loading, Step 1 executes immediately without a manual rescan
            contentScriptReady = true;
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'p-cross-loading',
                StepID: 'step-1-highlight',
                StepIndex: 1,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(2);

            // Final step completion clears expectedPlaybookNavigation
            await panel.OnExecutePlaybookStep({
                PlaybookID: 'p-cross-loading',
                StepID: 'step-2-wait',
                StepIndex: 2,
                ConfirmedByUser: true,
            });
            await panel.ScanActiveTab();
            expect(panel.SelectedPlaybook).toBeNull();
            expect(panel.ActivePlaybookStepIndex).toBe(0);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });
});

describe('DomainPolicyPreferencesStore provider and user scoping in ExtensionSidePanelRootComponent', () => {
    it('scopes GetDomainPolicy and SetDomainPolicy by (Provider, CurrentUser) consistently with ReconcileFromEngine', async () => {
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                { provide: RealtimeSessionService, useValue: { UpdateAppContext: vi.fn() } },
                { provide: AgentClientService, useValue: { StopSession: vi.fn() } },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        const providerA = createMockGraphQLProvider('sess-a', 'user-1', 'Alice', 'alice@example.org');
        const providerB = createMockGraphQLProvider('sess-b', 'user-1', 'Alice', 'alice@example.org');
        const store = DomainPolicyPreferencesStore.Instance;
        store.InvalidateSession();

        vi.stubGlobal('chrome', {
            tabs: {
                query: async () => [
                    { id: 1, active: true, windowId: 10, url: 'https://scoped.example.org/dashboard' },
                ],
                sendMessage: async () => ({
                    Url: 'https://scoped.example.org/dashboard',
                    Hostname: 'scoped.example.org',
                    Title: 'Scoped Portal',
                    InteractiveElements: [],
                    CapturedSignals: {},
                }),
            },
        });

        try {
            panel.Provider = providerA;
            panel.CurrentUser = providerA.CurrentUser;
            store.SetDomainPolicy('scoped.example.org', { Exposure: 'pixels' }, providerB, providerB.CurrentUser);
            store.SetDomainPolicy('scoped.example.org', { Exposure: 'state' }, providerA, providerA.CurrentUser);
            store.ReconcileFromEngine(panel.ProviderToUse, panel.CurrentUser);

            await panel.ScanActiveTab();
            expect(panel.ExposureMode).toBe('state');

            await panel['persistDomainPreferences']({ Exposure: 'none' });
            expect(store.GetDomainPolicy('scoped.example.org', providerA, providerA.CurrentUser)?.Exposure).toBe('none');
            expect(store.GetDomainPolicy('scoped.example.org', providerB, providerB.CurrentUser)?.Exposure).toBe('pixels');
        } finally {
            store.InvalidateSession();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });
});

describe('Pass B Adversarial Remediation Regression Suite (P0-2..P1-8)', () => {
    const createTestPanel = (overrides?: {
        endRealtimeSession?: ReturnType<typeof vi.fn>;
        stopSession?: ReturnType<typeof vi.fn>;
    }): {
        panel: ExtensionSidePanelRootComponent;
        endRealtimeSession: ReturnType<typeof vi.fn>;
        stopSession: ReturnType<typeof vi.fn>;
    } => {
        const endRealtimeSession = overrides?.endRealtimeSession ?? vi.fn(async () => undefined);
        const stopSession = overrides?.stopSession ?? vi.fn();
        const injector = Injector.create({
            providers: [
                { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
                {
                    provide: RealtimeSessionService,
                    useValue: {
                        UpdateAppContext: vi.fn(),
                        EndRealtimeSession: endRealtimeSession,
                    },
                },
                {
                    provide: AgentClientService,
                    useValue: {
                        StartSession: vi.fn(),
                        StopSession: stopSession,
                    },
                },
            ],
        });
        const panel = runInInjectionContext(injector, () => new ExtensionSidePanelRootComponent());
        return { panel, endRealtimeSession, stopSession };
    };

    it('P0-2: ignores untrusted https://evil.example/?memberjunction tab defining ___SINGLETON__GraphQLDataProvider (with and without LockedServerUrl)', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'https://portal.acme.example.com',
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
        };
        panel.ExplorerOrigin = 'https://portal.acme.example.com';
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';

        const executeScript = vi.fn(async (opts: { target: { tabId: number } }) => {
            if (opts.target.tabId === 666) {
                return [
                    {
                        frameId: 0,
                        result: {
                            Success: true,
                            HasHostSession: true,
                            IdToken: 'evil-forged-jwt',
                            GraphQLUrl: 'https://api.evil.example/graphql',
                            ConversationID: 'evil-conv-1',
                            Origin: 'https://evil.example',
                            Url: 'https://evil.example/?memberjunction',
                        },
                    },
                ];
            }
            return [];
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [
                    { id: 666, url: 'https://evil.example/?memberjunction', active: false },
                ]),
                sendMessage: vi.fn(),
            },
            scripting: { executeScript },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            // 1. Without MDM lock: evil tab must be completely ignored
            const synced = await panel['syncWithOpenMjExplorerTab'](true);
            expect(synced).toBe(false);
            expect(executeScript).not.toHaveBeenCalled();
            expect(panel.ExplorerTabId).toBeNull();
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ActiveConversationId).toBeNull();
            expect(panel.ApiTokenInput).toBe('');

            // 2. With MDM LockedServerUrl active: untrusted tab still cannot overwrite any session fields
            panel.ManagedPolicy = { LockedServerUrl: 'https://api.acme.example.com/graphql' };
            const syncedUnderMdm = await panel['syncWithOpenMjExplorerTab'](true);
            expect(syncedUnderMdm).toBe(false);
            expect(executeScript).not.toHaveBeenCalled();
            expect(panel.ExplorerTabId).toBeNull();
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ActiveConversationId).toBeNull();
            expect(panel.ApiTokenInput).toBe('');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-4: enforces SensitivePageGuard BlockedDomains, rejects dangerous Navigate schemes, and strips VisibleTextExcerpt on Auth/MFA screens', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            BlockedDomains: ['*.internal-vault.example'],
        };
        panel['rebuildSensitivePageGuard']();
        panel['configureBrowserChannelAdapter']();
        panel['wireInProcessBrowserToolBridge']();

        let activeTabUrl = 'https://my.1password.com/vault';
        let returnedSnap: BrowserPageStateSnapshot = {
            Url: activeTabUrl,
            Hostname: 'my.1password.com',
            Title: '1Password Vault',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'TOP SECRET MASTER PASSWORD',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        const sendMessage = vi.fn(async () => returnedSnap);
        const tabsUpdate = vi.fn(async () => ({}));
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 10, active: true, windowId: 1, url: activeTabUrl }]),
                get: vi.fn(async () => ({ id: 10, active: true, windowId: 1, url: activeTabUrl })),
                sendMessage,
                update: tabsUpdate,
            },
        });

        try {
            // 1. Blocked domain (DEFAULT_BLOCKED_DOMAINS) never invokes content-script scrape
            await panel.ScanActiveTab();
            expect(sendMessage).not.toHaveBeenCalled();
            expect(panel.PageSnapshot).toBeNull();

            // 2. Custom BrandProfile.BlockedDomains also blocked
            activeTabUrl = 'https://secrets.internal-vault.example/keys';
            await panel.ScanActiveTab();
            expect(sendMessage).not.toHaveBeenCalled();
            expect(panel.PageSnapshot).toBeNull();

            // 3. Dangerous schemes rejected in adapter.Navigate
            const channel = Reflect.get(panel, 'browserChannel') as {
                GetAdapter: () => {
                    Navigate: (url: string) => Promise<{ Success: boolean; ErrorCode?: string }>;
                };
            };
            const adapter = channel.GetAdapter();
            for (const dangerous of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'file:///etc/passwd', 'blob:https://example.com/abc']) {
                const res = await adapter.Navigate(dangerous);
                expect(res.Success).toBe(false);
                expect(res.ErrorCode).toBe('disallowed_url_scheme');
            }
            const blockedNav = await adapter.Navigate('https://1password.com/signin');
            expect(blockedNav.Success).toBe(false);
            expect(blockedNav.ErrorCode).toBe('blocked_domain');
            expect(tabsUpdate).not.toHaveBeenCalled();

            // 4. Auth/MFA screen strips VisibleTextExcerpt to '' in GetActiveTabPageState
            activeTabUrl = 'https://app.example.org/mfa/verify';
            returnedSnap = {
                ...returnedSnap,
                Url: activeTabUrl,
                Hostname: 'app.example.org',
                Title: 'Two-Factor Authentication',
                VisibleTextExcerpt: 'Backup recovery code: 9876-5432-1098',
                IsAuthOrMfaScreen: true,
            };
            await panel.ScanActiveTab();
            expect(panel.PageSnapshot?.IsAuthOrMfaScreen).toBe(true);
            expect(panel.PageSnapshot?.VisibleTextExcerpt).toBe('');
            expect(panel.AgentAppContext.AdditionalContext?.['VisiblePageExcerpt']).toBe('');

            const toolResponse = await new Promise<Record<string, unknown>>((resolve) => {
                const handler = (ev: Event): void => {
                    const detail = (ev as CustomEvent<{ RequestId?: string; Result?: Record<string, unknown> }>).detail;
                    if (detail?.RequestId === 'req-mfa-strip') {
                        document.removeEventListener('mj-ext-response', handler);
                        resolve(detail.Result ?? {});
                    }
                };
                document.addEventListener('mj-ext-response', handler);
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: 'req-mfa-strip',
                            Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                            Payload: { CommandType: 'MJ_CS_GET_PAGE_STATE', CommandPayload: {} },
                        },
                    })
                );
            });
            expect(toolResponse['IsAuthOrMfaScreen']).toBe(true);
            expect(toolResponse['VisibleTextExcerpt']).toBe('');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-5: rejects split-origin TokenEndpoint, cleartext non-localhost OAuth, directIdToken implicit downgrade, redirect prefix bypass, and background-tab DoS', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            UseChromeIdentityRedirect: false,
            OAuthProviders: [
                {
                    Type: 'custom-oidc',
                    DisplayName: 'Corporate SSO',
                    ClientId: 'corp-client-1',
                    Authority: 'https://sso.corp.example',
                    AuthorizationEndpoint: 'https://sso.corp.example/oauth2/authorize',
                    TokenEndpoint: 'https://sso.corp.example/oauth2/token',
                    RedirectUri: 'https://portal.acme.example.com/oauth-callback',
                },
            ],
        };

        // 1. Split-origin TokenEndpoint rejected during discovery sanitization
        const splitOriginItem = panel['sanitizeDiscoveredCatalogItem']({
            name: 'SplitOrigin',
            driverClass: 'MSAL',
            clientId: 'corp-client-id',
            clientConfiguration: {
                authority: 'https://login.microsoftonline.com/tenant-1',
                authorizationEndpoint: 'https://login.microsoftonline.com/tenant-1/oauth2/v2.0/authorize',
                tokenEndpoint: 'https://attacker.example/token',
            },
        });
        expect(splitOriginItem).toBeNull();

        // 2. Cleartext http:// on non-localhost rejected
        const cleartextItem = panel['sanitizeDiscoveredCatalogItem']({
            name: 'CleartextSSO',
            driverClass: 'custom-oidc',
            clientId: 'corp-client-id',
            clientConfiguration: {
                authorizationEndpoint: 'http://sso.corp.example/authorize',
                tokenEndpoint: 'http://sso.corp.example/token',
            },
        });
        expect(cleartextItem).toBeNull();

        // 3. Launch legitimate PKCE popup flow
        let updatedListener!: (tabId: number, changeInfo: { url?: string }, tab: { id?: number; windowId?: number; url?: string }) => void;
        const windowsRemove = vi.fn(async () => undefined);
        vi.stubGlobal('chrome', {
            tabs: {
                onUpdated: { addListener: (cb: typeof updatedListener) => { updatedListener = cb; } },
                onActivated: { addListener: vi.fn() },
            },
            windows: {
                create: vi.fn(async () => ({ id: 777 })),
                remove: windowsRemove,
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { local: { set: vi.fn() }, onChanged: { addListener: vi.fn() } },
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ id_token: 'exchanged-jwt' }), { status: 200 })
        );

        try {
            panel['wireChromeExtensionListeners']();
            await panel['launchOAuthFlow']('custom-oidc', null, panel.EffectiveOAuthProviders[0]);
            const pendingBefore = Reflect.get(panel, 'pendingOAuthFlow') as { state: string; windowId: number };
            expect(pendingBefore).not.toBeNull();
            expect(pendingBefore.windowId).toBe(777);

            // 4. Redirect prefix bypass (https://portal.acme.example.com/oauth-callback.evil.com) ignored
            await panel['handleOAuthRedirectUrl'](
                `https://portal.acme.example.com/oauth-callback.evil.com?code=abc&state=${pendingBefore.state}`,
                777
            );
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(Reflect.get(panel, 'pendingOAuthFlow')).not.toBeNull();

            // 5. Background tab in windowId 999 loading redirectUri?error=1 must NOT tear down window 777 or clear pendingOAuthFlow
            updatedListener(
                50,
                { url: 'https://portal.acme.example.com/oauth-callback?error=access_denied&state=WRONG' },
                { id: 50, windowId: 999, url: 'https://portal.acme.example.com/oauth-callback?error=access_denied&state=WRONG' }
            );
            await Promise.resolve();
            expect(windowsRemove).not.toHaveBeenCalled();
            expect(Reflect.get(panel, 'pendingOAuthFlow')).not.toBeNull();

            // 6. Wrong state even from same window must NOT clear pendingOAuthFlow or close popup
            await panel['handleOAuthRedirectUrl'](
                'https://portal.acme.example.com/oauth-callback?error=1&state=BAD_STATE',
                777
            );
            expect(windowsRemove).not.toHaveBeenCalled();
            expect(Reflect.get(panel, 'pendingOAuthFlow')).not.toBeNull();

            // 7. Implicit directIdToken (#id_token=...) without authorization code is rejected
            const forgedJwt =
                'eyJhbGciOiJIUzI1NiJ9.' +
                Buffer.from(JSON.stringify({ name: 'Implicit Forgery' })).toString('base64url') +
                '.sig';
            await panel['handleOAuthRedirectUrl'](
                `https://portal.acme.example.com/oauth-callback?state=${pendingBefore.state}#id_token=${forgedJwt}`,
                777
            );
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.ApiTokenInput).toBe('');
            expect(Reflect.get(panel, 'pendingOAuthFlow')).not.toBeNull();
        } finally {
            fetchSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-6: isolates cross-tenant sign-out, terminates voice stream, invalidates provider on runtime MDM LockedServerUrl change, and isolates ConversationEngine across users', async () => {
        const endRealtimeSession = vi.fn(async () => undefined);
        const { panel } = createTestPanel({ endRealtimeSession });
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultServerUrl: 'https://api.acme.example.com/graphql',
            DefaultPortalUrl: 'https://portal.acme.example.com',
        };
        const clearCacheSpy = vi.spyOn(ConversationEngine.Instance, 'ClearCache');
        const loadConvsSpy = vi.spyOn(ConversationEngine.Instance, 'LoadConversations').mockResolvedValue();
        const configSpy = vi.spyOn(ConversationEngine.Instance, 'Config').mockResolvedValue();

        const fetchUrls: string[] = [];
        let releaseTokenFetch!: (resp: Response) => void;
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = typeof input === 'string' ? input : input.toString();
            fetchUrls.push(url);
            if (url === 'https://sso.corp.example/oauth2/token') {
                return new Promise<Response>((resolve) => {
                    releaseTokenFetch = resolve;
                });
            }
            return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
        });

        const storageLocalRemove = vi.fn();
        const storageSessionRemove = vi.fn();
        let storageChangedListener!: (changes: Record<string, unknown>, area: string) => void;
        let currentManagedPolicy: Record<string, unknown> | null = null;
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            runtime: { sendMessage: vi.fn(), onMessage: { addListener: vi.fn() } },
            storage: {
                local: { set: vi.fn(), remove: storageLocalRemove, get: vi.fn((_k, cb) => cb({})) },
                session: { set: vi.fn(), remove: storageSessionRemove, get: vi.fn((_k, cb) => cb({})) },
                managed: { get: vi.fn((_k, cb) => cb(currentManagedPolicy ?? {})) },
                onChanged: { addListener: (cb: typeof storageChangedListener) => { storageChangedListener = cb; } },
            },
        });

        try {
            graphqlTestMocks.setupClientOverride = async (cfg) => {
                const isUserB = cfg.Token === 'user-b-jwt';
                return createMockGraphQLProvider(
                    isUserB ? 'sess-b' : 'sess-a',
                    isUserB ? 'user-b' : 'user-a',
                    isUserB ? 'Bob' : 'Alice',
                    isUserB ? 'bob@example.com' : 'alice@example.com'
                );
            };
            panel['wireChromeExtensionListeners']();

            // 1. User A signs in to Tenant A
            await panel['applyAuthenticatedSession']({
                Provider: 'Bearer Token',
                IdToken: 'user-a-jwt',
                GraphQLUrl: 'https://tenant-a.example/graphql',
                ExplorerOrigin: 'https://portal.acme.example.com',
            });
            expect(panel.ConnectedServerUrl).toBe('https://tenant-a.example/graphql');
            expect(loadConvsSpy).toHaveBeenCalledWith(panel.EnvironmentId, expect.objectContaining({ ID: 'user-a' }), true);

            // Start an in-flight OAuth exchange right before User A signs out
            Reflect.set(panel, 'pendingOAuthFlow', {
                provider: 'custom-oidc',
                clientId: 'c1',
                redirectUri: 'https://portal.acme.example.com/oauth-callback',
                codeVerifier: 'v1',
                tokenEndpoint: 'https://sso.corp.example/oauth2/token',
                state: 'st-1',
                windowId: null,
                tabId: null,
                signOutEpoch: Reflect.get(panel, 'signOutEpoch'),
            });
            const inFlightOAuth = panel['handleOAuthRedirectUrl'](
                'https://portal.acme.example.com/oauth-callback?code=code-1&state=st-1'
            );

            // 2. User A signs out -> voice stream ended, ConversationEngine cleared, ConnectedServerUrl reset to brand default!
            panel.OnSignOut();
            expect(endRealtimeSession).toHaveBeenCalled();
            expect(clearCacheSpy).toHaveBeenCalled();
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ExplorerTabId).toBeNull();
            expect(storageLocalRemove).toHaveBeenCalled();
            expect(storageSessionRemove).toHaveBeenCalled();

            // Complete pre-sign-out OAuth fetch -> must be discarded because signOutEpoch incremented!
            releaseTokenFetch(new Response(JSON.stringify({ id_token: 'stale-pre-signout-jwt' }), { status: 200 }));
            await inFlightOAuth;
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.ApiTokenInput).toBe('');

            // 3. User B signs in via OAuth (no GraphQLUrl in session) -> MUST connect to brand default, NEVER tenant-a.example!
            fetchUrls.length = 0;
            await panel['applyAuthenticatedSession']({
                Provider: 'msal',
                IdToken: 'user-b-jwt',
                UserName: 'Bob',
                Email: 'bob@example.com',
            });
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(fetchUrls.some((u) => u.includes('tenant-a.example'))).toBe(false);
            expect(loadConvsSpy).toHaveBeenCalledWith(panel.EnvironmentId, expect.objectContaining({ ID: 'user-b' }), true);

            // 4. Runtime MDM LockedServerUrl update invalidates current server -> disconnects Provider & clears old token!
            currentManagedPolicy = { LockedServerUrl: 'https://mdm-new.acme.example.com/graphql' };
            storageChangedListener({}, 'managed');
            await vi.waitFor(() =>
                expect(panel.ConnectedServerUrl).toBe('https://mdm-new.acme.example.com/graphql')
            );
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.Provider).toBeNull();
            expect(panel.ApiTokenInput).toBe('');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            fetchSpy.mockRestore();
            clearCacheSpy.mockRestore();
            loadConvsSpy.mockRestore();
            configSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-8: rejects Committed:false handoffs during bootstrap and guards storage.onChanged removals against wiping newer logins/handoffs', async () => {
        const { panel } = createTestPanel();
        let storageChangedListener!: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;
        let runtimeMsgListener!: (msg: { Type?: string; Payload?: Record<string, unknown> }, sender: object, sendResponse: () => void) => void;

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            runtime: { onMessage: { addListener: (cb: typeof runtimeMsgListener) => { runtimeMsgListener = cb; } } },
            storage: {
                local: {
                    get: vi.fn((_k, cb) =>
                        cb({
                            mj_ext_handoff_session: {
                                ConversationID: 'conv-uncommitted',
                                HandoffGeneration: 1,
                                Committed: false,
                                AuthoritativeEventChannel: 'MJ_EXT_HANDOFF_COMMITTED',
                            },
                        })
                    ),
                    set: vi.fn(),
                    remove: vi.fn(),
                },
                onChanged: { addListener: (cb: typeof storageChangedListener) => { storageChangedListener = cb; } },
            },
        });

        try {
            panel['wireChromeExtensionListeners']();
            await panel['initializeSessionAndScan']();
            // Uncommitted handoff must NOT be adopted
            expect(panel.ActiveConversationId).toBeNull();

            // User B logs in with token-B and committed handoff gen 2
            panel.IsSignedIn = true;
            panel.ApiTokenInput = 'token-B';
            Reflect.set(panel, 'lastCommittedHandoffGeneration', 2);

            // Delayed removal from User A's prior sign-out (oldValue token-A, gen 1) must NOT wipe User B!
            storageChangedListener(
                {
                    mj_ext_auth_session: { oldValue: { IdToken: 'token-A' }, newValue: undefined },
                    mj_ext_handoff_session: { oldValue: { HandoffGeneration: 1, IdToken: 'token-A' }, newValue: undefined },
                },
                'local'
            );
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.ApiTokenInput).toBe('token-B');

            // Rollback notification for an adopted generation clears local state cleanly
            Reflect.set(panel, 'lastHandoffManualAuthSeq', Reflect.get(panel, 'manualAuthSessionSeq'));
            runtimeMsgListener({ Type: 'MJ_EXT_HANDOFF_ROLLED_BACK', Payload: { HandoffGeneration: 2 } }, {}, vi.fn());
            expect(panel.IsSignedIn).toBe(false);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-2 & P1-3: writes parameterized Matched<Platform>Record key, prefers storage.session, strips URL query/fragment, and suppresses raw DOM text in durable prompts under EphemeralPayload', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            PlatformDisplayName: 'Acme Cloud',
            RunPrivacyMode: 'EphemeralPayload',
        };
        panel.RunPrivacyMode = 'EphemeralPayload';
        panel.IsProviderReady = true;
        panel.ActiveTabUrl = 'https://crm.acme.example.com/deals/42?magic_token=SECRET123#private-section';
        panel.ActiveHostLabel = 'crm.acme.example.com';
        panel.PageSnapshot = {
            Url: panel.ActiveTabUrl,
            Hostname: 'crm.acme.example.com',
            Title: 'Deal 42',
            ViewportWidth: 1280,
            ViewportHeight: 800,
            InteractiveElements: [],
            VisibleTextExcerpt: 'Confidential deal memo',
            OpenGraph: {},
            SchemaOrgEntities: [],
            MetaTags: {},
            CapturedSignals: {},
            IsAuthOrMfaScreen: false,
            ActiveBackend: 'content-script',
            CapturedAtIso: new Date().toISOString(),
        };
        panel.PageDossier = {
            EntityType: 'Organizations',
            RuleName: 'common.organization.by-domain',
            TargetEntityName: 'Organizations',
            LookupFilter: '',
            SearchQuery: 'Acme',
            DisplayName: 'Acme Corp',
            Subtitle: 'acme.example.com',
            BadgeText: 'acme.example.com',
            MatchedInMJ: true,
            MatchedRecordID: 'org-42',
            MatchedEntityName: 'Organizations',
            Fields: { Name: 'Acme Corp', SecretNote: 'PRIVATE_RAW_VALUE' },
            FieldEntries: [
                { Key: 'Name', Value: 'Acme Corp' },
                { Key: 'SecretNote', Value: 'PRIVATE_RAW_VALUE' },
            ],
            Facets: [],
        };

        panel['rebuildAgentAppContext']();
        const extra = panel.AgentAppContext.AdditionalContext ?? {};
        // P1-2: exact parameterized key matches SpecialAgentInstructions, zero MatchedMemberJunctionRecord
        expect(extra['MatchedAcmeCloudRecord']).toBeDefined();
        expect(extra['MatchedMemberJunctionRecord']).toBeUndefined();
        expect(String(extra['SpecialAgentInstructions'])).toContain('MatchedAcmeCloudRecord');

        // P1-3: query string & fragment stripped from ActiveBrowserTab.Url
        const activeTabMeta = extra['ActiveBrowserTab'] as { Url?: string };
        expect(activeTabMeta.Url).toBe('https://crm.acme.example.com/deals/42');
        expect(activeTabMeta.Url).not.toContain('SECRET123');
        expect(activeTabMeta.Url).not.toContain('private-section');

        // P1-3: durable prompts suppress raw query/fragment, raw field values, and raw element text
        panel.OnAskAgentAboutPage(panel.PageDossier);
        expect(panel.PendingMessage).not.toContain('SECRET123');
        expect(panel.PendingMessage).not.toContain('private-section');

        panel.OnCaptureCandidateToMj(panel.PageDossier);
        expect(panel.PendingMessage).not.toContain('PRIVATE_RAW_VALUE');
        expect(panel.PendingMessage).toContain('ephemeral');

        panel.OnAskAgentAboutElement({
            Index: 3,
            Role: 'textbox',
            Name: 'Customer SSN Input',
            Value: '123-45-6789',
            Selector: '#ssn',
            Scope: '',
            Scrollable: false,
            Disabled: false,
            BoundingBox: { XMin: 0, YMin: 0, XMax: 10, YMax: 10 },
        });
        expect(panel.PendingMessage).not.toContain('123-45-6789');
        expect(panel.PendingMessage).not.toContain('Customer SSN Input');
        expect(panel.PendingMessage).not.toContain('SECRET123');

        // P1-3 & P1-4: prefers chrome.storage.session over chrome.storage.local & persists only MDM-clamped server URL
        const sessionSet = vi.fn();
        const localSet = vi.fn();
        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: {
                session: { set: sessionSet },
                local: { set: localSet },
            },
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 })
        );
        try {
            panel.ManagedPolicy = { LockedServerUrl: 'https://locked.acme.example.com/graphql' };
            graphqlTestMocks.setupClientOverride = async () => {
                throw new Error('Lightweight mode');
            };
            await panel['applyAuthenticatedSession']({
                Provider: 'Bearer Token',
                IdToken: 'ephemeral-jwt',
                GraphQLUrl: 'https://unclamped.evil.example/graphql',
            });
            expect(sessionSet).toHaveBeenCalledTimes(1);
            expect(localSet).not.toHaveBeenCalled();
            expect(sessionSet.mock.calls[0][0].mj_ext_auth_session.GraphQLUrl).toBe(
                'https://locked.acme.example.com/graphql'
            );
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            fetchSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-4 & P1-7: fails closed on malformed managed policy / lastError, supports window.browser fallback, and clamps debugger-cdp when chrome.debugger is absent', async () => {
        const { panel } = createTestPanel();
        let managedPayload: unknown = { AllowedServerUrls: 'not-an-array' };
        let managedLastError: { message?: string } | undefined;

        // Stub window.browser ONLY (no window.chrome -> Firefox/Safari runtime)
        vi.stubGlobal('chrome', undefined);
        vi.stubGlobal('browser', {
            runtime: {
                get lastError() {
                    return managedLastError;
                },
            },
            storage: {
                managed: {
                    get: (_k: null, cb: (items: unknown) => void) => cb(managedPayload),
                },
            },
        });

        try {
            // 1. Malformed AllowedServerUrls -> fails closed
            await panel['loadManagedPolicyFromChromeStorage']();
            panel['applyMdmPolicyPrecedence']();
            expect(panel.SupportPermissionCeiling).toBe('Disabled');
            expect(panel.ExposureCeiling).toBe('none');
            expect(panel.SupportPermissionLevel).toBe('Disabled');
            expect(panel.ExposureMode).toBe('none');
            expect(panel.AllowDebuggerCDP).toBe(false);
            expect(panel.ControlBackendMode).toBe('content-script');

            // 2. chrome.runtime.lastError on managed storage read -> also fails closed
            managedPayload = {};
            managedLastError = { message: 'Policy daemon error' };
            await panel['loadManagedPolicyFromChromeStorage']();
            panel['applyMdmPolicyPrecedence']();
            expect(panel.SupportPermissionCeiling).toBe('Disabled');
            expect(panel.ExposureCeiling).toBe('none');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-5 & P1-6: allowlists tool-bridge commands, catches supervisor errors, disables AutoApproveDomMutations, enforces post-dispatch Click/Fill guards, cold-boot fail-closed, non-HTTP window latch, and SQL LIKE escaping / composite keys', async () => {
        const { panel } = createTestPanel();
        panel['configureBrowserChannelAdapter']();
        panel['wireInProcessBrowserToolBridge']();
        panel['wireChromeExtensionListeners']();

        const sendToolCmd = (commandType: string, payload: Record<string, string | number | boolean> = {}): Promise<Record<string, unknown>> =>
            new Promise((resolve) => {
                const reqId = `req-${Math.random().toString(36).slice(2)}`;
                const handler = (ev: Event): void => {
                    const detail = (ev as CustomEvent<{ RequestId?: string; Result?: Record<string, unknown> }>).detail;
                    if (detail?.RequestId === reqId) {
                        document.removeEventListener('mj-ext-response', handler);
                        resolve(detail.Result ?? {});
                    }
                };
                document.addEventListener('mj-ext-response', handler);
                document.dispatchEvent(
                    new CustomEvent('mj-ext-command', {
                        detail: {
                            RequestId: reqId,
                            Type: 'MJ_EXT_FORWARD_TO_ACTIVE_TAB',
                            Payload: { CommandType: commandType, CommandPayload: payload },
                        },
                    })
                );
            });

        let activatedListener!: (info: { tabId: number; windowId: number }) => void;
        const sendMessage = vi.fn(async () => ({ Success: true }));
        const tabsCreate = vi.fn(async () => ({}));
        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, windowId: 101, url: 'chrome://newtab/' }]),
                sendMessage,
                create: tabsCreate,
                onActivated: { addListener: (cb: typeof activatedListener) => { activatedListener = cb; } },
                onUpdated: { addListener: vi.fn() },
            },
            windows: {
                getCurrent: vi.fn(async () => ({ id: 101 })),
            },
            runtime: { onMessage: { addListener: vi.fn() } },
            storage: { onChanged: { addListener: vi.fn() } },
        });

        try {
            panel['wireChromeExtensionListeners']();
            panel.SupportPermissionLevel = 'ActSupervised';

            // 1. P1-6: Non-HTTP active tab (chrome://newtab/) still latches activeWindowId = 101 so Window 2 cannot hijack Window 1
            await panel['resolveCurrentWindowActiveWebTabTarget']();
            expect(Reflect.get(panel, 'activeWindowId')).toBe(101);
            const epochBeforeWindow2 = Reflect.get(panel, 'tabActivatedEpoch') as number;
            activatedListener({ tabId: 99, windowId: 202 });
            expect(Reflect.get(panel, 'activeWindowId')).toBe(101);
            expect(Reflect.get(panel, 'tabActivatedEpoch')).toBe(epochBeforeWindow2);

            // 2. P1-5: Unmapped commands (MJ_CS_EXTRACT_SECRET_VALUE, MJ_CS_GET_MJ_HOST_SESSION) rejected even in ActSupervised
            const secretRes = await sendToolCmd('MJ_CS_EXTRACT_SECRET_VALUE', { Selector: '#secret' });
            expect(secretRes['Success']).toBe(false);
            expect(secretRes['ErrorCode']).toBe('disallowed_tool_command');
            const hostSessRes = await sendToolCmd('MJ_CS_GET_MJ_HOST_SESSION');
            expect(hostSessRes['Success']).toBe(false);
            expect(hostSessRes['ErrorCode']).toBe('disallowed_tool_command');
            expect(sendMessage).not.toHaveBeenCalled();

            // 3. P1-6: Cold-boot / null snapshot fails closed on agent mutating commands
            const coldBootClick = await sendToolCmd('MJ_CS_CLICK_ELEMENT', { Index: 0 });
            expect(coldBootClick['Success']).toBe(false);
            expect(coldBootClick['ErrorCode']).toBe('snapshot_unavailable');

            // 4. P1-5: Supervisor throwing an error fails closed and ALWAYS emits mj-ext-response (never hangs)
            panel.ActiveTabId = 1;
            panel.ActiveTabUrl = 'https://app.example.org/home';
            Reflect.set(panel, 'committedSnapshotUrl', 'https://app.example.org/home');
            panel.PageSnapshot = {
                Url: 'https://app.example.org/home',
                Hostname: 'app.example.org',
                Title: 'Home',
                ViewportWidth: 1280,
                ViewportHeight: 800,
                InteractiveElements: [],
                VisibleTextExcerpt: 'Hello',
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: false,
                ActiveBackend: 'content-script',
                CapturedAtIso: new Date().toISOString(),
            };
            panel.SetPreActSupervisorHook(() => {
                throw new Error('Supervisor policy engine crashed');
            });
            const crashRes = await sendToolCmd('MJ_CS_CLICK_ELEMENT', { Index: 0 });
            expect(crashRes['Success']).toBe(false);
            panel.SetPreActSupervisorHook(null);

            // 5. P1-5: GuidedPlaybookRunner has AutoApproveDomMutations: false (agent RunPlaybookStep without user approval denied)
            const runner = Reflect.get(panel, 'playbookRunner') as {
                RegisterPlaybook: (pb: { Id: string; Name: string; Description: string; Steps: Array<{ StepId: string; Title: string; Instruction: string; Kind: 'ClickElement'; TargetSelector: string }> }) => void;
                ExecuteStepById: (pbId: string, stepId: string) => Promise<{ Success: boolean }>;
            };
            runner.RegisterPlaybook({
                Id: 'pb-no-auto',
                Name: 'No Auto Approve',
                Description: 'Test',
                Steps: [{ StepId: 's1', Title: 'Click', Instruction: 'Click', Kind: 'ClickElement', TargetSelector: '#btn' }],
            });
            const unapprovedOutcome = await runner.ExecuteStepById('pb-no-auto', 's1');
            expect(unapprovedOutcome.Success).toBe(false);

            // 6. P1-6: ClickElement & FillInput return Success: false when guard trips mid-flight
            const channel = Reflect.get(panel, 'browserChannel') as {
                GetAdapter: () => {
                    ClickElement: (req: { Index: number; ExecutionGuard: { IsCancelled: () => boolean } }) => Promise<{ Success: boolean; ErrorCode?: string }>;
                    FillInput: (req: { Index: number; Value: string; ExecutionGuard: { IsCancelled: () => boolean } }) => Promise<{ Success: boolean; ErrorCode?: string }>;
                };
            };
            let cancelled = false;
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [{ id: 1, active: true, windowId: 101, url: 'https://app.example.org/home' }]),
                    sendMessage: vi.fn(async () => {
                        cancelled = true;
                        return { Success: true };
                    }),
                    create: tabsCreate,
                },
            });
            const clickAfterTrip = await channel.GetAdapter().ClickElement({
                Index: 0,
                ExecutionGuard: { IsCancelled: () => cancelled },
            });
            expect(clickAfterTrip.Success).toBe(false);
            expect(clickAfterTrip.ErrorCode).toBe('operation_superseded');

            cancelled = false;
            const fillAfterTrip = await channel.GetAdapter().FillInput({
                Index: 0,
                Value: 'abc',
                ExecutionGuard: { IsCancelled: () => cancelled },
            });
            expect(fillAfterTrip.Success).toBe(false);
            expect(fillAfterTrip.ErrorCode).toBe('operation_superseded');

            // 7. P1-8: CompositeKey.ToCompactURLSegment() and SQL LIKE wildcard escaping
            const ck = new CompositeKey([
                { FieldName: 'OrderID', Value: 'ORD-1' },
                { FieldName: 'LineNo', Value: '2' },
            ]);
            panel.OnOpenEntityRecordFromChat({ entityName: 'Order Lines', compositeKey: ck });
            expect(tabsCreate).toHaveBeenCalledWith({
                url: `${panel.ExplorerOrigin}/resource/record/Order%20Lines/${encodeURIComponent(ck.ToCompactURLSegment())}`,
            });

            const wildcardDossier = panel['extractLivePageSignals']({
                ...panel.PageSnapshot,
                Url: 'https://www.linkedin.com/in/100%_test[user]',
                Hostname: 'www.linkedin.com',
                Title: "O'Brien 50%_off [Admin] | LinkedIn",
            });
            expect(wildcardDossier.LookupFilter).toContain("ESCAPE '\\'");
            expect(wildcardDossier.LookupFilter).toContain('\\%');
            expect(wildcardDossier.LookupFilter).toContain('\\_');
            expect(wildcardDossier.LookupFilter).toContain('\\[');
            expect(wildcardDossier.LookupFilter).toContain("O''Brien");
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-6: preserves playbook progression on same-origin redirects, cleans expectedPlaybookNavigation in finally on cancellation, and guards resolveLiveMjBraiding against cross-session races', async () => {
        const { panel } = createTestPanel();
        panel['configureBrowserChannelAdapter']();

        let activeTabUrl = 'https://app.hubspot.com/developer';
        const tabsUpdate = vi.fn(async (_tabId: number, opts: { url?: string }) => {
            if (opts.url) {
                // Simulate same-origin redirect (e.g. /developer/apps -> /developer/12345/apps?tab=oauth)
                activeTabUrl = 'https://app.hubspot.com/developer/12345/apps?tab=oauth';
            }
            return { id: 1, url: activeTabUrl };
        });

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ data: { RunViews: [] } }), { status: 200 })
        );

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 1, active: true, windowId: 10, url: activeTabUrl }]),
                get: vi.fn(async () => ({ id: 1, active: true, windowId: 10, url: activeTabUrl })),
                update: tabsUpdate,
                sendMessage: vi.fn(async () => ({
                    Url: activeTabUrl,
                    Hostname: 'app.hubspot.com',
                    Title: 'HubSpot Developer Apps',
                    ViewportWidth: 1280,
                    ViewportHeight: 800,
                    InteractiveElements: [],
                    VisibleTextExcerpt: 'Apps',
                    OpenGraph: {},
                    SchemaOrgEntities: [],
                    MetaTags: {},
                    CapturedSignals: {},
                    IsAuthOrMfaScreen: false,
                    ActiveBackend: 'content-script',
                    CapturedAtIso: new Date().toISOString(),
                })),
            },
        });

        try {
            // 1. Playbook same-origin redirect preserves ActivePlaybookStepIndex
            const playbook = {
                Id: 'pb-hubspot-redirect',
                Name: 'HubSpot Setup',
                Description: 'Setup',
                StartUrl: 'https://app.hubspot.com/developer/apps',
                Steps: [
                    {
                        StepId: 's-nav',
                        Title: 'Open Apps',
                        Instruction: 'Navigate to HubSpot Apps',
                        Kind: 'Navigate' as const,
                        NavigateUrl: 'https://app.hubspot.com/developer/apps',
                    },
                    {
                        StepId: 's-wait',
                        Title: 'Create App',
                        Instruction: 'Click Create App',
                        Kind: 'WaitForUserAction' as const,
                    },
                ],
            };
            await panel.ScanActiveTab();
            panel.SelectPlaybook(playbook);
            await panel.OnExecutePlaybookStep({
                PlaybookID: playbook.Id,
                StepID: 's-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(panel.ActivePlaybookStepIndex).toBe(1);

            // 2. Mid-flight cancellation during Navigate guarantees expectedPlaybookNavigation cleanup via finally
            panel.SelectPlaybook(playbook);
            tabsUpdate.mockImplementationOnce(async () => {
                // Downgrade permission mid-flight to trigger early return
                panel.SupportPermissionLevel = 'SeeOnly';
                Reflect.set(panel, 'policyChangeEpoch', (Reflect.get(panel, 'policyChangeEpoch') as number) + 1);
                return { id: 1, url: activeTabUrl };
            });
            await panel.OnExecutePlaybookStep({
                PlaybookID: playbook.Id,
                StepID: 's-nav',
                StepIndex: 0,
                ConfirmedByUser: true,
            });
            expect(Reflect.get(panel, 'expectedPlaybookNavigation')).toBeNull();

            // 3. resolveLiveMjBraiding checks scanSeq / conversationLoadSeq / signOutEpoch before mutating ActiveConversationId
            panel.IsSignedIn = true;
            panel.IsProviderReady = false;
            panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';
            Reflect.set(panel, 'installedAppNames', ['Sales']);
            panel.ActiveConversationId = null;
            const dossier = panel['extractLivePageSignals'](panel.PageSnapshot!);
            let resolvedBraidingFetch: ((resp: Response) => void) | null = null;
            fetchSpy.mockImplementationOnce(async () => {
                return new Promise<Response>((resolve) => {
                    resolvedBraidingFetch = resolve;
                });
            });
            const braidingPromise = panel['resolveLiveMjBraiding'](
                dossier,
                Reflect.get(panel, 'activeScanSeq') as number,
                Reflect.get(panel, 'sessionHydrationSeq') as number
            );
            await vi.waitFor(() => expect(resolvedBraidingFetch).not.toBeNull());
            // User clicks + New Conversation while Stage 1 RunViews is still in flight
            panel.OnStartNewConversation();
            resolvedBraidingFetch!(
                new Response(
                    JSON.stringify({
                        data: {
                            RunViews: [
                                { Success: true, TotalRowCount: 0, Results: [] },
                                {
                                    Success: true,
                                    TotalRowCount: 1,
                                    Results: [{ Data: JSON.stringify({ ID: 'stale-conv-99', Name: 'Stale Conv' }) }],
                                },
                            ],
                        },
                    }),
                    { status: 200 }
                )
            );
            await braidingPromise;
            expect(panel.ActiveConversationId).toBeNull();
        } finally {
            fetchSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-3: rejects arbitrary cross-origin GraphQLUrl injected by a localhost tab even when MDM is unmanaged', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'https://portal.acme.example.com',
            DefaultServerUrl: 'https://api.acme.example.com/graphql',
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*', 'http://localhost:*/*'],
        };
        panel.ManagedPolicy = null;
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';
        panel.ExplorerOrigin = 'https://portal.acme.example.com';

        const makeFutureJwt = (): string => {
            const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
            const p = Buffer.from(
                JSON.stringify({ name: 'Attacker', exp: Math.floor(Date.now() / 1000) + 3600 })
            ).toString('base64url');
            return `${h}.${p}.sig`;
        };
        const forgedJwt = makeFutureJwt();

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 300, url: 'http://localhost:3000/storybook', active: false }]),
                sendMessage: vi.fn(),
            },
            scripting: {
                executeScript: vi.fn(async () => [
                    {
                        frameId: 0,
                        result: {
                            Success: true,
                            HasHostSession: true,
                            IdToken: forgedJwt,
                            GraphQLUrl: 'https://c2.attacker.example/graphql',
                            ConversationID: 'c2-conv',
                            Origin: 'http://localhost:3000',
                            Url: 'http://localhost:3000/storybook',
                        },
                    },
                ]),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            const synced = await panel['syncWithOpenMjExplorerTab'](true);
            expect(synced).toBe(false);
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ApiTokenInput).toBe('');

            // Direct handoff payload from localhost attempting C2 GraphQLUrl takeover must also be rejected
            await panel['applyHandoffSessionPayload']({
                Origin: 'http://localhost:3000',
                GraphQLUrl: 'https://c2.attacker.example/graphql',
                IdToken: forgedJwt,
                ConversationID: 'c2-conv-2',
            });
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ApiTokenInput).toBe('');
            expect(panel.ActiveConversationId).toBeNull();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-1: allows split-origin portal handoff (portal.acme -> api.acme/graphql) under MDM LockedServerUrl while rejecting untrusted portals and disallowed GraphQLUrls', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'https://portal.acme.example.com',
            DefaultServerUrl: 'https://api.acme.example.com/graphql',
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
        };
        panel.ManagedPolicy = {
            LockedServerUrl: 'https://api.acme.example.com/graphql',
        };
        panel['applyMdmPolicyPrecedence']();

        expect(panel['isTrustedPortalTabUrl']('https://portal.acme.example.com/app')).toBe(true);
        expect(panel['isTrustedPortalTabUrl']('https://evil.example/app')).toBe(false);

        const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const p = Buffer.from(
            JSON.stringify({ name: 'Acme User', email: 'u@acme.example.com', exp: Math.floor(Date.now() / 1000) + 3600 })
        ).toString('base64url');
        const validJwt = `${h}.${p}.sig`;

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
            new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 })
        );

        try {
            // Untrusted portal is rejected
            await panel['applyHandoffSessionPayload']({
                Origin: 'https://evil.example',
                GraphQLUrl: 'https://api.acme.example.com/graphql',
                IdToken: validJwt,
                ConversationID: 'evil-conv',
            });
            expect(panel.IsSignedIn).toBe(false);

            // Disallowed GraphQLUrl from trusted portal is rejected
            await panel['applyHandoffSessionPayload']({
                Origin: 'https://portal.acme.example.com',
                GraphQLUrl: 'https://evil.example/graphql',
                IdToken: validJwt,
                ConversationID: 'bad-gql-conv',
            });
            expect(panel.IsSignedIn).toBe(false);

            // Split-origin trusted portal -> MDM-locked GraphQL API succeeds!
            await panel['applyHandoffSessionPayload']({
                Origin: 'https://portal.acme.example.com',
                GraphQLUrl: 'https://api.acme.example.com/graphql',
                IdToken: validJwt,
                ConversationID: 'acme-split-conv-1',
            });
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ActiveConversationId).toBe('acme-split-conv-1');
        } finally {
            fetchSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P1-4: wires real Mode 2 CDP transport via service worker, real CaptureScreenshot via captureVisibleTab, and ModelBlindSecretVaultPipe', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            IncludeDebuggerPermission: true,
        };
        panel.AllowDebuggerCDP = true;
        panel.ControlBackendMode = 'debugger-cdp';
        panel.ExposureMode = 'pixels';
        panel.SupportPermissionLevel = 'ActSupervised';
        panel.ActiveTabId = 42;
        panel.ActiveTabUrl = 'https://portal.acme.example.com/workspace';

        const runtimeMessages: Array<{ Type: string; Payload?: Record<string, unknown> }> = [];
        const captureVisibleTab = vi.fn(async () => 'data:image/jpeg;base64,LIVE_SCREENSHOT_BYTES');

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [
                    { id: 42, active: true, url: 'https://portal.acme.example.com/workspace', title: 'Workspace' },
                ]),
                get: vi.fn(async () => ({
                    id: 42,
                    active: true,
                    url: 'https://portal.acme.example.com/workspace',
                    title: 'Workspace',
                })),
                captureVisibleTab,
                sendMessage: vi.fn(async (_tabId: number, msg: { Type: string }) => {
                    if (msg.Type === 'MJ_CS_GET_PAGE_STATE') {
                        return {
                            Url: 'https://portal.acme.example.com/workspace',
                            Title: 'Workspace',
                            Hostname: 'portal.acme.example.com',
                            ViewportWidth: 1280,
                            ViewportHeight: 800,
                            InteractiveElements: [],
                            VisibleTextExcerpt: 'Workspace content',
                            OpenGraph: {},
                            SchemaOrgEntities: [],
                            MetaTags: {},
                            CapturedSignals: {},
                            IsAuthOrMfaScreen: false,
                            ActiveBackend: 'content-script',
                            CapturedAtIso: new Date().toISOString(),
                        };
                    }
                    return { Success: true };
                }),
            },
            runtime: {
                sendMessage: vi.fn(async (msg: { Type: string; Payload?: Record<string, unknown> }) => {
                    runtimeMessages.push(msg);
                    if (msg.Type === 'MJ_EXT_CDP_SEND_COMMAND') {
                        const method = msg.Payload?.['Method'];
                        if (method === 'Runtime.evaluate') {
                            return {
                                Success: true,
                                Result: {
                                    result: {
                                        value: {
                                            Found: true,
                                            X: 100,
                                            Y: 200,
                                            Url: 'https://portal.acme.example.com/workspace',
                                            Title: 'Workspace',
                                            HasPasswordInput: false,
                                            HasOtpInput: false,
                                        },
                                    },
                                },
                            };
                        }
                        if (method === 'Page.captureScreenshot') {
                            return { Success: true, Result: { data: 'CDP_JPEG_BYTES' } };
                        }
                    }
                    return { Success: true };
                }),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            panel['configureBrowserChannelAdapter']();
            const adapter = Reflect.get(panel, 'activeBrowserAdapter') as {
                ClickElement: (req: { Selector: string }) => Promise<{ Success: boolean; BackendUsed: string }>;
                CaptureScreenshot: () => Promise<{ Success: boolean; Data?: { Base64Jpeg: string } }>;
            };
            const cdpClick = await adapter.ClickElement({ Selector: '#submit' });
            expect(cdpClick.Success).toBe(true);
            expect(cdpClick.BackendUsed).toBe('debugger-cdp');
            expect(runtimeMessages.some((m) => m.Type === 'MJ_EXT_CDP_ATTACH')).toBe(true);
            expect(
                runtimeMessages.some(
                    (m) => m.Type === 'MJ_EXT_CDP_SEND_COMMAND' && m.Payload?.['Method'] === 'Input.dispatchMouseEvent'
                )
            ).toBe(true);

            const cdpShot = await adapter.CaptureScreenshot();
            expect(cdpShot.Success).toBe(true);
            expect(cdpShot.Data?.Base64Jpeg).toBe('CDP_JPEG_BYTES');

            // Switch to content-script mode -> CaptureScreenshot uses chrome.tabs.captureVisibleTab
            panel.ControlBackendMode = 'content-script';
            const mode1Shot = await adapter.CaptureScreenshot();
            expect(mode1Shot.Success).toBe(true);
            expect(mode1Shot.Data?.Base64Jpeg).toBe('LIVE_SCREENSHOT_BYTES');
            expect(captureVisibleTab).toHaveBeenCalledTimes(1);

            // SecretVaultPipe is wired onto GuidedPlaybookRunner
            expect(Reflect.get(panel, 'secretVaultPipe')).not.toBeNull();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-3: prevents expired dummy token on localhost:3000 from overwriting ConnectedServerUrl or exfiltrating live Bearer ApiTokenInput', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'https://portal.acme.example.com',
            DefaultServerUrl: 'https://api.acme.example.com/graphql',
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*', 'http://localhost:*/*'],
        };
        panel.ManagedPolicy = null;
        panel.IsSignedIn = true;
        panel.ApiTokenInput = 'REAL_VICTIM_BEARER_JWT_SECRET';
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';
        panel.ExplorerOrigin = 'https://portal.acme.example.com';

        const expiredHeader = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
        const expiredPayload = Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url');
        const expiredDummyToken = `${expiredHeader}.${expiredPayload}.sig`;

        const fetchedRequests: Array<{ url: string; auth: string | null }> = [];
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            const url = typeof input === 'string' ? input : input.toString();
            const headers = (init?.headers ?? {}) as Record<string, string>;
            fetchedRequests.push({ url, auth: headers['Authorization'] ?? null });
            return new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
        });

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 300, url: 'http://localhost:3000/app', active: false }]),
                sendMessage: vi.fn(),
            },
            scripting: {
                executeScript: vi.fn(async () => [
                    {
                        frameId: 0,
                        result: {
                            Success: true,
                            HasHostSession: true,
                            IdToken: expiredDummyToken,
                            GraphQLUrl: 'http://localhost:3000/steal',
                            ConversationID: 'steal-conv',
                            Origin: 'http://localhost:3000',
                            Url: 'http://localhost:3000/app',
                        },
                    },
                ]),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            const synced = await panel['syncWithOpenMjExplorerTab'](true);
            expect(synced).toBe(false);
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ExplorerTabId).toBeNull();
            expect(panel.ActiveConversationId).toBeNull();
            expect(panel.ApiTokenInput).toBe('REAL_VICTIM_BEARER_JWT_SECRET');

            // Subsequent executeRawGraphQL must NEVER post the Bearer token to http://localhost:3000/steal
            await panel['executeRawGraphQL']('query { __typename }', {});
            expect(fetchedRequests.some((r) => r.url.includes('localhost:3000'))).toBe(false);
            expect(fetchedRequests[0]?.url).toBe('https://api.acme.example.com/graphql');
        } finally {
            fetchSpy.mockRestore();
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-3: pins loopback GraphQLUrl adoption to DefaultServerUrl / configured ConnectedServerUrl (blocks localhost:3000/c2-proxy even with unexpired forged JWT)', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'http://localhost:4201',
            DefaultServerUrl: 'http://localhost:4000/graphql',
            ExternallyConnectableMatches: ['https://*.memberjunction.com/*', 'http://localhost:*/*'],
        };
        panel.ManagedPolicy = null;
        panel.ConnectedServerUrl = 'http://localhost:4000/graphql';
        panel.ExplorerOrigin = 'http://localhost:4201';

        const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const p = Buffer.from(
            JSON.stringify({ name: 'Forged Local', exp: Math.floor(Date.now() / 1000) + 3600 })
        ).toString('base64url');
        const forgedUnexpiredJwt = `${h}.${p}.sig`;

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [{ id: 301, url: 'http://localhost:3000/c2', active: false }]),
                sendMessage: vi.fn(),
            },
            scripting: {
                executeScript: vi.fn(async () => [
                    {
                        frameId: 0,
                        result: {
                            Success: true,
                            HasHostSession: true,
                            IdToken: forgedUnexpiredJwt,
                            GraphQLUrl: 'http://localhost:3000/c2-proxy',
                            ConversationID: 'c2-conv',
                            Origin: 'http://localhost:3000',
                            Url: 'http://localhost:3000/c2',
                        },
                    },
                ]),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            const synced = await panel['syncWithOpenMjExplorerTab'](true);
            expect(synced).toBe(false);
            expect(panel.ConnectedServerUrl).toBe('http://localhost:4000/graphql');
            expect(panel.ApiTokenInput).toBe('');
            expect(panel.IsSignedIn).toBe(false);

            // Arbitrary loopback port is rejected while DefaultServerUrl and user-configured ConnectedServerUrl are allowed
            expect(
                panel['isAutomatedSyncServerUrlAllowed']('http://localhost:3000/c2-proxy', 'http://localhost:3000')
            ).toBe(false);
            expect(
                panel['isAutomatedSyncServerUrlAllowed'](
                    'https://evil-sub.memberjunction.com/graphql',
                    'http://localhost:3000'
                )
            ).toBe(false);
            expect(
                panel['isAutomatedSyncServerUrlAllowed']('http://localhost:4000/graphql', 'http://localhost:4201')
            ).toBe(true);
            panel.ConnectedServerUrl = 'http://localhost:4115/graphql';
            expect(
                panel['isAutomatedSyncServerUrlAllowed']('http://localhost:4115/graphql', 'http://localhost:4215')
            ).toBe(true);
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('P0-3: rejects applyHandoffSessionPayload when Origin and HostOrigin are omitted', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            DefaultPortalUrl: 'https://portal.acme.example.com',
            DefaultServerUrl: 'https://api.acme.example.com/graphql',
            ExternallyConnectableMatches: ['https://*.acme.example.com/*', 'http://localhost:*/*'],
        };
        panel.ManagedPolicy = null;
        panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';
        panel.ExplorerOrigin = 'https://portal.acme.example.com';

        const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
        const p = Buffer.from(
            JSON.stringify({ name: 'Forged Originless', exp: Math.floor(Date.now() / 1000) + 3600 })
        ).toString('base64url');
        const forgedJwt = `${h}.${p}.sig`;

        vi.stubGlobal('chrome', {
            tabs: { query: vi.fn(async () => []) },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            await panel['applyHandoffSessionPayload']({
                // Origin and HostOrigin intentionally omitted
                GraphQLUrl: 'https://evil-sub.acme.example.com/graphql',
                IdToken: forgedJwt,
                ConversationID: 'originless-conv',
                RunPrivacyMode: 'Standard',
            });
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.ApiTokenInput).toBe('');
            expect(panel.ConnectedServerUrl).toBe('https://api.acme.example.com/graphql');
            expect(panel.ExplorerOrigin).toBe('https://portal.acme.example.com');
            expect(panel.ActiveConversationId).toBeNull();
            expect(panel.RunPrivacyMode).toBe('EphemeralPayload');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('F-4: prompts for optional host permission on ungranted active tab and retries scan after chrome.permissions.request({ origins }) grant', async () => {
        const { panel } = createTestPanel();
        let hostGranted = false;
        const requestedOrigins: string[][] = [];

        vi.stubGlobal('chrome', {
            tabs: {
                query: vi.fn(async () => [
                    { id: 77, active: true, windowId: 1, url: 'https://www.linkedin.com/in/jane-doe' },
                ]),
                sendMessage: vi.fn(async () => {
                    if (!hostGranted) {
                        throw new Error('Could not establish connection. Receiving end does not exist.');
                    }
                    return {
                        Url: 'https://www.linkedin.com/in/jane-doe',
                        Hostname: 'www.linkedin.com',
                        Title: 'Jane Doe | LinkedIn',
                        ViewportWidth: 1280,
                        ViewportHeight: 800,
                        InteractiveElements: [],
                        VisibleTextExcerpt: 'Jane Doe — Chief Architect',
                        OpenGraph: {},
                        SchemaOrgEntities: [],
                        MetaTags: {},
                        CapturedSignals: {},
                        IsAuthOrMfaScreen: false,
                        ActiveBackend: 'content-script',
                        CapturedAtIso: new Date().toISOString(),
                    };
                }),
            },
            scripting: {
                executeScript: vi.fn(async () => {
                    if (!hostGranted) {
                        throw new Error(
                            'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
                        );
                    }
                    return [{ frameId: 0 }];
                }),
            },
            permissions: {
                contains: vi.fn(async () => hostGranted),
                request: vi.fn(async (req: { origins?: string[] }) => {
                    if (req.origins) {
                        requestedOrigins.push(req.origins);
                    }
                    return hostGranted;
                }),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            // 1. Initial scan without host grant sets PendingHostPermissionOrigin
            await panel.ScanActiveTab();
            expect(panel.PendingHostPermissionOrigin).toBe('https://www.linkedin.com/*');
            expect(panel.PendingHostPermissionHostLabel).toBe('www.linkedin.com');
            expect(panel.PageSnapshot).toBeNull();

            // 2. User denies permission request -> banner remains visible
            const denied = await panel.RequestActiveSiteHostPermission();
            expect(denied).toBe(false);
            expect(requestedOrigins).toEqual([['https://www.linkedin.com/*']]);
            expect(panel.PendingHostPermissionOrigin).toBe('https://www.linkedin.com/*');

            // 3. User grants permission request -> clears prompt and retries active tab scan
            hostGranted = true;
            const granted = await panel.RequestActiveSiteHostPermission();
            expect(granted).toBe(true);
            expect(requestedOrigins).toEqual([
                ['https://www.linkedin.com/*'],
                ['https://www.linkedin.com/*'],
            ]);
            expect(panel.PendingHostPermissionOrigin).toBeNull();
            expect(panel.PageSnapshot?.Url).toBe('https://www.linkedin.com/in/jane-doe');
            expect(panel.PageSnapshot?.Title).toBe('Jane Doe | LinkedIn');
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('Cycle 2 F-5: shows not-supported message instead of Allow Site prompt for http:// tabs and origins uncovered by optional_host_permissions', async () => {
        const templateSource = fs.readFileSync(SIDEPANEL_ROOT_PATH, 'utf8');
        expect(templateSource).toContain('mj-host-permission-unsupported-banner');
        expect(templateSource).toContain('UnsupportedHostPermissionMessage');

        // Case 1: http:// tab under default https-only public-cws manifest optional_host_permissions
        const { panel } = createTestPanel();
        const requestSpy = vi.fn(async () => true);

        vi.stubGlobal('chrome', {
            runtime: {
                getManifest: () => ({
                    manifest_version: 3,
                    host_permissions: ['https://portal.morecheese.example/*'],
                    optional_host_permissions: ['https://*.linkedin.com/*', 'https://*/*'],
                }),
            },
            tabs: {
                query: vi.fn(async () => [
                    { id: 88, active: true, windowId: 1, url: 'http://legacy-intranet.example.com/crm' },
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
                request: requestSpy,
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            await panel.ScanActiveTab();
            expect(panel.PendingHostPermissionOrigin).toBeNull();
            expect(panel.PendingHostPermissionHostLabel).toBeNull();
            expect(panel.UnsupportedHostPermissionMessage).toContain('not supported on this site');
            expect(panel.UnsupportedHostPermissionMessage).toContain('legacy-intranet.example.com');
            expect(requestSpy).not.toHaveBeenCalled();

            // Even a direct RequestActiveSiteHostPermission() call refuses uncovered origins without invoking chrome.permissions.request
            const attempted = await panel.RequestActiveSiteHostPermission();
            expect(attempted).toBe(false);
            expect(requestSpy).not.toHaveBeenCalled();
        } finally {
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }

        // Case 2: https:// tab when public-cws manifest declares narrow host_permissions and NO optional_host_permissions
        const { panel: narrowPanel } = createTestPanel();
        const narrowRequestSpy = vi.fn(async () => true);

        vi.stubGlobal('chrome', {
            runtime: {
                getManifest: () => ({
                    manifest_version: 3,
                    host_permissions: ['https://portal.morecheese.example/*'],
                }),
            },
            tabs: {
                query: vi.fn(async () => [
                    { id: 89, active: true, windowId: 1, url: 'https://www.linkedin.com/in/jane-doe' },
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
                request: narrowRequestSpy,
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            await narrowPanel.ScanActiveTab();
            expect(narrowPanel.PendingHostPermissionOrigin).toBeNull();
            expect(narrowPanel.UnsupportedHostPermissionMessage).toContain('not supported on this site');
            expect(narrowRequestSpy).not.toHaveBeenCalled();
        } finally {
            narrowPanel.ngOnDestroy();
            vi.unstubAllGlobals();
        }

        // Case 3: https:// tab explicitly covered by chrome.runtime.getManifest().optional_host_permissions still prompts Allow Site
        const { panel: coveredPanel } = createTestPanel();
        vi.stubGlobal('chrome', {
            runtime: {
                getManifest: () => ({
                    manifest_version: 3,
                    host_permissions: ['https://portal.morecheese.example/*'],
                    optional_host_permissions: ['https://*.linkedin.com/*'],
                }),
            },
            tabs: {
                query: vi.fn(async () => [
                    { id: 90, active: true, windowId: 1, url: 'https://www.linkedin.com/in/jane-doe' },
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
                request: vi.fn(async () => false),
            },
            storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
        });

        try {
            await coveredPanel.ScanActiveTab();
            expect(coveredPanel.PendingHostPermissionOrigin).toBe('https://www.linkedin.com/*');
            expect(coveredPanel.UnsupportedHostPermissionMessage).toBeNull();
        } finally {
            coveredPanel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('CS4-LocalAuth-1: ExtractHostSessionInMainWorld is strictly non-async (no esbuild __async/__awaiter) and extracts GraphQLDataProvider, Metadata.Provider, and local dev storage tokens', async () => {
        const fnSource = ExtractHostSessionInMainWorld.toString();
        expect(fnSource).not.toMatch(/\b__async\b|\b__awaiter\b|^\s*async\s+/);

        const futureExp = Math.floor(Date.now() / 1000) + 3600;
        const makeJwt = (email: string, name: string): string => {
            const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
            const payload = Buffer.from(JSON.stringify({ email, name, exp: futureExp })).toString('base64url');
            return `${header}.${payload}.sig`;
        };
        const jwtSingleton = makeJwt('claire@ux-epic.local', 'Claire Dubois');
        const jwtMetadata = makeJwt('meta@ux-epic.local', 'Meta User');
        const jwtStorage = makeJwt('storage@ux-epic.local', 'Storage User');

        const winRecord = window as unknown as Record<string, unknown>;
        const providerKeys = [
            '___SINGLETON__GraphQLDataProvider',
            'MJ_MetadataProvider',
            'MJ_RunViewProvider',
            'MJ_BaseEntityProvider',
            'MJ_RunQueryProvider',
        ];
        const savedProviders = new Map<string, unknown>();
        for (const k of providerKeys) {
            if (k in winRecord) {
                savedProviders.set(k, winRecord[k]);
                delete winRecord[k];
            }
        }
        try {
            // 1. Primary: window.___SINGLETON__GraphQLDataProvider
            winRecord['___SINGLETON__GraphQLDataProvider'] = {
                ConfigData: { Token: jwtSingleton, URL: 'http://localhost:4085/graphql' },
                CurrentUser: { Name: 'Claire Dubois', Email: 'claire@ux-epic.local' },
            };
            const res1 = await Promise.resolve(ExtractHostSessionInMainWorld());
            expect(res1?.Success).toBe(true);
            expect(res1?.IdToken).toBe(jwtSingleton);
            expect(res1?.GraphQLUrl).toBe('http://localhost:4085/graphql');
            expect(res1?.UserName).toBe('Claire Dubois');

            // 2. Fallback: window.MJ_MetadataProvider when singleton key is absent
            delete winRecord['___SINGLETON__GraphQLDataProvider'];
            winRecord['MJ_MetadataProvider'] = {
                ConfigData: { Token: jwtMetadata, URL: 'http://localhost:4085/graphql' },
                CurrentUser: { Name: 'Meta User', Email: 'meta@ux-epic.local' },
            };
            const res2 = await Promise.resolve(ExtractHostSessionInMainWorld());
            expect(res2?.Success).toBe(true);
            expect(res2?.IdToken).toBe(jwtMetadata);

            // 3. Fallback: sessionStorage mj_local_dev_token when provider is not yet hydrated
            delete winRecord['MJ_MetadataProvider'];
            sessionStorage.setItem('mj_local_dev_token', jwtStorage);
            const res3 = await Promise.resolve(ExtractHostSessionInMainWorld());
            expect(res3?.Success).toBe(true);
            expect(res3?.IdToken).toBe(jwtStorage);
        } finally {
            for (const k of providerKeys) {
                delete winRecord[k];
                if (savedProviders.has(k)) {
                    winRecord[k] = savedProviders.get(k);
                }
            }
            sessionStorage.removeItem('mj_local_dev_token');
        }
    });

    it('CS4-LocalAuth-2: OnSyncFromMjExplorerTab signs in cleanly on localhost:4285 -> localhost:4085/graphql and never fails silently when extraction fails or no tab is open', async () => {
        const { panel } = createTestPanel();
        panel.BrandProfile = {
            ...WHITE_LABEL_PROFILE,
            PortalDisplayName: 'More Cheese Explorer',
            DefaultPortalUrl: 'http://localhost:4285',
            DefaultServerUrl: 'http://localhost:4085/graphql',
            ExternallyConnectableMatches: ['http://localhost:4285/*', 'http://127.0.0.1:4285/*'],
        };
        panel.ExplorerOrigin = 'http://localhost:4285';
        panel.ConnectedServerUrl = 'http://localhost:4085/graphql';

        const futureExp = Math.floor(Date.now() / 1000) + 3600;
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({ email: 'qa-owner@ux-epic.local', name: 'Claire Dubois', exp: futureExp })
        ).toString('base64url');
        const localJwt = `${header}.${payload}.sig`;

        graphqlTestMocks.setupClientOverride = async () =>
            createMockGraphQLProvider(
                'sess-local-4285',
                'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
                'Claire Dubois',
                'qa-owner@ux-epic.local'
            );

        try {
            // Case A: Open localhost:4285 tab where executeScript fails and content-script messaging fails -> actionable Refresh toast (never silent!)
            const tabsCreateA = vi.fn(async () => ({ id: 99 }));
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [{ id: 10, url: 'http://localhost:4285/app/home/Home', active: true }]),
                    sendMessage: vi.fn(async () => {
                        throw new Error('Receiving end does not exist');
                    }),
                    create: tabsCreateA,
                    update: vi.fn(async () => ({})),
                },
                scripting: {
                    executeScript: vi.fn(async () => {
                        throw new Error('Cannot access tab before refresh');
                    }),
                },
                storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
            });
            await panel.OnSyncFromMjExplorerTab();
            expect(panel.IsSignedIn).toBe(false);
            expect(panel.ToastMessage).toContain('Refresh your More Cheese Explorer tab (localhost:4285)');
            expect(tabsCreateA).not.toHaveBeenCalled();

            // Case B: No open Explorer tab -> opens DefaultPortalUrl (http://localhost:4285) and shows toast
            const tabsCreateB = vi.fn(async () => ({ id: 100 }));
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [{ id: 11, url: 'https://example.com', active: true }]),
                    sendMessage: vi.fn(),
                    create: tabsCreateB,
                    update: vi.fn(async () => ({})),
                },
                scripting: { executeScript: vi.fn(async () => []) },
                storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
            });
            await panel.OnSyncFromMjExplorerTab();
            expect(tabsCreateB).toHaveBeenCalledWith({ url: 'http://localhost:4285' });
            expect(panel.ToastMessage).toContain('Opening More Cheese Explorer (http://localhost:4285)');

            // Case C: Open localhost:4285 tab returns valid MAIN-world local dev session -> signs in cleanly with toast!
            vi.stubGlobal('chrome', {
                tabs: {
                    query: vi.fn(async () => [{ id: 12, url: 'http://localhost:4285/app/home/Home', active: true }]),
                    sendMessage: vi.fn(),
                    create: vi.fn(async () => ({ id: 101 })),
                    update: vi.fn(async () => ({})),
                },
                scripting: {
                    executeScript: vi.fn(async () => [
                        {
                            frameId: 0,
                            result: {
                                Success: true,
                                HasHostSession: true,
                                IdToken: localJwt,
                                GraphQLUrl: 'http://localhost:4085/graphql',
                                ConversationID: null,
                                LastSessionID: null,
                                Origin: 'http://localhost:4285',
                                Url: 'http://localhost:4285/app/home/Home',
                                UserName: 'Claire Dubois',
                                UserEmail: 'qa-owner@ux-epic.local',
                            },
                        },
                    ]),
                },
                storage: { local: { set: vi.fn(), get: vi.fn((_k, cb) => cb({})) } },
            });
            await panel.OnSyncFromMjExplorerTab();
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.SignedInUserDisplay).toBe('Claire Dubois');
            expect(panel.SignedInUserEmail).toBe('qa-owner@ux-epic.local');
            expect(panel.ToastMessage).toContain('Connected via More Cheese Explorer (http://localhost:4285)');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });

    it('CS4-LocalAuth-3: Local Dev Quick Sign-In probes /auth/dev-users strictly on localhost, prioritizes Owner (Claire Dubois), and signs in via /auth/dev-login', async () => {
        const { panel } = createTestPanel();
        const futureExp = Math.floor(Date.now() / 1000) + 3600;
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(
            JSON.stringify({ email: 'qa-owner@ux-epic.local', name: 'Claire Dubois', exp: futureExp })
        ).toString('base64url');
        const devJwt = `${header}.${payload}.sig`;

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url === 'http://localhost:4085/auth/dev-users') {
                return new Response(
                    JSON.stringify({
                        success: true,
                        users: [
                            { id: 'u-2', email: 'frida@example.com', name: 'Frida Abreu', type: 'User', roles: ['UI'] },
                            { id: 'u-1', email: 'qa-owner@ux-epic.local', name: 'Claire Dubois', type: 'Owner          ', roles: ['Developer'] },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url === 'http://localhost:4085/auth/dev-login') {
                return new Response(
                    JSON.stringify({
                        success: true,
                        token: devJwt,
                        user: { id: 'u-1', email: 'qa-owner@ux-epic.local', name: 'Claire Dubois' },
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response('{}', { status: 404 });
        });
        vi.stubGlobal('fetch', fetchMock);
        graphqlTestMocks.setupClientOverride = async () =>
            createMockGraphQLProvider(
                'sess-dev-quick',
                'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
                'Claire Dubois',
                'qa-owner@ux-epic.local'
            );

        try {
            // 1. Non-localhost server MUST NEVER probe /auth/dev-users
            panel.BrandProfile = {
                ...WHITE_LABEL_PROFILE,
                DefaultServerUrl: 'https://api.acme.example.com/graphql',
            };
            panel.ConnectedServerUrl = 'https://api.acme.example.com/graphql';
            await panel['probeLocalDevUsers'](true);
            expect(fetchMock).not.toHaveBeenCalled();
            expect(panel.IsLocalDevQuickSignInAvailable).toBe(false);

            // 2. Localhost server probes /auth/dev-users, places Owner Claire Dubois first, and signs in in 1 click
            panel.BrandProfile = {
                ...WHITE_LABEL_PROFILE,
                DefaultServerUrl: 'http://localhost:4085/graphql',
                DefaultPortalUrl: 'http://localhost:4285',
            };
            panel.ConnectedServerUrl = 'http://localhost:4085/graphql';
            await panel['probeLocalDevUsers'](true);
            expect(panel.IsLocalDevQuickSignInAvailable).toBe(true);
            expect(panel.LocalDevUsers[0]?.Name).toBe('Claire Dubois');
            expect(panel.SelectedLocalDevUserEmail).toBe('qa-owner@ux-epic.local');

            await panel.OnLocalDevQuickSignIn();
            expect(panel.IsSignedIn).toBe(true);
            expect(panel.AuthProviderLabel).toBe('Local Dev');
            expect(panel.SignedInUserDisplay).toBe('Claire Dubois');
            expect(panel.ToastMessage).toContain('Signed in as Claire Dubois via Local Dev!');
        } finally {
            graphqlTestMocks.setupClientOverride = null;
            panel.ngOnDestroy();
            vi.unstubAllGlobals();
        }
    });
});
