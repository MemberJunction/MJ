import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAIAgentPermissionEntity } from '@memberjunction/core-entities';
import {
    CanManageOwnedParentPermissions,
    DeriveGranteeTypeForNewRow,
    IsPermissionParentReassigned,
    RefusePermissionMutation,
    RefusePermissionParentReassignment,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';

/**
 * Server-side `MJ: AI Agent Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`); a new row that
 *    names only a user or only a role gets that `Type` when the caller left it at its default.
 * 2. Write authorization: only Owners, System, or the parent agent's `OwnerUserID` may
 *    create, update, or delete permission rows.
 * 3. A saved row cannot be moved to a different agent.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Permissions')
export class MJAIAgentPermissionEntityServer extends MJAIAgentPermissionEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        ValidateThreeWayGrantee(this.Type, this.RoleID, this.UserID, result);
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const op = this.IsSaved ? 'update' : 'create';
        if (IsPermissionParentReassigned(this, 'AgentID')) {
            return RefusePermissionParentReassignment(this, 'update');
        }
        DeriveGranteeTypeForNewRow(this);
        if (!(await this.callerManagesAgent())) {
            return RefusePermissionMutation(this, op);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsPermissionParentReassigned(this, 'AgentID')) {
            return RefusePermissionParentReassignment(this, 'delete');
        }
        if (!(await this.callerManagesAgent())) {
            return RefusePermissionMutation(this, 'delete');
        }
        return super.Delete(options);
    }

    private callerManagesAgent(): Promise<boolean> {
        return CanManageOwnedParentPermissions(this.ProviderToUse, 'MJ: AI Agents', this.AgentID, 'OwnerUserID', this.ContextCurrentUser);
    }
}
