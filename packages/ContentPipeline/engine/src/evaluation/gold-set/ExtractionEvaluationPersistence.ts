/**
 * @fileoverview Database persistence and run-to-run comparison for Canon Gold-Set Extraction
 * Evaluation Runs (Slice 7.1 / Decisions A2, A55, A59, A63, A68, D49, D69, D73).
 *
 * Persists extraction evaluation runs into `MJ: Graph Extraction Evaluation Runs` and per-gold /
 * per-judged item results into `MJ: Graph Extraction Evaluation Items` inside the server-only
 * {@link GRAPH_EXTRACTION_EVAL_WRITE_OPERATION} scope, computing `ModelCallCount`, `TotalCostUSD`,
 * and `CostUnknown` strictly from `MJ: AI Prompt Runs` snapshots via a single pure function
 * ({@link ComputeExtractionEvalTotalsFromPromptRuns}).
 *
 * @module @memberjunction/content-pipeline
 */

import { createHash } from 'node:crypto';
import {
    DatabaseProviderBase,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
    MJGraphExtractionEvaluationItemEntity,
    MJGraphExtractionEvaluationRunEntity,
    type MJTemplateContentEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type {
    GoldSetCorpus,
    GoldSetScoreReport,
} from './GoldSetTypes.js';
import type { JudgedPrecisionSnapshot } from './ModelTierConfig.js';

export const GRAPH_EXTRACTION_EVAL_RUNS_ENTITY = 'MJ: Graph Extraction Evaluation Runs';
export const GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY = 'MJ: Graph Extraction Evaluation Items';
const AI_PROMPT_RUNS_ENTITY = 'MJ: AI Prompt Runs';
const TEMPLATE_CONTENTS_ENTITY = 'MJ: Template Contents';
const PROMPT_RUN_LOOKUP_BATCH_SIZE = 200; // Bounds SQL IN clauses across SQL Server and PostgreSQL when reading MJ: AI Prompt Runs by ID

/** Minimal snapshot of an `MJ: AI Prompt Runs` row used to compute A68/A2 totals. */
export interface ExtractionEvalPromptRunSnapshot {
    readonly ID: string;
    readonly TotalCost: number | null | undefined;
}

/** Computed model call count and USD cost summary derived strictly from prompt runs (A68 / A2). */
export interface ComputedExtractionEvalTotals {
    readonly ModelCallCount: number;
    readonly PromptRunIDs: readonly string[];
    /** Exact sum of USD costs across all prompt runs when EVERY run has a finite non-negative cost; `null` when `CostUnknown` is `true` (A2). */
    readonly TotalCostUSD: number | null;
    /** Sum of finite non-negative costs across prompt runs whose cost was recorded (diagnostic only; never masks `CostUnknown`). */
    readonly KnownCostUSD: number;
    /** True whenever at least one prompt run has missing, null, non-finite, or negative cost (A2: unknown cost is NEVER counted as $0). */
    readonly CostUnknown: boolean;
    /** Number of distinct prompt runs missing a valid finite non-negative cost. */
    readonly UnknownCostCallCount: number;
}

/**
 * Single authoritative function computing `ModelCallCount`, `TotalCostUSD`, and `CostUnknown`
 * from recorded `MJ: AI Prompt Runs` rows (Decision A68 & A2).
 *
 * Deduplicates prompt runs by ID (case-insensitive) and NEVER treats missing/null/NaN/negative
 * cost as `$0.00`: if any distinct prompt run lacks a finite non-negative cost, `CostUnknown` is
 * `true` and `TotalCostUSD` is `null`.
 */
export function ComputeExtractionEvalTotalsFromPromptRuns(
    promptRuns: readonly ExtractionEvalPromptRunSnapshot[],
): ComputedExtractionEvalTotals {
    const seen = new Map<string, ExtractionEvalPromptRunSnapshot>();
    for (const run of promptRuns) {
        const trimmed = typeof run.ID === 'string' ? run.ID.trim() : '';
        if (!trimmed) {
            continue;
        }
        const key = trimmed.toLowerCase();
        if (!seen.has(key)) {
            seen.set(key, { ID: trimmed, TotalCost: run.TotalCost });
        }
    }

    const promptRunIds: string[] = [];
    let knownCost = 0;
    let unknownCount = 0;

    for (const run of seen.values()) {
        promptRunIds.push(run.ID);
        if (typeof run.TotalCost === 'number' && Number.isFinite(run.TotalCost) && run.TotalCost >= 0) {
            knownCost += run.TotalCost;
        } else {
            unknownCount += 1;
        }
    }

    const costUnknown = unknownCount > 0;
    const roundedKnown = Math.round(knownCost * 1_000_000) / 1_000_000;
    return {
        ModelCallCount: promptRunIds.length,
        PromptRunIDs: promptRunIds,
        TotalCostUSD: costUnknown ? null : roundedKnown,
        KnownCostUSD: roundedKnown,
        CostUnknown: costUnknown,
        UnknownCostCallCount: unknownCount,
    };
}

/** Computes a deterministic SHA-256 hex digest of a prompt template / configuration payload for `PromptHash`. */
export function ComputeExtractionPromptHash(promptContent: string): string {
    return createHash('sha256').update(promptContent, 'utf8').digest('hex');
}

/**
 * Computes the canonical SHA-256 `PromptHash` from the active database `MJ: Template Contents`
 * rows of `promptID` (Decision A68 / Finding 157: always hashes live DB template contents, never
 * a synthetic label or disk file). Throws if the prompt, `TemplateID`, or active template contents
 * cannot be resolved.
 */
export async function ComputeActiveDbPromptHash(
    promptID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string> {
    const trimmedPromptID = typeof promptID === 'string' ? promptID.trim() : '';
    if (!trimmedPromptID) {
        throw new Error('ComputeActiveDbPromptHash requires a non-empty promptID.');
    }
    await AIEngine.Instance.Config(false, contextUser, provider);
    const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, trimmedPromptID));
    if (!prompt) {
        throw new Error(`ComputeActiveDbPromptHash: AI Prompt '${trimmedPromptID}' was not found in AIEngine metadata.`);
    }
    const templateID = prompt.TemplateID?.trim() ?? '';
    if (!templateID || !IsValidUUID(templateID)) {
        throw new Error(`ComputeActiveDbPromptHash: AI Prompt '${prompt.Name}' (${prompt.ID}) is missing a valid TemplateID.`);
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<
        Pick<MJTemplateContentEntity, 'ID' | 'TemplateText' | 'Priority' | 'IsActive'>
    >(
        {
            EntityName: TEMPLATE_CONTENTS_ENTITY,
            Fields: ['ID', 'TemplateText', 'Priority', 'IsActive'],
            ExtraFilter: `[TemplateID] = '${EscapeSQLString(templateID)}'`,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `ComputeActiveDbPromptHash failed reading ${TEMPLATE_CONTENTS_ENTITY} for prompt '${prompt.Name}': ${res.ErrorMessage || 'unknown error'}`,
        );
    }
    const activeRows = (res.Results ?? [])
        .filter((row) => row.IsActive)
        .sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0) || NormalizeUUID(a.ID).localeCompare(NormalizeUUID(b.ID)));
    if (activeRows.length === 0) {
        throw new Error(
            `ComputeActiveDbPromptHash: AI Prompt '${prompt.Name}' (${prompt.ID}) has zero active ${TEMPLATE_CONTENTS_ENTITY} rows in DB.`,
        );
    }
    const serialized = JSON.stringify(
        activeRows.map((row) => ({
            id: NormalizeUUID(row.ID),
            priority: row.Priority ?? 0,
            text: row.TemplateText ?? '',
        })),
    );
    return ComputeExtractionPromptHash(serialized);
}

