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
        const ok = await this.validateExistingInviteWrite(false);
        return ok ? baseResult : refuseValidation(baseResult);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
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
        try {
            return await super.Save({ ...options, SkipAsyncValidation: false });
        } finally {
            ConsumeServerMintedCredential(this);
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

    private preservesInviteSecurityInvariants(stored: MJMagicLinkInviteEntity): boolean {
        for (const col of IMMUTABLE_INVITE_COLUMNS) {
            const field = this.GetFieldByName(col);
            if (field?.Dirty) {
                return false;
            }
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
