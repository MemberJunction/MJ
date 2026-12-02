import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { GraphEngine } from '@memberjunction/core-entities';
import {
    SearchScopeGraphPostRunViewHook,
    SearchScopeGraphPreRunViewHook,
    StripLegacyGraphNamesFromScopeConfig,
} from '../custom/MJSearchScopeGraphEntityServer.server';

const SCOPE_MANAGED = '11111111-1111-4000-8000-000000000001';
const SCOPE_UNMANAGED = '11111111-1111-4000-8000-000000000002';
const GRAPH_READABLE = '22222222-2222-4000-8000-000000000001';
const GRAPH_SECRET = '22222222-2222-4000-8000-000000000002';
const ROLE_UI = '33333333-3333-4000-8000-000000000001';

function makeUser(id: string, type = 'User', roleIds: string[] = [ROLE_UI]): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: type,
        UserRoles: roleIds.map((rid) => ({ UserID: id, RoleID: rid, Role: 'UI' })),
    });
}

function makeProvider(permRows: Array<Record<string, unknown>>): IMetadataProvider {
    const ents = [
        new EntityInfo({ ID: 'e-ssg', Name: 'MJ: Search Scope Graphs', BaseTable: 'SearchScopeGraph', BaseView: 'vwSearchScopeGraphs' }),
        new EntityInfo({ ID: 'e-ssp', Name: 'MJ: Search Scope Permissions', BaseTable: 'SearchScopePermission', BaseView: 'vwSearchScopePermissions' }),
        new EntityInfo({ ID: 'e-gp', Name: 'MJ: Graph Permissions', BaseTable: 'GraphPermission', BaseView: 'vwGraphPermissions' }),
    ];
    return {
        ProviderType: 'Database',
        Entities: ents,
        EntityByName: (name: string) => ents.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => ents.find((e) => e.ID.toLowerCase() === id.toLowerCase()),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: Search Scope Permissions') {
                return { Success: true, Results: permRows, RowCount: permRows.length, TotalRowCount: permRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            if (params.EntityName === 'MJ: Search Scope Graphs') {
                const rows = [
                    { ID: 'row-1', SearchScopeID: SCOPE_UNMANAGED, GraphID: GRAPH_READABLE, Graph: 'Readable Graph' },
                    { ID: 'row-2', SearchScopeID: SCOPE_UNMANAGED, GraphID: GRAPH_SECRET, Graph: 'Secret Graph' },
                    { ID: 'row-3', SearchScopeID: SCOPE_MANAGED, GraphID: GRAPH_SECRET, Graph: 'Secret Graph' },
                ];
                return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        },
    } as unknown as IMetadataProvider;
}

describe('MJSearchScopeGraphEntityServer & Read Security Hook (Findings 404 & 406)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 404: restricted user sees only rows for graphs they can Read or scopes they Manage (and honors explicit None deny)', async () => {
        const restrictedUser = makeUser('44444444-4444-4000-8000-000000000001');
        const permRows = [
            { SearchScopeID: SCOPE_MANAGED, UserID: restrictedUser.ID, RoleID: null, PermissionLevel: 'Manage' },
            { SearchScopeID: SCOPE_UNMANAGED, UserID: restrictedUser.ID, RoleID: null, PermissionLevel: 'Search' },
        ];
        const provider = makeProvider(permRows);
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, graphId) =>
            graphId.toLowerCase() === GRAPH_READABLE.toLowerCase(),
        );

        const rows = [
            { ID: 'row-1', SearchScopeID: SCOPE_UNMANAGED, GraphID: GRAPH_READABLE, Graph: 'Readable Graph' },
            { ID: 'row-2', SearchScopeID: SCOPE_UNMANAGED, GraphID: GRAPH_SECRET, Graph: 'Secret Graph' },
            { ID: 'row-3', SearchScopeID: SCOPE_MANAGED, GraphID: GRAPH_SECRET, Graph: 'Secret Graph' },
        ];
        const params: RunViewParams = { EntityName: 'MJ: Search Scope Graphs', Fields: ['Graph'], ResultType: 'simple' };
        const preParams = await SearchScopeGraphPreRunViewHook(params, restrictedUser, provider);
        expect(preParams.Fields).toContain('SearchScopeID');
        expect(preParams.Fields).toContain('GraphID');

        const out = await SearchScopeGraphPostRunViewHook(
            params,
            { Success: true, Results: rows, RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            restrictedUser,
            provider,
        );
        const kept = out.Results as Array<Record<string, unknown>>;
        expect(kept).toHaveLength(2);
        // Synthetic fields stripped back down to requested ['Graph']
        expect(kept.map((r) => r['Graph'])).toEqual(['Readable Graph', 'Secret Graph']);
        expect(kept[0]['GraphID']).toBeUndefined();

        // count_only also excludes row-2
        const countOut = await SearchScopeGraphPostRunViewHook(
            { EntityName: 'MJ: Search Scope Graphs', ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            restrictedUser,
            provider,
        );
        expect(countOut.TotalRowCount).toBe(2);

        // Explicit direct user 'None' deny on SCOPE_MANAGED overrides role Manage grant
        const deniedProvider = makeProvider([
            { SearchScopeID: SCOPE_MANAGED, UserID: null, RoleID: ROLE_UI, PermissionLevel: 'Manage' },
            { SearchScopeID: SCOPE_MANAGED, UserID: restrictedUser.ID, RoleID: null, PermissionLevel: 'None' },
        ]);
        const deniedOut = await SearchScopeGraphPostRunViewHook(
            { EntityName: 'MJ: Search Scope Graphs', ResultType: 'simple' },
            { Success: true, Results: rows, RowCount: 3, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            restrictedUser,
            deniedProvider,
        );
        expect((deniedOut.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual(['row-1']);
    });

    it('Finding 404: Owner sees all MJ: Search Scope Graphs rows without filtering', async () => {
        const owner = makeUser('44444444-4444-4000-8000-000000000002', 'Owner');
        const provider = makeProvider([]);
        const rows = [
            { ID: 'row-2', SearchScopeID: SCOPE_UNMANAGED, GraphID: GRAPH_SECRET, Graph: 'Secret Graph' },
        ];
        const out = await SearchScopeGraphPostRunViewHook(
            { EntityName: 'MJ: Search Scope Graphs', ResultType: 'simple' },
            { Success: true, Results: rows, RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            owner,
            provider,
        );
        expect(out.Results).toHaveLength(1);
    });

    it('Finding 406: StripLegacyGraphNamesFromScopeConfig removes graphNames while preserving other config keys', () => {
        const withOther = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ graphNames: ['Legacy'], minWeight: 0.4 }));
        expect(withOther.Changed).toBe(true);
        expect(JSON.parse(withOther.NextConfig!)).toEqual({ minWeight: 0.4 });

        const onlyLegacy = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ graphNames: ['Legacy'] }));
        expect(onlyLegacy.Changed).toBe(true);
        expect(onlyLegacy.NextConfig).toBeNull();

        const untouched = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ minWeight: 0.4 }));
        expect(untouched.Changed).toBe(false);
        expect(untouched.NextConfig).toBe(JSON.stringify({ minWeight: 0.4 }));
    });
});
