import { GetGlobalObjectStore, MJGlobal, UUIDsEqual } from "@memberjunction/global";
// Type-only imports: erased at compile time, so this module has no runtime dependency on the
// rest of MJCore. That matters because entityInfo consumes it, and a runtime import back into
// interfaces/securityInfo would close an import cycle.
import type { IMetadataProvider } from "./interfaces";
import type { UserInfo } from "./securityInfo";

/** Canonical seeded System user ID across all MemberJunction databases. */
export const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';

/** Canonical seeded System user email across all MemberJunction databases. */
export const SYSTEM_USER_EMAIL = 'not.set@nowhere.com';

/** Canonical seeded Anonymous / Magic-Link Guest user ID across all MemberJunction databases. */
export const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

/** Canonical seeded Anonymous / Magic-Link Guest user email across all MemberJunction databases. */
export const ANONYMOUS_USER_EMAIL = 'anonymous@magic-link.local';

function normalizeIdentityString(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Returns true when the supplied user object, user ID, or email address identifies the
 * built-in MJ System service principal (including any additional configured system emails).
 */
export function IsSystemUserIdentity(
    userOrIdOrEmail: UserInfo | string | null | undefined,
    additionalSystemEmails?: readonly string[],
): boolean {
    if (!userOrIdOrEmail) {
        return false;
    }
    const extraEmails = (additionalSystemEmails ?? [])
        .map(normalizeIdentityString)
        .filter((e) => e.length > 0);

    if (typeof userOrIdOrEmail === 'string') {
        const normalized = normalizeIdentityString(userOrIdOrEmail);
        if (!normalized) {
            return false;
        }
        if (UUIDsEqual(normalized, SYSTEM_USER_ID) || normalized === SYSTEM_USER_EMAIL) {
            return true;
        }
        return extraEmails.includes(normalized);
    }

    if (WellKnownUserSource.Instance.IsSystemUser(userOrIdOrEmail)) {
        return true;
    }
    if (UUIDsEqual(userOrIdOrEmail.ID, SYSTEM_USER_ID)) {
        return true;
    }
    const email = normalizeIdentityString(userOrIdOrEmail.Email);
    if (email === SYSTEM_USER_EMAIL) {
        return true;
    }
    return email.length > 0 && extraEmails.includes(email);
}

/**
 * Returns true when the supplied user object, user ID, or email address identifies the
 * built-in MJ Anonymous guest principal.
 */
export function IsAnonymousUserIdentity(userOrIdOrEmail: UserInfo | string | null | undefined): boolean {
    if (!userOrIdOrEmail) {
        return false;
    }
    if (typeof userOrIdOrEmail === 'string') {
        const normalized = normalizeIdentityString(userOrIdOrEmail);
        if (!normalized) {
            return false;
        }
        return UUIDsEqual(normalized, ANONYMOUS_USER_ID) || normalized === ANONYMOUS_USER_EMAIL;
    }
    if (UUIDsEqual(userOrIdOrEmail.ID, ANONYMOUS_USER_ID)) {
        return true;
    }
    return normalizeIdentityString(userOrIdOrEmail.Email) === ANONYMOUS_USER_EMAIL;
}

/**
 * True when `user` is absent or represents an anonymous/guest principal
 * (`ANONYMOUS_USER_ID`, anonymous Magic Link session, or Widget Guest session).
 * Anonymous principals are excluded from `Type = 'Everyone'` resource grants.
 */
export function IsAnonymousPrincipal(user: UserInfo | null | undefined): boolean {
    if (!user) return true;
    if (IsAnonymousUserIdentity(user)) return true;
    if (user.IsMagicLinkAnonymous === true) return true;
    if (Boolean(user.WidgetGuestContext)) return true;
    return false;
}

/**
 * Returns true when the supplied user is a non-anonymous Owner (`Type === 'Owner'` / `IsOwner`)
 * or the built-in System principal.
 */
export function IsOwnerOrSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user || IsAnonymousPrincipal(user)) {
        return false;
    }
    return user.IsOwner === true || user.Type?.trim().toLowerCase() === 'owner' || IsSystemUserIdentity(user);
}

