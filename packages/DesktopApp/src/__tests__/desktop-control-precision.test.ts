import { describe, expect, it, vi } from 'vitest';
import { REDACTED_SENTINEL } from '@memberjunction/ai-control-security-core';
import type { DisplayBounds, ElectronDisplay } from '../contracts/electron-host.js';
import type {
    DesktopActiveWindowInfo,
    DesktopCaptureDisplayTarget,
    DesktopControlCommandRunner,
    INativeDesktopInputBackend,
} from '../control/desktop-control-contracts.js';
import { DesktopControlHostManager } from '../control/desktop-control-host-manager.js';
import { ParseAccessibilityNodeJson } from '../control/command-runner.js';
import {
    SerializeDesktopControlActionResult,
    SerializeDesktopControlState,
} from '../control/desktop-control-serializers.js';
import {
    LinuxDesktopInputBackend,
    MacOSDesktopInputBackend,
    WindowsDesktopInputBackend,
} from '../control/native-input-backends.js';
import { CreateElectronScreenHost, type RawElectronDisplay, type RawElectronScreen } from '../main/electron-main.js';
import {
    FakeBrowserWindowFactory,
    FakeGlobalShortcutHost,
    FakeScreenHost,
    FakeSystemPreferencesHost,
} from './test-fakes.js';

function createActiveBackend(overrides: Partial<INativeDesktopInputBackend> = {}): {
    Backend: INativeDesktopInputBackend;
    Clicks: Array<{ X: number; Y: number }>;
    CaptureTargets: Array<DesktopCaptureDisplayTarget | undefined>;
} {
    const clicks: Array<{ X: number; Y: number }> = [];
    const captureTargets: Array<DesktopCaptureDisplayTarget | undefined> = [];
    let cursor = { X: 100, Y: 100 };
    const activeWindow: DesktopActiveWindowInfo = {
        AppName: 'System Settings',
        BundleId: 'com.apple.systempreferences',
        ProcessName: 'System Settings',
        WindowTitle: 'Displays',
        IsSecureDesktop: false,
    };

    const backend: INativeDesktopInputBackend = {
        Platform: 'darwin',
        CheckAccessibilityPermission: vi.fn(async () => true),
        RequestAccessibilityPermission: vi.fn(async () => true),
        GetActiveWindowInfo: vi.fn(async () => activeWindow),
        GetVisibleWindows: vi.fn(async () => []),
        GetTargetAtPoint: vi.fn(async () => activeWindow),
        GetAccessibilityTree: vi.fn(async () => null),
        CaptureScreenSnapshot: vi.fn(async (target?: DesktopCaptureDisplayTarget) => {
            captureTargets.push(target);
            return 'iVBORw0KGgo=';
        }),
        GetCursorPosition: vi.fn(async () => ({ ...cursor })),
        MoveMouse: vi.fn(async (x: number, y: number) => {
            cursor = { X: x, Y: y };
        }),
        Click: vi.fn(async (x: number, y: number) => {
            cursor = { X: x, Y: y };
            clicks.push({ X: x, Y: y });
        }),
        DoubleClick: vi.fn(async () => undefined),
        Drag: vi.fn(async () => undefined),
        Scroll: vi.fn(async () => undefined),
        TypeText: vi.fn(async () => undefined),
        KeyPress: vi.fn(async () => undefined),
        ...overrides,
    };

    return { Backend: backend, Clicks: clicks, CaptureTargets: captureTargets };
}

async function grantActiveSupervisedLease(manager: DesktopControlHostManager): Promise<void> {
    await manager.SetScreenShareActive(true);
    const req = await manager.RequestControlLease({
        RequestId: 'req-precision-1',
        SessionId: 'sess-precision-1',
        RequesterName: 'Desktop Assistant',
        RequesterKind: 'agent',
        RequestedLevel: 'ActSupervised',
        RequestedDurationMs: 5 * 60 * 1000,
    });
    await manager.RespondToConsentRequest('req-precision-1', true, {
        ExpectedLeaseId: req.LeaseId,
        ApprovedLevel: 'ActSupervised',
    });
}

