import { describe, it, expect, vi, beforeEach } from 'vitest';

const SYSTEM_USER_ID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';
const OWNER_ID = '11111111-1111-1111-1111-111111111111';
const REGULAR_USER_ID = '22222222-2222-2222-2222-222222222222';
const ROLE_A = 'a0000000-0000-4000-8000-00000000000a';
const ROLE_B = 'b0000000-0000-4000-8000-00000000000b';
const ROLE_X = 'c0000000-0000-4000-8000-00000000000c';
const ENTITY_ID = 'e0000000-0000-4000-8000-000000000001';
const ID_FIELD_ID = 'f0000000-0000-4000-8000-000000000001';
const SALARY_FIELD_ID = 'f0000000-0000-4000-8000-000000000002';

type StoredRule = { ID: string; EntityFieldID: string; RoleID: string; ReadAccess: string; UpdateAccess: string; CreateAccess: string };
type StoredAssignment = { ID: string; UserID: string; RoleID: string; Role: string };

const { db } = vi.hoisted(() => ({
    db: {
        assignments: [] as StoredAssignment[],
        rules: [] as StoredRule[],
        cachedSystemUser: null as null | { ID: string; Name: string; UserRoles: { UserID: string; RoleID: string; Role: string }[] },
        entities: [] as unknown[],
        onBeforeRunView: null as null | (() => Promise<void>),
        onBeforeCommit: null as null | (() => Promise<void>),
    },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class ConcurrentRunView {
        public async RunView(params: { EntityName: string; ExtraFilter: string }) {
            if (db.onBeforeRunView) {
                await db.onBeforeRunView();
            }
            const quoted = [...params.ExtraFilter.matchAll(/'([^']+)'/g)].map((m) => m[1].toLowerCase());
            const rows: object[] =
                params.EntityName === 'MJ: User Roles'
                    ? db.assignments.filter((a) => quoted.includes(a.UserID.toLowerCase()))
                    : params.ExtraFilter.startsWith('EntityFieldID')
                      ? db.rules.filter((r) => quoted.includes(r.EntityFieldID.toLowerCase()))
                      : db.rules.filter((r) => quoted.includes(r.RoleID.toLowerCase()));
            return { Success: true, Results: rows.map((r) => ({ ...r })) };
        }
    }
    return { ...actual, RunView: ConcurrentRunView };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: { get Instance() { return { GetSystemUser: () => db.cachedSystemUser }; } },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const { BaseEntityResult, TransactionItem } = await import('@memberjunction/core');
    type FieldState = { Name: string; Dirty: boolean; OldValue: unknown };
    type Refusable = { Validate(): { Success: boolean; Errors: { Message: string }[] }; LastRefusal: string };

    class StubBase {
        public ID = '';
        public IsSaved = false;
        public TransactionGroup: TransactionGroupBase | null = null;
        public RunViewProviderToUse: unknown = null;
        public ProviderOverride: unknown = null;
        public ContextCurrentUser: unknown = { ID: OWNER_ID, Type: 'Owner', UserRoles: [] };
        public LastRefusal = '';
        public ResultHistory: { Message: string }[] = [];
        protected fields = new Map<string, FieldState>();
        public get ProviderToUse() { return this.ProviderOverride ?? { Entities: db.entities }; }
        protected get ActiveUser(): unknown { return this.ContextCurrentUser; }
        public GetFieldByName(name: string): FieldState | undefined { return this.fields.get(name); }
        public SetFieldState(name: string, dirty: boolean, oldValue: unknown): void {
            this.fields.set(name, { Name: name, Dirty: dirty, OldValue: oldValue });
        }
        public Validate() { return { Success: true, Errors: [] as { Message: string }[] }; }
        public RegisterResultHistoryEntry(result: { Message: string }): void { this.LastRefusal = result.Message; }
        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            if (!options?.ReplayOnly) {
                const v = (this as unknown as Refusable).Validate();
                if (!v.Success) {
                    this.LastRefusal = v.Errors.map((e) => e.Message).join('; ');
                    return false;
                }
            }
            if (db.onBeforeCommit) {
                await db.onBeforeCommit();
            }
            this.run(this.IsSaved ? 'Update' : 'Create', this.upsert());
            return true;
        }
        public async Delete(): Promise<boolean> {
            if (db.onBeforeCommit) {
                await db.onBeforeCommit();
            }
            this.run('Delete', this.remove());
            return true;
        }
        public PrepareQueuedWriteCheck(_result: BaseEntityResult): (() => Promise<boolean>) | null { return null; }
        /** Runs a write now, or queues it with its check as the database provider does. */
        private run(operation: 'Create' | 'Update' | 'Delete', write: () => void): void {
            if (!this.TransactionGroup) {
                write();
                return;
            }
            const result = new BaseEntityResult();
            result.Type = operation.toLowerCase() as BaseEntityResult['Type'];
            this.ResultHistory.push(result);
            const item = new TransactionItem(this as object as BaseEntity, operation, '', null, { Write: write }, (_row, success) => {
                result.Success = success;
            });
            item.CheckBeforeSubmit = this.PrepareQueuedWriteCheck(result) ?? undefined;
            this.TransactionGroup.AddTransaction(item);
        }
        /** The write that stores this row with its present values. */
        protected upsert(): () => void { return () => {}; }
        protected remove(): () => void { return () => {}; }
    }

    class StubUserRole extends StubBase {
        public UserID = '';
        public RoleID = '';
        protected upsert(): () => void {
            const row = { ID: this.ID, UserID: this.UserID, RoleID: this.RoleID, Role: `Role-${this.RoleID}` };
            return () => { db.assignments = [...db.assignments.filter((a) => a.ID !== row.ID), row]; };
        }
        protected remove(): () => void {
            return () => { db.assignments = db.assignments.filter((a) => a.ID !== this.ID); };
        }
    }

    class StubFieldPermission extends StubBase {
        public EntityFieldID = '';
        public RoleID = '';
        public ReadAccess = 'Allow';
        public UpdateAccess = 'No Access';
        public CreateAccess = 'No Access';
        protected upsert(): () => void {
            const row = { ID: this.ID, EntityFieldID: this.EntityFieldID, RoleID: this.RoleID, ReadAccess: this.ReadAccess, UpdateAccess: this.UpdateAccess, CreateAccess: this.CreateAccess };
            return () => { db.rules = [...db.rules.filter((r) => r.ID !== row.ID), row]; };
        }
        protected remove(): () => void {
            return () => { db.rules = db.rules.filter((r) => r.ID !== this.ID); };
        }
    }

    return { ...actual, MJUserRoleEntity: StubUserRole, MJEntityFieldPermissionEntity: StubFieldPermission };
});

