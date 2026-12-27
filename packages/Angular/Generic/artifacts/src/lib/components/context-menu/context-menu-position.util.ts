/**
 * Thin Angular-layer facade delegating context-menu geometry/normalization to
 * `@memberjunction/artifacts-core` (L0) and DOM event/touch helpers to
 * `@memberjunction/artifacts-core/dom` (L1).
 */

import {
  ComputeRootMenuPlacement as CoreComputeRootMenuPlacement,
  ComputeSubmenuPlacement as CoreComputeSubmenuPlacement,
  FormatMenuShortcut as CoreFormatMenuShortcut,
  IsMovingTowardSubmenu as CoreIsMovingTowardSubmenu,
  IsPointInTriangle as CoreIsPointInTriangle,
  NormalizeContextMenuItems as CoreNormalizeContextMenuItems,
} from '@memberjunction/artifacts-core';
import {
  ComputeElementContextMenuAnchor as CoreComputeElementContextMenuAnchor,
  IsKeyboardContextMenuShortcut as CoreIsKeyboardContextMenuShortcut,
  IsNativeContextMenuTarget as CoreIsNativeContextMenuTarget,
  ShouldBypassCustomContextMenu as CoreShouldBypassCustomContextMenu,
  TouchContextMenuMonitor as CoreTouchContextMenuMonitor,
} from '@memberjunction/artifacts-core/dom';

export const FormatMenuShortcut = CoreFormatMenuShortcut;
export const ComputeRootMenuPlacement = CoreComputeRootMenuPlacement;
export const ComputeSubmenuPlacement = CoreComputeSubmenuPlacement;
export const IsPointInTriangle = CoreIsPointInTriangle;
export const IsMovingTowardSubmenu = CoreIsMovingTowardSubmenu;
export const NormalizeContextMenuItems = CoreNormalizeContextMenuItems;
export const IsKeyboardContextMenuShortcut = CoreIsKeyboardContextMenuShortcut;
export const ComputeElementContextMenuAnchor = CoreComputeElementContextMenuAnchor;
export const IsNativeContextMenuTarget = CoreIsNativeContextMenuTarget;
export const ShouldBypassCustomContextMenu = CoreShouldBypassCustomContextMenu;
export const TouchContextMenuMonitor = CoreTouchContextMenuMonitor;
export type TouchContextMenuMonitor = CoreTouchContextMenuMonitor;
