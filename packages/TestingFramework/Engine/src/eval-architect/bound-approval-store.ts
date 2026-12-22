/**
 * @fileoverview Digest-bound, single-use `BoundApprovalRequest` lifecycle and atomic claim store
 * for Eval Architect proposals.
 *
 * Mirrors the security invariants established in `packages/AI/Agents/src/helpers/BoundApprovalRequestHelper.ts`
 * (`[approval-binding:<64-hex>]`, never created directly in `Approved` status, immutable bound
 * digest, and atomic single-use claim semantics so an approval cannot be replayed twice or applied
 * after the proposal payload is tampered with).
 *
 * NEVER mutates active `MJ: Tests` or `MJ: Test Suites`.
 *
 * @module @memberjunction/testing-engine
 */

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { UUIDsEqual } from '@memberjunction/global';
import type {
    ApprovalClaimReceipt,
    ApprovalClaimResult,
    BoundEvalApprovalRequest,
    BoundEvalApprovalStatus,
    EvalProposal,
    EvalProposalPayload,
    EvalProposalReviewDecision,
    EvalProposalSourceAttribution,
    EvalProposalTargetScope,
} from '@memberjunction/testing-engine-base';
import {
    BuildEvalApprovalScopeKey,
    IsApprovalExpired,
} from '@memberjunction/testing-engine-base';

/** Default approval request lifetime (7 days) when no explicit TTL is provided. */
export const DEFAULT_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7-day human review window before failing closed as expired

/**
 * Explicit review state transition table.
 * - `Pending` / `ChangesRequested`: allow Approve, RequestChanges, or Reject.
 * - `Approved`: allow deliberate revocation via Reject before claim.
 * - `Rejected` / `Expired` / `Claimed`: strictly terminal (zero outgoing transitions).
 */
const ALLOWED_REVIEW_TRANSITIONS: Record<
    BoundEvalApprovalStatus,
    ReadonlySet<EvalProposalReviewDecision>
> = {
    Pending: new Set<EvalProposalReviewDecision>(['Approve', 'RequestChanges', 'Reject']),
    ChangesRequested: new Set<EvalProposalReviewDecision>(['Approve', 'RequestChanges', 'Reject']),
    Approved: new Set<EvalProposalReviewDecision>(['Reject']),
    Rejected: new Set<EvalProposalReviewDecision>(),
    Expired: new Set<EvalProposalReviewDecision>(),
    Claimed: new Set<EvalProposalReviewDecision>(),
};

/** Input payload hashed into the immutable SHA-256 proposal digest. */
export interface DigestableProposalContent {
    Kind: EvalProposal['Kind'];
    TargetScope: EvalProposalTargetScope;
    Payload: EvalProposalPayload;
    SourceAttribution: EvalProposalSourceAttribution;
    VerifiedClean: boolean;
}

/** Options when creating a new pending {@link BoundEvalApprovalRequest}. */
export interface CreateBoundApprovalOptions {
    CreatedByUserId: string;
    TtlMs?: number;
    NowMs?: number;
    /**
     * Explicit reviewer/claimer allowlist.
     * - `null` or `undefined`: unrestricted (any user allowed unless blocked by self-approval policy).
     * - `[]` (empty array): deny-all (fails closed).
     */
    AllowedApproverUserIds?: readonly string[] | null;
    /**
     * Policy forbidding the proposal creator from approving or claiming their own proposal.
     * Stored immutably on the approval request at creation; defaults to `true` (fail-closed).
     */
    BlockSelfApproval?: boolean;
}

/** Input to {@link IBoundApprovalStore.Review}. */
export interface ReviewBoundApprovalInput {
    ProposalId: string;
    ReviewerUserId: string;
    Decision: EvalProposalReviewDecision;
    Notes?: string;
    /** Optional stricter check; cannot weaken a `BlockSelfApproval: true` policy stored on the request. */
    BlockSelfApproval?: boolean;
    NowMs?: number;
}

