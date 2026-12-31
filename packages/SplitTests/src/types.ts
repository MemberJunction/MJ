import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  MJEngagementEventEntity,
  MJSplitTestAssignmentEntity,
  MJSplitTestEntity,
  MJSplitTestEntity_ISplitTestAudienceSource,
  MJSplitTestEntity_ISplitTestConfiguration,
  MJSplitTestEntity_ISplitTestGoalConfiguration,
  MJSplitTestEntity_ISplitTestVariantConfiguration,
  MJSplitTestGoalEntity,
} from '@memberjunction/core-entities';
import type { SplitTestJsonObject, SplitTestSubjectRef } from '@memberjunction/split-tests-client';

import type { GoalDecisionMetrics } from './StatisticsEngine';

/**
 * Bandit allocation algorithm. `'Thompson Sampling'` and `'Upper Confidence Bound'` map 1:1 to the
 * `SplitTest.PartitionStrategy` values of the same name; the remaining algorithms are selected via
 * `SplitTest.Configuration.BanditAlgorithm` on a bandit-strategy test (no schema change required).
 */
export type BanditAlgorithm =
  | 'Thompson Sampling'
  | 'Top-Two Thompson Sampling'
  | 'Upper Confidence Bound'
  | 'Epsilon-Greedy'
  | 'Softmax';

/**
 * Typed bandit, elimination, and Bayesian decision settings read from `SplitTest.Configuration`
 * (top-level keys, falling back to `Configuration.Custom[key]`). Every field is optional; absent
 * or invalid values are omitted so callers can apply their own defaults with `??`.
 */
export interface SplitTestBanditConfig {
  /** Per-arm auto-elimination threshold ε in (0, 1): arms with `P(best) < ε` are dropped. Unset disables auto-elimination. */
  AutoEliminateThreshold?: number;
  /** Minimum exposed sample size an arm needs before it can be auto-eliminated (>= 0). */
  MinSampleSizeBeforeElimination?: number;
  /** When true (the default when consumed), the control arm is never auto-eliminated. */
  ProtectControlFromElimination?: boolean;
  /** Minimum exploration share per active arm in [0, 1] (falls back to legacy `BanditMinWeightFloor`; `0` is honored). */
  MinWeightFloor?: number;
  /** Expected-loss stopping rule: promote/recommend an arm whose expected loss is <= this value (>= 0). */
  ExpectedLossThreshold?: number;
  /** Half-width (> 0) of the Region of Practical Equivalence on the conversion-rate scale. */
  RopeHalfWidth?: number;
  /** Bandit allocation algorithm override for bandit-strategy tests. */
  BanditAlgorithm?: BanditAlgorithm;
  /** Epsilon-Greedy exploration probability in [0, 1]. */
  Epsilon?: number;
  /** Epsilon-Greedy decay rate (>= 0): `ε_eff = ε / sqrt(1 + decay · totalExposures)`. */
  EpsilonDecay?: number;
  /** Softmax (Boltzmann) temperature (> 0) on the conversion-rate scale. */
  SoftmaxTemperature?: number;
  /** Top-Two Thompson Sampling probability in (0, 1) of serving the top Thompson draw. */
  TopTwoBeta?: number;
}

/**
 * Test-level configuration accepted on creation: the generated `ISplitTestConfiguration` shape plus
 * the typed {@link SplitTestBanditConfig} settings, all persisted as top-level keys.
 */
export type SplitTestConfigurationInput = MJSplitTestEntity_ISplitTestConfiguration & SplitTestBanditConfig;

/** Why a variant was removed from active traffic. */
export type VariantEliminationReason = 'bayesian_prob_below_threshold' | 'manual';

/** Elimination state stored as top-level keys on `SplitTestVariant.Configuration` JSON. */
export interface VariantEliminationInfo {
  /** True when the arm no longer receives new traffic. */
  Eliminated: boolean;
  /** ISO-8601 timestamp of elimination. */
  EliminatedAt: string | null;
  /** Why the arm was eliminated. */
  EliminationReason: VariantEliminationReason | null;
  /** The arm's `P(best)` at the moment it was eliminated, when known. */
  EliminationProbBeatBest: number | null;
  /** Traffic weight the arm held before elimination (used by restore). */
  PreviousTrafficWeight: number | null;
}

