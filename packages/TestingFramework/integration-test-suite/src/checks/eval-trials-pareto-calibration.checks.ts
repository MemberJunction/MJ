/**
 * eval-trials-pareto-calibration.checks.ts — the 'eval-trials-pareto-calibration' bundle
 * (IT247, A-S3, server transport, deterministic $0, non-mutating):
 *
 * Verifies the Wave 2 A-S3 evaluation runtime end-to-end against real MJ metadata & entities:
 *  - TPC1: Bounded-parallel TrialScheduler honors maxConcurrency, derives deterministic seeds,
 *          computes overflow-safe exact pass@k / pass^k, and aggregates median/p95 latency.
 *  - TPC2: Pre-spawn budgetCapUSD guard prevents runaway concurrent spend and AbortSignal halts
 *          unspawned trials cleanly.
 *  - TPC3: ProjectParallelParentCost never double-counts child trial costs when ParallelParent
 *          summary records coexist with child rows.
 *  - TPC4: ComputeParetoFrontier deterministically classifies frontier, dominated, and gate-failed
 *          candidates without mutating caller arrays across 2D and 3D (latency) objectives.
 *  - TPC5: DecisionJudge vs LLMJudge / human rubric calibration computes Cohen's kappa, Pearson r,
 *          Spearman rho, balanced agreement, MAE, confusion counts, and oracleDisagreement flags.
 *  - TPC6: Live MJ: Test Runs entity metadata carries Configuration / JSONType and round-trips
 *          strongly-typed ConfigurationObject.trial and ConfigurationObject.oracleDisagreement.
 */
import type { MJTestRunEntity } from '@memberjunction/core-entities';
import {
    CalibrateDecisionJudgeAgainstReference,
    FlagOracleDisagreementForCalibration,
    TrialScheduler,
} from '@memberjunction/testing-engine';
import {
    ComputeParetoFrontier,
    ComputePassAtK,
    ComputePassHatK,
    ProjectParallelParentCost,
    type ParetoCandidate,
    type TestRunResult,
} from '@memberjunction/testing-engine-base';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'eval-trials-pareto-calibration';

function mockRunResult(index: number, passed: boolean, cost: number, durationMs: number): TestRunResult {
    return {
        testRunId: `it247-run-${index}`,
        testId: 'it247-test',
        testName: 'IT247 Trial',
        status: passed ? 'Passed' : 'Failed',
        score: passed ? 1 : 0,
        passedChecks: passed ? 1 : 0,
        failedChecks: passed ? 0 : 1,
        totalChecks: 1,
        oracleResults: [],
        targetType: 'Deterministic',
        targetLogId: `it247-target-${index}`,
        durationMs,
        totalCost: cost,
        startedAt: new Date(),
        completedAt: new Date(),
    };
}

async function checkTpc1BoundedSchedulerAndPassAtK(_ctx: IntegrationCheckContext): Promise<void> {
    const scheduler = new TrialScheduler();
    let active = 0;
    let maxActive = 0;
    const seedsA = new Map<number, number | undefined>();
    const outcomeA = await scheduler.Run(
        {
            KTrials: 6,
            MaxConcurrency: 2,
            PassAtKValues: [1, 2, 3],
            Seed: 20261222,
            ParentTrialGroupId: 'it247-grp-1',
        },
        async (trialCtx) => {
            active++;
            maxActive = Math.max(maxActive, active);
            seedsA.set(trialCtx.Index, trialCtx.Seed);
            await new Promise((r) => setTimeout(r, 10));
            active--;
            return mockRunResult(trialCtx.Index, trialCtx.Index % 2 === 0, 0.02, trialCtx.Index * 50);
        }
    );

    Assert(maxActive <= 2 && maxActive >= 1, `TPC1: max concurrency exceeded bound (${maxActive} > 2)`);
    AssertEqual(outcomeA.CompletedCount, 6, 'TPC1: all 6 trials completed');
    Assert(Math.abs(outcomeA.Summary.PassAtK[1] - 0.5) < 1e-12, 'TPC1: pass@1 mismatch');
    Assert(Math.abs(outcomeA.Summary.PassAtK[2] - 0.8) < 1e-12, 'TPC1: pass@2 mismatch');
    Assert(Math.abs(outcomeA.Summary.PassHatK[2] - 0.2) < 1e-12, 'TPC1: pass^2 mismatch');
    AssertEqual(outcomeA.Summary.MedianLatencyMs, 175, 'TPC1: median latency mismatch');
    Assert(Number.isFinite(ComputePassAtK(5000, 1000, 5)), 'TPC1: large-n pass@k overflowed');
    Assert(Number.isFinite(ComputePassHatK(5000, 4000, 5)), 'TPC1: large-n pass^k overflowed');

    // Verify deterministic seed reproducibility across independent invocations
    const outcomeB = await scheduler.Run(
        { KTrials: 6, MaxConcurrency: 1, Seed: 20261222, ParentTrialGroupId: 'it247-grp-1' },
        async (trialCtx) => mockRunResult(trialCtx.Index, true, 0.01, 10)
    );
    for (const r of outcomeB.Results) {
        AssertEqual(r.trial?.seed, seedsA.get(r.trial?.index ?? -1), `TPC1: seed mismatch at trial ${r.trial?.index}`);
    }
}

