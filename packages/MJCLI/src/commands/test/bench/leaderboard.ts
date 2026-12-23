import { Command, Flags } from '@oclif/core';

export default class TestBenchLeaderboard extends Command {
  static description = 'Regenerate mj-bench/leaderboard/{latest,history}.json and display the ranked leaderboard';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --format json',
    '<%= config.bin %> <%= command.id %> --include-partial',
  ];

  static flags = {
    'output-dir': Flags.string({
      description: 'Repository root or mj-bench directory',
    }),
    format: Flags.string({
      char: 'f',
      description: 'Output format (table or json)',
      options: ['table', 'json'],
      default: 'table',
    }),
    'include-partial': Flags.boolean({
      description: 'Include partial (incomplete-coverage) runs in latest.json ranking',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { MJBenchCommand } = await import('@memberjunction/testing-cli');
    const { flags } = await this.parse(TestBenchLeaderboard);

    try {
      const cmd = new MJBenchCommand();
      cmd.Leaderboard({
        OutputDir: flags['output-dir'],
        Format: flags.format as 'table' | 'json',
        IncludePartial: flags['include-partial'],
      });
    } catch (error) {
      this.error(error as Error);
    }
  }
}
