import { BaseEntity, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { ValidateActionBinding } from './MJAIAgentActionEntityServer.server';
import { MJAISkillActionEntity } from '@memberjunction/core-entities';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

@RegisterClass(BaseEntity, 'MJ: AI Skill Actions')
export class MJAISkillActionEntityServer extends MJAISkillActionEntity {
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
        if (!this.IsSaved || ['ActionID', 'ExposeToModel', 'SkillID'].some(name => this.GetFieldByName(name)?.Dirty === true)) {
            await ValidateActionBinding(this, result, true);
        }
        return result;
    }
}
