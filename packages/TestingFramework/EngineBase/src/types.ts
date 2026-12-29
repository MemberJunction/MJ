/**
 * Core type definitions for the Testing Framework
 * These types are UI-safe and do not depend on execution logic
 */

import type { BenchmarkConfigKind } from './mj-bench.types';
import type { IMetadataProvider } from '@memberjunction/core';
import type { TrialSummaryStats } from './trial-metrics.types';

/**
 * Log message from test execution
 */
export interface TestLogMessage {
  /**
   * Timestamp when the message was logged
   */
  timestamp: Date;

  /**
   * Log level
   */
  level: 'info' | 'warn' | 'error' | 'debug';

  /**
   * Log message content
   */
  message: string;

  /**
   * Optional metadata for additional context
   */
  metadata?: Record<string, unknown>;
}

/**
 * Progress callback for test execution
 */
export interface TestProgress {
  /**
   * Current execution step
   */
  step: string;

  /**
   * Progress percentage (0-100)
   */
  percentage: number;

  /**
   * Human-readable message
   */
  message: string;

  /**
   * Additional metadata
   */
  metadata?: {
    testName?: string;
    testRun?: unknown;
    driverType?: string;
    oracleType?: string;
    [key: string]: unknown;
  };
}

/**
 * Variables to pass to a test/suite run
 */
export interface TestRunVariables {
    [variableName: string]: string | number | boolean | Date;
}

/**
 * Options for running a single test
 */
export interface TestRunOptions {
  /**
   * Verbose logging
   */
  verbose?: boolean;

  /**
   * Validate configuration without executing
   */
  dryRun?: boolean;

  /**
   * Environment context (dev, staging, prod)
   */
  environment?: string;

  /**
   * Git commit SHA for versioning
   */
  gitCommit?: string;

  /**
   * Agent/system version being tested
   */
  agentVersion?: string;

  /**
   * Optional AI Configuration ID (`MJ: AI Configurations.ID`) for matrix evaluation runs.
   * Threaded directly into `AgentRunner` and `AIPromptRunner` (`configurationId`).
   */
  aiConfigurationId?: string;

  /**
   * Optional AI Configuration display name stamped into run context metadata JSON.
   */
  aiConfigurationName?: string;

  /**
   * Optional single-model runtime pin (`MJ: AI Models.ID`) applied to agent and prompt
   * executions during `mj test bench run --model <ModelName>` without requiring per-prompt
   * metadata rows.
   */
  modelOverrideId?: string;

  /**
   * Optional single-model display name stamped into run context metadata JSON and used for
   * model-substitution verification.
   */
  modelOverrideName?: string;

  /**
   * Optional MJ Bench configuration kind (`single-model | model-family | blended-config`).
   */
  configKind?: BenchmarkConfigKind;

  /**
   * Optional vendor classification (e.g. `Google`, `Anthropic`, `OpenAI`, `Multi-Vendor`).
   */
  vendor?: string;

  /**
   * Optional model family classification (e.g. `Gemini`, `Claude`, `GPT`).
   */
  modelFamily?: string;

  /**
   * Optional cross-vendor judge AI Configuration ID (`MJ: AI Configurations.ID`) passed to
   * judge oracles (`LLMJudgeOracle`, `RubricOracle`, `DecisionJudgeOracle`).
   */
  judgeConfigurationId?: string;

  /**
   * Optional cross-vendor judge AI Configuration display name stamped into run context metadata JSON.
   */
  judgeConfigurationName?: string;

  /**
   * Optional MemberJunction release version stamped into benchmark run metadata JSON.
   */
  mjVersion?: string;

  /**
   * Optional git commit SHA stamped into benchmark run metadata JSON.
   */
  gitSha?: string;

  /**
   * Optional correlation ID grouping runs from a single MJ Bench matrix invocation.
   */
  benchmarkRunId?: string;

  /**
   * Override test configuration
   */
  configOverride?: Record<string, unknown>;

  /**
   * Experiment override for the rubric that judges this run.
   * A version here is explicit and is not replaced by the suite pin.
   */
  rubricId?: string;

  /** Explicit rubric version id. When omitted, the suite run pins the latest published version. */
  rubricVersionId?: string;

  /** Latest published version observed at suite-run start, used to pin the suite. */
  publishedRubricVersionId?: string;

  /** The target agent's default Evaluation rubric, used when nothing earlier names one. */
  agentEvaluationRubricId?: string;

  /**
   * Progress callback for real-time updates
   */
  progressCallback?: (progress: TestProgress) => void;

  /**
   * Log callback for streaming execution details to the test run log
   */
  logCallback?: (message: TestLogMessage) => void;

  /**
   * Tags to apply to the test run (JSON string array)
   */
  tags?: string;

