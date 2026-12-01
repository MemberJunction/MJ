/**
 * Wave 3 Slice 3.2 unit tests:
 * - Per-graph Approve and Use gating on `MJGraphConceptEntityServer` & `MJGraphEdgeEntityServer` (D3 / 5b / Frozen Test #6)
 * - Server-side `GraphRecordChangesReadSecurityHook` filtering `MJ: Record Changes` for graph entities (Finding 298)
 */
import { describe, expect, it, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    EntityFieldInfo,
    EntityInfo,
    RunView,
    UserInfo,
    UserRoleInfo,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import {
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    type MJGraphPermissionEntity,
} from '@memberjunction/core-entities';
import {
    CheckGraphApproveAuthorization,
    CheckGraphUseAuthorization,
    GRAPH_USE_ACCESS_DENIED_MESSAGE,
} from '../custom/graphPermissionGuard';
import {
    ExtractGraphIdsFromRecordChangePayloads,
    GraphRecordChangesPostRunViewHook,
    GraphRecordChangesPreRunViewHook,
} from '../custom/GraphRecordChangesReadSecurityHook';

const GRAPH_A = '11111111-1111-4000-8000-000000000001';
const GRAPH_B = '11111111-1111-4000-8000-000000000002';
const ENT_GRAPHS = '22222222-2222-4000-8000-000000000001';
const ENT_CONCEPTS = '22222222-2222-4000-8000-000000000002';
const ENT_EDGES = '22222222-2222-4000-8000-000000000003';
const ENT_LINKS = '22222222-2222-4000-8000-000000000004';
const ENT_PERMS = '22222222-2222-4000-8000-000000000005';
const ENT_USERS = '22222222-2222-4000-8000-000000000006';
const ENT_RC = '22222222-2222-4000-8000-000000000007';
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
            if (params.EntityName === 'MJ: Graph Permissions') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const matched = permRows.filter((r) => {
                    if (filter.includes("graphid='")) {
                        return filter.includes(r.GraphID.toLowerCase());
                    }
                    return true;
                });
                return {
                    Success: true,
                    Results: matched,
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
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
    };
    providerObj.Authorizations = [
        new AuthorizationInfo(
            { ID: AUTH_APPROVE_ID, Name: GRAPH_APPROVE_EDGES_AUTHORIZATION, ParentID: null, IsActive: true },
            providerObj as unknown as IMetadataProvider,
        ),
    ];
    return providerObj as unknown as IMetadataProvider;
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
        await GraphRecordChangesPreRunViewHook(params, reader, provider);
        expect(params.Fields).toContain('EntityID');
        expect(params.Fields).toContain('FullRecordJSON');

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

        const filtered = await GraphRecordChangesPostRunViewHook(params, frozenInput, reader, provider);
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

    it('exempts Owner/Admin users from filtering', async () => {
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
});
