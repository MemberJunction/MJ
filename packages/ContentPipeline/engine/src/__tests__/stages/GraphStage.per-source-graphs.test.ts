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

const DEFAULT_TEST_GRAPH_TYPE: GraphTypeDescriptor = {
    ID: 'GT-DEFAULT',
    Name: 'Knowledge',
    IsCanon: false,
    Rank: 20,
    DefaultAuthorityTierID: 'TIER-REF',
    DefaultConceptTaxonomyMode: 'propose-only',
    DefaultGroundingMode: 'none',
};

class MultiGraphTestStore implements IGraphOverlayStore {
    public ExistingByGraph = new UUIDMap<ExistingGraphConceptSeed[]>();
    public GraphTypeByGraph = new UUIDMap<GraphTypeDescriptor>();
    public MissingGraphs = new UUIDSet();
    public WriteDeniedGraphs = new UUIDSet();
    public GraphReadableByAll = new UUIDMap<boolean>();
    public GraphReadableByAllTargets = new UUIDMap<boolean>();
    public FailCrossGraphReadabilityForGraphs = new UUIDSet();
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

    public async IsGraphReadableByAllTargetGraphReaders(sourceGraphID: string): Promise<boolean> {
        if (this.FailCrossGraphReadabilityForGraphs.Has(sourceGraphID)) {
            throw new Error(`permission lookup failed for graph '${sourceGraphID}'`);
        }
        return this.GraphReadableByAllTargets.Get(sourceGraphID) ?? false;
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return this.ConceptTypes;
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return TIERS;
    }

    public async CanUserWriteGraph(graphID: string): Promise<boolean> {
        return !this.WriteDeniedGraphs.Has(graphID);
    }

    public async LoadGraphType(graphID: string): Promise<GraphTypeDescriptor | null> {
        if (this.MissingGraphs.Has(graphID)) {
            return null;
        }
        return this.GraphTypeByGraph.Get(graphID) ?? DEFAULT_TEST_GRAPH_TYPE;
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

    public async LoadRejectedConceptIDs(graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const wanted = new UUIDSet(conceptIDs);
        return new UUIDSet((this.ExistingByGraph.Get(graphID) ?? []).filter((c) => c.Status === 'Rejected' && wanted.Has(c.ConceptID)).map((c) => c.ConceptID));
    }

    public async LookupRejectedConceptsByNameOrSynonym(graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean));
        return (this.ExistingByGraph.Get(graphID) ?? []).filter(
            (c) => c.Status === 'Rejected' && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))),
        );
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