  /**
   * Variable values to use for this run.
   * These values take highest priority in the resolution order:
   * run > suite > test > type
   */
  variables?: TestRunVariables;

  /**
   * Override the test's RepeatCount field at runtime.
   * Useful for flaky-test detection: forces every test in the run to execute
   * N times so the suite runner can compute score variance.
   * If undefined, the test's own RepeatCount is used.
   */
  repeatCountOverride?: number;

  /**
   * Additional context properties merged into `TestRun.RunContextDetails` and
   * `TestSuiteRun.RunContextDetails` (for example, `MachineProfileKey` and `MachineProfile`
   * captured during `mj test benchmark`).
   */
  RunContextExtras?: Record<string, unknown>;

  /**
   * Maximum number of trials to run concurrently when executing repeated tests (`RepeatCount > 1`
   * or `repeatCountOverride > 1`). Defaults to 1 (sequential).
   */
  maxConcurrency?: number;

  /**
   * Values of `k` to compute unbiased `pass@k` and `pass^k` metrics for during repeated trial runs.
   */
  passAtKValues?: number[];

  /**
   * Cumulative USD budget cap enforced BEFORE spawning each new trial so budgets cannot run away
   * under concurrency. For standalone `RunTest`, applies to that test's trial batch; for
   * `RunSuite`, shares a single budget ledger across all tests in the suite run.
   */
  budgetCapUSD?: number;

  /**
   * Conservative per-trial cost reservation in USD used by the pre-spawn budget guard while
   * concurrent trials are still in flight. When omitted and `budgetCapUSD > 0`, the scheduler
   * seeds from `Test.EstimatedCostUSD` or probes one trial sequentially first to reserve the
   * highest observed cost.
   */
  estimatedCostPerTrialUSD?: number;

  /**
   * Base deterministic provenance seed used to derive per-trial seeds (`DeriveTrialSeed(seed, trialIndex)`).
   * Persisted on `TestRun.ConfigurationObject.trial.seed` for audit/correlation; current built-in
   * drivers do not apply it to model sampling.
   */
  seed?: number;

  /**
   * Optional AbortSignal propagated to the TrialScheduler to cancel unstarted trials cleanly.
   */
  abortSignal?: AbortSignal;

  /**
   * Optional identifier grouping sibling trial runs (persisted in `TestRun.ConfigurationObject.trial.parentTrialGroupId`).
   */
  parentTrialGroupId?: string;

  /**
   * Optional per-call metadata provider scoped to this `RunTest` or `RunSuite` invocation.
   * Captured once at execution entry and never stored on the `TestEngine` singleton.
   */
  provider?: IMetadataProvider;
}

/**
 * Options for running a test suite
 */
export interface SuiteRunOptions extends TestRunOptions {
  /**
   * Run tests in parallel
   */
  parallel?: boolean;

  /**
   * Stop on first failure
   */
  failFast?: boolean;

  /**
   * Maximum parallel tests (if parallel=true)
   */
  maxParallel?: number;

  /**
   * Run only specific sequence numbers (e.g., [1, 3, 5] runs tests at those positions)
   */
  sequence?: number[];

  /**
   * Run only specific tests by their IDs.
   * If provided, only tests with matching IDs will be executed.
   */
  selectedTestIds?: string[];

  /**
   * Start execution from this sequence number (inclusive).
   * Tests with sequence numbers less than this value will be skipped.
   */
  sequenceStart?: number;

  /**
   * Stop execution at this sequence number (inclusive).
   * Tests with sequence numbers greater than this value will be skipped.
   */
  sequenceEnd?: number;

  /**
   * Delay in milliseconds between test executions.
   * Useful for avoiding rate limits (e.g., Auth0 brute-force protection)
   * when tests perform repeated logins from the same IP.
   */
  delayBetweenTests?: number;

  /**
   * Filter tests by transport layer ('server' | 'client' | 'all').
   * Reads `Configuration.transport` off each test (falling back to bundle-based inference
   * or 'server' when omitted). Server-side wire-companion bundles that seed state for or
   * connect a secondary GraphQL client to MJAPI (`realtime-session-guard`,
   * `calendar-event-links`) are grouped with `'client'` so they run in the MJAPI-attached
   * worker process ahead of client-transport bundles.
   */
  transport?: 'server' | 'client' | 'all';

  /**
   * Deterministic shard specification for partitioning a suite across multiple isolated
   * worker processes (`1 <= index <= total`). Applied after all other test filters using
   * duration-aware Longest Processing Time (LPT) bucketing while preserving original suite
   * sequence order within each shard.
   */
  shard?: {
    /** 1-based shard index (`1 <= index <= total`). */
    index: number;
    /** Total number of shards (`total >= 1`). */
    total: number;
  };
}

