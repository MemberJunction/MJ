import { describe, expect, it, vi } from 'vitest';
import { REDACTED_SENTINEL, type ControlAuditLogEntry } from '@memberjunction/ai-control-security-core';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import {
    DEFAULT_CONTROL_BORDER_URL,
    DEFAULT_CONTROL_HUD_URL,
    DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR,
    DESKTOP_CONTROL_AUDIT_BUFFER_KEY,
    DesktopControlHostManager,
} from '../control/desktop-control-host-manager.js';
import {
    DesktopControlPermissionError,
    type DesktopActiveWindowInfo,
    type DesktopControlCommandRunner,
    type DesktopCursorPoint,
    type INativeDesktopInputBackend,
} from '../control/desktop-control-contracts.js';
import {
    LinuxDesktopInputBackend,
    MacOSDesktopInputBackend,
    WindowsDesktopInputBackend,
} from '../control/native-input-backends.js';
import {
    FakeBrowserWindowFactory,
    FakeGlobalShortcutHost,
    FakeScreenHost,
    FakeSystemPreferencesHost,
} from './test-fakes.js';

function createFakeNativeBackend(overrides: {
    AccessibilityGranted?: boolean;
    ActiveWindow?: DesktopActiveWindowInfo;
    Cursor?: DesktopCursorPoint;
} = {}): {
    Backend: INativeDesktopInputBackend;
    SetActiveWindow: (info: DesktopActiveWindowInfo) => void;
    SetCursor: (pt: DesktopCursorPoint) => void;
    SetAccessibility: (granted: boolean) => void;
    Calls: string[];
} {
    let accessibility = overrides.AccessibilityGranted ?? true;
    let cursor: DesktopCursorPoint = overrides.Cursor ?? { X: 100, Y: 100 };
    let activeWindow: DesktopActiveWindowInfo = overrides.ActiveWindow ?? {
        AppName: 'Northstar Workspace',
        BundleId: 'com.northstar.workspace',
        ProcessName: 'northstar-ops',
        WindowTitle: 'Acme Member Hub — Q4 Pipeline',
        IsSecureDesktop: false,
    };
    const calls: string[] = [];

    const backend: INativeDesktopInputBackend = {
        Platform: 'darwin',
        CheckAccessibilityPermission: vi.fn(async () => accessibility),
        RequestAccessibilityPermission: vi.fn(async () => accessibility),
        GetActiveWindowInfo: vi.fn(async () => activeWindow),
        GetAccessibilityTree: vi.fn(async () => ({ Role: 'AXWindow', Name: activeWindow.WindowTitle })),
        CaptureScreenSnapshot: vi.fn(async () => {
            calls.push('snapshot');
            return 'iVBORw0KGgo=';
        }),
        GetCursorPosition: vi.fn(async () => ({ ...cursor })),
        MoveMouse: vi.fn(async (x, y) => {
            calls.push(`move:${x},${y}`);
            cursor = { X: x, Y: y };
        }),
        Click: vi.fn(async (x, y, btn) => {
            calls.push(`click:${x},${y}:${btn ?? 'left'}`);
            cursor = { X: x, Y: y };
        }),
        DoubleClick: vi.fn(async (x, y, btn) => {
            calls.push(`doubleClick:${x},${y}:${btn ?? 'left'}`);
            cursor = { X: x, Y: y };
        }),
        Drag: vi.fn(async (fx, fy, tx, ty) => {
            calls.push(`drag:${fx},${fy}->${tx},${ty}`);
            cursor = { X: tx, Y: ty };
        }),
        Scroll: vi.fn(async (dx, dy) => {
            calls.push(`scroll:${dx},${dy}`);
        }),
        TypeText: vi.fn(async (text) => {
            calls.push(`type:${text.length}`);
        }),
        KeyPress: vi.fn(async (key, mods) => {
            calls.push(`key:${(mods ?? []).join('+')}+${key}`);
        }),
    };

    return {
        Backend: backend,
        SetActiveWindow: (info) => {
            activeWindow = info;
        },
        SetCursor: (pt) => {
            cursor = pt;
        },
        SetAccessibility: (granted) => {
            accessibility = granted;
        },
        Calls: calls,
    };
}