/**
 * Loads `TotalCost` directly from `MJ: AI Prompt Runs` by ID and computes authoritative totals via
 * {@link ComputeExtractionEvalTotalsFromPromptRuns} (Decisions A68 & A2). Never trusts caller-passed
 * cost totals; any requested ID missing from `MJ: AI Prompt Runs` is recorded with `TotalCost: null`
 * so `CostUnknown` becomes `true` and `TotalCostUSD` becomes `null`.
 */
export async function LoadAndComputeExtractionEvalTotals(
    promptRunIDs: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ComputedExtractionEvalTotals> {
    const uniqueIDs: string[] = [];
    const seen = new Set<string>();
    for (const raw of promptRunIDs) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (!trimmed) {
            continue;
        }
        const key = trimmed.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            uniqueIDs.push(trimmed);
        }
    }
    if (uniqueIDs.length === 0) {
        return ComputeExtractionEvalTotalsFromPromptRuns([]);
    }

    const costById = new UUIDMap<number | null>();
    const rv = RunView.FromMetadataProvider(provider);
    for (let i = 0; i < uniqueIDs.length; i += PROMPT_RUN_LOOKUP_BATCH_SIZE) {
        const batch = uniqueIDs.slice(i, i + PROMPT_RUN_LOOKUP_BATCH_SIZE);
        const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const res = await rv.RunView<{ ID: string; TotalCost: number | null }>(
            {
                EntityName: AI_PROMPT_RUNS_ENTITY,
                ExtraFilter: `[ID] IN (${inList})`,
                Fields: ['ID', 'TotalCost'],
                ResultType: 'simple',
                BypassCache: true,
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `LoadAndComputeExtractionEvalTotals failed reading ${AI_PROMPT_RUNS_ENTITY}: ${res.ErrorMessage || 'unknown error'}`,
            );
        }
        for (const row of res.Results ?? []) {
            if (typeof row.ID === 'string' && row.ID.trim().length > 0) {
                const numericCost =
                    typeof row.TotalCost === 'number'
                        ? row.TotalCost
                        : typeof row.TotalCost === 'string' && String(row.TotalCost).trim().length > 0
                          ? Number(row.TotalCost)
                          : null;
                costById.Set(row.ID, numericCost !== null && Number.isFinite(numericCost) ? numericCost : null);
            }
        }
    }

    const snapshots: ExtractionEvalPromptRunSnapshot[] = uniqueIDs.map((id) => ({
        ID: id,
        TotalCost: costById.Has(id) ? (costById.Get(id) ?? null) : null,
    }));
    return ComputeExtractionEvalTotalsFromPromptRuns(snapshots);
}

