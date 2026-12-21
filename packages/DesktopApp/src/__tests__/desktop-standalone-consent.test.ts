import { describe, expect, it, vi } from 'vitest';
import type { ControlLease } from '@memberjunction/ai-control-security-core';
import type {
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronBrowserWindowOptions,
    ElectronScreenHost,
} from '../contracts/electron-host.js';
import { DESKTOP_IPC_CHANNELS, DesktopSecurityError } from '../preload/desktop-preload-bridge.js';
import {
    CreateControlConsentLaunchBinding,
    DEFAULT_CONTROL_CONSENT_SHELL_URL,
    DesktopStandaloneConsentController,
} from '../main/desktop-standalone-consent.js';
import type { DesktopControlStateSnapshot } from '../control/desktop-control-contracts.js';

function pendingLease(overrides: Partial<ControlLease> = {}): ControlLease {
    return {
        LeaseId: 'lease-1',
        RequestId: 'req-1',
        SessionId: 'sess-1',
        RequesterName: 'Assistant',
        RequesterKind: 'agent',
        RequestedLevel: 'ActSupervised',
        EffectiveLevel: 'ActSupervised',
        ClampedByMdm: false,
        Status: 'pending',
        RequestedDurationMs: 300_000,
        ApprovedDurationMs: 0,
        RequestedAtEpochMs: 1_700_000_000_000,
        ...overrides,
    };
}

function createFakeScreenHost(): ElectronScreenHost {
    return {
        GetPrimaryDisplay: () => ({
            Id: 1,
            Bounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
            WorkArea: { X: 0, Y: 25, Width: 1440, Height: 875 },
            ScaleFactor: 2,
        }),
        GetAllDisplays: () => [],
        GetDisplayNearestPoint: () => ({
            Id: 1,
            Bounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
            WorkArea: { X: 0, Y: 25, Width: 1440, Height: 875 },
            ScaleFactor: 2,
        }),
    };
}

function createFakeWindow() {
    const handlers = new Map<string, Array<() => void>>();
    let destroyed = false;
    let visible = false;
    let loadedUrl = '';
    const sent: Array<{ Channel: string; Payload: unknown }> = [];
    const win: ElectronBrowserWindow = {
        Id: 99,
        LoadURL: vi.fn(async (url: string) => {
            loadedUrl = url;
        }),
        Show: vi.fn(() => {
            visible = true;
        }),
        Hide: vi.fn(() => {
            visible = false;
        }),
        Focus: vi.fn(),
        Minimize: vi.fn(),
        Maximize: vi.fn(),
        Unmaximize: vi.fn(),
        IsMaximized: () => false,
        IsMinimized: () => false,
        IsVisible: () => visible,
        IsFocused: () => visible,
        IsDestroyed: () => destroyed,
        Close: vi.fn(() => {
            destroyed = true;
            for (const fn of handlers.get('closed') ?? []) {
                fn();
            }
        }),
        Destroy: vi.fn(() => {
            destroyed = true;
        }),
        SetBounds: vi.fn(),
        GetBounds: () => ({ X: 0, Y: 0, Width: 560, Height: 640 }),
        SetAlwaysOnTop: vi.fn(),
        SetIgnoreMouseEvents: vi.fn(),
        SetContentProtection: vi.fn(),
        SetMenuBarVisibility: vi.fn(),
        Send: vi.fn((channel: string, payload: unknown) => {
            sent.push({ Channel: channel, Payload: payload });
        }),
        On: vi.fn((event: string, listener: () => void) => {
            const list = handlers.get(event) ?? [];
            list.push(listener);
            handlers.set(event, list);
        }),
        Once: vi.fn((event: string, listener: () => void) => {
            const list = handlers.get(event) ?? [];
            list.push(listener);
            handlers.set(event, list);
        }),
        OpenDevTools: vi.fn(),
    };
    return {
        Win: win,
        Sent: sent,
        GetLoadedUrl: () => loadedUrl,
        SimulateUserClose: () => {
            destroyed = true;
            for (const fn of handlers.get('closed') ?? []) {
                fn();
            }
        },
    };
}

function stateSnapshot(pending: ControlLease | null): DesktopControlStateSnapshot {
    return {
        Platform: 'darwin',
        OverlayState: 'off',
        AccessibilityGranted: true,
        KillSwitchAccelerator: 'CommandOrControl+Alt+Escape',
        ScreenShareActive: true,
        MdmDesktopControlPermitted: true,
        MdmPermissionCeiling: null,
        MdmMaxLeaseDurationMs: null,
        PendingLease: pending,
        ActiveLease: null,
        RemainingMs: 0,
        PendingAuditCount: 0,
    };
}

