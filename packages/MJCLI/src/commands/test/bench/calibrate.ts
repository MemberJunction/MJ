import { Command, Errors, Flags } from '@oclif/core';

export default class TestBenchCalibrate extends Command {
  static description =
    'Run N identical-commit evaluations (or aggregate existing run artifacts) to calibrate empirical variance & false-positive rates under mj-bench/calibration/';

  static examples = [
    '<%= config.bin %> <%= command.id %> --config Standard --runs 8 --k 1',
    '<%= config.bin %> <%= command.id %> --model "Gemini 2.5 Pro" --runs 8 --dry-run',
    '<%= config.bin %> <%= command.id %> --from-dir mj-bench/runs/6.3.0 --config-slug standard --format json',
  ];

  static flags = {
    config: Flags.string({
      description: 'AI configuration name or slug to calibrate via live repeated runs',
    }),
    model: Flags.string({
      description: 'Single MJ: AI Models name or APIName to calibrate via live repeated runs',
    }),
    family: Flags.string({
      description: 'Model Family preset name or slug to calibrate via live repeated runs',
    }),
    runs: Flags.integer({
      description: 'Number of repeated identical-commit runs (N) for live variance calibration',
      default: 8,
      min: 1,
    }),
    k: Flags.integer({
      description: 'Trials per target within each calibration run',
      default: 1,
      min: 1,
    }),
    artifact: Flags.string({
      description: 'Existing benchmark run JSON artifact path to include in offline calibration (repeatable)',
      multiple: true,
    }),
    'from-dir': Flags.string({
      description: 'Directory of existing run JSON artifacts to aggregate for offline calibration',
    }),
    'config-slug': Flags.string({
      description: 'Optional config slug filter when calibrating from --from-dir or --artifact',
    }),
    definition: Flags.string({
      description: 'Path to benchmark definition manifest JSON',
    }),
    'output-dir': Flags.string({
      description: 'Repository root or mj-bench directory where calibration reports are saved',
    }),
    'suite-prefix': Flags.string({
      description: 'Prefix used to discover MJ Bench test suites in the database',
      default: 'MJ Bench',
    }),
    'judge-config': Flags.string({
      description: 'AI configuration name for judge oracles',
    }),
    'dry-run': Flags.boolean({
      description: 'Print calibration plan without executing live models',
      default: false,
    }),
    'timeout-ms': Flags.integer({
      description: 'Optional per-test timeout override in milliseconds',
    }),
    'max-cost-usd': Flags.string({
      description: 'Optional cumulative budget cap per run in USD',
    }),
    format: Flags.string({
      char: 'f',
      description: 'Output format (text or json)',
      options: ['text', 'json'],
      default: 'text',
    }),
    'skip-export': Flags.boolean({
      description: 'Print calibration statistics without writing a report under mj-bench/calibration/',
      default: false,
    }),
    'mj-version': Flags.string({
      description: 'Override MemberJunction version stamped into calibration reports',
    }),
    'git-sha': Flags.string({
      description: 'Override git SHA stamped into calibration reports',
    }),
  };

  async run(): Promise<void> {
    try {
      const { MJBenchCommand } = await import('@memberjunction/testing-cli');
      const { flags } = await this.parse(TestBenchCalibrate);

      const parsedMaxCost =
        flags['max-cost-usd'] !== undefined ? Number.parseFloat(flags['max-cost-usd']) : undefined;
      if (parsedMaxCost !== undefined && (!Number.isFinite(parsedMaxCost) || parsedMaxCost < 0)) {
        this.error('Invalid --max-cost-usd value: expected a non-negative number.', { exit: 1 });
      }

      const cmd = new MJBenchCommand();
      await cmd.Calibrate({
        Config: flags.config,
        Model: flags.model,
        Family: flags.family,
        Runs: flags.runs,
        K: flags.k,
        Artifacts: flags.artifact,
        FromDir: flags['from-dir'],
        ConfigSlug: flags['config-slug'],
        Definition: flags.definition,
        OutputDir: flags['output-dir'],
        SuitePrefix: flags['suite-prefix'],
        JudgeConfig: flags['judge-config'],
        DryRun: flags['dry-run'],
        TimeoutMs: flags['timeout-ms'],
        MaxCostUsd: parsedMaxCost,
        Format: flags.format as 'text' | 'json',
        SkipExport: flags['skip-export'],
        MjVersion: flags['mj-version'],
        GitSha: flags['git-sha'],
      });
    } catch (error) {
      if (error instanceof Errors.ExitError) {
        throw error;
      }
      this.error(error as Error, { exit: 1 });
    }
  }
}