/** Strongly-typed input for a single persisted `MJ: Graph Extraction Evaluation Items` row. */
export interface ExtractionEvalItemRowInput {
    readonly DocumentKey: string;
    readonly Domain: string | null;
    readonly ItemKind: MJGraphExtractionEvaluationItemEntity['ItemKind'];
    readonly ItemName: string;
    readonly ItemType: string;
    readonly TargetItemName: string | null;
    readonly Outcome: MJGraphExtractionEvaluationItemEntity['Outcome'];
    readonly MatchedName: string | null;
    readonly MatchedType: string | null;
    readonly HumanVerdict: MJGraphExtractionEvaluationItemEntity['HumanVerdict'];
    readonly PromptRunID: string | null;
    readonly Details: string | null;
}

/**
 * Projects a scored {@link GoldSetScoreReport} + {@link GoldSetCorpus} (plus optional D49 judged
 * precision items) into per-item rows ready for `MJ: Graph Extraction Evaluation Items`.
 */
export function BuildExtractionEvalItemRows(input: {
    readonly ScoreReport: GoldSetScoreReport;
    readonly Corpus: GoldSetCorpus;
    readonly PromptRunIDsByDocument?: ReadonlyMap<string, readonly string[]>;
    readonly JudgedPrecision?: JudgedPrecisionSnapshot | null;
}): ExtractionEvalItemRowInput[] {
    const rows: ExtractionEvalItemRowInput[] = [];
    const docById = new Map(input.Corpus.Documents.map((d) => [d.DocumentID, d]));

    for (const docScore of input.ScoreReport.PerDocument) {
        const fixture = docById.get(docScore.DocumentID);
        const docPromptRunIds = input.PromptRunIDsByDocument?.get(docScore.DocumentID) ?? [];
        const primaryDocPromptRunId = docPromptRunIds.length > 0 ? docPromptRunIds[0] : null;
        const domain = fixture?.Domain ?? docScore.Domain ?? null;

        const missedConceptKeys = new Set(
            docScore.Diagnostics.MissedGoldConcepts.map((c) => `${c.CanonicalName.trim().toLowerCase()}|${c.ConceptType}`),
        );
        const typeMismatchByName = new Map(
            docScore.Diagnostics.ConceptTypeMismatches.map((m) => [m.CanonicalKey.trim().toLowerCase(), m]),
        );

        for (const goldConcept of fixture?.Concepts ?? []) {
            const key = `${goldConcept.CanonicalName.trim().toLowerCase()}|${goldConcept.ConceptType}`;
            const missed = missedConceptKeys.has(key);
            const mismatch =
                typeMismatchByName.get(goldConcept.CanonicalName.trim().toLowerCase()) ??
                docScore.Diagnostics.ConceptTypeMismatches.find(
                    (m) =>
                        m.GoldConceptType === goldConcept.ConceptType &&
                        m.PredictedRawName.trim().toLowerCase() === goldConcept.CanonicalName.trim().toLowerCase(),
                );

            let outcome: MJGraphExtractionEvaluationItemEntity['Outcome'] = 'Found';
            let matchedName: string | null = goldConcept.CanonicalName;
            let matchedType: string | null = goldConcept.ConceptType;
            if (missed && mismatch) {
                outcome = 'Name Matched Type Differs';
                matchedName = mismatch.PredictedRawName;
                matchedType = mismatch.PredictedConceptType;
            } else if (missed) {
                outcome = 'Missed';
                matchedName = null;
                matchedType = null;
            }

            rows.push({
                DocumentKey: docScore.DocumentID,
                Domain: domain,
                ItemKind: 'Gold Concept',
                ItemName: goldConcept.CanonicalName,
                ItemType: goldConcept.ConceptType,
                TargetItemName: null,
                Outcome: outcome,
                MatchedName: matchedName,
                MatchedType: matchedType,
                HumanVerdict: null,
                PromptRunID: primaryDocPromptRunId,
                Details: JSON.stringify({
                    synonyms: goldConcept.Synonyms,
                    documentPromptRunIds: docPromptRunIds,
                }),
            });
        }

        const missedEdgeKeys = new Set(
            docScore.Diagnostics.MissedGoldEdges.map(
                (e) =>
                    `${e.SourceName.trim().toLowerCase()}|${e.EdgeTypeName}|${e.TargetName.trim().toLowerCase()}`,
            ),
        );
        for (const goldEdge of fixture?.Edges ?? []) {
            const eKey = `${goldEdge.SourceName.trim().toLowerCase()}|${goldEdge.EdgeTypeName}|${goldEdge.TargetName.trim().toLowerCase()}`;
            const isMissed = missedEdgeKeys.has(eKey);
            rows.push({
                DocumentKey: docScore.DocumentID,
                Domain: domain,
                ItemKind: 'Gold Edge',
                ItemName: goldEdge.SourceName,
                ItemType: goldEdge.EdgeTypeName,
                TargetItemName: goldEdge.TargetName,
                Outcome: isMissed ? 'Missed' : 'Found',
                MatchedName: isMissed ? null : goldEdge.SourceName,
                MatchedType: isMissed ? null : goldEdge.EdgeTypeName,
                HumanVerdict: null,
                PromptRunID: primaryDocPromptRunId,
                Details: JSON.stringify({
                    sourceEntityName: goldEdge.SourceEntityName ?? null,
                    targetEntityName: goldEdge.TargetEntityName ?? null,
                    documentPromptRunIds: docPromptRunIds,
                }),
            });
        }
    }

    if (input.JudgedPrecision?.Verdicts) {
        for (const judged of input.JudgedPrecision.Verdicts) {
            const itemKind: MJGraphExtractionEvaluationItemEntity['ItemKind'] =
                judged.ItemKind === 'edge' ? 'Predicted Edge' : 'Predicted Concept';
            const outcome: MJGraphExtractionEvaluationItemEntity['Outcome'] = judged.Supported
                ? 'Judged Supported'
                : 'Judged Unsupported';
            const itemName =
                judged.ItemKind === 'edge'
                    ? (judged.EdgeSourceName ?? judged.Label)
                    : (judged.ConceptName ?? judged.Label);
            const itemType =
                judged.ItemKind === 'edge'
                    ? (judged.EdgeTypeName ?? 'Edge')
                    : 'Concept';
            rows.push({
                DocumentKey: judged.DocumentID,
                Domain: docById.get(judged.DocumentID)?.Domain ?? null,
                ItemKind: itemKind,
                ItemName: itemName,
                ItemType: itemType,
                TargetItemName: judged.ItemKind === 'edge' ? (judged.EdgeTargetName ?? null) : null,
                Outcome: outcome,
                MatchedName: null,
                MatchedType: null,
                HumanVerdict: null,
                PromptRunID: judged.PromptRunID ?? null,
                Details: JSON.stringify({
                    label: judged.Label,
                    judgeModel: input.JudgedPrecision.JudgeModelName,
                }),
            });
        }
    }

    return rows;
}