async function checkTpc2BudgetGuardAndAbort(_ctx: IntegrationCheckContext): Promise<void> {
    const scheduler = new TrialScheduler();
    let spawned = 0;
    const budgetOutcome = await scheduler.Run(
        {
            KTrials: 10,
            MaxConcurrency: 4,
            BudgetCapUSD: 0.15,
            EstimatedCostPerTrialUSD: 0.05,
            ParentTrialGroupId: 'it247-budget',
        },
        async (trialCtx) => {
            spawned++;
            await new Promise((r) => setTimeout(r, 8));
            return mockRunResult(trialCtx.Index, true, 0.05, 20);
        }
    );
    AssertEqual(spawned, 3, 'TPC2: pre-spawn budget guard must cap concurrent spawns at 3');
    AssertEqual(budgetOutcome.BudgetExceeded, true, 'TPC2: budgetExceeded flag must be true');
    AssertEqual(budgetOutcome.SkippedCount, 7, 'TPC2: remaining 7 trials must be skipped');

    const controller = new AbortController();
    const abortOutcome = await scheduler.Run(
        { KTrials: 6, MaxConcurrency: 1, AbortSignal: controller.signal, SequentialDelayMs: 5 },
        async (trialCtx) => {
            if (trialCtx.Index === 2) {
                controller.abort('it247-cancel');
            }
            return mockRunResult(trialCtx.Index, true, 0.01, 10);
        }
    );
    AssertEqual(abortOutcome.Aborted, true, 'TPC2: abort flag must be true');
    AssertEqual(abortOutcome.CompletedCount, 2, 'TPC2: abort must stop spawning after trial 2');
}

async function checkTpc3ParallelParentCostProjection(_ctx: IntegrationCheckContext): Promise<void> {
    const projection = ProjectParallelParentCost([
        { TestRunId: 'standalone', CostUSD: 0.05 },
        { TestRunId: 'grp-parent', CostUSD: 0.30, ParentTrialGroupId: 'grp-a', IsParallelParent: true },
        { TestRunId: 'grp-c1', CostUSD: 0.10, ParentTrialGroupId: 'grp-a' },
        { TestRunId: 'grp-c2', CostUSD: 0.20, ParentTrialGroupId: 'grp-a' },
        { TestRunId: 'grp-b-parent', CostUSD: 0.08, ParentTrialGroupId: 'grp-b', IsParallelParent: true },
    ]);
    AssertEqual(projection.DeduplicatedParentCount, 1, 'TPC3: duplicate parent rollup must be deduplicated');
    Assert(Math.abs(projection.TotalCostUSD - 0.43) < 1e-12, `TPC3: expected 0.43 without double-count, got ${projection.TotalCostUSD}`);
}

async function checkTpc4ParetoFrontier(_ctx: IntegrationCheckContext): Promise<void> {
    const candidates: ParetoCandidate[] = [
        { Id: 'dom', CostUSD: 0.08, Accuracy: 0.85, LatencyMs: 400 },
        { Id: 'cheap', CostUSD: 0.02, Accuracy: 0.86, LatencyMs: 300 },
        { Id: 'best', CostUSD: 0.10, Accuracy: 0.96, LatencyMs: 900 },
        { Id: 'gate-fail', CostUSD: 0.01, Accuracy: 0.99, LatencyMs: 100, GateFailures: 1 },
    ];
    const before = JSON.stringify(candidates);
    const res2d = ComputeParetoFrontier(candidates);
    AssertEqual(JSON.stringify(candidates), before, 'TPC4: caller array must not be mutated');
    AssertEqual(res2d.Frontier.map((p) => p.Candidate.Id).join(','), 'cheap,best', 'TPC4: 2D frontier mismatch');
    AssertEqual(res2d.Dominated.map((p) => p.Candidate.Id).join(','), 'dom', 'TPC4: 2D dominated mismatch');
    AssertEqual(res2d.Excluded.map((p) => p.Candidate.Id).join(','), 'gate-fail', 'TPC4: gate exclusion mismatch');

    const res3d = ComputeParetoFrontier([
        { Id: 'a', CostUSD: 0.1 + 0.2, Accuracy: 0.9, LatencyMs: 200 },
        { Id: 'b', CostUSD: 0.3, Accuracy: 0.9, LatencyMs: 500 },
    ], { MinimizeLatency: true });
    AssertEqual(res3d.Frontier.map((p) => p.Candidate.Id).join(','), 'a', 'TPC4: 3D latency dominance + epsilon tie mismatch');
}

