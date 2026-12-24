import { Command, Flags } from '@oclif/core';
import { RunReleaseMetadataMigration } from '../../lib/release/metadata-migration-runner.js';
import type { ReleaseMetadataMigrationResult } from '../../lib/release/types.js';

export default class ReleaseMetadataMigration extends Command {
  static description =
    'Deterministically generate a consolidated release Metadata_Sync migration from mj-release.json or mj-app.json, ' +
    'verifying a fresh target database, safely holding back added-since-tag Metadata_Sync files in .mj-release/holdback/ ' +
    'with crash-recoverable journaled restoration, rewriting/verifying Open App schema placeholders, and optionally converting ' +
    'PostgreSQL counterparts and verifying zero CodeGen drift.';

  static examples = [
    '<%= config.bin %> <%= command.id %> --dry-run --json',
    '<%= config.bin %> <%= command.id %> --dir ./my-open-app --app-schema acme_crm --dry-run --json',
    '<%= config.bin %> <%= command.id %> --holdback-unreleased --check-codegen-drift --json',
    '<%= config.bin %> <%= command.id %> --recover-holdback --json',
  ];

  static flags = {
    'dry-run': Flags.boolean({
      description: 'Validate the release contract and print the execution plan without mutating files or running database steps',
      default: false,
    }),
    'recover-holdback': Flags.boolean({
      description: 'Restore any held-back files from unfinished crash/interrupted journals in .mj-release/holdback/ and exit',
      default: false,
    }),
    dir: Flags.string({
      description: 'Repository root directory containing mj-release.json or mj-app.json (defaults to current working directory)',
    }),
    'app-schema': Flags.string({
      description: 'Override the target SQL schema name declared in mj-release.json / mj-app.json',
    }),
    'core-schema': Flags.string({
      description: 'Override the core MemberJunction SQL schema name (defaults to MJ_CORE_SCHEMA, mj.config.cjs, or __mj)',
    }),
    'holdback-unreleased': Flags.boolean({
      description: 'Hold aside added-since-tag *__Metadata_Sync*.sql files during generation and restore them on completion/failure',
      default: true,
      allowNo: true,
    }),
    'initial-release': Flags.boolean({
      description: 'Explicitly allow holdback on a brand-new repository with zero git tags (refused if any git tag exists)',
      default: false,
    }),
    'replace-held-back': Flags.boolean({
      description: 'On success, keep held-back files in a preserved .mj-release/holdback/ archive instead of restoring them into migrationsDir',
      default: false,
    }),
    'allow-nonfresh-db': Flags.boolean({
      description: 'Explicitly bypass the fresh-database flyway_schema_history check (not recommended for production releases)',
      default: false,
    }),
    'skip-pg': Flags.boolean({
      description: 'Skip PostgreSQL migration conversion even when metadataSync.pgConvert is enabled in the release contract',
      default: false,
    }),
    'pg-env-file': Flags.string({
      description: 'Optional .env file loaded exclusively for PostgreSQL conversion child processes',
    }),
    'bake-codegen': Flags.boolean({
      description: 'Pass --bake-codegen during PostgreSQL conversion (requires --pg-env-file with a live PG working DB)',
      default: false,
    }),
    'check-codegen-drift': Flags.boolean({
      description: 'Run mj codegen after seed generation and fail if any working-tree drift is detected (overrides contract)',
      allowNo: true,
    }),
    'last-release-tag': Flags.string({
      description: 'Explicit previous release git tag used to identify unreleased Metadata_Sync files (auto-detected via metadataSync.tagPattern when omitted)',
    }),
    'version-label': Flags.string({
      description: 'Version label segment embedded in the generated migration filename (e.g. 6.3.x)',
    }),
    json: Flags.boolean({
      description: 'Emit machine-readable JSON summary to stdout',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ReleaseMetadataMigration);

    const result = await RunReleaseMetadataMigration({
      RepoDir: flags.dir ?? process.cwd(),
      DryRun: flags['dry-run'],
      RecoverHoldback: flags['recover-holdback'],
      AppSchema: flags['app-schema'],
      CoreSchema: flags['core-schema'],
      HoldbackUnreleased: flags['holdback-unreleased'],
      InitialRelease: flags['initial-release'],
      ReplaceHeldBack: flags['replace-held-back'],
      AllowNonFreshDb: flags['allow-nonfresh-db'],
      SkipPg: flags['skip-pg'],
      PgEnvFile: flags['pg-env-file'],
      BakeCodeGen: flags['bake-codegen'],
      CheckCodeGenDrift: flags['check-codegen-drift'],
      LastReleaseTag: flags['last-release-tag'],
      VersionLabel: flags['version-label'],
    });

    if (flags.json) {
      this.log(JSON.stringify(result, null, 2));
    } else {
      this.renderHumanSummary(result);
    }

    if (!result.Success) {
      this.exit(1);
    }
  }

  private renderHumanSummary(result: ReleaseMetadataMigrationResult): void {
    const mode = result.DryRun ? 'DRY RUN' : result.Success ? 'SUCCESS' : 'FAILED';
    this.log(`mj release metadata-migration [${mode}]`);
    if (result.RequiresAction) {
      this.log('  ACTION REQUIRED: Review warnings/errors below before committing.');
    }
    this.log(`  Contract: ${result.ContractSource ?? '(none)'} (${result.ContractSourceKind ?? 'unresolved'})`);
    this.log(`  App / Schema: ${result.AppName ?? '(unknown)'} / ${result.AppSchema} (${result.IsOpenApp ? 'open-app' : 'core'})`);
    this.log(`  Last release tag: ${result.LastReleaseTag ?? '(none)'}`);
    this.log(`  Held back files (${result.HoldbackDisposition}): ${result.HeldBackFiles.length}`);
    for (const file of result.HeldBackFiles) {
      this.log(`    - ${file}`);
    }
    if (result.HoldbackBackupDir) {
      this.log(`  Preserved holdback backup dir: ${result.HoldbackBackupDir}`);
    }
    if (result.HoldbackJournalPath) {
      this.log(`  Holdback journal: ${result.HoldbackJournalPath}`);
    }
    if (result.GeneratedSqlFiles.length > 0) {
      this.log('  Generated SQL files:');
      for (const file of result.GeneratedSqlFiles) {
        this.log(`    - ${file}`);
      }
    }
    if (result.PlannedSteps.length > 0 && result.DryRun) {
      this.log('  Planned steps:');
      for (const step of result.PlannedSteps) {
        this.log(`    - [${step.Step}] ${step.Description}`);
      }
    }
    for (const warning of result.Warnings) {
      this.log(`  WARN: ${warning}`);
    }
    for (const err of result.Errors) {
      this.log(`  ERROR: ${err}`);
    }
  }
}
