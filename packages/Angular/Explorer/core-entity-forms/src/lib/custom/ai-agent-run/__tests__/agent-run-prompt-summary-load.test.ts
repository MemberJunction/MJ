/**
 * Regression test for #6399: opening an agent run (or expanding a sub-agent run) must load
 * lightweight `MJ: AI Prompt Runs` summary projections (`ResultType: 'simple'` with explicit
 * `Fields`) rather than full entity rows carrying multi-hundred-KB `Messages` and `Result` blobs.
 *
 * Uses only the public `AIAgentRunDataHelper` API present on unmodified base so this spec compiles
 * and fails with a behavioral assertion error before the fix, then passes after.
 */
import { describe, expect, it } from 'vitest';
import type { RunViewParams } from '@memberjunction/core';
import type { MJAIAgentRunStepEntity } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AIAgentRunDataHelper } from '../ai-agent-run-data.service';

type StepRow = Pick<
    MJAIAgentRunStepEntity,
    | 'ID'
    | 'AgentRunID'
    | 'StepNumber'
    | 'StepType'
    | 'StepName'
    | 'Status'
    | 'StartedAt'
    | 'TargetLogID'
    | 'PayloadAtStart'
    | 'PayloadAtStartSourceStepID'
    | 'PayloadAtEnd'
>;

type PromptRunRow = {
    ID: string;
    Model: string | null;
    Vendor: string | null;
    Status: string;
    Success: boolean;
    RunAt: Date;
    CompletedAt: Date | null;
    ExecutionTimeMS: number | null;
    TokensUsed: number | null;
    TotalCost: number | null;
    Messages: string | null;
    Result: string | null;
};

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUB_RUN_ID = '22222222-2222-4222-8222-222222222222';
const PROMPT_RUN_ID_1 = '33333333-3333-4333-8333-333333333331';
const PROMPT_RUN_ID_2 = '33333333-3333-4333-8333-333333333332';

const HEAVY_BLOB_FIELDS = [
    'Messages',
    'Result',
    'ValidationAttempts',
    'ValidationSummary',
    'FailoverErrors',
    'ModelSelection',
    'ErrorDetails',
] as const;

const REQUIRED_SUMMARY_FIELDS = [
    'ID',
    'Model',
    'Vendor',
    'Status',
    'Success',
    'RunAt',
    'CompletedAt',
    'ExecutionTimeMS',
    'TokensUsed',
    'TotalCost',
] as const;

function promptStepsFor(agentRunId: string, promptRunIds: string[]): StepRow[] {
    const baseTime = new Date('2026-12-22T12:00:00.000Z').getTime();
    return promptRunIds.map((promptRunId, idx) => ({
        ID: `${agentRunId.slice(0, 8)}-0000-4000-8000-00000000000${idx + 1}`,
        AgentRunID: agentRunId,
        StepNumber: idx + 1,
        StepType: 'Prompt',
        StepName: `Prompt Step ${idx + 1}`,
        Status: 'Completed',
        StartedAt: new Date(baseTime + idx * 1000),
        TargetLogID: promptRunId,
        PayloadAtStart: null,
        PayloadAtStartSourceStepID: null,
        PayloadAtEnd: null,
    }));
}

function fullPromptRunRow(id: string): PromptRunRow {
    return {
        ID: id,
        Model: 'Gemini 2.5 Pro',
        Vendor: 'Google',
        Status: 'Completed',
        Success: true,
        RunAt: new Date('2026-12-22T12:00:00.000Z'),
        CompletedAt: new Date('2026-12-22T12:00:02.000Z'),
        ExecutionTimeMS: 2000,
        TokensUsed: 1234,
        TotalCost: 0.0123,
        Messages: 'x'.repeat(700_000),
        Result: 'y'.repeat(100_000),
    };
}

