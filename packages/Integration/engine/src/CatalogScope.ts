import { AsyncLocalStorage } from 'node:async_hooks';
import { BaseEntity, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import {
    CATALOG_EDGE_COLUMNS,
    CATALOG_FIELD_COLUMNS,
    CATALOG_OBJECT_COLUMNS,
    CatalogDependencyEdge,
    CatalogScopeData,
    ENTITY_COMPANY_INTEGRATION_OBJECTS,
    ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
    IntegrationEngineBase,
    ProjectCatalogObjects,
} from '@memberjunction/integration-engine-base';
import { CompanyIntegrationCatalogReadFailed } from './CatalogWriter.js';

/**
 * Which connection's catalog the code currently running belongs to.
 *
 * The problem this solves: every read of the integration catalog is keyed by INTEGRATION id, which
 * is shared by every connection of a connector. Threading a connection id down to each of them is
 * not viable — there are twenty-two call sites inside the REST connector base alone, and the
 * connectors that call them live in a separate repository and must keep compiling unchanged.
 *
 * So the connection id travels out of band. An operation that belongs to one connection runs inside
 * `RunInCatalogScope`, and the reads underneath it resolve per-connection without being told.
 *
 * This is the same mechanism the sync loop already uses for its own run context, in this very
 * package — `IntegrationEngine` imports `AsyncLocalStorage` for `runContext` and enters it around
 * each run and each write batch. Async context propagates across `await`, `Promise.all` and timer
 * callbacks, so a scope entered at the top of a run covers everything the run does.
 *
 * WHAT IT DOES NOT COVER, and why that is safe: a callback scheduled OUTSIDE the scope and invoked
 * inside it sees no scope, and so does a task handed to a worker thread or another process. Both
 * fall back to the shared catalog, which is the pre-existing behaviour — over-broad, never wrong
 * about what exists. The failure mode of a missed scope is therefore the old behaviour, not a
 * corrupt one. The failure mode that WOULD be dangerous — a per-connection write landing on the
 * shared rows — cannot happen here, because the write path takes an explicit connection id and
 * never consults this scope.
 */
export interface CatalogScopeState {
    companyIntegrationID: string;
    /**
     * Set by an owner that warms every object before reading its fields — the sync loop. Inside
     * such a scope a read of a cold object is a missed warm site and throws; everywhere else it
     * answers empty. See {@link RunInWarmedCatalogScope}.
     */
    requireWarmFields?: boolean;
}

const storage = new AsyncLocalStorage<CatalogScopeState>();

// ── The per-connection catalog is supplied per scope (MJ-RUN-43) ────────────────────────────────
//
// It used to be two boot-time CacheLocal datasets in integration-engine-base, which loaded EVERY
// connection's objects AND fields as BaseEntity rows and held them for the process lifetime. On a
// NetForum catalog that is 97,414 field entities and a ~3.8 GB FLOOR on a 4748 MB ceiling, measured
// on an idle process with nothing running (2026-09-19).
//
// Three access patterns were being served by one resident copy, which is why it had to be whole:
//   objects — every consumer walks them; 888 rows, one row each. Cheap. Load them all.
//   edges   — ONLY the dependency sort needs every field that points at another object, and only
//             3 columns of each. Load those as plain rows, never entities.
//   fields  — everything else wants ONE object's fields. A row-bounded cache, warmed per object.
//
// Measured shape that sets the bound: 888 objects, avg 117 fields, MAX 2,539. A cache counted in
// OBJECTS worst-cases at ~81k rows when wide objects meet, so the bound is on ROWS. An object being
// read is pinned so it cannot be evicted by its neighbours mid-flight.
//
// Every read below BYPASSES the query cache. These entities' cached answers are not invalidated by
// the writes a discovery makes, so a cached answer taken before a write keeps being served after it
// — on tenants whose cache is shared and external to the process, across restarts as well. That is
// how a first discovery came to see every object as keyless (see CatalogWriter.viewRows), and a
// scope loaded from the cache would freeze a connection's catalog at whatever was read first.

/** Ceiling on the full field rows held for all connections together. Pinned rows may exceed it. */
export const FIELD_ROW_BUDGET = 10_000;
/** Owner ids per edge-set statement. A large catalog is a handful of statements, not one huge one. */
const EDGE_READ_CHUNK = 200;
/**
 * Objects per batched field-warming query. Keeps each `IN (...)` read to a modest slice of
 * {@link FIELD_ROW_BUDGET} (~20 × ~117 avg fields ≈ 2.3k rows on a wide catalog) so a budget-capped
 * warm stops near the ceiling without issuing one query per object.
 */
const FIELD_WARM_BATCH_SIZE = 20;

interface CatalogEntry {
    Objects: BaseEntity[];
    Edges: CatalogDependencyEdge[];
}

interface WarmEntry {
    rows: BaseEntity[];
    /** Normalised id of the connection whose scope warmed it ('' outside a scope). */
    owner: string;
}

const catalogCache = new Map<string, CatalogEntry>();
const catalogLoads = new Map<string, Promise<CatalogEntry>>();
/** Warm field rows by normalised object id. Map order is recency: the first entry is the oldest. */
const fieldCache = new Map<string, WarmEntry>();
/** The same rows as `fieldCache`, in the shape the engine base reads. Kept in step with it. */
const warmRows = new Map<string, BaseEntity[]>();
const fieldLoads = new Map<string, Promise<void>>();
/** Pin COUNTS, not a set: two maps reading one parent each pin it, and one finishing must not unpin the other. */
const pins = new Map<string, number>();
let fieldRowCount = 0;
/**
 * Monotonic generation counter bumped whenever `fieldCache`/`warmRows` mutates (store, drop, or
 * eviction). Downstream per-connector memos such as `BaseRESTIntegrationConnector.GetCachedFields`
 * include this counter in their invalidation key so dropping or refreshing per-connection rows
 * immediately invalidates them without touching the shared `IntegrationObjectFields` array.
 */
let fieldCacheVersion = 0;

const TELEMETRY: RunViewParams['Telemetry'] = {
    Exempt: true,
    Reason: 'Per-connection catalog read for the catalog scope; a cached answer predates the writes it must observe',
};

function engineUser(): UserInfo {
    // BaseEngine keeps the user it was configured with. Scope entry has no user of its own unless
    // the caller passes one, and must not invent one: a catalog read before Config is a bug, not a
    // condition to paper over.
    const user = IntegrationEngineBase.Instance.ContextUser;
    if (!user) {
        throw new Error('PER_CONNECTION_CATALOG_NO_USER: catalog scope entered before IntegrationEngineBase.Config() and without a context user.');
    }
    return user;
}

/** A workspace with this code but not the migration has nothing to load — and must not try. */
function catalogEntitiesRegistered(): boolean {
    try {
        // The provider the integration engine was configured with, not the process-global one.
        const md = IntegrationEngineBase.Instance.ProviderToUse;
        return !!md?.EntityByName(ENTITY_COMPANY_INTEGRATION_OBJECTS) && !!md?.EntityByName(ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS);
    } catch {
        return false;
    }
}

async function readRows<T>(params: RunViewParams, user: UserInfo): Promise<T[]> {
    const res = await new RunView().RunView<T>({ ...params, BypassCache: true, IgnoreMaxRows: true, Telemetry: TELEMETRY }, user);
    // A failed read is an ERROR, never an empty catalog: [] here reads downstream as "this
    // connection has no objects" or "this object has no columns", on a run that reports success.
    if (!res?.Success) {
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        throw new CompanyIntegrationCatalogReadFailed(params.EntityName ?? '', filter, res?.ErrorMessage ?? 'RunView returned no result');
    }
    return res.Results ?? [];
}

async function readEdges(objectIDs: readonly string[], user: UserInfo): Promise<CatalogDependencyEdge[]> {
    const edges: CatalogDependencyEdge[] = [];
    for (let i = 0; i < objectIDs.length; i += EDGE_READ_CHUNK) {
        const list = objectIDs.slice(i, i + EDGE_READ_CHUNK).map(id => `'${EscapeSQLString(id)}'`).join(',');
        const rows = await readRows<CatalogDependencyEdge>({
            EntityName: ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
            // Only fields that point at another object. Every reader of the edge set skips the
            // rest, and on a wide catalog the rest is nearly all of it — kept for the life of the
            // process, per connection.
            ExtraFilter: `CompanyIntegrationObjectID IN (${list}) AND RelatedCompanyIntegrationObjectID IS NOT NULL`,
            Fields: [...CATALOG_EDGE_COLUMNS],
            ResultType: 'simple',
        }, user);
        for (const r of rows) {
            edges.push({
                ID: String(r.ID),
                CompanyIntegrationObjectID: String(r.CompanyIntegrationObjectID),
                RelatedCompanyIntegrationObjectID: r.RelatedCompanyIntegrationObjectID == null ? null : String(r.RelatedCompanyIntegrationObjectID),
            });
        }
    }
    return edges;
}

async function readCatalog(companyIntegrationID: string, contextUser: UserInfo | undefined): Promise<CatalogEntry> {
    if (!catalogEntitiesRegistered()) return { Objects: [], Edges: [] };
    const user = contextUser ?? engineUser();
    const Objects = await readRows<BaseEntity>({
        EntityName: ENTITY_COMPANY_INTEGRATION_OBJECTS,
        ExtraFilter: `CompanyIntegrationID = '${EscapeSQLString(companyIntegrationID)}'`,
        Fields: [...CATALOG_OBJECT_COLUMNS],
        ResultType: 'entity_object',
    }, user);
    // Ids come from the PROJECTION, which reads values through Get(). These entities have no
    // generated subclass, so a loaded row has no `ID` property: `row.ID` is undefined, and an edge
    // filter built from it matches nothing — every dependency edge silently lost. Projecting here
    // also checks the column contract before anything reads the rows.
    const Edges = await readEdges(ProjectCatalogObjects(Objects).map(o => o.ID), user);
    return { Objects, Edges };
}

async function loadCatalogFor(companyIntegrationID: string, contextUser?: UserInfo): Promise<CatalogEntry> {
    const key = NormalizeUUID(companyIntegrationID);
    const cached = catalogCache.get(key);
    if (cached) return cached;
    const inFlight = catalogLoads.get(key);
    if (inFlight) return inFlight;
    const load: Promise<CatalogEntry> = readCatalog(companyIntegrationID, contextUser)
        .then(entry => {
            // Only the load still registered may fill the cache: an eviction while it was reading
            // means what it read is already stale.
            if (catalogLoads.get(key) === load) catalogCache.set(key, entry);
            return entry;
        })
        .finally(() => {
            if (catalogLoads.get(key) === load) catalogLoads.delete(key);
        });
    catalogLoads.set(key, load);
    return load;
}

/**
 * Load a connection's objects and dependency edges into the scope cache, if they are not already.
 *
 * Every async entry to a catalog scope does this — `WithCatalogScope` at entry, the discovery
 * pipeline at the start of its run — because the getters underneath are synchronous and cannot
 * query. The sync loop re-reads instead, with {@link RefreshCatalogScope}.
 */
export async function LoadCatalogScope(companyIntegrationID: string, contextUser?: UserInfo): Promise<void> {
    if (!companyIntegrationID) return;
    await loadCatalogFor(companyIntegrationID, contextUser);
}

function dropFields(key: string): void {
    const entry = fieldCache.get(key);
    if (!entry) return;
    fieldCache.delete(key);
    warmRows.delete(key);
    fieldRowCount -= entry.rows.length;
    fieldCacheVersion++;
}

function storeFields(key: string, rows: BaseEntity[], owner: string): void {
    dropFields(key);
    fieldCache.set(key, { rows, owner });
    warmRows.set(key, rows);
    fieldRowCount += rows.length;
    fieldCacheVersion++;
}

function evictFieldsToBudget(): void {
    if (fieldRowCount <= FIELD_ROW_BUDGET) return;
    for (const key of [...fieldCache.keys()]) {
        if (fieldRowCount <= FIELD_ROW_BUDGET) break;
        if ((pins.get(key) ?? 0) > 0) continue;
        dropFields(key);
    }
}

function unpinOne(key: string): void {
    const n = pins.get(key) ?? 0;
    if (n <= 1) pins.delete(key);
    else pins.set(key, n - 1);
}

async function readFields(objectID: string, key: string, owner: string, contextUser: UserInfo | undefined): Promise<void> {
    const rows = await readRows<BaseEntity>({
        EntityName: ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
        ExtraFilter: `CompanyIntegrationObjectID = '${EscapeSQLString(objectID)}'`,
        Fields: [...CATALOG_FIELD_COLUMNS],
        ResultType: 'entity_object',
    }, contextUser ?? engineUser());
    storeFields(key, rows, owner);
    evictFieldsToBudget();
}

/**
 * Warm one object's full field rows before anything reads them synchronously, and PIN them until
 * {@link UnpinCatalogObjects} releases the pin.
 *
 * Called from the async orchestration points that own a scope — the sync loop, per entity map —
 * because the readers (`GetCachedFields`, in connectors this repository does not own) are
 * synchronous and cannot query. Concurrent warms of one object share one read.
 */
export async function WarmCatalogObject(objectID: string, contextUser?: UserInfo): Promise<void> {
    const key = NormalizeUUID(objectID);
    if (!key) return;
    // Pin FIRST, so an eviction triggered by a concurrent warm cannot take the rows between this
    // read finishing and its caller using them.
    pins.set(key, (pins.get(key) ?? 0) + 1);
    try {
        const warm = fieldCache.get(key);
        if (warm) {
            // Refresh recency: the oldest entry is the first evicted.
            fieldCache.delete(key);
            fieldCache.set(key, warm);
            return;
        }
        let load = fieldLoads.get(key);
        if (!load) {
            load = readFields(objectID, key, NormalizeUUID(CurrentCatalogCI()), contextUser)
                .finally(() => fieldLoads.delete(key));
            fieldLoads.set(key, load);
        }
        await load;
    } catch (err) {
        unpinOne(key);
        throw err;
    }
}

/** Options controlling {@link WarmCatalogObjects}. */
export interface WarmCatalogObjectsOptions {
    /**
     * When true, stop fetching further batches once the rows warmed by this call reach
     * {@link FIELD_ROW_BUDGET}. Used by callers that warm a prioritized list of candidate objects
     * (such as discovery's ConnectionTest) so a wide catalog never blows past the row budget.
     */
    StopAtBudget?: boolean;
    /**
     * Optional cancellation signal. When aborted before or while warming is in flight, this call
     * immediately releases every pin it acquired, drops any cold rows it loaded (when no other
     * caller holds a pin), detaches any unpinned in-flight batch read it started so a late DB
     * response cannot overwrite fresher rows, and rejects without starting further batches.
     */
    Signal?: AbortSignal;
}

/**
 * Outcome of {@link WarmCatalogObjects}, separating every ID pinned by the call from the subset
 * that was NOT already resident before the call pinned it.
 */
export interface WarmCatalogObjectsResult {
    /** Every object ID pinned by this call (already-resident and newly-loaded alike). */
    Pinned: string[];
    /**
     * Subset of {@link Pinned} that were not already resident in the field cache when this call
     * pinned them. Passing this result to {@link ReleaseTransientCatalogObjects} drops only these
     * (provided no other caller still holds a pin), leaving pre-existing resident rows intact.
     */
    Loaded: string[];
}

interface NormalizedObjectRef {
    id: string;
    key: string;
}

/** Deduplicates object IDs by normalized UUID while preserving priority order. */
function dedupeObjectIDs(objectIDs: readonly string[]): NormalizedObjectRef[] {
    const unique: NormalizedObjectRef[] = [];
    const seen = new Set<string>();
    for (const id of objectIDs) {
        const key = NormalizeUUID(id);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        unique.push({ id, key });
    }
    return unique;
}

/** Pins an object in the warm cache and refreshes its recency when already resident. */
function pinOne(key: string): WarmEntry | undefined {
    pins.set(key, (pins.get(key) ?? 0) + 1);
    const warm = fieldCache.get(key);
    if (warm) {
        fieldCache.delete(key);
        fieldCache.set(key, warm);
    }
    return warm;
}

/** Builds an Error describing an aborted {@link WarmCatalogObjects} call. */
function createWarmAbortError(signal?: AbortSignal): Error {
    const reason = signal?.reason;
    if (reason instanceof Error) return reason;
    return new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'WarmCatalogObjects aborted');
}

