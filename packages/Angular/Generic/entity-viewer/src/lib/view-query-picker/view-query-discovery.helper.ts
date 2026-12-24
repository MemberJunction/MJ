import type {
  EntityInfo,
  EntitySearchResult,
  IMetadataProvider,
  SearchEntityParams,
  UserInfo,
} from '@memberjunction/core';
import { MJQueryEntity, ResourcePermissionEngine } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  FindViewTypeConfigEntry,
  NormalizeBuiltInViewTypeName,
  ResolveViewTypePreviewMotif,
  type BuiltInViewTypeName,
  type ViewTypeConfiguration,
} from '@memberjunction/viewing-core';

/** Discriminated kind for items surfaced by `<mj-view-query-picker>`. */
export type ViewQueryItemKind = 'view' | 'query';

/** Scope filter values supported by `<mj-view-query-picker>`. */
export type ViewQueryPickerScope = 'all' | 'my-views' | 'shared-views' | 'approved-queries';

/** Signal provenance for a matched picker item during search. */
export type ViewQueryMatchType = 'none' | 'lexical' | 'semantic' | 'hybrid';

/** Default RRF smoothing constant (`k = 60` per Cormack, Clarke & Buettcher, 2009). */
export const DEFAULT_RRF_K = 60; // Standard reciprocal-rank fusion smoothing constant

/** Default maximum number of semantic candidates requested per entity document. */
export const DEFAULT_SEMANTIC_TOP_K = 30; // Enough headroom before strict permission intersection

/** Default lexical ranking weight in reciprocal-rank fusion. */
export const DEFAULT_LEXICAL_WEIGHT = 1.0; // Balanced lexical baseline in RRF

/** Default semantic ranking weight in reciprocal-rank fusion. */
export const DEFAULT_SEMANTIC_WEIGHT = 1.15; // Slight boost so conceptual matches surface well

/** Minimum cosine similarity score required for a vector-only hit to enter results. */
export const DEFAULT_MIN_SEMANTIC_SCORE = 0.25; // Filters unrelated noise from dense vector recall

/** Name of the seeded `MJ: Resource Types` row governing `MJ: User Views` access. */
export const USER_VIEWS_RESOURCE_TYPE_NAME = 'User Views';

/** Exact entity name for User Views (`MJ: User Views`). */
export const USER_VIEWS_ENTITY_NAME = 'MJ: User Views';

/** Exact entity name for Queries (`MJ: Queries`). */
export const QUERIES_ENTITY_NAME = 'MJ: Queries';

/** Minimal shape for a `MJ: User Views` record evaluated by permission filtering and mapping. */
export interface ViewQueryUserViewInput {
  ID: string;
  Name: string;
  UserID?: string | null;
  EntityID?: string | null;
  Entity?: string | null;
  CategoryID?: string | null;
  Category?: string | null;
  ViewTypeID?: string | null;
  Description?: string | null;
  IsShared?: boolean | null;
  IsDefault?: boolean | null;
  DisplayState?: string | null;
  SmartFilterPrompt?: string | null;
}

/** Minimal shape for a `MJ: Queries` record evaluated by permission filtering and mapping. */
export interface ViewQueryQueryInput {
  ID: string;
  Name: string;
  Status?: MJQueryEntity['Status'] | string | null;
  CategoryID?: string | null;
  Category?: string | null;
  ViewTypeID?: string | null;
  Description?: string | null;
  UserQuestion?: string | null;
  DisplayState?: string | null;
  UserHasRunPermissions: (user: UserInfo) => boolean;
}

/** Minimal shape for an `MJ: View Types` metadata row used for preview motif resolution. */
export interface ViewQueryViewTypeInput {
  ID: string;
  Name: string;
  DisplayName?: string | null;
  Icon?: string | null;
  Configuration?: ViewTypeConfiguration | string | null;
}

/** Minimal shape for a category lookup row (`MJ: User View Categories` or `MJ: Query Categories`). */
export interface ViewQueryCategoryInput {
  ID: string;
  Name: string;
}

/** Minimal contract over `ResourcePermissionEngine` so tests can inject deterministic doubles. */
export interface ResourcePermissionEvaluator {
  ResourceTypeIdByName?: (name: string | null | undefined) => string | null;
  ResourceTypes?: ReadonlyArray<{ ID: string; Name?: string | null; Entity?: string | null }>;
  GetUserResourcePermissionLevel: (
    resourceTypeID: string,
    resourceRecordID: string,
    user: UserInfo,
  ) => 'View' | 'Edit' | 'Owner' | null;
}

