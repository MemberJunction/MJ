/**
 * MJ-132: magic-link redemption finds the invitee in the database, and spends a use of the invite
 * only when provisioning succeeds.
 *
 * `provisionUser` used to decide "does a user have the invite's e-mail?" with a scan of
 * `UserCache.Instance.Users`, the list this process has loaded. A user another process or a SQL
 * statement created is not in that list, so redemption went on to `createScopedUser`, whose
 * `MJ: Users` save failed on the unique e-mail key — after `RedeemInvite` had already spent one use
 * of the invite. Now the lookup is `UserCache.FindUser(..., { IgnoreRecentMiss: true })`, and the
 * consume runs last, inside the same transaction as provisioning, on one isolated provider: a
 * failure anywhere rolls the use back.
 *
 * The first block ports AGU's `magicLinkProvisionFindsUser.test.ts` (it drives the real
 * `UserCache`, loaded from an in-memory stand-in for the two views). The second drives
 * `RedeemInvite` against a fake transactional provider whose invite row behaves like the guarded
 * UPDATE: it locks the row until the transaction ends and undoes the increment on rollback.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('@memberjunction/communication-engine', () => ({
    CommunicationEngine: { Instance: {} },
}));
vi.mock('@memberjunction/communication-types', () => ({
    Message: class {},
}));
vi.mock('../config.js', () => ({
    configInfo: {},
}));
const isolated = vi.hoisted(() => ({ create: null as (() => Promise<object>) | null }));
vi.mock('../isolatedProvider.js', () => ({
    CreateIsolatedProvider: async (): Promise<object> => {
        if (!isolated.create) {
            throw new Error('no isolated provider configured for this test');
        }
        return isolated.create();
    },
}));

import { Metadata, RunView, type DatabaseProviderBase, type IMetadataProvider, type RoleInfo, type RunViewParams, type RunViewResult, UserInfo } from '@memberjunction/core';
import type { MJMagicLinkInviteEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { MagicLinkConfig } from '../config.js';
import { MagicLinkService } from '../auth/magicLink/MagicLinkService.js';
import { MagicLinkKeyManager } from '../auth/magicLink/MagicLinkKeys.js';
import { MAGIC_LINK_TOKEN_PREFIX } from '../auth/magicLink/magicLinkCore.js';
import type { MagicLinkJWTClaims, RedeemMagicLinkResult } from '../auth/magicLink/types.js';

const A = '11111111-1111-4111-8111-111111111111';
const D = '44444444-4444-4444-8444-444444444444';
const INVITE_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const APP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const INVITER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'; // the seeded Anonymous principal (Phase-4 migration)
const RESOURCE_TYPE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RESOURCE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const RESTRICTED_ROLE = 'Magic Link Baseline';
const INVITED_ROLE = 'Member';

interface UserRow { ID: string; Email: string; Name: string; Type: string; IsActive: boolean; __mj_UpdatedAt: Date }
interface RoleRow { ID: string; UserID: string; RoleID: string; Role: string; __mj_UpdatedAt: Date }
type Row = Record<string, string | number | boolean | Date | null>; // a view row is the data boundary

/** `vwUsers` and `vwUserRoles`, and every statement run against them. */
class FakeDatabase {
    Users = new Map<string, UserRow>();
    Roles: RoleRow[] = [];
    Statements: string[] = [];
    private clock = Date.UTC(2026, 11, 1);

    private tick(): Date {
        this.clock += 1000;
        return new Date(this.clock);
    }
    PutUser(id: string, email: string, type = 'User'): void {
        this.Users.set(id, { ID: id, Email: email, Name: email, Type: type, IsActive: true, __mj_UpdatedAt: this.tick() });
    }
    Grant(userID: string, role: string): void {
        const n = String(this.Roles.length + 1).padStart(12, '0');
        this.Roles.push({ ID: `00000000-0000-4000-8000-${n}`, UserID: userID, RoleID: `00000000-0000-4000-9000-${n}`, Role: role, __mj_UpdatedAt: this.tick() });
    }
    get UnfilteredUserReads(): number {
        return this.Statements.filter((s) => /^SELECT \* FROM .*vwUsers\]?$/.test(s)).length;
    }
    /** Reads of one e-mail: through the unique index (`[Email] IN (...)`, MJ-133), then by `LOWER()` when that found nothing. */
    get UserReadsByEmail(): string[] {
        return this.Statements.filter((s) => /vwUsers\]? WHERE (LOWER\(\[Email\]\) = |\[Email\] IN \()/.test(s));
    }

    Execute(sql: string): Row[] {
        this.Statements.push(sql);
        if (sql.includes('UNION ALL')) {
            const newest = (rows: ReadonlyArray<{ __mj_UpdatedAt: Date }>): Date | null =>
                rows.reduce<Date | null>((m, r) => (m === null || r.__mj_UpdatedAt > m ? r.__mj_UpdatedAt : m), null);
            return [
                { Scope: 'users', RowCount: this.Users.size, MaxUpdatedAt: newest([...this.Users.values()]) },
                { Scope: 'roles', RowCount: this.Roles.length, MaxUpdatedAt: newest(this.Roles) },
            ];
        }
        const quoted = [...sql.matchAll(/'([^']*)'/g)].map((m) => m[1].toLowerCase());
        if (sql.includes('vwUserRoles')) {
            const rows = sql.includes(' WHERE ') ? this.Roles.filter((r) => quoted.includes(r.UserID.toLowerCase())) : this.Roles;
            return rows.map((r) => ({ ...r }));
        }
        if (!sql.includes(' WHERE ')) {
            return [...this.Users.values()].map((u) => ({ ...u }));
        }
        const byEmail = sql.includes('[Email]'); // either form; the column compares without regard to case, as __mj.User.Email does
        return [...this.Users.values()].filter((u) => quoted.includes((byEmail ? u.Email : u.ID).toLowerCase())).map((u) => ({ ...u }));
    }
}