/** Input to {@link PersistExtractionEvaluationRun}. */
export interface PersistExtractionEvaluationRunInput {
    readonly ScoreReport: GoldSetScoreReport;
    readonly Corpus: GoldSetCorpus;
    readonly Tier: MJGraphExtractionEvaluationRunEntity['Tier'];
    readonly CountsTowardQuality?: boolean;
    readonly GraphID?: string | null;
    readonly AIConfigurationID?: string | null;
    readonly PromptID?: string | null;
    readonly PromptHash: string;
    readonly EffortLevel?: number | null;
    readonly ScheduledJobRunID?: string | null;
    readonly AuditRequestID?: string | null;
    readonly StartedAt?: Date;
    readonly CompletedAt?: Date;
    /**
     * Authoritative `MJ: AI Prompt Runs` IDs executed during this evaluation run (preferred A68 path).
     * When provided, totals (`ModelCallCount`, `TotalCostUSD`, `CostUnknown`) are read directly from
     * `MJ: AI Prompt Runs` by ID via {@link LoadAndComputeExtractionEvalTotals}.
     */
    readonly PromptRunIDs?: readonly string[];
    /** Pre-loaded prompt run snapshots (used only when `PromptRunIDs` is omitted, e.g. offline tests). */
    readonly PromptRuns?: readonly ExtractionEvalPromptRunSnapshot[];
    readonly PromptRunIDsByDocument?: ReadonlyMap<string, readonly string[]>;
    readonly JudgedPrecision?: JudgedPrecisionSnapshot | null;
    readonly HumanJudgedPrecision?: number | null;
    readonly HumanJudgeAgreement?: number | null;
    readonly JudgedHumanVerified?: boolean;
    readonly AdditionalDetails?: Record<string, unknown>;
}

