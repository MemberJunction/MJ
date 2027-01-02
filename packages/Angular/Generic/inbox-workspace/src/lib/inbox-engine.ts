/**
 * User-scoped client cache & background prefetch engine for Unified Inbox (`InboxEngine`).
 *
 * Mirrors the per-provider, user-scoped caching and revocation-invalidation discipline of
 * `ConversationEngine` (`BaseEngine`), keeping state strictly isolated per `(IMetadataProvider, UserID)`:
 * - Instant view switching across `Inbox`, `Needs Reply`, `Starred`, `Snoozed`, `Archive`, `Sent`, and Custom Views
 * - Authoritative per-view counts cached independently per channel filter (never zeroed by switching to `Needs Reply`)
 * - Automatic background prefetch of the next batch (`20` threads) for zero-latency `IntersectionObserver` infinite scroll
 * - User-scoped base64 avatar photo cache with negative caching (404s) and in-flight request deduplication
 * - Immediate fail-closed eviction on `SpaceGrantRevoked`, explicit refresh, or provider switch
 */

import type { IMetadataProvider } from '@memberjunction/core';
import {
  ApplyThreadMutationToViewCounts,
  type InboxPersonProfileModel,
  type InboxThreadModel,
  type InboxViewKey,
  type InboxWorkspaceViewCounts,
} from '@memberjunction/inbox-core';

/** Number of threads prefetched in the background ahead of infinite scroll. */
export const INBOX_PREFETCH_PAGE_SIZE = 20; // balanced 15-25 thread prefetch batch for instant scroll appending

/** Maximum cached view+channel buckets per user to bound browser memory. */
const MAX_CACHED_VIEW_BUCKETS = 32; // covers all 7 standard views + HasAttachmentsOnly quick-filter + custom views across channel filters

/** Client freshness TTL for cached view slices (2 minutes) before background delta refresh. */
const VIEW_CACHE_TTL_MS = 2 * 60 * 1000; // 2-minute staleness threshold for silent background refresh

/** Maximum cached participant avatar data URIs per user (~1-3 KB each -> <= 1.5 MB ceiling). */
const MAX_CLIENT_AVATAR_CACHE_ENTRIES = 500; // caps in-memory 48x48 JPEG base64 thumbnails per user

/** TTL for cached participant avatars and negative 404 misses (30 minutes). */
const CLIENT_AVATAR_CACHE_TTL_MS = 30 * 60 * 1000; // avoids redundant Graph /photos/48x48 fetches across views

/** Maximum cached person hover card profiles per user. */
const MAX_CLIENT_PERSON_PROFILE_CACHE_ENTRIES = 200; // bounds browser memory across large multi-participant mailboxes

/** TTL for cached person hover card profiles (10 minutes). */
const CLIENT_PERSON_PROFILE_CACHE_TTL_MS = 10 * 60 * 1000; // matches server-side person profile TTL for crisp hover UX

/** Cached thread list snapshot for a single `(view, channelTypeID)` scope. */
export interface InboxCachedViewSnapshot {
  Threads: InboxThreadModel[];
  TotalCount: number;
  LoadedOffset: number;
  FetchedAtMs: number;
}

/** Prefetched next page of threads waiting for seamless infinite-scroll consumption. */
export interface InboxPrefetchedPage {
  StartRow: number;
  Threads: InboxThreadModel[];
  TotalCount: number;
  FetchedAtMs: number;
}

interface ClientAvatarEntry {
  DataUrl: string | null;
  ExpiresAtMs: number;
}

interface ClientPersonProfileEntry {
  Profile: InboxPersonProfileModel | null;
  ExpiresAtMs: number;
}

interface InboxUserCacheBucket {
  Views: Map<string, InboxCachedViewSnapshot>;
  PrefetchedPages: Map<string, InboxPrefetchedPage>;
  InFlightPrefetches: Map<string, Promise<InboxPrefetchedPage | null>>;
  ViewCountsByChannel: Map<string, { Counts: InboxWorkspaceViewCounts; FetchedAtMs: number }>;
  Avatars: Map<string, ClientAvatarEntry>;
  InFlightAvatars: Map<string, Promise<string | null>>;
  PersonProfiles: Map<string, ClientPersonProfileEntry>;
  InFlightPersonProfiles: Map<string, Promise<InboxPersonProfileModel | null>>;
  PersonProfileGeneration: number;
  PersonProfileBypassUntilMs: number;
  PersonProfileBypassedKeys: Set<string>;
}

