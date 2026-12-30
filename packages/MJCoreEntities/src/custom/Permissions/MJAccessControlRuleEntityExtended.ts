import {
    BaseEntity,
    EntityDeleteOptions,
    EntityPermissionType,
    EntitySaveOptions,
    RunView,
    UserInfo,
    ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

import { MJAccessControlRuleEntity } from '../../generated/entity_subclasses';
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
} from './BaseShareEntityExtended';

interface AccessControlRights {
    CanRead: boolean;
    CanCreate: boolean;
    CanUpdate: boolean;
    CanDelete: boolean;
    CanShare: boolean;
}

const NO_RIGHTS: AccessControlRights = {
    CanRead: false,
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
    CanShare: false,
};

const FULL_RIGHTS: AccessControlRights = {
    CanRead: true,
    CanCreate: true,
    CanUpdate: true,
    CanDelete: true,
    CanShare: true,
};

function isRuleUnexpired(expiresAt: Date | string | null | undefined, nowMs: number): boolean {
    if (expiresAt == null) return true;
    const ts = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
    return Number.isFinite(ts) && ts > nowMs;
}

/**
 * Extended Access Control Rule entity with write and delete authorization checks
 * and share notification dispatch for user grantees.
 */
@RegisterClass(BaseEntity, 'MJ: Access Control Rules')
export class MJAccessControlRuleEntityExtended extends MJAccessControlRuleEntity {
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
            const storedGrantorId = GetStoredShareFieldString(this, 'GrantedByUserID');
            if (user && CheckShareManagePermission(user, storedGrantorId)) {
                return true;
            }
            if (type === EntityPermissionType.Delete && user) {
                const storedGranteeType = GetStoredShareFieldString(this, 'GranteeType') ?? this.GranteeType;
                const storedGranteeId = GetStoredShareFieldString(this, 'GranteeID');
                if (
                    storedGranteeType === 'User' &&
                    storedGranteeId &&
                    IsValidUUID(storedGranteeId) &&
                    UUIDsEqual(storedGranteeId, user.ID)
                ) {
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
            () => this.authorizeAccessControlRuleSave(isNewShare),
            isNewShare
                ? 'Only the record owner or someone with Share permission on this record can create an access control rule.'
                : 'Only the record owner or someone with Share permission on this record can update this access control rule.'
        );
        if (!allowed) return false;
        RecordAuthorizedShareValues(this, [
            'EntityID',
            'RecordID',
            'GranteeType',
            'GranteeID',
            'GrantedByUserID',
            'CanRead',
            'CanCreate',
            'CanUpdate',
            'CanDelete',
            'CanShare',
            'ExpiresAt',
        ]);

        const saved = await super.Save(options);
        if (saved) {
            await DispatchShareNotificationAfterSave(this, isNewShare, this.GrantedByUserID, (provider, grantorId) => {
                if (this.GranteeType !== 'User' || !this.GranteeID) return null;

                const entityInfo = provider.EntityByID(this.EntityID);
                return {
                    Provider: provider,
                    ContextUser: this.ContextCurrentUser,
                    GrantorUserID: grantorId,
                    GranteeUserID: this.GranteeID,
                    ResourceTypeLabel: entityInfo?.Name ?? 'Record',
                    ResourceTypeName: 'Records',
                    ResourceName: null,
                    ResourceRecordID: this.RecordID,
                    ActionsSummary: this.actionsSummary(),
                    ExtraConfiguration: { AccessControlRuleID: this.ID, EntityID: this.EntityID },
                };
            });
        }
        return saved;
    }

