import { describe, expect, it, vi } from 'vitest';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer } from '@memberjunction/actions';
import {
    BuildTaskSecurityEnvelope,
    MergeTaskSecurityEnvelopes,
    ParseTaskSecurityEnvelope,
    SerializeTaskSecurityEnvelope,
    TASK_SECURITY_ENVELOPE_VERSION,
    UNTRUSTED_SENDER_ACTION_BLOCKED,
    type ExecuteAgentParams,
} from '@memberjunction/ai-core-plus';
import { AgentActionExecutionHelper } from '../helpers/actions/AgentActionExecutionHelper';
import {
    AgentActionPolicyHelper,
    IsActionAllowedDuringUntrustedSenderTurn,
    IsUntrustedExternalSenderRun,
} from '../helpers/actions/AgentActionPolicyHelper';
import { BaseAgentActionPolicyHelper } from '../helpers/actions/BaseAgentActionPolicyHelper';
import type { BaseAgentActionsHelper } from '../helpers/actions/BaseAgentActionsHelper';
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

    it('enforces the gate through AgentActionExecutionHelper.ExecuteSingleAction, CheckTaintedEgress, and base-class fail-closed contract', async () => {
        // Base class must throw if a non-Default policy helper subclass fails to implement the gate
        const bareBase = new BaseAgentActionPolicyHelper();
        expect(() =>
            bareBase.CheckUntrustedSenderActionGate(
                CreateMockAgentRunContext(),
                makeParams({ UntrustedExternalSender: true }),
                { name: 'Send Single Message', params: {} },
                makeActionEntity('Send Single Message')
            )
        ).toThrow(/CheckUntrustedSenderActionGate must be implemented/);

        const execHelper = new AgentActionExecutionHelper();
        const lockOutAction = vi.fn();
        const actionsHelper = {
            LockOutAction: lockOutAction,
            RecordDispatchOutcome: vi.fn(),
        } as unknown as BaseAgentActionsHelper;
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction').mockResolvedValue({
            Success: true,
            ResultCode: 'SUCCESS',
            Message: 'ok',
            Params: [],
        } as never);

        try {
            const ctx = CreateMockAgentRunContext({
                ActionPolicyHelper: policy,
                Hooks: {
                    NormalizeActionParams: (p: Record<string, unknown> | undefined) => p ?? {},
                    CheckActionCircuitBreaker: () => null,
                    CheckUserActionPolicy: async () => null,
                    AudienceReadersFor: async () => ({ Readers: [] }),
                },
            });
            const untrustedParams = makeParams({
                UntrustedExternalSender: true,
                SecurityEnvelope: {
                    Version: TASK_SECURITY_ENVELOPE_VERSION,
                    IsRunTainted: true,
                    UntrustedExternalSender: true,
                },
            });

            // 1. Governed/mutating actions dispatched via ExecuteSingleAction are refused before RunAction
            for (const name of ['Reply To Inbound Message', 'Send Single Message', 'Create Record']) {
                const entity = makeActionEntity(name, name === 'Reply To Inbound Message');
                const res = await execHelper.ExecuteSingleAction(
                    ctx,
                    actionsHelper,
                    untrustedParams,
                    { name, params: {} },
                    entity
                );
                expect(res.Success).toBe(false);
                expect(res.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);
            }
            expect(runActionSpy).not.toHaveBeenCalled();
            expect(lockOutAction).toHaveBeenCalledTimes(3);

            // 2. CheckTaintedEgress also enforces the untrusted-sender gate directly
            const directTaintRefusal = policy.CheckTaintedEgress(
                ctx,
                untrustedParams,
                { name: 'Create Record', params: {} },
                makeActionEntity('Create Record', false)
            );
            expect(directTaintRefusal?.ResultCode).toBe(UNTRUSTED_SENDER_ACTION_BLOCKED);

            // 3. Explicit owner-approved Reply To Inbound Message carrying a valid UUID ApprovedRequestID
            //    passes the agent-layer gate so ReplyToInboundMessageAction performs cryptographic DB verification
            const approvedReplyEntity = makeActionEntity('Reply To Inbound Message', true);
            const approvedReplyRes = await execHelper.ExecuteSingleAction(
                ctx,
                actionsHelper,
                untrustedParams,
                {
                    name: 'Reply To Inbound Message',
                    params: { ApprovedRequestID: '55555555-5555-4555-8555-555555555555' },
                },
                approvedReplyEntity
            );
            expect(approvedReplyRes.Success).toBe(true);
            expect(runActionSpy).toHaveBeenCalledTimes(1);

            // 4. Positive control: read-only allowlisted action runs through ExecuteSingleAction
            const webSearchRes = await execHelper.ExecuteSingleAction(
                ctx,
                actionsHelper,
                untrustedParams,
                { name: 'Web Search', params: { Query: 'test' } },
                makeActionEntity('Web Search', false)
            );
            expect(webSearchRes.Success).toBe(true);
            expect(runActionSpy).toHaveBeenCalledTimes(2);
        } finally {
            runActionSpy.mockRestore();
        }
    });
});