describe('DesktopStandaloneConsentController', () => {
    it('opens the bundled control-consent window with preload sandbox and sends the pending lease', async () => {
        let capturedOptions: ElectronBrowserWindowOptions | undefined;
        const fake = createFakeWindow();
        const factory: ElectronBrowserWindowFactory = {
            CreateWindow: (options) => {
                capturedOptions = options;
                return fake.Win;
            },
        };
        const denyPending = vi.fn();
        const controller = new DesktopStandaloneConsentController({
            WindowFactory: factory,
            ScreenHost: createFakeScreenHost(),
            PreloadScriptPath: '/app/dist/preload/electron-preload.cjs',
            DenyPending: denyPending,
        });

        await controller.Present(pendingLease());

        expect(fake.GetLoadedUrl()).toBe(DEFAULT_CONTROL_CONSENT_SHELL_URL);
        expect(capturedOptions?.WebPreferences.ContextIsolation).toBe(true);
        expect(capturedOptions?.WebPreferences.NodeIntegration).toBe(false);
        expect(capturedOptions?.WebPreferences.Sandbox).toBe(true);
        expect(fake.Sent).toHaveLength(1);
        expect(fake.Sent[0].Channel).toBe(DESKTOP_IPC_CHANNELS.ControlConsentRequested);
        expect(fake.Win.Show).toHaveBeenCalledTimes(1);
        expect(denyPending).not.toHaveBeenCalled();
    });

    it('denies the pending lease fail-closed when the user closes the dialog without approving', async () => {
        const fake = createFakeWindow();
        const denyPending = vi.fn();
        const controller = new DesktopStandaloneConsentController({
            WindowFactory: { CreateWindow: () => fake.Win },
            ScreenHost: createFakeScreenHost(),
            PreloadScriptPath: '/app/dist/preload/electron-preload.cjs',
            DenyPending: denyPending,
        });

        await controller.Present(pendingLease({ RequestId: 'req-42', LeaseId: 'lease-42' }));
        fake.SimulateUserClose();

        expect(denyPending).toHaveBeenCalledWith('req-42', 'lease-42');
        expect(controller.Window).toBeNull();
    });

    it('closes cleanly without calling DenyPending once SyncState clears PendingLease', async () => {
        const fake = createFakeWindow();
        const denyPending = vi.fn();
        const controller = new DesktopStandaloneConsentController({
            WindowFactory: { CreateWindow: () => fake.Win },
            ScreenHost: createFakeScreenHost(),
            PreloadScriptPath: '/app/dist/preload/electron-preload.cjs',
            DenyPending: denyPending,
        });

        await controller.Present(pendingLease());
        controller.SyncState(stateSnapshot(null));

        expect(fake.Win.Close).toHaveBeenCalledTimes(1);
        expect(denyPending).not.toHaveBeenCalled();
    });

    it('rejects non-bundled consent URLs', () => {
        expect(
            () =>
                new DesktopStandaloneConsentController({
                    WindowFactory: { CreateWindow: () => createFakeWindow().Win },
                    ScreenHost: createFakeScreenHost(),
                    PreloadScriptPath: '/app/dist/preload/electron-preload.cjs',
                    DenyPending: vi.fn(),
                    ConsentUrl: 'https://evil.example/control-consent.html',
                })
        ).toThrow(DesktopSecurityError);
    });
});

describe('CreateControlConsentLaunchBinding', () => {
    it('emits IPC only for bundled app://mj-shell targets', () => {
        const emitRequested = vi.fn();
        const binding = CreateControlConsentLaunchBinding({
            TargetUrl: 'app://mj-shell/index.html',
            EmitRequested: emitRequested,
        });
        const lease = pendingLease();
        binding.HandleRequested(lease);
        expect(emitRequested).toHaveBeenCalledWith(lease);
    });

    it('requires a standalone consent controller for external --url targets', () => {
        expect(() =>
            CreateControlConsentLaunchBinding({
                TargetUrl: 'http://localhost:4221/app/managed-it',
                EmitRequested: vi.fn(),
            })
        ).toThrow(DesktopSecurityError);
    });
});
