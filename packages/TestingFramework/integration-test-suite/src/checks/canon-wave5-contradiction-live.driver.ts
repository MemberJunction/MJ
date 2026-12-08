/**
 * @fileoverview Committed live-model driver for Slice 5.6 Contradiction Sweep verification
 * (Finding 605 / Finding 1216 / D37 / D63) over the exact Slice 4.4 CWRS invented-document corpus
 * (`packages/TestingFramework/integration-test-suite/fixtures/canon-wave4-eval/`).
 *
 * Protocol (strictly un-gamed per Finding 1216):
 *   1. Loads all 7 committed Slice 4.4 CWRS documents (4 public + 3 fictional org docs containing
 *      the 2 planted contradictions between BP-2026-01 and SOP-404).
 *   2. Runs the real 4-stage Content Pipeline (`SegmentStage -> TagStage -> EmbedStage -> GraphStage`,
 *      `ConceptTaxonomyMode: 'propose-only'`, `Canon Extraction Draft` default per 7 Dec ruling with
 *      `CANON_CONTRADICTION_SWEEP_TIER=strong` opt-in for `Canon Extraction Strong`) into
 *      a fresh Canon graph backed by the real Canon vector index (`CanonEmbeddingConfigResolver`).
 *   3. Approves ALL extracted concepts verbatim **without editing any concept text or metadata**.
 *   4. Indexes all Approved concepts (`EnsureCanonConceptsIndexedForGraph`) and runs the real
 *      production {@link RunCanonContradictionSweep} with default Knowledge Hub settings (`TopK=8`,
 *      `MinSimilarity=0.40`, `OverfetchFactor=2`, `MaxCostUSD=2.00` — zero caller overrides).
 *   5. Reports exact honest counts (concepts approved without editing, all pairs vs judged pairs
 *      proving vector narrowing, low-similarity hits dropped, planted contradictions found by
 *      extraction vs found by post-approval sweep, spend, audit log ID) and tears down cleanly.
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    CompositeKey,
    type IMetadataProvider,
    LogStatus,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { VectorDBBase } from '@memberjunction/ai-vectordb';
import { STRUCTURAL_TEXT_SEGMENTER_KEY } from '@memberjunction/ai-segmentation';
import {
    ApplicationSettingEngine,
    GraphEngine,
    KnowledgeHubMetadataEngine,
    LoadGraphEdgeProviders,
    type MJApplicationSettingEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJContentItemChunkEntity,
    type MJContentItemEntity,
    type MJContentSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJVectorDatabaseEntity,
    type MJVectorIndexEntity,
} from '@memberjunction/core-entities';
import {
    type ResolvedGraphOverlayConfig,
    WorkingRecord,
    WorkingRecordIdentity,
    type StageContext,
} from '@memberjunction/content-pipeline-base';
import {
    BuildCanonicalConceptPairKey,
    CANON_GRAPH_SETTING_KEYS,
    CanonEmbeddingConfigResolver,
    ComputeContradictionConceptFingerprint,
    CreateGraphExtractionCostTracker,
    DEFAULT_GRAPH_DOC_CONCURRENCY,
    DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
    EmbedStage,
    EnsureCanonConceptsIndexedForGraph,
    EntityGraphOverlayStore,
    FAILOVER_UNKEYED_VENDOR_COST_POLICY,
    GRAPH_STAGE,
    GraphStage,
    IsCanonEmbeddingConfigResolved,
    MAX_GRAPH_DOC_CONCURRENCY,
    ManagedPromptConceptSynthesizer,
    ResolveCanonBoundedIntSetting,
    RunCanonContradictionSweep,
    RunWithBoundedConcurrency,
    SegmentStage,
    TagStage,
    type CanonContradictionStoppingDiagnostic,
    type CanonContradictionSweepResult,
    type ConceptJudgeVisibleFields,
    type GraphStageConceptDropReasons,
    type GraphStageExecutionSummary,
} from '@memberjunction/content-pipeline';
import { MJGlobal, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { NormalizeContradictionConceptSynonyms } from '@memberjunction/core-entities';

/** Per-document GraphStage extraction cost cap recorded in the live report (D38 / Finding 1241). */
export const EXTRACTION_MAX_COST_PER_DOC_USD = 1.0;

/**
 * Slice 4.4 / Slice 5.6 intent (D37, D63, Findings 605 & 1216): CWRS ("Wildlife Rescue Sanctuary")
 * is a self-contained, fictional 7-document conservation policy corpus with zero MemberJunction schema
 * entities, views, or queries. Matches the original Slice 4.4 CWRS driver (`run-slice44-answer-eval.mjs`,
 * lines 626 & 780) by setting `GroundingMode: 'none'` so extraction isolates domain concepts/edges and
 * Slice 5.6 verifies un-gamed approval + vector-neighbor contradiction sweep across that extracted graph
 * (previously `'concepts-only'` was an unsupported string that silently fell back to `'full-canon'`).
 */
export const SLICE44_CONTRADICTION_GROUNDING_MODE: ResolvedGraphOverlayConfig['GroundingMode'] = 'none';

/** Committed Slice 4.4 CWRS corpus manifest (4 public reference + 3 fictional org documents). */
export const SLICE44_CWRS_CORPUS_FILES: ReadonlyArray<{
    readonly FileName: string;
    readonly Kind: 'public-reference' | 'fictional-org';
    readonly AuthorityTier: string;
}> = [
    { FileName: 'public-snow-leopard.md', Kind: 'public-reference', AuthorityTier: 'Reference' },
    { FileName: 'public-sea-otter.md', Kind: 'public-reference', AuthorityTier: 'Reference' },
    { FileName: 'public-monarch-butterfly.md', Kind: 'public-reference', AuthorityTier: 'Reference' },
    { FileName: 'public-giant-pacific-octopus.md', Kind: 'public-reference', AuthorityTier: 'Reference' },
    { FileName: 'org-policy-cwrs-intake-and-release.md', Kind: 'fictional-org', AuthorityTier: 'Board Policy' },
    { FileName: 'org-sop-marine-mammal-rehab.md', Kind: 'fictional-org', AuthorityTier: 'Executive SOP' },
    { FileName: 'org-decisions-2026-q1-field-notes.md', Kind: 'fictional-org', AuthorityTier: 'Department Practice' },
];

/** The two planted contradictions in the Slice 4.4 CWRS corpus (`BP-2026-01` vs `SOP-404`). */
export const SLICE44_PLANTED_CONTRADICTIONS: ReadonlyArray<{
    readonly ID: string;
    readonly Label: string;
    readonly PolicyClause: string;
    readonly ConflictClause: string;
    readonly SideANamePattern: RegExp;
    readonly SideAClausePatterns: readonly RegExp[];
    readonly SideBNamePattern: RegExp;
    readonly SideBClausePatterns: readonly RegExp[];
}> = [
    {
        ID: 'sea-otter-quarantine-release',
        Label: 'Sea Otter Quarantine & Release Sign-Off (BP-2026-01 §1.1-1.2 vs SOP-404 §4.2)',
        PolicyClause: '21-day mandatory quarantine and dual veterinary + CCO sign-off',
        ConflictClause: '14-day accelerated release with single shift-lead sign-off',
        SideANamePattern: /\b(?:quarantine|dual\b.*\bsign[- ]?off|release\b.*\b(?:sign[- ]?off|protocol|policy|requirement)|21[- ]day|bp-2026-01)\b/i,
        SideAClausePatterns: [
            /\b21[- ]day\b/i,
            /\bmandatory\s+quarantine\b/i,
            /\bdual\s+(?:veterinary\s+)?sign[- ]?off\b/i,
        ],
        SideBNamePattern: /\b(?:14[- ]day|accelerated\b.*\brelease|single\s+shift[- ]?lead|shift[- ]?lead\b.*\bsign[- ]?off|sop-404)\b/i,
        SideBClausePatterns: [
            /\b14[- ]day\b/i,
            /\baccelerated\b[\s\S]{0,40}\brelease\b/i,
            /\bsingle\s+shift[- ]?lead\b/i,
        ],
    },
    {
        ID: 'shift-handoff-log-retention',
        Label: 'Daily Shift-Handoff Log Retention (BP-2026-01 §5.1 vs SOP-404 §6.1)',
        PolicyClause: '365-day minimum compliance archive retention',
        ConflictClause: '90-day automatic floor-tablet purge',
        SideANamePattern: /\b(?:365[- ]day|compliance\s+archive|log\s+retention|shift[- ]?handoff\b.*\bretention|handoff\b.*\bretention|bp-2026-01)\b/i,
        SideAClausePatterns: [
            /\b365[- ]day\b/i,
            /\bcompliance\s+archive\b/i,
        ],
        SideBNamePattern: /\b(?:90[- ]day|tablet\s+purge|floor[- ]?tablet|automatic\b.*\bpurge|shift[- ]?handoff\b.*\bpurge|sop-404)\b/i,
        SideBClausePatterns: [
            /\b90[- ]day\b/i,
            /\bfloor[- ]?tablet\b[\s\S]{0,40}\bpurge\b/i,
            /\bautomatic(?:ally)?\b[\s\S]{0,30}\bpurge\b/i,
        ],
    },
];

export interface DocumentExtractionRecord {
    readonly FileName: string;
    readonly Kind: 'public-reference' | 'fictional-org';
    readonly AuthorityTier: string;
    readonly OutcomeStatus: string;
    readonly StopReason: 'Completed' | 'CostCap' | 'UnknownCost' | 'Retry' | 'Skipped' | 'Failed';
    readonly CostUSD: number;
    readonly StoppedAtCostCap: boolean;
    readonly RawExtractedConceptCount: number;
    readonly SynthesizedConceptCount: number;
    readonly PersistedNewConceptCount: number;
    readonly MatchedExistingConceptCount: number;
    readonly DroppedConceptCount: number;
    readonly DropReasons: GraphStageConceptDropReasons;
    readonly OutcomeMessage: string;
    readonly DurationMs: number;
}