describe('DesktopControlHostManager (ADR-6 Opt-In OS Desktop Control)', () => {
    it('defaults to OFF and refuses all OS actions until explicit user approval, then enforces permission ladder & lease expiry', async () => {
        let now = 10_000_000;
        const fakeBackend = createFakeNativeBackend();
        const winFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const shortcuts = new FakeGlobalShortcutHost();
        const stateStore = new InMemoryDesktopStateStore();

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: fakeBackend.Backend,
            WindowFactory: winFactory,
            ScreenHost: screenHost,
            GlobalShortcutHost: shortcuts,
            StateStore: stateStore,
            Clock: () => now,
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            // Default off: click is refused before any consent request
            const preRes = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300 });
            expect(preRes.Allowed).toBe(false);
            expect(preRes.ErrorCode).toBe('lease_not_active');
            expect(fakeBackend.Calls).toHaveLength(0);

            // Request lease: still pending -> still blocked!
            const pending = await manager.RequestControlLease({
                RequestId: 'req-1',
                SessionId: 'sess-ops-1',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActWithApproval',
                RequestedDurationMs: 5 * 60 * 1000,
            });
            expect(pending.Status).toBe('pending');
            expect((await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300 })).Allowed).toBe(false);

            // Approve lease for 5 min in ActWithApproval tier
            const active = await manager.RespondToConsentRequest('req-1', true, {
                ApprovedLevel: 'ActWithApproval',
                DurationMs: 5 * 60 * 1000,
            });
            expect(active?.Status).toBe('active');
            expect(manager.IsKillSwitchRegistered).toBe(true);
            expect(shortcuts.IsRegistered(DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR)).toBe(true);

            // Border overlay window is click-through, transparent, always-on-top; HUD window is created & visible
            const borderWin = winFactory.CreatedWindows.find((w) => w.LoadedUrls.includes(DEFAULT_CONTROL_BORDER_URL));
            const hudWin = winFactory.CreatedWindows.find((w) => w.LoadedUrls.includes(DEFAULT_CONTROL_HUD_URL));
            expect(borderWin).toBeDefined();
            expect(borderWin?.IgnoreMouseEvents).toBe(true);
            expect(borderWin?.Options.Transparent).toBe(true);
            expect(borderWin?.Options.AlwaysOnTop).toBe(true);
            expect(borderWin?.Visible).toBe(true);
            expect(hudWin?.Visible).toBe(true);

            // Read-only snapshot allowed in ActWithApproval; unapproved click blocked; approved click executes!
            const snapRes = await manager.ExecuteAction({ Kind: 'snapshot' });
            expect(snapRes.Allowed).toBe(true);
            expect(snapRes.Executed).toBe(true);

            const unapprovedClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300 });
            expect(unapprovedClick.Allowed).toBe(false);
            expect(unapprovedClick.ErrorCode).toBe('approval_required');

            const approvedClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300, ApprovedByUser: true });
            expect(approvedClick.Allowed).toBe(true);
            expect(approvedClick.Executed).toBe(true);
            expect(fakeBackend.Calls).toContain('click:200,300:left');

            // Advance clock past 5 minutes -> lease auto-expires and OS input is refused
            now += 5 * 60 * 1000 + 1;
            const expiredClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300, ApprovedByUser: true });
            expect(expiredClick.Allowed).toBe(false);
            expect(expiredClick.ErrorCode).toBe('lease_expired');
            expect(manager.IsKillSwitchRegistered).toBe(false);
            expect(hudWin?.Visible).toBe(false);
            expect(borderWin?.Visible).toBe(false);
        } finally {
            manager.Dispose();
        }
    });

    it('blocks Keychain Access, 1Password, macOS SecurityAgent, Windows UAC, banking titles, and AXSecureTextField password inputs', async () => {
        const fakeBackend = createFakeNativeBackend();
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: fakeBackend.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.RequestControlLease({
                RequestId: 'req-guard',
                SessionId: 'sess-guard',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-guard', true);

            const sensitiveCases: DesktopActiveWindowInfo[] = [
                { AppName: 'Keychain Access', BundleId: 'com.apple.keychainaccess', WindowTitle: 'login', IsSecureDesktop: false },
                { AppName: '1Password', BundleId: 'com.1password.1password', WindowTitle: 'Personal Vault', IsSecureDesktop: false },
                { AppName: 'SecurityAgent', BundleId: 'com.apple.SecurityAgent', WindowTitle: 'Authenticate', IsSecureDesktop: true },
                { AppName: 'UAC', ProcessName: 'consent.exe', WindowTitle: 'User Account Control', IsSecureDesktop: true },
                { AppName: 'Chrome', BundleId: 'com.google.Chrome', WindowTitle: 'First National Online Banking', IsSecureDesktop: false },
                {
                    AppName: 'Safari',
                    BundleId: 'com.apple.Safari',
                    WindowTitle: 'Acme Member Hub',
                    IsSecureDesktop: false,
                    FocusedElementRole: 'AXTextField',
                    FocusedElementSubrole: 'AXSecureTextField',
                    IsFocusedElementPassword: true,
                },
            ];

            for (const target of sensitiveCases) {
                fakeBackend.SetActiveWindow(target);
                const res = await manager.ExecuteAction({ Kind: 'typeText', Text: 'TopSecretPassword!99' });
                expect(res.Allowed).toBe(false);
                expect(res.Executed).toBe(false);
                expect(res.ErrorCode).toMatch(/^sensitive_app_/);
            }

            // ZERO calls reached native backend, and ZERO audit entries contain the secret string
            expect(fakeBackend.Calls).toHaveLength(0);
            for (const entry of manager.GetAuditLog()) {
                const json = JSON.stringify(entry);
                expect(json).not.toContain('TopSecretPassword!99');
            }
        } finally {
            manager.Dispose();
        }
    });

    it('immediately revokes lease on CommandOrControl+Alt+Escape kill-switch and auto-pauses on human mouse takeover', async () => {
        const fakeBackend = createFakeNativeBackend({ Cursor: { X: 300, Y: 300 } });
        const shortcuts = new FakeGlobalShortcutHost();
        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: fakeBackend.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: shortcuts,
            MouseTakeoverThresholdPx: 40,
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.RequestControlLease({
                RequestId: 'req-ks',
                SessionId: 'sess-ks',
                RequesterName: 'Contoso Support Specialist',
                RequesterKind: 'operator',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-ks', true);

            // Agent clicks at (300, 300)
            const firstClick = await manager.ExecuteAction({ Kind: 'click', X: 300, Y: 300 });
            expect(firstClick.Executed).toBe(true);

            // Human physically moves cursor to (620, 480) -> delta > 40px -> auto-pause!
            fakeBackend.SetCursor({ X: 620, Y: 480 });
            const blockedByTakeover = await manager.ExecuteAction({ Kind: 'click', X: 310, Y: 310 });
            expect(blockedByTakeover.Allowed).toBe(false);
            expect(blockedByTakeover.ErrorCode).toBe('mouse_takeover_paused');
            expect(manager.GetStateSnapshot().OverlayState).toBe('paused');
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('paused');

            // User resumes control, then hits global kill-switch CommandOrControl+Alt+Escape
            await manager.ResumeControl();
            expect(manager.GetStateSnapshot().OverlayState).toBe('controlling');

            shortcuts.Trigger(DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR);
            // Allow async EmergencyStop microtasks to settle
            await new Promise<void>((r) => setTimeout(r, 10));

            expect(manager.GetStateSnapshot().ActiveLease).toBeNull();
            expect(manager.GetStateSnapshot().OverlayState).toBe('off');
            expect(manager.IsKillSwitchRegistered).toBe(false);
            expect((await manager.ExecuteAction({ Kind: 'click', X: 300, Y: 300 })).Allowed).toBe(false);
        } finally {
            manager.Dispose();
        }
    });

    it('enforces MDM policy denial, redacts typed text in audit logs, and buffers audit entries offline until sink recovers', async () => {
        const fakeBackend = createFakeNativeBackend();
        const stateStore = new InMemoryDesktopStateStore();
        let sinkOnline = false;
        const delivered: ControlAuditLogEntry[] = [];

        const manager = new DesktopControlHostManager({
            Platform: 'darwin',
            InputBackend: fakeBackend.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            StateStore: stateStore,
            AuditSink: {
                Emit: async (entry) => {
                    if (!sinkOnline) {
                        return false;
                    }
                    delivered.push(entry);
                    return true;
                },
            },
            ManagedPolicy: {
                LockedSupportPermissionCeiling: 'ActSupervised',
                MaxDesktopLeaseDurationMs: 10 * 60 * 1000,
            },
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.RequestControlLease({
                RequestId: 'req-audit',
                SessionId: 'sess-audit',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-audit', true);

            const typed = await manager.ExecuteAction({ Kind: 'typeText', Text: 'SensitiveClientNote-42' });
            expect(typed.Executed).toBe(true);

            // Offline buffer persisted to DesktopStateStore & raw typed text NEVER logged
            const rawBuffer = await stateStore.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY);
            expect(rawBuffer).not.toBeNull();
            expect(rawBuffer).not.toContain('SensitiveClientNote-42');
            expect(rawBuffer).toContain(REDACTED_SENTINEL);
            expect(delivered).toHaveLength(0);

            // Sink comes back online -> FlushPendingAuditEntries delivers all buffered records
            sinkOnline = true;
            const flushed = await manager.FlushPendingAuditEntries();
            expect(flushed).toBeGreaterThanOrEqual(3);
            expect(delivered.length).toBe(flushed);

            // MDM flips AllowDesktopControl: false mid-session -> immediately revokes
            await manager.UpdateManagedPolicy({ AllowDesktopControl: false });
            expect(manager.GetStateSnapshot().ActiveLease).toBeNull();
            expect(manager.GetStateSnapshot().MdmDesktopControlPermitted).toBe(false);
        } finally {
            manager.Dispose();
        }
    });
});

describe('Native OS Input Backends (macOS, Windows, Linux)', () => {
    it('macOS backend fails closed without Accessibility TCC permission and invokes JXA/CGEvent when trusted', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.AccessibilityTrusted = false;
        const invocations: Array<{ Cmd: string; Args: readonly string[]; Input?: string }> = [];
        const runner: DesktopControlCommandRunner = {
            Run: async (cmd, args, opts) => {
                invocations.push({ Cmd: cmd, Args: args, Input: opts?.Input });
                return { ExitCode: 0, Stdout: '{}', Stderr: '' };
            },
        };

        const backend = new MacOSDesktopInputBackend({
            SystemPreferencesHost: sysPrefs,
            ScreenHost: new FakeScreenHost(),
            CommandRunner: runner,
        });

        expect(await backend.CheckAccessibilityPermission()).toBe(false);
        await expect(backend.Click(10, 20)).rejects.toThrow(DesktopControlPermissionError);
        expect(invocations).toHaveLength(0);

        // Grant TCC trust
        sysPrefs.AccessibilityTrusted = true;
        expect(await backend.CheckAccessibilityPermission()).toBe(true);
        await backend.Click(150, 250, 'right');
        await backend.TypeText('hello world');

        expect(invocations[0]?.Cmd).toBe('osascript');
        expect(invocations[0]?.Args).toContain('click');
        expect(invocations[0]?.Args).toContain('right');
        expect(invocations[1]?.Cmd).toBe('osascript');
        expect(invocations[1]?.Input).toBe('hello world');
    });

    it('Windows backend fails closed on UAC / Secure Desktop and dispatches SendInput when interactive', async () => {
        let desktopMode: 'secure' | 'interactive' = 'secure';
        const calls: Array<{ Cmd: string; Input?: string }> = [];
        const runner: DesktopControlCommandRunner = {
            Run: async (cmd, args, opts) => {
                const script = args[args.length - 1] ?? '';
                if (script.includes('MjDesktopCheck')) {
                    return { ExitCode: 0, Stdout: desktopMode, Stderr: '' };
                }
                calls.push({ Cmd: cmd, Input: opts?.Input });
                return { ExitCode: 0, Stdout: '', Stderr: '' };
            },
        };

        const backend = new WindowsDesktopInputBackend({ CommandRunner: runner });
        expect(await backend.CheckAccessibilityPermission()).toBe(false);
        await expect(backend.Click(100, 100)).rejects.toThrow(DesktopControlPermissionError);
        expect(calls).toHaveLength(0);

        desktopMode = 'interactive';
        expect(await backend.CheckAccessibilityPermission()).toBe(true);
        await backend.Click(100, 200);
        await backend.TypeText('contoso');
        expect(calls).toHaveLength(2);
        expect(calls[0]?.Input).toContain('click:left');
        expect(calls[1]?.Input).toBe('contoso');
    });

    it('Linux backend detects X11 vs Wayland, fails closed when tool is missing, and runs xdotool/ydotool when present', async () => {
        const missingRunner: DesktopControlCommandRunner = {
            Run: async () => ({ ExitCode: 1, Stdout: '', Stderr: 'not found' }),
        };
        const headless = new LinuxDesktopInputBackend({ Env: {}, CommandRunner: missingRunner });
        expect(headless.DetectDisplayServer()).toBe('unknown');
        expect(await headless.CheckAccessibilityPermission()).toBe(false);
        await expect(headless.MoveMouse(10, 10)).rejects.toThrow(DesktopControlPermissionError);

        const x11Calls: Array<{ Cmd: string; Args: readonly string[] }> = [];
        const x11Runner: DesktopControlCommandRunner = {
            Run: async (cmd, args) => {
                if (cmd === 'which' && args[0] === 'xdotool') {
                    return { ExitCode: 0, Stdout: '/usr/bin/xdotool', Stderr: '' };
                }
                x11Calls.push({ Cmd: cmd, Args: args });
                return { ExitCode: 0, Stdout: '', Stderr: '' };
            },
        };
        const x11Backend = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' },
            CommandRunner: x11Runner,
        });
        expect(x11Backend.DetectDisplayServer()).toBe('x11');
        expect(await x11Backend.CheckAccessibilityPermission()).toBe(true);
        await x11Backend.Click(50, 75, 'left');
        expect(x11Calls.map((c) => c.Cmd)).toEqual(['xdotool', 'xdotool']);

        const waylandCalls: Array<{ Cmd: string; Args: readonly string[]; Input?: string }> = [];
        const waylandRunner: DesktopControlCommandRunner = {
            Run: async (cmd, args, opts) => {
                if (cmd === 'which' && args[0] === 'ydotool') {
                    return { ExitCode: 0, Stdout: '/usr/bin/ydotool', Stderr: '' };
                }
                waylandCalls.push({ Cmd: cmd, Args: args, Input: opts?.Input });
                return { ExitCode: 0, Stdout: '', Stderr: '' };
            },
        };
        const waylandBackend = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' },
            CommandRunner: waylandRunner,
        });
        expect(waylandBackend.DetectDisplayServer()).toBe('wayland');
        await waylandBackend.TypeText('demo');
        expect(waylandCalls[0]?.Cmd).toBe('ydotool');
        expect(waylandCalls[0]?.Input).toBe('demo');
    });
});
