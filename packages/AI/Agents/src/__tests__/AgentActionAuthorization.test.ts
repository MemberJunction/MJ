import { expect, it, vi } from 'vitest';
import { ActionEngineServer } from '@memberjunction/actions';
import type { RunActionParams, MJActionEntityExtended } from '@memberjunction/actions-base';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';

it('binds only the server agent call and ignores serialized agent context on a subsequent call', async () => {
    class TestActionEngineServer extends ActionEngineServer { public constructor() { super(); } }
    const engine = new TestActionEngineServer();
    const action = { ID: 'action', Status: 'Active' } as MJActionEntityExtended;
    vi.spyOn(engine, 'Actions', 'get').mockReturnValue([action]);
    const Check = vi.fn().mockResolvedValue({ ActionID: action.ID, Reason: 'denied' });
    engine.SetExecutionPolicy({ Check });
    const request: RunActionParams = {
        Action: action, ContextUser: { ID: 'caller' } as UserInfo, Provider: {} as IMetadataProvider,
        Filters: [], Params: [], Context: { AgentID: 'serialized' }
    };
    expect((await engine.RunAgentAction(request, 'executing')).PreDispatchAborted).toBe(true);
    expect((await engine.RunAction(request)).PreDispatchAborted).toBe(true);
    expect(Check).toHaveBeenNthCalledWith(1, expect.objectContaining({ AgentID: 'executing' }));
    expect(Check).toHaveBeenNthCalledWith(2, expect.objectContaining({ AgentID: undefined }));
});
