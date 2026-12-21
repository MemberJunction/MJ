/**
 * @fileoverview Pure, Angular-free split-test analytics (L0) shared by the Web Studio Split Tests
 * dashboard and the `<mj-split-test-analytics>` widget.
 *
 * Every number is derived from real `MJ: Split Test*` and `MJ: Engagement Events` rows:
 *
 * - When `MJ: Split Test Snapshots` exist for the primary goal, the latest snapshot per arm supplies
 *   the counts and the persisted statistics (the server `SplitTestEngine` wrote them).
 * - Otherwise the same quantities are computed live from `MJ: Split Test Assignments` plus human
 *   (`IsMachineEvent = 0`) `MJ: Engagement Events`, mirroring the engine's goal-matching rules:
 *   the goal's `EventType` (default `Split Test Goal`), `Channel`, `SourceEntityID` and
 *   `SourceRecordID` must match, the event must belong to an exposed subject, and it must occur
 *   inside the test's attribution window after first exposure.
 *
 * Statistics: Beta-Binomial posteriors (prior Beta(1,1) unless the arm sets one) sampled with a
 * seeded PRNG, so the same rows always produce the same P(best), pairwise P(B beats A) and 95%
 * credible intervals; plus a frequentist two-proportion z-test p-value against the control.
 */
