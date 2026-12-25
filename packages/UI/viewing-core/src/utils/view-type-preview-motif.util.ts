/**
 * MJ viewing-core metadata-driven ViewType configuration types and delegating facade
 * over `@memberjunction/display-core`'s `SanitizePreviewSvg` and `ResolveViewTypePreviewMotif`.
 */

import {
  FALLBACK_VIEW_TYPE_PREVIEW_SVG as DISPLAY_FALLBACK_PREVIEW_SVG,
  ResolveViewTypePreviewMotif as ResolveDisplayPreviewMotif,
  SanitizePreviewSvg as SanitizeDisplayPreviewSvg,
} from '@memberjunction/display-core';

/**
 * Standard built-in tab keys supported by the unified View Properties studio
 * (`<mj-view-config-panel>`).
 */
export type ViewConfigStandardTabKey =
  | 'view-type'
  | 'type-settings'
  | 'columns'
  | 'filters'
  | 'sorting'
  | 'aggregates'
  | 'sharing'
  | 'properties';

/**
 * Pluggable per-tab component definition inside `ViewTypeConfiguration.PropSheetTabs`.
 */
export interface ViewConfigCustomTabDefinition {
  /** Stable unique tab key (e.g. 'chart-styling', 'geo-layers'). */
  Key: string;
  /** Tab display label in the View Properties left rail. */
  Label: string;
  /** Optional Font Awesome icon class (e.g. 'fa-solid fa-palette'). */
  Icon?: string;
  /** Registered ClassFactory driver class implementing a pluggable prop-sheet tab component. */
  DriverClass: string;
}

/** Either a built-in standard tab key or a pluggable custom tab descriptor. */
export type ViewConfigTabEntry = ViewConfigStandardTabKey | ViewConfigCustomTabDefinition;

/**
 * Metadata-driven subtype schematic preview rule for Saved View cards (e.g., Data Explorer Overview).
 */
export interface ViewTypePreviewMotifRule {
  /** Config property name in `DisplayState.viewTypeConfigs[viewTypeId]` to match. */
  MatchField: string;
  /** Expected value (case-insensitive string match). */
  MatchValue: string;
  /** Crisp subtype suffix appended to the badge (e.g. `'Donut'` -> `'Chart · Donut'`). */
  SubtypeLabel?: string;
  /** Compact schematic SVG markup using strictly `var(--mj-*)` CSS tokens. */
  PreviewSvg: string;
}

/**
 * Metadata-driven configuration stored as JSON in `MJ: View Types.Configuration`.
 */
export interface ViewTypeConfiguration {
  /** `'unified'` (default) mounts `PropertySheetDriverClass` inside `'type-settings'`; `'custom'` replaces the dialog. */
  PropertySheetMode?: 'unified' | 'custom';
  /** Ordered list of tabs shown in the unified View Properties dialog. */
  PropSheetTabs?: ViewConfigTabEntry[];
  /** Which tab activates by default when opening View Properties. */
  DefaultPropSheetTab?: string;
  /** Custom display label for the built-in `'type-settings'` tab. */
  TypeSettingsTabLabel?: string;
  /** Custom Font Awesome icon class for the built-in `'type-settings'` tab. */
  TypeSettingsTabIcon?: string;
  /** Whether saving requires at least one visible GridState column. */
  RequiresVisibleColumns?: boolean;
  /** Whether the ViewType supports multi-column sorting in View Properties. */
  SupportsSorting?: boolean;
  /** Whether the ViewType supports summary aggregates in View Properties. */
  SupportsAggregates?: boolean;
  /** Whether the ViewType supports interactive drill-down tabs. */
  SupportsDrillDown?: boolean;
  /** Default schematic SVG preview (`viewBox="0 0 160 56"`, strictly `--mj-*` CSS tokens). */
  DefaultPreviewSvg?: string;
  /** Ordered subtype preview rules matching saved view config properties. */
  PreviewMotifs?: ViewTypePreviewMotifRule[];
}

/** Result produced by {@link ResolveViewTypePreviewMotif}. */
export interface ResolvedViewTypePreviewMotif {
  /** Badge text rendered in the card preview top-left pill (e.g. `'Chart · Combo'`, `'Grid'`). */
  BadgeLabel: string;
  /** Matched subtype label if a {@link ViewTypePreviewMotifRule} matched, otherwise `undefined`. */
  SubtypeLabel?: string;
  /** Sanitized schematic `<svg>...</svg>` string safe for inline rendering. */
  PreviewSvg: string;
}

/** Safe fallback schematic SVG when a ViewType has no configured `DefaultPreviewSvg`. */
export const FALLBACK_VIEW_TYPE_PREVIEW_SVG = DISPLAY_FALLBACK_PREVIEW_SVG;

/**
 * Delegates schematic SVG sanitization directly to `@memberjunction/display-core`.
 */
export function SanitizePreviewSvg(svg: string | null | undefined): string {
  return SanitizeDisplayPreviewSvg(svg);
}

/**
 * Safely parses `MJViewTypeEntity.Configuration` (either raw JSON string or pre-parsed object)
 * into a {@link ViewTypeConfiguration}. Returns `null` for null/empty/malformed inputs.
 */
export function ParseViewTypeConfiguration(
  raw: ViewTypeConfiguration | string | null | undefined
): ViewTypeConfiguration | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as ViewTypeConfiguration)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  return null;
}

/**
 * Resolves the metadata-driven schematic preview SVG and subtype badge label for a Saved View card
 * by delegating motif matching and SVG sanitization to `@memberjunction/display-core`.
 */
export function ResolveViewTypePreviewMotif(
  viewTypeName: string | null | undefined,
  viewTypeDisplayName: string | null | undefined,
  viewTypeConfig: ViewTypeConfiguration | string | null | undefined,
  savedViewTypeConfig?: Readonly<Record<string, unknown>> | null
): ResolvedViewTypePreviewMotif {
  const baseLabel = (viewTypeDisplayName || viewTypeName || 'Grid').trim() || 'Grid';
  const parsed = ParseViewTypeConfiguration(viewTypeConfig);
  return ResolveDisplayPreviewMotif(
    baseLabel,
    parsed?.DefaultPreviewSvg,
    parsed?.PreviewMotifs,
    savedViewTypeConfig,
  );
}
