import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  LogError,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import {
  ResolveSmartDisplayDefaults,
  type CalendarViewConfigSpec,
  type DisplayRecord,
  type GanttViewConfigSpec,
  type KanbanViewConfigSpec,
} from '@memberjunction/display-core';
import {
  BuildCompositeKey,
  SaveInlineRecordPatch,
  type GridMutationProvider,
  type IMJDatasetSchema,
  type SaveInlineRecordPatchResult,
  type ViewingRecord,
} from '@memberjunction/viewing-core';
import type {
  DataViewerCellEditEventArgs,
  DataViewerEventMoveEventArgs,
  DataViewerEventResizeEventArgs,
  DataViewerKanbanMoveEventArgs,
  DataViewerLinkEventArgs,
  DataViewerNodeReparentEventArgs,
  DataViewerProgressChangeEventArgs,
  DataViewerQuickCreateEventArgs,
  DataViewerTaskRescheduleEventArgs,
  DataViewerTaskResizeEventArgs,
} from '@memberjunction/ng-data-viewer';

/** Outcome returned by L3A entity mutation helpers. */
export interface EntityViewerMutationOutcome {
  readonly Success: boolean;
  readonly UpdatedRecord?: DisplayRecord;
  readonly ErrorMessage?: string;
}

/** Resolves the start/end/progress/dependency fields for Gantt persistence. */
export function ResolveGanttMutationFields(
  config: Partial<GanttViewConfigSpec> | null | undefined,
  schema: IMJDatasetSchema | null | undefined,
): {
  StartDateField: string | null;
  EndDateField: string | null;
  ProgressField: string | null;
  DependencyField: string | null;
} {
  const defaults = schema ? ResolveSmartDisplayDefaults(schema) : null;
  return {
    StartDateField: config?.startDateField ?? defaults?.StartDateField ?? null,
    EndDateField: config?.endDateField ?? defaults?.EndDateField ?? null,
    ProgressField: config?.progressField ?? defaults?.ProgressField ?? null,
    DependencyField: config?.dependencyField ?? defaults?.DependencyKeyField ?? null,
  };
}

/** Builds a field patch for a Kanban card move (groupBy column + optional swimlane field). */
export function BuildKanbanMovePatch(
  args: DataViewerKanbanMoveEventArgs,
  config: Partial<KanbanViewConfigSpec> | null | undefined,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (args.GroupByField) {
    patch[args.GroupByField] = args.ToColumn;
  }
  const swimlaneField = config?.swimlaneField;
  if (swimlaneField && args.ToSwimlane !== undefined && args.ToSwimlane !== args.FromSwimlane) {
    patch[swimlaneField] = args.ToSwimlane;
  }
  return patch;
}

/** Builds a field patch for a Gantt task reschedule or resize event. */
export function BuildGanttDatePatch(
  args: DataViewerTaskRescheduleEventArgs | DataViewerTaskResizeEventArgs,
  config: Partial<GanttViewConfigSpec> | null | undefined,
  schema: IMJDatasetSchema | null | undefined,
): Record<string, unknown> {
  const { StartDateField, EndDateField } = ResolveGanttMutationFields(config, schema);
  const patch: Record<string, unknown> = {};
  if (StartDateField && args.NewStartDate instanceof Date && !Number.isNaN(args.NewStartDate.getTime())) {
    patch[StartDateField] = args.NewStartDate.toISOString();
  }
  if (EndDateField && args.NewEndDate instanceof Date && !Number.isNaN(args.NewEndDate.getTime())) {
    patch[EndDateField] = args.NewEndDate.toISOString();
  }
  return patch;
}

/** Builds a field patch for a Gantt progress change event. */
export function BuildGanttProgressPatch(
  args: DataViewerProgressChangeEventArgs,
  config: Partial<GanttViewConfigSpec> | null | undefined,
  schema: IMJDatasetSchema | null | undefined,
): Record<string, unknown> {
  const { ProgressField } = ResolveGanttMutationFields(config, schema);
  const field = args.ProgressField || ProgressField;
  return field ? { [field]: args.NewProgressPct } : {};
}

/** Builds a field patch for a Gantt dependency link creation (appends `SourceTaskID` to `dependencyKeyField`). */
export function BuildGanttLinkPatch(
  args: DataViewerLinkEventArgs,
  targetRecord: DisplayRecord,
  config: Partial<GanttViewConfigSpec> | null | undefined,
  schema: IMJDatasetSchema | null | undefined,
): Record<string, unknown> {
  const { DependencyField } = ResolveGanttMutationFields(config, schema);
  if (!DependencyField || args.Operation !== 'create') {
    return {};
  }
  const existingRaw = targetRecord[DependencyField];
  const existingList = existingRaw
    ? String(existingRaw)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
  if (!existingList.some((id) => id.toLowerCase() === args.SourceTaskID.toLowerCase())) {
    existingList.push(args.SourceTaskID);
  }
  return { [DependencyField]: existingList.join(',') };
}

