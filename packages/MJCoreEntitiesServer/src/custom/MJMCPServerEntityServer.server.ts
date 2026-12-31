import { BaseEntity, EntityDeleteOptions, EntitySaveOptions, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJMCPServerEntity } from '@memberjunction/core-entities';
import { ApplyOwnerOnlyValidation, CallerIsOwner, OwnerOnlyRecordLabel, OwnerOnlyRefusal, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';

@RegisterClass(BaseEntity, 'MJ: MCP Servers')
export class MJMCPServerEntityServer extends MJMCPServerEntity {
    private static readonly label: OwnerOnlyRecordLabel = {
        WithArticle: 'an MCP server',
        Consequence: 'Server definitions determine where tool requests are sent.',
    };

    public override Validate(): ValidationResult {
        return ApplyOwnerOnlyValidation(super.Validate(), this.ContextCurrentUser, this.IsSaved, this.ID, MJMCPServerEntityServer.label);
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            const operation = this.IsSaved ? 'update' : 'create';
            const message = OwnerOnlyRefusal(MJMCPServerEntityServer.label, options?.ReplayOnly ? 'replay' : operation);
            return RecordOwnerOnlyRefusal(this, operation, message);
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.ContextCurrentUser?.ID?.trim() || !CallerIsOwner(this.ContextCurrentUser)) {
            return RecordOwnerOnlyRefusal(this, 'delete', OwnerOnlyRefusal(MJMCPServerEntityServer.label, 'delete'));
        }
        return super.Delete(options);
    }
}
