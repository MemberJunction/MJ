import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJEntityActionParamEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: Entity Action Params')
export class MJEntityActionParamEntityServer extends MJEntityActionParamEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an entity action parameter',
        Consequence: 'These parameters determine the inputs passed to actions.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ContextCurrentUser, this.IsSaved, this.ID, MJEntityActionParamEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            const operation = this.IsSaved ? 'update' : 'create';
            const message = OwnerOnlyRefusal(MJEntityActionParamEntityServer.label, options?.ReplayOnly ? 'replay' : operation);
            return RecordOwnerOnlyRefusal(this, operation, message);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJEntityActionParamEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
