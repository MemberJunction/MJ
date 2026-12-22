import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
  MJUserViewCategoryEntity,
  MJUserViewEntityExtended,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { IndexByUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  FindViewTypeConfigEntry,
  ResolveViewTypePreviewMotif,
  ViewTypeConfiguration,
} from '@memberjunction/viewing-core';
import { FormatRelativeTimeLabel } from '../data-explorer-home.helper';
import { FormatEntityIconClass } from '../data-explorer-navigation.helper';

/** User setting key storing the user's pinned/favorited saved view IDs across Data Explorer surfaces. */
export const DATA_EXPLORER_PINNED_VIEWS_KEY = 'DataExplorer.PinnedViews.v1';

/** User setting key storing the Views Library filter, sort, and display mode preferences. */
export const USER_VIEWS_LIBRARY_PREFS_KEY = 'DataExplorer.ViewsLibrary.Prefs.v1';

/** User setting key storing the Data Explorer left rail browse mode (`apps` | `favs` | `flat`). */
export const DATA_EXPLORER_RAIL_MODE_KEY = 'DataExplorer.RailMode.v1';

/** Maximum number of pinned/saved view cards highlighted on the Command Studio Home overview. */
export const COMMAND_STUDIO_HOME_VIEWS_LIMIT = 8; // Top 8 views keep the overview scannable without scrolling past the entity directory

/** Maximum number of view names published in the Views Library agent context snapshot. */
export const VIEWS_LIBRARY_AGENT_NAME_CAP = 25; // Matches repo-wide agent context name-list cap (25)

/** Ownership/scope filter for saved views across Command Studio Home and the Views Library. */
export type SavedViewScope = 'all' | 'mine' | 'shared' | 'favorites';

/** Sort order options for the Views Library. */
export type SavedViewSortMode = 'updated' | 'name' | 'entity';

/** Visual layout mode for the Views Library body. */
export type SavedViewDisplayMode = 'cards' | 'table';

/** Left rail organization mode on the Command Studio Data tab. */
export type ExplorerRailMode = 'apps' | 'favs' | 'flat';

/** Canonical visual key for a saved view's primary presentation type across all 10 built-in ViewTypes. */
export type ResolvedViewTypeKind =
  | 'grid'
  | 'cards'
  | 'kanban'
  | 'chart'
  | 'pivot'
  | 'timeline'
  | 'calendar'
  | 'map'
  | 'cluster'
  | 'tagcloud'
  | 'other';

/** Normalized view-type descriptor for badges and mini-previews. */
export interface ResolvedViewTypeMeta {
  Kind: ResolvedViewTypeKind;
  Label: string;
  Icon: string;
}

/** Minimal `MJ: View Types` metadata shape consumed when building Saved View cards and previews. */
export interface SavedViewTypeDescriptor {
  ID?: string | null;
  Name?: string | null;
  DisplayName?: string | null;
  Icon?: string | null;
  Configuration?: string | null;
  ConfigurationObject?: ViewTypeConfiguration | null;
}

/** Enriched, immutable view-model representing one accessible saved view for UI rendering. */
export interface SavedViewCardModel {
  View: MJUserViewEntityExtended;
  ID: string;
  Name: string;
  Description: string;
  EntityID: string;
  EntityName: string;
  EntityDisplayName: string;
  EntityIcon: string;
  CategoryID: string | null;
  CategoryName: string;
  OwnerName: string;
  IsOwnedByCurrentUser: boolean;
  IsShared: boolean;
  IsPinned: boolean;
  IsDefault: boolean;
  HasSmartFilter: boolean;
  SmartFilterPrompt: string;
  ViewTypeKind: ResolvedViewTypeKind;
  ViewTypeLabel: string;
  ViewTypeIcon: string;
  PreviewBadgeLabel: string;
  PreviewSubtypeLabel?: string;
  PreviewSvg: string;
  ColumnCount: number;
  ColumnNames: string[];
  UpdatedAt: Date | null;
  UpdatedRelativeLabel: string;
  UserCanEdit: boolean;
  UserCanDelete: boolean;
}