/** Builds a field patch for a Calendar event move or resize. */
export function BuildCalendarPatch(
  args: DataViewerEventMoveEventArgs | DataViewerEventResizeEventArgs,
): Record<string, unknown> {
  return { ...args.Patch };
}

/** Builds a field patch for a Hierarchy node reparent event. */
export function BuildNodeReparentPatch(args: DataViewerNodeReparentEventArgs): Record<string, unknown> {
  return args.ParentField ? { [args.ParentField]: args.NewParentID } : {};
}

/** Builds a field patch for an inline Grid cell edit. */
export function BuildCellEditPatch(args: DataViewerCellEditEventArgs): Record<string, unknown> {
  return args.FieldName ? { [args.FieldName]: args.ModifiedValue ?? args.NewValue } : {};
}

/** Builds initial field values for a Kanban / Calendar / Gantt quick-create event. */
export function BuildQuickCreateFieldValues(
  args: DataViewerQuickCreateEventArgs,
  entity: EntityInfo,
  activeConfig: Record<string, unknown> | null | undefined,
  schema: IMJDatasetSchema | null | undefined,
): Record<string, unknown> {
  const values: Record<string, unknown> = { ...(args.Defaults ?? {}) };
  const titleField =
    schema?.TitleField ??
    entity.NameField?.Name ??
    entity.Fields.find((f) => f.IsNameField)?.Name ??
    'Name';
  if (args.Title && titleField && !(titleField in values)) {
    values[titleField] = args.Title;
  }
  if (args.Origin === 'kanban') {
    const kCfg = activeConfig as Partial<KanbanViewConfigSpec> | undefined;
    if (args.ColumnKey !== undefined && kCfg?.groupByField) {
      values[kCfg.groupByField] = args.ColumnKey;
    }
    if (args.SwimlaneKey !== undefined && kCfg?.swimlaneField) {
      values[kCfg.swimlaneField] = args.SwimlaneKey;
    }
  } else if (args.Origin === 'calendar') {
    const cCfg = activeConfig as Partial<CalendarViewConfigSpec> | undefined;
    const defaults = schema ? ResolveSmartDisplayDefaults(schema) : null;
    const startField = cCfg?.startFieldName ?? defaults?.StartDateField;
    const endField = cCfg?.endFieldName ?? defaults?.EndDateField;
    if (args.StartDate && startField) values[startField] = args.StartDate.toISOString();
    if (args.EndDate && endField) values[endField] = args.EndDate.toISOString();
  } else if (args.Origin === 'gantt') {
    const gCfg = activeConfig as Partial<GanttViewConfigSpec> | undefined;
    const { StartDateField, EndDateField } = ResolveGanttMutationFields(gCfg, schema);
    const parentField = gCfg?.parentField ?? (schema ? ResolveSmartDisplayDefaults(schema).ParentKeyField : null);
    if (args.StartDate && StartDateField) values[StartDateField] = args.StartDate.toISOString();
    if (args.EndDate && EndDateField) values[EndDateField] = args.EndDate.toISOString();
    if (args.ParentID && parentField) values[parentField] = args.ParentID;
  }
  return values;
}

/**
 * Persists a multi-field inline mutation atomically via `SaveInlineRecordPatch` from `@memberjunction/viewing-core`.
 */
export async function PersistEntityViewerPatch(params: {
  Entity: EntityInfo;
  Record: DisplayRecord;
  Patch: Readonly<Record<string, unknown>>;
  Provider?: IMetadataProvider | null;
  ContextUser?: UserInfo | null;
}): Promise<EntityViewerMutationOutcome> {
  if (Object.keys(params.Patch).length === 0) {
    return { Success: false, ErrorMessage: 'No writable fields resolved for this update.' };
  }
  const user = params.ContextUser ?? params.Provider?.CurrentUser ?? undefined;
  if (!user || !params.Entity.GetUserPermisions(user).CanUpdate) {
    return {
      Success: false,
      ErrorMessage: `You do not have permission to update ${params.Entity.Name} records.`,
    };
  }
  const result: SaveInlineRecordPatchResult = await SaveInlineRecordPatch({
    EntityInfo: params.Entity,
    Record: params.Record as ViewingRecord,
    Patch: params.Patch,
    Provider: params.Provider ?? undefined,
    ContextUser: user,
    UseFreshLoad: true,
  });
  if (!result.Success) {
    return {
      Success: false,
      ErrorMessage: result.ErrorMessage ?? `Failed to save ${params.Entity.Name} update (${result.Code}).`,
    };
  }
  return {
    Success: true,
    UpdatedRecord: (result.UpdatedRecord ?? { ...params.Record, ...params.Patch }) as DisplayRecord,
  };
}

