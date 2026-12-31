import { BaseEntity, IMetadataProvider, IEntityDataProvider, EntityDeleteOptions, EntitySaveOptions, ValidationResult, WellKnownUserSource } from '@memberjunction/core';
import { KEY_REFUSAL, ValidateKey } from './ApiKeyWritePolicy.js';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { RegisterClass } from '@memberjunction/global';
import { ConsumeServerMintedCredential, HasServerMintedCredential, MJAPIKeyEntity } from '@memberjunction/core-entities';

@RegisterClass(BaseEntity, 'MJ: API Keys')
export class MJAPIKeyEntityServer extends MJAPIKeyEntity {
    public override async ValidateAsync(): Promise<ValidationResult> {
        return ValidateKey(this, this.writeContext, await super.ValidateAsync());
    }

    private get writeContext() {
        return { Caller: this.ContextCurrentUser, Provider: this.ProviderToUse as IEntityDataProvider & IMetadataProvider };
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(caller);
        if (!caller?.ID?.trim()) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', KEY_REFUSAL);
        }
        if (options?.ReplayOnly && !isSystem) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', KEY_REFUSAL);
        }
        if (!this.IsSaved && !isSystem && !HasServerMintedCredential(this)) {
            return RecordOwnerOnlyRefusal(this, 'create', KEY_REFUSAL);
        }
        try {
            return await super.Save({ ...options, SkipAsyncValidation: false });
        } finally {
            if (!this.IsSaved) {
                ConsumeServerMintedCredential(this);
            } else {
                ConsumeServerMintedCredential(this);
            }
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const result = await ValidateKey(this, this.writeContext, await super.ValidateAsync(), true);
        if (!result.Success) return RecordOwnerOnlyRefusal(this, 'delete', KEY_REFUSAL);
        return super.Delete(options);
    }
}
