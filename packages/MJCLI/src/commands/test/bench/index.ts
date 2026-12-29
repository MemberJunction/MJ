import { Command } from '@oclif/core';

export default class TestBenchIndex extends Command {
  static description = 'Run, export, rank, calibrate, and compare MJ Bench cross-configuration & single-model evaluation suites';

  static examples = [
    '<%= config.bin %> test bench run --configs "Fast,Standard,High Power" --k 3',
    '<%= config.bin %> test bench run --model "Gemini 2.5 Pro" --model "GPT 5.4" --k 3',
    '<%= config.bin %> test bench run --family "Google Gemini" --k 3',
    '<%= config.bin %> test bench calibrate --config Standard --runs 8',
    '<%= config.bin %> test bench export',
    '<%= config.bin %> test bench leaderboard',
    '<%= config.bin %> test bench compare --baseline mj-bench/leaderboard/latest.json --candidate mj-bench/runs/6.2.0/run.json --advisory',
  ];

  async run(): Promise<void> {
    this.log(TestBenchIndex.description);
    this.log('Subcommands: run, calibrate, export, leaderboard, compare');
  }
}
