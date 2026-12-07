import {
    type IMetadataProvider,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    DoesStoredWorkActivityMatchExclusions,
    ERR_ADMIN_CANNOT_PRESELECT_CHANNELS,
    ERR_USER_OPTED_OUT_STICKY,
    ExpandWorkSurfaceChannelMatchKeys,
    type MJConversationDetailEntity,
    type MJWorkActivityEntity,
    OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID,
    ValidateExclusionsJson,
    ValidateSelectedChannelsJson,
    WORK_ACTIVITY_ENTITY_NAME,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

export { DoesStoredWorkActivityMatchExclusions };

/**
 * Sync, subscription, spend-tracking, and R1 opt-in/opt-out fields on
 * `MJ: User Work Surface Preferences` managed exclusively by server-side workflows (`System`).
 */
export const SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS: readonly string[] = Object.freeze([
    'DailySpendUSD',
    'DailySpendDate',
    'SyncCursor',
    'SubscriptionID',
    'LastSyncedAt',
    'LastError',
    'AdminOptedInByUserID',
    'AdminOptedInAt',
    'UserOptedOutAt',
]);

export interface WorkSurfacePrefFieldState {
    readonly Name: string;
    readonly Dirty: boolean;
}

/**
 * Pure validation helper enforcing Work Surface Preference mutation rules (R1, R3, F12, F13):
 * - Owning users may manage their own preferences; org administrators (`User.Type === 'Owner'`)
 *   may opt users into Work Surfaces in enterprise rollouts (R1), while non-admin callers can
 *   never create or modify another user's preference.
 * - Sticky user opt-out (R1): once a user explicitly turns a surface off (`UserOptedOutAt != null`),
 *   an administrator cannot re-enable it over the user's choice (`ERR_USER_OPTED_OUT_STICKY`).
 * - Direct messages remain strictly owner-opt-in (R3): admins cannot enable `IncludeDirectMessages`
 *   on another user's preference.
 * - `UserID` and `WorkSurfaceTypeID` are immutable after create.
 * - Server-managed sync/spend/subscription/opt-in fields cannot be modified by non-`System` callers.
 * - `DailyCostCapUSD` must be finite, non-negative, and for non-admin callers cannot exceed the
 *   surface's org-admin daily ceiling (`maxDailyCostCapUSD`) (F13).
 * - `SelectedChannelsJSON` refuses direct-message IDs fail-closed; `ExclusionsJSON` is shape-validated (F13).
 */
export function ValidateUserWorkSurfacePreferenceClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    isAdminUser?: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    workSurfaceTypeDirty: boolean;
    isEnabled?: boolean;
    previousIsEnabled?: boolean;
    userOptedOutAt?: Date | string | null;
    dailyCostCapUSD: number;
    dailyCostCapDirty?: boolean;
    previousDailyCostCapUSD?: number | null;
    maxDailyCostCapUSD?: number | null;
    includeDirectMessages?: boolean;
    previousIncludeDirectMessages?: boolean;
    selectedChannelsJSON?: string | null;
    previousSelectedChannelsJSON?: string | null;
    exclusionsJSON?: string | null;
    previousExclusionsJSON?: string | null;
    serverManagedFieldStates: ReadonlyArray<WorkSurfacePrefFieldState>;
}): string | null {
    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId?.trim()) {
        return 'Authenticated user context is required to manage work surface preferences.';
    }
    const targetOwnerId = params.isSaved
        ? (params.preSaveUserId ?? params.currentUserId)
        : params.currentUserId;
    if (!targetOwnerId) {
        return 'UserID is required on MJ: User Work Surface Preferences.';
    }
    const isSelf = UUIDsEqual(targetOwnerId, params.contextUserId);
    const isAdmin = Boolean(params.isAdminUser);
    if (!isSelf && !isAdmin) {
        return 'Users can only manage their own work surface preferences.';
    }
    // R1 sticky opt-out: once the user explicitly switched a surface off (UserOptedOutAt != null),
    // an administrator cannot re-enable it over the user's choice; only the user may re-enable.
    const hasStickyUserOptOut =
        params.userOptedOutAt !== undefined &&
        params.userOptedOutAt !== null &&
        String(params.userOptedOutAt).trim() !== '';
    if (!isSelf && isAdmin && params.isEnabled === true && hasStickyUserOptOut) {
        return `${ERR_USER_OPTED_OUT_STICKY}: Cannot enable work surface because the user explicitly opted out; only the user can re-enable it.`;
    }
    // R3 (I5): refuse admin enabling DMs on create or false -> true transition, while still
    // permitting admins to disable a surface or turn DMs off when the owner already had DMs on.
    const enablingDMs =
        Boolean(params.includeDirectMessages) && (!params.isSaved || params.previousIncludeDirectMessages !== true);
    if (!isSelf && isAdmin && enablingDMs) {
        return 'Administrators cannot enable direct messages on another user\'s work surface preference; direct messages require individual opt-in.';
    }
    if (params.currentUserId && !UUIDsEqual(params.currentUserId, targetOwnerId)) {
        return 'UserID on MJ: User Work Surface Preferences is immutable.';
    }
    if (params.isSaved && params.workSurfaceTypeDirty) {
        return 'WorkSurfaceTypeID on MJ: User Work Surface Preferences is immutable.';
    }
    if (!Number.isFinite(params.dailyCostCapUSD) || params.dailyCostCapUSD < 0) {
        return 'DailyCostCapUSD must be a non-negative number.';
    }
    // F13 (I5): enforce the org-admin ceiling on create or when a non-admin raises DailyCostCapUSD
    // so users with an admin-granted cap or lowered default ceiling are never locked out of saving
    // scope-narrowing changes (disabling the surface, toggling DMs off, or adding exclusions).
    const isRaisingCap =
        !params.isSaved ||
        (params.dailyCostCapDirty !== false &&
            (params.previousDailyCostCapUSD === undefined ||
                params.previousDailyCostCapUSD === null ||
                params.dailyCostCapUSD > params.previousDailyCostCapUSD));
    if (
        !isAdmin &&
        isRaisingCap &&
        params.maxDailyCostCapUSD !== undefined &&
        params.maxDailyCostCapUSD !== null &&
        Number.isFinite(params.maxDailyCostCapUSD) &&
        params.dailyCostCapUSD > params.maxDailyCostCapUSD
    ) {
        return `DailyCostCapUSD ($${params.dailyCostCapUSD.toFixed(2)}) exceeds the organization daily ceiling ($${params.maxDailyCostCapUSD.toFixed(2)}) for this work surface.`;
    }
    // F13 (I4): validate SelectedChannelsJSON and ExclusionsJSON fail-closed for structure and DM channel IDs.
    const selectedChannelsCheck = ValidateSelectedChannelsJson(params.selectedChannelsJSON);
    if (!selectedChannelsCheck.Valid) {
        return selectedChannelsCheck.Reason ?? 'SelectedChannelsJSON is invalid.';
    }
    const exclusionsCheck = ValidateExclusionsJson(params.exclusionsJSON);
    if (!exclusionsCheck.Valid) {
        return exclusionsCheck.Reason ?? 'ExclusionsJSON is invalid.';
    }
    // I6: non-self admins may opt users in/out per R1 but cannot weaken owner privacy exclusions
    // or widen an existing user's channel selection.
    if (!isSelf && isAdmin) {
        const wideningError = CheckAdminScopeWidening({
            isSaved: params.isSaved,
            previousExclusionsJSON: params.previousExclusionsJSON,
            nextExclusionsJSON: params.exclusionsJSON,
            previousSelectedChannelsJSON: params.previousSelectedChannelsJSON,
            nextSelectedChannelsJSON: params.selectedChannelsJSON,
        });
        if (wideningError) {
            return wideningError;
        }
    }
    for (const field of params.serverManagedFieldStates) {
        if (field.Dirty) {
            return `Field '${field.Name}' on MJ: User Work Surface Preferences is server-managed and cannot be modified directly.`;
        }
    }
    return null;
}