/** A variant eliminated (automatically or manually) during an engine operation. */
export interface EliminatedVariantInfo {
  /** Variant ID. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** ISO-8601 elimination timestamp. */
  EliminatedAt: string;
  /** Why the arm was eliminated. */
  EliminationReason: VariantEliminationReason;
  /** The arm's `P(best)` at elimination, when known. */
  EliminationProbBeatBest: number | null;
  /** Traffic weight held before elimination. */
  PreviousTrafficWeight: number;
}

/** Input for {@link SplitTestEngine.DropSplitTestVariant}. */
export interface DropSplitTestVariantInput {
  /** Split test ID. */
  SplitTestID: string;
  /** Variant to drop from active traffic. */
  VariantID: string;
}

/** Input for {@link SplitTestEngine.RestoreSplitTestVariant}. */
export interface RestoreSplitTestVariantInput {
  /** Split test ID. */
  SplitTestID: string;
  /** Previously eliminated variant to restore to active traffic. */
  VariantID: string;
}

/** Result of a manual drop/restore operation. */
export interface VariantLifecycleResult {
  /** Split test ID. */
  SplitTestID: string;
  /** Target variant ID. */
  VariantID: string;
  /** Target variant key. */
  VariantKey: string;
  /** Elimination state of the target after the operation. */
  Eliminated: boolean;
  /** Every traffic-weight change persisted by the operation (target included). */
  UpdatedWeights: BanditWeightUpdateInfo[];
}

/**
 * Predictive Studio scoring input passed to an {@link IPredictiveStudioVariantScorer}.
 */
export interface PredictiveVariantScoreInput {
  /** Split test ID being scored. */
  SplitTestID: string;
  /** `MJ: ML Models` ID configured on `SplitTest.Configuration.PredictiveModelID`. */
  PredictiveModelID: string;
  /** Variant ID being scored. */
  VariantID: string;
  /** Variant key within the split test. */
  VariantKey: string;
  /** Variant display name. */
  VariantName: string;
  /** Variant configuration payload. */
  Configuration: MJSplitTestEntity_ISplitTestVariantConfiguration | null;
}

/**
 * Output returned by a Predictive Studio variant scorer.
 */
export interface PredictiveVariantScoreOutput {
  /** Pre-traffic predicted conversion/success probability in [0, 1]. */
  PredictedScore: number;
  /** Optional pseudo-sample strength used to derive Beta(alpha, beta) priors. */
  PriorStrength?: number;
}

/**
 * Pluggable Predictive Studio hook supplying pre-traffic `PredictedScore` forecasts
 * and informed Bayesian priors for split test variants.
 */
export interface IPredictiveStudioVariantScorer {
  /** Computes a pre-traffic predicted performance score for a variant. */
  ScoreVariant(
    input: PredictiveVariantScoreInput,
    contextUser: UserInfo,
  ): Promise<PredictiveVariantScoreOutput | null>;
}

/**
 * Shared execution options for {@link SplitTestEngine} operations.
 * Always forwards `ContextUser` and optional `Provider` to maintain multi-provider
 * and server-side security isolation.
 */
export interface SplitTestExecutionOptions {
  /** Executing user context for entity reads/writes and permissions. */
  ContextUser: UserInfo;
  /** Optional metadata/data provider; defaults to `Metadata.Provider` when omitted. */
  Provider?: IMetadataProvider;
  /** Optional deterministic wall-clock override for reproducible testing. */
  Now?: Date;
  /** Optional deterministic PRNG seed for Monte Carlo Bayesian / bandit computations. */
  Seed?: number;
  /** Optional HMAC secret override for `?mj_stg=` carryover token sign/verify. */
  CarryoverSecret?: string;
  /** Optional Predictive Studio scorer for `PredictedScore` pre-scoring. */
  PredictiveScorer?: IPredictiveStudioVariantScorer;
}

