/**
 * Tests for `Execute Scheduled Job Now`: only the job's owner or an Owner may queue a run.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (_target: Function) => {},
}));

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {},
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: class {},
    UserInfo: class {},
    RunView: class {},
    LogError: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJScheduledJobEntity: class {},
    MJScheduledJobRunEntity: class {},
}));

import { ExecuteScheduledJobNowAction } from '../ExecuteJobNowAction';
import type { RunActionParams } from '@memberjunction/actions-base';

const JOB_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const OWNER_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const OTHER_ID = 'cccccccc-0000-4000-8000-000000000003';

class TestableAction extends ExecuteScheduledJobNowAction {
    public readonly Provider = { GetEntityObject: vi.fn() };

    public Run(user: { ID: string; IsOwner: boolean }) {
        const params = { Params: [{ Name: 'JobID', Value: JOB_ID }], ContextUser: user, Provider: this.Provider };
        return this.InternalRunAction(params as unknown as RunActionParams);
    }

    protected override async loadJob() {
        return { job: { ID: JOB_ID, OwnerUserID: OWNER_ID, Status: 'Active' } } as Awaited<ReturnType<ExecuteScheduledJobNowAction['loadJob']>>;
    }
}

describe('Execute Scheduled Job Now', () => {
    it('refuses a caller who neither owns the job nor is an Owner, before queueing a run', async () => {
        const action = new TestableAction();

        const result = await action.Run({ ID: OTHER_ID, IsOwner: false });

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ACCESS_DENIED');
        expect(action.Provider.GetEntityObject).not.toHaveBeenCalled();
    });

    it.each([
        ['the job owner', { ID: OWNER_ID.toUpperCase(), IsOwner: false }],
        ['an Owner', { ID: OTHER_ID, IsOwner: true }],
    ])('lets %s past the owner check', async (_label, user) => {
        const action = new TestableAction();
        action.Provider.GetEntityObject.mockRejectedValue(new Error('reached run creation'));

        const result = await action.Run(user);

        expect(result.ResultCode).not.toBe('ACCESS_DENIED');
        expect(action.Provider.GetEntityObject).toHaveBeenCalled();
    });
});
