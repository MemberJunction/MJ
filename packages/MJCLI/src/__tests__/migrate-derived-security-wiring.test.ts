/**
 * `mj migrate` rebuilds derived security (field-permission rows, native RLS policies) after a
 * successful run, and before the shared-cache clear.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const run = vi.hoisted(() => ({ success: true, applied: 1, postMigrationEntities: [] as string[] }));
const mockReconcile = vi.fn();
const mockClearSharedCache = vi.fn(async () => null);

vi.mock('@memberjunction/skyway-core', () => ({
  Skyway: class {
    OnProgress() {}
    async Close() {}
    async Migrate() {
      return {
        Success: run.success, MigrationsApplied: run.applied, TotalExecutionTimeMS: 1, Details: [],
        ErrorMessage: run.success ? undefined : 'syntax error',
      };
    }
  },
}));
vi.mock('../config', () => ({
  GetValidatedConfig: () => ({ dbPlatform: 'sqlserver', dbHost: 'localhost', dbPort: 1433, dbDatabase: 'mj', coreSchema: '__mj' }),
  GetRawConfig: () => ({ config: { outOfOrder: true } }),
  GetSkywayConfig: async () => ({ Migrations: { DefaultSchema: '__mj', Locations: ['filesystem:./migrations'] } }),
  ResolvePostgresMigrationSecurity: vi.fn(),
}));
vi.mock('../lib/db-preflight', () => ({ VerifyDatabaseConnection: async () => ({ Ok: true }) }));
vi.mock('../lib/rls-login-guard', () => ({
  CheckCLILoginRLSExemption: async () => ({ HasActivePolicies: false, IsLoginExempt: true }),
}));
vi.mock('../lib/app-manifest-schema', () => ({ FindAppManifestSchema: () => undefined }));
vi.mock('../lib/pg-rls-bypass-create', () => ({
  RunWithPostgreSQLMigrationRlsBypassCreate: (_config: unknown, _schema: string, migrate: () => Promise<unknown>) => migrate(),
}));
vi.mock('../lib/shared-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/shared-cache')>()),
  ClearSharedCacheAfterWrite: (...args: unknown[]) => mockClearSharedCache(...(args as [])),
}));
vi.mock('../lib/derived-security.js', () => ({
  ReconcileDerivedSecurityAfterMigrate: (...args: unknown[]) => mockReconcile(...args),
  DERIVED_SECURITY_ENTITY_NAMES: ['MJ: Entity Field Permissions', 'MJ: Row Level Security Filters'],
}));
vi.mock('@memberjunction/server-bootstrap-lite/mj-class-registrations', () => ({}));
vi.mock('../lib/dynamic-packages.js', () => ({ LoadDynamicPackagesForCommand: vi.fn(async () => undefined) }));
vi.mock('../utils/open-app-context.js', () => ({
  EnsureProviderInitialized: vi.fn(async () => ({})),
  CloseConnectionPool: vi.fn(async () => undefined),
}));
vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/generic-database-provider')>()),
  GetServerPrincipal: () => ({ ID: 'system' }),
}));
vi.mock('@memberjunction/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/core')>()),
  RunPostMigrationTasks: async () => ({ MutatedEntityNames: run.postMigrationEntities }),
}));

import Migrate from '../commands/migrate/index.js';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

beforeEach(() => {
  vi.clearAllMocks();
  run.success = true;
  run.applied = 1;
  run.postMigrationEntities = ['MJ: Entities'];
  mockReconcile.mockResolvedValue({ Outcome: 'complete', RowsChanged: true });
});

describe('mj migrate rebuilds derived security', () => {
  it('after a successful run, before the shared-cache clear, which also covers its writes', async () => {
    await Migrate.run([], packageRoot);

    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockReconcile.mock.invocationCallOrder[0]).toBeLessThan(mockClearSharedCache.mock.invocationCallOrder[0]);
    expect((mockClearSharedCache.mock.calls[0] as unknown[])[2]).toEqual([
      'MJ: Entities', 'MJ: Entity Field Permissions', 'MJ: Row Level Security Filters',
    ]);
  }, 60_000);

  it('when no migration was pending, and clears the cache only if rows changed', async () => {
    run.applied = 0;
    mockReconcile.mockResolvedValueOnce({ Outcome: 'complete', RowsChanged: false });
    await Migrate.run([], packageRoot);
    expect(mockReconcile).toHaveBeenCalledTimes(1);
    expect(mockClearSharedCache).not.toHaveBeenCalled();

    await Migrate.run([], packageRoot);
    expect(mockClearSharedCache).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('and exits with an error, after the cache clear, when the rebuild fails', async () => {
    mockReconcile.mockResolvedValue({ Outcome: 'failed', RowsChanged: false });

    await expect(Migrate.run([], packageRoot)).rejects.toThrow(/Migrations succeeded, but .*mj rls reconcile/s);
    expect(mockClearSharedCache).toHaveBeenCalledTimes(1);
  }, 60_000);
});