/** Variant definition supplied to {@link SplitTestEngine.CreateAndPartition}. */
export interface CreateSplitTestVariantInput {
  /** Short unique key within the test (matched across SplitTestGroup). */
  VariantKey: string;
  /** Display name of the variant. */
  Name: string;
  /** True for the baseline control arm (mutually exclusive with `IsHoldout`). */
  IsControl?: boolean;
  /** True for an unexposed holdout arm (mutually exclusive with `IsControl`). */
  IsHoldout?: boolean;
  /** Relative or percentage traffic weight. */
  TrafficWeight?: number;
  /** Fixed quota count when `AllocationMode` is `'Fixed Count'`. */
  FixedCount?: number | null;
  /** Surface-specific variant payload overrides. */
  Configuration?: MJSplitTestEntity_ISplitTestVariantConfiguration | null;
  /** Optional pre-supplied Predictive Studio score in [0, 1]. */
  PredictedScore?: number | null;
  /** Optional explicit Beta alpha prior. */
  AlphaPrior?: number | null;
  /** Optional explicit Beta beta prior. */
  BetaPrior?: number | null;
}

/** Goal definition supplied to {@link SplitTestEngine.CreateAndPartition}. */
export interface CreateSplitTestGoalInput {
  /** Unique goal name within the split test. */
  Name: string;
  /** Role in decisioning (`'Primary' | 'Guardrail' | 'Secondary'`). */
  GoalRole?: MJSplitTestGoalEntity['GoalRole'];
  /** Signal source (`'Engagement Event' | 'Comms Activity' | 'Entity Condition' | 'Manual'`). */
  GoalKind: MJSplitTestGoalEntity['GoalKind'];
  /** Goal matching rules and optional numeric value property path. */
  Configuration?: MJSplitTestEntity_ISplitTestGoalConfiguration | null;
  /** Optimization direction (`'Maximize' | 'Minimize'`). */
  Direction?: MJSplitTestGoalEntity['Direction'];
  /** Threshold on a Guardrail goal that triggers automatic kill-switch when breached. */
  GuardrailKillThreshold?: number | null;
}

/** Input contract for {@link SplitTestEngine.CreateAndPartition}. */
export interface CreateAndPartitionInput {
  /** Display name of the split test. */
  Name: string;
  /** Unique URL-safe slug for SDK/adapter lookups. */
  Slug: string;
  /** Optional hypothesis and notes. */
  Description?: string | null;
  /** Optional parent `MJ: Split Test Groups` ID for cross-channel carryover. */
  SplitTestGroupID?: string | null;
  /** Target surface kind (`Page`, `Email`, `Prompt`, `Agent`, `Tour`, `Checkout`, `Form`, `Custom`). */
  TargetKind: MJSplitTestEntity['TargetKind'];
  /** Optional polymorphic owner entity ID. */
  OwnerEntityID?: string | null;
  /** Optional polymorphic owner record ID. */
  OwnerRecordID?: string | null;
  /** Optional audience source to resolve and partition into variant & holdout `MJ: Lists`. */
  AudienceSource?: MJSplitTestEntity_ISplitTestAudienceSource | null;
  /** Assignment algorithm (`Random`, `Stratified`, `Thompson Sampling`, `Upper Confidence Bound`). */
  PartitionStrategy?: MJSplitTestEntity['PartitionStrategy'];
  /** Optional field names used to balance strata when `PartitionStrategy` is `'Stratified'`. */
  StratifyByFields?: string[];
  /** Percentage or Fixed Count allocation mode. */
  AllocationMode?: MJSplitTestEntity['AllocationMode'];
  /** Percentage (0..100) reserved for unexposed holdout. */
  HoldoutPct?: number;
  /** Fixed count reserved for holdout when `AllocationMode` is `'Fixed Count'`. */
  HoldoutCount?: number | null;
  /** Hours after exposure during which conversions attribute (default 168). */
  AttributionWindowHours?: number;
  /** Minimum exposed sample size per variant before bandit weight shifts or winner declaration. */
  MinSampleSizePerVariant?: number;
  /** Statistical confidence threshold (default 0.95). */
  ConfidenceThreshold?: number;
  /** Test-level configuration (bandit floor, hash salt, PredictiveModelID, auto-kill, auto-promote, bandit/pruning settings). */
  Configuration?: SplitTestConfigurationInput | null;
  /** Initial lifecycle status (defaults to `'Running'`). */
  Status?: MJSplitTestEntity['Status'];
  /** Optional `MJ: List Categories` ID for materialized variant and holdout lists. */
  ListCategoryID?: string | null;
  /** Variants to create for the split test. */
  Variants: CreateSplitTestVariantInput[];
  /** Optional goals to create for the split test. */
  Goals?: CreateSplitTestGoalInput[];
}

