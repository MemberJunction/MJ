import { BaseEntity, IMetadataProvider, IEntityDataProvider, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { KEY_REFUSAL, ValidateScope } from './ApiKeyWritePolicy.js';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { RegisterClass } from '@memberjunction/global';
import { MJAPIKeyScopeEntity } from '@memberjunction/core-entities';

/**
 * Server-side `MJ: API Key Scopes` entity. Applies the API key write policy to every
 * create, update and delete of a key's scope rules.
 */
@RegisterClass(BaseEntity, 'MJ: API Key Scopes')
export class MJAPIKeyScopeEntityServer extends MJAPIKeyScopeEntity {
    /** Enable async validation so the write policy runs on Save. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        return ValidateScope(this, this.writeContext, await super.ValidateAsync());
    }

    private get writeContext() {
        return { Caller: this.ContextCurrentUser, Provider: this.ProviderToUse as IEntityDataProvider & IMetadataProvider };
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // Replay skips the normal validation phase, so run the same checks explicitly there.
        if (!this.ContextCurrentUser?.ID?.trim() || (options?.ReplayOnly && !(await this.ValidateAsync()).Success)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', KEY_REFUSAL);
        }
        return super.Save({ ...options, SkipAsyncValidation: false });
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const result = await ValidateScope(this, this.writeContext, await super.ValidateAsync(), true);
        if (!result.Success) return RecordOwnerOnlyRefusal(this, 'delete', KEY_REFUSAL);
        return super.Delete(options);
    }
}
