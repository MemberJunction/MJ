import { describe, expect, it, vi } from 'vitest';
import type { AgentSpec, AgentStep } from '@memberjunction/ai-core-plus';
import {
    WorkflowPreviewInterpreter,
    WORKFLOW_PREVIEW_DISCLAIMER,
    type WorkflowPreviewRuntime,
} from '../preview/WorkflowPreviewInterpreter';

const names = { ResolveActionName: (id: string) => id, ResolveAgentName: (id: string) => id, ResolvePromptName: (id: string) => id };
function flow(...steps: Partial<AgentStep>[]): AgentSpec {
    return {
        ID: '',
        Name: 'ICF',
        StartingPayloadValidationMode: 'Fail',
        Steps: steps.map((s, i) => ({ ID: 's' + i, Name: 'ICF ' + i, StartingStep: i === 0, StepType: 'Human', ...s })),
        Paths: steps.slice(1).map((_, i) => ({ ID: 'p' + i, OriginStepID: 's' + i, DestinationStepID: 's' + (i + 1), Priority: 0 })),
    };
}
function preview(host: Partial<WorkflowPreviewRuntime> = {}) {
    return new WorkflowPreviewInterpreter({ Names: names, ...host });
}
const prompt: Partial<AgentStep> = { StepType: 'Prompt', PromptID: 'roast' };
const action: Partial<AgentStep> = { StepType: 'Action', ActionID: 'Cup' };
const call = () => vi.fn().mockResolvedValue({ Result: { cup: 1 }, CostUSD: 0.02 });

