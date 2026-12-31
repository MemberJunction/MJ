import 'reflect-metadata';
import { afterEach, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import type { MJAPIKeyEntity, MJAPIKeyScopeEntity } from '@memberjunction/core-entities';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { GetAPIKeyEngine } from '@memberjunction/api-keys';
import type { AppContext } from '../types.js';
import { APIKeyResolver } from '../resolvers/APIKeyResolver.js';

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop, Mutation: noop, Query: noop, Subscription: noop, ObjectType: noop,
        InputType: noop, Field: noop, Arg: noop, Args: noop, Ctx: noop, PubSub: noop, Root: noop,
        Directive: noop, Authorized: noop, UseMiddleware: noop, createUnionType: () => class {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

afterEach(() => vi.restoreAllMocks());

function setup() {
    const user = new UserInfo(undefined, { ID: 'ace0d032-0f29-43d0-ad14-185eefecd506', Type: 'User' });
    const provider = new SQLServerDataProvider();
    const context = {
        userPayload: { userRecord: user, email: 'user@example.org', sessionId: 'test' },
        providers: [{ type: 'Read-Write', provider }],
    } as unknown as AppContext;
    vi.spyOn(provider, 'EntityByName').mockReturnValue(new EntityInfo({ Name: 'Orders' }));
    const scope = { Save: vi.fn().mockResolvedValueOnce(true) };
    vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(scope as Partial<MJAPIKeyScopeEntity> as MJAPIKeyScopeEntity);
    const engine = GetAPIKeyEngine();
    const create = vi.spyOn(engine, 'CreateAPIKey').mockResolvedValue({ Success: true, APIKeyId: 'new-key', RawKey: 'private' });
    const revoke = vi.spyOn(engine, 'RevokeAPIKey').mockResolvedValue(true);
    return { user, provider, context, scope, create, revoke, resolver: new APIKeyResolver() };
}

it.each(['false', 'throw'])('revokes the new key when a later scope fails with %s', async mode => {
    const { resolver, context, scope, revoke, user, provider } = setup();
    if (mode === 'throw') scope.Save.mockRejectedValueOnce(new Error('storage failure'));
    else scope.Save.mockResolvedValueOnce(false);
    const result = await resolver.CreateAPIKey({ Label: 'test', ScopeIDs: ['one', 'two'], ResourcePattern: 'Orders' }, context);
    expect(scope.Save).toHaveBeenCalledTimes(2);
    expect(scope).toMatchObject({ ResourcePattern: 'Orders' });
    expect(revoke).toHaveBeenCalledWith('new-key', user, provider);
    expect(result.Success).toBe(false);
    expect(result.Error).toContain('disabled');
    expect(result.RawKey).toBeUndefined();
});

it('requires exact resource scopes before minting a non-owner key', async () => {
    const { resolver, context, create } = setup();
    for (const ResourcePattern of [undefined, '*', 'Orders,Customers']) {
        const result = await resolver.CreateAPIKey({ Label: 'test', ScopeIDs: ['one'], ResourcePattern }, context);
        expect(result.Success).toBe(false);
    }
    expect(create).not.toHaveBeenCalled();
});

it('deletes the key if scope persistence and revocation both fail', async () => {
    const { resolver, context, provider, scope, revoke } = setup();
    scope.Save.mockReset().mockResolvedValue(false);
    revoke.mockResolvedValue(false);
    const key = { Load: vi.fn().mockResolvedValue(true), Delete: vi.fn().mockResolvedValue(true) };
    vi.mocked(provider.GetEntityObject)
        .mockResolvedValueOnce(scope as Partial<MJAPIKeyScopeEntity> as MJAPIKeyScopeEntity)
        .mockResolvedValueOnce(key as Partial<MJAPIKeyEntity> as MJAPIKeyEntity);
    const result = await resolver.CreateAPIKey({ Label: 'test', ScopeIDs: ['one'], ResourcePattern: 'Orders' }, context);
    expect(result.Success).toBe(false);
    expect(key.Load).toHaveBeenCalledWith('new-key');
    expect(key.Delete).toHaveBeenCalledOnce();
    expect(result.RawKey).toBeUndefined();
});
