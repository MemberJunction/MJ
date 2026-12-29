import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    AgentUserPolicyEngine,
    COMMUNICATION_BASE_MESSAGE_TYPE_IDS,
    LoadAndResolveEffectiveChannelPolicy,
} from '@memberjunction/ai-core-plus';

vi.mock('@memberjunction/ai-core-plus', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/ai-core-plus')>('@memberjunction/ai-core-plus');
    return {
        ...actual,
        LoadAndResolveEffectiveChannelPolicy: vi.fn(),
    };
});

import { BaseMessagingAdapter } from '../base/BaseMessagingAdapter';
import type { FormattedResponse, IncomingMessage, MessagingAdapterSettings } from '../base/types';

class PolicyTestAdapter extends BaseMessagingAdapter {
    public readonly sentMessages: FormattedResponse[] = [];
    public executeCalled = false;

    protected get PlatformName(): string {
        return 'TestChat';
    }
    protected async onInitialize(): Promise<void> {}
    protected async showTypingIndicator(): Promise<void> {}
    protected async fetchThreadHistory(): Promise<IncomingMessage[]> {
        return [];
    }
    protected async formatResponse(_result: unknown, _agent: MJAIAgentEntityExtended, plainText?: string): Promise<FormattedResponse> {
        return { plainText: plainText ?? 'ok' };
    }
    protected async sendFinalMessage(_orig: IncomingMessage, response: FormattedResponse): Promise<void> {
        this.sentMessages.push(response);
    }
    protected async sendStreamingUpdate(): Promise<void> {}
    protected async lookupUserEmail(): Promise<string | null> {
        return 'alice@company.com';
    }
    public async RunPolicyCheck(agent: MJAIAgentEntityExtended, user: UserInfo): Promise<string | null> {
        return (
            this as unknown as {
                checkMessagingChannelPolicy(a: MJAIAgentEntityExtended, u: UserInfo): Promise<string | null>;
            }
        ).checkMessagingChannelPolicy(agent, user);
    }
}

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

describe('BaseMessagingAdapter — normalized Messaging channel policy enforcement', () => {
    const loadChannelMock = vi.mocked(LoadAndResolveEffectiveChannelPolicy);
    const agent = { ID: AGENT_ID, Name: 'Chief of Staff' } as unknown as MJAIAgentEntityExtended;
    const user = { ID: USER_ID, Email: 'alice@company.com', Name: 'Alice' } as unknown as UserInfo;
    const policy = {
        ID: 'policy-1',
        AgentID: AGENT_ID,
        UserID: USER_ID,
        Status: 'Active',
        MessagingChannelMode: 'Disabled',
    } as unknown as MJAIAgentUserPolicyEntity;

    let adapter: PolicyTestAdapter;

    beforeEach(() => {
        vi.clearAllMocks();
        AgentUserPolicyEngine.Instance.ClearCache();
        adapter = new PolicyTestAdapter({
            BotToken: 'xoxb-test',
            DefaultAgentName: 'Chief of Staff',
            ContextUserEmail: 'svc@company.com',
        } as unknown as MessagingAdapterSettings);
    });

    it('denies Messaging when normalized policy resolves to Disabled or Receive Only, allows Reply Autonomous, and fails closed on lookup error', async () => {
        const resolveSpy = vi.spyOn(AgentUserPolicyEngine.Instance, 'ResolvePolicyForAgentAndUser');

        // 1. Disabled -> denied
        resolveSpy.mockResolvedValueOnce({ status: 'found', policy });
        loadChannelMock.mockResolvedValueOnce({ Mode: 'Disabled', Settings: null });
        const denied = await adapter.RunPolicyCheck(agent, user);
        expect(denied).toContain('disabled');
        expect(loadChannelMock).toHaveBeenCalledWith(
            policy,
            COMMUNICATION_BASE_MESSAGE_TYPE_IDS.MESSAGING,
            null,
            user
        );

        // 2. Receive Only -> denied for interactive auto-reply
        resolveSpy.mockResolvedValueOnce({ status: 'found', policy });
        loadChannelMock.mockResolvedValueOnce({ Mode: 'Receive Only', Settings: null });
        const receiveOnlyDenied = await adapter.RunPolicyCheck(agent, user);
        expect(receiveOnlyDenied).toContain('Receive Only');

        // 3. Reply Autonomous -> allowed (null)
        resolveSpy.mockResolvedValueOnce({ status: 'found', policy });
        loadChannelMock.mockResolvedValueOnce({ Mode: 'Reply Autonomous', Settings: null });
        const allowed = await adapter.RunPolicyCheck(agent, user);
        expect(allowed).toBeNull();

        // 4. Policy lookup error -> fails CLOSED
        resolveSpy.mockResolvedValueOnce({ status: 'error', policy: null, errorMessage: 'DB timeout' });
        const errDenied = await adapter.RunPolicyCheck(agent, user);
        expect(errDenied).toContain('Unable to verify');

        resolveSpy.mockRestore();
    });
});