/** Persisted preferences for the Views Library (`MJ: User Settings`). */
export interface UserViewsLibraryPrefs {
  Scope: SavedViewScope;
  DisplayMode: SavedViewDisplayMode;
  SortBy: SavedViewSortMode;
}

/** Default preferences when no setting is saved yet. */
export const DEFAULT_USER_VIEWS_LIBRARY_PREFS: UserViewsLibraryPrefs = {
  Scope: 'all',
  DisplayMode: 'cards',
  SortBy: 'updated',
};

/** Filter criteria applied to the Views Library collection. */
export interface SavedViewFilterCriteria {
  Scope: SavedViewScope;
  EntityID: string | null;
  CategoryID: string | null;
  ViewTypeKind: ResolvedViewTypeKind | 'all';
  SearchText: string;
  SortBy: SavedViewSortMode;
}

/** Scope counts displayed in the Views Library sidebar and scope bar. */
export interface SavedViewScopeCounts {
  All: number;
  Mine: number;
  Shared: number;
  Favorites: number;
}

/** Parses and normalizes persisted Views Library preferences from JSON. */
export function NormalizeUserViewsLibraryPrefs(raw: unknown): UserViewsLibraryPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_VIEWS_LIBRARY_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const scope = obj['Scope'];
  const displayMode = obj['DisplayMode'];
  const sortBy = obj['SortBy'];
  return {
    Scope: scope === 'all' || scope === 'mine' || scope === 'shared' || scope === 'favorites'
      ? scope
      : DEFAULT_USER_VIEWS_LIBRARY_PREFS.Scope,
    DisplayMode: displayMode === 'cards' || displayMode === 'table'
      ? displayMode
      : DEFAULT_USER_VIEWS_LIBRARY_PREFS.DisplayMode,
    SortBy: sortBy === 'updated' || sortBy === 'name' || sortBy === 'entity'
      ? sortBy
      : DEFAULT_USER_VIEWS_LIBRARY_PREFS.SortBy,
  };
}

/** Parses a persisted list of pinned view UUIDs from `UserInfoEngine`. */
export function ReadPinnedViewIdsFromUserSettings(): UUIDSet {
  const result = new UUIDSet();
  try {
    const raw = UserInfoEngine.Instance.GetSetting(DATA_EXPLORER_PINNED_VIEWS_KEY);
    if (!raw) {
      return result;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string' && item.trim().length > 0) {
          result.Add(item.trim());
        }
      }
    }
  } catch {
    // Graceful fallback when settings are unreadable or malformed
  }
  return result;
}

/** Persists the pinned view UUID set via `UserInfoEngine.Instance.SetSetting`. */
export async function SavePinnedViewIdsToUserSettings(ids: UUIDSet): Promise<boolean> {
  try {
    const serialized = JSON.stringify(Array.from(ids));
    return await UserInfoEngine.Instance.SetSetting(DATA_EXPLORER_PINNED_VIEWS_KEY, serialized);
  } catch {
    return false;
  }
}

/** Reads the persisted Data Explorer left rail mode (`apps` | `favs` | `flat`) from `UserInfoEngine`. */
export function ReadExplorerRailModeFromUserSettings(): ExplorerRailMode {
  try {
    const raw = UserInfoEngine.Instance.GetSetting(DATA_EXPLORER_RAIL_MODE_KEY);
    if (raw === 'apps' || raw === 'favs' || raw === 'flat') {
      return raw;
    }
  } catch {
    // Default cleanly when setting cannot be read
  }
  return 'apps';
}

/** Persists the Data Explorer left rail mode via `UserInfoEngine`. */
export async function SaveExplorerRailModeToUserSettings(mode: ExplorerRailMode): Promise<boolean> {
  try {
    return await UserInfoEngine.Instance.SetSetting(DATA_EXPLORER_RAIL_MODE_KEY, mode);
  } catch {
    return false;
  }
}

/** Resolves a canonical view-type badge (kind, label, icon) from a `MJUserViewEntityExtended`. */
export function ResolveSavedViewTypeMeta(
  view: MJUserViewEntityExtended,
  viewTypeNamesById?: UUIDMap<string>
): ResolvedViewTypeMeta {
  const rawName = resolveRawViewTypeName(view, viewTypeNamesById);
  return mapViewTypeNameToMeta(rawName);
}

