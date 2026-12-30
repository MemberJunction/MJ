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

import type { DisplayRecord, SortState } from '@memberjunction/display-core';
import type { SimpleExecuteQueryParams } from '@memberjunction/interactive-component-types';

/** Default rows per page for React `<UserViewViewer>` and `<QueryViewer>`. */
export const DEFAULT_VIEWER_PAGE_SIZE = 25; // Matches standard interactive grid page density

/** Default row threshold below which all rows are cached in memory for client-side paging/sorting. */
export const DEFAULT_VIEWER_MAX_CACHED_ROWS = 1000; // Matches 6.2 EntityDataGrid maxCachedRows default

/** Maximum number of server pages retained in partial cache mode before oldest-first eviction. */
export const MAX_CACHED_VIEWER_PAGES = 10; // Matches 6.2 EntityDataGrid 10-page FIFO cache cap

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

export interface ViewerReactHooks {
  useState: <T>(initial: T | (() => T)) => [T, (next: T | ((prev: T) => T)) => void];
  useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => void;
  useMemo: <T>(factory: () => T, deps: readonly unknown[]) => T;
  useCallback: <T extends Function>(callback: T, deps: readonly unknown[]) => T;
  useRef?: <T>(initial: T) => { current: T };
}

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
 * Sorts records in memory with nulls-last ordering (matching SQL/database provider behavior),
 * handling numbers, Dates, numeric strings, and locale strings deterministically.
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
 * Formats a {@link ViewerSortSpec} into a SQL `ORDER BY` clause for `ExecuteView`.
 */
export function BuildViewOrderByClause(sort: ViewerSortSpec | null): string | undefined {
  if (!sort || !sort.Field.trim()) {
    return undefined;
  }
  const safeField = sort.Field.replace(/\]/g, ']]');
  return `[${safeField}] ${sort.Direction === 'desc' ? 'DESC' : 'ASC'}`;
}

/**
 * Formats a {@link ViewerSortSpec} into structured `OrderBy` clauses for `ExecuteQuery` (#8310).
 */
export function BuildQueryOrderByClauses(sort: ViewerSortSpec | null): SimpleExecuteQueryParams['orderBy'] {
  if (!sort || !sort.Field.trim()) {
    return undefined;
  }
  return [{ Field: sort.Field, Direction: sort.Direction === 'desc' ? 'DESC' : 'ASC' }];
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
  IsGridView: boolean;
}): string {
  const totalPages = Math.max(1, Math.ceil(params.TotalRowCount / Math.max(1, params.PageSize)));
  const totalStr = params.TotalRowCount.toLocaleString('en-US');
  if (params.IsGridView) {
    return `Server-paged results: showing page ${params.CurrentPage.toLocaleString('en-US')} of ${totalPages.toLocaleString('en-US')} (${totalStr} total records). Sorting and paging run in SQL.`;
  }
  return `Partial result: displaying ${params.PageRowCount.toLocaleString('en-US')} of ${totalStr} matching records (page ${params.CurrentPage.toLocaleString('en-US')} of ${totalPages.toLocaleString('en-US')}). Switch to Grid to page through all records.`;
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
  /** Maximum pages cached in partial mode (oldest evicted first). */
  readonly MaxCachedPages?: number;
  /** Performs one SQL/utility fetch. */
  readonly FetchPage: (request: AdaptivePageFetchRequest) => Promise<AdaptivePageFetchResult<TMeta>>;
  /** Optional callback invoked when a fetch succeeds with metadata (e.g. view/query descriptor). */
  readonly OnMetadataLoaded?: (metadata: TMeta) => void;
  /** When true (QueryViewer), automatically clears sort and retries unsorted if server refuses `OrderBy`. */
  readonly RecoverOnOrderByRefusal?: boolean;
}

export interface AdaptiveViewerState {
  readonly PageRows: readonly DisplayRecord[];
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
  const safeMaxCachedPages = Math.max(1, Math.floor(options.MaxCachedPages ?? MAX_CACHED_VIEWER_PAGES));

  const [pageRows, setPageRows] = reactLib.useState<DisplayRecord[]>([]);
  const [allSortedRows, setAllSortedRows] = reactLib.useState<DisplayRecord[]>([]);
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

