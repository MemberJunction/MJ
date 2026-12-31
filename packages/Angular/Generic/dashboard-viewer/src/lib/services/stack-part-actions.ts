/**
 * Thin Angular-layer facade over `@memberjunction/dashboards-core/golden-layout-dom` stack actions.
 */
import {
    BuildStackPartActions as CoreBuildStackPartActions,
    LabelStackPartActions as CoreLabelStackPartActions,
    STACK_PART_ACTIONS_CLASS as CORE_STACK_PART_ACTIONS_CLASS,
    type StackAction,
} from '@memberjunction/dashboards-core/golden-layout-dom';

export const STACK_PART_ACTIONS_CLASS = CORE_STACK_PART_ACTIONS_CLASS;

export function BuildStackPartActions(onAction: (action: StackAction) => void): HTMLElement {
    return CoreBuildStackPartActions(onAction);
}

export function LabelStackPartActions(group: HTMLElement, partTitle: string): void {
    CoreLabelStackPartActions(group, partTitle);
}
