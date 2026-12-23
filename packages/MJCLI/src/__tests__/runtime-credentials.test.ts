import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

const mockInitializeProvider = vi.fn(async () => ({ PlatformKey: 'postgresql' }));
const mockCleanupProvider = vi.fn(async () => undefined);
const mockGetServerPrincipal = vi.fn(() => ({ ID: 'sys-user-id', Name: 'System' }));

vi.mock('@memberjunction/metadata-sync', () => ({
  initializeProvider: (...args: unknown[]) => mockInitializeProvider(...args),
  cleanupProvider: (...args: unknown[]) => mockCleanupProvider(...args),
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
  return {
    ...actual,
    GetServerPrincipal: () => mockGetServerPrincipal(),
  };
});

describe('MJCLI runtime vs codegen credentials (Ticket #9)', () => {
  const envKeys = [
    'DB_PLATFORM',
    'DB_HOST',
    'DB_PORT',
    'DB_DATABASE',
    'DB_USERNAME',
    'DB_USER',
    'DB_PASSWORD',
    'CODEGEN_DB_USERNAME',
    'CODEGEN_DB_PASSWORD',
    'MJ_CORE_SCHEMA',
  ];
  const savedEnv: Record<string, string | undefined> = {};

  // The first import loads the database provider packages, which takes longer than a test's own timeout allows.
  beforeAll(async () => {
    await import('../lib/work-queue/queue-session.js');
  }, 120_000);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('GetValidatedConfig({ CredentialMode: "runtime" }) accepts DB_USERNAME/DB_PASSWORD alone without CODEGEN_DB_*', async () => {
    process.env.DB_PLATFORM = 'postgresql';
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_runtime_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.DB_PASSWORD = 'runtime-password';

    const { GetValidatedConfig } = await import('../config.js');
    const cfg = GetValidatedConfig({ CredentialMode: 'runtime' });

    expect(cfg.dbPlatform).toBe('postgresql');
    expect(cfg.dbHost).toBe('127.0.0.1');
    expect(cfg.dbPort).toBe(15453);
    expect(cfg.dbDatabase).toBe('mj_runtime_test');
    expect(cfg.dbUsername).toBe('mj_runtime');
    expect(cfg.dbPassword).toBe('runtime-password');
  });

  it('GetValidatedConfig({ CredentialMode: "runtime" }) prefers DB_USERNAME/DB_PASSWORD when both runtime and codegen creds are set', async () => {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_runtime_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.DB_PASSWORD = 'runtime-password';
    process.env.CODEGEN_DB_USERNAME = 'mj_codegen';
    process.env.CODEGEN_DB_PASSWORD = 'codegen-password';

    const { GetValidatedConfig } = await import('../config.js');
    const cfg = GetValidatedConfig({ CredentialMode: 'runtime' });

    expect(cfg.dbUsername).toBe('mj_runtime');
    expect(cfg.dbPassword).toBe('runtime-password');
  });

  it('GetValidatedConfig({ CredentialMode: "runtime" }) falls back to CODEGEN_DB_* when DB_USERNAME/DB_PASSWORD are unset', async () => {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_runtime_test';
    process.env.CODEGEN_DB_USERNAME = 'mj_codegen';
    process.env.CODEGEN_DB_PASSWORD = 'codegen-password';

    const { GetValidatedConfig } = await import('../config.js');
    const cfg = GetValidatedConfig({ CredentialMode: 'runtime' });

    expect(cfg.dbUsername).toBe('mj_codegen');
    expect(cfg.dbPassword).toBe('codegen-password');
  });

  it('GetValidatedConfig({ CredentialMode: "runtime" }) does not mix DB_USERNAME with CODEGEN_DB_PASSWORD when DB_PASSWORD is missing', async () => {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_runtime_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.CODEGEN_DB_PASSWORD = 'codegen-password';

    const { GetValidatedConfig } = await import('../config.js');
    expect(() => GetValidatedConfig({ CredentialMode: 'runtime' })).toThrow(/DB_PASSWORD/);
  });

  it('GetValidatedConfig({ CredentialMode: "runtime" }) accepts DB_USER as the runtime username', async () => {
    process.env.DB_DATABASE = 'mj_runtime_test';
    process.env.DB_USER = 'app_user';
    process.env.DB_PASSWORD = 'app_pw';
    process.env.CODEGEN_DB_USERNAME = 'mj_codegen';
    process.env.CODEGEN_DB_PASSWORD = 'codegen-password';

    const { GetValidatedConfig } = await import('../config.js');
    const cfg = GetValidatedConfig({ CredentialMode: 'runtime' });

    expect(cfg.dbUsername).toBe('app_user');
    expect(cfg.dbPassword).toBe('app_pw');
  });

  it('GetValidatedConfig() default (codegen mode) still strictly requires CODEGEN_DB_USERNAME and CODEGEN_DB_PASSWORD even when DB_USERNAME/DB_PASSWORD are set', async () => {
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_ddl_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.DB_PASSWORD = 'runtime-password';

    const { GetValidatedConfig } = await import('../config.js');
    expect(() => GetValidatedConfig()).toThrow(/CODEGEN_DB_USERNAME/);
    expect(() => GetValidatedConfig()).toThrow(/CODEGEN_DB_PASSWORD/);
  });

  it('OpenWorkQueueSession initializes provider with DB_USERNAME/DB_PASSWORD when CODEGEN_DB_* are unset', async () => {
    process.env.DB_PLATFORM = 'postgresql';
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_queue_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.DB_PASSWORD = 'runtime-password';

    const { OpenWorkQueueSession } = await import('../lib/work-queue/queue-session.js');
    const session = await OpenWorkQueueSession();

    expect(session.User).toEqual({ ID: 'sys-user-id', Name: 'System' });
    expect(mockInitializeProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        dbPlatform: 'postgresql',
        dbHost: '127.0.0.1',
        dbPort: 15453,
        dbDatabase: 'mj_queue_test',
        dbUsername: 'mj_runtime',
        dbPassword: 'runtime-password',
        RLSEnforcementRolloutConfig: expect.objectContaining({ Mode: 'sensitive' }),
      })
    );
  });

  it('BuildOrchestratorContext (DDL) still requires CODEGEN_DB_* and rejects when only DB_USERNAME/DB_PASSWORD are set', async () => {
    process.env.DB_PLATFORM = 'postgresql';
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = '15453';
    process.env.DB_DATABASE = 'mj_app_test';
    process.env.DB_USERNAME = 'mj_runtime';
    process.env.DB_PASSWORD = 'runtime-password';

    const { BuildOrchestratorContext } = await import('../utils/open-app-context.js');
    await expect(
      BuildOrchestratorContext({ log: vi.fn(), warn: vi.fn() }, false, false)
    ).rejects.toThrow(/CODEGEN_DB_USERNAME/);
  });
});
