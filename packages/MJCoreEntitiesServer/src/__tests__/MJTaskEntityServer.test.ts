/**
 * Unit tests for `MJTaskEntityServer`: saves of workflow rows outside the task graph.
 *
 * The generated base is mocked to a settable stub whose `Save()` runs `Validate()`, as `BaseEntity.Save()` does.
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

/** Stored task rows the parent lookup reads, by ID. */
const storedTasks = new Map<string, { ParentID: string | null; TypeID: string }>();
let workflowTypeExists = true;

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class StubRunView {
        public async RunView(params: { EntityName: string; ExtraFilter: string }) {
            if (params.EntityName === 'MJ: Task Types') {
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
        private value(name: string): unknown {
            return this.Fields.get(name)?.Value ?? null;
        }
        public get ParentID() { return this.value('ParentID'); }
        public get TypeID() { return this.value('TypeID'); }
        public get StepType() { return this.value('StepType'); }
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
        public async Save(): Promise<boolean> {
            const result = this.Validate();
            if (!result.Success) {
                this.Results.push({ Success: false, Message: JSON.stringify(result.Errors) });
                return false;
            }
            this.Written = true;
            return true;
        }
    }
    return { ...actual, MJTaskEntity: StubTaskEntity };
});

import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { MJGlobal } from '@memberjunction/global';
import { MJTaskEntityServer } from '../custom/MJTaskEntityServer.server';

type Stub = {
    IsSaved: boolean;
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
    for (const name of ['ParentID', 'TypeID', 'StepType', 'Status', 'InputPayload', 'ActionID', 'Configuration', 'PercentComplete', 'DueAt']) {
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
    storedTasks.clear();
    storedTasks.set(WORKFLOW, { ParentID: null, TypeID: WORKFLOW_TYPE });
    storedTasks.set(PLAIN_PARENT, { ParentID: null, TypeID: OTHER_TYPE });
});

describe('MJTaskEntityServer: workflow step fields', () => {
    it.each([
        ['Status', 'Pending'],
        ['InputPayload', '{"x":1}'],
        ['ActionID', 'a2'],
        ['ParentID', PLAIN_PARENT],
        ['TypeID', OTHER_TYPE],
        ['Configuration', '{"action":{"params":{}}}'],
    ])('refuses a plain save that changes %s', async (field, value) => {
        const entity = step({ [field]: value });
        expect(await entity.Save()).toBe(false);
        expect((entity as unknown as Stub).Written).toBe(false);
        expect(JSON.stringify((entity as unknown as Stub).Results)).toContain(field);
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

    it('refuses a plain save that changes the InputPayload of a workflow', async () => {
        expect(await workflow({ InputPayload: '{"x":2}' }).Save()).toBe(false);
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

    it('refuses a parent set from anything but a task checked as a plain task', async () => {
        const entity = task({}, { TypeID: OTHER_TYPE }, false);
        (entity as unknown as Stub).TransactionGroup = group(entity, 'ParentID', {});
        expect(await entity.Save()).toBe(false);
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
