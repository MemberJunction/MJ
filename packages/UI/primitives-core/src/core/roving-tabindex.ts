/**
 * Pure roving-tabindex and composite keyboard navigation state model shared across bindings.
 * Zero DOM dependencies: bindings supply item descriptors or element lists and execute the decision.
 */

import type { RowItemRole } from './types.js';

/** Minimal item state needed to resolve which item in a listbox/menu receives `tabindex="0"`. */
export interface RovingItemDescriptor {
  Id: string;
  Disabled: boolean;
  Selected: boolean;
}

/** Action classification returned by {@link ResolveRowKeyAction}. */
export type RowKeyAction =
  | 'activate'
  | 'defer-space'
  | 'move-next'
  | 'move-prev'
  | 'move-first'
  | 'move-last'
  | 'none';

/** Whether an interactive row role participates in composite container roving tabindex. */
export function IsCompositeRowRole(role: RowItemRole): boolean {
  return role === 'option' || role === 'menuitem' || role === 'menuitemradio';
}

/**
 * Resolves the single item ID that holds `tabindex="0"` within a composite container:
 * prefers the first enabled selected item, otherwise falls back to the first enabled item.
 */
export function ResolveRovingContainerTabStopId(items: readonly RovingItemDescriptor[]): string | null {
  const enabledSelected = items.find((item) => !item.Disabled && item.Selected);
  if (enabledSelected) {
    return enabledSelected.Id;
  }
  const firstEnabled = items.find((item) => !item.Disabled);
  return firstEnabled ? firstEnabled.Id : null;
}

/**
 * Classifies a `keydown` event for an interactive row into a semantic action.
 */
export function ResolveRowKeyAction(params: {
  Key: string;
  Interactive: boolean;
  Disabled: boolean;
  ItemRole: RowItemRole;
  Orientation?: 'vertical' | 'horizontal';
}): RowKeyAction {
  if (!params.Interactive || params.Disabled) {
    return 'none';
  }
  if (params.Key === 'Enter') {
    return 'activate';
  }
  if (params.Key === ' ') {
    return 'defer-space';
  }
  if (!IsCompositeRowRole(params.ItemRole)) {
    return 'none';
  }
  const horizontal = params.Orientation === 'horizontal';
  const nextKey = horizontal ? 'ArrowRight' : 'ArrowDown';
  const prevKey = horizontal ? 'ArrowLeft' : 'ArrowUp';
  if (params.Key === nextKey) return 'move-next';
  if (params.Key === prevKey) return 'move-prev';
  if (params.Key === 'Home') return 'move-first';
  if (params.Key === 'End') return 'move-last';
  return 'none';
}

/**
 * Resolves a `keyup` event for Spacebar activation per native button/option semantics.
 */
export function ResolveRowKeyUpAction(params: {
  Key: string;
  Interactive: boolean;
  Disabled: boolean;
}): 'activate' | 'none' {
  if (!params.Interactive || params.Disabled) {
    return 'none';
  }
  return params.Key === ' ' ? 'activate' : 'none';
}

/**
 * Computes the next focusable index inside a composite container, skipping disabled items with wrap-around.
 */
export function ResolveNextRovingIndex(params: {
  Action: Extract<RowKeyAction, 'move-next' | 'move-prev' | 'move-first' | 'move-last'>;
  CurrentIndex: number;
  ItemCount: number;
  DisabledIndices?: ReadonlySet<number>;
}): number | null {
  const { Action, CurrentIndex, ItemCount, DisabledIndices } = params;
  if (ItemCount <= 0) {
    return null;
  }
  const isEnabled = (idx: number): boolean => !(DisabledIndices?.has(idx) ?? false);
  const start = resolveStartIndex(Action, CurrentIndex, ItemCount);
  const step = Action === 'move-prev' || Action === 'move-last' ? -1 : 1;
  for (let offset = 0; offset < ItemCount; offset++) {
    const candidate = (start + offset * step + ItemCount * 2) % ItemCount;
    if (isEnabled(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveStartIndex(
  action: Extract<RowKeyAction, 'move-next' | 'move-prev' | 'move-first' | 'move-last'>,
  currentIndex: number,
  itemCount: number,
): number {
  if (action === 'move-first') return 0;
  if (action === 'move-last') return itemCount - 1;
  if (action === 'move-next') return currentIndex < 0 ? 0 : (currentIndex + 1) % itemCount;
  return currentIndex <= 0 ? itemCount - 1 : currentIndex - 1;
}
