/**
 * flow-agents-as-dags.checks.ts — the 'flow-agents-as-dags' bundle (IT271).
 *
 * A Flow agent is a graph that is run with data, not something a person converses with. These checks
 * hold the three consequences of that, end to end and with no model call:
 *
 * - **The same data however it runs.** A Flow runs inside an agent run (as a sub-agent, or from the
 *   CLI) or on the task-graph dispatcher (the Workflows page, a schedule, a record trigger). A prompt
 *   template must read its inputs the same way in both.
 *   - FD1: one Flow, run both ways with one payload, renders its prompt identically (by field, by list
 *     position, and whole as JSON, as `payload` and as `_CURRENT_PAYLOAD`; and the run's `data` by name)
 *     and produces one result.
 *   - FD2: a dispatched ForEach over records gives its prompt each record, readable by field.
 *   - FD3: neither run stores the payload with the prompt run, under either name.
 * - **A Loop agent is the way in from chat.**
 *   - FD4: a Loop agent collects the inputs, runs the Flow as a sub-agent inside its own run, and
 *     answers with the Flow's result.
 * - **Flows stay out of chat, and still run.**
 *   - FD5: a Flow saved without an InvocationMode gets Sub-Agent, is not offered for direct use and
 *     still runs; one its author saved as Any stays Any when a later save does not mention it.
 *   - FD6: every shipped Flow that a person could otherwise pick is Sub-Agent.
 *
 * Everything but the model is real: AgentRunner, both Flow executors, the dispatcher, the server's own
 * `TaskGraphPromptRunner`, the template engine and the database. `TestLLM` answers every chat driver.
 *
 * Seeded in `metadata-optional/integration-test`: `ai-agents/.it-flow-dag-agents.json` and
 * `ai-prompts/.it-flow-dag-prompts.json`.
 */
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentEntity, MJTaskEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import type { ChatMessage } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { AgentSpecSync, FLOW_AGENT_TYPE_ID } from '@memberjunction/ai-agent-manager';
import { AgentRunner, BaseAgent, type FlowAgentExecuteParams } from '@memberjunction/ai-agents';
import type {
    AgentSpec,
    AIPromptParams,
    AIPromptRunResult,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
} from '@memberjunction/ai-core-plus';
import { TaskGraphPromptRunner } from '@memberjunction/server/task-graph-prompt-runner';
import { LoadTaskGraphSubmitter } from '@memberjunction/task-graph';
import { TestLLM, RegisterTestLLM } from '@memberjunction/unit-testing';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';
import { DeleteById, PurgeAgentRun, RequireRows } from './agent-live-shared';
import { TaskGraphLiveFixture } from './task-graph-live-fixture';
import { WaitUntil } from './wait-until';

const BUNDLE = 'flow-agents-as-dags';
const FLOW_AGENT_NAME = 'IT: Flow DAG Report';
const FRONT_DESK_AGENT_NAME = 'IT: Flow DAG Front Desk';
const STEP_PROMPT_NAME = 'IT: Flow DAG Step';
const FLOW_STEP_NAME = 'Summarize the lead';
const LOOP_PROMPT_NAME = 'IT: Flow DAG Loop Step';
const AUTHORED_FLOW_NAME = 'IT: Flow DAG Authored (mj-integration-test — safe to delete)';

/** The Flows MJ ships that carried no InvocationMode, so a person could pick them in chat. */
const SHIPPED_FLOWS: readonly string[] = [
    'Content Pipeline',
    'Demo Flow Agent',
    'Flow Workflow Base Template',
    'Schema Documentation Sweep',
    'User Onboarding Flow Agent',
];

const LEAD = { name: 'Ada Lovelace', answers: [{ text: 'No' }, { text: 'Yes & soon' }] };
const PAYLOAD = { lead: LEAD };
/** What a record trigger's mapped fields arrive as: the run's `data`, which a template reads by name. */
const RUN_DATA = { origin: { channel: 'webinar' } };
const SUMMARY = 'Ada Lovelace is ready to talk.';

const CHAT_DRIVER_CLASSES: readonly string[] = [
    'OpenAILLM',
    'AzureLLM',
    'OpenRouterLLM',
    'AnthropicLLM',
    'GeminiLLM',
    'CerebrasLLM',
    'GroqLLM',
];

