import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJActionAuthorizationEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/**
 * Server-side `MJ: Action Authorizations`: only an Owner may create, change or delete one. These rows decide which authorization lets a
 * caller run an action, so adding one can open an action to every role that holds that authorization. See `ownerOnlyWrites.ts` for the
 * rule and why it covers every write path.
 */
@RegisterClass(BaseEntity, 'MJ: Action Authorizations')
export class MJActionAuthorizationEntityServer extends MJActionAuthorizationEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an action authorization',
        Consequence: 'Action authorizations decide which authorization lets a caller run an action.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJActionAuthorizationEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJActionAuthorizationEntityServer.label, 'replay'));
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJActionAuthorizationEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
