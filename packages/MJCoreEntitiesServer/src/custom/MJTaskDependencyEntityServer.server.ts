import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    ServerOperationScopeManager,
    TransactionGroupBase,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJTaskDependencyEntity } from '@memberjunction/core-entities';
import { TASK_GRAPH_RUNTIME_SECURITY_OPERATION } from '@memberjunction/ai-core-plus';
import {
    FindProcessedDefineVariableForGroup,
    HasResolvedUseVariableForGroup,
    IsWorkflowStepTask,
    MJTaskEntityServer,
    ResolveWorkflowTaskTypeID,
} from './MJTaskEntityServer.server';

const WORKFLOW_DEPENDENCY_REFUSAL_MESSAGE =
    "A workflow's dependencies are written only by the task-graph service: they decide when its steps run and what they read.";

/**
 * The `TaskID` values verified by {@link MJTaskDependencyEntityServer.Save}, held per enlisted
 * `TransactionGroup` until `Submit()` re-runs synchronous `Validate()` after variables apply.
 */
interface DeferredDependencyCheck {
    VerifiedTaskID: string | null;
    StoredTaskID: string | null;
    TransactionGroup: TransactionGroupBase | null;
}

/**
 * Server-side `MJ: Task Dependencies` entity: a workflow's edges are the task-graph service's.
 *
 * An edge decides when a step may run and what it reads: deleting the one into a send step would release it without
 * the approval step before it, and adding one would hand a step another's output. So an edge that gates a workflow
 * step, before or after the write, is created, changed or deleted only inside the dispatcher's runtime-security scope
 * ({@link TASK_GRAPH_RUNTIME_SECURITY_OPERATION}), where the task-graph service writes a graph's edges. An edge that gates no
 * workflow step, an ordinary task waiting on one included, is left alone.
 */
@RegisterClass(BaseEntity, 'MJ: Task Dependencies')
export class MJTaskDependencyEntityServer extends MJTaskDependencyEntity {
    private inFlightCheck: DeferredDependencyCheck | undefined;
    private readonly enlistedGroups = new Set<WeakRef<TransactionGroupBase>>();
    private readonly enlistedChecks = new WeakMap<TransactionGroupBase, DeferredDependencyCheck>();

