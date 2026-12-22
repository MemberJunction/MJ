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
import {
    BuildEvalApprovalScopeKey,
    IsApprovalExpired,
    type ApprovalClaimReceipt,
    type ApprovalClaimResult,
    type BoundEvalApprovalRequest,
    type EvalProposal,
    type EvalProposalPayload,
    type EvalProposalReviewDecision,
    type EvalProposalSourceAttribution,
    type EvalProposalTargetScope,
} from '@memberjunction/testing-engine-base';

/** Default approval request lifetime (7 days) when no explicit TTL is provided. */
export const DEFAULT_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7-day human review window before failing closed as expired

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
    AllowedApproverUserIds?: readonly string[];
}

/** Input to {@link IBoundApprovalStore.Review}. */
export interface ReviewBoundApprovalInput {
    ProposalId: string;
    ReviewerUserId: string;
    Decision: EvalProposalReviewDecision;
    Notes?: string;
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
    /** Optional policy forbidding creator from approving/claiming their own proposal. */
    BlockSelfApproval?: boolean;
    NowMs?: number;
}

/** Storage contract enabling both deterministic in-memory and durable server-backed stores. */
export interface IBoundApprovalStore {
    SaveProposalWithApproval(proposal: EvalProposal, options: CreateBoundApprovalOptions): EvalProposal;
    GetProposal(proposalId: string): EvalProposal | undefined;
    GetApprovalRequest(approvalRequestId: string): BoundEvalApprovalRequest | undefined;
    ListProposals(): EvalProposal[];
    Review(input: ReviewBoundApprovalInput): { Success: boolean; Message: string; Proposal?: EvalProposal };
    AtomicClaim(input: AtomicClaimApprovalInput): ApprovalClaimResult;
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
    if (!allowedList || allowedList.length === 0) {
        return true;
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
 * Atomic in-memory {@link IBoundApprovalStore} providing compare-and-set single-use claim
 * guarantees within a single Node event loop and full fail-closed validation on expired,
 * tampered, already-claimed, wrong-user, or wrong-scope approval requests.
 */
export class InMemoryBoundApprovalStore implements IBoundApprovalStore {
    private readonly proposals = new Map<string, EvalProposal>();
    private readonly approvals = new Map<string, BoundEvalApprovalRequest>();

    /**
     * Persists a draft proposal together with a brand-new `'Pending'` digest-bound approval
     * request. Always forces initial status to `'Pending'` (never `'Approved'` or `'Claimed'`).
     */
    public SaveProposalWithApproval(
        proposal: EvalProposal,
        options: CreateBoundApprovalOptions
    ): EvalProposal {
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
            AllowedApproverUserIds: options.AllowedApproverUserIds
                ? [...options.AllowedApproverUserIds]
                : null,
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

    public GetProposal(proposalId: string): EvalProposal | undefined {
        const proposal = this.proposals.get(proposalId);
        return proposal ? cloneProposal(proposal) : undefined;
    }

    public GetApprovalRequest(approvalRequestId: string): BoundEvalApprovalRequest | undefined {
        const approval = this.approvals.get(approvalRequestId);
        return approval ? cloneApproval(approval) : undefined;
    }

    public ListProposals(): EvalProposal[] {
        return Array.from(this.proposals.values()).map((p) => cloneProposal(p));
    }

    /** Records an explicit human review decision (`Approve`, `RequestChanges`, or `Reject`). */
    public Review(input: ReviewBoundApprovalInput): {
        Success: boolean;
        Message: string;
        Proposal?: EvalProposal;
    } {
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
        if (IsApprovalExpired(approval.ExpiresAt, nowMs)) {
            approval.Status = 'Expired';
            proposal.Status = 'Expired';
            proposal.ApprovalRequest = cloneApproval(approval);
            return { Success: false, Message: 'Approval request has expired and cannot be reviewed.' };
        }
        if (!isUserAllowed(input.ReviewerUserId, approval.AllowedApproverUserIds)) {
            return { Success: false, Message: 'Reviewer is not authorized for this approval request.' };
        }
        if (
            input.Decision === 'Approve' &&
            input.BlockSelfApproval &&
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
     * Synchronous critical section guarantees at most one caller succeeds even under
     * concurrent `Promise.all` invocations.
     */
    public AtomicClaim(input: AtomicClaimApprovalInput): ApprovalClaimResult {
        const approval = this.approvals.get(input.ApprovalRequestId);
        if (!approval) {
            return { Success: false, ErrorCode: 'NOT_FOUND', Message: 'Approval request not found.' };
        }
        const proposal = this.proposals.get(approval.ProposalId);
        if (!proposal) {
            return { Success: false, ErrorCode: 'NOT_FOUND', Message: 'Bound proposal not found.' };
        }

        if (approval.Status === 'Claimed') {
            return {
                Success: false,
                ErrorCode: 'ALREADY_CLAIMED',
                Message: 'Approval request has already been claimed and cannot be replayed.',
            };
        }

        const nowMs = input.NowMs ?? Date.now();
        if (IsApprovalExpired(approval.ExpiresAt, nowMs)) {
            approval.Status = 'Expired';
            proposal.Status = 'Expired';
            proposal.ApprovalRequest = cloneApproval(approval);
            return {
                Success: false,
                ErrorCode: 'EXPIRED',
                Message: 'Approval request has expired.',
            };
        }

        if (approval.Status !== 'Approved') {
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

        if (
            input.BlockSelfApproval &&
            approval.ApprovedByUserId &&
            UUIDsEqual(approval.CreatedByUserId, approval.ApprovedByUserId)
        ) {
            return {
                Success: false,
                ErrorCode: 'SELF_APPROVAL_BLOCKED',
                Message: 'Self-approved requests cannot be claimed.',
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

        const presentedDigest = ComputeProposalDigestSha256(input.PresentedProposal);
        if (!digestsEqualConstantTime(presentedDigest, approval.ProposalDigestSha256)) {
            return {
                Success: false,
                ErrorCode: 'TAMPERED_PAYLOAD',
                Message: 'Presented proposal SHA-256 digest does not match bound approval digest.',
            };
        }

        // Atomic CAS transition (no await points above or here)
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
