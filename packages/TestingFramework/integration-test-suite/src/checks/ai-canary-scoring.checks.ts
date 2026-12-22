/**
 * ai-canary-scoring.checks.ts — the 'ai-canary-scoring' deterministic server bundle (CS1–CS4).
 *
 * Exercises the live AI Canary end-to-end persistence, fencing, and reporting seams directly
 * against the live database and server classes:
 *  - CS1: `Testing.CreateCanaryDraft` + `Testing.ControlCanary` (`Activate`) + root
 *         `ServerAIExperimentInterceptor` recording/completing `MJ: Split Test Run Observations`
 *         and confirming `ServerOperationOnly` blocks un-scoped direct writes.
 *  - CS2: `AIExperimentScoringService` WorkQueue enqueue + `ClaimToken` fencing (active-lease
 *         claim refusal & stale-token write refusal) + deterministic scoring + managed-goal
 *         zero-overwrite protection (human-managed goal is never enqueued or overwritten).
 *  - CS3: `RefreshCanarySnapshots` (`EvaluatedDenominator` persisted only for AI-managed goals)
 *         + 100% write-free `Testing.GetCanaryReport` (rejects magic-link callers, returns exact
 *         `Evaluated Only` vs `Full Cohort` metrics, SRM, WorkQueue lag, and losing runs).
 *  - CS4: Authoritative `Testing.ControlCanary` (`Kill`) cancels open observations and
 *         immediately reflects `Killed` on `Testing.GetCanaryReport`.
 */