describe('isolated preview', () => {
    it('returns raw samples before calling adapters, maps results and gates downstream steps', async () => {
        const read = vi.fn();
        const spec = flow({ ...action, ActionOutputMapping: { Score: 'score' } }, {});
        spec.Paths[0].Condition = 'payload.score > 8';
        const runner = preview({
            ActionMetadata: () => ({ ConfigObject: { sideEffectLevel: 'read' } }),
            SafeReads: new Map([['Cup', read]]),
        });
        const result = await runner.Preview(spec, {
            AuthorizedReadStepIDs: ['s0'],
            Fixtures: { s0: { Score: 9 } },
            Payload: { Bean: 'ICF' },
        });
        expect(result.Status).toBe('NeedsInput');
        expect(result.Payload).toMatchObject({ score: 9, Bean: 'ICF' });
        expect(read).not.toHaveBeenCalled();
        const skip = await runner.Preview(spec, { Fixtures: { s0: { Score: 1 } } });
        expect(skip.Trace.map((t) => t.Status)).toEqual(['Pinned', 'Skipped']);
        expect(skip.Disclaimer).toBe(WORKFLOW_PREVIEW_DISCLAIMER);
    });
    it.each(['Run Ad-hoc Query', 'Run Stored Query', 'Execute MCP Tool', 'Execute Agent', 'Send Coffee'])(
        'simulates %s without an explicit read capability',
        async (ActionID) => {
            const read = vi.fn();
            const result = await preview({
                ActionMetadata: () => ({ ConfigObject: { sideEffectLevel: 'read' } }),
                SafeReads: new Map([[ActionID, read]]),
            }).Preview(flow({ ...action, ActionID }));
            expect(result.Trace[0]?.Status).toBe('Simulated');
            expect(read).not.toHaveBeenCalled();
        }
    );
    it('resolves inputs only for authorized safe reads and refuses write adapters', async () => {
        const read = vi.fn().mockResolvedValue({ Score: 8 });
        const spec = flow({ ...action, ActionInputMapping: { Bean: 'payload.bean' } });
        const SafeReads = new Map([['Cup', read]]);
        const opts = { AuthorizedReadStepIDs: ['s0'], Payload: { bean: 'ICF' } };
        const simulated = await preview({ SafeReads }).Preview(spec, opts);
        expect(simulated.Trace[0].ResolvedInputs).toEqual({ Bean: 'ICF' });
        expect(read).not.toHaveBeenCalled();
        await preview({ SafeReads, ActionMetadata: () => ({ ConfigObject: { sideEffectLevel: 'read' } }) }).Preview(spec, opts);
        expect(read).toHaveBeenCalledWith({ Bean: 'ICF' });
    });
    it('preflights all unpinned AI calls, including nested prompts, before doing work', async () => {
        const RunAI = call();
        const child = { ...flow(prompt), Name: 'Child' };
        const result = await preview({ RunAI, ChildFlow: () => child }).Preview(
            flow(prompt, { StepType: 'Sub-Agent', SubAgentID: 'Child' })
        );
        expect(result.Status).toBe('NeedsAIConsent');
        expect(result.UnpinnedAIStepIDs).toEqual(['s0', 's1/s0']);
        expect(result.Trace).toEqual([]);
        expect(RunAI).not.toHaveBeenCalled();
    });
    it('tracks actual cost and enforces an explicit budget', async () => {
        const RunAI = call();
        const runner = preview({ RunAI, EstimateUSD: () => 0.02 });
        expect((await runner.Preview(flow(prompt), { AllowAIExecution: true })).Status).toBe('BudgetExceeded');
        const result = await runner.Preview(flow(prompt), { AllowAIExecution: true, MaxBudgetUSD: 1 });
        expect(result.Trace[0]?.CanPin).toBe(true);
        expect(result.ActualCostUSD).toBe(0.02);
        expect(RunAI).toHaveBeenCalledTimes(1);
    });
    it('estimates loop calls up front and refuses unbudgeted work', async () => {
        const RunAI = call();
        const runner = preview({ RunAI, EstimateUSD: () => 0.02 });
        const spec = flow({
            StepType: 'ForEach',
            LoopBodyType: 'Prompt',
            PromptID: 'ICF',
            Configuration: { collectionPath: 'payload.beans', itemVariable: 'bean', maxIterations: 3 },
        });
        const result = await runner.Preview(spec, {
            Payload: { beans: ['ICF', 'Coffee'] },
            AllowAIExecution: true,
            MaxBudgetUSD: 0.03,
        });
        expect(result.EstimatedCostUSD).toBe(0.04);
        expect(result.Status).toBe('BudgetExceeded');
        expect(RunAI).not.toHaveBeenCalled();
    });
    it('does not replay a paid AI step just to advance the cursor', async () => {
        const RunAI = call();
        const opts = { StepThrough: true, ThroughStep: 2, AllowAIExecution: true, MaxBudgetUSD: 1 };
        const runner = preview({ RunAI, EstimateUSD: () => 0.02 });
        expect((await runner.Preview(flow(prompt, action), opts)).Status).toBe('NeedsInput');
        expect((await runner.Preview(flow(prompt, action), { ...opts, Fixtures: { s0: { cup: 1 } } })).Status).toBe('Completed');
        expect(RunAI).not.toHaveBeenCalled();
    });
    it('never dispatches unsupported children', async () => {
        expect((await preview().Preview(flow({ StepType: 'Sub-Agent', SubAgentID: 'ICF' }))).Status).toBe('Unsupported');
    });
    it('simulates humans, virtual waits and external work, and can test just one node', async () => {
        const spec = flow(
            {},
            { StepType: 'Wait', Configuration: { durationSeconds: 600 } },
            { StepType: 'External', Configuration: { domain: 'ICF' } }
        );
        const runner = preview();
        const result = await runner.Preview(spec, { SimulatedHumanAnswers: { s0: { Approved: true } } });
        expect(result.Trace[1]?.VirtualTimeMS).toBe(600000);
        expect(result.Trace[2]?.Status).toBe('Simulated');
        expect((await runner.Preview(spec, { TestStepID: 's1' })).Trace).toHaveLength(1);
        expect((await runner.Preview(spec, { StepThrough: true, SimulatedHumanAnswers: { s0: {} } })).Status).toBe('Paused');
    });
    it('runs bounded loop bodies through the same simulation policy', async () => {
        const spec = flow({
            StepType: 'ForEach',
            LoopBodyType: 'Action',
            ActionID: 'Execute Agent',
            Configuration: { collectionPath: 'payload.beans', itemVariable: 'bean', maxIterations: 2 },
        });
        const result = await preview().Preview(spec, { Payload: { beans: ['ICF', 'Coffee'] } });
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.Trace.filter((t) => t.Kind === 'Action')).toHaveLength(2);
        expect(result.Payload.iterations).toBe(2);
    });
    it('preflights AI inside a While, with samples bypassing the entire runner', async () => {
        const RunAI = call();
        const spec = flow({
            StepType: 'While',
            LoopBodyType: 'Prompt',
            PromptID: 'ICF',
            Configuration: { condition: 'payload.more', maxIterations: 2 },
        });
        const runner = preview({ RunAI, EstimateUSD: () => 0.02 });
        expect((await runner.Preview(spec)).Status).toBe('NeedsAIConsent');
        expect((await runner.Preview(spec, { Fixtures: { s0: { more: false } } })).Status).toBe('Completed');
        expect(RunAI).not.toHaveBeenCalled();
    });
});