    override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const entityId = GetStoredShareFieldString(this, 'EntityID') ?? this.EntityID;
        const recordId = GetStoredShareFieldString(this, 'RecordID') ?? this.RecordID;
        const granteeType = GetStoredShareFieldString(this, 'GranteeType') ?? this.GranteeType;
        const granteeId = GetStoredShareFieldString(this, 'GranteeID') ?? this.GranteeID;
        const allowed = await AssertCallerMayDeleteShare(
            this,
            () => this.authorizeAccessControlRuleDelete(entityId, recordId, granteeType, granteeId),
            'Only the record owner or someone with Share permission on this record can delete this access control rule.'
        );
        if (!allowed) return false;
        return super.Delete(options);
    }

    private async authorizeAccessControlRuleSave(isNewShare: boolean): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        const action: 'create' | 'update' = isNewShare ? 'create' : 'update';

        const changedImmutable = HasImmutableShareFieldChanged(this, [
            'EntityID',
            'RecordID',
            'GranteeType',
            'GranteeID',
            'GrantedByUserID',
        ]);
        if (changedImmutable) {
            return FailShareSave(this, user, `Cannot reassign ${changedImmutable} on an existing access control rule.`, action);
        }

        if (isNewShare) {
            const rawGrantor = this.GrantedByUserID?.trim() ?? '';
            if (!rawGrantor) {
                this.GrantedByUserID = user.ID;
            } else if (!IsValidUUID(rawGrantor) || !UUIDsEqual(rawGrantor, user.ID)) {
                return FailShareSave(this, user, 'GrantedByUserID must match the calling user when creating an access control rule.', action);
            }
        }

        if (!IsValidUUID(this.EntityID) || !this.RecordID?.trim()) {
            return FailShareSave(this, user, 'EntityID must be a valid UUID and RecordID is required.', action);
        }
        if ((this.GranteeType === 'User' || this.GranteeType === 'Role') && !IsValidUUID(this.GranteeID)) {
            return FailShareSave(this, user, 'GranteeID must be a valid UUID for User or Role rules.', action);
        }

        const rights = await this.callerRuleRights(this.EntityID, this.RecordID, user);
        if (!rights.CanShare) return false;

        const withinCeiling =
            (!this.CanRead || rights.CanRead) &&
            (!this.CanCreate || rights.CanCreate) &&
            (!this.CanUpdate || rights.CanUpdate) &&
            (!this.CanDelete || rights.CanDelete) &&
            (!this.CanShare || rights.CanShare);
        if (!withinCeiling) {
            return FailShareSave(this, user, 'Cannot grant permissions that exceed the caller’s own permissions.', action);
        }
        return true;
    }

    private async authorizeAccessControlRuleDelete(
        entityId: string | null | undefined,
        recordId: string | null | undefined,
        granteeType: string | null | undefined,
        granteeId: string | null | undefined
    ): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user) return false;
        if (!IsValidUUID(entityId) || !recordId?.trim()) {
            return FailShareSave(this, user, 'EntityID must be a valid UUID and RecordID is required.', 'delete');
        }
        if (granteeType === 'User' && granteeId && IsValidUUID(granteeId) && UUIDsEqual(granteeId, user.ID)) {
            return true;
        }
        const rights = await this.callerRuleRights(entityId, recordId, user);
        return rights.CanShare;
    }

    private async callerRuleRights(entityId: string, recordId: string, user: UserInfo): Promise<AccessControlRights> {
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return FULL_RIGHTS;
        }
        const provider = AsShareMetadataProvider(this.ProviderToUse);
        if (!provider || !IsValidUUID(entityId) || !recordId.trim()) {
            return NO_RIGHTS;
        }

        const rv = RunView.FromMetadataProvider(provider);

        const entityMeta = provider.EntityByID(entityId);
        if (entityMeta) {
            const pkField = entityMeta.Fields?.find((f) => f.IsPrimaryKey)?.Name ?? 'ID';
            const ownerField = entityMeta.Fields?.find(
                (f) => f.RelatedEntity === 'MJ: Users' && /^(UserID|OwnerID|OwnerUserID)$/i.test(f.Name)
            );
            if (ownerField) {
                const ownerRes = await rv.RunView<Record<string, unknown>>({
                    EntityName: entityMeta.Name,
                    ExtraFilter: `${pkField}='${EscapeSQLString(recordId)}'`,
                    Fields: [pkField, ownerField.Name],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                }, user);
                const ownerVal = ownerRes.Success ? ownerRes.Results?.[0]?.[ownerField.Name] : null;
                if (typeof ownerVal === 'string' && UUIDsEqual(ownerVal, user.ID)) {
                    return FULL_RIGHTS;
                }
            }
        }

        const roleIds = (user.UserRoles ?? []).map((ur) => ur.RoleID).filter((id): id is string => Boolean(id));
        const granteeClauses = [`(GranteeType='User' AND GranteeID='${EscapeSQLString(user.ID)}')`];
        if (roleIds.length > 0) {
            const escapedRoles = roleIds.map((r) => `'${EscapeSQLString(r)}'`).join(',');
            granteeClauses.push(`(GranteeType='Role' AND GranteeID IN (${escapedRoles}))`);
        }

        const rulesRes = await rv.RunView<Partial<AccessControlRights> & { ExpiresAt?: Date | string | null }>({
            EntityName: 'MJ: Access Control Rules',
            ExtraFilter: `EntityID='${EscapeSQLString(entityId)}' AND RecordID='${EscapeSQLString(recordId)}' AND (${granteeClauses.join(' OR ')})`,
            Fields: ['ID', 'CanRead', 'CanCreate', 'CanUpdate', 'CanDelete', 'CanShare', 'ExpiresAt'],
            SkipTotalRowCount: true,
            ResultType: 'simple',
        }, user);
        if (!rulesRes.Success || !rulesRes.Results?.length) {
            return NO_RIGHTS;
        }

        const nowMs = Date.now();
        const combined: AccessControlRights = { ...NO_RIGHTS };
        for (const row of rulesRes.Results) {
            if (!isRuleUnexpired(row.ExpiresAt, nowMs)) continue;
            combined.CanRead = combined.CanRead || row.CanRead === true;
            combined.CanCreate = combined.CanCreate || row.CanCreate === true;
            combined.CanUpdate = combined.CanUpdate || row.CanUpdate === true;
            combined.CanDelete = combined.CanDelete || row.CanDelete === true;
            combined.CanShare = combined.CanShare || row.CanShare === true;
        }
        return combined;
    }

    private actionsSummary(): string {
        return BuildActionsSummary({
            view: this.CanRead,
            create: this.CanCreate,
            edit: this.CanUpdate,
            delete: this.CanDelete,
            share: this.CanShare,
        });
    }
}

/** Tree-shaking prevention — referenced from the custom/Permissions barrel. */
export function LoadMJAccessControlRuleEntityExtended(): void {
    // intentionally empty
}