function resolveRawViewTypeName(
  view: MJUserViewEntityExtended,
  viewTypeNamesById?: UUIDMap<string>
): string {
  if (view.ViewTypeID) {
    const fromMap = viewTypeNamesById?.Get(view.ViewTypeID);
    if (fromMap) {
      return fromMap;
    }
  }
  const displayDefault = view.ParsedDisplayState?.defaultMode;
  if (displayDefault) {
    return displayDefault;
  }
  return 'grid';
}

function mapViewTypeNameToMeta(rawName: string): ResolvedViewTypeMeta {
  const normalized = rawName.trim().toLowerCase();
  if (normalized.includes('card')) {
    return { Kind: 'cards', Label: 'Cards', Icon: 'fa-solid fa-grip' };
  }
  if (normalized.includes('kanban') || normalized.includes('board')) {
    return { Kind: 'kanban', Label: 'Kanban', Icon: 'fa-solid fa-table-columns' };
  }
  if (normalized.includes('chart') || normalized.includes('pie') || normalized.includes('bar')) {
    return { Kind: 'chart', Label: 'Chart', Icon: 'fa-solid fa-chart-pie' };
  }
  if (normalized.includes('pivot')) {
    return { Kind: 'pivot', Label: 'Pivot', Icon: 'fa-solid fa-table-cells' };
  }
  if (normalized.includes('calendar')) {
    return { Kind: 'calendar', Label: 'Calendar', Icon: 'fa-solid fa-calendar-days' };
  }
  if (normalized.includes('timeline') || normalized.includes('gantt')) {
    return { Kind: 'timeline', Label: 'Timeline', Icon: 'fa-solid fa-timeline' };
  }
  if (normalized.includes('map') || normalized.includes('geo')) {
    return { Kind: 'map', Label: 'Map', Icon: 'fa-solid fa-map-location-dot' };
  }
  if (normalized.includes('cluster') || normalized.includes('network')) {
    return { Kind: 'cluster', Label: 'Cluster', Icon: 'fa-solid fa-diagram-project' };
  }
  if (normalized.includes('tag') || normalized.includes('cloud')) {
    return { Kind: 'tagcloud', Label: 'Tag Cloud', Icon: 'fa-solid fa-tags' };
  }
  if (normalized.includes('grid') || normalized.includes('table') || normalized === '') {
    return { Kind: 'grid', Label: 'Grid', Icon: 'fa-solid fa-table' };
  }
  const titled = rawName.trim().charAt(0).toUpperCase() + rawName.trim().slice(1);
  return { Kind: 'other', Label: titled, Icon: 'fa-solid fa-layer-group' };
}

/** Extracts visible column names from a saved view's `GridState` JSON without throwing on malformed JSON. */
export function ExtractSavedViewColumnNames(view: MJUserViewEntityExtended): string[] {
  if (!view.GridState || typeof view.GridState !== 'string') {
    return [];
  }
  try {
    const parsed = JSON.parse(view.GridState) as {
      columnSettings?: Array<{ Name?: string; DisplayName?: string; userDisplayName?: string; hidden?: boolean }>;
    };
    if (!Array.isArray(parsed?.columnSettings)) {
      return [];
    }
    return parsed.columnSettings
      .filter((col) => col && !col.hidden && (col.userDisplayName || col.DisplayName || col.Name))
      .map((col) => String(col.userDisplayName || col.DisplayName || col.Name));
  } catch {
    return [];
  }
}

interface IndexedViewTypes {
  byId: UUIDMap<SavedViewTypeDescriptor>;
  byName: Map<string, SavedViewTypeDescriptor>;
  namesById: UUIDMap<string>;
}