/**
 * Shared typed diagnostic metadata emitted by test drivers and judge oracles so
 * downstream classifiers (such as `mj test benchmark`) can distinguish provider,
 * credential, network, model-substitution, and judge failures from real regressions
 * without free-text probing or untyped record casts.
 */
export interface BenchmarkDiagnosticInfo {
  /** Provider HTTP status code (e.g. 401, 429, 500, 503) from structured `AIErrorInfo`. */
  HttpStatusCode?: number;
  /** Structured AI error type from `AIErrorInfo['errorType']` (e.g. `'RateLimit'`, `'Authentication'`, `'NoCredentials'`, `'NetworkError'`, `'ServiceUnavailable'`, `'InternalServerError'`). */
  AIErrorType?: string;
  /** Model ID or name explicitly requested by the test/driver/judge configuration. */
  ExpectedModel?: string;
  /** Model ID or name that actually executed the request (after failover or substitution). */
  ActualModel?: string;
  /** Structured error message when a judge oracle failed due to execution error. */
  JudgeError?: string;
  /** True when a judge oracle returned unparseable or structurally malformed output. */
  MalformedJudgeOutput?: boolean;
  /** True when the failure came from runtime execution (provider/driver/timeout error) rather than an assertion mismatch or judge rationale. */
  IsExecutionError?: boolean;
}

/**
 * Oracle evaluation result
 */
export interface OracleResult {
  /**
   * Oracle type that produced this result
   */
  oracleType: string;

  /**
   * Whether the oracle check passed
   */
  passed: boolean;

  /**
   * Numeric score (0.0 to 1.0)
   */
  score: number;

  /**
   * Human-readable message
   */
  message: string;

  /**
   * Additional details (oracle-specific)
   */
  details?: unknown;

  /**
   * Structured diagnostic metadata emitted by judge oracles for benchmark
   * inconclusive classification (provider errors, model substitution, malformed output).
   */
  diagnostics?: BenchmarkDiagnosticInfo;

  /**
   * When true, this oracle is *advisory*: its result is reported and scored for
   * diagnostics but does NOT gate the test's Passed/Failed status. Used for
   * efficiency/quality signals (e.g. step-count) that shouldn't fail an
   * otherwise-successful run. Drivers set this from the oracle's config; absent
   * or false means the oracle gates as normal.
   */
  advisory?: boolean;

  /**
   * When true, the oracle encountered an infrastructure or configuration failure
   * (timeout, missing model/prompt, provider error, malformed output) rather than
   * returning a genuine evaluation score. Calibration and disagreement telemetry
   * exclude these entries so outages never masquerade as score 0.
   */
  evaluationFailed?: boolean;
}

/**
 * Result from running a single test
 */
export interface TestRunResult {
  /**
   * Test Run ID
   */
  testRunId: string;

  /**
   * Test ID
   */
  testId: string;

  /**
   * Test name (from lookup field)
   */
  testName: string;

  /**
   * Test execution status
   */
  status: 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Timeout';

  /**
   * Overall score (0.0000 to 1.0000)
   */
  score: number;

  /**
   * Number of checks that passed
   */
  passedChecks: number;

  /**
   * Number of checks that failed
   */
  failedChecks: number;

  /**
   * Total number of checks executed (passed + failed)
   */
  totalChecks: number;

  /**
   * Number of checks skipped (tier-gated / environment gaps) — counted separately
   * from the executed totals so a partially-skipped run is visibly not full coverage.
   */
  skippedChecks?: number;

  /**
   * Oracle evaluation results
   */
  oracleResults: OracleResult[];

  /**
   * Optional sub-category or variant label for the test target.
   * Use for ad-hoc labeling or to distinguish test scenarios within the same entity type.
   * Examples: "Summarization", "Classification", "Code Review", "Multi-turn Chat"
   */
  targetType: string;

  /**
   * Entity ID identifying the type of target being tested.
   * References Entity.ID (e.g., Entity ID for "MJ: AI Agent Runs").
   */
  targetLogEntityId?: string;

  /**
   * Target entity ID (e.g., AIAgentRun.ID)
   */
  targetLogId: string;

  /**
   * Execution duration in milliseconds
   */
  durationMs: number;

  /**
   * Cost in USD
   */
  totalCost: number;

  /**
   * When execution started
   */
  startedAt: Date;

  /**
   * When execution completed
   */
  completedAt: Date;

  /**
   * Error message if status is Error
   */
  errorMessage?: string;

  /**
   * Iteration number for repeated tests (when RepeatCount > 1)
   */
  sequence?: number;

  /**
   * Resolved variables that were used for this test run
   */
  resolvedVariables?: ResolvedTestVariables;

