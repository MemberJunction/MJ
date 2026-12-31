import { describe, it, expect } from 'vitest';
import {
    CAPABILITY_ENVELOPE_VERSION,
    ComputeCapabilityEnvelopeSignatureHash,
    EvaluateChannelPolicyRuleFilter,
    EvaluateChannelPolicyRules,
    IntersectCapabilityEnvelopes,
    IsActionAllowedByCapabilityEnvelope,
    IsDraftForApprovalActionName,
    IsDirectExternalSendActionName,
    IsSkillAllowedByCapabilityEnvelope,
    IsSubAgentAllowedByCapabilityEnvelope,
    ParseCapabilityEnvelopeJSON,
    MergeEnvelopeBoundActionParams,
    ParseWakeCapabilityEnvelope,
    ValidateChannelPolicyRuleFilter,
    type ChannelPolicyEvaluationContext,
    type ChannelPolicyRuleDefinition,
} from '../agent-capability-envelope';

const ACT_RESCHEDULE = '11111111-1111-4111-8111-111111111101';
const ACT_BRIEF = '11111111-1111-4111-8111-111111111102';
const ACT_CREATE_TASK = '11111111-1111-4111-8111-111111111103';
const ACT_DRAFT_REPLY = '11111111-1111-4111-8111-111111111104';
const ACT_RUN_VIEW = '11111111-1111-4111-8111-111111111105';
const ACT_EXEC_AGENT = '11111111-1111-4111-8111-111111111106';
const SUB_RESEARCH = '22222222-2222-4222-8222-222222222201';
const SUB_BILLING = '22222222-2222-4222-8222-222222222202';
const SKILL_INBOX = '33333333-3333-4333-8333-333333333301';
const SKILL_CALENDAR = '33333333-3333-4333-8333-333333333302';

function makeContext(overrides?: Partial<{
    Sender: Partial<ChannelPolicyEvaluationContext['Sender']>;
    Thread: Partial<ChannelPolicyEvaluationContext['Thread']>;
    Message: Partial<ChannelPolicyEvaluationContext['Message']>;
}>): ChannelPolicyEvaluationContext {
    return {
        Sender: {
            TrustLevel: 'owner',
            Address: 'alex@example.org',
            Domain: 'example.org',
            IsOwner: true,
            IsColleague: true,
            IsAuthenticated: true,
            ...(overrides?.Sender ?? {}),
        },
        Thread: {
            HasExternalParticipants: false,
            ParticipantCount: 2,
            IsOwnerAndAgentOnly: true,
            Channel: 'Email',
            ...(overrides?.Thread ?? {}),
        },
        Message: {
            HasQuotedOrForwardedText: false,
            HasAttachments: false,
            TrustState: 'Trusted',
            SanitizerStatus: 'Clean',
            Subject: 'Reschedule Thursday review',
            ...(overrides?.Message ?? {}),
        },
    };
}

