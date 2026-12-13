import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as sql from 'mssql';

vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());

import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { BaseEntity, EntitySaveOptions } from '@memberjunction/core';
import {
  SQL_SERVER_DEADLOCK_ERROR_NUMBER,
  DEFAULT_MAX_DEADLOCK_RETRIES,
  DEFAULT_DEADLOCK_BACKOFF_MS,
  IsSqlServerDeadlockError,
  ComputeDeadlockRetryDelayMs,
  ExecuteWithDeadlockRetry,
} from '../deadlockRetry';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { mssqlState, MockConnectionPool, MockTransaction } from './helpers/mock-mssql';
import {
  TEST_USER,
  makeWidgetEntityInfo,
  makeNewWidgetEntity,
  savedWidgetRow,
} from './helpers/entity-fixtures';

function makeSqlError(
  message: string,
  extra: Record<string, unknown> = {}
): Error & Record<string, unknown> {
  return Object.assign(new Error(message), extra);
}

interface ProviderTestSurface {
  _pool: sql.ConnectionPool;
  _transaction: sql.Transaction | null;
  _datetimeOffsetTestComplete: boolean;
  _needsDatetimeOffsetAdjustment: boolean;
  initializeQueueProcessor(): void;
  BeginTransaction(): Promise<void>;
  CommitTransaction(): Promise<void>;
  RollbackTransaction(): Promise<void>;
  ExecuteSQL(query: string, parameters?: unknown, options?: Record<string, unknown>, contextUser?: UserInfo): Promise<unknown>;
  ExecuteSQLBatch(queries: string[], parameters?: unknown[][], options?: Record<string, unknown>, contextUser?: UserInfo): Promise<unknown>;
}

class DeadlockSaveTestProvider extends SQLServerDataProvider {
  private testEntities: EntityInfo[] = [];

  public override get Entities(): EntityInfo[] {
    return this.testEntities;
  }

  public override get MJCoreSchemaName(): string {
    return '__mj';
  }

  public AttachPool(pool: MockConnectionPool): void {
    const surface = this as unknown as ProviderTestSurface;
    surface._pool = pool as unknown as sql.ConnectionPool;
    surface._datetimeOffsetTestComplete = true;
    surface._needsDatetimeOffsetAdjustment = false;
  }

  protected override async HandleEntityActions(): Promise<never[]> {
    return [];
  }

  protected override async HandleEntityAIActions(): Promise<void> {
    // no-op for hermetic test
  }
}

