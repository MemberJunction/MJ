import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEngineBase, PerMillionTokensPriceUnitType } from '@memberjunction/ai-engine-base';
import { SystemPlaceholderManager, type AgentSpec, type AgentStep, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner, type ModelVendorCandidate } from '@memberjunction/ai-prompts';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIModelCostEntity, MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { CreateWorkflowDraft } from '@memberjunction/workflow-studio-core';
import { WorkflowDraftStore } from '../operations/workflow-draft-store';
import { WorkflowCatalog } from '../operations/workflow-live-state';
import { PreviewPromptRunner, UNKNOWN_PREVIEW_PRICE } from '../preview/WorkflowPreviewPricing';
import { WorkflowPreviewServerOperation } from '../preview/WorkflowPreviewServerOperation';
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

const nestedExtension = '{% for item in items %}{%- AIPrompt -%}Describe {{ item }}{% endAIPrompt %}{% endfor %}';

/** Exercise the real preview operation, pricing, child-template lookup and paid dispatch with only the boundaries stubbed. */
function storedPromptPreview(text: string) {
    const user = { ID: 'caller' } as UserInfo;
    const provider = {} as IMetadataProvider;
    const store = new WorkflowDraftStore(provider, user);
    const stored = { ID: 'roast', Name: 'Roast', TemplateID: 'template', TemplateText: text } as MJAIPromptEntityExtended;
    const draft = CreateWorkflowDraft({ Name: 'Coffee' });
    draft.StepsByID.cup = { StepType: 'Prompt', Name: 'Cup', StartingStep: true, PromptID: stored.ID };
    vi.spyOn(WorkflowDraftStore.prototype, 'Read').mockResolvedValue({
        ArtifactID: 'draft', ArtifactVersionID: 'version', ContentHash: 'hash', VersionNumber: 1, Draft: draft,
    });
    vi.spyOn(WorkflowDraftStore.prototype, 'Link').mockResolvedValue(undefined);
    vi.spyOn(WorkflowDraftStore.prototype, 'Catalog').mockResolvedValue(new WorkflowCatalog(store, [], [], [], [stored]));
    vi.spyOn(WorkflowDraftStore.prototype, 'Rows').mockResolvedValue([stored]);
    vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue();
    vi.spyOn(PreviewPromptRunner.prototype, 'Select').mockReturnValue({
        model: { ID: 'model', ModelVendors: [{ VendorID: 'vendor', Status: 'Active', MaxOutputTokens: 1000 }] },
        vendorId: 'vendor', driverClass: 'GeminiLLM',
    } as ModelVendorCandidate);
    vi.spyOn(AIEngineBase.Instance, 'IsInferenceProvider').mockReturnValue(true);
    vi.spyOn(AIEngineBase.Instance, 'GetActiveModelCost').mockReturnValue({
        InputPricePerUnit: 1, OutputPricePerUnit: 1, Currency: 'USD',
    } as MJAIModelCostEntity);
    vi.spyOn(AIEngineBase.Instance, 'GetPriceCalculator').mockReturnValue(new PerMillionTokensPriceUnitType());
    const execute = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockRejectedValue(new Error('Unexpected model call'));
    const operation = new WorkflowPreviewServerOperation();
    const invoke = (allow: boolean) => operation['InternalExecute']({
        ArtifactID: 'draft', AllowAIExecution: allow, MaxBudgetUSD: allow ? 1 : 0,
    }, provider, user);
    return { invoke, execute, ...previewTemplate(text) };
}

function previewTemplate(text: string) {
    const selected = { ID: 'body', TemplateText: text } as MJTemplateContentEntity;
    const template = { ID: 'template', Content: [selected], GetHighestPriorityContent: () => selected } as MJTemplateEntityExtended;
    const engine = new PreviewPromptRunner()['_templateEngine'];
    vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
    vi.spyOn(engine, 'FindTemplateByID').mockReturnValue(template);
    vi.spyOn(SystemPlaceholderManager, 'resolveAllPlaceholders').mockResolvedValue({});
    const extensionDriver = vi.fn();
    const render = vi.spyOn(engine, 'RenderTemplate').mockImplementation(async () => {
        if (selected.TemplateText.includes('AIPrompt')) extensionDriver();
        return { Success: true, Output: 'Rendered instructions', Message: undefined };
    });
    return { template, selected, render, extensionDriver };
}

