/**
 * Pure L0 Media Attachment LRU Object-URL Cache & Single Active Playback Coordinator.
 * Zero DOM, zero framework, zero external dependencies.
 *
 * Guarantees:
 * - Bounded entry count AND bounded total byte budget so high-res thumbnails & inline media blobs
 *   never leak browser memory across long Inbox sessions.
 * - Deterministic `RevokeUrl` invocation on LRU eviction, explicit deletion, scope invalidation
 *   (e.g. thread switch), and full `Clear()` teardown.
 * - Single active media playback coordinator so starting any inline video/audio player or opening
 *   media in the side Preview Pane immediately pauses any previously playing media tile.
 */

/** Default maximum number of cached media/thumbnail URLs held in client memory. */
export const DEFAULT_MEDIA_CACHE_MAX_ENTRIES = 64; // bounds simultaneous object URLs across active threads without thrashing visible cards

/** Default maximum cumulative byte budget for cached client media/thumbnail blobs (48 MiB). */
export const DEFAULT_MEDIA_CACHE_MAX_BYTES = 48 * 1024 * 1024; // bounds browser blob RAM while accommodating multiple thumbnails and inline media clips

/** Cached media URL entry managed by {@link InboxMediaObjectUrlCache}. */
export interface InboxCachedMediaUrlEntry {
  Url: string;
  ContentType: string;
  ByteLength: number;
  IsObjectUrl: boolean;
}

/** Injectable URL lifecycle hooks so the L0 cache stays 100% DOM-free and deterministically testable. */
export interface InboxMediaUrlLifecycleHooks {
  RevokeUrl?: (url: string) => void;
  /** Optional predicate protecting actively playing entries from LRU eviction. */
  IsProtected?: (key: string) => boolean;
  /** Optional callback invoked whenever an entry is evicted due to count or byte limits. */
  OnEvict?: (key: string, entry: InboxCachedMediaUrlEntry) => void;
}

/** Configuration options for {@link InboxMediaObjectUrlCache}. */
export interface InboxMediaObjectUrlCacheOptions extends InboxMediaUrlLifecycleHooks {
  MaxEntries?: number;
  MaxTotalBytes?: number;
}

/**
 * Bounded LRU cache for attachment thumbnail & inline media URLs (`blob:` or validated `data:`).
 * Always revokes evicted or cleared `IsObjectUrl` entries so zero `URL.createObjectURL` leaks occur.
 */
export class InboxMediaObjectUrlCache {
  private readonly entries = new Map<string, InboxCachedMediaUrlEntry>();
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly revokeUrl: (url: string) => void;
  private readonly isProtected: (key: string) => boolean;
  private readonly onEvict?: (key: string, entry: InboxCachedMediaUrlEntry) => void;
  private totalBytes = 0;

  constructor(options?: InboxMediaObjectUrlCacheOptions) {
    this.maxEntries = Math.max(1, options?.MaxEntries ?? DEFAULT_MEDIA_CACHE_MAX_ENTRIES);
    this.maxTotalBytes = Math.max(1024, options?.MaxTotalBytes ?? DEFAULT_MEDIA_CACHE_MAX_BYTES);
    this.revokeUrl = options?.RevokeUrl ?? (() => undefined);
    this.isProtected = options?.IsProtected ?? (() => false);
    this.onEvict = options?.OnEvict;
  }

  public get Size(): number {
    return this.entries.size;
  }

  public get TotalBytes(): number {
    return this.totalBytes;
  }

