/**
 * Regression unit & loop tests for GitHub Issue #6711:
 * `ExecuteParallelSubAgents` must route non-Consult and over-cap Consult parallel child `Chat`
 * results through `ValidateChatNextStep` (and `RaiseFeedbackRequest` at root depth `Depth === 0`)
 * rather than silently falling through to normal completion / `Success`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseAgent } from '../base-agent';
// Register real LoopAgentType with MJGlobal ClassFactory
import '../agent-types/loop-agent-type';
import type { LoopAgentResponse } from '../agent-types/loop-agent-response-type';
import type { AgentPreExecutionRAGResult } from '../agent-pre-execution-rag';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';
import type {
    AIPromptParams,
    AIPromptRunResult,
    AgentSubAgentRequest,
    BaseAgentNextStep,
    ExecuteAgentParams,
    ExecuteAgentResult,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import type { ChatMessage, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentEntity, MJAIAgentRelationshipEntity } from '@memberjunction/core-entities';

// ============================================================================
// Module mocks (boundaries only — matching sub-agent-chat-consult.test.ts)
// ============================================================================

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

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return harness.engineInstance;
        },
    },
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
    ActionEngineServer: {
        get Instance() {
            return harness.actionEngineInstance;
        },
    },
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: {
        HasPermission: async (): Promise<boolean> => true,
    },
}));

// ============================================================================
// Fixed UUIDs
// ============================================================================

const AGENT_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const TYPE_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const SYS_PROMPT_ID = 'aaaaaaaa-0000-4000-8000-000000000003';
const CHILD_PROMPT_ID = 'aaaaaaaa-0000-4000-8000-000000000004';
const STORAGE_ACCOUNT_ID = 'aaaaaaaa-0000-4000-8000-000000000007';
const USER_ID = 'aaaaaaaa-0000-4000-8000-000000000008';

const CHILD_A_ID = 'bbbbbbbb-0000-4000-8000-000000000101';
const CHILD_B_ID = 'bbbbbbbb-0000-4000-8000-000000000102';
const CHILD_C_ID = 'bbbbbbbb-0000-4000-8000-000000000103';
const RELATED_ID = 'cccccccc-0000-4000-8000-000000000101';
const RELATIONSHIP_ID = 'dddddddd-0000-4000-8000-000000000101';

// ============================================================================
// Harness types
// ============================================================================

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
    public SubAgentRun: unknown = null;
    public IsSaved = false;

    constructor(private readonly seq: number) {}

    public NewRecord(): void {
        this.ID = `aaaaaaaa-1111-4000-8000-${String(this.seq).padStart(12, '0')}`;
    }

    public async Save(): Promise<boolean> {
        this.IsSaved = true;
        return true;
    }
}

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

    public async Save(): Promise<boolean> {
        return true;
    }
}

class FakeAgentRequest {
    public ID = '';
    public AgentID = '';
    public RequestedAt: Date | null = null;
    public RequestForUserID: string | null = null;
    public Status = '';
    public Request = '';
    public RequestTypeID: string | null = null;
    public ResponseSchema: string | null = null;
    public Priority = 0;
    public OriginatingAgentRunID: string | null = null;
    public OriginatingAgentRunStepID: string | null = null;
    public ExpiresAt: Date | null = null;
    public IsSaved = false;

    constructor(private readonly seq: number) {}

    public NewRecord(): void {
        this.ID = `aaaaaaaa-4444-4000-8000-${String(this.seq).padStart(12, '0')}`;
    }

    public async Save(): Promise<boolean> {
        this.IsSaved = true;
        return true;
    }
}

class ScriptedPromptRunner {
    public readonly Calls: AIPromptParams[] = [];

    constructor(private readonly script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>) {}

    public async ExecutePrompt(params: AIPromptParams): Promise<AIPromptRunResult> {
        const index = this.Calls.length;
        this.Calls.push({
            ...params,
            conversationMessages: params.conversationMessages ? [...params.conversationMessages] : [],
        });
        const responder = this.script[Math.min(index, this.script.length - 1)];
        return responder(params, index);
    }
}

class ParallelChatHarness {
    public agent: Record<string, unknown> = makeAgentRow();
    public subAgents: Record<string, unknown>[] = [];
    public relationships: Record<string, unknown>[] = [];
    public runs: FakeAgentRun[] = [];
    public steps: MockStepEntity[] = [];
    public requests: FakeAgentRequest[] = [];
    public executeSubAgentHandler: (
        request: AgentSubAgentRequest,
        subAgent: MJAIAgentEntityExtended
    ) => Promise<ExecuteAgentResult> = async () => {
        throw new Error('executeSubAgentHandler not configured');
    };

    private stepSeq = 0;
    private requestSeq = 0;
    private readonly catalog = new Map<string, unknown>();

    public get engineInstance(): Record<string, unknown> {
        const allAgents = [this.agent, ...this.subAgents];
        return {
            Config: async (): Promise<void> => undefined,
            Agents: allAgents,
            AgentRelationships: this.relationships,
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
                {
                    ID: 'aaaaaaaa-3333-4000-8000-000000000001',
                    AgentID: this.agent.ID,
                    PromptID: CHILD_PROMPT_ID,
                    Status: 'Active',
                    ExecutionOrder: 1,
                },
            ],
            AgentActions: [],
            GetSubAgents: (agentId: string, status?: string, relationshipStatus?: string): unknown[] => {
                const children = this.subAgents.filter(
                    (a) => a.ParentID === agentId && (!status || a.Status === status)
                );
                const relSubAgentIds = this.relationships
                    .filter((ar) => ar.AgentID === agentId && (!relationshipStatus || ar.Status === relationshipStatus))
                    .map((ar) => ar.SubAgentID);
                const related = this.subAgents.filter(
                    (a) => relSubAgentIds.includes(a.ID) && (!status || a.Status === status)
                );
                return [...children, ...related];
            },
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

    public get actionEngineInstance(): Record<string, unknown> {
        return {
            Config: async (): Promise<void> => undefined,
            Actions: [],
            RunAction: vi.fn(),
        };
    }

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
            if (entityName === 'MJ: AI Agent Requests') {
                const req = new FakeAgentRequest(++this.requestSeq);
                this.requests.push(req);
                return req;
            }
            throw new Error(`ParallelChatHarness: unexpected GetEntityObject('${entityName}')`);
        },
        RunView: async () => ({ Success: true, Results: [] }),
        RunViews: async () => [],
    };
}

function makeAgentRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ID: AGENT_ID,
        Name: 'ParentDirector',
        Description: 'Parent agent under test',
        Status: 'Active',
        TypeID: TYPE_ID,
        DriverClass: null,
        Parent: null,
        ParentID: null,
        DefaultStorageAccountID: STORAGE_ACCOUNT_ID,
        CategoryID: null,
        ModelSelectionMode: 'Agent Type',
        DefaultPromptEffortLevel: null,
        ScopeConfig: null,
        PayloadSelfReadPaths: null,
        PayloadSelfWritePaths: null,
        PayloadScope: null,
        AllowMemoryWrite: false,
        ChatHandlingOption: null,
        MaxSubAgentConsultRounds: null,
        FinalPayloadValidation: null,
        FinalPayloadValidationMode: 'Retry',
        FinalPayloadValidationMaxRetries: 3,
        StartingPayloadValidation: null,
        InjectNotes: false,
        InjectExamples: false,
        RequirePlanMode: false,
        SupportsPlanMode: false,
        MaxCostPerRun: null,
        MaxTokensPerRun: null,
        MaxTimePerRun: null,
        MaxIterationsPerRun: 5,
        AgentTypePromptParams: null,
        OwnerUserID: null,
        ...overrides,
    };
}

function registerChildSubAgent(overrides: Record<string, unknown> = {}): MJAIAgentEntityExtended {
    const child = {
        ...makeAgentRow(),
        ID: CHILD_A_ID,
        Name: 'ChildAlpha',
        Description: 'Parallel child sub-agent',
        ParentID: AGENT_ID,
        ExecutionOrder: 1,
        ExecutionMode: 'Sequential',
        ChatHandlingOption: null,
        PayloadDownstreamPaths: JSON.stringify(['*']),
        PayloadUpstreamPaths: JSON.stringify(['*']),
        ...overrides,
    } as unknown as MJAIAgentEntityExtended;
    harness.subAgents.push(child as unknown as Record<string, unknown>);
    return child;
}

function registerRelatedSubAgent(
    agentOverrides: Record<string, unknown> = {},
    relOverrides: Record<string, unknown> = {}
): { subAgent: MJAIAgentEntityExtended; relationship: MJAIAgentRelationshipEntity } {
    const subAgent = {
        ...makeAgentRow(),
        ID: RELATED_ID,
        Name: 'RelatedGamma',
        Description: 'Parallel related sub-agent',
        ParentID: null,
        ExecutionOrder: 1,
        ExecutionMode: 'Sequential',
        ChatHandlingOption: null,
        ...agentOverrides,
    } as unknown as MJAIAgentEntityExtended;
    const relationship = {
        ID: RELATIONSHIP_ID,
        AgentID: AGENT_ID,
        SubAgentID: subAgent.ID,
        SubAgent: subAgent.Name,
        Status: 'Active',
        SubAgentOutputMapping: JSON.stringify({ '*': '*' }),
        SubAgentInputMapping: JSON.stringify({ '*': '*' }),
        SubAgentContextPaths: null,
        ChatHandlingOption: null,
        ConfigurationPresetID: null,
        ...relOverrides,
    } as unknown as MJAIAgentRelationshipEntity;
    harness.subAgents.push(subAgent as unknown as Record<string, unknown>);
    harness.relationships.push(relationship as unknown as Record<string, unknown>);
    return { subAgent, relationship };
}

let harness: ParallelChatHarness;

class HarnessAgent extends BaseAgent {
    protected override async InjectPreExecutionRAG(): Promise<AgentPreExecutionRAGResult | null> {
        return null;
    }

    protected override async ExecuteSubAgent<SC = unknown, SR = unknown>(
        _params: ExecuteAgentParams<SC>,
        subAgentRequest: AgentSubAgentRequest<SC>,
        subAgent: MJAIAgentEntityExtended,
        stepEntity: MJAIAgentRunStepEntityExtended,
        _payload?: SR,
        _contextMessage?: ChatMessage,
        _stepCount: number = 0
    ): Promise<ExecuteAgentResult<SR>> {
        const res = await harness.executeSubAgentHandler(subAgentRequest, subAgent);
        if (stepEntity && res.agentRun?.ID) {
            stepEntity.TargetLogID = res.agentRun.ID;
        }
        return res as ExecuteAgentResult<SR>;
    }
}

const TEST_USER = { ID: USER_ID, Name: 'Parallel Tester', Email: 'parallel@test.mj' } as unknown as UserInfo;

function makeAgent<TAgent extends HarnessAgent = HarnessAgent>(
    script: Array<(params: AIPromptParams, callIndex: number) => AIPromptRunResult>,
    agentInstance?: TAgent
): {
    agent: TAgent;
    runner: ScriptedPromptRunner;
    flushSteps: () => Promise<unknown>;
} {
    const agent = agentInstance ?? (new HarnessAgent() as TAgent);
    const runner = new ScriptedPromptRunner(script);
    const internals = agent as unknown as {
        _promptRunner: ScriptedPromptRunner;
        _stepSaveQueue: { Flush(): Promise<unknown> };
    };
    internals._promptRunner = runner;
    return { agent, runner, flushSteps: () => internals._stepSaveQueue.Flush() };
}

function makeParams(overrides: Partial<ExecuteAgentParams> = {}): ExecuteAgentParams {
    return {
        agent: harness.agent as unknown as MJAIAgentEntityExtended,
        conversationMessages: [{ role: 'user', content: 'Run parallel sub-agents' }],
        contextUser: TEST_USER,
        provider: harness.provider as unknown as IMetadataProvider,
        disableDataPreloading: true,
        ...overrides,
    };
}

function llmEnvelope(envelope: LoopAgentResponse): AIPromptRunResult {
    return {
        success: true,
        result: JSON.stringify(envelope),
        chatResult: {} as AIPromptRunResult['chatResult'],
    };
}

function makeSubAgentChatResult(params: {
    runId: string;
    agentId: string;
    agentName: string;
    message: string;
    payload?: Record<string, unknown>;
    responseForm?: ExecuteAgentResult['responseForm'];
}): ExecuteAgentResult {
    return {
        success: true,
        payload: params.payload ?? {},
        responseForm: params.responseForm,
        agentRun: {
            ID: params.runId,
            AgentID: params.agentId,
            Agent: params.agentName,
            Status: 'AwaitingFeedback',
            FinalStep: 'Chat',
            Message: params.message,
            TotalTokensUsed: 20,
            TotalCost: 0.005,
            TotalPromptTokensUsed: 10,
            TotalCompletionTokensUsed: 10,
            TotalCostRollup: 0.005,
            TotalPromptTokensRollup: 10,
            TotalCompletionTokensRollup: 10,
            Steps: [],
        } as unknown as MJAIAgentRunEntityExtended,
    };
}

function makeSubAgentSuccessResult(params: {
    runId: string;
    agentId: string;
    agentName: string;
    payload?: Record<string, unknown>;
}): ExecuteAgentResult {
    return {
        success: true,
        payload: params.payload ?? {},
        agentRun: {
            ID: params.runId,
            AgentID: params.agentId,
            Agent: params.agentName,
            Status: 'Completed',
            FinalStep: 'Success',
            Message: 'Done',
            TotalTokensUsed: 20,
            TotalCost: 0.005,
            TotalPromptTokensUsed: 10,
            TotalCompletionTokensUsed: 10,
            TotalCostRollup: 0.005,
            TotalPromptTokensRollup: 10,
            TotalCompletionTokensRollup: 10,
            Steps: [],
        } as unknown as MJAIAgentRunEntityExtended,
    };
}

// ============================================================================
// 1. Direct AgentSubAgentHelper.ExecuteParallelSubAgents unit tests
// ============================================================================

describe('Issue #6711: AgentParallelSubAgentHelper Chat routing (unit)', () => {
    beforeEach(() => {
        harness = new ParallelChatHarness();
        vi.clearAllMocks();
    });

    function buildIsolatedHelperContext(options: {
        chatHandlingOption: MJAIAgentEntity['ChatHandlingOption'];
        depth?: number;
        maxSubAgentConsultRounds?: number | null;
        relatedChatHandlingOption?: MJAIAgentEntity['ChatHandlingOption'];
        validateChatNextStep?: (
            params: ExecuteAgentParams,
            step: BaseAgentNextStep,
            payload: unknown,
            run: MJAIAgentRunEntityExtended,
            stepEntity: MJAIAgentRunStepEntityExtended,
            effectiveOption?: MJAIAgentEntity['ChatHandlingOption']
        ) => Promise<BaseAgentNextStep>;
    }) {
        const helper = new AgentSubAgentHelper();
        const alpha = makeAgentRow({
            ID: CHILD_A_ID,
            Name: 'ChildAlpha',
            ParentID: AGENT_ID,
            PayloadDownstreamPaths: JSON.stringify(['*']),
            PayloadUpstreamPaths: JSON.stringify(['*']),
        }) as unknown as MJAIAgentEntityExtended;
        const beta = makeAgentRow({
            ID: CHILD_B_ID,
            Name: 'ChildBeta',
            ParentID: AGENT_ID,
            PayloadDownstreamPaths: JSON.stringify(['*']),
            PayloadUpstreamPaths: JSON.stringify(['*']),
        }) as unknown as MJAIAgentEntityExtended;
        const gamma = makeAgentRow({
            ID: CHILD_C_ID,
            Name: 'ChildGamma',
            ParentID: AGENT_ID,
            PayloadDownstreamPaths: JSON.stringify(['*']),
            PayloadUpstreamPaths: JSON.stringify(['*']),
        }) as unknown as MJAIAgentEntityExtended;
        const relatedGamma = makeAgentRow({
            ID: RELATED_ID,
            Name: 'RelatedGamma',
            ParentID: null,
        }) as unknown as MJAIAgentEntityExtended;
        const relatedRel = {
            ID: RELATIONSHIP_ID,
            AgentID: AGENT_ID,
            SubAgentID: RELATED_ID,
            SubAgent: 'RelatedGamma',
            Status: 'Active',
            SubAgentInputMapping: JSON.stringify({ '*': '*' }),
            SubAgentOutputMapping: JSON.stringify({ '*': '*' }),
            SubAgentContextPaths: null,
            ChatHandlingOption: options.relatedChatHandlingOption ?? null,
            ConfigurationPresetID: null,
        } as unknown as MJAIAgentRelationshipEntity;

        const parentAgent = makeAgentRow({
            ChatHandlingOption: options.chatHandlingOption,
            MaxSubAgentConsultRounds: options.maxSubAgentConsultRounds ?? null,
        }) as unknown as MJAIAgentEntityExtended;

        let stepCounter = 0;
        const createdSteps: MJAIAgentRunStepEntityExtended[] = [];
        const raiseFeedbackRequest = vi.fn(async () => undefined);
        const finalizeStepEntity = vi.fn(async () => undefined);
        const validateChatSpy = vi.fn(
            options.validateChatNextStep ??
                (async (_p, step, _payload, _run, _stepEntity, effectiveOption) => {
                    if (effectiveOption === 'Failed') {
                        return { ...step, step: 'Failed' as const };
                    }
                    if (effectiveOption === 'Success') {
                        return { ...step, step: 'Success' as const };
                    }
                    if (effectiveOption === 'Retry') {
                        return {
                            ...step,
                            step: 'Retry' as const,
                            terminate: false,
                            errorMessage: step.errorMessage || 'Chat was remapped to Retry by ChatHandlingOption',
                        };
                    }
                    return step;
                })
        );

        const ctx = CreateMockAgentRunContext({
            Depth: options.depth ?? 0,
            AgentRun: new FakeAgentRun() as unknown as MJAIAgentRunEntityExtended,
            Hooks: {
                ResolveSubAgentByName: (_p, name) => {
                    if (name === 'ChildAlpha') return { subAgentEntity: alpha };
                    if (name === 'ChildBeta') return { subAgentEntity: beta };
                    if (name === 'ChildGamma') return { subAgentEntity: gamma };
                    if (name === 'RelatedGamma') return { subAgentEntity: relatedGamma, relationship: relatedRel };
                    return undefined;
                },
                ResolveSubAgentChatHandlingOption: (parent, rel) =>
                    helper.ResolveSubAgentChatHandlingOption(ctx, parent, rel),
                CreateStepEntity: vi.fn(async () => {
                    const step = new MockStepEntity(++stepCounter);
                    step.NewRecord();
                    const typed = step as unknown as MJAIAgentRunStepEntityExtended;
                    createdSteps.push(typed);
                    return typed;
                }),
                FinalizeStepEntity: finalizeStepEntity,
                ValidateChatNextStep: validateChatSpy as unknown as ReturnType<
                    typeof CreateMockAgentRunContext
                >['Hooks']['ValidateChatNextStep'],
                RaiseFeedbackRequest: raiseFeedbackRequest,
            },
        });

        const params: ExecuteAgentParams = {
            agent: parentAgent,
            conversationMessages: [],
            contextUser: TEST_USER,
        };

        return {
            helper,
            ctx,
            params,
            alpha,
            beta,
            gamma,
            relatedGamma,
            createdSteps,
            validateChatSpy,
            raiseFeedbackRequest,
            finalizeStepEntity,
        };
    }

    it('routes parallel child Chat with resolvedOption = null through ValidateChatNextStep and RaiseFeedbackRequest at depth 0 instead of swallowing as Success', async () => {
        const { helper, ctx, params, alpha, beta, createdSteps, validateChatSpy, raiseFeedbackRequest } =
            buildIsolatedHelperContext({ chatHandlingOption: null, depth: 0 });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
            if (req.name === 'ChildAlpha') {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000101',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Which deployment region should I target?',
                    payload: { alphaDraft: 'ready' },
                });
            }
            return makeSubAgentSuccessResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000102',
                agentId: beta.ID,
                agentName: beta.Name,
                payload: { betaDone: true },
            });
        });

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [
                { name: 'ChildAlpha', message: 'Deploy service', terminateAfter: true },
                { name: 'ChildBeta', message: 'Run checks', terminateAfter: true },
            ],
            { step: 'Sub-Agent', terminate: false, newPayload: { base: 1 } }
        );

        expect(validateChatSpy).toHaveBeenCalledTimes(1);
        expect(validateChatSpy).toHaveBeenCalledWith(
            params,
            expect.objectContaining({
                step: 'Chat',
                terminate: true,
                message: 'Which deployment region should I target?',
            }),
            { base: 1, alphaDraft: 'ready', betaDone: true },
            ctx.AgentRun,
            createdSteps[0],
            null
        );
        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
        expect(raiseFeedbackRequest).toHaveBeenCalledWith(
            params,
            createdSteps[0],
            expect.objectContaining({
                step: 'Chat',
                terminate: true,
                message: 'Which deployment region should I target?',
            })
        );
        expect(nextStep.step).toBe('Chat');
        expect(nextStep.terminate).toBe(true);
        expect(nextStep.message).toBe('Which deployment region should I target?');
        expect(nextStep.newPayload).toEqual({ base: 1, alphaDraft: 'ready', betaDone: true });
    });

    it('does NOT call RaiseFeedbackRequest at nested depth > 0 while still propagating Chat', async () => {
        const { helper, ctx, params, alpha, validateChatSpy, raiseFeedbackRequest } =
            buildIsolatedHelperContext({ chatHandlingOption: null, depth: 1 });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
            makeSubAgentChatResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000103',
                agentId: alpha.ID,
                agentName: alpha.Name,
                message: 'Nested question for parent?',
            })
        );

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [{ name: 'ChildAlpha', message: 'Work', terminateAfter: true }],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );

        expect(validateChatSpy).toHaveBeenCalledTimes(1);
        expect(raiseFeedbackRequest).not.toHaveBeenCalled();
        expect(nextStep.step).toBe('Chat');
        expect(nextStep.terminate).toBe(true);
        expect(nextStep.message).toBe('Nested question for parent?');
    });

    it('remaps parallel child Chat with resolvedOption = Failed / Retry / Success via ValidateChatNextStep without raising feedback request', async () => {
        // Failed
        {
            const { helper, ctx, params, alpha, validateChatSpy, raiseFeedbackRequest } =
                buildIsolatedHelperContext({ chatHandlingOption: 'Failed', depth: 0 });
            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000104',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Cannot continue without input',
                })
            );
            const result = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Work', terminateAfter: true }],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );
            expect(validateChatSpy).toHaveBeenCalledTimes(1);
            expect(validateChatSpy.mock.calls[0][5]).toBe('Failed');
            expect(raiseFeedbackRequest).not.toHaveBeenCalled();
            expect(result.step).toBe('Failed');
            expect(result.terminate).toBe(true);
            expect(result.message).toBe('Cannot continue without input');
        }

        // Retry (even with terminateAfter: true)
        {
            const { helper, ctx, params, alpha, validateChatSpy, raiseFeedbackRequest } =
                buildIsolatedHelperContext({ chatHandlingOption: 'Retry', depth: 0 });
            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000105',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Need clarification on filter',
                })
            );
            const result = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Work', terminateAfter: true }],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );
            expect(validateChatSpy).toHaveBeenCalledTimes(1);
            expect(validateChatSpy.mock.calls[0][5]).toBe('Retry');
            expect(raiseFeedbackRequest).not.toHaveBeenCalled();
            expect(result.step).toBe('Retry');
            expect(result.terminate).toBe(false);
            expect(result.errorMessage).toBe('Chat was remapped to Retry by ChatHandlingOption');
        }

        // Success (even with terminateAfter: false)
        {
            const { helper, ctx, params, alpha, validateChatSpy, raiseFeedbackRequest } =
                buildIsolatedHelperContext({ chatHandlingOption: 'Success', depth: 0 });
            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000106',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Draft complete, awaiting review',
                    payload: { draft: 'v2' },
                })
            );
            const result = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Draft', terminateAfter: false }],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );
            expect(validateChatSpy).toHaveBeenCalledTimes(1);
            expect(validateChatSpy.mock.calls[0][5]).toBe('Success');
            expect(raiseFeedbackRequest).not.toHaveBeenCalled();
            expect(result.step).toBe('Success');
            expect(result.terminate).toBe(true);
            expect(result.message).toBe('Draft complete, awaiting review');
            expect(result.newPayload).toEqual({ draft: 'v2' });
        }
    });

    it('escalates over-cap Consult (round > maxRounds) cleanly via ValidateChatNextStep + RaiseFeedbackRequest at depth 0 while keeping in-cap rounds working', async () => {
        const {
            helper,
            ctx,
            params,
            alpha,
            createdSteps,
            validateChatSpy,
            raiseFeedbackRequest,
            finalizeStepEntity,
        } = buildIsolatedHelperContext({
            chatHandlingOption: 'Consult',
            depth: 0,
            maxSubAgentConsultRounds: 1,
        });

        let callNum = 0;
        ctx.Hooks.ExecuteSubAgent = vi.fn(async () => {
            callNum += 1;
            return makeSubAgentChatResult({
                runId: `bbbbbbbb-2222-4000-8000-00000000011${callNum}`,
                agentId: alpha.ID,
                agentName: alpha.Name,
                message: `Consult question round ${callNum}?`,
            });
        });

        // Round 1 (in-cap: 1 <= 1): handled as active Consult, NOT escalated
        const round1 = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [{ name: 'ChildAlpha', message: 'Attempt 1', terminateAfter: true }],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );
        expect(round1.step).toBe('Retry');
        expect(round1.terminate).toBe(false);
        expect(validateChatSpy).not.toHaveBeenCalled();
        expect(raiseFeedbackRequest).not.toHaveBeenCalled();

        // Round 2 (over-cap: 2 > 1): routes through ValidateChatNextStep + RaiseFeedbackRequest!
        const round2 = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [{ name: 'ChildAlpha', message: 'Attempt 2', terminateAfter: true }],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );
        expect(validateChatSpy).toHaveBeenCalledTimes(1);
        expect(validateChatSpy.mock.calls[0][5]).toBe('Consult');
        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
        expect(raiseFeedbackRequest).toHaveBeenCalledWith(
            params,
            createdSteps[1],
            expect.objectContaining({
                step: 'Chat',
                terminate: true,
                message: 'Consult question round 2?',
            })
        );
        expect(round2.step).toBe('Chat');
        expect(round2.terminate).toBe(true);
        expect(round2.message).toBe('Consult question round 2?');

        // Over-cap step still persists OutputData.consult so resume reload finds the open consult
        const round2FinalizeArgs = finalizeStepEntity.mock.calls[1];
        expect(round2FinalizeArgs[3]).toMatchObject({
            consult: {
                childRunId: 'bbbbbbbb-2222-4000-8000-000000000112',
                subAgentId: alpha.ID,
                subAgentName: 'ChildAlpha',
                round: 2,
                question: 'Consult question round 2?',
            },
        });
    });

    it('raises RaiseFeedbackRequest only once and combines questions when two parallel children both escalate Chat', async () => {
        const { helper, ctx, params, alpha, beta, raiseFeedbackRequest } =
            buildIsolatedHelperContext({ chatHandlingOption: null, depth: 0 });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) =>
            makeSubAgentChatResult({
                runId:
                    req.name === 'ChildAlpha'
                        ? 'bbbbbbbb-2222-4000-8000-000000000121'
                        : 'bbbbbbbb-2222-4000-8000-000000000122',
                agentId: req.name === 'ChildAlpha' ? alpha.ID : beta.ID,
                agentName: req.name,
                message: req.name === 'ChildAlpha' ? 'What region?' : 'What budget?',
                payload: req.name === 'ChildAlpha' ? { a: 1 } : { b: 2 },
            })
        );

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [
                { name: 'ChildAlpha', message: 'Check region', terminateAfter: true },
                { name: 'ChildBeta', message: 'Check budget', terminateAfter: true },
            ],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );

        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
        expect(nextStep.step).toBe('Chat');
        expect(nextStep.terminate).toBe(true);
        expect(nextStep.message).toContain('What region?');
        expect(nextStep.message).toContain('What budget?');
        expect(nextStep.newPayload).toEqual({ a: 1, b: 2 });
    });

    it('does not let a remapped Success chat mask a failing sibling in the same parallel batch', async () => {
        const { helper, ctx, params, alpha, beta } = buildIsolatedHelperContext({
            chatHandlingOption: 'Success',
            depth: 0,
        });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
            if (req.name === 'ChildAlpha') {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000131',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Needs approval',
                });
            }
            return {
                success: false,
                errorMessage: 'Downstream API 500',
                payload: {},
                agentRun: {
                    ID: 'bbbbbbbb-2222-4000-8000-000000000132',
                    AgentID: beta.ID,
                    FinalStep: 'Failed',
                    ErrorMessage: 'Downstream API 500',
                    Steps: [],
                } as unknown as MJAIAgentRunEntityExtended,
            };
        });

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [
                { name: 'ChildAlpha', message: 'Draft', terminateAfter: false },
                { name: 'ChildBeta', message: 'Fetch', terminateAfter: false },
            ],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );

        expect(nextStep.step).toBe('Failed');
    });

    it('keeps the parent alive when one parallel sibling has an active in-cap Consult and another sibling finishes with terminateAfter: true', async () => {
        const { helper, ctx, params, alpha, beta, validateChatSpy, raiseFeedbackRequest } =
            buildIsolatedHelperContext({
                chatHandlingOption: 'Consult',
                depth: 0,
                maxSubAgentConsultRounds: 2,
            });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
            if (req.name === 'ChildAlpha') {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000141',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Which template should I use?',
                });
            }
            return makeSubAgentSuccessResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000142',
                agentId: beta.ID,
                agentName: beta.Name,
                payload: { betaDone: true },
            });
        });

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [
                { name: 'ChildAlpha', message: 'Draft doc', terminateAfter: true },
                { name: 'ChildBeta', message: 'Run checks', terminateAfter: true },
            ],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );

        expect(validateChatSpy).not.toHaveBeenCalled();
        expect(raiseFeedbackRequest).not.toHaveBeenCalled();
        expect(nextStep.step).toBe('Retry');
        expect(nextStep.terminate).toBe(false);
    });

    it('preserves actionableCommands and automaticCommands across multiple parallel Chat siblings', async () => {
        const { helper, ctx, params, alpha, beta, raiseFeedbackRequest } = buildIsolatedHelperContext({
            chatHandlingOption: null,
            depth: 0,
        });

        ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
            if (req.name === 'ChildAlpha') {
                return {
                    ...makeSubAgentChatResult({
                        runId: 'bbbbbbbb-2222-4000-8000-000000000151',
                        agentId: alpha.ID,
                        agentName: alpha.Name,
                        message: 'Confirm alpha?',
                    }),
                    actionableCommands: [{ type: 'open:url', label: 'Open Alpha', url: 'https://example.com/a' }],
                };
            }
            return {
                ...makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000152',
                    agentId: beta.ID,
                    agentName: beta.Name,
                    message: 'Confirm beta?',
                }),
                actionableCommands: [{ type: 'open:url', label: 'Open Beta', url: 'https://example.com/b' }],
                automaticCommands: [{ type: 'notification', message: 'Beta ready' }],
            };
        });

        const nextStep = await helper.ExecuteParallelSubAgents(
            ctx,
            params,
            [
                { name: 'ChildAlpha', message: 'Check alpha', terminateAfter: true },
                { name: 'ChildBeta', message: 'Check beta', terminateAfter: true },
            ],
            { step: 'Sub-Agent', terminate: false, newPayload: {} }
        );

        expect(raiseFeedbackRequest).toHaveBeenCalledTimes(1);
        expect(nextStep.step).toBe('Chat');
        expect(nextStep.actionableCommands).toHaveLength(2);
        expect(nextStep.automaticCommands).toHaveLength(1);
    });

    it('preserves modified newPayload returned by ValidateChatNextStep for Chat and threads payload across multiple Chat children', async () => {
        // Single Chat child whose validator transforms newPayload (e.g. QueryBuilderAgent formatting SQL)
        {
            const { helper, ctx, params, alpha, raiseFeedbackRequest } = buildIsolatedHelperContext({
                chatHandlingOption: null,
                depth: 0,
                validateChatNextStep: async (_p, step, payload) => ({
                    ...step,
                    newPayload: {
                        ...(payload as Record<string, unknown>),
                        sql: String((payload as Record<string, unknown>).sql).toUpperCase(),
                        normalized: true,
                    },
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000161',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Confirm formatted query?',
                    payload: { sql: 'select id from users' },
                })
            );

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Build query', terminateAfter: true }],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(nextStep.step).toBe('Chat');
            expect(nextStep.newPayload).toEqual({ sql: 'SELECT ID FROM USERS', normalized: true });
            expect(raiseFeedbackRequest).toHaveBeenCalledWith(
                params,
                expect.anything(),
                expect.objectContaining({
                    newPayload: { sql: 'SELECT ID FROM USERS', normalized: true },
                })
            );
        }

        // Multiple Chat children: each validation receives the previous validated payload and returns the last one
        {
            const { helper, ctx, params, alpha, beta, validateChatSpy } = buildIsolatedHelperContext({
                chatHandlingOption: null,
                depth: 0,
                validateChatNextStep: async (_p, step, payload) => {
                    const current = payload as { trace?: string[]; a?: number; b?: number };
                    return {
                        ...step,
                        newPayload: {
                            ...current,
                            trace: [...(current.trace ?? []), step.message ?? 'unknown'],
                        },
                    };
                },
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) =>
                makeSubAgentChatResult({
                    runId:
                        req.name === 'ChildAlpha'
                            ? 'bbbbbbbb-2222-4000-8000-000000000162'
                            : 'bbbbbbbb-2222-4000-8000-000000000163',
                    agentId: req.name === 'ChildAlpha' ? alpha.ID : beta.ID,
                    agentName: req.name,
                    message: req.name === 'ChildAlpha' ? 'Q-Alpha' : 'Q-Beta',
                    payload: req.name === 'ChildAlpha' ? { a: 1 } : { b: 2 },
                })
            );

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [
                    { name: 'ChildAlpha', message: 'Check A', terminateAfter: true },
                    { name: 'ChildBeta', message: 'Check B', terminateAfter: true },
                ],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(validateChatSpy).toHaveBeenCalledTimes(2);
            expect(validateChatSpy.mock.calls[1][2]).toEqual({ a: 1, b: 2, trace: ['Q-Alpha'] });
            expect(nextStep.step).toBe('Chat');
            expect(nextStep.newPayload).toEqual({ a: 1, b: 2, trace: ['Q-Alpha', 'Q-Beta'] });
        }
    });

    it('preserves modified newPayload for Success-remapped Chat and falls back to mergedPayload when Retry validator omits newPayload', async () => {
        // Success-remapped Chat whose validator returns a modified newPayload (e.g. AgentArchitectAgent correctedSpec)
        {
            const { helper, ctx, params, alpha } = buildIsolatedHelperContext({
                chatHandlingOption: 'Success',
                depth: 0,
                validateChatNextStep: async (_p, step, payload) => ({
                    ...step,
                    step: 'Success',
                    newPayload: {
                        ...(payload as Record<string, unknown>),
                        correctedSpec: true,
                    },
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000164',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Spec drafted',
                    payload: { specName: 'InvoiceAgent' },
                })
            );

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Design spec', terminateAfter: false }],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(nextStep.step).toBe('Success');
            expect(nextStep.newPayload).toEqual({ specName: 'InvoiceAgent', correctedSpec: true });
        }

        // Retry returned with undefined newPayload (e.g. minimum execution violation) falls back to mergedPayload
        {
            const { helper, ctx, params, alpha } = buildIsolatedHelperContext({
                chatHandlingOption: 'Success',
                depth: 0,
                validateChatNextStep: async () => ({
                    step: 'Retry',
                    terminate: false,
                    errorMessage: 'Minimum execution requirements not met',
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000165',
                    agentId: alpha.ID,
                    agentName: alpha.Name,
                    message: 'Partial output',
                    payload: { partialKey: 'preserved' },
                })
            );

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [{ name: 'ChildAlpha', message: 'Work', terminateAfter: true }],
                { step: 'Sub-Agent', terminate: false, newPayload: { base: true } }
            );

            expect(nextStep.step).toBe('Retry');
            expect(nextStep.terminate).toBe(false);
            expect(nextStep.newPayload).toEqual({ base: true, partialKey: 'preserved' });
            expect(ctx.AgentRun?.FinalPayloadObject).toEqual({ base: true, partialKey: 'preserved' });
        }
    });

    it('runs parent Success validation at most once per parallel batch and skips it when a sibling has an active Consult or has failed', async () => {
        // Multiple Success-remapped Chat siblings trigger only ONE ValidateChatNextStep call
        {
            const { helper, ctx, params, alpha, beta, gamma, validateChatSpy } = buildIsolatedHelperContext({
                chatHandlingOption: 'Success',
                depth: 0,
                validateChatNextStep: async (_p, step) => ({
                    ...step,
                    step: 'Retry',
                    terminate: false,
                    retryInstructions: 'Final payload validation failed: missing approvedSummary',
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
                const map: Record<string, { id: string; payload: Record<string, unknown> }> = {
                    ChildAlpha: { id: alpha.ID, payload: { a: 1 } },
                    ChildBeta: { id: beta.ID, payload: { b: 2 } },
                    ChildGamma: { id: gamma.ID, payload: { c: 3 } },
                };
                const entry = map[req.name];
                return makeSubAgentChatResult({
                    runId: `bbbbbbbb-2222-4000-8000-${entry.id.slice(-12)}`,
                    agentId: entry.id,
                    agentName: req.name,
                    message: `${req.name} needs review`,
                    payload: entry.payload,
                });
            });

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [
                    { name: 'ChildAlpha', message: 'Task A', terminateAfter: false },
                    { name: 'ChildBeta', message: 'Task B', terminateAfter: false },
                    { name: 'ChildGamma', message: 'Task C', terminateAfter: false },
                ],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(validateChatSpy).toHaveBeenCalledTimes(1);
            expect(validateChatSpy.mock.calls[0][2]).toEqual({ a: 1, b: 2, c: 3 });
            expect(validateChatSpy.mock.calls[0][5]).toBe('Success');
            expect(nextStep.step).toBe('Retry');
            expect(nextStep.terminate).toBe(false);
            expect(nextStep.retryInstructions).toBe('Final payload validation failed: missing approvedSummary');
        }

        // Active in-cap Consult on ChildAlpha skips Success validation for RelatedGamma
        {
            const { helper, ctx, params, alpha, relatedGamma, validateChatSpy } = buildIsolatedHelperContext({
                chatHandlingOption: 'Consult',
                relatedChatHandlingOption: 'Success',
                maxSubAgentConsultRounds: 2,
                depth: 0,
                validateChatNextStep: async (_p, step) => ({
                    ...step,
                    step: 'Failed',
                    terminate: true,
                    message: 'Fail-mode validation must not run during active Consult',
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
                if (req.name === 'ChildAlpha') {
                    return makeSubAgentChatResult({
                        runId: 'bbbbbbbb-2222-4000-8000-000000000171',
                        agentId: alpha.ID,
                        agentName: alpha.Name,
                        message: 'Which region for Alpha?',
                        payload: { alphaPartial: true },
                    });
                }
                return makeSubAgentChatResult({
                    runId: 'cccccccc-2222-4000-8000-000000000172',
                    agentId: relatedGamma.ID,
                    agentName: relatedGamma.Name,
                    message: 'Gamma done',
                    payload: { gammaDone: true },
                });
            });

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [
                    { name: 'ChildAlpha', message: 'Run Alpha', terminateAfter: true },
                    { name: 'RelatedGamma', message: 'Run Gamma', terminateAfter: true },
                ],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(validateChatSpy).not.toHaveBeenCalled();
            expect(nextStep.step).toBe('Retry');
            expect(nextStep.terminate).toBe(false);
        }

        // Failed sibling skips Success validation so Fail-mode validation does not override non-terminating failure
        {
            const { helper, ctx, params, alpha, beta, validateChatSpy } = buildIsolatedHelperContext({
                chatHandlingOption: 'Success',
                depth: 0,
                validateChatNextStep: async (_p, step) => ({
                    ...step,
                    step: 'Failed',
                    terminate: true,
                    message: 'Fail-mode validation must not run when sibling failed',
                }),
            });

            ctx.Hooks.ExecuteSubAgent = vi.fn(async (_p, req) => {
                if (req.name === 'ChildAlpha') {
                    return {
                        success: false,
                        errorMessage: 'Transient upstream error',
                        payload: {},
                        agentRun: {
                            ID: 'bbbbbbbb-2222-4000-8000-000000000173',
                            AgentID: alpha.ID,
                            FinalStep: 'Failed',
                            ErrorMessage: 'Transient upstream error',
                            Steps: [],
                        } as unknown as MJAIAgentRunEntityExtended,
                    };
                }
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000174',
                    agentId: beta.ID,
                    agentName: beta.Name,
                    message: 'Beta ready',
                });
            });

            const nextStep = await helper.ExecuteParallelSubAgents(
                ctx,
                params,
                [
                    { name: 'ChildAlpha', message: 'Fetch A', terminateAfter: false },
                    { name: 'ChildBeta', message: 'Fetch B', terminateAfter: false },
                ],
                { step: 'Sub-Agent', terminate: false, newPayload: {} }
            );

            expect(validateChatSpy).not.toHaveBeenCalled();
            expect(nextStep.step).toBe('Failed');
            expect(nextStep.terminate).toBe(false);
        }
    });
});

// ============================================================================
// 2. End-to-end BaseAgent.Execute() loop tests for parallel sub-agent Chat
// ============================================================================

describe('Issue #6711: Parallel sub-agent Chat handling in BaseAgent.Execute() loop', () => {
    beforeEach(() => {
        harness = new ParallelChatHarness();
        vi.clearAllMocks();
    });

    it('resolvedOption = null with terminateAfter: true propagates Chat (AwaitingFeedback) and creates a feedback request at root depth', async () => {
        harness.agent.ChatHandlingOption = null;
        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
        const childB = registerChildSubAgent({ ID: CHILD_B_ID, Name: 'ChildBeta' });
        const form = {
            questions: [
                {
                    id: 'env',
                    label: 'Target Environment',
                    required: true,
                    type: { type: 'text' as const },
                },
            ],
        };

        harness.executeSubAgentHandler = async (_req, subAgent) => {
            if (subAgent.ID === childA.ID) {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000201',
                    agentId: childA.ID,
                    agentName: childA.Name,
                    message: 'Which environment should I deploy to?',
                    payload: { deployPlan: 'v1' },
                    responseForm: form,
                });
            }
            return makeSubAgentSuccessResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000202',
                agentId: childB.ID,
                agentName: childB.Name,
                payload: { lintPassed: true },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Running parallel deploy and lint',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'ChildAlpha', message: 'Deploy', terminateAfter: true },
                            { name: 'ChildBeta', message: 'Lint', terminateAfter: true },
                        ],
                    },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('AwaitingFeedback');
        expect(result.agentRun.FinalStep).toBe('Chat');
        expect(result.agentRun.Message).toBe('Which environment should I deploy to?');
        expect(result.responseForm).toEqual(form);
        expect(result.payload).toMatchObject({ deployPlan: 'v1', lintPassed: true });

        expect(harness.requests).toHaveLength(1);
        expect(harness.requests[0].IsSaved).toBe(true);
        expect(harness.requests[0].Request).toBe('Which environment should I deploy to?');
        expect(harness.requests[0].OriginatingAgentRunID).toBe(result.agentRun.ID);
    });

    it('resolvedOption = Failed (via relationship override) terminates parent with Failed even when terminateAfter: true', async () => {
        harness.agent.ChatHandlingOption = null;
        const { subAgent: related } = registerRelatedSubAgent({}, { ChatHandlingOption: 'Failed' });
        const childB = registerChildSubAgent({ ID: CHILD_B_ID, Name: 'ChildBeta' });

        harness.executeSubAgentHandler = async (_req, subAgent) => {
            if (subAgent.ID === related.ID) {
                return makeSubAgentChatResult({
                    runId: 'cccccccc-2222-4000-8000-000000000201',
                    agentId: related.ID,
                    agentName: related.Name,
                    message: 'Blocked waiting for user input',
                });
            }
            return makeSubAgentSuccessResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000203',
                agentId: childB.ID,
                agentName: childB.Name,
                payload: { betaOk: true },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Running parallel batch',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'RelatedGamma', message: 'Check compliance', terminateAfter: true },
                            { name: 'ChildBeta', message: 'Check lint', terminateAfter: true },
                        ],
                    },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(false);
        expect(result.agentRun.Status).toBe('Failed');
        expect(result.agentRun.FinalStep).toBe('Failed');
        expect(harness.requests).toHaveLength(0);
    });

    it('resolvedOption = Retry with terminateAfter: true continues to turn 2 with child question and completes', async () => {
        harness.agent.ChatHandlingOption = 'Retry';
        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });

        harness.executeSubAgentHandler = async () =>
            makeSubAgentChatResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000204',
                agentId: childA.ID,
                agentName: childA.Name,
                message: 'Should archived rows be included?',
                payload: { partial: true },
            });

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Running parallel with terminateAfter: true',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [{ name: 'ChildAlpha', message: 'Export rows', terminateAfter: true }],
                    },
                }),
            () =>
                llmEnvelope({
                    taskComplete: true,
                    message: 'Completed after handling child question',
                    payloadChangeRequest: { newElements: { finalized: true } },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(2);
        const turn2Messages = runner.Calls[1].conversationMessages ?? [];
        const summaryMsg = turn2Messages.find(
            (m) => typeof m.content === 'string' && m.content.startsWith('Parallel Sub-Agents Completed:')
        );
        expect(summaryMsg).toBeDefined();
        expect(String(summaryMsg?.content)).toContain('* Question: Should archived rows be included?');
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('Completed');
        expect(result.agentRun.FinalStep).toBe('Success');
        expect(result.payload).toMatchObject({ partial: true, finalized: true });
        expect(harness.requests).toHaveLength(0);
    });

    it('resolvedOption = Success with terminateAfter: false remaps Chat to Success and finishes Completed with merged payload', async () => {
        harness.agent.ChatHandlingOption = 'Success';
        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
        const childB = registerChildSubAgent({ ID: CHILD_B_ID, Name: 'ChildBeta' });

        harness.executeSubAgentHandler = async (_req, subAgent) => {
            if (subAgent.ID === childA.ID) {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000205',
                    agentId: childA.ID,
                    agentName: childA.Name,
                    message: 'Design ready for approval',
                    payload: { design: 'spec-v1' },
                });
            }
            return makeSubAgentSuccessResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000206',
                agentId: childB.ID,
                agentName: childB.Name,
                payload: { tests: 'passing' },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Running parallel design & tests',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'ChildAlpha', message: 'Write design', terminateAfter: false },
                            { name: 'ChildBeta', message: 'Run tests', terminateAfter: false },
                        ],
                    },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(1);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('Completed');
        expect(result.agentRun.FinalStep).toBe('Success');
        expect(result.agentRun.Message).toBe('Design ready for approval');
        expect(result.payload).toMatchObject({ design: 'spec-v1', tests: 'passing' });
        expect(harness.requests).toHaveLength(0);
    });

    it('resolvedOption = Consult when round > maxRounds escalates cleanly to AwaitingFeedback and creates a feedback request at root depth', async () => {
        harness.agent.ChatHandlingOption = 'Consult';
        harness.agent.MaxSubAgentConsultRounds = 1;
        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });

        let subCall = 0;
        harness.executeSubAgentHandler = async () => {
            subCall += 1;
            return makeSubAgentChatResult({
                runId: `bbbbbbbb-2222-4000-8000-00000000021${subCall}`,
                agentId: childA.ID,
                agentName: childA.Name,
                message: `Need human decision (round ${subCall})?`,
                payload: { roundSeen: subCall },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            (_p, idx) =>
                llmEnvelope({
                    taskComplete: false,
                    message: `Parallel consult turn ${idx + 1}`,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            {
                                name: 'ChildAlpha',
                                message: `Try ${idx + 1}`,
                                terminateAfter: true,
                            },
                        ],
                    },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        // Turn 1: round 1 <= 1 -> active Consult (parent continues despite terminateAfter: true)
        // Turn 2: round 2 > 1 -> over-cap escalation -> FinalStep: 'Chat', Status: 'AwaitingFeedback', 1 feedback request!
        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('AwaitingFeedback');
        expect(result.agentRun.FinalStep).toBe('Chat');
        expect(result.agentRun.Message).toBe('Need human decision (round 2)?');
        expect(harness.requests).toHaveLength(1);
        expect(harness.requests[0].IsSaved).toBe(true);
        expect(harness.requests[0].Request).toBe('Need human decision (round 2)?');
        expect(harness.requests[0].OriginatingAgentRunID).toBe(result.agentRun.ID);

        // Over-cap step persists OutputData.consult for reload on resume
        const subSteps = harness.steps.filter((s) => s.StepType === 'Sub-Agent');
        expect(subSteps).toHaveLength(2);
        const step2Output = JSON.parse(subSteps[1].OutputData ?? '{}') as { consult?: Record<string, unknown> };
        expect(step2Output.consult).toEqual({
            childRunId: 'bbbbbbbb-2222-4000-8000-000000000212',
            subAgentId: childA.ID,
            subAgentName: 'ChildAlpha',
            round: 2,
            question: 'Need human decision (round 2)?',
        });
    });

    it('relationship-level Consult over-cap escalation propagates Chat + RaiseFeedbackRequest even when parent ChatHandlingOption is Failed', async () => {
        harness.agent.ChatHandlingOption = 'Failed';
        harness.agent.MaxSubAgentConsultRounds = 1;
        const { subAgent: related } = registerRelatedSubAgent({}, { ChatHandlingOption: 'Consult' });

        let subCall = 0;
        harness.executeSubAgentHandler = async () => {
            subCall += 1;
            return makeSubAgentChatResult({
                runId: `cccccccc-2222-4000-8000-00000000022${subCall}`,
                agentId: related.ID,
                agentName: related.Name,
                message: `Related consult question (round ${subCall})?`,
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            (_p, idx) =>
                llmEnvelope({
                    taskComplete: false,
                    message: `Related parallel consult turn ${idx + 1}`,
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            {
                                name: 'RelatedGamma',
                                message: `Try ${idx + 1}`,
                                terminateAfter: true,
                            },
                        ],
                    },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('AwaitingFeedback');
        expect(result.agentRun.FinalStep).toBe('Chat');
        expect(result.agentRun.Message).toBe('Related consult question (round 2)?');
        expect(harness.requests).toHaveLength(1);
        expect(harness.requests[0].IsSaved).toBe(true);
    });

    it('preserves modified newPayload from subclass validateChatNextStep (Chat) and validateSuccessNextStep (remapped Success)', async () => {
        // Part 1: Chat step normalized by subclass validateChatNextStep (mirrors QueryBuilderAgent)
        {
            class FormattingChatAgent extends HarnessAgent {
                protected override async validateChatNextStep<P>(
                    params: ExecuteAgentParams,
                    nextStep: BaseAgentNextStep<P>,
                    currentPayload: P,
                    agentRun: MJAIAgentRunEntityExtended,
                    currentStep: MJAIAgentRunStepEntityExtended,
                    chatHandlingOption?: MJAIAgentEntity['ChatHandlingOption']
                ): Promise<BaseAgentNextStep<P>> {
                    const baseResult = await super.validateChatNextStep(
                        params,
                        nextStep,
                        currentPayload,
                        agentRun,
                        currentStep,
                        chatHandlingOption
                    );
                    if (baseResult.step !== 'Chat') {
                        return baseResult;
                    }
                    const raw = (baseResult.newPayload ?? currentPayload) as Record<string, unknown>;
                    return {
                        ...baseResult,
                        newPayload: {
                            ...raw,
                            sql: typeof raw.sql === 'string' ? raw.sql.toUpperCase() : raw.sql,
                            formattedByValidator: true,
                        } as P,
                    };
                }
            }

            harness.agent.ChatHandlingOption = null;
            const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
            harness.executeSubAgentHandler = async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000231',
                    agentId: childA.ID,
                    agentName: childA.Name,
                    message: 'Should I run this query?',
                    payload: { sql: 'select * from orders' },
                });

            const { agent, flushSteps } = makeAgent(
                [
                    () =>
                        llmEnvelope({
                            taskComplete: false,
                            message: 'Delegating via parallel subAgents array',
                            nextStep: {
                                type: 'Sub-Agent',
                                subAgents: [{ name: 'ChildAlpha', message: 'Draft SQL', terminateAfter: true }],
                            },
                        }),
                ],
                new FormattingChatAgent()
            );

            const result = await agent.Execute(makeParams({ payload: {} }));
            await flushSteps();

            expect(result.success).toBe(true);
            expect(result.agentRun.FinalStep).toBe('Chat');
            expect(result.agentRun.Status).toBe('AwaitingFeedback');
            expect(result.payload).toEqual({
                sql: 'SELECT * FROM ORDERS',
                formattedByValidator: true,
            });
        }

        // Part 2: Chat remapped to Success modified by subclass validateSuccessNextStep (mirrors AgentArchitectAgent)
        {
            harness = new ParallelChatHarness();
            class AutoCorrectingSuccessAgent extends HarnessAgent {
                protected override async validateSuccessNextStep<P>(
                    params: ExecuteAgentParams,
                    nextStep: BaseAgentNextStep<P>,
                    currentPayload: P,
                    agentRun: MJAIAgentRunEntityExtended,
                    currentStep: MJAIAgentRunStepEntityExtended
                ): Promise<BaseAgentNextStep<P>> {
                    const baseResult = await super.validateSuccessNextStep(
                        params,
                        nextStep,
                        currentPayload,
                        agentRun,
                        currentStep
                    );
                    if (baseResult.step !== 'Success') {
                        return baseResult;
                    }
                    const raw = (baseResult.newPayload ?? currentPayload) as Record<string, unknown>;
                    return {
                        ...baseResult,
                        newPayload: {
                            ...raw,
                            correctedSpec: true,
                        } as P,
                    };
                }
            }

            harness.agent.ChatHandlingOption = 'Success';
            const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
            harness.executeSubAgentHandler = async () =>
                makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000232',
                    agentId: childA.ID,
                    agentName: childA.Name,
                    message: 'Draft spec ready',
                    payload: { specVersion: 1 },
                });

            const { agent, flushSteps } = makeAgent(
                [
                    () =>
                        llmEnvelope({
                            taskComplete: false,
                            message: 'Delegating via parallel subAgents array',
                            nextStep: {
                                type: 'Sub-Agent',
                                subAgents: [{ name: 'ChildAlpha', message: 'Draft spec', terminateAfter: false }],
                            },
                        }),
                ],
                new AutoCorrectingSuccessAgent()
            );

            const result = await agent.Execute(makeParams({ payload: {} }));
            await flushSteps();

            expect(result.success).toBe(true);
            expect(result.agentRun.FinalStep).toBe('Success');
            expect(result.agentRun.Status).toBe('Completed');
            expect(result.payload).toEqual({
                specVersion: 1,
                correctedSpec: true,
            });
        }
    });

    it('three parallel Success-remapped Chat children under Retry-mode FinalPayloadValidation consume only 1 retry and allow turn 2 recovery', async () => {
        harness.agent.ChatHandlingOption = 'Success';
        harness.agent.FinalPayloadValidation = JSON.stringify({
            approvedSummary: 'string',
        });
        harness.agent.FinalPayloadValidationMode = 'Retry';
        harness.agent.FinalPayloadValidationMaxRetries = 3;

        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
        const childB = registerChildSubAgent({ ID: CHILD_B_ID, Name: 'ChildBeta' });
        const childC = registerChildSubAgent({ ID: CHILD_C_ID, Name: 'ChildGamma' });

        harness.executeSubAgentHandler = async (_req, subAgent) => {
            if (subAgent.ID === childA.ID) {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000241',
                    agentId: childA.ID,
                    agentName: childA.Name,
                    message: 'Alpha draft ready',
                    payload: { a: 1 },
                });
            }
            if (subAgent.ID === childB.ID) {
                return makeSubAgentChatResult({
                    runId: 'bbbbbbbb-2222-4000-8000-000000000242',
                    agentId: childB.ID,
                    agentName: childB.Name,
                    message: 'Beta draft ready',
                    payload: { b: 2 },
                });
            }
            return makeSubAgentChatResult({
                runId: 'bbbbbbbb-2222-4000-8000-000000000243',
                agentId: childC.ID,
                agentName: childC.Name,
                message: 'Gamma draft ready',
                payload: { c: 3 },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Dispatching three parallel sub-agents',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'ChildAlpha', message: 'Draft A', terminateAfter: false },
                            { name: 'ChildBeta', message: 'Draft B', terminateAfter: false },
                            { name: 'ChildGamma', message: 'Draft C', terminateAfter: false },
                        ],
                    },
                }),
            () =>
                llmEnvelope({
                    taskComplete: true,
                    message: 'Added required approvedSummary after validation retry',
                    payloadChangeRequest: { newElements: { approvedSummary: 'All sections verified' } },
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(runner.Calls).toHaveLength(2);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('Completed');
        expect(result.agentRun.FinalStep).toBe('Success');
        expect(result.payload).toMatchObject({
            a: 1,
            b: 2,
            c: 3,
            approvedSummary: 'All sections verified',
        });
    });

    it('sibling active in-cap Consult is not ended by Fail-mode FinalPayloadValidation from a Success-remapped sibling', async () => {
        harness.agent.ChatHandlingOption = 'Consult';
        harness.agent.MaxSubAgentConsultRounds = 2;
        harness.agent.FinalPayloadValidation = JSON.stringify({
            alphaAnswer: 'string',
            betaAnswer: 'string',
        });
        harness.agent.FinalPayloadValidationMode = 'Fail';

        const childA = registerChildSubAgent({ ID: CHILD_A_ID, Name: 'ChildAlpha' });
        const { subAgent: related } = registerRelatedSubAgent({}, { ChatHandlingOption: 'Success' });

        const consultChildRunId = 'bbbbbbbb-2222-4000-8000-000000000251';
        let alphaCalls = 0;
        harness.executeSubAgentHandler = async (req, subAgent) => {
            if (subAgent.ID === childA.ID) {
                alphaCalls += 1;
                if (alphaCalls === 1) {
                    return makeSubAgentChatResult({
                        runId: consultChildRunId,
                        agentId: childA.ID,
                        agentName: childA.Name,
                        message: 'Which region should Alpha analyze?',
                        payload: { alphaPartial: true },
                    });
                }
                expect(req.resumeRunId).toBe(consultChildRunId);
                return makeSubAgentSuccessResult({
                    runId: consultChildRunId,
                    agentId: childA.ID,
                    agentName: childA.Name,
                    payload: { alphaPartial: true, alphaAnswer: 'us-east-1' },
                });
            }
            return makeSubAgentChatResult({
                runId: 'cccccccc-2222-4000-8000-000000000252',
                agentId: related.ID,
                agentName: related.Name,
                message: 'Related work ready',
                payload: { betaAnswer: 'complete' },
            });
        };

        const { agent, runner, flushSteps } = makeAgent([
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Dispatching Consult child alongside Success-remapped related sibling',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgents: [
                            { name: 'ChildAlpha', message: 'Analyze region', terminateAfter: false },
                            { name: 'RelatedGamma', message: 'Compute beta', terminateAfter: false },
                        ],
                    },
                }),
            () =>
                llmEnvelope({
                    taskComplete: false,
                    message: 'Answering ChildAlpha consult question',
                    nextStep: {
                        type: 'Sub-Agent',
                        subAgent: {
                            name: 'ChildAlpha',
                            message: 'Use us-east-1',
                            resumeRunId: consultChildRunId,
                            terminateAfter: false,
                        },
                    },
                }),
            () =>
                llmEnvelope({
                    taskComplete: true,
                    message: 'Both sub-agents finished with complete payload',
                }),
        ]);

        const result = await agent.Execute(makeParams({ payload: {} }));
        await flushSteps();

        expect(alphaCalls).toBe(2);
        expect(runner.Calls).toHaveLength(3);
        expect(result.success).toBe(true);
        expect(result.agentRun.Status).toBe('Completed');
        expect(result.agentRun.FinalStep).toBe('Success');
        expect(result.payload).toMatchObject({
            alphaPartial: true,
            betaAnswer: 'complete',
            alphaAnswer: 'us-east-1',
        });
    });
});
