/**
 * `CreateQueryExtended` / `UpdateQueryExtended`: a query-permission row that is not saved or not
 * deleted fails the mutation with the entity's own reason, instead of reporting success. Replacing a
 * query's permissions needs Create and Delete on `MJ: Query Permissions`, checked before anything is
 * written, and the stored rows are loaded and deleted as the caller.
 *
 * The provider is a stub; permission rows are stubs whose Save / Delete report failure on demand.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RunViewParams, UserInfo } from '@memberjunction/core';
import { QUERY_PERMISSIONS_REFUSAL } from '@memberjunction/core-entities';

vi.mock('type-graphql', () => {
    const decoratorFactory = (..._args: unknown[]) => (..._decorated: unknown[]) => undefined;
    const exportNames = ['Arg', 'Ctx', 'Field', 'InputType', 'Mutation', 'ObjectType', 'Resolver', 'PubSub', 'Int', 'Float'];
    return { ...Object.fromEntries(exportNames.map((name) => [name, decoratorFactory])), registerEnumType: () => undefined };
});
vi.mock('@memberjunction/core-entities-server', () => ({ MJQueryEntityServer: class {} }));
vi.mock('../generic/DeleteOptionsInput.js', () => ({ DeleteOptionsInput: class {} }));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, AssertClientInputWritableForUser: () => undefined, LogStatus: () => undefined, LogError: () => undefined };
});
vi.mock('../generated/generated.js', () => ({
    MJQuery_: class {}, MJQueryField_: class {}, MJQueryParameter_: class {}, MJQueryEntity_: class {}, MJQueryPermission_: class {},
    MJQueryResolver: class {
        protected async CheckAPIKeyScopeAuthorization(): Promise<void> { /* authorized */ }
        protected async AfterCreate(): Promise<void> { /* no event */ }
        protected ListenForEntityMessages(): void { /* no pub/sub */ }
        protected async MapFieldNamesToCodeNames(_entityName: string, values: Record<string, unknown>) { return values; }
    },
}));

import { MJQueryResolverExtended, CreateQuerySystemUserInput, UpdateQuerySystemUserInput } from '../resolvers/QuerySystemUserResolver.js';
import type { AppContext } from '../types.js';

const QUERY_ID = 'Q0000000-0000-0000-0000-000000000001';
const ROLE = 'R0000000-0000-0000-0000-000000000001';
const REFUSED = 'The INSERT statement conflicted with the FOREIGN KEY constraint "FK_QueryPermission_Role".';

/** A query or permission row as the stub provider hands out. */
class StubRecord {
    public ID = '';
    public Name = 'Revenue';
    public CategoryID: string | null = null;
    public QueryID = '';
    public RoleID = '';
    public Status: string = 'Pending';
    public SecurityMode: string = 'Invoker';
    public DefinitionFingerprint: string | null = null;
    public ApprovedFingerprint: string | null = null;
    public EntityInfo = {};
    public LatestResult: { Message: string; CompleteMessage: string } | null = null;
    public QueryFields = [];
    public QueryParameters = [];
    public QueryEntities = [];
    public QueryPermissions = [];
    constructor(private readonly entityName: string) {}
    SetMany(values: Record<string, unknown>): void {
        if (typeof values.Status === 'string') this.Status = values.Status;
        if (typeof values.SecurityMode === 'string') this.SecurityMode = values.SecurityMode;
    }
    async Load(id: string): Promise<boolean> {
        this.ID = id;
        if (this.entityName === 'MJ: Queries' && loadedQueryState) {
            this.Status = loadedQueryState.Status;
            this.SecurityMode = loadedQueryState.SecurityMode;
            this.DefinitionFingerprint = loadedQueryState.DefinitionFingerprint;
            this.ApprovedFingerprint = loadedQueryState.ApprovedFingerprint;
        }
        return true;
    }
    async Save(): Promise<boolean> {
        if (this.entityName === 'MJ: Queries' && failQuerySave) {
            this.LatestResult = { Message: 'Query save failed', CompleteMessage: 'Query save failed' };
            return false;
        }
        if (this.entityName === 'MJ: Query Permissions' && failPermissionSave) {
            this.LatestResult = { Message: REFUSED, CompleteMessage: REFUSED };
            return false;
        }
        if (!this.ID) this.ID = QUERY_ID;
        if (this.entityName === 'MJ: Queries' && postSaveQueryState) {
            this.Status = postSaveQueryState.Status;
            this.SecurityMode = postSaveQueryState.SecurityMode;
            this.DefinitionFingerprint = postSaveQueryState.DefinitionFingerprint;
            this.ApprovedFingerprint = postSaveQueryState.ApprovedFingerprint;
        }
        permissionWrites.push(`${this.entityName}:save`);
        txLog.push(`${this.entityName}:save`);
        return true;
    }
    async FinalizeApprovedPermissionsFingerprintAsync(): Promise<void> {
        finalizeFingerprintCalls++;
        txLog.push('finalizeFingerprint');
        if (failFinalizeFingerprint) {
            throw new Error('fingerprint finalize failed');
        }
    }
    GetAll(): Record<string, unknown> { return { ID: this.ID, Name: this.Name }; }
}

