import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJFileStorageAccountEntity,
    MJFileStorageAccountPermissionEntity,
} from '@memberjunction/core-entities';
import { SaveWithCreatorAccessGrant } from './creatorAccessGrant';
import { DeleteWithPermissionRows } from './deleteWithPermissionRows';

/**
 * Server-side `MJ: File Storage Accounts` entity.
 * On initial create by a real non-system, non-anonymous user (including Owners), also writes a
 * `Type = 'User'` permission row granting the creator full access (`CanRead`, `CanWrite`) so the
 * creator retains access under default-deny. The account and the grant are saved together: if the
 * grant cannot be written, `Save()` returns false with the reason.
 *
 * Deleting an account also deletes its permission rows in the same transaction, so an account
 * that carries grants can still be deleted by anyone allowed to delete it.
 */
@RegisterClass(BaseEntity, 'MJ: File Storage Accounts')
export class MJFileStorageAccountEntityServer extends MJFileStorageAccountEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        return SaveWithCreatorAccessGrant(
            this,
            'file storage account',
            () => super.Save(options),
            (provider, systemUser, creator) => this.buildCreatorGrant(provider, systemUser, creator),
            () => this.captureRecordState(),
        );
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        return DeleteWithPermissionRows(
            this,
            this.ID,
            {
                PermissionEntityName: 'MJ: File Storage Account Permissions',
                ParentIDColumn: 'FileStorageAccountID',
                RecordLabel: 'file storage account',
            },
            () => super.Delete(options),
            () => this.captureRecordState(),
        );
    }

    /** Captures this record's in-memory state; the returned function puts it back after a rolled-back write. */
    private captureRecordState(): () => void {
        const snapshot = this.CaptureSaveRollbackSnapshot();
        return () => this.RestoreSaveRollbackSnapshot(snapshot);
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
