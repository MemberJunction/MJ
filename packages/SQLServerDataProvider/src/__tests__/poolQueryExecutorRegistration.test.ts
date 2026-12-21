import { afterEach, describe, expect, it, vi } from 'vitest';
import type sql from 'mssql';
import { GetGlobalObjectStore } from '@memberjunction/global';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { SQLServerProviderConfigData } from '../types';

/** Global-store key MJServer's `ExtendConnectionPoolWithQuery()` reads its executor from. */
const POOL_QUERY_EXECUTOR_STORE_KEY = '___MJ_SQLSERVER_EXECUTE_WITH_POOL___';

type PoolQueryExecutor = (pool: sql.ConnectionPool, query: string, parameters?: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** What importing the provider module left in the store, read before any test touches it. */
const registeredAtModuleLoad = GetGlobalObjectStore()[POOL_QUERY_EXECUTOR_STORE_KEY] as PoolQueryExecutor | undefined;

describe('SQLServerDataProvider pool query executor registration', () => {
  const store = GetGlobalObjectStore();
  const previous = store[POOL_QUERY_EXECUTOR_STORE_KEY];

  afterEach(() => {
    vi.restoreAllMocks();
    if (previous !== undefined) {
      store[POOL_QUERY_EXECUTOR_STORE_KEY] = previous;
    } else {
      delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
    }
  });

  it('registers an executor when the module loads, before any Config(), that routes through ExecuteSQLWithPool', async () => {
    expect(typeof registeredAtModuleLoad).toBe('function');
    const execSpy = vi.spyOn(SQLServerDataProvider, 'ExecuteSQLWithPool').mockResolvedValue([{ AtLoad: 1 }]);
    const pool = {} as unknown as sql.ConnectionPool;
    expect(await registeredAtModuleLoad!(pool, 'SELECT ? AS AtLoad', [7])).toEqual([{ AtLoad: 1 }]);
    expect(execSpy).toHaveBeenCalledWith(pool, 'SELECT ? AS AtLoad', [7]);
  });

  it('Config() registers the executor again when the store was cleared after load', async () => {
    delete store[POOL_QUERY_EXECUTOR_STORE_KEY];
    vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(false);
    const execSpy = vi.spyOn(SQLServerDataProvider, 'ExecuteSQLWithPool').mockResolvedValue([{ Routed: 1 }]);
    const pool = {} as unknown as sql.ConnectionPool;

    await new SQLServerDataProvider().Config(new SQLServerProviderConfigData(pool, '__mj', 0, undefined, undefined, false));

    const executor = store[POOL_QUERY_EXECUTOR_STORE_KEY] as PoolQueryExecutor | undefined;
    expect(typeof executor).toBe('function');
    expect(await executor!(pool, 'SELECT ? AS Routed', [42])).toEqual([{ Routed: 1 }]);
    expect(execSpy).toHaveBeenCalledWith(pool, 'SELECT ? AS Routed', [42]);
  });

  it('keeps an executor a host registered earlier', async () => {
    const hostExecutor: PoolQueryExecutor = async () => [];
    store[POOL_QUERY_EXECUTOR_STORE_KEY] = hostExecutor;
    vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(false);

    await new SQLServerDataProvider().Config(
      new SQLServerProviderConfigData({} as unknown as sql.ConnectionPool, '__mj', 0, undefined, undefined, false)
    );

    expect(store[POOL_QUERY_EXECUTOR_STORE_KEY]).toBe(hostExecutor);
  });
});
