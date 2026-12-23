import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    BaseEntityResult,
    ClearAllDataHooks,
    DatabaseProviderBase,
    EntityInfo,
    EntityPermissionType,
    ProviderType,
    RegisterPostRunViewProtectedEntity,
    RowLevelSecurityFilterInfo,
    UserInfo,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import {
    APPROVE_QUERIES_AUTHORIZATION,
    MJQueryEntity,
    QUERY_DEFINER_CHILD_WRITE_REFUSAL,
    QUERY_DEFINER_SECURITY_MODE_REFUSAL,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJQueryEntityServer } from '../custom/MJQueryEntityServer.server';
import { MJQueryPermissionEntityServer } from '../custom/MJQueryPermissionEntityServer.server';
import { MustRefuseChildEdit, QueryChildEditRefusal, RecordParentFingerprintsBeforeChildEditAsync } from '../custom/queryParentFingerprint';

const APPROVE_ROLE_ID = 'R1111111-1111-1111-1111-111111111111';
const REGULAR_ROLE_ID = 'R2222222-2222-2222-2222-222222222222';
const FULL_READ_ROLE_ID = 'R3333333-3333-3333-3333-333333333333';
const AUTH_ID = 'A1111111-1111-1111-1111-111111111111';
const RLS_FILTER_ID = 'F1111111-1111-1111-1111-111111111111';
const PG_DIALECT_ID = 'D2222222-2222-2222-2222-222222222222';
const TSQL_DIALECT_ID = 'D1111111-1111-1111-1111-111111111111';

function makeAuthMetadata(): AuthorizationInfo[] {
    const roles = [
        new AuthorizationRoleInfo({
            ID: 'ar-approve-1',
            AuthorizationID: AUTH_ID,
            RoleID: APPROVE_ROLE_ID,
            Type: 'Allow',
        }),
    ];
    const auth = new AuthorizationInfo(
        {
            ID: AUTH_ID,
            Name: APPROVE_QUERIES_AUTHORIZATION,
            ParentID: null,
            IsActive: true,
        },
        { AuthorizationRoles: roles } as unknown as IMetadataProvider,
    );
    return [auth];
}

function makeUser(id: string, roleIds: string | string[], type: 'User' | 'Owner' = 'User'): UserInfo {
    const ids = Array.isArray(roleIds) ? roleIds : [roleIds];
    return new UserInfo(undefined, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: ids.map((roleId) => ({ UserID: id, RoleID: roleId, Role: `Role-${roleId}` })),
    });
}

interface EntityFixtureOptions {
    id: string;
    name: string;
    baseTable: string;
    baseView: string;
    schemaName?: string;
    permissions?: Array<{
        RoleID: string;
        CanRead: boolean;
        ReadRLSFilterID?: string | null;
        Type?: 'Allow' | 'Deny';
    }>;
    deniedFields?: Array<{ fieldName: string; roleId: string }>;
}