/** Minimal metadata lookup contract for verifying entity `Read` permissions. */
export interface EntityReadPermissionProvider {
  EntityByID?: (id: string) => EntityInfo | undefined;
  EntityByName?: (name: string) => EntityInfo | undefined;
}

/** Options controlling query visibility filtering. */
export interface QueryAccessFilterOptions {
  /** When `true`, admins may include non-`Approved` queries that still pass `UserHasRunPermissions`. */
  IncludeNonApprovedQueries?: boolean;
}

/** Normalized, permission-verified item rendered in `<mj-view-query-picker>`. */
export interface ViewQueryPickerItem {
  Id: string;
  Kind: ViewQueryItemKind;
  Name: string;
  Description: string;
  EntityId: string | null;
  EntityName: string;
  CategoryId: string | null;
  CategoryName: string;
  ViewTypeId: string | null;
  ViewTypeName: BuiltInViewTypeName;
  ViewTypeDisplayName: string;
  PreviewBadgeLabel: string;
  PreviewSubtypeLabel?: string;
  PreviewSvg: string;
  Icon: string;
  IsOwned: boolean;
  IsShared: boolean;
  Status?: MJQueryEntity['Status'] | string;
  SmartFilterPrompt?: string;
  UserQuestion?: string;
  SearchText: string;
  MatchType: ViewQueryMatchType;
  MatchScore: number;
  SemanticScore?: number;
}

/** Facet filter values applied alongside free-text hybrid search. */
export interface ViewQueryPickerFilters {
  Entity?: string;
  Category?: string;
  ViewType?: string;
  Scope?: ViewQueryPickerScope;
}

/** Options for pure reciprocal-rank fusion merging of local lexical and remote semantic hits. */
export interface HybridRRFMergeOptions {
  RrfK?: number;
  LexicalWeight?: number;
  SemanticWeight?: number;
  MinSemanticScore?: number;
}

/** Options for executing debounced hybrid search via `Provider.SearchEntity`. */
export interface HybridViewQuerySearchOptions extends HybridRRFMergeOptions {
  Provider?: IMetadataProvider | null;
  CurrentUser?: UserInfo | null;
  EnableSemantic?: boolean;
  TopK?: number;
  SearchViews?: boolean;
  SearchQueries?: boolean;
}

/** Result returned by {@link MergeHybridPickerSearchRRF} and {@link RunHybridViewQuerySearch}. */
export interface HybridViewQuerySearchResult {
  Items: ViewQueryPickerItem[];
  SemanticHitCount: number;
  LexicalHitCount: number;
  HybridHitCount: number;
  UsedRemoteSemantic: boolean;
  FallbackReason: 'none' | 'empty-query' | 'disabled' | 'no-provider' | 'no-remote-hits' | 'provider-error';
}

interface SearchEntityProviderLike {
  SearchEntity: (params: SearchEntityParams) => Promise<EntitySearchResult[]>;
  CurrentUser?: UserInfo;
}

/** Complete ordered list of all 13 built-in ViewType names. */
export const ALL_BUILT_IN_VIEW_TYPE_NAMES: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

/** Returns the Font Awesome icon class for any of the 13 built-in ViewTypes. */
export function GetIconForViewType(viewTypeName: BuiltInViewTypeName): string {
  switch (viewTypeName) {
    case 'Cards':
      return 'fa-solid fa-grip';
    case 'Kanban':
      return 'fa-solid fa-columns';
    case 'Chart':
      return 'fa-solid fa-chart-column';
    case 'Pivot':
      return 'fa-solid fa-table-cells';
    case 'Timeline':
      return 'fa-solid fa-timeline';
    case 'Gantt':
      return 'fa-solid fa-chart-gantt';
    case 'Calendar':
      return 'fa-solid fa-calendar-days';
    case 'Map':
      return 'fa-solid fa-map-location-dot';
    case 'Cluster':
      return 'fa-solid fa-diagram-project';
    case 'TagCloud':
      return 'fa-solid fa-tags';
    case 'Graph':
      return 'fa-solid fa-circle-nodes';
    case 'Hierarchy':
      return 'fa-solid fa-sitemap';
    case 'Grid':
    default:
      return 'fa-solid fa-table';
  }
}

/**
 * Resolves the `'User Views'` resource type ID from `MJ: Resource Types` metadata.
 * Matches `Name === 'User Views'` first and falls back to `Entity === 'MJ: User Views'`.
 */
