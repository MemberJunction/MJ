/**
 * Adaptive caching, SQL paging, and sorting engine shared by React `<UserViewViewer>` and
 * `<QueryViewer>` in `@memberjunction/react-runtime`.
 *
 * Ports the adaptive caching strategy of the 6.2 `EntityDataGrid`:
 * - First load fetches up to `MaxCachedRows` (default 1,000) and inspects `TotalRowCount`.
 * - When `TotalRowCount <= MaxCachedRows`: holds all rows in memory (`cacheMode = 'full'`);
 *   paging and sorting execute client-side without extra server round trips.
 * - When `TotalRowCount > MaxCachedRows`: switches to SQL-paged mode (`cacheMode = 'partial'`);
 *   pages via `StartRow` + `MaxRows` with oldest-first page cache eviction, routes column sorts
 *   to the server (clearing cached pages and returning to page 1), guards against stale slow
 *   responses via a monotonic request sequence counter, resets to page 1 on filter/parameter/view
 *   changes, and keeps the grid usable if a single page fetch fails.
 */

import {
  EXPORT_MAX_RECORDS,
  FormatExportLimitNotice,
  type DisplayRecord,
  type SortState,
} from '@memberjunction/display-core';
import type { SimpleExecuteQueryParams } from '@memberjunction/interactive-component-types';
import type { DisplayReactRuntime } from './mj-display-registry.js';

/** Default rows per page for React `<UserViewViewer>` and `<QueryViewer>`. */
export const DEFAULT_VIEWER_PAGE_SIZE = 25; // Matches standard interactive grid page density

/** Default row threshold below which all rows are cached in memory for client-side paging/sorting. */
export const DEFAULT_VIEWER_MAX_CACHED_ROWS = 1000; // Matches 6.2 EntityDataGrid maxCachedRows default

/** Maximum number of server pages retained in partial cache mode before oldest-first eviction. */
export const MAX_CACHED_VIEWER_PAGES = 10; // Matches 6.2 EntityDataGrid 10-page FIFO cache cap

/** Chunk size requested per server round-trip when exporting large SQL-paged datasets. */
export const EXPORT_FETCH_CHUNK_SIZE = 5_000; // Balances export throughput against server page memory

/** Result returned by {@link AdaptiveViewerState.FetchAllRowsForExport}. */
export interface ViewerExportRowsResult {
  readonly Rows: readonly DisplayRecord[];
  readonly TotalRowCount: number;
  readonly Truncated: boolean;
  readonly Note?: string;
}

export type ViewerCacheMode = 'loading' | 'full' | 'partial';

export interface ViewerSortSpec {
  readonly Field: string;
  readonly Direction: 'asc' | 'desc';
}

export interface AdaptivePageFetchRequest {
  readonly StartRow: number;
  readonly MaxRows: number;
  readonly Sort: ViewerSortSpec | null;
  readonly IsInitialLoad: boolean;
}

export interface AdaptivePageFetchResult<TMeta> {
  readonly Success: boolean;
  readonly Rows: readonly DisplayRecord[];
  readonly TotalRowCount: number | null;
  readonly ErrorMessage?: string;
  readonly Metadata?: TMeta;
}

export type ViewerReactHooks = Pick<
  DisplayReactRuntime,
  'useState' | 'useEffect' | 'useMemo' | 'useCallback' | 'useRef'
>;

/**
 * Provides a ref container using `reactLib.useRef` when available, falling back to `useState`
 * so minimal test stubs of `DisplayReactRuntime` work without modification.
 */
export function UseCompatibleRef<T>(reactLib: ViewerReactHooks, initial: T): { current: T } {
  if (typeof reactLib.useRef === 'function') {
    return reactLib.useRef<T>(initial);
  }
  const [box] = reactLib.useState<{ current: T }>(() => ({ current: initial }));
  return box;
}

/**
 * Deterministically serializes an object/JSON value with sorted keys so logically equivalent
 * `Parameters` objects produce the same reset key while any value change triggers a reset.
 */
export function StableSerializeViewerValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => StableSerializeViewerValue(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${StableSerializeViewerValue(obj[k])}`).join(',')}}`;
}

/**
 * Sorts records in memory with nulls-last ordering regardless of direction (note: SQL engines may
 * place nulls first on ascending sorts, e.g. SQL Server), handling numbers, Dates, and locale
 * strings deterministically.
 */
