/**
 * @fileoverview Suite command implementation
 * @module @memberjunction/testing-cli
 */

import { TestEngine, ParseShardSpec } from '@memberjunction/testing-engine';
import { UserInfo } from '@memberjunction/core';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { SuiteFlags } from '../types';
import { OutputFormatter } from '../utils/output-formatter';
import { CriterionSpreads } from './criterion-spread';
import { LookupRubricOverride } from './rubric-cli';
import { SpinnerManager } from '../utils/spinner-manager';
import { LoadMJConfig, LoadCLIConfig } from '../utils/config-loader';
import { InitializeMJProvider, CloseMJProvider, GetContextUser } from '../lib/mj-provider';
import { ParseVariableFlags } from '../utils/variable-parser';
import { LoadOraclesModule } from '../utils/oracle-module-loader';
import { LoadCheckModules } from '../utils/check-module-loader';
import { installInstrumentedCacheFirst, FormatSkipGateReport } from '@memberjunction/testing-integration';
import { EvaluateSuiteSkipGate, IsStrictSkipGateEnabled } from './suite-skip-gate';
import { FlushAndExit } from '../utils/flush-and-exit';
import { SelectSuiteTestsByName, FilterSuiteTestsByNames } from '../utils/select-suite-tests';

/**
 * Suite command - Execute a test suite
 */
export class SuiteCommand {
    private spinner = new SpinnerManager();

