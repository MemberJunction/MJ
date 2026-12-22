/**
 * @fileoverview Pure IPC serializers for desktop control leases, host state snapshots,
 * audit log entries, and action execution results.
 */

import type {
    ControlAuditLogEntry,
    ControlAuditOutcome,
    ControlLease,
    SupportPermissionLevel,
} from '@memberjunction/ai-control-security-core';
import type { JsonObject, JsonValue, RuntimeValue } from '@memberjunction/interactive-component-types';
import type {
    DesktopAccessibilityNode,
    DesktopActiveWindowInfo,
    DesktopControlActionResult,
    DesktopControlStateSnapshot,
} from './desktop-control-contracts.js';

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
    if (snapshot.SharedDisplayBounds) {
        obj.SharedDisplayBounds = serializeDisplayBoundsRecord(snapshot.SharedDisplayBounds);
    }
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

/** Deserializes a persisted JSON string into validated {@link ControlAuditLogEntry} records. */
export function DeserializeControlAuditEntries(raw: string): ControlAuditLogEntry[] {
    const parsed = JSON.parse(raw) as JsonValue;
    if (!Array.isArray(parsed)) {
        return [];
    }
    const entries: ControlAuditLogEntry[] = [];
    for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            continue;
        }
        const entry = deserializeSingleAuditEntry(item);
        if (entry) {
            entries.push(entry);
        }
    }
    return entries;
}

function deserializeSingleAuditEntry(item: JsonObject): ControlAuditLogEntry | null {
    const auditId = Reflect.get(item, 'AuditId');
    const sessionId = Reflect.get(item, 'SessionId');
    const actor = Reflect.get(item, 'Actor');
    const actionVerb = Reflect.get(item, 'ActionVerb');
    const actionSummary = Reflect.get(item, 'ActionSummary');
    const timestampIso = Reflect.get(item, 'TimestampIso');
    if (
        typeof auditId !== 'string' ||
        typeof sessionId !== 'string' ||
        typeof actor !== 'string' ||
        typeof actionVerb !== 'string' ||
        typeof actionSummary !== 'string' ||
        typeof timestampIso !== 'string'
    ) {
        return null;
    }
    const leaseIdRaw = Reflect.get(item, 'LeaseId');
    const targetApp = Reflect.get(item, 'TargetApp');
    const targetTitle = Reflect.get(item, 'TargetWindowTitle');
    const targetHostname = Reflect.get(item, 'TargetHostname');
    const errorCode = Reflect.get(item, 'ErrorCode');
    const reason = Reflect.get(item, 'Reason');
    return {
        AuditId: auditId,
        SessionId: sessionId,
        LeaseId: typeof leaseIdRaw === 'string' ? leaseIdRaw : null,
        Actor: actor,
        ActorKind: parseAuditActorKind(Reflect.get(item, 'ActorKind')),
        PermissionTier: parsePermissionTier(Reflect.get(item, 'PermissionTier')),
        ActionVerb: actionVerb,
        ActionSummary: actionSummary,
        ...(typeof targetApp === 'string' ? { TargetApp: targetApp } : {}),
        ...(typeof targetTitle === 'string' ? { TargetWindowTitle: targetTitle } : {}),
        ...(typeof targetHostname === 'string' ? { TargetHostname: targetHostname } : {}),
        Outcome: parseAuditOutcome(Reflect.get(item, 'Outcome')),
        ...(typeof errorCode === 'string' ? { ErrorCode: errorCode } : {}),
        ...(typeof reason === 'string' ? { Reason: reason } : {}),
        TimestampIso: timestampIso,
    };
}

function parseAuditActorKind(val: RuntimeValue): 'agent' | 'operator' | 'user' | 'system' {
    if (val === 'agent' || val === 'operator' || val === 'user' || val === 'system') {
        return val;
    }
    return 'system';
}

