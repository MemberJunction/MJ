/**
 * `TaskGraphService.Cancel` accepts only a UUID as the graph's ID.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { TaskClaimStore } from '../TaskClaimStore';
import { TaskGraphCallerNotificationService } from '../queue-dispatch';
import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';
import { RunUnderEnrollmentLock, TaskGraphWaitingStepLockResource } from '../workflow-enrollment-lock';

const NOT_A_UUID = "not-a-uuid'";

function context(): TaskGraphSubmitContext {
    return {
        EnvironmentID: '',
        ContextUser: new UserInfo(null, { ID: '11111111-2222-4333-8444-555555555555', Type: 'Owner' }),
        Provider: {} as IMetadataProvider,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('TaskGraphService.Cancel', () => {
    it('refuses an ID that is not a UUID and puts no part of it into a filter', async () => {
        const filters: string[] = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
            filters.push(typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');
            const none: T[] = [];
            return { Success: true, Results: none, RowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
        });

        const result = await new TaskGraphService().Cancel(NOT_A_UUID, context());

        expect(filters.filter((f) => f.includes('not-a-uuid'))).toEqual([]);
        expect(result.Success).toBe(false);
    });
});

describe('TaskGraphService.Cancel — a FAILED guarded write is not a concurrent settlement (H10)', () => {
    const GRAPH = 'AAAAAAAA-0000-4000-8000-0000000000C1';
    const TYPE = 'AAAAAAAA-0000-4000-8000-0000000000C2';
    const children = [
        { ID: 'AAAAAAAA-0000-4000-8000-0000000000D1', Name: 'Send email', Status: 'Pending', AgentRunID: null },
        { ID: 'AAAAAAAA-0000-4000-8000-0000000000D2', Name: 'Wait 3 days', Status: 'Pending', AgentRunID: null },
    ];

    function serveGraph(): void {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
            const rows: unknown[] =
                params.EntityName === 'MJ: Task Types' ? [{ ID: TYPE }] : params.EntityName === 'MJ: Tasks' ? children : [];
            return { Success: true, Results: rows as T[], RowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
        });
    }

    it('reports a child whose cancel write FAILED as uncancelled, so the caller retries', async () => {
        serveGraph();
        vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask').mockImplementation(async (_p, taskID) => UUIDsEqual(taskID, children[0].ID));
        vi.spyOn(TaskClaimStore.prototype, 'LastWriteFailed', 'get').mockReturnValue(true);

        const result = await new TaskGraphService().Cancel(GRAPH, context());

        expect(result.Success).toBe(false);
        expect(result.UncancelledTaskNames).toEqual(['Wait 3 days']);
    });

    it('still treats a lost race (guard did not match, write ran) as settled-meanwhile, not a failure', async () => {
        serveGraph();
        vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask').mockImplementation(async (_p, taskID) => UUIDsEqual(taskID, children[0].ID));
        vi.spyOn(TaskClaimStore.prototype, 'LastWriteFailed', 'get').mockReturnValue(false);

        const result = await new TaskGraphService().Cancel(GRAPH, context());

        expect(result.Success).toBe(true);
        expect(result.UncancelledTaskNames).toEqual([]);
    });
});

describe('TaskGraphService.Cancel — a FAILED child-task read is never "nothing to cancel" (H10, review repro B)', () => {
    const GRAPH = 'AAAAAAAA-0000-4000-8000-0000000000E1';
    const TYPE = 'AAAAAAAA-0000-4000-8000-0000000000E2';

    it('reports failure (not Cancelled) when the children cannot be read, even though the parent loads and saves', async () => {
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
            if (params.EntityName === 'MJ: Task Types') return { Success: true, Results: [{ ID: TYPE }] as T[], RowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
            return { Success: false, Results: [], RowCount: 0, ExecutionTime: 0, ErrorMessage: 'connection reset by peer' };
        });
        // The parent WOULD load and save — so the old "no children" branch would have reported success.
        const parent = { Load: vi.fn(async () => true), Save: vi.fn(async () => true), Status: 'Pending', Name: 'Nurture' };
        const getEntityObject = vi.fn(async () => parent);
        const ctx: TaskGraphSubmitContext = { ...context(), Provider: Object.assign({} as IMetadataProvider, { GetEntityObject: getEntityObject }) };
        const notify = vi.spyOn(TaskGraphCallerNotificationService.Instance, 'RecordTerminalNotification').mockResolvedValue(undefined);
        const cancelTask = vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask');

        const result = await new TaskGraphService().Cancel(GRAPH, ctx);

        expect(result.Success).toBe(false);
        expect(result.Cancelled).toBe(false);
        expect(result.ErrorMessage).toContain('connection reset by peer');
        expect(notify).not.toHaveBeenCalled();
        expect(cancelTask).not.toHaveBeenCalled();
    });
});

describe('TaskGraphService.Cancel — steps that wait on the queue or an external system', () => {
    const GRAPH = 'AAAAAAAA-0000-4000-8000-0000000000F1';
    const TYPE = 'AAAAAAAA-0000-4000-8000-0000000000F2';
    const STEP = 'AAAAAAAA-0000-4000-8000-0000000000F3';

    it.each(['External', 'ForEach'])('cancels a %s child under its waiting-step lock although the child was read before it started to wait', async (stepType) => {
        const child = { ID: STEP, Name: 'Fan out', Status: 'Pending', StepType: stepType, ClaimedBy: null, AgentRunID: null };
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams) => {
            const rows: unknown[] =
                params.EntityName === 'MJ: Task Types' ? [{ ID: TYPE }] : params.EntityName === 'MJ: Tasks' ? [child] : [];
            return { Success: true, Results: rows as T[], RowCount: rows.length, ExecutionTime: 0, ErrorMessage: '' };
        });
        const events: string[] = [];
        vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask').mockImplementation(async () => {
            events.push('cancelled');
            return true;
        });
        const ctx = context();
        let release: () => void = () => undefined;
        const holder = RunUnderEnrollmentLock(ctx.Provider, ctx.ContextUser, TaskGraphWaitingStepLockResource(STEP), async () => {
            await new Promise<void>((resolve) => { release = resolve; });
            events.push('lock released');
        });

        const cancel = new TaskGraphService().Cancel(GRAPH, ctx);
        await new Promise((resolve) => setTimeout(resolve, 20));
        release();
        await Promise.all([holder, cancel]);

        expect(events).toEqual(['lock released', 'cancelled']);
    });
});