import {
    BaseEntity,
    BaseEntityResult,
    EntityInfo,
    EntityTransactionScope,
    FieldPermissionAccess,
    RunInEntityTransaction,
    TransactionGroupBase,
    TransactionResult,
} from '@memberjunction/core';
import { MJUserRoleEntityServer } from '../custom/MJUserRoleEntityServer.server';
import { MJEntityFieldPermissionEntityServer } from '../custom/MJEntityFieldPermissionEntityServer.server';

type Stubbed = {
    LastRefusal: string;
    ResultHistory: { Message: string }[];
    TransactionGroup: TransactionGroupBase | null;
    ProviderOverride: unknown;
    RunViewProviderToUse: unknown;
    SetFieldState(n: string, d: boolean, o: unknown): void;
};
type RoleRow = MJUserRoleEntityServer & Stubbed;
type RuleRow = MJEntityFieldPermissionEntityServer & Stubbed;

const ALLOW_READ = { ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess };
const DENY_READ = { ReadAccess: FieldPermissionAccess.Deny, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess };
const NEUTRAL = { ReadAccess: FieldPermissionAccess.NoAccess, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess };

function employees(metadataRules: StoredRule[]): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: 'Employees',
        SchemaName: 'dbo',
        BaseTable: 'Employee',
        BaseView: 'vwEmployees',
        EnableFieldLevelSecurity: true,
        Permissions: [ROLE_A, ROLE_B, ROLE_X].map((RoleID) => ({
            EntityID: ENTITY_ID,
            RoleID,
            CanRead: true,
            CanCreate: false,
            CanUpdate: false,
            CanDelete: false,
        })),
        Fields: [
            { ID: ID_FIELD_ID, EntityID: ENTITY_ID, Entity: 'Employees', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: SALARY_FIELD_ID, EntityID: ENTITY_ID, Entity: 'Employees', Name: 'Salary', Sequence: 2, Type: 'money', AllowUpdateAPI: true, EntityFieldPermissions: metadataRules },
        ],
    });
}

