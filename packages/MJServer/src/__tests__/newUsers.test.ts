/**
 * Tests for the new-user provisioning flow:
 *
 *  - NewUserBase.createNewUser (auth/newUsers.ts): context-user resolution,
 *    field mapping, transactional role / application / application-entity
 *    provisioning, and every rollback path.
 *  - verifyUserRecord (auth/index.ts): the authorization gate in front of it —
 *    autoCreateNewUsers on/off, authorized-domain restrictions against the
 *    verified identity's email domain (including wildcards, suffix/prefix
 *    confusion, and a forged Origin), cache-refresh retry, and the UserRoles
 *    the created user is stamped with.
 *
 * Both production modules run unmodified; mocking happens at the package
 * boundaries (@memberjunction/core, generic-database-provider, core-entities)
 * plus the config module, matching unifiedAuth.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { FindUserOptions } from '@memberjunction/generic-database-provider';

// ─── Hoisted state ──────────────────────────────────────────────────────────
const {
    mockConfig,
    mockCacheUsers,
    mockSystemUserId,
    mockRefresh,
    mockCountUsersByEmail,
    mockFindUser,
    mockGetEntityObject,
    mockRunViewFn,
    mockLogError,
    mockLogStatus,
    mockBeginTransaction,
    mockCommitTransaction,
    mockRollbackTransaction,
    mockGlobalProviderCalls,
    mockCreateIsolatedProvider,
    mockGetDefaultApplicationsForNewUser,
    mockRolesArray,
    mockApplicationsArray,
} = vi.hoisted(() => {
    interface HoistedCacheUser {
        ID: string;
        Name: string;
        Email: string;
        Type: string;
        IsActive?: boolean;
    }
    return {
        mockConfig: {
            userHandling: {
                autoCreateNewUsers: true,
                newUserLimitedToAuthorizedDomains: false,
                newUserAuthorizedDomains: [] as string[],
                newUserRoles: ['UI'] as string[],
                updateCacheWhenNotFound: false,
                updateCacheWhenNotFoundDelay: 0,
                contextUserForNewUserCreation: 'system@test.com',
                CreateUserApplicationRecords: false,
                UserApplications: [] as string[],
            },
        },
        mockCacheUsers: [] as HoistedCacheUser[],
        // The system user's ID as the cache reports it. A well-formed UUID that matches NO fixture
        // below, so the resolver's system rung stays inert unless a test opts into it. Well-formed
        // matters: `UUIDsEqual` is a string compare with no shape check, so a malformed value here
        // would read as real data while being unrepresentable in the column it stands for.
        mockSystemUserId: { value: '00000000-0000-0000-0000-00000000d1f5' },
        mockRefresh: vi.fn(),
        mockCountUsersByEmail: vi.fn<(email: string) => Promise<number>>(),
        mockFindUser: vi.fn<(criteria: { Email?: string }, options?: FindUserOptions) => Promise<HoistedCacheUser | undefined>>(),
        mockGetEntityObject: vi.fn(),
        mockRunViewFn: vi.fn(),
        mockLogError: vi.fn(),
        mockLogStatus: vi.fn(),
        mockBeginTransaction: vi.fn(),
        mockCommitTransaction: vi.fn(),
        mockRollbackTransaction: vi.fn(),
        // Every call new-user creation makes on the SHARED Metadata.Provider. Must stay empty: a
        // transaction there nests into every concurrent request's (see CreateIsolatedProvider).
        mockGlobalProviderCalls: [] as string[],
        mockCreateIsolatedProvider: vi.fn(),
        mockGetDefaultApplicationsForNewUser: vi.fn(),
        mockRolesArray: [] as Array<{ ID: string; Name: string }>,
        mockApplicationsArray: [] as Array<{ ID: string; Name: string }>,
    };
});

// ─── Module mocks ───────────────────────────────────────────────────────────

vi.mock('../config.js', () => ({ configInfo: mockConfig }));

// The provider new-user creation must use: its own instance, so its transaction is its own.
vi.mock('../isolatedProvider.js', () => ({ CreateIsolatedProvider: mockCreateIsolatedProvider }));

vi.mock('@memberjunction/generic-database-provider', () => {
    const instance = {
        get Users() {
            return mockCacheUsers;
        },
        get SYSTEM_USER_ID() {
            return mockSystemUserId.value;
        },
        Refresh: mockRefresh,
        GetSystemUser: vi.fn(),
        /**
         * The real cache falls back to a database read on a miss. The stub answers from
         * the same array `Users` exposes, so these tests still describe the cache's behaviour.
         */
        FindUser: mockFindUser,
        CountUsersByEmail: mockCountUsersByEmail.mockImplementation(async (email: string) =>
            mockCacheUsers.filter(
                (u) => !!u.Email && u.Email.toLowerCase().trim() === email.toLowerCase().trim()
            ).length),
    };
    return {
        UserCache: class MockUserCache {
            static get Instance() {
                return instance;
            }
            static get Users() {
                return mockCacheUsers;
            }
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    // The shared global provider: records any use instead of doing anything.
    const globalProvider = {
        BeginTransaction: async () => { mockGlobalProviderCalls.push('BeginTransaction'); },
        CommitTransaction: async () => { mockGlobalProviderCalls.push('CommitTransaction'); },
        RollbackTransaction: async () => { mockGlobalProviderCalls.push('RollbackTransaction'); },
        Dialect: { BooleanLiteral: (value: boolean) => (value ? '1' : '0') },
    };
    class MockMetadata {
        public get Roles() {
            return mockRolesArray;
        }
        public get Applications() {
            return mockApplicationsArray;
        }
        public GetEntityObject(entityName: string, contextUser?: UserInfo): Promise<unknown> {
            mockGlobalProviderCalls.push(`GetEntityObject:${entityName}`);
            return mockGetEntityObject(entityName, contextUser);
        }
        static Provider = globalProvider;
    }
    class MockUserInfo {
        constructor(_provider: unknown, initData: Record<string, unknown>) {
            Object.assign(this, initData);
        }
    }
    class MockRunView {
        public static FromMetadataProvider(_provider: unknown): MockRunView {
            return new MockRunView();
        }
        public RunView(params: unknown, contextUser?: UserInfo): Promise<unknown> {
            return mockRunViewFn(params, contextUser);
        }
    }
    return {
        ...actual,
        Metadata: MockMetadata,
        UserInfo: MockUserInfo,
        RunView: MockRunView,
        LogError: mockLogError,
        LogStatus: mockLogStatus,
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        UserInfoEngine: {
            GetDefaultApplicationsForNewUser: mockGetDefaultApplicationsForNewUser,
        },
    };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        MJGlobal: {
            get Instance() {
                return {
                    ClassFactory: {
                        CreateInstance: <T>(cls: new () => T): T => new cls(),
                    },
                };
            },
        },
    };
});

