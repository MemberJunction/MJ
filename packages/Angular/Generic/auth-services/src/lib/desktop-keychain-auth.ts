/**
 * @fileoverview Optional Electron OS keychain (`safeStorage`) authentication bridge hook.
 *
 * Classifies auth providers between OIDC/PKCE keychain authentication and isolated
 * Electron session-partition authentication, validates token freshness with clock-skew
 * protection, and delegates all keychain/PKCE operations to {@link DesktopBridgeService}.
 */

import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { DesktopBridgeService } from './desktop-bridge.service';
import type {
  DesktopBridgeAuthSession,
  DesktopBridgeAuthSessionChangedEvent,
  DesktopBridgePkceStartRequest,
} from './desktop-bridge.types';

/** Authentication persistence and login strategy selected for the active host and provider. */
export type DesktopAuthStrategy = 'keychain-pkce' | 'session-partition' | 'browser';

/**
 * Normalized provider type identifiers eligible for Electron OS keychain (`safeStorage`)
 * token persistence and main-process OAuth 2.0 + PKCE S256 login flows.
 * Non-OIDC providers (Magic Link, WorkOS, Cognito, custom SAML, etc.) use the isolated
 * per-workspace Electron session partition instead.
 */
export const DESKTOP_KEYCHAIN_PKCE_PROVIDER_TYPES: ReadonlySet<string> = new Set<string>([
  'auth0',
  'msal',
  'entra',
  'okta',
  'oidc',
]);

/** Default 60-second clock-skew safety buffer subtracted from token expiration before treating a keychain session as fresh. */
export const DEFAULT_TOKEN_EXPIRY_SKEW_MS = 60_000; // 60s expiry skew margin so nearly-expired keychain tokens are not hydrated

/** Optional parameters controlling keychain session hydration freshness checks. */
export interface DesktopKeychainHydrateOptions {
  readonly MinSkewMs?: number;
}

/**
 * Pure classification helper selecting the authentication strategy for a given provider type
 * and runtime host.
 *
 * - Returns `'browser'` whenever not running inside Electron.
 * - Returns `'keychain-pkce'` in Electron when the normalized `providerType` is in
 *   {@link DESKTOP_KEYCHAIN_PKCE_PROVIDER_TYPES}.
 * - Returns `'session-partition'` in Electron for all other providers (Magic Link, WorkOS,
 *   Cognito, custom SAML, or unspecified provider types).
 */
export function ResolveDesktopAuthStrategy(
  providerType: string | null | undefined,
  isElectron: boolean
): DesktopAuthStrategy {
  if (!isElectron) {
    return 'browser';
  }
  const normalizedProvider = typeof providerType === 'string' ? providerType.trim().toLowerCase() : '';
  if (normalizedProvider.length > 0 && DESKTOP_KEYCHAIN_PKCE_PROVIDER_TYPES.has(normalizedProvider)) {
    return 'keychain-pkce';
  }
  return 'session-partition';
}

/**
 * Injectable Angular root service bridging authentication providers to MemberJunction Desktop's
 * Electron OS keychain (`safeStorage`) and main-process OAuth 2.0 + PKCE S256 login flow.
 *
 * Gracefully degrades to no-op/browser behavior outside Electron and never reads or writes
 * browser WebStorage (`localStorage` / `sessionStorage`).
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopKeychainAuthService {
  private readonly desktopBridge = inject(DesktopBridgeService);

  /** Resolves the authentication strategy for the specified provider type in the current runtime. */
  public GetAuthStrategy(providerType?: string | null): DesktopAuthStrategy {
    return ResolveDesktopAuthStrategy(providerType, this.desktopBridge.IsElectron);
  }

  /**
   * Returns `true` when `session` holds a non-empty access token whose expiration timestamp
   * remains strictly ahead of `nowMs + max(0, skewMs)`. Missing, malformed, non-finite, or
   * expired timestamps are always rejected.
   */
  public IsKeychainSessionFresh(
    session: DesktopBridgeAuthSession | null,
    nowMs: number = Date.now(),
    skewMs: number = DEFAULT_TOKEN_EXPIRY_SKEW_MS
  ): boolean {
    if (!session || typeof session.AccessToken !== 'string' || session.AccessToken.trim().length === 0) {
      return false;
    }
    if (!isValidEpochMs(session.ExpiresAtEpochMs) || !Number.isFinite(nowMs) || !Number.isFinite(skewMs)) {
      return false;
    }
    const effectiveSkewMs = Math.max(0, skewMs);
    return session.ExpiresAtEpochMs - effectiveSkewMs > nowMs;
  }

  /**
   * Hydrates a fresh encrypted auth session from Electron `safeStorage`.
   * Returns `null` when not running in Electron or when no fresh session is available.
   */
  public async HydrateSession(options?: DesktopKeychainHydrateOptions): Promise<DesktopBridgeAuthSession | null> {
    if (!this.desktopBridge.IsElectron) {
      return null;
    }
    const session = await this.desktopBridge.GetAuthSession();
    const skewMs = options?.MinSkewMs ?? DEFAULT_TOKEN_EXPIRY_SKEW_MS;
    if (!this.IsKeychainSessionFresh(session, Date.now(), skewMs)) {
      return null;
    }
    return session;
  }

  /** Persists an auth session via Electron `safeStorage`. Never writes to WebStorage. */
  public async PersistSession(session: DesktopBridgeAuthSession): Promise<boolean> {
    return this.desktopBridge.SaveAuthSession(session);
  }

  /** Clears any persisted encrypted auth session in Electron `safeStorage`. */
  public async ClearSession(): Promise<boolean> {
    return this.desktopBridge.ClearAuthSession();
  }

  /** Starts a main-process OAuth 2.0 + PKCE S256 login flow in the OS browser. */
  public async StartOidcPkceLogin(request: DesktopBridgePkceStartRequest): Promise<boolean> {
    return this.desktopBridge.StartPkceLogin(request);
  }

  /** Observable stream of main-process keychain auth session change events. */
  public get SessionChanged$(): Observable<DesktopBridgeAuthSessionChangedEvent> {
    return this.desktopBridge.AuthSessionChanged$;
  }
}

function isValidEpochMs(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
