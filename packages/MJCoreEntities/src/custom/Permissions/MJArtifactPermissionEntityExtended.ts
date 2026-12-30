import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { MJArtifactPermissionEntity } from '../../generated/entity_subclasses';
import {
    AsShareMetadataProvider,
    AssertCallerMayDeleteShare,
    AssertCallerMaySaveShare,
    BuildActionsSummary,
    CheckAuthorizedShareValues,
    CheckShareManagePermission,
    DispatchShareNotificationAfterSave,
    FailShareSave,
    GetStoredShareFieldString,
    HasImmutableShareFieldChanged,
    RecordAuthorizedShareValues,
    ShareRights,
    UnionShareRights,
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
            const storedGrantorId = GetStoredShareFieldString(this, 'SharedByUserID');
            if (user && CheckShareManagePermission(user, storedGrantorId)) return true;
            if (type === EntityPermissionType.Delete && user) {
                const storedTargetUserId = GetStoredShareFieldString(this, 'UserID');
                if (storedTargetUserId && IsValidUUID(storedTargetUserId) && UUIDsEqual(storedTargetUserId, user.ID)) {
                    return true;
                }
            }
        }
        return super.CheckPermissions(type, throwError);
    }

    override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isNewShare = !this.IsSaved;
        const allowed = await AssertCallerMaySaveShare(
            this,
            isNewShare,
            () => this.authorizeArtifactShareSave(isNewShare),
            isNewShare
                ? 'Only the artifact owner or someone with Share permission on this artifact can create a new share.'
                : 'Only the artifact owner or someone with Share permission on this artifact can update this share without escalating privileges.'
        );
        if (!allowed) return false;
        RecordAuthorizedShareValues(this, ['ArtifactID', 'UserID', 'SharedByUserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']);

        const saved = await super.Save(options);
        if (saved) {
            await DispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, async (provider, grantorId) => {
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

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const artifactId = GetStoredShareFieldString(this, 'ArtifactID') ?? this.ArtifactID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        const allowed = await AssertCallerMayDeleteShare(
            this,
            () => this.authorizeArtifactShareDelete(artifactId, targetUserId),
            'Only the artifact owner or someone with Share permission on this artifact can revoke this share.'
        );
        if (!allowed) return false;
        return super.Delete(options);
    }

    private actionsSummary(): string {
        return BuildActionsSummary({
            view: this.CanRead,
            edit: this.CanEdit,
            delete: this.CanDelete,
            share: this.CanShare,
        });
    }

    private async authorizeArtifactShareDelete(
        artifactId: string | null | undefined,
        targetUserId: string | null | undefined
    ): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;

        if (!IsValidUUID(artifactId)) {
            return FailShareSave(this, user, 'ArtifactID must be a valid UUID.', 'delete');
        }

        // Allow grantees to delete their own share row ("Leave shared item")
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) {
            return true;
        }

        const rights = await this.callerArtifactRights(artifactId, user);
        return rights.CanShare;
    }

    /**
     * Authorization for creating or updating an `MJ: Artifact Permissions` row.
     * Validates UUID shape, forbids re-parenting `ArtifactID`, `UserID`, or `SharedByUserID`
     * on updates, enforces `SharedByUserID === caller` on creates, requires the caller to hold
     * Share on the artifact, and caps the grant at the caller's own rights.
     */
    private async authorizeArtifactShareSave(isNewShare: boolean): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;

        const action: 'create' | 'update' = isNewShare ? 'create' : 'update';
        const changedImmutable = HasImmutableShareFieldChanged(this, ['ArtifactID', 'UserID', 'SharedByUserID']);
        if (changedImmutable) {
            return FailShareSave(this, user, `Cannot reassign ${changedImmutable} on an existing share.`, action);
        }

        if (isNewShare) {
            const rawGrantor = this.SharedByUserID?.trim() ?? '';
            if (!rawGrantor) {
                this.SharedByUserID = user.ID;
            } else if (!IsValidUUID(rawGrantor) || !UUIDsEqual(rawGrantor, user.ID)) {
                return FailShareSave(this, user, 'SharedByUserID must match the calling user when creating a share.', action);
            }
        }

        if (!IsValidUUID(this.ArtifactID) || !IsValidUUID(this.UserID)) {
            return FailShareSave(this, user, 'ArtifactID and UserID must be valid UUIDs.', action);
        }

        const rights = await this.callerArtifactRights(this.ArtifactID, user);
        if (!rights.CanShare) {
            return false;
        }

        const withinGrantCeiling =
            (!this.CanRead || rights.CanRead) &&
            (!this.CanEdit || rights.CanEdit) &&
            (!this.CanDelete || rights.CanDelete) &&
            (!this.CanShare || rights.CanShare);
        if (!withinGrantCeiling) {
            return FailShareSave(this, user, 'Cannot grant artifact permissions that exceed the caller’s own permissions.', action);
        }

        return true;
    }

    /**
     * The caller's own rights on an artifact: everything for the owner, otherwise the
     * union of the caller's direct grant rows. Same owner-or-grant lookup this line has
     * always used for share authorization, widened to return all four flags so grants
     * can be capped at the caller's rights.
     */
    private async callerArtifactRights(artifactId: string, user: UserInfo): Promise<ShareRights> {
        const none: ShareRights = { CanRead: false, CanEdit: false, CanDelete: false, CanShare: false };
        const provider = AsShareMetadataProvider(this.ProviderToUse);
        if (!provider) return none;
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(provider);
        const [ownerResult, grantResult] = await rv.RunViews([
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID='${EscapeSQLString(artifactId)}'`,
                Fields: ['ID', 'UserID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Artifact Permissions',
                ExtraFilter: `ArtifactID='${EscapeSQLString(artifactId)}' AND UserID='${EscapeSQLString(user.ID)}'`,
                Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        ], user);
        const ownerId = ownerResult.Success
            ? (ownerResult.Results?.[0] as { UserID?: string } | undefined)?.UserID
            : undefined;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) {
            return { CanRead: true, CanEdit: true, CanDelete: true, CanShare: true };
        }
        if (!grantResult.Success) return none;
        return UnionShareRights(grantResult.Results as Partial<ShareRights>[] | undefined);
    }

    private async fetchArtifactName(): Promise<string | null> {
        const provider = AsShareMetadataProvider(this.ProviderToUse);
        if (!provider || !IsValidUUID(this.ArtifactID)) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<{ ID: string; Name?: string | null }>({
            EntityName: 'MJ: Artifacts',
            ExtraFilter: `ID='${EscapeSQLString(this.ArtifactID)}'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, this.ContextCurrentUser);
        return result.Success ? result.Results?.[0]?.Name ?? null : null;
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJArtifactPermissionEntityExtended(): void {
    // intentionally empty
}
