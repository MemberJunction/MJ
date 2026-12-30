import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import { BaseRealtimeClient } from '@memberjunction/ai-realtime-client';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { IMetadataProvider } from '@memberjunction/core';
import type { RealtimeContextNoteOptions } from '@memberjunction/ai';
import {
    BaseRealtimeChannelClient,
    RealtimeSessionRuntime,
    type IRealtimeMediaHost,
    type RealtimeInitialContextNote,
    type StartRealtimeClientSessionResult,
} from '../index';
import type { JSONObject } from '@memberjunction/ai';
import { FormChannel, makeChannelContext } from './channel-test-helpers';

class FakeMediaChannel extends BaseRealtimeChannelClient {
    public get ChannelName(): string {
        return 'Media';
    }
    public override GetDescriptor() {
        return {
            Key: 'Media',
            Version: '2.0.0',
            DisplayName: 'Media',
            Instructions: 'Shows media items.',
            Nouns: [],
            Verbs: [],
            DisplayPolicy: 'open-on-start' as const,
            DefaultAvailability: 'all-sessions' as const,
            MaxExposure: 'state' as const,
        };
    }
    public override GetState(): JSONObject {
        return {};
    }
}

class FakeOnDemandCrmChannel extends BaseRealtimeChannelClient {
    public get ChannelName(): string {
        return 'CRM';
    }
    public override GetDescriptor() {
        return {
            Key: 'CRM',
            Version: '2.0.0',
            DisplayName: 'CRM',
            Instructions: 'CRM side panel.',
            Nouns: [],
            Verbs: [],
            DisplayPolicy: 'on-demand' as const,
            DefaultAvailability: 'all-sessions' as const,
            MaxExposure: 'state' as const,
        };
    }
    public override GetState(): JSONObject {
        return {};
    }
}

@RegisterClass(BaseRealtimeClient, 'memory-options-fake-provider')
class MemoryOptionsFakeClient extends BaseRealtimeClient {
    public static RecordedCalls: Array<{ Text: string; Options?: RealtimeContextNoteOptions }> = [];
    public static ListenOnConnect = true;
    public static Instance: MemoryOptionsFakeClient | null = null;

    public async Connect(): Promise<void> {
        MemoryOptionsFakeClient.Instance = this;
        if (MemoryOptionsFakeClient.ListenOnConnect) {
            this.emitStateChange('listening');
        } else {
            this.emitStateChange('connecting');
        }
    }

    public EmitState(state: 'connecting' | 'listening' | 'speaking'): void {
        this.emitStateChange(state);
    }

    public SendText(): void {}
    public CancelActiveResponse(): void {}

    public SendContextNote(text: string, options?: RealtimeContextNoteOptions): void {
        this.ConversationMemory.Record({ Kind: 'note', Text: text, ...options });
        MemoryOptionsFakeClient.RecordedCalls.push({ Text: text, Options: options });
    }

    public RequestSpokenUpdate(): void {}
    public SendToolResult(): void {}
    public SetMuted(): void {}
    public async Disconnect(): Promise<void> {}
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
}

class Host implements IRealtimeMediaHost {
    public async AcquireMicrophone(): Promise<MediaStream> {
        return { getTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream;
    }
}

class SimpleMintProvider {
    public readonly sessionId = 'transport-mem';
    public Entities: unknown[] = [{ Name: 'MJ: AI Agent Channels' }];
    public InitialContextNotes: RealtimeInitialContextNote[] | null | undefined = undefined;
    public ClientPolicyJson: string | null | undefined = undefined;

