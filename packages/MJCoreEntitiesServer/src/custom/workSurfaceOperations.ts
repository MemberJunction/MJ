import {
    type IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE,
    ERR_ADMIN_CANNOT_PRESELECT_CHANNELS,
    ERR_USER_OPTED_OUT_STICKY,
    ERR_WORK_SURFACE_ADMIN_REQUIRED,
    ERR_WORK_SURFACE_NOTES_DELETE_DENIED,
    type MJAuditLogEntity,
    type MJUserConnectedAccountEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_ID,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID,
    WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { PurgeConnectedAccountTokens } from './MJUserConnectedAccountEntityServer.server';
import {
    PurgeWorkSurfaceActivityAndSubscription,
    PurgeWorkSurfacesForConnectedAccount,
    ValidateUserWorkSurfacePreferenceClientMutation,
} from './MJUserWorkSurfacePreferenceEntityServer.server';
import {
    LoadAllMatchingWorkActivities,
    PurgeWorkSurfaceHomeThreadNotes,
} from './workSurfaceCleanup';

function isStrictSystemActor(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    const sys = UserCache.Instance.GetSystemUser();
    return Boolean(sys && UUIDsEqual(user.ID, sys.ID));
}

function isOrgAdminActor(user: UserInfo | null | undefined): boolean {
    return Boolean(user && (user.Type ?? '').trim().toLowerCase() === 'owner');
}

async function resolveSystemActorOrThrow(provider: IMetadataProvider, reason: string): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        null;
    if (!sys || !isStrictSystemActor(sys)) {
        throw new Error(`Unable to resolve System user context for ${reason}.`);
    }
    return sys;
}

export interface AdminSetWorkSurfaceOptInParams {
    TargetUserID: string;
    WorkSurfaceTypeID: string;
    /** Opt-in flag (defaults to `false` on new preference creation per R1 safe default). */
    IsEnabled?: boolean;
    UserConnectedAccountID?: string | null;
    DailyCostCapUSD?: number;
    ExclusionsJSON?: string | null;
    SelectedChannelsJSON?: string | null;
    /** Optional override for disconnect cleanup when disabling an existing surface (R4: defaults `false`). */
    DeleteHomeThreadNotes?: boolean;
}