/** Projects a row onto `params.Fields` when provided, mimicking GraphQL/SQL column selection. */
function projectRow(row: PromptRunRow, fields?: string[]): Record<string, unknown> {
    if (!fields || fields.length === 0) {
        return { ...row };
    }
    const projected: Record<string, unknown> = {};
    for (const field of fields) {
        if (field in row) {
            projected[field] = row[field as keyof PromptRunRow];
        }
    }
    return projected;
}

describe('AIAgentRunDataHelper prompt run summary loading (#6399)', () => {
    it('loads lightweight summary fields without Messages/Result when opening an agent run', async () => {
        const promptQueries: RunViewParams[] = [];
        const steps = promptStepsFor(RUN_ID, [PROMPT_RUN_ID_1, PROMPT_RUN_ID_2]);
        const fullRows = [fullPromptRunRow(PROMPT_RUN_ID_1), fullPromptRunRow(PROMPT_RUN_ID_2)];

        const provider = CreateFakeProvider<Record<string, unknown>>({
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === 'MJ: AI Agent Run Steps') {
                    return steps as unknown as Record<string, unknown>[];
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    promptQueries.push(params);
                    return fullRows.map((row) => projectRow(row, params.Fields));
                }
                return [];
            },
        });

        const helper = new AIAgentRunDataHelper();
        helper.Provider = provider;

        await helper.LoadAgentRunData(RUN_ID);

        expect(promptQueries).toHaveLength(1);
        const query = promptQueries[0];
        expect(query.ResultType).toBe('simple');
        expect(Array.isArray(query.Fields)).toBe(true);
        for (const summaryField of REQUIRED_SUMMARY_FIELDS) {
            expect(query.Fields).toContain(summaryField);
        }
        for (const blobField of HEAVY_BLOB_FIELDS) {
            expect(query.Fields).not.toContain(blobField);
        }

        const loadedPromptRuns = helper.GetCurrentData().promptRuns as unknown as Array<Record<string, unknown>>;
        expect(loadedPromptRuns).toHaveLength(2);
        expect(loadedPromptRuns[0]['Model']).toBe('Gemini 2.5 Pro');
        expect(loadedPromptRuns[0]['Vendor']).toBe('Google');
        expect(loadedPromptRuns[0]['Messages']).toBeUndefined();
        expect(loadedPromptRuns[0]['Result']).toBeUndefined();
    });

    it('loads lightweight summary fields without Messages/Result when expanding a sub-agent run', async () => {
        const promptQueries: RunViewParams[] = [];
        const steps = promptStepsFor(SUB_RUN_ID, [PROMPT_RUN_ID_1]);
        const fullRows = [fullPromptRunRow(PROMPT_RUN_ID_1)];

        const provider = CreateFakeProvider<Record<string, unknown>>({
            runViewResults: (params: RunViewParams) => {
                if (params.EntityName === 'MJ: AI Agent Run Steps') {
                    return steps as unknown as Record<string, unknown>[];
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    promptQueries.push(params);
                    return fullRows.map((row) => projectRow(row, params.Fields));
                }
                return [];
            },
        });

        const helper = new AIAgentRunDataHelper();
        helper.Provider = provider;

        const { promptRuns } = await helper.LoadSubAgentData(SUB_RUN_ID);

        expect(promptQueries).toHaveLength(1);
        const query = promptQueries[0];
        expect(query.ResultType).toBe('simple');
        expect(Array.isArray(query.Fields)).toBe(true);
        for (const summaryField of REQUIRED_SUMMARY_FIELDS) {
            expect(query.Fields).toContain(summaryField);
        }
        for (const blobField of HEAVY_BLOB_FIELDS) {
            expect(query.Fields).not.toContain(blobField);
        }

        const loaded = promptRuns as unknown as Array<Record<string, unknown>>;
        expect(loaded).toHaveLength(1);
        expect(loaded[0]['Model']).toBe('Gemini 2.5 Pro');
        expect(loaded[0]['Messages']).toBeUndefined();
        expect(loaded[0]['Result']).toBeUndefined();
    });
});
