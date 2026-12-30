// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { MJWorkflowStepInspectorController, MJWorkflowConditionBuilderController, type WorkflowStepInspectorOptions } from '../index.js';

function inspector(extra: Partial<WorkflowStepInspectorOptions> = {}) {
    const host = document.createElement('div');
    const options: WorkflowStepInspectorOptions = {
        Mode: 'simple', Step: { Name: 'ICF', StartingStep: true, StepType: 'Action' },
        Params: [
            { Name: 'Score', Type: 'Input', ValueType: 'Scalar', IsArray: false, IsRequired: true, ValueSchema: '{"type":"integer"}', Description: 'ICF score' },
            { Name: 'Items', Direction: 'Both', ValueType: 'Scalar', IsArray: true, IsRequired: false },
            { Name: 'Brief', Direction: 'Output', ValueType: 'Scalar', IsArray: false, IsRequired: false },
        ],
        Variables: ['payload.score'], OnFixtureChange: vi.fn(), OnStepPatch: vi.fn(), OnConnectAccountRequested: vi.fn(),
        OnTestStepRequested: vi.fn(), OnPinOutputRequested: vi.fn(), ...extra
    };
    const widget = new MJWorkflowStepInspectorController(host, options);
    return { host, widget, options };
}

function click(host: HTMLElement, text: string): void {
    Array.from(host.querySelectorAll('button')).find(b => b.textContent === text)!.click();
}

function edit(host: HTMLElement, label: string, value: string): void {
    const field = host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!;
    field.value = value;
    field.dispatchEvent(new Event('change'));
}

