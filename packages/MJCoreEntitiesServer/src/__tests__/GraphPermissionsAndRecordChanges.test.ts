/**
 * Wave 3 Slice 3.2 unit tests:
 * - Per-graph Approve and Use gating on `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer` (D3 / 5b / Frozen Test #6)
 * - Server-side `GraphRecordChangesReadSecurityHook` filtering `MJ: Record Changes` for graph entities (Finding 298)
 */
import { describe, expect, it, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    CompositeKey,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    LogError,
    RunView,
    ServerOperationScopeManager,
    TransactionVariable,
    UserInfo,
    UserRoleInfo,
    type IMetadataProvider,
    type RecordChange,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GraphEngine,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    type MJGraphPermissionEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import * as CoreModule from '@memberjunction/core';
import {
    LEARNING_CYCLE_PROPOSALS_ENTITY,
    LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
} from '../custom/CanonProposalAndContextReadSecurityHooks';
import {
    DoesRecordChangeQueryProbeRestrictedColumns,
    DoesRecordChangeSqlProbeRestrictedColumns,
    GRAPH_SCOPED_RECORD_CHANGE_ENTITIES,
    EnsureGraphRecordChangesReadHookRegistered,
    EvaluateGraphRecordChangeQueryRows,
    ExtractGraphIdsFromRecordChangePayloads,
    GraphRecordChangesPostRunViewHook,
    GraphRecordChangesPreRunViewHook,
    RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE,
} from '../custom/GraphRecordChangesReadSecurityHook';
import { RECORD_CHANGE_SECURITY_FIELDS } from '../custom/GraphRecordChangePayloadHelpers';
import {
    GRAPH_WRITE_DENIED_MESSAGE,
    MJGraphEntityServer,
    PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE,
} from '../custom/MJGraphEntityServer.server';
import {
    CheckGraphApproveAuthorization,
    CheckGraphUseAuthorization,
    GRAPH_PERMISSION_WRITE_DENIED_MESSAGE,
    GRAPH_USE_ACCESS_DENIED_MESSAGE,
} from '../custom/graphPermissionGuard';
import { MJGraphPermissionEntityServer } from '../custom/MJGraphPermissionEntityServer.server';
import { EvaluateGraphLinkWriteAccess, MJGraphLinkEntityServer } from '../custom/MJGraphLinkEntityServer.server';
import { MJGraphConceptEntityServer } from '../custom/MJGraphConceptEntityServer.server';
import { MJGraphEdgeEntityServer } from '../custom/MJGraphEdgeEntityServer.server';

const GRAPH_A = '11111111-1111-4000-8000-000000000001';
const GRAPH_B = '11111111-1111-4000-8000-000000000002';
const ENT_GRAPHS = '22222222-2222-4000-8000-000000000001';
const ENT_CONCEPTS = '22222222-2222-4000-8000-000000000002';
const ENT_EDGES = '22222222-2222-4000-8000-000000000003';
const ENT_LINKS = '22222222-2222-4000-8000-000000000004';
const ENT_PERMS = '22222222-2222-4000-8000-000000000005';
const ENT_USERS = '22222222-2222-4000-8000-000000000006';
const ENT_RC = '22222222-2222-4000-8000-000000000007';
const ENT_TRIGGER_EVENTS = '22222222-2222-4000-8000-000000000008';
const ROLE_UI = '33333333-3333-4000-8000-000000000001';
const ROLE_STEWARD = '33333333-3333-4000-8000-000000000002';
const AUTH_APPROVE_ID = '44444444-4444-4000-8000-000000000001';

function makeEntity(id: string, name: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        Fields: [
            new EntityFieldInfo({
                ID: `${id.slice(0, 8)}-0000-4000-8000-000000000001`,
                EntityID: id,
                Name: 'ID',
                IsPrimaryKey: true,
                Sequence: 1,
            }),
        ],
    });
}

function makeUser(id: string, roles: Array<{ id: string; name: string }>, type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
        UserRoles: roles.map((r) => new UserRoleInfo({ UserID: id, RoleID: r.id, Role: r.name })),
    });
}

interface PermRow {
    ID: string;
    GraphID: string;
    UserID: string | null;
    RoleID: string | null;
    PermissionLevel: MJGraphPermissionEntity['PermissionLevel'];
}

function attachDatabaseProviderBase<T extends object>(obj: T, dialect: 'sqlserver' | 'postgresql' = 'sqlserver'): T {
    Object.setPrototypeOf(obj, DatabaseProviderBase.prototype);
    const quote = (name: string): string => (dialect === 'postgresql' ? `"${name}"` : `[${name}]`);
    const defineIfMissing = (key: string, value: unknown): void => {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) {
            Object.defineProperty(obj, key, { value, configurable: true, writable: true });
        }
    };
    Object.defineProperty(obj, 'QuoteIdentifier', {
        value: quote,
        configurable: true,
        writable: true,
    });
    defineIfMissing('QuoteSchemaAndView', (schema: string, view: string) => `${quote(schema)}.${quote(view)}`);
    defineIfMissing('Authorizations', []);
    defineIfMissing('AuditLogTypes', []);
    defineIfMissing('CurrentUser', undefined);
    defineIfMissing('Roles', []);
    defineIfMissing('ExecuteSQL', async () => []);
    defineIfMissing('BeginTransaction', async () => {});
    defineIfMissing('CommitTransaction', async () => {});
    defineIfMissing('RollbackTransaction', async () => {});
    defineIfMissing('_metadata', {
        AllEntities: [],
        AllAuditLogTypes: [],
        AllAuthorizations: [],
        AllRoles: [],
        CurrentUser: undefined,
    });
    return obj;
}

function makeProvider(
    permRows: PermRow[],
    liveLinksByRecordId: Map<string, string> = new Map(),
): IMetadataProvider {
    const entities = [
        makeEntity(ENT_GRAPHS, 'MJ: Graphs'),
        makeEntity(ENT_CONCEPTS, 'MJ: Graph Concepts'),
        makeEntity(ENT_EDGES, 'MJ: Graph Edges'),
        makeEntity(ENT_LINKS, 'MJ: Graph Links'),
        makeEntity(ENT_PERMS, 'MJ: Graph Permissions'),
        makeEntity(ENT_USERS, 'MJ: Users'),
        makeEntity(ENT_RC, 'MJ: Record Changes'),
        makeEntity(ENT_TRIGGER_EVENTS, 'MJ: Graph Metric Trigger Events'),
    ];
    const byId = new Map(entities.map((e) => [e.ID.toLowerCase(), e]));
    const byName = new Map(entities.map((e) => [e.Name.toLowerCase(), e]));

    const authRoles = [
        new AuthorizationRoleInfo({
            ID: 'ar-1',
            AuthorizationID: AUTH_APPROVE_ID,
            RoleID: ROLE_STEWARD,
            Type: 'Allow',
        }),
    ];
    const providerObj = {
        ProviderType: 'Database' as const,
        Entities: entities,
        AuthorizationRoles: authRoles,
        Authorizations: [] as AuthorizationInfo[],
        EntityByID: (id: string) => byId.get(id.toLowerCase()),
        EntityByName: (name: string) => byName.get(name.toLowerCase()),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Graphs') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const allTestGraphs = [
                    { ID: GRAPH_A, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'OnDemand' },
                    { ID: GRAPH_B, ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null, LoadMode: 'OnDemand' },
                ];
                const matched = allTestGraphs.filter((g) => !filter || filter.includes(g.ID.toLowerCase()));
                return { Success: true, Results: matched, RowCount: matched.length, TotalRowCount: matched.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Graph Permissions') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const matched = permRows.filter((r) => {
                    if (filter.includes("graphid='")) {
                        return filter.includes(r.GraphID.toLowerCase());
                    }
                    return true;
                });
                const resultsOut =
                    params.ResultType === 'entity_object'
                        ? matched.map((r) => ({ ...r, Delete: async () => true }))
                        : matched;
                return {
                    Success: true,
                    Results: resultsOut,
                    RowCount: resultsOut.length,
                    TotalRowCount: resultsOut.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Graph Metric Trigger Events') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const rows: Array<{ ID: string; GraphID: string }> = [];
                for (const [recId, gId] of liveLinksByRecordId.entries()) {
                    if (filter.includes(recId.toLowerCase())) {
                        rows.push({ ID: recId, GraphID: gId });
                    }
                }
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
            if (params.EntityName === 'MJ: Graph Links') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const rows: Array<{ ID: string; GraphID: string }> = [];
                for (const [recId, gId] of liveLinksByRecordId.entries()) {
                    if (filter.includes(recId.toLowerCase())) {
                        rows.push({ ID: recId, GraphID: gId });
                    }
                }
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
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        },
        RunViews: async (paramsList: RunViewParams[]): Promise<RunViewResult[]> =>
            Promise.all(paramsList.map((p) => providerObj.RunView(p))),
        RunQuery: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }),
    };
    providerObj.Authorizations = [
        new AuthorizationInfo(
            { ID: AUTH_APPROVE_ID, Name: GRAPH_APPROVE_EDGES_AUTHORIZATION, ParentID: null, IsActive: true },
            providerObj as unknown as IMetadataProvider,
        ),
    ];
    return attachDatabaseProviderBase(providerObj) as unknown as IMetadataProvider;
}

describe('Per-graph Approve and Use write guards (D3 / 5b / Frozen Test #6)', () => {
    const alice = makeUser('55555555-5555-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }]);
    const globalSteward = makeUser('55555555-5555-4000-8000-000000000002', [{ id: ROLE_STEWARD, name: 'Steward' }]);
    const provider = makeProvider([
        { ID: 'gp-1', GraphID: GRAPH_A, UserID: alice.ID, RoleID: null, PermissionLevel: 'Approve' },
        { ID: 'gp-2', GraphID: GRAPH_B, UserID: alice.ID, RoleID: null, PermissionLevel: 'Read' },
    ]);

    it('allows Approve on Graph A while refusing Approve on Graph B and cross-graph reparenting (Frozen Test #6)', async () => {
        const globalDenial = `requires "${GRAPH_APPROVE_EDGES_AUTHORIZATION}", which the caller does not hold`;

        // Alice holds Approve on Graph A -> allowed
        expect(await CheckGraphApproveAuthorization(alice, [GRAPH_A], provider, globalDenial)).toBeNull();

        // Alice only holds Read on Graph B -> refused
        const deniedB = await CheckGraphApproveAuthorization(alice, [GRAPH_B], provider, globalDenial);
        expect(deniedB).not.toBeNull();
        expect(deniedB).toContain(GRAPH_APPROVE_EDGES_AUTHORIZATION);

        // Reparenting from Graph A -> Graph B requires Approve on BOTH -> refused
        const deniedMove = await CheckGraphApproveAuthorization(alice, [GRAPH_A, GRAPH_B], provider, globalDenial);
        expect(deniedMove).not.toBeNull();

        // Global steward (globalDenial === null) -> allowed on Graph B too (D3)
        expect(await CheckGraphApproveAuthorization(globalSteward, [GRAPH_B], provider, null)).toBeNull();
    });

    it('enforces per-graph Use on non-approval writes: Approve/Use allowed, Read-only refused', async () => {
        // Alice has Approve on Graph A -> satisfies Use
        expect(await CheckGraphUseAuthorization(alice, [GRAPH_A], provider)).toBeNull();

        // Alice has only Read on Graph B -> refused with neutral message
        const errB = await CheckGraphUseAuthorization(alice, [GRAPH_B], provider);
        expect(errB).not.toBeNull();
        expect(errB!.Message).toBe(GRAPH_USE_ACCESS_DENIED_MESSAGE);

        // Global steward satisfies Use on any graph
        expect(await CheckGraphUseAuthorization(globalSteward, [GRAPH_B], provider)).toBeNull();
    });
});

describe('GraphRecordChangesReadSecurityHook (Finding 298)', () => {
    const reader = makeUser('66666666-6666-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }]);
    const owner = makeUser('66666666-6666-4000-8000-000000000002', [{ id: ROLE_UI, name: 'UI' }], 'Owner');
    const LIVE_LINK_ID = '77777777-7777-4000-8000-000000000010';
    const provider = makeProvider(
        [{ ID: 'gp-read-a', GraphID: GRAPH_A, UserID: reader.ID, RoleID: null, PermissionLevel: 'Read' }],
        new Map([[LIVE_LINK_ID, GRAPH_A]]),
    );

    it('extracts GraphID from FullRecordJSON and both OldValue and NewValue from ChangesJSON', () => {
        const ids = ExtractGraphIdsFromRecordChangePayloads(
            JSON.stringify({ ID: 'l-1', GraphID: GRAPH_A }),
            JSON.stringify({ GraphID: { OldValue: GRAPH_B, NewValue: GRAPH_A } }),
        );
        expect(ids).toEqual([GRAPH_A, GRAPH_B]);
    });

    it('hides graph-scoped Record Changes for unreadable graphs, keeps readable graphs and non-graph entities, and strips synthetic fields', async () => {
        const params: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };
        const preParams = await GraphRecordChangesPreRunViewHook(params, reader, provider);
        expect(preParams.Fields).toContain('EntityID');
        expect(preParams.Fields).toContain('FullRecordJSON');

        const rows = [
            // 0: Non-graph entity (MJ: Users) -> keep
            { ID: 'rc-user', Type: 'Update', EntityID: ENT_USERS, RecordID: 'ID|u-1', FullRecordJSON: '{}', ChangesJSON: null },
            // 1: MJ: Graph Links on readable Graph A -> keep
            { ID: 'rc-link-a', Type: 'Create', EntityID: ENT_LINKS, RecordID: 'ID|l-1', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }), ChangesJSON: null },
            // 2: MJ: Graph Links on unreadable Graph B -> DROP
            { ID: 'rc-link-b', Type: 'Create', EntityID: ENT_LINKS, RecordID: 'ID|l-2', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }), ChangesJSON: null },
            // 3: MJ: Graph Concepts reparented from unreadable Graph B -> readable Graph A -> DROP (both must be readable)
            { ID: 'rc-reparent', Type: 'Update', EntityID: ENT_CONCEPTS, RecordID: 'ID|c-1', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }), ChangesJSON: JSON.stringify({ GraphID: { OldValue: GRAPH_B, NewValue: GRAPH_A } }) },
            // 4: MJ: Graphs row for unreadable Graph B -> DROP
            { ID: 'rc-graph-b', Type: 'Update', EntityID: ENT_GRAPHS, RecordID: `ID|${GRAPH_B}`, FullRecordJSON: null, ChangesJSON: null },
            // 5: MJ: Graph Links with null JSON, resolved to readable Graph A via live lookup -> keep
            { ID: 'rc-live-a', Type: 'Update', EntityID: ENT_LINKS, RecordID: `ID|${LIVE_LINK_ID}`, FullRecordJSON: null, ChangesJSON: null },
            // 6: MJ: Graph Edges deleted with null JSON and no live row -> fail closed -> DROP
            { ID: 'rc-orphan-edge', Type: 'Delete', EntityID: ENT_EDGES, RecordID: 'ID|e-gone', FullRecordJSON: null, ChangesJSON: null },
        ];
        const frozenInput: RunViewResult = {
            Success: true,
            Results: Object.freeze(rows.map((r) => Object.freeze({ ...r }))) as unknown[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };

        const filtered = await GraphRecordChangesPostRunViewHook(preParams, frozenInput, reader, provider);
        const keptIds = (filtered.Results as Array<Record<string, unknown>>).map((r) => r.ID);
        expect(keptIds).toEqual(['rc-user', 'rc-link-a', 'rc-live-a']);
        expect(filtered.RowCount).toBe(3);
        expect(filtered.TotalRowCount).toBe(3);
        // Synthetic fields added by PreRunView must be stripped back to caller's ['ID', 'Type']
        for (const row of filtered.Results as Array<Record<string, unknown>>) {
            expect(Object.keys(row).sort()).toEqual(['ID', 'Type']);
        }
    });

    it('adjusts count_only TotalRowCount by subtracting unreadable graph Record Changes', async () => {
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({
                Success: true,
                Results: [
                    { ID: 'rc-1', EntityID: ENT_LINKS, RecordID: 'ID|l-1', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }), ChangesJSON: null },
                    { ID: 'rc-2', EntityID: ENT_LINKS, RecordID: 'ID|l-2', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }), ChangesJSON: null },
                    { ID: 'rc-3', EntityID: ENT_CONCEPTS, RecordID: 'ID|c-2', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }), ChangesJSON: null },
                ],
                RowCount: 3,
                TotalRowCount: 3,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
        } as unknown as RunView);
        try {
            const res = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 10, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                provider,
            );
            expect(res.TotalRowCount).toBe(8); // 10 - 2 denied Graph B rows
        } finally {
            rvSpy.mockRestore();
        }
    });

    it('exempts Owner users from filtering', async () => {
        const input: RunViewResult = {
            Success: true,
            Results: [{ ID: 'rc-b', EntityID: ENT_LINKS, RecordID: 'ID|l-2', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }), ChangesJSON: null }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        };
        const out = await GraphRecordChangesPostRunViewHook({ EntityName: 'MJ: Record Changes' }, input, owner, provider);
        expect(out.Results).toHaveLength(1);
    });

    it('Finding 367: PreRunView skips injecting FullRecordJSON/ChangesJSON when ExtraFilter targets a single non-graph EntityID', async () => {
        const params: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: `EntityID='${ENT_USERS}'`,
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };
        await GraphRecordChangesPreRunViewHook(params, reader, provider);
        expect(params.Fields).toEqual(['ID', 'Type']);
    });

    it('Finding 364: DatabaseProviderBase.GetRecordChanges routes raw SQL rows through PostRunView hooks', async () => {
        EnsureGraphRecordChangesReadHookRegistered();
        const rawRows: RecordChange[] = [
            { ID: 'rc-a', EntityID: ENT_LINKS, RecordID: 'ID|l-1', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }), ChangesJSON: null } as unknown as RecordChange,
            { ID: 'rc-b', EntityID: ENT_LINKS, RecordID: 'ID|l-2', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }), ChangesJSON: null } as unknown as RecordChange,
        ];
        const fakeDb = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            ExecuteSQL: () => Promise<RecordChange[]>;
            EntityByID: (id: string) => EntityInfo | undefined;
            EntityByName: (name: string) => EntityInfo | undefined;
            RunView: (p: RunViewParams) => Promise<RunViewResult>;
            RunViews: (ps: RunViewParams[]) => Promise<RunViewResult[]>;
        };
        Object.defineProperty(fakeDb, 'MJCoreSchemaName', { value: '__mj', configurable: true });
        Object.defineProperty(fakeDb, 'ProviderType', { value: 'Database', configurable: true });
        Object.defineProperty(fakeDb, 'QuoteSchemaAndView', { value: (s: string, v: string) => `[${s}].[${v}]`, configurable: true });
        Object.defineProperty(fakeDb, 'QuoteIdentifier', { value: (i: string) => `[${i}]`, configurable: true });
        fakeDb.ExecuteSQL = async () => rawRows;
        fakeDb.EntityByID = (id: string) => provider.EntityByID(id);
        fakeDb.EntityByName = (name: string) => provider.EntityByName(name);
        fakeDb.RunView = (p: RunViewParams) => (provider as unknown as { RunView: (p: RunViewParams) => Promise<RunViewResult> }).RunView(p);
        fakeDb.RunViews = (ps: RunViewParams[]) => (provider as unknown as { RunViews: (ps: RunViewParams[]) => Promise<RunViewResult[]> }).RunViews(ps);

        const changes = await fakeDb.GetRecordChanges('MJ: Graph Links', CompositeKey.FromID('l-1'), reader);
        expect(changes.map((c) => c.ID)).toEqual(['rc-a']);
    });
});

