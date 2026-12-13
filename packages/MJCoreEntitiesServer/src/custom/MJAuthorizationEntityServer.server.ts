import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAuthorizationEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/**
 * Server-side `MJ: Authorizations`: only an Owner may create, change or delete one. Authorization Roles decide which role holds an
 * authorization; this record decides what holding it means, and a role holding an authorization also holds every child of it, so
 * re-parenting or adding one changes what existing roles can do. See `ownerOnlyWrites.ts` for the rule and why it covers every write path.
 */
@RegisterClass(BaseEntity, 'MJ: Authorizations')
export class MJAuthorizationEntityServer extends MJAuthorizationEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an authorization',
        Consequence: 'Authorizations define the feature capabilities roles are granted, and a role that holds one also holds its children.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJAuthorizationEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJAuthorizationEntityServer.label, 'replay'));
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJAuthorizationEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
