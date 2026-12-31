import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAISkillPermissionEntity } from '@memberjunction/core-entities';
import {
    CanManageOwnedParentPermissions,
    DeriveGranteeTypeForNewRow,
    IsPermissionParentReassigned,
    RefusePermissionMutation,
    RefusePermissionParentReassignment,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';

/**
 * Server-side `MJ: AI Skill Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`); a new row that
 *    names only a user or only a role gets that `Type` when the caller left it at its default.
 * 2. Write authorization: only Owners, System, or the parent skill's `CreatedByUserID` may
 *    create, update, or delete permission rows.
 * 3. A saved row cannot be moved to a different skill.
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
        if (IsPermissionParentReassigned(this, 'SkillID')) {
            return RefusePermissionParentReassignment(this, 'update');
        }
        DeriveGranteeTypeForNewRow(this);
        if (!(await this.callerManagesSkill())) {
            return RefusePermissionMutation(this, op);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsPermissionParentReassigned(this, 'SkillID')) {
            return RefusePermissionParentReassignment(this, 'delete');
        }
        if (!(await this.callerManagesSkill())) {
            return RefusePermissionMutation(this, 'delete');
        }
        return super.Delete(options);
    }

    private callerManagesSkill(): Promise<boolean> {
        return CanManageOwnedParentPermissions(this.ProviderToUse, 'MJ: AI Skills', this.SkillID, 'CreatedByUserID', this.ContextCurrentUser);
    }
}
