import { describe, it, expect, vi } from 'vitest';
import {
    BaseRealtimeSession,
    RealtimeConversationMemory,
    type RealtimeInputFrame,
    type RealtimeReconnectContext,
    type RealtimeSessionError,
    type RealtimeToolCall,
    type RealtimeToolDefinition,
    type RealtimeTranscript,
    type RealtimeUsage,
} from '@memberjunction/ai';
import {
    BuildDeterministicRollingCallSummary,
    BuildSessionChannelPolicy,
    INVOKE_TARGET_AGENT_TOOL_NAME,
    ROLLING_CALL_SUMMARY_STATE_KEY,
    RealtimeRollingCompactor,
    RealtimeToolBroker,
    type DelegateToTargetRequest,
} from '../index';

class FakeCompactionSession extends BaseRealtimeSession {
    public readonly SentContextNotes: Array<{ Text: string; StateKey?: string }> = [];
    public readonly DeletedItems: string[] = [];
    public LastReconnectSeedText: string | null = null;

    constructor() {
        super(undefined, null);
    }

    public SendContextNote(text: string, options?: { StateKey?: string }): void {
        this.SentContextNotes.push({ Text: text, StateKey: options?.StateKey });
    }

    public DeleteConversationItem(itemId: string): boolean {
        this.DeletedItems.push(itemId);
        return true;
    }

    protected override async Reconnect(context: RealtimeReconnectContext): Promise<void> {
        this.LastReconnectSeedText = context.ConversationSeed
            ? context.ConversationSeed.Entries.map((e) => ('Text' in e ? e.Text : '')).join('\n')
            : null;
    }

    protected override emitSessionError(_error: RealtimeSessionError): void {}
    public SendInput(_frame: RealtimeInputFrame): void {}
    public async RegisterTools(_tools: RealtimeToolDefinition[]): Promise<void> {}
    public async SendToolResult(_callID: string, _output: string): Promise<void> {}
    public OnOutput(_handler: (chunk: ArrayBuffer) => void): void {}
    public OnTranscript(_handler: (t: RealtimeTranscript) => void): void {}
    public OnToolCall(_handler: (call: RealtimeToolCall) => void): void {}
    public OnInterruption(_handler: () => void): void {}
    public OnError(_handler: (error: RealtimeSessionError) => void): void {}
    public OnUsage(_handler: (u: RealtimeUsage) => void): void {}
    public async Close(): Promise<void> {
        this.DisposeReconnectTimers();
    }
}

describe('RealtimeRollingCompactor', () => {
    it('evaluates usage high-water ratios accurately', () => {
        const compactor = new RealtimeRollingCompactor({ HighWaterRatio: 0.7 });
        expect(compactor.ShouldCompactOnUsage({ InputTokens: 69_000 }, 100_000)).toBe(false);
        expect(compactor.ShouldCompactOnUsage({ InputTokens: 70_000 }, 100_000)).toBe(true);
        expect(compactor.ShouldCompactOnUsage({ InputTokens: 90_000 }, 0)).toBe(false);
    });

    it('folds oldest turns + prior summary into StateKey rolling_call_summary and prunes wire item IDs', async () => {
        const memory = new RealtimeConversationMemory({ MaxSeedChars: 2000 });
        memory.Record({ Kind: 'note', Text: 'Prior summary: Acme renewal.', StateKey: ROLLING_CALL_SUMMARY_STATE_KEY });
        memory.Record({
            Kind: 'user',
            Text: 'We agreed to a 15 percent enterprise discount for Acme Corp.',
            SpeakerRole: 'remote',
            SpeakerLabel: 'Jordan',
            ItemId: 'item-1',
        });
        memory.Record({ Kind: 'assistant', Text: 'Captured Acme discount agreement.' });
        memory.Record({
            Kind: 'user',
            Text: 'Keep this latest turn verbatim in the tail window.',
            SpeakerRole: 'user',
            ItemId: 'item-2',
        });

        const session = new FakeCompactionSession();
        const summarizer = vi.fn(async (input) => {
            expect(input.PriorSummary).toContain('Acme renewal');
            expect(input.BatchLines.some((l) => l.includes('Jordan'))).toBe(true);
            return 'Participants: Jordan, You. Decision: 15% enterprise discount for Acme Corp.';
        });

        const compactor = new RealtimeRollingCompactor({
            Summarizer: summarizer,
            RetainRecentChars: 80,
        });
        const result = await compactor.CompactMemory(memory, {
            Reason: 'usage-high-water',
            Session: session,
        });

        expect(result.Compacted).toBe(true);
        expect(result.UsedFallback).toBe(false);
        expect(result.EntriesCompacted).toBeGreaterThanOrEqual(2);
        expect(result.PrunedItemIds).toContain('item-1');
        expect(session.DeletedItems).toContain('item-1');
        expect(memory.GetKeyedState(ROLLING_CALL_SUMMARY_STATE_KEY)).toContain('15% enterprise discount');
        expect(session.SentContextNotes.some((n) => n.StateKey === ROLLING_CALL_SUMMARY_STATE_KEY)).toBe(true);
        await session.Close();
    });

    it('falls back deterministically when the summarizer throws and attaches cleanly to pre-rollover hooks', async () => {
        const fallback = BuildDeterministicRollingCallSummary('Old baseline.', ['[Remote Participant]: Check SLA'], 1000);
        expect(fallback).toContain('Old baseline.');
        expect(fallback).toContain('Check SLA');

        const session = new FakeCompactionSession();
        session.ConversationMemory.Record({
            Kind: 'user',
            Text: 'Older turn discussing Q4 budget approvals for Project Atlas.',
            SpeakerRole: 'remote',
            ItemId: 'item-old',
        });
        session.ConversationMemory.Record({
            Kind: 'assistant',
            Text: 'Logged Q4 budget discussion for Project Atlas.',
        });
        session.ConversationMemory.Record({
            Kind: 'user',
            Text: 'Latest recent turn staying verbatim.',
            SpeakerRole: 'user',
            ItemId: 'item-new',
        });

        const compactor = new RealtimeRollingCompactor({
            Summarizer: async () => {
                throw new Error('LLM unavailable');
            },
            RetainRecentChars: 60,
        });
        compactor.AttachToSession(session);

        const reconnected = await session.TriggerReconnect('connection-lost');
        expect(reconnected).toBe(true);
        expect(session.ConversationMemory.GetKeyedState(ROLLING_CALL_SUMMARY_STATE_KEY)).toContain('Project Atlas');
        expect(session.LastReconnectSeedText).toContain('Project Atlas');
        expect(session.DeletedItems).toContain('item-old');
        await session.Close();
    });
});

