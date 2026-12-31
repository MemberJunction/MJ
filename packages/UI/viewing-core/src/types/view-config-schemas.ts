/**
 * MJ viewing-core configuration types and delegating facade over `@memberjunction/display-core`'s
 * canonical 13-modality `VIEW_TYPE_CONFIG_SCHEMAS` and `ValidateTypedDisplayConfig`.
 *
 * Adds MemberJunction-specific UUID alias deduplication (`NormalizeViewTypeConfigs`,
 * `FindViewTypeConfigEntry`, `UpsertViewTypeConfig`), `EntityInfo`/`UserInfo` FLS resolution,
 * and cross-surface `EmbedContractSpec` contracts.
 *
 * Persisted JSON keys stay strictly camelCase verbatim to match live DB `DisplayState` rows.
 */

import type { EntityInfo, UserInfo } from '@memberjunction/core';
import {
  BUILT_IN_VIEW_TYPE_NAMES as DISPLAY_BUILT_IN_VIEW_TYPE_NAMES,
  CreateCurrencyFormatter as DisplayCreateCurrencyFormatter,
  IsValidIsoCurrencyCode as DisplayIsValidIsoCurrencyCode,
  NormalizeBuiltInViewTypeName as DisplayNormalizeBuiltInViewTypeName,
  NormalizePivotCellVisualization as DisplayNormalizePivotCellVisualization,
  SafeFormatCurrency as DisplaySafeFormatCurrency,
  VIEW_TYPE_CONFIG_SCHEMAS as DISPLAY_VIEW_TYPE_CONFIG_SCHEMAS,
  VIEW_TYPE_DRIVER_BY_NAME as DISPLAY_VIEW_TYPE_DRIVER_BY_NAME,
  VIEW_TYPE_NAME_BY_DRIVER as DISPLAY_VIEW_TYPE_NAME_BY_DRIVER,
  ValidateTypedDisplayConfig,
  type BuiltInViewTypeDriverClass as DisplayBuiltInViewTypeDriverClass,
  type BuiltInViewTypeName as DisplayBuiltInViewTypeName,
  type CachedClusterLabelEntry as DisplayCachedClusterLabelEntry,
  type CalendarViewConfigSpec as DisplayCalendarViewConfigSpec,
  type CardsLayoutMode as DisplayCardsLayoutMode,
  type CardsViewConfigSpec as DisplayCardsViewConfigSpec,
  type ChartViewConfigSpec as DisplayChartViewConfigSpec,
  type ChartViewLegendPosition as DisplayChartViewLegendPosition,
  type ClusterLabelCache as DisplayClusterLabelCache,
  type ClusterViewConfigSpec as DisplayClusterViewConfigSpec,
  type GanttViewConfigSpec as DisplayGanttViewConfigSpec,
  type GanttZoomLevel as DisplayGanttZoomLevel,
  type GraphLayoutMode as DisplayGraphLayoutMode,
  type GraphViewConfigSpec as DisplayGraphViewConfigSpec,
  type GridColumnSummaryOp as DisplayGridColumnSummaryOp,
  type GridConditionalFormatOp as DisplayGridConditionalFormatOp,
  type GridConditionalFormatRule as DisplayGridConditionalFormatRule,
  type GridConditionalFormatStyle as DisplayGridConditionalFormatStyle,
  type GridConditionalFormatTone as DisplayGridConditionalFormatTone,
  type GridViewConfigSpec as DisplayGridViewConfigSpec,
  type HierarchyNodeStyle as DisplayHierarchyNodeStyle,
  type HierarchyOrientation as DisplayHierarchyOrientation,
  type HierarchyViewConfigSpec as DisplayHierarchyViewConfigSpec,
  type KanbanSummaryOp as DisplayKanbanSummaryOp,
  type KanbanViewConfigSpec as DisplayKanbanViewConfigSpec,
  type MapBoundingBoxFilter as DisplayMapBoundingBoxFilter,
  type MapViewConfigSpec as DisplayMapViewConfigSpec,
  type MapViewRenderMode as DisplayMapViewRenderMode,
  type PivotCellVisualization as DisplayPivotCellVisualization,
  type PivotHeatmapMode as DisplayPivotHeatmapMode,
  type PivotViewConfigSpec as DisplayPivotViewConfigSpec,
  type PivotViewValueConfigSpec as DisplayPivotViewValueConfigSpec,
  type SerializableDrilldownTab as DisplaySerializableDrilldownTab,
  type TagCloudColorScheme as DisplayTagCloudColorScheme,
  type TagCloudViewConfigSpec as DisplayTagCloudViewConfigSpec,
  type TagCloudWeightOp as DisplayTagCloudWeightOp,
  type TimelineViewConfigSpec as DisplayTimelineViewConfigSpec,
  type TimelineZoomLevel as DisplayTimelineZoomLevel,
  type TypedViewTypeConfig as DisplayTypedViewTypeConfig,
  type ViewConfigPropertyDescriptor as DisplayViewConfigPropertyDescriptor,
} from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';

