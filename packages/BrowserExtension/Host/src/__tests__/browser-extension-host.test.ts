import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    BootstrapContentScript,
    ChromeDebuggerServiceWorkerTransport,
    ExtensionContentScriptRuntime,
    ExtensionOffscreenAudioDaemon,
    ExtensionServiceWorkerRuntime,
    ExtensionSidePanelController,
    WebExtensionBrowserBridge,
} from '../index.js';
import {
    ExtensionSessionHandoffCoordinator,
    type ExtensionBrandProfile,
} from '@memberjunction/browser-extension-core';

describe('@memberjunction/browser-extension-host', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="mj-extension-sidepanel-root"></div>`;
        ExtensionOffscreenAudioDaemon.Instance.StopSession();
    });

    it('bootstraps ExtensionContentScriptRuntime, sets ready attribute, and handles MJ_CS_GET_PAGE_STATE & Coach-Marks', async () => {
        document.body.innerHTML = `
            <input id="search-box" type="text" value="Wikipedia" />
            <button id="go-btn">Search</button>
        `;
        const goBtn = document.getElementById('go-btn') as HTMLElement;
        vi.spyOn(goBtn, 'getBoundingClientRect').mockReturnValue({
            x: 20,
            y: 40,
            left: 20,
            top: 40,
            right: 120,
            bottom: 80,
            width: 100,
            height: 40,
            toJSON: () => ({}),
        });
        const runtime = BootstrapContentScript();
        expect(runtime).not.toBeNull();
        expect(document.documentElement.getAttribute('data-mj-extension-content-script')).toBe('ready');

        const state = await runtime!.HandleCommand({
            Type: 'MJ_CS_GET_PAGE_STATE',
        });
        expect('Url' in state).toBe(true);

        const highlightRes = await runtime!.HandleCommand({
            Type: 'MJ_CS_HIGHLIGHT_ELEMENT',
            Payload: {
                Selector: '#go-btn',
                Label: 'Click Search',
                StepBadge: 'Step 1',
            },
        });
        expect('Success' in highlightRes && highlightRes.Success).toBe(true);
        expect(runtime!.CoachMarks.ActiveCount).toBe(1);

        await runtime!.HandleCommand({ Type: 'MJ_CS_CLEAR_HIGHLIGHTS' });
        expect(runtime!.CoachMarks.ActiveCount).toBe(0);
    });

    it('handles externally_connectable ping & Topology A 0ms session handoff in ExtensionServiceWorkerRuntime', async () => {
        const sw = ExtensionServiceWorkerRuntime.Instance;
        sw.Initialize({
            BrandSlug: 'acme-assist',
            Version: '6.2.0',
            ExternallyConnectableMatches: ['https://portal.acme.example.com/*'],
        });

        const ping = await sw.HandleExternalMessage(
            { Type: 'MJ_EXT_PING' },
            { url: 'https://portal.acme.example.com/app' }
        );
        expect('Installed' in ping && ping.Installed).toBe(true);
        if ('BrandSlug' in ping) {
            expect(ping.BrandSlug).toBe('acme-assist');
        }

        const ack = await sw.HandleExternalMessage(
            {
                Type: 'MJ_EXT_SESSION_HANDOFF',
                Payload: {
                    Topology: 'topology-a-shared-daemon',
                    SessionID: 'sess-acme-1',
                    ConversationID: 'conv-acme-1',
                    AgentID: 'agent-acme',
                    HostOrigin: 'https://portal.acme.example.com',
                },
            },
            { url: 'https://portal.acme.example.com/app' }
        );
        expect('Accepted' in ack && ack.Accepted).toBe(true);
        if ('ZeroBlipGuaranteed' in ack) {
            expect(ack.ZeroBlipGuaranteed).toBe(true);
        }

        // Reject untrusted external origin
        const blocked = await sw.HandleExternalMessage(
            { Type: 'MJ_EXT_PING' },
            { url: 'https://evil.example/phish' }
        );
        expect(blocked).toMatchObject({ Success: false, Error: 'unauthorized_sender' });

        const audioStatus = ExtensionOffscreenAudioDaemon.Instance.RecordZeroBlipNavigation();
        expect(audioStatus.Running).toBe(true);
        expect(audioStatus.ActiveSessionID).toBe('sess-acme-1');
        expect(audioStatus.ZeroBlipTransitionsCount).toBe(1);
    });

    it('requests optional "debugger" permission on demand in ChromeDebuggerServiceWorkerTransport', async () => {
        let requestedPermissions: string[] = [];
        let attachedTabId = -1;
        const globalObj = globalThis as Record<string, unknown>;
        globalObj['chrome'] = {
            permissions: {
                contains: async () => false,
                request: async (p: { permissions: string[] }) => {
                    requestedPermissions = p.permissions;
                    return true;
                },
            },
            debugger: {
                attach: async (target: { tabId: number }) => {
                    attachedTabId = target.tabId;
                },
                detach: async () => {
                    attachedTabId = -1;
                },
                sendCommand: async () => ({ ok: true }),
            },
        };

        const transport = new ChromeDebuggerServiceWorkerTransport();
        await transport.Attach(42);
        expect(requestedPermissions).toEqual(['debugger']);
        expect(attachedTabId).toBe(42);
        expect(transport.IsAttached(42)).toBe(true);

        await transport.Detach(42);
        expect(transport.IsAttached(42)).toBe(false);
        delete globalObj['chrome'];
    });

    it('mounts ExtensionSidePanelController and hydrates BrandKit CSS tokens', () => {
        const northwindBrand: ExtensionBrandProfile = {
            BrandSlug: 'northwind-portal',
            BrandName: 'Northwind — Continuous Learning Companion',
            ShortName: 'Northwind',
            Version: '6.2.0',
            Description: 'Continuous learning companion',
            AssistantDisplayName: 'Northwind',
            Tagline: 'Continuous Learning & Workflow Companion',
            DefaultControlBackend: 'content-script',
            IncludeDebuggerPermission: true,
            HostPermissions: ['<all_urls>'],
            ExternallyConnectableMatches: ['https://portal.northwind.example.com/*'],
            BlockedDomains: [],
            ThemeSeeds: {
                primary: '#0ea5e9',
                accent: '#10b981',
                radius: 10,
            },
            Icons: {
                Icon16: 'icons/icon-16.png',
                Icon32: 'icons/icon-32.png',
                Icon48: 'icons/icon-48.png',
                Icon128: 'icons/icon-128.png',
            },
        };

        const controller = new ExtensionSidePanelController(northwindBrand);
        const theme = controller.Mount(document);
        expect(theme.BrandSlug).toBe('northwind-portal');
        const root = document.getElementById('mj-extension-sidepanel-root');
        expect(root?.getAttribute('data-brand-slug')).toBe('northwind-portal');
        expect(root?.textContent).toContain('Northwind');

        expect(controller.SetExposure('state')).toBe('state');
        expect(controller.SetControlMode('auto')).toBe('auto');
    });

    it('normalizes WebExtensionBrowserBridge across Chrome/Edge, Firefox, and Safari', async () => {
        // 1. Chromium (Chrome / Edge): sidePanel + offscreen + debugger
        let chromeSidePanelOpened = false;
        let chromeOffscreenCreated = false;
        const chromeRuntime: Record<string, unknown> = {
            chrome: {
                sidePanel: {
                    open: async () => {
                        chromeSidePanelOpened = true;
                    },
                    setPanelBehavior: async () => undefined,
                },
                offscreen: {
                    hasDocument: async () => false,
                    createDocument: async () => {
                        chromeOffscreenCreated = true;
                    },
                },
                debugger: {
                    attach: async () => undefined,
                },
            },
        };

        expect(WebExtensionBrowserBridge.DetectBrowserTarget(chromeRuntime)).toBe('chrome');
        expect(WebExtensionBrowserBridge.SupportsDebuggerCDP(chromeRuntime)).toBe(true);
        expect(WebExtensionBrowserBridge.SupportsOffscreenDocument(chromeRuntime)).toBe(true);
        const chromeOpen = await WebExtensionBrowserBridge.OpenSidePanel({ WindowId: 1 }, chromeRuntime);
        expect(chromeOpen.OpenedVia).toBe('sidePanel');
        expect(chromeSidePanelOpened).toBe(true);
        const chromeAudio = await WebExtensionBrowserBridge.EnsureAudioDaemonHost('offscreen.html', chromeRuntime);
        expect(chromeAudio.HostMode).toBe('offscreen-document');
        expect(chromeOffscreenCreated).toBe(true);

        // 2. Firefox: browser.sidebarAction, no offscreen, no debugger
        let firefoxSidebarOpened = false;
        const firefoxRuntime: Record<string, unknown> = {
            browser: {
                sidebarAction: {
                    open: async () => {
                        firefoxSidebarOpened = true;
                    },
                    setPanel: async () => undefined,
                },
            },
        };

        expect(WebExtensionBrowserBridge.DetectBrowserTarget(firefoxRuntime)).toBe('firefox');
        expect(WebExtensionBrowserBridge.SupportsDebuggerCDP(firefoxRuntime)).toBe(false);
        expect(WebExtensionBrowserBridge.SupportsOffscreenDocument(firefoxRuntime)).toBe(false);
        const firefoxOpen = await WebExtensionBrowserBridge.OpenSidePanel({}, firefoxRuntime);
        expect(firefoxOpen.OpenedVia).toBe('sidebarAction');
        expect(firefoxSidebarOpened).toBe(true);
        const firefoxAudio = await WebExtensionBrowserBridge.EnsureAudioDaemonHost('offscreen.html', firefoxRuntime);
        expect(firefoxAudio.HostMode).toBe('inline-event-page');

        // 3. Safari: action.openPopup with fallback to tabs.create
        let safariTabCreatedUrl = '';
        const safariRuntime: Record<string, unknown> = {
            browser: {
                action: {
                    openPopup: async () => {
                        throw new Error('User gesture required');
                    },
                },
                runtime: {
                    getURL: (p: string) => `safari-web-extension://abc/${p}`,
                },
                tabs: {
                    create: async (opts: { url: string }) => {
                        safariTabCreatedUrl = opts.url;
                    },
                },
            },
        };

        expect(WebExtensionBrowserBridge.DetectBrowserTarget(safariRuntime)).toBe('safari');
        const safariOpen = await WebExtensionBrowserBridge.OpenSidePanel({}, safariRuntime);
        expect(safariOpen.OpenedVia).toBe('tabFallback');
        expect(safariTabCreatedUrl).toBe('safari-web-extension://abc/sidepanel.html');
    });

    it('hydrates ExtensionServiceWorkerRuntime dynamically from brand-config.js and enforces MDM + SupportPermissionLadder in ExtensionSidePanelController', async () => {
        const globalObj = globalThis as Record<string, unknown>;
        const previousProfile = globalObj['__MJ_EXTENSION_BRAND_PROFILE__'];
        const previousChrome = globalObj['chrome'];
        try {
            globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] = {
                BrandSlug: 'custom-enterprise',
                BrandName: 'Custom Enterprise Companion',
                ShortName: 'Custom',
                Version: '4.7.2',
                Description: 'White-label enterprise extension',
                AssistantDisplayName: 'Enterprise Helper',
                PortalDisplayName: 'Enterprise Portal',
                PlatformDisplayName: 'Enterprise Cloud',
                Tagline: 'Enterprise Workflows',
                DefaultServerUrl: 'https://api.enterprise.example.com/graphql',
                DefaultAuthProvider: 'custom-oidc',
                DefaultControlBackend: 'content-script',
                IncludeDebuggerPermission: false,
                RunPrivacyMode: 'EphemeralPayload',
                HostPermissions: ['<all_urls>'],
                ExternallyConnectableMatches: ['https://portal.enterprise.example.com/*'],
                BlockedDomains: [],
                ThemeSeeds: { primary: '#0f766e', accent: '#14b8a6', tertiary: '#134e4a', radius: 8 },
                Icons: {
                    Icon16: 'icons/icon-16.png',
                    Icon32: 'icons/icon-32.png',
                    Icon48: 'icons/icon-48.png',
                    Icon128: 'icons/icon-128.png',
                },
            };
            globalObj['chrome'] = {
                runtime: {
                    getManifest: () => ({ version: '4.7.2' }),
                },
            };

            const sw = ExtensionServiceWorkerRuntime.Instance;
            sw.HydrateFromBrandConfig();
            const ping = await sw.HandleExternalMessage({ Type: 'MJ_EXT_PING' });
            expect('BrandSlug' in ping && ping.BrandSlug).toBe('custom-enterprise');
            expect('Version' in ping && ping.Version).toBe('4.7.2');

            const ack = await sw.HandleExternalMessage({
                Type: 'MJ_EXT_SESSION_HANDOFF',
                Payload: {
                    Topology: 'topology-a-shared-daemon',
                    SessionID: 'sess-ent-1',
                    ConversationID: 'conv-ent-1',
                    AgentID: 'agent-ent',
                    HostOrigin: 'https://portal.enterprise.example.com',
                },
            });
            expect('RunPrivacyMode' in ack && ack.RunPrivacyMode).toBe('EphemeralPayload');

            const ackExplicitStandard = await sw.HandleExternalMessage({
                Type: 'MJ_EXT_SESSION_HANDOFF',
                Payload: {
                    Topology: 'topology-a-shared-daemon',
                    SessionID: 'sess-ent-2',
                    ConversationID: 'conv-ent-2',
                    AgentID: 'agent-ent',
                    HostOrigin: 'https://portal.enterprise.example.com',
                    RunPrivacyMode: 'Standard',
                },
            });
            expect('RunPrivacyMode' in ackExplicitStandard && ackExplicitStandard.RunPrivacyMode).toBe('Standard');

            const brandProfile = globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] as ExtensionBrandProfile;
            const controller = new ExtensionSidePanelController(brandProfile);
            expect(controller.Channel.GetRunPrivacyMode()).toBe('EphemeralPayload');

            const resolution = controller.ApplyManagedPolicy({
                LockedServerUrl: 'https://mdm.enterprise.example.com/graphql',
                LockedSupportPermissionCeiling: 'CoBrowseHighlight',
                LockedExposureCeiling: 'state',
                TenantOrganizationID: 'tenant-ent-77',
            });
            expect(resolution.EffectiveSupportPermission).toBe('CoBrowseHighlight');
            expect(resolution.EffectiveExposure).toBe('state');

            // Attempt to raise support permission above MDM ceiling -> stays clamped
            expect(controller.SetSupportPermissionLevel('ActSupervised')).toBe('CoBrowseHighlight');

            let supervisorCalls = 0;
            controller.SetPreActSupervisorHook(() => {
                supervisorCalls += 1;
                return { Allow: true };
            });

            // Mutating verb blocked deterministically by SupportPermissionLadder in CoBrowseHighlight
            const blockedClick = await controller.Channel.ApplyVerb(
                'ClickElement',
                { selector: '#submit' },
                'agent'
            );
            expect(blockedClick.Success).toBe(false);
            expect(blockedClick.ErrorCode).toBe('support_permission_mutating_blocked');
            expect(supervisorCalls).toBe(0);
        } finally {
            if (previousProfile === undefined) {
                delete globalObj['__MJ_EXTENSION_BRAND_PROFILE__'];
            } else {
                globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] = previousProfile;
            }
            if (previousChrome === undefined) {
                delete globalObj['chrome'];
            } else {
                globalObj['chrome'] = previousChrome;
            }
        }
    });

    it('restores requested exposure and support permission levels when restrictive managed policy ceilings are removed', () => {
        const controller = new ExtensionSidePanelController({
            BrandSlug: 'restore-test',
            BrandName: 'Restore Test',
            ShortName: 'Restore',
            Version: '1.0.0',
            Description: 'Verify MDM policy removal restores requested exposure and support permission',
            AssistantDisplayName: 'Restore',
            Tagline: 'MDM restoration test',
            DefaultControlBackend: 'content-script',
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
        });

        // User requests permissive exposure and support permission
        expect(controller.SetExposure('pixels')).toBe('pixels');
        expect(controller.SetSupportPermissionLevel('ActSupervised')).toBe('ActSupervised');

        // Apply restrictive MDM ceilings -> both clamp down
        const clamped = controller.ApplyManagedPolicy({
            LockedExposureCeiling: 'none',
            LockedSupportPermissionCeiling: 'Disabled',
        });
        expect(clamped.EffectiveExposure).toBe('none');
        expect(clamped.EffectiveSupportPermission).toBe('Disabled');
        expect(controller.Channel.Exposure).toBe('none');
        expect(controller.SupportPermissionLevel).toBe('Disabled');

        // User updates requested settings while restrictive policy is active -> still clamped
        expect(controller.SetExposure('state')).toBe('none');
        expect(controller.SetSupportPermissionLevel('ActWithApproval')).toBe('Disabled');

        // Remove restrictive policy -> independently requested settings ('state' and 'ActWithApproval') restore
        const restored = controller.ApplyManagedPolicy(null);
        expect(restored.EffectiveExposure).toBe('state');
        expect(restored.EffectiveSupportPermission).toBe('ActWithApproval');
        expect(controller.Channel.Exposure).toBe('state');
        expect(controller.SupportPermissionLevel).toBe('ActWithApproval');

        // Raise to pixels / ActSupervised, clamp via empty-to-restrictive cycle, and clear with {}
        expect(controller.SetExposure('pixels')).toBe('pixels');
        expect(controller.SetSupportPermissionLevel('ActSupervised')).toBe('ActSupervised');
        controller.ApplyManagedPolicy({
            LockedExposureCeiling: 'state',
            LockedSupportPermissionCeiling: 'SeeOnly',
        });
        expect(controller.Channel.Exposure).toBe('state');
        expect(controller.SupportPermissionLevel).toBe('SeeOnly');

        const cleared = controller.ApplyManagedPolicy({});
        expect(cleared.EffectiveExposure).toBe('pixels');
        expect(cleared.EffectiveSupportPermission).toBe('ActSupervised');
        expect(controller.Channel.Exposure).toBe('pixels');
        expect(controller.SupportPermissionLevel).toBe('ActSupervised');
    });

    it('preserves the newest handoff across delayed daemon initialization', async () => {
        const sw = ExtensionServiceWorkerRuntime.Instance;
        sw.Initialize({ BrandSlug: 'demo', Version: '1.0.0' });
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const ensure = vi.spyOn(WebExtensionBrowserBridge, 'EnsureAudioDaemonHost').mockImplementationOnce(async () => {
            await gate;
            return WebExtensionBrowserBridge.EnsureAudioDaemonHost();
        });
        const handoff = (id: string) =>
            sw.HandleExternalMessage({
                Type: 'MJ_EXT_SESSION_HANDOFF',
                Payload: {
                    Topology: 'topology-a-shared-daemon',
                    SessionID: id,
                    ConversationID: id,
                    AgentID: 'agent',
                    HostOrigin: 'https://example.org',
                    RunPrivacyMode: id === 'old' ? 'Standard' : 'EphemeralPayload',
                },
            });
        try {
            const old = handoff('old');
            await handoff('new');
            release();
            const staleAck = await old;
            expect(ExtensionOffscreenAudioDaemon.Instance.RecordZeroBlipNavigation().ActiveSessionID).toBe('new');
            expect(staleAck).toMatchObject({ Accepted: false });
        } finally {
            release();
            ensure.mockRestore();
            ExtensionOffscreenAudioDaemon.Instance.StopSession();
        }
    });

    it('P0-1: ExtensionContentScriptRuntime blocks ClickElement, FillInput, Scroll, HighlightElement, and ExtractSecretValue on blocked domains', async () => {
        const blockedWin = {
            location: { href: 'https://my.1password.com/vaults' },
            innerWidth: 1280,
            innerHeight: 720,
            addEventListener: vi.fn(),
        } as unknown as Window;
        const runtime = new ExtensionContentScriptRuntime({
            Document: document,
            Window: blockedWin,
        });

        const clickRes = await runtime.HandleCommand({
            Type: 'MJ_CS_CLICK_ELEMENT',
            Payload: { Selector: '#unlock' },
        });
        expect((clickRes as { Success?: boolean; ErrorCode?: string }).Success).toBe(false);
        expect((clickRes as { ErrorCode?: string }).ErrorCode).toBe('domain_blocked');

        const fillRes = await runtime.HandleCommand({
            Type: 'MJ_CS_FILL_INPUT',
            Payload: { Selector: '#pwd', Value: 'secret' },
        });
        expect((fillRes as { ErrorCode?: string }).ErrorCode).toBe('domain_blocked');

        const scrollRes = await runtime.HandleCommand({
            Type: 'MJ_CS_SCROLL',
            Payload: { Direction: 'down' },
        });
        expect((scrollRes as { ErrorCode?: string }).ErrorCode).toBe('domain_blocked');

        const highlightRes = await runtime.HandleCommand({
            Type: 'MJ_CS_HIGHLIGHT_ELEMENT',
            Payload: { Selector: '#unlock', Label: 'hi' },
        });
        expect((highlightRes as { ErrorCode?: string }).ErrorCode).toBe('domain_blocked');

        const secretRes = await runtime.HandleCommand({
            Type: 'MJ_CS_EXTRACT_SECRET_VALUE',
            Payload: { Selector: '#pwd' },
        });
        expect((secretRes as { SecretValue: string | null }).SecretValue).toBeNull();
    });

    it('P0-3: ExtensionServiceWorkerRuntime stamps HostOrigin from verified sender.url over spoofed payload origin on external and runtime handoffs', async () => {
        const sw = ExtensionServiceWorkerRuntime.Instance;
        const runtimeId = 'test-ext-origin-stamp';
        vi.stubGlobal('chrome', {
            runtime: {
                id: runtimeId,
                getURL: (p: string) => `chrome-extension://${runtimeId}/${p}`,
            },
        });
        try {
            sw.Initialize({
                BrandSlug: 'demo',
                Version: '1.0.0',
                ExternallyConnectableMatches: ['https://portal.example.com/*', 'http://localhost:*/*'],
            });

            // 1. External sender on http://localhost:3000 spoofing HostOrigin: 'https://portal.example.com'
            const extAck = await sw.HandleExternalMessage(
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: {
                        Topology: 'topology-a-shared-daemon',
                        SessionID: 'sess-spoof-1',
                        ConversationID: 'conv-spoof-1',
                        AgentID: 'agent-1',
                        HostOrigin: 'https://portal.example.com',
                    },
                },
                { url: 'http://localhost:3000/evil-page' }
            );
            expect(extAck).toMatchObject({ Accepted: true });
            expect(ExtensionSessionHandoffCoordinator.Instance.CurrentState.AttachedHostOrigin).toBe(
                'http://localhost:3000'
            );

            // 2. Content script runtime sender on http://localhost:3000 omitting/spoofing HostOrigin
            const rtAck = await sw.HandleRuntimeMessage(
                {
                    Type: 'MJ_EXT_SESSION_HANDOFF',
                    Payload: {
                        Topology: 'topology-a-shared-daemon',
                        SessionID: 'sess-spoof-2',
                        ConversationID: 'conv-spoof-2',
                        AgentID: 'agent-1',
                        HostOrigin: 'https://portal.example.com',
                    },
                },
                {
                    id: runtimeId,
                    url: 'http://localhost:3000/tab-path',
                    tab: { id: 5, url: 'http://localhost:3000/tab-path' },
                }
            );
            expect(rtAck).toMatchObject({ Accepted: true });
            expect(ExtensionSessionHandoffCoordinator.Instance.CurrentState.AttachedHostOrigin).toBe(
                'http://localhost:3000'
            );
        } finally {
            ExtensionOffscreenAudioDaemon.Instance.StopSession();
            ExtensionSessionHandoffCoordinator.Instance.Reset();
            vi.unstubAllGlobals();
        }
    });
});
