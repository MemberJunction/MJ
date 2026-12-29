/**
 * Full-loop unit tests for BaseAgent.Execute() — the first suite that drives the REAL
 * execution loop end-to-end (Execute → executeAgentInternal → executeNextStep →
 * executePromptStep / executeActionsStep → processNextStep → finalizeAgentRun) through
 * multiple iterations, with only the package boundaries mocked:
 *
 *   - the prompt runner (`_promptRunner.ExecutePrompt`) — scripted LoopAgentResponse
 *     envelopes, exactly what the LLM would return (same instance-member replacement
 *     pattern base-agent-step-save.test.ts uses for `_activeProvider`);
 *   - the action engine (`ActionEngineServer.Instance.RunAction`) — scripted ActionResults
 *     via a module mock (only `ActionEngineServer` is imported from that module anywhere
 *     in this package's source);
 *   - the AIEngine metadata singleton — an in-memory row set (agent type, prompts,
 *     agent-prompt junction, agent-action junction) via a module mock, the same approach
 *     parallel-subagents.test.ts uses;
 *   - the entity/persistence layer — `params.provider.GetEntityObject` hands out mock
 *     run/step entities (the proven step-save harness pattern);
 *   - agent-run permissions (`AIAgentPermissionHelper.HasPermission` → true).
 *
 * Everything else is REAL: the loop itself, LoopAgentType.DetermineNextStep parsing the
 * scripted JSON, payload application via PayloadManager, step-entity lifecycle through
 * AgentRunStepSaveQueue, validation, guardrails, and run finalization.
 *
 * Real behaviors documented here (discovered by reading/driving the code — DO NOT
 * "fix" the tests to match intuition; the implementation is the contract):
 *   1. An action that RETURNS Success=false records a Failed action step, but the loop's
 *      summary counts only actions that THREW as "failed" — the conversation header still
 *      says "Action results:" and the run can finish Completed.
 *   2. A transient (non-fatal) prompt failure yields a non-terminating 'Failed' step; the
 *      loop falls back to re-prompting (LoopAgentType.HandleStepFallback → null → prompt).
 *   3. Cancellation between steps surfaces as a throw from the loop that Execute converts
 *      into a Cancelled run — but the fire-and-forget step-save queue is NOT flushed on
 *      that path (only finalizeAgentRun flushes), so tests drain it explicitly.
 *   4. The MaxIterationsPerRun guardrail trips in processNextStep on the prompt DECISION:
 *      the prompt step itself finalizes 'Completed' (the prompt succeeded); the guardrail
 *      converts the decision into a terminating Failed step and the RUN records the error.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseAgent } from '../base-agent';
import { AgentDecisionService } from '../AgentDecisionService';
import { AgentContextInjector } from '../agent-context-injector';
import { ClientToolRequestManager } from '../ClientToolRequestManager';
import { BaseAgentType } from '../agent-types/base-agent-type';
// Bare side-effect import: the REAL LoopAgentType must register itself with the ClassFactory
// (its @RegisterClass decorator) so BaseAgentType.GetAgentTypeInstance resolves DriverClass
// 'LoopAgentType'. A named-but-unreferenced import would be dropped by the TS transform.
import '../agent-types/loop-agent-type';
import { FlowAgentType } from '../agent-types/flow-agent-type';
import { AgentRunner } from '../AgentRunner';
import type { LoopAgentResponse } from '../agent-types/loop-agent-response-type';
import type { AgentPreExecutionRAGResult } from '../agent-pre-execution-rag';
import { GetTaskGraphSubmitter, type TaskGraphSubmitter, type TaskGraphSpec, type AIPromptParams, type AIPromptRunResult, type ExecuteAgentParams, type MJAIAgentEntityExtended, type MJAIAgentRunStepEntityExtended, type MJAIAgentRunEntityExtended, type AgentDecisionRequest, type AgentFinishIf, type BaseAgentNextStep, type AgentChatMessage, type AgentConfiguration, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { MJAIPromptRunEntity, MJAIAgentTypeEntity } from '@memberjunction/core-entities';
import { RecordSentPrefixFingerprint, RecordToolCallingDecision } from '@memberjunction/ai-prompts';
import { SanitizeToolName } from '../native-tools/action-tool-builder';
import type { AgentToolDefinition } from '../native-tools/agent-tools';
import { FINISH_IF_MODE_WARNING_SHOWN_MAX, FINISH_IF_MODE_WARNINGS_REMEMBERED } from '../finish-if-mode-warnings';
import { LogErrorEx, LogStatus } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import type { AIDecisionRunResult } from '@memberjunction/ai-prompts';
import type { AIEngine } from '@memberjunction/aiengine';
import { DEFAULT_LOOP_AGENT_PROMPT_PARAMS } from '../agent-types/loop-agent-prompt-params';
import { PayloadFeedbackManager } from '../PayloadFeedbackManager';
import { AIAPIKeys, type ChatMessage, type ChatResult } from '@memberjunction/ai';
import { UserInfo as CoreUserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import nunjucks from 'nunjucks';
import { AGENT_SPECIALIZATION_TAG, RUNTIME_STATE_TAG } from '../constants';
import type { ArtifactToolCall, StoredToolResult } from '../ArtifactToolManager';

// ============================================================================
// Module mocks (boundaries only)
// ============================================================================

vi.mock('@memberjunction/ai-core-plus', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-core-plus')>();
    return {
        ...actual,
        GetTaskGraphSubmitter: vi.fn(() => actual.GetTaskGraphSubmitter()),
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn(),
        LogErrorEx: vi.fn(),
        IsVerboseLoggingEnabled: vi.fn(() => false),
    };
});

// The metadata singleton BaseAgent reads agent-type/prompt/action rows from. Only
// `AIEngine` is imported from this module anywhere in this package's src, so replacing
// the module with a harness-backed singleton is safe (same as parallel-subagents.test.ts).
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return harness.engineInstance;
        },
    },
}));

// The action-execution boundary. ExecuteSingleAction calls ActionEngineServer.Instance.RunAction;
// buildAgentBaseCatalog reads ActionEngineServer.Instance.Actions.
vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
    ActionEngineServer: {
        get Instance() {
            return harness.actionEngineInstance;
        },
    },
}));

// Permission check queries AIEngineBase (DB) — grant everything.
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: {
        HasPermission: async (): Promise<boolean> => true,
    },
}));

// ============================================================================
// Fixed IDs (UUID-shaped: initAgentRunStep only stamps TargetID for valid UUIDs)
// ============================================================================

const AGENT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const TYPE_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const SYS_PROMPT_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const CHILD_PROMPT_ID = 'aaaaaaaa-0000-4000-8000-000000000004';
const ACTION_ID = 'aaaaaaaa-0000-4000-8000-000000000005';
const AGENT_ACTION_ID = 'aaaaaaaa-0000-4000-8000-000000000006';
const STORAGE_ACCOUNT_ID = 'aaaaaaaa-0000-4000-8000-000000000007';
const USER_ID = 'aaaaaaaa-0000-4000-8000-000000000008';
const ACTION_LOG_ID = 'aaaaaaaa-0000-4000-8000-000000000009';
const ACTION_NAME = 'Test Action';

// ============================================================================
// Harness types
// ============================================================================

/** The agent entity row BaseAgent reads. Structural stand-in for MJAIAgentEntityExtended. */
interface AgentRow {
    ID: string;
    Name: string;
    Description: string;
    Status: string;
    TypeID: string;
    DriverClass: string | null;
    Parent: string | null;
    DefaultStorageAccountID: string | null;
    CategoryID: string | null;
    ModelSelectionMode: string;
    DefaultPromptEffortLevel: number | null;
    ScopeConfig: string | null;
    PayloadSelfReadPaths: string | null;
    PayloadSelfWritePaths: string | null;
    PayloadScope: string | null;
    AllowMemoryWrite: boolean;
    ChatHandlingOption: string | null;
    FinalPayloadValidation: string | null;
    StartingPayloadValidation: string | null;
    InjectNotes: boolean;
    InjectExamples: boolean;
    RequirePlanMode: boolean;
    SupportsPlanMode: boolean;
    MaxCostPerRun: number | null;
    MaxTokensPerRun: number | null;
    MaxTimePerRun: number | null;
    MaxIterationsPerRun: number | null;
    AgentTypePromptParams: string | null;
    OwnerUserID: string | null;
    TypeConfiguration: string | null;
}

/** ActionParam-shaped record used by the scripted action results. */
interface ScriptedActionParam {
    Name: string;
    Value: unknown;
    Type: 'Input' | 'Output' | 'Both';
}

/** ActionResult-shaped record returned from the scripted RunAction boundary. */
interface ScriptedActionResult {
    Success: boolean;
    /** The raw result code (`ActionResult.ResultCode`) — set by the engine's own refusals, e.g. AUDIENCE_UNSUPPORTED. */
    ResultCode?: string;
    Message: string;
    Params: ScriptedActionParam[];
    Result: { ResultCode: string } | null;
    LogEntry: { ID: string } | null;
}

/** What the mocked RunAction receives (the fields the suite asserts on). */
interface RunActionCall {
    actionName: string;
    params: ScriptedActionParam[];
    /** What BaseAgent.ExecuteSingleAction stamped as Context.ActiveSkillIDs (the run's active skills). */
    activeSkillIDs?: unknown;
    /** `RunActionParams.RuntimeAPIKeyResolver` (the run's scoped key resolver) — absent when the run has no keys. */
    resolveAPIKey?: unknown;
    /** `RunActionParams.CredentialScope` — absent when the run sets none. */
    credentialScope?: unknown;
    /** `RunActionParams.Audience` — absent when the run's audience adds no reader. */
    audience?: unknown;
}

/** Save-queue flush diagnostics (shape from AgentRunStepSaveQueue.Flush). */
interface FlushResult {
    failures: number;
    rejections: number;
}

/** Minimal MJAIAgentRunStepEntityExtended stand-in — plain assignable fields + Save/NewRecord. */
class MockStepEntity {
    public ID = '';
    public AgentRunID = '';
    public StepNumber = 0;
    public StepType = '';
    public StepName = '';
    public TargetID: string | null = null;
    public TargetLogID: string | null = null;
    public ParentID: string | null = null;
    public Status = '';
    public StartedAt: Date = new Date(0);
    public CompletedAt: Date | null = null;
    public Success: boolean | null = null;
    public ErrorMessage: string | null = null;
    public InputData: string | null = null;
    public OutputData: string | null = null;
    public PayloadAtStart: string | null = null;
    public PayloadAtStartSourceStepID: string | null = null;
    public PayloadAtEnd: string | null = null;
    public Skills: string | null = null;

    public saveCount = 0;
    /** True once the INSERT has landed (BaseEntity.IsSaved). */
    public IsSaved = false;

    constructor(private readonly seq: number) {}

    public NewRecord(): void {
        this.ID = `aaaaaaaa-1111-4000-8000-${String(this.seq).padStart(12, '0')}`;
    }

    public async Save(): Promise<boolean> {
        this.saveCount++;
        this.IsSaved = true;
        return true;
    }
}

/** Minimal MJAIAgentRunEntityExtended stand-in — fields the loop + finalize write. */
class FakeAgentRun {
    public ID = 'aaaaaaaa-2222-4000-8000-000000000001';
    public AgentID = '';
    public Status = '';
    public StartedAt: Date | null = null;
    public CompletedAt: Date | null = null;
    public Success: boolean | null = null;
    public ErrorMessage: string | null = null;
    public UserID: string | null = null;
    public CompanyID: string | null = null;
    public ParentRunID: string | null = null;
    public StartingPayload: string | null = null;
    public Verbose = false;
    public TotalPromptIterations = 0;
    public Result: string | null = null;
    public FinalStep: string | null = null;
    public Message: string | null = null;
    public FinalPayload: string | null = null;
    public FinalPayloadObject: unknown = undefined;
    public PlanMode = false;
    public TotalTokensUsed = 0;
    public TotalPromptTokensUsed = 0;
    public TotalCompletionTokensUsed = 0;
    public TotalCacheReadTokensUsed = 0;
    public TotalCacheWriteTokensUsed = 0;
    public TotalCost = 0;
    public Steps: MockStepEntity[] = [];

    public saveCount = 0;

    public async Save(): Promise<boolean> {
        this.saveCount++;
        return true;
    }
}

/** Scripted stand-in for AIPromptRunner — the LLM boundary. */
class ScriptedPromptRunner {
    public readonly Calls: AIPromptParams[] = [];

    constructor(private readonly script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>) {}

    public async ExecutePrompt(params: AIPromptParams): Promise<AIPromptRunResult> {
        const index = this.Calls.length;
        this.Calls.push(params);
        const responder = this.script[Math.min(index, this.script.length - 1)];
        return responder(params, index);
    }
}

/** Everything the mocked module singletons + provider read, rebuilt per test. */
class LoopHarness {
    public agent: AgentRow = makeAgentRow();
    public runs: FakeAgentRun[] = [];
    public steps: MockStepEntity[] = [];
    public runActionCalls: RunActionCall[] = [];
    public runActionParamsJSON: string[] = [];
    /** `RunActionParams.RunScope` per dispatch — kept off the call record so the toEqual assertions over it stay exact. */
    public runScopes: unknown[] = [];
    /** Scripted RunAction responder — override per test. */
    public runAction: (call: RunActionCall) => ScriptedActionResult = () => ({
        Success: true,
        Message: 'Action completed',
        Params: [],
        Result: { ResultCode: 'SUCCESS' },
        LogEntry: { ID: ACTION_LOG_ID },
    });

    private stepSeq = 0;
    private readonly catalog = new Map<string, unknown>();

    /** The row set the mocked AIEngine.Instance serves. The junction rows follow `agent`, so a test can run a second agent. */
    public get engineInstance(): Record<string, unknown> {
        const agentActionRow = {
            ID: AGENT_ACTION_ID,
            AgentID: this.agent.ID,
            ActionID: ACTION_ID,
            Action: ACTION_NAME,
            Status: 'Active',
            ResultExpirationTurns: null,
            ResultExpirationMode: null,
            CompactMode: null,
            CompactLength: null,
            CompactPromptID: null,
            MaxExecutionsPerRun: null,
            MinExecutionsPerRun: null,
        };
        return {
            Config: async (): Promise<void> => undefined,
            Agents: [],
            GetConfigurationChain: () => [{ DefaultRedactionModeID: null }],
            AgentRelationships: [],
            AgentCategories: [],
            ResolveAgentStorageAccountID: () => null,
            ScopedPromptParts: [],
            ScopedPromptConfigs: [],
            AgentTypes: [
                {
                    ID: TYPE_ID,
                    Name: 'Loop',
                    DriverClass: 'LoopAgentType',
                    SystemPromptID: SYS_PROMPT_ID,
                    AgentPromptPlaceholder: '_AGENT_PROMPT_',
                    PromptParamsSchema: null,
                    DefaultStorageAccountID: null,
                },
            ],
            Prompts: [
                { ID: SYS_PROMPT_ID, Name: 'Loop System Prompt', EffortLevel: null },
                { ID: CHILD_PROMPT_ID, Name: 'Agent Child Prompt', EffortLevel: null },
            ],
            AgentPrompts: [
                { ID: 'aaaaaaaa-3333-4000-8000-000000000001', AgentID: this.agent.ID, PromptID: CHILD_PROMPT_ID, Status: 'Active', ExecutionOrder: 1 },
            ],
            AgentActions: [agentActionRow],
            GetSubAgents: (): unknown[] => [],
            GetAutoActivatableSkillsForAgent: (): unknown[] => [],
            GetSkillsForAgent: (): unknown[] => [],
            GetClientToolsForAgent: (): unknown[] => [],
            GetAgentConfigurationPresets: (): unknown[] => [],
            GetAgentBaseCatalog: (agentId: string): unknown => this.catalog.get(agentId),
            SetAgentBaseCatalog: (agentId: string, cat: unknown): void => {
                this.catalog.set(agentId, cat);
            },
        };
    }

    /** The mocked ActionEngineServer.Instance — the action-execution boundary. */
    public get actionEngineInstance(): Record<string, unknown> {
        return {
            Config: async (): Promise<void> => undefined,
            Actions: [
                {
                    ID: ACTION_ID,
                    Name: ACTION_NAME,
                    Description: 'A scripted test action',
                    Status: 'Active',
                    // `Params` / `ResultCodes` are generated related-record collections on
                    // MJActionEntityExtended, not plain arrays — callers read `.Items`
                    // (formatActionDetails, ExecuteSingleAction's param-metadata lookup).
                    Params: { Items: [] },
                    ResultCodes: { Items: [] },
                },
            ],
            RunAction: async (input: {
                Action: { Name: string };
                Params: ScriptedActionParam[];
                Context?: { ActiveSkillIDs?: unknown };
                RuntimeAPIKeyResolver?: unknown;
                CredentialScope?: unknown;
                Audience?: unknown;
                RunScope?: unknown;
            }): Promise<ScriptedActionResult> => {
                this.runScopes.push(input.RunScope);
                const call: RunActionCall = { actionName: input.Action.Name, params: input.Params, activeSkillIDs: input.Context?.ActiveSkillIDs };
                if (input.RuntimeAPIKeyResolver !== undefined) call.resolveAPIKey = input.RuntimeAPIKeyResolver;
                if (input.CredentialScope !== undefined) call.credentialScope = input.CredentialScope;
                if (input.Audience !== undefined) call.audience = input.Audience;
                // What any log of the whole RunActionParams could contain — kept off the call record so
                // the toEqual assertions over runActionCalls stay exact.
                this.runActionParamsJSON.push(JSON.stringify({ ...input, Action: input.Action.Name }));
                this.runActionCalls.push(call);
                return this.runAction(call);
            },
        };
    }

    /** Entity/persistence boundary: hands out the fake run + step entities by entity name. */
    public readonly provider = {
        GetEntityObject: async (entityName: string): Promise<unknown> => {
            if (entityName === 'MJ: AI Agent Runs') {
                const run = new FakeAgentRun();
                this.runs.push(run);
                return run;
            }
            if (entityName === 'MJ: AI Agent Run Steps') {
                const step = new MockStepEntity(++this.stepSeq);
                this.steps.push(step);
                return step;
            }
            throw new Error(`LoopHarness: unexpected GetEntityObject('${entityName}') — a DB boundary leaked into the loop test`);
        },
        RunView: async (): Promise<Record<string, unknown>> => ({
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
        }),
    };

    public get run(): FakeAgentRun {
        expect(this.runs).toHaveLength(1);
        return this.runs[0];
    }
}

function makeAgentRow(overrides: Partial<AgentRow> = {}): AgentRow {
    return {
        ID: AGENT_ID,
        Name: 'Loop Test Agent',
        Description: 'Agent used by the full-loop suite',
        Status: 'Active',
        TypeID: TYPE_ID,
        DriverClass: null,
        Parent: null,
        DefaultStorageAccountID: STORAGE_ACCOUNT_ID, // short-circuits getStorageAccountID (no FileStorageEngine touch)
        CategoryID: null,
        ModelSelectionMode: 'Agent Type',
        DefaultPromptEffortLevel: null,
        ScopeConfig: null,
        PayloadSelfReadPaths: null,
        PayloadSelfWritePaths: null,
        PayloadScope: null,
        AllowMemoryWrite: false,
        ChatHandlingOption: null,
        FinalPayloadValidation: null,
        StartingPayloadValidation: null,
        InjectNotes: false, // gates InjectContextMemory off (no DB)
        InjectExamples: false,
        RequirePlanMode: false,
        SupportsPlanMode: false,
        MaxCostPerRun: null,
        MaxTokensPerRun: null,
        MaxTimePerRun: null,
        MaxIterationsPerRun: null,
        AgentTypePromptParams: null,
        OwnerUserID: null,
        TypeConfiguration: null,
        ...overrides,
    };
}

// Module-level harness the hoisted mock factories close over (only dereferenced at
// runtime inside getters, never at mock-require time — the parallel-subagents pattern).
let harness: LoopHarness;

// ============================================================================
// Agent under test — REAL BaseAgent with ONLY the search-RAG boundary stubbed
// (AgentPreExecutionRAG calls SearchEngineBase.Config → DB; out of scope here).
// ============================================================================

class HarnessAgent extends BaseAgent {
    protected override async InjectPreExecutionRAG(): Promise<AgentPreExecutionRAGResult | null> {
        return null;
    }

    /** Merges the agent's prompt params as each turn of a run does, with `overrides` as the run's runtime overrides. */
    public MergePromptParams(agent: MJAIAgentEntityExtended, overrides: Record<string, unknown>): Record<string, unknown> {
        return this.buildAgentTypePromptParams(undefined, agent, overrides);
    }

    /** The decision service this agent asks through, so a test can spy on this agent's calls alone. */
    public get DecisionService(): AgentDecisionService {
        return this._agentDecisionService;
    }

    /** Builds the agent's base catalog (sub-agents + actions) from the given engine rows. */
    public ExposeBuildAgentBaseCatalog(agent: MJAIAgentEntityExtended, engine: AIEngine) {
        return this.buildAgentBaseCatalog(agent, engine);
    }
}

/** Structural view of the private members the harness touches (step-save test pattern). */
interface AgentInternals {
    _promptRunner: ScriptedPromptRunner;
    _stepSaveQueue: { Flush(): Promise<FlushResult> };
    /** Stubbed by the sub-agent scenarios: the harness has no sub-agent rows to resolve or run. */
    validateSubAgentNextStep: (params: ExecuteAgentParams, nextStep: BaseAgentNextStep) => Promise<BaseAgentNextStep>;
    processSubAgentStep: () => Promise<BaseAgentNextStep>;
}

function makeAgent(script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>): {
    agent: HarnessAgent;
    runner: ScriptedPromptRunner;
    flushSteps: () => Promise<FlushResult>;
    internals: AgentInternals;
} {
    const agent = new HarnessAgent();
    const runner = new ScriptedPromptRunner(script);
    const internals = agent as unknown as AgentInternals;
    internals._promptRunner = runner;
    return { agent, runner, flushSteps: () => internals._stepSaveQueue.Flush(), internals };
}

const TEST_USER = { ID: USER_ID, Name: 'Loop Tester', Email: 'loop@test.mj' };

function makeParams(overrides: Partial<ExecuteAgentParams> = {}): ExecuteAgentParams {
    return {
        agent: harness.agent as unknown as MJAIAgentEntityExtended,
        conversationMessages: [{ role: 'user', content: 'Please complete the task' }],
        contextUser: TEST_USER as unknown as UserInfo,
        provider: harness.provider as unknown as IMetadataProvider,
        disableDataPreloading: true, // AgentDataPreloader is a DB boundary — explicitly off
        ...overrides,
    };
}

/** Builds a successful AIPromptRunResult whose result is the given LoopAgentResponse JSON. */
function llmEnvelope(envelope: LoopAgentResponse): AIPromptRunResult {
    return {
        success: true,
        result: JSON.stringify(envelope),
        chatResult: {} as AIPromptRunResult['chatResult'],
    };
}


/**
 * A native tool-call turn as the REAL runner hands it to the loop: no text, the call on
 * `chatResult`, and the gate's decision recorded on that same result object (which is what the
 * loop reads `sendResultsNatively` from — Plan B / results §16.5).
 */
function llmNativeActionCall(toolCallId: string, toolResults: boolean): AIPromptRunResult {
    const chatResult = {
        success: true,
        data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: [{ id: toolCallId, name: SanitizeToolName(ACTION_NAME), arguments: { foo: 'bar' } }] } }] },
    } as unknown as AIPromptRunResult['chatResult'];
    RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'Native', controlFlow: 'envelope', toolResults });
    // What the real runner hands back for a tool-call-only turn: parseAndValidate returns `{ result: null }`
    // and `result: parsed?.result ? parsed.result : parsed` puts that (truthy) object in `result`.
    return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult };
}

/** Builds a failed AIPromptRunResult (no errorInfo → BaseAgent classifies via message). */
function llmFailure(errorMessage: string): AIPromptRunResult {
    return {
        success: false,
        errorMessage,
        chatResult: {} as AIPromptRunResult['chatResult'],
    };
}

