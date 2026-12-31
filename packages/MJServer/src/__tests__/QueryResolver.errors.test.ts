import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { LimitsConfigResolver, MarkClientSafeRefusal, type DatabaseProviderBase, type RunQueryResult, type UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';
import { RunQueryResolver } from '../resolvers/QueryResolver.js';

vi.mock('type-graphql', async original => {
    const noop = () => () => undefined;
    return {
        ...await original<typeof import('type-graphql')>(),
        Resolver: noop, Query: noop, Mutation: noop, Subscription: noop, ObjectType: noop,
        InputType: noop, Field: noop, Arg: noop, Args: noop, Ctx: noop, Root: noop, PubSub: noop,
    };
});

const detail = 'provider diagnostic';
const failure: RunQueryResult = {
    QueryName: 'Example', QueryID: '', Success: false, Results: [{ detail }], ErrorMessage: detail,
    AppliedParameters: { detail }, ExecutionTime: 0, RowCount: 0, TotalRowCount: 0,
};
const provider = {
    RunQuery: async () => failure,
    RunQueries: async () => [failure, MarkClientSafeRefusal({ ...failure, ErrorMessage: 'Restricted' })],
    RunQueriesWithCacheCheck: async () => ({
        success: false, errorMessage: detail,
        results: [{ queryIndex: 0, status: 'error', errorMessage: detail, results: [{ detail }] }],
    }),
};
const userPayload = { email: 'tester@example.com', userRecord: { Email: 'tester@example.com' } as UserInfo } as UserPayload;
const context = {
    providers: [{ provider: provider as Partial<DatabaseProviderBase> as DatabaseProviderBase, type: 'Read-Write' }],
    userPayload,
} as AppContext;

describe('Query resolver failures', () => {
    const resolver = new RunQueryResolver();
    const message = 'The query failed. Details are in the server log.';

    it('refuses oversized batches before resolving individual items', async () => {
        const input = Array.from({ length: LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems + 1 }, () => ({ QueryName: 'Example' }));
        await expect(resolver.RunQueries(input, context)).rejects.toMatchObject({ Code: 'RESOURCE_LIMIT_EXCEEDED' });
    });

    it('omits failed rows and applied parameters', async () => {
        const output = await resolver.GetQueryDataByName('Example', context);
        expect(output.ErrorMessage).toBe(message);
        expect(JSON.stringify(output)).not.toContain(detail);
    });

    it('keeps only marked refusals in their own batch slot', async () => {
        const output = await resolver.RunQueries([{ QueryName: 'Example' }, { QueryName: 'Restricted' }], context);
        expect(output.map(item => item.ErrorMessage)).toEqual([message, 'Restricted']);
        expect(JSON.stringify(output)).not.toContain(detail);
    });

    it('redacts cache failures at both levels', async () => {
        const output = await resolver.RunQueriesWithCacheCheck([{ params: { QueryName: 'Example' } }], context);
        expect(output.errorMessage).toBe(message);
        expect(output.results[0].errorMessage).toBe(message);
        expect(JSON.stringify(output)).not.toContain(detail);
    });

    it('handles thrown provider errors without leaking details', async () => {
        vi.spyOn(provider, 'RunQuery').mockRejectedValueOnce(new Error(detail));
        expect((await resolver.GetQueryDataByName('Example', context)).ErrorMessage).toBe(message);
    });
});