    public async ExecuteGQL(query: string): Promise<unknown> {
        if (query.includes('mutation StartRealtimeClientSession')) {
            const result: StartRealtimeClientSessionResult = {
                AgentSessionId: 'session-mem-1',
                ConversationId: 'conv-mem-1',
                Provider: 'memory-options-fake-provider',
                Model: 'm',
                EphemeralToken: 'tok',
                ExpiresAt: '2030-01-01T00:00:00Z',
                SessionConfigJson: '{}',
                ModelName: 'Fake',
                NarrationInstructionsTemplate: null,
                PriorChannelStatesJson: null,
                ...(this.ClientPolicyJson !== undefined ? { ClientPolicyJson: this.ClientPolicyJson } : {}),
                ...(this.InitialContextNotes !== undefined ? { InitialContextNotes: this.InitialContextNotes } : {}),
            };
            return { StartRealtimeClientSession: result };
        }
        return {};
    }

    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

describe('RealtimeSessionRuntime & BaseRealtimeChannelClient context-note memory options', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        MemoryOptionsFakeClient.RecordedCalls = [];
        MemoryOptionsFakeClient.ListenOnConnect = true;
        MemoryOptionsFakeClient.Instance = null;
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: async () => undefined,
            AgentChannels: [],
        } as unknown as AIEngineBase);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('suppresses SendContextNote before initial listening, forwards options once live, and preserves notes arriving mid-resume', async () => {
        MemoryOptionsFakeClient.ListenOnConnect = false;
        const runtime = new RealtimeSessionRuntime(new Host());
        runtime.Provider = new SimpleMintProvider() as unknown as IMetadataProvider;

        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage');
        expect(MemoryOptionsFakeClient.Instance).not.toBeNull();

        // Pre-live (initial connecting): suppressed so t=0 duplicate notes are not sent
        runtime.SendContextNote('[app-context] initial duplicate', { StateKey: 'app-context' });
        expect(MemoryOptionsFakeClient.RecordedCalls).toHaveLength(0);

        // Session goes live
        MemoryOptionsFakeClient.Instance!.EmitState('listening');
        runtime.SendContextNote('[app-context] delta screen 1', {
            StateKey: 'app-context',
            MemoryText: '[app-context] full snapshot screen 1',
        });
        expect(MemoryOptionsFakeClient.RecordedCalls).toHaveLength(1);
        expect(MemoryOptionsFakeClient.RecordedCalls[0]).toEqual({
            Text: '[app-context] delta screen 1',
            Options: {
                StateKey: 'app-context',
                MemoryText: '[app-context] full snapshot screen 1',
            },
        });

        // Mid-call reconnect starts (listening -> connecting sets Resuming$ = true)
        MemoryOptionsFakeClient.Instance!.EmitState('connecting');
        runtime.SendContextNote('[app-context] delta screen 2 during outage', {
            StateKey: 'app-context',
            MemoryText: '[app-context] full snapshot screen 2',
        });
        expect(MemoryOptionsFakeClient.RecordedCalls).toHaveLength(2);

        const memory = MemoryOptionsFakeClient.Instance!.ConversationMemory;
        const seed = memory.Seed();
        expect(memory.StateEntryCount).toBe(1);
        expect(seed.Entries.map((e) => e.Text)).toEqual(['[app-context] full snapshot screen 2']);

        await runtime.EndRealtimeSession();
    });

