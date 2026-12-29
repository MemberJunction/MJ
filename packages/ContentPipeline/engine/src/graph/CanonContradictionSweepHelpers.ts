/**
 * @fileoverview Configuration, effective-date overlap, rejected-edge freshness, and
 * `MJ: Audit Logs` run-record persistence helpers for {@link RunCanonContradictionSweep}
 * (Wave 5 Slice 5.6 / D37 / D63 / Findings 602, 603, 612, 613).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import {
    LogError,
    LogWarning,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    BuildCanonicalContradictionConceptPayload,
    ParseContradictionConceptTimestampMs,
    type MJAuditLogEntity,
    type MJGraphContradictionSweepVerdictEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { ParseModelJSONObject, type ExtractionRawValue } from './ModelExtractionOutputValidator.js';

/** Allowed verdict values returned by the contradiction judge model. */
export type CanonContradictionVerdict = 'contradicts' | 'consistent' | 'unrelated';

/** Stored verdict classification persisted on `MJ: Graph Contradiction Sweep Verdicts`. */
export type CanonContradictionStoredVerdictKind = MJGraphContradictionSweepVerdictEntity['Verdict'];

const STORED_VERDICT_BY_JUDGE_VERDICT: Readonly<Record<CanonContradictionVerdict, CanonContradictionStoredVerdictKind>> = {
    contradicts: 'Contradicts',
    consistent: 'Consistent',
    unrelated: 'Unrelated',
};

/** Maps a validated lower-case judge verdict string to the entity's canonical `Verdict` column value. */
export function MapJudgeVerdictToStoredVerdict(verdict: CanonContradictionVerdict): CanonContradictionStoredVerdictKind {
    return STORED_VERDICT_BY_JUDGE_VERDICT[verdict];
}

const VALID_VERDICTS: ReadonlySet<string> = new Set<CanonContradictionVerdict>(['contradicts', 'consistent', 'unrelated']);

/** Strictly validated verdict returned by {@link ValidateCanonContradictionPayload}. */
export interface ValidatedCanonContradictionVerdict {
    readonly Verdict: CanonContradictionVerdict;
    readonly Confidence: number;
    readonly Reason: string;
    readonly HigherAuthorityNote?: string;
}

/** Result of {@link ValidateCanonContradictionPayload}. */
export interface CanonContradictionValidationResult {
    readonly Valid: boolean;
    readonly Verdict?: ValidatedCanonContradictionVerdict;
    readonly Error?: string;
}

/** Canonical unordered pair key so `(A, B)` and `(B, A)` map identically regardless of UUID order or casing. */
export function BuildCanonicalConceptPairKey(conceptID1: string, conceptID2: string): string {
    const a = NormalizeUUID(conceptID1);
    const b = NormalizeUUID(conceptID2);
    return a <= b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Strictly validates untrusted JSON returned by `'Graph Contradiction Detection'`.
 * Enforces `verdict` ∈ `{ contradicts, consistent, unrelated }`, finite `confidence` ∈ `[0, 1]`,
 * non-empty `reason`, and optional string `higherAuthorityNote`.
 */
export function ValidateCanonContradictionPayload(rawPayload: ExtractionRawValue): CanonContradictionValidationResult {
    const parsed = ParseModelJSONObject(rawPayload);
    if (!parsed) return { Valid: false, Error: 'Contradiction judge returned empty or malformed JSON' };

    const verdictRaw = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
    if (!VALID_VERDICTS.has(verdictRaw)) {
        return { Valid: false, Error: `Contradiction judge verdict '${String(parsed.verdict ?? '')}' is invalid` };
    }
    const confidence = typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence) ? parsed.confidence : NaN;
    if (Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
        return { Valid: false, Error: `Contradiction judge confidence must be a finite number in [0, 1], got '${String(parsed.confidence ?? '')}'` };
    }
    const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (reason.length === 0) return { Valid: false, Error: 'Contradiction judge reason must be a non-empty string' };

    let higherAuthorityNote: string | undefined;
    if (parsed.higherAuthorityNote !== undefined && parsed.higherAuthorityNote !== null) {
        if (typeof parsed.higherAuthorityNote !== 'string') {
            return { Valid: false, Error: 'Contradiction judge higherAuthorityNote must be a string when present' };
        }
        const trimmed = parsed.higherAuthorityNote.trim();
        if (trimmed.length > 0) higherAuthorityNote = trimmed;
    }

    return {
        Valid: true,
        Verdict: {
            Verdict: verdictRaw as CanonContradictionVerdict,
            Confidence: confidence,
            Reason: reason,
            ...(higherAuthorityNote ? { HigherAuthorityNote: higherAuthorityNote } : {}),
        },
    };
}

