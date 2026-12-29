/**
 * @fileoverview Pure, framework-agnostic types, layout preference normalization,
 * section resolution, and AI agent context builder for the Unified Lists Hub
 * inside Data Explorer (`ListsHubResource`).
 */

/** Available sections inside the Data Explorer Unified Lists Hub. */
export type ListsHubSection = 'browse' | 'shared' | 'refreshes' | 'operations' | 'categories';

/** Grouping category for sections in the Command Studio left rail. */
export type ListsHubSectionGroup = 'collections' | 'automation' | 'organization';

/** Descriptor for a single navigation section in the Lists Hub rail. */
export interface ListsHubSectionItem {
  Key: ListsHubSection;
  Label: string;
  ShortLabel: string;
  Icon: string;
  Description: string;
  Group: ListsHubSectionGroup;
}

/** User-persisted layout preferences for the Unified Lists Hub (via UserInfoEngine). */
export interface ListsHubLayoutPrefs {
  RailWidth: number;
  RailCollapsed: boolean;
  ActiveSection: ListsHubSection;
}

/** Live badge counts displayed beside sections in the Lists Hub left rail. */
export interface ListsHubSectionCounts {
  AllLists: number;
  SharedWithMe: number;
  SelfUpdating: number;
  AttentionCount: number;
  Categories: number;
}

/** Snapshot passed by `ListsHubResource` to build its AI agent context payload. */
export interface ListsHubAgentContextInput {
  ActiveSection: ListsHubSection;
  RailCollapsed: boolean;
  RailWidth: number;
  Counts: ListsHubSectionCounts;
}

/** UserInfoEngine setting key for the Unified Lists Hub layout preferences. */
export const LISTS_HUB_LAYOUT_PREFS_KEY = 'DataExplorer.ListsHub.Layout.v1';

/** Default left navigation rail width in pixels (matches Command Studio aesthetic). */
export const LISTS_HUB_DEFAULT_RAIL_WIDTH = 248;

/** Minimum usable left navigation rail width in pixels for drag-resize clamping. */
export const LISTS_HUB_MIN_RAIL_WIDTH = 188;

/** Maximum left navigation rail width in pixels to preserve main canvas space. */
export const LISTS_HUB_MAX_RAIL_WIDTH = 380;

/** Default persisted layout preferences when a user opens Lists Hub for the first time. */
export const DEFAULT_LISTS_HUB_LAYOUT_PREFS: Readonly<ListsHubLayoutPrefs> = {
  RailWidth: LISTS_HUB_DEFAULT_RAIL_WIDTH,
  RailCollapsed: false,
  ActiveSection: 'browse',
};

/** Ordered catalog of sections hosted by the Unified Lists Hub. */
export const LISTS_HUB_SECTIONS: readonly ListsHubSectionItem[] = [
  {
    Key: 'browse',
    Label: 'All Lists',
    ShortLabel: 'All Lists',
    Icon: 'fa-solid fa-list-check',
    Description: 'Browse, filter, and organize record lists across all accessible entities',
    Group: 'collections',
  },
  {
    Key: 'shared',
    Label: 'Shared With Me',
    ShortLabel: 'Shared',
    Icon: 'fa-solid fa-share-nodes',
    Description: 'Lists shared directly with you by teammates',
    Group: 'collections',
  },
  {
    Key: 'refreshes',
    Label: 'View Refreshes',
    ShortLabel: 'Refreshes',
    Icon: 'fa-solid fa-rotate',
    Description: 'Dynamic view- and query-backed self-updating lists and schedules',
    Group: 'automation',
  },
  {
    Key: 'operations',
    Label: 'Set Operations',
    ShortLabel: 'Operations',
    Icon: 'fa-solid fa-diagram-project',
    Description: 'Visualize overlaps and compose Union, Intersection, or Difference lists',
    Group: 'automation',
  },
  {
    Key: 'categories',
    Label: 'Categories',
    ShortLabel: 'Categories',
    Icon: 'fa-solid fa-tags',
    Description: 'Organize lists into hierarchical folders',
    Group: 'organization',
  },
];