// ─── The scripted Loop agent in front of the Flow ────────────────────────────────────────────────

/**
 * What a Loop agent in front of a Flow does, with its two turns scripted: put the inputs in the payload
 * and run the Flow as a sub-agent, then answer from what the Flow returned.
 */
@RegisterClass(BaseAgent, 'ITFlowDagFrontDeskAgent')
export class ITFlowDagFrontDeskAgent extends BaseAgent {
    protected override async executePrompt(promptParams: AIPromptParams): Promise<AIPromptRunResult> {
        const payload = promptParams.data?._CURRENT_PAYLOAD as { summary?: string } | undefined;
        const reply = payload?.summary
            ? { taskComplete: true, message: `Here is what I found: ${payload.summary}` }
            : {
                  taskComplete: false,
                  message: 'Looking at that lead now.',
                  payloadChangeRequest: { newElements: structuredClone(PAYLOAD) },
                  nextStep: {
                      type: 'Sub-Agent',
                      subAgent: { name: FLOW_AGENT_NAME, message: 'Summarize this lead.', terminateAfter: false },
                  },
              };
        return { success: true, status: 'Completed', result: JSON.stringify(reply) } as AIPromptRunResult;
    }
}

// ─── Fixture ─────────────────────────────────────────────────────────────────────────────────────

interface FlowDagFixture {
    Llm: TestLLM;
    RestoreLlm: () => void;
    /** Driver keys this bundle added to the environment, so model selection accepts the stand-in. */
    AddedKeys: string[];
    Graphs: TaskGraphLiveFixture;
    /** Top-level runs first; a child run is recorded after its parent. */
    RunIDs: string[];
    AgentIDs: string[];
}

let fixture: FlowDagFixture | undefined;

function requireFixture(): FlowDagFixture {
    if (!fixture) {
        throw new Error(`The ${BUNDLE} fixture is not initialized — bundle Setup must run before checks.`);
    }
    return fixture;
}

function findAgent(name: string): MJAIAgentEntityExtended {
    const agent = AIEngine.Instance.Agents.find((a) => a.Name === name);
    if (!agent) {
        throw new Error(`Seeded agent '${name}' not found — push metadata-optional/integration-test`);
    }
    return agent;
}

function promptID(name: string): string {
    const prompt = AIEngine.Instance.Prompts.find((p) => p.Name === name);
    if (!prompt) {
        throw new Error(`Seeded prompt '${name}' not found — push metadata-optional/integration-test`);
    }
    return prompt.ID;
}

/** Clears the stand-in model and has it answer every step with `answer`. */
function armModel(answer: Record<string, unknown>): TestLLM {
    const { Llm } = requireFixture();
    Llm.Reset();
    Llm.SetDefaultOutcome({ kind: 'succeed', content: JSON.stringify(answer) });
    return Llm;
}

function textOf(message: ChatMessage): string {
    return typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
}

/** What the fixture template rendered between its markers, for each call the model received. */
function renderedData(llm: TestLLM): string[] {
    return llm.Calls.map((call) => {
        const text = call.messages.map(textOf).join('\n');
        const match = /\[\[FLOW-DATA\]\]\n([\s\S]*?)\n\[\[\/FLOW-DATA\]\]/.exec(text);
        Assert(!!match, `the model was sent a prompt without the fixture template's data block:\n${text.slice(0, 500)}`);
        return match![1];
    });
}

// ─── Running the Flow ────────────────────────────────────────────────────────────────────────────

/**
 * Runs an agent with a payload, run data and no user message, as everything but chat does.
 *
 * Each run gets its own copy: an in-run Flow writes its steps' results into the object it was given.
 */
async function runWithPayload(
    ctx: IntegrationCheckContext,
    agent: MJAIAgentEntityExtended,
    payload: Record<string, unknown>,
    flowParams?: FlowAgentExecuteParams
): Promise<ExecuteAgentResult> {
    const result = await new AgentRunner(ctx.Provider).RunAgent({
        agent,
        conversationMessages: [],
        contextUser: ctx.User,
        provider: ctx.Provider,
        payload: structuredClone(payload),
        data: structuredClone(RUN_DATA),
        ...(flowParams ? { agentTypeParams: flowParams } : {}),
    });
    Assert(!!result.agentRun?.ID, `RunAgent returned no agent run for '${agent.Name}'`);
    requireFixture().RunIDs.push(result.agentRun.ID);
    return result;
}