function indexViewTypes(
  viewTypes?: ReadonlyArray<SavedViewTypeDescriptor>,
  existingNamesById?: UUIDMap<string>
): IndexedViewTypes {
  const byId = new UUIDMap<SavedViewTypeDescriptor>();
  const byName = new Map<string, SavedViewTypeDescriptor>();
  const namesById = new UUIDMap<string>(existingNamesById);
  if (viewTypes) {
    for (const vt of viewTypes) {
      if (!vt) continue;
      if (vt.ID) {
        byId.Set(vt.ID, vt);
        if (vt.Name && !namesById.Has(vt.ID)) {
          namesById.Set(vt.ID, vt.Name);
        }
      }
      const nameKey = vt.Name?.trim().toLowerCase();
      if (nameKey && !byName.has(nameKey)) {
        byName.set(nameKey, vt);
      }
      const displayKey = vt.DisplayName?.trim().toLowerCase();
      if (displayKey && !byName.has(displayKey)) {
        byName.set(displayKey, vt);
      }
    }
  }
  return { byId, byName, namesById };
}

function readViewTypeConfiguration(
  viewType: SavedViewTypeDescriptor | undefined
): ViewTypeConfiguration | string | null {
  if (!viewType) {
    return null;
  }
  const withConfig = viewType as {
    ConfigurationObject?: ViewTypeConfiguration | null;
    Configuration?: string | null;
  };
  return withConfig.ConfigurationObject ?? withConfig.Configuration ?? null;
}

function extractRawViewTypeConfigs(view: MJUserViewEntityExtended): unknown {
  try {
    const fromObj = view.DisplayStateObject;
    if (fromObj && typeof fromObj === 'object' && fromObj.viewTypeConfigs !== undefined) {
      return fromObj.viewTypeConfigs;
    }
  } catch {
    // Fall through to ParsedDisplayState / raw DisplayState JSON
  }
  try {
    const fromParsed = view.ParsedDisplayState as { viewTypeConfigs?: unknown } | null;
    if (fromParsed && typeof fromParsed === 'object' && fromParsed.viewTypeConfigs !== undefined) {
      return fromParsed.viewTypeConfigs;
    }
  } catch {
    // Fall through to raw DisplayState JSON
  }
  if (typeof view.DisplayState === 'string' && view.DisplayState.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(view.DisplayState);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return (parsed as Record<string, unknown>)['viewTypeConfigs'];
      }
    } catch {
      return null;
    }
  }
  return null;
}

function resolveSavedViewTypeConfig(
  view: MJUserViewEntityExtended,
  viewType: SavedViewTypeDescriptor | undefined,
  rawTypeName: string
): Record<string, unknown> | null {
  const rawConfigs = extractRawViewTypeConfigs(view);
  if (!rawConfigs) {
    return null;
  }
  const targetId = (viewType?.ID || view.ViewTypeID || viewType?.Name || rawTypeName || '').trim();
  if (!targetId) {
    return null;
  }
  const aliases = [view.ViewTypeID, viewType?.ID, viewType?.Name, viewType?.DisplayName, rawTypeName]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const matched = FindViewTypeConfigEntry(rawConfigs, targetId, aliases);
  return matched ? matched.config : null;
}

