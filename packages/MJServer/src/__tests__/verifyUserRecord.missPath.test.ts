import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { FindUserOptions } from '@memberjunction/generic-database-provider';

/**
 * MJ-126: On a `VerifyUserRecord` miss when `updateCacheWhenNotFound` is enabled, the server
 * checks the database for that single e-mail (`FindUser({ Email }, { IgnoreRecentMiss: true })`)
 * instead of calling `UserCache.Instance.Refresh`, while preserving the `updateCacheWhenNotFoundDelay`
 * ceiling and logging through `LogStatus`.
 */
const USER_D = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email, UserRoles: [] } as UserInfo;
}

const {
    cachedUsers,
    dbUsers,
    recentMisses,
    mockByEmail,
    mockFindUser,
    mockRefresh,
    mockLogError,
    mockLogStatus,
    mockConfig,
} = vi.hoisted(() => ({
    cachedUsers: [] as UserInfo[],
    dbUsers: [] as UserInfo[],
    recentMisses: new Set<string>(),
    mockByEmail: vi.fn<(email: string | null | undefined) => UserInfo[]>(),
    mockFindUser: vi.fn<(criteria: { ID?: string; Email?: string }, options?: FindUserOptions) => Promise<UserInfo | undefined>>(),
    mockRefresh: vi.fn<() => Promise<void>>(),
    mockLogError: vi.fn(),
    mockLogStatus: vi.fn(),
    mockConfig: {
        userHandling: {
            autoCreateNewUsers: false,
            newUserLimitedToAuthorizedDomains: false,
            newUserAuthorizedDomains: [] as string[],
            newUserRoles: ['UI'] as string[],
            updateCacheWhenNotFound: true,
            updateCacheWhenNotFoundDelay: 0,
        },
    },
}));

vi.mock('../config.js', () => ({ configInfo: mockConfig }));

vi.mock('@memberjunction/generic-database-provider', () => {
    const instance = {
        get Users(): UserInfo[] {
            return cachedUsers;
        },
        get BlankEmailUserIDs(): readonly string[] {
            return [];
        },
        UsersByEmail: mockByEmail,
        FindUser: mockFindUser,
        GetSystemUser: vi.fn(),
        Refresh: mockRefresh,
        SYSTEM_USER_ID: '00000000-0000-0000-0000-000000000001',
    };
    return {
        UserCache: class MockUserCache {
            public static get Instance() {
                return instance;
            }
            public static get Users(): UserInfo[] {
                return cachedUsers;
            }
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: mockLogError,
        LogStatus: mockLogStatus,
    };
});

vi.mock('../auth/initializeProviders.js', () => ({
    InitializeAuthProviders: vi.fn(),
    get initializeAuthProviders() {
        return this.InitializeAuthProviders;
    },
}));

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
vi.mock('type-graphql', () => ({ AuthorizationError: class AuthorizationError extends Error {} }));
vi.mock('@memberjunction/api-keys', () => ({ GetAPIKeyEngine: vi.fn() }));

import { VerifyUserRecord } from '../auth/index.js';

function normalizeEmail(email: string | null | undefined): string {
    return (email ?? '').trim().toLowerCase();
}

beforeEach(() => {
    cachedUsers.length = 0;
    dbUsers.length = 0;
    recentMisses.clear();
    mockConfig.userHandling.autoCreateNewUsers = false;
    mockConfig.userHandling.updateCacheWhenNotFound = true;
    mockConfig.userHandling.updateCacheWhenNotFoundDelay = 0;

    mockByEmail.mockReset().mockImplementation((email) => {
        const key = normalizeEmail(email);
        if (!key) return [];
        return cachedUsers.filter((u) => normalizeEmail(u.Email) === key);
    });

    mockFindUser.mockReset().mockImplementation(async (criteria, options) => {
        const key = normalizeEmail(criteria.Email);
        if (!key) return undefined;
        const cached = cachedUsers.find((u) => normalizeEmail(u.Email) === key);
        if (cached) return cached;
        if (!options?.IgnoreRecentMiss && recentMisses.has(key)) {
            return undefined;
        }
        const fromDb = dbUsers.find((u) => normalizeEmail(u.Email) === key);
        if (fromDb) {
            recentMisses.delete(key);
            cachedUsers.push(fromDb);
            return fromDb;
        }
        recentMisses.add(key);
        return undefined;
    });

    mockRefresh.mockReset().mockResolvedValue(undefined);
    mockLogError.mockReset();
    mockLogStatus.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('MJServer VerifyUserRecord miss path (MJ-126)', () => {
    const dataSource = {} as import('mssql').ConnectionPool;

    it('a user created elsewhere is found with single-row reads, and UserCache.Refresh is never called', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        // Simulate a prior lookup that missed just before another server created the user.
        recentMisses.add('late@example.org');
        const lateUser = makeUser(USER_D, 'late@example.org');
        dbUsers.push(lateUser);

        const resolved = await VerifyUserRecord('late@example.org', undefined, undefined, 'example.org', dataSource, true);

        expect(resolved).toBe(lateUser);
        expect(mockRefresh).not.toHaveBeenCalled();
        expect(mockFindUser).toHaveBeenCalledWith({ Email: 'late@example.org' }, { IgnoreRecentMiss: true });
        expect(mockLogStatus).toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('an address nobody has costs FindUser calls only (the second with IgnoreRecentMiss: true)', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        const resolved = await VerifyUserRecord('nobody@example.org', undefined, undefined, 'example.org', dataSource, true);

        expect(resolved).toBeUndefined();
        expect(mockRefresh).not.toHaveBeenCalled();
        expect(mockFindUser.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(mockFindUser.mock.calls[0]).toEqual([{ Email: 'nobody@example.org' }]);
        expect(mockFindUser.mock.calls[1]).toEqual([{ Email: 'nobody@example.org' }, { IgnoreRecentMiss: true }]);
        expect(mockLogStatus).toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalled();
    });

    it('the configured not-found delay is still honoured', async () => {
        vi.useFakeTimers();
        mockConfig.userHandling.updateCacheWhenNotFoundDelay = 50;

        let settled = false;
        const pending = VerifyUserRecord('nobody@example.org', undefined, undefined, 'example.org', dataSource, true)
            .then((result) => {
                settled = true;
                return result;
            });

        await vi.advanceTimersByTimeAsync(49);
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        const resolved = await pending;
        expect(settled).toBe(true);
        expect(resolved).toBeUndefined();
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('caps the configured not-found delay at 30000 ms', async () => {
        vi.useFakeTimers();
        mockConfig.userHandling.updateCacheWhenNotFoundDelay = 60_000;

        let settled = false;
        const pending = VerifyUserRecord('nobody@example.org', undefined, undefined, 'example.org', dataSource, true)
            .then((result) => {
                settled = true;
                return result;
            });

        await vi.advanceTimersByTimeAsync(29_999);
        expect(settled).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        const resolved = await pending;
        expect(settled).toBe(true);
        expect(resolved).toBeUndefined();
        expect(mockRefresh).not.toHaveBeenCalled();
    });
});
