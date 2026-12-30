import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { BaseEntity, EntitySaveOptions, DatabaseProviderBase, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJAIAgentActionEntity } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';

export function AnyFieldDirty(entity: BaseEntity, ...names: string[]): boolean {
    return names.some(name => entity.GetFieldByName(name)?.Dirty === true);
}

@RegisterClass(BaseEntity, 'MJ: AI Agent Actions')
export class MJAIAgentActionEntityServer extends MJAIAgentActionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if ((options?.ReplayOnly || options?.SkipAsyncValidation) && !(await this.ValidateAsync()).Success) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', 'Action binding validation failed.');
        }
        return super.Save(options);
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }

        await ValidateActionBinding(this, result);
        return result;
    }
}

/** Every new or reactivated grant must be within the binding author's own authority. */
export async function ValidateActionBinding(
    entity: BaseEntity & { readonly ActionID: string | null }, result: ValidationResult, everyWrite = false
): Promise<void> {
    const id = entity.ActionID;
    if (!result.Success || !id) return;
    if (!everyWrite && entity.IsSaved && !AnyFieldDirty(entity, 'ActionID', 'AgentID', 'StepType') &&
        !(AnyFieldDirty(entity, 'Status') && 'Status' in entity && entity.Status === 'Active')) return;
    const caller = entity.ContextCurrentUser;
    const provider = entity.ProviderToUse;
    if (caller?.ID && caller.IsActive && CallerIsOwner(caller)) return;
    try {
        const reader = UserCache.Instance.GetSystemUser();
        if (caller?.ID && caller.IsActive && reader && provider instanceof DatabaseProviderBase &&
            (UUIDsEqual(reader.ID, caller.ID) || !await CheckActionRunAuthorization([id], caller, provider, reader))) return;
    } catch {
        // Missing authorization metadata cannot grant a binding.
    }
    result.Errors.push(new ValidationErrorInfo('ActionID', 'You cannot bind this action.', id, ValidationErrorType.Failure));
    result.Success = false;
}
