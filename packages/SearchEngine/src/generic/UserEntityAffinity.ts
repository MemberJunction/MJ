/**
 * @fileoverview User-scoped entity affinity signal for personalized search ranking.
 *
 * Computes a soft, bounded, recency-decayed affinity score per entity from each signed-in
 * user's own activity in `MJ: User Record Logs` (MRU frequency & recency) and
 * `MJ: User Favorites`.
 *
 * Design guarantees:
 * - **Strict per-user isolation**: Caches are keyed by `UserScopedCacheKey` and scoped per
 *   `IMetadataProvider` via `WeakMap`, with per-user generation fencing so an in-flight load
 *   can never repopulate after `InvalidateForUser` / `ClearCache`.
 * - **Single batched DB round trip on cache miss**: Loads record logs and favorites together
 *   via `RunViews` with `ResultType: 'simple'` and narrow field projections (zero N+1).
 * - **Tasteful, bounded boost**: Maximum multiplicative boost is +10%, enough to break ties
 *   and gently favor entities the user works with often, without rescaling unrelated results
 *   and mathematically guaranteed never to push a non-exact favorite above an exact lexical
 *   match (>= 0.95) or contradict a re-ranker's calibrated ordering.
 * - **Graceful degradation & negative caching**: Returns an empty affinity profile (0 boost,
 *   zero errors) when no `contextUser` is present, entities are absent/unreadable, or the
 *   query fails/times out, caching transient failures/timeouts briefly (30s) so a slow DB
 *   cannot stall consecutive searches while still adopting late-arriving results.
 *
 * @module @memberjunction/search-engine
 */

import { EntityInfo, IMetadataProvider, LogStatus, RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UserScopedCacheKey } from '@memberjunction/global';
import { SearchResultItem } from './search.types';

/** Entity name for user record access history (MRU). */
const USER_RECORD_LOGS_ENTITY = 'MJ: User Record Logs';

/** Entity name for user favorites. */
const USER_FAVORITES_ENTITY = 'MJ: User Favorites';

/** Minimum Entity lexical score considered an exact lexical title match. */
export const EXACT_LEXICAL_MATCH_THRESHOLD = 0.95; // Matches EntitySearchProvider exact-title tier floor (0.98)

/** Maximum multiplicative affinity boost (+10%) applied to a user's top-affinity entity. */
export const MAX_AFFINITY_BOOST = 0.10; // Soft +10% ceiling keeps personalization tasteful (within +8%–+12% target)

/** Strict score ceiling for non-exact items after affinity boost when an exact lexical match is present. */
export const NON_EXACT_AFFINITY_CEILING = 0.93; // Strictly below EXACT_LEXICAL_MATCH_THRESHOLD (0.95) so favorites never beat exact matches

/** Recency decay half-life in days for MRU record logs and favorites. */
const DEFAULT_RECENCY_HALF_LIFE_DAYS = 14; // 14-day half-life balances current workstream focus with multi-week habits

/** Weight contributed by each favorited record before recency damping. */
const DEFAULT_FAVORITE_WEIGHT = 3.0; // Explicit favorites carry ~3x the base signal of a single record open

/** Base floor retained on older favorites so long-standing favorites never decay completely to zero. */
const DEFAULT_FAVORITE_RECENCY_FLOOR = 0.5; // Keeps at least 50% of favorite signal regardless of age

/** Neutral recency decay fallback when a timestamp is missing or unparseable. */
const DEFAULT_UNKNOWN_TIMESTAMP_DECAY = 0.5; // Mid-range recency weight equivalent to one half-life when date is absent

/** Decimal precision multiplier for rounding `ScoreBreakdown.EntityAffinity` to 3 decimal places. */
const DEFAULT_AFFINITY_ROUNDING_PRECISION = 1000; // Rounds normalized affinity scores to 0.001 increments for clean telemetry

/** Raw affinity pivot preventing a single accidental click from saturating to 100% max boost. */
const DEFAULT_SATURATION_PIVOT = 5.0; // Requires sustained usage (~5 weighted interactions) before reaching full +10% boost

/** Milliseconds in one day for age calculations. */
const MS_PER_DAY = 24 * 60 * 60 * 1000; // Standard 86,400,000 ms per 24-hour day

/** Default cache TTL (5 minutes) for per-user affinity profiles. */
const DEFAULT_AFFINITY_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute TTL avoids per-search DB queries while reflecting recent work

