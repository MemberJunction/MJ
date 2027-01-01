import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ConsumeServerMintedCredential,
    HasServerMintedCredential,
    MJMagicLinkInviteEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

const INVITE_REFUSAL = 'Magic link invite does not exist or you do not have access to modify it.';

const IMMUTABLE_INVITE_COLUMNS = [
    'TokenHash',
    'CreatedByUserID',
    'Kind',
    'RoleID',
    'ApplicationID',
    'ResourceTypeID',
    'ResourceID',
    'UseCount',
    'ConsumedAt',
    'MaxUses',
    'Email',
    'IdentityMode',
    'RedirectPathTemplate',
] as const;

/**
 * Invite instances the magic-link service has cleared for one management update (revoke or a
 * change of expiry). Membership is tied to a single object reference and only server code can add
 * to it, so values arriving through GraphQL or REST never carry the mark.
 */
const serviceManagedInviteUpdates = new WeakSet<MJMagicLinkInviteEntity>();

/**
 * Marks a loaded invite so its next `Save` may revoke it or move its expiry in either direction
 * (including back to `Active`) on behalf of any invite issuer, not only its creator. The caller is
 * responsible for its own issuer check before marking. Columns that identify the invite or its
 * grant (token hash, creator, role, application, resource, use counts, email, identity mode,
 * redirect template) still cannot change. The mark is cleared when that `Save` finishes.
 */
export function MarkServiceManagedInviteUpdate(invite: MJMagicLinkInviteEntity): void {
    serviceManagedInviteUpdates.add(invite);
}

function refuseValidation(result: ValidationResult): ValidationResult {
    result.Errors.push(new ValidationErrorInfo('ID', INVITE_REFUSAL, null, ValidationErrorType.Failure));
    result.Success = false;
    return result;
}

@RegisterClass(BaseEntity, 'MJ: Magic Link Invites')
export class MJMagicLinkInviteEntityServer extends MJMagicLinkInviteEntity {
    public override async ValidateAsync(): Promise<ValidationResult> {
        const baseResult = await super.ValidateAsync();
        const caller = this.ContextCurrentUser;
        if (!caller?.ID?.trim() || caller.IsActive === false) {
            return refuseValidation(baseResult);
        }
        if (WellKnownUserSource.Instance.IsSystemUser(caller)) {
            return baseResult;
        }
        if (!this.IsSaved) {
            return HasServerMintedCredential(this) ? baseResult : refuseValidation(baseResult);
        }
        if (serviceManagedInviteUpdates.has(this)) {
            return this.preservesImmutableInviteColumns() ? baseResult : refuseValidation(baseResult);
        }
        const ok = await this.validateExistingInviteWrite(false);
        return ok ? baseResult : refuseValidation(baseResult);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        try {
            const caller = this.ContextCurrentUser;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(caller);
            if (!caller?.ID?.trim()) {
                return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', INVITE_REFUSAL);
            }
            if (options?.ReplayOnly && !isSystem) {
                return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', INVITE_REFUSAL);
            }
            if (!this.IsSaved && !isSystem && !HasServerMintedCredential(this)) {
                return RecordOwnerOnlyRefusal(this, 'create', INVITE_REFUSAL);
            }
            return await super.Save({ ...options, SkipAsyncValidation: false });
        } finally {
            ConsumeServerMintedCredential(this);
            serviceManagedInviteUpdates.delete(this);
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        if (!caller?.ID?.trim() || caller.IsActive === false) {
            return RecordOwnerOnlyRefusal(this, 'delete', INVITE_REFUSAL);
        }
        if (!WellKnownUserSource.Instance.IsSystemUser(caller)) {
            const ok = await this.validateExistingInviteWrite(true);
            if (!ok) {
                return RecordOwnerOnlyRefusal(this, 'delete', INVITE_REFUSAL);
            }
        }
        return super.Delete(options);
    }

    private async validateExistingInviteWrite(deleting: boolean): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        if (!caller || !IsValidUUID(this.ID)) {
            return false;
        }
        const provider = this.ProviderToUse as IEntityDataProvider & IMetadataProvider;
        const stored = await provider.GetEntityObject<MJMagicLinkInviteEntity>('MJ: Magic Link Invites', caller);
        if (!(await stored.Load(this.ID)) || !UUIDsEqual(stored.ID, this.ID)) {
            return false;
        }
        const isOwnerOrCreator = caller.IsOwner === true || UUIDsEqual(stored.CreatedByUserID, caller.ID);
        if (!isOwnerOrCreator) {
            return false;
        }
        if (deleting) {
            return true;
        }
        return this.preservesInviteSecurityInvariants(stored);
    }

    private preservesImmutableInviteColumns(): boolean {
        return IMMUTABLE_INVITE_COLUMNS.every((col) => this.GetFieldByName(col)?.Dirty !== true);
    }

    private preservesInviteSecurityInvariants(stored: MJMagicLinkInviteEntity): boolean {
        if (!this.preservesImmutableInviteColumns()) {
            return false;
        }
        const statusField = this.GetFieldByName('Status');
        if ((statusField?.OldValue !== 'Active' || stored.Status !== 'Active') && this.Status === 'Active') {
            return false;
        }
        const expiresField = this.GetFieldByName('ExpiresAt');
        const originalExpires = expiresField?.OldValue;
        const limits = [originalExpires, stored.ExpiresAt];
        return limits.every((limit) =>
            limit == null || (this.ExpiresAt != null && new Date(this.ExpiresAt).getTime() <= new Date(limit).getTime()),
        );
    }
}
