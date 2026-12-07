import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerOperationScopeManager, WellKnownUserSource, type IMetadataProvider, type RunViewParams, type RunViewResult, type UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ApplicationSettingEngine,
    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
    GraphEngine,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type MJGraphConceptEntity,
    type MJGraphContradictionSweepVerdictEntity,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { TransientGraphModelExtractionError } from '@memberjunction/content-pipeline-base';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    CANON_CONTRADICTION_SWEEP_SETTING_KEYS,
    CONTRADICTION_SWEEP_AUDIT_LOG_TYPE,
    CanonVectorContradictionNeighborFinder,
    ComputeContradictionConceptFingerprint,
    DEFAULT_CONTRADICTION_JUDGE_AI_CONFIG_NAME,
    DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD,
    DoEffectiveDateRangesOverlap,
    EvaluateExistingContradictionEdge,
    EvaluateStoredContradictionVerdict,
    FAILOVER_UNKEYED_VENDOR_COST_POLICY,
    ManagedPromptCanonContradictionJudge,
    ResolveCanonContradictionSweepSettings,
    ResolveJudgeRunCostUSD,
    RunCanonContradictionSweep,
    UpsertContradictionSweepVerdict,
    type CanonContradictionConceptSummary,
    type CanonContradictionStoppingDiagnostic,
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
    Description?: string | null;
    Confidence?: number | null;
    Attributes?: string | null;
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
    vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
        { ID: GRAPH_ID, Name: 'Test Canon Graph', GraphType: 'Canon', Status: 'Active' } as unknown as MJGraphEntity,
    ]);
    vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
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

    it('Finding 602 / Decision A67 (1214): ignores __mj_UpdatedAt-only touch and re-opens Rejected edge in place without deleting when judge-visible fields change', async () => {
        const cA = makeConcept(10, { __mj_UpdatedAt: '2026-12-03T12:00:00Z' }); // bumped timestamp, UNCHANGED judge-visible fields
        const cB = makeConcept(11, { __mj_UpdatedAt: '2026-12-03T12:00:00Z' });
        const cC = makeConcept(12, { Description: 'UPDATED policy description 12', __mj_UpdatedAt: '2026-12-03T12:00:00Z' });
        const fpA = ComputeContradictionConceptFingerprint({ ...cA, Synonyms: [] });
        const fpB = ComputeContradictionConceptFingerprint({ ...cB, Synonyms: [] });
        const oldFpC = ComputeContradictionConceptFingerprint({ ...makeConcept(12), Synonyms: [] });

        const unchangedAttrs = JSON.stringify({
            ReviewedByUserID: RUN_USER_ID,
            ReviewedAt: '2026-12-02T00:00:00Z',
            conceptContentFingerprints: { [NormalizeUUID(cA.ID)]: fpA, [NormalizeUUID(cB.ID)]: fpB },
        });
        const staleAttrs = JSON.stringify({
            ReviewedByUserID: RUN_USER_ID,
            ReviewedAt: '2026-12-02T00:00:00Z',
            conceptContentFingerprints: { [NormalizeUUID(cA.ID)]: fpA, [NormalizeUUID(cC.ID)]: oldFpC },
        });

        const unchangedDecision = EvaluateExistingContradictionEdge(
            { EdgeID: 'E1', Status: 'Rejected', UpdatedAtMs: Date.parse('2026-12-02T00:00:00Z'), Attributes: unchangedAttrs },
            { ...cA, Synonyms: [] },
            { ...cB, Synonyms: [] },
        );
        expect(unchangedDecision).toEqual({ Skip: true, Reason: 'RejectedUnchanged', ReopenRejectedEdgeID: null });

        const rejectedUnchangedEdge: MockEdge = {
            ID: 'EE000000-0000-4000-8000-000000000001',
            GraphID: GRAPH_ID,
            EdgeTypeID: CONTRADICTS_EDGE_TYPE_ID,
            SourceEntityID: CONCEPTS_ENTITY_ID,
            SourceRecordID: cA.ID,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetRecordID: cB.ID,
            Status: 'Rejected',
            Attributes: unchangedAttrs,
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
            Description: 'Prior rejected rationale',
            Confidence: 0.72,
            Attributes: staleAttrs,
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
        // Decision A67: NEVER delete a Rejected edge — re-open the same EdgeID in place!
        expect(deletedEdgeIDs).toEqual([]);
        expect(savedEdges).toHaveLength(1);
        expect(savedEdges[0]?.ID).toBe(rejectedStaleEdge.ID);
        expect(savedEdges[0]?.Status).toBe('Proposed');
        const savedAttrs = JSON.parse(String(savedEdges[0]?.Attributes ?? '{}')) as Record<string, unknown>;
        expect(savedAttrs['ReviewedByUserID']).toBe(RUN_USER_ID);
        expect(Array.isArray(savedAttrs['priorRejections'])).toBe(true);
        expect((savedAttrs['priorRejections'] as unknown[]).length).toBe(1);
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
        expect(resolved).toEqual({
            TopK: 6,
            MinSimilarity: 0.55,
            OverfetchFactor: 3,
            MaxCostUSD: 1.5,
            SettingSources: {
                TopK: 'configured',
                MinSimilarity: 'configured',
                OverfetchFactor: 'configured',
                MaxCostUSD: 'configured',
            },
        });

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

    it('Finding 1210: records setting provenance (settings_load_failed, invalid_replaced, override, default) instead of silent fallback', async () => {
        const { provider } = createSlice56MockProvider({ concepts: [] });
        vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockRejectedValueOnce(new Error('DB offline'));
        const failedSettings = await ResolveCanonContradictionSweepSettings({ TopK: 4 }, testUser, provider);
        expect(failedSettings.TopK).toBe(4);
        expect(failedSettings.SettingSources.TopK).toBe('override');
        expect(failedSettings.SettingSources.MinSimilarity).toBe('settings_load_failed');
        expect(failedSettings.SettingsLoadError).toContain('DB offline');

        vi.spyOn(ApplicationSettingEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ApplicationSettingEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.TopK) return 'not-a-number';
            if (key === CANON_CONTRADICTION_SWEEP_SETTING_KEYS.MinSimilarity) return '0.5';
            return undefined;
        });
        const mixed = await ResolveCanonContradictionSweepSettings({}, testUser, provider);
        expect(mixed.SettingSources).toEqual({
            TopK: 'invalid_replaced',
            MinSimilarity: 'configured',
            OverfetchFactor: 'default',
            MaxCostUSD: 'default',
        });
    });

    it('Findings 1211, 1213, 1217, 1218: isolates judge/vector errors with finally audit write, enforces CostCap, Use/Canon-type checks, and pre-write Approved re-check', async () => {
        // 1217: unauthorized caller and non-Canon graph refused directly inside RunCanonContradictionSweep
        const { provider } = createSlice56MockProvider({ concepts: [makeConcept(50), makeConcept(51)] });
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValueOnce(false);
        await expect(
            RunCanonContradictionSweep({ GraphID: GRAPH_ID, ContextUser: testUser, Provider: provider }),
        ).rejects.toThrow(/lacks Use permission/i);

        vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValueOnce([
            { ID: GRAPH_ID, Name: 'Custom Graph', GraphType: 'Custom', Status: 'Active' } as unknown as MJGraphEntity,
        ]);
        await expect(
            RunCanonContradictionSweep({ GraphID: GRAPH_ID, ContextUser: testUser, Provider: provider }),
        ).rejects.toThrow(/not a Canon graph/i);

        // 1211: vector query error STILL writes audit record in finally with StopReason = 'VectorQueryError'
        const vecFail = createSlice56MockProvider({ concepts: [makeConcept(50), makeConcept(51)] });
        await expect(
            RunCanonContradictionSweep({
                GraphID: GRAPH_ID,
                ContextUser: testUser,
                Provider: vecFail.provider,
                NeighborFinder: { FindNearestNeighbors: async () => { throw new Error('pgvector timeout'); } },
                Judge: { JudgePair: vi.fn() },
            }),
        ).rejects.toThrow(/pgvector timeout/);
        expect(vecFail.savedAuditLogs).toHaveLength(1);
        expect(vecFail.savedAuditLogs[0]?.Status).toBe('Failed');
        expect(JSON.parse(String(vecFail.savedAuditLogs[0]?.Details)).stopReason).toBe('VectorQueryError');

        // 1211 + 1213: exhausted TransientGraphModelExtractionError on pair 1 continues to pair 2 and hits CostCap before pair 3
        const c1 = makeConcept(60);
        const c2 = makeConcept(61);
        const c3 = makeConcept(62);
        const c4 = makeConcept(63);
        const pairIso = createSlice56MockProvider({ concepts: [c1, c2, c3, c4] });
        let pairIdx = 0;
        const isoRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: pairIso.provider,
            MaxCostUSD: 0.01,
            Concurrency: 1,
            NeighborFinder: {
                FindNearestNeighbors: async (q) =>
                    UUIDsEqual(q.Concept.ID, c1.ID)
                        ? [
                              { ConceptID: c2.ID, Similarity: 0.9 },
                              { ConceptID: c3.ID, Similarity: 0.85 },
                              { ConceptID: c4.ID, Similarity: 0.8 },
                          ]
                        : [],
            },
            Judge: {
                JudgePair: async (req) => {
                    if (UUIDsEqual(req.ConceptB.ID, c2.ID)) {
                        throw new TransientGraphModelExtractionError('Rate limit 429', { CostUSD: 0.001, PromptRunID: 'pr-429' });
                    }
                    pairIdx++;
                    return {
                        RawPayload: { verdict: 'consistent', confidence: 0.9, reason: 'Aligned.' },
                        CostUSD: 0.01,
                        PromptRunID: `pr-ok-${pairIdx}`,
                        ModelID: MODEL_ID,
                    };
                },
            },
        });
        expect(isoRes.FailedPairCount).toBe(1);
        expect(isoRes.FailedPairs[0]?.Stage).toBe('judge');
        expect(isoRes.CandidatePairsEvaluated).toBe(1);
        expect(isoRes.StopReason).toBe('CostCap');
        expect(isoRes.StoppedByCostCap).toBe(true);
        expect(isoRes.StoppingDiagnostic?.Stage).toBe('budget');
        expect(isoRes.StoppingDiagnostic?.ConceptAID).toBe(c1.ID);
        expect(isoRes.StoppingDiagnostic?.ConceptBID).toBe(c4.ID);
        expect(pairIso.savedAuditLogs).toHaveLength(1);
        expect(pairIso.savedAuditLogs[0]?.Status).toBe('Failed');

        // 1218: concept transitioning away from Approved during sweep skips writing edge/proposal
        const cDep1 = makeConcept(70);
        const cDep2 = makeConcept(71);
        const statusChanged = createSlice56MockProvider({ concepts: [cDep1, cDep2] });
        const statusRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: statusChanged.provider,
            NeighborFinder: { FindNearestNeighbors: async (q) => (UUIDsEqual(q.Concept.ID, cDep1.ID) ? [{ ConceptID: cDep2.ID, Similarity: 0.9 }] : []) },
            Judge: {
                JudgePair: async () => {
                    cDep2.Status = 'Deprecated';
                    return {
                        RawPayload: { verdict: 'contradicts', confidence: 0.95, reason: 'Conflicts.' },
                        CostUSD: 0.001,
                        PromptRunID: 'pr-dep',
                        ModelID: MODEL_ID,
                    };
                },
            },
        });
        expect(statusRes.SkippedConceptStatusChangedCount).toBe(1);
        expect(statusRes.ContradictionsFound).toBe(0);
        expect(statusChanged.savedEdges).toHaveLength(0);
    });

    it('Finding 1230 (A67): skips a Rejected edge with no stored conceptContentFingerprints even when concept UpdatedAt is newer (no timestamp fallback)', () => {
        const c1 = makeConcept(80, { __mj_UpdatedAt: '2026-12-04T12:00:00Z' });
        const c2 = makeConcept(81, { __mj_UpdatedAt: '2026-12-04T12:00:00Z' });
        const decision = EvaluateExistingContradictionEdge(
            {
                EdgeID: 'EE000000-0000-4000-8000-000000001230',
                Status: 'Rejected',
                UpdatedAtMs: Date.parse('2026-12-01T00:00:00Z'),
                Attributes: JSON.stringify({ ReviewedByUserID: RUN_USER_ID }), // no conceptContentFingerprints
            },
            {
                ID: c1.ID,
                Name: c1.Name,
                ConceptType: c1.ConceptType,
                Synonyms: [],
                Description: c1.Description,
                Specification: c1.Specification,
                AuthorityTier: c1.AuthorityTier,
                EffectiveFrom: null,
                EffectiveTo: null,
                UpdatedAt: c1.__mj_UpdatedAt,
            },
            {
                ID: c2.ID,
                Name: c2.Name,
                ConceptType: c2.ConceptType,
                Synonyms: [],
                Description: c2.Description,
                Specification: c2.Specification,
                AuthorityTier: c2.AuthorityTier,
                EffectiveFrom: null,
                EffectiveTo: null,
                UpdatedAt: c2.__mj_UpdatedAt,
            },
        );
        expect(decision.Skip).toBe(true);
        expect(decision.Reason).toBe('RejectedUnchanged');
        expect(decision.ReopenRejectedEdgeID).toBeNull();
    });
});