/**
 * Reads field rows for one batch of per-connection objects in a single `RunView` query, files each
 * object's rows into the cache (including empty arrays for fieldless objects), and trims unpinned
 * rows to {@link FIELD_ROW_BUDGET}. When `shouldStore` is supplied, skips keys whose in-flight
 * registration was detached (e.g. due to abort or eviction) so an abandoned query cannot write
 * stale rows over fresher state.
 */
async function readFieldsBatch(
    items: readonly NormalizedObjectRef[],
    owner: string,
    contextUser: UserInfo | undefined,
    shouldStore?: (key: string) => boolean,
): Promise<void> {
    const filter = items.length === 1
        ? `CompanyIntegrationObjectID = '${EscapeSQLString(items[0].id)}'`
        : `CompanyIntegrationObjectID IN (${items.map(i => `'${EscapeSQLString(i.id)}'`).join(',')})`;
    const rows = await readRows<BaseEntity>({
        EntityName: ENTITY_COMPANY_INTEGRATION_OBJECT_FIELDS,
        ExtraFilter: filter,
        Fields: [...CATALOG_FIELD_COLUMNS],
        ResultType: 'entity_object',
    }, contextUser ?? engineUser());

    const byObject = new Map<string, BaseEntity[]>();
    for (const item of items) byObject.set(item.key, []);
    for (const row of rows) {
        const oid = row.Get('CompanyIntegrationObjectID');
        if (oid == null) continue;
        const bucket = byObject.get(NormalizeUUID(String(oid)));
        if (bucket) bucket.push(row);
    }
    let storedAny = false;
    for (const item of items) {
        if (shouldStore && !shouldStore(item.key)) continue;
        storeFields(item.key, byObject.get(item.key) ?? [], owner);
        storedAny = true;
    }
    if (storedAny) evictFieldsToBudget();
}

