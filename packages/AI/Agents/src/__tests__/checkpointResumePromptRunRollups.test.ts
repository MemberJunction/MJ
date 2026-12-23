/**
 * Regression test for #6399 / F-1:
 * When `AgentRunInitializationHelper.RestorePausedRunFromCheckpoint` resumes a paused run by
 * `AgentRunID`, `RunawayCheckpointManager.resolveAgentRun` reloads the run and its steps from
 * the database. Because `MJAIAgentRunStepEntityExtended` no longer auto-loads full
 * `MJ: AI Prompt Runs` entities (and their heavyweight `Messages`/`Result` blobs) during step
 * hydration, checkpoint resume must batch-load lightweight `PromptRunSummary` rollup metrics
 * before calling `CalculateTokenStats` so pre-pause prompt, completion, cache, thinking, and
 * cost totals are preserved (both on resume and on subsequent finalization rollups).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    EntityInfo,
    LimitsConfigResolver,
    RunView,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    AttachRunawayCheckpointToRunData,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
    RUNAWAY_CHECKPOINT_SCHEMA_VERSION,
    type ExecuteAgentParams,
    type RunawayCheckpointState,
} from '@memberjunction/ai-core-plus';
import { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { AgentLimitsHelper } from '../helpers/limits/AgentLimitsHelper';
import { AgentRunInitializationHelper } from '../helpers/setup/AgentRunInitializationHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogErrorEx: vi.fn(),
        IsVerboseLoggingEnabled: vi.fn(() => false),
    };
});

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUB_RUN_ID = '22222222-2222-4222-8222-222222222222';
const PROMPT_RUN_1_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const COMPACTION_RUN_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const DECISION_RUN_ID = 'cccccccc-3333-4333-8333-333333333333';
const SUB_PROMPT_RUN_ID = 'dddddddd-4444-4444-8444-444444444444';

function makeEntityInfo(name: string, fields: string[]): EntityInfo {
    return new EntityInfo({
        Name: name,
        Fields: fields.map((field) => ({
            Name: field,
            Type: 'nvarchar',
            IsPrimaryKey: field === 'ID',
        })),
    });
}

const RUN_ENTITY_INFO = makeEntityInfo('MJ: AI Agent Runs', [
    'ID',
    'AgentID',
    'Agent',
    'UserID',
    'Status',
    'Data',
    'LastRunID',
    'PlanMode',
    'TotalTokensUsed',
    'TotalPromptTokensUsed',
    'TotalCompletionTokensUsed',
    'TotalCacheReadTokensUsed',
    'TotalCacheWriteTokensUsed',
    'TotalThinkingTokensUsed',
    'TotalCost',
]);

const STEP_ENTITY_INFO = makeEntityInfo('MJ: AI Agent Run Steps', [
    'ID',
    'AgentRunID',
    'StepNumber',
    'StepType',
    'StepName',
    'Status',
    'TargetLogID',
]);

const PROMPT_RUN_ENTITY_INFO = makeEntityInfo('MJ: AI Prompt Runs', [
    'ID',
    'TokensUsed',
    'TokensUsedRollup',
    'TokensPromptRollup',
    'TokensCompletionRollup',
    'TokensCacheReadRollup',
    'TokensCacheWriteRollup',
    'TokensThinkingRollup',
    'TotalCost',
]);

function makePromptRunEntity(values: {
    ID: string;
    TokensUsed: number;
    TokensUsedRollup: number;
    TokensPromptRollup: number;
    TokensCompletionRollup: number;
    TokensCacheReadRollup: number;
    TokensCacheWriteRollup: number;
    TokensThinkingRollup: number | null;
    TotalCost: number;
}): MJAIPromptRunEntity {
    const entity = new MJAIPromptRunEntity(PROMPT_RUN_ENTITY_INFO);
    entity.ID = values.ID;
    entity.TokensUsed = values.TokensUsed;
    entity.TokensUsedRollup = values.TokensUsedRollup;
    entity.TokensPromptRollup = values.TokensPromptRollup;
    entity.TokensCompletionRollup = values.TokensCompletionRollup;
    entity.TokensCacheReadRollup = values.TokensCacheReadRollup;
    entity.TokensCacheWriteRollup = values.TokensCacheWriteRollup;
    entity.TokensThinkingRollup = values.TokensThinkingRollup;
    entity.TotalCost = values.TotalCost;
    return entity;
}

describe('Checkpoint resume prompt-run rollup hydration (#6399 / F-1)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('preserves pre-pause prompt, completion, cache, thinking, and cost totals via one batched simple RunView without loading full MJ: AI Prompt Runs blobs', async () => {
        const checkpoint: RunawayCheckpointState = {
            SchemaVersion: RUNAWAY_CHECKPOINT_SCHEMA_VERSION,
            CheckpointID: 'cp-rollup-1',
            AgentRunID: RUN_ID,
            AgentID: 'agent-1',
            AgentName: 'TestAgent',
            UserID: 'user-1',
            RoutineID: null,
            PausedAtISO: '2026-12-22T00:00:00.000Z',
            PausedAtMs: 1_700_000_000_000,
            PauseReason: 'ManualPause',
            Summary: 'Paused mid-run',
            CompletedStepCount: 3,
            CompletedStepIDs: ['step-p1', 'step-c1', 'step-d1'],
            CompletedPromptTurns: 1,
            CompletedNodeIDs: [],
            ConversationMessages: [],
            InFlightPayload: null,
            Scratchpad: { notes: '', tasks: [] },
            NextStepSummary: null,
            Evidence: { RecentStepSummaries: [] },
            CumulativeLedger: {
                RunCostUsd: 0.135,
                RunWallClockMs: 5000,
                RunTokens: 1650,
                RoutineCostUsd: 0.135,
                RoutineWallClockMs: 5000,
                UserDailyCostUsd: 0.135,
                UserDailyWallClockMs: 5000,
                PausedWallClockMs: 0,
                PausedIntervals: [],
                DayBucketUTC: '2026-12-22',
                DayBoundaryTimezone: 'UTC',
                CostEvents: [],
                DayCostBaselines: {},
                AsOfISO: '2026-12-22T00:00:00.000Z',
            },
            HumanApproval: { Status: 'Approved' },
        };

        const runRows = new Map<string, Record<string, unknown>>([
            [
                RUN_ID,
                {
                    ID: RUN_ID,
                    AgentID: 'agent-1',
                    Agent: 'TestAgent',
                    UserID: 'user-1',
                    Status: 'Paused',
                    Data: AttachRunawayCheckpointToRunData(null, checkpoint),
                },
            ],
            [
                SUB_RUN_ID,
                {
                    ID: SUB_RUN_ID,
                    AgentID: 'sub-agent-1',
                    Agent: 'SubAgent',
                    UserID: 'user-1',
                    Status: 'Completed',
                    Data: null,
                },
            ],
        ]);

        const stepRowsByRunId = new Map<string, Array<Record<string, unknown>>>([
            [
                RUN_ID,
                [
                    {
                        ID: 'step-p1',
                        AgentRunID: RUN_ID,
                        StepNumber: 1,
                        StepType: 'Prompt',
                        StepName: 'Prompt 1',
                        Status: 'Completed',
                        TargetLogID: PROMPT_RUN_1_ID,
                    },
                    {
                        ID: 'step-c1',
                        AgentRunID: RUN_ID,
                        StepNumber: 2,
                        StepType: 'Compaction',
                        StepName: 'Compaction 1',
                        Status: 'Completed',
                        TargetLogID: COMPACTION_RUN_ID,
                    },
                    {
                        ID: 'step-d1',
                        AgentRunID: RUN_ID,
                        StepNumber: 3,
                        StepType: 'Decision',
                        StepName: 'Decision 1',
                        Status: 'Completed',
                        TargetLogID: DECISION_RUN_ID,
                    },
                    {
                        ID: 'step-s1',
                        AgentRunID: RUN_ID,
                        StepNumber: 4,
                        StepType: 'Sub-Agent',
                        StepName: 'Sub-Agent 1',
                        Status: 'Completed',
                        TargetLogID: SUB_RUN_ID,
                    },
                ],
            ],
            [
                SUB_RUN_ID,
                [
                    {
                        ID: 'step-sub-p1',
                        AgentRunID: SUB_RUN_ID,
                        StepNumber: 1,
                        StepType: 'Prompt',
                        StepName: 'Sub Prompt 1',
                        Status: 'Completed',
                        TargetLogID: SUB_PROMPT_RUN_ID,
                    },
                ],
            ],
        ]);

        // Return uppercase IDs (SQL Server style) to verify case-insensitive UUID matching.
        const promptRunSummaryRows = [
            {
                ID: PROMPT_RUN_1_ID.toUpperCase(),
                TokensUsed: 900,
                TotalCost: 0.08,
                TokensUsedRollup: 1000,
                TokensPromptRollup: 700,
                TokensCompletionRollup: 300,
                TokensCacheReadRollup: 120,
                TokensCacheWriteRollup: 40,
                TokensThinkingRollup: 55,
            },
            {
                ID: COMPACTION_RUN_ID.toUpperCase(),
                TokensUsed: 250,
                TotalCost: 0.02,
                TokensUsedRollup: 250,
                TokensPromptRollup: 200,
                TokensCompletionRollup: 50,
                TokensCacheReadRollup: 10,
                TokensCacheWriteRollup: 5,
                TokensThinkingRollup: null,
            },
            {
                ID: DECISION_RUN_ID.toUpperCase(),
                TokensUsed: 150,
                TotalCost: 0.015,
                TokensUsedRollup: 150,
                TokensPromptRollup: 100,
                TokensCompletionRollup: 50,
                TokensCacheReadRollup: 0,
                TokensCacheWriteRollup: 0,
                TokensThinkingRollup: 15,
            },
            {
                ID: SUB_PROMPT_RUN_ID.toUpperCase(),
                TokensUsed: 200,
                TotalCost: 0.02,
                TokensUsedRollup: 200,
                TokensPromptRollup: 150,
                TokensCompletionRollup: 50,
                TokensCacheReadRollup: 30,
                TokensCacheWriteRollup: 10,
                TokensThinkingRollup: 20,
            },
        ];

        const fullPromptRunLoads: string[] = [];
        const promptRunViewCalls: RunViewParams[] = [];

        const runViewFn = vi.fn(async (params: RunViewParams, _contextUser?: UserInfo): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: AI Agent Run Steps') {
                const match = /AgentRunID='([^']+)'/.exec(params.ExtraFilter ?? '');
                const rows = (match ? stepRowsByRunId.get(match[1]) : undefined) ?? [];
                const entities: MJAIAgentRunStepEntityExtended[] = [];
                for (const row of rows) {
                    const step = await fakeProvider.GetEntityObject<MJAIAgentRunStepEntityExtended>('MJ: AI Agent Run Steps');
                    await step.LoadFromData(row);
                    entities.push(step);
                }
                return {
                    Success: true,
                    Results: entities,
                    UserViewRunID: '',
                    RowCount: entities.length,
                    TotalRowCount: entities.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            }
            if (params.EntityName === 'MJ: AI Prompt Runs') {
                promptRunViewCalls.push(params);
                const filter = params.ExtraFilter ?? '';
                const matched = promptRunSummaryRows.filter((row) =>
                    filter.toLowerCase().includes(row.ID.toLowerCase())
                );
                return {
                    Success: true,
                    Results: matched,
                    UserViewRunID: '',
                    RowCount: matched.length,
                    TotalRowCount: matched.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                };
            }
            return {
                Success: true,
                Results: [],
                UserViewRunID: '',
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            };
        });

        const wireProvider = (entity: MJAIAgentRunEntityExtended | MJAIAgentRunStepEntityExtended): void => {
            Object.defineProperty(entity, 'ProviderToUse', { value: fakeProvider, configurable: true });
            Object.defineProperty(entity, 'RunViewProviderToUse', { value: fakeProvider, configurable: true });
        };

        const fakeProvider = {
            ProviderType: 'Database',
            RunView: runViewFn,
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: AI Agent Runs') {
                    const run = new MJAIAgentRunEntityExtended(RUN_ENTITY_INFO);
                    wireProvider(run);
                    run.Load = vi.fn(async (id: string) => {
                        const row = [...runRows.entries()].find(([k]) => UUIDsEqual(k, id))?.[1];
                        if (!row) return false;
                        return await run.LoadFromData(row);
                    });
                    run.Save = vi.fn(async () => true);
                    return run;
                }
                if (entityName === 'MJ: AI Agent Run Steps') {
                    const step = new MJAIAgentRunStepEntityExtended(STEP_ENTITY_INFO);
                    wireProvider(step);
                    return step;
                }
                if (entityName === 'MJ: AI Prompt Runs') {
                    fullPromptRunLoads.push(entityName);
                    throw new Error('Unexpected full MJ: AI Prompt Runs entity load during checkpoint resume');
                }
                throw new Error(`Unexpected entity requested in test: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const initHelper = new AgentRunInitializationHelper();
        const limitsHelper = new AgentLimitsHelper();
        const ctx = CreateMockAgentRunContext({
            ActiveBudgets: LimitsConfigResolver.Resolve().Limits.Budgets,
        });
        ctx.Hooks.FlushPendingCheckpointPersistence = vi.fn(async () => null);
        ctx.Hooks.CalculateTokenStats = () => limitsHelper.CalculateTokenStats(ctx);
        ctx.Hooks.ValidatedRunScope = vi.fn(() => undefined);
        ctx.Hooks.RegisterActiveRunForCooperativePause = vi.fn();
        ctx.Hooks.ResolvePlanModeGate = vi.fn(async () => ({ active: false, approved: false }));

        const params: ExecuteAgentParams = {
            agent: {
                ID: 'agent-1',
                Name: 'TestAgent',
                RequirePlanMode: false,
                SupportsPlanMode: false,
            } as MJAIAgentEntityExtended,
            conversationMessages: [],
            resumeCheckpointRunId: RUN_ID,
            provider: fakeProvider,
        };

        await initHelper.RestorePausedRunFromCheckpoint(ctx, params, fakeProvider);

        // No full MJ: AI Prompt Runs entity object loads occurred.
        expect(fullPromptRunLoads).toHaveLength(0);

        // Exactly one batched simple RunView fetched only the rollup and cost fields (no Messages/Result).
        expect(promptRunViewCalls).toHaveLength(1);
        expect(promptRunViewCalls[0].ResultType).toBe('simple');
        expect(promptRunViewCalls[0].Fields).toEqual([
            'ID',
            'TokensUsed',
            'TotalCost',
            'TokensUsedRollup',
            'TokensPromptRollup',
            'TokensCompletionRollup',
            'TokensCacheReadRollup',
            'TokensCacheWriteRollup',
            'TokensThinkingRollup',
        ]);
        expect(promptRunViewCalls[0].Fields).not.toContain('Messages');
        expect(promptRunViewCalls[0].Fields).not.toContain('Result');
        expect(promptRunViewCalls[0].IgnoreMaxRows).toBe(true);

        // Reloaded steps never expose a partially loaded saveable PromptRun entity.
        for (const step of ctx.AgentRun.Steps) {
            expect(step.PromptRun).toBeUndefined();
        }
        expect(ctx.AgentRun.Steps[0].PromptRunSummary?.TokensPromptRollup).toBe(700);
        expect(ctx.AgentRun.Steps[1].PromptRunSummary?.TokensPromptRollup).toBe(200);
        expect(ctx.AgentRun.Steps[2].PromptRunSummary?.TokensPromptRollup).toBe(100);
        expect(ctx.AgentRun.Steps[3].SubAgentRun?.Steps[0].PromptRunSummary?.TokensPromptRollup).toBe(150);

        // Pre-pause root-level rollup breakdown is preserved across all six columns + cost.
        // Note: Sub-Agent step totals are read from SubAgentRun.Total* columns (rolled up separately).
        const resumedStats = limitsHelper.CalculateTokenStats(ctx);
        expect(resumedStats.PromptTokens).toBe(1000); // 700 + 200 + 100
        expect(resumedStats.CompletionTokens).toBe(400); // 300 + 50 + 50
        expect(resumedStats.CacheReadTokens).toBe(130); // 120 + 10 + 0
        expect(resumedStats.CacheWriteTokens).toBe(45); // 40 + 5 + 0
        expect(resumedStats.ThinkingTokens).toBe(70); // 55 + 0 (null) + 15
        // Step TotalTokens = 1000 + 250 + 150 = 1400; ledger RunTokens = 1650 => PriorNonStepTokensUsed = 250
        expect(ctx.PriorNonStepTokensUsed).toBe(250);
        expect(resumedStats.TotalTokens).toBe(1650);
        expect(resumedStats.TotalCost).toBeCloseTo(0.135, 6);

        // Adding a post-resume live Prompt step sums both pre-pause PromptRunSummary and post-resume PromptRun.
        const postResumeStep = new MJAIAgentRunStepEntityExtended(STEP_ENTITY_INFO);
        postResumeStep.ID = 'step-post-resume';
        postResumeStep.StepType = 'Prompt';
        postResumeStep.PromptRun = makePromptRunEntity({
            ID: 'eeeeeeee-5555-4555-8555-555555555555',
            TokensUsed: 500,
            TokensUsedRollup: 500,
            TokensPromptRollup: 350,
            TokensCompletionRollup: 150,
            TokensCacheReadRollup: 25,
            TokensCacheWriteRollup: 10,
            TokensThinkingRollup: 30,
            TotalCost: 0.05,
        });
        ctx.AgentRun.Steps.push(postResumeStep);

        const finalStats = limitsHelper.CalculateTokenStats(ctx);
        ctx.BudgetTracker.ApplyTokenStatsToRun(ctx.AgentRun, finalStats);

        expect(ctx.AgentRun.TotalPromptTokensUsed).toBe(1350); // 1000 + 350
        expect(ctx.AgentRun.TotalCompletionTokensUsed).toBe(550); // 400 + 150
        expect(ctx.AgentRun.TotalCacheReadTokensUsed).toBe(155); // 130 + 25
        expect(ctx.AgentRun.TotalCacheWriteTokensUsed).toBe(55); // 45 + 10
        expect(ctx.AgentRun.TotalThinkingTokensUsed).toBe(100); // 70 + 30
        expect(ctx.AgentRun.TotalTokensUsed).toBe(2150); // 1650 + 500
        expect(ctx.AgentRun.TotalCost).toBeCloseTo(0.185, 6); // 0.135 + 0.05
    });
});
