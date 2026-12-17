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

export type SplitTestRow = Pick<
    MJSplitTestEntity,
    'ID' | 'Name' | 'Slug' | 'Status' | 'TargetKind' | 'PartitionStrategy' | 'MinSampleSizePerVariant' | 'ConfidenceThreshold' | 'AttributionWindowHours' | 'StartedAt' | 'EndedAt' | 'WinnerVariantID'
>;
export type SplitTestVariantRow = Pick<MJSplitTestVariantEntity, 'ID' | 'SplitTestID' | 'VariantKey' | 'Name' | 'IsControl' | 'IsHoldout' | 'TrafficWeight' | 'AlphaPrior' | 'BetaPrior'>;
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

/** Gamma(shape, 1) via Marsaglia–Tsang (shape < 1 boosted). */
function sampleGamma(shape: number, rand: () => number): number {
    if (shape < 1) {
        return sampleGamma(shape + 1, rand) * Math.pow(rand(), 1 / shape);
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
    const g1 = sampleGamma(Math.max(1e-6, alpha), rand);
    const g2 = sampleGamma(Math.max(1e-6, beta), rand);
    const sum = g1 + g2;
    return sum > 0 ? g1 / sum : alpha / (alpha + beta);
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

/** Draws sorted-able posterior samples for every arm from its (conversions, exposed) counts. */
function drawPosteriors(variants: SplitTestVariantRow[], counts: UUIDMap<{ Exposed: number; Conversions: number }>, sampleCount: number, seed: number): Posterior[] {
    const rand = CreateSeededRandom(seed);
    return variants.map((v) => {
        const c = counts.Get(v.ID) ?? { Exposed: 0, Conversions: 0 };
        const conversions = Math.max(0, Math.min(c.Exposed, c.Conversions));
        const alpha = (v.AlphaPrior != null && v.AlphaPrior > 0 ? v.AlphaPrior : UNINFORMATIVE_PRIOR) + conversions;
        const beta = (v.BetaPrior != null && v.BetaPrior > 0 ? v.BetaPrior : UNINFORMATIVE_PRIOR) + Math.max(0, c.Exposed - conversions);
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

/** Counts for a goal from its latest snapshots when every arm has one, else live. */
function goalCounts(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, humanEvents: EngagementEventRow[], live: UUIDMap<ArmCounts> | null): GoalCounts {
    const snapshots = LatestSnapshotsForGoal(input.Snapshots, goal.ID);
    const active = input.Variants.filter((v) => !v.IsHoldout);
    if (active.length > 0 && active.every((v) => snapshots.Has(v.ID))) {
        const counts = new UUIDMap<ArmCounts>();
        for (const v of input.Variants) {
            const s = snapshots.Get(v.ID);
            counts.Set(v.ID, { Assigned: s?.AssignedCount ?? 0, Exposed: s?.ExposedCount ?? 0, Conversions: s?.ConversionsCount ?? 0, ExposureTimes: [], ConversionTimes: [] });
        }
        return { Source: 'snapshot', Counts: counts, Snapshots: snapshots, ConversionsUnavailable: false };
    }
    const liveCounts = live ?? countLive(input, goal, humanEvents);
    if (!GoalSupportsLiveConversions(goal)) {
        return { Source: 'live', Counts: withoutConversions(liveCounts), Snapshots: new UUIDMap<SplitTestSnapshotRow>(), ConversionsUnavailable: true };
    }
    return { Source: 'live', Counts: liveCounts, Snapshots: new UUIDMap<SplitTestSnapshotRow>(), ConversionsUnavailable: false };
}

/** Builds the per-arm metric rows for the primary goal. */
function buildVariantMetrics(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, gc: GoalCounts): VariantMetrics[] {
    const ordered = OrderVariants(input.Variants);
    const active = ordered.filter((v) => !v.IsHoldout);
    const sampleCount = Math.max(MIN_MONTE_CARLO_SAMPLES, Math.floor(input.MonteCarloSamples ?? DEFAULT_MONTE_CARLO_SAMPLES));
    const posteriors = drawPosteriors(ordered, gc.Counts, sampleCount, HashStringToSeed(input.Test.ID.toLowerCase()));
    const activeIDs = new UUIDSet(active.map((v) => v.ID));
    const activePosteriors = posteriors.filter((p) => activeIDs.Has(p.VariantID));
    const pBest = probBeatBest(activePosteriors, goal.Direction === 'Minimize');
    const control = active.find((v) => v.IsControl) ?? active[0] ?? null;
    const controlCounts = control ? gc.Counts.Get(control.ID) : undefined;
    const totalWeight = ordered.reduce((sum, v) => sum + Math.max(0, v.TrafficWeight), 0);
    return ordered.map((v, idx) => {
        const c = gc.Counts.Get(v.ID) ?? { Assigned: 0, Exposed: 0, Conversions: 0, ExposureTimes: [], ConversionTimes: [] };
        const snap = gc.Snapshots.Get(v.ID);
        const ci = credibleInterval(posteriors[idx].Samples);
        const rate = c.Exposed > 0 ? c.Conversions / c.Exposed : 0;
        const controlRate = controlCounts && controlCounts.Exposed > 0 ? controlCounts.Conversions / controlCounts.Exposed : 0;
        const isControl = !!control && UUIDsEqual(control.ID, v.ID);
        if (gc.ConversionsUnavailable) {
            return unavailableMetrics(v, c, isControl, totalWeight);
        }
        return {
            VariantID: v.ID, VariantKey: v.VariantKey, Name: v.Name, IsControl: isControl, IsHoldout: v.IsHoldout,
            TrafficWeight: v.TrafficWeight, TrafficShare: totalWeight > 0 ? Math.max(0, v.TrafficWeight) / totalWeight : 0,
            Assigned: c.Assigned, Exposed: c.Exposed, Conversions: c.Conversions,
            ConversionRate: snap ? snap.ConversionRate : rate,
            LiftVsControl: isControl || controlRate <= 0 ? null : (rate - controlRate) / controlRate,
            CredibleLow: snap?.CredibleIntervalLow ?? ci.Low,
            CredibleHigh: snap?.CredibleIntervalHigh ?? ci.High,
            ProbBeatBest: v.IsHoldout ? null : (snap?.BayesianProbBeatBest ?? pBest.Get(v.ID) ?? null),
            PValue: isControl || v.IsHoldout || !controlCounts ? null : (snap?.FrequentistPValue ?? TwoProportionPValue(c.Conversions, c.Exposed, controlCounts.Conversions, controlCounts.Exposed)),
        };
    });
}

/** One arm's metrics when its conversions are unknown: real exposure, no derived statistics. */
function unavailableMetrics(v: SplitTestVariantRow, c: ArmCounts, isControl: boolean, totalWeight: number): VariantMetrics {
    return {
        VariantID: v.ID, VariantKey: v.VariantKey, Name: v.Name, IsControl: isControl, IsHoldout: v.IsHoldout,
        TrafficWeight: v.TrafficWeight, TrafficShare: totalWeight > 0 ? Math.max(0, v.TrafficWeight) / totalWeight : 0,
        Assigned: c.Assigned, Exposed: c.Exposed, Conversions: 0, ConversionRate: 0, LiftVsControl: null,
        CredibleLow: null, CredibleHigh: null, ProbBeatBest: null, PValue: null,
    };
}

/** Best challenger (highest P(best)) and its pairwise P(beats control), recomputed from the counts. */
function challengerVsControl(input: SplitTestAnalyticsInput, goal: SplitTestGoalRow, metrics: VariantMetrics[]): { Challenger: VariantMetrics | null; Control: VariantMetrics | null; Prob: number | null } {
    const active = metrics.filter((m) => !m.IsHoldout);
    const control = active.find((m) => m.IsControl) ?? null;
    const challengers = active.filter((m) => !m.IsControl).sort((a, b) => (b.ProbBeatBest ?? 0) - (a.ProbBeatBest ?? 0));
    const challenger = challengers[0] ?? null;
    if (!control || !challenger) {
        return { Challenger: challenger, Control: control, Prob: null };
    }
    const counts = new UUIDMap<{ Exposed: number; Conversions: number }>([
        [control.VariantID, { Exposed: control.Exposed, Conversions: control.Conversions }],
        [challenger.VariantID, { Exposed: challenger.Exposed, Conversions: challenger.Conversions }],
    ]);
    const pair = input.Variants.filter((v) => UUIDsEqual(v.ID, control.VariantID) || UUIDsEqual(v.ID, challenger.VariantID));
    const sampleCount = Math.max(MIN_MONTE_CARLO_SAMPLES, Math.floor(input.MonteCarloSamples ?? DEFAULT_MONTE_CARLO_SAMPLES));
    const posteriors = drawPosteriors(pair, counts, sampleCount, HashStringToSeed(`${input.Test.ID.toLowerCase()}:pair`));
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
 * same `Now`) always yield the same numbers.
 */
export function ComputeSplitTestAnalytics(input: SplitTestAnalyticsInput): SplitTestAnalytics {
    const testEvents = eventsForTest(input);
    const humanEvents = testEvents.filter((e) => !e.IsMachineEvent);
    const excluded = testEvents.length - humanEvents.length;
    const goal = PrimaryGoalOf(input.Goals);
    if (!goal) {
        return emptyAnalytics(input, excluded);
    }
    const live = input.Assignments.length > 0 ? countLive(input, goal, humanEvents) : null;
    const gc = goalCounts(input, goal, humanEvents, live);
    const metrics = buildVariantMetrics(input, goal, gc);
    const unavailable = gc.ConversionsUnavailable;
    const pair = unavailable ? { Challenger: null, Control: metrics.find((m) => m.IsControl) ?? null, Prob: null } : challengerVsControl(input, goal, metrics);
    const active = metrics.filter((m) => !m.IsHoldout);
    const minExposed = active.length > 0 ? Math.min(...active.map((m) => m.Exposed)) : 0;
    const winner = unavailable ? null : resolveRecommendedWinner(input.Test, active);
    const guardrails = evaluateGuardrails(input, humanEvents, live);
    const endTime = ToTime(input.Test.EndedAt) ?? input.Now.getTime();
    return {
        TestID: input.Test.ID,
        Source: gc.Source, SnapshotAt: gc.Source === 'snapshot' ? latestSnapshotAt(gc.Snapshots) : null,
        PrimaryGoalID: goal.ID, PrimaryGoalName: goal.Name, Variants: metrics,
        TotalAssigned: metrics.reduce((s, m) => s + m.Assigned, 0), TotalExposed: metrics.reduce((s, m) => s + m.Exposed, 0), TotalConversions: metrics.reduce((s, m) => s + m.Conversions, 0),
        ProbChallengerBeatsControl: pair.Prob, ChallengerKey: pair.Challenger?.VariantKey ?? null, ControlKey: pair.Control?.VariantKey ?? null, ChallengerPValue: pair.Challenger?.PValue ?? null,
        RecommendedWinner: winner, InBurnIn: active.length > 0 && minExposed < input.Test.MinSampleSizePerVariant, MinExposedPerArm: minExposed,
        Guardrails: guardrails, GuardrailsHealthy: guardrails.every((g) => g.Status !== 'Breached'),
        Series: live && !unavailable ? BuildCumulativeSeries(input.Variants, live, ToTime(input.Test.StartedAt), endTime) : { Days: [], Lines: [] },
        ExcludedMachineEventCount: excluded, DayNumber: TestDayNumber(input.Test, input.Now),
        DataNote: unavailable ? snapshotRequiredNote(goal) : null,
    };
}

function resolveRecommendedWinner(test: SplitTestRow, active: VariantMetrics[]): VariantMetrics | null {
    if (test.Status === 'Killed') {
        return null;
    }
    if (test.WinnerVariantID) {
        return active.find((m) => UUIDsEqual(m.VariantID, test.WinnerVariantID)) ?? null;
    }
    // An arm nobody saw (or a comparison against an unseen control) is a prior, not evidence.
    const control = active.find((m) => m.IsControl);
    if (control && control.Exposed <= 0) {
        return null;
    }
    const candidates = active.filter((m) => !m.IsControl && m.Exposed > 0 && (m.ProbBeatBest ?? 0) >= test.ConfidenceThreshold);
    if (candidates.length === 0) {
        return null;
    }
    let best: VariantMetrics | null = null;
    let bestProb = Number.NEGATIVE_INFINITY;
    let tied = false;
    for (const c of candidates) {
        const prob = c.ProbBeatBest ?? 0;
        if (prob > bestProb) {
            bestProb = prob;
            best = c;
            tied = false;
        } else if (prob === bestProb) {
            tied = true;
        }
    }
    return tied ? null : best;
}
