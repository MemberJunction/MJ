import { BaseEntity, IMetadataProvider, IEntityDataProvider, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { KEY_REFUSAL, ValidateKey } from './ApiKeyWritePolicy.js';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { RegisterClass } from '@memberjunction/global';
import { MJAPIKeyEntity } from '@memberjunction/core-entities';

@RegisterClass(BaseEntity, 'MJ: API Keys')
export class MJAPIKeyEntityServer extends MJAPIKeyEntity {
    public override async ValidateAsync(): Promise<ValidationResult> {
        return ValidateKey(this, this.writeContext, await super.ValidateAsync());
    }

    private get writeContext() {
        return { Caller: this.ContextCurrentUser, Provider: this.ProviderToUse as IEntityDataProvider & IMetadataProvider };
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // Replay bypasses the normal validation phase. Run the same checks
        // explicitly there and keep async validation mandatory otherwise.
        if (!this.ContextCurrentUser?.ID?.trim() || (options?.ReplayOnly && !(await this.ValidateAsync()).Success)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', KEY_REFUSAL);
        }
        return super.Save({ ...options, SkipAsyncValidation: false });
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const result = await ValidateKey(this, this.writeContext, await super.ValidateAsync(), true);
        if (!result.Success) return RecordOwnerOnlyRefusal(this, 'delete', KEY_REFUSAL);
        return super.Delete(options);
    }
}