/**
 * Page size for keyset-paginated (`ID > lastId`) work-activity purge scans so large histories
 * never load unbounded rows into memory in a single query (N9 / F10).
 */
const WORK_ACTIVITY_PURGE_PAGE_SIZE = 500;

/**
 * Keyset-paginated loader for `MJ: Work Activities` rows matching `extraFilter`, ordered by
 * `ID ASC` so purge passes handle arbitrarily large user histories safely without offset drift.
 */
export async function LoadAllMatchingWorkActivities(
    provider: IMetadataProvider,
    extraFilter: string,
    systemUser: UserInfo,
    errorContext: string
): Promise<MJWorkActivityEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const collected: MJWorkActivityEntity[] = [];
    let lastId: string | null = null;
    while (true) {
        const pagedFilter = lastId
            ? `(${extraFilter}) AND ID > '${EscapeSQLString(lastId)}'`
            : extraFilter;
        const lookup = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: pagedFilter,
                OrderBy: 'ID ASC',
                MaxRows: WORK_ACTIVITY_PURGE_PAGE_SIZE,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!lookup.Success) {
            throw new Error(`Failed to load ${errorContext}: ${lookup.ErrorMessage}`);
        }
        const batch = lookup.Results ?? [];
        if (batch.length === 0) {
            break;
        }
        collected.push(...batch);
        if (batch.length < WORK_ACTIVITY_PURGE_PAGE_SIZE) {
            break;
        }
        const nextCursor = batch[batch.length - 1]?.ID;
        if (!nextCursor || nextCursor === lastId) {
            break;
        }
        lastId = nextCursor;
    }
    return collected;
}

