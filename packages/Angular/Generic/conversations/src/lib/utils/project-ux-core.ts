/**
 * Pure L0 headless utilities for MemberJunction Projects UX:
 * - Curated semantic color & Font Awesome 6 icon catalogs
 * - Project search filtering, relevance sorting, and command-palette item building
 * - Keyboard navigation index math (ArrowUp/ArrowDown wrap-around & safe initial focus)
 * - Visibility, permission-level, and item-count breakdown formatters
 *
 * Strictly framework-free and MJ-runtime-free: zero `@angular/*`, zero `@memberjunction/*`,
 * and zero DOM globals so any Web, Angular, React, or React Native surface can share one source.
 */

export type ProjectColorKey =
  | 'blue'
  | 'indigo'
  | 'violet'
  | 'emerald'
  | 'teal'
  | 'amber'
  | 'rose'
  | 'slate';

export type ProjectVisibilityKind = 'Private' | 'Shared' | 'Public';

export type ProjectPermissionLevel = 'View' | 'Edit' | 'Owner';

export type ProjectPrincipalType = 'User' | 'Role';

export interface ProjectSemanticColorOption {
  readonly Key: ProjectColorKey;
  readonly Label: string;
  /** Canonical hex value persisted to `MJ: Projects.Color` for cross-surface compatibility. */
  readonly CanonicalHex: string;
  /** CSS class suffix applied to semantic-token-styled chips and badges (`mj-proj-color-<Key>`). */
  readonly CssClass: `mj-proj-color-${ProjectColorKey}`;
}

export interface ProjectSummaryModel {
  readonly ID: string;
  readonly Name: string;
  readonly Description: string | null;
  readonly Color: string | null;
  readonly Icon: string | null;
  readonly Visibility: ProjectVisibilityKind;
  readonly OwnerUserID: string | null;
  readonly ConversationCount: number;
  readonly ChildProjectCount?: number;
  readonly CanManage: boolean;
  readonly IsArchived?: boolean;
  readonly SharedPrincipalCount?: number;
}

export type ProjectPickerItem =
  | { readonly Kind: 'remove'; readonly CurrentProject: ProjectSummaryModel }
  | { readonly Kind: 'project'; readonly Project: ProjectSummaryModel; readonly IsCurrent: boolean }
  | { readonly Kind: 'create'; readonly Query: string; readonly IsExactMatch: boolean };

export interface VisibilityDisplayInfo {
  readonly Kind: ProjectVisibilityKind;
  readonly PillLabel: 'Private' | 'Shared' | 'Public';
  readonly IconClass: 'fa-lock' | 'fa-users' | 'fa-globe';
  readonly IsSharedStyle: boolean;
  readonly Tooltip: string;
}

export interface PermissionLevelOption {
  readonly Value: ProjectPermissionLevel;
  readonly Label: string;
  readonly ShortLabel: string;
  readonly Description: string;
}

export const DEFAULT_PROJECT_COLOR_KEY: ProjectColorKey = 'blue';
export const DEFAULT_PROJECT_ICON = 'fa-rocket';
export const FALLBACK_EXISTING_PROJECT_ICON = 'fa-folder';

export const PROJECT_SEMANTIC_COLORS: readonly ProjectSemanticColorOption[] = [
  { Key: 'blue', Label: 'MJ Blue', CanonicalHex: '#0076B6', CssClass: 'mj-proj-color-blue' },
  { Key: 'indigo', Label: 'Indigo', CanonicalHex: '#6366F1', CssClass: 'mj-proj-color-indigo' },
  { Key: 'violet', Label: 'Violet', CanonicalHex: '#8B5CF6', CssClass: 'mj-proj-color-violet' },
  { Key: 'emerald', Label: 'Emerald', CanonicalHex: '#10B981', CssClass: 'mj-proj-color-emerald' },
  { Key: 'teal', Label: 'Teal', CanonicalHex: '#14B8A6', CssClass: 'mj-proj-color-teal' },
  { Key: 'amber', Label: 'Amber', CanonicalHex: '#F59E0B', CssClass: 'mj-proj-color-amber' },
  { Key: 'rose', Label: 'Rose', CanonicalHex: '#F43F5E', CssClass: 'mj-proj-color-rose' },
  { Key: 'slate', Label: 'Slate', CanonicalHex: '#64748B', CssClass: 'mj-proj-color-slate' },
] as const;

