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
import {
    ComputeWindowRelocationPoint,
    ParseAccessibilityNodeJson,
    ShouldRelocateWindowToDisplay,
} from '../control/command-runner.js';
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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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
    it('macOS backend compiles native Swift AXUIElement helper once, caches binary, and parses deep controls', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        const commands: Array<{ Cmd: string; Args: readonly string[] }> = [];
        let compiled = false;
        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            AxHelperCacheDir: '/tmp/mj-test-ax-cache',
            FileExists: async () => compiled,
            EnsureDir: async () => undefined,
            WriteTextFile: async () => undefined,
            CommandRunner: {
                Run: async (cmd, args) => {
                    commands.push({ Cmd: cmd, Args: args });
                    if (cmd === 'swiftc') {
                        compiled = true;
                        return { ExitCode: 0, Stdout: '', Stderr: '' };
                    }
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
            },
        });

        const tree = await mac.GetAccessibilityTree(10);
        expect(commands[0]?.Cmd).toBe('swiftc');
        expect(commands[0]?.Args).toContain('-O');
        expect(commands[1]?.Cmd).toContain('ax-tree-');
        expect(commands[1]?.Args).toEqual(['10', '300', '250']);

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

        // Second call reuses cached binary without re-running swiftc, and clamps depth to 12
        await mac.GetAccessibilityTree(99);
        expect(commands.filter((c) => c.Cmd === 'swiftc')).toHaveLength(1);
        expect(commands[2]?.Args).toEqual(['12', '300', '250']);
    });

    it('macOS backend falls back cleanly to bounded BFS JXA when swiftc is unavailable', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        const seenScripts: Array<{ Script: string; DepthArg: string }> = [];
        const runner: DesktopControlCommandRunner = {
            Run: async (cmd, args) => {
                if (cmd === 'swiftc') {
                    return { ExitCode: 1, Stdout: '', Stderr: 'swiftc not found' };
                }
                seenScripts.push({ Script: args[3] ?? '', DepthArg: args[4] ?? '' });
                return {
                    ExitCode: 0,
                    Stdout: JSON.stringify({
                        Role: 'AXWindow',
                        Name: 'Appearance',
                        Bounds: { X: 100, Y: 100, Width: 715, Height: 620 },
                    }),
                    Stderr: '',
                };
            },
        };

        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            AxHelperCacheDir: '/tmp/mj-test-ax-cache-missing',
            FileExists: async () => false,
            EnsureDir: async () => undefined,
            WriteTextFile: async () => undefined,
            CommandRunner: runner,
        });

        const tree = await mac.GetAccessibilityTree(10);
        expect(seenScripts[0]?.DepthArg).toBe('10');
        expect(seenScripts[0]?.Script).toContain('el.properties()');
        expect(seenScripts[0]?.Script).toContain('deadlineMs');
        expect(seenScripts[0]?.Script).toContain('node.Bounds');
        expect(tree?.Role).toBe('AXWindow');

        // Depth clamp caps runaway values at 12 and skips retrying swiftc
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
            DesktopControlEnabled: true,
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

