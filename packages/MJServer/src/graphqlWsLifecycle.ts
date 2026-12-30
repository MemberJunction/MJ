/**
 * @fileoverview GraphQL WebSocket (`graphql-ws`) session lifetime & re-validation helpers (SEC-56).
 *
 * Ensures that:
 * 1. Every authenticated WebSocket connection — including non-expiring API keys — has a bounded
 *    maximum lifetime (`webSocketMaxLifetimeMs`, default 24 hours) so sockets cannot stay open
 *    indefinitely with stale credentials or roles.
 * 2. Subsequent subscription operations on an active WebSocket re-check user active status and
 *    API-key validity so deactivated users and revoked API keys cannot open new subscriptions
 *    on an already-connected socket.
 *
 * @module @memberjunction/server
 */

import type { UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import type { UserPayload } from './types.js';

/** Default upper bound (24 hours in ms) for a GraphQL WebSocket connection lifetime. */
export const DEFAULT_WS_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000; // 24h ceiling so non-expiring API-key WebSockets must periodically reconnect & re-authenticate

/**
 * Maximum delay (ms) that Node.js `setTimeout` can schedule without overflowing its signed 32-bit
 * integer timer (2^31 - 1 ms, ~24.8 days). Values above this overflow to 1 ms in Node and would
 * immediately close WebSocket connections.
 */
export const MAX_WS_TIMEOUT_MS = 2_147_483_647; // Node.js setTimeout signed 32-bit int ceiling (~24.8 days)

/** Periodic re-validation cadence (5 minutes in ms) for already-open WebSocket subscriptions (SEC-56). */
export const DEFAULT_WS_REVALIDATION_INTERVAL_MS = 5 * 60 * 1000; // 5-minute sweep so active subscriptions close promptly on user deactivation, role demotion, or API-key revocation

/** Result of checking whether an active WebSocket connection's session is still valid. */
export interface WebSocketSessionCheckResult {
  Valid: boolean;
  Reason?: string;
}

/** Injectable lookup dependencies for {@link ValidateWebSocketSessionActive}. */
export interface WebSocketSessionCheckDeps {
  /** Returns the current cached UserInfo for a user ID (e.g., from `UserCache.Instance`), if present. */
  FindCachedUser?: (userId: string) => UserInfo | undefined;
  /** Re-validates a raw user API key (e.g., via `GetAPIKeyEngine().ValidateAPIKey`) and returns whether it is still active/valid. */
  RevalidateApiKey?: (rawApiKey: string) => Promise<boolean>;
  /** Current wall-clock timestamp in ms (defaults to `Date.now()`). */
  NowMs?: number;
}

/**
 * Computes the timestamp (ms since epoch) at which a GraphQL WebSocket connection MUST be closed,
 * taking the earliest of:
 * - JWT `exp` (if present),
 * - Expiring API key `apiKeyExpiresAtMs` (if present), and
 * - `nowMs + maxLifetimeMs` (always applied, bounding non-expiring API keys).
 */
export function ComputeWebSocketCloseAtMs(
  jwtExpiresAtMs: number | undefined,
  apiKeyExpiresAtMs: number | undefined,
  nowMs: number = Date.now(),
  maxLifetimeMs: number = DEFAULT_WS_MAX_LIFETIME_MS
): number {
  const requestedLifetime = maxLifetimeMs > 0 ? maxLifetimeMs : DEFAULT_WS_MAX_LIFETIME_MS;
  const effectiveMaxLifetime = Math.min(requestedLifetime, MAX_WS_TIMEOUT_MS);
  let closeAt = nowMs + effectiveMaxLifetime;
  if (jwtExpiresAtMs !== undefined && jwtExpiresAtMs < closeAt) {
    closeAt = jwtExpiresAtMs;
  }
  if (apiKeyExpiresAtMs !== undefined && apiKeyExpiresAtMs < closeAt) {
    closeAt = apiKeyExpiresAtMs;
  }
  return closeAt;
}

function collectRoleIdentifiers(user: UserInfo): Set<string> {
  const ids = new Set<string>();
  for (const r of user.UserRoles ?? []) {
    if (typeof r.RoleID === 'string' && r.RoleID.trim().length > 0) {
      ids.add(`id:${NormalizeUUID(r.RoleID)}`);
    } else if (typeof r.Role === 'string' && r.Role.trim().length > 0) {
      ids.add(`name:${r.Role.trim().toLowerCase()}`);
    }
  }
  return ids;
}

/**
 * Returns true when `latestUser` has lost any role or Owner privilege that `sessionUser` still holds.
 * Checking strictly for demotion avoids false positives on tenant-narrowed session clones while
 * guaranteeing revoked roles or Owner demotions immediately terminate the stale WebSocket session.
 */
function hasPrivilegesDemoted(sessionUser: UserInfo, latestUser: UserInfo): boolean {
  const sessionIsOwner = (sessionUser.Type ?? '').trim().toLowerCase() === 'owner';
  const latestIsOwner = (latestUser.Type ?? '').trim().toLowerCase() === 'owner';
  if (sessionIsOwner && !latestIsOwner) {
    return true;
  }
  const latestRoles = collectRoleIdentifiers(latestUser);
  for (const roleKey of collectRoleIdentifiers(sessionUser)) {
    if (!latestRoles.has(roleKey)) {
      return true;
    }
  }
  return false;
}

/**
 * Re-validates an already-connected WebSocket's session before accepting a new subscription
 * or during periodic background sweeps:
 * - Rejects if the API key's recorded expiration timestamp has passed;
 * - Rejects if the cached user record has been deactivated (`IsActive === false`);
 * - Rejects if the cached user's roles or Owner privilege have been demoted since `onConnect`;
 * - When a raw user API key was presented at `onConnect`, re-validates that the key has not
 *   been revoked or expired.
 */
export async function ValidateWebSocketSessionActive(
  userPayload: UserPayload | undefined,
  rawUserApiKey: string | undefined,
  deps: WebSocketSessionCheckDeps = {}
): Promise<WebSocketSessionCheckResult> {
  if (!userPayload || !userPayload.userRecord) {
    return { Valid: false, Reason: 'Missing authenticated WebSocket session' };
  }

  const nowMs = deps.NowMs ?? Date.now();
  if (userPayload.apiKeyExpiresAtMs !== undefined && userPayload.apiKeyExpiresAtMs <= nowMs) {
    return { Valid: false, Reason: 'API key has expired' };
  }

  if (deps.FindCachedUser && userPayload.userRecord.ID) {
    const latestUser = deps.FindCachedUser(userPayload.userRecord.ID);
    if (latestUser && !latestUser.IsActive) {
      return { Valid: false, Reason: 'User account is inactive' };
    }
    // Anonymous magic-link and widget guest sessions synthesize their scoped roles in memory
    // (BuildMagicLinkSessionUser) while the shared Anonymous DB user holds none; skip role
    // demotion comparison for synthesized-role guest sessions so guests are not disconnected.
    if (latestUser && !userPayload.userRecord.IsMagicLinkAnonymous && hasPrivilegesDemoted(userPayload.userRecord, latestUser)) {
      return { Valid: false, Reason: 'User roles changed; reconnect required' };
    }
  }

  if (rawUserApiKey && userPayload.apiKeyHash && deps.RevalidateApiKey) {
    const stillValid = await deps.RevalidateApiKey(rawUserApiKey);
    if (!stillValid) {
      return { Valid: false, Reason: 'API key is revoked or no longer valid' };
    }
  }

  return { Valid: true };
}