export function ResolveUserViewsResourceTypeId(
  permissionEngine: ResourcePermissionEvaluator | null | undefined,
): string | null {
  if (!permissionEngine) {
    return null;
  }
  if (typeof permissionEngine.ResourceTypeIdByName === 'function') {
    const byName = permissionEngine.ResourceTypeIdByName(USER_VIEWS_RESOURCE_TYPE_NAME);
    if (byName) {
      return byName;
    }
  }
  const rt = permissionEngine.ResourceTypes?.find(
    (entry) =>
      entry.Name?.trim().toLowerCase() === USER_VIEWS_RESOURCE_TYPE_NAME.toLowerCase() ||
      entry.Entity?.trim().toLowerCase() === USER_VIEWS_ENTITY_NAME.toLowerCase(),
  );
  return rt?.ID ?? null;
}

/** Checks whether `currentUser` holds entity `Read` permission for a view's target entity. */
export function UserHasEntityReadPermission(
  view: Pick<ViewQueryUserViewInput, 'EntityID' | 'Entity'>,
  currentUser: UserInfo | null | undefined,
  metadataProvider: EntityReadPermissionProvider | null | undefined,
): boolean {
  if (!currentUser || !metadataProvider) {
    return false;
  }
  const entityInfo = resolveEntityInfo(view, metadataProvider);
  if (!entityInfo) {
    return false;
  }
  const perms = entityInfo.GetUserPermisions(currentUser);
  return Boolean(perms?.CanRead);
}

/**
 * Strict permission gate for `MJ: User Views`:
 * - Fails closed when `currentUser` is absent.
 * - Requires entity `Read` permission (`EntityInfo.GetUserPermisions(currentUser).CanRead`).
 * - Requires **either**:
 *   - Owner (`UUIDsEqual(view.UserID, currentUser.ID)`), **OR**
 *   - `view.IsShared === true` **AND** approved `MJ: Resource Permissions` grant via
 *     `ResourcePermissionEngine` (`ResourceType = 'User Views'`).
 */
export function CanUserAccessUserView(
  view: ViewQueryUserViewInput,
  currentUser: UserInfo | null | undefined,
  permissionEngine: ResourcePermissionEvaluator | null | undefined,
  metadataProvider: EntityReadPermissionProvider | null | undefined,
): boolean {
  if (!currentUser?.ID) {
    return false;
  }
  if (!UserHasEntityReadPermission(view, currentUser, metadataProvider)) {
    return false;
  }
  if (view.UserID && UUIDsEqual(view.UserID, currentUser.ID)) {
    return true;
  }
  if (view.IsShared !== true) {
    return false;
  }
  const resourceTypeId = ResolveUserViewsResourceTypeId(permissionEngine);
  if (!resourceTypeId || !permissionEngine) {
    return false;
  }
  const level = permissionEngine.GetUserResourcePermissionLevel(resourceTypeId, view.ID, currentUser);
  return level === 'View' || level === 'Edit' || level === 'Owner';
}

/**
 * Strict permission gate for `MJ: Queries`:
 * - Fails closed when `currentUser` is absent.
 * - Requires `Status === 'Approved'` unless `options.IncludeNonApprovedQueries` is `true`.
 * - Requires `query.UserHasRunPermissions(currentUser) === true`.
 */
export function CanUserAccessQuery(
  query: ViewQueryQueryInput,
  currentUser: UserInfo | null | undefined,
  options: QueryAccessFilterOptions = {},
): boolean {
  if (!currentUser?.ID) {
    return false;
  }
  if (!options.IncludeNonApprovedQueries && query.Status !== 'Approved') {
    return false;
  }
  if (typeof query.UserHasRunPermissions !== 'function') {
    return false;
  }
  return query.UserHasRunPermissions(currentUser) === true;
}

/** Filters raw `MJ: User Views` records down to views `currentUser` is strictly permitted to see. */
export function FilterAuthorizedUserViews<T extends ViewQueryUserViewInput>(
  views: readonly T[],
  currentUser: UserInfo | null | undefined,
  permissionEngine: ResourcePermissionEvaluator | null | undefined,
  metadataProvider: EntityReadPermissionProvider | null | undefined,
): T[] {
  if (!currentUser?.ID || views.length === 0) {
    return [];
  }
  return views.filter((view) => CanUserAccessUserView(view, currentUser, permissionEngine, metadataProvider));
}

