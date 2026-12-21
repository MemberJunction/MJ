import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/** Server-side `MJ: Row Level Security Filters`: only an Owner may create, change or delete a filter. */
@RegisterClass(BaseEntity, 'MJ: Row Level Security Filters')
export class MJRowLevelSecurityFilterEntityServer extends MJRowLevelSecurityFilterEntity {
    private static readonly ownerOnlyLabel: OwnerOnlyRecordLabel = {
        WithArticle: 'a row-level security filter',
        Consequence: 'Its text decides which rows every role it is assigned to can read or change.',
    };

    /** Only an Owner may create or change a filter — see `ownerOnlyWrites.ts`. */
    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJRowLevelSecurityFilterEntityServer.ownerOnlyLabel);
    }

    /** ReplayOnly skips Validate(), where the Owner-only rule lives, so it is checked here for that path. */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJRowLevelSecurityFilterEntityServer.ownerOnlyLabel, 'replay'));
        }
        return super.Save(options);
    }

    /** Only an Owner may delete a filter; Delete() never consults Validate(). */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJRowLevelSecurityFilterEntityServer.ownerOnlyLabel, 'delete'));
        }
        return super.Delete(options);
    }
}
