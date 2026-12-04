import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type IMetadataProvider, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ApplicationSettingEngine,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CANON_CONTRADICTION_SWEEP_SETTING_KEYS,
    CONTRADICTION_SWEEP_AUDIT_LOG_TYPE,
    CanonVectorContradictionNeighborFinder,
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    ManagedPromptCanonContradictionJudge,
    ResolveCanonContradictionSweepSettings,
    RunCanonContradictionSweep,
    type CanonContradictionConceptSummary,
    type ICanonContradictionJudge,
    type ICanonContradictionNeighborFinder,
} from '../graph/CanonContradictionSweep.js';
import { CanonEmbeddingConfigResolver } from '../graph/CanonEmbeddingConfig.js';
import * as canonVectorStore from '../graph/CanonVectorStore.js';
import * as canonVectorSync from '../graph/CanonVectorSyncService.js';

const GRAPH_ID = 'AA000000-0000-4000-8000-000000000001';
const RUN_USER_ID = 'AA000000-0000-4000-8000-0000000000AA';
const MODEL_ID = 'AA000000-0000-4000-8000-000000000901';
const AUDIT_TYPE_ID = 'AA000000-0000-4000-8000-000000000801';
const CONCEPTS_ENTITY_ID = 'AA000000-0000-4000-8000-0000000000E1';
const GRAPHS_ENTITY_ID = 'AA000000-0000-4000-8000-0000000000E4';
const CONTRADICTS_EDGE_TYPE_ID = 'AA000000-0000-4000-8000-0000000000F1';

const testUser = {
    ID: RUN_USER_ID,
    Name: 'Steward Runner',
    Email: 'steward@example.org',
    UserRoles: [],
} as UserInfo;

interface MockRow {
    ID: string;
    GraphID: string;
    Name: string;
    ConceptType: string;
    ConceptTypeID: string | null;
    Description: string | null;
    Specification: string | null;
    AuthorityTier: string | null;
    AuthorityTierID: string | null;
    Synonyms: string | null;
    Status: MJGraphConceptEntity['Status'];
    EffectiveFrom?: string | null;
    EffectiveTo?: string | null;
    __mj_UpdatedAt?: string | null;
}

interface MockEdge {
    ID: string;
    GraphID: string;
    EdgeTypeID: string;
    SourceEntityID: string;
    SourceRecordID: string;
    TargetEntityID: string;
    TargetRecordID: string;
    Status: MJGraphEdgeEntity['Status'];
    __mj_UpdatedAt?: string | null;
}

