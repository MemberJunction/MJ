/**
 * @fileoverview Strongly typed contracts for the first-class Agent Learning Canon Cycle
 * MJ Flow workflow (`AgentLearning.CycleWorkflow` -> `'Agent Learning: Canon Cycle Workflow'`).
 *
 * Security & blind-sample privacy contract (Decision A50):
 * - {@link CanonLearningCycleWorkflowPayload} carries ONLY lean scalar IDs, config flags,
 *   counts, and boolean routing flags so sensitive proposal claims, note excerpts, prompt
 *   text, and D41 blind-sample reviewer verdicts NEVER leak into `MJ: AI Agent Runs`,
 *   `MJ: AI Agent Run Steps`, or `MJ: Action Execution Logs`.
 * - Full stage results stay strictly in server memory inside
 *   {@link CanonLearningCycleWorkflowRuntimeState} (Node `AsyncLocalStorage`).
 * - {@link CanonLearningCycleStewardNotificationContext} passed to the extensible Step 5
 *   steward hook is likewise structurally blind-sample-safe (counts, IDs, and reasons only).
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    ConfiguredWorkflowResolutionErrorCode,
    ConfiguredWorkflowResolutionSource,
} from '../ConfiguredWorkflowResolver';
import type { RunDreamingCycleResult } from './CanonDreamingCycleTypes';
import type { RunCanonProposalReviewBatchResult } from '../canon/CanonProposalReviewBatchRunner';
import type { RunCanonProposalReplayVerificationResult } from '../canon/CanonReplayVerifierRuntime';

/** Execution origin for an Agent Learning Canon Cycle workflow run. */
export type CanonLearningCycleTriggerSource = 'Scheduled' | 'OnDemand';

/** Privacy-safe reasons why a finalized learning cycle requires steward attention. */
export type CanonLearningCycleStewardReason =
    | 'NewProposalsGenerated'
    | 'PendingHumanReview'
    | 'NonGraphPendingReview'
    | 'AIReviewBacklog'
    | 'ExpiredProvisional'
    | 'AutoPromotionErrors'
    | 'AttemptCapBacklog'
    | 'StageErrors';

/** Machine-readable error codes returned by {@link CanonLearningCycleWorkflowRunner}. */
export type CanonLearningCycleWorkflowErrorCode =
    | ConfiguredWorkflowResolutionErrorCode
    | 'WORKFLOW_EXECUTION_FAILED'
    | 'PARTIAL_FAILURE'
    | 'CANCELLED'
    | 'PRIOR_STAGE_BLOCKED'
    | 'MODEL_SEPARATION_VIOLATION'
    | 'MISSING_CONTEXT'
    | 'MISSING_PARAMETER'
    | 'MISSING_PROPOSAL_ID'
    | 'ACCESS_DENIED'
    | 'AGENT_NOT_FOUND'
    | 'GRAPH_NOT_FOUND'
    | 'INVALID_CONFIGURATION'
    | 'UNKNOWN_COST_STOP'
    | 'INFRASTRUCTURE_ERROR';

/** Input passed to {@link CanonLearningCycleWorkflowRunner.Execute}. */
export interface CanonLearningCycleWorkflowRunInput {
    /** Metadata/data provider scoped to the acting caller. */
    readonly Provider: IMetadataProvider;
    /** Acting principal on whose behalf every learning/review operation runs. */
    readonly User: UserInfo;
    /** Optional `MJ: Applications.ID` enabling an app-scoped `AgentLearning.CycleWorkflow` override. */
    readonly ApplicationID?: string | null;
    /** Execution origin (`'Scheduled'` or `'OnDemand'`). Defaults to `'OnDemand'`. */
    readonly TriggerSource?: CanonLearningCycleTriggerSource;
    /**
     * When `true`, refuses to fall back to in-process registered steps if the canonical workflow
     * metadata is not seeded in `MJ: AI Agents`.
     */
    readonly RequireConfiguredWorkflow?: boolean;
    /** Optional cooperative cancellation signal propagated through the Flow and every stage. */
    readonly AbortSignal?: AbortSignal;

