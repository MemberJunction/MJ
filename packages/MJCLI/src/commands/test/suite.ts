import { Command, Flags, Args } from '@oclif/core';
import { TEST_FORMAT_FLAG, TEST_FORMAT_MAP, ResolveLegacyFormat } from '../../lib/format-compat.js';

export default class TestSuite extends Command {
  static description = 'Execute a test suite';

  static examples = [
    '<%= config.bin %> <%= command.id %> <suite-id>',
    '<%= config.bin %> <%= command.id %> --name="Agent Quality Suite"',
    '<%= config.bin %> <%= command.id %> <suite-id> --format=json',
    '<%= config.bin %> <%= command.id %> <suite-id> --output=suite-results.json',
    '<%= config.bin %> <%= command.id %> --name="MJ Explorer Regression Suite" --test="T001 - Login Smoke"',
  ];

  static args = {
    suiteId: Args.string({
      description: 'Test suite ID to execute',
      required: false,
    }),
  };

  static flags = {
    name: Flags.string({
      char: 'n',
      description: 'Test suite name to execute',
    }),
    format: TEST_FORMAT_FLAG,
    output: Flags.string({
      char: 'o',
      description: 'Output file path',
    }),
    verbose: Flags.boolean({
      char: 'v',
      description: 'Show detailed execution information',
      default: false,
    }),
    delay: Flags.integer({
      char: 'd',
      description: 'Delay in milliseconds between test executions (avoids Auth0 rate limits)',
      default: 0,
    }),
    parallel: Flags.boolean({
      char: 'p',
      description: 'Run tests in parallel with shared browser sessions',
      default: false,
    }),
    'max-parallel': Flags.integer({
      description: 'Maximum number of parallel workers (default 4)',
      default: 4,
    }),
    rubric: Flags.string({
      description: 'Rubric override for every test: name or id, optionally @version',
    }),
    'flaky-check': Flags.integer({
      description: 'Run each test N times to detect flakiness (variance > 0.3 or mixed pass/fail = flaky). Recommended: 3 or 5',
    }),
    'checks-module': Flags.string({
      description:
        'Module specifier (package name or path) side-effect-imported before the run so its ' +
        'integration check bundles register on the IntegrationCheckRegistry. Durable form: ' +
        "mj.config.cjs `testing.checkModules` (this repo loads '@memberjunction/integration-test-suite' that way).",
    }),
    'oracles-module': Flags.string({
      description:
        'Path to a JS/TS module that exports custom IOracle classes or instances. ' +
        'Each export is registered on the engine before the suite runs — used by non-MJ ' +
        'adopters to plug app-specific oracle types without modifying TestingFramework.',
    }),
    shard: Flags.string({
      description:
        'Deterministic shard specification (<index>/<total>, 1-based, e.g. --shard=1/3) for ' +
        'partitioning suite execution across isolated parallel worker processes using duration-aware LPT balancing.',
    }),
    transport: Flags.string({
      description: 'Filter suite tests by transport layer (server, client, or all).',
      options: ['server', 'client', 'all'],
    }),
    test: Flags.string({
      description: 'Run only this suite test, by exact name. Repeat the flag to run more than one.',
      multiple: true,
    }),
    'exclude-test': Flags.string({
      description: 'Exclude this suite test from execution, by exact name. Repeat the flag to exclude more than one.',
      multiple: true,
    }),
    'strict-skip-gate': Flags.boolean({
      description: 'Fail the run if ANY integration check skips, including allowlisted skips (equivalent to MJ_STRICT_SKIP_GATE=1).',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { SuiteCommand } = await import('@memberjunction/testing-cli');

    const { args, flags } = await this.parse(TestSuite);

    try {
      // Create SuiteCommand instance and execute
      // Context user will be fetched internally after MJ provider initialization
      const suiteCommand = new SuiteCommand();
      await suiteCommand.execute(args.suiteId, {
        name: flags.name,
        format: ResolveLegacyFormat({
          Format: flags.format,
          Legacy: 'console' as const,
          LegacyDefault: 'console' as const,
          Map: TEST_FORMAT_MAP,
        }),
        output: flags.output,
        verbose: flags.verbose,
        delay: flags.delay,
        parallel: flags.parallel,
        maxParallel: flags['max-parallel'],
        flakyCheck: flags['flaky-check'],
        rubric: flags.rubric,
        oraclesModule: flags['oracles-module'],
        checksModule: flags['checks-module'],
        shard: flags.shard,
        transport: flags.transport as 'server' | 'client' | 'all' | undefined,
        test: flags.test,
        excludeTest: flags['exclude-test'],
        strictSkipGate: flags['strict-skip-gate'],
      });

    } catch (error) {
      this.error(error as Error);
    }
  }
}