vi.mock('../auth/initializeProviders.js', () => ({ InitializeAuthProviders: vi.fn(),
    get initializeAuthProviders() { return this.InitializeAuthProviders; } }));

vi.mock('@memberjunction/auth-providers', () => ({
    AuthProviderFactory: {
        get Instance() {
            return {
                getAllByIssuer: () => [],
                getByIssuer: () => undefined,
                getAllProviders: () => [],
                hasProviders: () => false,
            };
        },
    },
}));

vi.mock('mssql', () => ({ default: {} }));

vi.mock('type-graphql', () => ({
    AuthorizationError: class AuthorizationError extends Error {},
}));

vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: vi.fn(),
}));

// ─── Import after mocks ─────────────────────────────────────────────────────
import { NewUserBase } from '../auth/newUsers.js';
import { VerifyUserRecord } from '../auth/index.js';

// ─── Mock-entity plumbing ───────────────────────────────────────────────────

interface MockEntity {
    [key: string]: unknown;
    TestEntityName: string;
    NewRecord: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    GetAll: () => Record<string, unknown>;
    LatestResult: { CompleteMessage: string };
}

/** Entities handed out by the mocked Metadata.GetEntityObject, in creation order. */
let createdEntities: MockEntity[];
/** Per-entity-name Save() outcome; defaults to success. */
let saveBehavior: Record<string, () => boolean>;
/** Every GetEntityObject call: entity name + the contextUser it was scoped to. */
let getEntityObjectCalls: Array<{ entityName: string; contextUser: UserInfo | undefined }>;

let entitySeq = 0;

