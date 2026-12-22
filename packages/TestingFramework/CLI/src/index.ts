/**
 * MemberJunction Testing CLI
 *
 * Command-line interface for the Testing Framework.
 * Provides thin wrappers around Testing Engine for CLI execution.
 */

// Command implementations
export { RunCommand } from './commands/run';
export { SuiteCommand } from './commands/suite';
export { ListCommand } from './commands/list';
export { ValidateCommand } from './commands/validate';
export { ReportCommand } from './commands/report';
export { HistoryCommand } from './commands/history';
export { CompareCommand } from './commands/compare';
export { ScriptsCommand } from './commands/scripts';
export { PromoteCriteriaCommand } from './commands/promote-criteria';
export { RubricCommands } from './commands/rubric-commands';
export {
    HarborCommand,
    type HarborCliInspectOptions,
    type HarborCliExportOptions,
    type HarborCliRewardOptions,
} from './commands/harbor';
export { BenchmarkCommand } from './commands/benchmark';
export {
    DEFAULT_BENCHMARK_BASELINE_FILE,
    DEFAULT_BENCHMARK_HISTORY_FILE,
    ResolveBenchmarkConfig,
    ExtractBenchmarkMetricsFromSuiteResult,
    ExtractBenchmarkMetricsFromTestResults,
    ExtractBenchmarkMetricsFromTestResult,
    EvaluateBenchmarkExitCode,
    FormatBenchmarkReport,
    ResolveGitCommitShortSha,
    type ResolvedBenchmarkConfig,
    type BenchmarkExecutionSummary,
} from './commands/benchmark-helpers';

// Utilities
export { OutputFormatter } from './utils/output-formatter';
export { LoadCLIConfig, loadCLIConfig } from './utils/config-loader';
export { SpinnerManager } from './utils/spinner-manager';
export { CloseMJProvider, GetContextUser, closeMJProvider, getContextUser } from './lib/mj-provider';

// Types
export * from './types';
