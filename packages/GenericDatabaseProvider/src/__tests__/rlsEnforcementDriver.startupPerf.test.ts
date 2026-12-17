import { describe, expect, it } from 'vitest';
import {
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
} from '@memberjunction/core';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    ValidateRLSRolloutAtStartup,
} from '../rlsEnforcementDriver';

function makeEntity(opts: {
    ID: string;
    Name: string;
    BaseTable: string;
    BaseView: string;
    Fields?: string[];
    Permissions?: Array<Partial<EntityPermissionInfo>>;
}): EntityInfo {
    const fieldNames = opts.Fields ?? ['ID', 'UserID'];
    return {
        ID: opts.ID,
        Name: opts.Name,
        SchemaName: '__mj',
        BaseTable: opts.BaseTable,
        BaseView: opts.BaseView,
        VirtualEntity: false,
        FirstPrimaryKey: { Name: 'ID' },
        Fields: fieldNames.map((n) => ({
            Name: n,
            Type: 'uniqueidentifier',
            IsPrimaryKey: n === 'ID',
            IsVirtual: false,
        })),
        Permissions: (opts.Permissions ?? []).map((p) => ({
            EntityID: opts.ID,
            RoleID: '11111111-1111-1111-1111-111111111111',
            Role: 'UI',
            Type: 'Allow',
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            ...p,
        })),
    } as unknown as EntityInfo;
}

function makeFilter(ID: string, Name: string, FilterText: string): RowLevelSecurityFilterInfo {
    return { ID, Name, FilterText, PlatformVariants: null } as unknown as RowLevelSecurityFilterInfo;
}

describe('ValidateRLSRolloutAtStartup and batch CompileRLSEntityEnforcementRules', () => {
    it('warns on enabled Application-layer filters and helper-view overrides without compiling disabled entities', () => {
        const appFilter = makeFilter('F0000000-0000-0000-0000-000000000001', 'AppOnly', "EXISTS (SELECT 1 FROM dbo.SomeUnknownExternalTable x WHERE x.ID = ID AND x.UserID = '{{UserID}}')");
        const nativeFilter = makeFilter('F0000000-0000-0000-0000-000000000002', 'OwnerOnly', "UserID = '{{UserID}}'");

        const sensitiveApp = makeEntity({
            ID: 'E0000000-0000-0000-0000-000000000001',
            Name: 'MJ: Conversations',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            Permissions: [{ CanRead: true, ReadRLSFilterID: appFilter.ID }],
        });
        const sensitiveNative = makeEntity({
            ID: 'E0000000-0000-0000-0000-000000000002',
            Name: 'MJ: Comments',
            BaseTable: 'Comment',
            BaseView: 'vwComments',
            Permissions: [{ CanRead: true, ReadRLSFilterID: nativeFilter.ID }],
        });
        const disabledApp = makeEntity({
            ID: 'E0000000-0000-0000-0000-000000000003',
            Name: 'MJ: Companies',
            BaseTable: 'Company',
            BaseView: 'vwCompanies',
            Permissions: [{ CanRead: true, ReadRLSFilterID: appFilter.ID }],
        });
        const helperViewOverride = makeEntity({
            ID: 'E0000000-0000-0000-0000-000000000004',
            Name: 'MJ: Record Access Grants',
            BaseTable: 'RecordAccessGrant',
            BaseView: 'vwRecordAccessGrants',
        });

        const logged: string[] = [];
        const warnings = ValidateRLSRolloutAtStartup(
            [sensitiveApp, sensitiveNative, disabledApp, helperViewOverride],
            [appFilter, nativeFilter],
            {
                Mode: 'sensitive',
                EntityOverrides: { 'MJ: Record Access Grants': 'on' },
            },
            'postgresql',
            (msg) => logged.push(msg),
        );

        expect(warnings).toHaveLength(2);
        expect(logged).toEqual(warnings);
        expect(warnings.some((w) => w.includes('MJ: Conversations') && w.includes("'Application'"))).toBe(true);
        expect(warnings.some((w) => w.includes('MJ: Record Access Grants'))).toBe(true);
        expect(warnings.some((w) => w.includes('MJ: Companies'))).toBe(false);
        expect(warnings.some((w) => w.includes('MJ: Comments'))).toBe(false);
    });

    it('still detects N-hop mutual PostgreSQL policy cycles with shared catalog cycle-graph caching', () => {
        const filterA = makeFilter(
            'F1000000-0000-0000-0000-000000000001',
            'A_Reads_B',
            "EXISTS (SELECT 1 FROM __mj.TableB b WHERE b.ID = ID AND b.UserID = '{{UserID}}')",
        );
        const filterB = makeFilter(
            'F1000000-0000-0000-0000-000000000002',
            'B_Reads_A',
            "EXISTS (SELECT 1 FROM __mj.TableA a WHERE a.ID = ID AND a.UserID = '{{UserID}}')",
        );
        const filterC = makeFilter(
            'F1000000-0000-0000-0000-000000000003',
            'C_Simple',
            "UserID = '{{UserID}}'",
        );

        const entA = makeEntity({
            ID: 'E1000000-0000-0000-0000-000000000001',
            Name: 'MJ: CycleA',
            BaseTable: 'TableA',
            BaseView: 'vwTableA',
            Permissions: [{ CanRead: true, ReadRLSFilterID: filterA.ID }],
        });
        const entB = makeEntity({
            ID: 'E1000000-0000-0000-0000-000000000002',
            Name: 'MJ: CycleB',
            BaseTable: 'TableB',
            BaseView: 'vwTableB',
            Permissions: [{ CanRead: true, ReadRLSFilterID: filterB.ID }],
        });
        const entC = makeEntity({
            ID: 'E1000000-0000-0000-0000-000000000003',
            Name: 'MJ: AcyclicC',
            BaseTable: 'TableC',
            BaseView: 'vwTableC',
            Permissions: [{ CanRead: true, ReadRLSFilterID: filterC.ID }],
        });

        const entities = [entA, entB, entC];
        const catalog = BuildRLSFilterCatalogFromMetadata(entities);
        const filtersById = new Map<string, RowLevelSecurityFilterInfo>([
            [filterA.ID.toLowerCase(), filterA],
            [filterB.ID.toLowerCase(), filterB],
            [filterC.ID.toLowerCase(), filterC],
        ]);

        const rulesA = CompileRLSEntityEnforcementRules(entA, entA.Permissions, filtersById, catalog, 'postgresql', entities);
        const rulesB = CompileRLSEntityEnforcementRules(entB, entB.Permissions, filtersById, catalog, 'postgresql', entities);
        const rulesC = CompileRLSEntityEnforcementRules(entC, entC.Permissions, filtersById, catalog, 'postgresql', entities);

        expect(rulesA.Operations.Read.RequiresSelfReferenceHelper).toBe(true);
        expect(rulesB.Operations.Read.RequiresSelfReferenceHelper).toBe(true);
        expect(rulesC.Operations.Read.RequiresSelfReferenceHelper).toBe(false);
    });
});
