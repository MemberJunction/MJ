import { Args, Command, Flags, Interfaces } from '@oclif/core';
import { NormalizeAppSource, UpgradeApp, UpgradeAppPackages, type AppOperationResult, type UpgradeOptions } from '@memberjunction/open-app-engine';
import ora from 'ora-classic';
import chalk from 'chalk';
import { BuildOrchestratorContext, BuildPackageStepContext, CloseConnectionPool } from '../../utils/open-app-context.js';
import { ParseDependenciesFromHead } from '../../utils/dependencies-from-head.js';
import { ClearSharedCacheAfterWrite } from '../../lib/shared-cache.js';
import { ReconcileDerivedSecurityAfterAppChange } from '../../lib/derived-security.js';

/**
 * CLI command: `mj app upgrade <name>`.
 *
 * Upgrades an installed Open App to a newer version, running new migrations,
 * updating packages and config, and recording upgrade history.
 * `--packages-only` and `--database-only` run the two halves of that flow separately.
 */
export default class AppUpgrade extends Command {
  static description = `Upgrade an installed MJ Open App to a newer version.

To upgrade in two steps (for example with Docker), run --packages-only first in the Docker build: pass the app's repository URL or local folder (or the app name with --source <url|folder>). It updates only package.json, the lockfile, mj.config.cjs and angular.json and needs no database. Then run --database-only where the database is available (for example at container start): it runs the new migrations, updates the app record and history, and runs post-upgrade hooks without changing files.`;

  static examples = [
    '<%= config.bin %> app upgrade acme-crm',
    '<%= config.bin %> app upgrade acme-crm --version 1.3.0',
    '<%= config.bin %> app upgrade analytics --reapply',
    '<%= config.bin %> app upgrade acme-crm --dependencies-from-head mj-common',
    '<%= config.bin %> app upgrade https://github.com/acme/mj-crm --version 1.3.0 --packages-only',
    '<%= config.bin %> app upgrade acme-crm --source https://github.com/acme/mj-crm --version 1.3.0 --packages-only',
    '<%= config.bin %> app upgrade acme-crm --version 1.3.0 --database-only --non-interactive',
  ];

  static args = {
    name: Args.string({
      description:
        'Name of the installed app to upgrade (or with --packages-only, a GitHub repository URL or local app folder such as ./openapps/analytics)',
      required: true,
    }),
  };

