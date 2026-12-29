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
    MJBenchCommand,
    DEFAULT_MJ_BENCH_CALIBRATE_RUNS,
    DEFAULT_MJ_BENCH_DEFINITION,
    DEFAULT_MJ_BENCH_K_TRIALS,
    DEFAULT_MJ_BENCH_SUITE_PREFIX,
    ParseBenchConfigList,
    ParseBenchTargetList,
    ResolveBenchRepoRoot,
    ResolveBenchGitSha,
    ResolveBenchMjVersion,
    BuildTargetScoresFromSuiteResults,
    FormatLeaderboardTable,
    FormatComparisonReport,
    FormatCalibrationReport,
    LoadComparableRun,
    type MJBenchRunOptions,
    type MJBenchExportOptions,
    type MJBenchLeaderboardOptions,
    type MJBenchCompareOptions,
    type MJBenchCalibrateOptions,
} from './commands/mj-bench';
export {
    DEFAULT_BENCHMARK_BASELINE_FILE,
    DEFAULT_BENCHMARK_HISTORY_FILE,
    DEFAULT_HEADLINE_DROP_THRESHOLD,
    DEFAULT_CRITICAL_DROP_THRESHOLD,
    MAX_CALIBRATION_FALSE_POSITIVE_RATE,
    MIN_CALIBRATION_SAMPLE_COUNT,
    ResolveBenchmarkConfig,
    DetectInconclusiveReason,
    ClassifyBenchmarkOutcome,
    ComputeBenchmarkVarianceCalibration,
    ExtractDiagnosticsFromTestResults,
    ExtractBenchmarkMetricsFromSuiteResult,
    ExtractBenchmarkMetricsFromTestResults,
    ExtractBenchmarkMetricsFromTestResult,
    EvaluateBenchmarkExitCode,
    FormatBenchmarkReport,
    ResolveGitCommitShortSha,
    type BenchmarkVerdict,
    type BenchmarkInconclusiveReason,
    type BenchmarkOutcomeClassificationInput,
    type BenchmarkOutcomeClassification,
    type BenchmarkVarianceCalibrationOptions,
    type BenchmarkVarianceCalibrationResult,
    type BenchmarkRunDiagnostics,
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
