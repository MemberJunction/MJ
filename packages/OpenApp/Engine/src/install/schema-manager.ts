/**
 * Database schema management for MJ Open Apps.
 *
 * Handles CREATE SCHEMA and DROP SCHEMA operations for app-specific
 * database schemas. Validates schema names against reserved names
 * and checks for collisions with existing schemas.
 *
 * Uses MJ's DatabaseProviderBase for all SQL execution, ensuring
 * consistent logging, connection pooling, and provider abstraction.
 */
import { DatabaseProviderBase, MarkInternalRLSSessionStampSkip } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';

/**
 * Schemas the DATABASE PLATFORM owns. MJ did not create these and cannot recreate what they
 * carry, which is precisely why an Open App may never claim one — with or without the
 * double-underscore override.
 *
 * Stored lowercase and matched lowercase: SQL Server compares identifiers case-insensitively
 * and PostgreSQL folds unquoted DDL to lowercase, so `DBO` and `INFORMATION_SCHEMA` name the
 * same physical schemas as their canonical spellings.
 *
 * **What makes this list load-bearing rather than tidy.** Every name here already exists in a
 * stock database, so an app declaring one is never *created* — `HandleSchemaCreation` finds it
 * present and ADOPTS it on the default path, no flag involved. `mj app remove` then hands the
 * adopted name to `DropAppSchema`, which drops it for real. So the danger is not "MJ refuses a
 * name it should allow", it is "MJ silently takes ownership of a schema it must never delete".
 *
 * The three groups, and why each exists in every database of its platform:
 * - `dbo` / `public` are the platforms' default schemas, and the direct analogue of each other.
 *   MJ's own generated PG migrations target `public` (`SET search_path TO __mj, public`) and the
 *   extensions they rely on (`pgcrypto`, `uuid-ossp`) install into it, so dropping it takes
 *   unqualified `gen_random_uuid()` with it.
 * - `sys` / `information_schema` are the catalogs.
 * - `db_owner` … `db_denydatawriter` are SQL Server's nine FIXED DATABASE ROLES. SQL Server
 *   creates one schema per fixed role in every database. They accept tables and they DROP
 *   cleanly (verified on SQL Server 2022), which is the whole hazard. The repo already treats
 *   them as system schemas: `MJCLI/src/baseline/introspector-mssql.ts` excludes this exact list.
 *
 * PostgreSQL's `pg_*` schemas are covered by {@link PG_RESERVED_PREFIX} instead of being listed,
 * because `pg_temp_N` / `pg_toast_temp_N` are created per session and cannot be enumerated ahead
 * of time.
 */
const PLATFORM_SCHEMAS = new Set([
  // SQL Server — default, catalogs, guest
  'dbo',
  'sys',
  'guest',
  // SQL Server — one schema per fixed database role, present in every database
  'db_owner',
  'db_accessadmin',
  'db_securityadmin',
  'db_ddladmin',
  'db_backupoperator',
  'db_datareader',
  'db_datawriter',
  'db_denydatareader',
  'db_denydatawriter',
  // PostgreSQL — default schema
  'public',
  // ANSI — present on both
  'information_schema'
]);

/**
 * PostgreSQL reserves the entire `pg_` prefix for system use, and creates `pg_temp_N` /
 * `pg_toast_temp_N` per backend session. A prefix rule covers the per-session names that an
 * enumerated list structurally cannot, and subsumes `pg_catalog` / `pg_toast`.
 */
const PG_RESERVED_PREFIX = 'pg_';

/**
 * Schemas MEMBERJUNCTION owns. Blocked by exact match regardless of the override.
 *
 * `__mj_udt` is here because MJ core creates it (migrations/v5/V202604292210) as the sandbox for
 * user-defined tables. It sits inside the `__mj_` app namespace opened up below, so without this
 * entry an app could adopt it and `mj app remove` would CASCADE-drop every user-defined table in
 * the database. That migration creates the literal `__mj_UDT` whatever the core schema is named,
 * so a configured core schema (see {@link ValidateSchemaNameOptions.CoreSchema}) reserves its own
 * name only — not a `<core>_UDT` sibling, which no migration creates.
 */
const MJ_SCHEMAS = new Set([
  '__mj',
  '__mj_udt'
]);

/**
 * Who owns `normalized`, or `undefined` if it is claimable. One decision in one place, so the
 * error message can name the real owner instead of asserting MJ owns `dbo`.
 */