function makeMockEntity(entityName: string): MockEntity {
    const entity: MockEntity = {
        TestEntityName: entityName,
        ID: `${entityName}#${++entitySeq}`,
        NewRecord: vi.fn(),
        LatestResult: { CompleteMessage: `mock save failure for ${entityName}` },
        Save: vi.fn(async () => (saveBehavior[entityName] ?? (() => true))()),
        GetAll: (): Record<string, unknown> => {
            const out: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(entity)) {
                if (typeof value !== 'function' && key !== 'LatestResult' && key !== 'TestEntityName') {
                    out[key] = value;
                }
            }
            return out;
        },
    };
    return entity;
}

function entitiesOf(name: string): MockEntity[] {
    return createdEntities.filter((e) => e.TestEntityName === name);
}

/** The cache row for the configured context user; `CONTEXT_USER` is the same object, typed. */
const CONTEXT_USER_ROW = { ID: 'sys-1', Name: 'system@test.com', Email: 'system@test.com', Type: 'Owner', IsActive: true };
const CONTEXT_USER = CONTEXT_USER_ROW as unknown as UserInfo;

function resetConfig(): void {
    mockConfig.userHandling = {
        autoCreateNewUsers: true,
        newUserLimitedToAuthorizedDomains: false,
        newUserAuthorizedDomains: [],
        newUserRoles: ['UI'],
        updateCacheWhenNotFound: false,
        updateCacheWhenNotFoundDelay: 0,
        contextUserForNewUserCreation: 'system@test.com',
        CreateUserApplicationRecords: false,
        UserApplications: [],
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    resetConfig();
    createdEntities = [];
    getEntityObjectCalls = [];
    saveBehavior = {};
    entitySeq = 0;
    // defineProperty rather than assignment: one test replaces this with a throwing getter.
    Object.defineProperty(mockSystemUserId, 'value', {
        value: '00000000-0000-0000-0000-00000000d1f5',
        writable: true,
        configurable: true,
    });
    // The configured context user must be IN the cache: resolution reads the cache directly rather
    // than going through a UserByName stub that answered regardless of what the cache held.
    mockCacheUsers.length = 0;
    mockCacheUsers.push(CONTEXT_USER_ROW);

    mockRolesArray.length = 0;
    mockRolesArray.push({ ID: 'role-ui', Name: 'UI' }, { ID: 'role-dev', Name: 'Developer' });
    mockApplicationsArray.length = 0;
    mockApplicationsArray.push({ ID: 'app-crm', Name: ' CRM ' }, { ID: 'app-admin', Name: 'Admin' });

    mockGetEntityObject.mockImplementation(async (entityName: string, contextUser?: UserInfo) => {
        const entity = makeMockEntity(entityName);
        createdEntities.push(entity);
        getEntityObjectCalls.push({ entityName, contextUser });
        return entity;
    });
    mockRunViewFn.mockResolvedValue({ Success: true, Results: [] });
    mockFindUser.mockImplementation(async ({ Email }: { Email?: string }) =>
        mockCacheUsers.find((u) => {
            if (!u.Email || u.Email.trim() === '') {
                console.error(`SYSTEM METADATA ISSUE: User ${u.ID} has no email address`);
                return false;
            }
            return u.Email.toLowerCase().trim() === (Email ?? '').toLowerCase().trim();
        }));
    mockGetDefaultApplicationsForNewUser.mockReturnValue([]);

    mockGlobalProviderCalls.length = 0;
    mockCreateIsolatedProvider.mockImplementation(async () => ({
        BeginTransaction: mockBeginTransaction,
        CommitTransaction: mockCommitTransaction,
        RollbackTransaction: mockRollbackTransaction,
        Dialect: { BooleanLiteral: (value: boolean) => (value ? '1' : '0') },
        get Roles() {
            return mockRolesArray;
        },
        get Applications() {
            return mockApplicationsArray;
        },
        GetEntityObject: (entityName: string, contextUser?: UserInfo) => mockGetEntityObject(entityName, contextUser),
    }));
});

// ─── NewUserBase.createNewUser ──────────────────────────────────────────────

