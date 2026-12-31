import { describe, it, expect } from 'vitest';
import {
    AfterKeyNotSupportedError,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    IsKeysetPaginationOrderableType,
    type ExecuteSQLOptions,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { CountOnlyBatchCoalescer, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { ProviderCallProfiler } from '../perf-profiler';

/**
 * Concrete SQLServerDataProvider subclass for deterministic, database-free profiling
 * of real MJ batch-coalescing and keyset-pagination builders with full type safety.
 */
class ScaleGuardTestProvider extends SQLServerDataProvider {
    public override async ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        _parameters?: unknown[],
        _options?: ExecuteSQLOptions,
        _contextUser?: UserInfo
    ): Promise<Array<T>> {
        // Parse UNION ALL batch indices so CountOnlyBatchCoalescer receives valid rows per branch
        const matches = [...query.matchAll(/SELECT\s+(\d+)\s+AS\s+\[BatchIndex\]/gi)];
        if (matches.length > 0) {
            return matches.map((m) => ({
                BatchIndex: Number(m[1]),
                TotalRowCount: Number(m[1]) + 1,
            })) as Array<T>;
        }
        return [{ TotalRowCount: 1 }] as Array<T>;
    }

    public BuildSeekClauseForTest(
        entityInfo: EntityInfo,
        params: RunViewParams
    ): ReturnType<GenericDatabaseProvider['BuildKeysetSeekClause']> {
        return this.BuildKeysetSeekClause(entityInfo, params);
    }
}

function createOrderableEntity(
    name: string,
    primaryKeys: Array<{ Name: string; Type: string }>
): EntityInfo {
    const fields = primaryKeys.map((pk, idx) =>
        new EntityFieldInfo({
            Name: pk.Name,
            Type: pk.Type,
            IsPrimaryKey: true,
            Sequence: idx,
        })
    );
    return new EntityInfo({
        Name: name,
        SchemaName: '__mj',
        BaseView: `vw${name}`,
        Fields: fields,
    });
}

const SMALL_BATCH_SIZE = 10; // Small baseline view count for N+1 invariance comparison
const LARGE_BATCH_SIZE = 200; // 20x scaled view count to catch O(N) query explosion
const KEYSET_PAGE_SIZE = 50; // Standard Explorer page size
const KEYSET_CURSOR_ITERATIONS = 500; // Number of seek-clause builds to verify bounded O(1) cost
const MAX_KEYSET_SEEK_BUDGET_MS = 100; // Generous CI-safe upper bound for 500 seek-clause builds

describe('Performance & Scale Guards (CountOnlyBatchCoalescer & GenericDatabaseProvider Keyset Pagination)', () => {
    it('enforces flat O(1) SQL execution count between 10 and 200 views via CountOnlyBatchCoalescer', async () => {
        const provider = new ScaleGuardTestProvider();

        const runCoalescedCountBatch = async (viewCount: number) => {
            const profiler = new ProviderCallProfiler(provider);
            const { Metrics } = await profiler.Profile(async () => {
                const coalescer = new CountOnlyBatchCoalescer(
                    viewCount,
                    (sql) => provider.ExecuteSQL(sql),
                    (id) => provider.QuoteIdentifier(id)
                );
                const promises = Array.from({ length: viewCount }, (_, i) =>
                    coalescer.Execute(i, `SELECT COUNT(*) AS TotalRowCount FROM [__mj].[vwEntity${i}]`)
                );
                const results = await Promise.all(promises);
                expect(results).toHaveLength(viewCount);
                expect(results[viewCount - 1][0].TotalRowCount).toBe(viewCount);
            });
            return Metrics;
        };

        const smallMetrics = await runCoalescedCountBatch(SMALL_BATCH_SIZE);
        const largeMetrics = await runCoalescedCountBatch(LARGE_BATCH_SIZE);

        // Flat query-count invariant: 20x more views MUST still execute exactly 1 coalesced SQL statement
        expect(smallMetrics.SqlExecutions).toBe(1);
        expect(largeMetrics.SqlExecutions).toBe(1);
        ProviderCallProfiler.AssertBudget(
            largeMetrics,
            { MaxSqlExecutions: 1 },
            'CountOnlyBatchCoalescer-200-views'
        );
    });

    it('rejects uncoalesced N+1 per-item SQL loops loudly via ProviderCallProfiler.AssertBudget', async () => {
        const provider = new ScaleGuardTestProvider();
        const profiler = new ProviderCallProfiler(provider);

        const { Metrics } = await profiler.Profile(async () => {
            for (let i = 0; i < SMALL_BATCH_SIZE; i++) {
                await provider.ExecuteSQL(`SELECT COUNT(*) AS TotalRowCount FROM [__mj].[vwItem] WHERE ID = ${i}`);
            }
        });

        expect(Metrics.SqlExecutions).toBe(SMALL_BATCH_SIZE);
        expect(Metrics.CountOnlyQueries).toBe(SMALL_BATCH_SIZE);
        expect(() =>
            ProviderCallProfiler.AssertBudget(
                Metrics,
                { MaxSqlExecutions: 2, MaxCountOnlyQueries: 2 },
                'N+1-regression-check'
            )
        ).toThrow(/exceeded budget/);
    });

    it('builds O(1) keyset seek clauses via GenericDatabaseProvider and rejects composite PKs and unorderable types', () => {
        const provider = new ScaleGuardTestProvider();
        const bigintPkEntity = createOrderableEntity('AuditLog', [{ Name: 'ID', Type: 'bigint' }]);
        const uuidPkEntity = createOrderableEntity('ConversationDetail', [{ Name: 'ID', Type: 'uniqueidentifier' }]);
        const compositePkEntity = createOrderableEntity('OrderLine', [
            { Name: 'OrderID', Type: 'bigint' },
            { Name: 'LineNumber', Type: 'int' },
        ]);

        const start = performance.now();
        for (let i = 0; i < KEYSET_CURSOR_ITERATIONS; i++) {
            const afterKey = new CompositeKey([{ FieldName: 'ID', Value: 100_000 + i }]);
            const clause = provider.BuildSeekClauseForTest(bigintPkEntity, {
                EntityName: 'AuditLog',
                MaxRows: KEYSET_PAGE_SIZE,
                AfterKey: afterKey,
            });
            expect(clause.seekPredicate).toBe(`[ID] > ${100_000 + i}`);
            expect(clause.direction).toBe('ASC');
            expect(clause.pkColumnName).toBe('[ID]');
        }
        const elapsedMs = performance.now() - start;
        expect(elapsedMs).toBeLessThan(MAX_KEYSET_SEEK_BUDGET_MS);

        const uuidSeek = provider.BuildSeekClauseForTest(uuidPkEntity, {
            EntityName: 'ConversationDetail',
            MaxRows: KEYSET_PAGE_SIZE,
            AfterKey: CompositeKey.FromID('11111111-1111-4111-8111-111111111101'),
        });
        expect(uuidSeek.seekPredicate).toBe(`[ID] > '11111111-1111-4111-8111-111111111101'`);

        expect(() =>
            provider.BuildSeekClauseForTest(compositePkEntity, {
                EntityName: 'OrderLine',
                MaxRows: KEYSET_PAGE_SIZE,
                AfterKey: new CompositeKey([
                    { FieldName: 'OrderID', Value: 1 },
                    { FieldName: 'LineNumber', Value: 1 },
                ]),
            })
        ).toThrow(AfterKeyNotSupportedError);

        expect(IsKeysetPaginationOrderableType('uniqueidentifier')).toBe(true);
        expect(IsKeysetPaginationOrderableType('bigint')).toBe(true);
        expect(IsKeysetPaginationOrderableType('xml')).toBe(false);
        expect(IsKeysetPaginationOrderableType('varbinary')).toBe(false);
    });
});
