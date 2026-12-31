import { describe, expect, it, vi } from 'vitest';
import { RunQuery, EntityInfo,
    IMetadataProvider,
    RunView,
    UserInfo,
    type RunViewParams, } from '@memberjunction/core';
import type { DynamicDataGroupBinding, LiveEntityRecordBinding } from '@memberjunction/diagram-core';
import { DiagramLiveDataService } from '../services/DiagramLiveDataService';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const RESTRICTED_ID = '22222222-2222-4222-8222-222222222222';
const PEOPLE_ENTITY_ID = 'aaaa1111-1111-4111-8111-111111111111';
const ORGS_ENTITY_ID = 'bbbb2222-2222-4222-8222-222222222222';
const SECRET_ENTITY_ID = 'cccc3333-3333-4333-8333-333333333333';

const CLAIRE_REC_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4110';
const HENRI_REC_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4111';
const HIDDEN_REC_ID = '73be61d0-3e7f-4af2-8d63-79c12f3a4199';

function makeUser(id: string, name: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = `${id}@icf-cheese.org`;
    u.IsActive = true;
    return u;
}

function buildMockProvider(providerTag: string): IMetadataProvider {
    const peopleEntity = {
        ID: PEOPLE_ENTITY_ID,
        Name: 'Common: People',
        SchemaName: '__mj_BizAppsCommon',
        FieldLevelSecurityApplies: true,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        PrimaryKeys: [{ ID: 'f-per-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true }],
        FirstPrimaryKey: { ID: 'f-per-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
        Fields: [
            { ID: 'f-per-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
            { ID: 'f-per-name', Name: 'FullName', Sequence: 2, Type: 'nvarchar', Length: 120, AllowsNull: false, IsPrimaryKey: false, IsUnique: false },
            { ID: 'f-per-title', Name: 'Title', Sequence: 3, Type: 'nvarchar', Length: 120, AllowsNull: true, IsPrimaryKey: false, IsUnique: false },
            { ID: 'f-per-sup', Name: 'SupervisorID', Sequence: 4, Type: 'uniqueidentifier', Length: 16, AllowsNull: true, IsPrimaryKey: false, IsUnique: false, RelatedEntityID: PEOPLE_ENTITY_ID },
            { ID: 'f-per-comp', Name: 'CompensationBand', Sequence: 5, Type: 'nvarchar', Length: 60, AllowsNull: true, IsPrimaryKey: false, IsUnique: false },
            { ID: 'f-per-dues', Name: 'AnnualDuesAmount', Sequence: 6, Type: 'decimal', Length: 12, AllowsNull: true, IsPrimaryKey: false, IsUnique: false },
        ],
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: (user: UserInfo) =>
            user.ID === RESTRICTED_ID
                ? new Set(['compensationband', 'annualduesamount'])
                : new Set<string>(),
    } as unknown as EntityInfo;

    const secretEntity = {
        ID: SECRET_ENTITY_ID,
        Name: 'Finance: Executive Payroll',
        SchemaName: 'morecheese_finance',
        FieldLevelSecurityApplies: true,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        PrimaryKeys: [{ ID: 'f-sec-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true }],
        FirstPrimaryKey: { ID: 'f-sec-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
        Fields: [
            { ID: 'f-sec-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
        ],
        GetUserPermisions: (user: UserInfo) => ({ CanRead: user.ID === OWNER_ID, CanCreate: false, CanUpdate: false, CanDelete: false }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;

    const orgsEntity = {
        ID: ORGS_ENTITY_ID,
        Name: 'Common: Organizations',
        SchemaName: '__mj_BizAppsCommon',
        FieldLevelSecurityApplies: false,
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        PrimaryKeys: [{ ID: 'f-org-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true }],
        FirstPrimaryKey: { ID: 'f-org-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
        Fields: [
            { ID: 'f-org-id', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', Length: 16, AllowsNull: false, IsPrimaryKey: true, IsUnique: true },
            { ID: 'f-org-name', Name: 'Name', Sequence: 2, Type: 'nvarchar', Length: 200, AllowsNull: false, IsPrimaryKey: false, IsUnique: false },
        ],
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;

    const entities = [peopleEntity, orgsEntity, secretEntity];

    const provider = {
        Entities: entities,
        Queries: [],
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        RunView: vi.fn(async (params: RunViewParams, contextUser?: UserInfo) => {
            const isRestricted = contextUser?.ID === RESTRICTED_ID;
            const rows: Record<string, unknown>[] = [
                {
                    ID: CLAIRE_REC_ID,
                    FullName: `Claire Dubois (${providerTag})`,
                    Title: 'Executive Director, ICF',
                    SupervisorID: null,
                    CompensationBand: 'SENTINEL_COMP_BAND_EXEC_410K',
                    AnnualDuesAmount: 'SENTINEL_DUES_3540000',
                },
                {
                    ID: HENRI_REC_ID,
                    FullName: `Henri Laurent (${providerTag})`,
                    Title: 'VP, Alpine Standards',
                    SupervisorID: CLAIRE_REC_ID,
                    CompensationBand: 'SENTINEL_COMP_BAND_VP_295K',
                    AnnualDuesAmount: 'SENTINEL_DUES_120000',
                },
            ];
            // RLS filters out confidential executive row for restricted reader!
            if (!isRestricted) {
                rows.push({
                    ID: HIDDEN_REC_ID,
                    FullName: 'SENTINEL_RLS_HIDDEN_BOARD_ROW',
                    Title: 'Confidential Auditor',
                    SupervisorID: CLAIRE_REC_ID,
                    CompensationBand: 'SENTINEL_COMP_HIDDEN',
                    AnnualDuesAmount: 'SENTINEL_DUES_HIDDEN',
                });
            }
            return { Success: true, Results: rows, TotalRowCount: rows.length };
        }),
    } as unknown as IMetadataProvider;

    return provider;
}

describe('DiagramLiveDataService — Strict FLS, RLS, Provider Isolation & Anti-Oracle Tests', () => {
    const orgBinding: DynamicDataGroupBinding = {
        Kind: 'DynamicDataGroup',
        Source: {
            Kind: 'RunView',
            EntityName: 'Common: People',
            OrderBy: [{ Field: 'FullName', Direction: 'ASC' }],
        },
        RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
        LayoutMode: 'org-tree',
        TemplateSpec: {
            TitleField: 'FullName',
            SubtitleField: 'Title',
            KpiFields: ['CompensationBand', 'AnnualDuesAmount'],
        },
        RefreshMode: { Kind: 'on-open' },
    };

    it('enforces RLS & FLS for Owner vs Restricted Reader in BOTH request orders with zero cross-user cache leak', async () => {
        const svc = new DiagramLiveDataService();
        const provider = buildMockProvider('P1');
        const owner = makeUser(OWNER_ID, 'ICF Owner');
        const restricted = makeUser(RESTRICTED_ID, 'Restricted Reader');

        const rvFromSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((p) => ({
            RunView: (params: RunViewParams, u?: UserInfo) => (p as unknown as { RunView: (a: RunViewParams, b?: UserInfo) => Promise<unknown> }).RunView(params, u),
        }) as unknown as RunView);

        try {
            // Order 1: Owner first (warms owner cache), then Restricted reader
            const ownerRes = await svc.ResolveLiveBinding(provider, owner, orgBinding);
            expect(ownerRes.Status).toBe('ok');
            expect(ownerRes.FlsGuardActive).toBe(false);
            expect(ownerRes.Members).toHaveLength(3);
            expect(JSON.stringify(ownerRes)).toContain('SENTINEL_COMP_BAND_EXEC_410K');
            expect(JSON.stringify(ownerRes)).toContain('SENTINEL_RLS_HIDDEN_BOARD_ROW');

            const restrictedRes = await svc.ResolveLiveBinding(provider, restricted, orgBinding);
            expect(restrictedRes.Status).toBe('ok');
            expect(restrictedRes.FlsGuardActive).toBe(true);
            expect(restrictedRes.Members).toHaveLength(2);
            const restrictedJson = JSON.stringify(restrictedRes);
            expect(restrictedJson).not.toContain('SENTINEL_COMP_BAND');
            expect(restrictedJson).not.toContain('SENTINEL_DUES_');
            expect(restrictedJson).not.toContain('SENTINEL_RLS_HIDDEN_BOARD_ROW');
            expect(restrictedRes.Members[0]!.Cells['Kpi_0']).toEqual({ Kind: 'restricted' });
            expect(restrictedRes.Members[0]!.Cells['Kpi_1']).toEqual({ Kind: 'restricted' });

            // Order 2: Fresh service — Restricted first, then Owner
            const svc2 = new DiagramLiveDataService();
            const restrictedFirst = await svc2.ResolveLiveBinding(provider, restricted, orgBinding);
            const ownerSecond = await svc2.ResolveLiveBinding(provider, owner, orgBinding);
            expect(restrictedFirst.Members).toHaveLength(2);
            expect(ownerSecond.Members).toHaveLength(3);

            // Two distinct providers sharing identical user & entity IDs remain isolated via WeakMap!
            const provider2 = buildMockProvider('P2');
            const p1Owner = await svc.ResolveLiveBinding(provider, owner, orgBinding);
            const p2Owner = await svc.ResolveLiveBinding(provider2, owner, orgBinding);
            expect(JSON.stringify(p1Owner)).toContain('(P1)');
            expect(JSON.stringify(p2Owner)).toContain('(P2)');

            // Permission epoch rotation / explicit invalidation forces fresh read
            svc.InvalidateUserScope(provider, restricted.ID);
            const afterInvalidate = await svc.ResolveLiveBinding(provider, restricted, orgBinding, { PermissionEpoch: 'epoch-2' });
            expect(afterInvalidate.FlsGuardActive).toBe(true);
        } finally {
            rvFromSpy.mockRestore();
        }
    });

    it('rejects RunView filter, OrderBy, and GroupByCluster referencing FLS-denied fields (no blind oracle)', async () => {
        const svc = new DiagramLiveDataService();
        const provider = buildMockProvider('P-Oracle');
        const restricted = makeUser(RESTRICTED_ID, 'Restricted Reader');

        const filterOracle: DynamicDataGroupBinding = {
            ...orgBinding,
            Source: {
                Kind: 'RunView',
                EntityName: 'Common: People',
                ExtraFilter: [{ Field: 'CompensationBand', Operator: 'eq', Value: 'EXEC_410K' }],
            },
        };
        const res1 = await svc.ResolveLiveBinding(provider, restricted, filterOracle);
        expect(res1.Status).toBe('restricted');
        expect(res1.Members).toEqual([]);

        const orderOracle: DynamicDataGroupBinding = {
            ...orgBinding,
            Source: {
                Kind: 'RunView',
                EntityName: 'Common: People',
                OrderBy: [{ Field: 'AnnualDuesAmount', Direction: 'DESC' }],
            },
        };
        const res2 = await svc.ResolveLiveBinding(provider, restricted, orderOracle);
        expect(res2.Status).toBe('restricted');

        const groupOracle: DynamicDataGroupBinding = {
            ...orgBinding,
            RelationRule: { Kind: 'GroupByCluster', Field: 'CompensationBand' },
        };
        const res3 = await svc.ResolveLiveBinding(provider, restricted, groupOracle);
        expect(res3.Status).toBe('restricted');

        // Standalone live card on inaccessible entity fails closed
        const secretCard: LiveEntityRecordBinding = {
            Kind: 'LiveEntityRecord',
            EntityName: 'Finance: Executive Payroll',
            RecordID: CLAIRE_REC_ID,
            TemplateSpec: { TitleField: 'ID' },
            RefreshMode: { Kind: 'manual' },
        };
        const res4 = await svc.ResolveLiveBinding(provider, restricted, secretCard);
        expect(res4.Status).toBe('restricted');
    });

    it('ResolveErdMetadataSnapshot strips denied FLS columns and inaccessible entities while tracking ComparableEntityIDs', () => {
        const svc = new DiagramLiveDataService();
        const provider = buildMockProvider('P-ERD');
        const owner = makeUser(OWNER_ID, 'ICF Owner');
        const restricted = makeUser(RESTRICTED_ID, 'Restricted Reader');

        const ownerSnap = svc.ResolveErdMetadataSnapshot(provider, owner);
        expect(ownerSnap.Entities.map((e) => e.EntityName)).toContain('Finance: Executive Payroll');
        const ownerPeople = ownerSnap.Entities.find((e) => e.EntityName === 'Common: People')!;
        expect(ownerPeople.Fields.some((f) => f.Name === 'AnnualDuesAmount')).toBe(true);

        const restrictedSnap = svc.ResolveErdMetadataSnapshot(provider, restricted);
        expect(restrictedSnap.Entities.map((e) => e.EntityName)).not.toContain('Finance: Executive Payroll');
        expect(restrictedSnap.ComparableEntityIDs).not.toContain(SECRET_ENTITY_ID);
        const restrictedPeople = restrictedSnap.Entities.find((e) => e.EntityName === 'Common: People')!;
        expect(restrictedPeople.Fields.some((f) => f.Name === 'AnnualDuesAmount')).toBe(false);
        expect(restrictedPeople.Fields.some((f) => f.Name === 'CompensationBand')).toBe(false);
        // Self-FK SupervisorID is readable and present!
        expect(restrictedSnap.ForeignKeys.some((fk) => fk.Name === 'SupervisorID')).toBe(true);
    });

    it('H13 regression: resolveSavedQueryGroup projects SelfForeignKey ParentKey and GroupByCluster ClusterToken identically to RunView', async () => {
        const svc = new DiagramLiveDataService();
        const queryId = '77777777-7777-4777-8777-777777777777';
        const NADIA_REC_ID = '66666666-6666-4666-8666-666666666666';
        const baseProvider = buildMockProvider('P-Query');
        const providerWithQuery = {
            ...baseProvider,
            Queries: [{ ID: queryId, Name: 'ICF Staff Hierarchy', Entities: [{ Entity: 'Common: People' }] }],
        } as unknown as IMetadataProvider;

        const rqSpy = vi.spyOn(RunQuery.prototype, 'RunQuery').mockResolvedValue({
            Success: true,
            QueryID: queryId,
            QueryName: 'ICF Staff Hierarchy',
            Results: [
                { ID: CLAIRE_REC_ID, DisplayName: 'Claire Dubois', Title: 'CEO', SupervisorID: null },
                { ID: NADIA_REC_ID, DisplayName: 'Nadia Benali', Title: 'Standards Chair', SupervisorID: CLAIRE_REC_ID },
            ],
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        });
        try {
            const owner = makeUser(OWNER_ID, 'ICF Owner');
            const queryBinding: DynamicDataGroupBinding = {
                Kind: 'DynamicDataGroup',
                Source: { Kind: 'Query', QueryID: queryId },
                RelationRule: { Kind: 'SelfForeignKey', Field: 'SupervisorID' },
                LayoutMode: 'org-tree',
                TemplateSpec: { TitleField: 'DisplayName', SubtitleField: 'Title' },
                RefreshMode: { Kind: 'on-open' },
            };
            const res = await svc.ResolveLiveBinding(providerWithQuery, owner, queryBinding);
            expect(res.Status).toBe('ok');
            expect(res.Members).toHaveLength(2);
            const nadia = res.Members.find((m) => m.Key.endsWith(NADIA_REC_ID.toLowerCase()))!;
            expect(nadia.ParentKey).toBe(`Common: People::${CLAIRE_REC_ID.toLowerCase()}`);

            const clusterBinding: DynamicDataGroupBinding = {
                ...queryBinding,
                RelationRule: { Kind: 'GroupByCluster', Field: 'Title' },
            };
            const clusterRes = await svc.ResolveLiveBinding(providerWithQuery, owner, clusterBinding);
            expect(clusterRes.Status).toBe('ok');
            expect(clusterRes.Members.find((m) => m.Key.endsWith(NADIA_REC_ID.toLowerCase()))?.ClusterToken).toBe('Standards Chair');
        } finally {
            rqSpy.mockRestore();
        }
    });
});