/** Result returned by {@link SplitTestEngine.CreateAndPartition}. */
export interface CreateAndPartitionResult {
  /** Created `MJ: Split Tests` primary key. */
  SplitTestID: string;
  /** Split test slug. */
  Slug: string;
  /** Persisted lifecycle status. */
  Status: MJSplitTestEntity['Status'];
  /** Materialized `MJ: Lists` IDs keyed by `VariantKey` for non-holdout variants. */
  VariantListIDs: Record<string, string>;
  /** Materialized `MJ: Lists` ID for the holdout arm, or `null` when no holdout was partitioned. */
  HoldoutListID: string | null;
  /** Created `MJ: Split Test Variants` IDs keyed by `VariantKey`. */
  VariantIDsByKey: Record<string, string>;
  /** Created `MJ: Split Test Goals` IDs keyed by goal `Name`. */
  GoalIDsByName: Record<string, string>;
  /** Total resolved audience records partitioned. */
  TotalAudienceCount: number;
  /** Count of partitioned records per variant key. */
  PartitionCounts: Record<string, number>;
  /** Count of partitioned records placed into holdout. */
  HoldoutCount: number;
  /** Count of excess records left unassigned in `Fixed Count` mode. */
  UnassignedCount: number;
  /** Strata balance breakdown keyed by canonical stratum key -> variant key -> count. */
  StrataBreakdown: Record<string, Record<string, number>>;
}

/** Verification status of an inbound cross-channel carryover token during assignment. */
export type CarryoverTokenResolutionStatus =
  | 'NotProvided'
  | 'Applied'
  | 'GroupMismatch'
  | 'VariantFallback'
  | 'InvalidSignature'
  | 'Expired'
  | 'IgnoredLifecycle'
  | 'IgnoredSticky';

/** Input contract for {@link SplitTestEngine.Assign}. */
export interface AssignSubjectInput {
  /** Split test ID (provide either `SplitTestID` or `Slug`). */
  SplitTestID?: string;
  /** Split test slug (provide either `SplitTestID` or `Slug`). */
  Slug?: string;
  /** Subject being assigned. */
  Subject: SplitTestSubjectRef;
  /** Optional anonymous Visitor ID to promote into a principal/user assignment (`PromotedFromVisitorID`). */
  AnonymousVisitorID?: string | null;
  /** Optional raw `?mj_stg=<groupId>:<variantKey>:<sig>` token from an inbound URL. */
  CarryoverToken?: string | null;
  /** When true, throws an error instead of falling back if `CarryoverToken` fails HMAC verification. */
  ThrowOnInvalidCarryoverToken?: boolean;
  /** When true, records an immediate non-machine exposure alongside assignment. */
  RecordExposureImmediately?: boolean;
  /** Optional channel tag used when `RecordExposureImmediately` is true. */
  ExposureChannel?: MJEngagementEventEntity['Channel'];
  /** Optional flag indicating suspected machine/bot traffic when recording immediate exposure. */
  IsMachineEvent?: boolean;
}

