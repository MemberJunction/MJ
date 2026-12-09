import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJApplicationRoleEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/**
 * Server-side `MJ: Application Roles`: only an Owner may create, change or delete one. These rows decide who may open or administer an application. See
 * `ownerOnlyWrites.ts` for the rule and why it covers every write path.
 */
@RegisterClass(BaseEntity, 'MJ: Application Roles')
export class MJApplicationRoleEntityServer extends MJApplicationRoleEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an application role',
        Consequence: 'Application roles decide who may open or administer an application.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJApplicationRoleEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJApplicationRoleEntityServer.label, 'replay'));
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJApplicationRoleEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
