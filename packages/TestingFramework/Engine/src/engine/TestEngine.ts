/**
 * @fileoverview Main testing engine orchestrator
 * @module @memberjunction/testing-engine
 */

import {
    UserInfo,
    Metadata,
    IMetadataProvider,
    LogError,
    LogStatusEx,
    IsVerboseLoggingEnabled,
    BaseEntity
} from '@memberjunction/core';
import {
    MJTestEntity,
    MJTestEntity_ITestConfiguration,
    MJTestRunEntity,
    MJTestSuiteEntity,
    MJTestSuiteEntity_ITestSuiteConfiguration,
    MJTestSuiteRunEntity,
    MJTestSuiteTestEntity,
    MJTestTypeEntity,
    MJTestRubricEntity
} from '@memberjunction/core-entities';
import { BaseSingleton, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { ExtractMJBenchTargetId } from '../mj-bench/MJBenchEngine';
import {
    ProjectParallelParentCost,
    TestEngineBase,
    type TrialRunMetadata,
    type TrialSummaryStats,
} from '@memberjunction/testing-engine-base';
import {
    TrialScheduler,
    AcquireTrialBudgetProbeSlot,
    CreateTrialBudgetLedger,
    DEFAULT_SEQUENTIAL_TRIAL_DELAY_MS,
    DEFAULT_TRIAL_MAX_CONCURRENCY,
    type TrialBudgetLedger,
} from './TrialScheduler';
import { FlagOracleDisagreementForCalibration } from '../oracles/DecisionJudgeCalibration';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import { IOracle } from '../oracles/IOracle';
import { SchemaValidatorOracle } from '../oracles/SchemaValidatorOracle';
import { TraceValidatorOracle } from '../oracles/TraceValidatorOracle';
import { TraceSubAgentValidatorOracle } from '../oracles/TraceSubAgentValidatorOracle';
import { AgentDecisionOracle, ResponseWellFormedOracle } from '../oracles/AgentDecisionOracle';
import { DecisionLabelMatchOracle } from '../oracles/DecisionLabelMatchOracle';
import { DiscoveryLabelMatchOracle } from '../oracles/DiscoveryLabelMatchOracle';
import { LLMJudgeOracle } from '../oracles/LLMJudgeOracle';
import { DecisionJudgeOracle } from '../oracles/DecisionJudgeOracle';
import { ExactMatchOracle } from '../oracles/ExactMatchOracle';
import { SQLValidatorOracle } from '../oracles/SQLValidatorOracle';
import { RubricOracle } from '../oracles/RubricOracle';
import {
    TestRunOptions,
    SuiteRunOptions,
    DriverExecutionResult,
    TestRunResult,
    TestSuiteRunResult,
    TestLogMessage,
    ResolvedTestVariables,
    TestRunOutputItem,
    SuiteFixtureContext
} from '../types';
import {
    GatherExecutionContext,
    GetMachineName,
    GetMachineIdentifier
} from '../utils/execution-context';
import { VariableResolver, VariableResolutionError, RedactSecretVariables, RedactResolvedVariables } from '../utils/variable-resolver';
import { MeanExecutedScore } from '../utils/result-formatter';
import { AssignTestsToShard, EstimateTestWeightSeconds, FilterTestsByTransport } from '../utils/suite-sharding';

/** Floating-point epsilon for suite-level budget cap comparisons. */
const SUITE_BUDGET_EPSILON = 1e-12; // Prevents IEEE-754 rounding noise from falsely tripping caps

/**
 * Pure helper that merges structured MJ Bench / AI Configuration provenance fields
 * from {@link TestRunOptions} into a new `RunContextExtras` object without mutating the input.
 */
export function BuildBenchmarkContextExtras(options?: TestRunOptions): Record<string, unknown> | undefined {
    const base = options?.RunContextExtras;
    const extras: Record<string, unknown> = base ? { ...base } : {};
    if (options?.aiConfigurationId) extras['aiConfigurationId'] = options.aiConfigurationId;
    if (options?.aiConfigurationName) extras['aiConfigurationName'] = options.aiConfigurationName;
    if (options?.modelOverrideId) extras['modelOverrideId'] = options.modelOverrideId;
    if (options?.modelOverrideName) extras['modelOverrideName'] = options.modelOverrideName;
    if (options?.configKind) extras['configKind'] = options.configKind;
    if (options?.vendor) extras['vendor'] = options.vendor;
    if (options?.modelFamily) extras['modelFamily'] = options.modelFamily;
    if (options?.judgeConfigurationId) extras['judgeConfigurationId'] = options.judgeConfigurationId;
    if (options?.judgeConfigurationName) extras['judgeConfigurationName'] = options.judgeConfigurationName;
    if (options?.mjVersion) extras['mjVersion'] = options.mjVersion;
    if (options?.gitSha) extras['gitSha'] = options.gitSha;
    if (options?.benchmarkRunId) extras['benchmarkRunId'] = options.benchmarkRunId;
    if (typeof options?.repeatCountOverride === 'number' && options.repeatCountOverride > 0) {
        extras['requestedK'] = options.repeatCountOverride;
    }
    return Object.keys(extras).length > 0 ? extras : undefined;
}

/** Structural shape for providers that can mint isolated transaction-scoped instances. */
interface IndependentProviderCapable extends IMetadataProvider {
    CreateIndependentInstance(): Promise<IMetadataProvider & { ReleaseIndependentInstance?: () => Promise<void> }>;
}

/** Handle for a per-trial provider instance and its cleanup hook. */
interface TrialProviderScope {
    provider: IMetadataProvider | undefined;
    release: () => Promise<void>;
}

/** Mutable per-suite-run tracking for truncation, shared budget ledger, and trial summaries. */
interface SuiteExecutionTracker {
    truncated: boolean;
    truncationReason?: 'budget' | 'abort';
    budgetCapUSD?: number;
    budgetLedger?: TrialBudgetLedger;
    suiteExecutionConfig?: MJTestSuiteEntity_ITestSuiteConfiguration['execution'];
    trialSummaries: Record<string, TrialSummaryStats>;
}

/** Resolved trial/budget configuration for a test execution. */
interface ResolvedTrialSettings {
    repeatCount: number;
    maxConcurrency: number;
    passAtKValues?: number[];
    budgetCapUSD?: number;
    useSuiteBudgetLedger: boolean;
    estimatedCostPerTrialUSD?: number;
}

/**
 * Main testing engine that orchestrates test execution.
 *
 * Uses composition to delegate metadata operations to TestEngineBase while
 * adding execution capabilities. This avoids duplicate entity registration
 * that occurs with inheritance.
 *
 * Responsibilities:
 * - Load and instantiate test drivers via ClassFactory
 * - Manage oracle registry
 * - Execute individual tests and test suites
 * - Create and update TestRun entities
 * - Track execution timing and costs
 * - Handle errors and logging
 *
 * @example
 * ```typescript
 * const engine = TestEngine.Instance;
 * await engine.Config(false, contextUser);
 *
 * const result = await engine.RunTest('test-id', { verbose: true }, contextUser);
 * console.log(`Test ${result.status}: Score ${result.score}`);
 * ```
 */
export class TestEngine extends BaseSingleton<TestEngine> {
    private _driverCache = new Map<string, BaseTestDriver>();
    private _oracleRegistry = new Map<string, IOracle>();
    private _variableResolver = new VariableResolver();
    private _oraclesRegistered = false;

    /**
     * Active per-suite-run fixture contexts, keyed by SuiteRunID. Populated in
     * `RunSuite` before the test loop (so `runSingleTestIteration` can thread it into
     * each `Execute` via `DriverExecutionContext.fixtures`) and removed in the suite's
     * `finally`. Stashed here — NOT on the cached driver instance — because one driver
     * instance is reused per `TypeID` across suites (`_driverCache`), so a per-suite
     * key prevents one suite run's fixtures from leaking into another.
     */
    private _suiteFixtures = new Map<string, SuiteFixtureContext>();

    /**
     * Get singleton instance
     */
    public static get Instance(): TestEngine {
        return super.getInstance<TestEngine>();
    }

    /**
     * Access the contained TestEngineBase instance for metadata operations.
     */
    protected get Base(): TestEngineBase {
        return TestEngineBase.Instance;
    }

    // ========================================================================
    // DELEGATED METADATA PROPERTIES AND METHODS
    // ========================================================================

    /** Whether the base engine has been loaded/configured. */
    public get Loaded(): boolean {
        return this.Base.Loaded;
    }

    /** All loaded test types. */
    public get TestTypes(): MJTestTypeEntity[] {
        return this.Base.TestTypes;
    }

    /** All loaded tests. */
    public get Tests(): MJTestEntity[] {
        return this.Base.Tests;
    }

    /** All loaded test suites. */
    public get TestSuites(): MJTestSuiteEntity[] {
        return this.Base.TestSuites;
    }

    /** All loaded test suite tests. */
    public get TestSuiteTests(): MJTestSuiteTestEntity[] {
        return this.Base.TestSuiteTests;
    }

    /** All loaded test rubrics. */
    public get TestRubrics(): MJTestRubricEntity[] {
        return this.Base.TestRubrics;
    }

    /** All loaded test run output types. */
    public get TestOutputTypes(): BaseEntity[] {
        return this.Base.TestOutputTypes;
    }

    /** Get test type by ID. */
    public GetTestTypeByID(id: string): MJTestTypeEntity | undefined {
        return this.Base.GetTestTypeByID(id);
    }

    /** Get test type by name. */
    public GetTestTypeByName(name: string): MJTestTypeEntity | undefined {
        return this.Base.GetTestTypeByName(name);
    }

    /** Get test by ID. */
    public GetTestByID(id: string): MJTestEntity | undefined {
        return this.Base.GetTestByID(id);
    }

    /** Get test by name. */
    public GetTestByName(name: string): MJTestEntity | undefined {
        return this.Base.GetTestByName(name);
    }

    /** Get test suite by ID. */
    public GetTestSuiteByID(id: string): MJTestSuiteEntity | undefined {
        return this.Base.GetTestSuiteByID(id);
    }

    /** Get test suite by name. */
    public GetTestSuiteByName(name: string): MJTestSuiteEntity | undefined {
        return this.Base.GetTestSuiteByName(name);
    }

    /** Get test rubric by ID. */
    public GetTestRubricByID(id: string): MJTestRubricEntity | undefined {
        return this.Base.GetTestRubricByID(id);
    }

    /** Get test rubric by name. */
    public GetTestRubricByName(name: string): MJTestRubricEntity | undefined {
        return this.Base.GetTestRubricByName(name);
    }

    /** Get tests by type. */
    public GetTestsByType(typeId: string): MJTestEntity[] {
        return this.Base.GetTestsByType(typeId);
    }

    /** Get tests by tag. */
    public GetTestsByTag(tag: string): MJTestEntity[] {
        return this.Base.GetTestsByTag(tag);
    }

    /** Returns all tests associated with a given test suite, sorted by sequence. */
    public GetTestsForSuite(suiteId: string): MJTestEntity[] {
        return this.Base.GetTestsForSuite(suiteId);
    }

    /** Get active tests (Status = 'Active'). */
    public GetActiveTests(): MJTestEntity[] {
        return this.Base.GetActiveTests();
    }

    /** Get active test suites (Status = 'Active'). */
    public GetActiveTestSuites(): MJTestSuiteEntity[] {
        return this.Base.GetActiveTestSuites();
    }

    // ========================================================================
    // CONFIG
    // ========================================================================

    /**
     * Configure and load metadata, then register built-in oracles.
     *
     * @param forceRefresh - Force reload even if already loaded
     * @param contextUser - User context for data access
     * @param provider - Optional metadata provider
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Base.Config(forceRefresh, contextUser, provider);

        // Register built-in oracles once after first config
        if (!this._oraclesRegistered) {
            await this.registerBuiltInOracles();
            this._oraclesRegistered = true;
            this.log('TestEngine configured successfully');
        }
    }

    // ========================================================================
    // EXECUTION METHODS
    // ========================================================================

    /**
     * Run a single test.
     *
     * @param testId - ID of the test to run
     * @param options - Test execution options
     * @param contextUser - User context
     * @param suiteRunId - Optional suite run ID if part of a suite
     * @returns Test run result (or array of results if RepeatCount > 1)
     */
    public async RunTest(
        testId: string,
        options: TestRunOptions,
        contextUser: UserInfo,
        suiteRunId?: string | null,
        suiteTestSequence?: number | null
    ): Promise<TestRunResult | TestRunResult[]> {
        const startTime = Date.now();
        const callProvider = options.provider;
        this.log(`Starting test execution: ${testId}`, options.verbose);

        try {
            // Progress: Loading test
            options.progressCallback?.({
                step: 'loading_test',
                percentage: 10,
                message: 'Loading test configuration',
                metadata: { testId }
            });

            // Load test entity from cache
            const test = await this.loadTest(testId);
            if (!test) {
                throw new Error(`Test not found: ${testId}`);
            }

            // Get tags from options
            const tags = options.tags;

            // Resolve repeat count using runtime option -> test config -> test.RepeatCount -> default
            const resolved = this.resolveTrialSettings(test, undefined, options, false);
            if (resolved.repeatCount > 1) {
                return await this.runRepeatedTest(
                    test, resolved.repeatCount, options, contextUser, suiteRunId, suiteTestSequence, startTime, tags,
                    undefined, undefined, undefined, undefined, callProvider
                );
            }

            if (options.abortSignal?.aborted) {
                return this.createSkippedTestResult(test, 'Skipped: aborted by AbortSignal before test started');
            }
            if (resolved.budgetCapUSD !== undefined && resolved.budgetCapUSD <= SUITE_BUDGET_EPSILON) {
                return this.createSkippedTestResult(
                    test,
                    `Skipped: budget cap ($${resolved.budgetCapUSD.toFixed(4)}) exceeded before test started`
                );
            }

            // Single execution - delegate to helper method
            return await this.runSingleTestIteration(
                test, suiteRunId, suiteTestSequence ?? null, options, contextUser, startTime, tags,
                undefined, undefined, undefined, undefined, callProvider
            );

        } catch (error) {
            this.logError(`Test execution failed: ${testId}`, error as Error);
            throw error;
        }
    }

    /**
     * Run a test suite.
     *
     * @param suiteId - ID of the test suite to run
     * @param options - Suite execution options (extends TestRunOptions with suite-specific options)
     * @param contextUser - User context
     * @returns Test suite run result
     */
    public async RunSuite(
        suiteId: string,
        options: SuiteRunOptions,
        contextUser: UserInfo
    ): Promise<TestSuiteRunResult> {
        const startTime = Date.now();
        const callProvider = options.provider;
        this.log(`Starting test suite execution: ${suiteId}`, options.verbose);

        try {
            // Load suite entity from cache
            const suite = await this.loadSuite(suiteId);
            if (!suite) {
                throw new Error(`Test suite not found: ${suiteId}`);
            }

            // Load suite tests from cache
            let tests = await this.loadSuiteTests(suiteId);
            if (tests.length === 0) {
                throw new Error(`No tests found in suite: ${suiteId}`);
            }

            // Apply test selection filters
            tests = this.filterTestsForExecution(suiteId, tests, options);
            if (tests.length === 0) {
                throw new Error(`No tests match the selection criteria for suite: ${suiteId}`);
            }

            this.log(`Running ${tests.length} tests (after filtering)`, options.verbose);

            // Create TestSuiteRun entity
            const suiteRun = await this.createSuiteRun(suite, contextUser, options, callProvider);

            // Store resolved variables on suite run if provided (with secret keys redacted)
            if (options.variables && Object.keys(options.variables).length > 0) {
                suiteRun.ResolvedVariables = JSON.stringify({
                    values: RedactSecretVariables(options.variables),
                    sources: Object.keys(options.variables).reduce((acc, key) => {
                        acc[key] = 'run';
                        return acc;
                    }, {} as Record<string, string>)
                });
                await suiteRun.Save();
            }

            // Get suite variables for passing to tests
            const suiteVariablesJson = suite.Variables;

            // Extract suite-level applicationContext and execution defaults from suite.Configuration
            const suiteContext = this.extractSuiteContext(suite);
            const suiteExecutionConfig = this.readSuiteExecutionConfig(suite);
            const suiteBudgetCapRaw = options.budgetCapUSD ?? suiteExecutionConfig?.budgetCapUSD;
            const suiteBudgetCap = typeof suiteBudgetCapRaw === 'number' && Number.isFinite(suiteBudgetCapRaw) && suiteBudgetCapRaw >= 0
                ? suiteBudgetCapRaw
                : undefined;
            const tracker: SuiteExecutionTracker = {
                truncated: false,
                budgetCapUSD: suiteBudgetCap,
                budgetLedger: suiteBudgetCap !== undefined ? CreateTrialBudgetLedger() : undefined,
                suiteExecutionConfig,
                trialSummaries: {},
            };

            // Suite-scoped fixture lifecycle (D6). Resolve the distinct driver(s) for the
            // suite's tests, give them ONE shared SuiteFixtureContext keyed by suiteRunId
            // (stashed in `_suiteFixtures` so `runSingleTestIteration` threads it into each
            // Execute via DriverExecutionContext.fixtures), run SetupSuite before the tests,
            // and GUARANTEE TeardownSuite + updateSuiteRun in a finally — so fixtures are
            // cleaned up on pass, fail, a thrown Execute, and a 'Timeout'. Teardown is
            // best-effort (it logs and never rethrows, so cleanup can't fail the suite).
            const fixtures: SuiteFixtureContext = { SuiteRunID: suiteRun.ID, Data: {}, CreatedRecords: [] };
            this._suiteFixtures.set(suiteRun.ID, fixtures);
            const suiteDrivers = await this.resolveSuiteDrivers(tests, contextUser);

            let testResults: TestRunResult[] = [];
            try {
                for (const driver of suiteDrivers) {
                    await driver.SetupSuite(fixtures, contextUser);
                }

                // Execute tests — parallel or sequential
                if (options.parallel && tests.length > 1) {
                    testResults = await this.runTestsParallel(tests, options, contextUser, suiteRun, suiteVariablesJson, suiteContext, tracker, callProvider);
                } else {
                    testResults = await this.runTestsSequential(tests, options, contextUser, suiteRun.ID, suiteVariablesJson, suiteContext, tracker, callProvider);
                }
            } finally {
                for (const driver of suiteDrivers) {
                    try {
                        await driver.TeardownSuite(fixtures, contextUser);
                    } catch (teardownErr) {
                        this.logError(`TeardownSuite failed (best-effort, ignored)`, teardownErr as Error);
                    }
                }
                this._suiteFixtures.delete(suiteRun.ID);
                // Update TestSuiteRun entity with results (guaranteed even on a SetupSuite throw)
                await this.updateSuiteRun(suiteRun, testResults, startTime, tracker);
            }

            // Calculate suite-level metrics. Skipped tests are neither passed nor failed:
            // they count separately, and the average score is computed over EXECUTED tests
            // only (a skip must not drag the average down, nor pad it up).
            const passedTests = testResults.filter(r => r.status === 'Passed').length;
            const failedTests = testResults.filter(r => r.status === 'Failed' || r.status === 'Error' || r.status === 'Timeout').length;
            const skippedTests = testResults.filter(r => r.status === 'Skipped').length;
            const avgScore = MeanExecutedScore(testResults);

            const costProjection = ProjectParallelParentCost(
                testResults.map(r => ({
                    TestRunId: r.testRunId,
                    CostUSD: r.totalCost,
                    ParentTrialGroupId: r.trial?.parentTrialGroupId,
                    IsParallelParent: false,
                }))
            );

            const resolvedModels = [...new Set(
                testResults.flatMap(r => r.resolvedModels ?? []).map(m => m.trim()).filter(Boolean)
            )];
            const resolvedDecisionModels = [...new Set(
                testResults.flatMap(r => r.resolvedDecisionModels ?? []).map(m => m.trim()).filter(Boolean)
            )];
            const result: TestSuiteRunResult = {
                suiteRunId: suiteRun.ID,
                suiteId: suite.ID,
                suiteName: suite.Name,
                status: suiteRun.Status as 'Completed' | 'Failed' | 'Cancelled' | 'Pending' | 'Running',
                passedTests,
                failedTests,
                skippedTests,
                totalTests: testResults.length,
                averageScore: avgScore,
                testResults,
                durationMs: Date.now() - startTime,
                totalCost: costProjection.TotalCostUSD,
                startedAt: suiteRun.StartedAt!,
                completedAt: suiteRun.CompletedAt!,
                ...(tracker.truncated ? { truncated: true, truncationReason: tracker.truncationReason } : {}),
                ...(Object.keys(tracker.trialSummaries).length > 0 ? { trialSummaries: tracker.trialSummaries } : {}),
                ...(resolvedModels.length > 0 ? { resolvedModels } : {}),
                ...(resolvedDecisionModels.length > 0 ? { resolvedDecisionModels } : {}),
            };

            this.log(
                `Suite completed: ${result.status} (${passedTests}/${testResults.length} passed` +
                (skippedTests > 0 ? `, ${skippedTests} SKIPPED — not executed` : '') + `)`,
                options.verbose
            );
            return result;

        } catch (error) {
            this.logError(`Suite execution failed: ${suiteId}`, error as Error);
            throw error;
        }
    }

    /**
     * Run tests sequentially (original behavior).
     * @private
     */
    private async runTestsSequential(
        tests: MJTestEntity[],
        options: SuiteRunOptions,
        contextUser: UserInfo,
        suiteRunId: string,
        suiteVariablesJson: string | null,
        suiteContext?: Record<string, unknown>,
        tracker?: SuiteExecutionTracker,
        callProvider?: IMetadataProvider
    ): Promise<TestRunResult[]> {
        const testResults: TestRunResult[] = [];
        let testSequence = 1;

        for (const test of tests) {
            if (options.abortSignal?.aborted) {
                if (tracker) {
                    tracker.truncated = true;
                    tracker.truncationReason = 'abort';
                }
                testResults.push(this.createSkippedTestResult(test, 'Skipped: aborted by AbortSignal before test started', testSequence));
                testSequence++;
                continue;
            }

            if (testSequence > 1 && options.delayBetweenTests && options.delayBetweenTests > 0) {
                this.log(`Waiting ${options.delayBetweenTests}ms before next test...`, options.verbose);
                await new Promise(resolve => setTimeout(resolve, options.delayBetweenTests));
            }

            try {
                const result = await this.runTestWithSuiteVariables(
                    test.ID, options, contextUser, suiteRunId, testSequence, suiteVariablesJson, undefined, suiteContext, tracker, callProvider
                );
                if (Array.isArray(result)) {
                    testResults.push(...result);
                } else {
                    testResults.push(result);
                }
            } catch (error) {
                this.logError(`Test failed in suite: ${test.Name}`, error as Error);
            } finally {
                testSequence++;
            }
        }

        return testResults;
    }

    /**
     * Extract the bag of suite-level signals from `TestSuite.Configuration`.
     * Returns `undefined` when Configuration is empty or unparseable so callers
     * can keep their context optional and degrade gracefully.
     */
    private extractSuiteContext(suite: MJTestSuiteEntity): Record<string, unknown> | undefined {
        const raw = suite.Configuration;
        if (!raw || !raw.trim()) {
            return undefined;
        }
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
            this.log(`Suite Configuration parsed but is not an object (got ${typeof parsed}); ignoring`);
            return undefined;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.log(`Warning: suite.Configuration JSON is malformed — running without suite context. Error: ${msg}`);
            return undefined;
        }
    }

    /**
     * Run tests in parallel across multiple workers. Each worker runs its
     * share of tests sequentially. The test driver (not the engine) manages
     * browser resource sharing via HeadlessBrowserEngine singleton — the
     * TestEngine only passes workerIndex so the driver can construct a key.
     * @private
     */
    private async runTestsParallel(
        tests: MJTestEntity[],
        options: SuiteRunOptions,
        contextUser: UserInfo,
        suiteRun: MJTestSuiteRunEntity,
        suiteVariablesJson: string | null,
        suiteContext?: Record<string, unknown>,
        tracker?: SuiteExecutionTracker,
        callProvider?: IMetadataProvider
    ): Promise<TestRunResult[]> {
        const maxWorkers = Math.min(options.maxParallel ?? 4, tests.length);
        this.log(`Starting parallel execution: ${tests.length} tests across ${maxWorkers} workers`);

        // Partition tests into worker groups (round-robin)
        const workerGroups: Array<{ test: MJTestEntity; sequence: number }[]> = Array.from({ length: maxWorkers }, () => []);
        tests.forEach((test, i) => {
            workerGroups[i % maxWorkers].push({ test, sequence: i + 1 });
        });

        // Execute workers concurrently with staggered starts
        const workerPromises = workerGroups.map((group, workerIndex) => {
            // Stagger worker starts to avoid simultaneous Auth0 logins
            const staggerMs = workerIndex * 2500;
            return new Promise<TestRunResult[]>((resolve, reject) => {
                setTimeout(() => {
                    this.log(`Worker ${workerIndex + 1}/${maxWorkers} starting (${group.length} tests)`);
                    this.executeParallelWorker(
                        group, workerIndex, options, contextUser, suiteRun.ID, suiteVariablesJson, suiteContext, tracker, callProvider
                    ).then(resolve, reject);
                }, staggerMs);
            });
        });

        const settled = await Promise.allSettled(workerPromises);

        // Merge results from all workers
        const allResults: TestRunResult[] = [];
        for (let i = 0; i < settled.length; i++) {
            const result = settled[i];
            if (result.status === 'fulfilled') {
                allResults.push(...result.value);
            } else {
                this.logError(`Worker ${i + 1} failed`, result.reason as Error);
            }
        }

        // Sort by original sequence to maintain consistent reporting
        allResults.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

        return allResults;
    }

    /**
     * Execute a batch of tests sequentially within a single worker.
     * Mints an independent provider per worker (released in `finally`) so
     * concurrent single-run tests and sequential repeats do not share a provider.
     * @private
     */
    private async executeParallelWorker(
        group: Array<{ test: MJTestEntity; sequence: number }>,
        workerIndex: number,
        options: SuiteRunOptions,
        contextUser: UserInfo,
        suiteRunId: string,
        suiteVariablesJson: string | null,
        suiteContext?: Record<string, unknown>,
        tracker?: SuiteExecutionTracker,
        callProvider?: IMetadataProvider
    ): Promise<TestRunResult[]> {
        const results: TestRunResult[] = [];
        let workerScope: TrialProviderScope | undefined;

        try {
            for (let i = 0; i < group.length; i++) {
                const { test, sequence } = group[i];
                if (options.abortSignal?.aborted) {
                    if (tracker) {
                        tracker.truncated = true;
                        tracker.truncationReason = 'abort';
                    }
                    results.push(this.createSkippedTestResult(test, 'Skipped: aborted by AbortSignal before test started', sequence));
                    continue;
                }
                if (!workerScope) {
                    const baseProvider = callProvider ?? Metadata.Provider; // global-provider-ok: fallback when no per-call provider was supplied
                    try {
                        workerScope = await this.createTrialProvider(baseProvider);
                    } catch (mintError) {
                        const err = mintError instanceof Error ? mintError : new Error(String(mintError));
                        this.logError(`[Worker ${workerIndex + 1}] Failed to mint independent provider`, err);
                        for (let j = i; j < group.length; j++) {
                            const remaining = group[j];
                            results.push(this.createErrorTestResult(remaining.test, `Failed to mint independent provider for worker ${workerIndex + 1}: ${err.message}`, remaining.sequence));
                        }
                        return results;
                    }
                }
                try {
                    this.log(`[Worker ${workerIndex + 1}] Running: ${test.Name}`, options.verbose);
                    const result = await this.runTestWithSuiteVariables(
                        test.ID, options, contextUser, suiteRunId, sequence, suiteVariablesJson, workerIndex, suiteContext, tracker, workerScope.provider
                    );
                    if (Array.isArray(result)) {
                        results.push(...result);
                    } else {
                        results.push(result);
                    }
                } catch (error) {
                    this.logError(`[Worker ${workerIndex + 1}] Test failed: ${test.Name}`, error as Error);
                }
            }
        } finally {
            await workerScope?.release();
        }

        return results;
    }

    /**
     * Run a test with suite variables context (used by RunSuite).
     * @private
     */
    private async runTestWithSuiteVariables(
        testId: string,
        options: TestRunOptions,
        contextUser: UserInfo,
        suiteRunId: string,
        suiteTestSequence: number,
        suiteVariablesJson: string | null,
        workerIndex?: number,
        suiteContext?: Record<string, unknown>,
        tracker?: SuiteExecutionTracker,
        executionProvider?: IMetadataProvider
    ): Promise<TestRunResult | TestRunResult[]> {
        const startTime = Date.now();
        const callProvider = executionProvider ?? options.provider;

        // Load test entity from cache
        const test = await this.loadTest(testId);
        if (!test) {
            throw new Error(`Test not found: ${testId}`);
        }

        // Get tags from options
        const tags = options.tags;

        // Resolve settings using runtime -> test config -> suite config -> defaults
        const resolved = this.resolveTrialSettings(test, tracker?.suiteExecutionConfig, options, true);
        if (resolved.repeatCount > 1) {
            return await this.runRepeatedTest(
                test, resolved.repeatCount, options, contextUser, suiteRunId, suiteTestSequence,
                startTime, tags, suiteVariablesJson, workerIndex, suiteContext, tracker, callProvider
            );
        }

        // Guard single-test runs against the suite's shared budget ledger when configured
        const ledger = tracker?.budgetLedger;
        const suiteCap = tracker?.budgetCapUSD;
        const getReservation = () => Math.max(resolved.estimatedCostPerTrialUSD ?? 0, ledger?.MaxObservedCostUSD ?? 0);
        let releaseProbe: (() => void) | undefined;
        let reservation = 0;
        let reserved = false;
        try {
            if (suiteCap !== undefined && ledger) {
                if (getReservation() === 0 && ledger.MaxObservedCostUSD === 0) {
                    const acquired = await AcquireTrialBudgetProbeSlot([ledger], options.abortSignal);
                    if (acquired === 'aborted') {
                        tracker!.truncated = true;
                        tracker!.truncationReason = 'abort';
                        return this.createSkippedTestResult(
                            test,
                            'Skipped: aborted by AbortSignal before test started',
                            suiteTestSequence
                        );
                    }
                    releaseProbe = acquired;
                }
                reservation = getReservation();
                const projected = ledger.SpentUSD + ledger.ReservedUSD + reservation;
                const overBudget = suiteCap <= SUITE_BUDGET_EPSILON
                    ? true
                    : reservation > 0
                        ? projected > suiteCap + SUITE_BUDGET_EPSILON
                        : ledger.SpentUSD >= suiteCap - SUITE_BUDGET_EPSILON;
                if (overBudget) {
                    tracker!.truncated = true;
                    tracker!.truncationReason = tracker!.truncationReason ?? 'budget';
                    return this.createSkippedTestResult(
                        test,
                        `Skipped: budget cap ($${suiteCap.toFixed(4)}) exceeded before test started`,
                        suiteTestSequence
                    );
                }
                ledger.ReservedUSD += reservation;
                reserved = true;
            }

            const singleResult = await this.runSingleTestIteration(
                test, suiteRunId, suiteTestSequence, options, contextUser, startTime, tags,
                suiteVariablesJson, workerIndex, suiteContext, undefined, callProvider
            );
            if (ledger && suiteCap !== undefined) {
                const cost = Number.isFinite(singleResult.totalCost) && singleResult.totalCost > 0 ? singleResult.totalCost : 0;
                ledger.SpentUSD += cost;
                if (cost > ledger.MaxObservedCostUSD) {
                    ledger.MaxObservedCostUSD = cost;
                }
            }
            return singleResult;
        } finally {
            if (reserved && ledger && suiteCap !== undefined) {
                ledger.ReservedUSD = Math.max(0, ledger.ReservedUSD - reservation);
            }
            releaseProbe?.();
        }
    }

    /**
     * Register a custom oracle.
     *
     * @param oracle - Oracle implementation
     */
    public RegisterOracle(oracle: IOracle): void {
        this._oracleRegistry.set(oracle.type, oracle);
        this.log(`Registered oracle: ${oracle.type}`);
    }

    /**
     * Get registered oracle by type.
     *
     * @param type - Oracle type
     * @returns Oracle instance or undefined
     */
    public GetOracle(type: string): IOracle | undefined {
        return this._oracleRegistry.get(type);
    }

    /**
     * Get all registered oracle types.
     *
     * @returns Array of oracle type names
     */
    public GetOracleTypes(): string[] {
        return Array.from(this._oracleRegistry.keys());
    }

    /**
     * Get the variable resolver instance.
     * Useful for CLI to parse and validate variables.
     */
    public get VariableResolver(): VariableResolver {
        return this._variableResolver;
    }

    /**
     * Register built-in oracles.
     * @private
     */
    private async registerBuiltInOracles(): Promise<void> {
        this.RegisterOracle(new SchemaValidatorOracle());
        this.RegisterOracle(new TraceValidatorOracle());
        this.RegisterOracle(new TraceSubAgentValidatorOracle());
        this.RegisterOracle(new AgentDecisionOracle());
        this.RegisterOracle(new ResponseWellFormedOracle());
        this.RegisterOracle(new DecisionLabelMatchOracle());
        this.RegisterOracle(new DiscoveryLabelMatchOracle());
        this.RegisterOracle(new LLMJudgeOracle());
        this.RegisterOracle(new DecisionJudgeOracle());
        this.RegisterOracle(new ExactMatchOracle());
        this.RegisterOracle(new SQLValidatorOracle());
        this.RegisterOracle(new RubricOracle());
    }

    /**
     * Get or create test driver instance.
     * @private
     */
    private async getDriver(testType: MJTestTypeEntity, contextUser: UserInfo): Promise<BaseTestDriver> {
        // Check cache
        const cached = this._driverCache.get(testType.ID);
        if (cached) {
            return cached;
        }

        // Create new instance via ClassFactory
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(
            BaseTestDriver,
            testType.DriverClass
        );

        if (!driver) {
            throw new Error(`Failed to create driver: ${testType.DriverClass}`);
        }

        // Cache and return
        this._driverCache.set(testType.ID, driver);
        return driver;
    }

    /**
     * Resolve the distinct driver instance(s) for a suite's tests, so suite-scoped
     * `SetupSuite`/`TeardownSuite` hooks fire once per driver regardless of how many
     * tests share a type. A suite is almost always homogeneous (one TypeID ⇒ one
     * driver, hooked once); a mixed-type suite hooks each distinct driver once, all
     * sharing the one `SuiteFixtureContext`. Tests whose type can't be resolved are
     * skipped here (they fail later in `runSingleTestIteration` with a clear error).
     * @private
     */
    private async resolveSuiteDrivers(tests: MJTestEntity[], contextUser: UserInfo): Promise<BaseTestDriver[]> {
        const seenTypeIds = new Set<string>();
        const drivers: BaseTestDriver[] = [];
        for (const test of tests) {
            if (seenTypeIds.has(test.TypeID)) {
                continue;
            }
            seenTypeIds.add(test.TypeID);
            const testType = this.GetTestTypeByID(test.TypeID);
            if (!testType) {
                continue;
            }
            drivers.push(await this.getDriver(testType, contextUser));
        }
        return drivers;
    }

    /**
     * Get test entity from cache.
     * @private
     */
    private async loadTest(testId: string): Promise<MJTestEntity> {
        // Use cached test instead of loading from DB
        const test = this.GetTestByID(testId);
        if (!test) {
            throw new Error(`Test not found in cache: ${testId}`);
        }
        return test;
    }

    /**
     * Get suite entity from cache.
     * @private
     */
    private async loadSuite(suiteId: string): Promise<MJTestSuiteEntity> {
        // Use cached suite instead of loading from DB
        const suite = this.GetTestSuiteByID(suiteId);
        if (!suite) {
            throw new Error(`Test suite not found in cache: ${suiteId}`);
        }
        return suite;
    }

    /**
     * Get tests for a suite from cache (sorted by sequence).
     * @private
     */
    private async loadSuiteTests(suiteId: string): Promise<MJTestEntity[]> {
        // Use cached test suite tests and tests instead of querying DB
        return this.GetTestsForSuite(suiteId);
    }

    /**
     * Filter tests based on suite run options.
     * @private
     */
    private filterTestsForExecution(
        suiteId: string,
        tests: MJTestEntity[],
        options: SuiteRunOptions
    ): MJTestEntity[] {
        // Get suite test mappings to access sequence numbers
        const suiteTests = this.TestSuiteTests.filter(st => UUIDsEqual(st.SuiteID, suiteId));

        // Create a map of testId -> sequence for efficient lookup
        const testSequenceMap = new Map<string, number>();
        const testMembershipStatus = new Map<string, string>();
        for (const st of suiteTests) {
            testSequenceMap.set(st.TestID, st.Sequence);
            testMembershipStatus.set(st.TestID, st.Status);
        }

        let filteredTests = [...tests];

        // Honor the suite-membership Status: only 'Active' memberships execute. A membership
        // marked 'Skip' or 'Disabled' (MJTestSuiteTest.Status) is excluded from the run — this
        // is how a suite parks a test it isn't ready to run (e.g. one that needs MJAPI) without
        // deleting the membership. Missing status is treated as active (defensive).
        const beforeStatus = filteredTests.length;
        filteredTests = filteredTests.filter(t => {
            const status = testMembershipStatus.get(t.ID);
            return status == null || status === 'Active';
        });
        if (filteredTests.length !== beforeStatus) {
            this.log(`Excluded ${beforeStatus - filteredTests.length} test(s) with non-Active suite membership status`);
        }

        // Filter by selectedTestIds if provided
        if (options.selectedTestIds && options.selectedTestIds.length > 0) {
            const selectedIds = new Set(options.selectedTestIds);
            filteredTests = filteredTests.filter(t => selectedIds.has(t.ID));
            this.log(`Filtered to ${filteredTests.length} tests by selectedTestIds`, options.verbose);
        }

        // Filter by sequence range if provided
        if (options.sequenceStart != null || options.sequenceEnd != null) {
            const start = options.sequenceStart ?? 1;
            const end = options.sequenceEnd ?? Number.MAX_SAFE_INTEGER;

            filteredTests = filteredTests.filter(test => {
                const seq = testSequenceMap.get(test.ID);
                if (seq == null) return false;
                return seq >= start && seq <= end;
            });
            this.log(`Filtered to ${filteredTests.length} tests by sequence range [${start}-${end}]`, options.verbose);
        }

        // Filter by specific sequence numbers if provided
        if (options.sequence && options.sequence.length > 0) {
            const sequenceSet = new Set(options.sequence);
            filteredTests = filteredTests.filter(test => {
                const seq = testSequenceMap.get(test.ID);
                if (seq == null) return false;
                return sequenceSet.has(seq);
            });
            this.log(`Filtered to ${filteredTests.length} tests by sequence numbers [${options.sequence.join(', ')}]`, options.verbose);
        }

        // Filter by transport ('server' | 'client' | 'all') if provided
        if (options.transport && options.transport !== 'all') {
            filteredTests = FilterTestsByTransport(filteredTests, options.transport);
            this.log(`Filtered to ${filteredTests.length} tests by transport '${options.transport}'`, options.verbose);
        }

        // Partition by deterministic LPT shard if provided
        if (options.shard) {
            // Canonicalize tied-Sequence ordering by Name then ID before sharding so separate
            // worker processes connected to different database clones always see the identical
            // candidate order regardless of SQL row scan order.
            filteredTests.sort((a, b) => {
                const seqA = testSequenceMap.get(a.ID) ?? Number.MAX_SAFE_INTEGER;
                const seqB = testSequenceMap.get(b.ID) ?? Number.MAX_SAFE_INTEGER;
                if (seqA !== seqB) {
                    return seqA - seqB;
                }
                const nameCmp = (a.Name ?? '').localeCompare(b.Name ?? '');
                if (nameCmp !== 0) {
                    return nameCmp;
                }
                return (a.ID ?? '').localeCompare(b.ID ?? '');
            });

            const beforeShardCount = filteredTests.length;
            filteredTests = AssignTestsToShard(filteredTests, options.shard);
            const estSeconds = filteredTests.reduce((sum, t) => sum + EstimateTestWeightSeconds(t), 0);
            this.log(
                `Shard ${options.shard.index}/${options.shard.total}: selected ${filteredTests.length}/${beforeShardCount} test(s) (est. weight ~${estSeconds}s)`,
                false
            );
        }

        return filteredTests;
    }

    /**
     * Create TestRun entity.
     * @private
     */
    private async createTestRun(
        test: MJTestEntity,
        contextUser: UserInfo,
        suiteRunId?: string | null,
        sequence?: number | null,
        tags?: string | null,
        provider?: IMetadataProvider,
        runContextExtras?: Record<string, unknown>,
        trialMetadata?: TrialRunMetadata
    ): Promise<MJTestRunEntity> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const testRun = await md.GetEntityObject<MJTestRunEntity>('MJ: Test Runs', contextUser);
        testRun.NewRecord();
        testRun.TestID = test.ID;
        testRun.RunByUserID = contextUser.ID;
        testRun.Status = 'Running';
        testRun.StartedAt = new Date();

        // Set suite run ID if part of a suite
        if (suiteRunId) {
            testRun.TestSuiteRunID = suiteRunId;
        }

        // Set sequence if provided
        if (sequence != null) {
            testRun.Sequence = sequence;
        }

        // Set tags if provided
        if (tags) {
            testRun.Tags = tags;
        }

        // Persist strongly-typed trial metadata in ConfigurationObject when present
        if (trialMetadata) {
            const existing = testRun.ConfigurationObject;
            testRun.ConfigurationObject = {
                schemaVersion: existing?.schemaVersion ?? 1,
                ...(existing ?? {}),
                trial: trialMetadata,
            };
        }

        // Set execution context fields for cross-server aggregation
        testRun.MachineName = GetMachineName();
        testRun.MachineID = GetMachineIdentifier() || null;
        testRun.RunByUserName = contextUser.Name;
        testRun.RunByUserEmail = contextUser.Email;
        testRun.RunContextDetails = JSON.stringify(GatherExecutionContext(runContextExtras));

        const saved = await testRun.Save();
        if (!saved) {
            const errorMsg = testRun.LatestResult?.Message || 'Unknown error';
            throw new Error(`Failed to create TestRun entity: ${errorMsg}`);
        }

        return testRun;
    }

    /**
     * Merges structured MJ Bench / AI Configuration provenance fields from `options`
     * into `RunContextExtras` so `TestRun` and `TestSuiteRun` persist matrix metadata
     * inside `RunContextDetails` JSON without requiring a schema migration.
     */
    private mergeBenchmarkContextExtras(options?: TestRunOptions): Record<string, unknown> | undefined {
        return BuildBenchmarkContextExtras(options);
    }

    /**
     * Create TestSuiteRun entity.
     * @private
     */
    private async createSuiteRun(
        suite: MJTestSuiteEntity,
        contextUser: UserInfo,
        options?: SuiteRunOptions,
        provider?: IMetadataProvider
    ): Promise<MJTestSuiteRunEntity> {
        const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
        const suiteRun = await md.GetEntityObject<MJTestSuiteRunEntity>(
            'MJ: Test Suite Runs',
            contextUser
        );
        suiteRun.NewRecord();
        suiteRun.SuiteID = suite.ID;
        suiteRun.RunByUserID = contextUser.ID;
        suiteRun.Status = 'Running';
        suiteRun.StartedAt = new Date();

        // Set tags if provided
        if (options?.tags) {
            suiteRun.Tags = options.tags;
        }

        // Set execution context fields for cross-server aggregation
        suiteRun.MachineName = GetMachineName();
        suiteRun.MachineID = GetMachineIdentifier() || null;
        suiteRun.RunByUserName = contextUser.Name;
        suiteRun.RunByUserEmail = contextUser.Email;
        suiteRun.RunContextDetails = JSON.stringify(
            GatherExecutionContext(this.mergeBenchmarkContextExtras(options))
        );

        const saved = await suiteRun.Save();
        if (!saved) {
            const errorMsg = suiteRun.LatestResult?.Message || 'Unknown error';
            throw new Error(`Failed to create TestSuiteRun entity: ${errorMsg}`);
        }

        return suiteRun;
    }

    /**
     * Update TestRun entity with results.
     * @private
     */
    private async updateTestRun(
        testRun: MJTestRunEntity,
        result: DriverExecutionResult,
        startTime: number,
        contextUser: UserInfo,
        logMessages?: TestLogMessage[],
        provider?: IMetadataProvider
    ): Promise<void> {
        testRun.Status = result.status;
        testRun.Score = result.score;
        testRun.PassedChecks = result.passedChecks;
        testRun.FailedChecks = result.failedChecks;
        testRun.TotalChecks = result.totalChecks;
        testRun.TargetType = result.targetType;
        // A driver with no target (nothing ran) returns an empty string; the column is a nullable FK
        testRun.TargetLogID = result.targetLogId || null;
        // Set the proper Entity FK for target linkage
        if (result.targetLogEntityId) {
            testRun.TargetLogEntityID = result.targetLogEntityId;
        }
        testRun.InputData = result.inputData ? JSON.stringify(result.inputData) : null;
        testRun.ExpectedOutputData = result.expectedOutput ? JSON.stringify(result.expectedOutput) : null;
        testRun.ActualOutputData = result.actualOutput ? JSON.stringify(result.actualOutput) : null;
        testRun.ResultDetails = result.oracleResults ? JSON.stringify(result.oracleResults) : null;
        testRun.CostUSD = result.totalCost || 0;
        testRun.DurationSeconds = (Date.now() - startTime) / 1000;
        testRun.CompletedAt = new Date();

        // Save accumulated log messages
        if (logMessages && logMessages.length > 0) {
            testRun.Log = this.formatLogMessages(logMessages);
        }

        // Ensure ErrorMessage is populated for timeout and error statuses
        if ((result.status === 'Timeout' || result.status === 'Error') && result.errorMessage) {
            testRun.ErrorMessage = result.errorMessage;
        }

        // Persist DecisionJudge vs LLMJudge disagreement telemetry when both judges ran
        FlagOracleDisagreementForCalibration(testRun, result.oracleResults);

        const saved = await testRun.Save();
        if (!saved) {
            this.logError('Failed to update TestRun entity', new Error(testRun.LatestResult?.Message));
        }

        // Persist structured outputs if the driver emitted any
        if (result.outputs && result.outputs.length > 0) {
            await this.persistOutputs(testRun, result.outputs, contextUser, provider);
        }
    }

    /**
     * Format log messages into a single string for storage.
     * @private
     */
    private formatLogMessages(messages: TestLogMessage[]): string {
        return messages
            .map(m => `[${m.timestamp.toISOString()}] [${m.level.toUpperCase()}] ${m.message}`)
            .join('\n');
    }

    /**
     * Persist structured outputs emitted by a test driver as TestRunOutput entity records.
     * @private
     */
    private async persistOutputs(
        testRun: MJTestRunEntity,
        outputs: TestRunOutputItem[],
        contextUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            this.log(`Persisting ${outputs.length} test run output(s) for TestRun ${testRun.ID}`);

            const outputTypes = this.TestOutputTypes;
            if (outputTypes.length === 0) {
                this.logError('TestOutputTypes cache is empty — no Test Run Output Type rows found. Cannot persist outputs.');
                return;
            }

            const md = (provider ?? new Metadata()) as unknown as IMetadataProvider;
            let persisted = 0;
            for (const output of outputs) {
                const outputType = outputTypes.find(t => t.Get('Name') === output.outputTypeName);
                if (!outputType) {
                    const availableTypes = outputTypes.map(t => t.Get('Name') as string).join(', ');
                    this.logError(`Unknown output type: "${output.outputTypeName}". Available types: ${availableTypes}. Skipping output.`);
                    continue;
                }

                await this.persistSingleOutput(md, testRun, output, outputType.Get('ID') as string, contextUser);
                persisted++;
            }

            this.log(`Persisted ${persisted}/${outputs.length} test run outputs`);
        } catch (error) {
            this.logError('Failed to persist test run outputs', error as Error);
        }
    }

    /**
     * Persist a single output record.
     * @private
     */
    private async persistSingleOutput(
        md: IMetadataProvider,
        testRun: MJTestRunEntity,
        output: TestRunOutputItem,
        outputTypeId: string,
        contextUser: UserInfo
    ): Promise<void> {
        // Use BaseEntity since TestRunOutputEntity won't exist until CodeGen runs
        const entity = await md.GetEntityObject('MJ: Test Run Outputs', contextUser);
        entity.NewRecord();
        entity.Set('TestRunID', testRun.ID);
        entity.Set('OutputTypeID', outputTypeId);
        entity.Set('Sequence', output.sequence);

        if (output.stepNumber != null) entity.Set('StepNumber', output.stepNumber);
        if (output.name) entity.Set('Name', output.name);
        if (output.description) entity.Set('Description', output.description);
        if (output.mimeType) entity.Set('MimeType', output.mimeType);
        if (output.inlineData) entity.Set('InlineData', output.inlineData);
        if (output.fileSizeBytes != null) entity.Set('FileSizeBytes', output.fileSizeBytes);
        if (output.width != null) entity.Set('Width', output.width);
        if (output.height != null) entity.Set('Height', output.height);
        if (output.durationSeconds != null) entity.Set('DurationSeconds', output.durationSeconds);
        if (output.metadata) entity.Set('Metadata', JSON.stringify(output.metadata));

        const saved = await entity.Save();
        if (!saved) {
            const reason = entity.LatestResult?.Message || 'unknown error';
            this.logError(`Failed to save test run output "${output.name || output.outputTypeName}": ${reason}`);
        }
    }

    /**
     * Update TestSuiteRun entity with results.
     * @private
     */
    private async updateSuiteRun(
        suiteRun: MJTestSuiteRunEntity,
        testResults: TestRunResult[],
        startTime: number,
        tracker?: Pick<SuiteExecutionTracker, 'truncated' | 'truncationReason'>
    ): Promise<void> {
        const passedTests = testResults.filter(r => r.status === 'Passed').length;
        const failedTests = testResults.filter(r => r.status === 'Failed').length;
        const errorTests = testResults.filter(r => r.status === 'Error' || r.status === 'Timeout').length;
        const skippedTests = testResults.filter(r => r.status === 'Skipped').length;
        const totalTests = testResults.length;
        const hardFailedTests = failedTests + errorTests;

        // A suite fails on hard failures (Failed/Error/Timeout). If truncated by AbortSignal or
        // budget cap with zero hard failures, never report 'Completed' — report 'Cancelled' for
        // abort and 'Failed' for budget truncation.
        if (hardFailedTests > 0) {
            suiteRun.Status = 'Failed';
        } else if (tracker?.truncated) {
            suiteRun.Status = tracker.truncationReason === 'abort' ? 'Cancelled' : 'Failed';
        } else {
            suiteRun.Status = 'Completed';
        }
        suiteRun.PassedTests = passedTests;
        suiteRun.FailedTests = failedTests;
        suiteRun.ErrorTests = errorTests;
        suiteRun.SkippedTests = skippedTests;
        suiteRun.TotalTests = totalTests;
        const costProjection = ProjectParallelParentCost(
            testResults.map(r => ({
                TestRunId: r.testRunId,
                CostUSD: r.totalCost,
                ParentTrialGroupId: r.trial?.parentTrialGroupId,
                IsParallelParent: false,
            }))
        );
        suiteRun.TotalCostUSD = costProjection.TotalCostUSD;
        suiteRun.TotalDurationSeconds = (Date.now() - startTime) / 1000;
        suiteRun.CompletedAt = new Date();
        suiteRun.Score = MeanExecutedScore(testResults);

        const resolvedModels = [...new Set(
            testResults.flatMap(r => r.resolvedModels ?? []).map(m => m.trim()).filter(Boolean)
        )];
        const resolvedDecisionModels = [...new Set(
            testResults.flatMap(r => r.resolvedDecisionModels ?? []).map(m => m.trim()).filter(Boolean)
        )];
        const isTruncated = tracker?.truncated === true;
        if ((resolvedModels.length > 0 || resolvedDecisionModels.length > 0 || isTruncated) && typeof suiteRun.RunContextDetails === 'string') {
            try {
                const parsedCtx = JSON.parse(suiteRun.RunContextDetails) as Record<string, unknown>;
                const updatedCtx: Record<string, unknown> = { ...parsedCtx };
                if (resolvedModels.length > 0) {
                    updatedCtx['resolvedModels'] = resolvedModels;
                }
                if (resolvedDecisionModels.length > 0) {
                    updatedCtx['resolvedDecisionModels'] = resolvedDecisionModels;
                }
                if (isTruncated) {
                    updatedCtx['truncated'] = true;
                    if (tracker?.truncationReason) {
                        updatedCtx['truncationReason'] = tracker.truncationReason;
                    }
                }
                suiteRun.RunContextDetails = JSON.stringify(updatedCtx);
            } catch {
                // Leave existing RunContextDetails intact if non-JSON
            }
        }

        const saved = await suiteRun.Save();
        if (!saved) {
            this.logError('Failed to update TestSuiteRun entity', new Error(suiteRun.LatestResult?.Message));
        }
    }

    /**
     * Reads `Test.ConfigurationObject.trials` safely (falling back to parsing `Test.Configuration`
     * when running against lightweight mocks that omit the getter).
     * @private
     */
    private readTestTrialsConfig(test: MJTestEntity): MJTestEntity_ITestConfiguration['trials'] | undefined {
        try {
            if (test.ConfigurationObject?.trials) {
                return test.ConfigurationObject.trials;
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.log(`Warning: test.ConfigurationObject is malformed for test ${test.ID} — ignoring trials config. Error: ${msg}`);
            return undefined;
        }
        const raw = test.Configuration;
        if (typeof raw === 'string' && raw.trim()) {
            try {
                const parsed = JSON.parse(raw) as Partial<MJTestEntity_ITestConfiguration>;
                return parsed?.trials;
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                this.log(`Warning: test.Configuration JSON is malformed for test ${test.ID} — ignoring trials config. Error: ${msg}`);
                return undefined;
            }
        }
        return undefined;
    }

    /**
     * Reads `TestSuite.ConfigurationObject.execution` safely (falling back to parsing
     * `TestSuite.Configuration` when running against lightweight mocks that omit the getter).
     * @private
     */
    private readSuiteExecutionConfig(suite: MJTestSuiteEntity): MJTestSuiteEntity_ITestSuiteConfiguration['execution'] | undefined {
        try {
            if (suite.ConfigurationObject?.execution) {
                return suite.ConfigurationObject.execution;
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.log(`Warning: suite.ConfigurationObject is malformed for suite ${suite.ID} — ignoring execution config. Error: ${msg}`);
            return undefined;
        }
        const raw = suite.Configuration;
        if (typeof raw === 'string' && raw.trim()) {
            try {
                const parsed = JSON.parse(raw) as Partial<MJTestSuiteEntity_ITestSuiteConfiguration>;
                return parsed?.execution;
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                this.log(`Warning: suite.Configuration JSON is malformed for suite ${suite.ID} — ignoring execution config. Error: ${msg}`);
                return undefined;
            }
        }
        return undefined;
    }

    /**
     * Resolves trial execution settings in strict precedence order:
     * runtime options -> test configuration -> suite configuration -> defaults.
     * @private
     */
    private resolveTrialSettings(
        test: MJTestEntity,
        suiteExec: MJTestSuiteEntity_ITestSuiteConfiguration['execution'] | undefined,
        options: TestRunOptions,
        inSuite: boolean
    ): ResolvedTrialSettings {
        const testTrials = this.readTestTrialsConfig(test);
        const rawTestRepeat = typeof test.RepeatCount === 'number' && test.RepeatCount > 1 ? test.RepeatCount : undefined;
        const repeatCount = options.repeatCountOverride
            ?? (typeof testTrials?.count === 'number' && testTrials.count > 0 ? testTrials.count : undefined)
            ?? rawTestRepeat
            ?? (typeof suiteExec?.defaultTrials === 'number' && suiteExec.defaultTrials > 0 ? suiteExec.defaultTrials : undefined)
            ?? test.RepeatCount
            ?? 1;
        const maxConcurrency = options.maxConcurrency
            ?? testTrials?.maxConcurrency
            ?? suiteExec?.maxConcurrency
            ?? DEFAULT_TRIAL_MAX_CONCURRENCY;
        const passAtKValues = options.passAtKValues ?? testTrials?.passAtKValues;

        const runtimeBudget = options.budgetCapUSD;
        const testBudget = testTrials?.budgetCapUSD;
        const suiteBudget = suiteExec?.budgetCapUSD;
        const budgetCapUSD = runtimeBudget ?? testBudget ?? suiteBudget;
        // Share the suite budget ledger only when the effective cap is the suite-level cap.
        const useSuiteBudgetLedger = inSuite && budgetCapUSD !== undefined && (runtimeBudget !== undefined || testBudget === undefined);

        const entityEstimate = typeof test.EstimatedCostUSD === 'number' && Number.isFinite(test.EstimatedCostUSD) && test.EstimatedCostUSD > 0
            ? test.EstimatedCostUSD
            : undefined;
        const estimatedCostPerTrialUSD = options.estimatedCostPerTrialUSD ?? entityEstimate;

        return {
            repeatCount,
            maxConcurrency,
            passAtKValues,
            budgetCapUSD,
            useSuiteBudgetLedger,
            estimatedCostPerTrialUSD,
        };
    }

    /**
     * Builds an explicit `'Skipped'` `TestRunResult` for a non-repeated test halted before running.
     * @private
     */
    private createSkippedTestResult(test: MJTestEntity, reason: string, sequence?: number): TestRunResult {
        const now = new Date();
        const targetType = this.GetTestTypeByID(test.TypeID)?.Name ?? 'Unknown';
        return {
            testRunId: '',
            testId: test.ID,
            testName: test.Name,
            status: 'Skipped',
            score: 0,
            passedChecks: 0,
            failedChecks: 0,
            totalChecks: 0,
            oracleResults: [],
            targetType,
            targetLogId: '',
            durationMs: 0,
            totalCost: 0,
            startedAt: now,
            completedAt: now,
            errorMessage: reason,
            ...(sequence && sequence > 1 ? { sequence } : {}),
        };
    }

    /**
     * Builds an explicit `'Error'` `TestRunResult` for a worker test that could not start.
     * @private
     */
    private createErrorTestResult(test: MJTestEntity, errorMessage: string, sequence?: number): TestRunResult {
        const now = new Date();
        const targetType = this.GetTestTypeByID(test.TypeID)?.Name ?? 'Unknown';
        return {
            testRunId: '',
            testId: test.ID,
            testName: test.Name,
            status: 'Error',
            score: 0,
            passedChecks: 0,
            failedChecks: 0,
            totalChecks: 0,
            oracleResults: [],
            targetType,
            targetLogId: '',
            durationMs: 0,
            totalCost: 0,
            startedAt: now,
            completedAt: now,
            errorMessage,
            ...(sequence && sequence > 1 ? { sequence } : {}),
        };
    }

    /**
     * Mint an independent provider instance for a concurrent trial so parallel
     * `EntityTransactionScope`s do not interleave on a shared database provider.
     * Falls back safely to `baseProvider` when it does not implement `CreateIndependentInstance()`.
     * @private
     */
    private async createTrialProvider(baseProvider: IMetadataProvider | undefined): Promise<TrialProviderScope> {
        const candidate = baseProvider as IndependentProviderCapable | undefined;
        if (!candidate || typeof candidate.CreateIndependentInstance !== 'function') {
            return { provider: baseProvider, release: async () => undefined };
        }
        try {
            const independent = await candidate.CreateIndependentInstance();
            return {
                provider: independent,
                release: async () => {
                    if (typeof independent.ReleaseIndependentInstance === 'function') {
                        try {
                            await independent.ReleaseIndependentInstance();
                        } catch (releaseErr) {
                            this.logError(
                                'Failed to release independent trial provider',
                                releaseErr instanceof Error ? releaseErr : new Error(String(releaseErr))
                            );
                        }
                    }
                },
            };
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (message.includes('does not implement CreateIndependentInstance')) {
                return { provider: baseProvider, release: async () => undefined };
            }
            throw err;
        }
    }

    /**
     * Run a test multiple times using bounded-parallel {@link TrialScheduler}.
     * Honors `maxConcurrency`, `passAtKValues`, `budgetCapUSD` (runtime -> test -> suite -> default),
     * deterministic provenance `seed`, and `abortSignal`.
     * @private
     */
    private async runRepeatedTest(
        test: MJTestEntity,
        repeatCount: number,
        options: TestRunOptions,
        contextUser: UserInfo,
        suiteRunId: string | null | undefined,
        suiteTestSequence: number | null | undefined,
        _startTime: number,
        tags?: string,
        suiteVariablesJson?: string | null,
        workerIndex?: number,
        suiteContext?: Record<string, unknown>,
        tracker?: SuiteExecutionTracker,
        executionProvider?: IMetadataProvider
    ): Promise<TestRunResult[]> {
        const resolved = this.resolveTrialSettings(test, tracker?.suiteExecutionConfig, options, Boolean(suiteRunId));
        const targetType = this.GetTestTypeByID(test.TypeID)?.Name ?? 'Unknown';
        // Never reuse a single caller-supplied parentTrialGroupId across different tests in a suite.
        const rawGroupId = options.parentTrialGroupId?.trim();
        const parentTrialGroupId = rawGroupId
            ? (suiteRunId ? `${rawGroupId}:${suiteRunId}:${test.ID}:${suiteTestSequence ?? 0}` : rawGroupId)
            : undefined;
        const sharedLedger = resolved.useSuiteBudgetLedger ? tracker?.budgetLedger : undefined;
        const enforceSuiteCeiling = !sharedLedger && tracker?.budgetCapUSD !== undefined && tracker?.budgetLedger !== undefined;

        const callProvider = executionProvider ?? options.provider;
        const baseProvider = callProvider ?? Metadata.Provider; // global-provider-ok: fallback when no per-call provider was supplied
        const needsIsolatedProvider = resolved.maxConcurrency > 1;

        this.log(
            `Running test ${repeatCount} times via TrialScheduler (maxConcurrency=${resolved.maxConcurrency})`,
            options.verbose
        );

        const scheduler = new TrialScheduler();
        const scheduled = await scheduler.Run(
            {
                KTrials: repeatCount,
                MaxConcurrency: resolved.maxConcurrency,
                PassAtKValues: resolved.passAtKValues,
                BudgetCapUSD: resolved.budgetCapUSD,
                EstimatedCostPerTrialUSD: resolved.estimatedCostPerTrialUSD,
                BudgetLedger: sharedLedger,
                ParentBudgetCapUSD: enforceSuiteCeiling ? tracker!.budgetCapUSD : undefined,
                ParentBudgetLedger: enforceSuiteCeiling ? tracker!.budgetLedger : undefined,
                Seed: options.seed,
                AbortSignal: options.abortSignal,
                ParentTrialGroupId: parentTrialGroupId,
                SequentialDelayMs: DEFAULT_SEQUENTIAL_TRIAL_DELAY_MS,
                TestId: test.ID,
                TestName: test.Name,
                TargetType: targetType,
            },
            async (trialCtx) => {
                this.log(`Running iteration ${trialCtx.Index} of ${trialCtx.Total}`, options.verbose);
                const trialOptions: TestRunOptions = {
                    ...options,
                    abortSignal: trialCtx.AbortSignal,
                    seed: trialCtx.Seed ?? options.seed,
                    parentTrialGroupId: trialCtx.ParentTrialGroupId,
                    RunContextExtras: {
                        ...(options.RunContextExtras ?? {}),
                        trial: trialCtx.TrialMetadata,
                    },
                };
                const trialScope = needsIsolatedProvider
                    ? await this.createTrialProvider(baseProvider)
                    : { provider: callProvider, release: async () => undefined };
                try {
                    return await this.runSingleTestIteration(
                        test,
                        suiteRunId,
                        trialCtx.Index,
                        trialOptions,
                        contextUser,
                        Date.now(), // Each iteration gets its own start time
                        tags,
                        suiteVariablesJson,
                        workerIndex,
                        suiteContext,
                        trialCtx.TrialMetadata,
                        trialScope.provider
                    );
                } finally {
                    await trialScope.release();
                }
            }
        );

        // If the suite ledger was neither the primary nor parent ledger, still record spend on it.
        if (!sharedLedger && !enforceSuiteCeiling && tracker?.budgetLedger && scheduled.Summary.TotalCostUSD > 0) {
            tracker.budgetLedger.SpentUSD += scheduled.Summary.TotalCostUSD;
        }

        if (tracker) {
            tracker.trialSummaries[test.ID] = scheduled.Summary;
            if (scheduled.Truncated) {
                tracker.truncated = true;
                tracker.truncationReason = tracker.truncationReason === 'abort'
                    ? 'abort'
                    : scheduled.TruncationReason;
            }
        }

        if (scheduled.BudgetExceeded) {
            this.log(
                `TrialScheduler stopped early due to budgetCapUSD (${scheduled.CompletedCount}/${repeatCount} completed, spent $${scheduled.Summary.TotalCostUSD.toFixed(4)})`
            );
        }
        if (scheduled.Aborted) {
            this.log(
                `TrialScheduler stopped early due to AbortSignal (${scheduled.CompletedCount}/${repeatCount} completed)`
            );
        }
        if (scheduled.ErrorCount > 0) {
            this.log(
                `TrialScheduler recorded ${scheduled.ErrorCount} errored trial(s) out of ${scheduled.CompletedCount} executed`
            );
        }

        // Attach summary stats onto each returned trial result so standalone RunTest callers can observe pass@k/pass^k.
        const resultsWithSummary = scheduled.Results.map(r => ({
            ...r,
            trialSummary: scheduled.Summary,
        }));

        this.log(`Completed ${scheduled.CompletedCount}/${repeatCount} iterations`, options.verbose);
        return resultsWithSummary;
    }

    /**
     * Run a single test iteration (extracted from RunTest for reuse).
     * @private
     */
    private async runSingleTestIteration(
        test: MJTestEntity,
        suiteRunId: string | null | undefined,
        sequence: number | null,
        options: TestRunOptions,
        contextUser: UserInfo,
        startTime: number,
        tags?: string,
        suiteVariablesJson?: string | null,
        workerIndex?: number,
        suiteContext?: Record<string, unknown>,
        trialMetadata?: TrialRunMetadata,
        trialProvider?: IMetadataProvider
    ): Promise<TestRunResult> {
        // Get test type
        const testType = this.GetTestTypeByID(test.TypeID);
        if (!testType) {
            throw new Error(`Test type not found: ${test.TypeID}`);
        }

        // Resolve variables through the hierarchy
        let resolvedVariables: ResolvedTestVariables | undefined;
        try {
            resolvedVariables = this._variableResolver.resolveVariables(
                testType.VariablesSchema,  // TestType.VariablesSchema JSON
                test.Variables,             // Test.Variables JSON
                suiteVariablesJson || null, // TestSuite.Variables JSON (if running in suite)
                options                      // Runtime options with variables
            );

            // Log resolved variables if any (with secret keys redacted)
            if (resolvedVariables && Object.keys(resolvedVariables.values).length > 0) {
                this.log(
                    `Resolved variables: ${JSON.stringify(RedactSecretVariables(resolvedVariables.values))}`,
                    options.verbose
                );
            }
        } catch (error) {
            if (error instanceof VariableResolutionError) {
                throw new Error(`Variable resolution failed: ${error.message}`);
            }
            throw error;
        }

        // Progress: Initializing driver
        options.progressCallback?.({
            step: 'initializing_driver',
            percentage: 20,
            message: `Initializing ${testType.DriverClass} driver`,
            metadata: {
                testName: test.Name,
                driverType: testType.DriverClass
            }
        });

        // Get or create driver
        const driver = await this.getDriver(testType, contextUser);

        // Check if driver supports cancellation and log warning if not
        const supportsCancellation = driver.supportsCancellation();
        if (!supportsCancellation) {
            this.log(
                `Warning: Test type '${testType.Name}' (driver: ${testType.DriverClass}) does not support cancellation. ` +
                `Timeout will mark test as failed but execution may continue in background.`,
                options.verbose
            );
        }

        // Create TestRun entity
        const testRun = await this.createTestRun(
            test,
            contextUser,
            suiteRunId,
            sequence,
            tags,
            trialProvider,
            this.mergeBenchmarkContextExtras(options),
            trialMetadata
        );

        let testRunFinalized = false;
        try {
            // Set up log accumulation
            const logMessages: TestLogMessage[] = [];
            const originalLogCallback = options.logCallback;

            // Create enhanced options with log accumulation
            const enhancedOptions: TestRunOptions = {
                ...options,
                logCallback: (message: TestLogMessage) => {
                    // Accumulate log messages
                    logMessages.push(message);
                    // Also call original callback if provided
                    originalLogCallback?.(message);
                }
            };

            // Progress: Executing test
            options.progressCallback?.({
                step: 'executing_test',
                percentage: 40,
                message: 'Running test driver',
                metadata: {
                    testName: test.Name,
                    testRun,
                    driverType: testType.DriverClass
                }
            });

            // Suite-scoped fixtures for this iteration (if it runs inside a suite). Undefined
            // for the standalone `mj test run` path — no suite ⇒ SetupSuite never fired.
            const fixtures = suiteRunId ? this._suiteFixtures.get(suiteRunId) : undefined;

            // Execute test via driver. Harden a thrown Execute into a final 'Error' result so
            // the TestRun is never left stuck 'Running' (and any suite TeardownSuite cleanup
            // stays consistent with the run record). The driver contract is to RETURN a result,
            // not throw; this catch is the safety net for a buggy/edge-case driver.
            this.log(`Executing test via ${testType.DriverClass}`, options.verbose);
            let driverResult: DriverExecutionResult;
            try {
                driverResult = await driver.Execute({
                    test,
                    testRun,
                    contextUser,
                    options: enhancedOptions,
                    oracleRegistry: this._oracleRegistry,
                    resolvedVariables,
                    workerIndex,
                    suiteContext,
                    fixtures,
                    provider: trialProvider
                });
            } catch (execErr) {
                const message = (execErr as Error)?.message ?? 'Unknown error thrown from driver.Execute';
                this.logError(`Driver ${testType.DriverClass} threw from Execute — recording TestRun as Error`, execErr as Error);
                driverResult = {
                    targetType: testType.Name,
                    targetLogId: testRun.ID,
                    status: 'Error',
                    score: 0,
                    oracleResults: [],
                    passedChecks: 0,
                    failedChecks: 0,
                    totalChecks: 0,
                    errorMessage: message
                };
            }

            // If timeout occurred and driver doesn't support cancellation, add warning to error message
            if (driverResult.status === 'Timeout' && !supportsCancellation) {
                const warningMessage = `Test type '${testType.Name}' does not support cancellation - execution may continue in background.`;
                driverResult.errorMessage = driverResult.errorMessage
                    ? `${driverResult.errorMessage}\n${warningMessage}`
                    : warningMessage;

                // Also add to log
                logMessages.push({
                    timestamp: new Date(),
                    level: 'warn',
                    message: warningMessage
                });
            }

            // Progress: Evaluating oracles
            const oracleCount = driverResult.oracleResults?.length || 0;
            options.progressCallback?.({
                step: 'evaluating_oracles',
                percentage: 70,
                message: `Evaluated ${oracleCount} oracle${oracleCount !== 1 ? 's' : ''}`,
                metadata: {
                    testName: test.Name,
                    testRun
                }
            });

            // Redact secret-shaped variable keys before persisting to DB or returning in TestRunResult/JSON reports
            const redactedResolvedVariables = resolvedVariables
                ? RedactResolvedVariables(resolvedVariables)
                : undefined;

            // Store resolved variables on TestRun for reproducibility (with secret keys redacted)
            if (redactedResolvedVariables && Object.keys(redactedResolvedVariables.values).length > 0) {
                testRun.ResolvedVariables = JSON.stringify(redactedResolvedVariables);
            }

            // Update TestRun entity with results and logs
            await this.updateTestRun(testRun, driverResult, startTime, contextUser, logMessages, trialProvider);
            testRunFinalized = true;

            // Convert to TestRunResult
            const result: TestRunResult = {
                testRunId: testRun.ID,
                testId: test.ID,
                testName: test.Name,
                status: driverResult.status,
                score: driverResult.score,
                passedChecks: driverResult.passedChecks,
                failedChecks: driverResult.failedChecks,
                totalChecks: driverResult.totalChecks,
                skippedChecks: driverResult.skippedChecks,
                oracleResults: driverResult.oracleResults,
                targetType: driverResult.targetType,
                targetLogEntityId: driverResult.targetLogEntityId,
                targetLogId: driverResult.targetLogId,
                durationMs: Date.now() - startTime,
                totalCost: driverResult.totalCost || 0,
                startedAt: testRun.StartedAt!,
                completedAt: testRun.CompletedAt!,
                errorMessage: driverResult.errorMessage,
                resolvedVariables: redactedResolvedVariables
            };

            // Tiering telemetry, when the driver reports it. Without this the fields
            // exist on TestRunResult and are never populated, so reporting cannot
            // segment tier mix or replay share and the drift signal survives only
            // inside TestRun.ActualOutputData.
            if (driverResult.tier !== undefined) {
                result.tier = driverResult.tier;
            }
            if (driverResult.replay !== undefined) {
                result.replay = driverResult.replay;
            }
            if (driverResult.diagnostics !== undefined) {
                result.diagnostics = driverResult.diagnostics;
            }
            if (driverResult.resolvedModels && driverResult.resolvedModels.length > 0) {
                result.resolvedModels = [...driverResult.resolvedModels];
            }
            if (driverResult.resolvedDecisionModels && driverResult.resolvedDecisionModels.length > 0) {
                result.resolvedDecisionModels = [...driverResult.resolvedDecisionModels];
            }
            const mjBenchTargetId = ExtractMJBenchTargetId(test.Configuration, test.Tags);
            if (mjBenchTargetId) {
                result.mjBenchTargetId = mjBenchTargetId;
            }
            if (trialMetadata) {
                result.trial = trialMetadata;
            }
            const oracleDisagreement = testRun.ConfigurationObject?.oracleDisagreement;
            if (oracleDisagreement) {
                result.oracleDisagreement = oracleDisagreement;
            }

            // Add sequence if this is a repeated test iteration
            if (sequence && sequence > 1) {
                result.sequence = sequence;
            }

            // Progress: Complete
            options.progressCallback?.({
                step: 'complete',
                percentage: 100,
                message: `Test ${result.status}`,
                metadata: {
                    testName: test.Name,
                    testRun
                }
            });

            this.log(`Test completed: ${result.status} (Score: ${result.score})`, options.verbose);
            return result;
        } catch (unexpectedErr) {
            if (!testRunFinalized) {
                const err = unexpectedErr instanceof Error ? unexpectedErr : new Error(String(unexpectedErr));
                this.logError(`Finalizing TestRun ${testRun.ID} as Error after unexpected post-create throw`, err);
                try {
                    testRun.Status = 'Error';
                    testRun.ErrorMessage = err.message;
                    testRun.DurationSeconds = (Date.now() - startTime) / 1000;
                    testRun.CompletedAt = new Date();
                    const saved = await testRun.Save();
                    if (!saved) {
                        this.logError(`Failed to finalize errored TestRun ${testRun.ID}`, new Error(testRun.LatestResult?.Message));
                    }
                } catch (saveErr) {
                    this.logError(`Exception finalizing errored TestRun ${testRun.ID}`, saveErr as Error);
                }
            }
            throw unexpectedErr;
        }
    }

    /**
     * Log execution progress.
     * @private
     */
    private log(message: string, verboseOnly: boolean = false): void {
        LogStatusEx({
            message: `[TestEngine] ${message}`,
            verboseOnly,
            isVerboseEnabled: () => IsVerboseLoggingEnabled()
        });
    }

    /**
     * Log errors.
     * @private
     */
    private logError(message: string, error?: Error): void {
        LogError(`[TestEngine] ${message}`, undefined, error);
    }
}
