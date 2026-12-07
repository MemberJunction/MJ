/**
 * Unit tests for GraphStageConceptWriter two-phase writes and batched lookups (Findings 456 & 461).
 */
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import type {
    ExistingGraphConceptSeed,
    StageContext,
    SynthesizedGraphConcept,
    SynthesizedGraphEdge,
} from '@memberjunction/content-pipeline-base';
import { PersistSectionResults } from '../stages/GraphStageConceptWriter.js';
import type { IGraphOverlayStore } from '../stages/GraphStage.js';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const CHUNK_1 = '22222222-2222-4222-8222-222222222221';
const CHUNK_2 = '22222222-2222-4222-8222-222222222222';
const ENTITY_ROW_ID = '33333333-3333-4333-8333-333333333333';
const runUser = { ID: '44444444-4444-4444-8444-444444444444', Name: 'Extractor', UserRoles: [] } as unknown as UserInfo;

function makeStageContext(): StageContext {
    return {
        IsTest: false,
        ContextUser: runUser,
        Provider: {} as unknown as IMetadataProvider,
        Configuration: {},
        Signal: new AbortController().signal,
        Log: { Info: vi.fn(), Warning: vi.fn(), Error: vi.fn() },
        ReportProgress: vi.fn(),
    } as unknown as StageContext;
}

function makeConcept(name: string, existingId?: string): SynthesizedGraphConcept {
    return {
        Name: name,
        ConceptType: 'Term',
        Description: `${name} description`,
        Specification: null,
        Synonyms: [],
        AuthorityTier: null,
        Confidence: 0.9,
        Citations: [],
        ...(existingId ? { ExistingConceptID: existingId, ExistingStatus: 'Approved' as const } : {}),
    };
}

