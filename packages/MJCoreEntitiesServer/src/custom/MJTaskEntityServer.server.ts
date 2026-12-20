import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IRunViewProvider,
    RunView,
    TransactionVariable,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJTaskEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { TASK_GRAPH_WORKFLOW_TYPE_NAME, TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/** What a task row is to the task graph. */
export type TaskRowKind = 'Workflow' | 'WorkflowStep' | 'Other';

/** Fields of a workflow step that only the task graph writes. */
export const WORKFLOW_STEP_FIELDS: readonly string[] = [
    'InputPayload', 'OutputPayload', 'Name', 'Description', 'Status', 'UserID',
    'StepType', 'ActionID', 'AgentID', 'PromptID', 'ParentID', 'TypeID', 'Configuration',
];

/** Fields of a workflow (the parent row of a graph) that only the task graph writes. */
export const WORKFLOW_FIELDS: readonly string[] = [
    'InputPayload', 'OutputPayload', 'AgentRunID', 'AgentID', 'UserID', 'ConversationDetailID', 'TypeID',
    'EnvironmentID', 'StepType', 'ParentID', 'Configuration',
];

/** What the person a Pending Human step is assigned to may set when they complete or reject it: its status and its output. */
export const ASSIGNEE_SETTLE_FIELDS: readonly string[] = ['Status', 'OutputPayload'];

/** The statuses that person may move the step to: `Complete`, or `Failed` to reject it. */
const ASSIGNEE_SETTLE_STATUSES = ['Complete', 'Failed'];

/** `Configuration` keys anyone who may edit the row may change (the editor's node positions). */
const FREE_CONFIGURATION_KEYS = ['layout'];

/** Fields whose value, set by a transaction variable, decides which row is written or what it is. */
const SHAPE_VARIABLE_FIELDS = ['ID', 'TypeID', 'StepType'];

/** What a save was checked against: the row as stored (null for a new row) and as it will be written. */
export interface TaskSaveFacts {
    Stored: TaskRowKind | null;
    Next: TaskRowKind;
}

/** A save's facts, with the values they were read for. */
interface CheckedTaskSave {
    Facts: TaskSaveFacts;
    ParentID: unknown;
    TypeID: unknown;
    StepType: unknown;
    /** The one `Define` a transaction variable takes `ParentID` from, when it was checked as a plain task. */
    ParentDefine: TransactionVariable | null;
    /** Whether the row, as read from the database, is a Pending Human step its assignee (the caller) may settle. */
    AssigneeMaySettle: boolean;
}

/** The columns of a task the save checks read. */
interface StoredTaskRow {
    ParentID: string | null;
    TypeID: string;
    StepType: string | null;
    Status: string;
    UserID: string | null;
    AgentID: string | null;
    AgentRunID: string | null;
}

/** A refused save: the first field concerned, and why. */
export interface TaskSaveRefusalInfo {
    Field: string;
    Message: string;
}

/** True while the task-graph service or dispatcher is saving one of its own rows (`SaveAsTaskGraph`). */
export function IsTaskGraphWriteActive(): boolean {
    const scope = MJGlobal.Instance.GetGlobalObjectStore()[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as { getStore(): unknown } | undefined;
    return scope?.getStore() === true;
}

/**
 * What a row is: a workflow is a root task of the workflow type; a step is a child of a workflow, or a child
 * carrying a step type or the workflow type.
 */
export function ClassifyTaskRow(
    row: { ParentID: unknown; StepType: unknown; TypeID: unknown },
    workflowTypeID: string | null,
    parentIsWorkflow: boolean,
): TaskRowKind {
    const workflowType = workflowTypeID != null && typeof row.TypeID === 'string' && UUIDsEqual(row.TypeID, workflowTypeID);
    if (row.ParentID == null) {
        return workflowType ? 'Workflow' : 'Other';
    }
    return row.StepType != null || workflowType || parentIsWorkflow ? 'WorkflowStep' : 'Other';
}

/** Whether `Configuration` changed in anything but {@link FREE_CONFIGURATION_KEYS}. Unparseable JSON counts as changed. */
export function ProtectedConfigurationChanged(stored: string | null | undefined, next: string | null | undefined): boolean {
    const kept = (configuration: string | null | undefined): string | undefined => {
        if (!configuration) return '[]';
        try {
            const parsed: unknown = JSON.parse(configuration);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
            const record = parsed as Record<string, unknown>;
            const keys = Object.keys(record).filter((key) => !FREE_CONFIGURATION_KEYS.includes(key)).sort();
            return JSON.stringify(keys.map((key) => [key, record[key]]));
        } catch {
            return undefined;
        }
    };
    const before = kept(stored);
    const after = kept(next);
    return before === undefined || after === undefined || before !== after;
}

/** Why a save of a task outside the task graph is refused, or null when it may go ahead. */
export function TaskSaveRefusal(facts: TaskSaveFacts, changedFields: readonly string[]): TaskSaveRefusalInfo | null {
    const storedPlain = facts.Stored === null || facts.Stored === 'Other';
    if (storedPlain && facts.Next !== 'Other') {
        return {
            Field: facts.Next === 'Workflow' ? 'TypeID' : 'ParentID',
            Message: 'Workflows and workflow steps can only be created through the task graph.',
        };
    }
    const owned = facts.Stored === 'WorkflowStep' ? WORKFLOW_STEP_FIELDS : facts.Stored === 'Workflow' ? WORKFLOW_FIELDS : [];
    const refused = changedFields.filter((field) => owned.includes(field));
    if (refused.length === 0) {
        return null;
    }
    const what = facts.Stored === 'Workflow' ? 'a workflow' : 'a workflow step';
    return { Field: refused[0], Message: `${refused.join(', ')} of ${what} can only be changed through the task graph.` };
}

/** Whether two IDs (or nulls) are the same value; IDs compare case-insensitively. */
export function SameTaskValue(a: unknown, b: unknown): boolean {
    if (a == null || b == null) return a == null && b == null;
    return typeof a === 'string' && typeof b === 'string' ? UUIDsEqual(a, b) : a === b;
}

/** The workflow task type's ID (oldest first, as the dispatcher reads it), null when there is none, undefined when the read failed. */
export async function ReadWorkflowTypeID(provider: IRunViewProvider, user: UserInfo | undefined): Promise<string | null | undefined> {
    const read = await new RunView(provider).RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Task Types',
            ExtraFilter: `Name='${EscapeSQLString(TASK_GRAPH_WORKFLOW_TYPE_NAME)}'`,
            Fields: ['ID'],
            OrderBy: '__mj_CreatedAt ASC, ID ASC',
            ResultType: 'simple',
            MaxRows: 1,
            BypassCache: true,
        },
        UserCache.Instance.GetSystemUser() ?? user,
    );
    if (!read.Success) return undefined;
    return read.Results?.[0]?.ID ?? null;
}

