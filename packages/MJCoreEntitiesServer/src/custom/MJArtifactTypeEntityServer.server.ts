import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: Artifact Types')
export class MJArtifactTypeEntityServer extends MJArtifactTypeEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an artifact type',
        Consequence: 'Artifact types control how stored content is rendered.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ContextCurrentUser, this.IsSaved, this.ID, MJArtifactTypeEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            const operation = this.IsSaved ? 'update' : 'create';
            const message = OwnerOnlyRefusal(MJArtifactTypeEntityServer.label, options?.ReplayOnly ? 'replay' : operation);
            return RecordOwnerOnlyRefusal(this, operation, message);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJArtifactTypeEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
