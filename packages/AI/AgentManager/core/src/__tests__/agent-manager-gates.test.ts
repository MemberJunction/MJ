import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { RunView, type RunViewResult, type UserInfo } from '@memberjunction/core';
import type {
    AgentSpec,
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentArchitectAgent } from '../agents/architect-agent';
import { PlanningDesignerAgent, type PlanningDesignerPayload } from '../agents/planning-designer-agent';
import { FLOW_AGENT_TYPE_ID, LOOP_AGENT_TYPE_ID } from '../agent-spec-diagnostics';

const VALID_ACTION_ID = '11111111-1111-4111-8111-111111111111';
const VALID_SUBAGENT_ID = '22222222-2222-4222-8222-222222222222';
const MISSING_SUBAGENT_ID = '33333333-3333-4333-8333-333333333333';
const VALID_AGENT_ID = '44444444-4444-4444-8444-444444444444';

class HarnessArchitectAgent extends AgentArchitectAgent {
    public async RunValidateSpec(
        spec: AgentSpec,
        params: ExecuteAgentParams = {} as ExecuteAgentParams,
    ): Promise<{ errors: string[]; correctedSpec?: AgentSpec }> {
        return this.validateAgentSpec(spec, params);
    }

    public async RunValidateNextStep(
        params: ExecuteAgentParams,
        nextStep: BaseAgentNextStep<AgentSpec & { modificationPlan?: string }>,
        currentPayload: AgentSpec & { modificationPlan?: string },
    ): Promise<BaseAgentNextStep<AgentSpec & { modificationPlan?: string }>> {
        return this.validateSuccessNextStep(
            params,
            nextStep,
            currentPayload,
            {} as MJAIAgentRunEntityExtended,
            {} as MJAIAgentRunStepEntityExtended,
        );
    }
}

class HarnessPlanningDesigner extends PlanningDesignerAgent {
    public ActionCounts = new Map<string, number>();
    public SubAgentCounts = new Map<string, number>();

    public async RunCheckResearch(payload: PlanningDesignerPayload): Promise<string[]> {
        return this.checkResearchRequirements(
            {} as MJAIAgentEntityExtended,
            { ID: 'run-1' } as MJAIAgentRunEntityExtended,
            payload,
        );
    }

    protected override async getActionExecutionCount(_runId: string, actionId: string): Promise<number> {
        return this.ActionCounts.get(actionId) ?? 0;
    }

    protected override async getSubAgentExecutionCount(_runId: string, subAgentId: string): Promise<number> {
        return this.SubAgentCounts.get(subAgentId) ?? 0;
    }
}

function mockRunView(resultsByEntity: Record<string, Array<{ ID: string }>>): ReturnType<typeof vi.spyOn> {
    return vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
        const rows = resultsByEntity[params.EntityName ?? ''] ?? [];
        return {
            Success: true,
            Results: rows,
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        } as RunViewResult;
    });
}

describe('AgentArchitectAgent upgraded grounding & modification safety gates', () => {
    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'AgentTypes', 'get').mockReturnValue([
            { ID: FLOW_AGENT_TYPE_ID, Name: 'Flow' } as MJAIAgentTypeEntity,
            { ID: LOOP_AGENT_TYPE_ID, Name: 'Loop' } as MJAIAgentTypeEntity,
        ]);
        vi.spyOn(AIEngine.Instance, 'ModelTypes', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects @lookup: TypeID, invalid InvocationMode, and validates Flow step ActionIDs against MJ: Actions', async () => {
        mockRunView({ 'MJ: Actions': [{ ID: VALID_ACTION_ID }] });
        const architect = new HarnessArchitectAgent();

        const spec: AgentSpec = {
            ID: '',
            Name: 'Hallucinated Flow',
            TypeID: '@lookup:MJ: AI Agent Types.Name=Flow',
            InvocationMode: 'User' as AgentSpec['InvocationMode'],
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
            Prompts: [],
            Steps: [
                {
                    ID: '',
                    Name: 'Hallucinated Step',
                    StepType: 'Action',
                    StartingStep: true,
                    ActionID: '99999999-9999-4999-8999-999999999999',
                },
            ],
            Paths: [],
        };

        const { errors } = await architect.RunValidateSpec(spec, { contextUser: { ID: 'u1' } as UserInfo } as ExecuteAgentParams);
        const joined = errors.join('\n');
        expect(joined).toContain('@lookup:');
        expect(joined).toContain('InvocationMode must be "Any", "Sub-Agent", or "Top-Level"');
        expect(joined).toContain('99999999-9999-4999-8999-999999999999');
    });

    it('rejects fabricated related SubAgent.ID not found in MJ: AI Agents', async () => {
        mockRunView({
            'MJ: Actions': [{ ID: VALID_ACTION_ID }],
            'MJ: AI Agents': [{ ID: VALID_SUBAGENT_ID }],
        });
        const architect = new HarnessArchitectAgent();

        const spec: AgentSpec = {
            ID: '',
            Name: 'Grounded Loop Agent',
            TypeID: LOOP_AGENT_TYPE_ID,
            Status: 'Active',
            InvocationMode: 'Top-Level',
            StartingPayloadValidationMode: 'Fail',
            Actions: [{ AgentActionID: '', ActionID: VALID_ACTION_ID, Status: 'Active' }],
            SubAgents: [
                {
                    Type: 'related',
                    SubAgent: { ID: MISSING_SUBAGENT_ID, Name: 'Ghost Agent', StartingPayloadValidationMode: 'Fail' },
                    SubAgentInputMapping: { '*': 'input' },
                },
            ],
            Prompts: [
                {
                    ID: '',
                    PromptID: '',
                    PromptName: 'Main',
                    PromptDescription: 'Main',
                    PromptText: 'Run clean workflow.',
                    PromptTypeID: '',
                },
            ],
        };

        const { errors } = await architect.RunValidateSpec(spec, { contextUser: { ID: 'u1' } as UserInfo } as ExecuteAgentParams);
        expect(errors.join('\n')).toContain(`Related SubAgent "Ghost Agent" with ID "${MISSING_SUBAGENT_ID}" was not found`);
    });

    it('blocks modification mode if AgentSpec.ID is cleared or mutated', async () => {
        mockRunView({ 'MJ: Actions': [] });
        const architect = new HarnessArchitectAgent();
        const prior: AgentSpec & { modificationPlan?: string } = {
            ID: VALID_AGENT_ID,
            Name: 'Existing Agent',
            TypeID: LOOP_AGENT_TYPE_ID,
            Status: 'Active',
            StartingPayloadValidationMode: 'Fail',
            Prompts: [
                { ID: '', PromptID: '', PromptName: 'P', PromptDescription: 'P', PromptText: 'Hello', PromptTypeID: '' },
            ],
            modificationPlan: 'Update prompt wording only.',
        };

        const result = await architect.RunValidateNextStep(
            { agent: {} } as ExecuteAgentParams,
            {
                step: 'Success',
                terminate: true,
                payloadChangeRequest: { updateElements: { ID: '' } },
            },
            prior,
        );

        expect(result.step).toBe('Retry');
        expect(result.retryInstructions).toContain(`preserve the existing AgentSpec.ID ("${VALID_AGENT_ID}")`);
    });
});

