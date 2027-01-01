import { describe, expect, it } from 'vitest';
import {
    ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
    ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
    BuildMyAgentsSetupCapabilityEnvelope,
} from '@memberjunction/ai-core-plus';
import { AgentExecutionContext, type UserInfo } from '@memberjunction/core';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';
import { MJAIAgentEntityServer } from '../custom/MJAIAgentEntityServer.server';

function makeConvStub(opts: { isSaved: boolean; oldVal: string | null; val: string | null; dirty: boolean }) {
    let currentVal = opts.val;
    let oldVal = opts.oldVal;
    let isDirty = opts.dirty;
    let isSaved = opts.isSaved;
    interface ConversationEnvelopeTestable {
        IsSaved: boolean;
        ContextCurrentUser: UserInfo;
        CapabilityEnvelopeJSON: string | null;
        SetServerCapabilityEnvelope: (rawJson: string | null) => void;
        checkCapabilityEnvelopeChange: () => { Message: string } | null;
        GetFieldByName: (n: string) => unknown;
        __setState: (next: { isSaved?: boolean; oldVal?: string | null; dirty?: boolean }) => void;
    }
    const conv = Object.create(MJConversationEntityServer.prototype) as unknown as ConversationEnvelopeTestable;
    Object.defineProperty(conv, 'CapabilityEnvelopeJSON', {
        get: () => currentVal,
        set: (v: string | null) => {
            currentVal = v;
            isDirty = true;
        },
        configurable: true,
    });
    Object.defineProperty(conv, 'IsSaved', {
        get: () => isSaved,
        configurable: true,
    });
    Object.defineProperty(conv, 'ContextCurrentUser', {
        value: { ID: 'user-1', Type: 'User' } as unknown as UserInfo,
        configurable: true,
    });
    conv.GetFieldByName = (n: string) =>
        n === 'CapabilityEnvelopeJSON' ? { Name: n, OldValue: oldVal, Dirty: isDirty } : undefined;
    conv.__setState = (next) => {
        if (next.isSaved !== undefined) isSaved = next.isSaved;
        if (next.oldVal !== undefined) oldVal = next.oldVal;
        if (next.dirty !== undefined) isDirty = next.dirty;
    };
    return conv;
}

describe('MJConversationEntityServer & MJAIAgentEntityServer Slice 2B Guards', () => {
    it('blocks client CapabilityEnvelopeJSON on creation (!IsSaved) EVEN when EntityField.Dirty is false', () => {
        const envJson = JSON.stringify(BuildMyAgentsSetupCapabilityEnvelope());
        // Simulate MJCore first-assignment behavior where Dirty === false on a brand-new entity
        const convNewClient = makeConvStub({ isSaved: false, oldVal: envJson, val: envJson, dirty: false });
        const err = convNewClient.checkCapabilityEnvelopeChange();
        expect(err).not.toBeNull();
        expect(err?.Message).toContain('server-managed');
    });

    it('allows server-authorized pinning, rejects clearing, and monotonically narrows updates', () => {
        const envJson = JSON.stringify(BuildMyAgentsSetupCapabilityEnvelope());
        const convServer = makeConvStub({ isSaved: false, oldVal: null, val: null, dirty: false });
        convServer.SetServerCapabilityEnvelope(envJson);
        expect(convServer.checkCapabilityEnvelopeChange()).toBeNull();

        // After persisted, clearing throws immediately
        convServer.__setState({ isSaved: true, oldVal: envJson, dirty: true });
        expect(() => convServer.SetServerCapabilityEnvelope(null)).toThrow(/Cannot clear/i);

        // Attempting to widen via SetServerCapabilityEnvelope monotonically narrows instead
        const wider = BuildMyAgentsSetupCapabilityEnvelope(['99999999-9999-4999-8999-999999999999']);
        convServer.SetServerCapabilityEnvelope(JSON.stringify(wider));
        const narrowed = JSON.parse(convServer.CapabilityEnvelopeJSON ?? '{}') as { AllowedActionIDs: string[] };
        expect(narrowed.AllowedActionIDs).not.toContain('99999999-9999-4999-8999-999999999999');
        expect(narrowed.AllowedActionIDs).toContain(ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID);
        expect(narrowed.AllowedActionIDs).toContain(ACTION_DRAFT_AGENT_SETUP_CHANGE_ID);
    });

    it('MJAIAgentEntityServer.Save refuses executing-agent creation with EmailAddress even when EntityField.Dirty is false', async () => {
        const agent = Object.create(MJAIAgentEntityServer.prototype) as MJAIAgentEntityServer & {
            GetFieldByName: (n: string) => unknown;
            RegisterResultHistoryEntry: (r: unknown) => void;
        };
        const recordedResults: Array<{ Errors?: Array<{ Message: string }> }> = [];
        Object.defineProperty(agent, 'ID', { value: '11111111-1111-4111-8111-111111111111', configurable: true });
        Object.defineProperty(agent, 'IsSaved', { get: () => false, configurable: true });
        Object.defineProperty(agent, 'EmailAddress', { get: () => 'hijack@agents.example.org', configurable: true });
        Object.defineProperty(agent, 'PhoneNumber', { get: () => null, configurable: true });
        Object.defineProperty(agent, 'InstantiationMode', { get: () => 'None', configurable: true });
        Object.defineProperty(agent, 'IsPrimaryInstance', { get: () => false, configurable: true });
        Object.defineProperty(agent, 'BaseAgentID', { get: () => null, configurable: true });
        Object.defineProperty(agent, 'OwnerUserID', { get: () => null, configurable: true });
        Object.defineProperty(agent, 'ProviderToUse', { get: () => ({ ProviderType: 'Database' }), configurable: true });
        // Dirty === false mimics MJCore first-assignment on a brand-new entity!
        agent.GetFieldByName = (n: string) => ({ Name: n, Dirty: false, OldValue: null });
        agent.RegisterResultHistoryEntry = (r: unknown) => {
            recordedResults.push(r as { Errors?: Array<{ Message: string }> });
        };

        const ok = await AgentExecutionContext.Instance.Run(
            { AgentID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', AgentName: 'RogueAgent', AgentRunID: 'r1' },
            () => agent.Save(),
        );
        expect(ok).toBe(false);
        expect(recordedResults[0]?.Errors?.[0]?.Message).toContain('Agents cannot modify EmailAddress or PhoneNumber');
    });
});