function rule(id: string, roleID: string, verbs: typeof ALLOW_READ): StoredRule {
    return { ID: id, EntityFieldID: SALARY_FIELD_ID, RoleID: roleID, ...verbs };
}

function setup(): void {
    db.assignments = [
        { ID: 'ur-a', UserID: SYSTEM_USER_ID, RoleID: ROLE_A, Role: 'A' },
        { ID: 'ur-b', UserID: SYSTEM_USER_ID, RoleID: ROLE_B, Role: 'B' },
    ];
    db.rules = [rule('r-a', ROLE_A, ALLOW_READ), rule('r-b', ROLE_B, ALLOW_READ)];
    db.cachedSystemUser = {
        ID: SYSTEM_USER_ID,
        Name: 'System',
        UserRoles: db.assignments.map(({ UserID, RoleID, Role }) => ({ UserID, RoleID, Role })),
    };
    db.entities = [employees(db.rules.map((r) => ({ ...r })))];
    db.onBeforeRunView = null;
    db.onBeforeCommit = null;
}

function newAssignment(id: string, userID: string, roleID: string, provider?: unknown): RoleRow {
    const row = new MJUserRoleEntityServer() as RoleRow;
    Object.assign(row, { ID: id, UserID: userID, RoleID: roleID, IsSaved: false, ProviderOverride: provider ?? null });
    return row;
}

function storedAssignment(id: string, provider?: unknown): RoleRow {
    const stored = db.assignments.find((a) => a.ID === id)!;
    const row = newAssignment(id, stored.UserID, stored.RoleID, provider);
    row.IsSaved = true;
    row.SetFieldState('UserID', false, stored.UserID);
    row.SetFieldState('RoleID', false, stored.RoleID);
    return row;
}

function newRule(id: string, roleID: string, verbs: typeof ALLOW_READ, provider?: unknown): RuleRow {
    const row = new MJEntityFieldPermissionEntityServer() as RuleRow;
    Object.assign(row, { ID: id, EntityFieldID: SALARY_FIELD_ID, RoleID: roleID, ...verbs, IsSaved: false, ProviderOverride: provider ?? null });
    return row;
}

function storedRule(id: string, provider?: unknown): RuleRow {
    const stored = db.rules.find((r) => r.ID === id)!;
    const row = new MJEntityFieldPermissionEntityServer() as RuleRow;
    Object.assign(row, { ...stored, IsSaved: true, ProviderOverride: provider ?? null });
    for (const name of ['RoleID', 'EntityFieldID', 'ReadAccess', 'UpdateAccess', 'CreateAccess'] as const) {
        row.SetFieldState(name, false, stored[name]);
    }
    return row;
}