/** Builds a normalized `SavedViewCardModel[]` list for all views accessible to the current user. */
export function BuildSavedViewCardModels(params: {
  Views: readonly MJUserViewEntityExtended[];
  Entities: readonly EntityInfo[];
  Categories: readonly MJUserViewCategoryEntity[];
  CurrentUserId: string | null;
  PinnedViewIds: UUIDSet;
  ViewTypeNamesById?: UUIDMap<string>;
  ViewTypes?: ReadonlyArray<SavedViewTypeDescriptor>;
  AllowedEntityIds?: UUIDSet | null;
}): SavedViewCardModel[] {
  const entitiesById = IndexByUUID(params.Entities);
  const categoriesById = IndexByUUID(params.Categories);
  const viewTypeIndex = indexViewTypes(params.ViewTypes, params.ViewTypeNamesById);

  const models: SavedViewCardModel[] = [];
  for (const view of params.Views) {
    if (!view?.ID || !view.EntityID) {
      continue;
    }
    if (params.AllowedEntityIds && !params.AllowedEntityIds.Has(view.EntityID)) {
      continue;
    }
    const isOwned = Boolean(params.CurrentUserId && UUIDsEqual(view.UserID, params.CurrentUserId));
    const isShared = Boolean(view.IsShared);
    if (!isOwned && !isShared) {
      continue;
    }
    if (view.UserCanView === false) {
      continue;
    }

    const entity = entitiesById.Get(view.EntityID);
    if (!entity) {
      continue;
    }
    const category = view.CategoryID ? categoriesById.Get(view.CategoryID) : undefined;
    const rawTypeName = resolveRawViewTypeName(view, viewTypeIndex.namesById);
    const matchedViewType =
      (view.ViewTypeID ? viewTypeIndex.byId.Get(view.ViewTypeID) : undefined) ??
      viewTypeIndex.byName.get(rawTypeName.trim().toLowerCase());
    const typeMeta = mapViewTypeNameToMeta(matchedViewType?.Name || rawTypeName);
    const viewTypeLabel = matchedViewType?.DisplayName?.trim() || typeMeta.Label;
    const viewTypeIcon = matchedViewType?.Icon?.trim() || typeMeta.Icon;
    const savedViewTypeConfig = resolveSavedViewTypeConfig(view, matchedViewType, rawTypeName);
    const previewMotif = ResolveViewTypePreviewMotif(
      matchedViewType?.Name ?? rawTypeName,
      viewTypeLabel,
      readViewTypeConfiguration(matchedViewType),
      savedViewTypeConfig
    );
    const columnNames = ExtractSavedViewColumnNames(view);
    const updatedAt = view.__mj_UpdatedAt ? new Date(view.__mj_UpdatedAt) : null;
    const ownerName = (view.UserFirstLast || view.UserName || '').trim() || (isOwned ? 'You' : 'Shared');

    models.push({
      View: view,
      ID: view.ID,
      Name: view.Name || '(Untitled View)',
      Description: (view.Description || '').trim(),
      EntityID: entity.ID,
      EntityName: entity.Name,
      EntityDisplayName: entity.DisplayNameOrName,
      EntityIcon: FormatEntityIconClass(entity.Icon),
      CategoryID: view.CategoryID || null,
      CategoryName: category?.Name || 'Uncategorized',
      OwnerName: ownerName,
      IsOwnedByCurrentUser: isOwned,
      IsShared: isShared,
      IsPinned: params.PinnedViewIds.Has(view.ID),
      IsDefault: Boolean(view.IsDefault),
      HasSmartFilter: Boolean(view.SmartFilterEnabled && view.SmartFilterPrompt?.trim()),
      SmartFilterPrompt: (view.SmartFilterPrompt || '').trim(),
      ViewTypeKind: typeMeta.Kind,
      ViewTypeLabel: viewTypeLabel,
      ViewTypeIcon: viewTypeIcon,
      PreviewBadgeLabel: previewMotif.BadgeLabel || viewTypeLabel,
      PreviewSubtypeLabel: previewMotif.SubtypeLabel,
      PreviewSvg: previewMotif.PreviewSvg,
      ColumnCount: columnNames.length,
      ColumnNames: columnNames,
      UpdatedAt: updatedAt,
      UpdatedRelativeLabel: updatedAt ? FormatRelativeTimeLabel(updatedAt) : '',
      UserCanEdit: view.UserCanEdit !== false && (isOwned || Boolean(view.UserCanEdit)),
      UserCanDelete: view.UserCanDelete !== false && (isOwned || Boolean(view.UserCanDelete)),
    });
  }
  return models;
}

/** Computes counts per scope tab (`All`, `Mine`, `Shared`, `Favorites`). */
export function ComputeSavedViewScopeCounts(models: readonly SavedViewCardModel[]): SavedViewScopeCounts {
  let mine = 0;
  let shared = 0;
  let favorites = 0;
  for (const item of models) {
    if (item.IsOwnedByCurrentUser) mine++;
    if (item.IsShared && !item.IsOwnedByCurrentUser) shared++;
    if (item.IsPinned) favorites++;
  }
  return {
    All: models.length,
    Mine: mine,
    Shared: shared,
    Favorites: favorites,
  };
}

