import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { BaseRealtimeClient, type RealtimeClientToolCall } from '@memberjunction/ai-realtime-client';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { IMetadataProvider } from '@memberjunction/core';
import type { JSONObject, RealtimeToolDefinition } from '@memberjunction/ai';
import type { RealtimeChannelDescriptor, RealtimeChannelExposure, RealtimeSessionClientPolicy } from '@memberjunction/ai-core-plus';
import {
    BaseRealtimeChannelClient,
    BuildToolBackedVerbs,
    RealtimeSessionRuntime,
    type IRealtimeMediaHost,
    type RealtimeChannelContext,
    type RealtimeChannelVerbResult,
    type StartRealtimeClientSessionResult,
} from '../index';

const INSPECTOR_TOOLS: RealtimeToolDefinition[] = [
    { Name: 'Inspector_OpenUrl', Description: 'Navigate to a URL.', ParametersSchema: { type: 'object', properties: {} } },
    { Name: 'Inspector_GetPageText', Description: 'Read page text.', ParametersSchema: { type: 'object', properties: {} }, ReadsOnly: true },
    { Name: 'Inspector_Inspect', Description: 'Inspect DOM refs.', ParametersSchema: { type: 'object', properties: {} }, ReadsOnly: true },
    { Name: 'Inspector_AchieveGoal', Description: 'Run a multi-step goal.', ParametersSchema: { type: 'object', properties: {} } },
];

/** Native-tool channel mixing read-only tools, exposure-gated tools, and mutating tools. */
@RegisterClass(BaseRealtimeChannelClient, 'ActivityTestInspector')
class InspectorChannel extends BaseRealtimeChannelClient {
    public static Applied: string[] = [];
    public static Instance: InspectorChannel | null = null;
    public ContextForTest: RealtimeChannelContext | null = null;

    public get ChannelName(): string {
        return 'Inspector';
    }

    public override get ToolNamePrefix(): string {
        return 'Inspector_';
    }

    public override GetToolDefinitions(): RealtimeToolDefinition[] {
        return INSPECTOR_TOOLS;
    }

    protected override OnInitialize(): void {
        InspectorChannel.Instance = this;
        this.ContextForTest = this.Context;
    }

    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: 'Inspector',
            Version: '2.0.0',
            DisplayName: 'Inspector',
            Instructions: 'Inspects and drives pages.',
            Nouns: [{ Name: 'page', Description: 'Current page', Schema: { type: 'object' } }],
            Verbs: BuildToolBackedVerbs(INSPECTOR_TOOLS, 'Inspector_', 'agent', {
                Inspector_GetPageText: 'state',
                Inspector_Inspect: 'state',
                Inspector_AchieveGoal: 'state',
            }),
            DisplayPolicy: 'open-on-start',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'pixels',
        };
    }

    public override ApplyAgentTool(toolName: string): string {
        InspectorChannel.Applied.push(toolName);
        return JSON.stringify({ success: true, tool: toolName });
    }
}

/** V2 proxy-only channel (no native tools) with a read-only verb and a mutating verb. */
@RegisterClass(BaseRealtimeChannelClient, 'ActivityTestWorkspace')
class WorkspaceProxyChannel extends BaseRealtimeChannelClient {
    public static AppliedVerbs: string[] = [];

    public get ChannelName(): string {
        return 'WorkspaceProxy';
    }

    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: 'WorkspaceProxy',
            Version: '2.0.0',
            DisplayName: 'Workspace Proxy',
            Instructions: 'Shows docs.',
            Nouns: [{ Name: 'docs', Description: 'Open docs', Schema: { type: 'object' } }],
            Verbs: [
                {
                    Name: 'get_state',
                    Description: 'Read-only peek at open docs.',
                    ParametersSchema: { type: 'object', properties: {} },
                    InvokableBy: 'agent',
                    ReturnsChannelData: 'state',
                },
                {
                    Name: 'focus',
                    Description: 'Focus an open doc.',
                    ParametersSchema: { type: 'object', properties: {} },
                    InvokableBy: 'agent',
                },
            ],
            DisplayPolicy: 'open-on-start',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'state',
        };
    }

    public override IsReadOnlyVerb(verbName: string): boolean {
        return verbName.trim().toLowerCase() === 'get_state';
    }

    public override ApplyVerb(verb: string, _args: JSONObject): RealtimeChannelVerbResult {
        WorkspaceProxyChannel.AppliedVerbs.push(verb);
        return { Success: true, Result: { verb } };
    }
}

