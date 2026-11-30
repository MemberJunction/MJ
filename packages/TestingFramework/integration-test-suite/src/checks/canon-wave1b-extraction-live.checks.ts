/**
 * @fileoverview Integration check bundle `'canon-wave1b-extraction-live'` (`IT202`, `SG5_LIVE`):
 * Executes the exact SG5 fixture from `IT162` against a LIVE Gemini 4 Hydrogen model using the
 * production `Graph Concept Extraction` template (`metadata/prompts/templates/knowledge-hub/graph-concept-extraction.template.md`),
 * `ManagedPromptConceptSynthesizer.BuildPromptParams`, `ValidateModelExtractionOutput`, and `GraphStage`.
 *
 * Belongs to the `Integration Tests — Live Model` suite (`RequiresLiveModel: true`).
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GeminiLLM } from '@memberjunction/ai-gemini';
import { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import {
    BasePipelineStage,
    ClassifiedTag,
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    IGraphModelExtractor,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    IGraphOverlayStore,
    KNOWN_GRAPH_EDGE_TYPES,
    ManagedPromptConceptSynthesizer,
    TAG_STAGE,
    ValidateModelExtractionOutput,
} from '@memberjunction/content-pipeline';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
    SkipCheck,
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

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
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

function locateExtractionTemplatePath(): string {
    let dir = process.cwd();
    const rel = join('metadata', 'prompts', 'templates', 'knowledge-hub', 'graph-concept-extraction.template.md');
    for (let i = 0; i < 10; i++) {
        const candidate = join(dir, rel);
        if (existsSync(candidate)) {
            return candidate;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate extraction prompt template at ${rel}`);
}

type PromptTemplateScalar = string | number | boolean | null | undefined;

function renderTemplatePlaceholders(template: string, data: Record<string, PromptTemplateScalar | object>): string {
    return template.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (_m, key: string) => String(data[key] ?? ''));
}

async function checkSg5LiveModelExtraction(ctx: IntegrationCheckContext): Promise<void> {
    const apiKey = (process.env.AI_VENDOR_API_KEY__GeminiLLM ?? process.env.GEMINI_API_KEY ?? '').trim();
    if (!apiKey) {
        SkipCheck('Live Gemini API key (AI_VENDOR_API_KEY__GeminiLLM or GEMINI_API_KEY) is not configured');
    }

    const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
    Assert(stage instanceof GraphStage, 'BasePipelineStage.Resolve("Graph") must return GraphStage');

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

    const templateText = readFileSync(locateExtractionTemplatePath(), 'utf8');
    const synthesizer = new ManagedPromptConceptSynthesizer();
    const promptStub = { Name: 'Graph Concept Extraction' } as MJAIPromptEntityExtended;
    const llm = new GeminiLLM(apiKey);

    const liveExtractor: IGraphModelExtractor = {
        CanResolveModel: async () => ({ Resolved: true }),
        ExtractSection: async (req: ExtractSectionConceptsRequest): Promise<ExtractSectionConceptsResult> => {
            const params = synthesizer.BuildPromptParams(promptStub, req);
            const data = (params.data ?? {}) as Record<string, PromptTemplateScalar | object>;
            const renderedPrompt = renderTemplatePlaceholders(templateText, data);
            const result = await llm.ChatCompletion({
                model: 'gemini-4-hydrogen',
                effortLevel: 'low',
                temperature: 0,
                responseFormat: 'JSON',
                messages: [{ role: 'user', content: renderedPrompt }],
                cancellationToken: req.Signal,
            });
            Assert(result.success, `Live Gemini 4 Hydrogen extraction failed: ${result.errorMessage ?? 'unknown error'}`);
            const rawText = result.data?.choices?.[0]?.message?.content ?? '';
            const validated = ValidateModelExtractionOutput(rawText, {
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
                CostUSD: 0.002,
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
                GraphID: 'GRAPH-CANON-IT162',
                TargetGraphType: 'Canon',
                IsCanon: true,
                AuthorityTier: 'Bylaws',
                GroundingMode: 'full-canon',
            },
            GraphOverlayStore: store,
            ModelExtractor: liveExtractor,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };

    const outcome = await stage!.Run(record, stageCtx);
    AssertEqual(outcome.Status, 'Complete', 'GraphStage live-model outcome status');

    const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
    Assert(summary !== undefined, 'GraphStageExecutionSummary must be set on record extension');
    AssertEqual(summary!.ModelCallCount, 2, 'Live model must be called once per chunk');
    AssertEqual(summary!.PersistedConceptCount, 1, 'PersistedConceptCount');

    const saved = store.PersistedConcepts[0];
    AssertEqual(saved.Status, 'Proposed', 'Canon concept Status');
    AssertEqual(saved.Concept.AuthorityTier, 'Bylaws', 'Canon concept AuthorityTier');
    AssertEqual(saved.Concept.ParentConceptName, 'Membership Governance', 'ParentConceptName');

    const edgeTypes = new Set<string>(store.PersistedEdges.map((e) => e.Edge.EdgeTypeName));
    for (const requiredEdge of ['SourcedFrom', 'Mentions', 'BroaderThan', 'Describes', 'Contradicts']) {
        Assert(
            edgeTypes.has(requiredEdge),
            `Live-model synthesized edges must include '${requiredEdge}', got [${Array.from(edgeTypes).join(', ')}]`,
        );
    }
}

export const CanonWave1bExtractionLiveChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.SG5_LIVE`,
        Name: 'SG5_LIVE: Live Gemini 4 Hydrogen extraction over the SG5 fixture satisfies all SG5 provenance, grounding, and Contradicts assertions',
        RequiresLiveModel: true,
        Fn: checkSg5LiveModelExtraction,
    },
];

for (const check of CanonWave1bExtractionLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