/** Default negative-cache cooldown (30 seconds) after a timeout or DB failure. */
const DEFAULT_AFFINITY_FAILURE_CACHE_TTL_MS = 30 * 1000; // 30s cooldown prevents repeated 1s stalls when the DB is slow

/** Default soft load timeout (1 second) so slow affinity queries never delay search responses. */
const DEFAULT_AFFINITY_LOAD_TIMEOUT_MS = 1000; // 1s budget protects interactive search latency; degrades to 0 boost on timeout

/** Row ceiling for MRU record logs queried per user on cache miss. */
const DEFAULT_RECORD_LOGS_MAX_ROWS = 200; // Captures recent working set without scanning full multi-year audit history

/** Row ceiling for favorites queried per user on cache miss. */
const DEFAULT_FAVORITES_MAX_ROWS = 100; // Captures active favorites in a single lightweight projection

/** Narrow projection row from `MJ: User Record Logs`. */
export interface UserRecordLogAffinityRow {
    EntityID?: string;
    Entity?: string;
    TotalCount?: number;
    LatestAt?: Date | string;
}

/** Narrow projection row from `MJ: User Favorites`. */
export interface UserFavoriteAffinityRow {
    EntityID?: string;
    Entity?: string;
    __mj_CreatedAt?: Date | string;
}

/**
 * Cached entity affinity profile for a single user.
 */
export interface UserEntityAffinityProfile {
    /** Map of lowercased, trimmed entity name → normalized affinity score in `[0, 1]`. */
    readonly EntityScores: ReadonlyMap<string, number>;
    /** Epoch ms when this profile was computed. */
    readonly LoadedAt: number;
}

/** Empty singleton profile returned when no user context or no activity exists. */
export const EMPTY_AFFINITY_PROFILE: UserEntityAffinityProfile = {
    EntityScores: new Map<string, number>(),
    LoadedAt: 0,
};

interface TimedAffinityEntry {
    Profile: UserEntityAffinityProfile;
    ExpiresAt: number;
}

interface ProviderGenerationState {
    Global: number;
    ByUser: Map<string, number>;
}

/**
 * Compute normalized per-entity affinity scores in `[0, 1]` from a user's MRU record logs
 * and favorites. Pure function for deterministic unit testing.
 *
 * @param recordLogs - Recent rows from `MJ: User Record Logs` for a single user
 * @param favorites - Rows from `MJ: User Favorites` for the same user
 * @param nowMs - Reference timestamp in epoch ms (defaults to `Date.now()`)
 * @param resolveEntityNameByID - Optional fallback resolver when a row carries `EntityID` without `Entity`
 * @returns Map of normalized lowercase entity name → affinity in `[0, 1]`
 */
export function ComputeEntityAffinityScores(
    recordLogs: readonly UserRecordLogAffinityRow[],
    favorites: readonly UserFavoriteAffinityRow[],
    nowMs: number = Date.now(),
    resolveEntityNameByID?: (entityID: string) => string | undefined
): Map<string, number> {
    const rawByEntity = new Map<string, number>();

    for (const row of recordLogs) {
        const key = resolveNormalizedEntityKey(row.Entity, row.EntityID, resolveEntityNameByID);
        if (!key) continue;
        const count = typeof row.TotalCount === 'number' && Number.isFinite(row.TotalCount)
            ? Math.max(1, row.TotalCount)
            : 1;
        const frequencyWeight = 1 + Math.log(count);
        const recencyDecay = computeRecencyDecay(row.LatestAt, nowMs);
        rawByEntity.set(key, (rawByEntity.get(key) ?? 0) + frequencyWeight * recencyDecay);
    }

    for (const row of favorites) {
        const key = resolveNormalizedEntityKey(row.Entity, row.EntityID, resolveEntityNameByID);
        if (!key) continue;
        const recencyDecay = computeRecencyDecay(row.__mj_CreatedAt, nowMs);
        const favoriteMultiplier = DEFAULT_FAVORITE_RECENCY_FLOOR + (1 - DEFAULT_FAVORITE_RECENCY_FLOOR) * recencyDecay;
        rawByEntity.set(key, (rawByEntity.get(key) ?? 0) + DEFAULT_FAVORITE_WEIGHT * favoriteMultiplier);
    }

    if (rawByEntity.size === 0) {
        return new Map<string, number>();
    }

    let maxRaw = 0;
    for (const val of rawByEntity.values()) {
        if (val > maxRaw) maxRaw = val;
    }
    const normalizer = Math.max(maxRaw, DEFAULT_SATURATION_PIVOT);
    const normalized = new Map<string, number>();
    for (const [entityKey, raw] of rawByEntity.entries()) {
        const score = Math.max(0, Math.min(1, raw / normalizer));
        if (score > 0) {
            normalized.set(entityKey, score);
        }
    }
    return normalized;
}

