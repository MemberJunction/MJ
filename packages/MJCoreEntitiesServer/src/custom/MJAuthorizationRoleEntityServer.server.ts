import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAuthorizationRoleEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites';

/**
 * Server-side `MJ: Authorization Roles`: only an Owner may create, change or delete one. These rows grant roles feature capabilities, and a granted authorization also grants its children. See
 * `ownerOnlyWrites.ts` for the rule and why it covers every write path.
 */
@RegisterClass(BaseEntity, 'MJ: Authorization Roles')
export class MJAuthorizationRoleEntityServer extends MJAuthorizationRoleEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an authorization role',
        Consequence: 'Authorization roles grant a role feature capabilities, including every child authorization.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ActiveUser, this.IsSaved, this.ID, MJAuthorizationRoleEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly && !CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', OwnerOnlyRefusal(MJAuthorizationRoleEntityServer.label, 'replay'));
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ActiveUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJAuthorizationRoleEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
