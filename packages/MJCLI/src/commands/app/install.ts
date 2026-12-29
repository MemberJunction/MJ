import { Args, Command, Flags, Interfaces } from '@oclif/core';
import { InstallApp, InstallAppPackages, NormalizeAppSource, type AppOperationResult, type InstallOptions } from '@memberjunction/open-app-engine';
import ora from 'ora-classic';
import chalk from 'chalk';
import { BuildOrchestratorContext, BuildPackageStepContext, CloseConnectionPool } from '../../utils/open-app-context.js';
import { ParseDependenciesFromHead } from '../../utils/dependencies-from-head.js';
import { ClearSharedCacheAfterWrite } from '../../lib/shared-cache.js';
import { ReconcileDerivedSecurityAfterAppChange } from '../../lib/derived-security.js';

/**
 * CLI command: `mj app install <source>`.
 *
 * Installs an Open App from a GitHub repository URL or a folder in this repository, executing
 * the full install flow (manifest validation, dependency resolution, schema creation,
 * migration execution, npm package management, and config updates).
 * `--packages-only` and `--database-only` run the two halves of that flow separately.
 */
export default class AppInstall extends Command {
  // The last paragraph deliberately mirrors CONFIGURE_CREDENTIAL_REMEDY in
  // github-client.ts (module-private there, phrased as a clause rather than a sentence —
  // not shared as an import). Kept in sync by hand; update both when either wording changes.
  //
  // No hard newlines WITHIN a paragraph below: oclif re-wraps this to the reader's terminal
  // width, and a hard newline mid-paragraph survives that re-wrap as a stray short line.
  static description = `Install an MJ Open App from a GitHub repository or a folder in this repository.

A folder path (for example ./openapps/analytics) installs the app from that folder. The folder must be inside the repository root, its version is the version in its mj-app.json, and its npm packages must be projects in this pnpm or yarn workspace (they are added as workspace:*).

To install from an unpublished Git branch, tag, or commit SHA instead of a published release, pass --ref <branch|tag|sha> (for example --ref next). The same ref is tried for uninstalled dependencies unless --dep-ref is provided, falling back to published releases if a dependency repo lacks that ref. Inside a joined mj dev workspace (or with --local-workspace), app packages already present in the workspace are linked with workspace:* and skip the npm registry preflight.

To install in two steps (for example with Docker), run --packages-only first: it changes only package.json, the lockfile, mj.config.cjs and angular.json and needs no database, so it can run in a Docker build. Then run --database-only where the database is available (for example at container start): it creates the schema, runs the migrations, records the app and runs its post-install steps, and changes no files.

Private repositories need a GitHub credential. GitHub returns 404 (not 403) for a repo it will not show you, so without one an install fails as though the app or its version did not exist. Set GITHUB_TOKEN in the environment, or add the repo to openApps.github.tokens (or set openApps.github.token) in mj.config.cjs.`;

  static examples = [
    '<%= config.bin %> app install https://github.com/acme/mj-crm',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --version 1.2.0',
    '<%= config.bin %> app install https://github.com/MemberJunction/more-cheese --ref next',
    '<%= config.bin %> app install https://github.com/MemberJunction/more-cheese --ref feat/new-ui --dep-ref next --local-workspace',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --verbose',
    '<%= config.bin %> app install https://github.com/MemberJunction/Integrations/CRM/HubSpot',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --non-interactive',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --dependencies-from-head mj-common',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --version 1.2.0 --packages-only',
    '<%= config.bin %> app install https://github.com/acme/mj-crm --version 1.2.0 --database-only --non-interactive',
    'GITHUB_TOKEN=$(gh auth token) <%= config.bin %> app install https://github.com/acme/private-app',
    '<%= config.bin %> app install ./openapps/analytics',
  ];

  static args = {
    source: Args.string({
      description:
        'GitHub repository URL of the Open App, or a folder in this repository that has an mj-app.json (e.g. ./openapps/analytics). For a multi-app repo, append the in-repo path to the app (e.g. https://github.com/MemberJunction/Integrations/CRM/HubSpot).',
      required: true,
    }),
  };