/**
 * Awaits all in-flight chunk reads, racing against `signal` when supplied so an abort immediately
 * runs `onAbort` and rejects while `Promise.allSettled` absorbs any late rejection from the
 * underlying reads.
 */
async function awaitChunkPromises(
    promises: readonly Promise<void>[],
    signal: AbortSignal | undefined,
    onAbort: () => void,
): Promise<PromiseSettledResult<void>[]> {
    const settledPromise = Promise.allSettled(promises);
    if (!signal) return settledPromise;
    let abortHandler: (() => void) | undefined;
    try {
        return await new Promise<PromiseSettledResult<void>[]>((resolve, reject) => {
            abortHandler = () => {
                onAbort();
                reject(createWarmAbortError(signal));
            };
            if (signal.aborted) {
                abortHandler();
                return;
            }
            signal.addEventListener('abort', abortHandler, { once: true });
            settledPromise.then(resolve);
        });
    } finally {
        if (abortHandler) signal.removeEventListener('abort', abortHandler);
    }
}

/**
 * Warms and pins a chunk of objects, reusing any rows that became warm or in-flight while an
 * earlier chunk awaited, and batching the remaining cold IDs into one `RunView` query. On any
 * failure or abort, releases every pin acquired by this chunk, drops any newly-loaded rows no
 * other caller holds pinned, and detaches any unpinned batch load started by this chunk before
 * rethrowing.
 */