describe('PlanningDesignerAgent upgraded research & security gates', () => {
    const FIND_AGENTS_ID = 'EF610103-E48D-4D9C-8DA2-1CF5B05F8AB6';
    const FIND_ACTIONS_ID = 'FD932133-CB1D-4C96-8EFC-14F0C8CE045B';

    it('accepts an explicit Inbox repair and still rejects a new unsafe attachment in the same plan', async () => {
        const planner = new HarnessPlanningDesigner();
        const repair = {
            ID: VALID_AGENT_ID,
            TechnicalDesign: 'Use Get Record on MJ: Inbox Threads.',
            modificationPlan: 'Remove `Get Record` from `MJ: Inbox Threads`.',
        };
        expect(await planner.RunCheckResearch(repair)).toEqual([]);
        const unsafe = { ...repair, modificationPlan: repair.modificationPlan + ' Attach Run Ad-hoc Query to MJ: Inbox Threads.' };
        expect((await planner.RunCheckResearch(unsafe)).join(' ')).toContain('SECURITY VIOLATION');
    });

    it('rejects raw Get Record targeting MJ: Inbox Threads (#8324) and requires Connected Account policy', async () => {
        const planner = new HarnessPlanningDesigner();
        planner.ActionCounts.set(FIND_AGENTS_ID, 1);
        planner.ActionCounts.set(FIND_ACTIONS_ID, 1);

        const violations = await planner.RunCheckResearch({
            FunctionalRequirements: 'Read my Outlook inbox and summarize VIP sponsor emails.',
            TechnicalDesign: 'Use Get Record on MJ: Inbox Threads to read emails.',
        });

        const joined = violations.join('\n');
        expect(joined).toContain('SECURITY VIOLATION');
        expect(joined).toContain('Connected Accounts & Least-Privilege Policy');
    });

    it('passes Connected Account design when least-privilege policy and user-scoped actions are documented', async () => {
        const planner = new HarnessPlanningDesigner();
        planner.ActionCounts.set(FIND_AGENTS_ID, 1);
        planner.ActionCounts.set(FIND_ACTIONS_ID, 1);

        const violations = await planner.RunCheckResearch({
            FunctionalRequirements: 'Read my Outlook inbox and create draft replies for VIP sponsors.',
            TechnicalDesign:
                '## Connected Accounts & Security Policy\nProvider: Microsoft 365 (microsoft365). Scope Preset: Draft & Organize (no Mail.Send). Set AgentTypePromptParams.enableBindingRequests = true for inline binding cards. Use dedicated user-scoped inbox read and draft actions.',
        });

        expect(violations).toEqual([]);
    });

    it('allows prompt-only modification without forcing redundant candidate searches, but requires search when adding new actions', async () => {
        const planner = new HarnessPlanningDesigner();

        const promptOnlyViolations = await planner.RunCheckResearch({
            ID: VALID_AGENT_ID,
            modificationPlan: '## Preserved Untouched\nAll actions preserved.\n## UPDATE Existing Prompt\nAdd 3-bullet Executive TL;DR header.',
        });
        expect(promptOnlyViolations).toEqual([]);

        const addActionViolations = await planner.RunCheckResearch({
            ID: VALID_AGENT_ID,
            modificationPlan: '## ADD Action: Send Single Message\nAppend to Actions array.',
        });
        expect(addActionViolations.length).toBeGreaterThanOrEqual(2);
    });
});
