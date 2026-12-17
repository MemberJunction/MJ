/**
 * Pure layout math for `<mj-pages-workspace>`'s two resizable splitters (page-list rail width and
 * composer / preview split) plus parsing of the persisted layout preference. No Angular, no DOM —
 * so it is unit-testable and the component stays thin.
 */

/** Smallest rail width: keeps the filter input + "New" button on one row and page names legible. */
export const MIN_RAIL_WIDTH_PX = 200;
/** Largest rail width: beyond this the rail steals more space from the composer than it gains in readability. */
export const MAX_RAIL_WIDTH_PX = 440;
/** Default rail width: fits a typical page name + status chip without truncation. */
export const DEFAULT_RAIL_WIDTH_PX = 260;
/** Arrow-key step for the rail splitter, in px (a 4px-grid multiple that moves visibly per press). */
export const RAIL_WIDTH_KEY_STEP_PX = 16;

/** Smallest composer share of the compose area: below ~30% block-editor forms wrap unusably. */
export const MIN_COMPOSER_SPLIT_RATIO = 0.3;
/** Largest composer share: leaves the preview at least ~25% so a mobile-width frame still fits. */
export const MAX_COMPOSER_SPLIT_RATIO = 0.75;
/** Default composer share — matches the previous fixed `1.1fr / 1fr` split (1.1 / 2.1 ≈ 0.52). */
export const DEFAULT_COMPOSER_SPLIT_RATIO = 0.52;
/** Arrow-key step for the composer splitter (2 percentage points per press). */
export const COMPOSER_SPLIT_KEY_STEP = 0.02;
/** Ratios are stored to 3 decimals so drag float noise never churns the persisted preference. */
const RATIO_PRECISION = 1000;

/** The two resizable splitters. */
export type PagesWorkspaceSplitter = 'rail' | 'composer';

/** The persisted workspace layout (one `MJ: User Settings` value, JSON). */
export interface PagesWorkspaceLayout {
    /** Page-list rail width, px — clamped to [{@link MIN_RAIL_WIDTH_PX}, {@link MAX_RAIL_WIDTH_PX}]. */
    RailWidthPx: number;
    /** Composer share of the compose area (0..1) — clamped to [{@link MIN_COMPOSER_SPLIT_RATIO}, {@link MAX_COMPOSER_SPLIT_RATIO}]. */
    ComposerSplitRatio: number;
    /** True when the page-list rail is hidden. */
    RailCollapsed: boolean;
    /** True when the preview pane is hidden (composer takes the full width). */
    PreviewCollapsed: boolean;
}

/** Bounds, default and keyboard step of one splitter. */
export interface SplitterBounds {
    Min: number;
    Max: number;
    Default: number;
    Step: number;
}

/** An in-progress pointer drag: where it started and how wide the track being split is. */
export interface SplitterDragStart {
    Splitter: PagesWorkspaceSplitter;
    StartClientX: number;
    StartValue: number;
    /** Width of the element the ratio splitter divides (unused for the px-based rail splitter). */
    TrackWidthPx: number;
}

/** A fresh copy of the default layout. */
export function DefaultPagesWorkspaceLayout(): PagesWorkspaceLayout {
    return { RailWidthPx: DEFAULT_RAIL_WIDTH_PX, ComposerSplitRatio: DEFAULT_COMPOSER_SPLIT_RATIO, RailCollapsed: false, PreviewCollapsed: false };
}

/** Bounds, default and step for `splitter`. */
export function GetSplitterBounds(splitter: PagesWorkspaceSplitter): SplitterBounds {
    return splitter === 'rail'
        ? { Min: MIN_RAIL_WIDTH_PX, Max: MAX_RAIL_WIDTH_PX, Default: DEFAULT_RAIL_WIDTH_PX, Step: RAIL_WIDTH_KEY_STEP_PX }
        : { Min: MIN_COMPOSER_SPLIT_RATIO, Max: MAX_COMPOSER_SPLIT_RATIO, Default: DEFAULT_COMPOSER_SPLIT_RATIO, Step: COMPOSER_SPLIT_KEY_STEP };
}

