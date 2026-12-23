import { describe, it, expect, vi } from 'vitest';
import * as sql from 'mssql';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

/**
 * Tests for the per-pool shared view-column-order cache (issue #3102).
 *
 * MJServer creates 1–2 fresh provider instances per GraphQL request around the same
 * boot-time connection pools. The `sys.columns` scan that captures each view's physical
 * column order must run once per POOL per process — not once per provider instance —
 * while staying correct across multiple pools (RW + RO datasources can point at
 * different databases where the same schema.view has different column orders).
 *
 * These tests drive the private loadViewColumnOrderCache/scanViewColumnOrder path via a
 * structural cast and stub ExecuteSQL — no live database needed.
 */

/** Structural view of the provider's private surface exercised by these tests. */
interface ProviderTestSurface {
  _pool: sql.ConnectionPool;
  _viewColumnOrderCache: Map<string, string[]>;
  loadViewColumnOrderCache(): Promise<void>;
  ExecuteSQL(query: string, parameters?: unknown, options?: unknown): Promise<unknown>;
}

type ViewColumnRow = { SchemaName: string; ViewName: string; ColumnName: string };

const SAMPLE_ROWS: ViewColumnRow[] = [
  { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'ID' },
  { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'Name' },
  { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'Email' },
  { SchemaName: '__mj', ViewName: 'vwRoles', ColumnName: 'ID' },
  { SchemaName: '__mj', ViewName: 'vwRoles', ColumnName: 'RoleName' },
];

function makeProvider(pool: object, rows: ViewColumnRow[] | (() => Promise<ViewColumnRow[]>)): {
  provider: ProviderTestSurface;
  executeSpy: ReturnType<typeof vi.fn>;
} {
  const provider = new SQLServerDataProvider() as unknown as ProviderTestSurface;
  provider._pool = pool as sql.ConnectionPool;
  const executeSpy = vi.fn(async () => (typeof rows === 'function' ? rows() : rows));
  provider.ExecuteSQL = executeSpy;
  return { provider, executeSpy };
}