import type {
    MJEngagementEventEntity,
    MJSplitTestAssignmentEntity,
    MJSplitTestEntity,
    MJSplitTestGoalEntity,
    MJSplitTestSnapshotEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

// ── Row shapes (structural Picks so generated entity objects pass straight in) ──────────────────

/** `Configuration` is optional so lightweight fixtures / projections without it still type-check. */
export type SplitTestRow = Pick<
    MJSplitTestEntity,
    'ID' | 'Name' | 'Slug' | 'Status' | 'TargetKind' | 'PartitionStrategy' | 'MinSampleSizePerVariant' | 'ConfidenceThreshold' | 'AttributionWindowHours' | 'StartedAt' | 'EndedAt' | 'WinnerVariantID'
> & Partial<Pick<MJSplitTestEntity, 'Configuration'>>;
/** `Configuration` (which carries the arm's elimination state) is optional for the same reason. */
export type SplitTestVariantRow = Pick<MJSplitTestVariantEntity, 'ID' | 'SplitTestID' | 'VariantKey' | 'Name' | 'IsControl' | 'IsHoldout' | 'TrafficWeight' | 'AlphaPrior' | 'BetaPrior'>
    & Partial<Pick<MJSplitTestVariantEntity, 'Configuration'>>;
export type SplitTestGoalRow = Pick<MJSplitTestGoalEntity, 'ID' | 'SplitTestID' | 'Name' | 'GoalRole' | 'GoalKind' | 'Direction' | 'GuardrailKillThreshold' | 'ConfigurationObject'>;
export type SplitTestAssignmentRow = Pick<
    MJSplitTestAssignmentEntity,
    'ID' | 'SplitTestID' | 'SplitTestVariantID' | 'VisitorID' | 'PromotedFromVisitorID' | 'SubjectKey' | 'AssignedAt' | 'FirstExposedAt' | 'ExposureCount'
>;
export type SplitTestSnapshotRow = Pick<
    MJSplitTestSnapshotEntity,
    | 'SplitTestID' | 'SplitTestVariantID' | 'SplitTestGoalID' | 'AssignedCount' | 'ExposedCount' | 'ConversionsCount' | 'ConversionRate'
    | 'BayesianProbBeatBest' | 'FrequentistPValue' | 'CredibleIntervalLow' | 'CredibleIntervalHigh' | 'SnapshotAt'
>;
export type EngagementEventRow = Pick<
    MJEngagementEventEntity,
    'ID' | 'VisitorID' | 'EventType' | 'Channel' | 'SourceEntityID' | 'SourceRecordID' | 'SplitTestID' | 'SplitTestVariantID' | 'IsMachineEvent' | 'OccurredAt'
>;

/** Everything the analytics needs for one split test. */
export interface SplitTestAnalyticsInput {
    Test: SplitTestRow;
    Variants: SplitTestVariantRow[];
    Goals: SplitTestGoalRow[];
    Assignments: SplitTestAssignmentRow[];
    Snapshots: SplitTestSnapshotRow[];
    Events: EngagementEventRow[];
    /** Wall clock used for "day N" and the chart's last day (injectable for tests). */
    Now: Date;
    /** Monte Carlo draws per arm (defaults to {@link DEFAULT_MONTE_CARLO_SAMPLES}). */
    MonteCarloSamples?: number;
}

/** Per-arm metrics for the primary goal. */
export interface VariantMetrics {
    VariantID: string;
    VariantKey: string;
    Name: string;
    IsControl: boolean;
    IsHoldout: boolean;
    TrafficWeight: number;
    /** Share of the summed traffic weight across arms (0–1). */
    TrafficShare: number;
    Assigned: number;
    Exposed: number;
    Conversions: number;
    ConversionRate: number;
    /** Relative lift vs the control's conversion rate; null for the control or a zero-rate control. */
    LiftVsControl: number | null;
    CredibleLow: number | null;
    CredibleHigh: number | null;
    ProbBeatBest: number | null;
    PValue: number | null;
    /**
     * Posterior expected loss of picking this arm (conversion-rate points lost if it isn't actually
     * best); 0 when it is the only active arm, null for holdouts, eliminated arms or unknown conversions.
     */
    ExpectedLoss: number | null;
    /** True when the arm was eliminated (Bayesian auto-elimination or a manual drop). */
    Eliminated: boolean;
    EliminationReason: VariantEliminationReason | null;
    /** ISO timestamp of the elimination. */
    EliminatedAt: string | null;
    /** The arm's P(best) at the moment it was eliminated. */
    EliminationProbBeatBest: number | null;
}

/** One guardrail goal's per-arm observation. */
export interface GuardrailArmObservation {
    VariantKey: string;
    Exposed: number;
    Rate: number;
    Breached: boolean;
}

export type GuardrailStatus = 'Within limit' | 'Breached' | 'Insufficient data';

/** One evaluated guardrail goal. */
export interface GuardrailResult {
    GoalID: string;
    Name: string;
    Direction: MJSplitTestGoalEntity['Direction'];
    Threshold: number | null;
    Status: GuardrailStatus;
    Arms: GuardrailArmObservation[];
}

/** One arm's line on the cumulative conversion chart. */
export interface CumulativeSeriesLine {
    /** `MJ: Split Test Variants` ID of the arm (stable color mapping across charts + table). */
    VariantID: string;
    VariantKey: string;
    Name: string;
    IsControl: boolean;
    /** Cumulative conversion rate per day (null before the arm has any exposures). */
    Rates: Array<number | null>;
}

/** Daily cumulative conversion-rate series (UTC days). */
export interface CumulativeSeries {
    /** `YYYY-MM-DD` UTC day keys, oldest first. */
    Days: string[];
    Lines: CumulativeSeriesLine[];
}

/** Full analytics result for one split test. */
export interface SplitTestAnalytics {
    TestID: string;
    Source: 'snapshot' | 'live' | 'none';
    SnapshotAt: Date | null;
    PrimaryGoalID: string | null;
    PrimaryGoalName: string | null;
    Variants: VariantMetrics[];
    TotalAssigned: number;
    TotalExposed: number;
    TotalConversions: number;
    /** Pairwise posterior P(best challenger beats control); null without a control + challenger. */
    ProbChallengerBeatsControl: number | null;
    ChallengerKey: string | null;
    ControlKey: string | null;
    /** Pairwise z-test p-value of the challenger vs control. */
    ChallengerPValue: number | null;
    /**
     * Arm whose P(best) clears the test's `ConfidenceThreshold` (never the control, never an
     * unexposed arm, never against an unexposed control); null when conversions are unavailable.
     */
    RecommendedWinner: VariantMetrics | null;
    InBurnIn: boolean;
    MinExposedPerArm: number;
    Guardrails: GuardrailResult[];
    GuardrailsHealthy: boolean;
    Series: CumulativeSeries;
    ExcludedMachineEventCount: number;
    /** 1-based day of the test since `StartedAt` (null when not started). */
    DayNumber: number | null;
    /**
     * Explains why conversion statistics are unavailable (e.g. a `Manual` primary goal with no
     * complete snapshot set — conversions are never inferred from engagement events for it).
     */
    DataNote?: string | null;
    /**
     * 95th percentile of the relative improvement still on the table if a competing arm beats the
     * current leader; null with fewer than two exposed active arms.
     */
    ValueRemaining: number | null;
    /** P(|θ best − θ runner-up| ≤ RopeHalfWidth); null when no ROPE is configured or < 2 active arms. */
    ProbInROPE: number | null;
    /** P(|θ best − θ control| ≤ RopeHalfWidth); null without a ROPE, an active control, or when the control leads. */
    ProbInROPEVsControl: number | null;
    /** The test's configured Region of Practical Equivalence half-width (absolute rate). */
    RopeHalfWidth: number | null;
    /** The test's configured bandit algorithm (`Configuration.BanditAlgorithm`), if any. */
    BanditAlgorithm: SplitTestBanditAlgorithm | null;
}

// ── Decision configuration + arm elimination state (shared JSON shapes with the server) ───────

/** Why an arm stopped receiving traffic. */
export type VariantEliminationReason = 'bayesian_prob_below_threshold' | 'manual';

/** Bandit algorithms the server allocator understands (`SplitTest.Configuration.BanditAlgorithm`). */
export const SPLIT_TEST_BANDIT_ALGORITHMS = ['Thompson Sampling', 'Top-Two Thompson Sampling', 'Upper Confidence Bound', 'Epsilon-Greedy', 'Softmax'] as const;
export type SplitTestBanditAlgorithm = (typeof SPLIT_TEST_BANDIT_ALGORITHMS)[number];

/** Elimination state stored on `SplitTestVariant.Configuration` (top-level keys, `Custom.*` fallback). */
export interface VariantEliminationState {
    Eliminated: boolean;
    EliminatedAt: string | null;
    EliminationReason: VariantEliminationReason | null;
    EliminationProbBeatBest: number | null;
    PreviousTrafficWeight: number | null;
}

/** Decision settings read from `SplitTest.Configuration` (top-level keys win over `Custom.*`). */
export interface SplitTestDecisionConfig {
    RopeHalfWidth: number | null;
    BanditAlgorithm: SplitTestBanditAlgorithm | null;
    AutoEliminateThreshold: number | null;
    ExpectedLossThreshold: number | null;
}

/** One variant write produced by {@link ComputeDropVariantUpdates} / {@link ComputeRestoreVariantUpdates}. */
export interface VariantMutationPlan {
    VariantID: string;
    /** New `TrafficWeight` (rounded to the column's 4 decimals). */
    TrafficWeight: number;
    /** New `Configuration` JSON (null clears it); only meaningful when `ConfigurationChanged`. */
    Configuration?: string | null;
    ConfigurationChanged: boolean;
}

/** The variant fields the drop / restore planners read. */
export type ManagedVariantRow = Pick<SplitTestVariantRow, 'ID' | 'IsHoldout' | 'TrafficWeight' | 'Configuration'>;

/** Any JSON value a configuration column can hold. */
type JsonValue = string | number | boolean | null | JsonObject | JsonValue[];

/** A parsed JSON object (the JSON configuration columns hold arbitrary extensible keys). */
interface JsonObject {
    [key: string]: JsonValue | undefined;
}

/** The five elimination keys written on drop and removed on restore. */
const ELIMINATION_KEYS = ['Eliminated', 'EliminatedAt', 'EliminationReason', 'EliminationProbBeatBest', 'PreviousTrafficWeight'] as const;

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parses a JSON configuration column; null when empty, malformed or not an object. */
function parseJsonObject(raw: string | null | undefined): JsonObject | null {
    if (raw == null || raw.trim() === '') return null;
    try {
        const parsed = JSON.parse(raw) as JsonValue;
        return isJsonObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** A configuration value: the top-level key when present, else `Custom[key]`. */
function configValue(config: JsonObject, key: string): JsonValue | undefined {
    if (config[key] !== undefined) return config[key];
    const custom = config['Custom'];
    return isJsonObject(custom) ? custom[key] : undefined;
}

function finiteOrNull(value: JsonValue | undefined): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isEliminationReason(value: JsonValue | undefined): value is VariantEliminationReason {
    return value === 'bayesian_prob_below_threshold' || value === 'manual';
}

function isBanditAlgorithm(value: JsonValue | undefined): value is SplitTestBanditAlgorithm {
    return typeof value === 'string' && (SPLIT_TEST_BANDIT_ALGORITHMS as ReadonlyArray<string>).includes(value);
}

/** The state of an arm that was never eliminated. */
function activeEliminationState(): VariantEliminationState {
    return { Eliminated: false, EliminatedAt: null, EliminationReason: null, EliminationProbBeatBest: null, PreviousTrafficWeight: null };
}

/**
 * Reads an arm's elimination state from its `Configuration` JSON. The top-level keys are
 * authoritative; when top-level `Eliminated` is not a boolean, a `Custom.Eliminated` boolean is read instead.
 * Empty / malformed JSON → not eliminated.
 */
export function ParseVariantEliminationState(rawConfig: string | null | undefined): VariantEliminationState {
    const config = parseJsonObject(rawConfig);
    if (!config) return activeEliminationState();
    const custom = config['Custom'];
    // Lifecycle writes always land top-level; a legacy `Custom.Eliminated` boolean is read only when no
    // top-level boolean exists (server `ParseVariantEliminationInfo` rule).
    const source = typeof config['Eliminated'] !== 'boolean' && isJsonObject(custom) && typeof custom['Eliminated'] === 'boolean' ? custom : config;
    if (source['Eliminated'] !== true) return activeEliminationState();
    const at = source['EliminatedAt'];
    const reason = source['EliminationReason'];
    return {
        Eliminated: true,
        EliminatedAt: typeof at === 'string' && at.trim() !== '' ? at : null,
        EliminationReason: isEliminationReason(reason) ? reason : null,
        EliminationProbBeatBest: finiteOrNull(source['EliminationProbBeatBest']),
        PreviousTrafficWeight: finiteOrNull(source['PreviousTrafficWeight']),
    };
}

/** Reads the decision settings from a test's `Configuration` JSON; out-of-range values → null. */
export function ParseSplitTestDecisionConfig(rawConfig: string | null | undefined): SplitTestDecisionConfig {
    const config = parseJsonObject(rawConfig);
    if (!config) return { RopeHalfWidth: null, BanditAlgorithm: null, AutoEliminateThreshold: null, ExpectedLossThreshold: null };
    const rope = finiteOrNull(configValue(config, 'RopeHalfWidth'));
    const bandit = configValue(config, 'BanditAlgorithm');
    const autoEliminate = finiteOrNull(configValue(config, 'AutoEliminateThreshold'));
    const lossThreshold = finiteOrNull(configValue(config, 'ExpectedLossThreshold'));
    return {
        RopeHalfWidth: rope != null && rope > 0 ? rope : null,
        BanditAlgorithm: isBanditAlgorithm(bandit) ? bandit : null,
        AutoEliminateThreshold: autoEliminate != null && autoEliminate > 0 && autoEliminate < 1 ? autoEliminate : null,
        ExpectedLossThreshold: lossThreshold != null && lossThreshold >= 0 ? lossThreshold : null,
    };
}

// ── Constants ────────────────────────────────────────────────────────────────────────────────

/** Monte Carlo draws per arm: 10k keeps the P(best) standard error under 0.005 (matches the server engine). */
export const DEFAULT_MONTE_CARLO_SAMPLES = 10_000; // matches SplitTests StatisticsEngine DEFAULT_MONTE_CARLO_SAMPLES
/** Equal-tailed 95% credible interval, the level the snapshot columns store. */
export const CREDIBLE_LEVEL = 0.95; // standard 95% Bayesian credible interval
/** Minimum exposed subjects before a guardrail can count as breached (server engine default). */
export const GUARDRAIL_MIN_SAMPLE_SIZE = 100; // mirrors StatisticsEngine DEFAULT_GUARDRAIL_MIN_SAMPLE_SIZE
/** Uniform Beta(1,1) prior when an arm sets no AlphaPrior/BetaPrior. */
const UNINFORMATIVE_PRIOR = 1; // Beta(1, 1) uniform prior
/** Milliseconds per hour (attribution window conversion). */
const MS_PER_HOUR = 3_600_000; // 60 * 60 * 1000
/** Milliseconds per UTC day (day bucketing). */
const MS_PER_DAY = 86_400_000; // 24 * MS_PER_HOUR
/** Default goal event type when a goal configuration names none (server engine rule). */
const DEFAULT_GOAL_EVENT_TYPE = 'Split Test Goal';
/** Floor applied to caller-supplied Monte Carlo counts so intervals stay meaningful. */
const MIN_MONTE_CARLO_SAMPLES = 100; // below ~100 draws a 95% interval is mostly noise
/** Decision statistics are rounded to 6 decimals, the precision the server StatisticsEngine persists. */
const STATISTIC_SCALE = 1_000_000; // 10^6 → 6 decimal places
/** Value Remaining reports this percentile of the per-draw relative improvement (server engine rule). */
const VALUE_REMAINING_PERCENTILE = 0.95; // 95th percentile, matches StatisticsEngine
/** Floor on the leader's rate when dividing, so a ~0 leader never divides by zero. */
const RELATIVE_LOSS_FLOOR = 1e-9; // matches StatisticsEngine max(θ_best, 1e-9)
/** `TrafficWeight` is decimal(7,4): weights are allocated in whole 0.0001 units before they are written. */
const TRAFFIC_WEIGHT_SCALE = 10_000; // 10^4 → the column's 4 decimal places
/** Percentage budget split across the active arms when their weights sum to 0 (uniform hash allocation). */
const DEFAULT_WEIGHT_BUDGET = 100; // mirrors SplitTests WeightAllocation DEFAULT_WEIGHT_BUDGET

// ── Seeded PRNG + Beta sampling (deterministic) ──────────────────────────────────────────────

/** Deterministic Mulberry32 PRNG returning uniform values strictly inside (0, 1). */
export function CreateSeededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        const raw = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        return raw <= 0 ? 1e-12 : raw >= 1 ? 1 - 1e-12 : raw;
    };
}

/** FNV-1a 32-bit hash used to derive a stable seed from a test ID. */
export function HashStringToSeed(input: string): number {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function sampleStandardNormal(rand: () => number): number {
    return Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());
}

/**
 * Gamma(shape, 1) via Marsaglia–Tsang (shape < 1 boosted). The boost draws its uniform BEFORE
 * recursing — the server `StatisticsEngine` order — so both tiers consume the PRNG identically.
 */
function sampleGamma(shape: number, rand: () => number): number {
    if (shape <= 0) {
        return 0;
    }
    if (shape < 1) {
        const u = rand();
        return sampleGamma(shape + 1, rand) * Math.pow(u, 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
        let x: number;
        let v: number;
        do {
            x = sampleStandardNormal(rand);
            v = 1 + c * x;
        } while (v <= 0);
        v = v * v * v;
        const u = rand();
        if (u < 1 - 0.0331 * x * x * x * x || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) {
            return d * v;
        }
    }
}

/** One draw from Beta(alpha, beta) via the Gamma ratio. */
export function SampleBeta(alpha: number, beta: number, rand: () => number): number {
    const safeAlpha = Math.max(1e-6, alpha);
    const safeBeta = Math.max(1e-6, beta);
    const g1 = sampleGamma(safeAlpha, rand);
    const g2 = sampleGamma(safeBeta, rand);
    const sum = g1 + g2;
    return sum > 0 ? g1 / sum : safeAlpha / (safeAlpha + safeBeta);
}

/** Complementary error function (Abramowitz & Stegun 7.1.26). */
function erfc(x: number): number {
    const z = Math.abs(x);
    const t = 1 / (1 + 0.5 * z);
    const poly = -1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))));
    const ans = t * Math.exp(-z * z + poly);
    return x >= 0 ? ans : 2 - ans;
}