    /**
     * Execute the suite command
     *
     * @param suiteId - Test suite ID to run
     * @param flags - Command flags
     * @param contextUser - Optional user context (will be fetched if not provided)
     */
    async Execute(suiteId: string | undefined, flags: SuiteFlags, contextUser?: UserInfo): Promise<void> {
        try {
            const parsedShard = flags.shard ? ParseShardSpec(flags.shard) : undefined;
            if (flags.transport && flags.transport !== 'server' && flags.transport !== 'client' && flags.transport !== 'all') {
                throw new Error(`Invalid --transport value '${String(flags.transport)}': expected 'server', 'client', or 'all'.`);
            }

            // Integration tests must install the instrumented cache as the FIRST caller
            // (before any provider setup) or its counters are a silent no-op. Opt-in via
            // MJ_INTEGRATION_TEST=1 so every other suite run is byte-for-byte unchanged.
            // A null return means the cache was ALREADY initialized elsewhere — fail fast with an
            // actionable message rather than proceeding uninstrumented and failing later with a
            // confusing "cache not installed first" error (S10).
            if (process.env.MJ_INTEGRATION_TEST === '1') {
                const installed = await installInstrumentedCacheFirst();
                if (installed === null) {
                    console.error(OutputFormatter.formatError(
                        'MJ_INTEGRATION_TEST=1 but the local cache was already initialized by another component, ' +
                        'so the instrumented cache could not be installed first. Run integration tests in a dedicated ' +
                        'process (they cannot run inside a live MJAPI).'
                    ));
                    process.exit(2);
                }
            }

            // Preload integration-check modules — the seam that lets this PUBLISHED CLI run
            // check bundles living in packages it must not depend on (MJ's own suite is the
            // private @memberjunction/integration-test-suite). Durable form: mj.config.cjs
            // `testing.checkModules`; ad-hoc form: --checks-module. Runs AFTER the
            // instrumented-cache install (first-caller invariant) and BEFORE the provider +
            // engine so bundles are registered by the time the driver resolves them.
            const mjConfig = await LoadMJConfig();
            const checkModuleSpecifiers = [
                ...(mjConfig?.testing?.checkModules ?? []),
                ...(flags.checksModule ? [flags.checksModule] : []),
            ];
            if (checkModuleSpecifiers.length > 0) {
                const checkSummary = await LoadCheckModules(checkModuleSpecifiers);
                if (checkSummary.Loaded.length > 0) {
                    console.log(`Loaded check modules: ${checkSummary.Loaded.join(', ')} (bundles added: ${checkSummary.NewBundles.length})`);
                }
                for (const f of checkSummary.Failed) {
                    console.warn(`Check module '${f.specifier}' failed to load: ${f.error}`);
                }
            }

            // Initialize MJ provider (database connection and metadata)
            console.log('Initializing MJ provider...');
            await InitializeMJProvider();
            console.log('MJ provider initialized successfully');

            // Get context user after initialization if not provided
            if (!contextUser) {
                contextUser = await GetContextUser();
            }

            const config = LoadCLIConfig();
            const format = flags.format || config.defaultFormat || 'console';

            // Get engine instance
            console.log('Getting TestEngine instance...');
            const engine = TestEngine.Instance;
            console.log('Configuring TestEngine...');
            await engine.Config(false, contextUser);
            console.log(`TestEngine configured. Test Types loaded: ${engine.TestTypes?.length || 0}`);
            console.log(`Test Suites loaded: ${engine.TestSuites?.length || 0}`);
            console.log(`Tests loaded: ${engine.Tests?.length || 0}`);

            // Plug in user-supplied oracles before resolving the suite. They
            // register at the engine level via `engine.RegisterOracle()` and
            // become available to every test in the suite that references the
            // matching oracle `type`.
            if (flags.oraclesModule) {
                const summary = await LoadOraclesModule(flags.oraclesModule, engine);
                console.log(
                    `Loaded oracle module ${summary.ModulePath} ` +
                        `(registered: ${summary.Registered.join(', ') || 'none'}` +
                        (summary.Skipped.length ? `; skipped: ${summary.Skipped.length}` : '') +
                        ')',
                );
            }

            let suite;

            if (suiteId) {
                // Run specific suite by ID
                console.log(`Looking for suite by ID: ${suiteId}`);
                suite = engine.GetTestSuiteByID(suiteId);
                if (!suite) {
                    // DX fallback: the positional arg is documented as accepting a suite NAME
                    // too (`mj test suite "Integration Tests — Deterministic"`). A name is never
                    // a valid ID, so trying the name lookup on ID-miss is unambiguous.
                    suite = engine.GetTestSuiteByName(suiteId);
                }
                if (!suite) {
                    console.error(OutputFormatter.formatError(`Test suite not found: ${suiteId}`));
                    console.error(`Available suites: ${engine.TestSuites?.map(s => s.Name).join(', ') || 'none'}`);
                    process.exit(1);
                }
            } else if (flags.name) {
                // Run suite by name
                console.log(`Looking for suite by name: ${flags.name}`);
                suite = engine.GetTestSuiteByName(flags.name);
                if (!suite) {
                    console.error(OutputFormatter.formatError(`Test suite not found: ${flags.name}`));
                    console.error(`Available suites: ${engine.TestSuites?.map(s => s.Name).join(', ') || 'none'}`);
                    process.exit(1);
                }
            } else {
                console.error(OutputFormatter.formatError('Must specify suite ID or --name'));
                process.exit(1);
            }

            // Parse variables from --var flags
            // Note: Suite variables apply to all tests - type conversion happens per-test
            const variables = ParseVariableFlags(flags.var);
            const selectedTestIds = this.selectTests(engine, suite.ID, flags.test, flags.excludeTest);

            // Execute suite
            const flakyMsg = flags.flakyCheck && flags.flakyCheck > 1
                ? ` (flaky-check: each test ×${flags.flakyCheck})`
                : '';
            this.spinner.start(`Running test suite: ${suite.Name}${flakyMsg}...`);

            // Integration tests share process-global singletons (LocalCacheManager, its
            // instrumented counters, UserCache, Metadata.Provider). Two bundles running
            // concurrently in one process would corrupt each other's counters and cache slots,
            // so integration suites MUST run strictly serially (CANONICAL D). Force serial
            // execution under MJ_INTEGRATION_TEST=1 regardless of any --parallel flag.
            const integrationSerial = process.env.MJ_INTEGRATION_TEST === '1';
            const rubric = flags.rubric ? await LookupRubricOverride(flags.rubric, contextUser) : undefined;
            const result = await engine.RunSuite(suite.ID, {
                verbose: flags.verbose,
                variables,
                delayBetweenTests: flags.delay,
                parallel: integrationSerial ? false : flags.parallel,
                maxParallel: integrationSerial ? 1 : flags.maxParallel,
                repeatCountOverride: flags.flakyCheck && flags.flakyCheck > 1 ? flags.flakyCheck : undefined,
                rubricId: rubric?.rubricId,
                rubricVersionId: rubric?.versionId,
                transport: flags.transport,
                shard: parsedShard,
                selectedTestIds,
            }, contextUser);

            this.spinner.stop();

            // If --flaky-check was used, compute per-test variance and report flaky tests.
            // The engine returns multiple results per test (one per iteration); we group by
            // testId and compute score variance to identify inconsistent tests.
            let flakyReport = '';
            if (flags.flakyCheck && flags.flakyCheck > 1) {
                flakyReport = this.buildFlakyReport(result.testResults, flags.flakyCheck);
            }

            // Format and display result
            const output = OutputFormatter.formatSuiteResult(result, format);
            console.log(output);
            if (flakyReport) console.log(flakyReport);

            // Write to file if requested (include flaky report in markdown/console output)
            const fileOutput = flakyReport && format !== 'json' ? output + '\n' + flakyReport : output;
            OutputFormatter.writeToFile(fileOutput, flags.output);

            // Skip gate: a skipped integration check verified nothing, so a skip that is not on the
            // allowlist fails the run, as does a bundle that skipped every check and a registered
            // check that produced no result. Allowed skips are listed so they stay visible; in strict
            // mode (--strict-skip-gate or MJ_STRICT_SKIP_GATE=1), allowlisted skips also fail the run.
            const strictSkipGate = IsStrictSkipGateEnabled(flags.strictSkipGate);
            const skipGate = EvaluateSuiteSkipGate(result, engine.Tests ?? [], { Strict: strictSkipGate });
            const skipGateOutput = FormatSkipGateReport(skipGate);
            if (skipGateOutput) {
                console.log(skipGateOutput);
            }

            // Clean up resources
            await CloseMJProvider();

            // Exit with appropriate code (non-zero if any test failed or the skip gate failed),
            // after the result above has reached a piped stdout in full
            await FlushAndExit(result.failedTests === 0 && skipGate.Passed ? 0 : 1);

        } catch (error) {
            this.spinner.fail();
            console.error(OutputFormatter.formatError('Failed to run test suite', error as Error));

            // Clean up resources before exit
            try {
                await CloseMJProvider();
            } catch {
                // Ignore cleanup errors
            }

            process.exit(1);
        }
    }

