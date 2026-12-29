import { afterEach, describe, expect, it } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { ExtendConnectionPoolWithQuery, RegisterPoolQueryExecutor } from '../util.js';
import sql from 'mssql';

const POOL_QUERY_EXECUTOR_STORE_KEY = '___MJ_SQLSERVER_EXECUTE_WITH_POOL___';

function makeTestPool(): sql.ConnectionPool {
  return new sql.ConnectionPool({ server: 'localhost', database: 'x', user: 'u', password: 'p', options: { trustServerCertificate: true } });
}

describe('ExtendConnectionPoolWithQuery', () => {
  const store = GetGlobalObjectStore();
  const previous = store[POOL_QUERY_EXECUTOR_STORE_KEY];

  afterEach(() => {
    if (previous !== undefined) {
      store[POOL_QUERY_EXECUTOR_STORE_KEY] = previous;
    } else {
      delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
    }
  });

  it('delegates to the registered pool query executor instead of raw sql.Request()', async () => {
    const fakePool = makeTestPool();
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
    delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
    const wrapped = ExtendConnectionPoolWithQuery(makeTestPool());
    await expect(wrapped.query('SELECT 1')).rejects.toThrow(
      /ExtendConnectionPoolWithQuery requires SQLServerDataProvider\.Config\(\), serve\(\), or RegisterPoolQueryExecutor\(\)/
    );
  });
});
