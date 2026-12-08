import { describe, expect, it } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    GraphExtractionSectionInput,
    ResolvedGraphOverlayConfig,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { CreateGraphExtractionCostTracker } from '../../stages/GraphExtractionCostTracker.js';
import type { GraphStageUpsertStatus, IGraphOverlayStore } from '../../stages/GraphStage.js';
import { NewExtractionRunState } from '../../stages/GraphStageRunState.js';
import {
    type ICanonVectorPipelineAdapter,
    type SectionAnswer,
    ValidateAndPersistSection,
} from '../../stages/GraphStageSectionPersister.js';
import type { CanonVectorSettings } from '../../graph/CanonEmbeddingConfig.js';

const GRAPH_ID = 'AA000000-0000-4000-8000-000000000777';

const fakeUser = {
    ID: 'AA000000-0000-4000-8000-000000000001',
    Name: 'Pipeline Test User',
    Email: 'pipeline@example.org',
    Type: 'Owner',
    IsActive: true,
    UserRoles: [],
} as unknown as UserInfo;

function makeConcurrentStore(options: {
    readonly RejectCollisionName?: boolean;
    readonly HiddenCollisionName?: boolean;
}) {
    const persistedConcepts = new Map<string, ExistingGraphConceptSeed>();
    const rejectedIds = new UUIDSet();
    const persistedEdges: Array<{ AnchorID: string; Edge: SynthesizedGraphEdge }> = [];
    let upsertCalls = 0;
    let activeUpserts = 0;
    let maxConcurrentUpserts = 0;
    let seq = 1;

    const store: IGraphOverlayStore = {
        async LookupConceptsByNames(_graphID, names) {
            const want = new Set(names.map((n) => n.trim().toLowerCase()));
            return Array.from(persistedConcepts.values()).filter((c) => want.has(c.Name.trim().toLowerCase()));
        },
        async LoadConceptsByIDs(_graphID, ids) {
            const want = new UUIDSet(ids);
            return Array.from(persistedConcepts.values()).filter((c) => want.Has(c.ConceptID));
        },
        async LoadRejectedConceptIDs(_graphID, conceptIDs) {
            const out = new UUIDSet();
            for (const id of conceptIDs) {
                if (rejectedIds.Has(id)) out.Add(id);
            }
            return out;
        },
        async LookupRejectedConceptsByNameOrSynonym(_graphID, names) {
            const want = new Set(names.map((n) => n.trim().toLowerCase()));
            return Array.from(persistedConcepts.values()).filter(
                (c) => rejectedIds.Has(c.ConceptID) && want.has(c.Name.trim().toLowerCase()),
            );
        },
        async FilterConceptsReadableByItemReaders(_graphID, _isCanon, _itemID, concepts) {
            if (options.HiddenCollisionName) return [];
            return [...concepts];
        },
        async UpsertConcept(_graphID, concept: SynthesizedGraphConcept, status: GraphStageUpsertStatus) {
            activeUpserts++;
            if (activeUpserts > maxConcurrentUpserts) maxConcurrentUpserts = activeUpserts;
            try {
                upsertCalls++;
                const key = concept.Name.trim().toLowerCase();
                if (persistedConcepts.has(key)) {
                    throw new Error(`UQ_GraphConcept_GraphID_Name violation for '${concept.Name}'`);
                }
                const id = `BB000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
                const seed: ExistingGraphConceptSeed = {
                    ConceptID: id,
                    Name: concept.Name,
                    ConceptType: concept.ConceptType,
                    ConceptTypeID: concept.ConceptTypeID,
                    Status: options.RejectCollisionName ? 'Rejected' : status,
                    Synonyms: [...concept.Synonyms],
                    Description: concept.Description,
                    Specification: concept.Specification,
                };
                persistedConcepts.set(key, seed);
                if (options.RejectCollisionName) rejectedIds.Add(id);
                return id;
            } finally {
                activeUpserts--;
            }
        },
        async UpsertEdges(_graphID, conceptID, edges) {
            for (const edge of edges) {
                persistedEdges.push({ AnchorID: conceptID, Edge: edge });
            }
            return edges.length;
        },
    };

    return {
        store,
        persistedConcepts,
        persistedEdges,
        getUpsertCalls: () => upsertCalls,
        getMaxConcurrentUpserts: () => maxConcurrentUpserts,
    };
}

function makeOverlayConfig(): ResolvedGraphOverlayConfig {
    return {
        Enabled: true,
        GraphID: GRAPH_ID,
        GraphName: 'Concurrent Canon',
        IsCanon: true,
        ConceptTaxonomyMode: 'propose-only',
        GroundingMode: 'none',
        AuthorityTier: 'Reference',
        AuthorityTierID: 'CC000000-0000-4000-8000-000000000001',
        MaxNewConceptsPerRun: null,
        MaxCostPerRunUSD: 5,
        SynthesizerKey: 'ManagedPrompt',
        ExtractionPromptName: 'Graph Concept Extraction',
        AIConfigurationID: null,
        ConceptMatchThreshold: 0.82,
        TargetGraphs: [],
    };
}

function makeVectorAdapter(onResolveGate: () => Promise<void>): ICanonVectorPipelineAdapter {
    const settings: CanonVectorSettings = {
        PromptConceptTopK: 5,
        PromptConceptOverfetchFactor: 2,
        PromptConceptMinScore: 0.65,
        PromptGroundingTopK: 5,
        PromptGroundingOverfetchFactor: 2,
        PromptGroundingMinScore: 0.65,
        ConceptMatchTopK: 5,
        ConceptMatchMinScore: 0.82,
    };
    return {
        Settings: settings,
        FetchChunkVectors: async () => new Map(),
        QueryConceptCandidates: async () => [
            {
                Seed: {
                    ConceptID: '99000000-0000-4000-8000-000000000001',
                    Name: 'Unrelated Candidate',
                    ConceptType: 'Term',
                    Synonyms: [],
                    Description: 'Existing graph term',
                    Specification: null,
                    Status: 'Approved',
                },
                Similarity: 0.88,
                FromInRun: false,
            },
        ],
        QueryGroundingCandidates: async () => ({ Selected: [], DroppedCount: 0 }),
        RenderConceptText: async (concept) => concept.Name,
        EmbedConceptText: async () => [1, 0],
        EmbedConceptTextWithSpend: async () => ({ Vector: [1, 0], CostUSD: 0.0001, CostUnknown: false }),
        SyncConceptVector: async () => [1, 0],
        ResolutionModel: {
            CanResolve: async () => ({ Resolved: true }),
            ResolveConcept: async () => {
                await onResolveGate();
                return {
                    RawPayload: {
                        decision: 'distinct',
                        matchedConceptId: null,
                        confidence: 0.92,
                        reason: 'Distinct from empty candidates.',
                    },
                    CostUSD: 0.001,
                    PromptRunID: null,
                };
            },
        },
    };
}

function makeSectionAnswer(itemSuffix: string, conceptName: string): SectionAnswer {
    const itemId = `DD000000-0000-4000-8000-00000000000${itemSuffix}`;
    const chunkId = `EE000000-0000-4000-8000-00000000000${itemSuffix}`;
    const section: GraphExtractionSectionInput = {
        SectionID: chunkId,
        ContentItemID: itemId,
        ContentSourceID: 'FF000000-0000-4000-8000-000000000001',
        ContentItemTitle: `Doc ${itemSuffix}`,
        Text: `Content referencing ${conceptName}.`,
        Hints: { HeadingPath: ['Intro'], AuthorityTier: 'Reference', Tags: [] },
        VectorRecordID: chunkId,
    };
    return {
        Section: section,
        Candidates: [],
        GroundingTargets: [],
        Result: {
            ModelResolved: true,
            Concepts: [
                {
                    Name: conceptName,
                    ConceptType: 'Term',
                    ConceptTypeID: 'AA000000-0000-4000-8000-000000000101',
                    Synonyms: [],
                    Description: `Extracted description for ${conceptName}`,
                    Specification: null,
                    Confidence: 0.92,
                    ParentConceptName: null,
                    Citations: [{ ContentItemID: itemId, ChunkID: chunkId, Excerpt: conceptName }],
                },
            ],
            Edges: [
                {
                    EdgeTypeName: 'SourcedFrom',
                    SourceEntityName: 'MJ: Graph Concepts',
                    SourceRecordID: `concept:${conceptName}`,
                    TargetEntityName: 'MJ: Content Item Chunks',
                    TargetRecordID: chunkId,
                    Weight: 1,
                    Confidence: 0.92,
                    Description: `Provenance from Doc ${itemSuffix}`,
                },
            ],
        },
    };
}

function makeStageContext(): StageContext {
    return {
        Provider: {
            EntityByName: () => undefined,
            RunView: async () => ({
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
        } as unknown as IMetadataProvider,
        ContextUser: fakeUser,
        Configuration: {},
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => undefined,
        Log: { Info: () => undefined, Warning: () => undefined, Error: () => undefined },
        ResolveAccess: async () => null,
    };
}

const SHARED_INPUTS = {
    ConceptTypes: [{ ID: 'AA000000-0000-4000-8000-000000000101', Name: 'Term', Rank: 10 }],
    EdgeTypeRules: [
        {
            EdgeTypeName: 'SourcedFrom',
            IsDirected: true,
            AllowedSources: ['MJ: Graph Concepts'],
            AllowedTargets: ['MJ: Content Item Chunks'],
        },
    ],
    AuthorityTiers: [{ ID: 'CC000000-0000-4000-8000-000000000001', Name: 'Reference', Rank: 10 }],
};

describe('ValidateAndPersistSection concurrent graph commits', () => {
    it('re-binds a newly committed concept by exact name when two sections run MatchSectionConcepts concurrently without hitting UQ_GraphConcept', async () => {
        const { store, persistedConcepts, persistedEdges, getUpsertCalls, getMaxConcurrentUpserts } = makeConcurrentStore({});
        let docAWrote!: () => void;
        const docACommitted = new Promise<void>((resolve) => {
            docAWrote = resolve;
        });
        let docBCalledResolve!: () => void;
        const docBStartedResolve = new Promise<void>((resolve) => {
            docBCalledResolve = resolve;
        });

        let callCount = 0;
        const adapter = makeVectorAdapter(async () => {
            callCount++;
            if (callCount === 1) {
                await docBStartedResolve;
            } else {
                docBCalledResolve();
                await docACommitted;
            }
        });

        const overlayConfig = makeOverlayConfig();
        const tracker = CreateGraphExtractionCostTracker();
        const context = makeStageContext();
        const runA = NewExtractionRunState({});
        const runB = NewExtractionRunState({});

        const pA = ValidateAndPersistSection(
            makeSectionAnswer('1', 'Carl Linnaeus'),
            SHARED_INPUTS,
            overlayConfig,
            runA,
            store,
            context,
            { VectorAdapter: adapter, CostTracker: tracker, SpendKey: 'doc-a' },
        ).then((ok) => {
            docAWrote();
            return ok;
        });

        const pB = ValidateAndPersistSection(
            makeSectionAnswer('2', 'Carl Linnaeus'),
            SHARED_INPUTS,
            overlayConfig,
            runB,
            store,
            context,
            { VectorAdapter: adapter, CostTracker: tracker, SpendKey: 'doc-b' },
        );

        const [okA, okB] = await Promise.all([pA, pB]);
        expect(okA).toBe(true);
        expect(okB).toBe(true);
        expect(getUpsertCalls()).toBe(1);
        expect(getMaxConcurrentUpserts()).toBe(1);
        expect(persistedConcepts.size).toBe(1);
        expect(persistedEdges.length).toBe(2);
        expect(persistedEdges[0]?.Edge.TargetRecordID).toBe('EE000000-0000-4000-8000-000000000001');
        expect(persistedEdges[1]?.Edge.TargetRecordID).toBe('EE000000-0000-4000-8000-000000000002');
        expect(persistedEdges[1]?.Edge.SourceRecordID).toBe(persistedEdges[0]?.Edge.SourceRecordID);
    });

    it('drops a concurrently committed hidden-active or rejected concept collision per D68', async () => {
        for (const mode of ['rejected', 'hidden'] as const) {
            const { store, persistedEdges, getUpsertCalls } = makeConcurrentStore({
                RejectCollisionName: mode === 'rejected',
                HiddenCollisionName: mode === 'hidden',
            });
            let docAWrote!: () => void;
            const docACommitted = new Promise<void>((resolve) => {
                docAWrote = resolve;
            });
            let docBCalledResolve!: () => void;
            const docBStartedResolve = new Promise<void>((resolve) => {
                docBCalledResolve = resolve;
            });

            let callCount = 0;
            const adapter = makeVectorAdapter(async () => {
                callCount++;
                if (callCount === 1) {
                    await docBStartedResolve;
                } else {
                    docBCalledResolve();
                    await docACommitted;
                }
            });

            const overlayConfig = makeOverlayConfig();
            const tracker = CreateGraphExtractionCostTracker();
            const context = makeStageContext();
            const runA = NewExtractionRunState({});
            const runB = NewExtractionRunState({});

            const pA = ValidateAndPersistSection(
                makeSectionAnswer('1', 'Systema Naturae'),
                SHARED_INPUTS,
                overlayConfig,
                runA,
                store,
                context,
                { VectorAdapter: adapter, CostTracker: tracker, SpendKey: 'doc-a' },
            ).then((ok) => {
                docAWrote();
                return ok;
            });

            const pB = ValidateAndPersistSection(
                makeSectionAnswer('2', 'Systema Naturae'),
                SHARED_INPUTS,
                overlayConfig,
                runB,
                store,
                context,
                { VectorAdapter: adapter, CostTracker: tracker, SpendKey: 'doc-b' },
            );

            await Promise.all([pA, pB]);
            expect(getUpsertCalls()).toBe(1);
            expect(persistedEdges.length).toBe(1);
            expect(persistedEdges[0]?.Edge.TargetRecordID).toBe('EE000000-0000-4000-8000-000000000001');
            expect(runB.RejectedEntryCount).toBe(1);
        }
    });
});
