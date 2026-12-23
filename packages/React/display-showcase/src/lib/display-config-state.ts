/**
 * Pure canonical camelCase `IDisplayConfiguration` state management helpers.
 * Mirrors persisted `MJ: User Views.DisplayState` & `MJ: Queries.DisplayState` verbatim — zero key rewriting.
 */

import {
  BUILT_IN_VIEW_TYPE_NAMES,
  ResolveSmartDisplayDefaults,
  type BuiltInViewTypeName,
  type DisplayFieldValue,
  type DisplayRecord,
  type IDatasetSchema,
  type IDisplayConfiguration,
  type IFieldDisplayOverride,
  type IUniversalDisplaySettings,
  type IViewTypeConfigEntry,
  type SortState,
} from '@memberjunction/display-core';
import { DISPLAY_REACT_CATALOG } from '@memberjunction/display-react';

/** Creates a canonical `IDisplayConfiguration` pre-populated with all 13 L1R default configs. */
export function CreateDefaultDisplayConfiguration(): IDisplayConfiguration {
  const viewTypeConfigs: IViewTypeConfigEntry[] = DISPLAY_REACT_CATALOG.map((descriptor) => ({
    viewTypeId: descriptor.Name,
    config: structuredClone(descriptor.DefaultConfig) as Record<string, unknown>,
  }));

  return {
    enabledViewTypeIds: [...BUILT_IN_VIEW_TYPE_NAMES],
    universalSettings: {
      searchText: '',
      clientFilter: null,
      sort: [],
      fieldOverrides: [],
      conditionalFormatRules: [],
    },
    viewTypeConfigs,
  };
}

/** Reads the config record for a given built-in modality, falling back to its L1R default. */
export function GetViewTypeConfig(
  config: IDisplayConfiguration,
  viewType: BuiltInViewTypeName,
): Record<string, unknown> {
  const entry = config.viewTypeConfigs?.find((item) => item.viewTypeId === viewType);
  if (entry && entry.config) {
    return entry.config;
  }
  const descriptor = DISPLAY_REACT_CATALOG.find((d) => d.Name === viewType);
  return descriptor ? (structuredClone(descriptor.DefaultConfig) as Record<string, unknown>) : {};
}

/** Immutably updates one property inside `viewTypeConfigs[viewType].config`. */
export function UpdateViewTypeConfigProperty(
  config: IDisplayConfiguration,
  viewType: BuiltInViewTypeName,
  propertyName: string,
  value: unknown,
): IDisplayConfiguration {
  const existing = config.viewTypeConfigs ?? [];
  const currentEntry = existing.find((item) => item.viewTypeId === viewType);
  const currentConfig = currentEntry ? { ...currentEntry.config } : GetViewTypeConfig(config, viewType);
  currentConfig[propertyName] = value;

  const nextEntries = currentEntry
    ? existing.map((item) => (item.viewTypeId === viewType ? { viewTypeId: viewType, config: currentConfig } : item))
    : [...existing, { viewTypeId: viewType, config: currentConfig }];

  return {
    ...config,
    viewTypeConfigs: nextEntries,
  };
}

/** Immutably replaces the entire config object for a given `viewType`. */
export function ReplaceViewTypeConfig(
  config: IDisplayConfiguration,
  viewType: BuiltInViewTypeName,
  nextViewConfig: Record<string, unknown>,
): IDisplayConfiguration {
  const existing = config.viewTypeConfigs ?? [];
  const exists = existing.some((item) => item.viewTypeId === viewType);
  const nextEntries = exists
    ? existing.map((item) => (item.viewTypeId === viewType ? { viewTypeId: viewType, config: { ...nextViewConfig } } : item))
    : [...existing, { viewTypeId: viewType, config: { ...nextViewConfig } }];

  return {
    ...config,
    viewTypeConfigs: nextEntries,
  };
}

/** Immutably updates `universalSettings`. */
export function UpdateUniversalSettings(
  config: IDisplayConfiguration,
  patch: Partial<IUniversalDisplaySettings>,
): IDisplayConfiguration {
  return {
    ...config,
    universalSettings: {
      ...(config.universalSettings ?? {}),
      ...patch,
    },
  };
}

/** Upserts a field override entry inside `universalSettings.fieldOverrides`. */
export function UpsertFieldOverride(
  config: IDisplayConfiguration,
  fieldName: string,
  patch: Partial<Omit<IFieldDisplayOverride, 'fieldName'>>,
): IDisplayConfiguration {
  const current = config.universalSettings?.fieldOverrides ?? [];
  const existing = current.find((item) => item.fieldName === fieldName);
  const nextOverrides = existing
    ? current.map((item) => (item.fieldName === fieldName ? { ...item, ...patch, fieldName } : item))
    : [...current, { fieldName, ...patch }];
  return UpdateUniversalSettings(config, { fieldOverrides: nextOverrides });
}