function ReservedOwnerOf(normalized: string, coreSchema: string | undefined): 'the database platform' | 'MemberJunction' | undefined {
  if (PLATFORM_SCHEMAS.has(normalized) || normalized.startsWith(PG_RESERVED_PREFIX)) {
    return 'the database platform';
  }
  if (MJ_SCHEMAS.has(normalized) || (coreSchema !== undefined && normalized === coreSchema.toLowerCase())) {
    return 'MemberJunction';
  }
  return undefined;
}

/**
 * The namespace MJ Open Apps live in: `__mj_<AppName>` (`__mj_BizAppsCommon`,
 * `__mj_BizAppsForms`, …). It is the convention every first-party app ships and the manifest
 * schema already permits it (see `schemaNameRegex` in manifest-schema.ts, "May start with up
 * to two underscores"). Everything else under `__` stays reserved for MJ internals.
 */
export const MJ_APP_SCHEMA_PREFIX = '__mj_';

/**
 * Result of a schema operation.
 */
export interface SchemaOperationResult {
  /** Whether the operation succeeded */
  Success: boolean;
  /** Error message if the operation failed */
  ErrorMessage?: string;
  /**
   * Non-fatal: the operation succeeded but not in the intended shape (e.g. the schema was
   * created without the intended owner). Callers must surface it to the operator.
   */
  Warning?: string;
}

/**
 * Options for schema-name validation.
 */
export interface ValidateSchemaNameOptions {
  /**
   * Allow a `__`-prefixed schema name that is outside the `__mj_<AppName>` app namespace
   * (which needs no override). Exact-match reserved names (`__mj`, `__mj_UDT`, `dbo`, …)
   * remain blocked regardless of this flag. Dangerous; MJ-internal apps only.
   */
  allowDoubleUnderscore?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /**
   * The configured MJ core schema (`OrchestratorContext.MJCoreSchema`). When set, it is reserved
   * for MemberJunction alongside `__mj` — a deployment running core under another name would
   * otherwise let an app adopt that schema and `mj app remove` drop it. `undefined` reserves
   * only the built-in names.
   */
  CoreSchema?: string;
}

/**
 * Options for {@link CreateAppSchema}. `CoreSchema` is also the schema whose owner the new app
 * schema shares (SQL Server only — see {@link CreateAppSchema}); that lookup defaults to `__mj`.
 */
export type CreateAppSchemaOptions = ValidateSchemaNameOptions;

/**
 * Which of {@link ValidateSchemaName}'s rules refused a name. `Malformed` covers both the
 * empty/whitespace-only and the leading/trailing-whitespace branches — neither is a naming
 * *policy* decision, so MJ claims no ownership of the name: a caller must not describe it as
 * one MJ is protecting, only as one nothing can be addressed by.
 */
export type SchemaNameRule = 'Malformed' | 'ReservedByPlatform' | 'ReservedByMJ' | 'MJNamespace';

/**
 * Result of {@link ValidateSchemaName}. Carries which rule refused the name, and whether a
 * caller option would have permitted it, so a caller can name a remedy instead of just quoting
 * `ErrorMessage` back at the operator.
 */
export interface SchemaNameValidation extends SchemaOperationResult {
  /** Which rule refused the name. Absent when Success. */
  Rule?: SchemaNameRule;
  /**
   * The caller option that would have permitted this name, when one exists — it is offered by the
   * install, upgrade AND remove options alike. Absent means nothing unblocks it. Callers branch on
   * `OverriddenBy` first, then on `Rule` for the classes `OverriddenBy` cannot distinguish (see
   * `BuildSchemaDropRefusalMessage` in install-orchestrator.ts).
   */
  OverriddenBy?: 'AllowDoubleUnderscoreSchema';
}

/**
 * Validates that a schema name is one an Open App is allowed to claim.
 *
 * The rule, in one place: MemberJunction owns the `__` namespace. Names MJ itself uses are
 * reserved by exact match and are never available. `__mj_<AppName>` is the documented home
 * for MJ Open Apps. Any other `__` name is rejected unless the caller passes
 * `allowDoubleUnderscore`.
 *
 * @param schemaName - The schema name to validate
 * @param options - Optional overrides; see {@link ValidateSchemaNameOptions}
 * @returns Validation result, classified by {@link SchemaNameRule} on rejection
 */