async function warmColdChunk(
    chunk: readonly NormalizedObjectRef[],
    owner: string,
    contextUser: UserInfo | undefined,
    signal?: AbortSignal,
): Promise<WarmCatalogObjectsResult> {
    if (signal?.aborted) throw createWarmAbortError(signal);

    const chunkPinned: string[] = [];
    const chunkLoaded: string[] = [];
    const inFlight: Promise<void>[] = [];
    const toFetch: NormalizedObjectRef[] = [];

    for (const item of chunk) {
        const warm = pinOne(item.key);
        chunkPinned.push(item.id);
        if (warm) continue;
        chunkLoaded.push(item.id);
        const existingLoad = fieldLoads.get(item.key);
        if (existingLoad) inFlight.push(existingLoad);
        else toFetch.push(item);
    }

    let batchLoad: Promise<void> | undefined;
    let chunkReleased = false;
    const releaseChunkOnce = (): void => {
        if (chunkReleased) return;
        chunkReleased = true;
        ReleaseTransientCatalogObjects({ Pinned: chunkPinned, Loaded: chunkLoaded });
        if (!batchLoad) return;
        for (const item of toFetch) {
            if ((pins.get(item.key) ?? 0) === 0 && fieldLoads.get(item.key) === batchLoad) {
                fieldLoads.delete(item.key);
            }
        }
    };

    const promises = [...inFlight];
    if (toFetch.length > 0) {
        let currentBatch: Promise<void> | undefined;
        currentBatch = readFieldsBatch(
            toFetch,
            owner,
            contextUser,
            (key) => currentBatch !== undefined && fieldLoads.get(key) === currentBatch,
        ).finally(() => {
            for (const item of toFetch) {
                if (fieldLoads.get(item.key) === currentBatch) fieldLoads.delete(item.key);
            }
        });
        batchLoad = currentBatch;
        for (const item of toFetch) fieldLoads.set(item.key, currentBatch);
        promises.push(currentBatch);
    }

    try {
        if (promises.length > 0) {
            // Wait for every query in this chunk to settle before cleaning up on failure so a
            // sibling batchLoad cannot store rows into fieldCache after the catch block drops them.
            const results = await awaitChunkPromises(promises, signal, releaseChunkOnce);
            const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
            if (failed) throw failed.reason;
        }
        if (chunkReleased || signal?.aborted) {
            releaseChunkOnce();
            throw createWarmAbortError(signal);
        }
        return { Pinned: chunkPinned, Loaded: chunkLoaded };
    } catch (err) {
        releaseChunkOnce();
        throw err;
    }
}