/** Filters raw `MJ: Queries` records down to queries `currentUser` is strictly permitted to run. */
export function FilterAuthorizedQueries<T extends ViewQueryQueryInput>(
  queries: readonly T[],
  currentUser: UserInfo | null | undefined,
  options: QueryAccessFilterOptions = {},
): T[] {
  if (!currentUser?.ID || queries.length === 0) {
    return [];
  }
  return queries.filter((query) => CanUserAccessQuery(query, currentUser, options));
}

/**
 * Builds normalized picker items from **already permission-filtered** views and queries,
 * resolving 13-modality ViewType preview motif badges (e.g. `Chart · Donut`, `Gantt`, `Map · Choropleth`).
 */
export function BuildViewQueryPickerItems(
  views: readonly ViewQueryUserViewInput[],
  queries: readonly ViewQueryQueryInput[],
  viewTypes: readonly ViewQueryViewTypeInput[],
  viewCategories: readonly ViewQueryCategoryInput[],
  queryCategories: readonly ViewQueryCategoryInput[],
  currentUser: UserInfo | null | undefined,
  metadataProvider: EntityReadPermissionProvider | null | undefined,
): ViewQueryPickerItem[] {
  const viewTypeMap = indexByNormalizedId(viewTypes);
  const viewCatMap = indexByNormalizedId(viewCategories);
  const queryCatMap = indexByNormalizedId(queryCategories);

  const viewItems = views.map((v) => mapViewItem(v, viewTypeMap, viewCatMap, currentUser, metadataProvider));
  const queryItems = queries.map((q) => mapQueryItem(q, viewTypeMap, queryCatMap));
  return [...viewItems, ...queryItems];
}

/** Filters picker items by scope, entity, category, and ViewType facets. */
export function ApplyPickerFacetFilters(
  items: readonly ViewQueryPickerItem[],
  filters: ViewQueryPickerFilters,
): ViewQueryPickerItem[] {
  const entityTarget = filters.Entity?.trim().toLowerCase() ?? '';
  const categoryTarget = filters.Category?.trim().toLowerCase() ?? '';
  const viewTypeTarget = filters.ViewType?.trim().toLowerCase() ?? '';
  const scope = filters.Scope ?? 'all';

  return items.filter((item) => {
    if (!matchesScope(item, scope)) {
      return false;
    }
    if (entityTarget && item.EntityName.trim().toLowerCase() !== entityTarget) {
      return false;
    }
    if (categoryTarget && item.CategoryName.trim().toLowerCase() !== categoryTarget) {
      return false;
    }
    if (viewTypeTarget && item.ViewTypeName.toLowerCase() !== viewTypeTarget) {
      return false;
    }
    return true;
  });
}

/** Instant local keyword match ranked deterministically for immediate feedback and RRF input. */
export function FilterPickerItemsLocally(
  items: readonly ViewQueryPickerItem[],
  searchText: string,
): ViewQueryPickerItem[] {
  const trimmed = searchText.trim().toLowerCase();
  if (!trimmed) {
    return items.map((item) => ({ ...item, MatchType: 'none', MatchScore: 0, SemanticScore: undefined }));
  }

  const tokens = trimmed.split(/\s+/).filter((t) => t.length > 0);
  const scored: ViewQueryPickerItem[] = [];

  for (const item of items) {
    const score = computeLexicalScore(item, trimmed, tokens);
    if (score > 0) {
      scored.push({
        ...item,
        MatchType: 'lexical',
        MatchScore: score,
        SemanticScore: undefined,
      });
    }
  }

  return scored.sort((a, b) => b.MatchScore - a.MatchScore || compareNames(a.Name, b.Name));
}

/**
 * Merges instant local keyword rankings with remote vector `SearchEntity` rankings using
 * **Reciprocal-Rank Fusion** (`sum(weight / (k + rank))`), strictly intersecting remote IDs
 * against `authorizedItems` so unauthorized records can never leak from the vector index.
 */