    it('tags BaseRealtimeChannelClient opened, perception, and exposure-withdrawal notes with replaceable StateKey + full MemoryText, while keeping Complete durable', async () => {
        const memoryClient = new MemoryOptionsFakeClient();
        const recorded: Array<{ Text: string; Options?: RealtimeContextNoteOptions }> = [];
        const channel = new FormChannel();
        channel.Initialize(
            makeChannelContext({
                Client: memoryClient,
                SendContextNote: (text: string, options?: RealtimeContextNoteOptions) => {
                    memoryClient.ConversationMemory.Record({ Kind: 'note', Text: text, ...options });
                    recorded.push({ Text: text, Options: options });
                },
            }),
        );

        await channel.Open({ title: 'Initial Form' });
        expect(recorded).toHaveLength(1);
        const expectedStateKey = `channel:${channel.ChannelName}:${channel.InstanceId}`;
        expect(recorded[0].Options?.StateKey).toBe(expectedStateKey);
        expect(recorded[0].Options?.MemoryText).toContain('state_snapshot');

        // Mutate state twice inside perception window -> coalesces into delta on wire + full state_snapshot in MemoryText
        channel.ApplyVerb('SetField', { name: 'name', value: 'Step 1' });
        channel.ApplyVerb('SetField', { name: 'name', value: 'Step 2' });
        vi.advanceTimersByTime(1000);

        expect(recorded).toHaveLength(2);
        expect(recorded[1].Text).toContain('delta');
        expect(recorded[1].Options?.StateKey).toBe(expectedStateKey);
        expect(recorded[1].Options?.MemoryText).toContain('state_snapshot');
        expect(recorded[1].Options?.MemoryText).toContain('Step 2');
        expect(memoryClient.ConversationMemory.StateEntryCount).toBe(1);
        expect(memoryClient.ConversationMemory.Seed().Entries[0].Text).toContain('Step 2');

        // Complete() is a discrete submission event -> unkeyed durable note
        channel.Submit();
        expect(recorded).toHaveLength(3);
        expect(recorded[2].Options).toBeUndefined();
        expect(memoryClient.ConversationMemory.EntryCount).toBe(1);

        // Withdrawing exposure to 'none' overwrites the channel's state key in reconnect memory so Step 2 cannot leak
        channel.ApplyExposure({ Policy: 'none', Reasons: ['Zero data retention enabled'] });
        expect(recorded).toHaveLength(4);
        expect(recorded[3].Options?.StateKey).toBe(expectedStateKey);
        const postWithdrawSeedTexts = memoryClient.ConversationMemory.Seed().Entries.map((e) => e.Text);
        expect(postWithdrawSeedTexts.some((t) => t.includes('Step 2'))).toBe(false);
        expect(postWithdrawSeedTexts.some((t) => t.includes('exposure_changed'))).toBe(true);

        channel.Dispose();
    });

    it('delivers structured InitialContextNotes with StateKey, Ephemeral, and MemoryText verbatim once connected without resending (F-4)', async () => {
        const mediaNote: RealtimeInitialContextNote = {
            ChannelName: 'Media',
            Text: '[media-library] 1. "Demo Slide" (image) fileId: file-1',
            IsServerOnly: false,
            StateKey: 'agent-media-kit',
        };
        const crmNote: RealtimeInitialContextNote = {
            ChannelName: 'CRM',
            Text: '[crm] delta summary',
            IsServerOnly: false,
            StateKey: 'crm-account-context',
            MemoryText: '[crm] full account context snapshot',
        };
        const ephemeralNote: RealtimeInitialContextNote = {
            ChannelName: 'ServerAlert',
            Text: '[alert] one-shot startup tip',
            IsServerOnly: true,
            Ephemeral: true,
        };
        const durableServerNote: RealtimeInitialContextNote = {
            ChannelName: 'ServerSummary',
            Text: '[summary] durable server note',
            IsServerOnly: true,
        };

        // 1. Deferred listening: Connect resolves while still 'connecting'; notes wait until 'listening' arrives.
        // Mount Media (open-on-start) and CRM (on-demand / advertised) as host channels.
        MemoryOptionsFakeClient.ListenOnConnect = false;
        const provider = new SimpleMintProvider();
        provider.InitialContextNotes = [
            mediaNote,
            { ChannelName: 'Media', Text: '   ', IsServerOnly: false },
            crmNote,
            ephemeralNote,
            durableServerNote,
        ];
        const runtime = new RealtimeSessionRuntime(new Host());
        runtime.Provider = provider as unknown as IMetadataProvider;

        const hostChannels = [
            { Create: () => new FakeMediaChannel() },
            { Create: () => new FakeOnDemandCrmChannel() },
        ];
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
            HostChannels: hostChannels,
        });
        expect(MemoryOptionsFakeClient.RecordedCalls).toHaveLength(0);

        MemoryOptionsFakeClient.Instance!.EmitState('listening');
        // Filter out the [channels] catalog note so we assert strictly on the initial context notes.
        const deliveredInitial = MemoryOptionsFakeClient.RecordedCalls.filter((c) => c.Options?.StateKey !== 'channel-catalog');
        expect(deliveredInitial).toEqual([
            { Text: mediaNote.Text, Options: { StateKey: 'agent-media-kit' } },
            { Text: crmNote.Text, Options: { StateKey: 'crm-account-context', MemoryText: crmNote.MemoryText } },
            { Text: ephemeralNote.Text, Options: { Ephemeral: true } },
            { Text: durableServerNote.Text, Options: undefined },
        ]);