    // ── Dreaming Stage Inputs (Step 1) ──────────────────────────────────────────────
    /** Target `MJ: AI Agents.ID` for Step 1 dreaming (or supply `AgentName`). */
    readonly AgentID?: string | null;
    /** Target `MJ: AI Agents.Name` for Step 1 dreaming when `AgentID` is omitted. */
    readonly AgentName?: string | null;
    /** Optional `CompanyID` scoping the dreaming cycle. */
    readonly CompanyID?: string | null;
    /** Optional `MJ: Users.ID` scoping private agent notes (cross-user requires Owner/Admin). */
    readonly UserID?: string | null;
    /** Optional `MJ: Users.ID` on whose behalf proposals are requested (cross-user requires Owner/Admin). */
    readonly RequestForUserID?: string | null;
    /** Optional AI Configuration name applied to dreaming managed prompts. */
    readonly AIConfigurationName?: string | null;
    /** Optional explicit synthesizer model ID override for dreaming. */
    readonly ProposerModelID?: string | null;
    /** Optional explicit cold-falsifier model ID override (must differ from proposer per D33). */
    readonly FalsifierModelID?: string | null;
    /** Optional tighter shared USD cost cap across Step 1 Dreaming and Step 2 AI Review (bounded by `canon.learning.maxDreamCycleCostUSD`; `0` skips paid calls at `$0`). */
    readonly MaxCostUSD?: number;
    /** Optional minimum calibrated cold-falsifier gate probability in `[0, 1]`. */
    readonly MinGateProbability?: number;
    /** Optional maximum juxtaposition samples processed during dreaming. */
    readonly MaxSamples?: number;
    /** Optional tighter scan limit per source (bounded by `canon.learning.maxDreamSampleScanRows`). */
    readonly MaxSampleScanRows?: number;

    // ── Review, Replay & Provisional Expiry Inputs (Steps 2–3) ──────────────────────
    /** Optional active graph name or ID. When omitted, processes all active graphs caller can Use. */
    readonly GraphName?: string | null;
    /** Optional single `Awaiting Approval` proposal ID for review and/or counterfactual replay. */
    readonly ProposalID?: string | null;
    /** Optional Failed/attempt-capped proposal ID to reset to Pending before review (Owner/Approve). */
    readonly ResetProposalID?: string | null;
    /** Optional maximum proposals to AI-review in Step 2 (bounded by `canon.aiReview.maxBatchSize`). */
    readonly MaxProposals?: number;
    /** Optional maximum trials for D34 counterfactual replay (bounded by `canon.replay.maxTrials`). */
    readonly ReplayMaxTrials?: number;

    // ── Memory Manager Coordination Inputs (Step 0) ─────────────────────────────────
    /**
     * Whether Step 0 runs an idempotent Memory Manager extraction & consolidation sync before
     * Dreaming (honoring `MemorySyncCooldownMinutes`, in-flight run detection, and all canonical
     * note protection invariants). Defaults to `true` (or `false` on replay-only / `DryRun` runs).
     */
    readonly RunMemoryConsolidation?: boolean;
    /**
     * Minimum minutes since the last completed `'Memory Manager'` run before Step 0 triggers a
     * fresh sync, preventing redundant extraction alongside the 15-minute `.memory-manager-job.json`
     * cron (default `10`).
     */
    readonly MemorySyncCooldownMinutes?: number;
    /**
     * Maximum milliseconds Step 0 waits for an already-running `'Memory Manager'` run to finish
     * before continuing to Dreaming (`0` disables waiting; default `30000`).
     */
    readonly MemorySyncWaitMaxMs?: number;

    // ── Stage Control Flags ─────────────────────────────────────────────────────────
    /**
     * Whether Step 1 executes dreaming. Defaults to `true` when `AgentID`/`AgentName` is supplied
     * OR on `'Scheduled'` runs (auto-discovering active memory-enabled agents under a single shared
     * `canon.learning.maxDreamCycleCostUSD` cap, skipping cleanly at `$0` when idle or <2 models),
     * and `false` on untargeted `'OnDemand'` or replay-only (Decision A64) invocations.
     */
    readonly RunDreaming?: boolean;
    /**
     * Whether Step 2 executes independent AI proposal review. Defaults to `true`, except when
     * `RunCounterfactualReplay` is `true` and `RunAIReview` was not explicitly set (Decision A64).
     */
    readonly RunAIReview?: boolean;
    /**
     * Whether Step 2 runs governed automatic promotion after non-blind AI Approve verdicts.
     * Defaults to `true` (or `false` on replay-only invocations per Decision A64).
     */
    readonly AutoPromote?: boolean;
    /**
     * Whether Step 2 runs D34 counterfactual replay verification for `ProposalID`.
     * Defaults to `false`.
     */
    readonly RunCounterfactualReplay?: boolean;
    /**
     * Whether Step 3 scans expired D28 Provisional items and raises ratification proposals.
     * Defaults to `true`, except on replay-only invocations unless explicitly set (Decision A64).
     */
    readonly RunProvisionalExpiry?: boolean;
    /**
     * When `true`, dreaming runs without persisting cycle/proposal rows, and Steps 2, 3, and 5
     * skip all mutating reset, replay stamping, review, promotion, provisional expiry, and steward
     * notification work. Defaults to `false`.
     */
    readonly DryRun?: boolean;
    /**
     * When `true` (default), Step 5 runs whenever the finalized non-dry-run cycle has items or
     * errors needing steward review.
     */
    readonly NotifyStewards?: boolean;
}

