/**
 * @fileoverview Shared in-memory OAuth2 access-token cache with single-flight deduplication,
 * disposal safety, and explicit invalidation for 401 retry handling.
 */

import type { IdentityDirectoryResult } from './IIdentityDirectoryProvider.js';

/** Refresh cached OAuth2 access tokens 60 seconds prior to nominal expiry. */
const DEFAULT_TOKEN_EXPIRY_BUFFER_MS = 60_000;

/** Default OAuth2 token lifetime fallback (1 hour) when upstream omits `expires_in`. */
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;

/** Raw token payload returned by a provider's token acquisition callback. */
export interface AcquiredOAuthToken {
  AccessToken: string;
  ExpiresInSeconds?: number;
}

/**
 * Concurrency-safe in-memory OAuth2 token cache shared by directory providers
 * (Auth0 M2M, Microsoft Entra Graph, Google Workspace service-account exchange).
 *
 * Guarantees:
 * - Single-flight deduplication: concurrent callers share one in-flight token fetch.
 * - Disposal safety: tokens resolving after {@link Dispose} are never written back to cache.
 * - 401 recovery: {@link Invalidate} clears the cached token so a single retry acquires a fresh one.
 */
export class OAuthTokenCache {
  private cachedToken: string | null = null;
  private expiresAtMs = 0;
  private inFlight: Promise<IdentityDirectoryResult<string>> | null = null;
  private generation = 0;
  private disposed = false;

  /**
   * Returns a cached bearer token when still valid, or runs `acquire` once across
   * concurrent callers.
   */
  public async GetToken(
    acquire: () => Promise<IdentityDirectoryResult<AcquiredOAuthToken>>
  ): Promise<IdentityDirectoryResult<string>> {
    if (this.cachedToken && Date.now() < this.expiresAtMs) {
      return { Success: true, Data: this.cachedToken };
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    const fetchGeneration = this.generation;
    const promise = (async (): Promise<IdentityDirectoryResult<string>> => {
      const res = await acquire();
      if (!res.Success || !res.Data?.AccessToken) {
        return {
          Success: false,
          ErrorCode: res.ErrorCode,
          Message: res.Message,
        };
      }

      if (!this.disposed && this.generation === fetchGeneration) {
        const lifetimeSec =
          typeof res.Data.ExpiresInSeconds === 'number' &&
          Number.isFinite(res.Data.ExpiresInSeconds) &&
          res.Data.ExpiresInSeconds > 0
            ? res.Data.ExpiresInSeconds
            : DEFAULT_TOKEN_LIFETIME_SECONDS;
        this.cachedToken = res.Data.AccessToken;
        this.expiresAtMs = Math.max(
          Date.now(),
          Date.now() + lifetimeSec * 1000 - DEFAULT_TOKEN_EXPIRY_BUFFER_MS
        );
      }

      return { Success: true, Data: res.Data.AccessToken };
    })().finally(() => {
      if (this.inFlight === promise) {
        this.inFlight = null;
      }
    });

    this.inFlight = promise;
    return promise;
  }

  /** Clears the cached token and detaches any in-flight fetch (e.g. after receiving HTTP 401). */
  public Invalidate(): void {
    this.generation++;
    this.cachedToken = null;
    this.expiresAtMs = 0;
    this.inFlight = null;
  }

  /**
   * Invalidates the cached token only if it matches `failedToken`, preserving both an
   * already-started in-flight recovery refresh (when `cachedToken` is `null`) and any
   * freshly acquired recovery token from concurrent 401 retries on an older token.
   */
  public InvalidateIfEquals(failedToken: string): void {
    if (this.cachedToken === failedToken) {
      this.Invalidate();
    }
  }

  /** Marks this cache disposed and clears all cached and in-flight token state. */
  public Dispose(): void {
    this.disposed = true;
    this.Invalidate();
  }
}
