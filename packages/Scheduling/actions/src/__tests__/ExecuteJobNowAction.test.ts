import { describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { ExecuteScheduledJobNowAction } from '../ExecuteJobNowAction';

describe('ExecuteScheduledJobNowAction ownership authorization', () => {
    const owner = new UserInfo(null, { ID: '11111111-1111-1111-1111-111111111111', Name: 'JobOwner', Type: 'User', IsActive: true });
    const otherUser = new UserInfo(null, { ID: '22222222-2222-2222-2222-222222222222', Name: 'Other', Type: 'User', IsActive: true });

    it('refuses a non-Owner user attempting to execute another user job', async () => {
        const action = new ExecuteScheduledJobNowAction();
        vi.spyOn(action as unknown as { loadJob: (...args: unknown[]) => Promise<unknown> }, 'loadJob').mockResolvedValue({
            job: { ID: 'j-1', Name: 'Nightly', Status: 'Active', OwnerUserID: owner.ID },
        });
        const params: RunActionParams = {
            Action: { ID: 'a-1', Name: 'Execute Scheduled Job Now', Status: 'Active' } as never,
            ContextUser: otherUser,
            Provider: {} as IMetadataProvider,
            Params: [{ Name: 'JobID', Value: 'j-1', Type: 'Input' }],
            Filters: [],
        };
        const result = await (action as unknown as { InternalRunAction(p: RunActionParams): Promise<{ Success: boolean; ResultCode: string }> }).InternalRunAction(params);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ACCESS_DENIED');
    });
});
