import { describe, expect, it, vi } from 'vitest';
import type { UserInfo, IMetadataProvider } from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ActionEngineServer } from '@memberjunction/actions';
import { DispatchActionTool, type MCPSessionContext } from '../Server.js';

// Authentication is complete when the action adapter receives a session.
vi.mock('@memberjunction/server', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: {} } }));

const session: MCPSessionContext = { authMethod: 'oauth', scopes: ['action:execute'], user: { ID: 'active' } as UserInfo, provider: {} as IMetadataProvider };
const action = { ID: 'action', Name: 'Example', Status: 'Active' } as MJActionEntityExtended;
it('refuses active session calls before loading parameter defaults', async () => {
    const engine = ActionEngineServer.Instance;
    const check = vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue({ ActionID: action.ID, Reason: 'private metadata' });
    const defaults = vi.spyOn(engine, 'ActionParams', 'get');
    const run = vi.spyOn(engine, 'RunAction');
    const result = JSON.parse(await DispatchActionTool(action, session, {}));
    expect(result).toEqual({ success: false, error: 'Action execution is not permitted.' });
    expect(check).toHaveBeenCalledWith(action, { User: session.user, Provider: session.provider });
    expect(defaults).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
});
it.each(['throw', 'failure'])('maps %s without exposing operation details', async mode => {
    const engine = ActionEngineServer.Instance;
    vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
    vi.spyOn(engine, 'ActionParams', 'get').mockReturnValue([]);
    const run = vi.spyOn(engine, 'RunAction');
    if (mode === 'throw') run.mockRejectedValue(new Error('private diagnostic'));
    else run.mockResolvedValue({ Success: false, Message: 'private diagnostic', Params: [], RunParams: null });
    const response = await DispatchActionTool(action, session, {});
    expect(JSON.parse(response).success).toBe(false);
    expect(response).not.toContain('private');
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ Provider: session.provider, ContextUser: session.user }));
});

const authorize = vi.hoisted(() => vi.fn());
vi.mock('@memberjunction/api-keys', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/api-keys')>(),
    GetAPIKeyEngine: () => ({ Authorize: authorize }),
}));

describe.each([action.ID, action.Name])('API key pattern %s', pattern => {
    it.each(['Include', 'Exclude', 'Deny'])('enforces %s against both identifiers', async mode => {
        vi.restoreAllMocks();
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(session.user);
        authorize.mockReset().mockImplementation(async (_hash, _app, _scope, aliases: readonly string[]) => ({
            Allowed: mode === 'Include' ? aliases.includes(pattern) : !aliases.includes(pattern),
        }));
        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
        vi.spyOn(engine, 'ActionParams', 'get').mockReturnValue([]);
        const run = vi.spyOn(engine, 'RunAction').mockResolvedValue({ Success: true, Message: 'ran', Params: [], RunParams: null });
        const result = await DispatchActionTool(action, { ...session, authMethod: 'apiKey', apiKeyHash: 'test' }, {});
        expect(JSON.parse(result).success).toBe(mode === 'Include');
        expect(authorize.mock.calls.map(call => call[3])).toEqual([[action.ID, action.Name]]);
        expect(run).toHaveBeenCalledTimes(mode === 'Include' ? 1 : 0);
    });
});