/** The Actions envelope used by most scenarios. */
function actionsEnvelope(extra: Partial<LoopAgentResponse> = {}): LoopAgentResponse {
    return {
        taskComplete: false,
        reasoning: 'Need to run the action first',
        nextStep: {
            type: 'Actions',
            actions: [{ name: ACTION_NAME, params: { foo: 'bar' } }],
        },
        ...extra,
    };
}

/** The terminal Success envelope. */
function successEnvelope(extra: Partial<LoopAgentResponse> = {}): LoopAgentResponse {
    return {
        taskComplete: true,
        message: 'All work finished',
        ...extra,
    };
}

/** Reads the payload LoopAgentType.InjectPayload placed into a captured prompt call. */
function injectedPayload(promptParams: AIPromptParams): Record<string, unknown> | undefined {
    return promptParams.data?.[BaseAgentType.CURRENT_PAYLOAD_PLACEHOLDER] as Record<string, unknown> | undefined;
}

beforeEach(() => {
    harness = new LoopHarness();
});

// ============================================================================
// Tests
// ============================================================================

describe('BaseAgent.Execute — full loop: prompt → actions → prompt → finalize', () => {
    it('drives the loop through 3 iterations and finalizes the run Completed/Success with ordered step records', async () => {
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ payload: { tasks: ['a'] } }));

        // Terminal result
        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2); // prompt, (action), prompt

        // Run entity finalization
        const run = harness.run;
        expect(run.Status).toBe('Completed');
        expect(run.Success).toBe(true);
        expect(run.FinalStep).toBe('Success');
        expect(run.Message).toBe('All work finished');
        expect(run.TotalPromptIterations).toBe(2);
        expect(run.CompletedAt).not.toBeNull();
        expect(run.StartingPayload).toBe(JSON.stringify({ tasks: ['a'] }));
        expect(run.saveCount).toBeGreaterThanOrEqual(2); // initial INSERT + finalize UPDATE

        // Step sequencing (real behavior: every run opens with an 'Agent Validation' step):
        // Validation → Prompt → Actions → Prompt, all Completed, step numbers 1..4
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
        expect(harness.steps.map((s) => s.Status)).toEqual(['Completed', 'Completed', 'Completed', 'Completed']);
        expect(harness.steps.map((s) => s.StepNumber)).toEqual([1, 2, 3, 4]);
        expect(harness.steps[0].StepName).toContain('Agent Validation');
        expect(harness.steps[1].StepName).toContain('Execute Agent Prompt');
        expect(harness.steps[2].StepName).toContain(`Execute Action: ${ACTION_NAME}`);
        expect(harness.steps.every((s) => s.AgentRunID === run.ID)).toBe(true);
        expect(run.Steps).toHaveLength(4); // tracked on the run entity too

        // The prompt steps link the child prompt; the action step links the action
        expect(harness.steps[1].TargetID).toBe(CHILD_PROMPT_ID);
        expect(harness.steps[2].TargetID).toBe(ACTION_ID);

        // Pre-completed Validation step persists in a single INSERT; two-phase steps (Prompt, Actions) do INSERT + finalize UPDATE
        expect(harness.steps[0].saveCount).toBe(1);
        expect(harness.steps.slice(1).every((s) => s.saveCount >= 2)).toBe(true);
    });

    it("propagates the payload: step N's output payload is exactly what step N+1's prompt receives, and the run records the last step's payload", async () => {
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ payloadChangeRequest: { newElements: { step1: 'done' } } })),
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { step2: 'complete' } } })),
        ]);

        const initialPayload = { tasks: ['a'] };
        const afterStep1 = { tasks: ['a'], step1: 'done' };
        const finalPayload = { tasks: ['a'], step1: 'done', step2: 'complete' };

        const result = await agent.Execute(makeParams({ payload: initialPayload }));

        // Prompt 1 saw the caller's starting payload (injected by the real LoopAgentType.InjectPayload)
        expect(injectedPayload(runner.Calls[0])).toEqual(initialPayload);

        // Prompt 1's payloadChangeRequest was applied BEFORE the action step; the action step and
        // prompt 2 both operate on that merged payload — this is the step N → N+1 propagation.
        expect(injectedPayload(runner.Calls[1])).toEqual(afterStep1);

        // Step entities recorded the payload evolution (index 0 is the Agent Validation step)
        const [, prompt1, actionStep, prompt2] = harness.steps;
        expect(JSON.parse(prompt1.PayloadAtStart ?? 'null')).toEqual(initialPayload);
        expect(JSON.parse(prompt1.PayloadAtEnd ?? 'null')).toEqual(afterStep1);
        // The action step starts from prompt 1's end and leaves the payload unchanged, so both its start and end store a pointer to prompt 1 instead of a copy
        expect(actionStep.PayloadAtStart).toBeNull();
        expect(actionStep.PayloadAtStartSourceStepID).toBe(prompt1.ID);
        expect(actionStep.PayloadAtEnd).toBeNull();
        expect(actionStep.PayloadAtEndSourceStepID).toBe(prompt1.ID);
        expect(JSON.parse(prompt2.PayloadAtEnd ?? 'null')).toEqual(finalPayload);

        // The final run payload is the LAST step's payload
        expect(result.payload).toEqual(finalPayload);
        expect(JSON.parse(harness.run.FinalPayload ?? 'null')).toEqual(finalPayload);
        expect(harness.run.FinalPayloadObject).toEqual(finalPayload);
    });

    it('wires the action boundary: LLM params reach RunAction, the log ID lands on the step, and results feed the next prompt', async () => {
        harness.runAction = (call) => ({
            Success: true,
            Message: 'Computed the total',
            Params: [...call.params, { Name: 'total', Value: 42, Type: 'Output' }],
            Result: { ResultCode: 'SUCCESS' },
            LogEntry: { ID: ACTION_LOG_ID },
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const params = makeParams();
        await agent.Execute(params);

        // The LLM's action params were converted to the ActionParam array shape
        expect(harness.runActionCalls).toEqual([
            // ActiveSkillIDs is ALWAYS stamped inside a run — an empty array here means "in a run, no
            // skill active", which Scoped Search treats differently from "no run at all" (undefined).
            { actionName: ACTION_NAME, params: [{ Name: 'foo', Value: 'bar', Type: 'Input' }], activeSkillIDs: [] },
        ]);

        // The ActionExecutionLog ID was stamped onto the Actions step (index 2: after Validation + Prompt)
        expect(harness.steps[2].TargetLogID).toBe(ACTION_LOG_ID);

        // The loop pushed BOTH the invocation record and the results message into the conversation,
        // and prompt 2 received them (same mutated array).
        const contents = params.conversationMessages.map((m) => (typeof m.content === 'string' ? m.content : ''));
        expect(contents.some((c) => c.includes(`You invoked the **${ACTION_NAME}** action`))).toBe(true);
        expect(contents.some((c) => c.startsWith('Action results:'))).toBe(true);
        // Prompt 2 received the conversation history with the trailing runtime state fragment appended
        expect(runner.Calls[1].conversationMessages.slice(0, -1)).toEqual(params.conversationMessages);
        expect(runner.Calls[1].conversationMessages.at(-1)?.metadata?.volatileState).toBe(true);
    });
});

describe('BaseAgent.Execute — Phase 2 context injections land in a fixed order', () => {
    /**
     * Memory, RAG and decision discovery run in parallel during Phase 2. Each is handed its own staging
     * array and the three are spliced in afterwards, so the order the model sees never depends on which
     * lookup finished first (plan Lesson 1, vector 5). Here the slowest one is the one that must come first.
     */
    class OrderingAgent extends BaseAgent {
        protected override async InjectContextMemory(
            _input: string,
            _agent: MJAIAgentEntityExtended,
            _userId?: string,
            _companyId?: string,
            _contextUser?: UserInfo,
            conversationMessages?: ChatMessage[]
        ): Promise<{ notes: never[]; examples: never[] }> {
            await new Promise((r) => setTimeout(r, 30));
            conversationMessages?.unshift({ role: 'system', content: 'MEMORY' });
            return { notes: [], examples: [] };
        }
        protected override async InjectPreExecutionRAG(
            _lastUserMessage: string,
            _agent: MJAIAgentEntityExtended,
            _contextUser: UserInfo | undefined,
            conversationMessages: ChatMessage[] | undefined
        ): Promise<AgentPreExecutionRAGResult | null> {
            await new Promise((r) => setTimeout(r, 15));
            conversationMessages?.unshift({ role: 'system', content: 'RAG' });
            return null;
        }
        protected override async InjectDecisionDiscovery(
            _agent: MJAIAgentEntityExtended,
            _contextUser: UserInfo | undefined,
            conversationMessages: ChatMessage[] | undefined
        ): Promise<void> {
            await new Promise((r) => setTimeout(r, 1));
            conversationMessages?.unshift({ role: 'system', content: 'DISCOVERY' });
        }
    }

    it('places memory, then RAG, then discovery ahead of the first user message, whatever order they finish in', async () => {
        const agent = new OrderingAgent();
        const runner = new ScriptedPromptRunner([() => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        const contents = (runner.Calls[0].conversationMessages ?? []).map((m) => (typeof m.content === 'string' ? m.content : ''));
        const positions = ['MEMORY', 'RAG', 'DISCOVERY', 'Please complete the task'].map((c) => contents.indexOf(c));
        expect(positions.every((i) => i >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
    });
});

describe('BaseAgent.Execute — Context.ActiveSkillIDs carries the run\'s active skills to every action', () => {
    it('merges the parent run\'s activated skills (parentActivatedSkillIDs) into the stamp, so a sub-agent\'s actions see the root\'s skill', async () => {
        const PARENT_SKILL = 'aaaaaaaa-5555-4000-8000-000000000001';
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        await agent.Execute(makeParams({ parentActivatedSkillIDs: [PARENT_SKILL] }));
        expect(harness.runActionCalls[0].activeSkillIDs).toEqual([PARENT_SKILL]);
    });
});

describe('BaseAgent.Execute — the run\'s runtime API keys reach actions as a SCOPED resolver, never as a list', () => {
    // Prompts have always received params.apiKeys (AIPromptRunner → GetAIAPIKey(driverClass, apiKeys)).
    // Actions never did, so a run on a customer's OpenAI key still generated its images on the
    // platform's. The fix hands an action a RESOLVER — one driver class in, one key out — and these
    // cases pin its three properties: an action gets the key for the class it names; no action can
    // enumerate the run's credentials (not from the Context, its JSON, or the resolver itself); and
    // the agent can refuse, a refusal being the platform key rather than an error.
    const KEYS = [
        { driverClass: 'OpenAIImageGenerator', apiKey: 'sk-image' },
        { driverClass: 'OpenAILLM', apiKey: 'sk-llm' },
        { driverClass: 'GeminiLLM', apiKey: 'sk-gemini' },
    ];
    const okAction = () => { harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null }); };
    const script = () => [() => llmEnvelope(actionsEnvelope()), () => llmEnvelope(successEnvelope())];
    function resolverOf(call: RunActionCall): (driverClass: string) => string | undefined {
        expect(typeof call.resolveAPIKey).toBe('function');
        return call.resolveAPIKey as (driverClass: string) => string | undefined;
    }

    it('an action gets the run\'s key for the ONE driver class it names', async () => {
        okAction();
        const { agent } = makeAgent(script());
        await agent.Execute(makeParams({ apiKeys: KEYS }));
        const resolve = resolverOf(harness.runActionCalls[0]);
        expect(resolve('OpenAIImageGenerator')).toBe('sk-image');
        expect(resolve('GeminiLLM')).toBe('sk-gemini');
    });

    it('no action can enumerate the run\'s credentials — the list is on neither the Context nor the RunActionParams, and the resolver is a closure', async () => {
        // actionContext IS params.context by reference: shared by every action in the run and copied
        // into sub-agent params and run steps. A key that survives JSON.stringify is a key in the
        // database; a list an action can read is ambient authority for every action in the run.
        okAction();
        const { agent } = makeAgent(script());
        const params = makeParams({ apiKeys: KEYS, context: { tenant: 't1' } });
        await agent.Execute(params);
        const ctx = params.context as Record<string, unknown>;
        expect('apiKeys' in ctx).toBe(false);                              // nothing about keys on the shared context…
        expect('RuntimeAPIKeyResolver' in ctx).toBe(false);
        expect('resolveRuntimeAPIKey' in ctx).toBe(false);
        expect(JSON.stringify(ctx)).not.toContain('sk-');
        const call = harness.runActionCalls[0];
        expect(harness.runActionParamsJSON[0]).not.toContain('sk-');       // …and none in anything the engine could log
        expect(harness.runActionParamsJSON[0]).not.toContain('apiKeys');
        const resolve = resolverOf(call);
        expect(String(resolve)).not.toContain('sk-');                      // a closure, not a bag
        expect(resolve('')).toBeUndefined();
    });

    it('the resolver is bound to the action it was handed to — two actions in one turn get two, each naming its own action', async () => {
        // params.context is one object for the whole run, so anything stamped there is last-writer-
        // wins across parallel actions. Per dispatch, the refusing agent sees the right action.
        const seen: string[] = [];
        class RecordingAgent extends HarnessAgent {
            protected override actionMayUseRuntimeAPIKey(action: MJActionEntityExtended): boolean {
                seen.push(action.Name);
                return true;
            }
        }
        okAction();
        const agent = new RecordingAgent();
        (agent as unknown as AgentInternals)._promptRunner = new ScriptedPromptRunner([
            () => llmEnvelope(actionsEnvelope({ nextStep: { type: 'Actions', actions: [{ name: ACTION_NAME, params: { n: 1 } }, { name: ACTION_NAME, params: { n: 2 } }] } })),
            () => llmEnvelope(successEnvelope()),
        ]);
        await agent.Execute(makeParams({ apiKeys: KEYS }));
        expect(harness.runActionCalls).toHaveLength(2);
        const [a, b] = harness.runActionCalls.map(resolverOf);
        expect(a).not.toBe(b);
        a('OpenAILLM'); b('OpenAILLM');
        expect(seen).toEqual([harness.runActionCalls[0].actionName, harness.runActionCalls[1].actionName]);
    });

    it('a driver class the run has no key for resolves to the platform key — none here, so the action falls back exactly as before', async () => {
        okAction();
        const { agent } = makeAgent(script());
        await agent.Execute(makeParams({ apiKeys: KEYS }));
        expect(resolverOf(harness.runActionCalls[0])('NoSuchDriverClass_Loop_Test')).toBeUndefined();
    });

    it('the agent can refuse an action the run\'s key for a driver class — the action then sees the platform key, not an error', async () => {
        class RefusingAgent extends HarnessAgent {
            protected override actionMayUseRuntimeAPIKey(_action: MJActionEntityExtended, driverClass: string): boolean {
                return driverClass !== 'OpenAIImageGenerator';
            }
        }
        okAction();
        const agent = new RefusingAgent();
        (agent as unknown as AgentInternals)._promptRunner = new ScriptedPromptRunner(script());
        await agent.Execute(makeParams({ apiKeys: KEYS }));
        const resolve = resolverOf(harness.runActionCalls[0]);
        expect(resolve('OpenAIImageGenerator')).toBeUndefined();  // refused → platform key applies in the action
        expect(resolve('OpenAILLM')).toBe('sk-llm');               // the policy is per driver class, not all-or-nothing
    });

    it('stamps nothing when the run has no runtime keys — absent, not a resolver that answers undefined', async () => {
        okAction();
        const { agent } = makeAgent(script());
        await agent.Execute(makeParams());
        expect('resolveAPIKey' in harness.runActionCalls[0]).toBe(false);
        expect('credentialScope' in harness.runActionCalls[0]).toBe(false);
    });
});

describe('BaseAgent.Execute — a RuntimeOnly credential scope reaches every prompt and action in the run', () => {
    // #601 in Skip: an org's key was rejected, failover reached a vendor the org had no key for, and
    // the run finished on the platform's key. The scope is the caller saying "only my keys", so it
    // has to arrive wherever a key is spent — or a path that drops it falls back silently.
    const KEYS = [{ driverClass: 'GeminiLLM', apiKey: 'sk-gemini' }];
    const okAction = () => { harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null }); };
    const script = () => [() => llmEnvelope(actionsEnvelope()), () => llmEnvelope(successEnvelope())];

    it('every prompt the agent runs carries the scope alongside the keys', async () => {
        okAction();
        const { agent, runner } = makeAgent(script());
        await agent.Execute(makeParams({ apiKeys: KEYS, CredentialScope: 'RuntimeOnly' }));
        expect(runner.Calls.length).toBeGreaterThan(0);
        for (const call of runner.Calls) {
            expect(call.CredentialScope).toBe('RuntimeOnly');
            expect(call.apiKeys).toBe(KEYS);
        }
    });

    it('the agent\'s own prompt, run as the system prompt\'s child, carries the scope too', async () => {
        // The Loop type has a system prompt, so the agent's prompt goes out as a child prompt — with
        // its own params, which the runner resolves keys for separately from the parent's.
        okAction();
        const { agent, runner } = makeAgent(script());
        await agent.Execute(makeParams({ apiKeys: KEYS, CredentialScope: 'RuntimeOnly' }));
        expect(runner.Calls.length).toBeGreaterThan(0);
        for (const call of runner.Calls) {
            const child = call.childPrompts?.[0]?.childPrompt;
            expect(child).toBeDefined();
            expect(child?.CredentialScope).toBe('RuntimeOnly');
            expect(child?.apiKeys).toBe(KEYS);
        }
    });

    describe('with a platform key for a class the run lacks', () => {
        // Without a platform key the resolver answers undefined under ANY scope, so a dropped scope
        // would pass unnoticed. With one, 'Any' would hand the action the platform's key.
        const PLATFORM_ENV = 'AI_VENDOR_API_KEY__OPENAIIMAGEGENERATOR';
        const clearKeyCache = (): void => {
            (AIAPIKeys as unknown as Record<string, Record<string, string>>)['_cachedAPIKeys'] = {};
        };
        let saved: string | undefined;

        beforeEach(() => {
            saved = process.env[PLATFORM_ENV];
            process.env[PLATFORM_ENV] = 'sk-platform-image';
            clearKeyCache();
        });

        afterEach(() => {
            if (saved === undefined) delete process.env[PLATFORM_ENV];
            else process.env[PLATFORM_ENV] = saved;
            clearKeyCache();
        });

        it('under the default scope the action falls back to the platform key — the control for the case below', async () => {
            okAction();
            const { agent } = makeAgent(script());
            await agent.Execute(makeParams({ apiKeys: KEYS }));
            const resolve = harness.runActionCalls[0].resolveAPIKey as (driverClass: string) => string | undefined;
            expect(resolve('OpenAIImageGenerator')).toBe('sk-platform-image');
        });

        it('an action is told the scope, and the resolver has no platform fallback for a class the run lacks', async () => {
            okAction();
            const { agent } = makeAgent(script());
            await agent.Execute(makeParams({ apiKeys: KEYS, CredentialScope: 'RuntimeOnly' }));
            const call = harness.runActionCalls[0];
            expect(call.credentialScope).toBe('RuntimeOnly');
            const resolve = call.resolveAPIKey as (driverClass: string) => string | undefined;
            expect(resolve('GeminiLLM')).toBe('sk-gemini');
            expect(resolve('OpenAIImageGenerator')).toBeUndefined();
        });
    });

    it('an action is told the scope even when the run carries no keys, so it does not reach for GetAIAPIKey', async () => {
        okAction();
        const { agent } = makeAgent(script());
        await agent.Execute(makeParams({ CredentialScope: 'RuntimeOnly' }));
        expect(harness.runActionCalls[0].credentialScope).toBe('RuntimeOnly');
        expect('resolveAPIKey' in harness.runActionCalls[0]).toBe(false);
    });
});

describe('BaseAgent.Execute — native tool results: call turn → tool turn, nothing in between', () => {
    type ToolBlock = { type: string; toolCallId?: string; toolName?: string; isError?: boolean; content?: string };
    const textOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : '');

    it('answers a native action call with a `tool` turn immediately after the assistant call turn — no recap, no markdown results', async () => {
        const { agent, runner } = makeAgent([
            () => llmNativeActionCall('call_1', true),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();
        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
        // activeSkillIDs is always stamped inside a run — empty here means "in a run, no skill active".
        expect(harness.runActionCalls).toEqual([{ actionName: ACTION_NAME, params: [{ Name: 'foo', Value: 'bar', Type: 'Input' }], activeSkillIDs: [] }]);

        const messages = params.conversationMessages as Array<{ role: string; content: unknown; toolCalls?: Array<{ id: string }> }>;
        const callIndex = messages.findIndex((m) => m.role === 'assistant' && (m.toolCalls?.length ?? 0) > 0);
        expect(callIndex).toBeGreaterThan(-1);
        expect(messages[callIndex].toolCalls?.[0].id).toBe('call_1');
        // The very next message is the tool turn answering that call — the provider contract.
        const next = messages[callIndex + 1];
        expect(next.role).toBe('tool');
        const blocks = next.content as ToolBlock[];
        expect(blocks.map((b) => [b.type, b.toolCallId, b.toolName, b.isError])).toEqual([['tool_result', 'call_1', SanitizeToolName(ACTION_NAME), false]]);
        // Neither the "[You invoked …]" recap nor the markdown "Action results:" message exists.
        expect(messages.some((m) => textOf(m).includes('You invoked'))).toBe(false);
        expect(messages.some((m) => textOf(m).startsWith('Action results:'))).toBe(false);
        // Prompt 2 saw the conversation messages with the trailing runtime state fragment appended.
        expect(runner.Calls[1].conversationMessages.slice(0, -1)).toEqual(params.conversationMessages);
        expect(runner.Calls[1].conversationMessages.at(-1)?.metadata?.volatileState).toBe(true);
    });

    it('keeps the recap and the markdown results when the catalog did not ask for native results', async () => {
        const { agent } = makeAgent([
            () => llmNativeActionCall('call_1', false),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();
        await agent.Execute(params);
        const messages = params.conversationMessages as Array<{ role: string; content: unknown }>;
        expect(messages.some((m) => m.role === 'tool')).toBe(false);
        expect(messages.some((m) => textOf(m).includes(`You invoked the **${ACTION_NAME}** action`))).toBe(true);
        expect(messages.some((m) => textOf(m).startsWith('Action results:'))).toBe(true);
    });
});

describe('BaseAgent.Execute — cancellation', () => {
    it('a cancellation signaled during the action step stops the loop before the next prompt and finalizes the run Cancelled', async () => {
        const controller = new AbortController();
        harness.runAction = () => {
            controller.abort('user cancelled mid-action');
            return {
                Success: true,
                Message: 'Action completed',
                Params: [],
                Result: { ResultCode: 'SUCCESS' },
                LogEntry: null,
            };
        };
        const { agent, runner, flushSteps } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ cancellationToken: controller.signal }));

        // The loop stopped: only ONE prompt ran; the scripted second response was never requested.
        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(false);

        const run = harness.run;
        expect(run.Status).toBe('Cancelled');
        expect(run.Success).toBe(false);
        expect(run.ErrorMessage).toBe('user cancelled mid-action');
        expect(run.CompletedAt).not.toBeNull();

        // Real behavior: the cancelled path bypasses finalizeAgentRun, so the fire-and-forget
        // step-save queue is NOT flushed by Execute — drain it here before asserting steps.
        await flushSteps();
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions']);
        // The action itself had already completed before the abort was observed.
        expect(harness.steps[2].Status).toBe('Completed');
    });

    it('a prompt the caller cancels mid-call finalizes the run Cancelled, not Failed, though the prompt came back as a fatal failure', async () => {
        const controller = new AbortController();
        const { agent, runner, flushSteps } = makeAgent([
            () => {
                controller.abort('user stopped the request');
                return {
                    success: false,
                    status: 'Cancelled',
                    cancelled: true,
                    cancellationReason: 'user_requested',
                    errorMessage: 'Chat completion was cancelled',
                    chatResult: {
                        success: false,
                        errorInfo: { errorType: 'Unknown', severity: 'Fatal', canFailover: false, providerErrorCode: 'request_cancelled' },
                    } as AIPromptRunResult['chatResult'],
                };
            },
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ cancellationToken: controller.signal }));

        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(false);
        expect(harness.run.Status).toBe('Cancelled');
        expect(harness.run.ErrorMessage).toBe('user stopped the request');
        await flushSteps();
        expect(harness.steps[1].StepType).toBe('Prompt');
        expect(harness.steps[1].ErrorMessage).toBe('Cancelled during prompt execution');
    });

    it('a cancellation that lands right after nine failed steps still ends the run Cancelled, not by the consecutive-failure limit', async () => {
        const controller = new AbortController();
        const failures = Array.from({ length: 9 }, () => () => llmFailure('Rate limit exceeded — 429'));
        const { agent, runner } = makeAgent([
            ...failures,
            () => {
                controller.abort('user stopped the request');
                return llmFailure('Chat completion was cancelled');
            },
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ cancellationToken: controller.signal }));

        expect(runner.Calls).toHaveLength(10);
        expect(result.success).toBe(false);
        expect(harness.run.Status).toBe('Cancelled');
        expect(harness.run.ErrorMessage).toBe('user stopped the request');
    });

    it('a Stop that lands while a final answer is being processed still completes the run: the work had finished', async () => {
        const controller = new AbortController();
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const onProgress = (progress: { step: string }): void => {
            // Fires right after the prompt step's own cancellation check, while its answer is processed.
            if (progress.step === 'decision_processing') {
                controller.abort('user stopped too late');
            }
        };

        const result = await agent.Execute(makeParams({ cancellationToken: controller.signal, onProgress }));

        expect(controller.signal.aborted).toBe(true);
        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(true);
        expect(harness.run.Status).toBe('Completed');
    });

    it('a token aborted before execution starts yields a cancelled result without creating a run or executing a prompt', async () => {
        const controller = new AbortController();
        controller.abort('cancelled before start');
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);

        const result = await agent.Execute(makeParams({ cancellationToken: controller.signal }));

        expect(result.success).toBe(false);
        expect(runner.Calls).toHaveLength(0);
        // Real behavior: the pre-start cancellation check runs BEFORE initializeAgentRun,
        // so no AIAgentRun record exists at all (result.agentRun is the field's initial null).
        expect(harness.runs).toHaveLength(0);
        expect(result.agentRun).toBeNull();
        expect(harness.steps).toHaveLength(0);
    });
});

