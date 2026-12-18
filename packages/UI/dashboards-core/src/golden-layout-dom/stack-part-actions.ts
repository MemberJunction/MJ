/**
 * @fileoverview Pure-JS DOM builder for Golden Layout stack header part action buttons.
 * Exported exclusively from `@memberjunction/dashboards-core/golden-layout-dom`.
 */

/** What a part button in a stack header asks for. */
export type StackAction = 'edit' | 'remove';

/** A click on a stack header's part button: the action, and the panel in the stack's active tab. */
export interface StackActionEvent {
    Action: StackAction;
    PanelId: string;
}

/** The class of the group that holds a stack header's part buttons. */
export const STACK_PART_ACTIONS_CLASS = 'dashboard-stack-actions';

interface StackPartActionSpec {
    Action: StackAction;
    Label: string;
    Icon: string;
    Variant: 'secondary' | 'flat';
}

const STACK_PART_ACTIONS: readonly StackPartActionSpec[] = [
    { Action: 'edit', Label: 'Edit part', Icon: 'fa-solid fa-sliders', Variant: 'secondary' },
    { Action: 'remove', Label: 'Remove', Icon: 'fa-solid fa-trash-can', Variant: 'flat' },
];

/**
 * Builds the part action buttons for a Golden Layout stack header outside any UI framework.
 */
export function BuildStackPartActions(onAction: (action: StackAction) => void): HTMLElement {
    const group = document.createElement('div');
    group.className = STACK_PART_ACTIONS_CLASS;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Part actions');
    for (const spec of STACK_PART_ACTIONS) {
        group.appendChild(buildButton(spec, onAction));
    }
    return group;
}

/** Names each button for the active part, for example `"Edit part Revenue"` and `"Remove Revenue"`. */
export function LabelStackPartActions(group: HTMLElement, partTitle: string): void {
    for (const button of Array.from(group.querySelectorAll<HTMLButtonElement>('button[data-stack-action]'))) {
        const label = button.dataset['label'] ?? '';
        button.setAttribute('aria-label', partTitle ? `${label} ${partTitle}` : label);
    }
}

function buildButton(spec: StackPartActionSpec, onAction: (action: StackAction) => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mj-btn mj-btn--${spec.Variant} mj-btn--sm`;
    button.dataset['stackAction'] = spec.Action;
    button.dataset['label'] = spec.Label;
    const icon = document.createElement('i');
    icon.className = spec.Icon;
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon, document.createTextNode(spec.Label));
    button.addEventListener('click', () => onAction(spec.Action));
    return button;
}
