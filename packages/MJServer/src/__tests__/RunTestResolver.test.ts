import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { RunTestResolver } from '../resolvers/RunTestResolver.js';
import type { AppContext } from '../types.js';

// Vitest transpiles without the design metadata used for implicit GraphQL field types.
vi.mock('type-graphql', async importOriginal => {
    const decorator = () => () => undefined;
    return {
        ...await importOriginal<typeof import('type-graphql')>(),
        Field: decorator, Arg: decorator, ObjectType: decorator, Mutation: decorator,
        Query: decorator, Resolver: decorator, PubSub: decorator, Ctx: decorator,
    };
});
vi.mock('../generic/ResolverBase.js', () => ({ ResolverBase: class {} }));
vi.mock('../generic/FireAndForgetHeartbeat.js', () => ({ StartLivenessPulse: vi.fn() }));
vi.mock('@memberjunction/testing-engine', () => ({ TestEngine: {} }));

describe('test administration', () => {
    const resolver = new RunTestResolver();
    const context = { userPayload: { userRecord: { ID: 'user', Type: 'User' } } } as AppContext;

    it.each([true, false])('refuses test and suite execution before dispatch (background %s)', async background => {
        await expect(resolver.RunTest('test', true, undefined, undefined, undefined, background, undefined, context))
            .rejects.toThrow('Administrative access required');
        await expect(resolver.RunTestSuite('suite', true, undefined, false, undefined, undefined, undefined,
            undefined, undefined, background, undefined, context)).rejects.toThrow('Administrative access required');
    });

    it('guards status even before tracking is available', async () => {
        await expect(resolver.IsTestRunning('test', context)).rejects.toThrow('Administrative access required');
        await expect(resolver.IsTestRunning('test')).rejects.toThrow('Administrative access required');
    });
});