/** Knowledge Hub `MJ: Application Settings` keys governing the contradiction sweep (Findings 603, 1212). */
export const CANON_CONTRADICTION_SWEEP_SETTING_KEYS = {
    TopK: 'canon.contradictionSweep.topK',
    MinSimilarity: 'canon.contradictionSweep.minSimilarity',
    OverfetchFactor: 'canon.contradictionSweep.overfetchFactor',
    MaxCostUSD: 'canon.contradictionSweep.maxCostUSD',
    MaxTotalCostUSD: 'canon.contradictionSweep.maxTotalCostUSD',
    Concurrency: 'canon.contradictionSweep.concurrency',
} as const;

/** Seeded `MJ: Audit Log Types` name for persisted contradiction sweep run records (Finding 603). */
export const CONTRADICTION_SWEEP_AUDIT_LOG_TYPE = 'Graph Contradiction Sweep';

/** Default top-K nearest vector neighbors retrieved per approved concept (D63, avoids O(N^2) all-pairs). */
export const DEFAULT_CONTRADICTION_SWEEP_TOP_K = 8; // Top-K nearest vector neighbors per concept

/** Default minimum cosine similarity for contradiction candidate retrieval. */
export const DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY = 0.40; // Low enough so opposing policies on the same topic are reliably retrieved

/** Default USD spend ceiling per graph contradiction sweep invocation. */
export const DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD = 2.0; // Bounds worst-case judge spend on large graphs

/** Default run-level USD spend ceiling across all graphs in a single action run (Finding 1212). */
export const DEFAULT_CONTRADICTION_SWEEP_MAX_TOTAL_COST_USD = 10.0; // Caps total spend across multi-graph runs

/** Default overfetch multiplier so filtering to Approved same-graph neighbors still yields TopK. */
export const DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR = 2; // Compensates for self-match and non-Approved concepts in the index

/** Default worker concurrency for candidate-pair judging during contradiction sweeps (`canon.contradictionSweep.concurrency`). */
export const DEFAULT_CONTRADICTION_SWEEP_CONCURRENCY = 8; // Balances multi-pair sweep throughput against LLM vendor rate limits

/** Upper bound for contradiction-sweep worker concurrency. */
const MAX_CONTRADICTION_SWEEP_CONCURRENCY = 32; // Prevents unbounded LLM request bursts on very large graphs

/** Default AI configuration name used by the contradiction judge (D57 / Finding 613). */
export const DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME = 'Canon Extraction Strong';

const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
const GRAPHS_ENTITY = 'MJ: Graphs';
const MAX_TOP_K = 200; // Bounds per-concept neighbor fan-out to keep sweeps sub-quadratic
const MAX_OVERFETCH_FACTOR = 10; // Bounds vector query overfetch multiplier
const MAX_AUDIT_DESCRIPTION_LENGTH = 1000; // Caps AuditLog.Description column length

/** Provenance of each resolved contradiction sweep setting (Finding 1210). */
export type CanonContradictionSweepSettingSource =
    | 'override'
    | 'configured'
    | 'default'
    | 'invalid_replaced'
    | 'settings_load_failed';

/** Per-setting provenance map persisted inside every sweep run record (Finding 1210). */
export interface CanonContradictionSweepSettingSources {
    readonly TopK: CanonContradictionSweepSettingSource;
    readonly MinSimilarity: CanonContradictionSweepSettingSource;
    readonly OverfetchFactor: CanonContradictionSweepSettingSource;
    readonly MaxCostUSD: CanonContradictionSweepSettingSource;
}

/** Resolved effective settings recorded on every contradiction sweep run (Findings 603, 1210). */
export interface ResolvedCanonContradictionSweepSettings {
    readonly TopK: number;
    readonly MinSimilarity: number;
    readonly OverfetchFactor: number;
    readonly MaxCostUSD: number;
    readonly SettingSources: CanonContradictionSweepSettingSources;
    readonly SettingsLoadError?: string;
}

/** Optional caller overrides passed into {@link ResolveCanonContradictionSweepSettings}. */
export interface CanonContradictionSweepSettingOverrides {
    readonly TopK?: number;
    readonly MinSimilarity?: number;
    readonly OverfetchFactor?: number;
    readonly MaxCostUSD?: number;
}

