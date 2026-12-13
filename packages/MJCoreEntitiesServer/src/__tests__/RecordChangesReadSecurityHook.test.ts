/**
 * Unit tests for universal `MJ: Record Changes` read security (`RecordChangesReadSecurityHook`,
 * `GraphRecordChangesPreRunViewHook` / `GraphRecordChangesPostRunViewHook`,
 * `EvaluateGraphRecordChangeQueryRows`, `MJRecordChangeEntityServer.InnerLoad`, and
 * `CheckSingleRecordChangeReadAccess`).
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityFieldPermissionInfo,
    EntityInfo,
    EntityPermissionInfo,
    FieldPermissionAccess,
    GetServerSecurityPredicates,
    RegisterPostRunViewProtectedEntity,
    RunView,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { PROPOSAL_BLIND_REVIEW_ENTITY } from '@memberjunction/core-entities';
import {
    BuildRecordChangeEntityPermissionSqlPredicate,
    CheckSingleRecordChangeReadAccess,
    EnforceRecordChangeDirectLoadVisibility,
    EvaluateRecordChangeTargetAccess,
    GetPreservedOriginalRecordChangeFields,
    RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS,
} from '../custom/RecordChangesReadSecurityHook';
import { MJRecordChangeEntityServer } from '../custom/MJRecordChangeEntityServer.server';
import {
    EvaluateGraphRecordChangeQueryRows,
    GraphRecordChangesPostRunViewHook,
    GraphRecordChangesPreRunViewHook,
} from '../custom/GraphRecordChangesReadSecurityHook';

const ROLE_UI = '33333333-3333-4000-8000-000000000001';
const ROLE_ADMIN = '33333333-3333-4000-8000-000000000002';
const FILTER_OWN_ROWS = '44444444-4444-4000-8000-000000000001';

const ENT_RC = '10000000-0000-4000-8000-000000000001';
const ENT_PUBLIC_CATALOG = '10000000-0000-4000-8000-000000000002';
const ENT_ROUTINES = '10000000-0000-4000-8000-000000000003';
const ENT_SECRET_TOKENS = '10000000-0000-4000-8000-000000000004';
const ENT_COMPOSITE = '10000000-0000-4000-8000-000000000005';
const ENT_HOOK_PROTECTED = '10000000-0000-4000-8000-000000000006';
const ENT_UNKNOWN = '10000000-0000-4000-8000-000000000099';

const USER_A_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const USER_B_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const OWNER_ID = 'cccccccc-0000-4000-8000-000000000003';

const REC_A_ID = '55555555-0000-4000-8000-000000000001';
const REC_B_ID = '55555555-0000-4000-8000-000000000002';
const REC_DELETED_ID = '55555555-0000-4000-8000-000000000003';

const RC_ID_1 = '66666666-0000-4000-8000-000000000001';
const RC_ID_2 = '66666666-0000-4000-8000-000000000002';

function makePermission(
    entityId: string,
    roleId: string,
    canRead: boolean,
    readRlsFilterId: string | null = null,
): EntityPermissionInfo {
    return new EntityPermissionInfo({
        EntityID: entityId,
        RoleID: roleId,
        Type: 'Allow',
        CanRead: canRead,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
        ReadRLSFilterID: readRlsFilterId,
    });
}

function makeEntity(
    id: string,
    name: string,
    permissions: EntityPermissionInfo[],
    pkFields: Array<{ Name: string; Type: string }> = [{ Name: 'ID', Type: 'uniqueidentifier' }],
): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        Fields: pkFields.map(
            (pk, idx) =>
                new EntityFieldInfo({
                    ID: `${id.slice(0, 8)}-0000-4000-8000-00000000000${idx + 1}`,
                    EntityID: id,
                    Name: pk.Name,
                    Type: pk.Type,
                    IsPrimaryKey: true,
                    Sequence: idx + 1,
                }),
        ),
        Permissions: permissions,
    });
}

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

function makeProvider(
    entities: EntityInfo[],
    dialect: 'sqlserver' | 'postgresql' = 'sqlserver',
): IMetadataProvider {
    const quote = (name: string): string => (dialect === 'postgresql' ? `"${name}"` : `[${name}]`);
    const obj = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & Record<string, unknown>;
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

function buildTestFixtures(dialect: 'sqlserver' | 'postgresql' = 'sqlserver') {
    RegisterPostRunViewProtectedEntity('MJ: Hook Protected Items');
    const entities = [
        makeEntity(ENT_RC, 'MJ: Record Changes', [
            makePermission(ENT_RC, ROLE_UI, true, null),
            makePermission(ENT_RC, ROLE_ADMIN, true, null),
        ]),
        makeEntity(ENT_PUBLIC_CATALOG, 'MJ: Public Catalog', [
            makePermission(ENT_PUBLIC_CATALOG, ROLE_UI, true, null),
            makePermission(ENT_PUBLIC_CATALOG, ROLE_ADMIN, true, null),
        ]),
        makeEntity(ENT_ROUTINES, 'MJ: User Routines', [
            makePermission(ENT_ROUTINES, ROLE_UI, true, FILTER_OWN_ROWS),
            makePermission(ENT_ROUTINES, ROLE_ADMIN, true, null),
        ]),
        makeEntity(ENT_SECRET_TOKENS, 'MJ: Secret Vault Items', [
            makePermission(ENT_SECRET_TOKENS, ROLE_UI, false, null),
            makePermission(ENT_SECRET_TOKENS, ROLE_ADMIN, true, null),
        ]),
        makeEntity(
            ENT_COMPOSITE,
            'MJ: Composite Scoped Items',
            [
                makePermission(ENT_COMPOSITE, ROLE_UI, true, FILTER_OWN_ROWS),
                makePermission(ENT_COMPOSITE, ROLE_ADMIN, true, null),
            ],
            [
                { Name: 'TenantID', Type: 'uniqueidentifier' },
                { Name: 'SeqNo', Type: 'int' },
            ],
        ),
        makeEntity(ENT_HOOK_PROTECTED, 'MJ: Hook Protected Items', [
            makePermission(ENT_HOOK_PROTECTED, ROLE_UI, true, null),
            makePermission(ENT_HOOK_PROTECTED, ROLE_ADMIN, true, null),
        ]),
    ];

    const provider = makeProvider(entities, dialect);
    const userB = makeUser(USER_B_ID, [{ id: ROLE_UI, name: 'UI' }], 'User');
    const owner = makeUser(OWNER_ID, [{ id: ROLE_ADMIN, name: 'Administrator' }], 'Owner');
    return { entities, provider, userB, owner };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('RecordChangesReadSecurityHook — SQL EntityID pushdown', () => {
    it('returns 1 = 0 when caller explicitly filters to an unreadable EntityID', () => {
        const { provider, userB } = buildTestFixtures();
        const sql = BuildRecordChangeEntityPermissionSqlPredicate(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_SECRET_TOKENS}'` },
            userB,
            provider,
        );
        expect(sql).toBe('1 = 0');
    });

    it('returns null when caller explicitly filters to a readable EntityID', () => {
        const { provider, userB } = buildTestFixtures();
        const sql = BuildRecordChangeEntityPermissionSqlPredicate(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'` },
            userB,
            provider,
        );
        expect(sql).toBeNull();
    });

    it('excludes unreadable entities and MJ: Record Changes for unfiltered queries on both SQL Server and PostgreSQL', () => {
        const mssql = buildTestFixtures('sqlserver');
        const sqlMs = BuildRecordChangeEntityPermissionSqlPredicate(
            { EntityName: 'MJ: Record Changes' },
            mssql.userB,
            mssql.provider,
        );
        expect(sqlMs).toContain('[EntityID]');
        expect(sqlMs).toContain(ENT_SECRET_TOKENS);
        expect(sqlMs).toContain(ENT_RC);
        expect(sqlMs).toContain('NOT IN');

        const pg = buildTestFixtures('postgresql');
        const sqlPg = BuildRecordChangeEntityPermissionSqlPredicate(
            { EntityName: 'MJ: Record Changes' },
            pg.userB,
            pg.provider,
        );
        expect(sqlPg).toContain('"EntityID"');
        expect(sqlPg).toContain(ENT_SECRET_TOKENS);
        expect(sqlPg).toContain('NOT IN');
    });

    it('returns null for Owner users', () => {
        const { provider, owner } = buildTestFixtures();
        const sql = BuildRecordChangeEntityPermissionSqlPredicate(
            { EntityName: 'MJ: Record Changes' },
            owner,
            provider,
        );
        expect(sql).toBeNull();
    });
});

describe('RecordChangesReadSecurityHook — target entity & target record RLS enforcement', () => {
    it('keeps unrestricted readable entities with zero target RunViews calls and drops unreadable/unknown entities', async () => {
        const { provider, userB } = buildTestFixtures();
        const runViewsSpy = vi.fn();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: runViewsSpy,
        } as unknown as RunView);

        const rows = [
            { ID: 'rc-1', EntityID: ENT_PUBLIC_CATALOG, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-2', EntityID: ENT_SECRET_TOKENS, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-3', EntityID: ENT_UNKNOWN, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-4', EntityID: ENT_RC, RecordID: `ID|${REC_A_ID}` },
        ];

        const denied = await EvaluateRecordChangeTargetAccess(rows, userB, provider);
        expect(runViewsSpy).not.toHaveBeenCalled();
        expect(denied.has(0)).toBe(false);
        expect(denied.has(1)).toBe(true);
        expect(denied.has(2)).toBe(true);
        expect(denied.has(3)).toBe(true);
    });

    it('verifies RLS-protected target records via RunViews as contextUser and drops cross-user & deleted rows', async () => {
        const { provider, userB } = buildTestFixtures();
        const capturedCalls: Array<{ params: RunViewParams[]; user: UserInfo | undefined }> = [];
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async (params: RunViewParams[], user?: UserInfo) => {
                capturedCalls.push({ params, user });
                // Only REC_B_ID is visible to userB under MJ: User Routines RLS; REC_A_ID and REC_DELETED_ID are hidden
                return [
                    {
                        Success: true,
                        Results: [{ ID: REC_B_ID.toUpperCase() }],
                        RowCount: 1,
                        TotalRowCount: 1,
                    },
                ];
            },
        } as unknown as RunView);

        const rows = [
            { ID: 'rc-a', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}`, FullRecordJSON: '{"Secret":"UserA"}' },
            { ID: 'rc-b', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}`, FullRecordJSON: '{"Secret":"UserB"}' },
            { ID: 'rc-del', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_DELETED_ID}`, FullRecordJSON: '{"Secret":"Deleted"}' },
            { ID: 'rc-bad', EntityID: ENT_ROUTINES, RecordID: 'ID|not-a-valid-uuid', FullRecordJSON: '{}' },
        ];

        const denied = await EvaluateRecordChangeTargetAccess(rows, userB, provider);
        expect(capturedCalls).toHaveLength(1);
        expect(capturedCalls[0].user).toBe(userB);
        expect(capturedCalls[0].params[0].EntityName).toBe('MJ: User Routines');
        expect(denied.has(0)).toBe(true);  // User A's private routine dropped
        expect(denied.has(1)).toBe(false); // User B's own routine kept (case-insensitive UUID match)
        expect(denied.has(2)).toBe(true);  // Deleted record failed closed
        expect(denied.has(3)).toBe(true);  // Malformed UUID RecordID failed closed
    });

    it('verifies PostRunView-protected target entities even when declarative RLS is exempt', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const rows = [
            { ID: 'rc-1', EntityID: ENT_HOOK_PROTECTED, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-2', EntityID: ENT_HOOK_PROTECTED, RecordID: `ID|${REC_B_ID}` },
        ];
        const denied = await EvaluateRecordChangeTargetAccess(rows, userB, provider);
        expect(denied.has(0)).toBe(true);
        expect(denied.has(1)).toBe(false);
    });

    it('verifies composite primary key target entities cleanly', async () => {
        const { provider, userB } = buildTestFixtures();
        let capturedFilter = '';
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async (params: RunViewParams[]) => {
                capturedFilter = String(params[0].ExtraFilter ?? '');
                return [
                    {
                        Success: true,
                        Results: [{ TenantID: REC_B_ID, SeqNo: 2 }],
                        RowCount: 1,
                        TotalRowCount: 1,
                    },
                ];
            },
        } as unknown as RunView);

        const rows = [
            { ID: 'rc-c1', EntityID: ENT_COMPOSITE, RecordID: `TenantID|${REC_A_ID}||SeqNo|1` },
            { ID: 'rc-c2', EntityID: ENT_COMPOSITE, RecordID: `TenantID|${REC_B_ID}||SeqNo|2` },
        ];
        const denied = await EvaluateRecordChangeTargetAccess(rows, userB, provider);
        expect(capturedFilter).toContain('[TenantID]');
        expect(capturedFilter).toContain('[SeqNo]');
        expect(denied.has(0)).toBe(true);
        expect(denied.has(1)).toBe(false);
    });

    it('fails closed when target verification RunViews fails or throws', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => {
                throw new Error('simulated DB failure');
            },
        } as unknown as RunView);

        const rows = [{ ID: 'rc-b', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` }];
        const denied = await EvaluateRecordChangeTargetAccess(rows, userB, provider);
        expect(denied.has(0)).toBe(true);
    });
});

describe('GraphRecordChangesPreRunViewHook & PostRunViewHook — universal integration', () => {
    it('attaches SQL permission predicate and projects universal fields for narrow Fields on row-restricted entity, then strips them', async () => {
        const { provider, userB } = buildTestFixtures();
        const params: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: `EntityID='${ENT_ROUTINES}'`,
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };
        const updated = await GraphRecordChangesPreRunViewHook(params, userB, provider);
        for (const reqField of RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS) {
            expect(updated.Fields).toContain(reqField);
        }
        expect(updated.Fields).not.toContain('FullRecordJSON');

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const postRes = await GraphRecordChangesPostRunViewHook(
            updated,
            {
                Success: true,
                Results: [
                    { ID: 'rc-a', Type: 'Update', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}` },
                    { ID: 'rc-b', Type: 'Update', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` },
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
        expect(postRes.Success).toBe(true);
        expect(postRes.Results).toEqual([{ ID: 'rc-b', Type: 'Update' }]);
        expect(postRes.RowCount).toBe(1);
        expect(postRes.TotalRowCount).toBe(1);
    });

    it('attaches 1 = 0 SQL predicate in PreRunView when targeting an unreadable entity', async () => {
        const { provider, userB } = buildTestFixtures();
        const updated = await GraphRecordChangesPreRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_SECRET_TOKENS}'` },
            userB,
            provider,
        );
        expect(GetServerSecurityPredicates(updated)).toContain('1 = 0');
    });

    it('adjusts count_only TotalRowCount so another user private records are never counted', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({
                Success: true,
                Results: [
                    { ID: 'rc-a', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}` },
                    { ID: 'rc-b', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
            RunViews: async () => [
                { Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 },
            ],
        } as unknown as RunView);

        const res = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(res.TotalRowCount).toBe(1);
    });

    it('saved-query filter re-reads via RunView even when Graph entities are not present on the provider', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [
                {
                    Success: true,
                    Results: [{ ID: RC_ID_2, EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}`, FullRecordJSON: '{"ok":true}' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                },
            ],
        } as unknown as RunView);

        const res = await EvaluateGraphRecordChangeQueryRows(
            [
                { ID: RC_ID_1, EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}`, FullRecordJSON: '{"secret":"UserA"}' },
                { ID: RC_ID_2, EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}`, FullRecordJSON: '{"ok":true}' },
            ],
            'SELECT ID, EntityID, RecordID, FullRecordJSON FROM vwRecordChanges',
            userB,
            provider,
        );
        expect(res.Allowed).toBe(true);
        expect(res.Rows).toHaveLength(1);
        expect(res.Rows[0]['ID']).toBe(RC_ID_2);
    });
});

describe('RecordChangesReadSecurityHook — direct InnerLoad & single-record GraphQL enforcement', () => {
    function makeMockRecordChangeEntity(values: Record<string, unknown>): BaseEntity & { ResetCalled: boolean } {
        const fields = Object.entries(values).map(([Name, Value]) => ({
            Name,
            Value,
            ResetOldValue: () => {},
        }));
        const entity = Object.create(BaseEntity.prototype) as BaseEntity & { ResetCalled: boolean };
        entity.ResetCalled = false;
        Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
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
    }

    it('denies direct InnerLoad and resets entity when target record is hidden by RLS', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }],
        } as unknown as RunView);

        const ent = makeMockRecordChangeEntity({
            ID: RC_ID_1,
            EntityID: ENT_ROUTINES,
            RecordID: `ID|${REC_A_ID}`,
            FullRecordJSON: '{"secret":"UserA"}',
        });
        const allowed = await EnforceRecordChangeDirectLoadVisibility(ent, userB, provider);
        expect(allowed).toBe(false);
        expect(ent.ResetCalled).toBe(true);
    });

    it('allows direct InnerLoad when target record is readable by contextUser', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const ent = makeMockRecordChangeEntity({
            ID: RC_ID_2,
            EntityID: ENT_ROUTINES,
            RecordID: `ID|${REC_B_ID}`,
            FullRecordJSON: '{"ok":true}',
        });
        const allowed = await EnforceRecordChangeDirectLoadVisibility(ent, userB, provider);
        expect(allowed).toBe(true);
        expect(ent.ResetCalled).toBe(false);
    });

    it('fails closed on direct InnerLoad when contextUser is missing', async () => {
        const { provider } = buildTestFixtures();
        const ent = makeMockRecordChangeEntity({
            ID: RC_ID_1,
            EntityID: ENT_PUBLIC_CATALOG,
            RecordID: `ID|${REC_A_ID}`,
        });
        const allowed = await EnforceRecordChangeDirectLoadVisibility(ent, undefined, provider);
        expect(allowed).toBe(false);
        expect(ent.ResetCalled).toBe(true);
    });

    it('blocks GraphQL single-record read via CheckSingleRecordChangeReadAccess for unreadable entity or hidden RLS row', async () => {
        const { provider, userB, owner } = buildTestFixtures();
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        expect(
            await CheckSingleRecordChangeReadAccess(provider, userB, 'MJ: Record Changes', {
                ID: RC_ID_1,
                EntityID: ENT_SECRET_TOKENS,
                RecordID: `ID|${REC_A_ID}`,
            }),
        ).toBe(false);

        expect(
            await CheckSingleRecordChangeReadAccess(provider, userB, 'MJ: Record Changes', {
                ID: RC_ID_1,
                EntityID: ENT_ROUTINES,
                RecordID: `ID|${REC_A_ID}`,
            }),
        ).toBe(false);

        expect(
            await CheckSingleRecordChangeReadAccess(provider, userB, 'MJ: Record Changes', {
                ID: RC_ID_2,
                EntityID: ENT_ROUTINES,
                RecordID: `ID|${REC_B_ID}`,
            }),
        ).toBe(true);

        expect(
            await CheckSingleRecordChangeReadAccess(provider, owner, 'MJ: Record Changes', {
                ID: RC_ID_1,
                EntityID: ENT_SECRET_TOKENS,
                RecordID: `ID|${REC_A_ID}`,
            }),
        ).toBe(true);
    });
});

describe('Audit regression tests — Blockers 1, 2 & 3', () => {
    const ENT_BLIND_REVIEW = '10000000-0000-4000-8000-000000000077';
    const ENT_EMPLOYEES = '10000000-0000-4000-8000-000000000088';

    it('Blocker 1: PreRunView clones params, attaches blind-review predicate via server channel without mutating caller ExtraFilter, and preserves single-unrestricted fast path', async () => {
        const { entities, userB } = buildTestFixtures();
        const blindEntity = makeEntity(ENT_BLIND_REVIEW, PROPOSAL_BLIND_REVIEW_ENTITY, [
            makePermission(ENT_BLIND_REVIEW, ROLE_ADMIN, true, null),
        ]);
        const providerWithBlind = makeProvider([...entities, blindEntity], 'sqlserver');

        const originalFilter = `EntityID='${ENT_PUBLIC_CATALOG}'`;
        const params: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: originalFilter,
            Fields: ['ID', 'Type'],
            ResultType: 'simple',
        };

        const updated = await GraphRecordChangesPreRunViewHook(params, userB, providerWithBlind);
        expect(updated).not.toBe(params);
        expect(params.ExtraFilter).toBe(originalFilter);
        expect(updated.ExtraFilter).toBe(originalFilter);
        expect(GetServerSecurityPredicates(updated).join(' ')).toContain(`<> '${ENT_BLIND_REVIEW}'`);
        // Fast path preserved: narrow Fields on a single readable unrestricted entity are NOT widened
        expect(updated.Fields).toEqual(['ID', 'Type']);
    });

    it('Blocker 2: MJRecordChangeEntityServer.Save preserves original unredacted DB payloads under IgnoreDirtyState/full-row updates while keeping caller view redacted', async () => {
        const { entities, userB } = buildTestFixtures();
        const empEntity = new EntityInfo({
            ID: ENT_EMPLOYEES,
            Name: 'MJ: Employees',
            BaseTable: 'Employee',
            BaseView: 'vwEmployees',
            EnableFieldLevelSecurity: true,
            Fields: [
                new EntityFieldInfo({
                    ID: 'emp-f-1',
                    EntityID: ENT_EMPLOYEES,
                    Name: 'ID',
                    Type: 'uniqueidentifier',
                    IsPrimaryKey: true,
                    Sequence: 1,
                    EntityFieldPermissions: [
                        new EntityFieldPermissionInfo({
                            ID: 'efp-1',
                            EntityFieldID: 'emp-f-1',
                            RoleID: ROLE_UI,
                            ReadAccess: FieldPermissionAccess.Allow,
                        }),
                    ],
                }),
                new EntityFieldInfo({
                    ID: 'emp-f-2',
                    EntityID: ENT_EMPLOYEES,
                    Name: 'Name',
                    Type: 'nvarchar',
                    Sequence: 2,
                    EntityFieldPermissions: [
                        new EntityFieldPermissionInfo({
                            ID: 'efp-2',
                            EntityFieldID: 'emp-f-2',
                            RoleID: ROLE_UI,
                            ReadAccess: FieldPermissionAccess.Allow,
                        }),
                    ],
                }),
                new EntityFieldInfo({
                    ID: 'emp-f-3',
                    EntityID: ENT_EMPLOYEES,
                    Name: 'Salary',
                    Type: 'decimal',
                    Sequence: 3,
                    EntityFieldPermissions: [
                        new EntityFieldPermissionInfo({
                            ID: 'efp-3',
                            EntityFieldID: 'emp-f-3',
                            RoleID: ROLE_UI,
                            ReadAccess: FieldPermissionAccess.Deny,
                        }),
                    ],
                }),
            ],
            Permissions: [
                makePermission(ENT_EMPLOYEES, ROLE_UI, true, null),
                makePermission(ENT_EMPLOYEES, ROLE_ADMIN, true, null),
            ],
        });
        const provider = makeProvider([...entities, empEntity], 'sqlserver');

        const originalFullJson = JSON.stringify({ Name: 'Jane', Salary: 250000 });
        const originalChangesJson = JSON.stringify({
            Name: { field: 'Name', oldValue: 'J.', newValue: 'Jane' },
            Salary: { field: 'Salary', oldValue: 200000, newValue: 250000 },
        });
        const originalDescription = 'Salary changed from 200000 to 250000';

        interface MutableField {
            Name: string;
            Value: unknown;
            OldValue: unknown;
            Dirty: boolean;
            EntityFieldInfo: { TSType: string };
            ResetOldValue: () => void;
        }
        const makeField = (Name: string, Value: unknown): MutableField => {
            const f: MutableField = {
                Name,
                Value,
                OldValue: Value,
                Dirty: false,
                EntityFieldInfo: { TSType: 'string' },
                ResetOldValue() {
                    f.OldValue = f.Value;
                    f.Dirty = false;
                },
            };
            return f;
        };
        const fields: MutableField[] = [
            makeField('ID', RC_ID_1),
            makeField('EntityID', ENT_EMPLOYEES),
            makeField('RecordID', `ID|${REC_A_ID}`),
            makeField('FullRecordJSON', originalFullJson),
            makeField('ChangesJSON', originalChangesJson),
            makeField('ChangesDescription', originalDescription),
            makeField('Comments', null),
        ];

        const serverEntity = Object.create(MJRecordChangeEntityServer.prototype) as MJRecordChangeEntityServer;
        Object.defineProperty(serverEntity, 'IsSaved', { value: true, configurable: true });
        Object.defineProperty(serverEntity, 'ContextCurrentUser', { value: userB, configurable: true });
        Object.defineProperty(serverEntity, 'ProviderToUse', { value: provider, configurable: true });
        Object.defineProperty(serverEntity, 'Fields', { value: fields, configurable: true });
        Object.defineProperty(serverEntity, 'GetFieldByName', {
            value: (name: string) => fields.find((f) => f.Name.toLowerCase() === name.toLowerCase()),
            configurable: true,
        });
        Object.defineProperty(serverEntity, 'NewRecord', { value: vi.fn(), configurable: true });

        const visible = await EnforceRecordChangeDirectLoadVisibility(serverEntity, userB, provider);
        expect(visible).toBe(true);

        // Caller immediately receives FLS-redacted values
        const fullField = fields.find((f) => f.Name === 'FullRecordJSON')!;
        const changesField = fields.find((f) => f.Name === 'ChangesJSON')!;
        const descField = fields.find((f) => f.Name === 'ChangesDescription')!;
        const commentsField = fields.find((f) => f.Name === 'Comments')!;

        expect(String(fullField.Value)).not.toContain('Salary');
        expect(String(fullField.Value)).toContain('Jane');
        expect(String(changesField.Value)).not.toContain('Salary');
        expect(descField.Value).toBeNull();
        expect(GetPreservedOriginalRecordChangeFields(serverEntity)?.get('FullRecordJSON')).toBe(originalFullJson);

        // Caller annotates Comments and saves with IgnoreDirtyState = true (full-row update)
        commentsField.Value = 'Reviewed';
        commentsField.Dirty = true;

        let persistedSnapshot: Record<string, unknown> = {};
        const superSaveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockImplementation(async function (this: BaseEntity) {
            persistedSnapshot = {
                FullRecordJSON: this.GetFieldByName('FullRecordJSON')?.Value,
                ChangesJSON: this.GetFieldByName('ChangesJSON')?.Value,
                ChangesDescription: this.GetFieldByName('ChangesDescription')?.Value,
                Comments: this.GetFieldByName('Comments')?.Value,
            };
            // Simulate spUpdateRecordChange readback returning unredacted DB row
            fullField.Value = originalFullJson;
            changesField.Value = originalChangesJson;
            descField.Value = originalDescription;
            return true;
        });

        const saved = await serverEntity.Save({ IgnoreDirtyState: true });
        expect(saved).toBe(true);
        expect(superSaveSpy).toHaveBeenCalledTimes(1);

        // DB received the UNCORRUPTED original audit payload + updated Comments
        expect(persistedSnapshot['FullRecordJSON']).toBe(originalFullJson);
        expect(persistedSnapshot['ChangesJSON']).toBe(originalChangesJson);
        expect(persistedSnapshot['ChangesDescription']).toBe(originalDescription);
        expect(persistedSnapshot['Comments']).toBe('Reviewed');

        // Caller's in-memory entity remains FLS-redacted after Save (even after simulated DB readback)
        expect(String(fullField.Value)).not.toContain('Salary');
        expect(String(changesField.Value)).not.toContain('Salary');
        expect(descField.Value).toBeNull();
    });

    it('Blocker 3a: count_only probe forwards all query-shaping clauses and omits AfterKey', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        let capturedProbeParams: RunViewParams | null = null;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (p: RunViewParams) => {
                capturedProbeParams = p;
                return {
                    Success: true,
                    Results: [{ ID: 'rc-b', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            },
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const inputParams: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            ExtraFilter: `EntityID='${ENT_ROUTINES}'`,
            Filter: { Type: 'Update' } as unknown as RunViewParams['Filter'],
            Parameters: { p1: 'val1' },
            AlternateBaseView: 'Recent',
            DataSource: 'Live',
            ExcludeUserViewRunID: 'run-123',
            OverrideExcludeFilter: '1=1',
            ExcludeDataFromAllPriorViewRuns: true,
            AfterKey: CompositeKey.FromID(RC_ID_1), // first-pk-ok: MJ: Record Changes single PK ID
            ResultType: 'count_only',
        };

        const res = await GraphRecordChangesPostRunViewHook(
            inputParams,
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(res.Success).toBe(true);
        expect(res.TotalRowCount).toBe(1);
        expect(capturedProbeParams).not.toBeNull();
        expect(capturedProbeParams!.Filter).toEqual(inputParams.Filter);
        expect(capturedProbeParams!.Parameters).toEqual(inputParams.Parameters);
        expect(capturedProbeParams!.AlternateBaseView).toBe('Recent');
        expect(capturedProbeParams!.DataSource).toBe('Live');
        expect(capturedProbeParams!.ExcludeUserViewRunID).toBe('run-123');
        expect(capturedProbeParams!.OverrideExcludeFilter).toBe('1=1');
        expect(capturedProbeParams!.ExcludeDataFromAllPriorViewRuns).toBe(true);
        expect(capturedProbeParams!.AfterKey).toBeUndefined();
    });

    it('Blocker 3b: count_only and paged probes return explicit Success:false on max-probe overflow instead of silent TotalRowCount:0', async () => {
        const { provider, userB } = buildTestFixtures();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({
                Success: true,
                Results: [{ ID: 'rc-1', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` }],
                RowCount: 1,
                TotalRowCount: 9999, // truncated beyond probe window
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
            RunViews: async () => [{ Success: true, Results: [{ ID: REC_B_ID }], RowCount: 1, TotalRowCount: 1 }],
        } as unknown as RunView);

        const countRes = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 9999, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(countRes.Success).toBe(false);
        expect(countRes.ErrorMessage).toContain('exceeded maximum');

        const pagedRes = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, StartRow: 10, MaxRows: 10, ResultType: 'simple' },
            {
                Success: true,
                Results: [{ ID: 'rc-1', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_B_ID}` }],
                RowCount: 1,
                TotalRowCount: 9999,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            userB,
            provider,
        );
        expect(pagedRes.Success).toBe(false);
        expect(pagedRes.ErrorMessage).toContain('exceeded maximum');
    });

    it('Blocker 3c: offset pagination (StartRow/MaxRows) refills exact visible slices and exact TotalRowCount across hidden rows', async () => {
        const { provider, userB } = buildTestFixtures();
        const recB1 = '55555555-0000-4000-8000-000000000011';
        const recB2 = '55555555-0000-4000-8000-000000000012';
        const recB3 = '55555555-0000-4000-8000-000000000013';
        const orderedDbRows = [
            { ID: 'rc-a1', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-a2', EntityID: ENT_ROUTINES, RecordID: `ID|${REC_A_ID}` },
            { ID: 'rc-b1', EntityID: ENT_ROUTINES, RecordID: `ID|${recB1}` },
            { ID: 'rc-b2', EntityID: ENT_ROUTINES, RecordID: `ID|${recB2}` },
            { ID: 'rc-b3', EntityID: ENT_ROUTINES, RecordID: `ID|${recB3}` },
        ];

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({
                Success: true,
                Results: orderedDbRows,
                RowCount: orderedDbRows.length,
                TotalRowCount: orderedDbRows.length,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
            RunViews: async () => [
                {
                    Success: true,
                    Results: [{ ID: recB1 }, { ID: recB2 }, { ID: recB3 }],
                    RowCount: 3,
                    TotalRowCount: 3,
                },
            ],
        } as unknown as RunView);

        // Page 1: SQL returned [rc-a1, rc-a2] (both hidden) out of TotalRowCount 5 -> refills to [rc-b1, rc-b2], TotalRowCount 3
        const page1 = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, StartRow: 0, MaxRows: 2, OrderBy: 'ChangedAt DESC', ResultType: 'simple' },
            { Success: true, Results: orderedDbRows.slice(0, 2), RowCount: 2, TotalRowCount: 5, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(page1.Success).toBe(true);
        expect((page1.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual(['rc-b1', 'rc-b2']);
        expect(page1.RowCount).toBe(2);
        expect(page1.TotalRowCount).toBe(3);

        // Page 2: StartRow: 2, MaxRows: 2 -> refills to [rc-b3], TotalRowCount 3
        const page2 = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, StartRow: 2, MaxRows: 2, OrderBy: 'ChangedAt DESC', ResultType: 'simple' },
            { Success: true, Results: orderedDbRows.slice(2, 4), RowCount: 2, TotalRowCount: 5, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(page2.Success).toBe(true);
        expect((page2.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual(['rc-b3']);
        expect(page2.RowCount).toBe(1);
        expect(page2.TotalRowCount).toBe(3);

        // Page 3 past visible end: StartRow: 4, MaxRows: 2 -> [], TotalRowCount 3
        const page3 = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ExtraFilter: `EntityID='${ENT_ROUTINES}'`, StartRow: 4, MaxRows: 2, OrderBy: 'ChangedAt DESC', ResultType: 'simple' },
            { Success: true, Results: orderedDbRows.slice(4, 5), RowCount: 1, TotalRowCount: 5, ExecutionTime: 1, ErrorMessage: '', UserViewRunID: '' },
            userB,
            provider,
        );
        expect(page3.Success).toBe(true);
        expect(page3.Results).toEqual([]);
        expect(page3.RowCount).toBe(0);
        expect(page3.TotalRowCount).toBe(3);
    });

    it('Blocker 3d: keyset pagination (AfterKey) filters hidden rows in place and never refills page 1 rows', async () => {
        const { provider, userB } = buildTestFixtures();
        const recPage1 = '11111111-1111-4000-8000-000000000101';
        const recPage2Hidden = '11111111-1111-4000-8000-000000000102';
        const recPage2Visible = '11111111-1111-4000-8000-000000000103';

        const allDbRows = [
            { ID: 'rc-page1-visible', EntityID: ENT_ROUTINES, RecordID: `ID|${recPage1}`, FullRecordJSON: '{}' },
            { ID: 'rc-page2-hidden', EntityID: ENT_ROUTINES, RecordID: `ID|${recPage2Hidden}`, FullRecordJSON: '{}' },
            { ID: 'rc-page2-visible', EntityID: ENT_ROUTINES, RecordID: `ID|${recPage2Visible}`, FullRecordJSON: '{}' },
        ];

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({
                Success: true,
                Results: allDbRows,
                RowCount: allDbRows.length,
                TotalRowCount: allDbRows.length,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            }),
            RunViews: async () => [
                {
                    Success: true,
                    Results: [{ ID: recPage1 }, { ID: recPage2Visible }],
                    RowCount: 2,
                    TotalRowCount: 2,
                },
            ],
        } as unknown as RunView);

        // Keyset page 2 (AfterKey set, StartRow omitted/0, MaxRows: 2, rawTotal: 3) drops rc-page2-hidden;
        // MUST return ONLY ['rc-page2-visible'] (never page-1 'rc-page1-visible'!).
        const keysetPage2 = await GraphRecordChangesPostRunViewHook(
            {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `EntityID='${ENT_ROUTINES}'`,
                AfterKey: CompositeKey.FromID('rc-page1-visible'), // first-pk-ok: MJ: Record Changes single PK ID
                MaxRows: 2,
                OrderBy: 'ID ASC',
                ResultType: 'simple',
            },
            {
                Success: true,
                Results: allDbRows.slice(1, 3),
                RowCount: 2,
                TotalRowCount: 3,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            userB,
            provider,
        );

        expect(keysetPage2.Success).toBe(true);
        expect((keysetPage2.Results as Array<{ ID: string }>).map((r) => r.ID)).toEqual(['rc-page2-visible']);
        expect(keysetPage2.RowCount).toBe(1);
        expect(keysetPage2.TotalRowCount).toBe(2);
    });
});