  /**
   * Execution-tier label a tiered driver reports — e.g. Computer Use's
   * `'replay'` / `'replay-with-heal'` / `'llm'`. The tier that PRODUCED this
   * result: a replay that diverged and fell back reports `'llm'`. Reporting
   * segments tier mix / replay share by it. Absent for single-tier drivers.
   */
  tier?: string;

  /**
   * Replay telemetry, present whenever a replay was ATTEMPTED — so the drift
   * signal (`diverged` > 0) survives even a green LLM-fallback result. Absent
   * on pure-LLM runs. See {@link ReplayTelemetry}.
   */
  replay?: ReplayTelemetry;

  /**
   * Trial coordinates persisted in `TestRun.ConfigurationObject.trial` for repeated/parallel trials.
   */
  trial?: {
    index: number;
    total: number;
    parentTrialGroupId?: string;
    seed?: number;
  };

  /**
   * Structured DecisionJudge vs LLMJudge disagreement payload persisted in
   * `TestRun.ConfigurationObject.oracleDisagreement` when both judges ran.
   */
  oracleDisagreement?: {
    hasDisagreement: boolean;
    decisionScore?: number;
    llmJudgeScore?: number;
    delta?: number;
    flaggedForCalibration?: boolean;
  };

  /**
   * Aggregated trial summary statistics (`pass@k`, `pass^k`, median/p95 latency, total cost)
   * attached when executed as part of a repeated trial batch via `TrialScheduler`.
   */
  trialSummary?: TrialSummaryStats;

  /**
   * Actual chat/LLM model names/IDs observed from executed `MJ: AI Prompt Runs` for this test run.
   */
  resolvedModels?: string[];

  /**
   * Actual Decision-type model names/IDs observed from `AIDecisionRunner` for this test run.
   * Kept separate from {@link resolvedModels} so chat model config verification does not mismatch.
   */
  resolvedDecisionModels?: string[];

  /**
   * Explicit MJ Bench target ID resolved from `Test.Configuration.mjBenchTargetId`
   * or a `mj-bench:<targetId>` entry in `Test.Tags`.
   */
  mjBenchTargetId?: string;

  /**
   * Structured diagnostic metadata emitted by the driver (provider errors,
   * model substitution, execution-error flag) for downstream classifiers.
   */
  diagnostics?: BenchmarkDiagnosticInfo;
}

/**
 * Lightweight summary of a superseded FAILED attempt, oldest first, threaded
 * back to the driver by a retry loop so a retry is not a blind re-roll.
 *
 * On this branch nothing populates it — the retry loop that does lives with the
 * regression suite. It is declared here because the tiered driver already reads
 * `failureMemo` off the latest entry: replay's in-attempt LLM fallback and the
 * cross-attempt memo are the same seam, and splitting them across branches would
 * fork `ComputerUseTestDriver` for no gain.
 */
export interface PriorAttemptSummary {
  /** 1-based attempt number. */
  attempt: number;
  /** Terminal status of this superseded attempt. */
  status: 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Timeout';
  /** Score this attempt achieved. */
  score: number;
  /** How long this attempt ran, in ms. */
  durationMs: number;
  /** Error/diagnostic message from this attempt, if any. */
  errorMessage?: string;
  /**
   * The driver's non-blind retry memo for this attempt — a short, payload-free
   * "here's what went wrong last time" the driver can feed to the next attempt
   * so attempt 2+ isn't a blind re-roll. Present only when the driver produced one.
   */
  failureMemo?: string;
}

/**
 * Compact per-attempt replay outcome a tiered driver may surface.
 * Mirrors the engine's replay counts so a report's replay-health panel and the
 * "is replay lying to us?" check can be computed without the full step list.
 */
export interface ReplayTelemetry {
  /** The replay sub-tier the run dispatched into. */
  tier: 'replay' | 'replay-with-heal';
  /** Number of script steps replayed. */
  steps: number;
  /** Steps that self-healed (recorded target drifted, re-resolved). */
  healed: number;
  /** Steps that diverged (replay+heal failed) — the UI-drift signal. */
  diverged: number;
  /** Whether every step hit or healed (no unrecovered divergence). */
  allStepsSucceeded: boolean;
  /** Whether a divergence forced an in-attempt fall back to the LLM tier. */
  fellBackToLlm: boolean;
}

/**
 * Result from running a test suite
 */
export interface TestSuiteRunResult {
  /**
   * Suite Run ID
   */
  suiteRunId: string;

  /**
   * Suite ID
   */
  suiteId: string;

  /**
   * Suite name (from lookup field)
   */
  suiteName: string;

  /**
   * Suite execution status
   */
  status: 'Completed' | 'Failed' | 'Cancelled' | 'Pending' | 'Running';