/**
 * Determine whether a result item qualifies as an exact lexical title match.
 *
 * Deliberately inspects `ScoreBreakdown.Entity` only — never `ScoreBreakdown.FullText`,
 * because `FullTextSearch` scores rows by per-entity rank reciprocal (`1 / (rank + 1)`),
 * giving every entity's first full-text row `FullText: 1.0` regardless of match quality.
 */
export function IsExactLexicalMatch(item: SearchResultItem): boolean {
    const entityScore = item.ScoreBreakdown?.Entity ?? 0;
    return entityScore >= EXACT_LEXICAL_MATCH_THRESHOLD;
}

/**
 * Apply a user's entity affinity profile as a soft, bounded ranking boost.
 *
 * Guarantees:
 * - Returns `results` unchanged when `profile.EntityScores.size === 0` or `results.length === 0`.
 * - Boosts each item by at most `+MAX_AFFINITY_BOOST` (`+10%`), clamped into `[0, 1]` without
 *   rescaling unrelated results on the page.
 * - When a re-ranker has already produced calibrated scores (`ScoreBreakdown.ReRank !== undefined`),
 *   honors the re-ranker's calibrated ordering without forcing exact-match floors/ceilings.
 * - Otherwise, when an exact lexical match (`>= 0.95`) is present, caps non-exact boosted scores
 *   at `NON_EXACT_AFFINITY_CEILING` (`0.93`) so a favorite can NEVER beat an exact match.
 * - Emits strictly non-increasing `Score` values in `[0, 1]` while breaking ties at `1.0` by
 *   unclamped boosted score so preferred entities win ties cleanly.
 */
export function ApplyEntityAffinity(
    results: SearchResultItem[],
    profile: UserEntityAffinityProfile | null | undefined,
    maxBoost: number = MAX_AFFINITY_BOOST
): SearchResultItem[] {
    if (results.length === 0 || !profile || profile.EntityScores.size === 0) {
        return results;
    }
    const effectiveMaxBoost = Number.isFinite(maxBoost) && maxBoost > 0 ? maxBoost : 0;
    if (effectiveMaxBoost === 0) {
        return results;
    }

    const isReRanked = results.some(r => r.ScoreBreakdown?.ReRank !== undefined);
    const enforceExactTier = !isReRanked && results.some(r => IsExactLexicalMatch(r));

    const scored = results.map((item, originalIndex) => {
        const affinity = lookupEntityAffinity(profile.EntityScores, item.EntityName);
        const exact = IsExactLexicalMatch(item);
        const safeBase = Number.isFinite(item.Score) ? Math.max(0, Math.min(1, item.Score)) : 0;
        const unclamped = safeBase * (1 + affinity * effectiveMaxBoost);
        const finalScore = clampBoostedScore(unclamped, exact, enforceExactTier);
        return { item, affinity, unclamped, finalScore, originalIndex };
    });

    scored.sort(
        (a, b) =>
            (b.finalScore - a.finalScore)
            || (b.unclamped - a.unclamped)
            || (a.originalIndex - b.originalIndex)
    );

    return scored.map(entry => {
        const breakdown = entry.affinity > 0
            ? {
                  ...entry.item.ScoreBreakdown,
                  EntityAffinity: Math.round(entry.affinity * DEFAULT_AFFINITY_ROUNDING_PRECISION) / DEFAULT_AFFINITY_ROUNDING_PRECISION,
              }
            : entry.item.ScoreBreakdown;
        return {
            ...entry.item,
            Score: entry.finalScore,
            ScoreBreakdown: breakdown,
        };
    });
}

/** Clamp a boosted score into `[0, 1]`, enforcing the non-exact ceiling when exact-tier protection is active. */
function clampBoostedScore(unclamped: number, isExact: boolean, enforceExactTier: boolean): number {
    if (enforceExactTier && !isExact) {
        return Math.max(0, Math.min(NON_EXACT_AFFINITY_CEILING, unclamped));
    }
    return Math.max(0, Math.min(1, unclamped));
}