/**
 * Warm and pin multiple per-connection objects' field rows in batched queries (avoiding N+1 reads),
 * returning both all pinned object IDs (`Pinned`) and the subset that was cold before this call
 * (`Loaded`). Callers release with {@link UnpinCatalogObjects} (leaving rows resident) or
 * {@link ReleaseTransientCatalogObjects} (unpinning and dropping newly-loaded rows that no other
 * caller holds pinned).
 *
 * When `options.StopAtBudget` is true, stops fetching additional batches once the rows warmed by
 * this call reach {@link FIELD_ROW_BUDGET}, keeping wide catalogs bounded in memory while ensuring
 * higher-priority objects (earlier in `objectIDs`) are warmed first.
 */
export async function WarmCatalogObjects(
    objectIDs: readonly string[],
    contextUser?: UserInfo,
    options?: WarmCatalogObjectsOptions,
): Promise<WarmCatalogObjectsResult> {
    const signal = options?.Signal;
    if (signal?.aborted) throw createWarmAbortError(signal);

    const unique = dedupeObjectIDs(objectIDs);
    if (unique.length === 0) return { Pinned: [], Loaded: [] };

    const owner = NormalizeUUID(CurrentCatalogCI());
    const stopAtBudget = options?.StopAtBudget === true;
    const pinned: string[] = [];
    const loaded: string[] = [];
    let warmedRowsInCall = 0;
    let accumulatedReleased = false;

    const releaseAccumulatedOnce = (): void => {
        if (accumulatedReleased) return;
        accumulatedReleased = true;
        ReleaseTransientCatalogObjects({ Pinned: pinned, Loaded: loaded });
    };

    const onAbort = signal ? (): void => { releaseAccumulatedOnce(); } : undefined;
    if (signal && onAbort) {
        signal.addEventListener('abort', onAbort, { once: true });
    }

    const flushChunk = async (chunk: NormalizedObjectRef[]): Promise<void> => {
        const chunkResult = await warmColdChunk(chunk, owner, contextUser, signal);
        if (accumulatedReleased || signal?.aborted) {
            ReleaseTransientCatalogObjects(chunkResult);
            throw createWarmAbortError(signal);
        }
        pinned.push(...chunkResult.Pinned);
        loaded.push(...chunkResult.Loaded);
        for (const item of chunk) {
            warmedRowsInCall += fieldCache.get(item.key)?.rows.length ?? 0;
        }
    };

    try {
        let pendingCold: NormalizedObjectRef[] = [];
        for (const item of unique) {
            if (signal?.aborted) throw createWarmAbortError(signal);
            if (stopAtBudget && warmedRowsInCall >= FIELD_ROW_BUDGET) break;
            if (fieldCache.has(item.key)) {
                const warm = pinOne(item.key);
                pinned.push(item.id);
                warmedRowsInCall += warm?.rows.length ?? 0;
                continue;
            }
            pendingCold.push(item);
            if (pendingCold.length >= FIELD_WARM_BATCH_SIZE) {
                const batch = pendingCold;
                pendingCold = [];
                await flushChunk(batch);
            }
        }
        if (pendingCold.length > 0) {
            await flushChunk(pendingCold);
        }
        if (accumulatedReleased || signal?.aborted) {
            releaseAccumulatedOnce();
            throw createWarmAbortError(signal);
        }
        if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort);
        }
        return { Pinned: pinned, Loaded: loaded };
    } catch (err) {
        if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort);
        }
        releaseAccumulatedOnce();
        throw err;
    }
}