function makeEntityInfo(opts: EntityFixtureOptions): EntityInfo {
    const hasFls = (opts.deniedFields?.length ?? 0) > 0;
    const entity = new EntityInfo({
        ID: opts.id,
        Name: opts.name,
        SchemaName: opts.schemaName ?? '__mj',
        BaseTable: opts.baseTable,
        BaseView: opts.baseView,
        Permissions: (opts.permissions ?? []).map((p) => ({
            EntityID: opts.id,
            RoleID: p.RoleID,
            CanRead: p.CanRead,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
            ReadRLSFilterID: p.ReadRLSFilterID ?? null,
            Type: p.Type ?? 'Allow',
        })),
        Fields: [
            { ID: `${opts.id}-pk`, EntityID: opts.id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: `${opts.id}-val`, EntityID: opts.id, Sequence: 2, Name: 'SecretValue', Type: 'nvarchar', IsPrimaryKey: false },
        ],
    });
    if (hasFls) {
        Object.defineProperty(entity, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
        vi.spyOn(entity, 'GetDeniedReadFields').mockImplementation((u: UserInfo) => {
            const roleSet = new Set((u.UserRoles ?? []).map((r) => r.RoleID.toLowerCase()));
            const denied = new Set<string>();
            for (const df of opts.deniedFields ?? []) {
                if (roleSet.has(df.roleId.toLowerCase())) {
                    denied.add(df.fieldName.toLowerCase());
                }
            }
            return denied;
        });
    }
    return entity;
}

interface ComposedQueryFixture {
    ID: string;
    Name: string;
    CategoryID?: string | null;
    SQL: string;
    SQLDialectID?: string | null;
    ExternalDataSourceID?: string | null;
    DialectRows?: Array<{ SQLDialectID: string; SQL: string }>;
}

interface QueryHarnessOptions {
    isSaved: boolean;
    status: MJQueryEntity['Status'];
    oldStatus?: MJQueryEntity['Status'];
    securityMode: MJQueryEntity['SecurityMode'];
    storedSecurityMode?: MJQueryEntity['SecurityMode'];
    dirtyFields?: string[];
    user: UserInfo;
    sql?: string;
    sqlDialectId?: string | null;
    externalDataSourceId?: string | null;
    entities?: EntityInfo[];
    rlsFilters?: RowLevelSecurityFilterInfo[];
    dialectSQLs?: Array<{ SQLDialectID: string; SQL: string }>;
    composedQueries?: ComposedQueryFixture[];
    categories?: Array<{ ID: string; Name: string; ParentID: string | null }>;
    sqlDialects?: Array<{ ID: string; PlatformKey: string }>;
}

function makeServerQuery(opts: QueryHarnessOptions): MJQueryEntityServer {
    const q = Object.create(MJQueryEntityServer.prototype) as MJQueryEntityServer;
    const dirtySet = new Set(opts.dirtyFields ?? []);
    const history: BaseEntityResult[] = [];
    const rlsFilters = opts.rlsFilters ?? [
        new RowLevelSecurityFilterInfo({
            ID: RLS_FILTER_ID,
            Name: 'TenantOnly',
            FilterText: 'OwnerUserID = {{UserID}}',
        }),
    ];
    const dialects = opts.sqlDialects ?? [
        { ID: TSQL_DIALECT_ID, PlatformKey: 'sqlserver' },
        { ID: PG_DIALECT_ID, PlatformKey: 'postgresql' },
    ];
    const storedSecMode =
        opts.storedSecurityMode ??
        (opts.securityMode === 'Definer' && dirtySet.has('SecurityMode') ? 'Invoker' : opts.securityMode);

    const runViewImpl = async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Query SQLs') {
            const filter = params.ExtraFilter ?? '';
            if (filter.includes('QueryID IN (')) {
                const rows = (opts.composedQueries ?? []).flatMap((cq) =>
                    (cq.DialectRows ?? []).map((dr) => ({ QueryID: cq.ID, SQLDialectID: dr.SQLDialectID, SQL: dr.SQL })),
                );
                return { Success: true, Results: rows };
            }
            return {
                Success: true,
                Results: (opts.dialectSQLs ?? []).map((d) => ({ SQLDialectID: d.SQLDialectID, SQL: d.SQL })),
            };
        }
        if (params.EntityName === 'MJ: Query Categories') {
            return { Success: true, Results: opts.categories ?? [] };
        }
        if (params.EntityName === 'MJ: SQL Dialects') {
            return { Success: true, Results: dialects };
        }
        if (params.EntityName === 'MJ: Queries' && (params.ExtraFilter ?? '').includes('LOWER(Name) IN')) {
            const filterLower = (params.ExtraFilter ?? '').toLowerCase();
            const matched = (opts.composedQueries ?? []).filter((cq) =>
                filterLower.includes(`'${cq.Name.toLowerCase()}'`),
            );
            return {
                Success: true,
                Results: matched.map((cq) => ({
                    ID: cq.ID,
                    Name: cq.Name,
                    CategoryID: cq.CategoryID ?? null,
                    SQL: cq.SQL,
                    SQLDialectID: cq.SQLDialectID ?? null,
                    ExternalDataSourceID: cq.ExternalDataSourceID ?? null,
                })),
            };
        }
        return {
            Success: true,
            Results: [
                {
                    ID: 'Q-SEC-1',
                    Status: opts.oldStatus ?? opts.status,
                    ApprovedByUserID: null,
                    ApprovedAt: null,
                    ApprovedFingerprint: null,
                    SQL: opts.sql ?? 'SELECT 1 AS X',
                    UsesTemplate: false,
                    ExternalDataSourceID: opts.externalDataSourceId ?? null,
                    SecurityMode: storedSecMode,
                },
            ],
        };
    };

    const provider = {
        ProviderType: ProviderType.Database,
        Authorizations: makeAuthMetadata(),
        Entities: opts.entities ?? [],
        RowLevelSecurityFilters: rlsFilters,
        RunView: vi.fn().mockImplementation(runViewImpl),
        RunViews: vi.fn().mockImplementation(async (views: RunViewParams[]) => Promise.all(views.map(runViewImpl))),
        GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;

    const own: Record<string, unknown> = {
        ID: 'Q-SEC-1',
        Name: 'OrgSummary',
        SQL: opts.sql ?? 'SELECT 1 AS X',
        SQLDialectID: opts.sqlDialectId ?? null,
        Status: opts.status,
        SecurityMode: opts.securityMode,
        UsesTemplate: false,
        ExternalDataSourceID: opts.externalDataSourceId ?? null,
        CacheValidationSQL: null,
        OwnerUserID: opts.user.ID,
        ApprovedByUserID: null,
        ApprovedAt: null,
        DefinitionFingerprint: null,
        ApprovedFingerprint: null,
        IsSaved: opts.isSaved,
        ContextCurrentUser: opts.user,
        ProviderToUse: provider,
        EntityInfo: { Name: 'MJ: Queries' },
        PrimaryKey: { ToString: () => `ID='Q-SEC-1'`, ToWhereClause: () => `ID='Q-SEC-1'` },
        ExtractionOverride: 'Skip',
        SkipEmbeddings: true,
        DeclaredParameters: { Items: [] },
        DeclaredFields: { Items: [] },
        DeclaredEntities: { Items: [] },
        ResultHistory: history,
    };
    for (const [key, val] of Object.entries(own)) {
        Object.defineProperty(q, key, { value: val, configurable: true, enumerable: true, writable: true });
    }

    Object.defineProperty(q, 'LatestResult', {
        get: () => (history.length > 0 ? history[history.length - 1] : null),
        configurable: true,
    });
    Object.defineProperty(q, 'FieldIsDirty', {
        value: (name: string) => dirtySet.has(name),
        configurable: true,
    });
    Object.defineProperty(q, 'Get', {
        value: (name: string) => (q as unknown as Record<string, unknown>)[name],
        configurable: true,
    });
    Object.defineProperty(q, 'Set', {
        value: (name: string, val: unknown) => {
            (q as unknown as Record<string, unknown>)[name] = val;
            dirtySet.add(name);
        },
        configurable: true,
    });
    Object.defineProperty(q, 'GetFieldByName', {
        value: (name: string) => ({
            Name: name,
            Dirty: dirtySet.has(name),
            OldValue: name === 'Status' ? (opts.oldStatus ?? opts.status) : undefined,
            Value: (q as unknown as Record<string, unknown>)[name],
        }),
        configurable: true,
    });
    Object.defineProperty(q, 'RegisterResultHistoryEntry', {
        value: (entry: BaseEntityResult) => {
            history.push(entry);
        },
        configurable: true,
    });
    Object.defineProperty(q, 'capturePostCommitToken', {
        value: () => null,
        configurable: true,
    });
    Object.defineProperty(q, 'stampFingerprintsAsync', {
        value: vi.fn().mockResolvedValue(undefined),
        configurable: true,
    });
    Object.defineProperty(q, 'loadDefinitionRowsAsync', {
        value: vi.fn().mockResolvedValue({ SQLs: [], Parameters: [] }),
        configurable: true,
    });
    Object.defineProperty(q, 'PrepareDeclaredChildrenAsync', {
        value: vi.fn().mockResolvedValue({ ParameterNames: new Set(), FieldNames: new Set(), EntityKeys: new Set() }),
        configurable: true,
    });

    return q;
}

