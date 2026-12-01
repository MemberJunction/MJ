/**
 * Pluggable `mj codegen` command (plan §3/§5).
 *
 * Lives behind the `@memberjunction/codegen-lib/plugins` subpath so loading it
 * for oclif manifest generation or `mj usage` enumeration does NOT pull in the
 * heavy CodeGen pipeline (which side-effect-imports ~1,400 class registrations).
 * The pipeline is dynamic-imported inside `Execute()`.
 *
 * Stdio discipline (plan D2): no direct `ora`/`console`. In JSON/MD mode the
 * CodeGen spinner is redirected to stderr so stdout carries only the result.
 */
import { Flags, type Interfaces } from '@oclif/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseCLIPlugin, type MJCLIResult, type PluginUsage } from '@memberjunction/cli-core';

/**
 * Flags for {@link CodeGenPlugin}, derived via this package's OWN `@oclif/core`
 * copy so the type is portable here (under `strict` + declaration emit). Passed
 * to `this.GetFlags<CodeGenFlags>()`; the single cross-copy cast lives in
 * BaseCLIPlugin, not here.
 */
type CodeGenFlags = Interfaces.InferredFlags<(typeof CodeGenPlugin)['flags']>;

@RegisterClass(BaseCLIPlugin, 'codegen')
export class CodeGenPlugin extends BaseCLIPlugin {
  static description = `Run the full MemberJunction code generation pipeline.

Analyzes your database schema, updates MemberJunction metadata, and generates
synchronized code across the stack: SQL objects, TypeScript entities, Angular
forms, GraphQL resolvers, Action subclasses, and DB schema JSON.

Use --skipdb to regenerate code from existing metadata only; --skipfiles to run
database-side operations only. --force-advanced-gen re-runs the LLM-driven
advanced generation for ALL entities (bypasses changed-entity scoping).
--all-schemas re-emits the generated files of every schema, not only schemas
with a new or modified entity.`;

  static Examples = [
    { command: '<%= config.bin %> <%= command.id %>', description: 'Run the full code generation pipeline' },
    { command: '<%= config.bin %> <%= command.id %> --skipdb', description: 'Regenerate code files without touching the database' },
    { command: '<%= config.bin %> <%= command.id %> --format=json', description: 'Emit a machine-readable result for an agent' },
    { command: '<%= config.bin %> <%= command.id %> --all-schemas', description: 'Re-emit generated files for every schema (e.g. after rebuilding a database from migrations)' },
  ];

  /** @deprecated Use {@link Examples}. */
  static get examples() {
    return this.Examples;
  }
  /** @deprecated Use {@link Examples}. */
  static set examples(value) {
    this.Examples = value;
  }

  static flags = {
    skipdb: Flags.boolean({
      description: 'Skip database operations. Only regenerate TypeScript entities, Angular components, and GraphQL resolvers from existing metadata.',
    }),
    skipfiles: Flags.boolean({
      description: 'Skip file-generation operations. Only run database-side operations (metadata sync, SQL object generation).',
    }),
    'force-advanced-gen': Flags.boolean({
      description: 'Bypass entity scoping in Pass 2 and force advanced generation to re-run for all entities.',
    }),
    'no-ai': Flags.boolean({
      description: 'Disable AI-driven advanced generation (descriptions, categories, search ranking). Overrides config and credential checks. Can also be set with MJ_CODEGEN_NO_AI=1.',
    }),
    'sql-output-dir': Flags.string({
      description:
        'Directory for CodeGen_Run_*.sql (EntityField INSERTs and other metadata SQL). Open Apps default to ./migrations/codegen. Do not point this at MJ/migrations/v*.',
    }),
    'all-schemas': Flags.boolean({
      description:
        'Re-emit generated files for every schema, not only schemas with a new or modified entity. Files are still written only when their content changes. Same as fileEmit.dirtySchemaOnly: false in mj.config.cjs, for this run.',
    }),
    'skip-commands': Flags.boolean({
      description:
        'Skip running BEFORE and AFTER shell commands configured in mj.config. Can also be set with MJ_CODEGEN_SKIP_COMMANDS=1.',
    }),
  };

