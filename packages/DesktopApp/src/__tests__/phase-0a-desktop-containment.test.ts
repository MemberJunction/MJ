import { describe, expect, it, vi } from "vitest";
import { DesktopControlHostManager } from "../control/desktop-control-host-manager.js";
import { DesktopHostControlBackend } from "../control/desktop-host-control-backend.js";
import { MacOSDesktopInputBackend } from "../control/macos-input-backend.js";
import { RegisterDesktopIpcHandlers } from "../main/ipc-router.js";
import { FakeIpcMainHost } from "./test-fakes.js";
import { DESKTOP_IPC_CHANNELS } from "../preload/desktop-preload-bridge.js";
import type {
    DesktopActiveWindowInfo,
    DesktopCaptureDisplayTarget,
    DesktopControlAuditSink,
    INativeDesktopInputBackend,
} from "../control/desktop-control-contracts.js";
import type {
    DisplayBounds,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronDisplay,
    ElectronGlobalShortcutHost,
    ElectronScreenHost,
} from "../contracts/electron-host.js";

const LEFT_DISPLAY: ElectronDisplay = {
    Id: "2002",
    Bounds: { X: -1920, Y: -200, Width: 1920, Height: 1080, DisplayId: "2002" },
    WorkArea: { X: -1920, Y: -200, Width: 1920, Height: 1040, DisplayId: "2002" },
    ScaleFactor: 2,
};

const PRIMARY_DISPLAY: ElectronDisplay = {
    Id: "1001",
    Bounds: { X: 0, Y: 0, Width: 1920, Height: 1080, DisplayId: "1001" },
    WorkArea: { X: 0, Y: 0, Width: 1920, Height: 1040, DisplayId: "1001" },
    ScaleFactor: 1,
};

function createDualScreenHost(): ElectronScreenHost {
    const displays = [PRIMARY_DISPLAY, LEFT_DISPLAY];
    return {
        GetPrimaryDisplay: () => PRIMARY_DISPLAY,
        GetAllDisplays: () => displays,
        GetDisplayMatching: (bounds: DisplayBounds) => {
            if (bounds.DisplayId !== undefined) {
                const byId = displays.find((d) => d.Id === bounds.DisplayId);
                if (byId) return byId;
            }
            return bounds.X < 0 ? LEFT_DISPLAY : PRIMARY_DISPLAY;
        },
        GetCursorScreenPoint: () => ({ X: 100, Y: 100 }),
    };
}

function createWindowFactory(): { Factory: ElectronBrowserWindowFactory; Windows: ElectronBrowserWindow[] } {
    const windows: ElectronBrowserWindow[] = [];
    const Factory: ElectronBrowserWindowFactory = {
        CreateWindow: () => {
            let destroyed = false;
            let visible = false;
            const win: ElectronBrowserWindow = {
                LoadURL: vi.fn(async () => undefined),
                Show: vi.fn(() => { visible = true; }),
                Hide: vi.fn(() => { visible = false; }),
                Focus: vi.fn(),
                Close: vi.fn(() => { destroyed = true; visible = false; }),
                Destroy: vi.fn(() => { destroyed = true; visible = false; }),
                IsDestroyed: () => destroyed,
                IsVisible: () => visible,
                SetBounds: vi.fn(),
                SetIgnoreMouseEvents: vi.fn(),
                SetAlwaysOnTop: vi.fn(),
                Send: vi.fn(),
                On: vi.fn(),
            } as unknown as ElectronBrowserWindow;
            windows.push(win);
            return win;
        },
    };
    return { Factory, Windows: windows };
}

