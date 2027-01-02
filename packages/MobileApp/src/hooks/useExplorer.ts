/**
 * Data hooks for the Explorer surface (entities, records, queries, dashboards).
 * All wrap the `@/data/services/explorer` service layer: entity/query lookups
 * read from MJ's in-memory Metadata (synchronous, cheap), while records, query
 * runs, and dashboards hit RunView/RunQuery. Every hook gates on the MJ
 * provider's `status === 'ready'` and returns `null`/idle until then.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useMJ } from '@/providers/mj-provider';
import { useEntityChange } from '@/hooks/useEntityChange';
import {
    LoadEntities, LoadEntityRecords, LoadRecordDetail,
    LoadQueries, runQuery, LoadDashboards, LoadDashboard,
    EntityCount, QueryCount,
    type EntityListItem, type EntityRecordsLoad, type RecordDetailLoad,
    type QueryListItem, type QueryRunResult, type DashboardListItem, type DashboardLoad,
} from '@/data/services/explorer';
import {
    LoadRecordForEdit, SaveRecord,
    type RecordEditLoad, type RecordSaveResult, type FieldValue, type FieldValidationError,
} from '@/data/services/record-edit';

/**
 * Hub counts for the Explorer landing screen — number of entities, queries,
 * and dashboards. Entity/query counts come from in-memory Metadata (cheap);
 * the dashboard count requires a `LoadDashboards` fetch (errors coalesce to an
 * empty list). Guarded by a cancellation flag.
 *
 * @returns `{ entities, queries, dashboards }` counts, or `null` until loaded.
 */
export function UseExplorerCounts() {
    const { status } = useMJ();
    const [counts, setCounts] = useState<{ entities: number; queries: number; dashboards: number } | null>(null);

    useEffect(() => {
        if (status !== 'ready') return;
        let cancelled = false;
        (async () => {
            const dashboards = await LoadDashboards().catch(() => []);
            if (cancelled) return;
            setCounts({ entities: EntityCount(), queries: QueryCount(), dashboards: dashboards.length });
        })();
        return () => { cancelled = true; };
    }, [status]);

    return counts;
}

/** @deprecated Use {@link UseExplorerCounts}. */
export function useExplorerCounts() {
    return UseExplorerCounts();
}

/**
 * Lists all entities from in-memory Metadata via `LoadEntities` (synchronous).
 * @returns The {@link EntityListItem}[] once MJ is `ready`, else `null`; on any
 *   error resolves to an empty array.
 */
export function UseEntities() {
    const { status } = useMJ();
    const [entities, setEntities] = useState<EntityListItem[] | null>(null);
    useEffect(() => {
        if (status !== 'ready') return;
        try { setEntities(LoadEntities()); } catch { setEntities([]); }
    }, [status]);
    return entities;
}

/** @deprecated Use {@link UseEntities}. */
export function useEntities() {
    return UseEntities();
}

/** Debounce delay (ms) applied to live search text in UseEntityRecords before querying MJAPI. */
export const DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS = 250; // Debounce keystrokes so typing does not flood RunView

/**
 * Pure monotonic request-epoch tracker used by {@link UseEntityRecords} to drop
 * out-of-order `refresh()` and cross-query `loadMore()` responses.
 */
export class EntityRecordsRequestGuard {
    private epoch = 0;
    private committedEpoch: number | null = null;
    private refreshing = false;

    /** Begin a new query epoch (invalidating all earlier in-flight refreshes and loadMore calls). */
    public NextEpoch(): number {
        this.epoch += 1;
        this.refreshing = true;
        return this.epoch;
    }

    /** Current active epoch (captured by `loadMore()` before awaiting). */
    public get CurrentEpoch(): number {
        return this.epoch;
    }

    /** Epoch that the rows on screen belong to, or `null` before any refresh commits. */
    public get CommittedEpoch(): number | null {
        return this.committedEpoch;
    }