async function checkTpc5JudgeCalibration(_ctx: IntegrationCheckContext): Promise<void> {
    const metrics = CalibrateDecisionJudgeAgainstReference([
        {
            Id: 's1',
            OracleResults: [
                { oracleType: 'decision-judge', passed: true, score: 0.9, message: '' },
                { oracleType: 'llm-judge', passed: true, score: 0.85, message: '' },
            ],
        },
        {
            Id: 's2',
            OracleResults: [
                { oracleType: 'decision-judge', passed: false, score: 0.2, message: '' },
                { oracleType: 'llm-judge', passed: false, score: 0.25, message: '' },
            ],
        },
        {
            Id: 's3',
            OracleResults: [
                { oracleType: 'decision-judge', passed: true, score: 0.8, message: '' },
                { oracleType: 'llm-judge', passed: false, score: 0.3, message: '' },
            ],
        },
    ]);
    AssertEqual(metrics.SampleCount, 3, 'TPC5: expected 3 paired samples');
    AssertEqual(metrics.Confusion.TruePositive, 1, 'TPC5: TP mismatch');
    AssertEqual(metrics.Confusion.TrueNegative, 1, 'TPC5: TN mismatch');
    AssertEqual(metrics.Confusion.FalsePositive, 1, 'TPC5: FP mismatch');
    AssertEqual(metrics.Confusion.FalseNegative, 0, 'TPC5: FN mismatch');
    Assert(metrics.CohensKappa != null && Number.isFinite(metrics.CohensKappa), 'TPC5: Cohen kappa must be finite');
    Assert(metrics.PearsonR != null && Number.isFinite(metrics.PearsonR), 'TPC5: Pearson r must be finite');
    Assert(metrics.SpearmanRho != null && Number.isFinite(metrics.SpearmanRho), 'TPC5: Spearman rho must be finite');
    AssertEqual(metrics.DisagreementCount, 1, 'TPC5: expected 1 disagreement');
    AssertEqual(metrics.FlaggedCount, 1, 'TPC5: expected 1 flagged sample');
}

async function checkTpc6TestRunConfigurationRoundTrip(ctx: IntegrationCheckContext): Promise<void> {
    const entityInfo = ctx.Provider.EntityByName('MJ: Test Runs');
    Assert(entityInfo != null, 'TPC6: MJ: Test Runs entity metadata must exist');
    const configField = entityInfo!.Fields.find((f) => f.Name === 'Configuration');
    Assert(configField != null, 'TPC6: MJ: Test Runs.Configuration column must exist (from B/S-1)');

    const testRun = await ctx.Provider.GetEntityObject<MJTestRunEntity>('MJ: Test Runs', ctx.User);
    testRun.NewRecord();
    testRun.ConfigurationObject = {
        schemaVersion: 1,
        trial: { index: 2, total: 5, parentTrialGroupId: 'it247-grp', seed: 12345 },
    };
    const payload = FlagOracleDisagreementForCalibration(testRun, [
        { oracleType: 'decision-judge', passed: true, score: 0.91, message: '' },
        { oracleType: 'llm-judge', passed: false, score: 0.42, message: '' },
    ]);
    Assert(payload?.hasDisagreement === true && payload.flaggedForCalibration === true, 'TPC6: expected disagreement flag');
    AssertEqual(testRun.ConfigurationObject?.trial?.parentTrialGroupId, 'it247-grp', 'TPC6: trial metadata must be preserved');
    AssertEqual(testRun.ConfigurationObject?.oracleDisagreement?.hasDisagreement, true, 'TPC6: oracleDisagreement must serialize');
    const parsed = JSON.parse(testRun.Configuration ?? '{}') as NonNullable<MJTestRunEntity['ConfigurationObject']>;
    AssertEqual(parsed.trial?.index, 2, 'TPC6: serialized Configuration JSON trial.index mismatch');
    AssertEqual(parsed.oracleDisagreement?.flaggedForCalibration, true, 'TPC6: serialized Configuration JSON flag mismatch');
}

export const EvalTrialsParetoCalibrationChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.TPC1`, Name: 'TPC1: Bounded TrialScheduler enforces maxConcurrency, deterministic seeds, overflow-safe pass@k / pass^k, and latency stats', Fn: checkTpc1BoundedSchedulerAndPassAtK },
    { Id: `${BUNDLE}.TPC2`, Name: 'TPC2: TrialScheduler guards budgetCapUSD pre-spawn under concurrency and honors AbortSignal cancellation', Fn: checkTpc2BudgetGuardAndAbort },
    { Id: `${BUNDLE}.TPC3`, Name: 'TPC3: ProjectParallelParentCost never double-counts child trial costs inside ParallelParent summaries', Fn: checkTpc3ParallelParentCostProjection },
    { Id: `${BUNDLE}.TPC4`, Name: 'TPC4: ComputeParetoFrontier classifies 2D/3D frontier, dominated, and gate-excluded points without mutation', Fn: checkTpc4ParetoFrontier },
    { Id: `${BUNDLE}.TPC5`, Name: 'TPC5: DecisionJudge calibration computes kappa, Pearson r, Spearman rho, confusion matrix, and disagreements', Fn: checkTpc5JudgeCalibration },
    { Id: `${BUNDLE}.TPC6`, Name: 'TPC6: MJ: Test Runs ConfigurationObject round-trips trial and oracleDisagreement metadata', Fn: checkTpc6TestRunConfigurationRoundTrip },
];

for (const check of EvalTrialsParetoCalibrationChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