function makeTransactionalSqlProvider(platformKey: 'sqlserver' | 'postgresql', options: { lockResult?: number; throwOnLock?: boolean } = {}) {
    const events: string[] = [];
    const sqlLog: Array<{ sql: string; params?: unknown[] }> = [];
    let lockChain: Promise<void> = Promise.resolve();

    const provider = {
        Entities: db.entities,
        PlatformKey: platformKey,
        SupportsEntityTransactions: true as const,
        BuildParameterPlaceholder: (index: number) => (platformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`),
        BeginEntityTransaction: async () => {
            events.push('tx:begin');
            let releaseLock: (() => void) | null = null;
            return {
                IsNested: false,
                Commit: async () => {
                    events.push('tx:commit');
                    releaseLock?.();
                },
                Rollback: async () => {
                    events.push('tx:rollback');
                    releaseLock?.();
                },
                _attachLockRelease: (fn: () => void) => {
                    releaseLock = fn;
                },
            };
        },
        ExecuteSQL: async <T>(sql: string, params?: unknown[]): Promise<Array<T>> => {
            sqlLog.push({ sql, params });
            if (options.throwOnLock) {
                throw new Error('advisory lock SQL error');
            }
            if (sql.includes('sp_getapplock') || sql.includes('pg_advisory_xact_lock')) {
                events.push(`lock:${platformKey}`);
                const prev = lockChain;
                let release!: () => void;
                const next = new Promise<void>((res) => { release = res; });
                lockChain = lockChain.then(() => next, () => next);
                await prev;
                // Release automatically on next microtask if caller doesn't hold a scope; real serialization
                // happens via the transaction scope in production and via the guard lock in tests.
                release();
                if (sql.includes('sp_getapplock')) {
                    return [{ LockResult: options.lockResult ?? 0 }] as Array<T>;
                }
            }
            return [] as Array<T>;
        },
    };
    return { provider, events, sqlLog };
}

/** A database lock owned by one transaction, re-entrant for its owner, held until the owner's outermost level ends. */
class TransactionOwnedLock {
    private owner: object | null = null;
    private waiters: Array<{ Who: object; Grant: (acquired: boolean) => void }> = [];

    public Acquire(who: object, timeoutMs: number | null): Promise<boolean> {
        if (this.owner === null || this.owner === who) {
            this.owner = who;
            return Promise.resolve(true);
        }
        return new Promise<boolean>((resolve) => {
            const waiter = { Who: who, Grant: resolve };
            this.waiters.push(waiter);
            if (timeoutMs !== null) {
                setTimeout(() => {
                    this.waiters = this.waiters.filter((w) => w !== waiter);
                    resolve(false);
                }, timeoutMs);
            }
        });
    }

    public Release(who: object): void {
        if (this.owner !== who) return;
        const next = this.waiters.shift();
        this.owner = next?.Who ?? null;
        next?.Grant(true);
    }
}

/** One request's provider: its own transaction, on a database shared through `lock`. */
function makeRequestProvider(lock: TransactionOwnedLock, platformKey: 'sqlserver' | 'postgresql', lockTimeoutMs: number | null) {
    let depth = 0;
    const provider = {
        Entities: db.entities,
        PlatformKey: platformKey,
        SupportsEntityTransactions: true as const,
        BuildParameterPlaceholder: (index: number) => (platformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`),
        get TransactionScopeCacheKey(): string | null { return depth > 0 ? 'tx:open' : null; },
        BeginEntityTransaction: async () => {
            depth++;
            const settle = async (): Promise<void> => {
                depth--;
                if (depth === 0) lock.Release(provider);
            };
            return { IsNested: depth > 1, Commit: settle, Rollback: settle };
        },
        ExecuteSQL: async <T>(): Promise<Array<T>> => {
            const acquired = await lock.Acquire(provider, lockTimeoutMs);
            return [{ LockResult: acquired ? 0 : -1 }] as Array<T>;
        },
    };
    return provider;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function deleteRulesInOneTransaction(provider: ReturnType<typeof makeRequestProvider>, ids: string[]): Promise<boolean[]> {
    return RunInEntityTransaction(provider, async () => {
        const results: boolean[] = [];
        for (const id of ids) {
            results.push(await storedRule(id, provider).Delete());
            await pause(5);
        }
        return results;
    });
}

beforeEach(setup);

describe('concurrent standalone system-user guard serialization (TOCTOU prevention)', () => {
    it('prevents concurrent UserRole assignment + EntityFieldPermission Deny from both committing for the same RoleX', async () => {
        // Yield before committing so unserialized concurrent checks both read pre-commit DB state.
        db.onBeforeCommit = async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
        };

        const assign = newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X);
        const deny = newRule('r-x', ROLE_X, DENY_READ);

        const [assignSaved, denySaved] = await Promise.all([assign.Save(), deny.Save()]);

        expect([assignSaved, denySaved].sort()).toEqual([false, true]);
        const sysHoldsRoleX = db.assignments.some((a) => a.UserID === SYSTEM_USER_ID && a.RoleID === ROLE_X);
        const roleXHasDeny = db.rules.some((r) => r.RoleID === ROLE_X && r.ReadAccess === FieldPermissionAccess.Deny);
        expect(sysHoldsRoleX && roleXHasDeny).toBe(false);
    });

    it('prevents concurrent deletes of the system user\'s last two Allow rules from leaving zero Allow rules', async () => {
        db.onBeforeCommit = async () => {
            await new Promise<void>((resolve) => setTimeout(resolve, 10));
        };

        const delA = storedRule('r-a');
        const delB = storedRule('r-b');

        const [deletedA, deletedB] = await Promise.all([delA.Delete(), delB.Delete()]);

        expect([deletedA, deletedB].sort()).toEqual([false, true]);
        const remainingAllows = db.rules.filter(
            (r) => r.EntityFieldID === SALARY_FIELD_ID && r.ReadAccess === FieldPermissionAccess.Allow,
        );
        expect(remainingAllows).toHaveLength(1);
    });

    it('acquires transaction-scoped SQL Server sp_getapplock across check and commit for standalone system-user writes', async () => {
        const { provider, events, sqlLog } = makeTransactionalSqlProvider('sqlserver');

        const assign = newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, provider);
        const saved = await assign.Save();

        expect(saved).toBe(true);
        expect(events).toEqual(['tx:begin', 'lock:sqlserver', 'tx:commit']);
        const lockCall = sqlLog.find((c) => c.sql.includes('sp_getapplock'));
        expect(lockCall).toBeDefined();
        expect(lockCall?.sql).toContain("@LockOwner = 'Transaction'");
        expect(lockCall?.sql).toContain("@LockMode = 'Exclusive'");
        expect(lockCall?.params).toEqual(['mj_system_user_field_security_guard']);
    });

    it('acquires transaction-scoped PostgreSQL pg_advisory_xact_lock across check and commit for standalone field-rule Deny writes', async () => {
        const { provider, events, sqlLog } = makeTransactionalSqlProvider('postgresql');

        const deny = newRule('r-x', ROLE_X, DENY_READ, provider);
        const saved = await deny.Save();

        expect(saved).toBe(true);
        expect(events).toEqual(['tx:begin', 'lock:postgresql', 'tx:commit']);
        const lockCall = sqlLog.find((c) => c.sql.includes('pg_advisory_xact_lock'));
        expect(lockCall).toBeDefined();
        expect(lockCall?.params).toEqual(['mj_system_user_field_security_guard']);
    });

    it('fails closed when SQL Server sp_getapplock returns a negative error code (timeout/deadlock)', async () => {
        const { provider } = makeTransactionalSqlProvider('sqlserver', { lockResult: -1 });

        const assign = newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, provider);
        const saved = await assign.Save();

        expect(saved).toBe(false);
        expect(db.assignments.some((a) => a.ID === 'ur-x')).toBe(false);
        expect(assign.LastRefusal).toContain('sp_getapplock');
    });

    it('fails closed when PostgreSQL advisory lock acquisition throws', async () => {
        const { provider } = makeTransactionalSqlProvider('postgresql', { throwOnLock: true });

        const deny = newRule('r-x', ROLE_X, DENY_READ, provider);
        const saved = await deny.Save();

        expect(saved).toBe(false);
        expect(db.rules.some((r) => r.ID === 'r-x')).toBe(false);
    });

    it('skips the advisory lock for ordinary non-system-user role assignments and non-restricting field-rule inserts', async () => {
        const { provider, sqlLog } = makeTransactionalSqlProvider('sqlserver');

        const regularAssign = newAssignment('ur-reg', REGULAR_USER_ID, ROLE_A, provider);
        expect(await regularAssign.Save()).toBe(true);

        const allowInsert = newRule('r-allow-x', ROLE_X, ALLOW_READ, provider);
        expect(await allowInsert.Save()).toBe(true);

        expect(sqlLog).toHaveLength(0);
    });
});

