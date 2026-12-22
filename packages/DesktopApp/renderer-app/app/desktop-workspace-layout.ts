/**
 * Pure layout state, bounds, and serialization helpers for the Desktop workspace panels.
 * Persisted via `UserInfoEngine` (`MJ: User Settings`), never browser WebStorage.
 */

export const DESKTOP_WORKSPACE_LAYOUT_SETTING_KEY = 'desktop.workspace.layout';

export const DEFAULT_RAIL_WIDTH_PX = 224; // Default primary navigation rail width
export const MIN_RAIL_WIDTH_PX = 180; // Minimum width so rail navigation labels stay readable
export const MAX_RAIL_WIDTH_PX = 360; // Maximum rail width to preserve workspace content area

export const DEFAULT_CONVERSATIONS_WIDTH_PX = 248; // Default Conversations sublist panel width
export const MIN_CONVERSATIONS_WIDTH_PX = 180; // Minimum width so conversation titles stay readable
export const MAX_CONVERSATIONS_WIDTH_PX = 420; // Maximum Conversations sublist width to preserve chat area

export const KEYBOARD_RESIZE_STEP_PX = 16; // Accessible arrow-key width increment for panel splitters

/** Persisted visibility and pixel width configuration for Desktop workspace side panels. */
export interface DesktopWorkspaceLayoutState {
  readonly RailVisible: boolean;
  readonly RailWidth: number;
  readonly ConversationsVisible: boolean;
  readonly ConversationsWidth: number;
}

/** Returns the default Desktop workspace panel layout state. */
export function DefaultDesktopWorkspaceLayout(): DesktopWorkspaceLayoutState {
  return {
    RailVisible: true,
    RailWidth: DEFAULT_RAIL_WIDTH_PX,
    ConversationsVisible: true,
    ConversationsWidth: DEFAULT_CONVERSATIONS_WIDTH_PX,
  };
}

/** Clamps a candidate panel width into `[min, max]`, returning `fallback` for non-finite values. */
export function ClampPanelWidth(width: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(width)) {
    return fallback;
  }
  return Math.round(Math.min(max, Math.max(min, width)));
}

/** Parses a JSON setting string from `UserInfoEngine` into a validated layout state. */
export function ParseDesktopWorkspaceLayout(raw: string | undefined): DesktopWorkspaceLayoutState {
  const defaults = DefaultDesktopWorkspaceLayout();
  if (!raw) {
    return defaults;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return defaults;
    }
    const candidate = parsed as Partial<Record<keyof DesktopWorkspaceLayoutState, unknown>>;
    return {
      RailVisible: typeof candidate.RailVisible === 'boolean' ? candidate.RailVisible : defaults.RailVisible,
      RailWidth:
        typeof candidate.RailWidth === 'number'
          ? ClampPanelWidth(candidate.RailWidth, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, defaults.RailWidth)
          : defaults.RailWidth,
      ConversationsVisible:
        typeof candidate.ConversationsVisible === 'boolean'
          ? candidate.ConversationsVisible
          : defaults.ConversationsVisible,
      ConversationsWidth:
        typeof candidate.ConversationsWidth === 'number'
          ? ClampPanelWidth(
              candidate.ConversationsWidth,
              MIN_CONVERSATIONS_WIDTH_PX,
              MAX_CONVERSATIONS_WIDTH_PX,
              defaults.ConversationsWidth
            )
          : defaults.ConversationsWidth,
    };
  } catch {
    return defaults;
  }
}

/** Serializes a Desktop workspace panel layout state for persistence in `UserInfoEngine`. */
export function SerializeDesktopWorkspaceLayout(layout: DesktopWorkspaceLayoutState): string {
  const normalized: DesktopWorkspaceLayoutState = {
    RailVisible: layout.RailVisible,
    RailWidth: ClampPanelWidth(layout.RailWidth, MIN_RAIL_WIDTH_PX, MAX_RAIL_WIDTH_PX, DEFAULT_RAIL_WIDTH_PX),
    ConversationsVisible: layout.ConversationsVisible,
    ConversationsWidth: ClampPanelWidth(
      layout.ConversationsWidth,
      MIN_CONVERSATIONS_WIDTH_PX,
      MAX_CONVERSATIONS_WIDTH_PX,
      DEFAULT_CONVERSATIONS_WIDTH_PX
    ),
  };
  return JSON.stringify(normalized);
}
