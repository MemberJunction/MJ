import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseRemotableOperation,
    RunView,
    ServerOperationScopeManager,
    StackServerOperationScopeTracker,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    AI_EXPERIMENT_CLAIM_SCORE_OP,
    AI_EXPERIMENT_ENQUEUE_SCORE_OP,
    AI_EXPERIMENT_RECORD_SCORE_OP,
    AI_EXPERIMENT_RECONCILE_SCORE_OP,
    AI_EXPERIMENT_SCORE_TOPIC,
    AIExperimentScoringService,
    AIExperimentScoringWorkHandler,
    EvaluateDeterministicGoal,
    LoadAIExperimentScoring,
} from '../services/AIExperimentScoringService.js';
import {
    LoadGetCanaryReportOperation,
    TESTING_CANARY_READ_SCOPE,
    TESTING_GET_CANARY_REPORT_KEY,
    TestingGetCanaryReportOperation,
} from '../operations/GetCanaryReportOperation.js';

const SPLIT_TEST_ID = '11111111-1111-4111-8111-111111111111';
const VARIANT_A_ID = '22222222-2222-4222-8222-222222222222';
const VARIANT_B_ID = '33333333-3333-4333-8333-333333333333';
const AI_GOAL_ID = '44444444-4444-4444-8444-444444444444';
const HUMAN_GOAL_ID = '55555555-5555-4555-8555-555555555555';
const OBS_1_ID = '66666666-6666-4666-8666-666666666666';
const OBS_2_ID = '77777777-7777-4777-8777-777777777777';
const OBS_3_ID = '88888888-8888-4888-8888-888888888888';
const OBS_4_ID = '99999999-9999-4999-8999-999999999999';
const SCORE_1_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const SCORE_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SYSTEM_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SUITE_RUN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const TARGET_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function makeUser(kind: 'owner' | 'reader' | 'noread' | 'magic-anon' | 'magic-scoped'): UserInfo {
    const u = new UserInfo();
    u.ID = USER_ID;
    u.Email = 'user@example.com';
    u.Type = kind === 'owner' ? 'Owner' : 'User';
    if (kind === 'magic-anon') {
        u.IsMagicLinkAnonymous = true;
    }
    if (kind === 'magic-scoped') {
        u.MagicLinkScope = { ResourceID: SPLIT_TEST_ID };
    }
    return u;
}

function makeSystemUser(): UserInfo {
    const u = new UserInfo();
    u.ID = SYSTEM_USER_ID;
    u.Email = 'system@internal';
    u.Type = 'User';
    return u;
}

interface FakeScoreRow {
    ID: string;
    ObservationID: string;
    SplitTestGoalID: string;
    ScorerHash: string;
    Status: string;
    ClaimToken: string | null;
    ClaimedAt: Date | null;
    Passed: boolean | null;
    Score: number | null;
    RawValue: number | null;
    RubricEvaluationID: string | null;
    JudgePromptRunID: string | null;
    JudgeCostUSD: number | null;
    AttemptCount: number;
    ScoredAt: Date | null;
    Details: string | null;
    ErrorCode: string | null;
    ConfigurationObject: Record<string, unknown> | null;
}