describe('BaseAgent.Execute — failure finalization', () => {
    it('a fatal prompt error terminates the loop and finalizes the run Failed with the error propagated to the run entity', async () => {
        // 'No suitable model found' is one of BaseAgent.isFatalPromptError's permanent-error signatures.
        const fatalMessage = 'No suitable model found for prompt execution';
        const { agent, runner } = makeAgent([() => llmFailure(fatalMessage)]);

        const result = await agent.Execute(makeParams({ payload: { keep: true } }));

        expect(result.success).toBe(false);
        expect(runner.Calls).toHaveLength(1); // fatal → no retry

        const run = harness.run;
        expect(run.Status).toBe('Failed');
        expect(run.Success).toBe(false);
        expect(run.FinalStep).toBe('Failed');
        expect(run.ErrorMessage).toContain(fatalMessage);

        // The prompt step recorded the failure with the error message
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt']);
        expect(harness.steps[1].Status).toBe('Failed');
        expect(harness.steps[1].Success).toBe(false);
        expect(harness.steps[1].ErrorMessage).toBe(fatalMessage);
        // The failure path preserves the in-flight payload on the step record
        expect(JSON.parse(harness.steps[1].PayloadAtEnd ?? 'null')).toEqual({ keep: true });
    });

    it('a transient (non-fatal) prompt failure records a Failed step but the loop re-prompts and can still finish Completed', async () => {
        const { agent, runner } = makeAgent([
            () => llmFailure('Rate limit exceeded — 429'),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        // Real contract: a non-fatal prompt failure yields a NON-terminating 'Failed' step;
        // LoopAgentType.HandleStepFallback returns null, so the loop falls back to the prompt.
        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(true);
        expect(harness.run.Status).toBe('Completed');
        expect(harness.run.TotalPromptIterations).toBe(2);

        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Prompt']);
        expect(harness.steps.map((s) => s.Status)).toEqual(['Completed', 'Failed', 'Completed']);
        expect(harness.steps[1].ErrorMessage).toBe('Rate limit exceeded — 429');
    });

    it('an action returning Success=false records a Failed action step and feeds back to the prompt WITHOUT failing the run', async () => {
        harness.runAction = () => ({
            Success: false,
            Message: 'boom — downstream system unavailable',
            Params: [],
            Result: { ResultCode: 'FAILED' },
            LogEntry: null,
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const params = makeParams();
        const result = await agent.Execute(params);

        // The action STEP is failed… (index 2: after the Validation + Prompt steps)
        expect(harness.steps[2].StepType).toBe('Actions');
        expect(harness.steps[2].Status).toBe('Failed');
        expect(harness.steps[2].Success).toBe(false);
        expect(harness.steps[2].ErrorMessage).toBe('boom — downstream system unavailable');

        // …but the loop continues: the result went back to the LLM, which finished the task.
        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(true);
        expect(harness.run.Status).toBe('Completed');

        // When an action returns Success=false, it correctly counts toward the
        // failed actions header and generates failure guidance for the model.
        const contents = params.conversationMessages.map((m) => (typeof m.content === 'string' ? m.content : ''));
        const resultsMessage = contents.find((c) => c.includes('action(s) failed:'));
        expect(resultsMessage).toBeDefined();
        expect(contents.some((c) => c.includes('Action Execution Failure Guidance'))).toBe(true);
    });
});

describe('BaseAgent.Execute — iteration guardrails', () => {
    it('MaxIterationsPerRun converts the next non-terminal decision into a terminating Failed step', async () => {
        harness.agent = makeAgentRow({ MaxIterationsPerRun: 2 });
        // The model NEVER completes: every prompt asks for another action.
        const { agent, runner } = makeAgent([() => llmEnvelope(actionsEnvelope())]);

        const result = await agent.Execute(makeParams());

        // prompt 1 (iteration 1) → action → prompt 2 (iteration 2) → guardrail trips on its decision
        expect(runner.Calls).toHaveLength(2);
        expect(harness.runActionCalls).toHaveLength(1);
        expect(result.success).toBe(false);

        const run = harness.run;
        expect(run.Status).toBe('Failed');
        expect(run.TotalPromptIterations).toBe(2);
        expect(run.ErrorMessage).toContain('Maximum iteration limit of 2 exceeded');

        // Real contract: the guardrail fails the DECISION, not the prompt step — the second
        // prompt step finalizes Completed (the prompt itself succeeded), and its OutputData
        // carries the converted Failed next-step plus the guardrail diagnostics.
        // (steps: Validation, Prompt, Actions, Prompt)
        const prompt2 = harness.steps[3];
        expect(prompt2.StepType).toBe('Prompt');
        expect(prompt2.Status).toBe('Completed');
        expect(prompt2.OutputData).toContain('Maximum iteration limit of 2 exceeded');
    });

    it('unparseable LLM output trips the consecutive-unproductive-retry breaker after 10 turns and fails the run', async () => {
        // Every turn returns prose instead of the JSON envelope → LoopAgentType returns a
        // corrective Retry (with errorMessage) every time — the exact loop the breaker exists for.
        const { agent, runner } = makeAgent([
            () => ({
                success: true,
                result: 'I am just chatting instead of returning JSON',
                chatResult: {} as AIPromptRunResult['chatResult'],
            }),
        ]);

        const result = await agent.Execute(makeParams());

        // MAX_CONSECUTIVE_UNPRODUCTIVE_RETRIES = 10: ten prompt turns, then forced termination.
        expect(runner.Calls).toHaveLength(10);
        expect(result.success).toBe(false);

        const run = harness.run;
        expect(run.Status).toBe('Failed');
        expect(run.ErrorMessage).toContain('consecutive unproductive retries');
        expect(run.TotalPromptIterations).toBe(10);

        // Every turn produced a Prompt step (all Completed — the PROMPTS succeeded; the
        // model's content was what failed validation). Plus the leading Validation step.
        expect(harness.steps).toHaveLength(11);
        expect(harness.steps[0].StepType).toBe('Validation');
        expect(harness.steps.slice(1).every((s) => s.StepType === 'Prompt')).toBe(true);

        // The corrective feedback was pushed into the conversation each turn.
        expect(
            runner.Calls[9].conversationMessages?.some(
                (m) => typeof m.content === 'string' && m.content.includes('Retrying due to:'),
            ),
        ).toBe(true);
    });
});

describe('BaseAgent.Execute — a While whose condition cannot be evaluated', () => {
    // `payload.count =` does not parse, so the loop fails before its first iteration.
    const badWhile = (): LoopAgentResponse => ({
        taskComplete: false,
        reasoning: 'Tick until the count reaches 3',
        nextStep: { type: 'While', while: { condition: 'payload.count =', itemVariable: 'attempt', action: { name: ACTION_NAME, params: {} } } },
    });
    const contentOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : '');

    it('tells the model why on its next turn, so it can correct the loop', async () => {
        // The trailing runtime-state fragment (metadata.volatileState) rides as the last message of
        // EVERY request and is rebuilt each time; it is framework state, not a message the loop added,
        // so it is excluded before the turns are compared.
        const realMessages = (p: AIPromptParams): string[] =>
            (p.conversationMessages ?? [])
                .filter((m) => (m as { metadata?: { volatileState?: boolean } }).metadata?.volatileState !== true)
                .map(contentOf);
        const turns: string[][] = [];
        const { agent, runner } = makeAgent([
            (p) => { turns.push(realMessages(p)); return llmEnvelope(badWhile()); },
            (p) => { turns.push(realMessages(p)); return llmEnvelope(successEnvelope()); },
        ]);

        const result = await agent.Execute(makeParams({ payload: { count: 0 } }));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(harness.runActionCalls).toHaveLength(0); // the loop body never ran
        // A Failed loop step is answered by another prompt, and nothing on that path reads the
        // step's errorMessage. Turn 2 saw exactly one new message: the loop result carrying the error.
        const added = turns[1].slice(turns[0].length);
        expect(added).toHaveLength(1);
        expect(added[0]).toContain("While condition 'payload.count =' could not be evaluated");
        expect(added[0]).toContain('not a parseable single expression');
        // The While step itself is recorded as failed with the same message.
        const whileStep = harness.steps.find((s) => s.StepType === 'While');
        expect(whileStep?.Status).toBe('Failed');
        expect(whileStep?.ErrorMessage).toContain('could not be evaluated');
    });

    it('a model that keeps emitting the same bad While ends the run Failed after 3 failures (#4832)', async () => {
        // The consecutive-failed-steps counter cannot catch this: each prompt's While decision resets
        // it. The repeated-failing-step guard keys on the decision itself, so no iteration limit is set.
        const { agent, runner } = makeAgent([() => llmEnvelope(badWhile())]);

        const result = await agent.Execute(makeParams({ payload: { count: 0 } }));

        expect(result.success).toBe(false);
        expect(runner.Calls).toHaveLength(3);
        expect(harness.run.Status).toBe('Failed');
        expect(harness.run.ErrorMessage).toContain('Agent repeated the same failing While step 3 times');
        expect(harness.run.ErrorMessage).toContain('could not be evaluated');
        expect(harness.steps.filter((s) => s.StepType === 'While').map((s) => s.Status)).toEqual(['Failed', 'Failed', 'Failed']);
    });

    it('a model that changes its While after each failure is not stopped by the guard', async () => {
        // Same failure, different decision each turn: the count starts over every time.
        const variant = (n: number): LoopAgentResponse => ({
            ...badWhile(),
            nextStep: { type: 'While', while: { condition: `payload.count${n} =`, itemVariable: 'attempt', action: { name: ACTION_NAME, params: {} } } },
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(variant(1)),
            () => llmEnvelope(variant(2)),
            () => llmEnvelope(variant(3)),
            () => llmEnvelope(variant(4)),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ payload: { count: 0 } }));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(5);
        expect(harness.run.Status).toBe('Completed');
    });

    it('a While failing between two other failures of the same While starts the count over', async () => {
        const other: LoopAgentResponse = {
            ...badWhile(),
            nextStep: { type: 'While', while: { condition: 'payload.other =', itemVariable: 'attempt', action: { name: ACTION_NAME, params: {} } } },
        };
        const { agent, runner } = makeAgent([
            () => llmEnvelope(badWhile()),
            () => llmEnvelope(badWhile()),
            () => llmEnvelope(other),
            () => llmEnvelope(badWhile()),
            () => llmEnvelope(badWhile()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ payload: { count: 0 } }));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(6);
    });
});

describe('BaseAgent.Execute — an action call the circuit breaker keeps blocking (#4832)', () => {
    const failingAction = () => ({
        Success: false,
        Message: 'Upstream rejected the request',
        Params: [],
        Result: { ResultCode: 'FAILED' },
        LogEntry: { ID: ACTION_LOG_ID },
    });

    it('a re-issued blocked action ends the run Failed after it is blocked 3 times', async () => {
        // Two identical failures trip the identical-arguments rule; every later identical call is
        // blocked without dispatching and comes back as a non-Failed step, so only the
        // repeated-failing-step guard can end the cycle.
        harness.runAction = failingAction;
        const { agent, runner } = makeAgent([() => llmEnvelope(actionsEnvelope())]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(false);
        expect(harness.runActionCalls).toHaveLength(2); // the blocked calls never reach the engine
        expect(runner.Calls).toHaveLength(5);
        expect(harness.run.Status).toBe('Failed');
        expect(harness.run.ErrorMessage).toContain('Agent repeated the same failing Actions step 3 times');
        expect(harness.run.ErrorMessage).toContain('failed 2 times with identical arguments');
    });

    it('a dispatched action that keeps failing is left to the circuit breaker, not counted by the guard', async () => {
        // Failures that reached the engine do not count: the breaker gives the model its own budget
        // first. The run continues once the model changes course.
        harness.runAction = failingAction;
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(harness.runActionCalls).toHaveLength(2);
        expect(runner.Calls).toHaveLength(3);
    });
});

describe('BaseAgent.Execute — the payload change check (opt-in with payloadFeedbackCheck)', () => {
    /** Over 100 characters, so the analyzer measures its truncation. It must never reach the decision. */
    const LONG_SUMMARY = 'The quarterly report covers revenue, churn and hiring across every region in detail. '.repeat(3);
    const SHORT_SUMMARY = 'Short.';
    const REASONING = 'The user asked for a one-line summary, so I am shortening it.';
    const CHANGE_REASONING = 'Replace the long summary with one line.';
    const CHECK_ON = JSON.stringify({ decisionsEnabled: true, payloadFeedbackCheck: true });

    const contentOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : '');

    function likelihood(probability: number): AIDecisionRunResult {
        return { success: true, Answers: { change_1: { Kind: 'Likelihood', Probability: probability } } };
    }

    /**
     * Turn 1 cuts the summary to one line (a change the analyzer flags for feedback) and runs the
     * action; turn 2 finishes. Each turn records the conversation it was sent.
     */
    function truncatingScript(turns: string[][], changeRequest: LoopAgentResponse['payloadChangeRequest'] = {
        updateElements: { summary: SHORT_SUMMARY },
        reasoning: CHANGE_REASONING,
    }): Array<(params: AIPromptParams) => AIPromptRunResult> {
        // The trailing runtime-state fragment (metadata.volatileState) is rebuilt on every request; it
        // is framework state, not a message the loop added, so it is left out of each recorded turn.
        const realMessages = (p: AIPromptParams): string[] =>
            (p.conversationMessages ?? [])
                .filter((m) => (m as { metadata?: { volatileState?: boolean } }).metadata?.volatileState !== true)
                .map(contentOf);
        return [
            (p) => { turns.push(realMessages(p)); return llmEnvelope(actionsEnvelope({ reasoning: REASONING, payloadChangeRequest: changeRequest })); },
            (p) => { turns.push(realMessages(p)); return llmEnvelope(successEnvelope()); },
        ];
    }

    /** The messages the loop added between turn 1 and turn 2. */
    function addedBeforeTurn2(turns: string[][]): string[] {
        return turns[1].slice(turns[0].length);
    }

    function outputOf(step: MockStepEntity): Record<string, unknown> {
        return JSON.parse(step.OutputData ?? '{}');
    }

    it('defaults to off', () => {
        expect(DEFAULT_LOOP_AGENT_PROMPT_PARAMS.payloadFeedbackCheck).toBe(false);
    });

    it.each([
        ['the agent does not set it', null],
        ['the agent does not set it, with the master switch on', JSON.stringify({ decisionsEnabled: true })],
        ['the agent sets it to false', JSON.stringify({ decisionsEnabled: true, payloadFeedbackCheck: false })],
        ['the agent sets it without the master switch (decisionsEnabled)', JSON.stringify({ payloadFeedbackCheck: true })],
    ])('when %s, a flagged change behaves exactly as today: no decision, no message, no extra step', async (_label, promptParams) => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: promptParams });
        const turns: string[][] = [];
        const { agent, runner } = makeAgent(truncatingScript(turns));
        const ask = vi.spyOn(agent.DecisionService, 'Ask');

        const result = await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

        expect(result.success).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        // The analyzer still flags the change, and that still goes to telemetry only.
        const payloadChangeResult = outputOf(harness.steps[1]).payloadChangeResult as { requiresFeedback: boolean };
        expect(payloadChangeResult.requiresFeedback).toBe(true);
        // Today's steps, and today's turn-2 additions: the action's invocation and its results.
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
        const added = addedBeforeTurn2(turns);
        expect(added).toHaveLength(2);
        expect(added[0]).toContain(`You invoked the **${ACTION_NAME}** action`);
        expect(added[1]).toMatch(/^Action results:/);
        // The change stands.
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: SHORT_SUMMARY });
        expect(result.payload).toEqual({ summary: SHORT_SUMMARY });
    });

    describe('when the agent turns it on', () => {
        beforeEach(() => {
            harness.agent = makeAgentRow({ AgentTypePromptParams: CHECK_ON });
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it('asks one Likelihood per flagged change, in one call, about the reasoning and never the payload', async () => {
            const turns: string[][] = [];
            const { agent } = makeAgent(truncatingScript(turns));
            const ask = vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.9));

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(ask).toHaveBeenCalledTimes(1);
            const asked = ask.mock.calls[0][0];
            expect(Object.keys(asked.Questions)).toEqual(['change_1']);
            expect(asked.Questions.change_1).toEqual({
                Kind: 'Likelihood',
                Instructions: expect.stringMatching(/^Given the agent's stated reasoning, this change was intended: Content reduced by .* at "summary"$/),
            });
            const state = String(asked.State);
            expect(state).toContain(REASONING);
            expect(state).toContain(CHANGE_REASONING);
            expect(state).toContain(`from ${LONG_SUMMARY.length} to ${SHORT_SUMMARY.length} characters`);
            expect(state).not.toContain(LONG_SUMMARY.slice(0, 40));
            expect(asked.ContextUser?.ID).toBe(USER_ID);
            expect(asked.AgentID).toBe(AGENT_ID);
        });

        it('asks on the run\'s execution scope, so the check spends the run\'s keys and never the platform\'s', async () => {
            const keys = [{ driverClass: 'GeminiLLM', apiKey: 'sk-gemini' }];
            const { agent } = makeAgent(truncatingScript([]));
            const ask = vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.9));

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY }, apiKeys: keys, configurationId: 'config-1', CredentialScope: 'RuntimeOnly' }));

            expect(ask).toHaveBeenCalledTimes(1);
            const scope = ask.mock.calls[0][0].ExecutionScope;
            expect(scope?.apiKeys).toBe(keys);
            expect(scope?.configurationId).toBe('config-1');
            expect(scope?.CredentialScope).toBe('RuntimeOnly');
        });

        it('uses the agent\'s decisionPromptName', async () => {
            harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ decisionsEnabled: true, payloadFeedbackCheck: true, decisionPromptName: 'Custom Decision' }) });
            const { agent } = makeAgent(truncatingScript([]));
            const ask = vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.9));

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(ask.mock.calls[0][0].PromptName).toBe('Custom Decision');
        });

        it('lists a change judged unintended on the next turn, and never reverts it', async () => {
            const turns: string[][] = [];
            const { agent, runner } = makeAgent(truncatingScript(turns));
            vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.1));

            const result = await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(result.success).toBe(true);
            const added = addedBeforeTurn2(turns);
            expect(added).toHaveLength(3);
            expect(added[0]).toMatch(/^Payload change check: these changes to the payload may not have been intended\./);
            expect(added[0]).toContain('at "summary" (probability it was intended: 0.10)');
            expect(added[0]).toContain('Nothing was reverted.');
            // Never reverted: the agent's next turn, and the run, keep the change.
            expect(injectedPayload(runner.Calls[1])).toEqual({ summary: SHORT_SUMMARY });
            expect(result.payload).toEqual({ summary: SHORT_SUMMARY });
            expect(JSON.parse(harness.run.FinalPayload ?? 'null')).toEqual({ summary: SHORT_SUMMARY });
        });

        it('adds its message as a tool result that expires after three turns, like other results', async () => {
            const { agent } = makeAgent(truncatingScript([]));
            vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.1));
            const params = makeParams({ payload: { summary: LONG_SUMMARY } });

            await agent.Execute(params);

            const message: AgentChatMessage | undefined = params.conversationMessages.find((m) => contentOf(m).startsWith('Payload change check:'));
            expect(message?.role).toBe('user');
            expect(message?.metadata).toEqual({
                turnAdded: 1,
                messageType: 'tool-result',
                expirationTurns: 3,
                expirationMode: 'Compact',
                compactMode: 'First N Chars',
                compactLength: 500,
                compactPromptId: '',
            });
        });

        it('never fails the turn: a throw inside the check fails its step, and the turn goes on', async () => {
            const turns: string[][] = [];
            const { agent, runner } = makeAgent(truncatingScript(turns));
            // QueryAgent never throws by contract; this is the guard for anything else in the check that does.
            vi.spyOn(PayloadFeedbackManager.prototype, 'QueryAgent').mockRejectedValueOnce(new Error('unexpected failure'));

            const result = await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(result.success).toBe(true);
            expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Decision', 'Actions', 'Prompt']);
            expect(harness.steps.map((s) => s.Status)).toEqual(['Completed', 'Completed', 'Failed', 'Completed', 'Completed']);
            expect(harness.steps[2].ErrorMessage).toBe('unexpected failure');
            // Turn 2 is exactly what it would be with the check off, and the change stands.
            expect(addedBeforeTurn2(turns)).toHaveLength(2);
            expect(runner.Calls).toHaveLength(2);
            expect(injectedPayload(runner.Calls[1])).toEqual({ summary: SHORT_SUMMARY });
            expect(result.payload).toEqual({ summary: SHORT_SUMMARY });
        });

        it('adds nothing to the next turn for a change judged intended', async () => {
            const turns: string[][] = [];
            const { agent, runner } = makeAgent(truncatingScript(turns));
            vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.9));

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            const added = addedBeforeTurn2(turns);
            expect(added).toHaveLength(2);
            expect(added.some((c) => c.includes('Payload change check'))).toBe(false);
            expect(injectedPayload(runner.Calls[1])).toEqual({ summary: SHORT_SUMMARY });
        });

        it('records the check as one Decision step, with the questions and the probabilities', async () => {
            const { agent } = makeAgent(truncatingScript([]));
            vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce(likelihood(0.1));

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Decision', 'Actions', 'Prompt']);
            const check = harness.steps[2];
            expect(check.StepName).toContain('Payload change check');
            expect(check.Status).toBe('Completed');
            const input = JSON.parse(check.InputData ?? '{}') as { questions: Array<{ id: string; path: string; type: string; change: string }> };
            expect(input.questions).toEqual([
                { id: expect.any(String), path: 'summary', type: 'content_truncation', change: expect.stringContaining('at "summary"') },
            ]);
            const output = outputOf(check);
            expect(output.threshold).toBe(0.5);
            expect(output.probabilities).toEqual({ [input.questions[0].id]: 0.1 });
            expect(output.unintendedPaths).toEqual(['summary']);
        });

        it('counts the check toward the run\'s tokens and cost: its step carries the decision\'s prompt run', async () => {
            const CHECK_RUN = {
                ID: 'aaaaaaaa-6666-4000-8000-000000000002',
                TokensUsedRollup: 90,
                TokensPromptRollup: 80,
                TokensCompletionRollup: 10,
                TokensCacheReadRollup: 0,
                TokensCacheWriteRollup: 0,
                TotalCost: 0.0031,
            } satisfies Pick<MJAIPromptRunEntity, 'ID' | 'TokensUsedRollup' | 'TokensPromptRollup' | 'TokensCompletionRollup' | 'TokensCacheReadRollup' | 'TokensCacheWriteRollup' | 'TotalCost'>;
            const { agent } = makeAgent(truncatingScript([]));
            vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValueOnce({ ...likelihood(0.9), promptRun: CHECK_RUN as MJAIPromptRunEntity });

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            const check = harness.steps[2];
            expect(check.StepName).toBe('Payload change check');
            // The persisted link to the prompt run.
            expect(check.TargetLogID).toBe(CHECK_RUN.ID);
            // The run's totals read each Decision step's PromptRun. The scripted prompts carry none, so
            // the check is the run's whole spend.
            expect(harness.run.TotalCost).toBe(CHECK_RUN.TotalCost);
            expect(harness.run.TotalTokensUsed).toBe(CHECK_RUN.TokensUsedRollup);
            expect(harness.run.TotalPromptTokensUsed).toBe(CHECK_RUN.TokensPromptRollup);
            expect(harness.run.TotalCompletionTokensUsed).toBe(CHECK_RUN.TokensCompletionRollup);
        });

        it('accepts every change, adds nothing, and records why, when decisions are unavailable', async () => {
            // No spy: the harness has no 'Default Decision' prompt, so the real Ask fails.
            const turns: string[][] = [];
            const { agent, runner } = makeAgent(truncatingScript(turns));

            const result = await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(result.success).toBe(true);
            expect(addedBeforeTurn2(turns)).toHaveLength(2);
            expect(injectedPayload(runner.Calls[1])).toEqual({ summary: SHORT_SUMMARY });
            const check = harness.steps[2];
            expect(check.StepType).toBe('Decision');
            expect(check.Status).toBe('Failed');
            expect(check.ErrorMessage).toBe('Accepted by default (the decision call failed: Decision prompt "Default Decision" not found)');
        });

        it('asks nothing when the analyzer flags nothing', async () => {
            const turns: string[][] = [];
            const { agent } = makeAgent(truncatingScript(turns, { newElements: { note: 'added' } }));
            const ask = vi.spyOn(agent.DecisionService, 'Ask');

            await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY } }));

            expect(ask).not.toHaveBeenCalled();
            expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
            expect(addedBeforeTurn2(turns)).toHaveLength(2);
        });

        describe('on a step that ends the run, where no turn would read its message', () => {
            const CHANGE: LoopAgentResponse['payloadChangeRequest'] = { updateElements: { summary: SHORT_SUMMARY }, reasoning: CHANGE_REASONING };

            it.each<[string, LoopAgentResponse]>([
                ['a Success step', successEnvelope({ reasoning: REASONING, payloadChangeRequest: CHANGE })],
                ['a Chat step', { taskComplete: false, message: 'Which region should the summary cover?', nextStep: { type: 'Chat' }, reasoning: REASONING, payloadChangeRequest: CHANGE }],
                [
                    'a step that terminates (client tools sent with taskComplete)',
                    { taskComplete: true, message: 'I opened the record.', nextStep: { type: 'ClientTools', clientTools: [{ name: 'OpenRecord', params: {} }] }, reasoning: REASONING, payloadChangeRequest: CHANGE },
                ],
            ])('skips it on %s: no decision call, no step, and nothing added to the caller\'s conversation', async (_label, envelope) => {
                vi.spyOn(ClientToolRequestManager.Instance, 'RequestClientTool').mockResolvedValue({ RequestID: 'ct-1', Success: true, Result: 'opened' });
                const { agent, runner } = makeAgent([() => llmEnvelope(envelope), () => llmEnvelope(successEnvelope())]);
                // Answered "unintended", so a check that ran would add its message.
                const ask = vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValue(likelihood(0.1));
                const params = makeParams({ payload: { summary: LONG_SUMMARY }, sessionID: 'session-1' });

                const result = await agent.Execute(params);

                expect(result.success).toBe(true);
                expect(runner.Calls).toHaveLength(1);
                expect(ask).not.toHaveBeenCalled();
                expect(harness.steps.some((s) => s.StepType === 'Decision')).toBe(false);
                // The analyzer still flagged the change, so the check was on and skipped.
                const payloadChangeResult = outputOf(harness.steps[1]).payloadChangeResult as { requiresFeedback: boolean };
                expect(payloadChangeResult.requiresFeedback).toBe(true);
                // params.conversationMessages is the caller's own array, so nothing may be left in it.
                expect(params.conversationMessages.map(contentOf).some((c) => c.includes('Payload change check'))).toBe(false);
            });

            it('still runs on client tools sent without taskComplete: the prompt after the tools reads it', async () => {
                vi.spyOn(ClientToolRequestManager.Instance, 'RequestClientTool').mockResolvedValue({ RequestID: 'ct-1', Success: true, Result: 'opened' });
                const clientTools: LoopAgentResponse = {
                    taskComplete: false,
                    nextStep: { type: 'ClientTools', clientTools: [{ name: 'OpenRecord', params: {} }] },
                    reasoning: REASONING,
                    payloadChangeRequest: CHANGE,
                };
                const { agent, runner } = makeAgent([() => llmEnvelope(clientTools), () => llmEnvelope(successEnvelope())]);
                const ask = vi.spyOn(agent.DecisionService, 'Ask').mockResolvedValue(likelihood(0.1));

                await agent.Execute(makeParams({ payload: { summary: LONG_SUMMARY }, sessionID: 'session-1' }));

                expect(ask).toHaveBeenCalledOnce();
                expect(runner.Calls[1].conversationMessages?.map(contentOf).some((c) => c.startsWith('Payload change check:'))).toBe(true);
            });
        });
    });
});

