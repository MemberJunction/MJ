import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAISkillPermissionEntity } from '@memberjunction/core-entities';
import {
    CanManageOwnedParentPermissions,
    RefusePermissionMutation,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';

/**
 * Server-side `MJ: AI Skill Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`).
 * 2. Write authorization: only Owners, System, or the parent skill's `CreatedByUserID` may
 *    create, update, or delete permission rows.
 */
@RegisterClass(BaseEntity, 'MJ: AI Skill Permissions')
export class MJAISkillPermissionEntityServer extends MJAISkillPermissionEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        ValidateThreeWayGrantee(this.Type, this.RoleID, this.UserID, result);
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const op = this.IsSaved ? 'update' : 'create';
        const allowed = await CanManageOwnedParentPermissions(
            this.ProviderToUse,
            'MJ: AI Skills',
            this.SkillID,
            'CreatedByUserID',
            this.ContextCurrentUser,
        );
        if (!allowed) {
            return RefusePermissionMutation(this, op);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const allowed = await CanManageOwnedParentPermissions(
            this.ProviderToUse,
            'MJ: AI Skills',
            this.SkillID,
            'CreatedByUserID',
            this.ContextCurrentUser,
        );
        if (!allowed) {
            return RefusePermissionMutation(this, 'delete');
        }
        return super.Delete(options);
    }
}
