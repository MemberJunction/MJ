import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ActionEngineServer } from '@memberjunction/actions';
import type { RunActionParams } from '@memberjunction/actions-base';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ChildActionRequest, RunChildAction } from '../custom/workflow/ChildActionRequest';

describe('ChildActionRequest', () => {
    const user = new UserInfo(null, { ID: 'u-1', Name: 'Caller', Email: 'caller@example.com', Type: 'User', IsActive: true });
    const provider = { InstanceConnectionString: 'conn-1' } as unknown as IMetadataProvider;
    const childAction = { ID: 'a-child', Name: 'Child Action', Status: 'Active' };

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects child dispatch when CheckRunAuthorization refuses', async () => {
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([childAction as never]);
        vi.spyOn(ActionEngineServer.Instance, 'CheckRunAuthorization').mockResolvedValue({ ActionID: 'a-child', Reason: 'Denied' });
        const parent = { Action: { ID: 'a-parent' }, ContextUser: user, Provider: provider, Params: [], Filters: [] } as unknown as RunActionParams;
        await expect(ChildActionRequest(parent, { ActionName: 'Child Action', Params: [] })).rejects.toThrow('Action execution is not permitted.');
    });

    it('strips caller-supplied identity/provider fields and keeps only Input params', async () => {
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([childAction as never]);
        vi.spyOn(ActionEngineServer.Instance, 'CheckRunAuthorization').mockResolvedValue(null);
        const parent = { Action: { ID: 'a-parent' }, ContextUser: user, Provider: provider, Params: [], Filters: [] } as unknown as RunActionParams;
        const req = await ChildActionRequest(parent, { ActionName: 'Child Action', Params: { Foo: 'Bar' } });
        expect(req.ContextUser).toBe(user);
        expect(req.Provider).toBe(provider);
        expect(req.Params).toEqual([{ Name: 'Foo', Value: 'Bar', Type: 'Input' }]);
    });

    it('returns only Output/Both params without private RunParams or LogEntry', async () => {
        vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: 'ok',
            Params: [
                { Name: 'SecretIn', Value: 'hidden', Type: 'Input' },
                { Name: 'ResultOut', Value: 'visible', Type: 'Output' },
            ],
            LogEntry: { ID: 'log-1' } as never,
            RunParams: {} as never,
        });
        const out = await RunChildAction({ Action: childAction as never, ContextUser: user, Provider: provider, Params: [], Filters: [] });
        expect(out.Params).toEqual([{ Name: 'ResultOut', Value: 'visible', Type: 'Output' }]);
        expect('RunParams' in out).toBe(false);
        expect('LogEntry' in out).toBe(false);
    });
});