  /**
   * Tests that passed
   */
  passedTests: number;

  /**
   * Tests that HARD-failed (status Failed, Error, or Timeout). Skipped tests are
   * NOT failures — they are counted in skippedTests.
   */
  failedTests: number;

  /**
   * Tests whose driver reported 'Skipped' (env-gated tier, unreachable dependency).
   * Surfaced separately so a suite run that silently shrank is visibly not a full run.
   */
  skippedTests?: number;

  /**
   * Total tests
   */
  totalTests: number;

  /**
   * Average score across all tests
   */
  averageScore: number;

  /**
   * Individual test results
   */
  testResults: TestRunResult[];

  /**
   * Total duration in milliseconds
   */
  durationMs: number;

  /**
   * Total cost in USD
   */
  totalCost: number;

  /**
   * When execution started
   */
  startedAt: Date;

  /**
   * When execution completed
   */
  completedAt: Date;

  /**
   * Resolved variables that were provided at suite run level
   */
  resolvedVariables?: ResolvedTestVariables;

  /**
   * True when one or more tests or trials were halted before completion by a budget cap or
   * AbortSignal. A truncated suite run is never reported as `'Completed'`.
   */
  truncated?: boolean;

  /**
   * Reason the suite run was truncated, when `truncated` is true.
   */
  truncationReason?: 'budget' | 'abort';

  /**
   * Per-test trial summary statistics (`pass@k`, `pass^k`, median/p95 latency, total cost)
   * keyed by `testId` for tests executed as repeated trial batches.
   */
  trialSummaries?: Record<string, TrialSummaryStats>;

  /**
   * Unique actual chat/LLM model names/IDs observed across all executed `MJ: AI Prompt Runs` in this suite run.
   */
  resolvedModels?: string[];

  /**
   * Unique actual Decision-type model names/IDs observed across all `AIDecisionRunner` calls in this suite run.
   */
  resolvedDecisionModels?: string[];
}

/**
 * Scoring weights for different evaluation dimensions
 */
export interface ScoringWeights {
  /**
   * Weight for each oracle type
   * Keys are oracle types, values are weights (should sum to 1.0)
   */
  [oracleType: string]: number;
}

/**
 * Validation result for test configuration
 */
export interface ValidationResult {
  /**
   * Whether validation passed
   */
  valid: boolean;

  /**
   * Validation errors (blocking issues)
   */
  errors: ValidationError[];

  /**
   * Validation warnings (non-blocking issues)
   */
  warnings: ValidationWarning[];
}

/**
 * Validation error
 */
export interface ValidationError {
  /**
   * Error category
   */
  category: 'configuration' | 'input' | 'expected-outcome';

  /**
   * Error message
   */
  message: string;

  /**
   * Field path (if applicable)
   */
  field?: string;

  /**
   * Suggested fix
   */
  suggestion?: string;
}

/**
 * Validation warning
 */
export interface ValidationWarning {
  /**
   * Warning category
   */
  category: 'best-practice' | 'performance' | 'cost';

  /**
   * Warning message
   */
  message: string;

  /**
   * Recommendation
   */
  recommendation?: string;
}

/**
 * Execution context details for test runs.
 * Stored as JSON in the RunContextDetails field of TestRun and TestSuiteRun entities.
 * Enables cross-server aggregation and detailed environment tracking.
 */
export interface RunContextDetails {
  /**
   * Operating system type (e.g., "darwin", "linux", "win32")
   */
  osType?: string;

  /**
   * Operating system version/release
   */
  osVersion?: string;

  /**
   * Node.js version used to run the tests
   */
  nodeVersion?: string;

  /**
   * Timezone identifier (e.g., "America/New_York", "UTC")
   */
  timezone?: string;

  /**
   * System locale (e.g., "en-US", "fr-FR")
   */
  locale?: string;

  /**
   * IP address of the machine running tests (useful for network debugging)
   */
  ipAddress?: string;

  /**
   * CI/CD provider name (e.g., "GitHub Actions", "Azure DevOps", "Jenkins")
   */
  ciProvider?: string;

  /**
   * CI/CD pipeline or workflow ID
   */
  pipelineId?: string;

  /**
   * Build number or run number from CI/CD
   */
  buildNumber?: string;

  /**
   * Git branch name
   */
  branch?: string;

  /**
   * Pull request number (if applicable)
   */
  prNumber?: string;

  /**
   * Deterministic machine capability fingerprint key (e.g. `darwin-arm64-apple-m5-16c-sqlserver22-local`).
   */
  MachineProfileKey?: string;

  /**
   * Full machine capability & calibration fingerprint captured for benchmark runs.
   */
  MachineProfile?: Record<string, unknown>;