describe('IsSqlServerDeadlockError', () => {
  it('detects numeric SQL Server error 1205', () => {
    const err = makeSqlError('Transaction was deadlocked', { number: SQL_SERVER_DEADLOCK_ERROR_NUMBER });
    expect(IsSqlServerDeadlockError(err)).toBe(true);
  });

  it('detects string SQL Server error number "1205"', () => {
    const err = makeSqlError('Deadlock', { number: '1205' });
    expect(IsSqlServerDeadlockError(err)).toBe(true);
  });

  it('detects nested originalError.number === 1205 and tedious originalError.info.number === 1205', () => {
    const directOriginal = makeSqlError('Request failed', {
      originalError: makeSqlError('deadlock', { number: 1205 }),
    });
    const tediousOriginal = makeSqlError('Request failed', {
      originalError: { info: { number: 1205, message: 'deadlocked' } },
    });
    expect(IsSqlServerDeadlockError(directOriginal)).toBe(true);
    expect(IsSqlServerDeadlockError(tediousOriginal)).toBe(true);
  });

  it('detects 1205 inside precedingErrors and ES2022 cause chain', () => {
    const withPreceding = makeSqlError('Statement aborted', {
      number: 3930,
      precedingErrors: [
        makeSqlError('Other warning', { number: 50000 }),
        makeSqlError('Transaction (Process ID 62) was deadlocked', { number: 1205 }),
      ],
    });
    const withCause = makeSqlError('Wrapper error', {
      cause: makeSqlError('inner', { number: 1205 }),
    });
    expect(IsSqlServerDeadlockError(withPreceding)).toBe(true);
    expect(IsSqlServerDeadlockError(withCause)).toBe(true);
  });

  it('detects SQL Server deadlock victim message fallback when number is missing', () => {
    const err = new Error(
      'Transaction (Process ID 62) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.'
    );
    expect(IsSqlServerDeadlockError(err)).toBe(true);
    expect(IsSqlServerDeadlockError('chosen as the deadlock victim')).toBe(true);
  });

  it('ignores "deadlock victim" appearing only inside the echoed SQL Query section', () => {
    const err = makeSqlError(
      "Error executing SQL\n    Error: Violation of UNIQUE KEY constraint 'UQ_Notes'.\n    Query: INSERT INTO Notes (Body) VALUES (N'deadlock victim')",
      { number: 2627 }
    );
    expect(IsSqlServerDeadlockError(err)).toBe(false);
  });

  it('returns false for non-deadlock SQL errors, null, primitives, and cyclic objects', () => {
    expect(IsSqlServerDeadlockError(makeSqlError('PK violation', { number: 2627 }))).toBe(false);
    expect(IsSqlServerDeadlockError(makeSqlError('Unique index violation', { number: 2601 }))).toBe(false);
    expect(IsSqlServerDeadlockError(makeSqlError('FK violation', { number: 547 }))).toBe(false);
    expect(IsSqlServerDeadlockError(makeSqlError('Permission denied', { number: 229 }))).toBe(false);
    expect(IsSqlServerDeadlockError(new Error('Incorrect syntax near FROM'))).toBe(false);
    expect(IsSqlServerDeadlockError(null)).toBe(false);
    expect(IsSqlServerDeadlockError(undefined)).toBe(false);
    expect(IsSqlServerDeadlockError(1205)).toBe(false);

    const cyclic: Record<string, unknown> = { message: 'normal error' };
    cyclic.originalError = cyclic;
    expect(IsSqlServerDeadlockError(cyclic)).toBe(false);
  });
});

describe('ComputeDeadlockRetryDelayMs & ExecuteWithDeadlockRetry', () => {
  it('computes bounded jittered backoff delays from the schedule', () => {
    expect(ComputeDeadlockRetryDelayMs(0, DEFAULT_DEADLOCK_BACKOFF_MS, () => 0)).toBe(50);
    expect(ComputeDeadlockRetryDelayMs(1, DEFAULT_DEADLOCK_BACKOFF_MS, () => 0)).toBe(150);
    expect(ComputeDeadlockRetryDelayMs(2, DEFAULT_DEADLOCK_BACKOFF_MS, () => 0)).toBe(350);
    expect(ComputeDeadlockRetryDelayMs(0, DEFAULT_DEADLOCK_BACKOFF_MS, () => 1)).toBe(75);
    expect(ComputeDeadlockRetryDelayMs(2, DEFAULT_DEADLOCK_BACKOFF_MS, () => 1)).toBe(525);
    // Clamps beyond schedule length to last slot
    expect(ComputeDeadlockRetryDelayMs(10, DEFAULT_DEADLOCK_BACKOFF_MS, () => 0)).toBe(350);
  });

  it('retries transient 1205 errors and resolves when a retry succeeds', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await ExecuteWithDeadlockRetry(
      async () => {
        calls++;
        if (calls < 3) {
          throw makeSqlError('deadlock victim', { number: 1205 });
        }
        return 'ok';
      },
      {
        DelayFn: async (ms) => {
          delays.push(ms);
        },
        RandomFn: () => 0,
      }
    );

    expect(result).toBe('ok');
    expect(calls).toBe(3);
    expect(delays).toEqual([50, 150]);
  });

  it('throws cleanly after exhausting MaxRetries', async () => {
    const delays: number[] = [];
    let calls = 0;
    await expect(
      ExecuteWithDeadlockRetry(
        async () => {
          calls++;
          throw makeSqlError(`deadlock #${calls}`, { number: 1205 });
        },
        {
          MaxRetries: DEFAULT_MAX_DEADLOCK_RETRIES,
          DelayFn: async (ms) => {
            delays.push(ms);
          },
          RandomFn: () => 0,
        }
      )
    ).rejects.toThrow('deadlock #4');

    expect(calls).toBe(DEFAULT_MAX_DEADLOCK_RETRIES + 1);
    expect(delays).toEqual([50, 150, 350]);
  });

  it('does not retry non-deadlock errors', async () => {
    const delays: number[] = [];
    let calls = 0;
    await expect(
      ExecuteWithDeadlockRetry(
        async () => {
          calls++;
          throw makeSqlError('FK violation', { number: 547 });
        },
        {
          DelayFn: async (ms) => {
            delays.push(ms);
          },
        }
      )
    ).rejects.toThrow('FK violation');

    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });
});

