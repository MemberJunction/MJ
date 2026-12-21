/**
 * @fileoverview Benchmark command implementation (`mj test benchmark`)
 * @module @memberjunction/testing-cli
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseProviderBase, UserInfo } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    TestEngine,
    type TestRunResult,
    type TestSuiteRunResult,
} from '@memberjunction/testing-engine';
import {
    CaptureMachineProfile,
    FormatSkipGateReport,
    PerfBaselineStore,
    installInstrumentedCacheFirst,
    type MachineProfile,
    type PerfBaselineComparisonResult,
    type PerfBenchmarkMetricInput,
} from '@memberjunction/testing-integration';
import type { BenchmarkFlags, OutputFormat } from '../types';
import { CloseMJProvider, GetContextUser, GetMJProvider, InitializeMJProvider } from '../lib/mj-provider';
import { LoadCheckModules } from '../utils/check-module-loader';
import { LoadCLIConfig, LoadMJConfig } from '../utils/config-loader';
import { FlushAndExit } from '../utils/flush-and-exit';
import { LoadOraclesModule } from '../utils/oracle-module-loader';
import { OutputFormatter } from '../utils/output-formatter';
import { FilterSuiteTestsByNames } from '../utils/select-suite-tests';
import { SpinnerManager } from '../utils/spinner-manager';
import { GetTestVariablesSchema, ParseVariableFlags } from '../utils/variable-parser';
import { EvaluateSuiteSkipGate } from './suite-skip-gate';
import {
    EvaluateBenchmarkExitCode,
    ExtractBenchmarkMetricsFromSuiteResult,
    ExtractBenchmarkMetricsFromTestResults,
    FormatBenchmarkReport,
    ResolveBenchmarkConfig,
    ResolveGitCommitShortSha,
    type BenchmarkExecutionSummary,
    type ResolvedBenchmarkConfig,
} from './benchmark-helpers';

interface BenchmarkTargetOutcome {
    TargetName: string;
    RunId: string;
    Status: string;
    PassedTests: number;
    FailedTests: number;
    SkippedTests: number;
    TotalTests: number;
    DurationMs: number;
    SkipGatePassed: boolean;
    SkipGateReport?: string;
    Metrics: PerfBenchmarkMetricInput[];
}

/**
 * Benchmark command — captures a {@link MachineProfile}, runs a benchmark test or suite
 * through {@link TestEngine} (`MJ: Tests` / `MJ: Test Suites` / `MJ: Test Runs`), compares
 * against matching `MachineProfileKey` baselines in `baselines.json`, appends `history.jsonl`,
 * writes artifacts, and exits non-zero on test failures, unexpected/all-skipped runs, Layer 1
 * structural regressions, or Layer 2 calibrated latency regressions.
 */
export class BenchmarkCommand {
    private spinner = new SpinnerManager();