/** Normalized boolean stage flags derived consistently across runner and actions. */
export interface NormalizedCanonLearningCycleFlags {
    readonly RunMemoryConsolidation: boolean;
    readonly RunDreaming: boolean;
    readonly RunAIReview: boolean;
    readonly AutoPromote: boolean;
    readonly RunCounterfactualReplay: boolean;
    readonly RunProvisionalExpiry: boolean;
    readonly DryRun: boolean;
    readonly NotifyStewards: boolean;
}

/**
 * Privacy-safe lean summary emitted by Step 4 (`Agent Learning: Finalize Learning Cycle`).
 * Contains ONLY IDs, counts, booleans, and non-content status flags — NEVER candidate claims,
 * note text, evidence excerpts, or D41 blind-sample reviewer verdicts.
 */
export interface CanonLearningCycleStageSummary {
    readonly TriggerSource: CanonLearningCycleTriggerSource;
    readonly DryRun: boolean;
    readonly MemoryExecuted: boolean;
    readonly MemorySkipped: boolean;
    readonly MemoryManagerRunID: string | null;
    readonly DreamingExecuted: boolean;
    readonly DreamingSkipped: boolean;
    readonly LearningCycleID: string | null;
    readonly LearningCycleIDs: readonly string[];
    readonly SamplesProcessed: number;
    readonly ProposalsGenerated: number;
    readonly ProposalsAwaitingApproval: number;
    readonly ProposalsFilteredOut: number;
    readonly DreamingCostUSD: number;
    readonly ReviewCostUSD: number;
    readonly TotalCostUSD: number;
    readonly ReviewStoppedAtCostCap: boolean;
    readonly StoppedAtCostCap: boolean;
    readonly ResetProposalID: string | null;
    readonly ReplayExecuted: boolean;
    readonly ReplaySkipped: boolean;
    readonly ReplayTrialsCount: number;
    readonly ReplayWinDelta: number | null;
    readonly ReviewExecuted: boolean;
    readonly ReviewSkipped: boolean;
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly AutoPromotionErrorCount: number;
    readonly PendingHumanReviewCount: number;
    readonly AIReviewBacklogCount: number;
    readonly FailedReviewCount: number;
    readonly AttemptCapBacklogCount: number;
    readonly SkippedReviewCount: number;
    readonly NonGraphScopeCount: number;
    readonly ExpiryExecuted: boolean;
    readonly ExpirySkipped: boolean;
    readonly ExpiredProvisionalRaisedCount: number;
    readonly ExpiryErrorCount: number;
    readonly AuthorizedGraphIDs: readonly string[];
    readonly NeedsStewardReview: boolean;
    readonly StewardReasons: readonly CanonLearningCycleStewardReason[];
}

/**
 * Privacy-safe Flow payload flowing between Steps 0–5 of `Agent Learning: Canon Cycle Workflow`.
 * Contains strictly scalar IDs, config flags, counts, and routing booleans.
 */
export interface CanonLearningCycleWorkflowPayload {
    // ── Seeded input parameters ─────────────────────────────────────────────────────
    TriggerSource: CanonLearningCycleTriggerSource;
    AgentID: string | null;
    AgentName: string | null;
    CompanyID: string | null;
    UserID: string | null;
    RequestForUserID: string | null;
    AIConfigurationName: string | null;
    ProposerModelID: string | null;
    FalsifierModelID: string | null;
    MaxCostUSD: number | null;
    MinGateProbability: number | null;
    MaxSamples: number | null;
    MaxSampleScanRows: number | null;
    GraphName: string | null;
    ProposalID: string | null;
    ResetProposalID: string | null;
    MaxProposals: number | null;
    ReplayMaxTrials: number | null;
    RunMemoryConsolidation: boolean;
    MemorySyncCooldownMinutes: number | null;
    MemorySyncWaitMaxMs: number | null;
    RunDreaming: boolean;
    RunAIReview: boolean;
    AutoPromote: boolean;
    RunCounterfactualReplay: boolean;
    RunProvisionalExpiry: boolean;
    DryRun: boolean;
    NotifyStewards: boolean;

