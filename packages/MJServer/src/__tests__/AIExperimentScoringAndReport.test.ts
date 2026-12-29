import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseRemotableOperation,
    DatabaseProviderBase,
    RunView,
    ServerOperationScopeManager,
    StackServerOperationScopeTracker,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
} from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    AI_EXPERIMENT_CLAIM_SCORE_OP,
    AI_EXPERIMENT_ENQUEUE_SCORE_OP,
    AI_EXPERIMENT_RECORD_SCORE_OP,
    AI_EXPERIMENT_RECONCILE_SCORE_OP,
    AI_EXPERIMENT_SCORE_TOPIC,
    AIExperimentScoringService,
    AIExperimentScoringWorkHandler,
    ComputeScorerHash,
    EvaluateDeterministicGoal,
    LoadAIExperimentScoring,
    type AIExperimentQueueMessagePayload,
    type AIExperimentScoreMessagePayload,
    type AIExperimentSnapshotRefreshMessagePayload,
} from '../services/AIExperimentScoringService.js';
import {
    LoadGetCanaryReportOperation,
    TESTING_CANARY_READ_SCOPE,
    TESTING_GET_CANARY_REPORT_KEY,
    TestingGetCanaryReportOperation,
} from '../operations/GetCanaryReportOperation.js';
import { ServerAIExperimentInterceptor } from '../experiments/AIExperimentInterceptor.js';
import {
    AI_EXPERIMENT_COMPLETE_OBSERVATION_OP,
    AI_EXPERIMENT_RECORD_OBSERVATION_OP,
} from '@memberjunction/ai-core-plus';

const SPLIT_TEST_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SPLIT_TEST_ID = '11111111-1111-4111-8111-222222222222';
const VARIANT_A_ID = '22222222-2222-4222-8222-222222222222';
const VARIANT_B_ID = '33333333-3333-4333-8333-333333333333';
const AI_GOAL_ID = '44444444-4444-4444-8444-444444444444';
const HUMAN_GOAL_ID = '55555555-5555-4555-8555-555555555555';
const ASSIGN_1_ID = 'abababab-abab-4bab-8bab-000000000001';
const ASSIGN_2_ID = 'abababab-abab-4bab-8bab-000000000002';
const ASSIGN_3_ID = 'abababab-abab-4bab-8bab-000000000003';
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