/** Applies scope, entity, category, view-type, text search, and sort order to `models`. */
export function FilterAndSortSavedViews(
  models: readonly SavedViewCardModel[],
  criteria: SavedViewFilterCriteria
): SavedViewCardModel[] {
  const search = criteria.SearchText.trim().toLowerCase();

  const filtered = models.filter((item) => {
    if (criteria.Scope === 'mine' && !item.IsOwnedByCurrentUser) {
      return false;
    }
    if (criteria.Scope === 'shared' && !(item.IsShared && !item.IsOwnedByCurrentUser)) {
      return false;
    }
    if (criteria.Scope === 'favorites' && !item.IsPinned) {
      return false;
    }
    if (criteria.EntityID && !UUIDsEqual(item.EntityID, criteria.EntityID)) {
      return false;
    }
    if (criteria.CategoryID) {
      if (criteria.CategoryID === '__uncategorized__') {
        if (item.CategoryID !== null) return false;
      } else if (!item.CategoryID || !UUIDsEqual(item.CategoryID, criteria.CategoryID)) {
        return false;
      }
    }
    if (criteria.ViewTypeKind !== 'all' && item.ViewTypeKind !== criteria.ViewTypeKind) {
      return false;
    }
    if (search) {
      const haystack = `${item.Name} ${item.Description} ${item.EntityDisplayName} ${item.EntityName} ${item.CategoryName} ${item.ViewTypeLabel} ${item.PreviewBadgeLabel} ${item.PreviewSubtypeLabel ?? ''} ${item.OwnerName} ${item.SmartFilterPrompt}`.toLowerCase();
      if (!haystack.includes(search)) {
        return false;
      }
    }
    return true;
  });

  return sortSavedViews(filtered, criteria.SortBy);
}

function sortSavedViews(
  items: SavedViewCardModel[],
  sortBy: SavedViewSortMode
): SavedViewCardModel[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (sortBy === 'name') {
      return a.Name.localeCompare(b.Name);
    }
    if (sortBy === 'entity') {
      const entityCmp = a.EntityDisplayName.localeCompare(b.EntityDisplayName);
      return entityCmp !== 0 ? entityCmp : a.Name.localeCompare(b.Name);
    }
    // 'updated': pinned views surface first on ties, then most recently updated
    const aTime = a.UpdatedAt ? a.UpdatedAt.getTime() : 0;
    const bTime = b.UpdatedAt ? b.UpdatedAt.getTime() : 0;
    if (bTime !== aTime) {
      return bTime - aTime;
    }
    return a.Name.localeCompare(b.Name);
  });
  return copy;
}

/** Options for selecting saved views in the Command Studio Home spotlight section. */
export interface HomeSpotlightViewsOptions {
  Limit?: number | null;
  SearchText?: string;
}

/**
 * Selects saved views to feature on the Command Studio Home overview (pinned first, then recent).
 * Pass `Limit: null` (or a non-empty `SearchText`) to return all matching views without truncation.
 */
export function SelectHomeSpotlightViews(
  models: readonly SavedViewCardModel[],
  scope: SavedViewScope,
  limitOrOptions: number | null | HomeSpotlightViewsOptions = COMMAND_STUDIO_HOME_VIEWS_LIMIT
): SavedViewCardModel[] {
  const isOptionsObj = limitOrOptions !== null && typeof limitOrOptions === 'object';
  const searchText = isOptionsObj ? (limitOrOptions.SearchText ?? '') : '';
  const rawLimit = isOptionsObj
    ? (limitOrOptions.Limit === undefined ? COMMAND_STUDIO_HOME_VIEWS_LIMIT : limitOrOptions.Limit)
    : limitOrOptions;

  const filtered = FilterAndSortSavedViews(models, {
    Scope: scope,
    EntityID: null,
    CategoryID: null,
    ViewTypeKind: 'all',
    SearchText: searchText,
    SortBy: 'updated',
  });
  const sorted = [...filtered].sort((a, b) => {
    if (a.IsPinned !== b.IsPinned) {
      return a.IsPinned ? -1 : 1;
    }
    const aTime = a.UpdatedAt ? a.UpdatedAt.getTime() : 0;
    const bTime = b.UpdatedAt ? b.UpdatedAt.getTime() : 0;
    return bTime - aTime;
  });
  if (rawLimit === null || searchText.trim().length > 0) {
    return sorted;
  }
  return sorted.slice(0, rawLimit);
}

