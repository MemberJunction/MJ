import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJTaskTypeEntity } from '@memberjunction/core-entities';
import { TASK_GRAPH_WORKFLOW_TYPE_NAME } from '@memberjunction/ai-core-plus';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

const WORKFLOW_TYPE_REFUSAL = `The '${TASK_GRAPH_WORKFLOW_TYPE_NAME}' task type can only be renamed or deleted by the system user.`;

/** Whether `name` is the task graph's workflow type name, compared as the database compares it. */
export function IsWorkflowTaskTypeName(name: unknown): boolean {
    return typeof name === 'string' && name.trim().toLowerCase() === TASK_GRAPH_WORKFLOW_TYPE_NAME.toLowerCase();
}

/**
 * Server-side `MJ: Task Types` entity. The task graph finds its workflows by the task type named
 * {@link TASK_GRAPH_WORKFLOW_TYPE_NAME}, so only the system user may rename or delete that row, or rename another
 * row to that name. Creating it (as
 * `TaskGraphService` does on first use) and every other task type are unaffected.
 */
@RegisterClass(BaseEntity, 'MJ: Task Types')
export class MJTaskTypeEntityServer extends MJTaskTypeEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // Also applied to ReplayOnly saves.
        if (options?.ReplayOnly && this.renamesWorkflowType()) {
            return this.refuse('update');
        }
        if (this.IsSaved && !this.bySystemUser()) {
            const byVariable = IsSetByTransactionVariable(this, ['Name']);
            const dirty = this.GetFieldByName('Name')?.Dirty === true;
            if (byVariable || (dirty && (await this.databaseMatchesWorkflowType(this.Name)))) {
                return this.refuse('update');
            }
        }
        return super.Save(options);
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (this.renamesWorkflowType()) {
            result.Errors.push(new ValidationErrorInfo('Name', WORKFLOW_TYPE_REFUSAL, this.Name, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.bySystemUser() && (this.isStoredWorkflowType() || (await this.databaseMatchesWorkflowType()))) {
            return this.refuse('delete');
        }
        return super.Delete(options);
    }

    /**
     * Whether this save renames a saved row from or to the workflow type's name, and the caller is not the system
     * user. Creating a new row with that name is not a rename.
     */
    private renamesWorkflowType(): boolean {
        const renames = this.GetFieldByName('Name')?.Dirty === true || IsSetByTransactionVariable(this, ['Name']);
        const toWorkflowType = this.IsSaved && IsWorkflowTaskTypeName(this.Name);
        return renames && (this.isStoredWorkflowType() || toWorkflowType) && !this.bySystemUser();
    }

    private isStoredWorkflowType(): boolean {
        return this.IsSaved && IsWorkflowTaskTypeName(this.GetFieldByName('Name')?.OldValue);
    }

    /** Whether the database reads this row's stored name, or `newName`, as the workflow type's name. True when it can't be read. */
    private async databaseMatchesWorkflowType(newName?: string): Promise<boolean> {
        const target = `'${EscapeSQLString(TASK_GRAPH_WORKFLOW_TYPE_NAME)}'`;
        const next = typeof newName === 'string' ? ` OR N'${EscapeSQLString(newName)}'=${target}` : '';
        const read = await new RunView(this.RunViewProviderToUse).RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Task Types',
                ExtraFilter: `ID='${EscapeSQLString(this.ID)}' AND (Name=${target}${next})`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
                BypassCache: true,
            },
            UserCache.Instance.GetSystemUser() ?? this.ContextCurrentUser,
        );
        return !read.Success || (read.Results?.length ?? 0) > 0;
    }

    private bySystemUser(): boolean {
        return WellKnownUserSource.Instance.IsSystemUser(this.ContextCurrentUser);
    }

    private refuse(type: 'update' | 'delete'): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = WORKFLOW_TYPE_REFUSAL;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