/** Release pins taken by {@link WarmCatalogObject} or {@link WarmCatalogObjects}; the rows stay until the budget needs the room. */
export function UnpinCatalogObjects(objectIDs: readonly string[]): void {
    for (const id of objectIDs) unpinOne(NormalizeUUID(id));
    evictFieldsToBudget();
}

/**
 * Release pins taken by {@link WarmCatalogObjects} and drop the rows that call loaded, provided no
 * other caller still holds a pin on them.
 *
 * Rows that were already resident before the call (in `Pinned` but absent from `Loaded`) have their
 * pin decremented without being dropped; rows still pinned by a concurrent caller (pin count > 0
 * after unpinning) are likewise kept intact. Used by transient warmers such as discovery's
 * ConnectionTest so probe-warmed rows are not left resident for later stages of the same run or
 * for subsequent discoveries after Persist/PKClassify mutates field rows in the database.
 */
export function ReleaseTransientCatalogObjects(warm: WarmCatalogObjectsResult): void {
    for (const id of warm.Pinned) {
        unpinOne(NormalizeUUID(id));
    }
    for (const id of warm.Loaded) {
        const key = NormalizeUUID(id);
        if ((pins.get(key) ?? 0) === 0) {
            dropFields(key);
        }
    }
    evictFieldsToBudget();
}

