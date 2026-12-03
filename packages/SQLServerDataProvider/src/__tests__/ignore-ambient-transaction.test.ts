import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as sql from 'mssql';
vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { mssqlState, MockConnectionPool } from './helpers/mock-mssql';

/**
 * #4514 — a read can opt out of the ambient transaction and run on the pool. Extracted from the
 * upstream transaction-commit-through-queue.test.ts; the #4454 commit-through-queue half of that
 * file is not part of this line. lts/5 has no doomed-transaction guard, so that test is dropped.
 */
interface ProviderTestSurface {
  _pool: sql.ConnectionPool;
  _transaction: sql.Transaction | null;
  initializeQueueProcessor(): void;
  BeginTransaction(): Promise<void>;
  CommitTransaction(): Promise<void>;
  RollbackTransaction(): Promise<void>;
  ExecuteSQL(query: string, parameters: unknown, options?: { ignoreAmbientTransaction?: boolean }): Promise<unknown>;
  ExecuteSQLBatch(queries: string[], parameters?: unknown[][], options?: { ignoreAmbientTransaction?: boolean }): Promise<unknown>;
}

describe('SQLServerDataProvider - ignoreAmbientTransaction runs a read on the pool (#4514)', () => {
  let provider: ProviderTestSurface;

  beforeEach(() => {
    mssqlState.Reset();
    provider = new SQLServerDataProvider() as unknown as ProviderTestSurface;
    provider._pool = new MockConnectionPool() as unknown as sql.ConnectionPool;
    provider.initializeQueueProcessor();
  });

  it('a batch joins the ambient transaction by default and runs on the pool with the option', async () => {
    await provider.BeginTransaction();
    await provider.ExecuteSQLBatch(['SELECT 1 AS a']);
    await provider.ExecuteSQLBatch(['SELECT 2 AS b'], undefined, { ignoreAmbientTransaction: true });
    await provider.CommitTransaction();

    expect(mssqlState.Queries.map(q => q.viaTransaction)).toEqual([true, false]);
  });

  it('a single statement does the same', async () => {
    await provider.BeginTransaction();
    await provider.ExecuteSQL('SELECT 1 AS a', null);
    await provider.ExecuteSQL('SELECT 2 AS b', null, { ignoreAmbientTransaction: true });
    await provider.CommitTransaction();

    expect(mssqlState.Queries.map(q => q.viaTransaction)).toEqual([true, false]);
  });
});
