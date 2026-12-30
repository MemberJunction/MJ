/**
 * @fileoverview Time-boxed `ControlLeaseManager` enforcing ADR-6 explicit opt-in consent,
 * default-off posture, bounded lease durations (default 5 min, max 30 min), MDM ceilings,
 * pause/resume, expiry, and instant kill-switch revocation.
 *
 * @module @memberjunction/ai-control-security-core
 */

import type {
    ControlLease,
    ControlLeaseActionDecision,
    ControlLeaseRequest,
    ControlLeaseTransitionReason,
    EnterpriseManagedPolicy,
    SupportPermissionLevel,
} from '../types/control-security-types.js';
import { ControlPolicyCascade } from '../cascade/ControlPolicyCascade.js';
import { SupportPermissionLadder } from '../ladder/SupportPermissionLadder.js';

/** Default opt-in desktop control lease duration (5 minutes per ADR-6). */
export const DEFAULT_CONTROL_LEASE_DURATION_MS = 5 * 60 * 1000; // 5-minute default opt-in consent duration per ADR-6

/** Minimum permitted opt-in desktop control lease duration (1 minute). */
export const MIN_CONTROL_LEASE_DURATION_MS = 60 * 1000; // 1-minute lower bound for interactive control leases

/** Hard maximum opt-in desktop control lease duration (30 minutes per ADR-6). */
export const MAX_CONTROL_LEASE_DURATION_MS = 30 * 60 * 1000; // 30-minute hard upper bound per ADR-6 safety mandate

/** Time a consent request waits for the user's answer before it ends. */
export const CONTROL_LEASE_REQUEST_TTL_MS = 2 * 60 * 1000; // 2 minutes to read the tiers and pick a duration, the same upper bound as MAX_APPROVAL_TTL_MS

/** Options configuring {@link ControlLeaseManager}. */
export interface ControlLeaseManagerOptions {
    /** Optional Enterprise MDM policy enforced on every request, approval, and action check. */
    ManagedPolicy?: EnterpriseManagedPolicy | null;
    /** Injectable monotonic/wall clock function returning epoch milliseconds (defaults to `Date.now`). */
    Clock?: () => number;
    /** Optional deterministic lease ID generator (defaults to timestamp + counter). */
    GenerateLeaseId?: () => string;
    /** Called with each consent request that ends because nobody answered it in time. */
    OnRequestExpired?: (lease: ControlLease) => void;
}

/** Approval overrides supplied when the user confirms the opt-in modal. */
export interface ControlLeaseApprovalOptions {
    /** Optional tier selected by the user in the opt-in modal (clamped to MDM ceiling). */
    ApprovedLevel?: SupportPermissionLevel;
    /** Optional duration selected by the user in the opt-in modal (clamped to `[1 min, 30 min]` and MDM max). */
    DurationMs?: number;
    /** Optional main-process-minted `LeaseId` required to match the pending lease before approval. */
    ExpectedLeaseId?: string;
}

/**
 * Pure-TS state machine managing time-boxed user-approved desktop control leases.
 *
 * Invariants:
 * - Default state is ALWAYS off (`ActiveLease === null`).
 * - A lease cannot become `'active'` without an explicit {@link ApproveLease} call.
 * - Expired, paused, denied, or revoked leases deterministically reject every action.
 * - A consent request waits at most {@link CONTROL_LEASE_REQUEST_TTL_MS}. After that it cannot be approved and no longer
 *   blocks a new request.
 * - MDM policy ceilings (`AllowDesktopControl === false`, `LockedSupportPermissionCeiling`,
 *   `MaxDesktopLeaseDurationMs`) can only restrict, never widen, requested permissions.
 */
export class ControlLeaseManager {
    private managedPolicy: EnterpriseManagedPolicy | null;
    private readonly clock: () => number;
    private readonly generateLeaseId: () => string;
    private readonly onRequestExpired?: (lease: ControlLease) => void;
    private sequence = 0;
    private generation = 0;
    private readonly usedRequestIds = new Set<string>();

