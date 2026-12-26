/**
 * Core type definitions for the Testing Engine
 *
 * Note: UI-safe types are defined in @memberjunction/testing-engine-base
 * This file contains execution-specific types that depend on engine internals
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  MJTestEntity,
  MJTestRunEntity,
  MJAIAgentRunEntity
} from '@memberjunction/core-entities';
import { IOracle } from './oracles/IOracle';
import type { JudgeOutputEvidence } from './utils/judge-evidence';

// Re-export all types from EngineBase for convenience
export {
  TestLogMessage,
  TestProgress,
  TestRunOptions,
  SuiteRunOptions,
  OracleResult,
  TestRunResult,
  PriorAttemptSummary,
  TestSuiteRunResult,
  ScoringWeights,
  ValidationResult,
  ValidationError,
  ValidationWarning,
  RunContextDetails,
  OracleConfig,
  // Variable system types
  TestVariableDataType,
  TestVariableValueSource,
  TestVariablePossibleValue,
  TestVariableDefinition,
  TestTypeVariablesSchema,
  TestVariableOverride,
  TestVariablesConfig,
  TestSuiteVariablesConfig,
  ResolvedTestVariables,
  TestVariableValue,
  TestRunOutputItem,
  SuiteFixtureContext,
  ReplayTelemetry,
  BenchmarkDiagnosticInfo
} from '@memberjunction/testing-engine-base';

// Import types we need for local interfaces
import {
  TestRunOptions,
  OracleResult,
  ResolvedTestVariables,
  TestRunOutputItem,
  SuiteFixtureContext,
  PriorAttemptSummary,
  ReplayTelemetry,
  BenchmarkDiagnosticInfo
} from '@memberjunction/testing-engine-base';

/**
 * Context for test driver execution
 */
export interface DriverExecutionContext {
  /**
   * Test definition
   */
  test: MJTestEntity;

  /**
   * Test run entity (for bidirectional linking)
   */
  testRun: MJTestRunEntity;

  /**
   * User context for data access
   */
  contextUser: UserInfo;

  /**
   * Runtime options
   */
  options: TestRunOptions;

  /**
   * Oracle registry for evaluations
   */
  oracleRegistry: Map<string, IOracle>;

  /**
   * Resolved variable values for this execution.
   * Variables have been resolved through the hierarchy and validated.
   * May be undefined if no variables are defined for this test type.
   */
  resolvedVariables?: ResolvedTestVariables;

  /**
   * Worker index for parallel suite execution. When set, indicates this test
   * is running in a parallel worker and drivers can use it to construct
   * session-sharing keys (e.g. "suite:<id>:worker-<index>").
   * Undefined in sequential execution.
   */
  workerIndex?: number;

  /**
   * Suite-level signals propagated from `TestSuite.Configuration` to every
   * test in the suite. `applicationContext` is the primary use case — a
   * markdown blob describing the app under test that drivers feed to the
   * controller LLM so it doesn't rediscover app structure on every test.
   *
   * Undefined when the test is not running inside a suite, or when the
   * suite's `Configuration` field is empty / malformed (a malformed JSON
   * produces a warning and undefined here — the run still proceeds).
   *
   * Drivers may also read other keys from this bag if the suite author
   * stores arbitrary signals (e.g., feature flags, environment tags) under
   * `TestSuite.Configuration`. The shape is intentionally open-ended.
   */
  suiteContext?: {
    applicationContext?: string;
    [key: string]: unknown;
  };

  /**
   * Suite-scoped fixtures established by the driver's `SetupSuite` before the first
   * test of the suite runs, threaded into every `Execute` of that suite run and torn
   * down (guaranteed) by `TeardownSuite`. Keyed by `SuiteRunID`.
   *
   * Undefined for the standalone `RunTest` path (no suite ⇒ no suite hooks fire), so
   * fixture-dependent tests must be run via `mj test suite`.
   */
  fixtures?: SuiteFixtureContext;

  /**
   * Summaries of this test's earlier FAILED attempts, oldest first, threaded in
   * by a retry loop so a retry is not a blind re-roll. A driver can read the
   * latest attempt's `failureMemo` and feed it to its engine (Computer Use sets
   * `params.PreviousAttemptSummary` from it). Undefined on the first attempt and
   * wherever nothing retries.
   */
  priorAttempts?: PriorAttemptSummary[];

  /**
   * Optional per-execution metadata provider (for example, an independent provider
   * instance created via `CreateIndependentInstance()` during concurrent trials so
   * parallel `EntityTransactionScope`s do not interleave on a shared provider).
   * Drivers should prefer `context.provider ?? this.Provider` instead of mutating
   * `this.Provider` on a shared cached driver instance.
   */
  provider?: IMetadataProvider;
}

/**
 * Result from a single turn in multi-turn test
 */
export interface TurnResult {
  /**
   * Turn number (1-indexed)
   */
  turnNumber: number;

  /**
   * Agent run for this turn
   */
  agentRun: MJAIAgentRunEntity;

  /**
   * Input payload for this turn
   */
  inputPayload?: Record<string, unknown>;

  /**
   * Output payload from this turn
   */
  outputPayload: Record<string, unknown>;

  /**
   * Oracle results for this turn (if per-turn evaluation)
   */
  oracleResults?: OracleResult[];

  /**
   * Duration in milliseconds
   */
  durationMs?: number;

  /**
   * Cost in USD
   */
  cost?: number;
}

/**
 * Result from driver execution
 */
export interface DriverExecutionResult {
  /**
   * Optional sub-category or variant label for the test target.
   * Use for ad-hoc labeling or to distinguish test scenarios within the same entity type.
   * Examples: "Summarization", "Classification", "Code Review", "Multi-turn Chat"
   */
  targetType: string;

