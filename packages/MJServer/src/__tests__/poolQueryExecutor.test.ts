import { describe, expect, it } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { ExtendConnectionPoolWithQuery, RegisterPoolQueryExecutor } from '../util.js';
import type sql from 'mssql';

const POOL_QUERY_EXECUTOR_STORE_KEY = '___MJ_SQLSERVER_EXECUTE_WITH_POOL___';

describe('ExtendConnectionPoolWithQuery', () => {
  it('delegates to the registered pool query executor instead of raw sql.Request()', async () => {
    const fakePool = {} as unknown as sql.ConnectionPool;
    const calls: Array<{ pool: sql.ConnectionPool; query: string; params: unknown[] | undefined }> = [];
    RegisterPoolQueryExecutor(async (pool, query, params) => {
      calls.push({ pool, query, params });
      return [{ OK: 1 }];
    });

    const wrapped = ExtendConnectionPoolWithQuery(fakePool);
    const rows = await wrapped.query('SELECT ? AS OK', [1]);
    expect(rows).toEqual([{ OK: 1 }]);
    expect(calls).toEqual([{ pool: fakePool, query: 'SELECT ? AS OK', params: [1] }]);
  });

  it('throws a clear error when nothing has registered an executor (no SQL Server provider loaded)', async () => {
    const store = GetGlobalObjectStore();
    const prev = store[POOL_QUERY_EXECUTOR_STORE_KEY];
    delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
    try {
      const wrapped = ExtendConnectionPoolWithQuery({} as unknown as sql.ConnectionPool);
      await expect(wrapped.query('SELECT 1')).rejects.toThrow(
        /ExtendConnectionPoolWithQuery requires SQLServerDataProvider\.Config\(\), serve\(\), or RegisterPoolQueryExecutor\(\)/
      );
    } finally {
      if (prev !== undefined) {
        store[POOL_QUERY_EXECUTOR_STORE_KEY] = prev;
      } else {
        delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
      }
    }
  });
});
