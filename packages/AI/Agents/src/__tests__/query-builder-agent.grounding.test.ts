/**
 * Tests for QueryBuilderAgent execution-grounding enforcement (`query-builder-grounding.ts`
 * and `QueryBuilderAgent.validateChatNextStep` / `validateSuccessNextStep`).
 *
 * Ensures Query Builder and Query Strategist cannot emit populated Data Artifact rows unless
 * the current turn executed at least one succeeded, non-synthetic database query action with
 * non-empty results, and blocks `FROM (VALUES ...)` / literal-only placeholder SQL.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import type {
    AgentChatMessage,
    AgentConfiguration,
    AIPromptParams,
    AIPromptRunResult,
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
    MJAIPromptEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { AgentRunner } from '../AgentRunner';
import { AgentMessagingHelper } from '../helpers/messaging/AgentMessagingHelper';
import { AgentPayloadHelper } from '../helpers/payload/AgentPayloadHelper';
import { AgentPromptExecutionHelper } from '../helpers/prompt/AgentPromptExecutionHelper';
import { AgentPromptHelper } from '../helpers/prompt/AgentPromptHelper';
import { AgentStepExecutionHelper } from '../helpers/steps/AgentStepExecutionHelper';
import { AgentRelatedSubAgentAndTaskGraphHelper } from '../helpers/subagents/AgentRelatedSubAgentAndTaskGraphHelper';
import { AgentSubAgentExecutionHelper } from '../helpers/subagents/AgentSubAgentExecutionHelper';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import type { AgentRunContext } from '../helpers/AgentRunContext';
import { PayloadManager } from '../PayloadManager';
import { QueryBuilderAgent } from '../query-builder-agent';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import {
    ExtractTurnQueryExecutions,
    ResolveTurnStartPayload,
    ValidateQueryBuilderPayloadGrounding,
} from '../query-builder-grounding';

const testPayloadManager = new PayloadManager();

function applyTestTurnPayload<P>(currentPayload: P, nextStep: BaseAgentNextStep<P>): P {
    if (!nextStep.payloadChangeRequest || nextStep.newPayload !== undefined) {
        return currentPayload;
    }
    const base = nextStep.artifactDirective?.behavior === 'create-new' ? ({} as P) : currentPayload;
    return testPayloadManager.ApplyAgentChangeRequest<P>(base, nextStep.payloadChangeRequest).result;
}

class TestableQueryBuilderAgent extends QueryBuilderAgent {
    public async RunValidateChatNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended,
        chatHandlingOption?: MJAIAgentEntity['ChatHandlingOption']
    ): Promise<BaseAgentNextStep<P>> {
        // Mirror ExecutePromptStep, which applies payloadChangeRequest onto currentPayload before ValidateNextStep
        const effectivePayload = applyTestTurnPayload(currentPayload, nextStep);
        return this.validateChatNextStep(params, nextStep, effectivePayload, agentRun, currentStep, chatHandlingOption);
    }

    public async RunValidateSuccessNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        // Mirror ExecutePromptStep, which builds the completion draft payload before ValidateNextStep
        const effectivePayload = applyTestTurnPayload(currentPayload, nextStep);
        return this.validateSuccessNextStep(params, nextStep, effectivePayload, agentRun, currentStep);
    }

    public GetRunContextForTest(): AgentRunContext {
        return this.getRunContext();
    }
}

function stubProvider(platformKey: 'sqlserver' | 'postgresql'): void {
    vi.spyOn(BaseEntity, 'Provider', 'get').mockReturnValue(
        { PlatformKey: platformKey } as unknown as ReturnType<typeof BaseEntity.Provider>
    );
}

function makeActionStep(options: {
    id: string;
    actionName: string;
    success: boolean;
    querySql?: string;
    rowCount?: number;
    results?: Record<string, unknown>[];
    outputSuccess?: boolean;
}): MJAIAgentRunStepEntityExtended {
    const params: Array<{ Name: string; Value: unknown; Type: string }> = [];
    if (options.rowCount !== undefined) {
        params.push({ Name: 'RowCount', Value: options.rowCount, Type: 'Output' });
    }
    if (options.results !== undefined) {
        params.push({ Name: 'Results', Value: options.results, Type: 'Output' });
    }
    return {
        ID: options.id,
        StepType: 'Actions',
        StepName: `Execute Action: ${options.actionName}`,
        Success: options.success,
        InputData: JSON.stringify({
            actionName: options.actionName,
            actionParams: options.querySql !== undefined ? { Query: options.querySql } : {},
        }),
        OutputData: JSON.stringify({
            actionResult: {
                success: options.outputSuccess ?? options.success,
                resultCode: options.success ? 'SUCCESS' : 'PERMISSION_DENIED',
                parameters: params,
            },
        }),
    } as unknown as MJAIAgentRunStepEntityExtended;
}

function makeSubAgentStep(
    id: string,
    childRun: MJAIAgentRunEntityExtended
): MJAIAgentRunStepEntityExtended {
    return {
        ID: id,
        StepType: 'Sub-Agent',
        StepName: 'Execute Sub-Agent: Query Strategist',
        Success: true,
        SubAgentRun: childRun,
    } as unknown as MJAIAgentRunStepEntityExtended;
}

function makeChatStep(id: string): MJAIAgentRunStepEntityExtended {
    return {
        ID: id,
        StepType: 'Chat',
        StepName: 'Chat Response',
        Success: true,
    } as unknown as MJAIAgentRunStepEntityExtended;
}

function makeRun(
    id: string,
    steps: MJAIAgentRunStepEntityExtended[],
    payloadAtStart?: Record<string, unknown> | null
): MJAIAgentRunEntityExtended {
    if (payloadAtStart !== undefined && payloadAtStart !== null && steps.length > 0 && !steps[0].PayloadAtStart) {
        steps[0].PayloadAtStart = JSON.stringify(payloadAtStart);
    }
    return {
        ID: id,
        Steps: steps,
    } as unknown as MJAIAgentRunEntityExtended;
}

function makeParams(maxRetries = 3): ExecuteAgentParams {
    return {
        agent: {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Query Builder',
            ChatHandlingOption: null,
            FinalPayloadValidation: null,
            FinalPayloadValidationMaxRetries: maxRetries,
        },
        conversationMessages: [],
    } as unknown as ExecuteAgentParams;
}

function makeResultNextStep(
    rows: Record<string, unknown>[],
    sql: string,
    step: 'Chat' | 'Success' = 'Chat'
): BaseAgentNextStep<Record<string, unknown>> {
    return {
        step,
        terminate: step === 'Success',
        payloadChangeRequest: {
            replaceElements: {
                source: 'query',
                title: 'Regional Summary',
                plan: '## Overview\n\nSummary.',
                columns: [
                    { field: 'Status', displayName: 'Status' },
                    { field: 'Count', displayName: 'Count' },
                ],
                rows,
                metadata: {
                    sql,
                    rowCount: rows.length,
                    executionTimeMs: 28,
                },
            },
        },
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('QueryBuilderAgent execution-grounding guard', () => {
    it('blocks fabricated rows when all Run Ad-hoc Query steps failed (PERMISSION_DENIED) and retries until Failed', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const failedStep = makeActionStep({
            id: 'a0000001-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_unregistered_summary',
        });
        const currentStep = makeChatStep('a0000001-0000-4000-8000-000000000099');
        const run = makeRun('b0000001-0000-4000-8000-000000000001', [failedStep, currentStep], {});
        const params = makeParams(2);

        const fabricatedNextStep = makeResultNextStep(
            [{ Status: 'Renewed', Count: 22 }, { Status: 'New', Count: 10 }],
            `SELECT Status, Count FROM (VALUES ('Renewed', 22), ('New', 10)) AS t(Status, Count)`
        );

        const attempt1 = await agent.RunValidateChatNextStep(params, fabricatedNextStep, {}, run, currentStep);
        expect(attempt1.step).toBe('Retry');
        expect(attempt1.terminate).toBe(false);
        expect(attempt1.newPayload).toEqual({});
        expect(attempt1.payloadChangeRequest).toBeUndefined();
        expect(attempt1.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
        expect(attempt1.retryInstructions).toContain('Retry attempt 1 of 2');
        expect(currentStep.FinalPayloadValidationResult).toBe('Retry');
        expect(currentStep.FinalPayloadValidationMessages).toContain('synthetic literal/VALUES');

        const attempt2 = await agent.RunValidateChatNextStep(params, fabricatedNextStep, {}, run, currentStep);
        expect(attempt2.step).toBe('Failed');
        expect(attempt2.terminate).toBe(true);
        expect(attempt2.newPayload).toEqual({});
        expect(attempt2.message).toContain('Maximum query grounding retries (2) exceeded');
        expect(currentStep.FinalPayloadValidationResult).toBe('Fail');
    });

    it('blocks fabricated rows even when metadata.sql looks valid if zero queries succeeded', async () => {
        stubProvider('sqlserver');
        const agent = new TestableQueryBuilderAgent();
        const failedStep = makeActionStep({
            id: 'a0000002-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT Status, COUNT(*) AS Count FROM dbo.vwOrders GROUP BY Status',
        });
        const currentStep = makeChatStep('a0000002-0000-4000-8000-000000000099');
        const run = makeRun('b0000002-0000-4000-8000-000000000001', [failedStep, currentStep], {});

        const nextStep = makeResultNextStep(
            [{ Status: 'Shipped', Count: 15 }],
            'SELECT Status, COUNT(*) AS Count FROM dbo.vwOrders GROUP BY Status'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, currentStep);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('blocks cheating the execution check with a succeeded FROM (VALUES ...) ad-hoc query', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const syntheticStep = makeActionStep({
            id: 'a0000003-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: `SELECT * FROM (VALUES ('Renewed', 22), ('New', 10)) AS v(status, cnt)`,
            rowCount: 2,
        });
        const currentStep = makeChatStep('a0000003-0000-4000-8000-000000000099');
        const run = makeRun('b0000003-0000-4000-8000-000000000001', [syntheticStep, currentStep], {});

        // Even if metadata.sql claims a real view, the only executed query was synthetic VALUES-only
        const nextStep = makeResultNextStep(
            [{ Status: 'Renewed', Count: 22 }],
            'SELECT status, COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY status'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, currentStep);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
        expect(result.retryInstructions).toContain('synthetic literal/VALUES');
    });

    it('blocks emitting non-empty rows when every succeeded query returned 0 rows', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const emptyStep = makeActionStep({
            id: 'a0000004-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: `SELECT country, COUNT(*) AS cnt FROM sales."vwOrders" WHERE country = 'AQ' GROUP BY country`,
            rowCount: 0,
            results: [],
        });
        const currentStep = makeChatStep('a0000004-0000-4000-8000-000000000099');
        const run = makeRun('b0000004-0000-4000-8000-000000000001', [emptyStep, currentStep], {});

        const nextStep = makeResultNextStep(
            [{ Status: 'AQ', Count: 3 }],
            `SELECT country, COUNT(*) AS cnt FROM sales."vwOrders" WHERE country = 'AQ' GROUP BY country`
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, currentStep);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('ALL_QUERIES_RETURNED_EMPTY');
    });

    it('allows honest empty-row responses when a query failed or returned 0 rows', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const failedStep = makeActionStep({
            id: 'a0000005-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_missing',
        });
        const currentStep = makeChatStep('a0000005-0000-4000-8000-000000000099');
        const run = makeRun('b0000005-0000-4000-8000-000000000001', [failedStep, currentStep], {});

        const honestEmptyNextStep = makeResultNextStep([], '');
        const result = await agent.RunValidateChatNextStep(makeParams(), honestEmptyNextStep, {}, run, currentStep);
        expect(result.step).toBe('Chat');
    });

    it('allows grounded results backed by a succeeded Run Ad-hoc Query on a real entity view', async () => {
        stubProvider('sqlserver');
        const agent = new TestableQueryBuilderAgent();
        const goodStep = makeActionStep({
            id: 'a0000006-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT Status, COUNT(*) AS Count FROM [__mj].vwAIAgentRuns GROUP BY Status',
            rowCount: 2,
        });
        const currentStep = makeChatStep('a0000006-0000-4000-8000-000000000099');
        const run = makeRun('b0000006-0000-4000-8000-000000000001', [goodStep, currentStep], {});

        const nextStep = makeResultNextStep(
            [{ Status: 'Completed', Count: 18 }, { Status: 'Failed', Count: 2 }],
            'SELECT Status, COUNT(*) AS Count FROM [__mj].vwAIAgentRuns GROUP BY Status'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, currentStep);
        expect(result.step).toBe('Chat');
        expect(result.newPayload).toBeDefined();
    });

    it('allows grounded results backed by Run Stored Query and {{query:"..."}} composition SQL', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const storedStep = makeActionStep({
            id: 'a0000007-0000-4000-8000-000000000001',
            actionName: 'Run Stored Query',
            success: true,
            rowCount: 3,
        });
        const currentStep = makeChatStep('a0000007-0000-4000-8000-000000000099');
        const run = makeRun('b0000007-0000-4000-8000-000000000001', [storedStep, currentStep], {});

        const nextStep = makeResultNextStep(
            [{ Region: 'West', Revenue: 120000 }],
            'SELECT * FROM {{query:"Sales/Regional Revenue"}}'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, currentStep);
        expect(result.step).toBe('Chat');
    });

    it('recognizes succeeded queries inside a child SubAgentRun (including past the child trailing Chat step)', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const childQueryStep = makeActionStep({
            id: 'a0000008-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT "Name", COUNT(*) AS cnt FROM "__mj"."vwAIAgents" GROUP BY "Name"',
            rowCount: 4,
        });
        const childTrailingChat = makeChatStep('a0000008-0000-4000-8000-000000000002');
        const childRun = makeRun('b0000008-0000-4000-8000-000000000002', [childQueryStep, childTrailingChat], {});

        const subAgentStep = makeSubAgentStep('a0000008-0000-4000-8000-000000000003', childRun);
        const parentStep = makeChatStep('a0000008-0000-4000-8000-000000000099');
        const parentRun = makeRun('b0000008-0000-4000-8000-000000000001', [subAgentStep, parentStep], {});

        const nextStep = makeResultNextStep(
            [{ Name: 'Sage', cnt: 12 }],
            'SELECT "Name", COUNT(*) AS cnt FROM "__mj"."vwAIAgents" GROUP BY "Name"'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, parentRun, parentStep);
        expect(result.step).toBe('Chat');
    });

    it('blocks parent Query Builder when its child Query Strategist failed all queries', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const childFailedStep = makeActionStep({
            id: 'a0000009-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM custom.mv_denied',
        });
        const childRun = makeRun('b0000009-0000-4000-8000-000000000002', [childFailedStep], {});
        const subAgentStep = makeSubAgentStep('a0000009-0000-4000-8000-000000000003', childRun);
        const parentStep = makeChatStep('a0000009-0000-4000-8000-000000000099');
        const parentRun = makeRun('b0000009-0000-4000-8000-000000000001', [subAgentStep, parentStep], {});

        const nextStep = makeResultNextStep(
            [{ Label: 'Fake', Count: 99 }],
            'SELECT "Label", "Count" FROM custom."vwAllowed"'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, parentRun, parentStep);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('allows plan-only payloads, live User View payloads, and unchanged carry-forward follow-ups', async () => {
        stubProvider('sqlserver');
        const agent = new TestableQueryBuilderAgent();
        const currentStep = makeChatStep('a0000010-0000-4000-8000-000000000099');

        // 1. Plan-only payload (rows: [])
        const planRun = makeRun('b0000010-0000-4000-8000-000000000001', [currentStep], {});
        const planStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Proposed Plan',
                    plan: '## Overview\n\nPlan text.',
                    columns: [],
                    rows: [],
                    metadata: {},
                },
            },
        };
        expect((await agent.RunValidateChatNextStep(makeParams(), planStep, {}, planRun, currentStep)).step).toBe('Chat');

        // 2. Live User View payload (source: 'view', no rows)
        const viewStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'view',
                    title: 'Active Accounts',
                    plan: '## Overview\n\nLive view.',
                    userViewId: 'c0000001-0000-4000-8000-000000000001',
                    userViewEntityName: 'Accounts',
                },
            },
        };
        expect((await agent.RunValidateChatNextStep(makeParams(), viewStep, {}, planRun, currentStep)).step).toBe('Chat');

        // 3. Follow-up turn renaming title while carrying forward previously verified rows unchanged
        const existingPayload = {
            source: 'query',
            title: 'Old Title',
            plan: '## Overview\n\nVerified in Turn 1.',
            columns: [{ field: 'Status', displayName: 'Status' }],
            rows: [{ Status: 'Completed', Count: 18 }],
            metadata: { sql: 'SELECT Status, COUNT(*) AS Count FROM [__mj].vwAIAgentRuns GROUP BY Status' },
        };
        const followUpStep = makeChatStep('a0000010-0000-4000-8000-000000000100');
        const followUpRun = makeRun('b0000010-0000-4000-8000-000000000002', [followUpStep], existingPayload);
        const titleOnlyStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                updateElements: {
                    title: 'Updated Title',
                },
            },
        };
        expect(
            (await agent.RunValidateChatNextStep(makeParams(), titleOnlyStep, existingPayload, followUpRun, followUpStep)).step
        ).toBe('Chat');
    });

    it('stops at a prior Chat step so Turn 1 query success cannot excuse Turn 2 fabricated rows', async () => {
        stubProvider('sqlserver');
        const agent = new TestableQueryBuilderAgent();
        const turn1Query = makeActionStep({
            id: 'a0000011-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT Name FROM [__mj].vwAIAgents',
            rowCount: 5,
        });
        const turn1Chat = makeChatStep('a0000011-0000-4000-8000-000000000002');
        const turn2FailedQuery = makeActionStep({
            id: 'a0000011-0000-4000-8000-000000000003',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM dbo.vwSecret',
        });
        const turn2Chat = makeChatStep('a0000011-0000-4000-8000-000000000099');
        const run = makeRun(
            'b0000011-0000-4000-8000-000000000001',
            [turn1Query, turn1Chat, turn2FailedQuery, turn2Chat],
            {}
        );

        const nextStep = makeResultNextStep(
            [{ Secret: 'Fabricated', Count: 99 }],
            'SELECT Secret, Count FROM dbo.vwSecret'
        );

        const result = await agent.RunValidateChatNextStep(makeParams(), nextStep, {}, run, turn2Chat);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('enforces the same grounding guard on validateSuccessNextStep and multi-table payloads', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const goodStep = makeActionStep({
            id: 'a0000012-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT region, SUM(total) AS rev FROM sales."vwOrders" GROUP BY region',
            rowCount: 2,
        });
        const currentStep = makeChatStep('a0000012-0000-4000-8000-000000000099');
        const run = makeRun('b0000012-0000-4000-8000-000000000001', [goodStep, currentStep], {});

        const multiTableNextStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Success',
            terminate: true,
            payloadChangeRequest: {
                replaceElements: {
                    title: 'Sales Dashboard',
                    plan: '## Overview\n\nMulti-table.',
                    tables: [
                        {
                            name: 'real_region',
                            columns: [{ field: 'region', displayName: 'Region' }],
                            rows: [{ region: 'West', rev: 100 }],
                            metadata: { sql: 'SELECT region, SUM(total) AS rev FROM sales."vwOrders" GROUP BY region' },
                        },
                        {
                            name: 'fabricated_tab',
                            columns: [{ field: 'tier', displayName: 'Tier' }],
                            rows: [{ tier: 'Gold', cnt: 50 }],
                            metadata: { sql: `SELECT * FROM (VALUES ('Gold', 50)) AS t(tier, cnt)` },
                        },
                    ],
                },
            },
        };

        const result = await agent.RunValidateSuccessNextStep(makeParams(), multiTableNextStep, {}, run, currentStep);
        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
        expect(result.retryInstructions).toContain('fabricated_tab');
    });

    it('catches rows smuggled into currentPayload earlier in the run when PayloadAtStart had no rows', () => {
        const dialect = ClientClauseScreen.DialectFor({ PlatformKey: 'postgresql' });
        const smuggledPayload = {
            source: 'query',
            title: 'Smuggled',
            plan: '## Overview',
            rows: [{ Label: 'Invented', Count: 42 }],
            metadata: { sql: 'SELECT label, cnt FROM sales."vwOrders"' },
        };
        const run = makeRun('b0000013-0000-4000-8000-000000000001', [], {});
        const passthroughStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
        };

        const validation = ValidateQueryBuilderPayloadGrounding(
            smuggledPayload,
            smuggledPayload,
            passthroughStep,
            run,
            null,
            dialect,
            {}
        );
        expect(validation.Valid).toBe(false);
        expect(validation.Code).toBe('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('handles UUID case differences when skipping currentStepId in ExtractTurnQueryExecutions', () => {
        const dialect = ClientClauseScreen.DialectFor({ PlatformKey: 'postgresql' });
        const step = makeActionStep({
            id: 'a0000014-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT * FROM sales."vwOrders"',
            rowCount: 1,
        });
        const run = makeRun('b0000014-0000-4000-8000-000000000001', [step], {});

        // Upper-case UUID must match lower-case step ID via UUIDsEqual
        const skipped = ExtractTurnQueryExecutions(run, 'A0000014-0000-4000-8000-000000000001', dialect);
        expect(skipped).toHaveLength(0);

        const kept = ExtractTurnQueryExecutions(run, 'A0000014-0000-4000-8000-000000000099', dialect);
        expect(kept).toHaveLength(1);
        expect(kept[0].RowCount).toBe(1);
        expect(kept[0].IsSyntheticSQL).toBe(false);
    });

    it('validates HandleSingleSubAgentChatStep when currentStep IS the Sub-Agent step itself and forwards chatHandlingOption', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const childQueryStep = makeActionStep({
            id: 'a0000015-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"',
            rowCount: 3,
        });
        const childTrailingChat = makeChatStep('a0000015-0000-4000-8000-000000000002');
        const childRun = makeRun('b0000015-0000-4000-8000-000000000002', [childQueryStep, childTrailingChat], {});

        const subAgentStep = makeSubAgentStep('a0000015-0000-4000-8000-000000000003', childRun);
        const parentRun = makeRun('b0000015-0000-4000-8000-000000000001', [subAgentStep], {});
        const mergedPayload = {
            source: 'query',
            title: 'Orders by Status',
            plan: '## Overview',
            rows: [{ Status: 'Shipped', cnt: 12 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const chatStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: true,
            newPayload: mergedPayload,
        };

        // HandleSingleSubAgentChatStep passes subAgentStep as currentStep!
        const allowed = await agent.RunValidateChatNextStep(makeParams(), chatStep, mergedPayload, parentRun, subAgentStep);
        expect(allowed.step).toBe('Chat');

        // Forwarding the 6th chatHandlingOption parameter ('Retry') must remap via super.validateChatNextStep
        const remapped = await agent.RunValidateChatNextStep(
            makeParams(),
            chatStep,
            mergedPayload,
            parentRun,
            subAgentStep,
            'Retry'
        );
        expect(remapped.step).toBe('Retry');
    });

    it('rolls back already-applied fabricated Chat rows via ResolveTurnPayload and discards held Success completion changes', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const turn1Payload = {
            source: 'query',
            title: 'Verified Turn 1',
            plan: '## Overview',
            rows: [{ Status: 'Active', Count: 10 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS "Count" FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const mutatedFabricatedPayload = {
            source: 'query',
            title: 'Fabricated Turn 2',
            plan: '## Overview',
            rows: [{ Status: 'Invented', Count: 999 }],
            metadata: { sql: `SELECT * FROM (VALUES ('Invented', 999)) AS v(Status, Count)` },
        };
        const failedStep = makeActionStep({
            id: 'a0000016-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_denied',
        });
        const promptStep = {
            ID: 'a0000016-0000-4000-8000-000000000002',
            StepType: 'Prompt',
            StepName: 'Execute Agent Prompt',
            Success: true,
        } as unknown as MJAIAgentRunStepEntityExtended;
        const run = makeRun('b0000016-0000-4000-8000-000000000001', [failedStep, promptStep], turn1Payload);
        const params = { ...makeParams(), payload: turn1Payload };

        // Simulate ExecutePromptStep having ALREADY applied payloadChangeRequest onto finalPayload before validateChatNextStep
        const rejectedChat = await agent.RunValidateChatNextStep(
            params,
            makeResultNextStep(mutatedFabricatedPayload.rows, mutatedFabricatedPayload.metadata.sql, 'Chat'),
            mutatedFabricatedPayload,
            run,
            promptStep
        );
        expect(rejectedChat.step).toBe('Retry');
        expect(rejectedChat.newPayload).toEqual(turn1Payload);

        // Feeding rejectedChat into ResolveTurnPayload must erase the fabricated rows and restore turn1Payload
        const payloadHelper = new AgentPayloadHelper();
        const resolved = payloadHelper.ResolveTurnPayload({} as AgentRunContext, rejectedChat, mutatedFabricatedPayload, undefined);
        expect(resolved.payload).toEqual(turn1Payload);

        // On a rejected Success completion, grounding sets discardHeldCompletionChange: true so
        // UpdateHeldCompletionChanges clears any held changes and NoteHeldCompletionChange won't hold fabricated rows
        const rejectedSuccess = await agent.RunValidateSuccessNextStep(
            params,
            makeResultNextStep(mutatedFabricatedPayload.rows, mutatedFabricatedPayload.metadata.sql, 'Success'),
            mutatedFabricatedPayload,
            run,
            promptStep
        );
        expect(rejectedSuccess.step).toBe('Retry');
        expect(rejectedSuccess.discardHeldCompletionChange).toBe(true);

        const heldCtx = {
            HeldCompletionChanges: [{ Change: { replaceElements: mutatedFabricatedPayload }, UnmodifiedInheritedPayload: false }],
        } as unknown as AgentRunContext;
        payloadHelper.UpdateHeldCompletionChanges(
            heldCtx,
            makeResultNextStep(mutatedFabricatedPayload.rows, mutatedFabricatedPayload.metadata.sql, 'Success'),
            Boolean(rejectedSuccess.discardHeldCompletionChange),
            false
        );
        expect(heldCtx.HeldCompletionChanges).toHaveLength(0);

        const stepHelper = new AgentStepExecutionHelper();
        const noted = stepHelper.NoteHeldCompletionChange(
            {} as AgentRunContext,
            { replaceElements: mutatedFabricatedPayload },
            rejectedSuccess
        );
        expect(noted.retryInstructions).not.toContain('it is held');
    });

    it('surfaces grounding retryInstructions on native-tool payload-only turns instead of "Payload change applied."', async () => {
        const stepHelper = new AgentStepExecutionHelper();
        const messages: AgentChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                toolCalls: [{ id: 'tc_payload_1', name: 'update_payload', arguments: '{}' }],
            } as unknown as AgentChatMessage,
        ];
        const insertedTurns: AgentChatMessage[] = [];
        const answeredIds = new Set<string>();
        const recordTurn = (turnMsg: AgentChatMessage): void => {
            insertedTurns.push(turnMsg);
            if (Array.isArray(turnMsg.content)) {
                for (const block of turnMsg.content as Array<{ toolCallId?: string }>) {
                    if (block.toolCallId) {
                        answeredIds.add(block.toolCallId);
                    }
                }
            }
            const meta = (turnMsg as { metadata?: { toolCallId?: string } }).metadata;
            if (meta?.toolCallId) {
                answeredIds.add(meta.toolCallId);
            }
            const toolCallId = (turnMsg as { toolCallId?: string }).toolCallId;
            if (toolCallId) {
                answeredIds.add(toolCallId);
            }
        };
        const rejectedStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Retry',
            terminate: false,
            discardHeldCompletionChange: true,
            errorMessage: 'Payload contains 2 result row(s), but no real database query succeeded.',
            retryInstructions: 'Query result grounding check failed (NO_SUCCEEDED_QUERY_EXECUTION): do not fabricate rows.',
        };
        const incomingStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: true,
            payloadToolCallId: 'tc_payload_1',
            nativeTurn: {
                sendResultsNatively: true,
                toolCalls: [{ id: 'tc_payload_1', name: 'update_payload', arguments: '{}' }],
            } as unknown as BaseAgentNextStep<Record<string, unknown>>['nativeTurn'],
        };

        const mockCtx = {
            AgentRun: { ID: 'run-native-1', Steps: [] },
            PromptTurnCount: 1,
            ActionsHelper: {
                LastToolCallTurnIndex: () => 0,
                ToolCallIdsAnsweredAfter: () => new Set<string>(answeredIds),
            },
            Hooks: {
                ValidateNextStep: vi.fn().mockResolvedValue(rejectedStep),
                CheckExecutionGuardrails: vi.fn().mockImplementation(async (_p, s) => s),
                LogStatus: vi.fn(),
                AppendNativeAssistantTurn: vi.fn(),
                AppendAgentToolResults: vi.fn(),
                InsertToolResultsAfterCallTurn: vi.fn((_msgs: AgentChatMessage[], _at: number, turnMsg: AgentChatMessage) => {
                    recordTurn(turnMsg);
                }),
                PushToolResultTurn: vi.fn((_p: ExecuteAgentParams, turnMsg: AgentChatMessage) => {
                    recordTurn(turnMsg);
                }),
            },
        } as unknown as AgentRunContext;

        const params = { ...makeParams(), conversationMessages: messages };
        const result = await stepHelper.ProcessNextStep(
            mockCtx,
            incomingStep,
            params,
            {} as never,
            {} as never,
            {},
            makeChatStep('step-native-1')
        );

        expect(result.step).toBe('Retry');
        expect(insertedTurns).toHaveLength(1);
        const contentStr = JSON.stringify(insertedTurns[0]);
        expect(contentStr).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
        expect(contentStr).toContain('"isError":true');
        expect(contentStr).not.toContain('Payload change applied.');
    });

    it('resolves deduplicated PayloadAtStartSourceStepID, matches reordered row keys, and blocks synthetic SQL tampering on carry-forward', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const turn1Payload = {
            source: 'query',
            title: 'Turn 1 Verified',
            plan: '## Overview',
            rows: [{ Status: 'Active', Count: 18 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS "Count" FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const turn1Step = {
            ID: 'a0000017-0000-4000-8000-000000000001',
            StepType: 'Prompt',
            PayloadAtEnd: JSON.stringify(turn1Payload),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const turn1Chat = makeChatStep('a0000017-0000-4000-8000-000000000002');
        const turn2PromptDeduped = {
            ID: 'a0000017-0000-4000-8000-000000000003',
            StepType: 'Prompt',
            PayloadAtStart: null,
            PayloadAtStartSourceStepID: turn1Step.ID,
        } as unknown as MJAIAgentRunStepEntityExtended;
        const turn2Chat = makeChatStep('a0000017-0000-4000-8000-000000000099');
        const run = makeRun('b0000017-0000-4000-8000-000000000001', [turn1Step, turn1Chat, turn2PromptDeduped, turn2Chat]);

        expect(ResolveTurnStartPayload(run, {}, turn2Chat.ID)).toEqual(turn1Payload);

        // Reordered keys in carried-forward row must still pass!
        const reorderedStep = makeResultNextStep(
            [{ Count: 18, Status: 'Active' }],
            'SELECT "Status", COUNT(*) AS "Count" FROM sales."vwOrders" GROUP BY "Status"'
        );
        const allowed = await agent.RunValidateChatNextStep(makeParams(), reorderedStep, turn1Payload, run, turn2Chat);
        expect(allowed.step).toBe('Chat');

        // Swapping metadata.sql to synthetic VALUES while keeping identical rows must be BLOCKED!
        const tamperedStep = makeResultNextStep(
            [{ Status: 'Active', Count: 18 }],
            `SELECT * FROM (VALUES ('Active', 18)) AS v(Status, Count)`
        );
        const blocked = await agent.RunValidateChatNextStep(makeParams(), tamperedStep, turn1Payload, run, turn2Chat);
        expect(blocked.step).toBe('Retry');
        expect(blocked.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
    });

    it('blocks probe-and-fabricate when payload SQL matches an unrecovered failed query, and allows it once retried and succeeded', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const probeStep = makeActionStep({
            id: 'a0000018-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT DISTINCT "Status" FROM sales."vwOrders"',
            rowCount: 2,
        });
        const failedMainStep = makeActionStep({
            id: 'a0000018-0000-4000-8000-000000000002',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_denied_summary',
        });
        const currentStep = makeChatStep('a0000018-0000-4000-8000-000000000099');
        const runWithFailure = makeRun('b0000018-0000-4000-8000-000000000001', [probeStep, failedMainStep, currentStep], {});

        const fabricatedWithFailedSql = makeResultNextStep(
            [{ Region: 'West', Total: 42 }],
            '-- summary\nSELECT *   FROM   sales.mv_denied_summary;'
        );
        const blocked = await agent.RunValidateChatNextStep(makeParams(), fabricatedWithFailedSql, {}, runWithFailure, currentStep);
        expect(blocked.step).toBe('Retry');
        expect(blocked.retryInstructions).toContain('FAILED_SQL_IN_PAYLOAD');

        // Once the same SQL succeeds later in the turn (e.g. after transient timeout), it is recovered and allowed
        const recoveredStep = makeActionStep({
            id: 'a0000018-0000-4000-8000-000000000003',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT * FROM sales.mv_denied_summary',
            rowCount: 1,
        });
        const runRecovered = makeRun(
            'b0000018-0000-4000-8000-000000000002',
            [probeStep, failedMainStep, recoveredStep, currentStep],
            {}
        );
        const allowed = await agent.RunValidateChatNextStep(makeParams(), fabricatedWithFailedSql, {}, runRecovered, currentStep);
        expect(allowed.step).toBe('Chat');
    });

    it('resets groundingRetryCount after a grounded turn passes and prefers params.provider dialect over BaseEntity.Provider', async () => {
        stubProvider('sqlserver');
        const agent = new TestableQueryBuilderAgent();
        const failedStep = makeActionStep({
            id: 'a0000019-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_missing',
        });
        const step1 = makeChatStep('a0000019-0000-4000-8000-000000000010');
        const runId = 'b0000019-0000-4000-8000-000000000001';
        const pgParams = {
            ...makeParams(2),
            provider: { PlatformKey: 'postgresql' } as unknown as ExecuteAgentParams['provider'],
        };

        // Failure 1 of 2 (uses PostgreSQL dialect from params.provider despite BaseEntity.Provider being sqlserver)
        const failRun = makeRun(runId, [failedStep, step1], {});
        const pgSynthetic = makeResultNextStep(
            [{ k: 'A', c: 1 }],
            `WITH fake AS MATERIALIZED (VALUES ('A', 1)) SELECT * FROM fake`
        );
        const retry1 = await agent.RunValidateChatNextStep(pgParams, pgSynthetic, {}, failRun, step1);
        expect(retry1.step).toBe('Retry');
        expect(retry1.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
        expect(retry1.retryInstructions).toContain('Retry attempt 1 of 2');

        // Grounded pass resets consecutive grounding retry counter
        const goodStep = makeActionStep({
            id: 'a0000019-0000-4000-8000-000000000002',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT "Status" FROM sales."vwOrders"',
            rowCount: 1,
        });
        const step2 = makeChatStep('a0000019-0000-4000-8000-000000000020');
        const passRun = makeRun(runId, [goodStep, step2], {});
        const grounded = makeResultNextStep([{ Status: 'Open' }], 'SELECT "Status" FROM sales."vwOrders"');
        expect((await agent.RunValidateChatNextStep(pgParams, grounded, {}, passRun, step2)).step).toBe('Chat');

        // A later ungrounded turn in the same run gets a fresh retry budget (Retry 1 of 2, not immediate Failed)
        const step3 = makeChatStep('a0000019-0000-4000-8000-000000000030');
        const laterFailRun = makeRun(runId, [goodStep, step2, failedStep, step3], {});
        const laterRetry = await agent.RunValidateChatNextStep(pgParams, pgSynthetic, {}, laterFailRun, step3);
        expect(laterRetry.step).toBe('Retry');
        expect(laterRetry.retryInstructions).toContain('Retry attempt 1 of 2');
    });

    it('recognizes real query actions inside Pipeline Tool steps and rejects synthetic VALUES pipelines', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();

        const realPipelineStep = {
            ID: 'a0000020-0000-4000-8000-000000000001',
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Success: true,
            InputData: JSON.stringify({
                steps: [{ tool: 'Run Ad-hoc Query', with: { Query: 'SELECT "Region", COUNT(*) FROM sales."vwOrders" GROUP BY "Region"' } }],
            }),
            OutputData: JSON.stringify({
                success: true,
                steps: [{ index: 0, toolName: 'Run Ad-hoc Query', providerKind: 'Action', success: true }],
            }),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const step1 = makeChatStep('a0000020-0000-4000-8000-000000000099');
        const realRun = makeRun('b0000020-0000-4000-8000-000000000001', [realPipelineStep, step1], {});
        const validNext = makeResultNextStep(
            [{ Region: 'West', count: 5 }],
            'SELECT "Region", COUNT(*) FROM sales."vwOrders" GROUP BY "Region"'
        );
        expect((await agent.RunValidateChatNextStep(makeParams(), validNext, {}, realRun, step1)).step).toBe('Chat');

        const syntheticPipelineStep = {
            ID: 'a0000020-0000-4000-8000-000000000002',
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Success: true,
            InputData: JSON.stringify({
                steps: [{ tool: 'Run Ad-hoc Query', with: { Query: `SELECT * FROM (VALUES ('West', 5)) AS v(region, cnt)` } }],
            }),
            OutputData: JSON.stringify({
                success: true,
                steps: [{ index: 0, toolName: 'Run Ad-hoc Query', providerKind: 'Action', success: true }],
            }),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const fakeRun = makeRun('b0000020-0000-4000-8000-000000000002', [syntheticPipelineStep, step1], {});
        const blocked = await agent.RunValidateChatNextStep(makeParams(), validNext, {}, fakeRun, step1);
        expect(blocked.step).toBe('Retry');
        expect(blocked.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        // A 0-row Pipeline stage whose logRef.preview carries RowCount: 0 must trigger ALL_QUERIES_RETURNED_EMPTY
        const emptyPipelineStep = {
            ID: 'a0000020-0000-4000-8000-000000000003',
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Success: true,
            InputData: JSON.stringify({
                steps: [{ tool: 'Run Ad-hoc Query', with: { Query: 'SELECT "Region" FROM sales."vwOrders" WHERE 1=0' } }],
            }),
            OutputData: JSON.stringify({
                success: true,
                steps: [{
                    index: 0,
                    toolName: 'Run Ad-hoc Query',
                    providerKind: 'Action',
                    success: true,
                    logRef: { providerKind: 'Action', preview: JSON.stringify({ Results: [], RowCount: 0 }) },
                }],
            }),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const emptyPipeRun = makeRun('b0000020-0000-4000-8000-000000000003', [emptyPipelineStep, step1], {});
        const blockedEmpty = await agent.RunValidateChatNextStep(makeParams(), validNext, {}, emptyPipeRun, step1);
        expect(blockedEmpty.step).toBe('Retry');
        expect(blockedEmpty.retryInstructions).toContain('ALL_QUERIES_RETURNED_EMPTY');
    });

    it('integration seam (ExecutePromptStep flow): does not double newElements.rows on pass, and rolls back fabricated Chat/Success mutations on rejection', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const payloadHelper = new AgentPayloadHelper();
        const stepHelper = new AgentStepExecutionHelper();

        const queryStep = makeActionStep({
            id: 'a0000021-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"',
            rowCount: 2,
        });
        const promptStep = {
            ID: 'a0000021-0000-4000-8000-000000000002',
            StepType: 'Prompt',
            StepName: 'Execute Agent Prompt',
            Success: true,
            PayloadAtStart: JSON.stringify({}),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const validRun = makeRun('b0000021-0000-4000-8000-000000000001', [queryStep, promptStep], {});
        const params = { ...makeParams(), payload: {}, conversationMessages: [] as AgentChatMessage[] };

        // Wire real AgentRunContext backed by QueryBuilderAgent so ApplyTurnPayloadChange -> ProcessNextStep -> ValidateChatNextStep -> ResolveTurnPayload run end-to-end
        const ctx = agent.GetRunContextForTest();
        ctx.AgentRun = validRun;
        ctx.PromptTurnCount = 1;

        const twoRows = [
            { Status: 'Open', cnt: 5 },
            { Status: 'Closed', cnt: 3 },
        ];
        const chatWithNewElements: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: true,
            payloadChangeRequest: {
                newElements: {
                    source: 'query',
                    title: 'Orders by Status',
                    rows: twoRows,
                    metadata: { sql: 'select "Status", count(*) as cnt from sales."vwOrders" group by "Status"' },
                },
            },
        };

        // 1. Passing Turn 1 Chat with newElements.rows: ApplyTurnPayloadChange + ProcessNextStep + ResolveTurnPayload MUST NOT duplicate rows
        const applied = payloadHelper.ApplyTurnPayloadChange(ctx, params, chatWithNewElements, {}, true);
        const processedPass = await stepHelper.ProcessNextStep(
            ctx,
            chatWithNewElements,
            params,
            {} as never,
            {} as never,
            applied.result,
            promptStep
        );
        expect(processedPass.step).toBe('Chat');
        const resolvedPass = payloadHelper.ResolveTurnPayload(ctx, processedPass, applied.result, undefined);
        expect((resolvedPass.payload as { rows?: unknown[] }).rows).toEqual(twoRows);
        expect((resolvedPass.payload as { rows?: unknown[] }).rows).toHaveLength(2);

        // 2. Rejected Turn 2 Chat with fabricated rows: ApplyTurnPayloadChange mutated finalPayload, ProcessNextStep + ResolveTurnPayload roll back cleanly
        const turn1Payload = resolvedPass.payload;
        const turn2Prompt = {
            ID: 'a0000021-0000-4000-8000-000000000003',
            StepType: 'Prompt',
            StepName: 'Execute Agent Prompt',
            PayloadAtStart: JSON.stringify(turn1Payload),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const failRun = makeRun('b0000021-0000-4000-8000-000000000002', [turn2Prompt], turn1Payload);
        ctx.AgentRun = failRun;
        const failParams = { ...makeParams(), payload: turn1Payload, conversationMessages: [] as AgentChatMessage[] };
        const fabricatedChat: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: true,
            payloadChangeRequest: {
                updateElements: {
                    rows: [{ Status: 'Invented', cnt: 999 }],
                    metadata: { sql: 'SELECT * FROM sales.mv_denied' },
                },
            },
        };
        const appliedFake = payloadHelper.ApplyTurnPayloadChange(ctx, failParams, fabricatedChat, turn1Payload, true);
        const processedFail = await stepHelper.ProcessNextStep(
            ctx,
            fabricatedChat,
            failParams,
            {} as never,
            {} as never,
            appliedFake.result,
            turn2Prompt
        );
        expect(processedFail.step).toBe('Retry');
        const resolvedFail = payloadHelper.ResolveTurnPayload(ctx, processedFail, appliedFake.result, undefined);
        expect(resolvedFail.payload).toEqual(turn1Payload);

        // 3. Rejected Success completion via BuildCompletionDraft: HeldCompletionChanges is cleared and not held
        const fabricatedSuccess: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Success',
            terminate: true,
            payloadChangeRequest: {
                updateElements: {
                    rows: [{ Status: 'Invented', cnt: 999 }],
                    metadata: { sql: 'SELECT * FROM sales.mv_denied' },
                },
            },
        };
        ctx.HeldCompletionChanges = [{ Change: { updateElements: { title: 'Stale Held' } }, UnmodifiedInheritedPayload: false }];
        const draft = payloadHelper.BuildCompletionDraft(ctx, failParams, fabricatedSuccess, turn1Payload, true);
        const processedSuccessFail = await stepHelper.ProcessNextStep(
            ctx,
            fabricatedSuccess,
            failParams,
            {} as never,
            {} as never,
            draft.payload,
            turn2Prompt
        );
        expect(processedSuccessFail.step).toBe('Retry');
        expect(processedSuccessFail.discardHeldCompletionChange).toBe(true);
        const resolvedSuccessFail = payloadHelper.ResolveTurnPayload(ctx, processedSuccessFail, turn1Payload, draft);
        payloadHelper.UpdateHeldCompletionChanges(
            ctx,
            fabricatedSuccess,
            resolvedSuccessFail.committedDraft || Boolean(processedSuccessFail.discardHeldCompletionChange),
            true
        );
        expect(resolvedSuccessFail.payload).toEqual(turn1Payload);
        expect(ctx.HeldCompletionChanges).toHaveLength(0);
    });

    it('integration seam (HandleSingleSubAgentChatStep): rolls back FinalPayloadObject, delivers retryInstructions, and queues validation telemetry on rejection', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const relatedHelper = new AgentRelatedSubAgentAndTaskGraphHelper();
        const subAgentHelper = new AgentSubAgentHelper();

        const turn1Payload = {
            source: 'query',
            title: 'Turn 1 Verified',
            rows: [{ Status: 'Active', cnt: 4 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const fabricatedChildPayload = {
            source: 'query',
            title: 'Fabricated Sub-Agent Result',
            rows: [{ Status: 'Fake', cnt: 999 }],
            metadata: { sql: 'SELECT * FROM sales.mv_denied' },
        };

        const childFailedStep = makeActionStep({
            id: 'a0000022-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_denied',
        });
        const childRun = makeRun('b0000022-0000-4000-8000-000000000002', [childFailedStep], {});
        const subAgentStep = makeSubAgentStep('a0000022-0000-4000-8000-000000000003', childRun);
        subAgentStep.PayloadAtStart = JSON.stringify(turn1Payload);
        subAgentStep.PayloadAtEnd = JSON.stringify(fabricatedChildPayload);

        const parentRun = makeRun('b0000022-0000-4000-8000-000000000001', [subAgentStep], turn1Payload);
        parentRun.FinalPayloadObject = fabricatedChildPayload;

        const queuedUpdates: Array<Record<string, unknown>> = [];
        const params = {
            ...makeParams(),
            payload: turn1Payload,
            conversationMessages: [] as AgentChatMessage[],
        };
        const mockCtx = CreateMockAgentRunContext({
            AgentRun: parentRun,
            Depth: 0,
            Hooks: {
                FinalizeStepEntity: vi.fn(async () => undefined),
                RaiseFeedbackRequest: vi.fn(async () => undefined),
                FormatSubAgentResultAsMarkdown: vi.fn(() => 'Sub-agent summary'),
                SerializePayloadAtEnd: vi.fn((p: unknown) => JSON.stringify(p)),
                QueueStepSave: vi.fn((step, apply) => {
                    apply(step);
                    queuedUpdates.push({
                        FinalPayloadValidationResult: step.FinalPayloadValidationResult,
                        FinalPayloadValidationMessages: step.FinalPayloadValidationMessages,
                        PayloadAtEnd: step.PayloadAtEnd,
                    });
                }),
                ValidateChatNextStep: (p, ns, cp, ar, cs, opt) =>
                    agent.RunValidateChatNextStep(p, ns, cp, ar, cs, opt),
            },
        });

        const result = await relatedHelper.HandleSingleSubAgentChatStep(
            mockCtx,
            subAgentHelper,
            params,
            { step: 'Sub-Agent', terminate: false, newPayload: turn1Payload },
            { id: 'sa-1', name: 'Query Strategist', message: 'Build query', terminateAfter: false },
            { ID: 'sa-1', Name: 'Query Strategist', ChatHandlingOption: 'Chat' } as never,
            undefined,
            { success: true, payload: fabricatedChildPayload, agentRun: childRun },
            fabricatedChildPayload,
            subAgentStep,
            {}
        );

        expect(result.step).toBe('Retry');
        expect(result.newPayload).toEqual(turn1Payload);
        expect(parentRun.FinalPayloadObject).toEqual(turn1Payload);
        expect(subAgentStep.PayloadAtEnd).toBe(JSON.stringify(turn1Payload));
        expect(queuedUpdates).toHaveLength(1);
        expect(queuedUpdates[0].FinalPayloadValidationResult).toBe('Retry');
        expect(queuedUpdates[0].PayloadAtEnd).toBe(JSON.stringify(turn1Payload));
        expect(params.conversationMessages.length).toBeGreaterThan(0);
        const lastMsgContent = String(params.conversationMessages[params.conversationMessages.length - 1].content);
        expect(lastMsgContent).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        // Also verify a valid grounded child run passes cleanly through real HandleSingleSubAgentChatStep
        const validChildQuery = makeActionStep({
            id: 'a0000022-0000-4000-8000-000000000010',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"',
            rowCount: 1,
        });
        const validChildRun = makeRun('b0000022-0000-4000-8000-000000000010', [validChildQuery], {});
        const validSubAgentStep = makeSubAgentStep('a0000022-0000-4000-8000-000000000011', validChildRun);
        const validParentRun = makeRun('b0000022-0000-4000-8000-000000000011', [validSubAgentStep], {});
        mockCtx.AgentRun = validParentRun;
        const validPayload = {
            source: 'query',
            title: 'Grounded Result',
            rows: [{ Status: 'Open', cnt: 7 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const passResult = await relatedHelper.HandleSingleSubAgentChatStep(
            mockCtx,
            subAgentHelper,
            { ...makeParams(), payload: {}, conversationMessages: [] },
            { step: 'Sub-Agent', terminate: false, newPayload: {} },
            { id: 'sa-1', name: 'Query Strategist', message: 'Build query', terminateAfter: false },
            { ID: 'sa-1', Name: 'Query Strategist', ChatHandlingOption: 'Chat' } as never,
            undefined,
            { success: true, payload: validPayload, agentRun: validChildRun },
            validPayload,
            validSubAgentStep,
            {}
        );
        expect(passResult.step).toBe('Chat');
    });

    it('blocks carry-forward when metadata.sql is swapped to a failed query, and resolves trailing prior Chat PayloadAtEnd', async () => {
        stubProvider('postgresql');
        const agent = new TestableQueryBuilderAgent();
        const turn1Payload = {
            source: 'query',
            title: 'Turn 1 Verified',
            rows: [{ Status: 'Active', Count: 18 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS "Count" FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const turn1Prompt = {
            ID: 'a0000023-0000-4000-8000-000000000001',
            StepType: 'Prompt',
            PayloadAtStart: JSON.stringify({}),
            PayloadAtEnd: JSON.stringify(turn1Payload),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const turn1Chat = {
            ID: 'a0000023-0000-4000-8000-000000000002',
            StepType: 'Chat',
            StepName: 'Chat Response',
            Success: true,
            PayloadAtEnd: null,
            PayloadAtEndSourceStepID: turn1Prompt.ID,
        } as unknown as MJAIAgentRunStepEntityExtended;

        // When the run currently ends at a completed prior Chat step, ResolveTurnStartPayload must resolve its PayloadAtEnd (not turn1Prompt.PayloadAtStart={})
        const runEndingAtChat = makeRun('b0000023-0000-4000-8000-000000000001', [turn1Prompt, turn1Chat], {});
        expect(ResolveTurnStartPayload(runEndingAtChat, {}, 'a0000023-0000-4000-8000-000000000099')).toEqual(turn1Payload);

        // Swapping metadata.sql to a failed Turn 2 query while keeping Turn 1 rows unchanged must NOT pass as unchanged carry-forward
        const turn2Failed = makeActionStep({
            id: 'a0000023-0000-4000-8000-000000000003',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_denied_2027',
        });
        const turn2Chat = makeChatStep('a0000023-0000-4000-8000-000000000099');
        const turn2Run = makeRun('b0000023-0000-4000-8000-000000000002', [turn1Prompt, turn1Chat, turn2Failed, turn2Chat], {});
        const swappedSqlStep = makeResultNextStep(
            [{ Status: 'Active', Count: 18 }],
            'SELECT * FROM sales.mv_denied_2027'
        );
        const blocked = await agent.RunValidateChatNextStep(makeParams(), swappedSqlStep, turn1Payload, turn2Run, turn2Chat);
        expect(blocked.step).toBe('Retry');
        expect(blocked.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('blocks fabricated computations, positive metadata.rowCount, synthetic SQL with rows: [], and empty map pipelines', async () => {
        stubProvider('postgresql');
        const failedStep = makeActionStep({
            id: 'a0000024-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: 'SELECT * FROM sales.mv_denied',
        });
        const chatStep = makeChatStep('a0000024-0000-4000-8000-000000000099');
        const failedRun = makeRun('b0000024-0000-4000-8000-000000000001', [failedStep, chatStep], {});

        // 1. Fabricated KPI computations (multi-table empty rows OR computations-only) must be rejected
        const fakeComputations: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Fabricated KPIs',
                    plan: '## Overview',
                    tables: [{ name: 'Summary', columns: [], rows: [], metadata: { sql: 'SELECT COUNT(*) FROM sales.mv_denied', rowCount: 0 } }],
                    computations: [{ label: 'Total Active Accounts', value: 42310 }],
                },
            },
        };
        const resComp = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), fakeComputations, {}, failedRun, chatStep);
        expect(resComp.step).toBe('Retry');
        expect(resComp.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        const fakeComputationsOnly: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Fabricated KPIs Only',
                    plan: '## Overview',
                    computations: [{ label: 'Total Active Accounts', value: 42310 }],
                },
            },
        };
        const resCompOnly = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), fakeComputationsOnly, {}, failedRun, chatStep);
        expect(resCompOnly.step).toBe('Retry');
        expect(resCompOnly.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        // 2. Positive metadata.rowCount with rows: [] must be rejected
        const fakeRowCount: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Fabricated Count',
                    plan: '## Overview',
                    rows: [],
                    metadata: { sql: 'SELECT COUNT(*) FROM sales.mv_denied', rowCount: 42 },
                },
            },
        };
        const resCount = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), fakeRowCount, {}, failedRun, chatStep);
        expect(resCount.step).toBe('Retry');
        expect(resCount.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        // 3. Synthetic VALUES SQL in metadata.sql even when rows: [] and rowCount: 0 must be rejected
        const emptyRowsSyntheticSql: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Synthetic Empty',
                    plan: '## Overview',
                    rows: [],
                    metadata: { sql: `SELECT * FROM (VALUES ('Fake', 1)) AS t(label, cnt)`, rowCount: 0 },
                },
            },
        };
        const resSynth = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), emptyRowsSyntheticSql, {}, failedRun, chatStep);
        expect(resSynth.step).toBe('Retry');
        expect(resSynth.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');

        // 4. Honest empty payload (rows: [], computations: [], rowCount: 0, real failed SQL) still passes!
        const honestEmpty: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    source: 'query',
                    title: 'Permission Denied',
                    plan: '## Overview',
                    rows: [],
                    computations: [],
                    metadata: { sql: 'SELECT * FROM sales.mv_denied', rowCount: 0 },
                },
            },
        };
        expect((await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), honestEmpty, {}, failedRun, chatStep)).step).toBe('Chat');

        // 5. Zero-iteration map pipeline (preview: "[]") must NOT ground fabricated rows
        const emptyMapPipeline = {
            ID: 'a0000024-0000-4000-8000-000000000002',
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Success: true,
            InputData: JSON.stringify({
                steps: [{
                    map: {
                        as: 'item',
                        do: [{ tool: 'Run Ad-hoc Query', with: { Query: 'SELECT * FROM sales."vwOrders"' } }],
                    },
                }],
            }),
            OutputData: JSON.stringify({
                success: true,
                steps: [{
                    index: 0,
                    toolName: 'map',
                    providerKind: 'Transform',
                    success: true,
                    logRef: { providerKind: 'Transform', preview: '[]' },
                }],
            }),
        } as unknown as MJAIAgentRunStepEntityExtended;
        const emptyMapRun = makeRun('b0000024-0000-4000-8000-000000000002', [emptyMapPipeline, chatStep], {});
        const fakeRows = makeResultNextStep([{ Status: 'Fabricated', Count: 7 }], 'SELECT * FROM sales."vwOrders"');
        const resMap = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), fakeRows, {}, emptyMapRun, chatStep);
        expect(resMap.step).toBe('Retry');
        expect(resMap.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('rejects payload_change_request alongside ask_user on native-tool Retry and preserves discardHeldCompletionChange across guardrails', async () => {
        const stepHelper = new AgentStepExecutionHelper();
        const runScenario = async (
            guardrailOverride?: (s: BaseAgentNextStep<Record<string, unknown>>) => BaseAgentNextStep<Record<string, unknown>>
        ) => {
            const messages: AgentChatMessage[] = [
                {
                    role: 'assistant',
                    content: '',
                    toolCalls: [
                        { id: 'tc_pcr_combo', name: 'payload_change_request', arguments: '{}' },
                        { id: 'tc_ask_combo', name: 'ask_user', arguments: '{}' },
                    ],
                } as unknown as AgentChatMessage,
            ];
            const insertedTurns: AgentChatMessage[] = [];
            const answeredIds = new Set<string>();
            const recordTurn = (turnMsg: AgentChatMessage): void => {
                insertedTurns.push(turnMsg);
                if (Array.isArray(turnMsg.content)) {
                    for (const block of turnMsg.content as Array<{ toolCallId?: string }>) {
                        if (block.toolCallId) {
                            answeredIds.add(block.toolCallId);
                        }
                    }
                }
            };
            const incomingStep: BaseAgentNextStep<Record<string, unknown>> = {
                step: 'Chat',
                terminate: true,
                payloadToolCallId: 'tc_pcr_combo',
                stepToolCall: { toolCallId: 'tc_ask_combo', toolName: 'ask_user' },
                payloadChangeRequest: { replaceElements: { rows: [{ Status: 'Fake', Count: 9 }] } },
                nativeTurn: {
                    sendResultsNatively: true,
                    toolCalls: [
                        { id: 'tc_pcr_combo', name: 'payload_change_request', arguments: '{}' },
                        { id: 'tc_ask_combo', name: 'ask_user', arguments: '{}' },
                    ],
                } as unknown as BaseAgentNextStep<Record<string, unknown>>['nativeTurn'],
            };
            const rejectedStep: BaseAgentNextStep<Record<string, unknown>> = {
                step: 'Retry',
                terminate: false,
                discardHeldCompletionChange: true,
                errorMessage: 'Payload contains 1 result row(s), but no real database query succeeded.',
                retryInstructions: 'Query result grounding check failed (NO_SUCCEEDED_QUERY_EXECUTION): do not fabricate rows.',
            };
            const mockCtx = {
                AgentRun: { ID: 'run-native-combo', Steps: [] },
                PromptTurnCount: 1,
                ActionsHelper: {
                    LastToolCallTurnIndex: () => 0,
                    ToolCallIdsAnsweredAfter: () => new Set<string>(answeredIds),
                },
                Hooks: {
                    ValidateNextStep: vi.fn().mockResolvedValue(rejectedStep),
                    CheckExecutionGuardrails: vi.fn().mockImplementation(async (_p, s) => (guardrailOverride ? guardrailOverride(s) : s)),
                    LogStatus: vi.fn(),
                    AppendNativeAssistantTurn: vi.fn(),
                    AppendAgentToolResults: vi.fn(),
                    InsertToolResultsAfterCallTurn: vi.fn((_msgs: AgentChatMessage[], _at: number, turnMsg: AgentChatMessage) => {
                        recordTurn(turnMsg);
                    }),
                    PushToolResultTurn: vi.fn((_p: ExecuteAgentParams, turnMsg: AgentChatMessage) => {
                        recordTurn(turnMsg);
                    }),
                },
            } as unknown as AgentRunContext;

            const result = await stepHelper.ProcessNextStep(
                mockCtx,
                incomingStep,
                { ...makeParams(), conversationMessages: messages },
                {} as never,
                {} as never,
                {},
                makeChatStep('step-native-combo')
            );
            const blocks = insertedTurns.flatMap((t) =>
                Array.isArray(t.content) ? (t.content as Array<{ toolCallId: string; isError: boolean; content: string }>) : []
            );
            return { result, blocks };
        };

        // 1. Retry turn with both payload_change_request and ask_user: BOTH must be answered with isError: true
        const retryOutcome = await runScenario();
        expect(retryOutcome.result.step).toBe('Retry');
        expect(retryOutcome.result.discardHeldCompletionChange).toBe(true);
        const pcrBlock = retryOutcome.blocks.find((b) => b.toolCallId === 'tc_pcr_combo');
        const askBlock = retryOutcome.blocks.find((b) => b.toolCallId === 'tc_ask_combo');
        expect(pcrBlock).toBeDefined();
        expect(pcrBlock?.isError).toBe(true);
        expect(pcrBlock?.content).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
        expect(pcrBlock?.content).not.toContain('Payload change applied.');
        expect(askBlock).toBeDefined();
        expect(askBlock?.isError).toBe(true);
        expect(askBlock?.content).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        // 2. When CheckExecutionGuardrails replaces the step with a new Failed object without discardHeldCompletionChange,
        // preserveTurnMetadata must retain discardHeldCompletionChange: true so payload_change_request is still rejected.
        const guardrailFailed = await runScenario(() => ({
            step: 'Failed',
            terminate: true,
            errorMessage: 'Max iterations exceeded',
        }));
        expect(guardrailFailed.result.step).toBe('Failed');
        expect(guardrailFailed.result.discardHeldCompletionChange).toBe(true);
        expect(guardrailFailed.result.errorMessage).not.toContain('it is held');
        const failedPcr = guardrailFailed.blocks.find((b) => b.toolCallId === 'tc_pcr_combo');
        expect(failedPcr).toMatchObject({ isError: true, content: 'Max iterations exceeded' });
    });

    it('allows QueryBuilderAgent subclasses to extend recognized query actions via GetQueryExecutionActionNames()', async () => {
        stubProvider('postgresql');
        class CustomWarehouseQueryBuilderAgent extends TestableQueryBuilderAgent {
            protected override GetQueryExecutionActionNames(): ReadonlySet<string> {
                return new Set([...super.GetQueryExecutionActionNames(), 'Run Custom Warehouse Query']);
            }
        }

        const customAgent = new CustomWarehouseQueryBuilderAgent();
        const warehouseStep = makeActionStep({
            id: 'a0000025-0000-4000-8000-000000000001',
            actionName: 'Run Custom Warehouse Query',
            success: true,
            rowCount: 4,
        });
        const chatStep = makeChatStep('a0000025-0000-4000-8000-000000000099');
        const run = makeRun('b0000025-0000-4000-8000-000000000001', [warehouseStep, chatStep], {});

        const realNext = makeResultNextStep(
            [{ WarehouseRegion: 'EMEA', Total: 42 }],
            'SELECT "WarehouseRegion", COUNT(*) AS "Total" FROM analytics."vwWarehouseOrders" GROUP BY "WarehouseRegion"'
        );

        // Default QueryBuilderAgent does NOT recognize the custom action; subclass DOES (case-insensitively)
        const baseRejected = await new TestableQueryBuilderAgent().RunValidateChatNextStep(makeParams(), realNext, {}, run, chatStep);
        expect(baseRejected.step).toBe('Retry');
        expect(baseRejected.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');

        const customAllowed = await customAgent.RunValidateChatNextStep(makeParams(), realNext, {}, run, chatStep);
        expect(customAllowed.step).toBe('Chat');

        // Subclass still rejects synthetic VALUES SQL in metadata.sql even when the custom query action succeeded
        const syntheticNext = makeResultNextStep(
            [{ WarehouseRegion: 'EMEA', Total: 42 }],
            `SELECT * FROM (VALUES ('EMEA', 42)) AS v(region, total)`
        );
        const customStillBlocksSynthetic = await customAgent.RunValidateChatNextStep(makeParams(), syntheticNext, {}, run, chatStep);
        expect(customStillBlocksSynthetic.step).toBe('Retry');
        expect(customStillBlocksSynthetic.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
    });

    it('keeps payload_change_request answered as applied when a paired action is refused without discardHeldCompletionChange', async () => {
        const stepHelper = new AgentStepExecutionHelper();
        const messages: AgentChatMessage[] = [
            {
                role: 'assistant',
                content: '',
                toolCalls: [
                    { id: 'tc_pcr_ok', name: 'payload_change_request', arguments: '{}' },
                    { id: 'tc_act_bad', name: 'get_foo', arguments: '{}' },
                ],
            } as unknown as AgentChatMessage,
        ];
        const insertedTurns: AgentChatMessage[] = [];
        const answeredIds = new Set<string>();
        const recordTurn = (turnMsg: AgentChatMessage): void => {
            insertedTurns.push(turnMsg);
            if (Array.isArray(turnMsg.content)) {
                for (const block of turnMsg.content as Array<{ toolCallId?: string }>) {
                    if (block.toolCallId) {
                        answeredIds.add(block.toolCallId);
                    }
                }
            }
        };
        const incomingStep: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Actions',
            terminate: false,
            payloadToolCallId: 'tc_pcr_ok',
            actions: [{ name: 'Get Foo', params: {}, toolCallId: 'tc_act_bad' }],
            nativeTurn: {
                sendResultsNatively: true,
                toolCalls: [
                    { id: 'tc_pcr_ok', name: 'payload_change_request', arguments: '{}' },
                    { id: 'tc_act_bad', name: 'get_foo', arguments: '{}' },
                ],
            } as unknown as BaseAgentNextStep<Record<string, unknown>>['nativeTurn'],
        };
        // Exact Retry shape returned by AgentActionsHelper when an action is missing/inactive (no actions[], no discardHeldCompletionChange)
        const missingActionRetry: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Retry',
            terminate: false,
            errorMessage: "Actions 'Get Foo' not found or not active. Available: Run Ad-hoc Query",
        };
        const mockCtx = {
            AgentRun: { ID: 'run-paired-action', Steps: [] },
            PromptTurnCount: 1,
            ActionsHelper: {
                LastToolCallTurnIndex: () => 0,
                ToolCallIdsAnsweredAfter: () => new Set<string>(answeredIds),
            },
            Hooks: {
                ValidateNextStep: vi.fn().mockResolvedValue(missingActionRetry),
                CheckExecutionGuardrails: vi.fn().mockImplementation(async (_p, s) => s),
                LogStatus: vi.fn(),
                AppendNativeAssistantTurn: vi.fn(),
                AppendAgentToolResults: vi.fn(),
                InsertToolResultsAfterCallTurn: vi.fn((_msgs: AgentChatMessage[], _at: number, turnMsg: AgentChatMessage) => {
                    recordTurn(turnMsg);
                }),
                PushToolResultTurn: vi.fn((_p: ExecuteAgentParams, turnMsg: AgentChatMessage) => {
                    recordTurn(turnMsg);
                }),
            },
        } as unknown as AgentRunContext;

        await stepHelper.ProcessNextStep(
            mockCtx,
            incomingStep,
            { ...makeParams(), conversationMessages: messages },
            {} as never,
            {} as never,
            { items: ['a'] },
            makeChatStep('step-paired-action')
        );

        const blocks = insertedTurns.flatMap((t) =>
            Array.isArray(t.content) ? (t.content as Array<{ toolCallId: string; isError: boolean; content: string }>) : []
        );
        expect(blocks.find((b) => b.toolCallId === 'tc_pcr_ok')).toMatchObject({
            isError: false,
            content: 'Payload change applied.',
        });
        expect(blocks.find((b) => b.toolCallId === 'tc_act_bad')).toMatchObject({
            isError: true,
            content: expect.stringContaining("Actions 'Get Foo' not found"),
        });
    });

    it('HandleSingleSubAgentChatStep does not mark a successful child as isError when ChatHandlingOption is Retry, but does when discardHeldCompletionChange is true', async () => {
        const relatedHelper = new AgentRelatedSubAgentAndTaskGraphHelper();
        const subAgentHelper = new AgentSubAgentHelper();

        const runSubAgentCase = async (validatedStep: BaseAgentNextStep<Record<string, unknown>>) => {
            const insertedBlocks: Array<{ toolCallId: string; isError: boolean; content: string }> = [];
            const messages: AgentChatMessage[] = [
                {
                    role: 'assistant',
                    content: '',
                    toolCalls: [{ id: 'tc_sub_1', name: 'delegate_to_child', arguments: '{}' }],
                } as unknown as AgentChatMessage,
            ];
            const childRun = makeRun('b0000026-0000-4000-8000-000000000002', [], {});
            const subAgentStep = makeSubAgentStep('a0000026-0000-4000-8000-000000000003', childRun);
            const parentRun = makeRun('b0000026-0000-4000-8000-000000000001', [subAgentStep], {});
            const mockCtx = CreateMockAgentRunContext({
                AgentRun: parentRun,
                Depth: 0,
                ActionsHelper: {
                    LastToolCallTurnIndex: () => 0,
                    ToolCallIdsAnsweredAfter: () => new Set<string>(),
                } as unknown as AgentRunContext['ActionsHelper'],
                Hooks: {
                    FinalizeStepEntity: vi.fn(async () => undefined),
                    RaiseFeedbackRequest: vi.fn(async () => undefined),
                    FormatSubAgentResultAsMarkdown: vi.fn(() => 'Sub-agent summary'),
                    SerializePayloadAtEnd: vi.fn((p: unknown) => JSON.stringify(p)),
                    QueueStepSave: vi.fn(),
                    ValidateChatNextStep: vi.fn(async () => validatedStep),
                    PayloadToolResult: vi.fn(() => []),
                    PushToolResultTurn: vi.fn((_p: ExecuteAgentParams, turnMsg: AgentChatMessage) => {
                        if (Array.isArray(turnMsg.content)) {
                            insertedBlocks.push(
                                ...(turnMsg.content as Array<{ toolCallId: string; isError: boolean; content: string }>)
                            );
                        }
                    }),
                },
            });
            const params = { ...makeParams(), payload: {}, conversationMessages: messages };
            await relatedHelper.HandleSingleSubAgentChatStep(
                mockCtx,
                subAgentHelper,
                params,
                {
                    step: 'Sub-Agent',
                    terminate: false,
                    nativeTurn: {
                        text: '',
                        sendResultsNatively: true,
                        toolCalls: [{ id: 'tc_sub_1', name: 'delegate_to_child', arguments: '{}' }],
                    },
                },
                { id: 'sa-1', name: 'Child', message: 'Check status', terminateAfter: false, toolCallId: 'tc_sub_1' },
                { ID: 'sa-1', Name: 'Child', ChatHandlingOption: 'Retry' } as never,
                undefined,
                { success: true, payload: { ok: true }, agentRun: childRun },
                { ok: true },
                subAgentStep,
                {}
            );
            return insertedBlocks.find((b) => b.toolCallId === 'tc_sub_1');
        };

        // 1. ChatHandlingOption = 'Retry' sets errorMessage without discardHeldCompletionChange -> NOT an error tool result
        const remapBlock = await runSubAgentCase({
            step: 'Retry',
            terminate: false,
            errorMessage: 'Chat was remapped to Retry by ChatHandlingOption',
        });
        expect(remapBlock).toMatchObject({ isError: false });

        // 2. Grounding rejection sets discardHeldCompletionChange: true -> IS an error tool result
        const rejectedBlock = await runSubAgentCase({
            step: 'Retry',
            terminate: false,
            discardHeldCompletionChange: true,
            errorMessage: 'Payload contains 1 result row(s), but no real database query succeeded.',
            retryInstructions: 'Query result grounding check failed (NO_SUCCEEDED_QUERY_EXECUTION).',
        });
        expect(rejectedBlock).toMatchObject({ isError: true });
        expect(rejectedBlock?.content).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('allows an honest partial-failure multi-table dashboard while still catching failed SQL on data-claiming tables and computations-only payloads', async () => {
        stubProvider('postgresql');
        const succeededSql = 'SELECT "Status", COUNT(*) AS cnt FROM sales."vwOrders" GROUP BY "Status"';
        const failedSql = 'SELECT * FROM sales.mv_denied_events';
        const goodStep = makeActionStep({
            id: 'a0000027-0000-4000-8000-000000000001',
            actionName: 'Run Ad-hoc Query',
            success: true,
            querySql: succeededSql,
            rowCount: 2,
        });
        const failedStep = makeActionStep({
            id: 'a0000027-0000-4000-8000-000000000002',
            actionName: 'Run Ad-hoc Query',
            success: false,
            querySql: failedSql,
        });
        const chatStep = makeChatStep('a0000027-0000-4000-8000-000000000099');
        const run = makeRun('b0000027-0000-4000-8000-000000000001', [goodStep, failedStep, chatStep], {});

        // 1. Honest partial-failure dashboard: Table 1 has real rows, Table 2 honestly has rows: [], rowCount: 0, and failedSql
        const honestPartialDashboard: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    title: 'Orders & Events Dashboard',
                    plan: '## Overview\n\nOrders succeeded; events view was permission-denied.',
                    tables: [
                        {
                            name: 'orders_by_status',
                            columns: [{ field: 'Status', displayName: 'Status' }],
                            rows: [{ Status: 'Open', cnt: 12 }],
                            metadata: { sql: succeededSql, rowCount: 1 },
                        },
                        {
                            name: 'events_summary',
                            columns: [],
                            rows: [],
                            metadata: { sql: failedSql, rowCount: 0 },
                        },
                    ],
                },
            },
        };
        const allowed = await new TestableQueryBuilderAgent().RunValidateChatNextStep(
            makeParams(),
            honestPartialDashboard,
            {},
            run,
            chatStep
        );
        expect(allowed.step).toBe('Chat');

        // 2. If Table 2 claims fabricated rows or positive rowCount beside failedSql, it MUST still be rejected
        const fabricatedSecondTable: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    title: 'Orders & Events Dashboard',
                    plan: '## Overview',
                    tables: [
                        {
                            name: 'orders_by_status',
                            columns: [{ field: 'Status', displayName: 'Status' }],
                            rows: [{ Status: 'Open', cnt: 12 }],
                            metadata: { sql: succeededSql, rowCount: 1 },
                        },
                        {
                            name: 'events_summary',
                            columns: [{ field: 'Event', displayName: 'Event' }],
                            rows: [{ Event: 'Invented', cnt: 50 }],
                            metadata: { sql: failedSql, rowCount: 1 },
                        },
                    ],
                },
            },
        };
        const blockedTable = await new TestableQueryBuilderAgent().RunValidateChatNextStep(
            makeParams(),
            fabricatedSecondTable,
            {},
            run,
            chatStep
        );
        expect(blockedTable.step).toBe('Retry');
        expect(blockedTable.retryInstructions).toContain('FAILED_SQL_IN_PAYLOAD');

        // 3. When computations are the ONLY data claim beside a failed query (even after a probe query succeeded), reject!
        const fabricatedComputationsBesideFailedSql: BaseAgentNextStep<Record<string, unknown>> = {
            step: 'Chat',
            terminate: false,
            payloadChangeRequest: {
                replaceElements: {
                    title: 'KPI Summary',
                    plan: '## Overview',
                    tables: [
                        {
                            name: 'events_summary',
                            columns: [],
                            rows: [],
                            metadata: { sql: failedSql, rowCount: 0 },
                        },
                    ],
                    computations: [{ label: 'Total Event Registrants', value: 1840 }],
                },
            },
        };
        const blockedComputations = await new TestableQueryBuilderAgent().RunValidateChatNextStep(
            makeParams(),
            fabricatedComputationsBesideFailedSql,
            {},
            run,
            chatStep
        );
        expect(blockedComputations.step).toBe('Retry');
        expect(blockedComputations.retryInstructions).toContain('FAILED_SQL_IN_PAYLOAD');
    });

    it('rejects artifactDirective create-new without a new query even when rows match Turn 1', async () => {
        stubProvider('postgresql');
        const turn1Payload = {
            source: 'query',
            title: 'Turn 1 Verified',
            rows: [{ Status: 'Active', Count: 18 }],
            metadata: { sql: 'SELECT "Status", COUNT(*) AS "Count" FROM sales."vwOrders" GROUP BY "Status"' },
        };
        const chatStep = makeChatStep('a0000028-0000-4000-8000-000000000099');
        const run = makeRun('b0000028-0000-4000-8000-000000000001', [chatStep], turn1Payload);
        const createNewStep: BaseAgentNextStep<Record<string, unknown>> = {
            ...makeResultNextStep(turn1Payload.rows, turn1Payload.metadata.sql, 'Chat'),
            artifactDirective: { behavior: 'create-new' },
        };

        const blocked = await new TestableQueryBuilderAgent().RunValidateChatNextStep(
            { ...makeParams(), payload: turn1Payload },
            createNewStep,
            turn1Payload,
            run,
            chatStep
        );
        expect(blocked.step).toBe('Retry');
        expect(blocked.retryInstructions).toContain('NO_SUCCEEDED_QUERY_EXECUTION');
    });

    it('AgentPromptExecutionHelper.ExecutePromptStep clears HeldCompletionChanges and omits payloadChangeHeld when discardHeldCompletionChange is true', async () => {
        const messagingHelper = new AgentMessagingHelper();
        const payloadHelper = new AgentPayloadHelper();
        const execHelper = new AgentPromptExecutionHelper();
        const promptHelper = new AgentPromptHelper();

        const turn1Payload = { title: 'Verified Turn 1', rows: [{ Status: 'Open', cnt: 4 }] };
        const fabricatedChange = {
            replaceElements: { title: 'Fabricated', rows: [{ Status: 'Fake', cnt: 999 }] },
        };
        const stepEntity = {
            ID: 'step-prompt-discard-1',
            StepType: 'Prompt',
            StepNumber: 1,
            Status: 'Running',
            StartedAt: new Date('2026-12-29T12:00:00.000Z'),
            CompletedAt: null,
            Success: null,
            ErrorMessage: null,
            PayloadAtStart: JSON.stringify(turn1Payload),
            PayloadAtStartSourceStepID: null,
            PayloadAtEnd: null,
            PayloadAtEndSourceStepID: null,
            OutputData: null,
            TargetLogID: null,
        } as unknown as MJAIAgentRunStepEntityExtended;
        const agentRun = {
            ID: 'run-prompt-discard-1',
            Steps: [stepEntity],
            FinalPayloadObject: turn1Payload,
        } as unknown as MJAIAgentRunEntityExtended;

        const ctx = CreateMockAgentRunContext({
            AgentRun: agentRun,
            PayloadHelper: payloadHelper,
            HeldCompletionChanges: [{ Change: { updateElements: { title: 'Earlier Held' } }, UnmodifiedInheritedPayload: false }],
            AgentTypeInstance: {
                GetPromptForStep: vi.fn(async () => ({ ID: 'prompt-1', Name: 'LoopPrompt' })),
            } as NonNullable<ReturnType<typeof CreateMockAgentRunContext>['AgentTypeInstance']>,
            Hooks: {
                CreateStepEntity: vi.fn(async () => stepEntity),
                FinalizeStepEntity: vi.fn(async (entity, success, err, outputData) => {
                    await messagingHelper.FinalizeStepEntity(ctx, entity, success, err, outputData);
                }),
                QueueStepSave: vi.fn(),
                SerializePayloadAtEnd: vi.fn((p: unknown) => JSON.stringify(p)),
                HasDefaultPayloadSerializers: () => true,
                PreparePromptParams: vi.fn(async () => ({ conversationMessages: [] }) as AIPromptParams),
                ExecutePrompt: vi.fn(async () => ({ success: true, result: '{}' }) as AIPromptRunResult),
                DetermineNextStep: vi.fn(async () => ({
                    step: 'Success' as const,
                    terminate: true,
                    payloadChangeRequest: fabricatedChange,
                })),
                ProcessNextStep: vi.fn(async () => ({
                    step: 'Retry' as const,
                    terminate: false,
                    newPayload: turn1Payload,
                    discardHeldCompletionChange: true,
                    retryInstructions: 'Query result grounding check failed (NO_SUCCEEDED_QUERY_EXECUTION).',
                })),
            },
        });

        const params: ExecuteAgentParams = {
            agent: { ID: 'agent-1', Name: 'Query Builder' } as MJAIAgentEntityExtended,
            payload: turn1Payload,
            conversationMessages: [],
        };
        const config: AgentConfiguration = {
            success: true,
            agentType: { ID: 'type-1', Name: 'Loop' } as MJAIAgentTypeEntity,
            childPrompt: { ID: 'prompt-1', Name: 'LoopPrompt' } as MJAIPromptEntityExtended,
        };

        const result = await execHelper.ExecutePromptStep(ctx, promptHelper, params, config, undefined, 0);
        expect(result.step).toBe('Retry');
        expect(result.newPayload).toEqual(turn1Payload);
        expect(ctx.HeldCompletionChanges).toHaveLength(0);
        expect(agentRun.FinalPayloadObject).toEqual(turn1Payload);

        const parsedOutput = JSON.parse(stepEntity.OutputData!) as {
            payloadChangeHeld?: string;
            payloadChangeResult?: { applied?: { additions: number; updates: number; deletions: number } };
        };
        expect(parsedOutput.payloadChangeHeld).toBeUndefined();
        expect(parsedOutput.payloadChangeResult?.applied).toEqual({ additions: 0, updates: 0, deletions: 0 });
    });

    it('AgentSubAgentExecutionHelper.ExecuteSubAgent attaches TargetLogID and SubAgentRun onto stepEntity', async () => {
        const execHelper = new AgentSubAgentExecutionHelper();
        const subAgentHelper = new AgentSubAgentHelper();
        const childRun = makeRun('b0000029-0000-4000-8000-000000000002', [], {});
        vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            agentRun: childRun,
            payload: { ok: true },
        } as never);

        const stepEntity = {
            ID: 'a0000029-0000-4000-8000-000000000003',
            StepType: 'Sub-Agent',
            StepNumber: 1,
            TargetLogID: null,
            SubAgentRun: undefined,
        } as unknown as MJAIAgentRunStepEntityExtended;
        const ctx = CreateMockAgentRunContext({
            AgentRun: makeRun('b0000029-0000-4000-8000-000000000001', [stepEntity], {}),
            Hooks: {
                CheckTreeBudgetLimit: vi.fn(() => ({ exceeded: false })),
                EnsureTreeBudget: vi.fn(() => ({}) as never),
                PrepareSubAgentMessages: vi.fn(() => []),
                FilterActionChangesForSubAgent: vi.fn(() => undefined),
                FilterSubAgentChangesForSubAgent: vi.fn(() => undefined),
                ActiveSkillIDsForRun: vi.fn(() => []),
                CollectPolicyAgentChain: vi.fn(() => []),
                AbsorbSubAgentTaint: vi.fn(),
            },
        });
        const subAgent = {
            ID: 'c0000029-0000-4000-8000-000000000001',
            Name: 'Query Strategist',
            Status: 'Active',
        } as unknown as MJAIAgentEntityExtended;

        await execHelper.ExecuteSubAgent(
            ctx,
            subAgentHelper,
            makeParams(),
            { id: subAgent.ID, name: subAgent.Name, message: 'Build query', terminateAfter: false },
            subAgent,
            stepEntity,
            {}
        );

        expect(stepEntity.TargetLogID).toBe(childRun.ID);
        expect(stepEntity.SubAgentRun).toBe(childRun);
    });
});