describe('MJQueryEntityServer SecurityMode governance', () => {
    it('refuses creating a new query with SecurityMode = Definer for a user without Queries: Approve', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const query = makeServerQuery({
            isSaved: false,
            status: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['SecurityMode'],
            user: regularUser,
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            const saved = await query.Save();
            expect(saved).toBe(false);
            expect(query.LatestResult?.Message).toContain(QUERY_DEFINER_SECURITY_MODE_REFUSAL);
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('refuses switching an existing query to SecurityMode = Definer without Queries: Approve', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const query = makeServerQuery({
            isSaved: true,
            status: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['SecurityMode'],
            user: regularUser,
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            const saved = await query.Save();
            expect(saved).toBe(false);
            expect(query.LatestResult?.Message).toContain(QUERY_DEFINER_SECURITY_MODE_REFUSAL);
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('allows setting SecurityMode = Definer for a user holding Queries: Approve', async () => {
        const approver = makeUser('u-approver', APPROVE_ROLE_ID);
        const query = makeServerQuery({
            isSaved: false,
            status: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['SecurityMode'],
            user: approver,
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            const saved = await query.Save();
            expect(query.LatestResult?.Message ?? '').toBe('');
            expect(saved).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });

    it('allows downgrading an Approved Definer query back to Invoker by a non-approver and returns Status to Pending', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const query = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Approved',
            securityMode: 'Invoker',
            dirtyFields: ['SecurityMode'],
            user: regularUser,
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            const saved = await query.Save();
            expect(query.LatestResult?.Message ?? '').toBe('');
            expect(saved).toBe(true);
            expect(query.Status).toBe('Pending');
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });

    it('normalizes lowercase "definer" and still refuses non-approvers', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const query = makeServerQuery({
            isSaved: false,
            status: 'Pending',
            securityMode: 'definer' as unknown as MJQueryEntity['SecurityMode'],
            dirtyFields: ['SecurityMode'],
            user: regularUser,
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            const saved = await query.Save();
            expect(saved).toBe(false);
            expect(query.SecurityMode).toBe('Definer');
            expect(query.LatestResult?.Message).toContain(QUERY_DEFINER_SECURITY_MODE_REFUSAL);
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('refuses non-approver child writes (QuerySQL / QueryParameter / QueryPermission) on a Definer query', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const approver = makeUser('u-approver', APPROVE_ROLE_ID);
        const provider = {
            ProviderType: ProviderType.Database,
            Authorizations: makeAuthMetadata(),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ Status: 'Approved', ApprovedFingerprint: 'fp-1', SecurityMode: 'Definer' }],
            }),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        const denied = await RecordParentFingerprintsBeforeChildEditAsync(
            ['Q-DEF-1'],
            provider as unknown as Parameters<typeof RecordParentFingerprintsBeforeChildEditAsync>[1],
            regularUser,
        );
        expect(MustRefuseChildEdit(denied)).toBe(true);
        expect(QueryChildEditRefusal(denied).message).toBe(QUERY_DEFINER_CHILD_WRITE_REFUSAL);

        const allowed = await RecordParentFingerprintsBeforeChildEditAsync(
            ['Q-DEF-1'],
            provider as unknown as Parameters<typeof RecordParentFingerprintsBeforeChildEditAsync>[1],
            approver,
        );
        expect(MustRefuseChildEdit(allowed)).toBe(false);

        // Verify MJQueryPermissionEntityServer enforces the same refusal on Save()
        const perm = Object.create(MJQueryPermissionEntityServer.prototype) as MJQueryPermissionEntityServer;
        const history: BaseEntityResult[] = [];
        for (const [k, v] of Object.entries({
            ID: 'QP-1',
            QueryID: 'Q-DEF-1',
            RoleID: REGULAR_ROLE_ID,
            IsSaved: false,
            ContextCurrentUser: regularUser,
            ProviderToUse: provider,
        })) {
            Object.defineProperty(perm, k, { value: v, configurable: true, writable: true });
        }
        Object.defineProperty(perm, 'RegisterResultHistoryEntry', { value: (r: BaseEntityResult) => history.push(r), configurable: true });
        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await perm.Save()).toBe(false);
            expect(history[0]?.Message).toContain(QUERY_DEFINER_CHILD_WRITE_REFUSAL);
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('fails closed when ContextCurrentUser is omitted on Definer child edit and when stored row is unreadable on MJQueryPermissionEntityServer.Delete', async () => {
        const provider = {
            ProviderType: ProviderType.Database,
            Authorizations: makeAuthMetadata(),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ Status: 'Approved', ApprovedFingerprint: 'fp-1', SecurityMode: 'Definer' }],
            }),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;

        // Omitting fallbackUser on a Definer query must refuse even when SystemUser is loaded in UserCache
        const systemUser = makeUser('u-sys', APPROVE_ROLE_ID, 'Owner');
        const sysSpy = vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        try {
            const missingUserResult = await RecordParentFingerprintsBeforeChildEditAsync(
                ['Q-DEF-1'],
                provider as unknown as Parameters<typeof RecordParentFingerprintsBeforeChildEditAsync>[1],
                undefined,
            );
            expect(MustRefuseChildEdit(missingUserResult)).toBe(true);
            expect(QueryChildEditRefusal(missingUserResult).message).toBe(QUERY_DEFINER_CHILD_WRITE_REFUSAL);
        } finally {
            sysSpy.mockRestore();
        }

        // MJQueryPermissionEntityServer.Delete() fails closed when stored row cannot be read
        const approver = makeUser('u-approver', APPROVE_ROLE_ID);
        const failReadProvider = {
            ProviderType: ProviderType.Database,
            Authorizations: makeAuthMetadata(),
            RunView: vi.fn().mockResolvedValue({ Success: false, Results: [], ErrorMessage: 'db error' }),
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;
        const perm = Object.create(MJQueryPermissionEntityServer.prototype) as MJQueryPermissionEntityServer;
        const history: BaseEntityResult[] = [];
        for (const [k, v] of Object.entries({
            ID: 'QP-DEL-1',
            QueryID: 'Q-DEF-1',
            RoleID: REGULAR_ROLE_ID,
            IsSaved: true,
            ContextCurrentUser: approver,
            ProviderToUse: failReadProvider,
            RunViewProviderToUse: failReadProvider,
        })) {
            Object.defineProperty(perm, k, { value: v, configurable: true, writable: true });
        }
        Object.defineProperty(perm, 'RegisterResultHistoryEntry', { value: (r: BaseEntityResult) => history.push(r), configurable: true });
        const superDelete = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        try {
            expect(await perm.Delete()).toBe(false);
            expect(superDelete).not.toHaveBeenCalled();
        } finally {
            superDelete.mockRestore();
        }
    });

    it('FinalizeApprovedPermissionsFingerprintAsync requires Queries: Approve, reloads fresh state, stamps both fingerprints, and throws on save failure', async () => {
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const approver = makeUser('u-approver', APPROVE_ROLE_ID);

        const unauthQuery = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            securityMode: 'Definer',
            user: regularUser,
        });
        await expect(unauthQuery.FinalizeApprovedPermissionsFingerprintAsync()).rejects.toThrow('Queries: Approve');

        const authQuery = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            securityMode: 'Definer',
            user: approver,
        });
        const loadSpy = vi.fn().mockResolvedValue(true);
        Object.defineProperty(authQuery, 'Load', { value: loadSpy, configurable: true });
        Object.defineProperty(authQuery, 'Dirty', { get: () => true, configurable: true });
        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            await authQuery.FinalizeApprovedPermissionsFingerprintAsync();
            expect(loadSpy).toHaveBeenCalledWith('Q-SEC-1');
            expect(superSave).toHaveBeenCalledOnce();
            expect(authQuery.ApprovedFingerprint).toBeTruthy();
            expect(authQuery.DefinitionFingerprint).toBe(authQuery.ApprovedFingerprint);

            // Fails loudly (never swallows) if super.Save() returns false
            superSave.mockResolvedValueOnce(false);
            await expect(authQuery.FinalizeApprovedPermissionsFingerprintAsync()).rejects.toThrow('ApprovedFingerprint');
        } finally {
            superSave.mockRestore();
        }
    });

    it('MJQueryPermissionEntityServer restamps Definer parent fingerprint on save, move, and delete, and enforces old-parent Definer guard on move', async () => {
        const approver = makeUser('u-approver', APPROVE_ROLE_ID);
        const regularUser = makeUser('u-regular', REGULAR_ROLE_ID);
        const definerParentA = 'Q-DEF-PARENT-A';
        const definerParentB = 'Q-DEF-PARENT-B';
        const invokerParentC = 'Q-INV-PARENT-C';
        const restampedQueryIDs: string[] = [];

        const parentSecurityModes: Record<string, 'Definer' | 'Invoker'> = {
            [definerParentA]: 'Definer',
            [definerParentB]: 'Definer',
            [invokerParentC]: 'Invoker',
        };
        let storedPermissionRow: { QueryID: string; RoleID: string } = { QueryID: definerParentA, RoleID: REGULAR_ROLE_ID };

        const makeDbProvider = (): DatabaseProviderBase => {
            const p = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & Record<string, unknown>;
            Object.defineProperty(p, 'ProviderType', { value: ProviderType.Database, configurable: true });
            Object.defineProperty(p, 'Authorizations', { value: makeAuthMetadata(), configurable: true });
            p.RunView = vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Query Permissions') {
                    return { Success: true, Results: [storedPermissionRow] };
                }
                const match = /ID='([^']+)'/.exec(params.ExtraFilter ?? '');
                const qid = match?.[1] ?? definerParentA;
                return {
                    Success: true,
                    Results: [{ Status: 'Approved', ApprovedFingerprint: 'fp-existing', SecurityMode: parentSecurityModes[qid] ?? 'Invoker' }],
                };
            });
            p.GetEntityObject = vi.fn().mockImplementation(async () => {
                const parentStub = {
                    ID: '',
                    SecurityMode: 'Invoker' as 'Definer' | 'Invoker',
                    Load: async (id: string) => {
                        parentStub.ID = id;
                        parentStub.SecurityMode = parentSecurityModes[id] ?? 'Invoker';
                        return true;
                    },
                    RestampDefinitionFingerprintAsync: async () => {
                        restampedQueryIDs.push(parentStub.ID);
                    },
                };
                return parentStub;
            });
            return p;
        };

        const makePermEntity = (opts: { id: string; queryId: string; roleId: string; isSaved: boolean; user: UserInfo; provider: DatabaseProviderBase }) => {
            const perm = Object.create(MJQueryPermissionEntityServer.prototype) as MJQueryPermissionEntityServer;
            const history: BaseEntityResult[] = [];
            for (const [k, v] of Object.entries({
                ID: opts.id,
                QueryID: opts.queryId,
                RoleID: opts.roleId,
                IsSaved: opts.isSaved,
                ContextCurrentUser: opts.user,
                ProviderToUse: opts.provider,
                RunViewProviderToUse: opts.provider,
            })) {
                Object.defineProperty(perm, k, { value: v, configurable: true, writable: true });
            }
            Object.defineProperty(perm, 'RegisterResultHistoryEntry', { value: (r: BaseEntityResult) => history.push(r), configurable: true });
            return { perm, history };
        };

        const dbProvider = makeDbProvider();
        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const superDelete = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        try {
            // 1. Insert on Definer parent -> restamps Definer parent
            const insert = makePermEntity({ id: 'QP-INS', queryId: definerParentA, roleId: REGULAR_ROLE_ID, isSaved: false, user: approver, provider: dbProvider });
            expect(await insert.perm.Save()).toBe(true);
            expect(restampedQueryIDs).toEqual([definerParentA]);

            // 2. Old-parent guard on move: non-approver moving a permission OUT of Definer parent A to Invoker parent C is refused
            restampedQueryIDs.length = 0;
            storedPermissionRow = { QueryID: definerParentA, RoleID: REGULAR_ROLE_ID };
            const badMove = makePermEntity({ id: 'QP-MOVE-BAD', queryId: invokerParentC, roleId: REGULAR_ROLE_ID, isSaved: true, user: regularUser, provider: dbProvider });
            expect(await badMove.perm.Save()).toBe(false);
            expect(badMove.history[0]?.Message).toContain(QUERY_DEFINER_CHILD_WRITE_REFUSAL);
            expect(restampedQueryIDs).toEqual([]);

            // 3. Approver moving a permission from Definer parent A to Definer parent B restamps BOTH parents
            restampedQueryIDs.length = 0;
            storedPermissionRow = { QueryID: definerParentA, RoleID: REGULAR_ROLE_ID };
            const okMove = makePermEntity({ id: 'QP-MOVE-OK', queryId: definerParentB, roleId: REGULAR_ROLE_ID, isSaved: true, user: approver, provider: dbProvider });
            expect(await okMove.perm.Save()).toBe(true);
            expect(restampedQueryIDs).toEqual([definerParentA, definerParentB]);

            // 4. Delete on Definer parent -> restamps Definer parent
            restampedQueryIDs.length = 0;
            storedPermissionRow = { QueryID: definerParentB, RoleID: REGULAR_ROLE_ID };
            const del = makePermEntity({ id: 'QP-DEL', queryId: definerParentB, roleId: REGULAR_ROLE_ID, isSaved: true, user: approver, provider: dbProvider });
            expect(await del.perm.Delete()).toBe(true);
            expect(restampedQueryIDs).toEqual([definerParentB]);
        } finally {
            superSave.mockRestore();
            superDelete.mockRestore();
        }
    });
});

