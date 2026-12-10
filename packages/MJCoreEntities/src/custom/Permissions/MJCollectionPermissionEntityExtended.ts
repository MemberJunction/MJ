import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { MJCollectionPermissionEntity } from '../../generated/entity_subclasses';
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
            () => this.authorizeCollectionShareSave(isNewShare),
            isNewShare
                ? 'Only the collection owner or someone with Share permission on this collection can create a new share.'
                : 'Only the collection owner or someone with Share permission on this collection can update this share without escalating privileges.'
        );
        if (!allowed) return false;
        RecordAuthorizedShareValues(this, ['CollectionID', 'UserID', 'SharedByUserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']);

        const saved = await super.Save(options);
        if (saved) {
            await DispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, (provider, grantorId) => ({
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

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const collectionId = GetStoredShareFieldString(this, 'CollectionID') ?? this.CollectionID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        const allowed = await AssertCallerMayDeleteShare(
            this,
            () => this.authorizeCollectionShareDelete(collectionId, targetUserId),
            'Only the collection owner or someone with Share permission on this collection can revoke this share.'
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

    private async authorizeCollectionShareDelete(
        collectionId: string | null | undefined,
        targetUserId: string | null | undefined
    ): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;

        if (!IsValidUUID(collectionId)) {
            return FailShareSave(this, user, 'CollectionID must be a valid UUID.', 'delete');
        }

        // Allow grantees to delete their own share row ("Leave shared item")
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) {
            return true;
        }

        const rights = await this.callerCollectionRights(collectionId, user);
        return rights.CanShare;
    }

    /**
     * Authorization for creating or updating an `MJ: Collection Permissions` row.
     * Validates UUID shape, forbids re-parenting `CollectionID`, `UserID`, or `SharedByUserID`
     * on updates, enforces `SharedByUserID === caller` on creates, requires the caller to hold
     * Share on the collection, and caps the grant at the caller's own rights.
     */
    private async authorizeCollectionShareSave(isNewShare: boolean): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;

        const action: 'create' | 'update' = isNewShare ? 'create' : 'update';
        const changedImmutable = HasImmutableShareFieldChanged(this, ['CollectionID', 'UserID', 'SharedByUserID']);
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

        if (!IsValidUUID(this.CollectionID) || !IsValidUUID(this.UserID)) {
            return FailShareSave(this, user, 'CollectionID and UserID must be valid UUIDs.', action);
        }

        const rights = await this.callerCollectionRights(this.CollectionID, user);
        if (!rights.CanShare) {
            return false;
        }

        const withinGrantCeiling =
            (!this.CanRead || rights.CanRead) &&
            (!this.CanEdit || rights.CanEdit) &&
            (!this.CanDelete || rights.CanDelete) &&
            (!this.CanShare || rights.CanShare);
        if (!withinGrantCeiling) {
            return FailShareSave(this, user, 'Cannot grant collection permissions that exceed the caller’s own permissions.', action);
        }

        return true;
    }

    /**
     * The caller's own rights on a collection: everything for the owner, otherwise the
     * union of the caller's direct grant rows. Same owner-or-grant lookup this line has
     * always used for share authorization, widened to return all four flags so grants
     * can be capped at the caller's rights.
     */
    private async callerCollectionRights(collectionId: string, user: UserInfo): Promise<ShareRights> {
        const none: ShareRights = { CanRead: false, CanEdit: false, CanDelete: false, CanShare: false };
        const provider = AsShareMetadataProvider(this.ProviderToUse);
        if (!provider) return none;
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(provider);
        const [ownerResult, grantResult] = await rv.RunViews([
            {
                EntityName: 'MJ: Collections',
                ExtraFilter: `ID='${EscapeSQLString(collectionId)}'`,
                Fields: ['ID', 'OwnerID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: Collection Permissions',
                ExtraFilter: `CollectionID='${EscapeSQLString(collectionId)}' AND UserID='${EscapeSQLString(user.ID)}'`,
                Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
        ], user);
        const ownerId = ownerResult.Success
            ? (ownerResult.Results?.[0] as { OwnerID?: string | null } | undefined)?.OwnerID
            : undefined;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) {
            return { CanRead: true, CanEdit: true, CanDelete: true, CanShare: true };
        }
        if (!grantResult.Success) return none;
        return UnionShareRights(grantResult.Results as Partial<ShareRights>[] | undefined);
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJCollectionPermissionEntityExtended(): void {
    // intentionally empty
}
