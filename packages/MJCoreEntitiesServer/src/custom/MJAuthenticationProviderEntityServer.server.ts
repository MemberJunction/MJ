import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAuthenticationProviderEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: Authentication Providers')
export class MJAuthenticationProviderEntityServer extends MJAuthenticationProviderEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an authentication provider',
        Consequence: 'Authentication providers determine which identities are trusted.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ContextCurrentUser, this.IsSaved, this.ID, MJAuthenticationProviderEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            const operation = this.IsSaved ? 'update' : 'create';
            const message = OwnerOnlyRefusal(MJAuthenticationProviderEntityServer.label, options?.ReplayOnly ? 'replay' : operation);
            return RecordOwnerOnlyRefusal(this, operation, message);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJAuthenticationProviderEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
