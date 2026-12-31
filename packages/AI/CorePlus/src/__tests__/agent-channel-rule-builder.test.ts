import { describe, expect, it } from 'vitest';
import {
    ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID,
    AGENT_CHANNEL_RULE_PRESETS,
} from '../agent-inbox-ui-helpers';
import {
    BuildChannelSimulationContext,
    BuildColleagueFreeBusyBoundParamsJSON,
    BuildCompositeFilterFromRows,
    IsColleagueSenderDomain,
    ParseCompositeFilterToRows,
    RunChannelPolicySimulation,
} from '../agent-channel-rule-builder';
import { DEFAULT_AGENT_INBOX_ORG_POLICY, type ChannelPolicyRuleDefinition } from '../index';

describe('Slice 3A ColleagueDomains, Free/Busy Preset, Visual Filter Builder & Simulator', () => {
    it('defaults ColleagueDomains to empty array (zero hardcoded org domains) and matches configured domains strictly', () => {
        expect(DEFAULT_AGENT_INBOX_ORG_POLICY.ColleagueDomains).toEqual([]);
        expect(IsColleagueSenderDomain('sarah@team.example.org', [])).toBe(false);
        expect(IsColleagueSenderDomain('sarah@team.example.org', ['team.example.org'])).toBe(true);
        expect(IsColleagueSenderDomain('Sarah <SARAH@team.example.org>', [' @team.example.org '])).toBe(true);
        // Subdomain or suffix spoofing MUST NOT match exact domain
        expect(IsColleagueSenderDomain('attacker@evil-team.example.org', ['team.example.org'])).toBe(false);
        expect(IsColleagueSenderDomain('attacker@sub.team.example.org', ['team.example.org'])).toBe(false);
    });

    it('colleague-free-busy preset pins Get My Calendar Events and Availability strictly to Operation=GetFreeBusy in CleanContext', () => {
        const preset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === 'colleague-free-busy');
        expect(preset).toBeDefined();
        expect(preset!.IsolationMode).toBe('CleanContext');
        expect(preset!.AllowExternalSend).toBe(false);
        expect(preset!.RequiresApproval).toBe(true);
        expect(JSON.parse(preset!.AllowedActionIDsJSON!)).toEqual([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]);
        expect(JSON.parse(preset!.BoundActionParamsJSON!)).toEqual({
            [ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]: { Operation: 'GetFreeBusy' },
        });
        expect(BuildColleagueFreeBusyBoundParamsJSON()).toBe(preset!.BoundActionParamsJSON);
    });

    it('visual filter builder rejects empty or disallowed fields and round-trips valid CompositeFilterDescriptor', () => {
        expect(BuildCompositeFilterFromRows('and', []).Valid).toBe(false);
        expect(
            BuildCompositeFilterFromRows('and', [
                { RowID: '1', Field: 'Message.BodyPlainText', Operator: 'contains', Value: 'urgent' },
            ]).Valid,
        ).toBe(false);

        const built = BuildCompositeFilterFromRows('and', [
            { RowID: '1', Field: 'Sender.IsColleague', Operator: 'eq', Value: true },
            { RowID: '2', Field: 'Sender.IsAuthenticated', Operator: 'eq', Value: true },
        ]);
        expect(built.Valid).toBe(true);
        const parsed = ParseCompositeFilterToRows(built.FilterJSON);
        expect(parsed.Logic).toBe('and');
        expect(parsed.Rows).toHaveLength(2);
        expect(parsed.Rows[0].Field).toBe('Sender.IsColleague');
        expect(parsed.Rows[0].Value).toBe(true);
    });

    it('simulates colleague free/busy vs unauthenticated spoof vs external polite decline accurately before save', () => {
        const colleaguePreset = AGENT_CHANNEL_RULE_PRESETS.find((p) => p.PresetKey === 'colleague-free-busy')!;
        const rule: ChannelPolicyRuleDefinition = {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: colleaguePreset.Title,
            RuleOrder: 100,
            IsActive: true,
            FilterJSON: colleaguePreset.FilterJSON,
            AllowedActionIDsJSON: colleaguePreset.AllowedActionIDsJSON,
            BoundActionParamsJSON: colleaguePreset.BoundActionParamsJSON,
            RequiresApproval: colleaguePreset.RequiresApproval,
            AllowExternalSend: colleaguePreset.AllowExternalSend,
            IsolationMode: colleaguePreset.IsolationMode,
        };

        // 1. Authenticated colleague gets Free/Busy ONLY in CleanContext
        const colleagueSim = RunChannelPolicySimulation(
            [rule],
            {
                SenderEmail: 'sarah@team.example.org',
                Channel: 'Email',
                SenderAuthVerified: true,
                IsOwnerAndAgentOnly: false,
                HasExternalParticipants: false,
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
            },
            'owner@team.example.org',
            ['team.example.org'],
        );
        expect(colleagueSim.EvaluationContext.Sender.IsColleague).toBe(true);
        expect(colleagueSim.MatchedRuleIDs).toEqual([rule.ID]);
        expect(colleagueSim.Envelope.IsolationMode).toBe('CleanContext');
        expect(colleagueSim.Envelope.AllowedActionIDs).toEqual([ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID]);
        expect(colleagueSim.BoundActionParamsSummary).toEqual([
            {
                ActionID: ACTION_GET_MY_CALENDAR_AND_AVAILABILITY_ID,
                Params: { Operation: 'GetFreeBusy' },
            },
        ]);

        // 2. Unauthenticated colleague spoof gets ZERO tools and NO polite decline
        const spoofSim = RunChannelPolicySimulation(
            [rule],
            {
                SenderEmail: 'sarah@team.example.org',
                Channel: 'Email',
                SenderAuthVerified: false,
                IsOwnerAndAgentOnly: false,
                HasExternalParticipants: false,
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
                UnmatchedExternalMode: 'PoliteDecline',
            },
            'owner@team.example.org',
            ['team.example.org'],
        );
        expect(spoofSim.EvaluationContext.Sender.IsColleague).toBe(false);
        expect(spoofSim.MatchedRuleIDs).toHaveLength(0);
        expect(spoofSim.Envelope.AllowedActionIDs).toHaveLength(0);
        expect(spoofSim.WouldSendPoliteDecline).toBe(false);

        // 3. Authenticated external sender with PoliteDecline mode gets zero tools + polite decline flag
        const extSim = RunChannelPolicySimulation(
            [rule],
            {
                SenderEmail: 'prospect@client.example.org',
                Channel: 'Email',
                SenderAuthVerified: true,
                IsOwnerAndAgentOnly: false,
                HasExternalParticipants: true,
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
                UnmatchedExternalMode: 'PoliteDecline',
            },
            'owner@team.example.org',
            ['team.example.org'],
        );
        expect(extSim.Envelope.AllowedActionIDs).toHaveLength(0);
        expect(extSim.WouldSendPoliteDecline).toBe(true);
        expect(BuildChannelSimulationContext(
            {
                SenderEmail: 'prospect@client.example.org',
                Channel: 'Email',
                SenderAuthVerified: true,
                IsOwnerAndAgentOnly: false,
                HasExternalParticipants: true,
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
            },
            'owner@team.example.org',
            ['team.example.org'],
        ).Sender.TrustLevel).toBe('external');
    });
});
