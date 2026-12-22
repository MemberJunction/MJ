import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityInfo, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { DecisionResult, type DecisionAnswer } from '@memberjunction/ai';
import {
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
    type AgentConfiguration,
    type BaseAgentNextStep,
    type DecisionAnsweringModel,
    type ExecuteAgentParams
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIDecisionRunResult } from '@memberjunction/ai-prompts';
import { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { MemoryManagerAgent } from '../memory-manager-agent';
import { AgentDecisionService, type AgentDecisionAskParams } from '../AgentDecisionService';
import * as MemoryNoteGate from '../memory-note-gate';
import { FormatMemoryNoteExcerpt, MEMORY_NOTE_MAX_EXCERPT_CHARS } from '../memory-note-gate';
import { ServeDecisionCalibrations, ShippedAgentCalibrations } from './helpers/shipped-decision-calibrations';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogStatusEx: vi.fn()
    };
});

// ─── Fixtures ────────────────────────────────────────────────────────────────────────────────────

/** A candidate note, in the shape the extraction prompt returns it. */
interface NoteShape {
    type: 'Preference' | 'Constraint' | 'Context' | 'Example' | 'Issue';
    content: string;
    confidence: number;
    scopeLevel?: 'global' | 'company' | 'user';
    sourceConversationId?: string;
}

/** A conversation thread, in the shape extraction reads it. */
interface ThreadShape {
    conversationId: string;
    messages: Array<{ id: string; role: string; message: string; createdAt: Date; rating: number | null; ratingComment: string | null }>;
}

const CONVERSATION_A = 'aaaaaaaa-1111-4000-8000-000000000001';
const CONVERSATION_B = 'aaaaaaaa-1111-4000-8000-000000000002';

function thread(conversationId: string, turns: Array<[string, string]>): ThreadShape {
    return {
        conversationId,
        messages: turns.map(([role, message], i) => ({ id: `${conversationId}-${i}`, role, message, createdAt: new Date(0), rating: null, ratingComment: null }))
    };
}

/** An EntityInfo with just the named fields: enough for an entity object to hold them without a database. */
function entityInfo(name: string, fields: string[]): EntityInfo {
    return new EntityInfo({ Name: name, Fields: fields.map(field => ({ Name: field, Type: 'nvarchar', IsPrimaryKey: field === 'ID' })) });
}

const STEP_FIELDS = ['ID', 'AgentRunID', 'StepNumber', 'StepType', 'StepName', 'Status', 'StartedAt', 'CompletedAt', 'Success', 'ErrorMessage', 'TargetID', 'TargetLogID', 'InputData', 'OutputData'];

/** A run step that saves nowhere. */
class UnsavedStep extends MJAIAgentRunStepEntityExtended {
    public override async Save(): Promise<boolean> {
        return true;
    }
}

function agentRun(): MJAIAgentRunEntityExtended {
    const run = new MJAIAgentRunEntityExtended(entityInfo('MJ: AI Agent Runs', ['ID', 'AgentID']));
    run.ID = 'aaaaaaaa-2222-4000-8000-000000000001';
    run.AgentID = 'aaaaaaaa-2222-4000-8000-000000000002';
    return run;
}

/** The decision call's own prompt run, which carries its cost and tokens. */
function decisionPromptRun(): MJAIPromptRunEntity {
    const run = new MJAIPromptRunEntity(entityInfo('MJ: AI Prompt Runs', ['ID', 'TotalCost', 'TokensUsedRollup']));
    run.ID = 'aaaaaaaa-3333-4000-8000-000000000001';
    run.TotalCost = 0.0004;
    run.TokensUsedRollup = 180;
    return run;
}

/** Replies to every decision with `reply`, and records what it was asked. */
class ScriptedDecisionService extends AgentDecisionService {
    public readonly Calls: AgentDecisionAskParams[] = [];

    constructor(private readonly reply: (args: AgentDecisionAskParams) => AIDecisionRunResult) {
        super();
    }