/** Input to {@link IBoundApprovalStore.AtomicClaim}. */
export interface AtomicClaimApprovalInput {
    ApprovalRequestId: string;
    /** Exact proposal content presented at apply time — re-hashed and compared via `timingSafeEqual`. */
    PresentedProposal: DigestableProposalContent;
    /** Exact scope presented at apply time. */
    PresentedScope: EvalProposalTargetScope;
    /** User attempting to consume the approval. */
    ClaimingUserId: string;
    /** Optional expected creator check. */
    ExpectedCreatorUserId?: string;
    /** Optional stricter check; cannot weaken a `BlockSelfApproval: true` policy stored on the request. */
    BlockSelfApproval?: boolean;
    NowMs?: number;
}

/**
 * Storage contract enabling both deterministic in-memory and durable server-backed stores.
 *
 * **Scope note (A-S4):** This slice delivers the {@link IBoundApprovalStore} contract and
 * the process-local {@link InMemoryBoundApprovalStore} implementation only. A durable
 * server-backed `IBoundApprovalStore` (and production/agent wiring) is delivered in a
 * subsequent follow-up slice; until then, approvals and single-use claim state are NOT
 * persisted across process restarts or shared across processes.
 *
 * Every method is Promise-based so database-backed implementations can satisfy it directly.
 * Durable implementations MUST enforce single-use claiming with a single conditional
 * compare-and-set (CAS) statement (e.g., `UPDATE ... SET Status = 'Claimed', ClaimNonce = @nonce
 * WHERE Id = @id AND Status = 'Approved' AND ExpiresAt > @now AND ProposalDigestSha256 = @digest`)
 * and require affected row count === 1 so single-use guarantees hold across concurrent processes.
 */
export interface IBoundApprovalStore {
    SaveProposalWithApproval(proposal: EvalProposal, options: CreateBoundApprovalOptions): Promise<EvalProposal>;
    GetProposal(proposalId: string): Promise<EvalProposal | undefined>;
    GetApprovalRequest(approvalRequestId: string): Promise<BoundEvalApprovalRequest | undefined>;
    ListProposals(): Promise<EvalProposal[]>;
    Review(input: ReviewBoundApprovalInput): Promise<{ Success: boolean; Message: string; Proposal?: EvalProposal }>;
    /**
     * Atomically verifies and consumes an approved request using compare-and-set (CAS) semantics.
     * Durable implementations MUST execute a conditional CAS update scoped to the exact approval
     * ID, `Status = 'Approved'`, unexpired timestamp, and bound SHA-256 digest.
     */
    AtomicClaim(input: AtomicClaimApprovalInput): Promise<ApprovalClaimResult>;
}

