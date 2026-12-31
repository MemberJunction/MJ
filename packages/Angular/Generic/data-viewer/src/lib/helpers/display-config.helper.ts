import {
  NormalizeBuiltInViewTypeName,
  VIEW_TYPE_DRIVER_BY_NAME,
  type BuiltInViewTypeName,
  type DisplayRecord,
  type GanttViewConfigSpec,
  type GridConditionalFormatRule,
  type IDataFieldSchema,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type IFieldDisplayOverride,
  type IUniversalDisplaySettings,
  type TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';
import { ViewTypeRegistryCore } from '@memberjunction/viewing-core';
import { ApplyClientRefinements } from '@memberjunction/viewing-core/datasources';
import type { ViewTypeRowLike } from '../contracts/data-renderer.contracts';
import { CollectDeniedFieldNames } from './fls-fk.helper';

/** Result of resolving a requested ViewType with legacy `Timeline` → `Gantt` delegation. */
export interface ResolvedViewTypeDelegation {
  EffectiveViewTypeName: BuiltInViewTypeName | string;
  DelegatedFromTimelineGantt: boolean;
}

/**
 * Returns caller-supplied `MJ: View Types` rows or falls back to `ViewTypeRegistryCore.Instance.ViewTypes`
 * when loaded. Never throws if the singleton has not yet been configured.
 */
export function GetEffectiveViewTypeRows(
  viewTypes?: readonly ViewTypeRowLike[] | null,
): readonly ViewTypeRowLike[] {
  if (viewTypes && viewTypes.length > 0) {
    return viewTypes;
  }
  try {
    return ViewTypeRegistryCore.Instance.ViewTypes ?? [];
  } catch {
    return [];
  }
}

/**
 * Looks up an `MJ: View Types` metadata row by UUID (`UUIDsEqual`), `Name`, or `DriverClass`.
 */
export function FindViewTypeRow(
  key: string | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): ViewTypeRowLike | null {
  const trimmed = key?.trim();
  if (!trimmed) {
    return null;
  }
  const rows = GetEffectiveViewTypeRows(viewTypes);
  if (rows.length === 0) {
    return null;
  }
  const normalizedTarget = NormalizeBuiltInViewTypeName(trimmed);
  for (const row of rows) {
    if (UUIDsEqual(row.ID, trimmed)) {
      return row;
    }
    if (
      row.Name.trim().toLowerCase() === trimmed.toLowerCase() ||
      row.DriverClass.trim().toLowerCase() === trimmed.toLowerCase()
    ) {
      return row;
    }
    if (normalizedTarget !== null) {
      const rowNorm =
        NormalizeBuiltInViewTypeName(row.Name) ??
        NormalizeBuiltInViewTypeName(row.DriverClass);
      if (rowNorm === normalizedTarget) {
        return row;
      }
    }
  }
  return null;
}

/**
 * Resolves a ViewType UUID, Name, or DriverClass to its canonical ViewType name (e.g. `'Gantt'`).
 */
export function ResolveViewTypeNameFromKey(
  key: string | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): BuiltInViewTypeName | string {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  const direct = NormalizeBuiltInViewTypeName(trimmed);
  if (direct) {
    return direct;
  }
  const row = FindViewTypeRow(trimmed, viewTypes);
  if (row) {
    return (
      NormalizeBuiltInViewTypeName(row.Name) ??
      NormalizeBuiltInViewTypeName(row.DriverClass) ??
      row.Name
    );
  }
  return trimmed;
}

/**
 * Resolves a ViewType Name, DriverClass, or UUID to its `MJ: View Types` row UUID when known,
 * returning the trimmed input key otherwise.
 */
export function ResolveViewTypeId(
  key: string | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): string {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  const row = FindViewTypeRow(trimmed, viewTypes);
  return row ? row.ID : trimmed;
}

/**
 * Compares two ViewType keys (UUID, Name, or DriverClass) using `UUIDsEqual` and metadata aliases.
 */
export function DoViewTypeKeysMatch(
  left: string | null | undefined,
  right: string | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): boolean {
  const a = left?.trim() ?? '';
  const b = right?.trim() ?? '';
  if (!a || !b) {
    return false;
  }
  if (UUIDsEqual(a, b)) {
    return true;
  }
  const normA = NormalizeBuiltInViewTypeName(a);
  const normB = NormalizeBuiltInViewTypeName(b);
  if (normA !== null && normB !== null && normA === normB) {
    return true;
  }
  const rowA = FindViewTypeRow(a, viewTypes);
  const rowB = FindViewTypeRow(b, viewTypes);
  if (rowA && rowB) {
    return UUIDsEqual(rowA.ID, rowB.ID);
  }
  const nameA = ResolveViewTypeNameFromKey(a, viewTypes);
  const nameB = ResolveViewTypeNameFromKey(b, viewTypes);
  if (nameA && nameB && nameA.toLowerCase() === nameB.toLowerCase()) {
    return true;
  }
  const driverA = normA ? VIEW_TYPE_DRIVER_BY_NAME[normA] : rowA?.DriverClass;
  const driverB = normB ? VIEW_TYPE_DRIVER_BY_NAME[normB] : rowB?.DriverClass;
  return Boolean(driverA && driverB && driverA.toLowerCase() === driverB.toLowerCase());
}

/**
 * Returns true when a saved `Timeline` config requests `layoutMode: 'gantt'`
 * and should cleanly delegate to `GanttViewType`.
 */
export function ShouldDelegateTimelineToGantt(
  viewTypeNameOrDriver: string | null | undefined,
  timelineConfig: TimelineViewConfigSpec | Record<string, unknown> | null | undefined,
): boolean {
  const normalized = viewTypeNameOrDriver ? NormalizeBuiltInViewTypeName(viewTypeNameOrDriver) : null;
  if (normalized !== 'Timeline') {
    return false;
  }
  const mode = (timelineConfig as TimelineViewConfigSpec | null | undefined)?.layoutMode;
  return mode === 'gantt';
}

/**
 * Maps a legacy `TimelineViewConfigSpec` (`layoutMode: 'gantt'`) to a canonical `GanttViewConfigSpec`.
 */
export function MapLegacyTimelineToGanttConfig(
  timelineConfig: TimelineViewConfigSpec | null | undefined,
  existingGanttConfig?: GanttViewConfigSpec | null,
): GanttViewConfigSpec {
  const src = timelineConfig ?? {};
  const mappedZoom =
    src.zoomLevel === 'day' ||
    src.zoomLevel === 'week' ||
    src.zoomLevel === 'month' ||
    src.zoomLevel === 'quarter' ||
    src.zoomLevel === 'year'
      ? src.zoomLevel
      : undefined;

  return {
    ...(src.dateFieldName ? { startDateField: src.dateFieldName } : {}),
    ...(src.endDateFieldName ? { endDateField: src.endDateFieldName } : {}),
    ...(src.swimlaneField ? { swimlaneField: src.swimlaneField } : {}),
    ...(src.colorByField ? { colorByField: src.colorByField } : {}),
    ...(src.progressField ? { progressField: src.progressField } : {}),
    ...(mappedZoom ? { zoomLevel: mappedZoom } : {}),
    ...(src.allowDragReschedule !== undefined ? { allowDragReschedule: src.allowDragReschedule } : {}),
    ...(src.showTodayMarker !== undefined ? { showTodayMarker: src.showTodayMarker } : {}),
    ...(existingGanttConfig ?? {}),
  };
}

/**
 * Resolves the effective ViewType name (accepting UUID, Name, or DriverClass), delegating
 * legacy `Timeline` views with `layoutMode: 'gantt'` cleanly to `Gantt`.
 */
export function ResolveEffectiveViewType(
  requestedViewType: string | null | undefined,
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): ResolvedViewTypeDelegation {
  const raw = requestedViewType?.trim() || 'Grid';
  const resolved = ResolveViewTypeNameFromKey(raw, viewTypes);
  const normalized = NormalizeBuiltInViewTypeName(resolved) ?? resolved;
  if (normalized === 'Timeline') {
    const timelineEntry = GetViewTypeConfigEntry<TimelineViewConfigSpec>(displayConfig, 'Timeline', viewTypes);
    if (ShouldDelegateTimelineToGantt('Timeline', timelineEntry)) {
      return { EffectiveViewTypeName: 'Gantt', DelegatedFromTimelineGantt: true };
    }
  }
  return { EffectiveViewTypeName: normalized, DelegatedFromTimelineGantt: false };
}

/**
 * Reads the persisted config entry for a ViewType UUID, Name, or DriverClass from `IDisplayConfiguration`.
 */
export function GetViewTypeConfigEntry<TConfig = Record<string, unknown>>(
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypeKey: string,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): TConfig | null {
  const entries = displayConfig?.viewTypeConfigs;
  if (!entries || entries.length === 0 || !viewTypeKey) {
    return null;
  }
  const match = entries.find((entry) => DoViewTypeKeysMatch(entry.viewTypeId, viewTypeKey, viewTypes));
  return match ? (match.config as TConfig) : null;
}

/**
 * Returns a new `IDisplayConfiguration` with the config for `viewTypeId` updated immutably,
 * leaving every other view type's config and `universalSettings` untouched.
 * When an existing entry matches (by UUID, Name, or DriverClass), preserves its existing `viewTypeId`
 * (e.g. its `MJ: View Types` UUID) so legacy viewers continue reading the same key.
 */
export function UpsertViewTypeConfigEntry<TConfig = Record<string, unknown>>(
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypeId: string,
  config: TConfig,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): IDisplayConfiguration {
  const base: IDisplayConfiguration = {
    ...(displayConfig?.enabledViewTypeIds ? { enabledViewTypeIds: [...displayConfig.enabledViewTypeIds] } : {}),
    ...(displayConfig?.universalSettings ? { universalSettings: { ...displayConfig.universalSettings } } : {}),
    viewTypeConfigs: [...(displayConfig?.viewTypeConfigs ?? [])],
  };

  const idx = base.viewTypeConfigs!.findIndex((entry) =>
    DoViewTypeKeysMatch(entry.viewTypeId, viewTypeId, viewTypes),
  );
  const persistedKey = idx >= 0 ? base.viewTypeConfigs![idx].viewTypeId : ResolveViewTypeId(viewTypeId, viewTypes);
  const nextEntry = { viewTypeId: persistedKey, config: config as Record<string, unknown> };
  if (idx >= 0) {
    base.viewTypeConfigs![idx] = nextEntry;
  } else {
    base.viewTypeConfigs!.push(nextEntry);
  }
  return base;
}

/**
 * Returns a new `IDisplayConfiguration` with merged `universalSettings`.
 */
export function UpdateUniversalSettings(
  displayConfig: IDisplayConfiguration | null | undefined,
  patch: Partial<IUniversalDisplaySettings>,
): IDisplayConfiguration {
  const prev = displayConfig?.universalSettings ?? {};
  return {
    ...(displayConfig?.enabledViewTypeIds ? { enabledViewTypeIds: [...displayConfig.enabledViewTypeIds] } : {}),
    ...(displayConfig?.viewTypeConfigs ? { viewTypeConfigs: [...displayConfig.viewTypeConfigs] } : {}),
    universalSettings: {
      ...prev,
      ...patch,
    },
  };
}

/**
 * Applies FLS field hiding + universal `searchText`, `clientFilter`, and `sort` cleanly
 * across ALL 13 view types so refinements persist across every view switch.
 */
export function ApplyUniversalRefinements(
  rows: readonly DisplayRecord[],
  universalSettings: IUniversalDisplaySettings | null | undefined,
  schema: IDatasetSchema | null | undefined,
): DisplayRecord[] {
  const denied = CollectDeniedFieldNames(schema);
  if (!universalSettings) {
    return [...rows];
  }
  return ApplyClientRefinements(rows, {
    SearchText: universalSettings.searchText,
    ClientFilter: universalSettings.clientFilter,
    Sort: universalSettings.sort,
    DeniedFields: denied,
  });
}

/**
 * Builds an effective schema applying `universalSettings.fieldOverrides` (displayName, format,
 * semanticRole, hidden, width, sequence) without mutating the source schema.
 */
export function ApplyFieldOverridesToSchema(
  schema: IDatasetSchema | null | undefined,
  overrides: readonly IFieldDisplayOverride[] | null | undefined,
): IDatasetSchema | null {
  if (!schema || !overrides || overrides.length === 0) {
    return schema ?? null;
  }
  const byName = new Map<string, IFieldDisplayOverride>();
  for (const ov of overrides) {
    byName.set(ov.fieldName.trim().toLowerCase(), ov);
  }

  const nextFields: IDataFieldSchema[] = schema.Fields.map((field) => {
    const ov = byName.get(field.Name.trim().toLowerCase());
    if (!ov) {
      return field;
    }
    return {
      ...field,
      ...(ov.displayName ? { DisplayName: ov.displayName } : {}),
      ...(ov.semanticRole ? { SemanticRole: ov.semanticRole } : {}),
      ...(ov.sequence !== undefined ? { Sequence: ov.sequence } : {}),
      ...(ov.format
        ? {
            Format: {
              Kind: ov.format.kind,
              ...(ov.format.currencyCode ? { CurrencyCode: ov.format.currencyCode } : {}),
              ...(ov.format.decimals !== undefined ? { Decimals: ov.format.decimals } : {}),
            },
          }
        : {}),
      Capabilities: {
        ...(field.Capabilities ?? {}),
        ...(ov.hidden !== undefined ? { DefaultVisible: !ov.hidden } : {}),
        ...(ov.width !== undefined ? { DefaultColumnWidth: ov.width } : {}),
      },
    };
  });

  nextFields.sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0));
  return {
    ...schema,
    Fields: nextFields,
  };
}