/** Return payload from {@link PersistExtractionEvaluationRun}. */
export interface PersistedExtractionEvaluationResult {
    readonly EvaluationRunID: string;
    readonly ItemCount: number;
    readonly Totals: ComputedExtractionEvalTotals;
    readonly RunEntity: MJGraphExtractionEvaluationRunEntity;
}

/**
 * Persists an extraction evaluation run and all per-item gold/judged results atomically into
 * `MJ: Graph Extraction Evaluation Runs` and `MJ: Graph Extraction Evaluation Items` under the
 * server-only {@link GRAPH_EXTRACTION_EVAL_WRITE_OPERATION} scope (Decisions A55 & A68).
 */
export async function PersistExtractionEvaluationRun(
    input: PersistExtractionEvaluationRunInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<PersistedExtractionEvaluationResult> {
    const promptHash = typeof input.PromptHash === 'string' ? input.PromptHash.trim() : '';
    if (!promptHash) {
        throw new Error(
            'PersistExtractionEvaluationRun requires a non-empty PromptHash derived from the actual prompt template; refusing to synthesize a fallback hash (Decision A68).',
        );
    }
    const totals =
        input.PromptRunIDs !== undefined
            ? await LoadAndComputeExtractionEvalTotals(input.PromptRunIDs, contextUser, provider)
            : ComputeExtractionEvalTotalsFromPromptRuns(input.PromptRuns ?? []);
    const items = BuildExtractionEvalItemRows({
        ScoreReport: input.ScoreReport,
        Corpus: input.Corpus,
        PromptRunIDsByDocument: input.PromptRunIDsByDocument,
        JudgedPrecision: input.JudgedPrecision,
    });

    const startedAt = input.StartedAt ?? new Date();
    const completedAt = input.CompletedAt ?? new Date();
    const judgedHumanVerified = Boolean(input.JudgedHumanVerified);
    const countsTowardQuality =
        input.CountsTowardQuality ?? (input.Tier !== 'Replay');

    const detailsPayload = {
        ...(input.AdditionalDetails ?? {}),
        promptRunIds: totals.PromptRunIDs,
        knownCostUSD: totals.KnownCostUSD,
        unknownCostCallCount: totals.UnknownCostCallCount,
        scorerVersion: input.ScoreReport.ScorerVersion,
    };

    const runEntity = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
            allowedEntities: [GRAPH_EXTRACTION_EVAL_RUNS_ENTITY, GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY],
            source: 'ServerEngine',
            userId: contextUser.ID,
        },
        async () => {
            return RunInEntityTransaction(provider instanceof DatabaseProviderBase ? provider : undefined, async () => {
                const run = await provider.GetEntityObject<MJGraphExtractionEvaluationRunEntity>(
                    GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
                    contextUser,
                );
                run.NewRecord();
                run.CorpusName = input.Corpus.CorpusName;
                run.CorpusVersion = input.Corpus.Version;
                run.ScorerVersion = input.ScoreReport.ScorerVersion;
                run.ExtractorName = input.ScoreReport.ExtractorName;
                run.Tier = input.Tier;
                run.CountsTowardQuality = countsTowardQuality;
                run.GraphID = input.GraphID ?? null;
                run.AIConfigurationID = input.AIConfigurationID ?? null;
                run.PromptID = input.PromptID ?? null;
                run.PromptHash = promptHash;
                run.EffortLevel = input.EffortLevel ?? null;
                run.ScheduledJobRunID = input.ScheduledJobRunID ?? null;
                run.AuditRequestID = input.AuditRequestID ?? null;
                run.Status = 'Completed';
                run.StartedAt = startedAt;
                run.CompletedAt = completedAt;
                run.DocumentCount = input.ScoreReport.PerDocument.length;
                run.ModelCallCount = totals.ModelCallCount;
                run.TotalCostUSD = totals.TotalCostUSD;
                run.CostUnknown = totals.CostUnknown;
                run.GoldConceptCount = input.ScoreReport.MicroConceptMetrics.GoldCount;
                run.PredictedConceptCount = input.ScoreReport.MicroConceptMetrics.PredictedCount;
                run.MatchedConceptCount = input.ScoreReport.MicroConceptMetrics.TruePositives;
                run.ConceptPrecision = input.ScoreReport.MicroConceptMetrics.Precision;
                run.ConceptRecall = input.ScoreReport.MicroConceptMetrics.Recall;
                run.ConceptF1 = input.ScoreReport.MicroConceptMetrics.F1;
                run.GoldEdgeCount = input.ScoreReport.MicroEdgeMetrics.GoldCount;
                run.PredictedEdgeCount = input.ScoreReport.MicroEdgeMetrics.PredictedCount;
                run.MatchedEdgeCount = input.ScoreReport.MicroEdgeMetrics.TruePositives;
                run.EdgePrecision = input.ScoreReport.MicroEdgeMetrics.Precision;
                run.EdgeRecall = input.ScoreReport.MicroEdgeMetrics.Recall;
                run.EdgeF1 = input.ScoreReport.MicroEdgeMetrics.F1;
                run.NameMatchedTypeDiffersCount = input.ScoreReport.NameMatchedTypeDiffers?.Count ?? 0;
                run.JudgedSampleSize = input.JudgedPrecision?.TotalEvaluatedCount ?? null;
                run.JudgedPrecision = input.JudgedPrecision?.JudgedPrecision ?? null;
                run.HumanJudgedPrecision = judgedHumanVerified ? (input.HumanJudgedPrecision ?? null) : null;
                run.HumanJudgeAgreement = judgedHumanVerified ? (input.HumanJudgeAgreement ?? null) : null;
                run.JudgedHumanVerified = judgedHumanVerified;
                run.Details = JSON.stringify(detailsPayload);
                run.ErrorMessage = null;

                const savedRun = await run.Save();
                if (!savedRun) {
                    const msg = run.LatestResult?.CompleteMessage ?? 'Failed to save MJ: Graph Extraction Evaluation Runs row.';
                    LogError(`PersistExtractionEvaluationRun: ${msg}`);
                    throw new Error(msg);
                }

                for (const itemRow of items) {
                    const item = await provider.GetEntityObject<MJGraphExtractionEvaluationItemEntity>(
                        GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY,
                        contextUser,
                    );
                    item.NewRecord();
                    item.EvaluationRunID = run.ID;
                    item.DocumentKey = itemRow.DocumentKey;
                    item.Domain = itemRow.Domain;
                    item.ItemKind = itemRow.ItemKind;
                    item.ItemName = itemRow.ItemName;
                    item.ItemType = itemRow.ItemType;
                    item.TargetItemName = itemRow.TargetItemName;
                    item.Outcome = itemRow.Outcome;
                    item.MatchedName = itemRow.MatchedName;
                    item.MatchedType = itemRow.MatchedType;
                    item.HumanVerdict = itemRow.HumanVerdict;
                    item.PromptRunID = itemRow.PromptRunID;
                    item.Details = itemRow.Details;
                    const savedItem = await item.Save();
                    if (!savedItem) {
                        const msg = item.LatestResult?.CompleteMessage ?? `Failed saving evaluation item '${itemRow.ItemName}'.`;
                        LogError(`PersistExtractionEvaluationRun: ${msg}`);
                        throw new Error(msg);
                    }
                }

                return run;
            });
        },
    );

    return {
        EvaluationRunID: runEntity.ID,
        ItemCount: items.length,
        Totals: totals,
        RunEntity: runEntity,
    };
}