describe('AIExperimentScoringService (ClaimToken fencing & managed-goal protection)', () => {
    let scoreStore: Map<string, FakeScoreRow>;
    let savedSnapshots: Array<Record<string, unknown>>;
    let authorityOps: Array<{ entity: string; op: string | undefined }>;
    let runViewSpy: ReturnType<typeof vi.spyOn>;
    let sysUserSpy: ReturnType<typeof vi.spyOn>;

    const aiGoalConfig = JSON.stringify({
        schemaVersion: 1,
        managedBy: 'AIExperimentScoring',
        oracleScoring: { oracleType: 'Latency', passThreshold: 1000, direction: 'LowerIsBetter' },
    });
    const humanGoalConfig = JSON.stringify({
        schemaVersion: 1,
        Custom: { Owner: 'HumanTeam' },
    });

    const obsStore = new Map<string, Record<string, unknown>>([
        [
            OBS_1_ID,
            {
                ID: OBS_1_ID,
                SplitTestID: SPLIT_TEST_ID,
                SplitTestVariantID: VARIANT_A_ID,
                Status: 'Completed',
                DurationMS: 420,
                CostUSD: 0.012,
                ExposedAt: new Date(),
                SamplingDisposition: 'Full Cohort',
            },
        ],
    ]);

    const goalStore = new Map<string, Record<string, unknown>>([
        [AI_GOAL_ID, { ID: AI_GOAL_ID, Name: 'AI Latency', Direction: 'Minimize', GoalRole: 'Primary', Configuration: aiGoalConfig }],
        [HUMAN_GOAL_ID, { ID: HUMAN_GOAL_ID, Name: 'Human Conversion', Direction: 'Maximize', GoalRole: 'Secondary', Configuration: humanGoalConfig }],
    ]);

    let nextScoreSeq = 1;

    function createProvider(options?: { raceClaimWinnerToken?: string }): IMetadataProvider {
        let claimReadCount = 0;
        const provider = {
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Split Test Run Scores') {
                    const filter = params.ExtraFilter ?? '';
                    const rows = [...scoreStore.values()].filter((r) => {
                        if (filter.includes(`ID='${r.ID}'`)) return true;
                        if (filter.includes(`ObservationID='${r.ObservationID}'`) && filter.includes(`SplitTestGoalID='${r.SplitTestGoalID}'`)) {
                            return true;
                        }
                        if (filter.includes('ObservationID IN (')) return filter.toLowerCase().includes(r.ObservationID.toLowerCase());
                        return false;
                    });
                    return { Success: true, Results: rows };
                }
                if (params.EntityName === 'MJ: Split Tests') {
                    return { Success: true, Results: [{ ID: SPLIT_TEST_ID, ConfidenceThreshold: 0.95 }] };
                }
                if (params.EntityName === 'MJ: Split Test Variants') {
                    return {
                        Success: true,
                        Results: [
                            { ID: VARIANT_A_ID, VariantKey: 'control', Name: 'Control', IsControl: true, IsHoldout: false, TrafficWeight: 90 },
                            { ID: VARIANT_B_ID, VariantKey: 'challenger', Name: 'Challenger', IsControl: false, IsHoldout: false, TrafficWeight: 10 },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Split Test Goals') {
                    return { Success: true, Results: [...goalStore.values()] };
                }
                if (params.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: true, Results: [...obsStore.values()] };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (paramsList: RunViewParams[]) => {
                const results = [];
                for (const p of paramsList) {
                    results.push(await (provider.RunView as (x: RunViewParams) => Promise<unknown>)(p));
                }
                return results;
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Split Test Goals') {
                    let loaded: Record<string, unknown> | null = null;
                    return {
                        Load: async (id: string) => {
                            loaded = goalStore.get(id) ?? null;
                            return Boolean(loaded);
                        },
                        get ID() { return String(loaded?.ID ?? ''); },
                        get Configuration() { return (loaded?.Configuration as string | null) ?? null; },
                    };
                }
                if (entityName === 'MJ: Split Test Run Observations') {
                    let loaded: Record<string, unknown> | null = null;
                    return {
                        Load: async (id: string) => {
                            loaded = obsStore.get(id) ?? null;
                            return Boolean(loaded);
                        },
                        get ID() { return String(loaded?.ID ?? ''); },
                        get SplitTestID() { return String(loaded?.SplitTestID ?? ''); },
                        get Status() { return String(loaded?.Status ?? ''); },
                        get DurationMS() { return (loaded?.DurationMS as number | null) ?? null; },
                        get CostUSD() { return (loaded?.CostUSD as number | null) ?? null; },
                    };
                }
                if (entityName === 'MJ: Split Test Run Scores') {
                    const draft: FakeScoreRow = {
                        ID: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa0${nextScoreSeq++}`,
                        ObservationID: '',
                        SplitTestGoalID: '',
                        ScorerHash: '',
                        Status: 'Pending',
                        ClaimToken: null,
                        ClaimedAt: null,
                        Passed: null,
                        Score: null,
                        RawValue: null,
                        RubricEvaluationID: null,
                        JudgePromptRunID: null,
                        JudgeCostUSD: null,
                        AttemptCount: 0,
                        ScoredAt: null,
                        Details: null,
                        ErrorCode: null,
                        ConfigurationObject: null,
                    };
                    let target: FakeScoreRow = draft;
                    return {
                        NewRecord: () => undefined,
                        Load: async (id: string) => {
                            const found = scoreStore.get(id);
                            if (!found) return false;
                            claimReadCount += 1;
                            if (options?.raceClaimWinnerToken && claimReadCount === 2) {
                                found.ClaimToken = options.raceClaimWinnerToken;
                            }
                            target = { ...found };
                            return true;
                        },
                        get ID() { return target.ID; },
                        get ObservationID() { return target.ObservationID; },
                        set ObservationID(v: string) { target.ObservationID = v; },
                        get SplitTestGoalID() { return target.SplitTestGoalID; },
                        set SplitTestGoalID(v: string) { target.SplitTestGoalID = v; },
                        get ScorerHash() { return target.ScorerHash; },
                        set ScorerHash(v: string) { target.ScorerHash = v; },
                        get Status() { return target.Status; },
                        set Status(v: string) { target.Status = v; },
                        get ClaimToken() { return target.ClaimToken; },
                        set ClaimToken(v: string | null) { target.ClaimToken = v; },
                        get ClaimedAt() { return target.ClaimedAt; },
                        set ClaimedAt(v: Date | null) { target.ClaimedAt = v; },
                        get Passed() { return target.Passed; },
                        set Passed(v: boolean | null) { target.Passed = v; },
                        get Score() { return target.Score; },
                        set Score(v: number | null) { target.Score = v; },
                        get RawValue() { return target.RawValue; },
                        set RawValue(v: number | null) { target.RawValue = v; },
                        get RubricEvaluationID() { return target.RubricEvaluationID; },
                        set RubricEvaluationID(v: string | null) { target.RubricEvaluationID = v; },
                        get JudgePromptRunID() { return target.JudgePromptRunID; },
                        set JudgePromptRunID(v: string | null) { target.JudgePromptRunID = v; },
                        get JudgeCostUSD() { return target.JudgeCostUSD; },
                        set JudgeCostUSD(v: number | null) { target.JudgeCostUSD = v; },
                        get AttemptCount() { return target.AttemptCount; },
                        set AttemptCount(v: number) { target.AttemptCount = v; },
                        get ScoredAt() { return target.ScoredAt; },
                        set ScoredAt(v: Date | null) { target.ScoredAt = v; },
                        get Details() { return target.Details; },
                        set Details(v: string | null) { target.Details = v; },
                        get ErrorCode() { return target.ErrorCode; },
                        set ErrorCode(v: string | null) { target.ErrorCode = v; },
                        get ConfigurationObject() { return target.ConfigurationObject; },
                        set ConfigurationObject(v: Record<string, unknown> | null) { target.ConfigurationObject = v; },
                        Save: async () => {
                            const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                                [
                                    AI_EXPERIMENT_ENQUEUE_SCORE_OP,
                                    AI_EXPERIMENT_CLAIM_SCORE_OP,
                                    AI_EXPERIMENT_RECORD_SCORE_OP,
                                    AI_EXPERIMENT_RECONCILE_SCORE_OP,
                                ],
                                'MJ: Split Test Run Scores',
                            );
                            authorityOps.push({ entity: 'MJ: Split Test Run Scores', op: frame?.operationKey });
                            if (!frame) return false;
                            scoreStore.set(target.ID, { ...target });
                            return true;
                        },
                    };
                }
                if (entityName === 'MJ: Split Test Snapshots') {
                    const row: Record<string, unknown> = {};
                    return {
                        NewRecord: () => undefined,
                        set SplitTestID(v: string) { row.SplitTestID = v; },
                        set SplitTestVariantID(v: string) { row.SplitTestVariantID = v; },
                        set SplitTestGoalID(v: string) { row.SplitTestGoalID = v; },
                        set AssignedCount(v: number) { row.AssignedCount = v; },
                        set ExposedCount(v: number) { row.ExposedCount = v; },
                        set EvaluatedDenominator(v: number | null) { row.EvaluatedDenominator = v; },
                        set ConversionsCount(v: number) { row.ConversionsCount = v; },
                        set ValueSum(v: number) { row.ValueSum = v; },
                        set ConversionRate(v: number) { row.ConversionRate = v; },
                        set BayesianProbBeatBest(v: number | null) { row.BayesianProbBeatBest = v; },
                        set FrequentistPValue(v: number | null) { row.FrequentistPValue = v; },
                        set CredibleIntervalLow(v: number | null) { row.CredibleIntervalLow = v; },
                        set CredibleIntervalHigh(v: number | null) { row.CredibleIntervalHigh = v; },
                        set SnapshotAt(v: Date) { row.SnapshotAt = v; },
                        set ConfigurationObject(v: Record<string, unknown>) { row.ConfigurationObject = v; },
                        Save: async () => {
                            const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                                [AI_EXPERIMENT_RECORD_SCORE_OP],
                                'MJ: Split Test Snapshots',
                            );
                            authorityOps.push({ entity: 'MJ: Split Test Snapshots', op: frame?.operationKey });
                            if (frame?.operationKey !== AI_EXPERIMENT_RECORD_SCORE_OP) return false;
                            savedSnapshots.push({ ...row });
                            return true;
                        },
                    };
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;
        return provider;
    }

    beforeEach(() => {
        scoreStore = new Map();
        savedSnapshots = [];
        authorityOps = [];
        nextScoreSeq = 1;
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
        AIExperimentScoringService.Instance.SetEvaluator(null);
        LoadAIExperimentScoring();
        sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(makeSystemUser());
        runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, params: RunViewParams) {
            const p = createProvider() as unknown as { RunView: (x: RunViewParams) => Promise<unknown> };
            return (await p.RunView(params)) as never;
        });
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
            const p = createProvider() as unknown as { RunViews: (x: RunViewParams[]) => Promise<unknown[]> };
            return (await p.RunViews(paramsList)) as never;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        AIExperimentScoringService.Instance.SetEvaluator(null);
    });

    it('refuses to enqueue or score human-managed goals (zero-overwrite protection)', async () => {
        const provider = createProvider();
        const res = await AIExperimentScoringService.Instance.EnqueueScore(
            provider,
            makeUser('owner'),
            OBS_1_ID,
            HUMAN_GOAL_ID,
        );
        expect(res.Enqueued).toBe(false);
        expect(res.Reason).toBe('NotManagedGoal');
        expect(scoreStore.size).toBe(0);
    });

    it('enqueues, claims with ClaimToken, fences stale workers, and records under RunWithAuthority', async () => {
        const provider = createProvider();
        const user = makeUser('owner');

        const enq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
        expect(enq.Enqueued).toBe(true);
        const scoreId = enq.ScoreID!;

        // Duplicate enqueue is idempotent
        const enq2 = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
        expect(enq2.Enqueued).toBe(false);
        expect(enq2.Reason).toBe('AlreadyExists');
        expect(UUIDsEqual(enq2.ScoreID, scoreId)).toBe(true);

        // Worker 1 claims with ClaimToken
        const claim1 = await AIExperimentScoringService.Instance.ClaimScore(provider, user, scoreId);
        expect(claim1.Claimed).toBe(true);
        expect(claim1.ClaimToken).toBeTruthy();

        // Worker 2 cannot double-claim while lease is active
        const claim2 = await AIExperimentScoringService.Instance.ClaimScore(provider, user, scoreId);
        expect(claim2.Claimed).toBe(false);
        expect(claim2.Reason).toBe('LeaseActive');

        // Stale/wrong ClaimToken cannot overwrite
        const badWrite = await AIExperimentScoringService.Instance.RecordScore(
            provider,
            user,
            scoreId,
            '00000000-0000-4000-8000-000000000099',
            { Status: 'Scored', Passed: false, Score: 0.1, RawValue: 9999 },
        );
        expect(badWrite.Recorded).toBe(false);
        expect(badWrite.Reason).toBe('ClaimTokenMismatch');

        // Valid ClaimToken succeeds and clears ClaimToken
        const goodWrite = await AIExperimentScoringService.Instance.RecordScore(
            provider,
            user,
            scoreId,
            claim1.ClaimToken!,
            { Status: 'Scored', Passed: true, Score: 0.986, RawValue: 420 },
        );
        expect(goodWrite.Recorded).toBe(true);
        expect(goodWrite.Status).toBe('Scored');
        expect(scoreStore.get(scoreId)?.ClaimToken).toBeNull();

        // Exact B/S-1 operation keys were used
        expect(authorityOps.map((a) => a.op)).toContain(AI_EXPERIMENT_ENQUEUE_SCORE_OP);
        expect(authorityOps.map((a) => a.op)).toContain(AI_EXPERIMENT_CLAIM_SCORE_OP);
        expect(authorityOps.map((a) => a.op)).toContain(AI_EXPERIMENT_RECORD_SCORE_OP);

        // RefreshCanarySnapshots updates only AI-managed goals and skips human-managed goals
        const refresh = await AIExperimentScoringService.Instance.RefreshCanarySnapshots(provider, user, SPLIT_TEST_ID);
        expect(refresh.ManagedGoalsUpdated).toBe(1);
        expect(refresh.SkippedHumanGoals).toBe(1);
        expect(refresh.SnapshotsWritten).toBe(2); // 2 variants × 1 AI-managed goal
        expect(savedSnapshots.every((s) => s.SplitTestGoalID === AI_GOAL_ID)).toBe(true);
        expect(savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_A_ID)?.EvaluatedDenominator).toBe(1);
        expect(savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_B_ID)?.EvaluatedDenominator).toBe(0);
    });

    it('detects claim race when another worker overwrites ClaimToken before post-save verification', async () => {
        const provider = createProvider();
        const user = makeUser('owner');
        const enq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
        const racedProvider = createProvider({ raceClaimWinnerToken: '99999999-9999-4999-8999-999999999999' });
        const raced = await AIExperimentScoringService.Instance.ClaimScore(racedProvider, user, enq.ScoreID!);
        expect(raced.Claimed).toBe(false);
        expect(raced.Reason).toBe('AlreadyClaimed');
    });

    it('reconciles expired leases back to Pending and marks exhausted leases Unavailable', async () => {
        const provider = createProvider();
        const user = makeUser('owner');
        const past = new Date(Date.now() - 10 * 60 * 1000);
        const enq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
        await AIExperimentScoringService.Instance.ClaimScore(provider, user, enq.ScoreID!, { Now: past });

        const reconciled = await AIExperimentScoringService.Instance.ReconcileScore(provider, user, enq.ScoreID!, {
            MaxAttempts: 3,
        });
        expect(reconciled.Reconciled).toBe(true);
        expect(reconciled.NewStatus).toBe('Pending');
        expect(authorityOps.map((a) => a.op)).toContain(AI_EXPERIMENT_RECONCILE_SCORE_OP);

        // Exhaust max attempts
        const stored = scoreStore.get(enq.ScoreID!)!;
        stored.Status = 'Running';
        stored.ClaimedAt = past;
        stored.AttemptCount = 3;
        const exhausted = await AIExperimentScoringService.Instance.ReconcileScore(provider, user, enq.ScoreID!, {
            MaxAttempts: 3,
        });
        expect(exhausted.Reconciled).toBe(true);
        expect(exhausted.NewStatus).toBe('Unavailable');
    });

    it('evaluates Cost and Latency deterministically and registers WorkQueue handler', () => {
        const obs = { CostUSD: 0.25, DurationMS: 500, Status: 'Completed' } as never;
        const latencyEval = EvaluateDeterministicGoal(obs, {
            schemaVersion: 1,
            oracleScoring: { oracleType: 'Latency', passThreshold: 1000, direction: 'LowerIsBetter' },
        });
        expect(latencyEval.Status).toBe('Scored');
        expect(latencyEval.Passed).toBe(true);

        const costEval = EvaluateDeterministicGoal(obs, {
            schemaVersion: 1,
            oracleScoring: { oracleType: 'Cost', passThreshold: 0.1, direction: 'LowerIsBetter' },
        });
        expect(costEval.Status).toBe('Scored');
        expect(costEval.Passed).toBe(false);

        expect(AIExperimentScoringWorkHandler).toBeDefined();
        expect(AI_EXPERIMENT_SCORE_TOPIC).toBe('ai.experiment.score');
    });

    it('suppresses unused spy lint warning cleanly', () => {
        expect(runViewSpy).toBeDefined();
        expect(sysUserSpy).toBeDefined();
    });
});

describe('Testing.GetCanaryReport (100% write-free, fail-closed)', () => {
    beforeEach(() => {
        LoadGetCanaryReportOperation();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function createReadOnlyProvider(canReadSplitTests: boolean): IMetadataProvider {
        const saveMock = vi.fn(() => {
            throw new Error('GetCanaryReport MUST NEVER call Save()');
        });
        return {
            EntityByName: (name: string) =>
                name === 'MJ: Split Tests'
                    ? { GetUserPermisions: () => ({ CanRead: canReadSplitTests }) }
                    : undefined,
            GetEntityObject: vi.fn(async () => ({ Save: saveMock })),
            RunView: vi.fn(),
        } as unknown as IMetadataProvider;
    }

    it('declares DisallowMagicLinkScope=true, empty AuthorizedWriteEntities, and registers on BaseRemotableOperation', () => {
        const op = new TestingGetCanaryReportOperation();
        expect(op.OperationKey).toBe(TESTING_GET_CANARY_REPORT_KEY);
        expect(op.RequiredScope).toBe(TESTING_CANARY_READ_SCOPE);
        expect(op.DisallowMagicLinkScope).toBe(true);
        expect(op.AuthorizedWriteEntities).toEqual([]);
        expect(op.GetScopeResourceIds({ SplitTestID: '' })).toEqual([]);
        expect(op.GetScopeResourceIds({ SplitTestID: 'not-a-uuid' })).toEqual([]);
        expect(op.GetScopeResourceIds({ SplitTestID: SPLIT_TEST_ID })).toEqual([SPLIT_TEST_ID]);
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, TESTING_GET_CANARY_REPORT_KEY)).toBeTruthy();
    });

    it('fails closed for magic-link callers and users without CanRead on MJ: Split Tests', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(false);

        const magicAnon = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: makeUser('magic-anon'), emitProgress: () => undefined },
        );
        expect(magicAnon.Success).toBe(false);
        expect(magicAnon.ResultCode).toBe('FORBIDDEN');

        const magicScoped = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: makeUser('magic-scoped'), emitProgress: () => undefined },
        );
        expect(magicScoped.Success).toBe(false);
        expect(magicScoped.ResultCode).toBe('FORBIDDEN');

        const noRead = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: makeUser('noread'), emitProgress: () => undefined },
        );
        expect(noRead.Success).toBe(false);
        expect(noRead.ResultCode).toBe('FORBIDDEN');
    });

    it('returns EvaluatedDenominator vs Full Cohort comparisons, SRM, WorkQueue lag, and losing runs with zero DB writes', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');

        const observations = [
            { ID: OBS_1_ID, SplitTestVariantID: VARIANT_A_ID, AgentRunID: null, PromptRunID: OBS_1_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 400, CostUSD: 0.01, ErrorCode: null, Configuration: null },
            { ID: OBS_2_ID, SplitTestVariantID: VARIANT_A_ID, AgentRunID: null, PromptRunID: OBS_2_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 500, CostUSD: 0.02, ErrorCode: null, Configuration: null },
            { ID: OBS_3_ID, SplitTestVariantID: VARIANT_B_ID, AgentRunID: null, PromptRunID: OBS_3_ID, SamplingDisposition: 'Full Cohort', Status: 'Failed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 1200, CostUSD: 0.03, ErrorCode: 'TIMEOUT', Configuration: null },
            { ID: OBS_4_ID, SplitTestVariantID: VARIANT_B_ID, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Excluded', Status: 'Cancelled', ExposedAt: null, CompletedAt: null, DurationMS: null, CostUSD: null, ErrorCode: null, Configuration: JSON.stringify({ schemaVersion: 1, routing: { entryPoint: 'AIPromptRunner', rootRunId: OBS_4_ID, originExcludedReason: 'SharedConversationExcluded' } }) },
        ];
        const scores = [
            { ID: SCORE_1_ID, ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, Status: 'Scored', Passed: true, Score: 0.95 },
            { ID: SCORE_2_ID, ObservationID: OBS_3_ID, SplitTestGoalID: AI_GOAL_ID, Status: 'Scored', Passed: false, Score: 0.2 },
        ];

        const usersPassed: Array<UserInfo | undefined> = [];
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[], contextUser?: UserInfo) {
            usersPassed.push(contextUser);
            return paramsList.map((p) => {
                if (p.EntityName === 'MJ: Split Tests') {
                    return {
                        Success: true,
                        Results: [{
                            ID: SPLIT_TEST_ID,
                            Name: 'Prompt Canary',
                            Slug: 'prompt-canary',
                            Status: 'Running',
                            KillReason: null,
                            StartedAt: new Date('2026-12-20T00:00:00Z'),
                            EndedAt: null,
                            ConfidenceThreshold: 0.95,
                            MinSampleSizePerVariant: 100,
                            Configuration: JSON.stringify({
                                schemaVersion: 1,
                                aiExperiment: {
                                    targetType: 'Prompt',
                                    targetId: TARGET_ID,
                                    eligibilitySuiteRunId: SUITE_RUN_ID,
                                    sampleRatePct: 100,
                                    stickinessScope: 'User',
                                    excludeSharedConversations: true,
                                    authoritativeKillCheck: true,
                                },
                            }),
                        }],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Variants') {
                    return {
                        Success: true,
                        Results: [
                            { ID: VARIANT_A_ID, VariantKey: 'control', Name: 'Control', IsControl: true, IsHoldout: false, TrafficWeight: 50 },
                            { ID: VARIANT_B_ID, VariantKey: 'challenger', Name: 'Challenger', IsControl: false, IsHoldout: false, TrafficWeight: 50 },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Goals') {
                    return {
                        Success: true,
                        Results: [{
                            ID: AI_GOAL_ID,
                            Name: 'Latency Gate',
                            GoalRole: 'Primary',
                            Direction: 'Maximize',
                            Configuration: JSON.stringify({ schemaVersion: 1, managedBy: 'AIExperimentScoring' }),
                        }],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: true, Results: observations };
                }
                return { Success: true, Results: [] };
            }) as never;
        });

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, _p: RunViewParams, contextUser?: UserInfo) {
            usersPassed.push(contextUser);
            return { Success: true, Results: scores } as never;
        });

        const res = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID, DenominatorPolicy: 'Evaluated Only' },
            { provider, user: caller, emitProgress: () => undefined },
        );

        expect(res.Success).toBe(true);
        expect(provider.GetEntityObject).not.toHaveBeenCalled();
        expect(usersPassed.every((u) => UUIDsEqual(u?.ID, caller.ID))).toBe(true);
        expect(res.Output?.ExcludedSharedConversationCount).toBe(1);
        expect(res.Output?.WorkQueueLag.ScoredCount).toBe(2);
        expect(res.Output?.LosingRuns.length).toBe(1);
        expect(res.Output?.LosingRuns[0].ObservationID).toBe(OBS_3_ID);
        expect(res.Output?.Goals[0].EvaluatedStats[0].EvaluatedDenominator).toBe(1);
        expect(res.Output?.Goals[0].EvaluatedStats[0].ConversionRate).toBe(1); // 1/1 evaluated
        expect(res.Output?.Goals[0].FullCohortStats[0].ConversionRate).toBe(0.5); // 1/2 exposed
    });
});
