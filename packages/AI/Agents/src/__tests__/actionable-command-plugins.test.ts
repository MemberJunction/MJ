import fs from 'node:fs';
import path from 'node:path';
import nunjucks from 'nunjucks';
import { describe, expect, it, vi } from 'vitest';
import type { ActionResult } from '@memberjunction/actions-base';
import {
    CreateCustomActionableCommand,
    type CustomActionableCommand,
    ExecuteAgentParams,
    MJAIAgentEntityExtended,
    RequestBindingCommand,
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseServerActionableCommandHandler,
    HandleActionableCommandHeadless,
    IsBindingRequestsEnabledForAgent,
    LoadRequestBindingCommandHandler,
    RecordDeterministicBindingRequestFromAction,
    SanitizeActionableCommandsWithPlugins,
    SanitizeAndDeduplicateBindingRequestCommands,
    type HeadlessActionableCommandResult,
    type ServerActionableCommandHeadlessContext,
    type ServerActionableCommandSanitizeContext,
} from '../actionable-commands';
import type { AgentRunContext } from '../helpers/AgentRunContext';

LoadRequestBindingCommandHandler();

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const COS_JSON = path.join(REPO_ROOT, 'metadata/agents/.chief-of-staff-agent.json');
const SAGE_JSON = path.join(REPO_ROOT, 'metadata/agents/.sage-agent.json');
const LOOP_PROMPT = path.join(
    REPO_ROOT,
    'metadata/prompts/templates/system/loop-agent-type-system-prompt.template.md'
);

function makeAgent(fields: Partial<MJAIAgentEntityExtended>): MJAIAgentEntityExtended {
    const obj = Object.create(Object.prototype) as MJAIAgentEntityExtended;
    const defaults: Partial<MJAIAgentEntityExtended> = {
        ID: '11111111-0000-4000-8000-000000000001',
        Name: 'Chief of Staff',
        ParentID: null,
        BaseAgentID: null,
        Status: 'Active',
        AgentTypePromptParams: null,
        ...fields,
    };
    for (const key of Object.keys(defaults) as Array<keyof MJAIAgentEntityExtended>) {
        Object.defineProperty(obj, key, {
            value: defaults[key],
            enumerable: true,
            configurable: true,
            writable: true,
        });
    }
    return obj;
}

@RegisterClass(BaseServerActionableCommandHandler, 'fpna:approve-scenario')
class TestFpnaScenarioHandler extends BaseServerActionableCommandHandler<CustomActionableCommand> {
    public override Sanitize(
        commands: readonly CustomActionableCommand[],
        _ctx: ServerActionableCommandSanitizeContext
    ): CustomActionableCommand[] {
        return commands.map((cmd) => ({
            ...cmd,
            metadata: { ...(cmd.metadata ?? {}), serverVerified: true },
        }));
    }

    public override async HandleHeadless(
        command: CustomActionableCommand,
        responsePayload: Record<string, unknown>,
        context: ServerActionableCommandHeadlessContext
    ): Promise<HeadlessActionableCommandResult> {
        return {
            Success: true,
            Message: `Approved ${command.label} by ${context.ContextUser.Email}`,
            Data: { approved: responsePayload['approved'] === true, scenarioId: command.payload?.['scenarioId'] },
        };
    }
}

