import { describe, it, expect } from 'vitest';
import {
    AGENT_CHANNEL_RULE_PRESETS,
    BuildAgentEmailSuggestions,
    FormatChannelPolicyRulesToPlainEnglish,
    ParseMessageProvenanceForUI,
    RESERVED_AGENT_EMAIL_LOCAL_PARTS,
    ValidateAgentEmailLocalPart,
} from '../agent-inbox-ui-helpers';
import { ValidateChannelPolicyRuleFilter } from '../agent-capability-envelope';

describe('Slice 1E L0 Agent Inbox UI helpers', () => {
    it('blocks reserved system email local-parts and validates syntax', () => {
        for (const reserved of ['postmaster', 'ABUSE', 'admin', 'support', 'noreply', 'security']) {
            const res = ValidateAgentEmailLocalPart(reserved);
            expect(res.Valid).toBe(false);
            expect(res.Reason).toBe('reserved');
        }
        expect(RESERVED_AGENT_EMAIL_LOCAL_PARTS.has('postmaster')).toBe(true);
        expect(ValidateAgentEmailLocalPart('a').Valid).toBe(false);
        expect(ValidateAgentEmailLocalPart('bad..dots').Valid).toBe(false);
        expect(ValidateAgentEmailLocalPart('has space').Valid).toBe(false);
        expect(ValidateAgentEmailLocalPart('Pepper.CoS').Valid).toBe(true);
        expect(ValidateAgentEmailLocalPart('Pepper.CoS').NormalizedLocalPart).toBe('pepper.cos');
    });

    it('builds non-enumerating email suggestions incorporating owner first name and domain', () => {
        const suggestions = BuildAgentEmailSuggestions('pepper', 'Alex Rivera', 'agents.example.org');
        expect(suggestions).toContain('pepper-alex@agents.example.org');
        expect(suggestions.every((s) => s.endsWith('@agents.example.org'))).toBe(true);
        expect(suggestions.length).toBeGreaterThanOrEqual(2);
    });

    it('ships starter presets with valid allowlisted CompositeFilter JSON and 0 auto-sent external replies', () => {
        expect(AGENT_CHANNEL_RULE_PRESETS.length).toBeGreaterThanOrEqual(3);
        for (const preset of AGENT_CHANNEL_RULE_PRESETS) {
            expect(preset.AllowExternalSend).toBe(false);
            expect(preset.RequiresApproval).toBe(true);
            const validation = ValidateChannelPolicyRuleFilter(preset.FilterJSON);
            expect(validation.Valid).toBe(true);
        }
    });

    it('formats active channel policy rules into plain-English sentences and audience classification', () => {
        const none = FormatChannelPolicyRulesToPlainEnglish([], 'Pepper');
        expect(none.AudienceKind).toBe('None');
        expect(none.AudienceHeadline).toBe('No one yet');

        const ownerOnly = FormatChannelPolicyRulesToPlainEnglish(
            [
                {
                    Name: 'Owner Private',
                    IsActive: true,
                    FilterJSON: AGENT_CHANNEL_RULE_PRESETS[0].FilterJSON,
                    AllowedActionIDsJSON: '["11111111-1111-4111-8111-111111111111"]',
                    RequiresApproval: true,
                    AllowExternalSend: false,
                    IsolationMode: 'HomeThread',
                    PresetKey: 'owner-private-tasks',
                },
            ],
            'Pepper'
        );
        expect(ownerOnly.AudienceKind).toBe('OwnerOnly');
        expect(ownerOnly.AudienceHeadline).toBe('You only');
        expect(ownerOnly.Sentences[0]).toContain('Pepper');
        expect(ownerOnly.Sentences[0]).toContain('skills and actions allowed');
    });

    it('parses message provenance and quarantine fields safely without throwing on bad JSON', () => {
        const held = ParseMessageProvenanceForUI({
            TrustState: 'Quarantined',
            SanitizerStatus: 'Held',
            SanitizerSummaryJSON: JSON.stringify({ Reasons: ['Hidden HTML text stripped', 'Prompt override marker'] }),
            RuleEvaluationJSON: JSON.stringify({
                MatchedRuleNames: ['Owner draft & review'],
                RequiresApproval: true,
                IsolationMode: 'CleanContext',
            }),
            AgentHandledAt: '2026-12-30T15:00:00Z',
        });
        expect(held.IsHeldOrQuarantined).toBe(true);
        expect(held.SanitizerReasonSummary).toContain('Hidden HTML text stripped');
        expect(held.MatchedRuleNames).toEqual(['Owner draft & review']);
        expect(held.AgentHandledAt).toBe('2026-12-30T15:00:00Z');

        const corrupt = ParseMessageProvenanceForUI({
            TrustState: 'OwnerTrusted',
            SanitizerStatus: 'Clean',
            SanitizerSummaryJSON: '{bad-json',
            RuleEvaluationJSON: '{bad-json',
        });
        expect(corrupt.IsHeldOrQuarantined).toBe(false);
        expect(corrupt.MatchedRuleNames).toEqual([]);
    });

    it('auth-only filter is never misclassified as OwnerOnly and presets have distinct filters & explicit allowlists', () => {
        const summary = FormatChannelPolicyRulesToPlainEnglish(
            [
                {
                    Name: 'Any Authenticated',
                    IsActive: true,
                    FilterJSON: JSON.stringify({
                        logic: 'and',
                        filters: [{ field: 'Sender.IsAuthenticated', operator: 'eq', value: true }],
                    }),
                    AllowedActionIDsJSON: '[]',
                    RequiresApproval: true,
                    AllowExternalSend: false,
                    IsolationMode: 'CleanContext',
                },
            ],
            'Pepper',
        );
        expect(summary.AudienceKind).toBe('Open');
        expect(summary.AudienceHeadline).not.toBe('You only');

        const filterSet = new Set(AGENT_CHANNEL_RULE_PRESETS.map((pr) => pr.FilterJSON));
        expect(filterSet.size).toBe(AGENT_CHANNEL_RULE_PRESETS.length);
        const draftReview = AGENT_CHANNEL_RULE_PRESETS.find((pr) => pr.PresetKey === 'owner-draft-review');
        const triageOnly = AGENT_CHANNEL_RULE_PRESETS.find((pr) => pr.PresetKey === 'owner-triage-only');
        expect(draftReview?.AllowedActionIDsJSON).toBe('[]');
        expect(triageOnly?.AllowedActionIDsJSON).toBe('[]');
    });
});
