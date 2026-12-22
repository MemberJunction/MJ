/**
 * Unit tests for `MJTaskDependencyEntityServer`: an edge whose `TaskID` is a workflow or workflow step is written
 * only through the task graph. The task lookups read a stubbed `RunView`; the scope is entered the way
 * `SaveAsTaskGraph` and `DeleteAsTaskGraph` (`@memberjunction/task-graph`) enter it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

const WORKFLOW_TYPE = '11111111-1111-4111-8111-111111111111';
const OTHER_TYPE = '22222222-2222-4222-8222-222222222222';
const WORKFLOW = '33333333-3333-4333-8333-333333333333';
const STEP = '44444444-4444-4444-8444-444444444444';
const TODO = '55555555-5555-4555-8555-555555555555';
const OTHER_TODO = '66666666-6666-4666-8666-666666666666';
const UNREADABLE = '77777777-7777-4777-8777-777777777777';

const storedTasks = new Map<string, Record<string, unknown>>();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class StubRunView {
        public async RunView(params: { EntityName: string; ExtraFilter: string }) {
            if (params.EntityName === 'MJ: Task Types') {
                return { Success: true, Results: [{ ID: WORKFLOW_TYPE }] };
            }
            const id = /ID='([^']+)'/.exec(params.ExtraFilter)?.[1] ?? '';
            const row = storedTasks.get(id.toLowerCase());
            return { Success: true, Results: row ? [row] : [] };
        }
    }
    return { ...actual, RunView: StubRunView };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => ({ ID: 'system' }) } },
}));

type Field = { Dirty: boolean; OldValue: unknown; Value: unknown };

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    class StubDependencyEntity {
        public IsSaved = true;
        public ContextCurrentUser: unknown = { ID: 'user-1' };
        public TransactionGroup: unknown = null;
        public RunViewProviderToUse: unknown = null;
        public Fields = new Map<string, Field>();
        public Written = false;
        public Deleted = false;
        public get TaskID() { return this.Fields.get('TaskID')?.Value; }
        public GetFieldByName(name: string): Field | null {
            return this.Fields.get(name) ?? null;
        }
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public RegisterResultHistoryEntry(): void {}
        public async Save(): Promise<boolean> {
            if (!this.Validate().Success) return false;
            this.Written = true;
            return true;
        }
        public async Delete(): Promise<boolean> {
            this.Deleted = true;
            return true;
        }
    }
    class StubTaskEntity {}
    return { ...actual, MJTaskDependencyEntity: StubDependencyEntity, MJTaskEntity: StubTaskEntity };
});

import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { MJGlobal } from '@memberjunction/global';
import { MJTaskDependencyEntityServer } from '../custom/MJTaskDependencyEntityServer.server';

type Stub = { IsSaved: boolean; Fields: Map<string, Field>; Written: boolean; Deleted: boolean; TransactionGroup: unknown };
type Edge = MJTaskDependencyEntityServer & Stub;

/** An edge: its stored TaskID (null for a new edge), then the TaskID this save writes. */
function edge(storedTaskID: string | null, nextTaskID: string | null = storedTaskID): Edge {
    const row = new MJTaskDependencyEntityServer() as Edge;
    row.IsSaved = storedTaskID !== null;
    row.Fields.set('TaskID', { Dirty: storedTaskID !== nextTaskID, OldValue: storedTaskID, Value: nextTaskID });
    row.Fields.set('DependsOnTaskID', { Dirty: false, OldValue: OTHER_TODO, Value: OTHER_TODO });
    return row;
}

function asTaskGraph<T>(work: () => Promise<T>): Promise<T> {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] ??= new AsyncLocalStorage<true>();
    return (store[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as AsyncLocalStorage<true>).run(true, work);
}

beforeEach(() => {
    storedTasks.clear();
    storedTasks.set(WORKFLOW.toLowerCase(), { ParentID: null, TypeID: WORKFLOW_TYPE, StepType: null });
    storedTasks.set(STEP.toLowerCase(), { ParentID: WORKFLOW, TypeID: OTHER_TYPE, StepType: null });
    storedTasks.set(TODO.toLowerCase(), { ParentID: null, TypeID: OTHER_TYPE, StepType: null });
    storedTasks.set(OTHER_TODO.toLowerCase(), { ParentID: null, TypeID: OTHER_TYPE, StepType: null });
});

describe('MJTaskDependencyEntityServer', () => {
    it('refuses creating an edge for a workflow step outside the task graph', async () => {
        const row = edge(null, STEP);
        expect(await row.Save()).toBe(false);
        expect(row.Written).toBe(false);
    });

    it('refuses an edge for the workflow itself, and for a task that cannot be read', async () => {
        expect(await edge(null, WORKFLOW).Save()).toBe(false);
        expect(await edge(null, UNREADABLE).Save()).toBe(false);
    });

    it('compares task IDs case-insensitively', async () => {
        expect(await edge(null, STEP.toUpperCase()).Save()).toBe(false);
    });

    it('refuses moving an edge off or onto a workflow step', async () => {
        expect(await edge(STEP, TODO).Save()).toBe(false);
        expect(await edge(TODO, STEP).Save()).toBe(false);
    });

    it('refuses deleting an edge of a workflow step outside the task graph', async () => {
        const row = edge(STEP);
        expect(await row.Delete()).toBe(false);
        expect(row.Deleted).toBe(false);
    });

    it('reads the stored TaskID when deleting an edge', async () => {
        const row = edge(STEP, TODO);
        expect(await row.Delete()).toBe(false);
        expect(row.Deleted).toBe(false);
    });

    it('lets the task graph create, change and delete those edges', async () => {
        expect(await asTaskGraph(() => edge(null, STEP).Save())).toBe(true);
        expect(await asTaskGraph(() => edge(STEP, TODO).Save())).toBe(true);
        expect(await asTaskGraph(() => edge(STEP).Delete())).toBe(true);
    });

    it('leaves edges of other tasks alone, a plain task depending on a step included', async () => {
        expect(await edge(null, TODO).Save()).toBe(true);
        expect(await edge(TODO, OTHER_TODO).Save()).toBe(true);
        expect(await edge(TODO).Delete()).toBe(true);
        const dependsOnStep = edge(null, TODO);
        dependsOnStep.Fields.set('DependsOnTaskID', { Dirty: true, OldValue: null, Value: STEP });
        expect(await dependsOnStep.Save()).toBe(true);
    });

    it('refuses a TaskID set from a transaction variable it cannot trace to a plain task', async () => {
        const row = edge(null, null);
        row.TransactionGroup = { Variables: [{ EntityObject: row, Type: 'Use', FieldName: 'TaskID', Name: 't' }] };
        expect(await row.Save()).toBe(false);
    });

    it('refuses a TaskID changed after the save was checked', async () => {
        const row = edge(null, TODO);
        row.TransactionGroup = { Variables: [] };
        expect(await row.Save()).toBe(true);
        row.Fields.set('TaskID', { Dirty: true, OldValue: null, Value: STEP });
        expect(row.Validate().Success).toBe(false);
    });
});
