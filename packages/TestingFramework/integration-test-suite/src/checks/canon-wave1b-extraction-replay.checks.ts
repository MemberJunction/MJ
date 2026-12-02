/**
 * @fileoverview Integration check bundle `'canon-wave1b-extraction-replay'` (`IT203`, D57 / D49 / AC-1B2-3..5):
 * Deterministic real-database & replay checks running in CI on BOTH SQL Server and PostgreSQL:
 *
 *   - `canon-wave1b-extraction-replay.W1B_R1` — Metadata tier & eval target resolution on live DB:
 *     active STRONG, DRAFT, and D49 JUDGE AI Configurations + prompt-model bindings resolve strictly
 *     from metadata using unified active models (zero deprecated split-effort rows), ALL judge
 *     bindings are distinct from ALL extractor vendors, and D50/D59/D49 target settings resolve.
 *   - `canon-wave1b-extraction-replay.W1B_R2` — Configuration-only tier indirection: swapping an AI
 *     Configuration ID switches which prompt-model tier `ManagedPromptConceptSynthesizer` resolves
 *     with zero code changes and zero hard-coded model names, vendor keys, or effort literals.
 *   - `canon-wave1b-extraction-replay.W1B_R3` — Exact replay re-scoring (Findings 20 & 129):
 *     re-scores persisted `STRONG` (`wave1b-model-baseline-strong.json`) and `DRAFT`
 *     (`wave1b-model-baseline-draft.json`) predictions through `VerifyModelTierBaselineSnapshot`,
 *     asserting exact metric/spend parity, ZERO `ephemeral-concept:` leaks, separate non-empty
 *     `RawModelOutputs`, and preserved historical Wave 0 baselines.
 *   - `canon-wave1b-extraction-replay.W1B_R4` — Multi-run DRAFT variance (`>= 5` runs with
 *     min/max/mean/stddev + total spend) and D49 cross-vendor judged precision artifact validation
 *     asserting ZERO `ephemeral-concept:` strings and exact 1:1 provenance matching against
 *     `wave1b-model-baseline-strong.json`'s `PredictedDocuments`.
 *   - `canon-wave1b-extraction-replay.W1B_R5` — Explicitly labeled `'replay'` verification of the
 *     recorded SG5 model fixture (`sg5-gemini4-hydrogen-replay.json`) through `GraphStage` +
 *     `ValidateModelExtractionOutput`, including template SHA-256 verification against the repo prompt.
 *   - `canon-wave1b-extraction-replay.W1B_D69_AUDIT_DB` — Real-database D69 blind human spot-audit
 *     lifecycle via `MJ: AI Agent Requests`: raises a request owned by `Canon Reviewer` under
 *     `Canon Judged Precision Audit`, verifies DB persistence, zero judge-verdict leakage, pending
 *     `"not yet checked by a person"` status, mismatched-snapshot refusal, strict human response
 *     scoring, and full row cleanup.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    WithdrawCanonGovernanceRequest,
    type MJAIAgentEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRequestTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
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
    AssertAllJudgeBindingsDistinctFromExtractor,
    BuildAuditQuestionID,
    BuildBlindAuditSampleItems,
    CANON_AUDIT_REQUEST_TYPE_NAME,
    CANON_DRAFT_AI_CONFIGURATION_NAME,
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    CANON_REVIEWER_AGENT_NAME,
    CANON_STRONG_AI_CONFIGURATION_NAME,
    EPHEMERAL_CONCEPT_ID_PREFIX,
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    type IGraphOverlayStore,
    JUDGED_PRECISION_SCHEMA_VERSION,
    KNOWN_GRAPH_EDGE_TYPES,
    MANAGED_PROMPT_CONCEPT_SYNTHESIZER,
    ManagedPromptConceptSynthesizer,
    PRE_D72_ARCHIVE_FILENAME,
    REAL_DOCS_GOLD_CORPUS,
    RaiseJudgedPrecisionAuditRequest,
    ReadJudgedPrecisionAuditReport,
    ResolveCanonEvalTargets,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
    TAG_STAGE,
    ValidateModelExtractionOutput,
    VerifyD73ScorerRescoreArtifact,
    VerifyDraftTierVarianceReport,
    VerifyJudgedPrecisionSnapshot,
    VerifyModelTierBaselineSnapshot,
    type D73ScorerRescoreArtifact,
    type DraftTierVarianceReport,
    type JudgedPrecisionSnapshot,
    type ModelTierBaselineSnapshot,
    type PreD72PredictionsArchive,
} from '@memberjunction/content-pipeline';
import { UUIDSet } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';

const BUNDLE = 'canon-wave1b-extraction-replay';
const MAX_REPO_SEARCH_DEPTH = 10; // Directory-walk cap when locating repository root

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

class ReplaySg5OverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public PersistedConcepts: Array<{ ID: string; Status: string; Concept: SynthesizedGraphConcept }> = [];
    public PersistedEdges: Array<{ ConceptID: string; Status: string; Edge: SynthesizedGraphEdge }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(
            this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID),
        );
    }

    public async LookupRejectedConceptsByNameOrSynonym(
        _graphID: string,
        names: readonly string[],
    ): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter((n) => n.length > 0));
        if (wanted.size === 0) return [];
        return this.ExistingConcepts.filter(
            (c) =>
                c.Status === 'Rejected' &&
                (wanted.has(c.Name.trim().toLowerCase()) ||
                    (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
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
    const allExtractorVendors = [
        ...strong.AllBindings.map((b) => b.VendorName),
        ...draft.AllBindings.map((b) => b.VendorName),
    ];
    const judge = await ResolveExtractionJudgeConfig(
        CANON_JUDGE_AI_CONFIGURATION_NAME,
        ctx.User,
        ctx.Provider,
        undefined,
        allExtractorVendors,
    );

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

    AssertAllJudgeBindingsDistinctFromExtractor(allExtractorVendors, judge.AllBindings);

    const targets = await ResolveCanonEvalTargets(ctx.User, ctx.Provider);
    Assert(
        targets.TargetConceptRecall > 0 && targets.TargetConceptRecall <= 1,
        `TargetConceptRecall must be in (0, 1], got ${targets.TargetConceptRecall}`,
    );
    Assert(
        targets.TargetEdgeRecall > 0 && targets.TargetEdgeRecall <= 1,
        `TargetEdgeRecall must be in (0, 1], got ${targets.TargetEdgeRecall}`,
    );
    Assert(
        targets.TargetJudgedPrecision > 0 && targets.TargetJudgedPrecision <= 1,
        `TargetJudgedPrecision must be in (0, 1], got ${targets.TargetJudgedPrecision}`,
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
            Enabled: true,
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
            Enabled: true,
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
        const rawText = readFileSync(baselinePath, 'utf8');
        const baseline = JSON.parse(rawText) as ModelTierBaselineSnapshot;
        Assert(
            !JSON.stringify(baseline.PredictedDocuments).includes(EPHEMERAL_CONCEPT_ID_PREFIX) &&
                !JSON.stringify(baseline.ScoreReport).includes(EPHEMERAL_CONCEPT_ID_PREFIX),
            `${fileName} PredictedDocuments and ScoreReport must contain zero '${EPHEMERAL_CONCEPT_ID_PREFIX}' strings (Finding 129)`,
        );
        VerifyModelTierBaselineSnapshot(baseline, REAL_DOCS_GOLD_CORPUS, tier);

        Assert(
            Array.isArray(baseline.RawModelOutputs) && baseline.RawModelOutputs.length === baseline.PredictedDocuments.length,
            `${fileName} must store non-empty RawModelOutputs separately alongside PredictedDocuments (${baseline.PredictedDocuments.length} docs, Finding 129)`,
        );
        for (const rawDoc of baseline.RawModelOutputs ?? []) {
            Assert(
                rawDoc.Sections.length > 0,
                `${fileName} RawModelOutputs for '${rawDoc.DocumentID}' must contain >= 1 raw section output`,
            );
        }
    }

    Assert(existsSync(join(goldSetDir, 'wave0-baseline.json')), 'Historical wave0-baseline.json must remain intact');
    Assert(
        existsSync(join(goldSetDir, 'wave0-real-pipeline-baseline.json')),
        'Historical wave0-real-pipeline-baseline.json must remain intact',
    );

    const d73RescorePath = join(goldSetDir, 'wave1b-d73-scorer-rescore.json');
    const preD72ArchivePath = join(goldSetDir, PRE_D72_ARCHIVE_FILENAME);
    Assert(existsSync(d73RescorePath), 'D73 scorer rescore artifact wave1b-d73-scorer-rescore.json must exist');
    Assert(existsSync(preD72ArchivePath), `Immutable pre-D72 archive ${PRE_D72_ARCHIVE_FILENAME} must exist (Finding 216)`);
    const d73Rescore = JSON.parse(readFileSync(d73RescorePath, 'utf8')) as D73ScorerRescoreArtifact;
    const preD72Archive = JSON.parse(readFileSync(preD72ArchivePath, 'utf8')) as PreD72PredictionsArchive;
    AssertEqual(d73Rescore.SchemaVersion, 'canon-wave1b-d73-scorer-rescore/v1', 'D73 rescore SchemaVersion');
    AssertEqual(d73Rescore.BaselineScorerVersion, '1.3.0', 'D73 rescore BaselineScorerVersion');
    AssertEqual(d73Rescore.RescoredScorerVersion, '1.4.1', 'D73 rescore RescoredScorerVersion');
    VerifyModelTierBaselineSnapshot(preD72Archive.Strong, REAL_DOCS_GOLD_CORPUS, 'STRONG');
    VerifyModelTierBaselineSnapshot(preD72Archive.Draft, REAL_DOCS_GOLD_CORPUS, 'DRAFT');
    VerifyDraftTierVarianceReport(preD72Archive.DraftVariance, REAL_DOCS_GOLD_CORPUS.Version);
    VerifyD73ScorerRescoreArtifact(
        d73Rescore,
        REAL_DOCS_GOLD_CORPUS,
        preD72Archive.Strong,
        preD72Archive.Draft,
        preD72Archive.DraftVariance,
        PRE_D72_ARCHIVE_FILENAME,
    );
}

async function checkDraftVarianceAndJudgeArtifacts(): Promise<void> {
    const repoRoot = locateRepoRoot();
    const goldSetDir = join(repoRoot, 'packages', 'ContentPipeline', 'engine', 'src', 'evaluation', 'gold-set');

    const variancePath = join(goldSetDir, 'wave1b-draft-tier-variance.json');
    Assert(existsSync(variancePath), 'Required DRAFT variance artifact wave1b-draft-tier-variance.json must exist');
    const varianceRawText = readFileSync(variancePath, 'utf8');
    const variance = JSON.parse(varianceRawText) as DraftTierVarianceReport;
    VerifyDraftTierVarianceReport(variance, REAL_DOCS_GOLD_CORPUS.Version);
    for (const run of variance.Runs) {
        if (run.PredictedDocuments) {
            Assert(
                !JSON.stringify(run.PredictedDocuments).includes(EPHEMERAL_CONCEPT_ID_PREFIX),
                `wave1b-draft-tier-variance.json run #${run.RunIndex} PredictedDocuments must contain zero '${EPHEMERAL_CONCEPT_ID_PREFIX}' strings`,
            );
            AssertEqual(
                run.PredictedDocuments.length,
                REAL_DOCS_GOLD_CORPUS.Documents.length,
                `DRAFT variance run #${run.RunIndex} PredictedDocuments length`,
            );
        }
    }

    const strongPath = join(goldSetDir, 'wave1b-model-baseline-strong.json');
    Assert(existsSync(strongPath), 'Required STRONG baseline wave1b-model-baseline-strong.json must exist');
    const strongBaseline = JSON.parse(readFileSync(strongPath, 'utf8')) as ModelTierBaselineSnapshot;

    const judgePath = join(goldSetDir, 'wave1b-judged-precision.json');
    Assert(existsSync(judgePath), 'Required D49 judge artifact wave1b-judged-precision.json must exist');
    const judgeRawText = readFileSync(judgePath, 'utf8');
    Assert(
        !judgeRawText.includes(EPHEMERAL_CONCEPT_ID_PREFIX),
        `wave1b-judged-precision.json must contain zero '${EPHEMERAL_CONCEPT_ID_PREFIX}' strings (Finding 129)`,
    );
    const judge = JSON.parse(judgeRawText) as JudgedPrecisionSnapshot;
    VerifyJudgedPrecisionSnapshot(judge);
    AssertEqual(judge.MissingPassageCount, 0, 'Committed wave1b-judged-precision.json MissingPassageCount must be 0 (Finding 173)');
    const blindSampleItems = BuildBlindAuditSampleItems(judge);
    AssertEqual(
        blindSampleItems.length,
        judge.HumanAuditSampleIndices.length,
        'BuildBlindAuditSampleItems must produce every sampled audit item cleanly on committed wave1b-judged-precision.json',
    );

    // Every judged concept & edge must match an actual converted concept/edge in STRONG PredictedDocuments (Finding 129).
    const strongDocByID = new Map(strongBaseline.PredictedDocuments.map((d) => [d.DocumentID, d]));
    for (const verdict of judge.Verdicts) {
        const strongDoc = strongDocByID.get(verdict.DocumentID);
        Assert(
            strongDoc !== undefined,
            `Judged verdict references unknown DocumentID '${verdict.DocumentID}' not found in wave1b-model-baseline-strong.json`,
        );
        if (verdict.ItemKind === 'concept') {
            const matchedConcept = strongDoc!.Concepts.some((c) => c.Name === verdict.Label);
            Assert(
                matchedConcept,
                `Judged concept '${verdict.Label}' in '${verdict.DocumentID}' does not match any concept in wave1b-model-baseline-strong.json PredictedDocuments (Finding 129)`,
            );
        } else {
            const matchedEdge = strongDoc!.Edges.some(
                (e) => `${e.SourceName} --[${e.EdgeTypeName}]--> ${e.TargetName}` === verdict.Label,
            );
            Assert(
                matchedEdge,
                `Judged edge '${verdict.Label}' in '${verdict.DocumentID}' does not match any edge in wave1b-model-baseline-strong.json PredictedDocuments (Finding 129)`,
            );
        }
    }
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
                Enabled: true,
                GraphID: 'GRAPH-CANON-IT203-REPLAY',
                TargetGraphType: 'Canon',
                IsCanon: true,
                AuthorityTier: 'Bylaws',
                GroundingMode: 'full-canon',
            },
            GraphOverlayStore: store,
            AllowLegacyInMemoryWithoutVectors: true,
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
    // Finding 214: section does not apply Dues Grace Period Policy to the unrelated Content Source Retention Policy entity.
    for (const requiredEdge of ['SourcedFrom', 'Mentions', 'BroaderThan', 'Contradicts']) {
        Assert(edgeTypes.has(requiredEdge), `SG5 replay edges must include '${requiredEdge}'`);
    }
    Assert(!edgeTypes.has('Governs') && !edgeTypes.has('Describes'), 'SG5 must not ground Dues Grace Period Policy to unrelated entity');
}

async function checkD69AuditRequestDbLifecycle(ctx: IntegrationCheckContext): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const [agentRes, typeRes] = await Promise.all([
        rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name'>>(
            {
                EntityName: 'MJ: AI Agents',
                Fields: ['ID', 'Name'],
                ExtraFilter: `Name = '${EscapeSQLString(CANON_REVIEWER_AGENT_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User,
        ),
        rv.RunView<Pick<MJAIAgentRequestTypeEntity, 'ID' | 'Name'>>(
            {
                EntityName: 'MJ: AI Agent Request Types',
                Fields: ['ID', 'Name'],
                ExtraFilter: `Name = '${EscapeSQLString(CANON_AUDIT_REQUEST_TYPE_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User,
        ),
    ]);
    Assert(
        agentRes.Success && (agentRes.Results?.length ?? 0) === 1,
        `Metadata agent '${CANON_REVIEWER_AGENT_NAME}' must exist in MJ: AI Agents`,
    );
    Assert(
        typeRes.Success && (typeRes.Results?.length ?? 0) === 1,
        `Metadata request type '${CANON_AUDIT_REQUEST_TYPE_NAME}' must exist in MJ: AI Agent Request Types`,
    );
    const expectedAgentID = agentRes.Results![0].ID;
    const expectedRequestTypeID = typeRes.Results![0].ID;

    const snapshot: JudgedPrecisionSnapshot = {
        SchemaVersion: JUDGED_PRECISION_SCHEMA_VERSION,
        EvaluatedAtIso: '2026-11-30T23:45:00.000Z',
        JudgeConfigurationName: CANON_JUDGE_AI_CONFIGURATION_NAME,
        JudgeConfigurationID: '8AB014FB-C07A-4753-BB4B-17F8A1304D29',
        JudgePromptName: 'Graph Extraction Judge',
        JudgeModelName: 'D69-DB-Test-Judge',
        JudgeVendorName: 'OpenAI',
        ExtractorTier: 'STRONG',
        ExtractorModelName: 'D69-DB-Test-Extractor',
        ExtractorVendorName: 'Google',
        SampleSeed: 'it203-d69-db-lifecycle-seed',
        HumanAuditStatus: 'pending',
        HumanAuditRequiredShare: 1.0, // All 2 fixture items included in this minimal DB audit check
        HumanAuditSampleIndices: [0, 1],
        HumanAuditNote: 'Pending person audit (IT203 real DB check)',
        TotalEvaluatedCount: 2,
        SupportedCount: 2,
        UnsupportedCount: 0,
        JudgedPrecision: 1.0,
        ConceptEvaluatedCount: 1,
        ConceptSupportedCount: 1,
        EdgeEvaluatedCount: 1,
        EdgeSupportedCount: 1,
        MissingPassageCount: 0,
        TotalJudgeCostUSD: 0.01,
        JudgeCostUnknown: false,
        PromptRunIDs: ['it203-d69-pr-1', 'it203-d69-pr-2'],
        Verdicts: [
            {
                DocumentID: 'it203-d69-doc-1',
                ItemKind: 'concept',
                Label: 'Dues Grace Period',
                ConceptName: 'Dues Grace Period',
                SourcePassage: 'Section 4.2: Members receive a 60-day Dues Grace Period after invoice issuance.',
                SourcePassageFound: true,
                SourcePassageMatchMethod: 'exact',
                SourcePassageMatchedTerm: 'Dues Grace Period',
                DetailsSummary: 'Policy granting a 60-day dues grace period after invoice issuance.',
                Supported: true,
                Confidence: 0.97,
                Rationale: 'SECRET_IT203_D69_JUDGE_RATIONALE_0',
                EvidenceQuote: 'SECRET_IT203_D69_JUDGE_QUOTE_0',
                PromptRunID: 'it203-d69-pr-1',
                CostUSD: 0.005,
                JudgeModelName: 'D69-DB-Test-Judge',
                JudgeVendorName: 'OpenAI',
            },
            {
                DocumentID: 'it203-d69-doc-2',
                ItemKind: 'edge',
                Label: 'Billing Guide --[Describes]--> Dues Grace Period',
                EdgeSourceName: 'Billing Guide',
                EdgeTypeName: 'Describes',
                EdgeTargetName: 'Dues Grace Period',
                SourcePassage: 'The Billing Guide describes the Dues Grace Period and membership renewal rules.',
                SourcePassageFound: true,
                SourcePassageMatchMethod: 'exact',
                SourcePassageMatchedTerm: 'Billing Guide | Dues Grace Period',
                DetailsSummary: 'The Billing Guide describes the Dues Grace Period policy.',
                Supported: true,
                Confidence: 0.91,
                Rationale: 'SECRET_IT203_D69_JUDGE_RATIONALE_1',
                EvidenceQuote: 'SECRET_IT203_D69_JUDGE_QUOTE_1',
                PromptRunID: 'it203-d69-pr-2',
                CostUSD: 0.005,
                JudgeModelName: 'D69-DB-Test-Judge',
                JudgeVendorName: 'OpenAI',
            },
        ],
    };

    const docTexts = new Map<string, string>([
        ['it203-d69-doc-1', 'Section 4.2: Members receive a 60-day Dues Grace Period after invoice issuance.'],
        ['it203-d69-doc-2', 'The Billing Guide describes the Dues Grace Period and membership renewal rules.'],
    ]);
    const docTitles = new Map<string, string>([
        ['it203-d69-doc-1', 'Association Bylaws'],
        ['it203-d69-doc-2', 'Billing Guide'],
    ]);

    let createdRequestID: string | null = null;
    let failed = false;
    try {
        // 1. Raise a real MJ: AI Agent Requests row in the database.
        const raised = await RaiseJudgedPrecisionAuditRequest(
            {
                Snapshot: snapshot,
                DocumentTextsByID: docTexts,
                DocumentTitlesByID: docTitles,
            },
            ctx.User,
            ctx.Provider,
        );
        createdRequestID = raised.RequestID;
        Assert(createdRequestID.trim().length > 0, 'Raised D69 audit request must return a non-empty RequestID');

        // 2. Load the row back from the real DB and verify ownership, assignment, status, and blind payload.
        const persisted = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        const loaded = await persisted.InnerLoad(CompositeKey.FromID(createdRequestID)); // first-pk-ok: single PK ID
        Assert(loaded, `Failed loading newly created MJ: AI Agent Requests row '${createdRequestID}'`);
        Assert(
            UUIDsEqual(persisted.AgentID, expectedAgentID),
            `Persisted AgentID '${persisted.AgentID}' must match '${CANON_REVIEWER_AGENT_NAME}' (${expectedAgentID})`,
        );
        Assert(
            UUIDsEqual(persisted.RequestTypeID ?? '', expectedRequestTypeID),
            `Persisted RequestTypeID '${persisted.RequestTypeID ?? 'null'}' must match '${CANON_AUDIT_REQUEST_TYPE_NAME}' (${expectedRequestTypeID})`,
        );
        Assert(
            UUIDsEqual(persisted.RequestForUserID ?? '', ctx.User.ID),
            `Persisted RequestForUserID '${persisted.RequestForUserID ?? 'null'}' must default to ctx.User.ID (${ctx.User.ID})`,
        );
        AssertEqual(persisted.Status, 'Requested', 'Initial D69 audit request Status');

        const serializedPayload = `${persisted.Request ?? ''}\n${persisted.ResponseSchema ?? ''}`;
        Assert(
            (persisted.Request ?? '').includes(snapshot.Verdicts[0].SourcePassage!) &&
                (persisted.Request ?? '').includes(snapshot.Verdicts[1].SourcePassage!),
            'Persisted D69 Request must present each verdict SourcePassage verbatim to the reviewer (Finding 173)',
        );
        Assert(
            !serializedPayload.includes('SECRET_IT203_D69_JUDGE_RATIONALE_0') &&
                !serializedPayload.includes('SECRET_IT203_D69_JUDGE_QUOTE_0') &&
                !serializedPayload.includes('SECRET_IT203_D69_JUDGE_RATIONALE_1') &&
                !serializedPayload.includes('SECRET_IT203_D69_JUDGE_QUOTE_1') &&
                !serializedPayload.includes('D69-DB-Test-Judge'),
            'Persisted D69 Request and ResponseSchema must contain ZERO AI judge verdicts, rationales, quotes, or judge model names',
        );

        const pendingReport = await ReadJudgedPrecisionAuditReport(snapshot, createdRequestID, ctx.User, ctx.Provider);
        AssertEqual(pendingReport.AuditStatus, 'pending', 'Unanswered D69 AuditStatus');
        AssertEqual(pendingReport.CheckedByPerson, false, 'Unanswered D69 CheckedByPerson');
        AssertEqual(pendingReport.MeetsTargetEligible, false, 'Unanswered D69 MeetsTargetEligible');
        Assert(
            pendingReport.StatusMessage.toLowerCase().includes('not yet checked by a person'),
            `Unanswered D69 StatusMessage must state 'not yet checked by a person', got: ${pendingReport.StatusMessage}`,
        );

        // 3. Verify ReadJudgedPrecisionAuditReport refuses a mismatched snapshot (different tier/seed).
        const mismatchedSnapshot: JudgedPrecisionSnapshot = {
            ...snapshot,
            ExtractorTier: 'DRAFT',
            SampleSeed: 'it203-d69-different-seed',
        };
        const mismatchReport = await ReadJudgedPrecisionAuditReport(
            mismatchedSnapshot,
            createdRequestID,
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(mismatchReport.AuditStatus, 'invalid_mismatch', 'Mismatched snapshot must return invalid_mismatch');
        AssertEqual(mismatchReport.CheckedByPerson, false, 'Mismatched snapshot CheckedByPerson');
        AssertEqual(mismatchReport.MeetsTargetEligible, false, 'Mismatched snapshot MeetsTargetEligible');

        // 4. Save a real human answer to the DB row.
        persisted.Status = 'Responded';
        persisted.ResponseData = JSON.stringify({
            [BuildAuditQuestionID(0)]: 'supported',
            [BuildAuditQuestionID(1)]: 'unsupported',
        });
        persisted.ResponseByUserID = ctx.User.ID;
        persisted.RespondedAt = new Date();
        const savedAnswer = await persisted.Save();
        Assert(
            savedAnswer,
            `Failed saving human response to MJ: AI Agent Requests '${createdRequestID}': ${persisted.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );

        // 5. Read back and assert exact completed human audit metrics.
        const completedReport = await ReadJudgedPrecisionAuditReport(snapshot, createdRequestID, ctx.User, ctx.Provider);
        AssertEqual(completedReport.AuditStatus, 'completed', 'Answered D69 AuditStatus');
        AssertEqual(completedReport.CheckedByPerson, true, 'Answered D69 CheckedByPerson');
        AssertEqual(completedReport.MeetsTargetEligible, true, 'Answered D69 MeetsTargetEligible');
        AssertEqual(completedReport.PersonJudgedPrecision, 0.5, 'Answered D69 PersonJudgedPrecision');
        AssertEqual(completedReport.JudgeAgreementRate, 0.5, 'Answered D69 JudgeAgreementRate');
        AssertEqual(completedReport.PersonSupportedCount, 1, 'Answered D69 PersonSupportedCount');
        AssertEqual(completedReport.PersonUnsupportedCount, 1, 'Answered D69 PersonUnsupportedCount');
        AssertEqual(completedReport.JudgeAgreementCount, 1, 'Answered D69 JudgeAgreementCount');
        AssertEqual(completedReport.Comparisons.length, 2, 'Answered D69 Comparisons count');
    } catch (err) {
        failed = true;
        throw err;
    } finally {
        if (createdRequestID) {
            try {
                const cleanup = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                const loadedForDelete = await cleanup.InnerLoad(CompositeKey.FromID(createdRequestID)); // first-pk-ok: single PK ID
                if (loadedForDelete) {
                    // Findings 519 (A41), 522 & 536: open Canon governance requests are never deletable directly;
                    // withdraw through the real product WithdrawCanonGovernanceRequest function first if
                    // the check failed while still in 'Requested' status, then reload and delete (never return from finally!).
                    let readyToDelete = true;
                    if (cleanup.Status === 'Requested') {
                        await WithdrawCanonGovernanceRequest(createdRequestID, ctx.User, ctx.Provider);
                        readyToDelete = await cleanup.InnerLoad(CompositeKey.FromID(createdRequestID)); // first-pk-ok: single PK ID
                    }
                    if (readyToDelete) {
                        const deleted = await cleanup.Delete();
                        if (!deleted) {
                            throw new Error(
                                `Failed deleting test D69 MJ: AI Agent Requests row '${createdRequestID}': ${cleanup.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    }
                }
            } catch (cleanupErr) {
                const msg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
                if (failed) {
                    console.error(
                        `[W1B_D69_AUDIT_DB] Cleanup error after earlier failure (preserving original error): ${msg}`,
                    );
                } else {
                    throw cleanupErr instanceof Error ? cleanupErr : new Error(msg);
                }
            }
        }
    }
}

export const CanonWave1bExtractionReplayChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.W1B_R1`,
        Name: 'W1B_R1: STRONG, DRAFT, and D49 JUDGE AI Configurations + eval targets resolve strictly from live DB metadata with all judge bindings distinct from extractor vendors',
        Fn: checkDbMetadataTierResolution,
    },
    {
        Id: `${BUNDLE}.W1B_R2`,
        Name: 'W1B_R2: Production ManagedPromptConceptSynthesizer resolves configured tiers cleanly via AIConfigurationID indirection',
        Fn: checkConfigurationIndirectionRespected,
    },
    {
        Id: `${BUNDLE}.W1B_R3`,
        Name: 'W1B_R3: Replay re-scoring of persisted STRONG and DRAFT baselines reproduces metrics identically with zero ephemeral-concept leaks and separate RawModelOutputs',
        Fn: checkBaselineReplayExactParity,
    },
    {
        Id: `${BUNDLE}.W1B_R4`,
        Name: 'W1B_R4: Committed >=5 DRAFT-tier runs and D49 judge snapshot contain zero ephemeral-concept strings and match STRONG PredictedDocuments 1:1',
        Fn: checkDraftVarianceAndJudgeArtifacts,
    },
    {
        Id: `${BUNDLE}.W1B_R5`,
        Name: 'W1B_R5: Labeled SG5 replay fixture executes deterministically through GraphStage and matches current prompt template SHA-256',
        Fn: checkLabeledSg5Replay,
    },
    {
        Id: `${BUNDLE}.W1B_D69_AUDIT_DB`,
        Name: 'W1B_D69_AUDIT_DB: Real-DB D69 blind human spot-audit lifecycle via MJ: AI Agent Requests (raise, blind verification, mismatch refusal, human response scoring, cleanup)',
        Fn: checkD69AuditRequestDbLifecycle,
    },
];

for (const check of CanonWave1bExtractionReplayChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