interface MockStoredVerdictRow {
    ID: string;
    GraphID: string;
    ConceptAID: string;
    ConceptBID: string;
    ConceptAFingerprint: string;
    ConceptBFingerprint: string;
    Verdict: MJGraphContradictionSweepVerdictEntity['Verdict'];
    Confidence: number;
    AIConfigurationID: string | null;
    PromptRunID: string | null;
    LastEvaluatedAt: Date | null;
}

function createSlice6VerdictMockProvider(opts: {
    concepts: MockRow[];
    existingEdges?: MockEdge[];
    initialVerdicts?: MockStoredVerdictRow[];
    simulateInsertConflictOnNewSave?: (row: MockStoredVerdictRow) => { mode: 'return-false' | 'throw'; message: string; seedWinner: MockStoredVerdictRow } | null;
}) {
    const verdictsById = new Map<string, MockStoredVerdictRow>();
    for (const v of opts.initialVerdicts ?? []) {
        verdictsById.set(NormalizeUUID(v.ID), { ...v });
    }
    const base = createSlice56MockProvider({
        concepts: opts.concepts,
        existingEdges: opts.existingEdges,
    });
    const verdictEntityId = 'AA000000-0000-4000-8000-0000000000E7';
    let verdictSeq = 1;
    let conflictInjectedOnce = false;

    const makeVerdictEntityObject = () => {
        let loadedFromDb = false;
        const rec: MockStoredVerdictRow & {
            ContextCurrentUser?: UserInfo;
            NewRecord: () => void;
            InnerLoad: (key: { KeyValuePairs?: Array<{ Value: unknown }> }) => Promise<boolean>;
            Save: () => Promise<boolean>;
            LatestResult: { CompleteMessage: string };
        } = {
            ID: `EE000000-0000-4000-8000-${String(verdictSeq++).padStart(12, '0')}`,
            GraphID: '',
            ConceptAID: '',
            ConceptBID: '',
            ConceptAFingerprint: '',
            ConceptBFingerprint: '',
            Verdict: 'Consistent',
            Confidence: 0,
            AIConfigurationID: null,
            PromptRunID: null,
            LastEvaluatedAt: null,
            LatestResult: { CompleteMessage: '' },
            NewRecord: () => {
                loadedFromDb = false;
            },
            InnerLoad: async (key) => {
                const id = String(key?.KeyValuePairs?.[0]?.Value ?? '');
                const hit = verdictsById.get(NormalizeUUID(id));
                if (!hit) return false;
                Object.assign(rec, hit);
                loadedFromDb = true;
                return true;
            },
            Save: async () => {
                const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                    [GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION],
                    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
                );
                if (!frame || frame.source !== 'ServerEngine') {
                    rec.LatestResult = { CompleteMessage: 'Missing ServerEngine verdict write scope' };
                    return false;
                }
                if (NormalizeUUID(rec.ConceptAID) >= NormalizeUUID(rec.ConceptBID)) {
                    rec.LatestResult = { CompleteMessage: 'Non-canonical ConceptAID >= ConceptBID' };
                    return false;
                }
                if (!loadedFromDb && !conflictInjectedOnce && opts.simulateInsertConflictOnNewSave) {
                    const conflict = opts.simulateInsertConflictOnNewSave({ ...rec });
                    if (conflict) {
                        conflictInjectedOnce = true;
                        verdictsById.set(NormalizeUUID(conflict.seedWinner.ID), { ...conflict.seedWinner });
                        if (conflict.mode === 'throw') {
                            throw new Error(conflict.message);
                        }
                        rec.LatestResult = { CompleteMessage: conflict.message };
                        return false;
                    }
                }
                for (const existing of verdictsById.values()) {
                    if (
                        UUIDsEqual(existing.GraphID, rec.GraphID) &&
                        UUIDsEqual(existing.ConceptAID, rec.ConceptAID) &&
                        UUIDsEqual(existing.ConceptBID, rec.ConceptBID) &&
                        !UUIDsEqual(existing.ID, rec.ID)
                    ) {
                        rec.LatestResult = { CompleteMessage: 'Violation of UNIQUE KEY constraint UQ_GraphContradictionSweepVerdict_Pair (2627).' };
                        return false;
                    }
                }
                verdictsById.set(NormalizeUUID(rec.ID), {
                    ID: rec.ID,
                    GraphID: rec.GraphID,
                    ConceptAID: rec.ConceptAID,
                    ConceptBID: rec.ConceptBID,
                    ConceptAFingerprint: rec.ConceptAFingerprint,
                    ConceptBFingerprint: rec.ConceptBFingerprint,
                    Verdict: rec.Verdict,
                    Confidence: rec.Confidence,
                    AIConfigurationID: rec.AIConfigurationID ?? null,
                    PromptRunID: rec.PromptRunID,
                    LastEvaluatedAt: rec.LastEvaluatedAt,
                });
                loadedFromDb = true;
                return true;
            },
        };
        return rec;
    };

    const provider = {
        ...base.provider,
        EntityByName: (name: string) => {
            if (name === CONTRADICTION_SWEEP_VERDICTS_ENTITY) {
                return { ID: verdictEntityId, Name: CONTRADICTION_SWEEP_VERDICTS_ENTITY };
            }
            return base.provider.EntityByName(name);
        },
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === CONTRADICTION_SWEEP_VERDICTS_ENTITY) {
                const start = params.StartRow ?? 0;
                const max = params.MaxRows ?? 1000;
                const filterLower = typeof params.ExtraFilter === 'string' ? params.ExtraFilter.toLowerCase() : '';
                const filtered = Array.from(verdictsById.values()).filter((v) => {
                    if (!filterLower) return true;
                    if (filterLower.includes('conceptaid') && !filterLower.includes(NormalizeUUID(v.ConceptAID))) return false;
                    if (filterLower.includes('conceptbid') && !filterLower.includes(NormalizeUUID(v.ConceptBID))) return false;
                    return filterLower.includes(NormalizeUUID(v.GraphID));
                });
                const page = filtered.slice(start, start + max);
                if (params.ResultType === 'entity_object') {
                    const entities = [];
                    for (const row of page) {
                        const ent = makeVerdictEntityObject();
                        await ent.InnerLoad({ KeyValuePairs: [{ Value: row.ID }] });
                        entities.push(ent);
                    }
                    return {
                        Success: true,
                        Results: entities,
                        RowCount: entities.length,
                        TotalRowCount: filtered.length,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return {
                    Success: true,
                    Results: page,
                    RowCount: page.length,
                    TotalRowCount: filtered.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return base.provider.RunView(params);
        },
        GetEntityObject: async (entityName: string) => {
            if (entityName === CONTRADICTION_SWEEP_VERDICTS_ENTITY) {
                return makeVerdictEntityObject();
            }
            return base.provider.GetEntityObject(entityName);
        },
    } as unknown as IMetadataProvider;

    return {
        provider,
        verdictsById,
        savedAuditLogs: base.savedAuditLogs,
        savedEdges: base.savedEdges,
    };
}

describe('CanonContradictionSweep Slice 6 (Q5 Verdicts, Finding 1253 Diagnostics & Unkeyed Failover Policy)', () => {
    it('Q5 (Finding 1215): defaults strong-tier MaxCostUSD to $2, persists pair verdicts keyed by concept fingerprints, makes ZERO judge calls on unchanged 2nd sweep, and invalidates only edited pair', async () => {
        const { provider: defaultProvider } = createSlice56MockProvider({ concepts: [] });
        const defaultSettings = await ResolveCanonContradictionSweepSettings({}, testUser, defaultProvider);
        expect(DEFAULT_CONTRADICTION_SWEEP_MAX_COST_USD).toBe(2.0);
        expect(defaultSettings.MaxCostUSD).toBe(2.0);

        const c1 = makeConcept(101);
        const c2 = makeConcept(102);
        const c3 = makeConcept(103);
        const c4 = makeConcept(104);
        const store = createSlice6VerdictMockProvider({ concepts: [c1, c2, c3, c4] });

        const finder: ICanonContradictionNeighborFinder = {
            FindNearestNeighbors: async (q) => {
                if (UUIDsEqual(q.Concept.ID, c1.ID)) return [{ ConceptID: c2.ID, Similarity: 0.89 }];
                if (UUIDsEqual(q.Concept.ID, c2.ID)) return [{ ConceptID: c1.ID, Similarity: 0.89 }];
                if (UUIDsEqual(q.Concept.ID, c3.ID)) return [{ ConceptID: c4.ID, Similarity: 0.84 }];
                if (UUIDsEqual(q.Concept.ID, c4.ID)) return [{ ConceptID: c3.ID, Similarity: 0.84 }];
                return [];
            },
        };

        let callCount = 0;
        const promptRunA = '11111111-1111-4111-8111-000000000101';
        const promptRunB = '11111111-1111-4111-8111-000000000102';
        const judgeSpy = vi.fn(async (req: { ConceptA: CanonContradictionConceptSummary; ConceptB: CanonContradictionConceptSummary }) => {
            callCount++;
            const isPair1 = UUIDsEqual(req.ConceptA.ID, c1.ID) || UUIDsEqual(req.ConceptB.ID, c1.ID);
            return {
                RawPayload: isPair1
                    ? { verdict: 'consistent', confidence: 0.92, reason: 'Complementary policies.' }
                    : { verdict: 'unrelated', confidence: 0.88, reason: 'Unrelated topics.' },
                CostUSD: 0.004,
                PromptRunID: callCount === 1 ? promptRunA : promptRunB,
                ModelID: MODEL_ID,
            };
        });

        // Sweep 1: evaluates both candidate pairs and persists 2 verdict rows.
        const run1 = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).toHaveBeenCalledTimes(2);
        expect(run1.StopReason).toBe('Completed');
        expect(run1.StoppingDiagnostic).toBeNull();
        expect(run1.NewVerdictsPersistedCount).toBe(2);
        expect(run1.UpdatedVerdictsCount).toBe(0);
        expect(run1.TotalOverlappingNeighborPairs).toBe(2);
        expect(run1.CoveredNeighborPairsCount).toBe(2);
        expect(run1.EvaluatedPairKeys).toHaveLength(2);
        expect(run1.CoveredNeighborPairKeys).toHaveLength(2);
        expect(run1.UncoveredNeighborPairsCount).toBe(0);
        expect(run1.NeighborPairCoverageRatio).toBe(1);
        expect(store.verdictsById.size).toBe(2);

        const storedVerdicts = Array.from(store.verdictsById.values());
        expect(storedVerdicts.map((v) => v.Verdict).sort()).toEqual(['Consistent', 'Unrelated']);
        const verdict12Id = storedVerdicts.find((v) => UUIDsEqual(v.ConceptAID, c1.ID))?.ID;
        expect(verdict12Id).toBeTruthy();

        // Touch __mj_UpdatedAt only -> judge-visible fingerprints unchanged!
        c1.__mj_UpdatedAt = '2026-12-06T00:00:00Z';
        c3.__mj_UpdatedAt = '2026-12-06T00:00:00Z';
        judgeSpy.mockClear();

        // Sweep 2 over unchanged graph: MUST make ZERO judge calls!
        const run2 = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).not.toHaveBeenCalled();
        expect(run2.CandidatePairsConsidered).toBe(0);
        expect(run2.CandidatePairsEvaluated).toBe(0);
        expect(run2.EvaluatedPairKeys).toEqual([]);
        expect(run2.CoveredNeighborPairKeys).toEqual(run1.CoveredNeighborPairKeys);
        expect(run2.SkippedUnchangedVerdictPairs).toBe(2);
        expect(run2.TotalOverlappingNeighborPairs).toBe(2);
        expect(run2.CoveredNeighborPairsCount).toBe(2);
        expect(run2.UncoveredNeighborPairsCount).toBe(0);
        expect(run2.NeighborPairCoverageRatio).toBe(1);
        expect(run2.TotalCostUSD).toBe(0);
        expect(run2.StopReason).toBe('Completed');
        expect(run2.StoppingDiagnostic).toBeNull();

        // Pure helper EvaluateStoredContradictionVerdict matches only on identical fingerprints + AIConfigurationID + non-contradiction verdicts (1342)
        const verdictRow = storedVerdicts.find((v) => v.ID === verdict12Id)!;
        const evalUnchanged = EvaluateStoredContradictionVerdict(
            {
                VerdictID: verdictRow.ID,
                ConceptAID: verdictRow.ConceptAID,
                ConceptBID: verdictRow.ConceptBID,
                ConceptAFingerprint: verdictRow.ConceptAFingerprint,
                ConceptBFingerprint: verdictRow.ConceptBFingerprint,
                Verdict: 'Consistent',
                Confidence: verdictRow.Confidence,
                AIConfigurationID: null,
            },
            { ...c1, Synonyms: [] },
            { ...c2, Synonyms: [] },
            null,
        );
        expect(evalUnchanged).toEqual({
            Skip: true,
            Reason: 'UnchangedNonContradictionVerdict',
            ExistingVerdictID: verdictRow.ID,
        });
        const cfgDraftId = 'AA000000-0000-4000-8000-000000000D01';
        const cfgStrongId = 'AA000000-0000-4000-8000-000000000D02';
        expect(
            EvaluateStoredContradictionVerdict(
                {
                    VerdictID: verdictRow.ID,
                    ConceptAID: verdictRow.ConceptAID,
                    ConceptBID: verdictRow.ConceptBID,
                    ConceptAFingerprint: verdictRow.ConceptAFingerprint,
                    ConceptBFingerprint: verdictRow.ConceptBFingerprint,
                    Verdict: 'Consistent',
                    Confidence: verdictRow.Confidence,
                    AIConfigurationID: cfgDraftId,
                },
                { ...c1, Synonyms: [] },
                { ...c2, Synonyms: [] },
                cfgStrongId,
            ),
        ).toEqual({
            Skip: false,
            Reason: null,
            ExistingVerdictID: verdictRow.ID,
        });
        expect(
            EvaluateStoredContradictionVerdict(
                {
                    VerdictID: verdictRow.ID,
                    ConceptAID: verdictRow.ConceptAID,
                    ConceptBID: verdictRow.ConceptBID,
                    ConceptAFingerprint: verdictRow.ConceptAFingerprint,
                    ConceptBFingerprint: verdictRow.ConceptBFingerprint,
                    Verdict: 'Consistent',
                    Confidence: verdictRow.Confidence,
                    AIConfigurationID: null,
                },
                { ...c1, Synonyms: [] },
                { ...c2, Synonyms: [] },
                cfgStrongId,
            ).Skip,
        ).toBe(false);

        // Edit judge-visible Description on c2 -> Run 3 re-judges ONLY (c1, c2) and updates in place!
        c2.Description = 'Amended policy description for c2 requiring re-evaluation.';
        const run3 = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).toHaveBeenCalledTimes(1);
        expect(run3.CandidatePairsConsidered).toBe(1);
        expect(run3.SkippedUnchangedVerdictPairs).toBe(1);
        expect(run3.NewVerdictsPersistedCount).toBe(0);
        expect(run3.UpdatedVerdictsCount).toBe(1);
        expect(store.verdictsById.size).toBe(2);

        // Run 4 again on unchanged state -> ZERO judge calls again!
        judgeSpy.mockClear();
        const run4 = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).not.toHaveBeenCalled();
        expect(run4.SkippedUnchangedVerdictPairs).toBe(2);

        // Finding 1342 end-to-end: switching from Draft AIConfigurationID to Strong AIConfigurationID re-evaluates and updates AIConfigurationID in place; then re-sweep skips again with 0 calls!
        const run5Draft = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            AIConfigurationID: cfgDraftId,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(run5Draft.CandidatePairsEvaluated).toBe(2);
        expect(run5Draft.UpdatedVerdictsCount).toBe(2);
        expect(Array.from(store.verdictsById.values()).every((v) => UUIDsEqual(v.AIConfigurationID, cfgDraftId))).toBe(true);

        judgeSpy.mockClear();
        const run6Strong = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            AIConfigurationID: cfgStrongId,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).toHaveBeenCalledTimes(2);
        expect(run6Strong.CandidatePairsEvaluated).toBe(2);
        expect(run6Strong.UpdatedVerdictsCount).toBe(2);
        expect(Array.from(store.verdictsById.values()).every((v) => UUIDsEqual(v.AIConfigurationID, cfgStrongId))).toBe(true);

        judgeSpy.mockClear();
        const run7StrongZero = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            AIConfigurationID: cfgStrongId,
            ContextUser: testUser,
            Provider: store.provider,
            NeighborFinder: finder,
            Judge: { JudgePair: judgeSpy },
        });
        expect(judgeSpy).not.toHaveBeenCalled();
        expect(run7StrongZero.SkippedUnchangedVerdictPairs).toBe(2);

        // Finding 1347: concurrent insert conflict (SQL Server 2627 return-false & PG 23505 throw) retries via RunView + Save() update in place!
        const winnerIdSql = 'EE000000-0000-4000-8000-000000000991';
        const c1Summary: CanonContradictionConceptSummary = { ...c1, Synonyms: [] };
        const c2Summary: CanonContradictionConceptSummary = { ...c2, Synonyms: [] };
        const sqlRaceStore = createSlice6VerdictMockProvider({
            concepts: [c1, c2],
            simulateInsertConflictOnNewSave: () => ({
                mode: 'return-false',
                message: 'Violation of UNIQUE KEY constraint UQ_GraphContradictionSweepVerdict_Pair (2627).',
                seedWinner: {
                    ID: winnerIdSql,
                    GraphID: GRAPH_ID,
                    ConceptAID: c1.ID,
                    ConceptBID: c2.ID,
                    ConceptAFingerprint: '0'.repeat(64),
                    ConceptBFingerprint: '0'.repeat(64),
                    Verdict: 'Unrelated',
                    Confidence: 0.4,
                    AIConfigurationID: cfgDraftId,
                    PromptRunID: null,
                    LastEvaluatedAt: new Date('2026-12-01T00:00:00Z'),
                },
            }),
        });
        const sqlUpsert = await UpsertContradictionSweepVerdict({
            GraphID: GRAPH_ID,
            ConceptA: c1Summary,
            ConceptB: c2Summary,
            Verdict: { Verdict: 'consistent', Confidence: 0.96, Reason: 'Retried after race.' },
            AIConfigurationID: cfgStrongId,
            PromptRunID: promptRunA,
            ExistingVerdictID: null,
            ContextUser: testUser,
            Provider: sqlRaceStore.provider,
        });
        expect(sqlUpsert).toEqual({ VerdictID: winnerIdSql, Action: 'updated' });
        expect(sqlRaceStore.verdictsById.get(NormalizeUUID(winnerIdSql))?.Confidence).toBe(0.96);
        expect(sqlRaceStore.verdictsById.get(NormalizeUUID(winnerIdSql))?.AIConfigurationID).toBe(cfgStrongId);

        const winnerIdPg = 'EE000000-0000-4000-8000-000000000992';
        const pgRaceStore = createSlice6VerdictMockProvider({
            concepts: [c1, c2],
            simulateInsertConflictOnNewSave: () => ({
                mode: 'throw',
                message: 'duplicate key value violates unique constraint "uq_graphcontradictionsweepverdict_pair" (23505)',
                seedWinner: {
                    ID: winnerIdPg,
                    GraphID: GRAPH_ID,
                    ConceptAID: c1.ID,
                    ConceptBID: c2.ID,
                    ConceptAFingerprint: '1'.repeat(64),
                    ConceptBFingerprint: '1'.repeat(64),
                    Verdict: 'Consistent',
                    Confidence: 0.5,
                    AIConfigurationID: null,
                    PromptRunID: null,
                    LastEvaluatedAt: new Date('2026-12-01T00:00:00Z'),
                },
            }),
        });
        const pgUpsert = await UpsertContradictionSweepVerdict({
            GraphID: GRAPH_ID,
            ConceptA: c1Summary,
            ConceptB: c2Summary,
            Verdict: { Verdict: 'unrelated', Confidence: 0.88, Reason: 'PG retried after 23505 race.' },
            AIConfigurationID: cfgStrongId,
            PromptRunID: promptRunB,
            ExistingVerdictID: null,
            ContextUser: testUser,
            Provider: pgRaceStore.provider,
        });
        expect(pgUpsert).toEqual({ VerdictID: winnerIdPg, Action: 'updated' });
        expect(pgRaceStore.verdictsById.get(NormalizeUUID(winnerIdPg))?.Verdict).toBe('Unrelated');
        expect(pgRaceStore.verdictsById.get(NormalizeUUID(winnerIdPg))?.AIConfigurationID).toBe(cfgStrongId);
    });

    it('Q5 + Finding 1253: reports partial coverage cleanly and captures StoppingDiagnostic on CostCap, UnknownCost, Aborted, and VectorQueryError', async () => {
        // 1. Pre-call CostCap after pair 1 consumes budget -> partial coverage (1/2 = 0.5) & StoppingDiagnostic points at pair 2!
        const c1 = makeConcept(201);
        const c2 = makeConcept(202);
        const c3 = makeConcept(203);
        const capStore = createSlice6VerdictMockProvider({ concepts: [c1, c2, c3] });
        const finderCap: ICanonContradictionNeighborFinder = {
            FindNearestNeighbors: async (q) =>
                UUIDsEqual(q.Concept.ID, c1.ID)
                    ? [
                          { ConceptID: c2.ID, Similarity: 0.92 },
                          { ConceptID: c3.ID, Similarity: 0.85 },
                      ]
                    : [],
        };
        const capRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: capStore.provider,
            MaxCostUSD: 0.005,
            NeighborFinder: finderCap,
            Judge: {
                JudgePair: async () => ({
                    RawPayload: { verdict: 'consistent', confidence: 0.9, reason: 'Aligned.' },
                    CostUSD: 0.006, // Allowed because checked BEFORE each call; stops before pair 2!
                    PromptRunID: 'pr-cap-1',
                    ModelID: MODEL_ID,
                }),
            },
        });
        expect(capRes.StopReason).toBe('CostCap');
        expect(capRes.TotalOverlappingNeighborPairs).toBe(2);
        expect(capRes.CoveredNeighborPairsCount).toBe(1);
        expect(capRes.CoveredNeighborPairKeys).toHaveLength(1);
        expect(capRes.EvaluatedPairKeys).toHaveLength(1);
        expect(capRes.UncoveredNeighborPairsCount).toBe(1);
        expect(capRes.NeighborPairCoverageRatio).toBe(0.5);
        expect(capRes.StoppingDiagnostic).not.toBeNull();
        expect(capRes.StoppingDiagnostic?.Stage).toBe('budget');
        expect(capRes.StoppingDiagnostic?.ConceptAID).toBe(c1.ID);
        expect(capRes.StoppingDiagnostic?.ConceptBID).toBe(c3.ID);
        expect(capRes.StoppingDiagnostic?.PromptRunID).toBeNull();
        expect(capRes.StoppingDiagnostic?.Error).toMatch(/MaxCostUSD/i);

        // 1b. Final-pair overshoot with ZERO pairs remaining must complete cleanly without CostCap (Finding 1254)
        const finalCapStore = createSlice6VerdictMockProvider({ concepts: [c1, c2] });
        const finalCapRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: finalCapStore.provider,
            MaxCostUSD: 0.005,
            NeighborFinder: {
                FindNearestNeighbors: async (q) => (UUIDsEqual(q.Concept.ID, c1.ID) ? [{ ConceptID: c2.ID, Similarity: 0.92 }] : []),
            },
            Judge: {
                JudgePair: async () => ({
                    RawPayload: { verdict: 'consistent', confidence: 0.9, reason: 'Aligned.' },
                    CostUSD: 0.006,
                    PromptRunID: 'pr-cap-final',
                    ModelID: MODEL_ID,
                }),
            },
        });
        expect(finalCapRes.StopReason).toBe('Completed');
        expect(finalCapRes.StoppedByCostCap).toBe(false);
        expect(finalCapRes.StoppingDiagnostic).toBeNull();
        expect(finalCapRes.CoveredNeighborPairsCount).toBe(1);

        // 2. UnknownCost thrown via TransientGraphModelExtractionError preserves PromptRunID, pair identity, and error!
        const unkStore = createSlice6VerdictMockProvider({ concepts: [c1, c2] });
        const unkRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: unkStore.provider,
            NeighborFinder: { FindNearestNeighbors: async (q) => (UUIDsEqual(q.Concept.ID, c1.ID) ? [{ ConceptID: c2.ID, Similarity: 0.9 }] : []) },
            Judge: {
                JudgePair: async () => {
                    throw new TransientGraphModelExtractionError('Provider HTTP 502 after remote invocation', {
                        CostUSD: null,
                        PromptRunID: 'pr-unk-1253',
                    });
                },
            },
        });
        expect(unkRes.StopReason).toBe('UnknownCost');
        expect(unkRes.StoppingDiagnostic).toEqual<CanonContradictionStoppingDiagnostic>({
            ConceptAID: c1.ID,
            ConceptAName: c1.Name,
            ConceptBID: c2.ID,
            ConceptBName: c2.Name,
            Stage: 'judge',
            PromptRunID: 'pr-unk-1253',
            Error: 'Provider HTTP 502 after remote invocation',
        });
        const unkAudit = JSON.parse(String(unkStore.savedAuditLogs[0]?.Details ?? '{}')) as Record<string, unknown>;
        expect(unkAudit['stoppingDiagnostic']).toEqual(unkRes.StoppingDiagnostic);

        // 3. Aborted signal mid-judge records pair + 'judge' stage + Error
        const ac = new AbortController();
        ac.abort();
        const abortStore = createSlice6VerdictMockProvider({ concepts: [c1, c2] });
        const abortRes = await RunCanonContradictionSweep({
            GraphID: GRAPH_ID,
            ContextUser: testUser,
            Provider: abortStore.provider,
            Signal: ac.signal,
            NeighborFinder: { FindNearestNeighbors: async () => [] },
            Judge: { JudgePair: vi.fn() },
        });
        expect(abortRes.StopReason).toBe('Aborted');
        expect(abortRes.StoppingDiagnostic?.Stage).toBe('vector');
        expect(abortRes.StoppingDiagnostic?.ConceptAID).toBe(c1.ID);
        expect(abortRes.StoppingDiagnostic?.Error).toMatch(/aborted/i);

        // 4. VectorQueryError writes StoppingDiagnostic into MJ: Audit Logs before rethrowing
        const vecStore = createSlice6VerdictMockProvider({ concepts: [c1, c2] });
        await expect(
            RunCanonContradictionSweep({
                GraphID: GRAPH_ID,
                ContextUser: testUser,
                Provider: vecStore.provider,
                NeighborFinder: {
                    FindNearestNeighbors: async () => {
                        throw new Error('Vector index disconnected');
                    },
                },
                Judge: { JudgePair: vi.fn() },
            }),
        ).rejects.toThrow(/Vector index disconnected/);
        const vecAudit = JSON.parse(String(vecStore.savedAuditLogs[0]?.Details ?? '{}')) as Record<string, unknown>;
        expect(vecAudit['stopReason']).toBe('VectorQueryError');
        expect(vecAudit['stoppingDiagnostic']).toEqual<CanonContradictionStoppingDiagnostic>({
            ConceptAID: c1.ID,
            ConceptAName: c1.Name,
            ConceptBID: null,
            ConceptBName: null,
            Stage: 'vector',
            PromptRunID: null,
            Error: 'Vector index disconnected',
        });
    });

    it('Finding 1253: enforces unkeyed failover cost policy (zero only on pure pre-call NoCredentials; UnknownCost after any remote attempt or token usage) and captures onPromptRunCreated', async () => {
        expect(FAILOVER_UNKEYED_VENDOR_COST_POLICY).toBe('FailClosedAfterRemoteCall_ZeroOnlyOnPurePreCallNoCredentials');

        // 1. Pure pre-call NoCredentials (zero tokens, only NoCredentials failover errors) -> known $0!
        expect(
            ResolveJudgeRunCostUSD({
                success: false,
                errorMessage: 'No API credentials configured for AnthropicLLM',
                chatResult: { success: false, errorInfo: { errorType: 'NoCredentials', severity: 'Transient', canRetry: false } } as never,
                promptRun: {
                    ID: 'pr-nocred',
                    TotalCost: null,
                    TokensUsed: 0,
                    TokensPrompt: 0,
                    TokensCompletion: 0,
                    FailoverErrors: JSON.stringify([{ provider: 'AnthropicLLM', errorType: 'NoCredentials' }]),
                } as never,
            }),
        ).toBe(0);

        // 2. Keyed vendor failed remotely (RateLimit), then failover skipped unkeyed vendor -> fail closed as null (UnknownCost)!
        expect(
            ResolveJudgeRunCostUSD({
                success: false,
                errorMessage: 'All failover candidates failed',
                chatResult: { success: false, errorInfo: { errorType: 'NoCredentials', severity: 'Transient', canRetry: false } } as never,
                promptRun: {
                    ID: 'pr-failover-mixed',
                    TotalCost: null,
                    TokensUsed: 0,
                    TokensPrompt: 0,
                    TokensCompletion: 0,
                    FailoverErrors: JSON.stringify([
                        { provider: 'Google', errorType: 'RateLimit' },
                        { provider: 'AnthropicLLM', errorType: 'NoCredentials' },
                    ]),
                } as never,
            }),
        ).toBeNull();

        // 3. Non-zero tokens with missing cost -> null (UnknownCost) even on NoCredentials
        expect(
            ResolveJudgeRunCostUSD({
                success: false,
                errorMessage: 'No API credentials configured',
                chatResult: { success: false, errorInfo: { errorType: 'NoCredentials', severity: 'Transient', canRetry: false } } as never,
                promptRun: {
                    ID: 'pr-tokens',
                    TotalCost: null,
                    TokensUsed: 42,
                    TokensPrompt: 42,
                    TokensCompletion: 0,
                } as never,
            }),
        ).toBeNull();

        // 4. ManagedPromptCanonContradictionJudge propagates onPromptRunCreated even when ExecutePrompt throws!
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            { ID: 'p1', Name: 'Graph Contradiction Detection', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
        ]);
        vi.spyOn(AIEngine.Instance, 'Configurations', 'get').mockReturnValue([]);

        class ThrowingWithPromptRunJudge extends ManagedPromptCanonContradictionJudge {
            protected override CreatePromptRunner(): AIPromptRunner {
                return {
                    ExecutePrompt: async (p: { onPromptRunCreated?: (id: string) => void }) => {
                        p.onPromptRunCreated?.('pr-thrown-before-return');
                        throw new Error('Socket hangup');
                    },
                } as unknown as AIPromptRunner;
            }
        }

        const cA: CanonContradictionConceptSummary = { ...makeConcept(301), Synonyms: [] };
        const cB: CanonContradictionConceptSummary = { ...makeConcept(302), Synonyms: [] };
        try {
            await new ThrowingWithPromptRunJudge().JudgePair({
                GraphID: GRAPH_ID,
                ConceptA: cA,
                ConceptB: cB,
                Similarity: 0.77,
                ContextUser: testUser,
                Provider: {} as IMetadataProvider,
            });
            expect.unreachable('Expected JudgePair to throw TransientGraphModelExtractionError');
        } catch (err: unknown) {
            expect(err).toBeInstanceOf(TransientGraphModelExtractionError);
            expect((err as TransientGraphModelExtractionError).PromptRunID).toBe('pr-thrown-before-return');
        }
    });
});