    private pendingLease: ControlLease | null = null;
    private activeLease: ControlLease | null = null;
    private lastEndedLease: ControlLease | null = null;

    public constructor(options: ControlLeaseManagerOptions = {}) {
        this.managedPolicy = options.ManagedPolicy ?? null;
        this.clock = options.Clock ?? (() => Date.now());
        this.generateLeaseId =
            options.GenerateLeaseId ??
            (() => {
                this.sequence += 1;
                return `lease-${this.clock()}-${this.sequence}`;
            });
        this.onRequestExpired = options.OnRequestExpired;
    }

    /**
     * Monotonic generation counter incremented synchronously on every lease state transition, except when a pending
     * request is denied or expires while another lease is active.
     */
    public get Generation(): number {
        return this.generation;
    }

    /** Current MDM managed policy enforced by this manager. */
    public get ManagedPolicy(): EnterpriseManagedPolicy | null {
        return this.managedPolicy;
    }

    /**
     * Updates the enforced MDM policy at runtime. Evaluates both any pending consent request
     * and any active/paused lease, immediately denying/revoking or clamping them to the new policy.
     */
    public SetManagedPolicy(policy: EnterpriseManagedPolicy | null): void {
        this.managedPolicy = policy;
        this.reconcilePendingLeaseWithPolicy();
        this.reconcileActiveLeaseWithPolicy();
    }

    /** Returns the opt-in consent request that waits for an answer, if any. A request whose waiting time is over is not returned. */
    public get PendingLease(): ControlLease | null {
        if (!this.pendingLease || hasReachedExpiry(this.pendingLease, this.clock())) {
            return null;
        }
        return { ...this.pendingLease };
    }

    /** Returns the most recently terminated (revoked, expired, or denied) lease, if any. */
    public get LastEndedLease(): ControlLease | null {
        return this.lastEndedLease ? { ...this.lastEndedLease } : null;
    }

    /**
     * Returns the current active or paused lease after checking clock expiration.
     * Automatically transitions expired leases to `'expired'` and clears `activeLease`.
     */
    public GetActiveLease(nowMs: number = this.clock()): ControlLease | null {
        if (!this.activeLease) {
            return null;
        }
        if (hasReachedExpiry(this.activeLease, nowMs)) {
            this.lastEndedLease = {
                ...this.activeLease,
                Status: 'expired',
                EndedAtEpochMs: nowMs,
                LastTransitionReason: 'lease-expired',
            };
            this.generation += 1;
            this.activeLease = null;
            return null;
        }
        return { ...this.activeLease };
    }

    /** Returns remaining milliseconds on the active/paused lease, or `0` when inactive/expired. */
    public GetRemainingMs(nowMs: number = this.clock()): number {
        const lease = this.GetActiveLease(nowMs);
        if (!lease || lease.ExpiresAtEpochMs === undefined) {
            return 0;
        }
        return Math.max(0, lease.ExpiresAtEpochMs - nowMs);
    }

    /**
     * Ends the pending consent request if its waiting time is over and returns it, otherwise returns `null`.
     * {@link RequestLease}, {@link ApproveLease} and {@link DenyLease} call this first.
     */
    public ExpirePendingLease(): ControlLease | null {
        const now = this.clock();
        if (!this.pendingLease || !hasReachedExpiry(this.pendingLease, now)) {
            return null;
        }
        const expired = this.endPendingLease(this.pendingLease, 'expired', 'request-expired', now);
        this.onRequestExpired?.(expired);
        return expired;
    }

