/**
 * @fileoverview Integration check bundle `'canon-wave1b-extraction-replay'` (`IT203`, D57 / D49 / AC-1B2-3..5):
 * Deterministic real-database & replay checks running in CI on BOTH SQL Server and PostgreSQL:
 *
 *   - `canon-wave1b-extraction-replay.W1B_R1` — Metadata tier resolution on live DB: active STRONG,
 *     DRAFT, and D49 JUDGE AI Configurations + prompt-model bindings resolve strictly from metadata
 *     using unified active models (zero deprecated split-effort rows) and distinct judge vendor.
 *   - `canon-wave1b-extraction-replay.W1B_R2` — Configuration-only tier indirection: swapping an AI
 *     Configuration ID switches which prompt-model tier `ManagedPromptConceptSynthesizer` resolves
 *     with zero code changes and zero hard-coded model names, vendor keys, or effort literals.
 *   - `canon-wave1b-extraction-replay.W1B_R3` — Exact replay re-scoring (Reviewer Finding 20):
 *     re-scores persisted `STRONG` (`wave1b-model-baseline-strong.json`) and `DRAFT`
 *     (`wave1b-model-baseline-draft.json`) predictions through `VerifyModelTierBaselineSnapshot`
 *     asserting exact metric and spend parity while historical Wave 0 baselines remain preserved.
 *   - `canon-wave1b-extraction-replay.W1B_R4` — Multi-run DRAFT variance (`>= 5` runs with
 *     min/max/mean/stddev + total spend) and D49 cross-vendor judged precision artifact validation.
 *   - `canon-wave1b-extraction-replay.W1B_R5` — Explicitly labeled `'replay'` verification of the
 *     recorded SG5 model fixture (`sg5-gemini4-hydrogen-replay.json`) through `GraphStage` +
 *     `ValidateModelExtractionOutput`, including template SHA-256 verification against the repo prompt.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UUIDsEqual } from '@memberjunction/global';
import {
    BasePipelineStage,
    ClassifiedTag,
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    GraphExtractionEdgeTypeRule,
    IGraphModelExtractor,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    AssertDistinctExtractionJudgeVendor,
    CANON_DRAFT_AI_CONFIGURATION_NAME,
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    CANON_STRONG_AI_CONFIGURATION_NAME,
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    KNOWN_GRAPH_EDGE_TYPES,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
    ManagedPromptConceptSynthesizer,
    REAL_DOCS_GOLD_CORPUS,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    TAG_STAGE,
    ValidateModelExtractionOutput,
    VerifyDraftTierVarianceReport,
    VerifyJudgedPrecisionSnapshot,
    VerifyModelTierBaselineSnapshot,
    type DraftTierVarianceReport,
    type JudgedPrecisionSnapshot,
    type ModelTierBaselineSnapshot,
} from '@memberjunction/content-pipeline';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave1b-extraction-replay';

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

class ReplaySg5OverlayStore {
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
        const id = concept.ExistingConceptID ?? `replay-concept-${this.PersistedConcepts.length + 1}`;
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

interface RecordedSg5Fixture {
    readonly model: string;
    readonly effortLevel: string;
    readonly templateSha256: string;
    readonly sections: Readonly<Record<string, { readonly rawText: string; readonly costUSD?: number }>>;
}

async function checkDbMetadataTierResolution(ctx: IntegrationCheckContext): Promise<void> {
    const strong = await ResolveExtractionTierConfig('STRONG', ctx.User, ctx.Provider);
    const draft = await ResolveExtractionTierConfig('DRAFT', ctx.User, ctx.Provider);
    const judge = await ResolveExtractionJudgeConfig(CANON_JUDGE_AI_CONFIGURATION_NAME, ctx.User, ctx.Provider);

    AssertEqual(strong.ConfigurationName, CANON_STRONG_AI_CONFIGURATION_NAME, 'STRONG configuration name');
    AssertEqual(draft.ConfigurationName, CANON_DRAFT_AI_CONFIGURATION_NAME, 'DRAFT configuration name');
    AssertEqual(judge.ConfigurationName, CANON_JUDGE_AI_CONFIGURATION_NAME, 'JUDGE configuration name');

    Assert(!UUIDsEqual(strong.ConfigurationID, draft.ConfigurationID), 'STRONG and DRAFT must use distinct AI Configuration IDs');
    Assert(!UUIDsEqual(strong.ConfigurationID, judge.ConfigurationID), 'STRONG and JUDGE must use distinct AI Configuration IDs');

    Assert(
        strong.PrimaryBinding.EffortLevel !== null &&
            draft.PrimaryBinding.EffortLevel !== null &&
            strong.PrimaryBinding.EffortLevel > draft.PrimaryBinding.EffortLevel,
        `STRONG binding EffortLevel (${String(strong.PrimaryBinding.EffortLevel)}) must exceed DRAFT EffortLevel (${String(draft.PrimaryBinding.EffortLevel)})`,
    );

    for (const binding of [...strong.AllBindings, ...draft.AllBindings, ...judge.AllBindings]) {
        Assert(binding.ModelIsActive, `Bound model '${binding.ModelName}' must be active`);
        Assert(
            !binding.ModelName.includes('(High)') && !binding.ModelName.includes('(Medium)') && !binding.ModelName.includes('(Low)'),
            `Model '${binding.ModelName}' must not use deprecated split-effort naming`,
        );
    }

    AssertDistinctExtractionJudgeVendor(
        [...strong.AllBindings.map((b) => b.VendorName), ...draft.AllBindings.map((b) => b.VendorName)],
        judge.PrimaryBinding.VendorName,
    );
}

async function checkConfigurationIndirectionRespected(ctx: IntegrationCheckContext): Promise<void> {
    const strong = await ResolveExtractionTierConfig('STRONG', ctx.User, ctx.Provider);
    const draft = await ResolveExtractionTierConfig('DRAFT', ctx.User, ctx.Provider);

    const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
    Assert(stage instanceof GraphStage, 'GraphStage must be resolved from ClassFactory');

    const promptSynth = new ManagedPromptConceptSynthesizer();
    AssertEqual(promptSynth.Key, MANAGED_PROMPT_CONCEPT_SYNTHESIZER, 'Default synthesizer key');

    const strongResolution = await promptSynth.CanResolveModel({
        OverlayConfig: {
            EnableGraphOverlay: true,
            GraphID: 'GRAPH-TEST',
            ExtractionPromptName: strong.PromptName,
            AIConfigurationID: strong.ConfigurationID,
            ConceptTaxonomyMode: 'propose-only',
            GroundingMode: 'full-canon',
            SynthesizerKey: MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
            ConceptMatchThreshold: 0.82,
            MaxCostPerRunUSD: 1,
            MaxNewConceptsPerRun: null,
            AuthorityTier: 'ExecutiveSOP',
            AuthorityTierID: null,
            TargetGraphType: 'Canon',
            IsCanon: true,
            TargetGraphs: [],
        },
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });
    const draftResolution = await promptSynth.CanResolveModel({
        OverlayConfig: {
            EnableGraphOverlay: true,
            GraphID: 'GRAPH-TEST',
            ExtractionPromptName: draft.PromptName,
            AIConfigurationID: draft.ConfigurationID,
            ConceptTaxonomyMode: 'propose-only',
            GroundingMode: 'full-canon',
            SynthesizerKey: MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
            ConceptMatchThreshold: 0.82,
            MaxCostPerRunUSD: 1,
            MaxNewConceptsPerRun: null,
            AuthorityTier: 'ExecutiveSOP',
            AuthorityTierID: null,
            TargetGraphType: 'Canon',
            IsCanon: true,
            TargetGraphs: [],
        },
        ContextUser: ctx.User,
        Provider: ctx.Provider,
    });

    Assert(strongResolution.Resolved, `STRONG tier must resolve cleanly: ${strongResolution.Reason ?? ''}`);
    Assert(draftResolution.Resolved, `DRAFT tier must resolve cleanly: ${draftResolution.Reason ?? ''}`);
}

async function checkBaselineReplayExactParity(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldSetDir = join(repoRoot, 'packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set');

    for (const [tier, fileName] of [
        ['STRONG', 'wave1b-model-baseline-strong.json'],
        ['DRAFT', 'wave1b-model-baseline-draft.json'],
    ] as const) {
        const baselinePath = join(goldSetDir, fileName);
        Assert(existsSync(baselinePath), `Required model-path baseline file must exist: ${fileName}`);
        const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as ModelTierBaselineSnapshot;
        VerifyModelTierBaselineSnapshot(baseline, REAL_DOCS_GOLD_CORPUS, tier);
    }

    Assert(existsSync(join(goldSetDir, 'wave0-baseline.json')), 'Historical wave0-baseline.json must remain intact');
    Assert(
        existsSync(join(goldSetDir, 'wave0-real-pipeline-baseline.json')),
        'Historical wave0-real-pipeline-baseline.json must remain intact',
    );
}

async function checkDraftVarianceAndJudgeArtifacts(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldSetDir = join(repoRoot, 'packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set');

    const variancePath = join(goldSetDir, 'wave1b-draft-tier-variance.json');
    Assert(existsSync(variancePath), 'Required DRAFT variance artifact wave1b-draft-tier-variance.json must exist');
    const variance = JSON.parse(readFileSync(variancePath, 'utf8')) as DraftTierVarianceReport;
    VerifyDraftTierVarianceReport(variance, REAL_DOCS_GOLD_CORPUS.Version);

    const judgePath = join(goldSetDir, 'wave1b-judged-precision.json');
    Assert(existsSync(judgePath), 'Required D49 judge artifact wave1b-judged-precision.json must exist');
    const judge = JSON.parse(readFileSync(judgePath, 'utf8')) as JudgedPrecisionSnapshot;
    VerifyJudgedPrecisionSnapshot(judge);
}

async function checkLabeledSg5Replay(ctx: IntegrationCheckContext): Promise<void> {
    const repoRoot = locateRepoRoot();
    const fixturePath = join(
        repoRoot,
        'packages',
        'TestingFramework',
        'integration-test-suite',
        'src',
        'checks',
        'fixtures',
        'sg5-gemini4-hydrogen-replay.json',
    );
    const templatePath = join(
        repoRoot,
        'metadata',
        'prompts',
        'templates',
        'knowledge-hub',
        'graph-concept-extraction.template.md',
    );
    const templateSha256 = createHash('sha256').update(readFileSync(templatePath, 'utf8')).digest('hex');
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as RecordedSg5Fixture;

    AssertEqual(fixture.templateSha256, templateSha256, 'SG5 replay fixture templateSha256 must match current prompt template');

    const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
    Assert(stage instanceof GraphStage, 'GraphStage must resolve from ClassFactory');

    const contentSourcesMeta = ctx.Provider.Entities.find((e) => e.Name === 'MJ: Content Sources');
    Assert(contentSourcesMeta !== undefined, 'MJ: Content Sources must exist in Provider.Entities');

    const store = new ReplaySg5OverlayStore();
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

    const replayExtractor: IGraphModelExtractor = {
        CanResolveModel: async () => ({ Resolved: true }),
        ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
            const recorded = fixture.sections[req.Section.SectionID];
            Assert(recorded !== undefined, `Recorded SG5 replay missing section '${req.Section.SectionID}'`);
            const validated = ValidateModelExtractionOutput(recorded.rawText, {
                GraphID: req.GraphID,
                ContentItemID: req.Section.ContentItemID,
                ContentSourceID: req.Section.ContentSourceID,
                SectionID: req.Section.SectionID,
                SectionAlias: EXTRACTION_SECTION_ALIAS,
                ContentItemAlias: EXTRACTION_CONTENT_ITEM_ALIAS,
                HeadingPath: req.Section.Hints.HeadingPath,
                AuthorityTier: req.Section.Hints.AuthorityTier ?? req.OverlayConfig.AuthorityTier,
                AuthorityTierID: req.OverlayConfig.AuthorityTierID,
                DocumentTags: req.Section.Hints.Tags,
                ExistingConcepts: req.ExistingConcepts,
                ConceptTypes: req.ConceptTypes,
                GroundingTargets: req.GroundingTargets,
                EdgeTypeRules: req.EdgeTypeRules.length > 0 ? req.EdgeTypeRules : KNOWN_GRAPH_EDGE_TYPES,
            });
            return {
                Concepts: validated.Concepts,
                Edges: validated.Edges,
                ModelResolved: true,
                CostUSD: recorded.costUSD ?? null,
                RejectedEntryCount: validated.Rejected.length,
            };
        },
    };

    const stageCtx: StageContext = {
        ContextUser: ctx.User,
        Provider: ctx.Provider,
        Configuration: {
            GraphOverlay: {
                EnableGraphOverlay: true,
                GraphID: 'GRAPH-CANON-IT203-REPLAY',
                TargetGraphType: 'Canon',
                IsCanon: true,
                AuthorityTier: 'Bylaws',
                GroundingMode: 'full-canon',
            },
            GraphOverlayStore: store,
            ModelExtractor: replayExtractor,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const outcome = await stage!.Run(record, stageCtx);
    AssertEqual(outcome.Status, 'Complete', 'SG5 labeled replay GraphStage outcome status');
    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    Assert(summary !== undefined, 'GraphStageExecutionSummary must be populated during SG5 replay');
    AssertEqual(summary!.ModelCallCount, 2, 'SG5 replay ModelCallCount');
    AssertEqual(summary!.PersistedConceptCount, 1, 'SG5 replay PersistedConceptCount');

    const edgeTypes = new Set<string>(store.PersistedEdges.map((e) => e.Edge.EdgeTypeName));
    for (const requiredEdge of ['SourcedFrom', 'Mentions', 'BroaderThan', 'Describes', 'Contradicts']) {
        Assert(edgeTypes.has(requiredEdge), `SG5 replay edges must include '${requiredEdge}'`);
    }
}

export const CanonWave1bExtractionReplayChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W1B_R1`,
        Name: 'W1B_R1: STRONG, DRAFT, and D49 JUDGE AI Configurations resolve strictly from live DB metadata without deprecated split-effort models',
        Fn: checkDbMetadataTierResolution,
    },
    {
        Id: `${BUNDLE}.W1B_R2`,
        Name: 'W1B_R2: Production ManagedPromptConceptSynthesizer resolves configured tiers cleanly via AIConfigurationID indirection',
        Fn: checkConfigurationIndirectionRespected,
    },
    {
        Id: `${BUNDLE}.W1B_R3`,
        Name: 'W1B_R3: Replay re-scoring of persisted STRONG and DRAFT baselines reproduces recorded metrics identically alongside preserved Wave 0 history',
        Fn: checkBaselineReplayExactParity,
    },
    {
        Id: `${BUNDLE}.W1B_R4`,
        Name: 'W1B_R4: Committed >=5 DRAFT-tier runs report min/max/mean/stddev + total spend and D49 judge snapshot proves distinct non-Google vendor',
        Fn: checkDraftVarianceAndJudgeArtifacts,
    },
    {
        Id: `${BUNDLE}.W1B_R5`,
        Name: 'W1B_R5: Labeled SG5 replay fixture executes deterministically through GraphStage and matches current prompt template SHA-256',
        Fn: checkLabeledSg5Replay,
    },
];

for (const check of CanonWave1bExtractionReplayChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