describe('SQLServerDataProvider - per-pool view column order cache', () => {
  it('scans sys.columns once and populates the instance cache in view column order', async () => {
    const pool = {};
    const { provider, executeSpy } = makeProvider(pool, SAMPLE_ROWS);

    await provider.loadViewColumnOrderCache();

    expect(executeSpy).toHaveBeenCalledTimes(1);
    expect(provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['ID', 'Name', 'Email']);
    expect(provider._viewColumnOrderCache.get('__mj.vwroles')).toEqual(['ID', 'RoleName']);
  });

  it('shares one scan across multiple provider instances on the same pool', async () => {
    const pool = {};
    const a = makeProvider(pool, SAMPLE_ROWS);
    const b = makeProvider(pool, SAMPLE_ROWS);

    await a.provider.loadViewColumnOrderCache();
    await b.provider.loadViewColumnOrderCache();

    // First instance scanned; second resolved from the shared per-pool cache.
    expect(a.executeSpy).toHaveBeenCalledTimes(1);
    expect(b.executeSpy).not.toHaveBeenCalled();
    expect(b.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['ID', 'Name', 'Email']);
  });

  it('de-duplicates concurrent loads onto a single in-flight scan', async () => {
    const pool = {};
    let resolveScan: (rows: ViewColumnRow[]) => void = () => undefined;
    const gated = new Promise<ViewColumnRow[]>((resolve) => {
      resolveScan = resolve;
    });
    const a = makeProvider(pool, () => gated);
    const b = makeProvider(pool, () => gated);

    const loadA = a.provider.loadViewColumnOrderCache();
    const loadB = b.provider.loadViewColumnOrderCache();
    resolveScan(SAMPLE_ROWS);
    await Promise.all([loadA, loadB]);

    expect(a.executeSpy.mock.calls.length + b.executeSpy.mock.calls.length).toBe(1);
    expect(a.provider._viewColumnOrderCache.get('__mj.vwroles')).toEqual(['ID', 'RoleName']);
    expect(b.provider._viewColumnOrderCache.get('__mj.vwroles')).toEqual(['ID', 'RoleName']);
  });

  it('keeps caches independent across different pools (multi-database correctness)', async () => {
    const poolA = {};
    const poolB = {};
    const rowsB: ViewColumnRow[] = [
      // Same schema.view name, DIFFERENT physical order — must not leak across pools.
      { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'Email' },
      { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'ID' },
      { SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'Name' },
    ];
    const a = makeProvider(poolA, SAMPLE_ROWS);
    const b = makeProvider(poolB, rowsB);

    await a.provider.loadViewColumnOrderCache();
    await b.provider.loadViewColumnOrderCache();

    expect(a.executeSpy).toHaveBeenCalledTimes(1);
    expect(b.executeSpy).toHaveBeenCalledTimes(1);
    expect(a.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['ID', 'Name', 'Email']);
    expect(b.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['Email', 'ID', 'Name']);
  });

  it('falls back to an empty cache on scan failure and retries on the next load', async () => {
    const pool = {};
    const failing = makeProvider(pool, () => Promise.reject(new Error('boom')));

    await failing.provider.loadViewColumnOrderCache();
    expect(failing.provider._viewColumnOrderCache.size).toBe(0);

    // The failed entry must not be pinned — a later provider on the same pool rescans.
    const retry = makeProvider(pool, SAMPLE_ROWS);
    await retry.provider.loadViewColumnOrderCache();
    expect(retry.executeSpy).toHaveBeenCalledTimes(1);
    expect(retry.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['ID', 'Name', 'Email']);
  });

  it('InvalidateViewColumnOrderCache forces a rescan for that pool only', async () => {
    const poolA = {};
    const poolB = {};
    const a1 = makeProvider(poolA, SAMPLE_ROWS);
    const b1 = makeProvider(poolB, SAMPLE_ROWS);
    await a1.provider.loadViewColumnOrderCache();
    await b1.provider.loadViewColumnOrderCache();

    SQLServerDataProvider.InvalidateViewColumnOrderCache(poolA as sql.ConnectionPool);

    const a2 = makeProvider(poolA, SAMPLE_ROWS);
    const b2 = makeProvider(poolB, SAMPLE_ROWS);
    await a2.provider.loadViewColumnOrderCache();
    await b2.provider.loadViewColumnOrderCache();

    expect(a2.executeSpy).toHaveBeenCalledTimes(1); // invalidated → rescanned
    expect(b2.executeSpy).not.toHaveBeenCalled(); // untouched pool → shared cache hit
  });

  it('shares one sys.columns scan across pools connecting as the same SQL login to the same database and propagates invalidation', async () => {
    const rwPool = { config: { server: 'sql.mj.internal', port: 1433, database: 'MJProd' } };
    const roPool = { config: { server: 'SQL.MJ.INTERNAL', port: 1433, database: 'mjprod' } };
    const codegenPool = { config: { server: 'sql.mj.internal', port: 1433, database: 'MJProd' } };
    const otherDbPool = { config: { server: 'sql.mj.internal', port: 1433, database: 'MJTenantB' } };

    // Clean any prior DB-keyed entries for these synthetic hosts
    SQLServerDataProvider.InvalidateViewColumnOrderCache(rwPool as object as sql.ConnectionPool);
    SQLServerDataProvider.InvalidateViewColumnOrderCache(otherDbPool as object as sql.ConnectionPool);

    const rw = makeProvider(rwPool, SAMPLE_ROWS);
    const ro = makeProvider(roPool, SAMPLE_ROWS);
    const cg = makeProvider(codegenPool, SAMPLE_ROWS);
    const other = makeProvider(otherDbPool, [{ SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'Email' }]);

    await Promise.all([
      rw.provider.loadViewColumnOrderCache(),
      ro.provider.loadViewColumnOrderCache(),
      cg.provider.loadViewColumnOrderCache(),
    ]);
    await other.provider.loadViewColumnOrderCache();

    // All 3 pools on MJProd shared ONE sys.columns scan; MJTenantB ran its own isolated scan
    expect(rw.executeSpy.mock.calls.length + ro.executeSpy.mock.calls.length + cg.executeSpy.mock.calls.length).toBe(1);
    expect(other.executeSpy).toHaveBeenCalledTimes(1);
    expect(ro.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['ID', 'Name', 'Email']);
    expect(other.provider._viewColumnOrderCache.get('__mj.vwusers')).toEqual(['Email']);

    // Invalidating via codegenPool (e.g. RSU DDL refresh) invalidates RW/RO on MJProd without touching MJTenantB
    SQLServerDataProvider.InvalidateViewColumnOrderCache(codegenPool as object as sql.ConnectionPool);

    const rwAfter = makeProvider(rwPool, SAMPLE_ROWS);
    const otherAfter = makeProvider(otherDbPool, SAMPLE_ROWS);
    await rwAfter.provider.loadViewColumnOrderCache();
    await otherAfter.provider.loadViewColumnOrderCache();

    expect(rwAfter.executeSpy).toHaveBeenCalledTimes(1);
    expect(otherAfter.executeSpy).not.toHaveBeenCalled();
  });

  it('never shares a scan across pools with different logins on the same database (sys.columns is permission-filtered)', async () => {
    // sys.columns lists only objects the login can see. A scan through the read-only or CodeGen
    // login may lack views the read-write login can see; serving it to the RW pool would send
    // save-capture for those views back to metadata order — the #3102 misrouting this cache
    // exists to prevent. Same server+database+login still shares one scan.
    const rwPool = { config: { server: 'sql.mj.internal', port: 1433, database: 'MJProd', user: 'MJ_Connect' } };
    const rwPoolAgain = { config: { server: 'SQL.MJ.INTERNAL', port: 1433, database: 'mjprod', user: 'mj_connect' } };
    const roPool = { config: { server: 'sql.mj.internal', port: 1433, database: 'MJProd', user: 'MJ_ReadOnly' } };
    for (const p of [rwPool, roPool]) {
      SQLServerDataProvider.InvalidateViewColumnOrderCache(p as object as sql.ConnectionPool);
    }

    const rw = makeProvider(rwPool, SAMPLE_ROWS);
    const rwAgain = makeProvider(rwPoolAgain, SAMPLE_ROWS);
    const ro = makeProvider(roPool, SAMPLE_ROWS.filter(r => r.ViewName !== 'vwRoles')); // RO login cannot see vwRoles

    await Promise.all([rw.provider.loadViewColumnOrderCache(), rwAgain.provider.loadViewColumnOrderCache(), ro.provider.loadViewColumnOrderCache()]);

    expect(rw.executeSpy.mock.calls.length + rwAgain.executeSpy.mock.calls.length).toBe(1); // same login → shared
    expect(ro.executeSpy).toHaveBeenCalledTimes(1);                                          // different login → own scan
    expect(rw.provider._viewColumnOrderCache.get('__mj.vwroles')).toEqual(['ID', 'RoleName']);
    expect(ro.provider._viewColumnOrderCache.has('__mj.vwroles')).toBe(false);

    // Invalidating through the RO pool must not drop the RW pool's scan.
    SQLServerDataProvider.InvalidateViewColumnOrderCache(roPool as object as sql.ConnectionPool);
    const rwAfter = makeProvider(rwPool, SAMPLE_ROWS);
    await rwAfter.provider.loadViewColumnOrderCache();
    expect(rwAfter.executeSpy).not.toHaveBeenCalled();
  });

  it('does not populate resolved view-column-order cache when an in-flight scan was invalidated before resolving (dbKey and pool)', async () => {
    const dbPool = { config: { server: 'sql.stale.test', port: 1433, database: 'MJStaleTest', user: 'u1' } };
    const plainPool = {};
    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);
    SQLServerDataProvider.InvalidateViewColumnOrderCache(plainPool as object as sql.ConnectionPool);

    let resolveDbScan!: (rows: ViewColumnRow[]) => void;
    const dbScanDeferred = new Promise<ViewColumnRow[]>((resolve) => {
      resolveDbScan = resolve;
    });
    let resolvePlainScan!: (rows: ViewColumnRow[]) => void;
    const plainScanDeferred = new Promise<ViewColumnRow[]>((resolve) => {
      resolvePlainScan = resolve;
    });

    const dbWorkerA = makeProvider(dbPool, () => dbScanDeferred);
    const plainWorkerA = makeProvider(plainPool, () => plainScanDeferred);

    const loadDbA = dbWorkerA.provider.loadViewColumnOrderCache();
    const loadPlainA = plainWorkerA.provider.loadViewColumnOrderCache();

    // Invalidate both caches while the earlier scans are still in flight.
    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);
    SQLServerDataProvider.InvalidateViewColumnOrderCache(plainPool as object as sql.ConnectionPool);

    // Resolve stale v1 scans after invalidation.
    resolveDbScan([{ SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'StaleCol' }]);
    resolvePlainScan([{ SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'StaleCol' }]);
    await Promise.all([loadDbA, loadPlainA]);

    const resolvedByDbKey = (SQLServerDataProvider as unknown as {
      _resolvedViewColumnOrderByDbKey: Map<string, Map<string, string[]>>;
      _resolvedViewColumnOrderByPool: WeakMap<sql.ConnectionPool, Map<string, string[]>>;
      viewColumnOrderDbKey(pool: sql.ConnectionPool): string | null;
    });
    const dbKey = resolvedByDbKey.viewColumnOrderDbKey(dbPool as object as sql.ConnectionPool)!;
    expect(resolvedByDbKey._resolvedViewColumnOrderByDbKey.get(dbKey)).toBeUndefined();
    expect(resolvedByDbKey._resolvedViewColumnOrderByPool.get(plainPool as sql.ConnectionPool)).toBeUndefined();
  });

  it('does not overwrite a fresh post-invalidation view-column-order scan when an older scan resolves late', async () => {
    const dbPool = { config: { server: 'sql.stale2.test', port: 1433, database: 'MJStaleTest2', user: 'u1' } };
    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);

    let resolveOldScan!: (rows: ViewColumnRow[]) => void;
    const oldScanDeferred = new Promise<ViewColumnRow[]>((resolve) => {
      resolveOldScan = resolve;
    });
    const workerA = makeProvider(dbPool, () => oldScanDeferred);
    const loadA = workerA.provider.loadViewColumnOrderCache();

    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);

    // Worker B starts and completes a fresh v2 scan while Worker A is still pending.
    const workerB = makeProvider(dbPool, [{ SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'FreshCol' }]);
    await workerB.provider.loadViewColumnOrderCache();

    // Now Worker A resolves late with stale v1 columns.
    resolveOldScan([{ SchemaName: '__mj', ViewName: 'vwUsers', ColumnName: 'StaleCol' }]);
    await loadA;

    const internals = (SQLServerDataProvider as unknown as {
      _resolvedViewColumnOrderByDbKey: Map<string, Map<string, string[]>>;
      viewColumnOrderDbKey(pool: sql.ConnectionPool): string | null;
    });
    const dbKey = internals.viewColumnOrderDbKey(dbPool as object as sql.ConnectionPool)!;
    expect(internals._resolvedViewColumnOrderByDbKey.get(dbKey)?.get('__mj.vwusers')).toEqual(['FreshCol']);
  });

  it('does not populate or overwrite resolved MSTVF capability cache when an in-flight probe was invalidated', async () => {
    const dbPool = { config: { server: 'sql.mstvf.test', port: 1433, database: 'MJMstvfTest', user: 'u1' } };
    const plainPool = {};
    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);
    SQLServerDataProvider.InvalidateViewColumnOrderCache(plainPool as object as sql.ConnectionPool);

    type MstvfSurface = ProviderTestSurface & {
      loadMstvfCapabilityCache(): Promise<void>;
    };

    let resolveDbProbe!: (rows: Array<{ CanBypassOrOwner: number; HasSelect: number }>) => void;
    const dbProbeDeferred = new Promise<Array<{ CanBypassOrOwner: number; HasSelect: number }>>((resolve) => {
      resolveDbProbe = resolve;
    });
    let resolvePlainProbe!: (rows: Array<{ CanBypassOrOwner: number; HasSelect: number }>) => void;
    const plainProbeDeferred = new Promise<Array<{ CanBypassOrOwner: number; HasSelect: number }>>((resolve) => {
      resolvePlainProbe = resolve;
    });

    const dbProvider = new SQLServerDataProvider() as unknown as MstvfSurface;
    dbProvider._pool = dbPool as object as sql.ConnectionPool;
    dbProvider.ExecuteSQL = vi.fn(() => dbProbeDeferred);

    const plainProvider = new SQLServerDataProvider() as unknown as MstvfSurface;
    plainProvider._pool = plainPool as sql.ConnectionPool;
    plainProvider.ExecuteSQL = vi.fn(() => plainProbeDeferred);

    const loadDb = dbProvider.loadMstvfCapabilityCache();
    const loadPlain = plainProvider.loadMstvfCapabilityCache();

    SQLServerDataProvider.InvalidateViewColumnOrderCache(dbPool as object as sql.ConnectionPool);
    SQLServerDataProvider.InvalidateViewColumnOrderCache(plainPool as object as sql.ConnectionPool);

    resolveDbProbe([{ CanBypassOrOwner: 1, HasSelect: 1 }]);
    resolvePlainProbe([{ CanBypassOrOwner: 1, HasSelect: 1 }]);
    await Promise.all([loadDb, loadPlain]);

    const internals = (SQLServerDataProvider as unknown as {
      _resolvedMstvfCapabilityByDbKey: Map<string, unknown>;
      _resolvedMstvfCapabilityByPool: WeakMap<sql.ConnectionPool, unknown>;
      viewColumnOrderDbKey(pool: sql.ConnectionPool): string | null;
    });
    const dbKey = `${internals.viewColumnOrderDbKey(dbPool as object as sql.ConnectionPool)!}#__mj`;
    expect(internals._resolvedMstvfCapabilityByDbKey.get(dbKey)).toBeUndefined();
    expect(internals._resolvedMstvfCapabilityByPool.get(plainPool as sql.ConnectionPool)).toBeUndefined();
  });
});
