/**
 * @fileoverview MobileApp thin facade delegating dashboard layout serialization, parsing,
 * layered Card Grid resolution (`roleLayouts`, `userOverrides`), widget size-class derivation,
 * and part-type lookups directly to the shared L0 `@memberjunction/dashboards-core` package.
 *
 * Canonical part-type UUIDs (`VIEW_PART_TYPE_ID`, `QUERY_PART_TYPE_ID`, `ARTIFACT_PART_TYPE_ID`,
 * `WEB_URL_PART_TYPE_ID`, `COMPONENT_PART_TYPE_ID`) and core types live in
 * `@memberjunction/dashboards-core` — import them directly from that package.
 */

import {
    BuildDashboardConfig as coreBuildDashboardConfig,
    DeriveWidgetSizeClass as coreDeriveWidgetSizeClass,
    KindFromPartType as coreKindFromPartType,
    ParseDashboardConfig as coreParseDashboardConfig,
    ReadDashboardQueryIDs as coreReadDashboardQueryIDs,
    type BuildDashboardConfigOptions as CoreBuildDashboardConfigOptions,
    type DashboardLayoutMode,
    type DashboardPanelSpec as CoreDashboardPanelSpec,
    type DashboardPartKind,
    type ParseDashboardConfigOptions as CoreParseDashboardConfigOptions,
    type ParsedDashboardConfig as CoreParsedDashboardConfig,
    type ParsedDashboardPanelEntry as CoreParsedDashboardPanelEntry,
} from '@memberjunction/dashboards-core';
import type { WidgetSizeClass } from '@memberjunction/interactive-component-types';

/** Normalized dashboard part kind supported by MobileApp. */
export type MobileDashboardPartKind = DashboardPartKind;

/** Dashboard layout mode (`'golden-layout'` default or `'card-grid'`). */
export type MobileDashboardLayoutMode = DashboardLayoutMode;

/** One panel a user or metadata definition placed on a dashboard. */
export type DashboardPanelSpec = CoreDashboardPanelSpec;

/** Options controlling {@link BuildDashboardConfig}. */
export type BuildDashboardConfigOptions = CoreBuildDashboardConfigOptions;

/** Options controlling {@link ParseDashboardConfig}. */
export type ParseDashboardConfigOptions = CoreParseDashboardConfigOptions;

/** Normalized parsed panel entry emitted by {@link ParseDashboardConfig}. */
export type ParsedDashboardPanelEntry = CoreParsedDashboardPanelEntry;

/** Normalized parsed dashboard configuration emitted by {@link ParseDashboardConfig}. */
export type ParsedDashboardConfig = CoreParsedDashboardConfig;

/**
 * Resolves a {@link MobileDashboardPartKind} from a Dashboard Part Type name and optional `partTypeId`
 * via `@memberjunction/dashboards-core`.
 */
export function KindFromPartType(name: string, partTypeId?: string): MobileDashboardPartKind {
    return coreKindFromPartType(name, partTypeId);
}

/**
 * Derives a portable {@link WidgetSizeClass} from Card Grid `colSpan` and `rowSpan`
 * via `@memberjunction/dashboards-core`.
 */
export function DeriveWidgetSizeClass(colSpan?: number, rowSpan?: number): WidgetSizeClass {
    return coreDeriveWidgetSizeClass(colSpan, rowSpan);
}

/**
 * Builds the `Dashboard.UIConfigDetails` JSON string for a set of panels
 * via `@memberjunction/dashboards-core`.
 */
export function BuildDashboardConfig(
    panels: readonly DashboardPanelSpec[],
    options: BuildDashboardConfigOptions = {},
): string {
    return coreBuildDashboardConfig(panels, options);
}

/**
 * Parses `Dashboard.UIConfigDetails` across both Golden Layout and layered Card Grid configs
 * (`roleLayouts`, `userOverrides`, locked placements, and all part types) via
 * `@memberjunction/dashboards-core`.
 */
export function ParseDashboardConfig(
    uiConfigDetails: string | null | undefined,
    options: ParseDashboardConfigOptions = {},
): ParsedDashboardConfig {
    return coreParseDashboardConfig(uiConfigDetails, options);
}

/**
 * Reads Query, Artifact, and Component panels back out of a saved `UIConfigDetails` string
 * in layout order via `@memberjunction/dashboards-core`.
 */
export function ReadDashboardQueryIDs(uiConfigDetails: string | null | undefined): DashboardPanelSpec[] {
    return coreReadDashboardQueryIDs(uiConfigDetails);
}
