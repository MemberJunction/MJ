import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJMCPServerConnectionPermissionEntity } from '@memberjunction/core-entities';
import {
    DeriveGranteeTypeForNewRow,
    IsPermissionParentReassigned,
    RefusePermissionParentReassignment,
    ValidateThreeWayGrantee,
} from './permissionEntityGuards';
import { AuthorizeGrantBasedPermissionWrite, GrantBasedPermissionConfig } from './grantBasedPermissionGuard';

/** The privilege flags an MCP server connection grant carries. */
export type MCPServerConnectionGrantFlag = 'CanExecute' | 'CanModify' | 'CanViewCredentials';

/** How MCP server connection grants are managed: holders of `CanModify` manage the connection's grants. */
export const MCP_SERVER_CONNECTION_GRANT_CONFIG: GrantBasedPermissionConfig<MCPServerConnectionGrantFlag> = {
    PermissionEntityName: 'MJ: MCP Server Connection Permissions',
    ParentIDColumn: 'MCPServerConnectionID',
    ManageFlag: 'CanModify',
    GrantFlags: ['CanExecute', 'CanModify', 'CanViewCredentials'],
};

/**
 * Server-side `MJ: MCP Server Connection Permissions` entity enforcing:
 * 1. 3-way grantee exclusivity matching `Type` (`'Everyone' | 'Role' | 'User'`); a new row that
 *    names only a user or only a role gets that `Type` when the caller left it at its default.
 * 2. Write authorization: only Owners, System, or a user holding `CanModify` on the connection may
 *    create, update, or delete permission rows — and such a user may only grant flags they hold,
 *    may not touch a row wider than their own access, and may not touch `Everyone` rows.
 * 3. A saved row cannot be moved to a different connection.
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
        if (IsPermissionParentReassigned(this, MCP_SERVER_CONNECTION_GRANT_CONFIG.ParentIDColumn)) {
            return RefusePermissionParentReassignment(this, 'update');
        }
        DeriveGranteeTypeForNewRow(this);
        const allowed = await AuthorizeGrantBasedPermissionWrite<MCPServerConnectionGrantFlag>(
            this,
            MCP_SERVER_CONNECTION_GRANT_CONFIG,
            this.MCPServerConnectionID,
            op,
        );
        return allowed ? super.Save(options) : false;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsPermissionParentReassigned(this, MCP_SERVER_CONNECTION_GRANT_CONFIG.ParentIDColumn)) {
            return RefusePermissionParentReassignment(this, 'delete');
        }
        const allowed = await AuthorizeGrantBasedPermissionWrite<MCPServerConnectionGrantFlag>(
            this,
            MCP_SERVER_CONNECTION_GRANT_CONFIG,
            this.MCPServerConnectionID,
            'delete',
        );
        return allowed ? super.Delete(options) : false;
    }
}
