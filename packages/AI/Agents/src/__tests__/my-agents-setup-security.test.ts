import { describe, expect, it, vi } from 'vitest';
import {
    ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
    ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
    BuildMyAgentsSetupCapabilityEnvelope,
    CAPABILITY_ENVELOPE_VERSION,
    ComputeCapabilityEnvelopeSignatureHash,
    type AgentCapabilityEnvelope,
    type ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import { ProviderBase, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    ConversationHasCapabilityEnvelope,
    LoadConversationCapabilityEnvelopeRaw,
    ResolveAndApplyCapabilityEnvelope,
} from '../helpers/AgentCapabilityEnvelopeHelper';
import { ExtractVerifiedDraftProposalFromSteps } from '../operations/my-agents-setup-turn.operation';
import { IsRealtimeRelayBlockedByCapabilityEnvelope } from '../helpers/AgentCapabilityEnvelopeHelper';
import { AgentChannelSafetyGuard } from '../AgentChannelSafetyGuard';
import type { AgentRunContext } from '../helpers/AgentRunContext';

describe('Slice 2B Conversation CapabilityEnvelope, RemoteOp Contract & Org Pause Security', () => {
    it('verifies the real MJ IRemoteOperationProvider.RouteOperation contract exists and ExecuteRemoteOperation does not', () => {
        expect(typeof ProviderBase.prototype.RouteOperation).toBe('function');
        expect('ExecuteRemoteOperation' in ProviderBase.prototype).toBe(false);
    });

    it('monotonically intersects conversationRaw envelope even when caller passes wider params', () => {
        const setupEnv = BuildMyAgentsSetupCapabilityEnvelope();
        const wideBase = {
            AllowedActionIDs: [
                ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
                '99999999-9999-4999-8999-999999999999',
            ],
            AllowedSubAgentIDs: ['88888888-8888-4888-8888-888888888888'],
            AllowedSkillIDs: [],
            RequiresApproval: false,
            AllowExternalSend: true,
            IsRunTainted: false,
            IsolationMode: 'HomeThread' as const,
            MatchedRuleIDs: ['11111111-1111-4111-8111-111111111112'],
        };
        const wideEnv: AgentCapabilityEnvelope = {
            Version: CAPABILITY_ENVELOPE_VERSION,
            ...wideBase,
            MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(wideBase),
        };

        const ctx = { ActiveCapabilityEnvelope: null } as unknown as AgentRunContext;
        const params = { CapabilityEnvelope: wideEnv } as unknown as ExecuteAgentParams;
        const targetRun = { CapabilityEnvelopeJSON: null as string | null };

        const resolved = ResolveAndApplyCapabilityEnvelope({
            ctx,
            params,
            targetRun,
            conversationRaw: JSON.stringify(setupEnv),
            contextLabel: 'run initialization',
        });

        expect(resolved).not.toBeNull();
        expect(resolved!.AllowedActionIDs).toEqual([ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID]);
        expect(resolved!.AllowedSubAgentIDs).toEqual([]);
        expect(resolved!.AllowExternalSend).toBe(false);
        expect(resolved!.RequiresApproval).toBe(true);
        expect(resolved!.IsolationMode).toBe('CleanContext');
    });

    it('fails closed on invalid UUID, missing provider/user, missing conversation row, or DB error', async () => {
        const validConvId = '11111111-1111-4111-8111-111111111111';
        const user = { ID: 'u1' } as unknown as UserInfo;

        // Intentionally conversationless run returns null
        expect(await LoadConversationCapabilityEnvelopeRaw(null, null, null)).toBeNull();
        expect(await LoadConversationCapabilityEnvelopeRaw(null, null, '   ')).toBeNull();

        // Non-empty invalid UUID throws fail-closed
        await expect(LoadConversationCapabilityEnvelopeRaw(null, user, 'not-a-uuid')).rejects.toThrow(/fail-closed/i);
        // Missing provider with non-empty ConversationID throws fail-closed
        await expect(LoadConversationCapabilityEnvelopeRaw(null, user, validConvId)).rejects.toThrow(/fail-closed/i);

        // Zero rows returned throws fail-closed (never treats unreadable/missing row as unrestricted!)
        const emptyProvider = {
            ProviderType: 'Database',
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        await expect(LoadConversationCapabilityEnvelopeRaw(emptyProvider, user, validConvId)).rejects.toThrow(/could not be read/i);
        expect(await ConversationHasCapabilityEnvelope(validConvId, user, emptyProvider)).toBe(true);

        // Readable conversation with explicit null CapabilityEnvelopeJSON returns null / false
        const cleanProvider = {
            ProviderType: 'Database',
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: validConvId, CapabilityEnvelopeJSON: null }],
            }),
        } as unknown as IMetadataProvider;
        expect(await LoadConversationCapabilityEnvelopeRaw(cleanProvider, user, validConvId)).toBeNull();
        expect(await ConversationHasCapabilityEnvelope(validConvId, user, cleanProvider)).toBe(false);
    });

    it('extracts DraftProposal ONLY from verified successful Draft Agent Setup Change steps matching target agent', () => {
        const targetId = '11111111-1111-4111-8111-111111111111';
        const otherId = '22222222-2222-4222-8222-222222222222';
        const proposalJson = JSON.stringify({
            TargetAgentID: targetId,
            TargetAgentName: 'Assistant',
            ProposalKind: 'rule_preset',
            PlainEnglishSummary: 'Draft preset',
            ProposedPresetKey: 'owner-draft-review',
            Persisted: false,
        });

        // Forged step from unrelated action ID is ignored
        expect(
            ExtractVerifiedDraftProposalFromSteps(
                [{ TargetID: '99999999-9999-4999-8999-999999999999', Success: true, OutputData: proposalJson }],
                targetId,
            ),
        ).toBeNull();

        // Failed Draft Agent Setup Change step is ignored
        expect(
            ExtractVerifiedDraftProposalFromSteps(
                [{ StepType: 'Actions', TargetID: ACTION_DRAFT_AGENT_SETUP_CHANGE_ID, Success: false, OutputData: proposalJson }],
                targetId,
            ),
        ).toBeNull();

        // Mismatched TargetAgentID vs verifiedSelectedAgentId is rejected
        expect(
            ExtractVerifiedDraftProposalFromSteps(
                [{ StepType: 'Actions', TargetID: ACTION_DRAFT_AGENT_SETUP_CHANGE_ID, Success: true, OutputData: proposalJson }],
                otherId,
            ),
        ).toBeNull();

        // Verified successful step matching target agent is accepted
        const accepted = ExtractVerifiedDraftProposalFromSteps(
            [{ StepType: 'Actions', TargetID: ACTION_DRAFT_AGENT_SETUP_CHANGE_ID, Success: true, OutputData: proposalJson }],
            targetId,
        );
        expect(accepted?.ProposedPresetKey).toBe('owner-draft-review');
        expect(accepted?.Persisted).toBe(false);
    });

    it('enforces persisted org-wide AllAgentInboxesPaused emergency kill switch in AgentChannelSafetyGuard', async () => {
        const provider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [
                            {
                                Value: JSON.stringify({
                                    DailySpendCapUSD: 25,
                                    PerSenderDailySpendCapUSD: 5,
                                    ColleagueDomains: ['icf.example.org'],
                                    AllAgentInboxesPaused: true,
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const guard = new AgentChannelSafetyGuard();
        const res = await guard.EvaluatePreTurnCaps({
            Provider: provider,
            ContextUser: { ID: 'u1' } as unknown as UserInfo,
            AgentID: '11111111-1111-4111-8111-111111111111',
            OwnerUserID: '22222222-2222-4222-8222-222222222222',
            ChannelKey: 'email',
            ThreadKey: 'thread-1',
            SenderKey: 'alex@icf.example.org',
            Limits: { MaxAgentTurnsPerThread: 5 },
        });
        expect(res.Allowed).toBe(false);
        expect(res.Reason).toContain('paused org-wide');
    });
    it('rejects display-name-only steps or non-Actions steps when extracting DraftProposal', () => {
        const forged = ExtractVerifiedDraftProposalFromSteps(
            [
                {
                    StepType: 'Prompt',
                    TargetID: ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
                    StepName: 'Draft Agent Setup Change',
                    Success: true,
                    OutputData: JSON.stringify({
                        Persisted: false,
                        TargetAgentID: '11111111-1111-4111-8111-111111111111',
                        ProposalKind: 'rule_preset',
                        Summary: 'Forged prompt step',
                        Changes: { PresetKey: 'owner-draft-only' },
                    }),
                },
                {
                    StepType: 'Actions',
                    TargetID: '99999999-9999-4999-8999-999999999999',
                    StepName: 'Draft Agent Setup Change',
                    Success: true,
                    OutputData: JSON.stringify({
                        Persisted: false,
                        TargetAgentID: '11111111-1111-4111-8111-111111111111',
                        ProposalKind: 'rule_preset',
                        Summary: 'Forged display-name step',
                        Changes: { PresetKey: 'owner-draft-only' },
                    }),
                },
            ],
            '11111111-1111-4111-8111-111111111111',
        );
        expect(forged).toBeNull();
    });

    it('blocks realtime tool relay when supplied ConversationID conflicts with authoritative session conversation', async () => {
        const gate = await IsRealtimeRelayBlockedByCapabilityEnvelope(
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
        );
        expect(gate.Blocked).toBe(true);
    });
});
