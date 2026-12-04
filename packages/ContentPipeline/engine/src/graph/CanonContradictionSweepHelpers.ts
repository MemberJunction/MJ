/**
 * @fileoverview Configuration, effective-date overlap, rejected-edge freshness, and
 * `MJ: Audit Logs` run-record persistence helpers for {@link RunCanonContradictionSweep}
 * (Wave 5 Slice 5.6 / D37 / D63 / Findings 602, 603, 612, 613).
 *
 * @module @memberjunction/content-pipeline
 */

import {
    LogWarning,
    WellKnownUserSource,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    type MJAuditLogEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, SafeJSONParse } from '@memberjunction/global';
import type { ExtractionRawValue } from './ModelExtractionOutputValidator.js';

/** Allowed verdict values returned by the contradiction judge model. */
export type CanonContradictionVerdict = 'contradicts' | 'consistent' | 'unrelated';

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
    const parsed = parseRawJudgeObject(rawPayload);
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

function parseRawJudgeObject(raw: ExtractionRawValue): Record<string, ExtractionRawValue> | null {
    if (raw == null) return null;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length === 0) return null;
        let stripped = trimmed;
        if (stripped.startsWith('```')) {
            const firstNewline = stripped.indexOf('\n');
            stripped = (firstNewline >= 0 ? stripped.slice(firstNewline + 1) : stripped.slice(3)).trimStart();
        }
        if (stripped.endsWith('```')) stripped = stripped.slice(0, -3).trimEnd();
        const parsed = SafeJSONParse<Record<string, ExtractionRawValue>>(stripped);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    }
    return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, ExtractionRawValue>) : null;
}

/** Knowledge Hub `MJ: Application Settings` keys governing the contradiction sweep (Finding 603). */
export const CANON_CONTRADICTION_SWEEP_SETTING_KEYS = {
    TopK: 'canon.contradictionSweep.topK',
    MinSimilarity: 'canon.contradictionSweep.minSimilarity',
    OverfetchFactor: 'canon.contradictionSweep.overfetchFactor',
    MaxCostUSD: 'canon.contradictionSweep.maxCostUSD',
} as const;

/** Seeded `MJ: Audit Log Types` name for persisted contradiction sweep run records (Finding 603). */
export const CONTRADICTION_SWEEP_AUDIT_LOG_TYPE = 'Graph Contradiction Sweep';

/** Default top-K nearest vector neighbors retrieved per approved concept (D63, avoids O(N^2) all-pairs). */
export const DEFAULT_CONTRADICTION_SWEEP_TOP_K = 8; // Top-K nearest vector neighbors per concept

/** Default minimum cosine similarity for contradiction candidate retrieval. */
export const DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY = 0.40; // Low enough so opposing policies on the same topic are reliably retrieved

/** Default USD spend ceiling per contradiction sweep invocation. */
export const DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD = 2.0; // Bounds worst-case judge spend on large graphs

/** Default overfetch multiplier so filtering to Approved same-graph neighbors still yields TopK. */
export const DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR = 2; // Compensates for self-match and non-Approved concepts in the index

/** Default AI configuration name used by the contradiction judge (D57 / Finding 613). */
export const DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME = 'Canon Extraction Strong';

const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const AUDIT_LOGS_ENTITY = 'MJ: Audit Logs';
const GRAPHS_ENTITY = 'MJ: Graphs';
const MAX_TOP_K = 200; // Bounds per-concept neighbor fan-out to keep sweeps sub-quadratic
const MAX_OVERFETCH_FACTOR = 10; // Bounds vector query overfetch multiplier
const MAX_AUDIT_DESCRIPTION_LENGTH = 1000; // Caps AuditLog.Description column length

/** Resolved effective settings recorded on every contradiction sweep run (Finding 603). */
export interface ResolvedCanonContradictionSweepSettings {
    readonly TopK: number;
    readonly MinSimilarity: number;
    readonly OverfetchFactor: number;
    readonly MaxCostUSD: number;
}

/** Optional caller overrides passed into {@link ResolveCanonContradictionSweepSettings}. */
export interface CanonContradictionSweepSettingOverrides {
    readonly TopK?: number;
    readonly MinSimilarity?: number;
    readonly OverfetchFactor?: number;
    readonly MaxCostUSD?: number;
}

/** Reason a contradiction sweep run stopped (Finding 603 — never conflates unknown cost with cost cap). */
export type CanonContradictionSweepStopReason = 'Completed' | 'CostCap' | 'UnknownCost' | 'Aborted';

