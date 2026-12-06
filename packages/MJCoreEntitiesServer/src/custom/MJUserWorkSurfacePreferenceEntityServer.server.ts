import {
    AttachServerSecurityPredicate,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    Metadata,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunInEntityTransaction,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJCommunicationSubscriptionEntity,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    ComputeRemovedChannelIds,
    HasAddedExclusions,
    LoadAllMatchingWorkActivities,
    PurgeActivitiesForDeselectedChannels,
    PurgeActivitiesMatchingExclusions,
    PurgeDirectMessageActivities,
    PurgeWorkSurfaceHomeThreadNotes,
    SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS,
    ValidateUserWorkSurfacePreferenceClientMutation,
    type WorkSurfacePrefFieldState,
} from './workSurfaceCleanup';

export {
    SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS,
    ValidateUserWorkSurfacePreferenceClientMutation,
    type WorkSurfacePrefFieldState,
};

const PREF_HOOK_REGISTERED_KEY = '__MJ_USER_WORK_SURFACE_PREF_READ_HOOK_REGISTERED__';

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isStrictSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

/**
 * Returns `true` for application Owner/administrator users who may opt users into Work Surfaces
 * during enterprise rollouts (Sponsor Ruling R1), while still subject to R3 (cannot enable DMs
 * for another user) and server-managed field protections.
 */
function isOrgAdminUser(user: UserInfo | null | undefined): boolean {
    return Boolean(
        user &&
            (user.Type ?? '').trim().toLowerCase() === 'owner' &&
            !isStrictSystemUser(user)
    );
}

function resolveRunViewEntityName(params: RunViewParams): string {
    if (typeof params.EntityName === 'string' && params.EntityName.trim().length > 0) {
        return params.EntityName.trim();
    }
    const viewEntity = params.ViewEntity as MJUserViewEntity | undefined;
    if (typeof viewEntity?.Entity === 'string' && viewEntity.Entity.trim().length > 0) {
        return viewEntity.Entity.trim();
    }
    return '';
}

function quoteColumn(
    provider: DatabaseProviderBase | IMetadataProvider | null | undefined,
    col: string
): string {
    if (provider && 'QuoteIdentifier' in provider && typeof provider.QuoteIdentifier === 'function') {
        return provider.QuoteIdentifier(col);
    }
    return `"${col}"`;
}

async function resolveSystemUserOrThrow(provider: IMetadataProvider, reason: string): Promise<UserInfo> {
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        null;
    if (!systemUser || !isStrictSystemUser(systemUser)) {
        throw new Error(`Unable to resolve System user context for ${reason}.`);
    }
    return systemUser;
}

/**
 * Deletes all `MJ: Work Activities` rows for `(userId, workSurfaceTypeId)` and deletes/deactivates
 * the linked `MJ: Communication Subscriptions` row (if any), verifying post-delete that zero
 * activity rows remain (F10).
 *
 * Honoring Sponsor Ruling R4, Home Thread notes (`MJ: Conversation Details`) are kept by default
 * unless `DeleteHomeThreadNotes: true` is explicitly passed.
 */