  /**
   * AI Configuration ID (`MJ: AI Configurations.ID`) used for matrix benchmark runs.
   */
  aiConfigurationId?: string;

  /**
   * AI Configuration display name used for matrix benchmark runs.
   */
  aiConfigurationName?: string;

  /**
   * Single-model runtime pin (`MJ: AI Models.ID`) when running `--model`.
   */
  modelOverrideId?: string;

  /**
   * Single-model display name when running `--model`.
   */
  modelOverrideName?: string;

  /**
   * MJ Bench configuration kind (`single-model | model-family | blended-config`).
   */
  configKind?: BenchmarkConfigKind;

  /**
   * Vendor classification stamped into benchmark run context metadata.
   */
  vendor?: string;

  /**
   * Model family classification stamped into benchmark run context metadata.
   */
  modelFamily?: string;

  /**
   * Observed model names executed during the benchmark run.
   */
  modelsUsed?: string[];

  /**
   * Cross-vendor judge AI Configuration ID used to score benchmark runs.
   */
  judgeConfigurationId?: string;

  /**
   * Cross-vendor judge AI Configuration display name used to score benchmark runs.
   */
  judgeConfigurationName?: string;

  /**
   * Resolved chat/LLM AI model IDs / names recorded for benchmark provenance.
   */
  resolvedModels?: string[];

  /**
   * Resolved Decision-type AI model IDs / names recorded for benchmark provenance.
   */
  resolvedDecisionModels?: string[];

  /**
   * True when one or more tests or trials were halted before completion by a budget cap or
   * AbortSignal. Persisted so `mj test bench export` preserves partial/truncated status.
   */
  truncated?: boolean;

  /**
   * Reason the suite run was truncated, when `truncated` is true.
   */
  truncationReason?: 'budget' | 'abort';

  /**
   * Requested trial count (`repeatCountOverride`) for repeated/benchmark suite runs.
   */
  requestedK?: number;

  /**
   * MemberJunction release version for benchmark provenance.
   */
  mjVersion?: string;

  /**
   * Git commit SHA for benchmark provenance.
   */
  gitSha?: string;

  /**
   * Correlation ID grouping runs from a single MJ Bench invocation.
   */
  benchmarkRunId?: string;

  /**
   * Additional custom properties for extensibility
   */
  [key: string]: unknown;
}

/**
 * Oracle configuration (can have any additional properties)
 */
export interface OracleConfig {
  /**
   * Oracle-specific configuration properties
   */
  [key: string]: unknown;
}

// ============================================================================
// TEST VARIABLES SYSTEM
// ============================================================================

/**
 * Data types supported for test variables
 */
export type TestVariableDataType = 'string' | 'number' | 'boolean' | 'date';

/**
 * How the valid values for a variable are determined
 */
export type TestVariableValueSource =
  | 'static'    // Hardcoded list in possibleValues
  | 'freeform'; // Any value of the given dataType
  // Future: | 'entity'   // Pull from MJ entity (e.g., AI Configurations)

/**
 * A possible value for a static variable
 */
export interface TestVariablePossibleValue {
  /**
   * The actual value
   */
  value: string | number | boolean;

  /**
   * Display label (defaults to value.toString() if not provided)
   */
  label?: string;

  /**
   * Optional description of what this value means
   */
  description?: string;
}

/**
 * Definition of a single test variable.
 * Stored in TestType.VariablesSchema.variables array.
 */
export interface TestVariableDefinition {
  /**
   * Unique name for the variable (e.g., "AIConfiguration", "Temperature")
   */
  name: string;

  /**
   * Human-readable display name
   */
  displayName: string;

  /**
   * Description of what this variable controls
   */
  description?: string;

  /**
   * Data type of the variable value
   */
  dataType: TestVariableDataType;

  /**
   * How valid values are determined
   */
  valueSource: TestVariableValueSource;

  /**
   * For static valueSource: list of valid values
   * Each entry has a value and optional display label
   */
  possibleValues?: TestVariablePossibleValue[];

  /**
   * Default value (must match dataType)
   */
  defaultValue?: string | number | boolean | Date;

  /**
   * Whether this variable must have a value to run the test
   */
  required: boolean;
}

/**
 * Variables schema for a TestType.
 * Stored in TestType.VariablesSchema JSON column.
 */
export interface TestTypeVariablesSchema {
  /**
   * Version of the schema format (for future migrations)
   */
  schemaVersion: '1.0';

  /**
   * Variables available for tests of this type
   */
  variables: TestVariableDefinition[];
}

/**
 * Override settings for a variable at the test level
 */
export interface TestVariableOverride {
  /**
   * Whether this variable is exposed for this test.
   * If false, the variable is not available for override.
   */
  exposed: boolean;