/** Builds a UUIDMap of `EntityID -> saved view count` for left-rail badges without N*M scans. */
export function CountSavedViewsByEntity(models: readonly SavedViewCardModel[]): UUIDMap<number> {
  const counts = new UUIDMap<number>();
  for (const item of models) {
    const prev = counts.Get(item.EntityID) ?? 0;
    counts.Set(item.EntityID, prev + 1);
  }
  return counts;
}

/** Builds a lookup map of `ViewTypeID -> Name` from a list of view-type metadata records. */
export function BuildViewTypeNameLookup(
  viewTypes?: ReadonlyArray<{ ID?: string | null; Name?: string | null }>
): UUIDMap<string> {
  const map = new UUIDMap<string>();
  if (!viewTypes) {
    return map;
  }
  for (const vt of viewTypes) {
    if (vt.ID && vt.Name) {
      map.Set(vt.ID, vt.Name);
    }
  }
  return map;
}

/** Duplicates a saved view into a new personal copy owned by `provider.CurrentUser`. */
export async function DuplicateSavedView(
  source: MJUserViewEntityExtended,
  provider: IMetadataProvider
): Promise<{ Success: boolean; NewView?: MJUserViewEntityExtended; ErrorMessage?: string }> {
  const user = provider.CurrentUser;
  if (!user?.ID) {
    return { Success: false, ErrorMessage: 'No authenticated user available to duplicate this view.' };
  }
  const copy = await provider.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', user);
  copy.NewRecord();
  copy.EntityID = source.EntityID;
  copy.UserID = user.ID;
  copy.Name = `${source.Name} (Copy)`;
  copy.Description = source.Description;
  copy.CategoryID = source.CategoryID;
  copy.IsShared = false;
  copy.IsDefault = false;
  copy.GridState = source.GridState;
  copy.FilterState = source.FilterState;
  copy.CustomFilterState = source.CustomFilterState;
  copy.SmartFilterEnabled = source.SmartFilterEnabled;
  copy.SmartFilterPrompt = source.SmartFilterPrompt;
  copy.SmartFilterWhereClause = source.SmartFilterWhereClause;
  copy.SmartFilterExplanation = source.SmartFilterExplanation;
  copy.WhereClause = source.WhereClause;
  copy.CustomWhereClause = source.CustomWhereClause;
  copy.SortState = source.SortState;
  copy.CardState = source.CardState;
  copy.DisplayState = source.DisplayState;
  copy.ViewTypeID = source.ViewTypeID;

  const saved = await copy.Save();
  if (!saved) {
    return {
      Success: false,
      ErrorMessage: copy.LatestResult?.CompleteMessage || 'Failed to save duplicated view.',
    };
  }
  return { Success: true, NewView: copy };
}

/** Resolves a saved view from `models` by exact ID, exact name, or partial case-insensitive match (for agent tools). */
export function ResolveSavedViewByIdOrName(
  input: string,
  models: readonly SavedViewCardModel[]
): SavedViewCardModel | null {
  const matches = FindSavedViewMatches(input, models);
  return matches.length === 1 ? matches[0] : null;
}

/** Preserve ties so callers can ask for an ID instead of opening an arbitrary first match. */
export function FindSavedViewMatches(input: string, models: readonly SavedViewCardModel[]): SavedViewCardModel[] {
  const trimmed = input.trim();
  if (!trimmed) return [];
  const byId = models.find(m => UUIDsEqual(m.ID, trimmed));
  if (byId) return [byId];
  const lowered = trimmed.toLowerCase();
  const exact = models.filter(m => m.Name.trim().toLowerCase() === lowered);
  return exact.length ? exact : models.filter(m => m.Name.toLowerCase().includes(lowered));
}