describe('NewUserBase.createNewUser', () => {
    const create = (first = 'Ada', last = 'Lovelace', email = 'ada@example.com') =>
        new NewUserBase().createNewUser(first, last, email);

    describe('provider isolation', () => {
        it('runs the whole provisioning on its own provider, never the shared Metadata.Provider', async () => {
            mockConfig.userHandling.CreateUserApplicationRecords = true;
            mockConfig.userHandling.UserApplications = ['CRM'];
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ EntityID: 'ent-1', Entity: 'Accounts' }] });

            const user = await create();

            expect(user).toBeTruthy();
            expect(mockCreateIsolatedProvider).toHaveBeenCalledTimes(1);
            expect(mockBeginTransaction).toHaveBeenCalledTimes(1);
            expect(mockCommitTransaction).toHaveBeenCalledTimes(1);
            // User, role, application and application-entity records all came from the isolated one.
            expect(getEntityObjectCalls.map((c) => c.entityName)).toEqual([
                'MJ: Users', 'MJ: User Roles', 'MJ: User Applications', 'MJ: User Application Entities',
            ]);
            expect(mockGlobalProviderCalls).toEqual([]);
        });

        it('rolls back on the isolated provider too, never the shared one', async () => {
            saveBehavior['MJ: Users'] = () => false;

            expect(await create()).toBeNull();
            expect(mockRollbackTransaction).toHaveBeenCalledTimes(1);
            expect(mockGlobalProviderCalls).toEqual([]);
        });
    });

    describe('context-user resolution', () => {
        it('uses the configured contextUserForNewUserCreation for every entity it creates', async () => {
            const user = await create();

            expect(user).not.toBeNull();
            expect(getEntityObjectCalls[0]).toEqual({ entityName: 'MJ: Users', contextUser: CONTEXT_USER });
            // Role records are scoped to the same creation context user
            for (const call of getEntityObjectCalls) {
                expect(call.contextUser).toBe(CONTEXT_USER);
            }
        });

        it('falls back to an Owner-typed cache user (case-insensitive, trimmed) when the configured user is missing', async () => {
            const owner = { ID: 'owner-9', Name: 'Fallback Owner', Email: 'owner@x.com', Type: '  OWNER  ', IsActive: true };
            mockCacheUsers.length = 0; // the configured user is absent from this deployment
            mockCacheUsers.push({ ID: 'u-1', Name: 'Plain', Email: 'p@x.com', Type: 'User', IsActive: true }, owner);

            const user = await create();

            expect(user).not.toBeNull();
            expect(mockLogError).toHaveBeenCalled(); // the miss is logged
            expect(getEntityObjectCalls[0].contextUser).toBe(owner as unknown as UserInfo);
        });

        it('returns null without opening a transaction when no context user can be resolved at all', async () => {
            mockCacheUsers.length = 0; // no configured user, no system user, no Owner
            mockCacheUsers.push({ ID: 'u-1', Name: 'Plain', Email: 'p@x.com', Type: 'User', IsActive: true });

            const user = await create();

            expect(user).toBeNull();
            expect(mockBeginTransaction).not.toHaveBeenCalled();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('returns undefined (outer catch) when context resolution throws', async () => {
            // A cache that cannot report its own system user id fails resolution outright.
            Object.defineProperty(mockSystemUserId, 'value', {
                get() {
                    throw new Error('cache exploded');
                },
                configurable: true,
            });

            const user = await create();

            expect(user).toBeUndefined();
            expect(mockLogError).toHaveBeenCalled();
        });
    });

    describe('user record construction', () => {
        it('maps the identity fields onto a NewRecord-ed MJ: Users entity', async () => {
            const user = await create('Grace', 'Hopper', 'grace@navy.mil');

            const userEntity = entitiesOf('MJ: Users')[0];
            expect(user as unknown).toBe(userEntity); // the saved entity itself is returned
            expect(userEntity.NewRecord).toHaveBeenCalledTimes(1);
            expect(userEntity.Name).toBe('grace@navy.mil'); // Name IS the email
            expect(userEntity.Email).toBe('grace@navy.mil');
            expect(userEntity.FirstName).toBe('Grace');
            expect(userEntity.LastName).toBe('Hopper');
            expect(userEntity.IsActive).toBe(true);
            expect(userEntity.Type).toBe('User');
            expect(userEntity.LinkedRecordType).toBe('None'); // default
            expect(userEntity.LinkedEntityID).toBeUndefined();
            expect(userEntity.LinkedEntityRecordID).toBeUndefined();
        });

        it('sets linked-record fields only when provided', async () => {
            await new NewUserBase().createNewUser('A', 'B', 'ab@x.com', 'Employee', 'ent-77', 'rec-88');

            const userEntity = entitiesOf('MJ: Users')[0];
            expect(userEntity.LinkedRecordType).toBe('Employee');
            expect(userEntity.LinkedEntityID).toBe('ent-77');
            expect(userEntity.LinkedEntityRecordID).toBe('rec-88');
        });

        it('rolls back and returns null when the user Save() fails — never a half-provisioned user', async () => {
            saveBehavior['MJ: Users'] = () => false;

            const user = await create();

            expect(user).toBeNull();
            expect(mockBeginTransaction).toHaveBeenCalledTimes(1);
            expect(mockRollbackTransaction).toHaveBeenCalledTimes(1);
            expect(mockCommitTransaction).not.toHaveBeenCalled();
            expect(entitiesOf('MJ: User Roles')).toHaveLength(0);
        });
    });

    describe('role assignment', () => {
        it('creates one saved MJ: User Roles record per configured role, inside the transaction', async () => {
            mockConfig.userHandling.newUserRoles = ['UI', 'Developer'];

            const user = await create();

            expect(user).not.toBeNull();
            const roleEntities = entitiesOf('MJ: User Roles');
            expect(roleEntities).toHaveLength(2);
            const userEntity = entitiesOf('MJ: Users')[0];
            expect(roleEntities[0].UserID).toBe(userEntity.ID);
            expect(roleEntities[0].RoleID).toBe('role-ui');
            expect(roleEntities[1].RoleID).toBe('role-dev');
            for (const roleEntity of roleEntities) {
                expect(roleEntity.Save).toHaveBeenCalledTimes(1);
            }
            expect(mockCommitTransaction).toHaveBeenCalledTimes(1);
        });

        it('skips unknown roles with a logged error but still commits (KNOWN GAP: role-name match is case-sensitive)', async () => {
            // md.Roles.find(r => r.Name === role) — 'ui' does NOT match the metadata
            // role 'UI'. A casing typo in mj.config silently yields a user with fewer
            // roles than intended. Pinned as documentation of the sharp edge.
            mockConfig.userHandling.newUserRoles = ['ui', 'Developer'];

            const user = await create();

            expect(user).not.toBeNull();
            const roleEntities = entitiesOf('MJ: User Roles');
            expect(roleEntities).toHaveLength(1);
            expect(roleEntities[0].RoleID).toBe('role-dev');
            expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Role ui not found'));
            expect(mockCommitTransaction).toHaveBeenCalledTimes(1);
        });

        it('rolls back everything when a role Save() fails', async () => {
            mockConfig.userHandling.newUserRoles = ['UI'];
            saveBehavior['MJ: User Roles'] = () => false;

            const user = await create();

            expect(user).toBeNull();
            expect(mockRollbackTransaction).toHaveBeenCalledTimes(1);
            expect(mockCommitTransaction).not.toHaveBeenCalled();
        });
    });

    describe('user application provisioning', () => {
        beforeEach(() => {
            mockConfig.userHandling.CreateUserApplicationRecords = true;
        });

        it('creates User Applications for explicitly configured app names (trimmed, case-insensitive)', async () => {
            mockConfig.userHandling.UserApplications = ['crm', 'ADMIN '];

            const user = await create();

            expect(user).not.toBeNull();
            const appEntities = entitiesOf('MJ: User Applications');
            expect(appEntities).toHaveLength(2);
            expect(appEntities[0].ApplicationID).toBe('app-crm');
            expect(appEntities[0].Sequence).toBe(0);
            expect(appEntities[0].IsActive).toBe(true);
            expect(appEntities[1].ApplicationID).toBe('app-admin');
            expect(appEntities[1].Sequence).toBe(1);
        });

        it('logs and skips configured app names that do not exist in metadata', async () => {
            mockConfig.userHandling.UserApplications = ['NoSuchApp', 'Admin'];

            const user = await create();

            expect(user).not.toBeNull();
            expect(entitiesOf('MJ: User Applications')).toHaveLength(1);
            expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('Application NoSuchApp not found'));
        });

        it('falls back to UserInfoEngine.GetDefaultApplicationsForNewUser when no apps are configured', async () => {
            mockConfig.userHandling.UserApplications = [];
            mockGetDefaultApplicationsForNewUser.mockReturnValue([{ ID: 'app-admin', Name: 'Admin' }]);

            const user = await create();

            expect(user).not.toBeNull();
            expect(mockGetDefaultApplicationsForNewUser).toHaveBeenCalledTimes(1);
            const appEntities = entitiesOf('MJ: User Applications');
            expect(appEntities).toHaveLength(1);
            expect(appEntities[0].ApplicationID).toBe('app-admin');
        });

        it('creates User Application Entities from the DefaultForNewUser view rows, using the dialect boolean literal', async () => {
            mockConfig.userHandling.UserApplications = ['Admin'];
            mockRunViewFn.mockResolvedValue({
                Success: true,
                Results: [
                    { EntityID: 'ent-cust', Entity: 'Customers' },
                    { EntityID: 'ent-ord', Entity: 'Orders' },
                ],
            });

            const user = await create();

            expect(user).not.toBeNull();
            expect(mockRunViewFn).toHaveBeenCalledWith(
                {
                    EntityName: 'MJ: Application Entities',
                    ExtraFilter: `ApplicationID = 'app-admin' AND DefaultForNewUser = 1`,
                },
                CONTEXT_USER,
            );
            const appEntity = entitiesOf('MJ: User Applications')[0];
            const uae = entitiesOf('MJ: User Application Entities');
            expect(uae).toHaveLength(2);
            expect(uae[0].UserApplicationID).toBe(appEntity.ID);
            expect(uae[0].EntityID).toBe('ent-cust');
            expect(uae[0].Sequence).toBe(0);
            expect(uae[1].EntityID).toBe('ent-ord');
            expect(uae[1].Sequence).toBe(1);
        });

        it('continues (and still commits) when the Application Entities view fails to load', async () => {
            mockConfig.userHandling.UserApplications = ['Admin'];
            mockRunViewFn.mockResolvedValue({ Success: false, Results: [], ErrorMessage: 'view blew up' });

            const user = await create();

            expect(user).not.toBeNull();
            expect(entitiesOf('MJ: User Application Entities')).toHaveLength(0);
            expect(mockCommitTransaction).toHaveBeenCalledTimes(1);
            expect(mockRollbackTransaction).not.toHaveBeenCalled();
        });

        it('rolls back when a User Application Entity Save() fails', async () => {
            mockConfig.userHandling.UserApplications = ['Admin'];
            mockRunViewFn.mockResolvedValue({ Success: true, Results: [{ EntityID: 'ent-1', Entity: 'X' }] });
            saveBehavior['MJ: User Application Entities'] = () => false;

            const user = await create();

            expect(user).toBeNull();
            expect(mockRollbackTransaction).toHaveBeenCalledTimes(1);
            expect(mockCommitTransaction).not.toHaveBeenCalled();
        });

        it('rolls back when a User Application Save() fails', async () => {
            mockConfig.userHandling.UserApplications = ['Admin'];
            saveBehavior['MJ: User Applications'] = () => false;

            const user = await create();

            expect(user).toBeNull();
            expect(mockRollbackTransaction).toHaveBeenCalledTimes(1);
        });
    });
});