  static Usage: PluginUsage = {
    domain: 'codegen',
    command: 'codegen',
    summary: 'Regenerate entities, SQL, and Angular forms from the database schema.',
    description:
      'Runs the full CodeGen pipeline. Scales with entity count — a full run is far slower than a single-entity change. Use --skipdb/--skipfiles to run only one half.',
    flags: [
      { name: '--skipdb', type: 'boolean', description: 'Regenerate code from existing metadata only (no DB operations)' },
      { name: '--skipfiles', type: 'boolean', description: 'Run DB-side operations only (no code files)' },
      { name: '--force-advanced-gen', type: 'boolean', description: 'Re-run advanced generation for all entities' },
      { name: '--no-ai', type: 'boolean', description: 'Disable AI-driven advanced generation (same as MJ_CODEGEN_NO_AI=1)' },
      { name: '--all-schemas', type: 'boolean', description: 'Re-emit generated files for every schema (same as fileEmit.dirtySchemaOnly: false)' },
      { name: '--skip-commands', type: 'boolean', description: 'Skip running BEFORE/AFTER commands (same as MJ_CODEGEN_SKIP_COMMANDS=1)' },
      { name: '--sql-output-dir', type: 'string', description: 'Directory for CodeGen_Run metadata SQL (Open Apps: ./migrations/codegen)' },
      { name: '--format', type: 'text|json|md', description: 'Output format (json for machine-readable result)' },
    ],
    examples: ['mj codegen', 'mj codegen --skipdb', 'mj codegen --all-schemas', 'mj codegen --skip-commands', 'mj codegen --format=json'],
    runtime: { class: 'slow', typicalSeconds: 45, note: 'scales with entity count; full run far slower than a single-entity change' },
  };

  protected async Execute(): Promise<MJCLIResult> {
    const flags = this.GetFlags<CodeGenFlags>();

    const codegen = await import('../index.js');
    const {
      runMemberJunctionCodeGenerationWithResult,
      initializeConfig,
      configInfo,
      setCodeGenSpinnerStream,
    } = codegen;

    // JSON/MD: keep stdout clean for the result by sending the spinner to stderr.
    if (this.Host.Format !== 'text') {
      setCodeGenSpinnerStream(process.stderr);
    }

    initializeConfig(process.cwd());

    const { SQLLogging } = await import('../Misc/sql_logging.js');
    SQLLogging.sqlOutputDirFlag = flags['sql-output-dir'];

    // --force-advanced-gen bypasses Pass 2 scoping by toggling the existing
    // forceRegeneration.enabled config flag (honored by both sql_codegen.ts and
    // manage-metadata.ts), giving a uniform "process all entities" override.
    if (flags['force-advanced-gen']) {
      if (!configInfo.forceRegeneration) {
        (configInfo as { forceRegeneration: { enabled: boolean } }).forceRegeneration = { enabled: true };
      } else {
        configInfo.forceRegeneration.enabled = true;
      }
      this.Host.Log('--force-advanced-gen: bypassing entity scoping; advanced generation will re-run for all entities.');
    }

    if (flags['no-ai'] || process.env.MJ_CODEGEN_NO_AI === '1' || process.env.MJ_CODEGEN_NO_AI === 'true') {
      if (!configInfo.advancedGeneration) {
        (configInfo as { advancedGeneration: { enableAdvancedGeneration: boolean } }).advancedGeneration = { enableAdvancedGeneration: false };
      } else {
        configInfo.advancedGeneration.enableAdvancedGeneration = false;
      }
      this.Host.Log('--no-ai: advanced generation disabled.');
    }

    if (flags['all-schemas']) {
      ApplyAllSchemasFlag(configInfo.fileEmit);
      this.Host.Log('--all-schemas: re-emitting generated files for every schema (write-if-changed still applies).');
    }

    if (flags['skip-commands'] || process.env.MJ_CODEGEN_SKIP_COMMANDS === '1' || process.env.MJ_CODEGEN_SKIP_COMMANDS === 'true') {
      process.env.MJ_CODEGEN_SKIP_COMMANDS = '1';
      this.Host.Log('--skip-commands: before/after shell commands skipped.');
    }

    return runMemberJunctionCodeGenerationWithResult(flags.skipdb, flags.skipfiles);
  }

  /**
   * CodeGen leaves DB connections/pools open; force-exit so the CLI terminates
   * cleanly (mirrors the original `Run()` which called process.exit).
   */
  protected async Cleanup(result: MJCLIResult): Promise<void> {
    process.exit(result.success ? 0 : 1);
  }
}

/**
 * `--all-schemas` (#5163): rebuild every schema's generated files this run, as
 * `fileEmit.dirtySchemaOnly: false` does from config. Without it a database run skips any
 * schema whose files exist and that has no new or modified entity, so a database rebuilt
 * from migrations never refreshes them. Write-if-changed still keeps unchanged files as is.
 */
export function ApplyAllSchemasFlag(fileEmit: { dirtySchemaOnly: boolean }): void {
  fileEmit.dirtySchemaOnly = false;
}