    /**
     * Executes `mj test benchmark`.
     */
    public async Execute(
        target: string | undefined,
        flags: BenchmarkFlags,
        contextUser?: UserInfo
    ): Promise<void> {
        try {
            const cfg = ResolveBenchmarkConfig(target, flags);
            await this.bootstrapEnvironment(flags);

            const user = contextUser ?? (await GetContextUser());
            const cliConfig = LoadCLIConfig();
            const format: OutputFormat = flags.format || cliConfig.defaultFormat || 'console';

            const machineProfile = await this.captureProfile(cfg);
            const engine = TestEngine.Instance;
            await engine.Config(false, user);

            if (flags.oraclesModule) {
                await LoadOraclesModule(flags.oraclesModule, engine);
            }

            const runOutcome = await this.executeTarget(engine, cfg, flags, user, machineProfile);
            const { Comparison, BaselineUpdated, BaselineUpdateRefusedReason } = this.evaluateAndPersist(
                cfg,
                machineProfile,
                runOutcome
            );

            const executionSummary: BenchmarkExecutionSummary = {
                Mode: cfg.Mode,
                TargetName: runOutcome.TargetName,
                RunId: runOutcome.RunId,
                Status: runOutcome.Status,
                PassedTests: runOutcome.PassedTests,
                FailedTests: runOutcome.FailedTests,
                SkippedTests: runOutcome.SkippedTests,
                TotalTests: runOutcome.TotalTests,
                DurationMs: runOutcome.DurationMs,
                SkipGatePassed: runOutcome.SkipGatePassed,
                BaselineUpdated,
                ...(BaselineUpdateRefusedReason ? { BaselineUpdateRefusedReason } : {}),
                BaselineFile: cfg.BaselineFile,
                HistoryFile: cfg.HistoryFile,
            };

            const rendered = FormatBenchmarkReport(Comparison, executionSummary, format);
            console.log(rendered);
            if (runOutcome.SkipGateReport) {
                console.log(runOutcome.SkipGateReport);
            }
            OutputFormatter.writeToFile(rendered, flags.output);

            const exitCode = EvaluateBenchmarkExitCode(
                runOutcome.FailedTests === 0,
                Comparison.Passed,
                cfg.Compare,
                runOutcome.SkipGatePassed
            );

            await CloseMJProvider();
            await FlushAndExit(exitCode);
        } catch (error) {
            this.spinner.fail();
            console.error(OutputFormatter.formatError('Failed to run benchmark', error as Error));
            try {
                await CloseMJProvider();
            } catch {
                // Ignore cleanup errors on exit.
            }
            process.exit(1);
        }
    }

    private async bootstrapEnvironment(flags: BenchmarkFlags): Promise<void> {
        if (process.env.MJ_INTEGRATION_TEST === '1') {
            const installed = await installInstrumentedCacheFirst();
            if (installed === null) {
                throw new Error(
                    'MJ_INTEGRATION_TEST=1 but the local cache was already initialized by another component. ' +
                        'Run benchmarks in a dedicated process.'
                );
            }
        }

        const mjConfig = await LoadMJConfig();
        const checkModules = [
            ...(mjConfig?.testing?.checkModules ?? []),
            ...(flags.checksModule ? [flags.checksModule] : []),
        ];
        if (checkModules.length > 0) {
            await LoadCheckModules(checkModules);
        }

        await InitializeMJProvider();
    }

    private async captureProfile(cfg: ResolvedBenchmarkConfig): Promise<MachineProfile> {
        const provider = GetMJProvider();
        const dbProvider = provider instanceof DatabaseProviderBase ? provider : undefined;
        return CaptureMachineProfile({
            Provider: dbProvider,
            DbEngine: cfg.DbEngine,
            DbHostType: cfg.DbHostType,
            SkipDbCalibration: cfg.SkipDbCalibration,
        });
    }

    private async executeTarget(
        engine: TestEngine,
        cfg: ResolvedBenchmarkConfig,
        flags: BenchmarkFlags,
        user: UserInfo,
        machineProfile: MachineProfile
    ): Promise<BenchmarkTargetOutcome> {
        const runContextExtras: Record<string, unknown> = {
            MachineProfileKey: machineProfile.MachineProfileKey,
            MachineProfile: machineProfile,
        };

        if (cfg.Mode === 'suite') {
            return this.runSuiteTarget(engine, cfg, flags, user, runContextExtras);
        }
        return this.runSingleTestTarget(engine, cfg, flags, user, runContextExtras);
    }

