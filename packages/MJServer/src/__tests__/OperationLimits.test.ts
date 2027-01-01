import { createServer } from 'node:http';
import { buildSchema, GraphQLError, parse, validate } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import buildApolloServer from '../apolloServer/index.js';
import { GetOrCreateReadLimits } from '@memberjunction/generic-database-provider';
import { LimitsConfigResolver } from '@memberjunction/core';
import { CreateOperationLimitRules, type OperationLimits } from '../apolloServer/OperationLimits.js';

vi.mock('../config.js', () => ({ enableIntrospection: false, configInfo: { graphqlQueryLimits: { MaxAliases: 1 } } }));
vi.mock('../auth/impersonationGuard.js', () => ({ CreateImpersonationApolloPlugin: () => ({}) }));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogStatus: vi.fn() };
});
vi.mock('../generic/columnarWireFormat.js', () => ({ StringifyGraphQLResult: JSON.stringify }));
vi.mock('../apolloServer/formatError.js', () => ({ StripSQLFromGraphQLError: (error: GraphQLError) => error }));

const schema = buildSchema('type Query { nested: Query value: String }');

function check(query: string, limits?: Partial<OperationLimits>) {
    return validate(schema, parse(query), CreateOperationLimitRules(limits));
}

describe('CreateOperationLimitRules', () => {
    it('counts literal batch items across 50 aliased reads, including fragment spreads', () => {
        const reads = Array.from({ length: 49 }, (_, i) => `a${i}: RunView`).join(' ');
        const query = (items: string) => `{ ${reads} ...Batch } fragment Batch on Query { last: RunViews(input: [${items}]) }`;
        const items = Array.from({ length: 51 }, () => '1').join(',');
        expect(check(query(items))).toHaveLength(0);
        expect(check(query(`${items},2`))[0].extensions.code).toBe('OPERATION_LIMIT_EXCEEDED');
    });

    it('treats MaxBatchItems of 0 as no batch limit', () => {
        LimitsConfigResolver.Instance.RegisterMjConfigLimits({ ResourceGuards: { MaxBatchItems: 0 } });
        try {
            expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(0);
            expect(check('{ RunView }')).toHaveLength(0);
            const items = Array.from({ length: 500 }, () => '1').join(',');
            expect(check(`{ RunViews(input: [${items}]) }`)).toHaveLength(0);
        } finally {
            LimitsConfigResolver.Instance.ClearMjConfigLimits();
        }
    });

    it('shares a budget across async root resolvers and isolates concurrent operations', async () => {
        const apollo = buildApolloServer({
            typeDefs: 'type Query { RunViews: Boolean }',
            rootValue: {
                async RunViews() {
                    await Promise.resolve();
                    GetOrCreateReadLimits().ChargeBatchItems(52);
                    return true;
                },
            },
        }, { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } });
        await apollo.start();
        try {
            const results = await Promise.all([1, 2].map(() => apollo.executeOperation({ query: '{ RunViews readAgain: RunViews }' })));
            for (const result of results) {
                expect(result.body).toMatchObject({ kind: 'single', singleResult: { data: { RunViews: true, readAgain: null } } });
            }
        } finally {
            await apollo.stop();
        }
    });

    it('keeps mutation work, its async continuations and unrelated queries outside the shared read budget', async () => {
        async function independentReads() {
            GetOrCreateReadLimits().ChargeBatchItems(100);
            await new Promise<void>(resolve => setImmediate(resolve));
            GetOrCreateReadLimits().ChargeBatchItems(100);
            return true;
        }
        const apollo = buildApolloServer({
            typeDefs: 'type Query { status: Boolean } type Mutation { RunViews: Boolean }',
            rootValue: { RunViews: independentReads, status: independentReads },
        }, { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } });
        await apollo.start();
        try {
            for (const query of ['mutation { result: RunViews }', '{ result: status }']) {
                const result = await apollo.executeOperation({ query });
                expect(result.body).toMatchObject({ singleResult: { data: { result: true } } });
            }
        } finally {
            await apollo.stop();
        }
    });

    it('retires the read budget before detached work resumes after the response', async () => {
        let resume!: () => void;
        const gate = new Promise<void>(resolve => { resume = resolve; });
        let deferred: Promise<void> | undefined;
        const apollo = buildApolloServer({
            typeDefs: 'type Query { RunViews: Boolean }',
            rootValue: {
                RunViews() {
                    GetOrCreateReadLimits().ChargeBatchItems(100);
                    deferred = gate.then(() => GetOrCreateReadLimits().ChargeBatchItems(1));
                    return true;
                },
            },
        }, { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } });
        await apollo.start();
        try {
            const result = await apollo.executeOperation({ query: '{ RunViews }' });
            expect(result.body).toMatchObject({ singleResult: { data: { RunViews: true } } });
            resume();
            await expect(deferred).resolves.toBeUndefined();
        } finally {
            await apollo.stop();
        }
    });

    it('allows exactly 15 field levels by default', () => {
        const nested = (levels: number) => '{ ' + 'nested { '.repeat(levels - 1) + 'value ' + '}'.repeat(levels);
        expect(check(nested(15))).toHaveLength(0);
        expect(check(nested(16), { MaxAliases: 5 })).toHaveLength(1);
    });

    it('allows exactly 50 aliases by default', () => {
        const aliases = (count: number) => '{ ' + Array.from({ length: count }, (_, i) => `a${i}: value`).join(' ') + ' }';
        expect(check(aliases(50))).toHaveLength(0);
        expect(check(aliases(51), { MaxDepth: 5 })).toHaveLength(1);
    });

    it('accounts for each fragment reference without adding field depth for inline fragments', () => {
        const query = '{ ...Fields nested { ...Fields } } fragment Fields on Query { ... on Query { v: value } }';
        expect(check(query, { MaxDepth: 2, MaxAliases: 2 })).toHaveLength(0);
        expect(check(query, { MaxDepth: 1, MaxAliases: 1 })).toHaveLength(2);
    });

    it('combines configured limits with custom HTTP validation rules', async () => {
        const apollo = buildApolloServer({
            typeDefs: 'type Query { value: String }',
            validationRules: [context => ({ Document() { context.reportError(new GraphQLError('Custom rule')); } })],
        }, { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } });
        await apollo.start();
        try {
            const result = await apollo.executeOperation({ query: '{ a: value b: value }' });
            expect(result.body).toMatchObject({
                kind: 'single',
                singleResult: { errors: [{ message: expect.stringContaining('alias') }, { message: 'Custom rule' }] },
            });
        } finally {
            await apollo.stop();
        }
    });
});
