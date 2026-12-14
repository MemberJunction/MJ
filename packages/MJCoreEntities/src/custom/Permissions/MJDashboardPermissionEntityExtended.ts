import { BaseEntity, EntityDeleteOptions, EntityPermissionType, EntitySaveOptions, IMetadataProvider, RunView, UserInfo, ValidationResult } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { DashboardEngine } from '../../engines/dashboards';
import { MJDashboardPermissionEntity } from '../../generated/entity_subclasses';
import {
    AsShareMetadataProvider,
    AssertCallerMayDeleteShare,
    AssertCallerMaySaveShare,
    BuildActionsSummary,
    CheckAuthorizedShareValues,
    CheckShareManagePermission,
    DeriveSharePermissionLevel,
    DispatchShareNotificationAfterSave,
    FailShareSave,
    GetStoredShareFieldString,
    HasImmutableShareFieldChanged,
    RecordAuthorizedShareValues,
} from './BaseShareEntityExtended';

/** A caller's effective rights on one dashboard, read fresh from the database. */
interface DashboardRights {
    CanRead: boolean;
    CanEdit: boolean;
    CanDelete: boolean;
    CanShare: boolean;
}

const NO_RIGHTS: DashboardRights = { CanRead: false, CanEdit: false, CanDelete: false, CanShare: false };
const OWNER_RIGHTS: DashboardRights = { CanRead: true, CanEdit: true, CanDelete: true, CanShare: true };

/**
 * Extended Dashboard Permission entity. Same share checks as
 * {@link MJArtifactPermissionEntityExtended}:
 *
 *  1. **CheckPermissions override**: the stored grantor and the dashboard owner can
 *     Update/Delete a grant, and a grantee can Delete (leave) their own share. Roles
 *     without `CanDelete` on `MJ: Dashboard Permissions` rely on this.
 *  2. **Save override**: on create and update, the caller needs Share rights on the
 *     dashboard, cannot re-point DashboardID/UserID/SharedByUserID, and cannot grant
 *     more than they hold. Notifies the grantee after a new share.
 *  3. **Delete override**: a grantee may leave; otherwise the caller needs Share rights.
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
            const storedGrantorId = GetStoredShareFieldString(this, 'SharedByUserID');
            if (user && CheckShareManagePermission(user, storedGrantorId, (userId) => this.isDashboardOwner(userId))) {
                return true;
            }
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
            await DispatchShareNotificationAfterSave(this, isNewShare, this.SharedByUserID, async (provider, grantorId) => {
                const dashboardName = this.Dashboard?.trim() ? this.Dashboard : await this.fetchDashboardName(provider);
                const permissionLevel = DeriveSharePermissionLevel({
                    canEdit: this.CanEdit,
                    canDelete: this.CanDelete,
                    canShare: this.CanShare,
                });
                return {
                    Provider: provider,
                    ContextUser: this.ContextCurrentUser,
                    GrantorUserID: grantorId,
                    GranteeUserID: this.UserID,
                    ResourceTypeLabel: 'Dashboard',
                    ResourceTypeName: 'Dashboards',
                    ResourceName: dashboardName,
                    ResourceRecordID: this.DashboardID,
                    PermissionLevel: permissionLevel,
                    ActionsSummary: this.actionsSummary(),
                    ExtraConfiguration: {
                        type: 'dashboard',
                        dashboardId: this.DashboardID,
                        ResourceRecordID: this.DashboardID,
                        PermissionID: this.ID,
                        PermissionLevel: permissionLevel,
                    },
                };
            });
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
        const withinGrantCeiling =
            (!this.CanRead || rights.CanRead) &&
            (!this.CanEdit || rights.CanEdit) &&
            (!this.CanDelete || rights.CanDelete) &&
            (!this.CanShare || rights.CanShare);
        if (!withinGrantCeiling) {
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
        if (!IsValidUUID(dashboardId)) {
            return FailShareSave(this, user, 'DashboardID must be a valid UUID.', 'delete');
        }
        if (targetUserId && IsValidUUID(targetUserId) && UUIDsEqual(targetUserId, user.ID)) {
            return true;
        }
        const rights = await this.callerDashboardRights(dashboardId, user);
        return rights.CanShare;
    }

    /**
     * The caller's rights on a dashboard, read from the database (not the engine
     * cache, which can be stale after a revoke): the owner has every right, anyone
     * else has the flags on their own permission row for that dashboard.
     */
    private async callerDashboardRights(dashboardId: string, user: UserInfo): Promise<DashboardRights> {
        const provider = AsShareMetadataProvider(this.ProviderToUse);
        if (!provider || !IsValidUUID(dashboardId)) return NO_RIGHTS;
        const rv = RunView.FromMetadataProvider(provider);
        const escapedDashId = EscapeSQLString(dashboardId);

        const dashRes = await rv.RunView<{ ID: string; UserID?: string | null }>({
            EntityName: 'MJ: Dashboards',
            ExtraFilter: `ID='${escapedDashId}'`,
            Fields: ['ID', 'UserID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, user);
        const ownerId = dashRes.Success ? dashRes.Results?.[0]?.UserID : null;
        if (ownerId && UUIDsEqual(ownerId, user.ID)) return OWNER_RIGHTS;

        const permRes = await rv.RunView<{ ID: string } & Partial<DashboardRights>>({
            EntityName: 'MJ: Dashboard Permissions',
            ExtraFilter: `DashboardID='${escapedDashId}' AND UserID='${EscapeSQLString(user.ID)}'`,
            Fields: ['ID', 'CanRead', 'CanEdit', 'CanDelete', 'CanShare'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, user);
        const row = permRes.Success ? permRes.Results?.[0] : undefined;
        if (!row) return NO_RIGHTS;
        return {
            CanRead: row.CanRead === true,
            CanEdit: row.CanEdit === true,
            CanDelete: row.CanDelete === true,
            CanShare: row.CanShare === true,
        };
    }

    private async fetchDashboardName(provider: IMetadataProvider): Promise<string | null> {
        const cached = DashboardEngine.Instance.Dashboards?.find((d) => UUIDsEqual(d.ID, this.DashboardID));
        if (cached?.Name) {
            return cached.Name;
        }
        if (!IsValidUUID(this.DashboardID)) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name?: string | null }>({
            EntityName: 'MJ: Dashboards',
            ExtraFilter: `ID='${EscapeSQLString(this.DashboardID)}'`,
            Fields: ['ID', 'Name'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, this.ContextCurrentUser);
        return res.Success ? res.Results?.[0]?.Name ?? null : null;
    }

    private actionsSummary(): string {
        return BuildActionsSummary({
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