export function SortViewerRecordsInMemory(
  records: readonly DisplayRecord[],
  sort: ViewerSortSpec | null,
): DisplayRecord[] {
  if (!sort || !sort.Field) {
    return [...records];
  }
  const field = sort.Field;
  const mult = sort.Direction === 'asc' ? 1 : -1;
  return [...records].sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    const aNull = av === null || av === undefined;
    const bNull = bv === null || bv === undefined;
    if (aNull && bNull) return 0;
    // Always place nulls last regardless of ASC/DESC
    if (aNull) return 1;
    if (bNull) return -1;
    if (av instanceof Date && bv instanceof Date) {
      return (av.getTime() - bv.getTime()) * mult;
    }
    if (typeof av === 'number' && typeof bv === 'number') {
      return (av - bv) * mult;
    }
    if (typeof av === 'boolean' && typeof bv === 'boolean') {
      return (Number(av) - Number(bv)) * mult;
    }
    return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * mult;
  });
}

/**
 * Inserts a page into a FIFO page cache map and evicts the oldest entries once capacity is exceeded.
 */
export function StorePageInCache(
  cache: Map<number, DisplayRecord[]>,
  page: number,
  rows: readonly DisplayRecord[],
  maxPages: number = MAX_CACHED_VIEWER_PAGES,
): void {
  const limit = Math.max(1, Math.floor(maxPages));
  if (cache.has(page)) {
    cache.delete(page);
  }
  cache.set(page, [...rows]);
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

/**
 * Appends unique tiebreak key columns (excluding any column already sorted) so SQL OFFSET/FETCH
 * pages over repeated sort values remain strictly deterministic and never skip or repeat rows.
 */
function normalizeTiebreakFields(primaryField: string, tiebreakFields?: readonly string[]): string[] {
  if (!tiebreakFields || tiebreakFields.length === 0) {
    return [];
  }
  const seen = new Set<string>([primaryField.trim().toLowerCase()]);
  const result: string[] = [];
  for (const raw of tiebreakFields) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(trimmed);
  }
  return result;
}

/**
 * Formats a {@link ViewerSortSpec} into a SQL `ORDER BY` clause for `ExecuteView`, appending
 * primary-key tiebreak columns when provided so sorted SQL pages never skip or duplicate rows.
 */
export function BuildViewOrderByClause(
  sort: ViewerSortSpec | null,
  tiebreakFields?: readonly string[],
): string | undefined {
  if (!sort || !sort.Field.trim()) {
    return undefined;
  }
  const safeField = sort.Field.replace(/\]/g, ']]');
  const clauses = [`[${safeField}] ${sort.Direction === 'desc' ? 'DESC' : 'ASC'}`];
  for (const tb of normalizeTiebreakFields(sort.Field, tiebreakFields)) {
    clauses.push(`[${tb.replace(/\]/g, ']]')}] ASC`);
  }
  return clauses.join(', ');
}

/**
 * Formats a {@link ViewerSortSpec} into structured `OrderBy` clauses for `ExecuteQuery` (#8310),
 * appending confirmed key tiebreak columns when available so sorted SQL pages never skip rows.
 */
export function BuildQueryOrderByClauses(
  sort: ViewerSortSpec | null,
  tiebreakFields?: readonly string[],
): SimpleExecuteQueryParams['orderBy'] {
  if (!sort || !sort.Field.trim()) {
    return undefined;
  }
  const clauses: Array<{ Field: string; Direction: 'ASC' | 'DESC' }> = [
    { Field: sort.Field, Direction: sort.Direction === 'desc' ? 'DESC' : 'ASC' },
  ];
  for (const tb of normalizeTiebreakFields(sort.Field, tiebreakFields)) {
    clauses.push({ Field: tb, Direction: 'ASC' });
  }
  return clauses;
}

/**
 * Detects server errors refusing structured `OrderBy` on a saved query (e.g. `FOR JSON`/`FOR XML`
 * or non-sortable expression columns) so `<QueryViewer>` can recover unsorted cleanly.
 */
export function IsQueryOrderByRefusalError(message: string | undefined | null): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('orderby') ||
    lower.includes('order by') ||
    lower.includes('for json') ||
    lower.includes('for xml') ||
    lower.includes('cannot sort')
  );
}

/** Converts a {@link ViewerSortSpec} to the `SortState[]` array expected by `<DataGrid>`. */
export function ToGridSortState(sort: ViewerSortSpec | null): SortState[] {
  return sort ? [{ field: sort.Field, direction: sort.Direction }] : [];
}