/**
 * Drop one connection's objects, edges and warm field rows — or everything, with no argument.
 *
 * Inside an OPEN scope this is not a refresh: the getters are synchronous and cannot reload, so a
 * dropped connection reads as having no catalog of its own and falls back to the shared one until
 * something async loads it again. To re-read a connection a scope is using, use
 * {@link RefreshCatalogScope}.
 */
export function EvictCatalogScope(companyIntegrationID?: string): void {
    if (!companyIntegrationID) {
        catalogCache.clear();
        catalogLoads.clear();
        fieldCache.clear();
        warmRows.clear();
        fieldLoads.clear();
        pins.clear();
        fieldRowCount = 0;
        fieldCacheVersion++;
        return;
    }
    const owner = NormalizeUUID(companyIntegrationID);
    catalogCache.delete(owner);
    catalogLoads.delete(owner);
    for (const [key, entry] of [...fieldCache]) {
        if (entry.owner !== owner) continue;
        dropFields(key);
        pins.delete(key);
    }
}

/**
 * Re-read one connection's catalog INSIDE a scope that is already open (MJ-RUN-46).
 *
 * A scope's catalog is memoised from when it was loaded. A first discovery loads it before the
 * connection has any rows, so it holds none — and Persist then writing 888 rows does not disturb
 * it. The two-pass discovery heal exists to sample the objects that "came into existence in the
 * Persist that follows", and `IntegrationEngineBase.RefreshCatalog` refreshes only the SHARED
 * catalog, which is no longer where a connection's own rows live. So without this the heal re-read
 * an empty catalog and sampled nothing. Observed on the sandbox 2026-09-21: both passes failed
 * with 460+1248 `IntegrationObject not found` AFTER Persist had written all 888 rows; 862 of 888
 * objects ended with no primary key and no fields, and the run reported Success.
 *
 * Eviction alone is not enough: inside an open scope the getters are synchronous and cannot
 * query, so an evicted connection reads as having no catalog of its own and silently falls back
 * to the shared one. This READS FIRST and swaps after, so the previous catalog keeps answering
 * until the fresh one replaces it, and a failed read leaves it in place and throws.
 *
 * The connection's field rows are stale by definition once its catalog has been rewritten, so the
 * ones nobody holds are dropped. A row a running map has pinned is left to that map; it goes at
 * the connection's next refresh, which every sync does at its head.
 *
 * Call sites: the head of every sync run, and the discovery heal, right after it refreshes the
 * shared catalog and before its second Introspect + Persist.
 */
export async function RefreshCatalogScope(companyIntegrationID: string, contextUser?: UserInfo): Promise<void> {
    if (!companyIntegrationID) return;
    const key = NormalizeUUID(companyIntegrationID);
    const fresh = await readCatalog(companyIntegrationID, contextUser);
    // An older load still in flight read before this one, so it must not overwrite it.
    catalogLoads.delete(key);
    catalogCache.set(key, fresh);
    for (const [objectKey, entry] of [...fieldCache]) {
        if (entry.owner === key && (pins.get(objectKey) ?? 0) === 0) dropFields(objectKey);
    }
}

/** What the field cache holds right now — for diagnostics and run events. */
export function CatalogFieldCacheStats(): { Objects: number; Rows: number; Pinned: number } {
    return { Objects: fieldCache.size, Rows: fieldRowCount, Pinned: pins.size };
}