describe('Part 1: Live SharedDisplayBounds refresh on OS resolution / scaling changes', () => {
    it('refreshes SharedDisplayBounds on snapshot, getActiveWindowInfo, getAccessibilityTree, and maps clicks against NEW bounds', async () => {
        const display5k: ElectronDisplay = {
            Id: 'display-studio',
            Bounds: { X: -2560, Y: 0, Width: 2560, Height: 1440, DisplayId: 'display-studio', ScaleFactor: 2 },
            WorkArea: { X: -2560, Y: 25, Width: 2560, Height: 1415, DisplayId: 'display-studio', ScaleFactor: 2 },
            ScaleFactor: 2,
        };
        const screenHost = new FakeScreenHost([display5k]);
        const winFactory = new FakeBrowserWindowFactory();
        const { Backend, Clicks, CaptureTargets } = createActiveBackend();

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: Backend,
            WindowFactory: winFactory,
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            manager.SetSharedDisplayBounds(display5k.Bounds);
            await grantActiveSupervisedLease(manager);

            // Initial snapshot uses 2560x1440
            const snapBefore = await manager.ExecuteAction({ Kind: 'snapshot' });
            expect(snapBefore.SharedDisplayBounds).toMatchObject({
                X: -2560,
                Y: 0,
                Width: 2560,
                Height: 1440,
                DisplayId: 'display-studio',
            });
            expect(CaptureTargets[0]?.Bounds).toMatchObject({ X: -2560, Y: 0, Width: 2560, Height: 1440 });

            // Simulate macOS System Settings > Displays changing logical scale from 2560x1440 -> 2048x1152
            screenHost.Displays = [
                {
                    Id: 'display-studio',
                    Bounds: { X: -2048, Y: 0, Width: 2048, Height: 1152, DisplayId: 'display-studio', ScaleFactor: 2 },
                    WorkArea: { X: -2048, Y: 25, Width: 2048, Height: 1127, DisplayId: 'display-studio', ScaleFactor: 2 },
                    ScaleFactor: 2,
                },
            ];

            // Snapshot automatically refreshes live display bounds + overlay geometry!
            const snapAfter = await manager.ExecuteAction({ Kind: 'snapshot' });
            expect(snapAfter.SharedDisplayBounds).toMatchObject({
                X: -2048,
                Y: 0,
                Width: 2048,
                Height: 1152,
                DisplayId: 'display-studio',
                ScaleFactor: 2,
            });
            expect(CaptureTargets[1]?.Bounds).toMatchObject({ X: -2048, Y: 0, Width: 2048, Height: 1152 });
            expect(manager.BorderWindow?.GetBounds()).toMatchObject({ X: -2048, Y: 0, Width: 2048, Height: 1152 });

            // Subsequent click in shared-display space maps against NEW origin (-2048, 0) & size (2048x1152)
            const centerClick = await manager.ExecuteAction({
                Kind: 'click',
                X: 1024,
                Y: 576,
                CoordinateSpace: 'shared-display',
            });
            expect(centerClick.Allowed).toBe(true);
            expect(centerClick.Executed).toBe(true);
            expect(Clicks[0]).toEqual({ X: -1024, Y: 576 });

            // A point valid only under stale 2560x1440 bounds is now rejected as out-of-bounds!
            const staleOutOfBounds = await manager.ExecuteAction({
                Kind: 'click',
                X: 2400,
                Y: 1300,
                CoordinateSpace: 'shared-display',
            });
            expect(staleOutOfBounds.Allowed).toBe(false);
            expect(staleOutOfBounds.ErrorCode).toBe('invalid_target_coordinates');

            // Change resolution again to 3008x1692 -> getActiveWindowInfo & getAccessibilityTree refresh too
            screenHost.Displays = [
                {
                    Id: 'display-studio',
                    Bounds: { X: 0, Y: 0, Width: 3008, Height: 1692, DisplayId: 'display-studio', ScaleFactor: 2 },
                    WorkArea: { X: 0, Y: 25, Width: 3008, Height: 1667, DisplayId: 'display-studio', ScaleFactor: 2 },
                    ScaleFactor: 2,
                },
            ];
            const activeWinRes = await manager.ExecuteAction({ Kind: 'getActiveWindowInfo' });
            expect(activeWinRes.SharedDisplayBounds).toMatchObject({ Width: 3008, Height: 1692 });

            const axRes = await manager.ExecuteAction({ Kind: 'getAccessibilityTree', MaxDepth: 8 });
            expect(axRes.SharedDisplayBounds).toMatchObject({ Width: 3008, Height: 1692 });
        } finally {
            manager.Dispose();
        }
    });

    it('wires Electron screen display-metrics-changed via CreateElectronScreenHost with clean unsubscribe', () => {
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const displayRaw: RawElectronDisplay = {
            id: 42,
            bounds: { x: 0, y: 0, width: 2048, height: 1152 },
            workArea: { x: 0, y: 25, width: 2048, height: 1127 },
            scaleFactor: 2,
        };
        const rawScreen: RawElectronScreen = {
            getAllDisplays: () => [displayRaw],
            getPrimaryDisplay: () => displayRaw,
            getDisplayMatching: () => displayRaw,
            on: (event, listener) => {
                const set = listeners.get(event) ?? new Set();
                set.add(listener as (...args: unknown[]) => void);
                listeners.set(event, set);
            },
            removeListener: (event, listener) => {
                listeners.get(event)?.delete(listener as (...args: unknown[]) => void);
            },
        };

        const screenHost = CreateElectronScreenHost(rawScreen);
        const received: Array<{ Display: ElectronDisplay; Metrics: readonly string[] }> = [];
        const unsubscribe = screenHost.OnDisplayMetricsChanged?.((display, metrics) => {
            received.push({ Display: display, Metrics: metrics });
        });
        expect(unsubscribe).toBeDefined();

        const updatedRaw: RawElectronDisplay = {
            id: 42,
            bounds: { x: 0, y: 0, width: 3008, height: 1692 },
            workArea: { x: 0, y: 25, width: 3008, height: 1667 },
            scaleFactor: 2,
        };
        for (const fn of listeners.get('display-metrics-changed') ?? []) {
            fn({}, updatedRaw, ['bounds', 'scaleFactor']);
        }

        expect(received).toHaveLength(1);
        expect(received[0].Display.Id).toBe('42');
        expect(received[0].Display.Bounds).toMatchObject({ Width: 3008, Height: 1692, DisplayId: '42', ScaleFactor: 2 });
        expect(received[0].Metrics).toEqual(['bounds', 'scaleFactor']);

        unsubscribe?.();
        expect(listeners.get('display-metrics-changed')?.size).toBe(0);
    });

    it('preserves DisplayId and ScaleFactor across state and action-result IPC serialization', async () => {
        const bounds: DisplayBounds = { X: 0, Y: 0, Width: 2048, Height: 1152, DisplayId: 'disp-7', ScaleFactor: 2 };
        const screenHost = new FakeScreenHost([
            { Id: 'disp-7', Bounds: bounds, WorkArea: bounds, ScaleFactor: 2 },
        ]);
        const { Backend } = createActiveBackend();
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            manager.SetSharedDisplayBounds(bounds);
            await grantActiveSupervisedLease(manager);
            const serializedState = SerializeDesktopControlState(manager.GetStateSnapshot());
            expect(serializedState['SharedDisplayBounds']).toEqual({
                X: 0,
                Y: 0,
                Width: 2048,
                Height: 1152,
                DisplayId: 'disp-7',
                ScaleFactor: 2,
            });

            const snap = await manager.ExecuteAction({ Kind: 'snapshot' });
            const serializedAction = SerializeDesktopControlActionResult(snap);
            expect(serializedAction['SharedDisplayBounds']).toEqual({
                X: 0,
                Y: 0,
                Width: 2048,
                Height: 1152,
                DisplayId: 'disp-7',
                ScaleFactor: 2,
            });
        } finally {
            manager.Dispose();
        }
    });
});

