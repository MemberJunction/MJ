import { BaseEntity, IMetadataProvider, RunView, RunViewParams, TRANSACTION_ROLLED_BACK_MESSAGE } from '@memberjunction/core';
import { MJUserEntity } from '@memberjunction/core-entities';

/**
 * Entities whose rows only describe a user's own membership and personal setup — role
 * memberships, app list, settings, favorites, notification and layout preferences. Deleting the
 * user deletes these with it. Anything else that references the user (conversations, views,
 * audit history, API keys, owned records) is real data and makes the delete fail, which is the
 * point at which an admin should deactivate the account instead.
 */
export const USER_SETUP_ENTITIES: readonly string[] = [
    'MJ: User Roles',
    'MJ: User Applications',
    'MJ: User Settings',
    'MJ: User Favorites',
    'MJ: User Notification Preferences',
    'MJ: User Work Surface Preferences',
    'MJ: Dashboard User Preferences',
    'MJ: Dashboard User States',
    'MJ: User Record Logs',
    'MJ: User Notifications',
];

/** Advice appended when the server refuses a delete because real data still points at the user. */
export const DEACTIVATE_INSTEAD_ADVICE = 'Deactivate the account instead to keep that history and block sign-in.';

/**
 * Deletes the users together with their {@link USER_SETUP_ENTITIES} rows in ONE transaction
 * group, so a refusal leaves everything as it was. Returns null on success, otherwise a message
 * naming what stopped the delete.
 */
export async function DeleteUsersWithSetup(provider: IMetadataProvider, users: readonly MJUserEntity[]): Promise<string | null> {
    if (users.length === 0) {
        return null;
    }
    const setupRows = await loadSetupRows(provider, users);
    const tg = await provider.CreateTransactionGroup();
    const enrolled: BaseEntity[] = [...setupRows, ...users];
    const refusals: string[] = [];
    for (const row of enrolled) {
        row.TransactionGroup = tg;
        if (!(await row.Delete())) {
            refusals.push(describeFailure(row, users));
        }
    }
    const submitted = refusals.length === 0 && (await tg.Submit());
    const failures = submitted ? [] : refusals.length > 0 ? refusals : failedRows(enrolled).map((row) => describeFailure(row, users));
    for (const row of enrolled) {
        row.TransactionGroup = null;
    }
    if (submitted) {
        return null;
    }
    const detail = failures.length > 0 ? failures.join(' ') : 'The server refused the delete and rolled it back.';
    return `Nothing was deleted. ${detail} ${DEACTIVATE_INSTEAD_ADVICE}`;
}

/** Loads every setup row for the users in one batched round trip. */
async function loadSetupRows(provider: IMetadataProvider, users: readonly MJUserEntity[]): Promise<BaseEntity[]> {
    const idList = users.map((u) => `'${u.ID}'`).join(',');
    const params: RunViewParams[] = USER_SETUP_ENTITIES.map((entityName) => ({
        EntityName: entityName,
        ExtraFilter: `UserID IN (${idList})`,
        ResultType: 'entity_object',
    }));
    const results = await RunView.FromMetadataProvider(provider).RunViews<BaseEntity>(params);
    const failed = results.find((r) => !r.Success);
    if (failed) {
        throw new Error(`Could not load the users' role memberships and settings: ${failed.ErrorMessage}`);
    }
    return results.flatMap((r) => r.Results ?? []);
}

/**
 * Rows the server refused for a reason of their own. When one row fails, every other row in the
 * group reports only that it was rolled back with it; those lines say nothing and are left out.
 */
function failedRows(rows: readonly BaseEntity[]): BaseEntity[] {
    return rows.filter(
        (row) => row.LatestResult && !row.LatestResult.Success && !row.LatestResult.CompleteMessage?.includes(TRANSACTION_ROLLED_BACK_MESSAGE)
    );
}

/** Names the row (a user by name, a setup row by entity) and the server's reason. */
function describeFailure(row: BaseEntity, users: readonly MJUserEntity[]): string {
    const user = users.find((u) => u === row);
    const what = user ? user.Name : row.EntityInfo.Name;
    return `${what}: ${row.LatestResult?.CompleteMessage || 'refused without a reason'}`;
}
