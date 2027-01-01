import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AgentExecutionContext,
    EntityInfo,
    FormatVisibilityNodeKey,
    ResolveVisibility,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    GraphEngine,
    LoadCoreVisibilityRules,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    type MJGraphEdgeEntity,
    type MJGraphEntity,
    type MJGraphPermissionEntity,
} from '@memberjunction/core-entities';
import {
    AgentPersonalGraphBindingError,
    CheckAgentPersonalGraphBinding,
    EnsurePersonalGraphSecurityRegistered,
    PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
    PERSONAL_GRAPH_LOAD_MODE_DENIED_MESSAGE,
    PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
    PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE,
    PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE,
    PERSONAL_GRAPH_SHARE_DENIED_MESSAGE,
    PersonalGraphPostRunViewHook,
    PersonalGraphPreRunViewHook,
    ValidatePersonalGraphConceptWriteAsync,
    ValidatePersonalGraphEdgeBoundaryAsync,
    ValidatePersonalGraphEntityWriteAsync,
    ValidatePersonalGraphPermissionWriteAsync,
} from '../custom/personalGraphAgentBindingGuard';

const USERS_ENTITY_ID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6';
const GRAPHS_ENTITY_ID = '1A487757-9198-4346-85CE-8A5374E82FE9';
const EDGES_ENTITY_ID = '2A487757-9198-4346-85CE-8A5374E82FE9';
const CONCEPTS_ENTITY_ID = '3A487757-9198-4346-85CE-8A5374E82FE9';
const THREADS_ENTITY_ID = '4A487757-9198-4346-85CE-8A5374E82FE9';
const ACCOUNTS_ENTITY_ID = '5A487757-9198-4346-85CE-8A5374E82FE9';
const AI_AGENTS_ENTITY_ID = '6A487757-9198-4346-85CE-8A5374E82FE9';
const AGENT_POLICIES_ENTITY_ID = '7A487757-9198-4346-85CE-8A5374E82FE9';
const BINDINGS_ENTITY_ID = '8A487757-9198-4346-85CE-8A5374E82FE9';

const USER_A_ID = 'AAAAAAAA-0000-4000-8000-000000000001';
const USER_B_ID = 'BBBBBBBB-0000-4000-8000-000000000002';
const OWNER_ID = 'CCCCCCCC-0000-4000-8000-000000000003';
const AGENT_ID = 'DDDDDDDD-0000-4000-8000-000000000004';

const GRAPH_TYPES_ENTITY_ID = '9A487757-9198-4346-85CE-8A5374E82FE9';
const PERSONAL_GRAPH_TYPE_ID = '33333333-3333-4333-8333-000000000001';
const SYSTEM_USER_ID = 'EEEEEEEE-0000-4000-8000-000000000005';

const PERSONAL_GRAPH_A_ID = '11111111-1111-4111-8111-000000000001';
const PERSONAL_GRAPH_B_ID = '11111111-1111-4111-8111-000000000002';
const ORG_ACME_GRAPH_ID = '11111111-1111-4111-8111-000000000003';
const CONCEPT_IN_PERSONAL_A_ID = '22222222-2222-4222-8222-000000000001';

