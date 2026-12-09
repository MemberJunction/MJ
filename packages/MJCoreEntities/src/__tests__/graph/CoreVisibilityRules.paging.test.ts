import { describe, it, expect, vi } from 'vitest';
import {
    EntityInfo,
    FormatVisibilityNodeKey,
    IMetadataProvider,
    ResolveVisibility,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    LoadCoreVisibilityRules,
    VISIBILITY_PROVENANCE_ROW_LIMIT_REASON,
} from '../../graph/policies/CoreVisibilityRules';
import { GraphEngine } from '../../graph/GraphEngine';

const ENT_CONCEPTS = '11111111-1111-4000-8000-000000000001';
const ENT_EDGES = '11111111-1111-4000-8000-000000000002';
const ENT_CHUNKS = '11111111-1111-4000-8000-000000000003';
const ENT_ITEMS = '11111111-1111-4000-8000-000000000004';
const GRAPH_ID = '22222222-2222-4000-8000-000000000001';
const CONCEPT_ID = '33333333-3333-4000-8000-000000000001';
const PUBLIC_CHUNK = '44444444-4444-4000-8000-000000000001';
const SECRET_CHUNK = '44444444-4444-4000-8000-000000000002';
const PUBLIC_ITEM = '55555555-5555-4000-8000-000000000001';

function makeUser(): UserInfo {
    return new UserInfo(undefined, {
        ID: '66666666-6666-4000-8000-000000000001',
        Name: 'Reader',
        Email: 'reader@example.com',
        Type: 'User',
        UserRoles: [{ UserID: '66666666-6666-4000-8000-000000000001', RoleID: 'r-ui', Role: 'UI' }],
    });
}

function makeEntity(id: string, name: string): EntityInfo {
    return {
        ID: id,
        Name: name,
        DisplayNameOrName: name,
        FirstPrimaryKey: { Name: 'ID' },
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [],
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        UserExemptFromRowLevelSecurity: () => true,
        GetEffectiveRowFilterWhereClause: () => '',
        GetDeniedReadFields: () => new Set<string>(),
        IsFieldReadableByUser: () => true,
    } as unknown as EntityInfo;
}

