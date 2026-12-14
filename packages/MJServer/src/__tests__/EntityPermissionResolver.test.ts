import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from 'type-graphql';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';

const { mockAssertAPIKeyScopeForRequest, mockUsers } = vi.hoisted(() => ({
    mockAssertAPIKeyScopeForRequest: vi.fn(),
    mockUsers: [] as UserInfo[],
}));

vi.mock('../auth/APIKeyRequestScope.js', () => ({
    AssertAPIKeyScopeForRequest: mockAssertAPIKeyScopeForRequest,
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: {
            Instance: {
                get Users(): UserInfo[] {
                    return mockUsers;
                },
                GetSystemUser: () => ({ ID: 'sys-1', Email: 'system@example.com' } as unknown as UserInfo),
            },
        },
    };
});

import { EntityPermissionResolver } from '../resolvers/EntityPermissionResolver.js';

const TARGET_USER = {
    ID: '11111111-2222-3333-4444-555555555555',
    Email: 'target@example.com',
    IsActive: true,
} as unknown as UserInfo;

const CALLER_USER = {
    ID: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    Email: 'caller@example.com',
    IsActive: true,
} as unknown as UserInfo;

const SERVICE_USER = {
    ID: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff',
    Email: 'service@example.com',
    IsActive: true,
} as unknown as UserInfo;

function makeEntityInfo(name: string, canRead: boolean): EntityInfo {
    return {
        Name: name,
        GetUserPermisions: vi.fn(() => ({ CanRead: canRead })),
    } as unknown as EntityInfo;
}

function makeContext(userPayload: UserPayload): AppContext {
    const entities = new Map<string, EntityInfo>([
        ['MJ: Users', makeEntityInfo('MJ: Users', true)],
        ['MJ: API Keys', makeEntityInfo('MJ: API Keys', false)],
    ]);
    const provider = {
        EntityByName: vi.fn((name: string) => entities.get(name)),
    };
    return {
        dataSource: {} as AppContext['dataSource'],
        dataSources: [],
        providers: [
            {
                provider: provider as unknown as AppContext['providers'][0]['provider'],
                type: 'Read-Only',
            },
        ],
        userPayload,
    } as AppContext;
}

describe('EntityPermissionResolver.CheckEntityPermissionsSystemUser', () => {
    let resolver: EntityPermissionResolver;

    beforeEach(() => {
        vi.clearAllMocks();
        mockUsers.length = 0;
        mockUsers.push(TARGET_USER);
        resolver = new EntityPermissionResolver();
    });

    it('answers for the system user without an API key scope check', async () => {
        const ctx = makeContext({
            email: 'system@example.com',
            userRecord: { ID: 'sys-1', Email: 'system@example.com', IsActive: true } as unknown as UserInfo,
            sessionId: 'sys-session',
            isSystemUser: true,
        });

        const result = await resolver.CheckEntityPermissionsSystemUser(
            ['MJ: Users', 'MJ: API Keys', 'Missing Entity'],
            'TARGET@example.com',
            ctx
        );

        expect(mockAssertAPIKeyScopeForRequest).not.toHaveBeenCalled();
        expect(result).toEqual({
            Success: true,
            Results: [
                { EntityName: 'MJ: Users', CanRead: true },
                { EntityName: 'MJ: API Keys', CanRead: false },
                { EntityName: 'Missing Entity', CanRead: false },
            ],
        });
    });

    it('returns Success=false when the target UserEmail is not found', async () => {
        const ctx = makeContext({
            email: 'system@example.com',
            userRecord: { ID: 'sys-1', Email: 'system@example.com', IsActive: true } as unknown as UserInfo,
            sessionId: 'sys-session',
            isSystemUser: true,
        });

        const result = await resolver.CheckEntityPermissionsSystemUser(['MJ: Users'], 'unknown@example.com', ctx);

        expect(result).toEqual({
            Success: false,
            Results: [],
            ErrorMessage: 'User not found: unknown@example.com',
        });
    });

    it('answers for a scoped API key that carries the view:run scope', async () => {
        mockAssertAPIKeyScopeForRequest.mockResolvedValue(undefined);
        const ctx = makeContext({
            email: SERVICE_USER.Email,
            userRecord: SERVICE_USER,
            sessionId: 'service-session',
            isSystemUser: false,
            apiKeyId: 'key-id-1',
            apiKeyHash: 'sha256-service-key',
        });

        const result = await resolver.CheckEntityPermissionsSystemUser(
            ['MJ: Users', 'MJ: API Keys'],
            'target@example.com',
            ctx
        );

        expect(mockAssertAPIKeyScopeForRequest).toHaveBeenCalledTimes(1);
        expect(mockAssertAPIKeyScopeForRequest).toHaveBeenCalledWith(
            'sha256-service-key',
            'view:run',
            '*',
            SERVICE_USER,
            { endpoint: '/graphql', method: 'POST' }
        );
        expect(result).toEqual({
            Success: true,
            Results: [
                { EntityName: 'MJ: Users', CanRead: true },
                { EntityName: 'MJ: API Keys', CanRead: false },
            ],
        });
    });

    it('returns an AuthorizationError for a scoped API key without the view:run scope', async () => {
        mockAssertAPIKeyScopeForRequest.mockRejectedValue(
            new AuthorizationError("Access denied. This API key requires the 'view:run' scope for resource '*' to perform this operation.")
        );
        const ctx = makeContext({
            email: SERVICE_USER.Email,
            userRecord: SERVICE_USER,
            sessionId: 'service-session-no-scope',
            isSystemUser: false,
            apiKeyId: 'key-id-2',
            apiKeyHash: 'sha256-other-key',
        });

        await expect(
            resolver.CheckEntityPermissionsSystemUser(['MJ: Users'], 'target@example.com', ctx)
        ).rejects.toThrow(AuthorizationError);

        expect(mockAssertAPIKeyScopeForRequest).toHaveBeenCalledTimes(1);
    });

    it('is available only to the system user or a scoped API key', async () => {
        const ctx = makeContext({
            email: CALLER_USER.Email,
            userRecord: CALLER_USER,
            sessionId: 'session',
            isSystemUser: false,
        });

        await expect(
            resolver.CheckEntityPermissionsSystemUser(['MJ: Users'], 'target@example.com', ctx)
        ).rejects.toThrow(/Operation not permitted for this user/);

        expect(mockAssertAPIKeyScopeForRequest).not.toHaveBeenCalled();
    });

    it('returns an AuthorizationError when there is no user payload', async () => {
        const emptyCtx = {
            dataSource: {} as AppContext['dataSource'],
            dataSources: [],
            providers: [],
            userPayload: undefined as unknown as UserPayload,
        } as AppContext;

        await expect(
            resolver.CheckEntityPermissionsSystemUser(['MJ: Users'], 'target@example.com', emptyCtx)
        ).rejects.toThrow(/Operation not permitted for this user/);

        expect(mockAssertAPIKeyScopeForRequest).not.toHaveBeenCalled();
    });
});
