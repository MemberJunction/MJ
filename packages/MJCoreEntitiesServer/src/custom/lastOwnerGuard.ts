import { IRunViewProvider, RunView, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

/**
 * The MJ system user's fixed ID, the same value `UserCache.SYSTEM_USER_ID` in
 * `@memberjunction/sqlserver-dataprovider` returns. Kept here so this pure module does not load a
 * data provider; lastOwnerGuard.test.ts checks that the two agree.
 */
const SystemUserID = 'ecafccec-6a37-ef11-86d4-000d3a4e707e';

/**
 * Whether `userID` is the system user. Compared with its fixed ID rather than the user cache: on a
 * cold cache the system user would otherwise count as a human Owner, and the last real Owner could
 * be demoted.
 */
function isSystemUser(userID: string | null | undefined): boolean {
    return !!userID && UUIDsEqual(userID, SystemUserID);
}

/**
 * The last-Owner rule: a write may not leave the platform without an active Owner other than the
 * MJ system user.
 *
 * WHY. Only an Owner may create users, change another user's record, or create, change or delete
 * roles and access-control records. The system user is an Owner, but nobody signs in as it, so if
 * the last human Owner is demoted, deactivated or deleted, nobody can administer users or access
 * any more without editing the database directly. The rule applies to Owners too — the usual way
 * to reach that state is an Owner demoting or deactivating themselves.
 *
 * It only blocks a change that takes the count from one to zero. A deployment that has never had
 * an active human Owner is not affected by unrelated writes.
 */
export const LAST_OWNER_REFUSED =
    'At least one active Owner other than the system user is required. Make another user an Owner ' +
    'before demoting, deactivating or deleting this one.';

export const LAST_OWNER_UNVERIFIABLE =
    'Could not confirm that another active Owner exists, so this change to an Owner account was ' +
    'refused rather than risk leaving no one able to administer users. Try again.';

/** The parts of a user's state the rule reads, before or after a write. */
export interface OwnerState {
    Type: string | null | undefined;
    IsActive: boolean | null | undefined;
}

/** True for an active Owner. `User.Type` is a fixed-width column, so it is compared trimmed. */
export function IsActiveOwner(state: OwnerState): boolean {
    return !!state.IsActive && (state.Type ?? '').trim().toLowerCase() === 'owner';
}

/**
 * True when a write moves this user out of the active-Owner set: they were an active Owner and,
 * after the write, are not (demoted, deactivated or — with `after` null — deleted). The system
 * user is outside the rule.
 */
export function LeavesActiveOwners(userID: string, before: OwnerState, after: OwnerState | null): boolean {
    if (isSystemUser(userID) || !IsActiveOwner(before)) {
        return false;
    }
    return after === null || !IsActiveOwner(after);
}

/**
 * The refusal for a write that would remove the last active non-system Owner, or null when another
 * one exists. Fails closed: when the count cannot be read the write is refused.
 */
export async function LastOwnerRefusal(
    userID: string,
    provider: IRunViewProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
): Promise<string | null> {
    const others = await countOtherActiveOwners(userID, provider, contextUser);
    if (others === null) {
        return LAST_OWNER_UNVERIFIABLE;
    }
    return others > 0 ? null : LAST_OWNER_REFUSED;
}

async function countOtherActiveOwners(
    userID: string,
    provider: IRunViewProvider | null | undefined,
    contextUser: UserInfo | null | undefined,
): Promise<number | null> {
    const rv = new RunView(provider);
    const result = await rv.RunView<{ ID: string; Type: string; IsActive: boolean }>(
        {
            EntityName: 'MJ: Users',
            ExtraFilter: `IsActive = 1 AND ID <> '${userID}'`,
            Fields: ['ID', 'Type', 'IsActive'],
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser ?? undefined,
    );
    if (!result.Success) {
        return null;
    }
    return result.Results.filter(u => IsActiveOwner(u) && !isSystemUser(u.ID)).length;
}