describe('Workflow inspector', () => {
    it('preserves types and unrelated mappings when choosing variables', () => {
        const { host, options } = inspector();
        expect(host.querySelector('input[required]')?.getAttribute('type')).toBe('number');
        expect(host.textContent).toContain('ICF score');
        expect(host.textContent).not.toContain('Brief');
        edit(host, 'Score *', '8');
        edit(host, 'Items', '["ICF"]');
        expect(options.OnStepPatch).toHaveBeenLastCalledWith({ ActionInputMapping: { Score: 8, Items: ['ICF'] } });
        click(host, 'payload.score');
        expect(options.OnStepPatch).toHaveBeenLastCalledWith({ ActionInputMapping: { Score: 'payload.score', Items: ['ICF'] } });
        click(host, 'Output');
        expect(host.textContent).toContain('Brief');
    });
    it('requests scoped connection, test and output pin without writing sample contents into a step', () => {
        const { host, options, widget } = inspector({ Account: { Name: 'ICF', Status: 'Expired', TypeID: 'icf', RequiredScopes: ['read'] }, Output: { score: 8 } });
        expect(host.textContent).toContain('read');
        click(host, 'Connect Account');
        expect(options.OnConnectAccountRequested).toHaveBeenCalledWith(options.Account);
        click(host, 'Test this step');
        expect(options.OnTestStepRequested).toHaveBeenCalledOnce();
        click(host, 'Output');
        click(host, 'Pin Output');
        expect(options.OnPinOutputRequested).toHaveBeenCalledWith({ score: 8 });
        expect(options.OnStepPatch).not.toHaveBeenCalled();
        widget.Destroy();
        expect(host.childElementCount).toBe(0);
    });
    it('rejects malformed samples and supports unpinning', () => {
        const { host, options } = inspector({Fixture: {}});
        edit(host, 'Sample output JSON', '[]');
        expect(options.OnFixtureChange).not.toHaveBeenCalled();
        edit(host, 'Sample output JSON', '{"score":8}');
        expect(options.OnFixtureChange).toHaveBeenCalledWith({score:8});
        const toggle = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
        expect(options.OnFixtureChange).toHaveBeenLastCalledWith(null);
    });
    it('selects a shared model priority list, validates effort, and leaves inline instructions intact', () => {
        const {host, options, widget} = inspector({Mode:'pro', Agent:{Name:'ICF'}, OnAgentPatch:vi.fn(),
            Step:{Name:'Brief', StepType:'Prompt', StartingStep:true},
            Prompts:[{ID:'brief', Name:'ICF Brief', Models:['ICF primary','ICF fallback']}]});
        click(host,'Configure');
        edit(host,'Multi-model prompt','brief');
        expect(options.OnStepPatch).toHaveBeenCalledWith({PromptID:'brief', OwnedPromptID:''});
        expect(host.textContent).toContain('ICF primary → ICF fallback');
        edit(host,'Default prompt effort','101');
        expect(options.OnAgentPatch).not.toHaveBeenCalled();
        edit(host,'Default prompt effort','30');
        expect(options.OnAgentPatch).toHaveBeenCalledWith({DefaultPromptEffortLevel:30});
        widget.Update({...options,Step:{...options.Step,PromptText:'ICF instructions'}});
        expect(host.querySelector('select[aria-label="Multi-model prompt"]:disabled')).toBeTruthy();
    });
    it('edits owned prompt instructions in Basic mode without changing the binding', () => {
        const { host, options } = inspector({
            Step: { Name: 'Review', StartingStep: true, StepType: 'Prompt', OwnedPromptID: 'existing', PromptText: 'Review input' }
        });
        click(host, 'Configure');
        expect(host.querySelector<HTMLTextAreaElement>('[aria-label="Instructions"]')?.value).toBe('Review input');
        edit(host, 'Instructions', 'Review expenses');
        expect(options.OnStepPatch).toHaveBeenCalledWith({ PromptText: 'Review expenses' });
    });
    it('saves an authorized rollback binding under compensation and enables the workflow failure policy', () => {
        const { host, options } = inspector({
            Mode: 'pro',
            Step: { Name: 'Post', StartingStep: true, StepType: 'Action',
                Configuration: { compensation: { compensationActionId: 'before', retryCount: 2 } } },
            Agent: { Name: 'Submit', TypeConfiguration: '{"traversalMode":"parallel"}' },
            OnAgentPatch: vi.fn()
        });
        click(host, 'Configure');
        const label = 'Undo on Failure (Rollback)';
        expect(host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')?.value).toBe('before');
        edit(host, label, 'undo');
        expect(options.OnStepPatch).toHaveBeenCalledWith({ Configuration: {
            compensation: { compensationActionId: 'undo', retryCount: 2 }, failurePolicy: 'CompensateCompleted'
        } });
        expect(options.OnAgentPatch).toHaveBeenCalledWith({
            TypeConfiguration: '{"traversalMode":"parallel","failurePolicy":"CompensateCompleted"}'
        });
        edit(host, label, '');
        expect(options.OnStepPatch).toHaveBeenLastCalledWith({ Configuration: { compensation: { retryCount: 2 } } });
    });
    it('hides advanced settings until Pro is selected', () => {
        const {host, widget, options} = inspector();
        click(host, 'Configure');
        expect(host.textContent).not.toContain('Retries');
        widget.Update({...options, Mode:'pro'});
        edit(host, 'Retries', '2');
        expect(options.OnStepPatch).toHaveBeenCalledWith({RetryCount:2});
    });
    it('disables writes when viewing an old version', () => {
        const {host, options} = inspector({ReadOnly:true});
        click(host, 'Test this step');
        expect(options.OnTestStepRequested).not.toHaveBeenCalled();
    });
});

function builder(Condition: string) {
    const host = document.createElement('div');
    const OnPathPatch = vi.fn();
    const widget = new MJWorkflowConditionBuilderController(host, { Mode: 'pro', OnPathPatch,
        Path: { OriginStepID:'a', DestinationStepID:'b', Priority:0, Sequence:0, Condition } });
    return {host, OnPathPatch, widget};
}

describe('Workflow condition builder', () => {
    it.each(['  payload.items.some(x => x.score >= 8)  ', 'payload.a === true || payload.b === 2 && payload.c > 0', 'payload.a === "ICF" &&'])(
        'preserves custom syntax verbatim through visual and raw mode switches', source => {
            const {host, OnPathPatch} = builder(source);
            expect(host.textContent).toContain('Custom condition');
            click(host, 'Raw expression');
            expect(host.querySelector('textarea')?.value).toBe(source);
            click(host, 'Visual rules');
            expect(OnPathPatch).not.toHaveBeenCalled();
        });
    it('edits literals containing operators and combines rules without evaluating syntax', () => {
        const {host, OnPathPatch} = builder('payload.name === "ICF && Claire Dubois" && payload.score >= 8');
        edit(host, 'Match', 'OR');
        expect(OnPathPatch).toHaveBeenCalledWith({Condition:'payload.name === "ICF && Claire Dubois" || payload.score >= 8'});
        click(host, 'Remove');
        expect(OnPathPatch).toHaveBeenLastCalledWith({Condition:'payload.score >= 8'});
    });
    it('creates a path condition and clears it in raw mode', () => {
        const {host, OnPathPatch} = builder('');
        click(host, 'Add rule');
        edit(host, 'Field', 'score');
        edit(host, 'Value', '8');
        expect(OnPathPatch).toHaveBeenLastCalledWith({Condition:'payload.score === 8'});
        click(host, 'Raw expression');
        edit(host, 'Expression', '');
        expect(OnPathPatch).toHaveBeenLastCalledWith({Condition:''});
    });
    it('edits and clears the concise connector pill label via OnVisualLabelChange (PR1-M08 F-2)', () => {
        const host = document.createElement('div');
        const OnPathPatch = vi.fn();
        const OnVisualLabelChange = vi.fn();
        new MJWorkflowConditionBuilderController(host, {
            Mode: 'simple',
            VisualLabel: 'High Confidence',
            OnPathPatch,
            OnVisualLabelChange,
            Path: { OriginStepID: 'a', DestinationStepID: 'b', Priority: 100, Sequence: 0, Condition: 'payload.score >= 8' },
        });
        const labelInput = host.querySelector<HTMLInputElement>('[aria-label="Connector label"]')!;
        expect(labelInput).not.toBeNull();
        expect(labelInput.value).toBe('High Confidence');

        edit(host, 'Connector label', '  Urgent / VIP  ');
        expect(OnVisualLabelChange).toHaveBeenLastCalledWith('Urgent / VIP');
        expect(OnPathPatch).not.toHaveBeenCalled();

        edit(host, 'Connector label', '   ');
        expect(OnVisualLabelChange).toHaveBeenLastCalledWith(null);
    });
});