/** Tree-shaking / dynamic-load anchor — referenced by the CLI plugin loader. */
export function LoadCodeGenPlugins(): void {
  // no-op; importing this module triggers the @RegisterClass decorators above.
}

type ReconcileSoftDeletesFlags = Interfaces.InferredFlags<(typeof ReconcileSoftDeletesPlugin)['flags']>;

/**
 * Pluggable `mj codegen reconcile-soft-deletes` command (#6805 R1–R2).
 *
 * Scans entities configured with a soft-delete indicator column (`Entity.DeleteIndicatorFieldID`)
 * and reports rows where the indicator column and `__mj_DeletedAt` have drifted out of sync.
 * Defaults to report-only mode; pass `--repair` to reconcile `__mj_DeletedAt` to match the
 * indicator column in both directions.
 */
@RegisterClass(BaseCLIPlugin, 'codegen:reconcile-soft-deletes')
export class ReconcileSoftDeletesPlugin extends BaseCLIPlugin {
  static description =
    'Detect and optionally repair drift between soft-delete indicator columns and __mj_DeletedAt. Report-only by default; pass --repair to fix drift (indicator wins).';

  static Examples = [
    { command: '<%= config.bin %> <%= command.id %>', description: 'Report drift across all entities with a delete indicator' },
    { command: '<%= config.bin %> <%= command.id %> --entity "Customers"', description: 'Report drift for a single entity' },
    { command: '<%= config.bin %> <%= command.id %> --repair', description: 'Repair drift across all entities (indicator wins in both directions)' },
  ];

  static flags = {
    entity: Flags.string({
      description: 'Restrict reconciliation to a single entity name (case-insensitive).',
    }),
    repair: Flags.boolean({
      description: 'Repair drifted rows by aligning __mj_DeletedAt to the delete indicator column. Omit for report-only mode.',
      default: false,
    }),
  };

  static Usage: PluginUsage = {
    domain: 'codegen',
    command: 'codegen reconcile-soft-deletes',
    summary: 'Detect or repair drift between soft-delete indicator columns and __mj_DeletedAt',
    flags: [
      { name: '--entity <name>', type: 'string', description: 'Restrict to a single entity name' },
      { name: '--repair', type: 'boolean', description: 'Repair drifted rows (default: report-only)' },
    ],
    runtime: { class: 'moderate', typicalSeconds: 5, note: 'scans entities configured with a soft-delete indicator column' },
  };

  protected async Execute(): Promise<MJCLIResult> {
    const startMs = Date.now();
    const flags = this.GetFlags<ReconcileSoftDeletesFlags>();
    const codegen = await import('../index.js');
    const { initializeConfig, configInfo, ReconcileDeleteIndicator, CodeGenDatabaseProvider } = codegen;
    const { MJGlobal } = await import('@memberjunction/global');
    const { DatabaseProviderBase } = await import('@memberjunction/core');

    initializeConfig(process.cwd());
    const dbPlatform = configInfo.dbPlatform ?? 'sqlserver';
    const dbProvider = MJGlobal.Instance.ClassFactory.CreateInstance<InstanceType<typeof CodeGenDatabaseProvider>>(
      CodeGenDatabaseProvider,
      dbPlatform
    );
    if (!dbProvider) {
      return {
        success: false,
        command: 'codegen reconcile-soft-deletes',
        durationSeconds: (Date.now() - startMs) / 1000,
        errors: [{ message: `Unsupported dbPlatform '${dbPlatform}'.` }],
      };
    }

    const ds = await dbProvider.SetupDataSource();
    const provider = ds.provider;
    if (!(provider instanceof DatabaseProviderBase)) {
      return {
        success: false,
        command: 'codegen reconcile-soft-deletes',
        durationSeconds: (Date.now() - startMs) / 1000,
        errors: [{ message: 'SetupDataSource() did not return a DatabaseProviderBase instance.' }],
      };
    }

    const reports = await ReconcileDeleteIndicator(provider, {
      EntityName: flags.entity,
      Repair: Boolean(flags.repair),
      ContextUser: ds.currentUser,
    });
    return {
      success: true,
      command: 'codegen reconcile-soft-deletes',
      durationSeconds: (Date.now() - startMs) / 1000,
      data: {
        mode: flags.repair ? 'repair' : 'report',
        entitiesChecked: reports.length,
        reports,
      },
    };
  }

  protected async Cleanup(result: MJCLIResult): Promise<void> {
    process.exit(result.success ? 0 : 1);
  }
}