export function ValidateSchemaName(
  schemaName: string,
  options: ValidateSchemaNameOptions = {}
): SchemaNameValidation {
  if (!schemaName || schemaName.trim().length === 0) {
    return {
      Success: false,
      ErrorMessage: 'Schema name is required and cannot be empty',
      Rule: 'Malformed'
    };
  }

  // Callers act on the raw `schemaName` — CreateAppSchema/DropAppSchema hand it straight to
  // Dialect.CanonicalSchemaName, which does not trim. Accepting a name that needs trimming would
  // validate one identifier and create a different one, so reject it instead of normalizing it.
  if (schemaName !== schemaName.trim()) {
    return {
      Success: false,
      ErrorMessage: `Schema name '${schemaName}' has leading or trailing whitespace`,
      Rule: 'Malformed'
    };
  }

  const normalized = schemaName.toLowerCase();

  const owner = ReservedOwnerOf(normalized, options.CoreSchema);
  if (owner) {
    return {
      Success: false,
      ErrorMessage: `Schema name '${schemaName}' is reserved by ${owner} and cannot be used by an Open App`,
      Rule: owner === 'the database platform' ? 'ReservedByPlatform' : 'ReservedByMJ'
    };
  }

  const isMJAppNamespace =
    normalized.startsWith(MJ_APP_SCHEMA_PREFIX) && normalized.length > MJ_APP_SCHEMA_PREFIX.length;

  if (!options.allowDoubleUnderscore && normalized.startsWith('__') && !isMJAppNamespace) {
    return {
      Success: false,
      ErrorMessage:
        `Schema name '${schemaName}' is not available: names starting with '__' are reserved for MemberJunction. ` +
        `MJ Open Apps use the '${MJ_APP_SCHEMA_PREFIX}<AppName>' convention; any other app should choose a name that does not start with '__'.`,
      Rule: 'MJNamespace',
      OverriddenBy: 'AllowDoubleUnderscoreSchema'
    };
  }

  return { Success: true };
}

/**
 * Checks whether a schema already exists in the database.
 *
 * @param schemaName - The schema name to check
 * @param provider - MJ database provider
 * @returns True if the schema exists
 */
export async function SchemaExists(
  schemaName: string,
  provider: DatabaseProviderBase
): Promise<boolean> {
  // information_schema.schemata is ANSI-standard and present on both SQL Server
  // and PostgreSQL, so schema existence needs no dialect branch (sys.schemas is
  // SQL-Server-only and errors on PG).
  const results = await provider.ExecuteSQL<Record<string, unknown>>(
    `SELECT 1 AS Exists_ FROM information_schema.schemata WHERE schema_name = '${EscapeSQLString(schemaName)}'`,
    undefined,
    { description: 'OpenApp schema existence check' },
    provider.CurrentUser
  );
  return results.length > 0;
}

/**
 * Creates a new database schema for an Open App.
 *
 * **SQL Server: the schema is created owned by the core schema's owner.** SQL Server's
 * ownership chaining skips the permission check on an object a view references only when both
 * have the same owner, and an object's owner is its schema's owner. A plain `CREATE SCHEMA`
 * makes the INSTALLING login the owner, so an app view reading `__mj.Task` breaks the chain and
 * the API login is asked for SELECT on `__mj.Task` itself (MJ#4756). Creating the schema
 * `AUTHORIZATION <core owner>` (usually `dbo`) keeps the chain intact, so granting the app view
 * is enough. If the installer may not assign that owner (or could not grant on the objects its
 * migrations create once it no longer owns them), the schema is still created (install
 * must not fail on it) and a {@link SchemaOperationResult.Warning} names the consequence and the
 * remedy.
 *
 * **PostgreSQL: the schema is also created owned by the core schema's owner**, for a different
 * reason. PostgreSQL has no ownership chaining through schemas (a view checks its base tables'
 * privileges as the VIEW's owner), but CodeGen runs as the core schema's owner and must own the
 * app schema to create and replace its generated views and functions; a schema owned by the
 * installing login fails CodeGen with "must be owner of schema" (#5640). When the installing login
 * may act as the owner role ({@link POSTGRESQL_CAN_ACT_AS_OWNER_SQL}; true for the owner itself and
 * for superusers) the schema is created `AUTHORIZATION <owner>`; otherwise it is created
 * plain and a {@link SchemaOperationResult.Warning} names the `ALTER SCHEMA … OWNER TO` /
 * `REASSIGN OWNED` remedy. Ownership of the objects the app's migrations create is unchanged.
 *
 * @param schemaName - The schema name to create
 * @param provider - MJ database provider
 * @param options - Validation overrides and the core schema; see {@link CreateAppSchemaOptions}
 * @returns Operation result; `Warning` set when the core schema's owner could not be assigned
 */
