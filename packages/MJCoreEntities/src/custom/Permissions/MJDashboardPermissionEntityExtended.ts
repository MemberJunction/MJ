import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { DashboardEngine } from '../../engines/dashboards';
import { MJDashboardPermissionEntity } from '../../generated/entity_subclasses';
import {
    ALL_SHARE_RIGHTS,
    AssertCallerMayDeleteShare,
    AssertCallerMaySaveShare,
    buildActionsSummary,
    checkShareManagePermission,
    dispatchShareNotificationAfterSave,
    FailShareSave,
    GetStoredShareFieldString,
    HasImmutableShareFieldChanged,
    NO_SHARE_RIGHTS,
    ShareRights,
    ShareRightsWithinCeiling,
    UnionShareRights,
    CheckAuthorizedShareValues,
    RecordAuthorizedShareValues,
} from './BaseShareEntityExtended';

/**
 * Extended Dashboard Permission entity. Adds two behaviors on top of the
 * generated base:
 *
 *  1. **CheckPermissions override** — grantor and dashboard owner can always
 *     Update/Delete their own grant. Without this, UI/Developer users can't
 *     revoke their own shares because neither role has `CanDelete` on
 *     `MJ: Dashboard Permissions`. The owner fallback also covers the
 *     `SharedByUserID IS NULL` legacy case.
 *
 *  2. **Save override** — notifies the grantee via the shared `CreateShareNotification`
 *     pipeline so `NotificationEngine` honors their in-app / email / SMS
 *     preferences uniformly.
 */
@RegisterClass(BaseEntity, 'MJ: Dashboard Permissions')
export class MJDashboardPermissionEntityExtended extends MJDashboardPermissionEntity {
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
            // Decide from the stored grantor: the current value is caller-editable until the save runs.
            const storedGrantorId = GetStoredShareFieldString(this, 'SharedByUserID');
            if (user && checkShareManagePermission(user, storedGrantorId, (userId) => this.isDashboardOwner(userId))) {
                return true;
            }
            // A grantee may leave (delete) their own share, keyed on the stored UserID.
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
            () => this.authorizeDashboardShareSave(isNewShare),
            isNewShare
                ? 'Only the dashboard owner or someone with Share permission on this dashboard can create a new share.'
                : 'Only the dashboard owner or someone with Share permission on this dashboard can update this share without escalating privileges.'
        );
        if (!allowed) return false;
        RecordAuthorizedShareValues(this, ['DashboardID', 'UserID', 'SharedByUserID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare']);

        const saved = await super.Save(options);
        if (saved) {
            await dispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, (provider, grantorId) => ({
                Provider: provider,
                ContextUser: this.ContextCurrentUser,
                GrantorUserID: grantorId,
                GranteeUserID: this.UserID,
                ResourceTypeLabel: 'Dashboard',
                ResourceTypeName: 'Dashboards',
                ResourceName: this.Dashboard ?? null,
                ResourceRecordID: this.DashboardID,
                ActionsSummary: this.actionsSummary(),
                ExtraConfiguration: { PermissionID: this.ID },
            }));
        }
        return saved;
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const dashboardId = GetStoredShareFieldString(this, 'DashboardID') ?? this.DashboardID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        const allowed = await AssertCallerMayDeleteShare(
            this,
            () => this.authorizeDashboardShareDelete(dashboardId, targetUserId),
            'Only the dashboard owner or someone with Share permission on this dashboard can revoke this share.'
        );
        if (!allowed) return false;
        return super.Delete(options);
    }

    private isDashboardOwner(userId: string): boolean {
        const dashboardId = GetStoredShareFieldString(this, 'DashboardID') ?? this.DashboardID;
        const dashboard = DashboardEngine.Instance.Dashboards.find((d) => UUIDsEqual(d.ID, dashboardId));
        return !!dashboard?.UserID && UUIDsEqual(dashboard.UserID, userId);
    }

    /**
     * Authorization for creating or updating an `MJ: Dashboard Permissions` row.
     * Forbids re-parenting `DashboardID`, `UserID` or `SharedByUserID` on updates,
     * requires `SharedByUserID === caller` on creates, requires Share rights on the
     * dashboard, and caps the grant at the caller's own rights.
     */
    private async authorizeDashboardShareSave(isNewShare: boolean): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        const action: 'create' | 'update' = isNewShare ? 'create' : 'update';

        const changedImmutable = HasImmutableShareFieldChanged(this, ['DashboardID', 'UserID', 'SharedByUserID']);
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
        if (!IsValidUUID(this.DashboardID) || !IsValidUUID(this.UserID)) {
            return FailShareSave(this, user, 'DashboardID and UserID must be valid UUIDs.', action);
        }

        const rights = await this.callerDashboardRights(this.DashboardID, user);
        if (!rights.CanShare) return false;
        if (!ShareRightsWithinCeiling(this, rights)) {
            return FailShareSave(this, user, 'Cannot grant dashboard permissions that exceed the caller’s own permissions.', action);
        }
        return true;
    }

    /** Grantees may remove their own share; otherwise the caller needs Share rights on the dashboard. */
    private async authorizeDashboardShareDelete(
        dashboardId: string | null | undefined,
        targetUserId: string | null | undefined
    ): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        if (!dashboardId || !IsValidUUID(dashboardId)) {
            return FailShareSave(this, user, 'DashboardID must be a valid UUID.', 'delete');
        }
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) return true;
        const rights = await this.callerDashboardRights(dashboardId, user);
        return rights.CanShare;
    }

    /**
     * The caller's rights on a dashboard, read from the database (not the engine
     * cache, which can be stale after a revoke): the owner has every right, anyone
     * else has the flags on their own permission row. Assumes `dashboardId` was UUID-validated.
     */
    private async callerDashboardRights(dashboardId: string, user: UserInfo): Promise<ShareRights> {
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(this.ProviderToUse as unknown as IMetadataProvider);
        const dashRes = await rv.RunView<{ ID: string; UserID?: string | null }>({
            EntityName: 'MJ: Dashboards',
            ExtraFilter: `ID='${dashboardId}'`,
            Fields: ['ID', 'UserID'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        const ownerId = dashRes.Success ? dashRes.Results?.[0]?.UserID : null;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) return ALL_SHARE_RIGHTS;

        const permRes = await rv.RunView<{ ID: string } & Partial<ShareRights>>({
            EntityName: 'MJ: Dashboard Permissions',
            ExtraFilter: `DashboardID='${dashboardId}' AND UserID='${user.ID}'`,
            Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
            ResultType: 'simple',
        }, user);
        if (!permRes.Success) return NO_SHARE_RIGHTS;
        return UnionShareRights(permRes.Results);
    }

    private actionsSummary(): string {
        return buildActionsSummary({
            view: this.CanRead,
            edit: this.CanEdit,
            delete: this.CanDelete,
            share: this.CanShare,
        });
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJDashboardPermissionEntityExtended(): void {
    // intentionally empty
}
