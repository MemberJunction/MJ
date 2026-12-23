import { Command } from '@oclif/core';

export default class TestBenchIndex extends Command {
  static description = 'Run, export, rank, and compare MJ Bench cross-configuration evaluation suites';

  static examples = [
    '<%= config.bin %> test bench run --configs "Fast,Standard,High Power" --k 3',
    '<%= config.bin %> test bench export',
    '<%= config.bin %> test bench leaderboard',
    '<%= config.bin %> test bench compare --baseline mj-bench/leaderboard/latest.json --candidate mj-bench/runs/6.2.0/run.json',
  ];

  async run(): Promise<void> {
    this.log(TestBenchIndex.description);
    this.log('Subcommands: run, export, leaderboard, compare');
  }
}
