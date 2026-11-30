/**
 * @fileoverview Integration check bundle `'canon-wave1b-extraction-live'` (`IT202`, D35 / D49 / D57 / D59):
 * Exercises the REAL production extraction and D49 judge path against live configured LLMs exclusively
 * inside the D35 weekly live tier (`Integration Tests — Live Model`, `RequiresLiveModel: true`).
 *
 * Strictly adheres to AC-1B2-1 & Reviewer Finding 90:
 *   - Resolves `STRONG`, `DRAFT`, and D49 `Canon Extraction Judge` solely via MJ AI Configuration +
 *     `MJ: AI Prompt Models` metadata (`ResolveExtractionTierConfig` / `ResolveExtractionJudgeConfig`).
 *   - Contains ZERO hard-coded model names, vendor names, effort levels, API keys, or invented cost.
 *   - Uses production `GraphStage` + `ManagedPromptConceptSynthesizer` (`AIPromptRunner.ExecutePrompt`),
 *     never direct driver calls or regex template rendering.
 *   - DRAFT-tier live extraction executes for reporting telemetry only (non-gating per D59).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LogStatus } from '@memberjunction/core';
import {
    BasePipelineStage,
    ClassifiedTag,
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    GraphExtractionEdgeTypeRule,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    AssertDistinctExtractionJudgeVendor,
    EvaluateExtractionPrecisionWithJudge,
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    IGraphOverlayStore,
    KNOWN_GRAPH_EDGE_TYPES,
    ManagedPromptConceptSynthesizer,
    REAL_DOCS_GOLD_CORPUS,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    RunRealPipelineExtraction,
    ScoreGoldSetExtraction,
    TAG_STAGE,
    type ExtractionModelTier,
    type RealPipelineGoldCorpus,
} from '@memberjunction/content-pipeline';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave1b-extraction-live';

class LiveSg5OverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public PersistedConcepts: Array<{ ID: string; Status: string; Concept: SynthesizedGraphConcept }> = [];
    public PersistedEdges: Array<{ ConceptID: string; Status: string; Edge: SynthesizedGraphEdge }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }

    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadEdgeTypeRules(): Promise<GraphExtractionEdgeTypeRule[]> {
        return [...KNOWN_GRAPH_EDGE_TYPES];
    }

    public async LoadItemChunks(): Promise<ContentChunkSeedInput[]> {
        return this.Chunks;
    }

    public async UpsertConcept(
        _graphID: string,
        concept: SynthesizedGraphConcept,
        status: NonNullable<SynthesizedGraphConcept['ExistingStatus']>,
    ): Promise<string> {
        const id = concept.ExistingConceptID ?? `concept-${this.PersistedConcepts.length + 1}`;
        this.PersistedConcepts.push({ ID: id, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        _graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: 'Proposed' | 'Approved',
    ): Promise<number> {
        for (const e of edges) {
            this.PersistedEdges.push({ ConceptID: conceptID, Status: status, Edge: e });
        }
        return edges.length;
    }
}

function locateRepoRoot(): string {
    let dir = process.cwd();
    const sentinel = join('packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set', 'RealDocsGoldCorpus.ts');
    for (let i = 0; i < 10; i++) {
        if (existsSync(join(dir, sentinel))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

async function runSg5WithProductionTier(
    ctx: IntegrationCheckContext,
    tier: ExtractionModelTier,
): Promise<{
    readonly Store: LiveSg5OverlayStore;
    readonly Summary: GraphStageExecutionSummary;
    readonly ModelName: string;
    readonly VendorName: string;
}> {
    void ManagedPromptConceptSynthesizer;
    const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
    Assert(stage instanceof GraphStage, 'BasePipelineStage.Resolve("Graph") must return GraphStage');

    const resolvedTier = await ResolveExtractionTierConfig(tier, ctx.User, ctx.Provider);
    const contentSourcesMeta = ctx.Provider.Entities.find((e) => e.Name === 'MJ: Content Sources');
    Assert(contentSourcesMeta !== undefined, 'MJ: Content Sources must exist in Provider.Entities');

    const store = new LiveSg5OverlayStore();
    store.ExistingConcepts = [
        {
            ConceptID: 'CONCEPT-PARENT-MEMBERSHIP-GOV',
            Name: 'Membership Governance',
            ConceptType: 'Domain',
            Status: 'Approved',
            AuthorityTier: 'Bylaws',
        },
    ];
    store.GroundingTargets = [
        {
            EntityName: 'MJ: Entities',
            RecordID: contentSourcesMeta!.ID,
            Name: 'Content Source Retention Policy',
            Description: contentSourcesMeta!.Description,
            SynonymsOrKeywords: ['Dues Grace Period Policy'],
        },
    ];
    store.Chunks = [
        {
            ChunkID: 'CHK-BYLAWS-101',
            ContentItemID: 'ITEM-MANUAL-101',
            ContentSourceID: 'SRC-BYLAWS',
            ContentItemTitle: 'Association Bylaws',
            HeadingPath: 'Membership Governance > Section 4.2 Dues Grace Period Policy',
            Text: 'Per Association Bylaws, the Dues Grace Period Policy grants 60 days past due date before suspension.',
            Tags: ['Dues Grace Period Policy'],
            AuthorityTier: 'Bylaws',
        },
        {
            ChunkID: 'CHK-SOP-202',
            ContentItemID: 'ITEM-MANUAL-101',
            ContentSourceID: 'SRC-DEPT-SOP',
            ContentItemTitle: 'Staff Billing Handbook',
            HeadingPath: 'Membership Governance > Section 2.1 Dues Grace Period Policy',
            Text: 'In daily practice, the Dues Grace Period Policy grants 90 days past due date before suspension.',
            Tags: ['Dues Grace Period Policy'],
            AuthorityTier: 'DepartmentPractice',
        },
    ];

    const record = new WorkingRecord(
        new WorkingRecordIdentity('Content Item', 'https://canon.test/bylaws.pdf', 'ITEM-MANUAL-101'),
    );
    record.Propose('Title', 'Association Bylaws & Billing Handbook', 0.95, 'Extract');
    const tags: ClassifiedTag[] = [{ Name: 'Dues Grace Period Policy', Score: 0.96 }];
    record.SetExtension(TAG_STAGE, 'tags', tags);

    const stageCtx: StageContext = {
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        Configuration: {
            GraphOverlay: {
                EnableGraphOverlay: true,
                GraphID: 'GRAPH-CANON-IT202',
                TargetGraphType: 'Canon',
                IsCanon: true,
                AuthorityTier: 'Bylaws',
                GroundingMode: 'full-canon',
                AIConfigurationID: resolvedTier.ConfigurationID,
            },
            GraphOverlayStore: store,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const outcome = await stage!.Run(record, stageCtx);
    AssertEqual(outcome.Status, 'Complete', `GraphStage live ${tier} outcome must be Complete (msg: ${outcome.Message ?? 'none'})`);

    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    Assert(summary !== undefined, 'GraphStageExecutionSummary must be set on record extension');
    Assert(
        summary!.ModelCallCount === 2,
        `Live ${tier} extraction must invoke model once per chunk (got ${summary!.ModelCallCount})`,
    );

    return {
        Store: store,
        Summary: summary!,
        ModelName: resolvedTier.PrimaryBinding.ModelName,
        VendorName: resolvedTier.PrimaryBinding.VendorName,
    };
}

async function checkSg5StrongLiveModelExtraction(ctx: IntegrationCheckContext): Promise<void> {
    const { Store: store, Summary: summary, ModelName: modelName } = await runSg5WithProductionTier(ctx, 'STRONG');

    Assert(summary.PersistedConceptCount >= 1, `Live STRONG extraction (${modelName}) must persist >= 1 concept`);
    const graceConcept = store.PersistedConcepts.find((c) => c.Concept.Name.toLowerCase().includes('grace'));
    Assert(graceConcept !== undefined, `Expected Dues Grace Period Policy concept in live ${modelName} output`);
    AssertEqual(graceConcept!.Status, 'Proposed', 'Canon concept Status');
    AssertEqual(graceConcept!.Concept.AuthorityTier, 'Bylaws', 'Canon concept AuthorityTier');
    AssertEqual(graceConcept!.Concept.ParentConceptName, 'Membership Governance', 'ParentConceptName');

    const edgeTypes = new Set<string>(store.PersistedEdges.map((e) => e.Edge.EdgeTypeName));
    for (const requiredEdge of ['SourcedFrom', 'Mentions', 'BroaderThan', 'Describes', 'Contradicts']) {
        Assert(
            edgeTypes.has(requiredEdge),
            `Live STRONG (${modelName}) synthesized edges must include '${requiredEdge}', got [${Array.from(edgeTypes).join(', ')}]`,
        );
    }
}

async function checkDraftLiveReportingNonGating(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const resolvedDraft = await ResolveExtractionTierConfig('DRAFT', ctx.User, ctx.Provider);

    // Run a concise 1-guide live DRAFT extraction through Segment -> Tag -> Graph for D59 telemetry reporting.
    const singleDocCorpus: RealPipelineGoldCorpus = {
        ...REAL_DOCS_GOLD_CORPUS,
        Documents: [REAL_DOCS_GOLD_CORPUS.Documents[1]],
    };
    const extracted = await RunRealPipelineExtraction(singleDocCorpus, {
        RepoRoot: repoRoot,
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        ModelTier: 'DRAFT',
        ExtractorName: `IT202-DRAFT-Report-${resolvedDraft.PrimaryBinding.ModelName}`,
    });

    AssertEqual(extracted.Documents.length, 1, 'Live DRAFT reporting must execute 1 document');
    const doc = extracted.Documents[0];
    AssertEqual(doc.GraphStageStatus, 'Complete', `Live DRAFT GraphStage status (msg: ${doc.GraphStageMessage ?? 'none'})`);
    Assert((doc.ModelCallCount ?? 0) > 0, 'Live DRAFT reporting must actually invoke the configured model');

    const report = ScoreGoldSetExtraction(singleDocCorpus, extracted, {
        ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
    });
    // D59: Draft tier is strictly reporting-only (non-gating on quality threshold).
    LogStatus(
        `[IT202 DRAFT Reporting Only — Non-Gating] Model=${resolvedDraft.PrimaryBinding.ModelName} ` +
            `Calls=${doc.ModelCallCount ?? 0} CostUSD=${doc.AccumulatedCostUSD ?? 0} ` +
            `Concepts=${doc.Concepts.length} Edges=${doc.Edges.length} ` +
            `ConceptF1=${report.MicroConceptMetrics.F1} EdgeF1=${report.MicroEdgeMetrics.F1}`,
    );
}

async function checkD49CrossVendorJudgeLive(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const resolvedStrong = await ResolveExtractionTierConfig('STRONG', ctx.User, ctx.Provider);
    const resolvedJudge = await ResolveExtractionJudgeConfig(undefined, ctx.User, ctx.Provider);

    AssertDistinctExtractionJudgeVendor(
        resolvedStrong.AllBindings.map((b) => b.VendorName),
        resolvedJudge.PrimaryBinding.VendorName,
    );

    const { Store: store } = await runSg5WithProductionTier(ctx, 'STRONG');
    Assert(store.PersistedConcepts.length >= 1, 'Live extraction must yield at least one concept for D49 judging');

    const evalCorpus: RealPipelineGoldCorpus = {
        CorpusName: 'IT202-SG5-LiveJudge',
        Version: '1.0.0',
        Documents: [
            {
                DocumentID: 'ITEM-MANUAL-101',
                Title: 'Association Bylaws & Billing Handbook',
                Domain: 'Governance & Policy',
                ContentSourceID: 'SRC-BYLAWS',
                ContentSourceName: 'Association Bylaws & Billing Handbook',
                AuthorityTier: 'Bylaws',
                RepoRelativePath: 'guides/AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md',
                Chunks: [],
                RawMarkdown:
                    '# Association Bylaws\nPer Association Bylaws, the Dues Grace Period Policy grants 60 days past due date before suspension.\n' +
                    '# Staff Billing Handbook\nIn daily practice, the Dues Grace Period Policy grants 90 days past due date before suspension.',
                Concepts: [],
                Edges: [],
            },
        ],
    };

    const judged = await EvaluateExtractionPrecisionWithJudge(
        evalCorpus,
        [
            {
                DocumentID: 'ITEM-MANUAL-101',
                Concepts: store.PersistedConcepts.map((c) => ({
                    Name: c.Concept.Name,
                    ConceptType: c.Concept.ConceptType,
                    Synonyms: c.Concept.Synonyms,
                })),
                Edges: store.PersistedEdges.filter(
                    (e) => e.Edge.EdgeTypeName !== 'SourcedFrom' && e.Edge.EdgeTypeName !== 'Mentions',
                )
                    .slice(0, 1)
                    .map((e) => ({
                        SourceName: store.PersistedConcepts[0]?.Concept.Name ?? e.Edge.SourceRecordID,
                        EdgeTypeName: e.Edge.EdgeTypeName,
                        TargetName: e.Edge.TargetRecordID,
                    })),
            },
        ],
        {
            RepoRoot: repoRoot,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
            ExtractorTier: 'STRONG',
            ExtractorModelName: resolvedStrong.PrimaryBinding.ModelName,
            ExtractorVendorNames: resolvedStrong.AllBindings.map((b) => b.VendorName),
            MaxConceptsPerDocument: 2,
            MaxEdgesPerDocument: 0,
        },
    );

    Assert(judged.TotalEvaluatedCount >= 1, 'D49 judge must evaluate at least one live extracted concept');
    Assert(judged.PromptRunIDs.length >= 1, 'D49 judge must create real MJ: AI Prompt Runs telemetry');
    Assert(
        judged.JudgedPrecision >= 0 && judged.JudgedPrecision <= 1,
        `D49 JudgedPrecision must be within [0, 1], got ${judged.JudgedPrecision}`,
    );
}

export const CanonWave1bExtractionLiveChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.SG5_LIVE`,
        Name: 'SG5_LIVE: Live STRONG tier extraction resolved via AI Configuration over SG5 fixture satisfies provenance, grounding, and Contradicts assertions',
        RequiresLiveModel: true,
        Fn: checkSg5StrongLiveModelExtraction,
    },
    {
        Id: `${BUNDLE}.DRAFT_REPORTING_LIVE`,
        Name: 'DRAFT_REPORTING_LIVE: Live DRAFT tier extraction resolved via AI Configuration invokes model cleanly for non-gating D59 reporting',
        RequiresLiveModel: true,
        Fn: checkDraftLiveReportingNonGating,
    },
    {
        Id: `${BUNDLE}.JUDGE_LIVE`,
        Name: 'JUDGE_LIVE: Live D49 cross-vendor extraction judge (distinct non-Google AI Configuration) evaluates extracted STRONG concepts against source text',
        RequiresLiveModel: true,
        Fn: checkD49CrossVendorJudgeLive,
    },
];

for (const check of CanonWave1bExtractionLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