  /**
   * Override the default value for this test
   */
  defaultValue?: string | number | boolean | Date;

  /**
   * If true, this variable cannot be overridden at suite/run level
   */
  locked?: boolean;

  /**
   * Restrict possible values to a subset of the type's values
   */
  restrictedValues?: (string | number | boolean)[];
}

/**
 * Variable configuration for a specific Test.
 * Stored in Test.Variables JSON column.
 */
export interface TestVariablesConfig {
  /**
   * Variables exposed by this test (subset of type's variables).
   * Key is the variable name from TestType.
   */
  variables: {
    [variableName: string]: TestVariableOverride;
  };
}

/**
 * Variable values for a TestSuite.
 * Stored in TestSuite.Variables JSON column.
 */
export interface TestSuiteVariablesConfig {
  /**
   * Variable values to apply to all tests in this suite.
   * Key is the variable name.
   */
  variables: {
    [variableName: string]: string | number | boolean | Date;
  };
}

/**
 * Resolved variables with metadata.
 * Used during test execution and stored in TestRun.ResolvedVariables.
 */
export interface ResolvedTestVariables {
  /**
   * The resolved values
   */
  values: {
    [variableName: string]: string | number | boolean | Date;
  };

  /**
   * Source of each resolved value (for debugging/auditing)
   */
  sources: {
    [variableName: string]: 'run' | 'suite' | 'test' | 'type';
  };
}

/**
 * Variable value type union
 */
export type TestVariableValue = string | number | boolean | Date;

// ============================================================================
// TEST RUN OUTPUT SYSTEM
// ============================================================================

/**
 * An individual output item emitted by a test driver during execution.
 * The engine persists each item as a TestRunOutput entity record.
 * Supports any media type — images, video, audio, text, JSON, HTML, etc.
 */
export interface TestRunOutputItem {
  /**
   * Name matching TestRunOutputType.Name (e.g., "Screenshot", "Log", "Video")
   */
  outputTypeName: string;

  /**
   * Chronological ordering for storyboarding outputs across steps
   */
  sequence: number;

  /**
   * Which step produced this output (for step-based tests like Computer Use)
   */
  stepNumber?: number;

  /**
   * Human-readable label (e.g., "Step 3 Screenshot")
   */
  name?: string;

  /**
   * Additional context about this output
   */
  description?: string;

  /**
   * MIME type of the output data (e.g., "image/png", "text/plain", "video/mp4")
   */
  mimeType?: string;

  /**
   * Base64-encoded binary data (images, audio, video) or text content (logs, JSON, HTML)
   */
  inlineData?: string;

  /**
   * Size of the output data in bytes
   */
  fileSizeBytes?: number;

  /**
   * Width in pixels for image or video outputs
   */
  width?: number;

  /**
   * Height in pixels for image or video outputs
   */
  height?: number;

  /**
   * Duration in seconds for audio or video outputs
   */
  durationSeconds?: number;

  /**
   * Additional metadata as JSON (e.g., URL at time of capture, tool calls, error info)
   */
  metadata?: Record<string, unknown>;
}

// ============================================================================
// WORLD FIXTURE CLAIMING SYSTEM
// ============================================================================

/** Lifecycle state of a claimable world fixture record. */
export type WorldClaimStatus = 'available' | 'claimed' | 'mutated' | 'released';

/** Allowed scalar predicate/field value types for world fixture claiming. */
export type WorldClaimScalarValue = string | number | boolean | null;

/** Field map stored on a claimable world fixture record. */
export type WorldClaimFieldMap = Record<string, WorldClaimScalarValue>;

/** Read-only predicate/update map passed into world fixture claim operations. */
export type WorldClaimPredicates = Readonly<Record<string, WorldClaimScalarValue>>;

/**
 * Snapshot of a single fixture record tracked in a world claim pool.
 * Canonical read-only records (`CanonicalReadOnly: true`, corresponding to
 * manifest `Scratch: false`) are immutable and must never be handed out for mutation.
 */
export interface WorldClaimRecord {
  /** MemberJunction entity name (e.g., `'MJ: Queries'`, `'Common: People'`). */
  EntityName: string;

  /** Record primary key value (UUID or composite string key). */
  PrimaryKeyID: string;

  /** Scalar fields indexed for predicate matching and updated on mutation/release. */
  Fields: WorldClaimFieldMap;

  /** Current claim lifecycle status. */
  Status: WorldClaimStatus;

  /** True when the record is canonical read-only world state (`Scratch: false`). */
  CanonicalReadOnly: boolean;

  /** Identifier of the test/worker that currently holds the claim lease. */
  ClaimedBy?: string;

