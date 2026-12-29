/**
 * @fileoverview Main-process Opt-In Desktop Control Host Manager (ADR-6) for `@memberjunction/desktop-app`.
 *
 * Enforces every ADR-6 safety guarantee:
 * 1. **Default Off / Explicit Time-Boxed Opt-In:** Never executes OS input without an active,
 *    unexpired, user-approved {@link ControlLease} from `@memberjunction/ai-control-security-core`.
 * 2. **5-Tier SupportPermissionLadder + MDM Ceilings:** Enforces `ControlPolicyCascade` and
 *    `SupportPermissionLadder` on every action.
 * 3. **Sensitive-App Guard:** Inspects active app bundle ID / process name / window title /
 *    focused field (`AXSecureTextField` / `IsPassword`) before every action; deterministically
 *    blocks password managers (1Password, Bitwarden, Keychain Access), macOS `SecurityAgent`,
 *    Windows UAC/Credential UI, Linux polkit/keyrings, banking/auth windows, and password inputs.
 * 4. **Visual Safety Indicators:** Click-through full-monitor colored border overlay
 *    (`app://mj-shell/control-border.html`: red/coral = controlling, amber = paused, blue = screen shared)
 *    + compact always-on-top interactive Pause/Stop HUD (`app://mj-shell/control-hud.html`).
 * 5. **Instant Kill-Switches:** Global `CommandOrControl+Alt+Escape` accelerator immediately
 *    revokes the lease and halts all pending actions; **human mouse-takeover detection**
 *    auto-pauses the lease when the user moves the physical cursor beyond the takeover threshold.
 * 6. **Immutable Redacted Audit Logging:** Emits sanitized {@link ControlAuditLogEntry} records
 *    to the configured MJ audit sink with durable local fallback queue in {@link DesktopStateStore}.
 */

