import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatResult, type ChatMessage, type ChatParams } from '@memberjunction/ai';
import { AIPromptParams, ChildPromptParam, type MJAIModelEntityExtended, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { UserInfo } from '@memberjunction/core';
import { PIIProtectionEngine, PIIVault } from '@memberjunction/pii-protection';
import { AIPromptRunner } from '../AIPromptRunner.js';
import { BasePIIEgressService, ClassifyLLMTrustTier, ConfiguredPIIPolicy, PIIEgressInterceptor, PIIEgressError, ReadDefaultRedactionModeID, ReadRedactionModeID, ResolveAIPromptPIIPolicy } from '../PIIEgressInterceptor.js';
import { GetPIIAudit, RehydrateCompletion } from '../PIIPromptMessages.js';
import { StubLLMCreation } from './__fixtures__/llm-class-factory.js';

vi.mock('@memberjunction/aiengine', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/aiengine')>(),
    AIEngine: { Instance: {
        IsInferenceProvider: () => true,
        GetEffectiveModelConfiguration: () => ({ LLM: { SupportsNativeToolCalling: true, DefaultToNativeToolCalling: true } }),
        GetConfigurationChain: (id: string) => {
            const parent = { DefaultRedactionModeID: 'configuration' };
            switch (id.toLowerCase()) {
                case 'cfg': return [{ DefaultRedactionModeID: null }, parent];
                case 'override': return [{ DefaultRedactionModeID: 'child' }, parent];
                case 'broken': return [{ DefaultRedactionModeID: null, ParentID: 'missing' }];
                default: return [];
            }
        },
        GetAgentByID: () => ({ RedactionModeID: 'catalog-agent' })
    } }
}));

const EMAIL = 'client@example.org';
const TOKEN = '[[PII:EMAIL_ADDRESS_1]]';
const OWNER = new UserInfo(undefined, { ID: 'owner', Name: 'Owner' });
const PROMPT = { ID: 'prompt', Name: 'Test', PromptConfigurationObject: { LLM: { UseNativeToolCalling: true } } } as MJAIPromptEntityExtended;

function reply(content: string): ChatResult {
    const result = new ChatResult(true, new Date(), new Date());
    result.data = { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] };
    return result;
}

class Runner extends AIPromptRunner {
    protected override async ResolveCredentialForExecution(): Promise<string> { return 'stub'; }

    public Send(params: AIPromptParams, driver = 'OpenAILLM'): Promise<ChatResult> {
        const model = { ID: 'm', Name: 'Example', APIName: 'model', DriverClass: driver } as MJAIModelEntityExtended;
        return this.executeModel(model, 'Contact ' + EMAIL, params.prompt, params, null,
            params.conversationMessages, 'system', undefined, driver, 'model');
    }
}

function paramsFor(policy: AIPromptParams['piiPolicy']): AIPromptParams {
    const params = new AIPromptParams();
    params.prompt = PROMPT;
    params.piiPolicy = policy;
    params.data = {};
    return params;
}

const completion = vi.fn<(params: ChatParams) => Promise<ChatResult>>();
beforeEach(() => {
    completion.mockReset().mockResolvedValue(reply('ok'));
    StubLLMCreation({ SupportsTools: true, GetFileCapabilities: () => ({}), ChatCompletion: completion });
});
afterEach(() => vi.restoreAllMocks());

