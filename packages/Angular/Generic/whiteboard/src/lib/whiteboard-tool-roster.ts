/**
 * Thin Angular-layer facade delegating whiteboard-tool-roster to `@memberjunction/whiteboard-core` (L0).
 * Preserves `@memberjunction/ng-whiteboard` public TypeScript surface with zero duplicated engine logic.
 */

import {
  WHITEBOARD_TOOLS as Core_WHITEBOARD_TOOLS,
  IsKnownTool as Core_IsKnownTool,
  IsToolAllowed as Core_IsToolAllowed,
  VisibleToolbarEntries as Core_VisibleToolbarEntries,
  SameRoster as Core_SameRoster,
  ClampToolToRoster as Core_ClampToolToRoster,
  type WhiteboardTool as Core_WhiteboardTool,
  type WhiteboardToolRoster as Core_WhiteboardToolRoster,
} from '@memberjunction/whiteboard-core';

export const WHITEBOARD_TOOLS = Core_WHITEBOARD_TOOLS;
export const IsKnownTool = Core_IsKnownTool;
export const IsToolAllowed = Core_IsToolAllowed;
export const VisibleToolbarEntries = Core_VisibleToolbarEntries;
export const SameRoster = Core_SameRoster;
export const ClampToolToRoster = Core_ClampToolToRoster;
export type WhiteboardTool = Core_WhiteboardTool;
export type WhiteboardToolRoster = Core_WhiteboardToolRoster;
