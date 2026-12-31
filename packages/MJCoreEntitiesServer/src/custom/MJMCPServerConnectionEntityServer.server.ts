import { BaseEntity, EntitySaveOptions, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJMCPServerConnectionEntity,
    MJMCPServerConnectionPermissionEntity,
} from '@memberjunction/core-entities';
import { SaveWithCreatorAccessGrant } from './creatorAccessGrant';

/**
 * Server-side `MJ: MCP Server Connections` entity.
 * On initial create by a real non-system, non-anonymous user (including Owners), also writes a
 * `Type = 'User'` permission row granting the creator full access (`CanExecute`, `CanModify`,
 * `CanViewCredentials`) so the creator retains access under default-deny. The connection and the
 * grant are saved together: if the grant cannot be written, `Save()` returns false with the reason.
 */
@RegisterClass(BaseEntity, 'MJ: MCP Server Connections')
export class MJMCPServerConnectionEntityServer extends MJMCPServerConnectionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        return SaveWithCreatorAccessGrant(
            this,
            'MCP server connection',
            () => super.Save(options),
            (provider, systemUser, creator) => this.buildCreatorGrant(provider, systemUser, creator),
            () => this.captureRecordState(),
        );
    }

    /** Captures this record's in-memory state; the returned function puts it back after a rolled-back write. */
    private captureRecordState(): () => void {
        const snapshot = this.CaptureSaveRollbackSnapshot();
        return () => this.RestoreSaveRollbackSnapshot(snapshot);
    }

    private async buildCreatorGrant(provider: IMetadataProvider, systemUser: UserInfo, creator: UserInfo): Promise<BaseEntity> {
        const perm = await provider.GetEntityObject<MJMCPServerConnectionPermissionEntity>(
            'MJ: MCP Server Connection Permissions',
            systemUser,
        );
        perm.NewRecord();
        perm.MCPServerConnectionID = this.ID;
        perm.Type = 'User';
        perm.UserID = creator.ID;
        perm.RoleID = null;
        perm.CanExecute = true;
        perm.CanModify = true;
        perm.CanViewCredentials = true;
        return perm;
    }
}
