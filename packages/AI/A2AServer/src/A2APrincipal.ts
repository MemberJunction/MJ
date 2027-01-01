import { IsAnonymousUserIdentity, IsSystemUserIdentity, type UserInfo } from '@memberjunction/core';

/**
 * Whether a user may act through the A2A server: the account is active and is not the built-in
 * System or Anonymous principal.
 */
export function IsAllowedA2APrincipal(user: UserInfo): boolean {
    return user.IsActive === true && !IsSystemUserIdentity(user) && !IsAnonymousUserIdentity(user);
}

/**
 * Resolves the user an A2A request runs as from the user bound to a validated API key.
 *
 * The cached copy of the user is preferred so its roles are populated for permission and row-level
 * security checks, and so a change to the account (such as deactivation) is seen even when the key
 * validation returned an older copy. Returns `null` when the resolved user may not act.
 *
 * @param keyUser - The user returned by API key validation.
 * @param cachedUserById - Looks a user up in the server's user cache by ID.
 */
export function ResolveA2ARequestUser(
    keyUser: UserInfo,
    cachedUserById: (id: string) => UserInfo | undefined,
): UserInfo | null {
    const user = cachedUserById(keyUser.ID) ?? keyUser;
    return IsAllowedA2APrincipal(user) ? user : null;
}
