import { describe, expect, it, vi } from 'vitest';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import {
    AGENT_MANAGER_AGENT_ID,
    BuildMyAgentsSetupCapabilityEnvelope,
} from '@memberjunction/ai-core-plus';
import { AgentExecutionContext, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BaseAgentManagementAction } from '../actions/base-agent-management.action';
import {
    DraftAgentSetupChangeAction,
    GetMyAgentSetupSummaryAction,
    SimulateAgentChannelMessageAction,
} from '../actions/agent-instance-setup.actions';

class TestBuilderAction extends BaseAgentManagementAction {
    public async PublicValidate(params: RunActionParams): Promise<ActionResultSimple | null> {
        return this.validateAgentManagerPermission(params);
    }
    protected async InternalRunAction(): Promise<ActionResultSimple> {
        return { Success: true, ResultCode: 'SUCCESS' };
    }
}

function makeAdminUser(id: string): UserInfo {
    return { ID: id, Name: 'Admin User', Email: 'admin@example.org', Type: 'Owner', IsActive: true } as unknown as UserInfo;
}

function makeProvider(rowsByEntity: Record<string, unknown[]>): IMetadataProvider {
    return {
        ProviderType: 'Database',
        RunView: vi.fn(async (params: { EntityName: string }) => ({
            Success: true,
            Results: rowsByEntity[params.EntityName] ?? [],
        })),
        GetEntityObject: vi.fn(() => {
            throw new Error('Draft setup actions must NEVER instantiate or save entity objects!');
        }),
    } as unknown as IMetadataProvider;
}