/** Native-tool channel declaring ReadsOnly on GetToolDefinitions() without BuildToolBackedVerbs. */
@RegisterClass(BaseRealtimeChannelClient, 'ActivityTestToolFlagOnly')
class ToolFlagOnlyChannel extends BaseRealtimeChannelClient {
    public static Applied: string[] = [];

    public get ChannelName(): string {
        return 'ToolFlagOnly';
    }

    public override get ToolNamePrefix(): string {
        return 'FlagOnly_';
    }

    public override GetToolDefinitions(): RealtimeToolDefinition[] {
        return [
            { Name: 'FlagOnly_Peek', Description: 'Read only.', ParametersSchema: { type: 'object', properties: {} }, ReadsOnly: true },
            { Name: 'FlagOnly_Write', Description: 'Mutates.', ParametersSchema: { type: 'object', properties: {} } },
        ];
    }

    public override GetDescriptor(): RealtimeChannelDescriptor {
        return {
            Key: 'ToolFlagOnly',
            Version: '2.0.0',
            DisplayName: 'Tool Flag Only',
            Instructions: 'Tests tool-level ReadsOnly fallback.',
            Nouns: [],
            Verbs: [
                { Name: 'Peek', NativeToolName: 'FlagOnly_Peek', Description: 'Read only.', ParametersSchema: { type: 'object' }, InvokableBy: 'agent' },
                { Name: 'Write', NativeToolName: 'FlagOnly_Write', Description: 'Mutates.', ParametersSchema: { type: 'object' }, InvokableBy: 'agent' },
            ],
            DisplayPolicy: 'open-on-start',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'state',
        };
    }

    public override ApplyAgentTool(toolName: string): string {
        ToolFlagOnlyChannel.Applied.push(toolName);
        return JSON.stringify({ success: true, tool: toolName });
    }
}

@RegisterClass(BaseRealtimeClient, 'channel-activity-fake')
class ActivityFakeClient extends BaseRealtimeClient {
    public static Instance: ActivityFakeClient | null = null;
    public static Results: Array<{ CallID: string; Output: string }> = [];

    public async Connect(): Promise<void> {
        ActivityFakeClient.Instance = this;
        this.emitStateChange('listening');
    }

    public Fire(call: RealtimeClientToolCall): void {
        this.emitToolCall(call);
    }

    public SendText(): void {}
    public CancelActiveResponse(): void {}
    public SendContextNote(): void {}
    public RequestSpokenUpdate(): void {}
    public SendToolResult(callID: string, outputJson: string): void {
        ActivityFakeClient.Results.push({ CallID: callID, Output: outputJson });
    }
    public SetMuted(): void {}
    public async Disconnect(): Promise<void> {}
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
}

class StubMediaHost implements IRealtimeMediaHost {
    public async AcquireMicrophone(): Promise<MediaStream> {
        return { getTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream;
    }
}

class StubMintProvider {
    constructor(
        public Policy: RealtimeSessionClientPolicy,
        public Entities: Array<{ Name: string }> = [{ Name: 'MJ: AI Agent Channels' }],
    ) {}

