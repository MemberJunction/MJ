/**
 * @fileoverview Placement and keyboard helpers for Home's fixed-position menus: the pin options menu and the
 * Dashboards switcher. Pure, so they are tested without a browser.
 */

/** The trigger's box in viewport pixels. */
export interface MenuAnchor {
  Left: number;
  Right: number;
  Top: number;
  Bottom: number;
}

/** The viewport size in pixels. */
export interface MenuViewport {
  Width: number;
  Height: number;
}

/** Where a fixed-position menu goes, in viewport pixels. */
export interface MenuPlacement {
  Left: number;
  Top: number;
  /** The tallest the menu can be: the room on its side of the trigger, and never less than 120px. */
  MaxHeight: number;
  /** Optional clamped width when a menu or submenu adapts to narrow/mobile viewports. */
  Width?: number;
}

/** Viewport width threshold below which a flyout submenu switches to inline drill-in mode. */
export const COMPACT_SUBMENU_BREAKPOINT_PX = 760;

const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;
/** The smallest max height a menu gets, so a menu with little room stays usable. */
const MENU_MIN_MAX_HEIGHT = 120;

/** The box of an element, as a menu anchor. */
export function MenuAnchorOf(element: Element): MenuAnchor {
  const rect = element.getBoundingClientRect();
  return { Left: rect.left, Right: rect.right, Top: rect.top, Bottom: rect.bottom };
}

/**
 * Places a menu under its trigger. 'right' lines up the right edges; when that passes the viewport's left margin, the
 * menu lines up with the trigger's left edge instead. The menu stays inside the side margins. With a known height (the
 * menu's full height), a menu that does not fit below opens above the trigger when it fits there. `MaxHeight` is the
 * room on the side the menu opens to: down to the bottom margin, or up to the top margin.
 */
export function PlaceMenu(anchor: MenuAnchor, width: number, height: number, align: 'left' | 'right', viewport: MenuViewport): MenuPlacement {
  const effectiveWidth = Math.min(width, Math.max(200, viewport.Width - VIEWPORT_MARGIN * 2));
  let left = align === 'right' ? anchor.Right - effectiveWidth : anchor.Left;
  if (align === 'right' && left < VIEWPORT_MARGIN) {
    left = anchor.Left;
  }
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, viewport.Width - effectiveWidth - VIEWPORT_MARGIN));
  const below = anchor.Bottom + MENU_GAP;
  const above = anchor.Top - MENU_GAP - height;
  const opensAbove = height > 0 && below + height > viewport.Height - VIEWPORT_MARGIN && above >= VIEWPORT_MARGIN;
  const room = opensAbove ? anchor.Top - MENU_GAP - VIEWPORT_MARGIN : viewport.Height - VIEWPORT_MARGIN - below;
  return { Left: left, Top: opensAbove ? above : below, MaxHeight: Math.max(MENU_MIN_MAX_HEIGHT, room), Width: effectiveWidth };
}

/**
 * Places a flyout submenu beside its parent menu item, automatically shrinking width to fit the available side
 * room while staying inside viewport margins.
 */
export function PlaceSubmenu(
  rowAnchor: MenuAnchor,
  parentMenuAnchor: MenuAnchor,
  preferredWidth: number,
  height: number,
  viewport: MenuViewport
): MenuPlacement {
  const roomLeft = parentMenuAnchor.Left - MENU_GAP - VIEWPORT_MARGIN;
  const roomRight = viewport.Width - parentMenuAnchor.Right - MENU_GAP - VIEWPORT_MARGIN;
  const openLeft = roomLeft >= roomRight;
  const availableWidth = Math.max(240, openLeft ? roomLeft : roomRight);
  const width = Math.min(preferredWidth, availableWidth, viewport.Width - VIEWPORT_MARGIN * 2);

  let left = openLeft
    ? parentMenuAnchor.Left - width - MENU_GAP
    : parentMenuAnchor.Right + MENU_GAP;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, viewport.Width - width - VIEWPORT_MARGIN));

  const maxHeight = Math.max(MENU_MIN_MAX_HEIGHT, viewport.Height - VIEWPORT_MARGIN * 2);
  const effectiveHeight = height > 0 ? Math.min(height, maxHeight) : 0;
  let top = rowAnchor.Top - 6;
  if (effectiveHeight > 0 && top + effectiveHeight > viewport.Height - VIEWPORT_MARGIN) {
    top = viewport.Height - VIEWPORT_MARGIN - effectiveHeight;
  }
  top = Math.max(VIEWPORT_MARGIN, top);

  return { Left: left, Top: top, MaxHeight: Math.max(MENU_MIN_MAX_HEIGHT, viewport.Height - VIEWPORT_MARGIN - top), Width: width };
}

/**
 * The menu row to focus for ArrowDown, ArrowUp, Home or End. `current` is the focused row, or -1 when focus is outside
 * the rows (the filter box). Home and End only act on a row, so they still move the caret in the filter box.
 */
export function NextMenuFocusIndex(key: string, current: number, count: number): number | null {
  if (count === 0) {
    return null;
  }
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : (current + 1) % count;
    case 'ArrowUp':
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case 'Home':
      return current < 0 ? null : 0;
    case 'End':
      return current < 0 ? null : count - 1;
    default:
      return null;
  }
}