/** Computes smart default config values for a single modality from a live `IDatasetSchema`. */
export function BuildSmartConfigForViewType(
  viewType: BuiltInViewTypeName,
  schema: IDatasetSchema,
  baseConfig: Record<string, unknown>,
): Record<string, unknown> {
  const defaults = ResolveSmartDisplayDefaults(schema);
  const next: Record<string, unknown> = { ...baseConfig };

  switch (viewType) {
    case 'Cards':
      return {
        ...next,
        titleField: defaults.TitleField ?? schema.TitleField ?? null,
        badgeField: defaults.KanbanGroupByField ?? defaults.RankedCategoricalFields[0]?.Field.Name ?? null,
        metricField: defaults.ChartMeasureField ?? defaults.RankedMeasureFields[0]?.Field.Name ?? null,
      };
    case 'Kanban':
      return {
        ...next,
        groupByField: defaults.KanbanGroupByField ?? defaults.RankedCategoricalFields[0]?.Field.Name ?? '',
        titleField: defaults.TitleField ?? schema.TitleField ?? '',
        summaryField: defaults.ChartMeasureField ?? null,
        dueDateField: defaults.EndDateField ?? defaults.StartDateField ?? '',
      };
    case 'Chart':
      return {
        ...next,
        categoryField: defaults.ChartCategoryField ?? defaults.RankedCategoricalFields[0]?.Field.Name ?? '',
        seriesField: defaults.ChartSeriesField ?? '',
        valueField: defaults.ChartMeasureField ?? defaults.RankedMeasureFields[0]?.Field.Name ?? '',
        op: defaults.ChartMeasureField ? 'sum' : 'count',
      };
    case 'Pivot':
      return {
        ...next,
        rowFields: defaults.PivotRowField ? [defaults.PivotRowField] : defaults.RankedCategoricalFields[0] ? [defaults.RankedCategoricalFields[0].Field.Name] : [],
        columnFields: defaults.PivotColumnField ? [defaults.PivotColumnField] : [],
        values: defaults.PivotMeasureField
          ? [{ field: defaults.PivotMeasureField, op: 'sum' }]
          : [{ field: schema.Fields[0]?.Name ?? '', op: 'count' }],
      };
    case 'Timeline':
      return {
        ...next,
        dateFieldName: defaults.StartDateField ?? '',
        endDateFieldName: defaults.EndDateField ?? '',
        swimlaneField: defaults.KanbanGroupByField ?? '',
        colorByField: defaults.KanbanGroupByField ?? '',
        progressField: defaults.ProgressField ?? '',
      };
    case 'Gantt':
      return {
        ...next,
        titleField: defaults.TitleField ?? schema.TitleField ?? '',
        startDateField: defaults.StartDateField ?? '',
        endDateField: defaults.EndDateField ?? defaults.StartDateField ?? '',
        baselineStartField: defaults.BaselineStartField ?? null,
        baselineEndField: defaults.BaselineEndField ?? null,
        parentField: defaults.ParentKeyField ?? null,
        dependencyField: defaults.DependencyKeyField ?? null,
        assigneeField: defaults.AssigneeField ?? null,
        progressField: defaults.ProgressField ?? null,
      };
    case 'Calendar':
      return {
        ...next,
        startFieldName: defaults.StartDateField ?? '',
        endFieldName: defaults.EndDateField ?? '',
        titleField: defaults.TitleField ?? schema.TitleField ?? '',
        colorByField: defaults.KanbanGroupByField ?? '',
      };
    case 'Map':
      return {
        ...next,
        latitudeField: defaults.LatitudeField ?? '',
        longitudeField: defaults.LongitudeField ?? '',
        labelField: defaults.TitleField ?? schema.TitleField ?? '',
        colorByField: defaults.KanbanGroupByField ?? '',
        metricField: defaults.ChartMeasureField ?? '',
      };
    case 'TagCloud': {
      const tagField = schema.Fields.find((f) => f.SemanticRole === 'tags')?.Name;
      return {
        ...next,
        fieldName: tagField ?? defaults.ChartCategoryField ?? defaults.RankedCategoricalFields[0]?.Field.Name ?? '',
      };
    }
    case 'Graph':
      return {
        ...next,
        sourceField: defaults.SourceKeyField ?? '',
        targetField: defaults.TargetKeyField ?? '',
        nodeCategoryField: defaults.KanbanGroupByField ?? null,
        nodeWeightField: defaults.ChartMeasureField ?? null,
      };
    case 'Hierarchy':
      return {
        ...next,
        parentField: defaults.ParentKeyField ?? '',
        nameField: defaults.TitleField ?? schema.TitleField ?? '',
        colorField: defaults.KanbanGroupByField ?? null,
      };
    default:
      return next;
  }
}

