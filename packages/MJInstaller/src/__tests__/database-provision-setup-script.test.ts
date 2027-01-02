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
      QueryRoleMemberships = mockSql.QueryRoleMemberships;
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

import {
  DatabaseProvisionPhase,
  SQL_SERVER_SHIPPED_QUERY_BASE_TABLES,
  SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS,
  type DatabaseProvisionContext,
} from '../phases/DatabaseProvisionPhase.js';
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
    mockSql.QueryRoleMemberships.mockReset().mockResolvedValue(['cdp_Developer', 'cdp_Integration', 'cdp_UI']);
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

  it('documents the intended grant model and v5.46 MJ_Connect baseline behavior in mj-db-setup.sql', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'MJ_Connect';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    expect(setupScript).toContain('Intended grant model');
    expect(setupScript).toContain('cdp_UI, cdp_Developer, cdp_Integration');
    expect(setupScript).toMatch(/Do NOT grant db_datareader,\s*\n--\s*db_datawriter, database-wide EXECUTE/);
    expect(setupScript).toContain('v5.46 baseline migration adds MJ_Connect to db_datareader');
    expect(setupScript).toContain('Re-run this script after `mj migrate`');
    expect(setupScript).toContain('ALTER ROLE [db_datareader] DROP MEMBER [MJ_Connect]');
    expect(setupScript).toContain('ALTER ROLE [db_datawriter] DROP MEMBER [MJ_Connect]');
  });

  it('grants OBJECT_ID-guarded SELECT on base tables read by shipped queries so a cdp-only login can execute them', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'CustomAPI';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    const requiredBaseTables = [
      'AIAgent',
      'AIModelCost',
      'AIModelPriceUnitType',
      'AIUsageType',
      'Entity',
      'FeaturePipelineRederivationLease',
      'FeatureValue',
      'flyway_schema_history',
      'MLModel',
      'MLModelPublishRecord',
      'MLModelScoringBinding',
      'MLScoringRun',
      'MLTrainingPipeline',
      'MLTrainingRun',
      'Rubric',
      'RubricCriterion',
      'RubricEvaluation',
      'RubricEvaluationScore',
      'RubricVersion',
    ];
    for (const table of requiredBaseTables) {
      expect(setupScript).toContain(
        `IF OBJECT_ID(N'[__mj].[${table}]', N'U') IS NOT NULL GRANT SELECT ON [__mj].[${table}] TO [CustomAPI];`
      );
    }
  });

  it('grants minimal OBJECT_ID-guarded base-table permissions for shipped runtime ExecuteSQL paths in setup and post-migrate scripts', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'CustomAPI';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    const postMigrateScript = phase.GeneratePostMigrateApiGrantsScript(ctx.Config);

    for (const script of [setupScript, postMigrateScript]) {
      // Every inventoried runtime ExecuteSQL base table gets its exact minimal grant
      for (const grant of SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS) {
        expect(script).toContain(
          `IF OBJECT_ID(N'[__mj].[${grant.Table}]', N'U') IS NOT NULL GRANT ${grant.Permissions.join(', ')} ON [__mj].[${grant.Table}] TO [CustomAPI];`
        );
      }

      // Explicit spot-checks for the key F-1 runtime paths
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[DocumentSequenceCounter]', N'U') IS NOT NULL GRANT SELECT, INSERT, UPDATE ON [__mj].[DocumentSequenceCounter] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[CommunicationLog]', N'U') IS NOT NULL GRANT SELECT, UPDATE ON [__mj].[CommunicationLog] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[CompanyIntegrationRun]', N'U') IS NOT NULL GRANT SELECT, UPDATE, DELETE ON [__mj].[CompanyIntegrationRun] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[CompanyIntegrationRunDetail]', N'U') IS NOT NULL GRANT SELECT, DELETE ON [__mj].[CompanyIntegrationRunDetail] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[LiveKitRoomRegistry]', N'U') IS NOT NULL GRANT SELECT, INSERT, UPDATE ON [__mj].[LiveKitRoomRegistry] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[EngagementEvent]', N'U') IS NOT NULL GRANT SELECT, INSERT, UPDATE ON [__mj].[EngagementEvent] TO [CustomAPI];"
      );
      expect(script).toContain(
        "IF OBJECT_ID(N'[__mj].[Visitor]', N'U') IS NOT NULL GRANT SELECT, UPDATE ON [__mj].[Visitor] TO [CustomAPI];"
      );

      // Unrelated tables (such as Task, explicitly verified in #4708) MUST NOT receive base-table grants
      expect(script).not.toMatch(/GRANT .* ON \[__mj\]\.\[Task\] TO \[CustomAPI\]/);
      expect(script).not.toMatch(/GRANT .* ON \[__mj\]\.\[User\] TO \[CustomAPI\]/);
      expect(script).not.toMatch(/GRANT .* ON \[__mj\]\.\[Role\] TO \[CustomAPI\]/);
      expect(script).not.toMatch(/GRANT .* ON \[__mj\]\.\[EntityField\] TO \[CustomAPI\]/);
    }

    // No duplicate entries inside SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS or overlap with shipped query tables
    const shippedSet = new Set(SQL_SERVER_SHIPPED_QUERY_BASE_TABLES.map((t) => t.toLowerCase()));
    const seenRuntime = new Set<string>();
    for (const grant of SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS) {
      const key = grant.Table.toLowerCase();
      expect(seenRuntime.has(key)).toBe(false);
      expect(shippedSet.has(key)).toBe(false);
      seenRuntime.add(key);
    }
  });

  it('backfills SELECT, UPDATE, DELETE on existing integration-owned tables to [cdp_Integration] in setup and post-migrate scripts (#4708)', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'CustomAPI';

    await phase.Run(ctx);

    const setupScript = mockFs.WriteText.mock.calls[0][1] as string;
    const postMigrateScript = phase.GeneratePostMigrateApiGrantsScript(ctx.Config);

    for (const script of [setupScript, postMigrateScript]) {
      expect(script).toContain("IF DATABASE_PRINCIPAL_ID(N'cdp_Integration') IS NOT NULL");
      expect(script).toContain("N'GRANT SELECT, UPDATE, DELETE ON '");
      expect(script).toContain("N' TO [cdp_Integration];'");
      expect(script).toContain("c.name = N'__mj_integration_SyncStatus'");
      expect(script).toContain("c.name = N'__mj_integration_LastSyncedAt'");
      expect(script).toContain('EXEC sys.sp_executesql @intGrantSql;');
      // Must NOT restore db_datawriter or grant arbitrary tables
      expect(script).not.toMatch(/^(?!\s*--).*ALTER ROLE db_datawriter ADD MEMBER \[CustomAPI\]/m);
      expect(script).not.toMatch(/GRANT .* ON \[__mj\]\.\[Task\] TO /);
    }
  });

  it('emits cdp_* membership checks and db_datareader/db_datawriter absence checks in mj-db-validate.sql', async () => {
    const ctx = makeContext();
    ctx.Config.CodeGenUser = 'MJ_CodeGen';
    ctx.Config.APIUser = 'MJ_Connect';

    await phase.Run(ctx);

    const validateScript = mockFs.WriteText.mock.calls[1][1] as string;
    expect(validateScript).toContain("WHERE rp.name IN ('db_datareader', 'db_datawriter') AND mp.name = 'MJ_Connect'");
    expect(validateScript).toContain("WHERE rp.name = 'cdp_UI' AND mp.name = 'MJ_Connect'");
    expect(validateScript).toContain("WHERE rp.name = 'cdp_Developer' AND mp.name = 'MJ_Connect'");
    expect(validateScript).toContain("WHERE rp.name = 'cdp_Integration' AND mp.name = 'MJ_Connect'");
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
    expect(setupScript).toContain('-- Skipping integration target table backfill grants for [sa]');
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
    expect(joined).not.toMatch(/ALTER ROLE \[?db_datareader\]? ADD MEMBER/);
    expect(joined).not.toMatch(/ALTER ROLE \[?db_datawriter\]? ADD MEMBER/);
    expect(joined).not.toContain('GRANT EXECUTE TO [MJ_API]');
    expect(joined).toContain('ALTER ROLE [db_datareader] DROP MEMBER [MJ_API]');
    expect(joined).toContain('ALTER ROLE [db_datawriter] DROP MEMBER [MJ_API]');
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