describe('RealtimeToolBroker read-only ToolPolicy propagation', () => {
    it('stamps ToolPolicy: read-only and UntrustedExternalSender onto delegated calls', async () => {
        const receivedRequests: DelegateToTargetRequest[] = [];
        const broker = new RealtimeToolBroker({
            TargetAgentName: 'Sage',
            ToolPolicy: 'read-only',
            UntrustedExternalSender: true,
            DelegateToTarget: async (req) => {
                receivedRequests.push(req);
                return { Success: true, Output: 'Read-only lookup complete.' };
            },
        });

        expect(broker.EffectiveToolPolicy).toBe('read-only');
        expect(broker.IsReadOnlyMode).toBe(true);

        const result = await broker.ExecuteToolCall({
            CallID: 'call-1',
            ToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
            Arguments: { request: 'Look up Acme Corp renewal date' },
        });

        expect(result.Success).toBe(true);
        expect(receivedRequests).toHaveLength(1);
        expect(receivedRequests[0].ToolPolicy).toBe('read-only');
        expect(receivedRequests[0].UntrustedExternalSender).toBe(true);
    });
});

describe('BuildSessionChannelPolicy host narrowing', () => {
    it('intersects HostNarrowing.Only and HostNarrowing.Exclude without ever lifting registry or config vetoes', () => {
        const outcome = BuildSessionChannelPolicy({
            Candidates: [
                {
                    Key: 'cards',
                    DefaultAvailability: 'all-sessions',
                    DisplayPolicy: 'open-on-start',
                    MaxExposure: 'state',
                    ToolNamePrefix: 'Cards_',
                    Tools: [{ Name: 'Cards_Push', Description: 'Push card', InputSchema: {} }],
                },
                {
                    Key: 'whiteboard',
                    DefaultAvailability: 'all-sessions',
                    DisplayPolicy: 'open-on-start',
                    MaxExposure: 'pixels',
                    ToolNamePrefix: 'Whiteboard_',
                    Tools: [{ Name: 'Whiteboard_Draw', Description: 'Draw', InputSchema: {} }],
                },
                {
                    Key: 'avatar',
                    DefaultAvailability: 'all-sessions',
                    DisplayPolicy: 'open-on-start',
                    MaxExposure: 'pixels',
                    ToolNamePrefix: 'Avatar_',
                    Tools: [],
                },
            ],
            Registry: [
                { Name: 'cards', IsActive: true },
                { Name: 'whiteboard', IsActive: true },
                { Name: 'avatar', IsActive: false },
            ],
            ChannelsConfig: null,
            HostNarrowing: { Only: ['cards', 'avatar'] },
            ClientTools: [
                { Name: 'Cards_Push', Description: 'Push card', InputSchema: {} },
                { Name: 'Whiteboard_Draw', Description: 'Draw', InputSchema: {} },
            ],
        });

        expect(outcome.Policy.Channels.map((c) => c.Key)).toEqual(['cards']);
        expect(outcome.ClientTools.map((t) => t.Name)).toEqual(['Cards_Push']);
    });
});
