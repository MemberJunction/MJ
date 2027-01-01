/**
 * Configuration management module for MemberJunction CodeGen.
 * Handles loading, parsing, and validation of configuration files using Zod schemas.
 * Supports various configuration sources through cosmiconfig (package.json, .mjrc, etc.).
 */

import { z } from 'zod';
import { IntegrityCheckConfigSchema } from './integrity-check-schema';
import { cosmiconfigSync } from 'cosmiconfig';
import path from 'path';
import { logStatus } from '../Misc/status_logging';
import { LogError, DatabasePlatform } from '@memberjunction/core';
import { resolveDbPlatformFromEnv } from '@memberjunction/generic-database-provider';
import { mergeConfigs, parseBooleanEnv, StrictBoolean } from '@memberjunction/config';
import { ParseExcludeTableEntry } from '../Database/exclude-tables';

/** Global configuration explorer for finding MJ config files */
const explorer = cosmiconfigSync('mj', { searchStrategy: 'global' });
/** Initial config search result from current working directory */
const configSearchResult = explorer.search(process.cwd());

/**
 * Absolute path of the mj.config file cosmiconfig found (undefined when none was found).
 * Updated by {@link InitializeConfig}. Relative paths in the config, such as
 * `additionalSchemaInfo`, resolve against this file's directory.
 */
export let ConfigFilePath: string | undefined = configSearchResult?.filepath;

/**
 * Represents a general configuration setting with name-value pairs
 */
export type SettingInfo = z.infer<typeof settingInfoSchema>;
const settingInfoSchema = z.object({
  /** The name/key of the setting */
  name: z.string(),
  /** The value of the setting (can be any type) */
  value: z.any(),
});

/**
 * Configuration for logging behavior during code generation
 */
export type LogInfo = z.infer<typeof logInfoSchema>;
const logInfoSchema = z.object({
  /** Whether logging is enabled */
  log: z.boolean().default(true),
  /** File path for log output */
  logFile: z.string().default('codegen.output.log'),
  /** Whether to also log to console */
  console: z.boolean().default(true),
});

/**
 * Configuration for custom SQL scripts to run at specific times during code generation
 */
export type CustomSQLScript = z.infer<typeof customSQLScriptSchema>;
const customSQLScriptSchema = z.object({
  /** When to run the script (e.g., 'before-all', 'after-all') */
  when: z.string(),
  /** Path to the SQL script file */
  scriptFile: z.string(),
});

/**
 * Configuration for external commands to run during code generation
 */
export type CommandInfo = z.infer<typeof commandInfoSchema>;
const commandInfoSchema = z.object({
  /** Working directory to run the command from */
  workingDirectory: z.string(),
  /** The command to execute */
  command: z.string(),
  /** Command line arguments */
  args: z.string().array(),
  /** Optional timeout in milliseconds */
  timeout: z.number().nullish(),
  /**
   * Marks a long-running service that never exits on its own (e.g. `npm start`).
   *
   * For these, reaching `timeout` without having crashed IS the pass — the command
   * is a boot check and the timeout is the observation window. Exiting before the
   * timeout is still a failure, because a service that comes down on its own
   * crashed. Requires a positive `timeout`; without one the process would never be
   * killed and CodeGen would wait forever.
   */
  isDaemon: z.boolean().nullish(),
  /** When to run the command (e.g., 'before', 'after') */
  when: z.string(),
});

/**
 * Configuration option for output generation
 */
export type OutputOptionInfo = z.infer<typeof outputOptionInfoSchema>;
const outputOptionInfoSchema = z.object({
  /** Name of the output option */
  name: z.string(),
  /** Value of the output option */
  value: z.any(),
});

/**
 * Configuration for code generation output destinations and options
 */
export type OutputInfo = z.infer<typeof outputInfoSchema>;
const outputInfoSchema = z.object({
  /** Type of output (e.g., 'SQL', 'Angular', 'GraphQLServer') */
  type: z.string(),
  /** Directory path for output files */
  directory: z.string(),
  /** Whether to append additional output code subdirectory */
  appendOutputCode: z.boolean().optional(),
  /** Additional options for this output type */
  options: outputOptionInfoSchema.array().optional(),
});

/**
 * Information about a database table for exclusion or filtering
 */
export type TableInfo = z.infer<typeof tableInfoSchema>;
const tableInfoSchema = z.object({
  /** Schema name (supports wildcards like '%') */
  schema: z.string(),
  /** Table name (supports wildcards like 'sys%') */
  table: z.string(),
});

/**
 * `excludeTables` accepts the historical `{ schema, table }` object **or** a
 * `'schema.table'` / table-only string (`'%.%History'`, `'%Audit%'`). Strings
 * are normalized to the object form at parse time — see `parseExcludeTableEntry`.
 */
const excludeTableEntrySchema = z.union([
  tableInfoSchema,
  z.string().min(1),
]).transform((entry) => ParseExcludeTableEntry(entry));

const fileEmitSchema = z.object({
  /** Emit one TypeScript file per schema plus a barrel. Default true. */
  perSchema: z.boolean().default(true),
  /** Skip the disk write when generated bytes are identical. Default true. */
  writeIfChanged: z.boolean().default(true),
  /** Assemble independent schema files in parallel. Default true. */
  parallel: z.boolean().default(true),
  /** Max schemas assembled at once when `parallel` is true. Default 8. */
  concurrency: z.coerce.number().int().positive().default(8),
  /**
   * Rebuild only schemas that contain a new/modified entity (plus any schema
   * whose file is missing). `--skipdb` file-only runs ignore this and rebuild
   * every schema, still gated by write-if-changed. Default true.
   */
  dirtySchemaOnly: z.boolean().default(true),
  /**
   * SQL Server per-entity SQL generation width. PostgreSQL stays serial (1)
   * regardless — catalog deadlocks under parallel phased DDL. Default 8.
   */
  sqlEntityBatchSize: z.coerce.number().int().positive().default(8),
}).default({
  perSchema: true,
  writeIfChanged: true,
  parallel: true,
  concurrency: 8,
  dirtySchemaOnly: true,
  sqlEntityBatchSize: 8,
});

const schemaOutputOverrideSchema = z.object({
  /** Exact schema name or `%` wildcard (`bsd_%`). */
  schema: z.string().min(1),
  EntitySubClasses: z.string().optional(),
  GraphQLServer: z.string().optional(),
  Angular: z.string().optional(),
  skip: z.array(z.enum(['EntitySubClasses', 'GraphQLServer', 'Angular', 'SQL'])).optional(),
});

export type FileEmitConfig = z.infer<typeof fileEmitSchema>;
export type SchemaOutputOverrideConfig = z.infer<typeof schemaOutputOverrideSchema>;

const rlsEnforcementConfigSchema = z.object({
  /**
   * Rollout mode for database-level RLS enforcement DDL generation.
   * Defaults to `'sensitive'` so all sensitive core entities (`SENSITIVE_RLS_ENTITY_NAMES`)
   * are enforced natively at the database layer out of the box; set `'off'` explicitly as
   * an opt-out escape hatch (`mj rls reconcile --mode off`).
   */
  mode: z.enum(['off', 'sensitive', 'all']).default('sensitive'),
  /** Optional per-entity override (`'on'` or `'off'`) keyed by entity name. */
  entityOverrides: z.record(z.string(), z.enum(['on', 'off'])).optional(),
  /** Must be explicitly true to allow database RLS on cold-boot bootstrap entities (`MJ: Users`, `MJ: User Roles`). */
  allowBootstrapEntities: z.boolean().default(false),
  /** Database role granted RLS bypass for CodeGen, migrations, and MetadataSync. */
  bypassRoleName: z.string().default('mj_rls_bypass'),
  /** Re-classify all RowLevelSecurityFilter records on each CodeGen run. Default true. */
  classifyFilters: z.boolean().default(true),
}).default({
  mode: 'sensitive',
  allowBootstrapEntities: false,
  bypassRoleName: 'mj_rls_bypass',
  classifyFilters: true,
});

export type RLSEnforcementConfig = z.infer<typeof rlsEnforcementConfigSchema>;

/**
 * Configuration bundle for generating database schema JSON output
 */
export type DBSchemaJSONOutputBundle = z.infer<typeof dbSchemaJSONOutputBundleSchema>;
const dbSchemaJSONOutputBundleSchema = z.object({
  /** Name of the bundle */
  name: z.string(),
  /** Schemas to include in this bundle */
  schemas: z.string().array().default([]),
  /** Schemas to exclude from this bundle */
  excludeSchemas: z.string().array().default(['sys', 'staging']),
  /** Entities to exclude from this bundle */
  excludeEntities: z.string().array().default([]),
});

export type DBSchemaJSONOutput = z.infer<typeof dbSchemaJSONOutputSchema>;
const dbSchemaJSONOutputSchema = z.object({
  excludeEntities: z.string().array(),
  excludeSchemas: z.string().array().default(['sys', 'staging', 'dbo']),
  bundles: dbSchemaJSONOutputBundleSchema.array().default([{ name: '_Core_Apps', excludeSchemas: ['__mj'] }]),
});

export type NewUserSetup = z.infer<typeof newUserSetupSchema>;
const newUserSetupSchema = z.object({
  UserName: z.string(),
  FirstName: z.string(),
  LastName: z.string(),
  Email: z.string(),
  Roles: z.string().array().default(['Developer', 'Integration', 'UI']),
  CreateUserApplicationRecords: z.boolean().optional().default(false),
  UserApplications: z.array(z.string()).optional().default([]),
});

/**
 * Configuration option for an advanced generation feature
 */
export type AdvancedGenerationFeatureOption = z.infer<typeof advancedGenerationFeatureOptionSchema>;
const advancedGenerationFeatureOptionSchema = z.object({
  /** Name of the option */
  name: z.string(),
  /** Value of the option (can be any type) */
  value: z.unknown(),
});

/**
 * Configuration for an AI-powered advanced generation feature
 */
export type AdvancedGenerationFeature = z.infer<typeof advancedGenerationFeatureSchema>;
const advancedGenerationFeatureSchema = z.object({
  /** Name of the feature */
  name: z.string(),
  /** Whether the feature is enabled */
  enabled: z.boolean(),
  /** Description for documentation (not used by code) */
  description: z.string().nullish(),
  /** System prompt for AI interaction */
  systemPrompt: z.string().nullish(),
  /** User message template for AI interaction */
  userMessage: z.string().nullish(),
  /** Additional options for the feature */
  options: advancedGenerationFeatureOptionSchema.array().nullish(),
});

/**
 * Every feature name CodeGen reads through `AdvancedGeneration.featureEnabled()`. A configured
 * feature whose name is not in this list does nothing; {@link FindUnknownAdvancedGenerationFeatures}
 * reports such names so a typo or a retired name is not silently ignored (MJ issue #5822).
 */
