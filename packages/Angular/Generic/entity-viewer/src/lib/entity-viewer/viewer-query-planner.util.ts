import {
  CompositeKey,
  EntityInfo,
  PlatformSQL,
  RunViewParams,
  UserInfo,
  ViewPropertyValues,
  type CompositeFilterDescriptor,
} from '@memberjunction/core';
import type { MJUserViewEntityExtended, ViewGridState } from '@memberjunction/core-entities';
import {
  CollectDisplayConfigRequiredFields,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import {
  BuildCompositeKey,
  ComputeFieldsList,
  ViewerQueryPlanner,
  type ExtendedCompositeFilterDescriptor,
  type ViewingRecord,
  type ViewerQueryPlan,
} from '@memberjunction/viewing-core';
import type { IViewRenderer } from '../view-types/view-type.contracts';

/**
 * Per-viewer session state tracking total-row-count fingerprint memoization,
 * per-page keyset cursor tokens (`AfterKey`), and the last resolved `Fields` signature.
 */
export interface ViewerQueryCursorState {
  /** Fingerprint corresponding to {@link CachedTotalRowCount}. */
  CountFingerprint: string | null;
  /** Cached total record count matching {@link CountFingerprint}. */
  CachedTotalRowCount: number | null;
  /** Last known tail `CompositeKey` at each 0-based page index for keyset next-page turns. */
  PageTailKeys: Map<number, CompositeKey>;
  /** Serialized `OrderBy` key for invalidating page tail cursors when sort changes. */
  SortKey: string;
  /** Normalized field signature from the latest data load. */
  LastFieldsSignature: string | null;
}

/**
 * Parameters passed into {@link PlanEntityViewerQuery}.
 */
export interface EntityViewerQueryPlanRequest {
  EntityInfo: EntityInfo;
  User?: UserInfo | null;
  ViewEntity?: MJUserViewEntityExtended | null;
  Properties?: ViewPropertyValues | null;
  AlternateBaseView?: string | null;
  GridState?: ViewGridState | null;
  /** Active dynamically-mounted renderer instance (used to query optional `GetRequiredFields`). */
  ActiveRenderer?: Partial<IViewRenderer> | null;
  /** Opaque config object for the active view type. */
  ActiveViewTypeConfig?: IViewRenderer['config'];
  /** Optional canonical `IDisplayConfiguration` whose detail/drilldown panel bindings require parent-row fields. */
  DisplayConfig?: IDisplayConfiguration | null;
  /** Active view-type driver class name (e.g. `'GridViewType'`). */
  ActiveViewTypeKey?: string | null;
  /** Unpersisted structured filter AST override. */
  DraftFilter?: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null;
  /** Explicit host SQL `ExtraFilter` (ANDed unless `ReplaceViewWhereClause` is `true`). */
  ExtraFilter?: string | PlatformSQL | null;
  /** When `true`, replaces/clears the saved view's `WhereClause` instead of ANDing onto it. */
  ReplaceViewWhereClause?: boolean;
  HasDraftChanges?: boolean;
  UserSearchString?: string | null;
  OrderBy?: string | PlatformSQL | null;
  PageIndex: number;
  PageSize: number;
  LoadAll: boolean;
  LoadAllMaxRows: number;
  ForceCount?: boolean;
  IncludeBinaryFields?: boolean;
  State: ViewerQueryCursorState;
}

/**
 * Planned execution bundle returned by {@link PlanEntityViewerQuery}.
 */
export interface PlannedEntityViewerQuery {
  Plan: ViewerQueryPlan;
  DataParams: RunViewParams;
  CountParams: RunViewParams | null;
  FieldsSignature: string;
}

/** Creates an empty {@link ViewerQueryCursorState} instance. */
export function CreateViewerQueryCursorState(): ViewerQueryCursorState {
  return {
    CountFingerprint: null,
    CachedTotalRowCount: null,
    PageTailKeys: new Map<number, CompositeKey>(),
    SortKey: '',
    LastFieldsSignature: null,
  };
}

/** Resets cursor and cached count state on entity/filter resets. */
export function ResetViewerQueryCursorState(
  state: ViewerQueryCursorState,
  clearCountCache: boolean
): void {
  state.PageTailKeys.clear();
  if (clearCountCache) {
    state.CountFingerprint = null;
    state.CachedTotalRowCount = null;
    state.SortKey = '';
  }
}

/**
 * Computes a deterministic field-set signature string so switching between view types
 * (e.g. from column-narrowed Grid to ad-hoc Chart/Pivot) detects expanded field needs.
 */
export function ComputeFieldsSignature(fields: readonly string[] | null | undefined): string {
  if (!fields || fields.length === 0) {
    return '*';
  }
  return Array.from(new Set(fields.map((f) => f.trim().toLowerCase())))
    .sort()
    .join(',');
}

/**
 * Resolves the required `Fields` list for the active renderer (`IViewRenderer.GetRequiredFields`)
 * or Grid default columns, returning `null` when full non-binary fields are needed.
 */
function appendMasterDetailParentFields(
  entity: EntityInfo,
  fields: readonly string[],
  sources: ReadonlyArray<unknown>
): string[] {
  const referenced = CollectDisplayConfigRequiredFields(sources);
  if (referenced.length === 0) {
    return [...fields];
  }
  const out = [...fields];
  const seenLower = new Set(out.map((f) => f.trim().toLowerCase()));
  const entityFieldByLower = new Map(entity.Fields.map((f) => [f.Name.trim().toLowerCase(), f.Name]));
  for (const refName of referenced) {
    const lower = refName.trim().toLowerCase();
    const canonicalName = entityFieldByLower.get(lower);
    if (canonicalName && !seenLower.has(lower)) {
      seenLower.add(lower);
      out.push(canonicalName);
    }
  }
  return out;
}

export function ResolveRendererRequiredFields(args: {
  EntityInfo: EntityInfo;
  GridState?: ViewGridState | null;
  ViewEntity?: MJUserViewEntityExtended | null;
  ActiveRenderer?: Partial<IViewRenderer> | null;
  ActiveViewTypeConfig?: IViewRenderer['config'];
  DisplayConfig?: IDisplayConfiguration | null;
  ActiveViewTypeKey?: string | null;
}): string[] | null {
  const {
    EntityInfo: entity,
    ActiveRenderer,
    ActiveViewTypeConfig,
    DisplayConfig,
    ActiveViewTypeKey,
    GridState,
    ViewEntity,
  } = args;

  const detailSources: ReadonlyArray<unknown> = [
    ActiveViewTypeConfig,
    DisplayConfig,
    GridState,
    ViewEntity?.DisplayState,
  ];

  if (ActiveRenderer?.GetRequiredFields) {
    const required = ActiveRenderer.GetRequiredFields(entity, ActiveViewTypeConfig ?? {});
    return required ? appendMasterDetailParentFields(entity, required, detailSources) : null;
  }

  // Views declaring server Properties return all non-binary fields so property evaluation
  // and dynamic views receive the full row shape without premature column stripping.
  if ((ViewEntity?.PropertiesObject?.length ?? 0) > 0) {
    return null;
  }

  // Default Grid mode before renderer mounts: narrow fields using GridState / saved View columns.
  if (!ActiveViewTypeKey || ActiveViewTypeKey === 'GridViewType') {
    const savedCols = ViewEntity?.Columns?.filter((c) => !c.hidden).map((c) => c.Name) ?? null;
    const base = ComputeFieldsList(entity, GridState ?? null, savedCols);
    const fieldSet = new Set<string>(base);
    if (entity.Fields.some((f) => f.Name === '__mj_UpdatedAt')) {
      fieldSet.add('__mj_UpdatedAt');
    }
    return appendMasterDetailParentFields(entity, Array.from(fieldSet), detailSources);
  }

  // Non-grid plug-ins (Chart, Pivot, Kanban, Calendar, Map, Timeline, Cards) inspect arbitrary
  // configured dimensions, so omit column narrowing unless the renderer explicitly declares GetRequiredFields.
  return null;
}

/**
 * Plans an EntityViewer data load directly through `@memberjunction/viewing-core`'s
 * {@link ViewerQueryPlanner}, enforcing:
 * - Columnar wire format (`WireFormat: 'columnar'`)
 * - Renderer-narrowed `Fields` with PKs, `__mj_UpdatedAt`, and polymorphic companion fields
 * - Strict PK-only `AfterKey` keyset seek (with seamless `StartRow` offset fallback)
 * - Count-fingerprint memoization so matching page turns skip redundant `count_only` calls
 */
export function PlanEntityViewerQuery(
  request: EntityViewerQueryPlanRequest
): PlannedEntityViewerQuery {
  const {
    EntityInfo: entity,
    User,
    ViewEntity,
    Properties,
    AlternateBaseView,
    GridState,
    DraftFilter,
    ExtraFilter,
    ReplaceViewWhereClause,
    HasDraftChanges,
    UserSearchString,
    OrderBy,
    PageIndex,
    PageSize,
    LoadAll,
    LoadAllMaxRows,
    ForceCount,
    IncludeBinaryFields,
    State,
  } = request;

  const requiredFields = ResolveRendererRequiredFields({
    EntityInfo: entity,
    GridState,
    ViewEntity,
    ActiveRenderer: request.ActiveRenderer,
    ActiveViewTypeConfig: request.ActiveViewTypeConfig,
    DisplayConfig: request.DisplayConfig,
    ActiveViewTypeKey: request.ActiveViewTypeKey,
  });

  const normalizedSortKey = normalizeSortKey(OrderBy);
  if (State.SortKey !== normalizedSortKey) {
    State.PageTailKeys.clear();
    State.SortKey = normalizedSortKey;
  }

  const maxRows = LoadAll ? LoadAllMaxRows : PageSize;
  const startRow = LoadAll ? 0 : PageIndex * PageSize;

  const canUseAfterKeyCursor =
    !LoadAll &&
    PageIndex > 0 &&
    ViewerQueryPlanner.IsAfterKeyPaginationEligible(entity, OrderBy) &&
    State.PageTailKeys.has(PageIndex - 1);

  const afterKey = canUseAfterKeyCursor ? (State.PageTailKeys.get(PageIndex - 1) ?? null) : null;

  const plan = ViewerQueryPlanner.Plan({
    EntityInfo: entity,
    User,
    ViewEntity,
    Properties,
    AlternateBaseView,
    GridState: requiredFields === null ? undefined : GridState,
    HostColumnFields: requiredFields === null ? undefined : requiredFields,
    ViewTypeConfig: (request.ActiveViewTypeConfig as Record<string, unknown> | undefined) ?? null,
    DisplayConfig: request.DisplayConfig ?? null,
    DraftFilter,
    ExtraFilter,
    ReplaceViewWhereClause,
    HasDraftChanges,
    UserSearchString,
    OrderBy,
    MaxRows: maxRows,
    StartRow: afterKey ? 0 : startRow,
    AfterKey: afterKey,
    PreviousCountFingerprint: State.CountFingerprint,
    PreviousTotalRowCount: State.CachedTotalRowCount,
    ForceCount,
    IncludeBinaryFields,
  });

  // When no explicit field narrowing applies (renderer returned null), preserve full non-binary FLS-allowed fields.
  let dataParams: RunViewParams = plan.DataParams;
  if (requiredFields === null) {
    const denied = new Set<string>(
      Array.from(User ? entity.GetEffectiveDeniedReadFields(User) : []).map((f) => f.toLowerCase())
    );
    const fullFields = entity.Fields
      .filter((f) => (IncludeBinaryFields || !f.IsBinaryFieldType) && !denied.has(f.Name.toLowerCase()))
      .map((f) => f.Name);
    dataParams = { ...plan.DataParams, Fields: fullFields };
  }

  const fieldsSignature =
    requiredFields === null ? '*' : ComputeFieldsSignature(dataParams.Fields ?? requiredFields);

  return {
    Plan: plan,
    DataParams: dataParams,
    CountParams: plan.CountParams,
    FieldsSignature: fieldsSignature,
  };
}

/**
 * Updates cached total row count and sequential tail-page `CompositeKey` cursor state
 * after a planned `RunViews` execution completes cleanly.
 */
export function RecordEntityViewerLoadOutcome(
  state: ViewerQueryCursorState,
  args: {
    EntityInfo: EntityInfo;
    Planned: PlannedEntityViewerQuery;
    OrderBy?: string | PlatformSQL | null;
    PageIndex: number;
    LoadAll: boolean;
    Records: ReadonlyArray<ViewingRecord>;
    TotalRowCount: number;
  }
): void {
  const { EntityInfo: entity, Planned, OrderBy, PageIndex, LoadAll, Records, TotalRowCount } = args;

  if (state.CountFingerprint !== Planned.Plan.CountFingerprint) {
    state.PageTailKeys.clear();
  }
  state.CountFingerprint = Planned.Plan.CountFingerprint;
  state.CachedTotalRowCount = TotalRowCount;
  state.LastFieldsSignature = Planned.FieldsSignature;
  state.SortKey = normalizeSortKey(OrderBy);

  if (
    !LoadAll &&
    Records.length > 0 &&
    ViewerQueryPlanner.IsAfterKeyPaginationEligible(entity, OrderBy)
  ) {
    const lastRecord = Records[Records.length - 1];
    const tailKey = BuildCompositeKey(lastRecord, entity);
    if (tailKey?.HasValue) {
      state.PageTailKeys.set(PageIndex, tailKey);
    }
  }
}

function normalizeSortKey(orderBy?: string | PlatformSQL | null): string {
  if (!orderBy) {
    return '';
  }
  if (typeof orderBy === 'string') {
    return orderBy.trim().toLowerCase();
  }
  return JSON.stringify(orderBy);
}