  public Has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Retrieve an entry and promote it to most-recently-used position. */
  public Get(key: string): InboxCachedMediaUrlEntry | null {
    const found = this.entries.get(key);
    if (!found) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, found);
    return found;
  }

  /**
   * Insert or replace an entry, evicting least-recently-used entries until entry-count and
   * byte-budget limits are satisfied. Rejects entries that individually exceed `MaxTotalBytes`
   * (revoking their object URL immediately) so the byte ceiling is a hard invariant.
   */
  public Set(key: string, entry: InboxCachedMediaUrlEntry): boolean {
    const normalizedBytes = Number.isFinite(entry.ByteLength) && entry.ByteLength > 0
      ? Math.trunc(entry.ByteLength)
      : 0;
    if (normalizedBytes > this.maxTotalBytes) {
      if (entry.IsObjectUrl) {
        this.safeRevoke(entry.Url);
      }
      return false;
    }
    const normalized: InboxCachedMediaUrlEntry = {
      Url: entry.Url,
      ContentType: entry.ContentType,
      ByteLength: normalizedBytes,
      IsObjectUrl: entry.IsObjectUrl,
    };

    // Verify protected entries leave enough room under maxEntries and maxTotalBytes BEFORE mutating cache.
    let protectedCount = 0;
    let protectedBytes = 0;
    for (const [k, v] of this.entries.entries()) {
      if (k === key) continue;
      if (this.isProtected(k)) {
        protectedCount++;
        protectedBytes += v.ByteLength;
      }
    }
    if (protectedCount + 1 > this.maxEntries || protectedBytes + normalized.ByteLength > this.maxTotalBytes) {
      if (normalized.IsObjectUrl) {
        this.safeRevoke(normalized.Url);
      }
      return false;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - existing.ByteLength);
      if (existing.IsObjectUrl && existing.Url !== normalized.Url) {
        this.safeRevoke(existing.Url);
      }
    }

    this.entries.set(key, normalized);
    this.totalBytes += normalized.ByteLength;
    this.evictIfNeeded(key);
    return true;
  }

  /** Remove a single key and revoke its object URL if applicable. */
  public Delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (!existing) {
      return false;
    }
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.ByteLength);
    if (existing.IsObjectUrl) {
      this.safeRevoke(existing.Url);
    }
    return true;
  }

  /**
   * Evict and revoke every entry whose key starts with `prefix` (e.g. when leaving a thread
   * or switching accounts).
   */
  public ClearByPrefix(prefix: string): number {
    if (!prefix) return 0;
    let removed = 0;
    for (const [key] of [...this.entries.entries()]) {
      if (key.startsWith(prefix)) {
        if (this.Delete(key)) {
          removed++;
        }
      }
    }
    return removed;
  }

  /**
   * Evict and revoke every entry whose key does NOT start with `keepPrefix`
   * (useful for keeping the active thread warm while reclaiming previous threads).
   */
  public ClearExceptPrefix(keepPrefix: string): number {
    let removed = 0;
    for (const [key] of [...this.entries.entries()]) {
      if (!keepPrefix || !key.startsWith(keepPrefix)) {
        if (this.Delete(key)) {
          removed++;
        }
      }
    }
    return removed;
  }

  /** Revoke all object URLs and empty the cache (mandatory on controller teardown). */
  public Clear(): void {
    for (const entry of this.entries.values()) {
      if (entry.IsObjectUrl) {
        this.safeRevoke(entry.Url);
      }
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  private evictIfNeeded(protectedKey: string): void {
    for (const [oldestKey, oldestEntry] of [...this.entries.entries()]) {
      const withinCount = this.entries.size <= this.maxEntries;
      const withinBytes = this.totalBytes <= this.maxTotalBytes;
      if (withinCount && withinBytes) {
        break;
      }
      if (oldestKey === protectedKey || this.isProtected(oldestKey)) {
        continue;
      }
      this.entries.delete(oldestKey);
      this.totalBytes = Math.max(0, this.totalBytes - oldestEntry.ByteLength);
      if (oldestEntry.IsObjectUrl) {
        this.safeRevoke(oldestEntry.Url);
      }
      try {
        this.onEvict?.(oldestKey, oldestEntry);
      } catch {
        // Ignore consumer eviction callback errors.
      }
    }
  }

  private safeRevoke(url: string): void {
    try {
      this.revokeUrl(url);
    } catch {
      // Ignore host revocation errors during teardown.
    }
  }
}

/**
 * Pure L0 single-active media playback coordinator.
 * Ensures at most one inline audio/video tile (or preview pane player) plays at any instant.
 */
export class InboxMediaPlaybackCoordinator {
  private readonly players = new Map<string, () => void>();
  private activeKey: string | null = null;
  private epoch = 0;

  /** Monotonic playback-intent epoch incremented on every play start and PauseAll call. */
  public GetEpoch(): number {
    return this.epoch;
  }

  public get ActiveKey(): string | null {
    return this.activeKey;
  }

  public get RegisteredCount(): number {
    return this.players.size;
  }

  /** Register a playable media handle and return a disposer pausing & removing it on DOM unmount. */
  public Register(key: string, pauseFn: () => void): () => void {
    this.players.set(key, pauseFn);
    return () => {
      if (this.players.get(key) === pauseFn) {
        this.safePause(pauseFn);
        this.players.delete(key);
      }
      if (this.activeKey === key) {
        this.activeKey = null;
      }
    };
  }

  /** Notify that `key` started playing; immediately pauses every other registered player. */
  public NotifyPlay(key: string): void {
    this.epoch++;
    for (const [otherKey, pauseFn] of this.players.entries()) {
      if (otherKey !== key) {
        this.safePause(pauseFn);
      }
    }
    this.activeKey = key;
  }

  /** Notify that `key` paused or ended. */
  public NotifyPause(key: string): void {
    if (this.activeKey === key) {
      this.activeKey = null;
    }
  }

  /** Pause all currently registered media players (e.g. thread switch or Preview Pane open). */
  public PauseAll(exceptKey?: string): void {
    this.epoch++;
    for (const [key, pauseFn] of this.players.entries()) {
      if (exceptKey && key === exceptKey) {
        continue;
      }
      this.safePause(pauseFn);
    }
    if (!exceptKey || this.activeKey !== exceptKey) {
      this.activeKey = exceptKey ?? null;
    }
  }

  /** Pause all registered players and clear the registry on destroy. */
  public Clear(): void {
    this.PauseAll();
    this.players.clear();
    this.activeKey = null;
  }

  private safePause(pauseFn: () => void): void {
    try {
      pauseFn();
    } catch {
      // Ignore media element pause errors when detached.
    }
  }
}