/** Reason a contradiction sweep run stopped (Findings 603 & 1211). */
export type CanonContradictionSweepStopReason =
    | 'Completed'
    | 'CostCap'
    | 'UnknownCost'
    | 'Aborted'
    | 'VectorQueryError'
    | 'Error';

/** One malformed judge reply recorded without aborting the rest of the sweep (Finding 603). */
export interface CanonContradictionMalformedPair {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly PromptRunID: string | null;
    readonly Error: string;
}

/** One per-pair judge or persistence error isolated without aborting remaining pairs (Finding 1211). */
export interface CanonContradictionFailedPair {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly Stage: 'judge' | 'persist' | 'verdict';
    readonly PromptRunID: string | null;
    readonly Error: string;
}

/** Pair-level stopping diagnostic captured whenever a contradiction sweep exits before `Completed` (Finding 1253). */
export interface CanonContradictionStoppingDiagnostic {
    readonly ConceptAID: string | null;
    readonly ConceptAName: string | null;
    readonly ConceptBID: string | null;
    readonly ConceptBName: string | null;
    readonly Stage: 'load' | 'vector' | 'judge' | 'verdict' | 'persist' | 'budget';
    readonly PromptRunID: string | null;
    readonly Error: string;
}

/** Existing stored pair verdict metadata loaded from `MJ: Graph Contradiction Sweep Verdicts` (Q5 / Finding 1215). */
export interface ExistingContradictionVerdictInfo {
    readonly VerdictID: string;
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly ConceptAFingerprint: string;
    readonly ConceptBFingerprint: string;
    readonly Verdict: CanonContradictionStoredVerdictKind;
    readonly Confidence: number;
    readonly AIConfigurationID: string | null;
}

/** Decision returned by {@link EvaluateStoredContradictionVerdict} for skipping unchanged non-contradicting pairs. */
export interface StoredVerdictSkipDecision {
    readonly Skip: boolean;
    readonly Reason: 'UnchangedNonContradictionVerdict' | null;
    readonly ExistingVerdictID: string | null;
}

const SKIPPABLE_NON_CONTRADICTION_VERDICTS: ReadonlySet<CanonContradictionStoredVerdictKind> = new Set([
    'Consistent',
    'Unrelated',
]);

/** Existing `Contradicts` edge metadata used for Finding 602 / Decision A67 deduplication and freshness checks. */
export interface ExistingContradictionEdgeInfo {
    readonly EdgeID: string;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly UpdatedAtMs: number;
    readonly Attributes?: string | null;
}

/** Minimal temporal metadata on an Approved concept for Findings 602 and 612. */
export interface ConceptTemporalFields {
    readonly EffectiveFrom?: Date | string | null;
    readonly EffectiveTo?: Date | string | null;
    readonly UpdatedAt?: Date | string | null;
}

/** Judge-visible concept fields hashed to decide whether a Rejected contradiction pair genuinely changed (Decision A67). */
export interface ConceptJudgeVisibleFields extends ConceptTemporalFields {
    readonly ID?: string;
    readonly Name?: string | null;
    readonly ConceptType?: string | null;
    readonly Synonyms?: readonly string[] | null;
    readonly Description?: string | null;
    readonly Specification?: string | null;
    readonly AuthorityTier?: string | null;
}

/** Decision for whether an existing `Contradicts` edge blocks re-judging a pair (Finding 602 / Decision A67). */
export interface ExistingEdgeSkipDecision {
    readonly Skip: boolean;
    readonly Reason: 'Active' | 'RejectedUnchanged' | null;
    readonly ReopenRejectedEdgeID: string | null;
}

const ACTIVE_CONTRADICTION_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set([
    'Approved',
    'Provisional',
    'Proposed',
]);

/**
 * Resolves D63 contradiction sweep settings from Knowledge Hub `MJ: Application Settings`,
 * logging any settings-load error and recording per-setting provenance (`SettingSources`) so
 * fallback to defaults is never silent (Findings 603 & 1210).
 */
