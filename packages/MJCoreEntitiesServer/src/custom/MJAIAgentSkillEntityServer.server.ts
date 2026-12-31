import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { RecordOwnerOnlyRefusal } from './ownerOnlyWrites';
import { BaseEntity, DatabaseProviderBase, EntitySaveOptions, RunView, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { MJAIAgentSkillEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';

@RegisterClass(BaseEntity, 'MJ: AI Agent Skills')
export class MJAIAgentSkillEntityServer extends MJAIAgentSkillEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if ((options?.ReplayOnly || options?.SkipAsyncValidation) && !(await this.ValidateAsync()).Success) {
            return RecordOwnerOnlyRefusal(this, this.IsSaved ? 'update' : 'create', 'Action binding validation failed.');
        }
        return super.Save(options);
    }

    private async canAttachSkill(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        if (!caller?.ID || !caller.IsActive) return false;
        if (caller.IsOwner) return true;
        try {
            const reader = UserCache.Instance.GetSystemUser();
            if (!reader?.ID) return false;
            if (UUIDsEqual(caller.ID, reader.ID)) return true;
            const provider = this.ProviderToUse;
            if (!(provider instanceof DatabaseProviderBase) || !this.AgentID || !this.SkillID ||
                !await AIAgentPermissionHelper.HasPermission(this.AgentID, caller, 'edit')) return false;
            const links = await RunView.FromMetadataProvider(provider).RunView<{ ActionID: string }>({
                EntityName: 'MJ: AI Skill Actions', ExtraFilter: `SkillID='${EscapeSQLString(this.SkillID)}'`,
                Fields: ['ActionID'], ResultType: 'simple', BypassCache: true, IgnoreMaxRows: true,
            }, reader);
            if (!links.Success || links.TotalRowCount > links.Results.length) return false;
            const ids = links.Results.map(link => link.ActionID);
            return ids.length === 0 || (ids.every(Boolean) && !await CheckActionRunAuthorization(ids, caller, provider, reader));
        } catch {
            return false;
        }
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }

        const attaching = !this.IsSaved || ['AgentID', 'SkillID'].some(name => this.GetFieldByName(name)?.Dirty === true) ||
            (['Status'].some(name => this.GetFieldByName(name)?.Dirty === true) && this.Status === 'Active');
        if (attaching && !await this.canAttachSkill()) {
            result.Errors.push(new ValidationErrorInfo('SkillID', 'You cannot attach this skill.', this.SkillID, ValidationErrorType.Failure));
            result.Success = false;
            return result;
        }

        return result;
    }
}
