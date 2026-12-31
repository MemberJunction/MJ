/**
 * End-to-end verification of MJ's non-blocking AIAgentRun persistence, deferred child-tree flush,
 * in-memory ParentRunID child token roll-up, and isNewConversation fast-paths on a real BaseAgent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { EntitySaveOptions, IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    AIPromptParams,
    AIPromptRunResult,
    BaseAgentNextStep,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentTypeEntity,
    MJAIPromptEntityExtended,
    MJAIPromptRunEntityExtended,
} from '@memberjunction/ai-core-plus';
import { ActionEngineServer } from '@memberjunction/actions';
import { AIEngine } from '@memberjunction/aiengine';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { SearchEngineBase } from '@memberjunction/core-entities';
import { BaseAgent } from '../base-agent';
import { AgentDataPreloader } from '../AgentDataPreloader';
import { ActiveAgentRunTreeRegistry } from '../AgentRunPersistenceCoordinator';
import { BaseAgentType } from '../agent-types/base-agent-type';
import { PriorTurnToolResultCache } from '../prior-turn-tool-result-cache';

const AGENT_TYPE_ID = '10000000-0000-0000-0000-000000000001';
const ROOT_AGENT_ID = '10000000-0000-0000-0000-000000000002';
const CHILD_AGENT_ID = '10000000-0000-0000-0000-000000000003';
const PROMPT_ID = '10000000-0000-0000-0000-000000000004';
const USER_ID = '10000000-0000-0000-0000-000000000005';
const CONV_ID = '10000000-0000-0000-0000-000000000006';

interface TimelineEvent {
    atMs: number;
    event: string;
}

class SimulatedSqlEntity {
    public ID = '';
    public IsSaved = false;
    public Status = 'Running';
    public Success: boolean | null = null;
    public StartedAt: Date | null = null;
    public CompletedAt: Date | null = null;
    public AgentID = '';
    public ParentRunID: string | null = null;
    public AgentRunID = '';
    public StepNumber = 0;
    public StepType = '';
    public StepName = '';
    public TargetID: string | null = null;
    public TargetLogID: string | null = null;
    public ParentID: string | null = null;
    public FinalStep: string | null = null;
    public Message: string | null = null;
    public FinalPayload: string | null = null;
    public FinalPayloadObject: unknown = null;
    public ErrorMessage: string | null = null;
    public CancellationReason: string | null = null;
    public PlanMode = false;
    public TotalPromptIterations = 0;
    public Data: string | null = null;
    public TotalTokensUsed = 0;
    public TotalPromptTokensUsed = 0;
    public TotalCompletionTokensUsed = 0;
    public TotalCacheReadTokensUsed = 0;
    public TotalCacheWriteTokensUsed = 0;
    public TotalCost = 0;
    public Steps: SimulatedSqlEntity[] = [];
    public PromptRun: unknown = null;
    public SubAgentRun: unknown = null;
    public LatestResult: { CompleteMessage: string } = { CompleteMessage: '' };
    public saveCalls = 0;

    constructor(
        private readonly kind: 'run' | 'step',
        private readonly assignedId: string,
        private readonly sqlRttMs: number,
        private readonly t0: number,
        private readonly timeline: TimelineEvent[],
        private readonly committedIds: Set<string>,
        private readonly fkErrors: string[],
    ) {}

    public NewRecord(): boolean {
        this.ID = this.assignedId;
        this.IsSaved = false;
        return true;
    }

    public async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.saveCalls++;
        const op = this.IsSaved || options?.IgnoreDirtyState ? 'update' : 'insert';
        this.timeline.push({
            atMs: Date.now() - this.t0,
            event: `${this.kind}:${this.ID}:${op}:start`,
        });

        // Verify real SQL foreign-key invariants at INSERT start time!
        if (op === 'insert') {
            if (this.kind === 'run' && this.ParentRunID && !this.committedIds.has(this.ParentRunID)) {
                this.fkErrors.push(`FK_AIAgentRun_ParentRunID violated: child ${this.ID} inserted before parent ${this.ParentRunID}`);
            }
            if (this.kind === 'step' && this.AgentRunID && !this.committedIds.has(this.AgentRunID)) {
                this.fkErrors.push(`FK_AIAgentRunStep_AgentRunID violated: step ${this.ID} inserted before run ${this.AgentRunID}`);
            }
        }

        if (this.sqlRttMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, this.sqlRttMs));
        }

        if (op === 'insert') {
            this.committedIds.add(this.ID);
            this.IsSaved = true;
            // Simulate BaseEntity.finalizeSave reloading inserted 'Running' state on an INSERT
            if (this.kind === 'run') {
                this.Status = 'Running';
            }
        }

        this.timeline.push({
            atMs: Date.now() - this.t0,
            event: `${this.kind}:${this.ID}:${op}:end:${this.Status}`,
        });
        return true;
    }
}

class FastPromptAgent extends BaseAgent {
    public llmStartedAtMs = -1;
    public skillQueriesCount = 0;
    public priorTurnQueriesCount = 0;
    public stoppedRunQueriesCount = 0;

    constructor(
        private readonly opts: {
            t0: number;
            timeline: TimelineEvent[];
            llmDelayMs: number;
            promptTokens: number;
            completionTokens: number;
            cost: number;
            onDuringPrompt?: (run: MJAIAgentRunEntityExtended) => Promise<void>;
        },
    ) {
        super();
    }

    protected override async executePrompt(_promptParams: AIPromptParams): Promise<AIPromptRunResult> {
        this.llmStartedAtMs = Date.now() - this.opts.t0;
        this.opts.timeline.push({
            atMs: this.llmStartedAtMs,
            event: `llm:${this.AgentRun?.ID}:start`,
        });

        if (this.opts.onDuringPrompt && this.AgentRun) {
            await this.opts.onDuringPrompt(this.AgentRun);
        }

        if (this.opts.llmDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, this.opts.llmDelayMs));
        }

        const totalTokens = this.opts.promptTokens + this.opts.completionTokens;
        const promptRun = {
            ID: `prompt-run-${this.AgentRun?.ID}`,
            TokensPromptRollup: this.opts.promptTokens,
            TokensCompletionRollup: this.opts.completionTokens,
            TokensUsedRollup: totalTokens,
            TokensCacheReadRollup: 0,
            TokensCacheWriteRollup: 0,
            TotalCost: this.opts.cost,
        } as unknown as MJAIPromptRunEntityExtended;

        this.opts.timeline.push({
            atMs: Date.now() - this.opts.t0,
            event: `llm:${this.AgentRun?.ID}:end`,
        });

        return {
            success: true,
            promptRun,
            rawResult: '{"ok":true}',
            result: { ok: true },
            executionTimeMS: this.opts.llmDelayMs,
            tokensUsed: totalTokens,
            combinedTokensUsed: totalTokens,
        } as unknown as AIPromptRunResult;
    }

    protected override async preparePromptParams(): Promise<AIPromptParams> {
        return {
            prompt: { ID: PROMPT_ID, Name: 'Test Prompt', Status: 'Active' } as unknown as MJAIPromptEntityExtended,
            conversationMessages: [{ role: 'user', content: 'hi' }],
        } as unknown as AIPromptParams;
    }

    protected override async determineNextStep<P>(): Promise<BaseAgentNextStep<P>> {
        return {
            step: 'Success',
            terminate: true,
            message: 'done',
            previousPayload: {} as P,
            newPayload: {} as P,
        };
    }

    protected override async loadConversationSkillIDs(params: ExecuteAgentParams): Promise<string[]> {
        if (!params.isNewConversation) {
            this.skillQueriesCount++;
        }
        return super.loadConversationSkillIDs(params);
    }
}

function makeFakeAgentEntity(id: string, name: string): MJAIAgentEntityExtended {
    return {
        ID: id,
        Name: name,
        Status: 'Active',
        TypeID: AGENT_TYPE_ID,
        DriverClass: 'FastPromptAgent',
        InjectNotes: false,
        InjectExamples: false,
        RequirePlanMode: false,
        SupportsPlanMode: false,
    } as unknown as MJAIAgentEntityExtended;
}

describe('BaseAgent async AIAgentRun persistence & tree roll-up', () => {
    const contextUser = { ID: USER_ID, Email: 'tester@example.com', Name: 'Tester', UserRoles: [] } as unknown as UserInfo;

    beforeEach(() => {
        PriorTurnToolResultCache.Instance.Clear();
        vi.spyOn(AIAgentPermissionHelper, 'HasPermission').mockResolvedValue(true);
        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'AgentTypes', 'get').mockReturnValue([
            { ID: AGENT_TYPE_ID, Name: 'Loop', SystemPromptID: null, AgentPromptPlaceholder: null } as unknown as MJAIAgentTypeEntity,
        ]);
        vi.spyOn(AIEngine.Instance, 'AgentPrompts', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'AgentActions', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'ResolveAgentStorageAccountID').mockReturnValue(null);
        vi.spyOn(AgentDataPreloader.Instance, 'PreloadAgentData').mockResolvedValue({
            data: {},
            context: {},
            payload: {},
            loadedSources: [],
            failedSources: [],
        });
        vi.spyOn(SearchEngineBase.Instance, 'HasActiveAgentScopes').mockResolvedValue(false);
        vi.spyOn(BaseAgentType, 'GetAgentTypeInstance').mockResolvedValue({
            RequiresAgentLevelPrompts: false,
            InitializeAgentTypeState: vi.fn(async () => ({})),
            DetermineInitialStep: vi.fn(async () => null),
            DescribeExecutionRouting: vi.fn(() => null),
            GetPromptForStep: vi.fn(async () => ({ ID: PROMPT_ID, Name: 'Test Prompt' })),
        } as unknown as BaseAgentType);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('awaits root AIAgentRun INSERT synchronously, runs child INSERTs async with strict FK ordering, returns children in 0ms DB wait, rolls up action-child tokens in memory, and commits full tree before root returns', async () => {
        const sqlRttMs = 45;
        const t0 = Date.now();
        const timeline: TimelineEvent[] = [];
        const committedIds = new Set<string>();
        const fkErrors: string[] = [];
        const allRuns: SimulatedSqlEntity[] = [];
        const allSteps: SimulatedSqlEntity[] = [];

        let runSeq = 0;
        let stepSeq = 0;
        const runViewCalls: string[] = [];
        const provider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                runViewCalls.push(params.EntityName);
                if (params.EntityName === "MJ: Conversations") {
                    return { Success: true, Results: [{ ID: CONV_ID, CapabilityEnvelopeJSON: null }] };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: AI Agent Runs') {
                    const id = `00000000-0000-0000-0000-0000000000a${++runSeq}`;
                    const e = new SimulatedSqlEntity('run', id, sqlRttMs, t0, timeline, committedIds, fkErrors);
                    allRuns.push(e);
                    return e;
                }
                if (entityName === 'MJ: AI Agent Run Steps') {
                    const id = `00000000-0000-0000-0000-0000000000b${++stepSeq}`;
                    const e = new SimulatedSqlEntity('step', id, sqlRttMs, t0, timeline, committedIds, fkErrors);
                    allSteps.push(e);
                    return e;
                }
                throw new Error(`Unexpected entity in test: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        let childReturnElapsedMs = 0;
        let childCommittedAtChildReturn = false;
        let reviewLlmStartedAtMs = -1;
        let reviewRunId = '';

        // Root agent simulates KoalaAgent launching 2 parallel helper agents (TOPIC + INPUTKEYWORDS)
        // followed by 1 sequential helper agent (REVIEWCONTENT) via action-like parentRun calls.
        const rootAgent = new FastPromptAgent({
            t0,
            timeline,
            llmDelayMs: 10,
            promptTokens: 500,
            completionTokens: 100,
            cost: 0.006,
            onDuringPrompt: async (parentRun) => {
                const runChild = async (name: string, delayMs: number, promptTokens: number, completionTokens: number, cost: number) => {
                    const child = new FastPromptAgent({
                        t0,
                        timeline,
                        llmDelayMs: delayMs,
                        promptTokens,
                        completionTokens,
                        cost,
                    });
                    const res = await child.Execute({
                        agent: makeFakeAgentEntity(CHILD_AGENT_ID, name),
                        conversationMessages: [{ role: 'user', content: name }],
                        contextUser,
                        parentRun,
                        parentDepth: 0,
                        provider,
                        inputArtifacts: [],
                    });
                    if (name === 'REVIEWCONTENT') {
                        reviewLlmStartedAtMs = child.llmStartedAtMs;
                        reviewRunId = res.agentRun.ID;
                    }
                    return res;
                };

                // Parallel TOPIC + INPUTKEYWORDS
                await Promise.all([
                    runChild('TOPIC', 25, 200, 50, 0.002),
                    runChild('INPUTKEYWORDS', 25, 150, 50, 0.001),
                ]);

                // Sequential REVIEWCONTENT — measure how fast child.Execute returns vs its SQL RTT
                const tChildStart = Date.now();
                const reviewResult = await runChild('REVIEWCONTENT', 10, 300, 100, 0.004);
                childReturnElapsedMs = Date.now() - tChildStart;
                const reviewEntity = allRuns.find((r) => r.ID === reviewResult.agentRun.ID)!;
                childCommittedAtChildReturn = reviewEntity.Status === 'Completed' && reviewEntity.saveCalls >= 2;
            },
        });

        const result = await rootAgent.Execute({
            agent: makeFakeAgentEntity(ROOT_AGENT_ID, 'Koala'),
            conversationMessages: [{ role: 'user', content: 'test' }],
            conversationId: CONV_ID,
            isNewConversation: true,
            contextUser,
            provider,
            inputArtifacts: [],
        });

        expect(result.success).toBe(true);
        // 1. ZERO foreign-key violations across 4 agent runs + 8 steps!
        expect(fkErrors).toEqual([]);

        // 2. Root run awaited its initial INSERT synchronously before starting its LLM call (durable + fail-fast)
        const rootInsertEnd = timeline.find((e) => e.event.startsWith(`run:${allRuns[0].ID}:insert:end`))!;
        expect(rootAgent.llmStartedAtMs).toBeGreaterThanOrEqual(rootInsertEnd.atMs);

        // 3. Child REVIEWCONTENT started its LLM BEFORE its AIAgentRun INSERT finished AND returned in < 1 SQL RTT
        const reviewInsertEnd = timeline.find((e) => e.event.startsWith(`run:${reviewRunId}:insert:end`))!;
        expect(reviewLlmStartedAtMs).toBeLessThan(reviewInsertEnd.atMs);
        expect(childReturnElapsedMs).toBeLessThan(sqlRttMs);
        expect(childCommittedAtChildReturn).toBe(false);

        // 4. By the time root Execute() returned, ALL 4 agent runs (root + 3 children) were fully saved as 'Completed'
        expect(allRuns).toHaveLength(4);
        for (const run of allRuns) {
            expect(run.IsSaved).toBe(true);
            expect(run.Status).toBe('Completed');
            expect(run.saveCalls).toBe(2); // INSERT + terminal UPDATE
        }

        // 5. All action-started child runs rolled up natively into root's totals with ZERO DB queries!
        // Root (600) + TOPIC (250) + INPUTKEYWORDS (200) + REVIEWCONTENT (400) = 1450 tokens; cost = 0.013
        expect(result.agentRun.TotalTokensUsed).toBe(1450);
        expect(result.agentRun.TotalPromptTokensUsed).toBe(1150);
        expect(result.agentRun.TotalCompletionTokensUsed).toBe(300);
        expect(result.agentRun.TotalCost).toBeCloseTo(0.013, 6);

        // 6. Registry is completely cleaned up after root exits
        for (const run of allRuns) {
            expect(ActiveAgentRunTreeRegistry.Instance.Find(run.ID)).toBeUndefined();
        }

        // 7. isNewConversation: true skipped prior-turn RunView queries on MJ: Conversation Skills and MJ: AI Agent Runs
        expect(runViewCalls).not.toContain('MJ: Conversation Skills');
        expect(runViewCalls).not.toContain('MJ: AI Agent Runs');
    });

    it('fails fast when root AIAgentRun initial INSERT returns false (root durability guarantee)', async () => {
        const provider = {
            RunView: vi.fn(async (params?: { EntityName?: string }) => (
                params?.EntityName === "MJ: Conversations"
                    ? { Success: true, Results: [{ ID: CONV_ID, CapabilityEnvelopeJSON: null }] }
                    : { Success: true, Results: [] }
            )),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: AI Agent Runs') {
                    return {
                        ID: '',
                        Status: 'Running',
                        Steps: [],
                        LatestResult: { CompleteMessage: 'DB write permission denied' },
                        NewRecord() {
                            this.ID = '00000000-0000-0000-0000-0000000000f1';
                            return true;
                        },
                        Save: vi.fn(async () => false),
                    };
                }
                throw new Error(`Unexpected entity in fail-fast test: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const rootAgent = new FastPromptAgent({
            t0: Date.now(),
            timeline: [],
            llmDelayMs: 5,
            promptTokens: 100,
            completionTokens: 20,
            cost: 0.001,
        });

        const result = await rootAgent.Execute({
            agent: makeFakeAgentEntity(ROOT_AGENT_ID, 'Koala'),
            conversationMessages: [{ role: 'user', content: 'test' }],
            contextUser,
            provider,
            inputArtifacts: [],
        });

        expect(result.success).toBe(false);
        // LLM never started because root INSERT failed fast
        expect(rootAgent.llmStartedAtMs).toBe(-1);
        expect(ActiveAgentRunTreeRegistry.Instance.Find('00000000-0000-0000-0000-0000000000f1')).toBeUndefined();
    });
});
