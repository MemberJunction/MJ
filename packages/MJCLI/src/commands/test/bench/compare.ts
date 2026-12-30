import { Command, Errors, Flags } from '@oclif/core';

export default class TestBenchCompare extends Command {
  static description =
    'Compare a candidate MJ Bench run against a baseline run or leaderboard JSON and enforce release thresholds (exit 0=pass/advisory, 1=regression, 2=inconclusive)';

  static examples = [
    '<%= config.bin %> <%= command.id %> --baseline mj-bench/leaderboard/latest.json --candidate mj-bench/runs/6.2.0/run.json',
    '<%= config.bin %> <%= command.id %> --baseline mj-bench/leaderboard/latest.json --candidate mj-bench/runs/6.2.0/run.json --advisory',
  ];

  static flags = {
    baseline: Flags.string({
      description: 'Path to baseline benchmark run JSON or leaderboard JSON',
      required: true,
    }),
    candidate: Flags.string({
      description: 'Path to candidate benchmark run JSON',
      required: true,
    }),
    definition: Flags.string({
      description: 'Path to benchmark definition manifest JSON carrying gate thresholds',
    }),
    'config-slug': Flags.string({
      description: 'Optional config slug when selecting a baseline entry from a leaderboard file',
    }),
    format: Flags.string({
      char: 'f',
      description: 'Output format (text or json)',
      options: ['text', 'json'],
      default: 'text',
    }),
    advisory: Flags.boolean({
      description: 'Shadow/advisory mode: log confirmed regressions and exit 0 (inconclusive still exits 2)',
      default: false,
    }),
    'allow-missing-baseline': Flags.boolean({
      description: 'Treat a candidate whose config slug has no baseline entry yet as NEW (exit 0) instead of failing',
      default: false,
    }),
  };

  async run(): Promise<void> {
    try {
      const { MJBenchCommand } = await import('@memberjunction/testing-cli');
      const { flags } = await this.parse(TestBenchCompare);

      const cmd = new MJBenchCommand();
      const exitCode = cmd.Compare({
        Baseline: flags.baseline,
        Candidate: flags.candidate,
        Definition: flags.definition,
        ConfigSlug: flags['config-slug'],
        Format: flags.format as 'text' | 'json',
        Advisory: flags.advisory,
        AllowMissingBaseline: flags['allow-missing-baseline'],
      });
      if (exitCode !== 0) {
        this.exit(exitCode);
      }
    } catch (error) {
      if (error instanceof Errors.ExitError) {
        throw error;
      }
      this.error(error as Error, { exit: 1 });
    }
  }
}
