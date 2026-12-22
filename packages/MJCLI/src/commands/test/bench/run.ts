import { Command, Flags } from '@oclif/core';

export default class TestBenchRun extends Command {
  static description = 'Execute an MJ Bench matrix run across one or more MJ: AI Configurations';

  static examples = [
    '<%= config.bin %> <%= command.id %> --configs "Fast,Standard,High Power" --k 3',
    '<%= config.bin %> <%= command.id %> --configs "gemini-frontier,claude-frontier" --k 1 --dry-run',
  ];

  static flags = {
    configs: Flags.string({
      description: 'Comma-separated AI configuration names or slugs to benchmark',
      required: true,
    }),
    k: Flags.integer({
      description: 'Number of trials per target for pass^k reliability',
      default: 3,
    }),
    definition: Flags.string({
      description: 'Path to benchmark definition manifest JSON (default: mj-bench/definitions/mj-bench-v1.0.json)',
    }),
    'output-dir': Flags.string({
      description: 'Repository root or mj-bench directory for exported artifacts and leaderboards',
    }),
    'dry-run': Flags.boolean({
      description: 'Print execution plan without running models or modifying the database',
      default: false,
    }),
    'timeout-ms': Flags.integer({
      description: 'Optional per-test timeout override in milliseconds',
    }),
    'max-cost-usd': Flags.string({
      description: 'Optional cumulative budget cap per configuration suite run in USD',
    }),
    'suite-prefix': Flags.string({
      description: 'Prefix used to discover MJ Bench test suites in the database',
      default: 'MJ Bench',
    }),
    'skip-export': Flags.boolean({
      description: 'Skip writing canonical run JSONs and regenerating leaderboards',
      default: false,
    }),
    'mj-version': Flags.string({
      description: 'Override MemberJunction version stamped into exported run artifacts',
    }),
    'git-sha': Flags.string({
      description: 'Override git SHA stamped into exported run artifacts',
    }),
  };

  async run(): Promise<void> {
    const { MJBenchCommand } = await import('@memberjunction/testing-cli');
    const { flags } = await this.parse(TestBenchRun);

    const parsedMaxCost =
      flags['max-cost-usd'] !== undefined ? Number.parseFloat(flags['max-cost-usd']) : undefined;
    if (parsedMaxCost !== undefined && (!Number.isFinite(parsedMaxCost) || parsedMaxCost < 0)) {
      this.error('Invalid --max-cost-usd value: expected a non-negative number.');
    }

    try {
      const cmd = new MJBenchCommand();
      await cmd.Run({
        Configs: flags.configs,
        K: flags.k,
        Definition: flags.definition,
        OutputDir: flags['output-dir'],
        DryRun: flags['dry-run'],
        TimeoutMs: flags['timeout-ms'],
        MaxCostUsd: parsedMaxCost,
        SuitePrefix: flags['suite-prefix'],
        SkipExport: flags['skip-export'],
        MjVersion: flags['mj-version'],
        GitSha: flags['git-sha'],
      });
    } catch (error) {
      this.error(error as Error);
    }
  }
}