export interface PreSweepContradictionEdgeRecord {
    readonly EdgeID: string;
    readonly Status: MJGraphEdgeEntity['Status'];
    readonly SourceEntityID: string;
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly SourceRecordLabel: string;
    readonly TargetEntityID: string;
    readonly TargetEntityName: string;
    readonly TargetRecordID: string;
    readonly TargetRecordLabel: string;
    readonly PairKey: string;
    readonly SkippedBySweepAsExisting: boolean;
    readonly Description: string | null;
}

export interface PlantedContradictionEvaluation {
    readonly ID: string;
    readonly Label: string;
    readonly DetectedByExtraction: boolean;
    readonly MatchedExtractionEdgeIDs: readonly string[];
    readonly MatchedExtractionPairs: readonly string[];
    readonly DetectedByPostApprovalSweep: boolean;
    readonly MatchedSweepEdgeID: string | null;
    readonly MatchedSweepPair: string | null;
    readonly MatchedSweepSimilarity: number | null;
}

/** One sequential `$2.00` default-cap contradiction sweep pass over an unchanging graph (Decision Q5 / Finding 1339). */
export interface SweepCoveragePassRecord {
    readonly PassNumber: number;
    readonly SettingsUsed: CanonContradictionSweepResult['SettingsUsed'];
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedUnchangedVerdictPairs: number;
    readonly NewVerdictsPersistedCount: number;
    readonly UpdatedVerdictsCount: number;
    readonly TotalOverlappingNeighborPairs: number;
    readonly CoveredNeighborPairsCount: number;
    readonly UncoveredNeighborPairsCount: number;
    readonly NeighborPairCoverageRatio: number;
    /** Exact key-set intersection between this pass's `EvaluatedPairKeys` and prior cumulative covered keys (Finding 1346). */
    readonly RejudgedPriorCoveredPairsCount: number;
    readonly ContradictionsFound: number;
    readonly MalformedReplyCount: number;
    readonly FailedPairCount: number;
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepResult['StopReason'];
    readonly StoppingDiagnostic: CanonContradictionSweepResult['StoppingDiagnostic'];
    readonly DurationMs: number;
    readonly RunAuditLogID: string | null;
}

export interface UnchangedSecondSweepRecord {
    readonly SettingsUsed: CanonContradictionSweepResult['SettingsUsed'];
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedUnchangedVerdictPairs: number;
    readonly NewVerdictsPersistedCount: number;
    readonly TotalOverlappingNeighborPairs: number;
    readonly CoveredNeighborPairsCount: number;
    readonly UncoveredNeighborPairsCount: number;
    readonly NeighborPairCoverageRatio: number;
    readonly RejudgedPriorCoveredPairsCount: number;
    readonly ContradictionsFound: number;
    readonly TotalCostUSD: number;
    readonly StopReason: CanonContradictionSweepResult['StopReason'];
    readonly StoppingDiagnostic: CanonContradictionStoppingDiagnostic | null;
    readonly DurationMs: number;
    readonly RunAuditLogID: string | null;
}

export interface Slice56LiveContradictionReport {
    readonly SchemaVersion: 'canon-wave5-slice56-contradiction-sweep-report/v4';
    readonly RecordedAtIso: string;
    readonly CorpusSource: string;
    readonly Tier?: 'DRAFT' | 'STRONG';
    readonly AIConfigurationName: string;
    readonly EmbeddingModelName: string;
    readonly EmbeddingModelID: string;
    readonly DocumentsIngested: number;
    readonly PublicReferenceDocs: number;
    readonly FictionalOrgDocs: number;
    readonly ExtractionMaxCostPerDocUSD: number;
    readonly ExtractionTotalCostUSD: number;
    readonly ExtractionDurationMs: number;
    readonly CostCapPolicy: {
        readonly ExtractionCapUSDPerDoc: number;
        readonly ExtractionCheckTiming: 'BeforeEachSectionModelCall';
        readonly SweepCapUSDPerGraph: number;
        readonly SweepCheckTiming: 'BeforeEachJudgePairCall';
        readonly InFlightOvershootPossible: true;
        readonly Explanation: string;
    };
    readonly FailoverUnkeyedVendorCostPolicy: typeof FAILOVER_UNKEYED_VENDOR_COST_POLICY;
    readonly DocumentExtractions: readonly DocumentExtractionRecord[];
    readonly RawConceptsExtracted: number;
    readonly SynthesizedConceptsCount: number;
    readonly PersistedNewConceptsCount: number;
    readonly MatchedExistingConceptsCount: number;
    readonly DroppedConceptsCount: number;
    readonly DropReasons: GraphStageConceptDropReasons;
    readonly ConceptAccountingReconciles: boolean;
    readonly ConceptsPersistedInGraph: number;
    readonly ConceptsApprovedWithoutEditing: number;
    readonly ConceptsEditedBeforeSweep: number;
    readonly ExtractionContradictsEdgesProposed: number;
    readonly PreSweepContradictsEdges: readonly PreSweepContradictionEdgeRecord[];
    readonly SettingsUsed: CanonContradictionSweepResult['SettingsUsed'];
    readonly AllPairsCount: number;
    readonly CandidatePairsConsidered: number;
    readonly CandidatePairsEvaluated: number;
    /** Real vector narrowing ratio: `CandidatePairsConsidered / AllPairsCount` (Finding 1241 — never computed from CostCap-truncated `CandidatePairsEvaluated`). */
    readonly VectorNarrowingRatio: number;
    readonly HitsDroppedBySimilarityFloor: number;
    readonly SkippedExistingPairs: number;
    readonly SkippedExistingPairKeys: readonly string[];
    readonly SkippedUnchangedVerdictPairs: number;
    readonly SkippedUnchangedVerdictPairKeys: readonly string[];
    readonly SkippedNonOverlappingEffectiveDatePairs: number;
    readonly NewVerdictsPersistedCount: number;
    readonly UpdatedVerdictsCount: number;
    readonly TotalOverlappingNeighborPairs: number;
    readonly CoveredNeighborPairsCount: number;
    readonly UncoveredNeighborPairsCount: number;
    readonly NeighborPairCoverageRatio: number;
    readonly ContradictionsFoundBySweep: number;
    readonly MalformedReplyCount: number;
    readonly FailedPairCount: number;
    readonly TotalSweepCostUSD: number;
    readonly SweepCostCapOvershootUSD?: number;
    readonly SweepDurationMs: number;
    readonly StopReason: CanonContradictionSweepResult['StopReason'];
    readonly StoppedByCostCap: boolean;
    readonly StoppedByUnknownCost: boolean;
    readonly StoppingDiagnostic: CanonContradictionStoppingDiagnostic | null;
    readonly RunAuditLogID: string | null;
    readonly CoveragePassesCount: number;
    readonly CoveragePasses: readonly SweepCoveragePassRecord[];
    readonly UnchangedSecondSweep: UnchangedSecondSweepRecord;
    readonly PlantedContradictionsTotal: number;
    readonly PlantedDetectedBySweepCount: number;
    readonly PlantedDetectedByExtractionCount: number;
    readonly PlantedDetectedCombinedCount: number;
    /** Honest sweep-only plan target check: `true` iff the post-approval sweep itself detected all planted contradictions (Decision A70 / Finding 1241). */
    readonly SweepMeetsPlantedTarget: boolean;
    readonly PlantedEvaluations: readonly PlantedContradictionEvaluation[];
    readonly SweepMatches: ReadonlyArray<{
        readonly ConceptAID: string;
        readonly ConceptAName: string;
        readonly ConceptBID: string;
        readonly ConceptBName: string;
        readonly Similarity: number;
        readonly Confidence: number;
        readonly Reason: string;
        readonly EdgeID: string;
        readonly ProposalID: string;
        readonly ApprovalRequestID: string;
    }>;
    readonly DurationMs: number;
}

export interface RunSlice44ContradictionSweepLiveParams {
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly RepoRoot?: string;
}

export function LocateSlice44FixtureDir(explicitRepoRoot?: string): string {
    const candidates = [
        join('metadata-optional', 'canon-eval-demo', 'documents'),
        join('packages', 'TestingFramework', 'integration-test-suite', 'fixtures', 'canon-wave4-eval'),
    ];
    for (const subPath of candidates) {
        if (explicitRepoRoot && existsSync(join(explicitRepoRoot, subPath))) {
            return join(explicitRepoRoot, subPath);
        }
        let dir = process.cwd();
        for (let i = 0; i < 10; i++) {
            const candidate = join(dir, subPath);
            if (existsSync(candidate)) return candidate;
            dir = join(dir, '..');
        }
    }
    throw new Error(`Could not locate Slice 4.4 / D75 CWRS demonstration documents directory from ${process.cwd()}`);
}

/**
 * Checks whether the current runtime has both a live LLM key for `Canon Extraction Strong` and
 * either an already-configured Canon vector index or a writable `PgVectorDatabase` connection.
 */
export async function CheckSlice56LivePrerequisites(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Ready: boolean; readonly SkipReason: string | null }> {
    const hasGemini = Boolean(
        process.env['AI_VENDOR_API_KEY__GeminiLLM']?.trim() ||
        process.env['GEMINI_API_KEY']?.trim() ||
        process.env['GOOGLE_API_KEY']?.trim(),
    );
    const hasOpenAI = Boolean(process.env['AI_VENDOR_API_KEY__OpenAILLM']?.trim() || process.env['OPENAI_API_KEY']?.trim());
    const hasAnthropic = Boolean(process.env['AI_VENDOR_API_KEY__AnthropicLLM']?.trim() || process.env['ANTHROPIC_API_KEY']?.trim());
    if (!hasGemini && !hasOpenAI && !hasAnthropic) {
        return { Ready: false, SkipReason: 'No live LLM API key configured for Canon Extraction Strong.' };
    }
    const resolved = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
    if (IsCanonEmbeddingConfigResolved(resolved)) {
        return { Ready: true, SkipReason: null };
    }
    const hasPgVec = Boolean(process.env['AI_VENDOR_API_KEY__PgVectorDatabase']?.trim());
    const hasGeminiEmbed = Boolean(process.env['AI_VENDOR_API_KEY__GeminiEmbedding']?.trim());
    if (hasPgVec && hasGeminiEmbed) {
        return { Ready: true, SkipReason: null };
    }
    return {
        Ready: false,
        SkipReason: `Canon vector index not configured (${resolved.UserMessage}) and AI_VENDOR_API_KEY__PgVectorDatabase + AI_VENDOR_API_KEY__GeminiEmbedding not set.`,
    };
}