interface RunRow {
    ID: string;
    Status: string;
    Message: string | null;
    ErrorMessage: string | null;
    FinalPayload: string | null;
}

async function readRuns(ctx: IntegrationCheckContext, filter: string): Promise<RunRow[]> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<RunRow>(
        {
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: filter,
            Fields: ['ID', 'Status', 'Message', 'ErrorMessage', 'FinalPayload'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    return RequireRows(result, `agent run read (${filter})`);
}

async function readRun(ctx: IntegrationCheckContext, runID: string): Promise<RunRow> {
    const [run] = await readRuns(ctx, `ID='${EscapeSQLString(runID)}'`);
    Assert(!!run, `agent run ${runID} was not recorded`);
    return run;
}

/** The graph a Flow run submitted to the dispatcher, read from the run's own TaskGraph step. */
async function submittedGraphID(ctx: IntegrationCheckContext, runID: string): Promise<string | undefined> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ OutputData: string | null }>(
        {
            EntityName: 'MJ: AI Agent Run Steps',
            ExtraFilter: `AgentRunID='${EscapeSQLString(runID)}' AND StepType='TaskGraph'`,
            Fields: ['OutputData'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    const [step] = RequireRows(result, `TaskGraph step read for run ${runID}`);
    return (JSON.parse(step?.OutputData ?? '{}') as { parentTaskID?: string }).parentTaskID;
}

/** Runs a submitted graph to its end on a dispatcher that uses the server's own prompt runner. */
async function dispatchToEnd(ctx: IntegrationCheckContext, parentID: string, label: string): Promise<MJTaskEntity> {
    const { Graphs } = requireFixture();
    const parent = await Graphs.WithDispatcher(
        ctx,
        `it-${BUNDLE}-${label}`,
        {
            Agent: { RunAgentForTask: async () => ({ Success: false, ErrorMessage: 'This bundle dispatches no agent steps.' }) },
            Prompt: new TaskGraphPromptRunner(),
        },
        () => Graphs.WaitForParent(ctx, parentID)
    );
    AssertEqual(parent.Status, 'Complete', `${label}: the dispatched graph's status`);
    return parent;
}

/**
 * Runs the Flow on the dispatcher, as the Workflows page, a schedule or a record trigger does.
 *
 * @returns The settled run, and what its one step handed on. A dispatched run's results are on its
 *   task rows: the run itself ended when it submitted them.
 */
async function runDispatched(
    ctx: IntegrationCheckContext,
    agent: MJAIAgentEntityExtended,
    label: string
): Promise<{ Run: RunRow; StepOutput: Record<string, unknown> }> {
    const result = await runWithPayload(ctx, agent, PAYLOAD);
    const runID = result.agentRun.ID;
    let parentID: string | undefined;
    await WaitUntil(
        async () => !!(parentID = await submittedGraphID(ctx, runID)),
        `${label}: the Flow run to submit its graph`
    );
    requireFixture().Graphs.Track(parentID!);
    await dispatchToEnd(ctx, parentID!, label);
    await WaitUntil(async () => (await readRun(ctx, runID)).Status !== 'Paused', `${label}: the submitting run to settle`);
    const step = await requireFixture().Graphs.ChildNamed(ctx, parentID!, FLOW_STEP_NAME);
    return { Run: await readRun(ctx, runID), StepOutput: parsePayload(step.OutputPayload, `${label}: the step's output`) };
}

function parsePayload(json: string | null, what: string): Record<string, unknown> {
    Assert(!!json, `${what} was not recorded`);
    return JSON.parse(json!) as Record<string, unknown>;
}

/** The keys of the template data recorded with each run of a prompt since `since`. */
async function recordedDataKeys(ctx: IntegrationCheckContext, promptName: string, since: Date): Promise<string[][]> {
    const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ RunAt: Date; Messages: string | null }>(
        {
            EntityName: 'MJ: AI Prompt Runs',
            ExtraFilter: `PromptID='${EscapeSQLString(promptID(promptName))}'`,
            Fields: ['RunAt', 'Messages'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    return RequireRows(result, `prompt run read for '${promptName}'`)
        .filter((run) => new Date(run.RunAt).getTime() >= since.getTime())
        .map((run) => {
            const stored = JSON.parse(run.Messages ?? '{}') as {
                data?: Record<string, unknown>;
                dataShape?: { data?: { keys: Record<string, number> } };
            };
            return Object.keys(stored.data ?? stored.dataShape?.data?.keys ?? {});
        });
}

// ─── Authoring ───────────────────────────────────────────────────────────────────────────────────

/** Saves a one-step Flow through AgentSpecSync, as Agent Manager, the MCP tools and Workflow Studio do. */
async function saveFlow(ctx: IntegrationCheckContext, spec: Partial<AgentSpec>): Promise<MJAIAgentEntity> {
    const result = await new AgentSpecSync(
        { Name: AUTHORED_FLOW_NAME, TypeID: FLOW_AGENT_TYPE_ID, ...spec },
        ctx.User,
        ctx.Provider
    ).SaveToDatabase();
    Assert(result.success, `AgentSpecSync could not save the Flow: ${result.errorMessage}`);
    const { AgentIDs } = requireFixture();
    if (!AgentIDs.some((id) => UUIDsEqual(id, result.agentId))) {
        AgentIDs.push(result.agentId);
    }
    const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
    Assert(await agent.Load(result.agentId), `saved Flow ${result.agentId} could not be loaded`);
    return agent;
}

// ─── Checks ──────────────────────────────────────────────────────────────────────────────────────

export const FlowAgentsAsDagsChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.FD1`,
        Name: 'FD1: a Flow renders its prompt from the same payload and run data inside an agent run and on the dispatcher, and returns the same result',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const flow = findAgent(FLOW_AGENT_NAME);
            const wholePayload = JSON.stringify(PAYLOAD, null, 2);
            const expected = [
                `payload field: ${LEAD.name}`,
                `older name field: ${LEAD.name}`,
                `payload list item: ${LEAD.answers[1].text}`,
                `payload whole: ${wholePayload}`,
                `older name whole: ${wholePayload}`,
                `payload dumped: ${JSON.stringify(PAYLOAD)}`,
                `run data field: ${RUN_DATA.origin.channel}`,
            ].join('\n');

            const inRunModel = armModel({ summary: SUMMARY });
            const { agentRun } = await runWithPayload(ctx, flow, PAYLOAD, { executionMode: 'inRun' });
            const inRun = await readRun(ctx, agentRun.ID);
            const [inRunData] = renderedData(inRunModel);
            AssertEqual(inRun.Status, 'Completed', `FD1: in-run status (${inRun.ErrorMessage ?? 'no error'})`);
            AssertEqual(inRunModel.CallCount, 1, 'FD1: the in-run Flow makes one model call');
            AssertEqual(inRunData.replace(/&amp;/g, '&'), expected, 'FD1: what the in-run executor rendered');

            const dispatchedModel = armModel({ summary: SUMMARY });
            const dispatched = await runDispatched(ctx, flow, 'fd1');
            const [dispatchedData] = renderedData(dispatchedModel);
            AssertEqual(dispatched.Run.Status, 'Completed', `FD1: dispatched status (${dispatched.Run.ErrorMessage ?? 'no error'})`);
            AssertEqual(dispatchedModel.CallCount, 1, 'FD1: the dispatched Flow makes one model call');
            AssertEqual(dispatchedData, inRunData, 'FD1: the dispatcher renders exactly what the in-run executor renders');

            // The starting payload, with the step's answer merged over it.
            const expectedResult = JSON.stringify({ ...PAYLOAD, summary: SUMMARY });
            AssertEqual(JSON.stringify(parsePayload(inRun.FinalPayload, 'FD1: the in-run final payload')), expectedResult, 'FD1: the in-run result');
            AssertEqual(JSON.stringify(dispatched.StepOutput), expectedResult, 'FD1: the dispatched result');
        },
    },
    {
        Id: `${BUNDLE}.FD2`,
        Name: 'FD2: a dispatched ForEach over records gives its prompt each record, readable by field and printable whole',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const leads = [{ name: 'Ada' }, { name: 'Grace' }];
            const model = armModel({ described: true });
            const parentID = await requireFixture().Graphs.Submit(ctx, {
                workflowName: `mj-it-${BUNDLE}-loop (safe to delete)`,
                tasks: [
                    {
                        tempId: 'each',
                        name: 'Describe each lead',
                        description: 'Prompt-bodied loop over records',
                        kind: 'ForEach',
                        dependsOn: [],
                        configuration: {
                            collectionPath: `static:${JSON.stringify(leads)}`,
                            itemVariable: 'lead',
                            prompt: { name: LOOP_PROMPT_NAME },
                        },
                    },
                ],
            });
            await dispatchToEnd(ctx, parentID, 'fd2');

            const rendered = renderedData(model).map((data) => data.replace(/&quot;/g, '"'));
            AssertEqual(
                JSON.stringify(rendered),
                JSON.stringify(
                    leads.map((lead, index) =>
                        [`item field: ${lead.name}`, `item whole: ${JSON.stringify(lead, null, 2)}`, `index: ${index}`].join('\n')
                    )
                ),
                'FD2: what each pass of the loop rendered'
            );
        },
    },
    {
        Id: `${BUNDLE}.FD3`,
        Name: 'FD3: the prompt run records the inputs of a Flow step without the payload, under either of its names, however the Flow ran',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const flow = findAgent(FLOW_AGENT_NAME);
            const since = new Date();
            armModel({ summary: SUMMARY });
            await runDispatched(ctx, flow, 'fd3');
            await WaitUntil(
                async () => (await recordedDataKeys(ctx, STEP_PROMPT_NAME, since)).length > 0,
                'FD3: the dispatched prompt run to be recorded'
            );

            const [keys] = await recordedDataKeys(ctx, STEP_PROMPT_NAME, since);
            Assert(keys.includes('flowContext'), `FD3: the step's other inputs are recorded, got: ${keys.join(', ') || 'none'}`);
            const payloadKeys = keys.filter((key) => key === 'payload' || key === '_CURRENT_PAYLOAD');
            AssertEqual(payloadKeys.length, 0, `FD3: the payload is not recorded (${payloadKeys.join(', ')})`);
        },
    },
    {
        Id: `${BUNDLE}.FD4`,
        Name: 'FD4: a Loop agent in front of a Flow gathers its inputs, runs it as a sub-agent inside its own run, and answers with its result',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const model = armModel({ summary: SUMMARY });
            const result = await new AgentRunner(ctx.Provider).RunAgent({
                agent: findAgent(FRONT_DESK_AGENT_NAME),
                conversationMessages: [{ role: 'user', content: 'Can you look at the Ada Lovelace lead?' }],
                contextUser: ctx.User,
                provider: ctx.Provider,
            });
            Assert(!!result.agentRun?.ID, 'FD4: RunAgent returned no agent run for the Loop agent');
            const { RunIDs } = requireFixture();
            RunIDs.push(result.agentRun.ID);
            const flowRuns = await readRuns(ctx, `ParentRunID='${EscapeSQLString(result.agentRun.ID)}'`);
            RunIDs.push(...flowRuns.map((run) => run.ID));

            const frontDesk = await readRun(ctx, result.agentRun.ID);
            AssertEqual(frontDesk.Status, 'Completed', `FD4: Loop agent status (${frontDesk.ErrorMessage ?? 'no error'})`);
            AssertEqual(frontDesk.Message, `Here is what I found: ${SUMMARY}`, "FD4: the Loop agent answers from the Flow's result");

            AssertEqual(flowRuns.length, 1, 'FD4: the Flow runs once, beneath the Loop agent');
            AssertEqual(flowRuns[0].Status, 'Completed', `FD4: Flow status (${flowRuns[0].ErrorMessage ?? 'no error'})`);
            AssertEqual(await submittedGraphID(ctx, flowRuns[0].ID), undefined, 'FD4: as a sub-agent the Flow runs in the agent run, not on the dispatcher');
            Assert(renderedData(model)[0].startsWith(`payload field: ${LEAD.name}\n`), 'FD4: the Flow reads the inputs the Loop agent gathered');
        },
    },
    {
        Id: `${BUNDLE}.FD5`,
        Name: "FD5: a Flow saved without an InvocationMode is kept out of chat and still runs; an author's explicit Any is offered, and survives a later save that does not mention it",
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const steps: AgentSpec['Steps'] = [
                { ID: '', Name: 'Summarize', StartingStep: true, StepType: 'Prompt', PromptID: promptID(STEP_PROMPT_NAME) },
            ];
            const created = await saveFlow(ctx, { Steps: steps, Paths: [] });
            AssertEqual(created.InvocationMode, 'Sub-Agent', 'FD5: the default mode of a new Flow');
            Assert(!AIAgentPermissionHelper.IsDirectlyDiscoverable(created), 'FD5: a new Flow is not offered for direct use');

            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
            armModel({ summary: SUMMARY });
            const { agentRun } = await runWithPayload(ctx, findAgent(AUTHORED_FLOW_NAME), PAYLOAD, { executionMode: 'inRun' });
            const run = await readRun(ctx, agentRun.ID);
            AssertEqual(run.Status, 'Completed', `FD5: the new Flow still runs (${run.ErrorMessage ?? 'no error'})`);
            AssertEqual(parsePayload(run.FinalPayload, 'FD5: the final payload').summary, SUMMARY, 'FD5: the new Flow returns its result');

            const opened = await saveFlow(ctx, { ID: created.ID, InvocationMode: 'Any' });
            AssertEqual(opened.InvocationMode, 'Any', "FD5: the author's explicit choice is kept");
            Assert(AIAgentPermissionHelper.IsDirectlyDiscoverable(opened), 'FD5: a Flow its author opened is offered for direct use');

            const resaved = await saveFlow(ctx, { ID: created.ID, Description: 'Edited later.' });
            AssertEqual(resaved.InvocationMode, 'Any', 'FD5: a save that does not mention the mode keeps the stored one');
        },
    },
    {
        Id: `${BUNDLE}.FD6`,
        Name: 'FD6: the Flows MJ ships are kept out of chat',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const names = SHIPPED_FLOWS.map((name) => `'${EscapeSQLString(name)}'`).join(', ');
            const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJAIAgentEntity>(
                {
                    EntityName: 'MJ: AI Agents',
                    ExtraFilter: `Name IN (${names})`,
                    OrderBy: 'Name',
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                ctx.User
            );
            const flows = RequireRows(result, 'shipped Flow read');
            AssertEqual(JSON.stringify(flows.map((flow) => flow.Name)), JSON.stringify(SHIPPED_FLOWS), 'FD6: every shipped Flow is present');
            const offered = flows.filter((flow) => AIAgentPermissionHelper.IsDirectlyDiscoverable(flow) || flow.InvocationMode !== 'Sub-Agent');
            AssertEqual(offered.length, 0, `FD6: offered in chat: ${offered.map((flow) => flow.Name).join(', ')}`);
        },
    },
];

