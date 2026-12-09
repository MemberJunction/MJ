/**
 * @fileoverview Integration check bundle `'canon-wave1b-extraction-live'` (`IT202`, D35 / D49 / D50 / D57 / D59):
 * Exercises the REAL production extraction and D49 judge path against live configured LLMs exclusively
 * inside the D35 weekly live tier (`Integration Tests — Live Model`, `RequiresLiveModel: true`).
 *
 * Strictly adheres to AC-1B2-1, Finding 90, Finding 128, and Finding 132:
 *   - Resolves `STRONG`, `DRAFT`, and D49 `Canon Extraction Judge` solely via MJ AI Configuration +
 *     `MJ: AI Prompt Models` metadata (`ResolveExtractionTierConfig` / `ResolveExtractionJudgeConfig`).
 *   - Resolves D50/D59/D49 quality target floors (`canon.eval.targetConceptRecall`,
 *     `canon.eval.targetEdgeRecall`, `canon.eval.targetJudgedPrecision`) solely via
 *     `ResolveCanonEvalTargets` (`MJ: Application Settings`).
 *   - Contains ZERO hard-coded model names, vendor names, effort levels, API keys, or target floors.
 *   - Per Amith's 7 Dec ruling (`STRONG` exceeds the 600,000 ms ceiling on live runs), `CANON_EVAL_TIER`
 *     defaults to `'DRAFT'` (with `'STRONG'` remaining selectable via env var).
 *   - `STRONG_GOLD_SET_LIVE` runs all 10 real gold-set guides through `RunRealPipelineExtraction`,
 *     scores with `ScoreGoldSetExtraction`, persists full predictions + raw outputs + report JSON
 *     to `CANON_LIVE_EVAL_OUTPUT_DIR`, asserts `10/10` Complete runs with non-zero concepts & edges,
 *     and enforces configured recall floors (`canon.eval.target*` under `STRONG`;
 *     `canon.eval.draftTarget*` under `DRAFT` per the 7 Dec ruling).
 *   - `DRAFT_REPORTING_LIVE` runs (or reuses cached single-doc `DRAFT` extraction) on a real gold guide
 *     with gold edges for non-gating D59 telemetry.
 *   - `JUDGE_LIVE` runs the D49 cross-vendor judge on a 10-item single-doc sample of live predictions for the
 *     active tier, asserts valid execution, verdict structure, and cross-vendor distinctness, and
 *     reports precision telemetry (overall + concept/edge split) without gating on the 10-item sample (D50).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LogStatus, RunView } from '@memberjunction/core';
import type { MJGraphExtractionEvaluationRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AggregateCorpusSpendTelemetry,
    AssertAllJudgeBindingsDistinctFromExtractor,
    ComputeActiveDbPromptHash,
    EvaluateExtractionPrecisionWithJudge,
    LoadAndComputeExtractionEvalTotals,
    REAL_DOCS_GOLD_CORPUS,
    ResolveCanonEvalTargets,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    RunRealPipelineExtraction,
    ScoreGoldSetExtraction,
    VerifyJudgedPrecisionSnapshot,
    type CandidateExtractionSet,
    type CanonEvalTargets,
    type ExtractionModelTier,
    type RealPipelineGoldCorpus,
    type RealPipelineGoldDocument,
} from '@memberjunction/content-pipeline';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave1b-extraction-live';
const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root
const SINGLE_DOC_GOLD_ID = 'real-doc-03-ai-usage-cost-analytics'; // Concise gold guide containing both gold concepts and gold edges
const JUDGE_LIVE_MAX_CONCEPTS = 5; // Samples 5 concepts on the live gold guide for D49 precision check
const JUDGE_LIVE_MAX_EDGES = 5; // Samples 5 semantic edges on the live gold guide for D49 precision check

// Reuses extraction already performed by STRONG_GOLD_SET_LIVE in the same bundle run
// so DRAFT_REPORTING_LIVE and JUDGE_LIVE avoid paying redundant model passes over SINGLE_DOC_GOLD_ID
// while remaining safe if run standalone or across distinct providers.
const extractionByProvider = new WeakMap<object, Map<string, CandidateExtractionSet>>();

export function ResolveLiveEvalTier(rawValue: string | undefined = process.env['CANON_EVAL_TIER']): ExtractionModelTier {
    const raw = (rawValue ?? 'DRAFT').trim().toUpperCase();
    if (raw === '' || raw === 'DRAFT') {
        return 'DRAFT';
    }
    if (raw === 'STRONG') {
        return 'STRONG';
    }
    throw new Error(`Invalid CANON_EVAL_TIER '${raw}': expected 'DRAFT' or 'STRONG'.`);
}

function cacheCorpusExtraction(
    ctx: IntegrationCheckContext,
    configurationID: string,
    extracted: CandidateExtractionSet,
): void {
    if (!ctx.Provider || typeof ctx.Provider !== 'object') {
        return;
    }
    let byConfig = extractionByProvider.get(ctx.Provider);
    if (!byConfig) {
        byConfig = new Map<string, CandidateExtractionSet>();
        extractionByProvider.set(ctx.Provider, byConfig);
    }
    byConfig.set(configurationID, extracted);
}

async function resolveCachedDocOrRunExtraction(params: {
    readonly Ctx: IntegrationCheckContext;
    readonly RepoRoot: string;
    readonly GoldDoc: RealPipelineGoldDocument;
    readonly Tier: ExtractionModelTier;
    readonly ConfigurationID: string;
    readonly ExtractorName: string;
    readonly LogReuseLabel: string;
}): Promise<CandidateExtractionSet> {
    const { Ctx: ctx, GoldDoc: goldDoc, Tier: tier, ConfigurationID: configurationID } = params;
    const cachedCorpus =
        ctx.Provider && typeof ctx.Provider === 'object'
            ? extractionByProvider.get(ctx.Provider)?.get(configurationID)
            : undefined;
    const cachedDoc = cachedCorpus?.Documents.find((d) => d.DocumentID === goldDoc.DocumentID);
    if (cachedDoc && cachedDoc.GraphStageStatus === 'Complete' && cachedDoc.Concepts.length >= 1) {
        LogStatus(`[IT202 ${params.LogReuseLabel}] Reusing ${tier} extraction for Doc=${goldDoc.DocumentID} from STRONG_GOLD_SET_LIVE`);
        return {
            ExtractorName: cachedCorpus!.ExtractorName,
            Documents: [cachedDoc],
            RawModelOutputs: cachedCorpus!.RawModelOutputs?.filter((r) => r.DocumentID === goldDoc.DocumentID),
        };
    }

    const singleDocCorpus: RealPipelineGoldCorpus = {
        ...REAL_DOCS_GOLD_CORPUS,
        Documents: [goldDoc],
    };
    return RunRealPipelineExtraction(singleDocCorpus, {
        RepoRoot: params.RepoRoot,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        ModelTier: tier,
        AIConfigurationID: configurationID,
        ExtractorName: params.ExtractorName,
        PersistEvaluationRun: false,
    });
}

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'RealDocsGoldCorpus.ts');
    for (let i = 0; i < MAX_REPO_SEARCH_DEPTH; i++) {
        if (existsSync(join(dir, sentinel))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

function resolveEvalOutputDir(repoRoot: string): string {
    const dir = process.env['CANON_LIVE_EVAL_OUTPUT_DIR']?.trim() || join(repoRoot, '.canon-eval-runs');
    mkdirSync(dir, { recursive: true });
    return dir;
}

function writeTimestampedEvalArtifact(repoRoot: string, prefix: string, payload: object): string {
    const outputDir = resolveEvalOutputDir(repoRoot);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = join(outputDir, `${prefix}-${stamp}.json`);
    writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    return outPath;
}

function selectGoldDocWithEdges(): RealPipelineGoldDocument {
    const preferred = REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.DocumentID === SINGLE_DOC_GOLD_ID);
    const selected = preferred ?? REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.Edges.length > 0);
    Assert(selected !== undefined && selected.Edges.length > 0, 'REAL_DOCS_GOLD_CORPUS must contain a gold document with >= 1 gold edge');
    return selected!;
}

/**
 * Asserts the configured gold-set micro concept and edge recall floors for the active extraction tier:
 *   - `'STRONG'` asserts `canon.eval.targetConceptRecall` (`0.70`) and `canon.eval.targetEdgeRecall` (`0.50`)
 *   - `'DRAFT'` asserts `canon.eval.draftTargetConceptRecall` (`0.40`) and `canon.eval.draftTargetEdgeRecall` (`0.28`)
 */