function normalizeUserId(provider: IMetadataProvider, explicitUserID?: string | null): string | null {
  const raw = (explicitUserID ?? provider.CurrentUser?.ID ?? '').trim().toLowerCase();
  return raw.length > 0 ? raw : null;
}

/** Build a stable cache key for a standard or custom view + optional attachment & channel filters. */
export function BuildInboxViewCacheKey(
  view: InboxViewKey,
  userViewID: string | null,
  channelTypeID: string | null,
  hasAttachmentsOnly = false,
): string {
  const viewPart = userViewID?.trim()
    ? `uv:${userViewID.trim().toLowerCase()}`
    : `std:${view}`;
  const attPart = hasAttachmentsOnly && view !== 'attachments' ? '::att:1' : '';
  const channelPart = channelTypeID?.trim() ? channelTypeID.trim().toLowerCase() : 'all';
  return `${viewPart}${attPart}::ch:${channelPart}`;
}

function buildChannelCountsKey(channelTypeID: string | null): string {
  return channelTypeID?.trim() ? channelTypeID.trim().toLowerCase() : 'all';
}

function buildAvatarEntryKey(accountID: string, userIdentifier: string): string {
  return `${accountID.trim().toLowerCase()}::${userIdentifier.trim().toLowerCase()}`;
}

/**
 * Per-provider, strictly user-scoped client caching and prefetch engine for Unified Inbox.
 * Stored inside a `WeakMap<IMetadataProvider, ...>` so entries automatically garbage-collect
 * with their provider and never bleed data between signed-in users.
 */
export class InboxEngine {
  private static readonly bucketsByProvider = new WeakMap<
    IMetadataProvider,
    Map<string, InboxUserCacheBucket>
  >();

  private static getOrCreateBucket(
    provider: IMetadataProvider,
    explicitUserID?: string | null,
  ): InboxUserCacheBucket | null {
    const userId = normalizeUserId(provider, explicitUserID);
    if (!userId) return null;
    let byUser = this.bucketsByProvider.get(provider);
    if (!byUser) {
      byUser = new Map<string, InboxUserCacheBucket>();
      this.bucketsByProvider.set(provider, byUser);
    }
    let bucket = byUser.get(userId);
    if (!bucket) {
      bucket = {
        Views: new Map(),
        PrefetchedPages: new Map(),
        InFlightPrefetches: new Map(),
        ViewCountsByChannel: new Map(),
        Avatars: new Map(),
        InFlightAvatars: new Map(),
        PersonProfiles: new Map(),
        InFlightPersonProfiles: new Map(),
        PersonProfileGeneration: 0,
        PersonProfileBypassUntilMs: 0,
        PersonProfileBypassedKeys: new Set(),
      };
      byUser.set(userId, bucket);
    }
    return bucket;
  }

  /** Read a cached view snapshot for instant view switching, if present. */
  public static GetCachedView(
    provider: IMetadataProvider,
    view: InboxViewKey,
    userViewID: string | null,
    channelTypeID: string | null,
    nowMs = Date.now(),
    explicitUserID?: string | null,
    hasAttachmentsOnly = false,
  ): { Snapshot: InboxCachedViewSnapshot; IsStale: boolean } | null {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return null;
    const key = BuildInboxViewCacheKey(view, userViewID, channelTypeID, hasAttachmentsOnly);
    const hit = bucket.Views.get(key);
    if (!hit) return null;
    // Promote LRU recency
    bucket.Views.delete(key);
    bucket.Views.set(key, hit);
    return {
      Snapshot: {
        Threads: [...hit.Threads],
        TotalCount: hit.TotalCount,
        LoadedOffset: hit.LoadedOffset,
        FetchedAtMs: hit.FetchedAtMs,
      },
      IsStale: nowMs - hit.FetchedAtMs >= VIEW_CACHE_TTL_MS,
    };
  }