/** Task `taskID` as stored, as `user` reads it; null when it cannot be read. */
async function readStoredTask(provider: IRunViewProvider, user: UserInfo | undefined, taskID: string): Promise<StoredTaskRow | null> {
    const read = await new RunView(provider).RunView<StoredTaskRow>(
        {
            EntityName: 'MJ: Tasks',
            ExtraFilter: `ID='${EscapeSQLString(taskID)}'`,
            Fields: ['ParentID', 'TypeID', 'StepType', 'Status', 'UserID', 'AgentID', 'AgentRunID'],
            ResultType: 'simple',
            MaxRows: 1,
            BypassCache: true,
        },
        user,
    );
    return (read.Success ? read.Results?.[0] : undefined) ?? null;
}

/** What task `taskID` is, as stored; null when it or the workflow type cannot be read. */
export async function ReadStoredTaskKind(provider: IRunViewProvider, user: UserInfo | undefined, taskID: string): Promise<TaskRowKind | null> {
    if (!IsValidUUID(taskID)) return null;
    const workflowTypeID = await ReadWorkflowTypeID(provider, user);
    if (workflowTypeID === undefined) return null;
    const row = await readStoredTask(provider, user, taskID);
    if (!row) return null;
    const parent = typeof row.ParentID === 'string' ? await readStoredTask(provider, user, row.ParentID) : null;
    if (typeof row.ParentID === 'string' && !parent) return null;
    const parentIsWorkflow = !!parent && workflowTypeID != null && parent.ParentID == null && UUIDsEqual(parent.TypeID, workflowTypeID);
    return ClassifyTaskRow(row, workflowTypeID, parentIsWorkflow);
}

