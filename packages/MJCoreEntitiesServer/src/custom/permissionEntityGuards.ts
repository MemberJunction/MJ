import {
    BaseEntity,
    IEntityDataProvider,
    IMetadataProvider,
    IsOwnerOrSystemUser,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

export type ThreeWayGranteeType = 'Everyone' | 'Role' | 'User';

/** Narrows an entity's `ProviderToUse` (`IEntityDataProvider`) to `IMetadataProvider` without unsafe casts. */
export function AsMetadataProvider(provider: IEntityDataProvider | null | undefined): IMetadataProvider | null {
    if (provider && 'Entities' in provider && 'GetEntityObject' in provider) {
        return provider as IEntityDataProvider & IMetadataProvider;
    }
    return null;
}

/**
 * Validates the 3-way grantee exclusivity invariant shared by `AIAgentPermission`,
 * `AISkillPermission`, `MCPServerConnectionPermission`, and `FileStorageAccountPermission`:
 * - `'Role'`     -> `RoleID != null && UserID == null`
 * - `'User'`     -> `UserID != null && RoleID == null`
 * - `'Everyone'` -> `RoleID == null && UserID == null`
 */
export function ValidateThreeWayGrantee(
    type: ThreeWayGranteeType | null | undefined,
    roleId: string | null | undefined,
    userId: string | null | undefined,
    result: ValidationResult,
): void {
    const hasRole = roleId != null && String(roleId).trim().length > 0;
    const hasUser = userId != null && String(userId).trim().length > 0;

    if (type === 'Everyone') {
        if (hasRole || hasUser) {
            result.Errors.push(new ValidationErrorInfo(
                'Type',
                'When Type is Everyone, both RoleID and UserID must be null.',
                `Type: ${type}, RoleID: ${roleId}, UserID: ${userId}`,
                ValidationErrorType.Failure,
            ));
        }
    } else if (type === 'Role') {
        if (!hasRole || hasUser) {
            result.Errors.push(new ValidationErrorInfo(
                'RoleID',
                'When Type is Role, RoleID must be set and UserID must be null.',
                `Type: ${type}, RoleID: ${roleId}, UserID: ${userId}`,
                ValidationErrorType.Failure,
            ));
        }
    } else if (type === 'User') {
        if (!hasUser || hasRole) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'When Type is User, UserID must be set and RoleID must be null.',
                `Type: ${type}, RoleID: ${roleId}, UserID: ${userId}`,
                ValidationErrorType.Failure,
            ));
        }
    } else {
        result.Errors.push(new ValidationErrorInfo(
            'Type',
            'Type must be Everyone, Role, or User.',
            `Type: ${String(type)}`,
            ValidationErrorType.Failure,
        ));
    }

    result.Success = result.Success && result.Errors.length === 0;
}

/**
 * Checks whether `user` is allowed to mutate a permission row for a parent record
 * that has an owner column (`OwnerUserID` or `CreatedByUserID`).
 * Owners and the MJ System user always pass; non-Owners must own the parent record.
 */
export async function CanManageOwnedParentPermissions(
    provider: IEntityDataProvider,
    parentEntityName: string,
    parentId: string | null | undefined,
    ownerColumn: 'OwnerUserID' | 'CreatedByUserID',
    user: UserInfo | null | undefined,
): Promise<boolean> {
    if (!user) return false;
    if (IsOwnerOrSystemUser(user)) return true;
    if (!parentId) return false;

    const md = AsMetadataProvider(provider);
    if (!md) return false;
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (!systemUser) return false;

    const rv = RunView.FromMetadataProvider(md);
    const res =
        parentEntityName === 'MJ: AI Agents'
            ? await rv.RunView<{ OwnerUserID: string | null }>(
                  {
                      EntityName: 'MJ: AI Agents',
                      ExtraFilter: `ID = '${EscapeSQLString(parentId)}'`,
                      Fields: ['ID', 'OwnerUserID'],
                      MaxRows: 1,
                      ResultType: 'simple',
                  },
                  systemUser,
              )
            : await rv.RunView<{ CreatedByUserID: string | null }>(
                  {
                      EntityName: 'MJ: AI Skills',
                      ExtraFilter: `ID = '${EscapeSQLString(parentId)}'`,
                      Fields: ['ID', 'CreatedByUserID'],
                      MaxRows: 1,
                      ResultType: 'simple',
                  },
                  systemUser,
              );
    if (!res.Success || !res.Results || res.Results.length === 0) {
        return false;
    }
    const row = res.Results[0];
    const ownerId = 'OwnerUserID' in row ? row.OwnerUserID : row.CreatedByUserID;
    return typeof ownerId === 'string' && UUIDsEqual(ownerId, user.ID);
}

/**
 * Checks whether `user` is allowed to mutate a permission row for a parent record
 * with no owner column (`MCPServerConnection` or `FileStorageAccount`).
 * Owners and the MJ System user always pass; non-Owners must hold an existing grant
 * with the specified privilege flag (`CanModify` or `CanWrite`) on that parent record.
 */
export async function CanManageGrantBasedParentPermissions(
    provider: IEntityDataProvider,
    permissionEntityName: string,
    parentIdColumn: string,
    parentId: string | null | undefined,
    requiredFlagColumn: 'CanModify' | 'CanWrite',
    user: UserInfo | null | undefined,
): Promise<boolean> {
    if (!user) return false;
    if (IsOwnerOrSystemUser(user)) return true;
    if (!parentId) return false;

    const md = AsMetadataProvider(provider);
    if (!md) return false;
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
    if (!systemUser) return false;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<{
        Type?: string | null;
        UserID?: string | null;
        RoleID?: string | null;
        CanModify?: boolean;
        CanWrite?: boolean;
    }>(
        {
            EntityName: permissionEntityName,
            ExtraFilter: `${parentIdColumn} = '${EscapeSQLString(parentId)}'`,
            Fields: ['Type', 'UserID', 'RoleID', requiredFlagColumn],
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!res.Success || !res.Results || res.Results.length === 0) {
        return false;
    }
    const roleIds = new UUIDSet(
        (user.UserRoles ?? [])
            .map((r) => r.RoleID)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
    );
    return res.Results.some((row) => {
        const hasFlag = row[requiredFlagColumn] === true;
        if (!hasFlag) return false;
        return (
            (row.UserID != null && UUIDsEqual(row.UserID, user.ID)) ||
            (row.RoleID != null && roleIds.Has(row.RoleID))
        );
    });
}

/** Records a standard access-denied error on the entity when permission mutation is refused. */
export function RefusePermissionMutation(entity: BaseEntity, op: 'create' | 'update' | 'delete'): boolean {
    RecordOwnerOnlyRefusal(
        entity,
        op,
        'You do not have permission to modify access grants for this resource.',
    );
    return false;
}
