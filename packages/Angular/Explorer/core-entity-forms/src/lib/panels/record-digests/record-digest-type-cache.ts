import { type IMetadataProvider, LogError, RunView } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * Lightweight cached summary of an active `MJ: Record Digest Types` row.
 * Used by form toolbar actions, wildcard form panels, and the slide-in drawer to determine
 * whether an entity has >= 1 configured digest type without issuing per-record queries.
 */
export interface ActiveRecordDigestTypeSummary {
    ID: string;
    EntityID: string;
    TypeKey: string;
    Name: string;
    Description: string | null;
    Purpose: string;
    MaxCostUSD: number;
    TargetWords: number;
    SourceCount: number;
}

interface SimpleDigestTypeRow {
    ID: string;
    EntityID: string;
    TypeKey: string;
    Name: string;
    Description?: string | null;
    Purpose: string;
    MaxCostUSD?: number | null;
    TargetWords?: number | null;
    Status: string;
}

interface SimpleDigestSourceRow {
    RecordDigestTypeID: string;
    Enabled: boolean;
}

interface ProviderDigestTypeCacheEntry {
    Loaded: boolean;
    LoadingPromise: Promise<void> | null;
    ByEntityId: Map<string, ActiveRecordDigestTypeSummary[]>;
    ById: Map<string, ActiveRecordDigestTypeSummary>;
}

/**
 * Provider- and principal-scoped cache (keyed by provider WeakMap -> principalKey) so
 * switching authenticated users or metadata providers never leaks catalog entries across principals.
 */
const providerPrincipalCache = new WeakMap<IMetadataProvider, Map<string, ProviderDigestTypeCacheEntry>>();

type DigestUpdatedListener = (event: { EntityID: string; RecordID: string }) => void;
const digestUpdatedListeners = new Set<DigestUpdatedListener>();

/** Subscribes to notifications emitted when a digest is generated, refreshed, or resolved in the drawer. */
export function OnRecordDigestUpdated(listener: DigestUpdatedListener): () => void {
    digestUpdatedListeners.add(listener);
    return () => {
        digestUpdatedListeners.delete(listener);
    };
}

/** Notifies mounted form toolbar actions and wildcard form panels that a record's digest changed. */
export function NotifyRecordDigestUpdated(entityId: string, recordId: string): void {
    for (const listener of digestUpdatedListeners) {
        try {
            listener({ EntityID: entityId, RecordID: recordId });
        } catch {
            // Isolate listener errors
        }
    }
}

function normalizeId(id: string | null | undefined): string {
    return (id ?? '').trim().toLowerCase();
}

function principalKeyForProvider(provider: IMetadataProvider): string {
    const uid = provider.CurrentUser?.ID;
    return uid ? normalizeId(uid) : 'anonymous';
}

function getOrCreateEntry(provider: IMetadataProvider): ProviderDigestTypeCacheEntry {
    let byPrincipal = providerPrincipalCache.get(provider);
    if (!byPrincipal) {
        byPrincipal = new Map<string, ProviderDigestTypeCacheEntry>();
        providerPrincipalCache.set(provider, byPrincipal);
    }
    const pKey = principalKeyForProvider(provider);
    let entry = byPrincipal.get(pKey);
    if (!entry) {
        entry = {
            Loaded: false,
            LoadingPromise: null,
            ByEntityId: new Map(),
            ById: new Map(),
        };
        byPrincipal.set(pKey, entry);
    }
    return entry;
}

function indexActiveTypes(
    entry: ProviderDigestTypeCacheEntry,
    rows: readonly SimpleDigestTypeRow[],
    sourceCountsByTypeId: Map<string, number>,
): void {
    entry.ByEntityId.clear();
    entry.ById.clear();

    for (const row of rows) {
        if ((row.Status ?? '').trim().toLowerCase() !== 'active') {
            continue;
        }
        const summary: ActiveRecordDigestTypeSummary = {
            ID: row.ID,
            EntityID: row.EntityID,
            TypeKey: row.TypeKey,
            Name: row.Name,
            Description: row.Description ?? null,
            Purpose: row.Purpose,
            MaxCostUSD: Number(row.MaxCostUSD ?? 0),
            TargetWords: Number(row.TargetWords ?? 450),
            SourceCount: sourceCountsByTypeId.get(normalizeId(row.ID)) ?? 0,
        };
        const entityKey = normalizeId(row.EntityID);
        const bucket = entry.ByEntityId.get(entityKey) ?? [];
        bucket.push(summary);
        entry.ByEntityId.set(entityKey, bucket);
        entry.ById.set(normalizeId(row.ID), summary);
    }

    for (const list of entry.ByEntityId.values()) {
        list.sort((a, b) => a.Name.localeCompare(b.Name));
    }
    entry.Loaded = true;
}

