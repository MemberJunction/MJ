import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJMCPServerConnectionPermissionEntity } from '@memberjunction/core-entities';
import {
    CanManageGrantBasedParentPermissions,
    RefusePermissionMutation,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';

/**
 * Server-side `MJ: MCP Server Connection Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`).
 * 2. Write authorization: only Owners, System, or a user holding `CanModify` on the
 *    connection may create, update, or delete permission rows.
 */
@RegisterClass(BaseEntity, 'MJ: MCP Server Connection Permissions')
export class MJMCPServerConnectionPermissionEntityServer extends MJMCPServerConnectionPermissionEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        ValidateThreeWayGrantee(this.Type, this.RoleID, this.UserID, result);
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const op = this.IsSaved ? 'update' : 'create';
        const allowed = await CanManageGrantBasedParentPermissions(
            this.ProviderToUse,
            'MJ: MCP Server Connection Permissions',
            'MCPServerConnectionID',
            this.MCPServerConnectionID,
            'CanModify',
            this.ContextCurrentUser,
        );
        if (!allowed) {
            return RefusePermissionMutation(this, op);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const allowed = await CanManageGrantBasedParentPermissions(
            this.ProviderToUse,
            'MJ: MCP Server Connection Permissions',
            'MCPServerConnectionID',
            this.MCPServerConnectionID,
            'CanModify',
            this.ContextCurrentUser,
        );
        if (!allowed) {
            return RefusePermissionMutation(this, 'delete');
        }
        return super.Delete(options);
    }
}
