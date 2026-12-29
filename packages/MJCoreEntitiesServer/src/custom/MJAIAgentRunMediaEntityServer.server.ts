import { BaseEntity, EntitySaveOptions } from '@memberjunction/core';
import {
    CheckRestrictedFileIdReuseForEntityRecordLink,
    MJAIAgentRunMediaEntity,
    RecordRestrictedEntitlementDenial,
} from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';

/**
 * Server-side entity subclass for `MJ: AI Agent Run Medias`.
 *
 * Prevents non-system callers from binding a restricted rendition `FileID` (either a direct
 * `ArtifactRendition.FileID` or a restricted rendition sidecar file linked via
 * `MJ: File Entity Record Links`) to an agent run media row on create or update. Without this
 * guard, a caller who temporarily had read access to a restricted rendition could attach its
 * `FileID` to their own `MJ: AI Agent Run Medias` row and retain `MJ: Files` / `GET /media/:fileId`
 * visibility through the `UI: Accessible Files` RLS branch after their artifact share is revoked.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Run Medias')
export class MJAIAgentRunMediaEntityServer extends MJAIAgentRunMediaEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNewSave = !this.IsSaved;
        const action: 'create' | 'update' = isNewSave ? 'create' : 'update';
        const actor = this.ContextCurrentUser;
        const provider = ResolveMetadataProvider(this.ProviderToUse, actor);

        if (provider?.ProviderType === 'Database' && !IsServerSystemUser(actor)) {
            const rawFileId = typeof this.FileID === 'string' ? this.FileID.trim() : '';
            if (rawFileId.length > 0 && this.hasFileIdChanged(isNewSave, rawFileId)) {
                const reuseGuard = await CheckRestrictedFileIdReuseForEntityRecordLink(provider, {
                    FileID: rawFileId,
                    TargetEntityName: 'MJ: AI Agent Run Medias',
                    TargetRecordID: this.AgentRunID ?? this.ID ?? '',
                    Actor: actor,
                });
                if (!reuseGuard.Allowed) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJAIAgentRunMediaEntityServer',
                        actor,
                        reuseGuard.Reason ??
                            'Cannot bind a restricted rendition FileID to an AI agent run media record.',
                        action,
                    );
                }
            }
        }

        return super.Save(options);
    }

    private hasFileIdChanged(isNewSave: boolean, rawFileId: string): boolean {
        if (isNewSave) {
            return true;
        }
        const fileIdField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('FileID') : null;
        if (!fileIdField || fileIdField.OldValue === undefined) {
            return true;
        }
        const oldVal = fileIdField.OldValue;
        const oldStr = typeof oldVal === 'string' && oldVal.trim().length > 0 ? oldVal.trim() : null;
        if (oldStr === null) {
            return true;
        }
        return !(IsValidUUID(oldStr) && IsValidUUID(rawFileId) && UUIDsEqual(oldStr, rawFileId));
    }
}

export function LoadMJAIAgentRunMediaEntityServer(): void {
    // Module registration helper
}