  /** Store or update a cached view snapshot (LRU-bounded per user). */
  public static SetCachedView(
    provider: IMetadataProvider,
    view: InboxViewKey,
    userViewID: string | null,
    channelTypeID: string | null,
    snapshot: { Threads: ReadonlyArray<InboxThreadModel>; TotalCount: number; LoadedOffset: number },
    nowMs = Date.now(),
    explicitUserID?: string | null,
    hasAttachmentsOnly = false,
  ): void {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return;
    const key = BuildInboxViewCacheKey(view, userViewID, channelTypeID, hasAttachmentsOnly);
    if (bucket.Views.has(key)) {
      bucket.Views.delete(key);
    } else if (bucket.Views.size >= MAX_CACHED_VIEW_BUCKETS) {
      const oldest = bucket.Views.keys().next().value;
      if (oldest !== undefined) {
        bucket.Views.delete(oldest);
      }
    }
    bucket.Views.set(key, {
      Threads: [...snapshot.Threads],
      TotalCount: snapshot.TotalCount,
      LoadedOffset: snapshot.LoadedOffset,
      FetchedAtMs: nowMs,
    });
  }

  /**
   * Kick off a deduplicated background prefetch for `startRow` on a view+channel scope.
   * No-op if the page is already prefetched or currently in-flight.
   */
  public static PrefetchNextPage(
    provider: IMetadataProvider,
    view: InboxViewKey,
    userViewID: string | null,
    channelTypeID: string | null,
    startRow: number,
    loader: () => Promise<{ Threads: InboxThreadModel[]; TotalCount: number }>,
    explicitUserID?: string | null,
    hasAttachmentsOnly = false,
  ): Promise<InboxPrefetchedPage | null> {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return Promise.resolve(null);
    const cacheKey = BuildInboxViewCacheKey(view, userViewID, channelTypeID, hasAttachmentsOnly);
    const prefetchKey = `${cacheKey}::row:${startRow}`;

    const existingReady = bucket.PrefetchedPages.get(prefetchKey);
    if (existingReady && Date.now() - existingReady.FetchedAtMs < VIEW_CACHE_TTL_MS) {
      return Promise.resolve(existingReady);
    }
    const existingFlight = bucket.InFlightPrefetches.get(prefetchKey);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = loader()
      .then((res) => {
        const page: InboxPrefetchedPage = {
          StartRow: startRow,
          Threads: [...res.Threads],
          TotalCount: res.TotalCount,
          FetchedAtMs: Date.now(),
        };
        // Only write back if bucket hasn't been invalidated mid-flight
        const currentBucket = this.getOrCreateBucket(provider, explicitUserID);
        if (currentBucket === bucket) {
          bucket.PrefetchedPages.set(prefetchKey, page);
        }
        return page;
      })
      .catch(() => null)
      .finally(() => {
        if (bucket.InFlightPrefetches.get(prefetchKey) === promise) {
          bucket.InFlightPrefetches.delete(prefetchKey);
        }
      });

    bucket.InFlightPrefetches.set(prefetchKey, promise);
    return promise;
  }

  /**
   * Consume a ready prefetched page synchronously (0ms!) or await an in-flight prefetch if one is
   * already running for `startRow`, returning `null` if no prefetch exists.
   */
  public static async ConsumePrefetchedPage(
    provider: IMetadataProvider,
    view: InboxViewKey,
    userViewID: string | null,
    channelTypeID: string | null,
    startRow: number,
    explicitUserID?: string | null,
    hasAttachmentsOnly = false,
  ): Promise<InboxPrefetchedPage | null> {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return null;
    const cacheKey = BuildInboxViewCacheKey(view, userViewID, channelTypeID, hasAttachmentsOnly);
    const prefetchKey = `${cacheKey}::row:${startRow}`;

    const ready = bucket.PrefetchedPages.get(prefetchKey);
    if (ready) {
      bucket.PrefetchedPages.delete(prefetchKey);
      if (Date.now() - ready.FetchedAtMs < VIEW_CACHE_TTL_MS) {
        return ready;
      }
      return null;
    }

    const inFlight = bucket.InFlightPrefetches.get(prefetchKey);
    if (inFlight) {
      const awaited = await inFlight;
      bucket.PrefetchedPages.delete(prefetchKey);
      return awaited;
    }
    return null;
  }