function makeConcept(n: number, overrides: Partial<MockRow> = {}): MockRow {
    return {
        ID: `AA000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        GraphID: GRAPH_ID,
        Name: `Concept ${n}`,
        ConceptType: 'Policy',
        ConceptTypeID: null,
        Description: `Policy description ${n}`,
        Specification: null,
        AuthorityTier: 'Organizational Policy',
        AuthorityTierID: null,
        Synonyms: null,
        Status: 'Approved',
        EffectiveFrom: null,
        EffectiveTo: null,
        __mj_UpdatedAt: '2026-12-01T00:00:00Z',
        ...overrides,
    };
}

function createSlice56MockProvider(opts: {
    concepts: MockRow[];
    existingEdges?: MockEdge[];
}) {
    const deletedEdgeIDs: string[] = [];
    const savedEdges: Record<string, unknown>[] = [];
    const savedAuditLogs: Record<string, unknown>[] = [];
    let seq = 1;

    const existingById = new Map<string, MockEdge>();
    for (const e of opts.existingEdges ?? []) {
        existingById.set(NormalizeUUID(e.ID), e);
    }

    const provider = {
        AuditLogTypes: [{ ID: AUDIT_TYPE_ID, Name: CONTRADICTION_SWEEP_AUDIT_LOG_TYPE }],
        EntityByName: (name: string) => {
            if (name === 'MJ: Graph Concepts') return { ID: CONCEPTS_ENTITY_ID, Name: name };
            if (name === 'MJ: Graph Edges') return { ID: 'AA000000-0000-4000-8000-0000000000E2', Name: name };
            if (name === 'MJ: Graphs') return { ID: GRAPHS_ENTITY_ID, Name: name };
            if (name === 'MJ: Audit Logs') return { ID: 'AA000000-0000-4000-8000-0000000000E6', Name: name };
            if (name === PROPOSAL_LEDGER_ENTITY || name === PROPOSAL_SOURCE_ENTITY) return { ID: 'AA000000-0000-4000-8000-0000000000E5', Name: name };
            return undefined;
        },
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return { Success: true, Results: opts.concepts, UserViewRunID: '', RowCount: opts.concepts.length, TotalRowCount: opts.concepts.length, ExecutionTime: 1, ErrorMessage: '' };
            }
            if (params.EntityName === 'MJ: Graph Edge Types') {
                return { Success: true, Results: [{ ID: CONTRADICTS_EDGE_TYPE_ID, Name: 'Contradicts', GraphID: null, AllowStored: true }], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                const edges = opts.existingEdges ?? [];
                return { Success: true, Results: edges, UserViewRunID: '', RowCount: edges.length, TotalRowCount: edges.length, ExecutionTime: 1, ErrorMessage: '' };
            }
            if (params.EntityName === 'MJ: AI Agent Request Types') {
                return { Success: true, Results: [{ ID: 'AA000000-0000-4000-8000-000000000701', Name: 'Learning Cycle Proposal' }], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' };
            }
            return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
        },
        GetEntityObject: async (entityName: string) => {
            const loadById = async (id: string) => {
                const hit = existingById.get(NormalizeUUID(id));
                if (hit) {
                    Object.assign(record, hit);
                    return true;
                }
                const conceptHit = opts.concepts.find((c) => UUIDsEqual(c.ID, id));
                if (conceptHit) {
                    Object.assign(record, conceptHit);
                    return true;
                }
                return false;
            };
            const record: Record<string, unknown> = {
                ID: `DD000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
                NewRecord: () => undefined,
                Load: loadById,
                InnerLoad: async (key: { KeyValuePairs?: Array<{ Value: unknown }> }) => {
                    const id = String(key?.KeyValuePairs?.[0]?.Value ?? '');
                    return loadById(id);
                },
                Delete: async () => {
                    deletedEdgeIDs.push(String(record.ID));
                    return true;
                },
                Save: async () => {
                    if (entityName === 'MJ: Graph Edges') {
                        const copy = { ...record };
                        savedEdges.push(copy);
                        existingById.set(NormalizeUUID(String(record.ID)), copy as unknown as MockEdge);
                    }
                    if (entityName === 'MJ: Audit Logs') savedAuditLogs.push({ ...record });
                    return true;
                },
            };
            return record;
        },
    } as unknown as IMetadataProvider;

    return { provider, deletedEdgeIDs, savedEdges, savedAuditLogs };
}

