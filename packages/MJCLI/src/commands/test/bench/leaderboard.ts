import { Command, Flags } from '@oclif/core';

export default class TestBenchLeaderboard extends Command {
  static description = 'Regenerate mj-bench/leaderboard/{latest,history}.json and display the ranked leaderboard';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --format json',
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
  };

  async run(): Promise<void> {
    const { MJBenchCommand } = await import('@memberjunction/testing-cli');
    const { flags } = await this.parse(TestBenchLeaderboard);

    try {
      const cmd = new MJBenchCommand();
      cmd.Leaderboard({
        OutputDir: flags['output-dir'],
        Format: flags.format as 'table' | 'json',
      });
    } catch (error) {
      this.error(error as Error);
    }
  }
}