describe('BaseAgent.Execute — decisions on a turn', () => {
    /** The decision call's own prompt run, as AIDecisionRunner returns it once finalized. */
    const DECISION_RUN = {
        ID: 'aaaaaaaa-6666-4000-8000-000000000001',
        TokensUsedRollup: 120,
        TokensPromptRollup: 100,
        TokensCompletionRollup: 20,
        TokensCacheReadRollup: 0,
        TokensCacheWriteRollup: 0,
        TotalCost: 0.0042,
    } satisfies Pick<MJAIPromptRunEntity, 'ID' | 'TokensUsedRollup' | 'TokensPromptRollup' | 'TokensCompletionRollup' | 'TokensCacheReadRollup' | 'TokensCacheWriteRollup' | 'TotalCost'>;
    const TRIAGE: AgentDecisionRequest = { id: 'triage', state: 'The printer is on fire.', questions: { urgent: { kind: 'Likelihood', instructions: 'Is this urgent?' } } };
    const FINISH_IF: AgentFinishIf = { questions: ['The results show the action ran.'], message: 'Done, the action ran.' };
    const textOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : '');
    const statusLines = (): string[] => vi.mocked(LogStatus).mock.calls.map(([message]) => String(message));
    /** The log lines that skip held decision requests. Every way out of the run must log them exactly once. */
    const skippedLines = (): string[] => statusLines().filter((line) => line.startsWith('[Decisions] Skipped') && line.includes('held decision request(s)'));

    /** Answers the finishIf gate (questions q1…) with `gateProbability`, and every decision request with `urgent` 0.8. */
    function answerDecisions(gateProbability = 0.95) {
        return vi.spyOn(AgentDecisionService.prototype, 'Ask').mockImplementation(async (args) => 'q1' in args.Questions
            ? { success: true, Answers: { q1: { Kind: 'Likelihood', Probability: gateProbability } } }
            : { success: true, Answers: { urgent: { Kind: 'Likelihood', Probability: 0.8 } }, promptRun: DECISION_RUN as MJAIPromptRunEntity });
    }

    /** Asked only the decision requests, never the gate. */
    const decisionCalls = (ask: ReturnType<typeof answerDecisions>) => ask.mock.calls.filter(([args]) => !('q1' in args.Questions));

    /** The agent's own prompt params: decisions are opt-in, and need the master switch, so every agent here turns both on. */
    const DECISIONS_ON = JSON.stringify({ decisionsEnabled: true, includeDecisionsDocs: true });

    /** Run params for an agent whose finishIf gates are `mode` (gates are opt-in; the default is off). */
    function gateParams(mode: 'on' | 'shadow'): ExecuteAgentParams {
        return makeParams({ data: { __agentTypePromptParams: { finishIfMode: mode } }, TrustReservedRunData: true });
    }

    function gatedActionsEnvelope(): LoopAgentResponse {
        return {
            taskComplete: false,
            nextStep: { type: 'Actions', actions: [{ name: ACTION_NAME, params: { foo: 'bar' } }], finishIf: FINISH_IF },
            decisions: [TRIAGE],
        };
    }

    function clientToolsEnvelope(taskComplete: boolean): LoopAgentResponse {
        return {
            taskComplete,
            message: 'I opened the record.',
            nextStep: { type: 'ClientTools', clientTools: [{ name: 'OpenRecord', params: {} }] },
            decisions: [TRIAGE],
        };
    }

    function subAgentEnvelope(): LoopAgentResponse {
        return {
            taskComplete: false,
            nextStep: { type: 'Sub-Agent', subAgent: { name: 'Worker', message: 'Handle it', terminateAfter: true } },
            decisions: [TRIAGE],
        };
    }

    beforeEach(() => {
        vi.mocked(LogStatus).mockClear();
        harness.agent = makeAgentRow({ AgentTypePromptParams: DECISIONS_ON });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('answers a turn\'s decisions as Decision steps and hands the results to the next prompt', async () => {
        const ask = answerDecisions();
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(ask).toHaveBeenCalledOnce();
        expect(ask.mock.calls[0][0].State).toBe('The printer is on fire.');
        // Answered inline, while the prompt that asked is processed — before the actions run.
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Decision', 'Actions', 'Prompt']);
        expect(harness.steps[2].StepName).toContain('Decision: triage');
        expect(harness.steps[2].Status).toBe('Completed');
        const injected = params.conversationMessages.map(textOf).find((c) => c.startsWith('Decision results:'));
        expect(injected).toContain('"id":"triage"');
        expect(injected).toContain('"probability":0.8');
        // The next prompt reads them. It gets a copy with the trailing runtime state appended, not
        // the same array, so check the content it received.
        expect(runner.Calls[1].conversationMessages?.map(textOf).some((c) => c.startsWith('Decision results:'))).toBe(true);
    });

    it('skips the decisions of an agent that has not opted in, and still runs the rest of the turn', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ decisionsEnabled: true }) });
        const ask = answerDecisions();
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
        // The prompt the model saw left the decisions docs and field out.
        expect(runner.Calls[0].data).toMatchObject({
            __agentTypePromptParams: { includeDecisionsDocs: false, includeResponseTypeDefinition: { decisions: false } },
        });
    });

    it('skips the decisions of an agent without the master switch, even with the docs and the response field set explicitly', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ includeDecisionsDocs: true, includeResponseTypeDefinition: { decisions: true } }) });
        const ask = answerDecisions();
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Prompt']);
        expect(runner.Calls[0].data).toMatchObject({
            __agentTypePromptParams: { includeDecisionsDocs: false, includeResponseTypeDefinition: { decisions: false, finishIf: false } },
        });
    });

    it('asks neither a finishIf gate nor the decisions without the master switch, whatever finishIfMode says', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ includeDecisionsDocs: true }) });
        const ask = answerDecisions(0.95);
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(gateParams('on'));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(ask).not.toHaveBeenCalled();
        expect(harness.steps.some((s) => s.StepType === 'Decision')).toBe(false);
        expect(runner.Calls[0].data).toMatchObject({ __agentTypePromptParams: { includeFinishIfDocs: false } });
    });

    it('answers a decisions field that is not an array with one failed result, and keeps the rest of the turn', async () => {
        const ask = answerDecisions();
        // What a model can send: the envelope parses, but `decisions` is not the array the type promises.
        const malformed: AIPromptRunResult = {
            success: true,
            result: JSON.stringify({ ...actionsEnvelope(), decisions: 'triage' }),
            chatResult: {} as AIPromptRunResult['chatResult'],
        };
        const { agent } = makeAgent([() => malformed, () => llmEnvelope(successEnvelope())]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        // The turn's Actions step still ran: the prompt was not thrown away and retried.
        expect(harness.runActionCalls).toHaveLength(1);
        expect(params.conversationMessages.map(textOf).some((c) => c.startsWith('Decision results:') && c.includes('must be an array'))).toBe(true);
    });

    it('counts a decision call toward the run\'s tokens and cost, through its step\'s prompt run', async () => {
        answerDecisions();
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);

        await agent.Execute(makeParams());

        const decisionStep = harness.steps.find((s) => s.StepType === 'Decision');
        expect(decisionStep?.TargetLogID).toBe(DECISION_RUN.ID);
        // The scripted prompts carry no prompt run, so the decision call is the run's whole spend.
        expect(harness.run.TotalCost).toBe(DECISION_RUN.TotalCost);
        expect(harness.run.TotalTokensUsed).toBe(DECISION_RUN.TokensUsedRollup);
        expect(harness.run.TotalPromptTokensUsed).toBe(DECISION_RUN.TokensPromptRollup);
        expect(harness.run.TotalCompletionTokensUsed).toBe(DECISION_RUN.TokensCompletionRollup);
    });

    it('pauses non-destructively at MaxCostPerRun when the decision calls alone exceed it', async () => {
        harness.agent = makeAgentRow({ MaxCostPerRun: 0.001, AgentTypePromptParams: DECISIONS_ON });
        answerDecisions();
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(false);
        expect(result.paused).toBe(true);
        expect(harness.run.Status).toBe('Paused');
        expect(harness.run.Message).toContain('0.001');
        expect(harness.runActionCalls).toHaveLength(0);
    });

    it('never asks decisions sent with a finishIf gate that ends the run, and logs that they were skipped', async () => {
        const ask = answerDecisions(0.95);
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(gateParams('on'));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(1);
        expect(harness.run.Message).toBe(FINISH_IF.message);
        expect(decisionCalls(ask)).toHaveLength(0);
        expect(harness.steps.some((s) => s.StepName.includes('Decision: triage'))).toBe(false);
        expect(skippedLines()).toEqual([expect.stringContaining('Skipped 1 held decision request(s) (triage)')]);
        expect(skippedLines()[0]).toContain('the run ended after the step that carried them');
        expect(skippedLines()[0]).toContain('finishIf gate');
    });

    it('asks decisions sent with a finishIf gate that does not pass, before the next prompt reads them', async () => {
        const ask = answerDecisions(0.4);
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = gateParams('on');

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(decisionCalls(ask)).toHaveLength(1);
        // Held through the actions and the gate, then answered ahead of the prompt that reads them.
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Actions', 'Decision', 'Decision', 'Prompt']);
        expect(harness.steps[3].StepName).toContain('Finish check');
        expect(harness.steps[4].StepName).toContain('Decision: triage');
        expect(runner.Calls[1].conversationMessages?.map(textOf).some((c) => c.startsWith('Decision results:') && c.includes('"id":"triage"'))).toBe(true);
    });

    it('asks the finishIf gate and the turn\'s decisions on the run\'s execution scope', async () => {
        const ask = answerDecisions(0.4);
        const { agent } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        const keys = [{ driverClass: 'GeminiLLM', apiKey: 'sk-gemini' }];
        const params: ExecuteAgentParams = { ...gateParams('on'), apiKeys: keys, configurationId: 'config-1', CredentialScope: 'RuntimeOnly' };

        await agent.Execute(params);

        const gateCalls = ask.mock.calls.filter(([args]) => 'q1' in args.Questions);
        expect(gateCalls).toHaveLength(1);
        expect(decisionCalls(ask)).toHaveLength(1);
        for (const [args] of [...gateCalls, ...decisionCalls(ask)]) {
            expect(args.ExecutionScope?.apiKeys).toBe(keys);
            expect(args.ExecutionScope?.configurationId).toBe('config-1');
            expect(args.ExecutionScope?.CredentialScope).toBe('RuntimeOnly');
        }
    });

    it('in shadow mode, records a passing gate, does not end the run, and asks the decisions for the next prompt', async () => {
        const ask = answerDecisions(0.95);
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(gateParams('shadow'));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(harness.run.Message).not.toBe(FINISH_IF.message);
        expect(decisionCalls(ask)).toHaveLength(1);
        expect(harness.steps.some((s) => s.StepName.includes('Finish check'))).toBe(true);
    });

    it('with gates off (the default), asks no gate, and asks the decisions for the next prompt', async () => {
        const ask = answerDecisions(0.95);
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(ask.mock.calls.some(([args]) => 'q1' in args.Questions)).toBe(false);
        expect(decisionCalls(ask)).toHaveLength(1);
        expect(harness.steps.some((s) => s.StepName.includes('Finish check'))).toBe(false);
    });

    it('never asks decisions sent with client tools and taskComplete, which end the run once the tools return', async () => {
        const ask = answerDecisions();
        vi.spyOn(ClientToolRequestManager.Instance, 'RequestClientTool').mockResolvedValue({ RequestID: 'ct-1', Success: true, Result: 'opened' });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(clientToolsEnvelope(true)),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ sessionID: 'session-1' }));

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(1);
        expect(ask).not.toHaveBeenCalled();
        expect(harness.steps.some((s) => s.StepType === 'Decision')).toBe(false);
        expect(skippedLines()).toEqual([expect.stringContaining('Skipped 1 held decision request(s) (triage)')]);
        expect(skippedLines()[0]).toContain('taskComplete');
    });

    it('asks decisions sent with client tools alone at once: the prompt after the tools reads them', async () => {
        const ask = answerDecisions();
        vi.spyOn(ClientToolRequestManager.Instance, 'RequestClientTool').mockResolvedValue({ RequestID: 'ct-1', Success: true, Result: 'opened' });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(clientToolsEnvelope(false)),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ sessionID: 'session-1' }));

        expect(result.success).toBe(true);
        expect(ask).toHaveBeenCalledOnce();
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Decision', 'Tool', 'Prompt']);
        expect(runner.Calls[1].conversationMessages?.map(textOf).some((c) => c.startsWith('Decision results:'))).toBe(true);
    });

    it('never asks decisions sent with a sub-agent that has terminateAfter, and logs that they were skipped', async () => {
        const ask = answerDecisions();
        const { agent, runner, internals } = makeAgent([
            () => llmEnvelope(subAgentEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        vi.spyOn(internals, 'validateSubAgentNextStep').mockImplementation(async (_params, nextStep) => nextStep);
        const runSubAgent = vi.spyOn(internals, 'processSubAgentStep').mockResolvedValue({ step: 'Success', terminate: true, newPayload: {} });

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(runSubAgent).toHaveBeenCalledOnce();
        expect(runner.Calls).toHaveLength(1);
        expect(ask).not.toHaveBeenCalled();
        expect(skippedLines()).toEqual([expect.stringContaining('Skipped 1 held decision request(s) (triage)')]);
        expect(skippedLines()[0]).toContain('terminateAfter');
    });

    it('still asks held decisions when the step that carried them does not end the run after all', async () => {
        // No sub-agent named Worker exists, so validation turns the step into a Retry and the run goes on.
        const ask = answerDecisions();
        const { agent, runner } = makeAgent([
            () => llmEnvelope(subAgentEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(ask).toHaveBeenCalledOnce();
        expect(harness.steps.map((s) => s.StepType)).toEqual(['Validation', 'Prompt', 'Decision', 'Prompt']);
        expect(runner.Calls[1].conversationMessages?.map(textOf).some((c) => c.startsWith('Decision results:'))).toBe(true);
    });

    it('logs held decisions exactly once when the run is cancelled before they are asked', async () => {
        // The gate does not pass, so the decisions stay held for the next prompt, which the cancellation stops.
        const ask = answerDecisions(0.4);
        const controller = new AbortController();
        harness.runAction = () => {
            controller.abort('user cancelled mid-action');
            return { Success: true, Message: 'Action completed', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null };
        };
        const { agent, runner } = makeAgent([
            () => llmEnvelope(gatedActionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute({ ...gateParams('on'), cancellationToken: controller.signal });

        expect(result.success).toBe(false);
        expect(harness.run.Status).toBe('Cancelled');
        expect(runner.Calls).toHaveLength(1);
        expect(decisionCalls(ask)).toHaveLength(0);
        expect(skippedLines()).toEqual([expect.stringContaining('Skipped 1 held decision request(s) (triage)')]);
        expect(skippedLines()[0]).toContain('the run was cancelled before they were asked');
        expect(skippedLines()[0]).toContain('finishIf gate');
    });

    it('logs held decisions exactly once when a step throws out of the loop', async () => {
        const ask = answerDecisions();
        const { agent, runner, internals } = makeAgent([
            () => llmEnvelope(subAgentEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        vi.spyOn(internals, 'validateSubAgentNextStep').mockImplementation(async (_params, nextStep) => nextStep);
        vi.spyOn(internals, 'processSubAgentStep').mockRejectedValue(new Error('sub-agent host crashed'));

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(false);
        expect(harness.run.Status).toBe('Failed');
        expect(harness.run.ErrorMessage).toContain('sub-agent host crashed');
        expect(runner.Calls).toHaveLength(1);
        expect(ask).not.toHaveBeenCalled();
        expect(skippedLines()).toEqual([expect.stringContaining('Skipped 1 held decision request(s) (triage)')]);
        expect(skippedLines()[0]).toContain('the run failed before they were asked');
        expect(skippedLines()[0]).toContain('terminateAfter');
    });

    it('tells the next prompt which decision calls the per-turn call budget skipped', async () => {
        const ask = answerDecisions();
        const batch: AgentDecisionRequest = { id: 'batch', forEachItemIn: 'payload.tickets', questions: TRIAGE.questions };
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope({ decisions: [batch, TRIAGE] })),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({
            payload: { tickets: ['Printer on fire.', 'Password reset.', 'Coffee machine.'] },
            data: { __agentTypePromptParams: { decisionsMaxCallsPerTurn: 2 } },
            TrustReservedRunData: true,
        }));

        expect(result.success).toBe(true);
        // Three items and one single request want four calls; the budget allows two.
        expect(decisionCalls(ask)).toHaveLength(2);
        const injected = runner.Calls[1].conversationMessages?.map(textOf).find((c) => c.startsWith('Decision results:'));
        expect(injected).toContain('"id":"batch","success":true,"answers":');
        expect(injected).toContain('"skippedCount":1');
        expect(injected).toContain('"id":"triage","success":false');
        expect(injected).toContain('at most 2 decision calls in total');
    });
});

describe('BaseAgent.Execute — a finishIfMode that is not a mode', () => {
    const SECOND_AGENT_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';

    /** The warnings about finishIfMode, in the order they were logged. */
    const finishIfModeWarnings = (): string[] => vi.mocked(LogErrorEx).mock.calls
        .map(([options]) => (typeof options === 'string' ? options : options.message))
        .filter((message) => message.includes('finishIfMode'));

    /**
     * Runs the agent for two prompt turns with `finishIfMode` as a runtime override, which merges the
     * prompt params again on every turn, the path that would warn on every turn without the dedupe.
     */
    async function runWithMode(finishIfMode: string): Promise<void> {
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        const result = await agent.Execute(makeParams({ data: { __agentTypePromptParams: { finishIfMode } }, TrustReservedRunData: true }));
        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
    }

    beforeEach(() => {
        vi.mocked(LogErrorEx).mockClear();
    });

    // The warned-about set is process-wide, so each test below uses values no other test uses.

    it('warns once, naming the agent and the value, however many turns and runs read it', async () => {
        await runWithMode('On');
        await runWithMode('On');

        expect(finishIfModeWarnings()).toHaveLength(1);
        const [warning] = finishIfModeWarnings();
        expect(warning).toContain("Agent 'Loop Test Agent'");
        expect(warning).toContain('finishIfMode "On"');
        expect(warning).toContain("not one of 'off', 'shadow', 'on'");
        expect(warning).toContain('gates are off');
    });

    it('warns again for a different value, and for a different agent with the same value', async () => {
        await runWithMode('true');
        await runWithMode('Shadow');
        await runWithMode('true');
        harness.agent = makeAgentRow({ ID: SECOND_AGENT_ID, Name: 'Second Loop Agent' });
        await runWithMode('true');

        expect(finishIfModeWarnings()).toEqual([
            expect.stringContaining(`Agent 'Loop Test Agent' has finishIfMode "true"`),
            expect.stringContaining(`Agent 'Loop Test Agent' has finishIfMode "Shadow"`),
            expect.stringContaining(`Agent 'Second Loop Agent' has finishIfMode "true"`),
        ]);
    });

    it('does not warn for a valid mode or an absent one', async () => {
        await runWithMode('shadow');
        await runWithMode('off');
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);
        await agent.Execute(makeParams());

        expect(finishIfModeWarnings()).toEqual([]);
    });

    it('logs only the start of a huge value from a run request, and still warns about it once', async () => {
        const huge = `huge-${'x'.repeat(200_000)}`;

        await runWithMode(huge);
        await runWithMode(huge);

        expect(finishIfModeWarnings()).toHaveLength(1);
        const [warning] = finishIfModeWarnings();
        expect(warning).toContain(`finishIfMode "${huge.slice(0, FINISH_IF_MODE_WARNING_SHOWN_MAX)}"… (${huge.length} characters)`);
        expect(warning).not.toContain(huge.slice(0, FINISH_IF_MODE_WARNING_SHOWN_MAX + 1));
        expect(warning.length).toBeLessThan(500);
    });

    // Runs last in this block: it fills the process-wide memory of reported values.
    it(`remembers at most ${FINISH_IF_MODE_WARNINGS_REMEMBERED} agent and value pairs, so a run request per value cannot grow it without bound`, () => {
        const agent = new HarnessAgent();
        const agentRow = makeParams().agent;
        const merge = (finishIfMode: string): void => {
            agent.MergePromptParams(agentRow, { finishIfMode });
        };

        merge('flood-first');
        for (let i = 0; i < FINISH_IF_MODE_WARNINGS_REMEMBERED; i++) {
            merge(`flood-${i}`);
        }
        const newest = `flood-${FINISH_IF_MODE_WARNINGS_REMEMBERED - 1}`;
        merge(newest);
        merge('flood-first');

        const warnings = finishIfModeWarnings();
        // Every value warned once. The newest is still remembered, so it did not warn again, but
        // 'flood-first' was the pair seen least recently when the memory filled, so it was dropped
        // to keep the memory at its cap, and it warned a second time.
        expect(warnings).toHaveLength(FINISH_IF_MODE_WARNINGS_REMEMBERED + 2);
        expect(warnings.filter((w) => w.includes(`"${newest}"`))).toHaveLength(1);
        expect(warnings.filter((w) => w.includes('"flood-first"'))).toHaveLength(2);
    });
});

describe("BaseAgent.Execute — a memory rerank's cost", () => {
    /** The rerank's own prompt run, whose rollups hold its decision calls' tokens and cost once it is finalized. */
    const RERANK_RUN = {
        ID: 'aaaaaaaa-7777-4000-8000-000000000001',
        TokensUsedRollup: 420,
        TokensPromptRollup: 400,
        TokensCompletionRollup: 20,
        TokensCacheReadRollup: 0,
        TokensCacheWriteRollup: 0,
        TotalCost: 0.004,
    } satisfies Pick<MJAIPromptRunEntity, 'ID' | 'TokensUsedRollup' | 'TokensPromptRollup' | 'TokensCompletionRollup' | 'TokensCacheReadRollup' | 'TokensCacheWriteRollup' | 'TotalCost'>;

    /** The rerank step fields the run's totals read. */
    type RerankStepFields = Pick<MJAIAgentRunStepEntityExtended, 'ID' | 'StepType' | 'StepName' | 'Status' | 'PromptRun'>;

    /** The rerank step RerankerService creates, through the seam onto the full step entity. */
    function rerankStep(): MJAIAgentRunStepEntityExtended {
        const fields: RerankStepFields = {
            ID: 'aaaaaaaa-7777-4000-8000-000000000002',
            StepType: 'Decision',
            StepName: 'Rerank Notes',
            Status: 'Completed',
            PromptRun: RERANK_RUN as MJAIPromptRunEntity,
        };
        return fields as MJAIAgentRunStepEntityExtended;
    }

    /** Stands in for the notes rerank: it reports its step the way RerankerService does, and returns no notes. */
    function rerankNotesWithCost() {
        return vi.spyOn(AgentContextInjector.prototype, 'GetNotesForContext').mockImplementation(async params => {
            params.observability?.OnStepCreated?.(rerankStep());
            return [];
        });
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("adds the rerank step to the run's steps and counts its prompt run toward the run's tokens and cost", async () => {
        harness.agent = makeAgentRow({ InjectNotes: true });
        const getNotes = rerankNotesWithCost();
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(getNotes).toHaveBeenCalledOnce();
        expect(getNotes.mock.calls[0][0].observability?.agentRunID).toBe(harness.run.ID);
        expect(harness.run.Steps.map(s => s.ID)).toContain(rerankStep().ID);
        // The scripted prompt carries no prompt run, so the rerank is the run's whole spend.
        expect(harness.run.TotalCost).toBe(RERANK_RUN.TotalCost);
        expect(harness.run.TotalTokensUsed).toBe(RERANK_RUN.TokensUsedRollup);
        expect(harness.run.TotalPromptTokensUsed).toBe(RERANK_RUN.TokensPromptRollup);
    });

    it('pauses non-destructively at MaxCostPerRun when the rerank alone exceeds it', async () => {
        harness.agent = makeAgentRow({ InjectNotes: true, MaxCostPerRun: 0.001 });
        rerankNotesWithCost();
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(false);
        expect(result.paused).toBe(true);
        expect(harness.run.Status).toBe('Paused');
        expect(harness.run.Message).toContain('0.001');
        expect(harness.runActionCalls).toHaveLength(0);
    });

    it('stops the run at MaxTokensPerRun when the rerank alone exceeds it', async () => {
        harness.agent = makeAgentRow({ InjectNotes: true, MaxTokensPerRun: 100 });
        rerankNotesWithCost();
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(false);
        expect(harness.run.ErrorMessage).toContain('Maximum token limit of 100 exceeded');
        expect(harness.runActionCalls).toHaveLength(0);
    });
});

describe('BaseAgent.Execute — a run with an audience (ExecuteAgentParams.Audience)', () => {
    const READER_ID = 'aaaaaaaa-0000-4000-8000-0000000000b2';
    const UNKNOWN_ID = 'aaaaaaaa-0000-4000-8000-0000000000e2';
    const READER = new CoreUserInfo(undefined, { ID: READER_ID, Name: 'Room Reader', Email: 'reader@test.mj', UserRoles: [] });
    const room = { Audience: { Mode: 'Intersection' as const, UserIDs: [READER_ID] } };

    beforeEach(() => {
        UserCache.Instance.SetUsers([READER]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        UserCache.Instance.SetUsers([]);
    });

    it('fails the run before any prompt when the audience names a user who does not exist (after one cache refresh)', async () => {
        const refresh = vi.spyOn(UserCache.Instance, 'Refresh').mockResolvedValue(undefined);
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);

        const result = await agent.Execute(makeParams({ Audience: { Mode: 'Intersection', UserIDs: [READER_ID, UNKNOWN_ID] } }));

        expect(result.success).toBe(false);
        expect(runner.Calls).toHaveLength(0);
        expect(harness.runActionCalls).toHaveLength(0);
        expect(harness.run.Status).toBe('Failed');
        expect(harness.run.ErrorMessage).toContain(UNKNOWN_ID);
        // The refresh reads through the run's provider; the harness provider is not a database provider,
        // so the cache is only consulted again — the point here is that the run is refused, not skipped.
        expect(refresh).not.toHaveBeenCalled();
    });

    it.each([
        ['an Intersection with no readers', { Mode: 'Intersection' as const, UserIDs: [] }],
        ['a Caller audience that names readers', { Mode: 'Caller' as const, UserIDs: [READER_ID] }],
    ])('fails the run before any prompt for %s', async (_label, audience) => {
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const result = await agent.Execute(makeParams({ Audience: audience }));
        expect(result.success).toBe(false);
        expect(runner.Calls).toHaveLength(0);
        expect(harness.run.ErrorMessage).toMatch(/^Invalid Audience: /);
    });

    it('hands every action dispatch the hydrated readers', async () => {
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams(room));

        expect(result.success).toBe(true);
        expect(harness.runActionCalls).toHaveLength(1);
        expect(harness.runActionCalls[0].audience).toEqual({ Readers: [READER] });
    });

    it('runs as with no audience when the only reader is the caller: no Audience on the dispatch, task graphs as configured', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }) });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        await agent.Execute(makeParams({ Audience: { Mode: 'Intersection', UserIDs: [USER_ID.toUpperCase()] } }));

        expect(harness.runActionCalls[0].audience).toBeUndefined();
        expect(runner.Calls[0].data?.__agentTypePromptParams).toMatchObject({ enableTaskGraphs: true });
    });

    it('locks out an action the engine refuses for the audience: the model is told, and it is never dispatched again', async () => {
        harness.runAction = () => ({
            Success: false,
            ResultCode: 'AUDIENCE_UNSUPPORTED',
            Message: `Action '${ACTION_NAME}' is not available here: its output would be shown to people besides the caller.`,
            Params: [],
            Result: null,
            LogEntry: null,
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        await agent.Execute(makeParams(room));

        expect(harness.runActionCalls).toHaveLength(1);
        const told = (runner.Calls[1].conversationMessages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
        // Told it is unavailable in a shared conversation — not that it failed with a configuration or credential error.
        expect(told.some((c) => c.includes('[CRITICAL/NOT_AVAILABLE_IN_SHARED_CONVERSATION]') && c.includes(ACTION_NAME))).toBe(true);
        expect(told.some((c) => c.includes('[CRITICAL/ACTION_UNAVAILABLE]') || c.includes('configuration or credential error'))).toBe(false);
        const repeat = (runner.Calls[2].conversationMessages ?? []).map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
        expect(repeat.some((c) => c.includes('not available in this shared conversation') && c.includes('Do not call it again'))).toBe(true);
    });

    it('withholds task graphs from the prompt, without writing the cached base params', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }) });
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);

        await agent.Execute(makeParams(room));

        expect(runner.Calls[0].data?.__agentTypePromptParams).toMatchObject({ enableTaskGraphs: false, includeResponseTypeDefinition: { tasks: false } });
        const catalog = (harness.engineInstance.GetAgentBaseCatalog as (id: string) => { baseAgentTypePromptParams: Record<string, unknown> })(AGENT_ID);
        expect(catalog.baseAgentTypePromptParams.enableTaskGraphs).toBe(true);
    });

    it("offers no client tools and injects none of the caller's app context (control: both without an audience)", async () => {
        const data = {
            clientTools: [{ Name: 'NavigateTo', Description: 'Open a view in the browser', InputSchema: {} }],
            appContext: { App: { Name: 'CRM' }, AdditionalContext: { selectedAccount: 'Acme (private)' } },
        };
        const roomRun = makeAgent([() => llmEnvelope(successEnvelope())]);
        await roomRun.agent.Execute(makeParams({ ...room, data }));
        expect(roomRun.runner.Calls[0].data?.clientToolDetails).toBe('');
        expect(roomRun.runner.Calls[0].data?.appContext).toBe('');
        expect(JSON.stringify(roomRun.runner.Calls[0].data)).not.toContain('Acme (private)');

        harness = new LoopHarness();
        const alone = makeAgent([() => llmEnvelope(successEnvelope())]);
        await alone.agent.Execute(makeParams({ data }));
        expect(alone.runner.Calls[0].data?.clientToolDetails).toContain('NavigateTo');
        expect(alone.runner.Calls[0].data?.appContext).toContain('Acme (private)');
    });

    it('leaves the memory-writes docs out of the prompt for an agent that may write memory (control: they are in without one)', async () => {
        harness.agent = makeAgentRow({ AllowMemoryWrite: true });
        const roomRun = makeAgent([() => llmEnvelope(successEnvelope())]);
        await roomRun.agent.Execute(makeParams(room));
        expect(roomRun.runner.Calls[0].data?._MEMORY_WRITES_ENABLED).toBeUndefined();

        harness = new LoopHarness();
        harness.agent = makeAgentRow({ AllowMemoryWrite: true });
        const alone = makeAgent([() => llmEnvelope(successEnvelope())]);
        await alone.agent.Execute(makeParams());
        expect(alone.runner.Calls[0].data?._MEMORY_WRITES_ENABLED).toBe(true);
    });

    it('forgets the hydrated readers when the run ends, so a later direct dispatch hydrates its own', async () => {
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);
        await agent.Execute(makeParams(room));
        const state = agent as unknown as { _audienceReaders: unknown; _audienceSource: unknown; _runScope: unknown };
        expect(state._audienceReaders).toBeUndefined();
        expect(state._audienceSource).toBeUndefined();
        expect(state._runScope).toBeUndefined();
    });

    it('refuses a session-driven (realtime) agent type before opening a session', async () => {
        class SessionAgent extends HarnessAgent {
            public SessionsOpened = 0;
            protected override isSessionDrivenAgentType(_agentType: BaseAgentType): _agentType is BaseAgentType & { IsSessionDriven: true } {
                return true;
            }
            protected override async executeRealtimeSession<R>(): Promise<never> {
                this.SessionsOpened++;
                throw new Error('a session must not be opened for a room');
            }
        }
        const agent = new SessionAgent();
        (agent as unknown as AgentInternals)._promptRunner = new ScriptedPromptRunner([() => llmEnvelope(successEnvelope())]);

        const result = await agent.Execute(makeParams(room));

        expect(result.success).toBe(false);
        expect(agent.SessionsOpened).toBe(0);
        expect(harness.run.ErrorMessage).toMatch(/session-driven/);
    });
});

