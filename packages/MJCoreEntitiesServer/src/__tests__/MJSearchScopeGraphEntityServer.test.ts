import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    EntityInfo,
    IMetadataProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { GraphEngine, SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY } from '@memberjunction/core-entities';
import {
    MJSearchScopeGraphEntityServer,
    SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE,
    SearchScopeGraphPostRunViewHook,
    SearchScopeGraphPreRunViewHook,
    StripLegacyGraphNamesFromScopeConfig,
} from '../custom/MJSearchScopeGraphEntityServer.server';
import { MJSearchScopeEntityServer } from '../custom/MJSearchScopeEntityServer.server';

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

function makeProvider(permRows: Array<Record<string, unknown>>, scopeGraphCount = 0): IMetadataProvider {
    const ents = [
        new EntityInfo({ ID: 'e-ss', Name: 'MJ: Search Scopes', BaseTable: 'SearchScope', BaseView: 'vwSearchScopes', Fields: [
            { ID: 'f-ss1', EntityID: 'e-ss', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: 'f-ss2', EntityID: 'e-ss', Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
            { ID: 'f-ss3', EntityID: 'e-ss', Name: 'ScopeConfig', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 3 },
        ] }),
        new EntityInfo({ ID: 'e-ssg', Name: 'MJ: Search Scope Graphs', BaseTable: 'SearchScopeGraph', BaseView: 'vwSearchScopeGraphs', Fields: [
            { ID: 'f-g1', EntityID: 'e-ssg', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: 'f-g2', EntityID: 'e-ssg', Name: 'SearchScopeID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 2 },
            { ID: 'f-g3', EntityID: 'e-ssg', Name: 'GraphID', Type: 'uniqueidentifier', IsPrimaryKey: false, Sequence: 3 },
            { ID: 'f-g4', EntityID: 'e-ssg', Name: 'Priority', Type: 'int', IsPrimaryKey: false, Sequence: 4 },
        ] }),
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
                if (params.ResultType === 'count_only') {
                    return { Success: true, Results: [], RowCount: 0, TotalRowCount: scopeGraphCount, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
                }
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

describe('MJSearchScopeGraphEntityServer & Read Security Hook (Findings 404, 406, 430, 431, 432)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 404 & 431: restricted user sees only authorized rows AND paged/empty/count_only reads report exact visible TotalRowCount', async () => {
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
        expect(kept.map((r) => r['Graph'])).toEqual(['Readable Graph', 'Secret Graph']);
        expect(kept[0]['GraphID']).toBeUndefined();

        // Finding 431: partial page (MaxRows: 1) returning 1 visible row with raw TotalRowCount: 3 MUST report visible TotalRowCount: 2 (not 3!)
        const partialPageOut = await SearchScopeGraphPostRunViewHook(
            { EntityName: 'MJ: Search Scope Graphs', MaxRows: 1, StartRow: 0, ResultType: 'simple' },
            { Success: true, Results: [rows[0]], RowCount: 1, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            restrictedUser,
            provider,
        );
        expect(partialPageOut.TotalRowCount).toBe(2);

        // Finding 431: empty page past end (StartRow: 50, rows: []) with raw TotalRowCount: 3 MUST report visible TotalRowCount: 2 (not 3!)
        const emptyPageOut = await SearchScopeGraphPostRunViewHook(
            { EntityName: 'MJ: Search Scope Graphs', MaxRows: 10, StartRow: 50, ResultType: 'simple' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            restrictedUser,
            provider,
        );
        expect(emptyPageOut.TotalRowCount).toBe(2);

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

    it('Finding 430: ValidateAsync requires Manage on scope AND Read on graph with one neutral error message', async () => {
        const dev = makeUser('44444444-4444-4000-8000-000000000003');
        const permRows = [
            { SearchScopeID: SCOPE_MANAGED, UserID: dev.ID, RoleID: null, PermissionLevel: 'Manage' },
            { SearchScopeID: SCOPE_UNMANAGED, UserID: dev.ID, RoleID: null, PermissionLevel: 'Search' },
        ];
        const provider = makeProvider(permRows);
        const ssgMeta = provider.EntityByName('MJ: Search Scope Graphs')!;
        vi.spyOn(GraphEngine.Instance, 'CanUserReadGraph').mockImplementation(async (_u, graphId) =>
            graphId.toLowerCase() === GRAPH_READABLE.toLowerCase(),
        );

        const buildRow = (scopeId: string, graphId: string): MJSearchScopeGraphEntityServer => {
            const ent = new MJSearchScopeGraphEntityServer(ssgMeta, provider);
            ent.ContextCurrentUser = dev;
            ent.NewRecord();
            ent.SearchScopeID = scopeId;
            ent.GraphID = graphId;
            ent.Priority = 1;
            return ent;
        };

        // Managed scope + readable graph -> ALLOWED
        const okRes = await buildRow(SCOPE_MANAGED, GRAPH_READABLE).ValidateAsync();
        expect(okRes.Success).toBe(true);

        // Unmanaged scope + readable graph -> REFUSED with neutral message
        const badScopeRes = await buildRow(SCOPE_UNMANAGED, GRAPH_READABLE).ValidateAsync();
        expect(badScopeRes.Success).toBe(false);
        expect(badScopeRes.Errors.some((e) => e.Message === SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE)).toBe(true);

        // Managed scope + unreadable graph -> REFUSED with identical neutral message
        const badGraphRes = await buildRow(SCOPE_MANAGED, GRAPH_SECRET).ValidateAsync();
        expect(badGraphRes.Success).toBe(false);
        expect(badGraphRes.Errors.some((e) => e.Message === SEARCH_SCOPE_GRAPH_ACCESS_DENIED_MESSAGE)).toBe(true);
    });

    it('Finding 406 & 432: StripLegacyGraphNamesFromScopeConfig sets hasGovernedGraphRows=true and strips graphNames; MJSearchScopeEntityServer refuses re-adding graphNames', async () => {
        const withOther = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ graphNames: ['Legacy'], minWeight: 0.4 }));
        expect(withOther.Changed).toBe(true);
        expect(JSON.parse(withOther.NextConfig!)).toEqual({ minWeight: 0.4, [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true });

        const onlyLegacy = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ graphNames: ['Legacy'] }));
        expect(onlyLegacy.Changed).toBe(true);
        expect(JSON.parse(onlyLegacy.NextConfig!)).toEqual({ [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true });

        const alreadyMarked = StripLegacyGraphNamesFromScopeConfig(JSON.stringify({ minWeight: 0.4, [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true }));
        expect(alreadyMarked.Changed).toBe(false);

        const emptyConfig = StripLegacyGraphNamesFromScopeConfig(null);
        expect(emptyConfig.Changed).toBe(true);
        expect(JSON.parse(emptyConfig.NextConfig!)).toEqual({ [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true });

        // MJSearchScopeEntityServer refuses setting ScopeConfig.graphNames when hasGovernedGraphRows is set
        const provider = makeProvider([], 1);
        const scopeMeta = provider.EntityByName('MJ: Search Scopes')!;
        const scope = new MJSearchScopeEntityServer(scopeMeta, provider);
        scope.ContextCurrentUser = makeUser('44444444-4444-4000-8000-000000000004');
        scope.NewRecord();
        scope.Name = 'Governed Scope';
        scope.ScopeConfig = JSON.stringify({ [SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY]: true, graphNames: ['Resurrected'] });
        const val = await scope.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(val.Errors.some((e) => e.Source === 'ScopeConfig')).toBe(true);
    });
});