export function MergeHybridPickerSearchRRF(
  authorizedItems: readonly ViewQueryPickerItem[],
  searchText: string,
  viewRemoteResults: readonly EntitySearchResult[],
  queryRemoteResults: readonly EntitySearchResult[],
  options: HybridRRFMergeOptions = {},
): HybridViewQuerySearchResult {
  const trimmed = searchText.trim();
  if (!trimmed) {
    return {
      Items: authorizedItems.map((i) => ({ ...i, MatchType: 'none', MatchScore: 0, SemanticScore: undefined })),
      SemanticHitCount: 0,
      LexicalHitCount: 0,
      HybridHitCount: 0,
      UsedRemoteSemantic: false,
      FallbackReason: 'empty-query',
    };
  }

  const rrfK = options.RrfK ?? DEFAULT_RRF_K;
  const lexicalWeight = options.LexicalWeight ?? DEFAULT_LEXICAL_WEIGHT;
  const semanticWeight = options.SemanticWeight ?? DEFAULT_SEMANTIC_WEIGHT;
  const minSemanticScore = options.MinSemanticScore ?? DEFAULT_MIN_SEMANTIC_SCORE;

  const authorizedViews = new UUIDMap<ViewQueryPickerItem>();
  const authorizedQueries = new UUIDMap<ViewQueryPickerItem>();
  for (const item of authorizedItems) {
    if (item.Kind === 'view') {
      authorizedViews.Set(item.Id, item);
    } else {
      authorizedQueries.Set(item.Id, item);
    }
  }

  const localRanked = FilterPickerItemsLocally(authorizedItems, trimmed);
  const scores = new Map<string, { item: ViewQueryPickerItem; rrf: number; hasLex: boolean; hasSem: boolean; semScore?: number }>();

  localRanked.forEach((item, index) => {
    const key = pickerItemKey(item);
    scores.set(key, {
      item,
      rrf: lexicalWeight / (rrfK + index + 1),
      hasLex: true,
      hasSem: false,
    });
  });

  const mergeOpts: Required<HybridRRFMergeOptions> = {
    RrfK: rrfK,
    LexicalWeight: lexicalWeight,
    SemanticWeight: semanticWeight,
    MinSemanticScore: minSemanticScore,
  };
  const usedViewSem = foldRemoteRanking(viewRemoteResults, authorizedViews, scores, mergeOpts);
  const usedQuerySem = foldRemoteRanking(queryRemoteResults, authorizedQueries, scores, mergeOpts);
  const usedRemoteSemantic = usedViewSem || usedQuerySem;

  const merged = Array.from(scores.values())
    .map((entry): ViewQueryPickerItem => ({
      ...entry.item,
      MatchType: entry.hasLex && entry.hasSem ? 'hybrid' : entry.hasSem ? 'semantic' : 'lexical',
      MatchScore: entry.rrf,
      ...(entry.semScore !== undefined ? { SemanticScore: entry.semScore } : {}),
    }))
    .sort((a, b) => b.MatchScore - a.MatchScore || compareNames(a.Name, b.Name));

  return summarizeSearchResult(merged, usedRemoteSemantic, usedRemoteSemantic ? 'none' : 'no-remote-hits');
}

/**
 * Executes debounced hybrid search across `'MJ: User Views'` and `'MJ: Queries'` via
 * `Provider.SearchEntity` (`minScore: 0` so RRF scores aren't pre-filtered) and blends with
 * local lexical matches via {@link MergeHybridPickerSearchRRF}. Fails soft to local lexical search.
 */
export async function RunHybridViewQuerySearch(
  authorizedItems: readonly ViewQueryPickerItem[],
  searchText: string,
  options: HybridViewQuerySearchOptions = {},
): Promise<HybridViewQuerySearchResult> {
  const trimmed = searchText.trim();
  if (!trimmed) {
    return MergeHybridPickerSearchRRF(authorizedItems, '', [], [], options);
  }

  const localFallback = (reason: HybridViewQuerySearchResult['FallbackReason']): HybridViewQuerySearchResult => {
    const items = FilterPickerItemsLocally(authorizedItems, trimmed);
    return summarizeSearchResult(items, false, reason);
  };

  if (options.EnableSemantic === false) {
    return localFallback('disabled');
  }

  const provider = asSearchEntityProvider(options.Provider);
  if (!provider) {
    return localFallback('no-provider');
  }

  const topK = options.TopK ?? DEFAULT_SEMANTIC_TOP_K;
  const contextUser = options.CurrentUser ?? provider.CurrentUser;
  const buildParams = (entityName: string): SearchEntityParams => ({
    entityName,
    searchText: trimmed,
    options: {
      mode: 'hybrid',
      topK,
      minScore: 0, // Hybrid SearchEntity returns RRF scores; semantic floor is applied post-intersection
      weights: {
        lexical: options.LexicalWeight ?? DEFAULT_LEXICAL_WEIGHT,
        semantic: options.SemanticWeight ?? DEFAULT_SEMANTIC_WEIGHT,
      },
      ...(contextUser ? { contextUser } : {}),
    },
  });

  try {
    const [viewRes, queryRes] = await Promise.all([
      options.SearchViews !== false ? safeSearchEntity(provider, buildParams(USER_VIEWS_ENTITY_NAME)) : Promise.resolve([]),
      options.SearchQueries !== false ? safeSearchEntity(provider, buildParams(QUERIES_ENTITY_NAME)) : Promise.resolve([]),
    ]);
    if (viewRes.length === 0 && queryRes.length === 0) {
      return localFallback('no-remote-hits');
    }
    return MergeHybridPickerSearchRRF(authorizedItems, trimmed, viewRes, queryRes, options);
  } catch {
    return localFallback('provider-error');
  }
}

