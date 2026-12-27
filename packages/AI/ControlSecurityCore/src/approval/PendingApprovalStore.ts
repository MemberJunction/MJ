/**
 * @fileoverview Host-owned pending approval store for per-action Guided Click / ActWithApproval
 * decisions. Enforces exact-action binding, cross-user and cross-target isolation, TTL expiry,
 * generation invalidation, and synchronous one-shot consumption.
 *
 * @module @memberjunction/ai-control-security-core
 */

/** Default lifetime for a pending user action approval before it expires automatically. */
export const DEFAULT_APPROVAL_TTL_MS = 30_000; // 30s interactive confirmation window before stale prompt expires

/** Maximum permitted lifetime for a single pending action approval. */
export const MAX_APPROVAL_TTL_MS = 120_000; // 2-minute hard upper bound for one-shot action approval validity

/** Minimum permitted lifetime for a single pending action approval. */
export const MIN_APPROVAL_TTL_MS = 1_000; // 1-second minimum TTL to avoid instant expiry races

/** Lifecycle status of a host-owned pending approval record. */
export type PendingApprovalStatus =
    | 'pending'
    | 'approved'
    | 'denied'
    | 'consumed'
    | 'expired'
    | 'revoked';

/** Exact host-bound context tying a pending approval to one user, target, observation, and action. */
export interface PendingApprovalBinding {
    readonly PrincipalID: string;
    readonly WorkspaceID: string;
    readonly CallID: string;
    readonly LeaseID: string;
    readonly Generation: number;
    readonly ObservationID: string;
    readonly ActionVerb: string;
    /** Canonical/private operation fingerprint (never stores raw typed text or secrets). */
    readonly OperationFingerprint: string;
    readonly DestinationID: string;
    readonly EffectID: string;
}

/** Narrow context verified when trusted host chrome records an Approve or Deny decision. */
export interface PendingApprovalDecisionContext {
    readonly PrincipalID: string;
    readonly WorkspaceID: string;
    readonly CallID: string;
    readonly LeaseID: string;
    readonly Generation: number;
}

/** Immutable snapshot of a host-owned pending approval record. */
export interface PendingApprovalRecord extends PendingApprovalBinding {
    readonly ApprovalID: string;
    readonly Status: PendingApprovalStatus;
    readonly CreatedAtEpochMs: number;
    readonly ExpiresAtEpochMs: number;
    readonly DecidedAtEpochMs?: number;
    readonly ConsumedAtEpochMs?: number;
}

/** Options configuring {@link PendingApprovalStore}. */
export interface PendingApprovalStoreOptions {
    readonly Clock?: () => number;
    readonly GenerateApprovalId?: () => string;
}

/** Options supplied when creating a new pending approval record. */
export interface CreatePendingApprovalOptions {
    readonly TtlMs?: number;
}

/** Result of recording a trusted user Approve/Deny decision. */
export interface PendingApprovalDecisionResult {
    readonly Accepted: boolean;
    readonly Reason?: 'not_found' | 'already_decided' | 'expired' | 'revoked' | 'context_mismatch';
    readonly Record?: PendingApprovalRecord;
}

/** Result of attempting synchronous one-shot consumption before input dispatch. */
export interface ConsumeApprovalResult {
    readonly Allowed: boolean;
    readonly Reason?:
        | 'not_found'
        | 'not_approved'
        | 'already_consumed'
        | 'expired'
        | 'revoked'
        | 'binding_mismatch';
    readonly Record?: PendingApprovalRecord;
}

/**
 * Host-owned store of single-use pending action approvals.
 */
export class PendingApprovalStore {
    private readonly clock: () => number;
    private readonly generateApprovalId: () => string;
    private readonly records = new Map<string, PendingApprovalRecord>();
    private sequence = 0;

    public constructor(options: PendingApprovalStoreOptions = {}) {
        this.clock = options.Clock ?? (() => Date.now());
        this.generateApprovalId =
            options.GenerateApprovalId ??
            (() => {
                this.sequence += 1;
                return `appr-${this.clock()}-${this.sequence}`;
            });
    }

    /** Creates a host-owned pending approval bound to one exact observation and operation. */
    public CreatePendingApproval(
        binding: PendingApprovalBinding,
        options: CreatePendingApprovalOptions = {}
    ): PendingApprovalRecord {
        const now = this.clock();
        const ttl = this.clampTtlMs(options.TtlMs ?? DEFAULT_APPROVAL_TTL_MS);
        const approvalId = this.generateApprovalId();
        const record: PendingApprovalRecord = Object.freeze({
            ...binding,
            ApprovalID: approvalId,
            Status: 'pending',
            CreatedAtEpochMs: now,
            ExpiresAtEpochMs: now + ttl,
        });
        this.records.set(approvalId, record);
        return record;
    }

    /** Returns the current immutable record snapshot (updating status to `'expired'` if past TTL). */
    public GetApproval(approvalId: string): PendingApprovalRecord | null {
        const current = this.records.get(approvalId);
        if (!current) {
            return null;
        }
        return this.refreshExpiry(current, this.clock());
    }