describe('Part 2A: Native OS Accessibility Tree bounds extraction & sanitization', () => {
    it('macOS backend emits fast bounded BFS JXA extracting Bounds, Enabled, Selected, and parses System Settings swatches', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        const seenScripts: Array<{ Script: string; DepthArg: string }> = [];
        const runner: DesktopControlCommandRunner = {
            Run: async (_cmd, args) => {
                seenScripts.push({ Script: args[3] ?? '', DepthArg: args[4] ?? '' });
                return {
                    ExitCode: 0,
                    Stdout: JSON.stringify({
                        Role: 'AXWindow',
                        Name: 'Appearance',
                        Bounds: { X: 100, Y: 100, Width: 715, Height: 620 },
                        Children: [
                            {
                                Role: 'AXRadioButton',
                                Name: 'Pink',
                                Description: 'Pink accent color',
                                Enabled: true,
                                Selected: false,
                                Bounds: { X: 410, Y: 440, Width: 16, Height: 16 },
                            },
                            {
                                Role: 'AXSlider',
                                Name: 'Sidebar icon size',
                                Value: 'Medium',
                                Enabled: true,
                                Bounds: { X: 400, Y: 500, Width: 180, Height: 20 },
                            },
                        ],
                    }),
                    Stderr: '',
                };
            },
        };

        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            CommandRunner: runner,
        });

        const tree = await mac.GetAccessibilityTree(10);
        expect(seenScripts[0]?.DepthArg).toBe('10');
        expect(seenScripts[0]?.Script).toContain('el.properties()');
        expect(seenScripts[0]?.Script).toContain('deadlineMs');
        expect(seenScripts[0]?.Script).toContain('node.Bounds');

        expect(tree?.Role).toBe('AXWindow');
        expect(tree?.Children?.[0]).toEqual({
            Role: 'AXRadioButton',
            Name: 'Pink',
            Description: 'Pink accent color',
            Enabled: true,
            Selected: false,
            Bounds: { X: 410, Y: 440, Width: 16, Height: 16 },
        });
        expect(tree?.Children?.[1]?.Value).toBe('Medium');

        // Depth clamp caps runaway values at 12
        await mac.GetAccessibilityTree(99);
        expect(seenScripts[1]?.DepthArg).toBe('12');
    });

    it('sanitizes password fields strictly (redacts Value, strips Description, preserves non-sensitive Bounds)', async () => {
        const { Backend } = createActiveBackend({
            GetAccessibilityTree: vi.fn(async () => ({
                Role: 'AXWindow',
                Name: 'Account Settings',
                Bounds: { X: 0, Y: 0, Width: 800, Height: 600 },
                Children: [
                    {
                        Role: 'AXRadioButton',
                        Name: 'Pink',
                        Description: 'Accent swatch',
                        Enabled: true,
                        Selected: true,
                        Bounds: { X: 320, Y: 410, Width: 18, Height: 18 },
                    },
                    {
                        Role: 'AXTextField',
                        Subrole: 'AXSecureTextField',
                        Name: 'Password',
                        Description: 'contains-secret-hint',
                        Value: 'SuperSecret123!',
                        IsPasswordField: true,
                        Bounds: { X: 320, Y: 460, Width: 200, Height: 24 },
                    },
                ],
            })),
        });
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await grantActiveSupervisedLease(manager);
            const res = await manager.ExecuteAction({ Kind: 'getAccessibilityTree', MaxDepth: 10 });
            expect(res.Allowed).toBe(true);
            expect(res.Executed).toBe(true);
            const json = JSON.stringify(res.AccessibilityTree);
            expect(json).not.toContain('SuperSecret123!');
            expect(json).not.toContain('contains-secret-hint');

            const pink = res.AccessibilityTree?.Children?.[0];
            expect(pink?.Bounds).toEqual({ X: 320, Y: 410, Width: 18, Height: 18 });
            expect(pink?.Selected).toBe(true);

            const pwd = res.AccessibilityTree?.Children?.[1];
            expect(pwd?.IsPasswordField).toBe(true);
            expect(pwd?.Value).toBe(REDACTED_SENTINEL);
            expect(pwd?.Description).toBeUndefined();

            // Serialized IPC output retains Bounds, Enabled, Selected without leaking secrets
            const serialized = SerializeDesktopControlActionResult(res);
            expect(JSON.stringify(serialized)).not.toContain('SuperSecret123!');
            expect(JSON.stringify(serialized)).toContain('"Selected":true');
        } finally {
            manager.Dispose();
        }
    });

    it('Windows and Linux AX scripts extract bounding rects and ParseAccessibilityNodeJson filters invalid zero-area bounds', async () => {
        let winScript = '';
        const winBackend = new WindowsDesktopInputBackend({
            CommandRunner: {
                Run: async (_cmd, args) => {
                    const script = args[args.length - 1] ?? '';
                    if (script.includes('MjDesktopCheck')) {
                        return { ExitCode: 0, Stdout: 'interactive', Stderr: '' };
                    }
                    winScript = script;
                    return { ExitCode: 0, Stdout: 'null', Stderr: '' };
                },
            },
        });
        await winBackend.GetAccessibilityTree(6);
        expect(winScript).toContain('BoundingRectangle');
        expect(winScript).toContain('IsEnabled');

        let linuxScript = '';
        const linuxBackend = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' },
            CommandRunner: {
                Run: async (_cmd, args) => {
                    linuxScript = args[1] ?? '';
                    return { ExitCode: 0, Stdout: 'null', Stderr: '' };
                },
            },
        });
        await linuxBackend.GetAccessibilityTree(6);
        expect(linuxScript).toContain('getExtents');
        expect(linuxScript).toContain('STATE_ENABLED');

        // Zero-area Bounds are stripped cleanly while valid Bounds are retained
        const parsed = ParseAccessibilityNodeJson(
            JSON.stringify({
                Role: 'AXGroup',
                Bounds: { X: 10, Y: 20, Width: 0, Height: 10 },
                Children: [
                    { Role: 'AXButton', Name: 'OK', Bounds: { X: 50, Y: 60, Width: 80, Height: 24 }, Enabled: true },
                ],
            })
        );
        expect(parsed?.Bounds).toBeUndefined();
        expect(parsed?.Children?.[0]?.Bounds).toEqual({ X: 50, Y: 60, Width: 80, Height: 24 });
    });
});
