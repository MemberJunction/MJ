/**
 * Unit tests for `MJTaskEntityServer`: saves of workflow rows outside the task graph.
 *
 * The generated base is mocked to a settable stub whose `Save()` runs `Validate()` except for a `ReplayOnly` save, as
 * `BaseEntity.Save()` does.
 * The task graph's scope is entered the way `SaveAsTaskGraph` (`@memberjunction/task-graph`) enters it: an
 * `AsyncLocalStorage` in the global object store under `TASK_GRAPH_WRITE_SCOPE_STORE_KEY`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

const WORKFLOW_TYPE = '11111111-1111-1111-1111-111111111111';
const OTHER_TYPE = '22222222-2222-2222-2222-222222222222';
const WORKFLOW = '33333333-3333-3333-3333-333333333333';
const PLAIN_PARENT = '44444444-4444-4444-4444-444444444444';
const HUMAN_STEP = '66666666-6666-4666-8666-666666666666';
const ASSIGNEE = { ID: '77777777-7777-4777-8777-777777777777' };
const SOMEONE_ELSE = { ID: '88888888-8888-4888-8888-888888888888' };

/** Stored task rows the task lookups read, by ID. */
const storedTasks = new Map<string, Record<string, unknown>>();
let workflowTypeExists = true;
let typeReadFails = false;
/** The parameters of every task type lookup. */
const typeLookups: Record<string, unknown>[] = [];

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class StubRunView {
        public async RunView(params: { EntityName: string; ExtraFilter: string }) {
            if (params.EntityName === 'MJ: Task Types') {
                typeLookups.push(params);
                if (typeReadFails) return { Success: false, Results: [] };
                return { Success: true, Results: workflowTypeExists ? [{ ID: WORKFLOW_TYPE }] : [] };
            }
            const id = /ID='([^']+)'/.exec(params.ExtraFilter)?.[1] ?? '';
            const row = storedTasks.get(id);
            return { Success: true, Results: row ? [row] : [] };
        }
    }
    return { ...actual, RunView: StubRunView };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => ({ ID: 'system' }) } },
}));

type Field = { Dirty: boolean; OldValue?: unknown; Value?: unknown };

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    /** Minimal stand-in for the generated MJTaskEntity. */
    class StubTaskEntity {
        public IsSaved = true;
        public ContextCurrentUser: unknown = { ID: 'user-1' };
        public TransactionGroup: unknown = null;
        public RunViewProviderToUse: unknown = null;
        public Fields = new Map<string, Field>();
        public Results: { Success: boolean; Message: string }[] = [];
        public Written = false;
        public Deleted = false;
        private value(name: string): unknown {
            return this.Fields.get(name)?.Value ?? null;
        }
        public get ID() { return this.value('ID'); }
        public get ParentID() { return this.value('ParentID'); }
        public get TypeID() { return this.value('TypeID'); }
        public get StepType() { return this.value('StepType'); }
        public get Status() { return this.value('Status'); }
        public get UserID() { return this.value('UserID'); }
        public get AgentID() { return this.value('AgentID'); }
        public get Configuration() { return this.value('Configuration'); }
        public GetFieldByName(name: string): Field | null {
            return this.Fields.get(name) ?? null;
        }
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public RegisterResultHistoryEntry(result: { Success: boolean; Message: string }): void {
            this.Results.push(result);
        }
        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            if (options?.ReplayOnly) {
                this.Written = true;
                return true;
            }
            const result = this.Validate();
            if (!result.Success) {
                this.Results.push({ Success: false, Message: JSON.stringify(result.Errors) });
                return false;
            }
            this.Written = true;
            return true;
        }
        public async Delete(): Promise<boolean> {
            this.Deleted = true;
            return true;
        }
    }
    return { ...actual, MJTaskEntity: StubTaskEntity };
});

import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { MJGlobal } from '@memberjunction/global';
import { MJTaskEntityServer, WORKFLOW_FIELDS, WORKFLOW_STEP_FIELDS } from '../custom/MJTaskEntityServer.server';

type Stub = {
    IsSaved: boolean;
    ContextCurrentUser: unknown;
    TransactionGroup: unknown;
    Fields: Map<string, Field>;
    Results: { Success: boolean; Message: string }[];
    Written: boolean;
};