export const PROJECT_CURATED_ICONS: readonly string[] = [
  'fa-rocket',
  'fa-flask',
  'fa-briefcase',
  'fa-book',
  'fa-chart-line',
  'fa-shield-halved',
  'fa-lightbulb',
  'fa-users',
  'fa-compass',
  'fa-layer-group',
  'fa-code',
  'fa-database',
  'fa-bullseye',
  'fa-star',
  'fa-bolt',
  'fa-cube',
] as const;

export const PROJECT_PERMISSION_LEVELS: readonly PermissionLevelOption[] = [
  { Value: 'View', Label: 'Can View (Read-Only)', ShortLabel: 'View', Description: 'Read-only access to shared conversations in this project' },
  { Value: 'Edit', Label: 'Can Edit', ShortLabel: 'Edit', Description: 'Can view and edit shared conversations in this project' },
  { Value: 'Owner', Label: 'Owner', ShortLabel: 'Owner', Description: 'Full access to shared conversations and project sharing' },
] as const;

const HEX_TO_COLOR_KEY: Readonly<Record<string, ProjectColorKey>> = {
  // Canonical semantic palette hexes
  '#0076b6': 'blue',
  '#3b82f6': 'blue',
  '#2563eb': 'blue',
  '#2196f3': 'blue',
  '#03a9f4': 'blue',
  '#6366f1': 'indigo',
  '#4f46e5': 'indigo',
  '#3f51b5': 'indigo',
  '#8b5cf6': 'violet',
  '#7c3aed': 'violet',
  '#9c27b0': 'violet',
  '#673ab7': 'violet',
  '#10b981': 'emerald',
  '#059669': 'emerald',
  '#4caf50': 'emerald',
  '#8bc34a': 'emerald',
  '#cddc39': 'emerald',
  '#14b8a6': 'teal',
  '#0d9488': 'teal',
  '#00bcd4': 'teal',
  '#009688': 'teal',
  '#f59e0b': 'amber',
  '#d97706': 'amber',
  '#ffc107': 'amber',
  '#ffeb3b': 'amber',
  '#ff9800': 'amber',
  '#ff5722': 'amber',
  '#f43f5e': 'rose',
  '#e11d48': 'rose',
  '#f44336': 'rose',
  '#e91e63': 'rose',
  '#64748b': 'slate',
  '#475569': 'slate',
  '#607d8b': 'slate',
  '#9e9e9e': 'slate',
  '#795548': 'slate',
};

const VALID_COLOR_KEYS = new Set<ProjectColorKey>(PROJECT_SEMANTIC_COLORS.map((c) => c.Key));

/**
 * Maps a persisted `MJ: Projects.Color` (either a semantic key like `'blue'`, a canonical
 * hex, or an arbitrary legacy `#RRGGBB` / `#RGB` hex) to one of the 8 semantic color keys.
 */
