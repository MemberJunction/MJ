import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

/**
 * MJ-125: `VerifyUserRecord` resolves cached users through `UserCache.Instance.UsersByEmail`
 * instead of scanning `UserCache.Instance.Users` and logs `BlankEmailUserIDs`. Duplicate emails are
 * refused rather than resolved by the lowest ID (#6107: an email alone cannot say which record a
 * login belongs to).
 */
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const D = '44444444-4444-4444-8444-444444444444';

function makeUser(id: string, email: string): UserInfo {
    return { ID: id, Email: email, Name: email, UserRoles: [] } as UserInfo;
}

const {
    mockByEmail,
    mockBlankEmailIDs,
    mockFindUser,
    mockLogError,
    mockConfig,
} = vi.hoisted(() => ({
    mockByEmail: vi.fn<(email: string | null | undefined) => UserInfo[]>(),
    mockBlankEmailIDs: { value: [] as string[] },
    mockFindUser: vi.fn<() => Promise<UserInfo | undefined>>(),
    mockLogError: vi.fn(),
    mockConfig: {
        userHandling: {
            autoCreateNewUsers: false,
            newUserLimitedToAuthorizedDomains: false,
            newUserAuthorizedDomains: [] as string[],
            newUserRoles: ['UI'] as string[],
            updateCacheWhenNotFound: false,
            updateCacheWhenNotFoundDelay: 0,
        },
    },
}));

vi.mock('../config.js', () => ({ configInfo: mockConfig }));

vi.mock('@memberjunction/generic-database-provider', () => {
    const instance = {
        get Users(): UserInfo[] {
            throw new Error('UserCache.Users must not be read by VerifyUserRecord');
        },
        get BlankEmailUserIDs(): readonly string[] {
            return mockBlankEmailIDs.value;
        },
        UsersByEmail: mockByEmail,
        FindUser: mockFindUser,
        GetSystemUser: vi.fn(),
        Refresh: vi.fn(),
        SYSTEM_USER_ID: '00000000-0000-0000-0000-000000000001',
    };
    return {
        UserCache: class MockUserCache {
            public static get Instance() {
                return instance;
            }
            public static get Users(): UserInfo[] {
                throw new Error('UserCache.Users must not be read by VerifyUserRecord');
            }
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: mockLogError,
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

beforeEach(() => {
    mockByEmail.mockReset().mockReturnValue([]);
    mockBlankEmailIDs.value = [];
    mockFindUser.mockReset().mockResolvedValue(undefined);
    mockLogError.mockReset();
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('MJServer VerifyUserRecord (MJ-125)', () => {
    it('VerifyUserRecord asks UsersByEmail and never reads UserCache.Users', async () => {
        const grace = makeUser(B, 'Grace@Example.org');
        mockByEmail.mockReturnValue([grace]);

        const resolved = await VerifyUserRecord('GRACE@example.org', 'Grace', 'Hopper', 'example.org', undefined, false);

        expect(resolved).toBe(grace);
        expect(mockByEmail).toHaveBeenCalledWith('GRACE@example.org');
        expect(mockFindUser).not.toHaveBeenCalled();
    });

    it('two users with one address: refuses the login instead of picking one, and logs AMBIGUOUS LOGIN REFUSED', async () => {
        const userA = makeUser(A, 'SHARED@example.org');
        const userD = makeUser(D, 'shared@example.org');
        mockByEmail.mockReturnValue([userA, userD]);

        const resolved = await VerifyUserRecord('shared@example.org', 'S', 'U', 'example.org', undefined, false);

        expect(resolved).toBeUndefined();
        expect(mockFindUser).not.toHaveBeenCalled();
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining('AMBIGUOUS LOGIN REFUSED'));
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining(A));
        expect(mockLogError).toHaveBeenCalledWith(expect.stringContaining(D));
    });

    it('logs SYSTEM METADATA ISSUE for each ID in BlankEmailUserIDs', async () => {
        mockBlankEmailIDs.value = ['broken-1', 'broken-2'];
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const resolved = await VerifyUserRecord('missing@example.org', undefined, undefined, undefined, undefined, false);

        expect(resolved).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith('SYSTEM METADATA ISSUE: User broken-1 has no email address');
        expect(errorSpy).toHaveBeenCalledWith('SYSTEM METADATA ISSUE: User broken-2 has no email address');
    });
});
