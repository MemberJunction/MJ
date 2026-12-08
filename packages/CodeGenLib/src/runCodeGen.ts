/**
 * Main orchestrator for the MemberJunction code generation process.
 * Coordinates all aspects of code generation including database schema analysis,
 * metadata management, SQL generation, TypeScript entities, Angular components,
 * GraphQL resolvers, and more.
 * 
 * Supports both SQL Server and PostgreSQL database platforms via the dbPlatform configuration.
 */

import path from 'path';
import { GraphQLServerGeneratorBase } from './Misc/graphql_server_codegen';
import { SQLCodeGenBase, EntitiesNotInExcludedSchemas } from './Database/sql_codegen';
import { SQLPassFailureSummary, UnhealedSQLPassFailures } from './Database/sqlPassFailures';
import { EntitySubClassGeneratorBase } from './Misc/entity_subclasses_codegen';
import { ManageMetadataBase } from './Database/manage-metadata';
import { ApplyIncludeSchemaScope } from './Database/schema-scope';
import { PartitionEntitiesByOutputDirectory } from './Config/schema-output';
import { OutputDir, Commands, configInfo, ConfigFilePath, CurrentWorkingDirectory, GetSettingValue, DbPlatform, GetExternalEntitySchemas, InitializeConfig, CommandInfo, ApplyInProcessAdvancedGenerationPolicy, IN_PROCESS_ADVANCED_GENERATION_ENV, FindUnknownAdvancedGenerationFeatures, KNOWN_ADVANCED_GENERATION_FEATURES } from './Config/config';
import { ResolveDirtySchemasForEmit, SchemaKey, SchemaEmitOptions } from './Misc/schema-emit';
import { ComputeSchemaFingerprints, ReadSchemaFingerprints, SchemaFingerprintStorePath, SchemasWithChangedMetadata, WriteSchemaFingerprints } from './Misc/schema-fingerprint';
import { EmitStats } from './Misc/emit-stats';
import { logError, logStatus, LogWarning, StartSpinner, UpdateSpinner, SucceedSpinner, FailSpinner, WarnSpinner } from './Misc/status_logging';
import { CodeGenReporter } from './Misc/codegen-reporter';
import * as MJ from '@memberjunction/core';
import { RunCommandsBase, CommandExecutionResult, FormatCommandFailureDetail } from './Misc/runCommand';
import { DBSchemaGeneratorBase } from './Database/dbSchema';
import { AngularClientGeneratorBase } from './Angular/angular-codegen';
import { CreateNewUserBase } from './Misc/createNewUser';
import { MJGlobal } from '@memberjunction/global';
import { ActionSubClassGeneratorBase } from './Misc/action_subclasses_codegen';
import { RemoteOperationGeneratorBase, ResolveRemoteOperationSchema } from './Misc/remote_operations_codegen';
import { TypedQueryCodeGenQueriesFromEngine, TypedQueryGeneratorBase } from './Misc/typed_query_codegen';
import { MJRemoteOperationEntity, QueryEngine } from '@memberjunction/core-entities';
import { SQLLogging } from './Misc/sql_logging';
import { CodeGenConnection, CodeGenDatabaseProvider, DataSourceResult as ProviderDataSourceResult, ResolveCodeGenDatabaseProvider } from './Database/codeGenDatabaseProvider';
import { SystemIntegrityBase } from './Misc/system_integrity';
import { ReconcileFieldLevelSecurity } from './Database/reconcileFieldLevelSecurity';
import { CheckDBLoginRLSExemption, ReconcileRLSEnforcement } from './Database/reconcileRLSEnforcement';
import { RunQueryRebindPass } from './Database/queryRebindPass';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import { UserInfo } from '@memberjunction/core';
// Type-only import — erased at runtime, so it adds no load cost to the heavy index.
import type { MJCLIResult } from '@memberjunction/cli-core';

// Import pre-built MJ class registrations manifest (covers all @memberjunction/* packages)
import '@memberjunction/server-bootstrap-lite/mj-class-registrations';

/** Extract core schema name from configuration */
const { mjCoreSchema } = configInfo;

// `DataSourceResult` lives on `CodeGenDatabaseProvider` now and is re-exported
// from the package root via `./Database/codeGenDatabaseProvider`. Importing it
// here as `ProviderDataSourceResult` keeps the type available to the
// orchestrator without creating a duplicate-name re-export at the index level.
type DataSourceResult = ProviderDataSourceResult;

/**
 * Failure context for the SQL generation/execution pass. Named so the CRUD self-heal can clear
 * exactly this entry when it repaired every failure the pass recorded.
 */
const SQL_PASS_FAILURE_CONTEXT = 'SQL_PASS';

/**
 * Main orchestrator class for the MemberJunction code generation process.
 */
/**
 * Counts validators by identity (`entityName|functionName`, entity compared case-insensitively),
 * so a validator regenerated or loaded twice is reported once.
 */
export function CountDistinctValidators(validators: ReadonlyArray<{ entityName: string; functionName: string }>): number {
  return new Set(validators.map((v) => `${v.entityName.toLowerCase()}|${v.functionName}`)).size;
}

export class RunCodeGenBase {
  /**
   * The entities the post-run CRUD validator expects routines for: IncludeInAPI and in scope. An
   * out-of-scope schema's routines belong to another run (#3384).
   */
  public static CRUDValidationBaseline<T extends { IncludeInAPI: boolean; SchemaName: string }>(entities: T[], excludeSchemas: string[] | undefined): T[] {
    return EntitiesNotInExcludedSchemas(entities.filter(e => e.IncludeInAPI), excludeSchemas ?? []);
  }

  /**
   * Every step failure captured during a pipeline run: BEFORE/AFTER commands, SQL scripts,
   * metadata management, the SQL pass, validators, file generation and integrity checks.
   * The pipeline runs every step to the end, then fails (success=false, non-zero exit) with
   * this full list, instead of stopping at the first failure or logging and reporting success.
   */
  protected commandFailures: Array<{ context: string; message: string }> = [];

  /** Records a step failure for the end-of-run list, and logs it now. */
  protected RecordStepFailure(context: string, message: string): void {
    this.commandFailures.push({ context, message });
    logError(`${context}: ${message}`);
    CodeGenReporter.Instance.note(`${context}: ${message}`);
  }

  /**
   * Where the CORE typed-query file imports `DefineTypedQuery` from. That file is generated into
   * `@memberjunction/core-entities` (`src/generated/queries/`), which defines `DefineTypedQuery` in
   * `src/custom/typedQuery.ts`; a package cannot import its own name, so the import is relative.
   */
  public static CoreTypedQueryDefinerModule = '../../custom/typedQuery.js';

  /**
   * True when a CORE file-generation pass has no in-scope entities, so it must not run (#3384). Those
   * passes rewrite whole files from the entity list, so running one on an empty list (the core schema
   * left out of `includeSchemas`, or excluded) would empty its output. The skip is logged as a warning.
   * @param passLabel name of the pass, for the log
   * @param entities the pass's scope-narrowed entity list
   */
  public static SkipEmptyCorePass(passLabel: string, entities: ReadonlyArray<MJ.EntityInfo>): boolean {
    if (entities.length > 0) {
      return false;
    }
    LogWarning(`Skipping ${passLabel}: no in-scope core entities (the core schema is excluded or not in includeSchemas); existing output left unchanged`);
    return true;
  }

  /**
   * Formats the end-of-run failure list. Returns an empty string when there are none.
   */
  public static FormatStepFailures(failures: ReadonlyArray<{ context: string; message: string }>): string {
    if (failures.length === 0) return '';
    const lines = failures.map((f, i) => `  ${i + 1}. [${f.context}] ${f.message}`);
    return `CodeGen finished with ${failures.length} failure${failures.length === 1 ? '' : 's'}:\n${lines.join('\n')}`;
  }

  /**
   * Record any failed entries from a BEFORE/AFTER command batch, paired by index.
   *
   * Returns just this batch's failures. Callers log what they get back rather than walking
   * `commandFailures`, which accumulates across phases — iterating the whole array in the
   * AFTER handler re-logged every BEFORE failure a second time.
   */
  protected recordCommandFailures(
    phase: string,
    cmds: CommandInfo[],
    results: CommandExecutionResult[],
  ): Array<{ context: string; message: string }> {
    const recorded: Array<{ context: string; message: string }> = [];
    results.forEach((r, i) => {
      if (!r.success) {
        const cmd = cmds[i];
        const cmdText = cmd ? [cmd.command, ...(cmd.args ?? [])].join(' ').trim() : `command #${i + 1}`;
        const detail = FormatCommandFailureDetail(r);
        const failure = {
          context: `${phase} command`,
          message: detail ? `\`${cmdText}\` failed: ${detail}` : `\`${cmdText}\` failed`,
        };
        this.commandFailures.push(failure);
        recorded.push(failure);
      }
    });
    return recorded;
  }