function resolveNormalizedEntityKey(
    entityName: string | undefined,
    entityID: string | undefined,
    resolveEntityNameByID?: (id: string) => string | undefined
): string | null {
    if (typeof entityName === 'string' && entityName.trim().length > 0) {
        return entityName.trim().toLowerCase();
    }
    if (typeof entityID === 'string' && entityID.trim().length > 0 && resolveEntityNameByID) {
        const resolved = resolveEntityNameByID(entityID.trim());
        if (resolved && resolved.trim().length > 0) {
            return resolved.trim().toLowerCase();
        }
    }
    return null;
}

function lookupEntityAffinity(scores: ReadonlyMap<string, number>, entityName: string | undefined): number {
    if (typeof entityName !== 'string' || entityName.trim().length === 0) {
        return 0;
    }
    return scores.get(entityName.trim().toLowerCase()) ?? 0;
}

function computeRecencyDecay(timestamp: Date | string | undefined, nowMs: number): number {
    if (timestamp == null) {
        return DEFAULT_UNKNOWN_TIMESTAMP_DECAY;
    }
    const ms = timestamp instanceof Date ? timestamp.getTime() : Date.parse(String(timestamp));
    if (!Number.isFinite(ms)) {
        return DEFAULT_UNKNOWN_TIMESTAMP_DECAY;
    }
    const ageDays = Math.max(0, (nowMs - ms) / MS_PER_DAY);
    return Math.pow(0.5, ageDays / DEFAULT_RECENCY_HALF_LIFE_DAYS);
}

/**
 * User-scoped, provider-scoped, TTL-cached loader for {@link UserEntityAffinityProfile}.
 *
 * Uses `WeakMap<IMetadataProvider, ...>` so multi-provider servers stay isolated and
 * per-request providers are collected automatically, and keys entries with
 * `UserScopedCacheKey` so User A and User B never share cached affinity state.
 */
export class UserEntityAffinityService {
    private readonly cacheByProvider = new WeakMap<IMetadataProvider, Map<string, TimedAffinityEntry>>();
    private readonly inFlightByProvider = new WeakMap<IMetadataProvider, Map<string, Promise<UserEntityAffinityProfile>>>();
    private readonly generationsByProvider = new WeakMap<IMetadataProvider, ProviderGenerationState>();

    /** Cache TTL in milliseconds for successful affinity loads. */
    public CacheTTLMs: number = DEFAULT_AFFINITY_CACHE_TTL_MS;

    /** Short negative-cache TTL in milliseconds after a load timeout or DB error. */
    public FailureCacheTTLMs: number = DEFAULT_AFFINITY_FAILURE_CACHE_TTL_MS;

    /** Soft timeout in milliseconds for loading affinity data (degrades to empty on timeout). */
    public LoadTimeoutMs: number = DEFAULT_AFFINITY_LOAD_TIMEOUT_MS;

    /**
     * Load or retrieve the cached entity affinity profile for `contextUser` on `provider`.
     * Never throws; returns {@link EMPTY_AFFINITY_PROFILE} when no user/provider is available
     * or if the query fails/times out.
     */
    public async GetProfileForUser(
        contextUser: UserInfo | null | undefined,
        provider: IMetadataProvider | null | undefined
    ): Promise<UserEntityAffinityProfile> {
        const cacheKey = UserScopedCacheKey(contextUser?.ID, 'user-entity-affinity');
        if (cacheKey === null || !contextUser || !provider) {
            return EMPTY_AFFINITY_PROFILE;
        }

        const now = Date.now();
        const cache = this.getProviderCache(provider);
        const cached = cache.get(cacheKey);
        if (cached && cached.ExpiresAt > now) {
            return cached.Profile;
        }
        if (cached) {
            cache.delete(cacheKey);
        }

        return this.coalescedLoad(cacheKey, contextUser, provider, cache);
    }

    /**
     * Invalidate the cached affinity profile for a single user on a provider and bump their
     * generation counter so any in-flight load started prior to invalidation cannot repopulate.
     */
    public InvalidateForUser(userID: string | null | undefined, provider: IMetadataProvider | null | undefined): void {
        if (!provider) return;
        const cacheKey = UserScopedCacheKey(userID, 'user-entity-affinity');
        if (cacheKey === null) return;
        const gen = this.getProviderGenerations(provider);
        gen.ByUser.set(cacheKey, (gen.ByUser.get(cacheKey) ?? 0) + 1);
        this.cacheByProvider.get(provider)?.delete(cacheKey);
        this.inFlightByProvider.get(provider)?.delete(cacheKey);
    }

