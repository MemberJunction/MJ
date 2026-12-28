import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_DATABASE_PLATFORM, type PlatformSQL } from '@memberjunction/core';
import { GraphQLDataProvider, GraphQLProviderConfigData } from '../graphQLDataProvider';
import { ConnectGraphQLClient } from '../config';
import { ResetGraphQLProviderSingleton } from './support/wireTestHarness';

function makeConfig(url = 'http://localhost:4000/', token = 'test-token'): GraphQLProviderConfigData {
    return new GraphQLProviderConfigData(token, url, 'ws://localhost:4000/');
}

function currentUserResponse(platform?: string | null): Response {
    const data: Record<string, unknown> = {
        CurrentUser: {
            ID: 'user-1',
            Name: 'Test User',
            Email: 'test@example.com',
            Roles: [],
        },
        CurrentUserTenantContext: null,
    };
    if (platform !== undefined) {
        data.CurrentDatabasePlatform = platform;
    }
    return new Response(JSON.stringify({ data }), {
        headers: { 'content-type': 'application/json' },
    });
}

describe('GraphQLDataProvider.PlatformKey (#5813)', () => {
    let fetchSpy: ReturnType<typeof vi.spyOn>;

    const orderBy: PlatformSQL = {
        default: 'Name ASC',
        sqlserver: '[OrderNumber] DESC',
        postgresql: '"created_at" DESC',
    };

    beforeEach(() => {
        ResetGraphQLProviderSingleton();
        fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ResetGraphQLProviderSingleton();
    });

    it('defaults to DEFAULT_DATABASE_PLATFORM before fetching server info', () => {
        const provider = new GraphQLDataProvider();
        expect(provider.PlatformKey).toBe(DEFAULT_DATABASE_PLATFORM);
    });

    it('batches CurrentDatabasePlatform in CurrentUserAndRoles and switches PlatformKey to postgresql', async () => {
        const provider = await ConnectGraphQLClient(makeConfig());
        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));

        await provider.RefreshCurrentUser();

        const body = JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body)) as { query: string };
        expect(body.query).toContain('CurrentDatabasePlatform');
        expect(provider.PlatformKey).toBe('postgresql');
        expect(provider.ResolveSQL(orderBy)).toBe('"created_at" DESC');
    });

    it('updates PlatformKey to sqlserver and falls back safely for unsupported values', async () => {
        const provider = await ConnectGraphQLClient(makeConfig());
        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe('postgresql');

        fetchSpy.mockResolvedValueOnce(currentUserResponse('sqlserver'));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe('sqlserver');
        expect(provider.ResolveSQL(orderBy)).toBe('[OrderNumber] DESC');

        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe('postgresql');

        fetchSpy.mockResolvedValueOnce(currentUserResponse('oracle'));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe(DEFAULT_DATABASE_PLATFORM);
    });

    it('preserves PlatformKey when CurrentDatabasePlatform is omitted from a response', async () => {
        const provider = await ConnectGraphQLClient(makeConfig());
        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));
        await provider.RefreshCurrentUser();

        fetchSpy.mockResolvedValueOnce(currentUserResponse(undefined));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe('postgresql');
    });

    it('resets PlatformKey when connecting to a different server URL, but preserves it on token refresh', async () => {
        const provider = await ConnectGraphQLClient(makeConfig('http://pg-host:4000/', 'token-1'));
        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));
        await provider.RefreshCurrentUser();
        expect(provider.PlatformKey).toBe('postgresql');

        await provider.Connect(makeConfig('http://pg-host:4000/', 'token-2'));
        expect(provider.PlatformKey).toBe('postgresql');

        await provider.Connect(makeConfig('http://sql-host:4000/', 'token-2'));
        expect(provider.PlatformKey).toBe(DEFAULT_DATABASE_PLATFORM);
    });

    it('isolates PlatformKey per GraphQLDataProvider instance across separate servers', async () => {
        const sqlProvider = await ConnectGraphQLClient(makeConfig('http://sql-host:4000/'));
        const pgProvider = new GraphQLDataProvider(true);
        await pgProvider.Connect(makeConfig('http://pg-host:4000/'));

        fetchSpy.mockResolvedValueOnce(currentUserResponse('sqlserver'));
        await sqlProvider.RefreshCurrentUser();

        fetchSpy.mockResolvedValueOnce(currentUserResponse('postgresql'));
        await pgProvider.RefreshCurrentUser();

        expect(sqlProvider.PlatformKey).toBe('sqlserver');
        expect(pgProvider.PlatformKey).toBe('postgresql');
        expect(sqlProvider.ResolveSQL(orderBy)).toBe('[OrderNumber] DESC');
        expect(pgProvider.ResolveSQL(orderBy)).toBe('"created_at" DESC');
    });
});