/** One malformed judge reply recorded without aborting the rest of the sweep (Finding 603). */
export interface CanonContradictionMalformedPair {
    readonly ConceptAID: string;
    readonly ConceptBID: string;
    readonly PromptRunID: string | null;
    readonly Error: string;
}

/** Existing `Contradicts` edge metadata used for Finding 602 deduplication and freshness checks. */
export interface ExistingContradictionEdgeInfo {
    readonly EdgeID: string;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly UpdatedAtMs: number;
}

/** Minimal temporal metadata on an Approved concept for Findings 602 and 612. */
export interface ConceptTemporalFields {
    readonly EffectiveFrom?: Date | string | null;
    readonly EffectiveTo?: Date | string | null;
    readonly UpdatedAt?: Date | string | null;
}

/** Decision for whether an existing `Contradicts` edge blocks re-judging a pair (Finding 602). */
export interface ExistingEdgeSkipDecision {
    readonly Skip: boolean;
    readonly Reason: 'Active' | 'RejectedUnchanged' | null;
    readonly ReplaceRejectedEdgeID: string | null;
}

const ACTIVE_CONTRADICTION_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set([
    'Approved',
    'Provisional',
    'Proposed',
]);

/**
 * Resolves D63 contradiction sweep settings from Knowledge Hub `MJ: Application Settings`,
 * applying caller overrides when explicitly provided and warning+falling back on invalid values.
 */