  const runInitialLoad = reactLib.useCallback((effectivePageSize: number, sortToApply: ViewerSortSpec | null) => {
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
    failedTargetRef.current = null;

    setCacheMode('loading');
    setCurrentPage(1);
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
          failedTargetRef.current = { Type: 'initial' };
          setErrorMessage(result.ErrorMessage || 'Failed to load data.');
          setHasFailedPage(true);
          setPageRows([]);
          setAllSortedRows([]);
          setTotalRowCount(0);
          totalRowCountRef.current = 0;
          cacheModeRef.current = 'partial';
          setCacheMode('partial');
          return;
        }

        if (result.Metadata !== undefined) {
          opts.OnMetadataLoaded?.(result.Metadata);
        }

        const loadedRows = [...result.Rows];
        const authoritativeTotal =
          result.TotalRowCount !== null && result.TotalRowCount !== undefined && result.TotalRowCount >= 0
            ? Math.max(result.TotalRowCount, loadedRows.length)
            : loadedRows.length;

        totalRowCountRef.current = authoritativeTotal;
        setTotalRowCount(authoritativeTotal);

        if (authoritativeTotal <= safeCacheLimit && loadedRows.length >= authoritativeTotal) {
          // FULL CACHE MODE: hold every row in memory; sort & page client-side
          originalRowsRef.current = loadedRows;
          const sorted = SortViewerRecordsInMemory(loadedRows, sortToApply);
          allSortedRowsRef.current = sorted;
          cacheModeRef.current = 'full';
          setCacheMode('full');
          setAllSortedRows(sorted);
          setPageRows(sorted.slice(0, effectivePageSize));
        } else {
          // PARTIAL CACHE MODE: seed page 1 from initial fetch, fetch other pages via SQL StartRow + MaxRows
          const firstPage = loadedRows.slice(0, effectivePageSize);
          const freshCache = new Map<number, DisplayRecord[]>();
          StorePageInCache(freshCache, 1, firstPage, safeMaxCachedPages);
          pageCacheRef.current = freshCache;
          cacheModeRef.current = 'partial';
          setCacheMode('partial');
          setAllSortedRows(firstPage);
          setPageRows(firstPage);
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
  }, [safeCacheLimit, safeMaxCachedPages]);

  const fetchServerPage = reactLib.useCallback(
    (targetPage: number, targetPageSize: number, targetSort: ViewerSortSpec | null, clearCacheFirst: boolean) => {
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
            opts.OnMetadataLoaded?.(result.Metadata);
          }

          const fetchedRows = [...result.Rows];
          StorePageInCache(pageCacheRef.current, targetPage, fetchedRows, safeMaxCachedPages);

          if (result.TotalRowCount !== null && result.TotalRowCount !== undefined && result.TotalRowCount >= 0) {
            totalRowCountRef.current = result.TotalRowCount;
            setTotalRowCount(result.TotalRowCount);
          }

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

  // Sync prop-level PageSize updates cleanly
  reactLib.useEffect(() => {
    if (safeInitialPageSize !== pageSizeRef.current) {
      pageSizeRef.current = safeInitialPageSize;
      setPageSize(safeInitialPageSize);
      if (cacheModeRef.current === 'full' && allSortedRowsRef.current) {
        currentPageRef.current = 1;
        setCurrentPage(1);
        setPageRows(allSortedRowsRef.current.slice(0, safeInitialPageSize));
      } else if (cacheModeRef.current === 'partial') {
        fetchServerPage(1, safeInitialPageSize, activeSortRef.current, true);
      }
    }
  }, [safeInitialPageSize]);

  // Reset to page 1 & reload whenever view/query/filter/parameters/limit change
  reactLib.useEffect(() => {
    activeSortRef.current = null;
    setActiveSort(null);
    setNoticeMessage(null);
    if (!options.Enabled) {
      requestSeqRef.current += 1;
      setPageRows([]);
      setAllSortedRows([]);
      setTotalRowCount(0);
      totalRowCountRef.current = 0;
      setLoading(false);
      setErrorMessage(null);
      setHasFailedPage(false);
      return;
    }
    runInitialLoad(pageSizeRef.current, null);
  }, [options.Enabled, options.ResetKey, safeCacheLimit]);

  const handlePageChange = reactLib.useCallback(
    (nextPageRaw: number, nextPageSizeRaw: number) => {
      const nextSize = Math.max(1, Math.floor(nextPageSizeRaw || pageSizeRef.current));
      const sizeChanged = nextSize !== pageSizeRef.current;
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
    [fetchServerPage],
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
        setPageRows(sorted.slice(0, pageSizeRef.current));
        setErrorMessage(null);
        setHasFailedPage(false);
        failedTargetRef.current = null;
        return;
      }

      // PARTIAL CACHE MODE: send sort to SQL server, clear cached pages, return to page 1
      fetchServerPage(1, pageSizeRef.current, nextSort, true);
    },
    [fetchServerPage],
  );

  const retryLastFailed = reactLib.useCallback(() => {
    const failed = failedTargetRef.current;
    if (!failed || failed.Type === 'initial') {
      runInitialLoad(pageSizeRef.current, activeSortRef.current);
      return;
    }
    fetchServerPage(failed.Page, failed.PageSize, failed.Sort, false);
  }, [runInitialLoad, fetchServerPage]);

  return {
    PageRows: pageRows,
    AllRowsForNonGrid: cacheMode === 'full' ? allSortedRows : pageRows,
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
  };
}
