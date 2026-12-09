import { LogError, UserInfo } from '@memberjunction/core';
import { MJLruCache } from '@memberjunction/global';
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
    const principal = ResolveServerPrincipalFrom(UserCache.Instance.Users ?? [], UserCache.Instance.SYSTEM_USER_ID).User;
    if (!principal && reportedPurposes.Get(purpose) === undefined) {
        reportedPurposes.Set(purpose, true);
        LogError(`[${purpose}] No active system user and no active Owner — skipping work that needs a server principal.`);
    }
    return principal;
}

/** Purposes already reported, so each logs once. Bounded, since the function is exported. */
const reportedPurposes = new MJLruCache<string, true>({ maxSize: 64 });