/**
 * The `Define` a transaction variable sets `fieldName` of `row` from, when there is exactly one `Use` of that field
 * on the row and exactly one `Define` of its name, taken from the ID of another task in the group that was checked
 * as a plain task. Null otherwise.
 */
export function ProvenPlainTaskDefine(row: BaseEntity, fieldName: string): TransactionVariable | null {
    const key = (value: string) => value.trim().toLowerCase();
    const variables = row.TransactionGroup?.Variables ?? [];
    const uses = variables.filter((v) => v.EntityObject === row && v.Type === 'Use' && key(v.FieldName) === key(fieldName));
    const name = uses.length === 1 ? key(uses[0].Name) : '';
    if (!name) return null;
    const defines = variables.filter((v) => v.Type === 'Define' && key(v.Name) === name);
    if (defines.length !== 1) return null;
    const define = defines[0];
    const source: unknown = define.EntityObject;
    const plainSource = source !== row && source instanceof MJTaskEntityServer && source.IsCheckedPlainTask;
    return plainSource && key(define.FieldName) === 'id' ? define : null;
}

/**
 * Server-side `MJ: Tasks` entity. Workflows and their steps are written by the task graph
 * (`@memberjunction/task-graph`), which saves them inside `SaveAsTaskGraph`; any other save may not
 * create one, or change the fields the task graph owns ({@link WORKFLOW_STEP_FIELDS}, {@link WORKFLOW_FIELDS}).
 * Deleting one goes through `DeleteAsTaskGraph` in the same way. Other tasks are unaffected.
 *
 * One exception: the person a Pending Human step is assigned to may complete or reject it (its status and
 * output only) when its workflow has no agent and no agent run, since the task graph raises no request for
 * such a step. Decided from the step and workflow as read from the database.
 *
 * `Save()` reads what the row is before the base save validates, and the synchronous `Validate()` applies the
 * rule, so it also runs when a transaction variable sets a field at submit.
 */
@RegisterClass(BaseEntity, 'MJ: Tasks')
export class MJTaskEntityServer extends MJTaskEntity {
    /** What the save in progress (or this row's pending transaction-group write) was checked against. */
    private checked: CheckedTaskSave | undefined;

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.checked = undefined;
        if (IsTaskGraphWriteActive()) {
            return super.Save(options);
        }
        const checked = await this.resolveChecked();
        if (!checked) {
            return this.refuse('Could not read the task\'s workflow to check this save.');
        }
        this.checked = checked;
        try {
            // Also applied to ReplayOnly saves.
            const refusal = options?.ReplayOnly ? this.refusal(checked) : null;
            if (refusal) {
                return this.refuse(refusal.Message);
            }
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
        if (!checked || IsTaskGraphWriteActive()) {
            return result;
        }
        const refusal = this.refusal(checked);
        if (refusal) {
            result.Errors.push(new ValidationErrorInfo(refusal.Field, refusal.Message, null, ValidationErrorType.Failure));
            result.Success = false;
        }
        return result;
    }