/** Canonical built-in `MJ: View Types.Name` values across all 13 display modalities. */
export type BuiltInViewTypeName = DisplayBuiltInViewTypeName;

/** Canonical built-in `MJ: View Types.DriverClass` values across all 13 display modalities. */
export type BuiltInViewTypeDriverClass = DisplayBuiltInViewTypeDriverClass;

/** Ordered list of all 13 built-in ViewType names (sourced from `@memberjunction/display-core`). */
export const BUILT_IN_VIEW_TYPE_NAMES: readonly BuiltInViewTypeName[] = [...DISPLAY_BUILT_IN_VIEW_TYPE_NAMES];

/** Map from canonical `MJ: View Types.Name` to `DriverClass`. */
export const VIEW_TYPE_DRIVER_BY_NAME: Readonly<Record<BuiltInViewTypeName, BuiltInViewTypeDriverClass>> = {
  ...DISPLAY_VIEW_TYPE_DRIVER_BY_NAME,
};

/** Map from `DriverClass` back to canonical `MJ: View Types.Name`. */
export const VIEW_TYPE_NAME_BY_DRIVER: Readonly<Record<BuiltInViewTypeDriverClass, BuiltInViewTypeName>> = {
  ...DISPLAY_VIEW_TYPE_NAME_BY_DRIVER,
};

export type SerializableDrilldownTab = DisplaySerializableDrilldownTab;
export type GridConditionalFormatOp = DisplayGridConditionalFormatOp;
export type GridConditionalFormatStyle = DisplayGridConditionalFormatStyle;
export type GridConditionalFormatTone = DisplayGridConditionalFormatTone;
export type GridConditionalFormatRule = DisplayGridConditionalFormatRule;
export type GridColumnSummaryOp = DisplayGridColumnSummaryOp;
export type GridViewConfigSpec = DisplayGridViewConfigSpec;
export type CardsLayoutMode = DisplayCardsLayoutMode;
export type CardsViewConfigSpec = DisplayCardsViewConfigSpec;
export type KanbanSummaryOp = DisplayKanbanSummaryOp;
export type KanbanViewConfigSpec = DisplayKanbanViewConfigSpec;
export type ChartViewLegendPosition = DisplayChartViewLegendPosition;
export type ChartViewConfigSpec = DisplayChartViewConfigSpec;
export type PivotViewValueConfigSpec = DisplayPivotViewValueConfigSpec;
export type PivotCellVisualization = DisplayPivotCellVisualization;
/** @deprecated Use {@link PivotCellVisualization}. */
export type PivotHeatmapMode = DisplayPivotHeatmapMode;
export type PivotViewConfigSpec = DisplayPivotViewConfigSpec;
export type TimelineZoomLevel = DisplayTimelineZoomLevel;
export type TimelineViewConfigSpec = DisplayTimelineViewConfigSpec;
export type GanttZoomLevel = DisplayGanttZoomLevel;
export type GanttViewConfigSpec = DisplayGanttViewConfigSpec;
export type MapViewRenderMode = DisplayMapViewRenderMode;
export type MapBoundingBoxFilter = DisplayMapBoundingBoxFilter;
export type MapViewConfigSpec = DisplayMapViewConfigSpec;
export type CalendarViewConfigSpec = DisplayCalendarViewConfigSpec;
export type CachedClusterLabelEntry = DisplayCachedClusterLabelEntry;
export type ClusterLabelCache = DisplayClusterLabelCache;
export type ClusterViewConfigSpec = DisplayClusterViewConfigSpec;
export type TagCloudWeightOp = DisplayTagCloudWeightOp;
export type TagCloudColorScheme = DisplayTagCloudColorScheme;
export type TagCloudViewConfigSpec = DisplayTagCloudViewConfigSpec;
export type GraphLayoutMode = DisplayGraphLayoutMode;
export type GraphViewConfigSpec = DisplayGraphViewConfigSpec;
export type HierarchyOrientation = DisplayHierarchyOrientation;
export type HierarchyNodeStyle = DisplayHierarchyNodeStyle;
export type HierarchyViewConfigSpec = DisplayHierarchyViewConfigSpec;
export type TypedViewTypeConfig = DisplayTypedViewTypeConfig;

