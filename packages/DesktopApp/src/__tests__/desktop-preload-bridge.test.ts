import { describe, expect, it } from 'vitest';
import {
    ALLOWED_SHELL_ORIGINS,
    AssertTrustedShellFrame,
    BuildDesktopComponentIframeConfig,
    BuildPreloadWebPreferences,
    COMPONENT_SANDBOX_ATTRIBUTE,
    DESKTOP_BRIDGE_GLOBAL_KEY,
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    FORBIDDEN_COMPONENT_SANDBOX_TOKENS,
    RegisterDesktopPreloadBridge,
    ValidateIpcChannel,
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

    it('permits all explicitly allowlisted app:// shell origins in ALLOWED_SHELL_ORIGINS', () => {
        expect([...ALLOWED_SHELL_ORIGINS].sort()).toEqual(['app://mj-libs', 'app://mj-shell']);
        for (const origin of ALLOWED_SHELL_ORIGINS) {
            expect(() =>
                AssertTrustedShellFrame({
                    Origin: origin,
                    IsTopFrame: true,
                    Href: `${origin}/index.html`,
                })
            ).not.toThrow();
        }
    });

    it('enforces #5257 opaque-origin iframe sandbox="allow-scripts" and hardened webPreferences', () => {
        const prefs = BuildPreloadWebPreferences('/app/preload.js');
        expect(prefs.ContextIsolation).toBe(true);
        expect(prefs.NodeIntegration).toBe(false);
        expect(prefs.Sandbox).toBe(true);
        expect(prefs.WebSecurity).toBe(true);
        expect(prefs.AllowRunningInsecureContent).toBe(false);
        expect(Object.isFrozen(prefs)).toBe(true);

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
});
