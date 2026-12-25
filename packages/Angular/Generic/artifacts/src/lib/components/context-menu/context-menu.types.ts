/**
 * Thin Angular-layer facade delegating context-menu contracts to
 * `@memberjunction/artifacts-core` (L0) and `@memberjunction/artifacts-core/dom` (L1).
 */

import type {
  ContextMenuActionItem as CoreContextMenuActionItem,
  ContextMenuAnchorRect as CoreContextMenuAnchorRect,
  ContextMenuCommandBase as CoreContextMenuCommandBase,
  ContextMenuComputedPlacement as CoreContextMenuComputedPlacement,
  ContextMenuHeaderItem as CoreContextMenuHeaderItem,
  ContextMenuItem as CoreContextMenuItem,
  ContextMenuItemRole as CoreContextMenuItemRole,
  ContextMenuPanelDimensions as CoreContextMenuPanelDimensions,
  ContextMenuPoint as CoreContextMenuPoint,
  ContextMenuSeparatorItem as CoreContextMenuSeparatorItem,
  ContextMenuSubmenuItem as CoreContextMenuSubmenuItem,
  ContextMenuSwatchOption as CoreContextMenuSwatchOption,
  ContextMenuSwatchRowItem as CoreContextMenuSwatchRowItem,
  ContextMenuViewportSize as CoreContextMenuViewportSize,
} from '@memberjunction/artifacts-core';
import type {
  ContextMenuState as CoreContextMenuState,
  TouchContextMenuMonitorOptions as CoreTouchContextMenuMonitorOptions,
  TouchContextMenuTrigger as CoreTouchContextMenuTrigger,
} from '@memberjunction/artifacts-core/dom';

export type ContextMenuCommandBase = CoreContextMenuCommandBase;
export type ContextMenuItemRole = CoreContextMenuItemRole;
export type ContextMenuSwatchOption<TPayload = ContextMenuCommandBase> = CoreContextMenuSwatchOption<TPayload>;
export type ContextMenuActionItem<TPayload = ContextMenuCommandBase> = CoreContextMenuActionItem<TPayload>;
export type ContextMenuSubmenuItem<TPayload = ContextMenuCommandBase> = CoreContextMenuSubmenuItem<TPayload>;
export type ContextMenuSwatchRowItem<TPayload = ContextMenuCommandBase> = CoreContextMenuSwatchRowItem<TPayload>;
export type ContextMenuSeparatorItem = CoreContextMenuSeparatorItem;
export type ContextMenuHeaderItem = CoreContextMenuHeaderItem;
export type ContextMenuItem<TPayload = ContextMenuCommandBase> = CoreContextMenuItem<TPayload>;
export type ContextMenuPoint = CoreContextMenuPoint;
export type ContextMenuViewportSize = CoreContextMenuViewportSize;
export type ContextMenuPanelDimensions = CoreContextMenuPanelDimensions;
export type ContextMenuAnchorRect = CoreContextMenuAnchorRect;
export type ContextMenuComputedPlacement = CoreContextMenuComputedPlacement;
export type ContextMenuState<TPayload = ContextMenuCommandBase> = CoreContextMenuState<TPayload>;
export type TouchContextMenuTrigger = CoreTouchContextMenuTrigger;
export type TouchContextMenuMonitorOptions = CoreTouchContextMenuMonitorOptions;
