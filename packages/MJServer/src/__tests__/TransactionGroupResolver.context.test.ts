import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ configInfo: { multiTenancy: { enabled: false, contextSource: 'header' } } }));

import { SetSystemUserLookup, GetSystemUserLookup, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { configInfo } from '../config.js';
import { TransactionOperationType, TransactionResolver } from '../resolvers/TransactionGroupResolver.js';
import type { AppContext } from '../types.js';

class ScopeCheckingResolver extends TransactionResolver {
    public readonly CheckScope = vi.fn<(scope: string, resource: string) => Promise<void>>();

    protected override async CheckAPIKeyScopeAuthorization(scope: string, resource: string): Promise<void> {
        await this.CheckScope(scope, resource);
    }
}

const batch = {
    Items: [
        { EntityName: 'Customers', OperationType: TransactionOperationType.Create, EntityObjectJSON: '{}' },
        { EntityName: 'Orders', OperationType: TransactionOperationType.Delete, EntityObjectJSON: '{}' },
    ],
};

function fixture() {
    const resolver = new ScopeCheckingResolver();
    const user = new UserInfo(null, {
        ID: 'user-1', Email: 'tester@example.test', UserRoles: [new UserRoleInfo({ Role: 'Admin' })],
    });
    const provider = new PostgreSQLDataProvider();
    const create = vi.spyOn(provider, 'CreateTransactionGroup');
    const context: AppContext = {
        dataSource: null,
        dataSources: [],
        userPayload: { userRecord: user, email: user.Email, sessionId: 'test' },
        providers: [{ type: 'Read-Write', provider }],
    };
    return { resolver, user, provider, context, create };
}

describe('Transaction request context', () => {
    const original = configInfo.multiTenancy;
    const originalLookup = GetSystemUserLookup();
    afterEach(() => {
        configInfo.multiTenancy = original;
        SetSystemUserLookup(originalLookup ?? undefined);
        vi.restoreAllMocks();
    });

    it.each([null, { ID: '' }, { ID: '   ' }])('requires an authenticated user before checking scopes (%j)', async record => {
        const { resolver, context, create } = fixture();
        context.userPayload.userRecord = record;
        await expect(resolver.ExecuteTransactionGroup(batch, context)).rejects.toThrow(/authenticated user/);
        expect(resolver.CheckScope).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('refuses missing, read-only, administrative and null providers before scope checks', async () => {
        const { resolver, context, provider, create } = fixture();
        const options: AppContext['providers'][] = [
            [], [{ type: 'Read-Only', provider }], [{ type: 'Admin', provider }], [{ type: 'Read-Write', provider: null }],
        ];
        for (const providers of options) {
            await expect(resolver.ExecuteTransactionGroup(batch, { ...context, providers })).rejects.toThrow(/read-write/);
        }
        expect(resolver.CheckScope).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('requires a valid tenant before checking scopes even for an administrator', async () => {
        configInfo.multiTenancy = { ...original, enabled: true, contextSource: 'header' };
        const { resolver, user, context, create } = fixture();
        await expect(resolver.ExecuteTransactionGroup(batch, context)).rejects.toThrow(/tenant context/);
        user.TenantContext = { Source: 'header', TenantID: 'bad tenant' };
        await expect(resolver.ExecuteTransactionGroup(batch, context)).rejects.toThrow(/tenant context/);
        expect(resolver.CheckScope).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('checks every item before creating the group', async () => {
        configInfo.multiTenancy = { ...original, enabled: true, contextSource: 'header' };
        const { resolver, user, context, create } = fixture();
        user.TenantContext = { Source: 'header', TenantID: 'tenant-a' };
        resolver.CheckScope.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('scope refused'));
        await expect(resolver.ExecuteTransactionGroup(batch, context)).rejects.toThrow('scope refused');
        expect(resolver.CheckScope.mock.calls).toEqual([['entity:create', 'Customers'], ['entity:delete', 'Orders']]);
        expect(create).not.toHaveBeenCalled();
    });

    it('uses the explicit request provider for the recognized service identity', async () => {
        configInfo.multiTenancy = { ...original, enabled: true };
        const { resolver, user, context, create } = fixture();
        SetSystemUserLookup(() => user);
        const readOnly = new PostgreSQLDataProvider();
        const readOnlyCreate = vi.spyOn(readOnly, 'CreateTransactionGroup');
        context.providers.unshift({ type: 'Read-Only', provider: readOnly });
        await expect(resolver.ExecuteTransactionGroup({ Items: [] }, context)).resolves.toMatchObject({ Success: true });
        expect(create).toHaveBeenCalledOnce();
        expect(readOnlyCreate).not.toHaveBeenCalled();
    });
});