  /**
   * Acquire the per-platform data source for a CodeGen run.
   *
   * Dispatches via `MJGlobal.Instance.ClassFactory.CreateInstance(CodeGenDatabaseProvider, platform)`
   * — the same factory pattern used elsewhere in CodeGen (see e.g.
   * `manage-metadata.ts`'s `get dbProvider()`). The actual pool / provider /
   * user-loading lives on the resolved subclass's `SetupDataSource()`
   * method, so adding a new platform means registering a new provider, not
   * touching the orchestrator.
   *
   * Throws when no provider is registered for `configInfo.dbPlatform` —
   * `ClassFactory.CreateInstance` returns the abstract base on a missed
   * lookup, so we disambiguate by constructor identity.
   */
  public async SetupDataSource(): Promise<DataSourceResult> {
    return ResolveCodeGenDatabaseProvider(DbPlatform()).SetupDataSource();
  }

  /** @deprecated Use {@link SetupDataSource}. */
  public async setupDataSource(): Promise<DataSourceResult> {
    return this.SetupDataSource();
  }

  /**
   * Main entry point for the complete code generation process.
   */
  /**
   * Run CodeGen in-process with an existing data source.
   * Does NOT create a new DB connection or call process.exit().
   * Designed for use by RuntimeSchemaManager inside a running MJAPI process.
   */
  public async RunInProcess(dataSource: DataSourceResult, skipDatabaseGeneration: boolean = false, workingDirectory?: string, skipFileGeneration: boolean = false): Promise<boolean> {
    try {
      // Re-initialize config from the specified working directory (e.g. repo root)
      // so CodeGen picks up the correct mj.config.cjs with output directories
      if (workingDirectory) {
        InitializeConfig(workingDirectory);
      }
      // Drop the process-static soft-PK/FK cache so this run re-reads additionalSchemaInfo from disk.
      // RSU rewrites that file (WriteAdditionalSchemaInfo) immediately before invoking this in-process
      // runner, so without this a connector's first ApplyAll reads a PRE-write cached config → its tables
      // are seen as PK-less → entities are skipped ("No primary key found") → 0 rows sync until an MJAPI
      // restart. In-process path only; the CLI Run() keeps load-once. Deterministic — no mtime/TOCTOU.
      ManageMetadataBase.invalidateSoftPKFKConfigCache();
      // In-process runs are the runtime schema-update path, where the CLI's full AI profile turns a
      // minutes-class step into an hours-class one and a bad AI answer can drop a table. Off unless the
      // operator opts in; see applyInProcessAdvancedGenerationPolicy for the reasoning.
      const advancedGeneration = ApplyInProcessAdvancedGenerationPolicy(configInfo);
      if (advancedGeneration.disabled) {
        logStatus(`In-process CodeGen: advanced (AI) generation is off for this run; set ${IN_PROCESS_ADVANCED_GENERATION_ENV}=1 to keep it on`);
      }
      try {
        return await this.executeCodeGenPipeline(dataSource, skipDatabaseGeneration, skipFileGeneration);
      } finally {
        advancedGeneration.restore();
      }
    } catch (e) {
      logError('In-process CodeGen failed: ' + e);
      return false;
    }
  }

  public async Run(skipDatabaseGeneration: boolean = false, skipFileGeneration: boolean = false) {
    // Preserve the original process-exiting behavior for callers that expect it
    // (e.g. SchemaEngine's generated runner). The structured variant below does
    // the actual work and never exits, so the pluggable CLI can emit a result.
    const result = await this.RunWithResult(skipDatabaseGeneration, skipFileGeneration);
    process.exit(result.success ? 0 : 1);
  }

  /**
   * Run CodeGen and return a structured {@link MJCLIResult} instead of calling
   * `process.exit()`. Used by the pluggable `mj codegen` plugin so the runtime
   * host can render the result per `--format` before the CLI exits.
   */
  public async RunWithResult(skipDatabaseGeneration: boolean = false, skipFileGeneration: boolean = false): Promise<MJCLIResult> {
    const startMs = Date.now();
    try {
      const startTime = new Date();
      const platform = DbPlatform();
      StartSpinner('Starting MemberJunction CodeGen (' + platform + ') @ ' + startTime.toLocaleString());

      const dataSource = await this.SetupDataSource();
      const success = await this.executeCodeGenPipeline(dataSource, skipDatabaseGeneration, skipFileGeneration);

      let entityCount = 0;
      try {
        entityCount = new MJ.Metadata().Entities.length;
      } catch {
        // Metadata may be unavailable on a hard failure — leave count at 0.
      }

      // Prefer specific BEFORE/AFTER command failures when present; fall back to a
      // generic message for any other (non-command) pipeline failure.
      const errors = success
        ? []
        : this.commandFailures.length > 0
          ? this.commandFailures
          : [{ message: 'CodeGen pipeline reported a failure — see the log output above for detail.' }];

      return {
        success,
        command: 'codegen',
        durationSeconds: (Date.now() - startMs) / 1000,
        data: {
          entityCount,
          skippedDb: skipDatabaseGeneration || GetSettingValue('skip_database_generation', false),
          skippedFiles: skipFileGeneration || GetSettingValue('skip_file_generation', false),
        },
        errors,
      };
    } catch (e) {
      const message = e instanceof Error ? (e.stack ?? e.message) : String(e);
      FailSpinner('CodeGen failed: ' + e);
      logError(message);
      return {
        success: false,
        command: 'codegen',
        durationSeconds: (Date.now() - startMs) / 1000,
        errors: [{ message: e instanceof Error ? e.message : String(e) }],
      };
    }
  }