/**
 * Verifies that an org administrator modifying another user's work-surface preference does not
 * weaken the owner's privacy exclusions or silently widen an existing channel selection (I6 / R1).
 */
export function CheckAdminScopeWidening(params: {
    isSaved: boolean;
    previousExclusionsJSON: string | null | undefined;
    nextExclusionsJSON: string | null | undefined;
    previousSelectedChannelsJSON: string | null | undefined;
    nextSelectedChannelsJSON: string | null | undefined;
}): string | null {
    const nextRules = parseExclusionRules(params.nextExclusionsJSON);
    if (nextRules.excludePrivateEvents === false) {
        return 'Administrators cannot disable excludePrivateEvents on another user\'s work surface preference.';
    }

    const nextChannels = parseSelectedChannels(params.nextSelectedChannelsJSON);
    if (!params.isSaved) {
        // SF1: admin-created preference rows must start with empty SelectedChannelsJSON so an
        // administrator cannot pre-select specific channels on another person's behalf.
        if (nextChannels.length > 0) {
            return `${ERR_ADMIN_CANNOT_PRESELECT_CHANNELS}: Administrators cannot pre-select channels when creating another user's work surface preference.`;
        }
        return null;
    }

    const prevRules = parseExclusionRules(params.previousExclusionsJSON);
    const listKeys: ReadonlyArray<
        keyof Pick<
            WorkSurfaceExclusionRules,
            'senders' | 'domains' | 'channels' | 'folders' | 'labels' | 'sensitivityLabels'
        >
    > = ['senders', 'domains', 'channels', 'folders', 'labels', 'sensitivityLabels'];

    for (const key of listKeys) {
        const prevSet = normalizeTokenSet(prevRules[key]);
        if (prevSet.size === 0) {
            continue;
        }
        const nextSet = normalizeTokenSet(nextRules[key]);
        for (const token of prevSet) {
            if (!nextSet.has(token)) {
                return `Administrators cannot remove existing '${key}' exclusion entries from another user's work surface preference.`;
            }
        }
    }

    const prevChannels = parseSelectedChannels(params.previousSelectedChannelsJSON);
    if (nextChannels.length > 0) {
        const prevChannelKeys = new Set<string>();
        for (const ch of prevChannels) {
            for (const k of ExpandWorkSurfaceChannelMatchKeys(ch.id)) {
                prevChannelKeys.add(k);
            }
        }
        for (const ch of nextChannels) {
            const matchKeys = ExpandWorkSurfaceChannelMatchKeys(ch.id);
            if (!matchKeys.some((k) => prevChannelKeys.has(k))) {
                return 'Administrators cannot add new channels to another user\'s existing work surface preference.';
            }
        }
    }

    return null;
}