/** A task row: stored values, then the fields this save changes. */
function task(stored: Record<string, unknown>, changes: Record<string, unknown> = {}, saved = true): MJTaskEntityServer {
    const entity = new MJTaskEntityServer();
    const stub = entity as unknown as Stub;
    stub.IsSaved = saved;
    const names = new Set(['ID', 'Status', 'AgentID', 'PercentComplete', 'DueAt', ...WORKFLOW_STEP_FIELDS, ...WORKFLOW_FIELDS]);
    for (const name of names) {
        const old = stored[name] ?? null;
        const changed = name in changes;
        stub.Fields.set(name, { Dirty: changed, OldValue: old, Value: changed ? changes[name] : old });
    }
    return entity;
}

const step = (changes: Record<string, unknown>) =>
    task({ ParentID: WORKFLOW, TypeID: WORKFLOW_TYPE, StepType: 'Action', Status: 'Failed', ActionID: 'a1' }, changes);

/** Runs `work` as the task graph does when it saves its own rows. */
function asTaskGraph<T>(work: () => Promise<T>): Promise<T> {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] ??= new AsyncLocalStorage<true>();
    return (store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as AsyncLocalStorage<true>).run(true, work);
}

beforeEach(() => {
    workflowTypeExists = true;
    typeReadFails = false;
    typeLookups.length = 0;
    storedTasks.clear();
    storedTasks.set(WORKFLOW, { ParentID: null, TypeID: WORKFLOW_TYPE, AgentID: null, AgentRunID: null });
    storedTasks.set(PLAIN_PARENT, { ParentID: null, TypeID: OTHER_TYPE });
});

/** The fields each list must hold, written out so that dropping one from the code fails a test. */
const EXPECTED_STEP_FIELDS = [
    'InputPayload', 'OutputPayload', 'Name', 'Description', 'Status', 'UserID',
    'StepType', 'ActionID', 'AgentID', 'PromptID', 'ParentID', 'TypeID', 'Configuration',
];
const EXPECTED_WORKFLOW_FIELDS = [
    'InputPayload', 'OutputPayload', 'AgentRunID', 'AgentID', 'UserID', 'ConversationDetailID', 'TypeID',
    'EnvironmentID', 'StepType', 'ParentID', 'Configuration',
];

/** A value for `field` that differs from any stored fixture value. */
function changedValue(field: string): unknown {
    const values: Record<string, unknown> = {
        ParentID: PLAIN_PARENT,
        TypeID: OTHER_TYPE,
        StepType: 'Agent',
        Status: 'Pending',
        Configuration: '{"action":{"params":{}}}',
    };
    return field in values ? values[field] : `${field}-changed`;
}

describe('MJTaskEntityServer: workflow step fields', () => {
    it('lists exactly the expected step fields', () => {
        expect([...WORKFLOW_STEP_FIELDS].sort()).toEqual([...EXPECTED_STEP_FIELDS].sort());
    });

    it.each(EXPECTED_STEP_FIELDS)('refuses a plain save that changes %s', async (field) => {
        const entity = step({ [field]: changedValue(field) });
        expect(await entity.Save()).toBe(false);
        expect((entity as unknown as Stub).Written).toBe(false);
        expect(JSON.stringify((entity as unknown as Stub).Results)).toContain(`${field} of a workflow step`);
    });

    it('counts a child as a step by its step type alone, or by the workflow type alone', async () => {
        expect(await task({ ParentID: PLAIN_PARENT, TypeID: OTHER_TYPE, StepType: 'Action', Status: 'Failed' }, { Status: 'Pending' }).Save()).toBe(false);
        expect(await task({ ParentID: PLAIN_PARENT, TypeID: WORKFLOW_TYPE, Status: 'Failed' }, { Status: 'Pending' }).Save()).toBe(false);
    });

    it('refuses a step of a workflow identified only by its parent', async () => {
        const entity = task({ ParentID: WORKFLOW, TypeID: OTHER_TYPE, Status: 'Failed' }, { Status: 'Pending' });
        expect(await entity.Save()).toBe(false);
    });

    it('refuses a ReplayOnly save as well', async () => {
        const entity = step({ Status: 'Pending' });
        expect(await entity.Save({ ReplayOnly: true } as never)).toBe(false);
        expect((entity as unknown as Stub).Written).toBe(false);
    });

    it('accepts the same change saved through the task graph', async () => {
        const entity = step({ Status: 'Pending', InputPayload: '{"x":1}', ActionID: 'a2' });
        expect(await asTaskGraph(() => entity.Save())).toBe(true);
        expect((entity as unknown as Stub).Written).toBe(true);
    });

    it('accepts changes to other fields of a step, and to the layout key of its Configuration', async () => {
        expect(await step({ PercentComplete: 50, DueAt: new Date() }).Save()).toBe(true);
        const laidOut = task(
            { ParentID: WORKFLOW, StepType: 'Action', Configuration: '{"action":{"id":"a1"}}' },
            { Configuration: '{"action":{"id":"a1"},"layout":{"x":10,"y":20}}' },
        );
        expect(await laidOut.Save()).toBe(true);
    });
});

