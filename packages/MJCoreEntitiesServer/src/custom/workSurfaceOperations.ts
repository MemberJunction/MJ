import {
    type IMetadataProvider,
    RunInEntityTransaction,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    DEFAULT_SURFACE_DAILY_COST_CAP_USD,
    ERR_USER_OPTED_OUT_STICKY,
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
            ErrorMessage: 'Only organization administrators (Owner) may manage another user\'s work surface opt-in.',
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
            : undefined;
        return { Success: false, ErrorCode: errorCode, ErrorMessage: refusal };
    }

    const isSelf = UUIDsEqual(actingUser.ID, targetUserId);
    if (params.DeleteHomeThreadNotes && !isSelf && !isSystem) {
        return {
            Success: false,
            ErrorMessage: 'Only the owning user or System may delete Home Thread notes during disconnect.',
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

    // R1 requirement #3: every admin opt-in MUST write a durable MJ: Audit Logs record fail-closed.
    // Wrap preference save + audit log save in a single transaction when the provider supports it.
    let auditLogId: string | undefined;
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
        return {
            Success: false,
            ErrorMessage: error instanceof Error ? error.message : String(error),
        };
    }

    if (transitioningOff) {
        await PurgeWorkSurfaceActivityAndSubscription(provider, {
            UserID: targetUserId,
            WorkSurfaceTypeID: surfaceTypeId,
            SubscriptionID: previousSubscriptionId,
            DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
        });
        if (params.DeleteHomeThreadNotes && detailIdsToDelete.length > 0) {
            await PurgeWorkSurfaceHomeThreadNotes(provider, {
                UserID: targetUserId,
                ConversationDetailIDs: detailIdsToDelete,
                SystemUser: systemUser,
            });
        }
    }

    return {
        Success: true,
        PreferenceID: pref.ID,
        Created: !isSaved,
        AuditLogID: auditLogId,
    };
}

/**
 * Disconnects a single work surface preference for the acting user (or org admin / System),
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
    SubscriptionRemoved: boolean;
    DeletedHomeThreadNotes: number;
    ErrorMessage?: string;
}> {
    if (!actingUser?.ID?.trim()) {
        return {
            Success: false,
            DeletedActivities: 0,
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
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Work surface preference not found.',
        };
    }
    const isSelfCaller = UUIDsEqual(pref.UserID, actingUser.ID);
    const isSystemCaller = isStrictSystemActor(actingUser);
    const allowed = isSystemCaller || isOrgAdminActor(actingUser) || isSelfCaller;
    if (!allowed) {
        return {
            Success: false,
            DeletedActivities: 0,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'You can only disconnect your own work surface preferences.',
        };
    }
    if (params.DeleteHomeThreadNotes && !isSelfCaller && !isSystemCaller) {
        return {
            Success: false,
            DeletedActivities: 0,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Only the owning user or System may delete Home Thread notes during disconnect.',
        };
    }

    const previousSubscriptionId = pref.SubscriptionID;
    let preCollectedDetailIds: string[] = [];
    if (params.DeleteHomeThreadNotes) {
        const rows = await LoadAllMatchingWorkActivities(
            provider,
            `OwnerUserID='${EscapeSQLString(pref.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(pref.WorkSurfaceTypeID)}' AND ConversationDetailID IS NOT NULL`,
            systemUser,
            'WorkActivity ConversationDetailIDs for disconnect'
        );
        preCollectedDetailIds = rows.map((r) => r.ConversationDetailID ?? '').filter(Boolean);
    }

    pref.IsEnabled = false;
    pref.IncludeDirectMessages = false;
    pref.SubscriptionID = null;
    pref.SyncCursor = null;
    pref.AdminOptedInByUserID = null;
    pref.AdminOptedInAt = null;
    if (UUIDsEqual(pref.UserID, actingUser.ID)) {
        pref.UserOptedOutAt = new Date();
    }

    // Persist narrowed state first (I1), then ensure activities/subscriptions (and optional R4 notes) are purged.
    const saved = await pref.Save();
    if (!saved) {
        return {
            Success: false,
            DeletedActivities: 0,
            SubscriptionRemoved: false,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: pref.LatestResult?.CompleteMessage ?? 'Failed to save disconnected preference.',
        };
    }

    const purged = await PurgeWorkSurfaceActivityAndSubscription(provider, {
        UserID: pref.UserID,
        WorkSurfaceTypeID: pref.WorkSurfaceTypeID,
        SubscriptionID: previousSubscriptionId,
        DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
    });

    let deletedNotes = purged.DeletedHomeThreadNotes;
    if (params.DeleteHomeThreadNotes && preCollectedDetailIds.length > 0) {
        deletedNotes += await PurgeWorkSurfaceHomeThreadNotes(provider, {
            UserID: pref.UserID,
            ConversationDetailIDs: preCollectedDetailIds,
            SystemUser: systemUser,
        });
    }

    return {
        Success: true,
        DeletedActivities: purged.DeletedActivities,
        SubscriptionRemoved: purged.SubscriptionRemoved,
        DeletedHomeThreadNotes: deletedNotes,
    };
}

/**
 * Disconnects a connected account for its owner (or System), deleting OAuth tokens and purging
 * all linked work surface activities/subscriptions while honoring Sponsor Ruling R4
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
    SubscriptionsRemoved: number;
    DeletedHomeThreadNotes: number;
    ErrorMessage?: string;
}> {
    if (!actingUser?.ID?.trim()) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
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
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'Connected account not found.',
        };
    }
    if (!isStrictSystemActor(actingUser) && !UUIDsEqual(acct.UserID, actingUser.ID)) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: 'You can only disconnect your own connected accounts.',
        };
    }

    let preCollectedDetailIds: string[] = [];
    if (params.DeleteHomeThreadNotes) {
        const rows = await LoadAllMatchingWorkActivities(
            provider,
            `OwnerUserID='${EscapeSQLString(acct.UserID)}' AND UserConnectedAccountID='${EscapeSQLString(acct.ID)}' AND ConversationDetailID IS NOT NULL`,
            systemUser,
            'WorkActivity ConversationDetailIDs for account disconnect'
        );
        preCollectedDetailIds = rows.map((r) => r.ConversationDetailID ?? '').filter(Boolean);
    }

    acct.Status = 'Disconnected';
    if (!acct.DisconnectedAt) {
        acct.DisconnectedAt = new Date();
    }
    const saved = await acct.Save();
    if (!saved) {
        return {
            Success: false,
            DisabledPreferences: 0,
            DeletedActivities: 0,
            SubscriptionsRemoved: 0,
            DeletedHomeThreadNotes: 0,
            ErrorMessage: acct.LatestResult?.CompleteMessage ?? 'Failed to save disconnected account.',
        };
    }

    await PurgeConnectedAccountTokens(provider, acct.ID);
    const purged = await PurgeWorkSurfacesForConnectedAccount(provider, acct.ID, acct.UserID, {
        DeleteHomeThreadNotes: Boolean(params.DeleteHomeThreadNotes),
        MarkUserOptedOut: UUIDsEqual(acct.UserID, actingUser.ID),
    });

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
        SubscriptionsRemoved: purged.SubscriptionsRemoved,
        DeletedHomeThreadNotes: deletedNotes,
    };
}