/** Builds the visible partial-results notice message when `cacheMode === 'partial'`. */
export function FormatPartialResultsNotice(params: {
  CurrentPage: number;
  PageSize: number;
  TotalRowCount: number;
  PageRowCount: number;
  NonGridRowCount?: number;
  IsGridView: boolean;
}): string {
  const totalPages = Math.max(1, Math.ceil(params.TotalRowCount / Math.max(1, params.PageSize)));
  const totalStr = params.TotalRowCount.toLocaleString('en-US');
  if (params.IsGridView) {
    return `Server-paged results: showing page ${params.CurrentPage.toLocaleString('en-US')} of ${totalPages.toLocaleString('en-US')} (${totalStr} total records). Sorting and paging run in SQL.`;
  }
  const nonGridShown = params.NonGridRowCount ?? params.PageRowCount;
  return `Partial result: displaying the first ${nonGridShown.toLocaleString('en-US')} of ${totalStr} matching records. Switch to Grid to page through all records.`;
}

export interface AdaptiveViewerOptions<TMeta> {
  /** Whether the viewer has enough identity/utilities to fetch data. */
  readonly Enabled: boolean;
  /** Stable key that resets to page 1, clears cache, and reloads whenever changed (view/query/filter/params). */
  readonly ResetKey: string;
  /** Desired initial/prop rows per page. */
  readonly InitialPageSize: number;
  /** Threshold at or below which all rows are cached in memory (`full` mode). */
  readonly MaxCachedRows: number;
  /** Optional explicit cap on rows exposed to non-grid displays (e.g. caller's `MaxRows` prop). */
  readonly MaxNonGridRows?: number;
  /** Maximum pages cached in partial mode (oldest evicted first). */
  readonly MaxCachedPages?: number;
  /** Performs one SQL/utility fetch. */
  readonly FetchPage: (request: AdaptivePageFetchRequest) => Promise<AdaptivePageFetchResult<TMeta>>;
  /** Optional callback invoked when a fetch succeeds with metadata (e.g. view/query descriptor). */
  readonly OnMetadataLoaded?: (metadata: TMeta, isInitialLoad: boolean) => void;
  /** When true (QueryViewer), automatically clears sort and retries unsorted if server refuses `OrderBy`. */
  readonly RecoverOnOrderByRefusal?: boolean;
}

export interface AdaptiveViewerState {
  readonly PageRows: readonly DisplayRecord[];
  /** Full in-memory cached dataset in `full` mode (uncapped by `MaxNonGridRows`) for client-paged Grid. */
  readonly AllCachedRows: readonly DisplayRecord[];
  /** Rows exposed to non-grid displays (Chart, Cards, Kanban, Pivot, etc.), honoring `MaxNonGridRows` when set. */
  readonly AllRowsForNonGrid: readonly DisplayRecord[];
  readonly CurrentPage: number;
  readonly PageSize: number;
  readonly TotalRowCount: number;
  readonly CacheMode: ViewerCacheMode;
  readonly ActiveSort: ViewerSortSpec | null;
  readonly Loading: boolean;
  readonly ErrorMessage: string | null;
  readonly NoticeMessage: string | null;
  readonly HasFailedPage: boolean;
  readonly HandlePageChange: (nextPage: number, nextPageSize: number) => void;
  readonly HandleSortChange: (field: string | null, direction: 'asc' | 'desc' | null) => void;
  readonly RetryLastFailed: () => void;
  /** Collects every matching row across all pages up to `maxRecords` (defaulting to `EXPORT_MAX_RECORDS`). */
  readonly FetchAllRowsForExport: (source: 'view' | 'query', maxRecords?: number) => Promise<ViewerExportRowsResult>;
}

/**
 * Shared React hook powering adaptive caching, SQL paging, SQL sorting, stale-response guarding,
 * and error recovery for both `<UserViewViewer>` and `<QueryViewer>`.
 */
