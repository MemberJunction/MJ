import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Config } from '@oclif/core';

const mockOpenConnection = vi.fn();
const mockLoadMJConfig = vi.fn();
const mockGetValidatedConfig = vi.fn();
const mockSuperExecute = vi.fn();

vi.mock('../baseline/connection.js', () => ({
  OpenConnection: (...args: unknown[]) => mockOpenConnection(...args),
}));

vi.mock('../config.js', () => ({
  GetValidatedConfig: () => mockGetValidatedConfig(),
}));

vi.mock('@memberjunction/metadata-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/metadata-sync')>();
  return {
    ...actual,
    LoadMJConfig: () => mockLoadMJConfig(),
    GetDataProvider: vi.fn(() => null),
    GetSystemUser: vi.fn(),
    PushAbortedError: class PushAbortedError extends Error {
      public rolledBack = true;
      public committedWrites: unknown[] = [];
    },
  };
});

const mockHostLog = vi.fn();

vi.mock('@memberjunction/metadata-sync/plugins', () => ({
  SyncPushPlugin: class MockSyncPushPlugin {
    static flags = {};
    static Usage = { domain: 'sync', command: 'sync:push', summary: 'push', description: 'push', flags: [], examples: [] };
    protected Host = { Log: mockHostLog, Format: 'text' };
    protected GetFlags<T>(): T {
      return {} as T;
    }
    protected async Execute() {
      return mockSuperExecute();
    }
  },
}));

vi.mock('@memberjunction/core-entities-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core-entities-server')>();
  return {
    ...actual,
    MetadataOverrideApplierService: { Instance: { ApplyPendingOverrides: vi.fn() } },
  };
});

vi.mock('../lib/shared-cache.js', () => ({
  AppendSharedCacheClear: vi.fn((res: unknown) => res),
  ClearSharedCacheAfterWrite: vi.fn(async () => null),
  SKIP_CACHE_CLEAR_ENV: 'MJ_SKIP_CACHE_CLEAR',
}));

import { IsAzureSqlHostName } from '@memberjunction/metadata-sync';
import {
  CheckCLILoginRLSExemption,
  CheckSyncPushLoginRLSExemption,
  RLSLoginExemptionError,
} from '../lib/rls-login-guard.js';
import SyncPush from '../commands/sync/push.js';

class TestableSyncPush extends SyncPush {
  public async RunExecute() {
    return this.Execute();
  }
}

function createSQLServerMockConn(opts: {
  loginName: string;
  isExempt: boolean;
  activePolicyCount: number;
  canViewDef?: boolean;
}) {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('current_user_name')) {
        return [
          {
            current_user_name: opts.loginName,
            is_exempt: opts.isExempt ? 1 : 0,
            is_db_owner: 0,
            is_sysadmin: 0,
            can_view_def: opts.canViewDef === false ? 0 : 1,
            active_policy_count: opts.activePolicyCount,
          },
        ];
      }
      return [];
    }),
    close: vi.fn(async () => undefined),
  };
}

