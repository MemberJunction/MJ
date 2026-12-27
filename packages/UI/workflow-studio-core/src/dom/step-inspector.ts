import { ReadWorkflowCompensation, WithWorkflowCompensation } from '../compensation.js';
import type { WorkflowAgentFields, WorkflowDraftStep, WorkflowObject, WorkflowValue } from '../types.js';
import { Button, Element, Field, Input, JsonField, ObjectValue, Select } from './elements.js';

export interface ActionParamDescriptor {
    Name: string;
    Direction?: string;
    Type?: string;
    ValueType: string;
    IsArray: boolean;
    IsRequired: boolean;
    ValueSchema?: string | WorkflowObject | null;
    Description?: string | null;
}
export interface WorkflowAccountBinding {
    TypeID: string;
    Name: string;
    Status: string;
    RequiredScopes: string[];
    AccountID?: string;
}
export interface WorkflowStepInspectorOptions {
    Step: WorkflowDraftStep;
    Mode: 'simple' | 'pro';
    ReadOnly?: boolean;
    Agent?: WorkflowAgentFields;
    Params?: ActionParamDescriptor[];
    Actions?: { ID: string; Name: string }[];
    Prompts?: { ID: string; Name: string; Models: string[] }[];
    Variables?: string[];
    Account?: WorkflowAccountBinding;
    Governance?: string;
    Fixture?: WorkflowObject;
    Output?: WorkflowObject;
    OnStepPatch: (patch: Partial<WorkflowDraftStep>) => void;
    OnAgentPatch?: (patch: Partial<WorkflowAgentFields>) => void;
    OnFixtureChange: (value: WorkflowObject | null) => void;
    OnConnectAccountRequested: (account: WorkflowAccountBinding) => void;
    OnTestStepRequested: () => void;
    OnPinOutputRequested: (output: WorkflowObject) => void;
}

function schemaOf(param: ActionParamDescriptor): WorkflowObject {
    try { return ObjectValue(param.ValueSchema); } catch { return {}; }
}

