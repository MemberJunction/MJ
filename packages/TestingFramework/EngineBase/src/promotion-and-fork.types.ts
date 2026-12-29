/**
 * @fileoverview Strongly-typed, UI-safe contracts for manual test promotion,
 * strict promotion schema validation, and restricted decision-fork replay.
 *
 * Shared between `@memberjunction/testing-engine` and `@memberjunction/ng-testing`.
 * All entity value-list unions are derived directly from `@memberjunction/core-entities`.
 *
 * @module @memberjunction/testing-engine-base
 */

import type {
    MJTestEntity,
    MJTestEntity_ITestConfiguration,
    MJTestSuiteTestEntity_ITestRunConfiguration,
    MJTestSuiteTestEntity_ITestSuiteTestConfiguration,
} from '@memberjunction/core-entities';
import type {
    InspectableRunEntity,
    RedactionHitsSummary,
    RunTape,
    RunTapeStep,
    RunTapeStepDiff,
    RunTapeValue,
} from './run-tape.types';

/** Origin attribution union derived from `MJ: Test Runs.Configuration.sourceAttribution.origin`. */
export type PromotionOrigin = NonNullable<
    MJTestSuiteTestEntity_ITestRunConfiguration['sourceAttribution']
>['origin'];

/** Cohort partition union derived from `MJ: Test Suite Tests.Configuration.cohort`. */
export type PromotionCohort = NonNullable<
    MJTestSuiteTestEntity_ITestSuiteTestConfiguration['cohort']
>;

/** Draft/active test status union derived from `MJ: Tests.Status`. */
export type PromotionTestStatus = MJTestEntity['Status'];

/** Override parameters allowed during a restricted decision fork. */
export type DecisionForkSwappedOverrides = NonNullable<
    NonNullable<MJTestSuiteTestEntity_ITestRunConfiguration['replay']>['swappedOverrides']
>;

/** Validation issue reported by the strict promotion schema validator. */
export interface PromotionSchemaValidationIssue {
    /** Stable machine-readable validation code. */
    Code: string;
    /** Dot-delimited field path where the issue was found. */
    Field: string;
    /** `'error'` blocks promotion; `'warning'` is informational. */
    Severity: 'error' | 'warning';
    /** Human-readable explanation of the validation issue. */
    Message: string;
}

/** Optional operator-supplied customizations layered on top of a derived Run Tape draft. */
export interface PromotionDraftOverrides {
    /** Human-readable test name (scrubbed before validation/storage). */
    Name?: string;
    /** Detailed test description (scrubbed before validation/storage). */
    Description?: string;
    /** Optional `MJ: Test Types.Name` override (defaults to `'Recorded Replay'`). */
    TypeName?: string;
    /** Optional draft/saved status (defaults to `'Pending'`). */
    Status?: PromotionTestStatus;
    /** Optional tags merged into the promoted test's `Tags` array. */
    Tags?: string[];
    /** Optional `InputDefinition` override (always re-scrubbed and strictly validated). */
    InputDefinition?: Record<string, RunTapeValue>;
    /** Optional `ExpectedOutcomes` override (always re-scrubbed and strictly validated). */
    ExpectedOutcomes?: Record<string, RunTapeValue>;
    /** Optional `Configuration` override merged with required replay provenance. */
    Configuration?: Partial<MJTestEntity_ITestConfiguration>;
    /** Optional approval request ID linked in `sourceAttribution.approvalRequestId`. */
    ApprovalRequestId?: string;
    /** Optional target `MJ: Test Suites.ID` for suite membership creation. */
    TargetSuiteId?: string;
    /** Cohort assignment when attaching to `TargetSuiteId` (defaults to `'Active'`). */
    Cohort?: PromotionCohort;
    /** Optional suite score aggregation weight (positive number). */
    Weight?: number;
    /** Optional gate flag when attaching to `TargetSuiteId`. */
    IsGate?: boolean;
    /** Optional advisory flag when attaching to `TargetSuiteId`. */
    IsAdvisory?: boolean;
    /** Optional 1-based step index recorded in `Configuration.replay.forkAtStep`. */
    ForkAtStep?: number;
}

