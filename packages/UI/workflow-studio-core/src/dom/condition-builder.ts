import type { WorkflowDraftPath } from '../types.js';
import { Button, Element, Field, Input, Select } from './elements.js';

const MAX_CONNECTOR_PILL_LABEL_CHARS = 32; // Concise connector pill cap matching MAX_WORKFLOW_EDGE_PILL_CHARS

export interface WorkflowConditionOptions {
    Path: WorkflowDraftPath;
    Mode: 'simple' | 'pro';
    IsDecision?: boolean;
    ReadOnly?: boolean;
    /** Current authored visual pill label override (`VisualEdgesByID[pathID].Label`). */
    VisualLabel?: string;
    OnPathPatch: (patch: Partial<WorkflowDraftPath>) => void;
    /** Emits a concise connector pill label override (<= 32 chars) or `null` to clear back to the live rule. */
    OnVisualLabelChange?: (label: string | null) => void;
}

type Rule = { field: string; operator: string; literal: string };
const operators = ['===', '!==', '>=', '<=', '>', '<'];
const fieldSegment = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const numberPattern = /^-?\d+(?:\.\d+)?/;

function isValidFieldPath(value: string): boolean {
    if (!value.startsWith('payload.')) return false;
    const segments = value.slice('payload.'.length).split('.');
    return segments.length > 0 && segments.every((segment) => fieldSegment.test(segment));
}

function readFieldToken(source: string): { field: string; rest: string } | null {
    if (!source.startsWith('payload.')) return null;
    let i = 'payload.'.length;
    while (i < source.length && /[A-Za-z0-9_$.]/.test(source.charAt(i))) i++;
    const field = source.slice(0, i);
    if (!isValidFieldPath(field)) return null;
    return { field, rest: source.slice(i).trimStart() };
}

function readLiteralToken(source: string): { literal: string; rest: string } | null {
    if (source.startsWith('"')) {
        let i = 1;
        while (i < source.length) {
            if (source[i] === '\\') { i += 2; continue; }
            if (source[i] === '"') {
                const literal = source.slice(0, i + 1);
                try { JSON.parse(literal); } catch { return null; }
                return { literal, rest: source.slice(i + 1).trimStart() };
            }
            i++;
        }
        return null;
    }
    for (const kw of ['true', 'false', 'null']) {
        if (source.startsWith(kw) && (source.length === kw.length || /[\s&|]/.test(source.charAt(kw.length)))) {
            return { literal: kw, rest: source.slice(kw.length).trimStart() };
        }
    }
    const num = numberPattern.exec(source);
    if (num) {
        return { literal: num[0], rest: source.slice(num[0].length).trimStart() };
    }
    return null;
}

/** Parse only the dialect we emit. Never evaluate expressions or approximate mixed boolean precedence. */
function parse(source: string): { rules: Rule[]; join: string } | null {
    const rules: Rule[] = [];
    let join = '';
    let rest = source.trim();
    while (rest) {
        const fieldTok = readFieldToken(rest);
        if (!fieldTok) return null;
        const operator = operators.find((op) => fieldTok.rest.startsWith(op));
        if (!operator) return null;
        const afterOp = fieldTok.rest.slice(operator.length).trimStart();
        const litTok = readLiteralToken(afterOp);
        if (!litTok) return null;
        rules.push({ field: fieldTok.field, operator, literal: litTok.literal });
        rest = litTok.rest;
        if (!rest) break;
        const separator = rest.slice(0, 2);
        if (!['&&', '||'].includes(separator) || (join && join !== separator)) return null;
        join = separator;
        rest = rest.slice(2).trimStart();
        if (!rest) return null;
    }
    return { rules, join: join === '||' ? 'OR' : 'AND' };
}

export class MJWorkflowConditionBuilderController {
    private raw = false;
    private source: string;
    private visualLabel: string;
    private labelInput: HTMLInputElement | null = null;
    private model: ReturnType<typeof parse>;

    public constructor(private readonly host: HTMLElement, private readonly options: WorkflowConditionOptions) {
        this.source = options.Path.Condition ?? '';
        this.visualLabel = options.VisualLabel ?? '';
        this.model = parse(this.source);
        this.render();
    }

    public Destroy(): void {
        this.labelInput = null;
        this.host.replaceChildren();
    }

    /** Updates the displayed connector label input in place without tearing down DOM or losing editor state. */
    public SetVisualLabel(label: string | undefined): void {
        this.visualLabel = label ?? '';
        if (this.labelInput) {
            this.labelInput.value = this.visualLabel;
        }
    }

    private render(): void {
        const panel = Element('fieldset', '', 'mj-workflow-widget');
        panel.disabled = !!this.options.ReadOnly;
        this.host.replaceChildren(panel);
        panel.append(Element('legend', 'Follow this path when'));
        this.labelInput = null;
        if (this.options.OnVisualLabelChange || this.options.VisualLabel !== undefined) {
            const labelInput = Input(this.visualLabel, (value) => {
                const trimmed = value.trim().slice(0, MAX_CONNECTOR_PILL_LABEL_CHARS);
                this.visualLabel = trimmed;
                labelInput.value = trimmed;
                if (!this.options.ReadOnly) {
                    this.options.OnVisualLabelChange?.(trimmed ? trimmed : null);
                }
            });
            labelInput.maxLength = MAX_CONNECTOR_PILL_LABEL_CHARS;
            labelInput.placeholder = 'Auto from condition (max 32 chars)';
            labelInput.setAttribute('data-ws-path-label', '');
            this.labelInput = labelInput;
            panel.append(
                Field(
                    'Connector label',
                    labelInput,
                    'Short 2-5 word pill text shown on the canvas; clear to derive from the rule.',
                ),
            );
        }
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
                if (!isValidFieldPath(path)) {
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