    public override async Ask(args: AgentDecisionAskParams): Promise<AIDecisionRunResult> {
        this.Calls.push(args);
        return this.reply(args);
    }
}

/** Jev at the version the memory-note calibration was fitted on. */
const JEV: DecisionAnsweringModel = { ModelName: 'Jev', ResolvedModel: 'typesafe/jev-1.13-20260917' };

/**
 * A successful decision answering each question key with its probability, from the given model: the
 * MJ decision model on `modelInfo`, the model its driver resolved on `DecisionResult`.
 */
function answered(model: DecisionAnsweringModel, probabilities: Record<string, number>, promptRun?: MJAIPromptRunEntity): AIDecisionRunResult {
    const Answers: Record<string, DecisionAnswer> = {};
    for (const [key, probability] of Object.entries(probabilities)) {
        Answers[key] = { Kind: 'Likelihood', Probability: probability };
    }
    const driverResult = new DecisionResult(true, new Date(0), new Date(1));
    driverResult.Answers = Answers;
    driverResult.ResolvedModel = model.ResolvedModel ?? undefined;
    const modelName = model.ModelName ?? undefined;
    return { success: true, Answers, modelInfo: modelName ? { modelId: `model-${modelName}`, modelName } : undefined, DecisionResult: driverResult, promptRun };
}

/** The Memory Manager's log lines that name `text`. */
function loggedLines(text: string): string[] {
    return vi.mocked(LogStatus).mock.calls.map(call => String(call[0])).filter(line => line.includes(text));
}

/** The Memory Manager, with its run, its run steps and its decision service standing in for the database. */
class TestMemoryManagerAgent extends MemoryManagerAgent {
    public Run: MJAIAgentRunEntityExtended | null = null;
    public readonly CreatedSteps: MJAIAgentRunStepEntityExtended[] = [];

    public override get AgentRun(): MJAIAgentRunEntityExtended | null {
        return this.Run;
    }

    public SetDecisionService(service: AgentDecisionService): void {
        this._agentDecisionService = service;
    }

    /**
     * Turns the note gate on as a run that enables it does: `EnableDecisionGate`, and the master switch
     * for decision-model use in the run's prompt params, which `executeAgentInternal` reads as the run starts.
     */
    public TurnGateOn(): void {
        this.EnableDecisionGate = true;
        this['_runPromptParams'] = { decisionsEnabled: true };
    }

    public RunGate(notes: NoteShape[], threads: ThreadShape[], user: UserInfo, gateApplies: boolean = true): Promise<NoteShape[]> {
        return this.filterCandidateNotes(notes, threads, user, gateApplies);
    }

    /** The run itself, as `BaseAgent.Execute` starts it. */
    public RunExecute(params: ExecuteAgentParams): Promise<{ finalStep: BaseAgentNextStep<Record<string, unknown>>; stepCount: number }> {
        const config: AgentConfiguration = { success: true };
        return this.executeAgentInternal<Record<string, unknown>>(params, config);
    }

    /** As production: no step without a run. */
    protected override async createRunStep(stepType: 'Prompt' | 'Decision' | 'Validation', stepName: string): Promise<MJAIAgentRunStepEntityExtended | null> {
        if (!this.Run) {
            return null;
        }
        const step = new UnsavedStep(entityInfo('MJ: AI Agent Run Steps', STEP_FIELDS));
        step.ID = `aaaaaaaa-4444-4000-8000-${String(this.CreatedSteps.length + 1).padStart(12, '0')}`;
        step.AgentRunID = this.Run.ID;
        step.StepType = stepType;
        step.StepName = stepName;
        this.CreatedSteps.push(step);
        return step;
    }
}

/** The conversation excerpt of the state a decision was asked about. */
function excerptOf(call: AgentDecisionAskParams): string | undefined {
    const state = call.State;
    if (typeof state === 'string' || !('notes' in state)) {
        throw new Error('The gate asks about a note state');
    }
    const excerpt = state.conversationExcerpt;
    return typeof excerpt === 'string' ? excerpt : undefined;
}

