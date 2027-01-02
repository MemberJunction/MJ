/**
 * @fileoverview Shared `utilities.views` implementation backed by `@memberjunction/viewing-core`,
 * `UserViewEngine`, and `ViewerQueryPlanner`. Used directly in in-realm containers and shared
 * for pure L0 viewing operations in sandboxed iframe bridges.
 * @module @memberjunction/react-runtime/utilities
 */

import {
  CompositeFilterDescriptor,
  EntityFieldInfo,
  EntityInfo,
  IMetadataProvider,
  OmitDeniedFieldKeys,
  PlatformSQL,
  ProjectEntityValueRowsForUser,
  RunView,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import {
  MJUserViewEntityExtended,
  UserViewEngine,
} from '@memberjunction/core-entities';
import {
  IsPlainObject,
  RuntimeValue,
  SimpleCardTemplate,
  SimpleCompositeFilterDescriptor,
  SimpleExecuteViewParams,
  SimpleExecuteViewResult,
  SimpleFilterPill,
  SimpleFilterPillOptions,
  SimpleKanbanBoardProjection,
  SimpleKanbanConfig,
  SimplePivotConfig,
  SimplePivotRow,
  SimplePivotTableProjection,
  SimpleUserViewInfo,
  SimpleViewColumnInfo,
  SimpleViewingEntityFieldSummary,
  SimpleViewingFieldDescriptor,
  SimpleViewingFieldValue,
  SimpleViewingFilterAstNode,
  SimpleViewingRecord,
  SimpleViewingUtilities,
  SimpleViewSearchParams,
  SimpleViewSelector,
} from '@memberjunction/interactive-component-types';
import {
  ParseDisplayConfiguration,
  ScrubDeniedFieldsFromDisplayConfig,
} from './querying-utilities';
import {
  CardTemplateEngine,
  ExtendedCompositeFilterDescriptor,
  FieldFormatterCore,
  FilterPillAdapter,
  FilterPillAdapterOptions,
  KanbanGroupingEngine,
  PivotAggregatorEngine,
  PivotTableProjection,
  ViewerQueryPlanner,
} from '@memberjunction/viewing-core';

/**
 * Host transport invoked by {@link CreateViewingUtilities} for view discovery and execution.
 * Both in-realm containers (direct engine/RunView) and opaque sandboxed iframes (MessagePort RPC)
 * supply an implementation of this interface.
 */
export interface ViewingHostTransport {
  GetView: (selector: SimpleViewSelector | string) => Promise<SimpleUserViewInfo | null>;
  ListViewsForEntity: (entityName: string) => Promise<SimpleUserViewInfo[]>;
  SearchViews: (queryOrParams: string | SimpleViewSearchParams) => Promise<SimpleUserViewInfo[]>;
  ExecuteView: (params: SimpleExecuteViewParams) => Promise<SimpleExecuteViewResult>;
}

/**
 * Pure L0 subset of {@link SimpleViewingUtilities} powered exclusively by `@memberjunction/viewing-core`.
 */
export type PureViewingUtilities = Pick<
  SimpleViewingUtilities,
  | 'BuildFilterPills'
  | 'RemoveFilterPill'
  | 'GroupForKanban'
  | 'ResolveKanbanFields'
  | 'AggregateForPivot'
  | 'GenerateCardTemplate'
  | 'FormatFieldValue'
>;

function parseJsonRecord(raw: string | null | undefined): object | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed: RuntimeValue = JSON.parse(raw);
    return IsPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeSelector(selector: SimpleViewSelector | string): SimpleViewSelector {
  if (typeof selector === 'string') {
    const trimmed = selector.trim();
    const looksLikeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
    return looksLikeUuid ? { viewId: trimmed } : { viewName: trimmed };
  }
  return selector;
}

function toStringSet(input?: ReadonlySet<string> | readonly string[]): ReadonlySet<string> | undefined {
  if (!input) {
    return undefined;
  }
  if (input instanceof Set) {
    return input;
  }
  if (Array.isArray(input)) {
    return new Set(input);
  }
  return undefined;
}

function filterOutDeniedFieldsInAst(
  node: SimpleViewingFilterAstNode,
  deniedLower: ReadonlySet<string>,
): SimpleViewingFilterAstNode | null {
  if ('logic' in node && Array.isArray(node.filters)) {
    const filteredChildren: SimpleViewingFilterAstNode[] = [];
    for (const child of node.filters) {
      const sanitized = filterOutDeniedFieldsInAst(child, deniedLower);
      if (sanitized !== null) {
        filteredChildren.push(sanitized);
      }
    }
    return {
      logic: node.logic,
      filters: filteredChildren,
    };
  }
  if ('field' in node && typeof node.field === 'string') {
    if (deniedLower.has(node.field.trim().toLowerCase())) {
      return null;
    }
  }
  return node;
}

/**
 * Strips FLS-denied read fields from a serialized {@link SimpleUserViewInfo} object
 * (columns, sort settings, filter AST nodes, DisplayState field references, and raw SQL clauses)
 * before crossing a component boundary.
 */
export function StripDeniedFieldsFromUserViewInfo(
  view: SimpleUserViewInfo,
  deniedFields: ReadonlySet<string> | null | undefined,
): SimpleUserViewInfo {
  if (!deniedFields || deniedFields.size === 0) {
    return view;
  }

  const deniedLower = new Set<string>();
  for (const f of deniedFields) {
    const normalized = f.trim().toLowerCase();
    if (normalized.length > 0) {
      deniedLower.add(normalized);
    }
  }
  if (deniedLower.size === 0) {
    return view;
  }

  let nextFilterState = view.FilterState ?? null;
  if (nextFilterState && 'logic' in nextFilterState && Array.isArray(nextFilterState.filters)) {
    const sanitized = filterOutDeniedFieldsInAst(nextFilterState as SimpleCompositeFilterDescriptor, deniedLower);
    nextFilterState = sanitized && 'logic' in sanitized ? sanitized : null;
  }

  let nextGridState = view.GridState ?? null;
  if (nextGridState) {
    const columnSettings = Array.isArray(nextGridState.columnSettings)
      ? nextGridState.columnSettings.filter((c) => !deniedLower.has(c.Name.trim().toLowerCase()))
      : undefined;
    const sortSettings = Array.isArray(nextGridState.sortSettings)
      ? nextGridState.sortSettings.filter((s) => !deniedLower.has(s.field.trim().toLowerCase()))
      : undefined;
    nextGridState = { columnSettings, sortSettings };
  }

  const nextSortState = Array.isArray(view.SortState)
    ? view.SortState.filter((s) => !deniedLower.has(s.field.trim().toLowerCase()))
    : view.SortState ?? null;

  const nextDisplayState = view.DisplayState
    ? ScrubDeniedFieldsFromDisplayConfig(view.DisplayState, deniedLower)
    : null;

  return {
    ...view,
    // Omit raw WhereClause and OrderByClause strings when FLS denies any column on the entity
    // so restricted field literals inside raw SQL are never disclosed to the sandbox.
    WhereClause: null,
    OrderByClause: null,
    FilterState: nextFilterState,
    GridState: nextGridState,
    DisplayState: nextDisplayState,
    SortState: nextSortState,
  };
}

/**
 * Converts an {@link MJUserViewEntityExtended} instance into a JSON-safe {@link SimpleUserViewInfo}
 * snapshot suitable for both in-realm and MessagePort-bridged components.
 */
export function SerializeUserViewEntity(
  view: ViewingUserViewSource | MJUserViewEntityExtended,
  deniedFields?: ReadonlySet<string> | null,
): SimpleUserViewInfo {
  const parsedFilter = parseJsonRecord(view.FilterState) as SimpleCompositeFilterDescriptor | null;
  const parsedGrid = parseJsonRecord(view.GridState) as {
    columnSettings?: SimpleViewColumnInfo[];
    sortSettings?: Array<{ field: string; dir: 'asc' | 'desc' }>;
  } | null;
  const parsedDisplay = ParseDisplayConfiguration(view.DisplayState);

  let parsedSort: Array<{ field: string; direction: 'asc' | 'desc' }> | null = null;
  if (view.SortState && typeof view.SortState === 'string') {
    try {
      const rawSort: RuntimeValue = JSON.parse(view.SortState);
      if (Array.isArray(rawSort)) {
        const items: RuntimeValue[] = rawSort;
        parsedSort = items
          .filter((item): item is { field: string; direction?: string } =>
            IsPlainObject(item) && typeof Reflect.get(item, 'field') === 'string'
          )
          .map((item) => ({
            field: item.field,
            direction: item.direction === 'desc' ? 'desc' : 'asc',
          }));
      }
    } catch {
      parsedSort = null;
    }
  }

  const snapshot: SimpleUserViewInfo = {
    ID: view.ID,
    Name: view.Name,
    Description: view.Description ?? null,
    EntityID: view.EntityID,
    Entity: view.Entity ?? '',
    CategoryID: view.CategoryID ?? null,
    IsShared: Boolean(view.IsShared),
    IsDefault: Boolean(view.IsDefault),
    UserID: view.UserID,
    UserCanView: Boolean(view.UserCanView),
    UserCanEdit: Boolean(view.UserCanEdit),
    UserCanDelete: Boolean(view.UserCanDelete),
    FilterState: parsedFilter,
    WhereClause: view.WhereClause ?? null,
    OrderByClause: view.OrderByClause ?? null,
    GridState: parsedGrid,
    DisplayState: parsedDisplay,
    ViewTypeID: view.ViewTypeID ?? null,
    SortState: parsedSort,
    AlternateBaseView: view.AlternateBaseView ?? null,
  };

  return StripDeniedFieldsFromUserViewInfo(snapshot, deniedFields);
}

function serializePivotProjection(projection: PivotTableProjection): SimplePivotTableProjection {
  const rows: SimplePivotRow[] = projection.Rows.map((row) => ({
    Key: row.Key,
    RowLabels: [...row.RowLabels],
    Cells: Object.fromEntries(row.Cells.entries()),
    RowTotals: { ...row.RowTotals },
  }));

  return {
    RowFields: [...projection.RowFields],
    ColumnFields: [...projection.ColumnFields],
    MetricLabels: [...projection.MetricLabels],
    ColumnKeys: [...projection.ColumnKeys],
    ColumnHeaders: projection.ColumnHeaders.map((h) => [...h]),
    Rows: rows,
    ColumnTotals: Object.fromEntries(projection.ColumnTotals.entries()),
    GrandTotals: { ...projection.GrandTotals },
    TotalInputRecords: projection.TotalInputRecords,
    OmittedFlsFields: [...projection.OmittedFlsFields],
  };
}

/**
 * Builds the pure L0 viewing helpers backed directly by `@memberjunction/viewing-core`.
 * Contains no host network calls or non-cloneable return values.
 */
export function BuildPureViewingUtilities(contextUser?: UserInfo | null): PureViewingUtilities {
  return {
    BuildFilterPills: (
      filter: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
      options?: SimpleFilterPillOptions,
    ): SimpleFilterPill[] => {
      const coreOptions: FilterPillAdapterOptions = {
        EntityInfo: options?.EntityInfo ?? null,
        User: contextUser ?? null,
        AllowedFields: toStringSet(options?.AllowedFields),
        DeniedFields: toStringSet(options?.DeniedFields),
        ResolveListName: options?.ResolveListName,
      };
      return FilterPillAdapter.ToPills(
        filter as ExtendedCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
        coreOptions,
      );
    },

    RemoveFilterPill: (
      filter: SimpleCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
      path: readonly number[],
    ): SimpleCompositeFilterDescriptor => {
      return FilterPillAdapter.RemovePill(
        filter as ExtendedCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
        path,
      ) as SimpleCompositeFilterDescriptor;
    },

    GroupForKanban: (
      records: readonly SimpleViewingRecord[],
      config: SimpleKanbanConfig,
      entityInfo?: EntityInfo | null,
    ): SimpleKanbanBoardProjection => {
      return KanbanGroupingEngine.Group(records, config, entityInfo, contextUser ?? null);
    },

    ResolveKanbanFields: (entityInfo: EntityInfo | null | undefined): SimpleViewingEntityFieldSummary[] => {
      return KanbanGroupingEngine.ResolveGroupableFields(entityInfo, contextUser ?? null).map((field) => ({
        Name: field.Name,
        DisplayName: field.DisplayNameOrName,
        TSType: field.TSType,
        Sequence: field.Sequence,
      }));
    },

    AggregateForPivot: (
      records: readonly SimpleViewingRecord[],
      config: SimplePivotConfig,
      entityInfo?: EntityInfo | null,
    ): SimplePivotTableProjection => {
      const projection = PivotAggregatorEngine.Build(records, config, entityInfo, contextUser ?? null);
      return serializePivotProjection(projection);
    },

    GenerateCardTemplate: (entityInfo: EntityInfo | null | undefined): SimpleCardTemplate | null => {
      return CardTemplateEngine.GenerateTemplate(entityInfo);
    },

    FormatFieldValue: (
      value: SimpleViewingFieldValue,
      field: EntityFieldInfo | SimpleViewingFieldDescriptor | null | undefined,
      options?: { friendlyDates?: boolean },
    ): string => {
      if (!field) {
        return value === null || value === undefined ? '' : String(value);
      }
      if (field instanceof EntityFieldInfo) {
        const typeLower = (field.Type ?? '').trim().toLowerCase();
        if (options?.friendlyDates && (typeLower === 'date' || typeLower === 'datetime' || typeLower === 'datetime2' || typeLower === 'datetimeoffset')) {
          return FieldFormatterCore.FormatDefaultDate(value, field, true);
        }
        return FieldFormatterCore.FormatDisplayValue(value, field);
      }
      if (value === null || value === undefined) {
        return '-';
      }
      const pseudoType = (field.Type ?? field.TSType ?? '').trim().toLowerCase();
      if (pseudoType === 'date' || pseudoType === 'datetime' || pseudoType === 'datetime2' || pseudoType === 'datetimeoffset') {
        return FieldFormatterCore.FormatDefaultDate(
          value,
          { Type: field.Type ?? 'datetime' } as Pick<EntityFieldInfo, 'Type'>,
          options?.friendlyDates ?? false,
        );
      }
      return String(value);
    },
  };
}

/**
 * Combines a {@link ViewingHostTransport} (in-realm or sandbox MessagePort RPC)
 * with `@memberjunction/viewing-core` pure helpers into a full {@link SimpleViewingUtilities}.
 */
export function CreateViewingUtilities(
  transport: ViewingHostTransport,
  contextUser?: UserInfo | null,
): SimpleViewingUtilities {
  const pure = BuildPureViewingUtilities(contextUser);
  return {
    ...pure,
    GetView: (selector: SimpleViewSelector | string) => transport.GetView(selector),
    ListViewsForEntity: (entityName: string) => transport.ListViewsForEntity(entityName),
    SearchViews: (queryOrParams: string | SimpleViewSearchParams) => transport.SearchViews(queryOrParams),
    ExecuteView: (params: SimpleExecuteViewParams) => transport.ExecuteView(params),
  };
}

/**
 * Structural subset of {@link MJUserViewEntityExtended} accepted by {@link SerializeUserViewEntity}.
 */
export interface ViewingUserViewSource {
  readonly ID: string;
  readonly Name: string;
  readonly Description?: string | null;
  readonly EntityID: string;
  readonly Entity?: string | null;
  readonly CategoryID?: string | null;
  readonly IsShared: boolean;
  readonly IsDefault: boolean;
  readonly UserID: string;
  readonly UserCanView: boolean;
  readonly UserCanEdit: boolean;
  readonly UserCanDelete: boolean;
  readonly FilterState?: string | null;
  readonly WhereClause?: string | null;
  readonly OrderByClause?: string | null;
  readonly GridState?: string | null;
  readonly DisplayState?: string | null;
  readonly ViewTypeID?: string | null;
  readonly SortState?: string | null;
  readonly AlternateBaseView?: string | null;
}

/**
 * Minimal metadata provider slice required by {@link CreateInRealmViewingTransport}.
 * Full `@memberjunction/core` `IMetadataProvider` instances satisfy this interface directly.
 */
export interface ViewingMetadataSource {
  readonly CurrentUser: UserInfo;
  readonly Entities: EntityInfo[];
  EntityByName: (entityName: string) => EntityInfo | undefined;
}

/**
 * Minimal RunView runner slice required by {@link CreateInRealmViewingTransport}.
 * Full `@memberjunction/core` `RunView` instances satisfy this interface directly.
 */
export interface ViewingRunViewSource {
  RunView: <T = SimpleViewingRecord>(params: RunViewParams, contextUser?: UserInfo) => Promise<{
    Success: boolean;
    Results: T[];
    UserViewRunID?: string;
    RowCount: number;
    TotalRowCount?: number;
    ExecutionTime: number;
    ErrorMessage: string;
  }>;
}

function popTrailingOrderWord(text: string): { rest: string; word: string } {
  const trimmed = text.trimEnd();
  let idx = trimmed.length;
  while (idx > 0 && !/\s/.test(trimmed[idx - 1]!)) {
    idx -= 1;
  }
  return {
    rest: trimmed.slice(0, idx).trimEnd(),
    word: trimmed.slice(idx),
  };
}

function stripOrderDirectionSuffix(term: string): string {
  let text = term.trim();
  const tail1 = popTrailingOrderWord(text);
  const w1 = tail1.word.toUpperCase();
  if ((w1 === 'FIRST' || w1 === 'LAST') && tail1.rest.length > 0) {
    const tail2 = popTrailingOrderWord(tail1.rest);
    if (tail2.word.toUpperCase() === 'NULLS' && tail2.rest.length > 0) {
      text = tail2.rest;
    }
  }
  const dirTail = popTrailingOrderWord(text);
  const dirWord = dirTail.word.toUpperCase();
  if ((dirWord === 'ASC' || dirWord === 'DESC') && dirTail.rest.length > 0) {
    text = dirTail.rest;
  }
  return text;
}

function splitTopLevelOrderByTerms(orderByClause: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let inBracket = false;
  let quoteChar: string | null = null;
  for (let i = 0; i < orderByClause.length; i++) {
    const ch = orderByClause[i]!;
    if (quoteChar) {
      if (ch === quoteChar) {
        if (orderByClause[i + 1] === quoteChar) {
          i += 1;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (inBracket) {
      if (ch === ']') {
        if (orderByClause[i + 1] === ']') {
          i += 1;
        } else {
          inBracket = false;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quoteChar = ch;
    } else if (ch === '[') {
      inBracket = true;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ',' && parenDepth === 0) {
      parts.push(orderByClause.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(orderByClause.slice(start));
  return parts;
}

/**
 * Extracts lowercased base column names already referenced in a SQL `ORDER BY` clause so
 * primary-key tiebreak columns can be appended without duplicating any column (SQL Server
 * rejects repeated columns in an `ORDER BY` list).
 */
function extractOrderedColumnNamesLower(orderByClause: string): Set<string> {
  const names = new Set<string>();
  for (const part of splitTopLevelOrderByTerms(orderByClause)) {
    const cleaned = stripOrderDirectionSuffix(part);
    if (!cleaned) continue;
    // Take the last dotted identifier segment (drops optional table/alias qualifier)
    const segments = cleaned.split('.');
    let col = (segments[segments.length - 1] ?? '').trim();
    if (col.startsWith('[') && col.endsWith(']')) {
      col = col.slice(1, -1).replace(/\]\]/g, ']');
    } else if (col.startsWith('"') && col.endsWith('"')) {
      col = col.slice(1, -1).replace(/""/g, '"');
    } else if (col.startsWith('`') && col.endsWith('`')) {
      col = col.slice(1, -1);
    }
    if (col.trim()) {
      names.add(col.trim().toLowerCase());
    }
  }
  return names;
}

function appendMissingPkClauses(
  orderByText: string,
  pkNames: readonly string[],
  dialect: 'mssql' | 'postgresql' = 'mssql',
): string {
  const trimmed = orderByText.trim();
  if (!trimmed || pkNames.length === 0) {
    return trimmed;
  }
  const existing = extractOrderedColumnNamesLower(trimmed);
  const extras: string[] = [];
  for (const pk of pkNames) {
    if (!existing.has(pk.toLowerCase())) {
      existing.add(pk.toLowerCase());
      const quoted =
        dialect === 'postgresql'
          ? `"${pk.replace(/"/g, '""')}" ASC`
          : `[${pk.replace(/\]/g, ']]')}] ASC`;
      extras.push(quoted);
    }
  }
  return extras.length > 0 ? `${trimmed}, ${extras.join(', ')}` : trimmed;
}

/**
 * Ensures any non-empty `OrderBy` (whether caller-supplied or inherited from a saved view's
 * `OrderByClause` / `SortState`) ends with the entity's non-denied primary-key columns so
 * SQL-paged fetches over tied sort values never skip or duplicate rows across pages.
 */
function appendEntityPrimaryKeyTiebreak(
  orderBy: string | PlatformSQL | undefined,
  entityInfo: EntityInfo,
  denied: ReadonlySet<string>,
): string | PlatformSQL | undefined {
  if (!orderBy) return orderBy;
  const pkNames: string[] = [];
  if (Array.isArray(entityInfo.PrimaryKeys)) {
    for (const pk of entityInfo.PrimaryKeys) {
      if (pk?.Name && !denied.has(pk.Name.trim().toLowerCase())) {
        pkNames.push(pk.Name);
      }
    }
  }
  if (pkNames.length === 0) return orderBy;

  if (typeof orderBy === 'string') {
    const updated = appendMissingPkClauses(orderBy, pkNames, 'mssql');
    return updated || undefined;
  }
  const updatedPlatform: PlatformSQL = {
    default: orderBy.default ? appendMissingPkClauses(orderBy.default, pkNames, 'mssql') : orderBy.default,
    ...(orderBy.sqlserver !== undefined ? { sqlserver: appendMissingPkClauses(orderBy.sqlserver, pkNames, 'mssql') } : {}),
    ...(orderBy.postgresql !== undefined ? { postgresql: appendMissingPkClauses(orderBy.postgresql, pkNames, 'postgresql') } : {}),
  };
  return updatedPlatform;
}

function findMatchingUserView(
  views: readonly MJUserViewEntityExtended[],
  selector: SimpleViewSelector,
  md: ViewingMetadataSource,
): MJUserViewEntityExtended | null {
  if (selector.viewId) {
    const byId = views.find((v) => UUIDsEqual(v.ID, selector.viewId));
    return byId ?? null;
  }
  if (!selector.viewName) {
    return null;
  }
  const targetName = selector.viewName.trim().toLowerCase();
  const targetEntity = selector.entityName ? md.EntityByName(selector.entityName) : undefined;

  for (const view of views) {
    if (view.Name.trim().toLowerCase() !== targetName) {
      continue;
    }
    if (targetEntity && !UUIDsEqual(view.EntityID, targetEntity.ID)) {
      continue;
    }
    if (selector.entityName && !targetEntity && view.Entity?.trim().toLowerCase() !== selector.entityName.trim().toLowerCase()) {
      continue;
    }
    return view;
  }
  return null;
}

/**
 * In-realm {@link ViewingHostTransport} backed by {@link UserViewEngine}, {@link ViewerQueryPlanner},
 * host Entity `CanRead`, `UserCanView`, and `GetEffectiveDeniedReadFields(user)` FLS projection (hidden declared columns included).
 */
export function CreateInRealmViewingTransport(
  md: ViewingMetadataSource,
  rv: ViewingRunViewSource,
): ViewingHostTransport {
  const currentUser = md.CurrentUser;

  const ensureEngineLoaded = async (): Promise<void> => {
    await UserViewEngine.Instance.Config(false, currentUser);
  };

  const resolveAccessibleView = async (
    rawSelector: SimpleViewSelector | string,
  ): Promise<{ view: MJUserViewEntityExtended | null; entity: EntityInfo | null }> => {
    await ensureEngineLoaded();
    const selector = normalizeSelector(rawSelector);
    const view = findMatchingUserView(UserViewEngine.Instance.AllViews, selector, md);
    if (!view || !view.UserCanView) {
      return { view: null, entity: null };
    }
    const entity = md.Entities.find((e) => UUIDsEqual(e.ID, view.EntityID)) ?? null;
    if (entity && currentUser) {
      const canRead = entity.GetUserPermisions(currentUser).CanRead;
      if (!canRead) {
        return { view: null, entity: null };
      }
    }
    return { view, entity };
  };

  return {
    GetView: async (rawSelector: SimpleViewSelector | string): Promise<SimpleUserViewInfo | null> => {
      const { view, entity } = await resolveAccessibleView(rawSelector);
      if (!view) {
        return null;
      }
      const denied = entity && currentUser ? entity.GetEffectiveDeniedReadFields(currentUser) : undefined;
      return SerializeUserViewEntity(view, denied);
    },

    ListViewsForEntity: async (entityName: string): Promise<SimpleUserViewInfo[]> => {
      await ensureEngineLoaded();
      const entity = md.EntityByName(entityName);
      if (!entity) {
        return [];
      }
      if (currentUser && !entity.GetUserPermisions(currentUser).CanRead) {
        return [];
      }
      const denied = currentUser ? entity.GetEffectiveDeniedReadFields(currentUser) : undefined;
      const accessible = UserViewEngine.Instance.GetAccessibleViewsForEntity(entity.ID);
      return accessible.map((v) => SerializeUserViewEntity(v, denied));
    },

    SearchViews: async (queryOrParams: string | SimpleViewSearchParams): Promise<SimpleUserViewInfo[]> => {
      await ensureEngineLoaded();
      const params: SimpleViewSearchParams =
        typeof queryOrParams === 'string' ? { searchText: queryOrParams } : queryOrParams;
      const needle = (params.searchText ?? '').trim().toLowerCase();
      const targetEntity = params.entityName ? md.EntityByName(params.entityName) : undefined;
      const entitiesById = IndexByUUID(md.Entities);
      const scored: Array<{ view: MJUserViewEntityExtended; entity: EntityInfo | null; score: number }> = [];

      for (const view of UserViewEngine.Instance.AllViews) {
        if (!view.UserCanView) {
          continue;
        }
        if (params.scope === 'mine' && currentUser && !UUIDsEqual(view.UserID, currentUser.ID)) {
          continue;
        }
        if (params.scope === 'shared' && !view.IsShared) {
          continue;
        }
        if (params.categoryId && !UUIDsEqual(view.CategoryID, params.categoryId)) {
          continue;
        }
        if (params.viewTypeId && !UUIDsEqual(view.ViewTypeID, params.viewTypeId)) {
          continue;
        }
        if (targetEntity && !UUIDsEqual(view.EntityID, targetEntity.ID)) {
          continue;
        }
        if (params.entityName && !targetEntity && (view.Entity ?? '').trim().toLowerCase() !== params.entityName.trim().toLowerCase()) {
          continue;
        }
        const entity = entitiesById.Get(view.EntityID) ?? null;
        if (entity && currentUser && !entity.GetUserPermisions(currentUser).CanRead) {
          continue;
        }

        let score = 1;
        if (needle.length > 0) {
          const name = view.Name.toLowerCase();
          const desc = (view.Description ?? '').toLowerCase();
          const entityLabel = (view.Entity ?? '').toLowerCase();
          if (name === needle) score = 100;
          else if (name.startsWith(needle)) score = 80;
          else if (name.includes(needle)) score = 60;
          else if (desc.includes(needle)) score = 35;
          else if (entityLabel.includes(needle)) score = 20;
          else score = 0;
        }
        if (score > 0) {
          scored.push({ view, entity, score });
        }
      }

      scored.sort((a, b) => b.score - a.score || a.view.Name.localeCompare(b.view.Name));
      const limited = typeof params.maxResults === 'number' && params.maxResults > 0
        ? scored.slice(0, params.maxResults)
        : scored;
      return limited.map(({ view, entity }) => {
        const denied = entity && currentUser ? entity.GetEffectiveDeniedReadFields(currentUser) : undefined;
        return SerializeUserViewEntity(view, denied);
      });
    },

    ExecuteView: async (params: SimpleExecuteViewParams): Promise<SimpleExecuteViewResult> => {
      const hasSelector = Boolean(params.viewId || params.viewName);
      let viewEntity: MJUserViewEntityExtended | null = null;
      let entityInfo: EntityInfo | null = null;

      if (hasSelector) {
        const resolved = await resolveAccessibleView({
          viewId: params.viewId,
          viewName: params.viewName,
          entityName: params.entityName,
        });
        viewEntity = resolved.view;
        entityInfo = resolved.entity;
        if (!viewEntity) {
          return {
            View: null,
            RunViewResult: {
              Success: false,
              Results: [],
              RowCount: 0,
              TotalRowCount: 0,
              ExecutionTime: 0,
              ErrorMessage: 'Requested User View was not found or is not accessible to the current user.',
            },
            TotalRowCount: 0,
            EffectiveFilter: null,
          };
        }
      }

      if (!entityInfo && params.entityName) {
        entityInfo = md.EntityByName(params.entityName) ?? null;
      }
      if (!entityInfo) {
        return {
          View: null,
          RunViewResult: {
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: `Entity "${params.entityName ?? ''}" was not found in metadata.`,
          },
          TotalRowCount: 0,
          EffectiveFilter: null,
        };
      }

      if (currentUser && !entityInfo.GetUserPermisions(currentUser).CanRead) {
        return {
          View: null,
          RunViewResult: {
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: `Current user does not have Read permission on entity "${entityInfo.Name}".`,
          },
          TotalRowCount: 0,
          EffectiveFilter: null,
        };
      }

      const denied = currentUser ? entityInfo.GetEffectiveDeniedReadFields(currentUser) : new Set<string>();
      const requestedFields = Array.isArray(params.fields)
        ? params.fields.filter((f) => !denied.has(f.trim().toLowerCase()))
        : undefined;

      const plan = ViewerQueryPlanner.Plan({
        EntityInfo: entityInfo,
        User: currentUser ?? undefined,
        ViewEntity: viewEntity,
        AlternateBaseView: params.alternateBaseView ?? null,
        HostColumnFields: requestedFields ?? null,
        DraftFilter: params.draftFilter as ExtendedCompositeFilterDescriptor | CompositeFilterDescriptor | null | undefined,
        ExtraFilter: params.extraFilter ?? null,
        ReplaceViewWhereClause: params.replaceViewWhereClause,
        OrderBy: params.orderBy ?? null,
        UserSearchString: params.userSearchString ?? null,
        MaxRows: params.maxRows,
        StartRow: params.startRow,
        DeniedReadFields: denied,
      });

      const resolvedOrderBy = appendEntityPrimaryKeyTiebreak(plan.DataParams.OrderBy, entityInfo, denied);
      const runParams: RunViewParams = {
        ...plan.DataParams,
        SkipTotalRowCount: false,
        ...(resolvedOrderBy !== undefined ? { OrderBy: resolvedOrderBy } : {}),
        ResultType: 'simple',
        CacheLocal: params.cacheLocal ?? plan.DataParams.CacheLocal,
        IgnoreMaxRows: params.ignoreMaxRows ?? plan.DataParams.IgnoreMaxRows,
      };

      const rawResult = await rv.RunView<SimpleViewingRecord>(runParams, currentUser);
      const projectedRows = currentUser && rawResult.Success && Array.isArray(rawResult.Results)
        ? ProjectEntityValueRowsForUser(
            md as IMetadataProvider,
            entityInfo,
            rawResult.Results,
            currentUser,
          ) ?? []
        : rawResult.Results ?? [];
      const sanitizedRows: SimpleViewingRecord[] = Array.isArray(projectedRows)
        ? projectedRows.map((row) => OmitDeniedFieldKeys(row, denied))
        : [];

      const sanitizedResult = {
        ...rawResult,
        Results: sanitizedRows,
      };

      const serializedView = viewEntity ? SerializeUserViewEntity(viewEntity, denied) : null;
      const effectiveFilter = params.replaceViewWhereClause
        ? (params.draftFilter ?? null)
        : (params.draftFilter ?? serializedView?.FilterState ?? null);
      return {
        View: serializedView,
        RunViewResult: sanitizedResult,
        TotalRowCount: sanitizedResult.TotalRowCount ?? sanitizedRows.length,
        EffectiveFilter: effectiveFilter,
      };
    },
  };
}