    /** Whether a `refresh()` for the current epoch is still in flight. */
    public get IsRefreshing(): boolean {
        return this.refreshing;
    }

    /** Returns `true` iff `token` still matches the latest active epoch. */
    public IsCurrent(token: number): boolean {
        return token === this.epoch;
    }

    /** Records that the rows on screen belong to the given refresh epoch, if it still matches the active epoch. */
    public CommitRefresh(token: number): boolean {
        if (token !== this.epoch) {
            return false;
        }
        this.committedEpoch = token;
        return true;
    }

    /** Clears the in-flight refresh flag if `token` still matches the active epoch. */
    public FinishRefresh(token: number): void {
        if (token === this.epoch) {
            this.refreshing = false;
        }
    }

    /**
     * Returns the active epoch when `loadMore()` may safely use the committed cursor,
     * or `null` while a refresh is in flight or has not committed for the current epoch.
     */
    public TryBeginLoadMore(): number | null {
        if (this.refreshing || this.committedEpoch !== this.epoch) {
            return null;
        }
        return this.epoch;
    }
}

/**
 * Loads paginated records for a named entity via `LoadEntityRecords` (`ViewerQueryPlanner` + `FieldFormatterCore`).
 * Debounces live search updates and guards both `refresh()` and `loadMore()` with a monotonic request epoch
 * so out-of-order responses or stale page-2 loads cannot overwrite or pollute newer results.
 * @param entityName The entity to query; `undefined` keeps the hook idle.
 * @param searchString Optional server-side search string (`UserSearchString`).
 * @returns `{ data, loading, loadingMore, hasMore, error, refresh, loadMore }`.
 */
