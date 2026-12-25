import { describe, expect, it, vi } from 'vitest';
import { REDACTED_SENTINEL, type ControlAuditLogEntry } from '@memberjunction/ai-control-security-core';
import { BrowserConfig, ClickAction, DesktopControlBrowserAdapter } from '@memberjunction/computer-use';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { GraphQLDesktopControlAuditSink } from '../control/desktop-control-audit-sink.js';
import {
    DEFAULT_CONTROL_BORDER_URL,
    DEFAULT_CONTROL_HUD_URL,
    DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR,
    DESKTOP_CONTROL_AUDIT_BUFFER_KEY,
    DesktopControlHostManager,
} from '../control/desktop-control-host-manager.js';
import { DesktopHostControlBackend } from '../control/desktop-host-control-backend.js';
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
    NodeProcessCommandRunner,
    ResolveWindowsModifierKeyCodes,
    ResolveWindowsVirtualKeyCode,
    WindowsDesktopInputBackend,
} from '../control/native-input-backends.js';
import { CreateElectronBrowserWindowFactory, CreateElectronScreenHost } from '../main/electron-main.js';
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
            DesktopControlEnabled: true,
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
            expect(borderWin?.Options.Focusable).toBe(false);
            expect(borderWin?.Options.NonActivatingPanel).toBe(true);
            expect(borderWin?.Visible).toBe(true);
            expect(borderWin?.ShowInactiveCalls).toBeGreaterThanOrEqual(1);
            expect(borderWin?.ShowCalls).toBe(0);
            expect(hudWin?.Options.Focusable).toBe(false);
            expect(hudWin?.Options.NonActivatingPanel).toBe(true);
            expect(hudWin?.Visible).toBe(true);
            expect(hudWin?.ShowInactiveCalls).toBeGreaterThanOrEqual(1);
            expect(hudWin?.ShowCalls).toBe(0);

            // Read-only snapshot allowed in ActWithApproval; unapproved click blocked; approved click executes!
            const snapRes = await manager.ExecuteAction({ Kind: 'snapshot' });
            expect(snapRes.Allowed).toBe(true);
            expect(snapRes.Executed).toBe(true);

            const unapprovedClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300 });
            expect(unapprovedClick.Allowed).toBe(false);
            expect(unapprovedClick.ErrorCode).toBe('approval_required');

            // Phase 0A (G8): caller-supplied ApprovedByUser=true carries zero authority; Guided Click stays gated until Phase 2D
            const forgedApprovalClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 300, ApprovedByUser: true });
            expect(forgedApprovalClick.Allowed).toBe(false);
            expect(forgedApprovalClick.Executed).toBe(false);
            expect(forgedApprovalClick.ErrorCode).toBe('approval_required');
            expect(fakeBackend.Calls).not.toContain('click:200,300:left');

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
            DesktopControlEnabled: true,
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
            DesktopControlEnabled: true,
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

    it('suppresses false mouse-takeover pauses while Click/Scroll is in-flight and across overlapping GetCursorPosition polls', async () => {
        const fakeBackend = createFakeNativeBackend({ Cursor: { X: 100, Y: 100 } });
        let resolveClick!: () => void;
        let resolveScroll!: () => void;
        let resolvePollCursor!: (pt: { X: number; Y: number }) => void;
        let holdPollCursor = false;

        fakeBackend.Backend.Click = vi.fn(async (x: number, y: number) => {
            await new Promise<void>((r) => {
                resolveClick = r;
            });
            fakeBackend.SetCursor({ X: x, Y: y });
        });
        fakeBackend.Backend.Scroll = vi.fn(async (_dx: number, _dy: number, x?: number, y?: number) => {
            await new Promise<void>((r) => {
                resolveScroll = r;
            });
            if (x !== undefined && y !== undefined) {
                fakeBackend.SetCursor({ X: x, Y: y });
            }
        });
        const baseGetCursor = fakeBackend.Backend.GetCursorPosition;
        fakeBackend.Backend.GetCursorPosition = vi.fn(async () => {
            if (holdPollCursor) {
                return new Promise<{ X: number; Y: number }>((r) => {
                    resolvePollCursor = r;
                });
            }
            return baseGetCursor();
        });

        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: fakeBackend.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            MouseTakeoverThresholdPx: 40,
            TakeoverPollIntervalMs: 60_000,
        });

        try {
            await manager.RequestControlLease({
                RequestId: 'req-race',
                SessionId: 'sess-race',
                RequesterName: 'Desktop Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-race', true);

            // Seed cursor target at (100, 100)
            await manager.ExecuteAction({ Kind: 'moveMouse', X: 100, Y: 100 });
            fakeBackend.SetCursor({ X: 100, Y: 100 });

            // 1. Mid-flight Click: OS cursor is still at old (100, 100) while target is (800, 600)
            const clickPromise = manager.ExecuteAction({ Kind: 'click', X: 800, Y: 600 });
            await vi.waitFor(() => expect(fakeBackend.Backend.Click).toHaveBeenCalledTimes(1));
            expect(await manager.CheckRuntimeSafetyGuards()).toBe(false);
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('active');
            resolveClick();
            expect((await clickPromise).Executed).toBe(true);

            // 2. Mid-flight Scroll: OS cursor lags behind target (300, 200) -> no false takeover
            const scrollPromise = manager.ExecuteAction({ Kind: 'scroll', DeltaX: 0, DeltaY: -300, X: 300, Y: 200 });
            await vi.waitFor(() => expect(fakeBackend.Backend.Scroll).toHaveBeenCalledTimes(1));
            expect(await manager.CheckRuntimeSafetyGuards()).toBe(false);
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('active');
            resolveScroll();
            expect((await scrollPromise).Executed).toBe(true);

            // 3. Overlapping poll that sampled pre-action cursor across a new agent move -> ignored cleanly
            holdPollCursor = true;
            const overlappingPoll = manager.CheckRuntimeSafetyGuards();
            holdPollCursor = false;
            await manager.ExecuteAction({ Kind: 'moveMouse', X: 500, Y: 400 });
            resolvePollCursor({ X: 300, Y: 200 });
            expect(await overlappingPoll).toBe(false);
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('active');

            // 4. Real human mouse move after action finishes STILL triggers instant mouse-takeover pause
            fakeBackend.SetCursor({ X: 900, Y: 800 });
            expect(await manager.CheckRuntimeSafetyGuards()).toBe(true);
            expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe('paused');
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
            DesktopControlEnabled: true,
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

    it('redacts sensitive child values in getAccessibilityTree even when active window is permitted (P1-1)', async () => {
        const fake = createFakeNativeBackend();
        vi.mocked(fake.Backend.GetAccessibilityTree).mockResolvedValueOnce({
            Role: 'AXWindow',
            Name: 'Acme Member Hub',
            Children: [
                { Role: 'AXTextField', Name: 'API Secret', Value: 'sk-live-99999' },
                { Role: 'AXTextField', Subrole: 'AXSecureTextField', Name: 'Vault Pin', Value: '123456' },
                { Role: 'AXTextField', Name: 'Notes', Value: 'Visible note' },
            ],
        });
        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: fake.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            await manager.RequestControlLease({
                RequestId: 'r-ax',
                SessionId: 's-ax',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'SeeOnly',
            });
            await manager.RespondToConsentRequest('r-ax', true);

            const res = await manager.ExecuteAction({ Kind: 'getAccessibilityTree' });
            expect(res.Executed).toBe(true);
            expect(JSON.stringify(res.AccessibilityTree)).not.toContain('sk-live-99999');
            expect(JSON.stringify(res.AccessibilityTree)).not.toContain('123456');
            expect(res.AccessibilityTree?.Children?.[0]?.Value).toBe(REDACTED_SENTINEL);
            expect(res.AccessibilityTree?.Children?.[0]?.IsPasswordField).toBe(true);
            expect(res.AccessibilityTree?.Children?.[1]?.Value).toBe(REDACTED_SENTINEL);
            expect(res.AccessibilityTree?.Children?.[2]?.Value).toBe('Visible note');
        } finally {
            manager.Dispose();
        }
    });

    it('blocks full-screen snapshot when an unfocused sensitive window is visible on screen and blocks coordinate pointer actions hitting sensitive windows or controls (P1-1)', async () => {
        const fake = createFakeNativeBackend();
        const visibleWindows: DesktopActiveWindowInfo[] = [
            {
                AppName: 'Northstar Workspace',
                BundleId: 'com.northstar.workspace',
                WindowTitle: 'Acme Member Hub',
                IsSecureDesktop: false,
                Bounds: { X: 0, Y: 0, Width: 960, Height: 1080 },
            },
            {
                AppName: '1Password',
                BundleId: 'com.1password.1password',
                WindowTitle: 'Personal Vault',
                IsSecureDesktop: false,
                Bounds: { X: 960, Y: 0, Width: 960, Height: 1080 },
            },
        ];
        fake.Backend.GetVisibleWindows = vi.fn(async () => visibleWindows);
        fake.Backend.GetTargetAtPoint = vi.fn(async (x: number, _y: number): Promise<DesktopActiveWindowInfo | null> => {
            if (x >= 960) {
                return visibleWindows[1];
            }
            if (x === 450) {
                return {
                    AppName: 'Northstar Workspace',
                    BundleId: 'com.northstar.workspace',
                    WindowTitle: 'Acme Member Hub',
                    IsSecureDesktop: false,
                    FocusedElementRole: 'AXButton',
                    FocusedElementLabel: 'Reveal',
                };
            }
            if (x === 460) {
                return {
                    AppName: 'Northstar Workspace',
                    BundleId: 'com.northstar.workspace',
                    WindowTitle: 'Acme Member Hub',
                    IsSecureDesktop: false,
                    FocusedElementRole: 'AXTextField',
                    FocusedElementSubrole: 'AXSecureTextField',
                    IsFocusedElementPassword: true,
                };
            }
            return visibleWindows[0];
        });

        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: fake.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            await manager.RequestControlLease({
                RequestId: 'r-hit',
                SessionId: 's-hit',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('r-hit', true);

            // Full-screen snapshot blocked because 1Password is visible side-by-side!
            const snapBlocked = await manager.ExecuteAction({ Kind: 'snapshot' });
            expect(snapBlocked.Allowed).toBe(false);
            expect(snapBlocked.ErrorCode).toBe('sensitive_app_blocked-app');

            // Coordinate click into unfocused 1Password window on right half -> blocked!
            const clickVault = await manager.ExecuteAction({ Kind: 'click', X: 1100, Y: 300 });
            expect(clickVault.Allowed).toBe(false);
            expect(clickVault.ErrorCode).toBe('sensitive_app_blocked-app');

            // Drag starting in safe window (200, 200) ending inside 1Password (1200, 400) -> blocked!
            const dragIntoVault = await manager.ExecuteAction({
                Kind: 'drag',
                FromX: 200,
                FromY: 200,
                ToX: 1200,
                ToY: 400,
            });
            expect(dragIntoVault.Allowed).toBe(false);
            expect(dragIntoVault.ErrorCode).toBe('sensitive_app_blocked-app');

            // Click on "Reveal" button or AXSecureTextField while focus is elsewhere -> blocked!
            const clickReveal = await manager.ExecuteAction({ Kind: 'click', X: 450, Y: 200 });
            expect(clickReveal.Allowed).toBe(false);
            expect(clickReveal.ErrorCode).toBe('sensitive_app_password-field');

            const clickSecureField = await manager.ExecuteAction({ Kind: 'click', X: 460, Y: 200 });
            expect(clickSecureField.Allowed).toBe(false);
            expect(clickSecureField.ErrorCode).toBe('sensitive_app_password-field');

            // Safe coordinate click in permitted app still succeeds
            const safeClick = await manager.ExecuteAction({ Kind: 'click', X: 200, Y: 200 });
            expect(safeClick.Allowed).toBe(true);
            expect(safeClick.Executed).toBe(true);
            expect(fake.Calls).toEqual(['click:200,200:left']);
        } finally {
            manager.Dispose();
        }
    });

    it('preserves and flushes persisted offline audit entries across DesktopControlHostManager restarts (P1-2)', async () => {
        const stateStore = new InMemoryDesktopStateStore();
        const first = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: createFakeNativeBackend().Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            StateStore: stateStore,
            AuditSink: { Emit: async () => false },
            TakeoverPollIntervalMs: 60_000,
        });
        await first.RequestControlLease({
            RequestId: 'req-1',
            SessionId: 'sess-1',
            RequesterName: 'Northstar Ops Assistant',
            RequesterKind: 'agent',
            RequestedLevel: 'SeeOnly',
        });
        first.Dispose();

        const delivered: ControlAuditLogEntry[] = [];
        const restarted = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: createFakeNativeBackend().Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: new FakeScreenHost(),
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            StateStore: stateStore,
            AuditSink: {
                Emit: async (e) => {
                    delivered.push(e);
                    return true;
                },
            },
            TakeoverPollIntervalMs: 60_000,
        });
        // Even if a new event happens before flush, prior offline entries must not be overwritten and stay FIFO
        await restarted.RequestControlLease({
            RequestId: 'req-2',
            SessionId: 'sess-2',
            RequesterName: 'Northstar Ops Assistant',
            RequesterKind: 'agent',
            RequestedLevel: 'SeeOnly',
        });
        await restarted.FlushPendingAuditEntries();
        expect(delivered.map((d) => d.SessionId)).toEqual(['sess-1', 'sess-2']);
        expect(await stateStore.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY)).toBeNull();
        restarted.Dispose();
    });

    it('delivers redacted audit entries to MJ Server via GraphQLDesktopControlAuditSink and bridges DesktopHostControlBackend into DesktopControlBrowserAdapter (P1-2)', async () => {
        let signedIn = false;
        const graphQlPayloads: Array<{ Url: string; Auth: string; Body: string }> = [];
        const auditSink = new GraphQLDesktopControlAuditSink({
            AuthAdapter: {
                GetSession: async () =>
                    signedIn
                        ? {
                              AccessToken: 'tok-abc',
                              ExpiresAtEpochMs: Date.now() + 3_600_000,
                              Provider: 'oidc',
                              ServerUrl: 'https://api.northstar-ops.example',
                              UserId: 'user-111',
                          }
                        : null,
            },
            HttpClient: async (url, init) => {
                graphQlPayloads.push({
                    Url: url,
                    Auth: init.Headers['Authorization'] ?? '',
                    Body: init.Body,
                });
                if (init.Body.includes('DesktopControlResolveAuditContext')) {
                    return {
                        Ok: true,
                        Status: 200,
                        Json: async () => ({
                            data: {
                                CurrentUser: { ID: 'user-111' },
                                RunView: {
                                    Success: true,
                                    Results: [
                                        { Data: JSON.stringify({ ID: 'type-ctrl-1', Name: 'Desktop Control' }) },
                                    ],
                                },
                            },
                        }),
                    };
                }
                return {
                    Ok: true,
                    Status: 200,
                    Json: async () => ({
                        data: { CreateMJAuditLog: { ID: 'mj-audit-001' } },
                    }),
                };
            },
        });

        const fake = createFakeNativeBackend();
        const screenHost = new FakeScreenHost();
        const stateStore = new InMemoryDesktopStateStore();
        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: fake.Backend,
            WindowFactory: new FakeBrowserWindowFactory(),
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            StateStore: stateStore,
            AuditSink: auditSink,
            TakeoverPollIntervalMs: 60_000,
        });
        const hostBackend = new DesktopHostControlBackend({
            ControlManager: manager,
            ScreenHost: screenHost,
        });
        const adapter = new DesktopControlBrowserAdapter(hostBackend);

        try {
            await adapter.Launch(new BrowserConfig());
            expect(adapter.IsOpen).toBe(false);
            expect(adapter.ViewportWidth).toBe(1920);

            await manager.RequestControlLease({
                RequestId: 'req-bridge',
                SessionId: 'sess-bridge',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-bridge', true);

            expect(adapter.IsOpen).toBe(true);
            const clickAction = new ClickAction();
            clickAction.X = 240;
            clickAction.Y = 180;
            const clickRes = await adapter.ExecuteAction(clickAction);
            expect(clickRes.Success).toBe(true);
            expect(fake.Calls).toContain('click:240,180:left');

            // Offline while signed out -> buffered on disk
            expect(graphQlPayloads).toHaveLength(0);
            expect(manager.GetStateSnapshot().PendingAuditCount).toBeGreaterThanOrEqual(3);

            // User signs in -> FlushPendingAuditEntries delivers all buffered entries via CreateMJAuditLog
            signedIn = true;
            const flushed = await manager.FlushPendingAuditEntries();
            expect(flushed).toBeGreaterThanOrEqual(3);
            expect(graphQlPayloads[0]?.Url).toBe('https://api.northstar-ops.example/graphql');
            expect(graphQlPayloads[0]?.Auth).toBe('Bearer tok-abc');
            const mutations = graphQlPayloads.filter((p) => p.Body.includes('CreateMJAuditLog'));
            expect(mutations.length).toBe(flushed);
        } finally {
            manager.Dispose();
        }
    });

    it('repositions border & HUD overlays to secondary display bounds and honors AlwaysOnTopLevel + undefined cursor fallback (P2-2, P2-3)', async () => {
        const fake = createFakeNativeBackend();
        const winFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const manager = new DesktopControlHostManager({
            DesktopControlEnabled: true,
            Platform: 'darwin',
            InputBackend: fake.Backend,
            WindowFactory: winFactory,
            ScreenHost: screenHost,
            GlobalShortcutHost: new FakeGlobalShortcutHost(),
            TakeoverPollIntervalMs: 60_000,
        });
        try {
            await manager.RequestControlLease({
                RequestId: 'req-mon2',
                SessionId: 'sess-mon2',
                RequesterName: 'Northstar Ops Assistant',
                RequesterKind: 'agent',
                RequestedLevel: 'ActSupervised',
            });
            await manager.RespondToConsentRequest('req-mon2', true);

            // Click on secondary display (X: 2100 is inside display-2 [1920..4480])
            await manager.ExecuteAction({ Kind: 'click', X: 2100, Y: 400 });
            expect(manager.BorderWindow?.GetBounds().X).toBe(1920);
            expect(manager.BorderWindow?.GetBounds().Width).toBe(2560);
        } finally {
            manager.Dispose();
        }

        // P2-2: CreateElectronBrowserWindowFactory invokes setAlwaysOnTop(true, level) + setVisibleOnAllWorkspaces
        const setAlwaysOnTopCalls: Array<[boolean, string | undefined]> = [];
        const setAllWorkspacesCalls: Array<[boolean, { visibleOnFullScreen?: boolean } | undefined]> = [];
        class MockRawBrowserWindow {
            public readonly id = 99;
            public readonly webContents = { send: vi.fn(), capturePage: vi.fn() };
            public loadURL = vi.fn(async () => undefined);
            public show = vi.fn();
            public hide = vi.fn();
            public focus = vi.fn();
            public close = vi.fn();
            public destroy = vi.fn();
            public isDestroyed = () => false;
            public isVisible = () => true;
            public getBounds = () => ({ x: 0, y: 0, width: 100, height: 100 });
            public setBounds = vi.fn();
            public setAlwaysOnTop = (flag: boolean, level?: string) => {
                setAlwaysOnTopCalls.push([flag, level]);
            };
            public setVisibleOnAllWorkspaces = (
                visible: boolean,
                opts?: { visibleOnFullScreen?: boolean }
            ) => {
                setAllWorkspacesCalls.push([visible, opts]);
            };
            public on = vi.fn();
        }
        const factory = CreateElectronBrowserWindowFactory(MockRawBrowserWindow);
        factory.CreateWindow({
            Title: 'Overlay',
            Width: 800,
            Height: 600,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'floating',
            WebPreferences: {
                ContextIsolation: true,
                NodeIntegration: false,
                Sandbox: true,
                WebSecurity: true,
                AllowRunningInsecureContent: false,
            },
        });
        expect(setAlwaysOnTopCalls).toEqual([[true, 'floating']]);
        expect(setAllWorkspacesCalls).toEqual([[true, { visibleOnFullScreen: true }]]);

        // P2-3: CreateElectronScreenHost returns undefined when getCursorScreenPoint is absent
        const hostNoCursor = CreateElectronScreenHost({
            getAllDisplays: () => [],
            getPrimaryDisplay: () => ({
                id: 1,
                bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                workArea: { x: 0, y: 0, width: 1920, height: 1080 },
                scaleFactor: 1,
            }),
            getDisplayMatching: () => ({
                id: 1,
                bounds: { x: 0, y: 0, width: 1920, height: 1080 },
                workArea: { x: 0, y: 0, width: 1920, height: 1080 },
                scaleFactor: 1,
            }),
        });
        expect(hostNoCursor.GetCursorScreenPoint?.()).toBeUndefined();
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

    it('Windows backend uses SendInput virtual keys for special keys, honors mouse button on doubleClick/drag, and walks UIA ControlViewWalker (P1-4)', async () => {
        expect(ResolveWindowsVirtualKeyCode('Enter')).toBe(0x0d);
        expect(ResolveWindowsVirtualKeyCode('Tab')).toBe(0x09);
        expect(ResolveWindowsVirtualKeyCode('Escape')).toBe(0x1b);
        expect(ResolveWindowsVirtualKeyCode('ArrowUp')).toBe(0x26);
        expect(ResolveWindowsVirtualKeyCode('+')).toBe(0xbb);
        expect(ResolveWindowsVirtualKeyCode('F5')).toBe(0x74);
        expect(ResolveWindowsModifierKeyCodes(['ControlOrMeta', 'Shift', 'Meta'])).toEqual([0x11, 0x10, 0x5b]);

        const seen: Array<{ Script: string; Input?: string }> = [];
        const runner: DesktopControlCommandRunner = {
            Run: async (_cmd, args, opts) => {
                const script = args[args.length - 1] ?? '';
                if (script.includes('MjDesktopCheck')) {
                    return { ExitCode: 0, Stdout: 'interactive', Stderr: '' };
                }
                seen.push({ Script: script, Input: opts?.Input });
                if (script.includes('ControlViewWalker')) {
                    return {
                        ExitCode: 0,
                        Stdout: JSON.stringify({
                            Role: 'ControlType.Window',
                            Name: 'Acme Hub',
                            IsPasswordField: false,
                            Children: [{ Role: 'ControlType.Button', Name: 'Save', IsPasswordField: false }],
                        }),
                        Stderr: '',
                    };
                }
                return { ExitCode: 0, Stdout: '', Stderr: '' };
            },
        };

        const win = new WindowsDesktopInputBackend({ CommandRunner: runner });
        await win.KeyPress('Enter', ['ControlOrMeta']);
        await win.DoubleClick(40, 50, 'right');
        await win.Drag(10, 20, 80, 90, 'middle');
        const tree = await win.GetAccessibilityTree(3);

        // KeyPress uses Win32 SendInput with resolved VK codes (never SendKeys)
        expect(seen[0]?.Script).toContain('SendInput');
        expect(seen[0]?.Script).not.toContain('SendKeys');
        expect(JSON.parse(seen[0]?.Input ?? '{}')).toEqual({
            Key: 'Enter',
            VirtualKey: 0x0d,
            ModifierVirtualKeys: [0x11],
        });

        // DoubleClick & Drag forward right/middle buttons and script uses $down/$up (never hardcoded 0x02/0x04)
        expect(seen[1]?.Input).toContain('doubleClick:right');
        expect(seen[2]?.Input).toContain('drag:middle');
        expect(seen[1]?.Script).toContain('SendMouseEvent($down');
        expect(seen[1]?.Script).not.toContain('mouse_event(0x02');

        // UIA tree uses ControlViewWalker and returns real children without undeclared MaxDepth
        expect(tree?.Role).toBe('ControlType.Window');
        expect(tree?.Children?.[0]?.Name).toBe('Save');
        expect(Reflect.get(tree as object, 'MaxDepth')).toBeUndefined();
    });

    it('passes Linux X11 typed text over stdin (never argv) and preserves binary PNG bytes on screenshot capture (P1-4)', async () => {
        const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const seenArgs: string[][] = [];
        const seenInputs: Array<string | undefined> = [];
        const unlinked: string[] = [];

        const runner: DesktopControlCommandRunner = {
            Run: async (cmd, args, opts) => {
                seenArgs.push([cmd, ...args]);
                seenInputs.push(opts?.Input);
                if (cmd === 'which') {
                    return { ExitCode: 0, Stdout: '/usr/bin/xdotool', Stderr: '' };
                }
                return { ExitCode: 0, Stdout: '', Stderr: '' };
            },
        };
        const linux = new LinuxDesktopInputBackend({
            Env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' },
            CommandRunner: runner,
            ReadFileBytes: async () => new Uint8Array(pngMagic),
            UnlinkFile: async (p) => {
                unlinked.push(p);
            },
        });

        await linux.TypeText('ConfidentialNote42');
        expect(JSON.stringify(seenArgs)).not.toContain('ConfidentialNote42');
        expect(seenArgs.some((a) => a[0] === 'xdotool' && a.includes('--file') && a.includes('-'))).toBe(true);
        expect(seenInputs).toContain('ConfidentialNote42');

        const b64 = await linux.CaptureScreenSnapshot();
        expect(Buffer.from(b64, 'base64').subarray(0, 8)).toEqual(pngMagic);
        expect(unlinked).toHaveLength(1);

        // NodeProcessCommandRunner BinaryStdout preserves raw bytes >= 0x80 without UTF-8 replacement
        const nodeRunner = new NodeProcessCommandRunner();
        const binRes = await nodeRunner.Run(
            process.execPath,
            ['-e', 'process.stdout.write(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))'],
            { BinaryStdout: true }
        );
        expect(binRes.ExitCode).toBe(0);
        expect(Buffer.from(binRes.StdoutBytes ?? new Uint8Array())).toEqual(pngMagic);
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