describe('prompt PII policy and routing', () => {
    it('resolves runtime, prompt, explicit and catalog agent, configuration and implicit Off in order', async () => {
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('mask');
        const resolve = vi.fn(async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: false, Config: {} }));
        const service: BasePIIEgressService = { ResolveRedactionMode: resolve };
        const params = paramsFor('Redact');
        params.agentId = 'catalog';
        params.agent = { RedactionModeID: 'agent' };
        params.configurationId = 'CFG';
        const run = () => ResolveAIPromptPIIPolicy(params, params.prompt, undefined, service);
        params.prompt = { RedactionModeID: 'prompt' } as MJAIPromptEntityExtended;
        expect(await run()).toMatchObject({ Active: true, Mode: 'Redact' });
        expect(resolve).not.toHaveBeenCalled();
        params.piiPolicy = { RedactionModeID: 'runtime' };
        await run();
        params.piiPolicy = undefined;
        await run();
        params.prompt = PROMPT;
        await run();
        params.agent = undefined;
        await run();
        params.agentId = undefined;
        await run();
        params.configurationId = undefined;
        expect(await run()).toEqual({ Active: false });
        expect(resolve.mock.calls.map(args => args.at(0))).toEqual(['runtime', 'prompt', 'agent', 'catalog-agent', 'configuration']);
    });

    it('inherits a parent configuration and rejects an unknown configuration before model dispatch', async () => {
        const params = paramsFor(undefined);
        params.configurationId = 'cfg';
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('redact');
        const resolve = vi.fn(async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: false, Config: {} }));
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({ ResolveRedactionMode: resolve });
        expect((await new Runner().Send(params)).success).toBe(true);
        expect(resolve).toHaveBeenCalledWith('configuration', expect.objectContaining({ ContextUser: undefined }));
        expect(JSON.stringify(completion.mock.calls.at(-1)?.[0].messages)).not.toContain(EMAIL);

        completion.mockClear();
        params.configurationId = 'unknown';
        await expect(ResolveAIPromptPIIPolicy(params)).rejects.toBeInstanceOf(PIIEgressError);
        expect(await new Runner().Send(params)).toMatchObject({ success: false, statusText: 'PII_EGRESS_BLOCKED' });
        expect(completion).not.toHaveBeenCalled();
    });

    it('prefers a configured child and rejects a dangling parent or an unknown ID even with a runtime override', async () => {
        expect(ConfiguredPIIPolicy({ configurationId: 'override' })).toEqual({ RedactionModeID: 'child' });
        expect(ConfiguredPIIPolicy({ configurationId: '  ' })).toBeNull();
        await expect(ResolveAIPromptPIIPolicy({ configurationId: 'broken' })).rejects.toBeInstanceOf(PIIEgressError);
        await expect(ResolveAIPromptPIIPolicy({ configurationId: 'missing', piiPolicy: 'Off' })).rejects.toBeInstanceOf(PIIEgressError);
    });

    it('uses the first configured descendant before siblings, the system prompt and the agent', async () => {
        const params = paramsFor(undefined);
        const child = paramsFor(undefined);
        const nested = paramsFor(undefined);
        nested.prompt = { RedactionModeID: 'inner' } as MJAIPromptEntityExtended;
        child.childPrompts = [new ChildPromptParam(nested, 'inner')];
        const sibling = paramsFor(undefined);
        sibling.prompt = { RedactionModeID: 'sibling' } as MJAIPromptEntityExtended;
        params.childPrompts = [new ChildPromptParam(child, 'agent'), new ChildPromptParam(sibling, 'sibling')];
        params.agent = { RedactionModeID: 'agent' };
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('pseudonymize');
        const resolve = vi.fn(async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: true, Config: {} }));
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({ ResolveRedactionMode: resolve });
        completion.mockResolvedValue(reply(TOKEN));
        const result = await new Runner().Send(params);
        expect(resolve).toHaveBeenCalledWith('inner', expect.objectContaining({ Provider: undefined }));
        expect(JSON.stringify(completion.mock.calls[0][0].messages)).toContain(TOKEN);
        expect(result.data.choices[0].message.content).toBe(EMAIL);
        expect(GetPIIAudit(result)?.Result).toBe(TOKEN);
        expect(GetPIIAudit(result)?.Messages).not.toContain(EMAIL);
    });

    it('short-circuits both Off spellings and a decision call before invoking a resolver', async () => {
        const service = { IsInsidePIIDecisionCall: vi.fn(() => true), ResolveRedactionMode: vi.fn() };
        const params = paramsFor('Off');
        params.agent = { RedactionModeID: 'agent' };
        for (const policy of ['Off', { Mode: 'Off' }, 'Pseudonymize'] as const) {
            params.piiPolicy = policy;
            expect(await ResolveAIPromptPIIPolicy(params, undefined, undefined, service)).toEqual({ Active: false });
        }
        expect(service.IsInsidePIIDecisionCall).toHaveBeenCalledTimes(1);
        expect(service.ResolveRedactionMode).not.toHaveBeenCalled();
    });

    it.each([-0.1, 1.1, NaN, Infinity])('rejects invalid thresholds %s', async score => {
        await expect(ResolveAIPromptPIIPolicy({ piiPolicy: { Mode: 'Redact', ScoreThreshold: score } })).rejects.toThrow('ScoreThreshold');
    });

    it.each(['LlamaCppLLM', 'LocalLLM', 'OllamaLLM', 'WebLLM', 'LMStudioLLM', 'localhost:4000', 'http://127.0.0.1:2000'])(
        'classifies %s as local', driver => expect(ClassifyLLMTrustTier(driver)).toBe('Local'));

    it('defaults to public and requires explicit BAA attestation', () => {
        expect(ClassifyLLMTrustTier('OpenAILLM', 'localhost.example.com')).toBe('Public_Cloud');
        expect(ClassifyLLMTrustTier('GeminiLLM', 'Google', 'model', 'BAA_Cloud')).toBe('BAA_Cloud');
        expect(ClassifyLLMTrustTier('VertexLLM')).toBe('VPC_Private');
        expect(ClassifyLLMTrustTier('AzureOpenAILLM')).toBe('VPC_Private');
    });

    it.each(['OllamaLLM', 'BedrockLLM', 'OpenAILLM'])('bypasses only specified tiers on %s', async driver => {
        await new Runner().Send(paramsFor({ Mode: 'Redact', BypassForTrustTiers: ['Local', 'VPC_Private'] }), driver);
        const wire = JSON.stringify(completion.mock.calls[0][0].messages);
        expect(wire.includes(EMAIL)).toBe(driver !== 'OpenAILLM');
    });
});