export async function CreateAppSchema(
  schemaName: string,
  provider: DatabaseProviderBase,
  options: CreateAppSchemaOptions = {}
): Promise<SchemaOperationResult> {
  const validation = ValidateSchemaName(schemaName, options);
  if (!validation.Success) {
    return validation;
  }

  // Create the schema under its platform-canonical name (PG folds unquoted DDL to lowercase),
  // so this is the SAME physical schema the app's (typically unquoted) migration DDL will
  // target — a mixed-case name can't split into a quoted-mixed + folded-lowercase pair.
  const canonical = provider.Dialect.CanonicalSchemaName(schemaName);

  const exists = await SchemaExists(canonical, provider);
  if (exists) {
    return {
      Success: false,
      ErrorMessage: `Schema '${schemaName}' already exists`
    };
  }

  const quotedSchema = provider.Dialect.QuoteIdentifier(canonical);
  try {
    const coreSchema = options.CoreSchema ?? '__mj';
    const createSchemaOpts = MarkInternalRLSSessionStampSkip({ description: `OpenApp CREATE SCHEMA ${canonical}` }, 'ddl-or-non-tx');
    if (provider.Dialect.PlatformKey === 'postgresql') {
      return await CreatePostgreSQLAppSchema(schemaName, quotedSchema, coreSchema, provider, createSchemaOpts);
    }
    if (provider.Dialect.PlatformKey !== 'sqlserver') {
      await provider.ExecuteSQL(`CREATE SCHEMA ${quotedSchema}`, undefined, createSchemaOpts, provider.CurrentUser);
      return { Success: true };
    }

    const owner = await ResolveCoreSchemaOwner(coreSchema, provider);
    if ('Reason' in owner) {
      await provider.ExecuteSQL(`CREATE SCHEMA ${quotedSchema}`, undefined, createSchemaOpts, provider.CurrentUser);
      return { Success: true, Warning: BuildOwnerFallbackWarning(schemaName, coreSchema, owner) };
    }

    // The owner name comes from the catalog, not from us, so it may contain `]` — the SQL Server
    // dialect's QuoteIdentifier doubles an embedded `]`, so pass the raw name.
    await provider.ExecuteSQL(
      `CREATE SCHEMA ${quotedSchema} AUTHORIZATION ${provider.Dialect.QuoteIdentifier(owner.OwnerName)}`,
      undefined,
      createSchemaOpts,
      provider.CurrentUser
    );
    return { Success: true };
  }
  catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      Success: false,
      ErrorMessage: `Failed to create schema '${schemaName}': ${message}`
    };
  }
}

/**
 * PostgreSQL branch of {@link CreateAppSchema}: creates the schema owned by the core schema's
 * owner when the installing login may assign it, else plain with a Warning.
 *
 * `CREATE SCHEMA … AUTHORIZATION <role>` requires the executing role to be able to act as `<role>`,
 * which {@link ResolvePostgreSQLCoreSchemaOwner} asks with `pg_has_role` before creating anything
 * ({@link POSTGRESQL_CAN_ACT_AS_OWNER_SQL}), so a permission gap never surfaces as a failed CREATE.
 */
async function CreatePostgreSQLAppSchema(
  schemaName: string,
  quotedSchema: string,
  coreSchema: string,
  provider: DatabaseProviderBase,
  createSchemaOpts?: Parameters<DatabaseProviderBase['ExecuteSQL']>[2]
): Promise<SchemaOperationResult> {
  const owner = await ResolvePostgreSQLCoreSchemaOwner(provider.Dialect.CanonicalSchemaName(coreSchema), provider);
  if ('Reason' in owner) {
    await provider.ExecuteSQL(`CREATE SCHEMA ${quotedSchema}`, undefined, createSchemaOpts, provider.CurrentUser);
    return { Success: true, Warning: BuildPostgreSQLOwnerFallbackWarning(schemaName, quotedSchema, coreSchema, owner) };
  }
  await provider.ExecuteSQL(
    `CREATE SCHEMA ${quotedSchema} AUTHORIZATION ${provider.Dialect.QuoteIdentifier(owner.OwnerName)}`,
    undefined,
    createSchemaOpts,
    provider.CurrentUser
  );
  return { Success: true };
}

/**
 * True when the executing role can create a schema `AUTHORIZATION` the core schema's owner and then
 * create objects in it. `'MEMBER'` is not enough: on PostgreSQL 16 and later a membership can carry
 * `ADMIN` alone (the default for a `CREATEROLE` login that created the role), and `CREATE SCHEMA …
 * AUTHORIZATION` then fails with "must be able to SET ROLE". So the check needs `'USAGE'` (the
 * owner's privileges are inherited, which the app's migrations need to create objects in the
 * schema) and, from 16 on, `'SET'` (which `AUTHORIZATION` needs). `'SET'` is an error before 16,
 * where `'USAGE'` alone decides, so the CASE asks for it only on 16 and later.
 */
