import {
  CompositeKey,
  EntityInfo,
  EntitySaveOptions,
  type EntityTransactionScope,
  IMetadataProvider,
  type IRunViewProvider,
  LogError,
  Metadata,
  type PostCommitTask,
  type PostCommitToken,
  ProviderType,
  RunInEntityTransaction,
  RunView,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import {
  MJCommunicationActivityEntity,
  MJEngagementEventEntity,
  MJJurisdictionEntity,
  MJSplitTestAssignmentEntity,
  MJSplitTestEntity,
  MJSplitTestEntity_ISplitTestAudienceSource,
  MJSplitTestEntity_ISplitTestConfiguration,
  MJSplitTestEntity_ISplitTestGoalConfiguration,
  MJSplitTestEntity_ISplitTestVariantConfiguration,
  MJSplitTestGoalEntity,
  MJSplitTestGroupEntity,
  MJSplitTestGroupEntity_ISplitTestGroupConfiguration,
  MJSplitTestSnapshotEntity,
  MJSplitTestVariantEntity,
  MJVisitorEntity,
  MJVisitorEntity_IVisitorConfiguration,
} from '@memberjunction/core-entities';
import {
  BaseSingleton,
  EscapeSQLString,
  GroupByUUID,
  IndexByUUID,
  UUIDMap,
  UUIDSet,
  UUIDsEqual,
} from '@memberjunction/global';
import { AudienceResolver, ListOperations } from '@memberjunction/lists';
import type { AudienceSource, ResolvedRecordSet } from '@memberjunction/lists-base';
import {
  FormatCanonicalSubjectKey,
  type ISplitTestSurfaceAdapter,
  type SplitTestAssignmentSummary,
  type SplitTestJsonObject,
  type SplitTestJsonValue,
  type SplitTestVariantConfigPayload,
} from '@memberjunction/split-tests-client';

import {
  type BanditAllocationOptions,
  type BanditArmState,
  ComputeBanditWeights,
  EvaluateEliminationCandidates,
  ResolveBanditAlgorithm,
  SelectBanditArm,
} from './BanditAllocator';
import {
  BuildEliminatedVariantConfiguration,
  BuildRestoredVariantConfiguration,
  IsVariantEliminated,
  ParseSplitTestBanditConfig,
  ParseVariantEliminationInfo,
} from './BanditConfig';
import {
  GenerateCarryoverToken,
  ResolveCarryoverTokenSecret,
  VerifyCarryoverToken,
} from './CarryoverToken';
import { ApplyPredictiveScoreToVariant } from './PredictiveStudioHook';
import { PlanDropWeights, PlanRestoreWeights } from './WeightAllocation';
import {
  AssertCanComputeSplitTestSnapshots,
  AssertCanCreateSplitTestConfiguration,
} from './aiCanaryGuards';
import {
  ComputeGoalStatistics,
  ComputeGoalStatisticsDetailed,
  type ComputeGoalStatisticsOptions,
  EvaluateGuardrailBreaches,
  type GoalDecisionMetrics,
  type GoalStatisticsDetailedOutput,
  FormatGuardrailKillReason,
  type GuardrailEvaluationInput,
  HashStringToSeed,
  type VariantGoalMetricInput,
} from './StatisticsEngine';
import {
  HashSubjectToUnitInterval,
  PartitionAudienceRecords,
  PickVariantByHash,
  type StratifiableAudienceRecord,
  type StratumFieldValue,
} from './StratifiedPartitioner';
import type {
  AssignSubjectInput,
  AssignSubjectResult,
  BanditWeightUpdateInfo,
  CarryoverTokenResolutionStatus,
  ComputeSnapshotsInput,
  ComputeSnapshotsResult,
  CreateAndPartitionInput,
  CreateAndPartitionResult,
  DropSplitTestVariantInput,
  EliminatedVariantInfo,
  GetResultsInput,
  GoalResultsSummary,
  GuardrailBreachInfo,
  IPredictiveStudioVariantScorer,
  PromoteVisitorInput,
  PromoteVisitorResult,
  RecordExposureInput,
  RecordExposureResult,
  RecordExposureSkipReason,
  RestoreSplitTestVariantInput,
  SplitTestBanditConfig,
  SplitTestExecutionOptions,
  SplitTestResultsDTO,
  VariantGoalSnapshotDTO,
  VariantLifecycleResult,
  VariantResultsSummary,
} from './types';

const DEFAULT_ATTRIBUTION_WINDOW_HOURS = 168; // 7-day default conversion attribution window matching SQL DEFAULT (168)
const DEFAULT_MIN_SAMPLE_SIZE = 100; // Default minimum exposed sample size per variant matching SQL DEFAULT (100)
const DEFAULT_CONFIDENCE_THRESHOLD = 0.95; // Default 95% confidence threshold matching SQL DEFAULT (0.9500)
const DEFAULT_HOLDOUT_VARIANT_KEY = 'holdout';
const DEFAULT_HOLDOUT_VARIANT_NAME = 'Holdout';
const LIST_NAME_MAX_LENGTH = 100; // SQL nvarchar(100) column width on MJ: Lists.Name
const STRATA_BATCH_SIZE = 200; // Batch size for IN(...) predicates when loading stratification fields
const ASSIGNMENT_WRITE_CHUNK_SIZE = 100; // Tuning: bounded per-transaction chunk size for pre-partitioned assignment writes so large audiences do not hold one long-lived transaction
const UUID_SEGMENT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SplitTestCustomBag = NonNullable<MJSplitTestEntity_ISplitTestConfiguration['Custom']>;
type SplitTestCustomBagValue = SplitTestCustomBag[string];

interface CommsActivityProjection {
  ID: string;
  CommunicationLogID: string | null;
  EventType: MJCommunicationActivityEntity['EventType'];
  IsMachineEvent: boolean;
  OccurredAt: Date | string;
}

interface CommsLogProjection {
  ID: string;
  CommunicationRunID: string | null;
  CommunicationSenderID: string | null;
  CommunicationProviderID: string | null;
  EntityID: string | null;
  RecordID: string | null;
  CorrelationData: string | null;
}

interface EngagementEventProjection {
  ID: string;
  SplitTestID: string | null;
  SplitTestVariantID: string | null;
  VisitorID: string | null;
  PrincipalEntityID: string | null;
  PrincipalRecordID: string | null;
  EventType: MJEngagementEventEntity['EventType'];
  Channel: MJEngagementEventEntity['Channel'];
  SourceEntityID: string | null;
  SourceRecordID: string | null;
  IsMachineEvent: boolean;
  OccurredAt: Date | string;
  Properties: string | null;
}

interface AssignmentProjection {
  ID: string;
  SplitTestID: string;
  SplitTestVariantID: string;
  SubjectKind: MJSplitTestAssignmentEntity['SubjectKind'];
  EntityID: string | null;
  RecordID: string | null;
  VisitorID: string | null;
  SubjectKey: string;
  PromotedFromVisitorID: string | null;
  AssignedAt: Date | string | null;
  FirstExposedAt: Date | string | null;
  ExposureCount: number | null;
}

interface GoalProjection {
  ID: string;
  Name: string;
  GoalRole: MJSplitTestGoalEntity['GoalRole'];
  GoalKind: MJSplitTestGoalEntity['GoalKind'];
  Configuration: string | null;
  Direction: MJSplitTestGoalEntity['Direction'];
  GuardrailKillThreshold: number | null;
}

interface SnapshotProjection {
  ID: string;
  SplitTestVariantID: string;
  SplitTestGoalID: string;
  AssignedCount: number;
  ExposedCount: number;
  ConversionsCount: number;
  ValueSum: number;
  ConversionRate: number;
  BayesianProbBeatBest: number | null;
  FrequentistPValue: number | null;
  CredibleIntervalLow: number | null;
  CredibleIntervalHigh: number | null;
  SnapshotAt: Date | string;
}

interface BanditSnapshotProjection {
  SplitTestVariantID: string;
  SplitTestGoalID: string;
  ExposedCount: number;
  ConversionsCount: number;
  BayesianProbBeatBest: number | null;
  SnapshotAt: Date | string;
}

interface CommsSendLinkageScope {
  RunIds: string[];
  SenderIds: string[];
  ProviderIds: string[];
  LogIds: string[];
  EventTypes: string[];
  AllGoalsSpecifyRunScope: boolean;
  AllGoalsSpecifySenderScope: boolean;
  AllGoalsSpecifyLogScope: boolean;
  HasAnyExplicitLinkage: boolean;
}

interface ParsedCustomCommsLinkage {
  RunIds: UUIDSet;
  VariantRunIds: Map<string, string>;
  SenderId: string | null;
  ProviderId: string | null;
  LogIds: UUIDSet;
  TemplateId: string | null;
}

interface LifecycleServingPolicy {
  IsActive: boolean;
  EffectiveVariant: MJSplitTestVariantEntity | null;
  AllowCarryoverToken: boolean;
  ReleaseHoldoutToEffectiveVariant: boolean;
}

type AssignBatchRow = MJSplitTestVariantEntity | MJSplitTestAssignmentEntity | MJSplitTestGroupEntity;
type MergeVisitorOutcome = 'Merged' | 'AlreadyMerged' | 'KeptAlias' | 'AlreadyAligned' | 'SkippedOnFailure';
type SnapshotBatchRow =
  | MJSplitTestVariantEntity
  | GoalProjection
  | AssignmentProjection
  | EngagementEventProjection;
type ResultsBatchRow = MJSplitTestVariantEntity | GoalProjection | SnapshotProjection;

interface VisitorExposureMetrics {
  SplitTestVariantID: string;
  ExposureCount: number;
  FirstExposedAt: Date | null | undefined;
  LastExposedAt: Date | null | undefined;
}

interface AssignContext {
  Variants: MJSplitTestVariantEntity[];
  VariantsById: UUIDMap<MJSplitTestVariantEntity>;
  ExistingAssignment: MJSplitTestAssignmentEntity | null;
  Group: MJSplitTestGroupEntity | null;
  LifecyclePolicy: LifecycleServingPolicy;
}

interface SnapshotBatchInputs {
  Variants: MJSplitTestVariantEntity[];
  Goals: GoalProjection[];
  Assignments: AssignmentProjection[];
  HumanEvents: EngagementEventProjection[];
  ExcludedEngagementMachineCount: number;
}

interface MetadataPersistOutcome {
  VariantIDsByKey: Record<string, string>;
  GoalIDsByName: Record<string, string>;
  VariantListIDs: Record<string, string>;
  HoldoutListID: string | null;
  PartitionCounts: Record<string, number>;
  PendingAssignments: Array<{ Variant: MJSplitTestVariantEntity; RecordID: string }>;
}

const ASSIGNMENT_PROJECTION_FIELDS: string[] = [
  'ID',
  'SplitTestID',
  'SplitTestVariantID',
  'SubjectKind',
  'EntityID',
  'RecordID',
  'VisitorID',
  'SubjectKey',
  'PromotedFromVisitorID',
  'AssignedAt',
  'FirstExposedAt',
  'ExposureCount',
];

const GOAL_PROJECTION_FIELDS: string[] = [
  'ID',
  'Name',
  'GoalRole',
  'GoalKind',
  'Configuration',
  'Direction',
  'GuardrailKillThreshold',
];

const SNAPSHOT_PROJECTION_FIELDS: string[] = [
  'ID',
  'SplitTestVariantID',
  'SplitTestGoalID',
  'AssignedCount',
  'ExposedCount',
  'ConversionsCount',
  'ValueSum',
  'ConversionRate',
  'BayesianProbBeatBest',
  'FrequentistPValue',
  'CredibleIntervalLow',
  'CredibleIntervalHigh',
  'SnapshotAt',
];

const ENGAGEMENT_EVENT_PROJECTION_FIELDS: string[] = [
  'ID',
  'SplitTestID',
  'SplitTestVariantID',
  'VisitorID',
  'PrincipalEntityID',
  'PrincipalRecordID',
  'EventType',
  'Channel',
  'SourceEntityID',
  'SourceRecordID',
  'IsMachineEvent',
  'OccurredAt',
  'Properties',
];
const MS_PER_HOUR = 60 * 60 * 1000; // Milliseconds per hour for attribution window comparisons
const ALLOWED_GOAL_KINDS: readonly MJSplitTestGoalEntity['GoalKind'][] = [
  'Comms Activity',
  'Engagement Event',
  'Entity Condition',
  'Manual',
];
const ALLOWED_GOAL_ROLES: readonly MJSplitTestGoalEntity['GoalRole'][] = ['Guardrail', 'Primary', 'Secondary'];
const ALLOWED_GOAL_DIRECTIONS: readonly MJSplitTestGoalEntity['Direction'][] = ['Maximize', 'Minimize'];
const ALLOWED_AUDIENCE_KINDS: readonly MJSplitTestEntity_ISplitTestAudienceSource['Kind'][] = ['adhoc', 'list', 'view'];

/** Primary-goal statistics for one arm, as consumed by elimination, bandit weighting, and promotion. */
interface PrimaryArmStat {
  ExposedCount: number;
  ConversionsCount: number;
  BayesianProbBeatBest: number | null;
  /** Full-precision expected loss (null for holdout/eliminated arms); compared against `ExpectedLossThreshold`. */
  RawExpectedLoss: number | null;
}

/** Mutually consistent primary-goal statistics computed over one arm membership. */
interface PrimaryGoalState {
  Stats: UUIDMap<PrimaryArmStat>;
  Decision: GoalDecisionMetrics;
}

/** Everything needed to (re)compute primary-goal statistics when arm membership changes mid-pass. */
interface PrimaryGoalContext {
  State: PrimaryGoalState;
  Direction: MJSplitTestGoalEntity['Direction'];
  MetricInputs: VariantGoalMetricInput[];
  StatsOptions: ComputeGoalStatisticsOptions;
}

interface BanditPassInputs {
  Primary: PrimaryGoalContext | null;
  ExposedByVariant: UUIDMap<number>;
  Config: MJSplitTestEntity_ISplitTestConfiguration | null;
  BanditConfig: SplitTestBanditConfig;
  CanMutateRunningTest: boolean;
  MinSample: number;
}

interface BanditPassOutcome {
  SplitTest: MJSplitTestEntity;
  BanditWeightsUpdated: boolean;
  UpdatedWeights: BanditWeightUpdateInfo[];
  EliminatedVariants: EliminatedVariantInfo[];
  InBurnIn: boolean;
  PrimaryDecision: GoalDecisionMetrics | null;
}

/** In-memory variant mutations produced by one elimination or bandit-weight step (saved later, atomically). */
interface VariantMutationOutcome {
  Changed: MJSplitTestVariantEntity[];
  UpdatedWeights: BanditWeightUpdateInfo[];
  Eliminated: EliminatedVariantInfo[];
}

const NO_VARIANT_MUTATIONS: VariantMutationOutcome = { Changed: [], UpdatedWeights: [], Eliminated: [] };

/** Converts detailed goal statistics into the primary-goal state keyed by VariantID. */
function toPrimaryGoalState(detailed: GoalStatisticsDetailedOutput): PrimaryGoalState {
  const stats = new UUIDMap<PrimaryArmStat>();
  for (const v of detailed.Variants) {
    stats.Set(v.VariantID, {
      ExposedCount: v.ExposedCount,
      ConversionsCount: v.ConversionsCount,
      BayesianProbBeatBest: v.BayesianProbBeatBest,
      RawExpectedLoss: detailed.RawExpectedLossByVariant.Get(v.VariantID) ?? null,
    });
  }
  return { Stats: stats, Decision: detailed.Decision };
}

/**
 * Core server-side engine for MemberJunction Split Tests.
 *
 * Manages:
 * - Deterministic stratified audience partitioning with `MJ: Lists` write-back
 * - Sticky `(SplitTestID, SubjectKey)` assignment & confirmed exposure tracking
 * - Anonymous visitor-to-principal promotion (`PromotedFromVisitorID`)
 * - Cross-channel carryover via HMAC-signed `?mj_stg=<groupId>:<variantKey>:<sig>` tokens
 * - Deterministic Bayesian & frequentist statistical snapshots with strict `IsMachineEvent = 1` exclusion
 * - Multi-armed bandit weight allocation (Thompson Sampling / UCB) respecting `MinSampleSizePerVariant` burn-in floors
 * - Automated guardrail kill-switches (`Status = 'Killed'`, `KillReason`)
 * - Predictive Studio `PredictedScore` and client surface adapter hooks (including Guided Tours)
 */
type AdvisoryLockSqlParam = string | number | boolean | Date | null;
type AdvisoryLockSqlRow = Record<string, AdvisoryLockSqlParam | undefined>;

/** Upper hop bound when following `MJ: Visitors.MergedIntoVisitorID` chains (mirrors CoreVisitorService). */
const MAX_VISITOR_MERGE_CHAIN_HOPS = 16;

/** Bounded lock acquisition timeout (ms) for transaction-scoped advisory/app locks on both PostgreSQL (`SET LOCAL lock_timeout`) and SQL Server (`sp_getapplock @LockTimeout`). */
const ASSIGNMENT_LOCK_TIMEOUT_MS = 30_000;

/** Canonical visitor privacy lock prefix shared with `CoreVisitorService.eraseVisitorCluster` to serialize erasure and exposure transactions. */
const VISITOR_PRIVACY_LOCK_PREFIX = 'mj:visitor-privacy:';

/** `sp_getapplock` return codes indicating the lock was granted (0 = immediate, 1 = after waiting). */
const APP_LOCK_GRANTED_CODES: ReadonlyArray<number> = [0, 1];

function parseAppLockResult(raw: AdvisoryLockSqlParam | undefined): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean' || raw instanceof Date) {
    return null;
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return null;
  }
  const code = Number(raw);
  if (!Number.isInteger(code)) {
    return null;
  }
  return APP_LOCK_GRANTED_CODES.includes(code) ? code : code < 0 ? code : -code;
}

/**
 * ISO 3166-1 / group jurisdiction codes requiring explicit opt-in tracking consent
 * (`TrackingConsentState === 'Granted'`), matching `CoreVisitorService.OPT_IN_TRACKING_JURISDICTION_CODES`.
 */