/** Applies smart defaults across ALL 13 modalities for a newly loaded live dataset schema. */
export function ApplySmartDefaultsToAllViewTypes(
  config: IDisplayConfiguration,
  schema: IDatasetSchema,
): IDisplayConfiguration {
  let next = config;
  for (const viewType of BUILT_IN_VIEW_TYPE_NAMES) {
    const base = GetViewTypeConfig(next, viewType);
    next = ReplaceViewTypeConfig(next, viewType, BuildSmartConfigForViewType(viewType, schema, base));
  }
  return next;
}

/** Applies universal `searchText` and `sort` client-side across live rows before handing them to any widget. */
export function ApplyUniversalSettingsToRows(
  rows: readonly DisplayRecord[],
  settings: IUniversalDisplaySettings | undefined,
): DisplayRecord[] {
  const query = settings?.searchText?.trim().toLowerCase() ?? '';
  let filtered = rows.slice();

  if (query) {
    filtered = filtered.filter((row) =>
      Object.values(row).some((val) => valueMatchesQuery(val, query)),
    );
  }

  const sortList: readonly SortState[] = settings?.sort ?? [];
  const activeSort = sortList.find((s) => s.field && (s.direction === 'asc' || s.direction === 'desc'));
  if (!activeSort) {
    return filtered;
  }

  const dir = activeSort.direction === 'desc' ? -1 : 1;
  return filtered.sort((a, b) => compareValues(a[activeSort.field], b[activeSort.field]) * dir);
}

function valueMatchesQuery(value: DisplayFieldValue, query: string): boolean {
  if (value === null || value === undefined) return false;
  if (value instanceof Date) return value.toISOString().toLowerCase().includes(query);
  if (Array.isArray(value)) return value.some((item) => String(item).toLowerCase().includes(query));
  return String(value).toLowerCase().includes(query);
}

function compareValues(a: DisplayFieldValue, b: DisplayFieldValue): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

/** Applies `universalSettings.fieldOverrides` (hidden, displayName, semanticRole, format) onto a schema copy. */
export function ApplyFieldOverridesToSchema(
  schema: IDatasetSchema,
  settings: IUniversalDisplaySettings | undefined,
): IDatasetSchema {
  const overrides = settings?.fieldOverrides ?? [];
  if (overrides.length === 0) {
    return schema;
  }

  const byName = new Map(overrides.map((entry) => [entry.fieldName, entry]));
  const nextFields = schema.Fields
    .filter((field) => !byName.get(field.Name)?.hidden)
    .map((field) => {
      const override = byName.get(field.Name);
      if (!override) return field;
      return {
        ...field,
        DisplayName: override.displayName?.trim() || field.DisplayName,
        SemanticRole: override.semanticRole ?? field.SemanticRole,
        Format: override.format
          ? {
              Kind: override.format.kind,
              CurrencyCode: override.format.currencyCode,
              Decimals: override.format.decimals,
            }
          : field.Format,
        Capabilities: {
          ...(field.Capabilities ?? {}),
          DefaultVisible: override.hidden === undefined ? field.Capabilities?.DefaultVisible : !override.hidden,
          DefaultColumnWidth: override.width ?? field.Capabilities?.DefaultColumnWidth,
        },
        Sequence: override.sequence ?? field.Sequence,
      };
    });

  return {
    ...schema,
    Fields: nextFields,
  };
}

/** Parses and validates a user-supplied JSON string into a canonical `IDisplayConfiguration`. */
export function ParseDisplayConfigurationJson(raw: string): {
  Config: IDisplayConfiguration | null;
  Error: string | null;
} {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { Config: null, Error: 'JSON must be an object matching IDisplayConfiguration.' };
    }
    const record = parsed as Record<string, unknown>;
    if (record['viewTypeConfigs'] !== undefined && !Array.isArray(record['viewTypeConfigs'])) {
      return { Config: null, Error: 'viewTypeConfigs must be an array of { viewTypeId, config } entries.' };
    }
    if (record['enabledViewTypeIds'] !== undefined && !Array.isArray(record['enabledViewTypeIds'])) {
      return { Config: null, Error: 'enabledViewTypeIds must be an array of strings.' };
    }
    return { Config: parsed as IDisplayConfiguration, Error: null };
  } catch (error) {
    return { Config: null, Error: error instanceof Error ? error.message : String(error) };
  }
}
