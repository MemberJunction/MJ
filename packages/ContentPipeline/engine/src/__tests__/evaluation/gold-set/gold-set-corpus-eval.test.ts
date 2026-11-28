import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    BasePipelineStage,
    WorkingRecord,
    WorkingRecordIdentity,
    type ContentChunkSeedInput,
    type ContentSourceGraphOverlayConfig,
    type ExistingGraphConceptSeed,
    type GraphAuthorityTierDescriptor,
    type GraphConceptTypeDescriptor,
    type GraphTypeDescriptor,
    type SchemaGroundingTarget,
    type StageContext,
    type SynthesizedGraphConcept,
    type SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import {
    GRAPH_STAGE,
    type GraphStageExecutionSummary,
    type GraphStageUpsertStatus,
    type IGraphOverlayStore,
} from '../../../stages/GraphStage.js';
import {
    CompareAgainstBaseline,
    CreateWave0BaselineSnapshot,
    RunWave0DeterministicExtraction,
    ScoreGoldSetExtraction,
    type CandidateExtractionSet,
    type Wave0BaselineSnapshot,
} from '../../../evaluation/gold-set/index.js';
import { CANON_GOLD_SET_CORPUS } from './fixtures/index.js';
import { WORLD_SEED_GRAPH } from './fixtures/world-seed-graph.js';

const ALLOWED_EDGE_TYPES = new Set([
    'SourcedFrom',
    'Mentions',
    'BroaderThan',
    'Describes',
    'Defines',
    'Measures',
    'Implements',
    'Governs',
    'DependsOn',
    'Contradicts',
    'Supersedes',
    'RelatedTo',
    'Same As',
]);

class WorldSeedGraphOverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [...WORLD_SEED_GRAPH.PreseededApprovedConcepts];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public GraphType: GraphTypeDescriptor = WORLD_SEED_GRAPH.GraphTypes.Canon;
    public SavedConcepts: Array<{ ID: string; GraphID: string; Status: GraphStageUpsertStatus; Concept: SynthesizedGraphConcept }> = [];
    public SavedEdges: Array<{ GraphID: string; ConceptID: string; Status: GraphStageUpsertStatus; Edge: SynthesizedGraphEdge }> = [];
    public RejectedEdges: Array<{ Edge: SynthesizedGraphEdge; Reason: string }> = [];

    public async LoadExistingConcepts(): Promise<ExistingGraphConceptSeed[]> {
        return this.ExistingConcepts;
    }

    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> {
        return [...WORLD_SEED_GRAPH.ConceptTypes];
    }

    public async LoadAuthorityTiers(): Promise<GraphAuthorityTierDescriptor[]> {
        return [...WORLD_SEED_GRAPH.AuthorityTiers];
    }

    public async LoadGraphType(): Promise<GraphTypeDescriptor | null> {
        return this.GraphType;
    }

    public async LoadGroundingTargets(): Promise<SchemaGroundingTarget[]> {
        return this.GroundingTargets;
    }

    public async LoadItemChunks(): Promise<ContentChunkSeedInput[]> {
        return this.Chunks;
    }

    public async UpsertConcept(
        graphID: string,
        concept: SynthesizedGraphConcept,
        status: GraphStageUpsertStatus,
    ): Promise<string> {
        const existing = this.ExistingConcepts.find((c) => c.ConceptID === concept.ExistingConceptID);
        if (existing && (existing.Status === 'Approved' || existing.Status === 'Deprecated')) {
            // Preserve Approved concepts in-place per governance rules
            return existing.ConceptID;
        }
        const id =
            concept.ExistingConceptID ??
            `world-concept-${this.SavedConcepts.length + 1}-${concept.Name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        this.SavedConcepts.push({ ID: id, GraphID: graphID, Status: status, Concept: concept });
        return id;
    }

    public async UpsertEdges(
        graphID: string,
        conceptID: string,
        edges: readonly SynthesizedGraphEdge[],
        status: GraphStageUpsertStatus,
    ): Promise<number> {
        let count = 0;
        for (const edge of edges) {
            if (!ALLOWED_EDGE_TYPES.has(edge.EdgeTypeName)) {
                this.RejectedEdges.push({ Edge: edge, Reason: `Unsupported edge type '${edge.EdgeTypeName}'` });
                continue;
            }
            if (!edge.SourceEntityName || !edge.TargetEntityName) {
                this.RejectedEdges.push({ Edge: edge, Reason: 'Missing endpoint entity name' });
                continue;
            }
            this.SavedEdges.push({ GraphID: graphID, ConceptID: conceptID, Status: status, Edge: edge });
            count++;
        }
        return count;
    }
}

function buildWorldStageContext(
    store: WorldSeedGraphOverlayStore,
    graphID: string,
    overrides: ContentSourceGraphOverlayConfig = {},
): StageContext {
    return {
        ContextUser: {} as never,
        Provider: {
            RunView: async () => ({ Success: true, Results: [] }),
        } as never,
        Configuration: {
            GraphOverlay: {
                EnableGraphOverlay: true,
                GraphID: graphID,
                ...overrides,
            },
            GraphOverlayStore: store,
        },
        IsTest: false,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        Log: { Info: () => {}, Warning: () => {}, Error: () => {} },
        ResolveAccess: async () => null,
    };
}

describe('Gold-Set Corpus Evaluation & World GraphStage Integration (@memberjunction/content-pipeline)', () => {
    it('validates the 15-document hand-labeled multi-domain corpus invariants', () => {
        expect(CANON_GOLD_SET_CORPUS.Documents.length).toBeGreaterThanOrEqual(10);
        expect(CANON_GOLD_SET_CORPUS.Documents.length).toBeLessThanOrEqual(20);
        expect(CANON_GOLD_SET_CORPUS.Documents.length).toBe(15);

        const domains = new Set(CANON_GOLD_SET_CORPUS.Documents.map((d) => d.Domain));
        expect(domains.size).toBe(5);

        for (const doc of CANON_GOLD_SET_CORPUS.Documents) {
            expect(doc.Chunks.length).toBeGreaterThanOrEqual(2);
            expect(doc.Concepts.length).toBeGreaterThanOrEqual(3);
            expect(doc.Edges.length).toBeGreaterThanOrEqual(3);
            for (const concept of doc.Concepts) {
                expect(concept.CanonicalName.trim().length).toBeGreaterThan(0);
                expect(concept.Synonyms.length).toBeGreaterThanOrEqual(1);
            }
        }
        expect((CANON_GOLD_SET_CORPUS.GlobalSameAsLinks ?? []).length).toBeGreaterThanOrEqual(5);
    });

    it('executes GraphStage across the multi-entity world seed and enforces governance and boundary invariants', async () => {
        const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
        expect(stage).not.toBeNull();

        // 1. Role/permission boundary checks across WORLD_SEED_GRAPH
        const stewardPerm = WORLD_SEED_GRAPH.GraphPermissions.find((p) => p.RoleID === 'role-steward');
        const readerPerm = WORLD_SEED_GRAPH.GraphPermissions.find((p) => p.RoleID === 'role-reader');
        const restrictedPerm = WORLD_SEED_GRAPH.GraphPermissions.find((p) => p.RoleID === 'role-restricted');
        expect(stewardPerm).toMatchObject({ CanRead: true, CanUse: true, CanApprove: true });
        expect(readerPerm).toMatchObject({ CanRead: true, CanUse: true, CanApprove: false });
        expect(restrictedPerm).toMatchObject({ CanRead: false, CanUse: false, CanApprove: false });

        // 2. Run doc-01 (contains pre-seeded Approved concept) and doc-02 (contains authority conflict) through GraphStage
        const store = new WorldSeedGraphOverlayStore();
        const doc01 = CANON_GOLD_SET_CORPUS.Documents[0];
        store.GroundingTargets = [...(doc01.GroundingTargets ?? [])];
        store.Chunks = doc01.Chunks.map((c) => ({
            ChunkID: c.ChunkID,
            ContentItemID: doc01.DocumentID,
            ContentSourceID: doc01.ContentSourceID,
            ContentItemTitle: doc01.Title,
            HeadingPath: c.HeadingPath,
            Text: c.Text,
            Tags: c.Tags,
            AuthorityTier: c.AuthorityTier,
            Sequence: c.Sequence,
        }));

        const record1 = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon://${doc01.DocumentID}`, doc01.DocumentID));
        record1.Propose('Title', doc01.Title, 1.0, 'Extract');
        const outcome1 = await stage!.Run(record1, buildWorldStageContext(store, 'GRAPH-CANON-WORLD'));
        expect(outcome1.Status).toBe('Complete');

        // Pre-seeded Approved concept must NOT be overwritten in SavedConcepts
        expect(store.SavedConcepts.some((c) => c.ID === 'concept-approved-grace')).toBe(false);
        // Net-new concepts in Canon propose-only mode must carry Status === 'Proposed'
        expect(store.SavedConcepts.every((c) => c.Status === 'Proposed')).toBe(true);

        const summary1 = record1.GetExtension<GraphStageExecutionSummary>('Graph', 'summary');
        expect(summary1?.ClusteringResult.MatchedExistingCount).toBe(1);

        // 3. Verify cross-chunk authority conflict detection on doc-02 ($75 vs $150)
        const doc02Store = new WorldSeedGraphOverlayStore();
        const doc02 = CANON_GOLD_SET_CORPUS.Documents[1];
        doc02Store.ExistingConcepts = [];
        doc02Store.GroundingTargets = [...(doc02.GroundingTargets ?? [])];
        doc02Store.Chunks = doc02.Chunks.map((c) => ({
            ChunkID: c.ChunkID,
            ContentItemID: doc02.DocumentID,
            ContentSourceID: doc02.ContentSourceID,
            ContentItemTitle: doc02.Title,
            HeadingPath: c.HeadingPath,
            Text: c.Text,
            Tags: c.Tags,
            AuthorityTier: c.AuthorityTier,
            Sequence: c.Sequence,
        }));

        const record2 = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon://${doc02.DocumentID}`, doc02.DocumentID));
        record2.Propose('Title', doc02.Title, 1.0, 'Extract');
        const outcome2 = await stage!.Run(record2, buildWorldStageContext(doc02Store, 'GRAPH-CANON-WORLD'));
        expect(outcome2.Status).toBe('Complete');
        expect(doc02Store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'Contradicts' && e.Status === 'Proposed')).toBe(true);

        // 4. Adversarial boundary check: constrained taxonomy mode must NOT mint net-new concepts
        const constrainedStore = new WorldSeedGraphOverlayStore();
        constrainedStore.GraphType = WORLD_SEED_GRAPH.GraphTypes.ConstrainedKnowledge;
        constrainedStore.Chunks = [
            {
                ChunkID: 'unmatched-chunk-1',
                ContentItemID: 'unmatched-doc',
                ContentSourceID: 'src-untrusted',
                ContentItemTitle: 'Unmatched External Spec',
                HeadingPath: 'External > Unapproved Concept XYZ',
                Text: 'Unapproved external terminology that does not exist in Canon.',
                Tags: ['Unapproved Concept XYZ'],
                AuthorityTier: 'Reference',
                Sequence: 1,
            },
        ];
        const constrainedRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'canon://unmatched', 'unmatched-doc'));
        const constrainedOutcome = await stage!.Run(
            constrainedRecord,
            buildWorldStageContext(constrainedStore, 'GRAPH-CONSTRAINED'),
        );
        expect(constrainedOutcome.Status).toBe('Skipped');
        expect(constrainedStore.SavedConcepts).toHaveLength(0);

        // 5. Adversarial edge contract check: invalid edge types are rejected before persistence
        const rejectedCount = await constrainedStore.UpsertEdges(
            'GRAPH-CONSTRAINED',
            'concept-approved-grace',
            [
                {
                    EdgeTypeName: 'InventedInvalidEdgeType',
                    SourceEntityName: 'MJ: Graph Concepts',
                    SourceRecordID: 'concept-approved-grace',
                    TargetEntityName: 'MJ: Graph Concepts',
                    TargetRecordID: 'concept-other',
                    Weight: 0.5,
                    Confidence: 0.5,
                    Description: 'Should be rejected by contract check',
                },
            ],
            'Proposed',
        );
        expect(rejectedCount).toBe(0);
        expect(constrainedStore.RejectedEdges).toHaveLength(1);
    });

    it('computes the deterministic Wave 0 baseline and matches wave0-baseline.json identically', () => {
        const extracted = RunWave0DeterministicExtraction(CANON_GOLD_SET_CORPUS);
        const report = ScoreGoldSetExtraction(CANON_GOLD_SET_CORPUS, extracted, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        const snapshot = CreateWave0BaselineSnapshot(report);

        const baselinePath = join(__dirname, '..', '..', '..', 'evaluation', 'gold-set', 'wave0-baseline.json');
        const savedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Wave0BaselineSnapshot;

        expect(snapshot).toEqual(savedBaseline);
        expect(report.DocumentCount).toBe(15);
        expect(report.EquivalenceCollisions).toHaveLength(0);
        expect(report.MicroConceptMetrics.Precision).toBeGreaterThan(0.5);
        expect(report.MicroConceptMetrics.Recall).toBeGreaterThan(0.4);
        expect(report.MicroEdgeMetrics.Precision).toBeGreaterThan(0.5);
        expect(report.MicroEdgeMetrics.Recall).toBeGreaterThan(0.5);

        const selfDiff = CompareAgainstBaseline(report, savedBaseline);
        expect(selfDiff.MicroConceptDelta).toEqual({ PrecisionDelta: 0, RecallDelta: 0, F1Delta: 0 });
        expect(selfDiff.MicroEdgeDelta).toEqual({ PrecisionDelta: 0, RecallDelta: 0, F1Delta: 0 });
        expect(selfDiff.RegressedDocuments).toHaveLength(0);

        // Verify an oracle extraction using synonym aliases scores 1.0 and improves all deltas over Wave 0
        const oracleCandidate: CandidateExtractionSet = {
            ExtractorName: 'OracleSynonymAliasExtractor',
            Documents: CANON_GOLD_SET_CORPUS.Documents.map((doc) => ({
                DocumentID: doc.DocumentID,
                Concepts: doc.Concepts.map((c) => ({
                    Name: c.Synonyms[0] ?? c.CanonicalName,
                    ConceptType: c.ConceptType,
                })),
                Edges: doc.Edges.map((e) => ({
                    SourceName: e.SourceName,
                    EdgeTypeName: e.EdgeTypeName,
                    TargetName: e.TargetName,
                })),
            })),
        };
        const oracleReport = ScoreGoldSetExtraction(CANON_GOLD_SET_CORPUS, oracleCandidate, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        expect(oracleReport.MicroConceptMetrics.F1).toBe(1);
        expect(oracleReport.MicroEdgeMetrics.F1).toBe(1);

        const oracleDiff = CompareAgainstBaseline(oracleReport, savedBaseline);
        expect(oracleDiff.MicroConceptDelta.F1Delta).toBeGreaterThan(0.3);
        expect(oracleDiff.MicroEdgeDelta.F1Delta).toBeGreaterThan(0.2);
        expect(oracleDiff.RegressedDocuments).toHaveLength(0);
    });
});