    /**
     * Creates a pending opt-in consent request that waits at most {@link CONTROL_LEASE_REQUEST_TTL_MS} for an answer.
     * Immediately fails closed as `'denied'` if MDM forbids desktop control or clamps the effective tier to `'Disabled'`.
     */
    public RequestLease(request: ControlLeaseRequest): ControlLease {
        this.ExpirePendingLease();
        if (this.pendingLease !== null) {
            throw new Error(
                `A desktop control lease request is already pending (RequestId "${this.pendingLease.RequestId}", LeaseId "${this.pendingLease.LeaseId}").`
            );
        }
        if (this.usedRequestIds.has(request.RequestId)) {
            throw new Error(
                `Desktop control RequestId "${request.RequestId}" has already been used.`
            );
        }
        this.usedRequestIds.add(request.RequestId);

        const now = this.clock();
        const requestedLevel = SupportPermissionLadder.NormalizeLevel(request.RequestedLevel, 'Disabled');
        const policy = this.resolvePolicyForLevel(requestedLevel);
        const clampedDuration = this.clampDurationMs(
            request.RequestedDurationMs ?? DEFAULT_CONTROL_LEASE_DURATION_MS,
            policy.MaxDesktopLeaseDurationMs
        );
        const leaseId = this.generateLeaseId();
        const clampedByMdm =
            policy.SupportPermissionCeiling !== null &&
            SupportPermissionLadder.RankOf(policy.EffectiveSupportPermission) <
                SupportPermissionLadder.RankOf(requestedLevel);

        if (!policy.DesktopControlPermittedByPolicy || policy.EffectiveSupportPermission === 'Disabled') {
            const denied: ControlLease = {
                LeaseId: leaseId,
                RequestId: request.RequestId,
                SessionId: request.SessionId,
                RequesterName: request.RequesterName,
                ...(request.RequesterId ? { RequesterId: request.RequesterId } : {}),
                RequesterKind: request.RequesterKind,
                RequestedLevel: requestedLevel,
                EffectiveLevel: 'Disabled',
                ClampedByMdm: true,
                Status: 'denied',
                RequestedDurationMs: clampedDuration,
                ApprovedDurationMs: 0,
                RequestedAtEpochMs: now,
                EndedAtEpochMs: now,
                LastTransitionReason: 'mdm-blocked',
                Reason: request.Reason,
            };
            this.generation += 1;
            this.lastEndedLease = denied;
            return { ...denied };
        }

        const pending: ControlLease = {
            LeaseId: leaseId,
            RequestId: request.RequestId,
            SessionId: request.SessionId,
            RequesterName: request.RequesterName,
            ...(request.RequesterId ? { RequesterId: request.RequesterId } : {}),
            RequesterKind: request.RequesterKind,
            RequestedLevel: requestedLevel,
            EffectiveLevel: policy.EffectiveSupportPermission,
            ClampedByMdm: clampedByMdm,
            Status: 'pending',
            RequestedDurationMs: clampedDuration,
            ApprovedDurationMs: 0,
            RequestedAtEpochMs: now,
            ExpiresAtEpochMs: now + CONTROL_LEASE_REQUEST_TTL_MS,
            ...(request.Reason ? { Reason: request.Reason } : {}),
        };
        this.pendingLease = pending;
        return { ...pending };
    }

