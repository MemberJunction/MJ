import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    FormatVisibilityNodeKey,
    ResolveVisibility,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
    type VisibilityDecision,
} from '@memberjunction/core';
import { GraphEngine, RecordCanonProposal } from '@memberjunction/core-entities';
import {
    BuildUsageMeasuresProblemKey,
    CanonUsageMeasuresProposer,
    ComputeUsageMeasuresClaimHash,
} from '../graph/CanonUsageMeasuresProposer.js';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        ResolveVisibility: vi.fn(),
        RunView: {
            ...actual.RunView,
            FromMetadataProvider: vi.fn(),
        },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        RecordCanonProposal: vi.fn(),
    };
});

const GRAPH_ID = '11111111-1111-1111-1111-111111111111';
const QUERY_ID = '22222222-2222-2222-2222-222222222222';
const CONCEPT_ID = '33333333-3333-3333-3333-333333333333';
const TARGET_ENTITY_ID = '44444444-4444-4444-4444-444444444444';
const MEASURES_EDGE_TYPE_ID = '55555555-5555-5555-5555-555555555555';

const user = { ID: 'user-1', Name: 'Analyst' } as UserInfo;
const entityIds: Record<string, string> = {
    'MJ: Queries': 'ent-queries',
    'MJ: Graph Concepts': 'ent-concepts',
    'MJ: Entities': 'ent-entities',
};

