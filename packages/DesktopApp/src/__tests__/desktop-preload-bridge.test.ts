import { describe, expect, it } from 'vitest';
import {
    ALLOWED_SHELL_ORIGINS,
    AssertTrustedShellFrame,
    BuildAllowedShellOrigins,
    BuildDesktopComponentIframeConfig,
    BuildPreloadAdditionalArguments,
    BuildPreloadWebPreferences,
    COMPONENT_SANDBOX_ATTRIBUTE,
    DESKTOP_BRIDGE_GLOBAL_KEY,
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    FORBIDDEN_COMPONENT_SANDBOX_TOKENS,
    NormalizeShellOrigin,
    PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX,
    ParsePreloadAllowedOrigins,
    RegisterDesktopPreloadBridge,
    ValidateIpcChannel,
    ValidateTearOffRelativePath,
    type DesktopShellMenuAction,
} from '../preload/desktop-preload-bridge.js';
import { FakeContextBridgeHost, FakeIpcRendererHost } from './test-fakes.js';

describe('DesktopPreloadBridge & #5257 Opaque-Origin Sandbox Isolation (Security)', () => {
    it('exposes a deeply frozen typed bridge with zero raw ipcRenderer or Node globals', async () => {
        const contextBridge = new FakeContextBridgeHost();
        const ipcRenderer = new FakeIpcRendererHost();
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.AuthHasSession, () => true);

        const api = RegisterDesktopPreloadBridge({
            ContextBridge: contextBridge,
            IpcRenderer: ipcRenderer,
            Platform: 'darwin',
            FrameContext: {
                Origin: 'app://mj-shell',
                IsTopFrame: true,
                Href: 'app://mj-shell/index.html',
            },
        });

        expect(contextBridge.Exposed.get(DESKTOP_BRIDGE_GLOBAL_KEY)).toBe(api);
        expect(Object.isFrozen(api)).toBe(true);
        expect(Object.isFrozen(api.Auth)).toBe(true);
        expect(Object.isFrozen(api.Updates)).toBe(true);
        expect(Object.isFrozen(api.Notifications)).toBe(true);
        expect(Object.isFrozen(api.DeepLinks)).toBe(true);
        expect(Object.isFrozen(api.Shell)).toBe(true);
        expect(Object.isFrozen(api.AllowedChannels)).toBe(true);

        // No Node or raw Electron internals leaked on the exposed surface
        expect('ipcRenderer' in api).toBe(false);
        expect('require' in api).toBe(false);
        expect('process' in api).toBe(false);
        expect('fs' in api).toBe(false);

        // Mutations are rejected on the frozen bridge surface
        expect(Reflect.set(api, 'Platform', 'win32')).toBe(false);
        expect(api.Platform).toBe('darwin');

        const hasSession = await api.Auth.HasSession();
        expect(hasSession).toBe(true);
        expect(ipcRenderer.Invocations[0]?.Channel).toBe(DESKTOP_IPC_CHANNELS.AuthHasSession);
    });

    it('rejects undeclared or arbitrary IPC channels', () => {
        expect(() => ValidateIpcChannel('electron:eval')).toThrow(DesktopSecurityError);
        expect(() => ValidateIpcChannel('mj:admin:exec')).toThrow(DesktopSecurityError);
        expect(ValidateIpcChannel(DESKTOP_IPC_CHANNELS.UpdateApply)).toBe(DESKTOP_IPC_CHANNELS.UpdateApply);
    });

    it('denies preload bridge exposure inside opaque-origin ("null") or nested ComponentSpec iframes', () => {
        const contextBridge = new FakeContextBridgeHost();
        const ipcRenderer = new FakeIpcRendererHost();

        expect(() =>
            RegisterDesktopPreloadBridge({
                ContextBridge: contextBridge,
                IpcRenderer: ipcRenderer,
                Platform: 'win32',
                FrameContext: {
                    Origin: 'null',
                    IsTopFrame: false,
                    Href: 'about:srcdoc',
                },
            })
        ).toThrow(DesktopSecurityError);

        expect(() =>
            AssertTrustedShellFrame({
                Origin: 'null',
                IsTopFrame: true,
                Href: 'about:srcdoc',
            })
        ).toThrow(DesktopSecurityError);

        expect(() =>
            AssertTrustedShellFrame({
                Origin: 'http://insecure.example.com',
                IsTopFrame: true,
                Href: 'http://insecure.example.com',
            })
        ).toThrow(DesktopSecurityError);

        // CR-2: Reject arbitrary https:// origins not in ALLOWED_SHELL_ORIGINS
        expect(() =>
            AssertTrustedShellFrame({
                Origin: 'https://untrusted.example.com',
                IsTopFrame: true,
                Href: 'https://untrusted.example.com/app',
            })
        ).toThrow(DesktopSecurityError);

        expect(() =>
            RegisterDesktopPreloadBridge({
                ContextBridge: contextBridge,
                IpcRenderer: ipcRenderer,
                Platform: 'linux',
                FrameContext: {
                    Origin: 'https://app.example.com',
                    IsTopFrame: true,
                    Href: 'https://app.example.com',
                },
            })
        ).toThrow(DesktopSecurityError);

        // CR-1: Missing FrameContext fails closed at runtime even if invoked from untyped JS
        expect(() => AssertTrustedShellFrame(undefined)).toThrow(DesktopSecurityError);
        expect(() => AssertTrustedShellFrame(null)).toThrow(DesktopSecurityError);
        const partialParams: Record<string, object | string> = {
            ContextBridge: contextBridge,
            IpcRenderer: ipcRenderer,
            Platform: 'win32',
        };
        expect(() => Reflect.apply(RegisterDesktopPreloadBridge, undefined, [partialParams])).toThrow(
            DesktopSecurityError
        );

        expect(contextBridge.Exposed.size).toBe(0);
    });

    it('permits only app://mj-shell in ALLOWED_SHELL_ORIGINS and denies app://mj-libs (P1-3)', () => {
        expect([...ALLOWED_SHELL_ORIGINS].sort()).toEqual(['app://mj-shell']);
        expect(ALLOWED_SHELL_ORIGINS.has('app://mj-libs')).toBe(false);
        for (const origin of ALLOWED_SHELL_ORIGINS) {
            expect(() =>
                AssertTrustedShellFrame({
                    Origin: origin,
                    IsTopFrame: true,
                    Href: `${origin}/index.html`,
                })
            ).not.toThrow();
        }
        expect(() =>
            AssertTrustedShellFrame({
                Origin: 'app://mj-libs',
                IsTopFrame: true,
                Href: 'app://mj-libs/index.html',
            })
        ).toThrow(DesktopSecurityError);
    });

    it('enforces #5257 opaque-origin iframe sandbox="allow-scripts" and hardened webPreferences', () => {
        const prefs = BuildPreloadWebPreferences('/app/preload.js');
        expect(prefs.ContextIsolation).toBe(true);
        expect(prefs.NodeIntegration).toBe(false);
        expect(prefs.Sandbox).toBe(true);
        expect(prefs.WebSecurity).toBe(true);
        expect(prefs.AllowRunningInsecureContent).toBe(false);
        expect(Object.isFrozen(prefs)).toBe(true);

        const prefsWithArgs = BuildPreloadWebPreferences('/app/preload.cjs', [
            `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4201`,
        ]);
        expect(prefsWithArgs.Preload).toBe('/app/preload.cjs');
        expect(prefsWithArgs.AdditionalArguments).toEqual([
            `${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4201`,
        ]);
        expect(Object.isFrozen(prefsWithArgs.AdditionalArguments)).toBe(true);

        const iframeCfg = BuildDesktopComponentIframeConfig({
            AssetBaseUrl: 'app://mj-libs',
            ScriptNonce: 'abc123XYZ',
        });
        expect(iframeCfg.SandboxAttribute).toBe(COMPONENT_SANDBOX_ATTRIBUTE);
        expect(iframeCfg.BridgeExposed).toBe(false);
        expect(iframeCfg.NodeIntegration).toBe(false);
        expect(iframeCfg.AllowSameOrigin).toBe(false);
        expect(iframeCfg.AllowNetworkEgress).toBe(false);
        expect(iframeCfg.ContentSecurityPolicy).toContain("connect-src 'none'");
        expect(iframeCfg.ContentSecurityPolicy).toContain("frame-src 'none'");
        expect(iframeCfg.ContentSecurityPolicy).toContain('app://mj-libs');

        for (const forbidden of FORBIDDEN_COMPONENT_SANDBOX_TOKENS) {
            expect(() =>
                BuildDesktopComponentIframeConfig({
                    RequestedSandboxTokens: [COMPONENT_SANDBOX_ATTRIBUTE, forbidden],
                })
            ).toThrow(DesktopSecurityError);
        }
    });

    it('unifies main and preload origin allowlist serialization and re-validation for dev --url origins', () => {
        expect(NormalizeShellOrigin('app://MJ-SHELL/desktop-preview.html')).toBe('app://mj-shell');
        expect(NormalizeShellOrigin('http://127.0.0.1:4201/workspace')).toBe('http://127.0.0.1:4201');
        expect(NormalizeShellOrigin('http://localhost:4201')).toBe('http://localhost:4201');
        expect(NormalizeShellOrigin('https://Explorer.Example.com/app')).toBe('https://explorer.example.com');

        expect(() => NormalizeShellOrigin('http://insecure.example.com')).toThrow(DesktopSecurityError);
        expect(() => NormalizeShellOrigin('file:///etc/passwd')).toThrow(DesktopSecurityError);
        expect(() => NormalizeShellOrigin('javascript:alert(1)')).toThrow(DesktopSecurityError);
        expect(() => NormalizeShellOrigin('')).toThrow(DesktopSecurityError);

        // Default app:// origin requires no additional preload arguments
        const defaultOrigins = BuildAllowedShellOrigins('app://mj-shell/desktop-preview.html');
        expect(BuildPreloadAdditionalArguments(defaultOrigins)).toEqual([]);

        // Loopback dev origin round-trips from main additionalArguments -> preload ParsePreloadAllowedOrigins
        const devOrigins = BuildAllowedShellOrigins('http://127.0.0.1:4201/index.html');
        const additionalArgs = BuildPreloadAdditionalArguments(devOrigins);
        expect(additionalArgs).toEqual([`${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://127.0.0.1:4201`]);

        const parsedOrigins = ParsePreloadAllowedOrigins(['electron', '--type=renderer', ...additionalArgs]);
        expect(parsedOrigins.has('app://mj-shell')).toBe(true);
        expect(parsedOrigins.has('app://mj-libs')).toBe(false);
        expect(parsedOrigins.has('http://127.0.0.1:4201')).toBe(true);

        // Top-level allowlisted dev frame succeeds, while nested/opaque/other origins still fail closed
        const contextBridge = new FakeContextBridgeHost();
        const ipcRenderer = new FakeIpcRendererHost();
        const api = RegisterDesktopPreloadBridge({
            ContextBridge: contextBridge,
            IpcRenderer: ipcRenderer,
            Platform: 'darwin',
            FrameContext: {
                Origin: 'http://127.0.0.1:4201',
                IsTopFrame: true,
                Href: 'http://127.0.0.1:4201/',
            },
            AllowedOrigins: parsedOrigins,
        });
        expect(Object.isFrozen(api)).toBe(true);

        expect(() =>
            AssertTrustedShellFrame(
                { Origin: 'http://127.0.0.1:4201', IsTopFrame: false, Href: 'http://127.0.0.1:4201/frame' },
                parsedOrigins
            )
        ).toThrow(DesktopSecurityError);
        expect(() =>
            AssertTrustedShellFrame(
                { Origin: 'null', IsTopFrame: true, Href: 'about:srcdoc' },
                parsedOrigins
            )
        ).toThrow(DesktopSecurityError);
        expect(() =>
            AssertTrustedShellFrame(
                { Origin: 'https://untrusted.example.com', IsTopFrame: true, Href: 'https://untrusted.example.com' },
                parsedOrigins
            )
        ).toThrow(DesktopSecurityError);

        // Tampered insecure http:// in preload argv fails closed
        expect(() =>
            ParsePreloadAllowedOrigins([`${PRELOAD_ALLOWED_ORIGINS_ARG_PREFIX}http://evil.example.com`])
        ).toThrow(DesktopSecurityError);
    });

    it('validates UpdateStateSnapshot payloads strictly inside the sandbox-safe preload bridge', async () => {
        const contextBridge = new FakeContextBridgeHost();
        const ipcRenderer = new FakeIpcRendererHost();
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.UpdateGetSnapshot, () => ({
            status: 'downloading',
            currentVersion: '6.3.0-edge.5',
            targetVersion: '6.4.0',
            downloadProgress: 50,
            platform: 'desktop',
        }));

        const api = RegisterDesktopPreloadBridge({
            ContextBridge: contextBridge,
            IpcRenderer: ipcRenderer,
            Platform: 'darwin',
            FrameContext: { Origin: 'app://mj-shell', IsTopFrame: true, Href: 'app://mj-shell/index.html' },
        });
        const snap = await api.Updates.GetSnapshot();
        expect(snap.status).toBe('downloading');
        expect(snap.downloadProgress).toBe(50);

        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.UpdateGetSnapshot, () => ({
            status: 'not-a-valid-status',
            currentVersion: '6.3.0-edge.5',
        }));
        await expect(api.Updates.GetSnapshot()).rejects.toThrow(DesktopSecurityError);
    });

    it('validates tear-off relative paths fail-closed against traversal, schemes, backslashes, and control chars', () => {
        expect(ValidateTearOffRelativePath('/app/home')).toBe('/app/home');
        expect(ValidateTearOffRelativePath('  /resource/record/Users/123?mode=edit#details  ')).toBe(
            '/resource/record/Users/123?mode=edit#details'
        );
        expect(ValidateTearOffRelativePath('/')).toBe('/');

        const rejectedPaths = [
            '',
            '   ',
            'app/home',
            '//evil.example.com/app',
            '/\\evil.example.com/app',
            '/app\\sub',
            '/app/../admin',
            '/..',
            '/app/%2e%2e/admin',
            '/app/%2E/admin',
            'javascript:alert(1)',
            '/app?next=javascript:alert(1)',
            'http://localhost:4201/app',
            'https://evil.example.com/app',
            '/app?redirect=https://evil.example.com',
            '/app?redirect=http://127.0.0.1:4201',
            'mj://record/Users/1',
            '/app?url=mj://record/Users/1',
            'data:text/html,<h1>x</h1>',
            'ftp://example.com/file',
            'custom+scheme:foo/bar',
            '/app/foo\nbar',
            '/app/foo\rbar',
            '/app/foo\tbar',
            '/app/foo\u0000bar',
            '/app/foo\u007fbar',
        ];
        for (const badPath of rejectedPaths) {
            expect(() => ValidateTearOffRelativePath(badPath), `Expected "${badPath}" to be rejected`).toThrow(
                DesktopSecurityError
            );
        }
    });

    it('exposes unified Phase 1-4 Shell IPC channels and frozen methods with strict validation', async () => {
        const contextBridge = new FakeContextBridgeHost();
        const ipcRenderer = new FakeIpcRendererHost();

        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellHandshake, () => ({
            Accepted: true,
            DesktopVersion: '6.3.0-edge.6',
            Platform: 'darwin',
            SupportsTearOffUrl: true,
        }));
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellTearOffUrl, () => true);
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme, () => true);
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace, () => true);
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellConnectWorkspace, () => ({
            Success: true,
            Workspace: { Id: 'ws-1', Name: 'Production', ExplorerUrl: 'https://app.northstar.example' },
        }));
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellManageWorkspaces, () => true);
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellListWorkspaces, () => [
            { Id: 'ws-1', Name: 'Production', ExplorerUrl: 'https://app.northstar.example' },
            'not-an-object',
        ]);
        ipcRenderer.SetHandler(DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace, () => true);

        const api = RegisterDesktopPreloadBridge({
            ContextBridge: contextBridge,
            IpcRenderer: ipcRenderer,
            Platform: 'darwin',
            FrameContext: { Origin: 'app://mj-shell', IsTopFrame: true, Href: 'app://mj-shell/index.html' },
        });

        expect(Object.isFrozen(api.Shell)).toBe(true);
        const expectedChannels = [
            DESKTOP_IPC_CHANNELS.ShellHandshake,
            DESKTOP_IPC_CHANNELS.ShellTearOffUrl,
            DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme,
            DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace,
            DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
            DESKTOP_IPC_CHANNELS.ShellManageWorkspaces,
            DESKTOP_IPC_CHANNELS.ShellListWorkspaces,
            DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace,
            DESKTOP_IPC_CHANNELS.ShellMenuAction,
        ];
        for (const ch of expectedChannels) {
            expect(api.AllowedChannels).toContain(ch);
            expect(ValidateIpcChannel(ch)).toBe(ch);
        }

        const handshake = await api.Shell.Handshake({ ExplorerVersion: '6.3.0' });
        expect(handshake).toMatchObject({ Accepted: true, DesktopVersion: '6.3.0-edge.6' });

        // TearOffUrl rejects unsafe paths before touching IPC
        const invocationsBefore = ipcRenderer.Invocations.length;
        await expect(api.Shell.TearOffUrl('//evil.example.com/steal')).rejects.toThrow(DesktopSecurityError);
        expect(ipcRenderer.Invocations.length).toBe(invocationsBefore);

        expect(await api.Shell.TearOffUrl(' /resource/dashboard/dash-42 ', 'Pipeline')).toBe(true);
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellTearOffUrl,
            Payload: { RelativePath: '/resource/dashboard/dash-42', Title: 'Pipeline' },
        });

        expect(
            await api.Shell.SetTitleBarOverlayTheme({ Color: '#10141c', SymbolColor: '#ffffff', Height: 60 })
        ).toBe(true);
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellSetTitleBarOverlayTheme,
            Payload: { Color: '#10141c', SymbolColor: '#ffffff', Height: 60 },
        });

        expect(await api.Shell.SwitchWorkspace(' ws-1 ')).toBe(true);
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace,
            Payload: { WorkspaceId: 'ws-1' },
        });

        expect(await api.Shell.SwitchWorkspace()).toBe(true);
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellSwitchWorkspace,
            Payload: {},
        });

        const connectInvocationsBefore = ipcRenderer.Invocations.length;
        expect(await api.Shell.ConnectWorkspace('   ')).toMatchObject({ Success: false });
        expect(ipcRenderer.Invocations.length).toBe(connectInvocationsBefore);

        expect(await api.Shell.ConnectWorkspace(' https://app.northstar.example ')).toMatchObject({
            Success: true,
            Workspace: { Id: 'ws-1', Name: 'Production', ExplorerUrl: 'https://app.northstar.example' },
        });
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellConnectWorkspace,
            Payload: { Url: 'https://app.northstar.example' },
        });

        expect(await api.Shell.ManageWorkspaces()).toBe(true);
        expect(await api.Shell.ListWorkspaces()).toEqual([
            { Id: 'ws-1', Name: 'Production', ExplorerUrl: 'https://app.northstar.example' },
        ]);

        expect(await api.Shell.RemoveWorkspace('   ')).toBe(false);
        expect(await api.Shell.RemoveWorkspace(' ws-1 ')).toBe(true);
        expect(ipcRenderer.Invocations.at(-1)).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.ShellRemoveWorkspace,
            Payload: { WorkspaceId: 'ws-1' },
        });

        const receivedActions: DesktopShellMenuAction[] = [];
        const unsub = api.Shell.OnMenuAction((action) => receivedActions.push(action));
        ipcRenderer.Emit(DESKTOP_IPC_CHANNELS.ShellMenuAction, 'close-tab');
        ipcRenderer.Emit(DESKTOP_IPC_CHANNELS.ShellMenuAction, { Action: 'tear-off-active-tab' });
        ipcRenderer.Emit(DESKTOP_IPC_CHANNELS.ShellMenuAction, 'not-a-real-action');
        ipcRenderer.Emit(DESKTOP_IPC_CHANNELS.ShellMenuAction, 123);
        expect(receivedActions).toEqual(['close-tab', 'tear-off-active-tab']);

        unsub();
        ipcRenderer.Emit(DESKTOP_IPC_CHANNELS.ShellMenuAction, 'omnibar');
        expect(receivedActions).toEqual(['close-tab', 'tear-off-active-tab']);
    });
});
