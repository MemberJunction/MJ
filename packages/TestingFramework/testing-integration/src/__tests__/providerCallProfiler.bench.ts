import { bench, describe } from 'vitest';
import {
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    type ExecuteSQLOptions,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { CountOnlyBatchCoalescer, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { ProviderCallProfiler } from '../perf-profiler';

class BenchmarkDatabaseProvider extends SQLServerDataProvider {
    public override async ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        _parameters?: unknown[],
        _options?: ExecuteSQLOptions,
        _contextUser?: UserInfo
    ): Promise<Array<T>> {
        const matches = [...query.matchAll(/SELECT\s+(\d+)\s+AS\s+\[BatchIndex\]/gi)];
        return matches.map((m) => ({
            BatchIndex: Number(m[1]),
            TotalRowCount: Number(m[1]) + 1,
        })) as Array<T>;
    }

    public BuildSeekClauseForBench(
        entityInfo: EntityInfo,
        params: RunViewParams
    ): ReturnType<GenericDatabaseProvider['BuildKeysetSeekClause']> {
        return this.BuildKeysetSeekClause(entityInfo, params);
    }
}

const BENCH_BATCH_SIZE = 25; // Representative dashboard multi-tile count batch
const BENCH_PAGE_SIZE = 50; // Standard Explorer grid page size
const BENCH_PROVIDER = new BenchmarkDatabaseProvider();
const BENCH_ENTITY = new EntityInfo({
    Name: 'AuditLog',
    SchemaName: '__mj',
    BaseView: 'vwAuditLog',
    Fields: [new EntityFieldInfo({ Name: 'ID', Type: 'bigint', IsPrimaryKey: true, Sequence: 0 })],
});
const HEAD_KEY = new CompositeKey([{ FieldName: 'ID', Value: 1 }]);
const TAIL_KEY = new CompositeKey([{ FieldName: 'ID', Value: 10_000_000 }]);

describe('ProviderCallProfiler & GenericDatabaseProvider Scale Benchmarks', () => {
    bench('ProviderCallProfiler wrapping CountOnlyBatchCoalescer (25 views -> 1 SQL statement)', async () => {
        const profiler = new ProviderCallProfiler(BENCH_PROVIDER);
        const { Metrics } = await profiler.Profile(async () => {
            const coalescer = new CountOnlyBatchCoalescer(
                BENCH_BATCH_SIZE,
                (sql) => BENCH_PROVIDER.ExecuteSQL(sql),
                (id) => BENCH_PROVIDER.QuoteIdentifier(id)
            );
            await Promise.all(
                Array.from({ length: BENCH_BATCH_SIZE }, (_, i) =>
                    coalescer.Execute(i, `SELECT COUNT(*) AS TotalRowCount FROM [__mj].[vwTile${i}]`)
                )
            );
        });
        ProviderCallProfiler.AssertBudget(Metrics, { MaxSqlExecutions: 1 }, 'bench-coalescer-batch');
    });

    bench('GenericDatabaseProvider.BuildKeysetSeekClause — head bigint cursor', () => {
        BENCH_PROVIDER.BuildSeekClauseForBench(BENCH_ENTITY, {
            EntityName: 'AuditLog',
            MaxRows: BENCH_PAGE_SIZE,
            AfterKey: HEAD_KEY,
        });
    });

    bench('GenericDatabaseProvider.BuildKeysetSeekClause — tail bigint cursor', () => {
        BENCH_PROVIDER.BuildSeekClauseForBench(BENCH_ENTITY, {
            EntityName: 'AuditLog',
            MaxRows: BENCH_PAGE_SIZE,
            AfterKey: TAIL_KEY,
        });
    });
});
