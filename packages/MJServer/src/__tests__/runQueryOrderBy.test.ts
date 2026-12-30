import 'reflect-metadata';
import { describe, it, expect, vi } from 'vitest';

vi.mock('type-graphql', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    const noopDecorator = () => () => undefined;
    return {
        ...actual,
        Resolver: noopDecorator, Query: noopDecorator, Mutation: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, Root: noopDecorator, PubSub: noopDecorator,
    };
});

import type {
    DatabaseProviderBase,
    RunQueryOrderBy,
    RunQueryParams,
    RunQueryResult,
    RunQueryWithCacheCheckParams,
    RunQueriesWithCacheCheckResponse,
    UserInfo,
} from '@memberjunction/core';
import { RunQueryResolver, type RunQueryInput, type RunQueryWithCacheCheckInput } from '../resolvers/QueryResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const okQuery = (): RunQueryResult => ({
    Success: true,
    QueryID: 'q-1',
    QueryName: 'Q1',
    Results: [],
    RowCount: 0,
    TotalRowCount: 0,
    ExecutionTime: 0,
    ErrorMessage: '',
});

class TestRunQueryResolver extends RunQueryResolver {
    protected override async CheckAPIKeyScopeAuthorization(): Promise<void> {}
}

function makeHarness() {
    const calls: RunQueryParams[] = [];
    const provider = {
        Entities: [],
        RunQuery: async (params: RunQueryParams) => { calls.push(params); return okQuery(); },
        RunQueries: async (params: RunQueryParams[]) => { calls.push(...params); return params.map(okQuery); },
        RunQueriesWithCacheCheck: async (params: RunQueryWithCacheCheckParams[]) => {
            calls.push(...params.map(p => p.params));
            return { success: true, results: [] } as RunQueriesWithCacheCheckResponse;
        },
    } as unknown as DatabaseProviderBase;
    const userPayload = {
        email: 'tester@example.com',
        userRecord: { ID: 'u-1', Email: 'tester@example.com' } as UserInfo,
    } as UserPayload;
    const ctx = { providers: [{ provider, type: 'Read-Write' }], userPayload } as unknown as AppContext;
    const resolver = new TestRunQueryResolver();
    return { calls, ctx, resolver };
}

describe('RunQueryResolver — OrderBy forwarding across all GraphQL entry points (MJ#8310)', () => {
    const orderBy: RunQueryOrderBy[] = [
        { Field: 'Amount', Direction: 'DESC' },
        { Field: 'Name', Direction: 'ASC' },
    ];

    it('forwards OrderBy from all four single-query resolvers', async () => {
        const { calls, ctx, resolver } = makeHarness();

        await resolver.GetQueryData('q-1', ctx, undefined, undefined, undefined, 25, 0, undefined, undefined, undefined, undefined, orderBy);
        await resolver.GetQueryDataByName('Q1', ctx, undefined, undefined, undefined, 25, 0, undefined, undefined, undefined, undefined, orderBy);
        await resolver.GetQueryDataSystemUser('q-1', ctx, undefined, undefined, undefined, 25, 0, undefined, undefined, undefined, undefined, orderBy);
        await resolver.GetQueryDataByNameSystemUser('Q1', ctx, undefined, undefined, undefined, 25, 0, undefined, undefined, undefined, undefined, orderBy);

        expect(calls).toHaveLength(4);
        for (const call of calls) {
            expect(call.OrderBy).toEqual(orderBy);
        }
    });

    it('forwards OrderBy from RunQueries, RunQueriesSystemUser, and RunQueriesWithCacheCheck', async () => {
        const { calls, ctx, resolver } = makeHarness();

        const batchInput: RunQueryInput[] = [{ QueryID: 'q-1', MaxRows: 10, StartRow: 0, OrderBy: orderBy }];
        await resolver.RunQueries(batchInput, ctx);
        await resolver.RunQueriesSystemUser(batchInput, ctx);

        const cacheCheckInput: RunQueryWithCacheCheckInput[] = [{ params: { QueryID: 'q-1', OrderBy: orderBy } }];
        await resolver.RunQueriesWithCacheCheck(cacheCheckInput, ctx);

        expect(calls).toHaveLength(3);
        for (const call of calls) {
            expect(call.OrderBy).toEqual(orderBy);
        }
    });
});
