import { createMockFileSystem, createMockSqlAdapter, createMockPgAdapter } from './mocks/adapters.js';
import { createMockEmitter } from './mocks/emitter.js';
import { sampleConfig } from './mocks/fixtures.js';
import { InstallerError } from '../errors/InstallerError.js';

const mockFs = createMockFileSystem();
const mockSql = createMockSqlAdapter();
const mockPg = createMockPgAdapter();

vi.mock('../adapters/FileSystemAdapter.js', () => ({
  FileSystemAdapter: class {
    WriteText = mockFs.WriteText;
    ReadText = mockFs.ReadText;
    ReadJSON = mockFs.ReadJSON;
    WriteJSON = mockFs.WriteJSON;
    FileExists = mockFs.FileExists;
    DirectoryExists = mockFs.DirectoryExists;
    CreateDirectory = mockFs.CreateDirectory;
    ExtractZip = mockFs.ExtractZip;
    IsDirectoryEmpty = mockFs.IsDirectoryEmpty;
    ListDirectoryEntries = mockFs.ListDirectoryEntries;
    GetFreeDiskSpace = mockFs.GetFreeDiskSpace;
    CanWrite = mockFs.CanWrite;
    CreateTempDir = mockFs.CreateTempDir;
    RemoveDir = mockFs.RemoveDir;
    RemoveFile = mockFs.RemoveFile;
    ListFiles = mockFs.ListFiles;
    GetModifiedTime = mockFs.GetModifiedTime;
    FindFiles = mockFs.FindFiles;
  },
}));

vi.mock('../adapters/SqlServerAdapter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adapters/SqlServerAdapter.js')>();
  return {
    SqlBatchError: actual.SqlBatchError,
    SqlServerAdapter: class {
      CheckConnectivity = mockSql.CheckConnectivity;
      TryLogin = mockSql.TryLogin;
      ExecuteBatches = mockSql.ExecuteBatches;
    },
  };
});

vi.mock('../adapters/PostgresAdapter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adapters/PostgresAdapter.js')>();
  return {
    PgStepError: actual.PgStepError,
    PostgresAdapter: class {
      CheckConnectivity = mockPg.CheckConnectivity;
      TryLogin = mockPg.TryLogin;
      ExecuteSteps = mockPg.ExecuteSteps;
    },
  };
});

import { DatabaseProvisionPhase, type DatabaseProvisionContext } from '../phases/DatabaseProvisionPhase.js';
import type { SqlLoginResult, SqlLoginTarget } from '../adapters/SqlServerAdapter.js';

function makeContext(overrides?: Partial<DatabaseProvisionContext>): DatabaseProvisionContext {
  const { emitter } = createMockEmitter();
  return {
    Dir: '/test/install',
    Config: sampleConfig(),
    Yes: true,
    Emitter: emitter,
    ...overrides,
  };
}