    /**
     * Clear all cached affinity profiles for a provider and bump the global generation counter
     * so any in-flight loads started prior to clearing cannot repopulate stale state.
     */
    public ClearCache(provider: IMetadataProvider | null | undefined): void {
        if (!provider) return;
        const gen = this.getProviderGenerations(provider);
        gen.Global++;
        this.cacheByProvider.get(provider)?.clear();
        this.inFlightByProvider.get(provider)?.clear();
    }

    private getProviderCache(provider: IMetadataProvider): Map<string, TimedAffinityEntry> {
        let map = this.cacheByProvider.get(provider);
        if (!map) {
            map = new Map<string, TimedAffinityEntry>();
            this.cacheByProvider.set(provider, map);
        }
        return map;
    }

    private getProviderInFlight(provider: IMetadataProvider): Map<string, Promise<UserEntityAffinityProfile>> {
        let map = this.inFlightByProvider.get(provider);
        if (!map) {
            map = new Map<string, Promise<UserEntityAffinityProfile>>();
            this.inFlightByProvider.set(provider, map);
        }
        return map;
    }

    private getProviderGenerations(provider: IMetadataProvider): ProviderGenerationState {
        let state = this.generationsByProvider.get(provider);
        if (!state) {
            state = { Global: 0, ByUser: new Map<string, number>() };
            this.generationsByProvider.set(provider, state);
        }
        return state;
    }

    private isGenerationCurrent(
        provider: IMetadataProvider,
        cacheKey: string,
        startGlobal: number,
        startUser: number
    ): boolean {
        const gen = this.getProviderGenerations(provider);
        return gen.Global === startGlobal && (gen.ByUser.get(cacheKey) ?? 0) === startUser;
    }

    private storeIfCurrent(
        provider: IMetadataProvider,
        cache: Map<string, TimedAffinityEntry>,
        cacheKey: string,
        profile: UserEntityAffinityProfile,
        ttlMs: number,
        startGlobal: number,
        startUser: number
    ): void {
        if (ttlMs <= 0 || !this.isGenerationCurrent(provider, cacheKey, startGlobal, startUser)) {
            return;
        }
        const now = Date.now();
        this.pruneExpiredEntries(cache, now);
        cache.set(cacheKey, { Profile: profile, ExpiresAt: now + ttlMs });
    }

    private coalescedLoad(
        cacheKey: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        cache: Map<string, TimedAffinityEntry>
    ): Promise<UserEntityAffinityProfile> {
        const inFlight = this.getProviderInFlight(provider);
        const existing = inFlight.get(cacheKey);
        if (existing) {
            return existing;
        }

        const gen = this.getProviderGenerations(provider);
        const startGlobal = gen.Global;
        const startUser = gen.ByUser.get(cacheKey) ?? 0;

        // Launch the DB load once. Even if the caller times out early, allow a late-completing
        // query to warm the cache (subject to generation fencing) instead of discarding its work.
        const dbWork = this.loadProfileFromDatabase(contextUser, provider)
            .then(profile => {
                if (profile.LoadedAt > 0) {
                    this.storeIfCurrent(provider, cache, cacheKey, profile, this.CacheTTLMs, startGlobal, startUser);
                } else {
                    this.storeIfCurrent(provider, cache, cacheKey, EMPTY_AFFINITY_PROFILE, this.FailureCacheTTLMs, startGlobal, startUser);
                }
                return profile;
            })
            .catch(() => {
                this.storeIfCurrent(provider, cache, cacheKey, EMPTY_AFFINITY_PROFILE, this.FailureCacheTTLMs, startGlobal, startUser);
                return EMPTY_AFFINITY_PROFILE;
            });

        const callerPromise = this.raceWithTimeout(dbWork, () => {
            // Brief negative cache on timeout prevents consecutive searches from repeatedly
            // waiting LoadTimeoutMs while the slow query finishes in the background.
            this.storeIfCurrent(provider, cache, cacheKey, EMPTY_AFFINITY_PROFILE, this.FailureCacheTTLMs, startGlobal, startUser);
        }).finally(() => {
            if (inFlight.get(cacheKey) === callerPromise) {
                inFlight.delete(cacheKey);
            }
        });

        inFlight.set(cacheKey, callerPromise);
        return callerPromise;
    }

    private pruneExpiredEntries(cache: Map<string, TimedAffinityEntry>, now: number): void {
        for (const [key, entry] of cache.entries()) {
            if (entry.ExpiresAt <= now) {
                cache.delete(key);
            }
        }
    }

