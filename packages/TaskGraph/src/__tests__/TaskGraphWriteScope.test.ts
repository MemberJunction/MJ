/**
 * The task graph saves its own `MJ: Tasks` rows inside `SaveAsTaskGraph`, the scope `MJTaskEntityServer`
 * (`@memberjunction/core-entities-server`) reads from the global object store.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { TASK_GRAPH_WRITE_SCOPE_STORE_KEY } from '@memberjunction/ai-core-plus';
import { SaveAsTaskGraph } from '../TaskGraphWriteScope';
import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';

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