/** Resolves the per-provider `ResourcePermissionEngine` instance safely. */
export function GetResourcePermissionEngineForProvider(
  provider: IMetadataProvider | null | undefined,
): ResourcePermissionEngine {
  if (provider && typeof ResourcePermissionEngine.GetProviderInstance === 'function') {
    return ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
      provider,
      ResourcePermissionEngine,
    ) as ResourcePermissionEngine;
  }
  return ResourcePermissionEngine.Instance;
}

/** Collects sorted unique facet options from picker items. */
export function ExtractFacetOptions(
  items: readonly ViewQueryPickerItem[],
  selector: (item: ViewQueryPickerItem) => string,
): string[] {
  const unique = new Set<string>();
  for (const item of items) {
    const value = selector(item).trim();
    if (value) {
      unique.add(value);
    }
  }
  return Array.from(unique).sort(compareNames);
}

// ─── Private Helpers ──────────────────────────────────────────────────────────

function resolveEntityInfo(
  view: Pick<ViewQueryUserViewInput, 'EntityID' | 'Entity'>,
  provider: EntityReadPermissionProvider,
): EntityInfo | undefined {
  if (view.EntityID && typeof provider.EntityByID === 'function') {
    const byId = provider.EntityByID(view.EntityID);
    if (byId) {
      return byId;
    }
  }
  if (view.Entity && typeof provider.EntityByName === 'function') {
    return provider.EntityByName(view.Entity);
  }
  return undefined;
}

function indexByNormalizedId<T extends { ID: string }>(rows: readonly T[]): UUIDMap<T> {
  const map = new UUIDMap<T>();
  for (const row of rows) {
    if (row.ID) {
      map.Set(row.ID, row);
    }
  }
  return map;
}

