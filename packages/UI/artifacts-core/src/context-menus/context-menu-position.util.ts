/**
 * Pure L0 geometry, collision clamping, safe-triangle corridor, shortcut formatting,
 * and menu-item normalization helpers for Productivity Suite context menus.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 * DOM event/touch helpers live in `@memberjunction/artifacts-core/dom`.
 */

import type {
  ContextMenuAnchorRect,
  ContextMenuCommandBase,
  ContextMenuComputedPlacement,
  ContextMenuItem,
  ContextMenuPanelDimensions,
  ContextMenuPoint,
  ContextMenuViewportSize,
} from './context-menu.types.js';

interface GlobalNavigatorHint {
  navigator?: {
    platform?: string;
    userAgent?: string;
  };
}

/**
 * Detects whether the current runtime platform is Apple (macOS/iOS/iPadOS)
 * and formats the appropriate keyboard shortcut badge.
 */
export function FormatMenuShortcut(
  macShortcut: string,
  winShortcut: string,
  isMac?: boolean,
): string {
  let applePlatform: boolean;
  if (typeof isMac === 'boolean') {
    applePlatform = isMac;
  } else {
    const nav = (globalThis as GlobalNavigatorHint).navigator;
    if (nav) {
      const platformHint = nav.platform || nav.userAgent || '';
      applePlatform = /Mac|iPhone|iPad|iPod/i.test(platformHint);
    } else {
      applePlatform = false;
    }
  }
  return applePlatform ? macShortcut : winShortcut;
}

/**
 * Computes fixed-viewport placement for the root context menu panel with
 * edge collision flipping and viewport clamping.
 */
export function ComputeRootMenuPlacement(
  anchorX: number,
  anchorY: number,
  panel: ContextMenuPanelDimensions,
  viewport: ContextMenuViewportSize,
  edgeMargin = 8,
): ContextMenuComputedPlacement {
  const maxHeight = Math.max(160, viewport.Height - edgeMargin * 2);
  const effectiveHeight = Math.min(panel.Height, maxHeight);

  let left = anchorX;
  let flippedHorizontally = false;
  if (anchorX + panel.Width > viewport.Width - edgeMargin) {
    const flippedLeft = anchorX - panel.Width;
    left =
      flippedLeft >= edgeMargin
        ? flippedLeft
        : Math.max(edgeMargin, viewport.Width - panel.Width - edgeMargin);
    flippedHorizontally = true;
  }
  left = Math.max(edgeMargin, left);

  let top = anchorY;
  let flippedVertically = false;
  if (anchorY + effectiveHeight > viewport.Height - edgeMargin) {
    const flippedTop = anchorY - effectiveHeight;
    top =
      flippedTop >= edgeMargin
        ? flippedTop
        : Math.max(edgeMargin, viewport.Height - effectiveHeight - edgeMargin);
    flippedVertically = true;
  }
  top = Math.max(edgeMargin, top);

  return {
    Left: left,
    Top: top,
    MaxHeight: maxHeight,
    FlippedHorizontally: flippedHorizontally,
    FlippedVertically: flippedVertically,
  };
}

/**
 * Computes fixed-viewport placement for a cascading submenu panel relative
 * to its parent menu item rect, inheriting horizontal cascade direction when
 * an ancestor menu already flipped left.
 */
export function ComputeSubmenuPlacement(
  parentItemRect: ContextMenuAnchorRect,
  submenuPanel: ContextMenuPanelDimensions,
  viewport: ContextMenuViewportSize,
  parentFlippedHorizontally = false,
  overlapPx = 4,
  edgeMargin = 8,
): ContextMenuComputedPlacement {
  const maxHeight = Math.max(160, viewport.Height - edgeMargin * 2);
  const effectiveHeight = Math.min(submenuPanel.Height, maxHeight);

  const rightCandidate = parentItemRect.Right - overlapPx;
  const leftCandidate = parentItemRect.Left + overlapPx - submenuPanel.Width;
  const fitsRight = rightCandidate + submenuPanel.Width <= viewport.Width - edgeMargin;
  const fitsLeft = leftCandidate >= edgeMargin;

  let left: number;
  let flippedHorizontally: boolean;

  if (parentFlippedHorizontally) {
    if (fitsLeft) {
      left = leftCandidate;
      flippedHorizontally = true;
    } else if (fitsRight) {
      left = rightCandidate;
      flippedHorizontally = false;
    } else {
      left = edgeMargin;
      flippedHorizontally = true;
    }
  } else {
    if (fitsRight) {
      left = Math.max(edgeMargin, rightCandidate);
      flippedHorizontally = false;
    } else if (fitsLeft) {
      left = leftCandidate;
      flippedHorizontally = true;
    } else {
      left = Math.max(edgeMargin, viewport.Width - submenuPanel.Width - edgeMargin);
      flippedHorizontally = true;
    }
  }

  const preferredTop = parentItemRect.Top - 4;
  const maxTop = Math.max(edgeMargin, viewport.Height - effectiveHeight - edgeMargin);
  const clampedTop = Math.min(Math.max(edgeMargin, preferredTop), maxTop);
  const flippedVertically = clampedTop < preferredTop;

  return {
    Left: left,
    Top: clampedTop,
    MaxHeight: maxHeight,
    FlippedHorizontally: flippedHorizontally,
    FlippedVertically: flippedVertically,
  };
}