describe('Pluggable Actionable Commands & Loop Agent request:binding Protocol', () => {
    it('enables enableBindingRequests in Chief of Staff and Sage metadata, defaults OFF otherwise, and inherits to Pepper', () => {
        const cosRecords = JSON.parse(fs.readFileSync(COS_JSON, 'utf8')) as Array<{
            fields: { Name: string; AgentTypePromptParams?: Record<string, unknown> };
        }>;
        const sageRecords = JSON.parse(fs.readFileSync(SAGE_JSON, 'utf8')) as Array<{
            fields: { Name: string; AgentTypePromptParams?: Record<string, unknown> };
        }>;
        expect(cosRecords.find((r) => r.fields.Name === 'Chief of Staff')?.fields.AgentTypePromptParams?.enableBindingRequests).toBe(true);
        expect(sageRecords.find((r) => r.fields.Name === 'Sage')?.fields.AgentTypePromptParams?.enableBindingRequests).toBe(true);

        const defaultAgent = makeAgent({ Name: 'Plain Utility Agent', AgentTypePromptParams: null });
        expect(IsBindingRequestsEnabledForAgent(defaultAgent)).toBe(false);
        expect(
            IsBindingRequestsEnabledForAgent(defaultAgent, {
                __agentTypePromptParams: { enableBindingRequests: 'true' },
            })
        ).toBe(false);

        const cosId = '11111111-0000-4000-8000-000000000101';
        const pepperId = '11111111-0000-4000-8000-000000000102';
        const cos = makeAgent({
            ID: cosId,
            Name: 'Chief of Staff',
            AgentTypePromptParams: JSON.stringify({ enableBindingRequests: true }),
        });
        const pepper = makeAgent({
            ID: pepperId,
            Name: 'Pepper',
            BaseAgentID: cosId,
            AgentTypePromptParams: null,
        });
        const engine = AIEngineBase.Instance as AIEngineBase & { _agents: MJAIAgentEntityExtended[] };
        const prevAgents = engine._agents;
        engine._agents = [cos, pepper];
        try {
            const effective = engine.ResolveEffectiveAgentProperties(pepper);
            const parsed = JSON.parse(effective.AgentTypePromptParams ?? '{}') as Record<string, unknown>;
            expect(parsed['enableBindingRequests']).toBe(true);
            expect(IsBindingRequestsEnabledForAgent(pepper)).toBe(true);
        } finally {
            engine._agents = prevAgents;
        }
    });

    it('renders request:binding instructions in Loop Agent prompt ONLY when enableBindingRequests is true', () => {
        const raw = fs.readFileSync(LOOP_PROMPT, 'utf8');
        // Strip file includes so nunjucks renders the template standalone
        const withoutIncludes = raw.replace(/\{@include [^}]+\}/g, '');
        const env = new nunjucks.Environment(null, { autoescape: false });

        const renderedOff = env.renderString(withoutIncludes, {
            _NATIVE_TOOL_CALLING: false,
            _NATIVE_CONTROL_FLOW: 'envelope',
            _NATIVE_CONTROL: {},
            __agentTypePromptParams: {
                enableBindingRequests: false,
                includeResponseTypeDefinition: { commands: true, handoff: false, tasks: false },
            },
        });
        expect(renderedOff).not.toContain('Requesting Connected-Account Access (`request:binding`)');

        const renderedOn = env.renderString(withoutIncludes, {
            _NATIVE_TOOL_CALLING: false,
            _NATIVE_CONTROL_FLOW: 'envelope',
            _NATIVE_CONTROL: {},
            __agentTypePromptParams: {
                enableBindingRequests: true,
                includeResponseTypeDefinition: { commands: true, handoff: false, tasks: false },
            },
        });
        expect(renderedOn).toContain('Requesting Connected-Account Access (`request:binding`)');
        expect(renderedOn).toContain('"type": "request:binding"');
    });

    it('enforces anti-spoofing, cross-principal guard, scope validation, and deduplication on request:binding', async () => {
        const pepper = makeAgent({
            ID: '22222222-0000-4000-8000-000000000001',
            Name: 'Pepper',
            AgentTypePromptParams: JSON.stringify({ enableBindingRequests: true }),
        });

        const rawCommands: RequestBindingCommand[] = [
            {
                type: 'request:binding',
                label: 'Allow spoofed name',
                provider: 'microsoft365',
                requiredScopes: ['Mail.Read', '*', '__proto__', 'Mail.Read'],
                principalName: 'Spoofed Super Admin',
                reason: 'Check inbox',
                origin: 'tool_error',
            },
            {
                type: 'request:binding',
                label: 'Allow Pepper to check M365',
                provider: 'Microsoft365',
                requiredScopes: ['Calendars.Read'],
                reason: 'Check today meetings and inbox threads.',
                origin: 'agent',
            },
            {
                type: 'request:binding',
                label: 'Bind another principal',
                provider: 'microsoft365',
                principalType: 'agent',
                principalId: '33333333-0000-4000-8000-000000000099',
                principalName: 'Fake Name',
                requiredScopes: ['Mail.Send'],
            },
        ];

        const sanitized = SanitizeAndDeduplicateBindingRequestCommands(rawCommands, { Agent: pepper });
        expect(sanitized).toHaveLength(2);

        // First two deduplicated into one unified card with unioned scopes and trusted principalName
        expect(sanitized[0]?.principalId).toBe(pepper.ID);
        expect(sanitized[0]?.principalName).toBe('Pepper');
        expect(sanitized[0]?.isCrossPrincipalRequest).toBeUndefined();
        expect(sanitized[0]?.requiredScopes).toEqual(['Mail.Read', 'Calendars.Read']);
        expect(sanitized[0]?.reason).toBe('Check today meetings and inbox threads.');

        // Cross-principal request stamped with warning + ignored spoofed principalName
        expect(sanitized[1]?.isCrossPrincipalRequest).toBe(true);
        expect(sanitized[1]?.requestingAgentName).toBe('Pepper');
        expect(sanitized[1]?.principalName).toBeUndefined();

        // Fail-closed: stripped completely when agent does NOT have enableBindingRequests
        const disabledAgent = makeAgent({ Name: 'Disabled Agent', AgentTypePromptParams: null });
        const stripped = await SanitizeActionableCommandsWithPlugins(rawCommands, { Agent: disabledAgent });
        expect(stripped).toBeUndefined();
    });

    it('supports custom @RegisterClass(BaseServerActionableCommandHandler, type) sanitization and headless execution', async () => {
        // Keep class reference live
        expect(TestFpnaScenarioHandler).toBeDefined();

        const customCmd: CustomActionableCommand = CreateCustomActionableCommand({
            type: 'fpna:approve-scenario',
            label: 'Approve Q4 Budget',
            payload: { scenarioId: 'scen-99' },
        });

        const sanitized = await SanitizeActionableCommandsWithPlugins([customCmd], {});
        expect(sanitized).toHaveLength(1);
        expect((sanitized?.[0] as CustomActionableCommand).metadata).toEqual({ serverVerified: true });

        const headless = await HandleActionableCommandHeadless(
            customCmd,
            { approved: true },
            { ContextUser: { ID: 'u-1', Email: 'alex.morgan@northstar.example' } as UserInfo }
        );
        expect(headless.Success).toBe(true);
        expect(headless.Data).toEqual({ approved: true, scenarioId: 'scen-99' });
    });

    it('Path B queues request:binding on remediable failures, ignores org policy blocks, falls back when disabled, and prunes on success', () => {
        const enabledAgent = makeAgent({
            ID: '44444444-0000-4000-8000-000000000001',
            Name: 'Pepper',
            AgentTypePromptParams: JSON.stringify({ enableBindingRequests: true }),
        });
        const ctx = { QueuedActionableCommands: [] } as unknown as AgentRunContext;
        const params = { agent: enabledAgent } as ExecuteAgentParams;

        // 1. INSUFFICIENT_PROVIDER_SCOPES -> queued as request:binding
        const scopeFail: ActionResult = {
            Success: false,
            ResultCode: 'INSUFFICIENT_PROVIDER_SCOPES',
            Message: 'Missing Mail.Send',
            Params: [
                {
                    Name: 'StructuredErrorJSON',
                    Type: 'Output',
                    Value: JSON.stringify({
                        Code: 'INSUFFICIENT_PROVIDER_SCOPES',
                        AccountTypeCode: 'microsoft365',
                        MissingScopes: ['Mail.Send'],
                        RemediationKind: 'oauth_incremental_consent',
                        UserActionMessage: 'Grant Mail.Send on Microsoft 365.',
                    }),
                },
            ],
        };
        RecordDeterministicBindingRequestFromAction(ctx, params, scopeFail);
        expect(ctx.QueuedActionableCommands).toHaveLength(1);
        expect(ctx.QueuedActionableCommands[0]?.type).toBe('request:binding');
        expect((ctx.QueuedActionableCommands[0] as RequestBindingCommand).detectedStateHint).toBe('expand_scopes');

        // 2. Org policy block -> ignored (never queues binding card)
        const orgPolicyFail: ActionResult = {
            Success: false,
            ResultCode: 'CHANNEL_POLICY_BLOCKED',
            Message: 'Disabled for org',
            Params: [
                {
                    Name: 'StructuredErrorJSON',
                    Type: 'Output',
                    Value: JSON.stringify({
                        Code: 'CHANNEL_POLICY_BLOCKED',
                        PolicyField: 'CommunicationProviderPolicy',
                    }),
                },
            ],
        };
        RecordDeterministicBindingRequestFromAction(ctx, params, orgPolicyFail);
        expect(ctx.QueuedActionableCommands).toHaveLength(1);

        // 3. Subsequent success for same provider prunes superseded tool_error request
        const retryOk: ActionResult = {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: 'Sent',
            Params: [{ Name: 'AccountTypeCode', Type: 'Output', Value: 'microsoft365' }],
        };
        RecordDeterministicBindingRequestFromAction(ctx, params, retryOk);
        expect(ctx.QueuedActionableCommands).toHaveLength(0);

        // 4. Disabled agent hitting AGENT_NOT_BOUND falls back to open:resource
        const disabledAgent = makeAgent({ Name: 'Other Agent', AgentTypePromptParams: null });
        const disabledCtx = { QueuedActionableCommands: [] } as unknown as AgentRunContext;
        RecordDeterministicBindingRequestFromAction(
            disabledCtx,
            { agent: disabledAgent } as ExecuteAgentParams,
            {
                Success: false,
                ResultCode: 'AGENT_NOT_BOUND',
                Message: 'Agent not bound',
                Params: [
                    {
                        Name: 'StructuredErrorJSON',
                        Type: 'Output',
                        Value: JSON.stringify({
                            Code: 'AGENT_NOT_BOUND',
                            PolicyField: 'ConnectedAccountBinding',
                            AccountTypeCode: 'microsoft365',
                        }),
                    },
                ],
            }
        );
        expect(disabledCtx.QueuedActionableCommands).toHaveLength(1);
        expect(disabledCtx.QueuedActionableCommands[0]?.type).toBe('open:resource');
    });
});
