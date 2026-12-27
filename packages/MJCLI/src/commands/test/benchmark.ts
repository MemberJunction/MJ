import { Command, Flags, Args } from '@oclif/core';
import { TEST_FORMAT_FLAG, TEST_FORMAT_MAP, ResolveLegacyFormat } from '../../lib/format-compat.js';

export default class TestBenchmark extends Command {
  static description =
    'Execute a performance benchmark test or suite through TestEngine with automatic machine capability fingerprinting and multi-profile baseline comparison';

  static examples = [
    '<%= config.bin %> <%= command.id %> --suite="Performance Benchmarks"',
    '<%= config.bin %> <%= command.id %> --suite="Performance Benchmarks" --compare --baseline-file=./benchmark-logs/baselines.json',
    '<%= config.bin %> <%= command.id %> --suite="Performance Benchmarks" --update-baseline',
    '<%= config.bin %> <%= command.id %> --test="Workspace Read Path Benchmark" --artifacts-dir=./benchmark-logs',
    '<%= config.bin %> <%= command.id %> "Performance Benchmarks" --format=json --output=benchmark.json',
  ];

  static args = {
    target: Args.string({
      description: 'Test suite ID or name to benchmark (alternative to --suite)',
      required: false,
    }),
  };

  static flags = {
    suite: Flags.string({
      char: 's',
      description: 'Test suite ID or name to benchmark',
    }),
    test: Flags.string({
      char: 't',
      description: 'Single test ID or name to benchmark',
    }),
    compare: Flags.boolean({
      description: 'Compare benchmark metrics against matching MachineProfileKey baseline (use --no-compare to disable gating)',
      default: true,
      allowNo: true,
    }),
    'update-baseline': Flags.boolean({
      description: 'Update baselines.json for the current MachineProfileKey with this run',
      default: false,
    }),
    'baseline-file': Flags.string({
      description: 'Path to multi-profile baselines.json (default: ./benchmark-logs/baselines.json)',
    }),
    'history-file': Flags.string({
      description: 'Path to append-only history.jsonl (default: ./benchmark-logs/history.jsonl)',
    }),
    'artifacts-dir': Flags.string({
      description: 'Optional directory to write latest.json and latest.md benchmark artifacts',
    }),
    'strict-timing': Flags.boolean({
      description: 'Promote WARN calibrated latency regressions to FAIL',
      default: false,
    }),
    commit: Flags.string({
      description: 'Git commit SHA override recorded in baseline and history entries',
    }),
    'db-engine': Flags.string({
      description: 'Explicit database engine override',
      options: ['sqlserver', 'postgresql'],
    }),
    'db-host-type': Flags.string({
      description: 'Explicit database host topology override',
      options: ['local-docker', 'ci-container', 'local-native', 'remote'],
    }),
    'skip-db-calibration': Flags.boolean({
      description: 'Skip the SELECT 1 database roundtrip calibration probe',
      default: false,
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment context (dev, staging, prod)',
    }),
    format: TEST_FORMAT_FLAG,
    output: Flags.string({
      char: 'o',
      description: 'Output file path for formatted benchmark report',
    }),
    verbose: Flags.boolean({
      char: 'v',
      description: 'Show detailed execution information',
      default: false,
    }),
    'checks-module': Flags.string({
      description: 'Module specifier side-effect-imported before the run so its integration check bundles register',
    }),
    'oracles-module': Flags.string({
      description: 'Path to a JS/TS module that exports custom IOracle classes or instances',
    }),
    transport: Flags.string({
      description: 'Filter suite tests by transport layer (server, client, or all)',
      options: ['server', 'client', 'all'],
    }),
    var: Flags.string({
      description: 'Variable value to pass to the test/suite (format: name=value). Repeatable.',
      multiple: true,
    }),
    'filter-test': Flags.string({
      description: 'Run only this suite test, by exact name. Repeatable.',
      multiple: true,
    }),
    'exclude-test': Flags.string({
      description: 'Exclude this suite test from execution, by exact name. Repeatable.',
      multiple: true,
    }),
    calibrate: Flags.integer({
      description: 'Run the target N times with identical config to compute empirical variance calibration (scores scaled 0-100)',
      min: 1,
    }),
    advisory: Flags.boolean({
      description: 'Shadow/advisory gate mode: report regressions labeled [ADVISORY] while exiting 0',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { BenchmarkCommand } = await import('@memberjunction/testing-cli');
    const { args, flags } = await this.parse(TestBenchmark);

    try {
      const command = new BenchmarkCommand();
      await command.Execute(args.target, {
        Suite: flags.suite,
        Test: flags.test,
        Compare: flags.compare,
        UpdateBaseline: flags['update-baseline'],
        BaselineFile: flags['baseline-file'],
        HistoryFile: flags['history-file'],
        ArtifactsDir: flags['artifacts-dir'],
        StrictTiming: flags['strict-timing'],
        Commit: flags.commit,
        DbEngine: flags['db-engine'] as 'sqlserver' | 'postgresql' | undefined,
        DbHostType: flags['db-host-type'] as 'local-docker' | 'ci-container' | 'local-native' | 'remote' | undefined,
        SkipDbCalibration: flags['skip-db-calibration'],
        Environment: flags.environment,
        format: ResolveLegacyFormat({
          Format: flags.format,
          Legacy: 'console' as const,
          LegacyDefault: 'console' as const,
          Map: TEST_FORMAT_MAP,
        }),
        output: flags.output,
        verbose: flags.verbose,
        checksModule: flags['checks-module'],
        oraclesModule: flags['oracles-module'],
        Transport: flags.transport as 'server' | 'client' | 'all' | undefined,
        Var: flags.var,
        FilterTests: flags['filter-test'],
        ExcludeTests: flags['exclude-test'],
        Calibrate: flags.calibrate,
        Advisory: flags.advisory,
      });
    } catch (error) {
      this.error(error as Error);
    }
  }
}