  /**
   * Core CodeGen pipeline logic shared by Run() and RunInProcess().
   * Accepts an existing data source — does NOT create connections or call process.exit().
   */
  protected async executeCodeGenPipeline(dataSource: DataSourceResult, skipDatabaseGeneration: boolean = false, skipFileGeneration: boolean = false): Promise<boolean> {
      const { provider, connection: conn, currentUser } = dataSource;
      const startTime = new Date();
      ManageMetadataBase.clearFieldTracking();
      ManageMetadataBase.ClearFieldShapeChanges();
      const reporter = CodeGenReporter.Instance;
      reporter.startRun();
      reporter.mark('platform', DbPlatform());
      reporter.mark('skipDB', skipDatabaseGeneration || GetSettingValue('skip_database_generation', false));
      let pipelineSuccess = true;
      this.commandFailures = [];
      // Saved queries the re-bind pass could not refresh. Warnings only: never a step failure.
      let queryRebindWarnings: readonly string[] = [];

     try {
      const md = await reporter.phase('loadMetadata', async () => {
        const m = new MJ.Metadata();
        if (m.Entities.length === 0) {
          throw new Error('No entities found in metadata');
        }
        logStatus('Loaded ' + m.Entities.length + ' entities from metadata');

        if (configInfo.advancedGeneration?.enableAdvancedGeneration) {
          StartSpinner('Initializing AI Engine for advanced generation...');
          await AIEngine.Instance.Config(false, currentUser);
          SucceedSpinner('AI Engine initialized');
          for (const name of FindUnknownAdvancedGenerationFeatures(configInfo.advancedGeneration.features)) {
            LogWarning(`advancedGeneration.features: CodeGen does not read a feature named '${name}', so it has no effect. Known features: ${KNOWN_ADVANCED_GENERATION_FEATURES.join(', ')}.`);
          }
        }
        return m;
      });

      // Secondary application of the opt-in `includeSchemas` scope, against the schemas present in
      // metadata. The authoritative pass runs inside ManageMetadataBase.manageMetadata against the
      // DATABASE's schema list (it is the one that can see never-before-seen schemas); this one exists
      // so the scope still applies on the `--skipdb` path, which skips manageMetadata entirely but
      // still generates files from configInfo.excludeSchemas. applyIncludeSchemaScope is idempotent, so
      // running both is safe and the second pass is a no-op when the first already ran.
      ApplyIncludeSchemaScope(Array.from(new Set(md.Entities.map((e) => e.SchemaName))), configInfo);

      const runCommandsObject = MJGlobal.Instance.ClassFactory.CreateInstance<RunCommandsBase>(RunCommandsBase)!;
      const sqlCodeGenObject = MJGlobal.Instance.ClassFactory.CreateInstance<SQLCodeGenBase>(SQLCodeGenBase)!;

      const skipDB = skipDatabaseGeneration || GetSettingValue('skip_database_generation', false);
      if (!skipDB) {
        // W2: Refuse running CodeGen against a database with active MJ RLS policies (or when
        // rlsEnforcement is configured to enable policies) unless the connected database login is
        // exempt (member of mj_rls_bypass or PG BYPASSRLS).
        const rlsPlatform: 'sqlserver' | 'postgresql' = DbPlatform() === 'postgresql' ? 'postgresql' : 'sqlserver';
        const rlsEnabling =
          (configInfo.rlsEnforcement?.mode ?? 'sensitive') !== 'off' ||
          Object.values(configInfo.rlsEnforcement?.entityOverrides ?? {}).some((v) => v === 'on');
        const rlsBypassCheck = await CheckDBLoginRLSExemption(
          conn,
          rlsPlatform,
          configInfo.rlsEnforcement?.bypassRoleName ?? 'mj_rls_bypass',
          {
            RequireExemptionEvenWithoutPolicies: rlsEnabling,
            CoreSchemaName: configInfo.mjCoreSchema ?? '__mj',
          }
        );
        if ((rlsBypassCheck.HasActivePolicies || rlsEnabling) && !rlsBypassCheck.IsLoginExempt) {
          const msg = rlsBypassCheck.ErrorMessage ?? 'CodeGen DB login is not exempt from Row-Level Security policies.';
          logError(`ERROR: ${msg}`);
          this.RecordStepFailure('RLS_BYPASS_LOGIN_REQUIRED', msg);
          return false;
        }
        StartSpinner('Handling SQL Script Execution, Metadata Maintenance, and SQL Object Generation...');
        SQLLogging.initSQLLogging();

        const beforeCommands = Commands('BEFORE');
        if (beforeCommands && beforeCommands.length > 0) {
          UpdateSpinner('Executing BEFORE commands...');
          const results = await runCommandsObject.runCommands(beforeCommands);
          if (results.some((r) => !r.success)) {
            logError('ERROR running one or more BEFORE commands');
            const recorded = this.recordCommandFailures('BEFORE', beforeCommands, results);
            pipelineSuccess = false;
            for (const failure of recorded) {
              logError(failure.message);
              reporter.note(failure.message);
            }
          }
        }

        UpdateSpinner('Executing before-all SQL Scripts...');
        if (!(await sqlCodeGenObject.runCustomSQLScripts(conn, 'before-all'))) {
          this.RecordStepFailure('BEFORE_ALL_SQL', 'One or more before-all SQL scripts failed');
          pipelineSuccess = false;
        }

        const newUserSetup = configInfo.newUserSetup;
        if (newUserSetup) {
          UpdateSpinner('Setting up new user...');
          const newUserObject = MJGlobal.Instance.ClassFactory.CreateInstance<CreateNewUserBase>(CreateNewUserBase)!;
          const result = await newUserObject.createNewUser(newUserSetup);
          if (!result.Success) {
            if (result.Severity === 'error') {
              this.RecordStepFailure('NEW_USER_SETUP', result.Message);
              pipelineSuccess = false;
            } else {
              LogWarning('Warning: (New User Setup) ' + result.Message);
            }
          }
        }

        const manageMD = MJGlobal.Instance.ClassFactory.CreateInstance<ManageMetadataBase>(ManageMetadataBase)!;
        UpdateSpinner('Managing Metadata...');
        const metadataSuccess = await reporter.phase('manageMetadata', () => manageMD.manageMetadata(conn, currentUser));
        // Refresh in-memory metadata UNCONDITIONALLY after manageMetadata, even when it returned
        // false. manageMetadata can return false on non-fatal sub-failures (e.g. failed validator
        // generation for one CHECK constraint) while still having created/updated EntityField
        // rows for newly-discovered entities. Skipping Refresh here causes the SQL-gen entity
        // loop to use stale snapshots and silently drop CRUD for those entities — Bug 1 in the
        // 3-bug chain, observed first-run on PG for entities like SystemEvent.
        await this.refreshMetadataAfterManageMetadata(provider);
        if (!metadataSuccess) {
          FailSpinner('ERROR managing metadata (refresh applied; downstream will use latest available state)');
          this.RecordStepFailure('MANAGE_METADATA', 'Metadata management reported a failure; see the errors logged above');
          pipelineSuccess = false;
        } else {
          SucceedSpinner('Metadata management completed');
        }

        // Field-level security reconciliation. Runs AFTER the refresh above so it sees the
        // EntityField rows manageMetadata just created for newly-discovered columns: on an
        // FLS-enabled entity a field with no permission rows is DENIED, so a column added
        // without this step would be invisible to every user until something else reconciled.
        // It also removes rows orphaned by a dropped column or a revoked role.
        const flsOk = await reporter.phase('reconcileFieldPermissions', () => ReconcileFieldLevelSecurity(provider, currentUser));
        if (flsOk === false) {
          this.RecordStepFailure('FIELD_LEVEL_SECURITY', 'Field-level security reconciliation failed');
          pipelineSuccess = false;
        }

        const sqlOutputDir = OutputDir('SQL', true);
        let sqlGenerationSucceeded = true;
        if (sqlOutputDir) {
          StartSpinner('Managing SQL Scripts and Execution...');
          const sqlSuccess = await reporter.phase('manageSQLScriptsAndExecution', () =>
            sqlCodeGenObject.manageSQLScriptsAndExecution(conn, md.Entities, sqlOutputDir, currentUser),
          );
          if (!sqlSuccess) {
            FailSpinner('Error managing SQL scripts and execution');
            this.RecordStepFailure(SQL_PASS_FAILURE_CONTEXT, SQLPassFailureSummary(sqlCodeGenObject.SQLPassFailures));
            sqlGenerationSucceeded = false;
            pipelineSuccess = false;
          } else {
            SucceedSpinner('SQL scripts and execution completed');
            // Row-level security deterministic filter classification + rollout-gated DDL emission/execution.
            // Runs AFTER manageSQLScriptsAndExecution (so generated base views exist and are not overwritten)
            // and BEFORE SyncEntityIndexes (so newly created RLS indexes are recorded in the same pass).
            // Ships mode='off' by default so zero RLS DDL is generated or applied until opted in.
            const rlsResult = await reporter.phase('reconcileRLSEnforcement', () =>
              ReconcileRLSEnforcement(provider, currentUser, configInfo.rlsEnforcement, sqlOutputDir, conn, {
                AllowDropPolicies: false,
              }),
            );
            if (!rlsResult.Success) {
              this.RecordStepFailure('ROW_LEVEL_SECURITY', 'Row-level security classification/enforcement reconciliation failed');
              pipelineSuccess = false;
            }
            // Re-sync EntityIndex rows after SQL execution so any newly created
            // IDX_AUTO_MJ_FKEY_* and IDX_RLS_* indexes are recorded in the same CodeGen pass
            // (preserving warm-twice idempotency).
            const postSqlIndexSyncOk = await reporter.phase('syncEntityIndexesPostSql', () =>
              manageMD.SyncEntityIndexes(conn),
            );
            if (!postSqlIndexSyncOk) {
              this.RecordStepFailure('SYNC_ENTITY_INDEXES_POST_SQL', 'Post-SQL entity index sync failed');
              pipelineSuccess = false;
            }
          }
        } else {
          WarnSpinner('SQL output directory NOT found in config file, skipping...');
          const rlsClassifyOnly = await reporter.phase('reconcileRLSEnforcement', () =>
            ReconcileRLSEnforcement(provider, currentUser, { ...configInfo.rlsEnforcement, mode: 'off' }, null, null),
          );
          if (!rlsClassifyOnly.Success) {
            this.RecordStepFailure('ROW_LEVEL_SECURITY', 'Row-level security classification failed');
            pipelineSuccess = false;
          }
        }

        // Saved queries that read an entity whose columns changed shape in this run are re-bound
        // once the field sync (both passes) is complete; their SQL is never edited. The pass never
        // fails the run (nor does the metadata refresh it needs): what it could not refresh comes
        // back as warnings, repeated beside the final summary.
        const shapeChanges = ManageMetadataBase.FieldShapeChangedEntities;
        if (sqlGenerationSucceeded && shapeChanges.IDs.length + shapeChanges.Names.length > 0) {
          const rebind = await reporter.phase('queryRebind', () =>
            RunQueryRebindPass(provider, currentUser, () => this.refreshMetadataAfterManageMetadata(provider)),
          );
          queryRebindWarnings = rebind.Warnings;
        }

        // ── Post-run CRUD validator ─────────────────────────────────────────
        // Runs UNCONDITIONALLY even when the SQL pipeline reported failure so
        // we always surface the runtime impact: which entities are about to
        // crash on Save/Delete because their fn_create_*/spCreate*/etc.
        // weren't emitted. Historically, silent generation gaps (entity
        // dropped from the loop due to stale PK metadata, batch short-
        // circuit, etc.) reported "311 entities processed successfully"
        // while leaving CRUD broken — this validator is the safety net that
        // forces those gaps to halt the install pipeline.
        //
        // Strict by default. Set MJ_CODEGEN_SKIP_CRUD_VALIDATION=true to
        // opt out (e.g. for regen-only re-runs against a partially-built DB)
        // but the default behavior is to fail loudly and exit non-zero.
        const skipCRUDValidation = process.env.MJ_CODEGEN_SKIP_CRUD_VALIDATION === 'true';
        if (skipCRUDValidation) {
          LogWarning('Skipping post-CodeGen CRUD function validation (MJ_CODEGEN_SKIP_CRUD_VALIDATION=true)');
        } else {
          StartSpinner('Validating expected CRUD routines exist in database...');
          try {
            // Use the same baseline filter as manageSQLScriptsAndExecution: only
            // entities flagged IncludeInAPI=true and in scope (not in an excluded schema) are
            // expected to have routines. An out-of-scope schema's routines are another run's (#3384).
            const baseline = RunCodeGenBase.CRUDValidationBaseline(md.Entities, configInfo.excludeSchemas);
            let missing = await sqlCodeGenObject.DBProvider.validateExpectedCRUDFunctions(conn, baseline);

            // Self-heal pass: when the validator finds missing routines, the
            // root cause is almost always that a downstream view CASCADE-drop
            // earlier in this same codegen run took out the entity's CRUD
            // functions. Their .sql files were generated correctly to disk;
            // they just never got applied to the DB. Re-execute the phased
            // pipeline for the affected entities in-place rather than telling
            // the user to "run codegen again" — codegen converging in one
            // pass is a hard requirement on the PostgreSQL install path.
            if (missing.length > 0
                && typeof (sqlCodeGenObject.DBProvider as unknown as { executeEntityPhased?: unknown })
                    .executeEntityPhased === 'function') {
              logStatus(
                `Detected ${missing.length} missing CRUD routine(s) — re-emitting via phased executor before failing`
              );
              const missingByEntity = new Map<string, MJ.EntityInfo>();
              for (const m of missing) {
                const e = md.EntityByName(m.entity);
                if (e) missingByEntity.set(e.Name, e);
              }
              const healedEntityNames: string[] = [];
              for (const entity of missingByEntity.values()) {
                try {
                  const heal = await sqlCodeGenObject.executeEntityInPhases(conn, entity, undefined);
                  if (heal.success) healedEntityNames.push(entity.Name);
                  else logStatus(`Self-heal phased re-emit for ${entity.Name} failed in phase "${heal.phase ?? 'unknown'}": ${heal.error?.message ?? '(no message)'}`);
                } catch (heal) {
                  logStatus(
                    `Self-heal phased re-emit for ${entity.Name} threw: ${heal instanceof Error ? heal.message : String(heal)}`
                  );
                }
              }
              // Re-run validator after self-heal; if anything is still
              // missing, fall through to the hard error below.
              missing = await sqlCodeGenObject.DBProvider.validateExpectedCRUDFunctions(conn, baseline);
              if (missing.length === 0) {
                logStatus('Self-heal succeeded — all expected CRUD routines now exist');
                if (!sqlGenerationSucceeded) {
                  // The restored routines may be all the SQL pass got wrong — on a PostgreSQL first
                  // run a view CASCADE-drop leaves them missing and nothing else — and then the pass's
                  // failure is cleared, so pass 1 is the converged state instead of the user re-running
                  // CodeGen to see it pass. Anything the self-heal did not re-run (a script, a
                  // permissions file, another entity) keeps the failure, and the run exits non-zero.
                  // A failed pass with nothing recorded is a failure nobody can attribute — keep it.
                  const recorded = sqlCodeGenObject.SQLPassFailures;
                  const unhealed = UnhealedSQLPassFailures(recorded, healedEntityNames);
                  if (recorded.length > 0 && unhealed.length === 0) {
                    this.commandFailures = this.commandFailures.filter((f) => f.context !== SQL_PASS_FAILURE_CONTEXT);
                    sqlGenerationSucceeded = true;
                    pipelineSuccess = this.commandFailures.length === 0;
                  } else {
                    const list = unhealed.map((f) => `  - [${f.Step}] ${f.Message}`).join('\n');
                    logError(`The SQL pass also failed outside the restored CRUD routines, so its failure stands${list ? `:\n${list}` : '.'}`);
                  }
                }
              }
            }

            if (missing.length > 0) {
              const list = missing
                .map(m => `  - [${m.schema}] ${m.entity} → missing ${m.type} routine: ${m.expectedRoutine}`)
                .join('\n');
              FailSpinner(`Post-CodeGen CRUD validation FAILED: ${missing.length} expected routine(s) missing`);
              logError(
                `Post-CodeGen validation detected ${missing.length} CRUD routine(s) the runtime expects but the database is missing.\n` +
                  `These entities are configured (AllowCreateAPI/AllowUpdateAPI/AllowDeleteAPI=true) to expose mutations via the API,\n` +
                  `but the underlying database routine wasn't emitted/applied by CodeGen — runtime saves/deletes on these entities will throw:\n` +
                  `${list}\n\n` +
                  `Common causes:\n` +
                  `  • Earlier batch failure short-circuited later generation passes\n` +
                  `  • Stale entity-field metadata caused per-entity PK detection to fail\n` +
                  `  • Cascade-delete dependency analysis dropped entities silently\n` +
                  `Run codegen again on the same DB to see if the issue persists; if it does, this is a real generation bug.`
              );
              this.commandFailures.push({ context: 'CRUD_VALIDATION', message: `${missing.length} expected CRUD routine(s) missing:\n${list}` });
              pipelineSuccess = false;
            } else {
              SucceedSpinner(`Post-CodeGen CRUD validation passed (${md.Entities.length} entities checked)`);
            }
          } catch (e) {
            FailSpinner('Post-CodeGen CRUD validation errored');
            this.RecordStepFailure('CRUD_VALIDATION', `CRUD validator threw: ${e instanceof Error ? e.message : String(e)}`);
            pipelineSuccess = false;
          }
        }

        // Metadata/view coherence. The CRUD validator asks "can the runtime WRITE this
        // entity"; this asks the prior question — "can it READ it at all".
        //
        // A field the metadata declares but the base view does not produce makes every
        // read of that entity fail with `column "X" does not exist`. Grids render that
        // as an empty result rather than an error, so the entity looks like it holds no
        // data. Nothing else in the pipeline notices, and the condition is permanent for
        // any schema in `excludeSchemas` (CodeGen emits permissions only for those, so
        // there is no regeneration pass to repair the view) — which by convention
        // includes `__mj` on essentially every install.
        //
        // Reported, not fatal, by default: existing installs may already carry this drift
        // and failing their next codegen run would be worse than telling them about it.
        // Set MJ_CODEGEN_STRICT_FIELD_RESOLUTION=true to make it a hard gate; that is the
        // intended default once fleets are clean.
        try {
          StartSpinner('Validating entity fields resolve against their base views...');
          const baseline = md.Entities.filter(e => e.IncludeInAPI);
          const gaps = await sqlCodeGenObject.DBProvider.validateEntityFieldsResolve(conn, baseline);
          if (gaps.length > 0) {
            const affected = new Set(gaps.map(g => `${g.schema}.${g.entity}`));
            const list = gaps
              .map(g => `  - [${g.schema}] ${g.entity} → ${g.baseView} does not produce "${g.field}"${g.isVirtual ? ' (virtual)' : ''}`)
              .join('\n');
            const strict = process.env.MJ_CODEGEN_STRICT_FIELD_RESOLUTION === 'true';
            const summary =
              `${gaps.length} declared field(s) across ${affected.size} entity(ies) are not produced by their base view.\n` +
              `Every read of these entities fails with 'column ... does not exist'. A grid shows that as\n` +
              `"no data" rather than an error, so the entity appears empty while its table is full.\n` +
              `${list}\n\n` +
              `Cause: a migration added the column to the base TABLE and registered the EntityField, but did\n` +
              `not rebuild the base VIEW. For schemas listed in excludeSchemas (typically __mj) CodeGen never\n` +
              `regenerates the view, so this does not self-heal.\n` +
              `Fix: rebuild the affected base view(s). PostgreSQL permits appending columns in place via\n` +
              `CREATE OR REPLACE VIEW, so no DROP/CASCADE is required.`;
            if (strict) {
              FailSpinner(`Field-resolution validation FAILED: ${gaps.length} unreadable field(s)`);
              this.RecordStepFailure('FIELD_RESOLUTION', summary);
              pipelineSuccess = false;
            } else {
              WarnSpinner(`Field-resolution validation found ${gaps.length} unreadable field(s)`);
              LogWarning(summary);
            }
          } else {
            SucceedSpinner('Entity fields all resolve against their base views');
          }
        } catch (e) {
          // Never fail the run on the validator's own error — it is a reporter.
          WarnSpinner('Field-resolution validation could not run');
          LogWarning(`Field-resolution validator threw: ${e instanceof Error ? e.message : String(e)}`);
        }
        // An upstream SQL-pipeline failure stays recorded (SQL_PASS_FAILURE_CONTEXT) even if the
        // validators passed: a green validator just means whatever DID get generated is
        // consistent; it doesn't whitewash an upstream batch error. The run continues so every
        // later step's failures are reported too.
        if (!sqlGenerationSucceeded) {
          pipelineSuccess = false;
        }
      } else {
        WarnSpinner('Skipping database generation (skip_database_generation = true)');
      }

      // Persisted validators must reach file generation on EVERY path, not just the skip-DB one.
      //
      // File generation below runs for both branches, but `ManageMetadataBase.generatedValidators`
      // — which `GenerateValidateFunction` reads to emit each entity's `Validate()` override — was
      // only populated here, inside the `else`. On the database-generation path the sole source was
      // `runValidationGeneration`, which needs AI. So a FULL `mj codegen --no-ai` emitted the entity
      // subclasses as though no validators existed and silently DELETED every committed
      // `Validate()` override — not "declined to add new ones", removed the existing ones.
      //
      // That is not hypothetical: it is how v6.1.0-edge.5's 56 overrides disappeared in 197fdf8376
      // ("100% CodeGen idempotency, field change tracking, and churn elimination"), a full
      // regeneration whose commit message and changeset mention validation nowhere. The
      // `codegen-drift` CI gate then locked the loss in, because it runs `codegen --no-ai` and
      // requires the committed file to match that lossy output.
      //
      // Loading unconditionally is safe on the AI path too: `GenerateValidateFunction` already
      // deduplicates by `functionName` over a deterministic sort, so a validator both freshly
      // generated and read back from `GeneratedCode` yields one emission, not two.
      const manageMD = MJGlobal.Instance.ClassFactory.CreateInstance<ManageMetadataBase>(ManageMetadataBase)!;
      StartSpinner('Checking/Loading AI Generated Code from Metadata...');
      const metadataSuccess = await reporter.phase('loadGeneratedCode', () => manageMD.loadGeneratedCode(conn, currentUser));
      if (!metadataSuccess) {
        FailSpinner('ERROR checking/loading AI Generated Code from Metadata');
        // File generation is skipped below: emitting without the loaded validators would delete
        // every committed Validate() override (see above).
        this.RecordStepFailure('LOAD_GENERATED_CODE', 'Loading AI generated code from metadata failed; file generation was skipped');
        pipelineSuccess = false;
      } else {
        // Report the COUNT, not just success. Loading zero validators is a legitimate state for a
        // database that has none, and an invisible catastrophe for one that has plenty: file
        // generation emits each entity as though it had no `Validate()` override, silently deleting
        // whatever was committed. Both times that regression shipped, the log said exactly this
        // line and nothing else. A number here makes the next one visible in CI output.
        const loadedValidators = CountDistinctValidators(ManageMetadataBase.generatedValidators);
        SucceedSpinner(`AI Generated Code loaded from Metadata (${loadedValidators} validator${loadedValidators === 1 ? '' : 's'})`);
      }

      const skipFiles = skipFileGeneration || GetSettingValue('skip_file_generation', false);
      if (skipFiles) {
        WarnSpinner('Skipping file generation (skip_file_generation = true)');
        SQLLogging.finishSQLLogging();
      } else if (!metadataSuccess) {
        SQLLogging.finishSQLLogging();
      } else if (!(await this.runFileGenerationPhase(conn, currentUser, md, skipDB))) {
        pipelineSuccess = false;
      }

      StartSpinner('Running system integrity checks...');
      // Three outcomes, not two. `SystemIntegrityBase.ClassifyResults` owns the distinction and is
      // unit-tested; this block only reports it. The third case is `none-ran`: `RunIntegrityChecks`
      // runs only the checks whose `Enabled` is true, so it returns `[]` when they are configured
      // off, and ticking green there is a green tick over nothing measured — the same defect as
      // discarding the results, one line further along, and the likelier one, since turning a check
      // off is the obvious way to quiet it.
      const integrityOutcome = SystemIntegrityBase.ClassifyResults(
        await SystemIntegrityBase.RunIntegrityChecks(conn, true),
      );
      switch (integrityOutcome.Kind) {
        case 'none-ran': {
          // A warning, not a failure: disabling the checks is a legitimate, deliberate
          // configuration and failing on it would break every repo that has made that choice. The
          // `reporter.note` is what carries it into the structured run report, which a spinner line
          // does not reach.
          const msg =
            'No system integrity checks ran — integrityChecks.enabled / integrityChecks.entityFieldsSequenceCheck is false. Nothing was verified.';
          WarnSpinner(msg);
          reporter.note(msg);
          break;
        }
        case 'failed': {
          // Name the failing checks in the spinner line rather than counting them: the spinner is
          // what survives in non-verbose output, and a bare "2 check(s) failed" sends the reader
          // back to the full log to learn which two.
          FailSpinner(
            `System integrity checks FAILED: ${integrityOutcome.Failures.map((f) => f.Name).join(', ')}`,
          );
          pipelineSuccess = false;
          for (const failure of integrityOutcome.Failures) {
            this.RecordStepFailure('INTEGRITY_CHECK', `Integrity check '${failure.Name}' failed: ${failure.Message}`);
          }
          break;
        }
        case 'passed':
          SucceedSpinner(
            `System integrity checks completed (${integrityOutcome.Count} check${integrityOutcome.Count === 1 ? '' : 's'})`,
          );
          break;
      }

      const afterCommands = Commands('AFTER');
      if (afterCommands && afterCommands.length > 0) {
        StartSpinner('Executing AFTER commands...');
        const results = await runCommandsObject.runCommands(afterCommands);
        if (results.some((r) => !r.success)) {
          FailSpinner('ERROR running one or more AFTER commands');
          const recorded = this.recordCommandFailures('AFTER', afterCommands, results);
          pipelineSuccess = false;
          for (const failure of recorded) {
            logError(failure.message);
            reporter.note(failure.message);
          }
        }
        else SucceedSpinner('AFTER commands completed');
      }

      if (!skipDB) {
        StartSpinner('Executing after-all SQL Scripts...');
        if (!(await sqlCodeGenObject.runCustomSQLScripts(conn, 'after-all'))) {
          FailSpinner('ERROR running after-all SQL Scripts');
          this.RecordStepFailure('AFTER_ALL_SQL', 'One or more after-all SQL scripts failed');
          pipelineSuccess = false;
        } else SucceedSpinner('After-all SQL Scripts completed');
      }

      const endTime = new Date();
      const totalSeconds = (endTime.getTime() - startTime.getTime()) / 1000;
      // Visible final summary (succeedSpinner persists a ✔ line in both verbose and
      // non-verbose modes). The detailed/timestamped form stays on logStatus for the
      // verbose log + report.
      // Any recorded step failure fails the run (success=false, exit 1) so it isn't silently
      // swallowed. A failure that set pipelineSuccess without recording a message still fails
      // it, with a generic entry so the list is never empty on a failed run.
      if (!pipelineSuccess && this.commandFailures.length === 0) {
        this.commandFailures.push({ context: 'PIPELINE', message: 'CodeGen pipeline reported a failure — see the log output above for detail.' });
      }
      pipelineSuccess = this.commandFailures.length === 0;
      if (queryRebindWarnings.length > 0) WarnSpinner(queryRebindWarnings.join('\n'));
      if (pipelineSuccess) {
        SucceedSpinner(`MJ CodeGen complete — ${md.Entities.length} entities in ${totalSeconds.toFixed(2)}s`);
        logStatus('MJ CodeGen Complete! ' + md.Entities.length + ' entities processed in ' + totalSeconds + 's @ ' + endTime.toLocaleString());
      } else {
        FailSpinner(`MJ CodeGen finished with ${this.commandFailures.length} failure(s) — ${md.Entities.length} entities in ${totalSeconds.toFixed(2)}s`);
        logError(RunCodeGenBase.FormatStepFailures(this.commandFailures));
      }
      return pipelineSuccess;
     } catch (err) {
       pipelineSuccess = false;
       throw err;
     } finally {
       try {
         reporter.counter('entitiesProcessed', new MJ.Metadata().Entities.length);
         reporter.counter('entitiesNew', ManageMetadataBase.newEntityList.length);
         reporter.counter('entitiesModified', ManageMetadataBase.modifiedEntityList.length);
         reporter.counter('fieldsNew', ManageMetadataBase.newFieldCount);
         reporter.counter('fieldsChanged', ManageMetadataBase.changedFieldCount);
         // EntitiesRequiringViewRegen is only defined on newer ManageMetadataBase
         // (added in search-geo-phase-3). Read defensively via property descriptor
         // so this compiles and runs against older versions too.
         const regen = (ManageMetadataBase as unknown as { EntitiesRequiringViewRegen?: { length: number } }).EntitiesRequiringViewRegen;
         if (regen) reporter.counter('entitiesRegenerated', regen.length);
       } catch { /* non-fatal */ }
       const { filePath } = await reporter.endRun(pipelineSuccess);
       if (filePath) logStatus('CodeGen report written: ' + filePath);
     }
  }

