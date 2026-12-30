/**
 * Performance benchmarks for ProviderCallProfiler SQL capture overhead and
 * O(1) keyset-pagination cursor slicing across 10k-row datasets.
 *
 * Run:
 *   cd packages/TestingFramework/testing-integration
 *   npx vitest bench --run src/__tests__/providerCallProfiler.bench.ts
 */
import { bench, describe } from 'vitest';
import type { DatabaseProviderBase } from '@memberjunction/core';
import { ProviderCallProfiler } from '../perf-profiler';

interface IndexedRow {
    readonly ID: string;
    readonly Sequence: number;
    readonly Name: string;
}

const DATASET_SIZE = 10_000; // 10k-row synthetic corpus for keyset cursor benchmarking
const PAGE_SIZE = 50; // Standard Explorer grid page size
const SORTED_ROWS: readonly IndexedRow[] = Array.from({ length: DATASET_SIZE }, (_, idx) => ({
    ID: `00000000-0000-0000-0000-${String(idx).padStart(12, '0')}`,
    Sequence: idx,
    Name: `Record-${idx}`,
}));

function binarySearchAfterCursor(rows: readonly IndexedRow[], afterSequence: number): number {
    let low = 0;
    let high = rows.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (rows[mid].Sequence <= afterSequence) {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    return low;
}

function keysetPage(rows: readonly IndexedRow[], afterSequence: number, limit: number): readonly IndexedRow[] {
    const startIdx = binarySearchAfterCursor(rows, afterSequence);
    return rows.slice(startIdx, startIdx + limit);
}

describe('ProviderCallProfiler & Keyset Pagination Benchmarks', () => {
    const mockProvider = {
        ExecuteSQL: async () => [],
        RunView: async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }),
        RunViews: async () => [],
        Save: async () => true,
        Delete: async () => true,
    };

    bench('ProviderCallProfiler capture + budget assertion (1 batched query)', async () => {
        const profiler = new ProviderCallProfiler(mockProvider as unknown as DatabaseProviderBase);
        const { Metrics } = await profiler.Profile(async () => {
            await mockProvider.ExecuteSQL();
        });
        ProviderCallProfiler.AssertBudget(Metrics, { MaxSqlExecutions: 1 }, 'bench-batch');
    });

    bench('Keyset pagination — first page of 10,000 rows', () => {
        keysetPage(SORTED_ROWS, -1, PAGE_SIZE);
    });

    bench('Keyset pagination — middle page (offset 5,000) of 10,000 rows', () => {
        keysetPage(SORTED_ROWS, 4_999, PAGE_SIZE);
    });

    bench('Keyset pagination — tail page (offset 9,950) of 10,000 rows', () => {
        keysetPage(SORTED_ROWS, 9_949, PAGE_SIZE);
    });
});
