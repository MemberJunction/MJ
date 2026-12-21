/**
 * The agent run diagnostic tools pass caller values to the database only as literal values:
 * agent names are quoted, run IDs must be UUIDs, and the status must be one of the listed values.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunViewParams, UserInfo } from '@memberjunction/core';
import type { MCPSessionContext, ToolConfig } from '../Server.js';

const RUN_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

const { state } = vi.hoisted(() => ({
    state: {
        views: [] as RunViewParams[],
        loads: [] as string[],
        rows: [] as Record<string, unknown>[],
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: class {
            async RunView(params: RunViewParams) {
                state.views.push(params);
                return { Success: true, Results: state.rows, RowCount: state.rows.length, TotalRowCount: state.rows.length, ErrorMessage: '' };
            }
        },
        Metadata: class {
            async GetEntityObject() {
                return {
                    ID: RUN_ID,
                    Agent: 'Research Agent',
                    AgentID: 'b1b2c3d4-e5f6-7890-abcd-ef1234567890',
                    Status: 'Success',
                    StartedAt: new Date('2026-01-01T00:00:00Z'),
                    CompletedAt: new Date('2026-01-01T00:00:05Z'),
                    TotalTokensUsed: 42,
                    TotalCost: 0.5,
                    async Load(id: string) {
                        state.loads.push(id);
                        return id === RUN_ID;
                    },
                };
            }
        },
    };
});

vi.mock('@memberjunction/server', () => ({}));

import { loadAgentRunDiagnosticTools } from '../Server.js';

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });
const session: MCPSessionContext = { user: caller, authMethod: 'apiKey' };

function tool(name: string): ToolConfig {
    const tools: ToolConfig[] = [];
    loadAgentRunDiagnosticTools((c) => tools.push(c), session);
    const found = tools.find((t) => t.name === name);
    if (!found) throw new Error(`tool ${name} was not registered`);
    return found;
}

function step(n: number): Record<string, unknown> {
    return {
        ID: `step-${n}`, StepNumber: n, StepName: `Step ${n}`, StepType: 'Prompt', Status: 'Completed',
        StartedAt: new Date('2026-01-01T00:00:00Z'), CompletedAt: new Date('2026-01-01T00:00:01Z'),
        InputData: 'in', OutputData: 'out', ErrorMessage: null,
    };
}

const RUN_ID_TOOLS = ['Get_Agent_Run_Summary', 'Get_Agent_Run_Step_Detail', 'Get_Agent_Run_Step_Full_Data'];

describe('agent run diagnostic tools', () => {
    beforeEach(() => {
        state.views = [];
        state.loads = [];
        state.rows = [];
    });

    describe('List_Recent_Agent_Runs', () => {
        it('returns the rows the view returns', async () => {
            state.rows = [{ ID: RUN_ID, Agent: 'Research Agent', Status: 'Success' }];
            const out = await tool('List_Recent_Agent_Runs').execute({ agentName: 'Research', status: 'Success', days: 7, limit: 10 }, session);

            expect(JSON.parse(out)).toEqual(state.rows);
            expect(state.views[0].ExtraFilter).toMatch(/^StartedAt >= '[^']+' AND Agent LIKE '%Research%' AND Status = 'Success'$/);
            expect(state.views[0].MaxRows).toBe(10);
        });

        it('applies no status filter for all', async () => {
            await tool('List_Recent_Agent_Runs').execute({ status: 'all', days: 7, limit: 10 }, session);

            expect(state.views[0].ExtraFilter).toMatch(/^StartedAt >= '[^']+'$/);
        });

        it.each([
            ["O'Brien", "O''Brien"],
            ["x' OR 1=1 --", "x'' OR 1=1 --"],
            ["'; DELETE FROM Runs; --", "''; DELETE FROM Runs; --"],
        ])('treats agent name case %# as a literal value', async (agentName, quoted) => {
            await tool('List_Recent_Agent_Runs').execute({ agentName, status: 'all', days: 7, limit: 10 }, session);

            const filter = state.views[0].ExtraFilter as string;
            expect(filter.endsWith(` AND Agent LIKE '%${quoted}%'`)).toBe(true);
        });

        it.each(["Success' OR 1=1 --", 'Unknown'])('rejects status case %#', async (status) => {
            const out = await tool('List_Recent_Agent_Runs').execute({ status, days: 7, limit: 10 }, session);

            expect(JSON.parse(out).error).toMatch(/Invalid status filter/);
            expect(state.views).toHaveLength(0);
        });
    });

    describe.each(RUN_ID_TOOLS)('%s', (name) => {
        it.each(['not-a-uuid', `${RUN_ID}' OR 1=1 --`, "' OR '1'='1"])('rejects a malformed run ID (case %#)', async (runId) => {
            const out = await tool(name).execute({ runId, stepNumber: 1 }, session);

            expect(JSON.parse(out).error).toMatch(/Invalid run ID/);
            expect(state.views).toHaveLength(0);
            expect(state.loads).toHaveLength(0);
        });

        it('declares the run ID as a UUID', () => {
            const params = tool(name).parameters;
            expect(params.safeParse({ runId: 'not-a-uuid', stepNumber: 1 }).success).toBe(false);
            expect(params.safeParse({ runId: RUN_ID, stepNumber: 1 }).success).toBe(true);
        });
    });

    it('Get_Agent_Run_Summary returns the run with its steps', async () => {
        state.rows = [step(1), step(2)];
        const out = JSON.parse(await tool('Get_Agent_Run_Summary').execute({ runId: RUN_ID }, session));

        expect(state.loads).toEqual([RUN_ID]);
        expect(state.views[0].ExtraFilter).toBe(`AgentRunID = '${RUN_ID}'`);
        expect(out).toMatchObject({ runId: RUN_ID, agentName: 'Research Agent', status: 'Success', duration: 5000, stepCount: 2, hasErrors: false });
        expect(out.steps.map((s: { stepNumber: number }) => s.stepNumber)).toEqual([1, 2]);
    });

    it('Get_Agent_Run_Step_Detail returns the requested step', async () => {
        state.rows = [step(1), step(2)];
        const out = JSON.parse(await tool('Get_Agent_Run_Step_Detail').execute({ runId: RUN_ID, stepNumber: 2, maxChars: 5000 }, session));

        expect(state.views[0].ExtraFilter).toBe(`AgentRunID = '${RUN_ID}'`);
        expect(out).toMatchObject({ stepNumber: 2, stepName: 'Step 2', input: { data: 'in', truncated: false }, output: { data: 'out', truncated: false } });
    });
});