  /**
   * Refreshes every metadata provider the rest of the pipeline reads, once `manageMetadata` has written to
   * the database.
   *
   * There can be two. `provider` is the one this pipeline was handed, but SQL generation reads entities
   * through `new MJ.Metadata()` — the process's GLOBAL provider. The CLI creates one provider and makes it the
   * global one, so they are the same object and one refresh covers both. In-process (`RunInProcess`, the
   * runtime schema-update path) the host hands the pipeline a SEPARATE CodeGen-credential provider, and
   * refreshing only that one left SQL generation on whatever snapshot the host's timed refresh last took. The
   * entities `manageMetadata` had just given their soft primary keys still had none there, so every one of them
   * was skipped as "no primary key field in metadata" — tables and entity rows, but no base view and no CRUD
   * routines. Observed on a SQL Server tenant for 348 of 884 entities, on two consecutive runs.
   */
  private async refreshMetadataAfterManageMetadata(provider: MJ.IMetadataProvider): Promise<void> {
    await provider.Refresh();
    const hostProvider = MJ.Metadata.Provider; // global-provider-ok: SQL generation reads `new MJ.Metadata()`, which is this provider; in-process it is the host's, not `provider`
    if (hostProvider && hostProvider !== provider) {
      await hostProvider.Refresh();
    }
  }