describe('Slice 2B BaseAgentManagementAction & Scoped Setup Actions Security', () => {
    const aliceId = '11111111-1111-4111-8111-111111111111';
    const bobId = '22222222-2222-4222-8222-222222222222';
    const aliceAgentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const bobAgentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const rogueAgentId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    it('rejects non-Agent-Manager calling agents in BaseAgentManagementAction.validateAgentManagerPermission', async () => {
        const action = new TestBuilderAction();
        const provider = makeProvider({
            'MJ: AI Agents': [{ ID: rogueAgentId, Name: 'Assistant', ParentID: null }],
        });
        const params = {
            ContextUser: makeAdminUser(aliceId),
            Provider: provider,
            Action: { ID: '99999999-9999-4999-8999-999999999999', Name: 'Create Agent' },
            Params: [],
        } as unknown as RunActionParams;

        const denied = await AgentExecutionContext.Instance.Run(
            { AgentID: rogueAgentId, AgentName: 'Assistant', AgentRunID: 'run-1', ContextUser: params.ContextUser },
            () => action.PublicValidate(params),
        );
        expect(denied?.Success).toBe(false);
        expect(denied?.ResultCode).toBe('PERMISSION_DENIED');

        const allowed = await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_MANAGER_AGENT_ID, AgentName: 'Agent Manager', AgentRunID: 'run-2', ContextUser: params.ContextUser },
            () => action.PublicValidate(params),
        );
        expect(allowed).toBeNull();
    });

    it('blocks builder actions even for Agent Manager when active CapabilityEnvelope is the My Agents setup lock', async () => {
        const action = new TestBuilderAction();
        const params = {
            ContextUser: makeAdminUser(aliceId),
            Context: { CapabilityEnvelope: BuildMyAgentsSetupCapabilityEnvelope() },
            Action: { ID: '99999999-9999-4999-8999-999999999999', Name: 'Create Agent' },
            Params: [],
        } as unknown as RunActionParams;

        const denied = await AgentExecutionContext.Instance.Run(
            { AgentID: AGENT_MANAGER_AGENT_ID, AgentName: 'Agent Manager', AgentRunID: 'run-3', ContextUser: params.ContextUser },
            () => action.PublicValidate(params),
        );
        expect(denied?.Success).toBe(false);
        expect(denied?.ResultCode).toBe('PERMISSION_DENIED');
        expect(denied?.Message).toContain('outside the active capability envelope');
    });

    it('refuses reading or drafting another user agent with OWN_AGENT_ONLY_DENIED even for Owner/Admin users', async () => {
        const provider = makeProvider({
            'MJ: AI Agents': [
                { ID: bobAgentId, Name: 'Bob Assistant', OwnerUserID: bobId, BaseAgentID: 'base-1' },
            ],
        });
        const adminAlice = makeAdminUser(aliceId);

        const summaryAct = new GetMyAgentSetupSummaryAction();
        const resRead = await summaryAct.Run({
            ContextUser: adminAlice,
            Provider: provider,
            Params: [{ Name: 'AgentID', Type: 'Input', Value: bobAgentId }],
        } as unknown as RunActionParams);
        expect(resRead.Success).toBe(false);
        expect(resRead.ResultCode).toBe('OWN_AGENT_ONLY_DENIED');

        const draftAct = new DraftAgentSetupChangeAction();
        const resDraft = await draftAct.Run({
            ContextUser: adminAlice,
            Provider: provider,
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: bobAgentId },
                { Name: 'ProposalKind', Type: 'Input', Value: 'rule_preset' },
                { Name: 'PresetKey', Type: 'Input', Value: 'owner-draft-review' },
            ],
        } as unknown as RunActionParams);
        expect(resDraft.Success).toBe(false);
        expect(resDraft.ResultCode).toBe('OWN_AGENT_ONLY_DENIED');
    });

    it('DraftAgentSetupChangeAction returns Persisted:false with zero DB writes for own agent and rejects reserved email local-parts', async () => {
        const provider = makeProvider({
            'MJ: AI Agents': [
                { ID: aliceAgentId, Name: 'Alice Assistant', OwnerUserID: aliceId, BaseAgentID: 'base-1' },
            ],
        });
        const draftAct = new DraftAgentSetupChangeAction();

        // Reserved local-part refused
        const resReserved = await draftAct.Run({
            ContextUser: makeAdminUser(aliceId),
            Provider: provider,
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: aliceAgentId },
                { Name: 'ProposalKind', Type: 'Input', Value: 'email_address' },
                { Name: 'EmailLocalPart', Type: 'Input', Value: 'postmaster' },
                { Name: 'EmailDomain', Type: 'Input', Value: 'agents.example.org' },
            ],
        } as unknown as RunActionParams);
        expect(resReserved.Success).toBe(false);
        expect(resReserved.ResultCode).toBe('VALIDATION_ERROR');

        // Valid preset draft returns Persisted: false and never touches GetEntityObject
        const resOk = await draftAct.Run({
            ContextUser: makeAdminUser(aliceId),
            Provider: provider,
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: aliceAgentId },
                { Name: 'ProposalKind', Type: 'Input', Value: 'rule_preset' },
                { Name: 'PresetKey', Type: 'Input', Value: 'owner-draft-review' },
            ],
        } as unknown as RunActionParams);
        expect(resOk.Success).toBe(true);
        const parsed = JSON.parse(resOk.Message ?? '{}') as { Persisted: boolean; ProposedAllowExternalSend: boolean };
        expect(parsed.Persisted).toBe(false);
        expect(parsed.ProposedAllowExternalSend).toBe(false);
    });

    it('SimulateAgentChannelMessageAction evaluates rules in memory without reading inbox tables', async () => {
        const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
            if (params.EntityName.toLowerCase().includes('inbox')) {
                throw new Error('Setup actions MUST NEVER query Inbox tables!');
            }
            if (params.EntityName === 'MJ: AI Agents') {
                return { Success: true, Results: [{ ID: aliceAgentId, Name: 'Alice Assistant', OwnerUserID: aliceId }] };
            }
            return { Success: true, Results: [] };
        });
        const provider = { ProviderType: 'Database', RunView: runViewSpy } as unknown as IMetadataProvider;

        const simAct = new SimulateAgentChannelMessageAction();
        const res = await simAct.Run({
            ContextUser: makeAdminUser(aliceId),
            Provider: provider,
            Params: [
                { Name: 'AgentID', Type: 'Input', Value: aliceAgentId },
                { Name: 'SenderAddress', Type: 'Input', Value: 'stranger@external.test' },
                { Name: 'SenderTrustLevel', Type: 'Input', Value: 'external' },
            ],
        } as unknown as RunActionParams);
        expect(res.Success).toBe(true);
        const payload = JSON.parse(res.Message ?? '{}') as { MatchedRuleNames: string[]; AllowedActionIDs: string[] };
        expect(payload.MatchedRuleNames).toEqual([]);
        expect(payload.AllowedActionIDs).toEqual([]);
    });
});