/**
 * Synchronous read of active `MJ: Record Digest Types` for an entity from the provider+principal cache.
 * Returns `null` when the catalog has not been loaded yet for this provider and principal.
 */
export function GetActiveDigestTypesForEntitySync(
    provider: IMetadataProvider,
    entityId: string,
): ActiveRecordDigestTypeSummary[] | null {
    const entry = getOrCreateEntry(provider);
    if (!entry.Loaded) {
        return null;
    }
    return entry.ByEntityId.get(normalizeId(entityId)) ?? [];
}

/** Synchronous lookup of a cached digest type by its ID. */
export function GetCachedDigestTypeByIdSync(
    provider: IMetadataProvider,
    digestTypeId: string,
): ActiveRecordDigestTypeSummary | null {
    const entry = getOrCreateEntry(provider);
    if (!entry.Loaded) {
        return null;
    }
    return entry.ById.get(normalizeId(digestTypeId)) ?? null;
}

/** Synchronous lookup of a cached digest type by entity + TypeKey. */
export function GetCachedDigestTypeByKeySync(
    provider: IMetadataProvider,
    entityId: string,
    typeKey: string,
): ActiveRecordDigestTypeSummary | null {
    const list = GetActiveDigestTypesForEntitySync(provider, entityId);
    if (!list) {
        return null;
    }
    const lower = typeKey.trim().toLowerCase();
    return list.find((t) => t.TypeKey.toLowerCase() === lower || UUIDsEqual(t.ID, typeKey)) ?? null;
}

/**
 * Ensures the active `MJ: Record Digest Types` catalog and enabled source counts are loaded once
 * per `(provider, principal)` via `RunView.FromMetadataProvider(provider)`.
 */
export async function EnsureDigestTypesLoaded(provider: IMetadataProvider): Promise<void> {
    const entry = getOrCreateEntry(provider);
    if (entry.Loaded) {
        return;
    }
    if (entry.LoadingPromise) {
        return entry.LoadingPromise;
    }

    const loadWork = (async (): Promise<void> => {
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [typesRes, sourcesRes] = await rv.RunViews<SimpleDigestTypeRow | SimpleDigestSourceRow>([
                {
                    EntityName: 'MJ: Record Digest Types',
                    Fields: ['ID', 'EntityID', 'TypeKey', 'Name', 'Description', 'Purpose', 'MaxCostUSD', 'TargetWords', 'Status'],
                    ExtraFilter: `Status = 'Active'`,
                    OrderBy: 'Name ASC',
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Record Digest Type Sources',
                    Fields: ['RecordDigestTypeID', 'Enabled'],
                    ExtraFilter: 'Enabled = 1',
                    ResultType: 'simple',
                },
            ]);

            const sourceCounts = new Map<string, number>();
            const sourceRows = (sourcesRes?.Success ? sourcesRes.Results : []) as SimpleDigestSourceRow[];
            for (const s of sourceRows) {
                if (s.Enabled) {
                    const k = normalizeId(s.RecordDigestTypeID);
                    sourceCounts.set(k, (sourceCounts.get(k) ?? 0) + 1);
                }
            }

            const typeRows = (typesRes?.Success ? typesRes.Results : []) as SimpleDigestTypeRow[];
            indexActiveTypes(entry, typeRows, sourceCounts);
        } catch (err) {
            LogError(`EnsureDigestTypesLoaded failed: ${err instanceof Error ? err.message : String(err)}`);
            entry.ByEntityId.clear();
            entry.ById.clear();
            entry.Loaded = false;
        } finally {
            entry.LoadingPromise = null;
        }
    })();

    entry.LoadingPromise = loadWork;
    return loadWork;
}

/**
 * Invalidates the cached digest types catalog for a provider (all principals on that provider).
 * Called after creating/modifying digest types in Studio and by tests.
 */
export function InvalidateDigestTypesCache(provider: IMetadataProvider): void {
    providerPrincipalCache.delete(provider);
}

/** Helper to check whether a digest type matches an ID using UUID-safe comparison. */
export function DigestTypeMatchesId(summary: ActiveRecordDigestTypeSummary, id: string): boolean {
    return UUIDsEqual(summary.ID, id);
}