describe('CoreVisibilityRules keyset paging & D38 row ceiling (Finding 402)', () => {
    it('uses keyset AfterKey on ID so a delete between pages never skips a private SourcedFrom edge', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
            makeEntity(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEntity(ENT_ITEMS, 'MJ: Content Items'),
        ];

        // Build 5,001 SourcedFrom edges: 5,000 pointing to PUBLIC_CHUNK and the 5,001st pointing to SECRET_CHUNK.
        // Simulate deleting edge #0 right after page 1 is served: OFFSET/StartRow would skip edge #5,000
        // (the secret one!), whereas keyset AfterKey > 'edge-00004999' still returns edge #5,000!
        const allEdges: Array<{ ID: string; SourceRecordID: string; TargetEntityID: string; TargetRecordID: string }> = [];
        for (let i = 0; i < 5000; i++) {
            allEdges.push({
                ID: `edge-${String(i).padStart(8, '0')}`,
                SourceRecordID: CONCEPT_ID,
                TargetEntityID: ENT_CHUNKS,
                TargetRecordID: PUBLIC_CHUNK,
            });
        }
        allEdges.push({
            ID: 'edge-00005000',
            SourceRecordID: CONCEPT_ID,
            TargetEntityID: ENT_CHUNKS,
            TargetRecordID: SECRET_CHUNK,
        });

        let edgeCallCount = 0;
        const observedEdgeCalls: RunViewParams[] = [];

        const runView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                edgeCallCount++;
                observedEdgeCalls.push(params);
                let live = allEdges.slice();
                if (edgeCallCount === 2) {
                    // Simulate a concurrent delete of the first row between page 1 and page 2!
                    live = live.slice(1);
                }
                const afterId = params.AfterKey?.KeyValuePairs[0]?.Value;
                if (typeof afterId === 'string') {
                    live = live.filter((e) => e.ID > afterId);
                }
                const max = params.MaxRows ?? live.length;
                const page = live.slice(0, max);
                return { Success: true, Results: page, RowCount: page.length, TotalRowCount: page.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Content Item Chunks') {
                const f = String(params.ExtraFilter ?? '').toLowerCase();
                const rows = f.includes(PUBLIC_CHUNK.toLowerCase()) ? [{ ID: PUBLIC_CHUNK, ContentItemID: PUBLIC_ITEM }] : [];
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Content Items') {
                const f = String(params.ExtraFilter ?? '').toLowerCase();
                const rows = f.includes(PUBLIC_ITEM.toLowerCase()) ? [{ ID: PUBLIC_ITEM, ParentID: null, RootParentID: PUBLIC_ITEM, EntityRecordDocumentID: null }] : [];
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };

        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        const decisions = await ResolveVisibility(
            [{ EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: CONCEPT_ID }],
            user,
            { Provider: provider, Caller: 'CoreVisibilityRules.paging.test' },
        );
        const decision = Array.from(decisions.values())[0];

        // Because the secret 5,001st edge was NOT skipped, concept is Redacted (1 public + 1 secret), NOT Allowed!
        expect(decision.Outcome).toBe('Redacted');
        expect(observedEdgeCalls).toHaveLength(2);
        expect(observedEdgeCalls[0].StartRow).toBeUndefined();
        expect(observedEdgeCalls[0].OrderBy).toBe('[ID] ASC');
        expect(observedEdgeCalls[1].StartRow).toBeUndefined();
        expect(observedEdgeCalls[1].AfterKey?.KeyValuePairs[0]?.Value).toBe('edge-00004999');
    });

    it('surfaces the 100,000-row ceiling reason (D38) on VisibilityDecision when exceeded', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
        ];

        let pageNum = 0;
        const runView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_ID, GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                const offset = pageNum * 5000;
                pageNum++;
                const page = Array.from({ length: 5000 }, (_, i) => ({
                    ID: `edge-${String(offset + i).padStart(8, '0')}`,
                    SourceRecordID: CONCEPT_ID,
                    TargetEntityID: ENT_CHUNKS,
                    TargetRecordID: PUBLIC_CHUNK,
                }));
                return { Success: true, Results: page, RowCount: page.length, TotalRowCount: page.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };

        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        const decisions = await ResolveVisibility(
            [{ EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: CONCEPT_ID }],
            user,
            { Provider: provider, Caller: 'CoreVisibilityRules.paging.test' },
        );
        const decision = Array.from(decisions.values())[0];

        expect(decision.Outcome).toBe('Hidden');
        expect(decision.DecidingStep).toBe('Error');
        expect(decision.Reason).toBe(VISIBILITY_PROVENANCE_ROW_LIMIT_REASON);
    });

    it('allows Person-approved Provisional Canon concepts with no SourcedFrom edges ONLY for unbacked Taxonomy Imports (H5 / Q4) while keeping retracted-source or non-human zero-source concepts Hidden', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const sysUser = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'System',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;
        const ENT_GRAPHS = '33333333-3333-4333-8333-333333333331';
        const ENT_GRAPH_TYPES = '33333333-3333-4333-8333-333333333332';
        const ENT_PROPOSALS = '33333333-3333-4333-8333-333333333334';
        const ENT_PROPOSAL_SOURCES = '33333333-3333-4333-8333-333333333335';
        const GRAPH_TYPE_ID = '33333333-3333-4333-8333-333333333333';
        const CONCEPT_TAXONOMY_PROV = '44444444-4444-4444-8444-444444444401';
        const CONCEPT_POLICY_PROV = '44444444-4444-4444-8444-444444444402';
        const CONCEPT_UNAPPROVED = '44444444-4444-4444-8444-444444444403';
        const CONCEPT_RETRACTED_PROV = '44444444-4444-4444-8444-444444444404';
        const CONCEPT_SOURCED_TAXONOMY_PROV = '44444444-4444-4444-8444-444444444405';
        const PROP_UNBACKED_TAXONOMY = '55555555-5555-4555-8555-555555555501';
        const PROP_SOURCED_TAXONOMY = '55555555-5555-4555-8555-555555555502';
        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
            makeEntity(ENT_GRAPHS, 'MJ: Graphs'),
            makeEntity(ENT_GRAPH_TYPES, 'MJ: Graph Types'),
            makeEntity(ENT_PROPOSALS, 'MJ: AI Agent Learning Cycle Proposals'),
            makeEntity(ENT_PROPOSAL_SOURCES, 'MJ: AI Agent Learning Cycle Proposal Sources'),
        ];

        const countsByEntity = new Map<string, number>();
        let includeTaxonomyCandidate = true;
        const runView = async (params: RunViewParams, viewUser?: UserInfo): Promise<RunViewResult> => {
            countsByEntity.set(params.EntityName, (countsByEntity.get(params.EntityName) ?? 0) + 1);
            if (params.EntityName === 'MJ: Graph Concepts') {
                const baseRows = [
                    { ID: CONCEPT_POLICY_PROV, GraphID: GRAPH_ID, Status: 'Provisional', Origin: 'Inferred', ApprovalMode: 'AI Reviewer' },
                    { ID: CONCEPT_UNAPPROVED, GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                ];
                const taxonomyRows = includeTaxonomyCandidate
                    ? [
                          { ID: CONCEPT_TAXONOMY_PROV, GraphID: GRAPH_ID, Status: 'Provisional', Origin: 'Inferred', ApprovalMode: 'Person' },
                          { ID: CONCEPT_RETRACTED_PROV, GraphID: GRAPH_ID, Status: 'Provisional', Origin: 'Inferred', ApprovalMode: 'Person' },
                          { ID: CONCEPT_SOURCED_TAXONOMY_PROV, GraphID: GRAPH_ID, Status: 'Provisional', Origin: 'Inferred', ApprovalMode: 'Person' },
                      ]
                    : [];
                const rows = baseRows.concat(taxonomyRows);
                return {
                    Success: true,
                    Results: rows,
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graphs') {
                return {
                    Success: true,
                    Results: [{ ID: GRAPH_ID, Status: 'Active', GraphTypeID: GRAPH_TYPE_ID, PublishNonHumanApprovals: false }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Types') {
                return {
                    Success: true,
                    Results: [{ ID: GRAPH_TYPE_ID, IsCanon: true }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposals') {
                expect(viewUser?.ID).toBe(sysUser.ID);
                return {
                    Success: true,
                    Results: [
                        { ID: PROP_UNBACKED_TAXONOMY, AppliedGraphConceptID: CONCEPT_TAXONOMY_PROV },
                        { ID: PROP_SOURCED_TAXONOMY, AppliedGraphConceptID: CONCEPT_SOURCED_TAXONOMY_PROV },
                    ],
                    RowCount: 2,
                    TotalRowCount: 2,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: AI Agent Learning Cycle Proposal Sources') {
                expect(viewUser?.ID).toBe(sysUser.ID);
                return {
                    Success: true,
                    Results: [{ ID: 'ps-backed', ProposalID: PROP_SOURCED_TAXONOMY }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };

        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[], viewUser?: UserInfo) => Promise.all(ps.map((p) => runView(p, viewUser))),
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            // 1. Common path without zero-source Person Provisional Inferred candidates: ZERO ledger/source/graph queries!
            includeTaxonomyCandidate = false;
            const commonRefs = [CONCEPT_POLICY_PROV, CONCEPT_UNAPPROVED].map((id) => ({
                EntityName: 'MJ: Graph Concepts',
                EntityID: ENT_CONCEPTS,
                RecordID: id,
            }));
            const commonDecisions = await ResolveVisibility(commonRefs, user, {
                Provider: provider,
                Caller: 'CoreVisibilityRules.common-path-cost.test',
            });
            expect(commonDecisions.get(FormatVisibilityNodeKey(commonRefs[0], provider))?.Outcome).toBe('Hidden');
            expect(commonDecisions.get(FormatVisibilityNodeKey(commonRefs[1], provider))?.Outcome).toBe('Hidden');
            expect(countsByEntity.get('MJ: Graphs') ?? 0).toBe(0);
            expect(countsByEntity.get('MJ: AI Agent Learning Cycle Proposals') ?? 0).toBe(0);
            expect(countsByEntity.get('MJ: AI Agent Learning Cycle Proposal Sources') ?? 0).toBe(0);

            // 2. Candidate path with zero-source Person Provisional Inferred concepts: +2 batched ledger/source queries!
            countsByEntity.clear();
            includeTaxonomyCandidate = true;
            const refs = [
                CONCEPT_TAXONOMY_PROV,
                CONCEPT_POLICY_PROV,
                CONCEPT_UNAPPROVED,
                CONCEPT_RETRACTED_PROV,
                CONCEPT_SOURCED_TAXONOMY_PROV,
            ].map((id) => ({
                EntityName: 'MJ: Graph Concepts',
                EntityID: ENT_CONCEPTS,
                RecordID: id,
            }));
            const decisions = await ResolveVisibility(refs, user, {
                Provider: provider,
                Caller: 'CoreVisibilityRules.provisional-person.test',
            });
            expect(decisions.get(FormatVisibilityNodeKey(refs[0], provider))?.Outcome).toBe('Allowed');
            expect(decisions.get(FormatVisibilityNodeKey(refs[1], provider))?.Outcome).toBe('Hidden');
            expect(decisions.get(FormatVisibilityNodeKey(refs[2], provider))?.Outcome).toBe('Hidden');
            expect(decisions.get(FormatVisibilityNodeKey(refs[3], provider))?.Outcome).toBe('Hidden');
            expect(decisions.get(FormatVisibilityNodeKey(refs[4], provider))?.Outcome).toBe('Hidden');
            expect(countsByEntity.get('MJ: AI Agent Learning Cycle Proposals') ?? 0).toBe(1);
            expect(countsByEntity.get('MJ: AI Agent Learning Cycle Proposal Sources') ?? 0).toBe(1);
        } finally {
            sysSpy.mockRestore();
        }
    });

    it('logs an error and keeps Person-approved zero-source Provisional concepts Hidden when system user cannot be resolved (Should-fix #4)', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const ENT_GRAPHS = '33333333-3333-4333-8333-333333333331';
        const ENT_GRAPH_TYPES = '33333333-3333-4333-8333-333333333332';
        const ENT_PROPOSALS = '33333333-3333-4333-8333-333333333334';
        const ENT_PROPOSAL_SOURCES = '33333333-3333-4333-8333-333333333335';
        const GRAPH_TYPE_ID = '33333333-3333-4333-8333-333333333333';
        const CONCEPT_TAXONOMY_PROV = '44444444-4444-4444-8444-444444444401';
        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
            makeEntity(ENT_GRAPHS, 'MJ: Graphs'),
            makeEntity(ENT_GRAPH_TYPES, 'MJ: Graph Types'),
            makeEntity(ENT_PROPOSALS, 'MJ: AI Agent Learning Cycle Proposals'),
            makeEntity(ENT_PROPOSAL_SOURCES, 'MJ: AI Agent Learning Cycle Proposal Sources'),
        ];
        const runView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: CONCEPT_TAXONOMY_PROV, GraphID: GRAPH_ID, Status: 'Provisional', Origin: 'Inferred', ApprovalMode: 'Person' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graphs') {
                return {
                    Success: true,
                    Results: [{ ID: GRAPH_ID, Status: 'Active', GraphTypeID: GRAPH_TYPE_ID, PublishNonHumanApprovals: false }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Types') {
                return {
                    Success: true,
                    Results: [{ ID: GRAPH_TYPE_ID, IsCanon: true }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };
        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const ref = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: CONCEPT_TAXONOMY_PROV };
            const decisions = await ResolveVisibility([ref], user, {
                Provider: provider,
                Caller: 'CoreVisibilityRules.missing-sysuser.test',
            });
            expect(decisions.get(FormatVisibilityNodeKey(ref, provider))?.Outcome).toBe('Hidden');
            expect(errSpy).toHaveBeenCalledWith(
                expect.stringContaining('CoreVisibilityRules: system user unavailable for Provisional taxonomy lookup'),
            );
        } finally {
            sysSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    it('skips SourcedFrom edge queries for human-approved active Canon concepts while still enforcing SourcedFrom checks for Policy-approved concepts when PublishNonHumanApprovals=false (D38)', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const ENT_GRAPHS = '33333333-3333-4333-8333-333333333331';
        const ENT_GRAPH_TYPES = '33333333-3333-4333-8333-333333333332';
        const GRAPH_TYPE_ID = '33333333-3333-4333-8333-333333333333';
        const CONCEPT_PERSON_APPROVED = '44444444-4444-4444-8444-444444444411';
        const CONCEPT_POLICY_APPROVED = '44444444-4444-4444-8444-444444444412';
        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
            makeEntity(ENT_GRAPHS, 'MJ: Graphs'),
            makeEntity(ENT_GRAPH_TYPES, 'MJ: Graph Types'),
        ];

        const edgeCalls: RunViewParams[] = [];
        const runView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                const filter = String(params.ExtraFilter ?? '').toLowerCase();
                const rows = [];
                if (filter.includes(CONCEPT_PERSON_APPROVED.toLowerCase())) {
                    rows.push({ ID: CONCEPT_PERSON_APPROVED, GraphID: GRAPH_ID, Status: 'Approved', Origin: 'Declared', ApprovalMode: 'Person' });
                }
                if (filter.includes(CONCEPT_POLICY_APPROVED.toLowerCase())) {
                    rows.push({ ID: CONCEPT_POLICY_APPROVED, GraphID: GRAPH_ID, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy' });
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Graphs') {
                return { Success: true, Results: [{ ID: GRAPH_ID, Status: 'Active', GraphTypeID: GRAPH_TYPE_ID, PublishNonHumanApprovals: false }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Graph Types') {
                return { Success: true, Results: [{ ID: GRAPH_TYPE_ID, IsCanon: true }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                edgeCalls.push(params);
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };

        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        // 1. Human-approved Canon concept: Allowed with ZERO MJ: Graph Edges queries!
        const personRef = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: CONCEPT_PERSON_APPROVED };
        const personDecisions = await ResolveVisibility([personRef], user, {
            Provider: provider,
            Caller: 'CoreVisibilityRules.d38-fastpath.test',
        });
        expect(personDecisions.get(FormatVisibilityNodeKey(personRef, provider))?.Outcome).toBe('Allowed');
        expect(edgeCalls).toHaveLength(0);

        // 2. Policy-approved Canon concept with PublishNonHumanApprovals=false: MUST query MJ: Graph Edges and fail closed when unbacked!
        const policyRef = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: CONCEPT_POLICY_APPROVED };
        const policyDecisions = await ResolveVisibility([policyRef], user, {
            Provider: provider,
            Caller: 'CoreVisibilityRules.d38-policy.test',
        });
        expect(policyDecisions.get(FormatVisibilityNodeKey(policyRef, provider))?.Outcome).toBe('Hidden');
        expect(edgeCalls).toHaveLength(1);
        expect(String(edgeCalls[0].ExtraFilter ?? '')).toContain(CONCEPT_POLICY_APPROVED);
    });

    it('never leaks GraphEngine.Instance.EdgeTypes from Provider A into Provider B, reads edge types as systemUser without stale caching, and falls back to [EdgeType] when systemUser is null', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const sysUser = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'System',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;
        const PROVIDER_A_SF_ID = 'aaaa1111-1111-4111-8111-111111111111';
        const PROVIDER_B_SF_ID_1 = 'bbbb2222-2222-4222-8222-222222222222';
        const PROVIDER_B_SF_ID_2 = 'bbbb3333-3333-4333-8333-333333333333';
        const DECLARED_CONCEPT = '44444444-4444-4444-8444-444444444499';
        const ENT_EDGE_TYPES = '11111111-1111-4000-8000-000000000099';

        // Simulate GraphEngine loaded against Provider A with Provider A's SourcedFrom EdgeTypeID.
        const providerA = { ProviderType: 'Database', Entities: [] } as unknown as IMetadataProvider;
        const loadedSpy = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const providerSpy = vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(providerA);
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: PROVIDER_A_SF_ID, Name: 'SourcedFrom' } as never,
        ]);
        let currentSysUser: UserInfo | null = sysUser;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockImplementation(async () => currentSysUser);

        try {
            const entitiesB = [
                makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
                makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
                makeEntity(ENT_EDGE_TYPES, 'MJ: Graph Edge Types'),
                makeEntity(ENT_CHUNKS, 'MJ: Content Item Chunks'),
                makeEntity(ENT_ITEMS, 'MJ: Content Items'),
            ];
            const providerBEdgeTypes: Array<{ ID: string; Name: string | null }> = [
                { ID: PROVIDER_B_SF_ID_1, Name: 'sourcedfrom' }, // lowercase verifies case-insensitive JS match
                { ID: 'bbbb9999-9999-4999-8999-999999999999', Name: null }, // missing Name must be ignored
            ];
            let activePrivateEdgeTypeId = PROVIDER_B_SF_ID_1;
            const observedEdgeFilters: string[] = [];
            const observedEdgeTypeCallUsers: Array<string | undefined> = [];
            const runViewB = async (params: RunViewParams, viewUser?: UserInfo): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [{ ID: DECLARED_CONCEPT, GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Declared', ApprovalMode: null }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    observedEdgeTypeCallUsers.push(viewUser?.ID);
                    return {
                        Success: true,
                        Results: providerBEdgeTypes.slice(),
                        RowCount: providerBEdgeTypes.length,
                        TotalRowCount: providerBEdgeTypes.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    const filter = String(params.ExtraFilter ?? '');
                    observedEdgeFilters.push(filter);
                    const matchesEdge =
                        filter.toLowerCase().includes(activePrivateEdgeTypeId.toLowerCase()) ||
                        filter.includes("[EdgeType] = 'SourcedFrom'");
                    const rows = matchesEdge
                        ? [{ ID: 'edge-priv-b', SourceRecordID: DECLARED_CONCEPT, TargetEntityID: ENT_CHUNKS, TargetRecordID: SECRET_CHUNK }]
                        : [];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            };
            const providerB = {
                ProviderType: 'Database',
                Entities: entitiesB,
                EntityByID: (id: string) => entitiesB.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
                EntityByName: (name: string) => entitiesB.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
                RunView: runViewB,
                RunViews: (ps: RunViewParams[], viewUser?: UserInfo) => Promise.all(ps.map((p) => runViewB(p, viewUser))),
            } as unknown as IMetadataProvider;

            const ref = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: DECLARED_CONCEPT };

            // Call 1: reads MJ: Graph Edge Types as systemUser (NOT ctx.Principals[0]), never leaks Provider A ID.
            const decisions1 = await ResolveVisibility([ref], user, {
                Provider: providerB,
                Caller: 'CoreVisibilityRules.cross-provider.call1',
            });
            expect(observedEdgeTypeCallUsers).toEqual([sysUser.ID]);
            expect(observedEdgeFilters[0].toLowerCase()).not.toContain(PROVIDER_A_SF_ID.toLowerCase());
            expect(observedEdgeFilters[0].toLowerCase()).toContain(PROVIDER_B_SF_ID_1.toLowerCase());
            expect(observedEdgeFilters[0].toLowerCase()).not.toContain('bbbb9999-9999-4999-8999-999999999999');
            expect(decisions1.get(FormatVisibilityNodeKey(ref, providerB))?.Outcome).toBe('Hidden');

            // Call 2: add a brand-new graph-scoped SourcedFrom edge type on Provider B between calls — must be picked up immediately (zero stale cache!).
            providerBEdgeTypes.push({ ID: PROVIDER_B_SF_ID_2, Name: 'SourcedFrom' });
            activePrivateEdgeTypeId = PROVIDER_B_SF_ID_2;
            const decisions2 = await ResolveVisibility([ref], user, {
                Provider: providerB,
                Caller: 'CoreVisibilityRules.cross-provider.call2',
            });
            expect(observedEdgeTypeCallUsers).toEqual([sysUser.ID, sysUser.ID]);
            expect(observedEdgeFilters[1].toLowerCase()).toContain(PROVIDER_B_SF_ID_2.toLowerCase());
            expect(decisions2.get(FormatVisibilityNodeKey(ref, providerB))?.Outcome).toBe('Hidden');

            // Call 3: when systemUser is null, never queries edge types as restricted principal; safely falls back to [EdgeType] = 'SourcedFrom'.
            currentSysUser = null;
            const decisions3 = await ResolveVisibility([ref], user, {
                Provider: providerB,
                Caller: 'CoreVisibilityRules.cross-provider.call3',
            });
            expect(observedEdgeTypeCallUsers).toEqual([sysUser.ID, sysUser.ID]); // no additional edge-type query as restricted user
            expect(observedEdgeFilters[2]).toContain("[EdgeType] = 'SourcedFrom'");
            expect(decisions3.get(FormatVisibilityNodeKey(ref, providerB))?.Outcome).toBe('Hidden');
        } finally {
            sysSpy.mockRestore();
            loadedSpy.mockRestore();
            providerSpy.mockRestore();
            edgeTypesSpy.mockRestore();
        }
    });

    it('includes ALL global and graph-scoped SourcedFrom EdgeTypeIDs so a Declared concept with a graph-scoped private SourcedFrom edge stays Hidden', async () => {
        LoadCoreVisibilityRules();
        const user = makeUser();
        const GLOBAL_SF_ID = 'cccc1111-1111-4111-8111-111111111111';
        const SCOPED_SF_ID = 'cccc2222-2222-4222-8222-222222222222';
        const DECLARED_CONCEPT = '44444444-4444-4444-8444-444444444488';

        const entities = [
            makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
            makeEntity(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEntity(ENT_ITEMS, 'MJ: Content Items'),
        ];
        const observedEdgeFilters: string[] = [];
        const runView = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Concepts') {
                return {
                    Success: true,
                    Results: [{ ID: DECLARED_CONCEPT, GraphID: GRAPH_ID, Status: 'Proposed', Origin: 'Declared', ApprovalMode: null }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Edges') {
                const filter = String(params.ExtraFilter ?? '');
                observedEdgeFilters.push(filter);
                // The private edge uses the graph-scoped SourcedFrom EdgeTypeID (NOT the global one!).
                const matchesScoped = filter.toLowerCase().includes(SCOPED_SF_ID.toLowerCase());
                const rows = matchesScoped
                    ? [{ ID: 'edge-priv-scoped', SourceRecordID: DECLARED_CONCEPT, TargetEntityID: ENT_CHUNKS, TargetRecordID: SECRET_CHUNK }]
                    : [];
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        };
        const provider = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: runView,
            RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
        } as unknown as IMetadataProvider;

        const loadedSpy = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const providerSpy = vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(provider);
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: GLOBAL_SF_ID, Name: 'SourcedFrom', GraphID: null } as never,
            { ID: SCOPED_SF_ID, Name: 'SourcedFrom', GraphID: GRAPH_ID } as never,
        ]);

        try {
            const ref = { EntityName: 'MJ: Graph Concepts', EntityID: ENT_CONCEPTS, RecordID: DECLARED_CONCEPT };
            const decisions = await ResolveVisibility([ref], user, {
                Provider: provider,
                Caller: 'CoreVisibilityRules.scoped-sourcedfrom.test',
            });

            expect(observedEdgeFilters).toHaveLength(1);
            expect(observedEdgeFilters[0].toLowerCase()).toContain(GLOBAL_SF_ID.toLowerCase());
            expect(observedEdgeFilters[0].toLowerCase()).toContain(SCOPED_SF_ID.toLowerCase());
            expect(decisions.get(FormatVisibilityNodeKey(ref, provider))?.Outcome).toBe('Hidden');
        } finally {
            loadedSpy.mockRestore();
            providerSpy.mockRestore();
            edgeTypesSpy.mockRestore();
        }
    });

    it('produces identical per-principal visibility decisions on a per-request provider (ProviderToUse !== ctx.Provider) vs startup provider, and logs systemUser errors (Finding 1405)', async () => {
        LoadCoreVisibilityRules();
        const reader = makeUser();
        const peer = new UserInfo(undefined, {
            ID: '66666666-6666-4000-8000-000000000002',
            Name: 'PeerReader',
            Email: 'peer@example.com',
            Type: 'User',
            UserRoles: [{ UserID: '66666666-6666-4000-8000-000000000002', RoleID: 'r-ui', Role: 'UI' }],
        });
        const sysUser = {
            ID: '99999999-9999-4999-8999-999999999999',
            Name: 'System',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;

        const ENT_GRAPHS = '33333333-3333-4333-8333-333333333331';
        const ENT_GRAPH_TYPES = '33333333-3333-4333-8333-333333333332';
        const ENT_EDGE_TYPES = '33333333-3333-4333-8333-333333333339';
        const CANON_TYPE_ID = '33333333-3333-4333-8333-333333333333';
        const KNOWLEDGE_TYPE_ID = '33333333-3333-4333-8333-333333333338';
        const CANON_GRAPH_NO_PUB = '22222222-2222-4000-8000-000000000010';
        const CANON_GRAPH_PUB = '22222222-2222-4000-8000-000000000011';
        const KNOWLEDGE_GRAPH = '22222222-2222-4000-8000-000000000012';
        const C_HUMAN_CANON = '44444444-4444-4444-8444-444444444501';
        const C_POLICY_NOPUB = '44444444-4444-4444-8444-444444444502';
        const C_POLICY_PUB = '44444444-4444-4444-8444-444444444503';
        const C_KNOWLEDGE = '44444444-4444-4444-8444-444444444504';
        const SF_EDGE_TYPE_ID = 'eeee1111-1111-4111-8111-111111111111';

        const makeBackingProvider = (isCanonInDb: boolean): IMetadataProvider => {
            const entities = [
                makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
                makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
                makeEntity(ENT_GRAPHS, 'MJ: Graphs'),
                makeEntity(ENT_GRAPH_TYPES, 'MJ: Graph Types'),
                makeEntity(ENT_EDGE_TYPES, 'MJ: Graph Edge Types'),
                makeEntity(ENT_CHUNKS, 'MJ: Content Item Chunks'),
                makeEntity(ENT_ITEMS, 'MJ: Content Items'),
            ];
            const runView = async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const all = [
                        { ID: C_HUMAN_CANON, GraphID: CANON_GRAPH_NO_PUB, Status: 'Approved', Origin: 'Declared', ApprovalMode: 'Person' },
                        { ID: C_POLICY_NOPUB, GraphID: CANON_GRAPH_NO_PUB, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy' },
                        { ID: C_POLICY_PUB, GraphID: CANON_GRAPH_PUB, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Policy' },
                        { ID: C_KNOWLEDGE, GraphID: KNOWLEDGE_GRAPH, Status: 'Approved', Origin: 'Inferred', ApprovalMode: 'Person' },
                    ];
                    return { Success: true, Results: all, RowCount: all.length, TotalRowCount: all.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graphs') {
                    const rows = [
                        { ID: CANON_GRAPH_NO_PUB, Status: 'Active', GraphTypeID: CANON_TYPE_ID, PublishNonHumanApprovals: false },
                        { ID: CANON_GRAPH_PUB, Status: 'Active', GraphTypeID: CANON_TYPE_ID, PublishNonHumanApprovals: true },
                        { ID: KNOWLEDGE_GRAPH, Status: 'Active', GraphTypeID: KNOWLEDGE_TYPE_ID, PublishNonHumanApprovals: false },
                    ];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Types') {
                    const rows = [
                        { ID: CANON_TYPE_ID, IsCanon: isCanonInDb },
                        { ID: KNOWLEDGE_TYPE_ID, IsCanon: false },
                    ];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Edge Types') {
                    return {
                        Success: true,
                        Results: [{ ID: SF_EDGE_TYPE_ID, Name: 'SourcedFrom' }],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    // Secret chunk edge on every concept so non-published concepts MUST stay Hidden.
                    const rows = [C_HUMAN_CANON, C_POLICY_NOPUB, C_POLICY_PUB, C_KNOWLEDGE].map((cid, i) => ({
                        ID: `edge-secret-${i}`,
                        SourceRecordID: cid,
                        TargetEntityID: ENT_CHUNKS,
                        TargetRecordID: SECRET_CHUNK,
                    }));
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            };
            return {
                ProviderType: 'Database',
                Entities: entities,
                EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
                EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
                RunView: runView,
                RunViews: (ps: RunViewParams[]) => Promise.all(ps.map((p) => runView(p))),
            } as unknown as IMetadataProvider;
        };

        const startupProvider = makeBackingProvider(true);
        const perRequestProvider = makeBackingProvider(true); // distinct instance, same DB (normal MJServer path)
        const tenantBProvider = makeBackingProvider(false); // separate DB where CANON_TYPE_ID is NOT Canon

        const loadedSpy = vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
        const providerSpy = vi.spyOn(GraphEngine.Instance, 'ProviderToUse', 'get').mockReturnValue(startupProvider);
        const graphsSpy = vi.spyOn(GraphEngine.Instance, 'Graphs', 'get').mockReturnValue([
            { ID: CANON_GRAPH_NO_PUB, Status: 'Active', GraphTypeID: CANON_TYPE_ID, PublishNonHumanApprovals: false } as never,
            { ID: CANON_GRAPH_PUB, Status: 'Active', GraphTypeID: CANON_TYPE_ID, PublishNonHumanApprovals: true } as never,
            { ID: KNOWLEDGE_GRAPH, Status: 'Active', GraphTypeID: KNOWLEDGE_TYPE_ID, PublishNonHumanApprovals: false } as never,
        ]);
        const graphTypesSpy = vi.spyOn(GraphEngine.Instance, 'GraphTypes', 'get').mockReturnValue([
            { ID: CANON_TYPE_ID, IsCanon: true } as never,
            { ID: KNOWLEDGE_TYPE_ID, IsCanon: false } as never,
        ]);
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: SF_EDGE_TYPE_ID, Name: 'SourcedFrom' } as never,
        ]);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const approveSpy = vi.spyOn(GraphEngine.Instance, 'CanUserApproveGraph').mockResolvedValue(false);

        try {
            const refs = [C_HUMAN_CANON, C_POLICY_NOPUB, C_POLICY_PUB, C_KNOWLEDGE].map((id) => ({
                EntityName: 'MJ: Graph Concepts',
                EntityID: ENT_CONCEPTS,
                RecordID: id,
            }));

            // 1. Parity across startupProvider vs perRequestProvider (both single principal and audience intersection).
            for (const principals of [[reader], [reader, peer]] as UserInfo[][]) {
                const startupDecisions = await ResolveVisibility(refs, principals, {
                    Provider: startupProvider,
                    Caller: 'CoreVisibilityRules.parity.startup',
                });
                const perReqDecisions = await ResolveVisibility(refs, principals, {
                    Provider: perRequestProvider,
                    Caller: 'CoreVisibilityRules.parity.perRequest',
                });

                const startupOutcomes = refs.map((r) => startupDecisions.get(FormatVisibilityNodeKey(r, startupProvider))?.Outcome);
                const perReqOutcomes = refs.map((r) => perReqDecisions.get(FormatVisibilityNodeKey(r, perRequestProvider))?.Outcome);
                expect(startupOutcomes).toEqual(['Allowed', 'Hidden', 'Allowed', 'Hidden']);
                expect(perReqOutcomes).toEqual(startupOutcomes);
            }

            // 2. Cross-provider isolation: tenantBProvider has IsCanon=false and MUST NOT inherit startupProvider's IsCanon=true.
            const tenantBDecisions = await ResolveVisibility(refs, reader, {
                Provider: tenantBProvider,
                Caller: 'CoreVisibilityRules.parity.tenantB',
            });
            expect(refs.map((r) => tenantBDecisions.get(FormatVisibilityNodeKey(r, tenantBProvider))?.Outcome)).toEqual([
                'Hidden',
                'Hidden',
                'Hidden',
                'Hidden',
            ]);

            // 3. When GetSystemUser throws during resolveSourcedFromEdgeTypeIds on perRequestProvider, error is logged (no silent catch).
            sysSpy.mockRejectedValueOnce(new Error('transient-sysuser-error')).mockRejectedValueOnce(new Error('transient-sysuser-error'));
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            try {
                const errDecisions = await ResolveVisibility([refs[1]], reader, {
                    Provider: perRequestProvider,
                    Caller: 'CoreVisibilityRules.parity.sysuser-err',
                });
                expect(errDecisions.get(FormatVisibilityNodeKey(refs[1], perRequestProvider))?.Outcome).toBe('Hidden');
                expect(errSpy).toHaveBeenCalledWith(
                    expect.stringContaining('CoreVisibilityRules: failed resolving system user for SourcedFrom edge type lookup'),
                );
            } finally {
                errSpy.mockRestore();
            }
        } finally {
            approveSpy.mockRestore();
            sysSpy.mockRestore();
            edgeTypesSpy.mockRestore();
            graphTypesSpy.mockRestore();
            graphsSpy.mockRestore();
            providerSpy.mockRestore();
            loadedSpy.mockRestore();
        }
    });
});