describe('BaseAgent.Execute — the run scope on every action dispatch (RunActionParams.RunScope)', () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000a7';
    const scopedRun = (): FakeAgentRun & { PrimaryScopeRecordID?: string; SecondaryScopes?: string } =>
        harness.run as FakeAgentRun & { PrimaryScopeRecordID?: string; SecondaryScopes?: string };

    it('hands every dispatch the scope initializeAgentRun validated and wrote to the run row (defaults applied)', async () => {
        harness.agent = makeAgentRow({ ScopeConfig: JSON.stringify({ dimensions: [{ name: 'Region', defaultValue: 'EMEA' }] }) });
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ PrimaryScopeRecordID: TENANT, SecondaryScopes: { Team: 'alpha' } }));

        expect(result.success).toBe(true);
        const expected = { PrimaryScopeEntityName: null, PrimaryScopeRecordID: TENANT, SecondaryScopes: { Team: 'alpha', Region: 'EMEA' } };
        expect(harness.runScopes).toEqual([expected, expected]);
        expect(scopedRun().PrimaryScopeRecordID).toBe(TENANT);
        expect(JSON.parse(scopedRun().SecondaryScopes ?? '{}')).toEqual(expected.SecondaryScopes);
    });

    it('an unscoped run hands every dispatch a RunScope of nulls — "inside a run, no tenant"', async () => {
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        await agent.Execute(makeParams());

        expect(harness.runScopes).toEqual([{ PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null }]);
    });

    it('forgets the run scope once the run is over, so a later direct dispatch resolves its own', async () => {
        const { agent } = makeAgent([
            () => llmEnvelope(actionsEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);
        await agent.Execute(makeParams({ PrimaryScopeRecordID: TENANT }));

        const action = (harness.actionEngineInstance.Actions as MJActionEntityExtended[])[0];
        await agent.ExecuteSingleAction(makeParams(), { name: ACTION_NAME, params: {} }, action, TEST_USER as unknown as UserInfo);

        expect(harness.runScopes[0]).toMatchObject({ PrimaryScopeRecordID: TENANT });
        expect(harness.runScopes[1]).toMatchObject({ PrimaryScopeRecordID: null });
    });
});

describe("BaseAgent.Execute — memory, RAG and the prompt read the run's validated scope", () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000c7';
    type Spied = { mock: { calls: unknown[][] } };
    function spyContext(agent: HarnessAgent): { memory: Spied; rag: Spied; parts: Spied } {
        const keyhole = agent as unknown as Record<string, (...args: unknown[]) => unknown>;
        return {
            memory: vi.spyOn(keyhole, 'InjectContextMemory').mockResolvedValue({ notes: [], examples: [] }),
            rag: vi.spyOn(keyhole, 'InjectPreExecutionRAG').mockResolvedValue(null),
            parts: vi.spyOn(keyhole, 'InjectScopedPromptParts').mockReturnValue(undefined),
        };
    }

    it('hands notes, pre-execution RAG and scoped prompt parts the scope the run row records: trimmed, defaults applied', async () => {
        harness.agent = makeAgentRow({ ScopeConfig: JSON.stringify({ dimensions: [{ name: 'Region', defaultValue: 'EMEA' }] }) });
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const spies = spyContext(agent);

        await agent.Execute(makeParams({ PrimaryScopeRecordID: `  ${TENANT}  `, SecondaryScopes: { Team: 'alpha' } }));

        const expected = { RecordID: TENANT, Secondary: { Team: 'alpha', Region: 'EMEA' } };
        const memory = spies.memory.mock.calls[0];
        expect({ RecordID: memory[7], Secondary: memory[8] }).toEqual(expected);
        const rag = spies.rag.mock.calls[0];
        expect({ RecordID: rag[6], Secondary: rag[7] }).toEqual(expected);
        const parts = spies.parts.mock.calls[0];
        expect({ RecordID: parts[3], Secondary: parts[4] }).toEqual(expected);
        expect(harness.run).toMatchObject({ PrimaryScopeRecordID: TENANT });
    });

    it('never reads a scope from data the caller was not trusted to set', async () => {
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const spies = spyContext(agent);

        await agent.Execute(makeParams({ data: { PrimaryScopeRecordID: TENANT, SecondaryScopes: { Region: 'US' } } }));

        expect(spies.memory.mock.calls[0].slice(6, 9)).toEqual([undefined, undefined, undefined]);
        expect(spies.rag.mock.calls[0].slice(5, 8)).toEqual([undefined, undefined, undefined]);
    });

    it('withholds task graphs from the prompt of a tenant-scoped run (control: an unscoped run keeps them)', async () => {
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }) });
        const scoped = makeAgent([() => llmEnvelope(successEnvelope())]);
        await scoped.agent.Execute(makeParams({ PrimaryScopeRecordID: TENANT }));
        expect(scoped.runner.Calls[0].data?.__agentTypePromptParams)
            .toMatchObject({ enableTaskGraphs: false, includeResponseTypeDefinition: { tasks: false } });

        harness = new LoopHarness();
        harness.agent = makeAgentRow({ AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }) });
        const unscoped = makeAgent([() => llmEnvelope(successEnvelope())]);
        await unscoped.agent.Execute(makeParams());
        expect(unscoped.runner.Calls[0].data?.__agentTypePromptParams).toMatchObject({ enableTaskGraphs: true });
    });
});

describe('BaseAgent.Execute — system placeholders in scoped prompt parts', () => {
    afterEach(() => vi.useRealTimers());
    const contentOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : '');

    it('replaces them in the messages InjectScopedPromptParts adds, even from an override, and nowhere else', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date(2026, 9, 14, 12));
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const keyhole = agent as unknown as Record<string, (...args: unknown[]) => unknown>;
        vi.spyOn(keyhole, 'InjectContextMemory').mockResolvedValue({ notes: [], examples: [] });
        vi.spyOn(keyhole, 'InjectPreExecutionRAG').mockResolvedValue(null);
        vi.spyOn(keyhole, 'InjectScopedPromptParts').mockImplementation((_agent, messages) => {
            (messages as AgentChatMessage[]).unshift({ role: 'system', content: 'Today is {{ _CURRENT_DATE }}, {{ _USER_NAME }}.' });
        });

        await agent.Execute(makeParams({ conversationMessages: [{ role: 'user', content: 'Keep {{ _CURRENT_DATE }} as typed' }] }));

        const sent = (runner.Calls[0].conversationMessages ?? []).map(contentOf);
        expect(sent).toContain(`Today is 2026-10-14, ${TEST_USER.Name}.`);
        expect(sent.some((c) => c.includes('Keep {{ _CURRENT_DATE }} as typed'))).toBe(true);
    });
});

describe('BaseAgent.Execute — the reserved run-data keys count only with TrustReservedRunData', () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000b7';
    /** What an untrusted caller (a browser, an Execute Agent action call, MCP, A2A) might put in `data`. */
    const hostileData = (): Record<string, unknown> => ({
        topic: 'refunds',
        PrimaryScopeRecordID: TENANT,
        SecondaryScopes: { Region: 'EMEA' },
        __agentTypePromptParams: { enableTaskGraphs: true },
    });
    const scopedRun = (): FakeAgentRun & { PrimaryScopeRecordID?: string | null } => harness.run as FakeAgentRun & { PrimaryScopeRecordID?: string | null };
    const promptParamsSeen = (runner: ScriptedPromptRunner): Record<string, unknown> | undefined =>
        runner.Calls[0].data?.__agentTypePromptParams as Record<string, unknown> | undefined;
    const reservedKeyLogs = (): string[] => vi.mocked(LogStatus).mock.calls.map((c) => String(c[0])).filter((m) => m.includes('reserved run-data key'));

    beforeEach(() => {
        vi.mocked(LogStatus).mockClear();
    });

    function makeRun(): { agent: HarnessAgent; runner: ScriptedPromptRunner } {
        return makeAgent([() => llmEnvelope(actionsEnvelope()), () => llmEnvelope(successEnvelope())]);
    }

    it('without it, drops the scope and agent-type keys from data before the run starts, and keeps the rest', async () => {
        const { agent, runner } = makeRun();

        const result = await agent.Execute(makeParams({ data: hostileData() }));

        expect(result.success).toBe(true);
        expect(harness.runScopes).toEqual([{ PrimaryScopeEntityName: null, PrimaryScopeRecordID: null, SecondaryScopes: null }]);
        expect(scopedRun().PrimaryScopeRecordID ?? null).toBeNull();
        expect(promptParamsSeen(runner)?.enableTaskGraphs).not.toBe(true);
        expect(runner.Calls[0].data?.topic).toBe('refunds');
    });

    it("never mutates the caller's params or data, and logs the dropped keys once, never their values", async () => {
        const data = hostileData();
        const params = makeParams({ data });
        const { agent } = makeRun();

        await agent.Execute(params);

        expect(params.data).toBe(data);
        expect(data).toEqual(hostileData());
        expect(reservedKeyLogs()).toHaveLength(1);
        expect(reservedKeyLogs()[0]).toContain('PrimaryScopeRecordID, SecondaryScopes, __agentTypePromptParams');
        expect(reservedKeyLogs()[0]).not.toContain(TENANT);
    });

    it('with it, the run reads its scope and agent-type parameters from data, as a trusted server caller intends', async () => {
        const { agent, runner } = makeRun();

        await agent.Execute(makeParams({ data: hostileData(), TrustReservedRunData: true }));

        expect(harness.runScopes).toEqual([{ PrimaryScopeEntityName: null, PrimaryScopeRecordID: TENANT, SecondaryScopes: { Region: 'EMEA' } }]);
        expect(scopedRun().PrimaryScopeRecordID).toBe(TENANT);
        // The trusted agent-type params turn task graphs on, but a tenant-scoped run withholds them (a graph runs outside its scope).
        expect(promptParamsSeen(runner)?.enableTaskGraphs).toBe(false);
        expect(reservedKeyLogs()).toHaveLength(0);
    });

    it('with it and no scope in data, the agent-type parameters from data apply (task graphs on)', async () => {
        const { agent, runner } = makeRun();

        await agent.Execute(makeParams({ data: { __agentTypePromptParams: { enableTaskGraphs: true } }, TrustReservedRunData: true }));

        expect(promptParamsSeen(runner)?.enableTaskGraphs).toBe(true);
    });

    it('leaves the first-class scope fields alone: server code sets a scope without the marker', async () => {
        const { agent } = makeRun();

        await agent.Execute(makeParams({ PrimaryScopeRecordID: TENANT, data: { PrimaryScopeRecordID: 'aaaaaaaa-0000-4000-8000-0000000000ff' } }));

        expect(harness.runScopes[0]).toMatchObject({ PrimaryScopeRecordID: TENANT });
    });
});

