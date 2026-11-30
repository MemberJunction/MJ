/**
 * @fileoverview Unit tests for Slice 1b.3 (Per-Source Multi-Graph Settings, D60):
 *   - Strictly 1 extraction model call per section when a Content Source targets 2 graphs
 *   - Distinct authority tiers, taxonomy modes, grounding modes, and new-concept caps per graph
 *   - Cross-graph reader isolation on the shared extraction prompt (Finding 82 + D60)
 *   - Per-graph failure isolation (writer error on Graph A does not corrupt or block Graph B)
 *   - Off-switch silence (`Enabled: false` or default unset calls 0 models and writes 0 rows)
 *   - Per-graph section hash caching on re-run (0 model calls on unchanged content)
 */

import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    ExistingGraphConceptSeed,
    GraphAuthorityTierDescriptor,
    GraphConceptTypeDescriptor,
    GraphTypeDescriptor,
    SchemaGroundingTarget,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { GRAPH_STAGE, GraphStage, type GraphStageExecutionSummary, type IGraphOverlayStore } from '../../stages/GraphStage.js';
import { concept, extractorReturning, makeRecord, ok, seed } from './graph-stage-test-helpers.js';

const GRAPH_A = '11111111-1111-4111-8111-111111111111';
const GRAPH_B = '22222222-2222-4222-8222-222222222222';

const TIERS: GraphAuthorityTierDescriptor[] = [
    { ID: 'TIER-BYLAWS', Name: 'Bylaws', Rank: 100 },
    { ID: 'TIER-REF', Name: 'Reference', Rank: 20 },
];

class MultiGraphTestStore implements IGraphOverlayStore {
    public ExistingByGraph = new UUIDMap<ExistingGraphConceptSeed[]>();
    public GraphTypeByGraph = new UUIDMap<GraphTypeDescriptor>();
    public GraphReadableByAll = new UUIDMap<boolean>();
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public FailUpsertForGraphs = new UUIDSet();
    public Hashes = new Map<string, Record<string, string>>();
    public SavedConcepts: Array<{ ID: string; GraphID: string; Status: string; Concept: SynthesizedGraphConcept }> = [];
    public SavedEdges: Array<{ GraphID: string; ConceptID: string; Edge: SynthesizedGraphEdge }> = [];
    private seq = 0;

