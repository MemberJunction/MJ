import { describe, it, expect, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    BaseEntityResult,
    DatabaseProviderBase,
    ProviderType,
    UserInfo,
    type IMetadataProvider,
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
const AUTH_ID = 'A1111111-1111-1111-1111-111111111111';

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

function makeUser(id: string, roleId: string, type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: roleId, Role: `Role-${roleId}` }],
    });
}

interface QueryHarnessOptions {
    isSaved: boolean;
    status: MJQueryEntity['Status'];
    oldStatus?: MJQueryEntity['Status'];
    securityMode: MJQueryEntity['SecurityMode'];
    dirtyFields?: string[];
    user: UserInfo;
    sql?: string;
}

function makeServerQuery(opts: QueryHarnessOptions): MJQueryEntityServer {
    const q = Object.create(MJQueryEntityServer.prototype) as MJQueryEntityServer;
    const dirtySet = new Set(opts.dirtyFields ?? []);
    const history: BaseEntityResult[] = [];
    const provider = {
        ProviderType: ProviderType.Database,
        Authorizations: makeAuthMetadata(),
        RunView: vi.fn().mockResolvedValue({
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
                    ExternalDataSourceID: null,
                    SecurityMode: opts.securityMode === 'Definer' && dirtySet.has('SecurityMode') ? 'Invoker' : opts.securityMode,
                },
            ],
        }),
        GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;

    const own: Record<string, unknown> = {
        ID: 'Q-SEC-1',
        Name: 'OrgSummary',
        SQL: opts.sql ?? 'SELECT 1 AS X',
        Status: opts.status,
        SecurityMode: opts.securityMode,
        UsesTemplate: false,
        ExternalDataSourceID: null,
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
