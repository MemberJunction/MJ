import { BaseEntity, DatabaseProviderBase, RunView, EntityDeleteOptions, EntitySaveOptions, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { MJEntityActionInvocationEntity } from '@memberjunction/core-entities';
import { CallerIsOwner, RecordOwnerOnlyRefusal } from './ownerOnlyWrites.js';
import { AnyFieldDirty } from './MJAIAgentActionEntityServer.server.js';

@RegisterClass(BaseEntity, 'MJ: Entity Action Invocations')
export class MJEntityActionInvocationEntityServer extends MJEntityActionInvocationEntity {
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
        if (result.Success && !await CanModifyEntityActionChild(this)) {
            result.Errors.push(new ValidationErrorInfo('EntityActionID', 'You cannot modify this binding.', this.EntityActionID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!await CanModifyEntityActionChild(this)) {
            return RecordOwnerOnlyRefusal(this, 'delete', 'You cannot modify this binding.');
        }
        return super.Delete(options);
    }
}

/** Moving a child also changes the previous binding. Check both parents. */
export async function CanModifyEntityActionChild(row: BaseEntity & { readonly EntityActionID: string }): Promise<boolean> {
    const caller = row.ContextCurrentUser;
    if (!caller?.ID || !caller.IsActive) return false;
    if (CallerIsOwner(caller)) return true;
    try {
        const reader = UserCache.Instance.GetSystemUser();
        if (!reader?.ID) return false;
        if (UUIDsEqual(caller.ID, reader.ID)) return true;
        const provider = row.ProviderToUse;
        if (!(provider instanceof DatabaseProviderBase) || !row.EntityActionID) return false;
        const ids = [row.EntityActionID];
        if (row.IsSaved && AnyFieldDirty(row, 'EntityActionID')) {
            const previous = row.GetFieldByName('EntityActionID')?.OldValue;
            if (typeof previous !== 'string' || !previous) return false;
            if (!UUIDsEqual(previous, row.EntityActionID)) ids.push(previous);
        }
        const parents = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; ActionID: string }>({
            EntityName: 'MJ: Entity Actions',
            ExtraFilter: `ID IN (${ids.map(id => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID', 'ActionID'], ResultType: 'simple', BypassCache: true, IgnoreMaxRows: true,
        }, reader);
        const foundParentIds = new Set(parents.Results.filter(parent => parent.ActionID).map(parent => NormalizeUUID(parent.ID)));
        if (!parents.Success || !ids.every(id => foundParentIds.has(NormalizeUUID(id)))) return false;
        return !await CheckActionRunAuthorization(parents.Results.map(parent => parent.ActionID), caller, provider, reader);
    } catch {
        return false;
    }
}