/** Request payload accepted by `TestPromotionService.PreviewPromotion` and `ApplyProposal`. */
export interface PromotionRequest extends PromotionDraftOverrides {
    /** Source run entity (`'MJ: AI Agent Runs'` or `'MJ: AI Prompt Runs'`). */
    SourceEntity?: InspectableRunEntity;
    /** UUID primary key of the source execution run. */
    SourceRunId?: string;
    /** Optional pre-built Run Tape (always re-scrubbed and independently verified server-side). */
    Tape?: RunTape;
    /** Optional redaction profile ID (defaults to `'mj-pii-strict-v2'`). */
    RedactionProfileId?: string;
    /** Attribution origin recorded on the promoted test configuration (defaults to `'Manual'`). */
    Origin?: PromotionOrigin;
    /** Optional caller-supplied idempotency key; derived canonically when omitted. */
    IdempotencyKey?: string;
    /** When `true`, allows creating a new test even if a matching digest already exists (default `false`). */
    AllowDuplicate?: boolean;
}

/** Summary of deterministic PII redaction and FLS omission performed for a promotion draft. */
export interface PromotionRedactionSummary {
    /** Redaction profile identifier applied during scrubbing. */
    ProfileId: string;
    /** Aggregated counts of redacted values across all categories. */
    Hits: RedactionHitsSummary;
    /** `true` only when independent post-scrub verification found zero remaining PII/secrets. */
    VerifiedClean: boolean;
    /** Field names omitted by MJ field-level security before tape extraction. */
    FlsRedactedFields: string[];
    /** Object paths redacted by the PII scrubber. */
    RedactedPaths: string[];
}

/** Validated, scrubbed draft ready for review or atomic persistence. */
export interface PromotionProposalDraft {
    /** Scrubbed test name. */
    Name: string;
    /** Scrubbed test description. */
    Description: string;
    /** Test status (`'Pending'` by default for manual review). */
    Status: PromotionTestStatus;
    /** Target `MJ: Test Types.Name` (defaults to `'Recorded Replay'`). */
    TypeName: string;
    /** Deduplicated, scrubbed tags. */
    Tags: string[];
    /** Scrubbed `InputDefinition` JSON object. */
    InputDefinition: Record<string, RunTapeValue>;
    /** Scrubbed `ExpectedOutcomes` JSON object. */
    ExpectedOutcomes: Record<string, RunTapeValue>;
    /** Validated `MJ: Tests.Configuration` object with replay provenance and attribution. */
    Configuration: MJTestEntity_ITestConfiguration;
    /** Source attribution matching `ITestRunConfiguration.sourceAttribution`. */
    SourceAttribution: NonNullable<MJTestSuiteTestEntity_ITestRunConfiguration['sourceAttribution']>;
    /** Optional target `MJ: Test Suites.ID` for membership creation. */
    TargetSuiteId: string | null;
    /** Optional cohort assignment on `MJ: Test Suite Tests`. */
    Cohort: PromotionCohort | null;
    /** Optional suite score aggregation weight. */
    Weight: number | null;
    /** Whether failure gates suite promotion. */
    IsGate: boolean;
    /** Whether this case is informational only. */
    IsAdvisory: boolean;
    /** Deterministic SHA-256 idempotency key for duplicate prevention. */
    IdempotencyKey: string;
    /** Canonical SHA-256 digest of the scrubbed source Run Tape. */
    SourceDigestSha256: string;
    /** Redaction verification metadata for display badges and server checks. */
    Redaction: PromotionRedactionSummary;
}