/**
 * Monotonic version counter for the per-connection field cache. Incremented on every store, drop,
 * or eviction so per-connector field memos invalidate when warm per-connection rows change.
 */
export function CatalogFieldCacheVersion(): number {
    return fieldCacheVersion;
}

/** Everything the engine-base getters need for the scope in force, or undefined when it is not loaded. */
function currentCatalogData(): CatalogScopeData | undefined {
    const state = storage.getStore();
    if (!state) return undefined;
    const entry = catalogCache.get(NormalizeUUID(state.companyIntegrationID));
    if (!entry) return undefined;
    return {
        Objects: entry.Objects,
        FieldsByObjectID: warmRows,
        Edges: entry.Edges,
        RequireWarmFields: state.requireWarmFields === true,
    };
}

/** The connection currently in scope, or undefined when there is none. */
export function CurrentCatalogCI(): string | undefined {
    return storage.getStore()?.companyIntegrationID;
}

/**
 * Run `fn` with `companyIntegrationID` in scope.
 *
 * Nesting is allowed and the innermost wins, which is what a batch operation over several
 * connections needs: it enters one scope per connection and each iteration's reads resolve to that
 * connection alone.
 *
 * A synchronous entry cannot load anything: the body reads the connection's catalog only if an
 * async entry has already loaded it, and the shared catalog otherwise. Use {@link WithCatalogScope}
 * when the body reads the catalog.
 */
export function RunInCatalogScope<T>(companyIntegrationID: string, fn: () => T): T {
    if (!companyIntegrationID) return fn();
    return storage.run({ companyIntegrationID }, fn);
}

/**
 * `RunInCatalogScope` for an owner that WARMS every object before reading its fields — the sync
 * loop, which warms each entity map's object (and its parents) before running the map.
 *
 * Inside it, reading an object of this connection whose fields were never warmed throws
 * PER_CONNECTION_CATALOG_OBJECT_COLD instead of answering `[]`, because there a quiet empty answer
 * would show a connector a table with no columns and a sync would write nothing on a run that
 * reports success. Other owners — discovery, the server's own scopes — have no warm sites yet, so
 * their cold reads stay as quiet as they were before the catalog stopped being resident.
 *
 * Like `RunInCatalogScope` it does not load: the owner loads at a point inside its own error
 * handling (the sync loop does it at the head of the run).
 */
export function RunInWarmedCatalogScope<T>(companyIntegrationID: string, fn: () => T): T {
    if (!companyIntegrationID) return fn();
    return storage.run({ companyIntegrationID, requireWarmFields: true }, fn);
}

/**
 * `RunInCatalogScope` for an async body — the ordinary case. Separate so the return type is a
 * promise rather than a promise-shaped generic, which makes a forgotten `await` a type error, and
 * because this is the async boundary: the connection's objects and edges are loaded here, before
 * the body starts, since the synchronous getters underneath cannot query.
 *
 * @param contextUser The user to load as. Defaults to the one the engine was configured with.
 */
export async function WithCatalogScope<T>(companyIntegrationID: string, fn: () => Promise<T>, contextUser?: UserInfo): Promise<T> {
    if (!companyIntegrationID) return fn();
    await loadCatalogFor(companyIntegrationID, contextUser);
    return storage.run({ companyIntegrationID }, fn);
}

/**
 * Run `fn` with NO connection in scope, so its reads see the shared catalog.
 *
 * One deliberate caller: action generation. An Action describes the vendor's API, not one tenant's
 * projection of it, so generating actions from whichever connection happened to be in scope would
 * make the generated surface depend on who ran it. Stated here rather than left implicit, because
 * from inside the generator the shared read looks like an oversight.
 */
export function RunOutsideCatalogScope<T>(fn: () => T): T {
    return storage.exit(fn);
}

/**
 * Install the scope resolvers on the client-safe engine base.
 *
 * Dependency inversion: `integration-engine-base` is bundled into the Angular client and cannot
 * import a Node built-in, so it declares hooks and this package fills them in — which connection
 * is in scope, and that connection's rows. Called at module load, so importing this package is
 * enough — no ordering requirement on callers, and the client never sets them, leaving every read
 * on the shared catalog exactly as before.
 */
export function InstallCatalogScopeResolver(): void {
    IntegrationEngineBase.CatalogScopeResolver = CurrentCatalogCI;
    IntegrationEngineBase.CatalogDataResolver = currentCatalogData;
}

InstallCatalogScopeResolver();
