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
import type { JsonObject } from '@memberjunction/interactive-component-types';
import type {
    DesktopPlatform,
    DesktopStateStore,
    DisplayBounds,
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronGlobalShortcutHost,
    ElectronScreenHost,
} from '../contracts/electron-host.js';
import { BuildPreloadWebPreferences, DESKTOP_IPC_CHANNELS } from '../preload/desktop-preload-bridge.js';
import type {
    DesktopActiveWindowInfo,
    DesktopControlActionRequest,
    DesktopControlActionResult,
    DesktopControlAuditSink,
    DesktopControlOverlayState,
    DesktopControlStateSnapshot,
    DesktopCursorPoint,
    INativeDesktopInputBackend,
} from './desktop-control-contracts.js';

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

/** Configuration options for {@link DesktopControlHostManager}. */
export interface DesktopControlHostManagerOptions {
    readonly Platform: DesktopPlatform;
    readonly InputBackend: INativeDesktopInputBackend;
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly GlobalShortcutHost: ElectronGlobalShortcutHost;
    readonly StateStore?: DesktopStateStore;
    readonly AuditSink?: DesktopControlAuditSink;
    readonly ManagedPolicy?: EnterpriseManagedPolicy | null;
    readonly PreloadScriptPath?: string;
    readonly BorderOverlayUrl?: string;
    readonly ControlHudUrl?: string;
    readonly KillSwitchAccelerator?: string;
    readonly MouseTakeoverThresholdPx?: number;
    readonly TakeoverPollIntervalMs?: number;
    readonly Clock?: () => number;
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
    private readonly preloadScriptPath?: string;
    private readonly borderOverlayUrl: string;
    private readonly controlHudUrl: string;
    private readonly killSwitchAccelerator: string;
    private readonly mouseTakeoverThresholdPx: number;
    private readonly takeoverPollIntervalMs: number;
    private readonly clock: () => number;
    private readonly onStateChanged?: (snapshot: DesktopControlStateSnapshot) => void;
    private readonly onConsentRequested?: (lease: ControlLease) => void;
    private readonly onAuditEntry?: (entry: ControlAuditLogEntry) => void;

    private readonly leaseManager: ControlLeaseManager;
    private sensitiveGuard: SensitiveTargetGuard;

    private borderWindow: ElectronBrowserWindow | null = null;
    private hudWindow: ElectronBrowserWindow | null = null;
    private killSwitchRegistered = false;
    private screenShareActive = false;
    private accessibilityGranted = false;
    private lastAgentCursorTarget: DesktopCursorPoint | null = null;
    private monitorTimer: ReturnType<typeof setInterval> | null = null;
    private auditSeq = 0;
    private readonly auditLog: ControlAuditLogEntry[] = [];
    private readonly pendingAuditBuffer: ControlAuditLogEntry[] = [];
    private disposed = false;

    public constructor(options: DesktopControlHostManagerOptions) {
        this.platform = options.Platform;
        this.inputBackend = options.InputBackend;
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.shortcutHost = options.GlobalShortcutHost;
        this.stateStore = options.StateStore;
        this.auditSink = options.AuditSink;
        this.preloadScriptPath = options.PreloadScriptPath;
        this.borderOverlayUrl = options.BorderOverlayUrl ?? DEFAULT_CONTROL_BORDER_URL;
        this.controlHudUrl = options.ControlHudUrl ?? DEFAULT_CONTROL_HUD_URL;
        this.killSwitchAccelerator = options.KillSwitchAccelerator ?? DEFAULT_CONTROL_KILL_SWITCH_ACCELERATOR;
        this.mouseTakeoverThresholdPx = options.MouseTakeoverThresholdPx ?? DEFAULT_MOUSE_TAKEOVER_THRESHOLD_PX;
        this.takeoverPollIntervalMs = options.TakeoverPollIntervalMs ?? DEFAULT_TAKEOVER_POLL_INTERVAL_MS;
        this.clock = options.Clock ?? (() => Date.now());
        this.onStateChanged = options.OnStateChanged;
        this.onConsentRequested = options.OnConsentRequested;
        this.onAuditEntry = options.OnAuditEntry;

        this.leaseManager = new ControlLeaseManager({
            ManagedPolicy: options.ManagedPolicy ?? null,
            Clock: this.clock,
        });
        this.sensitiveGuard = buildSensitiveGuardFromPolicy(options.ManagedPolicy ?? null);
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
        this.leaseManager.SetManagedPolicy(policy);
        this.sensitiveGuard = buildSensitiveGuardFromPolicy(policy);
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
        await this.syncOverlayWindows();
        return this.emitStateSnapshot();
    }

