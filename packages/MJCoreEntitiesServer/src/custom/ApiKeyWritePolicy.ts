import { BaseEntity, EntityPermissionType, IMetadataProvider, IsAnonymousUserIdentity, IsSystemUserIdentity, UserInfo, ValidationErrorInfo, ValidationErrorType, ValidationResult, WellKnownUserSource } from '@memberjunction/core';
import { HasServerMintedCredential, MJAPIKeyEntity, MJAPIKeyScopeEntity, MJAPIScopeEntity, MJUserEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { CallerIsOwner } from './ownerOnlyWrites.js';

export interface ApiKeyWriteContext {
    readonly Caller: UserInfo;
    readonly Provider: IMetadataProvider;
}

export const KEY_REFUSAL = 'Not permitted to change this API key or its scope rules.';

function refuse(result: ValidationResult): ValidationResult {
    result.Errors.push(new ValidationErrorInfo('ID', KEY_REFUSAL, null, ValidationErrorType.Failure));
    result.Success = false;
    return result;
}

// Read the stored row as the request principal. A partial update, replay or
// delete can carry proposed foreign keys that differ from those in storage.
async function loadRow<T extends BaseEntity & { Load(id: string): Promise<boolean> }>(context: ApiKeyWriteContext, name: string, id: string): Promise<T | null> {
    if (!IsValidUUID(id)) return null;
    const row = await context.Provider.GetEntityObject<T>(name, context.Caller);
    return await row.Load(id) ? row : null;
}

async function ownsKey(context: ApiKeyWriteContext, id: string, update?: MJAPIKeyEntity): Promise<boolean> {
    const stored = await loadRow<MJAPIKeyEntity>(context, 'MJ: API Keys', id);
    if (!stored || !UUIDsEqual(stored.ID, id) || !UUIDsEqual(stored.UserID, context.Caller.ID)) return false;
    return !update || preservesKeyRestrictions(update, stored);
}

function preservesKeyRestrictions(key: MJAPIKeyEntity, stored: MJAPIKeyEntity): boolean {
    // Check the original snapshot and a fresh read in case the key was revoked since it was loaded.
    const status = key.GetFieldByName('Status');
    const expiry = key.GetFieldByName('ExpiresAt');
    const hash = key.GetFieldByName('Hash');
    const prefix = key.GetFieldByName('KeyPrefix');
    if (!status || !expiry || !hash || !prefix) return false;
    if ((status.OldValue === 'Revoked' || stored.Status === 'Revoked') && key.Status !== 'Revoked') return false;
    if (hash.OldValue !== key.Hash || stored.Hash !== key.Hash ||
        prefix.OldValue !== key.KeyPrefix || stored.KeyPrefix !== key.KeyPrefix) return false;
    const original: Date | string | null = expiry.OldValue;
    return [original, stored.ExpiresAt].every(limit => limit == null ||
        (key.ExpiresAt != null && new Date(key.ExpiresAt).getTime() <= new Date(limit).getTime()));
}

export async function ValidateKey(key: MJAPIKeyEntity, context: ApiKeyWriteContext, result: ValidationResult, deleting = false): Promise<ValidationResult> {
    const user = context.Caller;
    if (!user?.ID?.trim() || user.IsActive === false || !IsValidUUID(key.UserID)) return refuse(result);
    if (!deleting && !key.IsSaved) {
        if (IsSystemUserIdentity(key.UserID) || IsAnonymousUserIdentity(key.UserID)) {
            return refuse(result);
        }
        if (!WellKnownUserSource.Instance.IsSystemUser(user) && !HasServerMintedCredential(key)) {
            return refuse(result);
        }
    }
    if (CallerIsOwner(user)) {
        if (deleting || UUIDsEqual(user.ID, key.UserID)) return result;
        let requiresActiveTarget = !key.IsSaved;
        if (key.IsSaved) {
            const stored = await loadRow<MJAPIKeyEntity>(context, 'MJ: API Keys', key.ID);
            const reassigned = !stored || !UUIDsEqual(stored.UserID, key.UserID);
            const oldStatus = key.GetFieldByName('Status')?.OldValue;
            const reactivating = key.Status === 'Active' && (stored?.Status !== 'Active' || oldStatus !== 'Active');
            requiresActiveTarget = reassigned || reactivating;
        }
        if (!requiresActiveTarget) return result;
        const target = await loadRow<MJUserEntity>(context, 'MJ: Users', key.UserID);
        return target?.IsActive && UUIDsEqual(target.ID, key.UserID) ? result : refuse(result);
    }
    if (!UUIDsEqual(user.ID, key.UserID)) return refuse(result);
    if ((deleting || key.IsSaved) && !await ownsKey(context, key.ID, deleting ? undefined : key)) return refuse(result);
    if (!deleting && !key.IsSaved && key.CreatedByUserID && !UUIDsEqual(key.CreatedByUserID, user.ID)) {
        return refuse(result);
    }
    return result;
}

// Only delegate read operations that can be checked against the caller's
// entity permissions. New scope paths require an explicit policy decision.
const READ_SCOPES = new Set(['entity:read', 'view:run']);

async function canDelegate(rule: MJAPIKeyScopeEntity, context: ApiKeyWriteContext): Promise<boolean> {
    const scope = await loadRow<MJAPIScopeEntity>(context, 'MJ: API Scopes', rule.ScopeID);
    if (!scope?.IsActive || !UUIDsEqual(scope.ID, rule.ScopeID) || !READ_SCOPES.has(scope.FullPath)) return false;
    const resource = rule.ResourcePattern;
    // An exclusion can match every entity except the checked resource.
    if (rule.PatternType === 'Exclude' || !resource || /[*?,]/.test(resource)) return false;
    const entity = context.Provider.EntityByName(resource);
    return entity?.CheckPermissions(context.Caller, EntityPermissionType.Read, false) === true;
}

async function preservesRestrictions(rule: MJAPIKeyScopeEntity, context: ApiKeyWriteContext, deleting: boolean): Promise<boolean> {
    const stored = await loadRow<MJAPIKeyScopeEntity>(context, 'MJ: API Key Scopes', rule.ID);
    if (!stored || !UUIDsEqual(stored.ID, rule.ID) || !UUIDsEqual(stored.APIKeyID, rule.APIKeyID) ||
        !UUIDsEqual(stored.ScopeID, rule.ScopeID)) return false;
    // Removing a deny, exclusion or filter can expand access, as can moving
    // the rule to another resource or changing its precedence.
    if (stored.IsDeny || stored.PatternType === 'Exclude') return false;
    if (stored.RowFilterID && (deleting || !UUIDsEqual(stored.RowFilterID, rule.RowFilterID))) return false;
    return stored.ResourcePattern === rule.ResourcePattern && stored.Priority === rule.Priority;
}

export async function ValidateScope(rule: MJAPIKeyScopeEntity, context: ApiKeyWriteContext, result: ValidationResult, deleting = false): Promise<ValidationResult> {
    if (!context.Caller?.ID?.trim() || context.Caller.IsActive === false || !IsValidUUID(rule.APIKeyID) || !IsValidUUID(rule.ScopeID)) return refuse(result);
    if (CallerIsOwner(context.Caller)) return result;
    if (!await ownsKey(context, rule.APIKeyID)) return refuse(result);
    if ((rule.IsSaved || deleting) && !await preservesRestrictions(rule, context, deleting)) return refuse(result);
    return await canDelegate(rule, context) ? result : refuse(result);
}