/** Compact snapshot of a persisted extraction evaluation run used for run-to-run comparison. */
export interface ExtractionEvalRunComparisonSnapshot {
    readonly ID: string;
    readonly Tier: MJGraphExtractionEvaluationRunEntity['Tier'];
    readonly CorpusName: string;
    readonly CorpusVersion: string;
    readonly PromptHash: string;
    readonly ConceptRecall: number;
    readonly ConceptPrecision: number;
    readonly ConceptF1: number;
    readonly EdgeRecall: number;
    readonly EdgePrecision: number;
    readonly EdgeF1: number;
    readonly NameMatchedTypeDiffersCount: number;
    readonly TotalCostUSD: number | null;
    readonly CostUnknown: boolean;
    readonly JudgedPrecision: number | null;
    readonly JudgedHumanVerified: boolean;
    readonly CompletedAt: Date | string | null;
}

/** Compact item-level snapshot for run-to-run item diffing. */
export interface ExtractionEvalItemComparisonSnapshot {
    readonly DocumentKey: string;
    readonly ItemKind: MJGraphExtractionEvaluationItemEntity['ItemKind'];
    readonly ItemName: string;
    readonly ItemType: string;
    readonly TargetItemName: string | null;
    readonly Outcome: MJGraphExtractionEvaluationItemEntity['Outcome'];
}