/** Two-tailed two-proportion z-test p-value; null when either arm has no exposures. */
export function TwoProportionPValue(conversionsA: number, exposedA: number, conversionsB: number, exposedB: number): number | null {
    if (exposedA <= 0 || exposedB <= 0) {
        return null;
    }
    const pA = conversionsA / exposedA;
    const pB = conversionsB / exposedB;
    const pooled = (conversionsA + conversionsB) / (exposedA + exposedB);
    const variance = pooled * (1 - pooled) * (1 / exposedA + 1 / exposedB);
    if (variance <= 0) {
        return pA === pB ? 1 : 0;
    }
    return Math.max(0, Math.min(1, erfc(Math.abs(pA - pB) / Math.sqrt(variance) / Math.SQRT2)));
}

// ── Counting (live) ──────────────────────────────────────────────────────────────────────────

/** Arm counts for one goal plus each converted subject's first conversion time. */
interface ArmCounts {
    Assigned: number;
    Exposed: number;
    Conversions: number;
    /** Exposure time per exposed assignment (ms). */
    ExposureTimes: number[];
    /** First matching conversion time per converted assignment (ms). */
    ConversionTimes: number[];
}

/** Epoch ms of a Date / ISO string, or null. */
export function ToTime(value: Date | string | null | undefined): number | null {
    if (value == null) {
        return null;
    }
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : null;
}