    private async runSuiteTarget(
        engine: TestEngine,
        cfg: ResolvedBenchmarkConfig,
        flags: BenchmarkFlags,
        user: UserInfo,
        runContextExtras: Record<string, unknown>
    ): Promise<BenchmarkTargetOutcome> {
        const suite = engine.GetTestSuiteByID(cfg.Target) ?? engine.GetTestSuiteByName(cfg.Target);
        if (!suite) {
            throw new Error(`Test suite not found: ${cfg.Target}`);
        }
        const selectedTestIds = this.selectSuiteTests(engine, suite.ID, flags.FilterTests, flags.ExcludeTests);
        const variables = ParseVariableFlags(flags.Var);

        this.spinner.start(`Benchmarking suite: ${suite.Name}...`);
        const suiteResult: TestSuiteRunResult = await engine.RunSuite(
            suite.ID,
            {
                environment: flags.Environment,
                verbose: flags.verbose,
                variables,
                parallel: false,
                maxParallel: 1,
                transport: cfg.Transport,
                selectedTestIds,
                RunContextExtras: runContextExtras,
            },
            user
        );
        this.spinner.stop();

        const skipGate = EvaluateSuiteSkipGate(suiteResult, engine.Tests ?? []);
        const skippedTests = suiteResult.testResults.filter((r) => r.status === 'Skipped').length;
        const executedTests = suiteResult.testResults.length - skippedTests;
        const allSkipped = suiteResult.totalTests === 0 || executedTests === 0;
        const skipGatePassed = skipGate.Passed && !allSkipped;
        const skipGateReport =
            FormatSkipGateReport(skipGate) ||
            (allSkipped ? 'Skip gate failed: all benchmark tests in the suite were skipped (zero metrics measured).' : undefined);

        return {
            TargetName: suiteResult.suiteName,
            RunId: suiteResult.suiteRunId,
            Status: suiteResult.status,
            PassedTests: suiteResult.passedTests,
            FailedTests: suiteResult.failedTests,
            SkippedTests: skippedTests,
            TotalTests: suiteResult.totalTests,
            DurationMs: suiteResult.durationMs,
            SkipGatePassed: skipGatePassed,
            SkipGateReport: skipGateReport,
            Metrics: ExtractBenchmarkMetricsFromSuiteResult(suiteResult),
        };
    }

    private async runSingleTestTarget(
        engine: TestEngine,
        cfg: ResolvedBenchmarkConfig,
        flags: BenchmarkFlags,
        user: UserInfo,
        runContextExtras: Record<string, unknown>
    ): Promise<BenchmarkTargetOutcome> {
        const test = engine.GetTestByID(cfg.Target) ?? engine.GetTestByName(cfg.Target);
        if (!test) {
            throw new Error(`Test not found: ${cfg.Target}`);
        }
        const schema = GetTestVariablesSchema(engine, test.ID);
        const variables = ParseVariableFlags(flags.Var, schema);

        this.spinner.start(`Benchmarking test: ${test.Name}...`);
        const rawResult = await engine.RunTest(
            test.ID,
            {
                environment: flags.Environment,
                verbose: flags.verbose,
                variables,
                RunContextExtras: runContextExtras,
            },
            user
        );
        this.spinner.stop();

        const results: TestRunResult[] = Array.isArray(rawResult) ? rawResult : [rawResult];
        const passed = results.filter((r) => r.status === 'Passed').length;
        const skipped = results.filter((r) => r.status === 'Skipped').length;
        const failed = results.length - passed - skipped;
        const executed = results.length - skipped;
        const durationMs = results.reduce((sum, r) => sum + r.durationMs, 0);
        const metrics = ExtractBenchmarkMetricsFromTestResults(results);
        const primary = results[0];
        const allSkipped = results.length === 0 || executed === 0;

        return {
            TargetName: primary?.testName ?? test.Name,
            RunId: primary?.testRunId ?? '',
            Status: allSkipped ? 'Skipped' : failed === 0 ? 'Passed' : 'Failed',
            PassedTests: passed,
            FailedTests: failed,
            SkippedTests: skipped,
            TotalTests: results.length,
            DurationMs: durationMs,
            SkipGatePassed: !allSkipped,
            SkipGateReport: allSkipped
                ? `Skip gate failed: benchmark test '${test.Name}' was skipped (zero metrics measured).`
                : undefined,
            Metrics: metrics,
        };
    }