    public async ExecuteGQL(query: string): Promise<Record<string, unknown>> {
        if (query.includes('mutation StartRealtimeClientSession')) {
            const result: StartRealtimeClientSessionResult = {
                AgentSessionId: 'session-activity-1',
                ConversationId: 'conv-activity-1',
                Provider: 'channel-activity-fake',
                Model: 'm',
                EphemeralToken: 't',
                ExpiresAt: '2030-01-01T00:00:00Z',
                SessionConfigJson: '{}',
                ModelName: 'Fake',
                NarrationInstructionsTemplate: null,
                PriorChannelStatesJson: null,
            };
            if (query.includes('ClientPolicyJson')) {
                result.ClientPolicyJson = JSON.stringify(this.Policy);
            }
            return { StartRealtimeClientSession: result };
        }
        return {};
    }

    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

function policyFor(exposure: RealtimeChannelExposure): RealtimeSessionClientPolicy {
    return {
        Version: 1,
        Channels: [
            { Key: 'Inspector', DisplayPolicy: 'open-on-start', MaxExposure: 'pixels', Exposure: exposure, Source: 'default' },
            { Key: 'WorkspaceProxy', DisplayPolicy: 'open-on-start', MaxExposure: 'state', Exposure: exposure, Source: 'default' },
            { Key: 'ToolFlagOnly', DisplayPolicy: 'open-on-start', MaxExposure: 'state', Exposure: exposure, Source: 'default' },
        ],
    };
}

async function startRuntime(exposure: RealtimeChannelExposure): Promise<{ runtime: RealtimeSessionRuntime; activities: string[] }> {
    const runtime = new RealtimeSessionRuntime(new StubMediaHost());
    runtime.Provider = new StubMintProvider(policyFor(exposure)) as unknown as IMetadataProvider;
    const activities: string[] = [];
    runtime.ChannelActivity$.subscribe((plugin) => activities.push(plugin.ChannelName));
    await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', null, null, null, null, false, null, null, null);
    return { runtime, activities };
}

async function callNativeTool(name: string): Promise<{ success: boolean; errorCode?: string; error?: string; tool?: string }> {
    ActivityFakeClient.Results = [];
    ActivityFakeClient.Instance?.Fire({ CallID: `call-${name}`, ToolName: name, ArgumentsJson: '{}' });
    await vi.waitFor(() => expect(ActivityFakeClient.Results.length).toBeGreaterThan(0));
    return JSON.parse(ActivityFakeClient.Results[0].Output) as { success: boolean; errorCode?: string; error?: string; tool?: string };
}

describe('RealtimeSessionRuntime: ChannelActivity$ skips ReadsOnly and exposure-refused calls (#6391)', () => {
    beforeEach(() => {
        InspectorChannel.Applied = [];
        InspectorChannel.Instance = null;
        WorkspaceProxyChannel.AppliedVerbs = [];
        ToolFlagOnlyChannel.Applied = [];
        ActivityFakeClient.Instance = null;
        ActivityFakeClient.Results = [];
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: async () => undefined,
            AgentChannels: [
                { ID: 'c1', Name: 'Inspector', ClientPluginClass: 'ActivityTestInspector', IsActive: true },
                { ID: 'c2', Name: 'WorkspaceProxy', ClientPluginClass: 'ActivityTestWorkspace', IsActive: true },
                { ID: 'c3', Name: 'ToolFlagOnly', ClientPluginClass: 'ActivityTestToolFlagOnly', IsActive: true },
            ],
        } as unknown as AIEngineBase);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => vi.restoreAllMocks());

    it('BaseRealtimeChannelClient.IsReadOnlyTool and IsReadOnlyVerb reflect ReadsOnly: true on tools and proxy overrides', () => {
        const inspector = new InspectorChannel();
        expect(inspector.IsReadOnlyTool('Inspector_GetPageText')).toBe(true);
        expect(inspector.IsReadOnlyTool('Inspector_Inspect')).toBe(true);
        expect(inspector.IsReadOnlyTool('Inspector_OpenUrl')).toBe(false);
        expect(inspector.IsReadOnlyTool('Inspector_AchieveGoal')).toBe(false);
        expect(inspector.IsReadOnlyVerb('GetPageText')).toBe(true);
        expect(inspector.IsReadOnlyVerb('Inspect')).toBe(true);
        expect(inspector.IsReadOnlyVerb('OpenUrl')).toBe(false);
        expect(inspector.IsReadOnlyVerb('AchieveGoal')).toBe(false);

        const proxy = new WorkspaceProxyChannel();
        expect(proxy.IsReadOnlyVerb('get_state')).toBe(true);
        expect(proxy.IsReadOnlyVerb('focus')).toBe(false);
    });

    it('calling a ReadsOnly native tool executes the tool but does NOT emit ChannelActivity$ or mark the channel used', async () => {
        const { runtime, activities } = await startRuntime('pixels');

        const textResult = await callNativeTool('Inspector_GetPageText');
        const inspectResult = await callNativeTool('Inspector_Inspect');

        expect(textResult).toMatchObject({ success: true, tool: 'Inspector_GetPageText' });
        expect(inspectResult).toMatchObject({ success: true, tool: 'Inspector_Inspect' });
        expect(InspectorChannel.Applied).toEqual(['Inspector_GetPageText', 'Inspector_Inspect']);
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(false);

        await runtime.EndRealtimeSession();
    });

    it('a native tool refused by exposure policy does NOT emit ChannelActivity$ or mark the channel used', async () => {
        const { runtime, activities } = await startRuntime('none');

        const refusedMutating = await callNativeTool('Inspector_AchieveGoal');
        const refusedReadOnly = await callNativeTool('Inspector_GetPageText');

        expect(refusedMutating).toMatchObject({ success: false, errorCode: 'exposure_restricted' });
        expect(refusedReadOnly).toMatchObject({ success: false, errorCode: 'exposure_restricted' });
        expect(InspectorChannel.Applied).toEqual([]);
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(false);

        await runtime.EndRealtimeSession();
    });

    it('a subsequent mutating native tool DOES emit ChannelActivity$ and marks the channel used after prior read-only and refused calls', async () => {
        const { runtime, activities } = await startRuntime('state');

        // 1. Read-only tool runs silently without spending the reveal.
        expect((await callNativeTool('Inspector_GetPageText')).success).toBe(true);
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(false);

        // 2. Exposure-refused mutating tool fails silently without spending the reveal.
        runtime.SetUserChannelExposure('Inspector', 'none');
        expect((await callNativeTool('Inspector_AchieveGoal')).errorCode).toBe('exposure_restricted');
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(false);

        // 3. Real mutating tool fires ChannelActivity$ and marks the channel used.
        expect((await callNativeTool('Inspector_OpenUrl')).success).toBe(true);
        expect(activities).toEqual(['Inspector']);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(true);

        await runtime.EndRealtimeSession();
    });

    it('honors ReadsOnly: true declared directly on GetToolDefinitions() even when the verb omits it', async () => {
        const { runtime, activities } = await startRuntime('state');

        expect((await callNativeTool('FlagOnly_Peek')).success).toBe(true);
        expect(ToolFlagOnlyChannel.Applied).toEqual(['FlagOnly_Peek']);
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('ToolFlagOnly')).toBe(false);

        expect((await callNativeTool('FlagOnly_Write')).success).toBe(true);
        expect(activities).toEqual(['ToolFlagOnly']);
        expect(runtime.HasChannelBeenUsed('ToolFlagOnly')).toBe(true);

        await runtime.EndRealtimeSession();
    });

