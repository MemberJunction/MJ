import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { DashboardEngine } from '../../engines/dashboards';
import { MJDashboardPermissionEntity } from '../../generated/entity_subclasses';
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
            // Use the stored grantor: the current value is whatever the caller just set.
            const storedGrantorId = GetStoredShareFieldString(this, 'SharedByUserID');
            if (user && checkShareManagePermission(user, storedGrantorId, (userId) => this.isDashboardOwner(userId))) {
                return true;
            }
            if (type === EntityPermissionType.Delete && user) {
                // A grantee may delete (leave) their own share, keyed on the stored UserID.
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
        const allowed = await AssertCallerMaySaveShare(this, isNewShare, (user) => this.shareSaveDenialReason(user, isNewShare));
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
        const allowed = await AssertCallerMayDeleteShare(this, (user) => this.shareDeleteDenialReason(user));
        if (!allowed) return false;
        return super.Delete(options);
    }

    private isDashboardOwner(userId: string): boolean {
        const dashboardId = GetStoredShareFieldString(this, 'DashboardID') ?? this.DashboardID;
        const dashboard = DashboardEngine.Instance.Dashboards.find((d) => UUIDsEqual(d.ID, dashboardId));
        return !!dashboard?.UserID && UUIDsEqual(dashboard.UserID, userId);
    }

    /**
     * Authorization for creating or updating a DashboardPermission row. Returns the
     * denial reason, or null to allow. The caller must be the dashboard owner or hold
     * a Share-capable grant, and may not grant more than they hold themselves.
     */
    private async shareSaveDenialReason(user: UserInfo, isNewShare: boolean): Promise<string | null> {
        const shapeError = CheckShareRowShape(this, user, isNewShare, 'DashboardID', this.DashboardID);
        if (shapeError) return shapeError;

        const rights = await this.callerDashboardRights(this.DashboardID, user);
        if (!rights?.CanShare) {
            return isNewShare
                ? 'Only the dashboard owner or someone with Share permission on this dashboard can create a new share.'
                : 'Only the dashboard owner or someone with Share permission on this dashboard can update this share.';
        }
        if (!IsWithinShareRights(this, rights)) {
            return 'Cannot grant dashboard permissions that exceed your own permissions on this dashboard.';
        }
        return null;
    }

    /** Grantees may remove their own share; otherwise the caller needs Share rights on the dashboard. */
    private async shareDeleteDenialReason(user: UserInfo): Promise<string | null> {
        const dashboardId = GetStoredShareFieldString(this, 'DashboardID') ?? this.DashboardID;
        const targetUserId = GetStoredShareFieldString(this, 'UserID') ?? this.UserID;
        if (!IsValidUUID(dashboardId)) return 'DashboardID must be a valid UUID.';
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) return null;
        const rights = await this.callerDashboardRights(dashboardId, user);
        if (rights?.CanShare) return null;
        return 'Only the dashboard owner or someone with Share permission on this dashboard can revoke this share.';
    }

    /**
     * The caller's rights on a dashboard, read from the database (not the engine
     * cache, which can be stale after a revoke): full rights for the owner, else the
     * flags of their own grant row, else null.
     */
    private async callerDashboardRights(dashboardId: string, user: UserInfo): Promise<ShareRights | null> {
        if (!IsValidUUID(dashboardId) || !IsValidUUID(user.ID)) return null;
        // Must use this entity's provider and pass the caller as contextUser — the
        // server's global provider has no CurrentUser, so an unscoped RunView fails there.
        const rv = RunView.FromMetadataProvider(this.ProviderToUse as unknown as IMetadataProvider);
        const escapedDashId = EscapeSQLString(dashboardId);
        const dashRes = await rv.RunView<{ ID: string; UserID?: string | null }>({
            EntityName: 'MJ: Dashboards',
            ExtraFilter: `ID='${escapedDashId}'`,
            Fields: ['ID', 'UserID'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        const ownerId = dashRes.Success ? dashRes.Results?.[0]?.UserID : null;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) return OWNER_SHARE_RIGHTS;

        const permRes = await rv.RunView<{ ID: string } & Partial<ShareRights>>({
            EntityName: 'MJ: Dashboard Permissions',
            ExtraFilter: `DashboardID='${escapedDashId}' AND UserID='${EscapeSQLString(user.ID)}'`,
            Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
            MaxRows: 1,
            ResultType: 'simple',
        }, user);
        const row = permRes.Success ? permRes.Results?.[0] : undefined;
        if (!row) return null;
        return { CanRead: !!row.CanRead, CanEdit: !!row.CanEdit, CanDelete: !!row.CanDelete, CanShare: !!row.CanShare };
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