export async function ResolveCanonContradictionSweepSettings(
    overrides: CanonContradictionSweepSettingOverrides,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedCanonContradictionSweepSettings> {
    await safeEnsureAppSettings(contextUser, provider);
    return {
        TopK: resolveBoundedInt(
            overrides.TopK,
            CANON_CONTRADICTION_SWEEP_SETTING_KEYS.TopK,
            DEFAULT_CONTRADICTION_SWEEP_TOP_K,
            1,
            MAX_TOP_K,
        ),
        MinSimilarity: resolveBoundedFloat(
            overrides.MinSimilarity,
            CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MinSimilarity,
            DEFAULT_CONTRADICTION_SWEEP_MIN_SIMILARITY,
            0,
            1,
        ),
        OverfetchFactor: resolveBoundedInt(
            overrides.OverfetchFactor,
            CANON_CONTRADICTION_SWEEP_SETTING_KEYS.OverfetchFactor,
            DEFAULT_CONTRADICTION_SWEEP_OVERFETCH_FACTOR,
            1,
            MAX_OVERFETCH_FACTOR,
        ),
        MaxCostUSD: resolveBoundedFloat(
            overrides.MaxCostUSD,
            CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MaxCostUSD,
            DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD,
            0,
            Number.MAX_SAFE_INTEGER,
        ),
    };
}

/**
 * Converts a `Date | string | null | undefined` to UTC epoch milliseconds, or `null` when absent/invalid.
 */
export function ParseOptionalTimestampMs(value: Date | string | null | undefined): number | null {
    if (value == null) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : null;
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
 * re-judging (Finding 602):
 * - Active (`Approved`, `Provisional`, `Proposed`) edges always skip.
 * - `Rejected` edges skip UNLESS at least one of the two concepts was updated strictly after
 *   the rejected edge's `__mj_UpdatedAt`; when changed, returns `ReplaceRejectedEdgeID` so
 *   re-proposing replaces the stale rejected edge without violating `UQ_GraphEdge`.
 */
export function EvaluateExistingContradictionEdge(
    existing: ExistingContradictionEdgeInfo | undefined,
    conceptA: ConceptTemporalFields,
    conceptB: ConceptTemporalFields,
): ExistingEdgeSkipDecision {
    if (!existing) {
        return { Skip: false, Reason: null, ReplaceRejectedEdgeID: null };
    }
    if (ACTIVE_CONTRADICTION_EDGE_STATUSES.has(existing.Status)) {
        return { Skip: true, Reason: 'Active', ReplaceRejectedEdgeID: null };
    }
    if (existing.Status === 'Rejected') {
        const aUpdated = ParseOptionalTimestampMs(conceptA.UpdatedAt) ?? 0;
        const bUpdated = ParseOptionalTimestampMs(conceptB.UpdatedAt) ?? 0;
        const latestConceptUpdated = Math.max(aUpdated, bUpdated);
        if (latestConceptUpdated <= existing.UpdatedAtMs) {
            return { Skip: true, Reason: 'RejectedUnchanged', ReplaceRejectedEdgeID: null };
        }
        return { Skip: false, Reason: null, ReplaceRejectedEdgeID: existing.EdgeID };
    }
    return { Skip: false, Reason: null, ReplaceRejectedEdgeID: null };
}

/** Payload written into `MJ: Audit Logs.Details` for every contradiction sweep run (Finding 603). */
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
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly ContradictionsFound: number;
    readonly MalformedPairs: readonly CanonContradictionMalformedPair[];
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepStopReason;
    readonly StoppedByCostCap: boolean;
    readonly StoppedByUnknownCost: boolean;
    readonly DurationMs: number;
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
        auditLog.Status = input.StopReason === 'Completed' && input.MalformedPairs.length === 0 ? 'Success' : 'Failed';
        auditLog.EntityID = provider.EntityByName(GRAPHS_ENTITY)?.ID ?? null;
        auditLog.RecordID = input.GraphID;
        auditLog.Description =
            `Canon contradiction sweep on graph '${input.GraphID}': ` +
            `considered=${input.CandidatePairsConsidered}, judged=${input.CandidatePairsJudged}, ` +
            `found=${input.ContradictionsFound}, malformed=${input.MalformedPairs.length}, ` +
            `droppedLowSim=${input.HitsDroppedBySimilarityFloor}, stopReason=${input.StopReason}, ` +
            `costUSD=${input.TotalCostUSD.toFixed(6)}`.slice(0, MAX_AUDIT_DESCRIPTION_LENGTH);
        auditLog.Details = JSON.stringify({
            graphId: input.GraphID,
            settingsUsed: input.SettingsUsed,
            approvedConceptCount: input.ApprovedConceptCount,
            allPairsCount: input.AllPairsCount,
            candidatePairsConsidered: input.CandidatePairsConsidered,
            candidatePairsJudged: input.CandidatePairsJudged,
            hitsDroppedBySimilarityFloor: input.HitsDroppedBySimilarityFloor,
            skippedExistingPairs: input.SkippedExistingPairs,
            skippedRejectedUnchangedPairs: input.SkippedRejectedUnchangedPairs,
            skippedNonOverlappingEffectiveDatePairs: input.SkippedNonOverlappingEffectiveDatePairs,
            contradictionsFound: input.ContradictionsFound,
            malformedReplyCount: input.MalformedPairs.length,
            malformedPairs: input.MalformedPairs,
            totalCostUSD: input.TotalCostUSD,
            stopReason: input.StopReason,
            stoppedByCostCap: input.StoppedByCostCap,
            stoppedByUnknownCost: input.StoppedByUnknownCost,
            durationMs: input.DurationMs,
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
        return sys ?? fallback;
    } catch (err: unknown) {
        LogWarning(
            `CanonContradictionSweep: failed resolving system user for audit write, falling back to caller: ${err instanceof Error ? err.message : String(err)}`,
        );
        return fallback;
    }
}

async function safeEnsureAppSettings(contextUser: UserInfo, provider: IMetadataProvider): Promise<void> {
    try {
        await ApplicationSettingEngine.Instance.Config(false, contextUser, provider);
    } catch {
        // Unit tests without MJ: Application Settings metadata fall back cleanly to defaults.
    }
}

function readKnowledgeHubSetting(key: string): string | undefined {
    try {
        return ApplicationSettingEngine.Instance.GetSetting(key, KNOWLEDGE_HUB_APP_NAME)
            ?? ApplicationSettingEngine.Instance.GetSetting(key);
    } catch {
        return undefined;
    }
}

function resolveBoundedInt(
    override: number | undefined,
    key: string,
    defaultVal: number,
    min: number,
    max: number,
): number {
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return Math.floor(override);
        }
        LogWarning(`CanonContradictionSweep: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultVal}.`);
        return defaultVal;
    }
    const raw = readKnowledgeHubSetting(key);
    if (raw == null || raw.trim().length === 0) return defaultVal;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        LogWarning(`CanonContradictionSweep: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultVal}.`);
        return defaultVal;
    }
    return Math.floor(parsed);
}

function resolveBoundedFloat(
    override: number | undefined,
    key: string,
    defaultVal: number,
    min: number,
    max: number,
): number {
    if (override !== undefined) {
        if (Number.isFinite(override) && override >= min && override <= max) {
            return override;
        }
        LogWarning(`CanonContradictionSweep: override for '${key}' (${String(override)}) is outside [${min}, ${max}]; using default ${defaultVal}.`);
        return defaultVal;
    }
    const raw = readKnowledgeHubSetting(key);
    if (raw == null || raw.trim().length === 0) return defaultVal;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        LogWarning(`CanonContradictionSweep: invalid setting '${key}'='${raw}' (expected [${min}, ${max}]); using default ${defaultVal}.`);
        return defaultVal;
    }
    return parsed;
}