/**
 * Creates and persists a new record via `Provider.GetEntityObject` (honoring entity Create permissions).
 */
export async function PersistEntityViewerQuickCreate(params: {
  Entity: EntityInfo;
  Values: Readonly<Record<string, unknown>>;
  Provider: IMetadataProvider;
  ContextUser?: UserInfo | null;
}): Promise<EntityViewerMutationOutcome> {
  const user = params.ContextUser ?? params.Provider.CurrentUser;
  if (!user || !params.Entity.GetUserPermisions(user).CanCreate) {
    return { Success: false, ErrorMessage: `You do not have permission to create ${params.Entity.Name} records.` };
  }
  const deniedCreateFields: string[] = [];
  try {
    const entityObj = await params.Provider.GetEntityObject<BaseEntity>(params.Entity.Name, user);
    entityObj.NewRecord();
    for (const [fieldName, value] of Object.entries(params.Values)) {
      const meta = params.Entity.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
      if (!meta || meta.ReadOnly || meta.IsVirtual || meta.IsPrimaryKey) continue;
      if (meta.HasFieldPermissions && !meta.GetUserFieldPermissions(user, params.Entity.EnableFieldLevelSecurity).CanCreate) {
        deniedCreateFields.push(meta.DisplayNameOrName);
        continue;
      }
      const fieldObj = entityObj.GetFieldByName(meta.Name);
      if (fieldObj) {
        fieldObj.Value = value;
      }
    }
    if (deniedCreateFields.length > 0) {
      return {
        Success: false,
        ErrorMessage: `Field-level security prevented setting ${deniedCreateFields.join(', ')} on ${params.Entity.Name}.`,
      };
    }
    const saved = await entityObj.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage: entityObj.LatestResult?.CompleteMessage || `Failed to create ${params.Entity.Name} record.`,
      };
    }
    return { Success: true, UpdatedRecord: entityObj.GetAll() as DisplayRecord };
  } catch (err) {
    LogError(`[EntityViewerMutationBridge] QuickCreate failed: ${err instanceof Error ? err.message : String(err)}`);
    return { Success: false, ErrorMessage: err instanceof Error ? err.message : 'Failed to create record.' };
  }
}

/**
 * Deletes one or more records via `Provider.GetEntityObject` + `InnerLoad(CompositeKey)` + `Delete()`.
 */
export async function DeleteEntityViewerRecords(params: {
  Entity: EntityInfo;
  Records: readonly DisplayRecord[];
  Provider: IMetadataProvider;
  ContextUser?: UserInfo | null;
}): Promise<{ DeletedCount: number; FailedCount: number; ErrorMessage?: string }> {
  const user = params.ContextUser ?? params.Provider.CurrentUser;
  if (!user || !params.Entity.GetUserPermisions(user).CanDelete) {
    return {
      DeletedCount: 0,
      FailedCount: params.Records.length,
      ErrorMessage: `You do not have permission to delete ${params.Entity.Name} records.`,
    };
  }
  let deleted = 0;
  let failed = 0;
  let firstError: string | undefined;
  for (const rec of params.Records) {
    try {
      const ck: CompositeKey = BuildCompositeKey(rec as ViewingRecord, params.Entity);
      if (!ck || ck.KeyValuePairs.length === 0) {
        failed++;
        continue;
      }
      const entityObj = await params.Provider.GetEntityObject<BaseEntity>(params.Entity.Name, user);
      const loaded = await entityObj.InnerLoad(ck);
      if (!loaded) {
        failed++;
        firstError ??= 'Record could not be loaded for deletion.';
        continue;
      }
      const ok = await entityObj.Delete();
      if (ok) {
        deleted++;
      } else {
        failed++;
        firstError ??= entityObj.LatestResult?.CompleteMessage || 'Delete failed.';
      }
    } catch (err) {
      failed++;
      firstError ??= err instanceof Error ? err.message : 'Delete failed.';
    }
  }
  return { DeletedCount: deleted, FailedCount: failed, ...(firstError ? { ErrorMessage: firstError } : {}) };
}
