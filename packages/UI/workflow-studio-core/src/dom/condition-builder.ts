import type { WorkflowDraftPath } from '../types.js';
import { Button, Element, Field, Input, Select } from './elements.js';

export interface WorkflowConditionOptions {
    Path: WorkflowDraftPath;
    Mode: 'simple' | 'pro';
    IsDecision?: boolean;
    ReadOnly?: boolean;
    OnPathPatch: (patch: Partial<WorkflowDraftPath>) => void;
}

type Rule = { field: string; operator: string; literal: string };
const operators = ['===', '!==', '>=', '<=', '>', '<'];
const fieldPattern = /^payload(?:\.[A-Za-z_$][\w$]*)+$/;
const comparison = /(payload(?:\.[A-Za-z_$][\w$]*)+)\s*(===|!==|>=|<=|>|<)\s*("(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?)/y;

/** Parse only the dialect we emit. Never evaluate expressions or approximate mixed boolean precedence. */
function parse(source: string): { rules: Rule[]; join: string } | null {
    const rules: Rule[] = [];
    let join = '';
    let rest = source.trim();
    while (rest) {
        comparison.lastIndex = 0;
        const match = comparison.exec(rest);
        if (!match) return null;
        const [, field = '', operator = '', literal = ''] = match;
        try { JSON.parse(literal); } catch { return null; }
        rules.push({ field, operator, literal });
        rest = rest.slice(match[0].length).trim();
        if (!rest) break;
        const separator = rest.slice(0, 2);
        if (!['&&', '||'].includes(separator) || (join && join !== separator)) return null;
        join = separator;
        rest = rest.slice(2).trim();
        if (!rest) return null;
    }
    return { rules, join: join === '||' ? 'OR' : 'AND' };
}

export class MJWorkflowConditionBuilderController {
    private raw = false;
    private source: string;
    private model: ReturnType<typeof parse>;

    public constructor(private readonly host: HTMLElement, private readonly options: WorkflowConditionOptions) {
        this.source = options.Path.Condition ?? '';
        this.model = parse(this.source);
        this.render();
    }

    public Destroy(): void { this.host.replaceChildren(); }

    private render(): void {
        const panel = Element('fieldset', '', 'mj-workflow-widget');
        panel.disabled = !!this.options.ReadOnly;
        this.host.replaceChildren(panel);
        panel.append(Element('legend', 'Follow this path when'));
        if (this.options.Mode === 'pro') {
            panel.append(Button(this.raw ? 'Visual rules' : 'Raw expression', () => {
                this.raw = !this.raw;
                this.render();
            }));
        }
        if (this.raw) {
            const area = Element('textarea');
            area.value = this.source;
            area.onchange = () => { this.model = parse(area.value); this.commit(area.value); };
            panel.append(Field('Expression', area));
        } else if (this.options.IsDecision || !this.model) {
            panel.append(Element('p', this.options.IsDecision ? 'This path follows a decision answer.' : 'Custom condition · Edit in Pro Mode.'));
        } else {
            this.rows(panel, this.model);
        }
    }

    private rows(panel: HTMLElement, model: NonNullable<typeof this.model>): void {
        if (model.rules.length > 1) {
            panel.append(Field('Match', Select(['AND', 'OR'], model.join, v => { model.join = v; this.update(); })));
        }
        if (!model.rules.length) panel.append(Element('small', 'Always follow this path.'));
        for (const rule of model.rules) {
            const field = Input(rule.field, v => {
                const path = v.startsWith('payload.') ? v : 'payload.' + v;
                if (!fieldPattern.test(path)) {
                    field.setCustomValidity('Enter a payload field such as payload.score.');
                    field.reportValidity();
                    return;
                }
                field.setCustomValidity('');
                rule.field = path;
                this.update();
            });
            const row = Element('div', '', 'mj-workflow-rule');
            row.append(Field('Field', field), Field('Operator', Select(operators, rule.operator, v => { rule.operator = v; this.update(); })),
                Field('Value', Input(rule.literal, v => {
                    rule.literal = /^(true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?)$/.test(v) || /^"(?:[^"\\]|\\.)*"$/.test(v)
                        ? v : JSON.stringify(v);
                    this.update();
                })), Button('Remove', () => { model.rules.splice(model.rules.indexOf(rule), 1); this.update(); this.render(); }));
            panel.append(row);
        }
        panel.append(Button('Add rule', () => {
            model.rules.push({ field: '', operator: '===', literal: '""' });
            this.render();
        }));
    }

    private update(): void {
        if (!this.model || this.model.rules.some(r => !r.field)) return;
        this.commit(this.model.rules.map(r => r.field + ' ' + r.operator + ' ' + r.literal).join(this.model.join === 'AND' ? ' && ' : ' || '));
    }

    private commit(value: string): void {
        if (this.options.ReadOnly || this.source === value) return;
        this.source = value;
        this.options.OnPathPatch({ Condition: value });
    }
}
