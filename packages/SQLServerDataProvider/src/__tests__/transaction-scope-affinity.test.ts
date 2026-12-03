import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as sql from 'mssql';
vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { mssqlState, MockConnectionPool, MockTransaction } from './helpers/mock-mssql';

/**
 * #4786 — a transaction open on a shared provider belongs to the async scope that began it. An
 * unrelated caller on the same instance runs on the pool: never inside the transaction, never queued
 * behind its COMMIT, never rolled back with it. lts/5 has no doomed-transaction guard, so that case is not
 * tested here.
 */
interface ProviderTestSurface {
  _pool: sql.ConnectionPool;
  _transaction: sql.Transaction | null;
  initializeQueueProcessor(): void;
  BeginTransaction(): Promise<void>;
  CommitTransaction(): Promise<void>;
  RollbackTransaction(): Promise<void>;
  ExecuteSQL(query: string, parameters?: unknown, options?: { ignoreAmbientTransaction?: boolean }): Promise<unknown>;
  ExecuteSQLBatch(queries: string[], parameters?: unknown[][], options?: { ignoreAmbientTransaction?: boolean }): Promise<unknown>;
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}
const via = (text: string): boolean | undefined => mssqlState.Queries.find((q) => q.sql === text)?.viaTransaction;

describe('SQLServerDataProvider — transaction scope affinity (#4786)', () => {
  let provider: ProviderTestSurface;

  beforeEach(() => {
    mssqlState.Reset();
    provider = new SQLServerDataProvider() as unknown as ProviderTestSurface;
    provider._pool = new MockConnectionPool() as unknown as sql.ConnectionPool;
    provider.initializeQueueProcessor();
  });

  it('A1 and its descendant roll back with A; unrelated B reads and writes on the pool', async () => {
    const aOpen = gate();
    const b = (async () => {
      await aOpen.wait;
      await provider.ExecuteSQL('SELECT 1 AS B1');
      await provider.ExecuteSQL("INSERT INTO T VALUES ('B2')");
    })();
    await provider.BeginTransaction();
    await provider.ExecuteSQL("INSERT INTO T VALUES ('A1')");
    await (async () => { await Promise.resolve(); await provider.ExecuteSQL("INSERT INTO T VALUES ('A-child')"); })();
    aOpen.open();
    await b;
    await provider.RollbackTransaction();

    expect(via("INSERT INTO T VALUES ('A1')")).toBe(true);
    expect(via("INSERT INTO T VALUES ('A-child')")).toBe(true);
    expect(via('SELECT 1 AS B1')).toBe(false);
    expect(via("INSERT INTO T VALUES ('B2')")).toBe(false);
  });

  it('continuous unrelated reads never enter the transaction and never fail across its commit', async () => {
    const aOpen = gate();
    let stop = false;
    const errors: string[] = [];
    const readers = Array.from({ length: 3 }, async () => {
      await aOpen.wait;
      while (!stop) {
        try { await provider.ExecuteSQL('SELECT 1 AS R'); } catch (e) { errors.push(String(e)); }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    });
    await provider.BeginTransaction();
    await provider.ExecuteSQL("INSERT INTO T VALUES ('A1')");
    aOpen.open();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await provider.CommitTransaction();
    stop = true;
    await Promise.all(readers);

    expect(errors).toEqual([]);
    expect(mssqlState.Queries.filter((q) => q.sql === 'SELECT 1 AS R').every((q) => !q.viaTransaction)).toBe(true);
    expect(mssqlState.EventKinds().filter((k) => k !== 'query')).toEqual(['begin', 'commit']);
  });

  it('an unrelated batch runs on the pool; the member\'s batch joins', async () => {
    const aOpen = gate();
    const b = (async () => { await aOpen.wait; await provider.ExecuteSQLBatch(['SELECT 2 AS B']); })();
    await provider.BeginTransaction();
    await provider.ExecuteSQLBatch(['SELECT 1 AS A']);
    aOpen.open();
    await b;
    await provider.CommitTransaction();
    expect(via('SELECT 1 AS A')).toBe(true);
    expect(via('SELECT 2 AS B')).toBe(false);
  });

  it('a member that opts out with ignoreAmbientTransaction still runs on the pool (#4514)', async () => {
    await provider.BeginTransaction();
    await provider.ExecuteSQL('SELECT 3 AS X', undefined, { ignoreAmbientTransaction: true });
    await provider.CommitTransaction();
    expect(via('SELECT 3 AS X')).toBe(false);
  });

  it('savepoint SQL issued from an unrelated scope that settles the nested frame still reaches the transaction', async () => {
    const settle = gate();
    const settler = (async () => { await settle.wait; await provider.RollbackTransaction(); })(); // predates the begin
    await provider.BeginTransaction();
    await provider.BeginTransaction();
    settle.open();
    await settler;
    await provider.CommitTransaction();

    const savepointSQL = mssqlState.Queries.filter((q) => /(SAVE|ROLLBACK) TRANSACTION SavePoint_/i.test(q.sql));
    expect(savepointSQL.map((q) => q.sql.match(/^\s*(\w+)/)?.[1]?.toUpperCase())).toEqual(['SAVE', 'ROLLBACK']);
    expect(savepointSQL.every((q) => q.viaTransaction === true)).toBe(true);
  });

  it('an unrelated caller that begins while a transaction is open joins it as a savepoint and becomes a member', async () => {
    const aOpen = gate();
    const b = (async () => {
      await aOpen.wait;
      await provider.BeginTransaction();
      await provider.ExecuteSQL("INSERT INTO T VALUES ('B-joined')");
      await provider.CommitTransaction();
    })();
    await provider.BeginTransaction();
    aOpen.open();
    await b;
    await provider.CommitTransaction();
    expect(via("INSERT INTO T VALUES ('B-joined')")).toBe(true);
  });

  it('a metadata refresh armed inside the transaction scope runs outside it, even when it does not wait', async () => {
    const refreshed = gate();
    class RefreshProbe extends SQLServerDataProvider {
      public refreshWasMember: boolean | null = null;
      protected override get MetadataMemberRefreshDelayMs(): number {
        return 1;
      }
      // Isolates the detachment: the real refresh first waits for the transaction to end (#4486).
      protected override get MetadataMemberRefreshMustWait(): boolean {
        return false;
      }
      public override async Refresh(): Promise<boolean> {
        this.refreshWasMember = this.IsCallerInAmbientTransaction();
        refreshed.open();
        return true;
      }
      public ArmMetadataRefresh(): void {
        this.scheduleMetadataMemberRefresh(); // as a member-entity save inside the transaction does
      }
      public get CallerIsMember(): boolean {
        return this.IsCallerInAmbientTransaction();
      }
    }
    const probe = new RefreshProbe();
    const surface = probe as unknown as ProviderTestSurface;
    surface._pool = new MockConnectionPool() as unknown as sql.ConnectionPool;
    surface.initializeQueueProcessor();
    await probe.BeginTransaction();
    probe.ArmMetadataRefresh();
    await refreshed.wait;
    expect(probe.CallerIsMember).toBe(true);
    expect(probe.refreshWasMember).toBe(false);
    await probe.RollbackTransaction();
  });

  it.each(['commit', 'rollback'] as const)('a metadata refresh armed inside an open transaction waits for its %s, then runs outside it (#4486)', async (end) => {
    vi.useFakeTimers();
    try {
      class WaitProbe extends SQLServerDataProvider {
        /** Transaction depth and membership seen by each refresh. */
        public refreshes: Array<{ depth: number; member: boolean }> = [];
        public override async Refresh(): Promise<boolean> {
          this.refreshes.push({ depth: this.transactionDepth, member: this.IsCallerInAmbientTransaction() });
          return true;
        }
        public ArmMetadataRefresh(): void {
          this.scheduleMetadataMemberRefresh(); // as a member-entity save inside the transaction does
        }
      }
      const probe = new WaitProbe();
      const surface = probe as unknown as ProviderTestSurface;
      surface._pool = new MockConnectionPool() as unknown as sql.ConnectionPool;
      surface.initializeQueueProcessor();
      const windowMs = SQLServerDataProvider.MetadataDatasetRefreshDebounceMs;
      await probe.BeginTransaction();
      probe.ArmMetadataRefresh();

      // Several windows pass with the transaction open: a read now would block on its locks or see
      // the pre-commit snapshot, so the refresh keeps re-arming instead of running.
      await vi.advanceTimersByTimeAsync(windowMs * 5);
      expect(probe.refreshes).toEqual([]);

      await (end === 'commit' ? probe.CommitTransaction() : probe.RollbackTransaction());
      await vi.advanceTimersByTimeAsync(windowMs + 1);
      expect(probe.refreshes).toEqual([{ depth: 0, member: false }]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a failed outermost begin leaves no handle behind, so a later metadata refresh does not wait', async () => {
    vi.useFakeTimers();
    try {
      class FailedBeginProbe extends SQLServerDataProvider {
        public refreshes = 0;
        public override async Refresh(): Promise<boolean> {
          this.refreshes++;
          return true;
        }
        public ArmMetadataRefresh(): void {
          this.scheduleMetadataMemberRefresh(); // as a member-entity save does
        }
      }
      const probe = new FailedBeginProbe();
      const surface = probe as unknown as ProviderTestSurface;
      surface._pool = new MockConnectionPool() as unknown as sql.ConnectionPool;
      surface.initializeQueueProcessor();
      vi.spyOn(MockTransaction.prototype, 'begin').mockRejectedValueOnce(new Error('connection lost'));

      await expect(probe.BeginTransaction()).rejects.toThrow('connection lost');
      expect(surface._transaction ?? null).toBeNull();
      expect(probe.inTransaction).toBe(false);

      probe.ArmMetadataRefresh();
      await vi.advanceTimersByTimeAsync(SQLServerDataProvider.MetadataDatasetRefreshDebounceMs + 1);
      expect(probe.refreshes).toBe(1);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });
});
