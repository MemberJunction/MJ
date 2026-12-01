import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    BasePipelineStage,
    ExtractSectionConceptsRequest,
    IGraphModelExtractor,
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
    REAL_DOCS_GOLD_CORPUS,
    REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1,
    RunRealPipelineExtraction,
    ScoreGoldSetExtraction,
    type CandidateExtractionSet,
    type Wave0BaselineSnapshot,
} from '../../../evaluation/gold-set/index.js';
import { CANON_GOLD_SET_CORPUS } from './fixtures/index.js';
import { WORLD_SEED_GRAPH } from './fixtures/world-seed-graph.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');

class WorldSeedGraphOverlayStore implements IGraphOverlayStore {
    public ExistingConcepts: ExistingGraphConceptSeed[] = [...WORLD_SEED_GRAPH.PreseededApprovedConcepts];
    public GroundingTargets: SchemaGroundingTarget[] = [];
    public Chunks: ContentChunkSeedInput[] = [];
    public GraphType: GraphTypeDescriptor = WORLD_SEED_GRAPH.GraphTypes.Canon;
    public SavedConcepts: Array<{ ID: string; GraphID: string; Status: GraphStageUpsertStatus; Concept: SynthesizedGraphConcept }> = [];
    public SavedEdges: Array<{ GraphID: string; ConceptID: string; Status: GraphStageUpsertStatus; Edge: SynthesizedGraphEdge }> = [];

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

