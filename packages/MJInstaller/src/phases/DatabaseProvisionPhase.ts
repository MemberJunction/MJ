/**
 * Phase C — Database Provisioning
 *
 * Makes sure the database exists and the CodeGen and API logins can use it, so
 * the migrate phase that follows has somewhere to run. Works on SQL Server and
 * PostgreSQL (`DatabasePlatform`).
 *
 * 1. Generates two idempotent scripts and saves them in the install folder:
 *    - **`mj-db-setup.sql`** — creates the database (if missing), the `__mj`
 *      schema, the logins (PostgreSQL: login roles), and the grants. On
 *      SQL Server it is a `GO`-separated script; on PostgreSQL it is a `psql`
 *      script rendered from the same ordered statements the installer runs.
 *    - **`mj-db-validate.sql`** — checks that the schema and logins exist.
 * 2. Checks that the server is reachable (a TCP check; no credentials are sent).
 * 3. Signs in as the CodeGen and API logins. If both work, the database is
 *    already set up and nothing else happens.
 * 4. Otherwise it runs the setup itself, signed in with an administrator
 *    login (`DatabaseAdminUser` / `DatabaseAdminPassword`, or
 *    `MJ_INSTALL_DB_ADMIN_USER` / `MJ_INSTALL_DB_ADMIN_PASSWORD`). Interactive
 *    installs ask for that login, and can still choose to run the script by hand.
 *    The administrator login is used only here and is never saved.
 * 5. Signs in as both logins again to confirm the setup worked.
 *
 * @module phases/DatabaseProvisionPhase
 * @see SqlServerAdapter — SQL Server TCP check, sign-in check, and script execution.
 * @see PostgresAdapter — PostgreSQL TCP check, sign-in check, and step execution.
 * @see ConfigurePhase — provides the database credentials used in script generation.
 */

import path from 'node:path';
import type { InstallerEventEmitter, PromptEvent } from '../events/InstallerEvents.js';
import type { InstallConfig, PartialInstallConfig } from '../models/InstallConfig.js';
import { InstallerError } from '../errors/InstallerError.js';
import { FileSystemAdapter } from '../adapters/FileSystemAdapter.js';
import { SqlServerAdapter, SqlBatchError, type SqlLoginResult, type SqlLoginTarget } from '../adapters/SqlServerAdapter.js';
import { PostgresAdapter, PgStepError, type PgSetupStep } from '../adapters/PostgresAdapter.js';

/**
 * Input context for the database provisioning phase.
 *
 * @see DatabaseProvisionPhase.Run
 */
export interface DatabaseProvisionContext {
  /** Absolute path to the target install directory. */
  Dir: string;
  /** Current install config with database credentials from the configure phase. */
  Config: PartialInstallConfig;
  /**
   * Non-interactive mode. Nothing is asked: the database is set up automatically
   * when administrator credentials are configured, and the phase fails with
   * instructions when it is not set up and none are.
   */
  Yes: boolean;
  /** Event emitter for progress, prompt, and log events. */
  Emitter: InstallerEventEmitter;
}

/**
 * Result of the database provisioning phase.
 *
 * @see DatabaseProvisionPhase.Run
 */
export interface DatabaseProvisionResult {
  /** Absolute paths of the SQL script files that were generated. */
  ScriptsGenerated: string[];
  /**
   * Whether both logins were confirmed able to sign in to the database. `false`
   * only when the check itself could not run (for example a TLS error), in which
   * case the migrate phase is the first real test.
   */
  ValidationPassed: boolean;
  /** Whether this run executed `mj-db-setup.sql`. */
  SetupScriptExecuted: boolean;
}

/** Outcome of signing in as the CodeGen and API logins. */
type ProvisionCheck =
  | { Status: 'ready' }
  | { Status: 'not-set-up'; Detail: string }
  | { Status: 'unknown'; Detail: string };

/** An administrator login supplied for running the setup script. */
interface AdminCredentials {
  User: string;
  Password: string;
}

/** How many times an interactive install asks again after the administrator login is refused. */
const ADMIN_LOGIN_ATTEMPTS = 3;

/**
 * Wrap a name as a T-SQL identifier, doubling any `]` so that no database or
 * login name can break out of the brackets.
 */
