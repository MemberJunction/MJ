import { describe, it, expect, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
    MJAIAgentChannelPolicyRuleEntityServer,
    ValidateAgentChannelPolicyRulePayloads,
} from '../custom/MJAIAgentChannelPolicyRuleEntityServer.server.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const AGENT_ID = '22222222-2222-4222-8222-222222222222';
const CHANNEL_ID = '33333333-3333-4333-8333-333333333333';

describe('Slice 1C MJAIAgentChannelPolicyRuleEntityServer', () => {
    it('Gate 3: refuses empty, malformed, Related/List, or non-allowlisted FilterJSON and invalid capability JSON on Save', () => {
        expect(ValidateAgentChannelPolicyRulePayloads({ FilterJSON: '' }).length).toBeGreaterThan(0);
        expect(
            ValidateAgentChannelPolicyRulePayloads({ FilterJSON: JSON.stringify({ logic: 'and', filters: [] }) }).length
        ).toBeGreaterThan(0);
        expect(
            ValidateAgentChannelPolicyRulePayloads({
                FilterJSON: JSON.stringify({
                    logic: 'and',
                    filters: [{ field: 'Unknown.Field', operator: 'eq', value: 'x' }],
                }),
            }).length
        ).toBeGreaterThan(0);
        expect(
            ValidateAgentChannelPolicyRulePayloads({
                FilterJSON: JSON.stringify({
                    logic: 'and',
                    filters: [{ field: 'Sender.IsOwner', operator: 'eq', value: true }],
                }),
                AllowedActionIDsJSON: '{"not":"an-array"}',
            }).length
        ).toBeGreaterThan(0);
        expect(
            ValidateAgentChannelPolicyRulePayloads({
                FilterJSON: JSON.stringify({
                    logic: 'and',
                    filters: [{ field: 'Sender.IsOwner', operator: 'eq', value: true }],
                }),
                AllowedActionIDsJSON: JSON.stringify(['44444444-4444-4444-8444-444444444444']),
                BoundActionParamsJSON: JSON.stringify({ '44444444-4444-4444-8444-444444444444': { FreeBusyOnly: true } }),
            })
        ).toEqual([]);
    });

    it('blocks executing AI agents from creating, modifying, or deleting channel policy rules', async () => {
        const spy = vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue(AGENT_ID);
        try {
            const entity = Object.create(MJAIAgentChannelPolicyRuleEntityServer.prototype) as MJAIAgentChannelPolicyRuleEntityServer;
            Object.defineProperties(entity, {
                ID: { value: 'rule-1', configurable: true },
                IsSaved: { value: false, configurable: true },
                AgentUserPolicyCommunicationChannelID: { value: CHANNEL_ID, configurable: true },
                FilterJSON: {
                    value: JSON.stringify({ logic: 'and', filters: [{ field: 'Sender.IsOwner', operator: 'eq', value: true }] }),
                    configurable: true,
                },
                ContextCurrentUser: { value: { ID: OWNER_ID, Name: 'Alex', Type: 'User' } as unknown as UserInfo, configurable: true },
                ProviderToUse: { value: null, configurable: true },
                RegisterResultHistoryEntry: { value: vi.fn(), configurable: true },
            });

            const saved = await entity.Save();
            expect(saved).toBe(false);
            const deleted = await entity.Delete();
            expect(deleted).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });
});
