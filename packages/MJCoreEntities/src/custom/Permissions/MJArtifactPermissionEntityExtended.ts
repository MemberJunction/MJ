import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { MJArtifactPermissionEntity } from '../../generated/entity_subclasses';
import {
    AssertCallerMayDeleteShare,
    AssertCallerMaySaveShare,
    buildActionsSummary,
    checkShareManagePermission,
    CheckShareRowShape,
    dispatchShareNotificationAfterSave,
    GetStoredShareFieldString,
    IsWithinShareRights,
    OWNER_SHARE_RIGHTS,
    ShareRights,
    CheckAuthorizedShareValues,
    RecordAuthorizedShareValues,
} from './BaseShareEntityExtended';

/**
 * Extended Artifact Permission entity — same dual-purpose pattern as
 * {@link MJDashboardPermissionEntityExtended}. See that class for rationale.
 */
@RegisterClass(BaseEntity, 'MJ: Artifact Permissions')
export class MJArtifactPermissionEntityExtended extends MJArtifactPermissionEntity {
    /** Re-check share fields after transaction-variable substitution (see CheckAuthorizedShareValues). */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        CheckAuthorizedShareValues(this, result);
        return result;
    }

    override CheckPermissions(type: EntityPermissionType, throwError: boolean): boolean {
        if (type === EntityPermissionType.Update || type === EntityPermissionType.Delete) {
            const user = this.ActiveUser;
            // Use the stored grantor: the current value is whatever the caller just set.
            const storedGrantorId = GetStoredShareFieldString(this, 'SharedByUserID');
            if (user && checkShareManagePermission(user, storedGrantorId)) return true;
            if (type === EntityPermissionType.Delete && user) {
                // A grantee may delete (leave) their own share, keyed on the stored UserID.
                const storedTargetUserId = GetStoredShareFieldString(this, 'UserID');
                if (storedTargetUserId && IsValidUUID(storedTargetUserId) && UUIDsEqual(storedTargetUserId, user.ID)) return true;
            }
        }
        return super.CheckPermissions(type, throwError);
    }

    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNewShare = !this.IsSaved;
        const allowed = await AssertCallerMaySaveShare(this, isNewShare, (user) => this.shareSaveDenialReason(user, isNewShare));
        if (!allowed) return false;
        RecordAuthorizedShareValues(this, ['ArtifactID', 'UserID', 'SharedByUserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']);

        const saved = await super.Save(options);
        if (saved) {
            await dispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, async (provider, grantorId) => {
                // The Artifact view doesn't denormalize Name onto the permission row — look it up.
                const artifactName = await this.fetchArtifactName();
                return {
                    Provider: provider,
                    ContextUser: this.ContextCurrentUser,
                    GrantorUserID: grantorId,
                    GranteeUserID: this.UserID,
                    ResourceTypeLabel: 'Artifact',
                    ResourceTypeName: 'Artifacts',
                    ResourceName: artifactName,
                    ResourceRecordID: this.ArtifactID,
                    ActionsSummary: this.actionsSummary(),
                    ExtraConfiguration: { PermissionID: this.ID },
                };
            });
        }
        return saved;
    }

    private actionsSummary(): string {
        return buildActionsSummary({
            view: this.CanRead,
            edit: this.CanEdit,
            delete: this.CanDelete,
            share: this.CanShare,
        });
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const allowed = await AssertCallerMayDeleteShare(this, (user) => this.shareDeleteDenialReason(user));
        if (!allowed) return false;
        return super.Delete(options);
    }

    /** Grantees may remove their own share; otherwise the caller needs Share rights on the artifact. */
    private async shareDeleteDenialReason(user: UserInfo): Promise<string | null> {
        const artifactId = GetStoredShareFieldString(this, 'ArtifactID') ?? this.ArtifactID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        if (!artifactId || !IsValidUUID(artifactId)) return 'ArtifactID must be a valid UUID.';
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) return null;
        const rights = await this.callerArtifactRights(user, artifactId);
        if (rights?.CanShare) return null;
        return 'Only the artifact owner or someone with Share permission on this artifact can revoke this share.';
    }

    /**
     * Authorization for creating or updating an ArtifactPermission row. Returns the
     * denial reason, or null to allow. The caller must be the artifact owner or hold
     * a Share-capable grant, and may not grant more than they hold themselves.
     */
    private async shareSaveDenialReason(user: UserInfo, isNewShare: boolean): Promise<string | null> {
        const shapeError = CheckShareRowShape(this, user, isNewShare, 'ArtifactID', this.ArtifactID);
        if (shapeError) return shapeError;

        const rights = await this.callerArtifactRights(user, this.ArtifactID);
        if (!rights?.CanShare) {
            return isNewShare
                ? 'Only the artifact owner or someone with Share permission on this artifact can create a new share.'
                : 'Only the artifact owner or someone with Share permission on this artifact can update this share.';
        }
        if (!IsWithinShareRights(this, rights)) {
            return 'Cannot grant artifact permissions that exceed your own permissions on this artifact.';
        }
        return null;
    }

    /**
     * The caller's own rights on this artifact: full rights for the owner, else the
     * flags of their direct grant row, else null. IDs are UUID-checked by the caller.
     */
    private async callerArtifactRights(user: UserInfo, artifactId: string): Promise<ShareRights | null> {
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(this.ProviderToUse as unknown as IMetadataProvider);
        // One round-trip: fetch the artifact's owner AND the caller's grant row on this artifact.
        const [ownerResult, grantResult] = await rv.RunViews([
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID='${artifactId}'`,
                Fields: ['ID', 'UserID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Artifact Permissions',
                ExtraFilter: `ArtifactID='${artifactId}' AND UserID='${user.ID}'`,
                Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
                MaxRows: 1,
                ResultType: 'simple',
            },
        ], user);
        const ownerId = ownerResult.Success
            ? (ownerResult.Results?.[0] as { UserID?: string } | undefined)?.UserID
            : undefined;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) return OWNER_SHARE_RIGHTS;
        const grant = grantResult.Success ? (grantResult.Results?.[0] as Partial<ShareRights> | undefined) : undefined;
        if (!grant) return null;
        return { CanRead: !!grant.CanRead, CanEdit: !!grant.CanEdit, CanDelete: !!grant.CanDelete, CanShare: !!grant.CanShare };
    }

    private async fetchArtifactName(): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse as unknown as IMetadataProvider);
        const result = await rv.RunView<{ ID: string; Name?: string | null }>({
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `ID='${this.ArtifactID}'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            ResultType: 'simple',
        }, this.ContextCurrentUser);
        return result.Success ? result.Results?.[0]?.Name ?? null : null;
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJArtifactPermissionEntityExtended(): void {
    // intentionally empty
}
