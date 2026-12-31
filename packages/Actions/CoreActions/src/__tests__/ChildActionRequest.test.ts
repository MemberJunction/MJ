import { expect, it, vi } from 'vitest';
import type { RunActionParams } from '@memberjunction/actions-base';
import { ConditionalAction } from '../custom/workflow/conditional.action';
import { LoopAction } from '../custom/workflow/loop.action';
import { ParallelExecuteAction } from '../custom/workflow/parallel-execute.action';
import { ChildActionRequest, RunChildAction } from '../custom/workflow/ChildActionRequest';

const { Check, child, RunAction } = vi.hoisted(() => ({ Check: vi.fn(), RunAction: vi.fn(), child: { Name: 'Child', ID: 'child' } }));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class {}, ActionEngineServer: { Instance: { RunAction, Actions: [child], CheckRunAuthorization: Check } } }));
const parent = { ContextUser: { ID: 'caller' }, Provider: {}, Filters: [], Params: [] } as RunActionParams;
it('refuses a distinct target before preparing child inputs', async () => {
    Check.mockResolvedValueOnce({ Reason: 'denied' });
    const prepare = vi.fn();
    await expect(ChildActionRequest(parent, { ActionName: 'Child' }, prepare)).rejects.toThrow(/not permitted/);
    expect(prepare).not.toHaveBeenCalled();
    expect(Check).toHaveBeenCalledWith(child, { User: parent.ContextUser, Provider: parent.Provider });
});
it('ignores serialized identity, action, provider, filters and scope', async () => {
    Check.mockResolvedValueOnce(null);
    const input = { ActionName: 'Child', ContextUser: { ID: 'other' }, Provider: {}, Action: {}, Filters: [{}], RunScope: {}, Params: { X: 1 } };
    const request = await ChildActionRequest(parent, input);
    expect(request.Action).toBe(child);
    expect(request.ContextUser).toBe(parent.ContextUser);
    expect(request.Provider).toBe(parent.Provider);
    expect(request.Filters).toEqual([]);
    expect(request).not.toHaveProperty('RunScope');
    expect(request.Params).toEqual([{ Name: 'X', Value: 1, Type: 'Input' }]);
});

const target = { ActionName: 'Child', Params: { Secret: 'not used' } };
it.each([
    { name: 'conditional', driver: new ConditionalAction(), input: { Condition: 'true', TrueAction: target } },
    { name: 'loop', driver: new LoopAction(), input: { Items: [1], Action: target } },
    { name: 'parallel all', driver: new ParallelExecuteAction(), input: { Actions: [target], WaitForAll: true } },
    { name: 'parallel first', driver: new ParallelExecuteAction(), input: { Actions: [target], WaitForAll: false } },
])('denies before $name prepares or dispatches a child', async ({ driver, input }) => {
    Check.mockReset().mockResolvedValue({ Reason: 'denied' });
    const prepare = vi.fn();
    Object.defineProperty(driver, 'prepareActionConfig', { value: prepare });
    const result = await driver['InternalRunAction']({
        ...parent, Params: Object.entries(input).map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const })),
    });
    expect(Check).toHaveBeenCalledOnce();
    expect(result.Success).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    expect(RunAction).not.toHaveBeenCalled();
});

it('keeps the principal, log and input-only values out of child results', async () => {
    RunAction.mockResolvedValueOnce({
        Success: true, ResultCode: 'OK', RunParams: parent, LogEntry: { ID: 'log' },
        Params: [{ Type: 'Input', Name: 'private', Value: 1 }, { Type: 'Output', Name: 'answer', Value: 2 }],
    });
    const result = await RunChildAction(parent);
    expect(result.Params).toEqual([{ Type: 'Output', Name: 'answer', Value: 2 }]);
    expect(result).not.toHaveProperty('RunParams');
    expect(result).not.toHaveProperty('LogEntry');
});