describe('preview template isolation', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it.each([false, true])('blocks a nested model tag even with AI consent set to %s', async (allow) => {
        vi.stubEnv('MAX_PREVIEW_AI_BUDGET_USD', allow ? '1' : '0');
        const { invoke, execute, render, extensionDriver } = storedPromptPreview(nestedExtension);
        const result = await invoke(allow);
        expect(render).not.toHaveBeenCalled();
        expect(extensionDriver).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            EstimatedCostUSD: null, ActualCostUSD: 0, Message: UNKNOWN_PREVIEW_PRICE,
            Status: allow ? 'BudgetExceeded' : 'NeedsAIConsent',
        });
    });

    it('checks the selected template content again when it changes after a safe estimate', async () => {
        const { invoke, selected, execute, render, extensionDriver } = storedPromptPreview('{% if active %}Coffee{% endif %}');
        render.mockImplementationOnce(async () => {
            selected.TemplateText = nestedExtension;
            return { Success: true, Output: 'Coffee', Message: undefined };
        });
        const result = await invoke(true);
        expect(render).toHaveBeenCalledOnce();
        expect(extensionDriver).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(result).toMatchObject({
            Status: 'BudgetExceeded', EstimatedCostUSD: null, ActualCostUSD: 0, Message: UNKNOWN_PREVIEW_PRICE,
        });
    });

    it('inspects the actual content even if the prompt exposes a different, older body', async () => {
        const { invoke, selected, render, extensionDriver } = storedPromptPreview('Older body');
        selected.TemplateText = nestedExtension;
        expect((await invoke(false)).EstimatedCostUSD).toBeNull();
        expect(render).not.toHaveBeenCalled();
        expect(extensionDriver).not.toHaveBeenCalled();
    });

    it('rejects a custom tag in another content row of the referenced template', async () => {
        const { invoke, template, render, execute } = storedPromptPreview('Primary body');
        template.Content.push({ TemplateText: '{% custom %}' } as MJTemplateContentEntity);
        expect((await invoke(false)).EstimatedCostUSD).toBeNull();
        expect(render).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
    });

    it.each(['template "other"', 'include source', 'extends "parent"', 'import "a" as b', 'MJAction', 'customTag'])(
        'never renders a loader or unknown extension (%s)', async (tag) => {
            const { invoke, render, execute } = storedPromptPreview('{% if visible %}{% ' + tag + ' %}{% endif %}');
            expect((await invoke(true)).EstimatedCostUSD).toBeNull();
            expect(render).not.toHaveBeenCalled();
            expect(execute).not.toHaveBeenCalled();
        }
    );

    it('blocks unsafe inline instructions before consulting a preview adapter', async () => {
        const EstimateUSD = vi.fn(() => 0.01);
        const RunAI = call();
        const spec = flow({ StepType: 'Prompt', PromptText: nestedExtension });
        const result = await preview({ EstimateUSD, RunAI }).Preview(spec, { AllowAIExecution: true, MaxBudgetUSD: 1 });
        expect(result.EstimatedCostUSD).toBeNull();
        expect(EstimateUSD).not.toHaveBeenCalled();
        expect(RunAI).not.toHaveBeenCalled();
    });

    it('still prices templates with standard control tags, whitespace trimming and interpolation', async () => {
        const { invoke, render, execute } = storedPromptPreview('{%- for item in items -%}{{ item | upper }}{% else %}Empty{% endfor %}');
        const result = await invoke(false);
        expect(result.EstimatedCostUSD, result.Message).toBeGreaterThan(0);
        expect(render).toHaveBeenCalledOnce();
        expect(execute).not.toHaveBeenCalled();
    });
});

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