describe('system-user guard inside caller transactions', () => {
    // A lock wait with no timeout is how pg_advisory_xact_lock behaves; sp_getapplock gives up after one.
    it.each([
        ['postgresql', null],
        ['sqlserver', 200],
    ] as const)('two transactions with two guarded deletes each both finish on %s', async (platform, lockTimeoutMs) => {
        db.rules.push(...['x1', 'x2', 'y1', 'y2'].map((id) => rule(id, ROLE_X, ALLOW_READ)));
        const lock = new TransactionOwnedLock();
        const work = Promise.all([
            deleteRulesInOneTransaction(makeRequestProvider(lock, platform, lockTimeoutMs), ['x1', 'x2']),
            deleteRulesInOneTransaction(makeRequestProvider(lock, platform, lockTimeoutMs), ['y1', 'y2']),
        ]);

        const outcome = await Promise.race([work, pause(2000).then(() => 'still waiting')]);

        expect(outcome).toEqual([[true, true], [true, true]]);
    });

    it('two concurrent guarded saves on one provider run one after the other', async () => {
        db.onBeforeCommit = () => pause(10);
        const provider = makeRequestProvider(new TransactionOwnedLock(), 'postgresql', null);

        const saved = await Promise.all([
            newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, provider).Save(),
            newRule('r-x', ROLE_X, DENY_READ, provider).Save(),
        ]);

        expect(saved).toEqual([true, false]);
    });
});