  /**
   * Resolve dirty-schema emit options for one generator call.
   * `--skipdb` (files only) and `fileEmit.dirtySchemaOnly === false` rebuild
   * every schema; write-if-changed still keeps mtimes stable. A full run with
   * no new/modified entities yields an empty Set — the generator then only
   * writes schema files that are missing.
   *
   * A schema whose generator-relevant metadata changed since the last successful
   * emit is dirty too, whoever changed it ({@link MetadataChangedSchemas}) — CodeGen's
   * own new/modified lists only see what CodeGen's metadata pass changed.
   */
  protected buildSchemaEmitOptions(entities: MJ.EntityInfo[], skipDB: boolean): SchemaEmitOptions {
    const fileEmit = configInfo.fileEmit;
    return {
      dirtySchemas: ResolveDirtySchemasForEmit(
        entities,
        [...ManageMetadataBase.newEntityList, ...ManageMetadataBase.modifiedEntityList, ...ManageMetadataBase.EntitiesWithNewJSONValidators],
        skipDB,
        fileEmit?.dirtySchemaOnly !== false,
        [...ManageMetadataBase.deletedEntitySchemaList, ...this.MetadataChangedSchemas],
      ),
    };
  }

  /**
   * Schemas (lower-cased keys) whose generator-relevant metadata differs from the fingerprint
   * recorded after the last successful file-generation phase — see `Misc/schema-fingerprint`.
   * Set at the start of {@link runFileGenerationPhase}.
   */
  protected MetadataChangedSchemas: ReadonlySet<string> = new Set<string>();

