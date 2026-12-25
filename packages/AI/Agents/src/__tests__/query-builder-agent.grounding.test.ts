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
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import { ClientClauseScreen } from '@memberjunction/generic-database-provider';
import { QueryBuilderAgent } from '../query-builder-agent';
import {
    ExtractTurnQueryExecutions,
    ValidateQueryBuilderPayloadGrounding,
} from '../query-builder-grounding';

class TestableQueryBuilderAgent extends QueryBuilderAgent {
    public async RunValidateChatNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        return this.validateChatNextStep(params, nextStep, currentPayload, agentRun, currentStep);
    }

    public async RunValidateSuccessNextStep<P>(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<P>,
        currentPayload: P,
        agentRun: MJAIAgentRunEntityExtended,
        currentStep: MJAIAgentRunStepEntityExtended
    ): Promise<BaseAgentNextStep<P>> {
        return this.validateSuccessNextStep(params, nextStep, currentPayload, agentRun, currentStep);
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
        expect(attempt1.newPayload).toBeUndefined();
        expect(attempt1.payloadChangeRequest).toBeUndefined();
        expect(attempt1.retryInstructions).toContain('SYNTHETIC_SQL_IN_PAYLOAD');
        expect(attempt1.retryInstructions).toContain('Retry attempt 1 of 2');

        const attempt2 = await agent.RunValidateChatNextStep(params, fabricatedNextStep, {}, run, currentStep);
        expect(attempt2.step).toBe('Failed');
        expect(attempt2.terminate).toBe(true);
        expect(attempt2.newPayload).toBeUndefined();
        expect(attempt2.message).toContain('Maximum query grounding retries (2) exceeded');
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
});