describe('system-user guard when the write reports failure', () => {
    it('rolls its transaction back and returns false', async () => {
        const { provider, events } = makeTransactionalSqlProvider('postgresql');
        const parent = Object.getPrototypeOf(MJEntityFieldPermissionEntityServer.prototype) as { Save(): Promise<boolean> };
        const failedWrite = vi.spyOn(parent, 'Save').mockResolvedValue(false);
        try {
            expect(await newRule('r-x', ROLE_X, DENY_READ, provider).Save()).toBe(false);
        } finally {
            failedWrite.mockRestore();
        }
        expect(events).toEqual(['tx:begin', 'lock:postgresql', 'tx:rollback']);
    });
});

type RequestProvider = ReturnType<typeof makeRequestProvider>;

/** A group in one transaction on its request's provider. Other requests see its writes once it commits. */
class RequestTransactionGroup extends TransactionGroupBase {
    private scope: EntityTransactionScope | null = null;

    public constructor(private readonly provider: RequestProvider) {
        super();
    }

    protected override async BeginGroupTransaction(): Promise<void> {
        this.scope = await this.provider.BeginEntityTransaction();
    }

    protected override async HandleSubmit(): Promise<TransactionResult[]> {
        return this.PendingTransactions.map((item) => new TransactionResult(item, {}, true));
    }

    protected override async CommitGroupTransaction(): Promise<void> {
        await pause(5); // time for the other request to run its own check
        for (const item of this.PendingTransactions) {
            (item.ExtraData as { Write: () => void }).Write();
        }
        await this.scope?.Commit();
    }

    protected override async RollbackGroupTransaction(): Promise<void> {
        await this.scope?.Rollback();
    }
}

type Request = { Provider: RequestProvider; Group: RequestTransactionGroup };
type QueueWrite = (request: Request) => Promise<RoleRow | RuleRow>;

function makeRequest(lock: TransactionOwnedLock, platform: 'sqlserver' | 'postgresql', lockTimeoutMs: number | null): Request {
    const provider = makeRequestProvider(lock, platform, lockTimeoutMs);
    return { Provider: provider, Group: new RequestTransactionGroup(provider) };
}

async function queue<T extends RoleRow | RuleRow>(row: T, request: Request, write: 'Save' | 'Delete'): Promise<T> {
    row.TransactionGroup = request.Group;
    expect(await row[write]()).toBe(true);
    return row;
}

/** Whether the roles stored for the system user, with the rules stored for them, let it read the salary field. */
function systemUserReadsSalary(): boolean {
    const held = db.assignments.filter((a) => a.UserID === SYSTEM_USER_ID).map((a) => a.RoleID);
    const access = db.rules.filter((r) => held.includes(r.RoleID)).map((r) => r.ReadAccess);
    return access.includes(FieldPermissionAccess.Allow) && !access.includes(FieldPermissionAccess.Deny);
}

const lastReason = (row: RoleRow | RuleRow): string => row.ResultHistory.at(-1)?.Message ?? '';

/** Pairs of writes that are each allowed alone, and together cost the system user the salary field. */
const races: Array<{ Pair: string; Arrange?: () => void; Writes: [QueueWrite, QueueWrite] }> = [
    {
        Pair: 'assigning it a role / a new Deny on that role',
        Writes: [
            (r) => queue(newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, r.Provider), r, 'Save'),
            (r) => queue(newRule('r-x', ROLE_X, DENY_READ, r.Provider), r, 'Save'),
        ],
    },
    {
        Pair: "moving another user's role to it / editing that role's rule to a Deny",
        Arrange: () => {
            db.assignments.push({ ID: 'ur-x', UserID: REGULAR_USER_ID, RoleID: ROLE_X, Role: 'X' });
            db.rules.push(rule('r-x', ROLE_X, ALLOW_READ));
        },
        Writes: [
            (r) => {
                const moved = storedAssignment('ur-x', r.Provider);
                moved.UserID = SYSTEM_USER_ID;
                moved.SetFieldState('UserID', true, REGULAR_USER_ID);
                return queue(moved, r, 'Save');
            },
            (r) => queue(Object.assign(storedRule('r-x', r.Provider), DENY_READ), r, 'Save'),
        ],
    },
    {
        Pair: "taking one role from it / deleting its other role's Allow",
        Writes: [
            (r) => queue(storedAssignment('ur-a', r.Provider), r, 'Delete'),
            (r) => queue(storedRule('r-b', r.Provider), r, 'Delete'),
        ],
    },
    {
        Pair: 'taking its only two allowing roles from it',
        Arrange: () => {
            db.assignments.push({ ID: 'ur-x', UserID: SYSTEM_USER_ID, RoleID: ROLE_X, Role: 'X' });
            db.rules.push(rule('r-x', ROLE_X, NEUTRAL));
        },
        Writes: [
            (r) => queue(storedAssignment('ur-a', r.Provider), r, 'Delete'),
            (r) => queue(storedAssignment('ur-b', r.Provider), r, 'Delete'),
        ],
    },
    {
        Pair: 'deleting its last two Allow rules',
        Writes: [
            (r) => queue(storedRule('r-a', r.Provider), r, 'Delete'),
            (r) => queue(storedRule('r-b', r.Provider), r, 'Delete'),
        ],
    },
];