function parseDisplayConfiguration(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function resolveMotif(
  viewType: ViewQueryViewTypeInput | undefined,
  displayStateRaw: string | null | undefined,
): {
  viewTypeName: BuiltInViewTypeName;
  displayName: string;
  badgeLabel: string;
  subtypeLabel?: string;
  previewSvg: string;
  icon: string;
} {
  const viewTypeName: BuiltInViewTypeName = NormalizeBuiltInViewTypeName(viewType?.Name) ?? 'Grid';
  const displayName = (viewType?.DisplayName || viewTypeName).trim() || viewTypeName;
  const displayState = parseDisplayConfiguration(displayStateRaw);
  const rawViewTypeConfigs = displayState ? (displayState['viewTypeConfigs'] ?? displayState) : null;
  const configEntry = viewType?.ID ? FindViewTypeConfigEntry(rawViewTypeConfigs, viewType.ID) : null;
  const savedConfig = configEntry?.config && typeof configEntry.config === 'object'
    ? (configEntry.config as Readonly<Record<string, unknown>>)
    : null;
  const resolved = ResolveViewTypePreviewMotif(viewTypeName, displayName, viewType?.Configuration, savedConfig);
  return {
    viewTypeName,
    displayName,
    badgeLabel: resolved.BadgeLabel,
    subtypeLabel: resolved.SubtypeLabel,
    previewSvg: resolved.PreviewSvg,
    icon: viewType?.Icon?.trim() || GetIconForViewType(viewTypeName),
  };
}

function mapViewItem(
  view: ViewQueryUserViewInput,
  viewTypeMap: UUIDMap<ViewQueryViewTypeInput>,
  categoryMap: UUIDMap<ViewQueryCategoryInput>,
  currentUser: UserInfo | null | undefined,
  metadataProvider: EntityReadPermissionProvider | null | undefined,
): ViewQueryPickerItem {
  const entityInfo = metadataProvider ? resolveEntityInfo(view, metadataProvider) : undefined;
  const entityName = entityInfo?.Name || view.Entity || '';
  const categoryName = (view.CategoryID ? categoryMap.Get(view.CategoryID)?.Name : undefined) || view.Category || '';
  const viewType = view.ViewTypeID ? viewTypeMap.Get(view.ViewTypeID) : undefined;
  const motif = resolveMotif(viewType, view.DisplayState);
  const isOwned = Boolean(currentUser?.ID && view.UserID && UUIDsEqual(view.UserID, currentUser.ID));
  const description = view.Description?.trim() || '';
  const smartFilterPrompt = view.SmartFilterPrompt?.trim() || undefined;

  return {
    Id: view.ID,
    Kind: 'view',
    Name: view.Name,
    Description: description,
    EntityId: view.EntityID ?? entityInfo?.ID ?? null,
    EntityName: entityName,
    CategoryId: view.CategoryID ?? null,
    CategoryName: categoryName,
    ViewTypeId: view.ViewTypeID ?? null,
    ViewTypeName: motif.viewTypeName,
    ViewTypeDisplayName: motif.displayName,
    PreviewBadgeLabel: motif.badgeLabel,
    PreviewSubtypeLabel: motif.subtypeLabel,
    PreviewSvg: motif.previewSvg,
    Icon: motif.icon,
    IsOwned: isOwned,
    IsShared: view.IsShared === true,
    SmartFilterPrompt: smartFilterPrompt,
    SearchText: [view.Name, description, entityName, categoryName, motif.badgeLabel, smartFilterPrompt ?? '']
      .join(' ')
      .toLowerCase(),
    MatchType: 'none',
    MatchScore: 0,
  };
}

function mapQueryItem(
  query: ViewQueryQueryInput,
  viewTypeMap: UUIDMap<ViewQueryViewTypeInput>,
  categoryMap: UUIDMap<ViewQueryCategoryInput>,
): ViewQueryPickerItem {
  const categoryName = (query.CategoryID ? categoryMap.Get(query.CategoryID)?.Name : undefined) || query.Category || '';
  const viewType = query.ViewTypeID ? viewTypeMap.Get(query.ViewTypeID) : undefined;
  const motif = resolveMotif(viewType, query.DisplayState);
  const description = query.Description?.trim() || '';
  const userQuestion = query.UserQuestion?.trim() || undefined;

  return {
    Id: query.ID,
    Kind: 'query',
    Name: query.Name,
    Description: description,
    EntityId: null,
    EntityName: '',
    CategoryId: query.CategoryID ?? null,
    CategoryName: categoryName,
    ViewTypeId: query.ViewTypeID ?? null,
    ViewTypeName: motif.viewTypeName,
    ViewTypeDisplayName: motif.displayName,
    PreviewBadgeLabel: motif.badgeLabel,
    PreviewSubtypeLabel: motif.subtypeLabel,
    PreviewSvg: motif.previewSvg,
    Icon: motif.icon,
    IsOwned: false,
    IsShared: true,
    Status: query.Status ?? undefined,
    UserQuestion: userQuestion,
    SearchText: [query.Name, description, categoryName, motif.badgeLabel, userQuestion ?? '']
      .join(' ')
      .toLowerCase(),
    MatchType: 'none',
    MatchScore: 0,
  };
}

function matchesScope(item: ViewQueryPickerItem, scope: ViewQueryPickerScope): boolean {
  switch (scope) {
    case 'my-views':
      return item.Kind === 'view' && item.IsOwned;
    case 'shared-views':
      return item.Kind === 'view' && !item.IsOwned && item.IsShared;
    case 'approved-queries':
      return item.Kind === 'query';
    case 'all':
    default:
      return true;
  }
}

function computeLexicalScore(item: ViewQueryPickerItem, fullQuery: string, tokens: readonly string[]): number {
  const name = item.Name.toLowerCase();
  if (name === fullQuery) {
    return 100;
  }
  if (name.startsWith(fullQuery)) {
    return 80;
  }
  if (name.includes(fullQuery)) {
    return 60;
  }
  if (item.SearchText.includes(fullQuery)) {
    return 40;
  }
  let hits = 0;
  for (const token of tokens) {
    if (item.SearchText.includes(token)) {
      hits++;
    }
  }
  return hits === tokens.length && hits > 0 ? 25 + hits : 0;
}

function foldRemoteRanking(
  remoteResults: readonly EntitySearchResult[],
  authorizedById: UUIDMap<ViewQueryPickerItem>,
  scores: Map<string, { item: ViewQueryPickerItem; rrf: number; hasLex: boolean; hasSem: boolean; semScore?: number }>,
  cfg: Required<HybridRRFMergeOptions>,
): boolean {
  const eligible = filterEligibleRemoteResults(remoteResults, authorizedById, cfg.MinSemanticScore);
  let usedSemantic = false;

  eligible.forEach((entry, rankIndex) => {
    const key = pickerItemKey(entry.item);
    const contribution = entry.hasSem
      ? cfg.SemanticWeight / (cfg.RrfK + rankIndex + 1)
      : cfg.LexicalWeight / (cfg.RrfK + rankIndex + 1);
    const existing = scores.get(key);
    if (existing) {
      existing.rrf += contribution;
      existing.hasLex = existing.hasLex || entry.hasLex;
      existing.hasSem = existing.hasSem || entry.hasSem;
      if (entry.semScore !== undefined) {
        existing.semScore = entry.semScore;
      }
    } else {
      scores.set(key, {
        item: entry.item,
        rrf: contribution,
        hasLex: entry.hasLex,
        hasSem: entry.hasSem,
        ...(entry.semScore !== undefined ? { semScore: entry.semScore } : {}),
      });
    }
    usedSemantic = true;
  });

  return usedSemantic;
}

function filterEligibleRemoteResults(
  remoteResults: readonly EntitySearchResult[],
  authorizedById: UUIDMap<ViewQueryPickerItem>,
  minSemanticScore: number,
): Array<{ item: ViewQueryPickerItem; hasLex: boolean; hasSem: boolean; semScore?: number }> {
  const seen = new Set<string>();
  const eligible: Array<{ item: ViewQueryPickerItem; hasLex: boolean; hasSem: boolean; semScore?: number }> = [];
  const sorted = [...remoteResults].sort((a, b) => b.score - a.score);

  for (const remote of sorted) {
    // SECURITY: strictly drop any recordId not present in the permission-filtered catalog
    const item = authorizedById.Get(remote.recordId);
    if (!item) {
      continue;
    }
    const norm = NormalizeUUID(remote.recordId);
    if (seen.has(norm)) {
      continue;
    }
    const semScore = remote.components?.semantic;
    const lexScore = remote.components?.lexical;
    const hasSem = typeof semScore === 'number' && semScore >= minSemanticScore;
    const hasLex = typeof lexScore === 'number' && lexScore > 0;
    if (!hasSem && !hasLex) {
      continue;
    }
    seen.add(norm);
    eligible.push({ item, hasLex, hasSem, ...(typeof semScore === 'number' ? { semScore } : {}) });
  }
  return eligible;
}

async function safeSearchEntity(
  provider: SearchEntityProviderLike,
  params: SearchEntityParams,
): Promise<EntitySearchResult[]> {
  try {
    const result = await provider.SearchEntity(params);
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

function asSearchEntityProvider(provider: IMetadataProvider | null | undefined): SearchEntityProviderLike | null {
  if (!provider || !('SearchEntity' in provider)) {
    return null;
  }
  const candidate = provider as IMetadataProvider & Partial<SearchEntityProviderLike>;
  return typeof candidate.SearchEntity === 'function'
    ? { SearchEntity: candidate.SearchEntity.bind(candidate), CurrentUser: candidate.CurrentUser }
    : null;
}

function pickerItemKey(item: ViewQueryPickerItem): string {
  return `${item.Kind}:${NormalizeUUID(item.Id)}`;
}

function summarizeSearchResult(
  items: ViewQueryPickerItem[],
  usedRemoteSemantic: boolean,
  fallbackReason: HybridViewQuerySearchResult['FallbackReason'],
): HybridViewQuerySearchResult {
  let semanticHitCount = 0;
  let lexicalHitCount = 0;
  let hybridHitCount = 0;
  for (const item of items) {
    if (item.MatchType === 'semantic') semanticHitCount++;
    else if (item.MatchType === 'lexical') lexicalHitCount++;
    else if (item.MatchType === 'hybrid') {
      hybridHitCount++;
      semanticHitCount++;
      lexicalHitCount++;
    }
  }
  return {
    Items: items,
    SemanticHitCount: semanticHitCount,
    LexicalHitCount: lexicalHitCount,
    HybridHitCount: hybridHitCount,
    UsedRemoteSemantic: usedRemoteSemantic,
    FallbackReason: fallbackReason,
  };
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base' });
}
