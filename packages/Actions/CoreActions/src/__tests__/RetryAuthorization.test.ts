import { expect, it, vi } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import { RetryAction } from '../custom/workflow/retry.action';

const { Check, RunAction } = vi.hoisted(() => ({ Check: vi.fn(), RunAction: vi.fn() }));
vi.mock('@memberjunction/actions', () => ({
    BaseAction: class {},
    ActionEngineServer: { Instance: { Actions: [{ Name: 'Child' }], CheckRunAuthorization: Check, RunAction } }
}));
class Probe extends RetryAction {
    public Execute(params: RunActionParams) { return this.InternalRunAction(params); }
}
it('does not retry authorization refusals', async () => {
    Check.mockResolvedValue({ Reason: 'denied' });
    const result = await new Probe().Execute({
        ContextUser: { ID: 'caller' }, Provider: {}, Params: [{ Name: 'Action', Value: { ActionName: 'Child' }, Type: 'Input' }]
    } as RunActionParams);
    expect(result.Success).toBe(false);
    expect(Check).toHaveBeenCalledOnce();
    expect(RunAction).not.toHaveBeenCalled();
});