export function UseEntityRecords(entityName: string | undefined, searchString?: string) {
    const { status } = useMJ();
    const normalizedSearch = searchString?.trim() || '';
    const [debouncedSearch, setDebouncedSearch] = useState(normalizedSearch);
    const [dataState, setDataState] = useState<{ data: EntityRecordsLoad | null; epoch: number | null }>({
        data: null,
        epoch: null,
    });
    const [loading, setLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<Error | null>(null);
    const dataRef = useRef<EntityRecordsLoad | null>(null);
    const dataEpochRef = useRef<number | null>(null);
    const dataQueryKeyRef = useRef<string | null>(null);
    const loadingRef = useRef(false);
    const loadingMoreRef = useRef(false);
    const guardRef = useRef<EntityRecordsRequestGuard | null>(null);
    if (!guardRef.current) {
        guardRef.current = new EntityRecordsRequestGuard();
    }
    const data = dataState.data;
    const activeQueryKey = `${entityName ?? ''}\0${debouncedSearch}`;
    dataRef.current = data;

    // Debounce live search edits (immediate when cleared or matching current debounced value).
    useEffect(() => {
        if (normalizedSearch === debouncedSearch) return;
        if (!normalizedSearch) {
            setDebouncedSearch('');
            return;
        }
        const timer = setTimeout(() => {
            setDebouncedSearch(normalizedSearch);
        }, DEFAULT_ENTITY_SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [normalizedSearch, debouncedSearch]);

    const refresh = useCallback(async () => {
        if (status !== 'ready' || !entityName) return;
        const guard = guardRef.current!;
        const epoch = guard.NextEpoch();
        loadingRef.current = true;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        setLoading(true);
        setError(null);
        try {
            const firstPage = await LoadEntityRecords(entityName, {
                StartRow: 0,
                UserSearchString: debouncedSearch || null,
            });
            if (!guard.CommitRefresh(epoch)) return;
            dataEpochRef.current = epoch;
            dataQueryKeyRef.current = activeQueryKey;
            dataRef.current = firstPage;
            setDataState({ data: firstPage, epoch });
        } catch (e) {
            if (!guard.IsCurrent(epoch)) return;
            // The rows on screen still belong to this query, so paging continues from them.
            if (dataQueryKeyRef.current === activeQueryKey && guard.CommitRefresh(epoch)) {
                dataEpochRef.current = epoch;
                setDataState((prev) => ({ ...prev, epoch }));
            }
            setError(e instanceof Error ? e : new Error(String(e)));
        } finally {
            guard.FinishRefresh(epoch);
            if (guard.IsCurrent(epoch)) {
                loadingRef.current = false;
                setLoading(false);
            }
        }
    }, [status, entityName, debouncedSearch, activeQueryKey]);

    const loadMore = useCallback(async () => {
        const current = dataRef.current;
        const guard = guardRef.current!;
        const epoch = guard.TryBeginLoadMore();
        if (
            status !== 'ready' ||
            !entityName ||
            !current ||
            !current.HasMore ||
            loadingRef.current ||
            loadingMoreRef.current ||
            epoch === null ||
            dataEpochRef.current !== epoch ||
            dataQueryKeyRef.current !== activeQueryKey
        ) {
            return;
        }
        loadingMoreRef.current = true;
        setLoadingMore(true);
        try {
            const nextPage = await LoadEntityRecords(entityName, {
                StartRow: current.NextStartRow,
                UserSearchString: debouncedSearch || null,
                PreviousCountFingerprint: current.CountFingerprint,
                PreviousTotalRowCount: current.TotalRowCount,
            });
            if (!guard.IsCurrent(epoch) || dataEpochRef.current !== epoch) return;
            if (nextPage) {
                setDataState((prev) => {
                    if (!guard.IsCurrent(epoch) || prev.epoch !== epoch) {
                        return prev;
                    }
                    if (!prev.data) {
                        return { data: nextPage, epoch };
                    }
                    const seen = new Set(prev.data.Rows.map((r) => r.id));
                    const mergedRows = [...prev.data.Rows, ...nextPage.Rows.filter((r) => !seen.has(r.id))];
                    return {
                        epoch,
                        data: {
                            ...nextPage,
                            Rows: mergedRows,
                            TotalShown: mergedRows.length,
                        },
                    };
                });
            }
        } catch (e) {
            if (!guard.IsCurrent(epoch)) return;
            setError(e instanceof Error ? e : new Error(String(e)));
        } finally {
            if (guard.IsCurrent(epoch)) {
                loadingMoreRef.current = false;
                setLoadingMore(false);
            }
        }
    }, [status, entityName, debouncedSearch, activeQueryKey]);

    // Invalidate any in-flight work on unmount so late resolutions cannot update state.
    useEffect(() => {
        const guard = guardRef.current!;
        return () => {
            guard.NextEpoch();
        };
    }, []);

    useEffect(() => { void refresh(); }, [refresh]);

    // Reactive: any save/delete of a record of this entity (e.g. an edit elsewhere
    // in the app) refreshes the list in place — engine-agnostic, via MJ's global
    // BaseEntity event bus.
    const reactiveRefresh = useCallback(() => { void refresh(); }, [refresh]);
    useEntityChange(entityName, reactiveRefresh);
    // Backstop: also refetch when the screen regains focus.
    useFocusEffect(reactiveRefresh);

    return {
        data,
        loading,
        loadingMore,
        hasMore: data?.HasMore ?? false,
        error,
        refresh,
        loadMore,
    };
}

/** @deprecated Use {@link UseEntityRecords}. */
export function useEntityRecords(entityName: string | undefined, searchString?: string) {
    return UseEntityRecords(entityName, searchString);
}

/**
 * Loads the full field detail for a single record via `LoadRecordDetail`
 * (RunView). Cancellation-guarded against id changes / unmount.
 * @param entityName The entity of the record.
 * @param recordId The primary key of the record; both args must be defined for
 *   the hook to load.
 * @returns `{ data, loading, error }` — the {@link RecordDetailLoad} (or
 *   `null`), in-flight flag, and last error.
 */
export function UseRecordDetail(entityName: string | undefined, recordId: string | undefined) {
    const { status } = useMJ();
    const [data, setData] = useState<RecordDetailLoad | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);
    // Monotonic request token so a slow load can't overwrite a newer one.
    const requestRef = useRef(0);

    const refresh = useCallback(async () => {
        if (status !== 'ready' || !entityName || !recordId) return;
        const token = ++requestRef.current;
        setLoading(true);
        setError(null);
        try {
            const d = await LoadRecordDetail(entityName, recordId);
            if (requestRef.current === token) setData(d);
        } catch (e) {
            if (requestRef.current === token) setError(e instanceof Error ? e : new Error(String(e)));
        } finally {
            if (requestRef.current === token) setLoading(false);
        }
    }, [status, entityName, recordId]);

    useEffect(() => { void refresh(); }, [refresh]);

    // Reactive: a save/delete of this entity (e.g. after editing this record)
    // re-reads the detail in place. Backstop: refetch on screen focus.
    const reactiveRefresh = useCallback(() => { void refresh(); }, [refresh]);
    useEntityChange(entityName, reactiveRefresh);
    useFocusEffect(reactiveRefresh);

    return { data, loading, error, refresh };
}

/** @deprecated Use {@link UseRecordDetail}. */
export function useRecordDetail(entityName: string | undefined, recordId: string | undefined) {
    return UseRecordDetail(entityName, recordId);
}

/**
 * Edit-mode companion to {@link useRecordDetail}. Loads a record into an editable
 * form model via `LoadRecordForEdit`, owns the mutable `values` bag + inline
 * validation `errors`, and exposes `setValue`/`save` handlers. Cancellation-guarded
 * against id changes / unmount. Save failures are captured into `errors`/the
 * returned {@link RecordSaveResult} rather than thrown.
 *
 * @param entityName The entity of the record; `undefined` keeps the hook idle.
 * @param recordId The primary key of the record; both args must be defined to load.
 * @returns `{ load, values, errors, loading, saving, error, canUpdate, setValue, save }`.
 */
export function UseRecordEditor(entityName: string | undefined, recordId: string | undefined) {
    const { status } = useMJ();
    const [load, setLoad] = useState<RecordEditLoad | null>(null);
    const [values, setValues] = useState<Record<string, FieldValue>>({});
    const [errors, setErrors] = useState<FieldValidationError[]>([]);
    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        if (status !== 'ready' || !entityName || !recordId) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        (async () => {
            try {
                const l = await LoadRecordForEdit(entityName, recordId);
                if (cancelled) return;
                setLoad(l);
                setValues(l ? { ...l.values } : {});
                setErrors([]);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [status, entityName, recordId]);

    /** Update one field value and clear any inline error previously shown for it. */
    const setValue = useCallback((key: string, value: FieldValue) => {
        setValues((prev) => ({ ...prev, [key]: value }));
        setErrors((prev) => prev.filter((e) => e.key !== key));
    }, []);

    /** Validate + persist the current edits; surfaces field errors into `errors`. */
    const save = useCallback(async (): Promise<RecordSaveResult> => {
        if (!load) return { success: false, Error: 'Nothing to save.' };
        setSaving(true);
        setErrors([]);
        try {
            const result = await SaveRecord(load, values);
            if (!result.success && result.ValidationErrors) setErrors(result.ValidationErrors);
            return result;
        } finally {
            setSaving(false);
        }
    }, [load, values]);

    return { load, values, errors, loading, saving, error, canUpdate: load?.CanUpdate ?? false, setValue, save };
}

/** @deprecated Use {@link UseRecordEditor}. */
export function useRecordEditor(entityName: string | undefined, recordId: string | undefined) {
    return UseRecordEditor(entityName, recordId);
}

/**
 * Lists all saved queries from in-memory Metadata via `LoadQueries`.
 * @returns The {@link QueryListItem}[] once MJ is `ready`, else `null`; on any
 *   error resolves to an empty array.
 */
export function UseQueries() {
    const { status } = useMJ();
    const [queries, setQueries] = useState<QueryListItem[] | null>(null);
    useEffect(() => {
        if (status !== 'ready') return;
        try { setQueries(LoadQueries()); } catch { setQueries([]); }
    }, [status]);
    return queries;
}

/** @deprecated Use {@link UseQueries}. */
export function useQueries() {
    return UseQueries();
}

/**
 * Runs a saved query via `runQuery` (RunQuery) and exposes its tabular result.
 * Auto-runs on mount/id-change; can be re-run manually with parameters. Errors
 * are captured into the result as `{ success: false, errorMessage }` rather
 * than thrown.
 *
 * @param queryId The query to run; `undefined` keeps the hook idle.
 * @returns `{ result, loading, run }` — the {@link QueryRunResult} (or `null`),
 *   in-flight flag, and a `run(parameters?)` handler.
 */
export function UseQueryRun(queryId: string | undefined, initialParameters?: Record<string, unknown>) {
    const { status } = useMJ();
    const [result, setResult] = useState<QueryRunResult | null>(null);
    const [loading, setLoading] = useState(false);

    /** Execute the query; captures failures into `result` instead of throwing. */
    const run = useCallback(async (parameters?: Record<string, unknown>) => {
        if (status !== 'ready' || !queryId) return;
        setLoading(true);
        try { setResult(await runQuery(queryId, parameters ?? initialParameters)); }
        catch (e) { setResult({ Columns: [], Rows: [], RowCount: 0, success: false, errorMessage: e instanceof Error ? e.message : String(e) }); }
        finally { setLoading(false); }
    }, [status, queryId, initialParameters]);

    useEffect(() => { void run(); }, [run]);
    return { result, loading, run };
}

/** @deprecated Use {@link UseQueryRun}. */
export function useQueryRun(queryId: string | undefined, initialParameters?: Record<string, unknown>) {
    return UseQueryRun(queryId, initialParameters);
}

/**
 * Loads the list of dashboards via `LoadDashboards` (async). Cancellation-
 * guarded; errors coalesce to an empty list.
 * @returns The {@link DashboardListItem}[] once loaded, else `null`.
 */
export function UseDashboards() {
    const { status } = useMJ();
    const [dashboards, setDashboards] = useState<DashboardListItem[] | null>(null);
    useEffect(() => {
        if (status !== 'ready') return;
        let cancelled = false;
        LoadDashboards().then((d) => { if (!cancelled) setDashboards(d); }).catch(() => { if (!cancelled) setDashboards([]); });
        return () => { cancelled = true; };
    }, [status]);
    return dashboards;
}

/** @deprecated Use {@link UseDashboards}. */
export function useDashboards() {
    return UseDashboards();
}

/**
 * Loads a single dashboard resolved into renderable parts via `LoadDashboard`.
 * Cancellation-guarded against id changes / unmount.
 * @param dashboardId The dashboard to load; `undefined` keeps the hook idle.
 * @returns `{ dashboard, loading, error }` — the {@link DashboardLoad} (or
 *   `null`), in-flight flag, and last error.
 */
export function UseDashboard(dashboardId: string | undefined) {
    const { status } = useMJ();
    const [dashboard, setDashboard] = useState<DashboardLoad | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        if (status !== 'ready' || !dashboardId) return;
        let cancelled = false;
        setLoading(true);
        setError(null);
        (async () => {
            try {
                const d = await LoadDashboard(dashboardId);
                if (!cancelled) setDashboard(d);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [status, dashboardId]);

    return { dashboard, loading, error };
}

/** @deprecated Use {@link UseDashboard}. */
export function useDashboard(dashboardId: string | undefined) {
    return UseDashboard(dashboardId);
}