/** Result returned by {@link SplitTestEngine.Assign}. */
export interface AssignSubjectResult {
  /** Persisted `MJ: Split Test Assignments` ID, or empty string when served ephemerally without persisting. */
  AssignmentID: string;
  /** Split test ID. */
  SplitTestID: string;
  /** Split test slug. */
  SplitTestSlug: string;
  /** Current lifecycle status of the split test (`Draft`, `Scheduled`, `Running`, `Paused`, `Killed`, `Completed`, `Promoted`). */
  SplitTestStatus: MJSplitTestEntity['Status'];
  /** Parent `MJ: Split Test Groups` ID, if configured. */
  SplitTestGroupID: string | null;
  /** Effective serving `MJ: Split Test Variants` ID. */
  VariantID: string;
  /** Effective serving variant key. */
  VariantKey: string;
  /** Effective serving variant display name. */
  VariantName: string;
  /** True when serving the baseline control variant. */
  IsControl: boolean;
  /** True when serving an unexposed holdout variant. */
  IsHoldout: boolean;
  /** Canonical deduplication key for the subject. */
  SubjectKey: string;
  /** Origin of the assignment decision. */
  AssignmentSource: MJSplitTestAssignmentEntity['AssignmentSource'];
  /** Original Visitor ID when promoted from an anonymous assignment. */
  PromotedFromVisitorID: string | null;
  /** True when an existing sticky assignment was found. */
  WasExisting: boolean;
  /** True when an anonymous visitor assignment was promoted to a principal/user during this call. */
  WasPromoted: boolean;
  /**
   * True when the effective serving variant was overridden by a non-`Running` lifecycle status
   * (`Killed`/`Paused`/`Draft`/`Scheduled`/unknown -> control; `Completed` -> winner or control;
   * `Promoted` -> winner or control). Persisted holdout subjects remain suppressed in holdout
   * (`IsHoldout = true`, `LifecycleOverridden = false`) for every non-`Running` status except
   * `Promoted` with a resolved `WinnerVariantID`, which releases holdout into the promoted winner.
   */
  LifecycleOverridden: boolean;
  /**
   * Persisted `SplitTestVariantID` from the stored assignment row (preserved intact for analysis
   * even when {@link LifecycleOverridden} routes traffic to control or winner), or `null` when ephemeral.
   */
  PersistedVariantID: string | null;
  /**
   * Persisted variant key from the stored assignment row, or `null` when served ephemerally.
   */
  PersistedVariantKey: string | null;
  /** Newly generated HMAC-signed `?mj_stg=<groupId>:<variantKey>:<sig>` token when active test belongs to a group and secret is available. */
  CarryoverToken: string | null;
  /** Outcome of evaluating any inbound `CarryoverToken`. */
  CarryoverTokenStatus: CarryoverTokenResolutionStatus;
  /** Parsed effective variant configuration payload. */
  Configuration: MJSplitTestEntity_ISplitTestVariantConfiguration | null;
}

/** Input contract for {@link SplitTestEngine.RecordExposure}. */
export interface RecordExposureInput {
  /** Existing assignment ID (provide either `AssignmentID` or `SplitTestID`/`Slug` + `Subject`). */
  AssignmentID?: string;
  /** Split test ID when resolving assignment by subject. */
  SplitTestID?: string;
  /** Split test slug when resolving assignment by subject. */
  Slug?: string;
  /** Subject exposed to the variant. */
  Subject?: SplitTestSubjectRef;
  /** When true, skips incrementing assignment exposure counts to prevent bot/scanner pollution. */
  IsMachineEvent?: boolean;
  /** Optional channel for the logged `'Split Test Expose'` engagement event. */
  Channel?: MJEngagementEventEntity['Channel'];
  /** When true (default), writes a `'Split Test Expose'` row to `MJ: Engagement Events`. */
  EmitEngagementEvent?: boolean;
  /** Optional extra metadata stored in `EngagementEvent.Properties`. */
  Properties?: SplitTestJsonObject;
}

/** Reason an exposure was not recorded by {@link SplitTestEngine.RecordExposure}. */
export type RecordExposureSkipReason = 'MachineEvent' | 'LifecycleNotRunning' | 'Holdout';

