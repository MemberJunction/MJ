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
    Metadata,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, GetGlobalObjectStore, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

const BINDING_HOOK_REGISTERED_KEY = '__MJ_USER_CONNECTED_ACCOUNT_BINDING_READ_HOOK_REGISTERED__';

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
 * Pure validation helper for `MJ: User Connected Account Bindings`:
 * - Enforces owner-only access (non-`System` callers can only bind their own connected accounts).
 * - Enforces `UserID === parentAccountUserId` (even when `System` writes, preventing denormalized owner drift).
 * - Enforces immutability of `UserID`, `UserConnectedAccountID`, `TargetEntityID`, and `TargetRecordID` on update.
 * - Validates `AllowedScopesJSON`, when present, is a JSON array of non-empty strings.
 */
export function ValidateUserConnectedAccountBindingMutation(params: {
    isSaved: boolean;
    isSystemUser: boolean;
    contextUserId: string | null | undefined;
    preSaveUserId: string | null | undefined;
    currentUserId: string | null | undefined;
    parentAccountUserId: string | null | undefined;
    accountIdDirty: boolean;
    targetEntityIdDirty: boolean;
    targetRecordIdDirty: boolean;
    allowedScopesJson: string | null | undefined;
}): string | null {
    if (!params.parentAccountUserId) {
        return 'The referenced connected account does not exist.';
    }
    const ownerId = params.currentUserId;
    if (!ownerId || !UUIDsEqual(ownerId, params.parentAccountUserId)) {
        return 'Binding UserID must match the owner UserID of the referenced connected account.';
    }
    if (params.allowedScopesJson && params.allowedScopesJson.trim().length > 0) {
        const parsed = SafeJSONParse<unknown>(params.allowedScopesJson);
        if (
            !Array.isArray(parsed) ||
            parsed.some((item) => typeof item !== 'string' || item.trim().length === 0)
        ) {
            return 'AllowedScopesJSON must be a JSON array of non-empty scope strings.';
        }
    }
    if (params.isSystemUser) {
        return null;
    }
    if (!params.contextUserId) {
        return 'Authenticated user context is required to manage connected account bindings.';
    }
    const effectiveOwner = params.isSaved ? (params.preSaveUserId ?? params.currentUserId) : params.currentUserId;
    if (!effectiveOwner || !UUIDsEqual(effectiveOwner, params.contextUserId)) {
        return 'You can only manage bindings for your own connected accounts.';
    }
    if (params.isSaved) {
        if (params.preSaveUserId && !UUIDsEqual(params.currentUserId, params.preSaveUserId)) {
            return 'UserID on a connected account binding is immutable.';
        }
        if (params.accountIdDirty) {
            return 'UserConnectedAccountID on a connected account binding is immutable.';
        }
        if (params.targetEntityIdDirty || params.targetRecordIdDirty) {
            return 'Binding target (TargetEntityID / TargetRecordID) is immutable; create a new binding instead.';
        }
    }
    return null;
}

/**
 * Registers the fail-closed `PreRunView` read-security hook and single-record checker for
 * `MJ: User Connected Account Bindings` so non-`System` callers can only ever read rows where
 * `UserID = contextUser.ID`.
 */
export function RegisterUserConnectedAccountBindingReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[BINDING_HOOK_REGISTERED_KEY]) {
        return;
    }
    store[BINDING_HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (
            resolveRunViewEntityName(params).toLowerCase() !==
            USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME.toLowerCase()
        ) {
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
        USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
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
 * Server-side entity subclass for `MJ: User Connected Account Bindings`:
 * 1. Enforces owner-only read, create, update, and delete access (no admin bypass; `System` only).
 * 2. Verifies `UserID === UserConnectedAccount.UserID` against the authoritative parent record.
 * 3. Guards immutable binding keys and validates `AllowedScopesJSON`.
 */
@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME)
export class MJUserConnectedAccountBindingEntityServer extends MJUserConnectedAccountBindingEntity {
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

        if (!this.IsSaved && !this.UserID && user?.ID) {
            this.UserID = user.ID;
        }
        // Normalize TargetRecordID for cross-dialect (SQL Server CI vs PostgreSQL CS) consistency.
        if (typeof this.TargetRecordID === 'string') {
            const trimmedTarget = this.TargetRecordID.trim();
            this.TargetRecordID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedTarget)
                ? trimmedTarget.toLowerCase()
                : trimmedTarget;
        }

        const parentAccountUserId = await this.loadParentAccountOwnerId(provider);
        const userIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : undefined;
        const accountIdField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserConnectedAccountID') : undefined;
        const targetEntityField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TargetEntityID') : undefined;
        const targetRecordField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('TargetRecordID') : undefined;

        const refusal = ValidateUserConnectedAccountBindingMutation({
            isSaved: this.IsSaved,
            isSystemUser,
            contextUserId: user?.ID,
            preSaveUserId: (userIdField?.OldValue as string | null | undefined) ?? this.UserID,
            currentUserId: this.UserID,
            parentAccountUserId,
            accountIdDirty: Boolean(accountIdField?.Dirty),
            targetEntityIdDirty: Boolean(targetEntityField?.Dirty),
            targetRecordIdDirty: Boolean(targetRecordField?.Dirty),
            allowedScopesJson: this.AllowedScopesJSON,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }

        const user = this.ContextCurrentUser;
        if (!isServerSystemUser(user)) {
            if (!user || !UUIDsEqual(this.UserID, user.ID)) {
                this.recordDenied('You can only delete your own connected account bindings.', 'delete');
                return false;
            }
        }

        return super.Delete(options);
    }

    private async loadParentAccountOwnerId(provider: IMetadataProvider): Promise<string | null> {
        if (!this.UserConnectedAccountID) {
            return null;
        }
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            null;
        if (!systemUser || !isServerSystemUser(systemUser)) {
            return null;
        }
        const acct = await provider.GetEntityObject<MJUserConnectedAccountEntity>(
            USER_CONNECTED_ACCOUNT_ENTITY_NAME,
            systemUser
        );
        const loaded = await acct.Load(this.UserConnectedAccountID);
        return loaded ? acct.UserID : null;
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