    /** Workflows and workflow steps are deleted only through the task graph (`DeleteAsTaskGraph`). */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsTaskGraphWriteActive()) {
            return super.Delete(options);
        }
        const kind = typeof this.ID === 'string' ? await ReadStoredTaskKind(this.RunViewProviderToUse, this.ContextCurrentUser, this.ID) : null;
        if (kind === null) {
            return this.refuse('Could not read the task to check this delete.', 'delete');
        }
        if (kind !== 'Other') {
            return this.refuse('Workflows and workflow steps can only be deleted through the task graph.', 'delete');
        }
        return super.Delete(options);
    }

    /** Whether this row was checked, on its latest save, as a plain task that stays one. */
    public get IsCheckedPlainTask(): boolean {
        const facts = this.checked?.Facts;
        return !!facts && facts.Next === 'Other' && (facts.Stored === null || facts.Stored === 'Other');
    }

    private refusal(checked: CheckedTaskSave): TaskSaveRefusalInfo | null {
        if (IsSetByTransactionVariable(this, SHAPE_VARIABLE_FIELDS)) {
            return { Field: 'TypeID', Message: 'A task\'s ID, TypeID and StepType cannot be set from a transaction variable.' };
        }
        const changed = this.changedFields();
        const checkedFields = this.assigneeSettles(checked) ? changed.filter((field) => !ASSIGNEE_SETTLE_FIELDS.includes(field)) : changed;
        const refusal = TaskSaveRefusal(checked.Facts, checkedFields);
        if (refusal) {
            return refusal;
        }
        if (!this.stillAsChecked(checked)) {
            return { Field: 'ParentID', Message: 'The task\'s ParentID, TypeID or StepType changed after this save was checked.' };
        }
        return null;
    }

    /**
     * Whether this save is the assignee completing or rejecting their own Pending Human step (see
     * {@link CheckedTaskSave.AssigneeMaySettle}): it moves the status to `Complete` or `Failed` and sets neither
     * {@link ASSIGNEE_SETTLE_FIELDS} field from a transaction variable. Every other field it changes is still checked.
     */
    private assigneeSettles(checked: CheckedTaskSave): boolean {
        return checked.AssigneeMaySettle &&
            ASSIGNEE_SETTLE_STATUSES.includes(this.Status) &&
            !IsSetByTransactionVariable(this, ASSIGNEE_SETTLE_FIELDS);
    }

    /**
     * Whether ParentID, TypeID and StepType still hold what the save was checked for. A ParentID set by a
     * transaction variable must come from the same single plain-task `Define` that was checked.
     */
    private stillAsChecked(checked: CheckedTaskSave): boolean {
        const sameValue = SameTaskValue;
        if (!sameValue(this.TypeID, checked.TypeID) || this.StepType !== checked.StepType) {
            return false;
        }
        if (IsSetByTransactionVariable(this, ['ParentID'])) {
            const define = this.provenParentDefine();
            if (!define || define !== checked.ParentDefine) return false;
            return !define.IsProcessed || sameValue(this.ParentID, define.ProcessedValue);
        }
        return sameValue(this.ParentID, checked.ParentID);
    }

    /** Fields this save changes, including any a transaction variable will set. */
    private changedFields(): string[] {
        const fields = new Set([...WORKFLOW_STEP_FIELDS, ...WORKFLOW_FIELDS]);
        return [...fields].filter((field) => {
            if (IsSetByTransactionVariable(this, [field])) return true;
            if (!this.GetFieldByName(field)?.Dirty) return false;
            if (field !== 'Configuration' || !this.IsSaved) return true;
            return ProtectedConfigurationChanged(this.GetFieldByName('Configuration')?.OldValue as string | null, this.Configuration);
        });
    }

    /** The facts for this save, with the values they were read for, or null when they could not be read. */
    private async resolveChecked(): Promise<CheckedTaskSave | null> {
        const workflowTypeID = await this.readWorkflowTypeID();
        if (workflowTypeID === undefined) return null;
        const facts = await this.resolveFacts(workflowTypeID);
        const parentDefine = IsSetByTransactionVariable(this, ['ParentID']) ? this.provenParentDefine() : null;
        const settleCandidate = facts.Stored === 'WorkflowStep' && this.GetFieldByName('Status')?.Dirty === true;
        const assigneeMaySettle = settleCandidate ? await this.storedStepAwaitsCaller(workflowTypeID) : false;
        return {
            Facts: facts, ParentID: this.ParentID, TypeID: this.TypeID, StepType: this.StepType,
            ParentDefine: parentDefine, AssigneeMaySettle: assigneeMaySettle,
        };
    }

    /**
     * Whether this step, read from the database, is a Pending Human step assigned to the caller, in a workflow with
     * no agent and no agent run (one for which the task graph raises no request), and this save keeps what it is.
     */
    private async storedStepAwaitsCaller(workflowTypeID: string | null): Promise<boolean> {
        const user = this.ContextCurrentUser;
        if (!user || typeof this.ID !== 'string' || !IsValidUUID(this.ID) || workflowTypeID == null) return false;
        const step = await this.readTask(this.ID);
        const awaits = !!step && step.StepType === 'Human' && step.Status === 'Pending' && step.AgentID == null &&
            typeof step.UserID === 'string' && UUIDsEqual(step.UserID, user.ID) &&
            typeof step.ParentID === 'string' && IsValidUUID(step.ParentID);
        if (!step || !awaits || !this.keepsStored(step)) return false;
        const workflow = await this.readTask(step.ParentID as string);
        return !!workflow && workflow.ParentID == null && UUIDsEqual(workflow.TypeID, workflowTypeID) &&
            workflow.AgentID == null && workflow.AgentRunID == null;
    }

    /** Whether this row still carries the stored row's parent, step type, assignee and agent. */
    private keepsStored(step: StoredTaskRow): boolean {
        const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : typeof a === 'string' && typeof b === 'string' && UUIDsEqual(a, b));
        return same(this.ParentID, step.ParentID) && this.StepType === step.StepType && same(this.UserID, step.UserID) && same(this.AgentID, step.AgentID);
    }

    /** What the row is as stored and as it will be written. */
    private async resolveFacts(workflowTypeID: string | null): Promise<TaskSaveFacts> {
        const storedParent = this.stored('ParentID');
        const storedParentIsWorkflow = typeof storedParent === 'string' ? await this.isWorkflow(storedParent, workflowTypeID) : false;
        const stored = this.IsSaved
            ? ClassifyTaskRow({ ParentID: storedParent, StepType: this.stored('StepType'), TypeID: this.stored('TypeID') }, workflowTypeID, storedParentIsWorkflow)
            : null;
        // A parent set by a transaction variable is not on the row yet, but the row will have one.
        const nextParent = IsSetByTransactionVariable(this, ['ParentID']) ? 'transaction-variable' : this.ParentID;
        const next = ClassifyTaskRow(
            { ParentID: nextParent, StepType: this.StepType, TypeID: this.TypeID },
            workflowTypeID,
            await this.nextParentIsWorkflow(storedParent, storedParentIsWorkflow, workflowTypeID),
        );
        return { Stored: stored, Next: next };
    }

    /**
     * Whether the parent this save writes is a workflow. A parent set by a transaction variable counts as one
     * unless it is the ID of a task in the same group that was checked as a plain task.
     */
    private async nextParentIsWorkflow(storedParent: unknown, storedParentIsWorkflow: boolean, workflowTypeID: string | null): Promise<boolean> {
        if (IsSetByTransactionVariable(this, ['ParentID'])) {
            return this.provenParentDefine() === null;
        }
        const parent = this.ParentID;
        if (parent == null) return false;
        if (typeof storedParent === 'string' && UUIDsEqual(parent, storedParent)) return storedParentIsWorkflow;
        return this.isWorkflow(parent, workflowTypeID);
    }

    private provenParentDefine(): TransactionVariable | null {
        return ProvenPlainTaskDefine(this, 'ParentID');
    }

    /** Whether task `taskID` is a workflow. A row that cannot be read counts as one. */
    private async isWorkflow(taskID: string, workflowTypeID: string | null): Promise<boolean> {
        if (workflowTypeID == null) return false;
        if (!IsValidUUID(taskID)) return true;
        const row = await this.readTask(taskID);
        if (!row) return true;
        return row.ParentID == null && UUIDsEqual(row.TypeID, workflowTypeID);
    }

    private readTask(taskID: string): Promise<StoredTaskRow | null> {
        return readStoredTask(this.RunViewProviderToUse, this.ContextCurrentUser, taskID);
    }

    private readWorkflowTypeID(): Promise<string | null | undefined> {
        return ReadWorkflowTypeID(this.RunViewProviderToUse, this.ContextCurrentUser);
    }

    private stored(field: string): unknown {
        return this.IsSaved ? this.GetFieldByName(field)?.OldValue : null;
    }

    private refuse(message: string, type: 'create' | 'update' | 'delete' = this.IsSaved ? 'update' : 'create'): boolean {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
