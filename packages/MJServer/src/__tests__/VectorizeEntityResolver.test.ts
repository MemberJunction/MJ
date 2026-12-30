import 'reflect-metadata';
import { vi } from 'vitest';
vi.mock('type-graphql', async (importOriginal) => {
    const decorator = () => () => undefined;
    return {
        ...await importOriginal<typeof import('type-graphql')>(),
        Field: decorator, Arg: decorator, ObjectType: decorator, Mutation: decorator,
        Query: decorator, Resolver: decorator, PubSub: decorator, Ctx: decorator,
    };
});
import { describe, it, expect, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import sql from 'mssql';
import { VectorizeEntityResolver } from '../resolvers/VectorizeEntityResolver.js';
import type { AppContext, ProviderInfo } from '../types.js';

const syncerCalls: number[] = [];

vi.mock('@memberjunction/ai-vector-sync', () => ({
    EntityVectorSyncer: class {
        constructor() {
            syncerCalls.push(1);
        }
        Config() {
            return Promise.resolve(undefined);
        }
        VectorizeEntity() {
            return Promise.resolve({ success: true, status: 'Completed' });
        }
    },
}));

vi.mock('../generic/PubSubManager.js', () => ({
    PubSubManager: { Instance: { Publish: vi.fn() } },
}));

function createAppContext(providers?: ProviderInfo[]): AppContext {
    return {
        dataSource: Object.create(sql.ConnectionPool.prototype) as sql.ConnectionPool,
        dataSources: [],
        providers: providers ?? [],
        userPayload: {
            email: 'test@example.com',
            sessionId: 'test-session',
            userRecord: Object.assign(new UserInfo(), { ID: 'owner', Type: 'Owner' }),
        },
    };
}

describe('VectorizeEntityResolver authorization and bounds', () => {
    beforeEach(() => {
        syncerCalls.length = 0;
    });

    it.each([0, -1, 0.5, NaN, Infinity, 501])('rejects batch size %s before constructing a pipeline', async size => {
        const result = await new VectorizeEntityResolver().VectorizeEntity('doc', 'entity', size, createAppContext());
        expect(result.Success).toBe(false);
        expect(syncerCalls).toHaveLength(0);
    });

    it('refuses ordinary users before starting work', async () => {
        const context = createAppContext();
        context.userPayload.userRecord = { ID: 'user', Type: 'User' };
        expect((await new VectorizeEntityResolver().VectorizeEntity('doc', 'entity', 50, context)).Success).toBe(false);
        expect(syncerCalls).toHaveLength(0);
    });

    it('starts vectorization for an Owner with valid batch size', async () => {
        const result = await new VectorizeEntityResolver().VectorizeEntity('doc-1', 'entity-1', 10, createAppContext());
        expect(result.Success).toBe(true);
        expect(result.Status).toBe('Started');
        expect(syncerCalls).toHaveLength(1);
    });
});