/** Ordered section groups rendered in the Lists Hub left rail. */
export const LISTS_HUB_RAIL_GROUPS: readonly { Key: ListsHubSectionGroup; Label: string }[] = [
  { Key: 'collections', Label: 'Collections' },
  { Key: 'automation', Label: 'Automation & Analysis' },
  { Key: 'organization', Label: 'Organization' },
];

/**
 * Type guard verifying whether a string is a valid {@link ListsHubSection}.
 */
export function IsListsHubSection(value: unknown): value is ListsHubSection {
  return (
    value === 'browse' ||
    value === 'shared' ||
    value === 'refreshes' ||
    value === 'operations' ||
    value === 'categories'
  );
}

/**
 * Resolve a section key or display label (exact or partial, case-insensitive)
 * to a canonical {@link ListsHubSection}. Used by URL query-param parsing and
 * AI agent tools.
 */
export function ResolveListsHubSection(input: string | null | undefined): ListsHubSection | null {
  const normalized = (input ?? '').trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (IsListsHubSection(normalized)) {
    return normalized;
  }
  // Exact label / short-label match
  const exact = LISTS_HUB_SECTIONS.find(
    (s) => s.Label.toLowerCase() === normalized || s.ShortLabel.toLowerCase() === normalized
  );
  if (exact) {
    return exact.Key;
  }
  // Common legacy/shorthand aliases
  if (normalized === 'all' || normalized === 'lists' || normalized === 'all lists') {
    return 'browse';
  }
  if (normalized === 'shared with me' || normalized === 'shares') {
    return 'shared';
  }
  if (normalized === 'refresh' || normalized === 'view refreshes' || normalized === 'auto-refresh') {
    return 'refreshes';
  }
  if (normalized === 'venn' || normalized === 'set operations' || normalized === 'ops' || normalized === 'compose') {
    return 'operations';
  }
  if (normalized === 'category' || normalized === 'folders') {
    return 'categories';
  }
  // Partial contains match on label
  const partial = LISTS_HUB_SECTIONS.find((s) => s.Label.toLowerCase().includes(normalized));
  return partial ? partial.Key : null;
}

/**
 * Look up section metadata by key, falling back to the primary `browse` section.
 */
export function GetListsHubSectionMeta(section: ListsHubSection): ListsHubSectionItem {
  return LISTS_HUB_SECTIONS.find((s) => s.Key === section) ?? LISTS_HUB_SECTIONS[0];
}

/**
 * Clamp and validate persisted layout preferences loaded from `UserInfoEngine`.
 */
export function NormalizeListsHubLayoutPrefs(
  raw: Partial<ListsHubLayoutPrefs> | null | undefined
): ListsHubLayoutPrefs {
  const rawWidth = typeof raw?.RailWidth === 'number' && Number.isFinite(raw.RailWidth)
    ? Math.round(raw.RailWidth)
    : LISTS_HUB_DEFAULT_RAIL_WIDTH;
  const clampedWidth = Math.min(
    LISTS_HUB_MAX_RAIL_WIDTH,
    Math.max(LISTS_HUB_MIN_RAIL_WIDTH, rawWidth)
  );
  const collapsed = typeof raw?.RailCollapsed === 'boolean' ? raw.RailCollapsed : false;
  const activeSection = IsListsHubSection(raw?.ActiveSection) ? raw.ActiveSection : 'browse';

  return {
    RailWidth: clampedWidth,
    RailCollapsed: collapsed,
    ActiveSection: activeSection,
  };
}

/**
 * Build the structured AI agent context payload for the Unified Lists Hub.
 */
export function BuildListsHubAgentContext(input: ListsHubAgentContextInput): Record<string, unknown> {
  const meta = GetListsHubSectionMeta(input.ActiveSection);
  return {
    Surface: 'ListsHub',
    ActiveSection: input.ActiveSection,
    ActiveSectionLabel: meta.Label,
    RailCollapsed: input.RailCollapsed,
    RailWidth: input.RailWidth,
    Counts: {
      AllLists: input.Counts.AllLists,
      SharedWithMe: input.Counts.SharedWithMe,
      SelfUpdating: input.Counts.SelfUpdating,
      AttentionCount: input.Counts.AttentionCount,
      Categories: input.Counts.Categories,
    },
    AvailableSections: LISTS_HUB_SECTIONS.map((s) => ({ Key: s.Key, Label: s.Label })),
  };
}