/** Universal cross-surface embed source kind shared by Docs, Sheets, Slides, and TSX. */
export type EmbedSourceKind = 'user_view' | 'saved_query' | 'artifact' | 'component_spec' | 'entity_records' | 'dashboard_part';

/** Visual rendering mode for embedded views and artifacts. */
export type EmbedDisplayMode = 'live' | 'card' | 'snapshot';

/** Serializable embed node contract carried in Docs blocks, Sheet overlays, and Slide regions. */
export interface EmbedContractSpec {
  SourceKind: EmbedSourceKind;
  TargetId: string;
  DashboardID?: string;
  DashboardPartID?: string;
  VersionId?: string | null;
  DisplayMode: EmbedDisplayMode;
  ViewTypeOverride?: BuiltInViewTypeName | null;
  TitleOverride?: string | null;
  HeightPx?: number;
  RefreshPolicy?: 'manual' | 'on_open' | 'pinned';
  /** Per-occurrence presentation. Keep compatible with artifacts-core without a runtime dependency. */
  EmbedChrome?: 'content-only' | 'minimal' | 'full';
  MediaPlayback?: { AutoplayMuted?: boolean; Loop?: boolean; ShowControls?: boolean };
  SnapshotPolicy?: { Mode: 'Frozen' } | {
    Mode: 'Scheduled';
    Schedule: { Frequency: 'Hourly' } | { Frequency: 'Daily' } | { Frequency: 'Weekly' }
      | { Frequency: 'Custom'; IntervalMinutes: number };
  };
  RenditionID?: string;
  MaxDepth?: number;
}

/** Machine-readable property schema entry preserving `IsEntityFieldReference` for MJ consumers. */
export interface ViewConfigPropertyDescriptor {
  Name: string;
  Type: DisplayViewConfigPropertyDescriptor['Type'];
  Enum?: readonly string[];
  IsEntityFieldReference?: boolean;
  Nullable?: boolean;
  Min?: number;
  Max?: number;
  Integer?: boolean;
  RecordValueEnum?: readonly string[];
  RecordKeyIsEntityFieldReference?: boolean;
  Description: string;
}

/** Schema descriptor for a single built-in ViewType. */
export interface ViewTypeConfigSchemaDescriptor {
  ViewType: BuiltInViewTypeName;
  DriverClass: BuiltInViewTypeDriverClass;
  Summary: string;
  Properties: readonly ViewConfigPropertyDescriptor[];
}

function adaptPropertyDescriptor(prop: DisplayViewConfigPropertyDescriptor): ViewConfigPropertyDescriptor {
  const { IsFieldReference, RecordKeyIsFieldReference, ...rest } = prop;
  return {
    ...rest,
    ...(IsFieldReference ? { IsEntityFieldReference: true } : {}),
    ...(RecordKeyIsFieldReference ? { RecordKeyIsEntityFieldReference: true } : {}),
  };
}

