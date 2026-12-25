import { Command, Errors, Flags } from '@oclif/core';

export default class TestBenchExport extends Command {
  static description = 'Export existing database MJ Bench suite runs into mj-bench/runs/<mj-version>/';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --mj-version 6.2.0 --output-dir ./',
  ];

  static flags = {
    definition: Flags.string({
      description: 'Path to benchmark definition manifest JSON',
    }),
    'output-dir': Flags.string({
      description: 'Repository root or mj-bench directory',
    }),
    'mj-version': Flags.string({
      description: 'Fallback MJ version when RunContextDetails omits mjVersion',
    }),
    'suite-run-id': Flags.string({
      description: 'Export only this MJ: Test Suite Runs ID (repeatable)',
      multiple: true,
    }),
    'skip-leaderboard': Flags.boolean({
      description: 'Skip regenerating leaderboards after export',
      default: false,
    }),
    force: Flags.boolean({
      char: 'f',
      description: 'Overwrite existing benchmark run artifact files',
      default: false,
    }),
  };

  async run(): Promise<void> {
    try {
      const { MJBenchCommand } = await import('@memberjunction/testing-cli');
      const { flags } = await this.parse(TestBenchExport);

      const cmd = new MJBenchCommand();
      await cmd.Export({
        Definition: flags.definition,
        OutputDir: flags['output-dir'],
        MjVersion: flags['mj-version'],
        SuiteRunIds: flags['suite-run-id'],
        SkipLeaderboard: flags['skip-leaderboard'],
        Force: flags.force,
      });
    } catch (error) {
      if (error instanceof Errors.ExitError) {
        throw error;
      }
      this.error(error as Error, { exit: 1 });
    }
  }
}