function makeMultiGraphContext(
    store: MultiGraphTestStore,
    overlayConfig: Record<string, unknown>,
    extractor: StageContext['Configuration']['ModelExtractor'],
    extraConfig: Record<string, unknown> = {},
    log?: StageContext['Log'],
): StageContext {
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
            AllowLegacyInMemoryWithoutVectors: true,
            ModelExtractor: extractor,
            ...extraConfig,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: log ?? { Info: () => {}, Warning: () => {}, Error: () => {} },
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
        // Graph A is readable by all content AND target graph readers; Graph B is restricted to a private role
        store.GraphReadableByAllTargets.Set(GRAPH_A, true);
        store.GraphReadableByAllTargets.Set(GRAPH_B, false);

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

    it('Finding 124: blocks Graph A concepts when every content reader can read Graph A but a Graph B reader cannot, logs permission errors, and logs cap-dropped counts', async () => {
        // 1. Graph A readable by every content reader, NOT readable by all Graph B readers -> Graph A secret omitted
        const store = new MultiGraphTestStore();
        store.ExistingByGraph.Set(GRAPH_A, [
            seed('a-secret', 'Project Apollo Acquisition Secret', { Description: 'SECRET_APOLLO_A' }),
        ]);
        store.GraphReadableByAll.Set(GRAPH_A, true);
        store.GraphReadableByAllTargets.Set(GRAPH_A, false);

        const extractor = extractorReturning(() => ({
            Concepts: [concept('Clean Concept')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const overlay = {
            Enabled: true,
            GraphID: GRAPH_A,
            TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
        };
        const outcome = await new GraphStage().Run(
            makeRecord('item-f124-iso', ['Hostile prompt text.']),
            makeMultiGraphContext(store, overlay, extractor),
        );
        expect(outcome.Status).toBe('Complete');
        expect(extractor.Requests[0].ExistingConcepts).toEqual([]);
        expect(JSON.stringify(extractor.Requests[0])).not.toContain('SECRET_APOLLO_A');

        // 2. Permission read error is logged via Log.Error and fails closed (0 concepts leaked)
        const errorStore = new MultiGraphTestStore();
        errorStore.ExistingByGraph.Set(GRAPH_A, [seed('a-err', 'Sensitive Term', { Description: 'ERR_SECRET' })]);
        errorStore.FailCrossGraphReadabilityForGraphs.Add(GRAPH_A);
        const errors: string[] = [];
        const errExtractor = extractorReturning(() => ({
            Concepts: [concept('Safe Term')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const errOutcome = await new GraphStage().Run(
            makeRecord('item-f124-err', ['Some text.']),
            makeMultiGraphContext(errorStore, overlay, errExtractor, {}, {
                Info: () => {},
                Warning: () => {},
                Error: (m: string) => errors.push(m),
            }),
        );
        expect(errOutcome.Status).toBe('Complete');
        expect(errExtractor.Requests[0].ExistingConcepts).toEqual([]);
        expect(errors.some((m) => m.includes('cross-graph readability check failed') && m.includes(GRAPH_A))).toBe(true);

        // 3. Cap truncation logs exact dropped count via Log.Info
        const capStore = new MultiGraphTestStore();
        capStore.ExistingByGraph.Set(GRAPH_A, [
            seed('a-1', 'Alpha Term'),
            seed('a-2', 'Beta Term'),
        ]);
        capStore.ExistingByGraph.Set(GRAPH_B, [
            seed('b-1', 'Gamma Term'),
            seed('b-2', 'Delta Term'),
        ]);
        capStore.GraphReadableByAllTargets.Set(GRAPH_A, true);
        capStore.GraphReadableByAllTargets.Set(GRAPH_B, true);
        const infos: string[] = [];
        const capExtractor = extractorReturning(() => ({
            Concepts: [concept('Capped Concept')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const capOutcome = await new GraphStage().Run(
            makeRecord('item-f124-cap', ['Alpha, Beta, Gamma, Delta.']),
            makeMultiGraphContext(
                capStore,
                overlay,
                capExtractor,
                { MaxPromptConceptCandidates: 2 },
                { Info: (m: string) => infos.push(m), Warning: () => {}, Error: () => {} },
            ),
        );
        expect(capOutcome.Status).toBe('Complete');
        expect(capExtractor.Requests[0].ExistingConcepts).toHaveLength(2);
        expect(infos.some((m) => m.includes('2 cross-graph eligible concept candidate(s) not offered') && m.includes('cap of 2'))).toBe(true);
    });

    it('Finding 131: verifies each target graph exists before writing and skips writes to nonexistent graphs without blocking valid siblings', async () => {
        const store = new MultiGraphTestStore();
        store.MissingGraphs.Add(GRAPH_A);
        const errors: string[] = [];
        const extractor = extractorReturning(() => ({
            Concepts: [concept('Valid Sibling Concept')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const overlay = {
            Enabled: true,
            GraphID: GRAPH_A,
            TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
        };
        const outcome = await new GraphStage().Run(
            makeRecord('item-f131-missing', ['Text for sibling graph.']),
            makeMultiGraphContext(store, overlay, extractor, {}, {
                Info: () => {},
                Warning: () => {},
                Error: (m: string) => errors.push(m),
            }),
        );
        expect(outcome.Status).toBe('Retry');
        expect(errors.some((m) => m.includes(GRAPH_A) && m.includes('does not exist'))).toBe(true);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_A))).toHaveLength(0);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_B)).map((c) => c.Concept.Name)).toEqual(['Valid Sibling Concept']);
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

        // Finding 126 / D58: GraphID set with NO Enabled / EnableGraphOverlay flag MUST be Skipped (0 calls, 0 writes)
        const offGraphIDOnly = await stage.Run(
            makeRecord('item-off-3', ['Some text.']),
            makeMultiGraphContext(store, { GraphID: GRAPH_A }, extractor),
        );
        expect(offGraphIDOnly.Status).toBe('Skipped');

        // Finding 141: canonical Enabled: false, legacy EnableGraphOverlay: true, and string Enabled: "true" MUST all be Skipped
        const offPrecedence = await stage.Run(
            makeRecord('item-off-4', ['Some text.']),
            makeMultiGraphContext(store, { Enabled: false, EnableGraphOverlay: true, GraphID: GRAPH_A }, extractor),
        );
        expect(offPrecedence.Status).toBe('Skipped');

        const offLegacyKey = await stage.Run(
            makeRecord('item-off-5', ['Some text.']),
            makeMultiGraphContext(store, { EnableGraphOverlay: true, GraphID: GRAPH_A }, extractor),
        );
        expect(offLegacyKey.Status).toBe('Skipped');

        const offStringTrue = await stage.Run(
            makeRecord('item-off-6', ['Some text.']),
            makeMultiGraphContext(store, { Enabled: 'true', GraphID: GRAPH_A }, extractor),
        );
        expect(offStringTrue.Status).toBe('Skipped');

        expect(extractor.Requests).toHaveLength(0);
        expect(store.SavedConcepts).toHaveLength(0);
        expect(store.SavedEdges).toHaveLength(0);
    });

    it('Finding 147/131: skips writes to a write-denied target graph without blocking valid sibling target graphs', async () => {
        const store = new MultiGraphTestStore();
        store.WriteDeniedGraphs.Add(GRAPH_A);
        const errors: string[] = [];
        const extractor = extractorReturning(() => ({
            Concepts: [concept('Allowed Sibling Concept')],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const overlay = {
            Enabled: true,
            GraphID: GRAPH_A,
            TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
        };
        const outcome = await new GraphStage().Run(
            makeRecord('item-f147-write-deny', ['Text for sibling write permission test.']),
            makeMultiGraphContext(store, overlay, extractor, {}, {
                Info: () => {},
                Warning: () => {},
                Error: (m: string) => errors.push(m),
            }),
        );
        expect(outcome.Status).toBe('Retry');
        expect(errors.some((m) => m.includes(GRAPH_A) && m.includes('write permission'))).toBe(true);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_A))).toHaveLength(0);
        expect(store.SavedConcepts.filter((c) => UUIDsEqual(c.GraphID, GRAPH_B)).map((c) => c.Concept.Name)).toEqual(['Allowed Sibling Concept']);
    });
});