const OPT_IN_TRACKING_JURISDICTION_CODES: ReadonlySet<string> = new Set([
  'EU', 'EEA', 'GB', 'UK', 'CH', 'BR',
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IS', 'IE', 'IT', 'LV', 'LI', 'LT', 'LU',
  'MT', 'NL', 'NO', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

interface VisitorEligibilityProjection {
  ID: string;
  IsErased: boolean;
  TrackingConsentState: MJVisitorEntity['TrackingConsentState'];
  MergedIntoVisitorID: string | null;
  JurisdictionID: string | null;
  Configuration: string | null;
}

interface JurisdictionCodeProjection {
  ID: string;
  Code: MJJurisdictionEntity['Code'];
}

interface AdvisoryLockSqlProvider {
  PlatformKey?: string;
  ProviderType?: ProviderType;
  BuildParameterPlaceholder(index: number): string;
  ExecuteSQL<T = AdvisoryLockSqlRow>(
    query: string,
    parameters?: AdvisoryLockSqlParam[],
    options?: { isMutation?: boolean },
    contextUser?: UserInfo,
  ): Promise<T[]>;
  CapturePostCommitToken?(): PostCommitToken | undefined;
  RunAfterCommit?(task: PostCommitTask, description?: string, token?: PostCommitToken): void;
}

interface ReleasableIndependentProvider extends IMetadataProvider {
  ReleaseIndependentInstance?(): Promise<void>;
  DetachInvalidationListeners?(): void;
}

interface IndependentProviderCapable {
  IsCallerInTransaction?: boolean;
  TransactionDepth?: number;
  CreateIndependentInstance(): Promise<ReleasableIndependentProvider>;
}

interface PersistedExposureEventSnapshot {
  ID: string;
  VisitorID: string | null;
  PrincipalEntityID: string | null;
  PrincipalRecordID: string | null;
  EventType: MJEngagementEventEntity['EventType'];
  Channel: MJEngagementEventEntity['Channel'];
  SplitTestID: string | null;
  SplitTestVariantID: string | null;
  IsMachineEvent: boolean;
  OccurredAt: Date;
  Properties: string | null;
  PageURL: string | null;
  ReferrerHost: string | null;
  SessionID: string | null;
  ClickID: string | null;
}

const VALID_TRACKING_CONSENT_STATES: ReadonlySet<string> = new Set<MJVisitorEntity['TrackingConsentState']>([
  'Unknown',
  'Granted',
  'Denied',
]);

/**
 * Verifies that all six requested visitor eligibility columns are explicitly present as own
 * properties on the projection row (distinguishing explicit DB `null` from FLS-omitted `undefined`)
 * and that any non-empty `Configuration` string parses as a valid JSON object (H5).
 */
function isCompleteVisitorEligibilityProjection(
  row: VisitorEligibilityProjection | undefined,
): row is VisitorEligibilityProjection {
  if (!row || typeof row !== 'object') {
    return false;
  }
  const requiredProps: ReadonlyArray<keyof VisitorEligibilityProjection> = [
    'ID',
    'IsErased',
    'TrackingConsentState',
    'MergedIntoVisitorID',
    'JurisdictionID',
    'Configuration',
  ];
  for (const prop of requiredProps) {
    if (!Object.prototype.hasOwnProperty.call(row, prop)) {
      return false;
    }
  }
  if (typeof row.ID !== 'string' || row.ID.trim().length === 0) {
    return false;
  }
  if (typeof row.IsErased !== 'boolean') {
    return false;
  }
  if (typeof row.TrackingConsentState !== 'string' || !VALID_TRACKING_CONSENT_STATES.has(row.TrackingConsentState)) {
    return false;
  }
  if (row.MergedIntoVisitorID !== null && typeof row.MergedIntoVisitorID !== 'string') {
    return false;
  }
  if (row.JurisdictionID !== null && typeof row.JurisdictionID !== 'string') {
    return false;
  }
  if (row.Configuration !== null && typeof row.Configuration !== 'string') {
    return false;
  }
  if (typeof row.Configuration === 'string' && row.Configuration.trim().length > 0) {
    try {
      const parsed: SplitTestJsonValue = JSON.parse(row.Configuration) as SplitTestJsonValue;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function isVisitorAnalyticsCategoryDenied(
  categories: MJVisitorEntity_IVisitorConfiguration['ConsentCategories'] | null | undefined,
): boolean {
  if (categories === null || categories === undefined) {
    return false;
  }
  if (typeof categories !== 'object' || Array.isArray(categories)) {
    return true;
  }
  if (!Object.prototype.hasOwnProperty.call(categories, 'analytics')) {
    return false;
  }
  const value = (categories as Record<string, boolean | string | number | object | null | undefined>)['analytics'];
  return value !== undefined && value !== true;
}

function isVisitorEligibleForExposureEvent(
  visitor: VisitorEligibilityProjection,
  anyErasedInChain: boolean,
  jurisdictionCode: string | null,
  config: MJVisitorEntity_IVisitorConfiguration | null,
): boolean {
  if (anyErasedInChain || visitor.IsErased) {
    return false;
  }
  if (visitor.TrackingConsentState === 'Denied') {
    return false;
  }
  if (config?.GlobalPrivacyControl === true) {
    return false;
  }
  const normalizedCode = jurisdictionCode?.trim().toUpperCase() ?? '';
  if (
    normalizedCode.length > 0 &&
    OPT_IN_TRACKING_JURISDICTION_CODES.has(normalizedCode) &&
    visitor.TrackingConsentState !== 'Granted'
  ) {
    return false;
  }
  if (isVisitorAnalyticsCategoryDenied(config?.ConsentCategories)) {
    return false;
  }
  return true;
}

function hasAdvisoryLockSqlProvider(provider: IMetadataProvider): provider is IMetadataProvider & AdvisoryLockSqlProvider {
  if (typeof provider !== 'object' || provider === null) {
    return false;
  }
  const candidate = provider as Partial<AdvisoryLockSqlProvider>;
  return (
    typeof candidate.ExecuteSQL === 'function' &&
    typeof candidate.BuildParameterPlaceholder === 'function'
  );
}

function isDatabaseMetadataProvider(provider: IMetadataProvider): boolean {
  const candidate = provider as { ProviderType?: ProviderType };
  return candidate.ProviderType === ProviderType.Database;
}

function hasIndependentProviderFactory(
  provider: IMetadataProvider,
): provider is IMetadataProvider & IndependentProviderCapable {
  const candidate = provider as Partial<IndependentProviderCapable>;
  return typeof candidate.CreateIndependentInstance === 'function';
}

export class SplitTestEngine extends BaseSingleton<SplitTestEngine> {
  private predictiveScorer: IPredictiveStudioVariantScorer | null = null;

  protected constructor() {
    super();
  }

  /** Process-wide singleton instance backed by MJ's global object store. */
  public static get Instance(): SplitTestEngine {
    return super.getInstance<SplitTestEngine>();
  }

  /**
   * Registers or clears a default Predictive Studio variant scorer invoked during
   * `CreateAndPartition` when `SplitTest.Configuration.PredictiveModelID` is set.
   */
  public RegisterPredictiveScorer(scorer: IPredictiveStudioVariantScorer | null): void {
    this.predictiveScorer = scorer;
  }

  /**
   * Creates a Split Test, its Variants and Goals, optionally resolves and deterministically
   * stratifies an `AudienceSource`, and writes back materialized variant and holdout `MJ: Lists`.
   */
  public async CreateAndPartition(
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<CreateAndPartitionResult> {
    this.validateCreateInput(input);
    AssertCanCreateSplitTestConfiguration(input, options.ContextUser);
    const md = this.resolveProvider(options);
    const now = options.Now ?? new Date();
    const requestedStatus: MJSplitTestEntity['Status'] = input.Status ?? 'Running';

    // 1. Pre-allocate unsaved entities, invoke external Predictive Studio scorer, and resolve/stratify
    // read-only audience data BEFORE opening any database transaction so locks are never held across external I/O.
    const splitTest = await this.prepareSplitTestEntity(md, input, options, now, requestedStatus);
    const preparedVariants = await this.prepareVariantEntitiesAndScores(md, splitTest, input, options);
    const preparedPartition = input.AudienceSource
      ? await this.prepareAudiencePartition(md, splitTest, preparedVariants, input, options)
      : null;

    const stageInDraftDuringChunks =
      this.countPendingPartitionRecords(preparedPartition) > 0 && requestedStatus !== 'Draft';
    if (stageInDraftDuringChunks) {
      splitTest.Status = 'Draft';
      splitTest.StartedAt = null;
    }

    // 2. Persist core test metadata and materialized MJ: Lists inside one entity transaction.
    const metadataOutcome = await this.persistMetadataAndListsTransaction(
      md,
      splitTest,
      preparedVariants,
      preparedPartition,
      input,
      options,
    );

    // 3. Persist pre-partitioned sticky assignments in bounded per-chunk transactions,
    // flipping the test from 'Draft' to requestedStatus atomically inside the final chunk.
    await this.finalizePartitionAssignmentsAndStatus(
      md,
      splitTest,
      preparedPartition,
      metadataOutcome.PendingAssignments,
      stageInDraftDuringChunks ? requestedStatus : null,
      now,
      options,
    );

    return this.buildCreateAndPartitionResult(splitTest, preparedPartition, metadataOutcome);
  }

  /**
   * Assigns a subject to a split test variant with sticky `(SplitTestID, SubjectKey)` persistence,
   * anonymous-to-principal promotion (`PromotedFromVisitorID`), and HMAC-verified cross-channel
   * carryover (`?mj_stg=<groupId>:<variantKey>:<sig>`).
   *
   * When an existing principal supplies an orphaned `AnonymousVisitorID` (or `Subject.VisitorID`)
   * on a `Running` test, the visitor row is merged atomically inside `RunInEntityTransaction`
   * (failing open on the serving path if the merge cannot complete so sticky serving never throws
   * or inflates `ExposureCount`). Secondary visitors merged into a principal that already carries a
   * different `PromotedFromVisitorID` are retained as variant-aligned visitor rows so anonymous
   * lookups stay sticky.
   */
  public async Assign(
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<AssignSubjectResult> {
    const md = this.resolveProvider(options);
    const rv = this.createRunView(options);
    const now = options.Now ?? new Date();
    const normalizedSubject = this.normalizeSubjectRef(md, input.Subject);
    const normalizedInput: AssignSubjectInput = { ...input, Subject: normalizedSubject };
    const subjectKey = FormatCanonicalSubjectKey(normalizedSubject);

    const splitTest = await this.loadSplitTest(rv, normalizedInput.SplitTestID, normalizedInput.Slug, options);
    const ctx = await this.loadAssignContext(rv, splitTest, normalizedSubject, subjectKey, options);

    if (ctx.ExistingAssignment) {
      return this.handleExistingAssignment(
        md,
        rv,
        splitTest,
        ctx.ExistingAssignment,
        ctx,
        normalizedInput,
        subjectKey,
        options,
      );
    }
    if (!ctx.LifecyclePolicy.IsActive && ctx.LifecyclePolicy.EffectiveVariant) {
      return this.handleNonRunningNewSubject(
        rv,
        splitTest,
        ctx,
        subjectKey,
        ctx.LifecyclePolicy.EffectiveVariant,
        normalizedInput,
        options,
      );
    }

    const promotedResult = await this.tryHandleVisitorPromotion(
      md,
      rv,
      splitTest,
      subjectKey,
      ctx,
      normalizedInput,
      options,
    );
    if (promotedResult) {
      return promotedResult;
    }

    return this.createAndPersistFreshAssignment(md, rv, splitTest, subjectKey, ctx, normalizedInput, now, options);
  }

  /**
   * Records a confirmed exposure on an existing sticky assignment when its owning
   * split test is in `'Running'` status and the assigned variant is not a holdout arm.
   * Non-`Running` tests return `Recorded: false` with `SkipReason: 'LifecycleNotRunning'`,
   * holdout assignments return `Recorded: false` with `SkipReason: 'Holdout'` (never mutating
   * the assignment or emitting `'Split Test Expose'`), and machine/bot hits (`IsMachineEvent === true`)
   * on active non-holdout arms never increment exposure counts (`SkipReason: 'MachineEvent'`).
   *
   * Reloads the assignment immediately before incrementing `ExposureCount` to minimize
   * stale read-modify-write overwrites under concurrent requests. Snapshot denominators
   * count distinct exposed assignments (`ExposureCount > 0`), which is monotonic once
   * exposed; callers needing exact atomic hit totals under high-concurrency bursts can
   * aggregate `'Split Test Expose'` rows in `MJ: Engagement Events`.
   */
  public async RecordExposure(
    input: RecordExposureInput,
    options: SplitTestExecutionOptions,
  ): Promise<RecordExposureResult> {
    const md = this.resolveProvider(options);
    const rv = this.createRunView(options);
    const now = options.Now ?? new Date();
    const { Assignment: assignment, SplitTestStatus: splitTestStatus, IsHoldout: isHoldout } =
      await this.resolveAssignmentAndStatusForExposure(md, rv, input, options);

    if (splitTestStatus !== 'Running') {
      return this.buildSkippedExposureResult(assignment, splitTestStatus, 'LifecycleNotRunning');
    }
    if (isHoldout) {
      return this.buildSkippedExposureResult(assignment, splitTestStatus, 'Holdout');
    }
    if (input.IsMachineEvent === true) {
      return this.recordSkippedMachineExposure(md, assignment, splitTestStatus, input, now, options);
    }

    // Persist assignment exposure increment and its matching `'Split Test Expose'` engagement event
    // inside an isolated transaction (or the caller's own ambient transaction when the caller owns
    // it) so unrelated concurrent requests on a shared provider never join each other's transactions
    // (H7) and any validation, permission, FLS, RLS, or DB failure rolls back cleanly.
    const willEmitEvent = input.EmitEngagementEvent !== false;
    return this.withOwnedTransactionProvider(md, async (txMd, txRv) => {
      const txOptions: SplitTestExecutionOptions = { ...options, Provider: txMd };
      if (willEmitEvent) {
        const txProvider = this.requireAtomicExposureTransactionProvider(txMd, txOptions);
        const scope = await txProvider.BeginEntityTransaction();
        let freshAssignment: MJSplitTestAssignmentEntity;
        let postCommitPrivacyCheck: (() => Promise<void>) | null = null;
        try {
          freshAssignment = await this.incrementAssignmentExposureForRecord(txMd, assignment, now, txOptions);
          postCommitPrivacyCheck = await this.emitExposureEngagementEvent(
            txMd,
            txRv,
            freshAssignment,
            input.Channel ?? 'Web',
            now,
            input.Properties,
            txOptions,
            false,
            scope.IsNested,
            true,
          );
          await scope.Commit();
        } catch (err) {
          try {
            await scope.Rollback();
          } catch (rollbackErr) {
            LogError(
              `SplitTestEngine.RecordExposure rollback failed: ${
                rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
              }`,
            );
          }
          throw err;
        }

        if (postCommitPrivacyCheck && !scope.IsNested) {
          await postCommitPrivacyCheck();
        }

        return {
          Recorded: true,
          SkippedAsMachineEvent: false,
          SkipReason: null,
          SplitTestStatus: splitTestStatus,
          AssignmentID: freshAssignment.ID,
          SplitTestID: freshAssignment.SplitTestID,
          SplitTestVariantID: freshAssignment.SplitTestVariantID,
          ExposureCount: freshAssignment.ExposureCount,
          FirstExposedAt: freshAssignment.FirstExposedAt,
          LastExposedAt: freshAssignment.LastExposedAt,
        };
      }

      // Assignment-only increment (EmitEngagementEvent === false): serialized by a transaction-scoped
      // advisory lock and saved through BaseEntity.Save() so Update RLS, FLS, RecordChanges, and
      // least-privilege spUpdateSplitTestAssignment all apply uniformly on PG and SQL Server.
      const freshAssignment = await RunInEntityTransaction(this.asTransactionalProvider(txMd), () =>
        this.incrementAssignmentExposureForRecord(txMd, assignment, now, txOptions),
      );

      return {
        Recorded: true,
        SkippedAsMachineEvent: false,
        SkipReason: null,
        SplitTestStatus: splitTestStatus,
        AssignmentID: freshAssignment.ID,
        SplitTestID: freshAssignment.SplitTestID,
        SplitTestVariantID: freshAssignment.SplitTestVariantID,
        ExposureCount: freshAssignment.ExposureCount,
        FirstExposedAt: freshAssignment.FirstExposedAt,
        LastExposedAt: freshAssignment.LastExposedAt,
      };
    });
  }

  /**
   * Bulk-promotes all anonymous visitor assignments to a resolved principal while
   * preserving `PromotedFromVisitorID` and deduplicating against any pre-existing
   * principal assignment on the same split test.
   *
   * Merges execute atomically inside `RunInEntityTransaction` with concurrent-delete
   * recovery. When merging across different variants, the principal's pre-existing
   * variant wins and exposures from the visitor's prior variant are intentionally not
   * transferred (historical `'Split Test Expose'` rows in `MJ: Engagement Events`
   * remain intact for contamination auditing). When the principal already records a
   * different `PromotedFromVisitorID`, the secondary visitor row is retained and
   * aligned to the principal's variant so future anonymous lookups stay sticky.
   */
  public async PromoteVisitorAssignments(
    input: PromoteVisitorInput,
    options: SplitTestExecutionOptions,
  ): Promise<PromoteVisitorResult> {
    const md = this.resolveProvider(options);
    const rv = this.createRunView(options);
    const targetSubjectKind = input.TargetSubjectKind ?? 'Principal';
    const normalizedTarget = this.normalizeSubjectRef(md, {
      SubjectKind: targetSubjectKind,
      EntityID: input.PrincipalEntityID,
      RecordID: input.PrincipalRecordID,
      VisitorID: input.VisitorID,
    });
    const visitorSubjectKey = FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: input.VisitorID });
    const principalSubjectKey = FormatCanonicalSubjectKey(normalizedTarget);

    const visitorAssignments = await this.loadVisitorAssignmentsForPromotion(rv, visitorSubjectKey, input.SplitTestID, options);
    let promotedCount = 0;
    let mergedCount = 0;
    const affectedIds: string[] = [];

    for (const visitorAssignment of visitorAssignments) {
      const existingPrincipal = await this.findAssignmentBySubjectKey(
        rv,
        visitorAssignment.SplitTestID,
        principalSubjectKey,
        options,
      );
      if (existingPrincipal) {
        const mergeRes = await this.mergeVisitorIntoPrincipalAssignment(
          md,
          rv,
          existingPrincipal,
          visitorAssignment,
          input.VisitorID,
          options,
          false,
        );
        if (this.isMutatingMergeOutcome(mergeRes.Outcome)) {
          mergedCount += 1;
          affectedIds.push(mergeRes.AssignmentID);
        }
      } else {
        const outcome = await this.promoteVisitorAssignmentInPlace(
          md,
          rv,
          visitorAssignment,
          targetSubjectKind,
          normalizedTarget,
          input.VisitorID,
          principalSubjectKey,
          options,
        );
        if (!outcome.MergeOutcome) {
          promotedCount += 1;
          affectedIds.push(outcome.Assignment.ID);
        } else if (this.isMutatingMergeOutcome(outcome.MergeOutcome)) {
          mergedCount += 1;
          affectedIds.push(outcome.Assignment.ID);
        }
      }
    }

    return { PromotedCount: promotedCount, MergedCount: mergedCount, AssignmentIDs: affectedIds };
  }

  /**
   * Computes statistical snapshots across all variants and goals, strictly excluding
   * `IsMachineEvent = 1` events, and evaluates guardrail breaches for reporting.
   *
   * Automated lifecycle mutations — guardrail auto-kill (`Status = 'Killed'`),
   * bandit traffic-weight updates (once every active arm clears `MinSampleSizePerVariant`),
   * and winner auto-promotion — execute strictly when `splitTest.Status === 'Running'`,
   * leaving `Paused`, `Draft`, `Scheduled`, and terminal tests unmodified while still
   * persisting fresh statistical snapshots.
   */
  public async ComputeSnapshots(
    input: ComputeSnapshotsInput,
    options: SplitTestExecutionOptions,
  ): Promise<ComputeSnapshotsResult> {
    this.validateManualGoalMetrics(input.ManualGoalMetrics);
    const md = this.resolveProvider(options);
    const rv = this.createRunView(options);
    const now = options.Now ?? new Date();

    const splitTest = await this.loadSplitTest(rv, input.SplitTestID, input.Slug, options);
    const config = this.parseSplitTestConfig(splitTest);
    const batch = await this.loadSnapshotBatchInputs(rv, splitTest.ID, options);
    AssertCanComputeSplitTestSnapshots(config, batch.Goals, input.ManualGoalMetrics, options.ContextUser, batch.Variants);
    const comms = batch.Goals.some((g) => g.GoalKind === 'Comms Activity')
      ? await this.loadHumanCommsActivities(md, rv, splitTest, batch.Variants, batch.Goals, batch.Assignments, now, options)
      : { activities: [], logsById: new UUIDMap<CommsLogProjection>(), excludedMachineCount: 0 };

    const assignmentsByVariant = GroupByUUID(batch.Assignments, (a) => a.SplitTestVariantID);
    const goalOutcome = await this.computeAndPersistAllGoalSnapshots(
      md,
      rv,
      splitTest,
      batch,
      assignmentsByVariant,
      comms.activities,
      comms.logsById,
      input.ManualGoalMetrics,
      now,
      options,
    );

    const isRunning = splitTest.Status === 'Running';
    const guardrailOutcome = await this.applyRunningGuardrailKillSwitch(
      rv,
      splitTest,
      goalOutcome.GuardrailInputs,
      config,
      isRunning,
      now,
      options,
    );

    const minSample = splitTest.MinSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE;
    const exposedByVariant = this.countExposedByVariant(assignmentsByVariant);

    const banditOutcome = await this.applyRunningBanditAndAutoPromote(
      rv,
      guardrailOutcome.SplitTest,
      batch.Variants,
      {
        Primary: goalOutcome.Primary,
        ExposedByVariant: exposedByVariant,
        Config: config,
        BanditConfig: ParseSplitTestBanditConfig(splitTest.Configuration),
        CanMutateRunningTest: guardrailOutcome.SplitTest.Status === 'Running' && !guardrailOutcome.Killed,
        MinSample: minSample,
      },
      now,
      options,
    );

    const finalSplitTest = banditOutcome.SplitTest;
    return {
      SplitTestID: finalSplitTest.ID,
      SnapshotAt: now,
      Status: finalSplitTest.Status,
      Killed: guardrailOutcome.Killed || finalSplitTest.Status === 'Killed',
      KillReason: guardrailOutcome.KillReason ?? finalSplitTest.KillReason ?? null,
      BreachedGuardrails: guardrailOutcome.BreachedGuardrails,
      InBurnIn: banditOutcome.InBurnIn,
      BanditWeightsUpdated: banditOutcome.BanditWeightsUpdated,
      UpdatedWeights: banditOutcome.UpdatedWeights,
      WinnerVariantID: finalSplitTest.WinnerVariantID ?? null,
      ExcludedMachineEventCount: batch.ExcludedEngagementMachineCount + comms.excludedMachineCount,
      Snapshots: goalOutcome.Snapshots,
      EliminatedVariants: banditOutcome.EliminatedVariants,
      PrimaryDecision: banditOutcome.PrimaryDecision,
    };
  }

  /**
   * Returns a strongly-typed statistical rollup for a split test from its latest
   * persisted snapshots (optionally recomputing first).
   */
  public async GetResults(
    input: GetResultsInput,
    options: SplitTestExecutionOptions,
  ): Promise<SplitTestResultsDTO> {
    const rv = this.createRunView(options);
    if (input.ForceRecompute) {
      await this.ComputeSnapshots({ SplitTestID: input.SplitTestID, Slug: input.Slug }, options);
    }

    let splitTest = await this.loadSplitTest(rv, input.SplitTestID, input.Slug, options);
    let { Variants: variants, Goals: goals, Snapshots: snapshots } = await this.loadResultsBatchInputs(
      rv,
      splitTest.ID,
      options,
    );

    if (snapshots.length === 0 && input.RecomputeIfMissing) {
      await this.ComputeSnapshots({ SplitTestID: splitTest.ID }, options);
      splitTest = await this.loadSplitTest(rv, splitTest.ID, undefined, options);
      const reloaded = await this.loadResultsBatchInputs(rv, splitTest.ID, options);
      variants = reloaded.Variants;
      snapshots = reloaded.Snapshots;
    }

    const latestByPair = this.indexLatestSnapshots(snapshots);
    const banditConfig = ParseSplitTestBanditConfig(splitTest.Configuration);
    const goalResults = goals.map((goal) => {
      const summary = this.buildGoalResultsSummary(goal, variants, latestByPair);
      return this.attachGoalDecisionMetrics(summary, variants, splitTest, banditConfig, options);
    });
    const goalSummaries = goalResults.map((r) => r.Summary);
    const primaryResult = goalResults.find((r) => r.Summary.GoalRole === 'Primary') ?? null;
    const minSample = splitTest.MinSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE;
    const winnerEval = this.resolveRecommendedWinner(splitTest, primaryResult, minSample, banditConfig);

    return {
      SplitTestID: splitTest.ID,
      Name: splitTest.Name,
      Slug: splitTest.Slug,
      Status: splitTest.Status,
      PartitionStrategy: splitTest.PartitionStrategy,
      MinSampleSizePerVariant: minSample,
      ConfidenceThreshold: splitTest.ConfidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD,
      HoldoutListID: splitTest.HoldoutListID ?? null,
      WinnerVariantID: splitTest.WinnerVariantID ?? null,
      KillReason: splitTest.KillReason ?? null,
      HasReachedMinSampleSize: winnerEval.HasReachedMinSampleSize,
      RecommendedWinnerVariantID: winnerEval.RecommendedWinnerVariantID,
      Goals: goalSummaries,
    };
  }

  /**
   * Manually drops a variant from active traffic: marks it eliminated (`EliminationReason: 'manual'`)
   * in `Configuration`, sets its `TrafficWeight` to 0, and redistributes its weight proportionally
   * across the remaining active arms — atomically, inside one entity transaction when supported.
   * Rejects holdout arms, arms that are already eliminated, and dropping the last active arm.
   * Existing sticky assignments are preserved for analysis; only new traffic is affected.
   */
  public async DropSplitTestVariant(
    input: DropSplitTestVariantInput,
    options: SplitTestExecutionOptions,
  ): Promise<VariantLifecycleResult> {
    const rv = this.createRunView(options);
    const txProvider = this.asTransactionalProvider(this.resolveProvider(options));
    // Reload, validate, plan, and save inside ONE transaction so the last-active-arm check and the
    // weight redistribution are evaluated against the state actually being committed over.
    return RunInEntityTransaction(txProvider, async () => {
      const ctx = await this.loadVariantLifecycleContext(rv, input.SplitTestID, input.VariantID, options);
      this.validateDropTarget(ctx.Target, ctx.Variants);
      const probBeatBest = await this.loadLatestPrimaryProbBeatBest(rv, ctx.SplitTest.ID, ctx.Target, options);
      const outcome = this.applyEliminationToVariants(
        ctx.Variants,
        [{ VariantID: ctx.Target.ID, ProbBeatBest: probBeatBest }],
        'manual',
        options.Now ?? new Date(),
      );
      await this.saveVariants(outcome.Changed);
      return {
        SplitTestID: ctx.SplitTest.ID,
        VariantID: ctx.Target.ID,
        VariantKey: ctx.Target.VariantKey,
        Eliminated: true,
        UpdatedWeights: outcome.UpdatedWeights,
      };
    });
  }

  /**
   * Restores a previously eliminated (auto or manual) variant to active traffic: clears its
   * elimination state from `Configuration` and re-plans weights with {@link PlanRestoreWeights}
   * (exact round-trip of a normal drop; never starves a survivor; preserves the active budget) —
   * reloaded, validated, and saved inside one entity transaction.
   */
  public async RestoreSplitTestVariant(
    input: RestoreSplitTestVariantInput,
    options: SplitTestExecutionOptions,
  ): Promise<VariantLifecycleResult> {
    const rv = this.createRunView(options);
    const txProvider = this.asTransactionalProvider(this.resolveProvider(options));
    return RunInEntityTransaction(txProvider, async () => {
      const ctx = await this.loadVariantLifecycleContext(rv, input.SplitTestID, input.VariantID, options);
      this.validateRestoreTarget(ctx.Target);
      const outcome = this.applyRestoreToVariants(ctx.Variants, ctx.Target);
      await this.saveVariants(outcome.Changed);
      return {
        SplitTestID: ctx.SplitTest.ID,
        VariantID: ctx.Target.ID,
        VariantKey: ctx.Target.VariantKey,
        Eliminated: false,
        UpdatedWeights: outcome.UpdatedWeights,
      };
    });
  }

  private async loadVariantLifecycleContext(
    rv: RunView,
    splitTestId: string,
    variantId: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ SplitTest: MJSplitTestEntity; Variants: MJSplitTestVariantEntity[]; Target: MJSplitTestVariantEntity }> {
    if (!splitTestId || !variantId) {
      throw new Error('Both SplitTestID and VariantID are required.');
    }
    const splitTest = await this.loadSplitTest(rv, splitTestId, undefined, options, true);
    const variants = await this.loadVariantsForUpdate(rv, splitTest.ID, options);
    const target = variants.find((v) => UUIDsEqual(v.ID, variantId));
    if (!target) {
      throw new Error(`Variant '${variantId}' does not belong to split test '${splitTest.ID}'.`);
    }
    return { SplitTest: splitTest, Variants: variants, Target: target };
  }

  /** Loads every variant of a test straight from the database (cache bypassed) for a lifecycle mutation. */
  private async loadVariantsForUpdate(
    rv: RunView,
    splitTestId: string,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestVariantEntity[]> {
    const res = await rv.RunView<MJSplitTestVariantEntity>(
      {
        EntityName: 'MJ: Split Test Variants',
        ExtraFilter: `SplitTestID = '${EscapeSQLString(splitTestId)}'`,
        OrderBy: 'VariantKey ASC',
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
        BypassCache: true,
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to load variants for split test '${splitTestId}': ${res.ErrorMessage}`);
    }
    return res.Results;
  }

  private validateDropTarget(target: MJSplitTestVariantEntity, variants: readonly MJSplitTestVariantEntity[]): void {
    if (target.IsHoldout) {
      throw new Error(`Variant '${target.VariantKey}' is a holdout arm and cannot be dropped.`);
    }
    if (IsVariantEliminated(target.Configuration)) {
      throw new Error(`Variant '${target.VariantKey}' is already eliminated.`);
    }
    const otherActive = this.filterSurvivingActiveVariants(variants).filter((v) => !UUIDsEqual(v.ID, target.ID));
    if (otherActive.length === 0) {
      throw new Error(`Variant '${target.VariantKey}' is the last active arm and cannot be dropped.`);
    }
  }

  private validateRestoreTarget(target: MJSplitTestVariantEntity): void {
    if (target.IsHoldout) {
      throw new Error(`Variant '${target.VariantKey}' is a holdout arm and cannot be restored.`);
    }
    if (!IsVariantEliminated(target.Configuration)) {
      throw new Error(`Variant '${target.VariantKey}' is not eliminated, so there is nothing to restore.`);
    }
  }

  /** Latest primary-goal `BayesianProbBeatBest` for a variant, or `null` when unavailable. */
  private async loadLatestPrimaryProbBeatBest(
    rv: RunView,
    splitTestId: string,
    target: MJSplitTestVariantEntity,
    options: SplitTestExecutionOptions,
  ): Promise<number | null> {
    const goals = await this.loadBanditGoalProjections(rv, splitTestId, options);
    const primary = this.resolveBanditOptimizationGoal(goals);
    if (!primary) {
      return null;
    }
    const latest = await this.loadLatestBanditSnapshots(rv, splitTestId, primary.ID, [target], options);
    const prob = latest.Get(target.ID)?.BayesianProbBeatBest;
    return prob != null && Number.isFinite(prob) ? prob : null;
  }

  private applyRestoreToVariants(
    variants: readonly MJSplitTestVariantEntity[],
    target: MJSplitTestVariantEntity,
  ): { Changed: MJSplitTestVariantEntity[]; UpdatedWeights: BanditWeightUpdateInfo[] } {
    const survivors = this.filterSurvivingActiveVariants(variants).filter((v) => !UUIDsEqual(v.ID, target.ID));
    const previous = ParseVariantEliminationInfo(target.Configuration).PreviousTrafficWeight;
    const plan = PlanRestoreWeights(survivors, previous);
    // Rewrite Configuration first: it throws on malformed JSON before any weight is mutated.
    target.Configuration = BuildRestoredVariantConfiguration(target.Configuration);
    const updatedWeights: BanditWeightUpdateInfo[] = [this.setVariantWeight(target, plan.RestoredWeight)];
    survivors.forEach((survivor, i) => updatedWeights.push(this.setVariantWeight(survivor, plan.SurvivorWeights[i])));
    return { Changed: [target, ...survivors], UpdatedWeights: updatedWeights };
  }

  /**
   * Convenience bridge uniting any client {@link ISplitTestSurfaceAdapter} (Pages, Comms,
   * Prompts, Agents, Checkout, or Guided Tours) with server-side sticky assignment and
   * variant application.
   */
  public async EvaluateWithSurfaceAdapter<TContext, TApplied>(
    adapter: ISplitTestSurfaceAdapter<TContext, TApplied>,
    context: TContext,
    testRef: { SplitTestID?: string; Slug?: string; RecordExposureImmediately?: boolean },
    options: SplitTestExecutionOptions,
  ): Promise<{ Assignment: AssignSubjectResult; Applied: TApplied; ExposureMetadata: SplitTestJsonObject }> {
    const subject = adapter.ResolveSubject(context);
    if (!subject) {
      throw new Error(`Surface adapter '${adapter.AdapterName}' could not resolve a split test subject from context.`);
    }
    const carryoverToken = adapter.ExtractCarryoverToken(context);
    const assignment = await this.Assign(
      {
        SplitTestID: testRef.SplitTestID,
        Slug: testRef.Slug,
        Subject: subject,
        CarryoverToken: carryoverToken,
        RecordExposureImmediately: testRef.RecordExposureImmediately,
      },
      options,
    );
    const summary: SplitTestAssignmentSummary = {
      AssignmentID: assignment.AssignmentID,
      SplitTestID: assignment.SplitTestID,
      SplitTestSlug: assignment.SplitTestSlug,
      SplitTestGroupID: assignment.SplitTestGroupID,
      SplitTestStatus: assignment.SplitTestStatus,
      LifecycleOverridden: assignment.LifecycleOverridden,
      PersistedVariantKey: assignment.PersistedVariantKey,
      VariantID: assignment.VariantID,
      VariantKey: assignment.VariantKey,
      VariantName: assignment.VariantName,
      IsControl: assignment.IsControl,
      IsHoldout: assignment.IsHoldout,
      SubjectKey: assignment.SubjectKey,
      AssignmentSource: assignment.AssignmentSource,
      PromotedFromVisitorID: assignment.PromotedFromVisitorID,
      CarryoverToken: assignment.CarryoverToken,
      Configuration: this.toClientVariantConfig(assignment.Configuration),
    };
    return {
      Assignment: assignment,
      Applied: adapter.ApplyVariant(context, summary),
      ExposureMetadata: adapter.BuildExposureMetadata(context, summary),
    };
  }

  private toClientVariantConfig(
    config: MJSplitTestEntity_ISplitTestVariantConfiguration | null,
  ): SplitTestVariantConfigPayload | null {
    if (!config) {
      return null;
    }
    return {
      Payload: config.Payload ? this.toJsonObject(config.Payload) : undefined,
      TemplateID: config.TemplateID,
      SubjectOverride: config.SubjectOverride,
      PromptID: config.PromptID,
      PageVersionID: config.PageVersionID,
      Custom: config.Custom ? this.toJsonObject(config.Custom) : undefined,
    };
  }

  private toJsonObject(bag: SplitTestCustomBag): SplitTestJsonObject {
    const out: SplitTestJsonObject = {};
    for (const [key, val] of Object.entries(bag)) {
      const converted = this.toJsonValue(val);
      if (converted !== undefined) {
        out[key] = converted;
      }
    }
    return out;
  }

  private toJsonValue(value: SplitTestCustomBagValue): SplitTestJsonValue | undefined {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null;
    }
    if (Array.isArray(value)) {
      const items: SplitTestJsonValue[] = [];
      for (const entry of value) {
        const converted = this.toJsonValue(entry);
        items.push(converted === undefined ? null : converted);
      }
      return items;
    }
    if (typeof value === 'object') {
      const out: SplitTestJsonObject = {};
      for (const [key, entry] of Object.entries(value)) {
        const converted = this.toJsonValue(entry);
        if (converted !== undefined) {
          out[key] = converted;
        }
      }
      return out;
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Private helpers — creation, partitioning, and list write-back
  // -------------------------------------------------------------------------

  private resolveProvider(options: SplitTestExecutionOptions): IMetadataProvider {
    const md = options.Provider ?? Metadata.Provider;
    if (!md) {
      throw new Error('No IMetadataProvider is available. Pass options.Provider or configure a default metadata provider.');
    }
    return md;
  }

  private createRunView(options: SplitTestExecutionOptions): RunView {
    const provider = options.Provider;
    if (provider && this.isRunViewProvider(provider)) {
      return new RunView(provider);
    }
    return new RunView();
  }

  private isRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
    return typeof Reflect.get(provider, 'RunView') === 'function';
  }

  private createRunViewForProvider(provider: IMetadataProvider): RunView {
    if (this.isRunViewProvider(provider)) {
      return new RunView(provider);
    }
    return new RunView();
  }

  private isCallerOwnedTransaction(md: IMetadataProvider): boolean {
    const candidate = md as Partial<IndependentProviderCapable>;
    if (typeof candidate.IsCallerInTransaction === 'boolean') {
      return candidate.IsCallerInTransaction;
    }
    // Only fall back to instance-wide depth when the provider does not expose per-async-scope
    // membership and cannot mint independent instances (e.g. single-threaded in-memory test helpers).
    if (!hasIndependentProviderFactory(md)) {
      return (candidate.TransactionDepth ?? 0) > 0;
    }
    return false;
  }

  /**
   * Executes a transaction-owning unit of work on an isolated provider instance when the caller is
   * NOT already inside an ambient transaction on `md`, preventing unrelated concurrent requests on
   * a shared provider from entangling transactions (H7). Preserves caller-owned ambient transactions
   * so outer `RunInEntityTransaction` boundaries commit or roll back atomically.
   */
  private async withOwnedTransactionProvider<T>(
    md: IMetadataProvider,
    fn: (scopedMd: IMetadataProvider, scopedRv: RunView) => Promise<T>,
  ): Promise<T> {
    if (!this.isCallerOwnedTransaction(md) && hasIndependentProviderFactory(md)) {
      const isolated = await md.CreateIndependentInstance();
      try {
        return await fn(isolated, this.createRunViewForProvider(isolated));
      } finally {
        await this.releaseIsolatedProvider(isolated);
      }
    }
    return fn(md, this.createRunViewForProvider(md));
  }

  private async releaseIsolatedProvider(isolated: ReleasableIndependentProvider): Promise<void> {
    try {
      if (typeof isolated.ReleaseIndependentInstance === 'function') {
        await isolated.ReleaseIndependentInstance();
      }
    } catch (releaseErr) {
      LogError(
        `SplitTestEngine.ReleaseIndependentInstance failed: ${
          releaseErr instanceof Error ? releaseErr.message : String(releaseErr)
        }`,
      );
    }
    try {
      if (typeof isolated.DetachInvalidationListeners === 'function') {
        isolated.DetachInvalidationListeners();
      }
    } catch (detachErr) {
      LogError(
        `SplitTestEngine.DetachInvalidationListeners failed: ${
          detachErr instanceof Error ? detachErr.message : String(detachErr)
        }`,
      );
    }
  }

  private requireAtomicExposureTransactionProvider(
    md: IMetadataProvider,
    options: SplitTestExecutionOptions,
  ): IMetadataProvider & {
    SupportsEntityTransactions: boolean;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
  } {
    if (!this.isTransactionalProvider(md)) {
      throw new Error(
        'Cannot atomically persist split test assignment and exposure engagement event: active provider does not support entity transactions.',
      );
    }
    const engagementEntity = md.EntityByName('MJ: Engagement Events');
    if (engagementEntity?.AllowCreateAPI === false) {
      if (!isDatabaseMetadataProvider(md)) {
        throw new Error(
          `Cannot record split test exposure for ${engagementEntity.Name}: AllowCreateAPI is false and server-internal creation requires a database provider.`,
        );
      }
      if (!options.ContextUser) {
        throw new Error('Cannot record split test exposure for MJ: Engagement Events: options.ContextUser is required.');
      }
    }
    return md;
  }

  private createLockProtectedSaveOptions(): EntitySaveOptions {
    const saveOpts = new EntitySaveOptions();
    saveOpts.ConcurrencyCheck = 'off';
    return saveOpts;
  }

  /**
   * Acquires transaction-scoped exclusive advisory locks for one or more resource keys in
   * deterministic sorted order. Uses built-in `public`-granted primitives on both engines
   * (`SET LOCAL lock_timeout` + `pg_advisory_xact_lock` on PostgreSQL, `sp_getapplock` with
   * `@LockOwner = 'Transaction'` on SQL Server), requiring zero raw table DML privileges under
   * least-privilege `cdp_Developer` / `cdp_Integration` roles (H4, M1).
   */
  private async acquireAdvisoryLocks(
    md: IMetadataProvider,
    resourceKeys: ReadonlyArray<string>,
    options: SplitTestExecutionOptions,
    failureMessage: string,
  ): Promise<void> {
    if (!hasAdvisoryLockSqlProvider(md)) {
      return;
    }
    const sortedUnique = Array.from(
      new Set(
        resourceKeys
          .map((key) => key.trim().toLowerCase())
          .filter((key) => key.length > 0),
      ),
    ).sort();
    if (sortedUnique.length === 0) {
      return;
    }
    const isSqlServer = md.PlatformKey === 'sqlserver' || md.BuildParameterPlaceholder(0).startsWith('@');
    if (isSqlServer) {
      await this.acquireSqlServerAppLocks(md, sortedUnique, options, failureMessage);
      return;
    }
    await this.acquirePostgreSqlAdvisoryLocks(md, sortedUnique, options, failureMessage);
  }

  private async acquireSqlServerAppLocks(
    md: IMetadataProvider & AdvisoryLockSqlProvider,
    sortedUnique: ReadonlyArray<string>,
    options: SplitTestExecutionOptions,
    failureMessage: string,
  ): Promise<void> {
    const pKey = md.BuildParameterPlaceholder(0);
    const lockSql =
      `DECLARE @rc INT; ` +
      `EXEC @rc = sp_getapplock @Resource = ${pKey}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${ASSIGNMENT_LOCK_TIMEOUT_MS}; ` +
      `SELECT @rc AS LockResult;`;
    for (const resourceKey of sortedUnique) {
      const rows = await md.ExecuteSQL<{ LockResult?: AdvisoryLockSqlParam }>(
        lockSql,
        [resourceKey],
        { isMutation: false },
        options.ContextUser,
      );
      const code = parseAppLockResult(rows?.[0]?.LockResult);
      if (code === null) {
        throw new Error(
          `${failureMessage} ('${resourceKey}'): sp_getapplock returned no usable result (${String(rows?.[0]?.LockResult)})`,
        );
      }
      if (code < 0) {
        throw new Error(`${failureMessage} ('${resourceKey}'): sp_getapplock returned ${code}`);
      }
    }
  }

  private async acquirePostgreSqlAdvisoryLocks(
    md: IMetadataProvider & AdvisoryLockSqlProvider,
    sortedUnique: ReadonlyArray<string>,
    options: SplitTestExecutionOptions,
    failureMessage: string,
  ): Promise<void> {
    const pKey = md.BuildParameterPlaceholder(0);
    // `SET local` (lowercase `local` stays unquoted by PostgreSQL AutoQuoteIdentifiers) scopes the
    // lock wait limit to the active transaction so pooled connections never retain it.
    await md.ExecuteSQL(
      `SET local lock_timeout = '${ASSIGNMENT_LOCK_TIMEOUT_MS}ms'`,
      [],
      { isMutation: false },
      options.ContextUser,
    );
    for (const resourceKey of sortedUnique) {
      try {
        await md.ExecuteSQL(
          `SELECT pg_advisory_xact_lock(hashtextextended(${pKey}, 0))`,
          [resourceKey],
          { isMutation: false },
          options.ContextUser,
        );
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`${failureMessage} ('${resourceKey}'): ${detail}`);
      }
    }
  }

  private async acquireAssignmentAdvisoryLocks(
    md: IMetadataProvider,
    assignmentIDs: ReadonlyArray<string>,
    options: SplitTestExecutionOptions,
  ): Promise<void> {
    const resourceKeys = assignmentIDs
      .map((id) => id.trim().toLowerCase())
      .filter((id) => id.length > 0)
      .map((id) => `mj:splittest:assignment:${id}`);
    await this.acquireAdvisoryLocks(
      md,
      resourceKeys,
      options,
      'Failed to acquire split test assignment transaction lock',
    );
  }

  private async acquireVisitorPrivacyLock(
    md: IMetadataProvider,
    visitorId: string,
    options: SplitTestExecutionOptions,
  ): Promise<void> {
    const normId = visitorId.trim().toLowerCase();
    if (normId.length === 0) {
      return;
    }
    await this.acquireAdvisoryLocks(
      md,
      [`${VISITOR_PRIVACY_LOCK_PREFIX}${normId}`],
      options,
      'Failed to acquire visitor privacy transaction lock',
    );
  }

  /**
   * Serializes assignment exposure updates via a transaction-scoped advisory lock, reloads the
   * current row fresh, enforces chronological min/max bounds on `FirstExposedAt` / `LastExposedAt`
   * (M2), verifies variant/subject consistency (M1), and saves through standard `BaseEntity.Save()`
   * so Update RLS (H2), Update FLS & read projection (H3), least-privilege `spUpdateSplitTestAssignment`
   * (H4), and `TrackRecordChanges` / `BaseEntityEvent` (M3) are preserved identically on PG and SQL Server.
   */
  private async incrementAssignmentExposureForRecord(
    md: IMetadataProvider,
    assignment: MJSplitTestAssignmentEntity,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity> {
    await this.acquireAssignmentAdvisoryLocks(md, [assignment.ID], options);
    const reloaded = await this.reloadAssignmentById(md, assignment.ID, options);
    if (!reloaded) {
      throw new Error(
        `Split test assignment '${assignment.ID}' no longer exists (concurrently deleted or merged).`,
      );
    }
    if (
      assignment.SplitTestVariantID &&
      reloaded.SplitTestVariantID &&
      !UUIDsEqual(reloaded.SplitTestVariantID, assignment.SplitTestVariantID)
    ) {
      throw new Error(
        `Split test assignment '${assignment.ID}' was concurrently reassigned to a different variant.`,
      );
    }
    if (assignment.SubjectKey && reloaded.SubjectKey && reloaded.SubjectKey !== assignment.SubjectKey) {
      throw new Error(
        `Split test assignment '${assignment.ID}' was concurrently reassigned to a different subject.`,
      );
    }

    const existingFirst = reloaded.FirstExposedAt ? new Date(reloaded.FirstExposedAt) : null;
    const existingLast = reloaded.LastExposedAt ? new Date(reloaded.LastExposedAt) : null;
    reloaded.FirstExposedAt =
      existingFirst && !Number.isNaN(existingFirst.getTime()) && existingFirst.getTime() < now.getTime()
        ? existingFirst
        : now;
    reloaded.LastExposedAt =
      existingLast && !Number.isNaN(existingLast.getTime()) && existingLast.getTime() > now.getTime()
        ? existingLast
        : now;
    reloaded.ExposureCount = (reloaded.ExposureCount ?? 0) + 1;
    // Advisory lock + fresh reload above already serialize writers; disable locked base-table
    // concurrency read so least-privilege SP+view roles succeed even when ConcurrencyCheck is on.
    await this.saveEntityOrThrow(reloaded, 'MJ: Split Test Assignments', this.createLockProtectedSaveOptions());
    return reloaded;
  }

  private isTransactionalProvider(
    provider: IMetadataProvider,
  ): provider is IMetadataProvider & {
    SupportsEntityTransactions: boolean;
    BeginEntityTransaction(): Promise<EntityTransactionScope>;
  } {
    return (
      Reflect.get(provider, 'SupportsEntityTransactions') === true &&
      typeof Reflect.get(provider, 'BeginEntityTransaction') === 'function'
    );
  }

  private asTransactionalProvider(
    provider: IMetadataProvider,
  ): { SupportsEntityTransactions?: boolean; BeginEntityTransaction?(): Promise<EntityTransactionScope> } | null {
    return this.isTransactionalProvider(provider) ? provider : null;
  }

  private validateCreateInput(input: CreateAndPartitionInput): void {
    if (!input.Name || input.Name.trim().length === 0) {
      throw new Error('Split test Name is required.');
    }
    if (!input.Slug || input.Slug.trim().length === 0) {
      throw new Error('Split test Slug is required.');
    }
    const holdoutPct = input.HoldoutPct ?? 0;
    this.validateSplitTestSchemaConstraints(input, holdoutPct);
    this.validateVariantInputs(input, holdoutPct);
    this.validateGoalInputs(input);
    if (input.AudienceSource) {
      this.validateAudienceSourceInput(input.AudienceSource);
    }
  }

  private validateSplitTestSchemaConstraints(input: CreateAndPartitionInput, holdoutPct: number): void {
    const hasOwnerEntity = Boolean(input.OwnerEntityID?.trim());
    const hasOwnerRecord = Boolean(input.OwnerRecordID?.trim());
    if (hasOwnerEntity !== hasOwnerRecord) {
      throw new Error('OwnerEntityID and OwnerRecordID must either both be provided or both be omitted.');
    }
    if (!Number.isFinite(holdoutPct) || holdoutPct < 0 || holdoutPct >= 100) {
      throw new Error('HoldoutPct must be a finite number >= 0 and < 100.');
    }
    if (input.HoldoutCount != null && (!Number.isInteger(input.HoldoutCount) || input.HoldoutCount < 0)) {
      throw new Error('HoldoutCount must be a non-negative integer.');
    }
    if (
      input.AttributionWindowHours != null &&
      (!Number.isInteger(input.AttributionWindowHours) || input.AttributionWindowHours <= 0)
    ) {
      throw new Error('AttributionWindowHours must be a positive integer.');
    }
    if (
      input.MinSampleSizePerVariant != null &&
      (!Number.isInteger(input.MinSampleSizePerVariant) || input.MinSampleSizePerVariant <= 0)
    ) {
      throw new Error('MinSampleSizePerVariant must be a positive integer.');
    }
    if (
      input.ConfidenceThreshold != null &&
      (!Number.isFinite(input.ConfidenceThreshold) || input.ConfidenceThreshold <= 0 || input.ConfidenceThreshold >= 1)
    ) {
      throw new Error('ConfidenceThreshold must be a finite number strictly between 0 and 1.');
    }
  }

  private validateVariantInputs(input: CreateAndPartitionInput, holdoutPct: number): void {
    if (!Array.isArray(input.Variants) || input.Variants.length === 0) {
      throw new Error('At least one variant is required.');
    }
    const seenKeys = new Set<string>();
    for (const v of input.Variants) {
      const key = typeof v.VariantKey === 'string' ? v.VariantKey.trim() : '';
      if (!key) {
        throw new Error('Every variant must have a non-empty VariantKey.');
      }
      if (key.includes(':')) {
        throw new Error(`VariantKey '${key}' must not contain ':' characters.`);
      }
      if (seenKeys.has(key.toLowerCase())) {
        throw new Error(`Duplicate VariantKey '${key}' in split test '${input.Slug}'.`);
      }
      seenKeys.add(key.toLowerCase());

      const variantName = typeof v.Name === 'string' ? v.Name.trim() : '';
      if (!variantName) {
        throw new Error(`Variant '${key}' must have a non-empty Name.`);
      }
      if (v.IsControl && v.IsHoldout) {
        throw new Error(`Variant '${key}' cannot have both IsControl and IsHoldout set to true.`);
      }
      if (v.TrafficWeight != null && (!Number.isFinite(v.TrafficWeight) || v.TrafficWeight < 0)) {
        throw new Error(`Variant '${key}' TrafficWeight must be a non-negative finite number.`);
      }
      if (v.FixedCount != null && (!Number.isInteger(v.FixedCount) || v.FixedCount < 0)) {
        throw new Error(`Variant '${key}' FixedCount must be a non-negative integer.`);
      }
      if (v.PredictedScore != null && (!Number.isFinite(v.PredictedScore) || v.PredictedScore < 0 || v.PredictedScore > 1)) {
        throw new Error(`Variant '${key}' PredictedScore must be a finite number in [0, 1].`);
      }
      if (v.AlphaPrior != null && (!Number.isFinite(v.AlphaPrior) || v.AlphaPrior <= 0)) {
        throw new Error(`Variant '${key}' AlphaPrior must be a positive finite number.`);
      }
      if (v.BetaPrior != null && (!Number.isFinite(v.BetaPrior) || v.BetaPrior <= 0)) {
        throw new Error(`Variant '${key}' BetaPrior must be a positive finite number.`);
      }
    }

    const holdoutVariants = input.Variants.filter((v) => v.IsHoldout === true);
    if (holdoutVariants.length > 1) {
      throw new Error('At most one variant may have IsHoldout set to true.');
    }
    const controlVariants = input.Variants.filter((v) => v.IsControl === true);
    if (controlVariants.length > 1) {
      throw new Error('At most one variant may have IsControl set to true.');
    }
    const activeVariants = input.Variants.filter((v) => v.IsHoldout !== true);
    if (activeVariants.length === 0) {
      throw new Error('At least one non-holdout variant is required.');
    }

    const hasExplicitHoldout = holdoutVariants.length === 1;
    const needsAutoHoldout = !hasExplicitHoldout && (holdoutPct > 0 || (input.HoldoutCount ?? 0) > 0);
    if (needsAutoHoldout && seenKeys.has(DEFAULT_HOLDOUT_VARIANT_KEY)) {
      throw new Error(
        `VariantKey '${DEFAULT_HOLDOUT_VARIANT_KEY}' is reserved when auto-creating a holdout arm. Set IsHoldout: true on that variant or choose a different VariantKey.`,
      );
    }
  }

  private validateGoalInputs(input: CreateAndPartitionInput): void {
    if (input.Goals === undefined) {
      return;
    }
    if (!Array.isArray(input.Goals)) {
      throw new Error('Goals must be an array when provided.');
    }
    const seenNames = new Set<string>();
    for (const g of input.Goals) {
      const name = typeof g.Name === 'string' ? g.Name.trim() : '';
      if (!name) {
        throw new Error('Every goal must have a non-empty Name.');
      }
      if (seenNames.has(name.toLowerCase())) {
        throw new Error(`Duplicate goal Name '${name}' in split test '${input.Slug}'.`);
      }
      seenNames.add(name.toLowerCase());

      if (!ALLOWED_GOAL_KINDS.includes(g.GoalKind)) {
        throw new Error(
          `Goal '${name}' has invalid GoalKind '${String(g.GoalKind)}'. Allowed values: ${ALLOWED_GOAL_KINDS.join(', ')}.`,
        );
      }
      if (g.GoalRole !== undefined && !ALLOWED_GOAL_ROLES.includes(g.GoalRole)) {
        throw new Error(
          `Goal '${name}' has invalid GoalRole '${String(g.GoalRole)}'. Allowed values: ${ALLOWED_GOAL_ROLES.join(', ')}.`,
        );
      }
      if (g.Direction !== undefined && !ALLOWED_GOAL_DIRECTIONS.includes(g.Direction)) {
        throw new Error(
          `Goal '${name}' has invalid Direction '${String(g.Direction)}'. Allowed values: ${ALLOWED_GOAL_DIRECTIONS.join(', ')}.`,
        );
      }
      if (
        g.GuardrailKillThreshold != null &&
        (!Number.isFinite(g.GuardrailKillThreshold) || g.GuardrailKillThreshold < 0 || g.GuardrailKillThreshold > 1)
      ) {
        throw new Error(`Goal '${name}' GuardrailKillThreshold must be a finite number in [0, 1].`);
      }
    }
  }

  private validateAudienceSourceInput(source: MJSplitTestEntity_ISplitTestAudienceSource): void {
    if (!ALLOWED_AUDIENCE_KINDS.includes(source.Kind)) {
      throw new Error(
        `Invalid AudienceSource.Kind '${String(source.Kind)}'. Allowed values: ${ALLOWED_AUDIENCE_KINDS.join(', ')}.`,
      );
    }
    if (!source.EntityName || source.EntityName.trim().length === 0) {
      throw new Error('AudienceSource.EntityName is required.');
    }
    if (source.Kind === 'list' && (!source.ListID || source.ListID.trim().length === 0)) {
      throw new Error("AudienceSource with Kind 'list' requires ListID.");
    }
    if (source.Kind === 'view' && (!source.ViewID || source.ViewID.trim().length === 0)) {
      throw new Error("AudienceSource with Kind 'view' requires ViewID.");
    }
  }

  private async prepareSplitTestEntity(
    md: IMetadataProvider,
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
    now: Date,
    initialStatus: MJSplitTestEntity['Status'] = input.Status ?? 'Running',
  ): Promise<MJSplitTestEntity> {
    const splitTest = await md.GetEntityObject<MJSplitTestEntity>('MJ: Split Tests', options.ContextUser);
    splitTest.NewRecord();
    splitTest.Name = input.Name.trim();
    splitTest.Slug = input.Slug.trim();
    splitTest.Description = input.Description ?? null;
    splitTest.SplitTestGroupID = input.SplitTestGroupID ?? null;
    splitTest.TargetKind = input.TargetKind;
    splitTest.OwnerEntityID = input.OwnerEntityID?.trim() || null;
    splitTest.OwnerRecordID = input.OwnerRecordID?.trim() || null;
    splitTest.AudienceSourceJSON = input.AudienceSource ? JSON.stringify(input.AudienceSource) : null;
    splitTest.PartitionStrategy = input.PartitionStrategy ?? 'Random';
    splitTest.StratifyByFields =
      input.StratifyByFields && input.StratifyByFields.length > 0
        ? JSON.stringify(input.StratifyByFields)
        : null;
    splitTest.AllocationMode = input.AllocationMode ?? 'Percentage';
    splitTest.HoldoutPct = input.HoldoutPct ?? 0;
    splitTest.HoldoutCount = input.HoldoutCount ?? null;
    splitTest.AttributionWindowHours = input.AttributionWindowHours ?? DEFAULT_ATTRIBUTION_WINDOW_HOURS;
    splitTest.MinSampleSizePerVariant = input.MinSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE;
    splitTest.ConfidenceThreshold = input.ConfidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
    splitTest.Configuration = input.Configuration ? JSON.stringify(input.Configuration) : null;
    splitTest.Status = initialStatus;
    if (splitTest.Status === 'Running') {
      splitTest.StartedAt = now;
    }
    return splitTest;
  }

  private async prepareVariantEntitiesAndScores(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestVariantEntity[]> {
    const scorer = options.PredictiveScorer ?? this.predictiveScorer;
    const predictiveModelId = input.Configuration?.PredictiveModelID ?? null;
    const hasExplicitHoldout = input.Variants.some((v) => v.IsHoldout === true);
    const needsAutoHoldout = !hasExplicitHoldout && ((input.HoldoutPct ?? 0) > 0 || (input.HoldoutCount ?? 0) > 0);

    const variantInputs = needsAutoHoldout
      ? [
          ...input.Variants,
          {
            VariantKey: DEFAULT_HOLDOUT_VARIANT_KEY,
            Name: DEFAULT_HOLDOUT_VARIANT_NAME,
            IsControl: false,
            IsHoldout: true,
            TrafficWeight: input.HoldoutPct ?? 0,
            FixedCount: input.HoldoutCount ?? null,
          },
        ]
      : input.Variants;

    const prepared: MJSplitTestVariantEntity[] = [];
    for (const vInput of variantInputs) {
      const variant = await md.GetEntityObject<MJSplitTestVariantEntity>(
        'MJ: Split Test Variants',
        options.ContextUser,
      );
      variant.NewRecord();
      variant.SplitTestID = splitTest.ID;
      variant.VariantKey = vInput.VariantKey.trim();
      variant.Name = vInput.Name.trim();
      variant.IsControl = vInput.IsControl === true;
      variant.IsHoldout = vInput.IsHoldout === true;
      variant.TrafficWeight = vInput.TrafficWeight ?? 0;
      variant.FixedCount = vInput.FixedCount ?? null;
      variant.Configuration = vInput.Configuration ? JSON.stringify(vInput.Configuration) : null;
      variant.AlphaPrior = vInput.AlphaPrior ?? null;
      variant.BetaPrior = vInput.BetaPrior ?? null;

      if (vInput.PredictedScore != null) {
        ApplyPredictiveScoreToVariant(variant, { PredictedScore: vInput.PredictedScore });
      } else if (predictiveModelId && scorer && !variant.IsHoldout) {
        const scoreOut = await scorer.ScoreVariant(
          {
            SplitTestID: splitTest.ID,
            PredictiveModelID: predictiveModelId,
            VariantID: variant.ID,
            VariantKey: variant.VariantKey,
            VariantName: variant.Name,
            Configuration: vInput.Configuration ?? null,
          },
          options.ContextUser,
        );
        if (scoreOut) {
          ApplyPredictiveScoreToVariant(variant, scoreOut);
        }
      }

      prepared.push(variant);
    }

    return prepared;
  }

  private async createGoalRecords(
    md: IMetadataProvider,
    splitTestId: string,
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestGoalEntity[]> {
    const goals: MJSplitTestGoalEntity[] = [];
    for (const gInput of input.Goals ?? []) {
      const goal = await md.GetEntityObject<MJSplitTestGoalEntity>('MJ: Split Test Goals', options.ContextUser);
      goal.NewRecord();
      goal.SplitTestID = splitTestId;
      goal.Name = gInput.Name.trim();
      goal.GoalRole = gInput.GoalRole ?? 'Primary';
      goal.GoalKind = gInput.GoalKind;
      goal.Configuration = gInput.Configuration ? JSON.stringify(gInput.Configuration) : null;
      goal.Direction = gInput.Direction ?? 'Maximize';
      goal.GuardrailKillThreshold = gInput.GuardrailKillThreshold ?? null;
      await this.saveEntityOrThrow(goal, 'MJ: Split Test Goals');
      goals.push(goal);
    }
    return goals;
  }

  private async prepareAudiencePartition(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<{
    EntityInfo: EntityInfo;
    TotalAudienceCount: number;
    Partition: ReturnType<typeof PartitionAudienceRecords>;
  }> {
    const audienceSource = input.AudienceSource!;
    const resolved = await this.resolveAudienceRecords(audienceSource, options);
    const entityInfo = md.EntityByName(resolved.EntityName);
    if (!entityInfo) {
      throw new Error(`Audience entity '${resolved.EntityName}' not found in metadata.`);
    }

    const stratifyFields = input.StratifyByFields ?? [];
    const stratifiableRecords = await this.hydrateStrataRecords(
      entityInfo,
      resolved.RecordIds,
      stratifyFields,
      options,
    );

    const hashSalt = input.Configuration?.HashSalt ?? splitTest.Slug;
    const partition = PartitionAudienceRecords({
      Records: stratifiableRecords,
      Variants: variants.map((v) => ({
        VariantKey: v.VariantKey,
        IsHoldout: v.IsHoldout,
        TrafficWeight: v.TrafficWeight,
        FixedCount: v.FixedCount,
      })),
      AllocationMode: splitTest.AllocationMode,
      PartitionStrategy: splitTest.PartitionStrategy,
      StratifyByFields: stratifyFields,
      HoldoutPct: splitTest.HoldoutPct,
      HoldoutCount: splitTest.HoldoutCount,
      HashSalt: hashSalt,
    });

    return {
      EntityInfo: entityInfo,
      TotalAudienceCount: stratifiableRecords.length,
      Partition: partition,
    };
  }

  private async materializePartitionListsInTransaction(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    prepared: {
      EntityInfo: EntityInfo;
      TotalAudienceCount: number;
      Partition: ReturnType<typeof PartitionAudienceRecords>;
    },
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<{
    VariantListIDs: Record<string, string>;
    HoldoutListID: string | null;
    PartitionCounts: Record<string, number>;
    PendingAssignments: Array<{ Variant: MJSplitTestVariantEntity; RecordID: string }>;
  }> {
    const listOps = new ListOperations(options.ContextUser, options.Provider);
    const variantListIds: Record<string, string> = {};
    const partitionCounts: Record<string, number> = {};
    const pendingAssignments: Array<{ Variant: MJSplitTestVariantEntity; RecordID: string }> = [];
    let holdoutListId: string | null = null;

    for (const variant of variants) {
      if (variant.IsHoldout) {
        if (
          prepared.Partition.HoldoutRecordIDs.length > 0 ||
          splitTest.HoldoutPct > 0 ||
          (splitTest.HoldoutCount ?? 0) > 0
        ) {
          holdoutListId = await this.materializePartitionList(
            listOps,
            prepared.EntityInfo.Name,
            prepared.Partition.HoldoutRecordIDs,
            `${splitTest.Name} — Holdout`,
            `Holdout list for split test '${splitTest.Slug}'`,
            input.ListCategoryID,
          );
          variant.TargetListID = holdoutListId;
          await this.saveEntityOrThrow(variant, 'MJ: Split Test Variants');
          splitTest.HoldoutListID = holdoutListId;
          await this.saveEntityOrThrow(splitTest, 'MJ: Split Tests');
          for (const recordId of prepared.Partition.HoldoutRecordIDs) {
            pendingAssignments.push({ Variant: variant, RecordID: recordId });
          }
        }
        continue;
      }

      const memberIds = prepared.Partition.VariantRecordIDs[variant.VariantKey] ?? [];
      partitionCounts[variant.VariantKey] = memberIds.length;
      const listId = await this.materializePartitionList(
        listOps,
        prepared.EntityInfo.Name,
        memberIds,
        `${splitTest.Name} — ${variant.Name}`,
        `Variant '${variant.VariantKey}' list for split test '${splitTest.Slug}'`,
        input.ListCategoryID,
      );
      variantListIds[variant.VariantKey] = listId;
      variant.TargetListID = listId;
      await this.saveEntityOrThrow(variant, 'MJ: Split Test Variants');
      for (const recordId of memberIds) {
        pendingAssignments.push({ Variant: variant, RecordID: recordId });
      }
    }

    return {
      VariantListIDs: variantListIds,
      HoldoutListID: holdoutListId,
      PartitionCounts: partitionCounts,
      PendingAssignments: pendingAssignments,
    };
  }

  private async resolveAudienceRecords(
    source: MJSplitTestEntity_ISplitTestAudienceSource,
    options: SplitTestExecutionOptions,
  ): Promise<ResolvedRecordSet> {
    if (source.Kind === 'adhoc' && Array.isArray(source.RecordIDs) && source.RecordIDs.length > 0) {
      return {
        EntityName: source.EntityName,
        RecordIds: [...new Set(source.RecordIDs)],
      };
    }

    const resolver = new AudienceResolver(options.ContextUser, options.Provider);
    let audienceSource: AudienceSource;
    switch (source.Kind) {
      case 'list': {
        if (!source.ListID) {
          throw new Error("AudienceSource with Kind 'list' requires ListID.");
        }
        audienceSource = { kind: 'list', listId: source.ListID };
        break;
      }
      case 'view': {
        if (!source.ViewID) {
          throw new Error("AudienceSource with Kind 'view' requires ViewID.");
        }
        audienceSource = { kind: 'view', viewId: source.ViewID };
        break;
      }
      case 'adhoc': {
        audienceSource = {
          kind: 'adhoc',
          entityName: source.EntityName,
          extraFilter: source.ExtraFilter ?? '',
        };
        break;
      }
      default: {
        const exhaustive: never = source.Kind;
        throw new Error(`Unsupported AudienceSource Kind: ${String(exhaustive)}`);
      }
    }
    return resolver.Resolve(audienceSource);
  }

  private async hydrateStrataRecords(
    entityInfo: EntityInfo,
    recordIds: readonly string[],
    stratifyFields: readonly string[],
    options: SplitTestExecutionOptions,
  ): Promise<StratifiableAudienceRecord[]> {
    const uniqueIds = [...new Set(recordIds)];
    if (stratifyFields.length === 0 || uniqueIds.length === 0) {
      return uniqueIds.map((id) => ({ RecordID: id }));
    }

    const rv = this.createRunView(options);
    const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    const fieldsToFetch = [...new Set([...pkNames, ...stratifyFields])];
    const rowByCompactId = new Map<string, Record<string, StratumFieldValue>>();

    for (let offset = 0; offset < uniqueIds.length; offset += STRATA_BATCH_SIZE) {
      const batch = uniqueIds.slice(offset, offset + STRATA_BATCH_SIZE);
      const filter = this.buildPrimaryKeyFilter(entityInfo, batch);
      const res = await rv.RunView<Record<string, StratumFieldValue>>(
        {
          EntityName: entityInfo.Name,
          ExtraFilter: filter,
          Fields: fieldsToFetch,
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
        options.ContextUser,
      );
      if (!res.Success) {
        throw new Error(`Failed to load stratification fields for '${entityInfo.Name}': ${res.ErrorMessage}`);
      }
      for (const row of res.Results) {
        const compactKey = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
        rowByCompactId.set(this.normalizeRecordIdMapKey(compactKey), row);
      }
    }

    return uniqueIds.map((id) => {
      const row = rowByCompactId.get(this.normalizeRecordIdMapKey(id));
      const strataValues: Record<string, StratumFieldValue> = {};
      if (row) {
        for (const field of stratifyFields) {
          strataValues[field] = row[field];
        }
      }
      return {
        RecordID: id,
        StrataValues: strataValues,
      };
    });
  }

  private buildPrimaryKeyFilter(entityInfo: EntityInfo, compactIds: readonly string[]): string {
    if (entityInfo.PrimaryKeys.length === 1) {
      const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded by PrimaryKeys.length === 1
      const escaped = compactIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      return `[${pkName}] IN (${escaped})`;
    }
    return compactIds
      .map((id) => `(${CompositeKey.FromURLSegment(entityInfo, id).ToWhereClause()})`)
      .join(' OR ');
  }

  private async materializePartitionList(
    listOps: ListOperations,
    entityName: string,
    recordIds: readonly string[],
    rawName: string,
    description: string,
    categoryId: string | null | undefined,
  ): Promise<string> {
    const truncatedName = rawName.length > LIST_NAME_MAX_LENGTH
      ? rawName.slice(0, LIST_NAME_MAX_LENGTH)
      : rawName;
    const applyRes = await listOps.CreateListFromRecords(entityName, recordIds, {
      ListName: truncatedName,
      Description: description,
      CategoryId: categoryId ?? undefined,
    });
    if (!applyRes.Success || !applyRes.CreatedListId) {
      throw new Error(`Failed to materialize MJ: List '${truncatedName}': ${applyRes.Message}`);
    }
    return applyRes.CreatedListId;
  }

  private async persistPartitionAssignmentsInChunks(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    entityId: string,
    items: ReadonlyArray<{ Variant: MJSplitTestVariantEntity; RecordID: string }>,
    now: Date,
    activateToStatus: MJSplitTestEntity['Status'] | null,
    options: SplitTestExecutionOptions,
  ): Promise<void> {
    const txProvider = this.asTransactionalProvider(md);
    const totalChunks = Math.ceil(items.length / ASSIGNMENT_WRITE_CHUNK_SIZE);
    let committedCount = 0;

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const offset = chunkIndex * ASSIGNMENT_WRITE_CHUNK_SIZE;
      const chunk = items.slice(offset, offset + ASSIGNMENT_WRITE_CHUNK_SIZE);
      const isLastChunk = chunkIndex === totalChunks - 1;

      try {
        await RunInEntityTransaction(txProvider, async () => {
          for (const item of chunk) {
            const subjectKey = FormatCanonicalSubjectKey({
              SubjectKind: 'Principal',
              EntityID: entityId,
              RecordID: item.RecordID,
            });
            const assignment = await md.GetEntityObject<MJSplitTestAssignmentEntity>(
              'MJ: Split Test Assignments',
              options.ContextUser,
            );
            assignment.NewRecord();
            assignment.SplitTestID = splitTest.ID;
            assignment.SplitTestVariantID = item.Variant.ID;
            assignment.SplitTestGroupID = splitTest.SplitTestGroupID ?? null;
            assignment.SubjectKind = 'Principal';
            assignment.EntityID = entityId;
            assignment.RecordID = item.RecordID;
            assignment.VisitorID = null;
            assignment.SubjectKey = subjectKey;
            assignment.AssignmentSource = 'Audience Partition';
            assignment.PromotedFromVisitorID = null;
            assignment.AssignedAt = now;
            assignment.ExposureCount = 0;
            await this.saveEntityOrThrow(assignment, 'MJ: Split Test Assignments');
          }

          if (isLastChunk && activateToStatus && activateToStatus !== splitTest.Status) {
            splitTest.Status = activateToStatus;
            if (activateToStatus === 'Running') {
              splitTest.StartedAt = now;
            }
            await this.saveEntityOrThrow(splitTest, 'MJ: Split Tests');
          }
        });
        committedCount += chunk.length;
      } catch (err) {
        if (activateToStatus) {
          splitTest.Status = 'Draft';
          splitTest.StartedAt = null;
        }
        const cause = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Failed to persist pre-partitioned assignment chunk ${chunkIndex + 1}/${totalChunks} for split test '${splitTest.Slug}' (ID: ${splitTest.ID}); committed ${committedCount}/${items.length} assignments and left test in '${splitTest.Status}' status: ${cause}`,
        );
      }
    }
  }

  private countPendingPartitionRecords(
    preparedPartition: {
      Partition: ReturnType<typeof PartitionAudienceRecords>;
    } | null,
  ): number {
    if (!preparedPartition) {
      return 0;
    }
    const activeTotal = Object.values(preparedPartition.Partition.VariantRecordIDs).reduce(
      (sum, ids) => sum + ids.length,
      0,
    );
    return preparedPartition.Partition.HoldoutRecordIDs.length + activeTotal;
  }

  private async persistMetadataAndListsTransaction(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    preparedVariants: readonly MJSplitTestVariantEntity[],
    preparedPartition: {
      EntityInfo: EntityInfo;
      TotalAudienceCount: number;
      Partition: ReturnType<typeof PartitionAudienceRecords>;
    } | null,
    input: CreateAndPartitionInput,
    options: SplitTestExecutionOptions,
  ): Promise<MetadataPersistOutcome> {
    const txProvider = this.asTransactionalProvider(md);
    return RunInEntityTransaction(txProvider, async () => {
      await this.saveEntityOrThrow(splitTest, 'MJ: Split Tests');
      for (const variant of preparedVariants) {
        await this.saveEntityOrThrow(variant, 'MJ: Split Test Variants');
      }
      const goals = await this.createGoalRecords(md, splitTest.ID, input, options);

      const variantIdsByKey: Record<string, string> = {};
      for (const v of preparedVariants) {
        variantIdsByKey[v.VariantKey] = v.ID;
      }
      const goalIdsByName: Record<string, string> = {};
      for (const g of goals) {
        goalIdsByName[g.Name] = g.ID;
      }

      if (!preparedPartition) {
        return {
          VariantIDsByKey: variantIdsByKey,
          GoalIDsByName: goalIdsByName,
          VariantListIDs: {},
          HoldoutListID: null,
          PartitionCounts: {},
          PendingAssignments: [],
        };
      }

      const materialized = await this.materializePartitionListsInTransaction(
        splitTest,
        preparedVariants,
        preparedPartition,
        input,
        options,
      );
      return {
        VariantIDsByKey: variantIdsByKey,
        GoalIDsByName: goalIdsByName,
        VariantListIDs: materialized.VariantListIDs,
        HoldoutListID: materialized.HoldoutListID,
        PartitionCounts: materialized.PartitionCounts,
        PendingAssignments: materialized.PendingAssignments,
      };
    });
  }

  private async finalizePartitionAssignmentsAndStatus(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    preparedPartition: { EntityInfo: EntityInfo } | null,
    pendingAssignments: ReadonlyArray<{ Variant: MJSplitTestVariantEntity; RecordID: string }>,
    activateToStatus: MJSplitTestEntity['Status'] | null,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<void> {
    if (preparedPartition && pendingAssignments.length > 0) {
      await this.persistPartitionAssignmentsInChunks(
        md,
        splitTest,
        preparedPartition.EntityInfo.ID,
        pendingAssignments,
        now,
        activateToStatus,
        options,
      );
      return;
    }
    if (activateToStatus && activateToStatus !== splitTest.Status) {
      splitTest.Status = activateToStatus;
      if (activateToStatus === 'Running') {
        splitTest.StartedAt = now;
      }
      await this.saveEntityOrThrow(splitTest, 'MJ: Split Tests');
    }
  }

  private buildCreateAndPartitionResult(
    splitTest: MJSplitTestEntity,
    preparedPartition: {
      TotalAudienceCount: number;
      Partition: ReturnType<typeof PartitionAudienceRecords>;
    } | null,
    metadataOutcome: MetadataPersistOutcome,
  ): CreateAndPartitionResult {
    return {
      SplitTestID: splitTest.ID,
      Slug: splitTest.Slug,
      Status: splitTest.Status,
      VariantListIDs: metadataOutcome.VariantListIDs,
      HoldoutListID: metadataOutcome.HoldoutListID,
      VariantIDsByKey: metadataOutcome.VariantIDsByKey,
      GoalIDsByName: metadataOutcome.GoalIDsByName,
      TotalAudienceCount: preparedPartition?.TotalAudienceCount ?? 0,
      PartitionCounts: metadataOutcome.PartitionCounts,
      HoldoutCount: preparedPartition?.Partition.HoldoutRecordIDs.length ?? 0,
      UnassignedCount: preparedPartition?.Partition.UnassignedRecordIDs.length ?? 0,
      StrataBreakdown: preparedPartition?.Partition.StrataBreakdown ?? {},
    };
  }

  // -------------------------------------------------------------------------
  // Private helpers — assignment, promotion, carryover, and exposure
  // -------------------------------------------------------------------------

  /**
   * Normalizes subject references before key formatting or persistence.
   * For `'User'` subjects without an explicit `EntityID`, resolves `'MJ: Users'`
   * from the active metadata provider so every persisted row obeys
   * `CK_SplitTestAssignment_EntityRecordPair` and `CK_EngagementEvent_PrincipalPair`.
   */
  private normalizeSubjectRef(
    md: IMetadataProvider,
    subject: AssignSubjectInput['Subject'],
  ): AssignSubjectInput['Subject'] {
    if (subject.SubjectKind === 'Visitor') {
      return {
        SubjectKind: 'Visitor',
        VisitorID: subject.VisitorID?.trim() || null,
        EntityID: null,
        RecordID: null,
      };
    }

    const recordId = subject.RecordID?.trim() || null;
    const visitorId = subject.VisitorID?.trim() || null;
    const explicitEntityId = subject.EntityID?.trim() || null;

    if (subject.SubjectKind === 'User') {
      if (explicitEntityId) {
        return {
          SubjectKind: 'User',
          EntityID: explicitEntityId,
          RecordID: recordId,
          VisitorID: visitorId,
        };
      }
      const usersEntity = md.EntityByName('MJ: Users');
      if (!usersEntity) {
        throw new Error(
          "User subject requires EntityID, and metadata entity 'MJ: Users' was not found on the active provider.",
        );
      }
      return {
        SubjectKind: 'User',
        EntityID: usersEntity.ID,
        RecordID: recordId,
        VisitorID: visitorId,
      };
    }

    return {
      SubjectKind: 'Principal',
      EntityID: explicitEntityId,
      RecordID: recordId,
      VisitorID: visitorId,
    };
  }

  private async loadAssignContext(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    subject: AssignSubjectInput['Subject'],
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<AssignContext> {
    const escapedTestId = EscapeSQLString(splitTest.ID);
    const visitorId = subject.SubjectKind === 'Visitor' ? subject.VisitorID?.trim() : undefined;
    const queries = this.buildAssignContextQueries(escapedTestId, splitTest.SplitTestGroupID, subject, subjectKey, visitorId);
    const results = await rv.RunViews<AssignBatchRow>(queries, options.ContextUser);
    return this.assembleAssignContext(splitTest, subjectKey, visitorId, results);
  }

  private buildAssignContextQueries(
    escapedTestId: string,
    splitTestGroupId: string | null | undefined,
    subject: AssignSubjectInput['Subject'],
    subjectKey: string,
    visitorId: string | undefined,
  ): RunViewParams[] {
    const isVisitorLookup = Boolean(visitorId && UUID_SEGMENT_PATTERN.test(visitorId));
    const queries: RunViewParams[] = [
      {
        EntityName: 'MJ: Split Test Variants',
        ExtraFilter: `SplitTestID = '${escapedTestId}'`,
        OrderBy: 'VariantKey ASC',
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
      {
        EntityName: 'MJ: Split Test Assignments',
        ExtraFilter: this.buildExistingAssignmentFilter(escapedTestId, subject, subjectKey),
        OrderBy: isVisitorLookup ? 'AssignedAt ASC' : undefined,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
    ];
    if (splitTestGroupId) {
      queries.push({
        EntityName: 'MJ: Split Test Groups',
        ExtraFilter: `ID = '${EscapeSQLString(splitTestGroupId)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
      });
    }
    return queries;
  }

  private assembleAssignContext(
    splitTest: MJSplitTestEntity,
    subjectKey: string,
    visitorId: string | undefined,
    results: ReadonlyArray<{ Success: boolean; ErrorMessage?: string; Results: AssignBatchRow[] }>,
  ): AssignContext {
    const [variantsRes, existingRes, groupRes] = results;
    if (!variantsRes.Success) {
      throw new Error(`Failed to load variants for split test '${splitTest.ID}': ${variantsRes.ErrorMessage}`);
    }
    if (!existingRes.Success) {
      throw new Error(`Failed to query assignment for '${subjectKey}': ${existingRes.ErrorMessage}`);
    }
    if (groupRes && !groupRes.Success) {
      throw new Error(`Failed to load split test group '${splitTest.SplitTestGroupID}': ${groupRes.ErrorMessage}`);
    }

    const variants = variantsRes.Results as MJSplitTestVariantEntity[];
    if (variants.length === 0) {
      throw new Error(`Split test '${splitTest.Slug}' has no configured variants.`);
    }
    const existingList = existingRes.Results as MJSplitTestAssignmentEntity[];
    const groupList = groupRes ? (groupRes.Results as MJSplitTestGroupEntity[]) : [];

    return {
      Variants: variants,
      VariantsById: IndexByUUID(variants, (v) => v.ID),
      ExistingAssignment: this.selectPreferredExistingAssignment(existingList, subjectKey, visitorId),
      Group: groupList[0] ?? null,
      LifecyclePolicy: this.resolveLifecycleServingPolicy(splitTest, variants),
    };
  }

  private buildExistingAssignmentFilter(
    escapedTestId: string,
    subject: AssignSubjectInput['Subject'],
    subjectKey: string,
  ): string {
    const escapedKey = EscapeSQLString(subjectKey);
    const visitorId = subject.SubjectKind === 'Visitor' ? subject.VisitorID?.trim() : undefined;
    if (visitorId && UUID_SEGMENT_PATTERN.test(visitorId)) {
      const escapedVisitorId = EscapeSQLString(visitorId);
      return `SplitTestID = '${escapedTestId}' AND (SubjectKey = '${escapedKey}' OR PromotedFromVisitorID = '${escapedVisitorId}' OR VisitorID = '${escapedVisitorId}')`;
    }
    return `SplitTestID = '${escapedTestId}' AND SubjectKey = '${escapedKey}'`;
  }

  private selectPreferredExistingAssignment(
    matches: readonly MJSplitTestAssignmentEntity[],
    subjectKey: string,
    visitorId: string | undefined,
  ): MJSplitTestAssignmentEntity | null {
    if (matches.length === 0) {
      return null;
    }
    const normalizedKey = this.normalizeSubjectMapKey(subjectKey);
    const exactMatch = matches.find((a) => this.normalizeSubjectMapKey(a.SubjectKey) === normalizedKey);
    if (exactMatch) {
      return exactMatch;
    }
    if (visitorId) {
      const promotedMatch = matches.find(
        (a) => a.PromotedFromVisitorID != null && UUIDsEqual(a.PromotedFromVisitorID, visitorId),
      );
      if (promotedMatch) {
        return promotedMatch;
      }
      const visitorMatch = matches.find((a) => a.VisitorID != null && UUIDsEqual(a.VisitorID, visitorId));
      if (visitorMatch) {
        return visitorMatch;
      }
    }
    return matches[0];
  }

  private async handleExistingAssignment(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    existing: MJSplitTestAssignmentEntity,
    ctx: AssignContext,
    input: AssignSubjectInput,
    requestedSubjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<AssignSubjectResult> {
    const existingVariant = ctx.VariantsById.Get(existing.SplitTestVariantID);
    if (!existingVariant) {
      throw new Error(`Existing assignment '${existing.ID}' references missing variant '${existing.SplitTestVariantID}'.`);
    }
    // Never leak a promoted principal's EntityID/RecordID back to an anonymous Visitor caller.
    const responseSubjectKey =
      input.Subject.SubjectKind === 'Visitor' && existing.SubjectKind !== 'Visitor'
        ? requestedSubjectKey
        : existing.SubjectKey;
    const carryoverAttempted = Boolean(input.CarryoverToken?.trim());
    if (!ctx.LifecyclePolicy.IsActive && ctx.LifecyclePolicy.EffectiveVariant) {
      const keepHoldout = existingVariant.IsHoldout && !ctx.LifecyclePolicy.ReleaseHoldoutToEffectiveVariant;
      const effectiveVariant = keepHoldout ? existingVariant : ctx.LifecyclePolicy.EffectiveVariant;
      return this.buildAssignResult(splitTest, existing, effectiveVariant, ctx.Group, {
        WasExisting: true,
        WasPromoted: false,
        LifecycleOverridden: !keepHoldout,
        PersistedVariant: existingVariant,
        AllowCarryoverToken: ctx.LifecyclePolicy.AllowCarryoverToken,
        CarryoverTokenStatus: carryoverAttempted ? 'IgnoredLifecycle' : 'NotProvided',
        SubjectKeyOverride: responseSubjectKey,
        Options: options,
      });
    }
    const visitorIdToMerge = this.resolveVisitorIdForPromotion(input);
    const wasMerged = visitorIdToMerge
      ? await this.mergeOrphanedVisitorAssignmentIfPresent(md, rv, splitTest.ID, existing, visitorIdToMerge, options)
      : false;
    if (input.RecordExposureImmediately && !existingVariant.IsHoldout) {
      await this.RecordExposure(
        { AssignmentID: existing.ID, Channel: input.ExposureChannel, IsMachineEvent: input.IsMachineEvent },
        options,
      );
    }
    return this.buildAssignResult(splitTest, existing, existingVariant, ctx.Group, {
      WasExisting: true,
      WasPromoted: wasMerged,
      LifecycleOverridden: false,
      PersistedVariant: existingVariant,
      AllowCarryoverToken: ctx.LifecyclePolicy.AllowCarryoverToken,
      CarryoverTokenStatus: carryoverAttempted ? 'IgnoredSticky' : 'NotProvided',
      SubjectKeyOverride: responseSubjectKey,
      Options: options,
    });
  }

  private resolveVisitorIdForPromotion(input: AssignSubjectInput): string | null {
    if (input.Subject.SubjectKind === 'Visitor') {
      return null;
    }
    const candidate = input.AnonymousVisitorID ?? input.Subject.VisitorID ?? null;
    return candidate && candidate.trim().length > 0 ? candidate.trim() : null;
  }

  private async mergeOrphanedVisitorAssignmentIfPresent(
    md: IMetadataProvider,
    rv: RunView,
    splitTestId: string,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorId: string,
    options: SplitTestExecutionOptions,
  ): Promise<boolean> {
    const visitorKey = FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: visitorId });
    const visitorAssignment = await this.findAssignmentBySubjectKey(rv, splitTestId, visitorKey, options);
    if (!visitorAssignment || UUIDsEqual(visitorAssignment.ID, existingPrincipal.ID)) {
      return false;
    }
    const result = await this.mergeVisitorIntoPrincipalAssignment(
      md,
      rv,
      existingPrincipal,
      visitorAssignment,
      visitorId,
      options,
      true,
    );
    return result.Outcome === 'Merged' || result.Outcome === 'AlreadyMerged' || result.Outcome === 'KeptAlias';
  }

  private async handleNonRunningNewSubject(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    ctx: AssignContext,
    subjectKey: string,
    effectiveVariant: MJSplitTestVariantEntity,
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<AssignSubjectResult> {
    const carryoverStatus = await this.resolveNonRunningCarryoverStatus(
      rv,
      splitTest,
      ctx,
      subjectKey,
      input,
      options,
    );
    return this.buildEphemeralLifecycleAssignResult(splitTest, subjectKey, effectiveVariant, carryoverStatus);
  }

  private async resolveNonRunningCarryoverStatus(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    ctx: AssignContext,
    subjectKey: string,
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<CarryoverTokenResolutionStatus> {
    if (input.CarryoverToken?.trim()) {
      return 'IgnoredLifecycle';
    }
    if (!splitTest.SplitTestGroupID) {
      return 'NotProvided';
    }
    const dbCarryover = await this.resolveDbGroupCarryover(
      rv,
      splitTest.SplitTestGroupID,
      ctx.Group,
      ctx.Variants,
      subjectKey,
      options,
    );
    return dbCarryover.Variant !== null ? 'IgnoredLifecycle' : 'NotProvided';
  }

  private async tryHandleVisitorPromotion(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    subjectKey: string,
    ctx: AssignContext,
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<AssignSubjectResult | null> {
    const visitorIdToPromote = this.resolveVisitorIdForPromotion(input);
    if (!visitorIdToPromote) {
      return null;
    }

    const promoted = await this.tryPromoteSingleVisitorAssignment(
      md,
      rv,
      splitTest.ID,
      visitorIdToPromote,
      input.Subject,
      subjectKey,
      options,
    );
    if (!promoted) {
      return null;
    }
    const promotedVariant = ctx.VariantsById.Get(promoted.Assignment.SplitTestVariantID);
    if (!promotedVariant) {
      throw new Error(
        `Promoted assignment '${promoted.Assignment.ID}' references missing variant '${promoted.Assignment.SplitTestVariantID}'.`,
      );
    }
    if (input.RecordExposureImmediately && !promotedVariant.IsHoldout) {
      await this.RecordExposure(
        { AssignmentID: promoted.Assignment.ID, Channel: input.ExposureChannel, IsMachineEvent: input.IsMachineEvent },
        options,
      );
    }
    const carryoverAttempted = Boolean(input.CarryoverToken?.trim());
    return this.buildAssignResult(splitTest, promoted.Assignment, promotedVariant, ctx.Group, {
      WasExisting: promoted.WasExisting,
      WasPromoted: promoted.WasPromoted,
      LifecycleOverridden: false,
      PersistedVariant: promotedVariant,
      AllowCarryoverToken: ctx.LifecyclePolicy.AllowCarryoverToken,
      CarryoverTokenStatus: carryoverAttempted ? 'IgnoredSticky' : 'NotProvided',
      Options: options,
    });
  }

  private async createAndPersistFreshAssignment(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    subjectKey: string,
    ctx: AssignContext,
    input: AssignSubjectInput,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<AssignSubjectResult> {
    const carryover = await this.resolveGroupCarryover(rv, splitTest, ctx.Group, ctx.Variants, subjectKey, input, options);
    const chosen = carryover.Variant
      ? { Variant: carryover.Variant, AssignmentSource: 'Group Carryover' as const }
      : await this.selectFreshVariant(rv, splitTest, ctx.Variants, subjectKey, options);

    const shouldEmitImmediateExposure =
      !chosen.Variant.IsHoldout && input.RecordExposureImmediately && !input.IsMachineEvent;

    const persisted = await this.withOwnedTransactionProvider(md, async (txMd, txRv) => {
      const txOptions: SplitTestExecutionOptions = { ...options, Provider: txMd };
      const assignment = await this.buildNewAssignmentEntity(
        txMd,
        splitTest,
        chosen.Variant.ID,
        chosen.Variant.IsHoldout,
        chosen.AssignmentSource,
        subjectKey,
        input,
        now,
        txOptions,
      );

      const persistBlock = async (
        isNestedTx: boolean,
        inTransaction: boolean,
      ): Promise<{
        Assignment: MJSplitTestAssignmentEntity;
        Variant: MJSplitTestVariantEntity;
        WasExisting: boolean;
        PostCommitPrivacyCheck: (() => Promise<void>) | null;
      }> => {
        const savedResult = await this.saveAssignmentOrRecoverRace(
          txMd,
          txRv,
          splitTest,
          assignment,
          chosen.Variant,
          ctx.VariantsById,
          subjectKey,
          input,
          txOptions,
        );
        let postCommitPrivacyCheck: (() => Promise<void>) | null = null;
        if (!savedResult.WasExisting && !savedResult.Variant.IsHoldout && input.RecordExposureImmediately && !input.IsMachineEvent) {
          postCommitPrivacyCheck = await this.emitExposureEngagementEvent(
            txMd,
            txRv,
            savedResult.Assignment,
            input.ExposureChannel ?? 'Web',
            now,
            undefined,
            txOptions,
            false,
            isNestedTx,
            inTransaction,
          );
        }
        return { ...savedResult, PostCommitPrivacyCheck: postCommitPrivacyCheck };
      };

      if (shouldEmitImmediateExposure) {
        const txProvider = this.requireAtomicExposureTransactionProvider(txMd, txOptions);
        const scope = await txProvider.BeginEntityTransaction();
        let txResult: {
          Assignment: MJSplitTestAssignmentEntity;
          Variant: MJSplitTestVariantEntity;
          WasExisting: boolean;
          PostCommitPrivacyCheck: (() => Promise<void>) | null;
        };
        try {
          txResult = await persistBlock(scope.IsNested, true);
          await scope.Commit();
        } catch (err) {
          try {
            await scope.Rollback();
          } catch (rollbackErr) {
            LogError(
              `SplitTestEngine.AssignSubject rollback failed: ${
                rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
              }`,
            );
          }
          throw err;
        }
        if (txResult.PostCommitPrivacyCheck && !scope.IsNested) {
          await txResult.PostCommitPrivacyCheck();
        }
        return txResult;
      }
      const callerInTx = this.isCallerOwnedTransaction(txMd);
      return persistBlock(callerInTx, callerInTx);
    });

    return this.buildAssignResult(splitTest, persisted.Assignment, persisted.Variant, ctx.Group, {
      WasExisting: persisted.WasExisting,
      WasPromoted: false,
      LifecycleOverridden: false,
      PersistedVariant: persisted.Variant,
      AllowCarryoverToken: ctx.LifecyclePolicy.AllowCarryoverToken,
      CarryoverTokenStatus: carryover.Status,
      Options: options,
    });
  }

  private async buildNewAssignmentEntity(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    variantId: string,
    isHoldout: boolean,
    assignmentSource: MJSplitTestAssignmentEntity['AssignmentSource'],
    subjectKey: string,
    input: AssignSubjectInput,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity> {
    const assignment = await md.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      options.ContextUser,
    );
    assignment.NewRecord();
    assignment.SplitTestID = splitTest.ID;
    assignment.SplitTestVariantID = variantId;
    assignment.SplitTestGroupID = splitTest.SplitTestGroupID ?? null;
    assignment.SubjectKind = input.Subject.SubjectKind;
    assignment.EntityID = input.Subject.EntityID ?? null;
    assignment.RecordID = input.Subject.RecordID ?? null;
    assignment.VisitorID = input.Subject.VisitorID ?? null;
    assignment.SubjectKey = subjectKey;
    assignment.AssignmentSource = assignmentSource;
    assignment.PromotedFromVisitorID = null;
    assignment.AssignedAt = now;
    assignment.FirstExposedAt = null;
    assignment.LastExposedAt = null;
    assignment.ExposureCount = 0;
    if (input.RecordExposureImmediately && !input.IsMachineEvent && !isHoldout) {
      assignment.FirstExposedAt = now;
      assignment.LastExposedAt = now;
      assignment.ExposureCount = 1;
    }
    return assignment;
  }

  private buildSkippedExposureResult(
    assignment: MJSplitTestAssignmentEntity,
    splitTestStatus: MJSplitTestEntity['Status'],
    skipReason: RecordExposureSkipReason,
  ): RecordExposureResult {
    return {
      Recorded: false,
      SkippedAsMachineEvent: skipReason === 'MachineEvent',
      SkipReason: skipReason,
      SplitTestStatus: splitTestStatus,
      AssignmentID: assignment.ID,
      SplitTestID: assignment.SplitTestID,
      SplitTestVariantID: assignment.SplitTestVariantID,
      ExposureCount: assignment.ExposureCount ?? 0,
      FirstExposedAt: assignment.FirstExposedAt ?? null,
      LastExposedAt: assignment.LastExposedAt ?? null,
    };
  }

  private async recordSkippedMachineExposure(
    md: IMetadataProvider,
    assignment: MJSplitTestAssignmentEntity,
    splitTestStatus: MJSplitTestEntity['Status'],
    input: RecordExposureInput,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<RecordExposureResult> {
    if (input.EmitEngagementEvent !== false) {
      await this.withOwnedTransactionProvider(md, async (txMd, txRv) => {
        const txOptions: SplitTestExecutionOptions = { ...options, Provider: txMd };
        const inOuterTx = this.isCallerOwnedTransaction(txMd);
        if (!inOuterTx && assignment.VisitorID?.trim() && this.isTransactionalProvider(txMd)) {
          const scope = await txMd.BeginEntityTransaction();
          let postCommitPrivacyCheck: (() => Promise<void>) | null = null;
          try {
            postCommitPrivacyCheck = await this.emitExposureEngagementEvent(
              txMd,
              txRv,
              assignment,
              input.Channel ?? 'Web',
              now,
              input.Properties,
              txOptions,
              true,
              scope.IsNested,
              true,
            );
            await scope.Commit();
          } catch (err) {
            try {
              await scope.Rollback();
            } catch (rollbackErr) {
              LogError(
                `SplitTestEngine.RecordExposure machine-event rollback failed: ${
                  rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                }`,
              );
            }
            throw err;
          }
          if (postCommitPrivacyCheck && !scope.IsNested) {
            await postCommitPrivacyCheck();
          }
          return;
        }
        const postCommitPrivacyCheck = await this.emitExposureEngagementEvent(
          txMd,
          txRv,
          assignment,
          input.Channel ?? 'Web',
          now,
          input.Properties,
          txOptions,
          true,
          inOuterTx,
          inOuterTx,
        );
        if (postCommitPrivacyCheck && !inOuterTx) {
          await postCommitPrivacyCheck();
        }
      });
    }
    return this.buildSkippedExposureResult(assignment, splitTestStatus, 'MachineEvent');
  }

  private async loadVisitorAssignmentsForPromotion(
    rv: RunView,
    visitorSubjectKey: string,
    splitTestId: string | undefined,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity[]> {
    const testClause = splitTestId ? ` AND SplitTestID = '${EscapeSQLString(splitTestId)}'` : '';
    const res = await rv.RunView<MJSplitTestAssignmentEntity>(
      {
        EntityName: 'MJ: Split Test Assignments',
        ExtraFilter: `SubjectKey = '${EscapeSQLString(visitorSubjectKey)}'${testClause}`,
        IgnoreMaxRows: true,
        ResultType: 'entity_object',
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to load visitor assignments: ${res.ErrorMessage}`);
    }
    return res.Results;
  }

  private captureVisitorExposureMetrics(assignment: MJSplitTestAssignmentEntity): VisitorExposureMetrics {
    return {
      SplitTestVariantID: assignment.SplitTestVariantID,
      ExposureCount: assignment.ExposureCount ?? 0,
      FirstExposedAt: assignment.FirstExposedAt,
      LastExposedAt: assignment.LastExposedAt,
    };
  }

  private applyVisitorMetricsToPrincipal(
    principal: MJSplitTestAssignmentEntity,
    visitorMetrics: VisitorExposureMetrics,
  ): void {
    if (!UUIDsEqual(principal.SplitTestVariantID, visitorMetrics.SplitTestVariantID)) {
      return;
    }
    principal.ExposureCount = (principal.ExposureCount ?? 0) + (visitorMetrics.ExposureCount ?? 0);
    if (
      visitorMetrics.FirstExposedAt &&
      (!principal.FirstExposedAt ||
        new Date(visitorMetrics.FirstExposedAt).getTime() < new Date(principal.FirstExposedAt).getTime())
    ) {
      principal.FirstExposedAt = visitorMetrics.FirstExposedAt;
    }
    if (
      visitorMetrics.LastExposedAt &&
      (!principal.LastExposedAt ||
        new Date(visitorMetrics.LastExposedAt).getTime() > new Date(principal.LastExposedAt).getTime())
    ) {
      principal.LastExposedAt = visitorMetrics.LastExposedAt;
    }
  }

  private applyVisitorFieldsToPrincipal(
    principal: MJSplitTestAssignmentEntity,
    visitorMetrics: VisitorExposureMetrics,
    visitorId: string,
    includeVisitorLinks: boolean,
  ): void {
    if (includeVisitorLinks) {
      if (!principal.PromotedFromVisitorID) {
        principal.PromotedFromVisitorID = visitorId;
      }
      if (!principal.VisitorID) {
        principal.VisitorID = visitorId;
      }
    }
    this.applyVisitorMetricsToPrincipal(principal, visitorMetrics);
  }

  private resetVisitorAliasFields(
    visitorAssignment: MJSplitTestAssignmentEntity,
    visitorId: string,
    visitorKey: string,
    targetVariantId: string,
  ): void {
    visitorAssignment.SubjectKind = 'Visitor';
    visitorAssignment.EntityID = null;
    visitorAssignment.RecordID = null;
    visitorAssignment.VisitorID = visitorId;
    visitorAssignment.SubjectKey = visitorKey;
    visitorAssignment.PromotedFromVisitorID = null;
    visitorAssignment.SplitTestVariantID = targetVariantId;
    visitorAssignment.ExposureCount = 0;
    visitorAssignment.FirstExposedAt = null;
    visitorAssignment.LastExposedAt = null;
  }

  private syncPrincipalEntityFields(
    target: MJSplitTestAssignmentEntity,
    source: MJSplitTestAssignmentEntity,
  ): void {
    target.PromotedFromVisitorID = source.PromotedFromVisitorID;
    target.VisitorID = source.VisitorID;
    target.ExposureCount = source.ExposureCount;
    target.FirstExposedAt = source.FirstExposedAt;
    target.LastExposedAt = source.LastExposedAt;
  }

  private async mergeVisitorIntoPrincipalAssignment(
    md: IMetadataProvider,
    rv: RunView,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorAssignment: MJSplitTestAssignmentEntity,
    visitorId: string,
    options: SplitTestExecutionOptions,
    failOpen: boolean,
  ): Promise<{ AssignmentID: string; Outcome: MergeVisitorOutcome }> {
    const hasDifferentPromotedVisitor =
      existingPrincipal.PromotedFromVisitorID != null &&
      !UUIDsEqual(existingPrincipal.PromotedFromVisitorID, visitorId);
    if (hasDifferentPromotedVisitor) {
      return this.keepSecondaryVisitorAssignmentAligned(
        md,
        rv,
        existingPrincipal,
        visitorAssignment,
        visitorId,
        options,
        failOpen,
      );
    }
    return this.mergeAndDeleteVisitorAssignment(
      md,
      rv,
      existingPrincipal,
      visitorAssignment,
      visitorId,
      options,
      failOpen,
    );
  }

  private async executeMergeAndDeleteTx(
    md: IMetadataProvider,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorRowId: string,
    visitorId: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Principal: MJSplitTestAssignmentEntity; SwitchToAlias: boolean; AlreadyDeleted: boolean }> {
    // Lock both assignments in deterministic sorted UUID order before reading so a concurrent
    // RecordExposure on the visitor assignment either commits before metrics are captured or
    // cleanly observes the deletion after this transaction commits (M1).
    await this.acquireAssignmentAdvisoryLocks(md, [existingPrincipal.ID, visitorRowId], options);
    const freshPrincipal = await this.reloadAssignmentForExposure(md, existingPrincipal, options);
    if (
      freshPrincipal.PromotedFromVisitorID != null &&
      !UUIDsEqual(freshPrincipal.PromotedFromVisitorID, visitorId)
    ) {
      return { Principal: freshPrincipal, SwitchToAlias: true, AlreadyDeleted: false };
    }
    const freshVisitor = await this.reloadAssignmentById(md, visitorRowId, options);
    if (!freshVisitor) {
      return { Principal: freshPrincipal, SwitchToAlias: false, AlreadyDeleted: true };
    }
    // Capture metrics before Delete() because BaseEntity.Delete() calls NewRecord() and resets fields.
    const metrics = this.captureVisitorExposureMetrics(freshVisitor);
    const deleted = await freshVisitor.Delete();
    if (!deleted) {
      throw new Error(
        `Failed to delete merged visitor assignment '${visitorRowId}': ${freshVisitor.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
    this.applyVisitorFieldsToPrincipal(freshPrincipal, metrics, visitorId, true);
    await this.saveEntityOrThrow(freshPrincipal, 'MJ: Split Test Assignments', this.createLockProtectedSaveOptions());
    return { Principal: freshPrincipal, SwitchToAlias: false, AlreadyDeleted: false };
  }

  private async mergeAndDeleteVisitorAssignment(
    md: IMetadataProvider,
    rv: RunView,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorAssignment: MJSplitTestAssignmentEntity,
    visitorId: string,
    options: SplitTestExecutionOptions,
    failOpen: boolean,
  ): Promise<{ AssignmentID: string; Outcome: MergeVisitorOutcome }> {
    const visitorKey = FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: visitorId });
    const visitorRowId = visitorAssignment.ID;
    try {
      const txResult = await this.withOwnedTransactionProvider(md, async (txMd) => {
        const txProvider = this.asTransactionalProvider(txMd);
        return RunInEntityTransaction(txProvider, () =>
          this.executeMergeAndDeleteTx(txMd, existingPrincipal, visitorRowId, visitorId, { ...options, Provider: txMd }),
        );
      });
      if (txResult.AlreadyDeleted) {
        const refreshedPrincipal = await this.reloadAssignmentForExposure(md, existingPrincipal, options);
        this.syncPrincipalEntityFields(existingPrincipal, refreshedPrincipal);
        return { AssignmentID: existingPrincipal.ID, Outcome: 'AlreadyMerged' };
      }
      this.syncPrincipalEntityFields(existingPrincipal, txResult.Principal);
      if (txResult.SwitchToAlias) {
        return this.keepSecondaryVisitorAssignmentAligned(
          md,
          rv,
          existingPrincipal,
          visitorAssignment,
          visitorId,
          options,
          failOpen,
        );
      }
      return { AssignmentID: existingPrincipal.ID, Outcome: 'Merged' };
    } catch (error) {
      return this.recoverFailedVisitorMerge(
        md,
        rv,
        existingPrincipal,
        visitorRowId,
        visitorKey,
        error instanceof Error ? error : new Error(String(error)),
        options,
        failOpen,
      );
    }
  }

  private async executeSecondaryVisitorAlignmentTx(
    md: IMetadataProvider,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorRowId: string,
    visitorId: string,
    visitorKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Principal: MJSplitTestAssignmentEntity; Changed: boolean } | null> {
    // Acquire BOTH assignment advisory locks in deterministic sorted UUID order before reading
    // so a concurrent RecordExposure cannot race between reading and zeroing the alias row.
    await this.acquireAssignmentAdvisoryLocks(md, [existingPrincipal.ID, visitorRowId], options);
    const freshPrincipal = await this.reloadAssignmentForExposure(md, existingPrincipal, options);
    const freshVisitor = await this.reloadAssignmentById(md, visitorRowId, options);
    if (!freshVisitor) {
      return null;
    }
    const metrics = this.captureVisitorExposureMetrics(freshVisitor);
    const freshSameVariant = UUIDsEqual(freshPrincipal.SplitTestVariantID, metrics.SplitTestVariantID);
    const freshHasExposures =
      metrics.ExposureCount > 0 || metrics.FirstExposedAt != null || metrics.LastExposedAt != null;
    if (freshSameVariant && !freshHasExposures) {
      return { Principal: freshPrincipal, Changed: false };
    }

    const lockedSaveOpts = this.createLockProtectedSaveOptions();
    this.resetVisitorAliasFields(freshVisitor, visitorId, visitorKey, freshPrincipal.SplitTestVariantID);
    await this.saveEntityOrThrow(freshVisitor, 'MJ: Split Test Assignments', lockedSaveOpts);

    if (freshSameVariant && freshHasExposures) {
      this.applyVisitorMetricsToPrincipal(freshPrincipal, metrics);
      await this.saveEntityOrThrow(freshPrincipal, 'MJ: Split Test Assignments', lockedSaveOpts);
    }
    return { Principal: freshPrincipal, Changed: true };
  }

  private async keepSecondaryVisitorAssignmentAligned(
    md: IMetadataProvider,
    rv: RunView,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorAssignment: MJSplitTestAssignmentEntity,
    visitorId: string,
    options: SplitTestExecutionOptions,
    failOpen: boolean,
  ): Promise<{ AssignmentID: string; Outcome: MergeVisitorOutcome }> {
    const visitorKey = FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: visitorId });
    const visitorRowId = visitorAssignment.ID;
    try {
      const committedPrincipal = await this.withOwnedTransactionProvider(md, async (txMd) => {
        const txProvider = this.asTransactionalProvider(txMd);
        return RunInEntityTransaction(txProvider, () =>
          this.executeSecondaryVisitorAlignmentTx(
            txMd,
            existingPrincipal,
            visitorRowId,
            visitorId,
            visitorKey,
            { ...options, Provider: txMd },
          ),
        );
      });

      if (!committedPrincipal) {
        const refreshedPrincipal = await this.reloadAssignmentForExposure(md, existingPrincipal, options);
        this.syncPrincipalEntityFields(existingPrincipal, refreshedPrincipal);
        return { AssignmentID: existingPrincipal.ID, Outcome: 'AlreadyMerged' };
      }
      this.syncPrincipalEntityFields(existingPrincipal, committedPrincipal.Principal);
      return {
        AssignmentID: existingPrincipal.ID,
        Outcome: committedPrincipal.Changed ? 'KeptAlias' : 'AlreadyAligned',
      };
    } catch (error) {
      return this.recoverFailedVisitorMerge(
        md,
        rv,
        existingPrincipal,
        visitorRowId,
        visitorKey,
        error instanceof Error ? error : new Error(String(error)),
        options,
        failOpen,
      );
    }
  }

  private async recoverFailedVisitorMerge(
    md: IMetadataProvider,
    rv: RunView,
    existingPrincipal: MJSplitTestAssignmentEntity,
    visitorRowId: string,
    visitorKey: string,
    error: Error,
    options: SplitTestExecutionOptions,
    failOpen: boolean,
  ): Promise<{ AssignmentID: string; Outcome: MergeVisitorOutcome }> {
    let remainingVisitor: MJSplitTestAssignmentEntity | null = null;
    let lookupSucceeded = false;
    try {
      remainingVisitor = await this.findAssignmentBySubjectKey(
        rv,
        existingPrincipal.SplitTestID,
        visitorKey,
        options,
        true,
      );
      lookupSucceeded = true;
    } catch (lookupError) {
      if (!failOpen) {
        throw error instanceof Error ? error : new Error(String(error));
      }
      LogError(
        `SplitTestEngine: failed to verify visitor assignment '${visitorRowId}' after merge error: ${lookupError instanceof Error ? lookupError.message : String(lookupError)}`,
      );
    }
    if (lookupSucceeded && !remainingVisitor) {
      const refreshedPrincipal = await this.reloadAssignmentForExposure(md, existingPrincipal, options);
      this.syncPrincipalEntityFields(existingPrincipal, refreshedPrincipal);
      return { AssignmentID: existingPrincipal.ID, Outcome: 'AlreadyMerged' };
    }

    const message = error instanceof Error ? error.message : String(error);
    LogError(
      `SplitTestEngine: failed to merge visitor assignment '${visitorRowId}' into principal '${existingPrincipal.ID}' on split test '${existingPrincipal.SplitTestID}': ${message}`,
    );
    if (failOpen) {
      return { AssignmentID: existingPrincipal.ID, Outcome: 'SkippedOnFailure' };
    }
    throw error instanceof Error ? error : new Error(message);
  }

  private isMutatingMergeOutcome(outcome: MergeVisitorOutcome): boolean {
    return outcome === 'Merged' || outcome === 'KeptAlias';
  }

  private async promoteVisitorAssignmentInPlace(
    md: IMetadataProvider,
    rv: RunView,
    visitorAssignment: MJSplitTestAssignmentEntity,
    targetSubjectKind: Exclude<MJSplitTestAssignmentEntity['SubjectKind'], 'Visitor'>,
    normalizedTarget: AssignSubjectInput['Subject'],
    visitorId: string,
    principalSubjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Assignment: MJSplitTestAssignmentEntity; Merged: boolean; MergeOutcome?: MergeVisitorOutcome }> {
    visitorAssignment.SubjectKind = targetSubjectKind;
    visitorAssignment.EntityID = normalizedTarget.EntityID ?? null;
    visitorAssignment.RecordID = normalizedTarget.RecordID ?? null;
    visitorAssignment.VisitorID = visitorId;
    visitorAssignment.SubjectKey = principalSubjectKey;
    visitorAssignment.PromotedFromVisitorID = visitorId;
    return this.savePromotedAssignmentOrRecoverRace(
      md,
      rv,
      visitorAssignment,
      visitorAssignment.SplitTestID,
      principalSubjectKey,
      visitorId,
      options,
      false,
    );
  }

  private async savePromotedAssignmentOrRecoverRace(
    md: IMetadataProvider,
    rv: RunView,
    visitorAssignment: MJSplitTestAssignmentEntity,
    splitTestId: string,
    principalSubjectKey: string,
    visitorId: string,
    options: SplitTestExecutionOptions,
    failOpen: boolean,
  ): Promise<{ Assignment: MJSplitTestAssignmentEntity; Merged: boolean; MergeOutcome?: MergeVisitorOutcome }> {
    const visitorRowId = visitorAssignment.ID;
    let saveError: Error | null = null;
    let saved = false;
    try {
      saved = await visitorAssignment.Save();
    } catch (error) {
      saveError = error instanceof Error ? error : new Error(String(error));
    }
    if (saved) {
      return { Assignment: visitorAssignment, Merged: false };
    }

    const winner = await this.findAssignmentBySubjectKey(rv, splitTestId, principalSubjectKey, options, true);
    if (winner) {
      let mergeOutcome: MergeVisitorOutcome = 'AlreadyMerged';
      if (!UUIDsEqual(winner.ID, visitorRowId)) {
        const mergeRes = await this.mergeVisitorIntoPrincipalAssignment(
          md,
          rv,
          winner,
          visitorAssignment,
          visitorId,
          options,
          failOpen,
        );
        mergeOutcome = mergeRes.Outcome;
      }
      const merged =
        mergeOutcome === 'Merged' || mergeOutcome === 'AlreadyMerged' || mergeOutcome === 'KeptAlias';
      return { Assignment: winner, Merged: merged, MergeOutcome: mergeOutcome };
    }

    if (saveError instanceof Error) {
      throw saveError;
    }
    throw new Error(
      `Failed to save MJ: Split Test Assignments: ${visitorAssignment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }

  private async saveAssignmentOrRecoverRace(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    assignment: MJSplitTestAssignmentEntity,
    chosenVariant: MJSplitTestVariantEntity,
    variantsById: UUIDMap<MJSplitTestVariantEntity>,
    subjectKey: string,
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<{
    Assignment: MJSplitTestAssignmentEntity;
    Variant: MJSplitTestVariantEntity;
    WasExisting: boolean;
  }> {
    let saveError: Error | null = null;
    let saved = false;
    const callerInTx = this.isCallerOwnedTransaction(md);
    try {
      if (callerInTx) {
        // Inside an active caller-owned transaction (e.g. RecordExposureImmediately or caller tx),
        // isolate the save inside a nested savepoint so a PostgreSQL unique-constraint violation on
        // a concurrent Assign race rolls back only the savepoint and keeps the outer transaction alive.
        saved = await RunInEntityTransaction(this.asTransactionalProvider(md), async () => {
          const ok = await assignment.Save();
          if (!ok) {
            throw new Error(assignment.LatestResult?.CompleteMessage ?? 'assignment save returned false');
          }
          return true;
        });
      } else {
        saved = await assignment.Save();
      }
    } catch (error) {
      saveError = error instanceof Error ? error : new Error(String(error));
    }

    if (saved) {
      return {
        Assignment: assignment,
        Variant: chosenVariant,
        WasExisting: false,
      };
    }

    // Check whether a concurrent Assign won the (SplitTestID, SubjectKey) unique constraint race.
    const winner = await this.findAssignmentBySubjectKey(rv, splitTest.ID, subjectKey, options);
    if (winner) {
      const winnerVariant = variantsById.Get(winner.SplitTestVariantID);
      if (!winnerVariant) {
        throw new Error(`Existing assignment '${winner.ID}' references missing variant '${winner.SplitTestVariantID}'.`);
      }
      if (input.RecordExposureImmediately && !winnerVariant.IsHoldout) {
        await this.RecordExposure(
          {
            AssignmentID: winner.ID,
            Channel: input.ExposureChannel,
            IsMachineEvent: input.IsMachineEvent,
          },
          options,
        );
      }
      return {
        Assignment: winner,
        Variant: winnerVariant,
        WasExisting: true,
      };
    }

    if (saveError instanceof Error) {
      throw saveError;
    }
    throw new Error(
      `Failed to save MJ: Split Test Assignments: ${assignment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
  }

  private async tryPromoteSingleVisitorAssignment(
    md: IMetadataProvider,
    rv: RunView,
    splitTestId: string,
    visitorId: string,
    subject: AssignSubjectInput['Subject'],
    targetSubjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Assignment: MJSplitTestAssignmentEntity; WasExisting: boolean; WasPromoted: boolean } | null> {
    const normalizedSubject = this.normalizeSubjectRef(md, subject);
    const canonicalTargetKey = FormatCanonicalSubjectKey(normalizedSubject) || targetSubjectKey;
    const visitorKey = FormatCanonicalSubjectKey({ SubjectKind: 'Visitor', VisitorID: visitorId });
    const visitorAssignment = await this.findAssignmentBySubjectKey(rv, splitTestId, visitorKey, options);
    if (!visitorAssignment) {
      return null;
    }
    const visitorRowId = visitorAssignment.ID;
    visitorAssignment.SubjectKind = normalizedSubject.SubjectKind;
    visitorAssignment.EntityID = normalizedSubject.EntityID ?? null;
    visitorAssignment.RecordID = normalizedSubject.RecordID ?? null;
    visitorAssignment.VisitorID = visitorId;
    visitorAssignment.SubjectKey = canonicalTargetKey;
    visitorAssignment.PromotedFromVisitorID = visitorId;
    const outcome = await this.savePromotedAssignmentOrRecoverRace(
      md,
      rv,
      visitorAssignment,
      splitTestId,
      canonicalTargetKey,
      visitorId,
      options,
      true,
    );
    const wonRace = !UUIDsEqual(outcome.Assignment.ID, visitorRowId);
    return {
      Assignment: outcome.Assignment,
      WasExisting: wonRace,
      WasPromoted: wonRace ? outcome.Merged : true,
    };
  }

  private async resolveGroupCarryover(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    group: MJSplitTestGroupEntity | null,
    variants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): Promise<{ Variant: MJSplitTestVariantEntity | null; Status: CarryoverTokenResolutionStatus }> {
    const rawToken = input.CarryoverToken?.trim() || null;
    if (rawToken) {
      return this.resolveTokenCarryover(rawToken, splitTest, group, variants, input, options);
    }
    if (!splitTest.SplitTestGroupID) {
      return { Variant: null, Status: 'NotProvided' };
    }
    return this.resolveDbGroupCarryover(rv, splitTest.SplitTestGroupID, group, variants, subjectKey, options);
  }

  private resolveTokenCarryover(
    rawToken: string,
    splitTest: MJSplitTestEntity,
    group: MJSplitTestGroupEntity | null,
    variants: readonly MJSplitTestVariantEntity[],
    input: AssignSubjectInput,
    options: SplitTestExecutionOptions,
  ): { Variant: MJSplitTestVariantEntity | null; Status: CarryoverTokenResolutionStatus } {
    const verified = VerifyCarryoverToken(rawToken, {
      Secret: options.CarryoverSecret,
      NowMs: options.Now?.getTime(),
    });
    if (!verified.Valid) {
      const status: CarryoverTokenResolutionStatus =
        verified.ErrorCode === 'EXPIRED_TOKEN' ? 'Expired' : 'InvalidSignature';
      if (input.ThrowOnInvalidCarryoverToken) {
        throw new Error(`Invalid carryover token (${verified.ErrorCode}): ${verified.ErrorMessage}`);
      }
      return { Variant: null, Status: status };
    }

    const matchesGroup =
      splitTest.SplitTestGroupID != null &&
      (UUIDsEqual(verified.GroupID ?? '', splitTest.SplitTestGroupID) ||
        (group != null && group.CohesionKey.toLowerCase() === (verified.GroupID ?? '').toLowerCase()));
    if (!matchesGroup) {
      return { Variant: null, Status: 'GroupMismatch' };
    }

    const matchedVariant = this.findCarryoverTargetVariant(variants, verified.VariantKey ?? '');
    if (matchedVariant) {
      return { Variant: matchedVariant, Status: 'Applied' };
    }
    return { Variant: this.applyMissingVariantFallback(group, variants), Status: 'VariantFallback' };
  }

  private async resolveDbGroupCarryover(
    rv: RunView,
    groupId: string,
    group: MJSplitTestGroupEntity | null,
    variants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Variant: MJSplitTestVariantEntity | null; Status: CarryoverTokenResolutionStatus }> {
    const priorVariantKey = await this.loadPriorGroupVariantKey(rv, groupId, subjectKey, options);
    if (!priorVariantKey) {
      return { Variant: null, Status: 'NotProvided' };
    }
    const carried = this.findCarryoverTargetVariant(variants, priorVariantKey);
    if (carried) {
      return { Variant: carried, Status: 'Applied' };
    }
    const fallback = this.applyMissingVariantFallback(group, variants);
    return { Variant: fallback, Status: fallback ? 'VariantFallback' : 'NotProvided' };
  }

  private async loadPriorGroupVariantKey(
    rv: RunView,
    groupId: string,
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<string | null> {
    // O(1) cross-channel carryover lookup by denormalized SplitTestGroupID + SubjectKey
    const groupRes = await rv.RunView<{ SplitTestVariantID: string }>(
      {
        EntityName: 'MJ: Split Test Assignments',
        ExtraFilter: `SplitTestGroupID = '${EscapeSQLString(groupId)}' AND SubjectKey = '${EscapeSQLString(subjectKey)}'`,
        OrderBy: 'AssignedAt ASC',
        MaxRows: 1,
        Fields: ['SplitTestVariantID'],
        ResultType: 'simple',
      },
      options.ContextUser,
    );
    if (!groupRes.Success) {
      throw new Error(`Failed to query group carryover assignments for group '${groupId}': ${groupRes.ErrorMessage}`);
    }
    const priorAssignment = groupRes.Results[0];
    if (!priorAssignment) {
      return null;
    }

    const priorVariantRes = await rv.RunView<{ VariantKey: string }>(
      {
        EntityName: 'MJ: Split Test Variants',
        ExtraFilter: `ID = '${EscapeSQLString(priorAssignment.SplitTestVariantID)}'`,
        MaxRows: 1,
        Fields: ['VariantKey'],
        ResultType: 'simple',
      },
      options.ContextUser,
    );
    if (!priorVariantRes.Success) {
      throw new Error(
        `Failed to load prior carryover variant '${priorAssignment.SplitTestVariantID}': ${priorVariantRes.ErrorMessage}`,
      );
    }
    return priorVariantRes.Results[0]?.VariantKey ?? null;
  }

  /** Matches a carried-over variant key; eliminated/dropped arms are treated as missing. */
  private findCarryoverTargetVariant(
    variants: readonly MJSplitTestVariantEntity[],
    variantKey: string,
  ): MJSplitTestVariantEntity | undefined {
    const key = variantKey.toLowerCase();
    return variants.find((v) => v.VariantKey.toLowerCase() === key && !IsVariantEliminated(v.Configuration));
  }

  private applyMissingVariantFallback(
    group: MJSplitTestGroupEntity | null,
    variants: readonly MJSplitTestVariantEntity[],
  ): MJSplitTestVariantEntity | null {
    const policy = this.parseGroupConfig(group)?.MissingVariantFallback ?? 'reassign';
    if (policy !== 'control') {
      return null;
    }
    // Only arms that still receive new traffic are eligible: a dropped/eliminated control is never
    // re-served via carryover. `null` falls through to fresh selection among the surviving arms.
    const eligible = this.filterSurvivingActiveVariants(variants);
    const control = eligible.find((v) => v.IsControl);
    if (control) {
      return control;
    }
    const hasConfiguredControl = variants.some((v) => v.IsControl && !v.IsHoldout);
    return hasConfiguredControl ? null : (eligible[0] ?? null);
  }

  private resolveControlVariant(variants: readonly MJSplitTestVariantEntity[]): MJSplitTestVariantEntity {
    return variants.find((v) => v.IsControl) ?? variants.find((v) => !v.IsHoldout) ?? variants[0];
  }

  private resolveLifecycleServingPolicy(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
  ): LifecycleServingPolicy {
    const status: MJSplitTestEntity['Status'] = splitTest.Status;
    const control = this.resolveControlVariant(variants);
    switch (status) {
      case 'Running':
        return {
          IsActive: true,
          EffectiveVariant: null,
          AllowCarryoverToken: true,
          ReleaseHoldoutToEffectiveVariant: false,
        };
      case 'Promoted': {
        const winner = splitTest.WinnerVariantID
          ? variants.find((v) => UUIDsEqual(v.ID, splitTest.WinnerVariantID ?? ''))
          : undefined;
        return {
          IsActive: false,
          EffectiveVariant: winner ?? control,
          AllowCarryoverToken: false,
          ReleaseHoldoutToEffectiveVariant: winner != null,
        };
      }
      case 'Completed': {
        const winner = splitTest.WinnerVariantID
          ? variants.find((v) => UUIDsEqual(v.ID, splitTest.WinnerVariantID ?? ''))
          : undefined;
        return {
          IsActive: false,
          EffectiveVariant: winner ?? control,
          AllowCarryoverToken: false,
          ReleaseHoldoutToEffectiveVariant: false,
        };
      }
      case 'Killed':
      case 'Paused':
      case 'Draft':
      case 'Scheduled':
        return {
          IsActive: false,
          EffectiveVariant: control,
          AllowCarryoverToken: false,
          ReleaseHoldoutToEffectiveVariant: false,
        };
      default:
        // Fail safe to control without persisting assignment/exposure if CodeGen adds a future status.
        return {
          IsActive: false,
          EffectiveVariant: control,
          AllowCarryoverToken: false,
          ReleaseHoldoutToEffectiveVariant: false,
        };
    }
  }

  private async selectFreshVariant(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<{ Variant: MJSplitTestVariantEntity; AssignmentSource: MJSplitTestAssignmentEntity['AssignmentSource'] }> {
    const lifecyclePolicy = this.resolveLifecycleServingPolicy(splitTest, variants);
    if (!lifecyclePolicy.IsActive && lifecyclePolicy.EffectiveVariant) {
      return { Variant: lifecyclePolicy.EffectiveVariant, AssignmentSource: 'Hash' };
    }

    if (
      splitTest.PartitionStrategy === 'Thompson Sampling' ||
      splitTest.PartitionStrategy === 'Upper Confidence Bound'
    ) {
      const holdoutVariant = this.pickHoldoutVariantIfSelected(splitTest, variants, subjectKey);
      if (holdoutVariant) {
        return { Variant: holdoutVariant, AssignmentSource: 'Hash' };
      }
      const banditVariant = await this.selectBanditVariantOnline(rv, splitTest, variants, subjectKey, options);
      return { Variant: banditVariant, AssignmentSource: 'Bandit' };
    }

    const salt = this.parseSplitTestConfig(splitTest)?.HashSalt ?? splitTest.Slug;
    const weightedCandidates = this.computeNormalizedHashCandidates(splitTest, variants);
    const picked = PickVariantByHash(salt, subjectKey, weightedCandidates);
    return { Variant: picked.Entity, AssignmentSource: 'Hash' };
  }

  private computeNormalizedHashCandidates(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
  ): Array<{ VariantID: string; VariantKey: string; TrafficWeight: number; Entity: MJSplitTestVariantEntity }> {
    const holdoutPct = Math.max(0, Math.min(100, splitTest.HoldoutPct ?? 0));
    const holdoutVariants = variants.filter((v) => v.IsHoldout);
    // Eliminated/dropped arms never receive new hash assignments, even if their weight was not zeroed.
    const activeVariants = this.resolveServableActiveVariants(variants);
    // Filter (rather than concatenate) so cumulative hash buckets keep their original variant order.
    const activeIds = new UUIDSet(activeVariants.map((v) => v.ID));
    const servable = variants.filter((v) => v.IsHoldout || activeIds.Has(v.ID));

    if (holdoutPct <= 0 || holdoutVariants.length === 0 || activeVariants.length === 0) {
      return servable.map((v) => ({
        VariantID: v.ID,
        VariantKey: v.VariantKey,
        TrafficWeight: v.TrafficWeight,
        Entity: v,
      }));
    }

    const holdoutShare = holdoutPct / 100;
    const activeBudget = Math.max(0, 1 - holdoutShare);
    const activeWeightSum = activeVariants.reduce((sum, v) => sum + Math.max(0, v.TrafficWeight), 0);
    const holdoutPerArm = holdoutShare / holdoutVariants.length;

    return servable.map((v) => {
      if (v.IsHoldout) {
        return { VariantID: v.ID, VariantKey: v.VariantKey, TrafficWeight: holdoutPerArm, Entity: v };
      }
      const share =
        activeWeightSum > 0
          ? activeBudget * (Math.max(0, v.TrafficWeight) / activeWeightSum)
          : activeBudget / activeVariants.length;
      return { VariantID: v.ID, VariantKey: v.VariantKey, TrafficWeight: share, Entity: v };
    });
  }

  private pickHoldoutVariantIfSelected(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
  ): MJSplitTestVariantEntity | null {
    const holdoutPct = Math.max(0, Math.min(100, splitTest.HoldoutPct ?? 0));
    if (holdoutPct <= 0) {
      return null;
    }
    const holdoutVariants = variants.filter((v) => v.IsHoldout);
    if (holdoutVariants.length === 0) {
      return null;
    }
    const salt = this.parseSplitTestConfig(splitTest)?.HashSalt ?? splitTest.Slug;
    const roll = HashSubjectToUnitInterval(`${salt}:holdout`, subjectKey);
    if (roll >= holdoutPct / 100) {
      return null;
    }
    if (holdoutVariants.length === 1) {
      return holdoutVariants[0];
    }
    const picked = PickVariantByHash(
      `${salt}:holdout-arm`,
      subjectKey,
      holdoutVariants.map((v) => ({
        VariantID: v.ID,
        VariantKey: v.VariantKey,
        TrafficWeight: v.TrafficWeight > 0 ? v.TrafficWeight : 1,
        Entity: v,
      })),
    );
    return picked.Entity;
  }

  private async loadLiveExposureCountsByVariant(
    rv: RunView,
    splitTestId: string,
    activeVariants: readonly MJSplitTestVariantEntity[],
    options: SplitTestExecutionOptions,
  ): Promise<UUIDMap<number>> {
    const counts = new UUIDMap<number>();
    if (activeVariants.length === 0) {
      return counts;
    }
    const escapedTestId = EscapeSQLString(splitTestId);
    const queries = activeVariants.map((variant) => ({
      EntityName: 'MJ: Split Test Assignments',
      ExtraFilter: `SplitTestID = '${escapedTestId}' AND SplitTestVariantID = '${EscapeSQLString(variant.ID)}' AND ExposureCount > 0`,
      ResultType: 'count_only' as const,
    }));
    const results = await rv.RunViews(queries, options.ContextUser);
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      if (!res.Success) {
        throw new Error(`Failed to load live exposure counts for split test '${splitTestId}': ${res.ErrorMessage}`);
      }
      counts.Set(activeVariants[i].ID, res.TotalRowCount ?? 0);
    }
    return counts;
  }

  private resolveBanditOptimizationGoal<T extends { GoalRole: MJSplitTestGoalEntity['GoalRole'] }>(
    goals: readonly T[],
  ): T | null {
    return goals.find((g) => g.GoalRole === 'Primary') ?? null;
  }

  private pickActiveVariantByHash(
    splitTest: MJSplitTestEntity,
    activeVariants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
  ): MJSplitTestVariantEntity {
    const salt = this.parseSplitTestConfig(splitTest)?.HashSalt ?? splitTest.Slug;
    const picked = PickVariantByHash(
      salt,
      subjectKey,
      activeVariants.map((v) => ({
        VariantID: v.ID,
        VariantKey: v.VariantKey,
        TrafficWeight: v.TrafficWeight,
        Entity: v,
      })),
    );
    return picked.Entity;
  }

  private async selectBanditVariantOnline(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestVariantEntity> {
    const activeVariants = this.resolveServableActiveVariants(variants);
    if (activeVariants.length === 0) {
      return variants[0];
    }
    const goals = await this.loadBanditGoalProjections(rv, splitTest.ID, options);
    const optimizationGoal = this.resolveBanditOptimizationGoal(goals);
    if (!optimizationGoal) {
      return this.pickActiveVariantByHash(splitTest, activeVariants, subjectKey);
    }

    const latestByVariant = await this.loadLatestBanditSnapshots(
      rv,
      splitTest.ID,
      optimizationGoal.ID,
      activeVariants,
      options,
    );

    const minSample = Math.max(0, Math.floor(splitTest.MinSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE));
    const snapshotsClearBurnIn = activeVariants.every(
      (v) => (latestByVariant.Get(v.ID)?.ExposedCount ?? 0) >= minSample,
    );
    const liveExposedByVariant = snapshotsClearBurnIn
      ? new UUIDMap<number>()
      : await this.loadLiveExposureCountsByVariant(rv, splitTest.ID, activeVariants, options);

    if (!snapshotsClearBurnIn) {
      const anyUnderLiveBurnIn = activeVariants.some(
        (v) => Math.max(liveExposedByVariant.Get(v.ID) ?? 0, latestByVariant.Get(v.ID)?.ExposedCount ?? 0) < minSample,
      );
      if (!anyUnderLiveBurnIn) {
        return this.pickActiveVariantByHash(splitTest, activeVariants, subjectKey);
      }
    }

    const activeIds = new UUIDSet(activeVariants.map((v) => v.ID));
    const arms: BanditArmState[] = variants.map((v) => {
      const snap = latestByVariant.Get(v.ID);
      const liveExposed = liveExposedByVariant.Get(v.ID) ?? 0;
      return {
        VariantID: v.ID,
        VariantKey: v.VariantKey,
        IsHoldout: v.IsHoldout,
        IsControl: v.IsControl,
        IsEliminated: !v.IsHoldout && !activeIds.Has(v.ID),
        TrafficWeight: v.TrafficWeight,
        ExposedCount: snapshotsClearBurnIn ? (snap?.ExposedCount ?? 0) : Math.max(liveExposed, snap?.ExposedCount ?? 0),
        ConversionsCount: snap?.ConversionsCount ?? 0,
        BayesianProbBeatBest: snap?.BayesianProbBeatBest ?? null,
        AlphaPrior: v.AlphaPrior,
        BetaPrior: v.BetaPrior,
      };
    });

    const chosen = SelectBanditArm(
      arms,
      this.buildBanditAllocationOptions(
        splitTest,
        optimizationGoal.Direction,
        ParseSplitTestBanditConfig(splitTest.Configuration),
        minSample,
        options.Seed ?? HashStringToSeed(`${splitTest.ID}:${subjectKey}`),
      ),
    );

    const found = variants.find((v) => UUIDsEqual(v.ID, chosen.VariantID));
    return found ?? variants[0];
  }

  private async loadBanditGoalProjections(
    rv: RunView,
    splitTestId: string,
    options: SplitTestExecutionOptions,
  ): Promise<Array<{ ID: string; GoalRole: MJSplitTestGoalEntity['GoalRole']; Direction: MJSplitTestGoalEntity['Direction'] }>> {
    const res = await rv.RunView<{
      ID: string;
      GoalRole: MJSplitTestGoalEntity['GoalRole'];
      Direction: MJSplitTestGoalEntity['Direction'];
    }>(
      {
        EntityName: 'MJ: Split Test Goals',
        ExtraFilter: `SplitTestID = '${EscapeSQLString(splitTestId)}'`,
        OrderBy: 'Name ASC',
        Fields: ['ID', 'GoalRole', 'Direction'],
        IgnoreMaxRows: true,
        ResultType: 'simple',
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to load goals for split test '${splitTestId}': ${res.ErrorMessage}`);
    }
    return res.Results;
  }

  private async loadLatestBanditSnapshots(
    rv: RunView,
    splitTestId: string,
    goalId: string,
    activeVariants: readonly MJSplitTestVariantEntity[],
    options: SplitTestExecutionOptions,
  ): Promise<UUIDMap<BanditSnapshotProjection>> {
    const latest = new UUIDMap<BanditSnapshotProjection>();
    if (activeVariants.length === 0) {
      return latest;
    }
    const escapedTestId = EscapeSQLString(splitTestId);
    const escapedGoalId = EscapeSQLString(goalId);
    const queries = activeVariants.map((variant) => ({
      EntityName: 'MJ: Split Test Snapshots',
      ExtraFilter: `SplitTestID = '${escapedTestId}' AND SplitTestGoalID = '${escapedGoalId}' AND SplitTestVariantID = '${EscapeSQLString(variant.ID)}'`,
      OrderBy: 'SnapshotAt DESC',
      MaxRows: 1,
      Fields: [
        'SplitTestVariantID',
        'SplitTestGoalID',
        'ExposedCount',
        'ConversionsCount',
        'BayesianProbBeatBest',
        'SnapshotAt',
      ],
      ResultType: 'simple' as const,
    }));
    const results = await rv.RunViews<BanditSnapshotProjection>(queries, options.ContextUser);
    for (let i = 0; i < results.length; i++) {
      const res = results[i];
      if (!res.Success) {
        throw new Error(
          `Failed to load latest bandit snapshot for split test '${splitTestId}': ${res.ErrorMessage}`,
        );
      }
      const row = res.Results[0];
      if (row) {
        latest.Set(row.SplitTestVariantID ?? activeVariants[i].ID, row);
      }
    }
    return latest;
  }

  private buildAssignResult(
    splitTest: MJSplitTestEntity,
    assignment: MJSplitTestAssignmentEntity,
    variant: MJSplitTestVariantEntity,
    group: MJSplitTestGroupEntity | null,
    meta: {
      WasExisting: boolean;
      WasPromoted: boolean;
      LifecycleOverridden: boolean;
      PersistedVariant: MJSplitTestVariantEntity;
      AllowCarryoverToken: boolean;
      CarryoverTokenStatus: CarryoverTokenResolutionStatus;
      SubjectKeyOverride?: string;
      Options: SplitTestExecutionOptions;
    },
  ): AssignSubjectResult {
    let carryoverToken: string | null = null;
    if (
      meta.AllowCarryoverToken &&
      splitTest.SplitTestGroupID &&
      ResolveCarryoverTokenSecret(meta.Options.CarryoverSecret)
    ) {
      const groupIdentifier = (group?.CohesionKey?.trim() || splitTest.SplitTestGroupID).trim();
      const safeVariantKey = variant.VariantKey.trim();
      if (
        groupIdentifier.length > 0 &&
        !groupIdentifier.includes(':') &&
        safeVariantKey.length > 0 &&
        !safeVariantKey.includes(':')
      ) {
        const ttlHours = this.parseGroupConfig(group)?.CarryoverTokenTTLHours ?? null;
        carryoverToken = GenerateCarryoverToken(groupIdentifier, safeVariantKey, {
          Secret: meta.Options.CarryoverSecret,
          TTLHours: ttlHours,
          NowMs: meta.Options.Now?.getTime(),
        });
      }
    }

    return {
      AssignmentID: assignment.ID,
      SplitTestID: splitTest.ID,
      SplitTestSlug: splitTest.Slug,
      SplitTestStatus: splitTest.Status,
      SplitTestGroupID: splitTest.SplitTestGroupID ?? null,
      VariantID: variant.ID,
      VariantKey: variant.VariantKey,
      VariantName: variant.Name,
      IsControl: variant.IsControl,
      IsHoldout: variant.IsHoldout,
      SubjectKey: meta.SubjectKeyOverride ?? assignment.SubjectKey,
      AssignmentSource: assignment.AssignmentSource,
      PromotedFromVisitorID: assignment.PromotedFromVisitorID ?? null,
      WasExisting: meta.WasExisting,
      WasPromoted: meta.WasPromoted,
      LifecycleOverridden: meta.LifecycleOverridden,
      PersistedVariantID: meta.PersistedVariant.ID,
      PersistedVariantKey: meta.PersistedVariant.VariantKey,
      CarryoverToken: carryoverToken,
      CarryoverTokenStatus: meta.CarryoverTokenStatus,
      Configuration: this.parseVariantConfig(variant),
    };
  }

  private buildEphemeralLifecycleAssignResult(
    splitTest: MJSplitTestEntity,
    subjectKey: string,
    effectiveVariant: MJSplitTestVariantEntity,
    carryoverStatus: CarryoverTokenResolutionStatus,
  ): AssignSubjectResult {
    return {
      AssignmentID: '',
      SplitTestID: splitTest.ID,
      SplitTestSlug: splitTest.Slug,
      SplitTestStatus: splitTest.Status,
      SplitTestGroupID: splitTest.SplitTestGroupID ?? null,
      VariantID: effectiveVariant.ID,
      VariantKey: effectiveVariant.VariantKey,
      VariantName: effectiveVariant.Name,
      IsControl: effectiveVariant.IsControl,
      IsHoldout: effectiveVariant.IsHoldout,
      SubjectKey: subjectKey,
      AssignmentSource: 'Hash',
      PromotedFromVisitorID: null,
      WasExisting: false,
      WasPromoted: false,
      LifecycleOverridden: true,
      PersistedVariantID: null,
      PersistedVariantKey: null,
      CarryoverToken: null,
      CarryoverTokenStatus: carryoverStatus,
      Configuration: this.parseVariantConfig(effectiveVariant),
    };
  }

  private async resolveAssignmentAndStatusForExposure(
    md: IMetadataProvider,
    rv: RunView,
    input: RecordExposureInput,
    options: SplitTestExecutionOptions,
  ): Promise<{
    Assignment: MJSplitTestAssignmentEntity;
    SplitTestStatus: MJSplitTestEntity['Status'];
    IsHoldout: boolean;
  }> {
    if (input.AssignmentID) {
      const entity = await md.GetEntityObject<MJSplitTestAssignmentEntity>(
        'MJ: Split Test Assignments',
        options.ContextUser,
      );
      const loaded = await entity.Load(input.AssignmentID);
      if (!loaded) {
        throw new Error(`Split test assignment '${input.AssignmentID}' not found.`);
      }
      const { SplitTestStatus, IsHoldout } = await this.loadSplitTestStatusAndVariantHoldout(
        rv,
        entity.SplitTestID,
        entity.SplitTestVariantID,
        options,
      );
      return { Assignment: entity, SplitTestStatus, IsHoldout };
    }

    if (!input.Subject) {
      throw new Error('RecordExposure requires either AssignmentID or Subject with SplitTestID/Slug.');
    }
    const splitTest = await this.loadSplitTest(rv, input.SplitTestID, input.Slug, options);
    const normalizedSubject = this.normalizeSubjectRef(md, input.Subject);
    const subjectKey = FormatCanonicalSubjectKey(normalizedSubject);
    const existing = await this.findExistingAssignmentForSubject(rv, splitTest.ID, normalizedSubject, subjectKey, options);
    if (!existing) {
      throw new Error(`No split test assignment found for subject '${subjectKey}' in test '${splitTest.Slug}'.`);
    }
    const isHoldout = await this.loadVariantIsHoldout(rv, existing.SplitTestVariantID, options);
    return { Assignment: existing, SplitTestStatus: splitTest.Status, IsHoldout: isHoldout };
  }

  private async reloadAssignmentById(
    md: IMetadataProvider,
    assignmentId: string,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity | null> {
    const fresh = await md.GetEntityObject<MJSplitTestAssignmentEntity>(
      'MJ: Split Test Assignments',
      options.ContextUser,
    );
    const loaded = await fresh.Load(assignmentId);
    return loaded ? fresh : null;
  }

  private async reloadAssignmentForExposure(
    md: IMetadataProvider,
    assignment: MJSplitTestAssignmentEntity,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity> {
    const fresh = await this.reloadAssignmentById(md, assignment.ID, options);
    return fresh ?? assignment;
  }

  private async loadSplitTestStatusAndVariantHoldout(
    rv: RunView,
    splitTestId: string,
    variantId: string,
    options: SplitTestExecutionOptions,
    bypassCache: boolean = false,
  ): Promise<{ SplitTestStatus: MJSplitTestEntity['Status']; IsHoldout: boolean }> {
    const [testRes, variantRes] = await rv.RunViews<
      { ID: string; Status: MJSplitTestEntity['Status'] } | { ID: string; IsHoldout: boolean }
    >(
      [
        {
          EntityName: 'MJ: Split Tests',
          ExtraFilter: `ID = '${EscapeSQLString(splitTestId)}'`,
          MaxRows: 1,
          Fields: ['ID', 'Status'],
          ResultType: 'simple',
          BypassCache: bypassCache,
        },
        {
          EntityName: 'MJ: Split Test Variants',
          ExtraFilter: `ID = '${EscapeSQLString(variantId)}'`,
          MaxRows: 1,
          Fields: ['ID', 'IsHoldout'],
          ResultType: 'simple',
          BypassCache: bypassCache,
        },
      ],
      options.ContextUser,
    );
    if (!testRes.Success) {
      throw new Error(`Failed to load status for split test '${splitTestId}': ${testRes.ErrorMessage}`);
    }
    if (testRes.Results.length === 0) {
      throw new Error(`Split test '${splitTestId}' not found.`);
    }
    if (!variantRes.Success) {
      throw new Error(`Failed to load variant '${variantId}': ${variantRes.ErrorMessage}`);
    }
    if (variantRes.Results.length === 0) {
      throw new Error(`Split test variant '${variantId}' not found.`);
    }
    const testRow = testRes.Results[0] as { ID: string; Status: MJSplitTestEntity['Status'] };
    const variantRow = variantRes.Results[0] as { ID: string; IsHoldout: boolean };
    return {
      SplitTestStatus: testRow.Status,
      IsHoldout: variantRow.IsHoldout === true,
    };
  }

  private async loadVariantIsHoldout(
    rv: RunView,
    variantId: string,
    options: SplitTestExecutionOptions,
  ): Promise<boolean> {
    const res = await rv.RunView<{ ID: string; IsHoldout: boolean }>(
      {
        EntityName: 'MJ: Split Test Variants',
        ExtraFilter: `ID = '${EscapeSQLString(variantId)}'`,
        MaxRows: 1,
        Fields: ['ID', 'IsHoldout'],
        ResultType: 'simple',
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to load variant '${variantId}': ${res.ErrorMessage}`);
    }
    if (res.Results.length === 0) {
      throw new Error(`Split test variant '${variantId}' not found.`);
    }
    return res.Results[0].IsHoldout === true;
  }

  /**
   * Resolves the canonical `MJ: Visitors` record (following `MergedIntoVisitorID` merges with
   * cycle protection) and evaluates erasure, `TrackingConsentState`, opt-in jurisdiction, GPC,
   * and granular `analytics` category consent (matching `EngagementEventService`).
   *
   * Returns `false` when the visitor is erased, merged into an erased/non-consenting visitor,
   * missing when `MJ: Visitors` metadata is present, or otherwise disallowed from tracking.
   */
  private async checkVisitorExposureEligibility(
    md: IMetadataProvider,
    rv: RunView,
    visitorId: string,
    options: SplitTestExecutionOptions,
  ): Promise<boolean> {
    if (!md.EntityByName('MJ: Visitors')) {
      // Fail closed when visitor metadata is unavailable: consent/erasure cannot be verified.
      return false;
    }

    const visited = new UUIDSet();
    let currentId: string | null = visitorId;
    let canonical: VisitorEligibilityProjection | null = null;
    let anyErased = false;
    let resolvedTerminal = false;

    for (let hop = 0; hop <= MAX_VISITOR_MERGE_CHAIN_HOPS && currentId; hop++) {
      if (visited.Has(currentId)) {
        // Merge cycle cannot establish a canonical terminal visitor — fail closed.
        return false;
      }
      visited.Add(currentId);
      const res: RunViewResult<VisitorEligibilityProjection> = await rv.RunView<VisitorEligibilityProjection>(
        {
          EntityName: 'MJ: Visitors',
          ExtraFilter: `ID = '${EscapeSQLString(currentId)}'`,
          MaxRows: 1,
          Fields: ['ID', 'IsErased', 'TrackingConsentState', 'MergedIntoVisitorID', 'JurisdictionID', 'Configuration'],
          ResultType: 'simple',
          BypassCache: true,
        },
        options.ContextUser,
      );
      if (!res.Success) {
        throw new Error(`Failed to verify visitor consent for '${currentId}': ${res.ErrorMessage}`);
      }
      if (res.Results.length === 0) {
        // Visitor record missing or unreadable — fail closed so erased/unknown visitors never log events.
        return false;
      }
      const row = res.Results[0];
      if (!isCompleteVisitorEligibilityProjection(row)) {
        // Incomplete or malformed projection cannot prove erasure/consent eligibility — fail closed.
        return false;
      }
      canonical = row;
      if (row.IsErased) {
        anyErased = true;
      }
      const nextId = row.MergedIntoVisitorID?.trim() || null;
      if (nextId && UUIDsEqual(nextId, row.ID)) {
        // Self-merge is a corrupt merge cycle — fail closed.
        return false;
      }
      if (!nextId) {
        resolvedTerminal = true;
        break;
      }
      currentId = nextId;
    }

    // Fail closed if the merge chain exceeded MAX_VISITOR_MERGE_CHAIN_HOPS without reaching
    // a terminal canonical visitor (e.g. a Denied/Erased target beyond the hop limit).
    if (!canonical || !resolvedTerminal) {
      return false;
    }

    let jurisdictionCode: string | null = null;
    if (canonical.JurisdictionID) {
      if (!md.EntityByName('MJ: Jurisdictions')) {
        // Cannot verify whether the visitor's jurisdiction requires opt-in consent — fail closed.
        return false;
      }
      const jurRes = await rv.RunView<JurisdictionCodeProjection>(
        {
          EntityName: 'MJ: Jurisdictions',
          ExtraFilter: `ID = '${EscapeSQLString(canonical.JurisdictionID)}'`,
          MaxRows: 1,
          Fields: ['ID', 'Code'],
          ResultType: 'simple',
          BypassCache: true,
        },
        options.ContextUser,
      );
      if (!jurRes.Success || jurRes.Results.length === 0) {
        // Unresolved jurisdiction lookup cannot prove non-opt-in status — fail closed.
        return false;
      }
      const resolvedCode = jurRes.Results[0].Code;
      if (typeof resolvedCode !== 'string' || resolvedCode.trim().length === 0) {
        return false;
      }
      jurisdictionCode = resolvedCode;
    }

    const config = this.safeParseJson<MJVisitorEntity_IVisitorConfiguration>(canonical.Configuration);
    return isVisitorEligibleForExposureEvent(canonical, anyErased, jurisdictionCode, config);
  }

  private async emitExposureEngagementEvent(
    md: IMetadataProvider,
    rv: RunView,
    assignment: MJSplitTestAssignmentEntity,
    channel: MJEngagementEventEntity['Channel'],
    now: Date,
    properties: SplitTestJsonObject | undefined,
    options: SplitTestExecutionOptions,
    isMachineEvent: boolean = false,
    isNestedTx: boolean = false,
    inTransaction: boolean = false,
  ): Promise<(() => Promise<void>) | null> {
    // Visitor-linked exposures must honor canonical visitor erasure and consent state
    // (mirroring EngagementEventService); principal-only assignments remain unaffected.
    const visitorId = assignment.VisitorID?.trim() || null;
    const hasActiveTransaction = inTransaction || isNestedTx || this.isCallerOwnedTransaction(md);
    if (visitorId) {
      if (hasActiveTransaction) {
        await this.acquireVisitorPrivacyLock(md, visitorId, options);
      }
      const eligible = await this.checkVisitorExposureEligibility(md, rv, visitorId, options);
      if (!eligible) {
        return null;
      }
    }

    const event = await md.GetEntityObject<MJEngagementEventEntity>('MJ: Engagement Events', options.ContextUser);
    event.NewRecord();
    event.VisitorID = assignment.VisitorID ?? null;
    event.PrincipalEntityID = assignment.EntityID ?? null;
    event.PrincipalRecordID = assignment.RecordID ?? null;
    event.EventType = 'Split Test Expose';
    event.Channel = channel;
    event.SplitTestID = assignment.SplitTestID;
    event.SplitTestVariantID = assignment.SplitTestVariantID;
    event.IsMachineEvent = isMachineEvent;
    event.OccurredAt = now;
    event.Properties = properties ? JSON.stringify(properties) : null;

    // MJ: Engagement Events intentionally sets AllowCreateAPI = false to block direct external
    // GraphQL mutations (`CreateMJEngagementEvent`). Server-side split-test exposure recording
    // persists through full BaseEntity.Save() with `AllowServerInternalCreate = true` (strictly
    // gated to `ProviderType.Database` inside BaseEntity.CheckPermissions), preserving role
    // `CanCreate` + API-key scope, Create FLS suppression (H3), validation, Create RLS + hooks
    // (H2), least-privilege `spCreateEngagementEvent` execution (H4), and post-commit events (M3).
    const saveOpts = new EntitySaveOptions();
    if (event.EntityInfo?.AllowCreateAPI === false) {
      if (!options.ContextUser) {
        throw new Error('Cannot record split test exposure for MJ: Engagement Events: options.ContextUser is required.');
      }
      if (!isDatabaseMetadataProvider(md)) {
        throw new Error(
          `Cannot record split test exposure for ${event.EntityInfo.Name}: AllowCreateAPI is false and server-internal creation requires a database provider.`,
        );
      }
      saveOpts.AllowServerInternalCreate = true;
    }

    const lockProv = md as Partial<AdvisoryLockSqlProvider>;
    const postCommitToken =
      typeof lockProv.CapturePostCommitToken === 'function'
        ? lockProv.CapturePostCommitToken()
        : undefined;

    await this.saveEntityOrThrow(event, 'MJ: Engagement Events', saveOpts);

    // H6 / Astra Round 4 H2: Close the TOCTOU window between the pre-insert eligibility check and
    // commit: after commit, re-verify canonical visitor erasure & consent state with BypassCache=true
    // and scrub the persisted event via spUpdateEngagementEvent (`AllowServerInternalUpdate: true`,
    // `ConcurrencyCheck: 'off'`) under server authority if needed, hydrating from the persisted
    // snapshot if `Load()` cannot read the row back, and surfacing any unresolved scrub failure.
    const persistedEventId = event.ID?.trim() || null;
    if (!visitorId || !persistedEventId) {
      return null;
    }
    const persistedSnapshot: PersistedExposureEventSnapshot = {
      ID: persistedEventId,
      VisitorID: event.VisitorID ?? null,
      PrincipalEntityID: event.PrincipalEntityID ?? null,
      PrincipalRecordID: event.PrincipalRecordID ?? null,
      EventType: event.EventType,
      Channel: event.Channel,
      SplitTestID: event.SplitTestID ?? null,
      SplitTestVariantID: event.SplitTestVariantID ?? null,
      IsMachineEvent: Boolean(event.IsMachineEvent),
      OccurredAt: event.OccurredAt ?? now,
      Properties: event.Properties ?? null,
      PageURL: event.PageURL ?? null,
      ReferrerHost: event.ReferrerHost ?? null,
      SessionID: event.SessionID ?? null,
      ClickID: event.ClickID ?? null,
    };
    const postCommitPrivacyCheck = async (): Promise<void> => {
      await this.scrubExposureEventIfVisitorBecameIneligible(md, persistedSnapshot, visitorId, options);
    };
    // Only defer to RunAfterCommit when nested inside a caller-owned outer transaction; when we own
    // the outermost transaction (`!isNestedTx`), return the callback so the caller awaits it directly
    // after `scope.Commit()` and any unresolved privacy scrub failure surfaces loudly instead of
    // being swallowed by `RunPostCommitTaskSafely`.
    if (isNestedTx && typeof lockProv.RunAfterCommit === 'function') {
      lockProv.RunAfterCommit(
        postCommitPrivacyCheck,
        'SplitTestEngine post-commit visitor privacy revalidation',
        postCommitToken,
      );
      return null;
    }
    return postCommitPrivacyCheck;
  }

  private async resolvePrivacyScrubUser(
    md: IMetadataProvider,
    callerUser: UserInfo | undefined,
  ): Promise<UserInfo | undefined> {
    const engagementEntity = md.EntityByName('MJ: Engagement Events');
    const callerPerms = callerUser && engagementEntity
      ? engagementEntity.GetUserRolePermissions(callerUser)
      : null;
    if (callerPerms?.CanRead && callerPerms?.CanUpdate) {
      return callerUser;
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (systemUser) {
      return systemUser;
    }
    const providerUser = md.CurrentUser;
    if (providerUser && engagementEntity) {
      const providerPerms = engagementEntity.GetUserRolePermissions(providerUser);
      if (providerPerms.CanRead && providerPerms.CanUpdate) {
        return providerUser;
      }
    }
    return callerUser;
  }

  private clearEngagementEventPiiFields(ev: MJEngagementEventEntity): void {
    ev.VisitorID = null;
    ev.PrincipalEntityID = null;
    ev.PrincipalRecordID = null;
    ev.Properties = null;
    ev.PageURL = null;
    ev.ReferrerHost = null;
    ev.SessionID = null;
    ev.ClickID = null;
  }

  private async hydrateEngagementEventFromSnapshot(
    ev: MJEngagementEventEntity,
    snapshot: PersistedExposureEventSnapshot,
  ): Promise<void> {
    if (typeof ev.LoadFromData === 'function') {
      const hydrated = await ev.LoadFromData({ ...snapshot }, true);
      if (!hydrated) {
        throw new Error(`Failed to hydrate MJ: Engagement Events '${snapshot.ID}' from persisted snapshot for privacy scrub.`);
      }
      return;
    }
    ev.ID = snapshot.ID;
    ev.VisitorID = snapshot.VisitorID;
    ev.PrincipalEntityID = snapshot.PrincipalEntityID;
    ev.PrincipalRecordID = snapshot.PrincipalRecordID;
    ev.EventType = snapshot.EventType;
    ev.Channel = snapshot.Channel;
    ev.SplitTestID = snapshot.SplitTestID;
    ev.SplitTestVariantID = snapshot.SplitTestVariantID;
    ev.IsMachineEvent = snapshot.IsMachineEvent;
    ev.OccurredAt = snapshot.OccurredAt;
    ev.Properties = snapshot.Properties;
    ev.PageURL = snapshot.PageURL;
    ev.ReferrerHost = snapshot.ReferrerHost;
    ev.SessionID = snapshot.SessionID;
    ev.ClickID = snapshot.ClickID;
  }

  private async executePrivacyScrubSave(
    scrubMd: IMetadataProvider,
    snapshot: PersistedExposureEventSnapshot,
    visitorId: string,
    scrubUser: UserInfo | undefined,
  ): Promise<void> {
    const ev = await scrubMd.GetEntityObject<MJEngagementEventEntity>('MJ: Engagement Events', scrubUser);
    let loaded = false;
    try {
      loaded = await ev.Load(snapshot.ID);
    } catch (loadErr) {
      LogError(
        `SplitTestEngine post-commit privacy scrub Load('${snapshot.ID}') threw for visitor '${visitorId}'; hydrating from persisted snapshot: ${
          loadErr instanceof Error ? loadErr.message : String(loadErr)
        }`,
      );
      loaded = false;
    }
    if (!loaded) {
      await this.hydrateEngagementEventFromSnapshot(ev, snapshot);
    }
    this.clearEngagementEventPiiFields(ev);
    const scrubOpts = this.createLockProtectedSaveOptions();
    scrubOpts.IgnoreDirtyState = true;
    if (ev.EntityInfo?.AllowUpdateAPI === false && isDatabaseMetadataProvider(scrubMd)) {
      scrubOpts.AllowServerInternalUpdate = true;
    }
    await this.saveEntityOrThrow(ev, 'MJ: Engagement Events', scrubOpts);
  }

  private async scrubExposureEventIfVisitorBecameIneligible(
    md: IMetadataProvider,
    snapshot: PersistedExposureEventSnapshot,
    visitorId: string,
    options: SplitTestExecutionOptions,
  ): Promise<void> {
    let stillEligible = false;
    try {
      const freshRv = this.createRunViewForProvider(md);
      stillEligible = await this.checkVisitorExposureEligibility(md, freshRv, visitorId, options);
    } catch (err) {
      LogError(
        `SplitTestEngine post-commit privacy revalidation failed for visitor '${visitorId}' (failing closed by scrubbing event '${snapshot.ID}'): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      stillEligible = false;
    }
    if (stillEligible) {
      return;
    }
    try {
      await this.withOwnedTransactionProvider(md, async (scrubMd) => {
        const scrubUser = await this.resolvePrivacyScrubUser(scrubMd, options.ContextUser);
        try {
          await this.executePrivacyScrubSave(scrubMd, snapshot, visitorId, scrubUser);
        } catch (firstErr) {
          // If the caller's own context failed (e.g. RLS blocked update), retry once under the
          // server system user when available before surfacing the unresolved privacy failure.
          const systemUser = await WellKnownUserSource.Instance.GetSystemUser(scrubMd);
          if (systemUser && (!scrubUser || !UUIDsEqual(systemUser.ID, scrubUser.ID))) {
            await this.executePrivacyScrubSave(scrubMd, snapshot, visitorId, systemUser);
            return;
          }
          throw firstErr;
        }
      });
    } catch (scrubErr) {
      const detail = scrubErr instanceof Error ? scrubErr.message : String(scrubErr);
      const msg = `CRITICAL: SplitTestEngine post-commit privacy scrub failed for engagement event '${snapshot.ID}' (visitor '${visitorId}'): ${detail}`;
      LogError(msg);
      throw new Error(msg);
    }
  }

  // -------------------------------------------------------------------------
  // Private helpers — snapshots, machine-event exclusion, and bandits
  // -------------------------------------------------------------------------

  private validateManualGoalMetrics(metrics: ComputeSnapshotsInput['ManualGoalMetrics']): void {
    if (metrics === undefined) {
      return;
    }
    if (typeof metrics !== 'object' || metrics === null || Array.isArray(metrics)) {
      throw new Error('ManualGoalMetrics must be a plain object keyed by variant and goal.');
    }
    for (const [key, entry] of Object.entries(metrics)) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new Error(`ManualGoalMetrics['${key}'] must be an object containing ConversionsCount.`);
      }
      if (typeof entry.ConversionsCount !== 'number' || !Number.isInteger(entry.ConversionsCount) || entry.ConversionsCount < 0) {
        throw new Error(`ManualGoalMetrics['${key}'].ConversionsCount must be a non-negative integer.`);
      }
      if (entry.ValueSum !== undefined && (typeof entry.ValueSum !== 'number' || !Number.isFinite(entry.ValueSum))) {
        throw new Error(`ManualGoalMetrics['${key}'].ValueSum must be a finite number.`);
      }
    }
  }

  private async loadSnapshotBatchInputs(
    rv: RunView,
    splitTestId: string,
    options: SplitTestExecutionOptions,
  ): Promise<SnapshotBatchInputs> {
    const escapedId = EscapeSQLString(splitTestId);
    const [variantsRes, goalsRes, assignmentsRes, humanEventsRes, machineCountRes] =
      await rv.RunViews<SnapshotBatchRow>(
        [
          {
            EntityName: 'MJ: Split Test Variants',
            ExtraFilter: `SplitTestID = '${escapedId}'`,
            OrderBy: 'VariantKey ASC',
            IgnoreMaxRows: true,
            ResultType: 'entity_object',
          },
          {
            EntityName: 'MJ: Split Test Goals',
            ExtraFilter: `SplitTestID = '${escapedId}'`,
            OrderBy: 'Name ASC',
            Fields: GOAL_PROJECTION_FIELDS,
            IgnoreMaxRows: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Split Test Assignments',
            ExtraFilter: `SplitTestID = '${escapedId}'`,
            Fields: ASSIGNMENT_PROJECTION_FIELDS,
            IgnoreMaxRows: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Engagement Events',
            ExtraFilter: `SplitTestID = '${escapedId}' AND IsMachineEvent = 0`,
            Fields: ENGAGEMENT_EVENT_PROJECTION_FIELDS,
            IgnoreMaxRows: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Engagement Events',
            ExtraFilter: `SplitTestID = '${escapedId}' AND IsMachineEvent = 1`,
            ResultType: 'count_only',
          },
        ],
        options.ContextUser,
      );

    if (!variantsRes.Success) {
      throw new Error(`Failed to load variants for split test '${splitTestId}': ${variantsRes.ErrorMessage}`);
    }
    if (!goalsRes.Success) {
      throw new Error(`Failed to load goals for split test '${splitTestId}': ${goalsRes.ErrorMessage}`);
    }
    if (!assignmentsRes.Success) {
      throw new Error(`Failed to load assignments for split test '${splitTestId}': ${assignmentsRes.ErrorMessage}`);
    }
    if (!humanEventsRes.Success) {
      throw new Error(`Failed to load engagement events for split test '${splitTestId}': ${humanEventsRes.ErrorMessage}`);
    }
    if (!machineCountRes.Success) {
      throw new Error(
        `Failed to count machine engagement events for split test '${splitTestId}': ${machineCountRes.ErrorMessage}`,
      );
    }

    // Defense-in-depth: also filter out any IsMachineEvent = true rows in memory in case a custom provider ignores SQL filters.
    const rawEvents = humanEventsRes.Results as EngagementEventProjection[];
    const humanEvents: EngagementEventProjection[] = [];
    let inMemoryExcluded = 0;
    for (const event of rawEvents) {
      if (event.IsMachineEvent) {
        inMemoryExcluded += 1;
      } else {
        humanEvents.push(event);
      }
    }
    const sqlMachineCount = machineCountRes.TotalRowCount ?? 0;

    return {
      Variants: variantsRes.Results as MJSplitTestVariantEntity[],
      Goals: goalsRes.Results as GoalProjection[],
      Assignments: assignmentsRes.Results as AssignmentProjection[],
      HumanEvents: humanEvents,
      ExcludedEngagementMachineCount: inMemoryExcluded > 0 ? inMemoryExcluded : sqlMachineCount,
    };
  }

  private async computeAndPersistAllGoalSnapshots(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    batch: SnapshotBatchInputs,
    assignmentsByVariant: UUIDMap<AssignmentProjection[]>,
    commsActivities: readonly CommsActivityProjection[],
    commsLogsById: UUIDMap<CommsLogProjection>,
    manualGoalMetrics: ComputeSnapshotsInput['ManualGoalMetrics'],
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<{
    Snapshots: VariantGoalSnapshotDTO[];
    GuardrailInputs: GuardrailEvaluationInput[];
    Primary: PrimaryGoalContext | null;
  }> {
    const variantsById = IndexByUUID(batch.Variants, (v) => v.ID);
    const eliminatedIds = new UUIDSet(batch.Variants.filter((v) => IsVariantEliminated(v.Configuration)).map((v) => v.ID));
    const ropeHalfWidth = ParseSplitTestBanditConfig(splitTest.Configuration).RopeHalfWidth ?? null;
    const optimizationGoal = this.resolveBanditOptimizationGoal(batch.Goals);
    const persistedSnapshots: VariantGoalSnapshotDTO[] = [];
    const guardrailInputs: GuardrailEvaluationInput[] = [];
    let primary: PrimaryGoalContext | null = null;

    for (const goal of batch.Goals) {
      const metricInputs = await this.buildGoalMetricInputs(
        md,
        rv,
        splitTest,
        batch.Variants,
        goal,
        assignmentsByVariant,
        batch.HumanEvents,
        commsActivities,
        commsLogsById,
        options,
        manualGoalMetrics,
      );
      const statsOptions: ComputeGoalStatisticsOptions = {
        Direction: goal.Direction,
        CredibleLevel: splitTest.ConfidenceThreshold || DEFAULT_CONFIDENCE_THRESHOLD,
        Seed: options.Seed ?? HashStringToSeed(`${splitTest.ID}:${goal.ID}`),
        RopeHalfWidth: ropeHalfWidth,
      };
      const detailed = ComputeGoalStatisticsDetailed(
        metricInputs.map((m) => ({ ...m, IsEliminated: eliminatedIds.Has(m.VariantID) })),
        statsOptions,
      );
      const goalSnapshots = await this.persistGoalSnapshots(md, splitTest.ID, goal, detailed.Variants, now, options);
      persistedSnapshots.push(...goalSnapshots);

      if (optimizationGoal && UUIDsEqual(goal.ID, optimizationGoal.ID) && !primary) {
        primary = {
          State: toPrimaryGoalState(detailed),
          Direction: goal.Direction,
          MetricInputs: metricInputs,
          StatsOptions: statsOptions,
        };
      }
      if (goal.GoalRole === 'Guardrail' && goal.GuardrailKillThreshold != null) {
        guardrailInputs.push(this.buildGuardrailEvaluationInput(splitTest, goal, goalSnapshots, variantsById));
      }
    }

    return {
      Snapshots: persistedSnapshots,
      GuardrailInputs: guardrailInputs,
      Primary: primary,
    };
  }

  private buildGuardrailEvaluationInput(
    splitTest: MJSplitTestEntity,
    goal: GoalProjection,
    goalSnapshots: readonly VariantGoalSnapshotDTO[],
    variantsById: UUIDMap<MJSplitTestVariantEntity>,
  ): GuardrailEvaluationInput {
    const goalConfig = this.parseGoalConfig(goal);
    const customMinSample = goalConfig?.Custom?.['MinSampleSize'];
    const guardrailMinSample =
      typeof customMinSample === 'number' && Number.isFinite(customMinSample) && customMinSample >= 1
        ? Math.floor(customMinSample)
        : (splitTest.MinSampleSizePerVariant ?? DEFAULT_MIN_SAMPLE_SIZE);
    return {
      GoalID: goal.ID,
      GoalName: goal.Name,
      Direction: goal.Direction,
      GuardrailKillThreshold: goal.GuardrailKillThreshold ?? 0,
      MinSampleSize: guardrailMinSample,
      UseCredibleIntervalBound: goalConfig?.Custom?.['UseCredibleIntervalBound'] === true,
      Variants: goalSnapshots.map((s) => ({
        VariantID: s.SplitTestVariantID,
        VariantKey: s.VariantKey,
        IsHoldout: variantsById.Get(s.SplitTestVariantID)?.IsHoldout ?? false,
        ExposedCount: s.ExposedCount,
        ConversionRate: s.ConversionRate,
        CredibleIntervalLow: s.CredibleIntervalLow,
        CredibleIntervalHigh: s.CredibleIntervalHigh,
      })),
    };
  }

  private async applyRunningGuardrailKillSwitch(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    guardrailInputs: readonly GuardrailEvaluationInput[],
    config: MJSplitTestEntity_ISplitTestConfiguration | null,
    isRunning: boolean,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<{
    SplitTest: MJSplitTestEntity;
    Killed: boolean;
    KillReason: string | null;
    BreachedGuardrails: GuardrailBreachInfo[];
  }> {
    const breachedGuardrails = EvaluateGuardrailBreaches(guardrailInputs);
    let currentTest = splitTest;
    let killed = currentTest.Status === 'Killed';
    let killReason: string | null = currentTest.KillReason ?? null;

    if (isRunning && breachedGuardrails.length > 0 && config?.AutoKillOnGuardrailBreach !== false) {
      // Reload immediately before lifecycle mutation so concurrent pauses/completions are never overwritten.
      currentTest = await this.loadSplitTest(rv, splitTest.ID, undefined, options, true);
      if (currentTest.Status !== 'Running') {
        return {
          SplitTest: currentTest,
          Killed: currentTest.Status === 'Killed',
          KillReason: currentTest.KillReason ?? null,
          BreachedGuardrails: breachedGuardrails,
        };
      }
      killReason = FormatGuardrailKillReason(breachedGuardrails);
      currentTest.Status = 'Killed';
      currentTest.KillReason = killReason;
      currentTest.EndedAt = currentTest.EndedAt ?? now;
      await this.saveEntityOrThrow(currentTest, 'MJ: Split Tests');
      killed = true;
    }

    return { SplitTest: currentTest, Killed: killed, KillReason: killReason, BreachedGuardrails: breachedGuardrails };
  }

  /**
   * Running-test elimination → bandit re-weighting → auto-promotion, as ONE atomic unit.
   *
   * The test and every variant are reloaded (cache bypassed) inside a single entity transaction, and
   * all decisions are re-validated against that fresh state before anything is committed. When the
   * arm membership changed since the statistics were computed (a concurrent drop/restore), the pass
   * is skipped rather than acting — or promoting — on stale membership. Whenever arms are eliminated
   * mid-pass, primary-goal statistics are recomputed over the survivors so P(best), expected loss,
   * and the decision used for promotion stay mutually consistent.
   */
  private async applyRunningBanditAndAutoPromote(
    rv: RunView,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    inputs: BanditPassInputs,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<BanditPassOutcome> {
    const idle = this.buildIdleBanditOutcome(splitTest, variants, inputs);
    const primary = inputs.Primary;
    if (!inputs.CanMutateRunningTest || !primary) {
      return idle;
    }
    const txProvider = this.asTransactionalProvider(this.resolveProvider(options));
    return RunInEntityTransaction(txProvider, async () => {
      const freshTest = await this.loadSplitTest(rv, splitTest.ID, undefined, options, true);
      if (freshTest.Status !== 'Running') {
        return { ...idle, SplitTest: freshTest };
      }
      const freshVariants = await this.loadVariantsForUpdate(rv, freshTest.ID, options);
      if (!this.hasSameLifecycleMembership(variants, freshVariants)) {
        return this.buildIdleBanditOutcome(freshTest, freshVariants, inputs);
      }
      return this.runBanditPassOnFreshState(freshTest, freshVariants, primary, inputs, now, options);
    });
  }

  private buildIdleBanditOutcome(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    inputs: BanditPassInputs,
  ): BanditPassOutcome {
    return {
      SplitTest: splitTest,
      BanditWeightsUpdated: false,
      UpdatedWeights: [],
      EliminatedVariants: [],
      InBurnIn: this.isSurvivingInBurnIn(variants, inputs),
      PrimaryDecision: inputs.Primary?.State.Decision ?? null,
    };
  }

  private isSurvivingInBurnIn(variants: readonly MJSplitTestVariantEntity[], inputs: BanditPassInputs): boolean {
    return this.filterSurvivingActiveVariants(variants).some(
      (v) => (inputs.ExposedByVariant.Get(v.ID) ?? 0) < inputs.MinSample,
    );
  }

  /** True when `fresh` has exactly the same arms as `expected`, with the same holdout and elimination state. */
  private hasSameLifecycleMembership(
    expected: readonly MJSplitTestVariantEntity[],
    fresh: readonly MJSplitTestVariantEntity[],
  ): boolean {
    if (expected.length !== fresh.length) {
      return false;
    }
    const freshById = IndexByUUID(fresh, (v) => v.ID);
    return expected.every((v) => {
      const match = freshById.Get(v.ID);
      return (
        match != null &&
        match.IsHoldout === v.IsHoldout &&
        IsVariantEliminated(match.Configuration) === IsVariantEliminated(v.Configuration)
      );
    });
  }

  /** Runs elimination, bandit weighting, and promotion over freshly loaded (in-transaction) state. */
  private async runBanditPassOnFreshState(
    splitTest: MJSplitTestEntity,
    variants: MJSplitTestVariantEntity[],
    primary: PrimaryGoalContext,
    inputs: BanditPassInputs,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<BanditPassOutcome> {
    const mutation = this.applyEliminationAndBanditWeights(splitTest, variants, primary, inputs, now, options);
    await this.saveVariants(mutation.Changed);

    const inBurnIn = this.isSurvivingInBurnIn(variants, inputs);
    let finalTest = splitTest;
    if (!inBurnIn && inputs.Config?.AutoPromoteWinner === true) {
      const surviving = this.filterSurvivingActiveVariants(variants);
      finalTest = await this.tryAutoPromoteWinner(splitTest, surviving, mutation.State, inputs.BanditConfig, now);
    }
    return {
      SplitTest: finalTest,
      BanditWeightsUpdated: mutation.UpdatedWeights.length > 0,
      UpdatedWeights: mutation.UpdatedWeights,
      EliminatedVariants: mutation.Eliminated,
      InBurnIn: inBurnIn,
      PrimaryDecision: mutation.State.Decision,
    };
  }

  /**
   * Applies auto-elimination then bandit re-weighting in memory, recomputing primary-goal statistics
   * over the surviving arms after each step that eliminated something.
   */
  private applyEliminationAndBanditWeights(
    splitTest: MJSplitTestEntity,
    variants: MJSplitTestVariantEntity[],
    primary: PrimaryGoalContext,
    inputs: BanditPassInputs,
    now: Date,
    options: SplitTestExecutionOptions,
  ): VariantMutationOutcome & { State: PrimaryGoalState } {
    const changed = new UUIDMap<MJSplitTestVariantEntity>();
    let state = primary.State;
    const elimination = this.applyAutoElimination(variants, state, inputs, now);
    elimination.Changed.forEach((v) => changed.Set(v.ID, v));
    if (elimination.Eliminated.length > 0) {
      state = this.recomputePrimaryGoalState(primary, variants);
    }
    let updatedWeights = elimination.UpdatedWeights;
    const eliminated = [...elimination.Eliminated];
    if (ResolveBanditAlgorithm(splitTest.PartitionStrategy) !== null) {
      const seed = options.Seed ?? HashStringToSeed(`${splitTest.ID}:bandit`);
      const bandit = this.computeBanditWeights(splitTest, variants, state, primary.Direction, inputs, seed, now);
      bandit.Changed.forEach((v) => changed.Set(v.ID, v));
      updatedWeights = this.mergeWeightUpdates(updatedWeights, bandit.UpdatedWeights);
      eliminated.push(...bandit.Eliminated);
      if (bandit.Eliminated.length > 0) {
        state = this.recomputePrimaryGoalState(primary, variants);
      }
    }
    return { Changed: [...changed.Values()], UpdatedWeights: updatedWeights, Eliminated: eliminated, State: state };
  }

  /** Recomputes primary-goal statistics with the variants' CURRENT elimination state. */
  private recomputePrimaryGoalState(
    primary: PrimaryGoalContext,
    variants: readonly MJSplitTestVariantEntity[],
  ): PrimaryGoalState {
    const eliminatedIds = new UUIDSet(variants.filter((v) => IsVariantEliminated(v.Configuration)).map((v) => v.ID));
    const detailed = ComputeGoalStatisticsDetailed(
      primary.MetricInputs.map((m) => ({ ...m, IsEliminated: eliminatedIds.Has(m.VariantID) })),
      primary.StatsOptions,
    );
    return toPrimaryGoalState(detailed);
  }

  /** Non-holdout, non-eliminated variants (the arms competing for new traffic). */
  private filterSurvivingActiveVariants(variants: readonly MJSplitTestVariantEntity[]): MJSplitTestVariantEntity[] {
    return variants.filter((v) => !v.IsHoldout && !IsVariantEliminated(v.Configuration));
  }

  /** Same as {@link filterSurvivingActiveVariants}, falling back to all non-holdout variants when every arm is eliminated. */
  private resolveServableActiveVariants(variants: readonly MJSplitTestVariantEntity[]): MJSplitTestVariantEntity[] {
    const surviving = this.filterSurvivingActiveVariants(variants);
    return surviving.length > 0 ? surviving : variants.filter((v) => !v.IsHoldout);
  }

  /** Merges a later weight pass into an earlier one, keeping the earliest `PreviousWeight` per variant. */
  private mergeWeightUpdates(
    first: readonly BanditWeightUpdateInfo[],
    second: readonly BanditWeightUpdateInfo[],
  ): BanditWeightUpdateInfo[] {
    const merged = new UUIDMap<BanditWeightUpdateInfo>();
    for (const update of [...first, ...second]) {
      const existing = merged.Get(update.VariantID);
      merged.Set(update.VariantID, existing ? { ...existing, NewWeight: update.NewWeight } : { ...update });
    }
    return [...merged.Values()];
  }

  private buildPrimaryArms(
    variants: readonly MJSplitTestVariantEntity[],
    primaryStats: UUIDMap<PrimaryArmStat>,
    exposedByVariant: UUIDMap<number>,
  ): BanditArmState[] {
    return variants.map((v) => {
      const stat = primaryStats.Get(v.ID);
      return {
        VariantID: v.ID,
        VariantKey: v.VariantKey,
        IsHoldout: v.IsHoldout,
        IsControl: v.IsControl,
        IsEliminated: IsVariantEliminated(v.Configuration),
        TrafficWeight: v.TrafficWeight,
        ExposedCount: stat?.ExposedCount ?? exposedByVariant.Get(v.ID) ?? 0,
        ConversionsCount: stat?.ConversionsCount ?? 0,
        BayesianProbBeatBest: stat?.BayesianProbBeatBest ?? null,
        AlphaPrior: v.AlphaPrior,
        BetaPrior: v.BetaPrior,
      };
    });
  }

  /**
   * Per-arm `P(best) < AutoEliminateThreshold` auto-elimination (any partition strategy), applied in
   * memory: eliminated arms are marked in `Configuration`, set to `TrafficWeight = 0`, and their
   * weight is redistributed across the surviving active arms.
   */
  private applyAutoElimination(
    variants: readonly MJSplitTestVariantEntity[],
    state: PrimaryGoalState,
    inputs: BanditPassInputs,
    now: Date,
  ): VariantMutationOutcome {
    const banditConfig = inputs.BanditConfig;
    if (banditConfig.AutoEliminateThreshold == null) {
      return NO_VARIANT_MUTATIONS;
    }
    const candidates = EvaluateEliminationCandidates(
      this.buildPrimaryArms(variants, state.Stats, inputs.ExposedByVariant),
      {
        AutoEliminateThreshold: banditConfig.AutoEliminateThreshold,
        MinSampleSizeBeforeElimination: banditConfig.MinSampleSizeBeforeElimination ?? inputs.MinSample,
        ProtectControlFromElimination: banditConfig.ProtectControlFromElimination,
      },
    );
    if (candidates.length === 0) {
      return NO_VARIANT_MUTATIONS;
    }
    return this.applyEliminationToVariants(
      variants,
      candidates.map((c) => ({ VariantID: c.VariantID, ProbBeatBest: c.ProbBeatBest })),
      'bayesian_prob_below_threshold',
      now,
    );
  }

  /**
   * Marks `targets` eliminated in memory (Configuration + `TrafficWeight = 0`) and redistributes their
   * weight proportionally across the remaining surviving active variants. Returns the changed entities.
   */
  private applyEliminationToVariants(
    variants: readonly MJSplitTestVariantEntity[],
    targets: ReadonlyArray<{ VariantID: string; ProbBeatBest: number | null }>,
    reason: EliminatedVariantInfo['EliminationReason'],
    now: Date,
  ): VariantMutationOutcome {
    const targetIds = new UUIDSet(targets.map((t) => t.VariantID));
    const survivors = this.filterSurvivingActiveVariants(variants).filter((v) => !targetIds.Has(v.ID));
    const targetVariants = variants.filter((v) => targetIds.Has(v.ID));
    const plan = PlanDropWeights(survivors, targetVariants);
    const probById = new UUIDMap<number | null>(targets.map((t) => [t.VariantID, t.ProbBeatBest]));
    const eliminatedAt = now.toISOString();

    const updatedWeights: BanditWeightUpdateInfo[] = [];
    const eliminated: EliminatedVariantInfo[] = [];
    targetVariants.forEach((variant, i) => {
      const info: EliminatedVariantInfo = {
        VariantID: variant.ID,
        VariantKey: variant.VariantKey,
        EliminatedAt: eliminatedAt,
        EliminationReason: reason,
        EliminationProbBeatBest: probById.Get(variant.ID) ?? null,
        PreviousTrafficWeight: plan.PreviousWeights[i],
      };
      variant.Configuration = BuildEliminatedVariantConfiguration(variant.Configuration, info);
      updatedWeights.push(this.setVariantWeight(variant, 0));
      eliminated.push(info);
    });
    survivors.forEach((survivor, i) => updatedWeights.push(this.setVariantWeight(survivor, plan.SurvivorWeights[i])));
    return { Changed: [...targetVariants, ...survivors], UpdatedWeights: updatedWeights, Eliminated: eliminated };
  }

  private setVariantWeight(variant: MJSplitTestVariantEntity, nextWeight: number): BanditWeightUpdateInfo {
    const previous = variant.TrafficWeight;
    variant.TrafficWeight = nextWeight;
    return { VariantID: variant.ID, VariantKey: variant.VariantKey, PreviousWeight: previous, NewWeight: nextWeight };
  }

  /** Saves variant entities in order; callers run this inside their own entity transaction. */
  private async saveVariants(variants: readonly MJSplitTestVariantEntity[]): Promise<void> {
    for (const variant of variants) {
      await this.saveEntityOrThrow(variant, 'MJ: Split Test Variants');
    }
  }

  private async loadResultsBatchInputs(
    rv: RunView,
    splitTestId: string,
    options: SplitTestExecutionOptions,
  ): Promise<{
    Variants: MJSplitTestVariantEntity[];
    Goals: GoalProjection[];
    Snapshots: SnapshotProjection[];
  }> {
    const escapedId = EscapeSQLString(splitTestId);
    const [variantsRes, goalsRes, snapshotsRes] = await rv.RunViews<ResultsBatchRow>(
      [
        {
          EntityName: 'MJ: Split Test Variants',
          ExtraFilter: `SplitTestID = '${escapedId}'`,
          OrderBy: 'VariantKey ASC',
          IgnoreMaxRows: true,
          ResultType: 'entity_object',
        },
        {
          EntityName: 'MJ: Split Test Goals',
          ExtraFilter: `SplitTestID = '${escapedId}'`,
          OrderBy: 'Name ASC',
          Fields: GOAL_PROJECTION_FIELDS,
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: Split Test Snapshots',
          ExtraFilter: `SplitTestID = '${escapedId}'`,
          OrderBy: 'SnapshotAt DESC',
          Fields: SNAPSHOT_PROJECTION_FIELDS,
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
      ],
      options.ContextUser,
    );
    if (!variantsRes.Success) {
      throw new Error(`Failed to load variants for split test '${splitTestId}': ${variantsRes.ErrorMessage}`);
    }
    if (!goalsRes.Success) {
      throw new Error(`Failed to load goals for split test '${splitTestId}': ${goalsRes.ErrorMessage}`);
    }
    if (!snapshotsRes.Success) {
      throw new Error(`Failed to load snapshots for split test '${splitTestId}': ${snapshotsRes.ErrorMessage}`);
    }
    return {
      Variants: variantsRes.Results as MJSplitTestVariantEntity[],
      Goals: goalsRes.Results as GoalProjection[],
      Snapshots: snapshotsRes.Results as SnapshotProjection[],
    };
  }

  private buildGoalResultsSummary(
    goal: GoalProjection,
    variants: readonly MJSplitTestVariantEntity[],
    latestByPair: Map<string, SnapshotProjection>,
  ): GoalResultsSummary {
    let latestAt: Date | null = null;
    const variantSummaries: VariantResultsSummary[] = variants.map((variant) => {
      const snap = latestByPair.get(this.snapshotPairKey(variant.ID, goal.ID));
      const elimination = ParseVariantEliminationInfo(variant.Configuration);
      if (snap) {
        const snapDate = snap.SnapshotAt instanceof Date ? snap.SnapshotAt : new Date(snap.SnapshotAt);
        if (!latestAt || snapDate.getTime() > latestAt.getTime()) {
          latestAt = snapDate;
        }
      }
      return {
        VariantID: variant.ID,
        VariantKey: variant.VariantKey,
        Name: variant.Name,
        IsControl: variant.IsControl,
        IsHoldout: variant.IsHoldout,
        TrafficWeight: variant.TrafficWeight,
        TargetListID: variant.TargetListID ?? null,
        PredictedScore: variant.PredictedScore ?? null,
        AssignedCount: snap?.AssignedCount ?? 0,
        ExposedCount: snap?.ExposedCount ?? 0,
        ConversionsCount: snap?.ConversionsCount ?? 0,
        ValueSum: snap?.ValueSum ?? 0,
        ConversionRate: snap?.ConversionRate ?? 0,
        BayesianProbBeatBest: snap?.BayesianProbBeatBest ?? null,
        FrequentistPValue: snap?.FrequentistPValue ?? null,
        CredibleIntervalLow: snap?.CredibleIntervalLow ?? null,
        CredibleIntervalHigh: snap?.CredibleIntervalHigh ?? null,
        ExpectedLoss: null,
        Eliminated: elimination.Eliminated,
        EliminationReason: elimination.EliminationReason,
        EliminatedAt: elimination.EliminatedAt,
        EliminationProbBeatBest: elimination.EliminationProbBeatBest,
      };
    });

    return {
      GoalID: goal.ID,
      GoalName: goal.Name,
      GoalRole: goal.GoalRole,
      GoalKind: goal.GoalKind,
      Direction: goal.Direction,
      GuardrailKillThreshold: goal.GuardrailKillThreshold ?? null,
      LatestSnapshotAt: latestAt,
      Variants: variantSummaries,
      Decision: null,
    };
  }

  /**
   * Recomputes every competitive metric — `BayesianProbBeatBest`, `ExpectedLoss`, and goal-level
   * decision metrics (value remaining, ROPE) — together from the latest snapshot counts against the
   * CURRENT arm membership (same deterministic seed as snapshot computation). Stored snapshot P(best)
   * values may predate a drop/restore, so they are never mixed with recomputed loss/decision values;
   * eliminated and holdout arms report `null`. Also returns full-precision expected loss for the
   * stopping rule.
   */
  private attachGoalDecisionMetrics(
    summary: GoalResultsSummary,
    variants: readonly MJSplitTestVariantEntity[],
    splitTest: MJSplitTestEntity,
    banditConfig: SplitTestBanditConfig,
    options: SplitTestExecutionOptions,
  ): { Summary: GoalResultsSummary; RawExpectedLoss: UUIDMap<number> } {
    if (summary.LatestSnapshotAt === null || summary.Variants.length === 0) {
      return { Summary: summary, RawExpectedLoss: new UUIDMap<number>() };
    }
    const variantsById = IndexByUUID(variants, (v) => v.ID);
    const inputs: VariantGoalMetricInput[] = summary.Variants.map((v) => ({
      VariantID: v.VariantID,
      VariantKey: v.VariantKey,
      IsControl: v.IsControl,
      IsHoldout: v.IsHoldout,
      IsEliminated: v.Eliminated === true,
      AssignedCount: v.AssignedCount,
      ExposedCount: v.ExposedCount,
      ConversionsCount: v.ConversionsCount,
      ValueSum: v.ValueSum,
      AlphaPrior: variantsById.Get(v.VariantID)?.AlphaPrior ?? null,
      BetaPrior: variantsById.Get(v.VariantID)?.BetaPrior ?? null,
    }));
    const detailed = ComputeGoalStatisticsDetailed(inputs, {
      Direction: summary.Direction,
      CredibleLevel: splitTest.ConfidenceThreshold || DEFAULT_CONFIDENCE_THRESHOLD,
      Seed: options.Seed ?? HashStringToSeed(`${splitTest.ID}:${summary.GoalID}`),
      RopeHalfWidth: banditConfig.RopeHalfWidth ?? null,
    });
    const statsById = IndexByUUID(detailed.Variants, (v) => v.VariantID);
    const recomputed: GoalResultsSummary = {
      ...summary,
      Variants: summary.Variants.map((v) => {
        const stat = statsById.Get(v.VariantID);
        return {
          ...v,
          BayesianProbBeatBest: stat?.BayesianProbBeatBest ?? null,
          ExpectedLoss: stat?.ExpectedLoss ?? null,
        };
      }),
      Decision: detailed.Decision,
    };
    return { Summary: recomputed, RawExpectedLoss: detailed.RawExpectedLossByVariant };
  }

  private resolveRecommendedWinner(
    splitTest: MJSplitTestEntity,
    primaryResult: { Summary: GoalResultsSummary; RawExpectedLoss: UUIDMap<number> } | null,
    minSample: number,
    banditConfig: SplitTestBanditConfig,
  ): { HasReachedMinSampleSize: boolean; RecommendedWinnerVariantID: string | null } {
    const activePrimaryVariants = (primaryResult?.Summary.Variants ?? []).filter(
      (v) => !v.IsHoldout && v.Eliminated !== true,
    );
    const hasReachedMinSample =
      activePrimaryVariants.length > 0 && activePrimaryVariants.every((v) => v.ExposedCount >= minSample);

    let recommendedWinnerId: string | null = splitTest.WinnerVariantID ?? null;
    if (!recommendedWinnerId && hasReachedMinSample && splitTest.Status !== 'Killed') {
      const threshold = splitTest.ConfidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;
      const rawLoss = primaryResult?.RawExpectedLoss ?? new UUIDMap<number>();
      recommendedWinnerId = this.selectWinnerByDecisionRules(
        activePrimaryVariants.map((v) => ({
          VariantID: v.VariantID,
          BayesianProbBeatBest: v.BayesianProbBeatBest,
          ExpectedLoss: rawLoss.Get(v.VariantID) ?? null,
        })),
        threshold,
        banditConfig.ExpectedLossThreshold ?? null,
      );
    }

    return {
      HasReachedMinSampleSize: hasReachedMinSample,
      RecommendedWinnerVariantID: recommendedWinnerId,
    };
  }

  private selectBestWinningVariantId(
    candidates: ReadonlyArray<{ VariantID: string; BayesianProbBeatBest: number | null }>,
    threshold: number,
  ): string | null {
    let bestVariantId: string | null = null;
    let bestProb = Number.NEGATIVE_INFINITY;
    let isExactTie = false;

    for (const candidate of candidates) {
      const prob = candidate.BayesianProbBeatBest;
      if (prob == null || !Number.isFinite(prob)) {
        continue;
      }
      if (prob > bestProb) {
        bestProb = prob;
        bestVariantId = candidate.VariantID;
        isExactTie = false;
      } else if (prob === bestProb) {
        isExactTie = true;
      }
    }

    if (bestVariantId === null || isExactTie || bestProb < threshold) {
      return null;
    }
    return bestVariantId;
  }

  private async loadHumanCommsActivities(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    goals: readonly GoalProjection[],
    assignments: readonly AssignmentProjection[],
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<{
    activities: CommsActivityProjection[];
    logsById: UUIDMap<CommsLogProjection>;
    excludedMachineCount: number;
  }> {
    const holdoutVariantIds = new UUIDSet(variants.filter((v) => v.IsHoldout).map((v) => v.ID));
    const eligibleAssignments = assignments.filter(
      (a) => ((a.ExposureCount ?? 0) > 0 || holdoutVariantIds.Has(a.SplitTestVariantID)) && a.RecordID,
    );
    if (eligibleAssignments.length === 0) {
      return { activities: [], logsById: new UUIDMap<CommsLogProjection>(), excludedMachineCount: 0 };
    }

    const activeVariants = variants.filter((v) => !v.IsHoldout);
    const scope = this.collectCommsSendLinkageScope(md, splitTest, activeVariants, goals);
    const logsById = await this.loadScopedCommsLogs(rv, splitTest.ID, eligibleAssignments, scope, options);
    const uniqueLogIds = Array.from(logsById.Keys());
    if (uniqueLogIds.length === 0) {
      return { activities: [], logsById, excludedMachineCount: 0 };
    }

    const windowMs = (splitTest.AttributionWindowHours ?? DEFAULT_ATTRIBUTION_WINDOW_HOURS) * MS_PER_HOUR;
    const windowStart = this.resolveCommsWindowStart(splitTest, eligibleAssignments, now);
    const windowEnd = new Date(now.getTime() + windowMs);
    const timeClause = `OccurredAt >= '${EscapeSQLString(windowStart.toISOString())}' AND OccurredAt <= '${EscapeSQLString(windowEnd.toISOString())}'`;
    const eventTypeClause =
      scope.EventTypes.length > 0
        ? ` AND EventType IN (${scope.EventTypes.map((t) => `'${EscapeSQLString(t)}'`).join(', ')})`
        : '';

    const activities: CommsActivityProjection[] = [];
    let sqlMachineCount = 0;
    let inMemoryExcluded = 0;

    for (let offset = 0; offset < uniqueLogIds.length; offset += STRATA_BATCH_SIZE) {
      const batch = uniqueLogIds.slice(offset, offset + STRATA_BATCH_SIZE);
      const idList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const baseScope = `CommunicationLogID IN (${idList}) AND ${timeClause}${eventTypeClause}`;

      const [humanRes, machineCountRes] = await rv.RunViews<CommsActivityProjection>(
        [
          {
            EntityName: 'MJ: Communication Activities',
            ExtraFilter: `${baseScope} AND IsMachineEvent = 0`,
            Fields: ['ID', 'CommunicationLogID', 'EventType', 'IsMachineEvent', 'OccurredAt'],
            IgnoreMaxRows: true,
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Communication Activities',
            ExtraFilter: `${baseScope} AND IsMachineEvent = 1`,
            ResultType: 'count_only',
          },
        ],
        options.ContextUser,
      );
      if (!humanRes.Success) {
        throw new Error(
          `Failed to load communication activities for split test '${splitTest.ID}': ${humanRes.ErrorMessage}`,
        );
      }
      if (!machineCountRes.Success) {
        throw new Error(
          `Failed to count machine communication activities for split test '${splitTest.ID}': ${machineCountRes.ErrorMessage}`,
        );
      }

      sqlMachineCount += machineCountRes.TotalRowCount ?? 0;
      for (const act of humanRes.Results) {
        if (act.IsMachineEvent) {
          inMemoryExcluded += 1;
        } else {
          activities.push(act);
        }
      }
    }

    return {
      activities,
      logsById,
      excludedMachineCount: inMemoryExcluded > 0 ? inMemoryExcluded : sqlMachineCount,
    };
  }

  private resolveCommsWindowStart(
    splitTest: MJSplitTestEntity,
    exposedAssignments: readonly AssignmentProjection[],
    now: Date,
  ): Date {
    if (splitTest.StartedAt) {
      return new Date(splitTest.StartedAt);
    }
    let earliestMs = now.getTime();
    for (const assignment of exposedAssignments) {
      const ts = assignment.FirstExposedAt ?? assignment.AssignedAt;
      if (ts) {
        const ms = new Date(ts).getTime();
        if (Number.isFinite(ms) && ms < earliestMs) {
          earliestMs = ms;
        }
      }
    }
    return new Date(earliestMs);
  }

  private collectCommsSendLinkageScope(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    activeVariants: readonly MJSplitTestVariantEntity[],
    goals: readonly GoalProjection[],
  ): CommsSendLinkageScope {
    const runIds = new UUIDSet();
    const senderIds = new UUIDSet();
    const providerIds = new UUIDSet();
    const logIds = new UUIDSet();
    const eventTypes = new Set<string>();

    const testLevel = this.collectTestLevelCommsScope(md, splitTest, activeVariants, runIds, senderIds, providerIds, logIds);
    const commsGoals = goals.filter((g) => g.GoalKind === 'Comms Activity');
    let allGoalsSpecifyRunScope = commsGoals.length > 0;
    let allGoalsSpecifySenderScope = commsGoals.length > 0;
    let allGoalsSpecifyLogScope = commsGoals.length > 0;

    for (const goal of commsGoals) {
      const gCfg = this.parseGoalConfig(goal);
      if (gCfg?.CommsEventType) {
        eventTypes.add(gCfg.CommsEventType);
      }
      const goalFlags = gCfg?.Custom
        ? this.mergeCustomLinkageIntoScope(gCfg.Custom, activeVariants, runIds, senderIds, providerIds, logIds)
        : { HasCompleteRunScope: false, HasSenderScope: false, HasLogScope: false };
      if (!testLevel.HasCompleteRunScope && !goalFlags.HasCompleteRunScope) {
        allGoalsSpecifyRunScope = false;
      }
      if (!testLevel.HasSenderScope && !goalFlags.HasSenderScope) {
        allGoalsSpecifySenderScope = false;
      }
      if (!testLevel.HasLogScope && !goalFlags.HasLogScope) {
        allGoalsSpecifyLogScope = false;
      }
    }

    return {
      RunIds: Array.from(runIds),
      SenderIds: Array.from(senderIds),
      ProviderIds: Array.from(providerIds),
      LogIds: Array.from(logIds),
      EventTypes: Array.from(eventTypes),
      AllGoalsSpecifyRunScope: allGoalsSpecifyRunScope && runIds.Size > 0,
      AllGoalsSpecifySenderScope: allGoalsSpecifySenderScope && senderIds.Size > 0,
      AllGoalsSpecifyLogScope: allGoalsSpecifyLogScope && logIds.Size > 0,
      HasAnyExplicitLinkage:
        runIds.Size > 0 || senderIds.Size > 0 || providerIds.Size > 0 || logIds.Size > 0,
    };
  }

  private collectTestLevelCommsScope(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    activeVariants: readonly MJSplitTestVariantEntity[],
    runIds: UUIDSet,
    senderIds: UUIDSet,
    providerIds: UUIDSet,
    logIds: UUIDSet,
  ): { HasCompleteRunScope: boolean; HasSenderScope: boolean; HasLogScope: boolean } {
    const commRunsEntity = md.EntityByName('MJ: Communication Runs');
    let hasCompleteRunScope = false;
    if (
      commRunsEntity &&
      splitTest.OwnerEntityID &&
      splitTest.OwnerRecordID &&
      UUIDsEqual(splitTest.OwnerEntityID, commRunsEntity.ID)
    ) {
      runIds.Add(splitTest.OwnerRecordID);
      hasCompleteRunScope = true;
    }

    const testCustom = this.parseSplitTestConfig(splitTest)?.Custom;
    const customFlags = testCustom
      ? this.mergeCustomLinkageIntoScope(testCustom, activeVariants, runIds, senderIds, providerIds, logIds)
      : { HasCompleteRunScope: false, HasSenderScope: false, HasLogScope: false };
    return {
      HasCompleteRunScope: hasCompleteRunScope || customFlags.HasCompleteRunScope,
      HasSenderScope: customFlags.HasSenderScope,
      HasLogScope: customFlags.HasLogScope,
    };
  }

  private hasCompleteCommsRunScope(
    linkage: ParsedCustomCommsLinkage,
    activeVariants: readonly MJSplitTestVariantEntity[],
  ): boolean {
    if (linkage.RunIds.Size > 0) {
      return true;
    }
    if (activeVariants.length === 0 || linkage.VariantRunIds.size === 0) {
      return false;
    }
    return activeVariants.every(
      (v) =>
        linkage.VariantRunIds.has(v.VariantKey.toLowerCase()) ||
        linkage.VariantRunIds.has(v.ID.toLowerCase()),
    );
  }

  private mergeCustomLinkageIntoScope(
    custom: SplitTestCustomBag,
    activeVariants: readonly MJSplitTestVariantEntity[],
    runIds: UUIDSet,
    senderIds: UUIDSet,
    providerIds: UUIDSet,
    logIds: UUIDSet,
  ): { HasCompleteRunScope: boolean; HasSenderScope: boolean; HasLogScope: boolean } {
    const linkage = this.parseCustomCommsLinkage(custom);
    for (const id of linkage.RunIds) {
      runIds.Add(id);
    }
    for (const id of linkage.VariantRunIds.values()) {
      runIds.Add(id);
    }
    if (linkage.SenderId) {
      senderIds.Add(linkage.SenderId);
    }
    if (linkage.ProviderId) {
      providerIds.Add(linkage.ProviderId);
    }
    for (const id of linkage.LogIds) {
      logIds.Add(id);
    }
    return {
      HasCompleteRunScope: this.hasCompleteCommsRunScope(linkage, activeVariants),
      HasSenderScope: linkage.SenderId !== null,
      HasLogScope: linkage.LogIds.Size > 0,
    };
  }

  private parseCustomCommsLinkage(custom: SplitTestCustomBag): ParsedCustomCommsLinkage {
    const runIds = new UUIDSet();
    const singleRunId = this.readNonEmptyString(custom['CommunicationRunID']);
    if (singleRunId) {
      runIds.Add(singleRunId);
    }
    for (const id of this.readNonEmptyStringArray(custom['CommunicationRunIDs'])) {
      runIds.Add(id);
    }

    const variantRunIds = new Map<string, string>();
    const rawVariantRuns = custom['VariantRunIDs'];
    if (typeof rawVariantRuns === 'object' && rawVariantRuns !== null && !Array.isArray(rawVariantRuns)) {
      for (const [key, value] of Object.entries(rawVariantRuns)) {
        const trimmedKey = key.trim();
        const trimmed = this.readNonEmptyString(value);
        if (trimmedKey && trimmed) {
          variantRunIds.set(trimmedKey.toLowerCase(), trimmed);
        }
      }
    }

    const logIds = new UUIDSet();
    for (const id of this.readNonEmptyStringArray(custom['CommunicationLogIDs'])) {
      logIds.Add(id);
    }

    return {
      RunIds: runIds,
      VariantRunIds: variantRunIds,
      SenderId: this.readNonEmptyString(custom['CommunicationSenderID']),
      ProviderId: this.readNonEmptyString(custom['CommunicationProviderID']),
      LogIds: logIds,
      TemplateId: this.readNonEmptyString(custom['TemplateID']),
    };
  }

  private readNonEmptyString(value: SplitTestCustomBagValue): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  }

  private readNonEmptyStringArray(value: SplitTestCustomBagValue): string[] {
    if (!Array.isArray(value)) {
      return [];
    }
    const out: string[] = [];
    for (const item of value) {
      const trimmed = this.readNonEmptyString(item);
      if (trimmed) {
        out.push(trimmed);
      }
    }
    return out;
  }

  private async loadScopedCommsLogs(
    rv: RunView,
    splitTestId: string,
    exposedAssignments: readonly AssignmentProjection[],
    scope: CommsSendLinkageScope,
    options: SplitTestExecutionOptions,
  ): Promise<UUIDMap<CommsLogProjection>> {
    const uniqueRecordIds = Array.from(
      new Set(exposedAssignments.map((a) => a.RecordID).filter((id): id is string => Boolean(id))),
    );
    const logsById = new UUIDMap<CommsLogProjection>();
    if (uniqueRecordIds.length === 0) {
      return logsById;
    }

    const extraClauses: string[] = [];
    if (scope.AllGoalsSpecifyLogScope && scope.LogIds.length > 0) {
      extraClauses.push(`ID IN (${scope.LogIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (scope.AllGoalsSpecifyRunScope && scope.RunIds.length > 0) {
      extraClauses.push(`CommunicationRunID IN (${scope.RunIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`);
    }
    if (scope.AllGoalsSpecifySenderScope && scope.SenderIds.length > 0) {
      extraClauses.push(
        scope.SenderIds.length === 1
          ? `CommunicationSenderID = '${EscapeSQLString(scope.SenderIds[0])}'`
          : `CommunicationSenderID IN (${scope.SenderIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
      );
    }
    const suffix = extraClauses.length > 0 ? ` AND ${extraClauses.join(' AND ')}` : '';

    for (let offset = 0; offset < uniqueRecordIds.length; offset += STRATA_BATCH_SIZE) {
      const batch = uniqueRecordIds.slice(offset, offset + STRATA_BATCH_SIZE);
      const recordList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
      const logRes = await rv.RunView<CommsLogProjection>(
        {
          EntityName: 'MJ: Communication Logs',
          ExtraFilter: `RecordID IN (${recordList})${suffix}`,
          Fields: [
            'ID',
            'CommunicationRunID',
            'CommunicationSenderID',
            'CommunicationProviderID',
            'EntityID',
            'RecordID',
            'CorrelationData',
          ],
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
        options.ContextUser,
      );
      if (!logRes.Success) {
        throw new Error(`Failed to load scoped communication logs: ${logRes.ErrorMessage}`);
      }
      for (const log of logRes.Results) {
        if (!log.ID) {
          continue;
        }
        // Fail closed: when no test-level or goal-level send linkage is configured, only retain logs
        // explicitly tagged with this test's SplitTestID in CorrelationData.
        if (!scope.HasAnyExplicitLinkage && !this.hasMatchingCorrelationSplitTestId(log, splitTestId)) {
          continue;
        }
        logsById.Set(log.ID, log);
      }
    }

    return logsById;
  }

  private async buildGoalMetricInputs(
    md: IMetadataProvider,
    rv: RunView,
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    goal: GoalProjection,
    assignmentsByVariant: UUIDMap<AssignmentProjection[]>,
    humanEvents: readonly EngagementEventProjection[],
    commsActivities: readonly CommsActivityProjection[],
    commsLogsById: UUIDMap<CommsLogProjection>,
    options: SplitTestExecutionOptions,
    manualGoalMetrics?: Record<string, { ConversionsCount: number; ValueSum?: number }>,
  ): Promise<VariantGoalMetricInput[]> {
    const goalConfig = this.parseGoalConfig(goal);
    const windowMs = (splitTest.AttributionWindowHours ?? DEFAULT_ATTRIBUTION_WINDOW_HOURS) * MS_PER_HOUR;

    const results: VariantGoalMetricInput[] = [];
    for (const variant of variants) {
      const variantAssignments = assignmentsByVariant.Get(variant.ID) ?? [];
      // Holdout subjects are intentionally unexposed: always force ExposedCount = 0 and measure
      // organic baseline conversions over all assigned holdout subjects anchored at AssignedAt.
      const exposedAssignments = variant.IsHoldout
        ? []
        : variantAssignments.filter((a) => (a.ExposureCount ?? 0) > 0);
      const exposedCount = variant.IsHoldout ? 0 : exposedAssignments.length;
      const eligibleAssignments = variant.IsHoldout ? variantAssignments : exposedAssignments;
      const denominatorCount = variant.IsHoldout ? variantAssignments.length : exposedCount;

      let conversionsCount = 0;
      let valueSum = 0;

      if (goal.GoalKind === 'Manual') {
        const manual =
          manualGoalMetrics?.[`${variant.ID}:${goal.ID}`] ??
          manualGoalMetrics?.[`${variant.VariantKey}:${goal.Name}`];
        conversionsCount = manual?.ConversionsCount ?? 0;
        valueSum = manual?.ValueSum ?? 0;
      } else if (goal.GoalKind === 'Engagement Event') {
        const matched = this.countEngagementGoalConversions(
          variant.ID,
          eligibleAssignments,
          humanEvents,
          goalConfig,
          windowMs,
          variant.IsHoldout,
        );
        conversionsCount = matched.ConversionsCount;
        valueSum = matched.ValueSum;
      } else if (goal.GoalKind === 'Comms Activity') {
        const matched = this.countCommsGoalConversions(
          md,
          splitTest,
          variant,
          eligibleAssignments,
          commsActivities,
          commsLogsById,
          goalConfig,
          windowMs,
        );
        conversionsCount = matched.ConversionsCount;
        valueSum = matched.ValueSum;
      } else if (goal.GoalKind === 'Entity Condition') {
        const matched = await this.countEntityConditionConversions(
          md,
          rv,
          eligibleAssignments,
          goalConfig,
          options,
        );
        conversionsCount = matched.ConversionsCount;
        valueSum = matched.ValueSum;
      }

      results.push({
        VariantID: variant.ID,
        VariantKey: variant.VariantKey,
        IsControl: variant.IsControl,
        IsHoldout: variant.IsHoldout,
        AssignedCount: variantAssignments.length,
        ExposedCount: exposedCount,
        ConversionsCount: Math.min(denominatorCount, conversionsCount),
        ValueSum: valueSum,
        AlphaPrior: variant.AlphaPrior,
        BetaPrior: variant.BetaPrior,
      });
    }
    return results;
  }

  private countEngagementGoalConversions(
    variantId: string,
    eligibleAssignments: readonly AssignmentProjection[],
    humanEvents: readonly EngagementEventProjection[],
    goalConfig: MJSplitTestEntity_ISplitTestGoalConfiguration | null,
    windowMs: number,
    isHoldout: boolean = false,
  ): { ConversionsCount: number; ValueSum: number } {
    const exposedBySubject = new Map<string, AssignmentProjection>();
    const exposedByVisitor = new UUIDMap<AssignmentProjection>();

    for (const assignment of eligibleAssignments) {
      exposedBySubject.set(this.normalizeSubjectMapKey(assignment.SubjectKey), assignment);
      if (assignment.VisitorID) {
        exposedByVisitor.Set(assignment.VisitorID, assignment);
      }
      if (assignment.PromotedFromVisitorID) {
        exposedByVisitor.Set(assignment.PromotedFromVisitorID, assignment);
      }
    }

    const convertedSubjects = new Set<string>();
    let valueSum = 0;

    for (const event of humanEvents) {
      if (event.IsMachineEvent) {
        continue;
      }
      if (event.SplitTestVariantID && !UUIDsEqual(event.SplitTestVariantID, variantId)) {
        continue;
      }
      if (!this.matchesEngagementGoalConfig(event, goalConfig)) {
        continue;
      }

      const matchedAssignment = this.matchEventToExposedAssignment(event, exposedBySubject, exposedByVisitor);
      if (!matchedAssignment) {
        continue;
      }

      const anchorTimestamp = isHoldout ? matchedAssignment.AssignedAt : matchedAssignment.FirstExposedAt;
      if (anchorTimestamp && event.OccurredAt) {
        const deltaMs = new Date(event.OccurredAt).getTime() - new Date(anchorTimestamp).getTime();
        if (deltaMs < 0 || deltaMs > windowMs) {
          continue;
        }
      }

      convertedSubjects.add(this.normalizeSubjectMapKey(matchedAssignment.SubjectKey));
      if (goalConfig?.ValuePropertyPath) {
        valueSum += this.extractNumericProperty(event.Properties, goalConfig.ValuePropertyPath);
      }
    }

    return { ConversionsCount: convertedSubjects.size, ValueSum: valueSum };
  }

  private matchesEngagementGoalConfig(
    event: EngagementEventProjection,
    config: MJSplitTestEntity_ISplitTestGoalConfiguration | null,
  ): boolean {
    const explicitEventType = config?.EventType?.trim() || null;
    if (event.EventType === 'Split Test Expose' && explicitEventType !== 'Split Test Expose') {
      return false;
    }
    const requiredEventType = explicitEventType ?? 'Split Test Goal';
    if (event.EventType !== requiredEventType) {
      return false;
    }
    if (!config) {
      return true;
    }
    if (config.Channel && event.Channel !== config.Channel) {
      return false;
    }
    if (config.SourceEntityID && !UUIDsEqual(event.SourceEntityID ?? '', config.SourceEntityID)) {
      return false;
    }
    if (config.SourceRecordID && event.SourceRecordID !== config.SourceRecordID) {
      return false;
    }
    return true;
  }

  private matchEventToExposedAssignment(
    event: EngagementEventProjection,
    exposedBySubject: Map<string, AssignmentProjection>,
    exposedByVisitor: UUIDMap<AssignmentProjection>,
  ): AssignmentProjection | undefined {
    if (event.PrincipalRecordID) {
      if (event.PrincipalEntityID) {
        const principalKey = this.normalizeSubjectMapKey(
          FormatCanonicalSubjectKey({
            SubjectKind: 'Principal',
            EntityID: event.PrincipalEntityID,
            RecordID: event.PrincipalRecordID,
          }),
        );
        const byPrincipal = exposedBySubject.get(principalKey);
        if (byPrincipal) {
          return byPrincipal;
        }
        const userWithEntityKey = this.normalizeSubjectMapKey(
          FormatCanonicalSubjectKey({
            SubjectKind: 'User',
            EntityID: event.PrincipalEntityID,
            RecordID: event.PrincipalRecordID,
          }),
        );
        const byUserWithEntity = exposedBySubject.get(userWithEntityKey);
        if (byUserWithEntity) {
          return byUserWithEntity;
        }
      }
      const bareUserKey = this.normalizeSubjectMapKey(
        FormatCanonicalSubjectKey({
          SubjectKind: 'User',
          RecordID: event.PrincipalRecordID,
        }),
      );
      const byBareUser = exposedBySubject.get(bareUserKey);
      if (byBareUser) {
        return byBareUser;
      }
    }
    if (event.VisitorID) {
      const visitorKey = this.normalizeSubjectMapKey(
        FormatCanonicalSubjectKey({
          SubjectKind: 'Visitor',
          VisitorID: event.VisitorID,
        }),
      );
      return exposedBySubject.get(visitorKey) ?? exposedByVisitor.Get(event.VisitorID);
    }
    return undefined;
  }

  private countCommsGoalConversions(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
    variant: MJSplitTestVariantEntity,
    exposedAssignments: readonly AssignmentProjection[],
    activities: readonly CommsActivityProjection[],
    logsById: UUIDMap<CommsLogProjection>,
    config: MJSplitTestEntity_ISplitTestGoalConfiguration | null,
    windowMs: number,
  ): { ConversionsCount: number; ValueSum: number } {
    if (!config?.CommsEventType || exposedAssignments.length === 0) {
      return { ConversionsCount: 0, ValueSum: 0 };
    }
    const exposedBySubject = new Map<string, AssignmentProjection>();
    for (const assignment of exposedAssignments) {
      exposedBySubject.set(this.normalizeSubjectMapKey(assignment.SubjectKey), assignment);
    }

    const variantConfig = this.parseVariantConfig(variant);
    const testLinkage = this.resolveTestCommsLinkage(md, splitTest);
    const convertedSubjects = new Set<string>();
    for (const act of activities) {
      if (act.IsMachineEvent || act.EventType !== config.CommsEventType || !act.CommunicationLogID) {
        continue;
      }
      const log = logsById.Get(act.CommunicationLogID);
      if (!log || !log.EntityID || !log.RecordID) {
        continue;
      }
      if (!this.matchesCommsLogScope(log, splitTest, variant, variantConfig, testLinkage, config)) {
        continue;
      }
      const principalKey = this.normalizeSubjectMapKey(
        FormatCanonicalSubjectKey({
          SubjectKind: 'Principal',
          EntityID: log.EntityID,
          RecordID: log.RecordID,
        }),
      );
      const userKey = this.normalizeSubjectMapKey(
        FormatCanonicalSubjectKey({
          SubjectKind: 'User',
          EntityID: log.EntityID,
          RecordID: log.RecordID,
        }),
      );
      const matched = exposedBySubject.get(principalKey) ?? exposedBySubject.get(userKey);
      if (!matched) {
        continue;
      }
      const anchorTimestamp = variant.IsHoldout ? matched.AssignedAt : matched.FirstExposedAt;
      if (anchorTimestamp && act.OccurredAt) {
        const deltaMs = new Date(act.OccurredAt).getTime() - new Date(anchorTimestamp).getTime();
        if (deltaMs < 0 || deltaMs > windowMs) {
          continue;
        }
      }
      convertedSubjects.add(this.normalizeSubjectMapKey(matched.SubjectKey));
    }
    return {
      ConversionsCount: convertedSubjects.size,
      ValueSum: 0,
    };
  }

  private resolveTestCommsLinkage(
    md: IMetadataProvider,
    splitTest: MJSplitTestEntity,
  ): ParsedCustomCommsLinkage | null {
    const testCustom = this.parseSplitTestConfig(splitTest)?.Custom;
    const linkage: ParsedCustomCommsLinkage = testCustom
      ? this.parseCustomCommsLinkage(testCustom)
      : {
          RunIds: new UUIDSet(),
          VariantRunIds: new Map<string, string>(),
          SenderId: null,
          ProviderId: null,
          LogIds: new UUIDSet(),
          TemplateId: null,
        };
    const commRunsEntity = md.EntityByName('MJ: Communication Runs');
    if (
      commRunsEntity &&
      splitTest.OwnerEntityID &&
      splitTest.OwnerRecordID &&
      UUIDsEqual(splitTest.OwnerEntityID, commRunsEntity.ID)
    ) {
      linkage.RunIds.Add(splitTest.OwnerRecordID);
    }
    return this.hasExplicitCommsLinkage(linkage) || linkage.TemplateId !== null ? linkage : null;
  }

  private hasExplicitCommsLinkage(linkage: ParsedCustomCommsLinkage | null): boolean {
    return Boolean(
      linkage &&
        (linkage.RunIds.Size > 0 ||
          linkage.VariantRunIds.size > 0 ||
          linkage.SenderId !== null ||
          linkage.ProviderId !== null ||
          linkage.LogIds.Size > 0),
    );
  }

  private hasMatchingCorrelationSplitTestId(log: CommsLogProjection, splitTestId: string): boolean {
    const correlation = this.safeParseJson<SplitTestJsonObject>(log.CorrelationData);
    if (!correlation) {
      return false;
    }
    const corrTestId = this.readNonEmptyString(correlation['SplitTestID']);
    return corrTestId !== null && UUIDsEqual(corrTestId, splitTestId);
  }

  private matchesCommsLogScope(
    log: CommsLogProjection,
    splitTest: MJSplitTestEntity,
    variant: MJSplitTestVariantEntity,
    variantConfig: MJSplitTestEntity_ISplitTestVariantConfiguration | null,
    testLinkage: ParsedCustomCommsLinkage | null,
    goalConfig: MJSplitTestEntity_ISplitTestGoalConfiguration,
  ): boolean {
    const goalLinkage = goalConfig.Custom ? this.parseCustomCommsLinkage(goalConfig.Custom) : null;
    const hasExplicitLinkage =
      this.hasExplicitCommsLinkage(testLinkage) || this.hasExplicitCommsLinkage(goalLinkage);
    const expectedTemplateId = goalLinkage?.TemplateId ?? testLinkage?.TemplateId ?? variantConfig?.TemplateID ?? null;
    if (!this.matchesCommsLogCorrelation(log, splitTest.ID, variant.ID, expectedTemplateId, !hasExplicitLinkage)) {
      return false;
    }
    if (this.hasExplicitCommsLinkage(testLinkage) && !this.matchesCommsLogCustomLinkage(log, variant, testLinkage!)) {
      return false;
    }
    if (this.hasExplicitCommsLinkage(goalLinkage) && !this.matchesCommsLogCustomLinkage(log, variant, goalLinkage!)) {
      return false;
    }
    return true;
  }

  private matchesCommsLogCorrelation(
    log: CommsLogProjection,
    splitTestId: string,
    variantId: string,
    expectedTemplateId: string | null,
    requireCorrelationSplitTestId: boolean,
  ): boolean {
    const correlation = this.safeParseJson<SplitTestJsonObject>(log.CorrelationData);
    if (!correlation) {
      return !requireCorrelationSplitTestId;
    }
    const corrTestId = this.readNonEmptyString(correlation['SplitTestID']);
    if (requireCorrelationSplitTestId && !corrTestId) {
      return false;
    }
    if (corrTestId && !UUIDsEqual(corrTestId, splitTestId)) {
      return false;
    }
    const corrVariantId = this.readNonEmptyString(correlation['SplitTestVariantID']);
    if (corrVariantId && !UUIDsEqual(corrVariantId, variantId)) {
      return false;
    }
    const corrTemplateId = this.readNonEmptyString(correlation['TemplateID']);
    if (expectedTemplateId && corrTemplateId && !UUIDsEqual(corrTemplateId, expectedTemplateId)) {
      return false;
    }
    return true;
  }

  private matchesCommsLogCustomLinkage(
    log: CommsLogProjection,
    variant: MJSplitTestVariantEntity,
    linkage: ParsedCustomCommsLinkage,
  ): boolean {
    const perVariantRun =
      linkage.VariantRunIds.get(variant.VariantKey.toLowerCase()) ??
      linkage.VariantRunIds.get(variant.ID.toLowerCase());
    if (perVariantRun && (!log.CommunicationRunID || !UUIDsEqual(log.CommunicationRunID, perVariantRun))) {
      return false;
    }
    if (linkage.RunIds.Size > 0 && (!log.CommunicationRunID || !linkage.RunIds.Has(log.CommunicationRunID))) {
      return false;
    }
    if (linkage.SenderId && (!log.CommunicationSenderID || !UUIDsEqual(log.CommunicationSenderID, linkage.SenderId))) {
      return false;
    }
    if (linkage.ProviderId && (!log.CommunicationProviderID || !UUIDsEqual(log.CommunicationProviderID, linkage.ProviderId))) {
      return false;
    }
    if (linkage.LogIds.Size > 0 && !linkage.LogIds.Has(log.ID)) {
      return false;
    }
    return true;
  }

  private async countEntityConditionConversions(
    md: IMetadataProvider,
    rv: RunView,
    exposedAssignments: readonly AssignmentProjection[],
    config: MJSplitTestEntity_ISplitTestGoalConfiguration | null,
    options: SplitTestExecutionOptions,
  ): Promise<{ ConversionsCount: number; ValueSum: number }> {
    if (!config?.EntityName || exposedAssignments.length === 0) {
      return { ConversionsCount: 0, ValueSum: 0 };
    }
    const entityInfo = md.EntityByName(config.EntityName);
    if (!entityInfo) {
      return { ConversionsCount: 0, ValueSum: 0 };
    }

    const candidateRecordIds: string[] = [];
    const subjectByRecordId = new Map<string, string>();
    for (const assignment of exposedAssignments) {
      if (!assignment.RecordID) {
        continue;
      }
      const matchesEntity = assignment.EntityID
        ? UUIDsEqual(assignment.EntityID, entityInfo.ID)
        : assignment.SubjectKind === 'User' && entityInfo.Name.toLowerCase() === 'mj: users';
      if (!matchesEntity) {
        continue;
      }
      const normalizedRecordId = this.normalizeRecordIdMapKey(assignment.RecordID);
      if (!subjectByRecordId.has(normalizedRecordId)) {
        subjectByRecordId.set(normalizedRecordId, this.normalizeSubjectMapKey(assignment.SubjectKey));
        candidateRecordIds.push(assignment.RecordID);
      }
    }

    if (candidateRecordIds.length === 0) {
      return { ConversionsCount: 0, ValueSum: 0 };
    }

    const pkNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    const convertedSubjects = new Set<string>();

    for (let offset = 0; offset < candidateRecordIds.length; offset += STRATA_BATCH_SIZE) {
      const batch = candidateRecordIds.slice(offset, offset + STRATA_BATCH_SIZE);
      const pkFilter = this.buildPrimaryKeyFilter(entityInfo, batch);
      const extraFilter = config.EntityFilter?.trim()
        ? `(${pkFilter}) AND (${config.EntityFilter.trim()})`
        : pkFilter;
      const res = await rv.RunView<Record<string, StratumFieldValue>>(
        {
          EntityName: entityInfo.Name,
          ExtraFilter: extraFilter,
          Fields: pkNames,
          IgnoreMaxRows: true,
          ResultType: 'simple',
        },
        options.ContextUser,
      );
      if (!res.Success) {
        throw new Error(
          `Failed to evaluate Entity Condition goal on '${entityInfo.Name}': ${res.ErrorMessage}`,
        );
      }
      for (const row of res.Results) {
        const compactKey = this.normalizeRecordIdMapKey(
          CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment(),
        );
        const subjectKey = subjectByRecordId.get(compactKey);
        if (subjectKey) {
          convertedSubjects.add(subjectKey);
        }
      }
    }

    return {
      ConversionsCount: convertedSubjects.size,
      ValueSum: 0,
    };
  }

  private normalizeRecordIdMapKey(recordId: string): string {
    return UUID_SEGMENT_PATTERN.test(recordId) ? recordId.toLowerCase() : recordId;
  }

  private normalizeSubjectMapKey(subjectKey: string): string {
    return subjectKey.toLowerCase();
  }

  private extractNumericProperty(rawJson: string | null, propertyPath: string): number {
    if (!rawJson) {
      return 0;
    }
    try {
      let current: SplitTestJsonValue | undefined = JSON.parse(rawJson) as SplitTestJsonValue;
      for (const segment of propertyPath.split('.')) {
        if (typeof current !== 'object' || current === null || Array.isArray(current)) {
          return 0;
        }
        current = current[segment];
      }
      const numeric = typeof current === 'number' ? current : Number(current);
      return Number.isFinite(numeric) ? numeric : 0;
    } catch {
      return 0;
    }
  }

  private async persistGoalSnapshots(
    md: IMetadataProvider,
    splitTestId: string,
    goal: GoalProjection,
    statsList: ReturnType<typeof ComputeGoalStatistics>,
    now: Date,
    options: SplitTestExecutionOptions,
  ): Promise<VariantGoalSnapshotDTO[]> {
    const out: VariantGoalSnapshotDTO[] = [];
    for (const stat of statsList) {
      const snap = await md.GetEntityObject<MJSplitTestSnapshotEntity>(
        'MJ: Split Test Snapshots',
        options.ContextUser,
      );
      snap.NewRecord();
      snap.SplitTestID = splitTestId;
      snap.SplitTestVariantID = stat.VariantID;
      snap.SplitTestGoalID = goal.ID;
      snap.AssignedCount = stat.AssignedCount;
      snap.ExposedCount = stat.ExposedCount;
      if (stat.EvaluatedDenominator !== undefined) {
        snap.EvaluatedDenominator = stat.EvaluatedDenominator;
      }
      snap.ConversionsCount = stat.ConversionsCount;
      snap.ValueSum = stat.ValueSum;
      snap.ConversionRate = stat.ConversionRate;
      snap.BayesianProbBeatBest = stat.BayesianProbBeatBest;
      snap.FrequentistPValue = stat.FrequentistPValue;
      snap.CredibleIntervalLow = stat.CredibleIntervalLow;
      snap.CredibleIntervalHigh = stat.CredibleIntervalHigh;
      snap.SnapshotAt = now;
      await this.saveEntityOrThrow(snap, 'MJ: Split Test Snapshots');

      out.push({
        SnapshotID: snap.ID,
        SplitTestID: splitTestId,
        SplitTestVariantID: stat.VariantID,
        VariantKey: stat.VariantKey,
        SplitTestGoalID: goal.ID,
        GoalName: goal.Name,
        GoalRole: goal.GoalRole,
        AssignedCount: stat.AssignedCount,
        ExposedCount: stat.ExposedCount,
        ...(stat.EvaluatedDenominator !== undefined ? { EvaluatedDenominator: stat.EvaluatedDenominator } : {}),
        ConversionsCount: stat.ConversionsCount,
        ValueSum: stat.ValueSum,
        ConversionRate: stat.ConversionRate,
        BayesianProbBeatBest: stat.BayesianProbBeatBest,
        FrequentistPValue: stat.FrequentistPValue,
        CredibleIntervalLow: stat.CredibleIntervalLow,
        CredibleIntervalHigh: stat.CredibleIntervalHigh,
        ExpectedLoss: stat.ExpectedLoss,
        SnapshotAt: now,
      });
    }
    return out;
  }

  private countExposedByVariant(
    assignmentsByVariant: UUIDMap<AssignmentProjection[]>,
  ): UUIDMap<number> {
    const counts = new UUIDMap<number>();
    for (const [variantId, list] of assignmentsByVariant) {
      counts.Set(variantId, list.filter((a) => (a.ExposureCount ?? 0) > 0).length);
    }
    return counts;
  }

  private buildBanditAllocationOptions(
    splitTest: MJSplitTestEntity,
    direction: MJSplitTestGoalEntity['Direction'],
    banditConfig: SplitTestBanditConfig,
    minSample: number,
    seed: number,
  ): BanditAllocationOptions {
    return {
      Strategy: splitTest.PartitionStrategy,
      Direction: direction,
      MinSampleSizePerVariant: minSample,
      MinWeightFloor: banditConfig.MinWeightFloor,
      Seed: seed,
      BanditAlgorithm: banditConfig.BanditAlgorithm,
      Epsilon: banditConfig.Epsilon,
      EpsilonDecay: banditConfig.EpsilonDecay,
      SoftmaxTemperature: banditConfig.SoftmaxTemperature,
      TopTwoBeta: banditConfig.TopTwoBeta,
    };
  }

  /** Recomputes bandit weights in memory (including any threshold eliminations it performs). */
  private computeBanditWeights(
    splitTest: MJSplitTestEntity,
    variants: readonly MJSplitTestVariantEntity[],
    state: PrimaryGoalState,
    direction: MJSplitTestGoalEntity['Direction'],
    inputs: BanditPassInputs,
    seed: number,
    now: Date,
  ): VariantMutationOutcome {
    const banditConfig = inputs.BanditConfig;
    const computed = ComputeBanditWeights(this.buildPrimaryArms(variants, state.Stats, inputs.ExposedByVariant), {
      ...this.buildBanditAllocationOptions(splitTest, direction, banditConfig, inputs.MinSample, seed),
      AutoEliminateThreshold: banditConfig.AutoEliminateThreshold,
      MinSampleSizeBeforeElimination: banditConfig.MinSampleSizeBeforeElimination ?? inputs.MinSample,
      ProtectControlFromElimination: banditConfig.ProtectControlFromElimination,
    });
    if (!computed.WeightsShifted) {
      return NO_VARIANT_MUTATIONS;
    }
    const eliminated = this.markBanditEliminations(variants, computed.EliminatedArms, now);
    const variantsById = IndexByUUID(variants, (v) => v.ID);
    const changed: MJSplitTestVariantEntity[] = [];
    for (const weightUpdate of computed.Weights) {
      const variant = variantsById.Get(weightUpdate.VariantID);
      if (variant) {
        variant.TrafficWeight = weightUpdate.NewWeight;
        changed.push(variant);
      }
    }
    return { Changed: changed, UpdatedWeights: computed.Weights, Eliminated: eliminated };
  }

  /**
   * Writes elimination state onto variants newly eliminated by {@link ComputeBanditWeights}, recording
   * the same effective `PreviousTrafficWeight` a manual drop would (uniform share when all weights are 0).
   */
  private markBanditEliminations(
    variants: readonly MJSplitTestVariantEntity[],
    eliminatedArms: ReadonlyArray<{ VariantID: string; ProbBeatBest: number }>,
    now: Date,
  ): EliminatedVariantInfo[] {
    const eliminatedIds = new UUIDSet(eliminatedArms.map((a) => a.VariantID));
    const active = this.filterSurvivingActiveVariants(variants);
    const targets = active.filter((v) => eliminatedIds.Has(v.ID));
    const plan = PlanDropWeights(active.filter((v) => !eliminatedIds.Has(v.ID)), targets);
    const probById = new UUIDMap<number>(eliminatedArms.map((a) => [a.VariantID, a.ProbBeatBest]));
    return targets.map((variant, i) => {
      const info: EliminatedVariantInfo = {
        VariantID: variant.ID,
        VariantKey: variant.VariantKey,
        EliminatedAt: now.toISOString(),
        EliminationReason: 'bayesian_prob_below_threshold',
        EliminationProbBeatBest: probById.Get(variant.ID) ?? null,
        PreviousTrafficWeight: plan.PreviousWeights[i],
      };
      variant.Configuration = BuildEliminatedVariantConfiguration(variant.Configuration, info);
      return info;
    });
  }

  /**
   * Promotes the decision-rule winner among the SURVIVING arms of the freshly loaded (in-transaction)
   * test, using primary-goal statistics computed over that same membership and full-precision loss.
   */
  private async tryAutoPromoteWinner(
    splitTest: MJSplitTestEntity,
    survivingActiveVariants: readonly MJSplitTestVariantEntity[],
    state: PrimaryGoalState,
    banditConfig: SplitTestBanditConfig,
    now: Date,
  ): Promise<MJSplitTestEntity> {
    const candidates = survivingActiveVariants.map((variant) => {
      const stat = state.Stats.Get(variant.ID);
      return {
        VariantID: variant.ID,
        BayesianProbBeatBest: stat?.BayesianProbBeatBest ?? null,
        ExpectedLoss: stat?.RawExpectedLoss ?? null,
      };
    });
    const winnerVariantId = this.selectWinnerByDecisionRules(
      candidates,
      splitTest.ConfidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD,
      banditConfig.ExpectedLossThreshold ?? null,
    );
    if (!winnerVariantId) {
      return splitTest;
    }
    splitTest.WinnerVariantID = winnerVariantId;
    splitTest.Status = 'Promoted';
    splitTest.EndedAt = now;
    await this.saveEntityOrThrow(splitTest, 'MJ: Split Tests');
    return splitTest;
  }

  /** `ConfidenceThreshold` rule first; then, when configured, the expected-loss stopping rule. */
  private selectWinnerByDecisionRules(
    candidates: ReadonlyArray<{ VariantID: string; BayesianProbBeatBest: number | null; ExpectedLoss?: number | null }>,
    confidenceThreshold: number,
    expectedLossThreshold: number | null,
  ): string | null {
    const byConfidence = this.selectBestWinningVariantId(candidates, confidenceThreshold);
    if (byConfidence || expectedLossThreshold == null) {
      return byConfidence;
    }
    return this.selectExpectedLossWinnerId(candidates, expectedLossThreshold);
  }

  /**
   * Picks the unique candidate with the lowest finite `ExpectedLoss <= threshold` (ties broken by
   * higher `BayesianProbBeatBest`; `null` on an exact tie of both). Callers pass FULL-PRECISION loss
   * so a positive sub-1e-6 loss never rounds down to pass a zero threshold.
   */
  private selectExpectedLossWinnerId(
    candidates: ReadonlyArray<{ VariantID: string; BayesianProbBeatBest: number | null; ExpectedLoss?: number | null }>,
    threshold: number,
  ): string | null {
    let best: { VariantID: string; Loss: number; Prob: number } | null = null;
    let isExactTie = false;
    for (const candidate of candidates) {
      const loss = candidate.ExpectedLoss;
      if (loss == null || !Number.isFinite(loss) || loss > threshold) {
        continue;
      }
      const prob = candidate.BayesianProbBeatBest ?? Number.NEGATIVE_INFINITY;
      if (!best || loss < best.Loss || (loss === best.Loss && prob > best.Prob)) {
        best = { VariantID: candidate.VariantID, Loss: loss, Prob: prob };
        isExactTie = false;
      } else if (loss === best.Loss && prob === best.Prob) {
        isExactTie = true;
      }
    }
    return best && !isExactTie ? best.VariantID : null;
  }

  // -------------------------------------------------------------------------
  // Private helpers — entity loaders & JSON parsing
  // -------------------------------------------------------------------------

  private async loadSplitTest(
    rv: RunView,
    splitTestId: string | undefined,
    slug: string | undefined,
    options: SplitTestExecutionOptions,
    bypassCache: boolean = false,
  ): Promise<MJSplitTestEntity> {
    if (!splitTestId && !slug) {
      throw new Error('Either SplitTestID or Slug must be provided.');
    }
    const filter = splitTestId
      ? `ID = '${EscapeSQLString(splitTestId)}'`
      : `Slug = '${EscapeSQLString(slug!.trim())}'`;

    const res = await rv.RunView<MJSplitTestEntity>(
      {
        EntityName: 'MJ: Split Tests',
        ExtraFilter: filter,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: bypassCache,
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to load split test '${splitTestId ?? slug}': ${res.ErrorMessage}`);
    }
    if (res.Results.length === 0) {
      throw new Error(`Split test '${splitTestId ?? slug}' not found.`);
    }
    return res.Results[0];
  }

  private async findExistingAssignmentForSubject(
    rv: RunView,
    splitTestId: string,
    subject: AssignSubjectInput['Subject'],
    subjectKey: string,
    options: SplitTestExecutionOptions,
  ): Promise<MJSplitTestAssignmentEntity | null> {
    const escapedTestId = EscapeSQLString(splitTestId);
    const visitorId = subject.SubjectKind === 'Visitor' ? subject.VisitorID?.trim() : undefined;
    const isVisitorLookup = Boolean(visitorId && UUID_SEGMENT_PATTERN.test(visitorId));
    const res = await rv.RunView<MJSplitTestAssignmentEntity>(
      {
        EntityName: 'MJ: Split Test Assignments',
        ExtraFilter: this.buildExistingAssignmentFilter(escapedTestId, subject, subjectKey),
        OrderBy: isVisitorLookup ? 'AssignedAt ASC' : undefined,
        MaxRows: 1,
        ResultType: 'entity_object',
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to query assignment for '${subjectKey}': ${res.ErrorMessage}`);
    }
    return this.selectPreferredExistingAssignment(res.Results, subjectKey, visitorId);
  }

  private async findAssignmentBySubjectKey(
    rv: RunView,
    splitTestId: string,
    subjectKey: string,
    options: SplitTestExecutionOptions,
    bypassCache: boolean = false,
  ): Promise<MJSplitTestAssignmentEntity | null> {
    const res = await rv.RunView<MJSplitTestAssignmentEntity>(
      {
        EntityName: 'MJ: Split Test Assignments',
        ExtraFilter: `SplitTestID = '${EscapeSQLString(splitTestId)}' AND SubjectKey = '${EscapeSQLString(subjectKey)}'`,
        MaxRows: 1,
        ResultType: 'entity_object',
        BypassCache: bypassCache,
      },
      options.ContextUser,
    );
    if (!res.Success) {
      throw new Error(`Failed to query assignment for '${subjectKey}': ${res.ErrorMessage}`);
    }
    return res.Results[0] ?? null;
  }

  private snapshotPairKey(variantId: string, goalId: string): string {
    return `${variantId.toLowerCase()}:${goalId.toLowerCase()}`;
  }

  private indexLatestSnapshots(
    snapshots: readonly SnapshotProjection[],
  ): Map<string, SnapshotProjection> {
    const latest = new Map<string, SnapshotProjection>();
    for (const snap of snapshots) {
      const key = this.snapshotPairKey(snap.SplitTestVariantID, snap.SplitTestGoalID);
      const existing = latest.get(key);
      if (!existing || new Date(snap.SnapshotAt).getTime() > new Date(existing.SnapshotAt).getTime()) {
        latest.set(key, snap);
      }
    }
    return latest;
  }

  private parseSplitTestConfig(entity: MJSplitTestEntity): MJSplitTestEntity_ISplitTestConfiguration | null {
    return this.safeParseJson<MJSplitTestEntity_ISplitTestConfiguration>(entity.Configuration);
  }

  private parseVariantConfig(
    entity: MJSplitTestVariantEntity,
  ): MJSplitTestEntity_ISplitTestVariantConfiguration | null {
    return this.safeParseJson<MJSplitTestEntity_ISplitTestVariantConfiguration>(entity.Configuration);
  }

  private parseGoalConfig(entity: { Configuration: string | null }): MJSplitTestEntity_ISplitTestGoalConfiguration | null {
    return this.safeParseJson<MJSplitTestEntity_ISplitTestGoalConfiguration>(entity.Configuration);
  }

  private parseGroupConfig(
    entity: MJSplitTestGroupEntity | null,
  ): MJSplitTestGroupEntity_ISplitTestGroupConfiguration | null {
    return entity ? this.safeParseJson<MJSplitTestGroupEntity_ISplitTestGroupConfiguration>(entity.Configuration) : null;
  }

  private safeParseJson<T>(raw: string | null | undefined): T | null {
    if (!raw || raw.trim().length === 0) {
      return null;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private async saveEntityOrThrow(
    entity: { Save: (options?: EntitySaveOptions) => Promise<boolean>; LatestResult?: { CompleteMessage?: string } },
    entityName: string,
    saveOptions?: EntitySaveOptions,
  ): Promise<void> {
    const saved = saveOptions ? await entity.Save(saveOptions) : await entity.Save();
    if (!saved) {
      throw new Error(`Failed to save ${entityName}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
  }
}
