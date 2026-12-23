import { describe, it, expect, vi } from 'vitest';
import { parse } from 'graphql';
import {
    CountDocumentAliases,
    CreateGraphQLDosTelemetryPlugin,
    EstimateDocumentComplexity,
    GraphQLDosTelemetryTracker,
    IsGraphQLDosTelemetryEnabled,
    MeasureDocumentDepth,
    MeasurePayloadByteSize,
    MeasureRequestBatchSize,
} from '../apolloServer/graphqlDosTelemetryPlugin.js';

describe('graphqlDosTelemetryPlugin helpers', () => {
    it('measures depth accurately including fragments and introspection exclusion', () => {
        const doc = parse(`
            fragment Leaf on Item { id name __typename }
            fragment Mid on Node { child { ...Leaf } }
            query Deep {
                root {
                    __typename
                    ...Mid
                }
            }
        `);
        expect(MeasureDocumentDepth(doc)).toBe(3); // root (1) -> child (2) -> id/name (3)
        expect(MeasureDocumentDepth(doc, { ExcludeIntrospection: false })).toBe(3);

        const introspectionOnly = parse(`query Intro { __schema { types { name } } }`);
        expect(MeasureDocumentDepth(introspectionOnly, { ExcludeIntrospection: true })).toBe(0);
        expect(MeasureDocumentDepth(introspectionOnly, { ExcludeIntrospection: false })).toBe(3);
    });

    it('terminates safely on cyclic fragments without stack overflow', () => {
        const cyclic = parse(`
            fragment A on Node { id ...B }
            fragment B on Node { name ...A }
            query Cycle { node { ...A } }
        `);
        expect(MeasureDocumentDepth(cyclic)).toBe(2);
        expect(CountDocumentAliases(cyclic)).toBe(0);
        expect(EstimateDocumentComplexity(cyclic)).toBeGreaterThan(0);
    });

    it('handles diamond fragment bombs in O(V+E) time for depth, aliases, and complexity', () => {
        const flatLines: string[] = ['fragment F0 on Node { a b }'];
        for (let i = 1; i <= 60; i++) {
            flatLines.push(`fragment F${i} on Node { ...F${i - 1} ...F${i - 1} }`);
        }
        flatLines.push('query Bomb { root { ...F60 } }');
        const flatBomb = parse(flatLines.join('\n'));

        const nestedLines: string[] = ['fragment N0 on Node { a b }'];
        for (let i = 1; i <= 60; i++) {
            nestedLines.push(`fragment N${i} on Node { child { ...N${i - 1} ...N${i - 1} } }`);
        }
        nestedLines.push('query NestedBomb { root { ...N60 } }');
        const nestedBomb = parse(nestedLines.join('\n'));

        const start = Date.now();
        expect(MeasureDocumentDepth(flatBomb)).toBe(2); // root -> a/b
        expect(MeasureDocumentDepth(nestedBomb)).toBe(62); // root (1) -> 60 x child (61) -> a/b (62)
        expect(EstimateDocumentComplexity(flatBomb)).toBe(Number.MAX_SAFE_INTEGER);
        expect(EstimateDocumentComplexity(nestedBomb)).toBe(Number.MAX_SAFE_INTEGER);
        expect(Date.now() - start).toBeLessThan(1000);
    });

    it('handles a 30-fragment cyclic clique in linear time for all AST walkers', () => {
        const size = 30;
        const lines: string[] = [];
        for (let i = 0; i < size; i++) {
            const spreads = Array.from({ length: size }, (_, j) => (j === i ? '' : `...C${j}`))
                .filter(Boolean)
                .join(' ');
            lines.push(`fragment C${i} on Node { f${i} ${spreads} }`);
        }
        lines.push('query Clique { root { ...C0 } }');
        const clique = parse(lines.join('\n'));

        const start = Date.now();
        expect(MeasureDocumentDepth(clique)).toBe(2); // root (1) -> f{i} (2)
        expect(CountDocumentAliases(clique)).toBe(0);
        // Memoized DFS assigns C29=1, C28=2, ..., C0=2^(size-1) plus root (1) in O(V+E) time.
        expect(EstimateDocumentComplexity(clique)).toBe(2 ** (size - 1) + 1);
        expect(Date.now() - start).toBeLessThan(1000);
    });

    it('counts explicit aliases and weighted field complexity', () => {
        const doc = parse(`
            fragment UserFields on User { u1: name u2: email }
            query Aliased {
                first: user(id: 1) { ...UserFields }
                second: user(id: 2) { ...UserFields }
            }
        `);
        expect(CountDocumentAliases(doc)).toBe(6); // first, second + 2 * (u1, u2)
        expect(EstimateDocumentComplexity(doc, { user: 10 }, 1)).toBe(24); // 2 * (10 + 1 + 1)
    });

    it('measures batch size and UTF-8 payload byte size', () => {
        expect(MeasureRequestBatchSize({ query: '{ ok }' })).toBe(1);
        expect(MeasureRequestBatchSize([{ query: '{ a }' }, { query: '{ b }' }, { query: '{ c }' }])).toBe(3);
        expect(MeasurePayloadByteSize('query { x }', { emoji: '🚀' })).toBeGreaterThan('query { x }'.length);
    });

    it('computes rolling latency percentiles in GraphQLDosTelemetryTracker', () => {
        const tracker = new GraphQLDosTelemetryTracker(5);
        for (const ms of [10, 20, 30, 40, 50, 100]) {
            tracker.Record({
                OperationName: 'Op',
                Depth: 2,
                AliasCount: 0,
                Complexity: 4,
                BatchSize: 1,
                PayloadBytes: 50,
                DurationMs: ms,
                ExceededThresholds: ms > 40 ? ['depth>1'] : [],
            });
        }
        const summary = tracker.GetSummary();
        expect(summary.TotalOperations).toBe(6);
        expect(summary.WarningCount).toBe(2);
        expect(summary.SampleCount).toBe(5);
        expect(summary.P50LatencyMs).toBe(40);
        expect(summary.P99LatencyMs).toBe(100);
        tracker.Reset();
        expect(tracker.GetSummary().TotalOperations).toBe(0);
    });
});

