/**
 * agent-relationship-mapping.checks.ts — the 'agent-relationship-mapping' bundle (IT234).
 *
 * Deterministic, server-transport, zero-LLM. A Flow parent reaches a sub-agent through its
 * `MJ: AI Agent Relationships` row, so row resolution, the input mapping, the sub-agent's starting
 * payload validation, and the output mapping's merge into the parent all run against the database.
 *
 * Seeded in `metadata-optional/integration-test/ai-agents/.it-relationship-mapping-agents.json`:
 * - `IT: Relationship Flow Parent`: a Flow agent with one Sub-Agent step.
 * - `IT: Relationship Specialist` (`DriverClass = ITRelationshipSpecialistAgent`): removes one
 *   dependency from the spec it receives and adds a review note. Its `StartingPayloadValidation`
 *   requires `spec.dependencies`.
 * - The row: input `{"*": "*"}`; output `spec.dependencies` with `merge: "replace"` and
 *   `reviewNote` appended to `notes[]`.
 *
 * - RM1: the specialist starts with the parent's whole payload, the dependency it removed is gone
 *   from the parent (replace), the note is appended, and the spec's other keys are kept.
 * - RM2: a parent payload without a spec fails the specialist's starting validation before it runs;
 *   the parent's Sub-Agent step records the validation errors, and nothing is merged back.
 *
 * Writes only agent runs and their steps, which Teardown deletes.
 */
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { AIEngine } from '@memberjunction/aiengine';
import { AgentRunner, BaseAgent, type FlowAgentExecuteParams } from '@memberjunction/ai-agents';
import type { AIPromptParams, AIPromptRunResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { TestLLM, RegisterTestLLM } from '@memberjunction/unit-testing';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';
import { DeleteById, RequireRows } from './agent-live-shared';

const BUNDLE = 'agent-relationship-mapping';
const PARENT_AGENT_NAME = 'IT: Relationship Flow Parent';
const SPECIALIST_AGENT_NAME = 'IT: Relationship Specialist';
const REVIEW_NOTE = "Removed the unused 'legacy-export' dependency.";
const KEPT_DEPENDENCIES = ['auth', 'billing'];
const CHAT_DRIVER_CLASSES: readonly string[] = [
    'OpenAILLM',
    'AzureLLM',
    'OpenRouterLLM',
    'AnthropicLLM',
    'GeminiLLM',
    'CerebrasLLM',
    'GroqLLM',
];

/** How many prompts the specialist answered during the current check. */
let specialistPromptCount = 0;

/**
 * The scripted specialist. It answers its one prompt by replacing `spec.dependencies` with the list
 * minus `legacy-export` and adding a review note, and never calls a model.
 */
@RegisterClass(BaseAgent, 'ITRelationshipSpecialistAgent')
export class ITRelationshipSpecialistAgent extends BaseAgent {
    protected override async executePrompt(_promptParams: AIPromptParams): Promise<AIPromptRunResult> {
        specialistPromptCount++;
        return {
            success: true,
            status: 'Completed',
            result: JSON.stringify({
                taskComplete: true,
                message: REVIEW_NOTE,
                payloadChangeRequest: {
                    replaceElements: { 'spec.dependencies': KEPT_DEPENDENCIES },
                    newElements: { reviewNote: REVIEW_NOTE },
                },
            }),
        } as AIPromptRunResult;
    }
}

// ─── Fixture ─────────────────────────────────────────────────────────────────────────────────────

interface RelationshipMappingFixture {
    ParentAgent: MJAIAgentEntityExtended;
    Llm: TestLLM;
    RestoreLlm: () => void;
    CreatedRunIds: string[];
}

let fixture: RelationshipMappingFixture | undefined;

function requireFixture(): RelationshipMappingFixture {
    if (!fixture) {
        throw new Error(`The ${BUNDLE} fixture is not initialized — bundle Setup must run before checks.`);
    }
    return fixture;
}

interface RunRow {
    ID: string;
    Status: string;
    ErrorMessage: string | null;
    StartingPayload: string | null;
    FinalPayload: string | null;
}

const RUN_FIELDS = ['ID', 'Status', 'ErrorMessage', 'StartingPayload', 'FinalPayload'];

async function readRuns(ctx: IntegrationCheckContext, filter: string): Promise<RunRow[]> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<RunRow>(
        { EntityName: 'MJ: AI Agent Runs', ExtraFilter: filter, Fields: RUN_FIELDS, ResultType: 'simple', BypassCache: true },
        ctx.User
    );
    return RequireRows(result, `agent run read (${filter})`);
}

