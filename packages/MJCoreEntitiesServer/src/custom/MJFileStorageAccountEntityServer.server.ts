import {
    BaseEntity,
    EntitySaveOptions,
    IsAnonymousPrincipal,
    LogError,
    WellKnownUserSource,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJFileStorageAccountEntity,
    MJFileStorageAccountPermissionEntity,
} from '@memberjunction/core-entities';
import { AsMetadataProvider } from './permissionEntityGuards';

/**
 * Server-side `MJ: File Storage Accounts` entity.
 * On initial create by a real non-system, non-anonymous user (including Owners), automatically
 * inserts a `Type = 'User'` permission row granting the creator full access (`CanRead`, `CanWrite`)
 * so the creator retains access under default-deny.
 */
@RegisterClass(BaseEntity, 'MJ: File Storage Accounts')
export class MJFileStorageAccountEntityServer extends MJFileStorageAccountEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isCreate = !this.IsSaved;
        const saved = await super.Save(options);
        if (!saved || !isCreate) {
            return saved;
        }

        const creator = this.ContextCurrentUser;
        if (!creator || WellKnownUserSource.Instance.IsSystemUser(creator) || IsAnonymousPrincipal(creator)) {
            return saved;
        }

        try {
            const md = AsMetadataProvider(this.ProviderToUse);
            if (!md) {
                LogError('MJFileStorageAccountEntityServer: metadata provider unavailable to create creator permission row');
                return saved;
            }
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
            if (!systemUser) {
                LogError('MJFileStorageAccountEntityServer: unable to resolve system user to create creator permission row');
                return saved;
            }
            const perm = await md.GetEntityObject<MJFileStorageAccountPermissionEntity>(
                'MJ: File Storage Account Permissions',
                systemUser,
            );
            perm.NewRecord();
            perm.FileStorageAccountID = this.ID;
            perm.Type = 'User';
            perm.UserID = creator.ID;
            perm.RoleID = null;
            perm.CanRead = true;
            perm.CanWrite = true;
            const permSaved = await perm.Save();
            if (!permSaved) {
                LogError(`MJFileStorageAccountEntityServer: failed saving creator permission row: ${perm.LatestResult?.CompleteMessage ?? 'unknown'}`);
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJFileStorageAccountEntityServer: error creating creator permission row: ${msg}`);
        }
        return saved;
    }
}