/** Run-to-run delta report shown by the Canon scorecard (Slice 7.1). */
export interface ExtractionEvalRunComparison {
    readonly CurrentRunID: string;
    readonly PriorRunID: string | null;
    readonly ConceptRecallDelta: number | null;
    readonly ConceptPrecisionDelta: number | null;
    readonly ConceptF1Delta: number | null;
    readonly EdgeRecallDelta: number | null;
    readonly EdgePrecisionDelta: number | null;
    readonly EdgeF1Delta: number | null;
    readonly NameMatchedTypeDiffersDelta: number | null;
    readonly CostDeltaUSD: number | null;
    readonly PromptHashChanged: boolean;
    readonly NewlyFoundItems: readonly string[];
    readonly RegressedToMissedItems: readonly string[];
}

function itemComparisonKey(item: ExtractionEvalItemComparisonSnapshot): string {
    return `${item.DocumentKey}::${item.ItemKind}::${item.ItemName.toLowerCase()}::${item.ItemType}::${(item.TargetItemName ?? '').toLowerCase()}`;
}

function roundMetricDelta(delta: number): number {
    return Math.round(delta * 10_000) / 10_000;
}

/**
 * Compares the latest extraction evaluation run against its immediate predecessor (Slice 7.1).
 */
export function CompareExtractionEvaluationRuns(
    currentRun: ExtractionEvalRunComparisonSnapshot,
    priorRun: ExtractionEvalRunComparisonSnapshot | null,
    currentItems: readonly ExtractionEvalItemComparisonSnapshot[] = [],
    priorItems: readonly ExtractionEvalItemComparisonSnapshot[] = [],
): ExtractionEvalRunComparison {
    if (!priorRun) {
        return {
            CurrentRunID: currentRun.ID,
            PriorRunID: null,
            ConceptRecallDelta: null,
            ConceptPrecisionDelta: null,
            ConceptF1Delta: null,
            EdgeRecallDelta: null,
            EdgePrecisionDelta: null,
            EdgeF1Delta: null,
            NameMatchedTypeDiffersDelta: null,
            CostDeltaUSD: null,
            PromptHashChanged: false,
            NewlyFoundItems: [],
            RegressedToMissedItems: [],
        };
    }

    const priorByKey = new Map(priorItems.map((i) => [itemComparisonKey(i), i]));
    const newlyFound: string[] = [];
    const regressed: string[] = [];

    for (const curr of currentItems) {
        const prev = priorByKey.get(itemComparisonKey(curr));
        if (!prev) continue;
        const label = `${curr.DocumentKey}: ${curr.ItemKind} "${curr.ItemName}" (${curr.ItemType})`;
        if (prev.Outcome !== 'Found' && curr.Outcome === 'Found') {
            newlyFound.push(label);
        } else if (prev.Outcome === 'Found' && curr.Outcome !== 'Found') {
            regressed.push(label);
        }
    }

    const costDelta =
        !currentRun.CostUnknown &&
        !priorRun.CostUnknown &&
        currentRun.TotalCostUSD !== null &&
        priorRun.TotalCostUSD !== null
            ? Math.round((currentRun.TotalCostUSD - priorRun.TotalCostUSD) * 1_000_000) / 1_000_000
            : null;

    return {
        CurrentRunID: currentRun.ID,
        PriorRunID: priorRun.ID,
        ConceptRecallDelta: roundMetricDelta(currentRun.ConceptRecall - priorRun.ConceptRecall),
        ConceptPrecisionDelta: roundMetricDelta(currentRun.ConceptPrecision - priorRun.ConceptPrecision),
        ConceptF1Delta: roundMetricDelta(currentRun.ConceptF1 - priorRun.ConceptF1),
        EdgeRecallDelta: roundMetricDelta(currentRun.EdgeRecall - priorRun.EdgeRecall),
        EdgePrecisionDelta: roundMetricDelta(currentRun.EdgePrecision - priorRun.EdgePrecision),
        EdgeF1Delta: roundMetricDelta(currentRun.EdgeF1 - priorRun.EdgeF1),
        NameMatchedTypeDiffersDelta:
            currentRun.NameMatchedTypeDiffersCount - priorRun.NameMatchedTypeDiffersCount,
        CostDeltaUSD: costDelta,
        PromptHashChanged: currentRun.PromptHash !== priorRun.PromptHash,
        NewlyFoundItems: newlyFound,
        RegressedToMissedItems: regressed,
    };
}