for (const check of FlowAgentsAsDagsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────────────────────────

/** Gives each chat driver without a key a placeholder, so a dispatched prompt can select the stand-in. */
function addDriverKeys(): string[] {
    const names = CHAT_DRIVER_CLASSES.map((driver) => `AI_VENDOR_API_KEY__${driver.toUpperCase()}`);
    const missing = names.filter((name) => !process.env[name]);
    for (const name of missing) {
        process.env[name] = `${BUNDLE}-no-network`;
    }
    return missing;
}

async function deleteAuthoredFlow(ctx: IntegrationCheckContext, agentID: string): Promise<void> {
    const provider: IMetadataProvider = ctx.Provider;
    const steps = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
        {
            EntityName: 'MJ: AI Agent Steps',
            ExtraFilter: `AgentID='${EscapeSQLString(agentID)}'`,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    for (const step of steps.Success ? steps.Results : []) {
        await DeleteById('MJ: AI Agent Steps', step.ID, provider, ctx.User);
    }
    await DeleteById('MJ: AI Agents', agentID, provider, ctx.User);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext): Promise<void> => {
        LoadTaskGraphSubmitter();
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        const llm = new TestLLM();
        fixture = {
            Llm: llm,
            RestoreLlm: RegisterTestLLM(llm, [...CHAT_DRIVER_CLASSES]),
            AddedKeys: addDriverKeys(),
            Graphs: new TaskGraphLiveFixture(BUNDLE),
            RunIDs: [],
            AgentIDs: [],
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
        for (const name of fx.AddedKeys) {
            delete process.env[name];
        }
        await fx.Graphs.CancelUnfinished(ctx);
        await fx.Graphs.Teardown(ctx);
        for (const runID of [...fx.RunIDs].reverse()) {
            await PurgeAgentRun(runID, ctx.Provider, ctx.User);
        }
        for (const agentID of fx.AgentIDs) {
            await deleteAuthoredFlow(ctx, agentID);
        }
    },
});
