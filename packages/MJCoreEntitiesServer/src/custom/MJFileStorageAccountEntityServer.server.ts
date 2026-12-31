import { BaseEntity, EntitySaveOptions, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJFileStorageAccountEntity,
    MJFileStorageAccountPermissionEntity,
} from '@memberjunction/core-entities';
import { SaveWithCreatorAccessGrant } from './creatorAccessGrant';

/**
 * Server-side `MJ: File Storage Accounts` entity.
 * On initial create by a real non-system, non-anonymous user (including Owners), also writes a
 * `Type = 'User'` permission row granting the creator full access (`CanRead`, `CanWrite`) so the
 * creator retains access under default-deny. The account and the grant are saved together: if the
 * grant cannot be written, `Save()` returns false with the reason.
 */
@RegisterClass(BaseEntity, 'MJ: File Storage Accounts')
export class MJFileStorageAccountEntityServer extends MJFileStorageAccountEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        return SaveWithCreatorAccessGrant(
            this,
            'file storage account',
            () => super.Save(options),
            (provider, systemUser, creator) => this.buildCreatorGrant(provider, systemUser, creator),
        );
    }

    private async buildCreatorGrant(provider: IMetadataProvider, systemUser: UserInfo, creator: UserInfo): Promise<BaseEntity> {
        const perm = await provider.GetEntityObject<MJFileStorageAccountPermissionEntity>(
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
        return perm;
    }
}