/**
 * Supplies the platform's **well-known users** — the built-in, non-human accounts MJ itself
 * acts as — and answers whether a given user is one of them.
 *
 * This is a plug-in point, not a service. The base implementation says "there are none": it
 * returns null and false for everything. Server-side packages register a subclass with
 * `@RegisterClassEx(WellKnownUserSource, …)` that answers properly, and consumers resolve it
 * through the MJGlobal ClassFactory — so a process with no server-side implementation loaded
 * (a browser, most obviously) transparently gets the base answers, which are correct there.
 *
 * **Why this exists as its own seam.** MJCore is shared by browsers and servers, and which
 * account the platform runs its own work as is a server concern. Keeping the identity — and
 * the account's ID — out of MJCore means a browser bundle carries no knowledge of the server's
 * service account, and the answer travels with whichever data-provider package the process
 * actually loaded rather than with a constant compiled into core.
 *
 * **Why it is NOT on `IMetadataProvider`.** A metadata provider's job is data access; platform
 * identity is policy. Keeping it separate also keeps `CurrentUser` meaning what it means today
 * — permanently null on the server — so the many `contextUser ?? provider.CurrentUser`
 * fallbacks keep failing loudly instead of silently escalating to the most privileged account.
 *
 * Today the category has one member, the system user. It has visible future members — the
 * active-Owner fallback that startup and the telephony routers hand-roll, and the
 * scoped-anonymous identity used for widget-guest elevation — and those belong here as their
 * own named methods rather than as variations smuggled into the existing ones.
 */
export class WellKnownUserSource {
    private static readonly _globalStoreKey = '___SINGLETON__WellKnownUserSource';

    /**
     * The registered source for this process, resolved once through the class factory and
     * stored in the Global Object Store so bundler duplication cannot split the cached instance.
     *
     * Cached because {@link IsSystemUser} sits behind permission checks that run per entity and
     * per user; resolving (and allocating) on every call would be needless churn. Registrations
     * happen as module-load side effects of importing a data-provider package, which always
     * precedes any permission evaluation, so caching cannot capture a stale answer in practice.
     * Tests that register a source after first use should call {@link ResetInstance}.
     */
    public static get Instance(): WellKnownUserSource {
        const g = GetGlobalObjectStore();
        if (g) {
            if (!g[WellKnownUserSource._globalStoreKey]) {
                g[WellKnownUserSource._globalStoreKey] =
                    MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource)
                    ?? new WellKnownUserSource();
            }
            return g[WellKnownUserSource._globalStoreKey] as WellKnownUserSource;
        }
        return MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource)
            ?? new WellKnownUserSource();
    }

    /**
     * Drops the cached {@link Instance} so the next access re-resolves through the class
     * factory. Intended for tests that register a source after the cache was populated.
     */
    public static ResetInstance(): void {
        const g = GetGlobalObjectStore();
        if (g) {
            delete g[WellKnownUserSource._globalStoreKey];
        }
    }

    /**
     * True when `user` is the MJ system user — the server's own service account, not a person.
     *
     * Synchronous on purpose: this is consumed by permission checks that cannot await. The base
     * returns false, which is the right answer anywhere no server-side source is registered —
     * a browser has no system account, so no user it holds can be one.
     *
     * Implementations must be null/undefined-safe so callers can pass an optional user directly.
     */
    public IsSystemUser(user: UserInfo | null | undefined): boolean {
        return false;
    }

    /**
     * The MJ system user for the given provider's connection, with `UserRoles` populated, or
     * null when this process has no such identity to offer.
     *
     * Implementations MUST NOT throw — a missing user row, an unconfigured provider, or a
     * failed lookup all resolve to null so callers can degrade rather than crash. Callers MUST
     * treat null as "no elevated identity available" and fall back to their existing behavior.
     *
     * @param provider The provider whose connection the user is being resolved for. Passed
     *   explicitly (rather than read from a global) so a process holding several connections
     *   resolves the account belonging to the one actually in use.
     */
    public async GetSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
        return null;
    }

    /**
     * The identity to write the platform's own records as: the system user, or `caller` when this
     * process has none (a browser, a database with no system row).
     *
     * For records the server produces about what happened (usage stamps, access logs, provenance),
     * whose save must not depend on what the triggering user may edit. Name that user in a column
     * (`UserID`) when it matters who acted. Never use it to read or write on the caller's behalf:
     * that would bypass the caller's permissions.
     */
    public async GetSystemUserOr<T extends UserInfo | undefined>(provider: IMetadataProvider, caller: T): Promise<UserInfo | T> {
        return (await this.GetSystemUser(provider)) ?? caller;
    }
}
