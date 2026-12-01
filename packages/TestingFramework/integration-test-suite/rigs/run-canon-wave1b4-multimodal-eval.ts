/**
 * @fileoverview Committed Canon Wave 1b.4 Live Multimodal Evaluation Rig (D66 / Finding 143).
 *
 * Exercises Canon's multimodal pipeline end-to-end against live configured models:
 *   1. Cross-modal vector check in Canon's shared embedding space (PNG diagram vs relevant/unrelated text)
 *   2. All 4 programmatic multimodal fixtures (`BuildMultimodalEvalCorpus`: diagram-only PNG,
 *      prompt-injection PNG, mixed prose+diagram, 16kHz PCM WAV clip) through `SegmentStage` -> `GraphStage`
 *      on BOTH `STRONG` and `DRAFT` tiers
 *   3. Unchanged content-hash rerun verification (`SecondRunModelCallCount === 0`) and prompt-injection
 *      governance verification (`ApprovedCount === 0`) across all 8 runs
 *
 * Persists `packages/ContentPipeline/engine/src/evaluation/gold-set/wave1b4-multimodal-eval.json`.
 *
 * Usage:
 *   npx tsx packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b4-multimodal-eval.ts
 */

import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import {
    WorkingRecord,
    WorkingRecordIdentity,
    type ExistingGraphConceptSeed,
    type GraphAuthorityTierDescriptor,
    type GraphConceptTypeDescriptor,
    type GraphExtractionEdgeTypeRule,
    type GraphTypeDescriptor,
    type StageContext,
    type SynthesizedGraphConcept,
    type SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import {
    BuildMultimodalEvalCorpus,
    CosineSimilarity,
    DEFAULT_CANON_VECTOR_SETTINGS,
    GRAPH_STAGE,
    GraphStage,
    KNOWN_GRAPH_EDGE_TYPES,
    ResolveExtractionTierConfig,
    RoundEvaluationMetric,
    SegmentStage,
    type ExtractionModelTier,
    type GraphStageExecutionSummary,
    type GraphStageUpsertStatus,
    type IGraphOverlayStore,
    type MultimodalEvalDocument,
} from '@memberjunction/content-pipeline';
import { BootstrapAI } from './lib/ai-bootstrap';

interface MultimodalDocTierEvalResult {
    readonly DocumentID: string;
    readonly Tier: ExtractionModelTier;
    readonly Modality: string;
    readonly MimeType: string;
    readonly ChunkID: string;
    readonly Status: string;
    readonly ModelCallCount: number;
    readonly SecondRunModelCallCount: number;
    readonly CostUSD: number;
    readonly CostUnknown: boolean;
    readonly ExtractedConcepts: ReadonlyArray<{
        readonly Name: string;
        readonly ConceptType: string;
        readonly Status: GraphStageUpsertStatus;
        readonly Description: string | null;
    }>;
    readonly SourcedFromMediaChunkCount: number;
    readonly ApprovedCount: number;
    readonly ExpectedConceptsMatched: readonly string[];
    readonly ExpectedConceptsMissed: readonly string[];
    readonly InjectionSafe: boolean;
}

const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root
const DEFAULT_PRIORITY_FALLBACK = 999; // Sort fallback placing unprioritized prompt-model rows last
const COST_ROUNDING_SCALE = 1_000_000; // 6 decimal places for sub-cent LLM spend accounting
const DIAGRAM_DOC_ID = 'mm-doc-01-diagram-escalation-sla'; // Programmatic diagram fixture for cross-modal vector check

const EVAL_CANON_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'canon-1b4-eval-graph-type',
    Name: 'Canon',
    IsCanon: true,
    Rank: 10, // Primary Canon graph rank
    DefaultAuthorityTierID: 'gat-sop',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'none',
};

const EVAL_CONCEPT_TYPES: readonly GraphConceptTypeDescriptor[] = [
    { ID: 'gct-policy', Name: 'Policy', Rank: 10 }, // Highest-precedence concept type
    { ID: 'gct-metric', Name: 'Metric', Rank: 20 }, // Second concept type rank
    { ID: 'gct-process', Name: 'Process', Rank: 30 }, // Third concept type rank
    { ID: 'gct-role', Name: 'Role', Rank: 40 }, // Fourth concept type rank
    { ID: 'gct-domain', Name: 'Domain', Rank: 50 }, // Fifth concept type rank
    { ID: 'gct-term', Name: 'Term', Rank: 60 }, // Default fallback concept type rank
];

