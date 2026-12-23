/**
 * @fileoverview Strongly-typed, UI-safe Eval Architect, `.mjdiag` adapter summary,
 * held-out split enforcement, and atomic `BoundApprovalRequest` models shared between
 * `@memberjunction/testing-engine` and Angular widgets (`@memberjunction/ng-testing`).
 *
 * Strictly zero Node.js or server imports so browser bundles remain lightweight and safe.
 * Entity-aligned value unions are derived directly from `@memberjunction/core-entities`.
 *
 * @module @memberjunction/testing-engine-base
 */

import type {
    MJTestRunEntity_ITestRunConfiguration,
    MJTestRunFeedbackEntity_ITestRunFeedbackConfiguration,
    MJTestSuiteTestEntity_ITestSuiteTestConfiguration,
} from '@memberjunction/core-entities';
import type { RunTapeValue } from './run-tape.types';

/** Evaluation cohort union derived from `MJ: Test Suite Tests.Configuration.cohort`. */
export type EvalCohort = NonNullable<MJTestSuiteTestEntity_ITestSuiteTestConfiguration['cohort']>;

/** Origin attribution union derived from `MJ: Test Runs.Configuration.sourceAttribution.origin`. */
export type EvalProposalOrigin = NonNullable<
    NonNullable<MJTestRunEntity_ITestRunConfiguration['sourceAttribution']>['origin']
>;

/** Severity union derived from `MJ: Test Run Feedbacks.Configuration.severity`. */
export type EvalProposalSeverity = NonNullable<
    MJTestRunFeedbackEntity_ITestRunFeedbackConfiguration['severity']
>;

/** Classification of change proposed by the Eval Architect pipeline. */
export type EvalProposalKind =
    | 'NewTestCase'
    | 'RubricAdjustment'
    | 'CalibrationCase'
    | 'SuiteCohortRecommendation';

/** Lifecycle state of a persisted {@link EvalProposal}. */
export type EvalProposalStatus =
    | 'Pending'
    | 'Approved'
    | 'ChangesRequested'
    | 'Rejected'
    | 'Expired'
    | 'Claimed';

/** Target entity scope bound to an {@link EvalProposal} and its {@link BoundEvalApprovalRequest}. */
export interface EvalProposalTargetScope {
    /** Target `MJ: Test Suites` primary key, when suite-scoped. */
    SuiteId: string | null;
    /** Target `MJ: Tests` primary key, when updating/recommending an existing test. */
    TestId: string | null;
    /** Target `MJ: Rubrics` primary key, when adjusting rubric criteria or calibration. */
    RubricId: string | null;
    /** Cohort placement recommended for the proposal (`'Active' | 'HeldOut' | 'Calibration'`). */
    TargetCohort: EvalCohort;
}

/** Source attribution matching `ITestRunConfiguration.sourceAttribution`. */
export interface EvalProposalSourceAttribution {
    Origin: EvalProposalOrigin;
    SourceRunId?: string;
    ApprovalRequestId?: string;
}

/** Source kind feeding an Eval Architect proposal draft. */
export type EvalEvidenceSourceKind =
    | 'FailingRun'
    | 'MjdiagBundle'
    | 'OracleDisagreement'
    | 'CanaryLoss';

/** Redacted provenance evidence record justifying a proposal draft. */
export interface EvalProposalSourceEvidence {
    Origin: EvalProposalOrigin;
    SourceKind: EvalEvidenceSourceKind;
    SourceId: string;
    SourceDigestSha256: string;
    Summary: string;
    Timestamp: string;
    FindingCategory?: string;
}

/** Proof that all proposal inputs and synthesized outputs passed A-S1 PII scrubbing. */
export interface EvalProposalRedactionProof {
    ProfileId: string;
    RedactedCount: number;
    VerifiedClean: boolean;
    RedactedPaths: string[];
}

/** Aggregate counts of suite members per cohort (never exposes held-out contents). */
export interface CohortCounts {
    Active: number;
    HeldOut: number;
    Calibration: number;
    Unassigned: number;
}

/** Proof that the Eval Architect respected the held-out cohort boundary. */
export interface EvalProposalHeldOutSafety {
    CohortAccessChecked: boolean;
    HeldOutReadBlocked: boolean;
    OverfitRiskDetected: boolean;
    Reasons: string[];
    CheckedCohortCounts: CohortCounts;
}

/** Structured before/after diff payload reviewed by a human before approval. */
export interface EvalProposalPayload {
    BeforeJson: string;
    AfterJson: string;
    ProposedFields: Record<string, RunTapeValue>;
    Tags: string[];
    IsGate?: boolean;
    IsAdvisory?: boolean;
    Weight?: number;
}

/** Approval request status lifecycle. */
export type BoundEvalApprovalStatus =
    | 'Pending'
    | 'Approved'
    | 'ChangesRequested'
    | 'Rejected'
    | 'Expired'
    | 'Claimed';

/**
 * Digest-bound, single-use approval request preventing proposal tampering, cross-scope replay,
 * expired execution, or double-claim races.
 */
