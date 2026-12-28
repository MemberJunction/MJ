import { describe, it, expect, vi } from 'vitest';
import { RunWithPostgreSQLMigrationRlsBypassCreate } from '../lib/pg-rls-bypass-create.js';
import type { MJConfig } from '../config.js';
import type { QueryRunner } from '../baseline/connection.js';

function makePgConfig(platform: 'postgresql' | 'sqlserver' = 'postgresql'): MJConfig {
  return {
    dbPlatform: platform,
    dbHost: 'localhost',
    dbPort: platform === 'postgresql' ? 5432 : 1433,
    dbDatabase: 'mj_test',
    codeGenLogin: 'mj_owner',
    codeGenPassword: 'secret',
    coreSchema: '__mj',
  } as unknown as MJConfig;
}

describe('RunWithPostgreSQLMigrationRlsBypassCreate', () => {
  it('skips PostgreSQL connections entirely on SQL Server', async () => {
    const openConn = vi.fn();
    const res = await RunWithPostgreSQLMigrationRlsBypassCreate(
      makePgConfig('sqlserver'),
      '__mj',
      async () => 'migrated',
      { OpenConnectionFn: openConn }
    );
    expect(res).toBe('migrated');
    expect(openConn).not.toHaveBeenCalled();
  });

  it('opens and closes a short-lived connection before migrating and a fresh one after to revoke CREATE', async () => {
    const events: string[] = [];
    let connCount = 0;
    const openConn = vi.fn(async () => {
      const id = ++connCount;
      events.push(`open-${id}`);
      let q = 0;
      return {
        dialect: 'postgres',
        database: 'mj_test',
        query: vi.fn(async (sql: string) => {
          q++;
          events.push(`query-${id}-${q}`);
          if (id === 1 && sql.includes('has_schema_privilege')) {
            return [{ HasCreate: false }];
          }
          return [];
        }),
        stream: vi.fn(),
        close: vi.fn(async () => {
          events.push(`close-${id}`);
        }),
      } as unknown as QueryRunner;
    });

    const res = await RunWithPostgreSQLMigrationRlsBypassCreate(
      makePgConfig('postgresql'),
      '__mj',
      async () => {
        events.push('skyway-migrate');
        return 'ok';
      },
      { OpenConnectionFn: openConn }
    );

    expect(res).toBe('ok');
    expect(openConn).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      'open-1',
      'query-1-1', // CREATE SCHEMA IF NOT EXISTS
      'query-1-2', // probe has_schema_privilege
      'query-1-3', // GRANT CREATE
      'close-1',   // closed BEFORE skyway.Migrate()
      'skyway-migrate',
      'open-2',
      'query-2-1', // REVOKE CREATE
      'close-2',
    ]);
  });

  it('does not open a second connection when CREATE was not granted', async () => {
    const openConn = vi.fn(async () => ({
      dialect: 'postgres',
      database: 'mj_test',
      query: vi.fn(async (sql: string) => (sql.includes('has_schema_privilege') ? [{ HasCreate: true }] : [])),
      stream: vi.fn(),
      close: vi.fn(async () => {}),
    } as unknown as QueryRunner));

    const res = await RunWithPostgreSQLMigrationRlsBypassCreate(
      makePgConfig('postgresql'),
      '__mj',
      async () => 'ok',
      { OpenConnectionFn: openConn }
    );

    expect(res).toBe('ok');
    expect(openConn).toHaveBeenCalledTimes(1);
  });

  it('revokes CREATE in finally even when skyway.Migrate throws', async () => {
    const revokeSql: string[] = [];
    let connCount = 0;
    const openConn = vi.fn(async () => {
      const id = ++connCount;
      return {
        dialect: 'postgres',
        database: 'mj_test',
        query: vi.fn(async (sql: string) => {
          if (id === 2) revokeSql.push(sql);
          if (id === 1 && sql.includes('has_schema_privilege')) return [{ HasCreate: false }];
          return [];
        }),
        stream: vi.fn(),
        close: vi.fn(async () => {}),
      } as unknown as QueryRunner;
    });

    await expect(
      RunWithPostgreSQLMigrationRlsBypassCreate(
        makePgConfig('postgresql'),
        '__mj',
        async () => {
          throw new Error('skyway failed');
        },
        { OpenConnectionFn: openConn }
      )
    ).rejects.toThrow('skyway failed');

    expect(openConn).toHaveBeenCalledTimes(2);
    expect(revokeSql[0]).toContain('REVOKE CREATE ON SCHEMA');
  });

  it('warns and still runs migration if acquire connection fails', async () => {
    const warnings: string[] = [];
    const openConn = vi.fn(async () => {
      throw new Error('transient connect failure');
    });

    const res = await RunWithPostgreSQLMigrationRlsBypassCreate(
      makePgConfig('postgresql'),
      '__mj',
      async () => 'migrated-anyway',
      { OpenConnectionFn: openConn, OnWarn: (w) => warnings.push(w) }
    );

    expect(res).toBe('migrated-anyway');
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('transient connect failure');
    expect(openConn).toHaveBeenCalledTimes(1);
  });

  it('revokes temporary CREATE and reraises on SIGINT or SIGTERM during migration', async () => {
    const revokeSql: string[] = [];
    let connCount = 0;
    const openConn = vi.fn(async () => {
      const id = ++connCount;
      return {
        dialect: 'postgres',
        database: 'mj_test',
        query: vi.fn(async (sql: string) => {
          if (id === 2) revokeSql.push(sql);
          if (id === 1 && sql.includes('has_schema_privilege')) return [{ HasCreate: false }];
          return [];
        }),
        stream: vi.fn(),
        close: vi.fn(async () => {}),
      } as unknown as QueryRunner;
    });

    const listeners = new Map<'SIGINT' | 'SIGTERM', () => void>();
    const reraised: Array<'SIGINT' | 'SIGTERM'> = [];
    const signalHooks = {
      On: (sig: 'SIGINT' | 'SIGTERM', fn: () => void) => {
        listeners.set(sig, fn);
      },
      Off: (sig: 'SIGINT' | 'SIGTERM', fn: () => void) => {
        if (listeners.get(sig) === fn) listeners.delete(sig);
      },
      Reraise: (sig: 'SIGINT' | 'SIGTERM') => {
        reraised.push(sig);
      },
    };

    let finishMigration!: () => void;
    const runPromise = RunWithPostgreSQLMigrationRlsBypassCreate(
      makePgConfig('postgresql'),
      '__mj',
      () =>
        new Promise<string>((resolve) => {
          finishMigration = () => resolve('done');
        }),
      { OpenConnectionFn: openConn, SignalHooks: signalHooks }
    );

    await vi.waitFor(() => expect(listeners.has('SIGTERM')).toBe(true));
    expect(listeners.has('SIGINT')).toBe(true);
    listeners.get('SIGTERM')!();
    await vi.waitFor(() => expect(reraised).toEqual(['SIGTERM']));

    expect(listeners.size).toBe(0);
    expect(openConn).toHaveBeenCalledTimes(2);
    expect(revokeSql).toHaveLength(1);
    expect(revokeSql[0]).toContain('REVOKE CREATE ON SCHEMA');

    // Settling the migration afterward must not open a third connection or double-revoke
    finishMigration();
    await runPromise;
    expect(openConn).toHaveBeenCalledTimes(2);
  });
});