export function UseAdaptivePagedDataset<TMeta>(
  reactLib: ViewerReactHooks,
  options: AdaptiveViewerOptions<TMeta>,
): AdaptiveViewerState {
  const safeInitialPageSize = Math.max(1, Math.floor(options.InitialPageSize || DEFAULT_VIEWER_PAGE_SIZE));
  const safeCacheLimit = Math.max(1, Math.floor(options.MaxCachedRows || DEFAULT_VIEWER_MAX_CACHED_ROWS));
  const safeMaxNonGridRows =
    typeof options.MaxNonGridRows === 'number' && options.MaxNonGridRows > 0
      ? Math.floor(options.MaxNonGridRows)
      : undefined;
  const safeMaxCachedPages = Math.max(1, Math.floor(options.MaxCachedPages ?? MAX_CACHED_VIEWER_PAGES));
  const currentResetSig = `${options.Enabled}|${options.ResetKey}|${safeCacheLimit}`;
  const lastResetSigRef = UseCompatibleRef<string>(reactLib, currentResetSig);

  const [pageRows, setPageRows] = reactLib.useState<DisplayRecord[]>([]);
  const [allSortedRows, setAllSortedRows] = reactLib.useState<DisplayRecord[]>([]);
  const [initialWindowRows, setInitialWindowRows] = reactLib.useState<DisplayRecord[]>([]);
  const [currentPage, setCurrentPage] = reactLib.useState<number>(1);
  const [pageSize, setPageSize] = reactLib.useState<number>(safeInitialPageSize);
  const [totalRowCount, setTotalRowCount] = reactLib.useState<number>(0);
  const [cacheMode, setCacheMode] = reactLib.useState<ViewerCacheMode>('loading');
  const [activeSort, setActiveSort] = reactLib.useState<ViewerSortSpec | null>(null);
  const [loading, setLoading] = reactLib.useState<boolean>(false);
  const [errorMessage, setErrorMessage] = reactLib.useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = reactLib.useState<string | null>(null);
  const [hasFailedPage, setHasFailedPage] = reactLib.useState<boolean>(false);

  const mountedRef = UseCompatibleRef<boolean>(reactLib, true);
  const requestSeqRef = UseCompatibleRef<number>(reactLib, 0);
  const originalRowsRef = UseCompatibleRef<DisplayRecord[] | null>(reactLib, null);
  const allSortedRowsRef = UseCompatibleRef<DisplayRecord[] | null>(reactLib, null);
  const pageCacheRef = UseCompatibleRef<Map<number, DisplayRecord[]>>(reactLib, new Map());
  const cacheModeRef = UseCompatibleRef<ViewerCacheMode>(reactLib, 'loading');
  const activeSortRef = UseCompatibleRef<ViewerSortSpec | null>(reactLib, null);
  const pageSizeRef = UseCompatibleRef<number>(reactLib, safeInitialPageSize);
  const currentPageRef = UseCompatibleRef<number>(reactLib, 1);
  const totalRowCountRef = UseCompatibleRef<number>(reactLib, 0);
  const pendingPageAfterInitialRef = UseCompatibleRef<number | null>(reactLib, null);
  const failedTargetRef = UseCompatibleRef<{ Type: 'initial' } | { Type: 'page'; Page: number; PageSize: number; Sort: ViewerSortSpec | null } | null>(reactLib, null);
  const optionsRef = UseCompatibleRef<AdaptiveViewerOptions<TMeta>>(reactLib, options);
  optionsRef.current = options;

  // Keep unmount guard accurate
  reactLib.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  const fetchServerPage = reactLib.useCallback(
    (
      targetPage: number,
      targetPageSize: number,
      targetSort: ViewerSortSpec | null,
      clearCacheFirst: boolean,
      allowEmptyLastPageFallback: boolean = true,
    ) => {
      const opts = optionsRef.current;
      if (!opts.Enabled) return;

      if (clearCacheFirst) {
        pageCacheRef.current = new Map();
      }

      // Serve immediately from FIFO page cache when present (and invalidate any slower in-flight request!)
      if (!clearCacheFirst && pageCacheRef.current.has(targetPage)) {
        requestSeqRef.current += 1;
        const cached = pageCacheRef.current.get(targetPage)!;
        currentPageRef.current = targetPage;
        pageSizeRef.current = targetPageSize;
        failedTargetRef.current = null;
        setCurrentPage(targetPage);
        setPageSize(targetPageSize);
        setPageRows(cached);
        setAllSortedRows(cached);
        setErrorMessage(null);
        setHasFailedPage(false);
        setLoading(false);
        return;
      }

      const seq = ++requestSeqRef.current;
      setLoading(true);
      setErrorMessage(null);
      setHasFailedPage(false);
      failedTargetRef.current = null;

      void (async () => {
        try {
          const startRow = (targetPage - 1) * targetPageSize;
          const result = await opts.FetchPage({
            StartRow: startRow,
            MaxRows: targetPageSize,
            Sort: targetSort,
            IsInitialLoad: false,
          });
          if (!mountedRef.current || seq !== requestSeqRef.current) return;

          if (!result.Success) {
            // QueryViewer OrderBy refusal auto-recovery: clear sort and retry page 1 unsorted
            if (opts.RecoverOnOrderByRefusal && targetSort && IsQueryOrderByRefusalError(result.ErrorMessage)) {
              activeSortRef.current = null;
              setActiveSort(null);
              setNoticeMessage('Server sorting is not supported for this query; showing unsorted results.');
              pageCacheRef.current = new Map();
              const retrySeq = ++requestSeqRef.current;
              const retryResult = await opts.FetchPage({
                StartRow: 0,
                MaxRows: targetPageSize,
                Sort: null,
                IsInitialLoad: false,
              });
              if (!mountedRef.current || retrySeq !== requestSeqRef.current) return;
              if (retryResult.Success) {
                const retryRows = [...retryResult.Rows];
                StorePageInCache(pageCacheRef.current, 1, retryRows, safeMaxCachedPages);
                if (retryResult.TotalRowCount !== null && retryResult.TotalRowCount !== undefined && retryResult.TotalRowCount >= 0) {
                  totalRowCountRef.current = retryResult.TotalRowCount;
                  setTotalRowCount(retryResult.TotalRowCount);
                }
                currentPageRef.current = 1;
                pageSizeRef.current = targetPageSize;
                setCurrentPage(1);
                setPageSize(targetPageSize);
                setPageRows(retryRows);
                setAllSortedRows(retryRows);
                setErrorMessage(null);
                setHasFailedPage(false);
                failedTargetRef.current = null;
                setLoading(false);
                return;
              }
              // If retry also failed, fall through to normal error handling
              failedTargetRef.current = { Type: 'page', Page: 1, PageSize: targetPageSize, Sort: null };
              setErrorMessage(retryResult.ErrorMessage || 'Failed to load page.');
              setHasFailedPage(true);
              setLoading(false);
              return;
            }

            // Keep previously loaded rows and totalRowCount intact so grid & pager stay usable
            failedTargetRef.current = { Type: 'page', Page: targetPage, PageSize: targetPageSize, Sort: targetSort };
            setErrorMessage(result.ErrorMessage || `Failed to load page ${targetPage}.`);
            setHasFailedPage(true);
            return;
          }

          if (result.Metadata !== undefined) {
            opts.OnMetadataLoaded?.(result.Metadata, false);
          }

          const fetchedRows = [...result.Rows];
          const updatedTotal =
            result.TotalRowCount !== null && result.TotalRowCount !== undefined && result.TotalRowCount >= 0
              ? result.TotalRowCount
              : totalRowCountRef.current;

          if (result.TotalRowCount !== null && result.TotalRowCount !== undefined && result.TotalRowCount >= 0) {
            totalRowCountRef.current = result.TotalRowCount;
            setTotalRowCount(result.TotalRowCount);
          }

          // If rows were deleted on the server and the requested last page is now empty, automatically
          // navigate back to the new last page instead of stranding the user on an empty page.
          if (allowEmptyLastPageFallback && fetchedRows.length === 0 && targetPage > 1 && updatedTotal > 0) {
            const newLastPage = Math.max(1, Math.ceil(updatedTotal / targetPageSize));
            if (newLastPage < targetPage) {
              fetchServerPage(newLastPage, targetPageSize, targetSort, false, false);
              return;
            }
          }

          StorePageInCache(pageCacheRef.current, targetPage, fetchedRows, safeMaxCachedPages);
          currentPageRef.current = targetPage;
          pageSizeRef.current = targetPageSize;
          failedTargetRef.current = null;
          setCurrentPage(targetPage);
          setPageSize(targetPageSize);
          setPageRows(fetchedRows);
          setAllSortedRows(fetchedRows);
          setErrorMessage(null);
          setHasFailedPage(false);
        } catch (err) {
          if (!mountedRef.current || seq !== requestSeqRef.current) return;
          // Preserve prior valid rows and totalRowCount so user can retry or switch pages
          failedTargetRef.current = { Type: 'page', Page: targetPage, PageSize: targetPageSize, Sort: targetSort };
          setErrorMessage(err instanceof Error ? err.message : String(err));
          setHasFailedPage(true);
        } finally {
          if (mountedRef.current && seq === requestSeqRef.current) {
            setLoading(false);
          }
        }
      })();
    },
    [safeMaxCachedPages],
  );

  const runInitialLoad = reactLib.useCallback(
    (effectivePageSize: number, sortToApply: ViewerSortSpec | null) => {
      const opts = optionsRef.current;
      if (!opts.Enabled) {
        return;
      }
      const seq = ++requestSeqRef.current;
      const fetchLimit = Math.max(safeCacheLimit, effectivePageSize);

      originalRowsRef.current = null;
      allSortedRowsRef.current = null;
      pageCacheRef.current = new Map();
      cacheModeRef.current = 'loading';
      currentPageRef.current = 1;
      pageSizeRef.current = effectivePageSize;
      pendingPageAfterInitialRef.current = null;
      failedTargetRef.current = null;

      setCacheMode('loading');
      setCurrentPage(1);
      setPageSize(effectivePageSize);
      setLoading(true);
      setErrorMessage(null);
      setHasFailedPage(false);

      void (async () => {
        try {
          const result = await opts.FetchPage({
            StartRow: 0,
            MaxRows: fetchLimit,
            Sort: sortToApply,
            IsInitialLoad: true,
          });
          if (!mountedRef.current || seq !== requestSeqRef.current) return;

          if (!result.Success) {
            // QueryViewer OrderBy refusal during initial load while sorted: retry unsorted
            if (opts.RecoverOnOrderByRefusal && sortToApply && IsQueryOrderByRefusalError(result.ErrorMessage)) {
              activeSortRef.current = null;
              setActiveSort(null);
              setNoticeMessage('Server sorting is not supported for this query; showing unsorted results.');
              runInitialLoad(effectivePageSize, null);
              return;
            }
            failedTargetRef.current = { Type: 'initial' };
            setErrorMessage(result.ErrorMessage || 'Failed to load data.');
            setHasFailedPage(true);
            setPageRows([]);
            setAllSortedRows([]);
            setInitialWindowRows([]);
            setTotalRowCount(0);
            totalRowCountRef.current = 0;
            cacheModeRef.current = 'partial';
            setCacheMode('partial');
            return;
          }

          if (result.Metadata !== undefined) {
            opts.OnMetadataLoaded?.(result.Metadata, true);
          }

          const loadedRows = [...result.Rows];
          const authoritativeTotal =
            result.TotalRowCount !== null && result.TotalRowCount !== undefined && result.TotalRowCount >= 0
              ? Math.max(result.TotalRowCount, loadedRows.length)
              : loadedRows.length;

          totalRowCountRef.current = authoritativeTotal;
          setTotalRowCount(authoritativeTotal);

          const queuedPage = pendingPageAfterInitialRef.current;
          pendingPageAfterInitialRef.current = null;

          if (authoritativeTotal <= safeCacheLimit && loadedRows.length >= authoritativeTotal) {
            // FULL CACHE MODE: hold every row in memory; sort, filter, total & page client-side
            originalRowsRef.current = loadedRows;
            const sorted = SortViewerRecordsInMemory(loadedRows, sortToApply);
            allSortedRowsRef.current = sorted;
            cacheModeRef.current = 'full';
            const maxPage = Math.max(1, Math.ceil(sorted.length / effectivePageSize));
            const targetPage = queuedPage ? Math.min(Math.max(1, queuedPage), maxPage) : 1;
            const startIdx = (targetPage - 1) * effectivePageSize;
            currentPageRef.current = targetPage;
            setCacheMode('full');
            setCurrentPage(targetPage);
            setAllSortedRows(sorted);
            setInitialWindowRows(sorted);
            setPageRows(sorted.slice(startIdx, startIdx + effectivePageSize));
          } else {
            // PARTIAL CACHE MODE: preserve all rows fetched in the initial window (up to MaxCachedRows / MaxRows)
            // for non-grid displays, seed page 1 for Grid, and fetch subsequent Grid pages via SQL StartRow + MaxRows
            const firstPage = loadedRows.slice(0, effectivePageSize);
            const freshCache = new Map<number, DisplayRecord[]>();
            StorePageInCache(freshCache, 1, firstPage, safeMaxCachedPages);
            pageCacheRef.current = freshCache;
            cacheModeRef.current = 'partial';
            setCacheMode('partial');
            setInitialWindowRows(loadedRows);
            setAllSortedRows(firstPage);
            setPageRows(firstPage);
            if (queuedPage && queuedPage > 1) {
              const maxPage = Math.max(1, Math.ceil(authoritativeTotal / effectivePageSize));
              const clamped = Math.min(queuedPage, maxPage);
              if (clamped > 1) {
                setErrorMessage(null);
                setHasFailedPage(false);
                failedTargetRef.current = null;
                fetchServerPage(clamped, effectivePageSize, sortToApply, false);
                return;
              }
            }
          }
          setErrorMessage(null);
          setHasFailedPage(false);
          failedTargetRef.current = null;
        } catch (err) {
          if (!mountedRef.current || seq !== requestSeqRef.current) return;
          failedTargetRef.current = { Type: 'initial' };
          setErrorMessage(err instanceof Error ? err.message : String(err));
          setHasFailedPage(true);
          setPageRows([]);
          setAllSortedRows([]);
          setInitialWindowRows([]);
          setTotalRowCount(0);
          totalRowCountRef.current = 0;
          cacheModeRef.current = 'partial';
          setCacheMode('partial');
        } finally {
          if (mountedRef.current && seq === requestSeqRef.current) {
            setLoading(false);
          }
        }
      })();
    },
    [safeCacheLimit, safeMaxCachedPages, fetchServerPage],
  );

  // Sync prop-level PageSize updates cleanly (including while the first load is still in flight)
  reactLib.useEffect(() => {
    if (safeInitialPageSize !== pageSizeRef.current) {
      pageSizeRef.current = safeInitialPageSize;
      setPageSize(safeInitialPageSize);
      // If ResetKey/Enabled/MaxCachedRows also changed in this render, let the reset effect below issue the single load
      if (lastResetSigRef.current !== currentResetSig) {
        return;
      }
      if (cacheModeRef.current === 'loading') {
        runInitialLoad(safeInitialPageSize, activeSortRef.current);
      } else if (cacheModeRef.current === 'full' && allSortedRowsRef.current) {
        currentPageRef.current = 1;
        setCurrentPage(1);
        setPageRows(allSortedRowsRef.current.slice(0, safeInitialPageSize));
      } else if (cacheModeRef.current === 'partial') {
        fetchServerPage(1, safeInitialPageSize, activeSortRef.current, true);
      }
    }
  }, [safeInitialPageSize, currentResetSig, runInitialLoad, fetchServerPage]);

  // Reset to page 1 & reload whenever view/query/filter/parameters/limit change
  reactLib.useEffect(() => {
    lastResetSigRef.current = currentResetSig;
    activeSortRef.current = null;
    setActiveSort(null);
    setNoticeMessage(null);
    if (!options.Enabled) {
      requestSeqRef.current += 1;
      setPageRows([]);
      setAllSortedRows([]);
      setInitialWindowRows([]);
      setTotalRowCount(0);
      totalRowCountRef.current = 0;
      setLoading(false);
      setErrorMessage(null);
      setHasFailedPage(false);
      return;
    }
    runInitialLoad(pageSizeRef.current, null);
  }, [options.Enabled, options.ResetKey, safeCacheLimit, currentResetSig, runInitialLoad]);

  const handlePageChange = reactLib.useCallback(
    (nextPageRaw: number, nextPageSizeRaw: number) => {
      const nextSize = Math.max(1, Math.floor(nextPageSizeRaw || pageSizeRef.current));
      const sizeChanged = nextSize !== pageSizeRef.current;

      // Never cancel an in-flight initial load with fetchServerPage (would strand cacheMode in 'loading')
      if (cacheModeRef.current === 'loading') {
        if (sizeChanged) {
          runInitialLoad(nextSize, activeSortRef.current);
        } else {
          pendingPageAfterInitialRef.current = Math.max(1, Math.floor(nextPageRaw));
        }
        return;
      }

      const total = totalRowCountRef.current;
      const maxPage = Math.max(1, Math.ceil(total / nextSize));
      const nextPage = sizeChanged ? 1 : Math.min(Math.max(1, Math.floor(nextPageRaw)), maxPage);

      if (cacheModeRef.current === 'full' && allSortedRowsRef.current) {
        requestSeqRef.current += 1;
        currentPageRef.current = nextPage;
        pageSizeRef.current = nextSize;
        const startIdx = (nextPage - 1) * nextSize;
        setCurrentPage(nextPage);
        setPageSize(nextSize);
        setPageRows(allSortedRowsRef.current.slice(startIdx, startIdx + nextSize));
        setErrorMessage(null);
        setHasFailedPage(false);
        failedTargetRef.current = null;
        return;
      }

      fetchServerPage(nextPage, nextSize, activeSortRef.current, sizeChanged);
    },
    [fetchServerPage, runInitialLoad],
  );

  const handleSortChange = reactLib.useCallback(
    (field: string | null, direction: 'asc' | 'desc' | null) => {
      const nextSort: ViewerSortSpec | null =
        field && field.trim().length > 0 && (direction === 'asc' || direction === 'desc')
          ? { Field: field, Direction: direction }
          : null;

      activeSortRef.current = nextSort;
      setActiveSort(nextSort);
      setNoticeMessage(null);

      // If initial load is still determining full vs partial mode, restart initial load with the requested sort
      if (cacheModeRef.current === 'loading') {
        runInitialLoad(pageSizeRef.current, nextSort);
        return;
      }

      if (cacheModeRef.current === 'full' && originalRowsRef.current) {
        // FULL CACHE MODE: sort in memory, reset to page 1, zero server round trips
        requestSeqRef.current += 1;
        const sorted = nextSort
          ? SortViewerRecordsInMemory(originalRowsRef.current, nextSort)
          : [...originalRowsRef.current];
        allSortedRowsRef.current = sorted;
        currentPageRef.current = 1;
        setCurrentPage(1);
        setAllSortedRows(sorted);
        setInitialWindowRows(sorted);
        setPageRows(sorted.slice(0, pageSizeRef.current));
        setErrorMessage(null);
        setHasFailedPage(false);
        failedTargetRef.current = null;
        return;
      }

      // PARTIAL CACHE MODE: send sort to SQL server, clear cached pages, return to page 1
      fetchServerPage(1, pageSizeRef.current, nextSort, true);
    },
    [fetchServerPage, runInitialLoad],
  );

  const retryLastFailed = reactLib.useCallback(() => {
    const failed = failedTargetRef.current;
    if (!failed || failed.Type === 'initial') {
      runInitialLoad(pageSizeRef.current, activeSortRef.current);
      return;
    }
    fetchServerPage(failed.Page, failed.PageSize, failed.Sort, false);
  }, [runInitialLoad, fetchServerPage]);

  const allRowsForNonGrid = reactLib.useMemo(() => {
    const raw = cacheMode === 'full' ? allSortedRows : initialWindowRows;
    if (safeMaxNonGridRows !== undefined && raw.length > safeMaxNonGridRows) {
      return raw.slice(0, safeMaxNonGridRows);
    }
    return raw;
  }, [cacheMode, allSortedRows, initialWindowRows, safeMaxNonGridRows]);

  const fetchAllRowsForExport = reactLib.useCallback(
    async (source: 'view' | 'query', maxRecords: number = EXPORT_MAX_RECORDS): Promise<ViewerExportRowsResult> => {
      const limit = Math.max(1, Math.floor(maxRecords));
      const opts = optionsRef.current;

      // Full-cache mode already holds every matching row in memory (in active sort order).
      if (cacheModeRef.current === 'full' && allSortedRowsRef.current && totalRowCountRef.current <= limit) {
        return {
          Rows: allSortedRowsRef.current,
          TotalRowCount: totalRowCountRef.current,
          Truncated: false,
        };
      }

      if (!opts.Enabled) {
        return { Rows: [], TotalRowCount: 0, Truncated: false };
      }

      const collected: DisplayRecord[] = [];
      let offset = 0;
      let knownTotal = totalRowCountRef.current;
      let stoppedEarly = false;
      const sortToUse = activeSortRef.current;

      while (collected.length < limit) {
        const remaining = limit - collected.length;
        const reqMax = Math.min(EXPORT_FETCH_CHUNK_SIZE, remaining);
        const page = await opts.FetchPage({
          StartRow: offset,
          MaxRows: reqMax,
          Sort: sortToUse,
          IsInitialLoad: false,
        });
        if (!page.Success) {
          throw new Error(page.ErrorMessage || 'Failed to load rows for export.');
        }
        if (typeof page.TotalRowCount === 'number' && page.TotalRowCount >= 0) {
          knownTotal = Math.max(knownTotal, page.TotalRowCount);
        }
        if (page.Rows.length === 0) {
          if (knownTotal > 0 && collected.length < Math.min(knownTotal, limit)) {
            stoppedEarly = true;
          }
          break;
        }
        const space = limit - collected.length;
        if (page.Rows.length <= space) {
          for (let i = 0; i < page.Rows.length; i++) {
            collected.push(page.Rows[i]!);
          }
        } else {
          for (let i = 0; i < space; i++) {
            collected.push(page.Rows[i]!);
          }
        }
        offset += page.Rows.length;
        if (knownTotal > 0 && offset >= Math.min(knownTotal, limit)) {
          break;
        }
        if (page.Rows.length < reqMax && (knownTotal === 0 || offset >= knownTotal)) {
          break;
        }
      }

      const effectiveTotal = Math.max(knownTotal, collected.length);
      const truncated = effectiveTotal > limit;
      const note = truncated
        ? FormatExportLimitNotice(effectiveTotal, limit, source)
        : stoppedEarly
          ? `Export stopped early: downloaded ${collected.length.toLocaleString()} of ${effectiveTotal.toLocaleString()} expected rows because the server returned no more rows.`
          : undefined;
      return {
        Rows: collected,
        TotalRowCount: effectiveTotal,
        Truncated: truncated,
        ...(note ? { Note: note } : {}),
      };
    },
    [],
  );

  return {
    PageRows: pageRows,
    AllCachedRows: allSortedRows,
    AllRowsForNonGrid: allRowsForNonGrid,
    CurrentPage: currentPage,
    PageSize: pageSize,
    TotalRowCount: totalRowCount,
    CacheMode: cacheMode,
    ActiveSort: activeSort,
    Loading: loading,
    ErrorMessage: errorMessage,
    NoticeMessage: noticeMessage,
    HasFailedPage: hasFailedPage,
    HandlePageChange: handlePageChange,
    HandleSortChange: handleSortChange,
    RetryLastFailed: retryLastFailed,
    FetchAllRowsForExport: fetchAllRowsForExport,
  };
}