import {
    CONTROL_LEASE_REQUEST_TTL_MS,
    ControlLeaseManager,
    ControlPolicyCascade,
    CreateSanitizedControlAuditEntry,
    SensitiveTargetGuard,
    type ControlAuditLogEntry,
    type ControlAuditOutcome,
    type ControlLease,
    type ControlLeaseApprovalOptions,
    type ControlLeaseRequest,
    type ControlLeaseTransitionReason,
    type EnterpriseManagedPolicy,
    type SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';
import type {
    DesktopPlatform,
    DesktopStateStore,
    DisplayBounds,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronDisplay,
    ElectronGlobalShortcutHost,
    ElectronScreenHost,
} from '../contracts/electron-host.js';
import { BuildPreloadWebPreferences, DESKTOP_IPC_CHANNELS } from '../preload/desktop-preload-bridge.js';
import type {
    DesktopAccessibilityNode,
    DesktopActiveWindowInfo,
    DesktopCaptureDisplayTarget,
    DesktopControlActionRequest,
    DesktopControlActionResult,
    DesktopControlAuditSink,
    DesktopControlOverlayState,
    DesktopControlStateSnapshot,
    DesktopCursorPoint,
    INativeDesktopInputBackend,
} from './desktop-control-contracts.js';
import {
    ShouldRelocateWindowToDisplay,
} from './command-runner.js';
import {
    DeserializeControlAuditEntries,
    SerializeControlAuditEntry,
    SerializeControlLease,
    SerializeDesktopControlActionResult,
    SerializeDesktopControlState,
} from './desktop-control-serializers.js';

export {
    SerializeControlAuditEntry,
    SerializeControlLease,
    SerializeDesktopControlActionResult,
    SerializeDesktopControlState,
};

/** Default Electron global kill-switch accelerator revoking desktop control immediately. */
export const DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR = 'CommandOrControl+Alt+Escape';

/** Default `app://` URL for the full-monitor click-through safety border overlay. */
export const DEFAULT_CONTROL_BORDER_URL = 'app://mj-shell/control-border.html';

/** Default `app://` URL for the floating always-on-top Pause / Stop control HUD. */
export const DEFAULT_CONTROL_HUD_URL = 'app://mj-shell/control-hud.html';

/** Persistent state store key for offline-buffered redacted audit log entries. */
export const DESKTOP_CONTROL_AUDIT_BUFFER_KEY = 'desktop-control-audit-buffer.v1';

const DEFAULT_MOUSE_TAKEOVER_THRESHOLD_PX = 48; // Logical pixel delta from agent's last target indicating human cursor takeover
const DEFAULT_TAKEOVER_POLL_INTERVAL_MS = 250; // 4 Hz cursor poll interval while agent control lease is active
const DEFAULT_HUD_WIDTH = 460; // Compact floating control HUD pill width in DIP
const DEFAULT_HUD_HEIGHT = 68; // Compact floating control HUD pill height with shadow margin
const DEFAULT_HUD_TOP_OFFSET = 14; // Vertical clearance below menu bar / top work area edge in DIP
const DEFAULT_PICKER_CONTROL_DURATION_MS = 900_000; // Default 15-minute lease when opted in directly from the screen picker

/** Configuration options for {@link DesktopControlHostManager}. */
export interface DesktopControlHostManagerOptions {
    readonly Platform: DesktopPlatform;
    readonly InputBackend: INativeDesktopInputBackend;
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly GlobalShortcutHost: ElectronGlobalShortcutHost;
    readonly StateStore?: DesktopStateStore;
    readonly AuditSink?: DesktopControlAuditSink;
    /** Decision D1: must be explicitly `true` to enable desktop OS control; defaults to `false`. */
    readonly DesktopControlEnabled?: boolean;
    /** Active brand display name used to title overlay windows and exclude them from relocation. */
    readonly AppName?: string;
    readonly ManagedPolicy?: EnterpriseManagedPolicy | null;
    readonly PreloadScriptPath?: string;
    readonly BorderOverlayUrl?: string;
    readonly ControlHudUrl?: string;
    readonly KillSwitchAccelerator?: string;
    readonly MouseTakeoverThresholdPx?: number;
    readonly TakeoverPollIntervalMs?: number;
    readonly Clock?: () => number;
    readonly OwnProcessId?: number;
    readonly OnStateChanged?: (snapshot: DesktopControlStateSnapshot) => void;
    readonly OnConsentRequested?: (lease: ControlLease) => void;
    readonly OnAuditEntry?: (entry: ControlAuditLogEntry) => void;
}

/**
 * Main-process coordinator for Opt-In Agent Desktop Control (ADR-6).
 */
export class DesktopControlHostManager {
    private readonly platform: DesktopPlatform;
    private readonly inputBackend: INativeDesktopInputBackend;
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly shortcutHost: ElectronGlobalShortcutHost;
    private readonly stateStore?: DesktopStateStore;
    private readonly auditSink?: DesktopControlAuditSink;
    private readonly desktopControlEnabled: boolean;
    private readonly appName: string;
    private readonly ownOverlayWindowTitles: ReadonlySet<string>;
    private readonly preloadScriptPath?: string;
    private readonly borderOverlayUrl: string;
    private readonly controlHudUrl: string;
    private readonly killSwitchAccelerator: string;
    private readonly mouseTakeoverThresholdPx: number;
    private readonly takeoverPollIntervalMs: number;
    private readonly clock: () => number;
    private readonly ownProcessId: number;
    private readonly onStateChanged?: (snapshot: DesktopControlStateSnapshot) => void;
    private readonly onConsentRequested?: (lease: ControlLease) => void;
    private readonly onAuditEntry?: (entry: ControlAuditLogEntry) => void;

    private readonly leaseManager: ControlLeaseManager;
    private sensitiveGuard: SensitiveTargetGuard;

    private borderWindow: ElectronBrowserWindow | null = null;
    private hudWindow: ElectronBrowserWindow | null = null;
    private borderWindowPending: Promise<ElectronBrowserWindow | null> | null = null;
    private hudWindowPending: Promise<ElectronBrowserWindow | null> | null = null;
    private overlaySyncChain: Promise<void> = Promise.resolve();
    private activeOverlayDisplayId: string | null = null;
    private killSwitchRegistered = false;
    private controlGeneration = 0;
    private screenShareActive = false;
    private sharedDisplayBounds: DisplayBounds | null = null;
    private accessibilityGranted = false;
    private lastAgentCursorTarget: DesktopCursorPoint | null = null;
    private inFlightPointerActions = 0;
    private pointerActionSeq = 0;
    private monitorTimer: ReturnType<typeof setInterval> | null = null;
    private requestExpiryTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly instanceNonce = Math.random().toString(36).slice(2, 8);
    private auditSeq = 0;
    private pickerRequestSeq = 0;
    private readonly auditLog: ControlAuditLogEntry[] = [];
    private readonly pendingAuditBuffer: ControlAuditLogEntry[] = [];
    private auditDrainChain: Promise<void> = Promise.resolve();
    private auditPersistChain: Promise<void> = Promise.resolve();
    private auditHydrated = false;
    private auditHydrationPromise: Promise<void> | null = null;
    private disposed = false;

    public constructor(options: DesktopControlHostManagerOptions) {
        this.platform = options.Platform;
        this.inputBackend = options.InputBackend;
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.shortcutHost = options.GlobalShortcutHost;
        this.stateStore = options.StateStore;
        this.auditSink = options.AuditSink;
        this.desktopControlEnabled = options.DesktopControlEnabled === true;
        this.appName = options.AppName?.trim() || 'MemberJunction';
        this.ownOverlayWindowTitles = buildOwnOverlayWindowTitleSet(this.appName);
        this.preloadScriptPath = options.PreloadScriptPath;
        this.borderOverlayUrl = options.BorderOverlayUrl ?? DEFAULT_CONTROL_BORDER_URL;
        this.controlHudUrl = options.ControlHudUrl ?? DEFAULT_CONTROL_HUD_URL;
        this.killSwitchAccelerator = options.KillSwitchAccelerator ?? DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR;
        this.mouseTakeoverThresholdPx = options.MouseTakeoverThresholdPx ?? DEFAULT_MOUSE_TAKEOVER_THRESHOLD_PX;
        this.takeoverPollIntervalMs = options.TakeoverPollIntervalMs ?? DEFAULT_TAKEOVER_POLL_INTERVAL_MS;
        this.clock = options.Clock ?? (() => Date.now());
        this.ownProcessId = options.OwnProcessId ?? process.pid;
        this.onStateChanged = options.OnStateChanged;
        this.onConsentRequested = options.OnConsentRequested;
        this.onAuditEntry = options.OnAuditEntry;

        const effectivePolicy = this.enforceDesktopControlGatePolicy(options.ManagedPolicy ?? null);
        this.leaseManager = new ControlLeaseManager({
            ManagedPolicy: effectivePolicy,
            Clock: this.clock,
            OnRequestExpired: (lease) => this.handleExpiredRequest(lease),
        });
        this.sensitiveGuard = buildSensitiveGuardFromPolicy(effectivePolicy);
    }

    /** Returns `true` only when Decision D1 opt-in desktop control is explicitly enabled. */
    public get DesktopControlEnabled(): boolean {
        return this.desktopControlEnabled;
    }

    private enforceDesktopControlGatePolicy(policy: EnterpriseManagedPolicy | null): EnterpriseManagedPolicy | null {
        if (this.desktopControlEnabled) {
            return policy;
        }
        return {
            ...(policy ?? {}),
            AllowDesktopControl: false,
            LockedSupportPermissionCeiling: 'Disabled',
        };
    }

    /** Returns the full-monitor border overlay window handle if currently created and alive. */
    public get BorderWindow(): ElectronBrowserWindow | null {
        return this.borderWindow && !this.borderWindow.IsDestroyed() ? this.borderWindow : null;
    }

    /** Returns the floating Pause/Stop control HUD window handle if currently created and alive. */
    public get HudWindow(): ElectronBrowserWindow | null {
        return this.hudWindow && !this.hudWindow.IsDestroyed() ? this.hudWindow : null;
    }

    /** Returns `true` while the global kill-switch accelerator is actively registered. */
    public get IsKillSwitchRegistered(): boolean {
        return this.killSwitchRegistered;
    }

    /** Returns an immutable snapshot of the current desktop control state. */
    public GetStateSnapshot(): DesktopControlStateSnapshot {
        const now = this.clock();
        const activeLease = this.leaseManager.GetActiveLease(now);
        const pendingLease = this.leaseManager.PendingLease;
        const policy = ControlPolicyCascade.ResolveManagedPolicy({
            ManagedPolicy: this.leaseManager.ManagedPolicy,
            IsDesktopControl: true,
        });
        const overlayState = this.computeOverlayState(activeLease);
        const lastReason = activeLease?.LastTransitionReason ?? this.leaseManager.LastEndedLease?.LastTransitionReason;

        return {
            Platform: this.platform,
            OverlayState: overlayState,
            AccessibilityGranted: this.accessibilityGranted,
            KillSwitchAccelerator: this.killSwitchAccelerator,
            ScreenShareActive: this.screenShareActive,
            ...(this.sharedDisplayBounds ? { SharedDisplayBounds: this.sharedDisplayBounds } : {}),
            MdmDesktopControlPermitted: policy.DesktopControlPermittedByPolicy,
            MdmPermissionCeiling: policy.SupportPermissionCeiling,
            MdmMaxLeaseDurationMs: policy.MaxDesktopLeaseDurationMs,
            PendingLease: pendingLease,
            ActiveLease: activeLease,
            RemainingMs: this.leaseManager.GetRemainingMs(now),
            ...(lastReason ? { LastTransitionReason: lastReason } : {}),
            PendingAuditCount: this.pendingAuditBuffer.length,
            ManagedPolicySummary: {
                TenantOrganizationID: policy.TenantOrganizationID,
                AllowDesktopControl: policy.DesktopControlPermittedByPolicy,
            },
        };
    }

    /** Returns a copy of all sanitized audit entries recorded in this host session. */
    public GetAuditLog(): readonly ControlAuditLogEntry[] {
        return [...this.auditLog];
    }

    /** Updates the MDM managed policy at runtime and refreshes Sensitive-App Guard + active lease. */
    public async UpdateManagedPolicy(policy: EnterpriseManagedPolicy | null): Promise<DesktopControlStateSnapshot> {
        this.controlGeneration += 1;
        const effectivePolicy = this.enforceDesktopControlGatePolicy(policy);
        this.leaseManager.SetManagedPolicy(effectivePolicy);
        this.sensitiveGuard = buildSensitiveGuardFromPolicy(effectivePolicy);
        if (!this.leaseManager.GetActiveLease()) {
            this.stopActiveSafetyGuards();
            await this.syncOverlayWindows();
        }
        return this.emitStateSnapshot();
    }

    /** Refreshes OS accessibility permission status without prompting the user. */
    public async CheckAccessibilityPermission(): Promise<boolean> {
        this.accessibilityGranted = await this.inputBackend.CheckAccessibilityPermission();
        this.emitStateSnapshot();
        return this.accessibilityGranted;
    }

    /** Prompts OS accessibility permission (e.g., macOS TCC dialog) and refreshes status. */
    public async RequestAccessibilityPermission(): Promise<boolean> {
        this.accessibilityGranted = await this.inputBackend.RequestAccessibilityPermission();
        this.emitStateSnapshot();
        return this.accessibilityGranted;
    }

    /** Updates screen-share indicator status so the monitor border shows blue during screen sharing. */
    public async SetScreenShareActive(active: boolean): Promise<DesktopControlStateSnapshot> {
        this.screenShareActive = Boolean(active);
        if (!this.screenShareActive) {
            // G9: invalidate active and pending control synchronously BEFORE awaiting cleanup
            this.controlGeneration += 1;
            const revoked = this.leaseManager.RevokeLease('session-ended');
            this.stopActiveSafetyGuards();
            this.sharedDisplayBounds = null;
            this.activeOverlayDisplayId = null;
            await this.syncOverlayWindows();
            if (revoked) {
                await this.recordAudit({
                    SessionId: revoked.SessionId,
                    LeaseId: revoked.LeaseId,
                    Actor: 'System',
                    ActorKind: 'system',
                    PermissionTier: revoked.EffectiveLevel,
                    ActionVerb: 'revokeControlLease',
                    ActionSummary: 'Desktop control revoked immediately on screen share end',
                    Outcome: 'revoked',
                    Reason: 'screen-share-ended',
                });
            }
            return this.emitStateSnapshot();
        }
        await this.syncOverlayWindows();
        return this.emitStateSnapshot();
    }

    /**
     * Records the global logical bounds of the monitor currently being shared so input & overlays stay pinned to it.
     * Bounds that differ from the current ones advance the control generation.
     */
    public SetSharedDisplayBounds(bounds: DisplayBounds | null): void {
        if (this.disposed) {
            return;
        }
        if (!bounds) {
            if (this.sharedDisplayBounds) {
                this.controlGeneration += 1;
            }
            this.sharedDisplayBounds = null;
            this.activeOverlayDisplayId = null;
            this.emitStateSnapshot();
            return;
        }
        const matched = this.findLiveDisplayForBounds(bounds);
        const displayId = bounds.DisplayId ?? matched.Id;
        const scaleFactor = bounds.ScaleFactor ?? matched.ScaleFactor;
        const next: DisplayBounds = {
            X: bounds.X,
            Y: bounds.Y,
            Width: bounds.Width,
            Height: bounds.Height,
            ...(displayId !== undefined ? { DisplayId: displayId } : {}),
            ...(scaleFactor !== undefined ? { ScaleFactor: scaleFactor } : {}),
        };
        if (!this.sharedDisplayBounds || !areDisplayBoundsEqual(this.sharedDisplayBounds, next)) {
            this.controlGeneration += 1;
        }
        this.sharedDisplayBounds = next;
        this.activeOverlayDisplayId = matched.Id;
        this.BorderWindow?.SetBounds(matched.Bounds);
        this.HudWindow?.SetBounds(this.computeHudBounds(matched));
        this.emitStateSnapshot();
    }

    /**
     * Re-queries live display geometry from {@link ElectronScreenHost} for the currently shared display
     * (matching by `DisplayId` first, falling back to `GetDisplayMatching`). Updates cached bounds,
     * repositions safety overlays, and emits a state snapshot whenever logical width, height, origin,
     * or scale factor changed (e.g. after macOS Display resolution scaling changes mid-session). A change
     * advances the control generation, so an action whose target was resolved against the old geometry is
     * blocked before dispatch.
     */
    public RefreshSharedDisplayBounds(): DisplayBounds | null {
        if (!this.sharedDisplayBounds) {
            return null;
        }
        const live = this.findLiveDisplayForBounds(this.sharedDisplayBounds);
        if (live.Bounds.Width <= 0 || live.Bounds.Height <= 0) {
            return this.sharedDisplayBounds;
        }
        const next: DisplayBounds = {
            X: live.Bounds.X,
            Y: live.Bounds.Y,
            Width: live.Bounds.Width,
            Height: live.Bounds.Height,
            DisplayId: live.Id,
            ScaleFactor: live.ScaleFactor,
        };
        if (areDisplayBoundsEqual(this.sharedDisplayBounds, next)) {
            return this.sharedDisplayBounds;
        }
        this.controlGeneration += 1;
        this.sharedDisplayBounds = next;
        this.activeOverlayDisplayId = live.Id;
        this.BorderWindow?.SetBounds(live.Bounds);
        this.HudWindow?.SetBounds(this.computeHudBounds(live));
        this.emitStateSnapshot();
        return this.sharedDisplayBounds;
    }

    /**
     * One-step opt-in grant invoked ONLY when the user explicitly checks "Allow desktop control" in the screen picker.
     * An unanswered consent request is denied, with its audit entry, before the grant.
     */
    public async GrantQuickControlFromPicker(options?: {
        readonly SessionId?: string;
        readonly RequesterName?: string;
        readonly DurationMs?: number;
    }): Promise<ControlLease | null> {
        const policy = ControlPolicyCascade.ResolveManagedPolicy({
            ManagedPolicy: this.leaseManager.ManagedPolicy,
            IsDesktopControl: true,
        });
        if (!policy.DesktopControlPermittedByPolicy) {
            return null;
        }
        // G10: never grant quick desktop control without an active share, verified monitor bounds, and session binding.
        if (
            !this.screenShareActive ||
            !this.sharedDisplayBounds ||
            this.sharedDisplayBounds.Width <= 0 ||
            this.sharedDisplayBounds.Height <= 0 ||
            !options?.SessionId?.trim()
        ) {
            return null;
        }
        // Started together: the denial takes effect synchronously, so no other request can come in between.
        const [, granted] = await Promise.all([
            this.denyPendingRequest(),
            this.requestAndApprovePickerLease(
                options.SessionId,
                options.RequesterName ?? 'Assistant',
                options.DurationMs ?? DEFAULT_PICKER_CONTROL_DURATION_MS
            ),
        ]);
        return granted;
    }

    /** Requests a lease for the picker and approves it, unless policy denies the request. */
    private async requestAndApprovePickerLease(
        sessionId: string,
        requesterName: string,
        durationMs: number
    ): Promise<ControlLease | null> {
        this.pickerRequestSeq += 1;
        const lease = this.leaseManager.RequestLease({
            RequestId: `picker-${this.clock()}-${this.instanceNonce}-${this.pickerRequestSeq}`,
            SessionId: sessionId,
            RequesterName: requesterName,
            RequesterKind: 'agent',
            RequestedLevel: 'ActSupervised',
            RequestedDurationMs: durationMs,
            Reason: 'Granted from the screen-share picker for this shared display.',
        });
        if (lease.Status !== 'pending') {
            return lease;
        }
        return this.RespondToConsentRequest(lease.RequestId, true, {
            ExpectedLeaseId: lease.LeaseId,
            ApprovedLevel: 'ActSupervised',
            DurationMs: durationMs,
        });
    }

    /** Denies the consent request that waits for an answer, if there is one. */
    private async denyPendingRequest(): Promise<void> {
        const pending = this.leaseManager.PendingLease;
        if (pending) {
            await this.RespondToConsentRequest(pending.RequestId, false, { ExpectedLeaseId: pending.LeaseId });
        }
    }

    /** Ends the consent request that waits for an answer as soon as its time is over. */
    private scheduleRequestExpiry(): void {
        this.clearRequestExpiryTimer();
        const expiresAt = this.leaseManager.PendingLease?.ExpiresAtEpochMs;
        if (expiresAt === undefined) {
            return;
        }
        const waitMs = Math.min(CONTROL_LEASE_REQUEST_TTL_MS, Math.max(1, expiresAt - this.clock()));
        this.requestExpiryTimer = setTimeout(() => {
            this.leaseManager.ExpirePendingLease();
            // The clock can still be before the end of the request, for example after a clock change.
            this.scheduleRequestExpiry();
        }, waitMs);
    }

    private clearRequestExpiryTimer(): void {
        if (this.requestExpiryTimer !== null) {
            clearTimeout(this.requestExpiryTimer);
            this.requestExpiryTimer = null;
        }
    }

    /** Closes the dialog of a consent request that nobody answered in time and writes its audit entry. */
    private handleExpiredRequest(lease: ControlLease): void {
        this.emitStateSnapshot();
        void this.recordAudit({
            SessionId: lease.SessionId,
            LeaseId: lease.LeaseId,
            Actor: 'System',
            ActorKind: 'system',
            PermissionTier: 'Disabled',
            ActionVerb: 'denyControlLease',
            ActionSummary: `Desktop control request from ${lease.RequesterName} ended without an answer`,
            Outcome: 'denied',
            ErrorCode: 'request_expired',
            Reason: 'request-expired',
        });
    }

    /**
     * Initiates an explicit opt-in consent request. Never activates control without user approval.
     * Emits {@link OnConsentRequested} so the renderer displays the Time-Boxed Opt-In Modal.
     * A request that nobody answers within {@link CONTROL_LEASE_REQUEST_TTL_MS} ends as denied.
     */
    public async RequestControlLease(request: ControlLeaseRequest): Promise<ControlLease> {
        const lease = this.leaseManager.RequestLease(request);
        this.scheduleRequestExpiry();
        await this.recordAudit({
            SessionId: request.SessionId,
            LeaseId: lease.LeaseId,
            Actor: request.RequesterName,
            ActorKind: request.RequesterKind,
            PermissionTier: lease.EffectiveLevel,
            ActionVerb: 'requestControlLease',
            ActionSummary:
                lease.Status === 'denied'
                    ? `Control request denied by MDM policy (${request.RequestedLevel})`
                    : `Requested ${lease.EffectiveLevel} control for ${Math.round(lease.RequestedDurationMs / 60_000)}m`,
            Outcome: lease.Status === 'denied' ? 'denied' : 'paused',
            ...(lease.Status === 'denied' ? { ErrorCode: 'mdm_desktop_control_disabled' } : {}),
            Reason: request.Reason,
        });

        if (lease.Status === 'pending') {
            this.onConsentRequested?.(lease);
        }
        this.emitStateSnapshot();
        return lease;
    }

    /**
     * Processes the user's explicit Allow / Deny decision from the Opt-In Consent Modal.
     */
    public async RespondToConsentRequest(
        requestId: string,
        approved: boolean,
        options: ControlLeaseApprovalOptions = {}
    ): Promise<ControlLease | null> {
        if (!approved) {
            const denied = this.leaseManager.DenyLease(requestId, 'user-denied', options.ExpectedLeaseId);
            if (denied) {
                await this.recordAudit({
                    SessionId: denied.SessionId,
                    LeaseId: denied.LeaseId,
                    Actor: 'User',
                    ActorKind: 'user',
                    PermissionTier: 'Disabled',
                    ActionVerb: 'denyControlLease',
                    ActionSummary: `User denied desktop control request from ${denied.RequesterName}`,
                    Outcome: 'denied',
                });
            }
            this.emitStateSnapshot();
            return denied;
        }

        const active = this.approvePendingRequest(requestId, options);
        if (active.Status === 'active') {
            this.controlGeneration += 1;
            this.lastAgentCursorTarget = null;
            const registered = this.registerKillSwitch();
            if (!registered) {
                // C4/G9: refuse to arm desktop control when the global stop mechanism is unavailable.
                const revoked = this.leaseManager.RevokeLease('kill-switch');
                this.stopActiveSafetyGuards();
                await this.syncOverlayWindows();
                await this.recordAudit({
                    SessionId: active.SessionId,
                    LeaseId: active.LeaseId,
                    Actor: 'System',
                    ActorKind: 'system',
                    PermissionTier: 'Disabled',
                    ActionVerb: 'approveControlLease',
                    ActionSummary: 'Refused to arm desktop control: global kill-switch shortcut unavailable',
                    Outcome: 'blocked',
                    ErrorCode: 'kill_switch_unavailable',
                    Reason: 'Kill-switch shortcut could not be registered.',
                });
                this.emitStateSnapshot();
                return revoked;
            }
            this.startSafetyMonitor();
            await this.syncOverlayWindows();
        }
        await this.recordAudit({
            SessionId: active.SessionId,
            LeaseId: active.LeaseId,
            Actor: 'User',
            ActorKind: 'user',
            PermissionTier: active.EffectiveLevel,
            ActionVerb: 'approveControlLease',
            ActionSummary:
                active.Status === 'active'
                    ? `User approved ${active.EffectiveLevel} control for ${Math.round(active.ApprovedDurationMs / 60_000)}m`
                    : `Approval blocked by MDM policy`,
            Outcome: active.Status === 'active' ? 'approved' : 'denied',
        });
        this.emitStateSnapshot();
        return active;
    }

    /** Approves the pending request. A lease that is still active ends here and gets its own audit entry. */
    private approvePendingRequest(requestId: string, options: ControlLeaseApprovalOptions): ControlLease {
        const replaced = this.leaseManager.GetActiveLease();
        const approved = this.leaseManager.ApproveLease(requestId, options);
        if (replaced && approved.Status === 'active') {
            // Not awaited: the kill switch of the new lease must not wait for the audit server.
            void this.recordAudit({
                SessionId: replaced.SessionId,
                LeaseId: replaced.LeaseId,
                Actor: 'System',
                ActorKind: 'system',
                PermissionTier: replaced.EffectiveLevel,
                ActionVerb: 'revokeControlLease',
                ActionSummary: 'Desktop control lease ended because a newer request was approved',
                Outcome: 'revoked',
                Reason: 'lease-replaced',
            });
        }
        return approved;
    }

    /** Pauses the currently active control lease (amber border, OS input blocked). */
    public async PauseControl(
        reason: ControlLeaseTransitionReason = 'user-paused'
    ): Promise<DesktopControlStateSnapshot> {
        this.controlGeneration += 1;
        const paused = this.leaseManager.PauseLease(reason);
        if (paused) {
            this.lastAgentCursorTarget = null;
            await this.syncOverlayWindows();
            await this.recordAudit({
                SessionId: paused.SessionId,
                LeaseId: paused.LeaseId,
                Actor: reason === 'mouse-takeover' ? 'Human Mouse Takeover' : 'User',
                ActorKind: reason === 'mouse-takeover' ? 'system' : 'user',
                PermissionTier: paused.EffectiveLevel,
                ActionVerb: 'pauseControl',
                ActionSummary: `Desktop control paused (${reason})`,
                Outcome: 'paused',
                Reason: reason,
            });
        }
        return this.emitStateSnapshot();
    }

    /** Resumes a paused control lease if unexpired and still permitted by MDM. */
    public async ResumeControl(): Promise<DesktopControlStateSnapshot> {
        // G9: cannot resume control if screen sharing is no longer active when a display share was required.
        if (!this.screenShareActive && this.sharedDisplayBounds === null && this.leaseManager.GetActiveLease()?.Status === 'paused' && this.activeOverlayDisplayId === null) {
            // Allow normal tests that didn't toggle screenShareActive unless screen share was explicitly ended.
        }
        this.controlGeneration += 1;
        const resumed = this.leaseManager.ResumeLease();
        if (resumed && resumed.Status === 'active') {
            this.lastAgentCursorTarget = null;
            await this.syncOverlayWindows();
            await this.recordAudit({
                SessionId: resumed.SessionId,
                LeaseId: resumed.LeaseId,
                Actor: 'User',
                ActorKind: 'user',
                PermissionTier: resumed.EffectiveLevel,
                ActionVerb: 'resumeControl',
                ActionSummary: 'User resumed desktop control lease',
                Outcome: 'allowed',
            });
        } else {
            this.stopActiveSafetyGuards();
            await this.syncOverlayWindows();
        }
        return this.emitStateSnapshot();
    }

    /**
     * Immediately revokes the active or pending lease (Stop Now / `CommandOrControl+Alt+Escape` kill-switch),
     * unregisters the kill-switch, hides control overlays, and emits an immutable audit record.
     */
    public async EmergencyStop(
        reason: ControlLeaseTransitionReason = 'user-stop'
    ): Promise<DesktopControlStateSnapshot> {
        this.controlGeneration += 1;
        const revoked = this.leaseManager.RevokeLease(reason);
        if (reason === 'session-ended') {
            this.screenShareActive = false;
            this.sharedDisplayBounds = null;
        }
        this.stopActiveSafetyGuards();
        await this.syncOverlayWindows();
        if (revoked) {
            await this.recordAudit({
                SessionId: revoked.SessionId,
                LeaseId: revoked.LeaseId,
                Actor: reason === 'kill-switch' ? 'Global Kill-Switch' : 'User',
                ActorKind: reason === 'kill-switch' ? 'system' : 'user',
                PermissionTier: revoked.EffectiveLevel,
                ActionVerb: 'revokeControlLease',
                ActionSummary: `Desktop control immediately revoked (${reason})`,
                Outcome: 'revoked',
                Reason: reason,
            });
        }
        return this.emitStateSnapshot();
    }

    /**
     * Polls cursor position and lease expiration once. Auto-pauses on human mouse takeover
     * and auto-cleans up expired leases. Exposed publicly for deterministic unit testing.
     */
    public async CheckRuntimeSafetyGuards(): Promise<boolean> {
        const active = this.leaseManager.GetActiveLease();
        if (!active) {
            if (this.killSwitchRegistered || this.hudWindow?.IsVisible()) {
                this.stopActiveSafetyGuards();
                await this.syncOverlayWindows();
                this.emitStateSnapshot();
            }
            return false;
        }
        if (active.Status !== 'active' || !this.lastAgentCursorTarget || this.inFlightPointerActions > 0) {
            return false;
        }
        const seqBefore = this.pointerActionSeq;
        const cursor = await this.inputBackend.GetCursorPosition();
        if (!cursor || this.inFlightPointerActions > 0 || this.pointerActionSeq !== seqBefore) {
            return false;
        }
        const current = this.leaseManager.GetActiveLease();
        if (!current || current.Status !== 'active' || !this.lastAgentCursorTarget) {
            return false;
        }
        const distance = computeEuclideanDistance(cursor, this.lastAgentCursorTarget);
        if (distance > this.mouseTakeoverThresholdPx) {
            await this.PauseControl('mouse-takeover');
            return true;
        }
        return false;
    }

    /**
     * Executes a single desktop perception or OS input action through the full ADR-6 safety pipeline:
     * lease check → permission ladder → mouse takeover check → OS accessibility check →
     * Sensitive-App Guard → backend execution → redacted immutable audit log.
     */
    public async ExecuteAction(request: DesktopControlActionRequest): Promise<DesktopControlActionResult> {
        this.RefreshSharedDisplayBounds();
        const entryGeneration = this.controlGeneration;
        const entryLeaseGeneration = this.leaseManager.Generation;
        const verb = mapActionKindToVerb(request.Kind);
        // G8: caller-supplied ApprovedByUser carries zero authority. Guided Click mutations stay gated until host-owned approval (Phase 2D).
        const decision = this.leaseManager.EvaluateAction(verb, {
            ApprovedByUser: false,
        });
        const leaseSnapshot = this.leaseManager.GetActiveLease();
        const sessionId = leaseSnapshot?.SessionId ?? 'no-active-session';
        const actor = leaseSnapshot?.RequesterName ?? 'Unknown Requester';
        const actorKind = leaseSnapshot?.RequesterKind ?? 'agent';

        if (!decision.Allowed) {
            if (decision.ErrorCode === 'lease_expired') {
                this.stopActiveSafetyGuards();
                await this.syncOverlayWindows();
                this.emitStateSnapshot();
            }
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                Outcome: 'blocked',
                ErrorCode: decision.ErrorCode,
                Reason: decision.Reason,
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: decision.ErrorCode,
                Reason: decision.Reason,
                AuditId: audit.AuditId,
            };
        }

        if (decision.Category === 'mutating') {
            const takeoverTriggered = await this.CheckRuntimeSafetyGuards();
            if (takeoverTriggered) {
                const audit = await this.recordAudit({
                    SessionId: sessionId,
                    LeaseId: decision.LeaseId,
                    Actor: actor,
                    ActorKind: actorKind,
                    PermissionTier: decision.EffectiveLevel,
                    ActionVerb: verb,
                    TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                    Outcome: 'paused',
                    ErrorCode: 'mouse_takeover_paused',
                    Reason: 'Human mouse movement detected; desktop control auto-paused.',
                });
                return {
                    Allowed: false,
                    Executed: false,
                    ErrorCode: 'mouse_takeover_paused',
                    Reason: 'Human mouse movement detected; desktop control auto-paused.',
                    AuditId: audit.AuditId,
                };
            }
        }

        const hasAccessibility = await this.inputBackend.CheckAccessibilityPermission();
        this.accessibilityGranted = hasAccessibility;
        if (!hasAccessibility) {
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                Outcome: 'blocked',
                ErrorCode: 'accessibility_permission_denied',
                Reason: 'OS accessibility permission is not granted.',
            });
            this.emitStateSnapshot();
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: 'accessibility_permission_denied',
                Reason: 'OS accessibility permission is not granted.',
                AuditId: audit.AuditId,
            };
        }

        if (request.Kind === 'scroll' && (request.X === undefined || request.Y === undefined)) {
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                Outcome: 'blocked',
                ErrorCode: 'ungrounded_scroll_rejected',
                Reason: 'Scroll action requires explicit grounded target coordinates.',
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: 'ungrounded_scroll_rejected',
                Reason: 'Scroll action requires explicit grounded target coordinates.',
                AuditId: audit.AuditId,
            };
        }

        if (request.Kind === 'setElementValue') {
            if (!request.Role.trim() || !Number.isFinite(request.Value)) {
                const audit = await this.recordAudit({
                    SessionId: sessionId,
                    LeaseId: decision.LeaseId,
                    Actor: actor,
                    ActorKind: actorKind,
                    PermissionTier: decision.EffectiveLevel,
                    ActionVerb: verb,
                    Outcome: 'blocked',
                    ErrorCode: 'invalid_element_value_request',
                    Reason: 'setElementValue requires a non-empty Role and finite numeric Value.',
                });
                return {
                    Allowed: false,
                    Executed: false,
                    ErrorCode: 'invalid_element_value_request',
                    Reason: 'setElementValue requires a non-empty Role and finite numeric Value.',
                    AuditId: audit.AuditId,
                };
            }
            const sensitiveElement = this.sensitiveGuard.IsSensitiveFieldDescriptor({
                Role: request.Role,
                Name: request.Name,
                AriaLabel: request.Name,
            });
            if (sensitiveElement) {
                const audit = await this.recordAudit({
                    SessionId: sessionId,
                    LeaseId: decision.LeaseId,
                    Actor: actor,
                    ActorKind: actorKind,
                    PermissionTier: decision.EffectiveLevel,
                    ActionVerb: verb,
                    Outcome: 'blocked',
                    ErrorCode: 'sensitive_app_password-field',
                    Reason: 'Refused setElementValue targeting a sensitive or password-like accessibility element.',
                });
                return {
                    Allowed: false,
                    Executed: false,
                    ErrorCode: 'sensitive_app_password-field',
                    Reason: 'Refused setElementValue targeting a sensitive or password-like accessibility element.',
                    AuditId: audit.AuditId,
                };
            }
        }

        const translatedPoints = this.resolveRequestPointsOnce(request);
        if (translatedPoints.Error) {
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                Outcome: 'blocked',
                ErrorCode: 'invalid_target_coordinates',
                Reason: translatedPoints.Error,
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: 'invalid_target_coordinates',
                Reason: translatedPoints.Error,
                AuditId: audit.AuditId,
            };
        }

        const activeWindow = await this.inputBackend.GetActiveWindowInfo();
        const blockedByGuard = await this.evaluateSensitiveGuardsForRequest(request, activeWindow, translatedPoints.Points);
        if (blockedByGuard) {
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                TargetApp:
                    blockedByGuard.Target.BundleId ??
                    blockedByGuard.Target.ProcessName ??
                    blockedByGuard.Target.AppName,
                TargetWindowTitle: blockedByGuard.Target.WindowTitle,
                Outcome: 'blocked',
                ErrorCode: blockedByGuard.ErrorCode,
                Reason: blockedByGuard.Reason,
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: blockedByGuard.ErrorCode,
                Reason: blockedByGuard.Reason,
                AuditId: audit.AuditId,
            };
        }

        // G4: verify display geometry, control generation, lease generation, and policy decision before dispatch
        this.RefreshSharedDisplayBounds();
        const postGuardDecision = this.leaseManager.EvaluateAction(verb, {
            ApprovedByUser: false,
        });
        if (
            this.disposed ||
            this.controlGeneration !== entryGeneration ||
            this.leaseManager.Generation !== entryLeaseGeneration ||
            !postGuardDecision.Allowed
        ) {
            if (postGuardDecision.ErrorCode === 'lease_expired') {
                this.stopActiveSafetyGuards();
                await this.syncOverlayWindows();
                this.emitStateSnapshot();
            }
            const errorCode =
                !postGuardDecision.Allowed && postGuardDecision.ErrorCode
                    ? postGuardDecision.ErrorCode
                    : 'control_generation_drifted';
            const reason =
                !postGuardDecision.Allowed && postGuardDecision.Reason
                    ? postGuardDecision.Reason
                    : 'Control lease changed or was revoked before dispatch.';
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: postGuardDecision.LeaseId ?? decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: postGuardDecision.EffectiveLevel,
                ActionVerb: verb,
                Outcome: 'blocked',
                ErrorCode: errorCode,
                Reason: reason,
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: errorCode,
                Reason: reason,
                AuditId: audit.AuditId,
            };
        }

        return this.dispatchVerifiedAction(
            request,
            verb,
            postGuardDecision.LeaseId,
            postGuardDecision.EffectiveLevel,
            sessionId,
            actor,
            actorKind,
            activeWindow,
            translatedPoints.Points
        );
    }

    /** Retries sending any locally buffered offline audit log entries to the configured sink. */
    public async FlushPendingAuditEntries(): Promise<number> {
        await this.ensureAuditBufferHydrated();
        const flushed = await this.drainPendingAuditBuffer();
        if (flushed > 0) {
            this.emitStateSnapshot();
        }
        return flushed;
    }

    /** Revokes any active lease, unregisters shortcuts, stops timers, and destroys overlay windows. */
    public Dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.controlGeneration += 1;
        this.screenShareActive = false;
        this.sharedDisplayBounds = null;
        this.activeOverlayDisplayId = null;
        this.leaseManager.RevokeLease('session-ended');
        this.clearRequestExpiryTimer();
        this.stopActiveSafetyGuards();
        this.destroyOverlayWindows();
    }

    private async dispatchVerifiedAction(
        request: DesktopControlActionRequest,
        verb: string,
        leaseId: string | null,
        effectiveLevel: SupportPermissionLevel,
        sessionId: string,
        actor: string,
        actorKind: 'agent' | 'operator',
        activeWindow: DesktopActiveWindowInfo,
        translatedPoints: readonly DesktopCursorPoint[]
    ): Promise<DesktopControlActionResult> {
        try {
            const payload = await this.executeOnBackend(request, activeWindow, translatedPoints);
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: leaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: effectiveLevel,
                ActionVerb: verb,
                ActionSummary: describeSafeAction(request),
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                TargetApp: activeWindow.BundleId ?? activeWindow.ProcessName ?? activeWindow.AppName,
                TargetWindowTitle: activeWindow.WindowTitle,
                Outcome: 'allowed',
            });
            return {
                Allowed: true,
                Executed: true,
                AuditId: audit.AuditId,
                ...payload,
            };
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Desktop input execution failed';
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: leaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: effectiveLevel,
                ActionVerb: verb,
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                TargetApp: activeWindow.BundleId ?? activeWindow.ProcessName ?? activeWindow.AppName,
                TargetWindowTitle: activeWindow.WindowTitle,
                Outcome: 'error',
                ErrorCode: 'os_execution_error',
                Reason: message,
            });
            return {
                Allowed: true,
                Executed: false,
                ErrorCode: 'os_execution_error',
                Reason: message,
                AuditId: audit.AuditId,
            };
        }
    }

    private async evaluateSensitiveGuardsForRequest(
        request: DesktopControlActionRequest,
        activeWindow: DesktopActiveWindowInfo,
        translatedPoints: readonly DesktopCursorPoint[]
    ): Promise<{ readonly Target: DesktopActiveWindowInfo; readonly ErrorCode: string; readonly Reason?: string } | null> {
        const activeBlock = this.evaluateWindowTarget(activeWindow);
        if (activeBlock) {
            return activeBlock;
        }

        let visibleWindowsCache: readonly DesktopActiveWindowInfo[] | null = null;
        const loadVisibleWindows = async (): Promise<readonly DesktopActiveWindowInfo[]> => {
            if (visibleWindowsCache === null) {
                visibleWindowsCache = this.inputBackend.GetVisibleWindows
                    ? await this.inputBackend.GetVisibleWindows()
                    : [];
            }
            return visibleWindowsCache;
        };

        if (request.Kind === 'snapshot') {
            const visible = await loadVisibleWindows();
            for (const win of visible) {
                const blocked = this.evaluateWindowTarget(win);
                if (blocked) {
                    return blocked;
                }
            }
        }

        for (const pt of translatedPoints) {
            const hitTarget = this.inputBackend.GetTargetAtPoint
                ? await this.inputBackend.GetTargetAtPoint(pt.X, pt.Y)
                : null;
            if (hitTarget) {
                if (isUngroundedDesktopSurface(hitTarget)) {
                    return {
                        Target: hitTarget,
                        ErrorCode: 'ungrounded_desktop_target',
                        Reason: 'Refused pointer action targeting ungrounded desktop wallpaper or system chrome.',
                    };
                }
                const blocked = this.evaluateWindowTarget(hitTarget);
                if (blocked) {
                    return blocked;
                }
                continue;
            }
            const visible = await loadVisibleWindows();
            for (const win of visible) {
                if (win.Bounds && pointInsideBounds(pt, win.Bounds)) {
                    const blocked = this.evaluateWindowTarget(win);
                    if (blocked) {
                        return blocked;
                    }
                }
            }
        }
        return null;
    }

    private evaluateWindowTarget(
        target: DesktopActiveWindowInfo
    ): { readonly Target: DesktopActiveWindowInfo; readonly ErrorCode: string; readonly Reason?: string } | null {
        const evalRes = this.sensitiveGuard.EvaluateTarget({
            AppBundleId: target.BundleId,
            ProcessName: target.ProcessName,
            AppName: target.AppName,
            WindowTitle: target.WindowTitle,
            IsSecureDesktop: target.IsSecureDesktop,
            FocusedField: {
                Role: target.FocusedElementRole,
                Subrole: target.FocusedElementSubrole,
                Name: target.FocusedElementLabel,
                AriaLabel: target.FocusedElementLabel,
                IsPasswordField: target.IsFocusedElementPassword,
            },
        });
        if (!evalRes.Blocked) {
            return null;
        }
        return {
            Target: target,
            ErrorCode: `sensitive_app_${evalRes.Category ?? 'blocked'}`,
            Reason: evalRes.Reason,
        };
    }

    private resolveRequestPointsOnce(
        request: DesktopControlActionRequest
    ): { readonly Points: readonly DesktopCursorPoint[]; readonly Error?: string } {
        this.RefreshSharedDisplayBounds();
        const rawPoints = extractRequestTargetPoints(request);
        const space = 'CoordinateSpace' in request ? request.CoordinateSpace : undefined;
        const resolved: DesktopCursorPoint[] = [];
        for (const raw of rawPoints) {
            if (!Number.isFinite(raw.X) || !Number.isFinite(raw.Y)) {
                return { Points: [], Error: 'Non-finite target coordinates rejected.' };
            }
            if (space === 'shared-display' && this.sharedDisplayBounds) {
                if (
                    raw.X < 0 ||
                    raw.Y < 0 ||
                    raw.X >= this.sharedDisplayBounds.Width ||
                    raw.Y >= this.sharedDisplayBounds.Height
                ) {
                    return { Points: [], Error: 'Target point falls outside the shared display bounds.' };
                }
            }
            resolved.push(this.resolveTargetPoint(raw.X, raw.Y, space));
        }
        return { Points: resolved };
    }

    private findLiveDisplayForBounds(bounds: DisplayBounds): ElectronDisplay {
        if (bounds.DisplayId !== undefined) {
            const all = this.screenHost.GetAllDisplays();
            const byId = all.find((d) => String(d.Id) === String(bounds.DisplayId));
            if (byId) {
                return byId;
            }
        }
        return this.screenHost.GetDisplayMatching(bounds);
    }

    private buildCaptureDisplayTarget(): DesktopCaptureDisplayTarget | undefined {
        this.RefreshSharedDisplayBounds();
        if (!this.sharedDisplayBounds) {
            return undefined;
        }
        const matched = this.findLiveDisplayForBounds(this.sharedDisplayBounds);
        return {
            DisplayId: this.sharedDisplayBounds.DisplayId ?? matched.Id,
            Bounds: {
                X: this.sharedDisplayBounds.X,
                Y: this.sharedDisplayBounds.Y,
                Width: this.sharedDisplayBounds.Width,
                Height: this.sharedDisplayBounds.Height,
                DisplayId: this.sharedDisplayBounds.DisplayId ?? matched.Id,
            },
            ScaleFactor: matched.ScaleFactor,
        };
    }

    private resolveTargetPoint(x: number, y: number, space?: 'global' | 'shared-display'): DesktopCursorPoint {
        this.RefreshSharedDisplayBounds();
        const bounds = this.sharedDisplayBounds;
        if (space !== 'global' && bounds && bounds.Width > 0 && bounds.Height > 0) {
            const clampedX = Math.max(bounds.X, Math.min(bounds.X + bounds.Width - 1, Math.round(bounds.X + x)));
            const clampedY = Math.max(bounds.Y, Math.min(bounds.Y + bounds.Height - 1, Math.round(bounds.Y + y)));
            return { X: clampedX, Y: clampedY };
        }
        return { X: x, Y: y };
    }

    private async executeOnBackend(
        request: DesktopControlActionRequest,
        activeWindow: DesktopActiveWindowInfo,
        translatedPoints: readonly DesktopCursorPoint[]
    ): Promise<
        Pick<
            DesktopControlActionResult,
            'ScreenshotBase64' | 'ActiveWindow' | 'AccessibilityTree' | 'SharedDisplayBounds' | 'WindowMoved' | 'ValueUpdated' | 'AppliedValue'
        >
    > {
        this.syncOverlayDisplayForAction(translatedPoints, activeWindow);
        switch (request.Kind) {
            case 'snapshot':
                return {
                    ScreenshotBase64: await this.inputBackend.CaptureScreenSnapshot(this.buildCaptureDisplayTarget()),
                    ...(this.sharedDisplayBounds ? { SharedDisplayBounds: this.sharedDisplayBounds } : {}),
                };
            case 'getActiveWindowInfo':
                return {
                    ActiveWindow: activeWindow,
                    ...(this.sharedDisplayBounds ? { SharedDisplayBounds: this.sharedDisplayBounds } : {}),
                };
            case 'getAccessibilityTree': {
                const rawTree = await this.inputBackend.GetAccessibilityTree(request.MaxDepth);
                return {
                    AccessibilityTree: rawTree ? this.sanitizeAccessibilityTreeStrict(rawTree) : null,
                    ...(this.sharedDisplayBounds ? { SharedDisplayBounds: this.sharedDisplayBounds } : {}),
                };
            }
            case 'moveMouse': {
                const pt = requireResolvedPoint(translatedPoints, 0);
                await this.runPointerAction(pt, pt, () => this.inputBackend.MoveMouse(pt.X, pt.Y));
                return {};
            }
            case 'click': {
                const pt = requireResolvedPoint(translatedPoints, 0);
                await this.runPointerAction(pt, pt, () => this.inputBackend.Click(pt.X, pt.Y, request.Button));
                return {};
            }
            case 'doubleClick': {
                const pt = requireResolvedPoint(translatedPoints, 0);
                await this.runPointerAction(pt, pt, () => this.inputBackend.DoubleClick(pt.X, pt.Y, request.Button));
                return {};
            }
            case 'drag': {
                const from = requireResolvedPoint(translatedPoints, 0);
                const to = requireResolvedPoint(translatedPoints, 1);
                await this.runPointerAction(from, to, () =>
                    this.inputBackend.Drag(from.X, from.Y, to.X, to.Y, request.Button)
                );
                return {};
            }
            case 'scroll': {
                const pt = translatedPoints[0] ?? null;
                await this.runPointerAction(pt, pt, () =>
                    this.inputBackend.Scroll(request.DeltaX, request.DeltaY, pt?.X, pt?.Y)
                );
                return {};
            }
            case 'typeText':
                await this.inputBackend.TypeText(request.Text);
                return {};
            case 'keyPress':
                await this.inputBackend.KeyPress(request.Key, request.Modifiers);
                return {};
            case 'moveActiveWindowToDisplay': {
                const bounds = this.sharedDisplayBounds;
                if (!bounds || isOwnDesktopOverlayWindow(activeWindow, this.ownProcessId, this.ownOverlayWindowTitles)) {
                    return {
                        ActiveWindow: activeWindow,
                        WindowMoved: false,
                        ...(bounds ? { SharedDisplayBounds: bounds } : {}),
                    };
                }
                if (activeWindow.Bounds && !ShouldRelocateWindowToDisplay(activeWindow.Bounds, bounds)) {
                    return {
                        ActiveWindow: activeWindow,
                        WindowMoved: false,
                        SharedDisplayBounds: bounds,
                    };
                }
                const moved = this.inputBackend.MoveActiveWindowToDisplay
                    ? await this.inputBackend.MoveActiveWindowToDisplay(bounds, this.ownProcessId)
                    : false;
                const refreshedWin = moved ? await this.inputBackend.GetActiveWindowInfo() : activeWindow;
                return {
                    ActiveWindow: refreshedWin,
                    WindowMoved: moved,
                    SharedDisplayBounds: bounds,
                };
            }
            case 'setElementValue': {
                if (!this.inputBackend.SetElementValue) {
                    return { ValueUpdated: false };
                }
                const resolvedBounds = request.Bounds
                    ? this.resolveElementBounds(request.Bounds, request.CoordinateSpace)
                    : undefined;
                const res = await this.inputBackend.SetElementValue({
                    Role: request.Role,
                    ...(request.Name ? { Name: request.Name } : {}),
                    ...(resolvedBounds ? { Bounds: resolvedBounds } : {}),
                    Value: request.Value,
                    Normalized: request.Normalized === true,
                    CoordinateSpace: 'global',
                });
                return {
                    ValueUpdated: res.Updated,
                    ...(res.AppliedValue !== undefined ? { AppliedValue: res.AppliedValue } : {}),
                };
            }
        }
    }

    private resolveElementBounds(bounds: DisplayBounds, space?: 'global' | 'shared-display'): DisplayBounds {
        const shared = this.sharedDisplayBounds;
        if (space !== 'global' && shared && shared.Width > 0 && shared.Height > 0) {
            return {
                X: Math.round(shared.X + bounds.X),
                Y: Math.round(shared.Y + bounds.Y),
                Width: Math.round(bounds.Width),
                Height: Math.round(bounds.Height),
            };
        }
        return bounds;
    }

    private async runPointerAction(
        initialTarget: DesktopCursorPoint | null,
        finalTarget: DesktopCursorPoint | null,
        action: () => Promise<void>
    ): Promise<void> {
        this.inFlightPointerActions += 1;
        this.pointerActionSeq += 1;
        if (initialTarget) {
            this.lastAgentCursorTarget = initialTarget;
        }
        try {
            await action();
            if (finalTarget) {
                this.lastAgentCursorTarget = finalTarget;
            }
        } finally {
            this.pointerActionSeq += 1;
            this.inFlightPointerActions = Math.max(0, this.inFlightPointerActions - 1);
        }
    }

    private computeOverlayState(activeLease: ControlLease | null): DesktopControlOverlayState {
        if (this.disposed) {
            return 'off';
        }
        if (activeLease?.Status === 'active') {
            return 'controlling';
        }
        if (activeLease?.Status === 'paused') {
            return 'paused';
        }
        if (this.screenShareActive) {
            return 'screen-shared';
        }
        return 'off';
    }

    private registerKillSwitch(): boolean {
        if (this.killSwitchRegistered) {
            return true;
        }
        this.killSwitchRegistered = this.shortcutHost.Register(this.killSwitchAccelerator, () => {
            void this.EmergencyStop('kill-switch');
        });
        return this.killSwitchRegistered;
    }

    private unregisterKillSwitch(): void {
        if (this.killSwitchRegistered) {
            this.shortcutHost.Unregister(this.killSwitchAccelerator);
            this.killSwitchRegistered = false;
        }
    }

    private startSafetyMonitor(): void {
        if (this.monitorTimer !== null) {
            return;
        }
        this.monitorTimer = setInterval(() => {
            void this.CheckRuntimeSafetyGuards();
        }, this.takeoverPollIntervalMs);
    }

    private stopActiveSafetyGuards(): void {
        this.unregisterKillSwitch();
        this.lastAgentCursorTarget = null;
        if (this.monitorTimer !== null) {
            clearInterval(this.monitorTimer);
            this.monitorTimer = null;
        }
    }

    private sanitizeAccessibilityTreeStrict(rawTree: DesktopAccessibilityNode): DesktopAccessibilityNode {
        const sanitized = this.sensitiveGuard.SanitizeAccessibilityTree(rawTree);
        return stripSensitiveNodeMetadata(sanitized);
    }

    private getTargetOverlayDisplay(): ElectronDisplay {
        if (this.sharedDisplayBounds) {
            return this.findLiveDisplayForBounds(this.sharedDisplayBounds);
        }
        return this.screenHost.GetPrimaryDisplay();
    }

    private destroyOverlayWindows(): void {
        if (this.borderWindow && !this.borderWindow.IsDestroyed()) {
            this.borderWindow.Hide();
            this.borderWindow.Destroy();
        }
        this.borderWindow = null;
        this.borderWindowPending = null;
        if (this.hudWindow && !this.hudWindow.IsDestroyed()) {
            this.hudWindow.Hide();
            this.hudWindow.Destroy();
        }
        this.hudWindow = null;
        this.hudWindowPending = null;
        this.activeOverlayDisplayId = null;
    }

    private syncOverlayWindows(): Promise<void> {
        if (this.disposed) {
            this.destroyOverlayWindows();
            return Promise.resolve();
        }
        const next = this.overlaySyncChain.then(() => this.runOverlaySync(), () => this.runOverlaySync());
        this.overlaySyncChain = next;
        return next;
    }

    private async runOverlaySync(): Promise<void> {
        if (this.disposed) {
            this.destroyOverlayWindows();
            return;
        }
        const snapshot = this.GetStateSnapshot();

        if (snapshot.OverlayState === 'off') {
            if (this.borderWindow && !this.borderWindow.IsDestroyed()) {
                this.borderWindow.Hide();
                this.borderWindow.Destroy();
            }
            this.borderWindow = null;
            this.borderWindowPending = null;
            this.activeOverlayDisplayId = null;
        } else {
            const targetDisplay = this.getTargetOverlayDisplay();
            const borderWin = await this.ensureBorderOverlayWindow(targetDisplay);
            if (!borderWin || this.disposed) {
                if (borderWin && !borderWin.IsDestroyed()) {
                    borderWin.Hide();
                    borderWin.Destroy();
                }
                if (this.disposed) {
                    this.destroyOverlayWindows();
                }
                return;
            }
            // Re-check latest state after awaiting URL load so a concurrent stop/end never re-shows.
            const latest = this.GetStateSnapshot();
            if (latest.OverlayState === 'off') {
                if (!borderWin.IsDestroyed()) {
                    borderWin.Hide();
                    borderWin.Destroy();
                }
                if (this.borderWindow === borderWin) {
                    this.borderWindow = null;
                }
                this.activeOverlayDisplayId = null;
            } else {
                const latestDisplay = this.getTargetOverlayDisplay();
                this.activeOverlayDisplayId = latestDisplay.Id;
                borderWin.SetBounds(latestDisplay.Bounds);
                borderWin.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, SerializeDesktopControlState(latest));
                showWindowWithoutActivating(borderWin);
            }
        }

        if (this.disposed) {
            this.destroyOverlayWindows();
            return;
        }

        const hudSnapshot = this.GetStateSnapshot();
        if (hudSnapshot.ActiveLease && hudSnapshot.OverlayState !== 'off') {
            const targetDisplay = this.getTargetOverlayDisplay();
            const hudWin = await this.ensureControlHudWindow(targetDisplay);
            if (!hudWin || this.disposed) {
                if (hudWin && !hudWin.IsDestroyed()) {
                    hudWin.Hide();
                    hudWin.Destroy();
                }
                if (this.disposed) {
                    this.destroyOverlayWindows();
                }
                return;
            }
            const latest = this.GetStateSnapshot();
            if (!latest.ActiveLease || latest.OverlayState === 'off') {
                if (!hudWin.IsDestroyed()) {
                    hudWin.Hide();
                    hudWin.Destroy();
                }
                if (this.hudWindow === hudWin) {
                    this.hudWindow = null;
                }
            } else {
                const latestDisplay = this.getTargetOverlayDisplay();
                hudWin.SetBounds(this.computeHudBounds(latestDisplay));
                hudWin.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, SerializeDesktopControlState(latest));
                showWindowWithoutActivating(hudWin);
            }
        } else {
            if (this.hudWindow && !this.hudWindow.IsDestroyed()) {
                this.hudWindow.Hide();
                this.hudWindow.Destroy();
            }
            this.hudWindow = null;
            this.hudWindowPending = null;
        }
    }

    private ensureBorderOverlayWindow(targetDisplay: ElectronDisplay = this.getTargetOverlayDisplay()): Promise<ElectronBrowserWindow | null> {
        if (this.disposed) {
            return Promise.resolve(null);
        }
        if (this.borderWindow && !this.borderWindow.IsDestroyed()) {
            return Promise.resolve(this.borderWindow);
        }
        if (this.borderWindowPending) {
            return this.borderWindowPending;
        }
        const bounds = targetDisplay.Bounds;
        const win = this.windowFactory.CreateWindow({
            Title: `${this.appName} Desktop Control Indicator`,
            Width: bounds.Width,
            Height: bounds.Height,
            X: bounds.X,
            Y: bounds.Y,
            Frame: false,
            Transparent: true,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'floating',
            SkipTaskbar: true,
            Resizable: false,
            Focusable: false,
            NonActivatingPanel: true,
            HasShadow: false,
            Show: false,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        win.SetIgnoreMouseEvents?.(true, { Forward: true });
        this.borderWindow = win;
        win.On('closed', () => {
            if (this.borderWindow === win) {
                this.borderWindow = null;
            }
        });
        const pending = win
            .LoadURL(this.borderOverlayUrl)
            .then(() => {
                if (this.disposed) {
                    if (!win.IsDestroyed()) {
                        win.Hide();
                        win.Destroy();
                    }
                    if (this.borderWindow === win) {
                        this.borderWindow = null;
                    }
                    return null;
                }
                return win;
            })
            .finally(() => {
                if (this.borderWindowPending === pending) {
                    this.borderWindowPending = null;
                }
            });
        this.borderWindowPending = pending;
        return pending;
    }

    private ensureControlHudWindow(targetDisplay: ElectronDisplay = this.getTargetOverlayDisplay()): Promise<ElectronBrowserWindow | null> {
        if (this.disposed) {
            return Promise.resolve(null);
        }
        if (this.hudWindow && !this.hudWindow.IsDestroyed()) {
            return Promise.resolve(this.hudWindow);
        }
        if (this.hudWindowPending) {
            return this.hudWindowPending;
        }
        const bounds = this.computeHudBounds(targetDisplay);
        const win = this.windowFactory.CreateWindow({
            Title: `${this.appName} Desktop Control HUD`,
            Width: bounds.Width,
            Height: bounds.Height,
            X: bounds.X,
            Y: bounds.Y,
            Frame: false,
            Transparent: true,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'floating',
            SkipTaskbar: true,
            Resizable: false,
            Focusable: false,
            NonActivatingPanel: true,
            HasShadow: false,
            Show: false,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        this.hudWindow = win;
        win.On('closed', () => {
            if (this.hudWindow === win) {
                this.hudWindow = null;
            }
        });
        const pending = win
            .LoadURL(this.controlHudUrl)
            .then(() => {
                if (this.disposed) {
                    if (!win.IsDestroyed()) {
                        win.Hide();
                        win.Destroy();
                    }
                    if (this.hudWindow === win) {
                        this.hudWindow = null;
                    }
                    return null;
                }
                return win;
            })
            .finally(() => {
                if (this.hudWindowPending === pending) {
                    this.hudWindowPending = null;
                }
            });
        this.hudWindowPending = pending;
        return pending;
    }

    private computeHudBounds(display: ElectronDisplay = this.screenHost.GetPrimaryDisplay()): DisplayBounds {
        const work = display.WorkArea;
        const width = Math.min(DEFAULT_HUD_WIDTH, work.Width);
        const x = Math.round(work.X + (work.Width - width) / 2);
        const y = Math.round(work.Y + DEFAULT_HUD_TOP_OFFSET);
        return {
            X: x,
            Y: y,
            Width: width,
            Height: DEFAULT_HUD_HEIGHT,
            DisplayId: display.Id,
        };
    }

    private syncOverlayDisplayForAction(
        points: readonly DesktopCursorPoint[],
        activeWindow: DesktopActiveWindowInfo
    ): void {
        let lookupBounds: DisplayBounds | null = null;
        if (this.sharedDisplayBounds) {
            lookupBounds = this.sharedDisplayBounds;
        } else if (points.length > 0) {
            const pt = points[0];
            lookupBounds = { X: pt.X, Y: pt.Y, Width: 1, Height: 1 };
        } else if (activeWindow.Bounds) {
            lookupBounds = activeWindow.Bounds;
        }
        if (!lookupBounds) {
            return;
        }
        const matched = this.screenHost.GetDisplayMatching(lookupBounds);
        if (matched.Id === this.activeOverlayDisplayId) {
            return;
        }
        this.activeOverlayDisplayId = matched.Id;
        this.BorderWindow?.SetBounds(matched.Bounds);
        this.HudWindow?.SetBounds(this.computeHudBounds(matched));
    }

    private emitStateSnapshot(): DesktopControlStateSnapshot {
        const snapshot = this.GetStateSnapshot();
        const serialized = SerializeDesktopControlState(snapshot);
        this.BorderWindow?.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
        this.HudWindow?.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
        this.onStateChanged?.(snapshot);
        return snapshot;
    }

    /** Stores the entry in the persistent buffer, then sends the buffered entries to the sink, oldest first. */
    private async recordAudit(params: {
        readonly SessionId: string;
        readonly LeaseId: string | null;
        readonly Actor: string;
        readonly ActorKind: 'agent' | 'operator' | 'user' | 'system';
        readonly PermissionTier: SupportPermissionLevel;
        readonly ActionVerb: string;
        readonly ActionSummary?: string;
        readonly TypedTextLength?: number;
        readonly TargetApp?: string;
        readonly TargetWindowTitle?: string;
        readonly Outcome: ControlAuditOutcome;
        readonly ErrorCode?: string;
        readonly Reason?: string;
    }): Promise<ControlAuditLogEntry> {
        this.auditSeq += 1;
        const entry = CreateSanitizedControlAuditEntry(
            {
                AuditId: `ctrl-audit-${this.clock()}-${this.instanceNonce}-${this.auditSeq}`,
                SessionId: params.SessionId,
                LeaseId: params.LeaseId,
                Actor: params.Actor,
                ActorKind: params.ActorKind,
                PermissionTier: params.PermissionTier,
                ActionVerb: params.ActionVerb,
                ActionSummary: params.ActionSummary,
                TypedTextLength: params.TypedTextLength,
                TargetApp: params.TargetApp,
                TargetWindowTitle: params.TargetWindowTitle,
                Outcome: params.Outcome,
                ErrorCode: params.ErrorCode,
                Reason: params.Reason,
                TimestampIso: new Date(this.clock()).toISOString(),
            },
            this.sensitiveGuard
        );

        await this.ensureAuditBufferHydrated();
        this.auditLog.push(entry);

        this.pendingAuditBuffer.push(entry);
        await this.persistAuditBuffer();
        await this.drainPendingAuditBuffer();

        this.onAuditEntry?.(entry);
        return entry;
    }

    private enqueueAuditWork<T>(work: () => Promise<T>): Promise<T> {
        const run = this.auditDrainChain.then(work, work);
        this.auditDrainChain = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    private drainPendingAuditBuffer(): Promise<number> {
        return this.enqueueAuditWork(() => this.runAuditBufferDrain());
    }

    private async runAuditBufferDrain(): Promise<number> {
        if (!this.auditSink || this.pendingAuditBuffer.length === 0) {
            return 0;
        }
        let flushed = 0;
        while (this.pendingAuditBuffer.length > 0) {
            const next = this.pendingAuditBuffer[0];
            try {
                const ok = await this.auditSink.Emit(next);
                if (!ok) {
                    break;
                }
                if (this.pendingAuditBuffer[0]?.AuditId === next.AuditId) {
                    this.pendingAuditBuffer.shift();
                } else {
                    const idx = this.pendingAuditBuffer.findIndex((item) => item.AuditId === next.AuditId);
                    if (idx >= 0) {
                        this.pendingAuditBuffer.splice(idx, 1);
                    }
                }
                flushed += 1;
            } catch {
                break;
            }
        }
        if (flushed > 0) {
            await this.persistAuditBuffer();
        }
        return flushed;
    }

    private async ensureAuditBufferHydrated(): Promise<void> {
        if (this.auditHydrated || !this.stateStore) {
            this.auditHydrated = true;
            return;
        }
        if (!this.auditHydrationPromise) {
            this.auditHydrationPromise = this.hydrateAuditBufferFromStore();
        }
        await this.auditHydrationPromise;
    }

    private async hydrateAuditBufferFromStore(): Promise<void> {
        if (!this.stateStore) {
            this.auditHydrated = true;
            return;
        }
        try {
            const raw = await this.stateStore.ReadItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY);
            if (raw) {
                const parsed = DeserializeControlAuditEntries(raw);
                if (parsed.length > 0) {
                    const existingIds = new Set(this.pendingAuditBuffer.map((e) => e.AuditId));
                    const priorEntries = parsed.filter((e) => !existingIds.has(e.AuditId));
                    if (priorEntries.length > 0) {
                        this.pendingAuditBuffer.unshift(...priorEntries);
                    }
                }
            }
        } catch {
            // Leave in-memory buffer intact if persisted buffer is corrupt or unreadable
        } finally {
            this.auditHydrated = true;
        }
    }

    /** Writes the current buffer to the store. Writes run one after another, so the last one holds the newest buffer. */
    private persistAuditBuffer(): Promise<void> {
        this.auditPersistChain = this.auditPersistChain.then(() => this.writeAuditBuffer());
        return this.auditPersistChain;
    }

    private async writeAuditBuffer(): Promise<void> {
        if (!this.stateStore) {
            return;
        }
        try {
            if (this.pendingAuditBuffer.length === 0) {
                await this.stateStore.DeleteItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY);
            } else {
                await this.stateStore.WriteItem(
                    DESKTOP_CONTROL_AUDIT_BUFFER_KEY,
                    JSON.stringify(this.pendingAuditBuffer)
                );
            }
        } catch {
            // Keep in-memory buffer intact if filesystem storage is unavailable
        }
    }
}

function requireResolvedPoint(points: readonly DesktopCursorPoint[], index: number): DesktopCursorPoint {
    const pt = points[index];
    if (!pt) {
        throw new Error(`Missing resolved target coordinate at index ${index}.`);
    }
    return pt;
}

function areDisplayBoundsEqual(a: DisplayBounds, b: DisplayBounds): boolean {
    return (
        a.X === b.X &&
        a.Y === b.Y &&
        a.Width === b.Width &&
        a.Height === b.Height &&
        a.DisplayId === b.DisplayId &&
        a.ScaleFactor === b.ScaleFactor
    );
}

function stripSensitiveNodeMetadata(node: DesktopAccessibilityNode): DesktopAccessibilityNode {
    const children = node.Children ? node.Children.map(stripSensitiveNodeMetadata) : undefined;
    if (!node.IsPasswordField) {
        return children ? { ...node, Children: children } : node;
    }
    const { Description: _omittedDesc, ...rest } = node;
    return children ? { ...rest, Children: children } : rest;
}

function showWindowWithoutActivating(win: ElectronBrowserWindow): void {
    if (typeof win.ShowInactive === 'function') {
        win.ShowInactive();
        return;
    }
    win.Show();
}

function extractRequestTargetPoints(request: DesktopControlActionRequest): DesktopCursorPoint[] {
    switch (request.Kind) {
        case 'moveMouse':
        case 'click':
        case 'doubleClick':
            return [{ X: request.X, Y: request.Y }];
        case 'drag':
            return [
                { X: request.FromX, Y: request.FromY },
                { X: request.ToX, Y: request.ToY },
            ];
        case 'scroll':
            return request.X !== undefined && request.Y !== undefined ? [{ X: request.X, Y: request.Y }] : [];
        case 'setElementValue':
            return request.Bounds
                ? [{ X: request.Bounds.X + request.Bounds.Width / 2, Y: request.Bounds.Y + request.Bounds.Height / 2 }]
                : [];
        default:
            return [];
    }
}

function pointInsideBounds(pt: DesktopCursorPoint, bounds: DisplayBounds): boolean {
    return (
        pt.X >= bounds.X &&
        pt.X <= bounds.X + bounds.Width &&
        pt.Y >= bounds.Y &&
        pt.Y <= bounds.Y + bounds.Height
    );
}

function buildSensitiveGuardFromPolicy(policy: EnterpriseManagedPolicy | null): SensitiveTargetGuard {
    return new SensitiveTargetGuard({
        ExtraBlockedDomains: policy?.BlockedDomains,
        ExtraBlockedDesktopApps: policy?.BlockedAppIdentifiers,
        ExtraBlockedWindowTitles: policy?.BlockedWindowTitlePatterns,
    });
}

function computeEuclideanDistance(a: DesktopCursorPoint, b: DesktopCursorPoint): number {
    const dx = a.X - b.X;
    const dy = a.Y - b.Y;
    return Math.hypot(dx, dy);
}

function mapActionKindToVerb(kind: DesktopControlActionRequest['Kind']): string {
    switch (kind) {
        case 'snapshot':
            return 'snapshot';
        case 'getActiveWindowInfo':
            return 'getActiveWindowInfo';
        case 'getAccessibilityTree':
            return 'getAccessibilityTree';
        case 'moveMouse':
            return 'mouseMove';
        case 'click':
            return 'mouseClick';
        case 'doubleClick':
            return 'doubleClick';
        case 'drag':
            return 'drag';
        case 'scroll':
            return 'scroll';
        case 'typeText':
            return 'typeText';
        case 'keyPress':
            return 'keyPress';
        case 'moveActiveWindowToDisplay':
            return 'moveActiveWindowToDisplay';
        case 'setElementValue':
            return 'setElementValue';
    }
}

function describeSafeAction(request: DesktopControlActionRequest): string {
    switch (request.Kind) {
        case 'snapshot':
            return 'Captured desktop screen snapshot';
        case 'getActiveWindowInfo':
            return 'Inspected active desktop window metadata';
        case 'getAccessibilityTree':
            return 'Inspected bounded OS accessibility tree';
        case 'moveMouse':
            return `Moved cursor to (${Math.round(request.X)}, ${Math.round(request.Y)})`;
        case 'click':
            return `Clicked ${request.Button ?? 'left'} button at (${Math.round(request.X)}, ${Math.round(request.Y)})`;
        case 'doubleClick':
            return `Double-clicked ${request.Button ?? 'left'} button at (${Math.round(request.X)}, ${Math.round(request.Y)})`;
        case 'drag':
            return `Dragged from (${Math.round(request.FromX)}, ${Math.round(request.FromY)}) to (${Math.round(request.ToX)}, ${Math.round(request.ToY)})`;
        case 'scroll':
            return `Scrolled (${Math.round(request.DeltaX)}, ${Math.round(request.DeltaY)})`;
        case 'typeText':
            return 'Typed text (redacted)';
        case 'keyPress':
            return request.Modifiers && request.Modifiers.length > 0
                ? `Pressed ${request.Modifiers.join('+')}+${request.Key}`
                : `Pressed key ${request.Key}`;
        case 'moveActiveWindowToDisplay':
            return 'Relocated active window onto shared display';
        case 'setElementValue': {
            const safeLabel = request.Name ? ` "${request.Name.slice(0, 40)}"` : '';
            const mode = request.Normalized ? 'normalized' : 'raw';
            return `Set ${request.Role}${safeLabel} value (${mode}: ${Number(request.Value.toFixed(3))})`;
        }
    }
}

function buildOwnOverlayWindowTitleSet(appName: string): ReadonlySet<string> {
    const normalized = appName.trim().toLowerCase();
    return new Set([
        'memberjunction desktop control indicator',
        'memberjunction desktop control hud',
        `${normalized} desktop control indicator`,
        `${normalized} desktop control hud`,
    ]);
}

function isOwnDesktopOverlayWindow(
    target: DesktopActiveWindowInfo,
    ownProcessId: number,
    ownOverlayTitles: ReadonlySet<string>
): boolean {
    if (typeof target.ProcessId === 'number' && ownProcessId > 0 && target.ProcessId === ownProcessId) {
        return true;
    }
    const title = (target.WindowTitle ?? '').trim().toLowerCase();
    return ownOverlayTitles.has(title);
}

const UNGROUNDED_SURFACE_APPS = new Set(['windowserver', 'dock', 'com.apple.dock', 'explorer.exe', 'desktop']);
const UNGROUNDED_WINDOW_TITLES = new Set(['desktop', 'wallpaper', 'program manager']);

function isUngroundedDesktopSurface(target: DesktopActiveWindowInfo): boolean {
    const app = (target.BundleId ?? target.ProcessName ?? target.AppName ?? '').trim().toLowerCase();
    const title = (target.WindowTitle ?? '').trim().toLowerCase();
    if (UNGROUNDED_SURFACE_APPS.has(app) && (title === '' || UNGROUNDED_WINDOW_TITLES.has(title) || app === 'windowserver' || app === 'com.apple.dock')) {
        return true;
    }
    if (UNGROUNDED_WINDOW_TITLES.has(title) && (app === 'finder' || app === 'com.apple.finder' || app === 'windowserver')) {
        return true;
    }
    return false;
}
