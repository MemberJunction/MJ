import { BaseEntity, EntitySaveOptions } from '@memberjunction/core';
import {
    CheckRestrictedFileIdReuseForEntityRecordLink,
    MJAIAgentRunMediaEntity,
    RecordRestrictedEntitlementDenial,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { IsServerSystemUser, ResolveMetadataProvider } from './ArtifactSecurityHookHelpers';
import { HasFileIdFieldChanged, VerifyCallerCanReadFile } from './fileAccessGuard';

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
            if (rawFileId.length > 0 && HasFileIdFieldChanged(this, 'FileID', isNewSave, rawFileId)) {
                const fileReadCheck = await VerifyCallerCanReadFile(provider, rawFileId, actor);
                if (!fileReadCheck.Allowed) {
                    return RecordRestrictedEntitlementDenial(
                        this,
                        'MJAIAgentRunMediaEntityServer',
                        actor,
                        fileReadCheck.Reason ??
                            'Permission denied: caller does not have read access to the referenced FileID.',
                        action,
                    );
                }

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
}

export function LoadMJAIAgentRunMediaEntityServer(): void {
    // Module registration helper
}