/** True when a human event satisfies the goal configuration (server engine `matchesEngagementGoalConfig`). */
export function EventMatchesGoal(event: EngagementEventRow, goal: SplitTestGoalRow): boolean {
    const config = goal.ConfigurationObject;
    const explicitType = config?.EventType?.trim() || null;
    if (event.EventType === 'Split Test Expose' && explicitType !== 'Split Test Expose') {
        return false;
    }
    if (event.EventType !== (explicitType ?? DEFAULT_GOAL_EVENT_TYPE)) {
        return false;
    }
    if (config?.Channel && event.Channel !== config.Channel) {
        return false;
    }
    if (config?.SourceEntityID && !UUIDsEqual(event.SourceEntityID ?? '', config.SourceEntityID)) {
        return false;
    }
    if (!config?.SourceRecordID) {
        return true;
    }
    const target = config.SourceRecordID;
    const actual = event.SourceRecordID ?? '';
    return UUID_PATTERN.test(target) && UUID_PATTERN.test(actual) ? UUIDsEqual(actual, target) : actual === target;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Exposure time of an assignment: `FirstExposedAt`, else its first human expose event (null when never exposed). */
function exposureTimeOf(assignment: SplitTestAssignmentRow, firstExposeByVisitor: UUIDMap<number>): number | null {
    const first = ToTime(assignment.FirstExposedAt);
    if (first != null) {
        return first;
    }
    const fromEvent = assignment.VisitorID ? firstExposeByVisitor.Get(assignment.VisitorID) : undefined;
    if (fromEvent != null) {
        return fromEvent;
    }
    return assignment.ExposureCount > 0 ? ToTime(assignment.AssignedAt) : null;
}

/** Earliest human `Split Test Expose` event per visitor for this test. */
function firstExposeByVisitor(events: EngagementEventRow[]): UUIDMap<number> {
    const map = new UUIDMap<number>();
    for (const e of events) {
        const t = ToTime(e.OccurredAt);
        if (e.EventType !== 'Split Test Expose' || !e.VisitorID || t == null) {
            continue;
        }
        const prior = map.Get(e.VisitorID);
        if (prior == null || t < prior) {
            map.Set(e.VisitorID, t);
        }
    }
    return map;
}

/** Indexes exposed assignments by visitor (and promoted-from visitor) for event attribution. */
function indexAssignmentsByVisitor(assignments: SplitTestAssignmentRow[]): UUIDMap<SplitTestAssignmentRow> {
    const byVisitor = new UUIDMap<SplitTestAssignmentRow>();
    for (const a of assignments) {
        if (a.VisitorID) byVisitor.Set(a.VisitorID, a);
        if (a.PromotedFromVisitorID) byVisitor.Set(a.PromotedFromVisitorID, a);
    }
    return byVisitor;
}

/** Earliest in-window matching conversion time per assignment ID for one goal. */
function firstConversionByAssignment(
    goal: SplitTestGoalRow,
    humanEvents: EngagementEventRow[],
    byVisitor: UUIDMap<SplitTestAssignmentRow>,
    exposureByAssignment: UUIDMap<number>,
    windowMs: number,
): UUIDMap<number> {
    const conversions = new UUIDMap<number>();
    for (const event of humanEvents) {
        const assignment = event.VisitorID ? byVisitor.Get(event.VisitorID) : undefined;
        const occurred = ToTime(event.OccurredAt);
        if (!assignment || occurred == null || !EventMatchesGoal(event, goal)) continue;
        if (event.SplitTestVariantID && !UUIDsEqual(event.SplitTestVariantID, assignment.SplitTestVariantID)) continue;
        const exposedAt = exposureByAssignment.Get(assignment.ID);
        if (exposedAt == null || occurred < exposedAt || occurred - exposedAt > windowMs) continue;
        const prior = conversions.Get(assignment.ID);
        if (prior == null || occurred < prior) conversions.Set(assignment.ID, occurred);
    }
    return conversions;
}

/** Live per-arm counts for one goal. */
function countLive(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, humanEvents: EngagementEventRow[]): UUIDMap<ArmCounts> {
    const firstExpose = firstExposeByVisitor(humanEvents);
    const exposureByAssignment = new UUIDMap<number>();
    for (const a of input.Assignments) {
        const t = exposureTimeOf(a, firstExpose);
        if (t != null) exposureByAssignment.Set(a.ID, t);
    }
    const windowMs = Math.max(1, input.Test.AttributionWindowHours) * MS_PER_HOUR;
    const exposedAssignments = input.Assignments.filter((a) => exposureByAssignment.Has(a.ID));
    const conversions = firstConversionByAssignment(goal, humanEvents, indexAssignmentsByVisitor(exposedAssignments), exposureByAssignment, windowMs);
    const byVariant = GroupByUUID(input.Assignments, (a) => a.SplitTestVariantID);
    const result = new UUIDMap<ArmCounts>();
    for (const v of input.Variants) {
        const rows = byVariant.Get(v.ID) ?? [];
        const exposureTimes = rows.map((a) => exposureByAssignment.Get(a.ID)).filter((t): t is number => t != null);
        const conversionTimes = rows.map((a) => conversions.Get(a.ID)).filter((t): t is number => t != null);
        result.Set(v.ID, { Assigned: rows.length, Exposed: exposureTimes.length, Conversions: conversionTimes.length, ExposureTimes: exposureTimes, ConversionTimes: conversionTimes });
    }
    return result;
}

// ── Snapshots ────────────────────────────────────────────────────────────────────────────────

/** Latest snapshot per arm for one goal (empty map when the goal has none). */
export function LatestSnapshotsForGoal(snapshots: SplitTestSnapshotRow[], goalID: string): UUIDMap<SplitTestSnapshotRow> {
    const latest = new UUIDMap<SplitTestSnapshotRow>();
    for (const s of snapshots) {
        if (!UUIDsEqual(s.SplitTestGoalID, goalID)) continue;
        const prior = latest.Get(s.SplitTestVariantID);
        if (!prior || (ToTime(s.SnapshotAt) ?? 0) > (ToTime(prior.SnapshotAt) ?? 0)) {
            latest.Set(s.SplitTestVariantID, s);
        }
    }
    return latest;
}

// ── Posterior statistics ─────────────────────────────────────────────────────────────────────

interface Posterior {
    VariantID: string;
    Samples: number[];
}

/** Counts a posterior is drawn from (`Assigned` is the denominator for unexposed holdout arms). */
type PosteriorCounts = { Assigned?: number; Exposed: number; Conversions: number };

/**
 * Draws posterior samples for every arm, in the given order, from its counts. Holdout arms use
 * `Assigned` as the denominator (they are never exposed) — the server `StatisticsEngine` rule.
 */
function drawPosteriors(variants: SplitTestVariantRow[], counts: UUIDMap<PosteriorCounts>, sampleCount: number, seed: number): Posterior[] {
    const rand = CreateSeededRandom(seed);
    return variants.map((v) => {
        const c = counts.Get(v.ID) ?? { Assigned: 0, Exposed: 0, Conversions: 0 };
        const denominator = Math.max(0, v.IsHoldout ? (c.Assigned ?? 0) : c.Exposed);
        const conversions = Math.max(0, Math.min(denominator, c.Conversions));
        const alpha = (v.AlphaPrior != null && v.AlphaPrior > 0 ? v.AlphaPrior : UNINFORMATIVE_PRIOR) + conversions;
        const beta = (v.BetaPrior != null && v.BetaPrior > 0 ? v.BetaPrior : UNINFORMATIVE_PRIOR) + Math.max(0, denominator - conversions);
        const samples = new Array<number>(sampleCount);
        for (let i = 0; i < sampleCount; i++) samples[i] = SampleBeta(alpha, beta, rand);
        return { VariantID: v.ID, Samples: samples };
    });
}

/** Equal-tailed credible interval from posterior samples. */
function credibleInterval(samples: number[]): { Low: number; High: number } {
    const sorted = [...samples].sort((a, b) => a - b);
    const tail = (1 - CREDIBLE_LEVEL) / 2;
    return { Low: sorted[Math.floor(tail * (sorted.length - 1))], High: sorted[Math.ceil((1 - tail) * (sorted.length - 1))] };
}

/** P(arm is best) for each active arm, honoring the goal direction. */
function probBeatBest(posteriors: Posterior[], minimize: boolean): UUIDMap<number> {
    const wins = new UUIDMap<number>();
    posteriors.forEach((p) => wins.Set(p.VariantID, 0));
    const n = posteriors[0]?.Samples.length ?? 0;
    for (let s = 0; s < n; s++) {
        let best = posteriors[0];
        for (const p of posteriors) {
            if (minimize ? p.Samples[s] < best.Samples[s] : p.Samples[s] > best.Samples[s]) best = p;
        }
        wins.Set(best.VariantID, (wins.Get(best.VariantID) ?? 0) + 1);
    }
    const result = new UUIDMap<number>();
    posteriors.forEach((p) => result.Set(p.VariantID, n > 0 ? (wins.Get(p.VariantID) ?? 0) / n : 0));
    return result;
}

/** Pairwise posterior P(challenger beats control). */
function pairwiseProb(challenger: Posterior, control: Posterior, minimize: boolean): number {
    let wins = 0;
    for (let s = 0; s < challenger.Samples.length; s++) {
        if (minimize ? challenger.Samples[s] < control.Samples[s] : challenger.Samples[s] > control.Samples[s]) wins++;
    }
    return challenger.Samples.length > 0 ? wins / challenger.Samples.length : 0;
}

// ── Assembly ─────────────────────────────────────────────────────────────────────────────────

/** The test's primary goal (first `Primary`, else first non-guardrail goal). */
export function PrimaryGoalOf(goals: SplitTestGoalRow[]): SplitTestGoalRow | null {
    return goals.find((g) => g.GoalRole === 'Primary') ?? goals.find((g) => g.GoalRole !== 'Guardrail') ?? null;
}

/** Arms ordered control first, then by variant key. */
export function OrderVariants(variants: SplitTestVariantRow[]): SplitTestVariantRow[] {
    return [...variants].sort((a, b) => Number(b.IsControl) - Number(a.IsControl) || a.VariantKey.localeCompare(b.VariantKey));
}

interface GoalCounts {
    Source: 'snapshot' | 'live';
    Counts: UUIDMap<ArmCounts>;
    Snapshots: UUIDMap<SplitTestSnapshotRow>;
    /**
     * True when conversions cannot be known: the goal is not an engagement-event goal (so live
     * engagement events must not be read as its conversions) and no complete snapshot set exists.
     * Assigned / Exposed are still real; Conversions are 0 and no statistics are derived.
     */
    ConversionsUnavailable: boolean;
}

/**
 * True when live conversions for `goal` can be computed from engagement events. Only
 * `Engagement Event` goals (or rows without a `GoalKind`) match events; `Manual`, `Comms Activity`
 * and `Entity Condition` goals are evaluated server-side and only reach the client as snapshots.
 */
export function GoalSupportsLiveConversions(goal: { GoalKind?: SplitTestGoalRow['GoalKind'] | null }): boolean {
    return !goal.GoalKind || goal.GoalKind === 'Engagement Event';
}

/** The `DataNote` for a goal whose conversions need a snapshot. */
function snapshotRequiredNote(goal: SplitTestGoalRow): string {
    return `Snapshot required for ${goal.GoalKind} goals — conversions are not inferred from engagement events.`;
}

/** Live arm counts with conversions dropped (exposure is real; conversions are unknown). */
function withoutConversions(counts: UUIDMap<ArmCounts>): UUIDMap<ArmCounts> {
    const result = new UUIDMap<ArmCounts>();
    for (const [id, c] of counts) {
        result.Set(id, { ...c, Conversions: 0, ConversionTimes: [] });
    }
    return result;
}

/**
 * Counts for a goal from its latest snapshots when every ACTIVE arm has one, else live. An
 * eliminated arm without a snapshot keeps its live history (counts are never zeroed out).
 */
function goalCounts(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, humanEvents: EngagementEventRow[], live: UUIDMap<ArmCounts> | null): GoalCounts {
    const snapshots = LatestSnapshotsForGoal(input.Snapshots, goal.ID);
    const active = input.Variants.filter((v) => !v.IsHoldout && !ParseVariantEliminationState(v.Configuration).Eliminated);
    let liveCounts = live;
    const liveFor = (): UUIDMap<ArmCounts> => {
        liveCounts = liveCounts ?? countLive(input, goal, humanEvents);
        return GoalSupportsLiveConversions(goal) ? liveCounts : withoutConversions(liveCounts);
    };
    if (active.length > 0 && active.every((v) => snapshots.Has(v.ID))) {
        const counts = new UUIDMap<ArmCounts>();
        for (const v of input.Variants) {
            const s = snapshots.Get(v.ID);
            const eliminatedWithoutSnapshot = !s && !v.IsHoldout && ParseVariantEliminationState(v.Configuration).Eliminated;
            const fallback = eliminatedWithoutSnapshot ? liveFor().Get(v.ID) : undefined;
            counts.Set(v.ID, fallback ?? { Assigned: s?.AssignedCount ?? 0, Exposed: s?.ExposedCount ?? 0, Conversions: s?.ConversionsCount ?? 0, ExposureTimes: [], ConversionTimes: [] });
        }
        return { Source: 'snapshot', Counts: counts, Snapshots: snapshots, ConversionsUnavailable: false };
    }
    if (!GoalSupportsLiveConversions(goal)) {
        return { Source: 'live', Counts: liveFor(), Snapshots: new UUIDMap<SplitTestSnapshotRow>(), ConversionsUnavailable: true };
    }
    return { Source: 'live', Counts: liveFor(), Snapshots: new UUIDMap<SplitTestSnapshotRow>(), ConversionsUnavailable: false };
}

/** True when an arm competes for traffic: not a holdout and not eliminated. */
function isActiveArm(v: SplitTestVariantRow, elimination: UUIDMap<VariantEliminationState>): boolean {
    return !v.IsHoldout && !(elimination.Get(v.ID)?.Eliminated ?? false);
}

/** Elimination state of every arm, keyed by variant ID. */
function eliminationStates(variants: SplitTestVariantRow[]): UUIDMap<VariantEliminationState> {
    const result = new UUIDMap<VariantEliminationState>();
    for (const v of variants) result.Set(v.ID, ParseVariantEliminationState(v.Configuration));
    return result;
}

/** Posterior draws for every arm, plus the active (non-holdout, non-eliminated) subset and its P(best). */
interface ArmPosteriors {
    Ordered: SplitTestVariantRow[];
    Elimination: UUIDMap<VariantEliminationState>;
    Active: SplitTestVariantRow[];
    /** Aligned with `Ordered`. */
    Posteriors: Posterior[];
    /** Aligned with `Active`. */
    ActivePosteriors: Posterior[];
    PBest: UUIDMap<number>;
    Minimize: boolean;
}

function monteCarloSampleCount(input: SplitTestAnalyticsInput): number {
    return Math.max(MIN_MONTE_CARLO_SAMPLES, Math.floor(input.MonteCarloSamples ?? DEFAULT_MONTE_CARLO_SAMPLES));
}

/**
 * Variants in the server engine's draw order (`ORDER BY VariantKey ASC`, case-insensitive like the
 * default SQL collation), so browser posteriors consume the PRNG stream exactly like the server's.
 */
function serverDrawOrder(variants: SplitTestVariantRow[]): SplitTestVariantRow[] {
    return [...variants].sort((a, b) => a.VariantKey.localeCompare(b.VariantKey, undefined, { sensitivity: 'base' }) || a.ID.localeCompare(b.ID));
}

/**
 * Draws every arm's posterior once and derives P(best) over the active arms, using the server's seed
 * (`HashStringToSeed(`${TestID}:${GoalID}`)`) and draw order so browser and server agree.
 */
function drawArmPosteriors(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, gc: GoalCounts): ArmPosteriors {
    const ordered = OrderVariants(input.Variants);
    const elimination = eliminationStates(ordered);
    const active = ordered.filter((v) => isActiveArm(v, elimination));
    const drawn = drawPosteriors(serverDrawOrder(input.Variants), gc.Counts, monteCarloSampleCount(input), HashStringToSeed(`${input.Test.ID}:${goal.ID}`));
    const drawnByID = new UUIDMap<Posterior>(drawn.map((p) => [p.VariantID, p]));
    const posteriors = ordered.map((v) => drawnByID.Get(v.ID) ?? { VariantID: v.ID, Samples: [] });
    const activePosteriors = active.map((v) => drawnByID.Get(v.ID) ?? { VariantID: v.ID, Samples: [] });
    const minimize = goal.Direction === 'Minimize';
    return { Ordered: ordered, Elimination: elimination, Active: active, Posteriors: posteriors, ActivePosteriors: activePosteriors, PBest: probBeatBest(activePosteriors, minimize), Minimize: minimize };
}

/** Posterior decision statistics over the active arms (all from the same draws as P(best)). */
interface DecisionStats {
    /** FULL-PRECISION expected loss per active arm (stopping rules compare this; rows show it rounded). */
    ExpectedLoss: UUIDMap<number>;
    ValueRemaining: number | null;
    ProbInROPE: number | null;
    ProbInROPEVsControl: number | null;
}

/** Everything one arm's metric row is derived from. */
interface MetricContext {
    Arms: ArmPosteriors;
    Counts: GoalCounts;
    /** The baseline control (the flagged control even when eliminated) — never a substituted treatment. */
    ControlID: string | null;
    ControlCounts: ArmCounts | undefined;
    /** True when the stored snapshot P(best) values predate the current active/eliminated membership. */
    SnapshotProbsStale: boolean;
    TotalWeight: number;
    /** Null when conversions are unavailable (no statistics are derived). */
    Decision: DecisionStats | null;
}

/** Per-arm metric rows for the primary goal plus the posterior decision statistics. */
interface PrimaryArmStats {
    Metrics: VariantMetrics[];
    Decision: DecisionStats | null;
    /** The baseline control when it is still active (null when dropped/eliminated or absent). */
    ActiveControlID: string | null;
}

/**
 * The baseline control across ALL non-holdout arms (the flagged control, else the first non-holdout
 * arm when none is flagged) — so dropping the control never promotes a treatment into the control role.
 */
function baselineControlOf(ordered: SplitTestVariantRow[]): SplitTestVariantRow | null {
    return ordered.find((v) => !v.IsHoldout && v.IsControl) ?? ordered.find((v) => !v.IsHoldout) ?? null;
}

/**
 * True when the latest snapshots' stored P(best) values were computed over a different arm set than
 * the current one (an active arm has none, or an eliminated arm still carries one).
 */
function snapshotProbsAreStale(arms: ArmPosteriors, gc: GoalCounts): boolean {
    if (gc.Source !== 'snapshot') return false;
    return arms.Ordered.some((v) => {
        if (v.IsHoldout) return false;
        const stored = gc.Snapshots.Get(v.ID)?.BayesianProbBeatBest;
        return isActiveArm(v, arms.Elimination) ? stored == null : stored != null;
    });
}

/** Builds the per-arm metric rows (and decision statistics) for the primary goal. */
function buildVariantMetrics(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, gc: GoalCounts, ropeHalfWidth: number | null): PrimaryArmStats {
    const arms = drawArmPosteriors(input, goal, gc);
    const control = baselineControlOf(arms.Ordered);
    const activeControl = control && isActiveArm(control, arms.Elimination) ? control : null;
    const decision = gc.ConversionsUnavailable ? null : computeDecisionStats(arms, gc.Counts, activeControl?.ID ?? null, ropeHalfWidth);
    const ctx: MetricContext = {
        Arms: arms, Counts: gc, ControlID: control?.ID ?? null, ControlCounts: control ? gc.Counts.Get(control.ID) : undefined,
        SnapshotProbsStale: snapshotProbsAreStale(arms, gc),
        TotalWeight: arms.Ordered.reduce((sum, v) => sum + Math.max(0, v.TrafficWeight), 0), Decision: decision,
    };
    return { Metrics: arms.Ordered.map((v, idx) => armMetrics(v, idx, ctx)), Decision: decision, ActiveControlID: activeControl?.ID ?? null };
}

/** P(best) for an active arm: the stored snapshot value unless snapshots are stale, then the recomputed one. */
function armProbBeatBest(v: SplitTestVariantRow, ctx: MetricContext): number | null {
    const recomputed = ctx.Arms.PBest.Get(v.ID) ?? null;
    if (ctx.SnapshotProbsStale) return recomputed;
    return ctx.Counts.Snapshots.Get(v.ID)?.BayesianProbBeatBest ?? recomputed;
}

/** One arm's metric row. */
function armMetrics(v: SplitTestVariantRow, idx: number, ctx: MetricContext): VariantMetrics {
    const c = ctx.Counts.Counts.Get(v.ID) ?? { Assigned: 0, Exposed: 0, Conversions: 0, ExposureTimes: [], ConversionTimes: [] };
    const isControl = ctx.ControlID != null && UUIDsEqual(ctx.ControlID, v.ID);
    const elimination = ctx.Arms.Elimination.Get(v.ID) ?? activeEliminationState();
    if (!ctx.Decision) {
        return unavailableMetrics(v, c, isControl, ctx.TotalWeight, elimination);
    }
    const snap = ctx.Counts.Snapshots.Get(v.ID);
    const ci = credibleInterval(ctx.Arms.Posteriors[idx].Samples);
    const rate = c.Exposed > 0 ? c.Conversions / c.Exposed : 0;
    const cc = ctx.ControlCounts;
    const controlRate = cc && cc.Exposed > 0 ? cc.Conversions / cc.Exposed : 0;
    const active = isActiveArm(v, ctx.Arms.Elimination);
    return {
        ...armIdentity(v, isControl, ctx.TotalWeight, elimination),
        Assigned: c.Assigned, Exposed: c.Exposed, Conversions: c.Conversions,
        ConversionRate: snap ? snap.ConversionRate : rate,
        LiftVsControl: isControl || controlRate <= 0 ? null : (rate - controlRate) / controlRate,
        CredibleLow: snap?.CredibleIntervalLow ?? ci.Low,
        CredibleHigh: snap?.CredibleIntervalHigh ?? ci.High,
        ProbBeatBest: active ? armProbBeatBest(v, ctx) : null,
        PValue: isControl || v.IsHoldout || !cc ? null : (snap?.FrequentistPValue ?? TwoProportionPValue(c.Conversions, c.Exposed, cc.Conversions, cc.Exposed)),
        ExpectedLoss: active ? roundLoss(ctx.Decision.ExpectedLoss.Get(v.ID)) : null,
    };
}

/** The identity / traffic / elimination subset of a metric row. */
type ArmIdentityFields = Pick<
    VariantMetrics,
    'VariantID' | 'VariantKey' | 'Name' | 'IsControl' | 'IsHoldout' | 'TrafficWeight' | 'TrafficShare' | 'Eliminated' | 'EliminationReason' | 'EliminatedAt' | 'EliminationProbBeatBest'
>;

/** The identity / traffic / elimination fields every metric row shares. */
function armIdentity(v: SplitTestVariantRow, isControl: boolean, totalWeight: number, elimination: VariantEliminationState): ArmIdentityFields {
    return {
        VariantID: v.ID, VariantKey: v.VariantKey, Name: v.Name, IsControl: isControl, IsHoldout: v.IsHoldout,
        TrafficWeight: v.TrafficWeight, TrafficShare: totalWeight > 0 ? Math.max(0, v.TrafficWeight) / totalWeight : 0,
        Eliminated: elimination.Eliminated, EliminationReason: elimination.EliminationReason,
        EliminatedAt: elimination.EliminatedAt, EliminationProbBeatBest: elimination.EliminationProbBeatBest,
    };
}

/** One arm's metrics when its conversions are unknown: real exposure, no derived statistics. */
function unavailableMetrics(v: SplitTestVariantRow, c: ArmCounts, isControl: boolean, totalWeight: number, elimination: VariantEliminationState): VariantMetrics {
    return {
        ...armIdentity(v, isControl, totalWeight, elimination),
        Assigned: c.Assigned, Exposed: c.Exposed, Conversions: 0, ConversionRate: 0, LiftVsControl: null,
        CredibleLow: null, CredibleHigh: null, ProbBeatBest: null, PValue: null, ExpectedLoss: null,
    };
}

// ── Decision statistics (Expected Loss, Value Remaining, ROPE) — formulas mirror the server StatisticsEngine ──

/** Rounds a statistic to 6 decimals (the server engine's precision). */
function round6(value: number): number {
    return Math.round(value * STATISTIC_SCALE) / STATISTIC_SCALE;
}

/** Presentation rounding for a full-precision expected loss (null stays null). */
function roundLoss(value: number | undefined): number | null {
    return value == null ? null : round6(value);
}

/** Active posteriors ordered by P(best) descending (ties keep the earlier arm first). */
function rankByProbBest(posteriors: Posterior[], pBest: UUIDMap<number>): Posterior[] {
    return posteriors
        .map((p, i) => ({ P: p, Index: i, Prob: pBest.Get(p.VariantID) ?? 0 }))
        .sort((a, b) => b.Prob - a.Prob || a.Index - b.Index)
        .map((x) => x.P);
}

/** Decision statistics over the active arms; `controlID` is the ACTIVE control (null when eliminated/absent). */
function computeDecisionStats(arms: ArmPosteriors, counts: UUIDMap<ArmCounts>, controlID: string | null, rope: number | null): DecisionStats {
    const ranked = rankByProbBest(arms.ActivePosteriors, arms.PBest);
    const best = ranked[0] ?? null;
    const runnerUp = ranked[1] ?? null;
    const exposedActive = arms.Active.filter((v) => (counts.Get(v.ID)?.Exposed ?? 0) > 0).length;
    const control = controlID ? arms.ActivePosteriors.find((p) => UUIDsEqual(p.VariantID, controlID)) : undefined;
    const ropeSet = rope != null && Number.isFinite(rope) && rope > 0;
    return {
        ExpectedLoss: expectedLosses(arms.ActivePosteriors, arms.Minimize),
        ValueRemaining: best && exposedActive >= 2 ? valueRemaining(best, arms.ActivePosteriors, arms.Minimize) : null,
        ProbInROPE: ropeSet && best && runnerUp ? probWithinRope(best, runnerUp, rope) : null,
        ProbInROPEVsControl: ropeSet && best && control && !UUIDsEqual(control.VariantID, best.VariantID) ? probWithinRope(best, control, rope) : null,
    };
}

/** The best competing draw at sample `s` (max when maximizing, min when minimizing). */
function extremeAt(posteriors: Posterior[], s: number, minimize: boolean): number {
    let extreme = posteriors[0].Samples[s];
    for (const p of posteriors) {
        const v = p.Samples[s];
        if (minimize ? v < extreme : v > extreme) extreme = v;
    }
    return extreme;
}

/**
 * Full-precision expected loss per active arm: Maximize `mean_s max(0, max_j θ_j − θ_i)`, Minimize
 * `mean_s max(0, θ_i − min_j θ_j)`; exactly 0 when only one arm is active. Never rounded here —
 * stopping rules compare the raw value and only the displayed row is rounded.
 */
function expectedLosses(posteriors: Posterior[], minimize: boolean): UUIDMap<number> {
    const result = new UUIDMap<number>();
    if (posteriors.length === 1) {
        result.Set(posteriors[0].VariantID, 0);
        return result;
    }
    const n = posteriors[0]?.Samples.length ?? 0;
    const sums = new Array<number>(posteriors.length).fill(0);
    for (let s = 0; s < n; s++) {
        const extreme = extremeAt(posteriors, s, minimize);
        posteriors.forEach((p, i) => {
            sums[i] += Math.max(0, minimize ? p.Samples[s] - extreme : extreme - p.Samples[s]);
        });
    }
    posteriors.forEach((p, i) => result.Set(p.VariantID, n > 0 ? sums[i] / n : 0));
    return result;
}

/** 95th percentile of the relative improvement over the leader still available per draw. */
function valueRemaining(best: Posterior, posteriors: Posterior[], minimize: boolean): number {
    const n = best.Samples.length;
    const values = new Array<number>(n);
    for (let s = 0; s < n; s++) {
        const leader = best.Samples[s];
        const extreme = extremeAt(posteriors, s, minimize);
        values[s] = Math.max(0, (minimize ? leader - extreme : extreme - leader) / Math.max(leader, RELATIVE_LOSS_FLOOR));
    }
    values.sort((a, b) => a - b);
    return round6(values[Math.ceil(VALUE_REMAINING_PERCENTILE * (n - 1))] ?? 0);
}

/** Fraction of draws where the two arms are within `halfWidth` of each other. */
function probWithinRope(a: Posterior, b: Posterior, halfWidth: number): number {
    const n = a.Samples.length;
    let inside = 0;
    for (let s = 0; s < n; s++) {
        if (Math.abs(a.Samples[s] - b.Samples[s]) <= halfWidth) inside++;
    }
    return n > 0 ? round6(inside / n) : 0;
}

/** Best challenger (highest P(best)) and its pairwise P(beats control), recomputed from the counts. */
function challengerVsControl(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, metrics: VariantMetrics[]): { Challenger: VariantMetrics | null; Control: VariantMetrics | null; Prob: number | null } {
    const active = metrics.filter((m) => !m.IsHoldout && !m.Eliminated);
    // Only an ACTIVE control is a comparison baseline: a dropped control yields null comparisons.
    const control = active.find((m) => m.IsControl) ?? null;
    const challengers = active.filter((m) => !m.IsControl).sort((a, b) => (b.ProbBeatBest ?? 0) - (a.ProbBeatBest ?? 0));
    const challenger = challengers[0] ?? null;
    if (!control || !challenger) {
        return { Challenger: challenger, Control: control, Prob: null };
    }
    const counts = new UUIDMap<PosteriorCounts>([
        [control.VariantID, { Exposed: control.Exposed, Conversions: control.Conversions }],
        [challenger.VariantID, { Exposed: challenger.Exposed, Conversions: challenger.Conversions }],
    ]);
    const pair = input.Variants.filter((v) => UUIDsEqual(v.ID, control.VariantID) || UUIDsEqual(v.ID, challenger.VariantID));
    const posteriors = drawPosteriors(pair, counts, monteCarloSampleCount(input), HashStringToSeed(`${input.Test.ID.toLowerCase()}:pair`));
    const c = posteriors.find((p) => UUIDsEqual(p.VariantID, challenger.VariantID));
    const k = posteriors.find((p) => UUIDsEqual(p.VariantID, control.VariantID));
    return { Challenger: challenger, Control: control, Prob: c && k ? pairwiseProb(c, k, goal.Direction === 'Minimize') : null };
}

/** Evaluates every guardrail goal against its kill threshold. */
function evaluateGuardrails(input: SplitTestAnalyticsInput, humanEvents: EngagementEventRow[], primaryLive: UUIDMap<ArmCounts> | null): GuardrailResult[] {
    const ordered = OrderVariants(input.Variants).filter((v) => !v.IsHoldout);
    return input.Goals.filter((g) => g.GoalRole === 'Guardrail').map((goal) => {
        const gc = goalCounts(input, goal, humanEvents, null);
        const threshold = goal.GuardrailKillThreshold;
        if (gc.ConversionsUnavailable) {
            return unavailableGuardrail(goal, ordered, gc, primaryLive);
        }
        const arms = ordered.map((v): GuardrailArmObservation => {
            const c = gc.Counts.Get(v.ID);
            const exposed = c?.Exposed ?? primaryLive?.Get(v.ID)?.Exposed ?? 0;
            const rate = exposed > 0 ? (c?.Conversions ?? 0) / exposed : 0;
            const over = threshold != null && (goal.Direction === 'Minimize' ? rate > threshold : rate < threshold);
            return { VariantKey: v.VariantKey, Exposed: exposed, Rate: rate, Breached: over && exposed >= GUARDRAIL_MIN_SAMPLE_SIZE };
        });
        const status: GuardrailStatus = arms.some((a) => a.Breached) ? 'Breached' : arms.every((a) => a.Exposed < GUARDRAIL_MIN_SAMPLE_SIZE) ? 'Insufficient data' : 'Within limit';
        return { GoalID: goal.ID, Name: goal.Name, Direction: goal.Direction, Threshold: threshold, Status: status, Arms: arms };
    });
}

/** A guardrail whose conversions are unknown: never breached, always `Insufficient data`. */
function unavailableGuardrail(goal: SplitTestGoalRow, ordered: SplitTestVariantRow[], gc: GoalCounts, primaryLive: UUIDMap<ArmCounts> | null): GuardrailResult {
    const arms = ordered.map((v): GuardrailArmObservation => ({
        VariantKey: v.VariantKey, Exposed: gc.Counts.Get(v.ID)?.Exposed ?? primaryLive?.Get(v.ID)?.Exposed ?? 0, Rate: 0, Breached: false,
    }));
    return { GoalID: goal.ID, Name: goal.Name, Direction: goal.Direction, Threshold: goal.GuardrailKillThreshold, Status: 'Insufficient data', Arms: arms };
}

/** `YYYY-MM-DD` UTC day key of an epoch-ms time. */
export function UtcDayKey(time: number): string {
    return new Date(time).toISOString().slice(0, 10);
}

/** Cumulative daily conversion rate per arm from live exposure + conversion times. */
export function BuildCumulativeSeries(variants: SplitTestVariantRow[], counts: UUIDMap<ArmCounts>, startTime: number | null, endTime: number): CumulativeSeries {
    const ordered = OrderVariants(variants).filter((v) => !v.IsHoldout);
    const allExposures = ordered.flatMap((v) => counts.Get(v.ID)?.ExposureTimes ?? []);
    if (allExposures.length === 0) {
        return { Days: [], Lines: [] };
    }
    let firstExposure = startTime ?? Infinity;
    let lastExposure = endTime;
    for (const t of allExposures) {
        if (t < firstExposure) firstExposure = t;
        if (t > lastExposure) lastExposure = t;
    }
    const first = Math.floor(firstExposure / MS_PER_DAY) * MS_PER_DAY;
    const last = Math.floor(lastExposure / MS_PER_DAY) * MS_PER_DAY;
    const dayEnds: number[] = [];
    for (let d = first; d <= last; d += MS_PER_DAY) dayEnds.push(d + MS_PER_DAY);
    const lines = ordered.map((v): CumulativeSeriesLine => {
        const c = counts.Get(v.ID);
        const exposures = [...(c?.ExposureTimes ?? [])].sort((a, b) => a - b);
        const conversions = [...(c?.ConversionTimes ?? [])].sort((a, b) => a - b);
        const rates = dayEnds.map((end) => {
            const exposed = countBefore(exposures, end);
            return exposed > 0 ? countBefore(conversions, end) / exposed : null;
        });
        return { VariantID: v.ID, VariantKey: v.VariantKey, Name: v.Name, IsControl: v.IsControl, Rates: rates };
    });
    return { Days: dayEnds.map((end) => UtcDayKey(end - MS_PER_DAY)), Lines: lines };
}

/** Number of sorted values strictly below `limit` (binary search). */
function countBefore(sorted: number[], limit: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid] < limit) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/** Events belonging to this test (by `SplitTestID`, or to one of its arms). */
function eventsForTest(input: SplitTestAnalyticsInput): EngagementEventRow[] {
    const armIDs = new UUIDSet(input.Variants.map((v) => v.ID));
    return input.Events.filter((e) => (e.SplitTestID ? UUIDsEqual(e.SplitTestID, input.Test.ID) : true) && (!e.SplitTestVariantID || armIDs.Has(e.SplitTestVariantID)));
}