const POSTGRESQL_CAN_ACT_AS_OWNER_SQL =
  `pg_has_role(current_user, n.nspowner, 'USAGE') AND ` +
  `CASE WHEN current_setting('server_version_num')::int >= 160000 ` +
  `THEN pg_has_role(current_user, n.nspowner, 'SET') ELSE TRUE END`;

/**
 * PostgreSQL only. Reads who owns `coreSchema` (already canonical) and whether the executing role
 * may act as that role ({@link POSTGRESQL_CAN_ACT_AS_OWNER_SQL}). No row means the core schema is
 * missing or invisible.
 */
async function ResolvePostgreSQLCoreSchemaOwner(
  coreSchema: string,
  provider: DatabaseProviderBase
): Promise<CoreSchemaOwner> {
  const rows = await provider.ExecuteSQL<{ OwnerName: string | null; IsMember: boolean | null }>(
    `SELECT pg_get_userbyid(n.nspowner) AS "OwnerName", ` +
    `(${POSTGRESQL_CAN_ACT_AS_OWNER_SQL}) AS "IsMember" ` +
    `FROM pg_namespace n WHERE n.nspname = '${EscapeSQLString(coreSchema)}'`
  );
  const row = rows[0];
  if (!row?.OwnerName) {
    return { CanAssign: false, Reason: 'CoreSchemaNotFound' };
  }
  if (row.IsMember === true) {
    return { CanAssign: true, OwnerName: row.OwnerName };
  }
  return { CanAssign: false, Reason: 'MissingPermission', OwnerName: row.OwnerName };
}

/** The operator-facing Warning for the PostgreSQL installer-owned fallback, per cause. */
function BuildPostgreSQLOwnerFallbackWarning(
  schemaName: string,
  quotedSchema: string,
  coreSchema: string,
  owner: Extract<CoreSchemaOwner, { CanAssign: false }>
): string {
  const consequence =
    `CodeGen runs as the owner of '${coreSchema}' and cannot create or replace objects in a schema it does not own ` +
    `("must be owner of schema"). `;
  if (owner.Reason === 'CoreSchemaNotFound') {
    return (
      `Schema '${schemaName}' was created owned by the installing login because core schema '${coreSchema}' ` +
      `was not found or is not visible to the installing login, so its owner could not be determined. ` +
      consequence +
      `Remedy: check that the configured MJ core schema ('${coreSchema}') is correct, then run ` +
      `ALTER SCHEMA ${quotedSchema} OWNER TO <owner of ${coreSchema}> as a superuser or the schema's owner, ` +
      `or see the Open App README section "Schema ownership on PostgreSQL".`
    );
  }
  const quotedOwner = `"${owner.OwnerName.replace(/"/g, '""')}"`;
  return (
    `Schema '${schemaName}' was created owned by the installing login, not '${owner.OwnerName}' ` +
    `(the owner of core schema '${coreSchema}'), because the installing login cannot act as '${owner.OwnerName}' (it needs a membership with INHERIT and, on PostgreSQL 16 and later, SET). ` +
    consequence +
    `Remedy: as a superuser, run ALTER SCHEMA ${quotedSchema} OWNER TO ${quotedOwner}; and, for the objects the ` +
    `app's migrations created, REASSIGN OWNED BY <installing login> TO ${quotedOwner} (this moves every object that ` +
    `login owns in the database, so run it only if the login is used for installs alone), or install as a member of ` +
    `'${owner.OwnerName}' — see the Open App README section "Schema ownership on PostgreSQL".`
  );
}

/**
 * Result of {@link ResolveCoreSchemaOwner}. When the owner cannot be assigned, `Reason` says why,
 * because the two causes need different remedies: a missing/invisible core schema is a
 * configuration or visibility problem, while a permission gap is fixed by installing as db_owner.
 */
type CoreSchemaOwner =
  | { CanAssign: true; OwnerName: string }
  | { CanAssign: false; Reason: 'CoreSchemaNotFound' }
  | { CanAssign: false; Reason: 'MissingPermission'; OwnerName: string };