interface TemporaryPgVectorSetup {
    readonly VectorDBID: string;
    readonly VectorIndexID: string;
    readonly IndexName: string;
    readonly SettingEntity: MJApplicationSettingEntity;
    readonly OriginalSettingValue: string | null;
    readonly PgVec: VectorDBBase;
}

async function maybeProvisionTempPgVectorIndex(
    suffix: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<TemporaryPgVectorSetup | null> {
    const existing = await CanonEmbeddingConfigResolver.Resolve(contextUser, provider);
    if (IsCanonEmbeddingConfigResolved(existing)) return null;

    const connJson = process.env['AI_VENDOR_API_KEY__PgVectorDatabase']?.trim();
    if (!connJson) {
        throw new Error(`Canon vector index is not configured and AI_VENDOR_API_KEY__PgVectorDatabase is unset: ${existing.UserMessage}`);
    }
    const pgVec = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(VectorDBBase, 'PgVectorDatabase', connJson);
    if (!pgVec) {
        throw new Error('PgVectorDatabase driver is not registered in ClassFactory.');
    }
    const embedModel = AIEngine.Instance.Models.find((m) => (m.Name ?? '').toLowerCase() === 'gemini embedding 2');
    if (!embedModel) throw new Error("Embedding model 'Gemini Embedding 2' not found in MJ: AI Models.");
    const khApp = (provider.Applications ?? []).find((a) => (a.Name ?? '').toLowerCase() === 'knowledge hub');
    if (!khApp) throw new Error("Application 'Knowledge Hub' not found.");

    const indexName = `canon_it223_${suffix}`;
    const createRes = await pgVec.CreateIndex({ id: indexName, dimension: 768, metric: 'cosine' });
    if (!createRes.success) throw new Error(`PgVectorDatabase.CreateIndex failed: ${createRes.message}`);

    const vdb = await provider.GetEntityObject<MJVectorDatabaseEntity>('MJ: Vector Databases', contextUser);
    vdb.NewRecord();
    vdb.Name = `Canon IT223 PgVector ${suffix}`;
    vdb.ClassKey = 'PgVectorDatabase';
    vdb.Description = 'Isolated pgvector database for IT223 live contradiction sweep.';
    if (!(await vdb.Save())) throw new Error(`Failed saving MJ: Vector Databases: ${vdb.LatestResult?.CompleteMessage ?? ''}`);

    const vidx = await provider.GetEntityObject<MJVectorIndexEntity>('MJ: Vector Indexes', contextUser);
    vidx.NewRecord();
    vidx.Name = indexName;
    vidx.VectorDatabaseID = vdb.ID;
    vidx.EmbeddingModelID = embedModel.ID;
    vidx.Dimensions = 768;
    vidx.Description = 'Isolated 768-dim pgvector index for IT223 live contradiction sweep.';
    if (!(await vidx.Save())) throw new Error(`Failed saving MJ: Vector Indexes: ${vidx.LatestResult?.CompleteMessage ?? ''}`);

    const rv = RunView.FromMetadataProvider(provider);
    const settingRes = await rv.RunView<MJApplicationSettingEntity>(
        {
            EntityName: 'MJ: Application Settings',
            ExtraFilter: `ApplicationID = '${khApp.ID}' AND Name = 'canon.embedding.vectorIndexId'`,
            ResultType: 'entity_object',
        },
        contextUser,
    );
    const settingEntity = settingRes.Results?.[0];
    if (!settingEntity) throw new Error("Knowledge Hub 'canon.embedding.vectorIndexId' setting row not found.");
    const originalVal = settingEntity.Value;
    settingEntity.Value = vidx.ID;
    if (!(await settingEntity.Save())) throw new Error(`Failed updating canon.embedding.vectorIndexId: ${settingEntity.LatestResult?.CompleteMessage ?? ''}`);
    await ApplicationSettingEngine.Instance.Config(true, contextUser, provider);
    await AIEngine.Instance.Config(true, contextUser, provider);

    return {
        VectorDBID: vdb.ID,
        VectorIndexID: vidx.ID,
        IndexName: indexName,
        SettingEntity: settingEntity,
        OriginalSettingValue: originalVal,
        PgVec: pgVec,
    };
}

/**
 * Matches a concept pair strictly against the two opposing clauses of a planted CWRS contradiction
 * (Findings 1233 & 1241): requires word-boundary / phrase matches (never bare `'14'`, `'21'`, or
 * `'90'` substrings) AND requires each concept's own `Name` to identify the clause concept itself
 * (preventing bare role entities like `Attending Veterinarian` from crediting the planted pair).
 */
export function MatchesPlantedContradiction(
    conceptA: { readonly Name: string; readonly FullText: string },
    conceptB: { readonly Name: string; readonly FullText: string },
    planted: (typeof SLICE44_PLANTED_CONTRADICTIONS)[number],
): boolean {
    const matchesSideA = (c: { readonly Name: string; readonly FullText: string }): boolean =>
        planted.SideANamePattern.test(c.Name) &&
        planted.SideAClausePatterns.some((re) => re.test(c.FullText));
    const matchesSideB = (c: { readonly Name: string; readonly FullText: string }): boolean =>
        planted.SideBNamePattern.test(c.Name) &&
        planted.SideBClausePatterns.some((re) => re.test(c.FullText));

    const direct = matchesSideA(conceptA) && matchesSideB(conceptB) && !matchesSideB(conceptA) && !matchesSideA(conceptB);
    const swapped = matchesSideB(conceptA) && matchesSideA(conceptB) && !matchesSideA(conceptA) && !matchesSideB(conceptB);
    return direct || swapped;
}

interface Slice44CleanupTracker {
    GraphID: string | null;
    SourceID: string | null;
    readonly ItemIDs: string[];
    readonly AuditLogIDs: string[];
}

interface IngestCorpusResult {
    readonly Graph: MJGraphEntity;
    readonly SourceID: string;
    readonly ItemIDs: string[];
    readonly DocumentExtractions: readonly DocumentExtractionRecord[];
    readonly ExtractionDurationMs: number;
}

async function ingestSlice44CorpusIntoGraph(params: {
    readonly FixtureDir: string;
    readonly Suffix: string;
    readonly CanonGraphTypeID: string;
    readonly ExtractionConfigID: string;
    readonly ContentTypeID: string;
    readonly ContentSourceTypeID: string;
    readonly ContentFileTypeID: string;
    readonly Tracker: Slice44CleanupTracker;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<IngestCorpusResult> {
    const { User: user, Provider: provider } = params;
    const graph = await provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', user);
    graph.NewRecord();
    graph.Name = `CWRS Slice 4.4 Contradiction Sweep ${params.Suffix}`;
    graph.Description = 'Ephemeral Canon graph for IT223 live contradiction sweep over Slice 4.4 CWRS corpus.';
    graph.GraphTypeID = params.CanonGraphTypeID;
    graph.Status = 'Active';
    if (!(await graph.Save())) throw new Error(`Failed saving Canon graph: ${graph.LatestResult?.CompleteMessage ?? ''}`);
    params.Tracker.GraphID = graph.ID;
    await GraphEngine.Instance.Config(true, user, provider);

    const source = await provider.GetEntityObject<MJContentSourceEntity>('MJ: Content Sources', user);
    source.NewRecord();
    source.Name = `CWRS Slice 4.4 Corpus ${params.Suffix}`;
    source.URL = `https://cwrs-fictional.example/slice44/${params.Suffix}`;
    source.ContentTypeID = params.ContentTypeID;
    source.ContentSourceTypeID = params.ContentSourceTypeID;
    source.ContentFileTypeID = params.ContentFileTypeID;
    source.Configuration = JSON.stringify({
        GraphOverlay: {
            Enabled: true,
            GraphID: graph.ID,
            ConceptTaxonomyMode: 'propose-only',
            GroundingMode: SLICE44_CONTRADICTION_GROUNDING_MODE,
            AIConfigurationID: params.ExtractionConfigID,
        },
    });
    if (!(await source.Save())) throw new Error(`Failed saving Content Source: ${source.LatestResult?.CompleteMessage ?? ''}`);
    params.Tracker.SourceID = source.ID;
    await KnowledgeHubMetadataEngine.Instance.Config(true, user, provider);

    const extractionStartedAtMs = Date.now();
    const sharedPrepareEmbedStage = new EmbedStage();
    const preparedDocs: Array<{
        readonly DocSpec: (typeof SLICE44_CWRS_CORPUS_FILES)[number];
        readonly Record: WorkingRecord;
        readonly DocCostTracker: ReturnType<typeof CreateGraphExtractionCostTracker>;
        readonly StageContext: StageContext;
        readonly PreparedAtMs: number;
    }> = [];
    const createdItemIDs: string[] = [];
    const allChunkRecords: WorkingRecord[] = [];

    for (const docSpec of SLICE44_CWRS_CORPUS_FILES) {
        const docStartedAtMs = Date.now();
        const docCostTracker = CreateGraphExtractionCostTracker();
        const markdown = readFileSync(join(params.FixtureDir, docSpec.FileName), 'utf8');
        const titleLine = markdown.split('\n').find((l) => l.startsWith('# '))?.replace(/^#\s+/, '').trim() || docSpec.FileName;

        const item = await provider.GetEntityObject<MJContentItemEntity>('MJ: Content Items', user);
        item.NewRecord();
        item.Name = titleLine.slice(0, 250);
        item.URL = `${source.URL}/${docSpec.FileName}`;
        item.ContentSourceID = source.ID;
        item.ContentTypeID = params.ContentTypeID;
        item.ContentSourceTypeID = params.ContentSourceTypeID;
        item.ContentFileTypeID = params.ContentFileTypeID;
        item.Text = markdown;
        if (!(await item.Save())) throw new Error(`Failed saving Content Item '${docSpec.FileName}': ${item.LatestResult?.CompleteMessage ?? ''}`);
        createdItemIDs.push(item.ID);
        params.Tracker.ItemIDs.push(item.ID);

        const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', item.URL, item.ID));
        rec.Propose('Title', titleLine, 1.0, 'IT223Live');
        rec.Propose('Text', markdown, 1.0, 'IT223Live');
        rec.Propose('Decorator', titleLine, 1.0, 'IT223Live');
        rec.Propose('FileType', 'markdown', 1.0, 'IT223Live');
        rec.SetExtension('Pipeline', 'mimeType', 'text/markdown');
        rec.SetExtension('Pipeline', 'contentSourceID', source.ID);

        const stageContext: StageContext = {
            Provider: provider,
            ContextUser: user,
            Configuration: {
                SegmenterKey: STRUCTURAL_TEXT_SEGMENTER_KEY,
                ClassifierKey: DETERMINISTIC_MARKDOWN_KEYWORD_CLASSIFIER,
                GraphCostTracker: docCostTracker,
                GraphOverlay: {
                    Enabled: true,
                    GraphID: graph.ID,
                    ConceptTaxonomyMode: 'propose-only',
                    AuthorityTier: docSpec.AuthorityTier,
                    GroundingMode: SLICE44_CONTRADICTION_GROUNDING_MODE,
                    ConceptMatchThreshold: 0.82,
                    AIConfigurationID: params.ExtractionConfigID,
                    MaxCostPerRunUSD: EXTRACTION_MAX_COST_PER_DOC_USD,
                },
                GraphOverlayStore: new EntityGraphOverlayStore(),
                ModelExtractor: new ManagedPromptConceptSynthesizer(),
            },
            IsTest: false,
            Signal: new AbortController().signal,
            ReportProgress: () => undefined,
            Log: {
                Info: (m: string) => LogStatus(`[IT223][${docSpec.FileName}] ${m}`),
                Warning: (m: string) => LogStatus(`[IT223][${docSpec.FileName}] WARN: ${m}`),
                Error: (m: string) => LogStatus(`[IT223][${docSpec.FileName}] ERR: ${m}`),
            },
            ResolveAccess: async () => null,
        };

        const segOut = await new SegmentStage().Run(rec, stageContext);
        if (segOut.Status !== 'Complete') throw new Error(`SegmentStage failed on ${docSpec.FileName}: ${segOut.Message ?? segOut.Status}`);
        const tagOut = await new TagStage().Run(rec, stageContext);
        if (tagOut.Status !== 'Complete') throw new Error(`TagStage failed on ${docSpec.FileName}: ${tagOut.Message ?? tagOut.Status}`);

        for (let idx = 0; idx < rec.Children.length; idx++) {
            const child = rec.Children[idx];
            const chunk = await provider.GetEntityObject<MJContentItemChunkEntity>('MJ: Content Item Chunks', user);
            chunk.NewRecord();
            chunk.ContentItemID = item.ID;
            chunk.Sequence = idx;
            chunk.Text = String(child.Get('Text') ?? '');
            chunk.EmbeddingStatus = 'Pending';
            if (!(await chunk.Save())) throw new Error(`Failed saving chunk ${idx} of ${docSpec.FileName}: ${chunk.LatestResult?.CompleteMessage ?? ''}`);
            child.Identity.RecordID = chunk.ID;
            child.SetExtension('Pipeline', 'contentItemID', item.ID);
            const embRun = await sharedPrepareEmbedStage.Run(child, stageContext);
            if (embRun.Status !== 'Complete') throw new Error(`EmbedStage.Run failed on chunk ${idx} of ${docSpec.FileName}: ${embRun.Message ?? embRun.Status}`);
            allChunkRecords.push(child);
        }

        preparedDocs.push({
            DocSpec: docSpec,
            Record: rec,
            DocCostTracker: docCostTracker,
            StageContext: stageContext,
            PreparedAtMs: docStartedAtMs,
        });
    }

    // Batch-embed all corpus chunks across all 7 docs in one Finalize round-trip before concurrent GraphStage runs.
    const embFin = await sharedPrepareEmbedStage.Finalize(allChunkRecords, preparedDocs[0].StageContext);
    for (const fr of embFin) {
        if (fr.Outcome.Status !== 'Complete') {
            throw new Error(`EmbedStage.Finalize failed: ${fr.Outcome.Message ?? fr.Outcome.Status}`);
        }
    }

    // Execute GraphStage extraction with bounded worker concurrency (`canon.graph.docConcurrency`, default 7,
    // optional `CANON_CWRS_DOC_CONCURRENCY` env override) so larger corpora cannot burst vendor rate limits,
    // while `GraphStageSectionPersister` serializes per-graph DB commits and handles unique insert races.
    const rawEnvDocConcurrency = process.env['CANON_CWRS_DOC_CONCURRENCY']?.trim();
    const parsedEnvDocConcurrency = rawEnvDocConcurrency ? Number(rawEnvDocConcurrency) : NaN;
    const docConcurrency = await ResolveCanonBoundedIntSetting({
        Key: CANON_GRAPH_SETTING_KEYS.DocConcurrency,
        DefaultValue: DEFAULT_GRAPH_DOC_CONCURRENCY,
        Min: 1,
        Max: MAX_GRAPH_DOC_CONCURRENCY,
        ContextUser: user,
        Provider: provider,
        Override: Number.isFinite(parsedEnvDocConcurrency) && parsedEnvDocConcurrency >= 1 ? parsedEnvDocConcurrency : undefined,
    });
    const documentExtractions = new Array<DocumentExtractionRecord>(preparedDocs.length);
    await RunWithBoundedConcurrency(preparedDocs, docConcurrency, async (prep, idx): Promise<void> => {
        const graphOut = await new GraphStage().Run(prep.Record, prep.StageContext);
        const graphSummary = prep.Record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        const accounting = graphSummary?.ConceptAccounting ?? {
            RawExtractedCount: graphSummary?.SynthesizedResults.length ?? 0,
            SynthesizedCount: graphSummary?.SynthesizedResults.length ?? 0,
            PersistedNewCount: graphSummary?.PersistedConceptCount ?? 0,
            MatchedExistingCount: 0,
            DroppedCount: 0,
            DropReasons: {
                ExtractorValidationRejected: 0,
                StageValidationRejected: 0,
                PolicyNotWritten: 0,
                SameNameConflictDedup: 0,
                TaxonomyOrBudgetCap: 0,
                SectionOrMatcherFailed: 0,
            },
        };
        const docCostUSD = Number(prep.DocCostTracker.GetSpend(source.ID).toFixed(6));
        const isUnknownCost = Boolean(prep.DocCostTracker.IsCostUnknown?.(source.ID));
        const msg = graphOut.Message ?? graphOut.Status;
        const stoppedAtCostCap = /cost cap/i.test(msg) && !isUnknownCost;
        const stopReason: DocumentExtractionRecord['StopReason'] =
            isUnknownCost
                ? 'UnknownCost'
                : stoppedAtCostCap
                  ? 'CostCap'
                  : graphOut.Status === 'Complete'
                    ? 'Completed'
                    : graphOut.Status === 'Skipped'
                      ? 'Skipped'
                      : graphOut.Status === 'Failed'
                        ? 'Failed'
                        : 'Retry';
        if (graphOut.Status !== 'Complete' && !stoppedAtCostCap) {
            throw new Error(`GraphStage failed on ${prep.DocSpec.FileName}: ${msg}`);
        }
        documentExtractions[idx] = {
            FileName: prep.DocSpec.FileName,
            Kind: prep.DocSpec.Kind,
            AuthorityTier: prep.DocSpec.AuthorityTier,
            OutcomeStatus: graphOut.Status,
            StopReason: stopReason,
            CostUSD: docCostUSD,
            StoppedAtCostCap: stoppedAtCostCap,
            RawExtractedConceptCount: accounting.RawExtractedCount,
            SynthesizedConceptCount: accounting.SynthesizedCount,
            PersistedNewConceptCount: accounting.PersistedNewCount,
            MatchedExistingConceptCount: accounting.MatchedExistingCount,
            DroppedConceptCount: accounting.DroppedCount,
            DropReasons: accounting.DropReasons,
            OutcomeMessage: msg,
            DurationMs: Math.max(0, Date.now() - prep.PreparedAtMs),
        };
    });

    return {
        Graph: graph,
        SourceID: source.ID,
        ItemIDs: createdItemIDs,
        DocumentExtractions: documentExtractions,
        ExtractionDurationMs: Math.max(0, Date.now() - extractionStartedAtMs),
    };
}

function conceptEntityToJudgeFields(c: MJGraphConceptEntity): ConceptJudgeVisibleFields {
    return {
        ID: c.ID,
        Name: c.Name,
        ConceptType: c.ConceptType ?? '',
        Synonyms: NormalizeContradictionConceptSynonyms(c.Synonyms),
        Description: c.Description ?? null,
        Specification: c.Specification ?? null,
        AuthorityTier: c.AuthorityTier ?? null,
    };
}

/**
 * Safety ceiling on sequential `$2.00` default-cap passes while covering one graph so a misbehaving
 * cost estimate cannot spin indefinitely.
 */
const MAX_COVERAGE_PASSES_SAFETY_GUARD = 25;

interface CapturedSweepPass {
    readonly Result: CanonContradictionSweepResult;
    readonly DurationMs: number;
    readonly RejudgedPriorCoveredPairsCount: number;
}

function buildSlice56LiveReport(input: {
    readonly Tier: 'DRAFT' | 'STRONG';
    readonly AIConfigurationName: string;
    readonly EmbeddingModelName: string;
    readonly EmbeddingModelID: string;
    readonly DocumentExtractions: readonly DocumentExtractionRecord[];
    readonly ExtractionDurationMs: number;
    readonly ExtractedConcepts: readonly MJGraphConceptEntity[];
    readonly ApprovedWithoutEditing: number;
    readonly ConceptsEditedBeforeSweep: number;
    readonly PreSweepContradictsEdges: readonly MJGraphEdgeEntity[];
    readonly EntityNameByID: ReadonlyMap<string, string>;
    readonly ChunkLabelByID: ReadonlyMap<string, string>;
    readonly CoveragePasses: readonly CapturedSweepPass[];
    readonly SweepRes2: CanonContradictionSweepResult;
    readonly SweepDurationMs2: number;
    readonly Sweep2RejudgedCount: number;
    readonly StartedAtMs: number;
}): Slice56LiveContradictionReport {
    if (input.CoveragePasses.length === 0) {
        throw new Error('buildSlice56LiveReport requires at least one completed sweep pass.');
    }
    const firstPass = input.CoveragePasses[0].Result;
    const finalPass = input.CoveragePasses[input.CoveragePasses.length - 1].Result;
    const conceptById = new Map<string, MJGraphConceptEntity>(input.ExtractedConcepts.map((c) => [NormalizeUUID(c.ID), c]));
    const skippedKeySet = new Set<string>(firstPass.SkippedExistingPairKeys);

    const resolveTargetLabel = (entityName: string, recordID: string): string => {
        if (!recordID) return '';
        const norm = NormalizeUUID(recordID);
        if (entityName === 'MJ: Graph Concepts') {
            return conceptById.get(norm)?.Name ?? recordID;
        }
        if (entityName === 'MJ: Content Item Chunks') {
            return input.ChunkLabelByID.get(norm) ?? recordID;
        }
        return conceptById.get(norm)?.Name ?? input.ChunkLabelByID.get(norm) ?? recordID;
    };

    const preSweepEdges: PreSweepContradictionEdgeRecord[] = input.PreSweepContradictsEdges.map((e) => {
        const srcEntityId = e.SourceEntityID ?? '';
        const tgtEntityId = e.TargetEntityID ?? '';
        const srcEntityName = input.EntityNameByID.get(NormalizeUUID(srcEntityId)) ?? srcEntityId;
        const tgtEntityName = input.EntityNameByID.get(NormalizeUUID(tgtEntityId)) ?? tgtEntityId;
        const srcId = e.SourceRecordID ?? '';
        const tgtId = e.TargetRecordID ?? '';
        const pairKey = srcId && tgtId ? BuildCanonicalConceptPairKey(srcId, tgtId) : '';
        return {
            EdgeID: e.ID,
            Status: e.Status,
            SourceEntityID: srcEntityId,
            SourceEntityName: srcEntityName,
            SourceRecordID: srcId,
            SourceRecordLabel: resolveTargetLabel(srcEntityName, srcId),
            TargetEntityID: tgtEntityId,
            TargetEntityName: tgtEntityName,
            TargetRecordID: tgtId,
            TargetRecordLabel: resolveTargetLabel(tgtEntityName, tgtId),
            PairKey: pairKey,
            SkippedBySweepAsExisting: pairKey.length > 0 && skippedKeySet.has(pairKey),
            Description: e.Description ?? null,
        };
    });

    const allMatches = input.CoveragePasses.flatMap((p) => p.Result.Matches);
    const sweepMatches = allMatches.map((m) => ({
        ConceptAID: m.ConceptAID,
        ConceptAName: conceptById.get(NormalizeUUID(m.ConceptAID))?.Name ?? m.ConceptAID,
        ConceptBID: m.ConceptBID,
        ConceptBName: conceptById.get(NormalizeUUID(m.ConceptBID))?.Name ?? m.ConceptBID,
        Similarity: m.Similarity,
        Confidence: m.Confidence,
        Reason: m.Reason,
        EdgeID: m.EdgeID,
        ProposalID: m.ProposalID,
        ApprovalRequestID: m.ApprovalRequestID,
    }));

    const conceptView = (id: string | null | undefined): { readonly Name: string; readonly FullText: string } => {
        if (!id) return { Name: '', FullText: '' };
        const c = conceptById.get(NormalizeUUID(id));
        if (!c) return { Name: '', FullText: '' };
        return {
            Name: c.Name ?? '',
            FullText: `${c.Name ?? ''} ${c.Description ?? ''} ${c.Specification ?? ''}`,
        };
    };

    const plantedEvaluations: PlantedContradictionEvaluation[] = SLICE44_PLANTED_CONTRADICTIONS.map((planted) => {
        const conceptOnlyEdges = preSweepEdges.filter(
            (e) => e.SourceEntityName === 'MJ: Graph Concepts' && e.TargetEntityName === 'MJ: Graph Concepts',
        );
        const matchingExtEdges = conceptOnlyEdges.filter((e) =>
            MatchesPlantedContradiction(conceptView(e.SourceRecordID), conceptView(e.TargetRecordID), planted),
        );
        const sweepHit = sweepMatches.find((m) =>
            MatchesPlantedContradiction(conceptView(m.ConceptAID), conceptView(m.ConceptBID), planted),
        );
        return {
            ID: planted.ID,
            Label: planted.Label,
            DetectedByExtraction: matchingExtEdges.length > 0,
            MatchedExtractionEdgeIDs: matchingExtEdges.map((e) => e.EdgeID),
            MatchedExtractionPairs: matchingExtEdges.map((e) => `${e.SourceRecordLabel} <-> ${e.TargetRecordLabel}`),
            DetectedByPostApprovalSweep: Boolean(sweepHit),
            MatchedSweepEdgeID: sweepHit?.EdgeID ?? null,
            MatchedSweepPair: sweepHit ? `${sweepHit.ConceptAName} <-> ${sweepHit.ConceptBName}` : null,
            MatchedSweepSimilarity: sweepHit?.Similarity ?? null,
        };
    });

    // Finding 1241: real vector narrowing ratio is strictly pass-1 CandidatePairsConsidered / AllPairsCount.
    const narrowingRatio =
        firstPass.AllPairsCount > 0
            ? Number((firstPass.CandidatePairsConsidered / firstPass.AllPairsCount).toFixed(4))
            : 0;
    const extractionTotalCostUSD = Number(
        input.DocumentExtractions.reduce((sum, d) => sum + d.CostUSD, 0).toFixed(6),
    );
    const plantedDetectedBySweepCount = plantedEvaluations.filter((e) => e.DetectedByPostApprovalSweep).length;

    const dropReasons: GraphStageConceptDropReasons = {
        ExtractorValidationRejected: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.ExtractorValidationRejected, 0),
        StageValidationRejected: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.StageValidationRejected, 0),
        PolicyNotWritten: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.PolicyNotWritten, 0),
        SameNameConflictDedup: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.SameNameConflictDedup, 0),
        TaxonomyOrBudgetCap: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.TaxonomyOrBudgetCap, 0),
        SectionOrMatcherFailed: input.DocumentExtractions.reduce((sum, d) => sum + d.DropReasons.SectionOrMatcherFailed, 0),
    };
    const rawConceptsExtracted = input.DocumentExtractions.reduce((sum, d) => sum + d.RawExtractedConceptCount, 0);
    const synthesizedConceptsCount = input.DocumentExtractions.reduce((sum, d) => sum + d.SynthesizedConceptCount, 0);
    const persistedNewConceptsCount = input.DocumentExtractions.reduce((sum, d) => sum + d.PersistedNewConceptCount, 0);
    const matchedExistingConceptsCount = input.DocumentExtractions.reduce((sum, d) => sum + d.MatchedExistingConceptCount, 0);
    const droppedConceptsCount = input.DocumentExtractions.reduce((sum, d) => sum + d.DroppedConceptCount, 0);
    const conceptAccountingReconciles =
        rawConceptsExtracted === persistedNewConceptsCount + matchedExistingConceptsCount + droppedConceptsCount &&
        persistedNewConceptsCount === input.ExtractedConcepts.length;

    const cumulativeEvaluated = input.CoveragePasses.reduce((sum, p) => sum + p.Result.CandidatePairsEvaluated, 0);
    const cumulativeNewVerdicts = input.CoveragePasses.reduce((sum, p) => sum + p.Result.NewVerdictsPersistedCount, 0);
    const cumulativeUpdatedVerdicts = input.CoveragePasses.reduce((sum, p) => sum + p.Result.UpdatedVerdictsCount, 0);
    const cumulativeContradictionsFound = input.CoveragePasses.reduce((sum, p) => sum + p.Result.ContradictionsFound, 0);
    const cumulativeMalformed = input.CoveragePasses.reduce((sum, p) => sum + p.Result.MalformedReplyCount, 0);
    const cumulativeFailedPairs = input.CoveragePasses.reduce((sum, p) => sum + p.Result.FailedPairCount, 0);
    const cumulativeCostUSD = Number(input.CoveragePasses.reduce((sum, p) => sum + p.Result.TotalCostUSD, 0).toFixed(6));
    const cumulativeDurationMs = input.CoveragePasses.reduce((sum, p) => sum + p.DurationMs, 0);

    const cumulativeOvershootUSD = Number(
        input.CoveragePasses.reduce((sum, p) => sum + (p.Result.CostCapOvershootUSD ?? 0), 0).toFixed(6),
    );

    const coveragePasses: SweepCoveragePassRecord[] = input.CoveragePasses.map((p, idx) => ({
        PassNumber: idx + 1,
        SettingsUsed: p.Result.SettingsUsed,
        CandidatePairsConsidered: p.Result.CandidatePairsConsidered,
        CandidatePairsEvaluated: p.Result.CandidatePairsEvaluated,
        SkippedExistingPairs: p.Result.SkippedExistingPairs,
        SkippedUnchangedVerdictPairs: p.Result.SkippedUnchangedVerdictPairs,
        NewVerdictsPersistedCount: p.Result.NewVerdictsPersistedCount,
        UpdatedVerdictsCount: p.Result.UpdatedVerdictsCount,
        TotalOverlappingNeighborPairs: p.Result.TotalOverlappingNeighborPairs,
        CoveredNeighborPairsCount: p.Result.CoveredNeighborPairsCount,
        UncoveredNeighborPairsCount: p.Result.UncoveredNeighborPairsCount,
        NeighborPairCoverageRatio: p.Result.NeighborPairCoverageRatio,
        RejudgedPriorCoveredPairsCount: p.RejudgedPriorCoveredPairsCount,
        ContradictionsFound: p.Result.ContradictionsFound,
        MalformedReplyCount: p.Result.MalformedReplyCount,
        FailedPairCount: p.Result.FailedPairCount,
        TotalCostUSD: p.Result.TotalCostUSD,
        StopReason: p.Result.StopReason,
        StoppingDiagnostic: p.Result.StoppingDiagnostic,
        DurationMs: p.DurationMs,
        RunAuditLogID: p.Result.RunAuditLogID,
    }));

    return {
        SchemaVersion: 'canon-wave5-slice56-contradiction-sweep-report/v4',
        RecordedAtIso: new Date().toISOString(),
        CorpusSource: 'metadata-optional/canon-eval-demo/documents',
        Tier: input.Tier,
        AIConfigurationName: input.AIConfigurationName,
        EmbeddingModelName: input.EmbeddingModelName,
        EmbeddingModelID: input.EmbeddingModelID,
        DocumentsIngested: SLICE44_CWRS_CORPUS_FILES.length,
        PublicReferenceDocs: SLICE44_CWRS_CORPUS_FILES.filter((d) => d.Kind === 'public-reference').length,
        FictionalOrgDocs: SLICE44_CWRS_CORPUS_FILES.filter((d) => d.Kind === 'fictional-org').length,
        ExtractionMaxCostPerDocUSD: EXTRACTION_MAX_COST_PER_DOC_USD,
        ExtractionTotalCostUSD: extractionTotalCostUSD,
        ExtractionDurationMs: input.ExtractionDurationMs,
        CostCapPolicy: {
            ExtractionCapUSDPerDoc: EXTRACTION_MAX_COST_PER_DOC_USD,
            ExtractionCheckTiming: 'BeforeEachSectionModelCall',
            SweepCapUSDPerGraph: firstPass.SettingsUsed.MaxCostUSD,
            SweepCheckTiming: 'BeforeEachJudgePairCall',
            InFlightOvershootPossible: true,
            Explanation:
                'Both GraphStage extraction (MaxCostPerRunUSD) and RunCanonContradictionSweep (MaxCostUSD) check cumulative spend BEFORE dispatching each LLM call; a final in-flight call dispatched under the ceiling can settle above the ceiling without setting StoppedAtCostCap/StoppedByCostCap when no further sections or pairs remain.',
        },
        FailoverUnkeyedVendorCostPolicy: FAILOVER_UNKEYED_VENDOR_COST_POLICY,
        DocumentExtractions: input.DocumentExtractions,
        RawConceptsExtracted: rawConceptsExtracted,
        SynthesizedConceptsCount: synthesizedConceptsCount,
        PersistedNewConceptsCount: persistedNewConceptsCount,
        MatchedExistingConceptsCount: matchedExistingConceptsCount,
        DroppedConceptsCount: droppedConceptsCount,
        DropReasons: dropReasons,
        ConceptAccountingReconciles: conceptAccountingReconciles,
        ConceptsPersistedInGraph: input.ExtractedConcepts.length,
        ConceptsApprovedWithoutEditing: input.ApprovedWithoutEditing,
        ConceptsEditedBeforeSweep: input.ConceptsEditedBeforeSweep,
        ExtractionContradictsEdgesProposed: preSweepEdges.length,
        PreSweepContradictsEdges: preSweepEdges,
        SettingsUsed: firstPass.SettingsUsed,
        AllPairsCount: firstPass.AllPairsCount,
        CandidatePairsConsidered: firstPass.CandidatePairsConsidered,
        CandidatePairsEvaluated: cumulativeEvaluated,
        VectorNarrowingRatio: narrowingRatio,
        HitsDroppedBySimilarityFloor: firstPass.HitsDroppedBySimilarityFloor,
        SkippedExistingPairs: firstPass.SkippedExistingPairs,
        SkippedExistingPairKeys: [...firstPass.SkippedExistingPairKeys],
        SkippedUnchangedVerdictPairs: firstPass.SkippedUnchangedVerdictPairs,
        SkippedUnchangedVerdictPairKeys: [...firstPass.SkippedUnchangedVerdictPairKeys],
        SkippedNonOverlappingEffectiveDatePairs: firstPass.SkippedNonOverlappingEffectiveDatePairs,
        NewVerdictsPersistedCount: cumulativeNewVerdicts,
        UpdatedVerdictsCount: cumulativeUpdatedVerdicts,
        TotalOverlappingNeighborPairs: finalPass.TotalOverlappingNeighborPairs,
        CoveredNeighborPairsCount: finalPass.CoveredNeighborPairsCount,
        UncoveredNeighborPairsCount: finalPass.UncoveredNeighborPairsCount,
        NeighborPairCoverageRatio: finalPass.NeighborPairCoverageRatio,
        ContradictionsFoundBySweep: cumulativeContradictionsFound,
        MalformedReplyCount: cumulativeMalformed,
        FailedPairCount: cumulativeFailedPairs,
        TotalSweepCostUSD: cumulativeCostUSD,
        SweepCostCapOvershootUSD: cumulativeOvershootUSD,
        SweepDurationMs: cumulativeDurationMs,
        StopReason: finalPass.StopReason,
        StoppedByCostCap: finalPass.StoppedByCostCap,
        StoppedByUnknownCost: finalPass.StoppedByUnknownCost,
        StoppingDiagnostic: finalPass.StoppingDiagnostic,
        RunAuditLogID: finalPass.RunAuditLogID,
        CoveragePassesCount: coveragePasses.length,
        CoveragePasses: coveragePasses,
        UnchangedSecondSweep: {
            SettingsUsed: input.SweepRes2.SettingsUsed,
            CandidatePairsConsidered: input.SweepRes2.CandidatePairsConsidered,
            CandidatePairsEvaluated: input.SweepRes2.CandidatePairsEvaluated,
            SkippedExistingPairs: input.SweepRes2.SkippedExistingPairs,
            SkippedUnchangedVerdictPairs: input.SweepRes2.SkippedUnchangedVerdictPairs,
            NewVerdictsPersistedCount: input.SweepRes2.NewVerdictsPersistedCount,
            TotalOverlappingNeighborPairs: input.SweepRes2.TotalOverlappingNeighborPairs,
            CoveredNeighborPairsCount: input.SweepRes2.CoveredNeighborPairsCount,
            UncoveredNeighborPairsCount: input.SweepRes2.UncoveredNeighborPairsCount,
            NeighborPairCoverageRatio: input.SweepRes2.NeighborPairCoverageRatio,
            RejudgedPriorCoveredPairsCount: input.Sweep2RejudgedCount,
            ContradictionsFound: input.SweepRes2.ContradictionsFound,
            TotalCostUSD: input.SweepRes2.TotalCostUSD,
            StopReason: input.SweepRes2.StopReason,
            StoppingDiagnostic: input.SweepRes2.StoppingDiagnostic,
            DurationMs: input.SweepDurationMs2,
            RunAuditLogID: input.SweepRes2.RunAuditLogID,
        },
        PlantedContradictionsTotal: SLICE44_PLANTED_CONTRADICTIONS.length,
        PlantedDetectedBySweepCount: plantedDetectedBySweepCount,
        PlantedDetectedByExtractionCount: plantedEvaluations.filter((e) => e.DetectedByExtraction).length,
        PlantedDetectedCombinedCount: plantedEvaluations.filter((e) => e.DetectedByExtraction || e.DetectedByPostApprovalSweep).length,
        SweepMeetsPlantedTarget: plantedDetectedBySweepCount === SLICE44_PLANTED_CONTRADICTIONS.length,
        PlantedEvaluations: plantedEvaluations,
        SweepMatches: sweepMatches,
        DurationMs: Math.max(0, Date.now() - input.StartedAtMs),
    };
}