function typedField(param: ActionParamDescriptor, value: WorkflowValue | undefined, set: (v: WorkflowValue) => void): HTMLElement {
    const schema = schemaOf(param);
    const type = param.IsArray ? 'array' : schema.type ?? (param.ValueType === 'Simple Object' ? 'object' : 'string');
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
    const choices = Array.isArray(schema.enum) ? schema.enum : type === 'boolean' ? [true, false] : null;
    const mapped = /^(payload|data|scratchpad)\./.test(text);
    if (choices && !mapped && !param.IsArray) {
        return Select(['', ...choices.map(String)], text, v => set(choices.find(c => String(c) === v) ?? null));
    }
    if (!mapped && (type === 'array' || type === 'object')) {
        const area = Element('textarea');
        area.value = text;
        area.placeholder = type === 'array' ? '[]' : '{}';
        area.oninput = () => area.setCustomValidity('');
        area.onchange = () => {
            try {
                const data: WorkflowValue = JSON.parse(area.value);
                if (type === 'array' ? !Array.isArray(data) : !data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
                set(data);
            } catch {
                area.setCustomValidity('Enter a JSON ' + type + '.');
                area.reportValidity();
            }
        };
        return area;
    }
    const numeric = !mapped && (type === 'number' || type === 'integer');
    const input = Input(text, v => {
        if (input.checkValidity()) set(numeric && v ? Number(v) : v);
        else input.reportValidity();
    }, numeric ? 'number' : 'text');
    if (numeric) input.step = type === 'integer' ? '1' : 'any';
    return input;
}

type Tab = 'Input' | 'Configure' | 'Output';
export class MJWorkflowStepInspectorController {
    private step: WorkflowDraftStep;
    public constructor(private readonly host: HTMLElement, private options: WorkflowStepInspectorOptions, private tab: Tab = 'Input') {
        this.step = options.Step;
        this.render();
    }

    public Update(options: WorkflowStepInspectorOptions, tab = this.tab): void {
        this.options = options;
        this.step = options.Step;
        this.tab = tab;
        this.render();
    }

    public SetFixture(value: WorkflowObject | null): void {
        this.options = { ...this.options, Fixture: value ?? undefined };
        this.render();
    }

    public Destroy(): void { this.host.replaceChildren(); }

    private patch(changes: Partial<WorkflowDraftStep>): void {
        if (this.options.ReadOnly) return;
        this.step = { ...this.step, ...changes };
        this.options.OnStepPatch(changes);
    }

    private render(): void {
        const panel = Element('div', '', 'mj-workflow-widget');
        const tabs = Element('nav');
        for (const tab of ['Input', 'Configure', 'Output'] as const) {
            const item = Button(tab, () => { this.tab = tab; this.render(); });
            item.setAttribute('aria-pressed', String(this.tab === tab));
            tabs.append(item);
        }
        const body = Element('fieldset');
        body.disabled = !!this.options.ReadOnly;
        panel.append(tabs, body);
        this.host.replaceChildren(panel);
        if (this.tab === 'Configure') this.configure(body);
        else {
            if (this.tab === 'Input' && this.step.StepType === 'Action') this.actions(body);
            this.params(body, this.tab);
            if (this.tab === 'Output') this.output(body);
            else this.fixture(body);
        }
        body.append(Button('Test this step', this.options.OnTestStepRequested));
    }

    private actions(body: HTMLElement): void {
        const actions = this.options.Actions ?? [];
        const selector = Element('select');
        selector.add(new Option('Choose action', ''));
        for (const action of actions) selector.add(new Option(action.Name, action.ID));
        const id = this.step.ActionID;
        const selected = actions.find(action => action.ID.toLowerCase() === id?.toLowerCase());
        if (id && !selected) selector.add(new Option('Current action · ' + id, id));
        selector.value = selected?.ID ?? id ?? '';
        selector.onchange = () => this.patch({ ActionID: selector.value });
        body.append(Field('Action', selector));
        const account = this.options.Account;
        if (!account) return;
        const card = Element('section');
        card.append(Element('strong', account.Name + ' · ' + account.Status),
            Element('small', 'Required scopes · ' + (account.RequiredScopes.join(', ') || 'Check provider requirements')));
        if (account.Status !== 'Connected') card.append(Button('Connect Account', () => this.options.OnConnectAccountRequested(account)));
        body.append(card);
    }

    private params(body: HTMLElement, tab: 'Input' | 'Output'): void {
        const key = tab === 'Input' ? 'ActionInputMapping' : 'ActionOutputMapping';
        let mapping: WorkflowObject;
        try { mapping = ObjectValue(this.step[key] || {}); }
        catch {
            body.append(Element('p', 'Invalid mapping. Repair the JSON in Pro Mode.'));
            if (this.options.Mode === 'pro') body.append(Field(tab + ' mapping JSON', JsonField(this.step[key] || {}, value => {
                this.patch({[key]:value});
                this.render();
            })));
            return;
        }
        for (const param of this.options.Params ?? []) {
            const direction = param.Direction ?? param.Type ?? 'Input';
            if (direction !== tab && direction !== 'Both') continue;
            const set = (v: WorkflowValue) => {
                mapping = { ...mapping, [param.Name]: v };
                this.patch({ [key]: mapping });
            };
            const control = tab === 'Output' ? Input(String(mapping[param.Name] ?? ''), set) : typedField(param, mapping[param.Name], set);
            if (param.IsRequired && tab === 'Input') control.setAttribute('required', '');
            body.append(Field(param.Name + (param.IsRequired ? ' *' : ''), control, param.Description ??
                (tab === 'Output' ? 'Destination in payload' : param.ValueType)));
            if (tab === 'Input') {
                const pills = Element('div', '', 'mj-workflow-pills');
                for (const path of this.options.Variables ?? []) {
                    pills.append(Button(path, () => { set(path); this.render(); }));
                }
                body.append(pills);
            }
        }
        if (this.options.Mode === 'pro') body.append(Field(tab + ' mapping JSON', JsonField(this.step[key] || {}, value => {
            this.patch({ [key]: value });
            this.render();
        })));
    }

    private fixture(body: HTMLElement): void {
        const toggle = Input('', () => {
            const value = toggle.checked ? {} : null;
            this.options = { ...this.options, Fixture: value ?? undefined };
            this.options.OnFixtureChange(value);
            this.render();
        }, 'checkbox');
        toggle.checked = !!this.options.Fixture;
        body.append(Field('Pinned Sample Data', toggle, 'Use synthetic or redacted output for this session.'));
        if (this.options.Fixture) body.append(Field('Sample output JSON', JsonField(this.options.Fixture, value => {
            this.options = { ...this.options, Fixture: value };
            this.options.OnFixtureChange(value);
        })));
    }

    private output(body: HTMLElement): void {
        const output = this.options.Output;
        body.append(Element('pre', output ? JSON.stringify(output, null, 2) : 'Test this step to see its output.'));
        if (output) body.append(Button('Pin Output', () => this.options.OnPinOutputRequested(output)));
        this.fixture(body);
    }

    /** A prompt owns its model priority list. A workflow can select it without changing a shared prompt. */
    private promptModels(body: HTMLElement): void {
        const prompts = this.options.Prompts ?? [];
        const id = this.step.PromptID;
        const selected = prompts.find(p => p.ID.toLowerCase() === id?.toLowerCase());
        const control = Element('select');
        control.add(new Option('Inline instructions', ''));
        for (const prompt of prompts) control.add(new Option(prompt.Name, prompt.ID));
        if (id && !selected) control.add(new Option('Current prompt · ' + id, id));
        control.value = selected?.ID ?? id ?? '';
        control.disabled = !!this.step.PromptText;
        control.onchange = () => {
            this.patch({ PromptID: control.value, OwnedPromptID: '' });
            this.render();
        };
        const help = this.step.PromptText ? 'Clear inline instructions before choosing a shared prompt.'
            : selected?.Models.length ? 'Model priority · ' + selected.Models.join(' → ') : 'Uses inherited model selection.';
        body.append(Field('Multi-model prompt', control, help));
    }

    private configure(body: HTMLElement): void {
        const step = this.step;
        const start = Input('', () => this.patch({ StartingStep: start.checked }), 'checkbox');
        start.checked = step.StartingStep;
        body.append(Field('Step name', Input(step.Name, Name => this.patch({ Name }))), Field('Start here', start));
        const promptStep = step.StepType === 'Prompt' || step.LoopBodyType === 'Prompt';
        if (promptStep && !step.PromptID) {
            const prompt = Element('textarea');
            prompt.value = step.PromptText ?? '';
            prompt.onchange = () => {
                this.patch({ PromptText: prompt.value });
                if (this.options.Mode === 'pro') this.render();
            };
            body.append(Field('Instructions', prompt));
        }
        if (step.StepType === 'Human') body.append(Field('Review instructions', Input(String(step.Description ?? ''), Description => this.patch({Description}))));
        if (step.StepType === 'Sub-Agent') body.append(Field('Sub-agent ID', Input(step.SubAgentID ?? '', SubAgentID => this.patch({ SubAgentID }))));
        if (this.options.Mode !== 'pro') return;
        if (promptStep) this.promptModels(body);
        body.append(Element('small', this.options.Governance ?? 'Field access follows the current user.'),
            Field('On failure', Select(['fail', 'retry', 'continue'], String(step.OnErrorBehavior ?? 'fail'), OnErrorBehavior => this.patch({ OnErrorBehavior }))),
            Field('Retries', Input(String(step.RetryCount ?? 0), v => this.patch({ RetryCount: Number(v) }), 'number')));
        const agent = this.options.Agent;
        const change = this.options.OnAgentPatch;
        if (agent && change) {
            const effort = Input(String(agent.DefaultPromptEffortLevel ?? ''), v => {
                if (effort.checkValidity()) change({DefaultPromptEffortLevel:v ? Number(v) : null});
                else effort.reportValidity();
            }, 'number');
            // AgentSpec defines the reasoning effort scale as 1 through 100.
            effort.min = '1';
            effort.max = '100';
            body.append(Field('Workflow isolation', Select(['InProcess', 'Worker', 'Process', 'Container'], String(agent.Isolation ?? 'InProcess'), Isolation => change({ Isolation }))),
                Field('Model selection', Select(['Agent Type', 'Agent'], String(agent.ModelSelectionMode ?? 'Agent Type'), ModelSelectionMode => change({ ModelSelectionMode }))),
                Field('Default prompt effort', effort, '1–100 · Leave empty to inherit'));
        }
        if (step.StepType === 'Action') this.rollback(body);
        body.append(Field('Step configuration JSON', JsonField(step.Configuration || {}, Configuration => {
            this.patch({ Configuration });
            this.render();
        })));
    }

    private rollback(body: HTMLElement): void {
        try {
            const config = ReadWorkflowCompensation(this.step.Configuration);
            const typeConfig = ObjectValue(this.options.Agent?.TypeConfiguration || {});
            const control = Input(String(config.compensationActionId ?? ''), value => {
                const actionID = value.trim();
                this.patch({ Configuration: WithWorkflowCompensation(this.step.Configuration, { compensationActionId: actionID }) });
                if (actionID && this.options.OnAgentPatch) {
                    this.options.OnAgentPatch({ TypeConfiguration: JSON.stringify({ ...typeConfig, failurePolicy: 'CompensateCompleted' }) });
                }
                this.render();
            });
            body.append(Field('Undo on Failure (Rollback)', control, 'Action ID to run if a later step fails.'));
        } catch {
            body.append(Element('p', 'Repair the workflow or step configuration JSON to edit rollback.'));
        }
    }
}