/** The operator-facing Warning for {@link CreateAppSchema}'s installer-owned fallback, per cause. */
function BuildOwnerFallbackWarning(
  schemaName: string,
  coreSchema: string,
  owner: Extract<CoreSchemaOwner, { CanAssign: false }>
): string {
  const consequence =
    `SQL Server ownership chaining to '${coreSchema}' will not apply, so app views reading core tables ` +
    `need explicit SELECT grants on those tables for every role that reads the views. `;
  if (owner.Reason === 'CoreSchemaNotFound') {
    return (
      `Schema '${schemaName}' was created owned by the installing login because core schema '${coreSchema}' ` +
      `was not found or is not visible to the installing login, so its owner could not be determined. ` +
      consequence +
      `Remedy: check that the configured MJ core schema ('${coreSchema}') is correct and visible to the ` +
      `installing login, then reinstall, or see the Open App README section "Schema ownership on SQL Server".`
    );
  }
  return (
    `Schema '${schemaName}' was created owned by the installing login, not '${owner.OwnerName}' ` +
    `(the owner of core schema '${coreSchema}'), because the installing login cannot both assign that owner ` +
    `and grant on the schema's objects afterwards (that needs IMPERSONATE on the owner and CONTROL on the database). ` +
    consequence +
    `Remedy: remove the app without --keep-data, which drops the schema and all of its data (with ` +
    `--keep-data the next install reuses the schema as-is), and install it again as a member of db_owner, ` +
    `which may both assign '${owner.OwnerName}' as owner and grant on the schema's objects afterwards. ` +
    `To keep the data instead, run ` +
    `ALTER AUTHORIZATION ON SCHEMA::[${schemaName.replace(/]/g, ']]')}] TO [${owner.OwnerName.replace(/]/g, ']]')}] ` +
    `as db_owner after scripting out the schema's grants, because it drops them — see the Open App ` +
    `README section "Schema ownership on SQL Server".`
  );
}

/**
 * SQL Server only. Reads who owns `coreSchema` and whether the executing principal may make
 * that user the owner of a new schema AND still finish the install afterwards.
 *
 * Two permissions, both required:
 * - `CREATE SCHEMA … AUTHORIZATION <user>` requires IMPERSONATE on that user (db_owner members and
 *   dbo have it implicitly).
 * - CONTROL on the database. Once the schema belongs to someone else, the installer is no longer
 *   the owner of the objects its migrations create, and `GRANT … ON <app object>` needs CONTROL on
 *   that object. Verified on SQL Server 2022: a db_ddladmin login granted only IMPERSONATE on dbo
 *   created the schema and its views, then failed the migration's `GRANT SELECT` ("Cannot find the
 *   object … or you do not have permission"). Keeping the installer as owner is the only shape in
 *   which such a login's install can finish, so it takes the warned fallback instead.
 * We ASK first with `HAS_PERMS_BY_NAME` rather than attempting the
 * CREATE and catching Msg 15151: that error ("Cannot find the user … or you do not have
 * permission") is the same one a genuinely missing user raises, so catching it would conflate a
 * permission gap with a real fault. The probe was verified to predict the CREATE's outcome for
 * db_owner, sysadmin and a db_ddladmin-only login. No row (core schema missing or invisible) or a
 * NULL owner is `CoreSchemaNotFound` — the permissions were never measured, so it must not be
 * reported as a permission gap.
 */
async function ResolveCoreSchemaOwner(
  coreSchema: string,
  provider: DatabaseProviderBase
): Promise<CoreSchemaOwner> {
  const rows = await provider.ExecuteSQL<{
    OwnerName: string | null;
    CurrentUser: string | null;
    CanImpersonateOwner: number | null;
    CanControlDatabase: number | null;
  }>(
    `SELECT USER_NAME(s.principal_id) AS OwnerName, USER_NAME() AS CurrentUser, ` +
    // QUOTENAME (owner and database): HAS_PERMS_BY_NAME parses the securable as an identifier, so
    // a raw name containing `.`, `[` or `]` returns 0/NULL even for db_owner (verified on SQL
    // Server 2022, for an owner `john.smith` and a database `mj.review_4760`).
    `HAS_PERMS_BY_NAME(QUOTENAME(USER_NAME(s.principal_id)), 'USER', 'IMPERSONATE') AS CanImpersonateOwner, ` +
    `HAS_PERMS_BY_NAME(QUOTENAME(DB_NAME()), 'DATABASE', 'CONTROL') AS CanControlDatabase ` +
    `FROM sys.schemas s WHERE s.name = '${EscapeSQLString(coreSchema)}'`,
    undefined,
    { description: 'OpenApp resolve core schema owner' },
    provider.CurrentUser
  );
  const row = rows[0];
  if (!row?.OwnerName) {
    return { CanAssign: false, Reason: 'CoreSchemaNotFound' };
  }
  // The installer already owns the core schema (e.g. the least-privilege login that ran MJ's
  // migrations): naming itself needs no IMPERSONATE, and its migrations keep owning their objects,
  // so CONTROL on the database is not needed either (verified on SQL Server 2022, db_ddladmin).
  if (row.OwnerName === row.CurrentUser) {
    return { CanAssign: true, OwnerName: row.OwnerName };
  }
  if (row.CanImpersonateOwner === 1 && row.CanControlDatabase === 1) {
    return { CanAssign: true, OwnerName: row.OwnerName };
  }
  return { CanAssign: false, Reason: 'MissingPermission', OwnerName: row.OwnerName };
}