/** Write-free preview result returned by `PreviewPromotion`. */
export interface PromotionPreviewResult {
    /** `true` only when schema validation has zero errors AND `Redaction.VerifiedClean === true`. */
    Valid: boolean;
    /** Schema, PII, and provenance validation issues. */
    Issues: PromotionSchemaValidationIssue[];
    /** Constructed draft when source loading succeeded; `null` if source could not be loaded. */
    Draft: PromotionProposalDraft | null;
    /** `true` when an existing `MJ: Tests` record matches the same idempotency key or source digest. */
    IsDuplicate: boolean;
    /** Existing matching `MJ: Tests.ID`, if detected. */
    ExistingTestId: string | null;
    /** Existing matching `MJ: Test Suite Tests.ID` for `TargetSuiteId`, if detected. */
    ExistingSuiteTestId: string | null;
    /** Redaction summary surfaced directly to UI preview badges. */
    RedactionSummary: PromotionRedactionSummary | null;
    /** Compile-time guarantee that `PreviewPromotion` never writes to the database. */
    WritesPerformed: 0;
}

/** Audit metadata stamped onto promoted tests and returned from `ApplyProposal`. */
export interface PromotionAuditMetadata {
    /** User ID that approved and applied the promotion. */
    PromotedByUserId: string;
    /** ISO-8601 timestamp when the promotion was applied. */
    PromotedAt: string;
    /** Origin attribution recorded for the promoted test. */
    Origin: PromotionOrigin;
    /** Source run ID when promoted from a recorded run. */
    SourceRunId: string | null;
    /** Canonical SHA-256 digest of the promoted source Run Tape. */
    SourceDigestSha256: string;
    /** Redaction profile ID used to scrub the promoted payload. */
    RedactionProfileId: string;
    /** Deterministic idempotency key persisted on the test. */
    IdempotencyKey: string;
    /** Optional approval request ID linked to this promotion. */
    ApprovalRequestId: string | null;
}

/** Persistence result returned by `ApplyProposal`. */
export interface PromotionApplyResult {
    /** `true` when a new test/membership was saved OR an existing duplicate was safely returned. */
    Applied: boolean;
    /** Created (or existing duplicate) `MJ: Tests.ID`. */
    TestId: string | null;
    /** Created (or existing duplicate) `MJ: Test Suite Tests.ID` when `TargetSuiteId` was set. */
    SuiteTestId: string | null;
    /** `true` when idempotency returned an existing record instead of inserting a duplicate. */
    IsDuplicate: boolean;
    /** Deterministic idempotency key used for persistence and deduplication. */
    IdempotencyKey: string;
    /** Persisted test status. */
    Status: PromotionTestStatus | null;
    /** Persisted suite cohort, when attached to a suite. */
    Cohort: PromotionCohort | null;
    /** Canonical source tape digest persisted on the test. */
    SourceDigestSha256: string | null;
    /** Audit provenance stamped during persistence. */
    AuditMetadata: PromotionAuditMetadata | null;
    /** Any validation or conflict issues encountered. */
    Issues: PromotionSchemaValidationIssue[];
}

/** Classification of a step diff event emitted by `DecisionForkRunner`. */
export type DecisionForkEventKind =
    | 'unchanged'
    | 'overridden'
    | 'blocked_side_effect'
    | 'diverged'
    | 'downstream_impacted'
    | 'not_evaluated';

/** How a forked step was produced inside the non-destructive fork runner. */
export type DecisionForkExecutionMode =
    | 'RecordedPrefix'
    | 'SimulatedOverride'
    | 'EvaluatedOverride'
    | 'BlockedMutatingAction'
    | 'PreservedReadOnly';

/** Per-step outcome summary recorded by `DecisionForkRunner`. */
export interface DecisionForkStepOutcome {
    /** 1-based step sequence number. */
    StepNumber: number;
    /** Human-readable step label. */
    StepName: string;
    /** Step type from the recorded tape. */
    StepType: RunTapeStep['StepType'];
    /** Whether this step occurred at or after `ForkedFromStep`. */
    IsInForkSuffix: boolean;
    /** Non-destructive execution mode applied to this step. */
    ExecutionMode: DecisionForkExecutionMode;
    /** Original step status before the fork. */
    OriginalStatus: RunTapeStep['Status'];
    /** Resulting step status in the forked tape. */
    ForkedStatus: RunTapeStep['Status'];
    /** Original recorded success flag. */
    OriginalSuccess: boolean | null;
    /** Resulting forked success flag. */
    ForkedSuccess: boolean | null;
    /** `true` when a mutating action/tool was blocked from live execution. */
    BlockedSideEffect: boolean;
    /** Explanation when a mutating action/tool was blocked. */
    BlockedReason: string | null;
    /** Digest of the original step. */
    OriginalDigestSha256: string;
    /** Digest of the forked step. */
    ForkedDigestSha256: string;
}

