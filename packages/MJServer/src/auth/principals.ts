import { LogError, UserInfo } from '@memberjunction/core';
import { ResolveServerPrincipalFrom, UserCache } from '@memberjunction/sqlserver-dataprovider';

/**
 * The principal in-process server work runs as when there is no caller: the active system user,
 * else the lowest-ID active Owner (the shared ladder in `@memberjunction/sqlserver-dataprovider`).
 * Returns null, and logs one error per purpose, when the deployment has neither; callers skip the
 * work rather than act as an arbitrary cached user.
 *
 * @param purpose short label for the work (e.g. `'RSU CodeGen'`), used in the log line and to
 *                key de-duplication
 */
export function ResolveServerPrincipal(purpose: string): UserInfo | null {
    const principal = ResolveServerPrincipalFrom(UserCache.Instance.Users, UserCache.Instance.SYSTEM_USER_ID).User;
    if (!principal && !reportedPurposes.has(purpose)) {
        reportedPurposes.add(purpose);
        LogError(`[${purpose}] No active system user and no active Owner — skipping work that needs a server principal.`);
    }
    return principal;
}

// ponytail: plain Set, bounded by the handful of literal purposes passed from index.ts; switch to
// an LRU if a caller ever passes a dynamic purpose.
const reportedPurposes = new Set<string>();