describe('MJTaskEntityServer: workflows', () => {
    const workflow = (changes: Record<string, unknown>) => task({ ParentID: null, TypeID: WORKFLOW_TYPE, Status: 'In Progress' }, changes);

    it('lists exactly the expected workflow fields', () => {
        expect([...WORKFLOW_FIELDS].sort()).toEqual([...EXPECTED_WORKFLOW_FIELDS].sort());
    });

    it.each(EXPECTED_WORKFLOW_FIELDS)('refuses a plain save that changes %s of a workflow', async (field) => {
        const entity = workflow({ [field]: changedValue(field) });
        expect(await entity.Save()).toBe(false);
        expect(JSON.stringify((entity as unknown as Stub).Results)).toContain(`${field} of a workflow can`);
    });

    it('accepts other fields of a workflow, and the InputPayload through the task graph', async () => {
        expect(await workflow({ PercentComplete: 10 }).Save()).toBe(true);
        expect(await asTaskGraph(() => workflow({ InputPayload: '{}' }).Save())).toBe(true);
    });

    it('refuses creating a workflow, a step under one, or moving a task into one', async () => {
        expect(await task({}, { TypeID: WORKFLOW_TYPE }, false).Save()).toBe(false);
        expect(await task({}, { ParentID: WORKFLOW, TypeID: OTHER_TYPE }, false).Save()).toBe(false);
        expect(await task({ ParentID: PLAIN_PARENT, TypeID: OTHER_TYPE }, { ParentID: WORKFLOW }).Save()).toBe(false);
        expect(await task({ ParentID: null, TypeID: OTHER_TYPE }, { TypeID: WORKFLOW_TYPE }).Save()).toBe(false);
    });

    it('accepts creating them through the task graph', async () => {
        expect(await asTaskGraph(() => task({}, { TypeID: WORKFLOW_TYPE }, false).Save())).toBe(true);
        expect(await asTaskGraph(() => task({}, { ParentID: WORKFLOW, StepType: 'Action' }, false).Save())).toBe(true);
    });

    it('refuses a root task of the workflow type that carries a step type', async () => {
        expect(await task({}, { TypeID: WORKFLOW_TYPE, StepType: 'Action' }, false).Save()).toBe(false);
        expect(await task({ ParentID: null, TypeID: WORKFLOW_TYPE, StepType: 'Action' }, { InputPayload: '{}' }).Save()).toBe(false);
    });

    it('refuses a task whose parent cannot be read', async () => {
        expect(await task({}, { ParentID: '55555555-5555-5555-5555-555555555555', TypeID: OTHER_TYPE }, false).Save()).toBe(false);
    });
});

describe('MJTaskEntityServer: other tasks', () => {
    it('accepts any change to a task outside a workflow', async () => {
        const entity = task({ ParentID: PLAIN_PARENT, TypeID: OTHER_TYPE, Status: 'Pending' }, { Status: 'Complete', InputPayload: '{}' });
        expect(await entity.Save()).toBe(true);
        expect(await task({}, { ParentID: PLAIN_PARENT, TypeID: OTHER_TYPE }, false).Save()).toBe(true);
    });

    it('accepts a child task with no step type when no workflow type exists yet', async () => {
        workflowTypeExists = false;
        expect(await task({ ParentID: WORKFLOW, TypeID: OTHER_TYPE, Status: 'Failed' }, { Status: 'Pending' }).Save()).toBe(true);
    });
});