/** 1-based day of the test, or null before it starts. */
export function TestDayNumber(test: SplitTestRow, now: Date): number | null {
    const started = ToTime(test.StartedAt);
    if (started == null) {
        return null;
    }
    const end = ToTime(test.EndedAt) ?? now.getTime();
    return Math.max(1, Math.floor((end - started) / MS_PER_DAY) + 1);
}

/** Empty result for a test without a primary goal. */
function emptyAnalytics(input: SplitTestAnalyticsInput, excluded: number): SplitTestAnalytics {
    return {
        TestID: input.Test.ID,
        Source: 'none', SnapshotAt: null, PrimaryGoalID: null, PrimaryGoalName: null, Variants: [], TotalAssigned: input.Assignments.length, TotalExposed: 0, TotalConversions: 0,
        ProbChallengerBeatsControl: null, ChallengerKey: null, ControlKey: null, ChallengerPValue: null, RecommendedWinner: null, InBurnIn: false, MinExposedPerArm: 0,
        Guardrails: [], GuardrailsHealthy: true, Series: { Days: [], Lines: [] }, ExcludedMachineEventCount: excluded, DayNumber: TestDayNumber(input.Test, input.Now),
        ValueRemaining: null, ProbInROPE: null, ProbInROPEVsControl: null, RopeHalfWidth: null, BanditAlgorithm: null,
    };
}