  /**
   * Entity ID identifying the type of target being tested.
   * References Entity.ID (e.g., Entity ID for "MJ: AI Agent Runs").
   * This is the proper FK reference for entity linkage.
   */
  targetLogEntityId?: string;

  /**
   * Target entity ID (final AgentRun ID for single/multi-turn)
   */
  targetLogId: string;

  /**
   * Execution status. 'Skipped' means the driver did not execute the test's checks at
   * all (env-gated tier, unreachable dependency) — it must NEVER be reported as
   * 'Passed': a green run that silently didn't execute is indistinguishable from real
   * coverage. The MJ: Test Runs entity's Status value list already includes 'Skipped'.
   */
  status: 'Passed' | 'Failed' | 'Skipped' | 'Error' | 'Timeout';

  /**
   * Overall score
   */
  score: number;

  /**
   * Oracle results
   */
  oracleResults: OracleResult[];

  /**
   * Number of checks that passed
   */
  passedChecks: number;

  /**
   * Number of checks that failed
   */
  failedChecks: number;

  /**
   * Total number of checks EXECUTED (passed + failed). Skipped checks are counted
   * separately in skippedChecks and never inflate the executed totals.
   */
  totalChecks: number;

  /**
   * Number of checks that were skipped (tier-gated, mutation-gated, or environment
   * gaps). Optional so existing drivers that never skip need no change.
   */
  skippedChecks?: number;

  /**
   * Input data used
   */
  inputData?: unknown;

  /**
   * Expected output data
   */
  expectedOutput?: unknown;

  /**
   * Actual output data
   */
  actualOutput?: unknown;

  /**
   * Cost in USD
   */
  totalCost?: number;

  /**
   * Duration in milliseconds
   */
  durationMs?: number;

  /**
   * Error message if status is Error
   */
  errorMessage?: string;

  /**
   * Multi-turn specific: Total number of turns
   */
  totalTurns?: number;

  /**
   * Multi-turn specific: Results for each turn
   */
  turnResults?: TurnResult[];

  /**
   * Multi-turn specific: All AgentRun IDs
   */
  allAgentRunIds?: string[];

  /**
   * Structured outputs emitted by the driver (screenshots, logs, data, etc.).
   * The engine persists each item as a TestRunOutput entity record.
   */
  outputs?: TestRunOutputItem[];

  /**
   * Machine-readable failure classification a driver may compute from its run
   * signals (e.g. Computer Use's `nav-loop` / `stuck-page` / `app-error` /
   * `assertion`). Free-form so each driver owns its own taxonomy; a retry
   * scheduler keys policy on it. Absent on success.
   */
  failureClass?: string;

  /**
   * Non-blind retry memo a driver may surface from its engine on a non-passing
   * result — a short "here's what went wrong last time". A retry loop copies it
   * onto {@link PriorAttemptSummary} so the next attempt can consume it. Absent
   * on success.
   */
  failureMemo?: string;

  /**
   * Execution-tier label a tiered driver reports — e.g. Computer Use's
   * `'replay'` / `'replay-with-heal'` / `'llm'`. Free-form so each driver owns
   * its own tiering. A diverged replay that fell back to the LLM leg reports
   * `'llm'` (the tier that produced the result). Absent for single-tier drivers.
   */
  tier?: string;

  /**
   * Replay telemetry — present whenever a replay was attempted, so the drift
   * signal survives a green LLM-fallback. Copied to {@link TestRunResult.replay}.
   * Absent on pure-LLM runs.
   */
  replay?: ReplayTelemetry;

  /**
   * Actual chat/LLM model names observed from executed `MJ: AI Prompt Runs` for this test run.
   */
  resolvedModels?: string[];

  /**
   * Actual Decision-type model names observed from `AIDecisionRunner` for this test run.
   */
  resolvedDecisionModels?: string[];

  /**
   * Structured diagnostic metadata emitted by the driver (provider HTTP status,
   * AI error type, expected/actual model, execution-error flag). Copied to
   * {@link TestRunResult.diagnostics}.
   */
  diagnostics?: BenchmarkDiagnosticInfo;
}

/**
 * Oracle evaluation input
 */
export interface OracleInput {
  /**
   * The test being evaluated
   */
  test: MJTestEntity;

  /**
   * Expected output from test definition
   */
  expectedOutput?: unknown;

  /**
   * Actual output from execution
   */
  actualOutput?: unknown;

  /**
   * Target entity (e.g., AgentRun)
   */
  targetEntity?: unknown;

  /**
   * User context
   */
  contextUser: UserInfo;

  /**
   * The test run being judged. The rubric oracle uses this as the subject record.
   */
  testRunId?: string;

  /**
   * Optional metadata provider to use for entity/SQL operations during oracle evaluation.
   * If supplied, oracles should use this provider instead of the global Metadata.Provider
   * to participate in the same transaction/connection as the calling test run.
   */
  provider?: IMetadataProvider;

  /**
   * Optional cross-vendor judge AI Configuration ID (`MJ: AI Configurations.ID`) forwarded to
   * judge oracles (`LLMJudgeOracle`, `RubricOracle`, `DecisionJudgeOracle`).
   */
  judgeConfigurationId?: string;

  /**
   * Labeled, size-bounded evidence for judge oracles: the agent's final message, its final payload
   * and the artifacts the run produced. Set by drivers whose output is not all in the payload (an
   * agent that answers in its message, or one that leaves a manifest in its payload and the
   * substance in an artifact). Judge oracles read it in place of `actualOutput` when present;
   * `actualOutput` itself is unchanged, so structural oracles (schema, exact-match) are unaffected.
   */
  judgeEvidence?: JudgeOutputEvidence;
}
