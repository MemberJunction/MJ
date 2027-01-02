/**
 * Unit tests for `MJ: AI Agent Notes` read security (`AIAgentNoteReadSecurityHook`) and
 * personal-note isolation across `PreRunView`, `PostRunView`, direct `InnerLoad`, and
 * single-record GraphQL reads.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    BaseEntity,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionType,
    GetServerSecurityPredicates,
    RunView,
    UserInfo,
    UserRoleInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    AIAgentNotePostRunViewHook,
    AIAgentNotePreRunViewHook,
    CheckSingleAIAgentNoteReadAccess,
    EnforceAIAgentNoteDirectLoadVisibility,
    EvaluateAIAgentNoteRows,
    IsAIAgentNoteSecurityExemptUser,
} from '../custom/AIAgentNoteReadSecurityHook';

const USER_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const USER_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const OWNER_ID = 'cccccccc-0000-4000-8000-000000000003';
const DEV_ID = 'dddddddd-0000-4000-8000-000000000004';

const AGENT_PUBLIC = '77777777-0000-4000-8000-000000000001';
const AGENT_PRIVATE_A = '77777777-0000-4000-8000-000000000002';

const ENT_NOTES = '88888888-0000-4000-8000-000000000001';
const ENT_AGENTS = '88888888-0000-4000-8000-000000000002';
const ENT_USERS = '88888888-0000-4000-8000-000000000003';
const ENT_CONVERSATIONS = '88888888-0000-4000-8000-000000000004';
const ENT_PROJECTS = '88888888-0000-4000-8000-000000000005';
const CONV_A = '99999999-0000-4000-8000-000000000001';
const CONV_B = '99999999-0000-4000-8000-000000000002';
const PROJ_A = 'aaaaaaaa-1111-4000-8000-000000000001';
const PROJ_B = 'aaaaaaaa-1111-4000-8000-000000000002';

function makeUser(
    id: string,
    roles: Array<{ id: string; name: string }>,
    type: 'User' | 'Owner' = 'User',
): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r) => new UserRoleInfo({ UserID: id, RoleID: r.id, Role: r.name })),
    });
}

function makeProvider(dialect: 'sqlserver' | 'postgresql' = 'sqlserver'): IMetadataProvider {
    const quote = (name: string): string => (dialect === 'postgresql' ? `"${name}"` : `[${name}]`);
    const entities = [
        new EntityInfo({
            ID: ENT_NOTES,
            Name: 'MJ: AI Agent Notes',
            BaseTable: 'AIAgentNote',
            BaseView: 'vwAIAgentNotes',
            Fields: [new EntityFieldInfo({ ID: 'f1', EntityID: ENT_NOTES, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
        }),
        new EntityInfo({
            ID: ENT_AGENTS,
            Name: 'MJ: AI Agents',
            BaseTable: 'AIAgent',
            BaseView: 'vwAIAgents',
            Fields: [new EntityFieldInfo({ ID: 'f2', EntityID: ENT_AGENTS, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
        }),
        new EntityInfo({
            ID: ENT_USERS,
            Name: 'MJ: Users',
            BaseTable: 'User',
            BaseView: 'vwUsers',
            Fields: [new EntityFieldInfo({ ID: 'f3', EntityID: ENT_USERS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
        }),
        new EntityInfo({
            ID: ENT_CONVERSATIONS,
            Name: 'MJ: Conversations',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Fields: [new EntityFieldInfo({ ID: 'f4', EntityID: ENT_CONVERSATIONS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
        }),
        new EntityInfo({
            ID: ENT_PROJECTS,
            Name: 'MJ: Projects',
            BaseTable: 'Project',
            BaseView: 'vwProjects',
            Fields: [new EntityFieldInfo({ ID: 'f5', EntityID: ENT_PROJECTS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 })],
        }),
    ];
    const obj = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    Object.defineProperty(obj, 'ProviderType', { value: 'Database', configurable: true });
    Object.defineProperty(obj, 'Entities', { value: entities, configurable: true });
    Object.defineProperty(obj, 'QuoteIdentifier', { value: quote, configurable: true });
    Object.defineProperty(obj, 'EntityByID', {
        value: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        configurable: true,
    });
    Object.defineProperty(obj, 'EntityByName', {
        value: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        configurable: true,
    });
    return obj as unknown as IMetadataProvider;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('AIAgentNoteReadSecurityHook', () => {
    const userB = makeUser(USER_B, [{ id: 'role-ui', name: 'UI' }], 'User');
    const owner = makeUser(OWNER_ID, [{ id: 'role-ui', name: 'UI' }], 'Owner');
    const developer = makeUser(DEV_ID, [{ id: 'role-dev', name: 'Developer' }], 'User');
    const integration = makeUser('dddddddd-0000-4000-8000-000000000005', [{ id: 'role-int', name: 'Integration' }], 'User');
    const systemRoleUser = makeUser('dddddddd-0000-4000-8000-000000000006', [{ id: 'role-sys', name: 'System' }], 'User');

    it('identifies exempt vs non-exempt principals accurately (P1-6: only Owner/System, NOT Developer/Integration)', () => {
        expect(IsAIAgentNoteSecurityExemptUser(userB)).toBe(false);
        expect(IsAIAgentNoteSecurityExemptUser(owner)).toBe(true);
        expect(IsAIAgentNoteSecurityExemptUser(systemRoleUser)).toBe(true);
        expect(IsAIAgentNoteSecurityExemptUser(developer)).toBe(false);
        expect(IsAIAgentNoteSecurityExemptUser(integration)).toBe(false);
        expect(IsAIAgentNoteSecurityExemptUser(null)).toBe(false);
    });

    it('pushes dialect-quoted SQL UserID/NULL predicate in PreRunView for UI and Developer users and skips for Owner/System', async () => {
        const msProvider = makeProvider('sqlserver');
        const msUpdated = await AIAgentNotePreRunViewHook(
            { EntityName: 'MJ: AI Agent Notes', Fields: ['ID', 'Note'], ResultType: 'simple' },
            userB,
            msProvider,
        );
        expect(GetServerSecurityPredicates(msUpdated)).toEqual([`([UserID] = '${USER_B}' OR [UserID] IS NULL)`]);
        expect(msUpdated.Fields).toEqual([
            'ID',
            'Note',
            'UserID',
            'AgentID',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'SourceConversationID',
        ]);

        const pgProvider = makeProvider('postgresql');
        const pgUpdated = await AIAgentNotePreRunViewHook(
            { EntityName: 'MJ: AI Agent Notes' },
            userB,
            pgProvider,
        );
        expect(GetServerSecurityPredicates(pgUpdated)).toEqual([`("UserID" = '${USER_B}' OR "UserID" IS NULL)`]);

        const ownerUpdated = await AIAgentNotePreRunViewHook({ EntityName: 'MJ: AI Agent Notes' }, owner, msProvider);
        expect(GetServerSecurityPredicates(ownerUpdated)).toEqual([]);

        const devUpdated = await AIAgentNotePreRunViewHook({ EntityName: 'MJ: AI Agent Notes' }, developer, msProvider);
        expect(GetServerSecurityPredicates(devUpdated)).toEqual([`([UserID] = '${DEV_ID}' OR [UserID] IS NULL)`]);
    });

    it('keeps own notes, global notes, and readable-agent shared notes while dropping another user personal notes and private-agent notes', async () => {
        const provider = makeProvider('sqlserver');
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async (params: RunViewParams[]) => {
                expect(params[0].EntityName).toBe('MJ: AI Agents');
                return [{ Success: true, Results: [{ ID: AGENT_PUBLIC }], RowCount: 1, TotalRowCount: 1 }];
            },
        } as unknown as RunView);

        const rows = [
            { ID: 'n-own', UserID: USER_B.toUpperCase(), AgentID: AGENT_PRIVATE_A, Note: 'User B own note' },
            { ID: 'n-other', UserID: USER_A, AgentID: AGENT_PUBLIC, Note: 'User A private memory' },
            { ID: 'n-global', UserID: null, AgentID: null, Note: 'Global org note' },
            { ID: 'n-shared-agent', UserID: null, AgentID: AGENT_PUBLIC, Note: 'Shared catalog agent note' },
            { ID: 'n-private-agent', UserID: null, AgentID: AGENT_PRIVATE_A, Note: 'User A private derived agent note' },
        ];

        const decisions = await EvaluateAIAgentNoteRows(rows, { EntityName: 'MJ: AI Agent Notes' }, userB, provider);
        expect(decisions.map((d) => d.Action)).toEqual(['Keep', 'Drop', 'Keep', 'Keep', 'Drop']);
    });

    it('fails closed on shared-agent notes when MJ: AI Agents verification fails', async () => {
        const provider = makeProvider('sqlserver');
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => {
                throw new Error('DB unavailable');
            },
        } as unknown as RunView);

        const rows = [
            { ID: 'n-own', UserID: USER_B, AgentID: null },
            { ID: 'n-agent', UserID: null, AgentID: AGENT_PUBLIC },
        ];
        const decisions = await EvaluateAIAgentNoteRows(rows, { EntityName: 'MJ: AI Agent Notes' }, userB, provider);
        expect(decisions.map((d) => d.Action)).toEqual(['Keep', 'Drop']);
    });

    it('filters PostRunView rows and strips synthetic Fields cleanly', async () => {
        const provider = makeProvider('sqlserver');
        const params: RunViewParams = {
            EntityName: 'MJ: AI Agent Notes',
            Fields: ['ID', 'Note'],
            ResultType: 'simple',
        };
        const updated = await AIAgentNotePreRunViewHook(params, userB, provider);
        const post = await AIAgentNotePostRunViewHook(
            updated,
            {
                Success: true,
                Results: [
                    { ID: 'n-a', Note: 'User A secret', UserID: USER_A, AgentID: null },
                    { ID: 'n-b', Note: 'User B memory', UserID: USER_B, AgentID: null },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            userB,
            provider,
        );
        expect(post.Results).toEqual([{ ID: 'n-b', Note: 'User B memory' }]);
        expect(post.RowCount).toBe(1);
        expect(post.TotalRowCount).toBe(1);
    });

    it('enforces direct InnerLoad and single-record GraphQL checks', async () => {
        const provider = makeProvider('sqlserver');
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [{ ID: AGENT_PUBLIC }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const makeMockNoteEntity = (values: Record<string, unknown>) => {
            const fields = Object.entries(values).map(([Name, Value]) => ({ Name, Value }));
            const entity = Object.create(BaseEntity.prototype) as BaseEntity & { ResetCalled: boolean };
            entity.ResetCalled = false;
            Object.defineProperty(entity, 'GetFieldByName', {
                value: (name: string) => fields.find((f) => f.Name.toLowerCase() === name.toLowerCase()),
                configurable: true,
            });
            Object.defineProperty(entity, 'NewRecord', {
                value: () => {
                    entity.ResetCalled = true;
                },
                configurable: true,
            });
            return entity;
        };

        const otherNote = makeMockNoteEntity({ ID: 'n-a', UserID: USER_A, AgentID: null });
        expect(await EnforceAIAgentNoteDirectLoadVisibility(otherNote, userB, provider)).toBe(false);
        expect(otherNote.ResetCalled).toBe(true);

        const ownNote = makeMockNoteEntity({ ID: 'n-b', UserID: USER_B, AgentID: null });
        expect(await EnforceAIAgentNoteDirectLoadVisibility(ownNote, userB, provider)).toBe(true);
        expect(ownNote.ResetCalled).toBe(false);

        expect(
            await CheckSingleAIAgentNoteReadAccess(provider, userB, 'MJ: AI Agent Notes', {
                ID: 'n-a',
                UserID: USER_A,
                AgentID: null,
            }),
        ).toBe(false);

        expect(
            await CheckSingleAIAgentNoteReadAccess(provider, userB, 'MJ: AI Agent Notes', {
                ID: 'n-priv-agent',
                UserID: null,
                AgentID: AGENT_PRIVATE_A,
            }),
        ).toBe(false);

        expect(
            await CheckSingleAIAgentNoteReadAccess(provider, userB, 'MJ: AI Agent Notes', {
                ID: 'n-pub-agent',
                UserID: null,
                AgentID: AGENT_PUBLIC,
            }),
        ).toBe(true);

        expect(
            await CheckSingleAIAgentNoteReadAccess(provider, developer, 'MJ: AI Agent Notes', {
                ID: 'n-a',
                UserID: USER_A,
                AgentID: null,
            }),
        ).toBe(false);

        expect(
            await CheckSingleAIAgentNoteReadAccess(provider, owner, 'MJ: AI Agent Notes', {
                ID: 'n-a',
                UserID: USER_A,
                AgentID: null,
            }),
        ).toBe(true);
    });

    it('bypasses Fields widening and 5000-row count probes in CreateProtectedEntityReadHooks only for Owner and System principals (P1-6)', async () => {
        const provider = makeProvider('sqlserver');
        const runViewSpy = vi.fn();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewSpy,
            RunViews: runViewSpy,
        } as unknown as RunView);

        for (const exemptUser of [owner, systemRoleUser]) {
            const narrowParams: RunViewParams = {
                EntityName: 'MJ: AI Agent Notes',
                Fields: ['ID', 'Note'],
                ResultType: 'simple',
            };
            const pre = await AIAgentNotePreRunViewHook(narrowParams, exemptUser, provider);
            expect(GetServerSecurityPredicates(pre)).toEqual([]);
            expect(pre.Fields).toEqual(['ID', 'Note']);

            const countPost = await AIAgentNotePostRunViewHook(
                { EntityName: 'MJ: AI Agent Notes', ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 50000, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
                exemptUser,
                provider,
            );
            expect(countPost.Success).toBe(true);
            expect(countPost.TotalRowCount).toBe(50000);
        }
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('F-03: blocks UserID=NULL returning-visitor recaps and scoped notes when caller cannot read SourceConversationID or PrimaryScopeRecordID', async () => {
        const provider = makeProvider('sqlserver');
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async (paramsList: RunViewParams[]) =>
                paramsList.map((params) => {
                    if (params.EntityName === 'MJ: AI Agents') {
                        return { Success: true, Results: [{ ID: AGENT_PUBLIC }], RowCount: 1, TotalRowCount: 1 };
                    }
                    if (params.EntityName === 'MJ: Conversations') {
                        return { Success: true, Results: [{ ID: CONV_B }], RowCount: 1, TotalRowCount: 1 };
                    }
                    if (params.EntityName === 'MJ: Projects') {
                        return { Success: true, Results: [{ ID: PROJ_B }], RowCount: 1, TotalRowCount: 1 };
                    }
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
                }),
        } as unknown as RunView);

        const rows = [
            // 0: Returning-visitor recap of Victim A's private conversation (scoped to User A) -> DROP
            { ID: 'n-recap-victim-user', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_USERS, PrimaryScopeRecordID: USER_A, SourceConversationID: CONV_A },
            // 1: Returning-visitor recap of anonymous visitor's conversation -> DROP
            { ID: 'n-recap-anon', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_CONVERSATIONS, PrimaryScopeRecordID: CONV_A, SourceConversationID: CONV_A },
            // 2: Opaque entity-less visitor scope key -> DROP
            { ID: 'n-opaque-scope', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: null, PrimaryScopeRecordID: 'visitor-abc-123', SourceConversationID: null },
            // 3: Readable project scope BUT unreadable SourceConversationID -> DROP (AND semantics)
            { ID: 'n-mixed-scope', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_PROJECTS, PrimaryScopeRecordID: PROJ_B, SourceConversationID: CONV_A },
            // 4: Unreadable project scope (no SourceConversationID) -> DROP
            { ID: 'n-unreadable-proj', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_PROJECTS, PrimaryScopeRecordID: PROJ_A, SourceConversationID: null },
            // 5: Caller's own readable SourceConversationID + own User scope -> KEEP
            { ID: 'n-own-recap', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_USERS, PrimaryScopeRecordID: USER_B, SourceConversationID: CONV_B },
            // 6: Readable project scope + readable SourceConversationID -> KEEP
            { ID: 'n-readable-proj', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: ENT_PROJECTS, PrimaryScopeRecordID: PROJ_B, SourceConversationID: CONV_B },
            // 7: Unscoped shared catalog agent note -> KEEP
            { ID: 'n-catalog-shared', UserID: null, AgentID: AGENT_PUBLIC, PrimaryScopeEntityID: null, PrimaryScopeRecordID: null, SourceConversationID: null },
        ];

        const decisions = await EvaluateAIAgentNoteRows(rows, { EntityName: 'MJ: AI Agent Notes' }, userB, provider);
        expect(decisions.map((d) => d.Action)).toEqual([
            'Drop',
            'Drop',
            'Drop',
            'Drop',
            'Drop',
            'Keep',
            'Keep',
            'Keep',
        ]);
    });

    it('P1-4: does not exempt session-restricted or anonymous Owners in PreRunView, PostRunView, or EnforceDirectLoad', async () => {
        const provider = makeProvider('sqlserver');

        const apiKeyRestrictedOwner = makeUser(OWNER_ID, [{ id: 'role-ui', name: 'UI' }], 'Owner');
        apiKeyRestrictedOwner.APIKeyRowFilters = [
            {
                EntityID: ENT_NOTES,
                PermissionType: EntityPermissionType.Read,
                FilterID: '44444444-4444-4444-8444-444444444499',
            },
        ];

        const impersonatedOwner = makeUser(OWNER_ID, [{ id: 'role-ui', name: 'UI' }], 'Owner');
        impersonatedOwner.ImpersonationContext = {
            ActorUserID: USER_A,
            TargetUserID: OWNER_ID,
            APIKeyID: '44444444-4444-4444-8444-444444444498',
            ScopeMode: 'targetWithinActor',
        };

        const anonymousOwner = makeUser(OWNER_ID, [{ id: 'role-ui', name: 'UI' }], 'Owner');
        anonymousOwner.IsMagicLinkAnonymous = true;

        for (const restrictedPrincipal of [apiKeyRestrictedOwner, impersonatedOwner, anonymousOwner]) {
            expect(IsAIAgentNoteSecurityExemptUser(restrictedPrincipal)).toBe(false);

            // 1. PreRunView must NOT short-circuit via ExemptOwners: must push SQL predicate and widen narrow Fields
            const preParams: RunViewParams = {
                EntityName: 'MJ: AI Agent Notes',
                Fields: ['ID', 'Note'],
                ResultType: 'simple',
            };
            const pre = await AIAgentNotePreRunViewHook(preParams, restrictedPrincipal, provider);
            expect(GetServerSecurityPredicates(pre)).toEqual([`([UserID] = '${OWNER_ID}' OR [UserID] IS NULL)`]);
            expect(pre.Fields).toEqual([
                'ID',
                'Note',
                'UserID',
                'AgentID',
                'PrimaryScopeEntityID',
                'PrimaryScopeRecordID',
                'SourceConversationID',
            ]);

            // 2. PostRunView must NOT short-circuit: must drop USER_A's personal note and strip synthetic fields
            const post = await AIAgentNotePostRunViewHook(
                pre,
                {
                    Success: true,
                    Results: [
                        { ID: 'n-other', Note: 'User A secret', UserID: USER_A, AgentID: null },
                        { ID: 'n-own', Note: 'Owner own note', UserID: OWNER_ID, AgentID: null },
                    ],
                    RowCount: 2,
                    TotalRowCount: 2,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                    UserViewRunID: '',
                },
                restrictedPrincipal,
                provider,
            );
            expect(post.Results).toEqual([{ ID: 'n-own', Note: 'Owner own note' }]);
            expect(post.RowCount).toBe(1);
            expect(post.TotalRowCount).toBe(1);

            // 3. Direct InnerLoad must NOT short-circuit: must reject USER_A's note and call NewRecord()
            const fields = [
                { Name: 'ID', Value: 'n-other' },
                { Name: 'UserID', Value: USER_A },
                { Name: 'AgentID', Value: null },
            ];
            const mockNote = Object.create(BaseEntity.prototype) as BaseEntity & { ResetCalled: boolean };
            mockNote.ResetCalled = false;
            Object.defineProperty(mockNote, 'GetFieldByName', {
                value: (name: string) => fields.find((f) => f.Name.toLowerCase() === name.toLowerCase()),
                configurable: true,
            });
            Object.defineProperty(mockNote, 'NewRecord', {
                value: () => {
                    mockNote.ResetCalled = true;
                },
                configurable: true,
            });
            expect(await EnforceAIAgentNoteDirectLoadVisibility(mockNote, restrictedPrincipal, provider)).toBe(false);
            expect(mockNote.ResetCalled).toBe(true);
        }
    });
});