function normalizeToken(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeTokenSet(values: readonly unknown[] | undefined): Set<string> {
    const out = new Set<string>();
    if (!Array.isArray(values)) {
        return out;
    }
    for (const v of values) {
        const clean = normalizeToken(v);
        if (clean) {
            out.add(clean);
        }
    }
    return out;
}

function parseSelectedChannels(raw: string | null | undefined): WorkSurfaceSelectedChannel[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const parsed = SafeJSONParse<WorkSurfaceSelectedChannel[]>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter(
        (entry): entry is WorkSurfaceSelectedChannel =>
            Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim().length > 0)
    );
}

function parseExclusionRules(raw: string | null | undefined): WorkSurfaceExclusionRules {
    if (!raw || !raw.trim()) {
        return {};
    }
    const parsed = SafeJSONParse<WorkSurfaceExclusionRules>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
    }
    return parsed;
}

/**
 * Returns the list of channel IDs present in `previousJson` that are no longer selected in
 * `currentJson` (F10).
 */
export function ComputeRemovedChannelIds(
    previousJson: string | null | undefined,
    currentJson: string | null | undefined
): string[] {
    const prev = parseSelectedChannels(previousJson);
    if (prev.length === 0) {
        return [];
    }
    const currentKeys = new Set<string>();
    for (const ch of parseSelectedChannels(currentJson)) {
        for (const k of ExpandWorkSurfaceChannelMatchKeys(ch.id)) {
            currentKeys.add(k);
        }
    }
    const removed: string[] = [];
    for (const ch of prev) {
        const id = ch.id.trim();
        const matchKeys = ExpandWorkSurfaceChannelMatchKeys(id);
        const stillSelected = matchKeys.some((k) => currentKeys.has(k));
        if (!stillSelected) {
            removed.push(id);
        }
    }
    return removed;
}

/**
 * Returns `true` when `currentJson` introduces any new exclusion entry or enables
 * `excludePrivateEvents` compared to `previousJson` (F10).
 */
export function HasAddedExclusions(
    previousJson: string | null | undefined,
    currentJson: string | null | undefined
): boolean {
    const prev = parseExclusionRules(previousJson);
    const curr = parseExclusionRules(currentJson);

    const listKeys: ReadonlyArray<
        keyof Pick<
            WorkSurfaceExclusionRules,
            'senders' | 'domains' | 'channels' | 'folders' | 'labels' | 'sensitivityLabels'
        >
    > = ['senders', 'domains', 'channels', 'folders', 'labels', 'sensitivityLabels'];

    for (const key of listKeys) {
        const prevSet = normalizeTokenSet(prev[key]);
        for (const token of normalizeTokenSet(curr[key])) {
            if (!prevSet.has(token)) {
                return true;
            }
        }
    }

    if (prev.excludePrivateEvents === false && curr.excludePrivateEvents !== false) {
        return true;
    }
    return false;
}

/**
 * Deletes Home Thread `MJ: Conversation Details` notes that were surfaced from purged
 * `MJ: Work Activities` rows when the caller explicitly opted in (`DeleteHomeThreadNotes: true`,
 * honoring Sponsor Ruling R4). Strictly verifies ownership (`UserID === params.UserID`) and
 * provenance (`SourceTypeID === OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID`) before deleting.
 */
export async function PurgeWorkSurfaceHomeThreadNotes(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        ConversationDetailIDs: readonly string[];
        SystemUser: UserInfo;
    }
): Promise<number> {
    const uniqueIds = Array.from(
        new Set(params.ConversationDetailIDs.map((id) => id.trim()).filter(Boolean))
    );
    if (uniqueIds.length === 0) {
        return 0;
    }

    let deletedNotes = 0;
    for (const detailId of uniqueIds) {
        const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
            'MJ: Conversation Details',
            params.SystemUser
        );
        if (!(await detail.Load(detailId))) {
            continue;
        }
        // Only delete observed work-activity notes owned by this user — never touch user turns or other users' rows.
        if (
            !detail.UserID ||
            !UUIDsEqual(detail.UserID, params.UserID) ||
            !detail.SourceTypeID ||
            !UUIDsEqual(detail.SourceTypeID, OBSERVED_WORK_ACTIVITY_SOURCE_TYPE_ID)
        ) {
            continue;
        }
        const deleted = await detail.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete observed Primary Thread note ${detailId}: ${
                    detail.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedNotes++;
    }
    return deletedNotes;
}

