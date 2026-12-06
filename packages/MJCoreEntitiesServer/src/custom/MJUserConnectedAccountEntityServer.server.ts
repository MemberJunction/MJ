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
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { PurgeWorkSurfacesForConnectedAccount } from './MJUserWorkSurfacePreferenceEntityServer.server';

/**
 * OAuth lifecycle and identity metadata fields on `MJ: User Connected Accounts` managed strictly
 * by server-side OAuth callbacks and token refresh workers (`System` context).
 */
export const SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS: readonly string[] = Object.freeze([
    'ExternalAccountID',
    'ExternalEmail',
    'DisplayName',
    'TenantID',
    'GrantedScopes',
    'ConnectedAt',
    'LastRefreshedAt',
    'ExpiresAt',
    'LastError',
    'DisconnectedAt',
]);

export interface ConnectedAccountFieldState {
    readonly Name: string;
    readonly Value: string | number | boolean | Date | null | undefined;
    readonly Dirty: boolean;
}

const HOOK_REGISTERED_KEY = '__MJ_USER_CONNECTED_ACCOUNT_READ_HOOK_REGISTERED__';

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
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

function quoteUserIdColumn(provider: DatabaseProviderBase | IMetadataProvider | null | undefined): string {
    if (provider && 'QuoteIdentifier' in provider && typeof provider.QuoteIdentifier === 'function') {
        return provider.QuoteIdentifier('UserID');
    }
    return '"UserID"';
}

/**
 * Pure validation helper enforcing client mutation rules on `MJ: User Connected Accounts`:
 * - `System` callers may perform any lifecycle mutation.
 * - Non-`System` callers cannot forge OAuth connections on create (OAuth callback runs as `System`).
 * - Non-`System` callers updating their own row may only update `Label` or transition `Status`
 *   to `'Disconnected'`, and may never reassign `UserID`, change `TypeID`, or forge any OAuth metadata field.
 */
export function ValidateUserConnectedAccountClientMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    typeIdDirty: boolean;
    status: MJUserConnectedAccountEntity['Status'];
    statusDirty: boolean;
    serverManagedFieldStates: ReadonlyArray<ConnectedAccountFieldState>;
}): string | null {
    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId) {
        return 'Authenticated user context is required to modify a connected account.';
    }
    if (!params.isSaved) {
        return 'Connected accounts can only be created through the server-side OAuth connection flow.';
    }
    const ownerId = params.preSaveUserId ?? params.currentUserId;
    if (!ownerId || !UUIDsEqual(ownerId, params.contextUserId)) {
        return 'You can only manage your own connected accounts.';
    }
    if (params.currentUserId && !UUIDsEqual(params.currentUserId, ownerId)) {
        return 'UserID on a connected account is immutable.';
    }
    if (params.typeIdDirty) {
        return 'TypeID on a connected account is immutable.';
    }
    for (const field of params.serverManagedFieldStates) {
        if (field.Dirty) {
            return `Field '${field.Name}' on MJ: User Connected Accounts is server-managed and cannot be modified directly.`;
        }
    }
    if (params.statusDirty && params.status !== 'Disconnected') {
        return `Status transition to '${params.status}' is server-managed; users may only disconnect an account.`;
    }
    return null;
}

async function resolveStrictSystemUser(provider: IMetadataProvider, contextLabel: string): Promise<UserInfo> {
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        null;
    if (!systemUser || !isServerSystemUser(systemUser)) {
        throw new Error(`Unable to resolve System user context to ${contextLabel}.`);
    }
    return systemUser;
}

/**
 * Unconditionally deletes all `MJ: User Connected Account Tokens` rows for a connected account
 * using strict `System` authority (never falling back to the calling user), and verifies
 * post-delete that zero token rows remain for the account.
 */
export async function PurgeConnectedAccountTokens(
    provider: IMetadataProvider,
    connectedAccountId: string
): Promise<number> {
    const systemUser = await resolveStrictSystemUser(
        provider,
        `purge connected account tokens for account ${connectedAccountId}`
    );

    const rv = RunView.FromMetadataProvider(provider);
    const filter = `UserConnectedAccountID='${EscapeSQLString(connectedAccountId)}'`;
    const lookup = await rv.RunView<MJUserConnectedAccountTokenEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: filter,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!lookup.Success) {
        throw new Error(
            `Failed to load connected account tokens for purge on account ${connectedAccountId}: ${lookup.ErrorMessage}`
        );
    }

    let deletedCount = 0;
    for (const tokenRow of lookup.Results) {
        const deleted = await tokenRow.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to delete token row ${tokenRow.ID} for connected account ${connectedAccountId}: ${
                    tokenRow.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        deletedCount++;
    }

    const verify = await rv.RunView(
        {
            EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
            ExtraFilter: filter,
            ResultType: 'count_only',
        },
        systemUser
    );
    if (!verify.Success || verify.TotalRowCount !== 0) {
        throw new Error(
            `Post-purge token verification failed for connected account ${connectedAccountId} (success=${verify.Success}, remaining=${verify.TotalRowCount}).`
        );
    }
    return deletedCount;
}

/**
 * Registers the fail-closed `PreRunView` read-security hook for `MJ: User Connected Accounts`
 * so non-`System` callers can only ever read rows where `UserID = contextUser.ID`, even when
 * Native DB RLS is off or before `Metadata_Sync` runs.
 */
export function RegisterUserConnectedAccountReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[HOOK_REGISTERED_KEY]) {
        return;
    }
    store[HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (resolveRunViewEntityName(params).toLowerCase() !== USER_CONNECTED_ACCOUNT_ENTITY_NAME.toLowerCase()) {
            return params;
        }
        if (isServerSystemUser(contextUser)) {
            return params;
        }
        if (!contextUser?.ID) {
            return AttachServerSecurityPredicate(params, '1 = 0');
        }
        const provider =
            (contextUser.OwningProvider as DatabaseProviderBase | IMetadataProvider | undefined) ??
            (Metadata.Provider as DatabaseProviderBase | IMetadataProvider | undefined); // global-provider-ok: fallback when UserInfo was constructed without an OwningProvider
        const col = quoteUserIdColumn(provider);
        return AttachServerSecurityPredicate(params, `${col} = '${EscapeSQLString(contextUser.ID)}'`);
    };

    RegisterDataHook('PreRunView', hook);
    RegisterEntitySingleRecordReadChecker(
        USER_CONNECTED_ACCOUNT_ENTITY_NAME,
        async (_provider, contextUser, _entityName, record) => {
            if (isServerSystemUser(contextUser)) {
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
 * Purges all `MJ: User Connected Account Bindings` rows for a disconnected or identity-changed
 * account under `System` authority so revoking/reconnecting never silently revives old grants.
 */
export async function PurgeBindingsForConnectedAccount(
    provider: IMetadataProvider,
    connectedAccountId: string
): Promise<number> {
    if (!connectedAccountId) {
        return 0;
    }
    const systemUser = await resolveStrictSystemUser(
        provider,
        `purge bindings for connected account ${connectedAccountId}`
    );
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserConnectedAccountBindingEntity>(
        {
            EntityName: USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
            ExtraFilter: `UserConnectedAccountID = '${EscapeSQLString(connectedAccountId)}'`,
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!res.Success) {
        throw new Error(`Failed to load bindings for connected account ${connectedAccountId}: ${res.ErrorMessage}`);
    }
    let purged = 0;
    for (const binding of res.Results) {
        const deleted = await binding.Delete();
        if (!deleted) {
            throw new Error(
                `Failed to purge binding ${binding.ID} for connected account ${connectedAccountId}: ${binding.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
        purged++;
    }
    return purged;
}

/**
 * Server-side entity subclass for `MJ: User Connected Accounts`:
 * 1. Enforces owner-only read and write access (no admin read/write bypass; `System` only).
 * 2. Prevents client forgery of server-managed OAuth fields and status transitions.
 * 3. Unconditionally deletes the child `MJ: User Connected Account Tokens` row whenever `Status`
 *    transitions to `'Disconnected'` or when the account is deleted.
 */
@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_ENTITY_NAME)
export class MJUserConnectedAccountEntityServer extends MJUserConnectedAccountEntity {
    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const actor = this.ContextCurrentUser;
        if (isServerSystemUser(actor)) {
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
        const isSystemUser = isServerSystemUser(user);
        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const typeIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TypeID') : undefined;
        const statusField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Status') : undefined;
        const previousStatus = statusField?.OldValue as MJUserConnectedAccountEntity['Status'] | undefined;
        const managedStates: ConnectedAccountFieldState[] = SERVER_MANAGED_CONNECTED_ACCOUNT_FIELDS.map(name => {
            const field = typeof this.GetFieldByName === 'function' ? this.GetFieldByName(name) : undefined;
            return {
                Name: name,
                Value: field?.Value as ConnectedAccountFieldState['Value'],
                Dirty: Boolean(field?.Dirty),
            };
        });

        const refusal = ValidateUserConnectedAccountClientMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            typeIdDirty: Boolean(typeIdField?.Dirty),
            status: this.Status,
            statusDirty: Boolean(statusField?.Dirty),
            serverManagedFieldStates: managedStates,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        const transitioningToPurgeState =
            this.IsSaved &&
            (this.Status === 'Disconnected' || this.Status === 'Revoked') &&
            Boolean(statusField?.Dirty) &&
            previousStatus !== this.Status;

        const extIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('ExternalAccountID') : undefined;
        const previousExtId = typeof extIdField?.OldValue === 'string' ? extIdField.OldValue.trim() : '';
        const currentExtId = typeof this.ExternalAccountID === 'string' ? this.ExternalAccountID.trim() : '';
        const externalIdentityChanged =
            this.IsSaved && Boolean(extIdField?.Dirty) && previousExtId.length > 0 && previousExtId !== currentExtId;

        if (transitioningToPurgeState) {
            try {
                await PurgeConnectedAccountTokens(provider, this.ID);
                await PurgeWorkSurfacesForConnectedAccount(provider, this.ID, this.UserID);
                await PurgeBindingsForConnectedAccount(provider, this.ID);
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging tokens/work surfaces/bindings on ${this.Status.toLowerCase()} for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge connected account tokens, bindings, and followed surface data during disconnect.', 'update');
                return false;
            }
            if (!this.DisconnectedAt) {
                this.DisconnectedAt = new Date();
            }
        } else if (externalIdentityChanged) {
            try {
                await PurgeBindingsForConnectedAccount(provider, this.ID);
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging stale bindings on identity change for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge stale account bindings during account identity change.', 'update');
                return false;
            }
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        const isSystemUser = isServerSystemUser(user);
        if (!isSystemUser) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own connected accounts.', 'delete');
                return false;
            }
        }

        if (this.IsSaved && this.ID) {
            try {
                await PurgeConnectedAccountTokens(provider, this.ID);
                await PurgeWorkSurfacesForConnectedAccount(provider, this.ID, this.UserID);
                await PurgeBindingsForConnectedAccount(provider, this.ID);
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(
                    `MJUserConnectedAccountEntityServer failed closed purging tokens/work surfaces on delete for account ${this.ID}: ${msg}`
                );
                this.recordDenied('Unable to purge connected account tokens and followed surface data before deletion.', 'delete');
                return false;
            }
        }

        return super.Delete(options);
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
