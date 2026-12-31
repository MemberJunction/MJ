import {
    BaseEntity,
    EntitySaveOptions,
    IsAnonymousPrincipal,
    LogError,
    WellKnownUserSource,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    MJMCPServerConnectionEntity,
    MJMCPServerConnectionPermissionEntity,
} from '@memberjunction/core-entities';
import { AsMetadataProvider } from './permissionEntityGuards';

/**
 * Server-side `MJ: MCP Server Connections` entity.
 * On initial create by a real non-system, non-anonymous user (including Owners), automatically
 * inserts a `Type = 'User'` permission row granting the creator full access (`CanExecute`,
 * `CanModify`, `CanViewCredentials`) so the creator retains access under default-deny.
 */
@RegisterClass(BaseEntity, 'MJ: MCP Server Connections')
export class MJMCPServerConnectionEntityServer extends MJMCPServerConnectionEntity {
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
                LogError('MJMCPServerConnectionEntityServer: metadata provider unavailable to create creator permission row');
                return saved;
            }
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
            if (!systemUser) {
                LogError('MJMCPServerConnectionEntityServer: unable to resolve system user to create creator permission row');
                return saved;
            }
            const perm = await md.GetEntityObject<MJMCPServerConnectionPermissionEntity>(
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
            const permSaved = await perm.Save();
            if (!permSaved) {
                LogError(`MJMCPServerConnectionEntityServer: failed saving creator permission row: ${perm.LatestResult?.CompleteMessage ?? 'unknown'}`);
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJMCPServerConnectionEntityServer: error creating creator permission row: ${msg}`);
        }
        return saved;
    }
}
