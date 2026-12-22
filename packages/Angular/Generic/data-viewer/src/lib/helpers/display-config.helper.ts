import {
  NormalizeBuiltInViewTypeName,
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
import { ApplyClientRefinements } from '@memberjunction/viewing-core/datasources';
import { CollectDeniedFieldNames } from './fls-fk.helper';

/** Result of resolving a requested ViewType with legacy `Timeline` → `Gantt` delegation. */
export interface ResolvedViewTypeDelegation {
  EffectiveViewTypeName: BuiltInViewTypeName | string;
  DelegatedFromTimelineGantt: boolean;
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
 * Resolves the effective ViewType name, delegating legacy `Timeline` views with
 * `layoutMode: 'gantt'` cleanly to `Gantt`.
 */
export function ResolveEffectiveViewType(
  requestedViewType: string | null | undefined,
  displayConfig: IDisplayConfiguration | null | undefined,
): ResolvedViewTypeDelegation {
  const raw = requestedViewType?.trim() || 'Grid';
  const normalized = NormalizeBuiltInViewTypeName(raw) ?? raw;
  if (normalized === 'Timeline') {
    const timelineEntry = GetViewTypeConfigEntry<TimelineViewConfigSpec>(displayConfig, 'Timeline');
    if (ShouldDelegateTimelineToGantt('Timeline', timelineEntry)) {
      return { EffectiveViewTypeName: 'Gantt', DelegatedFromTimelineGantt: true };
    }
  }
  return { EffectiveViewTypeName: normalized, DelegatedFromTimelineGantt: false };
}

/**
 * Reads the persisted config entry for a ViewType ID / Name / DriverClass from `IDisplayConfiguration`.
 */
export function GetViewTypeConfigEntry<TConfig = Record<string, unknown>>(
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypeKey: string,
): TConfig | null {
  const entries = displayConfig?.viewTypeConfigs;
  if (!entries || entries.length === 0 || !viewTypeKey) {
    return null;
  }
  const lower = viewTypeKey.trim().toLowerCase();
  const normalized = NormalizeBuiltInViewTypeName(viewTypeKey)?.toLowerCase() ?? null;
  const match = entries.find((entry) => {
    const entryLower = entry.viewTypeId.trim().toLowerCase();
    return entryLower === lower || (normalized !== null && NormalizeBuiltInViewTypeName(entry.viewTypeId)?.toLowerCase() === normalized);
  });
  return match ? (match.config as TConfig) : null;
}

/**
 * Returns a new `IDisplayConfiguration` with the config for `viewTypeId` updated immutably,
 * leaving every other view type's config and `universalSettings` untouched.
 */
export function UpsertViewTypeConfigEntry<TConfig = Record<string, unknown>>(
  displayConfig: IDisplayConfiguration | null | undefined,
  viewTypeId: string,
  config: TConfig,
): IDisplayConfiguration {
  const base: IDisplayConfiguration = {
    ...(displayConfig?.enabledViewTypeIds ? { enabledViewTypeIds: [...displayConfig.enabledViewTypeIds] } : {}),
    ...(displayConfig?.universalSettings ? { universalSettings: { ...displayConfig.universalSettings } } : {}),
    viewTypeConfigs: [...(displayConfig?.viewTypeConfigs ?? [])],
  };

  const lower = viewTypeId.trim().toLowerCase();
  const normalized = NormalizeBuiltInViewTypeName(viewTypeId)?.toLowerCase() ?? null;
  const idx = base.viewTypeConfigs!.findIndex((entry) => {
    const entryLower = entry.viewTypeId.trim().toLowerCase();
    return entryLower === lower || (normalized !== null && NormalizeBuiltInViewTypeName(entry.viewTypeId)?.toLowerCase() === normalized);
  });
  const nextEntry = { viewTypeId, config: config as Record<string, unknown> };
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
 * Checks whether a ViewType option (by ID, Name, or DriverClass) is allowed by `enabledViewTypeIds`.
 */
export function IsViewTypeEnabled(
  enabledViewTypeIds: readonly string[] | null | undefined,
  viewTypeId: string,
  viewTypeName: string,
  driverClass: string,
): boolean {
  if (!enabledViewTypeIds || enabledViewTypeIds.length === 0) {
    return true;
  }
  const targets = new Set(enabledViewTypeIds.map((id) => id.trim().toLowerCase()));
  return (
    targets.has(viewTypeId.trim().toLowerCase()) ||
    targets.has(viewTypeName.trim().toLowerCase()) ||
    targets.has(driverClass.trim().toLowerCase())
  );
}