let failQuerySave: boolean;
let failPermissionSave: boolean;
let failFinalizeFingerprint: boolean;
let finalizeFingerprintCalls: number;
let txLog: string[];
let loadedQueryState: { Status: string; SecurityMode: string; DefinitionFingerprint: string | null; ApprovedFingerprint: string | null } | null;
let postSaveQueryState: { Status: string; SecurityMode: string; DefinitionFingerprint: string | null; ApprovedFingerprint: string | null } | null;
let permissionWrites: string[];
/** The caller's Create and Delete on `MJ: Query Permissions`. */
let permissionGrants: { CanCreate: boolean; CanDelete: boolean };
/** The stored permission rows a load of `MJ: Query Permissions` returns. */
let storedPermissions: Array<ReturnType<typeof storedPermission>>;
/** The user each load of `MJ: Query Permissions` ran as. */
let permissionLoadUsers: Array<UserInfo | undefined>;
/** Whether a load of `MJ: Query Permissions` fails. */
let permissionReadFails: boolean;

const provider = {
    async GetEntityObject(entityName: string): Promise<StubRecord> { return new StubRecord(entityName); },
    EntityByName(_name: string) {
        return { GetUserPermisions: () => permissionGrants };
    },
    async RunView(params: RunViewParams, contextUser?: UserInfo) {
        const results = params.EntityName === 'MJ: Query Permissions' ? storedPermissions : [];
        if (params.EntityName === 'MJ: Query Permissions') permissionLoadUsers.push(contextUser);
        if (params.EntityName === 'MJ: Query Permissions' && permissionReadFails) {
            return { Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: 'connection lost', UserViewRunID: '' };
        }
        return { Success: true, Results: results, RowCount: results.length, TotalRowCount: results.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    },
    async RunViews(params: RunViewParams[]) {
        return params.map(() => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }));
    },
    async BeginTransaction() { txLog.push('beginTx'); return; },
    async CommitTransaction() { txLog.push('commitTx'); return; },
    async RollbackTransaction() { txLog.push('rollbackTx'); return; },
};

const context = {
    providers: [{ provider, type: 'Read-Write' }],
    userPayload: { userRecord: { ID: 'user-1', Email: 'u@example.com', UserRoles: [] } },
} as unknown as AppContext;
const pubSub = { publish: async () => undefined } as unknown as Parameters<MJQueryResolverExtended['CreateQueryExtended']>[2];

/** A stored permission row; its Delete fails with the entity's reason when `deletes` is false. */
function storedPermission(deletes: boolean) {
    return {
        RoleID: ROLE,
        LatestResult: { Message: 'Delete refused by row-level security', CompleteMessage: 'Delete refused by row-level security' },
        Delete: async () => { if (deletes) permissionWrites.push('MJ: Query Permissions:delete'); return deletes; },
    };
}

beforeEach(() => {
    failQuerySave = false;
    failPermissionSave = false;
    failFinalizeFingerprint = false;
    finalizeFingerprintCalls = 0;
    txLog = [];
    loadedQueryState = null;
    postSaveQueryState = null;
    permissionWrites = [];
    permissionGrants = { CanCreate: true, CanDelete: true };
    storedPermissions = [];
    permissionLoadUsers = [];
    permissionReadFails = false;
    vi.restoreAllMocks();
});