describe('Part 1: Cross-platform scroll sign parity (negative deltaY scrolls DOWN) & smooth macOS ticks', () => {
    it('macOS scroll preserves negative-down sign without negation and emits smooth multi-tick pixel events after hover settle', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        let capturedScript = '';
        let capturedArgs: readonly string[] = [];
        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            CommandRunner: {
                Run: async (_cmd, args) => {
                    capturedScript = args[3] ?? '';
                    capturedArgs = args.slice(4);
                    return { ExitCode: 0, Stdout: '', Stderr: '' };
                },
            },
        });

        await mac.Scroll(0, -400, 650, 420);
        expect(capturedArgs).toEqual(['0', '-400', '650', '420']);
        expect(capturedScript).toContain('CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 2, stepY, stepX)');
        expect(capturedScript).not.toContain('-dy, -dx');
        expect(capturedScript).toContain('CGWarpMouseCursorPosition(pt)');
        expect(capturedScript).toContain('delay(0.03)');
        expect(capturedScript).toContain('delay(0.015)');
        expect(capturedScript).toContain('Math.min(8, Math.max(6');
    });

    it('macOS mouse helper warps and moves OS cursor before click, doubleClick, and drag so screen.getCursorScreenPoint() stays aligned', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        const scripts: Array<{ Action: string; Script: string }> = [];
        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            CommandRunner: {
                Run: async (_cmd, args) => {
                    scripts.push({ Action: args[4] ?? '', Script: args[3] ?? '' });
                    return { ExitCode: 0, Stdout: '', Stderr: '' };
                },
            },
        });

        await mac.Click(420, 310);
        await mac.DoubleClick(420, 310);
        await mac.Drag(100, 120, 300, 320);

        expect(scripts.map((s) => s.Action)).toEqual(['click', 'doubleClick', 'drag']);
        for (const entry of scripts) {
            expect(entry.Script).toContain('$.CGWarpMouseCursorPosition(targetPt)');
            expect(entry.Script).toContain('$.kCGEventMouseMoved');
        }
        expect(scripts[0]?.Script).toMatch(/else if \(action === 'click' \|\| action === 'doubleClick'\) \{\s*warpAndMove\(pt\);/);
        expect(scripts[2]?.Script).toContain('$.CGWarpMouseCursorPosition(toPt);');
    });

    it('Windows scroll passes positive-up / negative-down wheel delta directly without negation', async () => {
        let scrollScript = '';
        let scrollPayload = '';
        const win = new WindowsDesktopInputBackend({
            CommandRunner: {
                Run: async (_cmd, args, options) => {
                    const script = args[args.length - 1] ?? '';
                    if (script.includes('MjDesktopCheck')) {
                        return { ExitCode: 0, Stdout: 'interactive', Stderr: '' };
                    }
                    scrollScript = script;
                    scrollPayload = options?.Input ?? '';
                    return { ExitCode: 0, Stdout: '', Stderr: '' };
                },
            },
        });

        await win.Scroll(0, -240, 500, 400);
        expect(JSON.parse(scrollPayload)).toEqual({ Action: 'scroll', Coords: [0, -240, 500, 400] });
        expect(scrollScript).toContain('SendMouseEvent(0x0800, [int]$c[1])');
        expect(scrollScript).not.toContain('-[int]$c[1]');
    });

    it('Linux X11 (xdotool) and Wayland (ydotool) map negative deltaY to scroll DOWN and positive to scroll UP', async () => {
        const x11Calls: Array<{ Cmd: string; Args: readonly string[] }> = [];
        const x11 = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' },
            CommandRunner: {
                Run: async (cmd, args) => {
                    if (cmd === 'which') return { ExitCode: 0, Stdout: '/usr/bin/xdotool', Stderr: '' };
                    x11Calls.push({ Cmd: cmd, Args: args });
                    return { ExitCode: 0, Stdout: '', Stderr: '' };
                },
            },
        });
        await x11.Scroll(0, -300, 400, 300);
        await x11.Scroll(0, 300);
        expect(x11Calls.find((c) => c.Args[0] === 'click')?.Args).toEqual(['click', '--repeat', '3', '5']);
        expect(x11Calls.filter((c) => c.Args[0] === 'click')[1]?.Args).toEqual(['click', '--repeat', '3', '4']);

        const waylandCalls: Array<{ Cmd: string; Args: readonly string[] }> = [];
        const wayland = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
            CommandRunner: {
                Run: async (cmd, args) => {
                    if (cmd === 'which') return { ExitCode: 0, Stdout: '/usr/bin/ydotool', Stderr: '' };
                    waylandCalls.push({ Cmd: cmd, Args: args });
                    return { ExitCode: 0, Stdout: '', Stderr: '' };
                },
            },
        });
        await wayland.Scroll(0, -200);
        await wayland.Scroll(0, 200);
        expect(waylandCalls[0]?.Args).toEqual(['mousemove', '--wheel', '-y', '-2']);
        expect(waylandCalls[1]?.Args).toEqual(['mousemove', '--wheel', '-y', '2']);
    });
});