/**
 * Loads the two most recent completed extraction evaluation runs matching `graphId` (or corpus-wide
 * runs when `graphId` is omitted or no graph-specific run exists) as `contextUser`.
 */
export async function LoadLatestAndPriorExtractionEvalRuns(
    graphId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly Latest: ExtractionEvalRunComparisonSnapshot | null;
    readonly Prior: ExtractionEvalRunComparisonSnapshot | null;
}> {
    const filter = graphId
        ? `[Status] = 'Completed' AND ([GraphID] = '${EscapeSQLString(graphId)}' OR [GraphID] IS NULL)`
        : `[Status] = 'Completed'`;
    const res = await RunView.FromMetadataProvider(provider).RunView<
        ExtractionEvalRunComparisonSnapshot & { GraphID: string | null }
    >(
        {
            EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
            ExtraFilter: filter,
            OrderBy: 'CompletedAt DESC, __mj_CreatedAt DESC',
            MaxRows: 10,
            Fields: [
                'ID',
                'GraphID',
                'Tier',
                'CorpusName',
                'CorpusVersion',
                'PromptHash',
                'ConceptRecall',
                'ConceptPrecision',
                'ConceptF1',
                'EdgeRecall',
                'EdgePrecision',
                'EdgeF1',
                'NameMatchedTypeDiffersCount',
                'TotalCostUSD',
                'CostUnknown',
                'JudgedPrecision',
                'JudgedHumanVerified',
                'CompletedAt',
            ],
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return { Latest: null, Prior: null };
    }
    // Prefer graph-specific runs over corpus-wide runs when graphId is specified
    const sorted = graphId
        ? [
              ...res.Results.filter((r) => r.GraphID != null && UUIDsEqual(r.GraphID, graphId)),
              ...res.Results.filter((r) => r.GraphID == null),
          ]
        : res.Results;
    return {
        Latest: sorted[0] ?? null,
        Prior: sorted[1] ?? null,
    };
}