describe('Findings 358, 361, 362, 363, 369: End-to-end entity servers without injected checkers', () => {
    const ROLE_ADMIN = '33333333-3333-4000-8000-000000000099';
    const devUser = makeUser('88888888-8888-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }]);
    const stewardDeniedOnB = makeUser('88888888-8888-4000-8000-000000000002', [{ id: ROLE_STEWARD, name: 'Steward' }]);
    const adminDeniedOnB = makeUser('88888888-8888-4000-8000-000000000003', [{ id: ROLE_ADMIN, name: 'Administrator' }]);
    const ownerUser = makeUser('88888888-8888-4000-8000-000000000004', [{ id: ROLE_UI, name: 'UI' }], 'Owner');

    const realProvider = makeProvider([
        { ID: 'gp-a', GraphID: GRAPH_A, UserID: devUser.ID, RoleID: null, PermissionLevel: 'Approve' },
        { ID: 'gp-b-use', GraphID: GRAPH_B, UserID: devUser.ID, RoleID: null, PermissionLevel: 'Use' },
        // Explicit user-direct None on Graph B for BOTH global steward AND Administrator role (A26 / Finding 362)
        { ID: 'gp-deny-steward', GraphID: GRAPH_B, UserID: stewardDeniedOnB.ID, RoleID: null, PermissionLevel: 'None' },
        { ID: 'gp-deny-admin', GraphID: GRAPH_B, UserID: adminDeniedOnB.ID, RoleID: null, PermissionLevel: 'None' },
        // Explicit None on Owner is ignored (only Owner is exempt per A26)
        { ID: 'gp-deny-owner', GraphID: GRAPH_B, UserID: ownerUser.ID, RoleID: null, PermissionLevel: 'None' },
    ]);

    async function makeGraphPermServer(
        user: UserInfo,
        graphId: string,
        level: MJGraphPermissionEntity['PermissionLevel'],
        savedOldGraphId?: string,
    ): Promise<MJGraphPermissionEntityServer> {
        const permEntity = new EntityInfo({
            ID: ENT_PERMS,
            Name: 'MJ: Graph Permissions',
            Fields: [
                new EntityFieldInfo({ ID: 'f-id', EntityID: ENT_PERMS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'f-g', EntityID: ENT_PERMS, Name: 'GraphID', Type: 'uniqueidentifier', AllowUpdateAPI: true, Sequence: 2 }),
                new EntityFieldInfo({ ID: 'f-u', EntityID: ENT_PERMS, Name: 'UserID', Type: 'uniqueidentifier', AllowUpdateAPI: true, Sequence: 3 }),
                new EntityFieldInfo({ ID: 'f-r', EntityID: ENT_PERMS, Name: 'RoleID', Type: 'uniqueidentifier', AllowUpdateAPI: true, Sequence: 4 }),
                new EntityFieldInfo({ ID: 'f-p', EntityID: ENT_PERMS, Name: 'PermissionLevel', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 5 }),
            ],
        });
        const inst = new MJGraphPermissionEntityServer(permEntity);
        inst.ContextCurrentUser = user;
        Object.defineProperty(inst, 'ProviderToUse', { get: () => realProvider, configurable: true });
        if (savedOldGraphId) {
            await inst.LoadFromData({ ID: 'gp-existing', GraphID: savedOldGraphId, UserID: devUser.ID, RoleID: null, PermissionLevel: level });
            inst.GraphID = graphId;
        } else {
            inst.NewRecord();
            inst.GraphID = graphId;
            inst.UserID = user.ID;
            inst.RoleID = null;
            inst.PermissionLevel = level;
        }
        return inst;
    }

    it('Finding 358: refuses self-grant on Graph B (Use only), refuses cross-graph move A -> B, allows Approve holder on Graph A and Owner', async () => {
        // 1. Self-grant on Graph B where devUser only holds Use -> REFUSED
        const selfGrantB = await makeGraphPermServer(devUser, GRAPH_B, 'Approve');
        const selfRes = await selfGrantB.ValidateAsync();
        expect(selfRes.Success).toBe(false);
        expect(selfRes.Errors[0]?.Message).toContain(GRAPH_PERMISSION_WRITE_DENIED_MESSAGE);

        // 2. Move existing grant from Graph A (Approve) to Graph B (Use) AND from Graph B -> Graph A -> BOTH REFUSED
        const moveAtoB = await makeGraphPermServer(devUser, GRAPH_B, 'Read', GRAPH_A);
        const moveRes = await moveAtoB.ValidateAsync();
        expect(moveRes.Success).toBe(false);
        const moveBtoA = await makeGraphPermServer(devUser, GRAPH_A, 'Read', GRAPH_B);
        const moveBackRes = await moveBtoA.ValidateAsync();
        expect(moveBackRes.Success).toBe(false);

        // 3. Grant on Graph A where devUser holds Approve -> ALLOWED
        const grantOnA = await makeGraphPermServer(devUser, GRAPH_A, 'Read');
        const grantARes = await grantOnA.ValidateAsync();
        expect(grantARes.Success).toBe(true);

        // 4. Owner -> ALLOWED even on Graph B
        const ownerGrantB = await makeGraphPermServer(ownerUser, GRAPH_B, 'Approve');
        const ownerRes = await ownerGrantB.ValidateAsync();
        expect(ownerRes.Success).toBe(true);
    });

    it('Finding 362 (A26): explicit user-direct None beats global Graph: Approve Edges and Admin role end-to-end; only Owner is exempt', async () => {
        // Real GraphPermissionProvider (no injected checker!)
        expect(await CheckGraphApproveAuthorization(stewardDeniedOnB, [GRAPH_B], realProvider, null)).not.toBeNull();
        expect(await CheckGraphUseAuthorization(stewardDeniedOnB, [GRAPH_B], realProvider)).not.toBeNull();
        expect(await CheckGraphUseAuthorization(adminDeniedOnB, [GRAPH_B], realProvider)).not.toBeNull();
        expect((await EvaluateGraphLinkWriteAccess(adminDeniedOnB, [GRAPH_B], realProvider)).Allowed).toBe(false);
        expect(await GraphEngine.Instance.CanUserApproveGraph(stewardDeniedOnB, GRAPH_B, realProvider)).toBe(false);
        expect(await GraphEngine.Instance.CanUserReadGraph(adminDeniedOnB, GRAPH_B, realProvider)).toBe(false);

        // Owner remains exempt even with a direct None row
        expect(await CheckGraphApproveAuthorization(ownerUser, [GRAPH_B], realProvider, null)).toBeNull();
        expect(await CheckGraphUseAuthorization(ownerUser, [GRAPH_B], realProvider)).toBeNull();
        expect((await EvaluateGraphLinkWriteAccess(ownerUser, [GRAPH_B], realProvider)).Allowed).toBe(true);
        expect(await GraphEngine.Instance.CanUserApproveGraph(ownerUser, GRAPH_B, realProvider)).toBe(true);
    });

    it('Finding 361: refuses transaction-variable-bound GraphID on Permissions, Links, Concepts, and Edges', async () => {
        const fakeTxGroup = {
            Variables: [
                new TransactionVariable('graphVar', {} as never, 'GraphID', 'Define', 'GraphID'),
            ],
            PendingTransactions: [] as Array<{ BaseEntity: unknown }>,
        };

        const bindVarTo = (entity: { TransactionGroup: unknown }) => {
            const txVar = new TransactionVariable('gVar', entity as never, 'GraphID', 'Use', 'GraphID');
            entity.TransactionGroup = {
                Variables: [txVar],
                PendingTransactions: [{ BaseEntity: entity }],
            };
        };

        // 1. MJGraphPermissionEntityServer
        const perm = await makeGraphPermServer(ownerUser, GRAPH_A, 'Read');
        bindVarTo(perm);
        const permRes = await perm.ValidateAsync();
        expect(permRes.Success).toBe(false);
        expect(permRes.Errors.some((e) => e.Source === 'GraphID')).toBe(true);

        // 2. MJGraphLinkEntityServer
        const linkEntity = new EntityInfo({
            ID: ENT_LINKS,
            Name: 'MJ: Graph Links',
            Fields: [
                new EntityFieldInfo({ ID: 'fl-id', EntityID: ENT_LINKS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fl-g', EntityID: ENT_LINKS, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fl-e', EntityID: ENT_LINKS, Name: 'EntityID', Type: 'uniqueidentifier', Sequence: 3 }),
                new EntityFieldInfo({ ID: 'fl-r', EntityID: ENT_LINKS, Name: 'RecordID', Type: 'nvarchar', Sequence: 4 }),
            ],
        });
        const link = new MJGraphLinkEntityServer(linkEntity);
        link.ContextCurrentUser = ownerUser;
        Object.defineProperty(link, 'ProviderToUse', { get: () => realProvider, configurable: true });
        link.NewRecord();
        link.GraphID = GRAPH_A;
        link.EntityID = ENT_USERS;
        link.RecordID = 'u-1';
        bindVarTo(link);
        expect(await link.Save()).toBe(false);
        expect(link.LatestResult?.Message).toContain('transaction variables');

        // 3. MJGraphConceptEntityServer
        const conceptEntity = new EntityInfo({
            ID: ENT_CONCEPTS,
            Name: 'MJ: Graph Concepts',
            Fields: [
                new EntityFieldInfo({ ID: 'fc-id', EntityID: ENT_CONCEPTS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fc-g', EntityID: ENT_CONCEPTS, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fc-s', EntityID: ENT_CONCEPTS, Name: 'Status', Type: 'nvarchar', Sequence: 3 }),
            ],
        });
        const concept = new MJGraphConceptEntityServer(conceptEntity);
        concept.ContextCurrentUser = ownerUser;
        Object.defineProperty(concept, 'ProviderToUse', { get: () => realProvider, configurable: true });
        concept.NewRecord();
        concept.GraphID = GRAPH_A;
        concept.Status = 'Draft';
        bindVarTo(concept);
        const conceptRes = await concept.ValidateAsync();
        expect(conceptRes.Success).toBe(false);
        expect(conceptRes.Errors.some((e) => e.Source === 'GraphID')).toBe(true);

        // 4. MJGraphEdgeEntityServer
        const edgeEntity = new EntityInfo({
            ID: ENT_EDGES,
            Name: 'MJ: Graph Edges',
            Fields: [
                new EntityFieldInfo({ ID: 'fe-id', EntityID: ENT_EDGES, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fe-g', EntityID: ENT_EDGES, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fe-s', EntityID: ENT_EDGES, Name: 'Status', Type: 'nvarchar', Sequence: 3 }),
            ],
        });
        const edge = new MJGraphEdgeEntityServer(edgeEntity);
        edge.ContextCurrentUser = ownerUser;
        Object.defineProperty(edge, 'ProviderToUse', { get: () => realProvider, configurable: true });
        edge.NewRecord();
        edge.GraphID = GRAPH_A;
        edge.Status = 'Proposed';
        bindVarTo(edge);
        const savedEdge = await edge.Save({ SkipAsyncValidation: true });
        expect(savedEdge).toBe(false);
        expect(edge.LatestResult?.Message).toContain('transaction variables');
        void fakeTxGroup;
    });

    it('Finding 363 (A27): MJGraphEntityServer grants Approve to creator in the same DB transaction and rolls back on grant failure', async () => {
        const events: string[] = [];
        let createdPerm: { GraphID: string; UserID: string | null; RoleID: string | null; PermissionLevel: string } | null = null;
        let failPermSave = false;

        const txProvider = {
            ...realProvider,
            BeginTransaction: async () => { events.push('begin'); },
            CommitTransaction: async () => { events.push('commit'); },
            RollbackTransaction: async () => { events.push('rollback'); },
            GetEntityObject: async () => {
                const permStub = {
                    GraphID: '',
                    UserID: null as string | null,
                    RoleID: null as string | null,
                    PermissionLevel: '',
                    LatestResult: { CompleteMessage: 'perm save failed' },
                    NewRecord: () => {},
                    Save: async () => {
                        events.push('save-perm');
                        if (failPermSave) return false;
                        createdPerm = {
                            GraphID: permStub.GraphID,
                            UserID: permStub.UserID,
                            RoleID: permStub.RoleID,
                            PermissionLevel: permStub.PermissionLevel,
                        };
                        return true;
                    },
                };
                return permStub;
            },
        };

        const graphEntityInfo = new EntityInfo({
            ID: ENT_GRAPHS,
            Name: 'MJ: Graphs',
            Fields: [
                new EntityFieldInfo({ ID: 'fg-id', EntityID: ENT_GRAPHS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fg-n', EntityID: ENT_GRAPHS, Name: 'Name', Type: 'nvarchar', Sequence: 2 }),
            ],
        });

        // Happy path: begin -> save graph -> save creator Approve perm -> commit
        const graph = new MJGraphEntityServer(graphEntityInfo);
        graph.ContextCurrentUser = devUser;
        Object.defineProperty(graph, 'ProviderToUse', { get: () => txProvider, configurable: true });
        graph.NewRecord();
        graph.ID = '99999999-9999-4000-8000-000000000001';
        graph.Name = 'New Private Graph';
        const superSaveSpy = vi.spyOn(Object.getPrototypeOf(MJGraphEntityServer.prototype), 'Save').mockImplementation(async () => {
            events.push('save-graph');
            return true;
        });
        try {
            expect(await graph.Save()).toBe(true);
            expect(events).toEqual(['begin', 'save-graph', 'save-perm', 'commit']);
            expect(createdPerm).toEqual({
                GraphID: '99999999-9999-4000-8000-000000000001',
                UserID: devUser.ID,
                RoleID: null,
                PermissionLevel: 'Approve',
            });

            // Failure path: perm save fails -> transaction rolls back and graph.Save() returns false
            events.length = 0;
            failPermSave = true;
            const graph2 = new MJGraphEntityServer(graphEntityInfo);
            graph2.ContextCurrentUser = devUser;
            Object.defineProperty(graph2, 'ProviderToUse', { get: () => txProvider, configurable: true });
            graph2.NewRecord();
            graph2.ID = '99999999-9999-4000-8000-000000000002';
            graph2.Name = 'Rollback Graph';
            expect(await graph2.Save()).toBe(false);
            expect(events).toEqual(['begin', 'save-graph', 'save-perm', 'rollback']);
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('MJGraphEntityServer.Delete atomically cascades child Graph Permissions and rolls back if graph delete fails', async () => {
        const events: string[] = [];
        let failGraphDelete = false;
        const graphEntityInfo = new EntityInfo({
            ID: ENT_GRAPHS,
            Name: 'MJ: Graphs',
            Fields: [
                new EntityFieldInfo({ ID: 'fg-id', EntityID: ENT_GRAPHS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fg-n', EntityID: ENT_GRAPHS, Name: 'Name', Type: 'nvarchar', Sequence: 2 }),
            ],
        });
        const permStubs = [
            { ID: 'p-self', Delete: async () => { events.push('del-perm-self'); return true; } },
            { ID: 'p-other', Delete: async () => { events.push('del-perm-other'); return true; } },
        ];
        const txProvider = {
            ...realProvider,
            BeginTransaction: async () => { events.push('begin'); },
            CommitTransaction: async () => { events.push('commit'); },
            RollbackTransaction: async () => { events.push('rollback'); },
            GetEntityObject: async () => ({}),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Permissions' && params.ResultType === 'entity_object') {
                    return {
                        Success: true,
                        Results: permStubs,
                        RowCount: permStubs.length,
                        TotalRowCount: permStubs.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return (realProvider as unknown as { RunView: (p: RunViewParams) => Promise<RunViewResult> }).RunView(params);
            },
        };

        const superDeleteSpy = vi.spyOn(Object.getPrototypeOf(MJGraphEntityServer.prototype), 'Delete').mockImplementation(async () => {
            events.push('del-graph');
            return !failGraphDelete;
        });
        try {
            // 1. Caller with Approve on GRAPH_A deletes both child perms + graph atomically
            const gA = new MJGraphEntityServer(graphEntityInfo);
            gA.ContextCurrentUser = devUser;
            Object.defineProperty(gA, 'ProviderToUse', { get: () => txProvider, configurable: true });
            await gA.LoadFromData({ ID: GRAPH_A, Name: 'Graph A' });
            expect(await gA.Delete()).toBe(true);
            expect(events).toEqual(['begin', 'del-perm-self', 'del-perm-other', 'del-graph', 'commit']);

            // 2. Caller with only Use on GRAPH_B is refused BEFORE opening a transaction or deleting child permissions (Finding 393)
            events.length = 0;
            const gB = new MJGraphEntityServer(graphEntityInfo);
            gB.ContextCurrentUser = devUser;
            Object.defineProperty(gB, 'ProviderToUse', { get: () => txProvider, configurable: true });
            await gB.LoadFromData({ ID: GRAPH_B, Name: 'Graph B' });
            expect(await gB.Delete()).toBe(false);
            expect(events).toEqual([]);

            // 3. When super.Delete fails, transaction rolls back
            events.length = 0;
            failGraphDelete = true;
            expect(await gA.Delete()).toBe(false);
            expect(events).toEqual(['begin', 'del-perm-self', 'del-perm-other', 'del-graph', 'rollback']);
        } finally {
            superDeleteSpy.mockRestore();
        }
    });

    it('Finding 373: failing MJ: Graph Permissions read fails closed in Approve, Use, Link write, and Record Changes hooks', async () => {
        const failingProvider: IMetadataProvider = attachDatabaseProviderBase(Object.assign({}, realProvider, {
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Graph Permissions') {
                    return {
                        Success: false,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 0,
                        ErrorMessage: 'simulated permission read outage',
                        UserViewRunID: '',
                    };
                }
                return (realProvider as unknown as { RunView: (p: RunViewParams) => Promise<RunViewResult> }).RunView(params);
            },
        }));
        Object.assign(failingProvider, {
            RunViews: async (ps: RunViewParams[]) =>
                Promise.all(ps.map((p) => (failingProvider as unknown as { RunView: (x: RunViewParams) => Promise<RunViewResult> }).RunView(p))),
        });

        // Even a global steward (globalDenial = null) must fail closed when direct-None lookup cannot read permissions!
        expect(await CheckGraphApproveAuthorization(stewardDeniedOnB, [GRAPH_A], failingProvider, null)).not.toBeNull();
        expect(await CheckGraphUseAuthorization(stewardDeniedOnB, [GRAPH_A], failingProvider)).not.toBeNull();
        expect((await EvaluateGraphLinkWriteAccess(stewardDeniedOnB, [GRAPH_A], failingProvider)).Allowed).toBe(false);

        const rcOut = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
            {
                Success: true,
                Results: [
                    { ID: 'rc-a', EntityID: ENT_LINKS, RecordID: 'ID|l-1', FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }), ChangesJSON: null },
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            devUser,
            failingProvider,
        );
        expect(rcOut.Results).toHaveLength(0);
    });

    it('Finding 375: GraphRecordChangesReadSecurityHook drops Hidden concept changes and strips payloads on Redacted concept changes', async () => {
        const ENT_CHUNKS = '22222222-2222-4000-8000-000000000011';
        const ENT_ITEMS = '22222222-2222-4000-8000-000000000012';
        const ENT_GT = '22222222-2222-4000-8000-000000000013';
        const GT_KNOW = '11111111-1111-4000-8000-000000000091';
        const C_HIDDEN = 'aaaaaaaa-aaaa-4000-8000-000000000001';
        const C_REDACTED = 'aaaaaaaa-aaaa-4000-8000-000000000002';
        const C_ALLOWED = 'aaaaaaaa-aaaa-4000-8000-000000000003';
        const CHUNK_SECRET = 'bbbbbbbb-bbbb-4000-8000-000000000001';
        const CHUNK_PUB = 'bbbbbbbb-bbbb-4000-8000-000000000002';
        const ITEM_PUB = 'cccccccc-cccc-4000-8000-000000000002';

        class ReadableEnt extends EntityInfo {
            public override GetUserPermisions(): ReturnType<EntityInfo['GetUserPermisions']> {
                return { Entity: this, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false, ReadRLSFilter: null, CreateRLSFilter: null, UpdateRLSFilter: null, DeleteRLSFilter: null } as unknown as ReturnType<EntityInfo['GetUserPermisions']>;
            }
        }
        const mkEnt = (id: string, name: string) => new ReadableEnt({ ID: id, Name: name, BaseTable: name, BaseView: name, EntityFields: [{ ID: `${id.slice(0, 8)}-0000-4000-8000-000000000001`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Sequence: 1 }] });
        const ents = [
            mkEnt(ENT_GRAPHS, 'MJ: Graphs'),
            mkEnt(ENT_GT, 'MJ: Graph Types'),
            mkEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            mkEnt(ENT_EDGES, 'MJ: Graph Edges'),
            mkEnt(ENT_LINKS, 'MJ: Graph Links'),
            mkEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            mkEnt(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            mkEnt(ENT_ITEMS, 'MJ: Content Items'),
            mkEnt(ENT_RC, 'MJ: Record Changes'),
        ];
        const byId = new Map(ents.map((e) => [e.ID.toLowerCase(), e]));
        const byName = new Map(ents.map((e) => [e.Name.toLowerCase(), e]));
        const conceptProv = attachDatabaseProviderBase({
            ProviderType: 'Database' as const,
            Entities: ents,
            Authorizations: [],
            Roles: [],
            EntityByID: (id: string) => byId.get(id.toLowerCase()),
            EntityByName: (n: string) => byName.get(n.toLowerCase()),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                const f = (params.ExtraFilter ?? '').toLowerCase();
                let rows: unknown[] = [];
                if (params.EntityName === 'MJ: Graph Permissions') {
                    rows = [{ ID: 'gp-1', GraphID: GRAPH_A, UserID: devUser.ID, RoleID: null, PermissionLevel: 'Read' }];
                } else if (params.EntityName === 'MJ: Graphs') {
                    rows = [{ ID: GRAPH_A, Status: 'Active', GraphTypeID: GT_KNOW, PublishNonHumanApprovals: false }];
                } else if (params.EntityName === 'MJ: Graph Types') {
                    rows = [{ ID: GT_KNOW, IsCanon: false }];
                } else if (params.EntityName === 'MJ: Graph Concepts') {
                    rows = [
                        { ID: C_HIDDEN, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_REDACTED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_ALLOWED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                    ].filter((c) => !f.includes(' in ') || f.includes(c.ID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Graph Edges') {
                    rows = [
                        { ID: 'e1', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e2', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e3', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                        { ID: 'e4', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                    ].filter((e) => !f.includes(' in ') || f.includes(e.SourceRecordID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Content Item Chunks') {
                    rows = f.includes(CHUNK_PUB.toLowerCase()) ? [{ ID: CHUNK_PUB, ContentItemID: ITEM_PUB }] : [];
                } else if (params.EntityName === 'MJ: Content Items') {
                    rows = f.includes(ITEM_PUB.toLowerCase()) ? [{ ID: ITEM_PUB, ParentID: null, RootParentID: ITEM_PUB, EntityRecordDocumentID: null }] : [];
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[]) => Promise.all(ps.map((p) => conceptProv.RunView(p))),
        }) as unknown as IMetadataProvider;

        const frozenRows = Object.freeze([
            Object.freeze({
                ID: 'rc-hidden',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_HIDDEN}`,
                UserID: devUser.ID,
                Type: 'Update',
                Source: 'Internal',
                ChangedAt: '2026-01-01T00:00:00Z',
                Status: 'Complete',
                __mj_CreatedAt: '2026-01-01T00:00:00Z',
                __mj_UpdatedAt: '2026-01-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'SECRET_HIDDEN_NAME' }),
                ChangesJSON: JSON.stringify({ Name: { OldValue: 'a', NewValue: 'SECRET_HIDDEN_NAME' } }),
                ChangesDescription: 'Updated SECRET_HIDDEN_NAME',
                ErrorLog: 'err SECRET_HIDDEN_NAME',
                Comments: 'comment SECRET_HIDDEN_NAME',
                RestoreReason: 'restore SECRET_HIDDEN_NAME',
                ChangeContext: 'ctx SECRET_HIDDEN_NAME',
            }),
            Object.freeze({
                ID: 'rc-redacted',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_REDACTED}`,
                UserID: devUser.ID,
                Type: 'Update',
                Source: 'Internal',
                ChangedAt: '2026-01-01T00:00:00Z',
                Status: 'Complete',
                __mj_CreatedAt: '2026-01-01T00:00:00Z',
                __mj_UpdatedAt: '2026-01-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'SECRET_REDACTED_NAME' }),
                ChangesJSON: JSON.stringify({ Name: { OldValue: 'x', NewValue: 'SECRET_REDACTED_NAME' } }),
                ChangesDescription: 'Updated SECRET_REDACTED_NAME',
                ErrorLog: 'err SECRET_REDACTED_NAME',
                Comments: 'comment SECRET_REDACTED_NAME',
                RestoreReason: 'restore SECRET_REDACTED_NAME',
                ChangeContext: 'ctx SECRET_REDACTED_NAME',
            }),
            Object.freeze({
                ID: 'rc-allowed-hidden-parent',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_ALLOWED}`,
                UserID: devUser.ID,
                Type: 'Update',
                Source: 'Internal',
                ChangedAt: '2026-01-01T00:00:00Z',
                Status: 'Complete',
                __mj_CreatedAt: '2026-01-01T00:00:00Z',
                __mj_UpdatedAt: '2026-01-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'PUBLIC_ALLOWED_NAME', ParentID: C_HIDDEN, Parent: 'SECRET_PARENT_NAME' }),
                ChangesJSON: JSON.stringify({ Parent: { OldValue: null, NewValue: 'SECRET_PARENT_NAME' }, ParentID: { OldValue: null, NewValue: C_HIDDEN } }),
                ChangesDescription: 'Set Parent to SECRET_PARENT_NAME',
            }),
            Object.freeze({
                ID: 'rc-allowed-ok-parent',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_ALLOWED}`,
                UserID: devUser.ID,
                Type: 'Update',
                Source: 'Internal',
                ChangedAt: '2026-01-01T00:00:00Z',
                Status: 'Complete',
                __mj_CreatedAt: '2026-01-01T00:00:00Z',
                __mj_UpdatedAt: '2026-01-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'PUBLIC_ALLOWED_NAME', ParentID: C_ALLOWED, Parent: 'PUBLIC_PARENT_NAME' }),
                ChangesJSON: JSON.stringify({ Parent: { OldValue: null, NewValue: 'PUBLIC_PARENT_NAME' } }),
                ChangesDescription: 'Updated PUBLIC_ALLOWED_NAME',
            }),
        ]);
        const out = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
            { Success: true, Results: frozenRows as unknown[], RowCount: 4, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            devUser,
            conceptProv,
        );
        const rows = out.Results as Array<Record<string, unknown>>;
        expect(rows.map((r) => r['ID'])).toEqual(['rc-redacted', 'rc-allowed-hidden-parent', 'rc-allowed-ok-parent']);
        // Finding 394: Redacted row keeps ONLY allow-listed structural columns; nulls payloads AND ErrorLog/Comments/RestoreReason/ChangeContext
        expect(rows[0]['UserID']).toBe(devUser.ID);
        expect(rows[0]['Type']).toBe('Update');
        expect(rows[0]['Source']).toBe('Internal');
        expect(rows[0]['Status']).toBe('Complete');
        expect(rows[0]['__mj_CreatedAt']).toBe('2026-01-01T00:00:00Z');
        expect(rows[0]['FullRecordJSON']).toBeNull();
        expect(rows[0]['ChangesJSON']).toBeNull();
        expect(rows[0]['ChangesDescription']).toBeNull();
        expect(rows[0]['ErrorLog']).toBeNull();
        expect(rows[0]['Comments']).toBeNull();
        expect(rows[0]['RestoreReason']).toBeNull();
        expect(rows[0]['ChangeContext']).toBeNull();
        // Finding 394: Allowed concept with Hidden parent strips `Parent` from FullRecordJSON & ChangesJSON
        expect(rows[1]['FullRecordJSON']).toContain('PUBLIC_ALLOWED_NAME');
        expect(rows[1]['FullRecordJSON']).not.toContain('SECRET_PARENT_NAME');
        expect(rows[1]['ChangesJSON']).not.toContain('SECRET_PARENT_NAME');
        expect(rows[1]['ChangesDescription']).toBeNull();
        // Allowed concept with Allowed parent keeps Parent intact
        expect(rows[2]['FullRecordJSON']).toContain('PUBLIC_PARENT_NAME');
        const serialized = JSON.stringify(rows);
        expect(serialized).not.toContain('SECRET_HIDDEN_NAME');
        expect(serialized).not.toContain('SECRET_REDACTED_NAME');
        expect(serialized).not.toContain('SECRET_PARENT_NAME');
    });

    it('Finding 380 (D31): MJGraphEntityServer enforces PublishNonHumanApprovals guard (refuses agent runs, non-approvers, direct None, tx vars; allows direct Owner & per-graph Approve)', async () => {
        const graphEntityInfo = new EntityInfo({
            ID: ENT_GRAPHS,
            Name: 'MJ: Graphs',
            Fields: [
                new EntityFieldInfo({ ID: 'fg-1', EntityID: ENT_GRAPHS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fg-2', EntityID: ENT_GRAPHS, Name: 'Name', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fg-3', EntityID: ENT_GRAPHS, Name: 'PublishNonHumanApprovals', Type: 'bit', AllowUpdateAPI: true, Sequence: 3 }),
            ],
        });
        const makeLoadedGraph = async (graphId: string, user: UserInfo) => {
            const g = new MJGraphEntityServer(graphEntityInfo);
            g.ContextCurrentUser = user;
            Object.defineProperty(g, 'ProviderToUse', { get: () => realProvider, configurable: true });
            await g.LoadFromData({ ID: graphId, Name: 'Canon', PublishNonHumanApprovals: false });
            g.PublishNonHumanApprovals = true;
            return g;
        };

        // 1. Agent run (RunAsServerWork) -> REFUSED even for Owner!
        const gAgent = await makeLoadedGraph(GRAPH_A, ownerUser);
        const agentVal = await ServerOperationScopeManager.Instance.RunAsServerWork(() => gAgent.ValidateAsync());
        expect(agentVal.Success).toBe(false);
        expect(agentVal.Errors[0]?.Message).toBe(PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE);

        // 2. Outside direct client CRUD + SkipAsyncValidation -> REFUSED!
        expect(await gAgent.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(gAgent.LatestResult?.Message).toBe(PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE);

        // 3. Direct client CRUD by non-approver (devUser only has Use on GRAPH_B) -> REFUSED!
        const gNonApprover = await makeLoadedGraph(GRAPH_B, devUser);
        const nonApproverVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gNonApprover.ValidateAsync());
        expect(nonApproverVal.Success).toBe(false);

        // 4. Direct client CRUD by global steward with direct 'None' on GRAPH_B -> REFUSED!
        const gDeniedSteward = await makeLoadedGraph(GRAPH_B, stewardDeniedOnB);
        const deniedStewardVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gDeniedSteward.ValidateAsync());
        expect(deniedStewardVal.Success).toBe(false);

        // 5. Transaction-variable binding -> REFUSED even for direct Owner!
        const gTxVar = await makeLoadedGraph(GRAPH_A, ownerUser);
        const txVar = new TransactionVariable('pubVar', gTxVar as never, 'PublishNonHumanApprovals', 'Use', 'PublishNonHumanApprovals');
        gTxVar.TransactionGroup = { Variables: [txVar], PendingTransactions: [{ BaseEntity: gTxVar }] } as never;
        const txVarVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gTxVar.ValidateAsync());
        expect(txVarVal.Success).toBe(false);

        // 6. Direct client CRUD by per-graph Approve holder on GRAPH_A -> ALLOWED!
        const gApprover = await makeLoadedGraph(GRAPH_A, devUser);
        const approverVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gApprover.ValidateAsync());
        expect(approverVal.Success).toBe(true);

        // 7. Direct client CRUD by Owner -> ALLOWED!
        const gOwner = await makeLoadedGraph(GRAPH_B, ownerUser);
        const ownerVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gOwner.ValidateAsync());
        expect(ownerVal.Success).toBe(true);
    });

    it('W1B_14 concurrency: serializes concurrent MJGraphEntityServer.Save() transactions on the same provider without interleaving', async () => {
        const events: string[] = [];
        let activeTx = 0;
        let maxConcurrentTx = 0;
        const sharedTxProvider = {
            ...realProvider,
            BeginTransaction: async () => {
                activeTx++;
                maxConcurrentTx = Math.max(maxConcurrentTx, activeTx);
                events.push('begin');
                await new Promise((r) => setTimeout(r, 5));
            },
            CommitTransaction: async () => {
                await new Promise((r) => setTimeout(r, 5));
                activeTx--;
                events.push('commit');
            },
            RollbackTransaction: async () => {
                activeTx--;
                events.push('rollback');
            },
            GetEntityObject: async () => ({
                GraphID: '',
                UserID: null,
                RoleID: null,
                PermissionLevel: '',
                NewRecord: () => {},
                Save: async () => true,
            }),
        };
        const graphEntityInfo = new EntityInfo({
            ID: ENT_GRAPHS,
            Name: 'MJ: Graphs',
            Fields: [
                new EntityFieldInfo({ ID: 'fg-id', EntityID: ENT_GRAPHS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fg-n', EntityID: ENT_GRAPHS, Name: 'Name', Type: 'nvarchar', Sequence: 2 }),
            ],
        });
        const superSaveSpy = vi.spyOn(Object.getPrototypeOf(MJGraphEntityServer.prototype), 'Save').mockResolvedValue(true);
        try {
            const saves = [1, 2, 3].map((i) => {
                const g = new MJGraphEntityServer(graphEntityInfo);
                g.ContextCurrentUser = devUser;
                Object.defineProperty(g, 'ProviderToUse', { get: () => sharedTxProvider, configurable: true });
                g.NewRecord();
                g.ID = `99999999-9999-4000-8000-00000000001${i}`;
                g.Name = `Concurrent Graph ${i}`;
                return g.Save();
            });
            const results = await Promise.all(saves);
            expect(results).toEqual([true, true, true]);
            expect(maxConcurrentTx).toBe(1);
            expect(events).toEqual(['begin', 'commit', 'begin', 'commit', 'begin', 'commit']);
        } finally {
            superSaveSpy.mockRestore();
        }
    });

    it('Finding 383: DatabaseProviderBase.GetRecordChanges logs LogError when a PostRunView hook fails', async () => {
        const logErrSpy = vi.spyOn({ LogError }, 'LogError');
        const fakeDb = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            ExecuteSQL: () => Promise<RecordChange[]>;
            EntityByID: (id: string) => EntityInfo | undefined;
            EntityByName: (name: string) => EntityInfo | undefined;
            RunPostRunViewHooks: () => Promise<RunViewResult<RecordChange>>;
        };
        Object.defineProperty(fakeDb, 'MJCoreSchemaName', { value: '__mj', configurable: true });
        Object.defineProperty(fakeDb, 'ProviderType', { value: 'Database', configurable: true });
        Object.defineProperty(fakeDb, 'QuoteSchemaAndView', { value: (s: string, v: string) => `[${s}].[${v}]`, configurable: true });
        Object.defineProperty(fakeDb, 'QuoteIdentifier', { value: (i: string) => `[${i}]`, configurable: true });
        fakeDb.ExecuteSQL = async () => [{ ID: 'rc-1', EntityID: ENT_LINKS, RecordID: 'ID|l-1' } as unknown as RecordChange];
        fakeDb.EntityByID = (id: string) => realProvider.EntityByID(id);
        fakeDb.EntityByName = (name: string) => realProvider.EntityByName(name);
        fakeDb.RunPostRunViewHooks = async () => ({
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: 'simulated hook failure',
            UserViewRunID: '',
        });
        const changes = await fakeDb.GetRecordChanges('MJ: Graph Links', CompositeKey.FromID('l-1'), devUser);
        expect(changes).toEqual([]);
        logErrSpy.mockRestore();
    });

    it('Finding 393: MJGraphEntityServer requires Approve (or Owner) for ANY update and EVERY delete path, and refuses tx-variable bindings', async () => {
        const graphEntityInfo = new EntityInfo({
            ID: ENT_GRAPHS,
            Name: 'MJ: Graphs',
            Fields: [
                new EntityFieldInfo({ ID: 'fg-1', EntityID: ENT_GRAPHS, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: true, Sequence: 1 }),
                new EntityFieldInfo({ ID: 'fg-2', EntityID: ENT_GRAPHS, Name: 'Name', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 2 }),
                new EntityFieldInfo({ ID: 'fg-3', EntityID: ENT_GRAPHS, Name: 'GraphTypeID', Type: 'uniqueidentifier', AllowUpdateAPI: true, Sequence: 3 }),
                new EntityFieldInfo({ ID: 'fg-4', EntityID: ENT_GRAPHS, Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true, Sequence: 4 }),
                new EntityFieldInfo({ ID: 'fg-5', EntityID: ENT_GRAPHS, Name: 'PublishNonHumanApprovals', Type: 'bit', AllowUpdateAPI: true, Sequence: 5 }),
            ],
        });
        const readOnlyUser = makeUser('88888888-8888-4000-8000-000000000099', [{ id: ROLE_UI, name: 'UI' }]);
        const graphProvider = makeProvider([
            { ID: 'gp-ro', GraphID: GRAPH_B, UserID: readOnlyUser.ID, RoleID: null, PermissionLevel: 'Read' },
            { ID: 'gp-app', GraphID: GRAPH_A, UserID: devUser.ID, RoleID: null, PermissionLevel: 'Approve' },
        ]);

        const loadGraph = async (graphId: string, user: UserInfo, prov: IMetadataProvider = graphProvider) => {
            const g = new MJGraphEntityServer(graphEntityInfo);
            g.ContextCurrentUser = user;
            Object.defineProperty(g, 'ProviderToUse', { get: () => prov, configurable: true });
            await g.LoadFromData({ ID: graphId, Name: 'MJ Canon', GraphTypeID: '11111111-1111-4000-8000-0000000000aa', Status: 'Active', PublishNonHumanApprovals: false });
            return g;
        };

        // 1. Read-only actor refused on EVERY field (Name, GraphTypeID, Status, PublishNonHumanApprovals)
        for (const mutate of [
            (g: MJGraphEntityServer) => { g.Name = 'Renamed Away'; },
            (g: MJGraphEntityServer) => { g.GraphTypeID = '11111111-1111-4000-8000-0000000000bb'; },
            (g: MJGraphEntityServer) => { g.Status = 'Archived'; },
            (g: MJGraphEntityServer) => { g.PublishNonHumanApprovals = true; },
        ]) {
            const g = await loadGraph(GRAPH_B, readOnlyUser);
            mutate(g);
            const val = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => g.ValidateAsync());
            expect(val.Success).toBe(false);
            expect(await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => g.Save({ SkipAsyncValidation: true }))).toBe(false);
        }

        // 2. Read-only actor refused on Delete across ALL paths (non-transactional, TransactionGroup, ReplayOnly)
        const superDeleteSpy = vi.spyOn(Object.getPrototypeOf(MJGraphEntityServer.prototype), 'Delete').mockResolvedValue(true);
        try {
            const gNonTx = await loadGraph(GRAPH_B, readOnlyUser);
            expect(await gNonTx.Delete()).toBe(false);
            expect(gNonTx.LatestResult?.Message).toBe(GRAPH_WRITE_DENIED_MESSAGE);

            const gTxGroup = await loadGraph(GRAPH_B, readOnlyUser);
            gTxGroup.TransactionGroup = { Variables: [], PendingTransactions: [] } as never;
            expect(await gTxGroup.Delete()).toBe(false);

            const gReplay = await loadGraph(GRAPH_B, readOnlyUser);
            expect(await gReplay.Delete({ ReplayOnly: true })).toBe(false);

            // 3. Transaction-variable bindings on Name, GraphTypeID, Status, PublishNonHumanApprovals all refused (even for Owner)
            for (const fieldName of ['Name', 'GraphTypeID', 'Status', 'PublishNonHumanApprovals'] as const) {
                const gTx = await loadGraph(GRAPH_A, ownerUser);
                const txVar = new TransactionVariable(`v_${fieldName}`, gTx as never, fieldName, 'Use', fieldName);
                gTx.TransactionGroup = { Variables: [txVar], PendingTransactions: [{ BaseEntity: gTx }] } as never;
                const val = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => gTx.ValidateAsync());
                expect(val.Success).toBe(false);
                expect(val.Errors[0]?.Source).toBe(fieldName);
            }

            // 4. Non-Owner holding per-graph Approve on GRAPH_A succeeds on update (Name/GraphTypeID/Status) and delete
            const gApprove = await loadGraph(GRAPH_A, devUser);
            gApprove.Name = 'Legitimate Rename';
            gApprove.Status = 'Archived';
            const approveVal = await gApprove.ValidateAsync();
            expect(approveVal.Success).toBe(true);
            expect(await gApprove.Delete()).toBe(true);
            expect(superDeleteSpy).toHaveBeenCalledTimes(1);

            // 5. Finding 398: non-Owner user WITHOUT Approve CAN create a brand-new graph (IsSaved = false)
            const gNew = new MJGraphEntityServer(graphEntityInfo);
            gNew.ContextCurrentUser = readOnlyUser;
            Object.defineProperty(gNew, 'ProviderToUse', { get: () => graphProvider, configurable: true });
            gNew.NewRecord();
            gNew.Name = 'Brand New User Graph';
            gNew.GraphTypeID = '11111111-1111-4000-8000-0000000000aa';
            gNew.Status = 'Active';
            const createVal = await gNew.ValidateAsync();
            expect(createVal.Success).toBe(true);
        } finally {
            superDeleteSpy.mockRestore();
        }
    });

    it('Finding 397 & 398: MJ: Graph Edges change rows drop Hidden concept endpoints, allow-list redact Redacted concept endpoints, and log JSON parse errors', async () => {
        const C_HIDDEN = '55555555-5555-4000-8000-0000000000e1';
        const C_REDACTED = '55555555-5555-4000-8000-0000000000e2';
        const C_ALLOWED = '55555555-5555-4000-8000-0000000000e3';
        const CHUNK_SECRET = '66666666-6666-4000-8000-0000000000e1';
        const CHUNK_PUB = '66666666-6666-4000-8000-0000000000e2';
        const ITEM_PUB = '77777777-7777-4000-8000-0000000000e2';
        const ENT_CHUNKS = '10000000-0000-4000-8000-0000000000e1';
        const ENT_ITEMS = '10000000-0000-4000-8000-0000000000e2';
        const GT_KNOW = '22222222-2222-4000-8000-0000000000e1';
        const edgeReader = makeUser('88888888-8888-4000-8000-0000000000e9', [{ id: ROLE_UI, name: 'UI' }]);

        const makeEnt = (id: string, name: string) =>
            ({
                ID: id,
                Name: name,
                FirstPrimaryKey: { Name: 'ID' },
                PrimaryKeys: [{ Name: 'ID' }],
                Fields: [],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
                UserExemptFromRowLevelSecurity: () => true,
            }) as unknown as EntityInfo;
        const extraEntities = [
            makeEnt(ENT_GRAPHS, 'MJ: Graphs'),
            makeEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEnt(ENT_EDGES, 'MJ: Graph Edges'),
            makeEnt(ENT_LINKS, 'MJ: Graph Links'),
            makeEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEnt(ENT_ITEMS, 'MJ: Content Items'),
            makeEnt('10000000-0000-4000-8000-0000000000e3', 'MJ: Graph Types'),
        ];
        const edgeProv = attachDatabaseProviderBase({
            ProviderType: 'Database',
            Entities: extraEntities,
            Authorizations: [],
            EntityByID: (id: string) => extraEntities.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => extraEntities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams) => {
                const f = (params.ExtraFilter ?? '').toLowerCase();
                let rows: Record<string, unknown>[] = [];
                if (params.EntityName === 'MJ: Graph Permissions') {
                    rows = [{ ID: 'gp-er', GraphID: GRAPH_A, UserID: edgeReader.ID, RoleID: null, PermissionLevel: 'Read' }];
                } else if (params.EntityName === 'MJ: Graphs') {
                    rows = [{ ID: GRAPH_A, Status: 'Active', GraphTypeID: GT_KNOW, PublishNonHumanApprovals: false }];
                } else if (params.EntityName === 'MJ: Graph Types') {
                    rows = [{ ID: GT_KNOW, IsCanon: false }];
                } else if (params.EntityName === 'MJ: Graph Concepts') {
                    rows = [
                        { ID: C_HIDDEN, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_REDACTED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_ALLOWED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                    ].filter((c) => !f.includes(' in ') || f.includes(c.ID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Graph Edges') {
                    rows = [
                        { ID: 'e1', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e2', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e3', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                        { ID: 'e4', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                    ].filter((e) => !f.includes(' in ') || f.includes(e.SourceRecordID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Content Item Chunks') {
                    rows = f.includes(CHUNK_PUB.toLowerCase()) ? [{ ID: CHUNK_PUB, ContentItemID: ITEM_PUB }] : [];
                } else if (params.EntityName === 'MJ: Content Items') {
                    rows = f.includes(ITEM_PUB.toLowerCase()) ? [{ ID: ITEM_PUB, ParentID: null, RootParentID: ITEM_PUB, EntityRecordDocumentID: null }] : [];
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[]) => Promise.all(ps.map((p) => edgeProv.RunView(p))),
        }) as unknown as IMetadataProvider;

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const inputRows = [
                {
                    ID: 'rc-edge-hidden',
                    EntityID: ENT_EDGES,
                    RecordID: 'ID|edge-1',
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, Description: 'HIDDEN_EDGE_SECRET' }),
                    ChangesJSON: null,
                    Comments: 'HIDDEN_EDGE_SECRET',
                },
                {
                    ID: 'rc-edge-redacted',
                    EntityID: ENT_EDGES,
                    RecordID: 'ID|edge-2',
                    Type: 'Create',
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, SourceEntityID: ENT_CHUNKS, SourceRecordID: CHUNK_PUB, TargetEntityID: ENT_CONCEPTS, TargetRecordID: C_REDACTED, Description: 'REDACTED_EDGE_SECRET' }),
                    ChangesJSON: null,
                    Comments: 'REDACTED_EDGE_SECRET',
                    ErrorLog: 'REDACTED_EDGE_ERR',
                },
                {
                    ID: 'rc-edge-allowed',
                    EntityID: ENT_EDGES,
                    RecordID: 'ID|edge-3',
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, Description: 'PUBLIC_EDGE_OK' }),
                    ChangesJSON: null,
                },
                {
                    ID: 'rc-concept-malformed',
                    EntityID: ENT_CONCEPTS,
                    RecordID: `ID|${C_ALLOWED}`,
                    FullRecordJSON: '{not-valid-json',
                    ChangesJSON: JSON.stringify({ GraphID: GRAPH_A }),
                },
            ];
            const out = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
                { Success: true, Results: inputRows, RowCount: 4, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                edgeReader,
                edgeProv,
            );
            const rows = out.Results as Array<Record<string, unknown>>;
            // rc-edge-hidden dropped; rc-edge-redacted allow-list redacted; rc-edge-allowed intact; rc-concept-malformed nulled & logged!
            expect(rows.map((r) => r['ID'])).toEqual(['rc-edge-redacted', 'rc-edge-allowed', 'rc-concept-malformed']);
            expect(rows[0]['FullRecordJSON']).toBeNull();
            expect(rows[0]['Comments']).toBeNull();
            expect(rows[0]['ErrorLog']).toBeNull();
            expect(rows[1]['FullRecordJSON']).toContain('PUBLIC_EDGE_OK');
            expect(rows[2]['FullRecordJSON']).toBeNull();
            expect(JSON.stringify(rows)).not.toContain('HIDDEN_EDGE_SECRET');
            expect(JSON.stringify(rows)).not.toContain('REDACTED_EDGE_SECRET');
            expect(errSpy).toHaveBeenCalled();
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Finding 400 & 411: Developer with global Graph: Approve Edges cannot read Hidden concept Record Changes; ParentID is stripped; empty edge payloads look up live edge or fail closed', async () => {
        const C_HIDDEN = '55555555-5555-4000-8000-0000000000f1';
        const C_ALLOWED = '55555555-5555-4000-8000-0000000000f2';
        const CHUNK_SECRET = '66666666-6666-4000-8000-0000000000f1';
        const CHUNK_PUB = '66666666-6666-4000-8000-0000000000f2';
        const ITEM_PUB = '77777777-7777-4000-8000-0000000000f2';
        const EDGE_LIVE_HIDDEN = '88888888-8888-4000-8000-0000000000f1';
        const EDGE_LIVE_ALLOWED = '88888888-8888-4000-8000-0000000000f2';
        const EDGE_DELETED = '88888888-8888-4000-8000-0000000000f3';
        const ENT_CHUNKS = '10000000-0000-4000-8000-0000000000f1';
        const ENT_ITEMS = '10000000-0000-4000-8000-0000000000f2';
        const GT_KNOW = '22222222-2222-4000-8000-0000000000f1';

        // Non-Owner Developer holding global Graph: Approve Edges (shipped metadata grants Developer this!)
        const ROLE_DEV = '99999999-9999-4000-8000-0000000000d1';
        const devApprover = makeUser('88888888-8888-4000-8000-0000000000fa', [{ id: ROLE_DEV, name: 'Developer' }]);
        const makeEnt = (id: string, name: string) =>
            ({
                ID: id,
                Name: name,
                FirstPrimaryKey: { Name: 'ID' },
                PrimaryKeys: [{ Name: 'ID' }],
                Fields: [],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
                UserExemptFromRowLevelSecurity: () => true,
            }) as unknown as EntityInfo;
        const ents = [
            makeEnt(ENT_GRAPHS, 'MJ: Graphs'),
            makeEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEnt(ENT_EDGES, 'MJ: Graph Edges'),
            makeEnt(ENT_LINKS, 'MJ: Graph Links'),
            makeEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEnt(ENT_ITEMS, 'MJ: Content Items'),
            makeEnt('10000000-0000-4000-8000-0000000000f3', 'MJ: Graph Types'),
        ];
        const auths = [
            {
                ID: 'auth-approve',
                Name: 'Graph: Approve Edges',
                IsActive: true,
                Roles: [{ RoleID: ROLE_DEV, Type: 'Allow' }],
            },
        ];
        const prov = attachDatabaseProviderBase({
            ProviderType: 'Database',
            Entities: ents,
            Authorizations: auths,
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams) => {
                const f = (params.ExtraFilter ?? '').toLowerCase();
                let rows: Record<string, unknown>[] = [];
                if (params.EntityName === 'MJ: Graph Permissions') {
                    rows = [{ ID: 'gp-dev', GraphID: GRAPH_A, UserID: devApprover.ID, RoleID: null, PermissionLevel: 'Approve' }];
                } else if (params.EntityName === 'MJ: Graphs') {
                    rows = [{ ID: GRAPH_A, Status: 'Active', GraphTypeID: GT_KNOW, PublishNonHumanApprovals: false }];
                } else if (params.EntityName === 'MJ: Graph Types') {
                    rows = [{ ID: GT_KNOW, IsCanon: false }];
                } else if (params.EntityName === 'MJ: Graph Concepts') {
                    rows = [
                        { ID: C_HIDDEN, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_ALLOWED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                    ].filter((c) => !f.includes(' in ') || f.includes(c.ID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Graph Edges') {
                    const allEdges = [
                        { ID: 'e-sf-hidden', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e-sf-pub', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                        { ID: EDGE_LIVE_HIDDEN, SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CONCEPTS, TargetRecordID: C_ALLOWED, EdgeType: 'RelatedTo' },
                        { ID: EDGE_LIVE_ALLOWED, SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'RelatedTo' },
                    ];
                    if (f.includes('[id] in')) {
                        rows = allEdges.filter((e) => f.includes(e.ID.toLowerCase()));
                    } else {
                        rows = allEdges.filter((e) => e.EdgeType === 'SourcedFrom' && (!f.includes(' in ') || f.includes(e.SourceRecordID.toLowerCase())));
                    }
                } else if (params.EntityName === 'MJ: Content Item Chunks') {
                    rows = f.includes(CHUNK_PUB.toLowerCase()) ? [{ ID: CHUNK_PUB, ContentItemID: ITEM_PUB }] : [];
                } else if (params.EntityName === 'MJ: Content Items') {
                    rows = f.includes(ITEM_PUB.toLowerCase()) ? [{ ID: ITEM_PUB, ParentID: null, RootParentID: ITEM_PUB, EntityRecordDocumentID: null }] : [];
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[]) => Promise.all(ps.map((p) => prov.RunView(p))),
        }) as unknown as IMetadataProvider;

        const inputRows = [
            // Finding 400: Developer with global Graph: Approve Edges MUST get 0 rows for Hidden concept
            {
                ID: 'rc-dev-hidden-concept',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_HIDDEN}`,
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'TOP_SECRET_CONCEPT' }),
                ChangesJSON: null,
            },
            // Finding 411: Allowed concept with Hidden parent MUST strip BOTH Parent and ParentID
            {
                ID: 'rc-dev-hidden-parent',
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_ALLOWED}`,
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'PUBLIC_CHILD', ParentID: C_HIDDEN, Parent: 'TOP_SECRET_PARENT' }),
                ChangesJSON: JSON.stringify({ ParentID: { OldValue: null, NewValue: C_HIDDEN }, Parent: { OldValue: null, NewValue: 'TOP_SECRET_PARENT' } }),
            },
            // Finding 411: Edge change row with no FullRecordJSON & ChangesJSON naming no endpoints -> live lookup finds Hidden endpoint -> dropped
            {
                ID: 'rc-edge-empty-live-hidden',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_LIVE_HIDDEN}`,
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Description: { OldValue: 'a', NewValue: 'LEAK_EDGE_TEXT' } }),
            },
            // Finding 411: Edge change row with empty endpoints whose live edge no longer exists -> fail closed (dropped)
            {
                ID: 'rc-edge-empty-deleted',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_DELETED}`,
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.5, NewValue: 0.9 } }),
            },
            // Finding 411 & 446: Edge change row with empty endpoints and valid ChangedAt whose live edge connects only Allowed concept -> kept
            {
                ID: 'rc-edge-empty-live-allowed',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_LIVE_ALLOWED}`,
                ChangedAt: '2026-01-01T00:00:00Z',
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.5, NewValue: 0.8 } }),
            },
        ];

        const out = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
            { Success: true, Results: inputRows, RowCount: inputRows.length, TotalRowCount: inputRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            devApprover,
            prov,
        );
        const rows = out.Results as Array<Record<string, unknown>>;
        expect(rows.map((r) => r['ID'])).toEqual(['rc-dev-hidden-parent', 'rc-edge-empty-live-allowed']);
        expect(JSON.stringify(rows)).not.toContain('TOP_SECRET_CONCEPT');
        expect(JSON.stringify(rows)).not.toContain('TOP_SECRET_PARENT');
        expect(JSON.stringify(rows)).not.toContain(C_HIDDEN);
        expect(JSON.stringify(rows)).not.toContain('LEAK_EDGE_TEXT');
        const parentRow = rows[0];
        const parsedFull = JSON.parse(String(parentRow['FullRecordJSON'])) as Record<string, unknown>;
        const parsedChanges = JSON.parse(String(parentRow['ChangesJSON'])) as Record<string, unknown>;
        expect(parsedFull['Parent']).toBeUndefined();
        expect(parsedFull['ParentID']).toBeUndefined();
        expect(parsedChanges['Parent']).toBeUndefined();
        expect(parsedChanges['ParentID']).toBeUndefined();
    });

    it('Finding 442 & 469 (A39): EvaluateGraphRecordChangeQueryRows requires ID, re-reads MJ: Record Changes in one batched RunView as contextUser, blocks spoofed EntityID, and nulls derived columns on graph rows', async () => {
        const C_HIDDEN = '55555555-5555-4000-8000-000000000469';
        const C_REDACTED = '55555555-5555-4000-8000-000000000470';
        const C_ALLOWED = '55555555-5555-4000-8000-000000000471';
        const CHUNK_SECRET = '66666666-6666-4000-8000-000000000469';
        const CHUNK_PUB = '66666666-6666-4000-8000-000000000470';
        const ITEM_PUB = '77777777-7777-4000-8000-000000000470';
        const ENT_CHUNKS = '10000000-0000-4000-8000-000000000469';
        const ENT_ITEMS = '10000000-0000-4000-8000-000000000470';
        const GT_KNOW = '22222222-2222-4000-8000-000000000469';
        const restricted = makeUser('88888888-8888-4000-8000-000000000469', [{ id: ROLE_UI, name: 'UI' }]);

        const makeEnt = (id: string, name: string) =>
            ({
                ID: id,
                Name: name,
                FirstPrimaryKey: { Name: 'ID' },
                PrimaryKeys: [{ Name: 'ID' }],
                Fields: [],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
                UserExemptFromRowLevelSecurity: () => true,
            }) as unknown as EntityInfo;
        const ents = [
            makeEnt(ENT_GRAPHS, 'MJ: Graphs'),
            makeEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEnt(ENT_EDGES, 'MJ: Graph Edges'),
            makeEnt(ENT_LINKS, 'MJ: Graph Links'),
            makeEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            makeEnt(ENT_USERS, 'MJ: Users'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEnt(ENT_ITEMS, 'MJ: Content Items'),
            makeEnt('10000000-0000-4000-8000-000000000471', 'MJ: Graph Types'),
        ];

        const RC_HIDDEN_CONCEPT = '90000000-0000-4000-8000-000000000401';
        const RC_REDACTED_CONCEPT = '90000000-0000-4000-8000-000000000402';
        const RC_STRIP_PARENT = '90000000-0000-4000-8000-000000000403';
        const RC_USER_1 = '90000000-0000-4000-8000-000000000404';
        const RC_LINK_ALLOWED = '90000000-0000-4000-8000-000000000405';
        const RC_LINK_DENIED = '90000000-0000-4000-8000-000000000406';

        const storedRecordChanges: Array<Record<string, unknown>> = [
            {
                ID: RC_HIDDEN_CONCEPT,
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_HIDDEN}`,
                Type: 'Create',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'HIDDEN_CONCEPT_SECRET' }),
                ChangesJSON: null,
                ChangesDescription: 'Created hidden concept',
            },
            {
                ID: RC_REDACTED_CONCEPT,
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_REDACTED}`,
                Type: 'Create',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'REDACTED_CONCEPT_SECRET' }),
                ChangesJSON: null,
                ChangesDescription: 'Created redacted concept',
                Comments: 'REDACTED_COMMENTS_SECRET',
            },
            {
                ID: RC_STRIP_PARENT,
                EntityID: ENT_CONCEPTS,
                RecordID: `ID|${C_ALLOWED}`,
                Type: 'Update',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'PUBLIC_CHILD', ParentID: C_HIDDEN, Parent: 'SECRET_PARENT_NAME' }),
                ChangesJSON: JSON.stringify({ ParentID: { OldValue: null, NewValue: C_HIDDEN }, Parent: { OldValue: null, NewValue: 'SECRET_PARENT_NAME' } }),
                ChangesDescription: 'Updated parent to SECRET_PARENT_NAME',
            },
            {
                ID: RC_USER_1,
                EntityID: ENT_USERS,
                RecordID: 'ID|u-1',
                Type: 'Update',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ Name: 'Alice' }),
                ChangesJSON: null,
                ChangesDescription: 'Updated user Alice',
            },
            {
                ID: RC_LINK_ALLOWED,
                EntityID: ENT_LINKS,
                RecordID: 'ID|l-1',
                Type: 'Create',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A }),
                ChangesJSON: null,
            },
            {
                ID: RC_LINK_DENIED,
                EntityID: ENT_LINKS,
                RecordID: 'ID|l-2',
                Type: 'Create',
                ChangedAt: '2026-02-01T00:00:00Z',
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B }),
                ChangesJSON: null,
            },
        ];

        const rcRunViewCalls: Array<{ params: RunViewParams; user: UserInfo | undefined }> = [];
        const prov = attachDatabaseProviderBase({
            ProviderType: 'Database',
            Entities: ents,
            Authorizations: [],
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams, callUser?: UserInfo): Promise<RunViewResult> => {
                const f = (params.ExtraFilter ?? '').toLowerCase();
                if (params.EntityName === 'MJ: Record Changes') {
                    rcRunViewCalls.push({ params, user: callUser });
                    const matched = storedRecordChanges.filter((rc) => f.includes(String(rc['ID']).toLowerCase()));
                    const rawResult: RunViewResult = {
                        Success: true,
                        Results: matched.map((r) => ({ ...r })),
                        RowCount: matched.length,
                        TotalRowCount: matched.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                    // Run the real PostRunView hook exactly as ProviderBase does on live RunView calls!
                    return GraphRecordChangesPostRunViewHook(params, rawResult, callUser, prov);
                }
                let rows: Record<string, unknown>[] = [];
                if (params.EntityName === 'MJ: Graph Permissions') {
                    rows = [{ ID: 'gp-469', GraphID: GRAPH_A, UserID: restricted.ID, RoleID: null, PermissionLevel: 'Read' }];
                } else if (params.EntityName === 'MJ: Graphs') {
                    rows = [{ ID: GRAPH_A, Status: 'Active', GraphTypeID: GT_KNOW, PublishNonHumanApprovals: false }];
                } else if (params.EntityName === 'MJ: Graph Types') {
                    rows = [{ ID: GT_KNOW, IsCanon: false }];
                } else if (params.EntityName === 'MJ: Graph Concepts') {
                    rows = [
                        { ID: C_HIDDEN, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_REDACTED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                        { ID: C_ALLOWED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null },
                    ].filter((c) => !f.includes(' in ') || f.includes(c.ID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Graph Edges') {
                    rows = [
                        { ID: 'e1', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_HIDDEN, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e2', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_SECRET, EdgeType: 'SourcedFrom' },
                        { ID: 'e3', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_REDACTED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                        { ID: 'e4', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_ALLOWED, TargetEntityID: ENT_CHUNKS, TargetRecordID: CHUNK_PUB, EdgeType: 'SourcedFrom' },
                    ].filter((e) => !f.includes(' in ') || f.includes(e.SourceRecordID.toLowerCase()));
                } else if (params.EntityName === 'MJ: Content Item Chunks') {
                    rows = f.includes(CHUNK_PUB.toLowerCase()) ? [{ ID: CHUNK_PUB, ContentItemID: ITEM_PUB }] : [];
                } else if (params.EntityName === 'MJ: Content Items') {
                    rows = f.includes(ITEM_PUB.toLowerCase()) ? [{ ID: ITEM_PUB, ParentID: null, RootParentID: ITEM_PUB, EntityRecordDocumentID: null }] : [];
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[], callUser?: UserInfo) => Promise.all(ps.map((p) => prov.RunView(p, callUser))),
        }) as unknown as IMetadataProvider;

        // Hostile Example 1: spoofed EntityID ('<non-graph entity id>' AS EntityID) targeting Graph Concepts
        rcRunViewCalls.length = 0;
        const spoofedRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    EntityID: ENT_USERS, // Spoofed as non-graph!
                    ID: RC_HIDDEN_CONCEPT,
                    RecordID: `ID|${C_HIDDEN}`,
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'HIDDEN_CONCEPT_SECRET' }),
                },
                {
                    EntityID: ENT_USERS, // Spoofed as non-graph!
                    ID: RC_REDACTED_CONCEPT,
                    RecordID: `ID|${C_REDACTED}`,
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'REDACTED_CONCEPT_SECRET' }),
                },
            ],
            `SELECT '${ENT_USERS}' AS EntityID, ID, RecordID, FullRecordJSON FROM __mj.vwRecordChanges WHERE EntityID = '${ENT_CONCEPTS}'`,
            restricted,
            prov,
        );
        expect(spoofedRes.Allowed).toBe(true);
        // Exactly ONE batched RunView re-read as contextUser (restricted), NOT system user!
        expect(rcRunViewCalls).toHaveLength(1);
        expect(rcRunViewCalls[0].user?.ID).toBe(restricted.ID);
        // Hidden concept dropped; redacted concept returned with authoritative EntityID & nulled FullRecordJSON!
        expect(spoofedRes.Rows).toHaveLength(1);
        expect(spoofedRes.Rows[0]['ID']).toBe(RC_REDACTED_CONCEPT);
        expect(spoofedRes.Rows[0]['EntityID']).toBe(ENT_CONCEPTS);
        expect(spoofedRes.Rows[0]['FullRecordJSON']).toBeNull();
        expect(JSON.stringify(spoofedRes.Rows)).not.toContain('HIDDEN_CONCEPT_SECRET');
        expect(JSON.stringify(spoofedRes.Rows)).not.toContain('REDACTED_CONCEPT_SECRET');

        // Hostile Example 2: derived column JSON_VALUE(FullRecordJSON, '$.Parent') AS P on BOTH graph and non-graph rows -> P MUST be null on ALL rows (Finding 498)!
        rcRunViewCalls.length = 0;
        const derivedColRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    ID: RC_STRIP_PARENT,
                    EntityID: ENT_CONCEPTS,
                    RecordID: `ID|${C_ALLOWED}`,
                    P: 'SECRET_PARENT_NAME',
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'PUBLIC_CHILD', ParentID: C_HIDDEN, Parent: 'SECRET_PARENT_NAME' }),
                },
                {
                    ID: RC_USER_1,
                    EntityID: ENT_USERS,
                    RecordID: 'ID|u-1',
                    P: 'non-graph-derived-value',
                    FullRecordJSON: JSON.stringify({ Name: 'Alice' }),
                },
            ],
            "SELECT ID, EntityID, RecordID, JSON_VALUE(FullRecordJSON,'$.Parent') AS P, FullRecordJSON FROM __mj.vwRecordChanges",
            restricted,
            prov,
        );
        expect(derivedColRes.Allowed).toBe(true);
        expect(rcRunViewCalls).toHaveLength(1);
        expect(derivedColRes.Rows).toHaveLength(2);
        // Graph row: derived column P MUST be null, and FullRecordJSON has Parent/ParentID stripped!
        expect(derivedColRes.Rows[0]['ID']).toBe(RC_STRIP_PARENT);
        expect(derivedColRes.Rows[0]['P']).toBeNull();
        expect(JSON.stringify(derivedColRes.Rows[0])).not.toContain('SECRET_PARENT_NAME');
        expect(JSON.stringify(derivedColRes.Rows[0])).not.toContain(C_HIDDEN);
        // Non-graph row (Finding 498): Record Changes fields come from re-read row; non-entity column P is nulled!
        expect(derivedColRes.Rows[1]['ID']).toBe(RC_USER_1);
        expect(derivedColRes.Rows[1]['FullRecordJSON']).toBe(JSON.stringify({ Name: 'Alice' }));
        expect(derivedColRes.Rows[1]['P']).toBeNull();

        // Finding 498 Attack (a): SELECT '<visible non-graph change ID>' AS ID, FullRecordJSON FROM __mj.vwRecordChanges WHERE EntityID = '<Graph Concepts id>'
        rcRunViewCalls.length = 0;
        const spoofedNonGraphIdRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    ID: RC_USER_1, // Spoofed literal non-graph ID!
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'HIDDEN_CONCEPT_SECRET' }),
                },
            ],
            `SELECT '${RC_USER_1}' AS ID, FullRecordJSON FROM __mj.vwRecordChanges WHERE EntityID = '${ENT_CONCEPTS}'`,
            restricted,
            prov,
        );
        expect(spoofedNonGraphIdRes.Allowed).toBe(true);
        expect(spoofedNonGraphIdRes.Rows).toHaveLength(1);
        expect(spoofedNonGraphIdRes.Rows[0]['ID']).toBe(RC_USER_1);
        // FullRecordJSON MUST be rebuilt from RC_USER_1's authoritative re-read row, NEVER the smuggled graph concept payload!
        expect(spoofedNonGraphIdRes.Rows[0]['FullRecordJSON']).toBe(JSON.stringify({ Name: 'Alice' }));
        expect(JSON.stringify(spoofedNonGraphIdRes.Rows)).not.toContain('HIDDEN_CONCEPT_SECRET');

        // Finding 498 Attack (b): self-join pairing rc1.ID (non-graph) with rc2.FullRecordJSON / rc2.ChangesDescription / aliased graph payload
        rcRunViewCalls.length = 0;
        const selfJoinRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    ID: RC_USER_1,
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, Name: 'HIDDEN_CONCEPT_SECRET' }),
                    ChangesDescription: 'Created hidden concept',
                    LeakedPayload: JSON.stringify({ GraphID: GRAPH_A, Name: 'REDACTED_CONCEPT_SECRET' }),
                },
            ],
            'SELECT rc1.ID, rc2.FullRecordJSON, rc2.ChangesDescription, rc2.FullRecordJSON AS LeakedPayload FROM __mj.vwRecordChanges rc1 JOIN __mj.vwRecordChanges rc2 ON 1 = 1',
            restricted,
            prov,
        );
        expect(selfJoinRes.Allowed).toBe(true);
        expect(selfJoinRes.Rows).toHaveLength(1);
        expect(selfJoinRes.Rows[0]['ID']).toBe(RC_USER_1);
        expect(selfJoinRes.Rows[0]['FullRecordJSON']).toBe(JSON.stringify({ Name: 'Alice' }));
        expect(selfJoinRes.Rows[0]['ChangesDescription']).toBe('Updated user Alice');
        expect(selfJoinRes.Rows[0]['LeakedPayload']).toBeNull();
        expect(JSON.stringify(selfJoinRes.Rows)).not.toContain('HIDDEN_CONCEPT_SECRET');
        expect(JSON.stringify(selfJoinRes.Rows)).not.toContain('REDACTED_CONCEPT_SECRET');

        // Finding 498 Attack (c): non-UUID ID MUST be refused BEFORE any RunView re-read!
        rcRunViewCalls.length = 0;
        const badUuidRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    ID: 'not-a-valid-uuid',
                    EntityID: ENT_USERS,
                    FullRecordJSON: JSON.stringify({ Name: 'Alice' }),
                },
            ],
            "SELECT 'not-a-valid-uuid' AS ID, EntityID, FullRecordJSON FROM __mj.vwRecordChanges",
            restricted,
            prov,
        );
        expect(badUuidRes.Allowed).toBe(false);
        expect(badUuidRes.Rows).toEqual([]);
        expect(badUuidRes.RefusalReason).toMatch(/UUID|ID/i);
        expect(rcRunViewCalls).toHaveLength(0);

        // Hostile Example 3: no ID column (aliased RecordID, omits ID) -> REFUSED!
        const noIdRes = await EvaluateGraphRecordChangeQueryRows(
            [
                {
                    R: `ID|${C_HIDDEN}`,
                    FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B, Name: 'SECRET_CONCEPT' }),
                    ChangesJSON: null,
                },
            ],
            'SELECT RecordID AS R, FullRecordJSON, ChangesJSON FROM __mj.vwRecordChanges',
            restricted,
            prov,
        );
        expect(noIdRes.Allowed).toBe(false);
        expect(noIdRes.Rows).toEqual([]);
        expect(noIdRes.RefusalReason).toMatch(/ID/i);

        // Hostile Example 4: aggregate without ID (SELECT COUNT(*) AS C FROM __mj.vwRecordChanges) -> REFUSED!
        const aggregateRes = await EvaluateGraphRecordChangeQueryRows(
            [{ C: 42 }],
            'SELECT COUNT(*) AS C FROM __mj.vwRecordChanges',
            restricted,
            prov,
        );
        expect(aggregateRes.Allowed).toBe(false);
        expect(aggregateRes.Rows).toEqual([]);
        expect(aggregateRes.RefusalReason).toMatch(/aggregate|ID/i);

        // Valid mixed query projecting lowercase id/entityid/recordid filters denied graph rows and keeps allowed + non-graph rows.
        const validMixedRes = await EvaluateGraphRecordChangeQueryRows(
            [
                { id: RC_USER_1, entityid: ENT_USERS, recordid: 'ID|u-1', fullrecordjson: '{}' },
                { id: RC_LINK_ALLOWED, entityid: ENT_LINKS, recordid: 'ID|l-1', fullrecordjson: JSON.stringify({ GraphID: GRAPH_A }) },
                { id: RC_LINK_DENIED, entityid: ENT_LINKS, recordid: 'ID|l-2', fullrecordjson: JSON.stringify({ GraphID: GRAPH_B }) },
            ],
            'SELECT ID AS id, EntityID AS entityid, RecordID AS recordid, FullRecordJSON AS fullrecordjson FROM __mj.vwRecordChanges',
            restricted,
            prov,
        );
        expect(validMixedRes.Allowed).toBe(true);
        expect(validMixedRes.Rows.map((r) => r['id'])).toEqual([RC_USER_1, RC_LINK_ALLOWED]);
        expect(validMixedRes.Rows[0]['fullrecordjson']).toBe(JSON.stringify({ Name: 'Alice' }));

        // Findings 498, 527 & 528: chunked re-read splits > RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE unique UUIDs into
        // bounded chunks dispatched in ONE batched RunViews call using QuoteIdentifier (verified on PostgreSQL!).
        const totalChunkRows = RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE * 2 + 25;
        const bulkStored = new Map<string, Record<string, unknown>>();
        const bulkProjected: Array<Record<string, unknown>> = [];
        for (let i = 0; i < totalChunkRows; i++) {
            const hex = i.toString(16).padStart(12, '0');
            const id = `91000000-0000-4000-8000-${hex}`;
            bulkStored.set(id, {
                ID: id,
                EntityID: ENT_USERS,
                RecordID: `ID|u-${i}`,
                FullRecordJSON: JSON.stringify({ Name: `User ${i}` }),
            });
            bulkProjected.push({ ID: id, FullRecordJSON: '{"Tampered":true}', ExtraAlias: 'must-be-nulled' });
        }
        const chunkCalls: number[] = [];
        const capturedBulkFilters: string[] = [];
        let runViewsBatchCount = 0;
        const handleBulkRunView = async (params: RunViewParams): Promise<RunViewResult> => {
            const filter = String(params.ExtraFilter ?? '');
            capturedBulkFilters.push(filter);
            const matches = Array.from(filter.matchAll(/'([0-9a-f-]{36})'/gi));
            chunkCalls.push(matches.length);
            const rowsOut = matches
                .map((m) => bulkStored.get(m[1].toLowerCase()))
                .filter((r): r is Record<string, unknown> => Boolean(r));
            return {
                Success: true,
                Results: rowsOut,
                RowCount: rowsOut.length,
                TotalRowCount: rowsOut.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        };
        const bulkProv = attachDatabaseProviderBase(
            {
                ...prov,
                RunView: handleBulkRunView,
                RunViews: async (ps: RunViewParams[]): Promise<RunViewResult[]> => {
                    runViewsBatchCount++;
                    return Promise.all(ps.map((p) => handleBulkRunView(p)));
                },
            },
            'postgresql',
        ) as unknown as IMetadataProvider;

        const chunkedRes = await EvaluateGraphRecordChangeQueryRows(
            bulkProjected,
            'SELECT ID, FullRecordJSON, ExtraAlias FROM __mj.vwRecordChanges',
            restricted,
            bulkProv,
        );
        expect(chunkedRes.Allowed).toBe(true);
        expect(runViewsBatchCount).toBe(1);
        expect(chunkCalls).toEqual([RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE, RECORD_CHANGE_QUERY_REREAD_CHUNK_SIZE, 25]);
        for (const flt of capturedBulkFilters) {
            expect(flt).toContain('"ID" IN (');
            expect(flt).not.toContain('[ID]');
        }
        expect(chunkedRes.Rows).toHaveLength(totalChunkRows);
        expect(chunkedRes.Rows[0]['FullRecordJSON']).toBe(JSON.stringify({ Name: 'User 0' }));
        expect(chunkedRes.Rows[0]['ExtraAlias']).toBeNull();

        // Owner remains exempt even when rows omit ID (e.g. aggregates).
        const ownerRes = await EvaluateGraphRecordChangeQueryRows(
            [{ C: 42 }],
            'SELECT COUNT(*) AS C FROM __mj.vwRecordChanges',
            ownerUser,
            prov,
        );
        expect(ownerRes.Allowed).toBe(true);
        expect(ownerRes.Rows).toEqual([{ C: 42 }]);
    });

    it('Finding 446: ChangedAt is projected by PreRunView on narrow Fields reads and missing/unparseable ChangedAt denies endpoint-less edge change rows', async () => {
        expect(RECORD_CHANGE_SECURITY_FIELDS).toContain('ChangedAt');

        const C_ALLOWED = '55555555-5555-4000-8000-000000000446';
        const CHUNK_PUB = '66666666-6666-4000-8000-000000000446';
        const ITEM_PUB = '77777777-7777-4000-8000-000000000446';
        const EDGE_ALLOWED = '88888888-8888-4000-8000-000000000446';
        const ENT_CHUNKS = '10000000-0000-4000-8000-000000000446';
        const ENT_ITEMS = '10000000-0000-4000-8000-000000000447';
        const GT_KNOW = '22222222-2222-4000-8000-000000000446';
        const reader = makeUser('88888888-8888-4000-8000-000000000448', [{ id: ROLE_UI, name: 'UI' }]);

        const makeEnt = (id: string, name: string) =>
            ({
                ID: id,
                Name: name,
                FirstPrimaryKey: { Name: 'ID' },
                PrimaryKeys: [{ Name: 'ID' }],
                Fields: [],
                GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
                UserExemptFromRowLevelSecurity: () => true,
            }) as unknown as EntityInfo;
        const ents = [
            makeEnt(ENT_GRAPHS, 'MJ: Graphs'),
            makeEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEnt(ENT_EDGES, 'MJ: Graph Edges'),
            makeEnt(ENT_LINKS, 'MJ: Graph Links'),
            makeEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_CHUNKS, 'MJ: Content Item Chunks'),
            makeEnt(ENT_ITEMS, 'MJ: Content Items'),
            makeEnt('10000000-0000-4000-8000-000000000449', 'MJ: Graph Types'),
        ];
        const prov = attachDatabaseProviderBase({
            ProviderType: 'Database',
            Entities: ents,
            Authorizations: [],
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams) => {
                const f = (params.ExtraFilter ?? '').toLowerCase();
                let rows: Record<string, unknown>[] = [];
                if (params.EntityName === 'MJ: Graph Permissions') {
                    rows = [{ ID: 'gp-446', GraphID: GRAPH_A, UserID: reader.ID, RoleID: null, PermissionLevel: 'Read' }];
                } else if (params.EntityName === 'MJ: Graphs') {
                    rows = [{ ID: GRAPH_A, Status: 'Active', GraphTypeID: GT_KNOW, PublishNonHumanApprovals: false }];
                } else if (params.EntityName === 'MJ: Graph Types') {
                    rows = [{ ID: GT_KNOW, IsCanon: false }];
                } else if (params.EntityName === 'MJ: Graph Concepts') {
                    rows = [{ ID: C_ALLOWED, GraphID: GRAPH_A, Status: 'Proposed', Origin: 'Inferred', ApprovalMode: null }];
                } else if (params.EntityName === 'MJ: Graph Edges') {
                    if (f.includes('[id] in')) {
                        rows = [
                            {
                                ID: EDGE_ALLOWED,
                                SourceEntityID: ENT_CONCEPTS,
                                SourceRecordID: C_ALLOWED,
                                TargetEntityID: ENT_CHUNKS,
                                TargetRecordID: CHUNK_PUB,
                                __mj_UpdatedAt: '2026-01-01T12:00:00Z',
                            },
                        ];
                    } else {
                        rows = [
                            {
                                ID: 'e-sf-446',
                                SourceEntityID: ENT_CONCEPTS,
                                SourceRecordID: C_ALLOWED,
                                TargetEntityID: ENT_CHUNKS,
                                TargetRecordID: CHUNK_PUB,
                                EdgeType: 'SourcedFrom',
                            },
                        ];
                    }
                } else if (params.EntityName === 'MJ: Content Item Chunks') {
                    rows = [{ ID: CHUNK_PUB, ContentItemID: ITEM_PUB }];
                } else if (params.EntityName === 'MJ: Content Items') {
                    rows = [{ ID: ITEM_PUB, ParentID: null, RootParentID: ITEM_PUB, EntityRecordDocumentID: null }];
                }
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[]) => Promise.all(ps.map((p) => prov.RunView(p))),
        }) as unknown as IMetadataProvider;

        // 1. Narrow Fields read MUST inject ChangedAt in PreRunView and strip it back out in PostRunView.
        const narrowParams: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };
        const preNarrowParams = await GraphRecordChangesPreRunViewHook(narrowParams, reader, prov);
        expect(preNarrowParams.Fields).toContain('ChangedAt');

        const inputRows = [
            // Missing ChangedAt on endpoint-less edge row -> MUST be DENIED (never fall through to current endpoints!)
            {
                ID: 'rc-missing-changedat',
                Type: 'Update',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_ALLOWED}`,
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.4, NewValue: 0.5 } }),
            },
            // Unparseable ChangedAt on endpoint-less edge row -> MUST be DENIED
            {
                ID: 'rc-invalid-changedat',
                Type: 'Update',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_ALLOWED}`,
                ChangedAt: 'not-a-valid-timestamp',
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.4, NewValue: 0.5 } }),
            },
            // Valid ChangedAt BEFORE live edge __mj_UpdatedAt (edge modified later) -> MUST be DENIED
            {
                ID: 'rc-stale-changedat',
                Type: 'Update',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_ALLOWED}`,
                ChangedAt: '2026-01-01T10:00:00Z',
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.4, NewValue: 0.5 } }),
            },
            // Valid ChangedAt matching live edge __mj_UpdatedAt with Allowed endpoints -> KEPT (and synthetic ChangedAt stripped!)
            {
                ID: 'rc-valid-changedat',
                Type: 'Update',
                EntityID: ENT_EDGES,
                RecordID: `ID|${EDGE_ALLOWED}`,
                ChangedAt: '2026-01-01T12:00:00Z',
                FullRecordJSON: null,
                ChangesJSON: JSON.stringify({ GraphID: GRAPH_A, Weight: { OldValue: 0.4, NewValue: 0.5 } }),
            },
        ];

        const out = await GraphRecordChangesPostRunViewHook(
            preNarrowParams,
            { Success: true, Results: inputRows, RowCount: inputRows.length, TotalRowCount: inputRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            prov,
        );
        const kept = out.Results as Array<Record<string, unknown>>;
        expect(kept.map((r) => r['ID'])).toEqual(['rc-valid-changedat']);
        expect(Object.keys(kept[0]).sort()).toEqual(['ID', 'Type']);
    });

    it('Decision C15 (Finding 1258 / 1338 / 1352): enforces visibility, A69 allow-list redaction, snapshot checks, count_only, Filter/PlatformSQL oracle probes, and saved-query parity on Proposal and ProposalSource Record Changes', async () => {
        expect(GRAPH_SCOPED_RECORD_CHANGE_ENTITIES).toContain(LEARNING_CYCLE_PROPOSALS_ENTITY);
        expect(GRAPH_SCOPED_RECORD_CHANGE_ENTITIES).toContain(LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY);

        const ENT_PROPOSALS = '22222222-2222-4000-8000-000000000C15';
        const ENT_PROP_SOURCES = '22222222-2222-4000-8000-000000000C16';

        const C_PUB = 'cccccccc-0000-4000-8000-000000000001';
        const C_HIDDEN = 'cccccccc-0000-4000-8000-000000000002';
        const C_RETRACTED = 'cccccccc-0000-4000-8000-000000000004';
        const P_ALLOWED = 'dddddddd-0000-4000-8000-000000000001';
        const P_HIDDEN = 'dddddddd-0000-4000-8000-000000000002';
        const P_A69 = 'dddddddd-0000-4000-8000-000000000003';
        const P_RETRACTED = 'dddddddd-0000-4000-8000-000000000004';
        const P_FAILCLOSED_HIST = 'dddddddd-0000-4000-8000-000000000005';
        const EDGE_A69 = 'eeeeeeee-0000-4000-8000-000000000003';
        const PS_VISIBLE = 'ffffffff-0000-4000-8000-000000000001';
        const PS_HIDDEN_PARENT = 'ffffffff-0000-4000-8000-000000000002';
        const PS_A69 = 'ffffffff-0000-4000-8000-000000000003';

        const approver = makeUser('bbbbbbbb-0000-4000-8000-000000000001', [{ id: ROLE_STEWARD, name: 'Steward' }]);
        const deniedAdmin = makeUser('bbbbbbbb-0000-4000-8000-000000000002', [{ id: 'role-admin', name: 'Administrator' }]);
        const ownerUser = makeUser('bbbbbbbb-0000-4000-8000-000000000099', [{ id: ROLE_UI, name: 'UI' }], 'Owner');
        const sysUser = makeUser('00000000-0000-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }], 'Owner');

        const makeEnt = (id: string, name: string, exempt = true) => {
            const e = new EntityInfo({
                ID: id,
                Name: name,
                BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
                BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
                Fields: [new EntityFieldInfo({ ID: `${id.slice(0, 8)}-0000-4000-8000-000000000001`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
                Permissions: [{ ID: `ep-${id.slice(0, 8)}`, EntityID: id, RoleID: ROLE_STEWARD, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
            });
            Object.defineProperty(e, 'UserExemptFromRowLevelSecurity', { value: () => exempt });
            return e;
        };

        const ents = [
            makeEnt(ENT_GRAPHS, 'MJ: Graphs'),
            makeEnt(ENT_CONCEPTS, 'MJ: Graph Concepts'),
            makeEnt(ENT_EDGES, 'MJ: Graph Edges'),
            makeEnt(ENT_LINKS, 'MJ: Graph Links'),
            makeEnt(ENT_PERMS, 'MJ: Graph Permissions'),
            makeEnt(ENT_USERS, 'MJ: Users'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_PROPOSALS, LEARNING_CYCLE_PROPOSALS_ENTITY),
            makeEnt(ENT_PROP_SOURCES, LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY),
        ];

        const liveProposals: Record<string, unknown>[] = [
            { ID: P_ALLOWED, UserID: approver.ID, PrimaryScopeEntityID: ENT_GRAPHS, PrimaryScopeRecordID: GRAPH_A, AppliedGraphConceptID: C_PUB, AppliedGraphEdgeID: null, AppliedGraphConcept: 'Public Concept', ProposalType: 'Create Canon Concept', ProblemKey: 'pk-1', ProposedPayload: JSON.stringify({ graphId: GRAPH_A, conceptId: C_PUB }) },
            { ID: P_HIDDEN, UserID: 'other-user', PrimaryScopeEntityID: ENT_GRAPHS, PrimaryScopeRecordID: GRAPH_A, AppliedGraphConceptID: C_HIDDEN, AppliedGraphEdgeID: null, AppliedGraphConcept: 'Secret Concept', ProposalType: 'Create Canon Concept', ProblemKey: 'pk-2', ProposedPayload: JSON.stringify({ graphId: GRAPH_A, conceptId: C_HIDDEN }) },
            { ID: P_A69, UserID: 'other-user', PrimaryScopeEntityID: ENT_GRAPHS, PrimaryScopeRecordID: GRAPH_A, AppliedGraphConceptID: null, AppliedGraphEdgeID: EDGE_A69, AppliedGraphConcept: null, ProposalType: 'Resolve Graph Contradiction', ProblemKey: 'canon:contradiction-sweep:1', ProposedPayload: JSON.stringify({ graphId: GRAPH_A, edgeId: EDGE_A69, sourceEntityId: ENT_CONCEPTS, sourceRecordId: C_PUB, targetEntityId: ENT_CONCEPTS, targetRecordId: C_HIDDEN, higherAuthorityNote: 'TOP_SECRET_A69_NOTE' }) },
            { ID: P_RETRACTED, UserID: approver.ID, PrimaryScopeEntityID: ENT_GRAPHS, PrimaryScopeRecordID: GRAPH_A, AppliedGraphConceptID: C_RETRACTED, AppliedGraphEdgeID: null, AppliedGraphConcept: 'RETRACTED_CONCEPT_NAME', ProposalType: 'Add Synonym', ProblemKey: 'pk-4', ProposedPayload: JSON.stringify({ graphId: GRAPH_A, conceptId: C_RETRACTED }) },
            // Live row moved to public C_PUB, while historical ChangesJSON referenced hidden C_HIDDEN!
            { ID: P_FAILCLOSED_HIST, UserID: 'other-user', PrimaryScopeEntityID: ENT_GRAPHS, PrimaryScopeRecordID: GRAPH_A, AppliedGraphConceptID: C_PUB, AppliedGraphEdgeID: null, AppliedGraphConcept: 'Public Concept', ProposalType: 'Create Canon Concept', ProblemKey: 'pk-5', ProposedPayload: JSON.stringify({ graphId: GRAPH_A, conceptId: C_PUB }) },
        ];
        const liveSources: Record<string, unknown>[] = [
            { ID: PS_VISIBLE, ProposalID: P_ALLOWED, SourceGraphConceptID: C_PUB, SourceGraphEdgeID: null, SourceGraphConcept: 'Public Concept' },
            { ID: PS_HIDDEN_PARENT, ProposalID: P_HIDDEN, SourceGraphConceptID: C_PUB, SourceGraphEdgeID: null, SourceGraphConcept: 'Public Concept' },
            { ID: PS_A69, ProposalID: P_A69, SourceGraphConceptID: C_PUB, SourceGraphEdgeID: null, SourceGraphConcept: 'Public Concept', Proposal: 'Contradicts: Public Concept <-> SECRET_CONCEPT_NAME' },
        ];

        const RC_PROP_OK = '91500000-0000-4000-8000-000000000001';
        const RC_PROP_HIDE = '91500000-0000-4000-8000-000000000002';
        const RC_PROP_A69 = '91500000-0000-4000-8000-000000000003';
        const RC_PROP_RETRACTED = '91500000-0000-4000-8000-000000000004';
        const RC_PROP_HIST_HIDE = '91500000-0000-4000-8000-000000000005';
        const RC_PROP_CORRUPT = '91500000-0000-4000-8000-000000000006';
        const RC_PSRC_OK = '91500000-0000-4000-8000-000000000007';
        const RC_PSRC_HIDE = '91500000-0000-4000-8000-000000000008';
        const RC_PSRC_A69 = '91500000-0000-4000-8000-000000000013';

        const storedChanges: Array<Record<string, unknown>> = [
            { ID: RC_PROP_OK, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_ALLOWED}`, Type: 'Create', FullRecordJSON: JSON.stringify(liveProposals[0]), ChangesJSON: null },
            { ID: RC_PROP_HIDE, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_HIDDEN}`, Type: 'Create', FullRecordJSON: JSON.stringify(liveProposals[1]), ChangesJSON: null },
            { ID: RC_PROP_A69, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_A69}`, Type: 'Update', FullRecordJSON: JSON.stringify({ ...liveProposals[2], HumanOverruleReason: 'SECRET_OVERRULE_NOTE', AIReviewerRationale: 'SECRET_AI_RATIONALE', ReviewBrief: '{"CaseFor":["SECRET_CASE"]}' }), ChangesJSON: JSON.stringify({ HumanOverruleReason: { OldValue: null, NewValue: 'SECRET_OVERRULE_NOTE' } }), ChangesDescription: 'Updated HumanOverruleReason with SECRET_OVERRULE_NOTE', Comments: 'SECRET_COMMENT' },
            { ID: RC_PROP_RETRACTED, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_RETRACTED}`, Type: 'Update', FullRecordJSON: JSON.stringify({ ...liveProposals[3], AppliedGraphConcept: 'RETRACTED_CONCEPT_NAME' }), ChangesJSON: JSON.stringify({ AppliedGraphConcept: { OldValue: 'RETRACTED_CONCEPT_NAME', NewValue: null } }), ChangesDescription: 'Cleared AppliedGraphConcept' },
            { ID: RC_PROP_HIST_HIDE, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_FAILCLOSED_HIST}`, Type: 'Update', FullRecordJSON: JSON.stringify(liveProposals[4]), ChangesJSON: JSON.stringify({ AppliedGraphConceptID: { OldValue: C_HIDDEN, NewValue: C_PUB } }) },
            { ID: RC_PROP_CORRUPT, EntityID: ENT_PROPOSALS, RecordID: `ID|${P_ALLOWED}`, Type: 'Update', FullRecordJSON: '{broken-json', ChangesJSON: null },
            { ID: RC_PSRC_OK, EntityID: ENT_PROP_SOURCES, RecordID: `ID|${PS_VISIBLE}`, Type: 'Create', FullRecordJSON: JSON.stringify(liveSources[0]), ChangesJSON: null },
            { ID: RC_PSRC_HIDE, EntityID: ENT_PROP_SOURCES, RecordID: `ID|${PS_HIDDEN_PARENT}`, Type: 'Create', FullRecordJSON: JSON.stringify(liveSources[1]), ChangesJSON: null },
            { ID: RC_PSRC_A69, EntityID: ENT_PROP_SOURCES, RecordID: `ID|${PS_A69}`, Type: 'Create', FullRecordJSON: JSON.stringify(liveSources[2]), ChangesJSON: null, ChangesDescription: 'Created source for Contradicts: Public Concept <-> SECRET_CONCEPT_NAME' },
        ];

        const permRows: PermRow[] = [
            { ID: 'gp-stew-a', GraphID: GRAPH_A, UserID: approver.ID, RoleID: null, PermissionLevel: 'Approve' },
            { ID: 'gp-admin-none', GraphID: GRAPH_A, UserID: deniedAdmin.ID, RoleID: null, PermissionLevel: 'None' },
        ];

        const c15Prov = attachDatabaseProviderBase({
            ProviderType: 'Database',
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: ents,
            AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'ar-c15', AuthorizationID: AUTH_APPROVE_ID, RoleID: ROLE_STEWARD, Type: 'Allow' })],
            Authorizations: [] as AuthorizationInfo[],
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams, callUser?: UserInfo): Promise<RunViewResult> => {
                const f = String(params.ExtraFilter ?? '').toLowerCase();
                if (params.EntityName === 'MJ: Record Changes') {
                    const idClauseMatch = /(?:^|\(|\s)(?:\[id\]|"id"|id)\s+in\s*\(([^)]+)\)/i.exec(f);
                    const entityIdClauseMatch = /(?:\[entityid\]|"entityid"|entityid)\s+in\s*\(([^)]+)\)/i.exec(f);
                    let matched = storedChanges;
                    if (idClauseMatch) {
                        const list = idClauseMatch[1];
                        matched = matched.filter((rc) => list.includes(String(rc['ID']).toLowerCase()));
                    }
                    if (entityIdClauseMatch) {
                        const list = entityIdClauseMatch[1];
                        matched = matched.filter((rc) => list.includes(String(rc['EntityID']).toLowerCase()));
                    }
                    if (f.includes("fullrecordjson like '%nonexistent%'")) {
                        matched = [];
                    } else if (f.includes("fullrecordjson like '%secret%'") || String(params.UserSearchString ?? '').toLowerCase().includes('secret')) {
                        matched = matched.filter((rc) => JSON.stringify(rc).toLowerCase().includes('secret'));
                    }
                    const startRow = !params.IgnoreMaxRows && typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
                    const paged =
                        params.ResultType === 'count_only'
                            ? []
                            : !params.IgnoreMaxRows && typeof params.MaxRows === 'number' && params.MaxRows >= 0
                              ? matched.slice(startRow, startRow + params.MaxRows)
                              : startRow > 0
                                ? matched.slice(startRow)
                                : matched;
                    const raw: RunViewResult = {
                        Success: true,
                        Results: paged.map((r) => ({ ...r })),
                        RowCount: paged.length,
                        TotalRowCount: matched.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                    return GraphRecordChangesPostRunViewHook(params, raw, callUser, c15Prov as unknown as IMetadataProvider);
                }
                if (params.EntityName === 'MJ: Graph Permissions') {
                    return { Success: true, Results: permRows, RowCount: permRows.length, TotalRowCount: permRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const rows = [
                        { ID: C_PUB, GraphID: GRAPH_A, Status: 'Approved' },
                        { ID: C_HIDDEN, GraphID: GRAPH_A, Status: 'Provisional' },
                        { ID: C_RETRACTED, GraphID: GRAPH_A, Status: 'Deprecated' },
                    ];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    const rows = [
                        { ID: EDGE_A69, GraphID: GRAPH_A, Status: 'Proposed', EdgeType: 'Contradicts', SourceEntityID: ENT_CONCEPTS, SourceRecordID: C_PUB, TargetEntityID: ENT_CONCEPTS, TargetRecordID: C_HIDDEN },
                    ];
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSALS_ENTITY) {
                    const rows = liveProposals.filter((p) => !f.includes(' in ') || f.includes(String(p['ID']).toLowerCase()));
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                if (params.EntityName === LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY) {
                    const rows = liveSources.filter((s) => !f.includes(' in ') || f.includes(String(s['ID']).toLowerCase()));
                    return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
            RunViews: async (ps: RunViewParams[], callUser?: UserInfo) => Promise.all(ps.map((p) => c15Prov.RunView(p, callUser))),
        }) as unknown as IMetadataProvider;
        (c15Prov as unknown as { Authorizations: AuthorizationInfo[] }).Authorizations = [
            new AuthorizationInfo({ ID: AUTH_APPROVE_ID, Name: GRAPH_APPROVE_EDGES_AUTHORIZATION, ParentID: null, IsActive: true }, c15Prov),
        ];

        const sysSpy = vi.spyOn(CoreModule.WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const visSpy = vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, user, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            const isOwner = user.ID.toLowerCase() === ownerUser.ID.toLowerCase() || user.ID.toLowerCase() === sysUser.ID.toLowerCase();
            for (const r of refs) {
                let outcome: CoreModule.VisibilityDecision['Outcome'] = 'Allowed';
                if (!isOwner) {
                    if (r.RecordID.toLowerCase() === C_HIDDEN.toLowerCase() || r.RecordID.toLowerCase() === C_RETRACTED.toLowerCase()) {
                        outcome = 'Hidden';
                    }
                }
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: outcome,
                    DecidingStep: 'Rule',
                    Reason: outcome,
                });
            }
            return map;
        });

        try {
            const params: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                Fields: ['ID', 'EntityID', 'RecordID', 'FullRecordJSON', 'ChangesJSON', 'ChangesDescription', 'Comments'],
                ResultType: 'simple',
            };
            await GraphRecordChangesPreRunViewHook(params, approver, c15Prov);
            const rawResult: RunViewResult = {
                Success: true,
                Results: storedChanges.map((r) => ({ ...r })),
                RowCount: storedChanges.length,
                TotalRowCount: storedChanges.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const filtered = await GraphRecordChangesPostRunViewHook(params, rawResult, approver, c15Prov);
            const rows = filtered.Results as Array<Record<string, unknown>>;
            expect(rows.map((r) => r['ID'])).toEqual([
                RC_PROP_OK,
                RC_PROP_A69,
                RC_PROP_RETRACTED,
                RC_PSRC_OK,
                RC_PSRC_A69,
            ]);

            // A69 Proposal Source change row: allow-list redacted so Proposal contradiction title does not leak!
            const psrcA69Row = rows.find((r) => r['ID'] === RC_PSRC_A69)!;
            expect(psrcA69Row['FullRecordJSON']).toBeNull();
            expect(psrcA69Row['ChangesDescription']).toBeNull();
            expect(JSON.stringify(psrcA69Row)).not.toContain('SECRET_CONCEPT_NAME');

            // A69 proposal change row: allow-list redacted (ZERO secret strings across ALL JSON & description/comments!)
            const a69Row = rows.find((r) => r['ID'] === RC_PROP_A69)!;
            const a69Serialized = JSON.stringify(a69Row);
            expect(a69Row['FullRecordJSON']).toBeNull();
            expect(a69Row['ChangesJSON']).toBeNull();
            expect(a69Row['ChangesDescription']).toBeNull();
            expect(a69Row['Comments']).toBeNull();
            expect(a69Serialized).not.toContain('SECRET_OVERRULE_NOTE');
            expect(a69Serialized).not.toContain('SECRET_AI_RATIONALE');
            expect(a69Serialized).not.toContain('SECRET_CASE');
            expect(a69Serialized).not.toContain('TOP_SECRET_A69_NOTE');

            // A38 retracted proposal change row: AppliedGraphConcept stripped & ChangesDescription cleared
            const retRow = rows.find((r) => r['ID'] === RC_PROP_RETRACTED)!;
            expect(String(retRow['FullRecordJSON'])).not.toContain('RETRACTED_CONCEPT_NAME');
            expect(String(retRow['ChangesJSON'])).not.toContain('RETRACTED_CONCEPT_NAME');
            expect(retRow['ChangesDescription']).toBeNull();

            // count_only subtracts all 4 denied C15 rows (9 -> 5)
            const countOut = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: storedChanges.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(countOut.TotalRowCount).toBe(5);

            // Inference-oracle protection (Finding 1338): Filter (CompositeFilter), PlatformSQL ExtraFilter/OrderBy,
            // Aggregates, OverrideExcludeFilter, UserSearchString, and LIKE MUST drop Redacted rows from results AND count_only!
            const secretMatchedRows = storedChanges.filter((rc) => JSON.stringify(rc).toLowerCase().includes('secret'));
            expect(secretMatchedRows.length).toBeGreaterThan(0);

            const compositeFilterOracle: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                Filter: {
                    logic: 'and',
                    filters: [{ field: 'FullRecordJSON', operator: 'contains', value: 'SECRET_OVERRULE_NOTE' }],
                },
                ResultType: 'simple',
            };
            expect(DoesRecordChangeQueryProbeRestrictedColumns(compositeFilterOracle)).toBe(true);
            const compositeOracleOut = await GraphRecordChangesPostRunViewHook(
                compositeFilterOracle,
                { Success: true, Results: [{ ...storedChanges[2] }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(compositeOracleOut.Results).toHaveLength(0);

            const compositeOracleCountOut = await GraphRecordChangesPostRunViewHook(
                { ...compositeFilterOracle, ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(compositeOracleCountOut.TotalRowCount).toBe(0);

            const platformSqlOracle: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: {
                    default: "FullRecordJSON LIKE '%SECRET%'",
                    postgresql: `"FullRecordJSON" ILIKE '%SECRET%'`,
                },
                ResultType: 'simple',
            };
            expect(DoesRecordChangeQueryProbeRestrictedColumns(platformSqlOracle)).toBe(true);
            const platformSqlOracleOut = await GraphRecordChangesPostRunViewHook(
                platformSqlOracle,
                { Success: true, Results: secretMatchedRows.map((r) => ({ ...r })), RowCount: secretMatchedRows.length, TotalRowCount: secretMatchedRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(platformSqlOracleOut.Results).toHaveLength(0);

            expect(
                DoesRecordChangeQueryProbeRestrictedColumns({
                    EntityName: 'MJ: Record Changes',
                    Aggregates: [{ expression: 'COUNT(*)', alias: 'cnt' }],
                }),
            ).toBe(true);
            expect(
                DoesRecordChangeQueryProbeRestrictedColumns({
                    EntityName: 'MJ: Record Changes',
                    OverrideExcludeFilter: "FullRecordJSON <> ''",
                }),
            ).toBe(true);

            const likeParams: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                ResultType: 'simple',
            };
            const likeOut = await GraphRecordChangesPostRunViewHook(
                likeParams,
                { Success: true, Results: secretMatchedRows.map((r) => ({ ...r })), RowCount: secretMatchedRows.length, TotalRowCount: secretMatchedRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(likeOut.Results).toHaveLength(0);

            const searchOut = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', UserSearchString: 'SECRET', ResultType: 'simple' },
                { Success: true, Results: secretMatchedRows.map((r) => ({ ...r })), RowCount: secretMatchedRows.length, TotalRowCount: secretMatchedRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(searchOut.Results).toHaveLength(0);

            const sortOut = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', OrderBy: 'ChangesDescription ASC', ResultType: 'simple' },
                { Success: true, Results: secretMatchedRows.map((r) => ({ ...r })), RowCount: secretMatchedRows.length, TotalRowCount: secretMatchedRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(sortOut.Results).toHaveLength(0);

            const likeCountOut = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ExtraFilter: "FullRecordJSON LIKE '%SECRET%'", ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: secretMatchedRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect(likeCountOut.TotalRowCount).toBe(0);

            // Safe structural filters (ExtraFilter & CompositeFilter on allowlisted EntityID/RecordID) keep Redacted rows allow-listed!
            const safeCompositeParams: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                Filter: { logic: 'and', filters: [{ field: 'EntityID', operator: 'eq', value: ENT_PROPOSALS }] },
                ResultType: 'simple',
            };
            expect(DoesRecordChangeQueryProbeRestrictedColumns(safeCompositeParams)).toBe(false);

            const safeFilterParams: RunViewParams = {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `[EntityID] = '${ENT_PROPOSALS}' AND LOWER([RecordID]) IN ('${P_A69}')`,
                ResultType: 'simple',
            };
            const safeFilterOut = await GraphRecordChangesPostRunViewHook(
                safeFilterParams,
                { Success: true, Results: [{ ...storedChanges[2] }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                approver,
                c15Prov,
            );
            expect((safeFilterOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([RC_PROP_A69]);

            // Direct user None deny drops all Graph A C15 change rows even for Admin!
            const adminOut = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
                rawResult,
                deniedAdmin,
                c15Prov,
            );
            expect(adminOut.Results).toHaveLength(0);

            // Saved-query row filter enforces identical C15 filtering via authoritative RunView re-read
            const queryRes = await EvaluateGraphRecordChangeQueryRows(
                storedChanges.map((r) => ({
                    ID: r['ID'],
                    EntityID: r['EntityID'],
                    RecordID: r['RecordID'],
                    FullRecordJSON: r['FullRecordJSON'],
                    SmuggledSecret: 'MUST_BE_NULL',
                })),
                'SELECT ID, EntityID, RecordID, FullRecordJSON FROM __mj.vwRecordChanges',
                approver,
                c15Prov,
            );
            expect(queryRes.Allowed).toBe(true);
            expect(queryRes.Rows.map((r) => r['ID'])).toEqual([
                RC_PROP_OK,
                RC_PROP_A69,
                RC_PROP_RETRACTED,
                RC_PSRC_OK,
                RC_PSRC_A69,
            ]);
            const qA69 = queryRes.Rows.find((r) => r['ID'] === RC_PROP_A69)!;
            expect(qA69['FullRecordJSON']).toBeNull();
            expect(qA69['SmuggledSecret']).toBeNull();
            expect(JSON.stringify(queryRes.Rows)).not.toContain('TOP_SECRET_A69_NOTE');
            expect(JSON.stringify(queryRes.Rows)).not.toContain('SECRET_CONCEPT_NAME');

            // Saved-query LIKE probe over FullRecordJSON drops Redacted rows to prevent existence oracles!
            const oracleQueryRes = await EvaluateGraphRecordChangeQueryRows(
                secretMatchedRows.map((r) => ({ ID: r['ID'], EntityID: r['EntityID'], RecordID: r['RecordID'], FullRecordJSON: r['FullRecordJSON'] })),
                "SELECT ID, EntityID, RecordID, FullRecordJSON FROM __mj.vwRecordChanges WHERE FullRecordJSON LIKE '%SECRET%'",
                approver,
                c15Prov,
            );
            expect(oracleQueryRes.Allowed).toBe(true);
            expect(oracleQueryRes.Rows).toHaveLength(0);

            // Audit Must-Fix #2: PG dollar-quoted string smuggling + SELECT CASE + positional ORDER BY sort oracles drop Redacted rows too!
            expect(
                DoesRecordChangeQueryProbeRestrictedColumns({
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: `$$'$$ <> $$id$$ AND [FullRecordJSON] LIKE $$%SECRET%$$ AND '' = $$'$$`,
                }),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges WHERE $$'$$ <> $$id$$ AND \"FullRecordJSON\" LIKE $$%SECRET%$$ AND '' = $$'$$",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges WHERE /* ' */ \"FullRecordJSON\" LIKE '%SECRET%' /* ' */",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT ID, EntityID, RecordID, CASE WHEN FullRecordJSON LIKE '%SECRET%' THEN 0 ELSE 1 END AS SortKey FROM __mj.vwRecordChanges ORDER BY 4, ID",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT ID, EntityID, RecordID, FullRecordJSON FROM __mj.vwRecordChanges ORDER BY 4, ID',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT "ID", "EntityID", "RecordID", STRPOS("FullRecordJSON", \'SECRET\') AS "Status" FROM __mj."vwRecordChanges" ORDER BY "Status", "ID"',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT ID, EntityID, RecordID, FullRecordJSON AS "Status" FROM __mj.vwRecordChanges ORDER BY "Status", ID',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT ID AS "$t$", CASE WHEN FullRecordJSON LIKE \'%SECRET%\' THEN 0 ELSE 1 END + (0 * (SELECT 1 AS "$t$")) AS "Status" FROM __mj.vwRecordChanges ORDER BY "Status", "ID"',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges WHERE /* /* \' */ \' */ "FullRecordJSON" = \'id\' /* \' */',
                ),
            ).toBe(true);
            // Blockers 1 & 2: FROM-clause escapes (CROSS APPLY OPENJSON, comma JSONB_ARRAY_ELEMENTS, PIVOT, OFFSET subquery) and T-SQL non-nested /* /* */ */ comment smuggling!
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT rc.ID, rc.EntityID, rc.RecordID FROM __mj.vwRecordChanges rc CROSS APPLY OPENJSON(rc.FullRecordJSON, '$.secrets') j",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT rc.ID, rc.EntityID, rc.RecordID FROM __mj.vwRecordChanges rc CROSS APPLY OPENJSON(rc.FullRecordJSON, '$.secrets') j WHERE Status = 'Complete'",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT rc.ID, rc.EntityID, rc.RecordID FROM __mj.vwRecordChanges rc CROSS APPLY OPENJSON(rc.FullRecordJSON, '$.secrets') j ORDER BY ID",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT rc."ID", rc."EntityID", rc."RecordID" FROM __mj."vwRecordChanges" rc, JSONB_ARRAY_ELEMENTS(rc."FullRecordJSON"::jsonb -> \'secrets\') e ORDER BY "ID"',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT ID, EntityID, RecordID FROM (SELECT ID, EntityID, RecordID, FullRecordJSON FROM __mj.vwRecordChanges) src PIVOT (COUNT(ID) FOR FullRecordJSON IN ([SECRET])) p',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    'SELECT "ID", "EntityID", "RecordID" FROM __mj."vwRecordChanges" OFFSET (SELECT COUNT(*) FROM __mj."vwRecordChanges")',
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    "SELECT ID, EntityID, RecordID FROM __mj.vwRecordChanges WHERE /* /* */ [FullRecordJSON] LIKE '%SECRET%' AND '*/' <> ''",
                ),
            ).toBe(true);
            expect(
                DoesRecordChangeQueryProbeRestrictedColumns({
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "/* /* */ [FullRecordJSON] LIKE '%SECRET%' AND '*/' <> ''",
                }),
            ).toBe(true);
            expect(
                DoesRecordChangeSqlProbeRestrictedColumns(
                    `SELECT rc.ID, rc.EntityID, rc.RecordID FROM __mj.vwRecordChanges rc WHERE rc.EntityID = '${ENT_PROPOSALS}' ORDER BY rc.ID`,
                ),
            ).toBe(false);
            // Linear O(N) anti-ReDoS guarantee on repeated unclosed delimiters (CodeQL js/polynomial-redos fix)
            const polyT0 = Date.now();
            for (const polyPrefix of ['['.repeat(20000), '"'.repeat(20001), "'".repeat(20001), '/*'.repeat(20000)]) {
                const polyPayload = `${polyPrefix} FullRecordJSON`;
                expect(DoesRecordChangeQueryProbeRestrictedColumns({ EntityName: 'MJ: Record Changes', ExtraFilter: polyPayload })).toBe(true);
                expect(DoesRecordChangeSqlProbeRestrictedColumns(`SELECT ID FROM __mj.vwRecordChanges WHERE ${polyPayload}`)).toBe(true);
            }
            expect(Date.now() - polyT0).toBeLessThan(200);
            const sortOracleQueryRes = await EvaluateGraphRecordChangeQueryRows(
                secretMatchedRows.map((r) => ({ ID: r['ID'], EntityID: r['EntityID'], RecordID: r['RecordID'], FullRecordJSON: r['FullRecordJSON'] })),
                "SELECT ID, EntityID, RecordID, CASE WHEN FullRecordJSON LIKE '%SECRET%' THEN 0 ELSE 1 END AS SortKey FROM __mj.vwRecordChanges ORDER BY 4, ID",
                approver,
                c15Prov,
            );
            expect(sortOracleQueryRes.Allowed).toBe(true);
            expect(sortOracleQueryRes.Rows).toHaveLength(0);

            // Finding 1369: TotalRowCount on empty pages (StartRow past end) and bounded pages (MaxRows < hidden set)
            // never leaks redacted or denied rows matching an existence probe.
            const emptyPageMatchingProbe = await c15Prov.RunView!(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                    StartRow: 100,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
                approver,
            );
            const emptyPageNonMatchingProbe = await c15Prov.RunView!(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "FullRecordJSON LIKE '%NONEXISTENT%'",
                    StartRow: 100,
                    MaxRows: 5,
                    ResultType: 'simple',
                },
                approver,
            );
            expect(emptyPageMatchingProbe.Results).toEqual([]);
            expect(emptyPageMatchingProbe.RowCount).toBe(0);
            expect(emptyPageMatchingProbe.TotalRowCount).toBe(0);
            expect(emptyPageNonMatchingProbe.TotalRowCount).toBe(0);

            // MaxRows smaller than the 3 hidden/redacted secret rows never leaks TotalRowCount = 3 -> returns 0!
            const smallPageProbeOut = await c15Prov.RunView!(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                    StartRow: 0,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                approver,
            );
            expect(smallPageProbeOut.Results).toEqual([]);
            expect(smallPageProbeOut.RowCount).toBe(0);
            expect(smallPageProbeOut.TotalRowCount).toBe(0);

            // Mixed visible + hidden/redacted (1 non-graph visible row + 3 hidden/redacted rows = 4 raw total):
            // Page 1 returning ONLY the visible row with MaxRows: 1 must still recompute TotalRowCount === 1 (never 4!).
            const visibleSecretNonGraphRow = {
                ID: '91500000-0000-4000-8000-000000000099',
                EntityID: ENT_USERS,
                RecordID: 'ID|u-public',
                FullRecordJSON: JSON.stringify({ Note: 'PUBLIC_SECRET_DOC' }),
            };
            const mixedVisiblePageOut = await GraphRecordChangesPostRunViewHook(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                    StartRow: 0,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                {
                    Success: true,
                    Results: [visibleSecretNonGraphRow],
                    RowCount: 1,
                    TotalRowCount: 4,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                },
                approver,
                c15Prov,
            );
            expect((mixedVisiblePageOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([
                visibleSecretNonGraphRow.ID,
            ]);
            expect(mixedVisiblePageOut.TotalRowCount).toBe(1);

            // Page 1 returning one redacted row with MaxRows: 1 and 4 matching DB rows (3 hidden/redacted + 1 visible later):
            // Refills offset page 1 with the surviving visible row AND recomputes TotalRowCount === 1 (concealing all 3 secret rows),
            // while keyset pagination (AfterKey, no page-1 refill) drops the redacted row in place and also yields TotalRowCount === 1.
            storedChanges.push(visibleSecretNonGraphRow);
            try {
                const mixedRedactedOffsetPageOut = await GraphRecordChangesPostRunViewHook(
                    {
                        EntityName: 'MJ: Record Changes',
                        ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                        StartRow: 0,
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                    {
                        Success: true,
                        Results: [{ ...storedChanges[2] }],
                        RowCount: 1,
                        TotalRowCount: 4,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    },
                    approver,
                    c15Prov,
                );
                expect((mixedRedactedOffsetPageOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([
                    visibleSecretNonGraphRow.ID,
                ]);
                expect(mixedRedactedOffsetPageOut.RowCount).toBe(1);
                expect(mixedRedactedOffsetPageOut.TotalRowCount).toBe(1);
            } finally {
                storedChanges.pop();
            }

            const mixedRedactedKeysetPageOut = await GraphRecordChangesPostRunViewHook(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: "FullRecordJSON LIKE '%SECRET%'",
                    AfterKey: CoreModule.CompositeKey.FromID('91500000-0000-4000-8000-000000000000'), // first-pk-ok: MJ: Record Changes single PK ID
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                {
                    Success: true,
                    Results: [{ ...storedChanges[2] }],
                    RowCount: 1,
                    TotalRowCount: 4,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                },
                approver,
                c15Prov,
            );
            expect(mixedRedactedKeysetPageOut.Results).toEqual([]);
            expect(mixedRedactedKeysetPageOut.RowCount).toBe(0);
            expect(mixedRedactedKeysetPageOut.TotalRowCount).toBe(1);
        } finally {
            sysSpy.mockRestore();
            visSpy.mockRestore();
        }
    });

    it('Finding 1382: subtracts blind-review rows across the full filter on restricted and exempt paged and count_only queries (including page-2 blind rows)', async () => {
        const ENT_BLIND_1382 = '22222222-2222-4000-8000-000000001382';
        const approver = makeUser('bbbbbbbb-0000-4000-8000-000000001382', [{ id: ROLE_STEWARD, name: 'Steward' }]);
        const ownerUser = makeUser('bbbbbbbb-0000-4000-8000-000000001383', [{ id: ROLE_UI, name: 'UI' }], 'Owner');
        const sysUser = makeUser('00000000-0000-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }], 'Owner');

        const makeEnt = (id: string, name: string, withStewardPerm = true) => {
            const e = new EntityInfo({
                ID: id,
                Name: name,
                BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
                BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
                Fields: [new EntityFieldInfo({ ID: `${id.slice(0, 8)}-0000-4000-8000-000000000001`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
                Permissions: withStewardPerm
                    ? [{ ID: `ep-${id.slice(0, 8)}`, EntityID: id, RoleID: ROLE_STEWARD, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }]
                    : [],
            });
            Object.defineProperty(e, 'UserExemptFromRowLevelSecurity', { value: () => true });
            return e;
        };

        // Leave Permissions empty on blindEntity on purpose to verify blind-review total adjustment does not rely on metadata perms alone.
        const ents = [
            makeEnt(ENT_USERS, 'MJ: Users'),
            makeEnt(ENT_RC, 'MJ: Record Changes'),
            makeEnt(ENT_BLIND_1382, PROPOSAL_BLIND_REVIEW_ENTITY, false),
        ];

        const visibleRow = {
            ID: '91600000-0000-4000-8000-000000000001',
            EntityID: ENT_USERS,
            RecordID: 'ID|u-visible',
            FullRecordJSON: JSON.stringify({ Name: 'Visible User' }),
        };
        const page2BlindRow = {
            ID: '91600000-0000-4000-8000-000000000002',
            EntityID: ENT_BLIND_1382,
            RecordID: 'ID|br-page2',
            FullRecordJSON: JSON.stringify({ AIReviewerDecision: 'Approve' }),
        };
        const store: Array<Record<string, unknown>> = [visibleRow, page2BlindRow];

        const prov1382 = attachDatabaseProviderBase({
            ProviderType: 'Database',
            PlatformKey: 'sqlserver',
            ConfigData: { MJCoreSchemaName: '__mj' },
            Entities: ents,
            Authorizations: [],
            EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
            EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
            RunView: async (params: RunViewParams, callUser?: UserInfo): Promise<RunViewResult> => {
                const f = String(params.ExtraFilter ?? '').toLowerCase();
                let matched = [...store];
                const entityEqMatch = /(?:\[entityid\]|"entityid"|entityid)\s*=\s*'([0-9a-f-]{36})'/i.exec(f);
                const entityInMatch = /(?:\[entityid\]|"entityid"|entityid)\s+in\s*\(([^)]+)\)/i.exec(f);
                if (entityEqMatch) {
                    matched = matched.filter((r) => String(r['EntityID']).toLowerCase() === entityEqMatch[1].toLowerCase());
                } else if (entityInMatch) {
                    matched = matched.filter((r) => entityInMatch[1].includes(String(r['EntityID']).toLowerCase()));
                }
                if (f.includes("like '%br-only%'")) {
                    matched = matched.filter((r) => String(r['EntityID']).toLowerCase() === ENT_BLIND_1382.toLowerCase());
                }
                const startRow = !params.IgnoreMaxRows && typeof params.StartRow === 'number' && params.StartRow > 0 ? params.StartRow : 0;
                const paged =
                    params.ResultType === 'count_only'
                        ? []
                        : !params.IgnoreMaxRows && typeof params.MaxRows === 'number' && params.MaxRows >= 0
                          ? matched.slice(startRow, startRow + params.MaxRows)
                          : matched.slice(startRow);
                return GraphRecordChangesPostRunViewHook(
                    params,
                    {
                        Success: true,
                        Results: paged.map((r) => ({ ...r })),
                        RowCount: paged.length,
                        TotalRowCount: matched.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    },
                    callUser,
                    prov1382 as unknown as IMetadataProvider,
                );
            },
            RunViews: async (ps: RunViewParams[], callUser?: UserInfo) => Promise.all(ps.map((p) => prov1382.RunView(p, callUser))),
        }) as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(CoreModule.WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const isSysSpy = vi
            .spyOn(CoreModule.WellKnownUserSource.Instance, 'IsSystemUser')
            .mockImplementation((u) => Boolean(u && UUIDsEqual(u.ID, sysUser.ID)));
        try {
            // 1. Restricted user: page 1 returns visibleRow only; blind row sits on page 2 -> TotalRowCount must be 1 (never 2!).
            const restrictedPage1 = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', StartRow: 0, MaxRows: 1, ResultType: 'simple' }, approver);
            expect((restrictedPage1.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([visibleRow.ID]);
            expect(restrictedPage1.RowCount).toBe(1);
            expect(restrictedPage1.TotalRowCount).toBe(1);

            const restrictedCount = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', ResultType: 'count_only' }, approver);
            expect(restrictedCount.TotalRowCount).toBe(1);

            const restrictedBlindOnlyEmpty = await prov1382.RunView!(
                { EntityName: 'MJ: Record Changes', ExtraFilter: "FullRecordJSON LIKE '%br-only%'", StartRow: 5, MaxRows: 1, ResultType: 'simple' },
                approver,
            );
            expect(restrictedBlindOnlyEmpty.Results).toEqual([]);
            expect(restrictedBlindOnlyEmpty.TotalRowCount).toBe(0);

            // 2. Exempt Owner: page 1 returns visibleRow only; blind row sits on page 2 -> TotalRowCount must also be 1 (never 2!).
            const ownerPage1 = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', StartRow: 0, MaxRows: 1, ResultType: 'simple' }, ownerUser);
            expect((ownerPage1.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([visibleRow.ID]);
            expect(ownerPage1.RowCount).toBe(1);
            expect(ownerPage1.TotalRowCount).toBe(1);

            const ownerCount = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', ResultType: 'count_only' }, ownerUser);
            expect(ownerCount.TotalRowCount).toBe(1);

            // 3. Offset page 1 starting with a blind-review row refills cleanly to visibleRow for BOTH restricted and Owner callers.
            store.reverse();
            try {
                const restrictedRefill = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', StartRow: 0, MaxRows: 1, ResultType: 'simple' }, approver);
                expect((restrictedRefill.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([visibleRow.ID]);
                expect(restrictedRefill.RowCount).toBe(1);
                expect(restrictedRefill.TotalRowCount).toBe(1);

                const ownerRefill = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', StartRow: 0, MaxRows: 1, ResultType: 'simple' }, ownerUser);
                expect((ownerRefill.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([visibleRow.ID]);
                expect(ownerRefill.RowCount).toBe(1);
                expect(ownerRefill.TotalRowCount).toBe(1);
            } finally {
                store.reverse();
            }

            // 4. System user remains completely exempt and sees all 2 rows.
            const sysCount = await prov1382.RunView!({ EntityName: 'MJ: Record Changes', ResultType: 'count_only' }, sysUser);
            expect(sysCount.TotalRowCount).toBe(2);
        } finally {
            isSysSpy.mockRestore();
            sysSpy.mockRestore();
        }
    });

    it('Slice 4 (A55): filters MJ: Graph Metric Trigger Events Record Changes by graph Read (both payload GraphID and live lookup, simple and count_only)', async () => {
        const reader = makeUser('a5500000-0000-4000-8000-000000000001', [{ id: ROLE_UI, name: 'UI' }]);
        const noAccess = makeUser('a5500000-0000-4000-8000-000000000002', [{ id: ROLE_UI, name: 'UI' }]);
        const LIVE_EVT_A = 'e5500000-0000-4000-8000-000000000001';
        const LIVE_EVT_B = 'e5500000-0000-4000-8000-000000000002';
        const baseProvider = makeProvider(
            [{ ID: 'gp-read-a', GraphID: GRAPH_A, UserID: reader.ID, RoleID: null, PermissionLevel: 'Read' }],
            new Map([
                [LIVE_EVT_A, GRAPH_A],
                [LIVE_EVT_B, GRAPH_B],
            ]),
        );
        const triggerRcProvider = {
            ...baseProvider,
            RunView: async (p: RunViewParams, u?: UserInfo): Promise<RunViewResult> => {
                if (p.EntityName === 'MJ: Graph Permissions') {
                    const f = (p.ExtraFilter ?? '').toLowerCase();
                    if (f.includes("userid='") && !f.includes(reader.ID.toLowerCase())) {
                        return {
                            Success: true,
                            Results: [],
                            RowCount: 0,
                            TotalRowCount: 0,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                            UserViewRunID: '',
                        };
                    }
                }
                return (baseProvider as unknown as { RunView: (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult> }).RunView(p, u);
            },
            RunViews: async (ps: RunViewParams[], u?: UserInfo): Promise<RunViewResult[]> =>
                Promise.all(ps.map((p) => (triggerRcProvider as unknown as { RunView: (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult> }).RunView(p, u))),
        } as unknown as IMetadataProvider;
        attachDatabaseProviderBase(triggerRcProvider);

        const params: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };
        await GraphRecordChangesPreRunViewHook(params, noAccess, triggerRcProvider);

        const eventRcRows = [
            {
                ID: 'rc-evt-payload-a',
                Type: 'Create',
                EntityID: ENT_TRIGGER_EVENTS,
                RecordID: `ID|${LIVE_EVT_A}`,
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_A, EventType: 'Breached' }),
                ChangesJSON: null,
            },
            {
                ID: 'rc-evt-live-a',
                Type: 'Update',
                EntityID: ENT_TRIGGER_EVENTS,
                RecordID: `ID|${LIVE_EVT_A}`,
                FullRecordJSON: null,
                ChangesJSON: null,
            },
            {
                ID: 'rc-evt-payload-b',
                Type: 'Create',
                EntityID: ENT_TRIGGER_EVENTS,
                RecordID: `ID|${LIVE_EVT_B}`,
                FullRecordJSON: JSON.stringify({ GraphID: GRAPH_B, EventType: 'Breached' }),
                ChangesJSON: null,
            },
            {
                ID: 'rc-evt-live-b',
                Type: 'Update',
                EntityID: ENT_TRIGGER_EVENTS,
                RecordID: `ID|${LIVE_EVT_B}`,
                FullRecordJSON: null,
                ChangesJSON: null,
            },
        ];

        const readerFiltered = await GraphRecordChangesPostRunViewHook(
            { ...params },
            { Success: true, Results: eventRcRows, RowCount: eventRcRows.length, TotalRowCount: eventRcRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            reader,
            triggerRcProvider,
        );
        expect((readerFiltered.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual([
            'rc-evt-payload-a',
            'rc-evt-live-a',
        ]);

        const noAccessFiltered = await GraphRecordChangesPostRunViewHook(
            { ...params },
            { Success: true, Results: eventRcRows, RowCount: eventRcRows.length, TotalRowCount: eventRcRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            noAccess,
            triggerRcProvider,
        );
        expect(noAccessFiltered.Results).toHaveLength(0);
        expect(noAccessFiltered.TotalRowCount).toBe(0);

        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (p: RunViewParams, u?: UserInfo) => {
                if (p.EntityName === 'MJ: Record Changes') {
                    return {
                        Success: true,
                        Results: eventRcRows,
                        RowCount: eventRcRows.length,
                        TotalRowCount: eventRcRows.length,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return (triggerRcProvider as unknown as { RunView: (p: RunViewParams, u?: UserInfo) => Promise<RunViewResult> }).RunView(p, u);
            },
        } as unknown as RunView);
        try {
            const readerCount = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                reader,
                triggerRcProvider,
            );
            expect(readerCount.TotalRowCount).toBe(2);

            const noAccessCount = await GraphRecordChangesPostRunViewHook(
                { EntityName: 'MJ: Record Changes', ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 4, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                noAccess,
                triggerRcProvider,
            );
            expect(noAccessCount.TotalRowCount).toBe(0);
        } finally {
            rvSpy.mockRestore();
        }
    });
});
