import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    TransactionVariable,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJTaskDependencyEntity } from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { IsTaskGraphWriteActive, ProvenPlainTaskDefine, ReadStoredTaskKind, SameTaskValue } from './MJTaskEntityServer.server';

const WORKFLOW_DEPENDENCY_REFUSAL = "A workflow step's dependencies can only be created, changed or deleted through the task graph.";

/** The `TaskID` a save was checked for: its value, or the single proven `Define` a transaction variable takes it from. */
interface CheckedDependencySave {
    TaskID: unknown;
    TaskDefine: TransactionVariable | null;
}

/**
 * Server-side `MJ: Task Dependencies` entity. An edge whose `TaskID` (as stored, or as the write leaves it) is a
 * workflow or workflow step is created, changed or deleted only by the task graph (`SaveAsTaskGraph`,
 * `DeleteAsTaskGraph`). Edges of other tasks, a plain task depending on a step included, are unaffected.
 *
 * `Save()` checks the edge before the base save validates; the synchronous `Validate()` checks that `TaskID` still
 * holds what was checked, so it also runs when a transaction variable sets it at submit.
 */
@RegisterClass(BaseEntity, 'MJ: Task Dependencies')
export class MJTaskDependencyEntityServer extends MJTaskDependencyEntity {
    /** What the save in progress (or this row's pending transaction-group write) was checked for. */
    private checked: CheckedDependencySave | undefined;

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.checked = undefined;
        if (IsTaskGraphWriteActive()) {
            return super.Save(options);
        }
        const taskFromVariable = IsSetByTransactionVariable(this, ['TaskID']);
        const taskDefine = taskFromVariable ? ProvenPlainTaskDefine(this, 'TaskID') : null;
        if (taskFromVariable && !taskDefine) {
            return this.refuse(this.IsSaved ? 'update' : 'create');
        }
        const ends = [this.IsSaved ? this.GetFieldByName('TaskID')?.OldValue : null, taskFromVariable ? null : this.TaskID];
        if (await this.touchesWorkflow(ends)) {
            return this.refuse(this.IsSaved ? 'update' : 'create');
        }
        this.checked = { TaskID: this.TaskID, TaskDefine: taskDefine };
        try {
            return await super.Save(options);
        } finally {
            // Kept only while a transaction group still has to submit this row.
            if (!this.TransactionGroup) {
                this.checked = undefined;
            }
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const checked = this.checked;
        if (!checked || IsTaskGraphWriteActive() || this.stillAsChecked(checked)) {
            return result;
        }
        result.Errors.push(new ValidationErrorInfo('TaskID', WORKFLOW_DEPENDENCY_REFUSAL, this.TaskID, ValidationErrorType.Failure));
        result.Success = false;
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!IsTaskGraphWriteActive()) {
            const ends = [this.GetFieldByName('TaskID')?.OldValue, this.TaskID];
            if (await this.touchesWorkflow(ends)) {
                return this.refuse('delete');
            }
        }
        return super.Delete(options);
    }

    /** Whether `TaskID` still holds what the save was checked for. */
    private stillAsChecked(checked: CheckedDependencySave): boolean {
        if (!IsSetByTransactionVariable(this, ['TaskID'])) {
            return checked.TaskDefine === null && SameTaskValue(this.TaskID, checked.TaskID);
        }
        const define = ProvenPlainTaskDefine(this, 'TaskID');
        if (!define || define !== checked.TaskDefine) return false;
        return !define.IsProcessed || SameTaskValue(this.TaskID, define.ProcessedValue);
    }

    /** Whether any of the given task IDs is a workflow or workflow step. A task that cannot be read counts as one. */
    private async touchesWorkflow(taskIDs: unknown[]): Promise<boolean> {
        const ids = taskIDs.filter((id): id is string => typeof id === 'string' && id.length > 0);
        for (const id of ids) {
            const kind = await ReadStoredTaskKind(this.RunViewProviderToUse, this.ContextCurrentUser, id);
            if (kind !== 'Other') return true;
        }
        return false;
    }

    private refuse(type: 'create' | 'update' | 'delete'): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = WORKFLOW_DEPENDENCY_REFUSAL;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