  /** Opaque per-claim fencing token required for `MarkMutated` / `Release`. */
  ClaimToken?: string;

  /** ISO-8601 timestamp when the current claim was acquired. */
  ClaimedAt?: string;

  /** ISO-8601 timestamp when the current claim lease expires and may be reclaimed. */
  LeaseExpiresAt?: string;
}

/** Options controlling a single `Claim` or atomic `ClaimGraph` operation. */
export interface WorldClaimOptions {
  /** Logical owner identifier (e.g., worker ID, test run ID) stored on the lease. */
  OwnerId?: string;

  /** Lease duration in milliseconds before an un-mutated `'claimed'` record can be reclaimed. */
  LeaseMs?: number;

  /**
   * Optional factory invoked when no eligible pool record matches `predicates`.
   * The returned record is registered as a claimed mutable pool entry and wrapped in a handle.
   */
  Mint?: () => Promise<WorldClaimRecord>;
}

/** Specification for one node inside an atomic {@link WorldClaimClient.ClaimGraph} request. */
export interface WorldClaimGraphNodeSpec {
  /** Unique alias naming this node in the returned handle map. */
  Alias: string;

  /** MemberJunction entity name to claim from. */
  EntityName: string;

  /** Field predicates that the claimed record must satisfy. */
  Predicates: WorldClaimPredicates;

  /** Optional alias of a parent node that must be claimed before this node. */
  ParentAlias?: string;

  /**
   * Field on this entity whose value must match the claimed parent node's `PrimaryKeyID`.
   * Required when `ParentAlias` is specified.
   */
  ForeignKeyField?: string;
}

/** Lease handle returned when a mutable world fixture record is successfully claimed. */
export interface WorldClaimHandle {
  /** Snapshot of the claimed fixture record at the moment of acquisition. */
  Record: WorldClaimRecord;

  /** Opaque fencing token bound to this lease acquisition. */
  ClaimToken: string;

  /**
   * Marks the record as `'mutated'` so it is excluded from expired-lease reclamation
   * and merges optional `updatedFields` for future predicate evaluation.
   */
  MarkMutated(updatedFields?: WorldClaimPredicates): Promise<void>;

  /**
   * Releases the lease back to `'released'` (eligible for future claims matching its
   * updated fields) and merges optional `updatedFields`.
   */
  Release(updatedFields?: WorldClaimPredicates): Promise<void>;
}

/**
 * Client facade exposed on {@link SuiteFixtureContext.World} for mutex-style
 * atomic claiming of mutable world fixture records.
 */
export interface WorldClaimClient {
  /** Atomically claims a single mutable record matching `entityName` and `predicates`. */
  Claim(
    entityName: string,
    predicates: WorldClaimPredicates,
    options?: WorldClaimOptions
  ): Promise<WorldClaimHandle>;

  /**
   * Atomically claims an interconnected graph of records. If any node fails to
   * match or cannot be claimed, all earlier node claims acquired during this call
   * are rolled back before the error propagates.
   */
  ClaimGraph(
    nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
    options?: WorldClaimOptions
  ): Promise<Readonly<Record<string, WorldClaimHandle>>>;
}

/**
 * Per-suite-run fixture state established by a driver's `SetupSuite` and torn down
 * (guaranteed, via a `finally` in `TestEngine.RunSuite`) by `TeardownSuite`. Threaded
 * into every `Execute` call of that suite run via `DriverExecutionContext.fixtures`.
 *
 * Keyed by `SuiteRunID` so the per-`TypeID` cached driver instance cannot leak one
 * suite run's fixtures into another. Driver-specific payload lives under `Data`;
 * rows the driver created and must delete are recorded in `CreatedRecords` so a
 * best-effort teardown can sweep them.
 *
 * Suite hooks only fire for `mj test suite` (a suite run exists); they do NOT fire
 * for the standalone `mj test run` path, which has no suite — so fixture-dependent
 * tests must be run via a suite.
 */
export interface SuiteFixtureContext {
  /** The MJTestSuiteRunEntity.ID this fixture set belongs to. */
  SuiteRunID: string;

  /** Driver-specific fixture payload (discovered users, created query/category IDs, …). */
  Data: Record<string, unknown>;

  /** Rows the driver created and must delete; teardown sweeps these best-effort. */
  CreatedRecords: { EntityName: string; PrimaryKeyID: string }[];

  /**
   * Published rubric versions captured when the suite started, keyed by rubric id.
   * A version published after the suite starts does not replace these.
   */
  PinnedRubricVersions?: Record<string, { id: string; label: string }>;

  /**
   * Optional mutex-style fixture claim client allowing parallel mutating tests to
   * claim exclusive leases on pool records without tearing down the shared world.
   */
  World?: WorldClaimClient;
}