    it('ContextTool proxy dispatch skips ChannelActivity$ for ReadsOnly verbs and emits it for mutating verbs', async () => {
        const { runtime, activities } = await startRuntime('state');
        const dispatch = InspectorChannel.Instance!.ContextForTest!.DispatchContextAction!;

        const readOutcome = await dispatch({ Target: { Channel: 'WorkspaceProxy' }, Action: 'get_state', Params: {} });
        expect(readOutcome.Success).toBe(true);
        expect(WorkspaceProxyChannel.AppliedVerbs).toEqual(['get_state']);
        expect(activities).toEqual([]);
        expect(runtime.HasChannelBeenUsed('WorkspaceProxy')).toBe(false);

        const mutateOutcome = await dispatch({ Target: { Channel: 'WorkspaceProxy' }, Action: 'focus', Params: {} });
        expect(mutateOutcome.Success).toBe(true);
        expect(WorkspaceProxyChannel.AppliedVerbs).toEqual(['get_state', 'focus']);
        expect(activities).toEqual(['WorkspaceProxy']);
        expect(runtime.HasChannelBeenUsed('WorkspaceProxy')).toBe(true);

        // Tool-backed channel reached via ContextTool proxy also honors ReadsOnly: true without spending reveal.
        const proxyReadNative = await dispatch({ Target: { Channel: 'Inspector' }, Action: 'GetPageText', Params: {} });
        expect(proxyReadNative.Success).toBe(true);
        expect(InspectorChannel.Applied).toEqual(['Inspector_GetPageText']);
        expect(activities).toEqual(['WorkspaceProxy']);
        expect(runtime.HasChannelBeenUsed('Inspector')).toBe(false);

        await runtime.EndRealtimeSession();
    });
});