    /**
     * The IDs of the suite tests selected after optional `--test` and `--exclude-test` filters,
     * or `undefined` to run the whole suite. Throws when any named test is absent or nothing remains.
     */
    private selectTests(
        engine: TestEngine,
        suiteId: string,
        includeNames?: string[],
        excludeNames?: string[],
    ): string[] | undefined {
        const memberIds = new UUIDSet(engine.TestSuiteTests.filter(st => UUIDsEqual(st.SuiteID, suiteId)).map(st => st.TestID));
        const members = (engine.Tests ?? []).filter(t => memberIds.Has(t.ID));
        const filtered = FilterSuiteTestsByNames(members, includeNames, excludeNames);
        if (filtered) {
            console.log(`Running ${filtered.length} selected test(s)`);
        }
        return filtered;
    }

    /** @deprecated Use {@link Execute}. */
    async execute(suiteId: string | undefined, flags: SuiteFlags, contextUser?: UserInfo): Promise<void> {
        return this.Execute(suiteId, flags, contextUser);
    }

    /**
     * Build a flaky-test summary by grouping iteration results by testId and
     * computing score variance. A test is "flaky" if its scores vary by more
     * than VARIANCE_THRESHOLD across iterations OR if its statuses are mixed
     * (some Passed, some Failed).
     *
     * Variance threshold of 0.3 is the plan-recommended cutoff — small enough
     * to catch real instability, large enough to ignore minor LLM judge noise.
     */
    private buildFlakyReport(testResults: Array<{ testId: string; testName: string; score: number; status: string; oracleResults?: { oracleType?: string; details?: unknown }[] }>, iterations: number): string {
        const VARIANCE_THRESHOLD = 0.3;

        // Group by testId — when --flaky-check N is used, each test produces N entries
        const byTest = new Map<string, { name: string; scores: number[]; statuses: string[]; oracleResults: { oracleType?: string; details?: unknown }[][] }>();
        for (const r of testResults) {
            const entry = byTest.get(r.testId) ?? { name: r.testName, scores: [], statuses: [], oracleResults: [] };
            entry.scores.push(r.score);
            entry.statuses.push(r.status);
            entry.oracleResults.push(r.oracleResults ?? []);
            byTest.set(r.testId, entry);
        }

        // Compute variance + status mixing per test
        type FlakyRow = { name: string; scores: number[]; statuses: string[]; variance: number; mixedStatus: boolean; flaky: boolean; criteria: { Key: string; Scores: number[]; Spread: number }[] };
        const rows: FlakyRow[] = [];
        for (const [, entry] of byTest) {
            // Skip tests that didn't actually run multiple times (e.g. if an iteration errored)
            if (entry.scores.length < 2) continue;

            const max = Math.max(...entry.scores);
            const min = Math.min(...entry.scores);
            const variance = max - min;
            const uniqueStatuses = new Set(entry.statuses);
            const mixedStatus = uniqueStatuses.size > 1;
            const criteria = CriterionSpreads(entry.oracleResults.map(oracleResults => ({ oracleResults })));
            const criterionFlaky = criteria.some(criterion => criterion.Spread > VARIANCE_THRESHOLD);
            const flaky = variance > VARIANCE_THRESHOLD || mixedStatus || criterionFlaky;
            rows.push({ ...entry, variance, mixedStatus, flaky, criteria });
        }

        const flakyRows = rows.filter(r => r.flaky).sort((a, b) => b.variance - a.variance);

        const lines: string[] = [];
        lines.push('');
        lines.push('  Flaky Test Detection');
        lines.push('  ─────────────────────────────────────────');
        lines.push(`  Each test ran ${iterations}× (variance threshold: ${VARIANCE_THRESHOLD})`);
        lines.push('');

        if (flakyRows.length === 0) {
            lines.push('  ✓ No flaky tests detected — all tests produced consistent results.');
            lines.push('');
            return lines.join('\n');
        }

        lines.push(`  ⚠ ${flakyRows.length} flaky test(s) detected:`);
        lines.push('');
        for (const r of flakyRows) {
            const reasons: string[] = [];
            if (r.variance > VARIANCE_THRESHOLD) {
                reasons.push(`variance ${(r.variance * 100).toFixed(0)}%`);
            }
            if (r.mixedStatus) {
                reasons.push(`mixed: ${r.statuses.join('/')}`);
            }
            if (r.criteria.some(criterion => criterion.Spread > VARIANCE_THRESHOLD)) {
                reasons.push('criterion spread');
            }
            const scoresStr = r.scores.map(s => (s * 100).toFixed(0) + '%').join(', ');
            const criterionLines = r.criteria.map(criterion => `${criterion.Key} ${criterion.Scores.map(score => (score * 100).toFixed(0) + '%').join(', ')} (spread ${(criterion.Spread * 100).toFixed(0)}%)`);
            lines.push(`  [FLAKY] ${r.name}`);
            lines.push(`          scores: ${scoresStr}  (${reasons.join(', ')})`);
            if (criterionLines.length > 0) lines.push(`          criteria: ${criterionLines.join('; ')}`);
        }
        lines.push('');

        return lines.join('\n');
    }
}