function createFakeBackend(overrides: Partial<INativeDesktopInputBackend> = {}): INativeDesktopInputBackend {
    return {
        Platform: "darwin",
        CheckAccessibilityPermission: vi.fn(async () => true),
        RequestAccessibilityPermission: vi.fn(async () => true),
        GetActiveWindowInfo: vi.fn(async (): Promise<DesktopActiveWindowInfo> => ({
            AppName: "Notes",
            BundleId: "com.apple.Notes",
            WindowTitle: "Draft",
            Bounds: { X: -1900, Y: -180, Width: 800, Height: 600 },
        })),
        GetVisibleWindows: vi.fn(async () => []),
        GetTargetAtPoint: vi.fn(async (): Promise<DesktopActiveWindowInfo | null> => ({
            AppName: "Notes",
            BundleId: "com.apple.Notes",
            WindowTitle: "Draft",
            Bounds: { X: -1900, Y: -180, Width: 800, Height: 600 },
        })),
        GetAccessibilityTree: vi.fn(async () => null),
        CaptureScreenSnapshot: vi.fn(async (_target?: DesktopCaptureDisplayTarget) => "BASE64PNG"),
        GetCursorPosition: vi.fn(async () => ({ X: 100, Y: 100 })),
        MoveMouse: vi.fn(async () => undefined),
        Click: vi.fn(async () => undefined),
        DoubleClick: vi.fn(async () => undefined),
        Drag: vi.fn(async () => undefined),
        Scroll: vi.fn(async () => undefined),
        TypeText: vi.fn(async () => undefined),
        KeyPress: vi.fn(async () => undefined),
        ...overrides,
    };
}

function createManager(options: {
    Backend?: INativeDesktopInputBackend;
    RegisterKillSwitchResult?: boolean;
} = {}) {
    const backend = options.Backend ?? createFakeBackend();
    const shortcutHost: ElectronGlobalShortcutHost = {
        Register: vi.fn(() => options.RegisterKillSwitchResult ?? true),
        Unregister: vi.fn(),
        IsRegistered: vi.fn(() => options.RegisterKillSwitchResult ?? true),
    };
    const { Factory, Windows } = createWindowFactory();
    const auditSink: DesktopControlAuditSink = { Emit: vi.fn(async () => true) };
    const manager = new DesktopControlHostManager({
        DesktopControlEnabled: true,
        InputBackend: backend,
        ScreenHost: createDualScreenHost(),
        Platform: "darwin", GlobalShortcutHost: shortcutHost,
        WindowFactory: Factory,
        AuditSink: auditSink,
        PreloadScriptPath: "/tmp/preload.js",
        BorderOverlayUrl: "app://mj-shell/border.html",
        ControlHudUrl: "app://mj-shell/hud.html",
        Clock: () => 1_000_000,
    });
    return { manager, backend, shortcutHost, Windows, auditSink };
}

