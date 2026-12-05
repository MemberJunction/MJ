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
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJCommunicationSubscriptionEntity,
    MJUserConnectedAccountEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';

/**
 * Sync, subscription, and spend-tracking fields on `MJ: User Work Surface Preferences` managed
 * exclusively by server-side work-surface workers (`System` authority).
 */
export const SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS: readonly string[] = Object.freeze([
    'DailySpendUSD',
    'DailySpendDate',
    'SyncCursor',
    'SubscriptionID',
    'LastSyncedAt',
    'LastError',
]);

export interface WorkSurfacePrefFieldState {
    readonly Name: string;
    readonly Dirty: boolean;
}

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
 * Pure validation helper enforcing Master Plan §8A rules on `MJ: User Work Surface Preferences`:
 * - Only the owning user (never another user and NEVER an administrator/Owner on someone else's
 *   behalf) may create, update, or enable a work-surface preference row.
 * - `UserID` and `WorkSurfaceTypeID` are immutable after create.
 * - Server-managed sync/spend/subscription fields cannot be forged by non-`System` callers.
 * - `DailyCostCapUSD` must be finite and non-negative.
 */
export function ValidateUserWorkSurfacePreferenceClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    workSurfaceTypeDirty: boolean;
    dailyCostCapUSD: number;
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
    if (!targetOwnerId || !UUIDsEqual(targetOwnerId, params.contextUserId)) {
        return 'Users can only manage their own work surface preferences; administrators cannot enable following for another user.';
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
    for (const field of params.serverManagedFieldStates) {
        if (field.Dirty) {
            return `Field '${field.Name}' on MJ: User Work Surface Preferences is server-managed and cannot be modified directly.`;
        }
    }
    return null;
}

/**
 * Deletes all `MJ: Work Activities` rows for `(userId, workSurfaceTypeId)` and deletes/deactivates
 * the linked `MJ: Communication Subscriptions` row (if any), verifying post-delete that zero
 * activity rows remain. Enforces the §8A "disconnect/switch-off removes rows and subscriptions" rule.
 */
export async function PurgeWorkSurfaceActivityAndSubscription(
    provider: IMetadataProvider,
    params: {
        UserID: string;
        WorkSurfaceTypeID: string;
        SubscriptionID?: string | null;
    }
): Promise<{ DeletedActivities: number; SubscriptionRemoved: boolean }> {
    const systemUser = await resolveSystemUserOrThrow(
        provider,
        `purging work surface state (${params.UserID}/${params.WorkSurfaceTypeID})`
    );
    const rv = RunView.FromMetadataProvider(provider);
    const activityFilter = `OwnerUserID='${EscapeSQLString(params.UserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(params.WorkSurfaceTypeID)}'`;

    const lookup = await rv.RunView<MJWorkActivityEntity>(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: activityFilter,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!lookup.Success) {
        throw new Error(
            `Failed to load WorkActivity rows for purge (${params.UserID}/${params.WorkSurfaceTypeID}): ${lookup.ErrorMessage}`
        );
    }

    let deletedActivities = 0;
    for (const row of lookup.Results) {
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
            `Post-purge WorkActivity verification failed (${params.UserID}/${params.WorkSurfaceTypeID}): remaining=${verify.TotalRowCount}`
        );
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

    return { DeletedActivities: deletedActivities, SubscriptionRemoved: subscriptionRemoved };
}

/**
 * Disconnect cascade called by `MJUserConnectedAccountEntityServer` whenever a connected account
 * transitions to `'Disconnected'` or is deleted:
 * 1. Deletes every `MJ: Work Activities` row tied to `connectedAccountId` (and verifies 0 remain).
 * 2. Disables every `MJ: User Work Surface Preferences` row tied to `connectedAccountId` (or
 *    matching `(UserID, ConnectedAccountProvider)`), deletes its linked `CommunicationSubscription`,
 *    clears `SyncCursor` and `UserConnectedAccountID`, and purges any remaining activities for those
 *    surfaces.
 */
export async function PurgeWorkSurfacesForConnectedAccount(
    provider: IMetadataProvider,
    connectedAccountId: string,
    ownerUserId?: string | null
): Promise<{ DisabledPreferences: number; DeletedActivities: number; SubscriptionsRemoved: number }> {
    const systemUser = await resolveSystemUserOrThrow(
        provider,
        `purging work surfaces for connected account ${connectedAccountId}`
    );
    const rv = RunView.FromMetadataProvider(provider);

    let disabledPreferences = 0;
    let deletedActivities = 0;
    let subscriptionsRemoved = 0;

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
        });
        deletedActivities += purged.DeletedActivities;
        if (purged.SubscriptionRemoved) {
            subscriptionsRemoved++;
        }

        pref.IsEnabled = false;
        pref.IncludeDirectMessages = false;
        pref.UserConnectedAccountID = null;
        pref.SubscriptionID = null;
        pref.SyncCursor = null;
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
    const directLookup = await rv.RunView<MJWorkActivityEntity>(
        {
            EntityName: WORK_ACTIVITY_ENTITY_NAME,
            ExtraFilter: directActivityFilter,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!directLookup.Success) {
        throw new Error(
            `Failed to load WorkActivity rows for connected account ${connectedAccountId}: ${directLookup.ErrorMessage}`
        );
    }
    for (const row of directLookup.Results) {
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
    };
}

