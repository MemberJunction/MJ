/**
 * The task graph saves its own `MJ: Tasks` rows inside `SaveAsTaskGraph`, the scope `MJTaskEntityServer`
 * (`@memberjunction/core-entities-server`) reads from the global object store.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { DeleteAsTaskGraph, SaveAsTaskGraph } from '../TaskGraphWriteScope';
import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';

/** Whether the scope is active, read the way `MJTaskEntityServer` reads it. */
function scopeActive(): boolean {
    const scope = MJGlobal.Instance.GetGlobalObjectStore()[TASK_GRAPH_WRITE_SCOPE_STORE_KEY] as { getStore(): unknown } | undefined;
    return scope?.getStore() === true;
}

/** A task row whose `Save()` records whether it ran inside the scope. */
function taskRow(fields: Record<string, unknown>) {
    const savedInScope: boolean[] = [];
    const row = {
        ...fields,
        savedInScope,
        Load: async () => true,
        Save: async () => {
            savedInScope.push(scopeActive());
            return true;
        },
    };
    return row;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('SaveAsTaskGraph', () => {
    it('runs the save inside the scope, and only the save', async () => {
        const row = taskRow({});
        expect(scopeActive()).toBe(false);
        expect(await SaveAsTaskGraph(row)).toBe(true);
        expect(row.savedInScope).toEqual([true]);
        expect(scopeActive()).toBe(false);
    });

    it('runs a delete inside the scope, and only the delete', async () => {
        const deletedInScope: boolean[] = [];
        const row = { Delete: async () => { deletedInScope.push(scopeActive()); return true; } };
        expect(await DeleteAsTaskGraph(row)).toBe(true);
        expect(deletedInScope).toEqual([true]);
        expect(scopeActive()).toBe(false);
    });

    it('is not active for a plain save', async () => {
        const row = taskRow({});
        await row.Save();
        expect(row.savedInScope).toEqual([false]);
    });
});

describe('TaskGraphService.Retry saves through the task graph scope', () => {
    it('saves the retried step and the steps it unblocks inside the scope', async () => {
        const step = taskRow({ ID: 'step-1', ParentID: '11111111-2222-4333-8444-555555555555', Status: 'Failed', StepType: 'Action' });
        const blocked = taskRow({ ID: 'step-2', Status: 'Blocked' });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: RunViewParams) =>
                params.EntityName === 'MJ: Task Types'
                    ? { Success: true, Results: [{ ID: 'workflow-type' }] }
                    : { Success: true, Results: [blocked] }),
        } as unknown as RunView);
        const context: TaskGraphSubmitContext = {
            EnvironmentID: '',
            ContextUser: { ID: 'user-1', Type: 'Owner' } as unknown as UserInfo,
            Provider: { GetEntityObject: async () => step } as unknown as IMetadataProvider,
        };

        expect(await new TaskGraphService().Retry('step-1', context)).toBe(true);

        expect(step.savedInScope).toEqual([true]);
        expect(blocked.savedInScope).toEqual([true]);
    });
});

describe('TaskGraphDispatcher settles an answered Human step through the task graph scope', () => {
    it('saves the settled step inside the scope', async () => {
        const human = taskRow({ ID: 'human-1', ParentID: 'graph-1', StepType: 'Human', Status: 'Pending' });
        const answered = { ID: 'request-1', Status: 'Approved', ResponseData: '{"approved":true}', Comments: null };
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Tasks') return { Success: true, Results: [human] };
                const terminal = (params.ExtraFilter ?? '').includes("'Approved'");
                return { Success: true, Results: terminal ? [answered] : [] };
            }),
        } as unknown as RunView);
        const contextUser = { ID: 'dispatcher', Type: 'Owner' } as unknown as UserInfo;
        const dispatcher = new TaskGraphDispatcher({ CreateProvider: vi.fn() }, { RunAgentForTask: vi.fn() }, contextUser, { InstanceID: 'scope-test' });
        const settle = (dispatcher as unknown as { settleAnsweredHumanTasks(p: IMetadataProvider, id: string): Promise<void> }).settleAnsweredHumanTasks;

        await settle.call(dispatcher, {} as IMetadataProvider, 'graph-1');

        expect(human.savedInScope).toEqual([true]);
        expect((human as unknown as { Status: string }).Status).toBe('Complete');
    });
});

