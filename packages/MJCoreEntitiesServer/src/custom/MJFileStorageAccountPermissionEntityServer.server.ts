import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJFileStorageAccountPermissionEntity } from '@memberjunction/core-entities';
import {
    DeriveGranteeTypeForNewRow,
    IsPermissionParentReassigned,
    RefusePermissionParentReassignment,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';
import { AuthorizeGrantBasedPermissionWrite, GrantBasedPermissionConfig } from './grantBasedPermissionGuard';

/** The privilege flags a file storage account grant carries. */
export type FileStorageAccountGrantFlag = 'CanRead' | 'CanWrite';

/** How file storage account grants are managed: holders of `CanWrite` manage the account's grants. */
export const FILE_STORAGE_ACCOUNT_GRANT_CONFIG: GrantBasedPermissionConfig<FileStorageAccountGrantFlag> = {
    PermissionEntityName: 'MJ: File Storage Account Permissions',
    ParentIDColumn: 'FileStorageAccountID',
    ManageFlag: 'CanWrite',
    GrantFlags: ['CanRead', 'CanWrite'],
};

/**
 * Server-side `MJ: File Storage Account Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`); a new row that
 *    names only a user or only a role gets that `Type` when the caller left it at its default.
 * 2. Write authorization: only Owners, System, or a user holding `CanWrite` on the storage account
 *    may create, update, or delete permission rows — and such a user may only grant flags they
 *    hold, may not touch a row wider than their own access, and may not touch `Everyone` rows.
 * 3. A saved row cannot be moved to a different storage account.
 */
@RegisterClass(BaseEntity, 'MJ: File Storage Account Permissions')
export class MJFileStorageAccountPermissionEntityServer extends MJFileStorageAccountPermissionEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        ValidateThreeWayGrantee(this.Type, this.RoleID, this.UserID, result);
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const op = this.IsSaved ? 'update' : 'create';
        if (IsPermissionParentReassigned(this, FILE_STORAGE_ACCOUNT_GRANT_CONFIG.ParentIDColumn)) {
            return RefusePermissionParentReassignment(this, 'update');
        }
        DeriveGranteeTypeForNewRow(this);
        const allowed = await AuthorizeGrantBasedPermissionWrite<FileStorageAccountGrantFlag>(
            this,
            FILE_STORAGE_ACCOUNT_GRANT_CONFIG,
            this.FileStorageAccountID,
            op,
        );
        return allowed ? super.Save(options) : false;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsPermissionParentReassigned(this, FILE_STORAGE_ACCOUNT_GRANT_CONFIG.ParentIDColumn)) {
            return RefusePermissionParentReassignment(this, 'delete');
        }
        const allowed = await AuthorizeGrantBasedPermissionWrite<FileStorageAccountGrantFlag>(
            this,
            FILE_STORAGE_ACCOUNT_GRANT_CONFIG,
            this.FileStorageAccountID,
            'delete',
        );
        return allowed ? super.Delete(options) : false;
    }
}