/**
 * SQL Server only. Checks, before an app's migrations run against an EXISTING schema, that the
 * executing login may run them: migrations write the schema's Skyway history table and `GRANT`
 * on the objects they create, and both need CONTROL on the schema. Its owner and db_owner members
 * have that; a login that neither owns the schema nor was granted CONTROL does not. That is the
 * state the README retrofit (MJ#4756) leaves a db_ddladmin installer in once `dbo` owns the
 * schema. Verified on SQL Server 2022: its history INSERT is denied, its `GRANT` fails with
 * Msg 15151, and `HAS_PERMS_BY_NAME(…, 'SCHEMA', 'CONTROL')` predicted both outcomes for owner,
 * db_owner, db_ddladmin (with and without db_datawriter) and an explicit `GRANT CONTROL ON SCHEMA`.
 *
 * Install's create path does not need this: {@link CreateAppSchema} leaves the installer as owner
 * unless it has CONTROL on the database.
 *
 * @param schemaName - The app schema the migrations will run in
 * @param provider - MJ database provider
 * @returns `Success: false` with the owner, the login and the remedies when the login lacks
 *   CONTROL; `Success: true` when it has it, when the schema does not exist yet, or on PostgreSQL
 */
export async function CheckCanMigrateAppSchema(
  schemaName: string,
  provider: DatabaseProviderBase
): Promise<SchemaOperationResult> {
  if (provider.Dialect.PlatformKey !== 'sqlserver') {
    return { Success: true };
  }
  try {
    // Existence comes from the sys.schemas row, not the permission bit: HAS_PERMS_BY_NAME returns
    // 0 (not NULL) for a schema that does not exist (verified on SQL Server 2022).
    const rows = await provider.ExecuteSQL<{ OwnerName: string | null; CurrentUser: string | null; CanControlSchema: number | null }>(
      `SELECT USER_NAME(s.principal_id) AS OwnerName, USER_NAME() AS CurrentUser, ` +
      `HAS_PERMS_BY_NAME(QUOTENAME(s.name), 'SCHEMA', 'CONTROL') AS CanControlSchema ` +
      `FROM sys.schemas s WHERE s.name = '${EscapeSQLString(schemaName)}'`,
      undefined,
      { description: 'OpenApp check schema migration permission' },
      provider.CurrentUser
    );
    const row = rows[0];
    if (!row || row.CanControlSchema === 1) {
      return { Success: true };
    }
    const login = row.CurrentUser ?? 'the installing login';
    return {
      Success: false,
      ErrorMessage:
        `Cannot run migrations in schema '${schemaName}': it is owned by '${row.OwnerName}', not by '${login}', ` +
        `and '${login}' lacks CONTROL on it, so the migrations could neither record their history in the schema ` +
        `nor grant on its objects. Run the install or upgrade as a member of db_owner, or grant the login ` +
        `CONTROL on the schema: GRANT CONTROL ON SCHEMA::[${schemaName.replace(/]/g, ']]')}] TO ` +
        `[${login.replace(/]/g, ']]')}]; — see the Open App README section "Schema ownership on SQL Server".`
    };
  }
  catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      Success: false,
      ErrorMessage: `Could not check whether the installing login may run migrations in schema '${schemaName}': ${message}`
    };
  }
}

/**
 * Drops an app schema and all contained objects.
 *
 * @param schemaName - The schema name to drop
 * @param provider - MJ database provider
 * @returns Operation result
 */