  /** Where this project's schema fingerprints are recorded: beside its `mj.config`. */
  private schemaFingerprintStorePath(): string {
    return SchemaFingerprintStorePath(ConfigFilePath ? path.dirname(ConfigFilePath) : CurrentWorkingDirectory);
  }

  /**
   * Fingerprints the metadata every generator will read and marks the schemas that changed since
   * the last successful emit, so a metadata-only change (an entity setting written by `mj sync push`,
   * an admin edit) re-emits its schema even though CodeGen's own pass changed nothing there.
   */
  private detectMetadataChangedSchemas(entities: readonly MJ.EntityInfo[]): Map<string, string> {
    const fingerprints = ComputeSchemaFingerprints(entities);
    const previous = ReadSchemaFingerprints(this.schemaFingerprintStorePath());
    this.MetadataChangedSchemas = SchemasWithChangedMetadata(fingerprints, previous);
    if (this.MetadataChangedSchemas.size > 0 && configInfo.fileEmit?.dirtySchemaOnly !== false) {
      const label = previous ? 'metadata changed since the last emit' : 'no previous emit recorded';
      logStatus(`Schemas dirty because their ${label}: ${[...this.MetadataChangedSchemas].sort().join(', ')}`);
    }
    return fingerprints;
  }

  /** Records the fingerprints of a fully successful file-generation phase. */
  private recordMetadataFingerprints(fingerprints: ReadonlyMap<string, string>): void {
    const error = WriteSchemaFingerprints(this.schemaFingerprintStorePath(), fingerprints);
    if (error) {
      LogWarning(`Could not record schema metadata fingerprints (the next run re-emits every schema): ${error}`);
    }
  }