    public async LoadItemTags(): Promise<string[]> {
        return [];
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
        status: GraphStageUpsertStatus,
    ): Promise<string> {
        const existing = this.ExistingConcepts.find((c) => c.ConceptID === concept.ExistingConceptID);
        if (existing && (existing.Status === 'Approved' || existing.Status === 'Deprecated')) {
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
        for (const edge of edges) {
            this.SavedEdges.push({ GraphID: graphID, ConceptID: conceptID, Status: status, Edge: edge });
        }
        return edges.length;
    }
}

function buildWorldStageContext(
    store: WorldSeedGraphOverlayStore,
    graphID: string,
    overrides: ContentSourceGraphOverlayConfig = {},
): StageContext {
    const contextUser = new UserInfo();
    contextUser.ID = '00000000-0000-0000-0000-000000000001';
    contextUser.Name = 'GoldSetUnitTestUser';

    const minimalProvider: Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> = {
        Entities: [],
        Applications: [],
        CurrentUser: contextUser,
    };

    return {
        ContextUser: contextUser,
        Provider: minimalProvider as IMetadataProvider,
        Configuration: {
            GraphOverlay: {
                Enabled: true,
                GraphID: graphID,
                ...overrides,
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
}

describe('Gold-Set Corpus Evaluation & Real 3-Stage Pipeline Baseline (@memberjunction/content-pipeline)', () => {
    it('validates the 10-document real repository corpus invariants and provenance', () => {
        expect(REAL_DOCS_GOLD_CORPUS.Documents).toHaveLength(10);
        expect(REAL_DOCS_GOLD_CORPUS.Version).toBe('1.2.0');
        expect(REAL_DOCS_GOLD_CORPUS.Provenance?.CorpusKind).toBe('real-pipeline-corpus');
        expect(REAL_DOCS_GOLD_CORPUS.Provenance?.DraftedByModel).toContain('claude-opus-4-6');
        expect(REAL_DOCS_GOLD_CORPUS.Provenance?.SponsorSpotCheckStatus).toBe('Completed');

        const domains = new Set(REAL_DOCS_GOLD_CORPUS.Documents.map((d) => d.Domain));
        expect(domains.size).toBe(5);
        let totalConcepts = 0;
        let totalEdges = 0;
        for (const doc of REAL_DOCS_GOLD_CORPUS.Documents) {
            expect(doc.RepoRelativePath.startsWith('guides/')).toBe(true);
            expect(doc.Concepts.length).toBeGreaterThanOrEqual(3);
            expect(doc.Edges.length).toBeGreaterThanOrEqual(0);
            totalConcepts += doc.Concepts.length;
            totalEdges += doc.Edges.length;
        }
        expect(totalConcepts).toBe(46);
        expect(totalEdges).toBe(24);
    });

    it('runs the real Segment -> Tag -> Graph pipeline over 10 repo guides cleanly skipping without a model and running deterministically with a gold-derived stub ModelExtractor', async () => {
        // Without a model or AI configuration, GraphStage skips cleanly and produces zero concepts/edges
        const skippedRun = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, { RepoRoot: REPO_ROOT });
        expect(skippedRun.ExtractorName).toBe('Wave1b-UnconfiguredSkip');
        expect(skippedRun.Documents).toHaveLength(10);
        for (const doc of skippedRun.Documents) {
            expect(doc.GraphStageStatus).toBe('Skipped');
            expect(doc.Concepts).toHaveLength(0);
            expect(doc.Edges).toHaveLength(0);
        }

        // With a gold-derived stub ModelExtractor (it returns the gold labels; it is not recorded model output),
        // only model-returned concepts/edges are emitted and tags never leak into Synonyms
        const goldDerivedStubExtractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req: ExtractSectionConceptsRequest) => {
                if (req.Section.Sequence > 0) {
                    return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
                }
                const doc = REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.DocumentID === req.Section.ContentItemID);
                const firstConcept = doc?.Concepts[0];
                return {
                    Concepts: firstConcept
                        ? [
                              {
                                  Name: firstConcept.CanonicalName,
                                  ConceptType: firstConcept.ConceptType,
                                  Description: `Gold-derived stub description for ${firstConcept.CanonicalName}`,
                                  Specification: `Gold-derived stub specification`,
                                  Synonyms: [...firstConcept.Synonyms],
                                  AuthorityTier: doc?.AuthorityTier ?? null,
                                  Confidence: 0.9,
                                  Citations: [],
                              },
                          ]
                        : [],
                    Edges: [],
                    ModelResolved: true,
                    CostUSD: 0.001,
                };
            },
        };

        const extracted1 = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
            RepoRoot: REPO_ROOT,
            ModelExtractor: goldDerivedStubExtractor,
        });
        const extracted2 = await RunRealPipelineExtraction(REAL_DOCS_GOLD_CORPUS, {
            RepoRoot: REPO_ROOT,
            ModelExtractor: goldDerivedStubExtractor,
        });

        const report1 = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted1, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        const report2 = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, extracted2, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        expect(CreateWave0BaselineSnapshot(report1)).toEqual(CreateWave0BaselineSnapshot(report2));
        expect(report1.DocumentCount).toBe(10);
        expect(report1.MicroConceptMetrics.PredictedCount).toBe(10);

        const baselinePath = join(__dirname, '..', '..', '..', 'evaluation', 'gold-set', 'wave0-real-pipeline-baseline.json');
        const savedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Wave0BaselineSnapshot;
        expect(savedBaseline.SchemaVersion).toBe('canon-gold-set-baseline/v1');
        expect(savedBaseline.DocumentCount).toBe(10);

        // Re-score the historical Wave 0 real-pipeline predictions against the matching v1.1.0 snapshot (Finding #20)
        const storedCandidate: CandidateExtractionSet = {
            ExtractorName: savedBaseline.ExtractorName,
            Documents: savedBaseline.PerDocumentSummary.map((d) => ({
                DocumentID: d.DocumentID,
                Concepts: d.PredictedConcepts,
                Edges: d.PredictedEdges,
            })),
        };
        const rescoredBaseline = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1, storedCandidate, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        expect(rescoredBaseline.MicroConceptMetrics).toEqual(savedBaseline.MicroConceptMetrics);
        expect(rescoredBaseline.MacroConceptMetrics).toEqual(savedBaseline.MacroConceptMetrics);
        expect(rescoredBaseline.MicroEdgeMetrics).toEqual(savedBaseline.MicroEdgeMetrics);
        expect(rescoredBaseline.MacroEdgeMetrics).toEqual(savedBaseline.MacroEdgeMetrics);
        expect(rescoredBaseline.EquivalenceCollisions.length).toBe(savedBaseline.CollisionCount);
    });

    it('validates the 15-document synthetic unit-test fixture corpus invariants and provenance', () => {
        expect(CANON_GOLD_SET_CORPUS.Documents).toHaveLength(15);
        expect(CANON_GOLD_SET_CORPUS.Provenance?.CorpusKind).toBe('synthetic-fixture-unit-test');
        expect(CANON_GOLD_SET_CORPUS.Provenance?.SponsorSpotCheckStatus).toBe('Pending');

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

    it('executes GraphStage on synthetic fixtures and enforces propose-only, conflict, and constrained taxonomy modes', async () => {
        const stage = BasePipelineStage.Resolve(GRAPH_STAGE);
        expect(stage).not.toBeNull();

        // 1. Run doc-01 (contains pre-seeded Approved concept) through GraphStage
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

        const doc01Extractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req) =>
                req.Section.SectionID !== doc01.Chunks[0].ChunkID
                    ? { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 }
                    : {
                          Concepts: [
                              {
                                  ExistingConceptID: 'concept-approved-grace',
                                  ExistingStatus: 'Approved',
                                  Name: 'Membership Grace Period',
                                  ConceptType: 'Policy',
                                  // Same definition as the stored row, so no alternate-definition proposal (finding 84).
                                  Description: 'Approved 60-day dues grace window prior to membership suspension.',
                                  Specification: '',
                                  Synonyms: [],
                                  AuthorityTier: 'Bylaws',
                                  Confidence: 0.95,
                                  Citations: [],
                              },
                              {
                                  Name: 'Grace Period Override Fee',
                                  ConceptType: 'Policy',
                                  Description: 'Proposed new policy concept.',
                                  Specification: 'Entered as Proposed.',
                                  Synonyms: [],
                                  AuthorityTier: 'Bylaws',
                                  Confidence: 0.85,
                                  Citations: [],
                              },
                          ],
                          Edges: [],
                          ModelResolved: true,
                          CostUSD: 0.001,
                      },
        };

        const record1 = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon://${doc01.DocumentID}`, doc01.DocumentID));
        record1.Propose('Title', doc01.Title, 1.0, 'Extract');
        // The source is ranked Bylaws like the stored concept, so the matching definition makes no proposal (finding 84).
        const outcome1 = await stage!.Run(record1, {
            ...buildWorldStageContext(store, 'GRAPH-CANON-WORLD', { AuthorityTier: 'Bylaws' }),
            Configuration: {
                ...buildWorldStageContext(store, 'GRAPH-CANON-WORLD', { AuthorityTier: 'Bylaws' }).Configuration,
                ModelExtractor: doc01Extractor,
            },
        });
        expect(outcome1.Status).toBe('Complete');

        expect(store.SavedConcepts).toHaveLength(1);
        expect(store.SavedConcepts.some((c) => c.ID === 'concept-approved-grace')).toBe(false);
        expect(store.SavedConcepts.every((c) => c.Status === 'Proposed')).toBe(true);

        const summary1 = record1.GetExtension<GraphStageExecutionSummary>('Graph', 'summary');
        expect(summary1?.SynthesizedResults).toHaveLength(2);

        // 2. Verify Contradicts edge creation on doc-02 with ModelExtractor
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

        const doc02Extractor: IGraphModelExtractor = {
            CanResolveModel: async () => ({ Resolved: true }),
            ExtractSection: async (req) => ({
                Concepts: [
                    {
                        Name: 'Late Renewal Penalty Fee',
                        ConceptType: 'Policy',
                        Description: 'Conflict policy across sections.',
                        Specification: '$75 vs $150.',
                        Synonyms: [],
                        AuthorityTier: doc02.AuthorityTier,
                        Confidence: 0.9,
                        Citations: [],
                    },
                ],
                Edges: [
                    {
                        EdgeTypeName: 'Contradicts',
                        SourceEntityName: 'MJ: Graph Concepts',
                        SourceRecordID: 'concept:Late Renewal Penalty Fee',
                        TargetEntityName: 'MJ: Content Item Chunks',
                        TargetRecordID: req.Section.SectionID,
                        Weight: 0.9,
                        Confidence: 0.85,
                        Origin: 'Inferred',
                        Description: 'Threshold conflict across sources',
                    },
                ],
                ModelResolved: true,
                CostUSD: 0.001,
            }),
        };

        const record2 = new WorkingRecord(new WorkingRecordIdentity('Content Item', `canon://${doc02.DocumentID}`, doc02.DocumentID));
        record2.Propose('Title', doc02.Title, 1.0, 'Extract');
        const ctx2 = buildWorldStageContext(doc02Store, 'GRAPH-CANON-WORLD');
        const outcome2 = await stage!.Run(record2, {
            ...ctx2,
            Configuration: { ...ctx2.Configuration, ModelExtractor: doc02Extractor },
        });
        expect(outcome2.Status).toBe('Complete');
        expect(doc02Store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'Contradicts' && e.Status === 'Proposed')).toBe(true);

        // 3. With no resolvable model/AI configuration, GraphStage skips cleanly
        const unconfiguredStore = new WorldSeedGraphOverlayStore();
        unconfiguredStore.Chunks = [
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
        const unconfiguredRecord = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'canon://unmatched', 'unmatched-doc'));
        const skippedOutcome = await stage!.Run(
            unconfiguredRecord,
            buildWorldStageContext(unconfiguredStore, 'GRAPH-CONSTRAINED'),
        );
        expect(skippedOutcome.Status).toBe('Skipped');
        expect(unconfiguredStore.SavedConcepts).toHaveLength(0);
    });

    it('re-scores wave0-baseline.json stored predictions exactly and computes oracle precision/recall/F1 scores cleanly', () => {
        const baselinePath = join(__dirname, '..', '..', '..', 'evaluation', 'gold-set', 'wave0-baseline.json');
        const savedBaseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Wave0BaselineSnapshot;

        const storedCandidate: CandidateExtractionSet = {
            ExtractorName: savedBaseline.ExtractorName,
            Documents: savedBaseline.PerDocumentSummary.map((d) => ({
                DocumentID: d.DocumentID,
                Concepts: d.PredictedConcepts,
                Edges: d.PredictedEdges,
            })),
        };
        const rescoredBaseline = ScoreGoldSetExtraction(CANON_GOLD_SET_CORPUS, storedCandidate, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        expect(rescoredBaseline.MicroConceptMetrics).toEqual(savedBaseline.MicroConceptMetrics);
        expect(rescoredBaseline.MacroConceptMetrics).toEqual(savedBaseline.MacroConceptMetrics);
        expect(rescoredBaseline.MicroEdgeMetrics).toEqual(savedBaseline.MicroEdgeMetrics);
        expect(rescoredBaseline.MacroEdgeMetrics).toEqual(savedBaseline.MacroEdgeMetrics);
        expect(rescoredBaseline.EquivalenceCollisions.length).toBe(savedBaseline.CollisionCount);

        // Verify an oracle extraction using synonym aliases scores 1.0 and improves all deltas over Wave 0 baseline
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