describe('MJQueryEntityServer Definer approval full-read gate', () => {
    afterEach(() => {
        ClearAllDataHooks();
        vi.restoreAllMocks();
    });

    const publicEntity = () =>
        makeEntityInfo({
            id: 'E1111111-1111-1111-1111-111111111111',
            name: 'Public Reports',
            baseTable: 'PublicReport',
            baseView: 'vwPublicReports',
            permissions: [{ RoleID: APPROVE_ROLE_ID, CanRead: true, ReadRLSFilterID: null }],
        });

    const secretEntity = () =>
        makeEntityInfo({
            id: 'E2222222-2222-2222-2222-222222222222',
            name: 'Payroll Records',
            baseTable: 'PayrollRecord',
            baseView: 'vwPayrollRecords',
            permissions: [{ RoleID: REGULAR_ROLE_ID, CanRead: true, ReadRLSFilterID: null }],
        });

    const rlsScopedEntity = () =>
        makeEntityInfo({
            id: 'E3333333-3333-3333-3333-333333333333',
            name: 'Customer Invoices',
            baseTable: 'CustomerInvoice',
            baseView: 'vwCustomerInvoices',
            permissions: [
                { RoleID: APPROVE_ROLE_ID, CanRead: true, ReadRLSFilterID: RLS_FILTER_ID },
                { RoleID: FULL_READ_ROLE_ID, CanRead: true, ReadRLSFilterID: null },
                { RoleID: REGULAR_ROLE_ID, CanRead: false, ReadRLSFilterID: null },
            ],
        });

    it('refuses a Developer-role approver lacking Read permission on a referenced entity when approving a Definer query', async () => {
        const devApprover = makeUser('u-dev-no-read', APPROVE_ROLE_ID);
        const query = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['Status'],
            user: devApprover,
            sql: 'SELECT ID FROM __mj.vwPayrollRecords',
            entities: [publicEntity(), secretEntity()],
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await query.Save()).toBe(false);
            expect(query.LatestResult?.Message).toContain('Payroll Records');
            expect(query.LatestResult?.Message).toContain('Read permission');
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('refuses a row-filtered reader (CanRead with ReadRLSFilterID) approving a Definer query, and allows an unfiltered full reader', async () => {
        // 1. Developer with CanRead + ReadRLSFilterID (plus a non-granting role without filter) -> REFUSED
        const filteredDev = makeUser('u-dev-rls', [APPROVE_ROLE_ID, REGULAR_ROLE_ID]);
        const refusedQuery = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['Status'],
            user: filteredDev,
            sql: 'SELECT ID FROM __mj.vwCustomerInvoices',
            entities: [rlsScopedEntity()],
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await refusedQuery.Save()).toBe(false);
            expect(refusedQuery.LatestResult?.Message).toContain('Customer Invoices');
            expect(refusedQuery.LatestResult?.Message).toContain('row-level security filter');
            expect(superSave).not.toHaveBeenCalled();

            // 2. Developer who ALSO holds FULL_READ_ROLE_ID (CanRead=true, ReadRLSFilterID=null) -> ALLOWED
            const fullReaderDev = makeUser('u-dev-full', [APPROVE_ROLE_ID, FULL_READ_ROLE_ID]);
            const allowedQuery = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: fullReaderDev,
                sql: 'SELECT ID FROM __mj.vwCustomerInvoices',
                entities: [rlsScopedEntity()],
            });
            expect(await allowedQuery.Save()).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();

            // 3. Same unfiltered role but constrained by an API-key Read row filter -> REFUSED
            superSave.mockClear();
            const apiKeyFilteredDev = makeUser('u-dev-apikey-rls', [APPROVE_ROLE_ID, FULL_READ_ROLE_ID]);
            apiKeyFilteredDev.APIKeyRowFilters = [
                {
                    EntityID: 'E3333333-3333-3333-3333-333333333333',
                    PermissionType: EntityPermissionType.Read,
                    FilterID: RLS_FILTER_ID,
                },
            ] as unknown as UserInfo['APIKeyRowFilters'];
            const apiKeyQuery = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: apiKeyFilteredDev,
                sql: 'SELECT ID FROM __mj.vwCustomerInvoices',
                entities: [rlsScopedEntity()],
            });
            expect(await apiKeyQuery.Save()).toBe(false);
            expect(apiKeyQuery.LatestResult?.Message).toContain('Customer Invoices');
            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('allows a Developer-role approver with unfiltered CanRead on every referenced entity to approve a Definer query', async () => {
        const devApprover = makeUser('u-dev-ok', APPROVE_ROLE_ID);
        const query = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['Status'],
            user: devApprover,
            sql: 'SELECT ID FROM __mj.vwPublicReports',
            entities: [publicEntity(), secretEntity()],
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await query.Save()).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });

    it('allows an Owner user to approve a Definer query over unreadable, RLS-filtered, PostRunView-protected, or unmapped SQL relations', async () => {
        RegisterPostRunViewProtectedEntity('MJ: Graph Concepts');
        const owner = makeUser('u-owner', REGULAR_ROLE_ID, 'Owner');
        const graphEntity = makeEntityInfo({
            id: 'E4444444-4444-4444-4444-444444444444',
            name: 'MJ: Graph Concepts',
            baseTable: 'GraphConcept',
            baseView: 'vwGraphConcepts',
            permissions: [],
        });
        const query = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Pending',
            securityMode: 'Definer',
            dirtyFields: ['Status'],
            user: owner,
            sql: 'SELECT p.ID FROM __mj.vwPayrollRecords p INNER JOIN __mj.vwGraphConcepts g ON g.ID = p.ID INNER JOIN dbo.vwCustomHelper h ON h.ID = p.ID',
            entities: [secretEntity(), graphEntity],
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await query.Save()).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });

    it('resolves composed queries recursively and refuses Definer approval when a composed sub-query touches an unreadable, RLS-filtered, or unresolvable target', async () => {
        const devApprover = makeUser('u-dev-comp', APPROVE_ROLE_ID);
        const catID = 'C1111111-1111-1111-1111-111111111111';
        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            // 1. Composed sub-query reads Payroll Records (no Read) -> REFUSED
            const badComposed = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT s.ID FROM {{ query:"Analytics/SubPayroll" }} AS s',
                entities: [publicEntity(), secretEntity()],
                categories: [{ ID: catID, Name: 'Analytics', ParentID: null }],
                composedQueries: [
                    {
                        ID: 'Q-SUB-PAYROLL',
                        Name: 'SubPayroll',
                        CategoryID: catID,
                        SQL: 'SELECT ID FROM __mj.vwPayrollRecords',
                    },
                ],
            });
            expect(await badComposed.Save()).toBe(false);
            expect(badComposed.LatestResult?.Message).toContain('Payroll Records');
            expect(superSave).not.toHaveBeenCalled();

            // 2. Composed sub-query reads Customer Invoices (RLS-filtered) -> REFUSED
            const rlsComposed = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT s.ID FROM {{ query:"Analytics/SubInvoices" }} AS s',
                entities: [publicEntity(), rlsScopedEntity()],
                categories: [{ ID: catID, Name: 'Analytics', ParentID: null }],
                composedQueries: [
                    {
                        ID: 'Q-SUB-INV',
                        Name: 'SubInvoices',
                        CategoryID: catID,
                        SQL: 'SELECT ID FROM __mj.vwCustomerInvoices',
                    },
                ],
            });
            expect(await rlsComposed.Save()).toBe(false);
            expect(rlsComposed.LatestResult?.Message).toContain('Customer Invoices');
            expect(superSave).not.toHaveBeenCalled();

            // 3. Unresolvable composed query -> REFUSED (fail closed)
            const missingComposed = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT s.ID FROM {{ query:"Analytics/DoesNotExist" }} AS s',
                entities: [publicEntity()],
                categories: [{ ID: catID, Name: 'Analytics', ParentID: null }],
                composedQueries: [],
            });
            expect(await missingComposed.Save()).toBe(false);
            expect(missingComposed.LatestResult?.Message).toContain('DoesNotExist');
            expect(superSave).not.toHaveBeenCalled();

            // 4. Composed sub-query reads only Public Reports (full read) -> ALLOWED
            const okComposed = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT s.ID FROM {{ query:"Analytics/SubPublic" }} AS s',
                entities: [publicEntity()],
                categories: [{ ID: catID, Name: 'Analytics', ParentID: null }],
                composedQueries: [
                    {
                        ID: 'Q-SUB-PUB',
                        Name: 'SubPublic',
                        CategoryID: catID,
                        SQL: 'SELECT ID FROM __mj.vwPublicReports',
                    },
                ],
            });
            expect(await okComposed.Save()).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });

    it('fails closed for non-Owner approvers on unrecognized relations, dialect SQL rows reading restricted entities, template branches, FLS denials, and PostRunView-protected entities', async () => {
        const devApprover = makeUser('u-dev-edge', APPROVE_ROLE_ID);
        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            // 1. Unrecognized table/view -> REFUSED
            const unmapped = makeServerQuery({
                isSaved: false,
                status: 'Approved',
                securityMode: 'Definer',
                dirtyFields: ['Status', 'SecurityMode'],
                user: devApprover,
                sql: 'SELECT ID FROM dbo.vwUnmappedInternalHelper',
                entities: [publicEntity()],
            });
            expect(await unmapped.Save()).toBe(false);
            expect(unmapped.LatestResult?.Message).toContain('vwUnmappedInternalHelper');

            // 2. Base SQL reads Public Reports, but PG dialect row in MJ: Query SQLs reads Payroll Records -> REFUSED
            const badDialect = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwPublicReports',
                entities: [publicEntity(), secretEntity()],
                dialectSQLs: [{ SQLDialectID: PG_DIALECT_ID, SQL: 'SELECT "ID" FROM __mj."vwPayrollRecords"' }],
            });
            expect(await badDialect.Save()).toBe(false);
            expect(badDialect.LatestResult?.Message).toContain('Payroll Records');

            // 3. Restricted entity hidden in a conditional template branch -> REFUSED
            const hiddenBranch = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwPublicReports {% if IncludeSecret %} UNION ALL SELECT ID FROM __mj.vwPayrollRecords {% endif %}',
                entities: [publicEntity(), secretEntity()],
            });
            expect(await hiddenBranch.Save()).toBe(false);
            expect(hiddenBranch.LatestResult?.Message).toContain('Payroll Records');

            // 4. Switching Invoker -> Definer on an already-Approved query over Payroll Records -> REFUSED
            const switchMode = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Approved',
                securityMode: 'Definer',
                storedSecurityMode: 'Invoker',
                dirtyFields: ['SecurityMode'],
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwPayrollRecords',
                entities: [secretEntity()],
            });
            expect(await switchMode.Save()).toBe(false);
            expect(switchMode.LatestResult?.Message).toContain('Payroll Records');

            // 5. Field-Level Security denial on entity -> REFUSED
            const flsEntity = makeEntityInfo({
                id: 'E5555555-5555-5555-5555-555555555555',
                name: 'Employee Compensation',
                baseTable: 'EmployeeComp',
                baseView: 'vwEmployeeComp',
                permissions: [{ RoleID: APPROVE_ROLE_ID, CanRead: true, ReadRLSFilterID: null }],
                deniedFields: [{ fieldName: 'SecretValue', roleId: APPROVE_ROLE_ID }],
            });
            const flsQuery = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwEmployeeComp',
                entities: [flsEntity],
            });
            expect(await flsQuery.Save()).toBe(false);
            expect(flsQuery.LatestResult?.Message).toContain('Employee Compensation');

            // 6. PostRunView-protected entity -> REFUSED for non-Owner Developer
            RegisterPostRunViewProtectedEntity('MJ: Graph Concepts');
            const graphEntity = makeEntityInfo({
                id: 'E4444444-4444-4444-4444-444444444444',
                name: 'MJ: Graph Concepts',
                baseTable: 'GraphConcept',
                baseView: 'vwGraphConcepts',
                permissions: [{ RoleID: APPROVE_ROLE_ID, CanRead: true, ReadRLSFilterID: null }],
            });
            const protectedQuery = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                oldStatus: 'Pending',
                securityMode: 'Definer',
                dirtyFields: ['Status'],
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwGraphConcepts',
                entities: [graphEntity],
            });
            expect(await protectedQuery.Save()).toBe(false);
            expect(protectedQuery.LatestResult?.Message).toContain('MJ: Graph Concepts');

            // 7. FinalizeApprovedPermissionsFingerprintAsync enforces the same check
            const finalizeBlocked = makeServerQuery({
                isSaved: true,
                status: 'Approved',
                securityMode: 'Definer',
                user: devApprover,
                sql: 'SELECT ID FROM __mj.vwPayrollRecords',
                entities: [secretEntity()],
            });
            Object.defineProperty(finalizeBlocked, 'Load', { value: vi.fn().mockResolvedValue(true), configurable: true });
            await expect(finalizeBlocked.FinalizeApprovedPermissionsFingerprintAsync()).rejects.toThrow('Payroll Records');

            expect(superSave).not.toHaveBeenCalled();
        } finally {
            superSave.mockRestore();
        }
    });

    it('does not block approving an Invoker query when the approver lacks Read on its entities', async () => {
        const devApprover = makeUser('u-dev-invoker', APPROVE_ROLE_ID);
        const invokerQuery = makeServerQuery({
            isSaved: true,
            status: 'Approved',
            oldStatus: 'Pending',
            securityMode: 'Invoker',
            dirtyFields: ['Status'],
            user: devApprover,
            sql: 'SELECT ID FROM __mj.vwPayrollRecords',
            entities: [secretEntity()],
        });

        const superSave = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        try {
            expect(await invokerQuery.Save()).toBe(true);
            expect(superSave).toHaveBeenCalledOnce();
        } finally {
            superSave.mockRestore();
        }
    });
});