describe('CanonUsageMeasuresProposer (Wave 6 / Slice 6.4 / Follow-up Slice 2)', () => {
    let savedEdges: Array<Record<string, unknown>>;

    beforeEach(() => {
        vi.clearAllMocks();
        savedEdges = [];
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockResolvedValue(true);
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(user);
        vi.mocked(ResolveVisibility).mockImplementation(async (refs, _principals, opts) => {
            const map = new Map<string, VisibilityDecision>();
            for (const r of refs) {
                map.set(FormatVisibilityNodeKey({ EntityName: r.EntityName, RecordID: r.RecordID }, opts?.Provider), {
                    EntityName: r.EntityName,
                    RecordID: r.RecordID,
                    Outcome: 'Allowed',
                    Reason: 'Allowed',
                } as VisibilityDecision);
            }
            return map;
        });
    });

    function createProvider(): IMetadataProvider {
        const prov = {
            EntityByName: (name: string) => (entityIds[name] ? { ID: entityIds[name], Name: name } : undefined),
            RunView: (...args: Parameters<RunView['RunView']>) => RunView.FromMetadataProvider(prov).RunView(...args),
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Graph Edges') {
                    const edgeObj: Record<string, unknown> = {
                        ID: `edge-${savedEdges.length + 1}`,
                        NewRecord: vi.fn(),
                        Save: vi.fn().mockImplementation(async () => {
                            savedEdges.push({ ...edgeObj });
                            return true;
                        }),
                    };
                    return edgeObj;
                }
                throw new Error(`Unexpected GetEntityObject(${entityName})`);
            }),
        } as unknown as IMetadataProvider;
        return prov;
    }

    it('enforces per-graph Use permission when writing Proposed Measures edges (refuses Read-only caller)', async () => {
        vi.spyOn(GraphEngine.Instance, 'CanUserUseGraph').mockResolvedValue(false);
        const provider = createProvider();
        const proposer = new CanonUsageMeasuresProposer();

        await expect(
            proposer.ProposeMeasuresEdges({ GraphID: GRAPH_ID, DryRun: false }, user, provider),
        ).rejects.toThrow(/lacks Use permission/i);
    });

    it('fails the run when an Audit Logs or Graph Concepts RunView returns Success=false', async () => {
        const provider = createProvider();
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: false, ErrorMessage: 'simulated audit log read error', Results: [] }),
        } as unknown as RunView);

        const proposer = new CanonUsageMeasuresProposer();
        await expect(
            proposer.ProposeMeasuresEdges({ GraphID: GRAPH_ID, IncludeAuditLogRuns: true }, user, provider),
        ).rejects.toThrow(/simulated audit log read error/);
    });

    it('produces EXACTLY ONE Measures proposal using paged reads when a query runs 10 times (Slice 6.4 Done when)', async () => {
        const provider = createProvider();
        let existingProposals: Array<{ ID: string }> = [];
        const capturedParams: RunViewParams[] = [];

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                capturedParams.push(params);
                if (params.EntityName === 'MJ: Audit Logs') {
                    // 7 real-shape 'Run Query' audit rows (null EntityID + RecordID/Details.QueryID)
                    return {
                        Success: true,
                        Results: Array.from({ length: 7 }, (_, i) => ({
                            ID: `audit-${i}`,
                            UserID: i % 2 === 0 ? 'u-a' : 'u-b',
                            EntityID: null,
                            RecordID: QUERY_ID,
                            AuditLogType: 'Run Query',
                            Details: JSON.stringify({ QueryID: QUERY_ID }),
                            __mj_CreatedAt: new Date(2026, 11, 1 + i),
                        })),
                    };
                }
                if (params.EntityName === 'MJ: Queries') {
                    return {
                        Success: true,
                        Results: [{ ID: QUERY_ID, Name: 'Monthly MRR Summary', Description: 'Sums MRR', Status: 'Pending' }],
                    };
                }
                if (params.EntityName === 'MJ: Query Entities') {
                    return { Success: true, Results: [{ ID: 'qe-1', QueryID: QUERY_ID, EntityID: TARGET_ENTITY_ID }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Name: 'Monthly Recurring Revenue', Status: 'Approved' }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'edge-describes',
                                GraphID: GRAPH_ID,
                                EdgeType: 'Describes',
                                SourceEntityID: 'ent-entities',
                                SourceRecordID: TARGET_ENTITY_ID,
                                TargetEntityID: 'ent-concepts',
                                TargetRecordID: CONCEPT_ID,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return { Success: true, Results: [{ ID: MEASURES_EDGE_TYPE_ID, Name: 'Measures' }] };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    return { Success: true, Results: existingProposals };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        vi.mocked(RecordCanonProposal).mockImplementation(async () => {
            existingProposals = [{ ID: 'prop-measures-1' }];
            return {
                Proposal: {} as never,
                ProposalID: 'prop-measures-1',
                SourceIDs: ['src-1', 'src-2'],
                ApprovalRequestID: 'req-measures-1',
                ClaimHash: await ComputeUsageMeasuresClaimHash(GRAPH_ID, QUERY_ID, CONCEPT_ID),
            };
        });

        const proposer = new CanonUsageMeasuresProposer();

        const firstRun = await proposer.ProposeMeasuresEdges(
            {
                GraphID: GRAPH_ID,
                MinRunCount: 3,
                IncludeApprovedQueries: false,
                ObservedQueryRuns: [
                    { QueryID: QUERY_ID, UserID: 'u-c' },
                    { QueryID: QUERY_ID, UserID: 'u-a' },
                    { QueryID: QUERY_ID, UserID: 'u-b' },
                ],
            },
            user,
            provider,
        );

        expect(capturedParams.every((p) => p.IgnoreMaxRows !== true)).toBe(true);
        const pages = capturedParams.filter(p => p.OrderBy === 'ID ASC' && p.MaxRows);
        expect(pages.length).toBeGreaterThan(0);
        expect(pages.every(p => p.SkipTotalRowCount === true)).toBe(true);
        expect(firstRun.EvaluatedPairs).toBe(1);
        expect(firstRun.CreatedProposals).toBe(1);
        expect(firstRun.Outcomes[0].RunCount).toBe(10);
        expect(firstRun.Outcomes[0].DistinctUserCount).toBe(3);
        expect(savedEdges).toHaveLength(1);
        expect(savedEdges[0].SourceEntityID).toBe('ent-queries');
        expect(savedEdges[0].SourceRecordID).toBe(QUERY_ID);
        expect(savedEdges[0].TargetEntityID).toBe('ent-concepts');
        expect(savedEdges[0].TargetRecordID).toBe(CONCEPT_ID);
        expect(savedEdges[0].Status).toBe('Proposed');

        expect(RecordCanonProposal).toHaveBeenCalledTimes(1);
        const recordedInput = vi.mocked(RecordCanonProposal).mock.calls[0][0];
        expect(recordedInput.ProposalType).toBe('Create Graph Edge');
        expect(recordedInput.SamplerStrategy).toBe('Usage Retrospective');
        expect(recordedInput.ProblemKey).toBe(BuildUsageMeasuresProblemKey(GRAPH_ID, QUERY_ID, CONCEPT_ID));

        const secondRun = await proposer.ProposeMeasuresEdges(
            {
                GraphID: GRAPH_ID,
                MinRunCount: 3,
                IncludeApprovedQueries: false,
                ObservedQueryRuns: [{ QueryID: QUERY_ID, UserID: 'u-d' }],
            },
            user,
            provider,
        );

        expect(secondRun.CreatedProposals).toBe(0);
        expect(secondRun.SkippedExistingProposals).toBe(1);
        expect(RecordCanonProposal).toHaveBeenCalledTimes(1);
    });

    it('includes Approved queries (e.g. Skip approved queries) even with zero audit-log runs on DryRun', async () => {
        const provider = createProvider();

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Queries') {
                    return {
                        Success: true,
                        Results: [{ ID: QUERY_ID, Name: 'Skip Approved Revenue Query', Description: null, Status: 'Approved' }],
                    };
                }
                if (params.EntityName === 'MJ: Query Entities') {
                    return { Success: true, Results: [{ ID: 'qe-1', QueryID: QUERY_ID, EntityID: TARGET_ENTITY_ID }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Name: 'Revenue', Status: 'Approved' }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'edge-1',
                                GraphID: GRAPH_ID,
                                EdgeType: 'Describes',
                                SourceEntityID: 'ent-entities',
                                SourceRecordID: TARGET_ENTITY_ID,
                                TargetEntityID: 'ent-concepts',
                                TargetRecordID: CONCEPT_ID,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return { Success: true, Results: [{ ID: MEASURES_EDGE_TYPE_ID, Name: 'Measures' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposer = new CanonUsageMeasuresProposer();
        const dryRes = await proposer.ProposeMeasuresEdges(
            {
                GraphID: GRAPH_ID,
                IncludeAuditLogRuns: false,
                IncludeApprovedQueries: true,
                DryRun: true,
            },
            user,
            provider,
        );

        expect(dryRes.EvaluatedPairs).toBe(1);
        expect(dryRes.Outcomes[0].SourceKind).toBe('ApprovedQuery');
        expect(dryRes.Outcomes[0].Status).toBe('DryRun');
        expect(savedEdges).toHaveLength(0);
    });

    it('ADV-3: does not re-propose or throw when a Measures pair was previously Rejected and run count changes', async () => {
        const provider = createProvider();

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Queries') {
                    return {
                        Success: true,
                        Results: [{ ID: QUERY_ID, Name: 'Monthly Revenue', Description: null, Status: 'Pending' }],
                    };
                }
                if (params.EntityName === 'MJ: Query Entities') {
                    return { Success: true, Results: [{ ID: 'qe-1', QueryID: QUERY_ID, EntityID: TARGET_ENTITY_ID }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Name: 'Revenue', Status: 'Approved' }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'edge-1',
                                GraphID: GRAPH_ID,
                                EdgeType: 'Describes',
                                SourceEntityID: 'ent-entities',
                                SourceRecordID: TARGET_ENTITY_ID,
                                TargetEntityID: 'ent-concepts',
                                TargetRecordID: CONCEPT_ID,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return { Success: true, Results: [{ ID: MEASURES_EDGE_TYPE_ID, Name: 'Measures' }] };
                }
                if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                    if (params.ExtraFilter?.includes("'Rejected'")) {
                        return { Success: true, Results: [{ ID: 'rejected-measures-prop' }] };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposer = new CanonUsageMeasuresProposer();
        const result = await proposer.ProposeMeasuresEdges(
            {
                GraphID: GRAPH_ID,
                MinRunCount: 2,
                IncludeAuditLogRuns: false,
                IncludeApprovedQueries: false,
                ObservedQueryRuns: [
                    { QueryID: QUERY_ID, UserID: 'u1' },
                    { QueryID: QUERY_ID, UserID: 'u2' },
                    { QueryID: QUERY_ID, UserID: 'u3' },
                    { QueryID: QUERY_ID, UserID: 'u4' },
                ],
            },
            user,
            provider,
        );

        expect(result.CreatedProposals).toBe(0);
        expect(result.SkippedExistingProposals).toBe(1);
        expect(result.Outcomes[0].Status).toBe('SkippedExistingProposal');
        expect(RecordCanonProposal).not.toHaveBeenCalled();
    });

    it('ignores non-Run-Query audit rows (e.g. Record Cloned) even when EntityID targets MJ: Queries', async () => {
        const provider = createProvider();
        const auditFilters: string[] = [];

        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Audit Logs') {
                    auditFilters.push(params.ExtraFilter ?? '');
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'aud-clone-1',
                                UserID: 'u-1',
                                EntityID: 'ent-queries',
                                RecordID: QUERY_ID,
                                AuditLogType: 'Record Cloned',
                                Details: JSON.stringify({ queryId: QUERY_ID }),
                                __mj_CreatedAt: new Date().toISOString(),
                            },
                            {
                                ID: 'aud-clone-2',
                                UserID: 'u-2',
                                EntityID: 'ent-queries',
                                RecordID: QUERY_ID,
                                AuditLogType: 'Record Cloned',
                                Details: JSON.stringify({ queryId: QUERY_ID }),
                                __mj_CreatedAt: new Date().toISOString(),
                            },
                            {
                                ID: 'aud-run-1',
                                UserID: 'u-3',
                                EntityID: 'ent-queries',
                                RecordID: QUERY_ID,
                                AuditLogType: 'Run Query',
                                Details: null,
                                __mj_CreatedAt: new Date().toISOString(),
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Queries') {
                    return {
                        Success: true,
                        Results: [{ ID: QUERY_ID, Name: 'Monthly Revenue', Description: null, Status: 'Pending' }],
                    };
                }
                if (params.EntityName === 'MJ: Query Entities') {
                    return { Success: true, Results: [{ ID: 'qe-1', QueryID: QUERY_ID, EntityID: TARGET_ENTITY_ID }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Name: 'Revenue', Status: 'Approved' }],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'edge-1',
                                GraphID: GRAPH_ID,
                                EdgeType: 'Describes',
                                SourceEntityID: 'ent-entities',
                                SourceRecordID: TARGET_ENTITY_ID,
                                TargetEntityID: 'ent-concepts',
                                TargetRecordID: CONCEPT_ID,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return { Success: true, Results: [{ ID: MEASURES_EDGE_TYPE_ID, Name: 'Measures' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as RunView);

        const proposer = new CanonUsageMeasuresProposer();
        const res = await proposer.ProposeMeasuresEdges(
            {
                GraphID: GRAPH_ID,
                MinRunCount: 2,
                IncludeAuditLogRuns: true,
                IncludeApprovedQueries: false,
                DryRun: true,
            },
            user,
            provider,
        );

        expect(auditFilters[0]).toContain("[AuditLogType] = 'Run Query' AND ([EntityID] = 'ent-queries' OR [EntityID] IS NULL)");
        // Only 1 genuine 'Run Query' row (below MinRunCount=2), so the 2 'Record Cloned' rows must NOT push it over threshold!
        expect(res.EvaluatedPairs).toBe(0);
        expect(res.CreatedProposals).toBe(0);
    });
});