export const KNOWN_ADVANCED_GENERATION_FEATURES: readonly string[] = [
  'EntityNames',
  'EntityDescriptions',
  'EntityDisplayNames',
  'SmartFieldIdentification',
  'TransitiveJoinIntelligence',
  'FormLayoutGeneration',
  'ParseCheckConstraints',
  'VirtualEntityFieldDecoration',
];

/**
 * The default advanced-generation feature list, shared by the zod schema default and
 * `DEFAULT_CODEGEN_CONFIG` so the two cannot drift apart.
 */
export const DEFAULT_ADVANCED_GENERATION_FEATURES: readonly Readonly<AdvancedGenerationFeature>[] = [
  {
    name: 'EntityNames',
    description: 'Use AI to generate better entity names when creating new entities',
    enabled: false,
  },
  {
    name: 'EntityDescriptions',
    description: 'Use AI to generate descriptions for entities, only used when creating new entities',
    enabled: false,
  },
  {
    name: 'EntityDisplayNames',
    description:
      "Use AI to improve Entity.DisplayName where the mechanical name conversion cannot — expanding schema abbreviations into readable names (ACCT_STAT_CD -> 'Account Status Codes'). By default only entities whose names still look opaque AFTER the deterministic conversion are sent to the LLM, so clean names like CustomerOrder cost nothing; set the 'alwaysGenerate' option to true to send every entity. Only writes where Entity.AutoUpdateDisplayName = 1. Every entity starts at 1 and editing DisplayName does not change it, so set it to 0 to freeze a display name an administrator has chosen. Like other entity-level features this runs for new and modified entities, or for all entities when forceRegeneration is enabled.",
    enabled: false,
    options: [
      {
        name: 'alwaysGenerate',
        value: false,
      },
    ],
  },
  {
    name: 'SmartFieldIdentification',
    description:
      'Use AI to determine the Name Field, Default In View fields, and Searchable fields for entities. This sets IsNameField, DefaultInView, and IncludeInUserSearchAPI properties on entity fields. Only applies when new entities/fields are created or when fields allow auto-update.',
    enabled: true,
  },
  {
    name: 'TransitiveJoinIntelligence',
    description: 'Use AI to analyze entity relationships and detect junction tables for many-to-many relationships',
    enabled: true,
  },
  {
    name: 'FormLayoutGeneration',
    description:
      'Use AI to generate semantic field categories and layout for new entities, newly added fields, and fields whose upstream schema changes re-opened them for review.',
    enabled: true,
  },
  {
    name: 'ParseCheckConstraints',
    description:
      'Use AI to parse check constraints and generate a description as well as sub-class Validate() methods that reflect the logic of the constraint.',
    enabled: true,
  },
  {
    name: 'VirtualEntityFieldDecoration',
    description:
      'Use AI to analyze SQL view definitions for virtual entities and identify primary keys, foreign keys, and field descriptions. Only runs for virtual entities that lack soft PK/FK annotations. Respects explicit config-defined PKs/FKs (from additionalSchemaInfo) — LLM fills in the gaps.',
    enabled: true,
  },
];

/** A fresh, mutable copy of {@link DEFAULT_ADVANCED_GENERATION_FEATURES}, so no config object shares the constant's entries. */
export function CopyDefaultAdvancedGenerationFeatures(): AdvancedGenerationFeature[] {
  return DEFAULT_ADVANCED_GENERATION_FEATURES.map((f) => ({
    ...f,
    ...(f.options ? { options: f.options.map((o) => ({ ...o })) } : {}),
  }));
}

/**
 * Returns each configured feature name CodeGen does not read (see {@link KNOWN_ADVANCED_GENERATION_FEATURES}),
 * once per name, in configured order.
 */
export function FindUnknownAdvancedGenerationFeatures(features: readonly AdvancedGenerationFeature[] | null | undefined): string[] {
  const unknown = new Set<string>();
  for (const f of features ?? []) {
    if (!KNOWN_ADVANCED_GENERATION_FEATURES.includes(f.name)) {
      unknown.add(f.name);
    }
  }
  return Array.from(unknown);
}

export type AdvancedGeneration = z.infer<typeof advancedGenerationSchema>;
const advancedGenerationSchema = z.object({
  enableAdvancedGeneration: z.boolean().default(true),
  /** When false (default), CodeGen will NOT auto-enable FullTextSearchEnabled on entities or fields,
   *  even if the AI smart field analysis recommends it. FTS requires database-level infrastructure
   *  (full-text catalogs, indexes, installed FTS components) that may not be present. Admins should
   *  enable this explicitly only when their database supports full-text search. */
  allowFullTextSearchAutoUpdate: z.boolean().default(false),
  /** Number of entities to process in parallel during advanced generation (default: 5).
   *  Higher values speed up processing but increase concurrent LLM API calls. */
  batchSize: z.number().min(1).default(5),
  /** Wall-clock ceiling, in milliseconds, on EACH model call advanced generation makes — per
   *  failover candidate, mirroring `AIPromptParams.timeoutMS` semantics. `0` restores the previous
   *  behaviour of no bound at all.
   *
   *  Advanced generation had no per-call bound of any kind. `AIPromptRunner` has carried the
   *  machinery for one since the `timeoutMS` / `DefaultPromptTimeoutMS` work — it composes the
   *  timeout with any cancellation token into a single AbortSignal that reaches the provider SDK,
   *  so the socket is torn down rather than abandoned — but it is off unless a caller opts in, and
   *  CodeGen never did. The consequence was not slowness: a provider that accepts the connection
   *  and then stalls on keep-alive frames produced a promise that never settled, and because a
   *  stall raises no error, the failover machinery below was never even entered. The run simply
   *  stopped making progress.
   *
   *  90s is chosen to sit above a legitimately slow reasoning response on the largest prompt in the
   *  feature set (form-layout generation over a wide table) while still being a small fraction of
   *  the multi-minute stalls that caused the incident. */
  callTimeoutMS: z.number().min(0).default(90_000),
  /** Consecutive provider-side failures (stall/timeout, service unavailable, internal server error)
   *  after which advanced generation stops issuing LLM calls for the remainder of the run. `0`
   *  disables the check.
   *
   *  This deliberately STOPS ASKING rather than retrying: a second request aimed at a provider that
   *  is already failing makes its queue worse, and the failover walk one layer down is already
   *  issuing the retries. Rate limits are excluded — they are transient and per-vendor, and
   *  failover handles them correctly — as are content and validation errors, which say nothing
   *  about provider health. Mirrors the existing credential circuit breaker, and trips the same
   *  one, so a run whose provider has gone away degrades the way a keyless run already does:
   *  one clear message, then deterministic generation for the remaining entities. */
  stallFailureCircuitThreshold: z.number().min(0).default(3),
  /** Optional ceiling on the total USD advanced generation may spend in one run, measured from the
   *  per-call cost the prompt runner already reports. `0` (the default) means no ceiling, which is
   *  the behaviour that shipped.
   *
   *  Left off by default on purpose: the feature set issues one call per entity, per field and per
   *  form, so the right number is a function of schema size and model choice, and a surprise cap
   *  that aborted a developer's legitimate large run mid-way would be a new failure mode. It exists
   *  so an operator running CodeGen unattended — a runtime schema update, a scheduled re-generation
   *  — can bound spend, and so that bound is enforced in the one place every call is already
   *  counted rather than estimated after the fact. */
  maxRunCostUSD: z.number().min(0).default(0),
  /** How Smart Field Identification is answered (`Misc/smart-field-decision.ts`):
   *  - `Prompt` (default): only the `CodeGen: Smart Field Identification` prompt answers, as before.
   *  - `Shadow`: the prompt answers; a decision model is asked the same closed-set questions beside
   *    it, and its run records how far the two agreed (`RunName = 'Shadow: codegen-smart-fields'`).
   *  - `Decision`: the decision answers, and the prompt runs only when it fails or the answering model
   *    has no calibration for this use.
   *  Opt-in: a decision cannot give the prompt's reasons, search predicates or full-text settings, and
   *  CodeGen's output is committed, so a deployment chooses this deliberately. */
  smartFieldDecisionMode: z.enum(['Prompt', 'Shadow', 'Decision']).default('Prompt'),
  // NOTE: AIVendor and AIModel have been removed. Model configuration is now per-prompt
  // in the AI Prompts table via the MJ: AI Prompt Models relationship.
  features: advancedGenerationFeatureSchema.array().default(() => CopyDefaultAdvancedGenerationFeatures()),
});

/** The advanced-generation config schema, exported so its defaults can be checked against `DEFAULT_CODEGEN_CONFIG`. */
export const AdvancedGenerationSchema = advancedGenerationSchema;

export type IntegrityCheckConfig = z.infer<typeof IntegrityCheckConfigSchema>;

export type ForceRegenerationConfig = z.infer<typeof forceRegenerationConfigSchema>;

const forceRegenerationConfigSchema = z.object({
  /**
   * Force regeneration of all SQL objects even if no schema changes are detected
   */
  enabled: z.boolean().default(false),
  /**
   * Optional SQL WHERE clause to filter entities for forced regeneration
   * Example: "SchemaName = 'dbo' AND Name LIKE 'User%'"
   */
  entityWhereClause: z.string().optional(),
  /**
   * Force regeneration of base views
   */
  baseViews: z.boolean().default(false),
  /**
   * Force regeneration of spCreate procedures
   */
  spCreate: z.boolean().default(false),
  /**
   * Force regeneration of spUpdate procedures
   */
  spUpdate: z.boolean().default(false),
  /**
   * Force regeneration of spDelete procedures
   */
  spDelete: z.boolean().default(false),
  /**
   * Force regeneration of all stored procedures
   */
  allStoredProcedures: z.boolean().default(false),
  /**
   * Force regeneration of indexes for foreign keys
   */
  indexes: z.boolean().default(false),
  /**
   * Force regeneration of full text search components
   */
  fullTextSearch: z.boolean().default(false),
});

export type SQLOutputConfig = z.infer<typeof sqlOutputConfigSchema>;

const sqlOutputConfigSchema = z.object({
  /**
   * Whether or not sql statements generated while managing metadata should be written to a file
   */
  enabled: z.boolean().default(true),
  /**
   * The path of the folder to use when logging is enabled.
   * If provided, a file will be created with the format "CodeGen_Run_yyyy-mm-dd_hh-mm-ss.sql"
   */
  folderPath: z.string().default('../../migrations/v5/'),
  /**
   * Optional, the file name that will be written WITHIN the folderPath specified.
   */
  fileName: z.string().optional(),
  /**
   * If set to true, then we append to the existing file, if one exists, otherwise we create a new file.
   */
  appendToFile: z.boolean().default(true),
  /**
   * If true, all mention of the core schema within the log file will be replaced with the flyway schema,
   * ${flyway:defaultSchema}
   */
  convertCoreSchemaToFlywayMigrationFile: z.boolean().default(true),
  /**
   * If true, scripts that are being emitted via SQL logging that are marked by CodeGen as recurring will be SKIPPED. Defaults to true
   */
  omitRecurringScriptsFromLog: z.boolean().default(true),
  /**
   * Optional array of schema-to-placeholder mappings for Flyway migrations.
   * Each mapping specifies a database schema name and its corresponding Flyway placeholder.
   * If not provided, defaults to replacing the MJ core schema with ${flyway:defaultSchema}.
   *
   * Example:
   * [
   *   { schema: '__mj', placeholder: '${mjSchema}' },
   *   { schema: '__BCSaaS', placeholder: '${flyway:defaultSchema}' }
   * ]
   */
  schemaPlaceholders: z.array(z.object({
    schema: z.string(),
    placeholder: z.string()
  })).optional(),
});

