import { Command, Errors, Flags } from '@oclif/core';

export default class TestBenchRun extends Command {
  static description =
    'Execute an MJ Bench matrix run across AI Configurations, Model Families, and/or zero-boilerplate single-model pins';

  static examples = [
    '<%= config.bin %> <%= command.id %> --configs "Fast,Standard,High Power" --k 3',
    '<%= config.bin %> <%= command.id %> --model "Gemini 2.5 Pro" --k 3',
    '<%= config.bin %> <%= command.id %> --models "Gemini 2.5 Pro,GPT 5.4" --family "Anthropic Claude" --k 3',
    '<%= config.bin %> <%= command.id %> --config Standard --calibrate 8 --advisory',
  ];

  static flags = {
    configs: Flags.string({
      description: 'Comma-separated AI configuration names or slugs to benchmark',
    }),
    config: Flags.string({
      description: 'Single AI configuration name or slug to benchmark (repeatable)',
      multiple: true,
    }),
    model: Flags.string({
      description: 'Single MJ: AI Models name or APIName to pin at runtime without metadata rows (repeatable)',
      multiple: true,
    }),
    models: Flags.string({
      description: 'Comma-separated MJ: AI Models names or APINames for side-by-side single-model sweeps',
    }),
    family: Flags.string({
      description: 'Model Family preset name or slug (e.g. "Google Gemini", "Anthropic Claude", "OpenAI") (repeatable)',
      multiple: true,
    }),
    k: Flags.integer({
      description: 'Number of trials per target for pass^k reliability',
      default: 3,
      min: 1,
    }),
    calibrate: Flags.integer({
      description: 'Run N identical evaluations per target and save empirical variance calibration under mj-bench/calibration/',
      min: 1,
    }),
    advisory: Flags.boolean({
      description: 'Shadow/advisory mode: report regressions without exiting with code 1 (inconclusive still exits 2)',
      default: false,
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
    'judge-config': Flags.string({
      description: 'AI configuration name for judge oracles (defaults to definition judgeConfigName)',
    }),
    'skip-export': Flags.boolean({
      description: 'Skip writing canonical run JSONs and regenerating leaderboards',
      default: false,
    }),
    'skip-leaderboard': Flags.boolean({
      description: 'Export run JSON artifacts without regenerating leaderboard/{latest,history}.json',
      default: false,
    }),
    manifest: Flags.string({
      description: 'Write a JSON manifest listing every run artifact exported by this invocation',
    }),
    'mj-version': Flags.string({
      description: 'Override MemberJunction version stamped into exported run artifacts',
    }),
    'git-sha': Flags.string({
      description: 'Override git SHA stamped into exported run artifacts',
    }),
  };

  async run(): Promise<void> {
    try {
      const { MJBenchCommand, ParseBenchTargetList } = await import('@memberjunction/testing-cli');
      const { flags } = await this.parse(TestBenchRun);

      const parsedMaxCost =
        flags['max-cost-usd'] !== undefined ? Number.parseFloat(flags['max-cost-usd']) : undefined;
      if (parsedMaxCost !== undefined && (!Number.isFinite(parsedMaxCost) || parsedMaxCost < 0)) {
        this.error('Invalid --max-cost-usd value: expected a non-negative number.', { exit: 1 });
      }

      const mergedConfigs = ParseBenchTargetList(flags.configs, flags.config);
      const mergedModels = ParseBenchTargetList(flags.models, flags.model);
      const mergedFamilies = ParseBenchTargetList(undefined, flags.family);

      if (mergedConfigs.length === 0 && mergedModels.length === 0 && mergedFamilies.length === 0) {
        this.error('Specify at least one target via --configs/--config, --model/--models, or --family.', { exit: 1 });
      }

      const cmd = new MJBenchCommand();
      await cmd.Run({
        Configs: mergedConfigs.length > 0 ? mergedConfigs.join(',') : undefined,
        Models: mergedModels.length > 0 ? mergedModels.join(',') : undefined,
        Families: mergedFamilies.length > 0 ? mergedFamilies.join(',') : undefined,
        K: flags.k,
        CalibrateRuns: flags.calibrate,
        Advisory: flags.advisory,
        Definition: flags.definition,
        OutputDir: flags['output-dir'],
        DryRun: flags['dry-run'],
        TimeoutMs: flags['timeout-ms'],
        MaxCostUsd: parsedMaxCost,
        SuitePrefix: flags['suite-prefix'],
        JudgeConfig: flags['judge-config'],
        SkipExport: flags['skip-export'],
        SkipLeaderboard: flags['skip-leaderboard'],
        ManifestPath: flags.manifest,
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
