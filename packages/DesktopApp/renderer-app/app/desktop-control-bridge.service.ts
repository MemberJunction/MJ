import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import type {
  ControlAuditLogEntry,
  ControlAuditOutcome,
  ControlLease,
  ControlLeaseStatus,
  ControlLeaseTransitionReason,
  SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';
import type { JsonObject } from '@memberjunction/interactive-component-types';
import type { DesktopPlatform } from '../../src/contracts/electron-host';
import type {
  DesktopControlOverlayState,
  DesktopControlStateSnapshot,
} from '../../src/control/desktop-control-contracts';
import type {
  DesktopPreloadBridgeApi,
  DesktopPreloadControlBridge,
} from '../../src/preload/desktop-preload-bridge';

const INITIAL_CONTROL_STATE: DesktopControlStateSnapshot = {
  Platform: 'linux',
  OverlayState: 'off',
  AccessibilityGranted: false,
  KillSwitchAccelerator: 'CommandOrControl+Alt+Escape',
  ScreenShareActive: false,
  MdmDesktopControlPermitted: true,
  MdmPermissionCeiling: null,
  MdmMaxLeaseDurationMs: null,
  PendingLease: null,
  ActiveLease: null,
  RemainingMs: 0,
  PendingAuditCount: 0,
};

/**
 * Strongly typed Angular bridge over `window.mjDesktopBridge.Control` driving the
 * Explicit Time-Boxed Opt-In Modal, Full-Monitor Border Overlay, and Floating Pause/Stop HUD.
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopControlBridgeService implements OnDestroy {
  private readonly stateSubject = new BehaviorSubject<DesktopControlStateSnapshot>(INITIAL_CONTROL_STATE);
  private readonly pendingConsentSubject = new BehaviorSubject<ControlLease | null>(null);
  private readonly auditEntrySubject = new Subject<ControlAuditLogEntry>();
  private readonly unsubscribers: Array<() => void> = [];
  private listenersWired = false;

  public get ControlState$() {
    this.ensureListenersWired();
    return this.stateSubject.asObservable();
  }

  public get PendingConsent$() {
    this.ensureListenersWired();
    return this.pendingConsentSubject.asObservable();
  }

  public get AuditEntry$() {
    this.ensureListenersWired();
    return this.auditEntrySubject.asObservable();
  }

  public get CurrentState(): DesktopControlStateSnapshot {
    return this.stateSubject.value;
  }

  public get IsAvailable(): boolean {
    return this.getControlBridge() !== null;
  }

  public async RefreshState(): Promise<DesktopControlStateSnapshot> {
    this.ensureListenersWired();
    const control = this.getControlBridge();
    if (!control) {
      return this.stateSubject.value;
    }
    const raw = await control.GetState();
    const parsed = parseControlState(raw);
    this.stateSubject.next(parsed);
    this.pendingConsentSubject.next(parsed.PendingLease);
    return parsed;
  }

  public async RespondConsent(params: {
    readonly RequestId: string;
    readonly LeaseId: string;
    readonly Approved: boolean;
    readonly ApprovedLevel?: SupportPermissionLevel;
    readonly DurationMs?: number;
  }): Promise<ControlLease | null> {
    this.pendingConsentSubject.next(null);
    const control = this.getControlBridge();
    if (!control) {
      return null;
    }
    const payload: JsonObject = {
      RequestId: params.RequestId,
      LeaseId: params.LeaseId,
      Approved: params.Approved,
      ...(params.ApprovedLevel ? { ApprovedLevel: params.ApprovedLevel } : {}),
      ...(params.DurationMs !== undefined ? { DurationMs: params.DurationMs } : {}),
    };
    const res = await control.RespondConsent(payload);
    await this.RefreshState();
    return res ? parseControlLease(res) : null;
  }

  public async PauseControl(reason?: string): Promise<void> {
    const control = this.getControlBridge();
    if (!control) {
      return;
    }
    const raw = await control.Pause(reason);
    this.stateSubject.next(parseControlState(raw));
  }

  public async ResumeControl(): Promise<void> {
    const control = this.getControlBridge();
    if (!control) {
      return;
    }
    const raw = await control.Resume();
    this.stateSubject.next(parseControlState(raw));
  }

  public async StopControl(reason?: string): Promise<void> {
    const control = this.getControlBridge();
    if (!control) {
      return;
    }
    const raw = await control.Stop(reason);
    this.stateSubject.next(parseControlState(raw));
    this.pendingConsentSubject.next(null);
  }

  public async CheckAccessibility(): Promise<boolean> {
    const control = this.getControlBridge();
    return control ? control.CheckAccessibility() : false;
  }

  public async RequestAccessibility(): Promise<boolean> {
    const control = this.getControlBridge();
    return control ? control.RequestAccessibility() : false;
  }

  public async SetScreenShareState(active: boolean): Promise<void> {
    const control = this.getControlBridge();
    if (!control) {
      return;
    }
    const raw = await control.SetScreenShareState(active);
    this.stateSubject.next(parseControlState(raw));
  }

  public async FlushAuditBuffer(): Promise<number> {
    const control = this.getControlBridge();
    if (!control) {
      return 0;
    }
    return control.FlushAuditBuffer();
  }

  public ngOnDestroy(): void {
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    this.listenersWired = false;
    this.stateSubject.complete();
    this.pendingConsentSubject.complete();
    this.auditEntrySubject.complete();
  }

  private ensureListenersWired(): void {
    if (this.listenersWired) {
      return;
    }
    const control = this.getControlBridge();
    if (!control) {
      return;
    }
    this.listenersWired = true;
    this.unsubscribers.push(
      control.OnStateChanged((payload) => {
        const parsed = parseControlState(payload);
        this.stateSubject.next(parsed);
        this.pendingConsentSubject.next(parsed.PendingLease);
      }),
      control.OnConsentRequested((payload) => {
        const lease = parseControlLease(payload);
        if (lease) {
          this.pendingConsentSubject.next(lease);
        }
      }),
      control.OnAuditEntryEmitted((payload) => {
        const entry = parseAuditEntry(payload);
        if (entry) {
          this.auditEntrySubject.next(entry);
        }
      })
    );
  }

  private getControlBridge(): DesktopPreloadControlBridge | null {
    if (typeof window === 'undefined') {
      return null;
    }
    const full = Reflect.get(window, 'mjDesktopBridge') as DesktopPreloadBridgeApi | undefined;
    const ctrl = full ? Reflect.get(full, 'Control') : null;
    if (typeof ctrl === 'object' && ctrl !== null && typeof Reflect.get(ctrl, 'GetState') === 'function') {
      return ctrl as DesktopPreloadControlBridge;
    }
    return null;
  }
}

function isPlainRecord(val: object | string | number | boolean | null | undefined): val is JsonObject {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readPermissionLevel(val: object | string | number | boolean | null | undefined): SupportPermissionLevel {
  if (
    val === 'Disabled' ||
    val === 'SeeOnly' ||
    val === 'CoBrowseHighlight' ||
    val === 'ActWithApproval' ||
    val === 'ActSupervised'
  ) {
    return val;
  }
  return 'Disabled';
}

function readOverlayState(val: object | string | number | boolean | null | undefined): DesktopControlOverlayState {
  if (val === 'off' || val === 'screen-shared' || val === 'controlling' || val === 'paused') {
    return val;
  }
  return 'off';
}

function readLeaseStatus(val: object | string | number | boolean | null | undefined): ControlLeaseStatus {
  if (
    val === 'pending' ||
    val === 'active' ||
    val === 'paused' ||
    val === 'revoked' ||
    val === 'expired' ||
    val === 'denied'
  ) {
    return val;
  }
  return 'denied';
}

function parseControlLease(raw: JsonObject): ControlLease | null {
  const leaseId = Reflect.get(raw, 'LeaseId');
  const requestId = Reflect.get(raw, 'RequestId');
  const sessionId = Reflect.get(raw, 'SessionId');
  const requesterName = Reflect.get(raw, 'RequesterName');
  if (
    typeof leaseId !== 'string' ||
    typeof requestId !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof requesterName !== 'string'
  ) {
    return null;
  }
  const reqKind = Reflect.get(raw, 'RequesterKind') === 'operator' ? 'operator' : 'agent';
  const reqDuration = Reflect.get(raw, 'RequestedDurationMs');
  const appDuration = Reflect.get(raw, 'ApprovedDurationMs');
  const requestedAt = Reflect.get(raw, 'RequestedAtEpochMs');
  const approvedAt = Reflect.get(raw, 'ApprovedAtEpochMs');
  const expiresAt = Reflect.get(raw, 'ExpiresAtEpochMs');
  const pausedAt = Reflect.get(raw, 'PausedAtEpochMs');
  const endedAt = Reflect.get(raw, 'EndedAtEpochMs');
  const reason = Reflect.get(raw, 'Reason');
  const requesterId = Reflect.get(raw, 'RequesterId');
  const lastReason = Reflect.get(raw, 'LastTransitionReason');

  return {
    LeaseId: leaseId,
    RequestId: requestId,
    SessionId: sessionId,
    RequesterName: requesterName,
    ...(typeof requesterId === 'string' ? { RequesterId: requesterId } : {}),
    RequesterKind: reqKind,
    RequestedLevel: readPermissionLevel(Reflect.get(raw, 'RequestedLevel')),
    EffectiveLevel: readPermissionLevel(Reflect.get(raw, 'EffectiveLevel')),
    ClampedByMdm: Reflect.get(raw, 'ClampedByMdm') === true,
    Status: readLeaseStatus(Reflect.get(raw, 'Status')),
    RequestedDurationMs: typeof reqDuration === 'number' ? reqDuration : 300_000,
    ApprovedDurationMs: typeof appDuration === 'number' ? appDuration : 0,
    RequestedAtEpochMs: typeof requestedAt === 'number' ? requestedAt : Date.now(),
    ...(typeof approvedAt === 'number' ? { ApprovedAtEpochMs: approvedAt } : {}),
    ...(typeof expiresAt === 'number' ? { ExpiresAtEpochMs: expiresAt } : {}),
    ...(typeof pausedAt === 'number' ? { PausedAtEpochMs: pausedAt } : {}),
    ...(typeof endedAt === 'number' ? { EndedAtEpochMs: endedAt } : {}),
    ...(typeof lastReason === 'string' ? { LastTransitionReason: lastReason as ControlLeaseTransitionReason } : {}),
    ...(typeof reason === 'string' ? { Reason: reason } : {}),
  };
}

function parseControlState(raw: JsonObject): DesktopControlStateSnapshot {
  const platRaw = Reflect.get(raw, 'Platform');
  const platform: DesktopPlatform = platRaw === 'darwin' || platRaw === 'win32' || platRaw === 'linux' ? platRaw : 'linux';
  const ceilingRaw = Reflect.get(raw, 'MdmPermissionCeiling');
  const maxDurRaw = Reflect.get(raw, 'MdmMaxLeaseDurationMs');
  const pendingRaw = Reflect.get(raw, 'PendingLease');
  const activeRaw = Reflect.get(raw, 'ActiveLease');
  const remainingRaw = Reflect.get(raw, 'RemainingMs');
  const auditCountRaw = Reflect.get(raw, 'PendingAuditCount');
  const killSwitchRaw = Reflect.get(raw, 'KillSwitchAccelerator');
  const lastReasonRaw = Reflect.get(raw, 'LastTransitionReason');

  return {
    Platform: platform,
    OverlayState: readOverlayState(Reflect.get(raw, 'OverlayState')),
    AccessibilityGranted: Reflect.get(raw, 'AccessibilityGranted') === true,
    KillSwitchAccelerator:
      typeof killSwitchRaw === 'string' && killSwitchRaw ? killSwitchRaw : 'CommandOrControl+Alt+Escape',
    ScreenShareActive: Reflect.get(raw, 'ScreenShareActive') === true,
    MdmDesktopControlPermitted: Reflect.get(raw, 'MdmDesktopControlPermitted') !== false,
    MdmPermissionCeiling: ceilingRaw ? readPermissionLevel(ceilingRaw) : null,
    MdmMaxLeaseDurationMs: typeof maxDurRaw === 'number' && Number.isFinite(maxDurRaw) ? maxDurRaw : null,
    PendingLease: isPlainRecord(pendingRaw) ? parseControlLease(pendingRaw) : null,
    ActiveLease: isPlainRecord(activeRaw) ? parseControlLease(activeRaw) : null,
    RemainingMs: typeof remainingRaw === 'number' && Number.isFinite(remainingRaw) ? remainingRaw : 0,
    ...(typeof lastReasonRaw === 'string' ? { LastTransitionReason: lastReasonRaw as ControlLeaseTransitionReason } : {}),
    PendingAuditCount: typeof auditCountRaw === 'number' && Number.isFinite(auditCountRaw) ? auditCountRaw : 0,
  };
}

function parseAuditEntry(raw: JsonObject): ControlAuditLogEntry | null {
  const auditId = Reflect.get(raw, 'AuditId');
  const sessionId = Reflect.get(raw, 'SessionId');
  const actor = Reflect.get(raw, 'Actor');
  const verb = Reflect.get(raw, 'ActionVerb');
  const summary = Reflect.get(raw, 'ActionSummary');
  const timestamp = Reflect.get(raw, 'TimestampIso');
  if (
    typeof auditId !== 'string' ||
    typeof sessionId !== 'string' ||
    typeof actor !== 'string' ||
    typeof verb !== 'string' ||
    typeof summary !== 'string' ||
    typeof timestamp !== 'string'
  ) {
    return null;
  }
  const leaseIdRaw = Reflect.get(raw, 'LeaseId');
  const actorKindRaw = Reflect.get(raw, 'ActorKind');
  const outcomeRaw = Reflect.get(raw, 'Outcome');
  return {
    AuditId: auditId,
    SessionId: sessionId,
    LeaseId: typeof leaseIdRaw === 'string' ? leaseIdRaw : null,
    Actor: actor,
    ActorKind:
      actorKindRaw === 'agent' || actorKindRaw === 'operator' || actorKindRaw === 'user' || actorKindRaw === 'system'
        ? actorKindRaw
        : 'system',
    PermissionTier: readPermissionLevel(Reflect.get(raw, 'PermissionTier')),
    ActionVerb: verb,
    ActionSummary: summary,
    Outcome:
      outcomeRaw === 'allowed' ||
      outcomeRaw === 'blocked' ||
      outcomeRaw === 'paused' ||
      outcomeRaw === 'revoked' ||
      outcomeRaw === 'approved' ||
      outcomeRaw === 'denied' ||
      outcomeRaw === 'error'
        ? (outcomeRaw as ControlAuditOutcome)
        : 'blocked',
    TimestampIso: timestamp,
  };
}