/** Latest `SnapshotAt` across a goal's snapshots. */
function latestSnapshotAt(snapshots: UUIDMap<SplitTestSnapshotRow>): Date | null {
    let latest: number | null = null;
    for (const s of snapshots.Values()) {
        const t = ToTime(s.SnapshotAt);
        if (t != null && (latest == null || t > latest)) latest = t;
    }
    return latest == null ? null : new Date(latest);
}

/**
 * Computes the full analytics for one split test. Pure and deterministic: the same rows (and the
 * same `Now`) always yield the same numbers. Eliminated arms (see {@link ParseVariantEliminationState})
 * are excluded from the active posterior competition exactly like holdouts.
 */
export function ComputeSplitTestAnalytics(input: SplitTestAnalyticsInput): SplitTestAnalytics {
    const testEvents = eventsForTest(input);
    const humanEvents = testEvents.filter((e) => !e.IsMachineEvent);
    const excluded = testEvents.length - humanEvents.length;
    const goal = PrimaryGoalOf(input.Goals);
    if (!goal) {
        return emptyAnalytics(input, excluded);
    }
    const config = ParseSplitTestDecisionConfig(input.Test.Configuration);
    const live = input.Assignments.length > 0 ? countLive(input, goal, humanEvents) : null;
    const gc = goalCounts(input, goal, humanEvents, live);
    const { Metrics: metrics, Decision: decision, ActiveControlID: activeControlID } = buildVariantMetrics(input, goal, gc, config.RopeHalfWidth);
    const unavailable = gc.ConversionsUnavailable;
    const active = metrics.filter((m) => !m.IsHoldout && !m.Eliminated);
    const activeControl = activeControlID ? (active.find((m) => UUIDsEqual(m.VariantID, activeControlID)) ?? null) : null;
    const pair = unavailable ? { Challenger: null, Control: activeControl, Prob: null } : challengerVsControl(input, goal, metrics);
    const minExposed = active.length > 0 ? Math.min(...active.map((m) => m.Exposed)) : 0;
    const guardrails = evaluateGuardrails(input, humanEvents, live);
    const endTime = ToTime(input.Test.EndedAt) ?? input.Now.getTime();
    return {
        TestID: input.Test.ID,
        Source: gc.Source, SnapshotAt: gc.Source === 'snapshot' ? latestSnapshotAt(gc.Snapshots) : null,
        PrimaryGoalID: goal.ID, PrimaryGoalName: goal.Name, Variants: metrics,
        TotalAssigned: metrics.reduce((s, m) => s + m.Assigned, 0), TotalExposed: metrics.reduce((s, m) => s + m.Exposed, 0), TotalConversions: metrics.reduce((s, m) => s + m.Conversions, 0),
        ProbChallengerBeatsControl: pair.Prob, ChallengerKey: pair.Challenger?.VariantKey ?? null, ControlKey: pair.Control?.VariantKey ?? null, ChallengerPValue: pair.Control ? (pair.Challenger?.PValue ?? null) : null,
        RecommendedWinner: unavailable || !decision ? null : resolveRecommendedWinner(input.Test, active, activeControl, decision.ExpectedLoss, config.ExpectedLossThreshold),
        InBurnIn: active.length > 0 && minExposed < input.Test.MinSampleSizePerVariant, MinExposedPerArm: minExposed,
        Guardrails: guardrails, GuardrailsHealthy: guardrails.every((g) => g.Status !== 'Breached'),
        Series: live && !unavailable ? BuildCumulativeSeries(input.Variants, live, ToTime(input.Test.StartedAt), endTime) : { Days: [], Lines: [] },
        ExcludedMachineEventCount: excluded, DayNumber: TestDayNumber(input.Test, input.Now),
        DataNote: unavailable ? snapshotRequiredNote(goal) : null,
        ValueRemaining: decision?.ValueRemaining ?? null, ProbInROPE: decision?.ProbInROPE ?? null, ProbInROPEVsControl: decision?.ProbInROPEVsControl ?? null,
        RopeHalfWidth: config.RopeHalfWidth, BanditAlgorithm: config.BanditAlgorithm,
    };
}