export async function DropAppSchema(
  schemaName: string,
  provider: DatabaseProviderBase,
  options: ValidateSchemaNameOptions = {}
): Promise<SchemaOperationResult> {
  const validation = ValidateSchemaName(schemaName, options);
  if (!validation.Success) {
    return validation;
  }

  try {
    if (provider.Dialect.PlatformKey === 'postgresql') {
      // Schema CREATE now canonicalizes the name (see CreateAppSchema), so a fresh install has a
      // single physical schema. This case-insensitive sweep additionally cleans up any LEGACY
      // split — a mixed-case schema that fragmented (folded-lowercase tables + quoted-mixed
      // Skyway history) before canonicalization existed. Every schema whose name matches
      // case-insensitively is CASCADE-dropped, so teardown is always complete.
      //
      // Blast radius (the one irreversible operation in remove): the sweep CASCADE-drops EVERY
      // schema equal to `schemaName` under `lower()`, not just the exact-case one. That is bounded
      // on purpose — `schemaName` is the removed app's own (app-controlled) schema, it has already
      // passed ValidateSchemaName + the caller's reserved-name guard, and the value is escaped
      // before interpolation. So the only schemas in range are case-variants of the app's own
      // schema (the legacy-split fragments). It will NOT touch an unrelated app's schema unless two
      // apps adopted names differing only by case — which canonicalization now prevents at install.
      const matches = await provider.ExecuteSQL<{ schema_name: string }>(
        `SELECT schema_name FROM information_schema.schemata WHERE lower(schema_name) = lower('${EscapeSQLString(schemaName)}')`,
        undefined,
        { description: 'OpenApp find schemas to drop' },
        provider.CurrentUser
      );
      for (const m of matches) {
        await provider.ExecuteSQL(
          `DROP SCHEMA ${provider.Dialect.QuoteIdentifier(m.schema_name)} CASCADE`,
          undefined,
          { description: `OpenApp DROP SCHEMA ${m.schema_name}` },
          provider.CurrentUser
        );
      }
    } else {
      // SQL Server is case-insensitive for identifiers (one schema) and has no CASCADE
      // on DROP SCHEMA — the schema must be emptied first.
      if (!(await SchemaExists(schemaName, provider))) {
        return { Success: true };
      }
      await DropAllSchemaObjects(schemaName, provider);
      await provider.ExecuteSQL(
        `DROP SCHEMA ${provider.Dialect.QuoteIdentifier(schemaName)}`,
        undefined,
        { description: `OpenApp DROP SCHEMA ${schemaName}` },
        provider.CurrentUser
      );
    }
    return { Success: true };
  }
  catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      Success: false,
      ErrorMessage: `Failed to drop schema '${schemaName}': ${message}`
    };
  }
}

/**
 * Drops all objects within a schema before the schema itself can be dropped.
 * SQL-Server-only: SQL Server requires schemas to be empty before they can be
 * dropped (it has no `DROP SCHEMA ... CASCADE`). PostgreSQL uses native CASCADE
 * in {@link DropAppSchema} and never calls this. The generated T-SQL here
 * (sys.* catalogs, QUOTENAME, sp_executesql) is therefore intentionally
 * SQL-Server-specific.
 *
 * Uses QUOTENAME() for all dynamic identifiers in generated SQL to prevent
 * injection via object names. The schema name is passed as a parameterized
 * string literal to the catalog queries, and QUOTENAME() wraps all identifiers
 * in the dynamically-built DROP statements.
 *
 * Compatible with both SQL Server and Azure SQL Database.
 */
async function DropAllSchemaObjects(
  schemaName: string,
  provider: DatabaseProviderBase
): Promise<void> {
  const escaped = EscapeSQLString(schemaName);
  const dropOpts = { description: `OpenApp drop schema objects in ${schemaName}` };

  // Drop foreign keys first to avoid dependency issues
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'ALTER TABLE ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(OBJECT_NAME(parent_object_id)) + N' DROP CONSTRAINT ' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.foreign_keys
    WHERE SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop views
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP VIEW ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.views WHERE SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop stored procedures
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP PROCEDURE ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.procedures WHERE SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop functions
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP FUNCTION ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.objects WHERE type IN ('FN','IF','TF') AND SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop tables
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP TABLE ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.tables WHERE SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop user-defined types (must come after tables that may reference them)
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP TYPE ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.types WHERE SCHEMA_NAME(schema_id) = '${escaped}' AND is_user_defined = 1;
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);

  // Drop sequences
  await provider.ExecuteSQL(`
    DECLARE @sql NVARCHAR(MAX) = N'';
    SELECT @sql = @sql + N'DROP SEQUENCE ' + QUOTENAME('${escaped}') + N'.' + QUOTENAME(name) + N';' + CHAR(10)
    FROM sys.sequences WHERE SCHEMA_NAME(schema_id) = '${escaped}';
    IF @sql <> N'' EXEC sp_executesql @sql;
  `, undefined, dropOpts, provider.CurrentUser);
}

/**
 * Escapes a string for use in SQL string literals (prevents SQL injection).
 *
 * @deprecated Import `EscapeSQLString` from `@memberjunction/global` instead — it is the one
 * canonical escaper. This alias remains only so external callers do not break; it will be
 * removed in the next major.
 */
export const EscapeSqlString = (value: string | null | undefined): string => EscapeSQLString(value);
