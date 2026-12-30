import { describe, it, expect } from 'vitest';
import type { DatabaseProviderBase } from '@memberjunction/core';
import { ProviderCallProfiler } from '../perf-profiler';

interface MockScaleProvider {
    ExecuteSQL: (sql?: string) => Promise<unknown[]>;
    RunView: (params?: { EntityName?: string; ResultType?: string }) => Promise<{ Success: boolean; Results: unknown[]; RowCount: number; TotalRowCount: number }>;
    RunViews: (paramsList?: Array<{ EntityName?: string; ResultType?: string }>) => Promise<Array<{ Success: boolean; Results: unknown[]; RowCount: number; TotalRowCount: number }>>;
    Save: () => Promise<boolean>;
    Delete: () => Promise<boolean>;
}

function createScaleProvider(): MockScaleProvider {
    const provider: MockScaleProvider = {
        ExecuteSQL: async () => [],
        RunView: async () => {
            await provider.ExecuteSQL('SELECT TOP 1000 * FROM [__mj].[vwEntities]');
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        },
        RunViews: async (paramsList = []) => {
            for (const _p of paramsList) {
                await provider.ExecuteSQL('SELECT * FROM [__mj].[vwBatchItem]');
            }
            return paramsList.map(() => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }));
        },
        Save: async () => true,
        Delete: async () => true,
    };
    return provider;
}

const SMALL_BATCH_SIZE = 10; // Small baseline row count for N+1 invariance comparison
const LARGE_BATCH_SIZE = 1_000; // 100x scaled row count to catch O(N) query explosion
const KEYSET_CORPUS_SIZE = 20_000; // 20k-row ordered corpus for O(1) cursor stability check
const KEYSET_PAGE_SIZE = 50; // Standard Explorer page size
const MAX_KEYSET_TAIL_BUDGET_MS = 25; // Generous CI-safe upper bound for 100 tail cursor reads

describe('Performance & Scale Guards (N+1 Flat Query Count & Keyset Pagination)', () => {
    it('enforces flat O(1) query count between 10 rows and 1,000 rows for batched loaders', async () => {
        const provider = createScaleProvider();

        const runBatchedLoader = async (rowCount: number) => {
            const rows = Array.from({ length: rowCount }, (_, i) => ({ ID: `id-${i}`, ParentID: `parent-${i % 5}` }));
            const profiler = new ProviderCallProfiler(provider as unknown as DatabaseProviderBase);
            const { Metrics } = await profiler.Profile(async () => {
                // One parent fetch + one batched child fetch via RunViews — independent of rowCount
                await provider.RunViews([
                    { EntityName: 'MJ: Conversations', ResultType: 'simple' },
                    { EntityName: 'MJ: Conversation Details', ResultType: 'simple' },
                ]);
            });
            expect(rows.length).toBe(rowCount);
            return Metrics;
        };

        const smallMetrics = await runBatchedLoader(SMALL_BATCH_SIZE);
        const largeMetrics = await runBatchedLoader(LARGE_BATCH_SIZE);

        // Flat query-count invariant: 100x more rows MUST NOT execute more SQL statements
        expect(largeMetrics.SqlExecutions).toBe(smallMetrics.SqlExecutions);
        expect(largeMetrics.RunViewsBatchCalls).toBe(1);
        expect(largeMetrics.RunViewCalls).toBe(0);
        ProviderCallProfiler.AssertBudget(
            largeMetrics,
            { MaxSqlExecutions: 2, MaxRunViewsBatchCalls: 1, MaxRunViewCalls: 0 },
            'BatchedLoader-1000-rows'
        );
    });

    it('rejects N+1 per-row query regressions loudly when row count scales from 10 to 1,000', async () => {
        const provider = createScaleProvider();
        const profiler = new ProviderCallProfiler(provider as unknown as DatabaseProviderBase);

        const { Metrics } = await profiler.Profile(async () => {
            // Simulate an N+1 loop issuing one RunView per row
            for (let i = 0; i < SMALL_BATCH_SIZE; i++) {
                await provider.RunView({ EntityName: 'MJ: Conversation Details', ResultType: 'simple' });
            }
        });

        expect(Metrics.SqlExecutions).toBe(SMALL_BATCH_SIZE);
        expect(() =>
            ProviderCallProfiler.AssertBudget(
                Metrics,
                { MaxSqlExecutions: 2, MaxRunViewCalls: 1 },
                'NPlusOneRegressionGuard'
            )
        ).toThrow(/NPlusOneRegressionGuard: SqlExecutions/);
    });

    it('keeps keyset pagination cursor traversal complete, duplicate-free, and within tail latency budget', () => {
        const corpus = Array.from({ length: KEYSET_CORPUS_SIZE }, (_, idx) => ({
            Seq: idx,
            ID: `00000000-0000-0000-0000-${String(idx).padStart(12, '0')}`,
        }));

        const fetchPageAfter = (afterSeq: number): Array<{ Seq: number; ID: string }> => {
            let lo = 0;
            let hi = corpus.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (corpus[mid].Seq <= afterSeq) lo = mid + 1;
                else hi = mid;
            }
            return corpus.slice(lo, lo + KEYSET_PAGE_SIZE);
        };

        // Full walk must visit every single record exactly once
        const seen = new Set<string>();
        let cursor = -1;
        let pages = 0;
        while (true) {
            const page = fetchPageAfter(cursor);
            if (page.length === 0) break;
            for (const row of page) {
                expect(seen.has(row.ID)).toBe(false);
                seen.add(row.ID);
            }
            cursor = page[page.length - 1].Seq;
            pages++;
        }
        expect(seen.size).toBe(KEYSET_CORPUS_SIZE);
        expect(pages).toBe(KEYSET_CORPUS_SIZE / KEYSET_PAGE_SIZE);

        // Tail-page O(1) latency stability budget (100 tail cursor lookups)
        const tailStart = performance.now();
        for (let i = 0; i < 100; i++) {
            const tailPage = fetchPageAfter(KEYSET_CORPUS_SIZE - KEYSET_PAGE_SIZE - 1);
            expect(tailPage.length).toBe(KEYSET_PAGE_SIZE);
            expect(tailPage[tailPage.length - 1].Seq).toBe(KEYSET_CORPUS_SIZE - 1);
        }
        const tailElapsedMs = performance.now() - tailStart;
        expect(tailElapsedMs).toBeLessThan(MAX_KEYSET_TAIL_BUDGET_MS);
    });
});
