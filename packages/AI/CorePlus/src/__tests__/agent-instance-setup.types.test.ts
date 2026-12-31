import { describe, expect, it } from 'vitest';
import {
    ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
    ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
    ACTION_SIMULATE_AGENT_CHANNEL_MESSAGE_ID,
    AGENT_INSTANCE_SETUP_SKILL_ID,
    BuildMyAgentsSetupCapabilityEnvelope,
    ClassifyCredentialExpiry,
    ComputeCredentialExpiryWarningDays,
    IsActionAllowedByCapabilityEnvelope,
    IsExchangeRbacPropagationError,
    IsSubAgentAllowedByCapabilityEnvelope,
    ParseAgentInboxOrgPolicyConfig,
    TryParseAgentSetupDraftProposal,
} from '../index';

describe('agent-instance-setup.types', () => {
    it('builds a setup-only CapabilityEnvelope allowing only the 3 setup actions and zero sub-agents', () => {
        const env = BuildMyAgentsSetupCapabilityEnvelope();
        expect(env.AllowedActionIDs).toEqual([
            ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID,
            ACTION_DRAFT_AGENT_SETUP_CHANGE_ID,
            ACTION_SIMULATE_AGENT_CHANNEL_MESSAGE_ID,
        ]);
        expect(env.AllowedSubAgentIDs).toEqual([]);
        expect(env.AllowedSkillIDs).toEqual([AGENT_INSTANCE_SETUP_SKILL_ID]);
        expect(env.AllowExternalSend).toBe(false);
        expect(env.RequiresApproval).toBe(true);
        expect(env.IsolationMode).toBe('CleanContext');

        expect(IsActionAllowedByCapabilityEnvelope(env, ACTION_GET_MY_AGENT_SETUP_SUMMARY_ID)).toBe(true);
        expect(IsActionAllowedByCapabilityEnvelope(env, '00000000-0000-4000-8000-000000000099')).toBe(false);
        expect(IsSubAgentAllowedByCapabilityEnvelope(env, '00000000-0000-4000-8000-000000000088')).toBe(false);
    });

    it('classifies expired, expiring, healthy, and unknown credentials distinctly', () => {
        const now = new Date('2026-12-30T00:00:00.000Z');
        expect(ClassifyCredentialExpiry('2026-12-20T00:00:00.000Z', 30, now)).toEqual({ State: 'expired', DaysRemaining: -10 });
        expect(ClassifyCredentialExpiry('2027-01-10T00:00:00.000Z', 30, now)).toEqual({ State: 'expiring', DaysRemaining: 11 });
        expect(ClassifyCredentialExpiry('2027-03-15T00:00:00.000Z', 30, now)).toEqual({ State: 'healthy', DaysRemaining: 75 });
        expect(ClassifyCredentialExpiry(null, 30, now)).toEqual({ State: 'unknown', DaysRemaining: null });
        expect(ComputeCredentialExpiryWarningDays('2027-01-10T00:00:00.000Z', 30, now)).toBe(11);
    });

    it('detects Exchange/Graph RBAC propagation errors without misclassifying generic HTTP 403 errors', () => {
        expect(IsExchangeRbacPropagationError('ErrorAccessDenied (403) ApplicationAccessPolicy')).toBe(true);
        expect(IsExchangeRbacPropagationError('Graph API 403 Access is denied for shared mailbox')).toBe(true);
        expect(IsExchangeRbacPropagationError('HTTP 403 Forbidden from generic CDN')).toBe(false);
        expect(IsExchangeRbacPropagationError('DNS NXDOMAIN timeout')).toBe(false);
    });

    it('parses and sanitizes persisted AgentInbox.OrgPoliciesJSON safely', () => {
        const cfg = ParseAgentInboxOrgPolicyConfig(
            JSON.stringify({
                DailySpendCapUSD: 15,
                PerSenderDailySpendCapUSD: 3,
                ColleagueDomains: [' @Acme.Example.Org ', 'invalid', 'acme.example.org'],
                AllAgentInboxesPaused: true,
                AgentEmailSubdomain: ' Agents.Acme.Example.Org ',
            }),
        );
        expect(cfg.DailySpendCapUSD).toBe(15);
        expect(cfg.PerSenderDailySpendCapUSD).toBe(3);
        expect(cfg.ColleagueDomains).toEqual(['acme.example.org']);
        expect(cfg.AllAgentInboxesPaused).toBe(true);
        expect(cfg.AgentEmailSubdomain).toBe('agents.acme.example.org');
    });

    it('parses only valid draft-only proposals with Persisted === false', () => {
        const valid = TryParseAgentSetupDraftProposal(
            JSON.stringify({
                TargetAgentID: '11111111-1111-4111-8111-111111111111',
                TargetAgentName: 'Assistant',
                ProposalKind: 'email_address',
                PlainEnglishSummary: 'Draft email change',
                ProposedEmailAddress: 'pepper.alex@agents.example.org',
                Persisted: false,
            }),
        );
        expect(valid?.ProposedEmailAddress).toBe('pepper.alex@agents.example.org');

        const forged = TryParseAgentSetupDraftProposal(
            JSON.stringify({
                TargetAgentID: '11111111-1111-4111-8111-111111111111',
                TargetAgentName: 'Assistant',
                ProposalKind: 'email_address',
                PlainEnglishSummary: 'Forged persisted flag',
                Persisted: true,
            }),
        );
        expect(forged).toBeNull();
    });
});
