import { describe, it, expect, vi } from 'vitest';
import type { ActionResult, MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer } from '@memberjunction/actions';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ExecuteAgentParams } from '@memberjunction/ai-core-plus';
import { BaseAgent } from '../base-agent';

describe('BaseAgent.ExecuteSingleAction authorization dispatch', () => {
    it('routes agent action execution through ActionEngineServer.RunAgentAction with provider and agent ID', async () => {
        const runAgentAction = vi.fn().mockResolvedValue({ Success: true, Message: 'ok', Params: [] } as unknown as ActionResult);
        const runAction = vi.fn();
        vi.spyOn(ActionEngineServer, 'Instance', 'get').mockReturnValue({
            RunAgentAction: runAgentAction,
            RunAction: runAction,
        } as unknown as ActionEngineServer);

        const agent = new BaseAgent();
        const provider = { ID: 'prov' } as unknown as IMetadataProvider;
        const user = { ID: '11111111-1111-1111-1111-111111111111' } as UserInfo;
        const actionEntity = { ID: '22222222-2222-2222-2222-222222222222', Name: 'Demo', Status: 'Active' } as MJActionEntityExtended;
        const params = {
            agent: { ID: '33333333-3333-3333-3333-333333333333', Name: 'TestAgent' },
            contextUser: user,
            provider,
            context: {},
        } as unknown as ExecuteAgentParams;

        const res = await agent.ExecuteSingleAction(params, { name: 'Demo', params: { x: 1 } }, actionEntity, user);
        expect(res.Success).toBe(true);
        expect(runAgentAction).toHaveBeenCalledWith(
            expect.objectContaining({ Action: actionEntity, ContextUser: user, Provider: provider }),
            '33333333-3333-3333-3333-333333333333',
        );
        expect(runAction).not.toHaveBeenCalled();
    });
});