describe('BaseAgent.buildAgentBaseCatalog — relationship targets', () => {
    const LEAD_ID = 'aaaaaaaa-4444-4000-8000-000000000001';
    const SKIP_ID = 'aaaaaaaa-4444-4000-8000-000000000002';
    const RESEARCH_ID = 'aaaaaaaa-4444-4000-8000-000000000003';

    it('leaves a Disabled relationship target out of the sub-agent catalog', () => {
        const lead = makeAgentRow({ ID: LEAD_ID, Name: 'Dashboards Expert' });
        const engine = {
            Agents: [
                lead,
                makeAgentRow({ ID: SKIP_ID, Name: 'Skip', Status: 'Disabled' }),
                makeAgentRow({ ID: RESEARCH_ID, Name: 'Research Agent' }),
            ],
            AgentRelationships: [
                { AgentID: LEAD_ID, SubAgentID: SKIP_ID, Status: 'Active' },
                { AgentID: LEAD_ID, SubAgentID: RESEARCH_ID, Status: 'Active' },
            ],
            AgentActions: [],
            AgentTypes: [],
            GetAgentConfigurationPresets: (): unknown[] => [],
        };

        const catalog = new HarnessAgent().ExposeBuildAgentBaseCatalog(
            lead as unknown as MJAIAgentEntityExtended,
            engine as unknown as AIEngine,
        );

        expect(catalog.uniqueActiveSubAgents.map(a => a.Name)).toEqual(['Research Agent']);
        expect(catalog.subAgentCount).toBe(1);
        expect(catalog.subAgentDetails).toContain('Research Agent');
        expect(catalog.subAgentDetails).not.toContain('Skip');
    });
});

describe('BaseAgent.Execute — Loop agent-type gates read the merged params (VS-SAGE-0)', () => {
    const TENANT = 'aaaaaaaa-0000-4000-8000-0000000000d7';
    const CHILD_AGENT_ID = 'aaaaaaaa-5555-4000-8000-000000000001';
    const FLOW_TYPE_ID = 'aaaaaaaa-5555-4000-8000-000000000002';
    const FLOW_STEP_ID = 'aaaaaaaa-5555-4000-8000-000000000003';
    const PARENT_TASK_ID = 'aaaaaaaa-5555-4000-8000-000000000004';

    const twoNodeGraph = (): TaskGraphSpec => ({
        workflowName: 'Quarterly review',
        tasks: [
            {
                tempId: 'a',
                name: 'Gather',
                description: 'gather the data',
                kind: 'Agent',
                configuration: { agentName: 'Query Builder' },
                dependsOn: [],
            },
            {
                tempId: 'b',
                name: 'Summarize',
                description: 'summarize it',
                kind: 'Agent',
                configuration: { agentName: 'Sage' },
                dependsOn: ['a'],
            },
        ],
    });

    const tasksEnvelope = (): LoopAgentResponse => ({
        taskComplete: false,
        reasoning: 'Schedule durable two-node task graph',
        nextStep: {
            type: 'Tasks',
            tasks: twoNodeGraph(),
        },
    });

    let submitSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        submitSpy = vi.fn().mockResolvedValue({
            Success: true,
            ParentTaskID: PARENT_TASK_ID,
        });
        vi.mocked(GetTaskGraphSubmitter).mockReturnValue({
            Submit: submitSpy,
        } as unknown as TaskGraphSubmitter);
    });

    afterEach(() => {
        vi.mocked(GetTaskGraphSubmitter).mockReset();
        vi.restoreAllMocks();
    });

    it('1. metadata-only gate: an agent with AgentTypePromptParams.enableTaskGraphs=true and nothing in data reaches executeTasksStep', async () => {
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(tasksEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ parentAgentHierarchy: ['Root Agent'] }));

        expect(result.success).toBe(true);
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(submitSpy.mock.calls[0][0].Spec.workflowName).toBe('Quarterly review');
        expect(submitSpy.mock.calls[0][0].ParentAgentHierarchy).toEqual(['Root Agent', 'Loop Test Agent']);
        expect(harness.steps.map((s) => s.StepType)).toContain('TaskGraph');
        expect(runner.Calls).toHaveLength(1);
    });

    it('2. withheld: the same metadata-enabled agent on a run that withholds task graphs is refused', async () => {
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const { agent, runner } = makeAgent([
            () => llmEnvelope(tasksEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams({ PrimaryScopeRecordID: TENANT }));

        expect(result.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(harness.steps.map((s) => s.StepType)).not.toContain('TaskGraph');
        expect(runner.Calls).toHaveLength(2);
        const turn2Messages = (runner.Calls[1].conversationMessages ?? []).map((m) =>
            typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        );
        expect(turn2Messages.some((c) => /not enabled to emit task graphs/i.test(c))).toBe(true);
    });

    it('3. off: an agent without the flag in metadata is refused', async () => {
        harness.agent = makeAgentRow();
        const { agent, runner } = makeAgent([
            () => llmEnvelope(tasksEnvelope()),
            () => llmEnvelope(successEnvelope()),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(harness.steps.map((s) => s.StepType)).not.toContain('TaskGraph');
        expect(runner.Calls).toHaveLength(2);
        const turn2Messages = (runner.Calls[1].conversationMessages ?? []).map((m) =>
            typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        );
        expect(turn2Messages.some((c) => /not enabled to emit task graphs/i.test(c))).toBe(true);
    });

    it("4. a sub-agent's data never carries the parent's merged params", async () => {
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const childRow = {
            ...makeAgentRow({ ID: CHILD_AGENT_ID, Name: 'Child Worker' }),
            ParentID: AGENT_ID,
            Status: 'Active',
            ExposeAsAction: false,
            PayloadDownstreamPaths: '["*"]',
            PayloadUpstreamPaths: '["*"]',
        };
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [childRow],
            GetSubAgents: () => [childRow],
        });

        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {},
            agentRun: { ID: 'aaaaaaaa-6666-4000-8000-000000000001', Status: 'Completed' } as unknown as MJAIAgentRunStepEntityExtended['AgentRun'],
        } as unknown as Awaited<ReturnType<AgentRunner['RunAgent']>>);

        const { agent } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    reasoning: 'Delegate to Child Worker',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'Child Worker',
                            message: 'Do sub-work',
                            terminateAfter: true,
                        },
                    },
                }),
        ]);

        const callerData = { callerKey: 'keep-me' };
        const runParams = makeParams({ data: callerData });
        const result = await agent.Execute(runParams);

        expect(result.success).toBe(true);
        expect(callerData).toEqual({ callerKey: 'keep-me' });
        expect(runParams.data).toBe(callerData);
        expect(runAgentSpy).toHaveBeenCalledTimes(1);
        const childParams = runAgentSpy.mock.calls[0][0];
        expect(childParams.data).toEqual({ callerKey: 'keep-me' });
        expect(childParams.data).not.toHaveProperty('__agentTypePromptParams');
    });

    it("5. a Flow agent's DetermineNextStep gets the run's params object unchanged", async () => {
        const flowAgent = makeAgentRow({
            TypeID: FLOW_TYPE_ID,
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        harness.agent = flowAgent;
        const flowStep = {
            ID: FLOW_STEP_ID,
            AgentID: AGENT_ID,
            Name: 'Flow Prompt Step',
            Description: 'Run prompt',
            StepType: 'Prompt',
            StartingStep: true,
            Status: 'Active',
            SubAgentID: null,
            PromptID: CHILD_PROMPT_ID,
            ActionID: null,
            ActionInputMapping: null,
            ActionOutputMapping: null,
            Configuration: null,
            LoopBodyType: null,
            PositionX: 0,
            PositionY: 0,
        };
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            AgentTypes: [
                ...(baseEngine.AgentTypes as unknown[]),
                {
                    ID: FLOW_TYPE_ID,
                    Name: 'Flow',
                    DriverClass: 'FlowAgentType',
                    SystemPromptID: SYS_PROMPT_ID,
                    AgentPromptPlaceholder: '_AGENT_PROMPT_',
                    PromptParamsSchema: null,
                    DefaultStorageAccountID: null,
                },
            ],
            GetAgentSteps: () => [flowStep],
            GetAgentStepByID: (id: string) => (id === FLOW_STEP_ID ? flowStep : null),
            GetPathsFromStep: () => [],
        });

        const determineSpy = vi.spyOn(FlowAgentType.prototype, 'DetermineNextStep');
        const { agent } = makeAgent([() => llmEnvelope(successEnvelope())]);
        const callerData = { flowConditionKey: 'present' };
        const runParams = makeParams({
            agent: flowAgent as unknown as MJAIAgentEntityExtended,
            data: callerData,
            agentTypeParams: { executionMode: 'inRun' },
        });

        const determineStepSpy = vi.spyOn(
            agent as unknown as { determineNextStep: (...args: unknown[]) => unknown },
            'determineNextStep',
        );
        const result = await agent.Execute(runParams);

        expect(result.success).toBe(true);
        expect(determineStepSpy).toHaveBeenCalledTimes(1);
        expect(determineSpy).toHaveBeenCalledTimes(1);
        const runLevelParams = determineStepSpy.mock.calls[0][0] as ExecuteAgentParams;
        const passedParams = determineSpy.mock.calls[0][1];
        expect(passedParams).toBe(runLevelParams);
        expect(passedParams.data).toBe(callerData);
        expect(passedParams.data).toEqual({ flowConditionKey: 'present' });
    });

    it('6. host allow-list: runs a task graph when every Agent task is in HostAllowedAgentIDs, and refuses without running when one is outside it', async () => {
        const QB_AGENT_ID = 'aaaaaaaa-5555-4000-8000-000000000011';
        const SAGE_AGENT_ID = 'aaaaaaaa-5555-4000-8000-000000000012';
        const qbRow = makeAgentRow({ ID: QB_AGENT_ID, Name: 'Query Builder', Status: 'Active' });
        const sageRow = makeAgentRow({ ID: SAGE_AGENT_ID, Name: 'Sage', Status: 'Active' });

        // (a) Allowed graph runs when both agents are in ALL_AVAILABLE_AGENTS
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const baseEngine1 = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine1,
            Agents: [harness.agent, qbRow, sageRow],
        });

        const allowedRun = makeAgent([() => llmEnvelope(tasksEnvelope())]);
        const allowedResult = await allowedRun.agent.Execute(
            makeParams({
                data: {
                    ALL_AVAILABLE_AGENTS: [
                        { ID: QB_AGENT_ID, Name: 'Query Builder' },
                        { ID: SAGE_AGENT_ID, Name: 'Sage' },
                    ],
                },
            }),
        );

        expect(allowedResult.success).toBe(true);
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(harness.steps.map((s) => s.StepType)).toContain('TaskGraph');

        // (b) Disallowed agent ('Sage' omitted from ALL_AVAILABLE_AGENTS) -> nothing runs, refusal message
        submitSpy.mockClear();
        harness = new LoopHarness();
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const baseEngine2 = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine2,
            Agents: [harness.agent, qbRow, sageRow],
        });

        const disallowedRun = makeAgent([() => llmEnvelope(tasksEnvelope())]);
        const disallowedResult = await disallowedRun.agent.Execute(
            makeParams({
                data: {
                    ALL_AVAILABLE_AGENTS: [{ ID: QB_AGENT_ID, Name: 'Query Builder' }],
                },
            }),
        );

        expect(disallowedResult.success).toBe(false);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(harness.steps.map((s) => s.StepType)).not.toContain('TaskGraph');
        expect(disallowedRun.runner.Calls).toHaveLength(1);
        expect(disallowedResult.agentRun?.Message).toBe("Sage isn't available in this chat, so it didn't run.");
        expect(disallowedResult.agentRun?.ErrorMessage).toContain("Sage isn't available in this chat, so it didn't run.");
    });
});

describe('BaseAgent.Execute — single-node task-graph fold vs unfold (VS-SAGE-4)', () => {
    const UNRELATED_AGENT_ID = 'aaaaaaaa-7777-4000-8000-000000000001';
    const CHILD_AGENT_ID = 'aaaaaaaa-7777-4000-8000-000000000002';
    const RELATED_AGENT_ID = 'aaaaaaaa-7777-4000-8000-000000000003';
    const SKILL_GRANTED_AGENT_ID = 'aaaaaaaa-7777-4000-8000-000000000004';
    const PARENT_TASK_ID = 'aaaaaaaa-7777-4000-8000-000000000005';

    const singleNodeGraph = (agentName: string): TaskGraphSpec => ({
        workflowName: `Single-node ${agentName}`,
        tasks: [
            {
                tempId: 'only',
                name: `Run ${agentName}`,
                description: `Delegate to ${agentName}`,
                kind: 'Agent',
                configuration: { agentName },
                dependsOn: [],
            },
        ],
    });

    const singleNodeTasksEnvelope = (agentName: string): LoopAgentResponse => ({
        taskComplete: false,
        reasoning: `Emit single-node graph for ${agentName}`,
        nextStep: {
            type: 'Tasks',
            tasks: singleNodeGraph(agentName),
        },
    });

    let submitSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.mocked(LogStatus).mockClear();
        submitSpy = vi.fn().mockResolvedValue({
            Success: true,
            ParentTaskID: PARENT_TASK_ID,
        });
        vi.mocked(GetTaskGraphSubmitter).mockReturnValue({
            Submit: submitSpy,
        } as unknown as TaskGraphSubmitter);
    });

    afterEach(() => {
        vi.mocked(GetTaskGraphSubmitter).mockReset();
        vi.restoreAllMocks();
    });

    it('unfolds a single-node graph naming an unrelated root agent and submits durably without a Retry', async () => {
        harness.agent = makeAgentRow({
            Name: 'Sage',
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const unrelatedRoot = {
            ...makeAgentRow({ ID: UNRELATED_AGENT_ID, Name: 'Marketing Agent' }),
            ParentID: null,
            Status: 'Active',
        };
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [harness.agent, unrelatedRoot],
            AgentRelationships: [],
            GetSubAgents: () => [],
        });

        const { agent, runner } = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('Marketing Agent')),
            () => llmEnvelope(successEnvelope('should not reach second prompt turn')),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(submitSpy.mock.calls[0][0].Spec.workflowName).toBe('Single-node Marketing Agent');
        expect(runner.Calls).toHaveLength(1);
        expect((agent as unknown as { _generalValidationRetryCount: number })._generalValidationRetryCount).toBe(0);
        const taskGraphSteps = harness.steps.filter((s) => s.StepType === 'TaskGraph');
        expect(taskGraphSteps).toHaveLength(1);
        expect(JSON.parse(taskGraphSteps[0].InputData ?? '{}')).toMatchObject({ folded: false });
        const statusLogs = vi.mocked(LogStatus).mock.calls.map((c) => String(c[0]));
        expect(statusLogs.some((m) => m.includes('target is not a sub-agent of Sage; submitting durably'))).toBe(true);
    });

    it('falls through to "not found or not active" Retry when a single-node graph names an unknown agent', async () => {
        harness.agent = makeAgentRow({
            Name: 'Sage',
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [harness.agent],
            AgentRelationships: [],
            GetSubAgents: () => [],
        });

        const { agent, runner } = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('NonExistent Specialist')),
            () => llmEnvelope(successEnvelope('Recovered after retry')),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runner.Calls).toHaveLength(2);
        expect((agent as unknown as { _generalValidationRetryCount: number })._generalValidationRetryCount).toBe(1);
        const secondCallText = JSON.stringify(runner.Calls[1].conversationMessages);
        expect(secondCallText).toContain("Sub-agent 'NonExistent Specialist' not found or not active");
    });

    it('falls through to "not found or not active" Retry when a single-node graph uses a different case for an Active root agent', async () => {
        harness.agent = makeAgentRow({
            Name: 'Sage',
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const activeRootAgent = {
            ...makeAgentRow({ ID: UNRELATED_AGENT_ID, Name: 'Marketing Agent' }),
            ParentID: null,
            Status: 'Active',
        };
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [harness.agent, activeRootAgent],
            AgentRelationships: [],
            GetSubAgents: () => [],
        });

        const { agent, runner } = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('marketing agent')),
            () => llmEnvelope(successEnvelope('Recovered after case-variant retry')),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runner.Calls).toHaveLength(2);
        expect((agent as unknown as { _generalValidationRetryCount: number })._generalValidationRetryCount).toBe(1);
        const secondCallText = JSON.stringify(runner.Calls[1].conversationMessages);
        expect(secondCallText).toContain("Sub-agent 'marketing agent' not found or not active");
    });

    it('falls through to "not found or not active" Retry when a single-node graph names a Disabled agent', async () => {
        harness.agent = makeAgentRow({
            Name: 'Sage',
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const disabledRootAgent = {
            ...makeAgentRow({ ID: UNRELATED_AGENT_ID, Name: 'Marketing Agent' }),
            ParentID: null,
            Status: 'Disabled',
        };
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [harness.agent, disabledRootAgent],
            AgentRelationships: [],
            GetSubAgents: () => [],
        });

        const { agent, runner } = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('Marketing Agent')),
            () => llmEnvelope(successEnvelope('Recovered after disabled-agent retry')),
        ]);

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runner.Calls).toHaveLength(2);
        expect((agent as unknown as { _generalValidationRetryCount: number })._generalValidationRetryCount).toBe(1);
        const secondCallText = JSON.stringify(runner.Calls[1].conversationMessages);
        expect(secondCallText).toContain("Sub-agent 'Marketing Agent' not found or not active");
    });

    it('keeps a single-node graph folded in-run when targeting a ParentID child, relationship target, or skill-granted sub-agent', async () => {
        // 1) ParentID child
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const childRow = {
            ...makeAgentRow({ ID: CHILD_AGENT_ID, Name: 'Child Sub-Agent' }),
            ParentID: AGENT_ID,
            Status: 'Active',
            ExposeAsAction: false,
            PayloadDownstreamPaths: '["*"]',
            PayloadUpstreamPaths: '["*"]',
        };
        const baseEngine1 = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine1,
            Agents: [harness.agent, childRow],
            AgentRelationships: [],
            GetSubAgents: () => [childRow],
        });
        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({
            success: true,
            payload: {},
            agentRun: { ID: 'aaaaaaaa-6666-4000-8000-000000000011', Status: 'Completed' } as unknown as MJAIAgentRunStepEntityExtended['AgentRun'],
        } as unknown as Awaited<ReturnType<AgentRunner['RunAgent']>>);

        const childRun = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('Child Sub-Agent')),
            () => llmEnvelope(successEnvelope()),
        ]);
        const childResult = await childRun.agent.Execute(makeParams());
        expect(childResult.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runAgentSpy).toHaveBeenCalledTimes(1);
        expect(harness.steps.find((s) => s.StepType === 'TaskGraph')?.StepName).toContain('Task Graph (folded)');

        // 2) Relationship target
        harness = new LoopHarness();
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const relatedRow = {
            ...makeAgentRow({ ID: RELATED_AGENT_ID, Name: 'Related Sub-Agent' }),
            ParentID: null,
            Status: 'Active',
            ExposeAsAction: false,
        };
        const relationshipRow = {
            ID: 'aaaaaaaa-7777-4000-8000-000000000099',
            AgentID: AGENT_ID,
            SubAgentID: RELATED_AGENT_ID,
            Status: 'Active',
            SubAgentOutputMapping: null,
            SubAgentInputMapping: null,
            SubAgentContextPaths: null,
        };
        const baseEngine2 = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine2,
            Agents: [harness.agent, relatedRow],
            AgentRelationships: [relationshipRow],
            GetSubAgents: () => [relatedRow],
        });
        runAgentSpy.mockClear();

        const relatedRun = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('Related Sub-Agent')),
            () => llmEnvelope(successEnvelope()),
        ]);
        const relatedResult = await relatedRun.agent.Execute(makeParams());
        expect(relatedResult.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runAgentSpy).toHaveBeenCalledTimes(1);
        expect(harness.steps.find((s) => s.StepType === 'TaskGraph')?.StepName).toContain('Task Graph (folded)');

        // 3) Skill-granted / runtime subAgentChanges sub-agent
        harness = new LoopHarness();
        harness.agent = makeAgentRow({
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });
        const skillGrantedRow = {
            ...makeAgentRow({ ID: SKILL_GRANTED_AGENT_ID, Name: 'Skill Granted Agent' }),
            ParentID: null,
            Status: 'Active',
            ExposeAsAction: false,
            PayloadDownstreamPaths: '["*"]',
            PayloadUpstreamPaths: '["*"]',
        };
        const baseEngine3 = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine3,
            Agents: [harness.agent, skillGrantedRow],
            AgentRelationships: [],
            GetSubAgents: () => [],
        });
        runAgentSpy.mockClear();

        const skillRun = makeAgent([
            () => llmEnvelope(singleNodeTasksEnvelope('Skill Granted Agent')),
            () => llmEnvelope(successEnvelope()),
        ]);
        const skillResult = await skillRun.agent.Execute(
            makeParams({
                subAgentChanges: [{ scope: 'root', mode: 'add', subAgentIds: [SKILL_GRANTED_AGENT_ID] }],
            }),
        );
        expect(skillResult.success).toBe(true);
        expect(submitSpy).not.toHaveBeenCalled();
        expect(runAgentSpy).toHaveBeenCalledTimes(1);
        expect(harness.steps.find((s) => s.StepType === 'TaskGraph')?.StepName).toContain('Task Graph (folded)');
    });
});

describe('BaseAgent.Execute — agent.AgentTypePromptParams task graph gate & folded peer-agent resolution', () => {
    const PEER_QB_ID = 'aaaaaaaa-5555-4000-8000-000000000001';

    it('propagates agent.AgentTypePromptParams.enableTaskGraphs into DetermineNextStep and resolves folded 1-node peer agents', async () => {
        harness.agent = makeAgentRow({
            Name: 'Sage',
            AgentTypePromptParams: JSON.stringify({ enableTaskGraphs: true }),
        });

        const peerQueryBuilder = makeAgentRow({
            ID: PEER_QB_ID,
            Name: 'Query Builder',
            Status: 'Active',
        });

        // Expose the peer agent in AIEngine.Instance.Agents (not as a ParentID child or AgentRelationship of Sage)
        const baseEngine = harness.engineInstance;
        vi.spyOn(harness, 'engineInstance', 'get').mockReturnValue({
            ...baseEngine,
            Agents: [harness.agent, peerQueryBuilder],
        });

        const singleTaskEnvelope = {
            taskComplete: false,
            message: "I'll have Query Builder handle this.",
            nextStep: {
                type: 'Tasks',
                tasks: {
                    workflowName: 'Order Revenue Breakdown',
                    reasoning: 'Single-agent SQL query delegation',
                    tasks: [
                        {
                            tempId: 'task1',
                            name: 'Build Order Revenue Query',
                            description: 'Build a parameterized SQL query for order revenue by status',
                            kind: 'Agent',
                            configuration: {
                                agentName: 'Query Builder',
                            },
                            dependsOn: [],
                            inputPayload: {},
                        },
                    ],
                },
            },
        } as unknown as LoopAgentResponse;

        const { agent, internals } = makeAgent([
            () => llmEnvelope(singleTaskEnvelope),
            () => llmEnvelope(successEnvelope({ message: 'Here is your query from Query Builder.' })),
        ]);

        // Verify resolveSubAgentByName only resolves peer agents when allowAnyActiveAgent=true (folded task graph)
        const internalResolver = agent as unknown as {
            resolveSubAgentByName: (
                p: ExecuteAgentParams,
                name: string,
                allowAnyActiveAgent?: boolean
            ) => { subAgentEntity: { ID: string; Name: string } } | undefined;
        };
        const execParams = makeParams();
        expect(internalResolver.resolveSubAgentByName(execParams, 'Query Builder', false)).toBeUndefined();
        expect(internalResolver.resolveSubAgentByName(execParams, 'Query Builder', true)?.subAgentEntity.ID).toBe(PEER_QB_ID);

        // Stub processSubAgentStep to verify validateSubAgentNextStep approved the folded peer agent
        const seenDecisions: BaseAgentNextStep[] = [];
        internals.processSubAgentStep = async function (this: unknown, _p?: ExecuteAgentParams, decision?: BaseAgentNextStep) {
            if (decision) {
                seenDecisions.push(decision);
            }
            return {
                step: 'Success',
                terminate: false,
                newPayload: { sql: 'SELECT 1' },
                previousPayload: {},
            } as BaseAgentNextStep;
        } as unknown as () => Promise<BaseAgentNextStep>;

        const result = await agent.Execute(execParams);

        expect(result.success).toBe(true);
        expect(seenDecisions).toHaveLength(1);
        expect(seenDecisions[0].step).toBe('Sub-Agent');
        expect(seenDecisions[0].subAgent?.name).toBe('Query Builder');
        expect(seenDecisions[0].taskGraph?.folded).toBe(true);

        // Pre-completed folded TaskGraph step persists in a single INSERT (saveCount === 1)
        const foldedStep = harness.steps.find((s) => s.StepType === 'TaskGraph');
        expect(foldedStep?.saveCount).toBe(1);
    });
});


