/**
 * The agent run diagnostic tools pass caller values to the database only as literal values:
 * agent names are quoted, run IDs must be UUIDs, and the status must be one of the listed values.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldPermissionAccess, RunViewParams, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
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

const { fsCalls } = vi.hoisted(() => ({ fsCalls: [] as string[] }));

vi.mock('fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs/promises')>();
    const record = (name: string) => async () => { fsCalls.push(name); };
    return {
        ...actual,
        default: { ...actual, writeFile: record('writeFile'), appendFile: record('appendFile'), mkdir: record('mkdir') },
        writeFile: record('writeFile'),
        appendFile: record('appendFile'),
        mkdir: record('mkdir'),
    };
});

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

const AUDITOR_ROLE_ID = 'A0000000-0000-4000-8000-000000000001';
const VIEWER_ROLE_ID = 'A0000000-0000-4000-8000-000000000002';
const STEP_ENTITY_ID = 'C0000000-0000-4000-8000-000000000001';

/** Steps whose `InputData` only auditors may read, and whose `Secret` is encrypted and not cleared for the API. */
function stepEntity(): EntityInfo {
    const both = [AUDITOR_ROLE_ID, VIEWER_ROLE_ID];
    const field = (id: string, seq: number, name: string, roles: string[], extra: Record<string, unknown> = {}) => ({
        ID: id, EntityID: STEP_ENTITY_ID, Sequence: seq, Name: name, Entity: 'MJ: AI Agent Run Steps', Type: 'nvarchar', AllowsNull: true,
        EntityFieldPermissions: roles.map((roleId, i) => ({
            ID: `${id}-open-${i}`, EntityFieldID: id, RoleID: roleId,
            ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.Allow, CreateAccess: FieldPermissionAccess.Allow,
        })),
        ...extra,
    });
    return new EntityInfo({
        ID: STEP_ENTITY_ID, Name: 'MJ: AI Agent Run Steps', SchemaName: '__mj', BaseTable: 'AIAgentRunStep',
        BaseView: 'vwAIAgentRunSteps', EnableFieldLevelSecurity: true,
        Fields: [
            { ...field('s-id', 1, 'ID', both), IsPrimaryKey: true, Type: 'uniqueidentifier' },
            field('s-name', 2, 'StepName', both),
            field('s-input', 3, 'InputData', [AUDITOR_ROLE_ID]),
            field('s-output', 4, 'OutputData', both),
            field('s-secret', 5, 'Secret', both, { Encrypt: true, AllowDecryptInAPI: false }),
        ],
    });
}

function roleUser(roleId: string, id: string): UserInfo {
    return new UserInfo(null, {
        ID: id, Name: `User ${id}`, Email: `${id}@example.com`, IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: id, RoleID: roleId, Role: `Role-${roleId}` })],
    });
}

function storedStep(entity: EntityInfo, outputData: string): Record<string, unknown> {
    const row = { ID: 'step-1', StepName: 'Plan', InputData: 'private input', OutputData: outputData, Secret: 'plain secret' };
    return { ...row, StepNumber: 1, Status: 'Completed', EntityInfo: entity, GetAll: () => ({ ...row }) };
}

describe('Get_Agent_Run_Step_Full_Data response', () => {
    const entity = stepEntity();
    const auditor = roleUser(AUDITOR_ROLE_ID, 'auditor');
    const viewer = roleUser(VIEWER_ROLE_ID, 'viewer');

    function run(user: UserInfo, props: Record<string, unknown>) {
        const tools: ToolConfig[] = [];
        const context: MCPSessionContext = { user, authMethod: 'apiKey' };
        loadAgentRunDiagnosticTools((c) => tools.push(c), context);
        const found = tools.find((t) => t.name === 'Get_Agent_Run_Step_Full_Data');
        if (!found) throw new Error('tool was not registered');
        return found.execute(props, context);
    }

    beforeEach(() => {
        state.views = [];
        state.loads = [];
        state.rows = [];
        fsCalls.length = 0;
    });

    it('takes only the run ID and step number', () => {
        const tools: ToolConfig[] = [];
        loadAgentRunDiagnosticTools((c) => tools.push(c), session);
        const params = tools.find((t) => t.name === 'Get_Agent_Run_Step_Full_Data')?.parameters;
        expect(params && Object.keys(params.shape)).toEqual(['runId', 'stepNumber']);
    });

    it.each([undefined, 'out.json', '/etc/step.json', '../../step.json'])('returns the step data only in the response (case %#)', async (outputFile) => {
        state.rows = [storedStep(entity, 'out')];
        await run(auditor, { runId: RUN_ID, stepNumber: 1, outputFile });

        expect(fsCalls).toEqual([]);
    });

    it('returns large step data inline', async () => {
        const large = 'x'.repeat(20000);
        state.rows = [storedStep(entity, large)];
        const out = JSON.parse(await run(auditor, { runId: RUN_ID, stepNumber: 1 }));

        expect(out.success).toBe(true);
        expect(out.inlineData.OutputData).toBe(large);
        expect(out.stepSummary).toEqual({ stepNumber: 1, stepName: 'Plan', status: 'Completed', inputLength: 13, outputLength: 20000 });
        expect(out).not.toHaveProperty('filePath');
    });

    it('leaves out fields the caller may not read and masks encrypted fields', async () => {
        state.rows = [storedStep(entity, 'out')];
        const out = JSON.parse(await run(viewer, { runId: RUN_ID, stepNumber: 1 }));

        expect(out.inlineData).toEqual({ ID: 'step-1', StepName: 'Plan', OutputData: 'out', Secret: ENCRYPTED_SENTINEL });
    });

    it('returns every readable field to a caller who may read them all', async () => {
        state.rows = [storedStep(entity, 'out')];
        const out = JSON.parse(await run(auditor, { runId: RUN_ID, stepNumber: 1 }));

        expect(out.inlineData).toEqual({ ID: 'step-1', StepName: 'Plan', InputData: 'private input', OutputData: 'out', Secret: ENCRYPTED_SENTINEL });
    });
});