let db: FakeDatabase;
const cache = UserCache.Instance;

function cacheProvider(): DatabaseProviderBase {
    const store = {
        SharedAcrossProcesses: false,
        IsPubSubEnabled: false,
        SetItem: async (): Promise<void> => undefined,
    };
    const provider = {
        MJCoreSchemaName: '__mj',
        Entities: [],
        TransactionDepth: 0,
        LocalStorageProvider: store,
        EntityByName: (): undefined => undefined,
        QuoteIdentifier: (name: string): string => `[${name}]`,
        QuoteSchemaAndView: (schema: string, view: string): string => `[${schema}].[${view}]`,
        ExecuteSQL: async (sql: string): Promise<Row[]> => db.Execute(sql),
    };
    return provider as unknown as DatabaseProviderBase; // test double: the members UserCache reads (LoadUsers, viewFor, readDatabaseStamp)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The fake transactional provider and the invite row
// ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The `__mj.MagicLinkInvite` row: the guarded UPDATE locks it until the transaction ends. */
class FakeInviteRow {
    UseCount = 0;
    MaxUses = 1;
    /** Forces the next consumes to report a lost race or a statement that never ran. */
    Override: 'lost' | 'failed' | null = null;
    private lockOwner: FakeTransactionalProvider | null = null;
    private waiters: Array<() => void> = [];

    async Consume(tx: FakeTransactionalProvider): Promise<Array<{ ID: string }>> {
        if (this.Override === 'failed') {
            throw new Error("The EXECUTE permission was denied on the object 'spConsumeMagicLinkInvite'");
        }
        while (this.lockOwner && this.lockOwner !== tx) {
            await new Promise<void>((resolve) => this.waiters.push(resolve));
        }
        this.lockOwner = tx;
        if (this.Override === 'lost' || this.UseCount >= this.MaxUses) {
            return [];
        }
        this.UseCount++;
        tx.OnRollback(() => {
            this.UseCount--;
        });
        return [{ ID: INVITE_ID }];
    }

    Release(tx: FakeTransactionalProvider): void {
        if (this.lockOwner !== tx) {
            return;
        }
        this.lockOwner = null;
        for (const wake of this.waiters.splice(0)) {
            wake();
        }
    }
}

/** What happened, in order, across every provider, the cache and the audit write. */
let events: string[];
let inviteRow: FakeInviteRow;
/** Entity names whose next Save fails. */
let failSaves: Set<string>;
/** Rows that survived a commit, by entity name. */
let committedRows: string[];
let isoProviders: FakeTransactionalProvider[];
let commitError: Error | null;
/** Runs once the commit has succeeded, before `CommitTransaction` returns. */
let afterCommit: (() => void) | null;
/** Optional per-save hook; throwing or returning `false` aborts the save. */
let onSave: ((entityName: string, entity: FakeEntity, tx: FakeTransactionalProvider) => Promise<boolean | undefined>) | null;

interface FakeEntity {
    ID?: string;
    NewRecord: () => void;
    Save: () => Promise<boolean>;
    GetAll: () => Record<string, string | number | boolean | null | undefined>;
    LatestResult?: { CompleteMessage: string };
    [field: string]: string | number | boolean | null | undefined | (() => void) | (() => Promise<boolean>) | (() => Record<string, string | number | boolean | null | undefined>) | { CompleteMessage: string };
}

/** The isolated provider: transaction depth, per-transaction undo, the consume statement. */
class FakeTransactionalProvider {
    PlatformKey = 'sqlserver';
    MJCoreSchemaName = '__mj';
    Dialect = { ProcedureCallSyntax: (s: string, n: string, p: string[]): string => `EXEC [${s}].[${n}] ${p.join(', ')}` };
    TransactionDepth = 0;
    BeginTransaction = vi.fn(async (): Promise<void> => {
        events.push('begin');
        this.TransactionDepth++;
    });
    CommitTransaction = vi.fn(async (): Promise<void> => {
        events.push('commit');
        if (commitError) {
            this.settle(false);
            throw commitError;
        }
        this.settle(true);
        afterCommit?.();
    });
    RollbackTransaction = vi.fn(async (): Promise<void> => {
        events.push('rollback');
        this.settle(false);
    });
    ResetTransactionState = vi.fn(async (): Promise<void> => {
        events.push('reset');
        this.TransactionDepth = 0;
    });
    /** On `next` this is what always abandons the provider's entity-event batch; the event marks that moment. */
    ReleaseIndependentInstance = vi.fn(async (): Promise<void> => {
        events.push('release');
    });
    private undo: Array<() => void> = [];
    private pendingRows: string[] = [];

    BuildParameterPlaceholder(index: number): string {
        return `@p${index}`;
    }
    OnRollback(step: () => void): void {
        this.undo.push(step);
    }
    async ExecuteSQL(): Promise<Array<{ ID: string }>> {
        events.push('consume');
        return inviteRow.Consume(this);
    }
    async GetEntityObject(entityName: string): Promise<FakeEntity> {
        const entity: FakeEntity = {
            NewRecord: () => {
                entity.ID = `${entityName}-${isoProviders.indexOf(this)}`;
            },
            Save: async () => {
                if (onSave) {
                    const handled = await onSave(entityName, entity, this);
                    if (handled === false) {
                        return false;
                    }
                }
                if (failSaves.delete(entityName)) {
                    entity.LatestResult = { CompleteMessage: `${entityName} save refused` };
                    return false;
                }
                events.push(`save:${entityName}`);
                this.pendingRows.push(entityName);
                return true;
            },
            GetAll: () => ({ ID: entity.ID, Name: entity.Name as string, Email: entity.Email as string, Type: 'User', IsActive: true }),
        };
        return entity;
    }

    private settle(committed: boolean): void {
        if (committed) {
            committedRows.push(...this.pendingRows);
        } else {
            for (const step of this.undo.reverse()) {
                step();
            }
        }
        this.pendingRows = [];
        this.undo = [];
        this.TransactionDepth = 0;
        inviteRow.Release(this);
    }
}

/** The global provider: redemption reads metadata from it and must never open a transaction on it. */
function globalProvider(): { BeginTransaction: MockInstance<() => Promise<void>>; Provider: IMetadataProvider } {
    const begin = vi.fn(async (): Promise<void> => undefined);
    const provider = {
        BeginTransaction: begin,
        TransactionDepth: 0,
        Roles: [{ ID: ROLE_ID, Name: INVITED_ROLE }],
        Applications: [{ ID: APP_ID, Name: 'Portal', Path: 'portal' }],
    };
    return { BeginTransaction: begin, Provider: provider as unknown as IMetadataProvider }; // test double: the members RedeemInvite reads
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// The service
// ─────────────────────────────────────────────────────────────────────────────────────────────────

interface InviteDouble {
    ID: string;
    Email: string | null;
    RoleID: string;
    ApplicationID: string;
    IdentityMode: 'email' | 'anonymous';
    Status: string;
    UseCount: number;
    MaxUses: number;
    ExpiresAt: Date;
    CreatedByUserID: string;
    Kind: 'app-session' | 'resource-share';
    ResourceTypeID: string | null;
    ResourceID: string | null;
}
interface Provision { success: boolean; userId?: string; email?: string; firstName?: string; lastName?: string; error?: string }

/** The private members these specs call or stand in for. */
interface ServiceInternals {
    provisionUser(invite: MJMagicLinkInviteEntity, role: RoleInfo, contextUser: UserInfo, provider: DatabaseProviderBase): Promise<Provision>;
    ensureAppAccess(roleId: string, applicationId: string, contextUser: UserInfo): Promise<void>;
    ensureRoleAndApp(userId: string, roleId: string, applicationId: string, contextUser: UserInfo, provider: DatabaseProviderBase): Promise<{ Ok: boolean; LostInsertRace: boolean }>;
    createScopedUser(invite: MJMagicLinkInviteEntity, role: RoleInfo, contextUser: UserInfo, provider: DatabaseProviderBase): Promise<Provision>;
    resolveProvisioningContextUser(): UserInfo | null;
    isInviterActive(id: string | null | undefined): boolean;
    recordRedemption(result: RedeemMagicLinkResult, inviteId: string | undefined, provisionedUserId: string | undefined): Promise<void>;
}

function makeConfig(overrides: Partial<MagicLinkConfig> = {}): MagicLinkConfig {
    return {
        enabled: true,
        audience: 'mj-magic-link',
        restrictedRoleName: RESTRICTED_ROLE,
        grantableRoleNames: [INVITED_ROLE],
        inviteIssuerRoleNames: [],
        defaultExpiresInHours: 24,
        sessionTokenTtlHours: 8,
        provisioningGuard: 'block',
        rateLimitWindowMs: 60_000,
        redeemRateLimitMax: 20,
        createRateLimitMax: 20,
        ...overrides,
    } as MagicLinkConfig;
}

function newService(config: Partial<MagicLinkConfig> = {}): { Service: MagicLinkService; Internals: ServiceInternals } {
    const service = new MagicLinkService('https://api.example.test', makeConfig(config));
    return { Service: service, Internals: service as unknown as ServiceInternals }; // test double: reaches the private members named above
}

const contextUser = { ID: 'sys', Name: 'System' } as UserInfo;
const role = { ID: ROLE_ID, Name: INVITED_ROLE } as RoleInfo;

function inviteDouble(email: string | null, overrides: Partial<InviteDouble> = {}): InviteDouble {
    return {
        ID: INVITE_ID,
        Email: email,
        RoleID: ROLE_ID,
        ApplicationID: APP_ID,
        IdentityMode: 'email',
        Status: 'Active',
        UseCount: 0,
        MaxUses: 1,
        ExpiresAt: new Date(Date.now() + 3_600_000),
        CreatedByUserID: INVITER_ID,
        Kind: 'app-session',
        ResourceTypeID: null,
        ResourceID: null,
        ...overrides,
    };
}
const asInvite = (i: InviteDouble): MJMagicLinkInviteEntity => i as unknown as MJMagicLinkInviteEntity; // test double: the invite fields redemption reads
const asProvider = (p: FakeTransactionalProvider): DatabaseProviderBase => p as unknown as DatabaseProviderBase; // test double

let originalUsers: UserInfo[] = [];

beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    originalUsers = cache.Users;
    db = new FakeDatabase();
    db.PutUser(A, 'ada@example.org');
    db.Grant(A, INVITED_ROLE);
    await cache.Refresh(cacheProvider());
    db.Statements = [];
    events = [];
    inviteRow = new FakeInviteRow();
    failSaves = new Set<string>();
    committedRows = [];
    isoProviders = [];
    commitError = null;
    afterCommit = null;
    onSave = null;
    isolated.create = async (): Promise<object> => {
        const p = new FakeTransactionalProvider();
        isoProviders.push(p);
        return p;
    };
});
afterEach(() => {
    vi.restoreAllMocks();
    cache.Dispose();
    cache.SetUsers(originalUsers);
    Metadata.Provider = null as unknown as IMetadataProvider;
    isolated.create = null;
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// provisionUser: the invitee is looked up in the database (ported from AGU)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('MJ-132 MagicLinkService.provisionUser finds the invitee in the database', () => {
    const created: Provision = { success: true, userId: 'created-user', email: 'created@example.org', firstName: 'Guest', lastName: 'created@example.org' };
    let internals: ServiceInternals;
    let iso: DatabaseProviderBase;
    let ensureRoleAndApp: MockInstance<ServiceInternals['ensureRoleAndApp']>;
    let createScopedUser: MockInstance<ServiceInternals['createScopedUser']>;

    beforeEach(() => {
        internals = newService().Internals;
        iso = asProvider(new FakeTransactionalProvider());
        vi.spyOn(internals, 'ensureAppAccess').mockResolvedValue(undefined);
        ensureRoleAndApp = vi.spyOn(internals, 'ensureRoleAndApp').mockResolvedValue({ Ok: true, LostInsertRace: false });
        createScopedUser = vi.spyOn(internals, 'createScopedUser').mockResolvedValue(created);
    });

    const provision = (email: string | null): Promise<Provision> => internals.provisionUser(asInvite(inviteDouble(email)), role, contextUser, iso);

    it('uses a user the database has and this process has not loaded: no user is created', async () => {
        db.PutUser(D, 'late@example.org'); // created by SQL after this process loaded its users
        db.Grant(D, INVITED_ROLE);
        expect(cache.Users.map((u) => u.ID)).toEqual([A]);

        const result = await provision('late@example.org');

        expect(result).toEqual({ success: true, userId: D, email: 'late@example.org', firstName: undefined, lastName: undefined });
        expect(createScopedUser).not.toHaveBeenCalled();
        expect(ensureRoleAndApp).toHaveBeenCalledTimes(1);
        expect(ensureRoleAndApp).toHaveBeenCalledWith(D, ROLE_ID, APP_ID, contextUser, iso);
        expect(cache.Users.map((u) => u.ID)).toEqual([A, D]); // loaded for the requests that follow
        expect(db.UserReadsByEmail).toEqual(["SELECT * FROM [__mj].[vwUsers] WHERE [Email] IN ('late@example.org')"]);
        expect(db.UnfilteredUserReads).toBe(0);
    });

    it('matches the address as the cache does: case and surrounding spaces ignored', async () => {
        db.PutUser(D, 'Late@Example.org');
        const result = await provision('  LATE@example.ORG ');
        expect(result.userId).toBe(D);
        expect(createScopedUser).not.toHaveBeenCalled();
    });

    it('reads the database even when the same address missed a moment ago', async () => {
        expect(await cache.FindUser({ Email: 'late@example.org' })).toBeUndefined(); // remembered as a miss
        db.PutUser(D, 'late@example.org');
        expect(await cache.FindUser({ Email: 'late@example.org' })).toBeUndefined(); // the remembered miss answers

        const result = await provision('late@example.org');

        expect(result.userId).toBe(D);
        expect(createScopedUser).not.toHaveBeenCalled();
    });

    it('asks for exactly that: the invite e-mail, IgnoreRecentMiss', async () => {
        const findUser = vi.spyOn(cache, 'FindUser');
        await provision('nobody@example.org');
        expect(findUser).toHaveBeenCalledTimes(1);
        expect(findUser).toHaveBeenCalledWith({ Email: 'nobody@example.org' }, { IgnoreRecentMiss: true });
    });

    it('creates the user, on the provider it was given, when neither the list nor the database has the address', async () => {
        const result = await provision('nobody@example.org');

        expect(result).toBe(created);
        expect(createScopedUser).toHaveBeenCalledTimes(1);
        // Match the invite by identity rather than a freshly built double: the double's ExpiresAt is Date.now()-based.
        expect(createScopedUser).toHaveBeenCalledWith(expect.objectContaining({ ID: inviteDouble('nobody@example.org').ID, Email: 'nobody@example.org' }), role, contextUser, iso);
        expect(ensureRoleAndApp).not.toHaveBeenCalled();
        expect(db.UserReadsByEmail).toHaveLength(2); // through the index, then by LOWER()
        expect(db.UnfilteredUserReads).toBe(0);
    });

    it('uses a user of the loaded list without a database read', async () => {
        const result = await provision('ADA@example.org');

        expect(result.userId).toBe(A);
        expect(createScopedUser).not.toHaveBeenCalled();
        expect(db.Statements).toEqual([]);
    });

    it('judges the user the database read returned by its roles: an account with a role an invite may not grant is refused', async () => {
        db.PutUser(D, 'staff@example.org');
        db.Grant(D, INVITED_ROLE);
        db.Grant(D, 'UI');

        const result = await provision('staff@example.org');

        expect(result.success).toBe(false);
        expect(result.error).toBe('This email matches an existing privileged account; magic-link provisioning was blocked.');
        expect(ensureRoleAndApp).not.toHaveBeenCalled();
        expect(createScopedUser).not.toHaveBeenCalled();
    });

    it('refuses an Owner the database read returned', async () => {
        db.PutUser(D, 'owner@example.org', 'Owner');

        const result = await provision('owner@example.org');

        expect(result.success).toBe(false);
        expect(ensureRoleAndApp).not.toHaveBeenCalled();
        expect(createScopedUser).not.toHaveBeenCalled();
    });

    it('an invite without an e-mail asks nothing and creates nothing', async () => {
        const findUser = vi.spyOn(cache, 'FindUser');
        const result = await provision(null);
        expect(result).toEqual({ success: false, error: 'Email-mode invite is missing an email address.' });
        expect(findUser).not.toHaveBeenCalled();
        expect(createScopedUser).not.toHaveBeenCalled();
    });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// ensureRoleAndApp: a failed read is a failed provisioning
// ─────────────────────────────────────────────────────────────────────────────────────────────────

type ViewRows = RunViewResult<Record<string, string>>;
const ok = (rows: Array<Record<string, string>>): ViewRows => ({ Success: true, Results: rows } as ViewRows);
const failed = (): ViewRows => ({ Success: false, Results: [], ErrorMessage: 'view read failed' } as ViewRows);

describe('MJ-132 ensureRoleAndApp', () => {
    it.each([
        ['the role read', [failed(), ok([])]],
        ['the application read', [ok([]), failed()]],
    ])('reports a failure, not a lost race, when %s fails, and writes nothing', async (_label, results) => {
        const iso = new FakeTransactionalProvider();
        vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue(results as Awaited<ReturnType<RunView['RunViews']>>);
        const { Internals } = newService();

        expect(await Internals.ensureRoleAndApp(A, ROLE_ID, APP_ID, contextUser, asProvider(iso))).toEqual({ Ok: false, LostInsertRace: false });
        expect(events.filter((e) => e.startsWith('save:'))).toEqual([]);
    });

    it('reads and writes through the provider it was given', async () => {
        const iso = new FakeTransactionalProvider();
        const providers: Array<RunView['ProviderToUse']> = [];
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView) {
            providers.push(this.ProviderToUse);
            return [ok([]), ok([])] as Awaited<ReturnType<RunView['RunViews']>>;
        });
        const { Internals } = newService();

        expect(await Internals.ensureRoleAndApp(A, ROLE_ID, APP_ID, contextUser, asProvider(iso))).toEqual({ Ok: true, LostInsertRace: false });
        expect(providers).toEqual([iso]);
        expect(events).toEqual(['save:MJ: User Roles', 'save:MJ: User Applications']);
    });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// RedeemInvite: one isolated transaction, the consume last, the use spent only on success
// ─────────────────────────────────────────────────────────────────────────────────────────────────

describe('MJ-132 RedeemInvite spends the use only when provisioning succeeds', () => {
    const NEW_EMAIL = 'new@example.org';
    const rawToken = MAGIC_LINK_TOKEN_PREFIX + 'token';
    let service: MagicLinkService;
    let internals: ServiceInternals;
    let globalBegin: MockInstance<() => Promise<void>>;
    let sign: MockInstance<MagicLinkKeyManager['Sign']>;
    let cacheSeed: MockInstance<UserCache['AddOrUpdateUser']>;
    /** Isolated-provider transaction depths seen by each `recordRedemption` call. */
    let depthsAtRecord: number[][];
    /** The invite the lookup returns, before the row's live use count is copied in. */
    let inviteTemplate: InviteDouble;
    let appRolesResult: ViewRows;
    let roleAndAppResults: ViewRows[];
    let appRolesProviders: Array<RunView['ProviderToUse']>;

    beforeEach(() => {
        const global = globalProvider();
        globalBegin = global.BeginTransaction;
        Metadata.Provider = global.Provider;
        ({ Service: service, Internals: internals } = newService());
        inviteTemplate = inviteDouble(NEW_EMAIL);
        appRolesResult = ok([{ ID: 'ar-1', RoleID: ROLE_ID }]);
        roleAndAppResults = [ok([{ ID: 'ur-1' }]), ok([{ ID: 'ua-1' }])];
        appRolesProviders = [];
        depthsAtRecord = [];

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, params: RunViewParams) {
            if (params.EntityName === 'MJ: Magic Link Invites') {
                const snapshot: InviteDouble = { ...inviteTemplate, UseCount: inviteRow.UseCount, MaxUses: inviteRow.MaxUses };
                return { Success: true, Results: [snapshot] } as Awaited<ReturnType<RunView['RunView']>>;
            }
            if (params.EntityName === 'MJ: Resource Types') {
                events.push(`read:${params.EntityName}`);
                return { Success: true, Results: [{ Name: 'Artifacts' }] } as Awaited<ReturnType<RunView['RunView']>>;
            }
            events.push(`read:${params.EntityName}`);
            appRolesProviders.push(this.ProviderToUse);
            return appRolesResult as Awaited<ReturnType<RunView['RunView']>>;
        });
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async () => roleAndAppResults as Awaited<ReturnType<RunView['RunViews']>>);
        vi.spyOn(internals, 'resolveProvisioningContextUser').mockReturnValue(contextUser);
        vi.spyOn(internals, 'isInviterActive').mockReturnValue(true);
        vi.spyOn(internals, 'recordRedemption').mockImplementation(async () => {
            events.push('record');
            depthsAtRecord.push(isoProviders.map((p) => p.TransactionDepth));
        });
        sign = vi.spyOn(MagicLinkKeyManager.Instance, 'Sign').mockReturnValue('signed-session-token');
        const addOrUpdate = cache.AddOrUpdateUser.bind(cache);
        cacheSeed = vi.spyOn(cache, 'AddOrUpdateUser').mockImplementation((user: UserInfo) => {
            events.push('cache-seed');
            addOrUpdate(user);
        });
    });

    const redeem = (): Promise<RedeemMagicLinkResult> => service.RedeemInvite(rawToken);
    const errorLines = (): string[] => vi.mocked(console.error).mock.calls.map((call) => call.map(String).join(' '));

    it('a failed provision rolls back: RollbackTransaction called, CommitTransaction not, result provisioning_failed', async () => {
        failSaves.add('MJ: User Roles');

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'provisioning_failed' }));
        expect(isoProviders).toHaveLength(1);
        expect(isoProviders[0].RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[0].CommitTransaction).not.toHaveBeenCalled();
        expect(inviteRow.UseCount).toBe(0);
        expect(committedRows).toEqual([]);
        expect(events).not.toContain('consume'); // provisioning failed, so nothing was spent
    });

    it('BeginTransaction is never called on Metadata.Provider; the consume and the provisioning run on one isolated provider', async () => {
        const result = await redeem();

        expect(result.success).toBe(true);
        expect(globalBegin).not.toHaveBeenCalled();
        expect(isoProviders).toHaveLength(1);
        expect(isoProviders[0].BeginTransaction).toHaveBeenCalledTimes(1);
        expect(committedRows).toEqual(['MJ: Users', 'MJ: User Roles', 'MJ: User Applications']);
        expect(inviteRow.UseCount).toBe(1);
    });

    it('the consume runs after provisioning, and only then is the transaction committed', async () => {
        await redeem();

        expect(events).toEqual([
            'read:MJ: Application Roles',
            'begin',
            'save:MJ: Users',
            'save:MJ: User Roles',
            'save:MJ: User Applications',
            'consume',
            'commit',
            'cache-seed',
            'release',
            'record',
        ]);
    });

    const paths: Array<[string, () => void, RedeemMagicLinkResult['errorCode'] | 'success']> = [
        ['lost', () => { inviteRow.Override = 'lost'; }, 'consumed'],
        ['failed', () => { inviteRow.Override = 'failed'; }, 'server_error'],
        ['provisioning_failed', () => { failSaves.add('MJ: Users'); }, 'provisioning_failed'],
        ['throw', () => { vi.spyOn(internals, 'provisionUser').mockRejectedValue(new Error('provisioning threw')); }, 'server_error'],
        ['commit-throws', () => { commitError = new Error('deadlock victim'); }, 'server_error'],
        ['success', () => undefined, 'success'],
    ];
    it.each(paths)('recordRedemption sees TransactionDepth 0 on the isolated provider on the %s path', async (_label, arrange, expected) => {
        arrange();

        const result = await redeem();

        expect(result.success ? 'success' : result.errorCode).toBe(expected);
        expect(isoProviders).toHaveLength(1);
        expect(depthsAtRecord).toEqual([[0]]);
        // Released once, after the transaction ended, and nothing touches the provider afterwards.
        expect(isoProviders[0].ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
        expect(events.slice(-2)).toEqual(['release', 'record']);
    });

    it('a resource-share anonymous invite redeemed through the transactional path signs a token whose mj_scopes[0].resourceType is the Resource Type name', async () => {
        db.PutUser(ANONYMOUS_USER_ID, 'anonymous@magic-link.local');
        await cache.Refresh(cacheProvider());
        inviteTemplate = inviteDouble(null, { IdentityMode: 'anonymous', Kind: 'resource-share', ResourceTypeID: RESOURCE_TYPE_ID, ResourceID: RESOURCE_ID });

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: true, token: 'signed-session-token' }));
        expect(events.indexOf('read:MJ: Resource Types')).toBeLessThan(events.indexOf('begin'));
        expect(isoProviders).toHaveLength(1);
        expect(isoProviders[0].CommitTransaction).toHaveBeenCalledTimes(1);
        expect(sign).toHaveBeenCalledTimes(1);
        const claims = sign.mock.calls[0][0] as MagicLinkJWTClaims; // Sign is generic over the claims; RedeemInvite passes BuildSessionClaims' result
        expect(claims.mj_scopes?.[0]).toEqual(expect.objectContaining({ resourceType: 'Artifacts', resourceId: RESOURCE_ID }));
        expect(claims.mj_anon).toBe(true);
        expect(events.slice(-2)).toEqual(['release', 'record']);
    });

    it('a disabled service refuses a non-resource-share invite before any transaction opens', async () => {
        const disabled = newService({ enabled: false });
        vi.spyOn(disabled.Internals, 'resolveProvisioningContextUser').mockReturnValue(contextUser);
        vi.spyOn(disabled.Internals, 'isInviterActive').mockReturnValue(true);
        vi.spyOn(disabled.Internals, 'recordRedemption').mockImplementation(async () => {
            events.push('record');
        });

        const result = await disabled.Service.RedeemInvite(rawToken);

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'invalid' }));
        expect(isoProviders).toEqual([]);
        expect(globalBegin).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
        expect(inviteRow.UseCount).toBe(0);
        expect(events).toEqual(['record']);
    });

    it('when commit, rollback and reset all reject, the isolated provider\'s entity-event batch is abandoned', async () => {
        const failingProvider = async (): Promise<object> => {
            const p = new FakeTransactionalProvider();
            p.CommitTransaction.mockImplementation(async () => {
                events.push('commit');
                throw new Error('deadlock victim'); // the transaction is left open: depth stays 1
            });
            p.RollbackTransaction.mockImplementation(async () => {
                events.push('rollback');
                throw new Error('connection reset');
            });
            p.ResetTransactionState.mockImplementation(async () => {
                events.push('reset');
                throw new Error('transaction lock unavailable');
            });
            isoProviders.push(p);
            return p;
        };
        isolated.create = failingProvider;

        // Commit path: the commit rejects, then the reset does.
        const committed = await redeem();
        // Rollback path: a lost consume rolls back, the rollback rejects, then the reset does. A fresh
        // row: the first transaction never settled, so the fake row still holds its use and its lock.
        inviteRow = new FakeInviteRow();
        inviteRow.Override = 'lost';
        const rolledBack = await redeem();

        expect(committed).toEqual(expect.objectContaining({ success: false, errorCode: 'server_error' }));
        expect(rolledBack).toEqual(expect.objectContaining({ success: false, errorCode: 'consumed' }));
        expect(sign).not.toHaveBeenCalled();
        expect(cacheSeed).not.toHaveBeenCalled();
        expect(isoProviders).toHaveLength(2);
        for (const p of isoProviders) {
            expect(p.ResetTransactionState).toHaveBeenCalledTimes(1);
            expect(p.ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
        }
        const [first, second] = [events.slice(0, events.indexOf('record') + 1), events.slice(events.indexOf('record') + 1)];
        expect(first.slice(-4)).toEqual(['commit', 'reset', 'release', 'record']);
        expect(second.slice(-4)).toEqual(['rollback', 'reset', 'release', 'record']);
    });

    it.each([
        ['lost', 'consumed'],
        ['failed', 'server_error'],
    ] as const)('a %s consume rolls back the provisioning', async (override, errorCode) => {
        inviteRow.Override = override;

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode }));
        expect(events).toContain('save:MJ: Users');
        expect(isoProviders[0].RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[0].CommitTransaction).not.toHaveBeenCalled();
        expect(committedRows).toEqual([]);
        expect(cacheSeed).not.toHaveBeenCalled();
        expect(sign).not.toHaveBeenCalled();
    });

    it('ensureRoleAndApp returns false when its RunViews fail, and the redemption rolls back', async () => {
        inviteTemplate = inviteDouble('ada@example.org'); // the cached user A
        roleAndAppResults = [failed(), ok([])];

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'provisioning_failed' }));
        expect(isoProviders[0].RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[0].CommitTransaction).not.toHaveBeenCalled();
        expect(inviteRow.UseCount).toBe(0);
    });

    it('ensureAppAccess runs outside the transaction; its failure is logged and the redemption continues', async () => {
        appRolesResult = failed();

        const result = await redeem();

        expect(result.success).toBe(true);
        expect(events.indexOf('read:MJ: Application Roles')).toBeLessThan(events.indexOf('begin'));
        expect(appRolesProviders).toEqual([RunView.Provider]); // the global provider, not the isolated one
        expect(errorLines().some((line) => line.includes('Could not read Application Roles'))).toBe(true);
    });

    it('CommitTransaction rejects: server_error, no token, no cache push', async () => {
        commitError = new Error('deadlock victim');

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'server_error' }));
        expect(result.token).toBeUndefined();
        expect(sign).not.toHaveBeenCalled();
        expect(cacheSeed).not.toHaveBeenCalled();
        expect(inviteRow.UseCount).toBe(0);
        expect(errorLines().some((line) => line.includes(INVITE_ID) && line.includes(NEW_EMAIL))).toBe(true);
    });

    it('a successful redemption commits once and only then seeds the UserCache', async () => {
        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: true, token: 'signed-session-token', email: NEW_EMAIL, applicationName: 'Portal' }));
        expect(isoProviders[0].CommitTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[0].RollbackTransaction).not.toHaveBeenCalled();
        expect(events.indexOf('commit')).toBeLessThan(events.indexOf('cache-seed'));
        expect(cacheSeed).toHaveBeenCalledTimes(1);
        expect(cache.UsersByEmail(NEW_EMAIL).map((u) => u.Email)).toEqual([NEW_EMAIL]);
    });

    it('a cache seed that throws after the commit still returns the committed redemption, with its token', async () => {
        cacheSeed.mockImplementation(() => {
            throw new Error('seed failed');
        });

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: true, token: 'signed-session-token', email: NEW_EMAIL }));
        expect(inviteRow.UseCount).toBe(1);
        expect(errorLines().some((line) => line.includes('seed failed'))).toBe(true);
    });

    it('when the per-user reload loaded the new user before the seed, the cache still holds one entry for it', async () => {
        // The commit delivers the `MJ: Users` save to UserCache, whose per-user reload (MJ-126) can
        // load the row before the redemption seeds it. The seed must replace that entry, not add one.
        afterCommit = () => {
            const reloaded = new UserInfo(Metadata.Provider, { ID: 'MJ: Users-0', Email: NEW_EMAIL, Name: NEW_EMAIL, Type: 'User', IsActive: true, UserRoles: [] });
            Array.prototype.push.call(cache.Users, reloaded); // as the reload's append leaves it
            cache.NoteUsersChanged();
        };

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: true, email: NEW_EMAIL }));
        expect(cache.Users.filter((u) => u.ID === 'MJ: Users-0')).toHaveLength(1);
        expect(cache.UsersByEmail(NEW_EMAIL)).toHaveLength(1);
        expect(cache.UserByID('MJ: Users-0')?.UserRoles.map((r) => r.RoleID)).toEqual([ROLE_ID]);
    });

    it('a multi-use invite whose provisioning failed can be redeemed again', async () => {
        inviteRow.MaxUses = 2;
        failSaves.add('MJ: Users');

        const first = await redeem();
        expect(first).toEqual(expect.objectContaining({ success: false, errorCode: 'provisioning_failed' }));
        expect(inviteRow.UseCount).toBe(0);

        const second = await redeem();
        expect(second.success).toBe(true);
        expect(inviteRow.UseCount).toBe(1);
    });

    it('N parallel redemptions of a multi-use invite with MaxUses M: exactly M succeed', async () => {
        const parallelRedemptions = 5; // more redemptions than uses, so some must lose
        const maxUses = 3;
        inviteRow.MaxUses = maxUses;
        inviteTemplate = inviteDouble('ada@example.org'); // an existing user, so the race is only on the invite row

        const results = await Promise.all(Array.from({ length: parallelRedemptions }, () => redeem()));

        expect(results.filter((r) => r.success)).toHaveLength(maxUses);
        expect(results.filter((r) => !r.success).map((r) => r.errorCode)).toEqual(['consumed', 'consumed']);
        expect(inviteRow.UseCount).toBe(maxUses);
        expect(isoProviders.every((p) => p.TransactionDepth === 0)).toBe(true);
    });

    it('completes the shared read before holding a transaction lease', async () => {
        const lookup = vi.spyOn(cache, 'FindUser').mockImplementationOnce(async () => {
            await Promise.resolve();
            events.push('lookup-finished');
            return undefined;
        });
        await redeem();
        expect(lookup).toHaveBeenCalledOnce();
        expect(events.filter(e => e === 'begin' || e === 'lookup-finished'))
            .toEqual(['lookup-finished', 'begin']);
    });

    it('the redemption lookup asks for the invite e-mail with IgnoreRecentMiss and ReportReadErrors', async () => {
        const findUser = vi.spyOn(cache, 'FindUser');
        await redeem();
        expect(findUser).toHaveBeenCalled();
        for (const call of findUser.mock.calls) {
            expect(call).toEqual([{ Email: NEW_EMAIL }, { IgnoreRecentMiss: true, ReportReadErrors: true }]);
        }
    });

    it('a failed invitee lookup returns server_error and opens no transaction', async () => {
        vi.spyOn(cache, 'FindUser').mockRejectedValueOnce(new Error('database read failed'));

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'server_error' }));
        expect(events).not.toContain('begin');
        expect(isoProviders).toEqual([]);
        expect(inviteRow.UseCount).toBe(0);
    });

    it('a second submit for a new user that lost the race reports consumed', async () => {
        let firstCommitDone!: () => void;
        const firstCommitted = new Promise<void>((resolve) => {
            firstCommitDone = resolve;
        });
        let firstUserTx: FakeTransactionalProvider | null = null;
        afterCommit = () => {
            db.PutUser('MJ: Users-0', NEW_EMAIL);
            db.Grant('MJ: Users-0', INVITED_ROLE);
            firstCommitDone();
        };
        onSave = async (entityName, _entity, tx) => {
            if (entityName !== 'MJ: Users') {
                return undefined;
            }
            if (!firstUserTx) {
                firstUserTx = tx;
                return undefined;
            }
            // Wait until the winning transaction commits the new user (just as the unique index lock does).
            await firstCommitted;
            throw new Error("Violation of UNIQUE KEY constraint 'UQ_User_Email'. Cannot insert duplicate key in object '__mj.User'.");
        };

        const results = await Promise.all([redeem(), redeem()]);

        expect(results.map((r) => (r.success ? 'success' : r.errorCode))).toEqual(['success', 'consumed']);
        expect(inviteRow.UseCount).toBe(1);
        expect(isoProviders).toHaveLength(3); // first winner, loser's rolled-back insert attempt, loser's fresh retry
        expect(isoProviders.every((p) => p.TransactionDepth === 0)).toBe(true);
    });

    it('a unique-key failure reported by Save() returning false also triggers the single retry', async () => {
        onSave = async (entityName, entity) => {
            if (entityName !== 'MJ: Users') {
                return undefined;
            }
            // Another process created the user and consumed the single-use invite concurrently.
            db.PutUser(D, NEW_EMAIL);
            db.Grant(D, INVITED_ROLE);
            inviteRow.UseCount = 1;
            entity.LatestResult = {
                CompleteMessage: "Cannot insert duplicate key row in object '__mj.User' with unique index 'UQ_User_Email'.",
            };
            return false;
        };

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'consumed' }));
        expect(inviteRow.UseCount).toBe(1);
        expect(isoProviders).toHaveLength(2);
        expect(isoProviders[0].RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[0].ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
        expect(isoProviders[1].RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(isoProviders[1].ReleaseIndependentInstance).toHaveBeenCalledTimes(1);
    });

    it('a PostgreSQL unique failure, recognised only by its typed violation, also triggers the single retry', async () => {
        onSave = async (entityName, entity) => {
            if (entityName !== 'MJ: Users') {
                return undefined;
            }
            db.PutUser(D, NEW_EMAIL);
            db.Grant(D, INVITED_ROLE);
            inviteRow.UseCount = 1;
            // PostgreSQL's caller-safe message names no key, so only the typed violation reads as a lost race.
            entity.LatestResult = {
                CompleteMessage: 'A User with this Email already exists.',
                ConstraintViolation: { Kind: 'unique', EntityName: 'MJ: Users', FieldNames: ['Email'], RelatedEntityName: null },
            };
            return false;
        };

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'consumed' }));
        expect(isoProviders).toHaveLength(2);
    });

    it('a double submit for an existing user lacking the role redeems both uses of a two-use link', async () => {
        inviteRow.MaxUses = 2;
        db.PutUser(D, NEW_EMAIL); // exists, without the invited role
        roleAndAppResults = [ok([]), ok([{ ID: 'ua-1' }])];
        let firstCommitDone!: () => void;
        const firstCommitted = new Promise<void>((resolve) => {
            firstCommitDone = resolve;
        });
        let roleSaves = 0;
        afterCommit = () => {
            roleAndAppResults = [ok([{ ID: 'ur-1' }]), ok([{ ID: 'ua-1' }])];
            firstCommitDone();
        };
        onSave = async (entityName, entity) => {
            if (entityName !== 'MJ: User Roles') {
                return undefined;
            }
            roleSaves += 1;
            if (roleSaves === 1) {
                return undefined;
            }
            await firstCommitted; // the unique index lock holds the second insert until the first commits
            entity.LatestResult = {
                CompleteMessage: 'A User Role with this User and Role already exists.',
                ConstraintViolation: { Kind: 'unique', EntityName: 'MJ: User Roles', FieldNames: ['UserID', 'RoleID'], RelatedEntityName: null },
            };
            return false;
        };

        const results = await Promise.all([redeem(), redeem()]);

        expect(results.map((r) => (r.success ? 'success' : r.errorCode))).toEqual(['success', 'success']);
        expect(inviteRow.UseCount).toBe(2);
        expect(isoProviders).toHaveLength(3); // the winner, the loser's rolled-back attempt, the loser's retry
        expect(isoProviders.every((p) => p.TransactionDepth === 0)).toBe(true);
    });

    it('a deadlock-victim failure on the new-user insert also triggers the single retry', async () => {
        onSave = async (entityName) => {
            if (entityName !== 'MJ: Users') {
                return undefined;
            }
            // SQL Server can pick the loser of a concurrent same-email insert as a deadlock victim (1205)
            // instead of reporting UQ_User_Email; the winner has committed the user and consumed the invite.
            db.PutUser(D, NEW_EMAIL);
            db.Grant(D, INVITED_ROLE);
            inviteRow.UseCount = 1;
            throw new Error('Transaction (Process ID 71) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.');
        };

        const result = await redeem();

        expect(result).toEqual(expect.objectContaining({ success: false, errorCode: 'consumed' }));
        expect(inviteRow.UseCount).toBe(1);
        expect(isoProviders).toHaveLength(2);
        expect(isoProviders.every((p) => p.TransactionDepth === 0)).toBe(true);
    });
});