describe('BaseAgent.Execute — agent-local tools: write, a failing edit, a successful edit', () => {
    type DocPayload = { doc?: string };
    type ToolBlock = { type: string; toolCallId?: string; isError?: boolean; content?: string };

    /** `write_doc` / `edit_doc`, the shape of a write/edit agent: state lives in the payload. */
    const docTools: AgentToolDefinition<DocPayload>[] = [
        {
            Name: 'write_doc',
            Description: 'Call this to write the whole document.',
            InputSchema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
            Execute: async (args) => ({ Content: 'Document written.', IsError: false, PayloadChange: { newElements: { doc: String(args.content) } } })
        },
        {
            Name: 'edit_doc',
            Description: 'Call this to replace one exact passage of the document.',
            InputSchema: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['old_string', 'new_string'] },
            Execute: async (args, context) => {
                const doc = context.CurrentPayload.doc ?? '';
                const oldString = String(args.old_string);
                if (!doc.includes(oldString)) {
                    return { Content: `old_string not found: '${oldString}'`, IsError: true };
                }
                return { Content: 'Edit applied.', IsError: false, PayloadChange: { updateElements: { doc: doc.replace(oldString, () => String(args.new_string)) } } };
            }
        }
    ];

    class DocAgent extends HarnessAgent {
        protected override GetAgentTools(): AgentToolDefinition[] {
            return docTools as AgentToolDefinition[];
        }
    }

    /** A native turn calling one of the agent's tools, results going back natively. */
    function llmToolCall(id: string, name: string, args: Record<string, unknown>): AIPromptRunResult {
        const chatResult = {
            success: true,
            data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: [{ id, name, arguments: args }] } }] },
        } as unknown as AIPromptRunResult['chatResult'];
        RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'Native', controlFlow: 'envelope', toolResults: true });
        return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult };
    }

    function makeDocAgent(script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>) {
        const agent = new DocAgent();
        const runner = new ScriptedPromptRunner(script);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        return { agent, runner };
    }

    /** The tool turn answering the assistant turn that made `callId`. */
    function answerTo(messages: AgentChatMessage[], callId: string): ToolBlock[] {
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === callId));
        const next = messages[at + 1];
        expect(next?.role).toBe('tool');
        return next.content as unknown as ToolBlock[];
    }

    it('applies each change in order, returns the failed edit to the model as an error, and logs a Tool step per call', async () => {
        const { agent, runner } = makeDocAgent([
            () => llmToolCall('call_write', 'write_doc', { content: '# Report\nHello world' }),
            () => llmToolCall('call_bad_edit', 'edit_doc', { old_string: 'Goodbye', new_string: 'Hi' }),
            () => llmToolCall('call_edit', 'edit_doc', { old_string: 'Hello', new_string: 'Hi' }),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect((result.payload as DocPayload).doc).toBe('# Report\nHi world');

        const toolSteps = harness.steps.filter((s) => s.StepType === 'Tool');
        expect(toolSteps.map((s) => [s.StepName, s.Success])).toEqual([
            ['Agent Tool: write_doc', true],
            ['Agent Tool: edit_doc', false],
            ['Agent Tool: edit_doc', true],
        ]);

        const messages = params.conversationMessages as AgentChatMessage[];
        expect(answerTo(messages, 'call_write')).toEqual([expect.objectContaining({ toolCallId: 'call_write', isError: false, content: 'Document written.' })]);
        expect(answerTo(messages, 'call_bad_edit')).toEqual([expect.objectContaining({ toolCallId: 'call_bad_edit', isError: true, content: "old_string not found: 'Goodbye'" })]);
        expect(answerTo(messages, 'call_edit')).toEqual([expect.objectContaining({ toolCallId: 'call_edit', isError: false })]);
        // No retry or recap message rides along with the results.
        expect(messages.some((m) => typeof m.content === 'string' && m.content.includes('Retrying due to'))).toBe(false);

        // The turn after the failed edit saw the document exactly as the write left it.
        expect(injectedPayload(runner.Calls[2])?.doc).toBe('# Report\nHello world');
    });

    it('rejects a change outside PayloadSelfWritePaths and tells the model, leaving the payload untouched', async () => {
        harness.agent = makeAgentRow({ PayloadSelfWritePaths: JSON.stringify(['notes']) });
        const { agent } = makeDocAgent([
            () => llmToolCall('call_write', 'write_doc', { content: 'Hello' }),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect((result.payload as DocPayload | undefined)?.doc).toBeUndefined();
        const answer = answerTo(params.conversationMessages as AgentChatMessage[], 'call_write');
        expect(answer[0].isError).toBe(true);
        expect(answer[0].content).toContain('may not write');
        expect(harness.steps.find((s) => s.StepType === 'Tool')?.Success).toBe(false);
    });

    it('reports a tool that throws as an error result instead of failing the run', async () => {
        const throwing: AgentToolDefinition = {
            Name: 'explode', Description: 'Call this to fail.', InputSchema: { type: 'object', properties: {} },
            Execute: async () => { throw new Error('disk full'); }
        };
        class ThrowingAgent extends HarnessAgent {
            protected override GetAgentTools(): AgentToolDefinition[] {
                return [throwing];
            }
        }
        const agent = new ThrowingAgent();
        (agent as unknown as AgentInternals)._promptRunner = new ScriptedPromptRunner([
            () => llmToolCall('call_x', 'explode', {}),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(answerTo(params.conversationMessages as AgentChatMessage[], 'call_x')).toEqual([
            expect.objectContaining({ isError: true, content: 'The tool failed: disk full' })
        ]);
    });

    /** An implicit-control-flow turn with several calls, results going back natively. */
    function llmImplicitCalls(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>): AIPromptRunResult {
        const chatResult = {
            success: true,
            data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: calls } }] },
        } as unknown as AIPromptRunResult['chatResult'];
        RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'NativeImplicit', controlFlow: 'implicit', toolResults: true });
        return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult, promptRun: { ToolCallingMode: 'NativeImplicit' } as unknown as MJAIPromptRunEntity };
    }

    it('with relaxed turn shapes, a failed write declines the complete_task that came after it', async () => {
        harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { RelaxedTurnShapes: true } }) });
        const { agent, runner } = makeDocAgent([
            () => llmImplicitCalls([
                { id: 'call_bad_edit', name: 'edit_doc', arguments: { old_string: 'Goodbye', new_string: 'Hi' } },
                { id: 'call_done', name: 'complete_task', arguments: { message: 'Edited.' } }
            ]),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        const answers = answerTo(params.conversationMessages as AgentChatMessage[], 'call_done');
        expect(answers.map((b) => [b.toolCallId, b.isError])).toEqual([['call_bad_edit', true], ['call_done', true]]);
        expect(answers[1].content).toMatch(/A write on this turn failed/);
        expect(params.conversationMessages.some((m) => typeof m.content === 'string' && m.content.includes('Task complete'))).toBe(false);
    });

    it('with relaxed turn shapes, a write that succeeds lets the complete_task after it end the run', async () => {
        harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { RelaxedTurnShapes: true } }) });
        const { agent, runner } = makeDocAgent([
            () => llmImplicitCalls([
                { id: 'call_write', name: 'write_doc', arguments: { content: 'Hello' } },
                { id: 'call_done', name: 'complete_task', arguments: { message: 'Written.' } }
            ]),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(1);
        expect((result.payload as DocPayload).doc).toBe('Hello');
    });

    describe('the agent-tool circuit breaker', () => {
        /** `edit_doc` that always fails and counts how often it really ran. */
        function failingEdit(usesCircuitBreaker?: boolean): { tool: AgentToolDefinition; runs: () => number } {
            let count = 0;
            const tool: AgentToolDefinition = {
                Name: 'edit_doc', Description: 'Call this to replace one passage.', InputSchema: { type: 'object', properties: {} },
                Execute: async (args) => {
                    count++;
                    return { Content: `old_string not found: '${String(args.old_string)}'`, IsError: true };
                },
                UsesCircuitBreaker: usesCircuitBreaker
            };
            return { tool, runs: () => count };
        }

        function agentWith(tool: AgentToolDefinition, calls: Array<Record<string, unknown>>): { agent: HarnessAgent } {
            class BreakerAgent extends HarnessAgent {
                protected override GetAgentTools(): AgentToolDefinition[] {
                    return [tool];
                }
            }
            const agent = new BreakerAgent();
            (agent as unknown as AgentInternals)._promptRunner = new ScriptedPromptRunner([
                ...calls.map((args, i) => () => llmToolCall(`call_${i}`, 'edit_doc', args)),
                () => llmEnvelope(successEnvelope()),
            ]);
            return { agent };
        }

        it('refuses a third call with arguments that already failed twice, without running the tool', async () => {
            const edit = failingEdit();
            const same = { old_string: 'Goodbye', new_string: 'Hi' };
            const { agent } = agentWith(edit.tool, [same, same, same]);
            const params = makeParams();

            await agent.Execute(params);

            expect(edit.runs()).toBe(2);
            const third = answerTo(params.conversationMessages as AgentChatMessage[], 'call_2');
            expect(third[0].isError).toBe(true);
            expect(third[0].content).toContain('already failed 2 times with these exact arguments');
            expect(harness.steps.filter((s) => s.StepType === 'Tool').map((s) => s.Success)).toEqual([false, false, false]);
        });

        it('disables the tool for the run after five consecutive failures with different arguments', async () => {
            const edit = failingEdit();
            const calls = [1, 2, 3, 4, 5, 6].map((n) => ({ old_string: `miss ${n}`, new_string: 'x' }));
            const { agent } = agentWith(edit.tool, calls);
            const params = makeParams();

            await agent.Execute(params);

            expect(edit.runs()).toBe(5);
            expect(answerTo(params.conversationMessages as AgentChatMessage[], 'call_5')[0].content).toContain('disabled for this run after 5 consecutive failures');
        });

        it('starts over after a success', async () => {
            let count = 0;
            const tool: AgentToolDefinition = {
                Name: 'edit_doc', Description: 'Call this to replace one passage.', InputSchema: { type: 'object', properties: {} },
                Execute: async (args) => {
                    count++;
                    return args.old_string === 'ok'
                        ? { Content: 'Edit applied.', IsError: false }
                        : { Content: 'old_string not found', IsError: true };
                }
            };
            const bad = { old_string: 'Goodbye', new_string: 'Hi' };
            const { agent } = agentWith(tool, [bad, bad, { old_string: 'ok', new_string: 'Hi' }, bad]);

            await agent.Execute(makeParams());

            expect(count).toBe(4);
        });

        it('leaves a tool alone when it opts out with UsesCircuitBreaker: false', async () => {
            const edit = failingEdit(false);
            const same = { old_string: 'Goodbye', new_string: 'Hi' };
            const { agent } = agentWith(edit.tool, [same, same, same]);

            await agent.Execute(makeParams());

            expect(edit.runs()).toBe(3);
        });
    });
});

describe('BaseAgent.Execute — native-only control plane: framework capabilities as tools', () => {
    type ToolBlock = { type: string; toolCallId?: string; isError?: boolean; content?: string };

    function llmToolCall(id: string, name: string, args: Record<string, unknown>): AIPromptRunResult {
        const chatResult = {
            success: true,
            data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: [{ id, name, arguments: args }] } }] },
        } as unknown as AIPromptRunResult['chatResult'];
        RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'NativeImplicit', controlFlow: 'implicit', toolResults: true });
        return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult, promptRun: { ToolCallingMode: 'NativeImplicit' } as unknown as MJAIPromptRunEntity };
    }

    it('declares scratchpad_write, asks for the tools-only prompt, and applies a scratchpad write made on a tool-call turn', async () => {
        harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { NativeOnly: true } }) });
        const { agent, runner } = makeAgent([
            () => llmToolCall('call_pad', 'scratchpad_write', { notes: 'Sales DB starts in 2019.' }),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls[0].tools?.map((t) => t.name)).toContain('scratchpad_write');
        expect(runner.Calls[0].data?._NATIVE_ONLY_REQUESTED).toBe(true);
        const scratchpad = (agent as unknown as { _scratchpadManager: { GetNotes(): string } })._scratchpadManager;
        expect(scratchpad.GetNotes()).toBe('Sales DB starts in 2019.');
        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_pad'));
        expect(messages[at + 1].role).toBe('tool');
        expect(messages[at + 1].content as unknown as ToolBlock[]).toEqual([expect.objectContaining({ toolCallId: 'call_pad', isError: false })]);
        expect(harness.steps.some((s) => s.StepType === 'Tool' && s.StepName === 'Agent Tool: scratchpad_write')).toBe(true);
    });

    it('runs a memory_write made on a tool-call turn through the memory write path, and answers the call with its outcome', async () => {
        harness.agent = makeAgentRow({ AllowMemoryWrite: true, TypeConfiguration: JSON.stringify({ NativeControl: { NativeOnly: true } }) });
        const { agent, runner } = makeAgent([
            () => llmToolCall('call_mem', 'memory_write', { note: 'The user reports revenue in EUR.', type: 'Preference', scopeHint: 'user' }),
            () => llmEnvelope(successEnvelope()),
        ]);
        const writes: Array<{ note: string; type: string; scopeHint?: string }> = [];
        (agent as unknown as { _memoryWriteManager: { Clear: () => void; ExecuteWrite: (w: { note: string; type: string; scopeHint?: string }) => Promise<{ disposition: string }> } })
            ._memoryWriteManager = { Clear: () => undefined, ExecuteWrite: async (w) => { writes.push(w); return { disposition: 'created' }; } };
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls[0].tools?.map((t) => t.name)).toContain('memory_write');
        expect(writes).toEqual([{ note: 'The user reports revenue in EUR.', type: 'Preference', scopeHint: 'user' }]);
        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_mem'));
        expect(messages[at + 1].content as unknown as ToolBlock[]).toEqual([expect.objectContaining({ toolCallId: 'call_mem', isError: false, content: 'created' })]);
        expect(harness.steps.some((s) => s.StepType === 'Tool' && s.StepName === 'Agent Tool: memory_write' && s.Success === true)).toBe(true);
    });

    it('declares no memory_write for a native-only agent that may not write memory', async () => {
        harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { NativeOnly: true } }) });
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);

        await agent.Execute(makeParams());

        expect(runner.Calls[0].tools?.map((t) => t.name) ?? []).not.toContain('memory_write');
    });

    it('declares scratchpad_write and loop control tools even without NativeOnly, while honoring includeScratchpadDocs: false', async () => {
        const { agent, runner } = makeAgent([() => llmEnvelope(successEnvelope())]);

        await agent.Execute(makeParams());

        expect(runner.Calls[0].tools?.map((t) => t.name) ?? []).toContain('scratchpad_write');
        expect(runner.Calls[0].tools?.map((t) => t.name) ?? []).toContain('run_foreach');
        expect(runner.Calls[0].data?._NATIVE_ONLY_REQUESTED).toBeUndefined();

        const noPadParams: ExecuteAgentParams = {
            ...makeParams(),
            TrustReservedRunData: true,
            data: { __agentTypePromptParams: { includeScratchpadDocs: false } },
        };
        const { agent: noPadAgent, runner: noPadRunner } = makeAgent([() => llmEnvelope(successEnvelope())]);
        await noPadAgent.Execute(noPadParams);
        expect(noPadRunner.Calls[0].tools?.map((t) => t.name) ?? []).not.toContain('scratchpad_write');
    });
});