export function AssertGoldSetRecallFloors(params: {
    readonly Tier: ExtractionModelTier;
    readonly ConceptRecall: number;
    readonly EdgeRecall: number;
    readonly Targets: CanonEvalTargets;
    readonly ArtifactPath: string;
}): void {
    const { Tier: tier, ConceptRecall: conceptRecall, EdgeRecall: edgeRecall, Targets: targets, ArtifactPath: artifactPath } = params;
    const isStrong = tier === 'STRONG';
    const conceptFloor = isStrong ? targets.TargetConceptRecall : targets.DraftTargetConceptRecall;
    const edgeFloor = isStrong ? targets.TargetEdgeRecall : targets.DraftTargetEdgeRecall;
    const conceptSetting = isStrong ? 'canon.eval.targetConceptRecall' : 'canon.eval.draftTargetConceptRecall';
    const edgeSetting = isStrong ? 'canon.eval.targetEdgeRecall' : 'canon.eval.draftTargetEdgeRecall';

    Assert(
        conceptRecall >= conceptFloor,
        `STRONG_GOLD_SET_LIVE (${tier}) concept recall ${conceptRecall} is below configured ${tier} floor ${conceptFloor} (${conceptSetting}). Artifact: ${artifactPath}`,
    );
    Assert(
        edgeRecall >= edgeFloor,
        `STRONG_GOLD_SET_LIVE (${tier}) edge recall ${edgeRecall} is below configured ${tier} floor ${edgeFloor} (${edgeSetting}). Artifact: ${artifactPath}`,
    );
}