    /**
     * Explicitly approves a pending consent request, starting the time-boxed active lease clock.
     * Re-validates MDM policy ceilings and duration bounds before activating.
     */
    public ApproveLease(requestId: string, options: ControlLeaseApprovalOptions = {}): ControlLease {
        this.ExpirePendingLease();
        if (!this.pendingLease || this.pendingLease.RequestId !== requestId) {
            throw new Error(`No pending desktop control request found for RequestId "${requestId}".`);
        }
        if (options.ExpectedLeaseId !== undefined && this.pendingLease.LeaseId !== options.ExpectedLeaseId) {
            throw new Error(
                `Pending desktop control LeaseId mismatch for RequestId "${requestId}".`
            );
        }
        const pending = this.pendingLease;
        this.pendingLease = null;

        const now = this.clock();
        const chosenLevel = options.ApprovedLevel
            ? SupportPermissionLadder.NormalizeLevel(options.ApprovedLevel, 'Disabled')
            : pending.EffectiveLevel;
        const policy = this.resolvePolicyForLevel(chosenLevel);
        const approvedDuration = this.clampDurationMs(
            options.DurationMs ?? pending.RequestedDurationMs,
            policy.MaxDesktopLeaseDurationMs
        );

        if (!policy.DesktopControlPermittedByPolicy || policy.EffectiveSupportPermission === 'Disabled') {
            const denied: ControlLease = {
                ...pending,
                EffectiveLevel: 'Disabled',
                ClampedByMdm: true,
                Status: 'denied',
                ApprovedDurationMs: 0,
                EndedAtEpochMs: now,
                LastTransitionReason: 'mdm-blocked',
            };
            this.generation += 1;
            this.lastEndedLease = denied;
            return { ...denied };
        }

        const priorActive = this.GetActiveLease(now);
        if (priorActive) {
            this.lastEndedLease = {
                ...priorActive,
                Status: 'revoked',
                EndedAtEpochMs: now,
                LastTransitionReason: 'session-ended',
            };
            this.generation += 1;
            this.activeLease = null;
        }

        const active: ControlLease = {
            ...pending,
            EffectiveLevel: policy.EffectiveSupportPermission,
            ClampedByMdm:
                pending.ClampedByMdm ||
                SupportPermissionLadder.RankOf(policy.EffectiveSupportPermission) <
                    SupportPermissionLadder.RankOf(chosenLevel),
            Status: 'active',
            ApprovedDurationMs: approvedDuration,
            ApprovedAtEpochMs: now,
            ExpiresAtEpochMs: now + approvedDuration,
            LastTransitionReason: 'user-approved',
        };
        this.generation += 1;
        this.activeLease = active;
        return { ...active };
    }

    /**
     * Explicitly denies a pending consent request. An active lease that has not expired keeps its authority,
     * so {@link Generation} does not move while one exists.
     */
    public DenyLease(
        requestId: string,
        reason: ControlLeaseTransitionReason = 'user-denied',
        expectedLeaseId?: string
    ): ControlLease | null {
        this.ExpirePendingLease();
        if (!this.pendingLease || this.pendingLease.RequestId !== requestId) {
            return null;
        }
        if (expectedLeaseId !== undefined && this.pendingLease.LeaseId !== expectedLeaseId) {
            throw new Error(
                `Pending desktop control LeaseId mismatch for RequestId "${requestId}".`
            );
        }
        return this.endPendingLease(this.pendingLease, 'denied', reason, this.clock());
    }

    /** Pauses the currently active lease (blocking all OS input until resumed or revoked). */
    public PauseLease(reason: ControlLeaseTransitionReason = 'user-paused'): ControlLease | null {
        const current = this.GetActiveLease();
        if (!current) {
            return null;
        }
        if (current.Status === 'paused') {
            return { ...current };
        }
        const paused: ControlLease = {
            ...current,
            Status: 'paused',
            PausedAtEpochMs: this.clock(),
            LastTransitionReason: reason,
        };
        this.generation += 1;
        this.activeLease = paused;
        return { ...paused };
    }

    /** Resumes a paused lease if it has not expired and MDM policy still permits it. */
    public ResumeLease(): ControlLease | null {
        const current = this.GetActiveLease();
        if (!current || current.Status !== 'paused') {
            return current;
        }
        const policy = this.resolvePolicyForLevel(current.EffectiveLevel);
        if (!policy.DesktopControlPermittedByPolicy || policy.EffectiveSupportPermission === 'Disabled') {
            this.RevokeLease('mdm-revoked');
            return null;
        }
        const resumed: ControlLease = {
            ...current,
            EffectiveLevel: policy.EffectiveSupportPermission,
            Status: 'active',
            PausedAtEpochMs: undefined,
            LastTransitionReason: 'user-resumed',
        };
        this.generation += 1;
        this.activeLease = resumed;
        return { ...resumed };
    }