describe('DatabaseProvisionPhase SQL Server setup script runtime roles (#4708)', () => {
  let phase: DatabaseProvisionPhase;

  beforeEach(() => {
    phase = new DatabaseProvisionPhase();
    mockFs.WriteText.mockReset().mockResolvedValue(undefined);
    mockFs.FileExists.mockReset().mockResolvedValue(false);
    mockFs.ReadText.mockReset().mockResolvedValue('');
    mockSql.CheckConnectivity.mockReset().mockResolvedValue({ Reachable: true, LatencyMs: 5 });
    mockSql.TryLogin.mockReset().mockResolvedValue({ Ok: true, LoginRejected: false });
    mockSql.ExecuteBatches.mockReset().mockResolvedValue(undefined);
  });

  it('creates and grants cdp_UI, cdp_Developer, and cdp_Integration instead of db_datareader/db_datawriter or database-wide EXECUTE', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'CustomAPI';
    ctx.Config.APIPassword = 'api-password';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;

    // Ensures all three MJ runtime roles exist idempotently
    expect(setupScript).toMatch(/CREATE ROLE \[cdp_UI\]/);
    expect(setupScript).toMatch(/CREATE ROLE \[cdp_Developer\]/);
    expect(setupScript).toMatch(/CREATE ROLE \[cdp_Integration\]/);

    // Grants all three runtime roles to the API login
    expect(setupScript).toMatch(/^(?!\s*--).*ALTER ROLE cdp_UI ADD MEMBER \[CustomAPI\]/m);
    expect(setupScript).toMatch(/^(?!\s*--).*ALTER ROLE cdp_Developer ADD MEMBER \[CustomAPI\]/m);
    expect(setupScript).toMatch(/^(?!\s*--).*ALTER ROLE cdp_Integration ADD MEMBER \[CustomAPI\]/m);

    // Must NOT grant table-level db_datareader/db_datawriter or database-wide EXECUTE
    expect(setupScript).not.toMatch(/^(?!\s*--).*ALTER ROLE db_datareader ADD MEMBER \[CustomAPI\]/m);
    expect(setupScript).not.toMatch(/^(?!\s*--).*ALTER ROLE db_datawriter ADD MEMBER \[CustomAPI\]/m);
    expect(setupScript).not.toMatch(/^(?!\s*--).*GRANT EXECUTE TO \[CustomAPI\]/m);

    // Must still keep RLS-safe VIEW DEFINITION and explicit UEP/system grants, and never db_owner/mj_rls_bypass
    expect(setupScript).toMatch(/^(?!\s*--).*GRANT VIEW DEFINITION ON SCHEMA::\[__mj\] TO \[CustomAPI\]/m);
    expect(setupScript).toContain('GRANT SELECT ON [__mj].[UserEffectivePrincipal] TO [CustomAPI]');
    expect(setupScript).toContain('GRANT EXECUTE ON [__mj].[spRefreshUserEffectivePrincipals] TO [CustomAPI]');
    expect(setupScript).not.toMatch(/^(?!\s*--).*ALTER ROLE db_owner ADD MEMBER \[CustomAPI\]/m);
    expect(setupScript).not.toMatch(/^(?!\s*--).*ALTER ROLE mj_rls_bypass ADD MEMBER \[CustomAPI\]/m);
  });

  it('documents the intended grant model in mj-db-setup.sql for manual provisioning', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'MJ_Connect';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    expect(setupScript).toContain('Intended grant model');
    expect(setupScript).toContain('cdp_UI, cdp_Developer, cdp_Integration');
    expect(setupScript).toMatch(/Do NOT grant db_datareader, db_datawriter,\s*\n--\s*database-wide EXECUTE/);
  });

  it('emits skip comments for all three cdp_* roles (and not db_datareader/db_datawriter/EXECUTE) when APIUser is sa', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'sa';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    expect(setupScript).toContain('-- Skipping ALTER ROLE cdp_UI ADD MEMBER [sa]');
    expect(setupScript).toContain('-- Skipping ALTER ROLE cdp_Developer ADD MEMBER [sa]');
    expect(setupScript).toContain('-- Skipping ALTER ROLE cdp_Integration ADD MEMBER [sa]');
    expect(setupScript).not.toMatch(/ALTER ROLE db_datareader ADD MEMBER \[sa\]/);
    expect(setupScript).not.toMatch(/ALTER ROLE db_datawriter ADD MEMBER \[sa\]/);
    expect(setupScript).not.toMatch(/GRANT EXECUTE TO \[sa\]/);
  });

  it('executes the cdp_* runtime-role batches in --yes mode when admin credentials are provided', async () => {
    let setupRan = false;
    mockSql.ExecuteBatches.mockImplementation(async () => {
      setupRan = true;
    });
    mockSql.TryLogin.mockImplementation(async (target: SqlLoginTarget): Promise<SqlLoginResult> => {
      if (target.Database === 'master') {
        return target.Password === 'admin-pw'
          ? { Ok: true, LoginRejected: false }
          : { Ok: false, LoginRejected: true, ErrorMessage: 'Login failed' };
      }
      return setupRan
        ? { Ok: true, LoginRejected: false }
        : { Ok: false, LoginRejected: true, ErrorMessage: `Login failed for user '${target.User}'.` };
    });

    const ctx = makeContext({ Yes: true });
    ctx.Config.APIUser = 'MJ_API';
    ctx.Config.DatabaseAdminUser = 'sa';
    ctx.Config.DatabaseAdminPassword = 'admin-pw';

    const result = await phase.Run(ctx);

    expect(result.SetupScriptExecuted).toBe(true);
    expect(result.ValidationPassed).toBe(true);

    const executedBatches = mockSql.ExecuteBatches.mock.calls[0][1] as string[];
    const joined = executedBatches.join('\n');
    expect(joined).toContain('ALTER ROLE cdp_UI ADD MEMBER [MJ_API]');
    expect(joined).toContain('ALTER ROLE cdp_Developer ADD MEMBER [MJ_API]');
    expect(joined).toContain('ALTER ROLE cdp_Integration ADD MEMBER [MJ_API]');
    expect(joined).not.toContain('ALTER ROLE db_datareader');
    expect(joined).not.toContain('ALTER ROLE db_datawriter');
    expect(joined).not.toContain('GRANT EXECUTE TO [MJ_API]');
  });

  it('fails clearly with DB_NOT_SET_UP in --yes mode when logins fail and no admin credentials are configured', async () => {
    mockSql.TryLogin.mockResolvedValue({
      Ok: false,
      LoginRejected: true,
      ErrorMessage: "Login failed for user 'MJ_Connect'.",
    });

    const ctx = makeContext({ Yes: true });
    const error = await phase.Run(ctx).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InstallerError);
    expect((error as InstallerError).Code).toBe('DB_NOT_SET_UP');
    expect((error as InstallerError).SuggestedFix).toContain('MJ_INSTALL_DB_ADMIN_USER');
    expect((error as InstallerError).SuggestedFix).toContain('MJ_INSTALL_DB_ADMIN_PASSWORD');
    expect(mockSql.ExecuteBatches).not.toHaveBeenCalled();
  });
});
