import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CleanupTaskGraphRuns } from '../checks/task-graph-run-cleanup';

const ctx = { Provider: {} as IMetadataProvider, User: { ID: randomUUID() } as UserInfo };
function fixture() {
    const view = new RunView();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(view);
    const read = vi.spyOn(view, 'RunView');
    const run = { ID: randomUUID(), Delete: vi.fn().mockResolvedValue(true) };
    const result = (rows: typeof run[], success = true) => ({
        Success: success, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0,
    });
    return { read, run, present: result([run]), absent: result([]), failed: result([], false) };
}

describe('IT74 synthetic agent run cleanup', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('deletes only the tracked ID, verifies absence and skips a previously removed row on retry', async () => {
        const { read, run, present, absent } = fixture();
        const missing = randomUUID();
        const ids = [missing, run.ID];
        read.mockResolvedValueOnce(present).mockResolvedValueOnce(absent).mockResolvedValueOnce(absent);
        await CleanupTaskGraphRuns(ctx, ids);
        await CleanupTaskGraphRuns(ctx, ids);
        expect(ids).toEqual([]);
        expect(run.Delete).toHaveBeenCalledOnce();
        expect(read).toHaveBeenCalledTimes(3);
        for (const [i, id] of [run.ID, run.ID, missing].entries()) {
            expect(read).toHaveBeenNthCalledWith(i + 1, {
                EntityName: 'MJ: AI Agent Runs', ExtraFilter: `ID='${id}'`, BypassCache: true, ResultType: 'entity_object',
            }, ctx.User);
        }
    });
    it('does not treat a failed or truncated lookup as verified absence', async () => {
        const { read, failed, absent, run } = fixture();
        const ids = [run.ID];
        read.mockResolvedValueOnce(failed).mockResolvedValueOnce({ ...absent, TotalRowCount: 1 });
        await expect(CleanupTaskGraphRuns(ctx, ids)).rejects.toThrow();
        await expect(CleanupTaskGraphRuns(ctx, ids)).rejects.toThrow();
        expect(ids).toEqual([run.ID]);
        expect(run.Delete).not.toHaveBeenCalled();
    });
    it('refuses an unrelated row before deleting anything', async () => {
        const { read, run, present } = fixture();
        read.mockResolvedValueOnce(present);
        await expect(CleanupTaskGraphRuns(ctx, [randomUUID()])).rejects.toThrow('identify');
        expect(run.Delete).not.toHaveBeenCalled();
    });
    it.each(['denied', 'still present', 'verification failed'])('preserves the ID when deletion is %s', async reason => {
        const { read, run, present, absent, failed } = fixture();
        const ids = [run.ID];
        read.mockResolvedValueOnce(present);
        if (reason === 'denied') run.Delete.mockResolvedValueOnce(false);
        else read.mockResolvedValueOnce(reason === 'still present' ? present : failed);
        await expect(CleanupTaskGraphRuns(ctx, ids)).rejects.toThrow();
        expect(ids).toEqual([run.ID]);
        read.mockResolvedValueOnce(absent);
        await CleanupTaskGraphRuns(ctx, ids);
        expect(ids).toEqual([]);
    });
});