describe("Phase 0A · Desktop risk containment", () => {
    it("G9: revokes active and pending control synchronously on SetScreenShareActive(false)", async () => {
        const { manager } = createManager();
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);

        const req = await manager.RequestControlLease({
            RequestId: "r1",
            SessionId: "call-1",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        });
        await manager.RespondToConsentRequest("r1", true, { ExpectedLeaseId: req.LeaseId });
        expect(manager.GetStateSnapshot().ActiveLease?.Status).toBe("active");

        // Ending share MUST immediately revoke control AND set OverlayState=off
        const snap = await manager.SetScreenShareActive(false);
        expect(snap.ActiveLease).toBeNull();
        expect(snap.PendingLease).toBeNull();
        expect(snap.ScreenShareActive).toBe(false);
        expect(snap.OverlayState).toBe("off");

        // Subsequent action is rejected
        const actRes = await manager.ExecuteAction({ Kind: "click", X: 50, Y: 50, CoordinateSpace: "shared-display" });
        expect(actRes.Allowed).toBe(false);
        expect(actRes.Executed).toBe(false);
    });

    it("G9/C4: refuses to arm desktop control if kill-switch shortcut fails to register", async () => {
        const { manager } = createManager({ RegisterKillSwitchResult: false });
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);

        const req = await manager.RequestControlLease({
            RequestId: "r-ks",
            SessionId: "call-1",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        });
        const approved = await manager.RespondToConsentRequest("r-ks", true, { ExpectedLeaseId: req.LeaseId });
        expect(approved?.Status).not.toBe("active");
        expect(manager.GetStateSnapshot().ActiveLease).toBeNull();
    });

    it("G8: caller-supplied ApprovedByUser=true carries zero authority in ExecuteAction, IPC, and DesktopHostControlBackend", async () => {
        const { manager, backend } = createManager();
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);

        const req = await manager.RequestControlLease({
            RequestId: "r-guided",
            SessionId: "call-1",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActWithApproval",
        });
        await manager.RespondToConsentRequest("r-guided", true, {
            ExpectedLeaseId: req.LeaseId,
            ApprovedLevel: "ActWithApproval",
        });

        // Direct call with forged ApprovedByUser: true MUST be refused (Guided Click gated until 2D)
        const directRes = await manager.ExecuteAction({
            Kind: "click",
            X: 100,
            Y: 100,
            CoordinateSpace: "shared-display",
            ApprovedByUser: true,
        });
        expect(directRes.Allowed).toBe(false);
        expect(directRes.Executed).toBe(false);
        expect(backend.Click).not.toHaveBeenCalled();

        // DesktopHostControlBackend with DefaultApprovedByUser: true MUST ALSO be refused
        const hostBackend = new DesktopHostControlBackend({
            ControlManager: manager,
            ScreenHost: createDualScreenHost(),
            DefaultApprovedByUser: true,
        });
        const adapterOutcome = await hostBackend.Click(100, 100);
        expect(adapterOutcome.Allowed).toBe(false);
        expect(adapterOutcome.Executed).toBe(false);
        expect(backend.Click).not.toHaveBeenCalled();
    });

    it("G10: GrantQuickControlFromPicker refuses without active screen share, verified display bounds, and session binding", async () => {
        const { manager } = createManager();
        // No screen share / no display bounds / no sessionId -> refused!
        const withoutShare = await manager.GrantQuickControlFromPicker();
        expect(withoutShare).toBeNull();
        expect(manager.GetStateSnapshot().ActiveLease).toBeNull();

        // Even with screen share active, missing display bounds or sessionId -> refused!
        await manager.SetScreenShareActive(true);
        const withoutBounds = await manager.GrantQuickControlFromPicker({ SessionId: "call-1" });
        expect(withoutBounds).toBeNull();
        expect(manager.GetStateSnapshot().ActiveLease).toBeNull();
    });

    it("G1 & G2: translates shared-display negative-origin point BEFORE SensitiveTargetGuard and scopes CaptureScreenSnapshot to DisplayId", async () => {
        const hitPoints: Array<{ X: number; Y: number }> = [];
        const captureTargets: Array<DesktopCaptureDisplayTarget | undefined> = [];
        const backend = createFakeBackend({
            GetTargetAtPoint: vi.fn(async (x: number, y: number): Promise<DesktopActiveWindowInfo | null> => {
                hitPoints.push({ X: x, Y: y });
                // Sensitive password manager sits on the negative-origin left monitor at (-1820, -100)
                if (x < 0) {
                    return {
                        AppName: "1Password",
                        BundleId: "com.1password.1password",
                        WindowTitle: "Vault",
                        Bounds: { X: -1920, Y: -200, Width: 600, Height: 600 },
                    };
                }
                return {
                    AppName: "Notes",
                    BundleId: "com.apple.Notes",
                    WindowTitle: "Draft",
                    Bounds: { X: 0, Y: 0, Width: 800, Height: 600 },
                };
            }),
            CaptureScreenSnapshot: vi.fn(async (target?: DesktopCaptureDisplayTarget) => {
                captureTargets.push(target);
                return "LEFT_MONITOR_PNG";
            }),
        });
        const { manager } = createManager({ Backend: backend });
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);
        const req = await manager.RequestControlLease({
            RequestId: "r-geo",
            SessionId: "call-geo",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        });
        await manager.RespondToConsentRequest("r-geo", true, { ExpectedLeaseId: req.LeaseId });

        // G1: snapshot MUST pass the verified left display identity (DisplayId 2002, negative origin)
        const snap = await manager.ExecuteAction({ Kind: "snapshot" });
        expect(snap.Allowed).toBe(true);
        expect(captureTargets[0]?.DisplayId).toBe("2002");
        expect(captureTargets[0]?.Bounds.X).toBe(-1920);
        expect(captureTargets[0]?.Bounds.Y).toBe(-200);

        // G2: click at shared-display (100, 100) translates to (-1820, -100) BEFORE hit-testing -> blocked by 1Password!
        const click = await manager.ExecuteAction({ Kind: "click", X: 100, Y: 100, CoordinateSpace: "shared-display" });
        expect(hitPoints[0]).toEqual({ X: -1820, Y: -100 });
        expect(click.Allowed).toBe(false);
        expect(click.Executed).toBe(false);
        expect(backend.Click).not.toHaveBeenCalled();

        // G2: ungrounded scroll (missing X, Y) MUST be rejected
        const scroll = await manager.ExecuteAction({ Kind: "scroll", DeltaX: 0, DeltaY: -120 });
        expect(scroll.Allowed).toBe(false);
        expect(backend.Scroll).not.toHaveBeenCalled();
    });

    it("G5: rejects ungrounded desktop wallpaper/Dock clicks", async () => {
        const backend = createFakeBackend({
            GetTargetAtPoint: vi.fn(async (): Promise<DesktopActiveWindowInfo | null> => ({
                AppName: "WindowServer",
                ProcessName: "WindowServer",
                WindowTitle: "Desktop",
            })),
        });
        const { manager } = createManager({ Backend: backend });
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);
        const req = await manager.RequestControlLease({
            RequestId: "r-wall",
            SessionId: "call-wall",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActSupervised",
        });
        await manager.RespondToConsentRequest("r-wall", true, { ExpectedLeaseId: req.LeaseId });

        const res = await manager.ExecuteAction({ Kind: "click", X: 200, Y: 200, CoordinateSpace: "shared-display" });
        expect(res.Allowed).toBe(false);
        expect(res.Executed).toBe(false);
        expect(res.ErrorCode).toBe("ungrounded_desktop_target");
        expect(backend.Click).not.toHaveBeenCalled();
    });

    it("G1 macOS backend: passes -R x,y,w,h to screencapture when targeting a specific display", async () => {
        const calls: Array<{ cmd: string; args: readonly string[] }> = [];
        const macBackend = new MacOSDesktopInputBackend({
            SystemPreferencesHost: { IsTrustedAccessibilityClient: () => true },
            CommandRunner: {
                Run: vi.fn(async (cmd, args) => {
                    calls.push({ cmd, args });
                    return { ExitCode: 0, Stdout: "", Stderr: "" };
                }),
            },
            ReadFileBytes: vi.fn(async () => new Uint8Array([1, 2, 3])),
            UnlinkFile: vi.fn(async () => undefined),
        });

        await macBackend.CaptureScreenSnapshot({
            DisplayId: "2002",
            Bounds: { X: -1920, Y: -200, Width: 1920, Height: 1080, DisplayId: "2002" },
            ScaleFactor: 2,
        });
        expect(calls[0]?.cmd).toBe("screencapture");
        expect(calls[0]?.args).toContain("-R");
        expect(calls[0]?.args).toContain("-1920,-200,1920,1080");
    });

    it("G8 IPC router: strips/rejects caller-supplied ApprovedByUser on ControlExecuteAction", async () => {
        const { manager } = createManager();
        await manager.SetScreenShareActive(true);
        manager.SetSharedDisplayBounds(LEFT_DISPLAY.Bounds);
        const req = await manager.RequestControlLease({
            RequestId: "r-ipc",
            SessionId: "call-ipc",
            RequesterName: "Assistant",
            RequesterKind: "agent",
            RequestedLevel: "ActWithApproval",
        });
        await manager.RespondToConsentRequest("r-ipc", true, {
            ExpectedLeaseId: req.LeaseId,
            ApprovedLevel: "ActWithApproval",
        });

        const ipcMain = new FakeIpcMainHost();
        const router = RegisterDesktopIpcHandlers({
            IpcMain: ipcMain,
            ControlManager: manager,
            DesktopControlEnabled: true,
            DeepLinkRouter: { ProtocolScheme: "mj", RegisterHandler: vi.fn(), UnregisterHandler: vi.fn(), OnDeepLink: vi.fn(() => () => undefined) },
            AppShell: { MainWindow: null, GetAllWindows: () => [], Broadcast: vi.fn() },
            NotificationManager: { OnClicked: vi.fn(() => () => undefined) },
            UpdateAdapter: { Subscribe: vi.fn(() => () => undefined), OnStateChanged: vi.fn(() => () => undefined) },
            MiniBarController: { OnStateChanged: vi.fn(() => () => undefined) },
            MediaPermissionsManager: { OnDisplayPickerRequested: vi.fn(() => () => undefined), OnDisplayPickerDismissed: vi.fn(() => () => undefined) },
        } as unknown as Parameters<typeof RegisterDesktopIpcHandlers>[0]);
        try {
            const result = (await ipcMain.Invoke(DESKTOP_IPC_CHANNELS.ControlExecuteAction, {
                Kind: "click",
                X: 100,
                Y: 100,
                CoordinateSpace: "shared-display",
                ApprovedByUser: true,
            })) as Record<string, unknown>;
            expect(result["Allowed"]).toBe(false);
            expect(result["Executed"]).toBe(false);
        } finally {
            router.Dispose();
        }
    });
});