describe('CreateGraphQLDosTelemetryPlugin', () => {
    it('emits warn-only telemetry when soft thresholds are exceeded and never blocks requests', async () => {
        const warnings: unknown[] = [];
        const tracker = new GraphQLDosTelemetryTracker(10);
        const plugin = CreateGraphQLDosTelemetryPlugin({
            Enabled: true,
            SoftDepthLimit: 1,
            SoftAliasLimit: 1,
            SoftComplexityLimit: 2,
            SoftBatchSizeLimit: 1,
            SoftPayloadBytesLimit: 10,
            Tracker: tracker,
            OnWarning: (m) => warnings.push(m),
        });

        const doc = parse('query Heavy { a1: root { a2: child { leaf } } }');
        const hooks = await plugin.requestDidStart!({
            request: {
                operationName: 'Heavy',
                query: 'query Heavy { a1: root { a2: child { leaf } } }',
                http: { body: [{}, {}] },
            },
        } as never);

        expect(hooks).toBeDefined();
        await expect(hooks!.didResolveOperation!({ document: doc } as never)).resolves.toBeUndefined();
        await expect(hooks!.willSendResponse!({ document: doc } as never)).resolves.toBeUndefined();

        expect(warnings).toHaveLength(1);
        const recorded = warnings[0] as { ExceededThresholds: string[]; Depth: number; AliasCount: number; BatchSize: number };
        expect(recorded.Depth).toBe(3);
        expect(recorded.AliasCount).toBe(2);
        expect(recorded.BatchSize).toBe(2);
        expect(recorded.ExceededThresholds).toEqual(
            expect.arrayContaining(['depth>1', 'aliases>1', 'complexity>2', 'batchSize>1', 'payloadBytes>10'])
        );
        expect(tracker.GetSummary().TotalOperations).toBe(1);
    });

    it('never throws even when OnWarning throws (strict non-blocking guarantee)', async () => {
        const plugin = CreateGraphQLDosTelemetryPlugin({
            Enabled: true,
            SoftDepthLimit: 1,
            OnWarning: () => {
                throw new Error('logger failure');
            },
        });
        const doc = parse('query Deep { a { b { c } } }');
        const hooks = await plugin.requestDidStart!({
            request: { operationName: 'Deep', query: 'query Deep { a { b { c } } }' },
        } as never);

        await expect(hooks!.willSendResponse!({ document: doc } as never)).resolves.toBeUndefined();
    });

    it('processes a 60-level diamond through plugin hooks quickly and skips re-measuring invalid documents', async () => {
        const warnings: unknown[] = [];
        const tracker = new GraphQLDosTelemetryTracker(10);
        const plugin = CreateGraphQLDosTelemetryPlugin({
            Enabled: true,
            SoftDepthLimit: 12,
            SoftComplexityLimit: 500,
            Tracker: tracker,
            OnWarning: (m) => warnings.push(m),
        });

        const diamondLines: string[] = ['fragment D0 on Node { a b }'];
        for (let i = 1; i <= 60; i++) {
            diamondLines.push(`fragment D${i} on Node { child { ...D${i - 1} ...D${i - 1} } }`);
        }
        diamondLines.push('query Diamond { root { ...D60 } }');
        const diamondQuery = diamondLines.join('\n');
        const diamondDoc = parse(diamondQuery);

        const start = Date.now();
        const diamondHooks = await plugin.requestDidStart!({
            request: { operationName: 'Diamond', query: diamondQuery },
        } as never);
        await diamondHooks!.didResolveOperation!({ document: diamondDoc } as never);
        await diamondHooks!.willSendResponse!({ document: diamondDoc } as never);
        expect(Date.now() - start).toBeLessThan(1000);

        expect(warnings).toHaveLength(1);
        expect((warnings[0] as { Depth: number }).Depth).toBe(62);

        // Validation-rejected cyclic clique: didResolveOperation never runs, willSendResponse receives errors
        const cliqueLines: string[] = [];
        for (let i = 0; i < 30; i++) {
            const spreads = Array.from({ length: 30 }, (_, j) => (j === i ? '' : `...K${j}`))
                .filter(Boolean)
                .join(' ');
            cliqueLines.push(`fragment K${i} on Node { f${i} ${spreads} }`);
        }
        cliqueLines.push('query InvalidClique { root { ...K0 } }');
        const cliqueQuery = cliqueLines.join('\n');
        const cliqueDoc = parse(cliqueQuery);

        const cycleStart = Date.now();
        const cycleHooks = await plugin.requestDidStart!({
            request: { operationName: 'InvalidClique', query: cliqueQuery },
        } as never);
        await cycleHooks!.willSendResponse!({
            document: cliqueDoc,
            errors: [new Error('Cannot spread fragment "K0" within itself.')],
        } as never);
        expect(Date.now() - cycleStart).toBeLessThan(1000);

        // Validation-failed document was not re-measured (depth/complexity remain 0)
        expect(tracker.GetSummary().TotalOperations).toBe(2);
        expect(tracker.GetSummary().MaxDepth).toBe(62);
        expect(warnings).toHaveLength(1);
    });

    it('respects GRAPHQL_DOS_TELEMETRY_ENABLED opt-in flag', async () => {
        const prev = process.env.GRAPHQL_DOS_TELEMETRY_ENABLED;
        try {
            delete process.env.GRAPHQL_DOS_TELEMETRY_ENABLED;
            expect(IsGraphQLDosTelemetryEnabled()).toBe(false);
            const disabled = CreateGraphQLDosTelemetryPlugin();
            const hooks = await disabled.requestDidStart!({ request: { query: '{ ok }' } } as never);
            expect(hooks).toBeUndefined();

            process.env.GRAPHQL_DOS_TELEMETRY_ENABLED = 'true';
            expect(IsGraphQLDosTelemetryEnabled()).toBe(true);
        } finally {
            if (prev === undefined) delete process.env.GRAPHQL_DOS_TELEMETRY_ENABLED;
            else process.env.GRAPHQL_DOS_TELEMETRY_ENABLED = prev;
        }
        vi.restoreAllMocks();
    });
});
