import { describe, it, expect, vi } from 'vitest';

type ProgressFilter = (data: { payload: Record<string, unknown>; args: { channelId: string }; context?: unknown }) => boolean;

// The GraphQL schema is not under test — replace the decorators with no-ops, except @Subscription, whose
// options (including the live `filter`) are captured per method name.
const captured = vi.hoisted(() => new Map<string, { filter?: ProgressFilter }>());
vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator,
        Mutation: noopDecorator,
        Query: noopDecorator,
        Subscription: (_type: unknown, options: { filter?: ProgressFilter }) => (_target: unknown, methodName: string) => {
            captured.set(methodName, options);
        },
        ObjectType: noopDecorator,
        InputType: noopDecorator,
        Field: noopDecorator,
        Arg: noopDecorator,
        Ctx: noopDecorator,
        PubSub: noopDecorator,
        Root: noopDecorator,
        ID: class {},
    };
});

import '../resolvers/ExecuteRemoteOperationResolver.js';

/** The live `filter` registered on the RemoteOperationProgress subscription. */
function progressFilter(): ProgressFilter {
    const filter = captured.get('RemoteOperationProgress')?.filter;
    expect(filter).toBeTypeOf('function');
    return filter!;
}

const OWNER = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const ctxFor = (id?: string) => ({ userPayload: { userRecord: id ? { ID: id } : undefined } });

describe('ExecuteRemoteOperationResolver — progress subscription filter', () => {
    const payload = { ChannelId: 'chan-1', OwnerUserId: OWNER, ProgressJSON: '{}' };

    it('delivers progress only to the user who started the operation', () => {
        const filter = progressFilter();
        expect(filter({ payload, args: { channelId: 'chan-1' }, context: ctxFor(OWNER) })).toBe(true);
        expect(filter({ payload, args: { channelId: 'chan-1' }, context: ctxFor(OTHER) })).toBe(false);
    });

    it('fails closed with no subscriber identity, no owner, or another channel', () => {
        const filter = progressFilter();
        expect(filter({ payload, args: { channelId: 'chan-1' }, context: ctxFor() })).toBe(false);
        expect(filter({ payload: { ChannelId: 'chan-1', ProgressJSON: '{}' }, args: { channelId: 'chan-1' }, context: ctxFor(OWNER) })).toBe(false);
        expect(filter({ payload, args: { channelId: 'chan-2' }, context: ctxFor(OWNER) })).toBe(false);
    });
});