function makeWorkContext(attempt = 1, maxAttempts = 5) {
    return {
        SubscriptionName: 'ai.experiment.score-worker',
        DeliveryID: '00000000-0000-4000-8000-00000000d001',
        Attempt: attempt,
        MaxAttempts: maxAttempts,
        IsReplay: false,
        Signal: new AbortController().signal,
        Heartbeat: vi.fn(async () => true),
        Log: { Info: vi.fn(), Warn: vi.fn(), Error: vi.fn() },
    };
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

describe('AIExperimentScoringService (ClaimToken fencing, queue pipeline, stats & validation)', () => {
    let scoreStore: Map<string, FakeScoreRow>;
    let obsStore: Map<string, Record<string, unknown>>;
    let goalStore: Map<string, Record<string, unknown>>;
    let savedSnapshots: Array<Record<string, unknown>>;
    let authorityOps: Array<{ entity: string; op: string | undefined }>;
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

    let nextScoreSeq = 1;

    function createProvider(options?: {
        raceClaimWinnerToken?: string;
        failEntityQuery?: string;
        withAtomicSql?: boolean;
        platformKey?: 'sqlserver' | 'postgresql';
        allowDirectSqlUpdate?: boolean;
        onBeforeExecuteSql?: (sql: string, params: unknown[]) => void;
        onBeforeScoreSave?: (row: FakeScoreRow) => Promise<void>;
    }): IMetadataProvider {
        let claimReadCount = 0;
        const platformKey = options?.platformKey ?? 'sqlserver';
        const allowDirectSql = options?.allowDirectSqlUpdate ?? true;
        const provider = {
            PlatformKey: platformKey,
            MJCoreSchemaName: '__mj',
            EntityByName: (name: string) =>
                name === 'MJ: Split Test Run Scores'
                    ? { AllowDirectSQLUpdate: allowDirectSql }
                    : undefined,
            BuildParameterPlaceholder:
                platformKey === 'postgresql'
                    ? DatabaseProviderBase.prototype.BuildParameterPlaceholder
                    : SQLServerDataProvider.prototype.BuildParameterPlaceholder,
            RunView: vi.fn(async (params: RunViewParams) => {
                if (options?.failEntityQuery && params.EntityName === options.failEntityQuery) {
                    return { Success: false, ErrorMessage: `Simulated failure on ${params.EntityName}` };
                }
                if (params.EntityName === 'MJ: Split Test Run Scores') {
                    const filter = params.ExtraFilter ?? '';
                    const rows = [...scoreStore.values()].filter((r) => {
                        if (filter.includes(`ID='${r.ID}'`)) return true;
                        if (filter.includes(`Status='Pending'`)) return r.Status === 'Pending';
                        if (filter.includes(`Status='Running'`)) return r.Status === 'Running';
                        if (
                            filter.includes(`ObservationID='${r.ObservationID}'`) &&
                            filter.includes(`SplitTestGoalID='${r.SplitTestGoalID}'`)
                        ) {
                            return true;
                        }
                        if (filter.includes('SplitTestGoalID IN (')) {
                            return filter.toLowerCase().includes(r.SplitTestGoalID.toLowerCase());
                        }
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
                            { ID: VARIANT_A_ID, VariantKey: 'control', Name: 'Control', IsControl: true, IsHoldout: false, TrafficWeight: 50 },
                            { ID: VARIANT_B_ID, VariantKey: 'challenger', Name: 'Challenger', IsControl: false, IsHoldout: false, TrafficWeight: 50 },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Split Test Goals') {
                    return { Success: true, Results: [...goalStore.values()] };
                }
                if (params.EntityName === 'MJ: Split Test Run Observations') {
                    return {
                        Success: true,
                        Results: [...obsStore.values()].filter((o) => o.SamplingDisposition !== 'Excluded'),
                    };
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
                        get SplitTestID() { return String(loaded?.SplitTestID ?? SPLIT_TEST_ID); },
                        get Configuration() { return (loaded?.Configuration as string | null) ?? null; },
                    };
                }
                if (entityName === 'MJ: Split Test Run Observations') {
                    let target: Record<string, unknown> | null = null;
                    return {
                        Load: async (id: string) => {
                            const found = obsStore.get(id);
                            target = found ? { ...found } : null;
                            return Boolean(target);
                        },
                        get ID() { return String(target?.ID ?? ''); },
                        get SplitTestID() { return String(target?.SplitTestID ?? ''); },
                        get Status() { return String(target?.Status ?? ''); },
                        set Status(v: string) { if (target) target.Status = v; },
                        get SamplingDisposition() { return String(target?.SamplingDisposition ?? 'Full Cohort'); },
                        get CompletedAt() { return target?.CompletedAt ?? null; },
                        set CompletedAt(v: unknown) { if (target) target.CompletedAt = v; },
                        get DurationMS() { return (target?.DurationMS as number | null) ?? null; },
                        set DurationMS(v: number | null) { if (target) target.DurationMS = v; },
                        get CostUSD() { return (target?.CostUSD as number | null) ?? null; },
                        set CostUSD(v: number | null) { if (target) target.CostUSD = v; },
                        get ErrorCode() { return (target?.ErrorCode as string | null) ?? null; },
                        set ErrorCode(v: string | null) { if (target) target.ErrorCode = v; },
                        get ConfigurationObject() { return (target?.ConfigurationObject as Record<string, unknown> | null) ?? null; },
                        Save: async () => {
                            const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
                                [AI_EXPERIMENT_RECORD_OBSERVATION_OP, AI_EXPERIMENT_COMPLETE_OBSERVATION_OP],
                                'MJ: Split Test Run Observations',
                            );
                            if (!frame || !target) return false;
                            obsStore.set(String(target.ID), { ...target });
                            return true;
                        },
                    };
                }
                if (entityName === 'MJ: Split Test Run Scores') {
                    const draft: FakeScoreRow = {
                        ID: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${String(nextScoreSeq++).padStart(2, '0')}`,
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
                            if (options?.onBeforeScoreSave) {
                                await options.onBeforeScoreSave(target);
                            }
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

        if (options?.withAtomicSql) {
            (provider as unknown as { ExecuteSQL: (sql: string, params: unknown[]) => Promise<unknown[]> }).ExecuteSQL =
                vi.fn(async (sql: string, params: unknown[]) => {
                    options.onBeforeExecuteSql?.(sql, params);
                    // Assert 0-based placeholder numbering matches params array length on BOTH dialects (PR-1).
                    const isPg = platformKey === 'postgresql';
                    const matches = [...sql.matchAll(isPg ? /\$(\d+)/g : /@p(\d+)/g)].map((m) => Number(m[1]));
                    const uniqueSorted = [...new Set(matches)].sort((a, b) => a - b);
                    const expected = isPg
                        ? params.map((_, idx) => idx + 1)
                        : params.map((_, idx) => idx);
                    expect(uniqueSorted).toEqual(expected);
                    // Assert SQL Server always uses OUTPUT ... INTO @table because of trgUpdateSplitTestRunScore (PR-2).
                    if (!isPg && sql.includes('OUTPUT INSERTED.')) {
                        expect(sql).toMatch(/OUTPUT INSERTED\..+INTO @Updated/);
                    }

                    if (sql.includes("SET [Status] = 'Running'") || sql.includes('SET "Status" = \'Running\'')) {
                        const [claimToken, claimedAtIso, _cfg, id, expiredIso, maxAttempts] = params as [string, string, string, string, string, number];
                        const row = scoreStore.get(id);
                        if (!row) return [];
                        if (row.AttemptCount >= maxAttempts) return [];
                        const expiredBefore = new Date(expiredIso).getTime();
                        const claimedMs = row.ClaimedAt ? new Date(row.ClaimedAt).getTime() : 0;
                        const canClaim =
                            row.Status === 'Pending' ||
                            row.Status === 'Failed' ||
                            row.Status === 'Unavailable' ||
                            (row.Status === 'Running' && (!row.ClaimedAt || claimedMs <= expiredBefore));
                        if (!canClaim) return [];
                        row.Status = 'Running';
                        row.ClaimToken = claimToken;
                        row.ClaimedAt = new Date(claimedAtIso);
                        row.AttemptCount += 1;
                        return [{ ID: row.ID, AttemptCount: row.AttemptCount }];
                    }
                    if (sql.includes('MAX_ATTEMPTS_EXCEEDED')) {
                        const [maxAttempts, details, id, claimToken] = params as [number, string | null, string, string];
                        const row = scoreStore.get(id);
                        if (!row || row.Status !== 'Running' || !UUIDsEqual(row.ClaimToken, claimToken)) return [];
                        const exhausted = row.AttemptCount >= maxAttempts;
                        row.Status = exhausted ? 'Unavailable' : 'Pending';
                        row.ClaimToken = null;
                        row.ClaimedAt = null;
                        row.ErrorCode = exhausted ? 'MAX_ATTEMPTS_EXCEEDED' : 'RETRY_RELEASED';
                        row.Details = details;
                        return [{ ID: row.ID }];
                    }
                    if (sql.includes('SET [ClaimedAt] =') || sql.includes('SET "ClaimedAt" =')) {
                        const [claimedAtIso, id, claimToken] = params as [string, string, string];
                        const row = scoreStore.get(id);
                        if (!row || row.Status !== 'Running' || !UUIDsEqual(row.ClaimToken, claimToken)) return [];
                        row.ClaimedAt = new Date(claimedAtIso);
                        return [{ ID: row.ID }];
                    }
                    if (sql.includes("'SCORER_HASH_CHANGED'")) {
                        const [newHash, _cfg, id, oldHash] = params as [string, string, string, string?];
                        const row = scoreStore.get(id);
                        if (!row || row.Status === 'Running') return [];
                        if (oldHash !== undefined && row.ScorerHash !== oldHash) return [];
                        row.ScorerHash = newHash;
                        row.Status = 'Pending';
                        row.ClaimToken = null;
                        row.ClaimedAt = null;
                        row.Passed = null;
                        row.Score = null;
                        row.RawValue = null;
                        row.ScoredAt = null;
                        row.ErrorCode = 'SCORER_HASH_CHANGED';
                        row.AttemptCount = 0;
                        return [{ ID: row.ID }];
                    }
                    if (sql.includes('[ScoredAt]') || sql.includes('"ScoredAt"')) {
                        const [status, passed, score, rawValue, , , , details, errorCode, scoredAtIso, , scorerHash, id, claimToken] =
                            params as [string, boolean | null, number | null, number | null, unknown, unknown, unknown, string | null, string | null, string, string, string, string, string];
                        const row = scoreStore.get(id);
                        if (!row || row.Status !== 'Running' || !UUIDsEqual(row.ClaimToken, claimToken)) return [];
                        row.Status = status;
                        row.Passed = passed;
                        row.Score = score;
                        row.RawValue = rawValue;
                        row.Details = details;
                        row.ErrorCode = errorCode;
                        row.ScoredAt = new Date(scoredAtIso);
                        row.ScorerHash = scorerHash;
                        row.ClaimToken = null;
                        return [{ ID: row.ID }];
                    }
                    // Atomic terminal transition CAS (PR-3).
                    if (sql.includes('ClaimedAt') && sql.includes('ErrorCode') && !sql.includes('Configuration')) {
                        const [newStatus, errorCode, id, expectedClaimToken] = params as [string, string, string, string?];
                        const row = scoreStore.get(id);
                        if (!row) return [];
                        if (sql.includes("'Pending', 'Failed'")) {
                            if (row.Status !== 'Pending' && row.Status !== 'Failed') return [];
                        } else if (row.Status !== 'Running' || (expectedClaimToken && !UUIDsEqual(row.ClaimToken, expectedClaimToken))) {
                            return [];
                        }
                        row.Status = newStatus;
                        row.ClaimToken = null;
                        row.ClaimedAt = null;
                        row.ErrorCode = errorCode;
                        return [{ ID: row.ID }];
                    }
                    // Atomic reconcile CAS (PR-3).
                    if (sql.includes('ClaimedAt') && sql.includes('ErrorCode')) {
                        const [newStatus, errorCode, _cfg, id, claimToken, expiredIso] = params as [string, string, string, string, string, string];
                        const row = scoreStore.get(id);
                        if (!row || row.Status !== 'Running') return [];
                        if (!UUIDsEqual(row.ClaimToken, claimToken)) return [];
                        const expiredBefore = new Date(expiredIso).getTime();
                        const claimedMs = row.ClaimedAt ? new Date(row.ClaimedAt).getTime() : 0;
                        if (row.ClaimedAt && claimedMs > expiredBefore) return [];
                        row.Status = newStatus;
                        row.ClaimToken = null;
                        row.ClaimedAt = null;
                        row.ErrorCode = errorCode;
                        return [{ ID: row.ID }];
                    }
                    return [];
                });
        }

        return provider;
    }

    beforeEach(() => {
        scoreStore = new Map();
        savedSnapshots = [];
        authorityOps = [];
        nextScoreSeq = 1;
        obsStore = new Map<string, Record<string, unknown>>([
            [
                OBS_1_ID,
                {
                    ID: OBS_1_ID,
                    SplitTestID: SPLIT_TEST_ID,
                    SplitTestVariantID: VARIANT_A_ID,
                    SplitTestAssignmentID: ASSIGN_1_ID,
                    IsPrimarySubjectObservation: true,
                    Status: 'Completed',
                    DurationMS: 420,
                    CostUSD: 0.012,
                    ExposedAt: new Date(),
                    SamplingDisposition: 'Full Cohort',
                },
            ],
        ]);
        goalStore = new Map<string, Record<string, unknown>>([
            [AI_GOAL_ID, { ID: AI_GOAL_ID, SplitTestID: SPLIT_TEST_ID, Name: 'AI Latency', Direction: 'Minimize', GoalRole: 'Primary', Configuration: aiGoalConfig }],
            [HUMAN_GOAL_ID, { ID: HUMAN_GOAL_ID, SplitTestID: SPLIT_TEST_ID, Name: 'Human Conversion', Direction: 'Maximize', GoalRole: 'Secondary', Configuration: humanGoalConfig }],
        ]);
        ServerOperationScopeManager.Instance.SetTracker(new StackServerOperationScopeTracker());
        AIExperimentScoringService.Instance.SetEvaluator(null);
        AIExperimentScoringService.Instance.SetPublisher(null);
        LoadAIExperimentScoring();
        sysUserSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(makeSystemUser());
        const bindRunView = () => {
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, params: RunViewParams) {
                const p = createProvider() as unknown as { RunView: (x: RunViewParams) => Promise<unknown> };
                return (await p.RunView(params)) as never;
            });
            vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
                const p = createProvider() as unknown as { RunViews: (x: RunViewParams[]) => Promise<unknown[]> };
                return (await p.RunViews(paramsList)) as never;
            });
        };
        bindRunView();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        AIExperimentScoringService.Instance.SetEvaluator(null);
        AIExperimentScoringService.Instance.SetPublisher(null);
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
        expect(sysUserSpy).toBeDefined();
    });

    it('validates cross-test pairs, excluded observations, and non-terminal observations on enqueue (PR-10)', async () => {
        const provider = createProvider();
        const user = makeUser('owner');

        goalStore.set(HUMAN_GOAL_ID, {
            ID: HUMAN_GOAL_ID,
            SplitTestID: OTHER_SPLIT_TEST_ID,
            Name: 'Cross-Test Goal',
            Direction: 'Maximize',
            GoalRole: 'Primary',
            Configuration: aiGoalConfig,
        });
        const cross = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, HUMAN_GOAL_ID);
        expect(cross).toEqual({ Enqueued: false, Reason: 'InvalidPair' });

        obsStore.set(OBS_2_ID, {
            ID: OBS_2_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_A_ID,
            SplitTestAssignmentID: ASSIGN_2_ID,
            IsPrimarySubjectObservation: false,
            Status: 'Completed',
            ExposedAt: null,
            SamplingDisposition: 'Excluded',
        });
        const excl = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_2_ID, AI_GOAL_ID);
        expect(excl).toEqual({ Enqueued: false, Reason: 'ObservationExcluded' });

        obsStore.set(OBS_3_ID, {
            ID: OBS_3_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_A_ID,
            SplitTestAssignmentID: ASSIGN_3_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Exposed',
            ExposedAt: new Date(),
            SamplingDisposition: 'Full Cohort',
        });
        const open = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_3_ID, AI_GOAL_ID);
        expect(open).toEqual({ Enqueued: false, Reason: 'ObservationNotTerminal' });
    });

    it('publishes on CompleteObservation, pre-enqueues Pending row, scores asynchronously, and coalesces SnapshotRefresh (PR-1, PR-6, PR-8)', async () => {
        const published: Array<{ Topic: string; Payload: AIExperimentQueueMessagePayload; PartitionKey: string; DeduplicationKey: string }> = [];
        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            published.push({
                Topic: args.Topic,
                Payload: args.Payload,
                PartitionKey: args.PartitionKey,
                DeduplicationKey: args.DeduplicationKey,
            });
            return true;
        });

        const provider = createProvider();
        const interceptor = new ServerAIExperimentInterceptor();
        await interceptor.CompleteObservation({
            SplitTestId: SPLIT_TEST_ID,
            ObservationId: OBS_1_ID,
            InvocationId: OBS_1_ID,
            Outcome: 'Completed',
            DurationMS: 420,
            CostUSD: 0.012,
            ContextUser: makeUser('owner'),
            Provider: provider,
        });

        // PR-6: Pending score row already exists right after CompleteObservation (before handler runs).
        expect(scoreStore.size).toBe(1);
        expect([...scoreStore.values()][0].Status).toBe('Pending');

        await vi.waitFor(() => expect(published).toHaveLength(1));
        const scoreMsg = published[0];
        expect(scoreMsg.Topic).toBe(AI_EXPERIMENT_SCORE_TOPIC);
        const scorePayload = scoreMsg.Payload as AIExperimentScoreMessagePayload;
        expect(scorePayload.SplitTestGoalID).toBe(AI_GOAL_ID);
        expect(scoreMsg.PartitionKey).toBe(`${OBS_1_ID.toLowerCase()}:${AI_GOAL_ID.toLowerCase()}`);

        const handler = new AIExperimentScoringWorkHandler();
        handler.BindExecutionContext({ Provider: provider, ContextUser: makeUser('owner') });
        const outcome = await handler.Handle(
            {
                MessageID: '00000000-0000-4000-8000-00000000m001',
                Topic: scoreMsg.Topic,
                Payload: scorePayload as unknown as Record<string, string | boolean>,
                PublishedAt: new Date().toISOString(),
                Attributes: {},
            },
            makeWorkContext(1, 5),
        );
        expect(outcome.Kind).toBe('Complete');
        const rows = [...scoreStore.values()];
        expect(rows).toHaveLength(1);
        expect(rows[0].Status).toBe('Scored');
        expect(rows[0].Passed).toBe(true);

        // PR-8: Scoring does NOT synchronously rebuild snapshots inline; it publishes a coalesced SnapshotRefresh item.
        expect(savedSnapshots).toHaveLength(0);
        expect(published).toHaveLength(2);
        const refreshMsg = published[1];
        const refreshPayload = refreshMsg.Payload as AIExperimentSnapshotRefreshMessagePayload;
        expect(refreshPayload.Kind).toBe('SnapshotRefresh');
        expect(refreshPayload.SplitTestID).toBe(SPLIT_TEST_ID);
        expect(refreshMsg.PartitionKey).toBe(`snapshot:${SPLIT_TEST_ID.toLowerCase()}`);
        expect(refreshMsg.DeduplicationKey).toMatch(/^ai-exp-snapshot:.+:b\d+$/);

        // Handle the SnapshotRefresh work item after its debounce bucket closes (trailing-edge PR-4).
        vi.useFakeTimers();
        try {
            const openBucketMs = (refreshPayload.Bucket! + 1) * (refreshPayload.DebounceMs ?? 30_000) - 5_000;
            vi.setSystemTime(new Date(openBucketMs));
            const earlyOutcome = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m009',
                    Topic: refreshMsg.Topic,
                    Payload: refreshPayload as unknown as Record<string, string | number>,
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(1, 5),
            );
            expect(earlyOutcome.Kind).toBe('Retry');
            expect(savedSnapshots).toHaveLength(0);

            vi.setSystemTime(new Date((refreshPayload.Bucket! + 1) * (refreshPayload.DebounceMs ?? 30_000)));
            const refreshOutcome = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m009',
                    Topic: refreshMsg.Topic,
                    Payload: refreshPayload as unknown as Record<string, string | number>,
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(2, 5),
            );
            expect(refreshOutcome.Kind).toBe('Complete');
            expect(savedSnapshots).toHaveLength(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps Pending row when publish fails and logs FailedCount (PR-6)', async () => {
        AIExperimentScoringService.Instance.SetPublisher(async () => false);
        const provider = createProvider();
        const res = await AIExperimentScoringService.Instance.PublishObservationScores(
            provider,
            makeUser('owner'),
            OBS_1_ID,
            SPLIT_TEST_ID,
        );
        expect(res.FailedCount).toBe(1);
        expect(res.PublishedCount).toBe(0);
        expect(scoreStore.size).toBe(1);
        expect([...scoreStore.values()][0].Status).toBe('Pending');
    });

    it('returns Retry with remaining lease delay on LeaseActive, releases claim on throw, and scores on retry (PR-2)', async () => {
        const provider = createProvider();
        const user = makeUser('owner');
        const handler = new AIExperimentScoringWorkHandler();
        handler.BindExecutionContext({ Provider: provider, ContextUser: user });
        const msg = {
            MessageID: '00000000-0000-4000-8000-00000000m002',
            Topic: AI_EXPERIMENT_SCORE_TOPIC,
            Payload: { ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID },
            PublishedAt: new Date().toISOString(),
            Attributes: {},
        };

        // First attempt throws inside evaluator after claiming -> claim MUST be released back to Pending
        AIExperimentScoringService.Instance.SetEvaluator({
            Evaluate: async () => {
                throw new Error('Transient evaluator timeout');
            },
        });
        const firstOutcome = await handler.Handle(msg, makeWorkContext(1, 5));
        expect(firstOutcome.Kind).toBe('Retry');
        const scoreRow = [...scoreStore.values()][0];
        expect(scoreRow.Status).toBe('Pending');
        expect(scoreRow.ClaimToken).toBeNull();

        // Simulate active lease held by another worker -> handler returns Retry with DelaySeconds >= remaining lease
        scoreRow.Status = 'Running';
        scoreRow.ClaimToken = '99999999-9999-4999-8999-999999999991';
        scoreRow.ClaimedAt = new Date(Date.now() - 60_000); // 4 minutes remaining out of 5
        const leaseOutcome = await handler.Handle(msg, makeWorkContext(2, 5));
        expect(leaseOutcome.Kind).toBe('Retry');
        if (leaseOutcome.Kind === 'Retry') {
            expect(leaseOutcome.DelaySeconds).toBeGreaterThanOrEqual(230);
        }

        // Release expired lease via reconciler & republish, then retry scores cleanly
        scoreRow.ClaimedAt = new Date(Date.now() - 10 * 60_000);
        const republished: string[] = [];
        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            if (args.Payload.Kind !== 'SnapshotRefresh') {
                republished.push(args.Payload.ObservationID);
            }
            return true;
        });
        const sweep = await AIExperimentScoringService.Instance.ReconcileStaleAndPendingScores(provider, user);
        expect(sweep.ReconciledCount).toBe(1);
        expect(scoreStore.get(scoreRow.ID)?.Status).toBe('Pending');

        AIExperimentScoringService.Instance.SetEvaluator(null);
        const retryOutcome = await handler.Handle(msg, makeWorkContext(3, 5));
        expect(retryOutcome.Kind).toBe('Complete');
        expect(scoreStore.get(scoreRow.ID)?.Status).toBe('Scored');
    });

    it('serializes interleaved two-worker claims and enforces atomic SQL CAS (PR-6)', async () => {
        const user = makeUser('owner');
        let saveCount = 0;
        const slowProvider = createProvider({
            onBeforeScoreSave: async () => {
                saveCount += 1;
                await new Promise((r) => setTimeout(r, 15));
            },
        });
        const enq = await AIExperimentScoringService.Instance.EnqueueScore(slowProvider, user, OBS_1_ID, AI_GOAL_ID);
        const scoreId = enq.ScoreID!;

        const [c1, c2] = await Promise.all([
            AIExperimentScoringService.Instance.ClaimScore(slowProvider, user, scoreId),
            AIExperimentScoringService.Instance.ClaimScore(slowProvider, user, scoreId),
        ]);
        const winners = [c1, c2].filter((c) => c.Claimed);
        expect(winners).toHaveLength(1);
        expect(saveCount).toBeGreaterThanOrEqual(1);

        // Atomic SQL CAS path refuses stale claim and stale terminal write
        const sqlProvider = createProvider({ withAtomicSql: true });
        scoreStore.get(scoreId)!.Status = 'Pending';
        scoreStore.get(scoreId)!.ClaimToken = null;
        const sqlClaim = await AIExperimentScoringService.Instance.ClaimScore(sqlProvider, user, scoreId);
        expect(sqlClaim.Claimed).toBe(true);
        const staleRecord = await AIExperimentScoringService.Instance.RecordScore(
            sqlProvider,
            user,
            scoreId,
            '00000000-0000-4000-8000-000000000099',
            { Status: 'Scored', Passed: false, Score: 0.1, RawValue: 9999 },
        );
        expect(staleRecord.Recorded).toBe(false);
        expect(staleRecord.Reason).toBe('ClaimTokenMismatch');
        const goodRecord = await AIExperimentScoringService.Instance.RecordScore(
            sqlProvider,
            user,
            scoreId,
            sqlClaim.ClaimToken!,
            { Status: 'Scored', Passed: true, Score: 0.95, RawValue: 420 },
        );
        expect(goodRecord.Recorded).toBe(true);
        expect(scoreStore.get(scoreId)!.Status).toBe('Scored');
    });

    it('uses 0-based placeholders on real SQL Server and PostgreSQL providers and OUTPUT INTO @Updated on SQL Server (PR-1, PR-2, PR-5)', async () => {
        const user = makeUser('owner');
        for (const platformKey of ['sqlserver', 'postgresql'] as const) {
            scoreStore.clear();
            const provider = createProvider({ withAtomicSql: true, platformKey, allowDirectSqlUpdate: true });
            const enq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
            const scoreId = enq.ScoreID!;

            const claim = await AIExperimentScoringService.Instance.ClaimScore(provider, user, scoreId);
            expect(claim.Claimed).toBe(true);

            const released = await AIExperimentScoringService.Instance.ReleaseClaim(provider, user, scoreId, claim.ClaimToken!, 'TEST');
            expect(released).toBe(true);

            const claim2 = await AIExperimentScoringService.Instance.ClaimScore(provider, user, scoreId);
            expect(claim2.Claimed).toBe(true);

            const recorded = await AIExperimentScoringService.Instance.RecordScore(provider, user, scoreId, claim2.ClaimToken!, {
                Status: 'Scored',
                Passed: true,
                Score: 0.9,
                RawValue: 400,
            });
            expect(recorded.Recorded).toBe(true);
            expect((provider as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> }).ExecuteSQL).toHaveBeenCalledTimes(4);
        }

        // PR-5: falls back to BaseEntity when AllowDirectSQLUpdate is false.
        scoreStore.clear();
        const noDirectSqlProvider = createProvider({ withAtomicSql: true, allowDirectSqlUpdate: false });
        const enqNoSql = await AIExperimentScoringService.Instance.EnqueueScore(noDirectSqlProvider, user, OBS_1_ID, AI_GOAL_ID);
        const claimNoSql = await AIExperimentScoringService.Instance.ClaimScore(noDirectSqlProvider, user, enqNoSql.ScoreID!);
        expect(claimNoSql.Claimed).toBe(true);
        expect((noDirectSqlProvider as unknown as { ExecuteSQL: ReturnType<typeof vi.fn> }).ExecuteSQL).not.toHaveBeenCalled();
    });

    it('fences ReconcileScore against concurrent re-claim or late Scored write (PR-3)', async () => {
        const user = makeUser('owner');
        const oldClaimToken = '99999999-9999-4999-8999-999999999911';
        const newClaimToken = '99999999-9999-4999-8999-999999999922';
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: ComputeScorerHash(AI_GOAL_ID, aiGoalConfig),
            Status: 'Running',
            ClaimToken: oldClaimToken,
            ClaimedAt: new Date('2026-12-22T00:00:00Z'),
            Passed: null,
            Score: null,
            RawValue: null,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: null,
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });

        // Simulate a second worker re-claiming the row between load and CAS write.
        const racingProvider = createProvider({
            withAtomicSql: true,
            onBeforeExecuteSql: () => {
                const row = scoreStore.get(SCORE_1_ID)!;
                row.ClaimToken = newClaimToken;
                row.ClaimedAt = new Date('2026-12-22T01:00:00Z');
            },
        });
        const res = await AIExperimentScoringService.Instance.ReconcileScore(racingProvider, user, SCORE_1_ID, {
            Now: new Date('2026-12-22T01:01:00Z'),
        });
        expect(res).toEqual({ Reconciled: false, ScoreID: SCORE_1_ID, Reason: 'ClaimTokenMismatch' });
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Running');
        expect(scoreStore.get(SCORE_1_ID)?.ClaimToken).toBe(newClaimToken);
    });

    it('uses a distinct dedup key on reconciler republish and does not count Duplicate as republished (PR-4)', async () => {
        const user = makeUser('owner');
        const currentHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);
        const origKey = `ai-exp-score:${OBS_1_ID.toLowerCase()}:${AI_GOAL_ID.toLowerCase()}:${currentHash.slice(0, 16)}`;
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Pending',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: null,
            Score: null,
            RawValue: null,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: null,
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });

        const seenKeys: string[] = [];
        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            seenKeys.push(args.DeduplicationKey);
            return 'Duplicate';
        });
        const provider = createProvider();
        const dupSweep = await AIExperimentScoringService.Instance.ReconcileStaleAndPendingScores(provider, user, {
            Now: new Date('2026-12-22T02:00:00Z'),
        });
        expect(seenKeys).toHaveLength(1);
        expect(seenKeys[0]).not.toBe(origKey);
        expect(seenKeys[0]).toContain(':a1:');
        expect(dupSweep.RepublishedCount).toBe(0);

        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            seenKeys.push(args.DeduplicationKey);
            return 'Accepted';
        });
        const accSweep = await AIExperimentScoringService.Instance.ReconcileStaleAndPendingScores(provider, user, {
            Now: new Date('2026-12-22T02:04:00Z'),
        });
        expect(accSweep.RepublishedCount).toBe(1);
        expect(seenKeys[1]).not.toBe(seenKeys[0]);
    });

    it('resets and rescores existing (ObservationID, SplitTestGoalID) row when goal Configuration changes (PR-7)', async () => {
        const user = makeUser('owner');
        const oldHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);
        const updatedGoalConfig = JSON.stringify({
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring',
            oracleScoring: { oracleType: 'Latency', passThreshold: 200, direction: 'LowerIsBetter' },
        });
        const newHash = ComputeScorerHash(AI_GOAL_ID, updatedGoalConfig);
        expect(newHash).not.toBe(oldHash);

        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: oldHash,
            Status: 'Scored',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: true,
            Score: 0.99,
            RawValue: 420,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: new Date(),
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        goalStore.set(AI_GOAL_ID, {
            ID: AI_GOAL_ID,
            SplitTestID: SPLIT_TEST_ID,
            Name: 'AI Latency',
            Direction: 'Minimize',
            GoalRole: 'Primary',
            Configuration: updatedGoalConfig,
        });

        const provider = createProvider({ withAtomicSql: true });
        const enq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_1_ID, AI_GOAL_ID);
        expect(enq).toEqual({ Enqueued: true, ScoreID: SCORE_1_ID, Reason: 'ScorerChanged' });
        expect(scoreStore.get(SCORE_1_ID)?.ScorerHash).toBe(newHash);
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Pending');

        const processed = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(provider, user, {
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: newHash,
            RefreshSnapshots: false,
        });
        expect(processed.Handled).toBe(true);
        // OBS_1 has DurationMS=420, which now fails the tightened 200ms threshold!
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Scored');
        expect(scoreStore.get(SCORE_1_ID)?.Passed).toBe(false);
    });

    it('uses primary-subject observations only for stats, distinct assignments for SRM, and Maximize for Minimize latency goal (PR-3, PR-4, PR-10)', async () => {
        const user = makeUser('owner');
        const provider = createProvider();
        const currentHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);

        // Variant A: 1 assignment with 5 observations (1 primary scored pass, 4 non-primary scored fails)
        obsStore.clear();
        obsStore.set(OBS_1_ID, {
            ID: OBS_1_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_A_ID,
            SplitTestAssignmentID: ASSIGN_1_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Completed',
            DurationMS: 400,
            CostUSD: 0.01,
            ExposedAt: new Date(),
            SamplingDisposition: 'Full Cohort',
        });
        for (let i = 0; i < 4; i++) {
            const repeatId = `66666666-6666-4666-8666-66666666000${i}`;
            obsStore.set(repeatId, {
                ID: repeatId,
                SplitTestID: SPLIT_TEST_ID,
                SplitTestVariantID: VARIANT_A_ID,
                SplitTestAssignmentID: ASSIGN_1_ID,
                IsPrimarySubjectObservation: false,
                Status: 'Completed',
                DurationMS: 5000,
                CostUSD: 0.05,
                ExposedAt: new Date(),
                SamplingDisposition: 'Full Cohort',
            });
            scoreStore.set(`aaaaaaaa-aaaa-4aaa-8aaa-aaaa0000000${i}`, {
                ID: `aaaaaaaa-aaaa-4aaa-8aaa-aaaa0000000${i}`,
                ObservationID: repeatId,
                SplitTestGoalID: AI_GOAL_ID,
                ScorerHash: currentHash,
                Status: 'Scored',
                ClaimToken: null,
                ClaimedAt: null,
                Passed: false,
                Score: 0.1,
                RawValue: 5000,
                RubricEvaluationID: null,
                JudgePromptRunID: null,
                JudgeCostUSD: null,
                AttemptCount: 1,
                ScoredAt: new Date(),
                Details: null,
                ErrorCode: null,
                ConfigurationObject: null,
            });
        }
        // Variant B: 1 assignment with 1 primary scored pass (90% vs 10% simulated via 10 vs 1 below? Even simpler: 100% pass on B, 0% pass on A)
        obsStore.set(OBS_2_ID, {
            ID: OBS_2_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_B_ID,
            SplitTestAssignmentID: ASSIGN_2_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Completed',
            DurationMS: 200,
            CostUSD: 0.01,
            ExposedAt: new Date(),
            SamplingDisposition: 'Full Cohort',
        });
        // Variant A primary scored FAIL (with a stale hash row that passed — must be ignored!)
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Scored',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: false,
            Score: 0.1,
            RawValue: 2000,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: new Date('2026-12-22T01:00:00Z'),
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        scoreStore.set('aaaaaaaa-aaaa-4aaa-8aaa-aaaa99999999', {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaa99999999',
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: 'stale-old-hash',
            Status: 'Scored',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: true,
            Score: 1.0,
            RawValue: 10,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: new Date('2026-12-22T02:00:00Z'),
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        // Variant B primary scored PASS
        scoreStore.set(SCORE_2_ID, {
            ID: SCORE_2_ID,
            ObservationID: OBS_2_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Scored',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: true,
            Score: 0.99,
            RawValue: 200,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: new Date('2026-12-22T01:00:00Z'),
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });

        const refresh = await AIExperimentScoringService.Instance.RefreshCanarySnapshots(provider, user, SPLIT_TEST_ID);
        // 1 distinct assignment in A vs 1 in B -> balanced SRM (ChiSquare = 0, no alert!)
        expect(refresh.SRMChiSquare).toBe(0);
        expect(refresh.SRMAlertTriggered).toBe(false);

        const snapA = savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_A_ID)!;
        const snapB = savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_B_ID)!;
        // Denominator uses ONLY primary exposed observation (1 each, NOT 5 for A!)
        expect(snapA.EvaluatedDenominator).toBe(1);
        expect(snapA.ConversionsCount).toBe(0);
        expect(snapB.EvaluatedDenominator).toBe(1);
        expect(snapB.ConversionsCount).toBe(1);
        // Even though goal.Direction === 'Minimize', challenger (pass 1/1) beats control (pass 0/1)!
        expect(Number(snapB.BayesianProbBeatBest)).toBeGreaterThan(Number(snapA.BayesianProbBeatBest));
        // Latency telemetry still includes all 5 observations on variant A (p95 = 5000ms)
        expect((snapA.ConfigurationObject as { aiMetrics: { p95LatencyMS: number } }).aiMetrics.p95LatencyMS).toBe(5000);
    });

    it('aborts RefreshCanarySnapshots without writing when any RunViews query fails (PR-8)', async () => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUserOr').mockResolvedValue(makeSystemUser());
        const badProvider = createProvider({ failEntityQuery: 'MJ: Split Test Run Observations' });
        await expect(
            AIExperimentScoringService.Instance.RefreshCanarySnapshots(badProvider, makeUser('owner'), SPLIT_TEST_ID),
        ).rejects.toThrow(/Failed to read observations/);
        expect(savedSnapshots).toHaveLength(0);
    });

    it('requires explicit passThreshold for Cost and Latency goals (PR-11)', () => {
        const obs = { CostUSD: 0.25, DurationMS: 500, Status: 'Completed' } as never;
        const missingLatency = EvaluateDeterministicGoal(obs, {
            schemaVersion: 1,
            oracleScoring: { oracleType: 'Latency', direction: 'LowerIsBetter' },
        });
        expect(missingLatency.Status).toBe('Unavailable');
        expect(missingLatency.ErrorCode).toBe('MISSING_PASS_THRESHOLD');

        const missingCost = EvaluateDeterministicGoal(obs, {
            schemaVersion: 1,
            oracleScoring: { oracleType: 'Cost', direction: 'LowerIsBetter' },
        });
        expect(missingCost.Status).toBe('Unavailable');
        expect(missingCost.ErrorCode).toBe('MISSING_PASS_THRESHOLD');

        const latencyEval = EvaluateDeterministicGoal(obs, {
            schemaVersion: 1,
            oracleScoring: { oracleType: 'Latency', passThreshold: 1000, direction: 'LowerIsBetter' },
        });
        expect(latencyEval.Status).toBe('Scored');
        expect(latencyEval.Passed).toBe(true);

        expect(AIExperimentScoringWorkHandler).toBeDefined();
        expect(AI_EXPERIMENT_SCORE_TOPIC).toBe('ai.experiment.score');
    });

    it('skips Not Sampled observations and applies oracleScoring.sampleRatePct before enqueueing (PR-1)', async () => {
        const published: AIExperimentQueueMessagePayload[] = [];
        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            published.push(args.Payload);
            return 'Accepted';
        });

        const provider = createProvider();
        const user = makeUser('owner');
        obsStore.set(OBS_2_ID, {
            ID: OBS_2_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_B_ID,
            SplitTestAssignmentID: ASSIGN_2_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Completed',
            DurationMS: 300,
            CostUSD: 0.01,
            ExposedAt: new Date(),
            SamplingDisposition: 'Not Sampled',
        });

        // CompleteObservation must NOT publish or create a score row for Not Sampled.
        const interceptor = new ServerAIExperimentInterceptor();
        await interceptor.CompleteObservation({
            SplitTestId: SPLIT_TEST_ID,
            ObservationId: OBS_2_ID,
            InvocationId: OBS_2_ID,
            Outcome: 'Completed',
            DurationMS: 300,
            CostUSD: 0.01,
            ContextUser: user,
            Provider: provider,
        });
        expect(scoreStore.size).toBe(0);
        expect(published).toHaveLength(0);

        // Direct EnqueueScore rejects Not Sampled and handler treats it as terminal Complete no-op.
        const directEnq = await AIExperimentScoringService.Instance.EnqueueScore(provider, user, OBS_2_ID, AI_GOAL_ID);
        expect(directEnq).toEqual({ Enqueued: false, Reason: 'ObservationNotSampled' });
        const handler = new AIExperimentScoringWorkHandler();
        handler.BindExecutionContext({ Provider: provider, ContextUser: user });
        const notSampledOutcome = await handler.Handle(
            {
                MessageID: '00000000-0000-4000-8000-00000000m010',
                Topic: AI_EXPERIMENT_SCORE_TOPIC,
                Payload: { ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID },
                PublishedAt: new Date().toISOString(),
                Attributes: {},
            },
            makeWorkContext(1, 5),
        );
        expect(notSampledOutcome.Kind).toBe('Complete');
        expect(scoreStore.size).toBe(0);

        // Even if a stale score row exists for a Not Sampled observation, EvaluatedDenominator excludes it.
        const currentHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);
        scoreStore.set(SCORE_2_ID, {
            ID: SCORE_2_ID,
            ObservationID: OBS_2_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Scored',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: true,
            Score: 0.99,
            RawValue: 300,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 1,
            ScoredAt: new Date(),
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        await AIExperimentScoringService.Instance.RefreshCanarySnapshots(provider, user, SPLIT_TEST_ID);
        const snapB = savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_B_ID)!;
        expect(snapB.EvaluatedDenominator).toBe(0);

        // oracleScoring.sampleRatePct: 0 skips pre-enqueueing and publishes nothing.
        scoreStore.clear();
        goalStore.set(AI_GOAL_ID, {
            ID: AI_GOAL_ID,
            SplitTestID: SPLIT_TEST_ID,
            Name: 'AI Latency Sampled',
            Direction: 'Minimize',
            GoalRole: 'Primary',
            Configuration: JSON.stringify({
                schemaVersion: 1,
                managedBy: 'AIExperimentScoring',
                oracleScoring: { oracleType: 'Latency', passThreshold: 1000, direction: 'LowerIsBetter', sampleRatePct: 0 },
            }),
        });
        const zeroRateRes = await AIExperimentScoringService.Instance.PublishObservationScores(
            provider,
            user,
            OBS_1_ID,
            SPLIT_TEST_ID,
        );
        expect(zeroRateRes).toEqual({ PublishedCount: 0, SkippedGoalCount: 2, FailedCount: 0 });
        expect(scoreStore.size).toBe(0);
        expect(published).toHaveLength(0);
    });

    it('ignores stale payload ScorerHash on config change and on late redelivery (PR-2)', async () => {
        const user = makeUser('owner');
        const oldHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);
        const newConfig = JSON.stringify({
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring',
            oracleScoring: { oracleType: 'Latency', passThreshold: 200, direction: 'LowerIsBetter' },
        });
        const newHash = ComputeScorerHash(AI_GOAL_ID, newConfig);

        // Pre-enqueued Pending row carries oldHash; goal config changes before processing.
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: oldHash,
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
        });
        goalStore.set(AI_GOAL_ID, {
            ID: AI_GOAL_ID,
            SplitTestID: SPLIT_TEST_ID,
            Name: 'AI Latency',
            Direction: 'Minimize',
            GoalRole: 'Primary',
            Configuration: newConfig,
        });

        const provider = createProvider({ withAtomicSql: true });
        const processed = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(provider, user, {
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: oldHash,
            RefreshSnapshots: false,
        });
        expect(processed.Handled).toBe(true);
        const updatedRow = scoreStore.get(SCORE_1_ID)!;
        expect(updatedRow.Status).toBe('Scored');
        expect(updatedRow.ScorerHash).toBe(newHash);
        expect(updatedRow.Passed).toBe(false); // 420ms > 200ms threshold

        // Late redelivery carrying oldHash MUST NOT reset or wipe the valid newHash score.
        const staleRedelivery = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(provider, user, {
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: oldHash,
            RefreshSnapshots: false,
        });
        expect(staleRedelivery.Handled).toBe(false);
        expect(staleRedelivery.SkippedReason).toBe('AlreadyTerminal');
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Scored');
        expect(scoreStore.get(SCORE_1_ID)?.ScorerHash).toBe(newHash);
        expect(scoreStore.get(SCORE_1_ID)?.Passed).toBe(false);
    });

    it('enforces MaxAttempts on ClaimScore/ReleaseClaim, uses Pending age cutoff + OrderBy, and terminates unscorable rows (PR-3)', async () => {
        const user = makeUser('owner');
        const currentHash = ComputeScorerHash(AI_GOAL_ID, aiGoalConfig);

        // Exhausted Pending row -> ClaimScore moves it to Unavailable.
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Pending',
            ClaimToken: null,
            ClaimedAt: null,
            Passed: null,
            Score: null,
            RawValue: null,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 3,
            ScoredAt: null,
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        const provider = createProvider({ withAtomicSql: true });
        const claimRes = await AIExperimentScoringService.Instance.ClaimScore(provider, user, SCORE_1_ID, { MaxAttempts: 3 });
        expect(claimRes).toEqual({ Claimed: false, ScoreID: SCORE_1_ID, Reason: 'AttemptsExhausted' });
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Unavailable');
        expect(scoreStore.get(SCORE_1_ID)?.ErrorCode).toBe('MAX_ATTEMPTS_EXCEEDED');

        // ReleaseClaim at MaxAttempts transitions directly to Unavailable instead of Pending.
        scoreStore.set(SCORE_2_ID, {
            ID: SCORE_2_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
            Status: 'Running',
            ClaimToken: '99999999-9999-4999-8999-999999999933',
            ClaimedAt: new Date(),
            Passed: null,
            Score: null,
            RawValue: null,
            RubricEvaluationID: null,
            JudgePromptRunID: null,
            JudgeCostUSD: null,
            AttemptCount: 3,
            ScoredAt: null,
            Details: null,
            ErrorCode: null,
            ConfigurationObject: null,
        });
        const released = await AIExperimentScoringService.Instance.ReleaseClaim(
            provider,
            user,
            SCORE_2_ID,
            '99999999-9999-4999-8999-999999999933',
            'BOOM',
            { MaxAttempts: 3 },
        );
        expect(released).toBe(true);
        expect(scoreStore.get(SCORE_2_ID)?.Status).toBe('Unavailable');
        expect(scoreStore.get(SCORE_2_ID)?.ErrorCode).toBe('MAX_ATTEMPTS_EXCEEDED');

        // Sweep checks age cutoff + oldest-first ordering and marks unmanaged-goal / Not Sampled rows Excluded.
        scoreStore.clear();
        obsStore.set(OBS_2_ID, {
            ID: OBS_2_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_B_ID,
            SplitTestAssignmentID: ASSIGN_2_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Completed',
            ExposedAt: new Date(),
            SamplingDisposition: 'Not Sampled',
        });
        scoreStore.set(SCORE_1_ID, {
            ID: SCORE_1_ID,
            ObservationID: OBS_1_ID,
            SplitTestGoalID: HUMAN_GOAL_ID, // no longer AI-managed
            ScorerHash: currentHash,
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
        });
        scoreStore.set(SCORE_2_ID, {
            ID: SCORE_2_ID,
            ObservationID: OBS_2_ID,
            SplitTestGoalID: AI_GOAL_ID,
            ScorerHash: currentHash,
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
        });

        const capturedParams: RunViewParams[] = [];
        const baseRunViews = (provider as unknown as { RunViews: (x: RunViewParams[]) => Promise<unknown[]> }).RunViews;
        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
            capturedParams.push(...paramsList);
            return (await baseRunViews(paramsList)) as never;
        });

        const republished: AIExperimentQueueMessagePayload[] = [];
        AIExperimentScoringService.Instance.SetPublisher(async (args) => {
            republished.push(args.Payload);
            return 'Accepted';
        });
        const sweep = await AIExperimentScoringService.Instance.ReconcileStaleAndPendingScores(provider, user, {
            Now: new Date('2026-12-22T02:00:00Z'),
            PendingStaleCutoffMs: 5 * 60_000,
        });
        const pendingQuery = capturedParams.find((p) => p.ExtraFilter?.includes("Status='Pending'"))!;
        expect(pendingQuery.ExtraFilter).toContain('__mj_UpdatedAt <=');
        expect(pendingQuery.OrderBy).toBe('__mj_UpdatedAt ASC');
        expect(sweep.ExcludedCount).toBe(2);
        expect(sweep.RepublishedCount).toBe(0);
        expect(republished).toHaveLength(0);
        expect(scoreStore.get(SCORE_1_ID)?.Status).toBe('Excluded');
        expect(scoreStore.get(SCORE_1_ID)?.ErrorCode).toBe('GOAL_NOT_MANAGED');
        expect(scoreStore.get(SCORE_2_ID)?.Status).toBe('Excluded');
        expect(scoreStore.get(SCORE_2_ID)?.ErrorCode).toBe('OBSERVATION_NOT_SAMPLED');
    });

    it('coalesces two scores in one bucket via trailing-edge retry so both appear in persisted snapshot (PR-4)', async () => {
        vi.useFakeTimers();
        try {
            const baseMs = 1_766_361_600_000; // Exact 30s bucket boundary
            vi.setSystemTime(new Date(baseMs + 2_000));
            const user = makeUser('owner');
            const provider = createProvider();

            obsStore.set(OBS_2_ID, {
                ID: OBS_2_ID,
                SplitTestID: SPLIT_TEST_ID,
                SplitTestVariantID: VARIANT_B_ID,
                SplitTestAssignmentID: ASSIGN_2_ID,
                IsPrimarySubjectObservation: true,
                Status: 'Completed',
                DurationMS: 250,
                CostUSD: 0.01,
                ExposedAt: new Date(baseMs),
                SamplingDisposition: 'Full Cohort',
            });

            const published: Array<{ Payload: AIExperimentQueueMessagePayload; DedupKey: string }> = [];
            AIExperimentScoringService.Instance.SetPublisher(async (args) => {
                const dup = published.some((p) => p.DedupKey === args.DeduplicationKey);
                if (dup) return 'Duplicate';
                published.push({ Payload: args.Payload, DedupKey: args.DeduplicationKey });
                return 'Accepted';
            });

            const handler = new AIExperimentScoringWorkHandler();
            handler.BindExecutionContext({ Provider: provider, ContextUser: user });

            // Score 1 arrives in bucket B and publishes SnapshotRefresh.
            const s1 = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m021',
                    Topic: AI_EXPERIMENT_SCORE_TOPIC,
                    Payload: { ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, RefreshSnapshots: true },
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(1, 5),
            );
            expect(s1.Kind).toBe('Complete');
            expect(published).toHaveLength(1);
            const refreshMsg = published[0].Payload as AIExperimentSnapshotRefreshMessagePayload;

            // Refresh is consumed BEFORE score 2 arrives (still in same bucket B) -> MUST defer via Retry.
            vi.setSystemTime(new Date(baseMs + 10_000));
            const earlyRefresh = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m022',
                    Topic: AI_EXPERIMENT_SCORE_TOPIC,
                    Payload: refreshMsg as unknown as Record<string, string | number>,
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(1, 5),
            );
            expect(earlyRefresh.Kind).toBe('Retry');
            if (earlyRefresh.Kind === 'Retry') {
                expect(earlyRefresh.DelaySeconds).toBe(20);
            }
            expect(savedSnapshots).toHaveLength(0);

            // Score 2 arrives in the same bucket B (deduplicated as Duplicate).
            vi.setSystemTime(new Date(baseMs + 15_000));
            const s2 = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m023',
                    Topic: AI_EXPERIMENT_SCORE_TOPIC,
                    Payload: { ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID, RefreshSnapshots: true },
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(1, 5),
            );
            expect(s2.Kind).toBe('Complete');
            expect(published).toHaveLength(1); // Duplicate dropped

            // After bucket B closes, retried SnapshotRefresh runs and captures BOTH scores!
            vi.setSystemTime(new Date(baseMs + 30_000));
            const finalRefresh = await handler.Handle(
                {
                    MessageID: '00000000-0000-4000-8000-00000000m022',
                    Topic: AI_EXPERIMENT_SCORE_TOPIC,
                    Payload: refreshMsg as unknown as Record<string, string | number>,
                    PublishedAt: new Date().toISOString(),
                    Attributes: {},
                },
                makeWorkContext(2, 5),
            );
            expect(finalRefresh.Kind).toBe('Complete');
            const snapA = savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_A_ID)!;
            const snapB = savedSnapshots.find((s) => s.SplitTestVariantID === VARIANT_B_ID)!;
            expect(snapA.EvaluatedDenominator).toBe(1);
            expect(snapB.EvaluatedDenominator).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('scores fast failed Latency runs and zero-cost failed Cost runs as non-converting failures in snapshots (Wave 2 PR-1)', async () => {
        const fastFailedObs = { Status: 'Failed', DurationMS: 300, CostUSD: 0 } as never;
        const latencyGoalConfig = {
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring' as const,
            oracleScoring: { oracleType: 'Latency' as const, passThreshold: 1000, direction: 'LowerIsBetter' as const },
        };
        const costGoalConfig = {
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring' as const,
            oracleScoring: { oracleType: 'Cost' as const, passThreshold: 0.05, direction: 'LowerIsBetter' as const },
        };

        const latencyResult = EvaluateDeterministicGoal(fastFailedObs, latencyGoalConfig);
        expect(latencyResult).toMatchObject({
            Status: 'Scored',
            Passed: false,
            Score: 0,
            RawValue: 300,
            ErrorCode: 'EXECUTION_FAILED',
        });

        const costResult = EvaluateDeterministicGoal(fastFailedObs, costGoalConfig);
        expect(costResult).toMatchObject({
            Status: 'Scored',
            Passed: false,
            Score: 0,
            RawValue: 0,
            ErrorCode: 'EXECUTION_FAILED',
        });

        // Verify snapshot rollup for both Latency and Cost goals keeps the failed run in the denominator with 0 conversions.
        const user = makeUser('owner');
        const provider = createProvider();
        const costGoalId = HUMAN_GOAL_ID;
        const latencyCfgStr = JSON.stringify(latencyGoalConfig);
        const costCfgStr = JSON.stringify(costGoalConfig);
        goalStore.set(AI_GOAL_ID, {
            ID: AI_GOAL_ID,
            SplitTestID: SPLIT_TEST_ID,
            Name: 'Latency Gate',
            Direction: 'Minimize',
            GoalRole: 'Primary',
            Configuration: latencyCfgStr,
        });
        goalStore.set(costGoalId, {
            ID: costGoalId,
            SplitTestID: SPLIT_TEST_ID,
            Name: 'Cost Gate',
            Direction: 'Minimize',
            GoalRole: 'Secondary',
            Configuration: costCfgStr,
        });
        obsStore.clear();
        obsStore.set(OBS_1_ID, {
            ID: OBS_1_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_A_ID,
            SplitTestAssignmentID: ASSIGN_1_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Completed',
            DurationMS: 450,
            CostUSD: 0.02,
            ExposedAt: new Date(),
            SamplingDisposition: 'Full Cohort',
        });
        obsStore.set(OBS_2_ID, {
            ID: OBS_2_ID,
            SplitTestID: SPLIT_TEST_ID,
            SplitTestVariantID: VARIANT_B_ID,
            SplitTestAssignmentID: ASSIGN_2_ID,
            IsPrimarySubjectObservation: true,
            Status: 'Failed',
            DurationMS: 300,
            CostUSD: 0,
            ExposedAt: new Date(),
            SamplingDisposition: 'Full Cohort',
        });

        for (const [obsId, gId] of [
            [OBS_1_ID, AI_GOAL_ID],
            [OBS_2_ID, AI_GOAL_ID],
            [OBS_1_ID, costGoalId],
            [OBS_2_ID, costGoalId],
        ] as const) {
            const res = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(provider, user, {
                ObservationID: obsId,
                SplitTestGoalID: gId,
                RefreshSnapshots: false,
            });
            expect(res.Handled).toBe(true);
        }

        const failedLatencyScore = [...scoreStore.values()].find(
            (s) => s.ObservationID === OBS_2_ID && s.SplitTestGoalID === AI_GOAL_ID,
        )!;
        const failedCostScore = [...scoreStore.values()].find(
            (s) => s.ObservationID === OBS_2_ID && s.SplitTestGoalID === costGoalId,
        )!;
        expect(failedLatencyScore).toMatchObject({ Status: 'Scored', Passed: false, Score: 0, ErrorCode: 'EXECUTION_FAILED' });
        expect(failedCostScore).toMatchObject({ Status: 'Scored', Passed: false, Score: 0, ErrorCode: 'EXECUTION_FAILED' });

        await AIExperimentScoringService.Instance.RefreshCanarySnapshots(provider, user, SPLIT_TEST_ID);
        for (const gId of [AI_GOAL_ID, costGoalId]) {
            const snapA = savedSnapshots.find((s) => s.SplitTestGoalID === gId && s.SplitTestVariantID === VARIANT_A_ID)!;
            const snapB = savedSnapshots.find((s) => s.SplitTestGoalID === gId && s.SplitTestVariantID === VARIANT_B_ID)!;
            expect(snapA.EvaluatedDenominator).toBe(1);
            expect(snapA.ConversionsCount).toBe(1);
            expect(snapB.EvaluatedDenominator).toBe(1);
            expect(snapB.ConversionsCount).toBe(0);
            expect(snapB.ConversionRate).toBe(0);
            expect(Number(snapB.BayesianProbBeatBest)).toBeLessThan(Number(snapA.BayesianProbBeatBest));
        }
    });

    it('CompleteObservation returns without waiting on slow publisher while keeping Pending row durable (Wave 2 PR-2)', async () => {
        let releasePublish!: () => void;
        let publishStarted = false;
        let publishFinished = false;
        AIExperimentScoringService.Instance.SetPublisher(async () => {
            publishStarted = true;
            await new Promise<void>((resolve) => {
                releasePublish = resolve;
            });
            publishFinished = true;
            return 'Accepted';
        });

        const provider = createProvider();
        const interceptor = new ServerAIExperimentInterceptor();
        await interceptor.CompleteObservation({
            SplitTestId: SPLIT_TEST_ID,
            ObservationId: OBS_1_ID,
            InvocationId: OBS_1_ID,
            Outcome: 'Completed',
            DurationMS: 420,
            CostUSD: 0.012,
            ContextUser: makeUser('owner'),
            Provider: provider,
        });

        expect(scoreStore.size).toBe(1);
        expect([...scoreStore.values()][0].Status).toBe('Pending');
        expect(publishFinished).toBe(false);

        await vi.waitFor(() => expect(publishStarted).toBe(true));
        releasePublish();
        await vi.waitFor(() => expect(publishFinished).toBe(true));
    });

    it('writes fixed ErrorCode and sanitized Details on ReleaseClaim for both SQL and entity paths (Wave 2 PR-3)', async () => {
        const user = makeUser('owner');
        const claimToken = '99999999-9999-4999-8999-999999999944';
        const rawErr = 'DB error:\n\tconnection reset\x00now';
        const expectedDetails = 'DB error: connection reset now';

        for (const withAtomicSql of [true, false]) {
            scoreStore.clear();
            scoreStore.set(SCORE_1_ID, {
                ID: SCORE_1_ID,
                ObservationID: OBS_1_ID,
                SplitTestGoalID: AI_GOAL_ID,
                ScorerHash: ComputeScorerHash(AI_GOAL_ID, aiGoalConfig),
                Status: 'Running',
                ClaimToken: claimToken,
                ClaimedAt: new Date(),
                Passed: null,
                Score: null,
                RawValue: null,
                RubricEvaluationID: null,
                JudgePromptRunID: null,
                JudgeCostUSD: null,
                AttemptCount: 1,
                ScoredAt: null,
                Details: null,
                ErrorCode: null,
                ConfigurationObject: null,
            });
            const provider = createProvider({ withAtomicSql });
            const released = await AIExperimentScoringService.Instance.ReleaseClaim(
                provider,
                user,
                SCORE_1_ID,
                claimToken,
                rawErr,
                { MaxAttempts: 3 },
            );
            expect(released).toBe(true);
            const row = scoreStore.get(SCORE_1_ID)!;
            expect(row.Status).toBe('Pending');
            expect(row.ErrorCode).toBe('RETRY_RELEASED');
            expect(row.Details).toBe(expectedDetails);
        }
    });

    it('renews ClaimedAt with ClaimToken fencing during slow injected evaluator (Wave 2 PR-4)', async () => {
        const user = makeUser('owner');
        const provider = createProvider({ withAtomicSql: true });
        let initialClaimedAtMs = 0;
        AIExperimentScoringService.Instance.SetEvaluator({
            Evaluate: async () => {
                const runningRow = [...scoreStore.values()][0];
                initialClaimedAtMs = runningRow.ClaimedAt ? runningRow.ClaimedAt.getTime() : 0;
                await new Promise((r) => setTimeout(r, 35));
                return { Status: 'Scored', Passed: true, Score: 0.9, RawValue: 1 };
            },
        });

        const res = await AIExperimentScoringService.Instance.ProcessScoreWorkItem(
            provider,
            user,
            { ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, RefreshSnapshots: false },
            { LeaseHeartbeatIntervalMs: 10 },
        );
        expect(res.Handled).toBe(true);
        const row = [...scoreStore.values()][0];
        expect(row.ClaimedAt ? row.ClaimedAt.getTime() : 0).toBeGreaterThan(initialClaimedAtMs);

        // Wrong ClaimToken cannot renew a running lease.
        row.Status = 'Running';
        row.ClaimToken = '99999999-9999-4999-8999-999999999955';
        const wrongTokenRenewed = await AIExperimentScoringService.Instance.RenewClaimLease(
            provider,
            user,
            row.ID,
            '99999999-9999-4999-8999-999999999966',
        );
        expect(wrongTokenRenewed).toBe(false);
    });

    it('retries work item when snapshot-refresh publish is rejected and republishes on AlreadyTerminal (Wave 2 PR-5)', async () => {
        const user = makeUser('owner');
        const provider = createProvider();
        let publishAttempts = 0;
        AIExperimentScoringService.Instance.SetPublisher(async () => {
            publishAttempts += 1;
            return publishAttempts === 1 ? 'Rejected' : 'Accepted';
        });

        const handler = new AIExperimentScoringWorkHandler();
        handler.BindExecutionContext({ Provider: provider, ContextUser: user });
        const msg = {
            MessageID: '00000000-0000-4000-8000-00000000m055',
            Topic: AI_EXPERIMENT_SCORE_TOPIC,
            Payload: { ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, RefreshSnapshots: true },
            PublishedAt: new Date().toISOString(),
            Attributes: {},
        };

        const first = await handler.Handle(msg, makeWorkContext(1, 5));
        expect(first.Kind).toBe('Retry');
        expect([...scoreStore.values()][0].Status).toBe('Scored');
        expect(publishAttempts).toBe(1);

        const second = await handler.Handle(msg, makeWorkContext(2, 5));
        expect(second.Kind).toBe('Complete');
        expect(publishAttempts).toBe(2);
    });
});

describe('Testing.GetCanaryReport (100% write-free, fail-closed, primary-subject stats & LosingRuns ranking)', () => {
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

    it('returns QUERY_FAILED/FORBIDDEN when any RunViews query fails (PR-8)', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');

        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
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
                if (p.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: false, ErrorMessage: 'Permission denied reading observations' };
                }
                return { Success: true, Results: [] };
            }) as never;
        });

        const res = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: caller, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
    });

    it('keeps failed goals over lower-scoring passing goals in LosingRuns and orders CompletedAt descending (PR-7)', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');

        const goal1Config = JSON.stringify({ schemaVersion: 1, managedBy: 'AIExperimentScoring' });
        const goal2Config = JSON.stringify({ schemaVersion: 1, managedBy: 'AIExperimentScoring' });

        const observations = [
            { ID: OBS_1_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_1_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: OBS_1_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date('2026-12-21T10:00:00Z'), DurationMS: 400, CostUSD: 0.01, ErrorCode: null, Configuration: null },
            { ID: OBS_2_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_2_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: OBS_2_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date('2026-12-21T12:00:00Z'), DurationMS: 500, CostUSD: 0.02, ErrorCode: null, Configuration: null },
            { ID: OBS_3_ID, SplitTestVariantID: VARIANT_B_ID, SplitTestAssignmentID: ASSIGN_3_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: OBS_3_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date('2026-12-21T11:00:00Z'), DurationMS: 1200, CostUSD: 0.03, ErrorCode: null, Configuration: null },
            { ID: OBS_4_ID, SplitTestVariantID: VARIANT_B_ID, SplitTestAssignmentID: ASSIGN_3_ID, IsPrimarySubjectObservation: false, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Excluded', Status: 'Cancelled', ExposedAt: null, CompletedAt: null, DurationMS: null, CostUSD: null, ErrorCode: null, Configuration: JSON.stringify({ schemaVersion: 1, routing: { entryPoint: 'AIPromptRunner', rootRunId: OBS_4_ID, originExcludedReason: 'SharedConversationExcluded' } }) },
        ];
        // OBS_1: Goal 1 Failed with high score 0.9, Goal 2 Passed with low score 0.4 -> Goal 1 MUST win!
        const scores = [
            { ID: SCORE_1_ID, ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: ComputeScorerHash(AI_GOAL_ID, goal1Config), Status: 'Scored', Passed: false, Score: 0.9, ScoredAt: new Date('2026-12-21T10:05:00Z') },
            { ID: SCORE_2_ID, ObservationID: OBS_1_ID, SplitTestGoalID: HUMAN_GOAL_ID, ScorerHash: ComputeScorerHash(HUMAN_GOAL_ID, goal2Config), Status: 'Scored', Passed: true, Score: 0.4, ScoredAt: new Date('2026-12-21T10:06:00Z') },
            { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: ComputeScorerHash(AI_GOAL_ID, goal1Config), Status: 'Scored', Passed: false, Score: 0.3, ScoredAt: new Date('2026-12-21T12:05:00Z') },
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
                        Results: [
                            { ID: AI_GOAL_ID, Name: 'Latency Gate', GoalRole: 'Primary', Direction: 'Minimize', Configuration: goal1Config },
                            { ID: HUMAN_GOAL_ID, Name: 'Cost Gate', GoalRole: 'Secondary', Direction: 'Maximize', Configuration: goal2Config },
                        ],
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
            { SplitTestID: SPLIT_TEST_ID, DenominatorPolicy: 'Evaluated Only', MaxLosingRuns: 2 },
            { provider, user: caller, emitProgress: () => undefined },
        );

        expect(res.Success).toBe(true);
        expect(provider.GetEntityObject).not.toHaveBeenCalled();
        expect(usersPassed.every((u) => UUIDsEqual(u?.ID, caller.ID))).toBe(true);
        expect(res.Output?.ExcludedSharedConversationCount).toBe(1);
        expect(res.Output?.LosingRuns.map((r) => r.ObservationID)).toEqual([OBS_2_ID, OBS_1_ID]);
        expect(res.Output?.LosingRuns[1].Passed).toBe(false);
        expect(res.Output?.LosingRuns[1].GoalID).toBe(AI_GOAL_ID);
    });

    it('aligns variant AssignedCount, ExposedCount, and EvaluatedDenominator with primary goal statistics under stickiness (PR-10)', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');
        const goalConfig = JSON.stringify({ schemaVersion: 1, managedBy: 'AIExperimentScoring' });
        const currentHash = ComputeScorerHash(AI_GOAL_ID, goalConfig);

        // Variant A has 1 distinct assignment with 2 observations: 1 primary (exposed, current Scored) + 1 non-primary (exposed, Scored) + 1 unexposed primary (Scored).
        // Variant B has 1 distinct assignment with 1 primary (exposed, ONLY stale-hash Scored -> EvaluatedDenominator must be 0!).
        const observations = [
            { ID: OBS_1_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_1_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 100, CostUSD: 0.01, ErrorCode: null, Configuration: null },
            { ID: OBS_2_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_1_ID, IsPrimarySubjectObservation: false, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 200, CostUSD: 0.01, ErrorCode: null, Configuration: null },
            { ID: OBS_3_ID, SplitTestVariantID: VARIANT_B_ID, SplitTestAssignmentID: ASSIGN_2_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 300, CostUSD: 0.01, ErrorCode: null, Configuration: null },
        ];
        const scores = [
            { ID: SCORE_1_ID, ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: currentHash, Status: 'Scored', Passed: true, Score: 0.9, ScoredAt: new Date() },
            { ID: SCORE_2_ID, ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: currentHash, Status: 'Scored', Passed: false, Score: 0.2, ScoredAt: new Date() },
            { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', ObservationID: OBS_3_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: 'stale-hash', Status: 'Scored', Passed: true, Score: 0.95, ScoredAt: new Date() },
        ];

        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
            return paramsList.map((p) => {
                if (p.EntityName === 'MJ: Split Tests') {
                    return {
                        Success: true,
                        Results: [{
                            ID: SPLIT_TEST_ID,
                            Name: 'Stickiness Canary',
                            Slug: 'stickiness-canary',
                            Status: 'Running',
                            KillReason: null,
                            StartedAt: new Date(),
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
                        Results: [{ ID: AI_GOAL_ID, Name: 'Primary Gate', GoalRole: 'Primary', Direction: 'Maximize', Configuration: goalConfig }],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: true, Results: observations };
                }
                return { Success: true, Results: [] };
            }) as never;
        });
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView, p: RunViewParams) {
            expect(p.ExtraFilter).toContain('SplitTestGoalID IN (');
            return { Success: true, Results: scores } as never;
        });

        const res = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: caller, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        const varA = res.Output!.Variants.find((v) => v.VariantID === VARIANT_A_ID)!;
        const varB = res.Output!.Variants.find((v) => v.VariantID === VARIANT_B_ID)!;
        const statA = res.Output!.Goals[0].EvaluatedStats.find((s) => s.VariantID === VARIANT_A_ID)!;
        const statB = res.Output!.Goals[0].EvaluatedStats.find((s) => s.VariantID === VARIANT_B_ID)!;

        expect(varA.AssignedCount).toBe(1);
        expect(varA.AssignedCount).toBe(statA.AssignedCount);
        expect(varA.ExposedCount).toBe(1);
        expect(varA.ExposedCount).toBe(statA.ExposedCount);
        expect(varA.EvaluatedDenominator).toBe(1);
        expect(varA.EvaluatedDenominator).toBe(statA.EvaluatedDenominator);

        expect(varB.AssignedCount).toBe(1);
        expect(varB.EvaluatedDenominator).toBe(0);
        expect(varB.EvaluatedDenominator).toBe(statB.EvaluatedDenominator);
    });

    it('excludes failed scores from superseded scorer configs in LosingRuns (PR-5)', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');
        const goalConfig = JSON.stringify({ schemaVersion: 1, managedBy: 'AIExperimentScoring' });
        const currentHash = ComputeScorerHash(AI_GOAL_ID, goalConfig);

        const observations = [
            { ID: OBS_1_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_1_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 100, CostUSD: 0.01, ErrorCode: null, Configuration: null },
            { ID: OBS_2_ID, SplitTestVariantID: VARIANT_B_ID, SplitTestAssignmentID: ASSIGN_2_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: null, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date(), DurationMS: 100, CostUSD: 0.01, ErrorCode: null, Configuration: null },
        ];
        // OBS_1 failed only under a superseded hash; OBS_2 failed under the current hash.
        const scores = [
            { ID: SCORE_1_ID, ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: 'superseded-old-hash', Status: 'Scored', Passed: false, Score: 0.05, ScoredAt: new Date() },
            { ID: SCORE_2_ID, ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: currentHash, Status: 'Scored', Passed: false, Score: 0.25, ScoredAt: new Date() },
        ];

        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
            return paramsList.map((p) => {
                if (p.EntityName === 'MJ: Split Tests') {
                    return {
                        Success: true,
                        Results: [{
                            ID: SPLIT_TEST_ID,
                            Name: 'Hash Filter Canary',
                            Slug: 'hash-filter-canary',
                            Status: 'Running',
                            KillReason: null,
                            StartedAt: new Date(),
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
                        Results: [{ ID: AI_GOAL_ID, Name: 'Primary Gate', GoalRole: 'Primary', Direction: 'Maximize', Configuration: goalConfig }],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: true, Results: observations };
                }
                return { Success: true, Results: [] };
            }) as never;
        });
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView) {
            return { Success: true, Results: scores } as never;
        });

        const res = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID },
            { provider, user: caller, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        expect(res.Output?.LosingRuns.map((r) => r.ObservationID)).toEqual([OBS_2_ID]);
    });

    it('keeps fast failed Latency and zero-cost failed Cost runs out of conversions and in LosingRuns (Wave 2 PR-1)', async () => {
        const op = new TestingGetCanaryReportOperation();
        const provider = createReadOnlyProvider(true);
        const caller = makeUser('reader');
        const latencyGoalConfig = JSON.stringify({
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring',
            oracleScoring: { oracleType: 'Latency', passThreshold: 1000, direction: 'LowerIsBetter' },
        });
        const costGoalConfig = JSON.stringify({
            schemaVersion: 1,
            managedBy: 'AIExperimentScoring',
            oracleScoring: { oracleType: 'Cost', passThreshold: 0.05, direction: 'LowerIsBetter' },
        });
        const observations = [
            { ID: OBS_1_ID, SplitTestVariantID: VARIANT_A_ID, SplitTestAssignmentID: ASSIGN_1_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: OBS_1_ID, SamplingDisposition: 'Full Cohort', Status: 'Completed', ExposedAt: new Date(), CompletedAt: new Date('2026-12-22T01:00:00Z'), DurationMS: 450, CostUSD: 0.02, ErrorCode: null, Configuration: null },
            { ID: OBS_2_ID, SplitTestVariantID: VARIANT_B_ID, SplitTestAssignmentID: ASSIGN_2_ID, IsPrimarySubjectObservation: true, AgentRunID: null, PromptRunID: OBS_2_ID, SamplingDisposition: 'Full Cohort', Status: 'Failed', ExposedAt: new Date(), CompletedAt: new Date('2026-12-22T01:05:00Z'), DurationMS: 300, CostUSD: 0, ErrorCode: 'PROVIDER_TIMEOUT', Configuration: null },
        ];
        const scores = [
            { ID: SCORE_1_ID, ObservationID: OBS_1_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: ComputeScorerHash(AI_GOAL_ID, latencyGoalConfig), Status: 'Scored', Passed: true, Score: 0.985, ScoredAt: new Date() },
            { ID: SCORE_2_ID, ObservationID: OBS_2_ID, SplitTestGoalID: AI_GOAL_ID, ScorerHash: ComputeScorerHash(AI_GOAL_ID, latencyGoalConfig), Status: 'Scored', Passed: false, Score: 0, ScoredAt: new Date() },
            { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', ObservationID: OBS_1_ID, SplitTestGoalID: HUMAN_GOAL_ID, ScorerHash: ComputeScorerHash(HUMAN_GOAL_ID, costGoalConfig), Status: 'Scored', Passed: true, Score: 0.98, ScoredAt: new Date() },
            { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4', ObservationID: OBS_2_ID, SplitTestGoalID: HUMAN_GOAL_ID, ScorerHash: ComputeScorerHash(HUMAN_GOAL_ID, costGoalConfig), Status: 'Scored', Passed: false, Score: 0, ScoredAt: new Date() },
        ];

        vi.spyOn(RunView.prototype, 'RunViews').mockImplementation(async function (this: RunView, paramsList: RunViewParams[]) {
            return paramsList.map((p) => {
                if (p.EntityName === 'MJ: Split Tests') {
                    return {
                        Success: true,
                        Results: [{
                            ID: SPLIT_TEST_ID,
                            Name: 'Failed Execution Canary',
                            Slug: 'failed-execution-canary',
                            Status: 'Running',
                            KillReason: null,
                            StartedAt: new Date(),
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
                        Results: [
                            { ID: AI_GOAL_ID, Name: 'Latency Gate', GoalRole: 'Primary', Direction: 'Minimize', Configuration: latencyGoalConfig },
                            { ID: HUMAN_GOAL_ID, Name: 'Cost Gate', GoalRole: 'Secondary', Direction: 'Minimize', Configuration: costGoalConfig },
                        ],
                    };
                }
                if (p.EntityName === 'MJ: Split Test Run Observations') {
                    return { Success: true, Results: observations };
                }
                return { Success: true, Results: [] };
            }) as never;
        });
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async function (this: RunView) {
            return { Success: true, Results: scores } as never;
        });

        const res = await op.ExecuteServer(
            { SplitTestID: SPLIT_TEST_ID, DenominatorPolicy: 'Evaluated Only' },
            { provider, user: caller, emitProgress: () => undefined },
        );
        expect(res.Success).toBe(true);
        for (const goal of res.Output!.Goals) {
            const statA = goal.EvaluatedStats.find((s) => s.VariantID === VARIANT_A_ID)!;
            const statB = goal.EvaluatedStats.find((s) => s.VariantID === VARIANT_B_ID)!;
            expect(statA.EvaluatedDenominator).toBe(1);
            expect(statA.ConversionsCount).toBe(1);
            expect(statB.EvaluatedDenominator).toBe(1);
            expect(statB.ConversionsCount).toBe(0);
            expect(statB.ConversionRate).toBe(0);
            expect(Number(statB.BayesianProbBeatBest)).toBeLessThan(Number(statA.BayesianProbBeatBest));
        }
        expect(res.Output!.LosingRuns.map((r) => r.ObservationID)).toEqual([OBS_2_ID]);
        expect(res.Output!.LosingRuns[0].Passed).toBe(false);
        expect(res.Output!.LosingRuns[0].Score).toBe(0);
    });
});