  static flags = {
    version: Flags.string({ description: 'Specific version to upgrade to (default: latest)' }),
    source: Flags.string({
      description:
        'GitHub repository URL or local app folder to read the target manifest from (used with --packages-only when the positional argument is an app name)',
      helpValue: '<url|folder>',
    }),
    reapply: Flags.boolean({
      description:
        'Run the upgrade even when the app is already at the target version. Applies new migrations, packages, config and hooks from a local app folder without a version bump. A lower version is still refused.',
      default: false,
    }),
    force: Flags.boolean({
      description: 'Force upgrade even if other installed apps declare incompatible version ranges',
    }),
    verbose: Flags.boolean({ char: 'v', description: 'Show detailed output' }),
    'non-interactive': Flags.boolean({
      description: 'Skip interactive prompts; post-upgrade hooks use environment variables / defaults (for CI/headless upgrades)',
      default: false,
    }),
    'allow-disabled': Flags.boolean({
      description: 'Exit 0 even when package installation fails and leaves the app Disabled',
      default: false,
    }),
    'dependencies-from-head': Flags.string({
      description:
        "For development: read the dependencies of this installed app from its repository's default branch, instead of those recorded for its installed version. Repeat for more apps, or give 'all'",
      helpValue: '<app|all>',
      multiple: true,
      multipleNonGreedy: true,
    }),
    'packages-only': Flags.boolean({
      description:
        'Run only the package step (package.json, lockfile, mj.config.cjs, angular.json) for the app and any new dependencies. Opens no database connection; use in a Docker build.',
      default: false,
      exclusive: ['database-only'],
    }),
    'database-only': Flags.boolean({
      description:
        'Run only the database step (migrations, app record update, post-upgrade hooks, history) for the app and any new dependencies. Changes no files; use at container start after a --packages-only build.',
      default: false,
      exclusive: ['packages-only'],
    }),
    'dangerously-ignore-dbl-underscore-schema-rule': Flags.boolean({
      hidden: true,
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(AppUpgrade);
    if (flags.source && !flags['packages-only']) {
      this.error('--source can only be used with --packages-only (full and --database-only upgrades read the app source from the database).');
    }
    const spinner = ora();
    let failed = false;

    try {
      const result = await this.runUpgrade(args.name, flags);

      if (result.Success) {
        const leftDisabled = result.Status === 'Disabled';
        if (leftDisabled) {
          const label = `Upgraded ${DescribeUpgradeStep(flags)}${result.AppName} to v${result.Version} (status: Disabled — package install failed)`;
          if (flags['allow-disabled']) {
            spinner.warn(chalk.yellow(label));
          } else {
            spinner.fail(chalk.red(label));
            failed = true;
          }
        } else {
          spinner.succeed(chalk.green(`Upgraded ${DescribeUpgradeStep(flags)}${result.AppName} to v${result.Version}`));
        }
        if (!flags['packages-only']) {
          // The app's migrations granted its roles in SQL, which neither builds field-security rows nor
          // compiles native RLS predicates. Do it before the cache clear so the clear covers these writes.
          await ReconcileDerivedSecurityAfterAppChange('mj app upgrade', {
            Log: (message) => this.log(message),
            Warn: (message) => this.warn(message),
          });
          const derivedSecurityEntities = ['MJ: Entity Field Permissions', 'MJ: Row Level Security Filters'];
          const cacheReport = result.MutatedEntityNames && result.MutatedEntityNames.length > 0
            ? await ClearSharedCacheAfterWrite('mj app upgrade', undefined, [...result.MutatedEntityNames, ...derivedSecurityEntities])
            : await ClearSharedCacheAfterWrite('mj app upgrade');
          if (cacheReport) {
            if (cacheReport.Ok) this.log(cacheReport.Message);
            else this.warn(cacheReport.Message);
          }
        }
        if (result.Summary) {
          this.log(`\n${result.Summary}`);
        }
      } else {
        spinner.fail(chalk.red(`Upgrade failed: ${result.ErrorMessage}`));
        failed = true;
      }
    } catch (error) {
      spinner.fail('Upgrade failed');
      const message = error instanceof Error ? error.message : String(error);
      this.error(message);
    } finally {
      spinner.stop();
      await CloseConnectionPool?.().catch(() => undefined);
    }
    // Outside the try on purpose: oclif's exit() works by throwing, and the catch above would
    // swallow it — printing a second failure line and exiting 2 with "EEXIT: 1".
    if (failed) {
      this.exit(1);
    }
  }

  /** Runs the package step with a context that has no database, or UpgradeApp for the other modes. */
  private async runUpgrade(rawTarget: string, flags: AppUpgradeFlags): Promise<AppOperationResult> {
    const interactive = !flags['non-interactive'];
    if (flags['packages-only']) {
      const packageContext = BuildPackageStepContext(this, flags.verbose, interactive);
      const options = BuildUpgradeOptions(rawTarget, flags, packageContext.RepoRoot);
      return 'Action' in options ? options : UpgradeAppPackages(options, packageContext);
    }
    const context = await BuildOrchestratorContext(this, flags.verbose, interactive);
    const options = BuildUpgradeOptions(rawTarget, flags, context.RepoRoot);
    return 'Action' in options ? options : UpgradeApp(options, context);
  }
}

/**
 * Maps CLI arguments and flags to upgrade options. In `--packages-only` mode, normalizes any
 * repository URL or local folder path (from `--source` or the positional target) into a locator.
 */
function BuildUpgradeOptions(rawTarget: string, flags: AppUpgradeFlags, repoRoot: string): UpgradeOptions | AppOperationResult {
  let resolvedSource: string | undefined;
  if (flags['packages-only']) {
    const sourceCandidate = flags.source ?? rawTarget;
    const normalized = NormalizeAppSource(sourceCandidate, repoRoot);
    if ('ErrorMessage' in normalized) {
      return { Success: false, Action: 'Upgrade', AppName: rawTarget, Version: '', DurationSeconds: 0, ErrorMessage: normalized.ErrorMessage };
    }
    if (flags.source || normalized.Source !== rawTarget || normalized.Source.startsWith('file:') || /^https?:\/\//i.test(normalized.Source)) {
      resolvedSource = normalized.Source;
    }
  }

  return {
    AppName: rawTarget,
    ...(resolvedSource ? { Source: resolvedSource } : {}),
    Version: flags.version,
    Reapply: flags.reapply,
    Force: flags.force,
    ...(flags['database-only'] ? { DatabaseOnly: true } : {}),
    Verbose: flags.verbose,
    AllowDoubleUnderscoreSchema: flags['dangerously-ignore-dbl-underscore-schema-rule'],
    DependenciesFromHead: ParseDependenciesFromHead(flags['dependencies-from-head']),
  };
}

/** The parsed flags of {@link AppUpgrade}. */
type AppUpgradeFlags = Interfaces.InferredFlags<typeof AppUpgrade.flags>;

/** The prefix of the success message that names which step ran. */
function DescribeUpgradeStep(flags: AppUpgradeFlags): string {
  if (flags['packages-only']) {
    return 'the packages of ';
  }
  return flags['database-only'] ? 'the database step of ' : '';
}