describe('BaseAgent.Execute — one native turn that acts and then asks or completes', () => {
    type ToolBlock = { type: string; toolCallId?: string; isError?: boolean; content?: string };
    const okAction = () => { harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null }); };

    /** An implicit-control-flow turn with several native calls. */
    function llmCalls(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>): AIPromptRunResult {
        const chatResult = {
            success: true,
            data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: calls } }] },
        } as unknown as AIPromptRunResult['chatResult'];
        RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'NativeImplicit', controlFlow: 'implicit', toolResults: true });
        return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult, promptRun: { ToolCallingMode: 'NativeImplicit' } as unknown as MJAIPromptRunEntity };
    }
    const actionCall = { id: 'call_act', name: SanitizeToolName(ACTION_NAME), arguments: { foo: 'bar' } };
    const relaxed = () => { harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { RelaxedTurnShapes: true } }) }); };

    it('by default runs nothing and asks again, answering every call with the reason', async () => {
        okAction();
        const { agent, runner } = makeAgent([
            () => llmCalls([actionCall, { id: 'call_ask', name: 'ask_user', arguments: { message: 'Which region?' } }]),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(harness.runActionCalls).toHaveLength(0);
        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_ask'));
        const answers = messages[at + 1].content as unknown as ToolBlock[];
        expect(answers.map((b) => [b.toolCallId, b.isError])).toEqual([['call_act', true], ['call_ask', true]]);
        expect(answers[1].content).toMatch(/ask_user must be the only call/);
    });

    it('with relaxed turn shapes, runs the Action and answers ask_user as not run', async () => {
        relaxed();
        okAction();
        const { agent, runner } = makeAgent([
            () => llmCalls([actionCall, { id: 'call_ask', name: 'ask_user', arguments: { message: 'Which region?' } }]),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(harness.runActionCalls).toHaveLength(1);
        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_ask'));
        const answers = messages[at + 1].content as unknown as ToolBlock[];
        expect(answers.find((b) => b.toolCallId === 'call_act')?.isError).toBe(false);
        expect(answers.find((b) => b.toolCallId === 'call_ask')?.content).toMatch(/read their results/);
    });

    it('with relaxed turn shapes, runs the Action and answers complete_task as not run, so the model completes after reading the result', async () => {
        relaxed();
        okAction();
        const { agent, runner } = makeAgent([
            () => llmCalls([actionCall, { id: 'call_done', name: 'complete_task', arguments: { message: 'Done' } }]),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        expect(harness.runActionCalls).toHaveLength(1);
        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_done'));
        const answers = messages[at + 1].content as unknown as ToolBlock[];
        expect(answers.find((b) => b.toolCallId === 'call_act')?.isError).toBe(false);
        expect(answers.find((b) => b.toolCallId === 'call_done')).toEqual(expect.objectContaining({ isError: true }));
        expect(messages[at + 2]?.role).not.toBe('tool');
        expect(answers.find((b) => b.toolCallId === 'call_done')?.content).toMatch(/read their results/);
        // Both answers sit directly behind the call turn, before anything else.
        expect(messages[at + 1].role).toBe('tool');
    });
});

describe('BaseAgent.Execute — a failed native action carries its guidance in its own error result', () => {
    type ToolBlock = { type: string; toolCallId?: string; isError?: boolean; content?: string };

    it('puts the failure guidance inside the is_error tool result and sends no separate guidance message', async () => {
        harness.runAction = () => ({ Success: false, Message: 'boom — downstream system unavailable', Params: [], Result: { ResultCode: 'FAILED' }, LogEntry: null });
        const { agent } = makeAgent([
            () => llmNativeActionCall('call_1', true),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        await agent.Execute(params);

        const messages = params.conversationMessages as AgentChatMessage[];
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === 'call_1'));
        const result = (messages[at + 1].content as unknown as ToolBlock[]).find((b) => b.toolCallId === 'call_1');
        expect(result?.isError).toBe(true);
        expect(result?.content).toContain('boom — downstream system unavailable');
        expect(result?.content).toContain(`Action '${ACTION_NAME}'`);
        expect(messages.some((m) => typeof m.content === 'string' && m.content.includes('Action Execution Failure Guidance'))).toBe(false);
    });

    it('keeps the separate guidance message when results go back as markdown', async () => {
        harness.runAction = () => ({ Success: false, Message: 'boom', Params: [], Result: { ResultCode: 'FAILED' }, LogEntry: null });
        const { agent } = makeAgent([
            () => llmNativeActionCall('call_1', false),
            () => llmEnvelope(successEnvelope()),
        ]);
        const params = makeParams();

        await agent.Execute(params);

        expect(params.conversationMessages.some((m) => typeof m.content === 'string' && m.content.includes('Action Execution Failure Guidance'))).toBe(true);
    });
});

describe('BaseAgent.Execute — replayed reasoning behind an unchanged history', () => {
    type Selection = AIPromptRunResult['modelSelectionInfo'];
    /** Stands in for a run served by a driver whose replayed reasoning is bound to the history before it. */
    class BoundReasoningAgent extends HarnessAgent {
        protected override ResolveAppendOnlyState(): boolean {
            return (this as unknown as { _nativeToolBindings?: unknown })._nativeToolBindings !== undefined;
        }
    }

    function thinkingCall(id: string): AIPromptRunResult {
        const result = llmNativeActionCall(id, true);
        const message = (result.chatResult as unknown as { data: { choices: Array<{ message: Record<string, unknown> }> } }).data.choices[0].message;
        message.reasoning = [{ provider: 'anthropic', kind: 'thinking', text: `Think ${id}.`, signature: `sig-${id}` }];
        return { ...result, modelSelectionInfo: { ModelSelected: { ID: 'm' }, vendorSelected: { ID: 'v' } } as unknown as Selection };
    }

    it('keeps every earlier message of each request, so a replayed thinking block is sent after exactly the history it was made with', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new BoundReasoningAgent();
        const runner = new ScriptedPromptRunner([() => thinkingCall('c1'), () => thinkingCall('c2'), () => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        await agent.Execute(makeParams());

        expect(runner.Calls).toHaveLength(3);
        for (let i = 1; i < runner.Calls.length; i++) {
            const before = runner.Calls[i - 1].conversationMessages ?? [];
            const after = runner.Calls[i].conversationMessages ?? [];
            // Request i extends request i-1: nothing it sent was removed or rewritten.
            expect(after.slice(0, before.length)).toEqual(before);
        }
        const last = runner.Calls[2].conversationMessages as AgentChatMessage[];
        const replayed = last.findIndex((m) => m.toolCalls?.some((c) => c.id === 'c2'));
        expect(last[replayed].reasoning?.[0]).toMatchObject({ signature: 'sig-c2' });
    });
});

describe('BaseAgent.Execute — replayed reasoning after an earlier message is rewritten', () => {
    type Selection = AIPromptRunResult['modelSelectionInfo'];
    /** A run on a prefix-bound driver whose first tool result is stubbed before the third request, as expiry would. */
    class RewritingAgent extends HarnessAgent {
        protected override ResolveAppendOnlyState(): boolean {
            return true;
        }
        protected override DriverRequiresStableReasoningPrefix(): boolean {
            return true;
        }
        /** The window is "full": expiry runs every step, as it would once the compaction trigger is reached. */
        protected override isMidLoopCompactionThresholdReached(): boolean {
            return true;
        }
        protected override async pruneAndCompactExpiredMessages(params: ExecuteAgentParams): Promise<void> {
            const firstResults = params.conversationMessages.findIndex((m) => m.role === 'tool');
            // Before the third request: both call turns are answered.
            if (params.conversationMessages.filter((m) => m.role === 'tool').length === 2) {
                params.conversationMessages[firstResults] = { ...params.conversationMessages[firstResults], content: [{ type: 'tool_result', toolCallId: 'c1', toolName: 'x', content: '[result expired]' }] } as ChatMessage;
            }
        }
    }

    function thinkingCall(id: string): AIPromptRunResult {
        const result = llmNativeActionCall(id, true);
        const message = (result.chatResult as unknown as { data: { choices: Array<{ message: Record<string, unknown> }> } }).data.choices[0].message;
        message.reasoning = [{ provider: 'anthropic', kind: 'thinking', text: `Think ${id}.`, signature: `sig-${id}` }];
        return { ...result, modelSelectionInfo: { ModelSelected: { ID: 'm' }, vendorSelected: { ID: 'v' } } as unknown as Selection };
    }

    it('keeps the reasoning made before the change and drops the reasoning after it, in the request and the history', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new RewritingAgent();
        const runner = new ScriptedPromptRunner([() => thinkingCall('c1'), () => thinkingCall('c2'), () => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        const params = makeParams();

        await agent.Execute(params);

        expect(runner.Calls).toHaveLength(3);
        const third = runner.Calls[2].conversationMessages as AgentChatMessage[];
        const turnOf = (messages: AgentChatMessage[], id: string) => messages.find((m) => m.toolCalls?.some((c) => c.id === id));
        expect(turnOf(third, 'c1')?.reasoning?.[0]).toMatchObject({ signature: 'sig-c1' });
        expect(turnOf(third, 'c2')).not.toHaveProperty('reasoning');
        expect(turnOf(params.conversationMessages as AgentChatMessage[], 'c2')).not.toHaveProperty('reasoning');
        // The second request, sent before the rewrite, still carried the turn-1 reasoning unchanged.
        expect(turnOf(runner.Calls[1].conversationMessages as AgentChatMessage[], 'c1')?.reasoning?.[0]).toMatchObject({ signature: 'sig-c1' });
    });
});

describe('BaseAgent.Execute — the system prompt or tools change mid-run', () => {
    type Selection = AIPromptRunResult['modelSelectionInfo'];
    class BoundAgent extends HarnessAgent {
        protected override ResolveAppendOnlyState(): boolean {
            return true;
        }
        protected override DriverRequiresStableReasoningPrefix(): boolean {
            return true;
        }
    }

    /** A thinking tool-call turn whose request the runner fingerprinted as `prefix`. */
    function thinkingCall(id: string, prefix: string): AIPromptRunResult {
        const result = llmNativeActionCall(id, true);
        const message = (result.chatResult as unknown as { data: { choices: Array<{ message: Record<string, unknown> }> } }).data.choices[0].message;
        message.reasoning = [{ provider: 'anthropic', kind: 'thinking', text: `Think ${id}.`, signature: `sig-${id}` }];
        RecordSentPrefixFingerprint(result.chatResult as unknown as ChatResult, prefix);
        return { ...result, modelSelectionInfo: { ModelSelected: { ID: 'm' }, vendorSelected: { ID: 'v' } } as unknown as Selection };
    }

    it('hands each request the previous fingerprint, and drops the history\'s reasoning once it changes', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new BoundAgent();
        // Request 2's prefix differs from request 1's — a skill activated and added a tool.
        const runner = new ScriptedPromptRunner([() => thinkingCall('c1', 'prefix-A'), () => thinkingCall('c2', 'prefix-B'), () => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        const params = makeParams();

        await agent.Execute(params);

        expect(runner.Calls.map((c) => c.ReplayedReasoningPrefix)).toEqual([undefined, 'prefix-A', 'prefix-B']);
        const turnOf = (messages: AgentChatMessage[], id: string) => messages.find((m) => m.toolCalls?.some((c) => c.id === id));
        // c1's thinking was made under prefix A; the runner sent request 2 without it, and the history dropped it.
        expect(turnOf(runner.Calls[2].conversationMessages as AgentChatMessage[], 'c1')).not.toHaveProperty('reasoning');
        // c2's thinking was made under prefix B, which request 3 still has.
        expect(turnOf(runner.Calls[2].conversationMessages as AgentChatMessage[], 'c2')?.reasoning?.[0]).toMatchObject({ signature: 'sig-c2' });
    });

    const turnOf = (messages: AgentChatMessage[] | undefined, id: string) => messages?.find((m) => m.toolCalls?.some((c) => c.id === id));

    it('keeps the previous fingerprint across a failed request, so the request after it is still compared', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new BoundAgent();
        // Request 2 fails before the runner records a fingerprint (failover had nowhere to go); request 3
        // is sent under a new prefix, so its result says prefix B.
        const runner = new ScriptedPromptRunner([
            () => thinkingCall('c1', 'prefix-A'),
            () => llmFailure('Rate limit exceeded — 429'),
            () => thinkingCall('c2', 'prefix-B'),
            () => llmEnvelope(successEnvelope())
        ]);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        const params = makeParams();

        await agent.Execute(params);

        expect(runner.Calls).toHaveLength(4);
        // Request 3 is compared with request 1's prefix, not with nothing.
        expect(runner.Calls.map((c) => c.ReplayedReasoningPrefix)).toEqual([undefined, 'prefix-A', 'prefix-A', 'prefix-B']);
        // Request 3 came back under prefix B, so the history drops c1's thinking, made under prefix A.
        expect(turnOf(runner.Calls[3].conversationMessages as AgentChatMessage[], 'c1')).not.toHaveProperty('reasoning');
        expect(turnOf(params.conversationMessages as AgentChatMessage[], 'c1')).not.toHaveProperty('reasoning');
    });

    it('keeps the history\'s reasoning while the prefix is unchanged', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new BoundAgent();
        const runner = new ScriptedPromptRunner([() => thinkingCall('c1', 'prefix-A'), () => thinkingCall('c2', 'prefix-A'), () => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        const params = makeParams();

        await agent.Execute(params);

        expect(runner.Calls.map((c) => c.ReplayedReasoningPrefix)).toEqual([undefined, 'prefix-A', 'prefix-A']);
        expect(turnOf(runner.Calls[2].conversationMessages as AgentChatMessage[], 'c1')?.reasoning?.[0]).toMatchObject({ signature: 'sig-c1' });
        expect(turnOf(params.conversationMessages as AgentChatMessage[], 'c1')?.reasoning?.[0]).toMatchObject({ signature: 'sig-c1' });
    });

    it('starts each run without a previous fingerprint', async () => {
        harness.runAction = () => ({ Success: true, Message: 'ok', Params: [], Result: { ResultCode: 'SUCCESS' }, LogEntry: null });
        const agent = new BoundAgent();
        const runner = new ScriptedPromptRunner([
            () => thinkingCall('c1', 'prefix-A'),
            () => llmEnvelope(successEnvelope()),
            () => thinkingCall('c2', 'prefix-B'),
            () => llmEnvelope(successEnvelope())
        ]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        await agent.Execute(makeParams());
        await agent.Execute(makeParams());

        expect(runner.Calls).toHaveLength(4);
        // The second run's first request has no earlier request of its own to be compared with.
        expect(runner.Calls.map((c) => c.ReplayedReasoningPrefix)).toEqual([undefined, 'prefix-A', undefined, 'prefix-B']);
    });
});

describe('BaseAgent — a native complete_task refused by validation', () => {
    class Probe extends HarnessAgent {
        public async Process(step: BaseAgentNextStep, params: ExecuteAgentParams): Promise<BaseAgentNextStep> {
            return (this as unknown as { processNextStep(s: BaseAgentNextStep, p: ExecuteAgentParams, ...rest: unknown[]): Promise<BaseAgentNextStep> })
                .processNextStep(step, params, {}, {}, {}, {});
        }
    }

    it('answers the call with the feedback, as an error, so the model can act on it', async () => {
        const agent = new Probe();
        const internals = agent as unknown as { validateNextStep: (p: unknown, s: BaseAgentNextStep) => Promise<BaseAgentNextStep>; checkExecutionGuardrails: (p: unknown, s: BaseAgentNextStep) => Promise<BaseAgentNextStep> };
        internals.validateNextStep = async (_p, s) => s;
        internals.checkExecutionGuardrails = async (_p, s) => s;
        const params = { agent: { Name: 'Probe' }, conversationMessages: [] } as unknown as ExecuteAgentParams;
        const step: BaseAgentNextStep = {
            step: 'Retry', terminate: false, payloadToolCallId: 'call_done', message: 'The rubric failed: the summary is missing.',
            nativeTurn: { text: '', toolCalls: [{ id: 'call_done', name: 'complete_task', arguments: {} }], sendResultsNatively: true }
        };

        await agent.Process(step, params);

        const answer = (params.conversationMessages[1].content as unknown as Array<{ toolCallId: string; content: string; isError: boolean }>)[0];
        expect(answer).toMatchObject({ toolCallId: 'call_done', isError: true, content: 'The rubric failed: the summary is missing.' });
    });
});

describe('BaseAgent.Execute — a payload change sent with a completion is committed only when a completion is accepted', () => {
    type ToolBlock = { type: string; toolCallId?: string; isError?: boolean; content?: string };

    /** Refuses the first `refusals` completions for an unmet minimum-execution requirement. */
    class MinExecAgent extends HarnessAgent {
        public Refusals = 1;
        protected override async checkMinimumExecutionRequirements(): Promise<string[]> {
            return this.Refusals-- > 0 ? ["Action 'Lookup' requires 1 execution(s) but was executed 0 time(s)"] : [];
        }
    }

    function makeMinExecAgent(script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>): { agent: MinExecAgent; runner: ScriptedPromptRunner } {
        const agent = new MinExecAgent();
        const runner = new ScriptedPromptRunner(script);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        return { agent, runner };
    }

    /** An implicit-control-flow turn of native calls, results going back natively. */
    function llmImplicitCalls(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>): AIPromptRunResult {
        const chatResult = {
            success: true,
            data: { choices: [{ message: { role: 'assistant', content: '', toolCalls: calls } }] },
        } as unknown as AIPromptRunResult['chatResult'];
        RecordToolCallingDecision(chatResult, { useNativeTools: true, mode: 'NativeImplicit', controlFlow: 'implicit', toolResults: true });
        return { success: true, result: { result: null } as unknown as string, rawResult: '', chatResult, promptRun: { ToolCallingMode: 'NativeImplicit' } as unknown as MJAIPromptRunEntity };
    }

    const completeTask = (id: string, change?: Record<string, unknown>) =>
        ({ id, name: 'complete_task', arguments: { message: 'Done.', ...(change ? { payloadChangeRequest: change } : {}) } });

    function answerTo(messages: AgentChatMessage[], callId: string): ToolBlock[] {
        const at = messages.findIndex((m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.id === callId));
        const next = messages[at + 1];
        expect(next?.role).toBe('tool');
        return next.content as unknown as ToolBlock[];
    }

    it('native: a refused complete_task holds its change — the next request sees it, the accepted completion commits it — and says so', async () => {
        const { agent, runner } = makeMinExecAgent([
            () => llmImplicitCalls([completeTask('call_done', { newElements: { verdict: 'approved' } })]),
            () => llmImplicitCalls([completeTask('call_done_2')]),
        ]);
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: 'draft', verdict: 'approved' });
        expect(result.payload).toEqual({ summary: 'draft', verdict: 'approved' });
        const [answer] = answerTo(params.conversationMessages as AgentChatMessage[], 'call_done');
        expect(answer.isError).toBe(true);
        expect(answer.content).toMatch(/Minimum execution requirements not met/);
        expect(answer.content).toMatch(/complete_task call was not applied yet: it is held/);
        expect(answer.content).toMatch(/send only the corrections/);
    });

    it('envelope: a refused completion holds its change, the next completion builds on it, and the Retry says to send only corrections', async () => {
        const { agent, runner } = makeMinExecAgent([
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { verdict: 'approved' } } })),
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { reviewer: 'Ana' } } })),
        ]);
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: 'draft', verdict: 'approved' });
        expect(result.payload).toEqual({ summary: 'draft', verdict: 'approved', reviewer: 'Ana' });
        const retry = params.conversationMessages.find((m) => typeof m.content === 'string' && m.content.startsWith('Retrying due to:'));
        expect(retry?.content).toMatch(/Minimum execution requirements not met/);
        expect(retry?.content).toMatch(/completion was not applied yet: it is held/);
    });

    it('validates the draft against FinalPayloadValidation, and a correction-only completion then passes', async () => {
        harness.agent = makeAgentRow({ FinalPayloadValidation: JSON.stringify({ 'summary:string': 'x', 'title:string': 'x', 'count:number': 1 }) });
        const { agent, runner } = makeAgent([
            // Adds the title but not the count: the draft fails on the count alone.
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { title: 'Q3 report' } } })),
            // Sends only the correction; the held title is still there.
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { count: 3 } } })),
        ]);
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        const retry = params.conversationMessages.find((m) => typeof m.content === 'string' && m.content.startsWith('Retrying due to:'));
        // The draft was what failed: the title it added is not reported missing, the count is.
        const validationErrors = String(retry?.content).split('\n\nThe payloadChangeRequest')[0];
        expect(validationErrors).toMatch(/count/);
        expect(validationErrors).not.toMatch(/title/i);
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: 'draft', title: 'Q3 report' });
        expect(result.success).toBe(true);
        expect(result.payload).toEqual({ summary: 'draft', title: 'Q3 report', count: 3 });
    });

    it('applies the change of an accepted completion', async () => {
        const { agent } = makeMinExecAgent([
            () => llmImplicitCalls([completeTask('call_done', { newElements: { verdict: 'approved' } })]),
        ]);
        agent.Refusals = 0;
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(result.success).toBe(true);
        expect(result.payload).toEqual({ summary: 'draft', verdict: 'approved' });
        expect(answerTo(params.conversationMessages as AgentChatMessage[], 'call_done')[0]).toMatchObject({ isError: false, content: 'Task complete.' });
    });

    it('does not apply a resent change twice when it is identical to the held one', async () => {
        const { agent } = makeMinExecAgent([
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { items: ['a', 'b'], note: 'x' } } })),
            // The model resends the whole refused change, keys in another order.
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { note: 'x', items: ['a', 'b'] } } })),
        ]);
        const params = makeParams({ payload: { items: [] } });

        const result = await agent.Execute(params);

        expect(result.payload).toEqual({ items: ['a', 'b'], note: 'x' });
    });

    it('drops the held change when the run ends without an accepted completion', async () => {
        harness.agent = makeAgentRow({ MaxIterationsPerRun: 2 });
        const { agent, runner } = makeMinExecAgent([
            () => llmEnvelope(successEnvelope({ payloadChangeRequest: { newElements: { verdict: 'approved' } } })),
            () => llmEnvelope(actionsEnvelope()),
        ]);
        agent.Refusals = 99;
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(false);
        expect(result.payload).toEqual({ summary: 'draft' });
    });

    it('does not report a Chat change as held when a subclass turns the Chat step into a Success in place', async () => {
        /** Validates a Chat reply as a completion, changing the step in place. */
        class ChatAsCompletionAgent extends MinExecAgent {
            protected override async validateChatNextStep<P>(
                params: ExecuteAgentParams, nextStep: BaseAgentNextStep<P>, currentPayload: P,
                agentRun: MJAIAgentRunEntityExtended, currentStep: MJAIAgentRunStepEntityExtended
            ): Promise<BaseAgentNextStep<P>> {
                nextStep.step = 'Success';
                return this.validateSuccessNextStep(params, nextStep, currentPayload, agentRun, currentStep);
            }
        }
        const agent = new ChatAsCompletionAgent();
        const runner = new ScriptedPromptRunner([
            () => llmEnvelope({ taskComplete: false, message: 'Here is the plan.', nextStep: { type: 'Chat' }, payloadChangeRequest: { newElements: { verdict: 'approved' } } }),
            () => llmEnvelope(successEnvelope()),
        ]);
        (agent as unknown as AgentInternals)._promptRunner = runner;
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        // A Chat step's change is applied at once, so it is in the next request and the final payload...
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: 'draft', verdict: 'approved' });
        expect(result.payload).toEqual({ summary: 'draft', verdict: 'approved' });
        // ...and the refusal must not tell the model to send it again.
        const retry = params.conversationMessages.find((m) => typeof m.content === 'string' && m.content.startsWith('Retrying due to:'));
        expect(retry?.content).toMatch(/Minimum execution requirements not met/);
        expect(retry?.content).not.toMatch(/not applied|is held/i);
    });

    it('keeps a payload_change_request made on the same turn as a refused complete_task', async () => {
        harness.agent = makeAgentRow({ TypeConfiguration: JSON.stringify({ NativeControl: { RelaxedTurnShapes: true } }) });
        const { agent, runner } = makeMinExecAgent([
            () => llmImplicitCalls([
                { id: 'call_write', name: 'payload_change_request', arguments: { newElements: { notes: 'kept' } } },
                completeTask('call_done')
            ]),
            () => llmImplicitCalls([completeTask('call_done_2')]),
        ]);
        const params = makeParams({ payload: { summary: 'draft' } });

        const result = await agent.Execute(params);

        expect(runner.Calls).toHaveLength(2);
        expect(injectedPayload(runner.Calls[1])).toEqual({ summary: 'draft', notes: 'kept' });
        expect(result.payload).toEqual({ summary: 'draft', notes: 'kept' });
        const answers = answerTo(params.conversationMessages as AgentChatMessage[], 'call_done');
        expect(answers.find((b) => b.toolCallId === 'call_write')?.isError).toBe(false);
    });
});

describe('BaseAgent.Execute — template data a subclass adds after super.preparePromptParams()', () => {
    /** Adds template data after the base preparation, and records what the trailing-message build saw. */
    class DataAfterSuperAgent extends HarnessAgent {
        public SeenByTrailingMessage: unknown[] = [];
        protected override async preparePromptParams<P>(config: AgentConfiguration, payload: P, params: ExecuteAgentParams): Promise<AIPromptParams> {
            const promptParams = await super.preparePromptParams(config, payload, params);
            promptParams.data = { ...promptParams.data, addedBySubclass: 'yes' };
            return promptParams;
        }
        protected override async buildVolatileStateMessage<P>(
            params: ExecuteAgentParams, promptParams: AIPromptParams, payload: P,
            childPrompt: MJAIPromptEntityExtended | undefined, agentType: MJAIAgentTypeEntity, systemPrompt?: MJAIPromptEntityExtended
        ): Promise<AgentChatMessage | null> {
            this.SeenByTrailingMessage.push(promptParams.data?.addedBySubclass);
            return super.buildVolatileStateMessage(params, promptParams, payload, childPrompt, agentType, systemPrompt);
        }
    }

    it('reaches the trailing-message build, which can render the child prompt, and the prompt runner', async () => {
        const agent = new DataAfterSuperAgent();
        const runner = new ScriptedPromptRunner([() => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        await agent.Execute(makeParams());

        expect(agent.SeenByTrailingMessage).toEqual(['yes']);
        expect(runner.Calls[0].data?.addedBySubclass).toBe('yes');
    });
});

describe('BaseAgent.Execute — a relocated specialization renders the template data a subclass adds after super', () => {
    // The child prompt reads the payload (so MJ relocates it into the trailing runtime-state message and renders it
    // there) and a key only the subclass provides. A regression here sends the model a specialization without the
    // subclass's data, silently: MJ 6.2.1 pre-rendered the relocated child inside preparePromptParams, before the
    // subclass added it.
    const CHILD_TEMPLATE = '# Strategist\nKnown queries: {{ subclassNote }}\nCurrent payload: {{ _CURRENT_PAYLOAD | dump | safe }}';
    const SYSTEM_TEMPLATE = `# Loop\n{{ _AGENT_PROMPT_ }}\n## Runtime State\nIt is delivered inside <${RUNTIME_STATE_TAG}> tags.`;

    /** Serves the two templates through the agent's own lookup seam and adds data after the base preparation. */
    class SubclassDataAgent extends HarnessAgent {
        protected override async preparePromptParams<P>(config: AgentConfiguration, payload: P, params: ExecuteAgentParams): Promise<AIPromptParams> {
            const promptParams = await super.preparePromptParams(config, payload, params);
            promptParams.data = { ...promptParams.data, subclassNote: 'NOTE-FROM-SUBCLASS' };
            return promptParams;
        }
        protected override async loadPromptTemplateText(prompt: MJAIPromptEntityExtended | undefined): Promise<string | null> {
            if (prompt?.ID === CHILD_PROMPT_ID) return CHILD_TEMPLATE;
            if (prompt?.ID === SYS_PROMPT_ID) return SYSTEM_TEMPLATE;
            return null;
        }
    }

    /** A runner that renders the child prompt for real (Nunjucks) against the data it is given. */
    class RenderingRunner extends ScriptedPromptRunner {
        public async RenderChildPromptTemplates(children: Array<{ parentPlaceholder: string }>, params: AIPromptParams): Promise<{ renderedTemplates: Record<string, string> }> {
            const env = new nunjucks.Environment(null, { autoescape: false });
            return { renderedTemplates: { [children[0].parentPlaceholder]: env.renderString(CHILD_TEMPLATE, params.data ?? {}) } };
        }
    }

    it('sends the model a specialization that contains the subclass data', async () => {
        const agent = new SubclassDataAgent();
        const runner = new RenderingRunner([() => llmEnvelope(successEnvelope())]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        await agent.Execute(makeParams({ payload: { summary: 'draft' } }));

        const sent = runner.Calls[0].conversationMessages ?? [];
        const trailing = String(sent[sent.length - 1]?.content ?? '');
        // The specialization was relocated (the scenario under test)...
        expect(trailing).toContain(`<${AGENT_SPECIALIZATION_TAG}>`);
        // ...and rendered with the data the subclass added after super.preparePromptParams().
        expect(trailing).toContain('Known queries: NOTE-FROM-SUBCLASS');
        expect(trailing).toContain('"summary":"draft"');
    });
});

describe('BaseAgent.Execute — envelope-mode inline tool calls record an assistant JSON turn before results', () => {
    /** Stubs artifact tool execution so the real loop exercises Prompt → ArtifactTool → Next Turn. */
    class ArtifactToolLoopAgent extends HarnessAgent {
        protected override async executeArtifactToolCallsAsSteps(
            calls: ArtifactToolCall[],
            _params: ExecuteAgentParams
        ): Promise<StoredToolResult[]> {
            return calls.map((c) => ({
                artifactId: c.artifactId,
                tool: c.tool,
                input: c.input,
                result: { success: false, data: null, errorMessage: 'Invalid JSON: failed to parse artifact content.' },
                timestamp: new Date(0),
                durationMs: 1,
            }));
        }
    }

    it('pushes an assistant JSON call turn immediately before Artifact tool result on bare artifactToolCalls', async () => {
        const calls = [{ artifactId: 'A', tool: 'json_path', input: { path: '$.truncated' } }];
        const agent = new ArtifactToolLoopAgent();
        const runner = new ScriptedPromptRunner([
            () => llmEnvelope({ artifactToolCalls: calls } as LoopAgentResponse),
            () => llmEnvelope(successEnvelope({ message: 'Reported malformed JSON error cleanly' })),
        ]);
        (agent as unknown as AgentInternals)._promptRunner = runner;

        const result = await agent.Execute(makeParams());

        expect(result.success).toBe(true);
        expect(runner.Calls).toHaveLength(2);
        const turn2NonVolatile = (runner.Calls[1].conversationMessages ?? []).filter(
            (m) => (m as AgentChatMessage).metadata?.volatileState !== true
        );
        expect(turn2NonVolatile.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
        expect(JSON.parse(String(turn2NonVolatile[1].content))).toEqual({ artifactToolCalls: calls });
        expect(String(turn2NonVolatile[2].content)).toContain('Artifact tool result:');
        expect(String(turn2NonVolatile[2].content)).toContain('Invalid JSON: failed to parse artifact content.');
    });
});