async function checkStrongGoldSetLiveExtraction(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const tier = ResolveLiveEvalTier();
    const resolvedTier = await ResolveExtractionTierConfig(tier, ctx.User, ctx.Provider);
    const targets = await ResolveCanonEvalTargets(ctx.User, ctx.Provider);

    const extracted = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
        RepoRoot: repoRoot,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        ModelTier: tier,
        AIConfigurationID: resolvedTier.ConfigurationID,
        ExtractorName: `IT202-${tier}-GoldSet-${resolvedTier.PrimaryBinding.ModelName}`,
    });

    cacheCorpusExtraction(ctx, resolvedTier.ConfigurationID, extracted);

    AssertEqual(
        extracted.Documents.length,
        REAL_DOCS_GOLD_CORPUS.Documents.length,
        'STRONG_GOLD_SET_LIVE must process all 10 gold-set documents',
    );
    let totalConcepts = 0;
    let totalEdges = 0;
    for (const doc of extracted.Documents) {
        AssertEqual(
            doc.GraphStageStatus,
            'Complete',
            `Live ${tier} GraphStage status for '${doc.DocumentID}' (msg: ${doc.GraphStageMessage ?? 'none'})`,
        );
        Assert((doc.ModelCallCount ?? 0) > 0, `Live ${tier} run for '${doc.DocumentID}' must invoke the configured model`);
        totalConcepts += doc.Concepts.length;
        totalEdges += doc.Edges.length;
    }
    Assert(totalConcepts > 0, `Live ${tier} extraction across 10 gold-set docs must yield at least one concept`);
    Assert(totalEdges > 0, `Live ${tier} extraction across 10 gold-set docs must yield at least one edge`);

    const report = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted, {
        ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
    });
    const spend = AggregateCorpusSpendTelemetry(extracted.Documents);

    // Slice 3 / A68: RunRealPipelineExtraction MUST persist one evaluation run whose config columns
    // are non-null, whose totals equal the sum over its MJ: AI Prompt Runs rows, and whose Details
    // lists every prompt run ID.
    Assert(
        extracted.PersistedEvaluation != null && Boolean(extracted.PersistedEvaluation.EvaluationRunID),
        'STRONG_GOLD_SET_LIVE (Slice 3 / A68): RunRealPipelineExtraction must persist an MJ: Graph Extraction Evaluation Runs row',
    );
    const persistedEval = extracted.PersistedEvaluation!;
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const savedRunRes = await rv.RunView<MJGraphExtractionEvaluationRunEntity>(
        {
            EntityName: 'MJ: Graph Extraction Evaluation Runs',
            ExtraFilter: `[ID] = '${EscapeSQLString(persistedEval.EvaluationRunID)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(
        savedRunRes.Success && savedRunRes.Results.length === 1,
        `STRONG_GOLD_SET_LIVE (Slice 3 / A68): persisted evaluation run '${persistedEval.EvaluationRunID}' must be readable from MJ: Graph Extraction Evaluation Runs`,
    );
    const savedRun = savedRunRes.Results[0];
    const expectedPromptHash = await ComputeActiveDbPromptHash(resolvedTier.PromptID, ctx.User, ctx.Provider);
    Assert(
        savedRun.PromptID != null && UUIDsEqual(savedRun.PromptID, resolvedTier.PromptID),
        `STRONG_GOLD_SET_LIVE (A68): PromptID must be non-null and match '${resolvedTier.PromptID}', got '${String(savedRun.PromptID)}'`,
    );
    Assert(
        savedRun.AIConfigurationID != null && UUIDsEqual(savedRun.AIConfigurationID, resolvedTier.ConfigurationID),
        `STRONG_GOLD_SET_LIVE (A68): AIConfigurationID must be non-null and match '${resolvedTier.ConfigurationID}', got '${String(savedRun.AIConfigurationID)}'`,
    );
    Assert(
        savedRun.EffortLevel != null && savedRun.EffortLevel === resolvedTier.PrimaryBinding.EffortLevel,
        `STRONG_GOLD_SET_LIVE (A68): EffortLevel must be non-null and match ${String(resolvedTier.PrimaryBinding.EffortLevel)}, got ${String(savedRun.EffortLevel)}`,
    );
    AssertEqual(savedRun.PromptHash, expectedPromptHash, 'STRONG_GOLD_SET_LIVE (A68): PromptHash must match active DB template SHA-256');

    const detailsObj = typeof savedRun.Details === 'string' ? (JSON.parse(savedRun.Details) as { promptRunIds?: unknown }) : {};
    const detailPromptRunIds = Array.isArray(detailsObj.promptRunIds)
        ? detailsObj.promptRunIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];
    const expectedPromptRunIds = new UUIDSet([
        ...spend.PromptRunIDs,
        ...(extracted.RawModelOutputs ?? []).flatMap((d) =>
            d.Sections.map((s) => s.PromptRunID).filter((id): id is string => Boolean(id)),
        ),
    ]);
    const detailPromptRunIdSet = new UUIDSet(detailPromptRunIds);
    Assert(detailPromptRunIds.length > 0, 'STRONG_GOLD_SET_LIVE (A68): Details.promptRunIds must be non-empty');
    for (const id of expectedPromptRunIds) {
        Assert(
            detailPromptRunIdSet.Has(id),
            `STRONG_GOLD_SET_LIVE (A68): Details.promptRunIds is missing prompt run ID '${id}'`,
        );
    }
    const dbTotals = await LoadAndComputeExtractionEvalTotals(detailPromptRunIds, ctx.User, ctx.Provider);
    AssertEqual(savedRun.ModelCallCount, dbTotals.ModelCallCount, 'STRONG_GOLD_SET_LIVE (A68): ModelCallCount must equal count of MJ: AI Prompt Runs');
    AssertEqual(Boolean(savedRun.CostUnknown), dbTotals.CostUnknown, 'STRONG_GOLD_SET_LIVE (A68): CostUnknown must match MJ: AI Prompt Runs');
    if (dbTotals.CostUnknown) {
        AssertEqual(savedRun.TotalCostUSD ?? null, null, 'STRONG_GOLD_SET_LIVE (A2/A68): TotalCostUSD must be null when CostUnknown is true');
    } else {
        Assert(savedRun.TotalCostUSD != null, 'STRONG_GOLD_SET_LIVE (A68): TotalCostUSD must be non-null when CostUnknown is false');
        const savedCost = typeof savedRun.TotalCostUSD === 'number' ? savedRun.TotalCostUSD : Number(savedRun.TotalCostUSD);
        Assert(
            Math.abs(savedCost - (dbTotals.TotalCostUSD ?? 0)) <= 1e-5,
            `STRONG_GOLD_SET_LIVE (A68): saved TotalCostUSD (${savedCost}) must equal sum over MJ: AI Prompt Runs (${dbTotals.TotalCostUSD})`,
        );
    }

    const artifactPrefix = tier === 'STRONG' ? 'strong-gold-set-live' : 'draft-gold-set-live';
    const artifactPath = writeTimestampedEvalArtifact(repoRoot, artifactPrefix, {
        RecordedAtIso: new Date().toISOString(),
        Tier: tier,
        ConfigurationName: resolvedTier.ConfigurationName,
        ConfigurationID: resolvedTier.ConfigurationID,
        PrimaryModelName: resolvedTier.PrimaryBinding.ModelName,
        PrimaryVendorName: resolvedTier.PrimaryBinding.VendorName,
        EffortLevel: resolvedTier.PrimaryBinding.EffortLevel,
        Targets: targets,
        SpendTelemetry: spend,
        ScoreReport: report,
        PredictedDocuments: extracted.Documents,
        RawModelOutputs: extracted.RawModelOutputs ?? [],
    });

    const activeConceptFloor = tier === 'STRONG' ? targets.TargetConceptRecall : targets.DraftTargetConceptRecall;
    const activeEdgeFloor = tier === 'STRONG' ? targets.TargetEdgeRecall : targets.DraftTargetEdgeRecall;

    LogStatus(
        `[IT202 STRONG_GOLD_SET_LIVE] Tier=${tier} Model=${resolvedTier.PrimaryBinding.ModelName} ` +
            `Calls=${spend.ModelCallCount} CostUSD=${spend.TotalCostUSD} ` +
            `Concepts=${totalConcepts} Edges=${totalEdges} ` +
            `ConceptRecall=${report.MicroConceptMetrics.Recall} (${tier.toLowerCase()}Floor>=${activeConceptFloor}, strongRef>=${targets.TargetConceptRecall}) ` +
            `EdgeRecall=${report.MicroEdgeMetrics.Recall} (${tier.toLowerCase()}Floor>=${activeEdgeFloor}, strongRef>=${targets.TargetEdgeRecall}) ` +
            `Artifact=${artifactPath}`,
    );

    AssertGoldSetRecallFloors({
        Tier: tier,
        ConceptRecall: report.MicroConceptMetrics.Recall,
        EdgeRecall: report.MicroEdgeMetrics.Recall,
        Targets: targets,
        ArtifactPath: artifactPath,
    });
}

async function checkDraftLiveReportingNonGating(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const resolvedDraft = await ResolveExtractionTierConfig('DRAFT', ctx.User, ctx.Provider);
    const goldDoc = selectGoldDocWithEdges();

    const singleDocCorpus: RealPipelineGoldCorpus = {
        ...REAL_DOCS_GOLD_CORPUS,
        Documents: [goldDoc],
    };
    const extracted = await resolveCachedDocOrRunExtraction({
        Ctx: ctx,
        RepoRoot: repoRoot,
        GoldDoc: goldDoc,
        Tier: 'DRAFT',
        ConfigurationID: resolvedDraft.ConfigurationID,
        ExtractorName: `IT202-DRAFT-Report-${resolvedDraft.PrimaryBinding.ModelName}`,
        LogReuseLabel: 'DRAFT_REPORTING_LIVE',
    });

    AssertEqual(extracted.Documents.length, 1, 'Live DRAFT reporting must execute 1 gold document');
    const doc = extracted.Documents[0];
    AssertEqual(doc.GraphStageStatus, 'Complete', `Live DRAFT GraphStage status (msg: ${doc.GraphStageMessage ?? 'none'})`);
    Assert((doc.ModelCallCount ?? 0) > 0, 'Live DRAFT reporting must actually invoke the configured model');

    const report = ScoreGoldSetExtraction(singleDocCorpus, extracted, {
        ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
    });
    const artifactPath = writeTimestampedEvalArtifact(repoRoot, 'draft-reporting-live', {
        RecordedAtIso: new Date().toISOString(),
        Tier: 'DRAFT',
        DocumentID: goldDoc.DocumentID,
        GoldConceptCount: goldDoc.Concepts.length,
        GoldEdgeCount: goldDoc.Edges.length,
        ConfigurationName: resolvedDraft.ConfigurationName,
        PrimaryModelName: resolvedDraft.PrimaryBinding.ModelName,
        ScoreReport: report,
        PredictedDocuments: extracted.Documents,
        RawModelOutputs: extracted.RawModelOutputs ?? [],
    });

    // D59: Draft tier is strictly reporting-only (non-gating on quality threshold).
    LogStatus(
        `[IT202 DRAFT Reporting Only — Non-Gating] Doc=${goldDoc.DocumentID} ` +
            `Model=${resolvedDraft.PrimaryBinding.ModelName} ` +
            `Calls=${doc.ModelCallCount ?? 0} CostUSD=${doc.AccumulatedCostUSD ?? 0} ` +
            `Concepts=${doc.Concepts.length} Edges=${doc.Edges.length} ` +
            `ConceptRecall=${report.MicroConceptMetrics.Recall} EdgeRecall=${report.MicroEdgeMetrics.Recall} ` +
            `Artifact=${artifactPath}`,
    );
}

async function checkD49CrossVendorJudgeLive(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const tier = ResolveLiveEvalTier();
    const resolvedExtractor = await ResolveExtractionTierConfig(tier, ctx.User, ctx.Provider);
    const extractorVendorNames = resolvedExtractor.AllBindings.map((b) => b.VendorName);
    const resolvedJudge = await ResolveExtractionJudgeConfig(undefined, ctx.User, ctx.Provider, undefined, extractorVendorNames);
    const targets = await ResolveCanonEvalTargets(ctx.User, ctx.Provider);

    AssertAllJudgeBindingsDistinctFromExtractor(extractorVendorNames, resolvedJudge.AllBindings);

    const goldDoc = selectGoldDocWithEdges();
    const singleDocCorpus: RealPipelineGoldCorpus = {
        ...REAL_DOCS_GOLD_CORPUS,
        Documents: [goldDoc],
    };
    const extracted = await resolveCachedDocOrRunExtraction({
        Ctx: ctx,
        RepoRoot: repoRoot,
        GoldDoc: goldDoc,
        Tier: tier,
        ConfigurationID: resolvedExtractor.ConfigurationID,
        ExtractorName: `IT202-${tier}-ForJudge-${resolvedExtractor.PrimaryBinding.ModelName}`,
        LogReuseLabel: 'JUDGE_LIVE',
    });

    const extractedDoc = extracted.Documents[0];
    AssertEqual(extractedDoc.GraphStageStatus, 'Complete', `${tier} extraction for D49 judge must complete cleanly`);
    Assert(extractedDoc.Concepts.length >= 1, `Live gold-doc ${tier} extraction must yield at least one concept for D49 judging`);

    const judged = await EvaluateExtractionPrecisionWithJudge(singleDocCorpus, extracted.Documents, {
        RepoRoot: repoRoot,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        ExtractorTier: tier,
        ExtractorModelName: resolvedExtractor.PrimaryBinding.ModelName,
        ExtractorVendorNames: extractorVendorNames,
        MaxConceptsPerDocument: JUDGE_LIVE_MAX_CONCEPTS,
        MaxEdgesPerDocument: JUDGE_LIVE_MAX_EDGES,
    });
    VerifyJudgedPrecisionSnapshot(judged);

    const artifactPath = writeTimestampedEvalArtifact(repoRoot, 'judge-live', {
        RecordedAtIso: new Date().toISOString(),
        DocumentID: goldDoc.DocumentID,
        Targets: targets,
        JudgedSnapshot: judged,
        PredictedDocuments: extracted.Documents,
        RawModelOutputs: extracted.RawModelOutputs ?? [],
    });

    LogStatus(
        `[IT202 JUDGE_LIVE Telemetry — Non-Gating 10-Item Sample] Doc=${goldDoc.DocumentID} ` +
            `Judge=${judged.JudgeModelName} (${judged.JudgeVendorName}) ` +
            `Evaluated=${judged.TotalEvaluatedCount} Supported=${judged.SupportedCount} ` +
            `JudgedPrecision=${judged.JudgedPrecision} ` +
            `ConceptPrecision=${String(judged.ConceptJudgedPrecision ?? 'n/a')} (${judged.ConceptSupportedCount}/${judged.ConceptJudgedCount ?? judged.ConceptEvaluatedCount}) ` +
            `EdgePrecision=${String(judged.EdgeJudgedPrecision ?? 'n/a')} (${judged.EdgeSupportedCount}/${judged.EdgeJudgedCount ?? judged.EdgeEvaluatedCount}) ` +
            `HumanAuditStatus=${judged.HumanAuditStatus ?? 'pending'} ` +
            `ReferenceTarget=${targets.TargetJudgedPrecision} ` +
            `CostUSD=${judged.TotalJudgeCostUSD} Artifact=${artifactPath}`,
    );

    // Per D50 / Finding 128, a 10-item single-doc sample is telemetry-only: assert valid execution,
    // verdict structure, and cross-vendor distinctness without gating on the 10-item precision floor.
    Assert(judged.TotalEvaluatedCount >= 1, 'D49 judge must evaluate at least one live extracted item');
    Assert(judged.PromptRunIDs.length >= 1, 'D49 judge must create real MJ: AI Prompt Runs telemetry');
    AssertEqual(judged.HumanAuditStatus, 'pending', 'Fresh D49 judge run must record HumanAuditStatus as pending');
    Assert(judged.HumanAuditSampleIndices.length >= 1, 'D49 judge must emit 20% human spot-audit sample indices');
    Assert(
        Number.isFinite(judged.JudgedPrecision) && judged.JudgedPrecision >= 0 && judged.JudgedPrecision <= 1,
        `D49 judge must report finite JudgedPrecision in [0, 1], got ${judged.JudgedPrecision}`,
    );
}

export const CanonWave1bExtractionLiveChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.STRONG_GOLD_SET_LIVE`,
        Name: 'STRONG_GOLD_SET_LIVE: Live gold-set extraction over all 10 guides asserts configured recall floors (DRAFT default via draftTarget*; STRONG opt-in via target*)',
        RequiresLiveModel: true,
        Fn: checkStrongGoldSetLiveExtraction,
    },
    {
        Id: `${BUNDLE}.DRAFT_REPORTING_LIVE`,
        Name: 'DRAFT_REPORTING_LIVE: Live DRAFT tier extraction on a real gold guide with gold edges logs non-gating D59 telemetry',
        RequiresLiveModel: true,
        Fn: checkDraftLiveReportingNonGating,
    },
    {
        Id: `${BUNDLE}.JUDGE_LIVE`,
        Name: 'JUDGE_LIVE: Live D49 cross-vendor extraction judge verifies execution, verdict integrity, and vendor distinctness on a 10-item sample and reports precision telemetry',
        RequiresLiveModel: true,
        Fn: checkD49CrossVendorJudgeLive,
    },
];

for (const check of CanonWave1bExtractionLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