describe('query permission writes report their failures', () => {
    it('a create whose permission row is not saved fails, naming the query, the role and the reason', async () => {
        failPermissionSave = true;
        const input = Object.assign(new CreateQuerySystemUserInput(), { Name: 'Revenue', SQL: 'SELECT 1 AS One', Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().CreateQueryExtended(input, context, pubSub);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(`Query 'Revenue' (ID ${QUERY_ID}) was created, but its permissions were not`);
        expect(result.ErrorMessage).toContain(`role ${ROLE}: ${REFUSED}`);
    });

    it('an update whose new permission row is not saved fails with the reason', async () => {
        failPermissionSave = true;
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe(`Failed to update query permissions: Failed to save the query permission for role ${ROLE}: ${REFUSED}`);
    });

    it('an update whose old permission row is not deleted fails with the reason and saves no new row', async () => {
        storedPermissions = [storedPermission(false)];
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe(`Failed to update query permissions: Failed to delete the query permission for role ${ROLE}: Delete refused by row-level security`);
        expect(permissionWrites).not.toContain('MJ: Query Permissions:save');
    });

    it('an update whose stored permission rows cannot be read fails with the reason and deletes and saves no permission row', async () => {
        storedPermissions = [storedPermission(true)];
        permissionReadFails = true;
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toBe(`Failed to update query permissions: Failed to read the query's permissions: connection lost`);
        expect(permissionWrites.filter(w => w.startsWith('MJ: Query Permissions'))).toEqual([]);
    });
});

describe('replacing a query\'s permissions', () => {
    it('is refused, before anything is written, for a caller without Create and Delete on MJ: Query Permissions', async () => {
        permissionGrants = { CanCreate: false, CanDelete: false };
        storedPermissions = [storedPermission(true)];
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result).toEqual({ Success: false, ErrorMessage: QUERY_PERMISSIONS_REFUSAL });
        expect(permissionWrites).toEqual([]);
        expect(permissionLoadUsers).toEqual([]);
    });

    it.each([
        ['Create only', { CanCreate: true, CanDelete: false }],
        ['Delete only', { CanCreate: false, CanDelete: true }],
    ])('is refused for a caller with %s', async (_label, grants) => {
        permissionGrants = grants;
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result).toEqual({ Success: false, ErrorMessage: QUERY_PERMISSIONS_REFUSAL });
        expect(permissionWrites).toEqual([]);
    });

    it('is refused for that caller even when the update changes nothing else', async () => {
        permissionGrants = { CanCreate: false, CanDelete: false };
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result).toEqual({ Success: false, ErrorMessage: QUERY_PERMISSIONS_REFUSAL });
        expect(permissionWrites).toEqual([]);
    });

    it('loads the stored rows as the caller and deletes them before saving the new ones', async () => {
        storedPermissions = [storedPermission(true)];
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Permissions: [{ RoleID: ROLE }] });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result.ErrorMessage ?? '').toBe('');
        expect(permissionLoadUsers).toEqual([context.userPayload.userRecord]);
        expect(permissionWrites).toEqual(['MJ: Queries:save', 'MJ: Query Permissions:delete', 'MJ: Query Permissions:save']);
    });

    it('does not check the permission grant for an update that leaves the permissions alone', async () => {
        permissionGrants = { CanCreate: false, CanDelete: false };
        const input = Object.assign(new UpdateQuerySystemUserInput(), { ID: QUERY_ID, Name: 'Revenue' });
        const result = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);

        expect(result.ErrorMessage).not.toBe(QUERY_PERMISSIONS_REFUSAL);
        expect(permissionWrites).toEqual(['MJ: Queries:save']);
        expect(txLog).toEqual(['MJ: Queries:save']);
    });
});