  static flags = {
    version: Flags.string({
      description: 'Specific version to install, or HEAD for default branch (default: latest compatible release)',
      exclusive: ['ref'],
    }),
    ref: Flags.string({
      char: 'r',
      aliases: ['branch'],
      description:
        'Git branch, tag, or commit SHA to install from (e.g. next). Mutually exclusive with --version. Also tried for uninstalled dependencies unless --dep-ref is set (falls back to published releases if a dependency repo lacks the ref)',
      helpValue: '<branch|tag|sha>',
      exclusive: ['version'],
    }),
    'dep-ref': Flags.string({
      aliases: ['deps-ref'],
      description:
        'Git branch, tag, or commit SHA to try for uninstalled transitive dependencies (overrides --ref for dependencies; falls back to published releases if a dependency repo lacks the ref)',
      helpValue: '<branch|tag|sha>',
    }),
    'local-workspace': Flags.boolean({
      description:
        'Install any manifest package already present in the pnpm/yarn workspace with workspace:* and skip its npm registry preflight (auto-enabled inside a joined mj dev workspace)',
      default: false,
    }),
    verbose: Flags.boolean({ char: 'v', description: 'Show detailed output' }),
    'non-interactive': Flags.boolean({
      description: 'Skip interactive setup prompts; post-install hooks use environment variables / defaults (for CI/headless installs)',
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
        'Run only the package step (package.json, lockfile, mj.config.cjs, angular.json) for the app and its dependencies. Opens no database connection; use in a Docker build.',
      default: false,
      exclusive: ['database-only'],
    }),
    'database-only': Flags.boolean({
      description:
        'Run only the database step (schema, migrations, app records, post-install steps) for the app and its dependencies. Changes no files; use at container start after a --packages-only build.',
      default: false,
      exclusive: ['packages-only'],
    }),
    'dangerously-ignore-dbl-underscore-schema-rule': Flags.boolean({
      hidden: true,
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(AppInstall);
    const spinner = ora();
    let failed = false;

    try {
      const result = await this.runInstall(args.source, flags);
      if (result.Success) {
        const leftDisabled = result.Status === 'Disabled';
        if (leftDisabled) {
          const label = `Installed ${DescribeInstallStep(flags)}${result.AppName} v${result.Version} (status: Disabled — package install failed)`;
          if (flags['allow-disabled']) {
            spinner.warn(chalk.yellow(label));
          } else {
            spinner.fail(chalk.red(label));
            failed = true;
          }
        } else {
          spinner.succeed(chalk.green(`Installed ${DescribeInstallStep(flags)}${result.AppName} v${result.Version}`));
        }
        if (!flags['packages-only']) {
          // The app's migrations granted its roles in SQL, which neither builds field-security rows nor
          // compiles native RLS predicates. Do it before the cache clear so the clear covers these writes.
          await ReconcileDerivedSecurityAfterAppChange('mj app install', {
            Log: (message) => this.log(message),
            Warn: (message) => this.warn(message),
          });
          const derivedSecurityEntities = ['MJ: Entity Field Permissions', 'MJ: Row Level Security Filters'];
          const cacheReport = result.MutatedEntityNames && result.MutatedEntityNames.length > 0
            ? await ClearSharedCacheAfterWrite('mj app install', undefined, [...result.MutatedEntityNames, ...derivedSecurityEntities])
            : await ClearSharedCacheAfterWrite('mj app install');
          if (cacheReport) {
            if (cacheReport.Ok) this.log(cacheReport.Message);
            else this.warn(cacheReport.Message);
          }
        }
        if (result.Summary) {
          this.log(`\n${result.Summary}`);
        }
      } else {
        spinner.fail(chalk.red(`Install failed: ${result.ErrorMessage}`));
        failed = true;
      }
    } catch (error) {
      spinner.fail('Install failed');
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

  /** Runs the package step with a context that has no database, or InstallApp for the other modes. */
  private async runInstall(rawSource: string, flags: AppInstallFlags): Promise<AppOperationResult> {
    const interactive = !flags['non-interactive'];
    if (flags['packages-only']) {
      const packageContext = BuildPackageStepContext(this, flags.verbose, interactive);
      const options = BuildInstallOptions(rawSource, flags, packageContext.RepoRoot);
      return 'Action' in options ? options : InstallAppPackages(options, packageContext);
    }
    const context = await BuildOrchestratorContext(this, flags.verbose, interactive);
    const options = BuildInstallOptions(rawSource, flags, context.RepoRoot);
    return 'Action' in options ? options : InstallApp(options, context);
  }
}

/**
 * Maps the flags to install options. A folder path becomes a `file:` locator relative to the
 * repository root; a URL is unchanged. Returns a failed result when the folder is not valid.
 */
function BuildInstallOptions(rawSource: string, flags: AppInstallFlags, repoRoot: string): InstallOptions | AppOperationResult {
  const source = NormalizeAppSource(rawSource, repoRoot);
  if ('ErrorMessage' in source) {
    return { Success: false, Action: 'Install', AppName: rawSource, Version: '', DurationSeconds: 0, ErrorMessage: source.ErrorMessage };
  }
  return {
    Source: source.Source,
    Version: flags.version,
    ...(flags.ref ? { Ref: flags.ref } : {}),
    ...(flags['dep-ref'] ? { DepRef: flags['dep-ref'] } : {}),
    ...(flags['local-workspace'] ? { LocalWorkspace: true } : {}),
    ...(flags['database-only'] ? { DatabaseOnly: true } : {}),
    Verbose: flags.verbose,
    AllowDoubleUnderscoreSchema: flags['dangerously-ignore-dbl-underscore-schema-rule'],
    DependenciesFromHead: ParseDependenciesFromHead(flags['dependencies-from-head']),
  };
}

/** The parsed flags of {@link AppInstall}. */
type AppInstallFlags = Interfaces.InferredFlags<typeof AppInstall.flags>;

/** The prefix of the success message that names which step ran. */
function DescribeInstallStep(flags: AppInstallFlags): string {
  if (flags['packages-only']) {
    return 'the packages of ';
  }
  return flags['database-only'] ? 'the database step of ' : '';
}