describe('GraphStageConceptWriter (Findings 456 & 461)', () => {
    it('Finding 456: writes ALL concepts and ALL SourcedFrom edges in Phase 1 BEFORE inter-concept (A -> B) and concept-to-entity edges in Phase 2', async () => {
        const conceptIdByName = new Map<string, string>();
        const sourcedConceptIDs = new Set<string>();
        const edgeWriteOrder: string[] = [];
        let seq = 1;

        const store: IGraphOverlayStore = {
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            UpsertConcept: async (_graphID, concept) => {
                const id = `55555555-5555-4555-8555-00000000000${seq++}`;
                conceptIdByName.set(concept.Name, id);
                return id;
            },
            UpsertEdges: async (_graphID, _anchorId, edges) => {
                for (const edge of edges) {
                    edgeWriteOrder.push(`${edge.EdgeTypeName}:${edge.SourceRecordID}->${edge.TargetRecordID}`);
                    if (edge.EdgeTypeName === 'SourcedFrom') {
                        sourcedConceptIDs.add(edge.SourceRecordID);
                    } else {
                        // Simulate InferredConceptProvenancePolicy: EVERY concept endpoint MUST already have a SourcedFrom edge!
                        if (edge.SourceEntityName === 'MJ: Graph Concepts' && !sourcedConceptIDs.has(edge.SourceRecordID)) {
                            throw new Error(`Source concept '${edge.SourceRecordID}' has no SourcedFrom edge yet!`);
                        }
                        if (edge.TargetEntityName === 'MJ: Graph Concepts' && !sourcedConceptIDs.has(edge.TargetRecordID)) {
                            throw new Error(`Target concept '${edge.TargetRecordID}' has no SourcedFrom edge yet!`);
                        }
                    }
                }
                return edges.length;
            },
        };

        const concepts = [makeConcept('Concept A'), makeConcept('Concept B')];
        // Deliberately place inter-concept edge A -> B and concept-to-entity edge BEFORE B's SourcedFrom!
        const edges: SynthesizedGraphEdge[] = [
            {
                EdgeTypeName: 'SourcedFrom',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: 'concept:Concept A',
                TargetEntityName: 'MJ: Content Item Chunks',
                TargetRecordID: CHUNK_1,
                Weight: 1,
                Confidence: 0.9,
                Description: 'A sourced from chunk 1',
            },
            {
                EdgeTypeName: 'RelatedTo',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: 'concept:Concept A',
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: 'concept:Concept B',
                Weight: 0.8,
                Confidence: 0.85,
                Description: 'A relates to B',
            },
            {
                EdgeTypeName: 'Describes',
                SourceEntityName: 'MJ: Entities',
                SourceRecordID: ENTITY_ROW_ID,
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: 'concept:Concept B',
                Weight: 0.9,
                Confidence: 0.9,
                Description: 'Entity describes B',
            },
            {
                EdgeTypeName: 'SourcedFrom',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: 'concept:Concept B',
                TargetEntityName: 'MJ: Content Item Chunks',
                TargetRecordID: CHUNK_2,
                Weight: 1,
                Confidence: 0.9,
                Description: 'B sourced from chunk 2',
            },
        ];

        const result = await PersistSectionResults(
            {
                GraphID: GRAPH_ID,
                Section: {
                    SectionID: CHUNK_1,
                    ContentItemID: '66666666-6666-4666-8666-666666666666',
                    ContentSourceID: '77777777-7777-4777-8777-777777777777',
                    Text: 'Sample text',
                    ContentHash: 'h1',
                    HeadingPath: null,
                    Tags: [],
                    AuthorityTier: null,
                },
                PromptRunID: null,
                TaxonomyMode: 'auto-grow',
                MaxNewConceptsPerRun: null,
                BoundConceptsByID: new Map(),
                SynthesizedResults: [],
                PersistedConceptIDsThisRun: new UUIDSet(),
                Store: store,
                Context: makeStageContext(),
            },
            concepts,
            edges,
        );

        expect(result).toEqual({
            ConceptCount: 2,
            EdgeCount: 4,
            MatchedExistingCount: 0,
            DroppedTaxonomyOrBudgetCount: 0,
            SkippedNonPersistModeCount: 0,
        });
        // Phase 1 wrote BOTH SourcedFrom edges before Phase 2 wrote RelatedTo (A -> B) and Describes (Entity -> B)
        expect(edgeWriteOrder.slice(0, 2).every((e) => e.startsWith('SourcedFrom:'))).toBe(true);
        expect(edgeWriteOrder.slice(2).map((e) => e.split(':')[0])).toEqual(['RelatedTo', 'Describes']);
    });

    it('Finding 461: batches existing-concept verification into ONE LoadConceptsByIDs call and batches edge writes per phase', async () => {
        const EXISTING_1 = '88888888-8888-4888-8888-888888888881';
        const EXISTING_2 = '88888888-8888-4888-8888-888888888882';
        const EXISTING_3 = '88888888-8888-4888-8888-888888888883';

        const loadByIdsSpy = vi.fn(async (_graphID: string, ids: readonly string[]): Promise<ExistingGraphConceptSeed[]> =>
            ids.map((id, idx) => ({
                ConceptID: id,
                Name: `Existing ${idx + 1}`,
                ConceptType: 'Term',
                Synonyms: [],
                Status: 'Approved',
            })),
        );
        const upsertConceptSpy = vi.fn(async () => 'should-not-be-called');
        const upsertEdgesSpy = vi.fn(async (_g: string, _a: string, batch: readonly SynthesizedGraphEdge[]) => batch.length);

        const store: IGraphOverlayStore = {
            LoadConceptsByIDs: loadByIdsSpy,
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            UpsertConcept: upsertConceptSpy,
            UpsertEdges: upsertEdgesSpy,
        };

        const concepts = [
            makeConcept('Existing 1', EXISTING_1),
            makeConcept('Existing 2', EXISTING_2),
            makeConcept('Existing 3', EXISTING_3),
        ];
        const edges: SynthesizedGraphEdge[] = [
            { EdgeTypeName: 'SourcedFrom', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: EXISTING_1, TargetEntityName: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_1, Weight: 1, Confidence: 0.9, Description: 's1' },
            { EdgeTypeName: 'SourcedFrom', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: EXISTING_2, TargetEntityName: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_1, Weight: 1, Confidence: 0.9, Description: 's2' },
            { EdgeTypeName: 'SourcedFrom', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: EXISTING_3, TargetEntityName: 'MJ: Content Item Chunks', TargetRecordID: CHUNK_1, Weight: 1, Confidence: 0.9, Description: 's3' },
            { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: EXISTING_1, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: EXISTING_2, Weight: 0.8, Confidence: 0.8, Description: 'r1' },
            { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: EXISTING_2, TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: EXISTING_3, Weight: 0.8, Confidence: 0.8, Description: 'r2' },
        ];

        const res = await PersistSectionResults(
            {
                GraphID: GRAPH_ID,
                Section: {
                    SectionID: CHUNK_1,
                    ContentItemID: '66666666-6666-4666-8666-666666666666',
                    ContentSourceID: '77777777-7777-4777-8777-777777777777',
                    Text: 'Sample',
                    ContentHash: 'h2',
                    HeadingPath: null,
                    Tags: [],
                    AuthorityTier: null,
                },
                PromptRunID: null,
                TaxonomyMode: 'auto-grow',
                MaxNewConceptsPerRun: null,
                BoundConceptsByID: new Map(),
                SynthesizedResults: [],
                PersistedConceptIDsThisRun: new UUIDSet(),
                Store: store,
                Context: makeStageContext(),
            },
            concepts,
            edges,
        );

        expect(res).toEqual({
            ConceptCount: 0,
            EdgeCount: 5,
            MatchedExistingCount: 3,
            DroppedTaxonomyOrBudgetCount: 0,
            SkippedNonPersistModeCount: 0,
        });
        // 1 batched LoadConceptsByIDs lookup for all 3 existing concepts, 0 per-concept UpsertConcept calls!
        expect(loadByIdsSpy).toHaveBeenCalledTimes(1);
        expect(loadByIdsSpy.mock.calls[0][1]).toEqual([EXISTING_1, EXISTING_2, EXISTING_3]);
        expect(upsertConceptSpy).not.toHaveBeenCalled();
        // 2 batched UpsertEdges calls (Phase 1 SourcedFrom batch of 3 + Phase 2 RelatedTo batch of 2) instead of 3+ per-concept calls!
        expect(upsertEdgesSpy).toHaveBeenCalledTimes(2);
        expect(upsertEdgesSpy.mock.calls[0][2]).toHaveLength(3);
        expect(upsertEdgesSpy.mock.calls[1][2]).toHaveLength(2);
    });

    it('Finding 716 / 723 / 725 / 594: PersistSectionResults stamps section ContentItemID, distinct Citation ChunkID (or MediaChunkRange fallback), and ProposingModelID onto concepts and edges', async () => {
        const SECTION_ITEM_ID = '66666666-6666-4666-8666-666666666716';
        const SECTION_ID = '22222222-2222-4222-8222-222222222700';
        const CITATION_CHUNK_ID = '22222222-2222-4222-8222-222222222715';
        const MEDIA_CHUNK_ID = '22222222-2222-4222-8222-222222222716';
        const PROPOSING_MODEL_ID = '99999999-9999-4999-8999-999999999594';
        let seq = 1;
        const capturedConcepts: SynthesizedGraphConcept[] = [];
        const capturedEdges: SynthesizedGraphEdge[] = [];

        const store: IGraphOverlayStore = {
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            UpsertConcept: async (_graphID, concept) => {
                capturedConcepts.push(concept);
                return `55555555-5555-4555-8555-00000000716${seq++}`;
            },
            UpsertEdges: async (_graphID, _anchorId, batch) => {
                capturedEdges.push(...batch);
                return batch.length;
            },
        };

        const conceptWithCitation: SynthesizedGraphConcept = {
            ...makeConcept('Cited Metric'),
            Citations: [
                {
                    ContentItemID: SECTION_ITEM_ID,
                    ChunkID: CITATION_CHUNK_ID,
                    AuthorityTier: null,
                    Excerpt: 'Cited metric definition.',
                },
            ],
        };
        const conceptWithoutCitation = makeConcept('Uncited Metric');
        const thirdUncited = makeConcept('Media Fallback Metric');

        const inputEdges: SynthesizedGraphEdge[] = [
            {
                EdgeTypeName: 'RelatedTo',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: 'concept:Cited Metric',
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: 'concept:Uncited Metric',
                Weight: 0.8,
                Confidence: 0.85,
                Description: 'Cited metric relates to uncited metric',
            },
            {
                EdgeTypeName: 'RelatedTo',
                SourceEntityName: 'MJ: Graph Concepts',
                SourceRecordID: 'concept:Uncited Metric',
                TargetEntityName: 'MJ: Graph Concepts',
                TargetRecordID: 'concept:Media Fallback Metric',
                Weight: 0.75,
                Confidence: 0.8,
                Description: 'Uncited pair falls back to section media chunk',
            },
        ];

        const res = await PersistSectionResults(
            {
                GraphID: GRAPH_ID,
                Section: {
                    SectionID: SECTION_ID,
                    ContentItemID: SECTION_ITEM_ID,
                    ContentSourceID: '77777777-7777-4777-8777-777777777777',
                    Text: 'Metrics section text',
                    Hints: { Title: 'Metrics', HeadingPath: null, Tags: [], URL: null, FileType: null, AuthorityTier: null },
                    ContentHash: 'h716',
                    Sequence: 0,
                    MediaChunkRanges: [{ ChunkID: MEDIA_CHUNK_ID, Sequence: 0, StartMs: 0, EndMs: 20_000 }],
                },
                PromptRunID: null,
                ProposingModelID: PROPOSING_MODEL_ID,
                TaxonomyMode: 'auto-grow',
                MaxNewConceptsPerRun: null,
                BoundConceptsByID: new Map(),
                SynthesizedResults: [],
                PersistedConceptIDsThisRun: new UUIDSet(),
                Store: store,
                Context: makeStageContext(),
            },
            [conceptWithCitation, conceptWithoutCitation, thirdUncited],
            inputEdges,
        );

        expect(res).toEqual({
            ConceptCount: 3,
            EdgeCount: 2,
            MatchedExistingCount: 0,
            DroppedTaxonomyOrBudgetCount: 0,
            SkippedNonPersistModeCount: 0,
        });
        expect(capturedConcepts).toHaveLength(3);
        expect(capturedConcepts.every((c) => c.ProposingModelID === PROPOSING_MODEL_ID)).toBe(true);
        expect(capturedEdges).toHaveLength(2);
        const citedPairEdge = capturedEdges.find((e) => e.Description === 'Cited metric relates to uncited metric');
        const fallbackPairEdge = capturedEdges.find((e) => e.Description === 'Uncited pair falls back to section media chunk');
        expect(citedPairEdge?.SourceContentItemID).toBe(SECTION_ITEM_ID);
        expect(citedPairEdge?.SourceChunkID).toBe(CITATION_CHUNK_ID);
        expect(citedPairEdge?.SourceChunkID).not.toBe(SECTION_ID);
        expect(citedPairEdge?.ProposingModelID).toBe(PROPOSING_MODEL_ID);
        expect(fallbackPairEdge?.SourceContentItemID).toBe(SECTION_ITEM_ID);
        expect(fallbackPairEdge?.SourceChunkID).toBe(MEDIA_CHUNK_ID);
        expect(fallbackPairEdge?.ProposingModelID).toBe(PROPOSING_MODEL_ID);
    });

    it('Pro #8: IsTest skips DB writes and counts skipped new concepts in SkippedNonPersistModeCount', async () => {
        const upsertConceptSpy = vi.fn(async () => 'should-not-be-called');
        const store: IGraphOverlayStore = {
            LoadRejectedConceptIDs: async () => new UUIDSet(),
            LookupRejectedConceptsByNameOrSynonym: async () => [],
            UpsertConcept: upsertConceptSpy,
            UpsertEdges: async () => 0,
        };
        const res = await PersistSectionResults(
            {
                GraphID: GRAPH_ID,
                Section: {
                    SectionID: CHUNK_1,
                    ContentItemID: '66666666-6666-4666-8666-666666666666',
                    ContentSourceID: '77777777-7777-4777-8777-777777777777',
                    Text: 'Test mode text',
                    ContentHash: 'h-test',
                    HeadingPath: null,
                    Tags: [],
                    AuthorityTier: null,
                },
                PromptRunID: null,
                TaxonomyMode: 'auto-grow',
                MaxNewConceptsPerRun: null,
                BoundConceptsByID: new Map(),
                SynthesizedResults: [],
                PersistedConceptIDsThisRun: new UUIDSet(),
                Store: store,
                Context: { ...makeStageContext(), IsTest: true },
            },
            [makeConcept('Test Only Concept')],
            [],
        );
        expect(upsertConceptSpy).not.toHaveBeenCalled();
        expect(res).toEqual({
            ConceptCount: 0,
            EdgeCount: 0,
            MatchedExistingCount: 0,
            DroppedTaxonomyOrBudgetCount: 0,
            SkippedNonPersistModeCount: 1,
        });
    });
});