export function ResolveProjectColorKey(rawColor: string | null | undefined): ProjectColorKey {
  if (!rawColor) return DEFAULT_PROJECT_COLOR_KEY;
  const trimmed = rawColor.trim().toLowerCase();
  if (!trimmed) return DEFAULT_PROJECT_COLOR_KEY;

  if (VALID_COLOR_KEYS.has(trimmed as ProjectColorKey)) {
    return trimmed as ProjectColorKey;
  }

  const direct = HEX_TO_COLOR_KEY[trimmed];
  if (direct) return direct;

  // Expand 3-digit hex (#rgb -> #rrggbb)
  let normalizedHex = trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    normalizedHex = `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
    const expanded = HEX_TO_COLOR_KEY[normalizedHex];
    if (expanded) return expanded;
  }

  // Arbitrary 6-digit hex: classify by HSL hue & saturation so legacy custom colors still look great
  if (/^#[0-9a-f]{6}$/.test(normalizedHex)) {
    const r = parseInt(normalizedHex.slice(1, 3), 16) / 255;
    const g = parseInt(normalizedHex.slice(3, 5), 16) / 255;
    const b = parseInt(normalizedHex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;
    const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));

    if (saturation < 0.16) return 'slate';

    let hue = 0;
    if (delta !== 0) {
      if (max === r) hue = ((g - b) / delta) % 6;
      else if (max === g) hue = (b - r) / delta + 2;
      else hue = (r - g) / delta + 4;
      hue *= 60;
      if (hue < 0) hue += 360;
    }

    if (hue < 15 || hue >= 330) return 'rose';
    if (hue < 65) return 'amber';
    if (hue < 160) return 'emerald';
    if (hue < 195) return 'teal';
    if (hue < 230) return 'blue';
    if (hue < 262) return 'indigo';
    return 'violet';
  }

  return DEFAULT_PROJECT_COLOR_KEY;
}

/** Returns the semantic CSS class (`mj-proj-color-<key>`) for a project's color value. */
export function GetProjectColorClass(rawColor: string | null | undefined): `mj-proj-color-${ProjectColorKey}` {
  return `mj-proj-color-${ResolveProjectColorKey(rawColor)}`;
}

/** Returns the canonical DB hex string for a given semantic color key. */
export function GetProjectColorHex(key: ProjectColorKey): string {
  const match = PROJECT_SEMANTIC_COLORS.find((c) => c.Key === key);
  return match ? match.CanonicalHex : PROJECT_SEMANTIC_COLORS[0].CanonicalHex;
}

/**
 * Normalizes a persisted Font Awesome icon token so it renders cleanly with `fa-solid <icon>`.
 * Strips leading `fa-solid ` / `fas ` prefixes and falls back cleanly when blank or unsafe.
 */
export function NormalizeProjectIcon(
  rawIcon: string | null | undefined,
  fallback: string = FALLBACK_EXISTING_PROJECT_ICON
): string {
  if (!rawIcon) return fallback;
  const tokens = rawIcon.trim().split(/\s+/).filter(Boolean);
  const iconToken = tokens.find((t) => t.startsWith('fa-') && !['fa-solid', 'fa-regular', 'fa-light', 'fa-thin', 'fa-duotone', 'fa-brands'].includes(t));
  if (iconToken && /^fa-[a-z0-9-]+$/i.test(iconToken)) {
    return iconToken;
  }
  return fallback;
}

/** Case-insensitive UUID comparison safe for L0 (no external dependency). */
export function ProjectIdsEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Filters non-archived projects by query (matching Name or Description) and sorts by
 * relevance when searching (exact name match → prefix match → name substring → description match),
 * or alphabetically by Name when browsing with an empty query.
 */
export function FilterAndSortProjects(
  projects: readonly ProjectSummaryModel[],
  query: string
): ProjectSummaryModel[] {
  const q = query.trim().toLowerCase();
  const active = projects.filter((p) => !p.IsArchived);

  if (!q) {
    return [...active].sort((a, b) =>
      a.Name.localeCompare(b.Name, undefined, { sensitivity: 'base' })
    );
  }

  const scored: Array<{ project: ProjectSummaryModel; rank: number }> = [];
  for (const project of active) {
    const nameLower = project.Name.toLowerCase();
    const descLower = (project.Description ?? '').toLowerCase();
    if (nameLower === q) {
      scored.push({ project, rank: 0 });
    } else if (nameLower.startsWith(q)) {
      scored.push({ project, rank: 1 });
    } else if (nameLower.includes(q)) {
      scored.push({ project, rank: 2 });
    } else if (descLower.includes(q)) {
      scored.push({ project, rank: 3 });
    }
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.project.Name.localeCompare(b.project.Name, undefined, { sensitivity: 'base' });
  });

  return scored.map((s) => s.project);
}

/**
 * Builds the flat ordered list of keyboard-navigable rows for the Assign to Project
 * command palette:
 *   1. Optional one-click Remove row (only when assigned & search query is empty)
 *   2. Filtered & sorted Project rows
 *   3. Dynamic "+ Create ..." CTA row (when `allowCreate` is true)
 */
export function BuildProjectPickerItems(
  projects: readonly ProjectSummaryModel[],
  query: string,
  currentProjectId: string | null | undefined,
  allowCreate: boolean = true
): ProjectPickerItem[] {
  const trimmed = query.trim();
  const qLower = trimmed.toLowerCase();
  const items: ProjectPickerItem[] = [];

  if (currentProjectId && !trimmed) {
    const current = projects.find((p) => !p.IsArchived && ProjectIdsEqual(p.ID, currentProjectId));
    if (current) {
      items.push({ Kind: 'remove', CurrentProject: current });
    }
  }

  const filtered = FilterAndSortProjects(projects, trimmed);
  for (const project of filtered) {
    items.push({
      Kind: 'project',
      Project: project,
      IsCurrent: ProjectIdsEqual(project.ID, currentProjectId),
    });
  }

  if (allowCreate) {
    const isExactMatch =
      trimmed.length > 0 &&
      projects.some((p) => !p.IsArchived && p.Name.trim().toLowerCase() === qLower);
    items.push({
      Kind: 'create',
      Query: trimmed,
      IsExactMatch: isExactMatch,
    });
  }

  return items;
}

/**
 * Computes the safe initial keyboard focus index when opening the Assign to Project palette:
 * skips index 0 when index 0 is the destructive `'remove'` row (provided another row exists),
 * so pressing Enter immediately never accidentally removes the conversation's project.
 */
export function GetInitialPickerFocusIndex(items: readonly ProjectPickerItem[]): number {
  if (items.length === 0) return -1;
  if (items[0].Kind === 'remove' && items.length > 1) return 1;
  return 0;
}

/** Wrap-around keyboard index navigation (`+1` for ArrowDown, `-1` for ArrowUp). */
export function MovePickerFocusIndex(
  currentIndex: number,
  delta: number,
  itemCount: number
): number {
  if (itemCount <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= itemCount) {
    return delta >= 0 ? 0 : itemCount - 1;
  }
  return (((currentIndex + delta) % itemCount) + itemCount) % itemCount;
}

/** Clamps a focus index after the picker list shrinks or empties due to filtering. */
export function ClampPickerFocusIndex(currentIndex: number, itemCount: number): number {
  if (itemCount <= 0) return -1;
  if (currentIndex < 0) return 0;
  if (currentIndex >= itemCount) return itemCount - 1;
  return currentIndex;
}

/** Formats a concise item count breakdown for rail hover tooltips and command-palette rows. */
export function FormatProjectCountBreakdown(
  conversationCount: number,
  childProjectCount: number = 0
): string {
  const safeChats = Math.max(0, Math.floor(conversationCount));
  const safeChildren = Math.max(0, Math.floor(childProjectCount));
  const parts: string[] = [`${safeChats} ${safeChats === 1 ? 'chat' : 'chats'}`];
  if (safeChildren > 0) {
    parts.push(`${safeChildren} ${safeChildren === 1 ? 'subproject' : 'subprojects'}`);
  }
  return parts.join(' · ');
}

/** Builds consistent pill label, FA icon, and descriptive tooltip for a project's visibility tier. */
export function FormatVisibilitySummary(
  visibility: ProjectVisibilityKind,
  sharedPrincipalCount: number = 0
): VisibilityDisplayInfo {
  if (visibility === 'Public') {
    return {
      Kind: 'Public',
      PillLabel: 'Public',
      IconClass: 'fa-globe',
      IsSharedStyle: true,
      Tooltip: 'Public — everyone in this workspace can see this project and conversations that inherit project access',
    };
  }
  if (visibility === 'Shared') {
    const countLabel =
      sharedPrincipalCount > 0
        ? `Shared with ${sharedPrincipalCount} ${sharedPrincipalCount === 1 ? 'person or role' : 'people & roles'}`
        : 'Shared with specific people & roles';
    return {
      Kind: 'Shared',
      PillLabel: 'Shared',
      IconClass: 'fa-users',
      IsSharedStyle: true,
      Tooltip: `${countLabel} — granted users and roles can see this project and conversations that inherit project access`,
    };
  }
  return {
    Kind: 'Private',
    PillLabel: 'Private',
    IconClass: 'fa-lock',
    IsSharedStyle: false,
    Tooltip: 'Private — visible only to you',
  };
}

/** Derives clean 1–2 letter uppercase initials for user/role chips. */
export function GetMemberInitials(nameOrEmail: string | null | undefined): string {
  const raw = (nameOrEmail ?? '').trim();
  if (!raw) return '?';
  const base = raw.includes('@') ? raw.split('@')[0].replace(/[._-]+/g, ' ') : raw;
  const parts = base.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** Validates an email address before querying `MJ: Users` for a project share grant. */
export function IsValidShareEmail(email: string | null | undefined): boolean {
  const trimmed = (email ?? '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

/** Formats a dynamic label for the Assign to Project footer create CTA. */
export function FormatCreateProjectCta(query: string, isExactMatch: boolean): string {
  const trimmed = query.trim();
  if (trimmed && !isExactMatch) {
    return `Create "${trimmed}" as new Project`;
  }
  return 'Create new Project';
}
