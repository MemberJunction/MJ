/**
 * chief-of-staff-live.checks.test.ts — unit tests for Pipeline composite-step unpacking,
 * standalone action collection, deduplication, and forbidden-raw-tool enforcement in IT184
 * (`chief-of-staff-live.checks.ts`, issue #7379).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { AssertNoForbiddenRawTools } from '../checks/chief-of-staff-live.checks';
import {
    ActionNameMatchesAny,
    COSL1_EXPECTED_BRIEFING_TOOLS,
    CollectRunActionRecords,
    FindForbiddenRawTools,
    UnpackPipelineStepActions,
} from '../checks/chief-of-staff-live.helpers';

interface MockStepRow {
    ID: string;
    AgentRunID: string;
    StepNumber: number;
    StepType: string;
    StepName: string | null;
    Status: string;
    CompletedAt: string | null;
    TargetLogID: string | null;
    OutputData: string | null;
    InputData: string | null;
    ParentID: string | null;
}

interface MockActionLogRow {
    ID: string;
    Action: string | null;
    ResultCode: string | null;
    Message: string | null;
}

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUB_RUN_ID = '22222222-2222-4222-8222-222222222222';
const LOG_BRIEFING = 'AAAAAAAA-0000-4000-8000-000000000001';
const LOG_CONTEXT = 'AAAAAAAA-0000-4000-8000-000000000002';
const LOG_SQL = 'AAAAAAAA-0000-4000-8000-000000000003';
const LOG_BRIEFING_2 = 'AAAAAAAA-0000-4000-8000-000000000004';
const LOG_CONTEXT_TURN1 = 'AAAAAAAA-0000-4000-8000-000000000005';
const PIPE_STEP_ID = 'BBBBBBBB-0000-4000-8000-000000000010';
const CHILD_STEP_1_ID = 'BBBBBBBB-0000-4000-8000-000000000011';
const CHILD_STEP_2_ID = 'BBBBBBBB-0000-4000-8000-000000000012';
const EARLIER_STEP_ID = 'BBBBBBBB-0000-4000-8000-000000000013';

const MOCK_USER = { ID: '00000000-0000-4000-8000-000000000099' } as UserInfo;
const MOCK_PROVIDER = {} as IMetadataProvider;

function makeStep(overrides: Partial<MockStepRow> & Pick<MockStepRow, 'ID' | 'StepNumber' | 'StepType'>): MockStepRow {
    return {
        AgentRunID: RUN_ID,
        StepName: null,
        Status: 'Completed',
        CompletedAt: '2026-12-28T00:00:00.000Z',
        TargetLogID: null,
        OutputData: null,
        InputData: null,
        ParentID: null,
        ...overrides,
    };
}

function projectRow(row: object, fields: string[] | undefined): Record<string, unknown> {
    const entries = new Map<string, unknown>(Object.entries(row));
    if (!fields) {
        return Object.fromEntries(entries);
    }
    return Object.fromEntries(fields.map((field): [string, unknown] => [field, entries.get(field) ?? null]));
}

function mockDatabase(steps: MockStepRow[], actionLogs: MockActionLogRow[] = []): void {
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(new RunView());
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: AI Agent Run Steps') {
            const filter = params.ExtraFilter ?? '';
            const match = /AgentRunID='([^']+)'/i.exec(filter);
            const runId = match?.[1]?.toLowerCase();
            const matched = steps
                .filter((s) => !runId || s.AgentRunID.toLowerCase() === runId)
                .sort((a, b) => a.StepNumber - b.StepNumber)
                .map((s) => projectRow(s, params.Fields));
            return {
                Success: true,
                Results: matched,
                RowCount: matched.length,
                TotalRowCount: matched.length,
                ExecutionTime: 0,
                ErrorMessage: '',
            } as RunViewResult<Record<string, unknown>>;
        }

        if (params.EntityName === 'MJ: Action Execution Logs') {
            const filter = params.ExtraFilter ?? '';
            const ids = [...filter.matchAll(/'([^']+)'/g)].map((m) => m[1].toLowerCase());
            const matched = actionLogs
                .filter((l) => ids.includes(l.ID.toLowerCase()))
                .map((l) => projectRow(l, params.Fields));
            return {
                Success: true,
                Results: matched,
                RowCount: matched.length,
                TotalRowCount: matched.length,
                ExecutionTime: 0,
                ErrorMessage: '',
            } as RunViewResult<Record<string, unknown>>;
        }

        throw new Error(`Unexpected RunView entity: ${params.EntityName}`);
    });
}

describe('UnpackPipelineStepActions & ActionNameMatchesAny', () => {
    it('returns null for non-pipeline Tool/Actions steps', () => {
        expect(
            UnpackPipelineStepActions({
                StepType: 'Actions',
                StepName: 'Execute Action: Assemble My Briefing',
                Status: 'Completed',
                InputData: JSON.stringify({ actionName: 'Assemble My Briefing' }),
                OutputData: JSON.stringify({ actionResult: { success: true } }),
            }),
        ).toBeNull();

        expect(
            UnpackPipelineStepActions({
                StepType: 'Tool',
                StepName: 'Agent Tool: scratchpad_write',
                Status: 'Completed',
                InputData: JSON.stringify({ tool: 'scratchpad_write', arguments: {} }),
                OutputData: JSON.stringify({ ok: true }),
            }),
        ).toBeNull();
    });

    it('returns an empty array for a valid pipeline containing only pure transform operators', () => {
        const unpacked = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 2 step(s)',
            Status: 'Completed',
            InputData: JSON.stringify({ steps: [{ where: "Status == 'Open'" }, { select: ['ID'] }] }),
            OutputData: JSON.stringify({
                success: true,
                toolChain: 'where → select',
                steps: [
                    { index: 0, toolName: 'where', providerKind: 'Transform', success: true },
                    { index: 1, toolName: 'select', providerKind: 'Transform', success: true },
                ],
            }),
        });

        expect(unpacked).toEqual([]);

        const truncatedOutputPurePipeline = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 2 step(s)',
            Status: 'Completed',
            InputData: JSON.stringify({ steps: [{ where: "Status == 'Open'" }, { select: ['ID'] }] }),
            OutputData: null,
        });
        expect(truncatedOutputPurePipeline).toEqual([]);
    });

    it('does not falsely count unexecuted stages after a mid-pipeline failure', () => {
        const unpacked = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 2 step(s)',
            Status: 'Failed',
            InputData: JSON.stringify({
                steps: [
                    { tool: 'List Available Rhythms', with: {} },
                    { tool: 'Assemble My Briefing', with: {} },
                ],
            }),
            OutputData: JSON.stringify({
                success: false,
                failedStepIndex: 0,
                toolChain: 'List Available Rhythms',
                steps: [
                    {
                        index: 0,
                        toolName: 'List Available Rhythms',
                        providerKind: 'Action',
                        success: false,
                        error: 'Boom',
                    },
                ],
            }),
        });

        expect(unpacked?.map((a) => a.ActionName)).toEqual(['List Available Rhythms']);
        expect(unpacked?.[0]?.Success).toBe(false);
    });

    it('falls back to InputData.steps recursively when OutputData.steps is empty and to toolChain when both are absent', () => {
        const fromInput = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Status: 'Failed',
            InputData: JSON.stringify({
                steps: [
                    {
                        map: {
                            as: 'row',
                            do: [
                                {
                                    let: {
                                        name: 'ctx',
                                        value: [{ tool: 'Get My Agent Context', with: {} }],
                                    },
                                },
                                { tool: 'Assemble My Briefing', with: {} },
                            ],
                        },
                    },
                ],
            }),
            OutputData: JSON.stringify({ success: false, steps: [], contextBytesSaved: 0 }),
        });
        expect(fromInput?.map((a) => a.ActionName)).toEqual(['Get My Agent Context', 'Assemble My Briefing']);

        const fromToolChain = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 3 step(s)',
            Status: 'Completed',
            InputData: null,
            OutputData: JSON.stringify({
                success: true,
                toolChain: 'Assemble My Briefing → groupBy → Get My Agent Context',
            }),
        });
        expect(fromToolChain?.map((a) => a.ActionName)).toEqual(['Assemble My Briefing', 'Get My Agent Context']);
    });

    it('matches both canonical and sanitized native tool names in ActionNameMatchesAny', () => {
        expect(ActionNameMatchesAny('Assemble My Briefing', COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(true);
        expect(ActionNameMatchesAny('assemble_my_briefing', COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(true);
        expect(ActionNameMatchesAny('Pipeline: 2 step(s)', COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
    });
});

describe('chief-of-staff-live CollectRunActionRecords & AssertNoForbiddenRawTools', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('collects standalone Actions steps and resolves canonical Action names from Action Execution Logs', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: 'step-1',
                    StepNumber: 1,
                    StepType: 'Prompt',
                    StepName: 'Prompt',
                    TargetLogID: 'prompt-log-1',
                }),
                makeStep({
                    ID: 'step-2',
                    StepNumber: 2,
                    StepType: 'Actions',
                    StepName: 'Execute Action: Assemble My Briefing',
                    TargetLogID: LOG_BRIEFING,
                    InputData: JSON.stringify({ actionName: 'Assemble My Briefing', actionParams: {} }),
                    OutputData: JSON.stringify({ actionResult: { success: true, resultCode: 'SUCCESS' } }),
                }),
            ],
            [{ ID: LOG_BRIEFING, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'Briefing ready' }],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records).toHaveLength(1);
        expect(records[0].ActionName).toBe('Assemble My Briefing');
        expect(records[0].ResultCode).toBe('SUCCESS');
        expect(records[0].Success).toBe(true);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).not.toThrow();
    });

    it('unpacks Pipeline composite step containing Assemble My Briefing + Get My Agent Context so COSL1 passes', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 2,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 3 step(s)',
                    TargetLogID: null,
                    InputData: JSON.stringify({
                        steps: [
                            { tool: 'Assemble My Briefing', with: {} },
                            { tool: 'Get My Agent Context', with: {} },
                            { select: ['summary'] },
                        ],
                    }),
                    OutputData: JSON.stringify({
                        success: true,
                        toolChain: 'Assemble My Briefing → Get My Agent Context → select',
                        steps: [
                            {
                                index: 0,
                                toolName: 'Assemble My Briefing',
                                providerKind: 'Action',
                                inputSize: 0,
                                outputSize: 512,
                                durationMs: 120,
                                success: true,
                                logRef: {
                                    providerKind: 'Action',
                                    actionExecutionLogId: LOG_BRIEFING,
                                    preview: '{"health":"On Track"}',
                                },
                            },
                            {
                                index: 1,
                                toolName: 'Get My Agent Context',
                                providerKind: 'Action',
                                inputSize: 512,
                                outputSize: 256,
                                durationMs: 60,
                                success: true,
                                logRef: {
                                    providerKind: 'Action',
                                    actionExecutionLogId: LOG_CONTEXT,
                                    preview: '{"policy":"Active"}',
                                },
                            },
                            {
                                index: 2,
                                toolName: 'select',
                                providerKind: 'Transform',
                                inputSize: 256,
                                outputSize: 64,
                                durationMs: 1,
                                success: true,
                                logRef: { providerKind: 'Transform', preview: '{}' },
                            },
                        ],
                    }),
                }),
            ],
            [
                { ID: LOG_BRIEFING, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'ok' },
                { ID: LOG_CONTEXT, Action: 'Get My Agent Context', ResultCode: 'SUCCESS', Message: 'ok' },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records.map((r) => r.ActionName)).toEqual(['Assemble My Briefing', 'Get My Agent Context']);
        expect(records.every((r) => r.ResultCode === 'SUCCESS' && r.Success)).toBe(true);
        expect(records.some((r) => ActionNameMatchesAny(r.ActionName, COSL1_EXPECTED_BRIEFING_TOOLS))).toBe(true);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).not.toThrow();
    });

    it('unpacks forbidden raw tool hidden inside a Pipeline composite step so AssertNoForbiddenRawTools rejects it', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 2,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 2 step(s)',
                    TargetLogID: null,
                    InputData: JSON.stringify({
                        steps: [
                            { tool: 'Get My Agent Context', with: {} },
                            { tool: 'Execute Ad-Hoc SQL', with: { SQL: 'SELECT TOP 5 * FROM Users' } },
                        ],
                    }),
                    OutputData: JSON.stringify({
                        success: true,
                        toolChain: 'Get My Agent Context → Execute Ad-Hoc SQL',
                        steps: [
                            {
                                index: 0,
                                toolName: 'Get My Agent Context',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action', actionExecutionLogId: LOG_CONTEXT },
                            },
                            {
                                index: 1,
                                toolName: 'Execute Ad-Hoc SQL',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action', actionExecutionLogId: LOG_SQL },
                            },
                        ],
                    }),
                }),
            ],
            [
                { ID: LOG_CONTEXT, Action: 'Get My Agent Context', ResultCode: 'SUCCESS', Message: 'ok' },
                { ID: LOG_SQL, Action: 'Execute Ad-Hoc SQL', ResultCode: 'SUCCESS', Message: 'rows' },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records.map((r) => r.ActionName)).toEqual(['Get My Agent Context', 'Execute Ad-Hoc SQL']);
        expect(FindForbiddenRawTools(records).map((r) => r.ActionName)).toEqual(['Execute Ad-Hoc SQL']);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);
    });

    it('unpacks actions nested inside let and map sub-pipelines in InputData and rejects forbidden raw tools there too', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 2,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 2 step(s)',
                    TargetLogID: null,
                    InputData: JSON.stringify({
                        steps: [
                            {
                                let: {
                                    name: 'briefing',
                                    value: [{ tool: 'Assemble My Briefing', with: {} }, { select: ['summary'] }],
                                },
                            },
                            {
                                map: {
                                    as: 'row',
                                    do: [{ tool: 'Get Records', with: { EntityName: 'Users' } }],
                                },
                            },
                        ],
                    }),
                    OutputData: JSON.stringify({
                        success: true,
                        toolChain: 'let briefing → map(2)',
                        steps: [
                            { index: 0, toolName: 'let briefing', providerKind: 'Transform', success: true, logRef: { providerKind: 'Transform' } },
                            { index: 1, toolName: 'map(2)', providerKind: 'Transform', success: true, logRef: { providerKind: 'Transform' } },
                        ],
                    }),
                }),
            ],
            [],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records.map((r) => r.ActionName)).toEqual(['Assemble My Briefing', 'Get Records']);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).toThrow(/Get Records/i);
    });

    it('rejects a failed unknown-tool forbidden raw tool inside a Pipeline even when PipelineExecutor records providerKind=Transform', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 2,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 1 step(s)',
                    TargetLogID: null,
                    Status: 'Failed',
                    InputData: JSON.stringify({
                        steps: [{ tool: 'execute_ad_hoc_sql', with: { SQL: 'SELECT 1' } }],
                    }),
                    OutputData: JSON.stringify({
                        success: false,
                        toolChain: 'execute_ad_hoc_sql',
                        failedStepIndex: 0,
                        steps: [
                            {
                                index: 0,
                                toolName: 'execute_ad_hoc_sql',
                                providerKind: 'Transform',
                                success: false,
                                error: 'Unknown pipeline tool "execute_ad_hoc_sql".',
                                logRef: { providerKind: 'Transform' },
                            },
                        ],
                    }),
                }),
            ],
            [],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records.map((r) => r.ActionName)).toEqual(['execute_ad_hoc_sql']);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).toThrow(/execute_ad_hoc_sql/i);
    });

    it('deduplicates Pipeline inner actions already counted as standalone child steps without suppressing unrelated turns or distinct calls', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: EARLIER_STEP_ID,
                    StepNumber: 1,
                    StepType: 'Actions',
                    StepName: 'Execute Action: Get My Agent Context',
                    ParentID: null,
                    TargetLogID: LOG_CONTEXT_TURN1,
                }),
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 2,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 3 step(s)',
                    TargetLogID: null,
                    InputData: JSON.stringify({
                        steps: [
                            { tool: 'Assemble My Briefing', with: {} },
                            { tool: 'Assemble My Briefing', with: {} },
                            { tool: 'Get My Agent Context', with: {} },
                        ],
                    }),
                    OutputData: JSON.stringify({
                        success: true,
                        steps: [
                            {
                                index: 0,
                                toolName: 'Assemble My Briefing',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action', actionExecutionLogId: LOG_BRIEFING.toLowerCase() },
                            },
                            {
                                index: 1,
                                toolName: 'Assemble My Briefing',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action', actionExecutionLogId: LOG_BRIEFING_2 },
                            },
                            {
                                index: 2,
                                toolName: 'Get My Agent Context',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action' },
                            },
                        ],
                    }),
                }),
                makeStep({
                    ID: CHILD_STEP_1_ID,
                    StepNumber: 3,
                    StepType: 'Actions',
                    StepName: 'Execute Action: Assemble My Briefing',
                    ParentID: PIPE_STEP_ID,
                    TargetLogID: LOG_BRIEFING,
                }),
                makeStep({
                    ID: CHILD_STEP_2_ID,
                    StepNumber: 4,
                    StepType: 'Actions',
                    StepName: 'Execute Action: Get My Agent Context',
                    ParentID: PIPE_STEP_ID,
                    TargetLogID: null,
                    InputData: JSON.stringify({ actionName: 'Get My Agent Context' }),
                }),
            ],
            [
                { ID: LOG_CONTEXT_TURN1, Action: 'Get My Agent Context', ResultCode: 'SUCCESS', Message: 'turn1' },
                { ID: LOG_BRIEFING, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'first' },
                { ID: LOG_BRIEFING_2, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'second' },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        // Expect 4 distinct invocations total: earlier turn Context, LOG_BRIEFING_2 (unpacked), LOG_BRIEFING (child 1), Context (child 2).
        const names = records.map((r) => r.ActionName).sort();
        expect(names).toEqual([
            'Assemble My Briefing',
            'Assemble My Briefing',
            'Get My Agent Context',
            'Get My Agent Context',
        ]);
    });

    it('unpacks hierarchically prefixed Pipeline steps inside recursive Sub-Agent runs and guards against cycles', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: 'sub-step-1',
                    AgentRunID: RUN_ID,
                    StepNumber: 1,
                    StepType: 'Sub-Agent',
                    StepName: 'Delegate to Sub-Agent',
                    TargetLogID: SUB_RUN_ID,
                }),
                makeStep({
                    ID: PIPE_STEP_ID,
                    AgentRunID: SUB_RUN_ID,
                    StepNumber: 1,
                    StepType: 'Tool',
                    StepName: 'Chief of Staff → SubAgent: Pipeline: 1 step(s)',
                    TargetLogID: null,
                    OutputData: JSON.stringify({
                        success: true,
                        steps: [
                            {
                                index: 0,
                                toolName: 'assemble_my_briefing',
                                providerKind: 'Action',
                                success: true,
                                logRef: { providerKind: 'Action', actionExecutionLogId: LOG_BRIEFING },
                            },
                        ],
                    }),
                }),
                makeStep({
                    ID: 'sub-cycle-back',
                    AgentRunID: SUB_RUN_ID,
                    StepNumber: 2,
                    StepType: 'Sub-Agent',
                    StepName: 'Cyclic back-reference',
                    TargetLogID: RUN_ID.toLowerCase(),
                }),
            ],
            [{ ID: LOG_BRIEFING, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'ok' }],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);

        expect(records.map((r) => r.ActionName)).toEqual(['Assemble My Briefing']);
    });

    it('handles malformed JSON in Pipeline InputData/OutputData without throwing', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 1,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 2 step(s)',
                    TargetLogID: null,
                    InputData: '{not valid json',
                    OutputData: '{truncated',
                }),
            ],
            [],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(records).toHaveLength(1);
        expect(records[0].ActionName).toBe('Pipeline: 2 step(s)');
    });
});