beforeEach(() => {
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue({
        ID: RUN_USER_ID,
        Name: 'System',
        Type: 'Owner',
        IsActive: true,
        UserRoles: [],
    } as unknown as UserInfo);
    vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockReturnValue(undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('CanonContradictionSweep Slice 5.6 (Findings 602, 603, 605, 612, 613)', () => {
    it('Finding 612: skips non-overlapping effective-date intervals and judges overlapping ones', async () => {
        expect(
            DoEffectiveDateRangesOverlap(
                { EffectiveFrom: '2024-01-01T00:00:00Z', EffectiveTo: '2025-01-01T00:00:00Z' },
                { EffectiveFrom: '2025-01-01T00:00:00Z', EffectiveTo: null },
            ),
        ).toBe(false);
        expect(
            DoEffectiveDateRangesOverlap(
                { EffectiveFrom: '2024-01-01T00:00:00Z', EffectiveTo: '2025-06-01T00:00:00Z' },
                { EffectiveFrom: '2025-01-01T00:00:00Z', EffectiveTo: null },
            ),
        ).toBe(true);

        const oldPolicy = makeConcept(1, { EffectiveFrom: '2024-01-01T00:00:00Z', EffectiveTo: '2025-01-01T00:00:00Z' });
        const newPolicy = makeConcept(2, { EffectiveFrom: '2025-01-01T00:00:00Z', EffectiveTo: null });
        const { provider } = createSlice56MockProvider({ concepts: [oldPolicy, newPolicy] });
        const judgeSpy = vi.fn();

        const res = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: provider,
            NeighborFinder: { FindNearestNeighbors: async (q) => [{ ConceptID: UUIDsEqual(q.Concept.ID, oldPolicy.ID) ? newPolicy.ID : oldPolicy.ID, Similarity: 0.91 }] },
            Judge: { JudgePair: judgeSpy },
        });

        expect(res.SkippedNonOverlappingEffectiveDatePairs).toBe(1);
        expect(res.CandidatePairsConsidered).toBe(0);
        expect(judgeSpy).not.toHaveBeenCalled();
    });

    it('Finding 602: skips Rejected edge when concepts are unchanged and deletes stale Rejected edge when re-proposed after edit', async () => {
        const unchangedDecision = EvaluateExistingContradictionEdge(
            { EdgeID: 'E1', Status: 'Rejected', UpdatedAtMs: Date.parse('2026-12-02T00:00:00Z') },
            { UpdatedAt: '2026-12-01T00:00:00Z' },
            { UpdatedAt: '2026-12-02T00:00:00Z' },
        );
        expect(unchangedDecision).toEqual({ Skip: true, Reason: 'RejectedUnchanged', ReplaceRejectedEdgeID: null });

        const cA = makeConcept(10, { __mj_UpdatedAt: '2026-12-01T00:00:00Z' });
        const cB = makeConcept(11, { __mj_UpdatedAt: '2026-12-01T00:00:00Z' });
        const cC = makeConcept(12, { __mj_UpdatedAt: '2026-12-03T12:00:00Z' }); // edited AFTER rejection
        const rejectedUnchangedEdge: MockEdge = {
            ID: 'EE000000-0000-4000-8000-000000000001',
            GraphID: GRAPH_ID,
            EdgeTypeID: CONTRADICTS_EDGE_TYPE_ID,
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: cA.ID,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: cB.ID,
            Status: 'Rejected',
            __mj_UpdatedAt: '2026-12-02T00:00:00Z',
        };
        const rejectedStaleEdge: MockEdge = {
            ID: 'EE000000-0000-4000-8000-000000000002',
            GraphID: GRAPH_ID,
            EdgeTypeID: CONTRADICTS_EDGE_TYPE_ID,
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: cA.ID,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: cC.ID,
            Status: 'Rejected',
            __mj_UpdatedAt: '2026-12-02T00:00:00Z',
        };

        const { provider, deletedEdgeIDs, savedEdges } = createSlice56MockProvider({
            concepts: [cA, cB, cC],
            existingEdges: [rejectedUnchangedEdge, rejectedStaleEdge],
        });

        const finder: ICanonContradictionNeighborFinder = {
            FindNearestNeighbors: async (q) =>
                UUIDsEqual(q.Concept.ID, cA.ID)
                    ? [
                          { ConceptID: cB.ID, Similarity: 0.88 },
                          { ConceptID: cC.ID, Similarity: 0.87 },
                      ]
                    : [],
        };
        const judge: ICanonContradictionJudge = {
            JudgePair: async () => ({
                RawPayload: { verdict: 'contradicts', confidence: 0.9, reason: 'Updated policy now conflicts.' },
                CostUSD: 0.002,
                PromptRunID: 'pr-602',
                ModelID: MODEL_ID,
            }),
        };

        const res = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: provider,
            NeighborFinder: finder,
            Judge: judge,
        });

        expect(res.SkippedRejectedUnchangedPairs).toBe(1);
        expect(res.CandidatePairsEvaluated).toBe(1);
        expect(res.ContradictionsFound).toBe(1);
        expect(deletedEdgeIDs).toEqual([rejectedStaleEdge.ID]);
        expect(savedEdges).toHaveLength(1);
    });

    it('Finding 603: resolves Knowledge Hub settings, counts dropped hits, isolates malformed replies, distinguishes UnknownCost vs CostCap, and writes MJ: Audit Logs run record', async () => {
        vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.TopK) return '6';
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MinSimilarity) return '0.55';
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.OverfetchFactor) return '3';
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MaxCostUSD) return '1.5';
            return undefined;
        });

        const { provider, savedAuditLogs } = createSlice56MockProvider({
            concepts: [makeConcept(20), makeConcept(21), makeConcept(22)],
        });
        const resolved = await ResolveCanonContradictionSweepSettings({}, testUser, provider);
        expect(resolved).toEqual({ TopK: 6, MinSimilarity: 0.55, OverfetchFactor: 3, MaxCostUSD: 1.5 });

        let call = 0;
        const res = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: provider,
            NeighborFinder: {
                FindNearestNeighbors: async (q) =>
                    UUIDsEqual(q.Concept.ID, makeConcept(20).ID)
                        ? [
                              { ConceptID: makeConcept(21).ID, Similarity: 0.85 },
                              { ConceptID: makeConcept(22).ID, Similarity: 0.72 },
                              { ConceptID: makeConcept(22).ID, Similarity: 0.25 }, // below floor 0.55
                          ]
                        : [],
                ConsumeLastDroppedBySimilarityCount: () => 2,
            },
            Judge: {
                JudgePair: async () => {
                    call++;
                    if (call === 1) {
                        return { RawPayload: 'not-valid-json', CostUSD: 0.001, PromptRunID: 'pr-bad', ModelID: MODEL_ID };
                    }
                    return { RawPayload: { verdict: 'consistent', confidence: 0.8, reason: 'Aligned.' }, CostUSD: undefined, PromptRunID: 'pr-unknown', ModelID: MODEL_ID };
                },
            },
        });

        expect(res.MalformedReplyCount).toBe(1);
        expect(res.MalformedPairs[0]?.PromptRunID).toBe('pr-bad');
        expect(res.CandidatePairsEvaluated).toBe(1); // continued past malformed reply to pair 2!
        expect(res.HitsDroppedBySimilarityFloor).toBeGreaterThanOrEqual(7); // 3*2 from finder + 1 below floor
        expect(res.StopReason).toBe('UnknownCost');
        expect(res.StoppedByUnknownCost).toBe(true);
        expect(res.StoppedByCostCap).toBe(false);
        expect(res.RunAuditLogID).toBeTruthy();
        expect(savedAuditLogs).toHaveLength(1);
        expect(savedAuditLogs[0]?.Status).toBe('Failed');
        const details = JSON.parse(String(savedAuditLogs[0]?.Details ?? '{}')) as Record<string, unknown>;
        expect(details.stopReason).toBe('UnknownCost');
        expect(details.malformedReplyCount).toBe(1);
    });

    it('Finding 605: CanonVectorContradictionNeighborFinder queries D64 vector index, excludes self, and counts dropped low-similarity hits', async () => {
        const c1 = makeConcept(30);
        const c2 = makeConcept(31);
        const c3 = makeConcept(32);
        const metadataFilteredQuery = vi.fn().mockResolvedValue({
            success: true,
            data: {
                matches: [
                    { id: 'doc:self', score: 0.99, metadata: { RecordID: c1.ID } },
                    { id: 'doc:good', score: 0.76, metadata: { RecordID: c2.ID } },
                    { id: 'doc:low', score: 0.21, metadata: { RecordID: c3.ID } },
                ],
            },
        });
        vi.spyOn(CanonEmbeddingConfigResolver, 'Resolve').mockResolvedValue({
            Ok: true,
            IndexName: 'canon-idx',
            ProviderConfig: {},
            VectorDB: { MetadataFilteredQuery: metadataFilteredQuery },
        } as unknown as Awaited<ReturnType<typeof CanonEmbeddingConfigResolver.Resolve>>);
        vi.spyOn(canonVectorStore, 'ResolveCanonConceptsEntityDocument').mockResolvedValue({
            ID: 'EE000000-0000-4000-8000-000000000999',
            VectorIdStrategy: 'Composite',
        } as unknown as Awaited<ReturnType<typeof canonVectorStore.ResolveCanonConceptsEntityDocument>>);
        vi.spyOn(canonVectorSync, 'EnsureCanonConceptsIndexedForGraph').mockResolvedValue(undefined as never);
        vi.spyOn(canonVectorStore, 'FetchStoredVectors').mockResolvedValue(new Map([['EE000000-0000-4000-8000-000000000999:' + c1.ID, [0.5, 0.5]]]) as never);
        vi.spyOn(canonVectorStore, 'LookupFetchedVector').mockReturnValue([0.5, 0.5]);

        const finder = new CanonVectorContradictionNeighborFinder();
        const summary: CanonContradictionConceptSummary = { ...c1, Synonyms: [] };
        await finder.PrepareForConcepts(GRAPH_ID, [summary], testUser, {} as IMetadataProvider);
        const hits = await finder.FindNearestNeighbors({
            GraphID: GRAPH_ID,
            Concept: summary,
            TopK: 5,
            MinSimilarity: 0.4,
            OverfetchFactor: 2,
            ContextUser: testUser,
            Provider: {} as IMetadataProvider,
        });

        expect(hits).toHaveLength(1);
        expect(UUIDsEqual(hits[0].ConceptID, c2.ID)).toBe(true);
        expect(hits[0].Similarity).toBe(0.76);
        expect(finder.ConsumeLastDroppedBySimilarityCount()).toBe(1);
        expect(metadataFilteredQuery).toHaveBeenCalledTimes(1);
    });

    it('Finding 613: ManagedPromptCanonContradictionJudge defaults to Canon Extraction Strong configuration when AIConfigurationID is omitted', async () => {
        const strongID = 'AA000000-0000-4000-8000-000000000555';
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            { ID: 'p1', Name: 'Graph Contradiction Detection', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
        ]);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([
            { ID: strongID, Name: DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME } as unknown as (typeof AIEngine.Instance.Configurations)[number],
        ]);

        let capturedConfigId: string | undefined;
        class TestJudge extends ManagedPromptCanonContradictionJudge {
            protected override CreatePromptRunner(): AIPromptRunner {
                return {
                    ExecutePrompt: async (p: { configurationId?: string }) => {
                        capturedConfigId = p.configurationId;
                        return {
                            success: true,
                            result: { verdict: 'consistent', confidence: 0.9, reason: 'No conflict.' },
                            promptRun: { ID: 'pr-613', Cost: 0.002, ModelID: MODEL_ID },
                        };
                    },
                } as unknown as AIPromptRunner;
            }
        }

        const cA: CanonContradictionConceptSummary = { ...makeConcept(40), Synonyms: [] };
        const cB: CanonContradictionConceptSummary = { ...makeConcept(41), Synonyms: [] };
        await new TestJudge().JudgePair({
            GraphID: GRAPH_ID,
            ConceptA: cA,
            ConceptB: cB,
            Similarity: 0.8,
            ContextUser: testUser,
            Provider: {} as IMetadataProvider,
        });
        expect(capturedConfigId).toBe(strongID);
    });
});