    // ── Step 0 outputs (Memory Manager Coordination) ────────────────────────────────
    MemoryCompleted?: boolean;
    MemoryBlocked?: boolean;
    MemoryPartialFailure?: boolean;
    MemoryExecuted?: boolean;
    MemorySkipped?: boolean;
    MemoryManagerRunID?: string | null;

    // ── Step 1 outputs (Dreaming) ───────────────────────────────────────────────────
    DreamingCompleted?: boolean;
    DreamingBlocked?: boolean;
    DreamingPartialFailure?: boolean;
    DreamingExecuted?: boolean;
    DreamingSkipped?: boolean;
    LearningCycleID?: string | null;
    SamplesProcessed?: number;
    ProposalsGenerated?: number;
    ProposalsFilteredOut?: number;
    DreamingCostUSD?: number;
    StoppedAtCostCap?: boolean;

    // ── Step 2 outputs (Verify & Review) ────────────────────────────────────────────
    ReviewCompleted?: boolean;
    ReviewBlocked?: boolean;
    ReviewPartialFailure?: boolean;
    ReviewExecuted?: boolean;
    ReviewSkipped?: boolean;
    ReviewCostUSD?: number;
    ReviewStoppedAtCostCap?: boolean;
    ReviewedCount?: number;
    AutoPromotedCount?: number;
    AutoPromotionErrorCount?: number;
    PendingHumanReviewCount?: number;
    AIReviewBacklogCount?: number;
    FailedReviewCount?: number;
    AttemptCapBacklogCount?: number;
    SkippedReviewCount?: number;
    NonGraphScopeCount?: number;
    ReplayExecuted?: boolean;
    ReplaySkipped?: boolean;
    ReplayTrialsCount?: number;
    ReplayWinDelta?: number | null;

    // ── Step 3 outputs (Provisional Expiry) ─────────────────────────────────────────
    ExpiryCompleted?: boolean;
    ExpiryBlocked?: boolean;
    ExpiryPartialFailure?: boolean;
    ExpiryExecuted?: boolean;
    ExpirySkipped?: boolean;
    ExpiredProvisionalRaisedCount?: number;
    ExpiryErrorCount?: number;

    // ── Step 4 outputs (Finalize) ───────────────────────────────────────────────────
    CycleFinalized?: boolean;
    NeedsStewardReview?: boolean;
    HasPartialErrors?: boolean;
    TotalAutoPromoted?: number;
    TotalPendingStewardReview?: number;
    TotalExpiredProvisionalRaised?: number;
    TotalCostUSD?: number;
    CycleSummary?: CanonLearningCycleStageSummary;

    // ── Step 5 outputs (Steward Notification Hook) ──────────────────────────────────
    StewardNotified?: boolean;
    NotificationSummary?: CanonLearningCycleStewardNotificationOutcome;
}

/**
 * Structurally blind-sample-safe context handed to the extensible Step 5 hook
 * (`AgentLearningNotifyStewardQueueAction.NotifyStewards`).
 * NEVER exposes raw proposal claims, note text, evidence excerpts, or hidden blind-sample verdicts.
 */
export interface CanonLearningCycleStewardNotificationContext {
    readonly TriggerSource: CanonLearningCycleTriggerSource;
    readonly DryRun: boolean;
    readonly LearningCycleID: string | null;
    readonly GraphIDs: readonly string[];
    readonly ProposalsGenerated: number;
    readonly ProposalsAwaitingApproval?: number;
    readonly NonGraphScopeCount?: number;
    readonly AIReviewBacklogCount?: number;
    readonly ReviewedCount: number;
    readonly AutoPromotedCount: number;
    readonly AutoPromotionErrorCount: number;
    readonly PendingHumanReviewCount: number;
    readonly ExpiredProvisionalRaisedCount: number;
    readonly FailedReviewCount: number;
    readonly AttemptCapBacklogCount: number;
    readonly ExpiryErrorCount: number;
    readonly Reasons: readonly CanonLearningCycleStewardReason[];
}

/** Structured outcome emitted by Step 5 (`Agent Learning: Notify Steward Queue`). */
export interface CanonLearningCycleStewardNotificationOutcome {
    readonly Notified: boolean;
    readonly Channel: string;
    readonly Reasons: readonly CanonLearningCycleStewardReason[];
    readonly PendingHumanReviewCount: number;
    readonly ExpiredProvisionalRaisedCount: number;
    readonly ErrorCount: number;
    readonly Message: string;
}

/** Authoritative finalized cycle outcome stored in server memory by Step 4. */
export interface CanonLearningCycleWorkflowFinalOutcome {
    readonly Success: boolean;
    readonly PartialFailure: boolean;
    readonly BlockedByCode?: CanonLearningCycleWorkflowErrorCode;
    readonly NeedsStewardReview: boolean;
    readonly Summary: CanonLearningCycleStageSummary;
    readonly Errors: readonly string[];
}