function triangleEdgeSign(
  p1: ContextMenuPoint,
  p2: ContextMenuPoint,
  p3: ContextMenuPoint,
): number {
  return (p1.X - p3.X) * (p2.Y - p3.Y) - (p2.X - p3.X) * (p1.Y - p3.Y);
}

/**
 * Returns true if `point` lies within (or on the boundary of) the non-degenerate
 * triangle formed by vertices `a`, `b`, and `c`.
 */
export function IsPointInTriangle(
  point: ContextMenuPoint,
  a: ContextMenuPoint,
  b: ContextMenuPoint,
  c: ContextMenuPoint,
): boolean {
  const area2 = Math.abs((b.X - a.X) * (c.Y - a.Y) - (c.X - a.X) * (b.Y - a.Y));
  if (area2 < 1e-6) {
    return false;
  }
  const d1 = triangleEdgeSign(point, a, b);
  const d2 = triangleEdgeSign(point, b, c);
  const d3 = triangleEdgeSign(point, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Checks whether the pointer is moving diagonally within the safe-triangle
 * corridor from `prevCursor` toward the open child `submenuRect`.
 */
export function IsMovingTowardSubmenu(
  cursor: ContextMenuPoint,
  prevCursor: ContextMenuPoint,
  submenuRect: ContextMenuAnchorRect,
  verticalPaddingPx = 8,
): boolean {
  const opensRight = submenuRect.Left >= prevCursor.X;
  const edgeX = opensRight ? submenuRect.Left : submenuRect.Right;
  const topCorner: ContextMenuPoint = { X: edgeX, Y: submenuRect.Top - verticalPaddingPx };
  const bottomCorner: ContextMenuPoint = { X: edgeX, Y: submenuRect.Bottom + verticalPaddingPx };
  return IsPointInTriangle(cursor, prevCursor, topCorner, bottomCorner);
}

function isContentItem<TPayload>(item: ContextMenuItem<TPayload>): boolean {
  return item.Kind !== 'separator' && item.Kind !== 'header';
}

/**
 * Strips leading separators, trailing separators, consecutive duplicate separators,
 * empty submenus (whose normalized children are empty), and section headers whose
 * section contains no actionable/content items.
 * Recursively normalizes submenu children without mutating the input array.
 */
export function NormalizeContextMenuItems<TPayload = ContextMenuCommandBase>(
  items: ReadonlyArray<ContextMenuItem<TPayload>>,
): ContextMenuItem<TPayload>[] {
  // Pass 1: Recursively normalize submenu children and strip empty submenus
  const withNormalizedChildren: ContextMenuItem<TPayload>[] = [];
  for (const item of items) {
    if (item.Kind === 'submenu') {
      const normalizedChildren = NormalizeContextMenuItems(item.Children);
      if (normalizedChildren.length === 0) {
        continue;
      }
      withNormalizedChildren.push({
        ...item,
        Children: normalizedChildren,
      });
    } else {
      withNormalizedChildren.push(item);
    }
  }

  // Pass 2: Drop headers that have no non-header/non-separator items in their section
  const withoutEmptyHeaders: ContextMenuItem<TPayload>[] = [];
  for (let i = 0; i < withNormalizedChildren.length; i++) {
    const current = withNormalizedChildren[i];
    if (current.Kind === 'header') {
      let hasSectionContent = false;
      for (let j = i + 1; j < withNormalizedChildren.length; j++) {
        const next = withNormalizedChildren[j];
        if (next.Kind === 'header') {
          break;
        }
        if (isContentItem(next)) {
          hasSectionContent = true;
          break;
        }
      }
      if (!hasSectionContent) {
        continue;
      }
    }
    withoutEmptyHeaders.push(current);
  }

  // Pass 3: Strip leading, trailing, and consecutive separators
  const normalized: ContextMenuItem<TPayload>[] = [];
  for (const item of withoutEmptyHeaders) {
    if (item.Kind === 'separator') {
      if (normalized.length === 0 || normalized[normalized.length - 1].Kind === 'separator') {
        continue;
      }
    }
    normalized.push(item);
  }

  while (normalized.length > 0 && normalized[normalized.length - 1].Kind === 'separator') {
    normalized.pop();
  }

  return normalized;
}
