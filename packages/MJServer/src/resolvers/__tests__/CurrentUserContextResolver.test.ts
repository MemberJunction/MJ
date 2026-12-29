import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_DATABASE_PLATFORM, type DatabasePlatform } from '@memberjunction/core';

const mockResolveDbPlatformFromEnv = vi.fn<() => DatabasePlatform | undefined>();
const mockGetReadOnlyProvider = vi.fn<() => { PlatformKey?: DatabasePlatform | string | null } | null>();

vi.mock('@memberjunction/generic-database-provider', () => ({
    resolveDbPlatformFromEnv: () => mockResolveDbPlatformFromEnv(),
}));

vi.mock('../../util.js', () => ({
    GetReadOnlyProvider: () => mockGetReadOnlyProvider(),
}));

vi.mock('../../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        public async CheckAPIKeyScopeAuthorization(
            _scope: string,
            _resource: string,
            _userPayload: AppContext['userPayload'],
        ): Promise<void> {
            // Checked via spy in tests
        }
    },
}));

import { CurrentUserContextResolver } from '../CurrentUserContextResolver.js';
import type { AppContext } from '../../types.js';

function makeContext(): AppContext {
    return {
        providers: [],
        userPayload: {
            email: 'tester@example.com',
            userRecord: { ID: 'user-1', IsActive: true },
            sessionId: 'session-1',
        },
    } as unknown as AppContext;
}

describe('CurrentUserContextResolver.CurrentDatabasePlatform (#5813)', () => {
    let resolver: CurrentUserContextResolver;

    beforeEach(() => {
        vi.clearAllMocks();
        resolver = new CurrentUserContextResolver();
        mockResolveDbPlatformFromEnv.mockReturnValue(undefined);
        mockGetReadOnlyProvider.mockReturnValue(null);
    });

    it('returns postgresql when the active provider reports postgresql', async () => {
        mockGetReadOnlyProvider.mockReturnValue({ PlatformKey: 'postgresql' });
        const result = await resolver.CurrentDatabasePlatform(makeContext());
        expect(result).toBe('postgresql');
    });

    it('returns sqlserver when the active provider reports sqlserver', async () => {
        mockGetReadOnlyProvider.mockReturnValue({ PlatformKey: 'sqlserver' });
        const result = await resolver.CurrentDatabasePlatform(makeContext());
        expect(result).toBe('sqlserver');
    });

    it('falls back to DB_PLATFORM env and then DEFAULT_DATABASE_PLATFORM when no provider is present', async () => {
        mockResolveDbPlatformFromEnv.mockReturnValue('postgresql');
        expect(await resolver.CurrentDatabasePlatform(makeContext())).toBe('postgresql');

        mockResolveDbPlatformFromEnv.mockReturnValue(undefined);
        expect(await resolver.CurrentDatabasePlatform(makeContext())).toBe(DEFAULT_DATABASE_PLATFORM);
    });

    it('enforces user:read API key scope authorization', async () => {
        mockGetReadOnlyProvider.mockReturnValue({ PlatformKey: 'postgresql' });
        const authSpy = vi.spyOn(resolver, 'CheckAPIKeyScopeAuthorization');
        const ctx = makeContext();

        await resolver.CurrentDatabasePlatform(ctx);

        expect(authSpy).toHaveBeenCalledWith('user:read', '*', ctx.userPayload);
    });
});