  /** Read authoritative per-view counts cached for a channel filter (independent of active view). */
  public static GetCachedViewCounts(
    provider: IMetadataProvider,
    channelTypeID: string | null,
    explicitUserID?: string | null,
  ): InboxWorkspaceViewCounts | null {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return null;
    const hit = bucket.ViewCountsByChannel.get(buildChannelCountsKey(channelTypeID));
    return hit ? { ...hit.Counts } : null;
  }

  /** Store authoritative per-view counts for a channel filter. */
  public static SetCachedViewCounts(
    provider: IMetadataProvider,
    channelTypeID: string | null,
    counts: InboxWorkspaceViewCounts,
    nowMs = Date.now(),
    explicitUserID?: string | null,
  ): void {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return;
    bucket.ViewCountsByChannel.set(buildChannelCountsKey(channelTypeID), {
      Counts: { ...counts },
      FetchedAtMs: nowMs,
    });
  }

  /** Optimistically apply a single-thread transition across all cached view-count scopes for this user. */
  public static ApplyThreadMutationToCachedCounts(
    provider: IMetadataProvider,
    prevThread: InboxThreadModel | null | undefined,
    nextThread: InboxThreadModel | null | undefined,
    explicitUserID?: string | null,
  ): void {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    if (!bucket) return;
    const threadChannelKey = (nextThread?.ChannelTypeID ?? prevThread?.ChannelTypeID ?? '').trim().toLowerCase();
    for (const [channelKey, entry] of bucket.ViewCountsByChannel.entries()) {
      if (channelKey === 'all' || (threadChannelKey && channelKey === threadChannelKey)) {
        entry.Counts = ApplyThreadMutationToViewCounts(entry.Counts, prevThread, nextThread);
      }
    }
  }

  /**
   * Resolve a participant avatar through the strictly user-scoped client cache (positive & negative
   * TTL + concurrent in-flight deduplication across composite-avatar quadrants).
   */
  public static async GetOrFetchAvatar(
    provider: IMetadataProvider,
    accountID: string,
    userIdentifier: string,
    fetcher: () => Promise<{ Ok: boolean; DataUrl: string | null }>,
    nowMs = Date.now(),
    explicitUserID?: string | null,
  ): Promise<string | null> {
    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    const key = buildAvatarEntryKey(accountID, userIdentifier);
    if (!bucket) {
      const res = await fetcher().catch(() => ({ Ok: false, DataUrl: null }));
      return res.Ok ? res.DataUrl : null;
    }

    const cached = bucket.Avatars.get(key);
    if (cached) {
      if (cached.ExpiresAtMs > nowMs) {
        bucket.Avatars.delete(key);
        bucket.Avatars.set(key, cached);
        return cached.DataUrl;
      }
      bucket.Avatars.delete(key);
    }

    const existingFlight = bucket.InFlightAvatars.get(key);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = fetcher()
      .then((res) => {
        const currentBucket = this.getOrCreateBucket(provider, explicitUserID);
        if (res.Ok && currentBucket === bucket) {
          if (bucket.Avatars.has(key)) {
            bucket.Avatars.delete(key);
          } else if (bucket.Avatars.size >= MAX_CLIENT_AVATAR_CACHE_ENTRIES) {
            const oldest = bucket.Avatars.keys().next().value;
            if (oldest !== undefined) {
              bucket.Avatars.delete(oldest);
            }
          }
          bucket.Avatars.set(key, {
            DataUrl: res.DataUrl,
            ExpiresAtMs: Date.now() + CLIENT_AVATAR_CACHE_TTL_MS,
          });
        }
        return res.Ok ? res.DataUrl : null;
      })
      .catch(() => null)
      .finally(() => {
        if (bucket.InFlightAvatars.get(key) === promise) {
          bucket.InFlightAvatars.delete(key);
        }
      });

    bucket.InFlightAvatars.set(key, promise);
    return promise;
  }