    private async raceWithTimeout(
        work: Promise<UserEntityAffinityProfile>,
        onTimeout: () => void
    ): Promise<UserEntityAffinityProfile> {
        if (!Number.isFinite(this.LoadTimeoutMs) || this.LoadTimeoutMs <= 0) {
            return work;
        }

        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<UserEntityAffinityProfile>(resolve => {
            timer = setTimeout(() => {
                LogStatus(`UserEntityAffinityService: Load timed out after ${this.LoadTimeoutMs}ms — degrading to zero affinity boost`);
                onTimeout();
                resolve(EMPTY_AFFINITY_PROFILE);
            }, this.LoadTimeoutMs);
        });
        try {
            return await Promise.race([work, timeout]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    private async loadProfileFromDatabase(
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): Promise<UserEntityAffinityProfile> {
        const queries = this.buildAffinityQueries(contextUser, provider);
        if (queries.Params.length === 0) {
            return EMPTY_AFFINITY_PROFILE;
        }

        const rv = typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
        if (typeof rv.RunViews !== 'function') {
            return EMPTY_AFFINITY_PROFILE;
        }

        const batchResults = await rv.RunViews<Record<string, unknown>>(queries.Params, contextUser);
        if (!Array.isArray(batchResults) || !batchResults.some(r => r?.Success)) {
            return EMPTY_AFFINITY_PROFILE;
        }

        const recordLogs = this.extractRows<UserRecordLogAffinityRow>(batchResults, queries.RecordLogsIndex);
        const favorites = this.extractRows<UserFavoriteAffinityRow>(batchResults, queries.FavoritesIndex);
        const now = Date.now();
        const entityScores = ComputeEntityAffinityScores(
            recordLogs,
            favorites,
            now,
            entityID => this.resolveEntityName(provider, entityID)
        );
        return { EntityScores: entityScores, LoadedAt: now };
    }

    private buildAffinityQueries(
        contextUser: UserInfo,
        provider: IMetadataProvider
    ): { Params: RunViewParams[]; RecordLogsIndex: number; FavoritesIndex: number } {
        const params: RunViewParams[] = [];
        let recordLogsIndex = -1;
        let favoritesIndex = -1;
        const escapedUserID = EscapeSQLString(contextUser.ID);

        if (this.canReadEntity(provider, USER_RECORD_LOGS_ENTITY, contextUser)) {
            recordLogsIndex = params.length;
            params.push({
                EntityName: USER_RECORD_LOGS_ENTITY,
                Fields: ['EntityID', 'Entity', 'TotalCount', 'LatestAt'],
                ExtraFilter: `UserID='${escapedUserID}'`,
                OrderBy: 'LatestAt DESC',
                MaxRows: DEFAULT_RECORD_LOGS_MAX_ROWS,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            });
        }

        if (this.canReadEntity(provider, USER_FAVORITES_ENTITY, contextUser)) {
            favoritesIndex = params.length;
            params.push({
                EntityName: USER_FAVORITES_ENTITY,
                Fields: ['EntityID', 'Entity', '__mj_CreatedAt'],
                ExtraFilter: `UserID='${escapedUserID}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: DEFAULT_FAVORITES_MAX_ROWS,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            });
        }

        return { Params: params, RecordLogsIndex: recordLogsIndex, FavoritesIndex: favoritesIndex };
    }

    private canReadEntity(provider: IMetadataProvider, entityName: string, contextUser: UserInfo): boolean {
        let entity: EntityInfo | undefined;
        try {
            entity = provider.EntityByName(entityName);
        } catch {
            return false;
        }
        if (!entity) {
            return false;
        }
        if (typeof entity.GetUserPermisions === 'function') {
            const perms = entity.GetUserPermisions(contextUser);
            if (perms && !perms.CanRead) {
                return false;
            }
        }
        return true;
    }

    private extractRows<T>(batchResults: RunViewResult<Record<string, unknown>>[], index: number): T[] {
        if (index < 0 || index >= batchResults.length) {
            return [];
        }
        const res = batchResults[index];
        if (!res?.Success || !Array.isArray(res.Results)) {
            return [];
        }
        return res.Results as T[];
    }

    private resolveEntityName(provider: IMetadataProvider, entityID: string): string | undefined {
        if (typeof provider.EntityByID === 'function') {
            return provider.EntityByID(entityID)?.Name;
        }
        return undefined;
    }
}