/** Result returned by {@link SplitTestEngine.RecordExposure}. */
export interface RecordExposureResult {
  /** True when a non-machine exposure was recorded on the assignment. */
  Recorded: boolean;
  /** True when skipped because `IsMachineEvent` was true on an active test. */
  SkippedAsMachineEvent: boolean;
  /** Explicit reason exposure recording was skipped, or `null` when recorded. */
  SkipReason: RecordExposureSkipReason | null;
  /** Lifecycle status of the owning split test at evaluation time. */
  SplitTestStatus: MJSplitTestEntity['Status'];
  /** Assignment ID. */
  AssignmentID: string;
  /** Split test ID. */
  SplitTestID: string;
  /** Assigned variant ID. */
  SplitTestVariantID: string;
  /** Updated non-machine exposure count. */
  ExposureCount: number;
  /** First confirmed exposure timestamp, or null if unexposed. */
  FirstExposedAt: Date | null;
  /** Most recent confirmed exposure timestamp, or null if unexposed. */
  LastExposedAt: Date | null;
}

/** Input contract for {@link SplitTestEngine.PromoteVisitorAssignments}. */
export interface PromoteVisitorInput {
  /** Anonymous `MJ: Visitors` ID being promoted. */
  VisitorID: string;
  /** Resolved principal entity ID (optional when `TargetSubjectKind === 'User'`; resolved from `'MJ: Users'` metadata). */
  PrincipalEntityID?: string | null;
  /** Resolved principal record ID. */
  PrincipalRecordID: string;
  /** Optional `SubjectKind` override (`'Principal'` or `'User'`, defaults to `'Principal'`). */
  TargetSubjectKind?: Exclude<MJSplitTestAssignmentEntity['SubjectKind'], 'Visitor'>;
  /** Optional split test ID to scope promotion; when omitted, promotes across all tests. */
  SplitTestID?: string;
}

/** Result returned by {@link SplitTestEngine.PromoteVisitorAssignments}. */
export interface PromoteVisitorResult {
  /** Number of anonymous assignments promoted in place. */
  PromotedCount: number;
  /** Number of visitor assignments merged or re-pointed against an existing principal assignment by this call (excluding idempotent no-op alias or already-merged outcomes). */
  MergedCount: number;
  /** Assignment IDs mutated by promotion or merge in this call. */
  AssignmentIDs: string[];
}

/** Input contract for {@link SplitTestEngine.ComputeSnapshots}. */
export interface ComputeSnapshotsInput {
  /** Split test ID (provide either `SplitTestID` or `Slug`). */
  SplitTestID?: string;
  /** Split test slug (provide either `SplitTestID` or `Slug`). */
  Slug?: string;
  /** Optional pre-supplied manual goal counts keyed by `${VariantID}:${GoalID}` for `'Manual'` goals. */
  ManualGoalMetrics?: Record<string, { ConversionsCount: number; ValueSum?: number }>;
}

/** Computed snapshot record DTO for a single `(Variant, Goal)` pair. */
export interface VariantGoalSnapshotDTO {
  /** Created `MJ: Split Test Snapshots` ID. */
  SnapshotID: string;
  /** Split test ID. */
  SplitTestID: string;
  /** Variant ID. */
  SplitTestVariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Goal ID. */
  SplitTestGoalID: string;
  /** Goal name. */
  GoalName: string;
  /** Goal role (`Primary`, `Guardrail`, `Secondary`). */
  GoalRole: MJSplitTestGoalEntity['GoalRole'];
  /** Total assigned subjects. */
  AssignedCount: number;
  /** Total non-machine exposed subjects. */
  ExposedCount: number;
  /** Optional evaluated denominator persisted for sampled AI canary snapshots. */
  EvaluatedDenominator?: number | null;
  /** Total non-machine attributed converting subjects. */
  ConversionsCount: number;
  /** Sum of extracted numeric conversion values. */
  ValueSum: number;
  /** Conversion rate (`ConversionsCount / ExposedCount` for active arms, or `ConversionsCount / AssignedCount` for holdout arms). */
  ConversionRate: number;
  /** Bayesian posterior probability of beating all competing active arms. */
  BayesianProbBeatBest: number | null;
  /** Frequentist two-proportion z-test two-tailed p-value against control. */
  FrequentistPValue: number | null;
  /** Lower bound of the 95% Bayesian credible interval. */
  CredibleIntervalLow: number | null;
  /** Upper bound of the 95% Bayesian credible interval. */
  CredibleIntervalHigh: number | null;
  /** Bayesian expected loss of choosing this arm (null for holdout/eliminated arms; not persisted). */
  ExpectedLoss?: number | null;
  /** Snapshot timestamp. */
  SnapshotAt: Date;
}