function parsePermissionTier(val: RuntimeValue): SupportPermissionLevel {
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

function parseAuditOutcome(val: RuntimeValue): ControlAuditOutcome {
    if (
        val === 'allowed' ||
        val === 'blocked' ||
        val === 'paused' ||
        val === 'revoked' ||
        val === 'approved' ||
        val === 'denied' ||
        val === 'error'
    ) {
        return val;
    }
    return 'blocked';
}

/** Serializes a {@link DesktopControlActionResult} into a plain {@link JsonObject} for IPC delivery. */
export function SerializeDesktopControlActionResult(result: DesktopControlActionResult): JsonObject {
    const obj: JsonObject = {
        Allowed: result.Allowed,
        Executed: result.Executed,
        AuditId: result.AuditId,
    };
    if (result.ErrorCode !== undefined) {
        obj.ErrorCode = result.ErrorCode;
    }
    if (result.Reason !== undefined) {
        obj.Reason = result.Reason;
    }
    if (result.ScreenshotBase64 !== undefined) {
        obj.ScreenshotBase64 = result.ScreenshotBase64;
    }
    if (result.ActiveWindow !== undefined) {
        obj.ActiveWindow = serializeActiveWindowInfo(result.ActiveWindow);
    }
    if (result.AccessibilityTree !== undefined) {
        obj.AccessibilityTree = result.AccessibilityTree ? serializeAccessibilityNode(result.AccessibilityTree) : null;
    }
    if (result.SharedDisplayBounds) {
        obj.SharedDisplayBounds = serializeDisplayBoundsRecord(result.SharedDisplayBounds);
    }
    if (result.WindowMoved !== undefined) {
        obj.WindowMoved = result.WindowMoved;
    }
    if (result.ValueUpdated !== undefined) {
        obj.ValueUpdated = result.ValueUpdated;
    }
    if (result.AppliedValue !== undefined) {
        obj.AppliedValue = result.AppliedValue;
    }
    return obj;
}

function serializeActiveWindowInfo(info: DesktopActiveWindowInfo): JsonObject {
    const obj: JsonObject = {
        AppName: info.AppName,
        WindowTitle: info.WindowTitle,
        IsSecureDesktop: info.IsSecureDesktop,
    };
    if (info.BundleId !== undefined) {
        obj.BundleId = info.BundleId;
    }
    if (info.ProcessName !== undefined) {
        obj.ProcessName = info.ProcessName;
    }
    if (info.ProcessId !== undefined) {
        obj.ProcessId = info.ProcessId;
    }
    if (info.FocusedElementRole !== undefined) {
        obj.FocusedElementRole = info.FocusedElementRole;
    }
    if (info.FocusedElementSubrole !== undefined) {
        obj.FocusedElementSubrole = info.FocusedElementSubrole;
    }
    if (info.FocusedElementLabel !== undefined) {
        obj.FocusedElementLabel = info.FocusedElementLabel;
    }
    if (info.IsFocusedElementPassword !== undefined) {
        obj.IsFocusedElementPassword = info.IsFocusedElementPassword;
    }
    if (info.Bounds !== undefined) {
        obj.Bounds = {
            X: info.Bounds.X,
            Y: info.Bounds.Y,
            Width: info.Bounds.Width,
            Height: info.Bounds.Height,
        };
    }
    return obj;
}

function serializeDisplayBoundsRecord(bounds: {
    readonly X: number;
    readonly Y: number;
    readonly Width: number;
    readonly Height: number;
    readonly ScaleFactor?: number;
    readonly DisplayId?: string;
}): JsonObject {
    const out: JsonObject = {
        X: bounds.X,
        Y: bounds.Y,
        Width: bounds.Width,
        Height: bounds.Height,
    };
    if (bounds.ScaleFactor !== undefined) {
        out.ScaleFactor = bounds.ScaleFactor;
    }
    if (bounds.DisplayId !== undefined) {
        out.DisplayId = bounds.DisplayId;
    }
    return out;
}

function serializeAccessibilityNode(node: DesktopAccessibilityNode): JsonObject {
    const obj: JsonObject = {
        Role: node.Role,
    };
    if (node.Subrole !== undefined) {
        obj.Subrole = node.Subrole;
    }
    if (node.Name !== undefined) {
        obj.Name = node.Name;
    }
    if (node.Description !== undefined) {
        obj.Description = node.Description;
    }
    if (node.Value !== undefined) {
        obj.Value = node.Value;
    }
    if (node.MinValue !== undefined) {
        obj.MinValue = node.MinValue;
    }
    if (node.MaxValue !== undefined) {
        obj.MaxValue = node.MaxValue;
    }
    if (node.Enabled !== undefined) {
        obj.Enabled = node.Enabled;
    }
    if (node.Focused !== undefined) {
        obj.Focused = node.Focused;
    }
    if (node.Selected !== undefined) {
        obj.Selected = node.Selected;
    }
    if (node.IsPasswordField !== undefined) {
        obj.IsPasswordField = node.IsPasswordField;
    }
    if (node.Bounds !== undefined) {
        obj.Bounds = {
            X: node.Bounds.X,
            Y: node.Bounds.Y,
            Width: node.Bounds.Width,
            Height: node.Bounds.Height,
        };
    }
    if (node.Children && node.Children.length > 0) {
        obj.Children = node.Children.map(serializeAccessibilityNode);
    }
    return obj;
}