describe('SQLServerDataProvider deadlock 1205 retry & explicit transaction atomicity guard', () => {
  let pool: MockConnectionPool;
  let provider: DeadlockSaveTestProvider;

  beforeEach(() => {
    vi.useFakeTimers();
    mssqlState.Reset();
    pool = new MockConnectionPool();
    provider = new DeadlockSaveTestProvider();
    provider.ConcurrencyCheck = 'off';
    provider.AttachPool(pool);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('auto-commit ExecuteSQL retries on SQL Server 1205 and succeeds on attempt 3', async () => {
    mssqlState.QueueResult({ error: makeSqlError('Transaction (Process ID 62) was deadlocked and chosen as the deadlock victim.', { number: 1205 }) });
    mssqlState.QueueResult({ error: makeSqlError('Transaction (Process ID 62) was deadlocked and chosen as the deadlock victim.', { number: 1205 }) });
    mssqlState.QueueResult({ rows: [{ ID: 'row-1', Name: 'Recovered' }] });

    const promise = provider.ExecuteSQL('SELECT ID, Name FROM Widget WHERE ID = @id', { id: 'row-1' }, { description: 'load widget' });
    await vi.runAllTimersAsync();
    const rows = await promise;

    expect(rows).toEqual([{ ID: 'row-1', Name: 'Recovered' }]);
    expect(mssqlState.Queries).toHaveLength(3);
    expect(mssqlState.Queries.every((q) => !q.viaTransaction)).toBe(true);
    expect(mssqlState.Queries.every((q) => q.inputs.some((i) => i.name === 'id' && i.value === 'row-1'))).toBe(true);
  });

  it('auto-commit ExecuteSQL throws cleanly after exhausting max retries, preserving error number 1205', async () => {
    for (let i = 0; i < 4; i++) {
      mssqlState.QueueResult({
        error: makeSqlError('Transaction (Process ID 62) was deadlocked and chosen as the deadlock victim.', { number: 1205 }),
      });
    }

    const promise = provider.ExecuteSQL('EXEC [__mj].spCreateArtifact @Name=@n', { n: 'Test' });
    const assertion = expect(promise).rejects.toMatchObject({
      number: 1205,
      message: expect.stringContaining('deadlock victim'),
    });
    await vi.runAllTimersAsync();
    await assertion;

    expect(mssqlState.Queries).toHaveLength(DEFAULT_MAX_DEADLOCK_RETRIES + 1);
  });

  it('auto-commit Save() retries spCreate* on SQL Server 1205 and succeeds idempotently', async () => {
    const entityInfo = makeWidgetEntityInfo();
    const entity = makeNewWidgetEntity(entityInfo, TEST_USER);
    entity.Set('Name', 'Artifact Header');

    mssqlState.QueueResult({
      error: makeSqlError(
        'Transaction (Process ID 62) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.',
        { number: 1205 }
      ),
    });
    mssqlState.QueueResult({ rows: [{ ...savedWidgetRow(), ID: 'w-created-1', Name: 'Artifact Header' }] });

    const savePromise = provider.Save(entity as BaseEntity, TEST_USER, new EntitySaveOptions());
    await vi.runAllTimersAsync();
    const savedRow = (await savePromise) as Record<string, unknown>;

    expect(savedRow.ID).toBe('w-created-1');
    expect(savedRow.Name).toBe('Artifact Header');
    expect(mssqlState.Queries).toHaveLength(2);
    expect(mssqlState.Queries[0].sql).toBe(mssqlState.Queries[1].sql);
    expect(mssqlState.Queries[0].sql).toContain('spCreateWidget');
  });

  it('auto-commit ExecuteSQLBatch retries on SQL Server 1205 and succeeds on retry', async () => {
    mssqlState.QueueResult({ error: makeSqlError('deadlock victim', { number: 1205 }) });
    mssqlState.QueueResult({ recordsets: [[{ A: 1 }], [{ B: 2 }]] });

    const promise = provider.ExecuteSQLBatch(['SELECT 1 AS A', 'SELECT 2 AS B']);
    await vi.runAllTimersAsync();
    const resultSets = await promise;

    expect(resultSets).toEqual([[{ A: 1 }], [{ B: 2 }]]);
    expect(mssqlState.Queries).toHaveLength(2);
  });

  it('CRITICAL ATOMICITY GUARD: ExecuteSQL inside BeginTransaction does NOT retry on 1205 and propagates immediately', async () => {
    const surface = provider as unknown as ProviderTestSurface;
    surface.initializeQueueProcessor();
    await surface.BeginTransaction();

    mssqlState.QueueResult({ error: makeSqlError('deadlock victim', { number: 1205 }) });
    mssqlState.QueueResult({ rows: [{ ShouldNeverRun: true }] });

    await expect(surface.ExecuteSQL('EXEC [__mj].spCreateArtifact')).rejects.toMatchObject({
      number: 1205,
      message: expect.stringContaining('deadlock victim'),
    });

    // Exactly 1 query executed inside the transaction — zero retries!
    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].viaTransaction).toBe(true);
    await surface.RollbackTransaction();
  });

  it('CRITICAL ATOMICITY GUARD: ExecuteSQL with explicit connectionSource Transaction does NOT retry on 1205', async () => {
    const explicitTx = new sql.Transaction(pool as unknown as sql.ConnectionPool) as unknown as MockTransaction;
    await explicitTx.begin();

    mssqlState.QueueResult({ error: makeSqlError('deadlock victim', { number: 1205 }) });
    mssqlState.QueueResult({ rows: [{ ShouldNeverRun: true }] });

    await expect(
      provider.ExecuteSQL('EXEC [__mj].spCreateArtifact', null, {
        connectionSource: explicitTx as unknown as sql.Transaction,
      })
    ).rejects.toMatchObject({
      number: 1205,
      message: expect.stringContaining('deadlock victim'),
    });

    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].viaTransaction).toBe(true);
    await explicitTx.rollback();
  });

  it('CRITICAL ATOMICITY GUARD: ExecuteSQLBatch inside ambient transaction does NOT retry on 1205', async () => {
    const surface = provider as unknown as ProviderTestSurface;
    surface.initializeQueueProcessor();
    await surface.BeginTransaction();

    mssqlState.QueueResult({ error: makeSqlError('deadlock victim', { number: 1205 }) });
    mssqlState.QueueResult({ recordsets: [[{ ShouldNeverRun: true }]] });

    await expect(surface.ExecuteSQLBatch(['SELECT 1', 'SELECT 2'])).rejects.toMatchObject({
      number: 1205,
      message: expect.stringContaining('deadlock victim'),
    });

    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].viaTransaction).toBe(true);
    await surface.RollbackTransaction();
  });
});