function parsePayload(json: string | null, label: string): Record<string, unknown> {
    Assert(!!json, `${label} is empty`);
    return JSON.parse(json as string) as Record<string, unknown>;
}

interface SubAgentStepRow {
    Success: boolean | null;
    ErrorMessage: string | null;
}

/** The parent run's Sub-Agent steps: the parent's own record of each specialist dispatch. */
async function readSubAgentSteps(ctx: IntegrationCheckContext, parentRunId: string): Promise<SubAgentStepRow[]> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<SubAgentStepRow>(
        {
            EntityName: 'MJ: AI Agent Run Steps',
            ExtraFilter: `AgentRunID='${EscapeSQLString(parentRunId)}' AND StepType='Sub-Agent'`,
            Fields: ['Success', 'ErrorMessage'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    return RequireRows(result, `Sub-Agent step read for run ${parentRunId}`);
}

/** Runs the Flow parent with `payload`, recording its run and any specialist run beneath it. */
async function runParent(
    ctx: IntegrationCheckContext,
    payload: Record<string, unknown>
): Promise<{ parentRun: RunRow; specialistRuns: RunRow[] }> {
    const fx = requireFixture();
    specialistPromptCount = 0;
    // In this process: a top-level flow otherwise goes to the task-graph dispatcher, which this
    // process does not run.
    const flowParams: FlowAgentExecuteParams = { executionMode: 'inRun' };
    const result = await new AgentRunner(ctx.Provider).RunAgent({
        agent: fx.ParentAgent,
        conversationMessages: [{ role: 'user', content: 'Review the dashboard spec.' }],
        contextUser: ctx.User,
        provider: ctx.Provider,
        payload,
        agentTypeParams: flowParams,
    });
    Assert(!!result.agentRun?.ID, 'RunAgent returned no agent run for the Flow parent');
    fx.CreatedRunIds.push(result.agentRun.ID);

    const [parentRun] = await readRuns(ctx, `ID='${EscapeSQLString(result.agentRun.ID)}'`);
    const childRuns = await readRuns(ctx, `ParentRunID='${EscapeSQLString(result.agentRun.ID)}'`);
    fx.CreatedRunIds.push(...childRuns.map((r) => r.ID));
    return { parentRun, specialistRuns: childRuns };
}

// ─── Checks ──────────────────────────────────────────────────────────────────────────────────────

export const AgentRelationshipMappingChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.RM1`,
        Name: 'RM1: a Flow parent reaches its specialist through the relationship row — the whole payload goes in, and the result replaces spec.dependencies and appends the note',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const parentPayload = {
                spec: { title: 'Revenue dashboard', dependencies: ['auth', 'legacy-export', 'billing'] },
                notes: ['Drafted by the planner.'],
            };
            const { parentRun, specialistRuns } = await runParent(ctx, parentPayload);
            AssertEqual(specialistRuns.length, 1, 'RM1: expected exactly one specialist run under the Flow parent run');
            const specialistRun = specialistRuns[0];

            AssertEqual(specialistRun.Status, 'Completed', `RM1: specialist run status (${specialistRun.ErrorMessage ?? 'no error'})`);
            AssertEqual(specialistPromptCount, 1, 'RM1: the specialist answers exactly one prompt');
            AssertEqual(
                JSON.stringify(parsePayload(specialistRun.StartingPayload, 'RM1: specialist StartingPayload')),
                JSON.stringify(parentPayload),
                'RM1: {"*": "*"} starts the specialist with the whole parent payload'
            );

            AssertEqual(parentRun.Status, 'Completed', `RM1: Flow parent run status (${parentRun.ErrorMessage ?? 'no error'})`);
            AssertEqual(
                JSON.stringify(parsePayload(parentRun.FinalPayload, 'RM1: Flow parent FinalPayload')),
                JSON.stringify({
                    spec: { title: 'Revenue dashboard', dependencies: KEPT_DEPENDENCIES },
                    notes: ['Drafted by the planner.', REVIEW_NOTE],
                }),
                'RM1: replace drops the removed dependency, keeps the title, and the note is appended'
            );
        },
    },
    {
        Id: `${BUNDLE}.RM2`,
        Name: "RM2: a mapped payload without a spec fails the specialist's starting validation before it runs; the parent's step records why, and nothing merges back",
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const parentPayload = { notes: ['No spec yet.'] };
            const { parentRun } = await runParent(ctx, parentPayload);

            // Validation refuses the payload before the specialist's run row is created, so the
            // parent's Sub-Agent step is where the refusal is recorded.
            const [step] = await readSubAgentSteps(ctx, parentRun.ID);
            Assert(!!step, 'RM2: the Flow parent run has no Sub-Agent step');
            Assert(step.Success === false, 'RM2: the Sub-Agent step should record a failure');
            Assert(
                (step.ErrorMessage ?? '').includes("Starting payload validation failed:\n1. Required field 'spec' is missing"),
                `RM2: the step should carry the starting validation failure, got: ${step.ErrorMessage}`
            );
            AssertEqual(specialistPromptCount, 0, 'RM2: the specialist never reaches its prompt');
            const finalPayload = parentRun.FinalPayload ? parsePayload(parentRun.FinalPayload, 'RM2: Flow parent FinalPayload') : parentPayload;
            AssertEqual(JSON.stringify(finalPayload), JSON.stringify(parentPayload), 'RM2: the parent payload is unchanged');
        },
    },
];

for (const check of AgentRelationshipMappingChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────────────────────────

function findSeededAgent(name: string): MJAIAgentEntityExtended {
    const agent = AIEngine.Instance.Agents.find((a) => (a.Name ?? '') === name);
    if (!agent) {
        throw new Error(`Seeded agent '${name}' not found — push metadata-optional/integration-test`);
    }
    return agent;
}

/** Deletes the runs' steps (leaves before parents), then the runs, child runs first. */
async function deleteRuns(provider: IMetadataProvider, user: UserInfo, runIds: string[]): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    for (const runId of runIds) {
        const steps = await rv.RunView<{ ID: string; ParentID: string | null }>(
            {
                EntityName: 'MJ: AI Agent Run Steps',
                ExtraFilter: `AgentRunID='${EscapeSQLString(runId)}'`,
                Fields: ['ID', 'ParentID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user
        );
        let remaining = steps.Success ? steps.Results : [];
        while (remaining.length > 0) {
            const parents = new Set(remaining.map((s) => s.ParentID).filter((id): id is string => !!id));
            const leaves = remaining.filter((s) => !parents.has(s.ID));
            const batch = leaves.length > 0 ? leaves : remaining;
            for (const step of batch) {
                await DeleteById('MJ: AI Agent Run Steps', step.ID, provider, user);
            }
            remaining = remaining.filter((s) => !batch.includes(s));
        }
    }
    for (const runId of [...runIds].reverse()) {
        await DeleteById('MJ: AI Agent Runs', runId, provider, user).catch((err: unknown) =>
            console.error(`[${BUNDLE}] run cleanup failed for ${runId}:`, err)
        );
    }
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext): Promise<void> => {
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        findSeededAgent(SPECIALIST_AGENT_NAME);
        const llm = new TestLLM();
        llm.SetDefaultOutcome({
            kind: 'fail',
            error: new Error(`${BUNDLE} is a zero-LLM bundle; no chat driver should be called`),
        });
        fixture = {
            ParentAgent: findSeededAgent(PARENT_AGENT_NAME),
            Llm: llm,
            RestoreLlm: RegisterTestLLM(llm, [...CHAT_DRIVER_CLASSES]),
            CreatedRunIds: [],
        };
    },
    Teardown: async (ctx: IntegrationCheckContext): Promise<void> => {
        const fx = fixture;
        fixture = undefined;
        if (!fx) {
            return;
        }
        fx.Llm.Reset();
        fx.RestoreLlm();
        await deleteRuns(ctx.Provider, ctx.User, fx.CreatedRunIds);
    },
});
