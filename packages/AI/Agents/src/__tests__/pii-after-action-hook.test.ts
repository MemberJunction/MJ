import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunActionParams, type MJActionEntityExtended } from '@memberjunction/actions-base';
import { AIPromptParams, type MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { PIIProtectionEngine } from '@memberjunction/pii-protection';
import type { MJAIAgentPromptEntity } from '@memberjunction/core-entities';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { BasePIIEgressService, PIIEgressInterceptor } from '@memberjunction/ai-prompts';
import { UserInfo } from '@memberjunction/core';
import type { AgentAfterActionHookContext } from '../hooks/BaseAgentMiddlewareHook.js';
import { ApplyAgentPIIPolicy, PIIAfterActionHook } from '../hooks/PIIAfterActionHook.js';

const ID = '200f247a-0ab0-4021-8732-19873eee0542';
const EMAIL = 'account@example.org';

function context(name = 'Lookup', disallowWhenTainted = false): AgentAfterActionHookContext {
    const user = new UserInfo(undefined, { ID: 'requester' });
    return {
        Action: { name, params: {} },
        ActionEntity: { Name: name, Config_Object: { disallowWhenTainted } } as MJActionEntityExtended,
        Result: {
            Success: true, Message: 'Contact ' + EMAIL, RunParams: new RunActionParams(),
            Params: [
                { Name: 'Binding', Type: 'Input', Value: EMAIL },
                { Name: 'Contact', Type: 'Output', Value: { ID, nested: [{ email: EMAIL }] } },
                { Name: 'Summary', Type: 'Both', Value: EMAIL }
            ]
        },
        Params: { agent: { ID: 'agent' } as MJAIAgentEntityExtended, conversationMessages: [], contextUser: user },
        ContextUser: user, Metadata: {}
    };
}

describe('PIIAfterActionHook', () => {
    afterEach(() => vi.restoreAllMocks());

    it('uses the linked agent prompt for Loop action outputs and reuses the same owner vault in a delegated turn', async () => {
        const ctx = context();
        vi.spyOn(AIEngine.Instance, 'GetEffectiveAgentPrompts').mockReturnValue([{ PromptID: ID } as MJAIAgentPromptEntity]);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([{ ID, RedactionModeID: 'mode' } as MJAIPromptEntityExtended]);
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('pseudonymize');
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({
            ResolveRedactionMode: async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: true, Config: {} })
        });
        await new PIIAfterActionHook(undefined, 'parent-run').AfterAction(ctx);
        expect(ctx.Result.Message).toBe('Contact [[PII:EMAIL_ADDRESS_1]]');
        const prompt = new AIPromptParams();
        prompt.contextUser = ctx.ContextUser;
        ApplyAgentPIIPolicy(prompt, { ...ctx.Params, PIIConversationID: 'parent-run', piiPolicy: 'Pseudonymize' }, 'child-run');
        const child = await PIIEgressInterceptor.Create(prompt);
        expect(child?.CreateStreamingRehydrator()?.Push(ctx.Result.Message!)).toBe('Contact ' + EMAIL);
    });

    it('does no work by default and respects explicit Off before the agent policy', async () => {
        const ctx = context();
        const original = ctx.Result.Params;
        const hook = new PIIAfterActionHook();
        await hook.AfterAction(ctx);
        expect(ctx.Result.Params).toBe(original);
        ctx.Params.agent.RedactionModeID = 'missing';
        ctx.Metadata.piiPolicy = 'Off';
        await hook.AfterAction(ctx);
        expect(ctx.Result.Message).toContain(EMAIL);
    });

    it('cleans both string and structured outputs with one consistent mapping and leaves UUIDs and inputs intact', async () => {
        const ctx = context();
        ctx.Metadata.piiPolicy = 'Pseudonymize';
        await new PIIAfterActionHook().AfterAction(ctx);
        const token = '[[PII:EMAIL_ADDRESS_1]]';
        expect(ctx.Result.Message).toBe('Contact ' + token);
        expect(ctx.Result.Params?.map(param => param.Value)).toEqual([EMAIL, { ID, nested: [{ email: token }] }, token]);
    });

    it('shares the agent run scope with the next prompt when no conversation ID is supplied', async () => {
        const ctx = context();
        ctx.Params.piiPolicy = 'Pseudonymize';
        await new PIIAfterActionHook(undefined, 'agent-run').AfterAction(ctx);
        const params = new AIPromptParams();
        params.contextUser = ctx.ContextUser;
        ApplyAgentPIIPolicy(params, ctx.Params, 'agent-run');
        const interceptor = await PIIEgressInterceptor.Create(params);
        expect(interceptor?.CreateStreamingRehydrator()?.Push(ctx.Result.Message!)).toBe('Contact ' + EMAIL);
    });

    it('excludes an authorized restore action and withholds disallowed tainted output', async () => {
        const ctx = context('Rehydrate Redacted Text', true);
        await new PIIAfterActionHook('Redact').AfterAction(ctx);
        expect(ctx.Result.Message).toContain(EMAIL);
        await new PIIAfterActionHook('Redact', 'run', true).AfterAction(ctx);
        expect(ctx.Result).toMatchObject({ Success: false, Message: 'PII_EGRESS_BLOCKED', Params: [] });
    });

    it('removes output on a block or unresolved FK even when the registry would swallow an exception', async () => {
        const ctx = context();
        ctx.Params.agent.RedactionModeID = 'missing';
        await new PIIAfterActionHook().AfterAction(ctx);
        expect(ctx.Result).toMatchObject({ Success: false, Message: 'PII_EGRESS_BLOCKED', Params: [] });
        const blocked = context();
        await new PIIAfterActionHook('BlockOnDetect').AfterAction(blocked);
        expect(blocked.Result).toMatchObject({ Success: false, Message: 'PII_EGRESS_BLOCKED', Params: [] });
    });
});
