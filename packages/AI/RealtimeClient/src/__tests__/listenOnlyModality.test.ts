import { describe, it, expect, vi } from 'vitest';
import type { LiveServerMessage } from '@google/genai';
import {
    collect,
    FakeMediaStream,
    FakeTrack,
    GeminiTestClient,
    makeGeminiConfig,
    makeOpenAIConfig,
    OpenAIConnectTestClient,
} from './helpers/realtime-fakes';

describe('RealtimeClient listen-only modality enforcement', () => {
    it('OpenAIRealtimeClient skips audio sink creation, handles text-only frames (GA & beta), never enters speaking, and sends conversation.item.delete', async () => {
        const client = new OpenAIConnectTestClient();
        const sinkSpy = vi.spyOn(client as unknown as { createAudioSink: () => unknown }, 'createAudioSink');
        const emissions = collect(client);

        const config = {
            ...makeOpenAIConfig({ instructions: 'be helpful' }),
            OutputMode: 'listen-only' as const,
        };
        await client.Connect(config, new FakeMediaStream([new FakeTrack()]));
        client.Pc.Channel.Open();

        expect(client.OutputMode).toBe('listen-only');
        expect(client.IsListenOnly).toBe(true);
        expect(sinkSpy).not.toHaveBeenCalled();
        expect(client.IsAudioPlaying).toBe(false);

        // Emit GA output_text frames and beta text frames over data channel
        client.Pc.Channel.EmitServer({ type: 'response.created' });
        client.Pc.Channel.EmitServer({ type: 'response.output_text.delta', delta: 'Card ' });
        client.Pc.Channel.EmitServer({ type: 'response.output_text.done', text: 'Card prepared.' });
        client.Pc.Channel.EmitServer({ type: 'response.done' });

        client.Pc.Channel.EmitServer({ type: 'response.created' });
        client.Pc.Channel.EmitServer({ type: 'response.text.delta', delta: 'Beta ' });
        client.Pc.Channel.EmitServer({ type: 'response.text.done', text: 'Beta text.' });
        client.Pc.Channel.EmitServer({ type: 'response.done' });

        expect(emissions.states).not.toContain('speaking');
        expect(client.IsAudioPlaying).toBe(false);
        expect(emissions.transcripts).toEqual([
            expect.objectContaining({ Role: 'Assistant', Text: 'Card ', IsFinal: false }),
            expect.objectContaining({ Role: 'Assistant', Text: 'Card prepared.', IsFinal: true }),
            expect.objectContaining({ Role: 'Assistant', Text: 'Beta ', IsFinal: false }),
            expect.objectContaining({ Role: 'Assistant', Text: 'Beta text.', IsFinal: true }),
        ]);

        // Wire pruning via DeleteConversationItem
        expect(client.DeleteConversationItem('item_old_1')).toBe(true);
        expect(client.Pc.Channel.SentEvents()).toContainEqual({
            type: 'conversation.item.delete',
            item_id: 'item_old_1',
        });

        await client.Disconnect();
    });

    it('GeminiRealtimeClient skips GeminiPcmPlayback, discards audio chunks, suppresses speaking, and surfaces text parts in listen-only mode', async () => {
        const client = new GeminiTestClient();
        const playbackSpy = vi.spyOn(client as unknown as { createPlayback: () => unknown }, 'createPlayback');
        const emissions = collect(client);

        const config = {
            ...makeGeminiConfig(),
            OutputMode: 'listen-only' as const,
        };
        await client.Connect(config, new FakeMediaStream([new FakeTrack()]));

        expect(client.OutputMode).toBe('listen-only');
        expect(client.IsListenOnly).toBe(true);
        expect(playbackSpy).not.toHaveBeenCalled();
        expect(client.IsAudioPlaying).toBe(false);

        // Even when native-audio Gemini returns inline PCM audio, it is discarded silently
        client.Emit({
            serverContent: {
                modelTurn: {
                    parts: [
                        { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } },
                        { text: 'Silent analysis note.' },
                    ],
                },
            },
        } as LiveServerMessage);
        client.Emit({ serverContent: { turnComplete: true } } as LiveServerMessage);

        expect(emissions.states).not.toContain('speaking');
        expect(client.IsAudioPlaying).toBe(false);
        expect(client.Playback.Enqueued).toHaveLength(0);
        expect(emissions.transcripts.some((t) => t.Role === 'Assistant' && t.Text.includes('Silent analysis note.'))).toBe(true);

        await client.Disconnect();
    });

    it('GeminiRealtimeClient skips local mic capture when external audio feed is active and forwards PCM frames via SendExternalAudioPcm', async () => {
        const client = new GeminiTestClient();
        const micSpy = vi.spyOn(client as unknown as { createMicCapture: () => unknown }, 'createMicCapture');
        client.SetExternalAudioFeedActive(true);

        const config = {
            ...makeGeminiConfig(),
            OutputMode: 'listen-only' as const,
        };
        await client.Connect(config, new FakeMediaStream([]));

        expect(micSpy).not.toHaveBeenCalled();

        const pcm = new Int16Array([100, -100, 200, -200]);
        client.SendExternalAudioPcm(pcm, 16000);
        expect(client.Fake.RealtimeInputs.length).toBeGreaterThanOrEqual(1);

        await client.Disconnect();
    });
});
