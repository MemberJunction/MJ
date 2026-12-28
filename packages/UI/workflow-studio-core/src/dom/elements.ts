import type { WorkflowObject, WorkflowValue } from '../types.js';

export function Element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', style = ''): HTMLElementTagNameMap[K] {
    const item = document.createElement(tag);
    item.textContent = text;
    if (style) item.className = style;
    return item;
}

export function Button(text: string, click: () => void): HTMLButtonElement {
    const button = Element('button', text);
    button.type = 'button';
    button.onclick = click;
    return button;
}

export function Field(title: string, control: HTMLElement, description?: string | null): HTMLLabelElement {
    const field = Element('label', title);
    control.setAttribute('aria-label', title);
    field.append(control);
    if (description) field.append(Element('small', description));
    return field;
}

export function Input(value: string, change: (text: string) => void, type = 'text'): HTMLInputElement {
    const input = Element('input');
    input.type = type;
    input.value = value;
    input.onchange = () => change(input.value);
    return input;
}

export function Select(options: string[], selected: string, change: (value: string) => void): HTMLSelectElement {
    const select = Element('select');
    for (const value of options) select.add(new Option(value, value));
    select.value = selected;
    select.onchange = () => change(select.value);
    return select;
}

export function ObjectValue(value: WorkflowValue | undefined): WorkflowObject {
    const parsed: WorkflowValue | undefined = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Enter a JSON object.');
    return parsed;
}

export function JsonField(value: WorkflowValue, change: (data: WorkflowObject) => void): HTMLTextAreaElement {
    const area = Element('textarea');
    area.value = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    area.oninput = () => area.setCustomValidity('');
    area.onchange = () => {
        try {
            change(ObjectValue(area.value));
        } catch {
            area.setCustomValidity('Enter a valid JSON object.');
            area.reportValidity();
        }
    };
    return area;
}