describe('Definer ApprovedFingerprint finalization and atomic update transaction', () => {
    it('CreateQueryExtended calls FinalizeApprovedPermissionsFingerprintAsync for Approved Definer queries with permissions, and skips for Invoker or Pending', async () => {
        const approvedDefiner = Object.assign(new CreateQuerySystemUserInput(), {
            Name: 'OrgMetric',
            SQL: 'SELECT 1',
            Status: 'Approved',
            SecurityMode: 'Definer',
            Permissions: [{ RoleID: ROLE }],
        });
        const okDefiner = await new MJQueryResolverExtended().CreateQueryExtended(approvedDefiner, context, pubSub);
        expect(okDefiner.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(1);

        finalizeFingerprintCalls = 0;
        const approvedInvoker = Object.assign(new CreateQuerySystemUserInput(), {
            Name: 'InvokerMetric',
            SQL: 'SELECT 1',
            Status: 'Approved',
            SecurityMode: 'Invoker',
            Permissions: [{ RoleID: ROLE }],
        });
        const okInvoker = await new MJQueryResolverExtended().CreateQueryExtended(approvedInvoker, context, pubSub);
        expect(okInvoker.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(0);

        finalizeFingerprintCalls = 0;
        const pendingDefiner = Object.assign(new CreateQuerySystemUserInput(), {
            Name: 'PendingDefiner',
            SQL: 'SELECT 1',
            Status: 'Pending',
            SecurityMode: 'Definer',
            Permissions: [{ RoleID: ROLE }],
        });
        const okPending = await new MJQueryResolverExtended().CreateQueryExtended(pendingDefiner, context, pubSub);
        expect(okPending.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(0);
    });

    it('UpdateQueryExtended begins transaction before query save, finalizes Approved Definer fingerprint when approvalCurrentBeforePermissions holds, and commits atomically', async () => {
        // Case 1: previously Approved with matching fingerprints -> approvalCurrentBeforePermissions === true
        loadedQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-1', ApprovedFingerprint: 'fp-1' };
        postSaveQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-1', ApprovedFingerprint: 'fp-1' };
        const input = Object.assign(new UpdateQuerySystemUserInput(), {
            ID: QUERY_ID,
            Status: 'Approved',
            SecurityMode: 'Definer',
            Permissions: [{ RoleID: ROLE }],
        });
        const res = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(res.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(1);
        // Transaction MUST wrap both MJ: Queries:save and MJ: Query Permissions:save + finalization
        expect(txLog).toEqual(['beginTx', 'MJ: Queries:save', 'MJ: Query Permissions:save', 'finalizeFingerprint', 'commitTx']);

        // Case 2: transitioning Pending -> Approved Definer -> approvalCurrentBeforePermissions === true
        finalizeFingerprintCalls = 0;
        txLog = [];
        loadedQueryState = { Status: 'Pending', SecurityMode: 'Invoker', DefinitionFingerprint: 'fp-old', ApprovedFingerprint: null };
        postSaveQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-2', ApprovedFingerprint: 'fp-2' };
        const promoteRes = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(promoteRes.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(1);

        // Case 3: previously Approved but already stale (DefinitionFingerprint !== ApprovedFingerprint) -> must NOT finalize
        finalizeFingerprintCalls = 0;
        txLog = [];
        loadedQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-drifted', ApprovedFingerprint: 'fp-old' };
        postSaveQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-drifted', ApprovedFingerprint: 'fp-old' };
        const staleRes = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(staleRes.Success).toBe(true);
        expect(finalizeFingerprintCalls).toBe(0);
        expect(txLog).toEqual(['beginTx', 'MJ: Queries:save', 'MJ: Query Permissions:save', 'commitTx']);
    });

    it('UpdateQueryExtended rolls back transaction when query save, permission write, or fingerprint finalization fails', async () => {
        // 1. Query save returns false -> rolls back immediately, no permission writes
        failQuerySave = true;
        const input = Object.assign(new UpdateQuerySystemUserInput(), {
            ID: QUERY_ID,
            Permissions: [{ RoleID: ROLE }],
        });
        const saveFailRes = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(saveFailRes.Success).toBe(false);
        expect(saveFailRes.ErrorMessage).toContain('Failed to update query:');
        expect(txLog).toEqual(['beginTx', 'rollbackTx']);

        // 2. Permission save fails after query save -> rolls back whole transaction
        failQuerySave = false;
        failPermissionSave = true;
        txLog = [];
        const permFailRes = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(permFailRes.Success).toBe(false);
        expect(txLog).toEqual(['beginTx', 'MJ: Queries:save', 'rollbackTx']);

        // 3. FinalizeApprovedPermissionsFingerprintAsync throws -> rolls back whole transaction
        failPermissionSave = false;
        failFinalizeFingerprint = true;
        txLog = [];
        loadedQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-1', ApprovedFingerprint: 'fp-1' };
        postSaveQueryState = { Status: 'Approved', SecurityMode: 'Definer', DefinitionFingerprint: 'fp-1', ApprovedFingerprint: 'fp-1' };
        const fpFailRes = await new MJQueryResolverExtended().UpdateQueryExtended(input, context, pubSub);
        expect(fpFailRes.Success).toBe(false);
        expect(fpFailRes.ErrorMessage).toContain('fingerprint finalize failed');
        expect(txLog).toEqual(['beginTx', 'MJ: Queries:save', 'MJ: Query Permissions:save', 'finalizeFingerprint', 'rollbackTx']);
    });
});