    private evaluateAndPersist(
        cfg: ResolvedBenchmarkConfig,
        machineProfile: MachineProfile,
        runOutcome: BenchmarkTargetOutcome
    ): {
        Comparison: PerfBaselineComparisonResult;
        BaselineUpdated: boolean;
        BaselineUpdateRefusedReason?: string;
    } {
        const commit = ResolveGitCommitShortSha(cfg.Commit);
        const baselineDoc = PerfBaselineStore.Load(cfg.BaselineFile, { CreateIfMissing: true });
        const comparison = PerfBaselineStore.Compare(runOutcome.Metrics, baselineDoc, machineProfile, {
            Commit: commit,
            StrictTiming: cfg.StrictTiming,
        });

        const overallPassed =
            runOutcome.FailedTests === 0 && runOutcome.SkipGatePassed && comparison.Passed;

        PerfBaselineStore.AppendHistory(cfg.HistoryFile, comparison, {
            SuiteName: cfg.Mode === 'suite' ? runOutcome.TargetName : undefined,
            TestName: cfg.Mode === 'test' ? runOutcome.TargetName : undefined,
            Passed: overallPassed,
            Extra: {
                RunId: runOutcome.RunId,
                ExecutionPassed: runOutcome.FailedTests === 0,
                SkipGatePassed: runOutcome.SkipGatePassed,
            },
        });

        let baselineUpdated = false;
        let baselineUpdateRefusedReason: string | undefined;

        if (cfg.UpdateBaseline) {
            baselineUpdateRefusedReason = this.resolveBaselineUpdateRefusalReason(runOutcome, comparison);
            if (baselineUpdateRefusedReason) {
                console.warn(
                    `Refusing --update-baseline to prevent baseline poisoning: ${baselineUpdateRefusedReason}`
                );
            } else {
                const updated = PerfBaselineStore.UpdateProfile(baselineDoc, machineProfile, runOutcome.Metrics, {
                    Commit: commit,
                });
                PerfBaselineStore.Save(cfg.BaselineFile, updated);
                baselineUpdated = true;
            }
        }

        if (cfg.ArtifactsDir) {
            this.writeArtifacts(cfg.ArtifactsDir, comparison);
        }

        return {
            Comparison: comparison,
            BaselineUpdated: baselineUpdated,
            BaselineUpdateRefusedReason: baselineUpdateRefusedReason,
        };
    }

    private resolveBaselineUpdateRefusalReason(
        runOutcome: BenchmarkTargetOutcome,
        comparison: PerfBaselineComparisonResult
    ): string | undefined {
        if (runOutcome.FailedTests > 0) {
            return `${runOutcome.FailedTests} benchmark test(s) failed`;
        }
        if (!runOutcome.SkipGatePassed) {
            return 'skip gate failed (disallowed skip or zero executed tests)';
        }
        if (comparison.StructuralFailures.length > 0) {
            return `${comparison.StructuralFailures.length} Layer 1 structural call-budget failure(s)`;
        }
        if (runOutcome.Metrics.length === 0) {
            return 'no benchmark metrics were measured';
        }
        return undefined;
    }

    private writeArtifacts(artifactsDir: string, comparison: PerfBaselineComparisonResult): void {
        fs.mkdirSync(artifactsDir, { recursive: true });
        const oracleResult = PerfBaselineStore.ToTestRunOracleResult(comparison);
        const latestJson = path.join(artifactsDir, 'latest.json');
        const latestMd = path.join(artifactsDir, 'latest.md');

        fs.writeFileSync(
            latestJson,
            JSON.stringify({ ...comparison, TestRunOracleResult: oracleResult }, null, 2) + '\n',
            'utf8'
        );
        fs.writeFileSync(latestMd, comparison.SummaryMarkdown, 'utf8');
    }

    private selectSuiteTests(
        engine: TestEngine,
        suiteId: string,
        includeNames?: string[],
        excludeNames?: string[]
    ): string[] | undefined {
        const memberIds = new UUIDSet(
            engine.TestSuiteTests.filter((st) => UUIDsEqual(st.SuiteID, suiteId)).map((st) => st.TestID)
        );
        const members = (engine.Tests ?? []).filter((t) => memberIds.Has(t.ID));
        return FilterSuiteTestsByNames(members, includeNames, excludeNames);
    }
}