    /**
     * Initiates an explicit opt-in consent request. Never activates control without user approval.
     * Emits {@link OnConsentRequested} so the renderer displays the Time-Boxed Opt-In Modal.
     */
    public async RequestControlLease(request: ControlLeaseRequest): Promise<ControlLease> {
        const lease = this.leaseManager.RequestLease(request);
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
            const denied = this.leaseManager.DenyLease(requestId, 'user-denied');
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

        const active = this.leaseManager.ApproveLease(requestId, options);
        if (active.Status === 'active') {
            this.lastAgentCursorTarget = null;
            this.registerKillSwitch();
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

    /** Pauses the currently active control lease (amber border, OS input blocked). */
    public async PauseControl(
        reason: ControlLeaseTransitionReason = 'user-paused'
    ): Promise<DesktopControlStateSnapshot> {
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
        const revoked = this.leaseManager.RevokeLease(reason);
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
        if (active.Status !== 'active' || !this.lastAgentCursorTarget) {
            return false;
        }
        const cursor = await this.inputBackend.GetCursorPosition();
        if (!cursor) {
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
        const verb = mapActionKindToVerb(request.Kind);
        const decision = this.leaseManager.EvaluateAction(verb, {
            ApprovedByUser: request.ApprovedByUser,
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

        const activeWindow = await this.inputBackend.GetActiveWindowInfo();
        const sensitiveEval = this.sensitiveGuard.EvaluateTarget({
            AppBundleId: activeWindow.BundleId,
            ProcessName: activeWindow.ProcessName,
            AppName: activeWindow.AppName,
            WindowTitle: activeWindow.WindowTitle,
            IsSecureDesktop: activeWindow.IsSecureDesktop,
            FocusedField: {
                Role: activeWindow.FocusedElementRole,
                Subrole: activeWindow.FocusedElementSubrole,
                AriaLabel: activeWindow.FocusedElementLabel,
                IsPasswordField: activeWindow.IsFocusedElementPassword,
            },
        });

        if (sensitiveEval.Blocked) {
            const audit = await this.recordAudit({
                SessionId: sessionId,
                LeaseId: decision.LeaseId,
                Actor: actor,
                ActorKind: actorKind,
                PermissionTier: decision.EffectiveLevel,
                ActionVerb: verb,
                TypedTextLength: request.Kind === 'typeText' ? request.Text.length : undefined,
                TargetApp: activeWindow.BundleId ?? activeWindow.ProcessName ?? activeWindow.AppName,
                TargetWindowTitle: activeWindow.WindowTitle,
                Outcome: 'blocked',
                ErrorCode: `sensitive_app_${sensitiveEval.Category ?? 'blocked'}`,
                Reason: sensitiveEval.Reason,
            });
            return {
                Allowed: false,
                Executed: false,
                ErrorCode: `sensitive_app_${sensitiveEval.Category ?? 'blocked'}`,
                Reason: sensitiveEval.Reason,
                AuditId: audit.AuditId,
            };
        }

        return this.dispatchVerifiedAction(request, verb, decision.LeaseId, decision.EffectiveLevel, sessionId, actor, actorKind, activeWindow);
    }

    /** Retries sending any locally buffered offline audit log entries to the configured sink. */
    public async FlushPendingAuditEntries(): Promise<number> {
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
                this.pendingAuditBuffer.shift();
                flushed += 1;
            } catch {
                break;
            }
        }
        await this.persistAuditBuffer();
        return flushed;
    }

    /** Revokes any active lease, unregisters shortcuts, stops timers, and destroys overlay windows. */
    public Dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.leaseManager.RevokeLease('session-ended');
        this.stopActiveSafetyGuards();
        if (this.borderWindow && !this.borderWindow.IsDestroyed()) {
            this.borderWindow.Destroy();
        }
        this.borderWindow = null;
        if (this.hudWindow && !this.hudWindow.IsDestroyed()) {
            this.hudWindow.Destroy();
        }
        this.hudWindow = null;
    }

    private async dispatchVerifiedAction(
        request: DesktopControlActionRequest,
        verb: string,
        leaseId: string | null,
        effectiveLevel: SupportPermissionLevel,
        sessionId: string,
        actor: string,
        actorKind: 'agent' | 'operator',
        activeWindow: DesktopActiveWindowInfo
    ): Promise<DesktopControlActionResult> {
        try {
            const payload = await this.executeOnBackend(request, activeWindow);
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

    private async executeOnBackend(
        request: DesktopControlActionRequest,
        activeWindow: DesktopActiveWindowInfo
    ): Promise<Pick<DesktopControlActionResult, 'ScreenshotBase64' | 'ActiveWindow' | 'AccessibilityTree'>> {
        switch (request.Kind) {
            case 'snapshot':
                return { ScreenshotBase64: await this.inputBackend.CaptureScreenSnapshot() };
            case 'getActiveWindowInfo':
                return { ActiveWindow: activeWindow };
            case 'getAccessibilityTree':
                return { AccessibilityTree: await this.inputBackend.GetAccessibilityTree(request.MaxDepth) };
            case 'moveMouse':
                await this.inputBackend.MoveMouse(request.X, request.Y);
                this.lastAgentCursorTarget = { X: request.X, Y: request.Y };
                return {};
            case 'click':
                await this.inputBackend.Click(request.X, request.Y, request.Button);
                this.lastAgentCursorTarget = { X: request.X, Y: request.Y };
                return {};
            case 'doubleClick':
                await this.inputBackend.DoubleClick(request.X, request.Y, request.Button);
                this.lastAgentCursorTarget = { X: request.X, Y: request.Y };
                return {};
            case 'drag':
                await this.inputBackend.Drag(request.FromX, request.FromY, request.ToX, request.ToY, request.Button);
                this.lastAgentCursorTarget = { X: request.ToX, Y: request.ToY };
                return {};
            case 'scroll':
                await this.inputBackend.Scroll(request.DeltaX, request.DeltaY, request.X, request.Y);
                if (request.X !== undefined && request.Y !== undefined) {
                    this.lastAgentCursorTarget = { X: request.X, Y: request.Y };
                }
                return {};
            case 'typeText':
                await this.inputBackend.TypeText(request.Text);
                return {};
            case 'keyPress':
                await this.inputBackend.KeyPress(request.Key, request.Modifiers);
                return {};
        }
    }

    private computeOverlayState(activeLease: ControlLease | null): DesktopControlOverlayState {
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

    private registerKillSwitch(): void {
        if (this.killSwitchRegistered) {
            return;
        }
        this.killSwitchRegistered = this.shortcutHost.Register(this.killSwitchAccelerator, () => {
            void this.EmergencyStop('kill-switch');
        });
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

    private async syncOverlayWindows(): Promise<void> {
        const snapshot = this.GetStateSnapshot();
        const serialized = SerializeDesktopControlState(snapshot);

        if (snapshot.OverlayState === 'off') {
            this.BorderWindow?.Hide();
        } else {
            const borderWin = await this.ensureBorderOverlayWindow();
            borderWin.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
            borderWin.Show();
        }

        if (snapshot.ActiveLease) {
            const hudWin = await this.ensureControlHudWindow();
            hudWin.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
            hudWin.Show();
        } else {
            this.HudWindow?.Hide();
        }
    }

    private async ensureBorderOverlayWindow(): Promise<ElectronBrowserWindow> {
        if (this.borderWindow && !this.borderWindow.IsDestroyed()) {
            return this.borderWindow;
        }
        const primary = this.screenHost.GetPrimaryDisplay();
        const bounds = primary.Bounds;
        const win = this.windowFactory.CreateWindow({
            Title: 'MemberJunction Desktop Control Indicator',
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
            HasShadow: false,
            Show: false,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        win.SetIgnoreMouseEvents?.(true, { Forward: true });
        win.On('closed', () => {
            this.borderWindow = null;
        });
        await win.LoadURL(this.borderOverlayUrl);
        this.borderWindow = win;
        return win;
    }

    private async ensureControlHudWindow(): Promise<ElectronBrowserWindow> {
        if (this.hudWindow && !this.hudWindow.IsDestroyed()) {
            return this.hudWindow;
        }
        const bounds = this.computeHudBounds();
        const win = this.windowFactory.CreateWindow({
            Title: 'MemberJunction Desktop Control HUD',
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
            HasShadow: false,
            Show: false,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        });
        win.On('closed', () => {
            this.hudWindow = null;
        });
        await win.LoadURL(this.controlHudUrl);
        this.hudWindow = win;
        return win;
    }

    private computeHudBounds(): DisplayBounds {
        const work = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = Math.min(DEFAULT_HUD_WIDTH, work.Width);
        const x = Math.round(work.X + (work.Width - width) / 2);
        const y = Math.round(work.Y + DEFAULT_HUD_TOP_OFFSET);
        return {
            X: x,
            Y: y,
            Width: width,
            Height: DEFAULT_HUD_HEIGHT,
            DisplayId: this.screenHost.GetPrimaryDisplay().Id,
        };
    }

    private emitStateSnapshot(): DesktopControlStateSnapshot {
        const snapshot = this.GetStateSnapshot();
        const serialized = SerializeDesktopControlState(snapshot);
        this.BorderWindow?.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
        this.HudWindow?.Send(DESKTOP_IPC_CHANNELS.ControlStateChanged, serialized);
        this.onStateChanged?.(snapshot);
        return snapshot;
    }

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
                AuditId: `ctrl-audit-${this.clock()}-${this.auditSeq}`,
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

        this.auditLog.push(entry);
        let delivered = false;
        if (this.auditSink) {
            try {
                delivered = await this.auditSink.Emit(entry);
            } catch {
                delivered = false;
            }
        }
        if (!delivered) {
            this.pendingAuditBuffer.push(entry);
            await this.persistAuditBuffer();
        }
        this.onAuditEntry?.(entry);
        return entry;
    }

    private async persistAuditBuffer(): Promise<void> {
        if (!this.stateStore) {
            return;
        }
        try {
            await this.stateStore.WriteItem(DESKTOP_CONTROL_AUDIT_BUFFER_KEY, JSON.stringify(this.pendingAuditBuffer));
        } catch {
            // Keep in-memory buffer intact if filesystem storage is unavailable
        }
    }
}

/** Serializes a {@link ControlLease} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeControlLease(lease: ControlLease): JsonObject {
    const obj: JsonObject = {
        LeaseId: lease.LeaseId,
        RequestId: lease.RequestId,
        SessionId: lease.SessionId,
        RequesterName: lease.RequesterName,
        RequesterKind: lease.RequesterKind,
        RequestedLevel: lease.RequestedLevel,
        EffectiveLevel: lease.EffectiveLevel,
        ClampedByMdm: lease.ClampedByMdm,
        Status: lease.Status,
        RequestedDurationMs: lease.RequestedDurationMs,
        ApprovedDurationMs: lease.ApprovedDurationMs,
        RequestedAtEpochMs: lease.RequestedAtEpochMs,
    };
    if (lease.RequesterId !== undefined) {
        obj.RequesterId = lease.RequesterId;
    }
    if (lease.ApprovedAtEpochMs !== undefined) {
        obj.ApprovedAtEpochMs = lease.ApprovedAtEpochMs;
    }
    if (lease.ExpiresAtEpochMs !== undefined) {
        obj.ExpiresAtEpochMs = lease.ExpiresAtEpochMs;
    }
    if (lease.PausedAtEpochMs !== undefined) {
        obj.PausedAtEpochMs = lease.PausedAtEpochMs;
    }
    if (lease.EndedAtEpochMs !== undefined) {
        obj.EndedAtEpochMs = lease.EndedAtEpochMs;
    }
    if (lease.LastTransitionReason !== undefined) {
        obj.LastTransitionReason = lease.LastTransitionReason;
    }
    if (lease.Reason !== undefined) {
        obj.Reason = lease.Reason;
    }
    return obj;
}

/** Serializes a {@link DesktopControlStateSnapshot} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeDesktopControlState(snapshot: DesktopControlStateSnapshot): JsonObject {
    const obj: JsonObject = {
        Platform: snapshot.Platform,
        OverlayState: snapshot.OverlayState,
        AccessibilityGranted: snapshot.AccessibilityGranted,
        KillSwitchAccelerator: snapshot.KillSwitchAccelerator,
        ScreenShareActive: snapshot.ScreenShareActive,
        MdmDesktopControlPermitted: snapshot.MdmDesktopControlPermitted,
        MdmPermissionCeiling: snapshot.MdmPermissionCeiling,
        MdmMaxLeaseDurationMs: snapshot.MdmMaxLeaseDurationMs,
        PendingLease: snapshot.PendingLease ? SerializeControlLease(snapshot.PendingLease) : null,
        ActiveLease: snapshot.ActiveLease ? SerializeControlLease(snapshot.ActiveLease) : null,
        RemainingMs: snapshot.RemainingMs,
        PendingAuditCount: snapshot.PendingAuditCount,
    };
    if (snapshot.LastTransitionReason !== undefined) {
        obj.LastTransitionReason = snapshot.LastTransitionReason;
    }
    if (snapshot.ManagedPolicySummary) {
        obj.ManagedPolicySummary = {
            TenantOrganizationID: snapshot.ManagedPolicySummary.TenantOrganizationID,
            AllowDesktopControl: snapshot.ManagedPolicySummary.AllowDesktopControl,
        };
    }
    return obj;
}

/** Serializes a {@link ControlAuditLogEntry} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeControlAuditEntry(entry: ControlAuditLogEntry): JsonObject {
    const obj: JsonObject = {
        AuditId: entry.AuditId,
        SessionId: entry.SessionId,
        LeaseId: entry.LeaseId,
        Actor: entry.Actor,
        ActorKind: entry.ActorKind,
        PermissionTier: entry.PermissionTier,
        ActionVerb: entry.ActionVerb,
        ActionSummary: entry.ActionSummary,
        Outcome: entry.Outcome,
        TimestampIso: entry.TimestampIso,
    };
    if (entry.TargetApp !== undefined) {
        obj.TargetApp = entry.TargetApp;
    }
    if (entry.TargetWindowTitle !== undefined) {
        obj.TargetWindowTitle = entry.TargetWindowTitle;
    }
    if (entry.TargetHostname !== undefined) {
        obj.TargetHostname = entry.TargetHostname;
    }
    if (entry.ErrorCode !== undefined) {
        obj.ErrorCode = entry.ErrorCode;
    }
    if (entry.Reason !== undefined) {
        obj.Reason = entry.Reason;
    }
    return obj;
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
    }
}
