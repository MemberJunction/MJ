import { UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * ID of the MJ system user, the account the server runs its own work as. Seeded by the baseline on
 * both platforms; the same value as `UserCache.SYSTEM_USER_ID` in the SQL Server provider, which
 * this package cannot import.
 */
export const SystemUserID: string = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';

/**
 * True when this user is the MJ system user. Null/undefined-safe, and case-insensitive because the
 * same UUID arrives with different casing depending on its source.
 */
export function IsSystemUser(user: UserInfo | null | undefined): boolean {
    return !!user?.ID && UUIDsEqual(user.ID, SystemUserID);
}
