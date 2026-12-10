// type-graphql decorators need the Reflect.metadata polyfill before the resolver is imported.
import 'reflect-metadata';
/**
 * Remote-operation progress events go to the subscription that opened the channel, and only when the
 * subscriber is the user who started the operation. The resolver's own `@Subscription` filter is
 * captured from the decorator call, so the test exercises the filter the server registers. (The
 * resolver's input classes rely on emitted decorator metadata that vitest does not produce, so the
 * schema-building decorators are stubbed.)
 */
import { describe, it, expect, vi } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

const subscriptionFilters = vi.hoisted(() => new Map<string, unknown>());
vi.mock('type-graphql', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const noop = () => () => undefined;
    return {
        ...actual,
        Field: noop,
        InputType: noop,
        ObjectType: noop,
        Resolver: noop,
        Mutation: noop,
        Arg: noop,
        Ctx: noop,
        PubSub: noop,
        Root: noop,
        Subscription: (_type: unknown, opts: { filter?: unknown }) => (_target: object, methodName: string) => {
            subscriptionFilters.set(methodName, opts?.filter);
        },
    };
});
import { BaseRemotableOperation } from '@memberjunction/core';
import { RemoteOperationEngineBase } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { AppContext } from '../types.js';

const routeOperationMock = vi.fn();
vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => ({ RouteOperation: routeOperationMock }),
}));

import { ExecuteRemoteOperationResolver } from '../resolvers/ExecuteRemoteOperationResolver.js';

const OWNER_ID = 'A0000000-0000-4000-8000-000000000001';
const OTHER_ID = 'A0000000-0000-4000-8000-000000000002';

type ProgressFilter = (data: { payload: Record<string, unknown>; args: Record<string, unknown>; context?: unknown }) => boolean;

function progressFilter(): ProgressFilter {
    const filter = subscriptionFilters.get('RemoteOperationProgress');
    expect(filter).toBeTypeOf('function');
    return filter as ProgressFilter;
}

function subscriber(userId: string | undefined): { userPayload: { userRecord?: { ID: string } } } {
    return { userPayload: userId ? { userRecord: { ID: userId } } : {} };
}

describe('ExecuteRemoteOperationResolver — progress subscription', () => {
    it('delivers a progress event only to the user who started the operation', () => {
        const filter = progressFilter();
        const payload = { ChannelId: 'ch-1', OwnerUserId: OWNER_ID, ProgressJSON: '{}' };

        expect(filter({ payload, args: { channelId: 'ch-1' }, context: subscriber(OWNER_ID) })).toBe(true);
        expect(filter({ payload, args: { channelId: 'ch-1' }, context: subscriber(OTHER_ID) })).toBe(false);
        expect(filter({ payload, args: { channelId: 'ch-1' }, context: subscriber(undefined) })).toBe(false);
        expect(filter({ payload, args: { channelId: 'ch-2' }, context: subscriber(OWNER_ID) })).toBe(false);
    });

    it('refuses an event that carries no owner', () => {
        const filter = progressFilter();
        const payload = { ChannelId: 'ch-1', ProgressJSON: '{}' };

        expect(filter({ payload, args: { channelId: 'ch-1' }, context: subscriber(OWNER_ID) })).toBe(false);
    });
});

describe('ExecuteRemoteOperationResolver — progress publishing', () => {
    it('stamps each published progress event with the user who started the operation', async () => {
        const key = 'test.progress-owner-op';
        class TestOp {}
        MJGlobal.Instance.ClassFactory.Register(BaseRemotableOperation, TestOp, key);
        vi.spyOn(RemoteOperationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(RemoteOperationEngineBase.Instance, 'IsInvokable').mockReturnValue({ Invokable: true });
        routeOperationMock.mockImplementation(async (_key: string, _input: unknown, opts: { onProgress?: (p: unknown) => void }) => {
            opts.onProgress?.({ Percent: 50 });
            return { Success: true, ResultCode: 'OK' };
        });
        const resolver = new ExecuteRemoteOperationResolver();
        (resolver as unknown as { GetUserFromPayload: () => unknown }).GetUserFromPayload = () => ({ ID: OWNER_ID, Email: 'owner@example.com' });
        const publish = vi.fn(async () => undefined);

        const result = await resolver.ExecuteRemoteOperation(
            { operationKey: key, inputJSON: '{}', progressChannelId: 'ch-1' } as never,
            { userPayload: {}, providers: [] } as unknown as AppContext,
            { publish } as unknown as PubSubEngine,
        );

        expect(result.success).toBe(true);
        const payload = (publish.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
        expect(payload).toMatchObject({ ChannelId: 'ch-1', OwnerUserId: OWNER_ID });
        // The stamped event reaches its owner's subscription.
        expect(progressFilter()({ payload, args: { channelId: 'ch-1' }, context: subscriber(OWNER_ID) })).toBe(true);
    });
});
