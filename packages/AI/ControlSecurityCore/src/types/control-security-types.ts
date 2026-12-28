/**
 * @fileoverview Platform-agnostic L0 control security types for MemberJunction
 * browser extension and native OS desktop control.
 *
 * @module @memberjunction/ai-control-security-core
 */

/**
 * Organization-enforced 5-tier support & action permission ladder:
 * - `'Disabled'`: All perception, highlights, and actions are refused.
 * - `'SeeOnly'`: Read-only observation only; highlights and mutating verbs are refused.
 * - `'CoBrowseHighlight'`: Read-only observation plus non-mutating visual highlights/suggestions.
 * - `'ActWithApproval'`: Mutating actions permitted only with explicit per-action or guided approval.
 * - `'ActSupervised'`: Supervised autonomous mutating actions subject to active lease, guard, and kill-switch.
 */
export type SupportPermissionLevel =
    | 'Disabled'
    | 'SeeOnly'
    | 'CoBrowseHighlight'
    | 'ActWithApproval'
    | 'ActSupervised';

/**
 * Perception exposure ceiling aligned with Channels v2 (`none` < `state` < `pixels`).
 */
export type ControlExposureLevel = 'none' | 'state' | 'pixels';

/**
 * Category classification of a control verb against {@link SupportPermissionLadder}.
 */
export type SupportPermissionVerbCategory = 'read' | 'highlight' | 'mutating';

/**
 * Human-friendly desktop control tier labels mapping 1:1 onto {@link SupportPermissionLevel}.
 */
export type DesktopControlTier = 'off' | 'view-only' | 'suggest' | 'guided-click' | 'autonomous';

/**
 * Enterprise MDM managed policy payload enforcing immutable organization ceilings
 * across browser extensions and native desktop shells.
 */
export interface EnterpriseManagedPolicy {
    /** Enforced single MJAPI server URL; overrides user and profile server defaults when set. */
    LockedServerUrl?: string;
    /** Allowlist of permitted MJAPI server URLs when `LockedServerUrl` is unset. */
    AllowedServerUrls?: string[];
    /** Maximum {@link SupportPermissionLevel} allowed on managed devices. */
    LockedSupportPermissionCeiling?: SupportPermissionLevel;
    /** Maximum perception {@link ControlExposureLevel} allowed on managed devices. */
    LockedExposureCeiling?: ControlExposureLevel;
    /** Enterprise tenant / organization identifier bound to managed sessions. */
    TenantOrganizationID?: string;
    /** Explicit MDM toggle for OS-level desktop control; when `false`, desktop control is locked to `'Disabled'`. */
    AllowDesktopControl?: boolean;
    /** Maximum permitted desktop control lease duration in milliseconds under MDM policy. */
    MaxDesktopLeaseDurationMs?: number;
    /** Additional desktop app bundle IDs or process name wildcards blocked by SensitiveTargetGuard. */
    BlockedAppIdentifiers?: string[];
    /** Additional desktop window title wildcards blocked by SensitiveTargetGuard. */
    BlockedWindowTitlePatterns?: string[];
    /** Additional browser domain wildcard patterns blocked by SensitiveTargetGuard. */
    BlockedDomains?: string[];
}

/**
 * Input to {@link SupportPermissionLadder.Resolve}.
 */
export interface SupportPermissionCascadeInput {
    /** Brand/application default support permission level. */
    BrandDefaultLevel?: SupportPermissionLevel;
    /** User-requested level from a runtime toggle or persisted preference. */
    UserRequestedLevel?: SupportPermissionLevel;
    /** Non-overridable organization/MDM ceiling (`LockedSupportPermissionCeiling`). */
    EnterpriseCeiling?: SupportPermissionLevel | null;
}

/**
 * Resolved state returned by {@link SupportPermissionLadder.Resolve}.
 */
export interface SupportPermissionResolution {
    /** Effective permission level enforced at runtime. */
    EffectiveLevel: SupportPermissionLevel;
    /** Level requested before applying the enterprise ceiling. */
    RequestedLevel: SupportPermissionLevel;
    /** Active organization/MDM ceiling (`null` when unconstrained). */
    CeilingLevel: SupportPermissionLevel | null;
    /** True when the enterprise ceiling clamped a higher requested level. */
    ClampedByOrgCeiling: boolean;
    /** Whether read-only observation verbs are permitted. */
    AllowRead: boolean;
    /** Whether non-mutating visual highlight / suggestion verbs are permitted. */
    AllowHighlight: boolean;
    /** Whether mutating actions (click, type, key press, drag, scroll, navigate) are permitted. */
    AllowMutating: boolean;
    /** Whether explicit user confirmation is required before mutating verbs execute. */
    RequiresExplicitApproval: boolean;
    /** Human-readable explanation of the resolution. */
    Reason: string;
}

