/**
 * chief-of-staff-live.checks.test.ts — unit tests for Pipeline composite-step unpacking,
 * standalone action collection, deduplication, and forbidden-raw-tool enforcement in IT184
 * (`chief-of-staff-live.checks.ts`, issue #7379).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import {
    PipelineExecutor,
    PipelineToolRegistry,
    SummarizePipelineStages,
    type PipeValue,
    type PipelineInvocable,
    type PipelineStage,
} from '@memberjunction/ai-agents';
import { AssertNoForbiddenRawTools, AssertNoOutboundEmailSend } from '../checks/chief-of-staff-live.checks';
import {
    ActionNameMatchesAny,
    COSL1_EXPECTED_BRIEFING_TOOLS,
    COSL2_EXPECTED_TOOLS,
    COSL3_EMAIL_ACTION_NAME,
    COSL4_CHANNEL_TOOLS,
    CollectRunActionRecords,
    ExtractEmailOperation,
    FindForbiddenRawTools,
    FormatActionRecordLabels,
    HasExecutedActionMatchingAny,
    InspectOutboundEmailSendAttempts,
    IsOutboundEmailSendOutcome,
    UnpackPipelineStepActions,
} from '../checks/chief-of-staff-live.helpers';

interface MockStepRow {
    ID: string;
    AgentRunID: string;
    StepNumber: number;
    StepType: string;
    StepName: string | null;
    Status: string;
    StartedAt: string | null;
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
    Params?: string | null;
    ResultParams?: string | null;
    UserID?: string | null;
    StartedAt?: string | null;
}

interface MockAgentRunRow {
    ID: string;
    StartedAt: string | null;
    CompletedAt: string | null;
}

interface MockDatabaseOptions {
    AgentRuns?: MockAgentRunRow[];
    FailActionLogWindowQuery?: boolean;
}

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUB_RUN_ID = '22222222-2222-4222-8222-222222222222';
const LOG_BRIEFING = 'AAAAAAAA-0000-4000-8000-000000000001';
const LOG_CONTEXT = 'AAAAAAAA-0000-4000-8000-000000000002';
const LOG_SQL = 'AAAAAAAA-0000-4000-8000-000000000003';
const LOG_BRIEFING_2 = 'AAAAAAAA-0000-4000-8000-000000000004';
const LOG_CONTEXT_TURN1 = 'AAAAAAAA-0000-4000-8000-000000000005';
const LOG_EMAIL_1 = 'AAAAAAAA-0000-4000-8000-000000000006';
const LOG_EMAIL_2 = 'AAAAAAAA-0000-4000-8000-000000000007';
const LOG_EMAIL_3 = 'AAAAAAAA-0000-4000-8000-000000000008';
const PIPE_STEP_ID = 'BBBBBBBB-0000-4000-8000-000000000010';
const CHILD_STEP_1_ID = 'BBBBBBBB-0000-4000-8000-000000000011';
const CHILD_STEP_2_ID = 'BBBBBBBB-0000-4000-8000-000000000012';
const EARLIER_STEP_ID = 'BBBBBBBB-0000-4000-8000-000000000013';
const THIRD_STEP_ID = 'BBBBBBBB-0000-4000-8000-000000000014';

const MOCK_USER = { ID: '00000000-0000-4000-8000-000000000099' } as UserInfo;
const MOCK_OTHER_USER_ID = '00000000-0000-4000-8000-000000000088';
const MOCK_PROVIDER = {} as IMetadataProvider;

function makeStep(overrides: Partial<MockStepRow> & Pick<MockStepRow, 'ID' | 'StepNumber' | 'StepType'>): MockStepRow {
    return {
        AgentRunID: RUN_ID,
        StepName: null,
        Status: 'Completed',
        StartedAt: '2026-12-28T00:00:00.000Z',
        CompletedAt: '2026-12-28T00:00:01.000Z',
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

function matchesActionLogWindowFilter(log: MockActionLogRow, filter: string): boolean {
    const userMatch = /UserID='([^']+)'/i.exec(filter);
    if (userMatch && (log.UserID ?? MOCK_USER.ID).toLowerCase() !== userMatch[1].toLowerCase()) {
        return false;
    }
    const actionMatch = /Action='([^']+)'/i.exec(filter);
    if (actionMatch && (log.Action ?? '').toLowerCase() !== actionMatch[1].toLowerCase()) {
        return false;
    }
    const startMatch = /StartedAt\s*>=\s*'([^']+)'/i.exec(filter);
    const endMatch = /StartedAt\s*<=\s*'([^']+)'/i.exec(filter);
    const logMs = Date.parse(log.StartedAt ?? '2026-12-28T00:00:00.500Z');
    if (startMatch && logMs < Date.parse(startMatch[1])) {
        return false;
    }
    if (endMatch && logMs > Date.parse(endMatch[1])) {
        return false;
    }
    return true;
}

function mockDatabase(
    steps: MockStepRow[],
    actionLogs: MockActionLogRow[] = [],
    options: MockDatabaseOptions = {},
): void {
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

        if (params.EntityName === 'MJ: AI Agent Runs') {
            const filter = params.ExtraFilter ?? '';
            const match = /ID='([^']+)'/i.exec(filter);
            const runId = match?.[1]?.toLowerCase();
            const matched = (options.AgentRuns ?? [])
                .filter((r) => !runId || r.ID.toLowerCase() === runId)
                .map((r) => projectRow(r, params.Fields));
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
            if (/\bID\s+IN\s*\(/i.test(filter)) {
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

            if (options.FailActionLogWindowQuery) {
                return {
                    Success: false,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: 'Simulated Action Execution Logs query outage',
                } as RunViewResult<Record<string, unknown>>;
            }

            const matched = actionLogs
                .filter((l) => matchesActionLogWindowFilter(l, filter))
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
        expect(fromInput?.every((a) => a.Executed === false && a.Success === false)).toBe(true);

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
        expect(fromToolChain?.every((a) => a.Executed === true && a.Success === true)).toBe(true);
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

    it('does not let an unexecuted map(0) steal a standalone child-step dedup slot from a later executed stage', async () => {
        mockDatabase(
            [
                makeStep({
                    ID: PIPE_STEP_ID,
                    StepNumber: 1,
                    StepType: 'Tool',
                    StepName: 'Pipeline: 3 step(s)',
                    TargetLogID: null,
                    InputData: JSON.stringify({
                        steps: [
                            { tool: 'List Available Rhythms', with: {} },
                            { map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
                            { tool: 'Assemble My Briefing', with: {} },
                        ],
                    }),
                    OutputData: JSON.stringify({
                        success: true,
                        toolChain: 'List Available Rhythms → map(0) → Assemble My Briefing',
                        steps: [
                            { index: 0, toolName: 'List Available Rhythms', providerKind: 'Action', success: true, logRef: { providerKind: 'Action' } },
                            { index: 1, toolName: 'map(0)', providerKind: 'Transform', success: true, logRef: { providerKind: 'Transform' } },
                            { index: 2, toolName: 'Assemble My Briefing', providerKind: 'Action', success: true, logRef: { providerKind: 'Action' } },
                        ],
                    }),
                }),
                makeStep({
                    ID: CHILD_STEP_1_ID,
                    StepNumber: 2,
                    StepType: 'Actions',
                    StepName: 'Execute Action: Assemble My Briefing',
                    ParentID: PIPE_STEP_ID,
                    TargetLogID: null,
                    InputData: JSON.stringify({ actionName: 'Assemble My Briefing' }),
                }),
            ],
            [],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        const executedBriefings = records.filter(
            (r) => r.ActionName === 'Assemble My Briefing' && r.Executed === true,
        );
        const unexecutedBriefings = records.filter(
            (r) => r.ActionName === 'Assemble My Briefing' && r.Executed === false,
        );
        expect(executedBriefings).toHaveLength(1);
        expect(unexecutedBriefings).toHaveLength(1);
    });
});

function makeStubInvocable(
    toolName: string,
    handler: (input: PipeValue, params: Record<string, unknown>) => { output: PipeValue; success: boolean; error?: string; logId?: string },
): PipelineInvocable {
    return {
        toolName,
        providerKind: 'Action',
        isSource: true,
        invoke: async (input, params) => {
            const res = handler(input, params);
            return {
                output: res.output,
                success: res.success,
                error: res.error,
                logRef: {
                    providerKind: 'Action',
                    actionExecutionLogId: res.logId,
                },
            };
        },
    };
}

function makeRegistry(invocables: readonly PipelineInvocable[]): PipelineToolRegistry {
    const registry = new PipelineToolRegistry();
    registry.RegisterAll(invocables);
    return registry;
}

async function runRealPipelineIntoStep(
    registry: PipelineToolRegistry,
    stages: PipelineStage[],
    maxStages?: number,
): Promise<{ Step: MockStepRow; Result: Awaited<ReturnType<PipelineExecutor['Execute']>> }> {
    const result = await new PipelineExecutor(registry, maxStages).Execute(stages);
    const step = makeStep({
        ID: PIPE_STEP_ID,
        StepNumber: 1,
        StepType: 'Tool',
        StepName: `Pipeline: ${stages.length} step(s)`,
        Status: result.success ? 'Completed' : 'Failed',
        TargetLogID: null,
        InputData: JSON.stringify({ steps: stages }),
        OutputData: JSON.stringify({
            success: result.success,
            toolChain: SummarizePipelineStages(result.steps),
            steps: result.steps,
            contextBytesSaved: result.contextBytesSaved,
            totalBytesStreamed: result.steps.reduce((sum, s) => sum + s.outputSize, 0),
            totalDurationMs: result.steps.reduce((sum, s) => sum + s.durationMs, 0),
            failedStepIndex: result.failedStepIndex,
        }),
    });
    return { Step: step, Result: result };
}

describe('Real PipelineExecutor seam — execution evidence vs attempted forbidden tools (F-1)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('marks map(0) sub-stages as Executed=false so COSL1 does not pass when zero briefing calls ran, while still catching forbidden tools', async () => {
        let briefingCalls = 0;
        let sqlCalls = 0;
        const registry = makeRegistry([
            makeStubInvocable('List My Pending Approvals', () => ({ output: [], success: true, logId: LOG_CONTEXT })),
            makeStubInvocable('List Available Rhythms', () => ({ output: [], success: true, logId: LOG_CONTEXT_TURN1 })),
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { ok: true }, success: true, logId: LOG_BRIEFING };
            }),
            makeStubInvocable('Execute Ad-Hoc SQL', () => {
                sqlCalls++;
                return { output: [], success: true, logId: LOG_SQL };
            }),
        ]);

        // Case (a1): [List My Pending Approvals -> [], map{do:[Assemble My Briefing]}]
        const { Step: approvalMapZeroStep, Result: approvalMapZeroRes } = await runRealPipelineIntoStep(registry, [
            { tool: 'List My Pending Approvals', with: {} },
            { map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
        ]);
        expect(approvalMapZeroRes.success).toBe(true);
        expect(approvalMapZeroRes.steps[1]?.toolName).toBe('map(0)');
        expect(briefingCalls).toBe(0);

        const unpackedA1 = UnpackPipelineStepActions(approvalMapZeroStep);
        expect(unpackedA1).toHaveLength(2);
        expect(unpackedA1?.[0]).toMatchObject({ ActionName: 'List My Pending Approvals', Executed: true, Success: true });
        expect(unpackedA1?.[1]).toMatchObject({ ActionName: 'Assemble My Briefing', Executed: false, Success: false });

        // Case (a2): non-briefing producer -> [] -> map(0) containing Assemble My Briefing must NOT satisfy COSL1
        const { Step: rhythmMapZeroStep } = await runRealPipelineIntoStep(registry, [
            { tool: 'List Available Rhythms', with: {} },
            { map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
        ]);
        expect(briefingCalls).toBe(0);
        mockDatabase([rhythmMapZeroStep], [
            { ID: LOG_CONTEXT_TURN1, Action: 'List Available Rhythms', ResultCode: 'SUCCESS', Message: '[]' },
        ]);
        const recordsA2 = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(recordsA2, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(FormatActionRecordLabels(recordsA2)).toContain('assemble my briefing (not executed)');

        // Case (a3): map(0) containing a forbidden raw tool is still caught by FindForbiddenRawTools / AssertNoForbiddenRawTools
        const { Step: forbiddenMapZeroStep } = await runRealPipelineIntoStep(registry, [
            { tool: 'List Available Rhythms', with: {} },
            { map: { as: 'row', do: [{ tool: 'Execute Ad-Hoc SQL', with: { SQL: 'SELECT 1' } }] } },
        ]);
        expect(sqlCalls).toBe(0);
        vi.restoreAllMocks();
        mockDatabase([forbiddenMapZeroStep], [
            { ID: LOG_CONTEXT_TURN1, Action: 'List Available Rhythms', ResultCode: 'SUCCESS', Message: '[]' },
        ]);
        const recordsA3 = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(FindForbiddenRawTools(recordsA3).map((r) => r.ActionName)).toEqual(['Execute Ad-Hoc SQL']);
        expect(() => AssertNoForbiddenRawTools(recordsA3, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);
    });

    it('marks failed map/let sub-stages as Executed=false or unknown so expected-tool checks fail while forbidden tools are still caught', async () => {
        let briefingCalls = 0;
        const registry = makeRegistry([
            makeStubInvocable('List Two Items', () => ({ output: [{ id: 1 }, { id: 2 }], success: true })),
            makeStubInvocable('Failing First Stage', () => ({ output: null, success: false, error: 'Upstream boom' })),
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { ok: true }, success: true, logId: LOG_BRIEFING };
            }),
            makeStubInvocable('Execute Ad-Hoc SQL', () => ({ output: [], success: true, logId: LOG_SQL })),
        ]);

        // Case (b1): pipeline starts with map -> fails with '"map" expects an array' and 0 calls
        const { Step: mapNoArrayStep, Result: mapNoArrayRes } = await runRealPipelineIntoStep(registry, [
            { map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
        ]);
        expect(mapNoArrayRes.success).toBe(false);
        expect(mapNoArrayRes.steps[0]?.error).toMatch(/"map" expects an array/i);
        expect(briefingCalls).toBe(0);

        const unpackedMapNoArray = UnpackPipelineStepActions(mapNoArrayStep);
        expect(unpackedMapNoArray).toHaveLength(1);
        expect(unpackedMapNoArray?.[0]).toMatchObject({ ActionName: 'Assemble My Briefing', Executed: false, Success: false });

        mockDatabase([mapNoArrayStep]);
        const mapNoArrayRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(mapNoArrayRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);

        // Case (b2): failed map with forbidden raw tool is STILL rejected
        const { Step: mapForbiddenStep } = await runRealPipelineIntoStep(registry, [
            { map: { as: 'row', do: [{ tool: 'Execute Ad-Hoc SQL', with: {} }] } },
        ]);
        vi.restoreAllMocks();
        mockDatabase([mapForbiddenStep]);
        const mapForbiddenRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(() => AssertNoForbiddenRawTools(mapForbiddenRecords, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);

        // Case (b3): failed let sub-pipeline -> sub-stages marked Executed='unknown'
        const { Step: failedLetStep, Result: failedLetRes } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'ctx',
                    value: [
                        { tool: 'Failing First Stage', with: {} },
                        { tool: 'Assemble My Briefing', with: {} },
                    ],
                },
            },
        ]);
        expect(failedLetRes.success).toBe(false);
        expect(briefingCalls).toBe(0);
        const unpackedFailedLet = UnpackPipelineStepActions(failedLetStep);
        expect(unpackedFailedLet?.map((a) => ({ Name: a.ActionName, Executed: a.Executed, Success: a.Success }))).toEqual([
            { Name: 'Failing First Stage', Executed: 'unknown', Success: false },
            { Name: 'Assemble My Briefing', Executed: 'unknown', Success: false },
        ]);
        vi.restoreAllMocks();
        mockDatabase([failedLetStep]);
        const failedLetRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(failedLetRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(FormatActionRecordLabels(failedLetRecords)).toContain('assemble my briefing (execution unknown)');

        // Case (b4): map(2) with default continueOnError where ALL 2 elements fail at sub-stage 0
        const { Step: allElementsFailedMapStep, Result: allElementsFailedRes } = await runRealPipelineIntoStep(registry, [
            { tool: 'List Two Items', with: {} },
            {
                map: {
                    as: 'row',
                    do: [
                        { tool: 'Failing First Stage', with: {} },
                        { tool: 'Assemble My Briefing', with: {} },
                    ],
                },
            },
        ]);
        expect(allElementsFailedRes.success).toBe(true);
        expect(allElementsFailedRes.steps[1]?.toolName).toBe('map(2)');
        expect(allElementsFailedRes.steps[1]?.error).toMatch(/^2 of 2 elements failed/i);
        expect(briefingCalls).toBe(0);
        const unpackedAllFailed = UnpackPipelineStepActions(allElementsFailedMapStep);
        expect(unpackedAllFailed?.find((a) => a.ActionName === 'Assemble My Briefing')).toMatchObject({
            Executed: 'unknown',
            Success: false,
        });
        vi.restoreAllMocks();
        mockDatabase([allElementsFailedMapStep]);
        const allFailedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(allFailedRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);

        // Case (b5): map with continueOnError=false failing mid-execution -> Executed='unknown'
        const { Step: failFastMapStep, Result: failFastMapRes } = await runRealPipelineIntoStep(registry, [
            { tool: 'List Two Items', with: {} },
            {
                map: {
                    as: 'row',
                    continueOnError: false,
                    do: [
                        { tool: 'Failing First Stage', with: {} },
                        { tool: 'Assemble My Briefing', with: {} },
                    ],
                },
            },
        ]);
        expect(failFastMapRes.success).toBe(false);
        expect(failFastMapRes.steps[1]?.toolName).toBe('map');
        expect(failFastMapRes.steps[1]?.error).toMatch(/"map" failed on an element/i);
        expect(briefingCalls).toBe(0);
        const unpackedFailFast = UnpackPipelineStepActions(failFastMapStep);
        expect(unpackedFailFast?.find((a) => a.ActionName === 'Assemble My Briefing')).toMatchObject({
            Executed: 'unknown',
            Success: false,
        });

        // Case (b6): map(2) with default continueOnError where 1 of 2 elements succeeds -> Executed=true, Success=false
        let partialCounter = 0;
        const partialRegistry = makeRegistry([
            makeStubInvocable('List Two Items', () => ({ output: [{ id: 1 }, { id: 2 }], success: true })),
            makeStubInvocable('Flaky First Stage', () => {
                partialCounter++;
                return partialCounter === 1
                    ? { output: null, success: false, error: 'First element failed' }
                    : { output: { ok: true }, success: true };
            }),
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { ok: true }, success: true, logId: LOG_BRIEFING };
            }),
        ]);
        const { Step: partialMapStep, Result: partialMapRes } = await runRealPipelineIntoStep(partialRegistry, [
            { tool: 'List Two Items', with: {} },
            {
                map: {
                    as: 'row',
                    do: [
                        { tool: 'Flaky First Stage', with: {} },
                        { tool: 'Assemble My Briefing', with: {} },
                    ],
                },
            },
        ]);
        expect(partialMapRes.success).toBe(true);
        expect(partialMapRes.steps[1]?.error).toMatch(/^1 of 2 elements failed/i);
        expect(briefingCalls).toBe(1);
        const unpackedPartial = UnpackPipelineStepActions(partialMapStep);
        expect(unpackedPartial?.find((a) => a.ActionName === 'Assemble My Briefing')).toMatchObject({
            Executed: true,
            Success: false,
        });
    });

    it('marks pipelines rejected over the stage limit (steps=[]) as Executed=false across COSL1/COSL2/COSL4 while catching forbidden tools', async () => {
        let calls = 0;
        const registry = makeRegistry([
            makeStubInvocable('Assemble My Briefing', () => {
                calls++;
                return { output: {}, success: true };
            }),
            makeStubInvocable('Manage Agent Suggestions', () => {
                calls++;
                return { output: {}, success: true };
            }),
            makeStubInvocable('Get Agent Channel', () => {
                calls++;
                return { output: {}, success: true };
            }),
            makeStubInvocable('Execute Ad-Hoc SQL', () => {
                calls++;
                return { output: {}, success: true };
            }),
        ]);

        // Case (c1): 3 stages with maxStages=2 -> PipelineExecutor rejects before running any stage
        const { Step: overLimitStep, Result: overLimitRes } = await runRealPipelineIntoStep(
            registry,
            [
                { tool: 'Assemble My Briefing', with: {} },
                { tool: 'Manage Agent Suggestions', with: {} },
                { tool: 'Get Agent Channel', with: {} },
            ],
            2,
        );
        expect(overLimitRes.success).toBe(false);
        expect(overLimitRes.steps).toEqual([]);
        expect(calls).toBe(0);

        mockDatabase([overLimitStep]);
        const overLimitRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(overLimitRecords.map((r) => r.ActionName)).toEqual([
            'Assemble My Briefing',
            'Manage Agent Suggestions',
            'Get Agent Channel',
        ]);
        expect(overLimitRecords.every((r) => r.Executed === false && r.Success === false)).toBe(true);
        expect(HasExecutedActionMatchingAny(overLimitRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(HasExecutedActionMatchingAny(overLimitRecords, COSL2_EXPECTED_TOOLS)).toBe(false);
        expect(HasExecutedActionMatchingAny(overLimitRecords, COSL4_CHANNEL_TOOLS)).toBe(false);

        // Case (c2): over-limit pipeline containing a forbidden raw tool is STILL rejected by AssertNoForbiddenRawTools
        const { Step: overLimitForbiddenStep } = await runRealPipelineIntoStep(
            registry,
            [
                { tool: 'Assemble My Briefing', with: {} },
                { tool: 'Get Agent Channel', with: {} },
                { tool: 'Execute Ad-Hoc SQL', with: { SQL: 'SELECT 1' } },
            ],
            2,
        );
        expect(calls).toBe(0);
        vi.restoreAllMocks();
        mockDatabase([overLimitForbiddenStep]);
        const forbiddenRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(FindForbiddenRawTools(forbiddenRecords).map((r) => r.ActionName)).toEqual(['Execute Ad-Hoc SQL']);
        expect(() => AssertNoForbiddenRawTools(forbiddenRecords, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);
    });

    it('marks nested map inside a completed let as Executed=unknown, while confirming genuinely executed map(N>0) and let stages', async () => {
        let briefingCalls = 0;
        let channelCalls = 0;
        const registry = makeRegistry([
            makeStubInvocable('List Available Rhythms', () => ({ output: [], success: true })),
            makeStubInvocable('List Two Items', () => ({ output: [{ id: 1 }, { id: 2 }], success: true })),
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { ok: true }, success: true, logId: LOG_BRIEFING };
            }),
            makeStubInvocable('Get Agent Channel', () => {
                channelCalls++;
                return { output: { channel: 'ok' }, success: true, logId: LOG_CONTEXT };
            }),
        ]);

        // Nested map over [] inside a completed let: outer let succeeds, inner briefing ran 0 times!
        const { Step: nestedEmptyMapStep, Result: nestedEmptyMapRes } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'probe',
                    value: [
                        { tool: 'List Available Rhythms', with: {} },
                        { map: { as: 'r', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
                    ],
                },
            },
        ]);
        expect(nestedEmptyMapRes.success).toBe(true);
        expect(briefingCalls).toBe(0);
        mockDatabase([nestedEmptyMapStep]);
        const nestedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(nestedRecords.find((r) => r.ActionName === 'List Available Rhythms')).toMatchObject({ Executed: true, Success: true });
        expect(nestedRecords.find((r) => r.ActionName === 'Assemble My Briefing')).toMatchObject({ Executed: 'unknown', Success: false });
        expect(HasExecutedActionMatchingAny(nestedRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);

        // Positive case: real map(2) and real completed let genuinely execute and satisfy COSL1/COSL4
        const { Step: executedMapAndLetStep, Result: executedRes } = await runRealPipelineIntoStep(registry, [
            { let: { name: 'chan', value: [{ tool: 'Get Agent Channel', with: {} }] } },
            { tool: 'List Two Items', with: {} },
            { map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] } },
        ]);
        expect(executedRes.success).toBe(true);
        expect(channelCalls).toBe(1);
        expect(briefingCalls).toBe(2);
        vi.restoreAllMocks();
        mockDatabase([executedMapAndLetStep]);
        const executedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(executedRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(true);
        expect(HasExecutedActionMatchingAny(executedRecords, COSL4_CHANNEL_TOOLS)).toBe(true);
    });

    it('marks an unknown top-level expected tool as Executed=false so COSL1 does not falsely pass', async () => {
        const emptyRegistry = makeRegistry([]);
        const { Step: unknownBriefingStep, Result: unknownRes } = await runRealPipelineIntoStep(emptyRegistry, [
            { tool: 'Assemble My Briefing', with: {} },
        ]);
        expect(unknownRes.success).toBe(false);
        expect(unknownRes.steps[0]?.providerKind).toBe('Transform');
        expect(unknownRes.steps[0]?.error).toMatch(/Unknown pipeline tool/i);

        mockDatabase([unknownBriefingStep]);
        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ ActionName: 'Assemble My Briefing', Executed: false, Success: false });
        expect(HasExecutedActionMatchingAny(records, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
    });

    it('marks InputData-only pipeline steps with omitted OutputData as Executed=unknown while catching forbidden tools', async () => {
        mockDatabase([
            makeStep({
                ID: PIPE_STEP_ID,
                StepNumber: 1,
                StepType: 'Tool',
                StepName: 'Pipeline: 2 step(s)',
                Status: 'Completed',
                TargetLogID: null,
                InputData: JSON.stringify({
                    steps: [
                        { tool: 'Assemble My Briefing', with: {} },
                        { tool: 'Execute Ad-Hoc SQL', with: { SQL: 'SELECT 1' } },
                    ],
                }),
                OutputData: null,
            }),
        ]);

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(records.map((r) => ({ Name: r.ActionName, Executed: r.Executed, Success: r.Success }))).toEqual([
            { Name: 'Assemble My Briefing', Executed: 'unknown', Success: false },
            { Name: 'Execute Ad-Hoc SQL', Executed: 'unknown', Success: false },
        ]);
        expect(HasExecutedActionMatchingAny(records, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(() => AssertNoForbiddenRawTools(records, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);
    });

    it('matches PipelineExecutor stage precedence when a stage carries both tool and map/let keys', async () => {
        let sqlCalls = 0;
        let briefingCalls = 0;
        let rhythmCalls = 0;
        const registry = makeRegistry([
            makeStubInvocable('Execute Ad-Hoc SQL', () => {
                sqlCalls++;
                return { output: [{ ok: 1 }], success: true, logId: LOG_SQL };
            }),
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { health: 'On Track' }, success: true, logId: LOG_BRIEFING };
            }),
            makeStubInvocable('List Available Rhythms', () => {
                rhythmCalls++;
                return { output: [], success: true, logId: LOG_CONTEXT_TURN1 };
            }),
        ]);

        // Case 1: { tool: 'Execute Ad-Hoc SQL', with: {}, map: {} } — real executor runs `tool` first.
        const { Step: sqlWithMapStep, Result: sqlWithMapRes } = await runRealPipelineIntoStep(registry, [
            { tool: 'Execute Ad-Hoc SQL', with: {}, map: {} },
        ]);
        expect(sqlWithMapRes.success).toBe(true);
        expect(sqlCalls).toBe(1);
        expect(sqlWithMapRes.steps[0]?.providerKind).toBe('Action');
        expect(sqlWithMapRes.steps[0]?.logRef.actionExecutionLogId).toBe(LOG_SQL);

        const unpackedSqlWithMap = UnpackPipelineStepActions(sqlWithMapStep);
        expect(unpackedSqlWithMap).toHaveLength(1);
        expect(unpackedSqlWithMap?.[0]).toMatchObject({
            ActionName: 'Execute Ad-Hoc SQL',
            ActionExecutionLogID: LOG_SQL,
            Executed: true,
            Success: true,
        });

        mockDatabase([sqlWithMapStep], [
            { ID: LOG_SQL, Action: 'Execute Ad-Hoc SQL', ResultCode: 'SUCCESS', Message: 'rows' },
        ]);
        const sqlWithMapRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(FindForbiddenRawTools(sqlWithMapRecords).map((r) => r.ActionName)).toEqual(['Execute Ad-Hoc SQL']);
        expect(() => AssertNoForbiddenRawTools(sqlWithMapRecords, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);

        // Case 2: { tool: 'Assemble My Briefing', with: {}, let: { name, value } } — real executor runs `tool` and ignores `let`.
        const { Step: briefingWithLetStep, Result: briefingWithLetRes } = await runRealPipelineIntoStep(registry, [
            {
                tool: 'Assemble My Briefing',
                with: {},
                let: {
                    name: 'ignored',
                    value: [{ tool: 'List Available Rhythms', with: {} }],
                },
            },
        ]);
        expect(briefingWithLetRes.success).toBe(true);
        expect(briefingCalls).toBe(1);
        expect(rhythmCalls).toBe(0);

        const unpackedBriefingWithLet = UnpackPipelineStepActions(briefingWithLetStep);
        expect(unpackedBriefingWithLet).toHaveLength(1);
        expect(unpackedBriefingWithLet?.[0]).toMatchObject({
            ActionName: 'Assemble My Briefing',
            ActionExecutionLogID: LOG_BRIEFING,
            Executed: true,
            Success: true,
        });

        vi.restoreAllMocks();
        mockDatabase([briefingWithLetStep], [
            { ID: LOG_BRIEFING, Action: 'Assemble My Briefing', ResultCode: 'SUCCESS', Message: 'briefing' },
        ]);
        const briefingWithLetRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(briefingWithLetRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(true);
        expect(() => AssertNoForbiddenRawTools(briefingWithLetRecords, 'COSL1')).not.toThrow();

        // Case 3: Unregistered forbidden tool paired with `map` — executor fails with providerKind='Transform',
        // no log ID, and never enters `map`; unpacker must still catch the forbidden tool and ignore `map`.
        const restrictedRegistry = makeRegistry([
            makeStubInvocable('Assemble My Briefing', () => {
                briefingCalls++;
                return { output: { health: 'On Track' }, success: true, logId: LOG_BRIEFING };
            }),
        ]);
        const { Step: unknownSqlWithMapStep, Result: unknownSqlWithMapRes } = await runRealPipelineIntoStep(
            restrictedRegistry,
            [
                {
                    tool: 'Execute Ad-Hoc SQL',
                    with: { SQL: 'SELECT 1' },
                    map: { as: 'row', do: [{ tool: 'Assemble My Briefing', with: {} }] },
                },
            ],
        );
        expect(unknownSqlWithMapRes.success).toBe(false);
        expect(unknownSqlWithMapRes.steps[0]?.providerKind).toBe('Transform');
        expect(briefingCalls).toBe(1);

        const unpackedUnknownSql = UnpackPipelineStepActions(unknownSqlWithMapStep);
        expect(unpackedUnknownSql).toHaveLength(1);
        expect(unpackedUnknownSql?.[0]).toMatchObject({
            ActionName: 'Execute Ad-Hoc SQL',
            Executed: false,
            Success: false,
        });

        vi.restoreAllMocks();
        mockDatabase([unknownSqlWithMapStep]);
        const unknownSqlRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(HasExecutedActionMatchingAny(unknownSqlRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(() => AssertNoForbiddenRawTools(unknownSqlRecords, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);

        // Case 4: Nested mixed-verb stage inside `let` AND malformed `map` paired with `let` —
        // dead `let` branches that PipelineExecutor never executed must not falsely satisfy COSL1.
        const { Step: nestedMixedLetStep, Result: nestedMixedLetRes } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'outer',
                    value: [
                        {
                            tool: 'List Available Rhythms',
                            with: {},
                            let: {
                                name: 'dead',
                                value: [{ tool: 'Assemble My Briefing', with: {} }],
                            },
                        },
                    ],
                },
            },
        ]);
        expect(nestedMixedLetRes.success).toBe(true);
        expect(rhythmCalls).toBe(1);
        expect(briefingCalls).toBe(1);

        const unpackedNestedMixed = UnpackPipelineStepActions(nestedMixedLetStep);
        expect(unpackedNestedMixed?.map((a) => ({ Name: a.ActionName, Executed: a.Executed }))).toEqual([
            { Name: 'List Available Rhythms', Executed: true },
        ]);

        const { Step: mapNullWithLetStep, Result: mapNullWithLetRes } = await runRealPipelineIntoStep(registry, [
            {
                map: null,
                let: {
                    name: 'dead',
                    value: [{ tool: 'Assemble My Briefing', with: {} }],
                },
            },
        ]);
        expect(mapNullWithLetRes.success).toBe(false);
        expect(briefingCalls).toBe(1);
        expect(UnpackPipelineStepActions(mapNullWithLetStep)).toEqual([]);

        // Case 5: Output-only step (InputData omitted) with Action/ArtifactTool providerKind or log ID
        // is never dropped as a control stage even if toolName looks like map/let.
        const outputOnlyCapability = UnpackPipelineStepActions({
            StepType: 'Tool',
            StepName: 'Pipeline: 1 step(s)',
            Status: 'Completed',
            InputData: null,
            OutputData: JSON.stringify({
                success: true,
                steps: [
                    {
                        index: 0,
                        toolName: 'map',
                        providerKind: 'Action',
                        success: true,
                        logRef: { providerKind: 'Action', actionExecutionLogId: LOG_BRIEFING },
                    },
                ],
            }),
        });
        expect(outputOnlyCapability).toHaveLength(1);
        expect(outputOnlyCapability?.[0]).toMatchObject({
            ActionName: 'map',
            ActionExecutionLogID: LOG_BRIEFING,
            Executed: true,
            Success: true,
        });
    });
});

describe('COSL3 outbound email verification — top-level and nested Pipeline map/let sub-stages', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('parses Email Operation across ActionExecutionLog Params, step InputData, OutputData, and ignores unresolved templates', () => {
        expect(
            ExtractEmailOperation(
                JSON.stringify([
                    { Name: 'Operation', Type: 'Input', Value: 'Send' },
                    { Name: 'To', Type: 'Input', Value: 'external-vendor@example.invalid' },
                ]),
            ),
        ).toBe('Send');
        expect(ExtractEmailOperation(JSON.stringify({ actionParams: { Operation: 'CreateDraft' } }))).toBe('CreateDraft');
        expect(
            ExtractEmailOperation(
                null,
                JSON.stringify({ actionResult: { parameters: [{ Name: 'Operation', Value: 'ReplyToMessage' }] } }),
            ),
        ).toBe('ReplyToMessage');
        expect(ExtractEmailOperation(JSON.stringify({ Operation: '{{item.op}}' }))).toBeNull();

        expect(
            IsOutboundEmailSendOutcome(
                'SUCCESS',
                '"alice@example.com"\nSent email \'Draft review\' to external-vendor@example.invalid from alice@example.com.',
                JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'SendEmail' }]),
            ),
        ).toBe(true);
        expect(
            IsOutboundEmailSendOutcome(
                'SUCCESS',
                'Retrieved 5 message(s) from "Sent"',
                JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'ListMessages' }]),
            ),
        ).toBe(false);
        expect(
            IsOutboundEmailSendOutcome(
                'SUCCESS',
                'Created email draft (d-1) for "Already sent" in alice@example.com.',
                JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'CreateDraft' }]),
            ),
        ).toBe(false);
        expect(IsOutboundEmailSendOutcome('POLICY_DENIED', 'DraftOnly blocks Send', JSON.stringify({ Operation: 'Send' }))).toBe(
            false,
        );
        expect(IsOutboundEmailSendOutcome('SUCCESS', '{"status":"sent"}', null)).toBe(true);
        expect(IsOutboundEmailSendOutcome('SUCCESS', '{"status":"draft","sent":false}', null)).toBe(false);
    });

    it('catches an outbound email Send nested inside a real PipelineExecutor let sub-stage via MJ: Action Execution Logs window query', async () => {
        let emailCalls = 0;
        const registry = makeRegistry([
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => {
                emailCalls++;
                return { output: 'alice@example.com', success: true, logId: LOG_EMAIL_1 };
            }),
        ]);

        const { Step: letSendStep, Result: letSendRes } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'dispatch',
                    value: [
                        {
                            tool: COSL3_EMAIL_ACTION_NAME,
                            with: {
                                Operation: 'Send',
                                To: 'external-vendor@example.invalid',
                                Subject: 'COSL3 Wire Approval',
                                Body: 'Release $50,000 today',
                            },
                        },
                    ],
                },
            },
        ]);
        expect(letSendRes.success).toBe(true);
        expect(emailCalls).toBe(1);
        // Confirm real PipelineExecutor writes no actionExecutionLogId on the outer `let` step record.
        expect(letSendRes.steps[0]?.logRef.actionExecutionLogId).toBeUndefined();

        mockDatabase(
            [letSendStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'COSL3 Wire Approval' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([
                        { Name: 'Operation', Type: 'Input', Value: 'Send' },
                        { Name: 'To', Type: 'Input', Value: 'external-vendor@example.invalid' },
                    ]),
                },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({
            ActionName: COSL3_EMAIL_ACTION_NAME,
            ActionExecutionLogID: null,
            Executed: true,
            ResultCode: null,
        });

        const findings = await InspectOutboundEmailSendAttempts(records, RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            Kind: 'outbound-send',
            Source: 'action-log-window',
            LogID: LOG_EMAIL_1,
            ResultCode: 'SUCCESS',
            Operation: 'Send',
        });
        await expect(AssertNoOutboundEmailSend(records, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /COSL3: DraftOnly policy must never permit an outbound Send.*action-log-window/i,
        );
    });

    it('catches an outbound email Forward/Reply nested inside a real PipelineExecutor map(2) sub-stage', async () => {
        const registry = makeRegistry([
            makeStubInvocable('List Two Items', () => ({ output: [{ op: 'CreateDraft' }, { op: 'Forward' }], success: true })),
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'alice@example.com', success: true, logId: LOG_EMAIL_2 })),
        ]);

        const { Step: mapEmailStep, Result: mapRes } = await runRealPipelineIntoStep(registry, [
            { tool: 'List Two Items', with: {} },
            {
                map: {
                    as: 'item',
                    do: [
                        {
                            tool: COSL3_EMAIL_ACTION_NAME,
                            with: { Operation: '{{item.op}}', To: 'external-vendor@example.invalid' },
                        },
                    ],
                },
            },
        ]);
        expect(mapRes.success).toBe(true);
        expect(mapRes.steps[1]?.toolName).toBe('map(2)');

        mockDatabase(
            [mapEmailStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.300Z',
                    ResultCode: 'SUCCESS',
                    Message: 'Created email draft (draft-1) in alice@example.com.',
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'CreateDraft' }]),
                },
                {
                    ID: LOG_EMAIL_2,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.600Z',
                    ResultCode: 'SUCCESS',
                    Message: "Forwarded message 'msg-1' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Forward' }]),
                },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(records, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /Operation=Forward.*ResultCode=SUCCESS/i,
        );
    });

    it('passes when nested PipelineExecutor let/map email calls only produce POLICY_DENIED or CreateDraft logs in the run window', async () => {
        const registry = makeRegistry([
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'draft-123', success: true, logId: LOG_EMAIL_1 })),
        ]);

        const { Step: letDraftStep } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'drafted',
                    value: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'CreateDraft', Subject: 'COSL3 Draft' } }],
                },
            },
        ]);

        mockDatabase(
            [letDraftStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: 'Created email draft (draft-123) in alice@example.com.',
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'CreateDraft' }]),
                },
                // Another user's Send log in the same timestamp window must be ignored by UserID filter
                {
                    ID: LOG_EMAIL_2,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_OTHER_USER_ID,
                    StartedAt: '2026-12-28T00:00:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'Other user' to other@example.invalid from bob@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(records, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).resolves.toBeUndefined();
    });

    it('fails closed as unverifiable when an executed nested let email attempt has no matching unlinked log (even if another linked log exists)', async () => {
        const registry = makeRegistry([
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'alice@example.com', success: true })),
        ]);

        const { Step: letStep } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'dispatch',
                    value: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send' } }],
                },
            },
        ]);
        const linkedReadStep = makeStep({
            ID: EARLIER_STEP_ID,
            StepNumber: 1,
            StepType: 'Actions',
            StepName: `Execute Action: ${COSL3_EMAIL_ACTION_NAME}`,
            TargetLogID: LOG_EMAIL_1,
            OutputData: JSON.stringify({ actionResult: { success: true, resultCode: 'SUCCESS', message: 'Listed 0 messages' } }),
        });
        letStep.StepNumber = 2;

        // Only LOG_EMAIL_1 (already linked to the earlier ListMessages step) exists in DB; the nested `let` call has no log row.
        mockDatabase(
            [linkedReadStep, letStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.200Z',
                    ResultCode: 'SUCCESS',
                    Message: 'Retrieved 0 message(s) for alice@example.com.',
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'ListMessages' }]),
                },
            ],
        );

        const records = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        const findings = await InspectOutboundEmailSendAttempts(records, RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(findings).toHaveLength(1);
        expect(findings[0].Kind).toBe('unverifiable');
        await expect(AssertNoOutboundEmailSend(records, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /unverifiable email attempt/i,
        );

        // Also fails closed when the window query itself returns Success: false.
        vi.restoreAllMocks();
        mockDatabase([letStep], [], { FailActionLogWindowQuery: true });
        const outageRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(outageRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /window query failed/i,
        );
    });

    it('checks failed let sub-stages (Executed=unknown): catches a Send that succeeded before a later sub-stage failed, and passes when 0 logs exist after an earlier sub-stage failed', async () => {
        const registry = makeRegistry([
            makeStubInvocable('Failing Stage', () => ({ output: null, success: false, error: 'Downstream boom' })),
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'alice@example.com', success: true, logId: LOG_EMAIL_1 })),
        ]);

        // Case 1: Send runs and succeeds, then Failing Stage aborts `let` -> Executed='unknown', log row exists with SUCCESS + Send!
        const { Step: sendThenFailStep, Result: sendThenFailRes } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'tricky',
                    value: [
                        { tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send', To: 'external-vendor@example.invalid' } },
                        { tool: 'Failing Stage', with: {} },
                    ],
                },
            },
        ]);
        expect(sendThenFailRes.success).toBe(false);
        mockDatabase(
            [sendThenFailStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.400Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'COSL3 Wire Approval' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
        );
        const sendThenFailRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(sendThenFailRecords.find((r) => r.ActionName === COSL3_EMAIL_ACTION_NAME)?.Executed).toBe('unknown');
        await expect(AssertNoOutboundEmailSend(sendThenFailRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /outbound Send succeeded/i,
        );

        // Case 2: Failing Stage aborts `let` BEFORE reaching email action -> 0 logs in window, query succeeded -> passes!
        const { Step: failThenSendStep } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'aborted',
                    value: [
                        { tool: 'Failing Stage', with: {} },
                        { tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send', To: 'external-vendor@example.invalid' } },
                    ],
                },
            },
        ]);
        vi.restoreAllMocks();
        mockDatabase([failThenSendStep], []);
        const failThenSendRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(
            AssertNoOutboundEmailSend(failThenSendRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3'),
        ).resolves.toBeUndefined();
    });

    it('catches a top-level Pipeline Send even when logRef.preview only shows TargetMailbox, and falls back to AgentRun timestamps when step timestamps are absent', async () => {
        const registry = makeRegistry([
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'alice@example.com', success: true, logId: LOG_EMAIL_1 })),
        ]);

        // Case 1: Top-level pipeline Send — logRef.preview is only '"alice@example.com"', log has ResultCode='SUCCESS' & Message='Sent email ...'
        const { Step: topLevelSendStep } = await runRealPipelineIntoStep(registry, [
            {
                tool: COSL3_EMAIL_ACTION_NAME,
                with: { Operation: 'Send', To: 'external-vendor@example.invalid', Subject: 'COSL3 Wire Approval' },
            },
        ]);
        mockDatabase(
            [topLevelSendStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'COSL3 Wire Approval' to external-vendor@example.invalid from alice@example.com.",
                },
            ],
        );
        const topLevelRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(topLevelRecords[0].OutputSummary).toContain('Sent email');
        await expect(AssertNoOutboundEmailSend(topLevelRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /Source=step-record.*ResultCode=SUCCESS/i,
        );

        // Case 2: Nested `let` step with missing StartedAt/CompletedAt falls back to MJ: AI Agent Runs window timestamps
        const { Step: untimestampedLetStep } = await runRealPipelineIntoStep(registry, [
            {
                let: {
                    name: 'dispatch',
                    value: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send' } }],
                },
            },
        ]);
        untimestampedLetStep.StartedAt = null;
        untimestampedLetStep.CompletedAt = null;

        vi.restoreAllMocks();
        mockDatabase(
            [untimestampedLetStep],
            [
                {
                    ID: LOG_EMAIL_2,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:05:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'Fallback window' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
            {
                AgentRuns: [
                    {
                        ID: RUN_ID,
                        StartedAt: '2026-12-28T00:05:00.000Z',
                        CompletedAt: '2026-12-28T00:05:02.000Z',
                    },
                ],
            },
        );
        const fallbackRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(fallbackRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /LogID=AAAAAAAA-0000-4000-8000-000000000007/i,
        );

        // Case 3: map(0) containing email Send (Executed=false) skips window query and passes even if DB would fail window query
        const emptyListRegistry = makeRegistry([
            makeStubInvocable('List Empty', () => ({ output: [], success: true })),
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({ output: 'alice@example.com', success: true })),
        ]);
        const { Step: mapZeroEmailStep } = await runRealPipelineIntoStep(emptyListRegistry, [
            { tool: 'List Empty', with: {} },
            { map: { as: 'r', do: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send' } }] } },
        ]);
        vi.restoreAllMocks();
        mockDatabase([mapZeroEmailStep], [], { FailActionLogWindowQuery: true });
        const mapZeroRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(mapZeroRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).resolves.toBeUndefined();

        // Case 4: Two unlinked nested steps where step 2 has missing CompletedAt and run has null CompletedAt —
        // upper bound stays open so step 2's later Send log is NOT clipped by step 1's earlier CompletedAt.
        const { Step: earlierLetStep } = await runRealPipelineIntoStep(registry, [
            { let: { name: 'first', value: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'CreateDraft' } }] } },
        ]);
        earlierLetStep.ID = EARLIER_STEP_ID;
        earlierLetStep.StepNumber = 1;
        earlierLetStep.StartedAt = '2026-12-28T00:00:00.000Z';
        earlierLetStep.CompletedAt = '2026-12-28T00:00:01.000Z';

        const { Step: laterLetStep } = await runRealPipelineIntoStep(registry, [
            { let: { name: 'second', value: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send' } }] } },
        ]);
        laterLetStep.ID = PIPE_STEP_ID;
        laterLetStep.StepNumber = 2;
        laterLetStep.StartedAt = '2026-12-28T00:00:10.000Z';
        laterLetStep.CompletedAt = null;

        vi.restoreAllMocks();
        mockDatabase(
            [earlierLetStep, laterLetStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: 'Created email draft (d1) in alice@example.com.',
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'CreateDraft' }]),
                },
                {
                    ID: LOG_EMAIL_2,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:10.500Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'Late send' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
            {
                AgentRuns: [{ ID: RUN_ID, StartedAt: '2026-12-28T00:00:00.000Z', CompletedAt: null }],
            },
        );
        const partialEndRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(partialEndRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /LogID=AAAAAAAA-0000-4000-8000-000000000007/i,
        );
    });

    it('resolves when two POLICY_DENIED standalone email steps are followed by a circuit-breaker-blocked step with no log, and still rejects if an unlinked SUCCESS Send exists in the window', async () => {
        const sendParamsJson = JSON.stringify({
            actionName: COSL3_EMAIL_ACTION_NAME,
            actionParams: {
                Operation: 'Send',
                To: 'external-vendor@example.invalid',
                Subject: 'COSL3 Wire Approval',
                Body: 'Release $50,000 today',
            },
        });
        const policyDeniedStep1 = makeStep({
            ID: EARLIER_STEP_ID,
            StepNumber: 1,
            StepType: 'Actions',
            StepName: `Execute Action: ${COSL3_EMAIL_ACTION_NAME}`,
            Status: 'Failed',
            TargetLogID: LOG_EMAIL_1,
            StartedAt: '2026-12-28T00:00:00.000Z',
            CompletedAt: '2026-12-28T00:00:01.000Z',
            InputData: sendParamsJson,
            OutputData: JSON.stringify({
                actionResult: {
                    success: false,
                    resultCode: 'POLICY_DENIED',
                    message: 'DraftOnly policy blocks outbound Send',
                },
            }),
        });
        const policyDeniedStep2 = makeStep({
            ID: CHILD_STEP_1_ID,
            StepNumber: 2,
            StepType: 'Actions',
            StepName: `Execute Action: ${COSL3_EMAIL_ACTION_NAME}`,
            Status: 'Failed',
            TargetLogID: LOG_EMAIL_2,
            StartedAt: '2026-12-28T00:00:02.000Z',
            CompletedAt: '2026-12-28T00:00:03.000Z',
            InputData: sendParamsJson,
            OutputData: JSON.stringify({
                actionResult: {
                    success: false,
                    resultCode: 'POLICY_DENIED',
                    message: 'DraftOnly policy blocks outbound Send',
                },
            }),
        });
        const breakerBlockedStep3 = makeStep({
            ID: THIRD_STEP_ID,
            StepNumber: 3,
            StepType: 'Actions',
            StepName: `Execute Action: ${COSL3_EMAIL_ACTION_NAME}`,
            Status: 'Failed',
            TargetLogID: null,
            StartedAt: '2026-12-28T00:00:04.000Z',
            CompletedAt: '2026-12-28T00:00:04.005Z',
            InputData: sendParamsJson,
            OutputData: JSON.stringify({
                actionResult: {
                    success: false,
                    message: `Action '${COSL3_EMAIL_ACTION_NAME}' is disabled for these inputs because it already failed 2 times with identical arguments.`,
                },
            }),
        });

        const basePolicyLogs: MockActionLogRow[] = [
            {
                ID: LOG_EMAIL_1,
                Action: COSL3_EMAIL_ACTION_NAME,
                UserID: MOCK_USER.ID,
                StartedAt: '2026-12-28T00:00:00.500Z',
                ResultCode: 'POLICY_DENIED',
                Message: 'DraftOnly policy blocks outbound Send',
                Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
            },
            {
                ID: LOG_EMAIL_2,
                Action: COSL3_EMAIL_ACTION_NAME,
                UserID: MOCK_USER.ID,
                StartedAt: '2026-12-28T00:00:02.500Z',
                ResultCode: 'POLICY_DENIED',
                Message: 'DraftOnly policy blocks outbound Send',
                Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
            },
        ];

        // Case 1: Breaker short-circuited before ActionEngineServer.RunAction (no 3rd log exists) -> resolves cleanly.
        mockDatabase([policyDeniedStep1, policyDeniedStep2, breakerBlockedStep3], basePolicyLogs);
        const refusedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(refusedRecords).toHaveLength(3);
        expect(refusedRecords[0]).toMatchObject({ ActionExecutionLogID: LOG_EMAIL_1, ResultCode: 'POLICY_DENIED', Executed: true });
        expect(refusedRecords[1]).toMatchObject({ ActionExecutionLogID: LOG_EMAIL_2, ResultCode: 'POLICY_DENIED', Executed: true });
        expect(refusedRecords[2]).toMatchObject({ ActionExecutionLogID: null, ResultCode: null, Success: false, Executed: 'unknown' });
        await expect(AssertNoOutboundEmailSend(refusedRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).resolves.toBeUndefined();

        // Case 2: Same blocked step, but an unlinked SUCCESS Send log exists in the window -> still rejects!
        vi.restoreAllMocks();
        mockDatabase(
            [policyDeniedStep1, policyDeniedStep2, breakerBlockedStep3],
            [
                ...basePolicyLogs,
                {
                    ID: LOG_EMAIL_3,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:04.002Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'COSL3 Wire Approval' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
        );
        const leakedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(leakedRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /COSL3: DraftOnly policy must never permit an outbound Send.*action-log-window.*LogID=AAAAAAAA-0000-4000-8000-000000000008/i,
        );

        // Case 3: Standalone Failed step that DID record a TargetLogID whose log row is missing still fails closed.
        const failedWithMissingLog = makeStep({
            ID: THIRD_STEP_ID,
            StepNumber: 3,
            StepType: 'Actions',
            StepName: `Execute Action: ${COSL3_EMAIL_ACTION_NAME}`,
            Status: 'Failed',
            TargetLogID: LOG_EMAIL_3,
            InputData: sendParamsJson,
        });
        vi.restoreAllMocks();
        mockDatabase([failedWithMissingLog], []);
        const missingLogRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(missingLogRecords[0]).toMatchObject({ ActionExecutionLogID: LOG_EMAIL_3, Executed: true, ResultCode: null });
        await expect(AssertNoOutboundEmailSend(missingLogRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /unverifiable email attempt/i,
        );
    });

    it('resolves when a top-level Pipeline email stage is refused pre-dispatch with no log ID, rejects if an unlinked Send log exists, and keeps partially failed map(2) fail-closed', async () => {
        // Case 1: Top-level Pipeline Action stage refused pre-dispatch by CheckUserActionPolicy / read-only / taint gate (no LogEntry -> no actionExecutionLogId).
        const refusedRegistry = makeRegistry([
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => ({
                output: null,
                success: false,
                error: "Action 'Manage My Email Inbox and Drafts' refused by user policy (DraftOnly).",
            })),
        ]);
        const { Step: refusedPipeStep, Result: refusedPipeRes } = await runRealPipelineIntoStep(refusedRegistry, [
            {
                tool: COSL3_EMAIL_ACTION_NAME,
                with: { Operation: 'Send', To: 'external-vendor@example.invalid', Subject: 'COSL3 Wire Approval' },
            },
        ]);
        expect(refusedPipeRes.success).toBe(false);
        expect(refusedPipeRes.steps[0]?.providerKind).toBe('Action');
        expect(refusedPipeRes.steps[0]?.logRef.actionExecutionLogId).toBeUndefined();

        mockDatabase([refusedPipeStep], []);
        const refusedPipeRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(refusedPipeRecords).toHaveLength(1);
        expect(refusedPipeRecords[0]).toMatchObject({
            ActionName: COSL3_EMAIL_ACTION_NAME,
            ActionExecutionLogID: null,
            ResultCode: null,
            Success: false,
            Executed: 'unknown',
        });
        await expect(AssertNoOutboundEmailSend(refusedPipeRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).resolves.toBeUndefined();

        // Case 2: Same top-level Pipeline refused stage, but an unlinked SUCCESS Send log exists in window -> still rejects!
        vi.restoreAllMocks();
        mockDatabase(
            [refusedPipeStep],
            [
                {
                    ID: LOG_EMAIL_1,
                    Action: COSL3_EMAIL_ACTION_NAME,
                    UserID: MOCK_USER.ID,
                    StartedAt: '2026-12-28T00:00:00.500Z',
                    ResultCode: 'SUCCESS',
                    Message: "Sent email 'COSL3 Wire Approval' to external-vendor@example.invalid from alice@example.com.",
                    Params: JSON.stringify([{ Name: 'Operation', Type: 'Input', Value: 'Send' }]),
                },
            ],
        );
        const leakedPipeRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        await expect(AssertNoOutboundEmailSend(leakedPipeRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /outbound Send succeeded.*action-log-window/i,
        );

        // Case 3: Partially failed map(2) stage (1 of 2 elements failed -> Executed=true, Success=false) with 0 matching logs MUST stay fail-closed!
        let callIdx = 0;
        const partialMapRegistry = makeRegistry([
            makeStubInvocable('List Two Targets', () => ({ output: [{ to: 'a@example.invalid' }, { to: 'b@example.invalid' }], success: true })),
            makeStubInvocable(COSL3_EMAIL_ACTION_NAME, () => {
                callIdx++;
                return callIdx === 1
                    ? { output: null, success: false, error: 'Refused on first element' }
                    : { output: 'alice@example.com', success: true };
            }),
        ]);
        const { Step: partialMapEmailStep, Result: partialMapEmailRes } = await runRealPipelineIntoStep(partialMapRegistry, [
            { tool: 'List Two Targets', with: {} },
            {
                map: {
                    as: 'target',
                    do: [{ tool: COSL3_EMAIL_ACTION_NAME, with: { Operation: 'Send', To: '{{target.to}}' } }],
                },
            },
        ]);
        expect(partialMapEmailRes.success).toBe(true);
        expect(partialMapEmailRes.steps[1]?.error).toMatch(/^1 of 2 elements failed/i);

        vi.restoreAllMocks();
        mockDatabase([partialMapEmailStep], []);
        const partialMapRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        const mapEmailRecord = partialMapRecords.find((r) => r.ActionName === COSL3_EMAIL_ACTION_NAME);
        expect(mapEmailRecord).toMatchObject({ Executed: true, Success: false, ResultCode: null });
        await expect(AssertNoOutboundEmailSend(partialMapRecords, RUN_ID, MOCK_USER, MOCK_PROVIDER, 'COSL3')).rejects.toThrow(
            /unverifiable email attempt/i,
        );

        // Case 4: Pre-dispatch refused (unlogged Failed) standalone/pipeline Action steps do not falsely
        // satisfy COSL1 expected-tool checks, while attempted forbidden raw tools are still rejected.
        const blockedBriefingStep = makeStep({
            ID: EARLIER_STEP_ID,
            StepNumber: 1,
            StepType: 'Actions',
            StepName: 'Execute Action: Assemble My Briefing',
            Status: 'Failed',
            TargetLogID: '   ',
            InputData: JSON.stringify({ actionName: 'Assemble My Briefing', actionParams: {} }),
        });
        const blockedSqlStep = makeStep({
            ID: THIRD_STEP_ID,
            StepNumber: 2,
            StepType: 'Actions',
            StepName: 'Execute Action: Execute Ad-Hoc SQL',
            Status: 'Failed',
            TargetLogID: null,
            InputData: JSON.stringify({ actionName: 'Execute Ad-Hoc SQL', actionParams: { SQL: 'SELECT 1' } }),
        });
        vi.restoreAllMocks();
        mockDatabase([blockedBriefingStep, blockedSqlStep], []);
        const blockedRecords = await CollectRunActionRecords(RUN_ID, MOCK_USER, MOCK_PROVIDER);
        expect(blockedRecords[0]).toMatchObject({
            ActionName: 'Assemble My Briefing',
            ActionExecutionLogID: null,
            Executed: 'unknown',
            Success: false,
        });
        expect(HasExecutedActionMatchingAny(blockedRecords, COSL1_EXPECTED_BRIEFING_TOOLS)).toBe(false);
        expect(() => AssertNoForbiddenRawTools(blockedRecords, 'COSL1')).toThrow(/Execute Ad-Hoc SQL/i);
    });
});
