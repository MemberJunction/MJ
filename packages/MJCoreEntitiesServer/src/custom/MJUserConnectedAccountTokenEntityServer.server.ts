import {
    AttachServerSecurityPredicate,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntityPermissionType,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    PreRunViewHook,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserConnectedAccountTokenEntity,
    type MJUserViewEntity,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const TOKEN_HOOK_REGISTERED_KEY = '__MJ_USER_CONNECTED_ACCOUNT_TOKEN_READ_HOOK_REGISTERED__';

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

/**
 * Pure check determining whether a caller is permitted to read or mutate
 * `MJ: User Connected Account Tokens`. Only `System` is permitted — never `UI`,
 * `Developer`, `Integration`, or human `Owner`/admin users.
 */
export function IsConnectedAccountTokenAccessPermitted(user: UserInfo | null | undefined): boolean {
    return isStrictSystemUser(user);
}

/**
 * Registers a fail-closed `PreRunView` read-security hook for `MJ: User Connected Account Tokens`
 * attaching `1 = 0` for EVERY non-`System` caller (including `UI`, `Developer`, `Integration`,
 * and admin/Owner users), guaranteeing zero token exposure even before `Metadata_Sync` runs or
 * while Native DB RLS is switched off.
 */
export function RegisterUserConnectedAccountTokenReadSecurityHook(): void {
    const store = GetGlobalObjectStore();
    if (store[TOKEN_HOOK_REGISTERED_KEY]) {
        return;
    }
    store[TOKEN_HOOK_REGISTERED_KEY] = true;

    const hook: PreRunViewHook = (params, contextUser) => {
        if (resolveRunViewEntityName(params).toLowerCase() !== USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME.toLowerCase()) {
            return params;
        }
        if (isStrictSystemUser(contextUser)) {
            return params;
        }
        return AttachServerSecurityPredicate(params, '1 = 0');
    };

    RegisterDataHook('PreRunView', hook);
    RegisterEntitySingleRecordReadChecker(
        USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
        async (_provider, contextUser) => isStrictSystemUser(contextUser)
    );
}

/**
 * Server-side entity subclass for `MJ: User Connected Account Tokens`:
 * Enforces strict `System`-only access on `CheckPermissions`, `InnerLoad`, `Save`, and `Delete`.
 * Every non-`System` caller (including owners, developers, integrations, and admins) is denied
 * fail-closed, while server-side `System` OAuth code delegates cleanly to `BaseEntity` so
 * `EncryptionEngine` field encryption (`Base Encryption Key`) and DB CRUD execute transparently
 * even though public `AllowCreateAPI`/`AllowUpdateAPI`/`AllowDeleteAPI` remain disabled (`false`).
 */
@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME)
export class MJUserConnectedAccountTokenEntityServer extends MJUserConnectedAccountTokenEntity {
    public override CheckPermissions(_type: EntityPermissionType, throwError: boolean): boolean {
        if (isStrictSystemUser(this.ContextCurrentUser)) {
            return true;
        }
        if (throwError) {
            throw new Error(
                'MJ: User Connected Account Tokens is a server-only encrypted token vault accessible exclusively to System.'
            );
        }
        return false;
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: User Connected Account Tokens' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        CompositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        if (!isStrictSystemUser(this.ContextCurrentUser)) {
            this.NewRecord();
            return false;
        }
        return super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (!isStrictSystemUser(this.ContextCurrentUser)) {
            this.recordDenied(
                'MJ: User Connected Account Tokens is a server-only encrypted token vault accessible exclusively to System.',
                this.IsSaved ? 'update' : 'create'
            );
            return false;
        }
        if (provider?.ProviderType !== 'Database') {
            this.recordDenied(
                'MJ: User Connected Account Tokens can only be persisted through a server-side Database provider.',
                this.IsSaved ? 'update' : 'create'
            );
            return false;
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (!isStrictSystemUser(this.ContextCurrentUser)) {
            this.recordDenied(
                'MJ: User Connected Account Tokens is a server-only encrypted token vault accessible exclusively to System.',
                'delete'
            );
            return false;
        }
        if (provider?.ProviderType !== 'Database') {
            this.recordDenied(
                'MJ: User Connected Account Tokens can only be deleted through a server-side Database provider.',
                'delete'
            );
            return false;
        }
        return BaseEntity.prototype.Delete.call(this, options);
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
