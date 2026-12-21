/**
 * @fileoverview Unit tests for Canon Slice 6.1 vector matching inside `GraphStage`:
 *   - Stored chunk vector reuse (0 chunk re-embeds; missing vector -> Retry, no hash)
 *   - In-run concept visibility (section 1 concept offered to section 2 via `InRunConceptVectors`)
 *   - All 5 concept matcher verdicts (`same` active + `proposedSynonym`, `same` rejected -> 0 writes,
 *     `broader`, `narrower` setting `ParentID`, `conflicts` -> `Contradicts`, `distinct`)
 *   - Malformed matcher JSON / out-of-set `matchedConceptId` -> section fails (`Retry`, no hash)
 *   - Hidden concept readability gate (W1B_6) post-search before extraction AND matcher prompts
 *   - Grounding targets queried by stored chunk vector + post-search readability filter
 *   - Two consecutive runs over identical content produce identical rows & zero near-duplicates
 *   - Zero whole-graph loads on `EntityGraphOverlayStore` (`RunView` spy verification)
 *   - Graph-enabled Content Source vector routing in `ContentVectorInfrastructure`
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as MJCore from '@memberjunction/core';
import { UserInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { ApplicationSettingEngine, KnowledgeHubMetadataEngine, type MJContentItemEntity, type MJContentSourceEntity, type MJGraphConceptEntity, type MJVectorDatabaseEntity, type MJVectorIndexEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEmbeddingRunner } from '@memberjunction/ai-prompts';
import type { VectorDBBase } from '@memberjunction/ai-vectordb';
import { ContentVectorInfrastructure } from '@memberjunction/content-autotagging';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { GraphModelExtractionError, type ExistingGraphConceptSeed, type GraphConceptTypeDescriptor, type ResolvedGraphOverlayConfig, type SchemaGroundingTarget, type StageContext, type SynthesizedGraphConcept, type SynthesizedGraphEdge, WorkingRecord, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { ManagedPromptConceptResolutionModel, MatchSectionConcepts, PROPOSED_SYNONYM_ATTRIBUTE_KEY, ValidateConceptMatchPayload, type ConceptResolutionModelRequest, type ConceptResolutionModelResponse, type IConceptResolutionModel } from '../../graph/CanonConceptMatcher.js';
import { CANON_VECTOR_SETTING_KEYS, DEFAULT_CANON_VECTOR_SETTINGS, type CanonVectorSettings } from '../../graph/CanonEmbeddingConfig.js';
import { BuildConceptTemplateData, CosineSimilarity, FetchStoredVectors, RenderCanonTemplateText, type InRunConceptVectorEntry, type ResolvedCanonTemplate, type ScoredConceptCandidate } from '../../graph/CanonVectorStore.js';
import { CreateGraphExtractionCostTracker } from '../../stages/GraphExtractionCostTracker.js';
import { NewExtractionRunState } from '../../stages/GraphStageRunState.js';
import { EntityGraphOverlayStore } from '../../stages/EntityGraphOverlayStore.js';
import { FilterGroundingTargetsReadableByEveryContentReader, GroundingTargetReadError, type GroundingCandidateRef } from '../../stages/EntityGroundingTargetReader.js';
import { GRAPH_STAGE, GraphStage, type GraphStageExecutionSummary, type IGraphOverlayStore } from '../../stages/GraphStage.js';
import { ValidateAndPersistSection, type ICanonVectorPipelineAdapter } from '../../stages/GraphStageSectionPersister.js';
import { DeterministicHashEmbedding } from '../graph/DeterministicHashEmbedding.js';
import { concept, extractorReturning, makeRecord, ok, seed, summaryOf } from './graph-stage-test-helpers.js';

const GRAPH_ID = '11111111-1111-4111-8111-111111111111';
const USER = new UserInfo(undefined, { ID: '22222222-2222-4222-8222-222222222222', Name: 'Tester', Email: 't@test.mj' });
const SHIPPED_CONCEPT_TEMPLATE: ResolvedCanonTemplate = {
    Template: null,
    TemplateContent: null,
    TemplateContentID: 'tc-shipped-concepts',
    TemplateText: readFileSync(resolve(__dirname, '../../../../../../metadata/entity-documents/templates/mj-graph-concepts-canon.njk'), 'utf8'),
};

function renderTestConceptText(c: { readonly Name: string; readonly ConceptType?: string | null; readonly Synonyms?: readonly string[] | string | null; readonly Description?: string | null; readonly Specification?: string | null }): Promise<string> {
    return RenderCanonTemplateText(SHIPPED_CONCEPT_TEMPLATE, BuildConceptTemplateData(c), USER);
}

function sourcedFrom(src: string, sectionID: string, description = 'provenance'): SynthesizedGraphEdge {
    return { EdgeTypeName: 'SourcedFrom', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: src, TargetEntityName: 'MJ: Content Item Chunks', TargetRecordID: sectionID, Weight: 1, Confidence: 0.9, Origin: 'Inferred', Description: description };
}

function verdictRes(decision: string, matchedConceptId: string | null = null, reason = decision, promptRunID: string | null = null): ConceptResolutionModelResponse {
    return { RawPayload: { decision, matchedConceptId, confidence: 0.92, reason }, CostUSD: 0.001, PromptRunID: promptRunID };
}

class VectorBackedTestStore implements IGraphOverlayStore {
    public ConceptsByID = new UUIDMap<ExistingGraphConceptSeed>();
    public ReadableIDs: Set<string> | null = null;
    public RejectedIDs = new UUIDSet();
    public Hashes = new Map<string, Record<string, string>>();
    public SavedConcepts: Array<{ ID: string; Concept: SynthesizedGraphConcept; ParentID: string | null }> = [];
    public SavedEdges: Array<{ ConceptID: string; Edge: SynthesizedGraphEdge }> = [];
    public ConceptTypes: GraphConceptTypeDescriptor[] = [
        { ID: 'ct-policy', Name: 'Policy', Rank: 10 },
        { ID: 'ct-metric', Name: 'Metric', Rank: 20 },
        { ID: 'ct-term', Name: 'Term', Rank: 60 },
    ];
    private seq = 0;

    public SeedConcept(c: ExistingGraphConceptSeed): void { this.ConceptsByID.Set(c.ConceptID, c); }
    public async LoadConceptsByIDs(_graphID: string, ids: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        return ids.map((id) => this.ConceptsByID.Get(id)).filter((c): c is ExistingGraphConceptSeed => c !== undefined);
    }
    public async LookupConceptsByNames(_graphID: string, names: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(names.map((n) => n.trim().toLowerCase()));
        return Array.from(this.ConceptsByID.Values()).filter((c) => wanted.has(c.Name.trim().toLowerCase()));
    }
    public async LoadRejectedConceptIDs(_graphID: string, conceptIDs: readonly string[]): Promise<UUIDSet> {
        const out = new UUIDSet();
        for (const id of conceptIDs) {
            if (this.RejectedIDs.Has(id) || this.ConceptsByID.Get(id)?.Status === 'Rejected') out.Add(id);
        }
        return out;
    }
    public async LookupRejectedConceptsByNameOrSynonym(_graphID: string, candidateTerms: readonly string[]): Promise<ExistingGraphConceptSeed[]> {
        const wanted = new Set(candidateTerms.map((n) => n.trim().toLowerCase()));
        return Array.from(this.ConceptsByID.Values()).filter((c) => (this.RejectedIDs.Has(c.ConceptID) || c.Status === 'Rejected') && (wanted.has(c.Name.trim().toLowerCase()) || (c.Synonyms ?? []).some((s) => wanted.has(s.trim().toLowerCase()))));
    }
    public async FilterConceptsReadableByItemReaders(_g: string, _c: boolean, _i: string, concepts: readonly ExistingGraphConceptSeed[]): Promise<ExistingGraphConceptSeed[]> {
        return concepts.filter((c) => this.ReadableIDs === null || this.ReadableIDs.has(c.ConceptID));
    }
    public async LoadConceptTypes(): Promise<GraphConceptTypeDescriptor[]> { return this.ConceptTypes; }
    public async LoadExtractionSectionHashes(itemID: string, graphID: string): Promise<Record<string, string>> { return { ...(this.Hashes.get(`${itemID}::${graphID}`) ?? {}) }; }
    public async SaveExtractionSectionHashes(itemID: string, graphID: string, hashes: Readonly<Record<string, string>>): Promise<void> { this.Hashes.set(`${itemID}::${graphID}`, { ...hashes }); }
    public async UpsertConcept(_g: string, c: SynthesizedGraphConcept, status: MJGraphConceptEntity['Status'], _u?: UserInfo, _p?: IMetadataProvider, parentConceptID?: string | null): Promise<string> {
        if (c.ExistingConceptID) return c.ExistingConceptID;
        const id = `33333333-3333-4333-8333-${String(++this.seq).padStart(12, '0')}`;
        this.SavedConcepts.push({ ID: id, Concept: c, ParentID: parentConceptID ?? null });
        this.ConceptsByID.Set(id, { ConceptID: id, Name: c.Name, ConceptType: c.ConceptType, Status: status, Synonyms: [...c.Synonyms], Description: c.Description, Specification: c.Specification });
        return id;
    }
    public async UpsertEdges(_g: string, conceptID: string, edges: readonly SynthesizedGraphEdge[]): Promise<number> {
        for (const edge of edges) this.SavedEdges.push({ ConceptID: conceptID, Edge: edge });
        return edges.length;
    }
}

interface TestVectorHarness {
    embedder: DeterministicHashEmbedding;
    chunkVectors: Map<string, number[]>;
    conceptIndex: Map<string, { ConceptID: string; Vector: number[] }>;
    groundingIndex: Array<{ Target: SchemaGroundingTarget; Vector: number[] }>;
    fetchCalls: string[][];
    embeddedTexts: string[];
    syncedConceptIDs: string[];
    matcherRequests: ConceptResolutionModelRequest[];
    adapter: ICanonVectorPipelineAdapter;
}

function buildTestVectorHarness(
    store: VectorBackedTestStore,
    resolveVerdict: (req: ConceptResolutionModelRequest) => ConceptResolutionModelResponse,
    settingOverrides: Partial<CanonVectorSettings> = {},
): TestVectorHarness {
    const embedder = new DeterministicHashEmbedding();
    const chunkVectors = new Map<string, number[]>();
    const conceptIndex = new Map<string, { ConceptID: string; Vector: number[] }>();
    const groundingIndex: Array<{ Target: SchemaGroundingTarget; Vector: number[] }> = [];
    const fetchCalls: string[][] = [];
    const embeddedTexts: string[] = [];
    const syncedConceptIDs: string[] = [];
    const matcherRequests: ConceptResolutionModelRequest[] = [];

    const settings: CanonVectorSettings = { ...DEFAULT_CANON_VECTOR_SETTINGS, ...settingOverrides };
    const resolutionModel: IConceptResolutionModel = {
        ResolveConcept: async (req) => { matcherRequests.push(req); return resolveVerdict(req); },
    };
    const adapter: ICanonVectorPipelineAdapter = {
        Settings: settings,
        ResolutionModel: resolutionModel,
        FetchChunkVectors: async (ids) => {
            fetchCalls.push([...ids]);
            const out = new Map<string, number[]>();
            for (const id of ids) { const v = chunkVectors.get(id); if (v) { out.set(id, v); out.set(id.toLowerCase(), v); } }
            return out;
        },
        QueryConceptCandidates: async (graphID, queryVector, topK, overfetchFactor, minScore, inRunConceptVectors) => {
            const overfetchK = Math.max(topK, topK * Math.max(1, overfetchFactor));
            const scoreByID = new UUIDMap<{ Score: number; FromInRun: boolean }>();
            for (const entry of conceptIndex.values()) {
                const score = CosineSimilarity(queryVector, entry.Vector);
                if (score >= minScore) scoreByID.Set(entry.ConceptID, { Score: score, FromInRun: false });
            }
            for (const entry of inRunConceptVectors.values()) {
                const score = CosineSimilarity(queryVector, entry.Vector);
                if (score >= minScore) {
                    const prev = scoreByID.Get(entry.Seed.ConceptID);
                    if (!prev || score >= prev.Score) scoreByID.Set(entry.Seed.ConceptID, { Score: score, FromInRun: true });
                }
            }
            const ranked = Array.from(scoreByID).sort((a, b) => b[1].Score - a[1].Score || a[0].localeCompare(b[0])).slice(0, overfetchK);
            const dbIDs = ranked.filter(([id, m]) => !m.FromInRun && !inRunConceptVectors.has(NormalizeUUID(id))).map(([id]) => id);
            const hydrated = dbIDs.length > 0 ? await store.LoadConceptsByIDs(graphID, dbIDs) : [];
            const hydratedMap = new UUIDMap<ExistingGraphConceptSeed>(hydrated.map((c) => [c.ConceptID, c] as const));
            const results: ScoredConceptCandidate[] = [];
            for (const [id, meta] of ranked) {
                const inRun = inRunConceptVectors.get(NormalizeUUID(id));
                const s = inRun?.Seed ?? hydratedMap.Get(id);
                if (s) results.push({ Seed: s, Score: meta.Score, FromInRun: inRun !== undefined });
            }
            return results;
        },
        QueryGroundingCandidates: async (chunkVector, groundingMode, topK, _overfetchFactor, minScore) => {
            if (groundingMode === 'none') return { Selected: [], DroppedCount: 0 };
            const scored = groundingIndex.map((g) => ({ Target: g.Target, Score: CosineSimilarity(chunkVector, g.Vector) })).filter((g) => g.Score >= minScore).sort((a, b) => b.Score - a.Score);
            const selected = scored.slice(0, topK).map((s) => s.Target);
            return { Selected: selected, DroppedCount: Math.max(0, scored.length - selected.length) };
        },
        EmbedConceptText: async (text) => { embeddedTexts.push(text); return embedder.EmbedTextSync(text); },
        RenderConceptText: (c) => renderTestConceptText(c),
        SyncConceptVector: async (_graphID, c, _status, existingVector, inRunConceptVectors) => {
            const vector = existingVector && existingVector.length > 0 ? [...existingVector] : embedder.EmbedTextSync(await renderTestConceptText(c));
            syncedConceptIDs.push(c.ConceptID);
            conceptIndex.set(NormalizeUUID(c.ConceptID), { ConceptID: c.ConceptID, Vector: vector });
            inRunConceptVectors.set(NormalizeUUID(c.ConceptID), { Seed: c, Vector: vector });
            return vector;
        },
    };
    return { embedder, chunkVectors, conceptIndex, groundingIndex, fetchCalls, embeddedTexts, syncedConceptIDs, matcherRequests, adapter };
}

function makeVectorRecord(itemID: string, sections: Array<{ id: string; text: string; vectorRecordID?: string | null }>): WorkingRecord {
    const rec = new WorkingRecord(new WorkingRecordIdentity('Content Item', `https://canon.test/${itemID}`, itemID));
    rec.Propose('Title', `Doc ${itemID}`);
    rec.SetExtension('Pipeline', 'contentSourceID', 'source-canon');
    sections.forEach((sec, idx) => {
        const chunk = new WorkingRecord(new WorkingRecordIdentity('Content Item Chunk', sec.id, sec.id));
        chunk.Propose('Text', sec.text);
        chunk.SetExtension('Pipeline', 'columns', { Sequence: idx, ...(sec.vectorRecordID !== undefined ? { VectorRecordID: sec.vectorRecordID } : {}) });
        rec.AddChild(chunk);
    });
    return rec;
}

function makeVectorContext(store: IGraphOverlayStore, adapter: ICanonVectorPipelineAdapter, extractor: StageContext['Configuration']['ModelExtractor'], overlayOverrides: Record<string, unknown> = {}): StageContext {
    const provider = { Entities: [], Applications: [], CurrentUser: USER, RunView: async () => ok([]) } as Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> as IMetadataProvider;
    return {
        ContextUser: USER,
        Provider: provider,
        Configuration: {
            GraphOverlay: { Enabled: true, GraphID: GRAPH_ID, ConceptTaxonomyMode: 'propose-only', GroundingMode: 'none', ...overlayOverrides },
            GraphOverlayStore: store, CanonVectorAdapter: adapter, ModelExtractor: extractor,
        },
        IsTest: false, Signal: new AbortController().signal, ReportProgress: () => {}, Log: { Info: () => {}, Warning: () => {}, Error: () => {} }, ResolveAccess: async () => null,
    };
}

describe('GraphStage Slice 6.1 Vector Matching & Semantic Resolution', () => {
    beforeEach(() => {
        GraphStage.SetDefaultStore(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reuses stored chunk vectors with ZERO chunk re-embeds, and fails missing-vector sections with Retry and no hash', async () => {
        const store = new VectorBackedTestStore();
        const harness = buildTestVectorHarness(store, () => ({
            RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' },
            CostUSD: 0.001,
            PromptRunID: 'pr-1',
        }));

        const chunkText1 = 'The Dues Grace Period is 60 days after billing.';
        harness.chunkVectors.set('vec-c1', harness.embedder.EmbedTextSync(chunkText1));

        const embedRunnerSpy = vi.spyOn(AIEmbeddingRunner.prototype, 'RunEmbedding');
        const extractor = extractorReturning(() => ({
            Concepts: [],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const rec = makeVectorRecord('item-vec-reuse', [
            { id: 'c1', text: chunkText1, vectorRecordID: 'vec-c1' },
            { id: 'c2', text: 'Unembedded chunk text.', vectorRecordID: null },
        ]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));

        expect(harness.fetchCalls).toEqual([['vec-c1']]);
        expect(embedRunnerSpy).not.toHaveBeenCalled();
        expect(harness.embeddedTexts).toEqual([]); // Chunk text was NEVER embedded
        expect(extractor.Requests.map((r) => r.Section.SectionID)).toEqual(['c1']);
        expect(outcome.Status).toBe('Retry');
        expect(summaryOf(rec).FailedSections.map((f) => f.SectionID)).toEqual(['c2']);
        // Section c1 succeeded and saved its hash; section c2 failed and has no hash.
        const savedHashes = await store.LoadExtractionSectionHashes('item-vec-reuse', GRAPH_ID);
        expect(Object.keys(savedHashes)).toEqual(['sec-0:c1']);
    });

    it('exposes section 1 concept to section 2 immediately via InRunConceptVectors (zero lexical overlap paraphrase)', async () => {
        const store = new VectorBackedTestStore();
        const harness = buildTestVectorHarness(store, () => ({
            RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' },
            CostUSD: 0.001,
            PromptRunID: 'pr-inrun',
        }));

        const text1 = 'Members receive a Dues Grace Period of 60 days.';
        const text2 = 'During the Late Payment Suspension Window, accounts stay active.';
        harness.chunkVectors.set('vec-s1', harness.embedder.EmbedTextSync(text1));
        harness.chunkVectors.set('vec-s2', harness.embedder.EmbedTextSync(text2));

        const extractor = extractorReturning((req) => {
            if (req.Section.SectionID === 's1') {
                return {
                    Concepts: [concept('Dues Grace Period', { Description: '60 days before suspension.' })],
                    Edges: [],
                    ModelResolved: true,
                    CostUSD: 0.001,
                };
            }
            return { Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });

        const rec = makeVectorRecord('item-inrun', [
            { id: 's1', text: text1, vectorRecordID: 'vec-s1' },
            { id: 's2', text: text2, vectorRecordID: 'vec-s2' },
        ]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));

        expect(outcome.Status).toBe('Complete');
        expect(harness.syncedConceptIDs).toHaveLength(1);
        expect(extractor.Requests).toHaveLength(2);
        // Section 2 received Section 1's concept via vector similarity despite zero shared words!
        expect(extractor.Requests[1].ExistingConcepts.map((c) => c.Name)).toContain('Dues Grace Period');
    });

    it('executes all 5 matcher verdicts deterministically: same (active + proposedSynonym), same (rejected -> 0 writes), broader, narrower (ParentID), conflicts, distinct', async () => {
        const store = new VectorBackedTestStore();
        const existingActive = seed('44444444-4444-4444-8444-000000000001', 'Dues Grace Period', {
            Status: 'Approved',
            Description: '60 day grace window.',
            Synonyms: ['Grace Window'],
        });
        const existingRejected = seed('44444444-4444-4444-8444-000000000002', 'Net Dollar Retention', {
            Status: 'Proposed',
            Description: 'Previously rejected concept.',
        });
        const existingRefund = seed('44444444-4444-4444-8444-000000000003', 'Refund Window', {
            Status: 'Approved',
            Description: '14 day refund eligibility.',
        });
        store.SeedConcept(existingActive);
        store.SeedConcept(existingRejected);
        store.SeedConcept(existingRefund);
        store.RejectedIDs.Add(existingRejected.ConceptID);

        const verdictsByCandidate = new Map<string, ConceptResolutionModelResponse>([
            ['Late Payment Suspension Window', verdictRes('same', existingActive.ConceptID, 'Same concept under alternate phrasing.', 'pr-same-active')],
            ['Cohort Recurring Revenue Expansion', verdictRes('same', existingRejected.ConceptID, 'Matches rejected concept.', 'pr-same-rejected')],
            ['Member Billing Policies', verdictRes('broader', existingActive.ConceptID, 'Broader umbrella policy.', 'pr-broader')],
            ['Annual Dues Grace Period', verdictRes('narrower', existingActive.ConceptID, 'Specific subtype of dues grace period.', 'pr-narrower')],
            ['Strict 30-Day Refund Window', verdictRes('conflicts', existingRefund.ConceptID, '30 days contradicts approved 14 days.', 'pr-conflicts')],
            ['Board Quorum Rule', verdictRes('distinct', null, 'Distinct governance rule.', 'pr-distinct')],
        ]);
        const harness = buildTestVectorHarness(store, (req) => verdictsByCandidate.get(req.Candidate.Name) ?? verdictRes('distinct', null, 'distinct', 'pr-default'), { ConceptMatchMinScore: 0.01 });
        for (const c of [existingActive, existingRejected, existingRefund]) {
            harness.conceptIndex.set(NormalizeUUID(c.ConceptID), { ConceptID: c.ConceptID, Vector: harness.embedder.EmbedTextSync(await renderTestConceptText(c)) });
        }
        harness.chunkVectors.set('vec-all', harness.embedder.EmbedTextSync('Dues Grace Period and Refund Window policy text.'));

        const extractor = extractorReturning((req) => ({
            Concepts: [
                concept('Late Payment Suspension Window', { Description: 'Dues grace period paraphrase.' }),
                concept('Cohort Recurring Revenue Expansion', { Description: 'Net dollar retention paraphrase.' }),
                concept('Member Billing Policies', { Description: 'Broader dues grace period umbrella.' }),
                concept('Annual Dues Grace Period', { Description: 'Narrower dues grace period rule.' }),
                concept('Strict 30-Day Refund Window', { Description: 'Refund window is 30 days.' }),
                concept('Board Quorum Rule', { Description: 'Majority of directors required.' }),
            ],
            Edges: [
                sourcedFrom('concept:Late Payment Suspension Window', req.Section.SectionID),
                sourcedFrom('concept:Cohort Recurring Revenue Expansion', req.Section.SectionID, 'provenance for rejected match'),
            ],
            ModelResolved: true,
            CostUSD: 0.002,
        }));

        const rec = makeVectorRecord('item-verdicts', [{ id: 'sec-v', text: 'Policy section.', vectorRecordID: 'vec-all' }]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));
        expect(outcome.Status).toBe('Complete');

        // 1. same + active -> NO new concept row, existing untouched, provenance edge attached to existing ID with proposedSynonym!
        expect(store.SavedConcepts.some((c) => c.Concept.Name === 'Late Payment Suspension Window')).toBe(false);
        const sameEdge = store.SavedEdges.find(
            (e) => UUIDsEqual(e.Edge.SourceRecordID, existingActive.ConceptID) && e.Edge.EdgeTypeName === 'SourcedFrom',
        );
        expect(sameEdge).toBeDefined();
        expect(sameEdge?.Edge.Attributes?.[PROPOSED_SYNONYM_ATTRIBUTE_KEY]).toBe('Late Payment Suspension Window');

        // 2. same + rejected -> writes NOTHING (neither concept nor edge)!
        expect(store.SavedConcepts.some((c) => c.Concept.Name === 'Cohort Recurring Revenue Expansion')).toBe(false);
        expect(store.SavedEdges.some((e) => UUIDsEqual(e.Edge.SourceRecordID, existingRejected.ConceptID))).toBe(false);

        // 3. broader -> new concept + BroaderThan edge (new -> existingActive)
        const broaderConcept = store.SavedConcepts.find((c) => c.Concept.Name === 'Member Billing Policies');
        expect(broaderConcept).toBeDefined();
        expect(store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'BroaderThan' && UUIDsEqual(e.Edge.SourceRecordID, broaderConcept!.ID) && UUIDsEqual(e.Edge.TargetRecordID, existingActive.ConceptID))).toBe(true);
        // 4. narrower -> new concept with ParentID = existingActive + canonical BroaderThan edge (existingActive -> new)
        const narrowerConcept = store.SavedConcepts.find((c) => c.Concept.Name === 'Annual Dues Grace Period');
        expect(narrowerConcept).toBeDefined();
        expect(narrowerConcept?.ParentID).toBe(existingActive.ConceptID);
        expect(store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'BroaderThan' && UUIDsEqual(e.Edge.SourceRecordID, existingActive.ConceptID) && UUIDsEqual(e.Edge.TargetRecordID, narrowerConcept!.ID))).toBe(true);
        expect(store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'NarrowerThan')).toBe(false);
        // 5. conflicts -> Contradicts edge without mutating existingRefund
        expect(store.SavedEdges.some((e) => e.Edge.EdgeTypeName === 'Contradicts' && UUIDsEqual(e.Edge.SourceRecordID, existingRefund.ConceptID) && e.Edge.TargetRecordID === 'sec-v')).toBe(true);
        // 6. distinct -> new Proposed concept written
        expect(store.SavedConcepts.some((c) => c.Concept.Name === 'Board Quorum Rule')).toBe(true);
    });

    it('fails the section (Retry, no hash saved, 0 writes) on malformed matcher JSON or unauthorized matchedConceptId', async () => {
        const store = new VectorBackedTestStore();
        const existing = seed('55555555-5555-4555-8555-000000000001', 'Dues Grace Period');
        store.SeedConcept(existing);

        const harness = buildTestVectorHarness(
            store,
            () => ({
                RawPayload: {
                    decision: 'same',
                    matchedConceptId: '99999999-9999-4999-8999-999999999999', // NOT in offered candidates!
                    confidence: 0.99,
                    reason: 'hallucinated id',
                },
                CostUSD: 0.001,
                PromptRunID: 'pr-bad',
            }),
            { ConceptMatchMinScore: 0.1 },
        );
        harness.conceptIndex.set(NormalizeUUID(existing.ConceptID), {
            ConceptID: existing.ConceptID,
            Vector: harness.embedder.EmbedTextSync(await renderTestConceptText(existing)),
        });
        harness.chunkVectors.set('vec-bad', harness.embedder.EmbedTextSync('Late Payment Suspension Window'));

        const extractor = extractorReturning(() => ({
            Concepts: [concept('Late Payment Suspension Window', { Description: 'Dues grace period paraphrase.' })],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const rec = makeVectorRecord('item-bad-matcher', [{ id: 'sec-bad', text: 'Late Payment Suspension Window', vectorRecordID: 'vec-bad' }]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));

        expect(outcome.Status).toBe('Retry');
        expect(store.SavedConcepts).toHaveLength(0);
        expect(summaryOf(rec).FailedSections).toHaveLength(1);
        expect(await store.LoadExtractionSectionHashes('item-bad-matcher', GRAPH_ID)).toEqual({});
    });

    it('filters hidden high-similarity concepts out BEFORE extraction prompt AND BEFORE matcher prompt (W1B_6)', async () => {
        const store = new VectorBackedTestStore();
        const hidden = seed('66666666-6666-4666-8666-000000000001', 'Dues Grace Period', { Description: 'SECRET SOURCE A TEXT' });
        const visible = seed('66666666-6666-4666-8666-000000000002', 'Refund Window', { Description: 'Public refund policy' });
        store.SeedConcept(hidden);
        store.SeedConcept(visible);
        store.ReadableIDs = new Set([visible.ConceptID]);

        const harness = buildTestVectorHarness(store, () => ({
            RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'distinct' },
            CostUSD: 0.001,
            PromptRunID: 'pr-vis',
        }));
        for (const c of [hidden, visible]) {
            harness.conceptIndex.set(NormalizeUUID(c.ConceptID), {
                ConceptID: c.ConceptID,
                Vector: harness.embedder.EmbedTextSync(await renderTestConceptText(c)),
            });
        }
        // Chunk vector is 1.0 identical to the HIDDEN concept!
        harness.chunkVectors.set('vec-leak', harness.embedder.EmbedTextSync('Dues Grace Period'));

        const extractor = extractorReturning(() => ({
            Concepts: [concept('Late Payment Suspension Window', { Description: 'Dues grace period paraphrase.' })],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        const rec = makeVectorRecord('item-w1b6', [{ id: 'sec-w1b6', text: 'Late Payment Suspension Window', vectorRecordID: 'vec-leak' }]);
        await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));

        // Hidden concept NEVER entered the extraction prompt OR the matcher prompt!
        expect(JSON.stringify(extractor.Requests[0])).not.toContain('SECRET SOURCE A TEXT');
        expect(JSON.stringify(harness.matcherRequests)).not.toContain('SECRET SOURCE A TEXT');
    });

    it('two consecutive runs over identical content produce identical concept rows and zero near-duplicates', async () => {
        const store = new VectorBackedTestStore();
        const harness = buildTestVectorHarness(store, (req) => {
            const top = req.OfferedNeighbors[0];
            if (top && top.SimilarityScore >= 0.8) {
                return {
                    RawPayload: { decision: 'same', matchedConceptId: top.ConceptID, confidence: 0.95, reason: 'Same concept.' },
                    CostUSD: 0.001,
                    PromptRunID: 'pr-rerun-same',
                };
            }
            return {
                RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'New concept.' },
                CostUSD: 0.001,
                PromptRunID: 'pr-rerun-distinct',
            };
        });

        const text = 'Members have a Dues Grace Period of 60 days.';
        harness.chunkVectors.set('vec-idem', harness.embedder.EmbedTextSync(text));
        const extractor = extractorReturning(() => ({
            Concepts: [concept('Dues Grace Period', { Description: '60 days grace period.' })],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));

        // Run 1
        const rec1 = makeVectorRecord('item-idem-1', [{ id: 'c-idem-1', text, vectorRecordID: 'vec-idem' }]);
        const out1 = await new GraphStage().Run(rec1, makeVectorContext(store, harness.adapter, extractor));
        expect(out1.Status).toBe('Complete');
        expect(store.SavedConcepts).toHaveLength(1);

        // Run 2 on a brand-new item ID (bypassing section hash cache!) with paraphrased name
        const extractor2 = extractorReturning(() => ({
            Concepts: [concept('Late Payment Suspension Window', { Description: '60 days dues grace period.' })],
            Edges: [],
            ModelResolved: true,
            CostUSD: 0.001,
        }));
        const rec2 = makeVectorRecord('item-idem-2', [{ id: 'c-idem-2', text, vectorRecordID: 'vec-idem' }]);
        const out2 = await new GraphStage().Run(rec2, makeVectorContext(store, harness.adapter, extractor2));
        expect(out2.Status).toBe('Complete');
        // Still ONLY 1 concept row — zero near-duplicates!
        expect(store.SavedConcepts).toHaveLength(1);
    });

    it('FetchStoredVectors normalizes SQLServer/PG arrays, Qdrant arrays, and Pinecone { records } responses', async () => {
        const makeDB = (data: unknown): VectorDBBase =>
            ({
                GetRecords: async () => ({ success: true, message: '', data }),
            }) as unknown as VectorDBBase;

        const arrayRes = await FetchStoredVectors(makeDB([{ id: 'V1', values: [0.5, 0.5] }]), 'idx', ['V1']);
        expect(arrayRes.get('V1')).toEqual([0.5, 0.5]);

        const pineconeRes = await FetchStoredVectors(
            makeDB({ records: { V2: { id: 'V2', values: [0.1, 0.9] } } }),
            'idx',
            ['V2'],
            { namespace: 'ns-a' },
        );
        expect(pineconeRes.get('V2')).toEqual([0.1, 0.9]);
    });

    it('EntityGraphOverlayStore performs ZERO unfiltered whole-graph RunView queries and uses case-insensitive LOWER name predicates on both SQL Server and PostgreSQL (D68)', async () => {
        const makeSpyProvider = (platformKey: 'sqlserver' | 'postgresql') => {
            const calls: RunViewParams[] = [];
            const provider = {
                PlatformKey: platformKey,
                Entities: [],
                Applications: [],
                CurrentUser: USER,
                RunView: async <T,>(params: RunViewParams): Promise<RunViewResult<T>> => {
                    calls.push(params);
                    return ok([] as T[]);
                },
            } as Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> as IMetadataProvider;
            return { provider, calls };
        };

        const ss = makeSpyProvider('sqlserver');
        const store = new EntityGraphOverlayStore();
        await store.LoadConceptsByIDs(GRAPH_ID, ['77777777-7777-4777-8777-000000000001'], USER, ss.provider);
        await store.LookupConceptsByNames(GRAPH_ID, ['Grace Period'], USER, ss.provider);
        await store.LookupRejectedConceptsByNameOrSynonym(GRAPH_ID, ['Grace Period', 'Late Alias'], USER, ss.provider);

        const ssConceptCalls = ss.calls.filter((c) => c.EntityName === 'MJ: Graph Concepts');
        expect(ssConceptCalls).toHaveLength(3);
        for (const call of ssConceptCalls) {
            expect(call.IgnoreMaxRows).not.toBe(true);
            expect(call.ExtraFilter).toContain('AND');
        }
        expect(String(ssConceptCalls[1].ExtraFilter)).toContain("LOWER([Name]) IN ('grace period')");
        expect(String(ssConceptCalls[2].ExtraFilter)).toContain("LOWER(TRIM(CHAR(9) + CHAR(10) + CHAR(13) + ' ' FROM [Name])) IN ('grace period', 'late alias')");
        expect(String(ssConceptCalls[2].ExtraFilter)).toContain(`LOWER([Synonyms]) LIKE '%late alias%'`);
        expect(ssConceptCalls[2].MaxRows).toBeUndefined();

        const pg = makeSpyProvider('postgresql');
        await new EntityGraphOverlayStore().LookupConceptsByNames(GRAPH_ID, ['Grace Period'], USER, pg.provider);
        const pgNameCall = pg.calls.find((c) => c.EntityName === 'MJ: Graph Concepts');
        expect(String(pgNameCall?.ExtraFilter)).toContain('LOWER("Name") IN (\'grace period\')');
    });

    it('FilterGroundingTargetsReadableByEveryContentReader queries ONLY vector-returned IDs and fails closed on read errors', async () => {
        const readerRole = 'role-reader';
        const runViewCalls: RunViewParams[] = [];
        const canRead = [{ RoleID: readerRole, CanRead: true, IsDeny: false }];
        const entities = [
            { ID: 'ent-items', Name: 'MJ: Content Items', Description: null, BaseTable: 'ContentItem', BaseView: 'vwContentItems', Permissions: canRead },
            { ID: 'ent-queries', Name: 'MJ: Queries', Description: null, BaseTable: 'Query', BaseView: 'vwQueries', Permissions: canRead },
        ];
        const provider = (failPermissions: boolean): IMetadataProvider =>
            ({
                Entities: entities,
                EntityByName: (name: string) => entities.find((e) => e.Name === name),
                RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                    runViewCalls.push(params);
                    if (failPermissions && params.EntityName === 'MJ: Query Permissions') {
                        return { ...ok([]), Success: false, ErrorMessage: 'permissions read failed' };
                    }
                    if (params.EntityName === 'MJ: Queries') {
                        return ok([{ ID: 'q-1', Name: 'Dues Query', Description: 'desc' }]);
                    }
                    return ok([]);
                },
            }) as Pick<IMetadataProvider, 'Entities' | 'EntityByName'> as IMetadataProvider;

        const candidates: GroundingCandidateRef[] = [
            { EntityName: 'MJ: Queries', RecordID: 'q-1', Score: 0.9 },
            { EntityName: 'MJ: Entities', RecordID: 'ent-items', Score: 0.8 },
        ];
        const res = await FilterGroundingTargetsReadableByEveryContentReader(candidates, 'schema-and-queries', USER, provider(false));
        expect(res.map((t) => t.RecordID)).toEqual(['q-1', 'ent-items']);
        // Every DB query was scoped to the returned IDs with NO IgnoreMaxRows scan!
        expect(runViewCalls.every((c) => c.IgnoreMaxRows !== true && (c.ExtraFilter ?? '').includes('q-1'))).toBe(true);

        await expect(
            FilterGroundingTargetsReadableByEveryContentReader(candidates, 'schema-and-queries', USER, provider(true)),
        ).rejects.toBeInstanceOf(GroundingTargetReadError);
    });

    it('ContentVectorInfrastructure routes Graph-enabled Content Sources to Canon vector index and rejects incompatible overrides', async () => {
        const canonIndexID = '88888888-8888-4888-8888-000000000001';
        const incompatibleIndexID = '88888888-8888-4888-8888-000000000002';
        const canonModelID = '88888888-8888-4888-8888-0000000000M1';
        const otherModelID = '88888888-8888-4888-8888-0000000000M2';

        const enabledConfig = JSON.stringify({ GraphOverlay: { Enabled: true } });
        const graphSource = { ID: 'src-graph', Name: 'Bylaws', GraphID: GRAPH_ID, VectorIndexID: null, Configuration: enabledConfig } as unknown as MJContentSourceEntity;
        const incompatibleSource = { ID: 'src-bad', Name: 'Bad Source', GraphID: GRAPH_ID, VectorIndexID: incompatibleIndexID, Configuration: enabledConfig } as unknown as MJContentSourceEntity;

        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentSourceByID').mockImplementation((id: string) =>
            id === 'src-graph' ? graphSource : id === 'src-bad' ? incompatibleSource : undefined,
        );
        vi.spyOn(KnowledgeHubMetadataEngine.Instance, 'GetContentTypeByID').mockReturnValue(undefined);

        vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
            key === CANON_VECTOR_SETTING_KEYS.VectorIndexID ? canonIndexID : undefined,
        );

        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'VectorIndexes', 'get').mockReturnValue([
            { ID: canonIndexID, Name: 'Canon Index', EmbeddingModelID: canonModelID, VectorDatabaseID: 'db-1', Dimensions: 64 } as unknown as MJVectorIndexEntity,
            { ID: incompatibleIndexID, Name: 'Other Index', EmbeddingModelID: otherModelID, VectorDatabaseID: 'db-1', Dimensions: 16 } as unknown as MJVectorIndexEntity,
        ]);
        vi.spyOn(AIEngine.Instance, 'VectorDatabases', 'get').mockReturnValue([
            { ID: 'db-1', Name: 'DB', ClassKey: 'TestDB' } as unknown as MJVectorDatabaseEntity,
        ]);

        const provider = {
            Entities: [],
            Applications: [{ ID: 'app-kh', Name: 'Knowledge Hub' }],
            CurrentUser: USER,
            RunView: async () => ok([]),
        } as Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> as IMetadataProvider;

        const infra = new ContentVectorInfrastructure(provider, USER);
        const groups = await infra.GroupByInfrastructure([
            { ID: 'item-1', ContentSourceID: 'src-graph', ContentTypeID: 'ct-1' } as unknown as MJContentItemEntity,
            { ID: 'item-2', ContentSourceID: 'src-bad', ContentTypeID: 'ct-1' } as unknown as MJContentItemEntity,
        ]);

        expect(groups.has(`default|${NormalizeUUID(canonIndexID)}`)).toBe(true);
        const badKey = [...groups.keys()].find((k) => k.startsWith('canon-compat|'));
        expect(badKey).toBeDefined();
        await expect(infra.Resolve(badKey!)).rejects.toThrow(/incompatible with Canon's shared vector index/);
    });

    it('drops candidates AND ALL edges when matched against a Rejected concept for same, broader, narrower, and conflicts verdicts (D68)', async () => {
        const store = new VectorBackedTestStore();
        const rejectedSeed = seed('91111111-1111-4111-8111-000000000001', 'Rejected Penalty Rule', { Status: 'Rejected', Description: 'Rejected rule.' });
        store.SeedConcept(rejectedSeed);
        store.RejectedIDs.Add(rejectedSeed.ConceptID);

        const verdictsByName = new Map<string, ConceptResolutionModelResponse>([
            ['Penalty Same Alias', verdictRes('same', rejectedSeed.ConceptID, 'same')],
            ['Penalty Umbrella', verdictRes('broader', rejectedSeed.ConceptID, 'broader')],
            ['Penalty Subtype', verdictRes('narrower', rejectedSeed.ConceptID, 'narrower')],
            ['Penalty Counter Rule', verdictRes('conflicts', rejectedSeed.ConceptID, 'conflicts')],
        ]);
        const harness = buildTestVectorHarness(store, (req) => verdictsByName.get(req.Candidate.Name) ?? verdictRes('distinct'), { ConceptMatchMinScore: 0.01 });
        const vec = harness.embedder.EmbedTextSync('Penalty policy rules');
        harness.conceptIndex.set(NormalizeUUID(rejectedSeed.ConceptID), { ConceptID: rejectedSeed.ConceptID, Vector: vec });
        harness.chunkVectors.set('vec-rej-edges', vec);

        const extractor = extractorReturning((req) => ({
            Concepts: [concept('Penalty Same Alias', { Description: 'Penalty policy alias.' }), concept('Penalty Umbrella', { Description: 'Penalty policy umbrella.' }), concept('Penalty Subtype', { Description: 'Penalty policy subtype.' }), concept('Penalty Counter Rule', { Description: 'Penalty policy counter rule.' })],
            Edges: [sourcedFrom('concept:Penalty Umbrella', req.Section.SectionID), sourcedFrom('concept:Penalty Subtype', req.Section.SectionID)],
            ModelResolved: true, CostUSD: 0.002,
        }));

        const rec = makeVectorRecord('item-rej-edges', [{ id: 'sec-rej', text: 'Penalty policy rules', vectorRecordID: 'vec-rej-edges' }]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));
        expect(outcome.Status).toBe('Complete');
        expect(store.SavedConcepts).toHaveLength(0);
        expect(store.SavedEdges).toHaveLength(0);
    });

    it('drops exact-name matches against a Rejected concept and all their edges on re-run of the same content (D68)', async () => {
        const store = new VectorBackedTestStore();
        const rejectedSeed = seed('91111111-1111-4111-8111-000000000010', 'Rejected Exact Policy', { Status: 'Rejected', Description: 'Previously rejected exact name.' });
        store.SeedConcept(rejectedSeed);
        store.RejectedIDs.Add(rejectedSeed.ConceptID);

        const harness = buildTestVectorHarness(store, () => verdictRes('distinct'));
        harness.chunkVectors.set('vec-rej-exact', harness.embedder.EmbedTextSync('Rejected Exact Policy text'));
        const extractor = extractorReturning((req) => ({
            Concepts: [concept('Rejected Exact Policy', { Description: 'Exact same name re-extracted.' })],
            Edges: [sourcedFrom('concept:Rejected Exact Policy', req.Section.SectionID)],
            ModelResolved: true, CostUSD: 0.002,
        }));

        const rec = makeVectorRecord('item-rej-exact', [{ id: 'sec-rej-exact', text: 'Rejected Exact Policy text', vectorRecordID: 'vec-rej-exact' }]);
        const outcome = await new GraphStage().Run(rec, makeVectorContext(store, harness.adapter, extractor));
        expect(outcome.Status).toBe('Complete');
        expect(store.SavedConcepts).toHaveLength(0);
        expect(store.SavedEdges).toHaveLength(0);
    });

    it('drops self-loop edges produced when a same-concept merge rewrites endpoints onto the same concept ID (Finding 156)', async () => {
        const store = new VectorBackedTestStore();
        const existingActive = seed('93333333-3333-4333-8333-000000000001', 'Dues Grace Period', { Status: 'Approved', Description: '60-day renewal grace period.' });
        store.SeedConcept(existingActive);
        const costTracker = CreateGraphExtractionCostTracker();
        const run = NewExtractionRunState({});
        const ctx = makeVectorContext(store, buildTestVectorHarness(store, () => verdictRes('distinct')).adapter, extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0 })));
        const res = await MatchSectionConcepts({
            Section: { SectionID: 'sec-selfloop', ContentItemID: 'item-selfloop', ContentSourceID: 'src-selfloop', Sequence: 0, Text: 'Grace period and suspension window.', Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null, URL: null, FileType: null }, ContentHash: 'h-selfloop' },
            Concepts: [concept('Late Payment Window'), concept('Arrears Forbearance Span')],
            Edges: [
                { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: 'concept:Late Payment Window', TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: existingActive.ConceptID, Weight: 0.8, Confidence: 0.9, Origin: 'Inferred', Description: 'direct self-loop' },
                { EdgeTypeName: 'RelatedTo', SourceEntityName: 'MJ: Graph Concepts', SourceRecordID: 'concept:Late Payment Window', TargetEntityName: 'MJ: Graph Concepts', TargetRecordID: 'concept:Arrears Forbearance Span', Weight: 0.8, Confidence: 0.9, Origin: 'Inferred', Description: 'two-candidate self-loop' },
                sourcedFrom('concept:Late Payment Window', 'sec-selfloop', 'non-self-loop provenance'),
            ],
            OfferedExistingConcepts: [existingActive],
            OverlayConfig: { GraphID: GRAPH_ID, IsCanon: true, EnableGraphOverlay: true, ConceptTaxonomyMode: 'propose-only', GroundingMode: 'none', MaxCostPerRunUSD: 5 } as ResolvedGraphOverlayConfig,
            Run: run, Store: store, Context: ctx, CostTracker: costTracker, SpendKey: 'spend-selfloop',
            ConceptMatchTopK: 5, ConceptMatchMinScore: 0.1, ConceptMatchOverfetchFactor: 2,
            EmbedConceptText: async () => [1, 0], RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: existingActive, Score: 0.95, FromInRun: false }],
            ResolutionModel: { ResolveConcept: async () => verdictRes('same', existingActive.ConceptID, 'same concept') },
        });
        expect(res.Failed).toBe(false);
        expect(res.Edges).toHaveLength(1);
        expect(res.Edges[0].EdgeTypeName).toBe('SourcedFrom');
        expect(UUIDsEqual(res.Edges[0].SourceRecordID, existingActive.ConceptID)).toBe(true);
    });

    it('preserves matcher CostUSD when resolutionModel.ResolveConcept throws GraphModelExtractionError (finding 130)', async () => {
        const store = new VectorBackedTestStore();
        const neighbor = seed('92222222-2222-4222-8222-000000000001', 'Dues Grace Period');
        store.SeedConcept(neighbor);
        const costTracker = CreateGraphExtractionCostTracker();
        const run = NewExtractionRunState({});
        const ctx = makeVectorContext(store, buildTestVectorHarness(store, () => verdictRes('distinct')).adapter, extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0 })));
        await expect(
            MatchSectionConcepts({
                Section: { SectionID: 'sec-err', ContentItemID: 'item-err', ContentSourceID: 'src-err', Sequence: 0, Text: 'Grace period text.', Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null } },
                Concepts: [concept('Late Payment Window')],
                Edges: [],
                OfferedExistingConcepts: [],
                OverlayConfig: { GraphID: GRAPH_ID, IsCanon: true, EnableGraphOverlay: true, ConceptTaxonomyMode: 'propose-only', GroundingMode: 'none', MaxCostPerRunUSD: 5 } as ResolvedGraphOverlayConfig,
                Run: run, Store: store, Context: ctx, CostTracker: costTracker, SpendKey: 'spend-err',
                ConceptMatchTopK: 5, ConceptMatchMinScore: 0.1, ConceptMatchOverfetchFactor: 2,
                EmbedConceptText: async () => [1, 0], RenderConceptText: (c) => renderTestConceptText(c),
                QueryNearestConcepts: async () => [{ Seed: neighbor, Score: 0.9, FromInRun: false }],
                ResolutionModel: { ResolveConcept: async () => { throw new GraphModelExtractionError('provider failure', { CostUSD: 0.042, PromptRunID: 'pr-err' }); } },
            }),
        ).rejects.toThrow(/provider failure/);
        expect(costTracker.GetSpend('spend-err')).toBeCloseTo(0.042, 6);
        expect(run.ModelCallCount).toBe(1);
    });

    it('counts ALL embedding spend (candidate embed + sync) toward GraphStage cost tracker & CostUnknown cap (finding 142)', async () => {
        const store = new VectorBackedTestStore();
        const harness = buildTestVectorHarness(store, () => verdictRes('distinct'));
        harness.chunkVectors.set('vec-spend', harness.embedder.EmbedTextSync('Policy text.'));
        const costTracker = CreateGraphExtractionCostTracker();
        const adapterWithSpend: ICanonVectorPipelineAdapter = {
            ...harness.adapter,
            EmbedConceptTextWithSpend: async (text) => ({ Vector: harness.embedder.EmbedTextSync(text), CostUSD: 0.015, CostUnknown: false }),
            SyncConceptVector: async (_gid, c, _st, existing, inRun) => {
                const vec = existing && existing.length > 0 ? [...existing] : harness.embedder.EmbedTextSync(c.Name);
                inRun.set(NormalizeUUID(c.ConceptID), { Seed: c, Vector: vec });
                return { Vector: vec, CostUSD: existing && existing.length > 0 ? 0 : 0.015, CostUnknown: false };
            },
        };
        const extractor = extractorReturning(() => ({ Concepts: [concept('Tracked Cost Concept')], Edges: [], ModelResolved: true, CostUSD: 0.005 }));
        const ctx = makeVectorContext(store, adapterWithSpend, extractor, { MaxCostPerRunUSD: 0.025 });
        ctx.Configuration['GraphCostTracker'] = costTracker;
        const rec = makeVectorRecord('item-embed-cost', [{ id: 's1', text: 'Policy text.', vectorRecordID: 'vec-spend' }]);
        const out = await new GraphStage().Run(rec, ctx);
        expect(out.Status).toBe('Complete');
        expect(summaryOf(rec).AccumulatedCostUSD).toBeCloseTo(0.02, 6);
    });

    it('Findings 171 & 172 (D68, D63, D50): bidirectional synonym blocking, isolated unreadable-rejected matcher (distinct allowed / same dropped), and uniform author-visible outcome with zero leak', async () => {
        const adminLogs: string[] = [];
        vi.spyOn(MJCore, 'LogStatus').mockImplementation((m) => adminLogs.push(String(m)));

        const store = new VectorBackedTestStore();
        const readableRejected = seed('94444444-4444-4444-8444-000000000001', 'Rejected Penalty Policy', { Status: 'Rejected', Synonyms: ['Banned Penalty Alias', 'Late Surcharge Rule'], Description: 'Readable rejected penalty policy.' });
        const unreadableRejected = seed('94444444-4444-4444-8444-000000000002', 'SECRET_RESTRICTED_REJECTED_CONCEPT', { Status: 'Rejected', Description: 'CONFIDENTIAL_REJECTED_SOURCE_TEXT' });
        const hiddenActive = seed('94444444-4444-4444-8444-000000000003', 'Hidden Active Policy', { Status: 'Approved', Description: 'CONFIDENTIAL_ACTIVE_SOURCE_TEXT' });
        store.SeedConcept(readableRejected);
        store.SeedConcept(unreadableRejected);
        store.SeedConcept(hiddenActive);
        store.RejectedIDs.Add(readableRejected.ConceptID);
        store.RejectedIDs.Add(unreadableRejected.ConceptID);
        store.ReadableIDs = new Set([readableRejected.ConceptID]);

        const harness = buildTestVectorHarness(
            store,
            (req) => {
                if (req.IsIsolatedRejectedCheck) {
                    return req.Candidate.Name === 'Hidden Rejected Same Candidate'
                        ? verdictRes('same', unreadableRejected.ConceptID, 'isolated match')
                        : verdictRes('distinct', null, 'distinct from hidden rejected');
                }
                return req.Candidate.Name === 'Readable Rejected Paraphrase'
                    ? verdictRes('same', readableRejected.ConceptID, 'matches readable rejected')
                    : verdictRes('distinct');
            },
            { ConceptMatchMinScore: 0.01 },
        );
        const sharedVec = harness.embedder.EmbedTextSync('Penalty policy semantic vector');
        harness.conceptIndex.set(NormalizeUUID(readableRejected.ConceptID), { ConceptID: readableRejected.ConceptID, Vector: sharedVec });
        harness.conceptIndex.set(NormalizeUUID(unreadableRejected.ConceptID), { ConceptID: unreadableRejected.ConceptID, Vector: sharedVec });
        harness.chunkVectors.set('vec-d68-all', sharedVec);

        const authorLogs: string[] = [];
        const extractor = extractorReturning((req) => ({
            Concepts: [
                // 1. Exact rejected synonym match (mixed case)
                concept('bAnNeD pEnAlTy AlIaS', { Description: 'Synonym match in mixed case.' }),
                // 2. Exact rejected Name match (uppercase)
                concept('REJECTED PENALTY POLICY', { Description: 'Exact name in uppercase.' }),
                // 3. Finding 171 bidirectional: candidate's OWN Synonyms contains rejected concept's Name!
                concept('Novel Concept Carrying Rejected Synonym', { Description: 'Own synonyms hold rejected name.', Synonyms: ['rejected penalty policy'] }),
                // 4. Hidden active concept exact-name collision
                concept('Hidden Active Policy', { Description: 'Collides with unreadable active concept.' }),
                // 5. Readable rejected matcher verdict ('same')
                concept('Readable Rejected Paraphrase', { Description: 'Penalty policy semantic vector.' }),
                // 6. Unreadable rejected isolated matcher verdict ('same' -> dropped!)
                concept('Hidden Rejected Same Candidate', { Description: 'Penalty policy semantic vector.' }),
                // 7. Unreadable rejected isolated matcher verdict ('distinct' -> D63 ALLOWED!)
                concept('Hidden Rejected Distinct Candidate', { Description: 'Penalty policy semantic vector.' }),
            ],
            Edges: [
                sourcedFrom('concept:bAnNeD pEnAlTy AlIaS', req.Section.SectionID),
                sourcedFrom('concept:REJECTED PENALTY POLICY', req.Section.SectionID),
                sourcedFrom('concept:Novel Concept Carrying Rejected Synonym', req.Section.SectionID),
                sourcedFrom('concept:Hidden Active Policy', req.Section.SectionID),
                sourcedFrom('concept:Readable Rejected Paraphrase', req.Section.SectionID),
                sourcedFrom('concept:Hidden Rejected Same Candidate', req.Section.SectionID),
                sourcedFrom('concept:Hidden Rejected Distinct Candidate', req.Section.SectionID),
            ],
            ModelResolved: true,
            CostUSD: 0.002,
        }));

        const ctx = makeVectorContext(store, harness.adapter, extractor);
        ctx.Log = { Info: (m) => authorLogs.push(m), Warning: (m) => authorLogs.push(m), Error: (m) => authorLogs.push(m) };

        const rec = makeVectorRecord('item-d68-ab', [{ id: 'sec-d68-ab', text: 'Penalty policy semantic vector', vectorRecordID: 'vec-d68-all' }]);
        const outcome = await new GraphStage().Run(rec, ctx);
        expect(outcome.Status).toBe('Complete');

        // ONLY 'Hidden Rejected Distinct Candidate' (D63 distinct verdict) is written; all 6 blocked candidates write 0 concepts & 0 edges!
        expect(store.SavedConcepts.map((c) => c.Concept.Name)).toEqual(['Hidden Rejected Distinct Candidate']);
        expect(store.SavedEdges).toHaveLength(1);
        expect(UUIDsEqual(store.SavedEdges[0].ConceptID, store.SavedConcepts[0].ID)).toBe(true);

        // Readable matcher calls NEVER include unreadable rejected details; isolated calls ONLY include unreadableRejected!
        const readableReqs = harness.matcherRequests.filter((r) => !r.IsIsolatedRejectedCheck);
        const isolatedReqs = harness.matcherRequests.filter((r) => r.IsIsolatedRejectedCheck === true);
        expect(isolatedReqs.length).toBeGreaterThanOrEqual(2);
        for (const iso of isolatedReqs) {
            expect(iso.OfferedNeighbors.map((n) => n.ConceptID)).toEqual([unreadableRejected.ConceptID]);
        }
        const readablePayloads = JSON.stringify(readableReqs);
        expect(readablePayloads).not.toContain('SECRET_RESTRICTED_REJECTED_CONCEPT');
        expect(readablePayloads).not.toContain('CONFIDENTIAL_REJECTED_SOURCE_TEXT');
        expect(readablePayloads).not.toContain(unreadableRejected.ConceptID);

        // Finding 172: Uniform author-visible message, RejectedEntryCount, RejectionReasons, ZERO hidden leak, ZERO "matched a rejected"!
        const summary = summaryOf(rec);
        const expectedSuppressed = [
            'bAnNeD pEnAlTy AlIaS',
            'REJECTED PENALTY POLICY',
            'Novel Concept Carrying Rejected Synonym',
            'Hidden Active Policy',
            'Readable Rejected Paraphrase',
            'Hidden Rejected Same Candidate',
        ];
        expect(summary.RejectedEntryCount).toBe(expectedSuppressed.length);
        for (const name of expectedSuppressed) {
            expect(summary.RejectionReasons).toContain(`sec-d68-ab: concept '${name}': not written`);
        }
        const allAuthorLogs = authorLogs.join('\n');
        const allReasons = summary.RejectionReasons.join('\n');
        expect(allAuthorLogs).not.toMatch(/matched\s+(a\s+)?rejected/i);
        expect(allReasons).not.toMatch(/matched\s+(a\s+)?rejected/i);
        for (const secret of ['SECRET_RESTRICTED_REJECTED_CONCEPT', 'CONFIDENTIAL_REJECTED_SOURCE_TEXT', unreadableRejected.ConceptID]) {
            expect(allAuthorLogs).not.toContain(secret);
            expect(allReasons).not.toContain(secret);
        }
        // Admin-only diagnostic logged via LogStatus('[CanonAdmin][D68] ...'), NOT context.Log!
        expect(adminLogs.some((m) => m.includes('[CanonAdmin][D68]') && m.includes('Hidden Rejected Same Candidate'))).toBe(true);
        expect(adminLogs.some((m) => m.includes('[CanonAdmin][D68]') && m.includes('Readable Rejected Paraphrase'))).toBe(true);
        expect(adminLogs.some((m) => m.includes('[CanonAdmin][D68]') && m.includes('Novel Concept Carrying Rejected Synonym'))).toBe(true);
    });

    it('Findings 178 & 179 (D50): in-memory store with real RunView provider never offers rejected concepts; isolated check invalid verdict/error fails closed uniformly and runs under caller contextUser with no user switching or agent/parent linkage', async () => {
        // 1. Finding 178: in-memory store holding a rejected concept (non-UUID ID) with a RunView-capable provider NEVER offers it
        const inMemStore = new VectorBackedTestStore();
        const rejectedNonUuid = seed('CONCEPT-REJ-NON-UUID', 'Banned Legacy Term', { Status: 'Rejected', Description: 'Rejected.' });
        const activeNonUuid = seed('CONCEPT-ACT-NON-UUID', 'Allowed Active Term', { Status: 'Approved', Description: 'Active.' });
        inMemStore.SeedConcept(rejectedNonUuid);
        inMemStore.SeedConcept(activeNonUuid);
        inMemStore.LoadExistingConcepts = async () => [rejectedNonUuid, activeNonUuid];
        let offeredToModel: string[] = [];
        const legacyExtractor = extractorReturning((req) => {
            offeredToModel = req.ExistingConcepts.map((c) => c.ConceptID);
            return { Concepts: [concept('Banned Legacy Term')], Edges: [], ModelResolved: true, CostUSD: 0.001 };
        });
        const realRunViewProvider = { Entities: [], Applications: [], CurrentUser: USER, RunView: async () => ok([]) } as unknown as IMetadataProvider;
        const legacyCtx: StageContext = {
            ContextUser: USER, Provider: realRunViewProvider, IsTest: false, Signal: new AbortController().signal,
            ReportProgress: () => {}, Log: { Info: () => {}, Warning: () => {}, Error: () => {} }, ResolveAccess: async () => null,
            Configuration: { AllowLegacyInMemoryWithoutVectors: true, GraphOverlayStore: inMemStore, ModelExtractor: legacyExtractor, GraphOverlay: { Enabled: true, GraphID: 'GRAPH-NON-UUID', GroundingMode: 'none' } },
        };
        const legacyOut = await new GraphStage().Run(makeRecord('item-178', ['Banned Legacy Term text']), legacyCtx);
        expect(legacyOut.Status).toBe('Complete');
        expect(offeredToModel).toEqual(['CONCEPT-ACT-NON-UUID']);
        expect(inMemStore.SavedConcepts).toHaveLength(0);

        // 2. Finding 179: invalid verdict & model throw in isolated rejected check NEVER fail section — fail closed uniformly as "not written"
        const isoStore = new VectorBackedTestStore();
        const hiddenRej = seed('95555555-5555-4555-8555-000000000001', 'Hidden Secret Rej', { Status: 'Rejected', Description: 'Secret.' });
        isoStore.SeedConcept(hiddenRej);
        isoStore.RejectedIDs.Add(hiddenRej.ConceptID);
        isoStore.ReadableIDs = new Set();
        const isoHarness = buildTestVectorHarness(
            isoStore,
            (req) => {
                if (req.Candidate.Name === 'Iso Invalid Verdict') return { RawPayload: { decision: 'bogus', matchedConceptId: 'bad', confidence: 9, reason: '' }, CostUSD: 0.001, PromptRunID: null };
                if (req.Candidate.Name === 'Iso Throws Error') throw new GraphModelExtractionError('model error', { CostUSD: 0.001, PromptRunID: null });
                return verdictRes('distinct');
            },
            { ConceptMatchMinScore: 0.01 },
        );
        const vec = isoHarness.embedder.EmbedTextSync('Isolated uniformity vector');
        isoHarness.conceptIndex.set(NormalizeUUID(hiddenRej.ConceptID), { ConceptID: hiddenRej.ConceptID, Vector: vec });
        isoHarness.chunkVectors.set('vec-179', vec);
        const isoExt = extractorReturning((req) => ({
            Concepts: [concept('Iso Invalid Verdict'), concept('Iso Throws Error')],
            Edges: [sourcedFrom('concept:Iso Invalid Verdict', req.Section.SectionID), sourcedFrom('concept:Iso Throws Error', req.Section.SectionID)],
            ModelResolved: true, CostUSD: 0.002,
        }));
        const isoRec = makeVectorRecord('item-179', [{ id: 'sec-179', text: 'Isolated uniformity vector', vectorRecordID: 'vec-179' }]);
        const isoOut = await new GraphStage().Run(isoRec, makeVectorContext(isoStore, isoHarness.adapter, isoExt));
        expect(isoOut.Status).toBe('Complete');
        expect(isoStore.SavedConcepts).toHaveLength(0);
        expect(isoStore.SavedEdges).toHaveLength(0);
        expect(summaryOf(isoRec).FailedSections).toHaveLength(0);
        expect(summaryOf(isoRec).RejectionReasons).toContain("sec-179: concept 'Iso Invalid Verdict': not written");
        expect(summaryOf(isoRec).RejectionReasons).toContain("sec-179: concept 'Iso Throws Error': not written");

        // 3. ManagedPromptConceptResolutionModel runs isolated checks under caller contextUser with NO user switching and NO agent/parent linkage
        const authorUser = new UserInfo(undefined, { ID: 'aaaa1111-1111-4111-8111-000000000001', Name: 'UIAuthor', Email: 'ui@test.mj', Type: 'User', IsActive: true });
        const simpleProvider = { Entities: [], Applications: [], CurrentUser: authorUser, RunView: async () => ok([]) } as unknown as IMetadataProvider;
        const capturedCalls: Array<{ contextUser?: UserInfo; UserID?: string; agentId?: string; parentPromptRunId?: string }> = [];
        class CapturingResolutionModel extends ManagedPromptConceptResolutionModel {
            protected override CreatePromptRunner() {
                return {
                    ExecutePrompt: async (p: { contextUser?: UserInfo; UserID?: string; agentId?: string; parentPromptRunId?: string }) => {
                        capturedCalls.push({ contextUser: p.contextUser, UserID: p.UserID, agentId: p.agentId, parentPromptRunId: p.parentPromptRunId });
                        return { success: true, result: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' }, promptRun: { ID: 'pr-iso', Cost: 0.001 } };
                    },
                } as unknown as ReturnType<ManagedPromptConceptResolutionModel['CreatePromptRunner']>;
            }
        }
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([{ ID: 'p-res', Name: 'Graph Concept Resolution', Status: 'Active' } as never]);
        const overlayCfg = { GraphID: GRAPH_ID, IsCanon: true, EnableGraphOverlay: true, ConceptTaxonomyMode: 'propose-only', GroundingMode: 'none', MaxCostPerRunUSD: 5 } as ResolvedGraphOverlayConfig;
        const model = new CapturingResolutionModel();
        await model.ResolveConcept({ Candidate: concept('Isolated Candidate'), OfferedNeighbors: [], SectionContext: 'ctx', OverlayConfig: overlayCfg, ContextUser: authorUser, Provider: simpleProvider, Signal: new AbortController().signal, IsIsolatedRejectedCheck: true });
        await model.ResolveConcept({ Candidate: concept('Readable Candidate'), OfferedNeighbors: [], SectionContext: 'ctx', OverlayConfig: overlayCfg, ContextUser: authorUser, Provider: simpleProvider, Signal: new AbortController().signal, IsIsolatedRejectedCheck: false });
        expect(capturedCalls[0].contextUser).toBe(authorUser);
        expect(capturedCalls[0]).toEqual({ contextUser: authorUser, UserID: undefined, agentId: undefined, parentPromptRunId: undefined });
        expect(capturedCalls[1].contextUser).toBe(authorUser);
        expect(capturedCalls[1]).toEqual({ contextUser: authorUser, UserID: undefined, agentId: undefined, parentPromptRunId: undefined });
    });

    it('Pro #8: ValidateAndPersistSection catch-block credits SectionOrMatcherFailed on unexpected matcher/embedder exception so drop accounting reconciles', async () => {
        const store = new VectorBackedTestStore();
        const harness = buildTestVectorHarness(store, () => verdictRes('distinct'));
        const failingAdapter: ICanonVectorPipelineAdapter = {
            ...harness.adapter,
            EmbedConceptText: async () => {
                throw new Error('simulated embedder failure mid-section');
            },
        };
        const run = NewExtractionRunState({});
        const overlayCfg: ResolvedGraphOverlayConfig = {
            EnableGraphOverlay: true,
            GraphID: GRAPH_ID,
            IsCanon: true,
            ConceptTaxonomyMode: 'propose-only',
            GroundingMode: 'none',
            MaxCostPerRunUSD: 5,
            MaxNewConceptsPerRun: null,
            AuthorityTier: null,
            AuthorityTierID: null,
        };
        const section = {
            SectionID: 'sec-throw-p8',
            ContentItemID: 'item-throw-p8',
            ContentSourceID: 'source-canon',
            Text: 'Section text with two concepts.',
            Hints: { Title: 'Doc', HeadingPath: null, Tags: [], URL: null, FileType: null, AuthorityTier: null },
            ContentHash: 'hash-p8',
            Sequence: 0,
        };
        await expect(
            ValidateAndPersistSection(
                {
                    Section: section,
                    Candidates: [],
                    GroundingTargets: [],
                    Result: {
                        Concepts: [concept('Alpha Term'), concept('Beta Term')],
                        Edges: [sourcedFrom('concept:Alpha Term', section.SectionID), sourcedFrom('concept:Beta Term', section.SectionID)],
                        ModelResolved: true,
                        CostUSD: 0.001,
                    },
                },
                { ConceptTypes: store.ConceptTypes, EdgeTypeRules: [], AuthorityTiers: [] },
                overlayCfg,
                run,
                store,
                makeVectorContext(store, failingAdapter, extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0 }))),
                {
                    VectorAdapter: failingAdapter,
                    CostTracker: CreateGraphExtractionCostTracker(),
                    SpendKey: 'spend-p8',
                },
            ),
        ).rejects.toThrow(/simulated embedder failure mid-section/);
        expect(run.RawExtractedConceptCount).toBe(2);
        expect(run.PersistedConceptCount).toBe(0);
        expect(run.MatchedExistingConceptCount).toBe(0);
        expect(run.ConceptDropReasons.SectionOrMatcherFailed).toBe(2);
    });

    it('recovers concept resolution verdicts preceded by thinking-token preambles while still rejecting arrays', () => {
        const withPreamble =
            '생각을\n{"decision":"distinct","matchedConceptId":null,"confidence":0.91,"reason":"Different species taxonomy."}';
        const validated = ValidateConceptMatchPayload(withPreamble, [{ ConceptID: '11111111-1111-4111-8111-000000000001' }]);
        expect(validated).toEqual({
            Valid: true,
            Verdict: {
                Decision: 'distinct',
                MatchedConceptID: null,
                Confidence: 0.91,
                Reason: 'Different species taxonomy.',
            },
        });
        expect(ValidateConceptMatchPayload('[{"decision":"distinct","matchedConceptId":null,"confidence":0.9,"reason":"arr"}]', []).Valid).toBe(false);
    });

    it('runs MatchSectionConcepts with bounded concurrency, preserves deterministic output order, and halts queued items on cost cap', async () => {
        const store = new VectorBackedTestStore();
        const anchor = seed('96666666-6666-4666-8666-000000000001', 'Anchor Concept', { Status: 'Approved', Description: 'Anchor domain policy.' });
        store.SeedConcept(anchor);
        const run = NewExtractionRunState({});
        const costTracker = CreateGraphExtractionCostTracker();
        const ctx = makeVectorContext(
            store,
            buildTestVectorHarness(store, () => verdictRes('distinct')).adapter,
            extractorReturning(() => ({ Concepts: [], Edges: [], ModelResolved: true, CostUSD: 0 })),
        );

        let inFlight = 0;
        let maxInFlight = 0;
        const res = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-conc',
                ContentItemID: 'item-conc',
                ContentSourceID: 'src-conc',
                Sequence: 0,
                Text: 'Concurrent resolution test section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: ['Alpha Rule', 'Beta Rule', 'Gamma Rule', 'Delta Rule', 'Epsilon Rule'].map((n) => concept(n)),
            Edges: ['Alpha Rule', 'Beta Rule', 'Gamma Rule', 'Delta Rule', 'Epsilon Rule'].map((n) => sourcedFrom(`concept:${n}`, 'sec-conc')),
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 5,
            } as ResolvedGraphOverlayConfig,
            Run: run,
            Store: store,
            Context: ctx,
            CostTracker: costTracker,
            SpendKey: 'spend-conc',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 2,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: anchor, Score: 0.85, FromInRun: false }],
            ResolutionModel: {
                ResolveConcept: async (req) => {
                    inFlight++;
                    if (inFlight > maxInFlight) maxInFlight = inFlight;
                    // Reverse latency so later concepts resolve first while output must preserve input order
                    const delay = req.Candidate.Name.startsWith('Alpha') ? 20 : 5;
                    await new Promise((r) => setTimeout(r, delay));
                    inFlight--;
                    if (req.Candidate.Name === 'Beta Rule') {
                        return verdictRes('same', anchor.ConceptID, 'matches anchor');
                    }
                    return verdictRes('distinct', null, 'novel concept');
                },
            },
        });

        expect(res.Failed).toBe(false);
        expect(maxInFlight).toBe(2);
        expect(res.Concepts.map((c) => c.Name)).toEqual(['Alpha Rule', 'Beta Rule', 'Gamma Rule', 'Delta Rule', 'Epsilon Rule']);
        expect(res.Concepts[1]?.ExistingConceptID).toBe(anchor.ConceptID);
        expect(res.Edges[1]?.SourceRecordID).toBe(anchor.ConceptID);

        // Cost cap reserves in-flight spend cleanly under concurrency (Finding 1364):
        // Concurrency=2, MaxCostPerRunUSD=0.05, $0.05/call -> call 1 probes, reaches $0.05, and queued workers halt without starting a 2nd call.
        let capCalls = 0;
        const capRun = NewExtractionRunState({});
        const capTracker = CreateGraphExtractionCostTracker();
        const capRes = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-cap',
                ContentItemID: 'item-cap',
                ContentSourceID: 'src-cap',
                Sequence: 0,
                Text: 'Cap section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'].map((n) => concept(n)),
            Edges: [],
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 0.05,
            } as ResolvedGraphOverlayConfig,
            Run: capRun,
            Store: store,
            Context: ctx,
            CostTracker: capTracker,
            SpendKey: 'spend-cap',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 2,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: anchor, Score: 0.85, FromInRun: false }],
            ResolutionModel: {
                ResolveConcept: async () => {
                    const callNo = ++capCalls;
                    await new Promise((r) => setTimeout(r, callNo === 1 ? 5 : 25));
                    return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' }, CostUSD: 0.05, PromptRunID: null };
                },
            },
        });
        expect(capCalls).toBe(1);
        expect(capRes.Failed).toBe(true);
        expect(capRun.StoppedAtCostCap).toBe(true);
        expect(capRes.CostCapOvershootUSD).toBe(0);

        // Finding 1364: Concurrency=8 with a cap fitting 3 calls starts <=3 (3) calls (both cold-start & explicit estimate) and tracks overshoot
        let burstAutoCalls = 0;
        const burstAutoRun = NewExtractionRunState({});
        const burstAutoTracker = CreateGraphExtractionCostTracker();
        const burstAutoRes = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-burst-auto',
                ContentItemID: 'item-burst-auto',
                ContentSourceID: 'src-burst-auto',
                Sequence: 0,
                Text: 'Burst cap section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: Array.from({ length: 10 }, (_, idx) => concept(`BurstAuto${idx + 1}`)),
            Edges: [],
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 0.03,
            } as ResolvedGraphOverlayConfig,
            Run: burstAutoRun,
            Store: store,
            Context: ctx,
            CostTracker: burstAutoTracker,
            SpendKey: 'spend-burst-auto',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 8,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: anchor, Score: 0.85, FromInRun: false }],
            ResolutionModel: {
                ResolveConcept: async () => {
                    burstAutoCalls++;
                    await new Promise((r) => setTimeout(r, 10));
                    return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' }, CostUSD: 0.01, PromptRunID: null };
                },
            },
        });
        expect(burstAutoCalls).toBeLessThanOrEqual(3);
        expect(burstAutoCalls).toBe(3);
        expect(burstAutoRes.Failed).toBe(true);
        expect(burstAutoRun.StoppedAtCostCap).toBe(true);
        expect(burstAutoRes.CostCapOvershootUSD).toBe(0);

        let burstEstCalls = 0;
        let burstEstInFlight = 0;
        let burstEstMaxInFlight = 0;
        const burstEstRun = NewExtractionRunState({});
        const burstEstTracker = CreateGraphExtractionCostTracker();
        const burstEstRes = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-burst-est',
                ContentItemID: 'item-burst-est',
                ContentSourceID: 'src-burst-est',
                Sequence: 0,
                Text: 'Burst estimate section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: Array.from({ length: 10 }, (_, idx) => concept(`BurstEst${idx + 1}`)),
            Edges: [],
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 0.03,
            } as ResolvedGraphOverlayConfig,
            Run: burstEstRun,
            Store: store,
            Context: ctx,
            CostTracker: burstEstTracker,
            SpendKey: 'spend-burst-est',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 8,
            EstimatedCallCostUSD: 0.01,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: anchor, Score: 0.85, FromInRun: false }],
            ResolutionModel: {
                ResolveConcept: async () => {
                    burstEstCalls++;
                    burstEstInFlight++;
                    if (burstEstInFlight > burstEstMaxInFlight) burstEstMaxInFlight = burstEstInFlight;
                    await new Promise((r) => setTimeout(r, 15));
                    burstEstInFlight--;
                    return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' }, CostUSD: 0.01, PromptRunID: null };
                },
            },
        });
        expect(burstEstMaxInFlight).toBe(3);
        expect(burstEstCalls).toBeLessThanOrEqual(3);
        expect(burstEstCalls).toBe(3);
        expect(burstEstRes.Failed).toBe(true);
        expect(burstEstRun.StoppedAtCostCap).toBe(true);
        expect(burstEstRes.CostCapOvershootUSD).toBe(0);

        // Overshoot above cap when optimistic EstimatedCallCostUSD under-estimates actual call cost
        let overshootMatchCalls = 0;
        const overshootMatchRun = NewExtractionRunState({});
        const overshootMatchTracker = CreateGraphExtractionCostTracker();
        const overshootMatchRes = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-overshoot',
                ContentItemID: 'item-overshoot',
                ContentSourceID: 'src-overshoot',
                Sequence: 0,
                Text: 'Overshoot section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: ['O1', 'O2', 'O3', 'O4'].map((n) => concept(n)),
            Edges: [],
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 0.02,
            } as ResolvedGraphOverlayConfig,
            Run: overshootMatchRun,
            Store: store,
            Context: ctx,
            CostTracker: overshootMatchTracker,
            SpendKey: 'spend-overshoot',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 4,
            EstimatedCallCostUSD: 0.01,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [{ Seed: anchor, Score: 0.85, FromInRun: false }],
            ResolutionModel: {
                ResolveConcept: async () => {
                    overshootMatchCalls++;
                    await new Promise((r) => setTimeout(r, 15));
                    return { RawPayload: { decision: 'distinct', matchedConceptId: null, confidence: 0.9, reason: 'ok' }, CostUSD: 0.015, PromptRunID: null };
                },
            },
        });
        expect(overshootMatchCalls).toBe(2);
        expect(overshootMatchRes.Failed).toBe(true);
        expect(overshootMatchRun.StoppedAtCostCap).toBe(true);
        expect(overshootMatchRes.CostCapOvershootUSD).toBe(0.01);

        // When prior extraction had unknown cost (e.g. a non-billing/test extractor omitting CostUSD)
        // AND candidate has ZERO vector neighbors, MatchSectionConcepts needs zero LLM calls and must
        // allow the section to complete instead of aborting on CostUnknown.
        const unknownNoNeighborRun = NewExtractionRunState({});
        unknownNoNeighborRun.CostUnknown = true;
        const unknownTracker = CreateGraphExtractionCostTracker();
        unknownTracker.MarkCostUnknown('spend-unknown-none');
        let matcherCalled = false;
        const unknownNoNeighborRes = await MatchSectionConcepts({
            Section: {
                SectionID: 'sec-unknown-none',
                ContentItemID: 'item-unknown-none',
                ContentSourceID: 'src-unknown-none',
                Sequence: 0,
                Text: 'No-neighbor section.',
                Hints: { Title: 'Doc', HeadingPath: null, Tags: [], AuthorityTier: null },
            },
            Concepts: [concept('Retention Policy'), concept('Renewal Notice Window')],
            Edges: [],
            OfferedExistingConcepts: [],
            OverlayConfig: {
                GraphID: GRAPH_ID,
                IsCanon: true,
                EnableGraphOverlay: true,
                ConceptTaxonomyMode: 'propose-only',
                GroundingMode: 'none',
                MaxCostPerRunUSD: 5,
            } as ResolvedGraphOverlayConfig,
            Run: unknownNoNeighborRun,
            Store: store,
            Context: ctx,
            CostTracker: unknownTracker,
            SpendKey: 'spend-unknown-none',
            ConceptMatchTopK: 5,
            ConceptMatchMinScore: 0.1,
            ConceptMatchOverfetchFactor: 2,
            Concurrency: 4,
            EmbedConceptText: async () => [1, 0],
            RenderConceptText: (c) => renderTestConceptText(c),
            QueryNearestConcepts: async () => [],
            ResolutionModel: {
                ResolveConcept: async () => {
                    matcherCalled = true;
                    return verdictRes('distinct', null, 'should not be called');
                },
            },
        });
        expect(matcherCalled).toBe(false);
        expect(unknownNoNeighborRes.Failed).toBe(false);
        expect(unknownNoNeighborRes.Concepts.map((c) => c.Name)).toEqual(['Retention Policy', 'Renewal Notice Window']);
    });
});