    /** Records an explicit Approve or Deny decision from trusted host UI chrome. */
    public DecideApproval(
        approvalId: string,
        decision: 'approved' | 'denied',
        context: PendingApprovalDecisionContext
    ): PendingApprovalDecisionResult {
        const existing = this.records.get(approvalId);
        if (!existing) {
            return { Accepted: false, Reason: 'not_found' };
        }
        const now = this.clock();
        const current = this.refreshExpiry(existing, now);
        if (current.Status === 'expired') {
            return { Accepted: false, Reason: 'expired', Record: current };
        }
        if (current.Status === 'revoked') {
            return { Accepted: false, Reason: 'revoked', Record: current };
        }
        if (current.Status !== 'pending') {
            return { Accepted: false, Reason: 'already_decided', Record: current };
        }
        if (!decisionContextMatches(current, context)) {
            return { Accepted: false, Reason: 'context_mismatch', Record: current };
        }
        const updated: PendingApprovalRecord = Object.freeze({
            ...current,
            Status: decision,
            DecidedAtEpochMs: now,
        });
        this.records.set(approvalId, updated);
        return { Accepted: true, Record: updated };
    }

    /** Synchronously verifies and consumes an approved record once before dispatch. */
    public ConsumeApprovedAction(
        approvalId: string,
        expectedBinding: PendingApprovalBinding
    ): ConsumeApprovalResult {
        const existing = this.records.get(approvalId);
        if (!existing) {
            return { Allowed: false, Reason: 'not_found' };
        }
        const now = this.clock();
        const current = this.refreshExpiry(existing, now);
        if (current.Status === 'consumed') {
            return { Allowed: false, Reason: 'already_consumed', Record: current };
        }
        if (current.Status === 'revoked') {
            return { Allowed: false, Reason: 'revoked', Record: current };
        }
        if (current.Status === 'expired') {
            return { Allowed: false, Reason: 'expired', Record: current };
        }
        if (current.Status !== 'approved') {
            return { Allowed: false, Reason: 'not_approved', Record: current };
        }
        if (!bindingMatchesExactly(current, expectedBinding)) {
            return { Allowed: false, Reason: 'binding_mismatch', Record: current };
        }
        const consumed: PendingApprovalRecord = Object.freeze({
            ...current,
            Status: 'consumed',
            ConsumedAtEpochMs: now,
        });
        this.records.set(approvalId, consumed);
        return { Allowed: true, Record: consumed };
    }

    /** Synchronously revokes all pending or unconsumed approvals below `minValidGeneration` for a lease. */
    public InvalidateByGeneration(leaseId: string, minValidGeneration: number): number {
        let count = 0;
        for (const [id, rec] of this.records.entries()) {
            if (
                rec.LeaseID === leaseId &&
                rec.Generation < minValidGeneration &&
                (rec.Status === 'pending' || rec.Status === 'approved')
            ) {
                this.records.set(id, Object.freeze({ ...rec, Status: 'revoked' }));
                count += 1;
            }
        }
        return count;
    }

    /** Synchronously revokes all pending or unconsumed approvals for a lease. */
    public RevokeAllForLease(leaseId: string): number {
        return this.InvalidateByGeneration(leaseId, Number.POSITIVE_INFINITY);
    }

    /** Synchronously revokes all pending or unconsumed approvals for a call. */
    public RevokeAllForCall(callId: string): number {
        let count = 0;
        for (const [id, rec] of this.records.entries()) {
            if (rec.CallID === callId && (rec.Status === 'pending' || rec.Status === 'approved')) {
                this.records.set(id, Object.freeze({ ...rec, Status: 'revoked' }));
                count += 1;
            }
        }
        return count;
    }

    /** Clears all records when the owning host disposes. */
    public Clear(): void {
        this.records.clear();
    }

    private refreshExpiry(record: PendingApprovalRecord, now: number): PendingApprovalRecord {
        if ((record.Status === 'pending' || record.Status === 'approved') && now >= record.ExpiresAtEpochMs) {
            const expired: PendingApprovalRecord = Object.freeze({ ...record, Status: 'expired' });
            this.records.set(record.ApprovalID, expired);
            return expired;
        }
        return record;
    }

    private clampTtlMs(rawTtlMs: number): number {
        if (!Number.isFinite(rawTtlMs)) {
            return DEFAULT_APPROVAL_TTL_MS;
        }
        return Math.max(MIN_APPROVAL_TTL_MS, Math.min(MAX_APPROVAL_TTL_MS, Math.floor(rawTtlMs)));
    }
}

function decisionContextMatches(
    record: PendingApprovalRecord,
    context: PendingApprovalDecisionContext
): boolean {
    return (
        record.PrincipalID === context.PrincipalID &&
        record.WorkspaceID === context.WorkspaceID &&
        record.CallID === context.CallID &&
        record.LeaseID === context.LeaseID &&
        record.Generation === context.Generation
    );
}

function bindingMatchesExactly(
    record: PendingApprovalRecord,
    expected: PendingApprovalBinding
): boolean {
    return (
        decisionContextMatches(record, expected) &&
        record.ObservationID === expected.ObservationID &&
        record.ActionVerb === expected.ActionVerb &&
        record.OperationFingerprint === expected.OperationFingerprint &&
        record.DestinationID === expected.DestinationID &&
        record.EffectID === expected.EffectID
    );
}
