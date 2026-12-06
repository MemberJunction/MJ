import { describe, expect, it } from 'vitest';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import {
    BuildTaskSecurityEnvelope,
    MergeTaskSecurityEnvelopes,
    ParseTaskSecurityEnvelope,
    SerializeTaskSecurityEnvelope,
    TASK_SECURITY_ENVELOPE_VERSION,
    UNTRUSTED_SENDER_ACTION_BLOCKED,
    type ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import {
    AgentActionPolicyHelper,
    IsActionAllowedDuringUntrustedSenderTurn,
    IsUntrustedExternalSenderRun,
} from '../helpers/actions/AgentActionPolicyHelper';
import { AgentRunScopeAndAudienceHelper } from '../helpers/actions/AgentRunScopeAndAudienceHelper';
import { AgentSubAgentHelper } from '../helpers/subagents/AgentSubAgentHelper';
import { CreateMockAgentRunContext } from './helpers/mock-agent-run-context';

function makeActionEntity(name: string, disallowWhenTainted = false): MJActionEntityExtended {
    return {
        ID: `act-${name.toLowerCase().replace(/\s+/g, '-')}`,
        Name: name,
        Params: { Items: [] },
        Config_Object: disallowWhenTainted ? { disallowWhenTainted: true } : {},
    } as unknown as MJActionEntityExtended;
}

function makeParams(overrides: Partial<ExecuteAgentParams> = {}): ExecuteAgentParams {
    return {
        agent: { ID: 'agent-1', Name: 'Chief of Staff' } as ExecuteAgentParams['agent'],
        conversationMessages: [{ role: 'user', content: 'test' }],
        ...overrides,
    };
}

describe('Code-enforced UntrustedExternalSender action gate, withholding & propagation', () => {
    const policy = new AgentActionPolicyHelper();
    const scopeHelper = new AgentRunScopeAndAudienceHelper();
    const subAgentHelper = new AgentSubAgentHelper();

    it('blocks governed, outbound, and suggestion-apply actions in code during untrusted-sender runs', () => {
        const ctx = CreateMockAgentRunContext();
        const untrustedParams = makeParams({ UntrustedExternalSender: true });

        for (const actionName of [
            'Reply To Inbound Message',
            'Send Single Message',
            'Accept Field Suggestion',
            'Apply Field Suggestion',
            'Create Record',
            'Update Record',
        ]) {
            const entity = makeActionEntity(actionName, false);
            const refusal = policy.CheckUntrustedSenderActionGate(
                ctx,
                untrustedParams,
                { name: actionName, params: {} },
                entity
            );
            expect(refusal).not.toBeNull();
            expect(refusal?.Success).toBe(false);
            expect(refusal?.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);
        }

        // Also blocks when untrusted_external arrives via _wakeContext.resumeState or pendingEvents
        const wakePayloadParams = makeParams({
            payload: {
                _wakeContext: {
                    resumeState: {
                        pendingEvents: [{ senderTrustLevel: 'untrusted_external' }],
                    },
                },
            },
        });
        expect(IsUntrustedExternalSenderRun(wakePayloadParams)).toBe(true);
        const wakeRefusal = policy.CheckUntrustedSenderActionGate(
            ctx,
            wakePayloadParams,
            { name: 'Reply To Inbound Message', params: {} },
            makeActionEntity('Reply To Inbound Message')
        );
        expect(wakeRefusal?.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);

        // Read-only actions without disallowWhenTainted remain allowed
        expect(IsActionAllowedDuringUntrustedSenderTurn(makeActionEntity('Web Search'), 'Web Search')).toBe(true);
        expect(IsActionAllowedDuringUntrustedSenderTurn(makeActionEntity('Web Search', true), 'Web Search')).toBe(false);

        // Positive control: verified owner run is NOT blocked by the untrusted-sender gate
        const verifiedParams = makeParams({
            payload: {
                _wakeContext: {
                    resumeState: { senderTrustLevel: 'verified_owner' },
                },
            },
        });
        expect(IsUntrustedExternalSenderRun(verifiedParams)).toBe(false);
        expect(
            policy.CheckUntrustedSenderActionGate(
                ctx,
                verifiedParams,
                { name: 'Reply To Inbound Message', params: {} },
                makeActionEntity('Reply To Inbound Message')
            )
        ).toBeNull();
    });

    it('stamps UntrustedExternalSender on action context and propagates it to child sub-agents', () => {
        const ctx = CreateMockAgentRunContext();
        const untrustedParams = makeParams({
            UntrustedExternalSender: true,
            SecurityEnvelope: { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true },
        });

        const stamped = policy.StampActionContext(ctx, untrustedParams);
        expect(stamped.UntrustedExternalSender).toBe(true);
        expect(stamped.SenderTrustLevel).toBe('untrusted_external');

        const childTaint = subAgentHelper.SubAgentTaint(ctx, untrustedParams);
        expect(childTaint).toEqual({
            SecurityEnvelope: { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: true },
            UntrustedExternalSender: true,
        });
    });

    it('withholds task graphs and handoffs and round-trips UntrustedExternalSender in TaskSecurityEnvelope', () => {
        const ctx = CreateMockAgentRunContext();
        const untrustedParams = makeParams({
            UntrustedExternalSender: true,
            conversationDetailId: 'cd-1',
            handoffChain: [],
        });

        // Task graphs and handoffs are withheld unconditionally for untrusted-sender runs
        expect(scopeHelper.TaskGraphWithholdingReason(ctx, policy, untrustedParams)).toContain(
            'unverified external sender'
        );
        expect(scopeHelper.RunWithholdsHandoff(untrustedParams)).toBe(true);

        // Positive control: verified run with conversationDetailId and handoffChain does not withhold handoff
        const verifiedParams = makeParams({
            conversationDetailId: 'cd-1',
            handoffChain: [],
        });
        expect(scopeHelper.RunWithholdsHandoff(verifiedParams)).toBe(false);

        // TaskSecurityEnvelope serializes, parses, and merges UntrustedExternalSender monotonically
        const env = BuildTaskSecurityEnvelope({ UntrustedExternalSender: true });
        expect(env).toEqual({
            Version: TASK_SECURITY_ENVELOPE_VERSION,
            IsRunTainted: true,
            UntrustedExternalSender: true,
        });
        const parsed = ParseTaskSecurityEnvelope(SerializeTaskSecurityEnvelope(env));
        expect(parsed.Status).toBe('Valid');
        if (parsed.Status === 'Valid') {
            expect(parsed.Envelope.UntrustedExternalSender).toBe(true);
            expect(parsed.Envelope.IsRunTainted).toBe(true);
            expect(IsUntrustedExternalSenderRun(makeParams({ SecurityEnvelope: parsed.Envelope }))).toBe(true);
        }
        const merged = MergeTaskSecurityEnvelopes(
            { Version: TASK_SECURITY_ENVELOPE_VERSION, IsRunTainted: false },
            env
        );
        expect(merged.Success).toBe(true);
        if (merged.Success) {
            expect(merged.Envelope?.UntrustedExternalSender).toBe(true);
            expect(merged.Envelope?.IsRunTainted).toBe(true);
        }
    });
});
