import { describe, it, expect, vi } from 'vitest';
import {
    AGENT_INBOX_APPLY_PRESET_OP_KEY,
    AGENT_INBOX_GET_OVERVIEW_OP_KEY,
    AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import {
    AgentInboxApplyPolicyPresetServerOperation,
    AgentInboxGetAgentOverviewServerOperation,
    AgentInboxUpdateAgentHandleServerOperation,
} from '../operations/agent-inbox.operations';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const POLICY_ID = '44444444-4444-4444-8444-444444444444';
const CHANNEL_ID = '55555555-5555-4555-8555-555555555555';

const ownerUser = { ID: OWNER_ID, Name: 'Alex Mercer', IsActive: true } as UserInfo;
const otherUser = { ID: OTHER_USER_ID, Name: 'Other User', IsActive: true } as UserInfo;

function makeServerCtx(provider: IMetadataProvider, user: UserInfo): RemoteOpServerContext {
    return { provider, user, emitProgress: () => undefined };
}

describe('Agent Inbox Remotable Operations (1E)', () => {
    it('exports expected stable operation keys and disallows magic-link scope', () => {
        const getOp = new AgentInboxGetAgentOverviewServerOperation();
        const updOp = new AgentInboxUpdateAgentHandleServerOperation();
        const presetOp = new AgentInboxApplyPolicyPresetServerOperation();

        expect(getOp.OperationKey).toBe(AGENT_INBOX_GET_OVERVIEW_OP_KEY);
        expect(updOp.OperationKey).toBe(AGENT_INBOX_UPDATE_HANDLE_OP_KEY);
        expect(presetOp.OperationKey).toBe(AGENT_INBOX_APPLY_PRESET_OP_KEY);
        expect(getOp.AllowScopeLimitedPrincipals).toBeFalsy();
        expect(updOp.AllowScopeLimitedPrincipals).toBeFalsy();
        expect(presetOp.AllowScopeLimitedPrincipals).toBeFalsy();
    });

    it('rejects cross-user AgentInbox.UpdateAgentHandle mutations fail-closed', async () => {
        const op = new AgentInboxUpdateAgentHandleServerOperation();
        const provider = {
            GetEntityObject: vi.fn(async () => ({
                ID: AGENT_ID,
                OwnerUserID: OWNER_ID,
                EmailAddress: 'pepper@agents.example.org',
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;

        const res = await op.ExecuteServer(
            { AgentID: AGENT_ID, LocalPart: 'hijack', Domain: 'agents.example.org' },
            makeServerCtx(provider, otherUser),
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
    });

    it('enforces AllowExternalSend=false and RequiresApproval=true in AgentInbox.ApplyPolicyPreset', async () => {
        const op = new AgentInboxApplyPolicyPresetServerOperation();
        const savedRules: Array<Record<string, unknown>> = [];

        const provider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agent User Policy Communication Channels') {
                    return {
                        Success: true,
                        Results: [{ ID: CHANNEL_ID, CommunicationBaseMessageTypeID: 'E3D5A0B2-5E7C-4A2E-9F1E-3B6A9C8D2E01' }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: AI Agent User Policies') {
                    return {
                        ID: POLICY_ID,
                        AgentID: AGENT_ID,
                        UserID: OWNER_ID,
                        Load: vi.fn(async () => true),
                    };
                }
                const record: Record<string, unknown> = {
                    ID: '66666666-6666-4666-8666-666666666666',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedRules.push({ ...record });
                        return true;
                    }),
                };
                return record;
            }),
        } as unknown as IMetadataProvider;

        const res = await op.ExecuteServer(
            { AgentID: AGENT_ID, PolicyID: POLICY_ID, PresetKey: 'owner-private-tasks' },
            makeServerCtx(provider, ownerUser),
        );
        expect(res.Success).toBe(true);
        expect(res.Output?.ChannelID).toBe(CHANNEL_ID);
        expect(savedRules).toHaveLength(1);
        expect(savedRules[0].AllowExternalSend).toBe(false);
        expect(savedRules[0].RequiresApproval).toBe(true);
    });
});