function makeUser(id: string, type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id.slice(0, 4)}`,
        Email: `${id.slice(0, 4)}@example.org`,
        Type: type,
        IsActive: true,
        UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }],
    });
}

function makeEntityInfo(id: string, name: string): EntityInfo {
    return new EntityInfo({ ID: id, Name: name, BaseTable: name, BaseView: `vw${name}`, Status: 'Active' });
}

interface MockDbState {
    Graphs: Array<{ ID: string; ScopeEntityID: string | null; ScopeEntity: string | null; ScopeRecordID: string | null; LoadMode: string }>;
    Concepts: Array<{ ID: string; GraphID: string }>;
    Policies: Array<{ ID: string; AgentID: string; UserID: string; Status: string; Settings: string | null; EntityAccessRules: string | null }>;
    Bindings: Array<{ ID: string; UserID: string; TargetEntityID: string; TargetRecordID: string; IsEnabled: boolean; AllowedScopesJSON: string | null }>;
}

function createMockProvider(state: MockDbState): IMetadataProvider {
    const entities = [
        makeEntityInfo(USERS_ENTITY_ID, PERSONAL_GRAPH_SCOPE_ENTITY_NAME),
        makeEntityInfo(GRAPHS_ENTITY_ID, 'MJ: Graphs'),
        makeEntityInfo(EDGES_ENTITY_ID, 'MJ: Graph Edges'),
        makeEntityInfo(CONCEPTS_ENTITY_ID, 'MJ: Graph Concepts'),
        makeEntityInfo(THREADS_ENTITY_ID, 'MJ: Inbox Threads'),
        makeEntityInfo(ACCOUNTS_ENTITY_ID, 'CRM: Accounts'),
        makeEntityInfo(AI_AGENTS_ENTITY_ID, 'MJ: AI Agents'),
        makeEntityInfo(AGENT_POLICIES_ENTITY_ID, 'MJ: AI Agent User Policies'),
        makeEntityInfo(BINDINGS_ENTITY_ID, 'MJ: User Connected Account Bindings'),
    ];
    const provider = {
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
            const ef = (params.ExtraFilter ?? '').toLowerCase();
            let rows: unknown[] = [];
            if (params.EntityName === 'MJ: Graphs') {
                rows = state.Graphs.filter((g) => !ef || ef.includes(g.ID.toLowerCase()));
            } else if (params.EntityName === 'MJ: Graph Concepts') {
                rows = state.Concepts.filter((c) => !ef || ef.includes(c.ID.toLowerCase()));
            } else if (params.EntityName === 'MJ: AI Agent User Policies') {
                rows = state.Policies.filter(
                    (p) =>
                        ef.includes(p.AgentID.toLowerCase()) &&
                        ef.includes(p.UserID.toLowerCase()) &&
                        p.Status === 'Active',
                );
            } else if (params.EntityName === 'MJ: User Connected Account Bindings') {
                rows = state.Bindings.filter(
                    (b) =>
                        ef.includes(b.UserID.toLowerCase()) &&
                        ef.includes(b.TargetRecordID.toLowerCase()) &&
                        b.IsEnabled,
                );
            }
            return {
                Success: true,
                Results: rows,
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            };
        }),
    };
    return provider as unknown as IMetadataProvider;
}

function mockGraphEntity(
    provider: IMetadataProvider,
    user: UserInfo,
    overrides: Partial<MJGraphEntity> & {
        IsSaved?: boolean;
        DirtyFields?: Record<string, { Dirty: boolean; OldValue: unknown; Value: unknown }>;
    },
): MJGraphEntity {
    const dirty = overrides.DirtyFields ?? {};
    return {
        ID: PERSONAL_GRAPH_A_ID,
        Name: 'Personal Graph (User A)',
        ScopeEntityID: USERS_ENTITY_ID,
        ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
        ScopeRecordID: USER_A_ID,
        LoadMode: 'OnDemand',
        IsSaved: overrides.IsSaved ?? false,
        ProviderToUse: provider,
        ContextCurrentUser: user,
        GetFieldByName: (name: string) => dirty[name],
        ...overrides,
    } as unknown as MJGraphEntity;
}

function mockEdgeEntity(
    provider: IMetadataProvider,
    user: UserInfo,
    overrides: Partial<MJGraphEdgeEntity> & { IsSaved?: boolean },
): MJGraphEdgeEntity {
    return {
        ID: 'edge-1',
        GraphID: PERSONAL_GRAPH_A_ID,
        SourceEntityID: THREADS_ENTITY_ID,
        SourceEntity: 'MJ: Inbox Threads',
        SourceRecordID: 'thr-a-1',
        TargetEntityID: ACCOUNTS_ENTITY_ID,
        TargetEntity: 'CRM: Accounts',
        TargetRecordID: 'acct-acme',
        IsSaved: overrides.IsSaved ?? false,
        ProviderToUse: provider,
        ContextCurrentUser: user,
        GetFieldByName: () => undefined,
        ...overrides,
    } as unknown as MJGraphEdgeEntity;
}

describe('Personal Graph Strict User Isolation, Outbound-Only Edge Invariant, & Agent Binding Guard', () => {
    let dbState: MockDbState;
    let provider: IMetadataProvider;
    const userA = makeUser(USER_A_ID);
    const userB = makeUser(USER_B_ID);
    const ownerUser = makeUser(OWNER_ID, 'Owner');

    beforeEach(() => {
        vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        dbState = {
            Graphs: [
                { ID: PERSONAL_GRAPH_A_ID, ScopeEntityID: USERS_ENTITY_ID, ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, ScopeRecordID: USER_A_ID, LoadMode: 'OnDemand' },
                { ID: PERSONAL_GRAPH_B_ID, ScopeEntityID: USERS_ENTITY_ID, ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, ScopeRecordID: USER_B_ID, LoadMode: 'OnDemand' },
                { ID: ORG_ACME_GRAPH_ID, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'Preload' },
            ],
            Concepts: [{ ID: CONCEPT_IN_PERSONAL_A_ID, GraphID: PERSONAL_GRAPH_A_ID }],
            Policies: [],
            Bindings: [],
        };
        provider = createMockProvider(dbState);
        EnsurePersonalGraphSecurityRegistered();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('enforces LoadMode = OnDemand, strict owner-only creation/update, and immutable scope on Personal Graphs (even rejecting Org Owner)', async () => {
        // Owner User A with OnDemand -> allowed
        const validA = mockGraphEntity(provider, userA, { LoadMode: 'OnDemand' });
        expect(await ValidatePersonalGraphEntityWriteAsync(validA, 'create')).toBeNull();

        // Preload rejected
        const preloadA = mockGraphEntity(provider, userA, { LoadMode: 'Preload' });
        const preloadErr = await ValidatePersonalGraphEntityWriteAsync(preloadA, 'create');
        expect(preloadErr?.Message).toBe(PERSONAL_GRAPH_LOAD_MODE_DENIED_MESSAGE);

        // User B rejected from creating/editing User A's Personal Graph
        const userBAttempt = mockGraphEntity(provider, userB, { ScopeRecordID: USER_A_ID });
        const userBErr = await ValidatePersonalGraphEntityWriteAsync(userBAttempt, 'create');
        expect(userBErr?.Message).toBe(PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE);

        // Org Owner ALSO rejected from modifying User A's Personal Graph (no Owner bypass!)
        const ownerAttempt = mockGraphEntity(provider, ownerUser, { IsSaved: true, ScopeRecordID: USER_A_ID });
        const ownerErr = await ValidatePersonalGraphEntityWriteAsync(ownerAttempt, 'update');
        expect(ownerErr?.Message).toBe(PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE);

        // ScopeRecordID / ScopeEntityID immutability on update
        const reScopeAttempt = mockGraphEntity(provider, userA, {
            IsSaved: true,
            ScopeRecordID: USER_B_ID,
            DirtyFields: { ScopeRecordID: { Dirty: true, OldValue: USER_A_ID, Value: USER_B_ID } },
        });
        const reScopeErr = await ValidatePersonalGraphEntityWriteAsync(reScopeAttempt, 'update');
        expect(reScopeErr?.Message).toBe(PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE);
    });

    it('refuses sharing a Personal Graph via MJ: Graph Permissions with any role or another user', async () => {
        const shareWithUserB = {
            GraphID: PERSONAL_GRAPH_A_ID,
            UserID: USER_B_ID,
            RoleID: null,
            PermissionLevel: 'Read',
            ProviderToUse: provider,
            ContextCurrentUser: userA,
        } as unknown as MJGraphPermissionEntity;
        const errUserB = await ValidatePersonalGraphPermissionWriteAsync(shareWithUserB, 'create');
        expect(errUserB?.Message).toBe(PERSONAL_GRAPH_SHARE_DENIED_MESSAGE);

        const shareWithRole = {
            GraphID: PERSONAL_GRAPH_A_ID,
            UserID: null,
            RoleID: 'role-ui',
            PermissionLevel: 'Read',
            ProviderToUse: provider,
            ContextCurrentUser: ownerUser,
        } as unknown as MJGraphPermissionEntity;
        const errRole = await ValidatePersonalGraphPermissionWriteAsync(shareWithRole, 'create');
        expect(errRole?.Message).toBe(PERSONAL_GRAPH_SHARE_DENIED_MESSAGE);
    });

    it('enforces the One-Way Outbound-Only Edge Invariant on MJGraphEdgeEntityServer save', async () => {
        // Allowed: PersonalGraph(UserA) -> shared CRM Account (outbound!)
        const outboundEdge = mockEdgeEntity(provider, userA, {
            GraphID: PERSONAL_GRAPH_A_ID,
            SourceEntityID: THREADS_ENTITY_ID,
            SourceRecordID: 'thr-a-1',
            TargetEntityID: ACCOUNTS_ENTITY_ID,
            TargetRecordID: 'acct-acme',
        });
        expect(await ValidatePersonalGraphEdgeBoundaryAsync(outboundEdge, provider, 'create')).toBeNull();

        // Blocked: Org_Acme -> Concept inside PersonalGraph(UserA) (inbound edge into private personal node!)
        const inboundFromOrg = mockEdgeEntity(provider, ownerUser, {
            GraphID: ORG_ACME_GRAPH_ID,
            SourceEntityID: ACCOUNTS_ENTITY_ID,
            SourceEntity: 'CRM: Accounts',
            SourceRecordID: 'acct-acme',
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: CONCEPT_IN_PERSONAL_A_ID,
        });
        const inboundErr = await ValidatePersonalGraphEdgeBoundaryAsync(inboundFromOrg, provider, 'create');
        expect(inboundErr?.Message).toBe(PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE);

        // Blocked: Org_Acme -> private Inbox Thread
        const inboundInbox = mockEdgeEntity(provider, ownerUser, {
            GraphID: ORG_ACME_GRAPH_ID,
            SourceEntityID: ACCOUNTS_ENTITY_ID,
            SourceEntity: 'CRM: Accounts',
            SourceRecordID: 'acct-acme',
            TargetEntityID: THREADS_ENTITY_ID,
            TargetEntity: 'MJ: Inbox Threads',
            TargetRecordID: 'thr-a-1',
        });
        expect((await ValidatePersonalGraphEdgeBoundaryAsync(inboundInbox, provider, 'create'))?.Message).toBe(
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
        );

        // Blocked: PersonalGraph(UserB) -> Concept inside PersonalGraph(UserA)
        const crossUserInbound = mockEdgeEntity(provider, userB, {
            GraphID: PERSONAL_GRAPH_B_ID,
            SourceEntityID: USERS_ENTITY_ID,
            SourceEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
            SourceRecordID: USER_B_ID,
            TargetEntityID: CONCEPTS_ENTITY_ID,
            TargetEntity: 'MJ: Graph Concepts',
            TargetRecordID: CONCEPT_IN_PERSONAL_A_ID,
        });
        expect((await ValidatePersonalGraphEdgeBoundaryAsync(crossUserInbound, provider, 'create'))?.Message).toBe(
            PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE,
        );
    });

    it('enforces the Unbypassable Entity-Layer Agent Binding Guard (Skill alone grants ZERO access; ReadOnly vs ReadWrite honored)', async () => {
        // 1. Unbound agent (even with an Active policy lacking personalGraphAccess opt-in) -> DENIED
        dbState.Policies.push({
            ID: 'pol-1',
            AgentID: AGENT_ID,
            UserID: USER_A_ID,
            Status: 'Active',
            Settings: JSON.stringify({ UserPolicySettings: { unrelatedFlag: true } }),
            EntityAccessRules: null,
        });
        const unboundRead = await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'read');
        expect(unboundRead.Allowed).toBe(false);
        expect(unboundRead.ErrorCode).toBe('AGENT_PERSONAL_GRAPH_NOT_BOUND');

        // PreRunView throws when unbound agent explicitly queries PersonalGraph(UserA), and PostRunView strips Personal Graphs on broad queries
        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'COS', ContextUser: userA },
            async () => {
                await expect(
                    PersonalGraphPreRunViewHook(
                        { EntityName: 'MJ: Graphs', ExtraFilter: `ID = '${PERSONAL_GRAPH_A_ID}'` },
                        userA,
                        provider,
                    ),
                ).rejects.toThrow(AgentPersonalGraphBindingError);

                const broadParams: RunViewParams = { EntityName: 'MJ: Graphs' };
                const nextParams = await PersonalGraphPreRunViewHook(broadParams, userA, provider);
                const postRes = await PersonalGraphPostRunViewHook(
                    nextParams,
                    {
                        Success: true,
                        Results: [dbState.Graphs[0], dbState.Graphs[2]],
                        RowCount: 2,
                        TotalRowCount: 2,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                    },
                    userA,
                    provider,
                );
                expect(postRes.Results).toHaveLength(1);
                expect((postRes.Results[0] as { ID: string }).ID).toBe(ORG_ACME_GRAPH_ID);

                // Direct edge write inside AgentExecutionContext throws AgentPersonalGraphBindingError
                const outboundEdge = mockEdgeEntity(provider, userA, { GraphID: PERSONAL_GRAPH_A_ID });
                await expect(
                    ValidatePersonalGraphEdgeBoundaryAsync(outboundEdge, provider, 'create'),
                ).rejects.toThrow(AgentPersonalGraphBindingError);
            },
        );

        // 2. ReadOnly binding -> read ALLOWED, write DENIED
        dbState.Policies[0]!.Settings = JSON.stringify({
            UserPolicySettings: { personalGraphAccess: 'ReadOnly' },
        });
        expect((await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'read')).Allowed).toBe(true);
        const roWrite = await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'write');
        expect(roWrite.Allowed).toBe(false);
        expect(roWrite.ErrorCode).toBe('AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND');

        // 3. ReadWrite binding (via policy OR connected account binding scope 'personal_graph:write') -> both ALLOWED
        dbState.Policies = [];
        dbState.Bindings.push({
            ID: 'bind-1',
            UserID: USER_A_ID,
            TargetEntityID: AI_AGENTS_ENTITY_ID,
            TargetRecordID: AGENT_ID,
            IsEnabled: true,
            AllowedScopesJSON: JSON.stringify(['personal_graph:write']),
        });
        expect((await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'read')).Allowed).toBe(true);
        expect((await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'write')).Allowed).toBe(true);

        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'COS', ContextUser: userA },
            async () => {
                const outboundEdge = mockEdgeEntity(provider, userA, { GraphID: PERSONAL_GRAPH_A_ID });
                expect(await ValidatePersonalGraphEdgeBoundaryAsync(outboundEdge, provider, 'create')).toBeNull();
            },
        );
    });

    it('enforces Round 1 hardening regressions (R1-H1 fail-closed unknown scope, R1-H2 null OldValue promotion, R1-H3 undirected & graph move, R1-H5 concept delete, R1-H6 permission move, R1-H7 explicit Deny)', async () => {
        // R1-H2: Promoting an existing Shared graph (OldValue = null) into a Personal Graph MUST be rejected
        const sharedGraphToPromote = {
            IsSaved: true,
            ProviderToUse: provider,
            ContextCurrentUser: userA,
            ID: ORG_ACME_GRAPH_ID,
            ScopeEntityID: USERS_ENTITY_ID,
            ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
            ScopeRecordID: USER_A_ID,
            LoadMode: 'OnDemand',
            GetFieldByName: (name: string) => {
                if (name === 'ScopeEntityID') return { OldValue: null, Value: USERS_ENTITY_ID, Dirty: true };
                if (name === 'ScopeRecordID') return { OldValue: null, Value: USER_A_ID, Dirty: true };
                return undefined;
            },
        } as unknown as MJGraphEntity;
        const promoErr = await ValidatePersonalGraphEntityWriteAsync(sharedGraphToPromote, 'update');
        expect(promoErr?.Message).toBe(PERSONAL_GRAPH_SCOPE_IMMUTABLE_MESSAGE);

        // R1-H3: Undirected edge crossing Personal Graph boundary MUST be blocked
        const undirectedPersonalEdge = mockEdgeEntity(provider, userA, {
            GraphID: PERSONAL_GRAPH_A_ID,
            SourceEntityID: USERS_ENTITY_ID,
            SourceEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
            SourceRecordID: USER_A_ID,
            TargetEntityID: ACCOUNTS_ENTITY_ID,
            TargetEntity: 'CRM: Accounts',
            TargetRecordID: 'acct-shared-1',
        });
        const undirectedErr = await ValidatePersonalGraphEdgeBoundaryAsync(
            undirectedPersonalEdge,
            provider,
            'create',
            { IsDirected: false, Name: 'RelatedTo' },
        );
        expect(undirectedErr?.Message).toBe(PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE);

        // R1-H3: Moving an edge from PersonalGraph(UserA) to Org_Acme MUST be blocked
        const movedEdge = {
            ...mockEdgeEntity(provider, userA, { GraphID: ORG_ACME_GRAPH_ID }),
            IsSaved: true,
            GetFieldByName: (name: string) =>
                name === 'GraphID' ? { OldValue: PERSONAL_GRAPH_A_ID, Value: ORG_ACME_GRAPH_ID } : undefined,
        } as unknown as MJGraphEdgeEntity;
        const moveErr = await ValidatePersonalGraphEdgeBoundaryAsync(movedEdge, provider, 'update');
        expect(moveErr?.Message).toBe(PERSONAL_GRAPH_INBOUND_EDGE_DENIED_MESSAGE);

        // R1-H5: Personal Concept delete by ReadOnly agent MUST throw AgentPersonalGraphBindingError
        dbState.Policies = [
            {
                ID: 'pol-ro',
                AgentID: AGENT_ID,
                UserID: USER_A_ID,
                Status: 'Active',
                Settings: JSON.stringify({ UserPolicySettings: { personalGraphAccess: 'ReadOnly' } }),
                EntityAccessRules: null,
            },
        ];
        const conceptEntity = {
            IsSaved: true,
            ContextCurrentUser: userA,
            ID: CONCEPT_IN_PERSONAL_A_ID,
            GraphID: PERSONAL_GRAPH_A_ID,
            GetFieldByName: (name: string) =>
                name === 'GraphID' ? { OldValue: PERSONAL_GRAPH_A_ID, Value: PERSONAL_GRAPH_A_ID } : undefined,
        } as unknown as import('@memberjunction/core-entities').MJGraphConceptEntity;
        await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_ID, AgentName: 'COS', ContextUser: userA },
            async () => {
                await expect(
                    ValidatePersonalGraphConceptWriteAsync(conceptEntity, provider, 'delete'),
                ).rejects.toThrow(AgentPersonalGraphBindingError);
            },
        );

        // R1-H6: Moving a Graph Permission onto a Personal Graph MUST be rejected
        const permOnPersonal = {
            IsSaved: true,
            ProviderToUse: provider,
            ContextCurrentUser: userA,
            GraphID: PERSONAL_GRAPH_A_ID,
            UserID: USER_B_ID,
            PermissionLevel: 'Read',
            GetFieldByName: (name: string) =>
                name === 'GraphID' ? { OldValue: ORG_ACME_GRAPH_ID, Value: PERSONAL_GRAPH_A_ID } : undefined,
        } as unknown as MJGraphPermissionEntity;
        const permErr = await ValidatePersonalGraphPermissionWriteAsync(permOnPersonal, 'update');
        expect(permErr?.Message).toBe(PERSONAL_GRAPH_SHARE_DENIED_MESSAGE);

        // R1-H7: Explicit policy 'Deny' MUST beat enabled connected-account binding
        dbState.Policies = [
            {
                ID: 'pol-deny',
                AgentID: AGENT_ID,
                UserID: USER_A_ID,
                Status: 'Active',
                Settings: JSON.stringify({ UserPolicySettings: { personalGraphAccess: 'Deny' } }),
                EntityAccessRules: null,
            },
        ];
        dbState.Bindings = [
            {
                ID: 'bind-rw',
                UserID: USER_A_ID,
                TargetEntityID: AI_AGENTS_ENTITY_ID,
                TargetRecordID: AGENT_ID,
                IsEnabled: true,
                AllowedScopesJSON: JSON.stringify(['personal_graph:write']),
            },
        ];
        const deniedRead = await CheckAgentPersonalGraphBinding(provider, userA, AGENT_ID, 'read');
        expect(deniedRead.Allowed).toBe(false);
        expect(deniedRead.ErrorCode).toBe('AGENT_PERSONAL_GRAPH_DENIED');

        // R1-H1 / R2-H14: Fail closed with exact unverified-scope refusal when GraphID cannot be positively classified
        const orphanEdge = mockEdgeEntity(provider, userA, { GraphID: '99999999-9999-4999-8999-999999999999' });
        const unknownScopeErr = await ValidatePersonalGraphEdgeBoundaryAsync(orphanEdge, provider, 'create');
        expect(unknownScopeErr?.Message).toBe(PERSONAL_GRAPH_SCOPE_UNVERIFIED_DENIED_MESSAGE);
    });
});

describe('Agent reads of Personal Graph Concepts through ResolveVisibility', () => {
    const userA = makeUser(USER_A_ID);
    const userB = makeUser(USER_B_ID);
    const systemUser = makeUser(SYSTEM_USER_ID, 'Owner');
    const conceptRef = { EntityName: 'MJ: Graph Concepts', EntityID: CONCEPTS_ENTITY_ID, RecordID: CONCEPT_IN_PERSONAL_A_ID };
    let dbState: MockDbState;
    let provider: IMetadataProvider;
    let graphReads: Array<{ UserID: string | undefined; ActiveAgentID: string | null }>;

    /** Adds what ResolveVisibility needs to the mock provider and sends every RunView through the real Personal Graph hooks. */
    function createHookedProvider(state: MockDbState): IMetadataProvider {
        const base = createMockProvider(state);
        const readable = (id: string, name: string): EntityInfo =>
            new EntityInfo({
                ID: id,
                Name: name,
                BaseTable: name,
                BaseView: `vw${name}`,
                Status: 'Active',
                EntityFields: [{ ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', Sequence: 1 }],
                EntityPermissions: [{ EntityID: id, RoleID: 'role-ui', Role: 'UI', CanRead: true, Type: 'Allow' }],
            });
        const entities = [
            ...base.Entities.filter((e) => e.Name !== 'MJ: Graph Concepts'),
            readable(CONCEPTS_ENTITY_ID, 'MJ: Graph Concepts'),
            readable(GRAPH_TYPES_ENTITY_ID, 'MJ: Graph Types'),
        ];
        const hooked = {
            ProviderType: 'Database',
            Entities: entities,
            EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        } as unknown as IMetadataProvider;
        const readRows = async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graph Types') {
                return { Success: true, Results: [{ ID: PERSONAL_GRAPH_TYPE_ID, IsCanon: false }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' };
            }
            const res = await (base as unknown as { RunView: (p: RunViewParams) => Promise<RunViewResult> }).RunView(params);
            return params.EntityName === 'MJ: Graph Concepts'
                ? { ...res, Results: res.Results.map((c) => ({ ...c, Status: 'Approved', Origin: 'Declared', ApprovalMode: null })) }
                : { ...res, Results: res.Results.map((g) => ({ Status: 'Active', GraphTypeID: PERSONAL_GRAPH_TYPE_ID, ...g })) };
        };
        const runView = async (params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graphs') {
                graphReads.push({ UserID: contextUser?.ID, ActiveAgentID: AgentExecutionContext.Instance.ActiveAgentID });
            }
            const guarded = await PersonalGraphPreRunViewHook(params, contextUser, hooked);
            return PersonalGraphPostRunViewHook(guarded, await readRows(guarded), contextUser, hooked);
        };
        return Object.assign(hooked, {
            RunView: runView,
            RunViews: (all: RunViewParams[], contextUser?: UserInfo) => Promise.all(all.map((p) => runView(p, contextUser))),
        });
    }

    function authorizeAgent(access: 'ReadOnly' | 'ReadWrite'): void {
        dbState.Policies.push({
            ID: `pol-${access}`,
            AgentID: AGENT_ID,
            UserID: USER_A_ID,
            Status: 'Active',
            Settings: JSON.stringify({ UserPolicySettings: { personalGraphAccess: access } }),
            EntityAccessRules: null,
        });
    }

    async function conceptOutcomeForAgent(user: UserInfo): Promise<string | undefined> {
        const decisions = await AgentExecutionContext.Instance.Run({ AgentID: AGENT_ID, AgentName: 'COS', ContextUser: user }, () =>
            ResolveVisibility([conceptRef], user, { Provider: provider, Caller: 'PersonalGraphSecurityAndBindingGuard.test' }),
        );
        return decisions.get(FormatVisibilityNodeKey(conceptRef, provider))?.Outcome;
    }

    beforeEach(() => {
        LoadCoreVisibilityRules();
        vi.spyOn(GraphEngine.Instance, 'Loaded', 'get').mockReturnValue(false);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_USER_ID);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        graphReads = [];
        dbState = {
            Graphs: [
                { ID: PERSONAL_GRAPH_A_ID, ScopeEntityID: USERS_ENTITY_ID, ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, ScopeRecordID: USER_A_ID, LoadMode: 'OnDemand' },
            ],
            Concepts: [{ ID: CONCEPT_IN_PERSONAL_A_ID, GraphID: PERSONAL_GRAPH_A_ID }],
            Policies: [],
            Bindings: [],
        };
        provider = createHookedProvider(dbState);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each(['ReadOnly', 'ReadWrite'] as const)('lets an agent with %s access read the owner\'s Approved concept', async (access) => {
        authorizeAgent(access);
        expect(await conceptOutcomeForAgent(userA)).toBe('Allowed');
    });

    it('reads the graph flags as the system user outside the agent context, and restores the context afterwards', async () => {
        authorizeAgent('ReadOnly');
        await AgentExecutionContext.Instance.Run({ AgentID: AGENT_ID, AgentName: 'COS', ContextUser: userA }, async () => {
            await ResolveVisibility([conceptRef], userA, { Provider: provider, Caller: 'PersonalGraphSecurityAndBindingGuard.test' });
            expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_ID);
        });
        const systemReads = graphReads.filter((r) => r.UserID === SYSTEM_USER_ID);
        expect(systemReads.length).toBeGreaterThan(0);
        expect(systemReads.every((r) => r.ActiveAgentID === null)).toBe(true);
    });

    it('keeps the graph flag read in the agent context when no system user exists and it runs as the principal', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        authorizeAgent('ReadOnly');
        expect(await conceptOutcomeForAgent(userA)).toBe('Allowed');
        const principalReads = graphReads.filter((r) => r.UserID === USER_A_ID);
        expect(principalReads.length).toBeGreaterThan(0);
        expect(principalReads.some((r) => r.ActiveAgentID === AGENT_ID)).toBe(true);
    });

    it('still hides the concept from an agent the owner never authorized', async () => {
        expect(await conceptOutcomeForAgent(userA)).toBe('Hidden');
    });

    it('still hides the concept from another user\'s agent, even one the owner authorized for themselves', async () => {
        authorizeAgent('ReadWrite');
        expect(await conceptOutcomeForAgent(userB)).toBe('Hidden');
    });
});
