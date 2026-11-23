/**
 * `TaskGraphService` resolving the `AI Workflow` task type: a FAILED read is an error, never a miss.
 *
 * Treated as a miss, a transient read failure sent `ensureTaskType` on to insert a duplicate row, which
 * the unique index refuses — so Submit failed with `Cannot insert duplicate key row ... UQ_TaskType_Name`
 * instead of the read error that actually happened.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

const mockRunView = vi.fn();

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        RunView: { FromMetadataProvider: () => ({ RunView: mockRunView }) },
    };
});

import { TaskGraphService, type TaskGraphSubmitContext } from '../TaskGraphService';

const USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Type: 'Owner' } as unknown as UserInfo;
const TYPE_ID = '33333333-3333-4333-8333-333333333333';

type TaskTypeInternals = {
    ensureTaskType(context: TaskGraphSubmitContext): Promise<string>;
    findTaskTypeID(context: TaskGraphSubmitContext): Promise<string | null>;
};

function makeContext(save: () => Promise<boolean>): { context: TaskGraphSubmitContext; getEntityObject: ReturnType<typeof vi.fn> } {
    const getEntityObject = vi.fn(async () => ({
        ID: TYPE_ID,
        Name: '',
        Description: '',
        NewRecord: vi.fn(),
        Save: vi.fn(save),
        LatestResult: { CompleteMessage: "Cannot insert duplicate key row in object '__mj.TaskType' with unique index 'UQ_TaskType_Name'" },
    }));
    const provider = { GetEntityObject: getEntityObject } as unknown as IMetadataProvider;
    return { context: { EnvironmentID: 'env-1', ContextUser: USER, Provider: provider }, getEntityObject };
}

function internals(): TaskTypeInternals {
    return new TaskGraphService() as unknown as TaskTypeInternals;
}

describe('TaskGraphService task type lookup', () => {
    beforeEach(() => { mockRunView.mockReset(); });

    it('returns the existing type without inserting', async () => {
        mockRunView.mockResolvedValue({ Success: true, Results: [{ ID: TYPE_ID }] });
        const { context, getEntityObject } = makeContext(async () => true);
        await expect(internals().ensureTaskType(context)).resolves.toBe(TYPE_ID);
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('creates the type only when the read succeeded and found none', async () => {
        mockRunView.mockResolvedValue({ Success: true, Results: [] });
        const { context, getEntityObject } = makeContext(async () => true);
        await expect(internals().ensureTaskType(context)).resolves.toBe(TYPE_ID);
        expect(getEntityObject).toHaveBeenCalledWith('MJ: Task Types', USER);
    });

    it('throws the read error instead of inserting a duplicate when the read fails', async () => {
        mockRunView.mockResolvedValue({ Success: false, ErrorMessage: 'connection reset', Results: [] });
        const { context, getEntityObject } = makeContext(async () => false);
        await expect(internals().ensureTaskType(context)).rejects.toThrow(/Could not read the 'AI Workflow' task type: connection reset/);
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('findTaskTypeID distinguishes a failed read from no row', async () => {
        const { context } = makeContext(async () => true);
        mockRunView.mockResolvedValueOnce({ Success: true, Results: [] });
        await expect(internals().findTaskTypeID(context)).resolves.toBeNull();
        mockRunView.mockResolvedValueOnce({ Success: false, ErrorMessage: 'timeout', Results: [] });
        await expect(internals().findTaskTypeID(context)).rejects.toThrow(/timeout/);
    });

    it('surfaces the read failure as a refused Cancel rather than an unscoped walk', async () => {
        mockRunView.mockResolvedValue({ Success: false, ErrorMessage: 'connection reset', Results: [] });
        const { context } = makeContext(async () => true);
        const result = await new TaskGraphService().Cancel('44444444-4444-4444-8444-444444444444', context);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toMatch(/connection reset/);
        // Only the type read ran: no children were read with the type scope dropped.
        expect(mockRunView).toHaveBeenCalledTimes(1);
        expect((mockRunView.mock.calls[0][0] as { EntityName: string }).EntityName).toBe('MJ: Task Types');
    });
});