/** Structured diff event comparing original vs forked step execution. */
export interface DecisionForkDiffEvent {
    /** 1-based step sequence number. */
    StepNumber: number;
    /** Human-readable step label. */
    StepName: string;
    /** Classification of the difference at this step. */
    EventKind: DecisionForkEventKind;
    /** Non-destructive execution mode used to produce this step. */
    ExecutionMode?: DecisionForkExecutionMode;
    /** Changed field names reported by `ReplayInterpreter.CompareTapes`. */
    ChangedFields: RunTapeStepDiff['ChangedFields'];
    /** Original recorded status. */
    OriginalStatus: RunTapeStep['Status'] | null;
    /** Forked step status. */
    ForkedStatus: RunTapeStep['Status'] | null;
    /** Original recorded output value (redacted). */
    OriginalOutput: RunTapeValue;
    /** Forked output value (redacted). */
    ForkedOutput: RunTapeValue;
    /** Overrides applied at or propagated into this step. */
    AppliedOverrides: DecisionForkSwappedOverrides | null;
    /** Reason a mutating action was blocked, when applicable. */
    BlockedReason: string | null;
}

/** Request payload accepted by `DecisionForkRunner.Fork` and `Testing.ForkDecision`. */
export interface DecisionForkRequest {
    /** Source run entity (`'MJ: AI Agent Runs'` or `'MJ: AI Prompt Runs'`) when loading from DB. */
    SourceEntity?: InspectableRunEntity;
    /** UUID primary key of the source execution run when loading from DB. */
    SourceRunId?: string;
    /** Optional pre-built Run Tape (always re-scrubbed and digest-verified). */
    Tape?: RunTape;
    /** Optional redaction profile identifier when loading from DB. */
    RedactionProfileId?: string;
    /** 1-based step number where the fork diverges from the recorded tape. */
    ForkedFromStep: number;
    /** Swapped configuration overrides applied at the fork point. */
    SwappedOverrides: DecisionForkSwappedOverrides;
    /** Optional expected SHA-256 digest of the base tape; mismatch fails closed. */
    ExpectedBaseDigestSha256?: string;
}

/** Result returned by `DecisionForkRunner.Fork` and `Testing.ForkDecision`. */
export interface DecisionForkResult {
    /** `true` when the fork completed safely with zero external side effects. */
    Success: boolean;
    /** 1-based step number where the fork began. */
    ForkedFromStep: number;
    /** Swapped overrides applied from the fork step onward. */
    SwappedOverrides: DecisionForkSwappedOverrides;
    /** Verified original Run Tape. */
    BaseTape: RunTape;
    /** Resulting redacted forked Run Tape (`Fidelity: 'DecisionFork'`). */
    ForkedTape: RunTape;
    /** Structured step-by-step diff events comparing original vs forked outcomes. */
    DiffEvents: DecisionForkDiffEvent[];
    /** Per-step non-destructive execution outcomes. */
    StepOutcomes: DecisionForkStepOutcome[];
    /** Raw tape diffs produced by `ReplayInterpreter.CompareTapes`. */
    StepDiffs: RunTapeStepDiff[];
    /** Step numbers blocked because they looked mutating or side-effecting. */
    BlockedSteps: number[];
    /** Count of mutating actions/tools blocked from live execution. */
    BlockedMutatingActionsCount: number;
    /** Compile-time guarantee: zero live mutating actions invoked. */
    LiveMutatingActionsInvoked: 0;
    /** Compile-time guarantee: zero external side effects performed. */
    ExternalSideEffectsCount: 0;
    /** Optional failure explanation when `Success` is `false`. */
    ErrorMessage?: string;
}