    /** Immediately revokes any active, paused, or pending lease (kill-switch / Stop Now). */
    public RevokeLease(reason: ControlLeaseTransitionReason = 'user-stop'): ControlLease | null {
        const now = this.clock();
        const target = this.activeLease ?? this.pendingLease;
        this.generation += 1;
        this.activeLease = null;
        this.pendingLease = null;
        if (!target) {
            return null;
        }
        const revoked: ControlLease = {
            ...target,
            Status: 'revoked',
            EndedAtEpochMs: now,
            LastTransitionReason: reason,
        };
        this.lastEndedLease = revoked;
        return { ...revoked };
    }

    /**
     * Evaluates whether a desktop/browser verb may execute right now.
     * Enforces: active unexpired non-paused lease + MDM policy + {@link SupportPermissionLadder}.
     */
    public EvaluateAction(
        verbName: string,
        options?: {
            ApprovedByUser?: boolean;
            NowMs?: number;
        }
    ): ControlLeaseActionDecision {
        const now = options?.NowMs ?? this.clock();
        const category = SupportPermissionLadder.GetVerbCategory(verbName);
        const policyCheck = ControlPolicyCascade.ResolveManagedPolicy({
            ManagedPolicy: this.managedPolicy,
            IsDesktopControl: true,
        });
        if (!policyCheck.DesktopControlPermittedByPolicy) {
            return {
                Allowed: false,
                LeaseId: null,
                EffectiveLevel: 'Disabled',
                Category: category,
                RemainingMs: 0,
                ErrorCode: 'mdm_desktop_control_disabled',
                Reason: 'Desktop control is disabled by organization MDM policy.',
            };
        }

        const hadLeaseBeforeExpiryCheck = this.activeLease !== null;
        const lease = this.GetActiveLease(now);
        if (!lease) {
            return {
                Allowed: false,
                LeaseId: null,
                EffectiveLevel: 'Disabled',
                Category: category,
                RemainingMs: 0,
                ErrorCode: hadLeaseBeforeExpiryCheck ? 'lease_expired' : 'lease_not_active',
                Reason: hadLeaseBeforeExpiryCheck
                    ? 'Desktop control lease has expired; explicit user re-approval is required.'
                    : 'No active user-approved desktop control lease.',
            };
        }

        const remainingMs = Math.max(0, (lease.ExpiresAtEpochMs ?? now) - now);
        if (lease.Status === 'paused') {
            return {
                Allowed: false,
                LeaseId: lease.LeaseId,
                EffectiveLevel: lease.EffectiveLevel,
                Category: category,
                RemainingMs: remainingMs,
                ErrorCode: 'lease_paused',
                Reason: 'Desktop control lease is currently paused.',
            };
        }

        const verbDecision = SupportPermissionLadder.EvaluateVerb(verbName, lease.EffectiveLevel, {
            EnterpriseCeiling: policyCheck.SupportPermissionCeiling,
            ApprovedByUser: options?.ApprovedByUser,
        });
        return {
            Allowed: verbDecision.Allowed,
            LeaseId: lease.LeaseId,
            EffectiveLevel: verbDecision.EffectiveLevel,
            Category: verbDecision.Category,
            RemainingMs: remainingMs,
            ...(verbDecision.ErrorCode ? { ErrorCode: verbDecision.ErrorCode } : {}),
            ...(verbDecision.Reason ? { Reason: verbDecision.Reason } : {}),
        };
    }

    /** Ends a pending request without control. {@link Generation} moves only when no other lease is active. */
    private endPendingLease(
        pending: ControlLease,
        status: 'denied' | 'expired',
        reason: ControlLeaseTransitionReason,
        nowMs: number
    ): ControlLease {
        const ended: ControlLease = {
            ...pending,
            EffectiveLevel: 'Disabled',
            Status: status,
            ApprovedDurationMs: 0,
            EndedAtEpochMs: nowMs,
            LastTransitionReason: reason,
        };
        if (!this.GetActiveLease(nowMs)) {
            this.generation += 1;
        }
        this.pendingLease = null;
        this.lastEndedLease = ended;
        return { ...ended };
    }