  /**
   * Resolve a person hover card profile through the strictly user-scoped client cache
   * with TTL expiration and concurrent in-flight deduplication.
   */
  public static async GetOrFetchPersonProfile(
    provider: IMetadataProvider,
    profileKey: string,
    fetcher: (bypassServerCache: boolean) => Promise<{
      Ok: boolean;
      Profile: InboxPersonProfileModel | null;
      Cacheable?: boolean;
    }>,
    nowMs = Date.now(),
    explicitUserID?: string | null,
  ): Promise<InboxPersonProfileModel | null> {
    const clone = (p: InboxPersonProfileModel | null): InboxPersonProfileModel | null =>
      p
        ? {
            ...p,
            BusinessPhones: [...p.BusinessPhones],
            LinkedRecords: p.LinkedRecords.map((r) => ({ ...r })),
          }
        : null;

    const bucket = this.getOrCreateBucket(provider, explicitUserID);
    const key = profileKey.trim().toLowerCase();
    if (!bucket || !key) {
      const res = await fetcher(false).catch(() => ({ Ok: false, Profile: null, Cacheable: false }));
      return res.Ok ? clone(res.Profile) : null;
    }

    const cached = bucket.PersonProfiles.get(key);
    if (cached) {
      if (cached.ExpiresAtMs > nowMs) {
        bucket.PersonProfiles.delete(key);
        bucket.PersonProfiles.set(key, cached);
        return clone(cached.Profile);
      }
      bucket.PersonProfiles.delete(key);
    }

    const existingFlight = bucket.InFlightPersonProfiles.get(key);
    if (existingFlight) {
      return existingFlight.then((p) => clone(p));
    }

    const generation = bucket.PersonProfileGeneration;
    const bypassServerCache =
      nowMs < bucket.PersonProfileBypassUntilMs && !bucket.PersonProfileBypassedKeys.has(key);

    const promise = fetcher(bypassServerCache)
      .then((res) => {
        const currentBucket = this.getOrCreateBucket(provider, explicitUserID);
        if (
          res.Ok &&
          res.Cacheable !== false &&
          currentBucket === bucket &&
          bucket.PersonProfileGeneration === generation
        ) {
          if (bypassServerCache) {
            bucket.PersonProfileBypassedKeys.add(key);
          }
          if (bucket.PersonProfiles.has(key)) {
            bucket.PersonProfiles.delete(key);
          } else if (bucket.PersonProfiles.size >= MAX_CLIENT_PERSON_PROFILE_CACHE_ENTRIES) {
            const oldest = bucket.PersonProfiles.keys().next().value;
            if (oldest !== undefined) {
              bucket.PersonProfiles.delete(oldest);
            }
          }
          bucket.PersonProfiles.set(key, {
            Profile: clone(res.Profile),
            ExpiresAtMs: Date.now() + CLIENT_PERSON_PROFILE_CACHE_TTL_MS,
          });
        }
        return res.Ok ? clone(res.Profile) : null;
      })
      .catch(() => null)
      .finally(() => {
        if (bucket.InFlightPersonProfiles.get(key) === promise) {
          bucket.InFlightPersonProfiles.delete(key);
        }
      });

    bucket.InFlightPersonProfiles.set(key, promise);
    return promise;
  }

  /**
   * Immediately evict cached views, prefetched pages, and counts for the active user (or all users
   * on the provider). Called on `SpaceGrantRevoked`, explicit `Refresh()`, and account toggles.
   */
  public static Invalidate(
    provider: IMetadataProvider,
    options?: { UserID?: string | null; IncludeAvatars?: boolean },
  ): void {
    const byUser = this.bucketsByProvider.get(provider);
    if (!byUser) return;
    const targetUserId = options?.UserID !== undefined
      ? (options.UserID ?? '').trim().toLowerCase()
      : normalizeUserId(provider);

    if (targetUserId) {
      const bucket = byUser.get(targetUserId);
      if (!bucket) return;
      bucket.Views.clear();
      bucket.PrefetchedPages.clear();
      bucket.InFlightPrefetches.clear();
      bucket.ViewCountsByChannel.clear();
      bucket.PersonProfileGeneration++;
      bucket.PersonProfiles.clear();
      bucket.InFlightPersonProfiles.clear();
      bucket.PersonProfileBypassUntilMs = Date.now() + CLIENT_PERSON_PROFILE_CACHE_TTL_MS;
      bucket.PersonProfileBypassedKeys.clear();
      if (options?.IncludeAvatars) {
        bucket.Avatars.clear();
        bucket.InFlightAvatars.clear();
      }
      return;
    }

    for (const bucket of byUser.values()) {
      bucket.PersonProfileGeneration++;
    }
    byUser.clear();
  }
}