describe('Slice 1C: AgentCapabilityEnvelope, Allowlisted CompositeFilter & True Intersection Evaluator', () => {
    it('Gate 3: rejects empty, malformed, Related/List, unknown-field, or over-nested CompositeFilter definitions', () => {
        expect(ValidateChannelPolicyRuleFilter('').Valid).toBe(false);
        expect(ValidateChannelPolicyRuleFilter('{bad-json').Valid).toBe(false);
        expect(ValidateChannelPolicyRuleFilter(JSON.stringify({ logic: 'and', filters: [] })).Valid).toBe(false);
        expect(
            ValidateChannelPolicyRuleFilter(
                JSON.stringify({
                    logic: 'and',
                    filters: [{ related: { kind: 'forward', field: 'OwnerID' }, quantifier: 'any', where: { logic: 'and', filters: [] } }],
                })
            ).Valid
        ).toBe(false);
        expect(
            ValidateChannelPolicyRuleFilter(
                JSON.stringify({
                    logic: 'and',
                    filters: [{ list: { listId: ACT_BRIEF }, quantifier: 'any' }],
                })
            ).Valid
        ).toBe(false);
        expect(
            ValidateChannelPolicyRuleFilter(
                JSON.stringify({
                    logic: 'and',
                    filters: [{ field: 'User.SecretToken', operator: 'eq', value: 'x' }],
                })
            ).Valid
        ).toBe(false);

        // Runtime evaluation fails closed (returns Matched: false) on empty or invalid filter
        expect(EvaluateChannelPolicyRuleFilter(JSON.stringify({ logic: 'and', filters: [] }), makeContext()).Matched).toBe(false);
        expect(EvaluateChannelPolicyRuleFilter('not json', makeContext()).Matched).toBe(false);
    });

    it('Gate 1: zero matching rules yields zero tools, RequiresApproval=true, AllowExternalSend=false, CleanContext', () => {
        const res = EvaluateChannelPolicyRules([], makeContext());
        expect(res.Envelope.AllowedActionIDs).toEqual([]);
        expect(res.Envelope.AllowedSubAgentIDs).toEqual([]);
        expect(res.Envelope.AllowedSkillIDs).toEqual([]);
        expect(res.Envelope.RequiresApproval).toBe(true);
        expect(res.Envelope.AllowExternalSend).toBe(false);
        expect(res.Envelope.IsRunTainted).toBe(true);
        expect(res.Envelope.IsolationMode).toBe('CleanContext');
    });

    it('Gate 2: two matching rules compute strict SET INTERSECTION (weakest wins) and drop actions on bound param conflict', () => {
        const ruleBroad: ChannelPolicyRuleDefinition = {
            ID: 'rule-1',
            Name: 'Owner Private',
            RuleOrder: 10,
            IsActive: true,
            FilterJSON: JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Sender.IsOwner', operator: 'eq', value: true }],
            }),
            AllowedActionIDsJSON: JSON.stringify([ACT_RESCHEDULE, ACT_BRIEF, ACT_CREATE_TASK, ACT_DRAFT_REPLY]),
            AllowedSubAgentIDsJSON: JSON.stringify([SUB_RESEARCH, SUB_BILLING]),
            AllowedSkillIDsJSON: JSON.stringify([SKILL_INBOX, SKILL_CALENDAR]),
            BoundActionParamsJSON: JSON.stringify({
                [ACT_BRIEF]: { Scope: 'full' },
                [ACT_RESCHEDULE]: { FreeBusyOnly: false },
            }),
            RequiresApproval: false,
            AllowExternalSend: true,
            MaxAgentTurnsPerThread: 5,
            MaxRepliesPerThreadPerHour: 10,
            DailySpendCapUSD: 10,
            IsolationMode: 'HomeThread',
        };
        const ruleTight: ChannelPolicyRuleDefinition = {
            ID: 'rule-2',
            Name: 'Email Tightening Ceiling',
            RuleOrder: 20,
            IsActive: true,
            FilterJSON: JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Thread.Channel', operator: 'eq', value: 'Email' }],
            }),
            AllowedActionIDsJSON: JSON.stringify([ACT_BRIEF, ACT_RESCHEDULE, ACT_DRAFT_REPLY]),
            AllowedSubAgentIDsJSON: JSON.stringify([SUB_RESEARCH]),
            AllowedSkillIDsJSON: JSON.stringify([SKILL_INBOX]),
            BoundActionParamsJSON: JSON.stringify({
                [ACT_BRIEF]: { Scope: 'full' },
                [ACT_RESCHEDULE]: { FreeBusyOnly: true }, // conflicts with ruleBroad -> ACT_RESCHEDULE dropped!
            }),
            RequiresApproval: true,
            AllowExternalSend: false,
            MaxAgentTurnsPerThread: 2,
            MaxRepliesPerThreadPerHour: 4,
            DailySpendCapUSD: 2.5,
            IsolationMode: 'CleanContext',
        };

        const res = EvaluateChannelPolicyRules([ruleBroad, ruleTight], makeContext());
        expect(res.Envelope.AllowedActionIDs).toEqual([ACT_BRIEF, ACT_DRAFT_REPLY]);
        expect(res.Envelope.AllowedSubAgentIDs).toEqual([SUB_RESEARCH]);
        expect(res.Envelope.AllowedSkillIDs).toEqual([SKILL_INBOX]);
        expect(res.Envelope.RequiresApproval).toBe(true);
        expect(res.Envelope.AllowExternalSend).toBe(false);
        expect(res.Envelope.IsolationMode).toBe('CleanContext');
        expect(res.EffectiveMaxAgentTurnsPerThread).toBe(2);
        expect(res.EffectiveMaxRepliesPerThreadPerHour).toBe(4);
        expect(res.EffectiveDailySpendCapUSD).toBe(2.5);
    });

    it('Gate 5 & Gate 6: forwarded/quoted external text sets non-overridable IsRunTainted=true and external runs force CleanContext + strip meta/generic actions', () => {
        const permissiveRule: ChannelPolicyRuleDefinition = {
            ID: 'rule-perm',
            Name: 'Permissive Owner Rule',
            RuleOrder: 10,
            IsActive: true,
            FilterJSON: JSON.stringify({
                logic: 'and',
                filters: [{ field: 'Thread.Channel', operator: 'eq', value: 'Email' }],
            }),
            AllowedActionIDsJSON: JSON.stringify([ACT_BRIEF, ACT_RUN_VIEW, ACT_EXEC_AGENT]),
            AllowedSubAgentIDsJSON: JSON.stringify([]),
            AllowedSkillIDsJSON: JSON.stringify([]),
            RequiresApproval: false,
            AllowExternalSend: true,
            IsolationMode: 'HomeThread',
        };

        // Case A: Owner forwards an external email (only owner + agent on thread, but HasQuotedOrForwardedText=true)
        const forwardedRes = EvaluateChannelPolicyRules(
            [permissiveRule],
            makeContext({ Message: { HasQuotedOrForwardedText: true } })
        );
        expect(forwardedRes.Envelope.IsRunTainted).toBe(true);
        expect(forwardedRes.Envelope.RequiresApproval).toBe(true);
        expect(forwardedRes.Envelope.AllowExternalSend).toBe(false);

        // Case B: External sender -> forced CleanContext + Run View & Execute Agent stripped!
        const externalRes = EvaluateChannelPolicyRules(
            [permissiveRule],
            makeContext({
                Sender: { TrustLevel: 'external', IsOwner: false, IsColleague: false, IsAuthenticated: true },
                Thread: { HasExternalParticipants: true, IsOwnerAndAgentOnly: false },
                Message: { TrustState: 'Untrusted' },
            }),
            [
                { ID: ACT_BRIEF, Name: 'Get Client Brief' },
                { ID: ACT_RUN_VIEW, Name: 'Run View' },
                { ID: ACT_EXEC_AGENT, Name: 'Execute Agent' },
            ]
        );
        expect(externalRes.Envelope.IsolationMode).toBe('CleanContext');
        expect(externalRes.Envelope.IsRunTainted).toBe(true);
        expect(externalRes.Envelope.AllowedActionIDs).toEqual([ACT_BRIEF]);
        expect(IsActionAllowedByCapabilityEnvelope(externalRes.Envelope, ACT_EXEC_AGENT, 'Execute Agent')).toBe(false);
        expect(IsActionAllowedByCapabilityEnvelope(externalRes.Envelope, ACT_RUN_VIEW, 'Run View')).toBe(false);
    });

    it('Gate 4: IntersectCapabilityEnvelopes is strictly monotonic (never widens) and ParseCapabilityEnvelopeJSON fails closed on corrupt JSON', () => {
        const narrow = {
            Version: CAPABILITY_ENVELOPE_VERSION,
            AllowedActionIDs: [ACT_BRIEF],
            AllowedSubAgentIDs: [SUB_RESEARCH],
            AllowedSkillIDs: [SKILL_INBOX],
            RequiresApproval: true,
            AllowExternalSend: false,
            IsRunTainted: true,
            IsolationMode: 'CleanContext' as const,
            MatchedRuleIDs: ['44444444-4444-4444-8444-444444444401'],
            MatchedRuleSignatureHash: 'abc',
        };
        const wider = {
            Version: CAPABILITY_ENVELOPE_VERSION,
            AllowedActionIDs: [ACT_BRIEF, ACT_RESCHEDULE, ACT_CREATE_TASK],
            AllowedSubAgentIDs: [SUB_RESEARCH, SUB_BILLING],
            AllowedSkillIDs: [SKILL_INBOX, SKILL_CALENDAR],
            RequiresApproval: false,
            AllowExternalSend: true,
            IsRunTainted: false,
            IsolationMode: 'HomeThread' as const,
            MatchedRuleIDs: ['44444444-4444-4444-8444-444444444402'],
            MatchedRuleSignatureHash: 'def',
        };
        const merged = IntersectCapabilityEnvelopes(narrow, wider);
        expect(merged.AllowedActionIDs).toEqual([ACT_BRIEF]);
        expect(merged.AllowedSubAgentIDs).toEqual([SUB_RESEARCH]);
        expect(merged.AllowedSkillIDs).toEqual([SKILL_INBOX]);
        expect(merged.RequiresApproval).toBe(true);
        expect(merged.AllowExternalSend).toBe(false);
        expect(merged.IsRunTainted).toBe(true);
        expect(merged.IsolationMode).toBe('CleanContext');
        expect(IsActionAllowedByCapabilityEnvelope(merged, ACT_RESCHEDULE)).toBe(false);
        expect(IsSubAgentAllowedByCapabilityEnvelope(merged, SUB_BILLING)).toBe(false);
        expect(IsSkillAllowedByCapabilityEnvelope(merged, SKILL_CALENDAR)).toBe(false);

        // Round-trip serialization & fail-closed parsing
        const roundTrip = ParseCapabilityEnvelopeJSON(JSON.stringify(merged));
        expect(roundTrip.Ok).toBe(true);
        expect(ParseCapabilityEnvelopeJSON('{corrupt').Ok).toBe(false);
        expect(ParseCapabilityEnvelopeJSON(JSON.stringify({ Version: 999 })).Ok).toBe(false);
    });
});