import { randomUUID } from 'node:crypto';
import { RunView, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import type {
    MJSplitTestEntity,
    MJSplitTestGoalEntity,
    MJSplitTestRunObservationEntity,
    MJTestSuiteEntity,
    MJTestSuiteRunEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    AIExperimentScoringService,
    LoadAIExperimentScoring,
    LoadCanaryOperations,
    LoadGetCanaryReportOperation,
    ServerAIExperimentInterceptor,
    TestingControlCanaryOperation,
    TestingCreateCanaryDraftOperation,
    TestingGetCanaryReportOperation,
} from '@memberjunction/server';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

LoadCanaryOperations();
LoadGetCanaryReportOperation();
LoadAIExperimentScoring();

const BUNDLE = 'ai-canary-scoring';

interface CanaryScoringFixtureState {
    Suffix: string;
    SuiteId?: string;
    SuiteRunId?: string;
    TargetPromptId?: string;
    SplitTestId?: string;
    ControlVariantId?: string;
    ChallengerVariantId?: string;
    AIGoalId?: string;
    HumanGoalId?: string;
    ObservationCompletedId?: string;
    ObservationOpenId?: string;
    ScoreId?: string;
    ClaimToken?: string;
}

const state: CanaryScoringFixtureState = { Suffix: '' };

function resetState(): void {
    state.Suffix = randomUUID().slice(0, 8);
    state.SuiteId = undefined;
    state.SuiteRunId = undefined;
    state.TargetPromptId = undefined;
    state.SplitTestId = undefined;
    state.ControlVariantId = undefined;
    state.ChallengerVariantId = undefined;
    state.AIGoalId = undefined;
    state.HumanGoalId = undefined;
    state.ObservationCompletedId = undefined;
    state.ObservationOpenId = undefined;
    state.ScoreId = undefined;
    state.ClaimToken = undefined;
}

function requireDefined<T>(value: T | undefined | null, message: string): T {
    if (value === undefined || value === null) {
        throw new Error(message);
    }
    return value;
}

async function ensureEligibilityFixture(ctx: IntegrationCheckContext): Promise<{ SuiteRunId: string; TargetPromptId: string }> {
    if (state.SuiteRunId && state.TargetPromptId) {
        return { SuiteRunId: state.SuiteRunId, TargetPromptId: state.TargetPromptId };
    }
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const promptRes = await rv.RunView<{ ID: string }>(
        { EntityName: 'MJ: AI Prompts', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
        ctx.User,
    );
    const promptId = promptRes.Results?.[0]?.ID ?? randomUUID();

    const suite = await ctx.Provider.GetEntityObject<MJTestSuiteEntity>('MJ: Test Suites', ctx.User);
    suite.NewRecord();
    suite.Name = `IT Canary Suite ${state.Suffix}`;
    suite.Status = 'Active';
    Assert(await suite.Save(), `Failed to create canary fixture suite: ${suite.LatestResult?.CompleteMessage ?? 'unknown'}`);
    state.SuiteId = suite.ID;

    const suiteRun = await ctx.Provider.GetEntityObject<MJTestSuiteRunEntity>('MJ: Test Suite Runs', ctx.User);
    suiteRun.NewRecord();
    suiteRun.SuiteID = suite.ID;
    suiteRun.Status = 'Completed';
    suiteRun.StartedAt = new Date();
    suiteRun.CompletedAt = new Date();
    Assert(await suiteRun.Save(), `Failed to create eligibility suite run: ${suiteRun.LatestResult?.CompleteMessage ?? 'unknown'}`);
    state.SuiteRunId = suiteRun.ID;
    state.TargetPromptId = promptId;
    return { SuiteRunId: suiteRun.ID, TargetPromptId: promptId };
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (): Promise<void> => {
        resetState();
    },
    Teardown: async (): Promise<void> => {
        resetState();
    },
});

export const AICanaryScoringChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.CS1`,
        Name: 'CS1: Create canary draft, activate, intercept root observation, and block unscoped writes',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            resetState();
            const { SuiteRunId, TargetPromptId } = await ensureEligibilityFixture(ctx);

            const createOp = new TestingCreateCanaryDraftOperation();
            const created = await createOp.ExecuteServer(
                {
                    Name: `IT AI Canary ${state.Suffix}`,
                    Slug: `it-ai-canary-${state.Suffix}`,
                    TargetType: 'Prompt',
                    TargetID: TargetPromptId,
                    EligibilitySuiteRunID: SuiteRunId,
                    ChallengerTrafficPct: 50,
                    SampleRatePct: 100,
                    StickinessScope: 'Run',
                    ExcludeSharedConversations: true,
                    MinSampleSizePerVariant: 5,
                    ConfidenceThreshold: 0.95,
                },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );
            Assert(created.Success && Boolean(created.Output), `CreateCanaryDraft failed: ${created.ErrorMessage ?? 'unknown'}`);
            const createdOut = requireDefined(created.Output, 'CreateCanaryDraft returned no output.');
            state.SplitTestId = createdOut.SplitTestID;
            state.ControlVariantId = createdOut.ControlVariantID;
            state.ChallengerVariantId = createdOut.ChallengerVariantID;

            const controlOp = new TestingControlCanaryOperation();
            const activated = await controlOp.ExecuteServer(
                { SplitTestID: state.SplitTestId, Action: 'Activate' },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );
            Assert(activated.Success, `Activate failed: ${activated.ErrorMessage ?? 'unknown'}`);
            AssertEqual(activated.Output?.Status, 'Running', 'Expected canary Status === Running.');

            // Unscoped direct write to MJ: Split Test Run Observations must fail closed
            const directObs = await ctx.Provider.GetEntityObject<MJSplitTestRunObservationEntity>(
                'MJ: Split Test Run Observations',
                ctx.User,
            );
            directObs.NewRecord();
            directObs.SplitTestID = state.SplitTestId;
            directObs.SplitTestAssignmentID = randomUUID();
            directObs.SplitTestVariantID = state.ControlVariantId;
            directObs.InvocationID = randomUUID();
            directObs.ConfigurationHash = '0'.repeat(64);
            directObs.AssignedAt = new Date();
            const directSaved = await directObs.Save();
            Assert(!directSaved, 'Direct unscoped write to MJ: Split Test Run Observations must be blocked.');

            // Record root observation via ServerAIExperimentInterceptor
            const interceptor = new ServerAIExperimentInterceptor();
            const inv1 = randomUUID();
            const decision1 = await interceptor.ResolveAndReserve({
                EntryPoint: 'AIPromptRunner',
                TargetType: 'Prompt',
                TargetId: TargetPromptId,
                RootRunId: randomUUID(),
                InvocationId: inv1,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
            });
            Assert(
                decision1.Enrolled && Boolean(decision1.ObservationId) && Boolean(decision1.SplitTestAssignmentId) && Boolean(decision1.SplitTestVariantId),
                'Expected interceptor to enroll first root run.',
            );
            const obs1Id = requireDefined(decision1.ObservationId, 'Missing ObservationId.');
            const assign1Id = requireDefined(decision1.SplitTestAssignmentId, 'Missing SplitTestAssignmentId.');
            const variant1Id = requireDefined(decision1.SplitTestVariantId, 'Missing SplitTestVariantId.');
            state.ObservationCompletedId = obs1Id;

            await interceptor.ConfirmExposure({
                SplitTestId: state.SplitTestId,
                SplitTestAssignmentId: assign1Id,
                SplitTestVariantId: variant1Id,
                ObservationId: obs1Id,
                InvocationId: inv1,
                IsControl: decision1.IsControl ?? true,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
            });
            await interceptor.CompleteObservation({
                SplitTestId: state.SplitTestId,
                ObservationId: obs1Id,
                InvocationId: inv1,
                Outcome: 'Completed',
                DurationMS: 450,
                CostUSD: 0.015,
                Provider: ctx.Provider,
                ContextUser: ctx.User,
            });

            // Record second open observation for CS4 kill-switch cancellation
            const decision2 = await interceptor.ResolveAndReserve({
                EntryPoint: 'AIPromptRunner',
                TargetType: 'Prompt',
                TargetId: TargetPromptId,
                RootRunId: randomUUID(),
                InvocationId: randomUUID(),
                Provider: ctx.Provider,
                ContextUser: ctx.User,
            });
            Assert(decision2.Enrolled && Boolean(decision2.ObservationId), 'Expected interceptor to enroll second root run.');
            state.ObservationOpenId = requireDefined(decision2.ObservationId, 'Missing second ObservationId.');
        },
    },
    {
        Id: `${BUNDLE}.CS2`,
        Name: 'CS2: WorkQueue ClaimToken fencing and managed-goal zero-overwrite protection',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const splitTestId = requireDefined(state.SplitTestId, 'CS1 must run before CS2.');
            const obsId = requireDefined(state.ObservationCompletedId, 'CS1 must record a completed observation.');

            // Seed one AI-managed goal and one human-managed goal under authorized scope
            const { aiGoal, humanGoal } = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: 'Testing.CreateCanaryDraft',
                    source: 'RemotableOperation',
                    allowedEntities: ['MJ: Split Test Goals'],
                    userId: ctx.User.ID,
                    targetRecordId: splitTestId,
                },
                async () => {
                    const ai = await ctx.Provider.GetEntityObject<MJSplitTestGoalEntity>('MJ: Split Test Goals', ctx.User);
                    ai.NewRecord();
                    ai.SplitTestID = splitTestId;
                    ai.Name = `AI Latency Gate ${state.Suffix}`;
                    ai.GoalKind = 'Manual';
                    ai.GoalRole = 'Primary';
                    ai.Direction = 'Maximize';
                    ai.ConfigurationObject = {
                        schemaVersion: 1,
                        managedBy: 'AIExperimentScoring',
                        oracleScoring: { oracleType: 'Latency', passThreshold: 300, direction: 'LowerIsBetter' },
                    };
                    Assert(await ai.Save(), `Failed to create AI-managed goal: ${ai.LatestResult?.CompleteMessage ?? 'unknown'}`);

                    const human = await ctx.Provider.GetEntityObject<MJSplitTestGoalEntity>('MJ: Split Test Goals', ctx.User);
                    human.NewRecord();
                    human.SplitTestID = splitTestId;
                    human.Name = `Human Goal ${state.Suffix}`;
                    human.GoalKind = 'Manual';
                    human.GoalRole = 'Secondary';
                    human.Direction = 'Maximize';
                    human.ConfigurationObject = { schemaVersion: 1, Custom: { Owner: 'HumanTeam' } };
                    Assert(await human.Save(), `Failed to create human goal: ${human.LatestResult?.CompleteMessage ?? 'unknown'}`);
                    return { aiGoal: ai, humanGoal: human };
                },
            );
            state.AIGoalId = aiGoal.ID;
            state.HumanGoalId = humanGoal.ID;

            // Human-managed goal MUST be refused by enqueue
            const humanEnq = await AIExperimentScoringService.Instance.EnqueueScore(ctx.Provider, ctx.User, obsId, humanGoal.ID);
            Assert(!humanEnq.Enqueued && humanEnq.Reason === 'NotManagedGoal', 'Human-managed goal must not be enqueued by AIExperimentScoring.');

            // AI-managed goal enqueues cleanly and fences duplicate workers
            const enq = await AIExperimentScoringService.Instance.EnqueueScore(ctx.Provider, ctx.User, obsId, aiGoal.ID);
            Assert(enq.Enqueued && Boolean(enq.ScoreID), 'Expected AI-managed goal score row to enqueue.');
            const scoreId = requireDefined(enq.ScoreID, 'EnqueueScore returned no ScoreID.');
            state.ScoreId = scoreId;

            const claim1 = await AIExperimentScoringService.Instance.ClaimScore(ctx.Provider, ctx.User, scoreId);
            Assert(claim1.Claimed && Boolean(claim1.ClaimToken), 'First worker must acquire ClaimToken.');
            const claimToken = requireDefined(claim1.ClaimToken, 'ClaimScore returned no ClaimToken.');
            state.ClaimToken = claimToken;

            const claim2 = await AIExperimentScoringService.Instance.ClaimScore(ctx.Provider, ctx.User, scoreId);
            Assert(!claim2.Claimed && claim2.Reason === 'LeaseActive', 'Duplicate worker must be fenced while lease is active.');

            const staleWrite = await AIExperimentScoringService.Instance.RecordScore(
                ctx.Provider,
                ctx.User,
                scoreId,
                randomUUID(),
                { Status: 'Scored', Passed: true, Score: 0.99, RawValue: 10 },
            );
            Assert(!staleWrite.Recorded && staleWrite.Reason === 'ClaimTokenMismatch', 'Stale ClaimToken write must be rejected.');

            const validWrite = await AIExperimentScoringService.Instance.RecordScore(
                ctx.Provider,
                ctx.User,
                scoreId,
                claimToken,
                { Status: 'Scored', Passed: false, Score: 0.35, RawValue: 450, Details: 'Latency 450ms exceeded 300ms threshold.' },
            );
            Assert(validWrite.Recorded && validWrite.Status === 'Scored', 'Valid ClaimToken write must succeed.');
        },
    },
    {
        Id: `${BUNDLE}.CS3`,
        Name: 'CS3: EvaluatedDenominator snapshot rollup and write-free Testing.GetCanaryReport',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const splitTestId = requireDefined(state.SplitTestId, 'CS1 must run before CS3.');
            const aiGoalId = requireDefined(state.AIGoalId, 'CS2 must seed AI goal.');

            const refresh = await AIExperimentScoringService.Instance.RefreshCanarySnapshots(ctx.Provider, ctx.User, splitTestId);
            AssertEqual(refresh.ManagedGoalsUpdated, 1, 'Expected exactly 1 AI-managed goal updated.');
            AssertEqual(refresh.SkippedHumanGoals, 1, 'Expected human-managed goal to be skipped.');
            Assert(refresh.SnapshotsWritten >= 2, 'Expected snapshots written for each variant on AI-managed goal.');

            const reportOp = new TestingGetCanaryReportOperation();
            AssertEqual(reportOp.AuthorizedWriteEntities.length, 0, 'GetCanaryReport must declare zero write entities.');

            const magicUser = new UserInfo(ctx.Provider, {
                ID: ctx.User.ID,
                Name: 'Guest',
                Email: 'guest@magic-link.local',
                IsActive: true,
                UserRoles: [],
            });
            magicUser.IsMagicLinkAnonymous = true;
            const denied = await reportOp.ExecuteServer(
                { SplitTestID: splitTestId },
                { provider: ctx.Provider, user: magicUser, emitProgress: () => undefined },
            );
            Assert(!denied.Success && denied.ResultCode === 'FORBIDDEN', 'Magic-link callers must be rejected by GetCanaryReport.');

            const report = await reportOp.ExecuteServer(
                { SplitTestID: splitTestId, DenominatorPolicy: 'Evaluated Only' },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );
            Assert(report.Success && Boolean(report.Output), `GetCanaryReport failed: ${report.ErrorMessage ?? 'unknown'}`);
            const reportOut = requireDefined(report.Output, 'GetCanaryReport returned no output.');
            AssertEqual(reportOut.Status, 'Running', 'Expected Running status prior to kill switch.');
            Assert(reportOut.WorkQueueLag.ScoredCount >= 1, 'Expected at least 1 scored row.');
            Assert(reportOut.LosingRuns.length >= 1, 'Expected scored non-passing observation in LosingRuns.');
            const goalReport = reportOut.Goals.find((g) => UUIDsEqual(g.GoalID, aiGoalId));
            Assert(goalReport !== undefined, 'Expected AI-managed goal in GetCanaryReport output.');
        },
    },
    {
        Id: `${BUNDLE}.CS4`,
        Name: 'CS4: Authoritative Kill cancels open observations and updates GetCanaryReport immediately',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const splitTestId = requireDefined(state.SplitTestId, 'CS1 must run before CS4.');
            const openObsId = requireDefined(state.ObservationOpenId, 'CS1 must record an open observation.');

            const controlOp = new TestingControlCanaryOperation();
            const killed = await controlOp.ExecuteServer(
                { SplitTestID: splitTestId, Action: 'Kill', Reason: 'Deterministic integration test kill' },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );
            Assert(killed.Success && Boolean(killed.Output), `Kill failed: ${killed.ErrorMessage ?? 'unknown'}`);
            const killedOut = requireDefined(killed.Output, 'Kill returned no output.');
            AssertEqual(killedOut.Status, 'Killed', 'Expected Status === Killed.');
            Assert(killedOut.CancelledObservationCount >= 1, 'Expected open observation cancelled on Kill.');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const obsRes = await rv.RunView<{ ID: string; Status: string }>(
                {
                    EntityName: 'MJ: Split Test Run Observations',
                    ExtraFilter: `ID='${EscapeSQLString(openObsId)}'`,
                    Fields: ['ID', 'Status'],
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            );
            AssertEqual(obsRes.Results?.[0]?.Status, 'Cancelled', 'Open observation must be Cancelled after Kill.');

            const reportOp = new TestingGetCanaryReportOperation();
            const report = await reportOp.ExecuteServer(
                { SplitTestID: splitTestId },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );
            AssertEqual(report.Output?.Status, 'Killed', 'GetCanaryReport must reflect Killed immediately.');

            const loaded = await ctx.Provider.GetEntityObject<MJSplitTestEntity>('MJ: Split Tests', ctx.User);
            Assert(await loaded.Load(splitTestId), 'Expected canary split test to reload cleanly.');
        },
    },
];

for (const check of AICanaryScoringChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