        // Verify reconnect memory semantics:
        // - Keyed custom channel note stored MemoryText under its StateKey and can be replaced by a later update.
        const memory = MemoryOptionsFakeClient.Instance!.ConversationMemory;
        expect(memory.GetKeyedState('agent-media-kit')).toBe(mediaNote.Text);
        expect(memory.GetKeyedState('crm-account-context')).toBe(crmNote.MemoryText);
        runtime.SendContextNote('[crm] updated snapshot', { StateKey: 'crm-account-context' });
        expect(memory.GetKeyedState('crm-account-context')).toBe('[crm] updated snapshot');
        // - Ephemeral note was NOT stored in reconnect memory; durable server note WAS stored.
        const seedTexts = memory.Seed().Entries.map((e) => e.Text);
        expect(seedTexts).not.toContain(ephemeralNote.Text);
        expect(seedTexts).toContain(durableServerNote.Text);

        // Subsequent state transitions must NOT resend initial context notes.
        const callsBeforeTransitions = MemoryOptionsFakeClient.RecordedCalls.length;
        MemoryOptionsFakeClient.Instance!.EmitState('speaking');
        MemoryOptionsFakeClient.Instance!.EmitState('listening');
        expect(MemoryOptionsFakeClient.RecordedCalls).toHaveLength(callsBeforeTransitions);
        await runtime.EndRealtimeSession();

        // 2. Immediate listening: Connect reports 'listening' before resolving, notes flush right away.
        MemoryOptionsFakeClient.RecordedCalls = [];
        MemoryOptionsFakeClient.ListenOnConnect = true;
        provider.InitialContextNotes = [mediaNote];
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
            HostChannels: [{ Create: () => new FakeMediaChannel() }],
        });
        const immediateDelivered = MemoryOptionsFakeClient.RecordedCalls.filter((c) => c.Options?.StateKey !== 'channel-catalog');
        expect(immediateDelivered).toEqual([
            { Text: mediaNote.Text, Options: { StateKey: 'agent-media-kit' } },
        ]);
        await runtime.EndRealtimeSession();

        // 3. Teardown before 'listening' clears pending notes so they never leak into a later session.
        MemoryOptionsFakeClient.RecordedCalls = [];
        MemoryOptionsFakeClient.ListenOnConnect = false;
        provider.InitialContextNotes = [durableServerNote];
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage');
        await runtime.EndRealtimeSession();

        MemoryOptionsFakeClient.ListenOnConnect = true;
        provider.InitialContextNotes = null;
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage');
        expect(MemoryOptionsFakeClient.RecordedCalls).toEqual([]);
        await runtime.EndRealtimeSession();
    });

    it('drops client-surface InitialContextNotes when that channel is neither active nor advertised (narrow/mobile defense-in-depth, F-1)', async () => {
        MemoryOptionsFakeClient.ListenOnConnect = true;
        const provider = new SimpleMintProvider();
        provider.InitialContextNotes = [
            {
                ChannelName: 'Media',
                Text: '[media-library] 1. "Desktop Only" (pdf) fileId: f-1 [PRELOAD]',
                IsServerOnly: false,
                StateKey: 'agent-media-kit',
            },
            {
                ChannelName: 'ServerInsights',
                Text: '[insights] server-only note still delivered',
                IsServerOnly: true,
            },
        ];
        const runtime = new RealtimeSessionRuntime(new Host());
        runtime.Provider = provider as unknown as IMetadataProvider;

        // ChannelFilter omits Media (simulating narrow/mobile viewport).
        await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
            HostChannels: [{ Create: () => new FakeMediaChannel() }],
            ChannelFilter: (plugin) => plugin.ChannelName !== 'Media',
            ChannelFilterReason: 'Requires a wider desktop view.',
        });

        const deliveredInitial = MemoryOptionsFakeClient.RecordedCalls.filter((c) => c.Options?.StateKey !== 'channel-catalog');
        expect(deliveredInitial).toEqual([
            { Text: '[insights] server-only note still delivered', Options: undefined },
        ]);
        await runtime.EndRealtimeSession();
    });
});