export interface AdminSetWorkSurfaceOptInResult {
    Success: boolean;
    PreferenceID?: string;
    Created?: boolean;
    AuditLogID?: string;
    RemainingActivities?: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/**
 * Audited server operation for enterprise administrators (`User.Type === 'Owner'`) to opt a user
 * into or out of a Work Surface (Sponsor Ruling R1 + F7 RLS compatibility).
 *
 * Because `MJ: User Work Surface Preferences` enforces owner-only row-level security for `UI` and
 * zeroes `Developer`/`Integration` (F7), enterprise rollout provisioning routes through this
 * server operation which:
 * 1. Verifies `actingUser.Type === 'Owner'` (or `System`) fail-closed.
 * 2. Executes the lookup/upsert under `System` context so owner-only RLS on `UI` is not bypassed
 *    for ordinary queries.
 * 3. Strictly enforces R3 (forces `IncludeDirectMessages = false` on creation and never enables
 *    DMs on update), I4 (`SelectedChannelsJSON` validation), I6 (never strips owner exclusions or
 *    disables `excludePrivateEvents` or widens an existing channel list), and org/account gates.
 */
export async function AdminSetWorkSurfaceOptInForUser(
    provider: IMetadataProvider,
    actingUser: UserInfo | null | undefined,
    params: AdminSetWorkSurfaceOptInParams
): Promise<AdminSetWorkSurfaceOptInResult> {
    const isSystem = isStrictSystemActor(actingUser);
    const isAdmin = isOrgAdminActor(actingUser);
    if (!actingUser?.ID?.trim() || (!isSystem && !isAdmin)) {
        return {
            Success: false,
            ErrorCode: ERR_WORK_SURFACE_ADMIN_REQUIRED,
            ErrorMessage: `${ERR_WORK_SURFACE_ADMIN_REQUIRED}: Only organization administrators (Owner) may manage another user's work surface opt-in.`,
        };
    }

    const targetUserId = params.TargetUserID?.trim();
    const surfaceTypeId = params.WorkSurfaceTypeID?.trim();
    if (!targetUserId || !surfaceTypeId) {
        return {
            Success: false,
            ErrorMessage: 'TargetUserID and WorkSurfaceTypeID are required.',
        };
    }

    const systemUser = await resolveSystemActorOrThrow(provider, 'admin work-surface opt-in');
    const surfaceType = await provider.GetEntityObject<MJWorkSurfaceTypeEntity>(
        WORK_SURFACE_TYPE_ENTITY_NAME,
        systemUser
    );
    if (!(await surfaceType.Load(surfaceTypeId))) {
        return { Success: false, ErrorMessage: 'The selected work surface type does not exist.' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const existingLookup = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
        {
            EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            ExtraFilter: `UserID='${EscapeSQLString(targetUserId)}' AND WorkSurfaceTypeID='${EscapeSQLString(surfaceTypeId)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!existingLookup.Success) {
        return {
            Success: false,
            ErrorMessage: `Unable to look up existing work surface preference: ${existingLookup.ErrorMessage}`,
        };
    }

    const existing = existingLookup.Results[0] ?? null;
    const isSaved = Boolean(existing);
    const pref =
        existing ??
        (await provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            systemUser
        ));

    const previousEnabled = isSaved ? Boolean(pref.IsEnabled) : false;
    const previousIncludeDMs = isSaved ? Boolean(pref.IncludeDirectMessages) : false;
    const previousDailyCostCapUSD = isSaved ? Number(pref.DailyCostCapUSD) : null;
    const previousExclusionsJSON = isSaved ? pref.ExclusionsJSON : null;
    const previousSelectedChannelsJSON = isSaved ? pref.SelectedChannelsJSON : null;
    const previousSubscriptionId = isSaved ? pref.SubscriptionID : null;

    const isSelf = UUIDsEqual(actingUser.ID, targetUserId);
    // SF2 content-independent guard: a non-self administrator updating an existing preference may
    // never supply ExclusionsJSON or SelectedChannelsJSON, preventing confirmation oracles against
    // the owner's private exclusion lists or channel selections.
    if (
        isSaved &&
        !isSelf &&
        !isSystem &&
        (params.ExclusionsJSON !== undefined || params.SelectedChannelsJSON !== undefined)
    ) {
        return {
            Success: false,
            ErrorCode: ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE,
            ErrorMessage: `${ERR_ADMIN_CANNOT_MODIFY_USER_PRIVACY_SCOPE}: Administrators cannot modify another user's ExclusionsJSON or SelectedChannelsJSON.`,
        };
    }

    const nextEnabled = params.IsEnabled !== undefined ? Boolean(params.IsEnabled) : (isSaved ? previousEnabled : false);
    const nextCap =
        params.DailyCostCapUSD !== undefined
            ? Number(params.DailyCostCapUSD)
            : isSaved
              ? Number(pref.DailyCostCapUSD)
              : Number(surfaceType.DefaultDailyCostCapUSD ?? DEFAULT_SURFACE_DAILY_COST_CAP_USD);
    const nextExclusions = params.ExclusionsJSON !== undefined ? params.ExclusionsJSON : previousExclusionsJSON;
    const nextSelectedChannels =
        params.SelectedChannelsJSON !== undefined ? params.SelectedChannelsJSON : previousSelectedChannelsJSON;
    const nextAccountId =
        params.UserConnectedAccountID !== undefined
            ? params.UserConnectedAccountID
            : isSaved
              ? pref.UserConnectedAccountID
              : null;

    // R3: admins NEVER enable IncludeDirectMessages; on creation it is always false, and turning off clears it.
    const nextIncludeDMs = !isSaved || !nextEnabled ? false : previousIncludeDMs;

    const refusal = ValidateUserWorkSurfacePreferenceClientMutation({
        isSaved,
        isSystemUser: false,
        isAdminUser: true,
        contextUserId: actingUser.ID,
        preSaveUserId: targetUserId,
        currentUserId: targetUserId,
        workSurfaceTypeDirty: false,
        isEnabled: nextEnabled,
        previousIsEnabled: previousEnabled,
        userOptedOutAt: isSaved ? pref.UserOptedOutAt : null,
        dailyCostCapUSD: nextCap,
        dailyCostCapDirty: params.DailyCostCapUSD !== undefined,
        previousDailyCostCapUSD,
        maxDailyCostCapUSD: Number(surfaceType.DefaultDailyCostCapUSD),
        includeDirectMessages: nextIncludeDMs,
        previousIncludeDirectMessages: previousIncludeDMs,
        selectedChannelsJSON: nextSelectedChannels,
        previousSelectedChannelsJSON,
        exclusionsJSON: nextExclusions,
        previousExclusionsJSON,
        serverManagedFieldStates: [],
    });
    if (refusal) {
        const errorCode = refusal.startsWith(ERR_USER_OPTED_OUT_STICKY)
            ? ERR_USER_OPTED_OUT_STICKY
            : refusal.startsWith(ERR_ADMIN_CANNOT_PRESELECT_CHANNELS)
              ? ERR_ADMIN_CANNOT_PRESELECT_CHANNELS
              : undefined;
        return { Success: false, ErrorCode: errorCode, ErrorMessage: refusal };
    }

    if (params.DeleteHomeThreadNotes && !isSelf && !isSystem) {
        return {
            Success: false,
            ErrorCode: ERR_WORK_SURFACE_NOTES_DELETE_DENIED,
            ErrorMessage: `${ERR_WORK_SURFACE_NOTES_DELETE_DENIED}: Only the owning user or System may delete Home Thread notes during disconnect.`,
        };
    }

    if (nextEnabled) {
        if (!surfaceType.IsActive || !surfaceType.IsEnabledForOrg) {
            return {
                Success: false,
                ErrorMessage: `Work surface '${surfaceType.Name}' is not active or not enabled for this organization.`,
            };
        }
        if (surfaceType.ConnectedAccountProvider && !nextAccountId) {
            return {
                Success: false,
                ErrorMessage: `A connected '${surfaceType.ConnectedAccountProvider}' account owned by the user is required before enabling '${surfaceType.Name}'.`,
            };
        }
    }

    // Validate connected account ownership whenever a non-null account ID is supplied, even on disabled rows.
    if (nextAccountId) {
        const acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
            USER_CONNECTED_ACCOUNT_ENTITY_NAME,
            systemUser
        );
        if (!(await acct.Load(nextAccountId)) || !UUIDsEqual(acct.UserID, targetUserId)) {
            return {
                Success: false,
                ErrorMessage: 'Connected account does not exist or is not owned by the target user.',
            };
        }
        if (
            (nextEnabled && acct.Status !== 'Connected') ||
            (surfaceType.ConnectedAccountProvider && acct.Provider !== surfaceType.ConnectedAccountProvider)
        ) {
            return {
                Success: false,
                ErrorMessage: `Connected account must be active and match provider '${surfaceType.ConnectedAccountProvider ?? acct.Provider}'.`,
            };
        }
    }

    const isAdminOptIn = !isSelf && nextEnabled && (!isSaved || !previousEnabled);
    const optedInAt = new Date();

    if (!isSaved) {
        pref.UserID = targetUserId;
        pref.WorkSurfaceTypeID = surfaceTypeId;
    }
    pref.IsEnabled = nextEnabled;
    pref.IncludeDirectMessages = nextIncludeDMs;
    pref.UserConnectedAccountID = nextAccountId;
    pref.DailyCostCapUSD = nextCap;
    pref.ExclusionsJSON = nextExclusions ?? null;
    pref.SelectedChannelsJSON = nextSelectedChannels ?? null;

    const transitioningOff = isSaved && previousEnabled && !nextEnabled;
    const transitioningOn = nextEnabled && (!isSaved || !previousEnabled);
    if (isAdminOptIn) {
        // R1 requirement #1: stamp WHO switched the surface on and WHEN for user-facing notice.
        pref.AdminOptedInByUserID = actingUser.ID;
        pref.AdminOptedInAt = optedInAt;
    } else if (isSelf && !isSystem && transitioningOn) {
        // Owner explicitly opting themselves back in clears sticky opt-out and any prior admin notice.
        pref.UserOptedOutAt = null;
        pref.AdminOptedInByUserID = null;
        pref.AdminOptedInAt = null;
    }

    let detailIdsToDelete: string[] = [];
    if (transitioningOff && params.DeleteHomeThreadNotes) {
        const rows = await LoadAllMatchingWorkActivities(
            provider,
            `OwnerUserID='${EscapeSQLString(targetUserId)}' AND WorkSurfaceTypeID='${EscapeSQLString(surfaceTypeId)}' AND ConversationDetailID IS NOT NULL`,
            systemUser,
            'WorkActivity ConversationDetailIDs for admin disconnect'
        );
        detailIdsToDelete = rows.map((r) => r.ConversationDetailID ?? '').filter(Boolean);
    }

    if (transitioningOff) {
        pref.SubscriptionID = null;
        pref.SyncCursor = null;
        pref.AdminOptedInByUserID = null;
        pref.AdminOptedInAt = null;
        if (isSelf && !isSystem) {
            pref.UserOptedOutAt = new Date();
        }
    }

    // R1 requirement #3 & B4: wrap preference save, audit log save, and any switch-off activity/
    // subscription purge inside a single entity transaction when supported so partial failures roll back.
    let auditLogId: string | undefined;
    let remainingActivities = 0;
    const executeSaveAndAudit = async (): Promise<{ ok: boolean; err?: string }> => {
        const saved = await pref.Save();
        if (!saved) {
            return {
                ok: false,
                err: pref.LatestResult?.CompleteMessage ?? 'Failed to save work surface preference.',
            };
        }
        if (isAdminOptIn) {
            const auditTypeId =
                provider.AuditLogTypes?.find(
                    (t) =>
                        t?.Name?.trim().toLowerCase() ===
                        WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_NAME.toLowerCase()
                )?.ID ?? WORK_SURFACE_ADMIN_OPT_IN_AUDIT_LOG_TYPE_ID;
            const auditLog = await provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', systemUser);
            if (typeof auditLog.NewRecord === 'function') {
                auditLog.NewRecord();
            }
            auditLog.UserID = actingUser.ID;
            auditLog.AuditLogTypeID = auditTypeId;
            auditLog.Status = 'Success';
            auditLog.EntityID = USER_WORK_SURFACE_PREFERENCE_ENTITY_ID;
            auditLog.RecordID = pref.ID;
            auditLog.Description = `Administrator opted user into work surface '${surfaceType.Name}'.`;
            auditLog.Details = JSON.stringify({
                action: 'WorkSurfaceAdminOptIn',
                adminUserId: actingUser.ID,
                targetUserId,
                workSurfaceTypeId: surfaceTypeId,
                preferenceId: pref.ID,
                optedInAt: optedInAt.toISOString(),
            });
            const auditSaved = await auditLog.Save();
            if (!auditSaved) {
                throw new Error(
                    `Failed to persist Work Surface Admin Opt-In audit log: ${
                        auditLog.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
            auditLogId = auditLog.ID;
        }
        if (transitioningOff) {
            const purged = await PurgeWorkSurfaceActivityAndSubscription(provider, {
                UserID: targetUserId,
                WorkSurfaceTypeID: surfaceTypeId,
                SubscriptionID: previousSubscriptionId,
                DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
            });
            remainingActivities = purged.RemainingActivities;
            if (params.DeleteHomeThreadNotes && detailIdsToDelete.length > 0) {
                await PurgeWorkSurfaceHomeThreadNotes(provider, {
                    UserID: targetUserId,
                    ConversationDetailIDs: detailIdsToDelete,
                    SystemUser: systemUser,
                });
            }
        }
        return { ok: true };
    };

    try {
        const outcome = await RunInEntityTransaction(
            provider as Parameters<typeof RunInEntityTransaction>[0],
            executeSaveAndAudit
        );
        if (!outcome.ok) {
            return { Success: false, ErrorMessage: outcome.err };
        }
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`AdminSetWorkSurfaceOptInForUser failed: ${msg}`);
        return {
            Success: false,
            ErrorMessage: 'Unable to update work surface preference.',
        };
    }

    return {
        Success: true,
        PreferenceID: pref.ID,
        Created: !isSaved,
        AuditLogID: auditLogId,
        RemainingActivities: remainingActivities,
    };
}

/**
 * Disconnects a single work surface preference for the acting user (or System),
 * purging `MJ: Work Activities` rows and push subscriptions while honoring Sponsor Ruling R4
 * (Home Thread notes are kept by default unless `DeleteHomeThreadNotes: true` is explicitly set).
 */
export async function DisconnectWorkSurfacePreferenceForUser(
    provider: IMetadataProvider,
    actingUser: UserInfo | null | undefined,
    params: {
        PreferenceID: string;
        DeleteHomeThreadNotes?: boolean;
    }
): Promise<{
    Success: boolean;
    DeletedActivities: number;
    RemainingActivities: number;
    SubscriptionRemoved: boolean;
    DeletedHomeThreadNotes: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}> {
    if (!actingUser?.ID?.trim()) {
        return {
            Success: false,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Authenticated user context is required.',
        };
    }
    const systemUser = await resolveSystemActorOrThrow(provider, 'disconnecting work surface preference');
    const pref = await provider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
        USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
        systemUser
    );
    if (!(await pref.Load(params.PreferenceID))) {
        return {
            Success: false,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Work surface preference not found or access denied.',
        };
    }
    const isSelfCaller = UUIDsEqual(pref.UserID, actingUser.ID);
    const isSystemCaller = isStrictSystemActor(actingUser);
    if (!isSystemCaller && !isSelfCaller) {
        return {
            Success: false,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Work surface preference not found or access denied.',
        };
    }

    const previousSubscriptionId = pref.SubscriptionID;
    try {
        return await RunInEntityTransaction(
            provider as Parameters<typeof RunInEntityTransaction>[0],
            async () => {
                const rv = RunView.FromMetadataProvider(provider);
                const activityFilter = `OwnerUserID='${EscapeSQLString(pref.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(pref.WorkSurfaceTypeID)}'`;
                const preCountRes = await rv.RunView(
                    {
                        EntityName: 'MJ: Work Activities',
                        ExtraFilter: activityFilter,
                        ResultType: 'count_only',
                    },
                    systemUser
                );
                if (!preCountRes.Success) {
                    throw new Error(
                        `Failed to count existing MJ: Work Activities before disconnect: ${preCountRes.ErrorMessage ?? 'unknown error'}`
                    );
                }
                const preExistingCount = preCountRes.TotalRowCount;

                const detailIdsToDelete = new Set<string>();
                if (params.DeleteHomeThreadNotes) {
                    const rows = await LoadAllMatchingWorkActivities(
                        provider,
                        `${activityFilter} AND ConversationDetailID IS NOT NULL`,
                        systemUser,
                        'WorkActivity ConversationDetailIDs for disconnect'
                    );
                    for (const row of rows) {
                        if (row.ConversationDetailID) {
                            detailIdsToDelete.add(row.ConversationDetailID);
                        }
                    }
                }

                pref.IsEnabled = false;
                pref.IncludeDirectMessages = false;
                pref.SubscriptionID = null;
                pref.SyncCursor = null;
                pref.AdminOptedInByUserID = null;
                pref.AdminOptedInAt = null;
                if (isSelfCaller && !isSystemCaller) {
                    pref.UserOptedOutAt = new Date();
                }

                // B4 / I1: persist disabled state and purge activities/subscriptions atomically inside one transaction.
                const saved = await pref.Save();
                if (!saved) {
                    return {
                        Success: false,
                        DeletedActivities: 0,
                        RemainingActivities: -1,
                        SubscriptionRemoved: false,
                        DeletedHomeThreadNotes: 0,
                        ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save disconnected preference.',
                    };
                }

                if (params.DeleteHomeThreadNotes) {
                    const remainingRows = await LoadAllMatchingWorkActivities(
                        provider,
                        `${activityFilter} AND ConversationDetailID IS NOT NULL`,
                        systemUser,
                        'Remaining WorkActivity ConversationDetailIDs for disconnect'
                    );
                    for (const row of remainingRows) {
                        if (row.ConversationDetailID) {
                            detailIdsToDelete.add(row.ConversationDetailID);
                        }
                    }
                }

                // Pass DeleteHomeThreadNotes: false here and purge the deduplicated set once below
                // so Home Thread notes are never double-deleted or double-counted.
                const purged = await PurgeWorkSurfaceActivityAndSubscription(provider, {
                    UserID: pref.UserID,
                    WorkSurfaceTypeID: pref.WorkSurfaceTypeID,
                    SubscriptionID: previousSubscriptionId,
                    DeleteHomeThreadNotes: false,
                });

                const deletedNotes =
                    params.DeleteHomeThreadNotes && detailIdsToDelete.size > 0
                        ? await PurgeWorkSurfaceHomeThreadNotes(provider, {
                              UserID: pref.UserID,
                              ConversationDetailIDs: Array.from(detailIdsToDelete),
                              SystemUser: systemUser,
                          })
                        : 0;

                const totalDeletedActivities = Math.max(
                    purged.DeletedActivities,
                    Math.max(0, preExistingCount - purged.RemainingActivities)
                );

                return {
                    Success: true,
                    DeletedActivities: totalDeletedActivities,
                    RemainingActivities: purged.RemainingActivities,
                    SubscriptionRemoved: purged.SubscriptionRemoved,
                    DeletedHomeThreadNotes: deletedNotes,
                };
            }
        );
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`DisconnectWorkSurfacePreferenceForUser failed: ${msg}`);
        return {
            Success: false,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Unable to disconnect work surface preference.',
        };
    }
}

/**
 * Disconnects a connected account for its owner (or System), deleting OAuth tokens and purging
 * all linked work surface activities/subscriptions atomically while honoring Sponsor Ruling R4
 * (`DeleteHomeThreadNotes` defaults to `false`).
 */
export async function DisconnectConnectedAccountForUser(
    provider: IMetadataProvider,
    actingUser: UserInfo | null | undefined,
    params: {
        ConnectedAccountID: string;
        DeleteHomeThreadNotes?: boolean;
    }
): Promise<{
    Success: boolean;
    DisabledPreferences: number;
    DeletedActivities: number;
    RemainingActivities: number;
    SubscriptionsRemoved: number;
    DeletedHomeThreadNotes: number;
    ErrorCode?: string;
    ErrorMessage?: string;
}> {
    if (!actingUser?.ID?.trim()) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Authenticated user context is required.',
        };
    }
    const systemUser = await resolveSystemActorOrThrow(provider, 'disconnecting connected account');
    const acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
        USER_CONNECTED_ACCOUNT_ENTITY_NAME,
        systemUser
    );
    if (!(await acct.Load(params.ConnectedAccountID))) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Connected account not found or access denied.',
        };
    }
    const isSystemCaller = isStrictSystemActor(actingUser);
    const isSelfCaller = UUIDsEqual(acct.UserID, actingUser.ID);
    if (!isSystemCaller && !isSelfCaller) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Connected account not found or access denied.',
        };
    }

    try {
        return await RunInEntityTransaction(
            provider as Parameters<typeof RunInEntityTransaction>[0],
            async () => {
                const rv = RunView.FromMetadataProvider(provider);
                // Pre-collect notes across BOTH UserConnectedAccountID and bound preferences' WorkSurfaceTypeIDs
                let preCollectedDetailIds: string[] = [];
                if (params.DeleteHomeThreadNotes) {
                    const boundPrefs = await rv.RunView<{ WorkSurfaceTypeID: string }>(
                        {
                            EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                            ExtraFilter: `UserID='${EscapeSQLString(acct.UserID)}' AND UserConnectedAccountID='${EscapeSQLString(acct.ID)}'`,
                            Fields: ['WorkSurfaceTypeID'],
                            ResultType: 'simple',
                        },
                        systemUser
                    );
                    const surfaceIds = boundPrefs.Success
                        ? Array.from(new Set(boundPrefs.Results.map((p) => p.WorkSurfaceTypeID).filter(Boolean)))
                        : [];
                    const filterParts = [`UserConnectedAccountID='${EscapeSQLString(acct.ID)}'`];
                    if (surfaceIds.length > 0) {
                        const inClause = surfaceIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                        filterParts.push(`WorkSurfaceTypeID IN (${inClause})`);
                    }
                    const rows = await LoadAllMatchingWorkActivities(
                        provider,
                        `OwnerUserID='${EscapeSQLString(acct.UserID)}' AND (${filterParts.join(' OR ')}) AND ConversationDetailID IS NOT NULL`,
                        systemUser,
                        'WorkActivity ConversationDetailIDs for account disconnect'
                    );
                    preCollectedDetailIds = rows.map((r) => r.ConversationDetailID ?? '').filter(Boolean);
                }

                // Purge work surfaces FIRST with explicit MarkUserOptedOut (false for System disconnects,
                // true for owner disconnects) before acct.Save() triggers the default entity cascade.
                await PurgeConnectedAccountTokens(provider, acct.ID);
                const purged = await PurgeWorkSurfacesForConnectedAccount(provider, acct.ID, acct.UserID, {
                    DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
                    MarkUserOptedOut: isSelfCaller && !isSystemCaller,
                });

                acct.Status = 'Disconnected';
                if (!acct.DisconnectedAt) {
                    acct.DisconnectedAt = new Date();
                }
                const saved = await acct.Save();
                if (!saved) {
                    throw new Error(
                        acct.LatestResult?.CompleteMessage ?? 'Failed to save disconnected account.'
                    );
                }

                let deletedNotes = purged.DeletedHomeThreadNotes;
                if (params.DeleteHomeThreadNotes && preCollectedDetailIds.length > 0) {
                    deletedNotes += await PurgeWorkSurfaceHomeThreadNotes(provider, {
                        UserID: acct.UserID,
                        ConversationDetailIDs: preCollectedDetailIds,
                        SystemUser: systemUser,
                    });
                }

                return {
                    Success: true,
                    DisabledPreferences: purged.DisabledPreferences,
                    DeletedActivities: purged.DeletedActivities,
                    RemainingActivities: purged.RemainingActivities,
                    SubscriptionsRemoved: purged.SubscriptionsRemoved,
                    DeletedHomeThreadNotes: deletedNotes,
                };
            }
        );
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        LogError(`DisconnectConnectedAccountForUser failed: ${msg}`);
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            RemainingActivities: -1,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Unable to disconnect connected account.',
        };
    }
}