// ─── Specs ───────────────────────────────────────────────────────────────────────────────────────

describe('MemoryManagerAgent - Decision Gate Integration', () => {
    const user = new UserInfo(null, { ID: 'aaaaaaaa-5555-4000-8000-000000000001', Email: 'test@example.com' });
    const oneThread = [thread(CONVERSATION_A, [['user', 'I prefer dark mode'], ['assistant', 'Understood']])];

    const sampleNotes: NoteShape[] = [
        { type: 'Preference', content: 'Prefers dark mode theme', confidence: 95 },
        { type: 'Constraint', content: 'Do not touch production DB', confidence: 85 },
        { type: 'Context', content: 'Short', confidence: 90 }, // content length < 10
        { type: 'Issue', content: 'Build failed on missing module', confidence: 70 }
    ];

    let agent: TestMemoryManagerAgent;

    beforeEach(() => {
        agent = new TestMemoryManagerAgent();
        // The engine serves the calibrations shipped in metadata/ai-models.
        ServeDecisionCalibrations(ShippedAgentCalibrations);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('has EnableDecisionGate true by default: the master switch alone decides whether it runs', () => {
        expect(agent.EnableDecisionGate).toBe(true);
    });

    it('allows toggling EnableDecisionGate via property setter', () => {
        agent.EnableDecisionGate = true;
        expect(agent.EnableDecisionGate).toBe(true);
        agent.EnableDecisionGate = false;
        expect(agent.EnableDecisionGate).toBe(false);
    });

    it('filters by self-confidence and length when EnableDecisionGate is false, even with the master switch on', async () => {
        agent.TurnGateOn();
        agent.EnableDecisionGate = false;
        const decisions = new ScriptedDecisionService(() => answered(JEV, {}));
        agent.SetDecisionService(decisions);

        const filtered = await agent.RunGate(sampleNotes, oneThread, user);

        // Kept: 95 and 85 (length >= 10). Dropped: "Short" by length, 70 by confidence (< 80).
        expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
        expect(decisions.Calls).toEqual([]);
    });

    it("never gates a failed run's corrective notes, which the gate was not measured on", async () => {
        agent.TurnGateOn();
        const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.01, n2: 0.01, n3: 0.99 }));
        agent.SetDecisionService(decisions);

        const filtered = await agent.RunGate(sampleNotes, oneThread, user, false);

        expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
        expect(decisions.Calls).toEqual([]);
    });

    it('falls back to the self-confidence filter when the decision call fails', async () => {
        agent.TurnGateOn();
        const decisions = new ScriptedDecisionService(() => ({ success: false, errorMessage: 'Rate limit exceeded', Answers: {} }));
        agent.SetDecisionService(decisions);

        const filtered = await agent.RunGate(sampleNotes, oneThread, user);

        expect(decisions.Calls).toHaveLength(1);
        expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
    });

    it.each<[string, DecisionAnsweringModel]>([
        ['a model with no calibration', { ModelName: 'uncalibrated-model-v1', ResolvedModel: 'vendor/uncalibrated-model-v1' }],
        ['Jev at another version', { ModelName: 'Jev', ResolvedModel: 'typesafe/jev-1.14-20261101' }],
        ['Jev with no resolved model reported', { ModelName: 'Jev' }],
        ['a model named constructor', { ModelName: 'constructor', ResolvedModel: 'constructor' }]
    ])('falls back to the confidence filter when %s answers', async (_label, model) => {
        agent.TurnGateOn();
        // Raw answers that would clear Jev's calibrated threshold for every note, n3 (self 70) included.
        const decisions = new ScriptedDecisionService(() => answered(model, { n1: 0.99, n2: 0.95, n3: 0.99 }));
        agent.SetDecisionService(decisions);

        const filtered = await agent.RunGate(sampleNotes, oneThread, user);

        expect(decisions.Calls).toHaveLength(1);
        // An uncalibrated model hasn't been shown to beat the self-reported confidence, so its
        // batch is filtered as it would be with the gate off: confidence >= 80 and length >= 10.
        expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
    });

    it('logs an uncalibrated answering model once, however many batches and runs it answers', async () => {
        // One note per call: the three notes that pass the length check make three batches per run.
        vi.spyOn(MemoryNoteGate, 'MemoryNotePromptQuestionCap').mockReturnValue(1);
        const model: DecisionAnsweringModel = { ModelName: 'Jev', ResolvedModel: 'typesafe/jev-1.13-logged-once' };
        const decisions = new ScriptedDecisionService(() => answered(model, { n1: 0.99 }));
        const secondRun = new TestMemoryManagerAgent();
        for (const run of [agent, secondRun]) {
            run.TurnGateOn();
            run.SetDecisionService(decisions);
        }

        await agent.RunGate(sampleNotes, oneThread, user);
        await agent.RunGate(sampleNotes, oneThread, user);
        await secondRun.RunGate(sampleNotes, oneThread, user);

        expect(decisions.Calls).toHaveLength(9);
        expect(loggedLines('typesafe/jev-1.13-logged-once')).toEqual([
            "Memory Manager: Jev (typesafe/jev-1.13-logged-once) has no memory-note calibration (use 'memory-note-gate' in its ModelConfiguration.Decision.Calibrations), so the decision gate falls back to the confidence filter for its batches"
        ]);
    });

    it('keeps the notes whose calibrated probability reaches the threshold when a calibrated model answers', async () => {
        agent.TurnGateOn();
        // After the length check: n1 "Prefers dark mode theme" (self 95), n2 "Do not touch production DB"
        // (self 85), n3 "Build failed on missing module" (self 70). Jev's raw 0.95 and 0.9 calibrate
        // above the threshold, its raw 0.6 well below it, so the gate overrides the self-report both ways.
        agent.SetDecisionService(new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 })));

        const filtered = await agent.RunGate(sampleNotes, oneThread, user);

        expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Build failed on missing module']);
    });

    it("cuts at Jev's shipped operating point: raw 0.85 is kept, raw 0.835 is not, whatever the self-report", async () => {
        agent.TurnGateOn();
        // Jev (A 3.6391, B -5.7059) reaches a calibrated 0.6 at a raw 0.8428: raw 0.85 calibrates to
        // 0.647 and raw 0.835 to 0.549. The self-report would have kept the second and dropped the first.
        const notes: NoteShape[] = [
            { type: 'Preference', content: 'Prefers weekly summaries', confidence: 70 },
            { type: 'Preference', content: 'Prefers metric units', confidence: 95 }
        ];
        agent.SetDecisionService(new ScriptedDecisionService(() => answered(JEV, { n1: 0.85, n2: 0.835 })));

        const filtered = await agent.RunGate(notes, oneThread, user);

        expect(filtered.map(n => n.content)).toEqual(['Prefers weekly summaries']);
    });

    it('keeps the self-reported rule for a note the calibrated model gave no usable answer for', async () => {
        agent.TurnGateOn();
        const notes: NoteShape[] = [
            { type: 'Preference', content: 'Prefers weekly summaries', confidence: 70 },
            { type: 'Preference', content: 'Prefers metric units', confidence: 95 },
            { type: 'Context', content: 'Works on the billing team', confidence: 70 }
        ];
        agent.SetDecisionService(new ScriptedDecisionService(() => answered(JEV, { n1: 0.95 })));

        const filtered = await agent.RunGate(notes, oneThread, user);

        // n1 by the gate; n2 and n3 unanswered, so the self-report keeps n2 (95) and drops n3 (70).
        expect(filtered.map(n => n.content)).toEqual(['Prefers weekly summaries', 'Prefers metric units']);
    });

    describe("the gate's cost counts toward the agent run", () => {
        it("adds the decision's step to the run's steps, carrying the decision's prompt run", async () => {
            agent.TurnGateOn();
            agent.Run = agentRun();
            const promptRun = decisionPromptRun();
            agent.SetDecisionService(new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.9, n3: 0.2 }, promptRun)));

            await agent.RunGate(sampleNotes, oneThread, user);

            // BaseAgent sums a Decision step's PromptRun over the run's Steps for its totals and its
            // MaxCostPerRun / MaxTokensPerRun checks, so the step must be there, with the prompt run on it.
            const decisionSteps = agent.Run.Steps.filter(s => s.StepType === 'Decision');
            expect(decisionSteps).toHaveLength(1);
            expect(decisionSteps[0]).toBe(agent.CreatedSteps[0]);
            expect(decisionSteps[0].PromptRun).toBe(promptRun);
            expect(decisionSteps[0].TargetLogID).toBe(promptRun.ID);
            expect(decisionSteps[0].Status).toBe('Completed');
        });

        it('adds one step per decision call, a failed one included', async () => {
            agent.TurnGateOn();
            agent.Run = agentRun();
            vi.spyOn(MemoryNoteGate, 'MemoryNotePromptQuestionCap').mockReturnValue(2);
            agent.SetDecisionService(new ScriptedDecisionService(() => ({ success: false, errorMessage: 'down', Answers: {} })));

            await agent.RunGate(sampleNotes, oneThread, user);

            expect(agent.Run.Steps.map(s => [s.StepType, s.Status])).toEqual([['Decision', 'Failed'], ['Decision', 'Failed']]);
        });
    });

    describe('each note is judged against its own conversation', () => {
        // The review's probe: A is a long conversation, B a short one that states the preference.
        const longA = thread(CONVERSATION_A, Array.from({ length: 30 }, (_, i): [string, string] => [
            i % 2 === 0 ? 'user' : 'assistant',
            `Turn ${i} about the quarterly revenue report: its columns, its filters, its export options and who reads it, discussed at length.`
        ]));
        const shortB = thread(CONVERSATION_B, [['user', 'Please always answer me in Spanish from now on.'], ['assistant', 'Entendido.']]);
        const fromA: NoteShape = { type: 'Context', content: 'Works on the quarterly revenue report', confidence: 90, sourceConversationId: CONVERSATION_A };
        const fromB: NoteShape = { type: 'Preference', content: 'User wants all answers in Spanish', confidence: 90, sourceConversationId: CONVERSATION_B.toUpperCase() };

        it('asks about each conversation separately, with only that conversation as the excerpt', async () => {
            agent.TurnGateOn();
            const decisions = new ScriptedDecisionService(args => answered(JEV, Object.fromEntries(Object.keys(args.Questions).map(k => [k, 0.95]))));
            agent.SetDecisionService(decisions);

            const filtered = await agent.RunGate([fromA, fromB], [longA, shortB], user);

            expect(filtered).toEqual([fromA, fromB]);
            expect(decisions.Calls).toHaveLength(2);
            const askedAboutB = decisions.Calls.find(call => Object.values(call.Questions).some(q => q.Instructions.includes('Spanish')));
            const askedAboutA = decisions.Calls.find(call => call !== askedAboutB);
            if (!askedAboutA || !askedAboutB) {
                throw new Error('Expected one call per conversation');
            }
            const excerptB = excerptOf(askedAboutB) ?? '';
            const excerptA = excerptOf(askedAboutA) ?? '';
            expect(Object.keys(askedAboutB.Questions)).toEqual(['n1']);
            expect(excerptB).toContain('always answer me in Spanish');
            expect(excerptB).not.toContain('quarterly revenue');
            expect(excerptA).not.toContain('Spanish');
            expect(excerptA.length).toBe(MEMORY_NOTE_MAX_EXCERPT_CHARS);
        });

        it("quotes the conversation exactly as the measurement's corpus did", async () => {
            agent.TurnGateOn();
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95 }));
            agent.SetDecisionService(decisions);

            await agent.RunGate([fromB], [longA, shortB], user);

            expect(excerptOf(decisions.Calls[0])).toBe(
                FormatMemoryNoteExcerpt(shortB.messages.map(m => ({ role: m.role, text: m.message })))
            );
            expect(excerptOf(decisions.Calls[0])).toBe('[user]: Please always answer me in Spanish from now on.\n[assistant]: Entendido.');
        });

        it('never judges a note against another conversation when it names none of them', async () => {
            agent.TurnGateOn();
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.01 }));
            agent.SetDecisionService(decisions);
            const unnamed: NoteShape = { type: 'Preference', content: 'Prefers concise replies', confidence: 90 };

            const filtered = await agent.RunGate([unnamed], [longA, shortB], user);

            expect(decisions.Calls).toEqual([]);
            expect(filtered).toEqual([unnamed]);
        });
    });

    describe('a run reads the gate flag, the master switch and the cancellation signal from its params', () => {
        /**
         * A run's params as a caller that passes `data` sends them: the Execute Agent action or the MCP agent tool.
         * `agentPromptParams` are the Memory Manager agent's own `AgentTypePromptParams`.
         */
        function runParams(data: Record<string, unknown> | undefined, cancellationToken?: AbortSignal, agentPromptParams?: Record<string, unknown>): ExecuteAgentParams {
            const memoryManager = new MJAIAgentEntityExtended(entityInfo('MJ: AI Agents', ['ID', 'Name', 'AgentTypePromptParams']));
            memoryManager.ID = 'aaaaaaaa-6666-4000-8000-000000000001';
            memoryManager.Name = 'Memory Manager';
            memoryManager.AgentTypePromptParams = agentPromptParams ? JSON.stringify(agentPromptParams) : null;
            return { agent: memoryManager, conversationMessages: [], contextUser: user, data, cancellationToken };
        }

        /** The run's data that turns the gate on, with the master switch on for this run. */
        const GATE_ON = { enableDecisionGate: true, __agentTypePromptParams: { decisionsEnabled: true } };

        beforeEach(() => {
            // No agent injects memory and there is no earlier run, so each run ends before extraction.
            vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([]);
            vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
                Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: ''
            });
        });

        it("turns the gate on from data.enableDecisionGate with the master switch on, and hands its calls the run's cancellation signal", async () => {
            const controller = new AbortController();
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 }));
            agent.SetDecisionService(decisions);

            const run = await agent.RunExecute(runParams(GATE_ON, controller.signal));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(run.finalStep.step).toBe('Success');
            expect(agent.EnableDecisionGate).toBe(true);
            // The run's notes then go through the decision, which carries the run's signal.
            expect(decisions.Calls).toHaveLength(1);
            expect(decisions.Calls[0].CancellationToken).toBe(controller.signal);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Build failed on missing module']);
        });

        it("reads the master switch from the Memory Manager agent's own prompt params", async () => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams({ enableDecisionGate: true }, undefined, { decisionsEnabled: true }));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(decisions.Calls).toHaveLength(1);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Build failed on missing module']);
        });

        it.each<[string, Record<string, unknown>, Record<string, unknown> | undefined]>([
            ['no master switch', { enableDecisionGate: true }, undefined],
            ['the master switch set to the string "true"', { enableDecisionGate: true, __agentTypePromptParams: { decisionsEnabled: 'true' } }, undefined],
            ["a run that turns off the agent's master switch", { enableDecisionGate: true, __agentTypePromptParams: { decisionsEnabled: false } }, { decisionsEnabled: true }]
        ])('keeps the confidence filter, with data.enableDecisionGate on, given %s', async (_label, data, agentPromptParams) => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.01, n2: 0.01, n3: 0.99 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams(data, undefined, agentPromptParams));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(agent.EnableDecisionGate).toBe(true);
            expect(decisions.Calls).toEqual([]);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
        });

        it.each<[string, Record<string, unknown> | undefined]>([
            ['no data', undefined],
            ['data without the flag', { verbose: false }]
        ])('leaves the gate on, but idle without the master switch, with %s', async (_label, data) => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.01, n2: 0.01, n3: 0.99 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams(data));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(agent.EnableDecisionGate).toBe(true);
            expect(decisions.Calls).toEqual([]);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
        });

        it('runs the gate by default once the master switch is on, ignoring a flag that is not a boolean', async () => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams({ enableDecisionGate: 'false', __agentTypePromptParams: { decisionsEnabled: true } }));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(agent.EnableDecisionGate).toBe(true);
            expect(decisions.Calls).toHaveLength(1);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Build failed on missing module']);
        });

        it('turns the gate off with data.enableDecisionGate: false, even with the master switch on', async () => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.01, n2: 0.01, n3: 0.99 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams({ enableDecisionGate: false, __agentTypePromptParams: { decisionsEnabled: true } }));
            const filtered = await agent.RunGate(sampleNotes, oneThread, user);

            expect(agent.EnableDecisionGate).toBe(false);
            expect(decisions.Calls).toEqual([]);
            expect(filtered.map(n => n.content)).toEqual(['Prefers dark mode theme', 'Do not touch production DB']);
        });

        it("asks the agent's calibratedDecisionPromptName with the run's execution scope", async () => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 }));
            agent.SetDecisionService(decisions);
            const params = runParams(undefined, undefined, { decisionsEnabled: true, calibratedDecisionPromptName: 'Memory Decision' });
            params.configurationId = 'aaaaaaaa-7777-4000-8000-000000000001';
            params.apiKeys = [{ driverClass: 'JevDecision', apiKey: 'run-key' }];

            await agent.RunExecute(params);
            await agent.RunGate(sampleNotes, oneThread, user);

            expect(decisions.Calls).toHaveLength(1);
            expect(decisions.Calls[0].PromptName).toBe('Memory Decision');
            expect(decisions.Calls[0].ExecutionScope?.configurationId).toBe('aaaaaaaa-7777-4000-8000-000000000001');
            expect(decisions.Calls[0].ExecutionScope?.apiKeys).toEqual([{ driverClass: 'JevDecision', apiKey: 'run-key' }]);
            expect(decisions.Calls[0].ExecutionScope?.contextUser).toBe(user);
        });

        it.each([
            ['by default', {}],
            ['even when decisionPromptName names another prompt', { decisionPromptName: 'Memory Decision' }],
        ])('asks Calibrated Decision %s', async (_label, extra) => {
            const decisions = new ScriptedDecisionService(() => answered(JEV, { n1: 0.95, n2: 0.6, n3: 0.9 }));
            agent.SetDecisionService(decisions);

            await agent.RunExecute(runParams(undefined, undefined, { decisionsEnabled: true, ...extra }));
            await agent.RunGate(sampleNotes, oneThread, user);

            expect(decisions.Calls[0].PromptName).toBe('Calibrated Decision');
        });
    });

    it('batches decision calls when a conversation has more notes than the prompt question cap', async () => {
        agent.TurnGateOn();
        vi.spyOn(MemoryNoteGate, 'MemoryNotePromptQuestionCap').mockReturnValue(2);
        const manyNotes: NoteShape[] = ['one', 'two', 'three', 'four', 'five'].map(n => ({
            type: 'Preference',
            content: `Long note ${n} for candidate testing`,
            confidence: 90
        }));
        // Every call fails, so each batch falls back to the confidence filter and every note is kept.
        const decisions = new ScriptedDecisionService(() => ({ success: false, errorMessage: 'Simulated failover test', Answers: {} }));
        agent.SetDecisionService(decisions);

        const filtered = await agent.RunGate(manyNotes, oneThread, user);

        expect(decisions.Calls.map(c => Object.keys(c.Questions).length)).toEqual([2, 2, 1]);
        expect(filtered).toEqual(manyNotes);
    });
});