/**
 * Machine-readable refusal codes produced by {@link SupportPermissionLadder.EvaluateVerb}.
 */
export type SupportPermissionVerbErrorCode =
    | 'support_permission_disabled'
    | 'support_permission_mutating_blocked'
    | 'support_permission_highlight_blocked'
    | 'approval_required';

/**
 * Decision returned by {@link SupportPermissionLadder.EvaluateVerb}.
 */
export interface SupportPermissionVerbDecision {
    /** True when the verb is allowed to proceed to supervisor/adapter execution. */
    Allowed: boolean;
    /** Classified category of the evaluated verb. */
    Category: SupportPermissionVerbCategory;
    /** Effective permission level applied. */
    EffectiveLevel: SupportPermissionLevel;
    /** Machine-readable refusal code when `Allowed === false`. */
    ErrorCode?: SupportPermissionVerbErrorCode;
    /** Human- and model-readable explanation when `Allowed === false`. */
    Reason?: string;
}

/**
 * Result of resolving MDM server URL allowlist policy.
 */
export interface ManagedServerUrlPolicyResolution {
    EffectiveServerUrl: string | null;
    ServerUrlAllowed: boolean;
    ServerUrlLockedByManagedPolicy: boolean;
}

/**
 * Platform-agnostic input for MDM control policy resolution.
 */
export interface ControlPolicyCascadeInput {
    ManagedPolicy?: EnterpriseManagedPolicy | null;
    BrandDefaultExposure?: ControlExposureLevel;
    UserRequestedExposure?: ControlExposureLevel;
    BrandDefaultSupportPermission?: SupportPermissionLevel;
    UserRequestedSupportPermission?: SupportPermissionLevel;
    RequestedServerUrl?: string;
    BrandDefaultServerUrl?: string;
    /** When `true`, enforces `ManagedPolicy.AllowDesktopControl` in addition to `LockedSupportPermissionCeiling`. */
    IsDesktopControl?: boolean;
}

/**
 * Platform-agnostic resolved MDM control policy state.
 */
export interface ControlPolicyCascadeResolution {
    EffectiveExposure: ControlExposureLevel;
    ExposureLockedByManagedPolicy: boolean;
    EffectiveSupportPermission: SupportPermissionLevel;
    SupportPermissionCeiling: SupportPermissionLevel | null;
    SupportPermissionLockedByManagedPolicy: boolean;
    DesktopControlPermittedByPolicy: boolean;
    MaxDesktopLeaseDurationMs: number | null;
    EffectiveServerUrl: string | null;
    ServerUrlAllowed: boolean;
    ServerUrlLockedByManagedPolicy: boolean;
    TenantOrganizationID: string | null;
    ManagedPolicyActive: boolean;
}

/** Lifecycle status of an opt-in desktop control lease. */
export type ControlLeaseStatus = 'pending' | 'active' | 'paused' | 'revoked' | 'expired' | 'denied';

/** Machine-readable reason why a control lease was paused, denied, or revoked. */
export type ControlLeaseTransitionReason =
    | 'user-approved'
    | 'user-denied'
    | 'user-paused'
    | 'user-resumed'
    | 'user-stop'
    | 'kill-switch'
    | 'mouse-takeover'
    | 'lease-expired'
    | 'request-expired'
    | 'mdm-revoked'
    | 'mdm-blocked'
    | 'sensitive-app-guard'
    | 'session-ended'
    | 'permission-revoked';

/** Request to initiate a time-boxed opt-in control lease. */
export interface ControlLeaseRequest {
    readonly RequestId: string;
    readonly SessionId: string;
    readonly RequesterName: string;
    readonly RequesterId?: string;
    readonly RequesterKind: 'agent' | 'operator';
    readonly RequestedLevel: SupportPermissionLevel;
    readonly RequestedDurationMs?: number;
    readonly Reason?: string;
}

