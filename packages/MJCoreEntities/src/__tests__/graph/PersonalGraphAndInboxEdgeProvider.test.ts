import { GraphEngine } from '../../graph/GraphEngine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AgentExecutionContext,
    EntityInfo,
    UserInfo,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewParams,
} from '@memberjunction/core';
import type { MJGraphEntity } from '../../generated/entity_subclasses';
import {
    GetPersonalGraphOwnerUserID,
    InboxEntityLinkEdgeProvider,
    IsCrossPersonalGraphBoundaryEdge,
    IsPersonalGraphOwner,
    ClassifyGraphScope,
    IsPersonalUserGraph,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    RegisterPersonalGraphAgentBindingEvaluator,
    type GraphDataProvider,
} from '../../graph';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const THREADS_ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGES_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const LINKS_ENTITY_ID = '33333333-3333-4333-8333-333333333333';
const ACCOUNTS_ENTITY_ID = '44444444-4444-4444-8444-444444444444';
const GRAPHS_ENTITY_ID = '55555555-5555-4555-8555-555555555555';
const CONCEPTS_ENTITY_ID = '66666666-6666-4666-8666-666666666666';

const USER_A_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const USER_B_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const ADMIN_ID = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';
const OWNER_ID = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD';

function makeUser(id: string, type: 'User' | 'Owner' = 'User', roleName = 'UI'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.org`,
        Type: type,
        IsActive: true,
        UserRoles: [{ Role: roleName, RoleID: `role-${roleName}` }],
    });
}

function makeEntity(id: string, name: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/\W+/g, ''),
        BaseView: `vw${name.replace(/\W+/g, '')}`,
        Status: 'Active',
        IncludeInAPI: true,
    });
}

function makeMockProvider(runViewResults: Record<string, unknown[]> = {}): GraphDataProvider {
    const entities = [
        makeEntity(USERS_ENTITY_ID, PERSONAL_GRAPH_SCOPE_ENTITY_NAME),
        makeEntity(THREADS_ENTITY_ID, 'MJ: Inbox Threads'),
        makeEntity('77777777-7777-4777-8777-777777777777', 'MJ: Inbox Accounts'),
        makeEntity(MESSAGES_ENTITY_ID, 'MJ: Inbox Messages'),
        makeEntity(LINKS_ENTITY_ID, 'MJ: Inbox Entity Links'),
        makeEntity(ACCOUNTS_ENTITY_ID, 'CRM: Organizations'),
        makeEntity(GRAPHS_ENTITY_ID, 'MJ: Graphs'),
        makeEntity(CONCEPTS_ENTITY_ID, 'MJ: Graph Concepts'),
    ];
    const provider = {
        Entities: entities,
        EntityByName: (name: string) =>
            entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunQuery: vi.fn(async () => ({ Success: true, Results: [] })),
        RunQueries: vi.fn(async () => []),
        RunViews: vi.fn(async (paramsList: RunViewParams[]) => paramsList.map((params) => ({ Success: true, Results: runViewResults[params.EntityName ?? ''] ?? [] }))),
        RunView: vi.fn(async (params: RunViewParams) => ({
            Success: true,
            Results: runViewResults[params.EntityName ?? ''] ?? [],
            RowCount: (runViewResults[params.EntityName ?? ''] ?? []).length,
            TotalRowCount: (runViewResults[params.EntityName ?? ''] ?? []).length,
            ExecutionTime: 1,
            ErrorMessage: '',
        })),
    };
    return provider as unknown as GraphDataProvider;
}

function makeGraph(overrides: Partial<MJGraphEntity>): MJGraphEntity {
    return {
        ID: 'G0000001-0000-4000-8000-000000000001',
        Name: 'Personal Graph (User A)',
        LoadMode: 'OnDemand',
        Status: 'Active',
        ScopeEntityID: USERS_ENTITY_ID,
        ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
        ScopeRecordID: USER_A_ID,
        ...overrides,
    } as unknown as MJGraphEntity;
}

describe('PersonalGraphHelpers & InboxEntityLinkEdgeProvider', () => {
    beforeEach(() => {
        RegisterPersonalGraphAgentBindingEvaluator(null);
    });

    afterEach(() => {
        RegisterPersonalGraphAgentBindingEvaluator(null);
    });

    it('identifies Personal Graphs strictly by ScopeEntityID = MJ: Users and enforces owner-only without Owner/Admin bypass', () => {
        const provider = makeMockProvider();
        const personalA = makeGraph({ ScopeEntityID: USERS_ENTITY_ID, ScopeRecordID: USER_A_ID });
        const sharedOrg = makeGraph({
            ID: 'G0000002-0000-4000-8000-000000000002',
            Name: 'Org_Acme',
            ScopeEntityID: null,
            ScopeEntity: null,
            ScopeRecordID: null,
        });

        expect(IsPersonalUserGraph(personalA, provider)).toBe(true);
        expect(GetPersonalGraphOwnerUserID(personalA, provider)).toBe(USER_A_ID);
        expect(IsPersonalUserGraph(sharedOrg, provider)).toBe(false);

        expect(IsPersonalGraphOwner(personalA, makeUser(USER_A_ID), provider)).toBe(true);
        expect(IsPersonalGraphOwner(personalA, makeUser(USER_B_ID), provider)).toBe(false);
        expect(IsPersonalGraphOwner(personalA, makeUser(OWNER_ID, 'Owner', 'Administrator'), provider)).toBe(false);
        expect(IsPersonalGraphOwner(personalA, makeUser(ADMIN_ID, 'User', 'Administrator'), provider)).toBe(false);
    });

    it('enforces the one-way outbound-only boundary during traversal', () => {
        const provider = makeMockProvider();
        const personalA = makeGraph({ ID: '10000000-0000-4000-8000-000000000001', ScopeRecordID: USER_A_ID });
        const personalB = makeGraph({ ID: '10000000-0000-4000-8000-000000000002', ScopeRecordID: USER_B_ID });
        const orgAcme = makeGraph({
            ID: '10000000-0000-4000-8000-000000000003',
            Name: 'Org_Acme',
            ScopeEntityID: null,
            ScopeEntity: null,
            ScopeRecordID: null,
        });
        const allGraphs = [personalA, personalB, orgAcme];

        // Allowed: PersonalGraph(UserA) -> shared business record (outbound)
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                personalA,
                { EntityID: THREADS_ENTITY_ID, EntityName: 'MJ: Inbox Threads', RecordID: 'thr-1' },
                { EntityID: ACCOUNTS_ENTITY_ID, EntityName: 'CRM: Organizations', RecordID: 'org-1' },
                provider,
                allGraphs,
            ),
        ).toBe(false);

        // Blocked: Org_Acme -> PersonalGraph(UserA) (inbound into personal graph)
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                orgAcme,
                { EntityID: ACCOUNTS_ENTITY_ID, EntityName: 'CRM: Organizations', RecordID: 'org-1' },
                { EntityID: GRAPHS_ENTITY_ID, EntityName: 'MJ: Graphs', RecordID: personalA.ID },
                provider,
                allGraphs,
            ),
        ).toBe(true);

        // Blocked: Org_Acme -> private MJ: Inbox Threads row
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                orgAcme,
                { EntityID: ACCOUNTS_ENTITY_ID, EntityName: 'CRM: Organizations', RecordID: 'org-1' },
                { EntityID: THREADS_ENTITY_ID, EntityName: 'MJ: Inbox Threads', RecordID: 'thr-1' },
                provider,
                allGraphs,
            ),
        ).toBe(true);

        // Blocked: PersonalGraph(UserA) -> PersonalGraph(UserB)
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                personalA,
                { EntityID: USERS_ENTITY_ID, EntityName: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, RecordID: USER_A_ID },
                { EntityID: GRAPHS_ENTITY_ID, EntityName: 'MJ: Graphs', RecordID: personalB.ID },
                provider,
                allGraphs,
            ),
        ).toBe(true);
    });

    it('InboxEntityLinkEdgeProvider projects confirmed/active personal links strictly for owner inside Personal Graph', async () => {
        const provider = makeMockProvider({
            'MJ: Inbox Threads': [
                { ID: 'thr-1', AccountID: 'acct-a', OwnerUserID: USER_A_ID, DeletionState: 'Active' },
                { ID: 'thr-deleted', AccountID: 'acct-a', OwnerUserID: USER_A_ID, DeletionState: 'Soft Deleted' },
            ],
            'MJ: Inbox Accounts': [
                { ID: 'acct-a', OwnerUserID: USER_A_ID, AccountScope: 'Personal', IsActive: true },
            ],
            'MJ: Inbox Entity Links': [
                {
                    ID: 'link-deleted-thread',
                    ThreadID: 'thr-deleted',
                    MessageID: 'msg-del',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-revoked',
                    TargetDisplayName: 'Revoked Org',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.99,
                },
                {
                    ID: 'semantic-Active',
                    Resolver: 'SemanticSpan',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-acme',
                    TargetDisplayName: 'Acme Corp',
                    LinkKind: 'Inline T0',
                    State: 'Active',
                    Confidence: 0.96,
                },
                {
                    ID: 'semantic-Confirmed',
                    Resolver: 'SemanticSpan',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-acme',
                    TargetDisplayName: 'Acme Corp',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.96,
                },
                {
                    ID: 'link-1',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-acme',
                    TargetDisplayName: 'Acme Corp',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.96,
                },
                {
                    ID: 'link-dismissed',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-wrong',
                    TargetDisplayName: 'Wrong Org',
                    LinkKind: 'Inline T0',
                    State: 'Dismissed',
                    Confidence: 0.9,
                },
                {
                    ID: 'link-other-user',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_B_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-secret-b',
                    TargetDisplayName: 'Secret B',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.99,
                },
            ],
        });

        const edgeProvider = new InboxEntityLinkEdgeProvider();
        const personalA = makeGraph({ ScopeEntityID: USERS_ENTITY_ID, ScopeRecordID: USER_A_ID });
        const sharedOrg = makeGraph({ ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, Name: 'Org_Acme' });
        const userA = makeUser(USER_A_ID);
        const userB = makeUser(USER_B_ID);

        // 1. Owner User A on PersonalGraph(UserA) -> gets ONLY User A's confirmed/active link!
        const edgesA = await edgeProvider.GetEdges(
            {
                Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-1' }],
                Direction: 'Out',
            },
            { Graph: personalA, Config: {}, User: userA, Provider: provider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesA).toHaveLength(1);
        expect(edgesA[0]?.Target.RecordID).toBe('org-acme');
        expect(edgesA[0]?.Origin).toBe('Derived');
        expect(edgesA[0]?.TypeName).toBe('Mentions');

        // 2. User B on PersonalGraph(UserA) -> ZERO edges (strict owner isolation)
        const edgesB = await edgeProvider.GetEdges(
            {
                Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-1' }],
                Direction: 'Out',
            },
            { Graph: personalA, Config: {}, User: userB, Provider: provider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesB).toHaveLength(0);

        // 3. Shared graph Org_Acme -> ZERO edges (never projects private inbox links into shared graphs!)
        const edgesShared = await edgeProvider.GetEdges(
            {
                Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-1' }],
                Direction: 'Out',
            },
            { Graph: sharedOrg, Config: {}, User: userA, Provider: provider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesShared).toHaveLength(0);

        // 4. Inside AgentExecutionContext without explicit binding -> fails closed with ZERO edges!
        RegisterPersonalGraphAgentBindingEvaluator(async () => ({
            Allowed: false,
            ErrorCode: 'AGENT_PERSONAL_GRAPH_NOT_BOUND',
            Reason: 'Unbound agent',
        }));
        const edgesUnboundAgent = await AgentExecutionContext.Instance.Run(
            { AgentID: 'agent-unbound', AgentName: 'Unbound Agent', ContextUser: userA },
            () =>
                edgeProvider.GetEdges(
                    {
                        Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-1' }],
                        Direction: 'Out',
                    },
                    { Graph: personalA, Config: {}, User: userA, Provider: provider, StaleMemberPolicy: 'Hide' },
                ),
        );
        expect(edgesUnboundAgent).toHaveLength(0);

        // 5. R2-H8: Inactive/revoked originating Inbox Account MUST drop derived edges
        const revokedProvider = makeMockProvider({
            'MJ: Inbox Threads': [{ ID: 'thr-1', AccountID: 'acct-revoked', OwnerUserID: USER_B_ID, DeletionState: 'Active' }],
            'MJ: Inbox Accounts': [{ ID: 'acct-revoked', OwnerUserID: USER_B_ID, AccountScope: 'Org Shared', SyncPolicyJSON: JSON.stringify({ AuthorizedUserIDs: [] }), IsActive: true }],
            'MJ: Inbox Entity Links': [
                {
                    ID: 'lnk-a-1',
                    ThreadID: 'thr-1',
                    MessageID: 'msg-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-acme',
                    TargetDisplayName: 'Acme Corp',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.99,
                },
            ],
        });
        const edgesRevoked = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-1' }], Direction: 'Out' },
            { Graph: personalA, Config: {}, User: userA, Provider: revokedProvider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesRevoked).toHaveLength(0);

        // 6. R2-H8: Org Shared account authorized via AuthorizedRoleIDs MUST project edges when caller holds the role and drop when removed!
        const ROLE_DEAL_DESK = '77777777-0000-4000-8000-000000000001';
        const roleProvider = makeMockProvider({
            'MJ: Inbox Threads': [{ ID: 'thr-role', AccountID: 'acct-role', OwnerUserID: USER_B_ID, DeletionState: 'Active' }],
            'MJ: Inbox Accounts': [{ ID: 'acct-role', OwnerUserID: USER_B_ID, AccountScope: 'Org Shared', SyncPolicyJSON: JSON.stringify({ AuthorizedRoleIDs: [ROLE_DEAL_DESK] }), IsActive: true }],
            'MJ: Inbox Entity Links': [
                {
                    ID: 'lnk-role-1',
                    ThreadID: 'thr-role',
                    MessageID: 'msg-role-1',
                    ResolvedForUserID: USER_A_ID,
                    TargetEntityID: ACCOUNTS_ENTITY_ID,
                    TargetEntity: 'CRM: Organizations',
                    TargetRecordID: 'org-acme',
                    TargetDisplayName: 'Acme Corp',
                    LinkKind: 'Inline T0',
                    State: 'Confirmed',
                    Confidence: 0.99,
                },
            ],
        });
        const userAWithRole = new UserInfo(undefined, { ID: USER_A_ID, Name: 'User A', Email: 'a@test.io', Type: 'User', IsActive: true, UserRoles: [{ RoleID: ROLE_DEAL_DESK, Role: 'Deal Desk' }] });
        const edgesWithRole = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-role' }], Direction: 'Out' },
            { Graph: personalA, Config: {}, User: userAWithRole, Provider: roleProvider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesWithRole).toHaveLength(1);
        const edgesWithoutRole = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-role' }], Direction: 'Out' },
            { Graph: personalA, Config: {}, User: userA, Provider: roleProvider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesWithoutRole).toHaveLength(0);

        // 7. R2-H14: ID-only graph row (missing ScopeEntityID/ScopeEntity) MUST classify as Unknown and NEVER appear in GraphEngine.Graphs, ConceptsForGraph, or FilterReadableGraphs!
        expect(ClassifyGraphScope({ ID: 'g-id-only' } as unknown as MJGraphEntity, provider)).toBe('Unknown');
        expect(ClassifyGraphScope({ ID: 'g-shared', ScopeEntityID: null } as unknown as MJGraphEntity, provider)).toBe('Shared');
        expect(ClassifyGraphScope(personalA, provider)).toBe('Personal');

        const idOnlyGraph = { ID: '99999999-0000-4000-8000-000000000999', Status: 'Active' } as unknown as MJGraphEntity;
        const sharedGraph = { ID: '99999999-0000-4000-8000-000000000998', Status: 'Active', ScopeEntityID: null } as unknown as MJGraphEntity;
        const geAny = GraphEngine.Instance as unknown as {
            _graphs: MJGraphEntity[];
            preloadedConcepts: { Set(k: string, v: unknown[]): void; Delete(k: string): void };
            _provider: unknown;
        };
        const prevGraphs = geAny._graphs;
        const prevProv = geAny._provider;
        try {
            geAny._provider = provider;
            geAny._graphs = [idOnlyGraph, sharedGraph, personalA];
            geAny.preloadedConcepts.Set(idOnlyGraph.ID, [{ ID: 'c-leak', GraphID: idOnlyGraph.ID }]);
            geAny.preloadedConcepts.Set(sharedGraph.ID, [{ ID: 'c-shared-ok', GraphID: sharedGraph.ID }]);
            expect(GraphEngine.Instance.Graphs.map((g) => g.ID)).toEqual([sharedGraph.ID]);
            expect(GraphEngine.Instance.ConceptsForGraph(idOnlyGraph.ID)).toEqual([]);
            // R2-H14: Aggregate Concepts & ConceptsByID MUST also exclude ID-only graphs!
            expect(GraphEngine.Instance.Concepts.map((c) => c.ID)).toEqual(['c-shared-ok']);
            expect(GraphEngine.Instance.ConceptsByID.Get('c-leak')).toBeUndefined();
            expect(GraphEngine.Instance.ConceptsByID.Get('c-shared-ok')).toBeDefined();
            const filtered = await GraphEngine.Instance.FilterReadableGraphs([idOnlyGraph, sharedGraph], userA, undefined, provider);
            expect(filtered.map((g) => g.ID)).not.toContain(idOnlyGraph.ID);
        } finally {
            geAny.preloadedConcepts.Delete(idOnlyGraph.ID);
            geAny.preloadedConcepts.Delete(sharedGraph.ID);
            geAny._graphs = prevGraphs;
            geAny._provider = prevProv;
        }

        // 8. R2-H8: Administrator parity — non-Owner user with 'Administrator' role does NOT bypass shared account ACL (matches InboxService.isInboxAdmin === Boolean(user.IsOwner))!
        const nonOwnerAdmin = new UserInfo(undefined, {
            ID: USER_A_ID,
            Name: 'Non-Owner Admin',
            Email: 'admin@test.io',
            Type: 'User',
            IsActive: true,
            IsOwner: false,
            UserRoles: [{ RoleID: 'role-admin-id', Role: 'Administrator' }],
        });
        const edgesForNonOwnerAdmin = await edgeProvider.GetEdges(
            { Nodes: [{ EntityName: 'MJ: Inbox Threads', EntityID: THREADS_ENTITY_ID, RecordID: 'thr-role' }], Direction: 'Out' },
            { Graph: personalA, Config: {}, User: nonOwnerAdmin, Provider: roleProvider, StaleMemberPolicy: 'Hide' },
        );
        expect(edgesForNonOwnerAdmin).toHaveLength(0);
    });
});