/**
 * The arm to recommend: the promoted winner when set; else the unique non-control active arm whose
 * P(best) clears `ConfidenceThreshold`; else — when `expectedLossThreshold` is set and EVERY active arm
 * has reached `MinSampleSizePerVariant` (the server gate) — the expected-loss winner across ALL
 * eligible active arms (control included), ranked by lowest FULL-PRECISION loss, ties broken by higher
 * P(best), null on an exact tie of both. A control winner is suppressed (the UI only promotes a
 * challenger). Never against an unseen active control.
 */
function resolveRecommendedWinner(
    test: SplitTestRow,
    active: VariantMetrics[],
    activeControl: VariantMetrics | null,
    rawExpectedLoss: UUIDMap<number>,
    expectedLossThreshold: number | null,
): VariantMetrics | null {
    if (test.Status === 'Killed') {
        return null;
    }
    if (test.WinnerVariantID) {
        return active.find((m) => UUIDsEqual(m.VariantID, test.WinnerVariantID)) ?? null;
    }
    // An arm nobody saw (or a comparison against an unseen control) is a prior, not evidence.
    if (activeControl && activeControl.Exposed <= 0) {
        return null;
    }
    const byConfidence = uniqueBest(
        active.filter((m) => !m.IsControl && m.Exposed > 0 && (m.ProbBeatBest ?? 0) >= test.ConfidenceThreshold),
        (m) => m.ProbBeatBest ?? 0,
    );
    if (byConfidence || expectedLossThreshold == null) {
        return byConfidence;
    }
    if (active.length === 0 || !active.every((m) => m.Exposed >= test.MinSampleSizePerVariant)) {
        return null;
    }
    const winner = expectedLossWinner(active, rawExpectedLoss, expectedLossThreshold);
    return winner && !winner.IsControl ? winner : null;
}

/** Lowest full-precision loss at or under `threshold` (ties → higher P(best); exact tie of both → null). */
function expectedLossWinner(active: VariantMetrics[], rawExpectedLoss: UUIDMap<number>, threshold: number): VariantMetrics | null {
    let best: { Metric: VariantMetrics; Loss: number; Prob: number } | null = null;
    let tied = false;
    for (const m of active) {
        const loss = rawExpectedLoss.Get(m.VariantID);
        if (m.Exposed <= 0 || loss == null || !Number.isFinite(loss) || loss > threshold) continue;
        const prob = m.ProbBeatBest ?? Number.NEGATIVE_INFINITY;
        if (!best || loss < best.Loss || (loss === best.Loss && prob > best.Prob)) {
            best = { Metric: m, Loss: loss, Prob: prob };
            tied = false;
        } else if (loss === best.Loss && prob === best.Prob) {
            tied = true;
        }
    }
    return best && !tied ? best.Metric : null;
}

/** The candidate with the strictly highest score; null when there are none or the top score is tied. */
function uniqueBest(candidates: VariantMetrics[], score: (m: VariantMetrics) => number): VariantMetrics | null {
    let best: VariantMetrics | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    let tied = false;
    for (const c of candidates) {
        const value = score(c);
        if (value > bestScore) {
            bestScore = value;
            best = c;
            tied = false;
        } else if (value === bestScore) {
            tied = true;
        }
    }
    return tied ? null : best;
}

// ── Manual drop / restore planning (pure — the L3 host applies the plans to entities) ─────────

// Weight arithmetic mirrors `@memberjunction/split-tests` WeightAllocation (DistributeWeightBudget,
// PlanDropWeights, PlanRestoreWeights) line-for-line, so the Web Studio Drop/Restore writes exactly
// what the server engine would.

function round4(value: number): number {
    return Math.round(value * TRAFFIC_WEIGHT_SCALE) / TRAFFIC_WEIGHT_SCALE;
}

function toWeightUnits(value: number): number {
    return Math.max(0, Math.round(value * TRAFFIC_WEIGHT_SCALE));
}