export function QuoteSqlIdentifier(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

/**
 * Escape text for use inside a T-SQL `'...'` literal by doubling `'`. The
 * caller supplies the surrounding quotes.
 */
export function EscapeSqlString(text: string): string {
  return text.replace(/'/g, "''");
}

/**
 * Split a script into batches on lines that contain only `GO`, the way SSMS
 * and `sqlcmd` do. Batches with nothing but comments and blank lines are dropped.
 */
export function SplitSqlBatches(script: string): string[] {
  return script
    .split(/^[ \t]*GO[ \t]*$/im)
    .map((batch) => batch.trim())
    .filter((batch) => batch.split(/\r?\n/).some((line) => line.trim() !== '' && !line.trim().startsWith('--')));
}

/** The database platforms this phase can set up. */
export type DatabasePlatform = InstallConfig['DatabasePlatform'];

/** The server to work against, resolved once per run. */
interface ServerTarget {
  Platform: DatabasePlatform;
  Host: string;
  Port: number;
  /** SQL Server only: accept a self-signed server certificate. */
  TrustServerCertificate: boolean;
}

/** Wording and defaults that differ between the two platforms. */
interface PlatformLabels {
  /** Product name used in messages. */
  Server: string;
  /** Port used when neither `.env` nor config gives one. */
  DefaultPort: number;
  /** Database the administrator login is checked against. */
  MaintenanceDatabase: string;
  /** Administrator login suggested by the interactive prompt. */
  DefaultAdminUser: string;
  /** "as <AdminArticle>" in instructions. */
  AdminArticle: string;
  /** What `MJ_INSTALL_DB_ADMIN_USER` must name. */
  AdminRequirement: string;
  /** "you will be asked for <AdminExample>". */
  AdminExample: string;
  /** Interactive prompt for the administrator login. */
  AdminPrompt: string;
  /** How to run the script by hand ("run it <ManualTool>"). */
  ManualTool: string;
}

const PLATFORM_LABELS: Readonly<Record<DatabasePlatform, PlatformLabels>> = {
  sqlserver: {
    Server: 'SQL Server',
    DefaultPort: 1433,
    MaintenanceDatabase: 'master',
    DefaultAdminUser: 'sa',
    AdminArticle: 'a SQL administrator',
    AdminRequirement: 'a SQL login that can create databases and logins (such as sa)',
    AdminExample: 'a SQL admin login such as sa',
    AdminPrompt: 'SQL admin login (needs rights to create databases and logins):',
    ManualTool: 'in SSMS or Azure Data Studio',
  },
  postgresql: {
    Server: 'PostgreSQL',
    DefaultPort: 5432,
    MaintenanceDatabase: 'postgres',
    DefaultAdminUser: 'postgres',
    AdminArticle: 'a PostgreSQL superuser',
    AdminRequirement: 'a PostgreSQL superuser (such as postgres)',
    AdminExample: 'a PostgreSQL superuser such as postgres',
    AdminPrompt: 'PostgreSQL admin role (a superuser, such as postgres):',
    ManualTool: 'with psql',
  },
};

/**
 * Wrap a name as a PostgreSQL identifier, doubling any `"` so that no database
 * or role name can break out of the quotes. Quoted names keep their case, which
 * matches how the `pg` driver passes the user and database names when connecting.
 */
export function QuotePgIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Wrap text as a PostgreSQL string literal, doubling any `'`. The setup runs
 * `SET standard_conforming_strings = on` first, so backslashes stay literal.
 */
export function QuotePgLiteral(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/**
 * Result of post-migrate API login grant reconciliation on SQL Server.
 *
 * @see DatabaseProvisionPhase.ReconcilePostMigrateApiGrants
 */
export interface PostMigrateGrantResult {
  /** Whether reconciliation SQL was executed against SQL Server. */
  Reconciled: boolean;
  /** Role names returned by `sys.database_role_members` for the API login. */
  VerifiedRoles: string[];
  /** Expected `cdp_*` runtime roles missing from the API login after reconciliation. */
  MissingRuntimeRoles: string[];
  /** Disallowed broad/privileged roles still held by the API login after reconciliation. */
  UnexpectedBroadRoles: string[];
  /** Non-fatal warnings (for example when reconciliation could not connect). */
  Warnings: string[];
}

/**
 * Runtime database roles that MJ's SQL Server migrations and CodeGen grant
 * object-level permissions to.
 *
 * NOTE: The v5.46 SQL Server baseline (`B202607091514__v5.46.x__Baseline.sql`,
 * lines 169695-169723) assigns these three roles to `MJ_Connect` **and also**
 * adds `MJ_Connect` to `db_datareader` and `db_datawriter`. Because of that,
 * `mj-db-setup.sql` grants only these three runtime roles (plus
 * `VIEW DEFINITION` and explicit `OBJECT_ID`-guarded grants) and drops
 * `db_datareader`/`db_datawriter` when present. During fresh installs,
 * {@link DatabaseProvisionPhase.ReconcilePostMigrateApiGrants} re-applies those
 * explicit grants and removes `db_datareader`/`db_datawriter` after
 * `mj migrate` finishes, then verifies `sys.database_role_members`.
 */
export const SQL_SERVER_MJ_RUNTIME_ROLES: readonly string[] = Object.freeze([
  'cdp_UI',
  'cdp_Developer',
  'cdp_Integration',
]);

/**
 * SQL Server database roles that a non-sysadmin API runtime login MUST NOT hold
 * after provisioning and migration.
 */
export const SQL_SERVER_DISALLOWED_API_ROLES: readonly string[] = Object.freeze([
  'db_datareader',
  'db_datawriter',
  'db_owner',
  'mj_rls_bypass',
]);

/**
 * Base tables in `[__mj]` read directly by shipped SQL queries under
 * `metadata/queries/SQL/*.sql` (for example AI Usage, Rubric Drift, Predictive
 * Studio lock/health queries, and `flyway_schema_history`). Because CodeGen and
 * MJ migrations grant `SELECT` on views rather than base tables, a `cdp_*`-only
 * API login without `db_datareader` needs explicit `SELECT` on these tables.
 * SQL Server RLS policies attach directly to base tables, so these grants keep
 * native row-level security enforcement intact.
 */
export const SQL_SERVER_SHIPPED_QUERY_BASE_TABLES: readonly string[] = Object.freeze([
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
]);

/** SQL Server object-level DML/read permissions granted explicitly to the API login. */
export type SqlServerTablePermission = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

/** Minimal base-table grant entry for a runtime `ExecuteSQL` path in `[__mj]`. */
export interface SqlServerRuntimeTableGrant {
  readonly Table: string;
  readonly Permissions: readonly SqlServerTablePermission[];
}

/**
 * Base tables in `[__mj]` accessed directly by shipped MJAPI runtime `ExecuteSQL`
 * paths (auto-numbering, communication claim/sweep, integration run ownership &
 * pruning, LiveKit room registry, startup grant-drift probe, health probes,
 * visitor/engagement writes, canon proposal locks/reviews, identity claim CAS,
 * and server-guarded graph evidence entities).
 *
 * Each entry grants only the minimal verbs required by SQL Server (note: SQL Server
 * checks `SELECT` permission on columns referenced in `WHERE` and `OUTPUT INSERTED.*`,
 * so `UPDATE`/`DELETE` paths include `SELECT`). Grants are applied directly to the
 * non-exempt API login — never to `cdp_*` roles — and are `OBJECT_ID(..., N'U')`-guarded
 * so both `mj-db-setup.sql` and post-migrate reconciliation remain idempotent while
 * native SQL Server RLS predicates stay enforced.
 */
export const SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS: readonly SqlServerRuntimeTableGrant[] = Object.freeze([
  { Table: 'AccessControlRule', Permissions: ['SELECT'] },
  { Table: 'AgentChannelParticipant', Permissions: ['SELECT'] },
  { Table: 'AIAgentLearningCycleProposal', Permissions: ['SELECT'] },
  { Table: 'AIAgentProposalBlindReview', Permissions: ['SELECT', 'INSERT', 'UPDATE'] },
  { Table: 'AIAgentRequest', Permissions: ['SELECT', 'UPDATE'] },
  { Table: 'AICredentialBinding', Permissions: ['SELECT'] },
  { Table: 'AIModelVendor', Permissions: ['SELECT'] },
  { Table: 'Artifact', Permissions: ['SELECT'] },
  { Table: 'ArtifactPermission', Permissions: ['SELECT'] },
  { Table: 'Collection', Permissions: ['SELECT'] },
  { Table: 'CollectionPermission', Permissions: ['SELECT'] },
  { Table: 'CommunicationLog', Permissions: ['SELECT', 'UPDATE'] },
  { Table: 'CompanyIntegrationRecordMap', Permissions: ['SELECT', 'DELETE'] },
  { Table: 'CompanyIntegrationRun', Permissions: ['SELECT', 'UPDATE', 'DELETE'] },
  { Table: 'CompanyIntegrationRunDetail', Permissions: ['SELECT', 'DELETE'] },
  { Table: 'Conversation', Permissions: ['SELECT'] },
  { Table: 'DocumentSequenceCounter', Permissions: ['SELECT', 'INSERT', 'UPDATE'] },
  { Table: 'Employee', Permissions: ['SELECT'] },
  { Table: 'EngagementEvent', Permissions: ['SELECT', 'INSERT', 'UPDATE'] },
  { Table: 'EntityAccessPolicy', Permissions: ['SELECT'] },
  { Table: 'FeaturePipelineVersion', Permissions: ['SELECT'] },
  { Table: 'GraphExtractionEvaluationItem', Permissions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  { Table: 'GraphExtractionEvaluationRun', Permissions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  { Table: 'GraphMetricTriggerEvent', Permissions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  { Table: 'GraphScorecardMeasure', Permissions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  { Table: 'GraphScorecardRun', Permissions: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  { Table: 'IdentityClaim', Permissions: ['SELECT', 'UPDATE'] },
  { Table: 'LiveKitRoomRegistry', Permissions: ['SELECT', 'INSERT', 'UPDATE'] },
  { Table: 'MaterializedResult', Permissions: ['SELECT', 'UPDATE'] },
  { Table: 'NotetakerSession', Permissions: ['SELECT'] },
  { Table: 'NotetakerSessionParticipant', Permissions: ['SELECT'] },
  { Table: 'OpenApp', Permissions: ['SELECT'] },
  { Table: 'Project', Permissions: ['SELECT'] },
  { Table: 'RecordAccessGrant', Permissions: ['SELECT'] },
  { Table: 'RecordHierarchyClosure', Permissions: ['SELECT'] },
  { Table: 'ResourcePermission', Permissions: ['SELECT'] },
  { Table: 'ResourceType', Permissions: ['SELECT'] },
  { Table: 'ScheduledJob', Permissions: ['SELECT'] },
  { Table: 'ScheduledJobRun', Permissions: ['SELECT'] },
  { Table: 'Transcript', Permissions: ['SELECT'] },
  { Table: 'UserRoutine', Permissions: ['SELECT'] },
  { Table: 'Visitor', Permissions: ['SELECT', 'UPDATE'] },
]);

/**
 * Group roles that MJ's PostgreSQL migrations and CodeGen grant object
 * permissions to. The newest baselines `GRANT ... TO "cdp_*"` without creating
 * the roles (MJ's own CI creates them first, as a superuser), and older
 * baselines create them only when missing. Creating them here, as `NOLOGIN`
 * roles, means the CodeGen login never needs `CREATEROLE`.
 */
export const POSTGRES_MJ_GROUP_ROLES: readonly string[] = Object.freeze([
  'cdp_BI',
  'cdp_CodeGen',
  'cdp_Developer',
  'cdp_Integration',
  'cdp_UI',
]);

/**
 * Extensions the installer creates up front, as the administrator, before any migration runs.
 *
 * MJ itself needs neither: its PostgreSQL floor is 14, UUID defaults use the built-in
 * `gen_random_uuid()` (core since PG 13), and no `pgcrypto` or `uuid-ossp` function is called. The
 * converter now emits a `CREATE EXTENSION` only when a converted body calls into one
 * (`PG_EXTENSION_REQUIREMENTS` in `@memberjunction/sql-converter`).
 *
 * Both stay here anyway. Migrations that have already shipped still begin with
 * `CREATE EXTENSION IF NOT EXISTS "pgcrypto"` / `"uuid-ossp"`, and a shipped migration is immutable —
 * editing one changes its checksum on every database that has applied it. Those statements run as the
 * CodeGen login, which on a managed host (RDS, Azure Flexible Server, HorizonDB) may lack the right to
 * create an extension, and on an allowlisting host is refused for one that isn't listed. Creating both
 * here first turns each of them into a no-op. Trim this list only once a new baseline has rolled the
 * last such file out of the fresh-install path.
 */
export const POSTGRES_MJ_EXTENSIONS: readonly string[] = Object.freeze(['pgcrypto', 'uuid-ossp']);

/** The PostgreSQL maintenance database the setup connects to before the MJ database exists. */
const POSTGRES_MAINTENANCE_DB = 'postgres';

/**
 * Build the ordered PostgreSQL setup statements. The installer runs exactly
 * these (one statement per query, never a split script), and
 * {@link RenderPostgresSetupScript} writes the same list as a `psql` script.
 *
 * Privileges (least privilege; mirrors `db_owner` vs. read/write/execute on SQL Server):
 * - **CodeGen login** — `LOGIN` only (no `CREATEDB`, `CREATEROLE`, or superuser).
 *   Owns the `__mj` schema, so `mj migrate` and CodeGen can create, alter, and
 *   replace the tables, views, functions, and triggers in it and grant on them;
 *   `CONNECT, CREATE, TEMPORARY` on the database, because Skyway runs
 *   `CREATE SCHEMA IF NOT EXISTS` before migrating (PostgreSQL checks the
 *   database `CREATE` privilege even when the schema exists) and Open Apps add schemas.
 * - **API login** — `LOGIN` only. `CONNECT, TEMPORARY` on the database,
 *   `USAGE` on `__mj`, `SELECT/INSERT/UPDATE/DELETE` on its tables,
 *   `USAGE, SELECT` on its sequences, `EXECUTE` on its routines — for what is
 *   there now and, through default privileges, for everything the CodeGen
 *   login creates later (including schemas it adds).
 * - **Administrator** (this setup only) — creates the database, the roles, and
 *   the `pgcrypto` / `uuid-ossp` extensions.
 *
 * @param config - Install config with the database name and both logins.
 * @returns The ordered steps.
 */
export function BuildPostgresSetupSteps(config: PartialInstallConfig): PgSetupStep[] {
  const dbName = config.DatabaseName ?? 'MemberJunction';
  const codeGenUser = config.CodeGenUser ?? 'MJ_CodeGen';
  const codeGenPassword = config.CodeGenPassword ?? 'CHANGE_ME';
  const apiUser = config.APIUser ?? 'MJ_Connect';
  const apiPassword = config.APIPassword ?? 'CHANGE_ME';
  const db = QuotePgIdentifier(dbName);
  const codeGen = QuotePgIdentifier(codeGenUser);
  const api = QuotePgIdentifier(apiUser);
  const schema = QuotePgIdentifier('__mj');
  const maintenance = POSTGRES_MAINTENANCE_DB;
  const roleExists = 'SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1';

  /**
   * Privileged role created up front so schema-admin / CodeGen / migration logins can bypass
   * database-level RLS policies (`mj_rls_bypass`), keeping `LOGIN` roles non-superuser on PostgreSQL
   * and matching `V202612031300` on SQL Server.
   */
  const RLS_BYPASS_ROLE = 'mj_rls_bypass';

  const steps: PgSetupStep[] = [
    // (a) Server level, connected to the maintenance database.
    {
      Database: maintenance,
      Description: 'Treat backslashes in string literals literally',
      Sql: 'SET standard_conforming_strings = on',
    },
    {
      Database: maintenance,
      Description: `Create database ${dbName}`,
      Sql: `CREATE DATABASE ${db}`,
      SkipIf: { Sql: 'SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1', Param: dbName },
    },
    // (b) Roles. Existing roles are left as they are (their passwords are not changed).
    ...POSTGRES_MJ_GROUP_ROLES.map((role): PgSetupStep => ({
      Database: maintenance,
      Description: `Create group role ${role}`,
      Sql: `CREATE ROLE ${QuotePgIdentifier(role)} NOLOGIN`,
      SkipIf: { Sql: roleExists, Param: role },
    })),
    {
      Database: maintenance,
      Description: `Create RLS bypass role ${RLS_BYPASS_ROLE}`,
      Sql: `CREATE ROLE ${QuotePgIdentifier(RLS_BYPASS_ROLE)} NOLOGIN`,
      SkipIf: { Sql: roleExists, Param: RLS_BYPASS_ROLE },
    },
    {
      Database: maintenance,
      Description: `Create CodeGen login role ${codeGenUser}`,
      Sql: `CREATE ROLE ${codeGen} LOGIN PASSWORD ${QuotePgLiteral(codeGenPassword)}`,
      SkipIf: { Sql: roleExists, Param: codeGenUser },
    },
    {
      Database: maintenance,
      Description: `Grant ${RLS_BYPASS_ROLE} to CodeGen login ${codeGenUser} so migrations and sync can bypass RLS`,
      Sql: `GRANT ${QuotePgIdentifier(RLS_BYPASS_ROLE)} TO ${codeGen}`,
    },
    {
      Database: maintenance,
      Description: `Create API login role ${apiUser} (non-bypass, non-superuser)`,
      Sql: `CREATE ROLE ${api} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${QuotePgLiteral(apiPassword)}`,
      SkipIf: { Sql: roleExists, Param: apiUser },
    },
    {
      Database: maintenance,
      Description: `Grant cdp_UI role to API login ${apiUser}`,
      Sql: `GRANT ${QuotePgIdentifier('cdp_UI')} TO ${api}`,
    },
  ];

  // (c) Inside the MJ database.
  const inDb = (Description: string, Sql: string): PgSetupStep => ({ Database: dbName, Description, Sql });
  steps.push(
    ...POSTGRES_MJ_EXTENSIONS.map((ext) => inDb(`Create extension ${ext}`, `CREATE EXTENSION IF NOT EXISTS ${QuotePgIdentifier(ext)}`)),
    inDb(`Let ${codeGenUser} connect and create schemas`, `GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${db} TO ${codeGen}`),
    inDb(`Let ${apiUser} connect`, `GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO ${api}`),
    inDb(`Create schema __mj owned by ${codeGenUser}`, `CREATE SCHEMA IF NOT EXISTS ${schema} AUTHORIZATION ${codeGen}`),
    inDb(`Make ${codeGenUser} the owner of schema __mj`, `ALTER SCHEMA ${schema} OWNER TO ${codeGen}`),
    inDb(`Let ${apiUser} use schema __mj`, `GRANT USAGE ON SCHEMA ${schema} TO ${api}`),
    inDb(`Let ${apiUser} read and write existing __mj tables`, `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${api}`),
    inDb(`Let ${apiUser} use existing __mj sequences`, `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${api}`),
    inDb(`Let ${apiUser} execute existing __mj routines`, `GRANT EXECUTE ON ALL ROUTINES IN SCHEMA ${schema} TO ${api}`),
    inDb(
      `Let ${apiUser} read and write tables ${codeGenUser} creates`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${codeGen} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${api}`
    ),
    inDb(`Let ${apiUser} use sequences ${codeGenUser} creates`, `ALTER DEFAULT PRIVILEGES FOR ROLE ${codeGen} GRANT USAGE, SELECT ON SEQUENCES TO ${api}`),
    inDb(`Let ${apiUser} execute routines ${codeGenUser} creates`, `ALTER DEFAULT PRIVILEGES FOR ROLE ${codeGen} GRANT EXECUTE ON ROUTINES TO ${api}`),
    inDb(`Let ${apiUser} use schemas ${codeGenUser} creates`, `ALTER DEFAULT PRIVILEGES FOR ROLE ${codeGen} GRANT USAGE ON SCHEMAS TO ${api}`)
  );
  return steps;
}

/**
 * Render the setup steps as a `psql` script for people who run the setup by
 * hand. `\connect` and `\gexec` are psql meta-commands; they appear only in
 * this file, never in what the installer sends to the server.
 *
 * @param config - Install config (for the header).
 * @param steps - Steps from {@link BuildPostgresSetupSteps}.
 * @returns The script text.
 */
export function RenderPostgresSetupScript(config: PartialInstallConfig, steps: PgSetupStep[]): string {
  const dbName = config.DatabaseName ?? 'MemberJunction';
  const lines: string[] = [
    '-- MemberJunction Database Setup Script (PostgreSQL)',
    '-- Generated by MJ Installer',
    '-- This script is idempotent (safe to run multiple times)',
    '--',
    '-- Run it with psql as a PostgreSQL superuser, for example:',
    `--   psql -h <host> -p <port> -U postgres -d ${POSTGRES_MAINTENANCE_DB} -f mj-db-setup.sql`,
    `-- It creates the database ${dbName}, the CodeGen and API login roles, the MJ`,
    '-- group roles, the required extensions, the __mj schema, and the grants.',
    '',
    '\\set ON_ERROR_STOP on',
  ];

  let currentDatabase: string | null = null;
  steps.forEach((step, index) => {
    if (step.Database !== currentDatabase) {
      lines.push('', `\\connect ${QuotePgIdentifier(step.Database)}`);
      currentDatabase = step.Database;
    }
    lines.push('', `-- ${index + 1}. ${step.Description}`);
    if (step.SkipIf) {
      // psql's \gexec runs the statement only when the existence check finds nothing.
      const check = step.SkipIf.Sql.replace('$1', QuotePgLiteral(step.SkipIf.Param));
      lines.push(`SELECT ${QuotePgLiteral(step.Sql)} WHERE NOT EXISTS (${check})\\gexec`);
    } else {
      lines.push(`${step.Sql};`);
    }
  });

  lines.push('', "\\echo '=== MemberJunction database setup complete ==='", '');
  return lines.join('\n');
}

/**
 * Generate the PostgreSQL validation script: one `[PASS]` / `[FAIL]` row per check.
 *
 * @param config - Install config with the database name and both logins.
 * @returns The script text (`psql`).
 */
export function GeneratePostgresValidateScript(config: PartialInstallConfig): string {
  const dbName = config.DatabaseName ?? 'MemberJunction';
  const codeGenUser = config.CodeGenUser ?? 'MJ_CodeGen';
  const apiUser = config.APIUser ?? 'MJ_Connect';
  const check = (condition: string, label: string): string =>
    `SELECT CASE WHEN ${condition} THEN ${QuotePgLiteral(`[PASS] ${label}`)} ELSE ${QuotePgLiteral(`[FAIL] ${label}`)} END AS "Check"`;
  const roleCheck = (role: string, label: string): string =>
    check(`EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${QuotePgLiteral(role)} AND rolcanlogin)`, label);

  return [
    '-- MemberJunction Database Validation Script (PostgreSQL)',
    '-- Generated by MJ Installer',
    '-- Run this with psql to verify the database setup is correct.',
    '',
    `\\connect ${QuotePgIdentifier(dbName)}`,
    '',
    [
      check(`EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = '__mj')`, '__mj schema exists'),
      roleCheck(codeGenUser, `CodeGen login ${codeGenUser} exists`),
      roleCheck(apiUser, `API login ${apiUser} exists`),
      check(
        `(CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${QuotePgLiteral(apiUser)}) `
          + `AND EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = '__mj') `
          + `THEN has_schema_privilege(${QuotePgLiteral(apiUser)}, '__mj', 'USAGE') ELSE false END)`,
        `API login ${apiUser} can use schema __mj`
      ),
      check(
        `EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${QuotePgLiteral(codeGenUser)} `
          + `AND (rolsuper OR rolbypassrls OR (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') `
          + `AND pg_has_role(${QuotePgLiteral(codeGenUser)}, 'mj_rls_bypass', 'MEMBER'))))`,
        `CodeGen login ${codeGenUser} can bypass MJ RLS (mj_rls_bypass / BYPASSRLS)`
      ),
      check(
        `EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${QuotePgLiteral(apiUser)} `
          + `AND NOT rolsuper AND NOT rolbypassrls AND NOT (`
          + `EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') `
          + `AND pg_has_role(${QuotePgLiteral(apiUser)}, 'mj_rls_bypass', 'MEMBER')))`,
        `API login ${apiUser} is non-exempt from MJ RLS (NOSUPERUSER, NOBYPASSRLS, not in mj_rls_bypass)`
      ),
    ].join('\nUNION ALL\n') + ';',
    '',
  ].join('\n');
}

/**
 * Phase C — Generates SQL provisioning scripts and validates database connectivity.
 *
 * @example
 * ```typescript
 * const dbPhase = new DatabaseProvisionPhase();
 * const result = await dbPhase.Run({
 *   Dir: '/path/to/install',
 *   Config: { DatabaseHost: 'localhost', DatabasePort: 1433, DatabaseName: 'MJ' },
 *   Yes: false,
 *   Emitter: emitter,
 * });
 * console.log(`Scripts: ${result.ScriptsGenerated.join(', ')}`);
 * ```
 */
export class DatabaseProvisionPhase {
  private fileSystem = new FileSystemAdapter();
  private sqlAdapter = new SqlServerAdapter();
  private pgAdapter = new PostgresAdapter();

  /**
   * Execute the database provisioning phase: generate the scripts, make sure
   * the database server is reachable, and set the database up if it is not already.
   *
   * @param context - Database provision input with directory, config, mode, and emitter.
   * @returns Script paths, whether setup was confirmed, and whether the script ran.
   * @throws {InstallerError} `DB_UNREACHABLE` when the server cannot be reached;
   *   `DB_NOT_SET_UP` when the database is not set up and no administrator login
   *   was given (or the user chose to run the script and it still is not);
   *   `DB_ADMIN_LOGIN_FAILED` when the administrator login is refused;
   *   `DB_SETUP_FAILED` when the setup script fails or leaves a login unable to sign in.
   */
  async Run(context: DatabaseProvisionContext): Promise<DatabaseProvisionResult> {
    const { Config: config, Emitter: emitter } = context;
    const platform: DatabasePlatform = config.DatabasePlatform ?? 'sqlserver';
    const labels = PLATFORM_LABELS[platform];

    // Step 1: Generate SQL scripts
    emitter.Emit('step:progress', {
      Type: 'step:progress',
      Phase: 'database',
      Message: 'Generating database setup scripts...',
    });

    const pgSteps = platform === 'postgresql' ? BuildPostgresSetupSteps(config) : [];
    const setupScript = platform === 'postgresql' ? RenderPostgresSetupScript(config, pgSteps) : this.generateSetupScript(config);
    const scriptPath = path.join(context.Dir, 'mj-db-setup.sql');
    await this.fileSystem.WriteText(scriptPath, setupScript);

    const validateScript = platform === 'postgresql' ? GeneratePostgresValidateScript(config) : this.generateValidateScript(config);
    const validatePath = path.join(context.Dir, 'mj-db-validate.sql');
    await this.fileSystem.WriteText(validatePath, validateScript);
    const scriptsGenerated = [scriptPath, validatePath];

    emitter.Emit('log', {
      Type: 'log',
      Level: 'verbose',
      Message: `SQL scripts saved to:\n  - ${scriptPath}\n  - ${validatePath}`,
    });

    // Step 2: Make sure the server is reachable (a TCP check; no credentials are sent).
    // Resolution order matches PreflightPhase.checkSqlConnectivity:
    //   1. .env in context.Dir (when present) — this is what the app will actually use.
    //   2. Explicit config.DatabaseHost / DatabasePort.
    //   3. Defaults (localhost and the platform's default port).
    emitter.Emit('step:progress', {
      Type: 'step:progress',
      Phase: 'database',
      Message: 'Validating database connectivity...',
    });

    const envValues = await this.readEnvDbTarget(context.Dir);
    const host = envValues?.host ?? config.DatabaseHost ?? 'localhost';
    const port = envValues?.port ?? config.DatabasePort ?? labels.DefaultPort;
    const connectivity = platform === 'postgresql'
      ? await this.pgAdapter.CheckConnectivity(host, port)
      : await this.sqlAdapter.CheckConnectivity(host, port);

    if (!connectivity.Reachable) {
      throw new InstallerError(
        'database',
        'DB_UNREACHABLE',
        `Cannot connect to ${labels.Server} at ${host}:${port}. ${connectivity.ErrorMessage ?? ''}`,
        `Ensure ${labels.Server} is running and reachable from this machine, then run the install again.`
      );
    }

    emitter.Emit('log', {
      Type: 'log',
      Level: 'verbose',
      Message: `${labels.Server} port reachable at ${host}:${port} (${connectivity.LatencyMs}ms); sign-in not checked yet.`,
    });

    // Step 3: Is the database already set up?
    const server: ServerTarget = { Platform: platform, Host: host, Port: port, TrustServerCertificate: config.DatabaseTrustCert ?? false };
    const dbName = config.DatabaseName ?? 'MemberJunction';
    const before = await this.checkProvisioned(server, config);

    if (before.Status === 'ready') {
      emitter.Emit('log', {
        Type: 'log',
        Level: 'info',
        Message: `Database "${dbName}" is already set up; the CodeGen and API logins both sign in.`,
      });
      return { ScriptsGenerated: scriptsGenerated, ValidationPassed: true, SetupScriptExecuted: false };
    }

    if (before.Status === 'unknown') {
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'database',
        Message: `Could not check whether database "${dbName}" is set up: ${before.Detail}. Continuing; if it is not set up, run ${scriptPath} as ${labels.AdminArticle}.`,
      });
      return { ScriptsGenerated: scriptsGenerated, ValidationPassed: false, SetupScriptExecuted: false };
    }

    // Step 4: Set it up — automatically with an administrator login, or by hand.
    emitter.Emit('log', {
      Type: 'log',
      Level: 'verbose',
      Message: `Database "${dbName}" is not set up yet: ${before.Detail}.`,
    });

    const admin = await this.resolveAdminCredentials(context, server, dbName, scriptPath);
    if (admin) {
      if (platform === 'postgresql') {
        await this.runPostgresSetup(server, admin, pgSteps, scriptPath, emitter);
      } else {
        await this.runSetupScript(server, admin, setupScript, scriptPath, emitter);
      }
    } else if (context.Yes) {
      throw new InstallerError(
        'database',
        'DB_NOT_SET_UP',
        `Database "${dbName}" is not set up: ${before.Detail}.`,
        `Set MJ_INSTALL_DB_ADMIN_USER and MJ_INSTALL_DB_ADMIN_PASSWORD to ${labels.AdminRequirement} and the installer will set it up, or run ${scriptPath} as ${labels.AdminArticle}. Then run the install again.`
      );
    } else {
      await this.promptForScriptExecution(emitter, scriptPath, labels);
    }

    // Step 5: Confirm both logins now work.
    const after = await this.checkProvisioned(server, config);
    if (after.Status === 'ready') {
      emitter.Emit('log', {
        Type: 'log',
        Level: 'info',
        Message: `Database "${dbName}" is set up; the CodeGen and API logins both sign in.`,
      });
      return { ScriptsGenerated: scriptsGenerated, ValidationPassed: true, SetupScriptExecuted: admin !== null };
    }

    if (after.Status === 'unknown') {
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'database',
        Message: `Could not confirm the database setup: ${after.Detail}. Continuing.`,
      });
      return { ScriptsGenerated: scriptsGenerated, ValidationPassed: false, SetupScriptExecuted: admin !== null };
    }

    throw new InstallerError(
      'database',
      admin ? 'DB_SETUP_FAILED' : 'DB_NOT_SET_UP',
      `Database "${dbName}" is still not usable after setup: ${after.Detail}.`,
      `Check the output of ${scriptPath} (run it ${labels.ManualTool} as ${labels.AdminArticle}), then run the install again.`
    );
  }

  /**
   * Re-apply least-privilege SQL Server runtime grants for the API login after
   * `mj migrate` finishes, remove broad roles (`db_datareader`, `db_datawriter`)
   * that the v5.46 baseline migration adds back to `MJ_Connect`, and verify
   * actual role membership from `sys.database_role_members`.
   *
   * Uses `DatabaseAdminUser`/`DatabaseAdminPassword` when configured, otherwise
   * `CodeGenUser`/`CodeGenPassword` (which holds `db_owner`). Safe to call on
   * PostgreSQL or when `APIUser` is `sa` (returns immediately without executing SQL).
   *
   * @throws {InstallerError} `DB_SETUP_FAILED` if reconciliation leaves the API
   *   login missing a required `cdp_*` role or still holding a disallowed broad role.
   */
  async ReconcilePostMigrateApiGrants(context: DatabaseProvisionContext): Promise<PostMigrateGrantResult> {
    const { Config: config, Emitter: emitter } = context;
    const platform: DatabasePlatform = config.DatabasePlatform ?? 'sqlserver';
    const apiUser = config.APIUser ?? 'MJ_Connect';

    if (platform !== 'sqlserver' || this.isBuiltInSysadmin(apiUser)) {
      return {
        Reconciled: false,
        VerifiedRoles: [],
        MissingRuntimeRoles: [],
        UnexpectedBroadRoles: [],
        Warnings: [],
      };
    }

    const envValues = await this.readEnvDbTarget(context.Dir);
    const host = envValues?.host ?? config.DatabaseHost ?? 'localhost';
    const port = envValues?.port ?? config.DatabasePort ?? PLATFORM_LABELS.sqlserver.DefaultPort;
    const dbName = config.DatabaseName ?? 'MemberJunction';
    const trustCert = config.DatabaseTrustCert ?? false;

    const privUser = config.DatabaseAdminUser ?? config.CodeGenUser ?? 'MJ_CodeGen';
    const privPassword = config.DatabaseAdminUser
      ? (config.DatabaseAdminPassword ?? '')
      : (config.CodeGenPassword ?? '');

    const target: SqlLoginTarget = {
      Host: host,
      Port: port,
      Database: dbName,
      User: privUser,
      Password: privPassword,
      TrustServerCertificate: trustCert,
    };

    const script = this.GeneratePostMigrateApiGrantsScript(config);
    emitter.Emit('step:progress', {
      Type: 'step:progress',
      Phase: 'migrate',
      Message: `Reconciling least-privilege runtime grants for API login "${apiUser}"...`,
    });

    try {
      await this.sqlAdapter.ExecuteBatches(
        target,
        SplitSqlBatches(script),
        (message) => emitter.Emit('log', { Type: 'log', Level: 'verbose', Message: `    ${message}` })
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const warning =
        `Could not reconcile post-migrate least-privilege grants for API login "${apiUser}" as "${privUser}": ${detail}. ` +
        `Re-run mj-db-setup.sql as a SQL administrator so "${apiUser}" holds only cdp_UI/cdp_Developer/cdp_Integration ` +
        `plus explicit runtime grants and is removed from db_datareader/db_datawriter.`;
      emitter.Emit('warn', { Type: 'warn', Phase: 'migrate', Message: warning });
      return {
        Reconciled: false,
        VerifiedRoles: [],
        MissingRuntimeRoles: [],
        UnexpectedBroadRoles: [],
        Warnings: [warning],
      };
    }

    const roles = await this.sqlAdapter.QueryRoleMemberships(target, apiUser);
    const normalized = new Set(roles.map((r) => r.toLowerCase()));
    const missingRuntimeRoles = SQL_SERVER_MJ_RUNTIME_ROLES.filter((role) => !normalized.has(role.toLowerCase()));
    const unexpectedBroadRoles = SQL_SERVER_DISALLOWED_API_ROLES.filter((role) => normalized.has(role.toLowerCase()));

    if (missingRuntimeRoles.length > 0 || unexpectedBroadRoles.length > 0) {
      const issues: string[] = [];
      if (missingRuntimeRoles.length > 0) {
        issues.push(`missing runtime roles: ${missingRuntimeRoles.join(', ')}`);
      }
      if (unexpectedBroadRoles.length > 0) {
        issues.push(`still member of disallowed roles: ${unexpectedBroadRoles.join(', ')}`);
      }
      throw new InstallerError(
        'migrate',
        'DB_SETUP_FAILED',
        `Post-migrate role verification failed for API login "${apiUser}" (${issues.join('; ')}). Actual roles: ${roles.join(', ') || '(none)'}.`,
        `Re-run mj-db-setup.sql as a SQL administrator against "${dbName}" and re-verify with mj-db-validate.sql.`
      );
    }

    emitter.Emit('log', {
      Type: 'log',
      Level: 'info',
      Message: `Verified post-migrate runtime roles for API login "${apiUser}": ${roles.join(', ') || '(none)'}.`,
    });

    return {
      Reconciled: true,
      VerifiedRoles: roles,
      MissingRuntimeRoles: [],
      UnexpectedBroadRoles: [],
      Warnings: [],
    };
  }

  /**
   * Generate the idempotent post-migrate SQL Server script that ensures the
   * runtime roles exist, assigns them to the API login, removes
   * `db_datareader`/`db_datawriter` (which the v5.46 baseline migration adds to
   * `MJ_Connect`), grants `VIEW DEFINITION ON SCHEMA::[__mj]`, and applies
   * explicit `OBJECT_ID`-guarded grants for UEP, System-only objects,
   * shipped base-table queries, and runtime `ExecuteSQL` base tables.
   */
  GeneratePostMigrateApiGrantsScript(config: PartialInstallConfig): string {
    const dbName = config.DatabaseName ?? 'MemberJunction';
    const apiUser = config.APIUser ?? 'MJ_Connect';

    return `-- MemberJunction Post-Migrate API Grant Reconciliation
-- Ensures ${EscapeSqlString(apiUser)} holds only least-privilege runtime grants after \`mj migrate\`.

USE ${QuoteSqlIdentifier(dbName)};
GO

${SQL_SERVER_MJ_RUNTIME_ROLES.map((role) => this.ensureDatabaseRoleBlock(role)).join('\n\n')}

${SQL_SERVER_MJ_RUNTIME_ROLES.map((role) => this.roleGrantBlock(apiUser, role)).join('\n\n')}

${this.dropBroadRoleBlock(apiUser, 'db_datareader')}

${this.dropBroadRoleBlock(apiUser, 'db_datawriter')}

${this.grantViewDefinitionBlock(apiUser)}

${this.grantRuntimeSystemObjectsBlock(apiUser)}

${this.grantIntegrationTargetTablesBlock(apiUser)}
`;
  }

  // ---------------------------------------------------------------------------
  // Setup check and execution
  // ---------------------------------------------------------------------------

  /**
   * Sign in once with the platform's adapter. SQL Server results are passed
   * through unchanged; PostgreSQL results are mapped to the same shape.
   */
  private async tryLogin(server: ServerTarget, database: string, user: string, password: string): Promise<SqlLoginResult> {
    if (server.Platform === 'postgresql') {
      const result = await this.pgAdapter.TryLogin({ Host: server.Host, Port: server.Port, Database: database, User: user, Password: password });
      return { Ok: result.Ok, LoginRejected: result.LoginRejected, ErrorMessage: result.ErrorMessage };
    }
    return this.sqlAdapter.TryLogin({
      Host: server.Host,
      Port: server.Port,
      TrustServerCertificate: server.TrustServerCertificate,
      Database: database,
      User: user,
      Password: password,
    });
  }

  /**
   * Sign in to the target database as the CodeGen login and then the API login.
   * A login the server refuses means setup has not run; any other failure means
   * the check could not tell.
   */
  private async checkProvisioned(server: ServerTarget, config: PartialInstallConfig): Promise<ProvisionCheck> {
    const database = config.DatabaseName ?? 'MemberJunction';
    const logins = [
      { Role: 'CodeGen', User: config.CodeGenUser ?? 'MJ_CodeGen', Password: config.CodeGenPassword ?? '' },
      { Role: 'API', User: config.APIUser ?? 'MJ_Connect', Password: config.APIPassword ?? '' },
    ];

    for (const login of logins) {
      const result = await this.tryLogin(server, database, login.User, login.Password);
      if (result.Ok) continue;
      const detail = `the ${login.Role} login "${login.User}" cannot sign in to "${database}" (${result.ErrorMessage ?? 'no detail'})`;
      return result.LoginRejected ? { Status: 'not-set-up', Detail: detail } : { Status: 'unknown', Detail: detail };
    }
    return { Status: 'ready' };
  }

  /**
   * Find an administrator login to run the setup script with: from config or
   * `MJ_INSTALL_DB_ADMIN_*` first; otherwise, interactively, by asking. The login
   * is checked against the server's maintenance database (`master` / `postgres`)
   * before it is used. Returns `null` when the user chooses to run the script
   * themselves, or when nothing is configured in non-interactive mode.
   */
  private async resolveAdminCredentials(
    context: DatabaseProvisionContext,
    server: ServerTarget,
    dbName: string,
    scriptPath: string
  ): Promise<AdminCredentials | null> {
    const { Config: config, Emitter: emitter } = context;
    const labels = PLATFORM_LABELS[server.Platform];

    const adminUser = config.DatabaseAdminUser
      ?? (server.Platform === 'sqlserver' && config.CodeGenUser && this.isBuiltInSysadmin(config.CodeGenUser)
        ? config.CodeGenUser
        : undefined);
    const adminPassword = config.DatabaseAdminPassword
      ?? (adminUser && config.CodeGenUser && adminUser === config.CodeGenUser
        ? config.CodeGenPassword
        : undefined);

    if (adminUser && adminPassword !== undefined) {
      const configured = { User: adminUser, Password: adminPassword };
      const result = await this.tryLogin(server, labels.MaintenanceDatabase, configured.User, configured.Password);
      if (result.Ok) return configured;
      throw new InstallerError(
        'database',
        'DB_ADMIN_LOGIN_FAILED',
        `The administrator login "${configured.User}" could not sign in: ${result.ErrorMessage ?? 'no detail'}.`,
        `Check DatabaseAdminUser / DatabaseAdminPassword (or MJ_INSTALL_DB_ADMIN_USER / MJ_INSTALL_DB_ADMIN_PASSWORD), or run ${scriptPath} as ${labels.AdminArticle}.`
      );
    }

    if (context.Yes) return null;

    const method = await this.prompt(emitter, {
      PromptId: 'db-setup-method',
      PromptType: 'select',
      Message: `Database "${dbName}" is not set up yet. How should it be set up?`,
      Choices: [
        { Label: `Set it up now (you will be asked for ${labels.AdminExample})`, Value: 'auto' },
        { Label: `I'll run ${path.basename(scriptPath)} myself`, Value: 'manual' },
      ],
      Default: 'auto',
    });
    if (method !== 'auto') return null;

    for (let attempt = 1; attempt <= ADMIN_LOGIN_ATTEMPTS; attempt++) {
      const user = await this.prompt(emitter, {
        PromptId: 'db-admin-user',
        PromptType: 'input',
        Message: labels.AdminPrompt,
        Default: config.DatabaseAdminUser ?? labels.DefaultAdminUser,
      });
      const password = await this.prompt(emitter, {
        PromptId: 'db-admin-password',
        PromptType: 'password',
        Message: `Password for ${user}:`,
      });
      const result = await this.tryLogin(server, labels.MaintenanceDatabase, user, password);
      if (result.Ok) return { User: user, Password: password };
      emitter.Emit('warn', {
        Type: 'warn',
        Phase: 'database',
        Message: `"${user}" could not sign in: ${result.ErrorMessage ?? 'no detail'}`,
      });
    }

    throw new InstallerError(
      'database',
      'DB_ADMIN_LOGIN_FAILED',
      `No administrator login could sign in after ${ADMIN_LOGIN_ATTEMPTS} attempts.`,
      `Run ${scriptPath} as ${labels.AdminArticle}, then run the install again.`
    );
  }

  /** Run the SQL Server setup script batch by batch as the administrator login. */
  private async runSetupScript(
    server: ServerTarget,
    admin: AdminCredentials,
    setupScript: string,
    scriptPath: string,
    emitter: InstallerEventEmitter
  ): Promise<void> {
    emitter.Emit('log', {
      Type: 'log',
      Level: 'info',
      Message: `Setting up the database as "${admin.User}" (running ${path.basename(scriptPath)})...`,
    });

    try {
      await this.sqlAdapter.ExecuteBatches(
        {
          Host: server.Host,
          Port: server.Port,
          TrustServerCertificate: server.TrustServerCertificate,
          Database: 'master',
          User: admin.User,
          Password: admin.Password,
        },
        SplitSqlBatches(setupScript),
        (message) => emitter.Emit('log', { Type: 'log', Level: 'verbose', Message: `    ${message}` })
      );
    } catch (err) {
      const where = err instanceof SqlBatchError ? ` (batch ${err.BatchNumber})` : '';
      throw new InstallerError(
        'database',
        'DB_SETUP_FAILED',
        `${path.basename(scriptPath)} failed${where}: ${err instanceof Error ? err.message : String(err)}`,
        `Make sure "${admin.User}" can create databases and logins, or run ${scriptPath} yourself as a SQL administrator. Then run the install again.`
      );
    }
  }

  /**
   * Run the PostgreSQL setup as the administrator login: the same ordered
   * statements written to `mj-db-setup.sql`, each sent on its own (never a
   * split script), in the maintenance database first and then in the MJ database.
   */
  private async runPostgresSetup(
    server: ServerTarget,
    admin: AdminCredentials,
    steps: PgSetupStep[],
    scriptPath: string,
    emitter: InstallerEventEmitter
  ): Promise<void> {
    emitter.Emit('log', {
      Type: 'log',
      Level: 'info',
      Message: `Setting up the database as "${admin.User}" (running the statements in ${path.basename(scriptPath)})...`,
    });

    try {
      await this.pgAdapter.ExecuteSteps(
        { Host: server.Host, Port: server.Port, User: admin.User, Password: admin.Password },
        steps,
        (message) => emitter.Emit('log', { Type: 'log', Level: 'verbose', Message: `    ${message}` })
      );
    } catch (err) {
      const where = err instanceof PgStepError ? ` (step ${err.StepNumber}: ${err.StepDescription})` : '';
      throw new InstallerError(
        'database',
        'DB_SETUP_FAILED',
        `${path.basename(scriptPath)} failed${where}: ${err instanceof Error ? err.message : String(err)}`,
        `Make sure "${admin.User}" is a PostgreSQL superuser (or can create databases and roles), or run ${scriptPath} yourself with psql as a PostgreSQL superuser. Then run the install again.`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // SQL script generation
  // ---------------------------------------------------------------------------

  /**
   * Returns true when `userName` is a SQL Server built-in sysadmin principal that
   * cannot be the target of `CREATE LOGIN` / `CREATE USER` / role-grant statements.
   *
   * The only such principal we expect to see at this layer is `sa` — but case-
   * insensitive because SQL Server itself treats logins as case-insensitive by
   * default. Without this guard, an install that configures `sa` as the CodeGen
   * or API user (a common pattern in dev / Docker / single-user setups) produces
   * `Msg 15405, Cannot use the special principal 'sa'` errors throughout setup.
   * The database itself still gets created (step 1 succeeds before any sa-specific
   * statement runs), but the visible errors are confusing and the script reports
   * partial failure.
   */
  private isBuiltInSysadmin(userName: string): boolean {
    return userName.trim().toLowerCase() === 'sa';
  }

  /** SQL for the server-level CREATE LOGIN block, or a skip-comment for `sa`. */
  private loginBlock(user: string, password: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping CREATE LOGIN [${user}] — sa is a built-in sysadmin and already exists in every SQL Server instance.
PRINT 'Skipped CREATE LOGIN: ${EscapeSqlString(user)} (built-in sysadmin)';
GO`;
    }
    return `IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = '${EscapeSqlString(user)}')
BEGIN
    CREATE LOGIN ${QuoteSqlIdentifier(user)} WITH PASSWORD = N'${EscapeSqlString(password)}';
    PRINT 'Created login: ${EscapeSqlString(user)}';
END
GO`;
  }

  /** SQL for the database-level CREATE USER block, or a skip-comment for `sa`. */
  private userBlock(user: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping CREATE USER [${user}] — SQL Server rejects \`CREATE USER FOR LOGIN [sa]\` with Msg 15405 (special principal).
-- sa already has implicit sysadmin permissions in every database; no user-mapping is required.
PRINT 'Skipped CREATE USER: ${EscapeSqlString(user)} (built-in sysadmin)';
GO`;
    }
    return `IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = '${EscapeSqlString(user)}')
BEGIN
    CREATE USER ${QuoteSqlIdentifier(user)} FOR LOGIN ${QuoteSqlIdentifier(user)};
    PRINT 'Created user: ${EscapeSqlString(user)}';
END
GO`;
  }

  /** SQL for an `ALTER ROLE <role> ADD MEMBER [user]` block, or a skip-comment for `sa`. */
  private roleGrantBlock(user: string, role: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping ALTER ROLE ${role} ADD MEMBER [${user}] — sa is sysadmin and has all permissions implicitly.
GO`;
    }
    return `IF NOT EXISTS (SELECT 1 FROM sys.database_role_members rm
    JOIN sys.database_principals rp ON rm.role_principal_id = rp.principal_id
    JOIN sys.database_principals mp ON rm.member_principal_id = mp.principal_id
    WHERE rp.name = '${role}' AND mp.name = '${EscapeSqlString(user)}')
BEGIN
    ALTER ROLE ${role} ADD MEMBER ${QuoteSqlIdentifier(user)};
    PRINT 'Granted ${role} to ${EscapeSqlString(user)}';
END
GO`;
  }

  /**
   * SQL granting `VIEW DEFINITION ON SCHEMA::[__mj]` to the API runtime login so
   * `VerifyRLSEnforcementRuntimeHealth` can inspect `sys.security_policies` and
   * `sys.sql_modules` without `db_owner` privileges, or a skip-comment for `sa`.
   */
  private grantViewDefinitionBlock(user: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping GRANT VIEW DEFINITION ON SCHEMA::[__mj] TO [${user}] — sa is sysadmin (WARNING: sa/dbo bypasses RLS).
GO`;
    }
    return `GRANT VIEW DEFINITION ON SCHEMA::[__mj] TO ${QuoteSqlIdentifier(user)};
GO`;
  }

  /**
   * SQL creating an idempotent database role (`mj_rls_bypass` or a runtime `cdp_*` role)
   * before users join it.
   */
  private ensureDatabaseRoleBlock(role: string): string {
    return `IF DATABASE_PRINCIPAL_ID(N'${EscapeSqlString(role)}') IS NULL
BEGIN
    CREATE ROLE ${QuoteSqlIdentifier(role)};
    PRINT 'Created role: ${EscapeSqlString(role)}';
END
GO`;
  }

  /**
   * SQL removing a broad fixed role (`db_datareader` / `db_datawriter`) from the
   * API runtime login if present (for example after the v5.46 baseline migration
   * adds `MJ_Connect` to both roles), or a skip-comment for `sa`.
   */
  private dropBroadRoleBlock(user: string, role: 'db_datareader' | 'db_datawriter'): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping removal of ${role} from [${user}] — sa is sysadmin and has all permissions implicitly.
GO`;
    }
    return `IF IS_ROLEMEMBER(N'${role}', N'${EscapeSqlString(user)}') = 1
BEGIN
    ALTER ROLE [${role}] DROP MEMBER ${QuoteSqlIdentifier(user)};
    PRINT 'Removed ${role} from ${EscapeSqlString(user)}';
END
GO`;
  }

  /**
   * Explicit `OBJECT_ID`-guarded grants on internal RLS substrate, System-only
   * runtime objects, base tables read directly by shipped saved queries
   * (`metadata/queries/SQL/*.sql`), and base tables accessed by shipped runtime
   * `ExecuteSQL` paths. Safe both before and after `mj migrate`.
   *
   * Note: SQL Server Row-Level Security policies attach directly to base tables,
   * so explicit grants directly to the API login preserve per-request RLS
   * isolation while allowing a `cdp_*`-only API login (without `db_datareader`
   * or `db_datawriter`) to execute shipped queries and runtime paths.
   */
  private grantRuntimeSystemObjectsBlock(user: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping explicit System-only / UEP / shipped-query / runtime ExecuteSQL object grants for [${user}] — sa is sysadmin.
GO`;
    }
    const qUser = QuoteSqlIdentifier(user);
    const viewOrTableSelects = [
      'UserEffectivePrincipal',
      'vwNotetakerRecordingShards',
      'vwUserConnectedAccountTokens',
      'vwCommunicationSubscriptions',
      'vwRecordAccessGrants',
    ];
    const execProcs = [
      'spRefreshUserEffectivePrincipals',
      'spCreateNotetakerRecordingShard',
      'spUpdateNotetakerRecordingShard',
      'spDeleteNotetakerRecordingShard',
      'spCreateUserConnectedAccountToken',
      'spUpdateUserConnectedAccountToken',
      'spDeleteUserConnectedAccountToken',
      'spCreateCommunicationSubscription',
      'spUpdateCommunicationSubscription',
      'spDeleteCommunicationSubscription',
      'spCreateRecordAccessGrant',
      'spUpdateRecordAccessGrant',
      'spDeleteRecordAccessGrant',
    ];
    const tableSelectLines = viewOrTableSelects.map(
      (obj) =>
        `IF OBJECT_ID(N'[__mj].[${EscapeSqlString(obj)}]') IS NOT NULL GRANT SELECT ON [__mj].${QuoteSqlIdentifier(obj)} TO ${qUser};`
    );
    const shippedQueryTableLines = SQL_SERVER_SHIPPED_QUERY_BASE_TABLES.map(
      (table) =>
        `IF OBJECT_ID(N'[__mj].[${EscapeSqlString(table)}]', N'U') IS NOT NULL GRANT SELECT ON [__mj].${QuoteSqlIdentifier(table)} TO ${qUser};`
    );
    const runtimeBaseTableLines = SQL_SERVER_RUNTIME_BASE_TABLE_GRANTS.map(
      (grant) =>
        `IF OBJECT_ID(N'[__mj].[${EscapeSqlString(grant.Table)}]', N'U') IS NOT NULL GRANT ${grant.Permissions.join(', ')} ON [__mj].${QuoteSqlIdentifier(grant.Table)} TO ${qUser};`
    );
    const fnLines = [
      `IF OBJECT_ID(N'[__mj].[fn_mj_rls_user_effective_principals]', N'TF') IS NOT NULL GRANT SELECT ON [__mj].[fn_mj_rls_user_effective_principals] TO ${qUser};`,
    ];
    const procLines = execProcs.map(
      (proc) =>
        `IF OBJECT_ID(N'[__mj].[${EscapeSqlString(proc)}]', N'P') IS NOT NULL GRANT EXECUTE ON [__mj].${QuoteSqlIdentifier(proc)} TO ${qUser};`
    );
    return [
      '-- Explicit grants for UEP / System-only server objects, shipped base-table queries, and runtime ExecuteSQL base tables (safe pre- and post-migrate)',
      '-- Note: re-run this block after `mj migrate` on a fresh database (automatic during MJ Installer runs)',
      '-- so newly created objects receive explicit minimal grants.',
      ...tableSelectLines,
      ...shippedQueryTableLines,
      ...runtimeBaseTableLines,
      ...fnLines,
      ...procLines,
      'GO',
    ].join('\n');
  }

  /**
   * Backfill minimal `SELECT, UPDATE, DELETE` on existing integration-owned target
   * tables (identified by the standard `__mj_integration_SyncStatus` and
   * `__mj_integration_LastSyncedAt` columns) to `[cdp_Integration]`.
   *
   * Grants go to `[cdp_Integration]` rather than the API login directly so they
   * match the inline grants emitted by `@memberjunction/integration-schema-builder`
   * for newly created/evolved tables and work for any `cdp_*`-only login running
   * `IntegrationEngine.touchLastReconciledAt` (`UPDATE`) or
   * `ClearRekeyedObjectData` (`DELETE`) without `db_datawriter`.
   */
  private grantIntegrationTargetTablesBlock(user: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `-- Skipping integration target table backfill grants for [${user}] — sa is sysadmin.
GO`;
    }
    return `-- Backfill minimal SELECT, UPDATE, DELETE on existing integration-owned tables to [cdp_Integration]
-- (tables carrying __mj_integration_SyncStatus and __mj_integration_LastSyncedAt; never touches core MJ tables)
IF DATABASE_PRINCIPAL_ID(N'cdp_Integration') IS NOT NULL
BEGIN
    DECLARE @intGrantSql NVARCHAR(MAX);
    SELECT @intGrantSql = (
        SELECT N'GRANT SELECT, UPDATE, DELETE ON '
            + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name)
            + N' TO [cdp_Integration];' + CHAR(10)
        FROM sys.tables t
        INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE EXISTS (
            SELECT 1 FROM sys.columns c
            WHERE c.object_id = t.object_id AND c.name = N'__mj_integration_SyncStatus'
        )
        AND EXISTS (
            SELECT 1 FROM sys.columns c
            WHERE c.object_id = t.object_id AND c.name = N'__mj_integration_LastSyncedAt'
        )
        ORDER BY s.name, t.name
        FOR XML PATH(''), TYPE
    ).value('.', 'NVARCHAR(MAX)');
    IF @intGrantSql IS NOT NULL AND LEN(@intGrantSql) > 0
        EXEC sys.sp_executesql @intGrantSql;
END
GO`;
  }

  /**
   * SQL asserting that `user` exists in the database, or a self-reporting
   * pass-comment for a built-in sysadmin.
   *
   * `sa` maps to `dbo` and never appears in `sys.database_principals`, so the
   * plain existence check reports `[FAIL] User sa NOT found` on a perfectly
   * correct setup. The setup emitter already skips sa-specific DDL for the same
   * reason (Msg 15405); validation has to agree with it.
   */
  private validateUserBlock(user: string): string {
    if (this.isBuiltInSysadmin(user)) {
      return `PRINT '[PASS] User ${EscapeSqlString(user)} is a built-in sysadmin (maps to dbo; no database principal expected)';`;
    }
    return `IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = '${EscapeSqlString(user)}')
    PRINT '[PASS] User ${EscapeSqlString(user)} exists';
ELSE
    PRINT '[FAIL] User ${EscapeSqlString(user)} NOT found';`;
  }

  private generateSetupScript(config: PartialInstallConfig): string {
    const dbName = config.DatabaseName ?? 'MemberJunction';
    const codeGenUser = config.CodeGenUser ?? 'MJ_CodeGen';
    const codeGenPassword = config.CodeGenPassword ?? 'CHANGE_ME';
    const apiUser = config.APIUser ?? 'MJ_Connect';
    const apiPassword = config.APIPassword ?? 'CHANGE_ME';

    return `-- MemberJunction Database Setup Script
-- Generated by MJ Installer
-- This script is idempotent (safe to run multiple times)
--
-- Run this script as a sysadmin against your SQL Server instance.
-- It creates the database, logins, users, and role grants.
--
-- Intended grant model (for manual login provisioning):
--   - CodeGen login (${EscapeSqlString(codeGenUser)}): db_owner + mj_rls_bypass (migrations, CodeGen, sync push).
--   - API login (${EscapeSqlString(apiUser)}): MJ runtime roles (cdp_UI, cdp_Developer, cdp_Integration),
--     VIEW DEFINITION ON SCHEMA::[__mj] (startup RLS health checks), and the explicit
--     UEP / System-only / shipped-query / runtime ExecuteSQL base-table grants below. Do NOT grant db_datareader,
--     db_datawriter, database-wide EXECUTE, db_owner, or mj_rls_bypass to the API login.
--   - Post-migrate note: the v5.46 baseline migration adds MJ_Connect to db_datareader and
--     db_datawriter during \`mj migrate\`. Re-run this script after \`mj migrate\` when provisioning
--     manually (MJ Installer reconciles and verifies these roles automatically after migrating).

--============================================================================
-- 1. Create database (if not exists)
--============================================================================
IF NOT EXISTS (SELECT 1 FROM sys.databases WHERE name = '${EscapeSqlString(dbName)}')
BEGIN
    CREATE DATABASE ${QuoteSqlIdentifier(dbName)};
    PRINT 'Created database: ${EscapeSqlString(dbName)}';
END
ELSE
    PRINT 'Database already exists: ${EscapeSqlString(dbName)}';
GO

USE ${QuoteSqlIdentifier(dbName)};
GO

--============================================================================
-- 2. Create __mj schema (if not exists)
--============================================================================
IF NOT EXISTS (SELECT 1 FROM sys.schemas WHERE name = '__mj')
BEGIN
    EXEC('CREATE SCHEMA [__mj]');
    PRINT 'Created schema: __mj';
END
GO

--============================================================================
-- 3. Create logins (server-level)
--============================================================================
USE [master];
GO

${this.loginBlock(codeGenUser, codeGenPassword)}

${this.loginBlock(apiUser, apiPassword)}

--============================================================================
-- 4. Create database users
--============================================================================
USE ${QuoteSqlIdentifier(dbName)};
GO

${this.userBlock(codeGenUser)}

${this.userBlock(apiUser)}

--============================================================================
-- 5. Create roles & grant least-privilege RLS-safe permissions
--============================================================================
-- Ensure RLS bypass & runtime entity roles exist (safe both pre- and post-migrate)
${this.ensureDatabaseRoleBlock('mj_rls_bypass')}

${SQL_SERVER_MJ_RUNTIME_ROLES.map((role) => this.ensureDatabaseRoleBlock(role)).join('\n\n')}

-- CodeGen needs db_owner + mj_rls_bypass for schema modifications, migrations, and sync push
-- Note: SQL Server forbids adding built-in dbo (sa) to mj_rls_bypass; use a dedicated bypass login when RLS is active.
${this.roleGrantBlock(codeGenUser, 'db_owner')}

${this.roleGrantBlock(codeGenUser, 'mj_rls_bypass')}

-- API user MUST NEVER receive db_owner or mj_rls_bypass (so native sp_rls_* predicates enforce per-request isolation).
-- Grants MJ runtime roles (cdp_UI, cdp_Developer, cdp_Integration) instead of table-level db_datareader/db_datawriter
-- or database-wide EXECUTE, removes db_datareader/db_datawriter if added (e.g. by the v5.46 baseline for MJ_Connect),
-- and applies VIEW DEFINITION ON SCHEMA::[__mj] (for startup RLS health checks) plus explicit UEP / System-only /
-- shipped-query / runtime ExecuteSQL base-table grants.
${SQL_SERVER_MJ_RUNTIME_ROLES.map((role) => this.roleGrantBlock(apiUser, role)).join('\n\n')}

${this.dropBroadRoleBlock(apiUser, 'db_datareader')}

${this.dropBroadRoleBlock(apiUser, 'db_datawriter')}

${this.grantViewDefinitionBlock(apiUser)}

${this.grantRuntimeSystemObjectsBlock(apiUser)}

${this.grantIntegrationTargetTablesBlock(apiUser)}

PRINT '';
PRINT '=== MemberJunction database setup complete ===';
PRINT 'Database: ${EscapeSqlString(dbName)}';
PRINT 'CodeGen user: ${EscapeSqlString(codeGenUser)}';
PRINT 'API user: ${EscapeSqlString(apiUser)}';
`;
  }

  private generateValidateScript(config: PartialInstallConfig): string {
    const dbName = config.DatabaseName ?? 'MemberJunction';
    const codeGenUser = config.CodeGenUser ?? 'MJ_CodeGen';
    const apiUser = config.APIUser ?? 'MJ_Connect';

    return `-- MemberJunction Database Validation Script
-- Generated by MJ Installer
-- Run this to verify the database setup is correct.

USE ${QuoteSqlIdentifier(dbName)};
GO

PRINT 'Checking database: ${EscapeSqlString(dbName)}';
PRINT '';

-- Check __mj schema
IF EXISTS (SELECT 1 FROM sys.schemas WHERE name = '__mj')
    PRINT '[PASS] __mj schema exists';
ELSE
    PRINT '[FAIL] __mj schema NOT found';

-- Check users
${this.validateUserBlock(codeGenUser)}

${this.validateUserBlock(apiUser)}

-- Check RLS role & least-privilege API separation
${
  this.isBuiltInSysadmin(codeGenUser)
    ? `PRINT '[WARN] CodeGen user ${EscapeSqlString(codeGenUser)} maps to dbo/sysadmin; use a dedicated mj_rls_bypass login when native RLS is active.';`
    : `IF EXISTS (SELECT 1 FROM sys.database_role_members rm
    JOIN sys.database_principals rp ON rm.role_principal_id = rp.principal_id
    JOIN sys.database_principals mp ON rm.member_principal_id = mp.principal_id
    WHERE rp.name = 'mj_rls_bypass' AND mp.name = '${EscapeSqlString(codeGenUser)}')
    PRINT '[PASS] CodeGen user ${EscapeSqlString(codeGenUser)} is a member of mj_rls_bypass';
ELSE
    PRINT '[FAIL] CodeGen user ${EscapeSqlString(codeGenUser)} is NOT in mj_rls_bypass';`
}

${
  this.isBuiltInSysadmin(apiUser)
    ? `PRINT '[WARN] API user ${EscapeSqlString(apiUser)} is built-in sysadmin (bypasses native DB RLS). Use a dedicated non-exempt login (e.g. MJ_Connect) in production.';`
    : `IF NOT EXISTS (SELECT 1 FROM sys.database_role_members rm
    JOIN sys.database_principals rp ON rm.role_principal_id = rp.principal_id
    JOIN sys.database_principals mp ON rm.member_principal_id = mp.principal_id
    WHERE rp.name IN ('db_owner', 'mj_rls_bypass') AND mp.name = '${EscapeSqlString(apiUser)}')
    PRINT '[PASS] API user ${EscapeSqlString(apiUser)} is neither db_owner nor mj_rls_bypass (RLS-safe)';
ELSE
    PRINT '[FAIL] API user ${EscapeSqlString(apiUser)} MUST NOT be in db_owner or mj_rls_bypass';

IF NOT EXISTS (SELECT 1 FROM sys.database_role_members rm
    JOIN sys.database_principals rp ON rm.role_principal_id = rp.principal_id
    JOIN sys.database_principals mp ON rm.member_principal_id = mp.principal_id
    WHERE rp.name IN ('db_datareader', 'db_datawriter') AND mp.name = '${EscapeSqlString(apiUser)}')
    PRINT '[PASS] API user ${EscapeSqlString(apiUser)} is neither db_datareader nor db_datawriter';
ELSE
    PRINT '[FAIL] API user ${EscapeSqlString(apiUser)} holds db_datareader or db_datawriter (re-run mj-db-setup.sql post-migrate)';

${SQL_SERVER_MJ_RUNTIME_ROLES.map(
  (role) => `IF EXISTS (SELECT 1 FROM sys.database_role_members rm
    JOIN sys.database_principals rp ON rm.role_principal_id = rp.principal_id
    JOIN sys.database_principals mp ON rm.member_principal_id = mp.principal_id
    WHERE rp.name = '${role}' AND mp.name = '${EscapeSqlString(apiUser)}')
    PRINT '[PASS] API user ${EscapeSqlString(apiUser)} is a member of ${role}';
ELSE
    PRINT '[FAIL] API user ${EscapeSqlString(apiUser)} is NOT in ${role}';`
).join('\n\n')}

IF EXISTS (
    SELECT 1 FROM sys.database_permissions p
    JOIN sys.schemas s ON p.major_id = s.schema_id AND p.class = 3
    JOIN sys.database_principals mp ON p.grantee_principal_id = mp.principal_id
    WHERE s.name = '__mj' AND p.permission_name = 'VIEW DEFINITION' AND mp.name = '${EscapeSqlString(apiUser)}'
)
    PRINT '[PASS] API user ${EscapeSqlString(apiUser)} holds VIEW DEFINITION ON SCHEMA::[__mj]';
ELSE
    PRINT '[FAIL] API user ${EscapeSqlString(apiUser)} lacks VIEW DEFINITION ON SCHEMA::[__mj]';`
}

PRINT '';
PRINT '=== Validation complete ===';
`;
  }

  // ---------------------------------------------------------------------------
  // Prompt helper
  // ---------------------------------------------------------------------------

  private async promptForScriptExecution(
    emitter: InstallerEventEmitter,
    scriptPath: string,
    labels: PlatformLabels
  ): Promise<void> {
    await this.prompt(emitter, {
      PromptId: 'run-db-script',
      PromptType: 'confirm',
      Message: `Please run "${scriptPath}" ${labels.ManualTool} as ${labels.AdminArticle}, then confirm to continue.`,
      Default: 'yes',
    });
  }

  /** Emit a prompt event and wait for the frontend's answer. */
  private prompt(
    emitter: InstallerEventEmitter,
    prompt: Omit<PromptEvent, 'Type' | 'Resolve'>
  ): Promise<string> {
    return new Promise<string>((resolve) => {
      emitter.Emit('prompt', { Type: 'prompt', ...prompt, Resolve: resolve });
    });
  }

  /**
   * Best-effort read of `<targetDir>/.env` to extract the database host/port.
   * Returns null when no `.env` exists or neither key is set, letting the
   * caller fall back to config / defaults. Errors are swallowed silently —
   * this is a diagnostic enhancement, not a hard requirement.
   *
   * Reads `PG_HOST` / `PG_PORT` first, then falls back to `DB_HOST` / `DB_PORT`
   * so a PostgreSQL install with PG-named env vars doesn't yield a stale
   * connectivity target. Matches codegen-lib's `DEFAULT_CODEGEN_CONFIG`
   * env-var precedence and {@link PreflightPhase.readEnvDbTarget}.
   *
   * Mirrors {@link PreflightPhase.readEnvDbTarget} — kept duplicated rather
   * than extracted because the two phases shouldn't be coupled through a
   * shared helper for a small piece of optional logic. Keep both copies in
   * sync when changing key precedence.
   */
  private async readEnvDbTarget(targetDir: string): Promise<{ host?: string; port?: number } | null> {
    const envPath = path.join(targetDir, '.env');
    try {
      if (!(await this.fileSystem.FileExists(envPath))) return null;
      const raw = await this.fileSystem.ReadText(envPath);
      if (typeof raw !== 'string' || raw.length === 0) return null;
      const host = this.parseDotenvValue(raw, 'PG_HOST') ?? this.parseDotenvValue(raw, 'DB_HOST');
      const portStr = this.parseDotenvValue(raw, 'PG_PORT') ?? this.parseDotenvValue(raw, 'DB_PORT');
      const port = portStr ? parseInt(portStr, 10) : undefined;

      if (host || (port !== undefined && Number.isFinite(port))) {
        return { host: host ?? undefined, port: Number.isFinite(port) ? port : undefined };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Minimal dotenv-style key extractor — handles `KEY=value`, `KEY='value'`,
   * `KEY="value"`, ignores `#` comments and blank lines.
   */
  private parseDotenvValue(content: string, key: string): string | undefined {
    const lines = content.split(/\r?\n/);
    const pattern = new RegExp(`^\\s*${key}\\s*=\\s*(.*?)\\s*$`);
    for (const line of lines) {
      if (line.trim().startsWith('#')) continue;
      const match = line.match(pattern);
      if (!match) continue;
      let value = match[1];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      return value || undefined;
    }
    return undefined;
  }
}
