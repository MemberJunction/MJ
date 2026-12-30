import {
    BaseEngineRegistry,
    type IMetadataProvider,
    type IRunViewProvider,
    RunView,
} from '@memberjunction/core';
import type { MJRecordDigestTypeEntity } from '@memberjunction/core-entities';
import { UUIDMap } from '@memberjunction/global';

/**
 * Lightweight projection of an active `MJ: Record Digest Types` row used by entity record forms
 * to decide applicability and render on-demand generation options without N+1 queries.
 */
export interface ActiveRecordDigestTypeSummary {
    ID: string;
    EntityID: string;
    TypeKey: string;
    Name: string;
    Description: string;
    MaxCostUSD: number;
    TargetWords: number;
    SourceCount: number;
}

interface ProviderDigestTypeCacheEntry {
    loaded: boolean;
    loading: Promise<void> | null;
    byEntityId: UUIDMap<ActiveRecordDigestTypeSummary[]>;
    byTypeId: UUIDMap<ActiveRecordDigestTypeSummary>;
}

interface SimpleDigestTypeRow {
    ID: string;
    EntityID: string;
    TypeKey: string;
    Name: string;
    Description: string | null;
    MaxCostUSD: number;
    TargetWords: number;
    Status: string;
}

interface SimpleDigestTypeSourceRow {
    ID: string;
    RecordDigestTypeID: string;
    Enabled: boolean;
}

const providerCache = new WeakMap<IMetadataProvider, ProviderDigestTypeCacheEntry>();

function getOrCreateEntry(provider: IMetadataProvider): ProviderDigestTypeCacheEntry {
    let entry = providerCache.get(provider);
    if (!entry) {
        entry = {
            loaded: false,
            loading: null,
            byEntityId: new UUIDMap<ActiveRecordDigestTypeSummary[]>(),
            byTypeId: new UUIDMap<ActiveRecordDigestTypeSummary>(),
        };
        providerCache.set(provider, entry);
    }
    return entry;
}

function hydrateFromEngineRegistryIfAvailable(
    provider: IMetadataProvider,
    entry: ProviderDigestTypeCacheEntry,
): boolean {
    const cachedTypes = BaseEngineRegistry.Instance.TryGetCachedRecords<MJRecordDigestTypeEntity>(
        'MJ: Record Digest Types',
        { unfilteredOnly: true },
    );
    if (!cachedTypes) {
        return false;
    }
    const activeRows: SimpleDigestTypeRow[] = cachedTypes
        .filter((t) => t.Status === 'Active')
        .map((t) => ({
            ID: t.ID,
            EntityID: t.EntityID,
            TypeKey: t.TypeKey,
            Name: t.Name,
            Description: t.Description,
            MaxCostUSD: t.MaxCostUSD,
            TargetWords: t.TargetWords,
            Status: t.Status,
        }));
    indexDigestTypes(entry, activeRows, new UUIDMap<number>());
    entry.loaded = true;
    providerCache.set(provider, entry);
    return true;
}

function indexDigestTypes(
    entry: ProviderDigestTypeCacheEntry,
    types: readonly SimpleDigestTypeRow[],
    sourceCountByTypeId: UUIDMap<number>,
): void {
    const byEntityId = new UUIDMap<ActiveRecordDigestTypeSummary[]>();
    const byTypeId = new UUIDMap<ActiveRecordDigestTypeSummary>();
    for (const row of types) {
        const summary: ActiveRecordDigestTypeSummary = {
            ID: row.ID,
            EntityID: row.EntityID,
            TypeKey: row.TypeKey,
            Name: row.Name,
            Description: row.Description ?? '',
            MaxCostUSD: Number(row.MaxCostUSD ?? 0),
            TargetWords: Number(row.TargetWords ?? 0),
            SourceCount: sourceCountByTypeId.Get(row.ID) ?? 0,
        };
        byTypeId.Set(row.ID, summary);
        const existing = byEntityId.Get(row.EntityID) ?? [];
        existing.push(summary);
        byEntityId.Set(row.EntityID, existing);
    }
    entry.byEntityId = byEntityId;
    entry.byTypeId = byTypeId;
}

/**
 * Returns cached active digest types for `entityId` synchronously, or `null` if the catalog has not
 * yet been fetched for `provider`. Returns `[]` once loaded when the entity has no digest types.
 */
export function GetActiveDigestTypesForEntitySync(
    provider: IMetadataProvider | null | undefined,
    entityId: string | null | undefined,
): ActiveRecordDigestTypeSummary[] | null {
    if (!provider || !entityId) {
        return [];
    }
    const entry = getOrCreateEntry(provider);
    if (!entry.loaded && !hydrateFromEngineRegistryIfAvailable(provider, entry)) {
        return null;
    }
    return entry.byEntityId.Get(entityId) ?? [];
}

/**
 * Returns a cached active digest type by its `RecordDigestTypeID`, if loaded.
 */
export function GetCachedDigestTypeByIdSync(
    provider: IMetadataProvider | null | undefined,
    typeId: string | null | undefined,
): ActiveRecordDigestTypeSummary | undefined {
    if (!provider || !typeId) {
        return undefined;
    }
    const entry = providerCache.get(provider);
    return entry?.loaded ? entry.byTypeId.Get(typeId) : undefined;
}

/**
 * Loads the active `MJ: Record Digest Types` catalog once per provider (deduplicated across concurrent
 * forms and panels). Subsequent calls are an O(1) cache hit with zero network requests.
 */
export async function EnsureDigestTypesLoaded(
    provider: IMetadataProvider | null | undefined,
): Promise<void> {
    if (!provider) {
        return;
    }
    const entry = getOrCreateEntry(provider);
    if (entry.loaded) {
        return;
    }
    if (entry.loading) {
        return entry.loading;
    }

    entry.loading = loadDigestTypeCatalog(provider, entry);
    try {
        await entry.loading;
    } finally {
        entry.loading = null;
    }
}

async function loadDigestTypeCatalog(
    provider: IMetadataProvider,
    entry: ProviderDigestTypeCacheEntry,
): Promise<void> {
    try {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const [typesRes, sourcesRes] = await rv.RunViews([
            {
                EntityName: 'MJ: Record Digest Types',
                Fields: ['ID', 'EntityID', 'TypeKey', 'Name', 'Description', 'MaxCostUSD', 'TargetWords', 'Status'],
                ExtraFilter: "Status = 'Active'",
                OrderBy: 'Name ASC',
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Record Digest Type Sources',
                Fields: ['ID', 'RecordDigestTypeID', 'Enabled'],
                ExtraFilter: 'Enabled = 1',
                ResultType: 'simple',
            },
        ]);

        if (!typesRes.Success) {
            return;
        }

        const sourceCounts = new UUIDMap<number>();
        if (sourcesRes.Success) {
            for (const src of (sourcesRes.Results ?? []) as SimpleDigestTypeSourceRow[]) {
                sourceCounts.Set(src.RecordDigestTypeID, (sourceCounts.Get(src.RecordDigestTypeID) ?? 0) + 1);
            }
        }

        indexDigestTypes(entry, (typesRes.Results ?? []) as SimpleDigestTypeRow[], sourceCounts);
        entry.loaded = true;
    } catch {
        // Leave unloaded so a later retry can succeed if network was transiently unavailable
    }
}

/**
 * Invalidates the per-provider digest types cache (used after authoring a new digest type or in tests).
 */
export function InvalidateDigestTypesCache(provider: IMetadataProvider | null | undefined): void {
    if (!provider) {
        return;
    }
    providerCache.delete(provider);
}