function sumOf(values: ReadonlyArray<number>): number {
    return values.reduce((sum, v) => sum + v, 0);
}

/**
 * Splits `budget` across `shares` proportionally (equally when every share is 0) in whole 0.0001
 * units by largest remainder: never negative, and the result sums exactly to `round4(budget)`.
 */
export function DistributeWeightBudget(shares: ReadonlyArray<number>, budget: number): number[] {
    const count = shares.length;
    if (count === 0) return [];
    const totalUnits = toWeightUnits(budget);
    const clean = shares.map((s) => (Number.isFinite(s) && s > 0 ? s : 0));
    const shareSum = sumOf(clean);
    const normalized = shareSum > 0 ? clean.map((s) => s / shareSum) : clean.map(() => 1 / count);
    const exact = normalized.map((s) => s * totalUnits);
    const units = exact.map((e) => Math.floor(e));
    let remainder = totalUnits - sumOf(units);
    const order = exact
        .map((e, idx) => ({ idx, frac: e - units[idx], share: normalized[idx] }))
        .sort((a, b) => b.frac - a.frac || b.share - a.share || a.idx - b.idx);
    for (let i = 0; remainder > 0; i = (i + 1) % count) {
        units[order[i].idx] += 1;
        remainder -= 1;
    }
    return units.map((u) => u / TRAFFIC_WEIGHT_SCALE);
}

/** Survivor weights + the dropped arm's recorded `PreviousTrafficWeight` (effective uniform share when all weights are 0). */
function planDropWeights(survivors: ReadonlyArray<ManagedVariantRow>, target: ManagedVariantRow): { Survivors: number[]; Previous: number } {
    const activeTotal = sumOf([...survivors, target].map((v) => Math.max(0, v.TrafficWeight)));
    if (activeTotal > 0) {
        return { Survivors: DistributeWeightBudget(survivors.map((v) => v.TrafficWeight), activeTotal), Previous: round4(Math.max(0, target.TrafficWeight)) };
    }
    return { Survivors: DistributeWeightBudget(survivors.map(() => 1), DEFAULT_WEIGHT_BUDGET), Previous: round4(DEFAULT_WEIGHT_BUDGET / (survivors.length + 1)) };
}

/** Restored + survivor weights preserving the active budget (see {@link ComputeRestoreVariantUpdates}). */
function planRestoreWeights(survivorWeights: number[], previousWeight: number | null): { Target: number; Survivors: number[] } {
    const activeTotal = sumOf(survivorWeights);
    if (activeTotal <= 0) {
        const all = DistributeWeightBudget([1, ...survivorWeights.map(() => 1)], DEFAULT_WEIGHT_BUDGET);
        return { Target: all[0], Survivors: all.slice(1) };
    }
    const budgetUnits = toWeightUnits(activeTotal);
    const hasPrevious = previousWeight != null && Number.isFinite(previousWeight) && previousWeight > 0;
    if (hasPrevious && previousWeight >= activeTotal) {
        const all = DistributeWeightBudget([previousWeight, ...survivorWeights], activeTotal);
        return { Target: all[0], Survivors: all.slice(1) };
    }
    const targetUnits = hasPrevious ? Math.min(budgetUnits, toWeightUnits(previousWeight)) : Math.round(budgetUnits / (survivorWeights.length + 1));
    return {
        Target: targetUnits / TRAFFIC_WEIGHT_SCALE,
        Survivors: DistributeWeightBudget(survivorWeights, (budgetUnits - targetUnits) / TRAFFIC_WEIGHT_SCALE),
    };
}

/** The target arm; throws when it is missing or a holdout. */
function requireManagedTarget(variants: ReadonlyArray<ManagedVariantRow>, targetVariantID: string): ManagedVariantRow {
    const target = variants.find((v) => UUIDsEqual(v.ID, targetVariantID));
    if (!target) {
        throw new Error(`Variant ${targetVariantID} is not one of this split test's variants.`);
    }
    if (target.IsHoldout) {
        throw new Error(`Variant ${targetVariantID} is a holdout arm; holdouts never receive traffic, so they cannot be dropped or restored.`);
    }
    return target;
}

/** Active arms other than the target (non-holdout, non-eliminated). */
function activeSurvivors(variants: ReadonlyArray<ManagedVariantRow>, targetID: string): ManagedVariantRow[] {
    return variants.filter((v) => !v.IsHoldout && !UUIDsEqual(v.ID, targetID) && !ParseVariantEliminationState(v.Configuration).Eliminated);
}

/** Plans for the survivors whose weight actually changes. */
function survivorPlans(survivors: ManagedVariantRow[], weights: number[]): VariantMutationPlan[] {
    return survivors.flatMap((v, i) => (weights[i] === v.TrafficWeight ? [] : [{ VariantID: v.ID, TrafficWeight: weights[i], ConfigurationChanged: false }]));
}

/** The target's configuration as a mutable object; throws rather than overwrite JSON it cannot parse. */
function writableConfig(target: ManagedVariantRow): JsonObject {
    const raw = target.Configuration;
    if (raw == null || raw.trim() === '') return {};
    const parsed = parseJsonObject(raw);
    if (!parsed) {
        throw new Error(`Variant ${target.ID} has a Configuration that is not a JSON object; fix it before dropping or restoring the arm.`);
    }
    return parsed;
}

/**
 * Plans a manual drop of `targetVariantID`: the target gets `TrafficWeight` 0 and elimination state
 * (`EliminationReason: 'manual'`, `PreviousTrafficWeight` = its current weight) merged into its
 * `Configuration` (every other key preserved). The whole active budget is redistributed across the
 * surviving arms proportionally to their weights in whole 0.0001 units (largest remainder: never
 * negative, total unchanged). When every active weight is 0 (uniform hash allocation) the target
 * records its effective uniform share and the survivors split 100 evenly, so a restore never starves it.
 *
 * Returns the target's plan first, then a plan for each survivor whose weight changes (untouched arms
 * are omitted). Throws when the target is missing, a holdout, already eliminated, or the last active arm.
 */
export function ComputeDropVariantUpdates(
    variants: ReadonlyArray<ManagedVariantRow>,
    targetVariantID: string,
    now: Date,
    probBeatBest: number | null,
): VariantMutationPlan[] {
    const target = requireManagedTarget(variants, targetVariantID);
    if (ParseVariantEliminationState(target.Configuration).Eliminated) {
        throw new Error(`Variant ${targetVariantID} is already eliminated.`);
    }
    const survivors = activeSurvivors(variants, target.ID);
    if (survivors.length === 0) {
        throw new Error(`Variant ${targetVariantID} is the last active arm; a split test needs at least one arm receiving traffic.`);
    }
    const plan = planDropWeights(survivors, target);
    const config: JsonObject = {
        ...writableConfig(target),
        Eliminated: true, EliminatedAt: now.toISOString(), EliminationReason: 'manual',
        EliminationProbBeatBest: finiteOrNull(probBeatBest), PreviousTrafficWeight: plan.Previous,
    };
    return [{ VariantID: target.ID, TrafficWeight: 0, Configuration: JSON.stringify(config), ConfigurationChanged: true }, ...survivorPlans(survivors, plan.Survivors)];
}

/**
 * The target's configuration with the top-level elimination keys removed; `Custom` (user-owned) is
 * never touched. A legacy `Custom.Eliminated: true` is shadowed by a top-level `Eliminated: false`.
 * Null when nothing remains (server `BuildRestoredVariantConfiguration` rule).
 */
function clearedEliminationConfig(target: ManagedVariantRow): string | null {
    const config = writableConfig(target);
    for (const key of ELIMINATION_KEYS) delete config[key];
    const custom = config['Custom'];
    if (isJsonObject(custom) && custom['Eliminated'] === true) {
        config['Eliminated'] = false;
    }
    return Object.keys(config).length === 0 ? null : JSON.stringify(config);
}

/**
 * Plans restoring an eliminated arm (same policy as the server `RestoreSplitTestVariant`):
 * - survivors sum to 0 → 100 is split equally across the restored arm and every survivor;
 * - `0 < PreviousTrafficWeight < activeTotal` → the arm gets exactly its previous weight and the
 *   survivors share the rest proportionally (an exact round-trip of a normal drop);
 * - `PreviousTrafficWeight >= activeTotal` → `[previous, ...survivors]` is scaled to `activeTotal`;
 * - no usable previous weight → the arm targets `activeTotal / (survivors + 1)`.
 * Its elimination keys are removed from `Configuration` (null when nothing else remains).
 *
 * Returns the target's plan first, then a plan for each survivor whose weight changes. Throws when
 * the target is missing, a holdout, or not eliminated.
 */
export function ComputeRestoreVariantUpdates(variants: ReadonlyArray<ManagedVariantRow>, targetVariantID: string): VariantMutationPlan[] {
    const target = requireManagedTarget(variants, targetVariantID);
    const state = ParseVariantEliminationState(target.Configuration);
    if (!state.Eliminated) {
        throw new Error(`Variant ${targetVariantID} is not eliminated, so there is nothing to restore.`);
    }
    const survivors = activeSurvivors(variants, target.ID);
    const configuration = clearedEliminationConfig(target);
    const plan = planRestoreWeights(survivors.map((v) => Math.max(0, v.TrafficWeight)), state.PreviousTrafficWeight);
    return [
        { VariantID: target.ID, TrafficWeight: plan.Target, Configuration: configuration, ConfigurationChanged: true },
        ...survivorPlans(survivors, plan.Survivors),
    ];
}