/** Details of a breached guardrail goal that triggered or qualifies for a kill-switch. */
export interface GuardrailBreachInfo {
  /** Breached guardrail goal ID. */
  GoalID: string;
  /** Breached guardrail goal name. */
  GoalName: string;
  /** Variant ID that breached the threshold. */
  VariantID: string;
  /** Variant key that breached the threshold. */
  VariantKey: string;
  /** Optimization direction of the guardrail (`Minimize` or `Maximize`). */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Observed conversion rate on the variant. */
  ObservedRate: number;
  /** Configured `GuardrailKillThreshold`. */
  Threshold: number;
  /** Exposed sample size on the variant. */
  ExposedCount: number;
}

/** Weight update details produced by bandit allocation. */
export interface BanditWeightUpdateInfo {
  /** Variant ID. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Prior traffic weight before snapshot update. */
  PreviousWeight: number;
  /** Updated traffic weight persisted on the variant. */
  NewWeight: number;
}

/** Result returned by {@link SplitTestEngine.ComputeSnapshots}. */
export interface ComputeSnapshotsResult {
  /** Split test ID. */
  SplitTestID: string;
  /** Timestamp of this snapshot computation. */
  SnapshotAt: Date;
  /** Current lifecycle status of the split test after evaluation. */
  Status: MJSplitTestEntity['Status'];
  /** True when a guardrail breach killed the split test. */
  Killed: boolean;
  /** Kill reason persisted on `SplitTest.KillReason` when killed. */
  KillReason: string | null;
  /** All guardrail breaches detected in this snapshot pass. */
  BreachedGuardrails: GuardrailBreachInfo[];
  /** True when at least one active variant is still below `MinSampleSizePerVariant`. */
  InBurnIn: boolean;
  /** True when bandit traffic weights were updated on variants. */
  BanditWeightsUpdated: boolean;
  /** Per-variant weight changes when bandit weights shifted. */
  UpdatedWeights: BanditWeightUpdateInfo[];
  /** Winning variant ID if promoted or already set. */
  WinnerVariantID: string | null;
  /** Count of machine events excluded during computation. */
  ExcludedMachineEventCount: number;
  /** Persisted snapshots across all `(Variant, Goal)` pairs. */
  Snapshots: VariantGoalSnapshotDTO[];
  /** Variants auto-eliminated (`P(best) < AutoEliminateThreshold`) during this snapshot pass. */
  EliminatedVariants?: EliminatedVariantInfo[];
  /** Bayesian decision metrics (value remaining, ROPE) for the primary goal, when one exists. */
  PrimaryDecision?: GoalDecisionMetrics | null;
}

/** Input contract for {@link SplitTestEngine.GetResults}. */
export interface GetResultsInput {
  /** Split test ID (provide either `SplitTestID` or `Slug`). */
  SplitTestID?: string;
  /** Split test slug (provide either `SplitTestID` or `Slug`). */
  Slug?: string;
  /** When true, recomputes snapshots if none exist yet. */
  RecomputeIfMissing?: boolean;
  /** When true, forces a fresh `ComputeSnapshots` pass before returning results. */
  ForceRecompute?: boolean;
}