describe('actual runner egress boundary', () => {
    it.each(['Redact', 'Pseudonymize', 'BlockOnDetect'] as const)('applies %s to contextual JSON before dispatch', async mode => {
        const params = paramsFor({ Mode: mode, EntityTypes: ['US_SSN', 'PHONE_NUMBER'] });
        const content = 'Patient SSN: [123456789] {"phones":{"5552345678":"home"},"OrderID": 12345678901234567891}';
        params.conversationMessages = [{ role: 'user', content }];
        completion.mockResolvedValue(reply(content));
        const result = await new Runner().Send(params);
        if (mode === 'BlockOnDetect') {
            expect(result.statusText).toBe('PII_EGRESS_BLOCKED');
            expect(completion).not.toHaveBeenCalled();
            return;
        }
        const expected = mode === 'Pseudonymize'
            ? 'Patient SSN: ["[[PII:US_SSN_1]]"] {"phones":{"[[PII:PHONE_NUMBER_1]]":"home"},"OrderID": 12345678901234567891}'
            : 'Patient SSN: ["[REDACTED_US_SSN]"] {"phones":{"[REDACTED_PHONE_NUMBER]":"home"},"OrderID": 12345678901234567891}';
        expect(completion.mock.calls[0][0].messages).toContainEqual({ role: 'user', content: expected });
        expect(GetPIIAudit(result)?.Result).toBe(expected);
    });

    it('withholds BlockOnDetect findings and never invokes the model', async () => {
        const result = await new Runner().Send(paramsFor('BlockOnDetect'));
        expect(result).toMatchObject({ success: false, statusText: 'PII_EGRESS_BLOCKED', errorInfo: { canFailover: false } });
        expect(JSON.parse(result.errorMessage)).toEqual({ EMAIL_ADDRESS: 1 });
        expect(JSON.stringify(result)).not.toContain(EMAIL);
        expect(completion).not.toHaveBeenCalled();
    });

    it('fails closed on missing and disabled modes and unavailable mandatory Stage 2', async () => {
        const params = paramsFor({ RedactionModeID: 'missing' });
        expect((await new Runner().Send(params)).success).toBe(false);
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({ ResolveRedactionMode: async () => null });
        expect((await new Runner().Send(params)).success).toBe(false);
        params.piiPolicy = { RedactionModeID: 'missing', BypassForTrustTiers: ['Local'] };
        expect((await new Runner().Send(params, 'OllamaLLM')).success).toBe(false);
        params.piiPolicy = { Mode: 'Redact', Profile: 'HIPAA_SafeHarbor', EnableStage2: 'Always', Stage2FailureMode: 'FailClosed' };
        expect((await new Runner().Send(params)).success).toBe(false);
        expect(completion).not.toHaveBeenCalled();
    });

    it('clones text, tool_result, nested arguments and reasoning while preserving media', async () => {
        const input: ChatMessage[] = [{ role: 'assistant', content: EMAIL,
            toolCalls: [{ id: 't', name: 'use', arguments: { contacts: [EMAIL] } }],
            reasoning: [{ provider: 'vendor', kind: 'thinking', signature: 'signature', text: EMAIL }]
        }, { role: 'tool', content: [
            { type: 'text', content: EMAIL },
            { type: 'tool_result', content: JSON.stringify({ email: EMAIL }), toolCallId: 't' },
            { type: 'image_url', content: 'untouched' }
        ] }];
        const interceptor = await PIIEgressInterceptor.Create({ piiPolicy: 'Redact' });
        const result = await interceptor!.ScrubOutboundChatMessages(input);
        expect(result.FindingsCount).toBe(5);
        expect(JSON.stringify(result.Messages)).not.toContain(EMAIL);
        expect(result.Messages[0].reasoning).toBeUndefined();
        expect(result.Messages[0].toolCalls?.[0].arguments).toEqual({ contacts: ['[REDACTED_EMAIL_ADDRESS]'] });
        expect(result.Messages[1].content[2]).toMatchObject({ content: 'untouched' });
        expect(input[0].content).toBe(EMAIL);
        expect(input[0].toolCalls?.[0].arguments).toEqual({ contacts: [EMAIL] });
    });

    it('keeps coreferences stable across turns and isolates users', async () => {
        const turn = async (content: string, user = OWNER) => {
            const interceptor = await PIIEgressInterceptor.Create({ piiPolicy: 'Pseudonymize', contextUser: user, conversationId: 'conv' });
            return (await interceptor!.ScrubOutboundChatMessages([{ role: 'user', content }])).Messages[0].content;
        };
        expect(await turn(EMAIL)).toBe(TOKEN);
        expect(await turn('other@example.org ' + EMAIL)).toBe('[[PII:EMAIL_ADDRESS_2]] ' + TOKEN);
        expect(await turn(EMAIL)).toBe(TOKEN);
        expect(await turn('other@example.org', new UserInfo(undefined, { ID: 'other' }))).toBe(TOKEN);
    });

    it.each([true, false])('streams split tokens, flushing a held final bracket once (completion %s)', async complete => {
        const output: string[] = [];
        const params = paramsFor('Pseudonymize');
        params.onStreaming = chunk => { output.push(chunk.content); };
        completion.mockImplementation(async chat => {
            for (const piece of ['Hi [', '[PI', 'I:EMAIL_', 'ADDRESS_1]', ']']) chat.streamingCallbacks?.OnContent?.(piece, false);
            chat.streamingCallbacks?.OnContent?.(' [', complete);
            return reply(TOKEN);
        });
        const result = await new Runner().Send(params);
        expect(output.join('')).toBe('Hi ' + EMAIL + ' [');
        expect(result.data.choices[0].message.content).toBe(EMAIL);
        expect(GetPIIAudit(result)?.Messages).toContain(TOKEN);
        expect(GetPIIAudit(result)?.Result).toBe(TOKEN);
    });

    it.each([[true, true], [true, false], [false, true]])('restores tool strings only for an authorized explicit opt-in (%s, %s)', async (enabled, authenticated) => {
        const params = paramsFor({ Mode: 'Pseudonymize', RehydrateToolArguments: enabled });
        if (authenticated) params.contextUser = OWNER;
        const result = reply(JSON.stringify({ email: TOKEN }));
        result.data.choices[0].message.toolCalls = [{ id: 't', name: 'tool', arguments: { nested: [TOKEN, 3] } }];
        completion.mockResolvedValue(result);
        await new Runner().Send(params);
        expect(JSON.parse(result.data.choices[0].message.content)).toEqual({ email: EMAIL });
        expect(result.data.choices[0].message.toolCalls[0].arguments.nested).toEqual([enabled && authenticated ? EMAIL : TOKEN, 3]);
        expect(JSON.stringify(GetPIIAudit(result))).not.toContain(EMAIL);
    });

    it.each([[false, true], [true, true], [true, false]])('restores framework tools for the owner, gating external actions (opt-in %s, owner %s)', async (optIn, authenticated) => {
        const params = paramsFor({ Mode: 'Pseudonymize', RehydrateToolArguments: optIn });
        if (authenticated) params.contextUser = OWNER;
        params.controlFlowToolNames = ['complete_task', 'ask_user', 'payload_change_request'];
        const result = reply(TOKEN);
        const message = result.data.choices[0].message;
        message.toolCalls = [
            { id: 'complete', name: 'complete_task', arguments: { message: 'Emailed ' + TOKEN } },
            { id: 'ask', name: 'ask_user', arguments: { question: 'Email ' + TOKEN + '?' } },
            { id: 'payload', name: 'payload_change_request', arguments: { update: { contact: TOKEN } } },
            { id: 'action', name: 'send_mail', arguments: { to: TOKEN } }
        ];
        completion.mockResolvedValue(result);
        await new Runner().Send(params);
        const ownerValue = authenticated ? EMAIL : TOKEN;
        expect(message.toolCalls.map(call => call.arguments)).toEqual([
            { message: 'Emailed ' + ownerValue }, { question: 'Email ' + ownerValue + '?' },
            { update: { contact: ownerValue } }, { to: authenticated && optIn ? EMAIL : TOKEN }
        ]);
        expect(JSON.stringify(GetPIIAudit(result))).not.toContain(EMAIL);
    });

    it.each([false, true])('restores shared tokens on a Local bypass without outbound detection (plugin %s)', async plugin => {
        const operator = new PIIProtectionEngine().GetOperatorRegistry().Resolve('pseudonymize');
        vi.spyOn(BasePIIEgressService, 'ResolveService').mockReturnValue({
            ResolveRedactionMode: async () => ({ Operator: operator, OperatorName: operator.Name, IsReversible: true, Config: {} })
        });
        const params = paramsFor({ ...(plugin ? { RedactionModeID: 'reversible' } : { Mode: 'Pseudonymize' }),
            BypassForTrustTiers: ['Local'] });
        params.contextUser = OWNER;
        params.conversationId = 'cloud-to-local';
        params.controlFlowToolNames = ['ask_user'];
        await new Runner().Send(params);
        const chunks: string[] = [];
        params.onStreaming = chunk => { chunks.push(chunk.content); };
        const detect = vi.spyOn(PIIProtectionEngine.prototype, 'DetectBatch');
        completion.mockImplementation(async chat => {
            chat.streamingCallbacks?.OnContent?.('[[PII:EMAIL_', false);
            chat.streamingCallbacks?.OnContent?.('ADDRESS_1]]', true);
            const result = reply(TOKEN);
            result.data.choices[0].message.toolCalls = [{ id: 'ask', name: 'ask_user', arguments: { question: TOKEN } }];
            return result;
        });
        const result = await new Runner().Send(params, 'OllamaLLM');
        expect(JSON.stringify(completion.mock.calls.at(-1)?.[0].messages)).toContain(EMAIL);
        expect(detect).not.toHaveBeenCalled();
        expect(chunks.join('')).toBe(EMAIL);
        expect(result.data.choices[0].message).toMatchObject({ content: EMAIL, toolCalls: [{ arguments: { question: EMAIL } }] });
        expect(GetPIIAudit(result)).toBeUndefined();
    });

    it('snapshots requests before provider mutation and scrubs new identifiers from audit output', async () => {
        completion.mockImplementation(async chat => {
            chat.messages.push({ role: 'assistant', content: 'added@example.org' });
            return reply('new@example.org');
        });
        const result = await new Runner().Send(paramsFor('Pseudonymize'));
        expect(result.data.choices[0].message.content).toBe('new@example.org');
        const audit = GetPIIAudit(result);
        expect(audit?.Messages).toContain(TOKEN);
        expect(audit?.Result).toBe('[[PII:EMAIL_ADDRESS_2]]');
        expect(JSON.stringify(audit)).not.toContain('@example.org');
    });

    it('escapes quotes and newlines in restored JSON and redacts unrecognized placeholders', () => {
        const vault = new PIIVault();
        const name = 'Jane "J"\nSmith';
        const result = reply(JSON.stringify({ name: vault.GetOrCreateToken('PERSON', name), other: TOKEN }));
        RehydrateCompletion(result, vault, false, 'Redact');
        expect(JSON.parse(result.data.choices[0].message.content)).toEqual({ name, other: '[REDACTED_UNKNOWN]' });
    });

    it('scrubs the freshly rendered envelope retry and flushes its stream', async () => {
        const runner = new Runner();
        const params = paramsFor('Pseudonymize');
        params.tools = [{ name: 'search', inputSchema: { type: 'object' } }];
        params.data = { _NATIVE_TOOL_CALLING: true, _NATIVE_CONTROL_FLOW: 'envelope' };
        runner['registerNativeRerender'](params, async () => 'Catalog: retry@example.org');
        const chunks: string[] = [];
        params.onStreaming = chunk => { chunks.push(chunk.content); };
        const sent: string[] = [];
        completion.mockImplementation(async chat => {
            sent.push(JSON.stringify(chat.messages));
            if (chat.tools?.length) throw Object.assign(new Error('400 Function tools with reasoning_effort are not supported'), { status: 400 });
            chat.streamingCallbacks?.OnContent?.('[[PII:EMAIL_ADDRESS_2]][', false);
            return reply('[[PII:EMAIL_ADDRESS_2]]');
        });
        const result = await runner.Send(params);
        expect(sent).toHaveLength(2);
        expect(sent.join('')).not.toContain('@example.org');
        expect(sent[1]).toContain('Catalog: [[PII:EMAIL_ADDRESS_2]]');
        expect(chunks.join('')).toBe('retry@example.org[');
        expect(result.data.choices[0].message.content).toBe('retry@example.org');
    });

    it('reads RedactionModeID and DefaultRedactionModeID safely when FLS denies access on the entity', () => {
        const deniedAgent = {
            ID: 'agent-fls',
            IsFieldReadableByActiveUser: (fieldName: string) => fieldName !== 'RedactionModeID',
            get RedactionModeID(): string | null {
                throw new Error('FieldSecurityError: Field RedactionModeID denied');
            }
        };
        const deniedConfig = {
            IsFieldReadableByActiveUser: (fieldName: string) => fieldName !== 'DefaultRedactionModeID',
            get DefaultRedactionModeID(): string | null {
                throw new Error('FieldSecurityError: Field DefaultRedactionModeID denied');
            }
        };

        expect(ReadRedactionModeID(deniedAgent)).toBeUndefined();
        expect(ReadDefaultRedactionModeID(deniedConfig)).toBeUndefined();
        expect(ConfiguredPIIPolicy({ agent: deniedAgent }, undefined, deniedConfig)).toBeNull();
        expect(ConfiguredPIIPolicy({ agentId: 'agent-fls', agent: deniedAgent }, undefined, deniedConfig)).toEqual({
            RedactionModeID: 'catalog-agent'
        });
    });
});