/** A request row whose `Save()` records whether it ran inside the scope. */
function requestRow(id: string) {
    return taskRow({ ID: id, Status: 'Requested', Comments: null });
}

/** A RunView that answers every read with `rows`. */
function runViewReturning(rows: unknown[]): void {
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: rows })),
    } as unknown as RunView);
}

describe('TaskGraphService writes its edges and withdraws its requests through the task graph scope', () => {
    const context = (row: unknown): TaskGraphSubmitContext => ({
        EnvironmentID: '',
        ContextUser: { ID: 'user-1', Type: 'Owner' } as unknown as UserInfo,
        Provider: { GetEntityObject: async () => row } as unknown as IMetadataProvider,
    });

    it('saves each dependency edge inside the scope', async () => {
        const edge = { ...taskRow({}), NewRecord: () => undefined };
        const service = new TaskGraphService() as unknown as {
            persistDependencies(spec: unknown, ids: Map<string, string>, context: TaskGraphSubmitContext): Promise<void>;
        };
        const spec = { tasks: [{ tempId: 'a' }, { tempId: 'b', dependsOn: ['a'] }] };
        await service.persistDependencies(spec, new Map([['a', 'task-a'], ['b', 'task-b']]), context(edge));
        expect(edge.savedInScope).toEqual([true]);
    });

    it('cancels open requests inside the scope', async () => {
        const request = requestRow('request-1');
        runViewReturning([request]);
        const service = new TaskGraphService() as unknown as {
            cancelOpenRequests(ids: string[], context: TaskGraphSubmitContext): Promise<void>;
        };
        await service.cancelOpenRequests(['task-1'], context(null));
        expect(request.savedInScope).toEqual([true]);
    });
});

describe('TaskGraphDispatcher saves its requests through the task graph scope', () => {
    const dispatcher = () => new TaskGraphDispatcher(
        { CreateProvider: vi.fn() }, { RunAgentForTask: vi.fn() }, { ID: 'dispatcher', Type: 'Owner' } as unknown as UserInfo, { InstanceID: 'scope-test' },
    ) as unknown as {
        expireOverdueRequests(p: IMetadataProvider, graphID: string, pending?: readonly unknown[]): Promise<void>;
        withdrawOpenRequests(p: IMetadataProvider, ids: readonly string[], reason: string): Promise<void>;
        withdrawDuplicateRequests(p: IMetadataProvider, taskID: string, open: readonly unknown[], keep: string): Promise<void>;
    };

    it('raises a Human step\'s request inside the scope', async () => {
        const request = { ...requestRow('request-1'), NewRecord: () => undefined };
        runViewReturning([]);
        const d = dispatcher() as unknown as {
            raiseHumanRequest(task: unknown, p: IMetadataProvider, parent?: unknown): Promise<string>;
        };
        const human = { ID: 'human-1', ParentID: 'graph-1', AgentID: 'agent-1', UserID: 'user-1', Name: 'Approve', Description: null, Configuration: null };
        const provider = { GetEntityObject: async () => request } as unknown as IMetadataProvider;
        await d.raiseHumanRequest(human, provider, { AgentRunID: 'run-1', AgentID: 'agent-1' });
        expect(request.savedInScope).toEqual([true]);
    });

    it('expires overdue requests inside the scope', async () => {
        const request = requestRow('request-1');
        runViewReturning([request]);
        await dispatcher().expireOverdueRequests({} as IMetadataProvider, 'graph-1', [{ ID: 'human-1', Status: 'Pending' }]);
        expect(request.savedInScope).toEqual([true]);
    });

    it('withdraws open and duplicate requests inside the scope', async () => {
        const open = requestRow('request-1');
        runViewReturning([open]);
        await dispatcher().withdrawOpenRequests({} as IMetadataProvider, ['human-1'], 'skipped');
        expect(open.savedInScope).toEqual([true]);

        const kept = requestRow('request-2');
        const duplicate = requestRow('request-3');
        await dispatcher().withdrawDuplicateRequests({} as IMetadataProvider, 'human-1', [kept, duplicate], kept.ID as string);
        expect(kept.savedInScope).toEqual([]);
        expect(duplicate.savedInScope).toEqual([true]);
    });
});