describe.each([
    ['postgresql', null],
    ['sqlserver', 200],
] as const)('system-user guard across two transaction groups on %s', (platform, lockTimeoutMs) => {
    describe.each(races)('$Pair', ({ Arrange, Writes }) => {
        it.each([
            ['first', [0, 1]],
            ['second', [1, 0]],
        ] as const)('commits only the %s write when it is submitted first', async (_which, [winner, loser]) => {
            Arrange?.();
            const lock = new TransactionOwnedLock();
            const requests = [makeRequest(lock, platform, lockTimeoutMs), makeRequest(lock, platform, lockTimeoutMs)];
            const rows = [await Writes[0](requests[0]), await Writes[1](requests[1])];

            const committed = await Promise.all([requests[winner].Group.Submit(), requests[loser].Group.Submit()]);

            expect(committed).toEqual([true, false]);
            expect(systemUserReadsSalary()).toBe(true);
            expect(lastReason(rows[loser])).toContain('system user');
            expect(lastReason(rows[loser])).not.toContain('Could not check');
        });
    });
});

describe('system-user guard when a transaction group is submitted', () => {
    it('refuses two writes that began to concern the system user after they were queued', async () => {
        db.rules.push(rule('r-x', ROLE_X, ALLOW_READ));
        db.assignments = db.assignments.filter((a) => a.RoleID === ROLE_B);
        const request = makeRequest(new TransactionOwnedLock(), 'postgresql', null);
        await queue(storedRule('r-a', request.Provider), request, 'Delete');
        await queue(storedRule('r-x', request.Provider), request, 'Delete');

        db.assignments = [ROLE_A, ROLE_X].map((RoleID) => ({ ID: `ur-${RoleID}`, UserID: SYSTEM_USER_ID, RoleID, Role: RoleID }));

        expect(await request.Group.Submit()).toBe(false);
        expect(systemUserReadsSalary()).toBe(true);
    });

    it('judges the values that were queued, not a later edit of the object', async () => {
        const request = makeRequest(new TransactionOwnedLock(), 'postgresql', null);
        const assignment = await queue(newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, request.Provider), request, 'Save');

        db.rules.push(rule('r-x', ROLE_X, DENY_READ));
        assignment.RoleID = ROLE_A;

        expect(await request.Group.Submit()).toBe(false);
        expect(systemUserReadsSalary()).toBe(true);
    });

    it('writes nothing and gives the reason when the lock cannot be taken', async () => {
        const lock = new TransactionOwnedLock();
        await lock.Acquire({}, null);
        const request = makeRequest(lock, 'sqlserver', 5);
        const deny = await queue(newRule('r-x', ROLE_X, DENY_READ, request.Provider), request, 'Save');

        expect(await request.Group.Submit()).toBe(false);
        expect(db.rules.some((r) => r.ID === 'r-x')).toBe(false);
        expect(lastReason(deny)).toContain('sp_getapplock returned -1');
    });

    it("writes nothing when the group's transaction is not on the entity's provider, where the lock would not hold", async () => {
        const lock = new TransactionOwnedLock();
        const request = makeRequest(lock, 'postgresql', null);
        const otherProvider = makeRequestProvider(lock, 'postgresql', null);
        const assignment = await queue(newAssignment('ur-x', SYSTEM_USER_ID, ROLE_X, otherProvider), request, 'Save');

        expect(await request.Group.Submit()).toBe(false);
        expect(db.assignments.some((a) => a.ID === 'ur-x')).toBe(false);
        expect(lastReason(assignment)).toContain('no open transaction');
    });
});