export async function PurgeWorkSurfaceActivityAndSubscription(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        WorkSurfaceTypeID: string;
        SubscriptionID?: string | null;
        DeleteHomeThreadNotes?: boolean;
    }
): Promise<{
    DeletedActivities: number;
    SubscriptionRemoved: boolean;
    DeletedHomeThreadNotes: number;
}> {
    const systemUser = await resolveSystemUserOrThrow(
        provider,
        `purging work surface state (${params.WorkSurfaceTypeID})`
    );
    const rv = RunView.FromMetadataProvider(provider);
    const activityFilter = `OwnerUserID='${EscapeSQLString(params.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(params.WorkSurfaceTypeID)}'`;

    const rows = await LoadAllMatchingWorkActivities(
        provider,
        activityFilter,
        systemUser,
        `WorkActivity rows for purge (${params.WorkSurfaceTypeID})`
    );

    const detailIdsToDelete: string[] = [];
    let deletedActivities = 0;
    for (const row of rows) {
        if (params.DeleteHomeThreadNotes && row.ConversationDetailID) {
            detailIdsToDelete.push(row.ConversationDetailID);
        }
        const deleted = await row.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete WorkActivity row ${row.ID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        deletedActivities++;
    }

    const verify = await rv.RunView(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: activityFilter,
            ResultType: 'count_only',
        },
        systemUser
    );
    if (!verify.Success || verify.TotalRowCount !== 0) {
        throw new Error(
            `Post-purge WorkActivity verification failed (${params.WorkSurfaceTypeID}): remaining=${verify.TotalRowCount}`
        );
    }

    let deletedHomeThreadNotes = 0;
    if (params.DeleteHomeThreadNotes && detailIdsToDelete.length > 0) {
        deletedHomeThreadNotes = await PurgeWorkSurfaceHomeThreadNotes(provider, {
            UserID: params.UserID,
            ConversationDetailIDs: detailIdsToDelete,
            SystemUser: systemUser,
        });
    }

    let subscriptionRemoved = false;
    const subId = params.SubscriptionID?.trim();
    if (subId) {
        const subEntity = await provider.GetEntityObject<MJCommunicationSubscriptionEntity>(
            'MJ: Communication Subscriptions',
            systemUser
        );
        if (await subEntity.Load(subId)) {
            const deletedSub = await subEntity.Delete();
            if (!deletedSub) {
                throw new Error(
                    `Failed to delete CommunicationSubscription ${subId} during work surface disconnect: ${
                        subEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
            subscriptionRemoved = true;
        }
    }

    return {
        DeletedActivities: deletedActivities,
        SubscriptionRemoved: subscriptionRemoved,
        DeletedHomeThreadNotes: deletedHomeThreadNotes,
    };
}

/**
 * Disconnect cascade called by `MJUserConnectedAccountEntityServer` whenever a connected account
 * transitions to `'Disconnected'` or is deleted:
 * 1. Deletes every `MJ: Work Activities` row tied to `connectedAccountId` (and verifies 0 remain).
 * 2. Disables every `MJ: User Work Surface Preferences` row tied to `connectedAccountId`, deletes
 *    its linked `CommunicationSubscription`, clears `SyncCursor` and `UserConnectedAccountID`, and
 *    purges any remaining activities for those surfaces.
 * 3. Keeps Home Thread notes by default (R4) unless `options.DeleteHomeThreadNotes === true`.
 */
export async function PurgeWorkSurfacesForConnectedAccount(
    provider: IMetadataProvider,
    connectedAccountId: string,
    ownerUserId?: string | null,
    options?: { DeleteHomeThreadNotes?: boolean; MarkUserOptedOut?: boolean }
): Promise<{
    DisabledPreferences: number;
    DeletedActivities: number;
    SubscriptionsRemoved: number;
    DeletedHomeThreadNotes: number;
}> {
    const systemUser = await resolveSystemUserOrThrow(
        provider,
        `purging work surfaces for connected account ${connectedAccountId}`
    );
    const rv = RunView.FromMetadataProvider(provider);
    const deleteNotes = Boolean(options?.DeleteHomeThreadNotes);

    let disabledPreferences = 0;
    let deletedActivities = 0;
    let subscriptionsRemoved = 0;
    let deletedHomeThreadNotes = 0;

    // 1. Disable preferences referencing this connected account & purge their surface rows + subscriptions
    const prefLookup = await rv.RunView<MJUserWorkSurfacePreferenceEntity>(
        {
            EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!prefLookup.Success) {
        throw new Error(
            `Failed to load UserWorkSurfacePreference rows for account ${connectedAccountId}: ${prefLookup.ErrorMessage}`
        );
    }

    for (const pref of prefLookup.Results) {
        const purged = await PurgeWorkSurfaceActivityAndSubscription(provider, {
            UserID: pref.UserID,
            WorkSurfaceTypeID: pref.WorkSurfaceTypeID,
            SubscriptionID: pref.SubscriptionID,
            DeleteHomeThreadNotes: deleteNotes,
        });
        deletedActivities += purged.DeletedActivities;
        deletedHomeThreadNotes += purged.DeletedHomeThreadNotes;
        if (purged.SubscriptionRemoved) {
            subscriptionsRemoved++;
        }

        pref.IsEnabled = false;
        pref.IncludeDirectMessages = false;
        pref.UserConnectedAccountID = null;
        pref.SubscriptionID = null;
        pref.SyncCursor = null;
        pref.AdminOptedInByUserID = null;
        pref.AdminOptedInAt = null;
        if (options?.MarkUserOptedOut !== false) {
            pref.UserOptedOutAt = new Date();
        }
        const saved = await pref.Save();
        if (!saved) {
            throw new Error(
                `Failed to disable UserWorkSurfacePreference ${pref.ID} during account disconnect: ${
                    pref.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        disabledPreferences++;
    }

    // 2. Delete any remaining WorkActivity rows still linked directly by UserConnectedAccountID
    const directActivityFilter = ownerUserId
        ? `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}' AND OwnerUserID='${EscapeSQLString(ownerUserId)}'`
        : `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`;
    const directRows = await LoadAllMatchingWorkActivities(
        provider,
        directActivityFilter,
        systemUser,
        `WorkActivity rows for connected account ${connectedAccountId}`
    );
    const directDetailIdsByUser = new Map<string, string[]>();
    for (const row of directRows) {
        if (deleteNotes && row.ConversationDetailID && row.OwnerUserID) {
            const bucket = directDetailIdsByUser.get(row.OwnerUserID) ?? [];
            bucket.push(row.ConversationDetailID);
            directDetailIdsByUser.set(row.OwnerUserID, bucket);
        }
        const deleted = await row.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete WorkActivity ${row.ID} for connected account ${connectedAccountId}: ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedActivities++;
    }

    if (deleteNotes) {
        for (const [uid, detailIds] of directDetailIdsByUser) {
            deletedHomeThreadNotes += await PurgeWorkSurfaceHomeThreadNotes(provider, {
                UserID: uid,
                ConversationDetailIDs: detailIds,
                SystemUser: systemUser,
            });
        }
    }

    const verify = await rv.RunView(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`,
            ResultType: 'count_only',
        },
        systemUser
    );
    if (!verify.Success || verify.TotalRowCount !== 0) {
        throw new Error(
            `Post-disconnect WorkActivity verification failed for connected account ${connectedAccountId}: remaining=${verify.TotalRowCount}`
        );
    }

    return {
        DisabledPreferences: disabledPreferences,
        DeletedActivities: deletedActivities,
        SubscriptionsRemoved: subscriptionsRemoved,
        DeletedHomeThreadNotes: deletedHomeThreadNotes,
    };
}

/**
 * Registers the fail-closed `PreRunView` + single-record read guard on
 * `MJ: User Work Surface Preferences` enforcing `UserID = contextUser.ID` for non-`System`,
 * non-`Owner` callers while allowing `System` and org administrators (`User.Type === 'Owner'`,
 * per Sponsor Ruling R1). Note: DB-level row filters (F7) still restrict `UI` role queries to
 * the owning user; enterprise admin provisioning uses `AdminSetWorkSurfaceOptInForUser`.
 */
export function RegisterUserWorkSurfacePreferenceReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[PREF_HOOK_REGISTERED_KEY]) {
        return;
    }
    store[PREF_HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (
            resolveRunViewEntityName(params).toLowerCase() !==
            USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME.toLowerCase()
        ) {
            return params;
        }
        if (isStrictSystemUser(contextUser) || isOrgAdminUser(contextUser)) {
            return params;
        }
        if (!contextUser?.ID) {
            return AttachServerSecurityPredicate(params, '1 = 0');
        }
        const provider =
            (contextUser.OwningProvider as DatabaseProviderBase | IMetadataProvider | undefined) ??
            (Metadata.Provider as DatabaseProviderBase | IMetadataProvider | undefined); // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        const col = quoteColumn(provider, 'UserID');
        return AttachServerSecurityPredicate(params, `${col} = '${EscapeSQLString(contextUser.ID)}'`);
    };

    RegisterDataHook('PreRunView', hook);
    RegisterEntitySingleRecordReadChecker(
        USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
        async (_provider, contextUser, _entityName, record) => {
            if (isStrictSystemUser(contextUser) || isOrgAdminUser(contextUser)) {
                return true;
            }
            if (!contextUser?.ID) {
                return false;
            }
            const rawUserId =
                record && typeof record === 'object' && 'UserID' in record
                    ? (record as { UserID?: string | null }).UserID
                    : null;
            return typeof rawUserId === 'string' && UUIDsEqual(rawUserId, contextUser.ID);
        }
    );
}

/**
 * Server-side entity subclass for `MJ: User Work Surface Preferences`:
 * 1. Owner-scoped read/write/delete, with controlled enterprise admin (`User.Type === 'Owner'`)
 *    opt-in per R1 (strictly preserving R3 for DMs and preventing admins from weakening owner
 *    exclusions or widening existing channel lists).
 * 2. Verifies org availability (`WorkSurfaceType.IsActive && WorkSurfaceType.IsEnabledForOrg`)
 *    and connected-account ownership before allowing `IsEnabled = true`.
 * 3. Persists narrowed scope first (inside a transaction when supported) and retroactively purges
 *    covered `MJ: Work Activities` rows and linked push subscriptions on switch-off, DM toggle-off,
 *    channel deselection, added exclusions, or deletion (F10 / R4).
 */
@RegisterClass(BaseEntity, USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME)
export class MJUserWorkSurfacePreferenceEntityServer extends MJUserWorkSurfacePreferenceEntity {
    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const actor = this.ContextCurrentUser;
        if (isStrictSystemUser(actor) || isOrgAdminUser(actor)) {
            return true;
        }
        if (!actor || !UUIDsEqual(this.UserID, actor.ID)) {
            this.NewRecord();
            return false;
        }
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        const user = this.ContextCurrentUser;
        const isSystemUser = isStrictSystemUser(user);
        const isAdminUser = isOrgAdminUser(user);
        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const surfaceTypeField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('WorkSurfaceTypeID') : undefined;
        const enabledField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('IsEnabled') : undefined;
        const includeDMsField =
            typeof this.GetFieldByName === 'function'
                ? this.GetFieldByName('IncludeDirectMessages')
                : undefined;
        const selectedChannelsField =
            typeof this.GetFieldByName === 'function'
                ? this.GetFieldByName('SelectedChannelsJSON')
                : undefined;
        const exclusionsField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ExclusionsJSON') : undefined;
        const previousEnabled = Boolean(enabledField?.OldValue);
        const previousIncludeDMs = Boolean(includeDMsField?.OldValue);
        const previousSelectedChannels =
            typeof selectedChannelsField?.OldValue === 'string' ? selectedChannelsField.OldValue : null;
        const previousExclusions =
            typeof exclusionsField?.OldValue === 'string' ? exclusionsField.OldValue : null;

        const managedStates: WorkSurfacePrefFieldState[] = SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map(
            (name) => ({
                Name: name,
                Dirty: Boolean(
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name)?.Dirty : false
                ),
            })
        );

        let surfaceType: MJWorkSurfaceTypeEntity | null = null;
        if (!isSystemUser && this.WorkSurfaceTypeID) {
            surfaceType = await this.loadWorkSurfaceType(provider);
        }

        const dailyCostCapField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('DailyCostCapUSD') : undefined;
        const previousDailyCostCap =
            dailyCostCapField?.OldValue !== undefined && dailyCostCapField?.OldValue !== null
                ? Number(dailyCostCapField.OldValue)
                : null;
        const previousSubscriptionId = this.SubscriptionID;

        const refusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            isAdminUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            workSurfaceTypeDirty: Boolean(surfaceTypeField?.Dirty),
            isEnabled: Boolean(this.IsEnabled),
            previousIsEnabled: previousEnabled,
            userOptedOutAt: this.UserOptedOutAt,
            dailyCostCapUSD: Number(this.DailyCostCapUSD),
            dailyCostCapDirty: Boolean(dailyCostCapField?.Dirty),
            previousDailyCostCapUSD: previousDailyCostCap,
            maxDailyCostCapUSD: surfaceType ? Number(surfaceType.DefaultDailyCostCapUSD) : null,
            includeDirectMessages: Boolean(this.IncludeDirectMessages),
            previousIncludeDirectMessages: previousIncludeDMs,
            selectedChannelsJSON: this.SelectedChannelsJSON,
            previousSelectedChannelsJSON: previousSelectedChannels,
            exclusionsJSON: this.ExclusionsJSON,
            previousExclusionsJSON: previousExclusions,
            serverManagedFieldStates: managedStates,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }
        // Defense-in-depth (R1): non-self admin opt-ins must flow through AdminSetWorkSurfaceOptInForUser
        // (which runs under System after validation) so WHO/WHEN notice and durable MJ: Audit Logs are guaranteed.
        if (
            !isSystemUser &&
            isAdminUser &&
            user?.ID &&
            !UUIDsEqual(this.UserID, user.ID) &&
            Boolean(this.IsEnabled)
        ) {
            this.recordDenied(
                'Administrators must enable another user\'s work surface through AdminSetWorkSurfaceOptInForUser so user notice and audit logging are recorded.',
                this.IsSaved ? 'update' : 'create'
            );
            return false;
        }

        if (!isSystemUser) {
            if (!surfaceType) {
                this.recordDenied('The selected work surface type does not exist.', this.IsSaved ? 'update' : 'create');
                return false;
            }
            // Verify org availability gate when enabling following
            if (this.IsEnabled) {
                const orgGateError = await this.validateOrgAvailabilityAndAccount(
                    provider,
                    surfaceType,
                    this.UserID
                );
                if (orgGateError) {
                    this.recordDenied(orgGateError, this.IsSaved ? 'update' : 'create');
                    return false;
                }
            } else if (this.UserConnectedAccountID) {
                const acctError = await this.validateConnectedAccountOwnership(provider, this.UserID);
                if (acctError) {
                    this.recordDenied(acctError, this.IsSaved ? 'update' : 'create');
                    return false;
                }
            }
        }

        const wasSaved = this.IsSaved;
        const transitioningOff =
            wasSaved && previousEnabled && !this.IsEnabled && Boolean(enabledField?.Dirty);
        const transitioningOn = Boolean(this.IsEnabled) && (!wasSaved || !previousEnabled);
        const isSelfCaller = !isSystemUser && Boolean(user?.ID && UUIDsEqual(this.UserID, user.ID));
        if (transitioningOff) {
            this.SubscriptionID = null;
            this.SyncCursor = null;
            this.IncludeDirectMessages = false;
            this.AdminOptedInByUserID = null;
            this.AdminOptedInAt = null;
            // R1 sticky opt-out: record when the owning user explicitly turns a surface off so an
            // administrator cannot re-enable it over their choice.
            if (isSelfCaller) {
                this.UserOptedOutAt = new Date();
            }
        } else if (isSelfCaller && transitioningOn) {
            // Owning user explicitly opted back in — clears sticky opt-out and any prior admin notice.
            this.UserOptedOutAt = null;
            this.AdminOptedInByUserID = null;
            this.AdminOptedInAt = null;
        }

        const includeDMsDirty = Boolean(includeDMsField?.Dirty);
        const selectedChannelsDirty = Boolean(selectedChannelsField?.Dirty);
        const exclusionsDirty = Boolean(exclusionsField?.Dirty);

        // I1: persist the narrowed preference FIRST, then purge covered rows inside a single
        // entity transaction when supported so failed saves never purge rows and both changes
        // commit atomically (live sync/attention re-checks observe the narrowed scope on commit).
        const runSaveAndPurge = async (): Promise<boolean> => {
            const saved = await super.Save(options);
            if (!saved) {
                return false;
            }
            if (transitioningOff) {
                try {
                    await PurgeWorkSurfaceActivityAndSubscription(provider, {
                        UserID: this.UserID,
                        WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                        SubscriptionID: previousSubscriptionId,
                    });
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    LogError(
                        `MJUserWorkSurfacePreferenceEntityServer failed closed purging work activity on switch-off (${this.ID}): ${msg}`
                    );
                    this.recordDenied('Unable to purge surface subscriptions and activity rows while disabling.', 'update');
                    throw error;
                }
            } else if (wasSaved) {
                const narrowingError = await this.purgeActivitiesForNarrowedScope(provider, {
                    previousIncludeDMs,
                    includeDMsDirty,
                    previousSelectedChannels,
                    selectedChannelsDirty,
                    previousExclusions,
                    exclusionsDirty,
                });
                if (narrowingError) {
                    this.recordDenied(narrowingError, 'update');
                    throw new Error(narrowingError);
                }
            }
            return true;
        };

        try {
            return await RunInEntityTransaction(
                provider as Parameters<typeof RunInEntityTransaction>[0],
                runSaveAndPurge
            );
        } catch {
            return false;
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        if (!isStrictSystemUser(user) && !isOrgAdminUser(user)) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own work surface preferences.', 'delete');
                return false;
            }
        }

        const wasSaved = this.IsSaved;
        const prefId = this.ID;
        const ownerUserId = this.UserID;
        const surfaceTypeId = this.WorkSurfaceTypeID;
        const previousSubId = this.SubscriptionID;

        try {
            return await RunInEntityTransaction(
                provider as Parameters<typeof RunInEntityTransaction>[0],
                async () => {
                    const deleted = await super.Delete(options);
                    if (!deleted) {
                        return false;
                    }
                    if (wasSaved && prefId) {
                        try {
                            await PurgeWorkSurfaceActivityAndSubscription(provider, {
                                UserID: ownerUserId,
                                WorkSurfaceTypeID: surfaceTypeId,
                                SubscriptionID: previousSubId,
                            });
                        } catch (error) {
                            const msg = error instanceof Error ? error.message : String(error);
                            LogError(
                                `MJUserWorkSurfacePreferenceEntityServer failed closed purging work activity on delete (${prefId}): ${msg}`
                            );
                            this.recordDenied('Unable to purge surface subscriptions and activity rows on deletion.', 'delete');
                            throw error;
                        }
                    }
                    return true;
                }
            );
        } catch {
            return false;
        }
    }

    private async loadWorkSurfaceType(
        provider: IMetadataProvider
    ): Promise<MJWorkSurfaceTypeEntity | null> {
        const systemUser = await resolveSystemUserOrThrow(provider, 'loading WorkSurfaceType metadata');
        const surfaceType = await provider.GetEntityObject<MJWorkSurfaceTypeEntity>(
            WORK_SURFACE_TYPE_ENTITY_NAME,
            systemUser
        );
        return (await surfaceType.Load(this.WorkSurfaceTypeID)) ? surfaceType : null;
    }

    private async purgeActivitiesForNarrowedScope(
        provider: IMetadataProvider,
        delta: {
            previousIncludeDMs: boolean;
            includeDMsDirty: boolean;
            previousSelectedChannels: string | null;
            selectedChannelsDirty: boolean;
            previousExclusions: string | null;
            exclusionsDirty: boolean;
        }
    ): Promise<string | null> {
        const turningOffDMs = delta.previousIncludeDMs && !this.IncludeDirectMessages && delta.includeDMsDirty;
        const removedChannels = delta.selectedChannelsDirty
            ? ComputeRemovedChannelIds(delta.previousSelectedChannels, this.SelectedChannelsJSON)
            : [];
        const addedExclusions =
            delta.exclusionsDirty && HasAddedExclusions(delta.previousExclusions, this.ExclusionsJSON);

        if (!turningOffDMs && removedChannels.length === 0 && !addedExclusions) {
            return null;
        }

        try {
            const systemUser = await resolveSystemUserOrThrow(
                provider,
                `purging narrowed work-surface scope (${this.ID})`
            );
            if (turningOffDMs) {
                await PurgeDirectMessageActivities(provider, {
                    UserID: this.UserID,
                    WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                    SystemUser: systemUser,
                });
            }
            if (removedChannels.length > 0) {
                await PurgeActivitiesForDeselectedChannels(provider, {
                    UserID: this.UserID,
                    WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                    RemovedChannelIds: removedChannels,
                    SystemUser: systemUser,
                });
            }
            if (addedExclusions) {
                await PurgeActivitiesMatchingExclusions(provider, {
                    UserID: this.UserID,
                    WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                    ExclusionsJSON: this.ExclusionsJSON,
                    SystemUser: systemUser,
                });
            }
            return null;
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(
                `MJUserWorkSurfacePreferenceEntityServer failed closed purging narrowed scope (${this.ID}): ${msg}`
            );
            return 'Unable to purge covered work activity rows after narrowing surface scope.';
        }
    }

    private async validateOrgAvailabilityAndAccount(
        provider: IMetadataProvider,
        surfaceType: MJWorkSurfaceTypeEntity,
        ownerUserId: string
    ): Promise<string | null> {
        if (!surfaceType.IsActive) {
            return 'The selected work surface type is not active.';
        }
        if (!surfaceType.IsEnabledForOrg) {
            return `Work surface '${surfaceType.Name}' is not enabled for this organization.`;
        }
        if (this.IncludeDirectMessages && !surfaceType.SupportsDirectMessages) {
            return `Work surface '${surfaceType.Name}' does not support direct messages.`;
        }
        if (surfaceType.ConnectedAccountProvider) {
            if (!this.UserConnectedAccountID) {
                return `A connected '${surfaceType.ConnectedAccountProvider}' account is required before enabling '${surfaceType.Name}'.`;
            }
            const acctError = await this.validateConnectedAccountOwnership(
                provider,
                ownerUserId,
                surfaceType.ConnectedAccountProvider
            );
            if (acctError) {
                return acctError;
            }
        }
        return null;
    }

    private async validateConnectedAccountOwnership(
        provider: IMetadataProvider,
        ownerUserId: string,
        expectedProvider?: string | null
    ): Promise<string | null> {
        if (!this.UserConnectedAccountID) {
            return null;
        }
        const systemUser = await resolveSystemUserOrThrow(provider, 'verifying connected account ownership');
        const acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
            USER_CONNECTED_ACCOUNT_ENTITY_NAME,
            systemUser
        );
        if (!(await acct.Load(this.UserConnectedAccountID))) {
            return 'The referenced connected account does not exist.';
        }
        if (!UUIDsEqual(acct.UserID, ownerUserId)) {
            return 'A work surface can only bind a connected account owned by the preference user.';
        }
        if (this.IsEnabled && acct.Status !== 'Connected') {
            return 'The linked connected account must be in Connected status before enabling this surface.';
        }
        if (expectedProvider && acct.Provider !== expectedProvider) {
            return `Connected account provider '${acct.Provider}' does not match required provider '${expectedProvider}'.`;
        }
        return null;
    }

    private recordDenied(message: string, type: 'create' | 'update' | 'delete'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
