/**
 * Thin Angular-layer facade delegating whiteboard-context-menu to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  BuildWhiteboardContextMenu as Core_BuildWhiteboardContextMenu,
  BuildWhiteboardPageContextMenu as Core_BuildWhiteboardPageContextMenu,
  type WhiteboardContextMenuActionID as Core_WhiteboardContextMenuActionID,
  type WhiteboardContextMenuAction as Core_WhiteboardContextMenuAction,
  type WhiteboardPageContextMenuOptions as Core_WhiteboardPageContextMenuOptions,
} from '@memberjunction/whiteboard-core';

export const BuildWhiteboardContextMenu = Core_BuildWhiteboardContextMenu;
export const BuildWhiteboardPageContextMenu = Core_BuildWhiteboardPageContextMenu;
export type WhiteboardContextMenuActionID = Core_WhiteboardContextMenuActionID;
export type WhiteboardContextMenuAction = Core_WhiteboardContextMenuAction;
export type WhiteboardPageContextMenuOptions = Core_WhiteboardPageContextMenuOptions;
