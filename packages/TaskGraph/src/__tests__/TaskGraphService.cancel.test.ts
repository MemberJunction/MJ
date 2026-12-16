/**
 * `TaskGraphService.Cancel` accepts only a UUID as the graph's ID.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { TaskClaimStore } from '../TaskClaimStore';
import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';

const NOT_A_UUID = "not-a-uuid'";

function context(): TaskGraphSubmitContext {
    return {
        EnvironmentID: '',
        ContextUser: { ID: '11111111-2222-4333-8444-555555555555', Type: 'Owner' } as unknown as UserInfo,
        Provider: {} as IMetadataProvider,
    };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('TaskGraphService.Cancel', () => {
    it('refuses an ID that is not a UUID and puts no part of it into a filter', async () => {
        const filters: string[] = [];
        const runView = vi.fn(async (params: RunViewParams) => {
            filters.push(typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '');
            return { Success: true, Results: [] };
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runView } as unknown as RunView);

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
        vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask').mockImplementation(async (_p, taskID) => taskID === children[0].ID);
        vi.spyOn(TaskClaimStore.prototype, 'LastWriteFailed', 'get').mockReturnValue(true);

        const result = await new TaskGraphService().Cancel(GRAPH, context());

        expect(result.Success).toBe(false);
        expect(result.UncancelledTaskNames).toEqual(['Wait 3 days']);
    });

    it('still treats a lost race (guard did not match, write ran) as settled-meanwhile, not a failure', async () => {
        serveGraph();
        vi.spyOn(TaskClaimStore.prototype, 'TryCancelTask').mockImplementation(async (_p, taskID) => taskID === children[0].ID);
        vi.spyOn(TaskClaimStore.prototype, 'LastWriteFailed', 'get').mockReturnValue(false);

        const result = await new TaskGraphService().Cancel(GRAPH, context());

        expect(result.Success).toBe(true);
        expect(result.UncancelledTaskNames).toEqual([]);
    });
});
