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
        const productGraphs = await CanonGraphEngine.Instance.GetGraphsForScope('products', PRODUCT_ID.toLowerCase(), {
            Provider: provider,
        });

        expect(productGraphs.map((g) => g.ID)).toEqual([GRAPH_PRODUCT_ID]);

        const graphReads = provider.ReadsOf('MJ: Graphs');
        expect(graphReads).toHaveLength(1);
        expect(graphReads[0].Filter).toContain(`[ScopeEntityID] = '${PRODUCTS_ENTITY_ID}'`);
        expect(graphReads[0].Filter).toContain('[ScopeRecordID] IN');
    });

    it('GetGraphsForScopes batches multiple entities and record IDs into a single RunViews batch', async () => {
        const runViewsSpy = vi.spyOn(provider, 'RunViews');

        const graphs = await CanonGraphEngine.Instance.GetGraphsForScopes(
            [
                { EntityName: 'MJ: Brands', RecordID: BRAND_PARENT_ID },
                { EntityName: 'Products', RecordID: PRODUCT_ID },
            ],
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

        const directOnly = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
        });
        expect(directOnly.map((g) => g.ID)).toEqual([GRAPH_CHILD_BRAND_ID, GRAPH_RESTRICTED_BRAND_ID]);

        const withAncestors = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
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
        expect(await CanonGraphEngine.Instance.GetGraphsForScope('MJ: NonExistent', BRAND_CHILD_ID, { Provider: provider })).toEqual([]);
        expect(await CanonGraphEngine.Instance.GetGraphsForScope('MJ: Brands', '', { Provider: provider })).toEqual([]);

        const withDisabled = await CanonGraphEngine.Instance.GetGraphsForBrand(BRAND_CHILD_ID, {
            Provider: provider,
            IncludeDisabled: true,
        });
        expect(withDisabled.map((g) => g.ID)).toEqual([
            GRAPH_CHILD_DISABLED_ID,
            GRAPH_CHILD_BRAND_ID,
            GRAPH_RESTRICTED_BRAND_ID,
        ]);
    });
});