const applicationRoleDefaultSchema = z.object({
  RoleName: z.string(),
  CanAccess: z.boolean(),
  CanAdmin: z.boolean(),
});

/**
 * Settings for an application role default
 */
export type ApplicationRoleDefault = z.infer<typeof applicationRoleDefaultSchema>;

const applicationRoleDefaultsSchema = z.object({
  AutoAddRolesForNewApplications: z.boolean().default(true),
  Roles: applicationRoleDefaultSchema.array().default([
    { RoleName: 'UI', CanAccess: true, CanAdmin: false },
    { RoleName: 'Developer', CanAccess: true, CanAdmin: true },
    { RoleName: 'Integration', CanAccess: true, CanAdmin: false },
  ]),
});

/**
 * Default role assignment settings for new applications
 */
export type ApplicationRoleDefaults = z.infer<typeof applicationRoleDefaultsSchema>;

export type NewSchemaDefaults = z.infer<typeof newSchemaDefaultsSchema>;
const newSchemaDefaultsSchema = z.object({
  CreateNewApplicationWithSchemaName: z.boolean().default(true),
  ApplicationRoleDefaults: applicationRoleDefaultsSchema.default({
    AutoAddRolesForNewApplications: true,
    Roles: [
      { RoleName: 'UI', CanAccess: true, CanAdmin: false },
      { RoleName: 'Developer', CanAccess: true, CanAdmin: true },
      { RoleName: 'Integration', CanAccess: true, CanAdmin: false },
    ],
  }),
});

const entityPermissionSchema = z.object({
  RoleName: z.string(),
  CanRead: z.boolean(),
  CanCreate: z.boolean(),
  CanUpdate: z.boolean(),
  CanDelete: z.boolean(),
});

/**
 * Permission settings for an entity role
 */
export type EntityPermission = z.infer<typeof entityPermissionSchema>;