  /**
   * Runs the file-generation phase of CodeGen: GraphQL resolvers, entity
   * subclasses (core + non-core), Angular components, DB schema JSON, and
   * action subclasses. Extracted so the caller can skip this phase entirely
   * via `--skipfiles` / `skip_file_generation = true` without re-indenting
   * the existing generator logic.
   *
   * @returns true on success, false if any generator reported a fatal error.
   */
  protected async runFileGenerationPhase(
    conn: CodeGenConnection,
    currentUser: UserInfo,
    md: MJ.Metadata,
    skipDB: boolean,
  ): Promise<boolean> {
      const reporter = CodeGenReporter.Instance;
      // Every generator runs even after one fails, so the run reports all failures at once.
      let allSucceeded = true;
      EmitStats.Reset();
      const apiEntities = md.Entities.filter((e) => e.IncludeInAPI);
      const excludedSchemaNames = configInfo.excludeSchemas.map(s => SchemaKey(s));
      const includedEntities = apiEntities.filter(
        (e) => !excludedSchemaNames.includes(SchemaKey(e.SchemaName))
      );

      const excludedCount = apiEntities.length - includedEntities.length;
      if (excludedCount > 0) {
        const excludedBySchema = apiEntities
          .filter((e) => excludedSchemaNames.includes(SchemaKey(e.SchemaName)))
          .reduce((acc, e) => {
            const schema = (e.SchemaName ?? '').trim() || '(none)';
            acc[schema] = (acc[schema] || 0) + 1;
            return acc;
          }, {} as Record<string, number>);
        const schemaDetails = Object.entries(excludedBySchema)
          .map(([schema, count]) => schema + ': ' + count)
          .join(', ');
        logStatus('Excluded ' + excludedCount + ' entities from code generation by schema: ' + schemaDetails);
      }

      const metadataFingerprints = this.detectMetadataChangedSchemas(includedEntities);

      const coreEntities = includedEntities.filter(
        (e) => SchemaKey(e.SchemaName) === SchemaKey(mjCoreSchema)
      );
      const nonCoreEntities = includedEntities.filter(
        (e) => SchemaKey(e.SchemaName) !== SchemaKey(mjCoreSchema)
      );

      // Entities whose schemas are owned by OTHER packages (see entityPackageName map). They must be
      // excluded from every artifact this package emits — GraphQL ObjectTypes included. If two packages
      // both emit an ObjectType for the same entity, graphql-js rejects the unified schema at boot with
      // "Schema must contain uniquely named types but contains multiple types named ..." and the API
      // crash-loops.
      const externalSchemas = GetExternalEntitySchemas().map(s => s.toLowerCase());
      const localNonCoreEntities = externalSchemas.length > 0
        ? nonCoreEntities.filter(e => !externalSchemas.includes(SchemaKey(e.SchemaName)))
        : nonCoreEntities;

      const isVerbose = configInfo?.verboseOutput ?? false;
      if (!isVerbose) StartSpinner('Generating TypeScript code...');

      const graphQLCoreResolversOutputDir = OutputDir('GraphQLCoreEntityResolvers', false);
      if (graphQLCoreResolversOutputDir && !RunCodeGenBase.SkipEmptyCorePass('CORE GraphQL resolvers', coreEntities)) {
        if (isVerbose) StartSpinner('Generating CORE Entity GraphQL Resolver Code...');
        const graphQLGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<GraphQLServerGeneratorBase>(GraphQLServerGeneratorBase)!;
        const ok = await reporter.phase('generateGraphQLCore', async () =>
          graphQLGenerator.generateGraphQLServerCode(
            coreEntities,
            graphQLCoreResolversOutputDir,
            '@memberjunction/core-entities',
            true,
            this.buildSchemaEmitOptions(coreEntities, skipDB),
          ),
        );
        if (!ok) {
          FailSpinner('Error generating GraphQL server code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating CORE GraphQL server code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('CORE Entity GraphQL Resolver Code generated');
      }

      const graphqlOutputDir = OutputDir('GraphQLServer', true);
      if (graphqlOutputDir) {
        if (isVerbose) StartSpinner('Generating GraphQL Resolver Code...');
        const graphQLGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<GraphQLServerGeneratorBase>(GraphQLServerGeneratorBase)!;
        const entityPackageName = typeof configInfo.entityPackageName === 'string'
          ? (configInfo.entityPackageName || 'mj_generatedentities')
          : 'mj_generatedentities';
        const graphqlGroups = PartitionEntitiesByOutputDirectory(
          localNonCoreEntities,
          'GraphQLServer',
          graphqlOutputDir,
          configInfo.schemaOutput,
        );
        const ok = await reporter.phase('generateGraphQL', async () => {
          for (const [dir, group] of graphqlGroups) {
            const groupOk = graphQLGenerator.generateGraphQLServerCode(
              group,
              dir,
              entityPackageName,
              false,
              this.buildSchemaEmitOptions(group, skipDB),
            );
            if (!groupOk) {
              return false;
            }
          }
          return true;
        });
        if (!ok) {
          FailSpinner('Error generating GraphQL Resolver code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating GraphQL Resolver code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('GraphQL Resolver Code generated');
      } else if (isVerbose) WarnSpinner('GraphQL server output directory NOT found in config file, skipping...');

      const coreEntitySubClassOutputDir = OutputDir('CoreEntitySubClasses', false)!;
      if (coreEntitySubClassOutputDir && coreEntitySubClassOutputDir.length > 0 && !RunCodeGenBase.SkipEmptyCorePass('CORE entity subclasses', coreEntities)) {
        if (isVerbose) StartSpinner('Generating CORE Entity Subclass Code...');
        const entitySubClassGeneratorObject = MJGlobal.Instance.ClassFactory.CreateInstance<EntitySubClassGeneratorBase>(EntitySubClassGeneratorBase)!;
        const ok = await reporter.phase('generateEntitySubclassesCore', () =>
          entitySubClassGeneratorObject.generateAllEntitySubClasses(
            conn,
            coreEntities,
            coreEntitySubClassOutputDir,
            skipDB,
            this.buildSchemaEmitOptions(coreEntities, skipDB),
          ),
        );
        if (!ok) {
          FailSpinner('Error generating entity subclass code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating CORE entity subclass code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('CORE Entity Subclass Code generated');
      }

      const entitySubClassOutputDir = OutputDir('EntitySubClasses', true)!;
      if (entitySubClassOutputDir) {
        if (isVerbose) StartSpinner('Generating Entity Subclass Code...');
        const entitySubClassGeneratorObject = MJGlobal.Instance.ClassFactory.CreateInstance<EntitySubClassGeneratorBase>(EntitySubClassGeneratorBase)!;
        const entityGroups = PartitionEntitiesByOutputDirectory(
          localNonCoreEntities,
          'EntitySubClasses',
          entitySubClassOutputDir,
          configInfo.schemaOutput,
        );
        const ok = await reporter.phase('generateEntitySubclasses', async () => {
          for (const [dir, group] of entityGroups) {
            const groupOk = await entitySubClassGeneratorObject.generateAllEntitySubClasses(
              conn,
              group,
              dir,
              skipDB,
              this.buildSchemaEmitOptions(group, skipDB),
            );
            if (!groupOk) {
              return false;
            }
          }
          return true;
        });
        if (!ok) {
          FailSpinner('Error generating entity subclass code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating entity subclass code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('Entity Subclass Code generated');
      } else if (isVerbose) WarnSpinner('Entity subclass output directory NOT found in config file, skipping...');

      const angularCoreEntitiesOutputDir = OutputDir('AngularCoreEntities', false);
      if (angularCoreEntitiesOutputDir && !RunCodeGenBase.SkipEmptyCorePass('Angular CORE entity forms', coreEntities)) {
        if (isVerbose) StartSpinner('Generating Angular CORE Entities Code...');
        const angularGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<AngularClientGeneratorBase>(AngularClientGeneratorBase)!;
        const ok = await reporter.phase('generateAngularCore', () =>
          angularGenerator.generateAngularCode(coreEntities, angularCoreEntitiesOutputDir, 'Core', currentUser, 'AngularCoreEntities'),
        );
        if (!ok) {
          FailSpinner('Error generating Angular CORE Entities code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating Angular CORE Entities code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('Angular CORE Entities Code generated');
      }

      const angularOutputDir = OutputDir('Angular', false);
      if (angularOutputDir) {
        if (isVerbose) StartSpinner('Generating Angular Code...');
        const angularGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<AngularClientGeneratorBase>(AngularClientGeneratorBase)!;
        const angularGroups = PartitionEntitiesByOutputDirectory(
          localNonCoreEntities,
          'Angular',
          angularOutputDir,
          configInfo.schemaOutput,
        );
        const ok = await reporter.phase('generateAngular', async () => {
          for (const [dir, group] of angularGroups) {
            const groupOk = await angularGenerator.generateAngularCode(group, dir, '', currentUser, 'Angular');
            if (!groupOk) {
              return false;
            }
          }
          return true;
        });
        if (!ok) {
          FailSpinner('Error generating Angular code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating Angular code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('Angular Code generated');
      } else if (isVerbose) WarnSpinner('Angular output directory NOT found in config file, skipping...');

      const dbSchemaOutputDir = OutputDir('DBSchemaJSON', false);
      if (dbSchemaOutputDir) {
        if (isVerbose) StartSpinner('Generating Database Schema JSON Output...');
        const schemaGeneratorObject = MJGlobal.Instance.ClassFactory.CreateInstance<DBSchemaGeneratorBase>(DBSchemaGeneratorBase)!;
        await reporter.phase('generateDBSchema', async () => {
          if (!schemaGeneratorObject.generateDBSchemaJSONOutput(md.Entities, dbSchemaOutputDir)) {
            FailSpinner('Error generating Database Schema JSON Output, non-fatal, continuing...');
          } else if (isVerbose) SucceedSpinner('Database Schema JSON Output generated');
        });
      } else if (isVerbose) WarnSpinner('DB Schema output directory NOT found in config file, skipping...');

      const coreActionsOutputDir = OutputDir('CoreActionSubclasses', false);
      await ActionEngineBase.Instance.Config(false, currentUser);
      if (coreActionsOutputDir) {
        if (isVerbose) StartSpinner('Generating CORE Actions Code...');
        const actionsGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<ActionSubClassGeneratorBase>(ActionSubClassGeneratorBase)!;
        const ok = await reporter.phase('generateActionsCore', () =>
          actionsGenerator.generateActions(ActionEngineBase.Instance.CoreActions, coreActionsOutputDir),
        );
        if (!ok) {
          FailSpinner('Error generating CORE Actions code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating CORE Actions code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('CORE Actions Code generated');
      }

      const actionsOutputDir = OutputDir('ActionSubclasses', false);
      if (actionsOutputDir) {
        if (isVerbose) StartSpinner('Generating Actions Code...');
        const actionsGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<ActionSubClassGeneratorBase>(ActionSubClassGeneratorBase)!;
        const ok = await reporter.phase('generateActions', () =>
          actionsGenerator.generateActions(ActionEngineBase.Instance.NonCoreActions, actionsOutputDir),
        );
        if (!ok) {
          FailSpinner('Error generating Actions code');
          this.RecordStepFailure('FILE_GENERATION', 'Error generating Actions code');
          allSucceeded = false;
        } else if (isVerbose) SucceedSpinner('Actions Code generated');
      } else if (isVerbose) WarnSpinner('Actions output directory NOT found in config file, skipping...');

      // Remote Operations — emit the typed BaseRemotableOperation subclass for each MJ: Remote Operations row.
      // Two output targets, parallel to the entity-subclass split: `CoreRemoteOperations` (MJ core ops, shipped
      // in @memberjunction/core-entities) and `RemoteOperations` (downstream/user ops, their GeneratedEntities).
      // Remote operations are scoped to includeSchemas / excludeSchemas and partitioned between core and non-core.
      const coreRemoteOpsDir = OutputDir('CoreRemoteOperations', false);
      const nonCoreRemoteOpsDir = OutputDir('RemoteOperations', false);
      if (coreRemoteOpsDir || nonCoreRemoteOpsDir) {
        const remoteOpsResult = await new MJ.RunView().RunView<MJRemoteOperationEntity>(
          { EntityName: 'MJ: Remote Operations', ResultType: 'entity_object' },
          currentUser,
        );
        const allRemoteOps = remoteOpsResult.Results ?? [];

        const allCandidateSchemas = Array.from(new Set([
          ...md.Entities.map((e) => e.SchemaName),
          ...(configInfo.includeSchemas ?? []),
          ...(configInfo.excludeSchemas ?? []),
        ])).filter(Boolean);

        const opsWithSchema = allRemoteOps.map((op) => ({
          op,
          schema: ResolveRemoteOperationSchema(op, md.Entities, allCandidateSchemas, mjCoreSchema),
        }));

        // Filter operations by excludedSchemaNames (compiled includeSchemas/excludeSchemas scope)
        // and by includeSchemas (if explicitly configured).
        const inScopeOpsWithSchema = opsWithSchema.filter(({ schema }) => {
          const key = SchemaKey(schema);
          if (excludedSchemaNames.includes(key)) {
            return false;
          }
          if (configInfo.includeSchemas && configInfo.includeSchemas.length > 0) {
            const includeKeys = configInfo.includeSchemas.map((s) => SchemaKey(s));
            if (!includeKeys.includes(key)) {
              return false;
            }
          }
          return true;
        });

        const excludedOpsCount = allRemoteOps.length - inScopeOpsWithSchema.length;
        if (excludedOpsCount > 0) {
          const excludedBySchema = opsWithSchema
            .filter(({ schema }) => {
              const key = SchemaKey(schema);
              if (excludedSchemaNames.includes(key)) return true;
              if (configInfo.includeSchemas && configInfo.includeSchemas.length > 0) {
                return !configInfo.includeSchemas.map((s) => SchemaKey(s)).includes(key);
              }
              return false;
            })
            .reduce((acc, { schema }) => {
              const s = schema.trim() || '(none)';
              acc[s] = (acc[s] || 0) + 1;
              return acc;
            }, {} as Record<string, number>);
          const details = Object.entries(excludedBySchema)
            .map(([s, count]) => `${s}: ${count}`)
            .join(', ');
          logStatus(`Excluded ${excludedOpsCount} remote operation(s) from code generation by schema: ${details}`);
        }

        const coreRemoteOps = inScopeOpsWithSchema
          .filter(({ schema }) => SchemaKey(schema) === SchemaKey(mjCoreSchema))
          .map(({ op }) => op);

        const nonCoreRemoteOps = inScopeOpsWithSchema
          .filter(({ schema }) => SchemaKey(schema) !== SchemaKey(mjCoreSchema))
          .map(({ op }) => op);

        const remoteOpsGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<RemoteOperationGeneratorBase>(RemoteOperationGeneratorBase)!;
        for (const target of [
          { dir: coreRemoteOpsDir, ops: coreRemoteOps, label: 'CORE Remote Operation', phase: 'generateRemoteOperationsCore' },
          { dir: nonCoreRemoteOpsDir, ops: nonCoreRemoteOps, label: 'Remote Operation', phase: 'generateRemoteOperations' },
        ]) {
          if (!target.dir) continue;
          if (isVerbose) StartSpinner(`Generating ${target.label} typed bases...`);
          const ok = await reporter.phase(target.phase, () =>
            remoteOpsGenerator.generateRemoteOperations(target.ops, target.dir!),
          );
          if (!ok) {
            FailSpinner(`Error generating ${target.label} code`);
            this.RecordStepFailure('FILE_GENERATION', `Error generating ${target.label} code`);
            allSucceeded = false;
          } else if (isVerbose) SucceedSpinner(`${target.label} typed bases generated`);
        }
      } else if (isVerbose) WarnSpinner('Remote Operations output directory NOT found in config file, skipping...');

      // Typed Query Wrappers — emit DefineTypedQuery descriptors + Queries.<Category>.<Name> namespace tree
      // for approved, reusable queries (Query.Status === 'Approved' && Query.Reusable === true).
      const coreTypedQueriesDir =
        OutputDir('CoreTypedQueries', false) ||
        (coreEntitySubClassOutputDir ? path.join(coreEntitySubClassOutputDir, 'queries') : undefined);
      const nonCoreTypedQueriesDir =
        OutputDir('TypedQueries', false) ||
        (entitySubClassOutputDir ? path.join(entitySubClassOutputDir, 'queries') : undefined);
      if (coreTypedQueriesDir || nonCoreTypedQueriesDir) {
        const typedQueryGenerator = MJGlobal.Instance.ClassFactory.CreateInstance<TypedQueryGeneratorBase>(TypedQueryGeneratorBase)!;
        // Forced: earlier phases of this run may have rewritten query SQL.
        await QueryEngine.Instance.Config(true, currentUser);
        const allQueries = TypedQueryCodeGenQueriesFromEngine(QueryEngine.Instance.Queries);
        const platform = DbPlatform();

        if (coreTypedQueriesDir && !RunCodeGenBase.SkipEmptyCorePass('CORE Typed Queries', coreEntities)) {
          if (isVerbose) StartSpinner('Generating CORE Typed Query wrappers...');
          const ok = await reporter.phase('generateTypedQueriesCore', async () =>
            typedQueryGenerator.GenerateTypedQueriesForDirectory(
              allQueries,
              md.Entities,
              coreTypedQueriesDir,
              [mjCoreSchema],
              { platform, definerModule: RunCodeGenBase.CoreTypedQueryDefinerModule },
            ),
          );
          if (!ok) {
            FailSpinner('Error generating CORE Typed Query wrappers');
            this.RecordStepFailure('FILE_GENERATION', 'Error generating CORE Typed Query wrappers');
            allSucceeded = false;
          } else if (isVerbose) SucceedSpinner('CORE Typed Query wrappers generated');
        }

        const nonCoreSchemaNames = Array.from(
          new Set(localNonCoreEntities.map((e) => e.SchemaName)),
        ).filter(Boolean);
        if (nonCoreTypedQueriesDir && nonCoreSchemaNames.length > 0) {
          if (isVerbose) StartSpinner('Generating Typed Query wrappers...');
          const ok = await reporter.phase('generateTypedQueries', async () =>
            typedQueryGenerator.GenerateTypedQueriesForDirectory(
              allQueries,
              md.Entities,
              nonCoreTypedQueriesDir,
              nonCoreSchemaNames,
              { platform },
            ),
          );
          if (!ok) {
            FailSpinner('Error generating Typed Query wrappers');
            this.RecordStepFailure('FILE_GENERATION', 'Error generating Typed Query wrappers');
            allSucceeded = false;
          } else if (isVerbose) SucceedSpinner('Typed Query wrappers generated');
        }
      }

      const emit = EmitStats.Snapshot();
      reporter.counter('filesWritten', emit.filesWritten);
      reporter.counter('filesSkipped', emit.filesSkipped);
      reporter.counter('schemasEmitted', emit.schemasEmitted);
      reporter.counter('schemasSkipped', emit.schemasSkipped);
      reporter.mark('emitStats', emit);
      logStatus(
        `File emit: wrote ${emit.filesWritten}, skipped ${emit.filesSkipped}, ` +
        `schemas emitted ${emit.schemasEmitted} / skipped ${emit.schemasSkipped} ` +
        `(assemble ${emit.assembleMs}ms)`,
      );

      SQLLogging.finishSQLLogging();
      // Only a fully successful phase is recorded: after a failure the old fingerprints stay, so
      // the next run still treats what it could not emit as dirty.
      if (allSucceeded) this.recordMetadataFingerprints(metadataFingerprints);
      if (!isVerbose) {
        if (allSucceeded) SucceedSpinner('TypeScript code generation completed');
        else FailSpinner('TypeScript code generation finished with failures');
      }
      return allSucceeded;
  }
}

/**
 * Convenience function to run the MemberJunction code generation process.
 */
export async function RunMemberJunctionCodeGeneration(skipDatabaseGeneration: boolean = false, skipFileGeneration: boolean = false) {
  const runObject = MJGlobal.Instance.ClassFactory.CreateInstance<RunCodeGenBase>(RunCodeGenBase)!;
  return await runObject.Run(skipDatabaseGeneration, skipFileGeneration);
}

/** @deprecated Use {@link RunMemberJunctionCodeGeneration}. */
export async function runMemberJunctionCodeGeneration(skipDatabaseGeneration: boolean = false, skipFileGeneration: boolean = false) {
  return RunMemberJunctionCodeGeneration(skipDatabaseGeneration, skipFileGeneration);
}

/**
 * Like {@link runMemberJunctionCodeGeneration}, but returns a structured
 * {@link MJCLIResult} instead of calling `process.exit()`. The pluggable
 * `mj codegen` plugin uses this so the runtime host can emit the result
 * (e.g. `--format=json`) before the CLI exits.
 */
export async function RunMemberJunctionCodeGenerationWithResult(
  skipDatabaseGeneration: boolean = false,
  skipFileGeneration: boolean = false,
): Promise<MJCLIResult> {
  const runObject = MJGlobal.Instance.ClassFactory.CreateInstance<RunCodeGenBase>(RunCodeGenBase)!;
  return await runObject.RunWithResult(skipDatabaseGeneration, skipFileGeneration);
}

/** @deprecated Use {@link RunMemberJunctionCodeGenerationWithResult}. */
export async function runMemberJunctionCodeGenerationWithResult(
  skipDatabaseGeneration: boolean = false,
  skipFileGeneration: boolean = false,
): Promise<MJCLIResult> {
  return RunMemberJunctionCodeGenerationWithResult(skipDatabaseGeneration, skipFileGeneration);
}