    /** Validate() holds security rules, so re-run it after transaction variables are applied. */
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const preSaveGroup = this.TransactionGroup ?? null;
        const previousInFlight = this.inFlightCheck;
        let check: DeferredDependencyCheck | undefined;
        try {
            if (!this.inDispatcherScope()) {
                if (await this.touchesWorkflowStep()) {
                    return this.refuse(this.IsSaved ? 'update' : 'create');
                }
                const field = this.GetFieldByName('TaskID');
                const verifiedTaskID = typeof field?.Value === 'string' && field.Value ? field.Value : null;
                const storedTaskID = this.IsSaved && typeof field?.OldValue === 'string' && field.OldValue ? field.OldValue : null;
                check = {
                    VerifiedTaskID: verifiedTaskID,
                    StoredTaskID: storedTaskID,
                    TransactionGroup: preSaveGroup,
                };
                this.inFlightCheck = check;
            } else {
                this.inFlightCheck = undefined;
            }
            const saved = await super.Save(options);
            if (saved) {
                this.recordEnlistedGroupCheck(preSaveGroup, check);
                if (this.TransactionGroup && this.TransactionGroup !== preSaveGroup) {
                    this.recordEnlistedGroupCheck(this.TransactionGroup, check);
                }
            }
            return saved;
        } finally {
            this.inFlightCheck = previousInFlight;
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (this.inDispatcherScope()) {
            return result;
        }
        const { Check: deferred, Group: group } = this.resolveActiveCheckContext();
        const mustVerifyTaskID = deferred != null || HasResolvedUseVariableForGroup(this, group, ['TaskID']);
        if (!mustVerifyTaskID) {
            return result;
        }
        const currentTaskID = this.GetFieldByName('TaskID')?.Value;
        if (typeof currentTaskID !== 'string' || !currentTaskID) {
            return result;
        }
        const verifiedInSave = deferred != null && (
            (deferred.VerifiedTaskID != null && UUIDsEqual(currentTaskID, deferred.VerifiedTaskID)) ||
            (deferred.StoredTaskID != null && UUIDsEqual(currentTaskID, deferred.StoredTaskID))
        );
        if (!verifiedInSave && !this.isProvenNonWorkflowGroupTask(currentTaskID, group)) {
            result.Errors.push(new ValidationErrorInfo('TaskID', WORKFLOW_DEPENDENCY_REFUSAL_MESSAGE, currentTaskID, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.inDispatcherScope() && (await this.touchesWorkflowStep())) {
            return this.refuse('delete');
        }
        return super.Delete(options);
    }

    private recordEnlistedGroupCheck(group: TransactionGroupBase | null | undefined, check: DeferredDependencyCheck | undefined): void {
        if (!group || group.Status === 'Complete') {
            return;
        }
        let tracked = false;
        for (const ref of this.enlistedGroups) {
            const existing = ref.deref();
            if (!existing || existing.Status === 'Complete') {
                this.enlistedGroups.delete(ref);
            } else if (existing === group) {
                tracked = true;
            }
        }
        if (!tracked) {
            this.enlistedGroups.add(new WeakRef(group));
        }
        if (check) {
            this.enlistedChecks.set(group, { ...check, TransactionGroup: group });
        }
    }

    private resolveActiveCheckContext(): { Check: DeferredDependencyCheck | undefined; Group: TransactionGroupBase | null } {
        if (this.inFlightCheck) {
            return {
                Check: this.inFlightCheck,
                Group: this.inFlightCheck.TransactionGroup ?? this.TransactionGroup ?? null,
            };
        }
        const candidates: TransactionGroupBase[] = [];
        for (const ref of this.enlistedGroups) {
            const group = ref.deref();
            if (!group || group.Status === 'Complete') {
                this.enlistedGroups.delete(ref);
                if (group) {
                    this.enlistedChecks.delete(group);
                }
            } else if (group.Status !== 'Failed') {
                candidates.push(group);
            }
        }
        if (this.TransactionGroup && this.TransactionGroup.Status !== 'Complete' && this.TransactionGroup.Status !== 'Failed' &&
            !candidates.includes(this.TransactionGroup)) {
            candidates.push(this.TransactionGroup);
        }
        const inProgress = candidates.filter((g) => g.Status === 'In Progress');
        const activeGroup =
            inProgress.find((g) => HasResolvedUseVariableForGroup(this, g, ['TaskID'])) ??
            inProgress[0] ??
            candidates.find((g) => HasResolvedUseVariableForGroup(this, g, ['TaskID'])) ??
            null;
        if (!activeGroup) {
            return { Check: undefined, Group: null };
        }
        return { Check: this.enlistedChecks.get(activeGroup), Group: activeGroup };
    }

    /**
     * True only when `taskID` was supplied by a processed `'Define'` variable on the `ID` of an
     * `MJTaskEntityServer` in `group` whose own resolved facts prove it is not a workflow step.
     */
    private isProvenNonWorkflowGroupTask(taskID: string, group: TransactionGroupBase | null): boolean {
        if (!group) {
            return false;
        }
        const defineVar = FindProcessedDefineVariableForGroup(this, group, 'TaskID');
        if (!defineVar || defineVar.FieldName.trim().toLowerCase() !== 'id') {
            return false;
        }
        if (typeof defineVar.ProcessedValue !== 'string' || !UUIDsEqual(defineVar.ProcessedValue, taskID)) {
            return false;
        }
        const source = defineVar.EntityObject;
        if (!(source instanceof MJTaskEntityServer)) {
            return false;
        }
        return source.IsProvenNonWorkflowStepForGroup(group);
    }

    /**
     * Whether the edge gates a step of a workflow: its `TaskID`, as stored or as this write leaves it, is one. That is the
     * end the dispatcher reads (a step's prerequisites); an ordinary task waiting on a step changes nothing it runs.
     */
    private async touchesWorkflowStep(): Promise<boolean> {
        const ends = new Set<string>();
        const entityField = this.GetFieldByName('TaskID');
        for (const value of [entityField?.Value, this.IsSaved ? entityField?.OldValue : undefined]) {
            if (typeof value === 'string' && value) ends.add(value.toUpperCase());
        }
        if (ends.size === 0) return false;
        const provider = this.RunViewProviderToUse;
        const user = this.ContextCurrentUser;
        const workflowTypeID = await ResolveWorkflowTaskTypeID(provider, user);
        for (const taskID of ends) {
            if (await IsWorkflowStepTask(provider, user, taskID, workflowTypeID)) return true;
        }
        return false;
    }

    private refuse(type: 'create' | 'update' | 'delete'): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = WORKFLOW_DEPENDENCY_REFUSAL_MESSAGE;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.ResultHistory.push(result);
        return false;
    }

    /** Whether this write runs inside the dispatcher's runtime-security scope, bound to its user. */
    private inDispatcherScope(): boolean {
        return this.ContextCurrentUser != null && ServerOperationScopeManager.Instance.IsOperationActive(
            [TASK_GRAPH_RUNTIME_SECURITY_OPERATION], 'MJ: Task Dependencies', this.ContextCurrentUser,
        );
    }
}