/** Produces deterministic canonical JSON with recursively sorted object keys. */
export function CanonicalizeProposalJson(value: unknown): string {
    if (value === null || value === undefined) {
        return 'null';
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
        return JSON.stringify(value);
    }
    if (typeof value === 'string') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => CanonicalizeProposalJson(item)).join(',')}]`;
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const sortedKeys = Object.keys(record).sort();
        const pairs = sortedKeys
            .filter((k) => record[k] !== undefined)
            .map((k) => `${JSON.stringify(k)}:${CanonicalizeProposalJson(record[k])}`);
        return `{${pairs.join(',')}}`;
    }
    return JSON.stringify(String(value));
}

/** Computes the canonical 64-char lowercase SHA-256 hex digest binding a proposal's content and scope. */
export function ComputeProposalDigestSha256(content: DigestableProposalContent): string {
    const canonical = CanonicalizeProposalJson({
        kind: content.Kind,
        targetScopeKey: BuildEvalApprovalScopeKey(content.TargetScope),
        targetScope: content.TargetScope,
        beforeJson: content.Payload.BeforeJson,
        afterJson: content.Payload.AfterJson,
        proposedFields: content.Payload.ProposedFields,
        tags: [...content.Payload.Tags].sort(),
        isGate: content.Payload.IsGate ?? null,
        isAdvisory: content.Payload.IsAdvisory ?? null,
        weight: content.Payload.Weight ?? null,
        origin: content.SourceAttribution.Origin,
        sourceRunId: content.SourceAttribution.SourceRunId ?? null,
        verifiedClean: content.VerifiedClean,
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Formats the repository-standard approval binding marker matching `BoundApprovalRequestHelper.ts`. */
export function FormatApprovalBindingToken(digestSha256: string): string {
    return `[approval-binding:${digestSha256.toLowerCase()}]`;
}

function digestsEqualConstantTime(aHex: string, bHex: string): boolean {
    if (aHex.length !== 64 || bHex.length !== 64) {
        return false;
    }
    try {
        const aBuf = Buffer.from(aHex.toLowerCase(), 'hex');
        const bBuf = Buffer.from(bHex.toLowerCase(), 'hex');
        return aBuf.length === 32 && bBuf.length === 32 && timingSafeEqual(aBuf, bBuf);
    } catch {
        return false;
    }
}

function cloneProposal(proposal: EvalProposal): EvalProposal {
    return JSON.parse(JSON.stringify(proposal)) as EvalProposal;
}

function cloneApproval(approval: BoundEvalApprovalRequest): BoundEvalApprovalRequest {
    return JSON.parse(JSON.stringify(approval)) as BoundEvalApprovalRequest;
}

function isUserAllowed(
    userId: string,
    allowedList: readonly string[] | null
): boolean {
    if (allowedList === null) {
        return true; // null explicitly means unrestricted
    }
    if (allowedList.length === 0) {
        return false; // Empty allowlist fails closed (deny-all)
    }
    return allowedList.some((allowedId) => UUIDsEqual(allowedId, userId));
}

function extractDigestableContent(proposal: EvalProposal): DigestableProposalContent {
    return {
        Kind: proposal.Kind,
        TargetScope: proposal.TargetScope,
        Payload: proposal.Payload,
        SourceAttribution: proposal.SourceAttribution,
        VerifiedClean: proposal.RedactionProof.VerifiedClean,
    };
}

/**
 * **Process-local, non-durable** in-memory {@link IBoundApprovalStore} providing compare-and-set
 * single-use claim guarantees within a single Node event loop and full fail-closed validation on
 * expired, tampered, already-claimed, rejected, wrong-user, wrong-scope, or stale approval requests.
 *
 * State is lost on process restart and is NOT shared across processes. Intended for tests and
 * single-process evaluation until a subsequent follow-up slice wires a durable server-backed
 * `IBoundApprovalStore` using conditional compare-and-set against the approval request entity.
 */
export class InMemoryBoundApprovalStore implements IBoundApprovalStore {
    private readonly proposals = new Map<string, EvalProposal>();
    private readonly approvals = new Map<string, BoundEvalApprovalRequest>();

    /**
     * Persists a draft proposal together with a brand-new `'Pending'` digest-bound approval
     * request. Always forces initial status to `'Pending'` (never `'Approved'` or `'Claimed'`)
     * and refuses to overwrite an existing proposal ID so prior approvals cannot stay claimable.
     */
    public async SaveProposalWithApproval(
        proposal: EvalProposal,
        options: CreateBoundApprovalOptions
    ): Promise<EvalProposal> {
        if (this.proposals.has(proposal.Id)) {
            throw new Error(`Proposal "${proposal.Id}" already exists and cannot be overwritten.`);
        }

        const nowMs = options.NowMs ?? Date.now();
        const ttlMs = options.TtlMs ?? DEFAULT_APPROVAL_TTL_MS;
        if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
            throw new Error('Approval TTL must be a positive number of milliseconds.');
        }

        const digest = ComputeProposalDigestSha256(extractDigestableContent(proposal));
        const approvalId = randomUUID();
        const createdAtIso = new Date(nowMs).toISOString();
        const expiresAtIso = new Date(nowMs + ttlMs).toISOString();
        const scopeKey = BuildEvalApprovalScopeKey(proposal.TargetScope);

        const approval: BoundEvalApprovalRequest = {
            Id: approvalId,
            ProposalId: proposal.Id,
            ProposalDigestSha256: digest,
            TargetSuiteId: proposal.TargetScope.SuiteId,
            TargetTestId: proposal.TargetScope.TestId,
            TargetScopeKey: scopeKey,
            CreatedByUserId: options.CreatedByUserId,
            ApprovedByUserId: null,
            AllowedApproverUserIds: options.AllowedApproverUserIds === undefined || options.AllowedApproverUserIds === null
                ? null
                : [...options.AllowedApproverUserIds],
            BlockSelfApproval: options.BlockSelfApproval ?? true,
            CreatedAt: createdAtIso,
            ExpiresAt: expiresAtIso,
            Status: 'Pending',
            ClaimedAt: null,
            ClaimedByUserId: null,
            ClaimNonce: null,
            BindingToken: FormatApprovalBindingToken(digest),
        };

        const storedProposal: EvalProposal = {
            ...cloneProposal(proposal),
            Status: 'Pending',
            PayloadDigestSha256: digest,
            SourceAttribution: {
                ...proposal.SourceAttribution,
                ApprovalRequestId: approvalId,
            },
            ApprovalRequest: cloneApproval(approval),
        };

        this.proposals.set(storedProposal.Id, storedProposal);
        this.approvals.set(approval.Id, approval);
        return cloneProposal(storedProposal);
    }

    public async GetProposal(proposalId: string): Promise<EvalProposal | undefined> {
        const proposal = this.proposals.get(proposalId);
        return proposal ? cloneProposal(proposal) : undefined;
    }

    public async GetApprovalRequest(approvalRequestId: string): Promise<BoundEvalApprovalRequest | undefined> {
        const approval = this.approvals.get(approvalRequestId);
        return approval ? cloneApproval(approval) : undefined;
    }

    public async ListProposals(): Promise<EvalProposal[]> {
        return Array.from(this.proposals.values()).map((p) => cloneProposal(p));
    }

    /**
     * Records an explicit human review decision (`Approve`, `RequestChanges`, or `Reject`).
     * Enforces {@link ALLOWED_REVIEW_TRANSITIONS} so `Rejected`, `Expired`, and `Claimed`
     * are strictly terminal.
     */
    public async Review(input: ReviewBoundApprovalInput): Promise<{
        Success: boolean;
        Message: string;
        Proposal?: EvalProposal;
    }> {
        const proposal = this.proposals.get(input.ProposalId);
        if (!proposal || !proposal.ApprovalRequest) {
            return { Success: false, Message: `Proposal "${input.ProposalId}" was not found.` };
        }
        const approval = this.approvals.get(proposal.ApprovalRequest.Id);
        if (!approval) {
            return { Success: false, Message: `Approval request for "${input.ProposalId}" was not found.` };
        }

        const nowMs = input.NowMs ?? Date.now();
        if (approval.Status === 'Claimed') {
            return { Success: false, Message: 'Approval request has already been claimed and is immutable.' };
        }
        if (approval.Status === 'Rejected') {
            return { Success: false, Message: 'Approval request has been rejected and is terminal.' };
        }
        if (approval.Status === 'Expired') {
            return { Success: false, Message: 'Approval request has expired and is terminal.' };
        }
        if (IsApprovalExpired(approval.ExpiresAt, nowMs)) {
            approval.Status = 'Expired';
            proposal.Status = 'Expired';
            proposal.ApprovalRequest = cloneApproval(approval);
            return { Success: false, Message: 'Approval request has expired and cannot be reviewed.' };
        }
        if (!ALLOWED_REVIEW_TRANSITIONS[approval.Status].has(input.Decision)) {
            return {
                Success: false,
                Message: `Transition "${input.Decision}" is not allowed from status "${approval.Status}".`,
            };
        }
        if (!isUserAllowed(input.ReviewerUserId, approval.AllowedApproverUserIds)) {
            return { Success: false, Message: 'Reviewer is not authorized for this approval request.' };
        }

        const blockSelfApproval = Boolean(approval.BlockSelfApproval || input.BlockSelfApproval);
        if (
            input.Decision === 'Approve' &&
            blockSelfApproval &&
            UUIDsEqual(approval.CreatedByUserId, input.ReviewerUserId)
        ) {
            return { Success: false, Message: 'Self-approval is blocked for this proposal.' };
        }

        if (input.Decision === 'Approve') {
            if (!proposal.RedactionProof.VerifiedClean) {
                return { Success: false, Message: 'Cannot approve a proposal that failed PII-scrub verification.' };
            }
            if (proposal.HeldOutSafety.OverfitRiskDetected) {
                return { Success: false, Message: 'Cannot approve a proposal with held-out leakage/overfit risk.' };
            }
            const recomputed = ComputeProposalDigestSha256(extractDigestableContent(proposal));
            if (!digestsEqualConstantTime(recomputed, approval.ProposalDigestSha256)) {
                return { Success: false, Message: 'Proposal payload digest mismatch; cannot approve tampered proposal.' };
            }
            approval.Status = 'Approved';
            approval.ApprovedByUserId = input.ReviewerUserId;
            proposal.Status = 'Approved';
        } else if (input.Decision === 'RequestChanges') {
            approval.Status = 'ChangesRequested';
            proposal.Status = 'ChangesRequested';
        } else {
            approval.Status = 'Rejected';
            approval.ApprovedByUserId = null;
            proposal.Status = 'Rejected';
        }

        approval.ReviewNotes = input.Notes;
        proposal.ReviewNotes = input.Notes;
        proposal.ApprovalRequest = cloneApproval(approval);

        return {
            Success: true,
            Message: `Proposal transitioned to ${proposal.Status}.`,
            Proposal: cloneProposal(proposal),
        };
    }

    /**
     * Atomically verifies and consumes an approved {@link BoundEvalApprovalRequest}.
     * Contains zero `await` points inside the check-and-set critical section so at most
     * one caller succeeds even under concurrent `Promise.all` invocations.
     */
    public async AtomicClaim(input: AtomicClaimApprovalInput): Promise<ApprovalClaimResult> {
        const approval = this.approvals.get(input.ApprovalRequestId);
        if (!approval) {
            return { Success: false, ErrorCode: 'NOT_FOUND', Message: 'Approval request not found.' };
        }
        const proposal = this.proposals.get(approval.ProposalId);
        if (!proposal) {
            return { Success: false, ErrorCode: 'NOT_FOUND', Message: 'Bound proposal not found.' };
        }

        if (!proposal.ApprovalRequest || !UUIDsEqual(proposal.ApprovalRequest.Id, approval.Id)) {
            return {
                Success: false,
                ErrorCode: 'NOT_APPROVED',
                Message: 'Approval request is no longer bound to the current proposal.',
            };
        }

        if (approval.Status === 'Claimed') {
            return {
                Success: false,
                ErrorCode: 'ALREADY_CLAIMED',
                Message: 'Approval request has already been claimed and cannot be replayed.',
            };
        }

        const nowMs = input.NowMs ?? Date.now();
        if (approval.Status !== 'Rejected' && approval.Status !== 'Expired' && IsApprovalExpired(approval.ExpiresAt, nowMs)) {
            approval.Status = 'Expired';
            proposal.Status = 'Expired';
            proposal.ApprovalRequest = cloneApproval(approval);
            return {
                Success: false,
                ErrorCode: 'EXPIRED',
                Message: 'Approval request has expired.',
            };
        }

        if (approval.Status === 'Expired') {
            return {
                Success: false,
                ErrorCode: 'EXPIRED',
                Message: 'Approval request has expired.',
            };
        }

        if (approval.Status !== 'Approved' || proposal.Status !== 'Approved') {
            return {
                Success: false,
                ErrorCode: 'NOT_APPROVED',
                Message: `Approval request must be Approved before claiming (current status: ${approval.Status}).`,
            };
        }

        if (!isUserAllowed(input.ClaimingUserId, approval.AllowedApproverUserIds)) {
            return {
                Success: false,
                ErrorCode: 'WRONG_USER',
                Message: 'Caller is not authorized to claim this approval request.',
            };
        }

        if (
            input.ExpectedCreatorUserId &&
            !UUIDsEqual(approval.CreatedByUserId, input.ExpectedCreatorUserId)
        ) {
            return {
                Success: false,
                ErrorCode: 'WRONG_USER',
                Message: 'Approval request creator does not match expected creator.',
            };
        }

        const blockSelfApproval = Boolean(approval.BlockSelfApproval || input.BlockSelfApproval);
        if (
            blockSelfApproval &&
            (
                (approval.ApprovedByUserId && UUIDsEqual(approval.CreatedByUserId, approval.ApprovedByUserId)) ||
                UUIDsEqual(approval.CreatedByUserId, input.ClaimingUserId)
            )
        ) {
            return {
                Success: false,
                ErrorCode: 'SELF_APPROVAL_BLOCKED',
                Message: 'Proposal creator cannot self-approve or claim their own approval request.',
            };
        }

        const presentedScopeKey = BuildEvalApprovalScopeKey(input.PresentedScope);
        if (presentedScopeKey !== approval.TargetScopeKey) {
            return {
                Success: false,
                ErrorCode: 'SCOPE_MISMATCH',
                Message: 'Presented target scope does not match the bound approval scope.',
            };
        }

        if (!input.PresentedProposal.VerifiedClean) {
            return {
                Success: false,
                ErrorCode: 'REDACTION_UNVERIFIED',
                Message: 'Presented proposal failed PII-scrub verification.',
            };
        }

        if (proposal.HeldOutSafety.OverfitRiskDetected) {
            return {
                Success: false,
                ErrorCode: 'HELD_OUT_RISK',
                Message: 'Proposal is flagged for held-out leakage/overfit risk.',
            };
        }

        if (!digestsEqualConstantTime(proposal.PayloadDigestSha256, approval.ProposalDigestSha256)) {
            return {
                Success: false,
                ErrorCode: 'TAMPERED_PAYLOAD',
                Message: 'Stored proposal SHA-256 digest does not match bound approval digest.',
            };
        }

        const presentedDigest = ComputeProposalDigestSha256(input.PresentedProposal);
        if (!digestsEqualConstantTime(presentedDigest, approval.ProposalDigestSha256)) {
            return {
                Success: false,
                ErrorCode: 'TAMPERED_PAYLOAD',
                Message: 'Presented proposal SHA-256 digest does not match bound approval digest.',
            };
        }

        // Atomic CAS transition (zero await points inside this method)
        const claimedAtIso = new Date(nowMs).toISOString();
        const claimNonce = randomUUID();
        approval.Status = 'Claimed';
        approval.ClaimedAt = claimedAtIso;
        approval.ClaimedByUserId = input.ClaimingUserId;
        approval.ClaimNonce = claimNonce;
        proposal.Status = 'Claimed';
        proposal.ApprovalRequest = cloneApproval(approval);

        const receipt: ApprovalClaimReceipt = {
            ApprovalRequestId: approval.Id,
            ProposalId: proposal.Id,
            ProposalDigestSha256: approval.ProposalDigestSha256,
            TargetScopeKey: approval.TargetScopeKey,
            ClaimedByUserId: input.ClaimingUserId,
            ClaimedAt: claimedAtIso,
            ClaimNonce: claimNonce,
            BindingToken: approval.BindingToken,
        };

        return {
            Success: true,
            Message: 'Approval request claimed atomically.',
            Receipt: receipt,
        };
    }
}