export async function ResolveCanonContradictionSweepSettings(
    overrides: CanonContradictionSweepSettingOverrides,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonContradictionSweepSettings> {
    const loadError = await loadAppSettingsWithLogging(contextUser, provider);
    const topK = resolveBoundedInt(
        overrides.TopK,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.TopK,
        DEFAULT_CONTRADICTION_SWEEP_TOP_K,
        1,
        MAX_TOP_K,
        loadError,
    );
    const minSim = resolveBoundedFloat(
        overrides.MinSimilarity,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MinSimilarity,
        DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY,
        0,
        1,
        loadError,
    );
    const overfetch = resolveBoundedInt(
        overrides.OverfetchFactor,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.OverfetchFactor,
        DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR,
        1,
        MAX_OVERFETCH_FACTOR,
        loadError,
    );
    const maxCost = resolveBoundedFloat(
        overrides.MaxCostUSD,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MaxCostUSD,
        DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD,
        0,
        Number.MAX_SAFE_INTEGER,
        loadError,
    );
    return {
        TopK: topK.Value,
        MinSimilarity: minSim.Value,
        OverfetchFactor: overfetch.Value,
        MaxCostUSD: maxCost.Value,
        SettingSources: {
            TopK: topK.Source,
            MinSimilarity: minSim.Source,
            OverfetchFactor: overfetch.Source,
            MaxCostUSD: maxCost.Source,
        },
        ...(loadError ? { SettingsLoadError: loadError } : {}),
    };
}

/**
 * Resolves the run-level maximum USD spend ceiling across all graphs swept in one action run
 * (Finding 1212) from an explicit override or Knowledge Hub `canon.contradictionSweep.maxTotalCostUSD`.
 */
export async function ResolveCanonContradictionSweepRunMaxTotalCostUSD(
    override: number | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly MaxTotalCostUSD: number; readonly Source: CanonContradictionSweepSettingSource }> {
    const loadError = await loadAppSettingsWithLogging(contextUser, provider);
    const resolved = resolveBoundedFloat(
        override,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MaxTotalCostUSD,
        DEFAULT_CONTRADICTION_SWEEP_MAX_TOTAL_COST_USD,
        0,
        Number.MAX_SAFE_INTEGER,
        loadError,
    );
    return { MaxTotalCostUSD: resolved.Value, Source: resolved.Source };
}

/**
 * Resolves bounded worker concurrency for candidate-pair judging in {@link RunCanonContradictionSweep}
 * from an explicit caller override or Knowledge Hub `canon.contradictionSweep.concurrency`.
 */
export async function ResolveCanonContradictionSweepConcurrency(
    override: number | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Concurrency: number; readonly Source: CanonContradictionSweepSettingSource }> {
    const loadError = await loadAppSettingsWithLogging(contextUser, provider);
    const resolved = resolveBoundedInt(
        override,
        CANON_CONTRADICTION_SWEEP_SETTING_KEYS.Concurrency,
        DEFAULT_CONTRADICTION_SWEEP_CONCURRENCY,
        1,
        MAX_CONTRADICTION_SWEEP_CONCURRENCY,
        loadError,
    );
    return { Concurrency: resolved.Value, Source: resolved.Source };
}

/**
 * Computes a deterministic SHA-256 fingerprint over strictly the judge-visible concept fields
 * (name, type, synonyms, description, specification, authority tier, effective dates) so
 * unrelated touches to `__mj_UpdatedAt` NEVER re-open a `Rejected` contradiction edge (Decision A67).
 */
export function ComputeContradictionConceptFingerprint(concept: ConceptJudgeVisibleFields): string {
    return createHash('sha256').update(BuildCanonicalContradictionConceptPayload(concept)).digest('hex');
}

/**
 * Computes an order-independent SHA-256 pair fingerprint over two concepts' judge-visible
 * fingerprints for D68 revisioned `ProblemKey` generation on re-opened contradictions (Decision A67).
 */
export function ComputeContradictionPairFingerprintHash(
    conceptA: ConceptJudgeVisibleFields & { readonly ID: string },
    conceptB: ConceptJudgeVisibleFields & { readonly ID: string },
): string {
    const aNorm = NormalizeUUID(conceptA.ID);
    const bNorm = NormalizeUUID(conceptB.ID);
    const [first, second] = aNorm <= bNorm ? [conceptA, conceptB] : [conceptB, conceptA];
    const fp1 = ComputeContradictionConceptFingerprint(first);
    const fp2 = ComputeContradictionConceptFingerprint(second);
    return createHash('sha256').update(`${NormalizeUUID(first.ID)}:${fp1}|${NormalizeUUID(second.ID)}:${fp2}`).digest('hex');
}

/**
 * Converts a `Date | string | null | undefined` to UTC epoch milliseconds, or `null` when absent/invalid.
 */
export function ParseOptionalTimestampMs(value: Date | string | null | undefined): number | null {
    return ParseContradictionConceptTimestampMs(value);
}

/**
 * Returns `true` iff two concepts' effective date ranges `[EffectiveFrom, EffectiveTo)` overlap
 * (Finding 612: a superseded policy whose `EffectiveTo <= successor.EffectiveFrom` cannot contradict
 * its successor). `null` bounds represent open infinity (`-Infinity` / `+Infinity`).
 */
export function DoEffectiveDateRangesOverlap(
    conceptA: ConceptTemporalFields,
    conceptB: ConceptTemporalFields,
): boolean {
    const aStart = ParseOptionalTimestampMs(conceptA.EffectiveFrom) ?? Number.NEGATIVE_INFINITY;
    const aEnd = ParseOptionalTimestampMs(conceptA.EffectiveTo) ?? Number.POSITIVE_INFINITY;
    const bStart = ParseOptionalTimestampMs(conceptB.EffectiveFrom) ?? Number.NEGATIVE_INFINITY;
    const bEnd = ParseOptionalTimestampMs(conceptB.EffectiveTo) ?? Number.POSITIVE_INFINITY;
    return aStart < bEnd && bStart < aEnd;
}

/**
 * Evaluates whether an existing `Contradicts` edge between `(conceptA, conceptB)` should skip
 * re-judging (Finding 602 / Decision A67 / Findings 1214 & 1230):
 * - Active (`Approved`, `Provisional`, `Proposed`) edges always skip.
 * - `Rejected` edges compare stored `conceptContentFingerprints` in `edge.Attributes` against
 *   the current judge-visible fingerprints of `(conceptA, conceptB)` so an unrelated touch to
 *   `__mj_UpdatedAt` NEVER re-opens a rejected pair. Only when BOTH stored fingerprints exist
 *   and at least one endpoint's judge-visible fields changed does it return `ReopenRejectedEdgeID`
 *   to re-open the same edge row in place (never deleting it).
 * - If a `Rejected` edge has no stored `conceptContentFingerprints`, it is skipped (fail-closed,
 *   no timestamp fallback — Finding 1230).
 */
export function EvaluateExistingContradictionEdge(
    existing: ExistingContradictionEdgeInfo | undefined,
    conceptA: ConceptJudgeVisibleFields,
    conceptB: ConceptJudgeVisibleFields,
): ExistingEdgeSkipDecision {
    if (!existing) {
        return { Skip: false, Reason: null, ReopenRejectedEdgeID: null };
    }
    if (ACTIVE_CONTRADICTION_EDGE_STATUSES.has(existing.Status)) {
        return { Skip: true, Reason: 'Active', ReopenRejectedEdgeID: null };
    }
    if (existing.Status === 'Rejected') {
        const storedFingerprints = readStoredConceptFingerprints(existing.Attributes);
        if (storedFingerprints && conceptA.ID && conceptB.ID) {
            const storedA = storedFingerprints[NormalizeUUID(conceptA.ID)];
            const storedB = storedFingerprints[NormalizeUUID(conceptB.ID)];
            if (typeof storedA === 'string' && typeof storedB === 'string') {
                const currentA = ComputeContradictionConceptFingerprint(conceptA);
                const currentB = ComputeContradictionConceptFingerprint(conceptB);
                if (storedA === currentA && storedB === currentB) {
                    return { Skip: true, Reason: 'RejectedUnchanged', ReopenRejectedEdgeID: null };
                }
                return { Skip: false, Reason: null, ReopenRejectedEdgeID: existing.EdgeID };
            }
        }
        // Finding 1230 (A67): fail closed without stored fingerprints — never fall back to __mj_UpdatedAt.
        return { Skip: true, Reason: 'RejectedUnchanged', ReopenRejectedEdgeID: null };
    }
    return { Skip: false, Reason: null, ReopenRejectedEdgeID: null };
}

function readStoredConceptFingerprints(rawAttributes: string | null | undefined): Record<string, unknown> | null {
    if (!rawAttributes || rawAttributes.trim().length === 0) return null;
    const parsed = SafeJSONParse<Record<string, unknown>>(rawAttributes);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const fps = parsed['conceptContentFingerprints'];
    if (!fps || typeof fps !== 'object' || Array.isArray(fps)) return null;
    return fps as Record<string, unknown>;
}

function normalizeOptionalVerdictConfigId(id: string | null | undefined): string | null {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    return trimmed.length > 0 ? NormalizeUUID(trimmed) : null;
}

/**
 * Evaluates whether a stored row in `MJ: Graph Contradiction Sweep Verdicts` allows skipping
 * re-judging `(conceptA, conceptB)` on subsequent sweeps (Decision Q5 / Findings 1215 & 1342):
 * - Computes canonical endpoint ordering `(first, second)` by normalized UUID and fresh SHA-256
 *   fingerprints over judge-visible fields (`ComputeContradictionConceptFingerprint`).
 * - Compares both normalized lowercase SHA-256 fingerprints AND `AIConfigurationID` (matching
 *   only when both are null or `UUIDsEqual`, never letting a cheaper-tier or null-config verdict
 *   satisfy a stronger-tier sweep).
 * - Skips strictly when fingerprints AND configuration match AND stored `Verdict` is
 *   `'Consistent'` or `'Unrelated'`. Any fingerprint or configuration change invalidates the
 *   verdict so the pair is re-judged and the existing row is updated in place (`ExistingVerdictID`).
 */
export function EvaluateStoredContradictionVerdict(
    existing: ExistingContradictionVerdictInfo | undefined,
    conceptA: ConceptJudgeVisibleFields & { readonly ID: string },
    conceptB: ConceptJudgeVisibleFields & { readonly ID: string },
    currentAIConfigurationID: string | null = null,
): StoredVerdictSkipDecision {
    if (!existing) {
        return { Skip: false, Reason: null, ExistingVerdictID: null };
    }
    const [first, second] = NormalizeUUID(conceptA.ID) <= NormalizeUUID(conceptB.ID) ? [conceptA, conceptB] : [conceptB, conceptA];
    const currentFpA = ComputeContradictionConceptFingerprint(first);
    const currentFpB = ComputeContradictionConceptFingerprint(second);
    const fingerprintsMatch =
        existing.ConceptAFingerprint.trim().toLowerCase() === currentFpA &&
        existing.ConceptBFingerprint.trim().toLowerCase() === currentFpB;
    const storedCfg = normalizeOptionalVerdictConfigId(existing.AIConfigurationID);
    const currentCfg = normalizeOptionalVerdictConfigId(currentAIConfigurationID);
    const configsMatch =
        storedCfg === null && currentCfg === null
            ? true
            : storedCfg !== null && currentCfg !== null && UUIDsEqual(storedCfg, currentCfg);
    if (fingerprintsMatch && configsMatch && SKIPPABLE_NON_CONTRADICTION_VERDICTS.has(existing.Verdict)) {
        return {
            Skip: true,
            Reason: 'UnchangedNonContradictionVerdict',
            ExistingVerdictID: existing.VerdictID,
        };
    }
    return {
        Skip: false,
        Reason: null,
        ExistingVerdictID: existing.VerdictID,
    };
}

/** Payload written into `MJ: Audit Logs.Details` for every contradiction sweep run (Findings 603, 1210, 1211, 1218, 1253). */
export interface ContradictionSweepRunRecordInput {
    readonly GraphID: string;
    readonly SettingsUsed: ResolvedCanonContradictionSweepSettings;
    readonly ApprovedConceptCount: number;
    readonly AllPairsCount: number;
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsJudged: number;
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedRejectedUnchangedPairs: number;
    readonly SkippedUnchangedVerdictPairs?: number;
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly SkippedConceptStatusChangedCount: number;
    readonly NewVerdictsPersistedCount?: number;
    readonly UpdatedVerdictsCount?: number;
    readonly TotalOverlappingNeighborPairs?: number;
    readonly CoveredNeighborPairsCount?: number;
    readonly UncoveredNeighborPairsCount?: number;
    readonly NeighborPairCoverageRatio?: number;
    readonly ContradictionsFound: number;
    readonly MalformedPairs: readonly CanonContradictionMalformedPair[];
    readonly FailedPairs: readonly CanonContradictionFailedPair[];
    readonly TotalCostUSD: number;
    readonly CostCapOvershootUSD?: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StoppedByCostCap: boolean;
    readonly StoppedByUnknownCost: boolean;
    readonly StoppingDiagnostic?: CanonContradictionStoppingDiagnostic | null;
    readonly ErrorMessage?: string | null;
    readonly DurationMs: number;
    readonly Concurrency?: number;
    readonly ConcurrencySource?: CanonContradictionSweepSettingSource;
}

/**
 * Persists a fault-isolated `MJ: Audit Logs` run record (`Graph Contradiction Sweep`) documenting
 * exact settings, pair counts, dropped similarity hits, malformed replies, and stop reason (Finding 603).
 */
export async function PersistCanonContradictionSweepRunRecord(
    input: ContradictionSweepRunRecordInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    try {
        if (!provider.EntityByName(AUDIT_LOGS_ENTITY)) return null;
        const auditType = provider.AuditLogTypes?.find(
            (t) => (t.Name ?? '').trim().toLowerCase() === CONTRADICTION_SWEEP_AUDIT_LOG_TYPE.toLowerCase(),
        );
        if (!auditType) {
            LogWarning(
                `CanonContradictionSweep: AuditLogType '${CONTRADICTION_SWEEP_AUDIT_LOG_TYPE}' not loaded; skipping run audit record.`,
            );
            return null;
        }
        const writer = (await resolveAuditWriter(provider, contextUser)) ?? contextUser;
        const auditLog = await provider.GetEntityObject<MJAuditLogEntity>(AUDIT_LOGS_ENTITY, writer);
        if (!auditLog) return null;

        auditLog.NewRecord();
        auditLog.UserID = contextUser.ID;
        auditLog.AuditLogTypeID = auditType.ID;
        auditLog.Status =
            input.StopReason === 'Completed' && input.MalformedPairs.length === 0 && input.FailedPairs.length === 0
                ? 'Success'
                : 'Failed';
        auditLog.EntityID = provider.EntityByName(GRAPHS_ENTITY)?.ID ?? null;
        auditLog.RecordID = input.GraphID;
        const skippedVerdictPairs = input.SkippedUnchangedVerdictPairs ?? 0;
        const newVerdicts = input.NewVerdictsPersistedCount ?? 0;
        const updatedVerdicts = input.UpdatedVerdictsCount ?? 0;
        const totalNeighborPairs = input.TotalOverlappingNeighborPairs ?? (input.CandidatePairsConsidered + input.SkippedExistingPairs + skippedVerdictPairs);
        const coveredNeighborPairs = input.CoveredNeighborPairsCount ?? (input.SkippedExistingPairs + skippedVerdictPairs + input.CandidatePairsJudged);
        const uncoveredNeighborPairs = input.UncoveredNeighborPairsCount ?? Math.max(0, totalNeighborPairs - coveredNeighborPairs);
        const coverageRatio = input.NeighborPairCoverageRatio ?? (totalNeighborPairs > 0 ? Number((coveredNeighborPairs / totalNeighborPairs).toFixed(4)) : 1);

        auditLog.Description = (
            `Canon contradiction sweep on graph '${input.GraphID}': ` +
            `considered=${input.CandidatePairsConsidered}, judged=${input.CandidatePairsJudged}, ` +
            `skippedVerdicts=${skippedVerdictPairs}, covered=${coveredNeighborPairs}/${totalNeighborPairs}, ` +
            `found=${input.ContradictionsFound}, malformed=${input.MalformedPairs.length}, ` +
            `failed=${input.FailedPairs.length}, droppedLowSim=${input.HitsDroppedBySimilarityFloor}, ` +
            `stopReason=${input.StopReason}, costUSD=${input.TotalCostUSD.toFixed(6)}`
        ).slice(0, MAX_AUDIT_DESCRIPTION_LENGTH);
        auditLog.Details = JSON.stringify({
            graphId: input.GraphID,
            settingsUsed: input.SettingsUsed,
            settingSources: input.SettingsUsed.SettingSources,
            ...(input.SettingsUsed.SettingsLoadError ? { settingsLoadError: input.SettingsUsed.SettingsLoadError } : {}),
            approvedConceptCount: input.ApprovedConceptCount,
            allPairsCount: input.AllPairsCount,
            candidatePairsConsidered: input.CandidatePairsConsidered,
            candidatePairsJudged: input.CandidatePairsJudged,
            hitsDroppedBySimilarityFloor: input.HitsDroppedBySimilarityFloor,
            skippedExistingPairs: input.SkippedExistingPairs,
            skippedRejectedUnchangedPairs: input.SkippedRejectedUnchangedPairs,
            skippedUnchangedVerdictPairs: skippedVerdictPairs,
            skippedNonOverlappingEffectiveDatePairs: input.SkippedNonOverlappingEffectiveDatePairs,
            skippedConceptStatusChangedCount: input.SkippedConceptStatusChangedCount,
            newVerdictsPersistedCount: newVerdicts,
            updatedVerdictsCount: updatedVerdicts,
            totalOverlappingNeighborPairs: totalNeighborPairs,
            coveredNeighborPairsCount: coveredNeighborPairs,
            uncoveredNeighborPairsCount: uncoveredNeighborPairs,
            neighborPairCoverageRatio: coverageRatio,
            contradictionsFound: input.ContradictionsFound,
            malformedReplyCount: input.MalformedPairs.length,
            malformedPairs: input.MalformedPairs,
            failedPairCount: input.FailedPairs.length,
            failedPairs: input.FailedPairs,
            totalCostUSD: input.TotalCostUSD,
            ...(input.CostCapOvershootUSD !== undefined ? { costCapOvershootUSD: input.CostCapOvershootUSD } : {}),
            stopReason: input.StopReason,
            stoppedByCostCap: input.StoppedByCostCap,
            stoppedByUnknownCost: input.StoppedByUnknownCost,
            stoppingDiagnostic: input.StoppingDiagnostic ?? null,
            ...(input.ErrorMessage ? { errorMessage: input.ErrorMessage } : {}),
            durationMs: input.DurationMs,
            ...(input.Concurrency !== undefined ? { concurrency: input.Concurrency } : {}),
            ...(input.ConcurrencySource !== undefined ? { concurrencySource: input.ConcurrencySource } : {}),
        });

        const saved = await auditLog.Save();
        if (!saved) {
            LogWarning(
                `CanonContradictionSweep: failed saving run audit log for graph '${input.GraphID}': ${auditLog.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
            return null;
        }
        return auditLog.ID;
    } catch (err: unknown) {
        LogWarning(
            `CanonContradictionSweep: exception persisting run audit log for graph '${input.GraphID}': ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }
}

async function resolveAuditWriter(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!sys) {
            LogWarning('CanonContradictionSweep: GetSystemUser returned null/undefined for audit write; falling back to caller.');
            return fallback;
        }
        return sys;
    } catch (err: unknown) {
        LogWarning(
            `CanonContradictionSweep: failed resolving system user for audit write, falling back to caller: ${err instanceof Error ? err.message : String(err)}`,
        );
        return fallback;
    }
}

async function loadAppSettingsWithLogging(contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null> {
    try {
        await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
        return null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonContradictionSweep: failed loading Knowledge Hub MJ: Application Settings; falling back to defaults (${msg})`);
        return msg;
    }
}

function readKnowledgeHubSettingWithStatus(key: string): { readonly Value: string | undefined; readonly ReadFailed: boolean } {
    try {
        const value =
            ApplicationSettingEngine.Instance.GetSetting(key, KNOWLEDGE_HUB_APP_NAME)
            ?? ApplicationSettingEngine.Instance.GetSetting(key);
        return { Value: value, ReadFailed: false };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonContradictionSweep: failed reading Knowledge Hub setting '${key}'; falling back to default (${msg})`);
        return { Value: undefined, ReadFailed: true };
    }
}

function resolveBoundedInt(
    override: number | undefined,
    key: string,
    defaultVal: number,
    min: number,
    max: number,
    settingsLoadError: string | null,
): { readonly Value: number; readonly Source: CanonContradictionSweepSettingSource } {
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return { Value: Math.floor(override), Source: 'override' };
        }
        LogWarning(`CanonContradictionSweep: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultVal}.`);
        return { Value: defaultVal, Source: 'invalid_replaced' };
    }
    if (settingsLoadError) {
        return { Value: defaultVal, Source: 'settings_load_failed' };
    }
    const { Value: raw, ReadFailed } = readKnowledgeHubSettingWithStatus(key);
    if (ReadFailed) return { Value: defaultVal, Source: 'settings_load_failed' };
    if (raw == null || raw.trim().length === 0) return { Value: defaultVal, Source: 'default' };
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        LogWarning(`CanonContradictionSweep: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultVal}.`);
        return { Value: defaultVal, Source: 'invalid_replaced' };
    }
    return { Value: Math.floor(parsed), Source: 'configured' };
}

function resolveBoundedFloat(
    override: number | undefined,
    key: string,
    defaultVal: number,
    min: number,
    max: number,
    settingsLoadError: string | null,
): { readonly Value: number; readonly Source: CanonContradictionSweepSettingSource } {
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return { Value: override, Source: 'override' };
        }
        LogWarning(`CanonContradictionSweep: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultVal}.`);
        return { Value: defaultVal, Source: 'invalid_replaced' };
    }
    if (settingsLoadError) {
        return { Value: defaultVal, Source: 'settings_load_failed' };
    }
    const { Value: raw, ReadFailed } = readKnowledgeHubSettingWithStatus(key);
    if (ReadFailed) return { Value: defaultVal, Source: 'settings_load_failed' };
    if (raw == null || raw.trim().length === 0) return { Value: defaultVal, Source: 'default' };
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        LogWarning(`CanonContradictionSweep: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultVal}.`);
        return { Value: defaultVal, Source: 'invalid_replaced' };
    }
    return { Value: parsed, Source: 'configured' };
}