describe('MJTaskEntityServer: transaction variables', () => {
    type Variable = { EntityObject: object; Type: 'Define' | 'Use'; Name: string; FieldName: string; IsProcessed?: boolean; ProcessedValue?: unknown };

    /** A group in which `target`'s `field` is set from `source`'s `ID`. */
    function group(target: object, field: string, source: object): { Variables: Variable[] } {
        return {
            Variables: [
                { EntityObject: source, Type: 'Define', Name: 'v', FieldName: 'ID' },
                { EntityObject: target, Type: 'Use', Name: 'v', FieldName: field },
            ],
        };
    }

    /** A new plain task, saved (and so checked) in a transaction group. */
    async function plainGroupTask(): Promise<MJTaskEntityServer> {
        const entity = task({}, { TypeID: OTHER_TYPE }, false);
        (entity as unknown as Stub).TransactionGroup = { Variables: [] };
        expect(await entity.Save()).toBe(true);
        return entity;
    }

    /** Sets `ParentID` as `SetEntityValuesFromVariables` does at submit, then runs the sync check it runs. */
    function substituteParent(entity: MJTaskEntityServer, value: string): boolean {
        (entity as unknown as Stub).Fields.set('ParentID', { Dirty: true, OldValue: null, Value: value });
        return entity.Validate().Success;
    }

    it('refuses a step field set from a variable', async () => {
        const entity = step({});
        (entity as unknown as Stub).TransactionGroup = group(entity, 'Status', {});
        expect(await entity.Save()).toBe(false);
    });

    it.each(['ID', 'TypeID', 'StepType'])('refuses %s set from a variable', async (field) => {
        const entity = task({}, { TypeID: OTHER_TYPE }, false);
        (entity as unknown as Stub).TransactionGroup = group(entity, field, {});
        expect(await entity.Save()).toBe(false);
        expect(JSON.stringify((entity as unknown as Stub).Results)).toContain('cannot be set from a transaction variable');
    });

    it('refuses a parent set from anything but a task checked as a plain task, as creating a step', async () => {
        const entity = task({}, { TypeID: OTHER_TYPE }, false);
        (entity as unknown as Stub).TransactionGroup = group(entity, 'ParentID', {});
        expect(await entity.Save()).toBe(false);
        expect(JSON.stringify((entity as unknown as Stub).Results)).toContain('can only be created through the task graph');
    });

    it('accepts a plain sub-task whose parent is a new plain task in the same group', async () => {
        const parent = await plainGroupTask();
        const child = task({}, { TypeID: OTHER_TYPE }, false);
        (child as unknown as Stub).TransactionGroup = group(child, 'ParentID', parent);
        expect(await child.Save()).toBe(true);
    });

    it('refuses a second Use of ParentID on the same task', async () => {
        const parent = await plainGroupTask();
        const child = task({}, { TypeID: OTHER_TYPE }, false);
        const tg = group(child, 'ParentID', parent);
        tg.Variables.push({ EntityObject: {}, Type: 'Define', Name: 'w', FieldName: 'ID' });
        tg.Variables.push({ EntityObject: child, Type: 'Use', Name: 'w', FieldName: 'ParentID' });
        (child as unknown as Stub).TransactionGroup = tg;
        expect(await child.Save()).toBe(false);
        expect(JSON.stringify((child as unknown as Stub).Results)).toContain('can only be created through the task graph');
    });

    it('refuses a second Define of the name ParentID is taken from', async () => {
        const parent = await plainGroupTask();
        const child = task({}, { TypeID: OTHER_TYPE }, false);
        const tg = group(child, 'ParentID', parent);
        tg.Variables.push({ EntityObject: {}, Type: 'Define', Name: 'v', FieldName: 'ID' });
        (child as unknown as Stub).TransactionGroup = tg;
        expect(await child.Save()).toBe(false);
    });

    it('accepts the checked parent at submit, and refuses any other value', async () => {
        const parent = await plainGroupTask();
        const child = task({}, { TypeID: OTHER_TYPE }, false);
        const tg = group(child, 'ParentID', parent);
        (child as unknown as Stub).TransactionGroup = tg;
        expect(await child.Save()).toBe(true);
        Object.assign(tg.Variables[0], { IsProcessed: true, ProcessedValue: PLAIN_PARENT });
        expect(substituteParent(child, PLAIN_PARENT)).toBe(true);
        expect(substituteParent(child, WORKFLOW)).toBe(false);
    });

    it('refuses a ParentID variable added after the save was checked', async () => {
        const parent = await plainGroupTask();
        const child = task({}, { TypeID: OTHER_TYPE }, false);
        const tg: { Variables: Variable[] } = { Variables: [] };
        (child as unknown as Stub).TransactionGroup = tg;
        expect(await child.Save()).toBe(true);
        tg.Variables.push(...group(child, 'ParentID', parent).Variables);
        tg.Variables[0].IsProcessed = true;
        tg.Variables[0].ProcessedValue = WORKFLOW;
        expect(substituteParent(child, WORKFLOW)).toBe(false);
    });
});