const newEntityPermissionDefaultsSchema = z.object({
  AutoAddPermissionsForNewEntities: z.boolean().default(true),
  Permissions: entityPermissionSchema.array().default([
    { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
    { RoleName: 'Integration', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
  ]),
});

/**
 * Default permission settings for new entities
 */
export type NewEntityPermissionDefaults = z.infer<typeof newEntityPermissionDefaultsSchema>;

const permissionDefaultsBySchemaSchema = z.object({
  SchemaName: z.string(),
  /**
   * Optional per-schema toggle overriding `PermissionDefaults.AutoAddPermissionsForNewEntities`.
   * When omitted, inherits the global setting.
   */
  AutoAddPermissionsForNewEntities: z.boolean().optional(),
  /**
   * Optional per-schema role permission list replacing `PermissionDefaults.Permissions`
   * for new entities in this schema. When omitted, inherits the global list.
   */
  Permissions: entityPermissionSchema.array().optional(),
});

/**
 * Per-schema override for default entity permissions applied when CodeGen creates a new entity.
 */
export type PermissionDefaultsBySchema = z.infer<typeof permissionDefaultsBySchemaSchema>;


export type EntityNameRulesBySchema = z.infer<typeof newEntityNameRulesBySchema>;
const newEntityNameRulesBySchema = z.object({
  SchemaName: z.string(),
  EntityNamePrefix: z.string().default(''),
  EntityNameSuffix: z.string().default(''),
});

export type AllowCachingBySchema = z.infer<typeof allowCachingBySchemaSchema>;
const allowCachingBySchemaSchema = z.object({
  SchemaName: z.string(),
  AllowCaching: z.boolean(),
});

const newEntityDefaultsSchema = z.object({
  TrackRecordChanges: z.boolean().default(true),
  AuditRecordAccess: z.boolean().default(false),
  AuditViewRuns: z.boolean().default(false),
  AllowAllRowsAPI: z.boolean().default(false),
  AllowCreateAPI: z.boolean().default(true),
  AllowUpdateAPI: z.boolean().default(true),
  AllowDeleteAPI: z.boolean().default(true),
  AllowUserSearchAPI: z.boolean().default(true),
  AllowCaching: z.boolean().default(false),
  CascadeDeletes: z.boolean().default(false),
  UserViewMaxRows: z.number().default(1000),
  AddToApplicationWithSchemaName: z.boolean().default(true),
  IncludeFirstNFieldsAsDefaultInView: z.number().default(5),
  PermissionDefaults: newEntityPermissionDefaultsSchema,
  /**
   * Per-schema overrides for `PermissionDefaults`. When CodeGen creates a new
   * entity (table-backed or virtual), the schema is matched (case-insensitive)
   * against this list and any specified fields win over the global
   * `PermissionDefaults`. Schema names support the `${mj_core_schema}` placeholder.
   * Defaults to empty so core/system schemas and unconfigured schemas keep the
   * global read-only `UI` role default.
   */
  PermissionDefaultsBySchema: permissionDefaultsBySchemaSchema.array().default([]),
  NameRulesBySchema: newEntityNameRulesBySchema.array().default([]),
  /**
   * Per-schema overrides for the AllowCaching default. When CodeGen creates a new
   * Entity row, the schema is matched (case-insensitive) against this list and the
   * matching entry's AllowCaching value wins over the global AllowCaching default.
   * Schema names support the `${mj_core_schema}` placeholder. Defaults to enabling
   * caching for the MJ core schema.
   */
  AllowCachingBySchema: allowCachingBySchemaSchema.array().default([
    { SchemaName: '${mj_core_schema}', AllowCaching: true },
  ]),
});



export type NewEntityRelationshipDefaults = z.infer<typeof newEntityRelationshipDefaultsSchema>;
const newEntityRelationshipDefaultsSchema = z.object({
  AutomaticallyCreateRelationships: z.boolean().default(true),
  CreateOneToManyRelationships: z.boolean().default(true),
});


/**
 * Default settings applied when creating new entities
 */
export type NewEntityDefaults = z.infer<typeof newEntityDefaultsSchema>;

/**
 * Main configuration object containing all CodeGen settings
 */
export type ConfigInfo = z.infer<typeof ConfigInfoSchema>;
export const ConfigInfoSchema = z.object({
  newUserSetup: newUserSetupSchema.nullish(),
  settings: settingInfoSchema.array().default([
    { name: 'mj_core_schema', value: '__mj' },
    { name: 'skip_database_generation', value: false },
    { name: 'skip_file_generation', value: false },
    { name: 'auto_index_foreign_keys', value: true },
  ]),
  excludeSchemas: z.string().array().default(['sys', 'staging']),
  /**
   * Opt-in POSITIVE scope list. When set (non-empty), CodeGen processes ONLY these schemas — every
   * other schema present in the DATABASE is treated as excluded, including schemas MJ has never seen
   * before. It is pure sugar over {@link excludeSchemas}: it is resolved into `excludeSchemas` (see
   * `applyIncludeSchemaScope`) before metadata management and again before file generation, so
   * nothing downstream changes. In-scope ⇔ named in `includeSchemas` AND not in `excludeSchemas`
   * (include shrinks the addressable space; exclude overlays on top). No hidden auto-includes — a
   * schema, including the MJ core schema, is in scope ONLY if listed explicitly. Leave
   * undefined/empty for the classic exclude-only behavior (unchanged).
   *
   * Primary use: scope an Open App's CodeGen to just its own schema without hand-maintaining an
   * exclude list naming every other installed app — a list that is O(N²) to maintain and, more
   * importantly, cannot name schemas the app does not know about (such as a client's own schemas in
   * a deployed instance).
   *
   * The in-memory compile into `excludeSchemas` is for THIS CodeGen run only (which entities to
   * generate). Heal stored-procedure EXEC statements logged into migrations use authored
   * `excludeSchemas` plus `@IncludedSchemaNames` from this list — they must not snapshot sibling
   * apps that happened to be installed on the publisher database.
   */
  includeSchemas: z.string().array().optional(),
  /**
   * Field names to KEEP OUT of generated base views. Empty by default, and an empty list changes
   * nothing: the base view is emitted as `SELECT alias.*` exactly as before, byte for byte.
   *
   * WHAT THIS IS FOR. A base view is what every read goes through — `RunView`, `BaseEntity.Load`,
   * every grid and form. `SELECT alias.*` means a column no component ever reads is still fetched,
   * deserialised and held in memory on every one of those reads. Measured on one integration mirror:
   * a single JSON bookkeeping column was 52–70% of the table's stored bytes (96 MB of one table's
   * 137 MB), and nothing in the UI read it.
   *
   * Entries are matched case-insensitively and may be either a bare field name (applies to every
   * entity that has a column of that name) or `EntityName.FieldName` (that entity only). An entity
   * with no matching column is emitted unchanged — the explicit column list appears ONLY for
   * entities that actually have something excluded, so the blast radius is exactly the entities you
   * name and nothing else.
   *
   * TWO THINGS TO KNOW BEFORE SETTING IT.
   *
   * 1. An excluded column is GONE from every MJ read of that entity. `entity.Get('Field')` returns
   *    undefined. Writes are unaffected (they go through the CRUD routines against the base table),
   *    but any code path that reads the column through metadata must be repointed first.
   * 2. CodeGen's own field prune (`spDeleteUnneededEntityFields`) asks "is this column in the base
   *    VIEW?", so an excluded column's `EntityField` row would be deleted on the next run. CodeGen
   *    passes the exclusions to the prune as a protected list to prevent that — and REFUSES to apply
   *    an exclusion at all on a database whose prune routine does not accept that list, rather than
   *    trading a memory win for silent metadata loss. Watch the run log: an exclusion that was
   *    refused says so.
   *
   * The view also stops auto-absorbing NEW physical columns for the entities that carry an
   * exclusion, because an explicit column list is enumerated at generation time. CodeGen re-enumerates
   * on every run, so a new column appears after the next run rather than immediately.
   */
  baseViewExcludedFields: z.string().array().default([]),
  /**
   * When true, CodeGen cascade-delete SQL walks FKs pointing at the entity in
   * EVERY schema in metadata. Default false: only same-schema children.
   * Turning this on (and CascadeDeletes on an entity) will bake consumer
   * schemas into a publisher's delete proc — a dangerous escape hatch.
   * Leave off for Open Apps.
   */
  allowCrossSchemaCascadeDeletes: z.boolean().default(false),
  /**
   * After the entity-field sync, CodeGen looks for One To Many EntityRelationship rows whose join
   * field no longer backs them (dropped or renamed FK column, or an FK now pointing at another
   * entity), among in-scope entities and rows with AutoUpdateFromSchema set. Default false: each
   * stale row is logged as a warning and kept. True: the stale rows are deleted (#2071).
   */
  cleanupStaleRelationships: z.boolean().default(false),
  /**
   * Global default for CodeGen-managed system user-audit columns (`__mj_CreatedByUserID` and
   * `__mj_UpdatedByUserID`) populated from database session context (`mj.user_id`).
   * Defaults to `false` so existing installations emit zero diffs unless opted in globally
   * or per-entity via `Entity.Configuration.TrackUserAuditColumns`. `MJ: Record Changes` is
   * permanently excluded (already carries `UserID`).
   *
   * Opting a table in adds two `LEFT JOIN`s to `User` in its base view (`__mj_CreatedByUser` /
   * `__mj_UpdatedByUser`) and two `ON DELETE NO ACTION` FKs (blocking deletion of a `User`
   * referenced by audited rows; never cascades). Automatic FK indexes and reverse `MJ: Users`
   * `EntityRelationship` rows are skipped for user-audit columns. Opting out (`true -> false`)
   * drops the session-user `DEFAULT`, relaxes `NOT NULL` to `NULL`, and stops SP/trigger/runtime
   * attribution while preserving existing columns and historical data.
   */
  trackUserAuditColumns: z.boolean().default(false),
  /**
   * Global default nullability for CodeGen-managed system user-audit columns
   * (`__mj_CreatedByUserID` and `__mj_UpdatedByUserID`).
   * - `true` (default): columns are nullable (`NULL`); writes without `mj.user_id` safely store `NULL`.
   * - `false`: columns are `NOT NULL`; writes without `mj.user_id` are hard-rejected by the DB.
   *   NOTE: Global `userAuditColumnsNullable: false` is ignored for `mjCoreSchema` (e.g. `__mj`)
   *   so CodeGen's own raw metadata writes and MJ release migrations are never broken; individual
   *   entities (including core entities if desired) can still opt into `NOT NULL` per-entity via
   *   `Entity.Configuration.UserAuditColumnsNullable: false`. On populated tables, adopt `NOT NULL`
   *   in two steps: enable nullable, backfill existing rows with valid `User.ID`s, then set `false`.
   */
  userAuditColumnsNullable: z.boolean().default(true),
  excludeTables: excludeTableEntrySchema.array().default([
    { schema: '%', table: 'sys%' },
    { schema: '%', table: 'flyway_schema_history' },
    { schema: '%', table: 'UserEffectivePrincipal' },
    { schema: '%', table: 'SystemEvent' }
  ]),
  /**
   * File-emit behaviour for entity subclasses and GraphQL resolvers.
   * Schema is the incremental unit — see `guides/CODEGEN_LARGE_SCHEMA_GUIDE.md`.
   */
  fileEmit: fileEmitSchema,
  /**
   * Database-level Row-Level Security enforcement classification and rollout settings.
   * Defaults to `'sensitive'` rollout enforcement across `SENSITIVE_RLS_ENTITY_NAMES`; set `mode: 'off'` explicitly as an opt-out (`mj rls reconcile --mode off`).
   */
  rlsEnforcement: rlsEnforcementConfigSchema,
  /**
   * Route (or skip) generated artifacts for matching schemas to a directory
   * other than the default `output.*` entry. First match wins.
   */
  schemaOutput: schemaOutputOverrideSchema.array().optional(),
  customSQLScripts: customSQLScriptSchema.array().default([
    // AS OF 5.3.0 we are NOT including this as it wipes out standard views and procs
    // for ZERO reason, we have a solid baseline configuration now. We are 
    // renaming MJ_BASE_BEFORE_SQL.sql and will maintain this but the
    // new aproach is using Baseline scripts. Assumption == nobody outside MJ modifies
    // anything DDL-wise INSIDE __mj schema.
    // {
    //   scriptFile: '../../SQL Scripts/MJ_BASE_BEFORE_SQL.sql',
    //   when: 'before-all',
    // },
  ]),
  advancedGeneration: advancedGenerationSchema.nullish(),
  integrityChecks: IntegrityCheckConfigSchema.default({
    enabled: true,
    entityFieldsSequenceCheck: true,
  }),
  output: outputInfoSchema.array().default([
    { type: 'SQL', directory: '../../SQL Scripts/generated', appendOutputCode: true },
    { type: 'Angular', directory: '../MJExplorer/src/app/generated', options: [{ name: 'maxComponentsPerModule', value: 20 }, { name: 'submoduleCount', value: 32 }] },
    {
      type: 'AngularCoreEntities',
      directory: '../Angular/Explorer/core-entity-forms/src/lib/generated',
      options: [{ name: 'maxComponentsPerModule', value: 100 }, { name: 'submoduleCount', value: 32 }],
    },
    { type: 'GraphQLServer', directory: '../MJAPI/src/generated' },
    { type: 'GraphQLCoreEntityResolvers', directory: '../MJServer/src/generated' },
    { type: 'CoreActionSubclasses', directory: '../Actions/CoreActions/src/generated' },
    { type: 'ActionSubclasses', directory: '../GeneratedActions/src/generated' },
    { type: 'CoreEntitySubclasses', directory: '../MJCoreEntities/src/generated' },
    { type: 'EntitySubclasses', directory: '../GeneratedEntities/src/generated' },
    { type: 'DBSchemaJSON', directory: '../../Schema Files' },
  ]),
  commands: commandInfoSchema.array().default([
    { workingDirectory: '../MJCoreEntities', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../Angular/Explorer/core-entity-forms', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../Actions/CoreActions', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../GeneratedEntities', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../GeneratedActions', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../MJServer', command: 'npm', args: ['run', 'build'], when: 'after' },
    { workingDirectory: '../MJAPI', command: 'npm', args: ['start'], timeout: 30000, isDaemon: true, when: 'after' },
  ]),
  /** Path to JSON file containing soft PK/FK definitions for tables without database constraints */
  additionalSchemaInfo: z.string().optional(),
  /**
   * Remove what CodeGen created from `additionalSchemaInfo` once the file stops declaring it: soft
   * foreign keys, value lists and organic keys (with their related entities and unused bridge views).
   * Only tables the file still lists are touched, and only rows CodeGen wrote from the file
   * (`Source = 'Config'`). Off by default: every run then reports what it would remove (#4535).
   */
  retractRemovedSoftKeys: z.boolean().default(false),

  /** Entity and field name normalization settings for ALL CAPS database identifiers */
  entityNaming: z.object({
    /** Normalize ALL CAPS table/entity names to Title Case (e.g., PAYMENT -> Payment). Default: true */
    normalizeAllCaps: z.boolean().default(true),
    /** Split compound ALL CAPS words using dictionary matching (e.g., INDIVIDUALDESIGNATION -> Individual Designation). Default: true */
    splitCompoundWords: z.boolean().default(true),
    /** Normalize ALL CAPS column/field names the same way. Default: true */
    normalizeFieldNames: z.boolean().default(true),
    /** Additional domain-specific words for the compound word splitter */
    additionalDomainWords: z.string().array().default([]),
  }).default({
    normalizeAllCaps: true,
    splitCompoundWords: true,
    normalizeFieldNames: true,
    additionalDomainWords: [],
  }),
  logging: logInfoSchema,
  newEntityDefaults: newEntityDefaultsSchema,
  newSchemaDefaults: newSchemaDefaultsSchema,
  dbSchemaJSONOutput: dbSchemaJSONOutputSchema,
  newEntityRelationshipDefaults: newEntityRelationshipDefaultsSchema,
  SQLOutput: sqlOutputConfigSchema,
  forceRegeneration: forceRegenerationConfigSchema,
  /** Root directory containing metadata files for sync (e.g. './metadata') */
  metadataDirectory: z.string().optional(),

  /** Database platform: 'sqlserver' or 'postgresql'. */
  dbPlatform: z.enum(['sqlserver', 'postgresql']).default('sqlserver'),
  dbHost: z.string(),
  dbPort: z.coerce.number().int().positive().default(1433),
  codeGenLogin: z.string(),
  codeGenPassword: z.string(),
  dbDatabase: z.string(),
  dbInstanceName: z.string().nullish(),
  dbTrustServerCertificate: StrictBoolean().transform((v) => (v === undefined ? undefined : v ? 'Y' : 'N')),
  /**
   * **Legacy** — SQL Server request timeout in milliseconds applied to the
   * CodeGen connection pool. Set in `mj.config.cjs` or via the
   * `MJ_CODEGEN_REQUEST_TIMEOUT` environment variable when long-running CodeGen
   * steps (e.g. spUpdateExistingEntityFieldsFromSchema) exceed the default of
   * 120000 (2 minutes).
   *
   * Prefer the cross-platform {@link codegenPool}.statementTimeoutMs for new
   * configs — it applies to both SQL Server (as `requestTimeout`) and
   * PostgreSQL (as the per-connection `statement_timeout` GUC). When both are
   * set on a SQL Server install, `codegenPool.statementTimeoutMs` wins;
   * `dbRequestTimeout` remains as a backward-compatible fallback so existing
   * configs keep working unchanged.
   */
  dbRequestTimeout: z.coerce.number().int().positive().optional(),
  /**
   * Optional CodeGen-time database connection pool configuration.
   *
   * **Per-provider applicability** — not all fields apply to both providers
   * today:
   *
   * | Field | SQL Server | PostgreSQL |
   * |---|---|---|
   * | `statementTimeoutMs` | ✅ mssql `requestTimeout` | ✅ libpq `-c statement_timeout` |
   * | `max` / `min` / `idleTimeoutMillis` / `connectionTimeoutMillis` | ❌ ignored | ✅ `pg.Pool` config |
   * | `ssl` | ❌ ignored (SQL Server uses `dbTrustServerCertificate` + mssql's own SSL) | ✅ `pg.Pool` ssl |
   *
   * The PG-only pool-sizing knobs reflect the asymmetry between mssql and pg.Pool
   * configurability today; they'll converge in a follow-up. When omitted, each
   * driver's own defaults apply (mssql: 10 max; `PGConnectionManager`: 20 max, 2 min).
   *
   * For runtime (MJAPI) pool settings, see
   * `@memberjunction/server`'s `databaseSettings.connectionPool` — that is
   * a separate, long-lived service pool and is independent of CodeGen.
   */
  codegenPool: z.object({
    /** **PostgreSQL only** today. Max pool connections; `pg.Pool` default 20 when unset. */
    max: z.coerce.number().int().positive().optional(),
    /** **PostgreSQL only** today. Min idle connections kept open; `pg.Pool` default 2. */
    min: z.coerce.number().int().nonnegative().optional(),
    /** **PostgreSQL only** today. Idle timeout in ms before a pooled connection is closed. */
    idleTimeoutMillis: z.coerce.number().int().positive().optional(),
    /** **PostgreSQL only** today. New-connection acquisition timeout in ms. */
    connectionTimeoutMillis: z.coerce.number().int().positive().optional(),
    /**
     * Per-statement timeout in milliseconds, applied to **both providers**:
     *
     * - **SQL Server**: mapped to mssql's `requestTimeout` on the pool config.
     *   Takes precedence over the legacy top-level {@link dbRequestTimeout} when both
     *   are set; falls back to `dbRequestTimeout` (and ultimately mssql's 120000ms
     *   default) when unset.
     * - **PostgreSQL**: applied via the libpq startup option `-c statement_timeout=<ms>`
     *   (carried in pg's connection startup packet), so every backend — including the
     *   verify-SELECT-1 connection — honors it from the very first query. When unset,
     *   PostgreSQL applies no statement timeout (its default).
     */
    statementTimeoutMs: z.coerce.number().int().positive().optional(),
    /**
     * **PostgreSQL only**. SSL configuration for the codegen pool. Defaults to `false`
     * (matches the pre-multi-provider-refactor inline `pg.Pool` behavior that ran
     * codegen plaintext locally). Set to `true` for managed PostgreSQL with default
     * trust (e.g. AWS Aurora `rds.force_ssl=1`); pass an object for full control
     * (e.g. `{ rejectUnauthorized: true, ca: <CA bundle> }`).
     *
     * Note: the runtime MJAPI pool (`databaseSettings.connectionPool`) has its own
     * SSL handling that defaults ON in `NODE_ENV=production` — this field only
     * governs the short-lived codegen pool.
     */
    ssl: z.union([z.boolean(), z.record(z.string(), z.unknown())]).optional(),
  }).optional(),
  /**
   * Startup mode for engine pre-warm during CodeGen's provider bootstrap: 'full'
   * pre-warms all @RegisterForStartup engines; 'task' (CodeGen's entry-point default)
   * skips pre-warm — engines lazy-load on first touch. Because mj.config.cjs is shared
   * by every process in a repo, the MJ_STARTUP_MODE env var overrides this per
   * invocation (highest precedence).
   */
  startup: z.object({
    mode: z.enum(['full', 'task']).optional(),
  }).optional(),
  outputCode: z.string().nullish(),
  mjCoreSchema: z.string().default('__mj'),
  graphqlPort: z.coerce.number().int().positive().default(4000),
  entityPackageName: z.union([
    z.string(),
    z.record(z.string(), z.string())
  ]).default('mj_generatedentities'),
  /**
   * Schema → npm package map for **peer** entity classes this emit does not generate
   * (cross-schema embedded records and related-record collections).
   *
   * This is a different knob from {@link entityPackageName} and {@link includeSchemas}:
   *
   * - `includeSchemas` — what this run generates
   * - string `entityPackageName` — the npm package this run writes those classes into
   * - Record `entityPackageName` — install-time host map; those schemas are also skipped
   *   for local generation ({@link getExternalEntitySchemas}). Do not overload it on an
   *   Open App under development: listing a sibling schema there would skip generating
   *   *this* app if you also listed your own schema, and converting a custom string
   *   `entityPackageName` into a Record silently re-routes every unmapped schema.
   * - `entityImportPackages` — where to `import { PeerEntity }` from when the peer's
   *   schema is not in this file
   *
   * Publishers (Open Apps under development) use string `entityPackageName` +
   * `includeSchemas` and must list sibling app schemas here. Hosts that already use
   * Record `entityPackageName` do not need this — that map is the fallback after this
   * one. Case-insensitive schema keys. Mapping a foreign schema to this emit's own
   * package is an error (that would self-import a class this file does not emit).
   *
   * @see resolveEntityImportPackage
   */
  entityImportPackages: z.record(z.string(), z.string()).optional(),

  verboseOutput: z.boolean().optional().default(false),

  /**
   * Number of metadata `INSERT` statements CodeGen joins into a single batched
   * round-trip when syncing newly-discovered entity fields into the metadata
   * tables (`createNewEntityFieldsFromSchema`). Each row's INSERT SQL is
   * unchanged and conflict-guarded; this knob only controls how many are
   * terminated, joined, and sent — plus logged to the migration file — per DB
   * round-trip.
   *
   * Larger values mean fewer round-trips but a larger SQL string per batch;
   * smaller values trade throughput for smaller batches. These are independent
   * statements (not a multi-row `VALUES`), so no SQL Server row/parameter limit
   * bounds the value. Defaults to 250, a good balance on large-schema installs
   * (thousands of tables). Applies to both SQL Server and PostgreSQL.
   */
  metadataInsertBatchSize: z.coerce.number().int().positive().default(250),
});

/**
 * Default CodeGen configuration - provides sensible defaults for all CodeGen settings.
 * These defaults can be overridden in user's mj.config.cjs file.
 *
 * Database connection settings come from environment variables.
 */
const _DEFAULT_DB_PLATFORM = resolveDbPlatformFromEnv() ?? 'sqlserver';
const _IS_PG_DEFAULT = _DEFAULT_DB_PLATFORM === 'postgresql';

/**
 * Tracks which `<pgEnv>:<ssEnv>` precedence pairs have already emitted a
 * `console.warn`. Both {@link _resolveConnEnv} (runs at module load) and
 * {@link applyPlatformDependentEnvVars} (runs after the user config merge,
 * plus again on every `initializeConfig()` call) can detect the same env-var
 * divergence and would otherwise warn 2–3 times for one config issue. The
 * set lives at module scope so it survives across both helpers' invocations
 * within the same process.
 *
 * Exported solely so tests can reset the dedup state between cases — production
 * code never mutates this set directly.
 */
export const WarnedEnvPrecedencePairs = new Set<string>();

/** @deprecated Use {@link WarnedEnvPrecedencePairs}. */
export const _warnedEnvPrecedencePairs = WarnedEnvPrecedencePairs;
/**
 * Resolve a connection field from PG_*-prefixed env vars when `dbPlatform`
 * defaults to PostgreSQL, falling back to the SQL-Server-style env var name
 * and then a baseline default. Keeps env-var precedence inside `configInfo`
 * (one resolution layer) rather than scattered through provider code.
 *
 * When both env vars are set on a PG-default config AND they differ, emits a
 * one-line `console.warn` recording which one is winning. Continues using the
 * `PG_*` value (precedence is intentional) — the warning just makes the
 * override visible. Uses `console.warn` (not `LogWarning`) because this runs
 * at module-load time, before the logging module is wired.
 */
function _resolveConnEnv(pgName: string, ssName: string, fallback: string): string {
  const pgVal = _IS_PG_DEFAULT ? process.env[pgName] : undefined;
  const ssVal = process.env[ssName];
  const pairKey = `${pgName}:${ssName}`;
  if (
    _IS_PG_DEFAULT &&
    pgVal !== undefined &&
    ssVal !== undefined &&
    pgVal !== ssVal &&
    !WarnedEnvPrecedencePairs.has(pairKey)
  ) {
    WarnedEnvPrecedencePairs.add(pairKey);
    // eslint-disable-next-line no-console
    console.warn(
      `[codegen-lib] ${pgName}=${pgVal} takes precedence over ${ssName}=${ssVal} on a PostgreSQL-default config. ` +
        `Set only one to silence this warning, or set them to the same value.`,
    );
  }
  return pgVal ?? ssVal ?? fallback;
}

/**
 * Apply PG_*-prefixed env-var precedence *after* the user's `mj.config.cjs` has
 * been merged into the config. Closes a gap left by {@link _resolveConnEnv}:
 * that helper is locked to `_IS_PG_DEFAULT` (env-only), so a user who sets
 * `dbPlatform: 'postgresql'` in `mj.config.cjs` (no `DB_PLATFORM` env var) but
 * supplies the host via `PG_HOST` would have `PG_HOST` silently ignored and
 * connect to `localhost`. The pre-refactor code used
 * `process.env.PG_HOST ?? configInfo.dbHost` unconditionally inside
 * `setupPostgreSQLDataSource()`, so PG_* always won — this helper restores that
 * behavior at the config layer.
 *
 * Mutates `config` in place. PG_* env vars only override fields the user did NOT
 * explicitly set in `mj.config.cjs` (passed via `userConfig`); explicit user
 * values always win. A `console.warn` records the precedence whenever a PG_*
 * env var and its DB_* counterpart are both set and differ.
 */
export function ApplyPlatformDependentEnvVars(config: ConfigInfo, userConfig: Partial<ConfigInfo>): void {
  if (config.dbPlatform !== 'postgresql') return;

  const overrides: ReadonlyArray<{
    readonly pgEnv: string;
    readonly ssEnv: string;
    readonly userValue: unknown;
    readonly apply: (value: string) => void;
  }> = [
    { pgEnv: 'PG_HOST',     ssEnv: 'DB_HOST',                userValue: userConfig.dbHost,          apply: (v) => { config.dbHost = v; } },
    { pgEnv: 'PG_PORT',     ssEnv: 'DB_PORT',                userValue: userConfig.dbPort,          apply: (v) => { const parsed = parseInt(v, 10); if (!isNaN(parsed)) config.dbPort = parsed; } },
    { pgEnv: 'PG_DATABASE', ssEnv: 'DB_DATABASE',            userValue: userConfig.dbDatabase,      apply: (v) => { config.dbDatabase = v; } },
    { pgEnv: 'PG_USERNAME', ssEnv: 'CODEGEN_DB_USERNAME',    userValue: userConfig.codeGenLogin,    apply: (v) => { config.codeGenLogin = v; } },
    { pgEnv: 'PG_PASSWORD', ssEnv: 'CODEGEN_DB_PASSWORD',    userValue: userConfig.codeGenPassword, apply: (v) => { config.codeGenPassword = v; } },
  ];

  for (const { pgEnv, ssEnv, userValue, apply } of overrides) {
    const pgVal = process.env[pgEnv];
    if (pgVal === undefined) continue;
    if (userValue !== undefined) continue;
    const ssVal = process.env[ssEnv];
    const pairKey = `${pgEnv}:${ssEnv}`;
    if (ssVal !== undefined && ssVal !== pgVal && !WarnedEnvPrecedencePairs.has(pairKey)) {
      WarnedEnvPrecedencePairs.add(pairKey);
      // eslint-disable-next-line no-console
      console.warn(
        `[codegen-lib] ${pgEnv}=${pgVal} takes precedence over ${ssEnv}=${ssVal} on a PostgreSQL config. ` +
          `Set only one to silence this warning, or set them to the same value.`,
      );
    }
    apply(pgVal);
  }
}

/** @deprecated Use {@link ApplyPlatformDependentEnvVars}. */
export function applyPlatformDependentEnvVars(config: ConfigInfo, userConfig: Partial<ConfigInfo>): void {
  return ApplyPlatformDependentEnvVars(config, userConfig);
}

export const DEFAULT_CODEGEN_CONFIG: Partial<ConfigInfo> = {
  // Database connection settings (from environment variables). For PostgreSQL,
  // the PG_HOST / PG_PORT / PG_DATABASE / PG_USERNAME / PG_PASSWORD env vars
  // take precedence over their DB_* / CODEGEN_DB_* counterparts so existing
  // PG-targeted .env files keep working without changes.
  //
  // KEEP IN SYNC: the same five PG_*/DB_*/CODEGEN_DB_* pairs are re-applied
  // post-merge by `applyPlatformDependentEnvVars()` (below). When the user
  // sets `dbPlatform: 'postgresql'` in `mj.config.cjs` (no env var),
  // `_IS_PG_DEFAULT` is false here so the PG_* arg of `_resolveConnEnv` is
  // ignored — `applyPlatformDependentEnvVars` runs after the user config
  // is merged and re-applies the PG_* precedence. If you add a new
  // PG_*/DB_* pair, update BOTH the `_resolveConnEnv(...)` call on the
  // appropriate field below AND the `overrides` table in
  // `applyPlatformDependentEnvVars`.
  dbPlatform: _DEFAULT_DB_PLATFORM,
  dbHost: _resolveConnEnv('PG_HOST', 'DB_HOST', 'localhost'),
  dbPort: parseInt(_resolveConnEnv('PG_PORT', 'DB_PORT', _IS_PG_DEFAULT ? '5432' : '1433'), 10),
  dbDatabase: _resolveConnEnv('PG_DATABASE', 'DB_DATABASE', ''),
  codeGenLogin: _resolveConnEnv('PG_USERNAME', 'CODEGEN_DB_USERNAME', ''),
  codeGenPassword: _resolveConnEnv('PG_PASSWORD', 'CODEGEN_DB_PASSWORD', ''),
  dbInstanceName: process.env.DB_INSTANCE_NAME,
  dbTrustServerCertificate: (process.env.DB_TRUST_SERVER_CERTIFICATE?.trim()
    ? process.env.DB_TRUST_SERVER_CERTIFICATE
    : undefined) as 'Y' | 'N' | undefined,
  dbRequestTimeout: process.env.MJ_CODEGEN_REQUEST_TIMEOUT
    ? parseInt(process.env.MJ_CODEGEN_REQUEST_TIMEOUT, 10)
    : undefined,
  mjCoreSchema: '__mj',
  graphqlPort: 4000,
  verboseOutput: false,
  metadataDirectory: './metadata',
  trackUserAuditColumns: false,
  userAuditColumnsNullable: true,

  settings: [
    { name: 'mj_core_schema', value: '__mj' },
    { name: 'skip_database_generation', value: false },
    { name: 'skip_file_generation', value: false },
    { name: 'recompile_mj_views', value: true },
    { name: 'auto_index_foreign_keys', value: true },
  ],
  logging: {
    log: true,
    logFile: 'codegen.output.log',
    console: true,
  },
  newEntityDefaults: {
    TrackRecordChanges: true,
    AuditRecordAccess: false,
    AuditViewRuns: false,
    AllowAllRowsAPI: false,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    AllowUserSearchAPI: true,
    AllowCaching: false,
    CascadeDeletes: false,
    UserViewMaxRows: 1000,
    AddToApplicationWithSchemaName: true,
    IncludeFirstNFieldsAsDefaultInView: 5,
    PermissionDefaults: {
      AutoAddPermissionsForNewEntities: true,
      Permissions: [
        { RoleName: 'Developer', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
        { RoleName: 'Integration', CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      ],
    },
    PermissionDefaultsBySchema: [],
    NameRulesBySchema: [
      {
        SchemaName: '${mj_core_schema}',
        EntityNamePrefix: 'MJ: ',
        EntityNameSuffix: '',
      },
    ],
    AllowCachingBySchema: [
      { SchemaName: '${mj_core_schema}', AllowCaching: true },
    ],
  },
  newEntityRelationshipDefaults: {
    AutomaticallyCreateRelationships: true,
    CreateOneToManyRelationships: true,
  },
  newSchemaDefaults: {
    CreateNewApplicationWithSchemaName: true,
    ApplicationRoleDefaults: {
      AutoAddRolesForNewApplications: true,
      Roles: [
        { RoleName: 'UI', CanAccess: true, CanAdmin: false },
        { RoleName: 'Developer', CanAccess: true, CanAdmin: true },
        { RoleName: 'Integration', CanAccess: true, CanAdmin: false },
      ],
    },
  },
  excludeSchemas: ['sys', 'staging', '__mj'],
  excludeTables: [
    { schema: '%', table: 'sys%' },
    { schema: '%', table: 'flyway_schema_history' },
    { schema: '%', table: 'UserEffectivePrincipal' },
    { schema: '%', table: 'SystemEvent' }
  ],
  customSQLScripts: [],
  dbSchemaJSONOutput: {
    excludeEntities: [],
    excludeSchemas: ['sys', 'staging', 'dbo'],
    bundles: [{ name: '_Core_Apps', schemas: [], excludeSchemas: ['__mj'], excludeEntities: [] }],
  },
  integrityChecks: {
    enabled: true,
    entityFieldsSequenceCheck: true,
  },
  advancedGeneration: {
    enableAdvancedGeneration: true,
    allowFullTextSearchAutoUpdate: false,
    batchSize: 5,
    // Kept in step with advancedGenerationSchema's own defaults. This literal is what a workspace
    // with no advancedGeneration section gets, so a bound missing here is a bound that silently
    // does not apply on exactly the config-less runs that most need it.
    callTimeoutMS: 90_000,
    stallFailureCircuitThreshold: 3,
    maxRunCostUSD: 0,
    smartFieldDecisionMode: 'Prompt',
    features: CopyDefaultAdvancedGenerationFeatures(),
  },
  SQLOutput: {
    enabled: true,
    folderPath: './migrations/v5/',
    appendToFile: true,
    convertCoreSchemaToFlywayMigrationFile: true,
    omitRecurringScriptsFromLog: true,
  },
  forceRegeneration: {
    enabled: false,
    baseViews: false,
    spCreate: false,
    spUpdate: false,
    spDelete: false,
    allStoredProcedures: false,
    indexes: false,
    fullTextSearch: false,
  },
};

/**
 * Current working directory for the code generation process
 */
export let CurrentWorkingDirectory: string = process.cwd();

export {
  /** @deprecated Use {@link CurrentWorkingDirectory} instead. */
  CurrentWorkingDirectory as currentWorkingDirectory,
};

/**
 * Merge user config with DEFAULT_CODEGEN_CONFIG.
 * Database settings come from user config or environment variables.
 */
const mergedConfig = configSearchResult?.config
  ? mergeConfigs(DEFAULT_CODEGEN_CONFIG, configSearchResult.config)
  : DEFAULT_CODEGEN_CONFIG;

/** Parse and validate the merged configuration */
const configParsing = ConfigInfoSchema.safeParse(mergedConfig);
// Don't log errors at module load - commands that need config will validate explicitly
// if (!configParsing.success) {
//   LogError('Error parsing config file', null, JSON.stringify(configParsing.error.issues, null, 2));
// }

// Re-apply PG_* env precedence now that the user's `mj.config.cjs` has been
// merged in — handles the case where `dbPlatform: 'postgresql'` was set in the
// config file (not via env), which `_resolveConnEnv()` could not have known
// about at the moment it built DEFAULT_CODEGEN_CONFIG.
if (configParsing.data) {
  ApplyPlatformDependentEnvVars(configParsing.data, configSearchResult?.config ?? {});
  if (configParsing.data.dbTrustServerCertificate === undefined) {
    configParsing.data.dbTrustServerCertificate = configParsing.data.dbPlatform === 'postgresql' ? 'N' : 'Y';
  }
}

/**
 * Parsed configuration object with fallback to empty object if parsing fails
 */
export const configInfo = configParsing.data ?? ({} as ConfigInfo);  // case-violation-ok-legacy-back-compat: the PascalCase name is already taken in this scope
/**
 * Destructured commonly used configuration values
 */
export const { mjCoreSchema, dbDatabase } = configInfo;

/**
 * Initializes configuration from the specified working directory
 * @param cwd The current working directory to search for config files
 * @returns Parsed configuration object
 * @throws Error if no configuration is found
 */
export function InitializeConfig(cwd: string): ConfigInfo {
  CurrentWorkingDirectory = cwd;

  const userConfigResult = explorer.search(CurrentWorkingDirectory);
  ConfigFilePath = userConfigResult?.filepath;
  const mergedConfig = userConfigResult?.config
    ? mergeConfigs(DEFAULT_CODEGEN_CONFIG, userConfigResult.config)
    : DEFAULT_CODEGEN_CONFIG;

  const maybeConfig = ConfigInfoSchema.safeParse(mergedConfig);
  if (!maybeConfig.success) {
    // Surface schema-validation failures so misconfiguration doesn't silently
    // fall through to an empty configInfo (which then crashes downstream with
    // confusing errors like "config.server is required" — see Bug #8/#9).
    LogError(
      `Error parsing mj.config.cjs - falling back to defaults. Schema issues:\n${JSON.stringify(maybeConfig.error.issues, null, 2)}`
    );
  }

  const config = maybeConfig.success ? maybeConfig.data : configInfo;

  if (config === undefined) {
    throw new Error('No configuration found');
  }

  // Re-apply PG_* env precedence now that the user's `mj.config.cjs` has been
  // merged in — handles the case where `dbPlatform: 'postgresql'` was set in
  // the config file (not via env), which `_resolveConnEnv()` could not have
  // known about at the moment it built DEFAULT_CODEGEN_CONFIG.
  ApplyPlatformDependentEnvVars(config, userConfigResult?.config ?? {});
  if (config.dbTrustServerCertificate === undefined) {
    if (config.dbPlatform === 'sqlserver') {
      config.dbTrustServerCertificate = 'Y';
      console.warn(
        '[SECURITY] DB_TRUST_SERVER_CERTIFICATE / dbTrustServerCertificate is unset; defaulting to true (\'Y\') on SQL Server in 6.3 for backwards compatibility. Set DB_TRUST_SERVER_CERTIFICATE=false for verified TLS; the unset default will flip to false in MJ v7.'
      );
    } else {
      config.dbTrustServerCertificate = 'N';
    }
  }

  // Update the module-level configInfo so that helpers like
  // resolveEntityPackageName(), resolveEntityImportPackage() and
  // getExternalEntitySchemas() see the config from the correct working
  // directory, not the stale one from initial module load.
  Object.assign(configInfo, config);

  if (process.env.MJ_CODEGEN_NO_AI === '1' || process.env.MJ_CODEGEN_NO_AI === 'true') {
    if (!configInfo.advancedGeneration) {
      (configInfo as { advancedGeneration: { enableAdvancedGeneration: boolean } }).advancedGeneration = { enableAdvancedGeneration: false };
    } else {
      configInfo.advancedGeneration.enableAdvancedGeneration = false;
    }
  }

  return config;
}

/** @deprecated Use {@link InitializeConfig}. */
export function initializeConfig(cwd: string): ConfigInfo {
  return InitializeConfig(cwd);
}

/** Environment variable that overrides the configured `additionalSchemaInfo` path. */
export const ADDITIONAL_SCHEMA_INFO_PATH_ENV = 'RSU_ADDITIONAL_SCHEMA_INFO_PATH';

/**
 * Inputs to {@link ResolveAdditionalSchemaInfoPathFrom}. Kept separate from module state so
 * the resolution rule can be tested and reused without a loaded config.
 */
export interface AdditionalSchemaInfoPathInputs {
  /** The `additionalSchemaInfo` value from mj.config, if any. */
  ConfiguredPath?: string;
  /** Absolute path of the mj.config file the value came from, if one was found. */
  ConfigFilePath?: string;
  /** Value of `RSU_ADDITIONAL_SCHEMA_INFO_PATH`, if set. */
  EnvOverride?: string;
  /** Directory relative paths fall back to when there is no config file (env override, or no config file found). */
  WorkingDirectory: string;
}

/**
 * Resolves the additionalSchemaInfo path to an absolute path (#5858).
 *
 * Order: the `RSU_ADDITIONAL_SCHEMA_INFO_PATH` env override (relative values resolve against
 * the working directory), then the configured path, resolved against the directory of the
 * mj.config file that declared it (or the working directory when no file was found).
 * Absolute paths are kept as-is. Returns undefined when neither is set.
 *
 * Resolving against the config file's directory, not process.cwd(), is what keeps the RSU
 * writer and the CodeGen reader on the same file when they start in different directories.
 */
export function ResolveAdditionalSchemaInfoPathFrom(inputs: AdditionalSchemaInfoPathInputs): string | undefined {
  const envOverride = inputs.EnvOverride?.trim();
  if (envOverride) {
    return path.resolve(inputs.WorkingDirectory, envOverride);
  }
  const configured = inputs.ConfiguredPath?.trim();
  if (!configured) {
    return undefined;
  }
  const baseDir = inputs.ConfigFilePath ? path.dirname(inputs.ConfigFilePath) : inputs.WorkingDirectory;
  return path.resolve(baseDir, configured);
}

/**
 * The absolute additionalSchemaInfo path CodeGen reads and RSU writes, from the loaded config
 * (see {@link ResolveAdditionalSchemaInfoPathFrom}). Undefined when not configured.
 */
export function ResolveAdditionalSchemaInfoPath(): string | undefined {
  return ResolveAdditionalSchemaInfoPathFrom({
    ConfiguredPath: configInfo.additionalSchemaInfo,
    ConfigFilePath,
    EnvOverride: process.env[ADDITIONAL_SCHEMA_INFO_PATH_ENV],
    WorkingDirectory: CurrentWorkingDirectory,
  });
}

/**
 * Gets the output directory for a specific generation type
 * @param type The type of output (e.g., 'SQL', 'Angular')
 * @param useLocalDirectoryIfMissing Whether to use a local directory if config is missing
 * @returns The output directory path or null if not found
 */
export function OutputDir(type: string, useLocalDirectoryIfMissing: boolean): string | null {
  const outputInfo = configInfo.output.find((o) => o.type.trim().toUpperCase() === type.trim().toUpperCase());
  if (outputInfo) {
    if (outputInfo.appendOutputCode && outputInfo.appendOutputCode === true && configInfo.outputCode)
      return path.join(CurrentWorkingDirectory, outputInfo.directory, configInfo.outputCode);
    else return path.join(CurrentWorkingDirectory, outputInfo.directory);
  } else {
    if (useLocalDirectoryIfMissing) {
      logStatus('>>> No output directory found for type: ' + type + ' within config file, using local directory instead');
      return path.join(CurrentWorkingDirectory, 'output', type);
    } else return null;
  }
}

/** @deprecated Use {@link OutputDir}. */
export function outputDir(type: string, useLocalDirectoryIfMissing: boolean): string | null {
  return OutputDir(type, useLocalDirectoryIfMissing);
}

/**
 * Gets the output options for a specific generation type
 * @param type The type of output
 * @returns Array of output options or null if not found
 */
export function OutputOptions(type: string): OutputOptionInfo[] | null {
  const outputInfo = configInfo.output.find((o) => o.type.trim().toUpperCase() === type.trim().toUpperCase());
  if (outputInfo) {
    return outputInfo.options!;
  } else {
    return null;
  }
}

/** @deprecated Use {@link OutputOptions}. */
export function outputOptions(type: string): OutputOptionInfo[] | null {
  return OutputOptions(type);
}

/**
 * Gets a specific output option value for a generation type
 * @param type The type of output
 * @param optionName The name of the option to retrieve
 * @param defaultValue Default value if option is not found
 * @returns The option value or default value
 */
export function OutputOptionValue(type: string, optionName: string, defaultValue?: any): any {
  const outputInfo = configInfo.output?.find((o) => o.type.trim().toUpperCase() === type.trim().toUpperCase());
  if (outputInfo && outputInfo.options) {
    const theOption = outputInfo.options.find((o) => o.name.trim().toUpperCase() === optionName.trim().toUpperCase());
    if (theOption) return theOption.value;
    else return defaultValue;
  } else {
    return defaultValue;
  }
}

/** @deprecated Use {@link OutputOptionValue}. */
export function outputOptionValue(type: string, optionName: string, defaultValue?: any): any {
  return OutputOptionValue(type, optionName, defaultValue);
}

/**
 * Gets commands configured to run at a specific time
 * @param when When the commands should run (e.g., 'before', 'after')
 * @returns Array of commands to execute
 */
export function Commands(when: string): CommandInfo[] {
  if (process.env.MJ_CODEGEN_SKIP_COMMANDS === '1' || process.env.MJ_CODEGEN_SKIP_COMMANDS === 'true') {
    return [];
  }
  return configInfo.commands.filter((c) => c.when.trim().toUpperCase() === when.trim().toUpperCase());
}

/** @deprecated Use {@link Commands}. */
export function commands(when: string): CommandInfo[] {
  return Commands(when);
}
/**
 * Gets custom SQL scripts configured to run at a specific time
 * @param when When the scripts should run
 * @returns Array of SQL scripts to execute
 */
export function CustomSqlScripts(when: string): CustomSQLScript[] {
  return configInfo.customSQLScripts.filter((c) => c.when.trim().toUpperCase() === when.trim().toUpperCase());
}

/** @deprecated Use {@link CustomSqlScripts}. */
export function customSqlScripts(when: string): CustomSQLScript[] {
  return CustomSqlScripts(when);
}

/**
 * Gets a specific setting by name
 * @param settingName The name of the setting to retrieve
 * @returns The setting object
 */
export function GetSetting(settingName: string): SettingInfo {
  return configInfo.settings.find((s) => s.name.trim().toUpperCase() === settingName.trim().toUpperCase())!;
}

/** @deprecated Use {@link GetSetting}. */
export function getSetting(settingName: string): SettingInfo {
  return GetSetting(settingName);
}

/**
 * Gets the value of a specific setting
 * @param settingName The name of the setting
 * @param defaultValue Default value if setting is not found
 * @returns The setting value or default value
 */
export function GetSettingValue(settingName: string, defaultValue?: any): any {
  const setting = GetSetting(settingName);
  if (setting) return setting.value;
  else return defaultValue;
}

/** @deprecated Use {@link GetSettingValue}. */
export function getSettingValue(settingName: string, defaultValue?: any): any {
  return GetSettingValue(settingName, defaultValue);
}

/**
 * Checks if automatic indexing of foreign keys is enabled.
 *
 * **Defaults to `true` when the `auto_index_foreign_keys` setting is absent.**
 * Config *absence* must be the safe choice here: neither SQL Server nor PostgreSQL
 * auto-indexes FK columns, yet MJ leans on them heavily — generated base views join
 * FK relationships, `RunView` filters on them, and CodeGen emits cascade-delete logic
 * that walks children by FK. A missing FK index therefore degrades silently and is
 * very hard for a customer to diagnose (it looks like "MJ is slow", not "an index is
 * missing"), whereas a surplus index is cheap and trivially reversible (`DROP INDEX`).
 *
 * This previously defaulted to `false`, which meant any deployment that never set the
 * setting explicitly — including distribution installs — generated no FK indexes at all.
 *
 * @returns True if auto-indexing is enabled (the default), false only if explicitly disabled
 */
export function AutoIndexForeignKeys(): boolean {
  const keyName = 'auto_index_foreign_keys';
  const setting = GetSetting(keyName);
  if (setting) return <boolean>setting.value;
  else return true;
}

/** @deprecated Use {@link AutoIndexForeignKeys}. */
export function autoIndexForeignKeys(): boolean {
  return AutoIndexForeignKeys();
}

/**
 * Checks if automatic indexing of SOFT primary keys is enabled.
 *
 * **Defaults to `true` when the `auto_index_soft_primary_keys` setting is absent**, for the
 * same reason as {@link autoIndexForeignKeys} and then some: nothing else in the stack can
 * ever create these indexes.
 *
 * A soft primary key is a PK that exists only in metadata — `IsPrimaryKey` and
 * `IsSoftPrimaryKey` are both set, and the table carries NO `PRIMARY KEY` constraint and no
 * unique index. Integration tables are built this way deliberately: their keys are *inferred*
 * from naming and streamed-data statistics, so enforcing one would reject valid rows the
 * moment an inference is wrong.
 *
 * The cost of that choice is that the table is a heap, and MJ's own write path pays it on
 * every single record. A create calls `InnerLoad` on the key to see whether the record already
 * exists; a genuinely new record finds nothing; and a not-found lookup cannot short-circuit,
 * so it scans the ENTIRE table before concluding the row is absent. Every create scans the
 * whole table, the table grows, and the scan grows with it — the throughput of a sync decays
 * as it runs, which reads as "the vendor is slow" rather than "an index is missing".
 *
 * Three separate mechanisms each declined to cover this:
 *   - the integration DDL generator emits the table with no index on the key columns
 *   - {@link autoIndexForeignKeys} covers foreign keys only, and explicitly SKIPS primary keys
 *     on the reasoning that "a primary key is already covered by its own index" — true for a
 *     real PK, false by definition for a soft one
 *   - the missing-index probe reads `sys.foreign_keys`, and these tables have no physical FK
 *     constraints, so it can never flag them
 *
 * Hence a separate setting rather than reusing the FK flag: an operator who has opinions about
 * foreign-key indexing has not thereby expressed an opinion about the engine's own hot path.
 *
 * @returns True if soft-PK auto-indexing is enabled (the default), false only if explicitly disabled
 */
export function AutoIndexSoftPrimaryKeys(): boolean {
  const keyName = 'auto_index_soft_primary_keys';
  const setting = GetSetting(keyName);
  if (setting) return <boolean>setting.value;
  else return true;
}

/** @deprecated Use {@link AutoIndexSoftPrimaryKeys}. */
export function autoIndexSoftPrimaryKeys(): boolean {
  return AutoIndexSoftPrimaryKeys();
}

/**
 * Case-insensitive lookup in a schema → npm package map. Empty values are treated as
 * missing so a typo `''` cannot silently emit `from ''`.
 */
function lookupSchemaPackage(map: Record<string, string> | undefined | null, schemaName: string): string | undefined {
  if (!map || typeof map !== 'object') {
    return undefined;
  }
  const lower = schemaName.toLowerCase();
  const match = Object.keys(map).find((k) => k.toLowerCase() === lower);
  if (!match) {
    return undefined;
  }
  const value = map[match];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function coreSchemaFromConfig(cfg: ConfigInfo): string {
  if (cfg.mjCoreSchema && String(cfg.mjCoreSchema).trim()) {
    return String(cfg.mjCoreSchema).trim();
  }
  try {
    const fromFn = typeof MjCoreSchema === 'function' ? MjCoreSchema() : MjCoreSchema;
    if (fromFn && String(fromFn).trim()) {
      return String(fromFn).trim();
    }
  } catch {
    // settings missing in some unit tests
  }
  return '__mj';
}

/**
 * Resolves the entity package name for a given database schema.
 *
 * When `entityPackageName` is a plain string (legacy/default), all non-core schemas
 * use that single package. When it is a `Record<string, string>`, each schema is
 * mapped to its own package (used by OpenApp **hosts** with multiple installed apps).
 *
 * Do **not** use this for peer-class imports on generated subclasses (embeds,
 * related-record collections). String form returns this emit's package for every
 * schema, which is the self-import bug Open App publishers hit. Use
 * {@link resolveEntityImportPackage} for that.
 *
 * @param schemaName The database schema name of the entity
 * @param config     Optional config override; falls back to the module-level configInfo
 * @returns The npm package name to use for importing entities from this schema
 */
export function ResolveEntityPackageName(schemaName: string, config?: ConfigInfo): string {
  const cfg = config ?? configInfo;
  const epn = cfg.entityPackageName;
  if (typeof epn === 'string') {
    return epn || 'mj_generatedentities';
  }
  return lookupSchemaPackage(epn, schemaName) || 'mj_generatedentities';
}

/** @deprecated Use {@link ResolveEntityPackageName}. */
export function resolveEntityPackageName(schemaName: string, config?: ConfigInfo): string {
  return ResolveEntityPackageName(schemaName, config);
}

/**
 * The npm package this CodeGen emit writes entity subclasses into.
 *
 * String `entityPackageName` is that package. Record form is the install-time host
 * map (those keys are also skipped for local generation); this emit's package is
 * the owning schema's entry, or `mj_generatedentities` when the owning schema is
 * not mapped.
 */
export function ThisEmitEntityPackageName(owningSchema: string, config?: ConfigInfo): string {
  const cfg = config ?? configInfo;
  const epn = cfg.entityPackageName;
  if (typeof epn === 'string') {
    return epn.trim() || 'mj_generatedentities';
  }
  return lookupSchemaPackage(epn, owningSchema) || 'mj_generatedentities';
}

/** @deprecated Use {@link ThisEmitEntityPackageName}. */
export function thisEmitEntityPackageName(owningSchema: string, config?: ConfigInfo): string {
  return ThisEmitEntityPackageName(owningSchema, config);
}

/**
 * Resolves the npm package to import a **peer** entity class from — embeds and
 * related-record collections whose class is not being emitted in this file.
 *
 * Generation scope (`includeSchemas`) and this emit's package (string
 * `entityPackageName`) are deliberately not reused as the import map. A string
 * `entityPackageName` means "classes this run emits live in this package"; using
 * it for a foreign schema is how Open App publishers used to self-import
 * `@mj-biz-apps/orders-entities` for a Common Address embed.
 *
 * Resolution, in order:
 * 1. Core schema (`mjCoreSchema` / `__mj`) → `@memberjunction/core-entities`
 * 2. Same schema as the owning entity → this emit's package (same-schema peers
 *    not in the current file, e.g. skipped PK-less entities)
 * 3. `entityImportPackages` schema → npm map (publisher / Open App under development)
 * 4. Record-form `entityPackageName` (install-time host map — fallback only)
 * 5. Otherwise throw. Never silently fall back to the local package for a
 *    foreign schema, and never emit a self-import of this emit's package for a
 *    foreign schema even if the map says so.
 *
 * @param relatedSchema Schema of the peer being imported
 * @param owningSchema  Schema of the entity currently being generated
 * @param config        Optional config override; falls back to module-level configInfo
 */
export function ResolveEntityImportPackage(
  relatedSchema: string,
  owningSchema: string,
  config?: ConfigInfo,
): string {
  const cfg = config ?? configInfo;
  const related = (relatedSchema ?? '').trim();
  const owning = (owningSchema ?? '').trim();
  if (!related) {
    throw new Error(
      `[CodeGen] entity import: related entity has an empty SchemaName while generating schema '${owning || '(unknown)'}'.`,
    );
  }
  if (!owning) {
    throw new Error(
      `[CodeGen] entity import: owning entity has an empty SchemaName (related schema '${related}').`,
    );
  }

  const core = coreSchemaFromConfig(cfg).toLowerCase();
  if (related.toLowerCase() === core) {
    return '@memberjunction/core-entities';
  }

  const localPackage = ThisEmitEntityPackageName(owning, cfg);

  if (related.toLowerCase() === owning.toLowerCase()) {
    return localPackage;
  }

  const fromImportMap = lookupSchemaPackage(cfg.entityImportPackages, related);
  const epn = cfg.entityPackageName;
  const fromHostMap = typeof epn === 'object' && epn ? lookupSchemaPackage(epn, related) : undefined;
  const resolved = fromImportMap || fromHostMap;

  if (resolved) {
    if (resolved === localPackage) {
      throw new Error(
        `[CodeGen] entity import: schema '${related}' is mapped to '${resolved}', which is this emit's own package ` +
        `('${localPackage}') while generating '${owning}'. Foreign-schema peers must come from THEIR npm package. ` +
        `includeSchemas already decided this emit does not generate '${related}'. Do not list that schema in ` +
        `entityImportPackages (or entityPackageName) with this emit's package name.`,
      );
    }
    return resolved;
  }

  const stringForm = typeof epn === 'string';
  throw new Error(
    `[CodeGen] entity import: cannot import entity classes from schema '${related}' while generating '${owning}'. ` +
    `'${related}' is not listed in entityImportPackages` +
    (stringForm
      ? ` (and entityPackageName is the string '${localPackage}', which is this emit's package — not a schema map)`
      : ` or the entityPackageName schema map`) +
    `. Add to mj.config.cjs:\n` +
    `  entityImportPackages: {\n    '${related}': '<npm-package-that-exports-these-entity-classes>',\n  }\n` +
    `includeSchemas controls what this emit generates. String entityPackageName is this emit's npm package. ` +
    `Do not map '${related}' to '${localPackage}'.`,
  );
}

/** @deprecated Use {@link ResolveEntityImportPackage}. */
export function resolveEntityImportPackage(
  relatedSchema: string,
  owningSchema: string,
  config?: ConfigInfo,
): string {
  return ResolveEntityImportPackage(relatedSchema, owningSchema, config);
}

/**
 * Returns all schema names that have an explicit external entity package mapping.
 * These schemas should be skipped during local entity subclass generation because
 * their entities are provided by an installed OpenApp npm package.
 */
export function GetExternalEntitySchemas(config?: ConfigInfo): string[] {
  const cfg = config ?? configInfo;
  const epn = cfg.entityPackageName;
  if (typeof epn === 'string') {
    return [];
  }
  return Object.keys(epn);
}

/** @deprecated Use {@link GetExternalEntitySchemas}. */
export function getExternalEntitySchemas(config?: ConfigInfo): string[] {
  return GetExternalEntitySchemas(config);
}

/**
 * Maximum length allowed for database index names
 */
export const MAX_INDEX_NAME_LENGTH = 128;

/**
 * Gets the MemberJunction core schema name from configuration
 * @returns The core schema name (typically '__mj')
 */
export function MjCoreSchema(): string {
  return GetSetting('mj_core_schema').value;
}

/** @deprecated Use {@link MjCoreSchema}. */
export function mj_core_schema(): string {
  return MjCoreSchema();
}

/**
 * Returns the configured database platform.
 * Defaults to 'sqlserver' when the user config does not specify one.
 */
export function DbPlatform(): DatabasePlatform {
  return configInfo.dbPlatform;
}

/** @deprecated Use {@link DbPlatform}. */
export function dbPlatform(): DatabasePlatform {
  return DbPlatform();
}

/**
 * Environment switch that keeps advanced (AI) generation ON for in-process CodeGen runs. Absent, or any
 * value other than '1', means an in-process run turns it off for its duration.
 */
export const IN_PROCESS_ADVANCED_GENERATION_ENV = 'RSU_CODEGEN_ADVANCED_GENERATION';

/**
 * Applies the in-process CodeGen policy for advanced generation to `config` and returns a function that
 * puts the previous value back.
 *
 * In-process CodeGen is the runtime schema-update path: a connector's tables are created while a
 * customer watches a progress screen. The CLI's full AI profile is the wrong thing to run there. Every
 * new entity and field goes through several LLM round trips, so the step's duration becomes the LLM
 * provider's failover behaviour rather than the schema's size (one 27-table connector spent hours in
 * it), and a model that answers the name prompt with `-1` puts the whole table at risk. So an in-process
 * run disables advanced generation unless the operator opts back in with
 * RSU_CODEGEN_ADVANCED_GENERATION=1. Table-derived names and descriptions are what the runtime path
 * produces; the AI profile stays available to the CLI, which reads the same config untouched.
 */
export function ApplyInProcessAdvancedGenerationPolicy(
  config: ConfigInfo,
  env: NodeJS.ProcessEnv = process.env
): { disabled: boolean; restore: () => void } {
  const noop = { disabled: false, restore: (): void => undefined };
  if (env[IN_PROCESS_ADVANCED_GENERATION_ENV] === '1') {
    return noop;
  }
  const section = config.advancedGeneration;
  if (!section || section.enableAdvancedGeneration !== true) {
    return noop;
  }
  section.enableAdvancedGeneration = false;
  return {
    disabled: true,
    restore: (): void => {
      section.enableAdvancedGeneration = true;
    },
  };
}

/** @deprecated Use {@link ApplyInProcessAdvancedGenerationPolicy}. */
export function applyInProcessAdvancedGenerationPolicy(
  config: ConfigInfo,
  env: NodeJS.ProcessEnv = process.env
): { disabled: boolean; restore: () => void } {
  return ApplyInProcessAdvancedGenerationPolicy(config, env);
}
