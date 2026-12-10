import { GetGlobalObjectStore } from '@memberjunction/global';
import type { IMetadataProvider } from './interfaces';
import type { UserInfo } from './securityInfo';

/** Returns the MJ system user for `provider`'s connection, or nothing when it is not known yet. */
export type SystemUserLookup = (provider?: IMetadataProvider) => UserInfo | null | undefined | Promise<UserInfo | null | undefined>;

/** Kept in the global object store, not a module static, so every copy of this package in a process sees one value. */
const SYSTEM_USER_LOOKUP_KEY = '___MJCore___SystemUserLookup';

/**
 * Registers where server code finds the MJ system user. A server data provider's setup registers its user cache here,
 * so packages that cannot depend on the provider (such as `@memberjunction/storage`) can still reach the system user in
 * any host that set the provider up. Pass `null` to clear it.
 */
export function SetSystemUserLookup(lookup: SystemUserLookup | null): void {
    const store = GetGlobalObjectStore();
    if (!store) {
        throw new Error('SetSystemUserLookup: no global object store is available');
    }
    store[SYSTEM_USER_LOOKUP_KEY] = lookup;
}

/** The lookup registered with {@link SetSystemUserLookup}, or `null` when none is registered. */
export function GetSystemUserLookup(): SystemUserLookup | null {
    const lookup = GetGlobalObjectStore()?.[SYSTEM_USER_LOOKUP_KEY];
    return typeof lookup === 'function' ? (lookup as SystemUserLookup) : null;
}
