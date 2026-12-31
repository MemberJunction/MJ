import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as MJCore from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    BasePipelineStage,
    ClassifiedTag,
    ContentChunkSeedInput,
    ExistingGraphConceptSeed,
    ExtractSectionConceptsRequest,
    ExtractSectionConceptsResult,
    FatalStageError,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphTypeDescriptor,
    IGraphModelExtractor,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
    WorkingRecord,
    WorkingRecordIdentity,
} from '@memberjunction/content-pipeline-base';
import {
    GRAPH_STAGE,
    GraphStage,
    GraphStageExecutionSummary,
    IGraphOverlayStore,
} from '../stages/GraphStage.js';
import { EntityGraphOverlayStore } from '../stages/EntityGraphOverlayStore.js';
import {
    GRAPH_FATAL_REASON_ATTRIBUTE,
    GRAPH_RETRY_COUNT_ATTRIBUTE,
    GRAPH_STATE_ATTRIBUTE,
    PersistGraphItemOutcome,
    SaveGraphItemRetry,
} from '../stages/GraphStageItemState.js';
import { TAG_STAGE } from '../stages/TagStage.js';

const CANON_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'GT-CANON',
    Name: 'Canon',
    IsCanon: true,
    Rank: 10,
    DefaultAuthorityTierID: 'TIER-SOP',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'full-canon',
};

const KNOWLEDGE_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'GT-KNOWLEDGE',
    Name: 'Knowledge',
    IsCanon: false,
    Rank: 20,
    DefaultAuthorityTierID: 'TIER-REF',
    DefaultConceptTaxonomyMode: 'auto-grow',
    DefaultGroundingMode: 'none',
};

class InMemoryGraphOverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [];
    /** Seeded authority tiers as a fixture: the stage must get them only from the store. */
    public AuthorityTiers: GraphAuthorityTierDescriptor[] = [
        { ID: 'TIER-BYLAWS', Name: 'Bylaws', Rank: 100 },
        { ID: 'TIER-BOARD', Name: 'Board Policy', Rank: 80 },
        { ID: 'TIER-SOP', Name: 'Executive SOP', Rank: 60 },
        { ID: 'TIER-DEPT', Name: 'Department Practice', Rank: 40 },
        { ID: 'TIER-REF', Name: 'Reference', Rank: 20 },
    ];
    /** Graph type per graph ID; a graph whose ID mentions CANON is a Canon graph. */
    public GraphTypeFor(graphID: string): GraphTypeDescriptor {
        return graphID.includes('CANON') ? CANON_GRAPH_TYPE : KNOWLEDGE_GRAPH_TYPE;
    }
    public ConceptTypes: GraphConceptTypeDescriptor[] = [
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000001', Name: 'Policy', Rank: 10 },
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000002', Name: 'Metric', Rank: 20 },
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000003', Name: 'Process', Rank: 30 },
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000004', Name: 'Role', Rank: 40 },
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000005', Name: 'Domain', Rank: 50 },
        { ID: 'B2F6C8D1-5E22-4A3B-9D81-200000000006', Name: 'Term', Rank: 60 },
    ];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public CustomChunks?: ContentChunkSeedInput[];
    public SavedConcepts: Array<{
        ID: string;
        GraphID: string;
        Status: 'Proposed' | 'Approved';
        Concept: SynthesizedGraphConcept;
    }> = [];
    public SavedEdges: Array<{
        GraphID: string;
        ConceptID: string;
        Status: 'Proposed' | 'Approved';
        Edge: SynthesizedGraphEdge;
    }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }
    /** In-memory test store with no readers to keep apart: every concept counts as readable (finding 82). */
    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanonGraph: boolean,
        _contentItemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return this.ConceptTypes;
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return this.AuthorityTiers;
    }

    public async LoadGraphType(graphID: string): Promise<GraphTypeDescriptor | null> {
        return this.GraphTypeFor(graphID);
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadItemChunks(
        contentItemID: string,
        contentSourceID: string,
        contentItemTitle: string | null,
        tags: readonly string[],
        authorityTier: ContentChunkSeedInput['AuthorityTier'],
    ): Promise<ContentChunkSeedInput[]> {
        if (this.CustomChunks) {
            return this.CustomChunks;
        }
        return [
            {
                ChunkID: `${contentItemID}#chunk-0`,
                ContentItemID: contentItemID,
                ContentSourceID: contentSourceID,
                ContentItemTitle: contentItemTitle,
                Text: 'Default chunk text',
                Tags: tags,
                AuthorityTier: authorityTier,
            },
        ];
    }

    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet(this.ExistingConcepts.filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }

    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
        return this.ExistingConcepts.filter(
            (c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
    }

    public async UpsertConcept(
        graphID: string,
        concept: SynthesizedGraphConcept,
        status: 'Proposed' | 'Approved',
    ): Promise<string> {
        const id =
            concept.ExistingConceptID ??
            `concept-${this.SavedConcepts.length + 1}-${concept.Name.toLowerCase().replace(/\s+/g, '-')}`;
        this.SavedConcepts.push({ ID: id, GraphID: graphID, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: 'Proposed' | 'Approved',
    ): Promise<number> {
        for (const edge of edges) {
            this.SavedEdges.push({ GraphID: graphID, ConceptID: conceptID, Status: status, Edge: edge });
        }
        return edges.length;
    }
}

function buildStageContext(
    configuration: Record<string, unknown> = {},
    isTest = false,
): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {
            RunView: async () => ({ Success: true, Results: [] }),
        } as never,
        Configuration: {
            AllowLegacyInMemoryWithoutVectors: true,
            ...configuration,
        },
        IsTest: isTest,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

function buildWorkingItemWithChunks(
    chunks: Array<{ text: string; decorator?: string; recordId?: string }>,
    tags: ClassifiedTag[] = [],
): WorkingRecord {
    const item = new WorkingRecord(
        new WorkingRecordIdentity('Content Item', 'https://canon.test/manual.pdf', 'ITEM-MANUAL-1'),
    );
    item.Propose('Title', 'Governance & Membership Manual', 0.9, 'Extract');
    item.Propose('Text', chunks.map((c) => c.text).join('\n\n'), 0.9, 'Extract');

    chunks.forEach((c, idx) => {
        const child = new WorkingRecord(
            new WorkingRecordIdentity(
                'Content Item Chunk',
                `https://canon.test/manual.pdf#segment-${idx}`,
                c.recordId ?? `CHUNK-${idx + 1}`,
            ),
        );
        child.SetExtension('Pipeline', 'columns', { Sequence: idx });
        child.Propose('Text', c.text, 0.9, 'Segment');
        if (c.decorator) {
            child.Propose('Decorator', c.decorator, 0.9, 'Segment');
        }
        item.AddChild(child);
    });

    if (tags.length > 0) {
        item.SetExtension(TAG_STAGE, 'tags', tags);
    }

    return item;
}

function makeStubExtractor(
    handler: (req: ExtractSectionConceptsRequest) => Omit<ExtractSectionConceptsResult, 'ModelResolved'> | null,
): IGraphModelExtractor {
    return {
        CanResolveModel: async () => ({ Resolved: true }),
        ExtractSection: async (req) => {
            const out = handler(req);
            if (!out) {
                return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
            }
            return { ...out, ModelResolved: true, CostUSD: out.CostUSD ?? 0.001 };
        },
    };
}

describe('GraphStage (@memberjunction/content-pipeline)', () => {
    let store: InMemoryGraphOverlayStore;

    beforeEach(() => {
        store = new InMemoryGraphOverlayStore();
        GraphStage.SetDefaultStore(null);
    });

    it('resolves via BasePipelineStage.Resolve("Graph")', () => {
        const resolved = BasePipelineStage.Resolve(GRAPH_STAGE);
        expect(resolved).toBeInstanceOf(GraphStage);
        expect(resolved?.Name).toBe('Graph');
    });

    it('skips when EnableGraphOverlay is false or GraphID is unset', async () => {
        const stage = new GraphStage();
        const record = buildWorkingItemWithChunks([
            { text: 'Members must renew within 30 days.', decorator: 'Section 1 > Grace Period' },
        ]);

        const disabledOutcome = await stage.Run(record, buildStageContext({ GraphOverlayStore: store }));
        expect(disabledOutcome.Status).toBe('Skipped');

        const missingGraphIdOutcome = await stage.Run(
            record,
            buildStageContext({
                GraphOverlayStore: store,
                GraphOverlay: {
                    Enabled: true,
                },
            }),
        );
        expect(missingGraphIdOutcome.Status).toBe('Skipped');
    });

    it('synthesizes Proposed Canon GraphConcepts, schema grounding edges, and Contradicts edges in Canon mode', async () => {
        store.GroundingTargets = [
            {
                EntityName: 'MJ: Entities',
                RecordID: 'ENTITY-MEMBERSHIP',
                Name: 'Membership Grace Period',
                Description: 'Tracks member renewal grace window and expiration dates',
            },
            {
                EntityName: 'MJ: Queries',
                RecordID: 'QUERY-GRACE-PERIOD',
                Name: 'Membership Grace Period Metrics',
                Description: 'Calculates active members inside the grace period',
            },
        ];

        store.CustomChunks = [
            {
                ChunkID: 'CHUNK-BYLAWS-1',
                ContentItemID: 'ITEM-MANUAL-1',
                ContentSourceID: 'SOURCE-BYLAWS',
                ContentItemTitle: 'Association Bylaws',
                HeadingPath: 'Article IV > Membership Grace Period',
                Text: 'Under the Bylaws, the Membership Grace Period is 60 days after invoice due date before suspension.',
                Tags: ['Membership Grace Period'],
                AuthorityTier: 'Bylaws',
            },
            {
                ChunkID: 'CHUNK-SOP-2',
                ContentItemID: 'ITEM-MANUAL-1',
                ContentSourceID: 'SOURCE-SOP',
                ContentItemTitle: 'Billing Practice Guide',
                HeadingPath: 'Billing Guide > Membership Grace Period',
                Text: 'In billing practice, the Membership Grace Period is 30 days after invoice due date before suspension.',
                Tags: ['Membership Grace Period'],
                AuthorityTier: 'DepartmentPractice',
            },
        ];

        const stage = new GraphStage();
        const record = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', 'https://canon.test/manual.pdf', 'ITEM-MANUAL-1'),
        );
        record.Propose('Title', 'Governance & Membership Manual', 0.9, 'Extract');
        record.SetExtension(TAG_STAGE, 'tags', [{ Name: 'Membership Grace Period', Score: 0.95 }]);

        const graceExtractor = makeStubExtractor((req) => {
            if (req.Section.SectionID === 'CHUNK-SOP-2') {
                return {
                    Concepts: [],
                    Edges: [
                        {
                            EdgeTypeName: 'Contradicts',
                            SourceEntityName: 'MJ: Graph Concepts',
                            SourceRecordID: 'concept:Membership Grace Period',
                            TargetEntityName: 'MJ: Content Item Chunks',
                            TargetRecordID: 'CHUNK-SOP-2',
                            Weight: 0.9,
                            Confidence: 0.85,
                            Origin: 'Inferred',
                            Description: 'SOP chunk specifies 30 days vs Bylaws 60 days',
                        },
                    ],
                };
            }
            return {
                Concepts: [
                    {
                        Name: 'Membership Grace Period',
                        ConceptType: 'Policy',
                        AuthorityTier: 'Bylaws',
                        Description: 'Members have 60 days after due date before suspension.',
                        Specification: '60 days per Bylaws; SOP conflict flagged.',
                        Synonyms: ['Grace Window', ...(req.Section.Hints.Tags ?? [])],
                        Confidence: 0.92,
                        Citations: [],
                    },
                ],
                Edges: [
                    {
                        EdgeTypeName: 'SourcedFrom',
                        SourceEntityName: 'MJ: Graph Concepts',
                        SourceRecordID: 'concept:Membership Grace Period',
                        TargetEntityName: 'MJ: Content Item Chunks',
                        TargetRecordID: 'CHUNK-BYLAWS-1',
                        Weight: 1,
                        Confidence: 1,
                        Origin: 'Inferred',
                        Description: 'Sourced from Bylaws chunk',
                    },
                    {
                        EdgeTypeName: 'Mentions',
                        SourceEntityName: 'MJ: Content Items',
                        SourceRecordID: 'ITEM-MANUAL-1',
                        TargetEntityName: 'MJ: Graph Concepts',
                        TargetRecordID: 'concept:Membership Grace Period',
                        Weight: 0.92,
                        Confidence: 0.92,
                        Origin: 'Inferred',
                        Description: 'Manual mentions concept',
                    },
                    {
                        EdgeTypeName: 'Describes',
                        SourceEntityName: 'MJ: Entities',
                        SourceRecordID: 'ENTITY-MEMBERSHIP',
                        TargetEntityName: 'MJ: Graph Concepts',
                        TargetRecordID: 'concept:Membership Grace Period',
                        Weight: 0.9,
                        Confidence: 0.9,
                        Origin: 'Inferred',
                        Description: 'Entity describes Membership Grace Period',
                    },
                ],
            };
        });

        const outcome = await stage.Run(
            record,
            buildStageContext({
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'GRAPH-CANON-1',
                    TargetGraphType: 'Canon',
                    AuthorityTier: 'Bylaws',
                    GroundingMode: 'full-canon',
                },
                GraphOverlayStore: store,
                ModelExtractor: graceExtractor,
            }),
        );

        expect(outcome.Status).toBe('Complete');
        expect(store.SavedConcepts.length).toBeGreaterThanOrEqual(1);

        const graceConcept = store.SavedConcepts.find((c) =>
            c.Concept.Name.toLowerCase().includes('grace period'),
        );
        expect(graceConcept).toBeDefined();
        // Wave 1b invariant: newly extracted concepts always start as 'Proposed' and document tags never enter Synonyms
        expect(graceConcept!.Status).toBe('Proposed');
        expect(graceConcept!.Concept.AuthorityTier).toBe('Bylaws');
        expect(graceConcept!.Concept.Synonyms).toEqual(['Grace Window']);

        const edgeTypes = store.SavedEdges.map((e) => e.Edge.EdgeTypeName);
        expect(edgeTypes).toContain('SourcedFrom');
        expect(edgeTypes).toContain('Mentions');
        expect(edgeTypes).toContain('Describes');
        expect(edgeTypes).toContain('Contradicts');

        // Grounding edges run artifact -> concept: the entity describes the concept, not the reverse.
        const describes = store.SavedEdges.filter((e) => e.Edge.EdgeTypeName === 'Describes').map((e) => e.Edge);
        expect(describes.length).toBeGreaterThan(0);
        for (const edge of describes) {
            expect(edge.SourceEntityName).toBe('MJ: Entities');
            expect(edge.TargetEntityName).toBe('MJ: Graph Concepts');
        }

        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        expect(summary).toBeDefined();
        expect(summary!.PersistedConceptCount).toBe(store.SavedConcepts.length);
    });

    it('always writes Proposed concepts even in Knowledge Graph auto-grow mode and binds existing concepts', async () => {
        store.ExistingConcepts = [
            {
                ConceptID: 'EXISTING-CONCEPT-ARR',
                Name: 'Net Retention Rate',
                ConceptType: 'Metric',
                Synonyms: ['NRR'],
                AuthorityTier: 'ExecutiveSOP',
            },
        ];

        const stage = new GraphStage();
        const record = buildWorkingItemWithChunks(
            [
                {
                    recordId: 'CHUNK-NRR-1',
                    decorator: 'Metrics > Net Retention Rate',
                    text: 'Net Retention Rate (NRR) measures recurring revenue retained from existing cohorts over 12 months.',
                },
            ],
            [],
        );

        const nrrExtractor = makeStubExtractor(() => ({
            Concepts: [
                {
                    ExistingConceptID: 'EXISTING-CONCEPT-ARR',
                    Name: 'Net Retention Rate',
                    ConceptType: 'Metric',
                    Description: 'Recurring revenue retention rate.',
                    Specification: 'Measured over 12 months.',
                    Synonyms: ['NRR'],
                    AuthorityTier: 'ExecutiveSOP',
                    Confidence: 0.95,
                    Citations: [],
                },
            ],
            Edges: [],
        }));

        const outcome = await stage.Run(
            record,
            buildStageContext({
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'GRAPH-KNOWLEDGE-1',
                    TargetGraphType: 'Knowledge',
                    ConceptTaxonomyMode: 'auto-grow',
                },
                GraphOverlayStore: store,
                ModelExtractor: nrrExtractor,
            }),
        );

        expect(outcome.Status).toBe('Complete');
        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary');
        expect(summary).toBeDefined();
        // The existing row is bound to, never rewritten, and no other concept row is written for it (findings 84 and 108).
        expect(store.SavedConcepts.length).toBe(1);
        expect(store.SavedConcepts[0].ID).toBe('EXISTING-CONCEPT-ARR');
        expect(store.SavedConcepts.every((c) => c.Status === 'Proposed')).toBe(true);
        expect(summary!.ProcessedSectionCount).toBe(1);
    });

    it('honors AbortSignal cancellation, dry-run IsTest mode, DefaultStore registration, rejection of a self-loop Broader Than edge, and schema-and-queries grounding filter', async () => {
        const stage = new GraphStage();
        GraphStage.SetDefaultStore(store);
        expect(GraphStage.GetDefaultStore()).toBe(store);

        // 1. AbortSignal aborted before Run -> Retry
        const abortedController = new AbortController();
        abortedController.abort();
        const abortedCtx = {
            ...buildStageContext({
                GraphOverlay: { Enabled: true, GraphID: 'GRAPH-1' },
                ModelExtractor: makeStubExtractor(() => null),
            }),
            Signal: abortedController.signal,
        };
        const retryOutcome = await stage.Run(
            buildWorkingItemWithChunks([{ text: 'Sample chunk', decorator: 'Parent > Child Topic' }]),
            abortedCtx,
        );
        expect(retryOutcome.Status).toBe('Retry');

        // 2. Fallback to raw record Text when no child chunks exist, in dry-run (IsTest = true) with schema-and-queries mode
        store.CustomChunks = undefined;
        store.GroundingTargets = [
            {
                EntityName: 'MJ: Queries',
                RecordID: 'QRY-DUES-REVENUE',
                Name: 'Annual Dues Revenue Summary',
                SynonymsOrKeywords: ['Annual Dues Assessment'],
            },
            {
                EntityName: 'MJ: Actions',
                RecordID: 'ACT-BILL-DUES',
                Name: 'Generate Annual Dues Invoice',
                SynonymsOrKeywords: ['Annual Dues Assessment'],
            },
        ];

        const standaloneItem = new WorkingRecord(
            new WorkingRecordIdentity('Content Item', 'https://canon.test/bylaws-text.md'),
        );
        standaloneItem.Propose('Title', 'Bylaws Schedule A');
        standaloneItem.Propose('Decorator', 'Membership Governance > Annual Dues Assessment');
        standaloneItem.Propose(
            'Text',
            'Annual Dues Assessment is calculated on January 1 based on organizational tier.',
        );

        const duesExtractor = makeStubExtractor(() => ({
            Concepts: [
                {
                    Name: 'Annual Dues Assessment',
                    ConceptType: 'Term',
                    ConceptTypeID: 'B2F6C8D1-5E22-4A3B-9D81-200000000006',
                    ParentConceptName: 'Membership Governance',
                    Description: 'Calculated on January 1.',
                    Specification: 'Tier-based assessment.',
                    Synonyms: [],
                    AuthorityTier: null,
                    Confidence: 0.88,
                    Citations: [],
                },
            ],
            Edges: [
                {
                    EdgeTypeName: 'BroaderThan',
                    SourceEntityName: 'MJ: Graph Concepts',
                    SourceRecordID: 'concept:Annual Dues Assessment',
                    TargetEntityName: 'MJ: Graph Concepts',
                    TargetRecordID: 'concept:Annual Dues Assessment',
                    Weight: 0.9,
                    Confidence: 0.85,
                    Origin: 'Inferred',
                    Description: 'Broader membership governance link',
                },
                {
                    EdgeTypeName: 'Measures',
                    SourceEntityName: 'MJ: Queries',
                    SourceRecordID: 'QRY-DUES-REVENUE',
                    TargetEntityName: 'MJ: Graph Concepts',
                    TargetRecordID: 'concept:Annual Dues Assessment',
                    Weight: 0.9,
                    Confidence: 0.9,
                    Origin: 'Inferred',
                    Description: 'Query measures Annual Dues Assessment',
                },
            ],
        }));

        const dryRunOutcome = await stage.Run(
            standaloneItem,
            buildStageContext(
                {
                    GraphOverlay: {
                        Enabled: true,
                        GraphID: 'GRAPH-DRY-RUN',
                        TargetGraphType: 'Canon',
                        GroundingMode: 'schema-and-queries',
                    },
                    ModelExtractor: duesExtractor,
                },
                true, // IsTest = true -> should not persist to store
            ),
        );

        expect(dryRunOutcome.Status).toBe('Complete');
        expect(store.SavedConcepts.length).toBe(0);
        expect(store.SavedEdges.length).toBe(0);

        const summary = standaloneItem.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary')!;
        expect(summary).toBeDefined();
        expect(summary.PersistedConceptCount).toBe(0);
        expect(summary.SynthesizedResults.length).toBe(1);

        const synth = summary.SynthesizedResults[0];
        expect(synth.Concept.Name).toBe('Annual Dues Assessment');
        expect(synth.Concept.ConceptTypeID).toBe('B2F6C8D1-5E22-4A3B-9D81-200000000006');
        // 'Membership Governance' was neither offered for the section nor returned in the answer, so it is not a parent (finding 104).
        expect(synth.Concept.ParentConceptName).toBeNull();

        const edgeTypes = synth.Edges.map((e) => e.EdgeTypeName);
        expect(edgeTypes).toContain('Measures'); // MJ: Queries included in schema-and-queries mode
        expect(edgeTypes).not.toContain('Implements'); // MJ: Actions excluded in schema-and-queries mode
        expect(edgeTypes).not.toContain('BroaderThan'); // the model's BroaderThan points at its own source: a self-loop, rejected
        expect(summary.RejectionReasons.some((r) => r.includes('BroaderThan'))).toBe(true);
        expect(synth.Edges.every((e) => e.Origin === 'Inferred')).toBe(true);

        // A metric concept trained from content is MEASURED BY its query: query -> concept, the
        // direction CanonGraphEngine.ExplainEntity reads into MeasuringQueries.
        const measuresEdge = synth.Edges.find((e) => e.EdgeTypeName === 'Measures')!;
        expect(measuresEdge.SourceEntityName).toBe('MJ: Queries');
        expect(measuresEdge.TargetEntityName).toBe('MJ: Graph Concepts');
        expect(measuresEdge.TargetRecordID).toBe('ephemeral-concept:GRAPH-DRY-RUN:annual-dues-assessment');
    });

    it('preserves existing concept Status (e.g., Deprecated) and keeps new edges Proposed in propose-only mode', async () => {
        store.ExistingConcepts = [
            {
                ConceptID: 'EXISTING-DEPRECATED-POLICY',
                Name: 'Legacy Paper Check Policy',
                ConceptType: 'Policy',
                Status: 'Deprecated',
                AuthorityTier: 'ExecutiveSOP',
            },
        ];

        const stage = new GraphStage();
        const record = buildWorkingItemWithChunks([
            {
                recordId: 'CHUNK-PAPER-CHECK-1',
                decorator: 'Finance > Legacy Paper Check Policy',
                text: 'Legacy Paper Check Policy required manual countersignatures on paper checks.',
            },
        ]);

        const outcome = await stage.Run(
            record,
            buildStageContext({
                GraphOverlay: {
                    Enabled: true,
                    GraphID: 'GRAPH-CANON-GOV',
                    TargetGraphType: 'Canon',
                    ConceptTaxonomyMode: 'propose-only',
                },
                GraphOverlayStore: store,
                ModelExtractor: makeStubExtractor(() => ({
                    Concepts: [
                        {
                            ExistingConceptID: 'EXISTING-DEPRECATED-POLICY',
                            ExistingStatus: 'Deprecated',
                            Name: 'Legacy Paper Check Policy',
                            ConceptType: 'Policy',
                            Description: 'Manual countersignatures.',
                            Specification: 'Paper checks only.',
                            Synonyms: [],
                            AuthorityTier: 'ExecutiveSOP',
                            Confidence: 0.9,
                            Citations: [],
                        },
                    ],
                    Edges: [
                        {
                            EdgeTypeName: 'SourcedFrom',
                            SourceEntityName: 'MJ: Graph Concepts',
                            SourceRecordID: 'EXISTING-DEPRECATED-POLICY',
                            TargetEntityName: 'MJ: Content Item Chunks',
                            TargetRecordID: 'CHUNK-PAPER-CHECK-1',
                            Weight: 1,
                            Confidence: 1,
                            Origin: 'Inferred',
                            Description: 'Sourced from chunk',
                        },
                    ],
                })),
            }),
        );

        expect(outcome.Status).toBe('Complete');
        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary')!;
        // The existing row is only bound to: the model's edge is attached to it and no concept row is
        // written (findings 84 and 108).
        expect(summary.SynthesizedResults).toHaveLength(1);
        expect(summary.SynthesizedResults[0].ConceptID).toBe('EXISTING-DEPRECATED-POLICY');
        expect(summary.SynthesizedResults[0].Status).toBe('Deprecated');
        expect(summary.SynthesizedResults[0].EdgeStatus).toBe('Proposed');
        expect(summary.SynthesizedResults[0].Edges.map((e) => e.EdgeTypeName)).toEqual(['SourcedFrom']);
        expect(store.SavedConcepts.filter((c) => c.ID === 'EXISTING-DEPRECATED-POLICY').every((c) => c.Concept.Name === 'Legacy Paper Check Policy')).toBe(true);
        expect(store.SavedEdges.length).toBeGreaterThan(0);
        expect(store.SavedEdges.every((e) => e.Status === 'Proposed')).toBe(true);
        expect(store.SavedEdges.every((e) => e.Edge.Origin === 'Inferred')).toBe(true);
    });
    it('fails the stage when a source names an authority tier that does not exist', async () => {
        store.CustomChunks = [
            {
                ChunkID: 'CHUNK-X',
                ContentItemID: 'ITEM-X',
                ContentSourceID: 'SOURCE-X',
                ContentItemTitle: 'Doc',
                HeadingPath: 'Doc > Grace Period',
                Text: 'The grace period is 60 days.',
                Tags: [],
            },
        ];
        const stage = new GraphStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/x.pdf', 'ITEM-X'));
        await expect(
            stage.Run(
                record,
                buildStageContext({
                    GraphOverlay: { Enabled: true, GraphID: 'GRAPH-KNOWLEDGE-X', AuthorityTier: 'Bylawz' },
                    GraphOverlayStore: store,
                }),
            ),
        ).rejects.toThrow(FatalStageError);
    });

    it("takes a source's tier and taxonomy from its graph type when the source names none", async () => {
        store.CustomChunks = [
            {
                ChunkID: 'CHUNK-Y',
                ContentItemID: 'ITEM-Y',
                ContentSourceID: 'SOURCE-Y',
                ContentItemTitle: 'Doc',
                HeadingPath: 'Doc > Refund Window',
                Text: 'Refunds are allowed within 14 days.',
                Tags: ['Refund Window'],
            },
        ];
        const stage = new GraphStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/y.pdf', 'ITEM-Y'));
        record.SetExtension(TAG_STAGE, 'tags', [{ Name: 'Refund Window', Score: 0.9 }]);
        const outcome = await stage.Run(
            record,
            buildStageContext({
                GraphOverlay: { Enabled: true, GraphID: 'GRAPH-CANON-Y' },
                GraphOverlayStore: store,
                ModelExtractor: makeStubExtractor(() => ({
                    Concepts: [
                        {
                            Name: 'Refund Window',
                            ConceptType: 'Policy',
                            Description: '14 days refund window.',
                            Specification: 'Allowed within 14 days.',
                            Synonyms: [],
                            AuthorityTier: 'Executive SOP',
                            Confidence: 0.9,
                            Citations: [],
                        },
                    ],
                    Edges: [],
                })),
            }),
        );
        expect(outcome.Status).toBe('Complete');
        const summary = record.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary')!;
        expect(summary.OverlayConfig.IsCanon).toBe(true);
        expect(summary.OverlayConfig.ConceptTaxonomyMode).toBe('propose-only');
        expect(summary.OverlayConfig.AuthorityTier).toBe('Executive SOP');
        expect(store.SavedConcepts.every((c) => c.Status === 'Proposed')).toBe(true);
    });

    it('Finding 180 / 183 / 186: persists RetryCount on failed ContentSource.Configuration & loadItemState reads and transitions to Fatal after maxRetries', async () => {
        const logErrSpy = vi.spyOn(MJCore, 'LogError').mockImplementation(() => {});
        const retrySpy = vi.fn(async () => 60);
        const fatalSpy = vi.fn(async () => {});
        let persistedRetryCount = 0;
        const trackedStore: IGraphOverlayStore = {
            ...store,
            LoadGraphItemState: async () => ({ State: persistedRetryCount > 0 ? 'Retry' : null, RetryCount: persistedRetryCount, FatalHashes: new Map() }),
            SaveGraphItemRetry: retrySpy,
            SaveGraphItemFatal: fatalSpy,
            LoadRejectedConceptIDs: store.LoadRejectedConceptIDs.bind(store),
            LookupRejectedConceptsByNameOrSynonym: store.LookupRejectedConceptsByNameOrSynonym.bind(store),
            UpsertConcept: store.UpsertConcept.bind(store),
            UpsertEdges: store.UpsertEdges.bind(store),
        };
        const stage = new GraphStage();
        const record = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/f180.pdf', 'ITEM-180'));
        record.SetExtension('Pipeline', 'contentSourceID', '00000000-0000-4000-8000-000000000180');
        const makeRunViewProvider = (
            runView: (params: MJCore.RunViewParams) => Promise<MJCore.RunViewResult>,
            getEntityObject?: (entityName: string, user?: MJCore.UserInfo) => Promise<object>,
        ): MJCore.IMetadataProvider => {
            const base = buildStageContext().Provider;
            return Object.assign(Object.create(Object.getPrototypeOf(base) as object), base, {
                Entities: [],
                RunView: runView,
                ...(getEntityObject ? { GetEntityObject: getEntityObject } : {}),
            });
        };
        const makeFailingSourceCtx = () => {
            const ctx = buildStageContext({ GraphOverlay: { Enabled: true, GraphID: 'GRAPH-CANON-180' }, GraphOverlayStore: trackedStore, GraphMaxRetries: 2 });
            ctx.Provider = makeRunViewProvider(async (params) =>
                params.EntityName === 'MJ: Content Sources'
                    ? { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'content source table unavailable', UserViewRunID: '' }
                    : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            );
            return ctx;
        };

        // Attempt 1: records RetryCount = 1 via SaveGraphItemRetry, does not persist Fatal
        const outcome1 = await stage.Run(record, makeFailingSourceCtx());
        expect(outcome1.Status).toBe('Retry');
        expect(outcome1.Message).toContain('content source table unavailable');
        expect(logErrSpy).toHaveBeenCalledWith(expect.stringContaining('content source table unavailable'));
        expect(retrySpy).toHaveBeenCalledTimes(1);
        expect(retrySpy).toHaveBeenCalledWith('ITEM-180', 1, expect.anything(), expect.anything());
        expect(fatalSpy).not.toHaveBeenCalled();

        // Attempt 3 (prior RetryCount === maxRetries === 2): transitions to Fatal so unreadable sources do not loop forever
        persistedRetryCount = 2;
        retrySpy.mockClear();
        const outcomeFatal = await stage.Run(record, makeFailingSourceCtx());
        expect(outcomeFatal.Status).toBe('Failed');
        expect(outcomeFatal.Message).toContain('Max retries (2) exceeded');
        expect(retrySpy).not.toHaveBeenCalled();
        expect(fatalSpy).toHaveBeenCalledTimes(1);
        expect(fatalSpy).toHaveBeenCalledWith('ITEM-180', expect.anything(), expect.anything(), expect.stringContaining('Max retries (2) exceeded'), undefined);

        // Failed loadItemState increments stored RetryCount via IncrementGraphItemRetry and transitions to Fatal past maxRetries (Findings 186, 192)
        const attrRows: Array<{ ID: string; ContentItemID: string; Name: string; Value: string }> = [];
        let attrSeq = 0;
        const makeAttrEntity = (row?: { ID: string; ContentItemID: string; Name: string; Value: string }) => {
            const obj = {
                ID: row?.ID ?? '', ContentItemID: row?.ContentItemID ?? '', Name: row?.Name ?? '', Value: row?.Value ?? '',
                LatestResult: { CompleteMessage: '' }, NewRecord: () => true,
                Save: async () => {
                    if (row) { row.Value = obj.Value; }
                    else { attrRows.push({ ID: `a-${++attrSeq}`, ContentItemID: obj.ContentItemID, Name: obj.Name, Value: obj.Value }); }
                    return true;
                },
                Delete: async () => {
                    const idx = attrRows.findIndex((r) => r.ID === obj.ID);
                    if (idx >= 0) attrRows.splice(idx, 1);
                    return true;
                },
            };
            return obj;
        };
        const attrProvider = makeRunViewProvider(
            async (params: MJCore.RunViewParams): Promise<MJCore.RunViewResult> => {
                if (params.EntityName !== 'MJ: Content Item Attributes') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                const filter = params.ExtraFilter ?? '';
                const matched = attrRows.filter((r) => {
                    if (!filter.includes(r.ContentItemID)) return false;
                    const nameMatch = filter.match(/Name\s*=\s*'([^']+)'/);
                    return nameMatch ? r.Name === nameMatch[1] : true;
                });
                const results = params.ResultType === 'entity_object' ? matched.map((r) => makeAttrEntity(r)) : matched.map((r) => ({ ...r }));
                return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            async () => makeAttrEntity(),
        );
        const attrMap = () => new Map(attrRows.map((r) => [r.Name, r.Value]));

        const runWithFailingStateRead = async (maxRetries: number, itemRecord: WorkingRecord) => {
            const realStore = new EntityGraphOverlayStore();
            const stateFailStore: IGraphOverlayStore = {
                ...store,
                LoadGraphItemState: async () => { throw new Error('item attributes table unavailable'); },
                IncrementGraphItemRetry: realStore.IncrementGraphItemRetry.bind(realStore),
                SaveGraphItemRetry: realStore.SaveGraphItemRetry.bind(realStore),
                SaveGraphItemFatal: realStore.SaveGraphItemFatal.bind(realStore),
                LoadConceptTypes: store.LoadConceptTypes.bind(store),
                LoadAuthorityTiers: store.LoadAuthorityTiers.bind(store),
                LoadGraphType: store.LoadGraphType.bind(store),
                LoadItemChunks: store.LoadItemChunks.bind(store),
                LoadRejectedConceptIDs: store.LoadRejectedConceptIDs.bind(store),
                LookupRejectedConceptsByNameOrSynonym: store.LookupRejectedConceptsByNameOrSynonym.bind(store),
                UpsertConcept: store.UpsertConcept.bind(store),
                UpsertEdges: store.UpsertEdges.bind(store),
            };
            const ctx = buildStageContext({
                GraphOverlay: { Enabled: true, GraphID: 'GRAPH-CANON-186' },
                GraphOverlayStore: stateFailStore,
                GraphMaxRetries: maxRetries,
                ModelExtractor: makeStubExtractor(() => ({ Concepts: [], Edges: [] })),
                CanonVectorAdapter: { FetchChunkVectors: async () => new Map(), QueryConceptCandidates: async () => [], SyncConceptVector: async () => [] },
            });
            ctx.Provider = attrProvider;
            // Fresh GraphStage instance each run proves no retry count is held in memory.
            return new GraphStage().Run(itemRecord, ctx);
        };

        const stateFailRecord = buildWorkingItemWithChunks([{ recordId: 'CHUNK-186', text: 'Some policy text.' }]);
        const sf1 = await runWithFailingStateRead(2, stateFailRecord);
        expect(sf1.Status).toBe('Retry');
        expect(sf1.Message).toContain('item attributes table unavailable');
        expect(attrMap().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('1');

        const sf2 = await runWithFailingStateRead(2, stateFailRecord);
        expect(sf2.Status).toBe('Retry');
        expect(attrMap().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('2');

        // Third run exceeds GraphMaxRetries=2 and transitions to Fatal instead of looping at 1 forever
        const sf3 = await runWithFailingStateRead(2, stateFailRecord);
        expect(sf3.Status).toBe('Failed');
        expect(sf3.Message).toContain('Max retries (2) exceeded');
        expect(attrMap().get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(attrMap().get(GRAPH_FATAL_REASON_ATTRIBUTE)).toContain('Max retries (2) exceeded');
        expect(attrMap().has(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe(false);

        // Pre-existing stored RetryCount (3) is NOT lowered to 1 when LoadGraphItemState fails (Finding 192)
        const existingCountRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://canon.test/f192.pdf', 'ITEM-192-EXISTING'));
        existingCountRecord.Propose('Title', 'Existing Retry Item', 0.9, 'Extract');
        const existingChunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', 'https://canon.test/f192.pdf#0', 'CHUNK-192'));
        existingChunk.SetExtension('Pipeline', 'columns', { Sequence: 0 });
        existingChunk.Propose('Text', 'Policy content.', 0.9, 'Segment');
        existingCountRecord.AddChild(existingChunk);
        attrRows.length = 0;
        await SaveGraphItemRetry('ITEM-192-EXISTING', 3, attrProvider, buildStageContext().ContextUser);
        expect(attrMap().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('3');

        const sfExisting1 = await runWithFailingStateRead(4, existingCountRecord);
        expect(sfExisting1.Status).toBe('Retry');
        expect(attrMap().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('4');
        const sfExistingFatal = await runWithFailingStateRead(4, existingCountRecord);
        expect(sfExistingFatal.Status).toBe('Failed');
        expect(sfExistingFatal.Message).toContain('Max retries (4) exceeded');
        expect(attrMap().get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');

        // Finding 192 & 198: swallowed state-read error inside persistRetryOutcome AND persist errors log via context.Log.Error (never Warning)
        const errorLogs: string[] = [];
        const warningLogs: string[] = [];
        const persistErrStore: IGraphOverlayStore = {
            ...store,
            LoadGraphItemState: async () => { throw new Error('inner state read boom'); },
            IncrementGraphItemRetry: async () => { throw new Error('retry write boom'); },
            LoadRejectedConceptIDs: store.LoadRejectedConceptIDs.bind(store),
            LookupRejectedConceptsByNameOrSynonym: store.LookupRejectedConceptsByNameOrSynonym.bind(store),
            UpsertConcept: store.UpsertConcept.bind(store),
            UpsertEdges: store.UpsertEdges.bind(store),
        };
        const errCtx = buildStageContext({ GraphOverlay: { Enabled: true, GraphID: 'GRAPH-CANON-198' }, GraphOverlayStore: persistErrStore, GraphMaxRetries: 2 });
        errCtx.Log = { Info: () => {}, Warning: (m) => warningLogs.push(m), Error: (m) => errorLogs.push(m) };
        errCtx.Provider = makeRunViewProvider(async (params) =>
            params.EntityName === 'MJ: Content Sources'
                ? { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'source read boom', UserViewRunID: '' }
                : { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
        );
        const errOutcome = await new GraphStage().Run(record, errCtx);
        expect(errOutcome.Status).toBe('Retry');
        expect(errorLogs.some((m) => m.includes('inner state read boom'))).toBe(true);
        expect(errorLogs.some((m) => m.includes('retry write boom'))).toBe(true);
        expect(warningLogs.some((m) => m.includes('retry write boom'))).toBe(false);

        // Findings 200 & 202: malformed stored RetryCount ('bad-int') is treated as 0 (matching LoadGraphItemState),
        // increments cleanly to 1 and converges to Fatal past maxRetries with a single Fatal log.
        attrRows.length = 0;
        attrRows.push({ ID: 'a-malformed', ContentItemID: existingCountRecord.Identity.RecordID, Name: GRAPH_RETRY_COUNT_ATTRIBUTE, Value: 'bad-int' });
        logErrSpy.mockClear();
        const mf1 = await runWithFailingStateRead(1, existingCountRecord);
        expect(mf1.Status).toBe('Retry');
        expect(attrMap().get(GRAPH_RETRY_COUNT_ATTRIBUTE)).toBe('1');
        const mf2 = await runWithFailingStateRead(1, existingCountRecord);
        expect(mf2.Status).toBe('Failed');
        expect(attrMap().get(GRAPH_STATE_ATTRIBUTE)).toBe('Fatal');
        expect(logErrSpy.mock.calls.filter((c) => String(c[0] ?? '').includes('reached max retries')).length).toBe(0);

        // Finding 201: null itemState with a clean cost-cap stop returns early without writing or incrementing RetryCount.
        const capStore: IGraphOverlayStore = {
            ...store,
            IncrementGraphItemRetry: vi.fn(async () => ({ TransitionedToFatal: false })),
            SaveGraphItemRetry: vi.fn(async () => 60),
            SaveGraphItemFatal: vi.fn(async () => {}),
            LoadRejectedConceptIDs: store.LoadRejectedConceptIDs.bind(store),
            LookupRejectedConceptsByNameOrSynonym: store.LookupRejectedConceptsByNameOrSynonym.bind(store),
            UpsertConcept: store.UpsertConcept.bind(store),
            UpsertEdges: store.UpsertEdges.bind(store),
        };
        const capRes = await PersistGraphItemOutcome({
            Record: existingCountRecord,
            ItemState: null,
            Store: capStore,
            Context: buildStageContext({ GraphMaxRetries: 1 }),
            NewFatalSectionHashes: new Map(),
            Outcome: { Status: 'Retry', Message: 'cost cap reached' },
            FirstError: null,
            HasRemainingWork: true,
            MadeProgress: false,
            StoppedAtCostCap: true,
        });
        expect(capRes.TransitionedToFatal).toBe(false);
        expect(capStore.IncrementGraphItemRetry).not.toHaveBeenCalled();
        expect(capStore.SaveGraphItemRetry).not.toHaveBeenCalled();
        expect(capStore.SaveGraphItemFatal).not.toHaveBeenCalled();
        logErrSpy.mockRestore();
    });
});