// ─── verifyUserRecord (the authorization gate) ──────────────────────────────

describe('verifyUserRecord', () => {
    function addCacheUser(email: string): void {
        mockCacheUsers.push({ ID: `u-${email}`, Name: email, Email: email, Type: 'User' });
    }

    it('returns undefined when no email is supplied', async () => {
        const user = await VerifyUserRecord(undefined, 'A', 'B');

        expect(user).toBeUndefined();
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('returns the cached user, matching email case-insensitively and trimmed', async () => {
        addCacheUser('someone@example.com');

        const user = await VerifyUserRecord('  SomeOne@Example.COM  ', 'A', 'B');

        expect(user).toBeDefined();
        expect((user as unknown as { Email: string }).Email).toBe('someone@example.com');
        expect(mockGetEntityObject).not.toHaveBeenCalled(); // no creation for existing users
    });

    it('skips (and logs) cache entries with a blank email instead of matching them', async () => {
        mockCacheUsers.push({ ID: 'broken-1', Name: 'Broken', Email: '  ', Type: 'User' });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const user = await VerifyUserRecord('missing@example.com', undefined, undefined);

        expect(user).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('broken-1'));
    });

    it('refuses an email that several User records share instead of picking one, and creates no third', async () => {
        mockCacheUsers.push(
            { ID: 'dup-b', Name: 'Dup B', Email: 'dup@example.com', Type: 'User' },
            { ID: 'dup-a', Name: 'Dup A', Email: 'DUP@example.com ', Type: 'User' },
        );

        const user = await VerifyUserRecord('dup@example.com', 'Dup', 'User');

        expect(user).toBeUndefined();
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('refuses an email when one user is cached and a second duplicate exists only in the database', async () => {
        addCacheUser('split-dup@example.com');
        mockCountUsersByEmail.mockResolvedValueOnce(2);

        const user = await VerifyUserRecord('split-dup@example.com', 'Split', 'Dup');

        expect(mockCountUsersByEmail).toHaveBeenCalledWith('split-dup@example.com');
        expect(user).toBeUndefined();
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('skips CountUsersByEmail when checkDatabaseDuplicates is false', async () => {
        addCacheUser('unbound@example.com');

        const user = await VerifyUserRecord('unbound@example.com', 'Unbound', 'User', undefined, undefined, true, false);

        expect(mockCountUsersByEmail).not.toHaveBeenCalled();
        expect(user?.Email).toBe('unbound@example.com');
    });

    describe('autoCreateNewUsers gate', () => {
        it('does NOT create a user when autoCreateNewUsers is false', async () => {
            mockConfig.userHandling.autoCreateNewUsers = false;

            const user = await VerifyUserRecord('new@example.com', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('does NOT create a user when firstName or lastName is missing', async () => {
            const missingFirst = await VerifyUserRecord('new@example.com', undefined, 'User');
            const missingLast = await VerifyUserRecord('new@example.com', 'New', undefined);

            expect(missingFirst).toBeUndefined();
            expect(missingLast).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('creates the user when enabled and domains are unrestricted, stamping config roles onto the returned UserInfo', async () => {
            mockConfig.userHandling.newUserRoles = ['UI', 'Developer'];

            const user = await VerifyUserRecord('new@example.com', 'New', 'User');

            expect(user).toBeDefined();
            const stamped = user as unknown as { Email: string; UserRoles: Array<{ Role: string; RoleID: string; UserID: string }> };
            expect(stamped.Email).toBe('new@example.com');
            expect(stamped.UserRoles).toEqual([
                { UserID: entitiesOf('MJ: Users')[0].ID, Role: 'UI', RoleID: 'role-ui' },
                { UserID: entitiesOf('MJ: Users')[0].ID, Role: 'Developer', RoleID: 'role-dev' },
            ]);
            // The new user joins the shared cache so subsequent requests resolve it
            expect(mockCacheUsers.some((u) => u.Email === 'new@example.com')).toBe(true);
        });

        it('returns undefined when the underlying createNewUser fails', async () => {
            saveBehavior['MJ: Users'] = () => false;

            const user = await VerifyUserRecord('new@example.com', 'New', 'User');

            expect(user).toBeUndefined();
            // The cache is no longer empty at rest (it holds the configured context user), so
            // assert the thing that actually matters: the failed user was not added to it.
            expect(mockCacheUsers.some((u) => u.Email === 'new@example.com')).toBe(false);
        });
    });

    describe('authorized-domain restrictions', () => {
        beforeEach(() => {
            mockConfig.userHandling.newUserLimitedToAuthorizedDomains = true;
            mockConfig.userHandling.newUserAuthorizedDomains = ['example.com'];
        });

        it('creates the user when the email domain is authorized', async () => {
            const user = await VerifyUserRecord('new@example.com', 'New', 'User');

            expect(user).toBeDefined();
            expect(entitiesOf('MJ: Users')).toHaveLength(1);
        });

        it('does NOT create when the email domain is not authorized', async () => {
            const user = await VerifyUserRecord('new@evil.com', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('creates when restricted and no request Origin is supplied, if the email domain is authorized', async () => {
            const user = await VerifyUserRecord('new@example.com', 'New', 'User', undefined);

            expect(user).toBeDefined();
            expect(entitiesOf('MJ: Users')).toHaveLength(1);
        });

        it('does NOT create when a forged Origin is authorized but the email domain is not', async () => {
            const user = await VerifyUserRecord('new@evil.com', 'New', 'User', 'example.com');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('matches email domains case-insensitively', async () => {
            const user = await VerifyUserRecord('new@EXAMPLE.COM', 'New', 'User');

            expect(user).toBeDefined();
        });

        it('supports wildcard patterns for email subdomains', async () => {
            mockConfig.userHandling.newUserAuthorizedDomains = ['*.example.com'];

            const user = await VerifyUserRecord('new@mail.example.com', 'New', 'User');

            expect(user).toBeDefined();
        });

        it('does NOT match the apex against "*.example.com" (pattern is matched in full)', async () => {
            mockConfig.userHandling.newUserAuthorizedDomains = ['*.example.com'];

            const user = await VerifyUserRecord('new@example.com', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('rejects prefix confusion: "*.example.com" does not match "evilexample.com" (dot is escaped)', async () => {
            mockConfig.userHandling.newUserAuthorizedDomains = ['*.example.com'];

            const user = await VerifyUserRecord('new@evilexample.com', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('rejects suffix confusion: the pattern is anchored, so "example.com.evil.com" is not authorized', async () => {
            const user = await VerifyUserRecord('new@example.com.evil.com', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });

        it('rejects "evilexample.com" against the plain "example.com" pattern (anchored at both ends)', async () => {
            const user = await VerifyUserRecord('x@evilexample.com', 'New', 'User');

            expect(user).toBeUndefined();
        });

        it('does NOT create when the identity has no email domain (username-only IdP)', async () => {
            const user = await VerifyUserRecord('bare-username', 'New', 'User');

            expect(user).toBeUndefined();
            expect(mockGetEntityObject).not.toHaveBeenCalled();
        });
    });

    describe('cache-refresh retry', () => {
        it('looks up the user in the database once with IgnoreRecentMiss and retries when updateCacheWhenNotFound is set', async () => {
            mockConfig.userHandling.autoCreateNewUsers = false;
            mockConfig.userHandling.updateCacheWhenNotFound = true;
            mockConfig.userHandling.updateCacheWhenNotFoundDelay = 0;
            mockFindUser.mockImplementation(async ({ Email }, options) => {
                if (options?.IgnoreRecentMiss && Email === 'late@example.com') {
                    addCacheUser('late@example.com');
                }
                return mockCacheUsers.find((u) => u.Email.toLowerCase().trim() === (Email ?? '').toLowerCase().trim());
            });
            const dataSource = {} as unknown as import('mssql').ConnectionPool;

            const user = await VerifyUserRecord('late@example.com', undefined, undefined, undefined, dataSource);

            expect(user).toBeDefined();
            expect((user as unknown as { Email: string }).Email).toBe('late@example.com');
            expect(mockRefresh).not.toHaveBeenCalled();
            expect(mockFindUser).toHaveBeenCalledWith({ Email: 'late@example.com' }, { IgnoreRecentMiss: true });
            expect(mockFindUser.mock.calls.filter((call) => call[1]?.IgnoreRecentMiss)).toHaveLength(1); // no infinite retry loop
        });

        it('gives up after one IgnoreRecentMiss lookup when the user still is not found', async () => {
            mockConfig.userHandling.autoCreateNewUsers = false;
            mockConfig.userHandling.updateCacheWhenNotFound = true;
            const dataSource = {} as unknown as import('mssql').ConnectionPool;

            const user = await VerifyUserRecord('never@example.com', undefined, undefined, undefined, dataSource);

            expect(user).toBeUndefined();
            expect(mockRefresh).not.toHaveBeenCalled();
            expect(mockFindUser).toHaveBeenCalledWith({ Email: 'never@example.com' }, { IgnoreRecentMiss: true });
            expect(mockFindUser.mock.calls.filter((call) => call[1]?.IgnoreRecentMiss)).toHaveLength(1);
        });
    });
});
