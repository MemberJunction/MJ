import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CanonGraphEngine } from '../engines/CanonGraphEngine';
import { BrandKitEngine } from '../engines/BrandKitEngine';
import { GraphEngine } from '../graph';
import {
    CanonMetadataRows,
    FakeGraphProvider,
    IDS,
    MakeUser,
    StandardEntitySpecs,
    type FakeRow,
} from './graph/graphTestFixtures';

const BRANDS_ENTITY_ID = '99999999-9999-4999-8999-999999990001';
const PRODUCTS_ENTITY_ID = '99999999-9999-4999-8999-999999990002';

const BRAND_PARENT_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAA0001';
const BRAND_CHILD_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBB0002';
const PRODUCT_ID = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCC0003';

const GRAPH_PARENT_BRAND_ID = '11111111-1111-4111-8111-111111119001';
const GRAPH_CHILD_BRAND_ID = '11111111-1111-4111-8111-111111119002';
const GRAPH_CHILD_DISABLED_ID = '11111111-1111-4111-8111-111111119003';
const GRAPH_PRODUCT_ID = '11111111-1111-4111-8111-111111119004';
const GRAPH_ORG_WIDE_ID = '11111111-1111-4111-8111-111111119005';
const GRAPH_RESTRICTED_BRAND_ID = '11111111-1111-4111-8111-111111119006';

const analyst = MakeUser('u-analyst', ['Analyst']);
const restrictedUser = MakeUser('u-restricted', ['Viewer']);
const provider = new FakeGraphProvider();