/**
 * Merges universal and grid-specific `conditionalFormatRules` cleanly without duplicates by `id`.
 */
export function MergeConditionalFormatRules(
  universalRules: readonly GridConditionalFormatRule[] | null | undefined,
  gridRules: readonly GridConditionalFormatRule[] | null | undefined,
): GridConditionalFormatRule[] {
  const seen = new Set<string>();
  const merged: GridConditionalFormatRule[] = [];
  for (const rule of [...(universalRules ?? []), ...(gridRules ?? [])]) {
    if (!seen.has(rule.id)) {
      seen.add(rule.id);
      merged.push(rule);
    }
  }
  return merged;
}

/**
 * Checks whether a ViewType option (by UUID, Name, or DriverClass) is allowed by `enabledViewTypeIds`.
 */
export function IsViewTypeEnabled(
  enabledViewTypeIds: readonly string[] | null | undefined,
  viewTypeId: string,
  viewTypeName: string,
  driverClass: string,
  viewTypes?: readonly ViewTypeRowLike[] | null,
): boolean {
  if (!enabledViewTypeIds || enabledViewTypeIds.length === 0) {
    return true;
  }
  return enabledViewTypeIds.some(
    (allowed) =>
      UUIDsEqual(allowed, viewTypeId) ||
      DoViewTypeKeysMatch(allowed, viewTypeId, viewTypes) ||
      DoViewTypeKeysMatch(allowed, viewTypeName, viewTypes) ||
      DoViewTypeKeysMatch(allowed, driverClass, viewTypes),
  );
}