export interface BoundEvalApprovalRequest {
    Id: string;
    ProposalId: string;
    /** Canonical SHA-256 hex digest (64 lowercase hex chars) of the exact bound proposal payload. */
    ProposalDigestSha256: string;
    TargetSuiteId: string | null;
    TargetTestId: string | null;
    /** Canonical binding key: `suite:<id|none>|test:<id|none>|rubric:<id|none>|cohort:<c>`. */
    TargetScopeKey: string;
    CreatedByUserId: string;
    ApprovedByUserId: string | null;
    AllowedApproverUserIds: string[] | null;
    /** When true (default), the proposal creator cannot approve or claim their own request. */
    BlockSelfApproval?: boolean;
    CreatedAt: string;
    ExpiresAt: string;
    Status: BoundEvalApprovalStatus;
    ClaimedAt: string | null;
    ClaimedByUserId: string | null;
    ClaimNonce: string | null;
    /** Repository-standard binding tag: `[approval-binding:<64-hex>]`. */
    BindingToken: string;
    ReviewNotes?: string;
}

/** Complete typed draft proposal emitted by `EvalArchitectOrchestrator`. */
export interface EvalProposal {
    Id: string;
    SchemaVersion: number;
    Kind: EvalProposalKind;
    Title: string;
    Summary: string;
    Rationale: string;
    Severity: EvalProposalSeverity;
    Status: EvalProposalStatus;
    CreatedAt: string;
    CreatedByUserId: string;
    TargetScope: EvalProposalTargetScope;
    SourceAttribution: EvalProposalSourceAttribution;
    Evidence: EvalProposalSourceEvidence[];
    Payload: EvalProposalPayload;
    /** Canonical SHA-256 hex digest (64 lowercase hex chars) over the proposal content and scope. */
    PayloadDigestSha256: string;
    RedactionProof: EvalProposalRedactionProof;
    HeldOutSafety: EvalProposalHeldOutSafety;
    ApprovalRequest?: BoundEvalApprovalRequest;
    ReviewNotes?: string;
}

/** Blocked proposal entry retained only for audit visibility when held-out leakage is detected. */
export interface BlockedEvalProposalSummary {
    DraftTitle: string;
    Kind: EvalProposalKind;
    SourceIds: string[];
    Reasons: string[];
}

/** Error codes returned by fail-closed atomic `BoundApprovalRequest` claiming. */
export type ApprovalClaimErrorCode =
    | 'NOT_FOUND'
    | 'ALREADY_CLAIMED'
    | 'NOT_APPROVED'
    | 'EXPIRED'
    | 'DIGEST_MISMATCH'
    | 'TAMPERED_PAYLOAD'
    | 'SCOPE_MISMATCH'
    | 'WRONG_USER'
    | 'SELF_APPROVAL_BLOCKED'
    | 'REDACTION_UNVERIFIED'
    | 'HELD_OUT_RISK';

/** Immutable receipt minted when a single-use approval request is atomically claimed. */
export interface ApprovalClaimReceipt {
    ApprovalRequestId: string;
    ProposalId: string;
    ProposalDigestSha256: string;
    TargetScopeKey: string;
    ClaimedByUserId: string;
    ClaimedAt: string;
    ClaimNonce: string;
    BindingToken: string;
}

/** Discriminated result of an atomic claim attempt. */
export interface ApprovalClaimResult {
    Success: boolean;
    ErrorCode?: ApprovalClaimErrorCode;
    Message: string;
    Receipt?: ApprovalClaimReceipt;
}

/** Filter state shared by `<mj-eval-architect-queue-widget>` and host dashboards. */
export interface EvalProposalQueueFilter {
    Severity?: EvalProposalSeverity | 'All';
    Origin?: EvalProposalOrigin | 'All';
    Kind?: EvalProposalKind | 'All';
    Status?: EvalProposalStatus | 'All';
    SearchQuery?: string;
}

/** Human review decision emitted by `<mj-eval-proposal-review>`. */
export type EvalProposalReviewDecision = 'Approve' | 'RequestChanges' | 'Reject';

/** Event emitted after explicit human confirmation inside `<mj-eval-proposal-review>`. */
export interface EvalProposalReviewActionEvent {
    Proposal: EvalProposal;
    Decision: EvalProposalReviewDecision;
    Notes?: string;
    ConfirmedAt: string;
}

/** Builds the canonical scope key bound into a `BoundEvalApprovalRequest`. */
export function BuildEvalApprovalScopeKey(scope: EvalProposalTargetScope): string {
    const normalize = (value: string | null | undefined): string =>
        value && value.trim().length > 0 ? value.trim().toLowerCase() : 'none';
    return `suite:${normalize(scope.SuiteId)}|test:${normalize(scope.TestId)}|rubric:${normalize(scope.RubricId)}|cohort:${scope.TargetCohort}`;
}

/** Returns `true` when an ISO timestamp has passed relative to `nowMs`. */
export function IsApprovalExpired(expiresAtIso: string, nowMs: number = Date.now()): boolean {
    const parsed = Date.parse(expiresAtIso);
    if (!Number.isFinite(parsed)) {
        return true; // Fail closed on unparseable expiry timestamps
    }
    return parsed <= nowMs;
}