    private reconcilePendingLeaseWithPolicy(): void {
        if (!this.pendingLease) {
            return;
        }
        const pending = this.pendingLease;
        const resolved = this.resolvePolicyForLevel(pending.EffectiveLevel);
        if (!resolved.DesktopControlPermittedByPolicy || resolved.EffectiveSupportPermission === 'Disabled') {
            const now = this.clock();
            this.lastEndedLease = {
                ...pending,
                EffectiveLevel: 'Disabled',
                ClampedByMdm: true,
                Status: 'denied',
                ApprovedDurationMs: 0,
                EndedAtEpochMs: now,
                LastTransitionReason: 'mdm-blocked',
            };
            this.generation += 1;
            this.pendingLease = null;
            return;
        }
        const clampedDuration = this.clampDurationMs(pending.RequestedDurationMs, resolved.MaxDesktopLeaseDurationMs);
        const levelTightened = resolved.EffectiveSupportPermission !== pending.EffectiveLevel;
        const durationTightened = clampedDuration < pending.RequestedDurationMs;
        if (levelTightened || durationTightened) {
            this.pendingLease = {
                ...pending,
                EffectiveLevel: resolved.EffectiveSupportPermission,
                RequestedDurationMs: clampedDuration,
                ClampedByMdm: true,
            };
            this.generation += 1;
        }
    }

    private reconcileActiveLeaseWithPolicy(): void {
        const current = this.GetActiveLease();
        if (!current) {
            return;
        }
        const resolved = this.resolvePolicyForLevel(current.EffectiveLevel);
        if (!resolved.DesktopControlPermittedByPolicy || resolved.EffectiveSupportPermission === 'Disabled') {
            this.RevokeLease('mdm-revoked');
            return;
        }
        const now = this.clock();
        let nextExpiresAt = current.ExpiresAtEpochMs;
        if (resolved.MaxDesktopLeaseDurationMs !== null && current.ExpiresAtEpochMs !== undefined) {
            const maxAllowedExpiry = now + this.clampDurationMs(resolved.MaxDesktopLeaseDurationMs, resolved.MaxDesktopLeaseDurationMs);
            if (current.ExpiresAtEpochMs > maxAllowedExpiry) {
                nextExpiresAt = maxAllowedExpiry;
            }
        }
        if (resolved.EffectiveSupportPermission !== current.EffectiveLevel || nextExpiresAt !== current.ExpiresAtEpochMs) {
            this.activeLease = {
                ...current,
                EffectiveLevel: resolved.EffectiveSupportPermission,
                ...(nextExpiresAt !== undefined ? { ExpiresAtEpochMs: nextExpiresAt } : {}),
                ClampedByMdm: true,
            };
            this.generation += 1;
        }
    }

    private resolvePolicyForLevel(level: SupportPermissionLevel) {
        return ControlPolicyCascade.ResolveManagedPolicy({
            ManagedPolicy: this.managedPolicy,
            BrandDefaultSupportPermission: 'Disabled',
            UserRequestedSupportPermission: level,
            IsDesktopControl: true,
        });
    }

    private clampDurationMs(requestedMs: number, mdmMaxMs: number | null): number {
        const safeRequested =
            Number.isFinite(requestedMs) && requestedMs > 0
                ? Math.floor(requestedMs)
                : DEFAULT_CONTROL_LEASE_DURATION_MS;
        const upperBound =
            mdmMaxMs !== null
                ? Math.min(MAX_CONTROL_LEASE_DURATION_MS, Math.max(MIN_CONTROL_LEASE_DURATION_MS, mdmMaxMs))
                : MAX_CONTROL_LEASE_DURATION_MS;
        return Math.min(upperBound, Math.max(MIN_CONTROL_LEASE_DURATION_MS, safeRequested));
    }
}

function hasReachedExpiry(lease: ControlLease, nowMs: number): boolean {
    return lease.ExpiresAtEpochMs !== undefined && nowMs >= lease.ExpiresAtEpochMs;
}