/** Per-variant metrics summary within a goal result. */
export interface VariantResultsSummary {
  /** Variant ID. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Variant display name. */
  Name: string;
  /** True when this variant is the baseline control arm. */
  IsControl: boolean;
  /** True when this variant is an unexposed holdout arm. */
  IsHoldout: boolean;
  /** Current traffic weight. */
  TrafficWeight: number;
  /** Materialized `MJ: Lists` ID, if partitioned. */
  TargetListID: string | null;
  /** Pre-traffic Predictive Studio score, if set. */
  PredictedScore: number | null;
  /** Total assigned subjects. */
  AssignedCount: number;
  /** Total non-machine exposed subjects. */
  ExposedCount: number;
  /** Total non-machine attributed conversions. */
  ConversionsCount: number;
  /** Sum of numeric conversion values. */
  ValueSum: number;
  /** Conversion rate. */
  ConversionRate: number;
  /** Bayesian probability to beat all competing active arms. */
  BayesianProbBeatBest: number | null;
  /** Frequentist two-proportion z-test p-value vs control. */
  FrequentistPValue: number | null;
  /** Lower bound of 95% Bayesian credible interval. */
  CredibleIntervalLow: number | null;
  /** Upper bound of 95% Bayesian credible interval. */
  CredibleIntervalHigh: number | null;
  /** Bayesian expected loss of choosing this arm, recomputed from the latest snapshot counts. */
  ExpectedLoss?: number | null;
  /** True when the arm was auto-eliminated or manually dropped. */
  Eliminated?: boolean;
  /** Why the arm was eliminated, when it was. */
  EliminationReason?: VariantEliminationReason | null;
  /** ISO-8601 elimination timestamp, when eliminated. */
  EliminatedAt?: string | null;
  /** `P(best)` recorded at elimination, when known. */
  EliminationProbBeatBest?: number | null;
}

/** Per-goal results rollup returned by {@link SplitTestEngine.GetResults}. */
export interface GoalResultsSummary {
  /** Goal ID. */
  GoalID: string;
  /** Goal name. */
  GoalName: string;
  /** Goal role. */
  GoalRole: MJSplitTestGoalEntity['GoalRole'];
  /** Goal kind. */
  GoalKind: MJSplitTestGoalEntity['GoalKind'];
  /** Goal direction. */
  Direction: MJSplitTestGoalEntity['Direction'];
  /** Optional guardrail kill threshold. */
  GuardrailKillThreshold: number | null;
  /** Most recent snapshot timestamp for this goal, if available. */
  LatestSnapshotAt: Date | null;
  /** Per-variant metrics for this goal. */
  Variants: VariantResultsSummary[];
  /** Bayesian decision metrics (value remaining, ROPE) recomputed from the latest snapshot counts. */
  Decision?: GoalDecisionMetrics | null;
}

/** Full statistical and operational results returned by {@link SplitTestEngine.GetResults}. */
export interface SplitTestResultsDTO {
  /** Split test ID. */
  SplitTestID: string;
  /** Split test display name. */
  Name: string;
  /** Split test slug. */
  Slug: string;
  /** Current lifecycle status (`Draft`, `Running`, `Killed`, `Promoted`, etc.). */
  Status: MJSplitTestEntity['Status'];
  /** Partition strategy (`Random`, `Stratified`, `Thompson Sampling`, `Upper Confidence Bound`). */
  PartitionStrategy: MJSplitTestEntity['PartitionStrategy'];
  /** Configured minimum exposed sample size per variant. */
  MinSampleSizePerVariant: number;
  /** Configured statistical confidence threshold. */
  ConfidenceThreshold: number;
  /** Materialized holdout `MJ: Lists` ID, if any. */
  HoldoutListID: string | null;
  /** Persisted winner variant ID, if declared. */
  WinnerVariantID: string | null;
  /** Persisted kill reason if `Status === 'Killed'`. */
  KillReason: string | null;
  /** True when all active (non-holdout) variants have met `MinSampleSizePerVariant`. */
  HasReachedMinSampleSize: boolean;
  /** Recommended winner variant ID based on primary goal exceeding `ConfidenceThreshold` post burn-in. */
  RecommendedWinnerVariantID: string | null;
  /** Per-goal statistical summaries. */
  Goals: GoalResultsSummary[];
}