describe('preview control flow', () => {
    it('tests an isolated node even if another step is incomplete', async () => {
        const spec = flow({ StepType: 'Action' }, prompt);
        const result = await preview().Preview(spec, { TestStepID: 's1', Fixtures: { s1: { Bean: 'ICF' } } });
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.Payload.Bean).toBe('ICF');
    });
    it('routes a pinned decision by its authored key and takes only the winning fork', async () => {
        const spec = flow(
            {
                StepType: 'Decision',
                Configuration: {
                    key: 'roast',
                    questions: {
                        color: {
                            kind: 'Choice',
                            instructions: 'Choose a roast',
                            options: [
                                { value: 'dark', description: 'Dark roast' },
                                { value: 'light', description: 'Light roast' },
                            ],
                        },
                    },
                },
            },
            action,
            action
        );
        spec.Paths[0].Condition = "decisions.roast.color.value === 'dark'";
        spec.Paths[0].Priority = 1;
        spec.Paths[1].OriginStepID = 's0';
        const result = await preview().Preview(spec, { Fixtures: { s0: { color: { value: 'dark' } } } });
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.Trace.map((t) => t.Status)).toEqual(['Pinned', 'Simulated', 'Skipped']);
    });
    it('simulates retries, reverse compensation and cleanup without executing an adapter', async () => {
        const read = vi.fn();
        const spec = flow(
            { ...action, Configuration: { compensation: { compensationActionName: 'Restore' } } },
            { ...action, RetryCount: 2 },
            { ...action, Configuration: { isFinallyStep: true } }
        );
        spec.TypeConfiguration = JSON.stringify({ failurePolicy: 'CompensateCompleted' });
        spec.Paths.pop();
        const result = await preview({
            ActionMetadata: () => ({ ConfigObject: { sideEffectLevel: 'read' } }),
            SafeReads: new Map([['Cup', read]]),
        }).Preview(spec, { SimulatedFailures: { s1: 'ICF' }, AuthorizedReadStepIDs: ['s1', 's2'] });
        expect(result.Status, result.Message).toBe('Failed');
        expect(result.Trace.map((t) => t.Kind)).toEqual(['Action', 'Retry', 'Action', 'Rollback', 'Finally']);
        expect(read).not.toHaveBeenCalled();
    });
    it('evaluates recovery paths without requesting AI consent for simulated failures', async () => {
        const spec = flow(prompt, action);
        spec.Paths[0].Condition = 'failed';
        const result = await preview().Preview(spec, { SimulatedFailures: { s0: 'ICF' } });
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.Trace.map((t) => t.Status)).toEqual(['Failed', 'Simulated']);
    });
    it('routes enqueue, loop enqueue and custom steps through simulation', async () => {
        const enqueue = { topic: 'ICF', actionName: 'Cup' };
        const spec = flow(
            { StepType: 'External', Configuration: { enqueue } },
            { StepType: 'ForEach', Configuration: { collectionPath: 'payload.cups', itemVariable: 'cup', enqueue } },
            { StepType: 'Custom', StepTypeID: 'ICF' }
        );
        const result = await preview().Preview(spec, { Payload: { cups: ['ICF'] } });
        expect(result.Status, result.Message).toBe('Completed');
        expect(result.Trace.map((t) => t.Kind)).toEqual(['Enqueue', 'Enqueue', 'ForEach', 'Custom']);
    });
    it('runs a bounded While and prevents unapproved nested reads', async () => {
        const read = vi.fn();
        const spec = flow({
            StepType: 'While',
            LoopBodyType: 'Action',
            ActionID: 'Cup',
            Configuration: { condition: 'payload.more', maxIterations: 2, onExhausted: 'complete' },
        });
        const runner = preview({
            ActionMetadata: () => ({ ConfigObject: { sideEffectLevel: 'read' } }),
            SafeReads: new Map([['Cup', read]]),
        });
        const result = await runner.Preview(spec, { Payload: { more: true }, AuthorizedReadStepIDs: ['s0'] });
        expect(result.Trace.filter((t) => t.Kind === 'Action')).toHaveLength(2);
        expect(read).not.toHaveBeenCalled();
    });
    it('respects nested human pauses and answers without creating live child runs', async () => {
        const runner = preview({ ChildFlow: () => ({ ...flow({}), Name: 'Child' }) });
        const spec = flow({ StepType: 'Sub-Agent', SubAgentID: 'Child' });
        expect((await runner.Preview(spec)).Status).toBe('NeedsInput');
        const answered = await runner.Preview(spec, { SimulatedHumanAnswers: { 's0/s0': { Bean: 'ICF' } } });
        expect(answered.Payload.Bean).toBe('ICF');
    });
    it('denies unknown future kinds without running them', async () => {
        const spec = flow(action);
        Object.assign(spec.Steps[0], { StepType: 'Unknown' });
        expect((await preview().Preview(spec)).Status).toBe('Unsupported');
    });
});
