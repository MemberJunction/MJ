import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { MJCollectionPermissionEntity } from '../../generated/entity_subclasses';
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
 * Extended Collection Permission entity — same dual-purpose pattern as
 * {@link MJDashboardPermissionEntityExtended}. See that class for rationale.
 *
 * Note: Collections have no entry in the `MJ: Resource Type` catalog, so
 * `ResourceTypeName` is omitted and the notification's `ResourceTypeID` is
 * left null. The bell icon still shows the title/message; click-through
 * deep-linking can be added later if a Collection ResourceType is seeded.
 */
@RegisterClass(BaseEntity, 'MJ: Collection Permissions')
export class MJCollectionPermissionEntityExtended extends MJCollectionPermissionEntity {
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
        RecordAuthorizedShareValues(this, ['CollectionID', 'UserID', 'SharedByUserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']);

        const saved = await super.Save(options);
        if (saved) {
            await dispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, (provider, grantorId) => ({
                Provider: provider,
                ContextUser: this.ContextCurrentUser,
                GrantorUserID: grantorId,
                GranteeUserID: this.UserID,
                ResourceTypeLabel: 'Collection',
                // No ResourceTypeName — Collections aren't in the Resource Type catalog
                ResourceName: this.Collection ?? null,
                ResourceRecordID: this.CollectionID,
                ActionsSummary: this.actionsSummary(),
                ExtraConfiguration: { PermissionID: this.ID },
            }));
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

    /** Grantees may remove their own share; otherwise the caller needs Share rights on the collection. */
    private async shareDeleteDenialReason(user: UserInfo): Promise<string | null> {
        const collectionId = GetStoredShareFieldString(this, 'CollectionID') ?? this.CollectionID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        if (!collectionId || !IsValidUUID(collectionId)) return 'CollectionID must be a valid UUID.';
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) return null;
        const rights = await this.callerCollectionRights(user, collectionId);
        if (rights?.CanShare) return null;
        return 'Only the collection owner or someone with Share permission on this collection can revoke this share.';
    }

    /**
     * Authorization for creating or updating a CollectionPermission row. Returns the
     * denial reason, or null to allow. The caller must be the collection owner or hold
     * a Share-capable grant, and may not grant more than they hold themselves.
     */
    private async shareSaveDenialReason(user: UserInfo, isNewShare: boolean): Promise<string | null> {
        const shapeError = CheckShareRowShape(this, user, isNewShare, 'CollectionID', this.CollectionID);
        if (shapeError) return shapeError;

        const rights = await this.callerCollectionRights(user, this.CollectionID);
        if (!rights?.CanShare) {
            return isNewShare
                ? 'Only the collection owner or someone with Share permission on this collection can create a new share.'
                : 'Only the collection owner or someone with Share permission on this collection can update this share.';
        }
        if (!IsWithinShareRights(this, rights)) {
            return 'Cannot grant collection permissions that exceed your own permissions on this collection.';
        }
        return null;
    }

    /**
     * The caller's own rights on this collection: full rights for the owner, else the
     * flags of their direct grant row, else null. IDs are UUID-checked by the caller.
     */
    private async callerCollectionRights(user: UserInfo, collectionId: string): Promise<ShareRights | null> {
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(this.ProviderToUse as unknown as IMetadataProvider);
        const [ownerResult, grantResult] = await rv.RunViews([
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: `ID='${collectionId}'`,
                Fields: ['ID', 'OwnerID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Collection Permissions',
                ExtraFilter: `CollectionID='${collectionId}' AND UserID='${user.ID}'`,
                Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
                MaxRows: 1,
                ResultType: 'simple',
            },
        ], user);
        const ownerId = ownerResult.Success
            ? (ownerResult.Results?.[0] as { OwnerID?: string | null } | undefined)?.OwnerID
            : undefined;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) return OWNER_SHARE_RIGHTS;
        const grant = grantResult.Success ? (grantResult.Results?.[0] as Partial<ShareRights> | undefined) : undefined;
        if (!grant) return null;
        return { CanRead: !!grant.CanRead, CanEdit: !!grant.CanEdit, CanDelete: !!grant.CanDelete, CanShare: !!grant.CanShare };
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJCollectionPermissionEntityExtended(): void {
    // intentionally empty
}