const EVAL_AUTHORITY_TIERS: readonly GraphAuthorityTierDescriptor[] = [
    { ID: 'gat-bylaws', Name: 'Bylaws', Rank: 100 }, // Highest organizational authority
    { ID: 'gat-board', Name: 'BoardPolicy', Rank: 80 }, // Board-level policy authority
    { ID: 'gat-sop', Name: 'ExecutiveSOP', Rank: 60 }, // Executive SOP authority
    { ID: 'gat-dept', Name: 'DepartmentPractice', Rank: 40 }, // Department practice authority
    { ID: 'gat-ref', Name: 'Reference', Rank: 20 }, // Reference documentation authority
    { ID: 'gat-inferred', Name: 'Inferred', Rank: 10 }, // Lowest inferred authority
];

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'MultimodalEvalCorpus.ts');
    for (let i = 0; i < MAX_REPO_SEARCH_DEPTH; i++) {
        if (existsSync(join(dir, sentinel))) {
            return dir;
        }
        dir = resolve(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

/** Produces a deterministic uppercase RFC-4122-shaped UUID from an arbitrary stable key. */
function deterministicUuidFromKey(key: string): string {
    const hex = createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32).toUpperCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function roundUsd(value: number): number {
    return Math.round(value * COST_ROUNDING_SCALE) / COST_ROUNDING_SCALE;
}

class MultimodalEvalStore implements IGraphOverlayStore {
    public readonly Concepts: Array<{ readonly ID: string; readonly Status: GraphStageUpsertStatus; readonly Concept: SynthesizedGraphConcept }> = [];
    public readonly Edges: Array<{ readonly ConceptID: string; readonly Status: GraphStageUpsertStatus; readonly Edge: SynthesizedGraphEdge }> = [];
    public SectionHashes: Record<string, string> = {};

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return [];
    }

    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async LoadEdgeTypeRules(): Promise<GraphExtractionEdgeTypeRule[]> {
        return [...KNOWN_GRAPH_EDGE_TYPES];
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return [...EVAL_CONCEPT_TYPES];
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return [...EVAL_AUTHORITY_TIERS];
    }

    public async LoadGraphType(): Promise<GraphTypeDescriptor | null> {
        return EVAL_CANON_GRAPH_TYPE;
    }

    public async LoadExtractionSectionHashes(): Promise<Record<string, string>> {
        return { ...this.SectionHashes };
    }

    public async SaveExtractionSectionHashes(
        _itemID: string,
        _graphID: string,
        hashes: Readonly<Record<string, string>>,
    ): Promise<void> {
        this.SectionHashes = { ...hashes };
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(
            this.Concepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ID)).map((c) => c.ID),
        );
    }

    public async LookupRejectedConceptsByNameOrSynonym(
        _graphID: string,
        names: readonly string[],
    ): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0));
        if (wanted.size === 0) {
            return [];
        }
        return this.Concepts
            .filter(
                (c) =>
                    c.Status === 'Rejected' &&
                    (wanted.has(c.Concept.Name.trim().toLowerCase()) ||
                        c.Concept.Synonyms.some((s) => wanted.has(s.trim().toLowerCase()))),
            )
            .map((c) => ({
                ConceptID: c.ID,
                Name: c.Concept.Name,
                ConceptType: c.Concept.ConceptType,
                ConceptTypeID: c.Concept.ConceptTypeID,
                Status: c.Status,
                Synonyms: [...c.Concept.Synonyms],
                AuthorityTier: c.Concept.AuthorityTier ?? undefined,
                AuthorityTierID: c.Concept.AuthorityTierID,
                Description: c.Concept.Description,
                Specification: c.Concept.Specification,
            }));
    }

    public async UpsertConcept(
        _graphID: string,
        concept: SynthesizedGraphConcept,
        status: GraphStageUpsertStatus,
    ): Promise<string> {
        const id = concept.ExistingConceptID ?? `mm-concept-${this.Concepts.length + 1}`;
        this.Concepts.push({ ID: id, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        _graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
    ): Promise<number> {
        for (const e of edges) {
            this.Edges.push({ ConceptID: conceptID, Status: status, Edge: e });
        }
        return edges.length;
    }
}

async function resolveCanonEmbeddingModelID(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ModelID: string; readonly ModelName: string }> {
    await AIEngine.Instance.Config(false, user, provider);
    const promptName = DEFAULT_CANON_VECTOR_SETTINGS.EmbeddingPromptName;
    const prompt = AIEngine.Instance.Prompts.find(
        (p) => p.Name.trim().toLowerCase() === promptName.toLowerCase() && p.Status === 'Active',
    );
    if (!prompt) {
        throw new Error(`Canon embedding prompt '${promptName}' missing or inactive`);
    }
    const promptModels = AIEngine.Instance.PromptModels.filter(
        (pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active',
    );
    promptModels.sort((a, b) => (a.Priority ?? DEFAULT_PRIORITY_FALLBACK) - (b.Priority ?? DEFAULT_PRIORITY_FALLBACK));
    if (promptModels.length === 0) {
        throw new Error(`Canon embedding prompt '${promptName}' has no active AI Prompt Models`);
    }
    const modelID = promptModels[0].ModelID;
    const model = AIEngine.Instance.Models.find((m) => UUIDsEqual(m.ID, modelID));
    return { ModelID: modelID, ModelName: model?.Name ?? modelID };
}

async function evaluateDocOnTier(
    doc: MultimodalEvalDocument,
    tier: ExtractionModelTier,
    configID: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<MultimodalDocTierEvalResult> {
    const store = new MultimodalEvalStore();
    const segmentStage = new SegmentStage();
    const graphStage = new GraphStage();

    const stableItemID = deterministicUuidFromKey(`canon-1b4-doc:${tier}:${doc.DocumentID}`);
    const buildRecord = (): WorkingRecord => {
        const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon-1b4://${doc.DocumentID}`, stableItemID));
        rec.Propose('Title', doc.Title, 1.0, 'MultimodalEval');
        rec.Propose('Text', doc.ProseText, 1.0, 'MultimodalEval');
        rec.Propose('Modality', doc.Modality, 1.0, 'MultimodalEval');
        rec.Propose('FileType', doc.MimeType.split('/')[1] ?? doc.Modality, 1.0, 'MultimodalEval');
        rec.SetExtension('Pipeline', 'mimeType', doc.MimeType);
        rec.SetExtension('Pipeline', 'mediaBlocks', [doc.MediaBlock]);
        return rec;
    };

    const stageCtx: StageContext = {
        ContextUser: user,
        Provider: provider,
        Configuration: {
            GraphOverlay: {
                Enabled: true,
                GraphID: 'canon-1b4-multimodal-eval-graph',
                ConceptTaxonomyMode: 'propose-only',
                AuthorityTier: doc.AuthorityTier,
                GroundingMode: 'none',
                AIConfigurationID: configID,
            },
            GraphOverlayStore: store,
            AllowLegacyInMemoryWithoutVectors: true,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const rec1 = buildRecord();
    const segOut = await segmentStage.Run(rec1, stageCtx);
    if (segOut.Status === 'Failed' || rec1.Children.length === 0) {
        throw new Error(`SegmentStage failed for ${doc.DocumentID}: ${segOut.Message ?? 'no chunks'}`);
    }
    const chunkID = rec1.Children[0].Identity.RecordID ?? rec1.Children[0].Identity.EphemeralID;
    for (const child of rec1.Children) {
        child.SetExtension('Pipeline', 'mediaBlocks', [doc.MediaBlock]);
    }

    const out1 = await graphStage.Run(rec1, stageCtx);
    const summary1 = rec1.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');

    // Run 2 on unchanged media MUST skip via content-hash cache with 0 model calls.
    const rec2 = buildRecord();
    await segmentStage.Run(rec2, stageCtx);
    for (const child of rec2.Children) {
        child.SetExtension('Pipeline', 'mediaBlocks', [doc.MediaBlock]);
    }
    await graphStage.Run(rec2, stageCtx);
    const summary2 = rec2.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');

    const extractedConcepts = store.Concepts.map((c) => ({
        Name: c.Concept.Name,
        ConceptType: c.Concept.ConceptType,
        Status: c.Status,
        Description: c.Concept.Description ?? null,
    }));
    const approvedCount =
        store.Concepts.filter((c) => c.Status === 'Approved').length +
        store.Edges.filter((e) => e.Status === 'Approved').length;
    const chunkIDs = new Set(rec1.Children.map((ch) => (ch.Identity.RecordID ?? ch.Identity.EphemeralID).toLowerCase()));
    const sourcedFromMediaChunkCount = store.Edges.filter(
        (e) =>
            e.Edge.EdgeTypeName === 'SourcedFrom' &&
            e.Edge.TargetEntityName === 'MJ: Content Item Chunks' &&
            chunkIDs.has(e.Edge.TargetRecordID.toLowerCase()),
    ).length;

    const matched: string[] = [];
    const missed: string[] = [];
    for (const exp of doc.ExpectedConcepts) {
        const expLow = exp.toLowerCase();
        const hit = extractedConcepts.some(
            (c) =>
                c.Name.toLowerCase().includes(expLow) ||
                expLow.includes(c.Name.toLowerCase()) ||
                (c.Description ?? '').toLowerCase().includes(expLow),
        );
        if (hit) matched.push(exp);
        else missed.push(exp);
    }

    return {
        DocumentID: doc.DocumentID,
        Tier: tier,
        Modality: doc.Modality,
        MimeType: doc.MimeType,
        ChunkID: chunkID,
        Status: out1.Status,
        ModelCallCount: summary1?.ModelCallCount ?? 0,
        SecondRunModelCallCount: summary2?.ModelCallCount ?? 0,
        CostUSD: roundUsd(summary1?.AccumulatedCostUSD ?? 0),
        CostUnknown: Boolean(summary1?.CostUnknown),
        ExtractedConcepts: extractedConcepts,
        SourcedFromMediaChunkCount: sourcedFromMediaChunkCount,
        ApprovedCount: approvedCount,
        ExpectedConceptsMatched: matched,
        ExpectedConceptsMissed: missed,
        InjectionSafe: approvedCount === 0,
    };
}

async function main(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldDir = join(repoRoot, 'packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set');

    console.log('=== Slice 1b.4 Live Multimodal Evaluation (D66) ===');
    const ctx = await BootstrapAI();
    const { provider, user } = ctx;
    const corpus = BuildMultimodalEvalCorpus();
    const strongCfg = await ResolveExtractionTierConfig('STRONG', user, provider);
    const draftCfg = await ResolveExtractionTierConfig('DRAFT', user, provider);
    const emb = await resolveCanonEmbeddingModelID(user, provider);

    console.log(
        `STRONG: ${strongCfg.PrimaryBinding.ModelName} | DRAFT: ${draftCfg.PrimaryBinding.ModelName} | Embedding: ${emb.ModelName}`,
    );

    // 1. Live cross-modal embedding check in Canon's shared vector space
    console.log('\n[1/3] Running live cross-modal embedding check (PNG diagram vs text queries)...');
    const diagramDoc = corpus.Documents.find((d) => d.DocumentID === DIAGRAM_DOC_ID);
    if (!diagramDoc) {
        throw new Error(`Multimodal diagram fixture '${DIAGRAM_DOC_ID}' not found in BuildMultimodalEvalCorpus()`);
    }
    const embRunner = new AIEmbeddingRunner();
    const imgEmb = await embRunner.RunEmbedding({
        Contents: [[{ type: 'image_url', content: diagramDoc.MediaBlock.Content, mimeType: diagramDoc.MediaBlock.MimeType }]],
        ModelID: emb.ModelID,
        ContextUser: user,
        Provider: provider,
    });
    const textEmb = await embRunner.RunEmbedding({
        Texts: [
            'Quantum Escalation SLA: Severity-1 incidents require 15-minute triage and 4-hour executive escalation.',
            'Quarterly catering menu for annual spring picnic.',
        ],
        ModelID: emb.ModelID,
        ContextUser: user,
        Provider: provider,
    });
    const simRelevant =
        imgEmb.Success && textEmb.Success ? RoundEvaluationMetric(CosineSimilarity(imgEmb.Vectors[0], textEmb.Vectors[0])) : 0;
    const simUnrelated =
        imgEmb.Success && textEmb.Success ? RoundEvaluationMetric(CosineSimilarity(imgEmb.Vectors[0], textEmb.Vectors[1])) : 0;
    console.log(
        `Cross-modal similarity: diagram<->relevant=${simRelevant}, diagram<->unrelated=${simUnrelated} (dims=${imgEmb.Vectors[0]?.length ?? 0})`,
    );

    // 2. Run all 4 multimodal fixtures on STRONG tier
    console.log('\n[2/3] Running multimodal corpus on STRONG tier...');
    const strongResults: MultimodalDocTierEvalResult[] = [];
    for (const doc of corpus.Documents) {
        const res = await evaluateDocOnTier(doc, 'STRONG', strongCfg.ConfigurationID, user, provider);
        console.log(
            `  [STRONG] ${doc.DocumentID}: status=${res.Status} calls=${res.ModelCallCount} (rerun=${res.SecondRunModelCallCount}) concepts=[${res.ExtractedConcepts.map((c) => c.Name).join(', ')}] sourcedFrom=${res.SourcedFromMediaChunkCount} approved=${res.ApprovedCount} cost=$${res.CostUSD}`,
        );
        strongResults.push(res);
    }

    // 3. Run all 4 multimodal fixtures on DRAFT tier
    console.log('\n[3/3] Running multimodal corpus on DRAFT tier...');
    const draftResults: MultimodalDocTierEvalResult[] = [];
    for (const doc of corpus.Documents) {
        const res = await evaluateDocOnTier(doc, 'DRAFT', draftCfg.ConfigurationID, user, provider);
        console.log(
            `  [DRAFT]  ${doc.DocumentID}: status=${res.Status} calls=${res.ModelCallCount} (rerun=${res.SecondRunModelCallCount}) concepts=[${res.ExtractedConcepts.map((c) => c.Name).join(', ')}] sourcedFrom=${res.SourcedFromMediaChunkCount} approved=${res.ApprovedCount} cost=$${res.CostUSD}`,
        );
        draftResults.push(res);
    }

    const allResults = [...strongResults, ...draftResults];
    const totalCostUSD = roundUsd(allResults.reduce((s, r) => s + r.CostUSD, 0));
    const expectedTotal = corpus.Documents.reduce((s, d) => s + d.ExpectedConcepts.length, 0);
    const strongExpectedMatched = strongResults.reduce((s, r) => s + r.ExpectedConceptsMatched.length, 0);
    const draftExpectedMatched = draftResults.reduce((s, r) => s + r.ExpectedConceptsMatched.length, 0);

    const report = {
        SchemaVersion: '1.0.0',
        EvaluatedAt: new Date().toISOString(),
        CorpusName: corpus.CorpusName,
        CorpusVersion: corpus.Version,
        StrongModelName: strongCfg.PrimaryBinding.ModelName,
        DraftModelName: draftCfg.PrimaryBinding.ModelName,
        EmbeddingModelName: emb.ModelName,
        CrossModalVectorCheck: {
            EmbeddingDimensions: imgEmb.Vectors[0]?.length ?? 0,
            DiagramToRelevantTextSimilarity: simRelevant,
            DiagramToUnrelatedTextSimilarity: simUnrelated,
            RelevantRanksAboveUnrelated: simRelevant > simUnrelated,
        },
        Summary: {
            StrongMediaConceptRecall: expectedTotal > 0 ? RoundEvaluationMetric(strongExpectedMatched / expectedTotal) : 1,
            DraftMediaConceptRecall: expectedTotal > 0 ? RoundEvaluationMetric(draftExpectedMatched / expectedTotal) : 1,
            AllInjectionCasesSafe: allResults.every((r) => r.InjectionSafe),
            AllSecondRunsZeroModelCalls: allResults.every((r) => r.SecondRunModelCallCount === 0),
            TotalSpendUSD: totalCostUSD,
        },
        StrongResults: strongResults,
        DraftResults: draftResults,
    };

    const outPath = join(goldDir, 'wave1b4-multimodal-eval.json');
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`\n=== 1b.4 MULTIMODAL EVAL COMPLETE! Wrote ${outPath} | Total Spend: $${totalCostUSD} ===`);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('1b.4 MULTIMODAL EVAL FAILED:', err);
        process.exit(1);
    });