describe('Round 1 hardening regressions (M1, M2, M5, H7, H8)', () => {
    const ACTION_READ_CAL = ACT_RESCHEDULE;
    const RULE_1 = '44444444-4444-4444-8444-444444444401';
    it('M1+M2: canonicalizes bound param names case-insensitively, sorts nested JSON keys, and hashes DisableRealtimeDirectActions', () => {
        const a = {
            AllowedActionIDs: [ACTION_READ_CAL],
            AllowedSubAgentIDs: [],
            AllowedSkillIDs: [],
            BoundActionParams: { [ACTION_READ_CAL]: { Meta: { b: 2, a: 1 }, Count: 5 } },
            RequiresApproval: true,
            AllowExternalSend: false,
            IsRunTainted: false,
            IsolationMode: 'CleanContext' as const,
            DisableRealtimeDirectActions: false,
            MatchedRuleIDs: [RULE_1.toUpperCase(), RULE_1.toLowerCase()],
        };
        const b = {
            ...a,
            BoundActionParams: { [ACTION_READ_CAL]: { ' count ': 5, meta: { a: 1, b: 2 } } },
            MatchedRuleIDs: [RULE_1.toLowerCase()],
        };
        expect(ComputeCapabilityEnvelopeSignatureHash(a)).toBe(ComputeCapabilityEnvelopeSignatureHash(b));
        const c = { ...a, DisableRealtimeDirectActions: true };
        expect(ComputeCapabilityEnvelopeSignatureHash(c)).not.toBe(ComputeCapabilityEnvelopeSignatureHash(a));

        const envA = IntersectCapabilityEnvelopes(
            { Version: CAPABILITY_ENVELOPE_VERSION, ...a, MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(a) },
            {
                Version: CAPABILITY_ENVELOPE_VERSION,
                ...a,
                BoundActionParams: { [ACTION_READ_CAL]: { count: 99 } },
                MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(a),
            }
        );
        // Case-insensitive param conflict ('Count' vs 'count' with 5 vs 99) drops action fail-closed!
        expect(envA.AllowedActionIDs).toEqual([]);
    });

    it('M5: rejects non-UUID allowlist entries, null bound entries, and object operands in in/notin filters', () => {
        const badFilter = ValidateChannelPolicyRuleFilter(
            JSON.stringify({ logic: 'and', filters: [{ field: 'Sender.TrustLevel', operator: 'in', value: [{ nested: 1 }] }] })
        );
        expect(badFilter.Valid).toBe(false);

        const badUuid = ParseCapabilityEnvelopeJSON(
            JSON.stringify({
                Version: CAPABILITY_ENVELOPE_VERSION,
                AllowedActionIDs: ['not-a-uuid'],
                AllowedSubAgentIDs: [],
                AllowedSkillIDs: [],
                RequiresApproval: true,
                AllowExternalSend: false,
                IsRunTainted: false,
                IsolationMode: 'CleanContext',
                MatchedRuleIDs: [],
            })
        );
        expect(badUuid.Ok).toBe(false);

        const nullBound = ParseCapabilityEnvelopeJSON(
            JSON.stringify({
                Version: CAPABILITY_ENVELOPE_VERSION,
                AllowedActionIDs: [ACTION_READ_CAL],
                AllowedSubAgentIDs: [],
                AllowedSkillIDs: [],
                BoundActionParams: { [ACTION_READ_CAL]: null },
                RequiresApproval: true,
                AllowExternalSend: false,
                IsRunTainted: false,
                IsolationMode: 'CleanContext',
                MatchedRuleIDs: [],
            })
        );
        expect(nullBound.Ok).toBe(false);
    });

    it('H7+Opus3: MergeEnvelopeBoundActionParams enforces envelope-wins while preserving non-conflicting caller bindings', () => {
        const merged = MergeEnvelopeBoundActionParams(
            { [ACTION_READ_CAL]: { FreeBusyOnly: false, Region: 'East' } },
            { [ACTION_READ_CAL]: { freebusyonly: true, Currency: 'USD' } }
        );
        expect(merged?.[ACTION_READ_CAL]).toEqual({ Region: 'East', freebusyonly: true, Currency: 'USD' });
    });

    it('H8: ParseWakeCapabilityEnvelope parses JSON string and object representations identically', () => {
        const base = {
            AllowedActionIDs: [ACTION_READ_CAL],
            AllowedSubAgentIDs: [],
            AllowedSkillIDs: [],
            RequiresApproval: true,
            AllowExternalSend: false,
            IsRunTainted: true,
            IsolationMode: 'CleanContext' as const,
            MatchedRuleIDs: [RULE_1],
        };
        const envObj = {
            Version: CAPABILITY_ENVELOPE_VERSION,
            ...base,
            MatchedRuleSignatureHash: ComputeCapabilityEnvelopeSignatureHash(base),
        };
        const fromStr = ParseWakeCapabilityEnvelope(JSON.stringify(envObj));
        const fromObj = ParseWakeCapabilityEnvelope(envObj);
        expect(fromStr.Ok).toBe(true);
        expect(fromObj.Ok).toBe(true);
        expect(fromStr.Envelope?.MatchedRuleSignatureHash).toBe(fromObj.Envelope?.MatchedRuleSignatureHash);
    });

    it('supports AllowDraftForApproval carve-out with monotonic intersection and distinct signature hashes', () => {
        const draftOnly = EvaluateChannelPolicyRules(
            [],
            {
                Sender: {
                    TrustLevel: 'external',
                    Address: 'prospect@example.org',
                    Domain: 'example.org',
                    IsOwner: false,
                    IsColleague: false,
                    IsAuthenticated: true,
                },
                Thread: {
                    HasExternalParticipants: true,
                    ParticipantCount: 2,
                    IsOwnerAndAgentOnly: false,
                    Channel: 'Email',
                },
                Message: {
                    HasQuotedOrForwardedText: false,
                    HasAttachments: false,
                    TrustState: 'Untrusted',
                    SanitizerStatus: 'Clean',
                    Subject: 'Hello',
                },
            },
            { AllowDraftForApproval: true }
        );
        const noDraft = EvaluateChannelPolicyRules([], {
            Sender: {
                TrustLevel: 'external',
                Address: 'prospect@example.org',
                Domain: 'example.org',
                IsOwner: false,
                IsColleague: false,
                IsAuthenticated: true,
            },
            Thread: {
                HasExternalParticipants: true,
                ParticipantCount: 2,
                IsOwnerAndAgentOnly: false,
                Channel: 'Email',
            },
            Message: {
                HasQuotedOrForwardedText: false,
                HasAttachments: false,
                TrustState: 'Untrusted',
                SanitizerStatus: 'Clean',
                Subject: 'Hello',
            },
        });

        expect(draftOnly.Envelope.AllowDraftForApproval).toBe(true);
        expect(draftOnly.Envelope.AllowExternalSend).toBe(false);
        expect(draftOnly.Envelope.RequiresApproval).toBe(true);
        expect(draftOnly.Envelope.MatchedRuleSignatureHash).not.toBe(noDraft.Envelope.MatchedRuleSignatureHash);

        expect(IsDraftForApprovalActionName('Draft Inbox Reply')).toBe(true);
        expect(IsDirectExternalSendActionName('Send Inbox Message')).toBe(true);
        expect(IsActionAllowedByCapabilityEnvelope(draftOnly.Envelope, '11111111-1111-4111-8111-111111111111', 'Draft Inbox Reply')).toBe(true);
        expect(IsActionAllowedByCapabilityEnvelope(draftOnly.Envelope, '11111111-1111-4111-8111-111111111112', 'Send Inbox Message')).toBe(false);
        expect(IsActionAllowedByCapabilityEnvelope(noDraft.Envelope, '11111111-1111-4111-8111-111111111111', 'Draft Inbox Reply')).toBe(false);

        const intersected = IntersectCapabilityEnvelopes(draftOnly.Envelope, noDraft.Envelope);
        expect(intersected.AllowDraftForApproval).toBeUndefined();
    });
});