describe('rls-login-guard (#7509)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSuperExecute.mockResolvedValue({ success: true, data: { created: 0, updated: 0, deleted: 0 } });
  });

  it('uses MetadataSync TLS defaults (encrypt off when unset, trustServerCertificate off unless Y) and forwards dbInstanceName', async () => {
    const conn = createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: true, activePolicyCount: 0 });
    mockOpenConnection.mockResolvedValueOnce(conn);

    await CheckSyncPushLoginRLSExemption({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'pw',
      dbInstanceName: 'SQLEXPRESS',
      mjCoreSchema: '__mj',
    });

    expect(mockOpenConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        Host: 'localhost',
        User: 'MJ_Connect',
        encrypt: false,
        trustServerCertificate: false,
        instanceName: 'SQLEXPRESS',
      })
    );
  });

  it('SyncPush fails loudly when the RLS login preflight cannot connect instead of skipping #7509', async () => {
    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'connect-pw',
      mjCoreSchema: '__mj',
    });
    mockOpenConnection.mockRejectedValueOnce(new Error('TLS handshake failed'));

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(/RLS login preflight failed.*MJ_Connect/);
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('CheckCLILoginRLSExemption checks codeGenLogin for migrate', async () => {
    const conn = createSQLServerMockConn({ loginName: 'MJ_CodeGen', isExempt: true, activePolicyCount: 10 });
    mockOpenConnection.mockResolvedValueOnce(conn);

    const res = await CheckCLILoginRLSExemption({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      codeGenLogin: 'MJ_CodeGen',
      codeGenPassword: 'pw',
      dbEncrypt: false,
      dbTrustServerCertificate: true,
      coreSchema: '__mj',
    });

    expect(mockOpenConnection).toHaveBeenCalledWith(
      expect.objectContaining({ User: 'MJ_CodeGen', Password: 'pw', Dialect: 'mssql' })
    );
    expect(res.HasActivePolicies).toBe(true);
    expect(res.IsLoginExempt).toBe(true);
    expect(conn.close).toHaveBeenCalledTimes(1);
  });

  it('CheckSyncPushLoginRLSExemption checks dbUsername rather than codeGenLogin (#7509)', async () => {
    const conn = createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: false, activePolicyCount: 12 });
    mockOpenConnection.mockResolvedValueOnce(conn);

    const res = await CheckSyncPushLoginRLSExemption({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'connect-pw',
      dbEncrypt: 'N',
      dbTrustServerCertificate: 'Y',
      mjCoreSchema: '__mj',
    });

    expect(mockOpenConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        User: 'MJ_Connect',
        Password: 'connect-pw',
        encrypt: false,
        trustServerCertificate: true,
      })
    );
    expect(res.HasActivePolicies).toBe(true);
    expect(res.IsLoginExempt).toBe(false);
    expect(res.CurrentLoginName).toBe('MJ_Connect');
    expect(res.ErrorMessage).toContain('MJ_Connect');
  });

  it('SyncPush refuses execution when dbUsername is non-exempt even if CODEGEN_DB_USERNAME is exempt or unset', async () => {
    mockGetValidatedConfig.mockImplementation(() => {
      throw new Error('codeGenLogin should NOT be read by sync push');
    });
    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'connect-pw',
      dbEncrypt: 'N',
      dbTrustServerCertificate: 'Y',
      mjCoreSchema: '__mj',
    });
    const conn = createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: false, activePolicyCount: 5 });
    mockOpenConnection.mockResolvedValueOnce(conn);

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(RLSLoginExemptionError);
    expect(mockGetValidatedConfig).not.toHaveBeenCalled();
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush refusal instructs using the CodeGen bypass login and NEVER suggests adding MJ_Connect to mj_rls_bypass', async () => {
    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'connect-pw',
      mjCoreSchema: '__mj',
    });
    mockOpenConnection.mockResolvedValueOnce(
      createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: false, activePolicyCount: 68 })
    );

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    let caught: Error | undefined;
    try {
      await cmd.RunExecute();
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).toBeInstanceOf(RLSLoginExemptionError);
    expect(caught?.message).toContain('CODEGEN_DB_USERNAME');
    expect(caught?.message).toContain('DB_USERNAME');
    expect(caught?.message).not.toMatch(/ALTER ROLE\s+\[?mj_rls_bypass\]?\s+ADD MEMBER\s+\[?MJ_Connect\]?/i);
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('CheckCredentialsRLSExemption and SyncPush fail closed when VIEW DEFINITION is missing (CatalogWarning)', async () => {
    // SQL Server hides sys.security_policies when VIEW DEFINITION is absent, so active_policy_count=0.
    mockOpenConnection.mockResolvedValueOnce(
      createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: false, activePolicyCount: 0, canViewDef: false })
    );

    const migrateRes = await CheckCLILoginRLSExemption({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      codeGenLogin: 'MJ_Connect',
      codeGenPassword: 'pw',
      dbEncrypt: false,
      dbTrustServerCertificate: true,
      coreSchema: '__mj',
    });
    expect(migrateRes.CouldNotVerify).toBe(true);
    expect(migrateRes.CatalogWarning).toContain('VIEW DEFINITION');
    expect(migrateRes.ErrorMessage).toContain('Could not verify');
    expect(migrateRes.ErrorMessage).toContain('mj migrate');

    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: 'MJ_Connect',
      dbPassword: 'pw',
      mjCoreSchema: '__mj',
    });
    mockOpenConnection.mockResolvedValueOnce(
      createSQLServerMockConn({ loginName: 'MJ_Connect', isExempt: false, activePolicyCount: 0, canViewDef: false })
    );

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(/Could not verify active Row-Level Security policies/);
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush refuses, without connecting or pushing, when MetadataSync config omits dbUsername', async () => {
    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'sqlserver',
      dbHost: 'localhost',
      dbPort: 1433,
      dbDatabase: 'MJ',
      dbUsername: '',
      dbPassword: '',
      mjCoreSchema: '__mj',
    });

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    const run = cmd.RunExecute();
    await expect(run).rejects.toBeInstanceOf(RLSLoginExemptionError);
    await expect(run).rejects.toThrow(/RLS login check cannot run because the MetadataSync configuration is missing dbUsername \(DB_USERNAME\)/);
    expect(mockOpenConnection).not.toHaveBeenCalled();
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush names every missing connection field', async () => {
    mockLoadMJConfig.mockReturnValue({ dbPlatform: 'sqlserver', dbUsername: 'MJ_CodeGen', dbPassword: 'pw' });

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(/missing dbHost \(DB_HOST\), dbDatabase \(DB_DATABASE\)\./);
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush refuses when LoadMJConfig() throws (defence in depth; the real loader returns null instead)', async () => {
    mockLoadMJConfig.mockImplementation(() => {
      throw new Error('mj.config.cjs: Unexpected token');
    });

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(/could not load the MetadataSync configuration \(mj\.config\.cjs: Unexpected token\)/);
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush refuses with a load-error message when LoadMJConfig() returns null (how it reports a broken mj.config.cjs)', async () => {
    mockLoadMJConfig.mockReturnValue(null);

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(
      /MetadataSync configuration \(mj\.config\.cjs or MJ_CONFIG_FILE\) could not be loaded \(see "Error loading MJ config" above/
    );
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush refuses when there is no config file and LoadMJConfig() returns only its env defaults', async () => {
    // With no mj.config.cjs, LoadMJConfig() merges {} into its defaults: dbHost falls back to 'localhost'.
    mockLoadMJConfig.mockReturnValue({ dbPlatform: 'sqlserver', dbHost: 'localhost', dbPort: 1433 });

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    await expect(cmd.RunExecute()).rejects.toThrow(/missing dbDatabase \(DB_DATABASE\), dbUsername \(DB_USERNAME\)\./);
    expect(mockOpenConnection).not.toHaveBeenCalled();
    expect(mockSuperExecute).not.toHaveBeenCalled();
  });

  it('SyncPush --dry-run skips the RLS login check because it writes nothing', async () => {
    mockLoadMJConfig.mockReturnValue(null);

    class DryRunSyncPush extends TestableSyncPush {
      protected override GetFlags<T>(): T {
        return { 'dry-run': true } as T;
      }
    }
    const cmd = new DryRunSyncPush([], new Config({ root: process.cwd() }));
    const res = await cmd.RunExecute();
    expect(res.success).toBe(true);
    expect(mockLoadMJConfig).not.toHaveBeenCalled();
    expect(mockSuperExecute).toHaveBeenCalledTimes(1);
  });

  it('IsAzureSqlHostName uses exact hostname suffix matching instead of substring search', () => {
    expect(IsAzureSqlHostName('myserver.database.windows.net')).toBe(true);
    expect(IsAzureSqlHostName('MYSERVER.DATABASE.WINDOWS.NET:1433')).toBe(true);
    expect(IsAzureSqlHostName('database.windows.net')).toBe(true);
    expect(IsAzureSqlHostName('evil.database.windows.net.attacker.com')).toBe(false);
    expect(IsAzureSqlHostName('not-database.windows.net.local')).toBe(false);
    expect(IsAzureSqlHostName(undefined)).toBe(false);
  });

  it('SyncPush runs against a database without bypass only when dbUsername holds bypass role', async () => {
    mockLoadMJConfig.mockReturnValue({
      dbPlatform: 'postgresql',
      dbHost: 'localhost',
      dbPort: 5432,
      dbDatabase: 'mj',
      dbUsername: 'mj_codegen',
      dbPassword: 'cg',
      mjCoreSchema: '__mj',
    });
    mockOpenConnection.mockResolvedValueOnce({
      query: vi.fn(async (sql: string) => {
        if (sql.includes('current_user::text')) {
          return [{ current_user_name: 'mj_codegen', is_exempt: true, active_policy_count: '8' }];
        }
        return [];
      }),
      close: vi.fn(async () => undefined),
    });

    const cmd = new TestableSyncPush([], new Config({ root: process.cwd() }));
    const res = await cmd.RunExecute();
    expect(res.success).toBe(true);
    expect(mockSuperExecute).toHaveBeenCalledTimes(1);
  });
});