/**
 * Per-run server-only in-memory state held inside Node `AsyncLocalStorage` so full stage results
 * (including dreaming outcomes, batch review items, autonomy suggestions, and replay details)
 * never cross into `MJ: AI Agent Runs`, `MJ: AI Agent Run Steps`, or `MJ: Action Execution Logs`.
 */
export interface CanonLearningCycleWorkflowRuntimeState {
    MemoryExecuted?: boolean;
    MemorySkipped?: boolean;
    MemoryManagerRunID?: string | null;
    DreamingResult?: RunDreamingCycleResult;
    DreamingSkipped?: boolean;
    /** Shared USD budget cap established for Step 1 + Step 2 on Scheduled or explicit MaxCostUSD runs. */
    SharedBudgetCapUSD?: number;
    /** Authoritative cumulative USD spend recorded across all Step 1 + Step 2 prompt executions in this run. */
    CumulativeSpentUSD?: number;
    /** True when any paid stage encountered an unknown prompt-run cost (A2), halting subsequent paid stages. */
    StoppedForUnknownCost?: boolean;
    /** Number of paid LLM stages currently executing (tracks mid-flight cancel races, Opus R12-L4). */
    ActivePaidStageCount?: number;
    ResetProposalID?: string | null;
    ReplayVerificationResult?: RunCanonProposalReplayVerificationResult;
    ReviewBatchResult?: RunCanonProposalReviewBatchResult;
    ReviewSkipped?: boolean;
    ExpiryBatchResult?: RunCanonProposalReviewBatchResult;
    ExpirySkipped?: boolean;
    AuthorizedGraphIDs?: string[];
    FinalOutcome?: CanonLearningCycleWorkflowFinalOutcome;
    StewardNotificationOutcome?: CanonLearningCycleStewardNotificationOutcome;
    Step0Blocked?: boolean;
    Step0ErrorCode?: CanonLearningCycleWorkflowErrorCode;
    Step0ErrorMessage?: string;
    Step1Blocked?: boolean;
    Step1ErrorCode?: CanonLearningCycleWorkflowErrorCode;
    Step1ErrorMessage?: string;
    Step2Blocked?: boolean;
    Step2ErrorCode?: CanonLearningCycleWorkflowErrorCode;
    Step2ErrorMessage?: string;
    Step3Blocked?: boolean;
    Step3ErrorCode?: CanonLearningCycleWorkflowErrorCode;
    Step3ErrorMessage?: string;
    Step4ErrorMessage?: string;
    Step5ErrorMessage?: string;
}

/** End-to-end outcome returned by {@link CanonLearningCycleWorkflowRunner.Execute}. */
export interface CanonLearningCycleWorkflowRunResult {
    readonly Success: boolean;
    readonly ExecutedViaWorkflow: boolean;
    readonly DisabledBySetting?: boolean;
    readonly SkippedForOverlap?: boolean;
    readonly IsMisconfigured?: boolean;
    readonly PartialFailure?: boolean;
    readonly WorkflowAgentID?: string;
    readonly WorkflowAgentName?: string;
    readonly ResolutionSource?: ConfiguredWorkflowResolutionSource;
    readonly ErrorCode?: CanonLearningCycleWorkflowErrorCode;
    readonly ErrorMessage?: string;
    readonly Payload?: CanonLearningCycleWorkflowPayload;
    readonly FinalOutcome?: CanonLearningCycleWorkflowFinalOutcome;
    readonly StewardNotificationOutcome?: CanonLearningCycleStewardNotificationOutcome;
    readonly DreamingResult?: RunDreamingCycleResult;
    readonly ReviewBatchResult?: RunCanonProposalReviewBatchResult;
    readonly ReplayVerificationResult?: RunCanonProposalReplayVerificationResult;
    readonly ExpiryBatchResult?: RunCanonProposalReviewBatchResult;
    /** Authoritative cumulative USD spend across all paid stages executed before completion, block, or cancellation (Opus R4-M8). */
    readonly CumulativeSpentUSD?: number;
    /** True when any paid stage encountered unknown model cost (A2). */
    readonly StoppedForUnknownCost?: boolean;
    readonly Errors: readonly string[];
}

/** Injectable runner interface for executing the Agent Learning Canon Cycle workflow. */
export interface CanonLearningCycleWorkflowRunner {
    Execute(input: CanonLearningCycleWorkflowRunInput): Promise<CanonLearningCycleWorkflowRunResult>;
}
