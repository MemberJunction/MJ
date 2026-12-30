import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionEngineServer } from '@memberjunction/actions';
import type { ActionResult, MJActionEntityExtended, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ConditionalAction } from '../custom/workflow/conditional.action.js';

describe('ConditionalAction workflow dispatch', () => {
    const user = { ID: '11111111-1111-4111-8111-111111111111', IsActive: true } as UserInfo;
    const provider = {} as IMetadataProvider;
    const trueAction = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Approve Order' } as MJActionEntityExtended;
    const falseAction = { ID: '33333333-3333-4333-8333-333333333333', Name: 'Reject Order' } as MJActionEntityExtended;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue();
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([trueAction, falseAction]);
        vi.spyOn(ActionEngineServer.Instance, 'CheckRunAuthorization').mockResolvedValue(null);
    });

    it.each([
        ['true', 'amount > 10', { amount: 25 }, trueAction, 'TRUE_ACTION_SUCCESS'],
        ['false', 'amount > 10', { amount: 5 }, falseAction, 'FALSE_ACTION_SUCCESS'],
    ])('validates ActionName and dispatches the %s branch', async (_label, condition, ctx, expectedAction, expectedCode) => {
        const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: 'ok',
            Params: [],
        } as unknown as ActionResult);

        const action = new ConditionalAction();
        const params: RunActionParams = {
            Action: { ID: '44444444-4444-4444-8444-444444444444', Name: 'Conditional' } as MJActionEntityExtended,
            ContextUser: user,
            Provider: provider,
            Filters: [],
            Params: [
                { Name: 'Condition', Type: 'Input', Value: condition },
                { Name: 'Context', Type: 'Input', Value: ctx },
                { Name: 'TrueAction', Type: 'Input', Value: { ActionName: trueAction.Name, Params: [{ Name: 'Reason', Value: 'approved' }] } },
                { Name: 'FalseAction', Type: 'Input', Value: { ActionName: falseAction.Name, Params: [{ Name: 'Reason', Value: 'declined' }] } },
            ],
        };

        const result = await action['InternalRunAction'](params);
        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe(expectedCode);
        expect(runSpy).toHaveBeenCalledOnce();
        expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({
            Action: expectedAction,
            ContextUser: user,
            Provider: provider,
        }));
    });
});