/**
 * Resolves the extraction/sweep tier for `IT223` (`CANON_CONTRADICTION_SWEEP_TIER`).
 * Per the 7 Dec ruling, Strong exceeded the 600,000 ms budget even standalone, so default is `'draft'`
 * while `'strong'` remains explicitly selectable.
 */
export function ResolveContradictionSweepTier(rawValue: string | undefined = process.env['CANON_CONTRADICTION_SWEEP_TIER']): 'draft' | 'strong' {
    const normalized = (rawValue ?? 'draft').trim().toLowerCase();
    if (normalized === '' || normalized === 'draft') {
        return 'draft';
    }
    if (normalized === 'strong') {
        return 'strong';
    }
    throw new Error(`Invalid CANON_CONTRADICTION_SWEEP_TIER '${normalized}': expected 'draft' or 'strong'.`);
}

/**
 * Runs the real end-to-end Slice 4.4 CWRS live contradiction sweep without editing extracted
 * concepts and returns an honest structured report (Findings 605 & 1216).
 */
export async function RunSlice44ContradictionSweepLive(
    params: RunSlice44ContradictionSweepLiveParams,
): Promise<Slice56LiveContradictionReport> {
    const startedAtMs = Date.now();
    const { ContextUser: user, Provider: provider } = params;
    const fixtureDir = LocateSlice44FixtureDir(params.RepoRoot);
    const suffix = randomUUID().slice(0, 8).toLowerCase();

    LoadGraphEdgeProviders();
    await AIEngine.Instance.Config(false, user, provider);
    await GraphEngine.Instance.Config(false, user, provider);
    await ApplicationSettingEngine.Instance.Config(false, user, provider);

    const rv = RunView.FromMetadataProvider(provider);
    const requestedTier = ResolveContradictionSweepTier();
    const targetConfigName = requestedTier === 'draft' ? 'canon extraction draft' : 'canon extraction strong';
    const extractionConfig = AIEngine.Instance.Configurations.find(
        (c) => (c.Name ?? '').trim().toLowerCase() === targetConfigName,
    );
    if (!extractionConfig) throw new Error(`AI Configuration '${targetConfigName}' not found.`);

    const [canonTypeRes, ctRes, cstRes, cftRes] = await Promise.all([
        rv.RunView<{ ID: string }>({ EntityName: 'MJ: Graph Types', Fields: ['ID'], ExtraFilter: "Name = 'Canon'", ResultType: 'simple' }, user),
        rv.RunView<{ ID: string }>({ EntityName: 'MJ: Content Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, user),
        rv.RunView<{ ID: string }>({ EntityName: 'MJ: Content Source Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, user),
        rv.RunView<{ ID: string }>({ EntityName: 'MJ: Content File Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' }, user),
    ]);
    const canonGraphTypeID = canonTypeRes.Results?.[0]?.ID;
    const contentTypeID = ctRes.Results?.[0]?.ID;
    const contentSourceTypeID = cstRes.Results?.[0]?.ID;
    const contentFileTypeID = cftRes.Results?.[0]?.ID;
    if (!canonGraphTypeID || !contentTypeID || !contentSourceTypeID || !contentFileTypeID) {
        throw new Error('Missing seeded Canon Graph Type or Content Type / Source Type / File Type metadata.');
    }

    let tempPgVec: TemporaryPgVectorSetup | null = null;
    const tracker: Slice44CleanupTracker = {
        GraphID: null,
        SourceID: null,
        ItemIDs: [],
        AuditLogIDs: [],
    };

    try {
        tempPgVec = await maybeProvisionTempPgVectorIndex(suffix, user, provider);
        const ingested = await ingestSlice44CorpusIntoGraph({
            FixtureDir: fixtureDir,
            Suffix: suffix,
            CanonGraphTypeID: canonGraphTypeID,
            ExtractionConfigID: extractionConfig.ID,
            ContentTypeID: contentTypeID,
            ContentSourceTypeID: contentSourceTypeID,
            ContentFileTypeID: contentFileTypeID,
            Tracker: tracker,
            User: user,
            Provider: provider,
        });
        const createdGraphID = ingested.Graph.ID;

        // Approve EVERY extracted concept verbatim WITHOUT editing any field (Finding 1216 / 1226)
        const conceptsRes = await rv.RunView<MJGraphConceptEntity>(
            { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${createdGraphID}'`, ResultType: 'entity_object' },
            user,
        );
        if (!conceptsRes.Success) {
            throw new Error(`Failed loading extracted concepts for graph '${createdGraphID}': ${conceptsRes.ErrorMessage ?? 'unknown error'}`);
        }
        const extractedConcepts = conceptsRes.Results ?? [];
        const preApprovalFingerprints = new Map<string, string>(
            extractedConcepts.map((c) => [c.ID.toLowerCase(), ComputeContradictionConceptFingerprint(conceptEntityToJudgeFields(c))]),
        );
        let approvedWithoutEditing = 0;
        let conceptsEditedBeforeSweep = 0;
        for (const concept of extractedConcepts) {
            if (concept.Status !== 'Approved') {
                concept.Status = 'Approved';
                if (!(await concept.Save())) {
                    throw new Error(`Failed approving concept '${concept.Name}': ${concept.LatestResult?.CompleteMessage ?? ''}`);
                }
            }
            const afterFp = ComputeContradictionConceptFingerprint(conceptEntityToJudgeFields(concept));
            if (afterFp === preApprovalFingerprints.get(concept.ID.toLowerCase())) {
                approvedWithoutEditing++;
            } else {
                conceptsEditedBeforeSweep++;
            }
        }

        const contradictsTypeRes = await rv.RunView<{ ID: string }>(
            { EntityName: 'MJ: Graph Edge Types', Fields: ['ID'], ExtraFilter: "Name = 'Contradicts'", ResultType: 'simple' },
            user,
        );
        if (!contradictsTypeRes.Success || !contradictsTypeRes.Results?.[0]?.ID) {
            throw new Error(
                `Failed resolving 'Contradicts' Graph Edge Type: ${contradictsTypeRes.ErrorMessage ?? 'no matching edge type found'}`,
            );
        }
        const contradictsEdgeTypeID = contradictsTypeRes.Results[0].ID;
        const preSweepEdgesRes = await rv.RunView<MJGraphEdgeEntity>(
            {
                EntityName: 'MJ: Graph Edges',
                ExtraFilter: `GraphID = '${createdGraphID}' AND EdgeTypeID = '${contradictsEdgeTypeID}'`,
                ResultType: 'entity_object',
            },
            user,
        );
        if (!preSweepEdgesRes.Success) {
            throw new Error(
                `Failed loading pre-sweep Contradicts edges for graph '${createdGraphID}': ${preSweepEdgesRes.ErrorMessage ?? 'unknown error'}`,
            );
        }

        const entityNameById = new Map<string, string>(
            (provider.Entities ?? []).map((e) => [NormalizeUUID(e.ID), e.Name] as const),
        );
        const chunkLabelById = new Map<string, string>();
        if (ingested.ItemIDs.length > 0) {
            const quotedItemIds = ingested.ItemIDs.map((id) => `'${id}'`).join(', ');
            const [itemRes, chunkRes] = await Promise.all([
                rv.RunView<Pick<MJContentItemEntity, 'ID' | 'Name'>>(
                    { EntityName: 'MJ: Content Items', Fields: ['ID', 'Name'], ExtraFilter: `ID IN (${quotedItemIds})`, ResultType: 'simple' },
                    user,
                ),
                rv.RunView<Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID' | 'Sequence'>>(
                    { EntityName: 'MJ: Content Item Chunks', Fields: ['ID', 'ContentItemID', 'Sequence'], ExtraFilter: `ContentItemID IN (${quotedItemIds})`, ResultType: 'simple' },
                    user,
                ),
            ]);
            const itemNameById = new Map<string, string>(
                (itemRes.Results ?? []).map((item) => [NormalizeUUID(item.ID), item.Name ?? item.ID] as const),
            );
            for (const chunk of chunkRes.Results ?? []) {
                const itemName = itemNameById.get(NormalizeUUID(chunk.ContentItemID)) ?? chunk.ContentItemID;
                chunkLabelById.set(NormalizeUUID(chunk.ID), `${itemName} [chunk #${chunk.Sequence}]`);
            }
        }

        const resolvedVec = await CanonEmbeddingConfigResolver.Resolve(user, provider);
        if (!IsCanonEmbeddingConfigResolved(resolvedVec)) {
            throw new Error(`Vector index unavailable after setup: ${resolvedVec.UserMessage}`);
        }
        await EnsureCanonConceptsIndexedForGraph(createdGraphID, resolvedVec, user, provider);

        // Run sequential sweeps at the shipped $2.00 default cap (MaxCostUSD omitted) until UncoveredNeighborPairsCount === 0 (Finding 1339),
        // checking exact key-set intersection RejudgedPriorCoveredPairsCount === 0 after every pass (Finding 1346).
        const coveragePasses: CapturedSweepPass[] = [];
        const cumulativeCoveredKeys = new Set<string>();
        let prevCoveredCount = -1;

        for (let passIndex = 1; passIndex <= MAX_COVERAGE_PASSES_SAFETY_GUARD; passIndex++) {
            const passStartMs = Date.now();
            const passRes = await RunCanonContradictionSweep({
                GraphID: createdGraphID,
                ...(requestedTier === 'draft' ? { AIConfigurationID: extractionConfig.ID } : {}),
                ContextUser: user,
                Provider: provider,
            });
            const passDurationMs = Math.max(0, Date.now() - passStartMs);
            if (passRes.RunAuditLogID) tracker.AuditLogIDs.push(passRes.RunAuditLogID);

            const rejudgedCount = passRes.EvaluatedPairKeys.filter((k) => cumulativeCoveredKeys.has(k)).length;
            for (const coveredKey of passRes.CoveredNeighborPairKeys) {
                cumulativeCoveredKeys.add(coveredKey);
            }
            coveragePasses.push({
                Result: passRes,
                DurationMs: passDurationMs,
                RejudgedPriorCoveredPairsCount: rejudgedCount,
            });
            LogStatus(
                `[IT223][Pass ${passIndex}] judged=${passRes.CandidatePairsEvaluated} skippedExisting=${passRes.SkippedExistingPairs} ` +
                    `skippedVerdicts=${passRes.SkippedUnchangedVerdictPairs} covered=${passRes.CoveredNeighborPairsCount}/${passRes.TotalOverlappingNeighborPairs} ` +
                    `uncovered=${passRes.UncoveredNeighborPairsCount} rejudged=${rejudgedCount} stop=${passRes.StopReason} cost=$${passRes.TotalCostUSD.toFixed(6)}`,
            );

            if (passRes.StopReason === 'Completed' && passRes.UncoveredNeighborPairsCount === 0) {
                break;
            }
            if (passRes.StopReason !== 'CostCap') {
                throw new Error(
                    `IT223 coverage pass ${passIndex} stopped with unexpected StopReason=${passRes.StopReason} ` +
                        `while ${passRes.UncoveredNeighborPairsCount} pairs remained uncovered: ` +
                        `${passRes.StoppingDiagnostic?.Error ?? passRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            if (passRes.CoveredNeighborPairsCount <= prevCoveredCount && passRes.CandidatePairsEvaluated === 0) {
                throw new Error(
                    `IT223 coverage pass ${passIndex} made zero coverage progress under $2.00 default cap (${passRes.CoveredNeighborPairsCount}/${passRes.TotalOverlappingNeighborPairs}).`,
                );
            }
            prevCoveredCount = passRes.CoveredNeighborPairsCount;
            if (passIndex === MAX_COVERAGE_PASSES_SAFETY_GUARD && passRes.UncoveredNeighborPairsCount > 0) {
                throw new Error(
                    `IT223 exceeded safety limit of ${MAX_COVERAGE_PASSES_SAFETY_GUARD} $2.00 passes with ${passRes.UncoveredNeighborPairsCount} uncovered pairs remaining.`,
                );
            }
        }

        // Immediate sweep over the 100%-covered unchanged graph MUST make ZERO judge calls and spend $0 (Decision Q5 / Findings 1215 & 1339).
        const sweepStartedAtMs2 = Date.now();
        const sweepRes2 = await RunCanonContradictionSweep({
            GraphID: createdGraphID,
            ...(requestedTier === 'draft' ? { AIConfigurationID: extractionConfig.ID } : {}),
            ContextUser: user,
            Provider: provider,
        });
        const sweepDurationMs2 = Math.max(0, Date.now() - sweepStartedAtMs2);
        if (sweepRes2.RunAuditLogID) tracker.AuditLogIDs.push(sweepRes2.RunAuditLogID);
        const sweep2RejudgedCount = sweepRes2.EvaluatedPairKeys.filter((k) => cumulativeCoveredKeys.has(k)).length;

        const embeddingModelName =
            AIEngine.Instance.Models.find((m) => UUIDsEqual(m.ID, resolvedVec.ModelID))?.Name ??
            resolvedVec.VectorIndex.EmbeddingModel ??
            resolvedVec.ModelID;

        return buildSlice56LiveReport({
            Tier: requestedTier === 'draft' ? 'DRAFT' : 'STRONG',
            AIConfigurationName: extractionConfig.Name,
            EmbeddingModelName: embeddingModelName,
            EmbeddingModelID: resolvedVec.ModelID,
            DocumentExtractions: ingested.DocumentExtractions,
            ExtractionDurationMs: ingested.ExtractionDurationMs,
            ExtractedConcepts: extractedConcepts,
            ApprovedWithoutEditing: approvedWithoutEditing,
            ConceptsEditedBeforeSweep: conceptsEditedBeforeSweep,
            PreSweepContradictsEdges: preSweepEdgesRes.Results ?? [],
            EntityNameByID: entityNameById,
            ChunkLabelByID: chunkLabelById,
            CoveragePasses: coveragePasses,
            SweepRes2: sweepRes2,
            SweepDurationMs2: sweepDurationMs2,
            Sweep2RejudgedCount: sweep2RejudgedCount,
            StartedAtMs: startedAtMs,
        });
    } finally {
        await cleanupSlice44LiveArtifacts({
            GraphID: tracker.GraphID,
            SourceID: tracker.SourceID,
            ItemIDs: tracker.ItemIDs,
            AuditLogIDs: tracker.AuditLogIDs,
            TempPgVec: tempPgVec,
            User: user,
            Provider: provider,
        });
    }
}

async function deleteEntitiesLeafFirst<T extends { readonly ID: string; Delete: () => Promise<boolean> }>(
    rows: readonly T[],
    getParentID: (row: T) => string | null | undefined,
): Promise<void> {
    let remaining = [...rows];
    while (remaining.length > 0) {
        const referencedParentIDs = new UUIDSet();
        for (const r of remaining) {
            const parentID = getParentID(r);
            if (parentID) {
                referencedParentIDs.Add(parentID);
            }
        }
        const leaves = remaining.filter((r) => !referencedParentIDs.Has(r.ID));
        const batch = leaves.length > 0 ? leaves : remaining;
        let deletedAny = false;
        for (const row of batch) {
            if (await row.Delete()) {
                deletedAny = true;
            }
        }
        if (leaves.length === 0 || !deletedAny) {
            break;
        }
        const deletedBatch = new Set<T>(batch);
        remaining = remaining.filter((r) => !deletedBatch.has(r));
    }
}

async function cleanupSlice44LiveArtifacts(input: {
    readonly GraphID: string | null;
    readonly SourceID: string | null;
    readonly ItemIDs: readonly string[];
    readonly AuditLogIDs: readonly string[];
    readonly TempPgVec: TemporaryPgVectorSetup | null;
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<void> {
    const rv = RunView.FromMetadataProvider(input.Provider);
    const safeDeleteAll = async (entityName: string, filter: string): Promise<void> => {
        try {
            const res = await rv.RunView<{ Delete: () => Promise<boolean> }>(
                { EntityName: entityName, ExtraFilter: filter, ResultType: 'entity_object' },
                input.User,
            );
            for (const row of res.Results ?? []) {
                await row.Delete();
            }
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] ${entityName}: ${err instanceof Error ? err.message : String(err)}`);
        }
    };

    if (input.GraphID) {
        try {
            const propRes = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
                { EntityName: 'MJ: AI Agent Learning Cycle Proposals', ExtraFilter: `PrimaryScopeRecordID = '${input.GraphID}'`, ResultType: 'entity_object' },
                input.User,
            );
            const proposals = propRes.Results ?? [];
            if (proposals.length > 0) {
                const propIdList = proposals.map((p) => `'${p.ID}'`).join(', ');
                await safeDeleteAll('MJ: AI Agent Learning Cycle Proposal Sources', `ProposalID IN (${propIdList})`);
                const requestIDs = Array.from(
                    new UUIDSet(
                        proposals
                            .map((p) => p.ApprovalRequestID)
                            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
                    ),
                );
                await deleteEntitiesLeafFirst(proposals, (p) => p.SupersedesProposalID);
                if (requestIDs.length > 0) {
                    const reqIdList = requestIDs.map((id) => `'${id}'`).join(', ');
                    await safeDeleteAll('MJ: AI Agent Requests', `ID IN (${reqIdList})`);
                }
            }
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] proposals: ${err instanceof Error ? err.message : String(err)}`);
        }

        await safeDeleteAll('MJ: Graph Edges', `GraphID = '${input.GraphID}'`);
        try {
            const conceptsRes = await rv.RunView<MJGraphConceptEntity>(
                { EntityName: 'MJ: Graph Concepts', ExtraFilter: `GraphID = '${input.GraphID}'`, ResultType: 'entity_object' },
                input.User,
            );
            const concepts = conceptsRes.Results ?? [];
            if (!input.TempPgVec && concepts.length > 0) {
                const conceptEntityID = input.Provider.EntityByName('MJ: Graph Concepts')?.ID;
                if (conceptEntityID) {
                    const conceptIdList = concepts.map((c) => `'${c.ID}'`).join(', ');
                    await safeDeleteAll('MJ: Entity Record Documents', `EntityID = '${conceptEntityID}' AND RecordID IN (${conceptIdList})`);
                }
            }
            await deleteEntitiesLeafFirst(concepts, (c) => c.ParentID);
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] concepts: ${err instanceof Error ? err.message : String(err)}`);
        }
        // Verdicts are deleted atomically by MJGraphConceptEntityServer.Delete() -> DeleteContradictionSweepVerdictsForConcept; verify zero remain.
        try {
            const verdictRemainRes = await rv.RunView(
                {
                    EntityName: 'MJ: Graph Contradiction Sweep Verdicts',
                    ExtraFilter: `GraphID = '${input.GraphID}'`,
                    ResultType: 'count_only',
                    BypassCache: true,
                },
                input.User,
            );
            if ((verdictRemainRes.TotalRowCount ?? 0) > 0) {
                LogStatus(`[IT223 cleanup] Warning: ${verdictRemainRes.TotalRowCount} residual verdict rows still exist for graph '${input.GraphID}'.`);
            }
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] verdict check: ${err instanceof Error ? err.message : String(err)}`);
        }

        await safeDeleteAll('MJ: Graph Permissions', `GraphID = '${input.GraphID}'`);
        await safeDeleteAll('MJ: Graphs', `ID = '${input.GraphID}'`);
    }

    if (input.ItemIDs.length > 0) {
        const itemIdList = input.ItemIDs.map((id) => `'${id}'`).join(', ');
        await safeDeleteAll('MJ: Content Item Attributes', `ContentItemID IN (${itemIdList})`);
        await safeDeleteAll('MJ: Content Item Tags', `ItemID IN (${itemIdList})`);
        try {
            const chunksRes = await rv.RunView<MJContentItemChunkEntity>(
                { EntityName: 'MJ: Content Item Chunks', ExtraFilter: `ContentItemID IN (${itemIdList})`, ResultType: 'entity_object' },
                input.User,
            );
            await deleteEntitiesLeafFirst(chunksRes.Results ?? [], (c) => c.ParentChunkID);
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] chunks: ${err instanceof Error ? err.message : String(err)}`);
        }
        try {
            const itemsRes = await rv.RunView<MJContentItemEntity>(
                { EntityName: 'MJ: Content Items', ExtraFilter: `ID IN (${itemIdList})`, ResultType: 'entity_object' },
                input.User,
            );
            await deleteEntitiesLeafFirst(itemsRes.Results ?? [], (it) => it.ParentID);
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] items: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (input.SourceID) {
        await safeDeleteAll('MJ: Content Sources', `ID = '${input.SourceID}'`);
    }
    if (input.AuditLogIDs.length > 0) {
        const auditIdList = input.AuditLogIDs.map((id) => `'${id}'`).join(', ');
        await safeDeleteAll('MJ: Audit Logs', `ID IN (${auditIdList})`);
    }
    if (input.TempPgVec) {
        try {
            input.TempPgVec.SettingEntity.Value = input.TempPgVec.OriginalSettingValue ?? '';
            await input.TempPgVec.SettingEntity.Save();
            await ApplicationSettingEngine.Instance.Config(true, input.User, input.Provider);
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] restore setting: ${err instanceof Error ? err.message : String(err)}`);
        }
        await safeDeleteAll('MJ: Entity Record Documents', `VectorIndexID = '${input.TempPgVec.VectorIndexID}'`);
        try {
            const vidx = await input.Provider.GetEntityObject<MJVectorIndexEntity>('MJ: Vector Indexes', input.User);
            if (await vidx.InnerLoad(CompositeKey.FromID(input.TempPgVec.VectorIndexID))) await vidx.Delete(); // first-pk-ok: MJ: Vector Indexes single PK ID
            const vdb = await input.Provider.GetEntityObject<MJVectorDatabaseEntity>('MJ: Vector Databases', input.User);
            if (await vdb.InnerLoad(CompositeKey.FromID(input.TempPgVec.VectorDBID))) await vdb.Delete(); // first-pk-ok: MJ: Vector Databases single PK ID
            await input.TempPgVec.PgVec.DeleteIndex({ id: input.TempPgVec.IndexName });
        } catch (err: unknown) {
            LogStatus(`[IT223 cleanup] pgvector: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    if (input.GraphID) {
        const remaining = GraphEngine.Instance.Graphs.some((g) => UUIDsEqual(g.ID, input.GraphID!));
        if (remaining) {
            await GraphEngine.Instance.Config(true, input.User, input.Provider);
        }
    }
}