    public ConceptTypes: GraphConceptTypeDescriptor[] = [
        { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
        { ID: 'ct-term', Name: 'Term', Rank: 60 },
    ];

    public async LoadExistingConcepts(graphID: string): Promise<ExistingGraphConceptSeed[]> {
        return [...(this.ExistingByGraph.Get(graphID) ?? [])];
    }

    public async FilterConceptsReadableByItemReaders(
        _graphID: string,
        _isCanon: boolean,
        _itemID: string,
        concepts: readonly ExistingGraphConceptSeed[],
    ): Promise<ExistingGraphConceptSeed[]> {
        return [...concepts];
    }

    public async IsGraphReadableByEveryContentReader(graphID: string): Promise<boolean> {
        return this.GraphReadableByAll.Get(graphID) ?? false;
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return this.ConceptTypes;
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return TIERS;
    }

    public async LoadGraphType(graphID: string): Promise<GraphTypeDescriptor | null> {
        return this.GraphTypeByGraph.Get(graphID) ?? null;
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadExtractionSectionHashes(itemID: string, graphID: string): Promise<Record<string, string>> {
        return { ...(this.Hashes.get(`${itemID}::${graphID.toLowerCase()}`) ?? {}) };
    }

    public async SaveExtractionSectionHashes(itemID: string, graphID: string, hashes: Readonly<Record<string, string>>): Promise<void> {
        this.Hashes.set(`${itemID}::${graphID.toLowerCase()}`, { ...hashes });
    }

    public async UpsertConcept(graphID: string, c: SynthesizedGraphConcept, status: string): Promise<string> {
        if (this.FailUpsertForGraphs.Has(graphID)) {
            throw new Error(`Write denied on graph '${graphID}'`);
        }
        const id = c.ExistingConceptID ?? `c-${graphID.slice(0, 4)}-${++this.seq}`;
        this.SavedConcepts.push({ ID: id, GraphID: graphID, Status: status, Concept: c });
        return id;
    }

    public async UpsertEdges(graphID: string, conceptID: string, edges: readonly SynthesizedGraphEdge[]): Promise<number> {
        for (const edge of edges) {
            this.SavedEdges.push({ GraphID: graphID, ConceptID: conceptID, Edge: edge });
        }
        return edges.length;
    }
}

function makeMultiGraphContext(store: MultiGraphTestStore, overlayConfig: Record<string, unknown>, extractor: StageContext['Configuration']['ModelExtractor']): StageContext {
    const user = new UserInfo(undefined, { ID: 'u-mg', Name: 'Tester', Email: 't@test.mj' });
    const provider = {
        Entities: [],
        Applications: [],
        CurrentUser: user,
        RunView: async () => ok([]),
    } as unknown as IMetadataProvider;
    return {
        ContextUser: user,
        Provider: provider,
        Configuration: {
            GraphOverlay: overlayConfig,
            GraphOverlayStore: store,
            ModelExtractor: extractor,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

describe('Slice 1b.3 (D60): Per-source multi-graph settings and single-extraction fan-out', () => {
    it('calls the extraction model STRICTLY ONCE per section for 2 target graphs and honors distinct authority tiers, taxonomy modes, and grounding modes', async () => {
        const store = new MultiGraphTestStore();
        store.GraphTypeByGraph.Set(GRAPH_A, {
            ID: 'GT-CANON',
            Name: 'Canon',
            IsCanon: true,
            Rank: 10,
            DefaultAuthorityTierID: 'TIER-BYLAWS',
            DefaultConceptTaxonomyMode: 'propose-only',
            DefaultGroundingMode: 'full-canon',
        });
        store.GraphTypeByGraph.Set(GRAPH_B, {
            ID: 'GT-KNOWLEDGE',
            Name: 'Knowledge',
            IsCanon: false,
            Rank: 20,
            DefaultAuthorityTierID: 'TIER-REF',
            DefaultConceptTaxonomyMode: 'auto-grow',
            DefaultGroundingMode: 'none',
        });
        store.ExistingByGraph.Set(GRAPH_B, [seed('b-existing-grace', 'Grace Period', { Description: 'Graph B existing grace period' })]);
        store.GroundingTargets = [{ EntityName: 'MJ: Queries', RecordID: 'qry-1', Name: 'Grace Period Query' }];

        const extractor = extractorReturning((req) => ({
            Concepts: [
                concept('Grace Period', { Description: 'Members have 60 days.' }),
                concept('New Governance Term', { Description: 'Net-new concept from section.' }),
            ],
            Edges: [
                {
                    EdgeTypeName: 'SourcedFrom',
                    SourceEntityName: 'MJ: Graph Concepts',
                    SourceRecordID: 'concept:Grace Period',
                    TargetEntityName: 'MJ: Content Item Chunks',
                    TargetRecordID: req.Section.SectionID,
                    Weight: 1,
                    Confidence: 0.9,
                    Description: 'provenance',
                },
                {
                    EdgeTypeName: 'Measures',
                    SourceEntityName: 'MJ: Queries',
                    SourceRecordID: 'qry-1',
                    TargetEntityName: 'MJ: Graph Concepts',
                    TargetRecordID: 'concept:Grace Period',
                    Weight: 0.9,
                    Confidence: 0.9,
                    Description: 'grounding edge',
                },
            ],
            ModelResolved: true,
            CostUSD: 0.005,
        }));

        const overlay = {
            Enabled: true,
            GraphID: GRAPH_A,
            TargetGraphs: [
                { GraphID: GRAPH_A, AuthorityTier: 'Bylaws', ConceptTaxonomyMode: 'propose-only', GroundingMode: 'full-canon' },
                { GraphID: GRAPH_B, AuthorityTier: 'Reference', ConceptTaxonomyMode: 'constrained', GroundingMode: 'none' },
            ],
        };

        const rec = makeRecord('item-multi-1', ['Section one on Grace Period.', 'Section two on governance.']);
        const outcome = await new GraphStage().Run(rec, makeMultiGraphContext(store, overlay, extractor));
        expect(outcome.Status).toBe('Complete');

        // STRICTLY 1 model call per section (2 sections => 2 model calls, NOT 4!)
        expect(extractor.Requests).toHaveLength(2);

        const summary = rec.GetExtension<GraphStageExecutionSummary>(GRAPH_STAGE, 'summary')!;
        expect(summary.ModelCallCount).toBe(2);
        expect(summary.TargetSummaries).toHaveLength(2);

        // Graph A (propose-only, Bylaws, full-canon): wrote BOTH concepts with AuthorityTier = 'Bylaws' + Measures edge!
        const graphAConcepts = store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_A));
        expect(graphAConcepts.map((c) => c.Concept.Name).sort()).toEqual(['Grace Period', 'New Governance Term']);
        expect(graphAConcepts.every((c) => c.Concept.AuthorityTier === 'Bylaws')).toBe(true);
        expect(graphAConcepts.every((c) => c.Concept.AuthorityTierID === 'TIER-BYLAWS')).toBe(true);
        const graphAEdges = store.SavedEdges.filter((e) => UUIDsEqual(e.GraphID, GRAPH_A));
        expect(graphAEdges.some((e) => e.Edge.EdgeTypeName === 'Measures')).toBe(true);

        // Graph B (constrained, Reference, none): bound ONLY to its existing 'Grace Period' (dropped net-new 'New Governance Term')
        // and dropped 'Measures' grounding edge because GroundingMode = 'none'!
        const graphBConcepts = store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_B));
        expect(graphBConcepts.map((c) => c.ID)).toEqual(['b-existing-grace']);
        expect(graphBConcepts[0].Concept.AuthorityTier).toBe('Reference');
        const graphBEdges = store.SavedEdges.filter((e) => UUIDsEqual(e.GraphID, GRAPH_B));
        expect(graphBEdges.some((e) => e.Edge.EdgeTypeName === 'Measures')).toBe(false);
        expect(graphBEdges.some((e) => e.Edge.EdgeTypeName === 'SourcedFrom')).toBe(true);

        // Run #2 over identical unchanged content: 0 model calls!
        const rec2 = makeRecord('item-multi-1', ['Section one on Grace Period.', 'Section two on governance.']);
        const run2 = await new GraphStage().Run(rec2, makeMultiGraphContext(store, overlay, extractor));
        expect(run2.Status).toBe('Complete');
        expect(extractor.Requests).toHaveLength(2); // unchanged!
    });

    it('isolates restricted Graph B existing concepts from the shared extraction prompt (Finding 82 + D60)', async () => {
        const store = new MultiGraphTestStore();
        store.ExistingByGraph.Set(GRAPH_A, [seed('a-public', 'Public Term', { Description: 'PUBLIC_GRAPH_A_TEXT' })]);
        store.ExistingByGraph.Set(GRAPH_B, [seed('b-secret', 'Secret Board Strategy', { Description: 'SECRET_GRAPH_B_ONLY_TEXT' })]);
        // Graph A is readable by all content readers; Graph B is restricted to a private role
        store.GraphReadableByAll.Set(GRAPH_A, true);
        store.GraphReadableByAll.Set(GRAPH_B, false);

        const extractor = extractorReturning(() => ({
            Concepts: [concept('New Policy')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const overlay = {
            Enabled: true,
            TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
        };
        const outcome = await new GraphStage().Run(makeRecord('item-iso', ['Policy text.']), makeMultiGraphContext(store, overlay, extractor));
        expect(outcome.Status).toBe('Complete');
        expect(extractor.Requests).toHaveLength(1);
        const promptJson = JSON.stringify(extractor.Requests[0]);
        expect(promptJson).toContain('PUBLIC_GRAPH_A_TEXT');
        expect(promptJson).not.toContain('SECRET_GRAPH_B_ONLY_TEXT');
    });

    it('isolates per-graph writer failures so a failure on Graph A does not corrupt or block Graph B', async () => {
        const store = new MultiGraphTestStore();
        store.FailUpsertForGraphs.Add(GRAPH_A);

        const extractor = extractorReturning(() => ({
            Concepts: [concept('Resilient Policy')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const overlay = {
            Enabled: true,
            TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
        };
        const outcome = await new GraphStage().Run(makeRecord('item-fail-a', ['Resilient text.']), makeMultiGraphContext(store, overlay, extractor));
        // Overall item is Retry so Graph A can recover on the next run, while Graph B already persisted cleanly!
        expect(outcome.Status).toBe('Retry');
        expect(extractor.Requests).toHaveLength(1);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_A))).toHaveLength(0);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_B)).map((c) => c.Concept.Name)).toEqual(['Resilient Policy']);
        // Graph B saved its hash while Graph A did not
        expect(store.Hashes.get(`item-fail-a::${GRAPH_B.toLowerCase()}`)).toBeDefined();
        expect(store.Hashes.get(`item-fail-a::${GRAPH_A.toLowerCase()}`)).toBeUndefined();
    });

    it('calls 0 models and writes 0 rows when graph building is turned off (Enabled: false or default unset)', async () => {
        const store = new MultiGraphTestStore();
        const extractor = extractorReturning(() => ({
            Concepts: [concept('Should Never Be Extracted')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const stage = new GraphStage();
        // Explicit Enabled: false with GraphID + TargetGraphs configured
        const offExplicit = await stage.Run(
            makeRecord('item-off-1', ['Some text.']),
            makeMultiGraphContext(
                store,
                { Enabled: false, GraphID: GRAPH_A, TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }] },
                extractor,
            ),
        );
        expect(offExplicit.Status).toBe('Skipped');

        // Default off: TargetGraphs set without Enabled: true or GraphID
        const offDefault = await stage.Run(
            makeRecord('item-off-2', ['Some text.']),
            makeMultiGraphContext(store, { TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }] }, extractor),
        );
        expect(offDefault.Status).toBe('Skipped');

        expect(extractor.Requests).toHaveLength(0);
        expect(store.SavedConcepts).toHaveLength(0);
        expect(store.SavedEdges).toHaveLength(0);
    });
});