/**
 * Deletes all `ActivityKind = 'Direct Message'` rows for `(UserID, WorkSurfaceTypeID)` when a
 * user toggles `IncludeDirectMessages` off, verifying post-delete that zero remain (F10).
 */
export async function PurgeDirectMessageActivities(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        WorkSurfaceTypeID: string;
        SystemUser: UserInfo;
    }
): Promise<number> {
    const rv = RunView.FromMetadataProvider(provider);
    const filter = `OwnerUserID='${EscapeSQLString(params.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(params.WorkSurfaceTypeID)}' AND ActivityKind='Direct Message'`;
    const rows = await LoadAllMatchingWorkActivities(
        provider,
        filter,
        params.SystemUser,
        'Direct Message WorkActivity rows for purge'
    );

    let deletedCount = 0;
    for (const row of rows) {
        const deleted = await row.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete Direct Message WorkActivity ${row.ID}: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedCount++;
    }

    const verify = await rv.RunView(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: filter,
            ResultType: 'count_only',
        },
        params.SystemUser
    );
    if (!verify.Success || verify.TotalRowCount !== 0) {
        throw new Error(
            `Post-purge Direct Message WorkActivity verification failed: remaining=${verify.TotalRowCount}`
        );
    }
    return deletedCount;
}

/**
 * Deletes `MJ: Work Activities` rows for channels removed from `SelectedChannelsJSON` (F10).
 */
export async function PurgeActivitiesForDeselectedChannels(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        WorkSurfaceTypeID: string;
        RemovedChannelIds: readonly string[];
        SystemUser: UserInfo;
    }
): Promise<number> {
    if (params.RemovedChannelIds.length === 0) {
        return 0;
    }
    const removedKeySet = new Set<string>();
    for (const id of params.RemovedChannelIds) {
        for (const k of ExpandWorkSurfaceChannelMatchKeys(id)) {
            removedKeySet.add(k);
        }
    }

    const filter = `OwnerUserID='${EscapeSQLString(params.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(params.WorkSurfaceTypeID)}' AND ActivityKind <> 'Direct Message'`;
    const rows = await LoadAllMatchingWorkActivities(
        provider,
        filter,
        params.SystemUser,
        'channel WorkActivity rows for deselection purge'
    );

    let deletedCount = 0;
    for (const row of rows) {
        const rowKeys = ExpandWorkSurfaceChannelMatchKeys(row.ChannelOrFolderKey ?? '');
        if (!rowKeys.some((k) => removedKeySet.has(k))) {
            continue;
        }
        const deleted = await row.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete deselected-channel WorkActivity ${row.ID}: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedCount++;
    }
    return deletedCount;
}

/**
 * Deletes `MJ: Work Activities` rows for `(UserID, WorkSurfaceTypeID)` that match newly added
 * `ExclusionsJSON` rules (F10).
 */
export async function PurgeActivitiesMatchingExclusions(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        WorkSurfaceTypeID: string;
        ExclusionsJSON: string | null | undefined;
        SystemUser: UserInfo;
    }
): Promise<number> {
    const rules = parseExclusionRules(params.ExclusionsJSON);
    const filter = `OwnerUserID='${EscapeSQLString(params.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(params.WorkSurfaceTypeID)}'`;
    const rows = await LoadAllMatchingWorkActivities(
        provider,
        filter,
        params.SystemUser,
        'WorkActivity rows for exclusion purge'
    );

    let deletedCount = 0;
    for (const row of rows) {
        if (!DoesStoredWorkActivityMatchExclusions(row, rules)) {
            continue;
        }
        const deleted = await row.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete excluded WorkActivity ${row.ID}: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedCount++;
    }
    return deletedCount;
}
