import { Args, Command, Flags } from '@oclif/core';
import { RemoveApp } from '@memberjunction/open-app-engine';
import { confirm } from '@inquirer/prompts';
import { resolveOrPrompt, WithNonInteractiveHandling } from '../../lib/interactive-guard.js';
import ora from 'ora-classic';
import chalk from 'chalk';
import { BuildOrchestratorContext, CloseConnectionPool } from '../../utils/open-app-context.js';
import { ClearSharedCacheAfterWrite } from '../../lib/shared-cache.js';

/**
 * CLI command: `mj app remove <name>`.
 *
 * Removes an installed Open App, optionally preserving its database schema
 * and data. Prompts for confirmation unless `--yes` is passed.
 */
export default class AppRemove extends Command {
  static description = `Remove an installed MJ Open App.

An app installed from a folder in this repository is removed with the migrations and teardown scripts in that folder, so the folder must be at the installed version, also with --keep-data. If the folder was deleted or changed, restore it from git first (for example: git checkout <commit> -- openapps/<name>), then run remove again. Nothing is changed until the folder is at the installed version.`;

  static examples = [
    '<%= config.bin %> app remove acme-crm',
    '<%= config.bin %> app remove acme-crm --keep-data',
    '<%= config.bin %> app remove acme-crm --force',
  ];

  static args = {
    name: Args.string({
      description: 'Name of the installed app to remove',
      required: true,
    }),
  };

  static flags = {
    'keep-data': Flags.boolean({ description: 'Keep the database schema and data' }),
    force: Flags.boolean({ description: 'Force removal even if other apps depend on this one' }),
    yes: Flags.boolean({ char: 'y', description: 'Skip confirmation prompt' }),
    verbose: Flags.boolean({ char: 'v', description: 'Show detailed output' }),
    'dangerously-ignore-dbl-underscore-schema-rule': Flags.boolean({
      hidden: true,
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(AppRemove);
    const spinner = ora();
    let failed = false;

    if (!flags.yes) {
      // Destructive: this drops a schema. A headless run must say --yes explicitly
      // rather than have consent inferred for it.
      const confirmed = await WithNonInteractiveHandling(this, () =>
        resolveOrPrompt<boolean>({
          flagValue: undefined,
          what: `Confirmation to remove '${args.name}'`,
          suggestion: 'Pass --yes to confirm removal.',
          prompt: () =>
            confirm({
              message: `Are you sure you want to remove '${args.name}'?${flags['keep-data'] ? ' (data will be kept)' : ' This will DROP the app schema and all data.'}`,
              default: false,
            }),
        })
      );

      if (!confirmed) {
        this.log(chalk.yellow('Removal cancelled.'));
        return;
      }
    }

    try {
      const context = await BuildOrchestratorContext(this, flags.verbose);

      const result = await RemoveApp(
        {
          AppName: args.name,
          KeepData: flags['keep-data'],
          Force: flags.force,
          Verbose: flags.verbose,
          AllowDoubleUnderscoreSchema: flags['dangerously-ignore-dbl-underscore-schema-rule'],
        },
        context
      );

      if (result.Success) {
        spinner.succeed(chalk.green(`Removed ${result.AppName}`));
        const cacheReport = result.MutatedEntityNames && result.MutatedEntityNames.length > 0
          ? await ClearSharedCacheAfterWrite('mj app remove', undefined, result.MutatedEntityNames)
          : await ClearSharedCacheAfterWrite('mj app remove');
        if (cacheReport) {
          if (cacheReport.Ok) this.log(cacheReport.Message);
          else this.warn(cacheReport.Message);
        }
        if (result.Summary) {
          this.log(`\n${result.Summary}`);
        }
      } else {
        spinner.fail(chalk.red(`Remove failed: ${result.ErrorMessage}`));
        failed = true;
      }
    } catch (error) {
      spinner.fail('Remove failed');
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
}
