import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { BaseEntity, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { MJEntityActionEntityExtended } from '@memberjunction/actions-base';
import { RegisterClass } from '@memberjunction/global';
import { ValidateActionBinding } from './MJAIAgentActionEntityServer.server.js';

@RegisterClass(BaseEntity, 'MJ: Entity Actions')
export class MJEntityActionEntityServer extends MJEntityActionEntityExtended {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if ((options?.ReplayOnly || options?.SkipAsyncValidation) && !(await this.ValidateAsync()).Success) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', 'Action binding validation failed.');
        }
        return super.Save(options);
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        await ValidateActionBinding(this, result, true);
        return result;
    }
}
