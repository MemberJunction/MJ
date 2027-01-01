import {
    ApplyCallerSafeWriteFailure,
    BaseEntity,
    BaseEntityResult,
    EntityField,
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
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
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

/** Records a standard access-denied error on the entity when permission mutation is refused. */
export function RefusePermissionMutation(entity: BaseEntity, op: 'create' | 'update' | 'delete'): boolean {
    return RefusePermissionMutationWithMessage(
        entity,
        op,
        'You do not have permission to modify access grants for this resource.',
    );
}

/** Records a specific refusal message on the entity's result history and returns false. */
export function RefusePermissionMutationWithMessage(
    entity: BaseEntity,
    op: 'create' | 'update' | 'delete',
    message: string,
): boolean {
    RecordOwnerOnlyRefusal(entity, op, message);
    return false;
}

/**
 * Captures the record's in-memory state and returns a function that puts it back. Called before
 * the record's own write, so a transaction that rolls back afterwards (a failed commit) leaves the
 * record as the database still holds it.
 */
export type RecordStateCapture = () => () => void;

/**
 * Records a failed create or delete on the entity's result history in the form its caller may
 * see — a plain sentence for a unique-key or foreign-key violation, the database's message
 * without the executed SQL otherwise — and returns false. Used where a database error surfaces
 * outside the record's own write, such as a constraint the database checks only at commit. The
 * caller logs the original error.
 */
export function RecordCallerSafeWriteFailure(entity: BaseEntity, op: 'create' | 'delete', error: unknown): boolean {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = op;
    result.StartedAt = new Date();
    ApplyCallerSafeWriteFailure(result, error, {
        EntityInfo: entity.EntityInfo,
        User: entity.ContextCurrentUser,
        Operation: op === 'delete' ? 'delete' : 'save',
        Entities: AsMetadataProvider(entity.ProviderToUse)?.Entities ?? [entity.EntityInfo],
    });
    result.EndedAt = new Date();
    entity.RegisterResultHistoryEntry(result);
    return false;
}

/**
 * The members of a permission row that grantee-type derivation and parent-reassignment checks
 * read. All four three-way permission entities (`AI Agent`, `AI Skill`, `MCP Server Connection`
 * and `File Storage Account` permissions) satisfy it structurally.
 */
export interface ThreeWayGranteeRecord {
    readonly IsSaved: boolean;
    Type: ThreeWayGranteeType;
    readonly UserID: string | null;
    readonly RoleID: string | null;
    GetFieldByName(fieldName: string): EntityField | null;
}

/** True when `value` holds a non-blank identifier. */
function hasIdentifier(value: string | null | undefined): boolean {
    return value != null && String(value).trim().length > 0;
}

/**
 * Whether the caller left `Type` at what a new record starts with: never written, or still the
 * column's default. A client builds a new record with the column default and sends every field on
 * create, so on the server a default value cannot be told apart from one the caller chose.
 */
function granteeTypeLeftAtDefault(record: ThreeWayGranteeRecord): boolean {
    const typeField = record.GetFieldByName('Type');
    if (!typeField) {
        return false;
    }
    if (typeField.NeverSet) {
        return true;
    }
    const parsedDefault = typeField.EntityFieldInfo?.GetParsedDefaultValue?.();
    return parsedDefault?.hasValue === true && parsedDefault.value === record.Type;
}

/**
 * On a NEW permission row, sets `Type` to `'User'` or `'Role'` when exactly one of `UserID` /
 * `RoleID` is filled in and the caller left `Type` at its default, so a grant created by naming
 * only the grantee is saved as that grantee's type instead of being refused for not matching the
 * column default. Saved rows and rows naming both or neither grantee are left as they are, for
 * validation to judge. `'Everyone'` is never derived: it has to be chosen explicitly.
 */
export function DeriveGranteeTypeForNewRow(record: ThreeWayGranteeRecord): void {
    if (record.IsSaved) {
        return;
    }
    const hasUser = hasIdentifier(record.UserID);
    const hasRole = hasIdentifier(record.RoleID);
    if (hasUser === hasRole) {
        return;
    }
    const derived: ThreeWayGranteeType = hasUser ? 'User' : 'Role';
    if (record.Type !== derived && granteeTypeLeftAtDefault(record)) {
        record.Type = derived;
    }
}

/**
 * True when a saved permission row is being pointed at a different parent record than the one it
 * was loaded with. Authorization is checked against the parent the row names, so moving a row
 * would let a caller who manages one record take a grant away from another.
 */
export function IsPermissionParentReassigned(record: ThreeWayGranteeRecord, parentIdColumn: string): boolean {
    return record.IsSaved && record.GetFieldByName(parentIdColumn)?.Dirty === true;
}

/** Refuses a save or delete of a permission row whose parent reference was changed after it was loaded. */
export function RefusePermissionParentReassignment(entity: BaseEntity, op: 'update' | 'delete'): boolean {
    return RefusePermissionMutationWithMessage(
        entity,
        op,
        'An access grant cannot be moved to a different record. Delete it and create a new grant on the other record instead.',
    );
}
