export type ViewingDisplayMode = 'grid' | 'cards' | 'kanban' | 'pivot';

export interface ViewingPaginationWindow {
  readonly PageNumber: number;
  readonly PageSize: number;
  readonly StartRow: number;
  readonly TotalPages: number | null;
  readonly StartRecord: number;
  readonly EndRecord: number;
  readonly HasPrevious: boolean;
  readonly HasNext: boolean;
}

export interface ViewingExecutePlanInput {
  readonly viewId?: string;
  readonly viewName?: string;
  readonly entityName?: string;
  readonly extraFilter?: string;
  readonly orderBy?: string;
  readonly pageSize?: number;
  readonly maxCachedRows?: number;
}

export interface ViewingExecutePlanRequest {
  readonly ViewId?: string;
  readonly ViewName?: string;
  readonly EntityName?: string;
  readonly ExtraFilter?: string;
  readonly OrderBy?: string;
  readonly MaxRows: number;
}

export const DEFAULT_VIEW_PAGE_SIZE = 20;
export const DEFAULT_MAX_CACHED_ROWS = 1000;

export function normalizeViewingMode(rawMode: string | undefined | null): ViewingDisplayMode {
  const normalized = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : '';
  if (normalized === 'cards' || normalized === 'kanban' || normalized === 'pivot') {
    return normalized;
  }
  return 'grid';
}

export function resolveEffectiveEntityName(
  explicitEntityName: string | undefined | null,
  loadedViewEntityName: string | undefined | null,
): string {
  if (typeof explicitEntityName === 'string' && explicitEntityName.trim().length > 0) {
    return explicitEntityName.trim();
  }
  if (typeof loadedViewEntityName === 'string' && loadedViewEntityName.trim().length > 0) {
    return loadedViewEntityName.trim();
  }
  return '';
}

export function buildExecuteViewRequest(input: ViewingExecutePlanInput): ViewingExecutePlanRequest {
  const maxRows =
    typeof input.maxCachedRows === 'number' && Number.isFinite(input.maxCachedRows) && input.maxCachedRows > 0
      ? Math.floor(input.maxCachedRows)
      : DEFAULT_MAX_CACHED_ROWS;

  return {
    ...(input.viewId ? { ViewId: input.viewId.trim() } : {}),
    ...(input.viewName ? { ViewName: input.viewName.trim() } : {}),
    ...(input.entityName ? { EntityName: input.entityName.trim() } : {}),
    ...(input.extraFilter ? { ExtraFilter: input.extraFilter } : {}),
    ...(input.orderBy ? { OrderBy: input.orderBy } : {}),
    MaxRows: maxRows,
  };
}

export function computePaginationWindow(
  pageNumber: number,
  pageSize: number,
  totalRecords: number | null,
  currentSliceCount: number,
): ViewingPaginationWindow {
  const safePageSize =
    typeof pageSize === 'number' && Number.isFinite(pageSize) && pageSize > 0
      ? Math.floor(pageSize)
      : DEFAULT_VIEW_PAGE_SIZE;
  const safePage =
    typeof pageNumber === 'number' && Number.isFinite(pageNumber) && pageNumber >= 1
      ? Math.floor(pageNumber)
      : 1;
  const startRow = (safePage - 1) * safePageSize;
  const totalPages =
    totalRecords != null && totalRecords >= 0 ? Math.max(1, Math.ceil(totalRecords / safePageSize)) : null;

  const visibleCount = Math.max(0, currentSliceCount);
  const startRecord = visibleCount > 0 ? startRow + 1 : 0;
  const endRecord =
    totalRecords != null
      ? Math.min(startRow + visibleCount, totalRecords)
      : startRow + visibleCount;

  return {
    PageNumber: safePage,
    PageSize: safePageSize,
    StartRow: startRow,
    TotalPages: totalPages,
    StartRecord: startRecord,
    EndRecord: endRecord,
    HasPrevious: safePage > 1,
    HasNext: totalPages != null ? safePage < totalPages : visibleCount >= safePageSize,
  };
}

export function extractColumnFieldNames(
  columnSettings: ReadonlyArray<{ readonly Name: string; readonly hidden?: boolean }> | undefined | null,
): string[] {
  if (!Array.isArray(columnSettings) || columnSettings.length === 0) {
    return [];
  }
  return columnSettings
    .filter((col) => col && !col.hidden && typeof col.Name === 'string' && col.Name.trim().length > 0)
    .map((col) => col.Name.trim());
}
