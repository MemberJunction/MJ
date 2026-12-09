import { BaseEntity, BaseEntityResult, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';

/**
 * Owner-only writes for the records that define access.
 *
 * Entity Permissions, Entity Field Permissions, Row Level Security Filters, Authorizations,
 * Authorization Roles, Action Authorizations and Application Roles decide what every role may read,
 * change, run or open. On a stock install the
 * Developer (and for most of them Integration) role holds unfiltered create/update/delete on them,
 * so without this rule a non-Owner holding Developer could grant a role they hold access they were
 * never given: full rights on any entity, an unrestricted row filter, any authorization, any app.
 * This is the same reasoning — and the same rule — as `MJRoleEntityServer`: only an Owner may
 * create, change or delete a role, because roles are the containers authority is expressed in;
 * these records are what fills those containers.
 *
 * The rule holds on every write path that goes through entity objects. `Validate()` covers create
 * and update; `Save()` refuses a non-Owner `ReplayOnly` save (the one option that skips
 * `Validate()`); `Delete()` never consults `Validate()`, so it checks on its own. Raw SQL —
 * migrations and CodeGen — is unaffected, and so is anything running as the system user, which is
 * an Owner.
 */

/** What an access-defining record is called in a refusal, e.g. "an entity permission". */
export interface OwnerOnlyRecordLabel {
    /** Singular noun phrase with its article, e.g. "an entity permission". */
    WithArticle: string;
    /** Why changing it matters, appended to every refusal. */
    Consequence: string;
}

/**
 * True when the caller is an Owner, or when there is no caller to evaluate — the same contract as
 * `MJRoleEntityServer.callerIsOwner()`: a caller-less Save() is refused earlier by
 * `BaseEntity.CheckPermissions`, and a caller-less Delete() is refused inside `super.Delete()`.
 * `User.Type` is a fixed-width column, so it is compared trimmed and case-insensitively.
 */
export function CallerIsOwner(caller: UserInfo | null | undefined): boolean {
    if (!caller) {
        return true;
    }
    return caller.Type?.trim().toLowerCase() === 'owner';
}

/** The refusal text for one operation on one kind of access record. */
export function OwnerOnlyRefusal(label: OwnerOnlyRecordLabel, operation: 'create' | 'update' | 'delete' | 'replay'): string {
    const verb = { create: 'create', update: 'change', delete: 'delete', replay: 'replay a write to' }[operation];
    return `Only an Owner may ${verb} ${label.WithArticle}. ${label.Consequence}`;
}

/**
 * Adds the Owner-only refusal to `result` when the caller is not an Owner. Attributed to 'ID': it
 * is a whole-record refusal, the same convention `MJRoleEntityServer` uses.
 */
export function ApplyOwnerOnlyValidation(
    result: ValidationResult,
    caller: UserInfo | null | undefined,
    isSaved: boolean,
    recordID: string,
    label: OwnerOnlyRecordLabel,
): ValidationResult {
    if (!CallerIsOwner(caller)) {
        result.Errors.push(new ValidationErrorInfo('ID', OwnerOnlyRefusal(label, isSaved ? 'update' : 'create'), recordID, ValidationErrorType.Failure));
    }
    result.Success = result.Success && result.Errors.length === 0;
    return result;
}

/**
 * Records a refusal on the entity's result history, so `LatestResult.CompleteMessage` carries the
 * reason, and returns false — `Save()`/`Delete()` report a logical rejection that way, not by throwing.
 */
export function RecordOwnerOnlyRefusal(entity: BaseEntity, type: 'create' | 'update' | 'delete', message: string): boolean {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = type;
    result.Message = message;
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    entity.RegisterResultHistoryEntry(result);
    return false;
}