/** Clamps `value` into `splitter`'s bounds (rail → whole px, ratio → 3 decimals); non-finite → default. */
export function ClampSplitterValue(splitter: PagesWorkspaceSplitter, value: number): number {
    const bounds = GetSplitterBounds(splitter);
    if (!Number.isFinite(value)) return bounds.Default;
    const clamped = Math.min(bounds.Max, Math.max(bounds.Min, value));
    return splitter === 'rail' ? Math.round(clamped) : Math.round(clamped * RATIO_PRECISION) / RATIO_PRECISION;
}

/** Rail width clamped to [{@link MIN_RAIL_WIDTH_PX}, {@link MAX_RAIL_WIDTH_PX}]. */
export function ClampRailWidth(px: number): number {
    return ClampSplitterValue('rail', px);
}

/** Composer ratio clamped to [{@link MIN_COMPOSER_SPLIT_RATIO}, {@link MAX_COMPOSER_SPLIT_RATIO}]. */
export function ClampComposerSplit(ratio: number): number {
    return ClampSplitterValue('composer', ratio);
}

/** The splitter value after moving `steps` keyboard steps (negative = left), clamped. */
export function StepSplitterValue(splitter: PagesWorkspaceSplitter, current: number, steps: number): number {
    return ClampSplitterValue(splitter, current + steps * GetSplitterBounds(splitter).Step);
}

/**
 * The splitter value for a pointer at `clientX` during `drag`, clamped. The rail moves 1:1 with the
 * pointer; the composer ratio moves by the pointer delta as a share of the track width (a
 * zero-width track — e.g. not laid out — leaves the value unchanged).
 */
export function DragSplitterValue(drag: SplitterDragStart, clientX: number): number {
    const delta = clientX - drag.StartClientX;
    if (drag.Splitter === 'rail') {
        return ClampSplitterValue('rail', drag.StartValue + delta);
    }
    if (!(drag.TrackWidthPx > 0)) return ClampSplitterValue('composer', drag.StartValue);
    return ClampSplitterValue('composer', drag.StartValue + delta / drag.TrackWidthPx);
}

/**
 * Parses a persisted layout. Malformed JSON / wrong types fall back to defaults field by field,
 * and out-of-range numbers are clamped — a hand-edited or stale setting can never break the layout.
 */
export function ParsePagesWorkspaceLayout(text: string | null | undefined): PagesWorkspaceLayout {
    const layout = DefaultPagesWorkspaceLayout();
    const raw = parseObject(text);
    if (!raw) return layout;
    if (typeof raw['RailWidthPx'] === 'number') layout.RailWidthPx = ClampRailWidth(raw['RailWidthPx']);
    if (typeof raw['ComposerSplitRatio'] === 'number') layout.ComposerSplitRatio = ClampComposerSplit(raw['ComposerSplitRatio']);
    if (typeof raw['RailCollapsed'] === 'boolean') layout.RailCollapsed = raw['RailCollapsed'];
    if (typeof raw['PreviewCollapsed'] === 'boolean') layout.PreviewCollapsed = raw['PreviewCollapsed'];
    return layout;
}

/** Serializes a layout for persistence (only the four known fields). */
export function SerializePagesWorkspaceLayout(layout: PagesWorkspaceLayout): string {
    const { RailWidthPx, ComposerSplitRatio, RailCollapsed, PreviewCollapsed } = layout;
    return JSON.stringify({ RailWidthPx, ComposerSplitRatio, RailCollapsed, PreviewCollapsed });
}

/** The parsed JSON object, or null for empty / malformed / non-object text. */
function parseObject(text: string | null | undefined): Record<string, unknown> | null {
    if (!text) return null;
    try {
        const parsed: unknown = JSON.parse(text);
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}
