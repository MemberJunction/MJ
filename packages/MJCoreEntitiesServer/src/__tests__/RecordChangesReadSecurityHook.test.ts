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
    EntityInfo,
    EntityPermissionInfo,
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
import {
    BuildRecordChangeEntityPermissionSqlPredicate,
    CheckSingleRecordChangeReadAccess,
    EnforceRecordChangeDirectLoadVisibility,
    EvaluateRecordChangeTargetAccess,
    RECORD_CHANGE_UNIVERSAL_REQUIRED_FIELDS,
} from '../custom/RecordChangesReadSecurityHook';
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