function buildRows(): Record<string, FakeRow[]> {
    const base = CanonMetadataRows();
    return {
        ...base,
        'MJ: Graphs': [
            {
                ID: GRAPH_ORG_WIDE_ID,
                Name: 'Enterprise Org Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: null,
                ScopeRecordID: null,
            },
            {
                ID: GRAPH_PARENT_BRAND_ID,
                Name: 'Parent Brand Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: BRANDS_ENTITY_ID,
                ScopeRecordID: BRAND_PARENT_ID.toLowerCase(),
            },
            {
                ID: GRAPH_CHILD_BRAND_ID,
                Name: 'Child Brand Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: BRANDS_ENTITY_ID,
                ScopeRecordID: BRAND_CHILD_ID.toUpperCase(),
            },
            {
                ID: GRAPH_CHILD_DISABLED_ID,
                Name: 'Child Brand Archived Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Disabled',
                ScopeEntityID: BRANDS_ENTITY_ID,
                ScopeRecordID: BRAND_CHILD_ID,
            },
            {
                ID: GRAPH_RESTRICTED_BRAND_ID,
                Name: 'Restricted Brand Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: BRANDS_ENTITY_ID,
                ScopeRecordID: BRAND_CHILD_ID,
            },
            {
                ID: GRAPH_PRODUCT_ID,
                Name: 'Widget Product Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: PRODUCTS_ENTITY_ID,
                ScopeRecordID: PRODUCT_ID,
            },
        ],
        'MJ: Graph Permissions': [
            {
                ID: 'perm-1',
                GraphID: GRAPH_CHILD_BRAND_ID,
                RoleID: 'role-Viewer',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-1b',
                GraphID: GRAPH_CHILD_BRAND_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-2',
                GraphID: GRAPH_RESTRICTED_BRAND_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-org-analyst',
                GraphID: GRAPH_ORG_WIDE_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-parent-analyst',
                GraphID: GRAPH_PARENT_BRAND_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-product-analyst',
                GraphID: GRAPH_PRODUCT_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
            {
                ID: 'perm-disabled-analyst',
                GraphID: GRAPH_CHILD_DISABLED_ID,
                RoleID: 'role-Analyst',
                UserID: null,
                PermissionLevel: 'Read',
            },
        ],
    };
}

describe('CanonGraphEngine polymorphic scope helpers', () => {
    beforeEach(async () => {
        const specs = [
            ...StandardEntitySpecs(),
            { ID: BRANDS_ENTITY_ID, Name: 'MJ: Brands', NameField: 'Name' },
            { ID: PRODUCTS_ENTITY_ID, Name: 'Products', NameField: 'Name' },
            { ID: '22222222-2222-4222-8222-222222222299', Name: 'MJ: Graph Permissions', NameField: 'ID' },
        ];
        provider.Reset(buildRows(), specs);
        await GraphEngine.Instance.Config(true, analyst, provider);
        provider.ReadLog = [];
    });

    it('GetGraphsForScope resolves graphs matching ScopeEntityID and ScopeRecordID case-insensitively and excludes disabled/other-scope graphs', async () => {
        const productGraphs = await CanonGraphEngine.Instance.GetGraphsForScope('products', PRODUCT_ID.toLowerCase(), analyst, {
            Provider: provider,
        });

        expect(productGraphs.map((g) => g.ID)).toEqual([GRAPH_PRODUCT_ID]);

        const graphReads = provider.ReadsOf('MJ: Graphs');
        expect(graphReads).toHaveLength(1);
        expect(graphReads[0].Filter).toContain(`[ScopeEntityID] = '${PRODUCTS_ENTITY_ID}'`);
        expect(graphReads[0].Filter).toContain('LOWER([ScopeRecordID]) IN');
    });

    it('GetGraphsForScopes batches multiple entities and record IDs into a single RunViews batch', async () => {
        const runViewsSpy = vi.spyOn(provider, 'RunViews');

        const graphs = await CanonGraphEngine.Instance.GetGraphsForScopes(
            [
                { EntityName: 'MJ: Brands', RecordID: BRAND_PARENT_ID },
                { EntityName: 'Products', RecordID: PRODUCT_ID },
            ],
            analyst,
            { Provider: provider, IncludeOrgWide: true },
        );

        expect(runViewsSpy).toHaveBeenCalledTimes(1);
        expect(graphs.map((g) => g.ID)).toEqual([
            GRAPH_ORG_WIDE_ID,
            GRAPH_PARENT_BRAND_ID,
            GRAPH_PRODUCT_ID,
        ]);
    });

    it('GetGraphsForBrand returns active brand-scoped graphs and optionally includes ParentBrandID hierarchy and org-wide graphs', async () => {
        vi.spyOn(BrandKitEngine.Instance, 'GetBrand').mockImplementation((id) => {
            if (id?.toLowerCase() === BRAND_CHILD_ID.toLowerCase()) {
                return { ID: BRAND_CHILD_ID, ParentBrandID: BRAND_PARENT_ID } as never;
            }
            if (id?.toLowerCase() === BRAND_PARENT_ID.toLowerCase()) {
                return { ID: BRAND_PARENT_ID, ParentBrandID: null } as never;
            }
            return null;
        });

        const directOnly = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, analyst, {
            Provider: provider,
        });
        expect(directOnly.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID, GRAPH_RESTRICTED_BRAND_ID]);

        const withAncestors = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, analyst, {
            Provider: provider,
            IncludeParentBrands: true,
            IncludeOrgWide: true,
        });
        expect(withAncestors.map((g) => g.ID)).toEqual([
            GRAPH_CHILD_BRAND_ID,
            GRAPH_ORG_WIDE_ID,
            GRAPH_PARENT_BRAND_ID,
            GRAPH_RESTRICTED_BRAND_ID,
        ]);
    });

    it('GetGraphsForBrand enforces per-graph Read permissions when User is provided', async () => {
        const readableForRestricted = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            restrictedUser,
            { Provider: provider },
        );
        expect(readableForRestricted.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID]);

        const readableForAnalyst = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            analyst,
            { Provider: provider },
        );
        expect(readableForAnalyst.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID, GRAPH_RESTRICTED_BRAND_ID]);
    });

    it('GetGraphsForScope returns empty array for unknown entityName or blank recordId and includes disabled when IncludeDisabled is true', async () => {
        expect(await CanonGraphEngine.Instance.GetGraphsForScope('MJ: NonExistent', BRAND_CHILD_ID, analyst, { Provider: provider })).toEqual([]);
        expect(await CanonGraphEngine.Instance.GetGraphsForScope('MJ: Brands', '', analyst, { Provider: provider })).toEqual([]);

        const withDisabled = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, analyst, {
            Provider: provider,
            IncludeDisabled: true,
        });
        expect(withDisabled.map((g) => g.ID)).toEqual([
            GRAPH_CHILD_DISABLED_ID,
            GRAPH_CHILD_BRAND_ID,
            GRAPH_RESTRICTED_BRAND_ID,
        ]);
    });

    it('does not replace a restricted caller with an options user', async () => {
        const graphs = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, restrictedUser, {
            Provider: provider,
            User: analyst,
        });
        expect(graphs.map((g) => g.ID)).not.toContain(GRAPH_RESTRICTED_BRAND_ID);
    });

    it('honors audience restrictions without a positional caller', async () => {
        const graphs = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
            AudienceReaders: [restrictedUser],
        });
        expect(graphs.map((g) => g.ID)).not.toContain(GRAPH_RESTRICTED_BRAND_ID);
        expect(graphs.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID]);
    });

    it('fails closed when the required principal cannot be established and enforces permissions on disabled graphs', async () => {
        const missingPositional = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            null as unknown as typeof restrictedUser,
            { Provider: provider },
        );
        expect(missingPositional).toEqual([]);

        const explicitUndefinedUserOpt = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
            User: undefined,
        });
        expect(explicitUndefinedUserOpt).toEqual([]);

        const emptyAudienceOpt = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
            AudienceReaders: [],
        });
        expect(emptyAudienceOpt).toEqual([]);

        const invalidAudienceOpt = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
            AudienceReaders: [analyst, null as unknown as typeof restrictedUser],
        });
        expect(invalidAudienceOpt).toEqual([]);

        const conflictingIdentity = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, analyst, {
            Provider: provider,
            User: restrictedUser,
        });
        expect(conflictingIdentity).toEqual([]);

        // Disabled graph restricted to Analyst must NOT leak to restrictedUser even with IncludeDisabled: true
        const rows = buildRows();
        rows['MJ: Graph Permissions'].push({
            ID: 'perm-disabled-analyst-only',
            GraphID: GRAPH_CHILD_DISABLED_ID,
            RoleID: 'role-Analyst',
            UserID: null,
            PermissionLevel: 'Read',
        });
        const rlsProvider = new FakeGraphProvider();
        rlsProvider.Reset(rows, [
            ...StandardEntitySpecs(),
            {
                ID: BRANDS_ENTITY_ID,
                Name: 'MJ: Brands',
                NameField: 'Name',
            },
            { ID: PRODUCTS_ENTITY_ID, Name: 'Products', NameField: 'Name' },
            { ID: '22222222-2222-4222-8222-222222222299', Name: 'MJ: Graph Permissions', NameField: 'ID' },
        ]);
        const graphsForRestrictedWithDisabled = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            restrictedUser,
            { Provider: rlsProvider, IncludeDisabled: true },
        );
        expect(graphsForRestrictedWithDisabled.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID]);

        // Entity read denial on MJ: Graphs also blocks disabled graphs (not just active graphs)
        const noReadSpecs = [
            ...StandardEntitySpecs({ 'MJ: Graphs': { ReadRoles: ['Analyst'] } }),
            { ID: BRANDS_ENTITY_ID, Name: 'MJ: Brands', NameField: 'Name' },
            { ID: PRODUCTS_ENTITY_ID, Name: 'Products', NameField: 'Name' },
            { ID: '22222222-2222-4222-8222-222222222299', Name: 'MJ: Graph Permissions', NameField: 'ID' },
        ];
        const denyEntityProvider = new FakeGraphProvider();
        denyEntityProvider.Reset(buildRows(), noReadSpecs);
        const deniedDisabled = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            restrictedUser,
            { Provider: denyEntityProvider, IncludeDisabled: true },
        );
        expect(deniedDisabled).toEqual([]);

        // RLS (RowFiltered) on MJ: Graphs routes both active and disabled graphs through FilterNodesForUser
        const rlsSpecs = [
            ...StandardEntitySpecs({ 'MJ: Graphs': { ReadRoles: 'all', RowFiltered: true } }),
            { ID: BRANDS_ENTITY_ID, Name: 'MJ: Brands', NameField: 'Name' },
            { ID: PRODUCTS_ENTITY_ID, Name: 'Products', NameField: 'Name' },
            { ID: '22222222-2222-4222-8222-222222222299', Name: 'MJ: Graph Permissions', NameField: 'ID' },
        ];
        const rowFilteredProvider = new FakeGraphProvider();
        rowFilteredProvider.Reset(rows, rlsSpecs);
        const withRls = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CHILD_ID,
            restrictedUser,
            { Provider: rowFilteredProvider, IncludeDisabled: true },
        );
        expect(withRls.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID]);
    });

    it('uses LOWER([ScopeRecordID]) for UUID scopes so mixed-case stored UUIDs match case-insensitively while preserving exact case for non-UUID text keys', async () => {
        const mixedCaseUuidGraphId = '11111111-1111-4111-8111-111111119099';
        const textUpperGraphId = '11111111-1111-4111-8111-111111119098';
        const textLowerGraphId = '11111111-1111-4111-8111-111111119097';
        const rows = buildRows();
        rows['MJ: Graphs'].push(
            {
                ID: mixedCaseUuidGraphId,
                Name: 'Mixed Case UUID Brand Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: BRANDS_ENTITY_ID,
                ScopeRecordID: 'BbBbBbBb-bBbB-4BbB-8bBb-bBbBbBbB0002',
            },
            {
                ID: textUpperGraphId,
                Name: 'Text Key Upper Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: PRODUCTS_ENTITY_ID,
                ScopeRecordID: 'acct-ABC',
            },
            {
                ID: textLowerGraphId,
                Name: 'Text Key Lower Canon',
                GraphTypeID: IDS.GraphTypeCanon,
                GraphType: 'Canon',
                LoadMode: 'Preload',
                Status: 'Active',
                ScopeEntityID: PRODUCTS_ENTITY_ID,
                ScopeRecordID: 'acct-abc',
            },
        );
        rows['MJ: Graph Permissions'].push(
            { ID: 'perm-mixed-uuid', GraphID: mixedCaseUuidGraphId, RoleID: 'role-Analyst', UserID: null, PermissionLevel: 'Read' },
            { ID: 'perm-text-upper', GraphID: textUpperGraphId, RoleID: 'role-Analyst', UserID: null, PermissionLevel: 'Read' },
            { ID: 'perm-text-lower', GraphID: textLowerGraphId, RoleID: 'role-Analyst', UserID: null, PermissionLevel: 'Read' },
        );
        const caseProvider = new FakeGraphProvider();
        caseProvider.Reset(rows, [
            ...StandardEntitySpecs(),
            { ID: BRANDS_ENTITY_ID, Name: 'MJ: Brands', NameField: 'Name' },
            { ID: PRODUCTS_ENTITY_ID, Name: 'Products', NameField: 'Name' },
            { ID: '22222222-2222-4222-8222-222222222299', Name: 'MJ: Graph Permissions', NameField: 'ID' },
        ]);

        const uuidGraphs = await CanonGraphEngine.Instance.GetGraphsForScope(
            'MJ: Brands',
            BRAND_CHILD_ID.toLowerCase(),
            analyst,
            { Provider: caseProvider },
        );
        expect(uuidGraphs.map((g) => g.ID)).toContain(mixedCaseUuidGraphId);
        const uuidRead = caseProvider.ReadsOf('MJ: Graphs').find((r) => r.Filter.includes(BRANDS_ENTITY_ID));
        expect(uuidRead?.Filter).toContain(`LOWER([ScopeRecordID]) IN ('${BRAND_CHILD_ID.toLowerCase()}')`);

        caseProvider.ReadLog = [];
        const textGraphs = await CanonGraphEngine.Instance.GetGraphsForScope(
            'products',
            'acct-ABC',
            analyst,
            { Provider: caseProvider },
        );
        expect(textGraphs.map((g) => g.ID)).toEqual([textUpperGraphId]);
        const textRead = caseProvider.ReadsOf('MJ: Graphs').find((r) => r.Filter.includes(PRODUCTS_ENTITY_ID));
        expect(textRead?.Filter).toContain(`[ScopeRecordID] IN ('acct-ABC')`);
        expect(textRead?.Filter).not.toContain('LOWER([ScopeRecordID])');
    });

    it('returns no scoped graphs without an established principal', async () => {
        const graphs = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, { Provider: provider });
        expect(graphs).toEqual([]);
        expect(await CanonGraphEngine.Instance.GetGraphsForScope('MJ: Brands', BRAND_CHILD_ID, { Provider: provider })).toEqual([]);
        expect(
            await CanonGraphEngine.Instance.GetGraphsForScopes(
                [{ EntityName: 'MJ: Brands', RecordID: BRAND_CHILD_ID }],
                { Provider: provider, IncludeOrgWide: true },
            ),
        ).toEqual([]);
        expect(await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID)).toEqual([]);
        expect(provider.ReadsOf('MJ: Graphs')).toEqual([]);
    });
});