/**
 * Registers the fail-closed `PreRunView` + single-record read guard on
 * `MJ: User Work Surface Preferences` enforcing `UserID = contextUser.ID` for every non-`System`
 * caller (zero admin/Owner bypass).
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
        if (isStrictSystemUser(contextUser)) {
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
            if (isStrictSystemUser(contextUser)) {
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
 * 1. Owner-only read/write/delete (no admin override; admins cannot enable following for others).
 * 2. Verifies org availability (`WorkSurfaceType.IsActive && WorkSurfaceType.IsEnabledForOrg`)
 *    and connected-account ownership before allowing `IsEnabled = true`.
 * 3. Automatically purges `MJ: Work Activities` rows and deletes linked push subscriptions
 *    whenever `IsEnabled` transitions to `false` or the preference row is deleted.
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
        if (isStrictSystemUser(actor)) {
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
        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const surfaceTypeField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('WorkSurfaceTypeID') : undefined;
        const enabledField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('IsEnabled') : undefined;
        const previousEnabled = Boolean(enabledField?.OldValue);

        const managedStates: WorkSurfacePrefFieldState[] = SERVER_MANAGED_WORK_SURFACE_PREF_FIELDS.map(
            (name) => ({
                Name: name,
                Dirty: Boolean(
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name)?.Dirty : false
                ),
            })
        );

        const refusal = ValidateUserWorkSurfacePreferenceClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            workSurfaceTypeDirty: Boolean(surfaceTypeField?.Dirty),
            dailyCostCapUSD: Number(this.DailyCostCapUSD),
            serverManagedFieldStates: managedStates,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        if (!isSystemUser) {
            // Verify org availability gate when enabling following
            if (this.IsEnabled) {
                const orgGateError = await this.validateOrgAvailabilityAndAccount(provider, user!);
                if (orgGateError) {
                    this.recordDenied(orgGateError, this.IsSaved ? 'update' : 'create');
                    return false;
                }
            } else if (this.UserConnectedAccountID) {
                const acctError = await this.validateConnectedAccountOwnership(provider, user!);
                if (acctError) {
                    this.recordDenied(acctError, this.IsSaved ? 'update' : 'create');
                    return false;
                }
            }
        }

        const transitioningOff =
            this.IsSaved && previousEnabled && !this.IsEnabled && Boolean(enabledField?.Dirty);
        if (transitioningOff) {
            try {
                await PurgeWorkSurfaceActivityAndSubscription(provider, {
                    UserID: this.UserID,
                    WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                    SubscriptionID: this.SubscriptionID,
                });
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(
                    `MJUserWorkSurfacePreferenceEntityServer failed closed purging work activity on switch-off (${this.ID}): ${msg}`
                );
                this.recordDenied('Unable to purge surface subscriptions and activity rows while disabling.', 'update');
                return false;
            }
            this.SubscriptionID = null;
            this.SyncCursor = null;
            this.IncludeDirectMessages = false;
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        if (!isStrictSystemUser(user)) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own work surface preferences.', 'delete');
                return false;
            }
        }

        if (this.IsSaved && this.ID) {
            try {
                await PurgeWorkSurfaceActivityAndSubscription(provider, {
                    UserID: this.UserID,
                    WorkSurfaceTypeID: this.WorkSurfaceTypeID,
                    SubscriptionID: this.SubscriptionID,
                });
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(
                    `MJUserWorkSurfacePreferenceEntityServer failed closed purging work activity on delete (${this.ID}): ${msg}`
                );
                this.recordDenied('Unable to purge surface subscriptions and activity rows before deletion.', 'delete');
                return false;
            }
        }

        return super.Delete(options);
    }

    private async validateOrgAvailabilityAndAccount(
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<string | null> {
        const systemUser = await resolveSystemUserOrThrow(provider, 'checking WorkSurfaceType availability');
        const surfaceType = await provider.GetEntityObject<MJWorkSurfaceTypeEntity>(
            WORK_SURFACE_TYPE_ENTITY_NAME,
            systemUser
        );
        if (!(await surfaceType.Load(this.WorkSurfaceTypeID)) || !surfaceType.IsActive) {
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
                user,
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
        user: UserInfo,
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
        if (!UUIDsEqual(acct.UserID, user.ID)) {
            return 'You can only bind your own connected account to a work surface.';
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