function buildViewTypeConfigSchemas(): Readonly<Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>> {
  const map = {} as Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>;
  for (const name of DISPLAY_BUILT_IN_VIEW_TYPE_NAMES) {
    const src = DISPLAY_VIEW_TYPE_CONFIG_SCHEMAS[name];
    map[name] = {
      ViewType: src.ViewType,
      DriverClass: src.DriverClass,
      Summary: src.Summary,
      Properties: src.Properties.map(adaptPropertyDescriptor),
    };
  }
  return map;
}

/** Complete catalog of machine-readable configuration schemas for all 13 built-in ViewTypes. */
export const VIEW_TYPE_CONFIG_SCHEMAS: Readonly<Record<BuiltInViewTypeName, ViewTypeConfigSchemaDescriptor>> =
  buildViewTypeConfigSchemas();

/** Canonical array entry shape for `DisplayState.viewTypeConfigs`. */
export interface NormalizedViewTypeConfigEntry {
  viewTypeId: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  config: Record<string, unknown>; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Validates an ISO 4217 3-letter currency code (delegates to `@memberjunction/display-core`). */
export function IsValidIsoCurrencyCode(code: unknown): code is string {
  return DisplayIsValidIsoCurrencyCode(code);
}

/** Formats a numeric value as currency safely without throwing on invalid ISO codes. */
export function SafeFormatCurrency(
  value: number,
  currencyCode?: string,
  locale?: string,
  decimals?: number,
): string {
  return DisplaySafeFormatCurrency(value, currencyCode, locale, decimals);
}

/** Creates a cached currency formatting closure (delegates to `@memberjunction/display-core`). */
export function CreateCurrencyFormatter(
  currencyCode?: string,
  locale?: string,
  decimals?: number,
): ((value: number) => string) | null {
  return DisplayCreateCurrencyFormatter(currencyCode, locale, decimals) ?? null;
}

/** Normalizes Pivot cell visualization mode, supporting legacy `heatmapMode`. */
export function NormalizePivotCellVisualization(
  config: Record<string, unknown> | null | undefined,
): PivotCellVisualization {
  return DisplayNormalizePivotCellVisualization(config);
}

/** Alias resolution entry tying a canonical ViewType UUID to its legacy name aliases. */
export interface ViewTypeAliasResolution {
  CanonicalId: string;
  Aliases: readonly string[];
}

/** Supported alias lookup inputs for {@link NormalizeViewTypeConfigs}. */
export type ViewTypeAliasMapInput =
  | readonly ViewTypeAliasResolution[]
  | Readonly<Record<string, string>>
  | ReadonlyMap<string, string>;

interface RawConfigItem {
  RawId: string;
  Config: Record<string, unknown>;
}

function extractRawViewTypeConfigItems(raw: unknown): RawConfigItem[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const items: RawConfigItem[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const rawId = typeof rec['viewTypeId'] === 'string' ? rec['viewTypeId'].trim() : '';
      const cfg = rec['config'];
      if (!rawId || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
      items.push({ RawId: rawId, Config: cfg as Record<string, unknown> });
    }
    return items;
  }
  if (typeof raw !== 'object') return [];
  const items: RawConfigItem[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    items.push({ RawId: trimmedKey, Config: value as Record<string, unknown> });
  }
  return items;
}

function expandViewTypeAliases(aliases: readonly string[]): string[] {
  const expanded = new Set<string>();
  for (const alias of aliases) {
    const trimmed = alias.trim();
    if (!trimmed) continue;
    expanded.add(trimmed.toLowerCase());
    const builtIn = NormalizeBuiltInViewTypeName(trimmed);
    if (builtIn) {
      expanded.add(builtIn.toLowerCase());
      expanded.add(VIEW_TYPE_DRIVER_BY_NAME[builtIn].toLowerCase());
    }
  }
  return Array.from(expanded);
}

function buildCanonicalAliasLookup(aliasInput?: ViewTypeAliasMapInput): Map<string, string> {
  const lookup = new Map<string, string>();
  if (!aliasInput) return lookup;
  const register = (alias: string, canonicalId: string): void => {
    const canon = canonicalId.trim();
    const key = alias.trim().toLowerCase();
    if (canon && key) lookup.set(key, canon);
  };
  if (Array.isArray(aliasInput)) {
    for (const entry of aliasInput) {
      const canon = entry.CanonicalId.trim();
      if (!canon) continue;
      register(canon, canon);
      for (const alias of expandViewTypeAliases(entry.Aliases)) register(alias, canon);
    }
    return lookup;
  }
  if (aliasInput instanceof Map) {
    for (const [alias, canonicalId] of aliasInput.entries()) {
      register(canonicalId, canonicalId);
      for (const expanded of expandViewTypeAliases([alias])) register(expanded, canonicalId);
    }
    return lookup;
  }
  for (const [alias, canonicalId] of Object.entries(aliasInput as Readonly<Record<string, string>>)) {
    register(canonicalId, canonicalId);
    for (const expanded of expandViewTypeAliases([alias])) register(expanded, canonicalId);
  }
  return lookup;
}

/**
 * Canonicalizes `DisplayState.viewTypeConfigs` from either canonical array or legacy map form
 * into a deduplicated array without dropping existing entries.
 */
export function NormalizeViewTypeConfigs(
  raw: unknown,
  aliasResolutions?: ViewTypeAliasMapInput,
): NormalizedViewTypeConfigEntry[] {
  const rawItems = extractRawViewTypeConfigItems(raw);
  if (rawItems.length === 0) return [];
  const aliasLookup = buildCanonicalAliasLookup(aliasResolutions);

  interface EntryBucket {
    CanonicalId: string;
    AliasConfigs: Record<string, unknown>[];
    DirectConfigs: Record<string, unknown>[];
  }
  const buckets: EntryBucket[] = [];
  const findBucket = (canonicalId: string): EntryBucket | undefined =>
    buckets.find(
      (b) =>
        UUIDsEqual(b.CanonicalId, canonicalId) ||
        b.CanonicalId.trim().toLowerCase() === canonicalId.toLowerCase(),
    );

  for (const item of rawItems) {
    const resolvedId = aliasLookup.get(item.RawId.toLowerCase()) ?? item.RawId;
    const isDirectCanonical =
      UUIDsEqual(item.RawId, resolvedId) || item.RawId.toLowerCase() === resolvedId.toLowerCase();
    let bucket = findBucket(resolvedId);
    if (!bucket) {
      bucket = { CanonicalId: resolvedId, AliasConfigs: [], DirectConfigs: [] };
      buckets.push(bucket);
    }
    if (isDirectCanonical) {
      bucket.DirectConfigs.push(item.Config);
    } else {
      bucket.AliasConfigs.push(item.Config);
    }
  }

  return buckets.map((bucket) => {
    const merged: Record<string, unknown> = {};
    for (const cfg of bucket.AliasConfigs) Object.assign(merged, cfg);
    for (const cfg of bucket.DirectConfigs) Object.assign(merged, cfg);
    return { viewTypeId: bucket.CanonicalId, config: merged };
  });
}

/** Alias for {@link NormalizeViewTypeConfigs}. */
export function CanonicalizeViewTypeConfigs(
  raw: unknown,
  aliasResolutions?: ViewTypeAliasMapInput,
): NormalizedViewTypeConfigEntry[] {
  return NormalizeViewTypeConfigs(raw, aliasResolutions);
}

/** Finds the single deduplicated configuration entry matching `viewTypeId` or any of `aliases`. */
export function FindViewTypeConfigEntry(
  raw: unknown,
  viewTypeId: string,
  aliases?: readonly string[],
): NormalizedViewTypeConfigEntry | undefined {
  const targetId = viewTypeId.trim();
  if (!targetId) return undefined;
  const canonicalized = NormalizeViewTypeConfigs(raw, [{ CanonicalId: targetId, Aliases: aliases ?? [] }]);
  return canonicalized.find(
    (entry) =>
      UUIDsEqual(entry.viewTypeId, targetId) ||
      entry.viewTypeId.trim().toLowerCase() === targetId.toLowerCase(),
  );
}

/** Upserts a single ViewType's configuration into `existing`, deduplicating canonical & alias siblings. */
export function UpsertViewTypeConfig(
  existing: unknown,
  viewTypeId: string,
  patch: Record<string, unknown>,
  mergeMode: 'replace' | 'merge' = 'merge',
  alternateKeys?: readonly string[],
): NormalizedViewTypeConfigEntry[] {
  const targetId = viewTypeId.trim();
  if (!targetId) return NormalizeViewTypeConfigs(existing);
  const entries = NormalizeViewTypeConfigs(existing, [{ CanonicalId: targetId, Aliases: alternateKeys ?? [] }]);
  const matchIdx = entries.findIndex(
    (entry) =>
      UUIDsEqual(entry.viewTypeId, targetId) ||
      entry.viewTypeId.trim().toLowerCase() === targetId.toLowerCase(),
  );
  if (matchIdx >= 0) {
    entries[matchIdx] = {
      viewTypeId: targetId,
      config: mergeMode === 'replace' ? { ...patch } : { ...entries[matchIdx].config, ...patch },
    };
  } else {
    entries.push({ viewTypeId: targetId, config: { ...patch } });
  }
  return entries;
}

/** Alias for {@link UpsertViewTypeConfig}. */
export function UpsertViewTypeConfigEntry(
  existing: unknown,
  viewTypeId: string,
  patch: Record<string, unknown>,
  mergeMode: 'replace' | 'merge' = 'merge',
  aliases?: readonly string[],
): NormalizedViewTypeConfigEntry[] {
  return UpsertViewTypeConfig(existing, viewTypeId, patch, mergeMode, aliases);
}

/** Result of {@link ValidateTypedViewConfig}. */
export interface ViewConfigValidationResult {
  Valid: boolean;
  ViewType: BuiltInViewTypeName;
  NormalizedConfig: Record<string, unknown>;
  Errors: string[];
  Warnings: string[];
  ReferencedFields: string[];
}

/** Resolves a case-insensitive ViewType name or DriverClass to a canonical 13-modality {@link BuiltInViewTypeName}. */
export function NormalizeBuiltInViewTypeName(raw: string | null | undefined): BuiltInViewTypeName | null {
  return DisplayNormalizeBuiltInViewTypeName(raw);
}

/**
 * Validates and normalizes a view-type configuration object across all 13 built-in ViewTypes
 * by delegating to `@memberjunction/display-core`'s `ValidateTypedDisplayConfig` with MJ FLS resolution.
 */
export function ValidateTypedViewConfig(
  viewTypeInput: BuiltInViewTypeName | string,
  rawConfig: Record<string, unknown> | null | undefined,
  entityInfo?: EntityInfo | null,
  userOrDenied?: UserInfo | ReadonlySet<string> | null,
): ViewConfigValidationResult {
  const deniedSet = resolveDeniedFieldSet(entityInfo, userOrDenied);
  const schema = entityInfo ? EntitySchemaAdapter.FromEntity(entityInfo) : null;
  const result = ValidateTypedDisplayConfig(viewTypeInput, rawConfig, schema, deniedSet);

  // Preserve exact MJ error phrasing expected by existing callers/tests.
  const errors = result.Errors.map((err) => {
    let msg = err.replace('references restricted field', 'references FLS-restricted field');
    if (entityInfo) {
      msg = msg.replace(`on dataset '${entityInfo.Name}'`, () => `on entity '${entityInfo.Name}'`);
    }
    return msg;
  });

  return {
    ...result,
    Errors: errors,
  };
}

function resolveDeniedFieldSet(
  entityInfo: EntityInfo | null | undefined,
  userOrDenied: UserInfo | ReadonlySet<string> | null | undefined,
): Set<string> {
  if (!userOrDenied) return new Set<string>();
  if (userOrDenied instanceof Set) {
    return new Set(Array.from(userOrDenied).map((s) => s.trim().toLowerCase()));
  }
  if (entityInfo && typeof entityInfo.GetEffectiveDeniedReadFields === 'function') {
    return new Set(
      Array.from(entityInfo.GetEffectiveDeniedReadFields(userOrDenied as UserInfo)).map((s) => s.trim().toLowerCase()),
    );
  }
  return new Set<string>();
}
