import { describe, it, expect, vi } from 'vitest';
import {
    AGENT_INBOX_APPLY_PRESET_OP_KEY,
    AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY,
    AGENT_INBOX_GET_OVERVIEW_OP_KEY,
    AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY,
    AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY,
    AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
} from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import {
    AgentInboxApplyPolicyPresetServerOperation,
    AgentInboxCreatePersonalAgentServerOperation,
    AgentInboxGetAgentOverviewServerOperation,
    AgentInboxUpdateAgentHandleServerOperation,
} from '../operations/agent-inbox.operations';
import {
    AgentInboxSaveChannelPolicyRuleServerOperation,
    AgentInboxSimulateChannelPolicyServerOperation,
} from '../operations/agent-inbox-rules.operations';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const POLICY_ID = '44444444-4444-4444-8444-444444444444';
const CHANNEL_ID = '55555555-5555-4555-8555-555555555555';

const ownerUser = { ID: OWNER_ID, Name: 'Alex Mercer', Email: 'alex@team.example.org', IsActive: true } as UserInfo;
const otherUser = { ID: OTHER_USER_ID, Name: 'Other User', Email: 'other@external.example.org', IsActive: true } as UserInfo;

function makeServerCtx(provider: IMetadataProvider, user: UserInfo): RemoteOpServerContext {
    return { provider, user, emitProgress: () => undefined };
}

describe('Agent Inbox Remotable Operations (Security & Correctness)', () => {
    it('exports expected stable operation keys and disallows scope-limited principals', () => {
        const ops = [
            new AgentInboxGetAgentOverviewServerOperation(),
            new AgentInboxUpdateAgentHandleServerOperation(),
            new AgentInboxApplyPolicyPresetServerOperation(),
            new AgentInboxCreatePersonalAgentServerOperation(),
            new AgentInboxSaveChannelPolicyRuleServerOperation(),
            new AgentInboxSimulateChannelPolicyServerOperation(),
        ];
        expect(ops.map((o) => o.OperationKey)).toEqual([
            AGENT_INBOX_GET_OVERVIEW_OP_KEY,
            AGENT_INBOX_UPDATE_HANDLE_OP_KEY,
            AGENT_INBOX_APPLY_PRESET_OP_KEY,
            AGENT_INBOX_CREATE_PERSONAL_AGENT_OP_KEY,
            AGENT_INBOX_SAVE_CHANNEL_RULE_OP_KEY,
            AGENT_INBOX_SIMULATE_CHANNEL_POLICY_OP_KEY,
        ]);
        for (const op of ops) {
            expect(op.AllowScopeLimitedPrincipals).toBe(false);
        }
    });

    it('blocks cross-user IDOR on GetAgentOverview, UpdateAgentHandle, and SimulateChannelPolicy', async () => {
        const provider = {
            GetEntityObject: vi.fn(async () => ({
                ID: AGENT_ID,
                Name: 'Pepper',
                ParentID: '99999999-9999-4999-8999-999999999999',
                OwnerUserID: OWNER_ID,
                EmailAddress: 'pepper@agents.example.org',
                Load: vi.fn(async () => true),
                Save: vi.fn(async () => true),
            })),
        } as unknown as IMetadataProvider;

        const overviewRes = await new AgentInboxGetAgentOverviewServerOperation().ExecuteServer(
            { AgentID: AGENT_ID },
            makeServerCtx(provider, otherUser),
        );
        expect(overviewRes.Success).toBe(false);
        expect(overviewRes.ResultCode).toBe('FORBIDDEN');

        const updRes = await new AgentInboxUpdateAgentHandleServerOperation().ExecuteServer(
            { AgentID: AGENT_ID, LocalPart: 'hijack', Domain: 'agents.example.org' },
            makeServerCtx(provider, otherUser),
        );
        expect(updRes.Success).toBe(false);
        expect(updRes.ResultCode).toBe('FORBIDDEN');

        const simRes = await new AgentInboxSimulateChannelPolicyServerOperation().ExecuteServer(
            {
                AgentID: AGENT_ID,
                SenderEmail: 'colleague@team.example.org',
                IsAuthenticated: true,
                IsOwnerAndAgentOnly: false,
                HasExternalParticipants: false,
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
                UnmatchedExternalMode: 'none',
            },
            makeServerCtx(provider, otherUser),
        );
        expect(simRes.Success).toBe(false);
        expect(simRes.ResultCode).toBe('FORBIDDEN');
    });

    it('propagates policy creation failure and persists phone identity in CreatePersonalAgent', async () => {
        const savedPhones: Array<Record<string, unknown>> = [];
        const provider = {
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: AI Agents') {
                    return {
                        ID: AGENT_ID,
                        Name: 'Pepper',
                        OwnerUserID: OWNER_ID,
                        Load: vi.fn(async () => true),
                        Save: vi.fn(async () => true),
                    };
                }
                if (entityName === 'MJ: AI Bridge Agent Identities') {
                    const rec: Record<string, unknown> = {
                        ID: '77777777-7777-4777-8777-777777777777',
                        NewRecord: vi.fn(),
                        Save: vi.fn(async () => {
                            savedPhones.push({ ...rec });
                            return true;
                        }),
                    };
                    return rec;
                }
                if (entityName === 'MJ: AI Agent User Policies') {
                    return {
                        NewRecord: vi.fn(),
                        LatestResult: { CompleteMessage: 'Policy DB write rejected' },
                        Save: vi.fn(async () => false),
                    };
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const res = await new AgentInboxCreatePersonalAgentServerOperation().ExecuteServer(
            {
                AgentID: AGENT_ID,
                PhoneNumber: '+15555550199',
                PhoneVerified: true,
                StarterPresetKey: 'owner-private-tasks',
            },
            makeServerCtx(provider, ownerUser),
        );
        expect(savedPhones).toHaveLength(1);
        expect(savedPhones[0].IdentityValue).toBe('+15555550199');
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('SAVE_FAILED');
    });

    it('enforces AllowExternalSend=false and RequiresApproval=true in ApplyPolicyPreset', async () => {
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