describe('MJTaskEntityServer: the assignee settling a Human step', () => {
    const humanStep = { ID: HUMAN_STEP, ParentID: WORKFLOW, TypeID: WORKFLOW_TYPE, StepType: 'Human', Status: 'Pending', UserID: ASSIGNEE.ID, AgentID: null };

    /** The stored Human step, saved by `user` with `changes`; `stored` overrides the stored row (both the loaded and the database copy). */
    function settle(changes: Record<string, unknown>, user: { ID: string } = ASSIGNEE, stored: Record<string, unknown> = {}): MJTaskEntityServer {
        const row = { ...humanStep, ...stored };
        storedTasks.set(HUMAN_STEP, row);
        const entity = task(row, changes);
        (entity as unknown as Stub).ContextCurrentUser = user;
        return entity;
    }

    const complete = { Status: 'Complete', OutputPayload: '{"approved":true}' };

    it('lets the assignee complete or reject their own Pending Human step', async () => {
        const completed = settle(complete);
        expect(await completed.Save()).toBe(true);
        expect((completed as unknown as Stub).Written).toBe(true);
        expect(await settle({ Status: 'Failed' }).Save()).toBe(true);
    });

    it('refuses anyone but the assignee', async () => {
        expect(await settle(complete, SOMEONE_ELSE).Save()).toBe(false);
    });

    it('refuses moving the step to any other status', async () => {
        expect(await settle({ Status: 'In Progress' }).Save()).toBe(false);
        expect(await settle({ OutputPayload: '{}' }).Save()).toBe(false);
    });

    it.each(EXPECTED_STEP_FIELDS.filter((field) => field !== 'Status' && field !== 'OutputPayload'))(
        'refuses the assignee changing %s in the same save',
        async (field) => {
            expect(await settle({ ...complete, [field]: changedValue(field) }).Save()).toBe(false);
        },
    );

    it.each(['Skipped', 'Cancelled', 'Blocked', 'Failed', 'In Progress', 'Complete'])('refuses a step stored as %s', async (status) => {
        expect(await settle({ Status: status === 'Complete' ? 'Failed' : 'Complete' }, ASSIGNEE, { Status: status }).Save()).toBe(false);
    });

    it('refuses a step that is not a Human step, or that has an agent', async () => {
        expect(await settle(complete, ASSIGNEE, { StepType: 'Action' }).Save()).toBe(false);
        expect(await settle(complete, ASSIGNEE, { AgentID: '99999999-9999-4999-8999-999999999999' }).Save()).toBe(false);
    });

    it('refuses a step whose workflow has an agent run or an agent', async () => {
        storedTasks.set(WORKFLOW, { ParentID: null, TypeID: WORKFLOW_TYPE, AgentID: null, AgentRunID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
        expect(await settle(complete).Save()).toBe(false);
        storedTasks.set(WORKFLOW, { ParentID: null, TypeID: WORKFLOW_TYPE, AgentID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', AgentRunID: null });
        expect(await settle(complete).Save()).toBe(false);
    });

    it('refuses a Human step whose parent is not a workflow', async () => {
        expect(await settle(complete, ASSIGNEE, { ParentID: PLAIN_PARENT }).Save()).toBe(false);
        storedTasks.set(WORKFLOW, { ParentID: PLAIN_PARENT, TypeID: WORKFLOW_TYPE, AgentID: null, AgentRunID: null });
        expect(await settle(complete).Save()).toBe(false);
    });

    it('refuses a save whose unchanged fields differ from the row in the database', async () => {
        const entity = settle(complete);
        (entity as unknown as Stub).Fields.set('AgentID', { Dirty: false, OldValue: '99999999-9999-4999-8999-999999999999', Value: '99999999-9999-4999-8999-999999999999' });
        expect(await entity.Save()).toBe(false);
    });

    it('refuses a plain save that sets or clears the agent of a workflow', async () => {
        const agent = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const workflowRow = (stored: string | null, next: string | null) =>
            task({ ParentID: null, TypeID: WORKFLOW_TYPE, Status: 'In Progress', AgentID: stored }, { AgentID: next });
        expect(await workflowRow(null, agent).Save()).toBe(false);
        expect(await workflowRow(agent, null).Save()).toBe(false);
    });

    it('refuses a step whose workflow cannot be read', async () => {
        storedTasks.delete(WORKFLOW);
        expect(await settle(complete).Save()).toBe(false);
    });

    it('decides from the row in the database, not the values the save was loaded with', async () => {
        const entity = settle(complete);
        storedTasks.set(HUMAN_STEP, { ...humanStep, Status: 'Skipped' });
        expect(await entity.Save()).toBe(false);
        const reassigned = settle(complete);
        storedTasks.set(HUMAN_STEP, { ...humanStep, UserID: SOMEONE_ELSE.ID });
        expect(await reassigned.Save()).toBe(false);
    });

    it('refuses the status or output set from a transaction variable', async () => {
        for (const field of ['Status', 'OutputPayload']) {
            const entity = settle(complete);
            (entity as unknown as Stub).TransactionGroup = {
                Variables: [
                    { EntityObject: {}, Type: 'Define', Name: 'v', FieldName: 'ID' },
                    { EntityObject: entity, Type: 'Use', Name: 'v', FieldName: field },
                ],
            };
            expect(await entity.Save()).toBe(false);
        }
    });
});

describe('MJTaskEntityServer.Delete', () => {
    const STEP_ID = '99999999-9999-4999-8999-999999999999';
    const PLAIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const deleting = (id: string) => task({ ID: id });

    beforeEach(() => {
        storedTasks.set(STEP_ID, { ParentID: WORKFLOW, TypeID: OTHER_TYPE, StepType: null });
        storedTasks.set(PLAIN_ID, { ParentID: PLAIN_PARENT, TypeID: OTHER_TYPE, StepType: null });
    });

    it('refuses deleting a workflow step or a workflow outside the task graph', async () => {
        for (const id of [STEP_ID, WORKFLOW]) {
            const row = deleting(id);
            expect(await row.Delete()).toBe(false);
            expect((row as unknown as { Deleted: boolean }).Deleted).toBe(false);
        }
    });

    it('decides from the stored row, not the loaded fields', async () => {
        const row = task({ ID: STEP_ID, ParentID: null, TypeID: OTHER_TYPE });
        expect(await row.Delete()).toBe(false);
    });

    /** Deletes `row`, expecting it refused as unreadable. */
    async function refusedUnread(row: MJTaskEntityServer): Promise<void> {
        expect(await row.Delete()).toBe(false);
        expect((row as unknown as { Deleted: boolean }).Deleted).toBe(false);
        expect(JSON.stringify((row as unknown as Stub).Results)).toContain('Could not read the task');
    }

    it('refuses deleting a task it cannot read', async () => {
        await refusedUnread(deleting('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'));
    });

    it('refuses deleting a task whose parent it cannot read', async () => {
        storedTasks.set(PLAIN_ID, { ParentID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', TypeID: OTHER_TYPE, StepType: null });
        await refusedUnread(deleting(PLAIN_ID));
    });

    it('refuses deleting a task when the workflow type cannot be read', async () => {
        typeReadFails = true;
        await refusedUnread(deleting(PLAIN_ID));
    });

    it('lets the task graph delete them', async () => {
        expect(await asTaskGraph(() => deleting(STEP_ID).Delete())).toBe(true);
        expect(await asTaskGraph(() => deleting(WORKFLOW).Delete())).toBe(true);
    });

    it('leaves other tasks alone', async () => {
        expect(await deleting(PLAIN_ID).Delete()).toBe(true);
        expect(await deleting(PLAIN_PARENT).Delete()).toBe(true);
    });
});

describe('MJTaskEntityServer workflow type lookup', () => {
    it('reads the workflow type past the cache', async () => {
        await step({ Status: 'Complete' }).Save();
        expect(typeLookups.length).toBeGreaterThan(0);
        expect(typeLookups.every((params) => params.BypassCache === true)).toBe(true);
    });
});