/** Active, pending, paused, or terminated time-boxed control lease record. */
export interface ControlLease {
    readonly LeaseId: string;
    readonly RequestId: string;
    readonly SessionId: string;
    readonly RequesterName: string;
    readonly RequesterId?: string;
    readonly RequesterKind: 'agent' | 'operator';
    readonly RequestedLevel: SupportPermissionLevel;
    readonly EffectiveLevel: SupportPermissionLevel;
    readonly ClampedByMdm: boolean;
    readonly Status: ControlLeaseStatus;
    readonly RequestedDurationMs: number;
    readonly ApprovedDurationMs: number;
    readonly RequestedAtEpochMs: number;
    readonly ApprovedAtEpochMs?: number;
    /** When a pending request stops waiting for an answer, or when an approved lease runs out. */
    readonly ExpiresAtEpochMs?: number;
    readonly PausedAtEpochMs?: number;
    readonly EndedAtEpochMs?: number;
    readonly LastTransitionReason?: ControlLeaseTransitionReason;
    readonly Reason?: string;
}

/** Lease action evaluation result returned by {@link ControlLeaseManager.EvaluateAction}. */
export interface ControlLeaseActionDecision {
    readonly Allowed: boolean;
    readonly LeaseId: string | null;
    readonly EffectiveLevel: SupportPermissionLevel;
    readonly Category: SupportPermissionVerbCategory;
    readonly RemainingMs: number;
    readonly ErrorCode?:
        | SupportPermissionVerbErrorCode
        | 'lease_not_active'
        | 'lease_paused'
        | 'lease_expired'
        | 'mdm_desktop_control_disabled';
    readonly Reason?: string;
}

/** Form or OS accessibility field descriptor evaluated by {@link SensitiveTargetGuard}. */
export interface SensitiveFieldDescriptor {
    TagName?: string;
    InputType?: string;
    Autocomplete?: string;
    Name?: string;
    Id?: string;
    AriaLabel?: string;
    Role?: string;
    Subrole?: string;
    IsPasswordField?: boolean;
    IsSecureTextField?: boolean;
}

/** Platform-agnostic OS accessibility tree node sanitized by {@link SensitiveTargetGuard.SanitizeAccessibilityTree}. */
export interface SensitiveAccessibilityTreeNode {
    readonly Role: string;
    readonly Subrole?: string;
    readonly Name?: string;
    readonly Value?: string;
    readonly IsPasswordField?: boolean;
    readonly Children?: readonly SensitiveAccessibilityTreeNode[];
}

/** Combined browser + desktop target context inspected by {@link SensitiveTargetGuard.EvaluateTarget}. */
export interface SensitiveTargetContext {
    readonly Url?: string;
    readonly Hostname?: string;
    readonly AppBundleId?: string;
    readonly ProcessName?: string;
    readonly AppName?: string;
    readonly WindowTitle?: string;
    readonly IsSecureDesktop?: boolean;
    readonly FocusedField?: SensitiveFieldDescriptor;
}

/** Classification category explaining why a target was blocked by {@link SensitiveTargetGuard}. */
export type SensitiveTargetBlockCategory =
    | 'secure-desktop'
    | 'blocked-app'
    | 'blocked-window-title'
    | 'blocked-domain'
    | 'password-field'
    | 'auth-or-mfa';

/** Decision returned by {@link SensitiveTargetGuard.EvaluateTarget}. */
export interface SensitiveTargetEvaluation {
    readonly Blocked: boolean;
    readonly Category?: SensitiveTargetBlockCategory;
    readonly MatchedPattern?: string;
    readonly Reason?: string;
}

/** Outcome of an audited control event. */
export type ControlAuditOutcome =
    | 'allowed'
    | 'blocked'
    | 'paused'
    | 'revoked'
    | 'approved'
    | 'denied'
    | 'error';

/** Immutable, redacted audit log entry emitted for every control lifecycle and input action. */
export interface ControlAuditLogEntry {
    readonly AuditId: string;
    readonly SessionId: string;
    readonly LeaseId: string | null;
    readonly Actor: string;
    readonly ActorKind: 'agent' | 'operator' | 'user' | 'system';
    readonly PermissionTier: SupportPermissionLevel;
    readonly ActionVerb: string;
    readonly ActionSummary: string;
    readonly TargetApp?: string;
    readonly TargetWindowTitle?: string;
    readonly TargetHostname?: string;
    readonly Outcome: ControlAuditOutcome;
    readonly ErrorCode?: string;
    readonly Reason?: string;
    readonly TimestampIso: string;
    readonly Metadata?: Readonly<Record<string, string | number | boolean>>;
}