describe('Round 2: Multi-monitor window relocation & native AX slider value setting', () => {
    it('ShouldRelocateWindowToDisplay and ComputeWindowRelocationPoint honor center, 50% overlap, and menu-bar/side insets', () => {
        const shared: DisplayBounds = { X: 1440, Y: 0, Width: 1920, Height: 1080 };
        // Window completely on laptop display (X=0..900) -> relocate
        expect(ShouldRelocateWindowToDisplay({ X: 100, Y: 100, Width: 800, Height: 600 }, shared)).toBe(true);
        // Window straddling boundary with center still inside laptop display -> relocate
        expect(ShouldRelocateWindowToDisplay({ X: 900, Y: 100, Width: 800, Height: 600 }, shared)).toBe(true);
        // Window cleanly inside shared display -> stay put
        expect(ShouldRelocateWindowToDisplay({ X: 1600, Y: 120, Width: 800, Height: 600 }, shared)).toBe(false);
        // Window centered at (1440 + 560, 0 + 240) with >=40px side / >=48px top inset
        expect(ComputeWindowRelocationPoint({ X: 0, Y: 0, Width: 800, Height: 600 }, shared)).toEqual({
            X: 1440 + 560,
            Y: 240,
        });
        // Tall/wide window clamped cleanly inside shared display
        expect(ComputeWindowRelocationPoint({ X: -500, Y: -200, Width: 2200, Height: 1200 }, shared)).toEqual({
            X: 1440,
            Y: 0,
        });
    });

    it('DesktopControlHostManager relocates off-display windows, skips on-display/own HUD windows, and blocks sensitive apps', async () => {
        const sharedDisplay: ElectronDisplay = {
            Id: 'ext',
            Bounds: { X: 1440, Y: 0, Width: 1920, Height: 1080, DisplayId: 'ext', ScaleFactor: 2 },
            WorkArea: { X: 1440, Y: 25, Width: 1920, Height: 1055, DisplayId: 'ext', ScaleFactor: 2 },
            ScaleFactor: 2,
        };
        let activeWin: DesktopActiveWindowInfo = {
            AppName: 'System Settings',
            BundleId: 'com.apple.systempreferences',
            ProcessName: 'System Settings',
            ProcessId: 4242,
            WindowTitle: 'Desktop & Dock',
            IsSecureDesktop: false,
            Bounds: { X: 100, Y: 100, Width: 700, Height: 600 },
        };
        const moveCalls: Array<{ Bounds: DisplayBounds; ExcludePid?: number }> = [];
        const { Backend } = createActiveBackend({
            GetActiveWindowInfo: vi.fn(async () => activeWin),
            MoveActiveWindowToDisplay: vi.fn(async (bounds, excludePid) => {
                moveCalls.push({ Bounds: bounds, ExcludePid: excludePid });
                activeWin = { ...activeWin, Bounds: { X: 2050, Y: 240, Width: 700, Height: 600 } };
                return true;
            }),
        });
        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost([sharedDisplay]),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            OwnProcessId: 9999,
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            manager.SetSharedDisplayBounds(sharedDisplay.Bounds);
            await grantActiveSupervisedLease(manager);

            // Off-display active window -> relocated and refreshed bounds returned
            const moved = await manager.ExecuteAction({ Kind: 'moveActiveWindowToDisplay' });
            expect(moved.Allowed).toBe(true);
            expect(moved.Executed).toBe(true);
            expect(moved.WindowMoved).toBe(true);
            expect(moved.ActiveWindow?.Bounds).toEqual({ X: 2050, Y: 240, Width: 700, Height: 600 });
            expect(moveCalls).toHaveLength(1);
            expect(moveCalls[0].ExcludePid).toBe(9999);

            // Already on shared display -> no-op without calling backend
            const skippedOnDisplay = await manager.ExecuteAction({ Kind: 'moveActiveWindowToDisplay' });
            expect(skippedOnDisplay.WindowMoved).toBe(false);
            expect(moveCalls).toHaveLength(1);

            // Own Electron process -> skipped
            activeWin = { ...activeWin, ProcessId: 9999, Bounds: { X: 50, Y: 50, Width: 460, Height: 68 } };
            const skippedOwn = await manager.ExecuteAction({ Kind: 'moveActiveWindowToDisplay' });
            expect(skippedOwn.WindowMoved).toBe(false);
            expect(moveCalls).toHaveLength(1);

            // Sensitive app (1Password) -> blocked by Sensitive-App Guard
            activeWin = {
                AppName: '1Password',
                BundleId: 'com.1password.1password',
                ProcessName: '1Password',
                ProcessId: 7777,
                WindowTitle: 'Vault',
                IsSecureDesktop: false,
                Bounds: { X: 100, Y: 100, Width: 700, Height: 500 },
            };
            const blockedSensitive = await manager.ExecuteAction({ Kind: 'moveActiveWindowToDisplay' });
            expect(blockedSensitive.Allowed).toBe(false);
            expect(blockedSensitive.Executed).toBe(false);
            expect(moveCalls).toHaveLength(1);
        } finally {
            manager.Dispose();
        }
    });

    it('DesktopControlHostManager guards and audits setElementValue, and serializes AXSlider MinValue/MaxValue', async () => {
        const display: ElectronDisplay = {
            Id: 'main',
            Bounds: { X: 1000, Y: 0, Width: 1440, Height: 900, DisplayId: 'main', ScaleFactor: 2 },
            WorkArea: { X: 1000, Y: 25, Width: 1440, Height: 875, DisplayId: 'main', ScaleFactor: 2 },
            ScaleFactor: 2,
        };
        const receivedRequests: Array<Record<string, unknown>> = [];
        const { Backend } = createActiveBackend({
            SetElementValue: vi.fn(async (req) => {
                receivedRequests.push({ ...req });
                return { Updated: true, AppliedValue: 0.35, MinValue: 0, MaxValue: 1 };
            }),
        });
        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost([display]),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            manager.SetSharedDisplayBounds(display.Bounds);
            await grantActiveSupervisedLease(manager);

            // Non-password AXSlider succeeds and translates shared-display Bounds to global coords
            const okRes = await manager.ExecuteAction({
                Kind: 'setElementValue',
                Role: 'AXSlider',
                Name: 'Size',
                Value: 0.35,
                Normalized: true,
                CoordinateSpace: 'shared-display',
                Bounds: { X: 400, Y: 250, Width: 200, Height: 20 },
            });
            expect(okRes.Allowed).toBe(true);
            expect(okRes.Executed).toBe(true);
            expect(okRes.ValueUpdated).toBe(true);
            expect(okRes.AppliedValue).toBe(0.35);
            expect(receivedRequests[0]).toMatchObject({
                Role: 'AXSlider',
                Name: 'Size',
                Value: 0.35,
                Normalized: true,
                Bounds: { X: 1400, Y: 250, Width: 200, Height: 20 },
                CoordinateSpace: 'global',
            });
            expect(SerializeDesktopControlActionResult(okRes)).toMatchObject({
                ValueUpdated: true,
                AppliedValue: 0.35,
            });

            // Password / secure text field refused
            const blockedPwd = await manager.ExecuteAction({
                Kind: 'setElementValue',
                Role: 'AXSecureTextField',
                Name: 'Password',
                Value: 1,
            });
            expect(blockedPwd.Allowed).toBe(false);
            expect(blockedPwd.ErrorCode).toBe('sensitive_app_password-field');

            // Non-finite value refused
            const blockedNan = await manager.ExecuteAction({
                Kind: 'setElementValue',
                Role: 'AXSlider',
                Name: 'Size',
                Value: Number.NaN,
            });
            expect(blockedNan.Allowed).toBe(false);
            expect(blockedNan.ErrorCode).toBe('invalid_element_value_request');

            // MinValue / MaxValue round-trip through JSON parser and serializer
            const parsed = ParseAccessibilityNodeJson(
                JSON.stringify({ Role: 'AXSlider', Name: 'Size', Value: '0.5', MinValue: 0, MaxValue: 1 })
            );
            expect(parsed).toMatchObject({ Role: 'AXSlider', MinValue: 0, MaxValue: 1 });
            const serialized = SerializeDesktopControlActionResult({
                Allowed: true,
                Executed: true,
                AuditId: 'a1',
                AccessibilityTree: parsed,
                WindowMoved: true,
            });
            expect(serialized['WindowMoved']).toBe(true);
            expect((serialized['AccessibilityTree'] as Record<string, unknown>)['MinValue']).toBe(0);
            expect((serialized['AccessibilityTree'] as Record<string, unknown>)['MaxValue']).toBe(1);
        } finally {
            manager.Dispose();
        }
    });

    it('MacOSDesktopInputBackend uses native Swift action helper (stdin for set-value), and Windows/Linux return safe no-ops', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = true;
        const invocations: Array<{ Cmd: string; Args: readonly string[]; Input?: string }> = [];
        const mac = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            FileExists: async (p) => p.includes('ax-action-'),
            CommandRunner: {
                Run: async (cmd, args, opts) => {
                    invocations.push({ Cmd: cmd, Args: args, Input: opts?.Input });
                    if (args[0] === 'move-window') {
                        return { ExitCode: 0, Stdout: '{"Moved":true}', Stderr: '' };
                    }
                    return { ExitCode: 0, Stdout: '{"Updated":true,"AppliedValue":0.4,"MinValue":0,"MaxValue":1}', Stderr: '' };
                },
            },
        });

        expect(await mac.MoveActiveWindowToDisplay({ X: 1440, Y: 0, Width: 1920, Height: 1080 }, 1234)).toBe(true);
        expect(invocations[0].Args).toEqual(['move-window', '1440', '0', '1920', '1080', '1234']);

        const setRes = await mac.SetElementValue({ Role: 'AXSlider', Name: 'Size', Value: 0.4, Normalized: true });
        expect(setRes).toEqual({ Updated: true, AppliedValue: 0.4, MinValue: 0, MaxValue: 1 });
        expect(invocations[1].Args).toEqual(['set-value']);
        expect(JSON.parse(invocations[1].Input ?? '{}')).toEqual({
            Role: 'AXSlider',
            Name: 'Size',
            Value: 0.4,
            Normalized: true,
        });

        const win = new WindowsDesktopInputBackend();
        const linux = new LinuxDesktopInputBackend();
        expect(await win.MoveActiveWindowToDisplay({ X: 0, Y: 0, Width: 1920, Height: 1080 })).toBe(false);
        expect(await win.SetElementValue({ Role: 'Slider', Value: 0.5 })).toEqual({ Updated: false });
        expect(await linux.MoveActiveWindowToDisplay({ X: 0, Y: 0, Width: 1920, Height: 1080 })).toBe(false);
        expect(await linux.SetElementValue({ Role: 'slider', Value: 0.5 })).toEqual({ Updated: false });
    });
});
