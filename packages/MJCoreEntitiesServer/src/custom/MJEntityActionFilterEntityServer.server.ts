import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { CanModifyEntityActionChild } from './MJEntityActionInvocationEntityServer.server.js';
import { MJEntityActionFilterEntity } from '@memberjunction/core-entities';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: Entity Action Filters')
export class MJEntityActionFilterEntityServer extends MJEntityActionFilterEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if ((options?.ReplayOnly || options?.SkipAsyncValidation) && !(await this.ValidateAsync()).Success) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', 'Action binding validation failed.');
        }
        return super.Save(options);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (result.Success && !await CanModifyEntityActionChild(this)) {
            result.Errors.push(new ValidationErrorInfo('EntityActionID', 'You cannot modify this binding.', this.EntityActionID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!await CanModifyEntityActionChild(this)) {
            return RecordOwnerOnlyRefusal(this, 'delete', 'You cannot modify this binding.');
        }
        return super.Delete(options);
    }
}
