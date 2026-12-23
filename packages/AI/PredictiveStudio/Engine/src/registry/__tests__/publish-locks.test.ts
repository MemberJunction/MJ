/** `PublishLocks` (Task M3.2, D4-91): retry exhaustion, PostgreSQL savepoint isolation, and lock query structure. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EntityTransactionScope, IMetadataProvider, IRunQueryProvider, RunQueryParams, RunQueryResult, UserInfo } from '@memberjunction/core';

import { FakeClock, GateTestStore, GateWorld } from '../../__tests__/fakes/gate-test-store';
import { PUBLISH_LOCK_QUERIES, PublishLocks } from '../publish-locks';

const QUERIES_DIR = join(__dirname, '..', '..', '..', '..', '..', '..', '..', 'metadata', 'queries', 'SQL');

/**
 * Simulates a PostgreSQL provider inside an ambient transaction (`IsInTransaction: true`): any failed query
 * sets `aborted = true` (SQLSTATE `25P02`) so subsequent queries immediately fail with `25P02` unless a nested
 * `BeginEntityTransaction()` savepoint rolls back and clears the aborted state.
 */
function createPgAmbientLockProvider(outcomes: Array<'lock-busy' | 'ok' | Error>) {
  const events: string[] = [];
  let depth = 1; // outer ambient transaction is already open
  let aborted = false;
  let abortedAtDepth: number | null = null;
  let attemptIdx = 0;

  const provider = {
    SupportsEntityTransactions: true as const,
    get IsInTransaction(): boolean {
      return depth > 0;
    },
    async BeginEntityTransaction(): Promise<EntityTransactionScope> {
      if (aborted) {
        throw new Error('25P02: current transaction is aborted, commands ignored until end of transaction block');
      }
      depth++;
      const myDepth = depth;
      events.push(`savepoint:begin:${myDepth}`);
      let settled = false;
      return {
        IsNested: true,
        async Commit(): Promise<void> {
          if (settled) return;
          settled = true;
          if (aborted) {
            throw new Error('25P02: cannot release savepoint in aborted transaction');
          }
          events.push(`savepoint:commit:${myDepth}`);
          depth--;
        },
        async Rollback(): Promise<void> {
          if (settled) return;
          settled = true;
          events.push(`savepoint:rollback:${myDepth}`);
          if (abortedAtDepth !== null && abortedAtDepth >= myDepth) {
            aborted = false;
            abortedAtDepth = null;
          }
          depth--;
        },
      };
    },
    async RunQuery(params: RunQueryParams, _contextUser?: UserInfo): Promise<RunQueryResult> {
      events.push(`query:${params.QueryName}:depth=${depth}`);
      if (aborted) {
        return {
          QueryID: 'q-1',
          QueryName: params.QueryName ?? '',
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 1,
          ErrorMessage: 'current transaction is aborted, commands ignored until end of transaction block (25P02)',
        };
      }
      const next = outcomes[attemptIdx++] ?? 'ok';
      if (next instanceof Error) {
        aborted = true;
        abortedAtDepth = depth;
        throw next;
      }
      if (next === 'lock-busy') {
        aborted = true;
        abortedAtDepth = depth;
        return {
          QueryID: 'q-1',
          QueryName: params.QueryName ?? '',
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ExecutionTime: 1,
          ErrorMessage: 'invalid input syntax for type integer: "lock_not_available: another publish holds the pipeline lock"',
        };
      }
      return {
        QueryID: 'q-1',
        QueryName: params.QueryName ?? '',
        Success: true,
        Results: [{ ID: 'P' }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      };
    },
  };

  return {
    provider: provider as unknown as IMetadataProvider & IRunQueryProvider,
    events,
    isAborted: () => aborted,
    currentDepth: () => depth,
  };
}

describe('PublishLocks', () => {
  it('reports the attempts and the last error of a wait that ran out', async () => {
    const store = new GateTestStore();
    store.LockFailures = 1_000;
    const attempt = await PublishLocks.Acquire(PUBLISH_LOCK_QUERIES.LockPipeline, { PipelineID: 'P' }, { ContextUser: GateWorld.User, Provider: store.Provider() }, new FakeClock());
    expect(attempt).toMatchObject({ Acquired: false, Attempts: 12 });
    expect(attempt.Acquired === false && attempt.LastError).toContain('Lock request time out period exceeded');
  });

  it('isolates retries in nested savepoints inside a PostgreSQL ambient transaction so lock contention never causes 25P02 poisoning', async () => {
    const harness = createPgAmbientLockProvider(['lock-busy', 'lock-busy', 'ok']);
    const clock = new FakeClock();
    const attempt = await PublishLocks.Acquire(
      PUBLISH_LOCK_QUERIES.LockPipeline,
      { PipelineID: 'P' },
      { ContextUser: GateWorld.User, Provider: harness.provider },
      clock,
    );

    expect(attempt).toEqual({ Acquired: true, Rows: [{ ID: 'P' }] });
    expect(harness.isAborted()).toBe(false);
    expect(harness.currentDepth()).toBe(1);
    expect(harness.events).toEqual([
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockPipeline}:depth=2`,
      'savepoint:rollback:2',
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockPipeline}:depth=2`,
      'savepoint:rollback:2',
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockPipeline}:depth=2`,
      'savepoint:commit:2',
    ]);
  });

  it('rolls back the attempt savepoint and rethrows immediately when RunQuery throws inside an ambient transaction', async () => {
    const harness = createPgAmbientLockProvider([new Error('connection lost')]);
    await expect(
      PublishLocks.Acquire(
        PUBLISH_LOCK_QUERIES.LockModel,
        { ModelID: 'M' },
        { ContextUser: GateWorld.User, Provider: harness.provider },
        new FakeClock(),
      ),
    ).rejects.toThrow('connection lost');
    expect(harness.isAborted()).toBe(false);
    expect(harness.currentDepth()).toBe(1);
    expect(harness.events).toEqual([
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockModel}:depth=2`,
      'savepoint:rollback:2',
    ]);
  });

  it('TryAcquireOnce isolates a single failed lock attempt in a savepoint so the outer PostgreSQL transaction stays usable', async () => {
    const busyHarness = createPgAmbientLockProvider(['lock-busy']);
    const busyResult = await PublishLocks.TryAcquireOnce(
      PUBLISH_LOCK_QUERIES.LockModel,
      { ModelID: 'M' },
      { ContextUser: GateWorld.User, Provider: busyHarness.provider },
    );
    expect(busyResult.Success).toBe(false);
    expect(busyHarness.isAborted()).toBe(false);
    expect(busyHarness.currentDepth()).toBe(1);
    expect(busyHarness.events).toEqual([
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockModel}:depth=2`,
      'savepoint:rollback:2',
    ]);

    const okHarness = createPgAmbientLockProvider(['ok']);
    const okResult = await PublishLocks.TryAcquireOnce(
      PUBLISH_LOCK_QUERIES.LockModel,
      { ModelID: 'M' },
      { ContextUser: GateWorld.User, Provider: okHarness.provider },
    );
    expect(okResult.Success).toBe(true);
    expect(okHarness.isAborted()).toBe(false);
    expect(okHarness.currentDepth()).toBe(1);
    expect(okHarness.events).toEqual([
      'savepoint:begin:2',
      `query:${PUBLISH_LOCK_QUERIES.LockModel}:depth=2`,
      'savepoint:commit:2',
    ]);
  });

  it.each([
    'predictive-studio-lock-pipeline.pg.sql',
    'predictive-studio-lock-model.pg.sql',
  ])('%s evaluates pg_try_advisory_xact_lock in a MATERIALIZED CTE joined via CROSS JOIN LATERAL before FOR UPDATE NOWAIT', (file) => {
    const sql = readFileSync(join(QUERIES_DIR, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(sql).toContain('WITH lk AS MATERIALIZED (');
    expect(sql).toContain('pg_try_advisory_xact_lock(');
    expect(sql).toContain('CROSS JOIN LATERAL (');
    expect(sql).toMatch(/FOR UPDATE OF \w+ NOWAIT/);
  });
});
