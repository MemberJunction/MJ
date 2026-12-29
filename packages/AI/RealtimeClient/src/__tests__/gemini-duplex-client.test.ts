import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientRealtimeSessionConfig } from '@memberjunction/ai';
import { GeminiDuplexEventProcessor } from '@memberjunction/ai-gemini-live-protocol';
import { MJGlobal } from '@memberjunction/global';
import { GeminiDuplexClient } from '../drivers/geminiDuplexClient';
import { BaseRealtimeClient } from '../generic/baseRealtimeClient';
import { collect, FakeAudioSink, FakeDataChannel, FakeMediaStream, FakePeerConnection, FakeTrack } from './helpers/realtime-fakes';

const config: ClientRealtimeSessionConfig = {
    Provider: 'gemini-duplex', Model: 'gemini-live-duplex-1',
    SessionConfig: { interactionId: 'interaction-1' }, EphemeralToken: 'auth_tokens/scoped',
    ExpiresAt: '2099-01-01T00:00:00Z',
};

class DuplexTestPeer extends FakePeerConnection {
    public ondatachannel: ((event: RTCDataChannelEvent) => void) | null = null;
    public sctp: { maxMessageSize: number } | null = null;
}

class Client extends GeminiDuplexClient {
    public readonly Peers: DuplexTestPeer[] = [];
    public readonly Sink = new FakeAudioSink();

    protected override CreatePeer(): FakePeerConnection {
        const peer = new DuplexTestPeer();
        this.Peers.push(peer);
        return peer;
    }

    protected override CreateAudioSink(): FakeAudioSink {
        return this.Sink;
    }
}

function start() {
    const client = new Client();
    const mic = new FakeTrack();
    const events = collect(client);
    const connecting = client.Connect(config, new FakeMediaStream([mic]));
    const peer = client.Peers[0];
    return { client, mic, events, connecting, peer, channel: peer.Channel };
}

async function connect() {
    const call = start();
    await vi.waitFor(() => expect(call.peer.RemoteDescription).toBeTruthy(), { interval: 1 });
    call.channel.Open();
    call.channel.EmitServer({ event_type: 'interaction.connected' });
    await call.connecting;
    return call;
}

async function hangUp(client: Client) {
    const closed = client.Disconnect();
    client.Peers.at(-1)?.Channel.EmitServer({ event_type: 'interaction.completed' });
    await closed;
}

describe('Gemini Live Duplex 1 browser transport', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ answer_sdp: 'ANSWER' })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('attaches to the server-created interaction and awaits its acknowledgment before listening', async () => {
        const factory = MJGlobal.Instance.ClassFactory;
        expect(factory.CreateInstance(BaseRealtimeClient, config.Provider)).toBeInstanceOf(GeminiDuplexClient);
        const { client, peer, mic, connecting, channel, events } = start();
        await vi.waitFor(() => expect(peer.RemoteDescription).toEqual({ type: 'answer', sdp: 'ANSWER' }));
        expect(peer.ChannelLabel).toBe('events');
        expect(peer.AddedTracks).toEqual([mic]);
        const [url, request] = vi.mocked(fetch).mock.calls[0];
        expect(String(url)).toBe('https://generativelanguage.googleapis.com/v1beta/interactions/interaction-1:webrtc?auth_token=auth_tokens%2Fscoped');
        expect(request).toMatchObject({ method: 'POST', body: JSON.stringify({ offer_sdp: peer.Offer.sdp }) });
        channel.Open();
        expect(events.states).toEqual(['connecting', 'connected']);
        expect(channel.Sent).toEqual([]);
        channel.EmitServer({ event_type: 'interaction.connected' });
        await connecting;
        expect(events.states.at(-1)).toBe('listening');
        await hangUp(client);
    });

    it('receives the acknowledgment and replies to tools on the server-created events channel', async () => {
        const { client, peer, connecting, channel, events } = start();
        await vi.waitFor(() => expect(peer.RemoteDescription).toBeTruthy());
        channel.Open();
        const remote = Object.assign(new FakeDataChannel(), { label: 'events' });
        remote.Open();
        const event: Pick<RTCDataChannelEvent, 'type'> & { channel: Pick<RTCDataChannel, 'label'> } = { type: 'datachannel', channel: remote };
        peer.ondatachannel?.(event as RTCDataChannelEvent);
        remote.EmitServer({ event_type: 'interaction.connected' });
        await connecting;
        expect(events.states.at(-1)).toBe('listening');
        remote.EmitServer({ event_type: 'function_call', call_id: 'a', name: 'lookup' });
        client.SendToolResult('a', '{}');
        expect(channel.Sent).toEqual([]);
        expect(remote.SentEvents()).toMatchObject([{ event_type: 'function_result', call_id: 'a' }]);
        const closed = client.Disconnect();
        remote.EmitServer({ event_type: 'interaction.completed' });
        await closed;
        expect(remote.readyState).toBe('closed');
        expect(channel.readyState).toBe('closed');
    });

    it('keeps overlapping speech separate, yields to tools, and sends exactly one matching result', async () => {
        const { client, events, channel } = await connect();
        const usage = vi.fn();
        client.OnUsage(usage);
        channel.EmitServer({ event_type: 'output.audio.start' });
        expect(client.IsBusy).toBe(false);
        channel.EmitServer({ event_type: 'output.transcript.start', transcript_id: 'm', source: 'model' });
        channel.EmitServer({ event_type: 'output.transcript.delta', transcript_id: 'm', text: 'Checking' });
        channel.EmitServer({ event_type: 'output.transcript.start', transcript_id: 'u', source: 'user' });
        channel.EmitServer({ event_type: 'output.transcript.delta', transcript_id: 'u', text: 'Thanks' });
        channel.EmitServer({ event_type: 'output.transcript.stop', transcript_id: 'u' });
        expect(client.IsAudioPlaying).toBe(true);
        expect(events.interruptions).toEqual([]);
        channel.EmitServer({ event_type: 'function_call', name: 'lookup', call_id: 'a', arguments: { city: 'Seattle' } });
        channel.EmitServer({ event_type: 'interaction.status_update', usage: { total_audio_seconds: 7 } });
        expect(usage).toHaveBeenCalledWith(expect.objectContaining({ DurationSeconds: 7 }));
        channel.EmitServer({ event_type: 'output.transcript.stop', transcript_id: 'm' });
        expect(client.IsBusy).toBe(false);
        expect(events.states.at(-1)).toBe('speaking'); // No trailing listening event over a pending tool.
        expect(events.toolCalls).toEqual([{ CallID: 'a', ToolName: 'lookup', ArgumentsJson: '{"city":"Seattle"}' }]);
        client.SendToolResult('a', '{"sunny":true}');
        client.SendToolResult('a', '{}');
        expect(channel.SentEvents()).toEqual([
            { event_type: 'function_result', call_id: 'a', name: 'lookup', is_error: false, result: { sunny: true } },
        ]);
        expect(events.transcripts.filter(t => t.IsFinal)).toMatchObject([
            { Role: 'User', Text: 'Thanks' },
            { Role: 'Assistant', Text: 'Checking' },
        ]);
        await hangUp(client);
    });

    it('refuses discrete text and never sends context notes, manual turn markers or speech triggers', async () => {
        const { client, events, channel } = await connect();
        client.SendContextNote('new surface');
        client.RequestSpokenUpdate('progress please');
        expect(client.SupportsTextInput).toBe(false);
        expect(client.SendText('typed message')).toBe(false);
        expect(events.errors).toMatchObject([{ Fatal: false }]);
        expect(events.transcripts).toEqual([]);
        expect(channel.Sent).toEqual([]);
        await hangUp(client);
    });

    it('sends only negotiated JPEG video, capped at 1 fps and bounded by SCTP message size', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { client, channel } = await connect();
        expect(client.SupportsInboundVideo).toBe(true);
        expect(client.SendVideoFrame('AAAA')).toBe(false);
        client.AddTrack({ Modality: 'video', Direction: 'inbound', Rate: 5 });
        expect(client.InboundVideoRate).toBe(1);
        expect(client.SendVideoFrame('AAAA', 'image/png')).toBe(false);
        expect(client.SendVideoFrame('A'.repeat(65536))).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(client.SendVideoFrame('AAAA')).toBe(true);
        expect(client.SendVideoFrame('BBBB')).toBe(false);
        expect(channel.SentEvents()).toEqual([{ event_type: 'input.video.append', mime_type: 'image/jpeg', data: 'AAAA' }]);
        await hangUp(client);
    });

    it('exposes MaxInboundVideoFrameBytes from fallback or negotiated SCTP limit minus envelope and margin', async () => {
        const { client, peer } = await connect();
        const envelopeBytes = GeminiDuplexEventProcessor.AppendVideo('').length;
        expect(client.MaxInboundVideoFrameBytes).toBe(64 * 1024 - envelopeBytes - 256);

        peer.sctp = { maxMessageSize: 256 * 1024 };
        expect(client.MaxInboundVideoFrameBytes).toBe(256 * 1024 - envelopeBytes - 256);

        peer.sctp = { maxMessageSize: 100 };
        expect(client.MaxInboundVideoFrameBytes).toBe(0);
        await hangUp(client);
    });

    it('uses MinVideoFrameSpacingMs jitter headroom so slightly early frames are sent', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-10-05T12:00:00Z'));
            const { client, channel } = await connect();
            client.AddTrack({ Modality: 'video', Direction: 'inbound', Rate: 1 });

            expect(client.SendVideoFrame('FRAME1')).toBe(true);
            // 749 ms is still inside the 750 ms minimum spacing at 1 fps.
            vi.advanceTimersByTime(749);
            expect(client.SendVideoFrame('FRAME2')).toBe(false);
            // 750 ms satisfies MinVideoFrameSpacingMs(1) even though it is earlier than the 1000 ms nominal interval.
            vi.advanceTimersByTime(1);
            expect(client.SendVideoFrame('FRAME3')).toBe(true);
            expect(channel.SentEvents()).toEqual([
                { event_type: 'input.video.append', mime_type: 'image/jpeg', data: 'FRAME1' },
                { event_type: 'input.video.append', mime_type: 'image/jpeg', data: 'FRAME3' },
            ]);
            await hangUp(client);
        } finally {
            vi.useRealTimers();
        }
    });

    it('throttles oversize-frame console warnings and resets on disconnect', async () => {
        vi.useFakeTimers();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            vi.setSystemTime(new Date('2026-10-05T12:00:00Z'));
            const { client } = await connect();
            client.AddTrack({ Modality: 'video', Direction: 'inbound', Rate: 1 });
            const oversized = 'A'.repeat(65536);

            expect(client.SendVideoFrame(oversized)).toBe(false);
            expect(warn).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(5000);
            expect(client.SendVideoFrame(oversized)).toBe(false);
            expect(warn).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(5000);
            expect(client.SendVideoFrame(oversized)).toBe(false);
            expect(warn).toHaveBeenCalledTimes(2);

            await hangUp(client);

            const second = await connect();
            second.client.AddTrack({ Modality: 'video', Direction: 'inbound', Rate: 1 });
            expect(second.client.SendVideoFrame(oversized)).toBe(false);
            expect(warn).toHaveBeenCalledTimes(3);
            await hangUp(second.client);
        } finally {
            vi.useRealTimers();
        }
    });

    it('tracks microphone changes and drains terminal usage while the microphone is already stopped', async () => {
        const { client, mic, channel, peer } = await connect();
        const usage = vi.fn();
        client.OnUsage(usage);
        client.SetMuted(true);
        expect(mic.enabled).toBe(false);
        const next = new FakeTrack();
        await client.ReplaceMicrophone(new FakeMediaStream([next]));
        expect(peer.Senders[0].Track).toBe(next);
        expect(next.enabled).toBe(false);
        client.SetMuted(false);
        expect(next.enabled).toBe(true);
        const closed = client.Disconnect();
        expect(next.Stopped).toBe(true);
        expect(channel.SentEvents()).toEqual([{ event_type: 'interaction.complete' }]);
        expect(peer.Closed).toBe(false);
        channel.EmitServer({ event_type: 'interaction.completed', usage: { total_audio_seconds: 12 } });
        await closed;
        expect(usage).toHaveBeenCalledWith(expect.objectContaining({ DurationSeconds: 12 }));
        expect(peer.Closed).toBe(true);
        expect(client.GetRemoteMediaStream()).toBeNull();
    });

    it('detaches and reuses the same interaction on a drain, including an in-flight tool reply', async () => {
        const { client, channel, peer, mic, events } = await connect();
        const refresh = vi.fn();
        client.SetTokenRefreshCallback(refresh);
        channel.EmitServer({ event_type: 'function_call', call_id: 'b', name: 'search' });
        channel.EmitServer({ event_type: 'interaction.requires_reconnection' });
        await vi.waitFor(() => expect(client.Peers[1]?.RemoteDescription).toBeTruthy());
        expect(channel.SentEvents()).toEqual([{ event_type: 'interaction.disconnect' }]);
        expect(peer.Closed).toBe(true);
        expect(mic.Stopped).toBe(false);
        client.SendToolResult('b', '{"found":false}');
        const next = client.Peers[1].Channel;
        expect(next.Sent).toEqual([]);
        next.Open();
        next.EmitServer({ event_type: 'interaction.connected' });
        await vi.waitFor(() => expect(events.states.at(-1)).toBe('listening'));
        expect(next.SentEvents()).toMatchObject([{ event_type: 'function_result', call_id: 'b', name: 'search' }]);
        expect(refresh).not.toHaveBeenCalled();
        const requests = vi.mocked(fetch).mock.calls;
        expect(requests).toHaveLength(2);
        expect(String(requests[1][0])).toEqual(String(requests[0][0]));
        await hangUp(client);
    });

    it('rejects credentials intended for another transport before opening a peer', async () => {
        const client = new Client();
        const mic = new FakeMediaStream([new FakeTrack()]);
        await expect(client.Connect({ ...config, EphemeralToken: 'provider-key' }, mic)).rejects.toThrow('scoped auth token');
        expect(client.Peers).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('abandons a pending negotiation on hangup and ignores a late provider acknowledgment', async () => {
        const { client, peer, mic, channel, events, connecting } = start();
        await vi.waitFor(() => expect(peer.RemoteDescription).toBeTruthy());
        await client.Disconnect();
        channel.EmitServer({ event_type: 'interaction.connected' });
        await expect(connecting).rejects.toThrow('closed');
        expect(events.states).toEqual(['connecting', 'connected', 'closed']);
        expect(mic.Stopped).toBe(true);
        expect(peer.Closed).toBe(true);
    });

    it('publishes the remote stream, silences local playback until the cancelled utterance ends, and removes its sink', async () => {
        const { client, channel, peer } = await connect();
        const track = new FakeTrack();
        const stream = new FakeMediaStream([track]);
        const event: Pick<RTCTrackEvent, 'track' | 'streams'> = { track, streams: [stream] };
        peer.ontrack?.(event as RTCTrackEvent);
        expect(client.GetRemoteMediaStream()).toBe(stream);
        expect(client.Sink.srcObject).toBe(stream);
        channel.EmitServer({ event_type: 'output.transcript.start', source: 'model', transcript_id: '1' });
        channel.EmitServer({ event_type: 'output.transcript.delta', transcript_id: '1', text: 'Hello' });
        client.CancelActiveResponse();
        expect(client.Sink.srcObject).toBeNull();
        expect(client.IsAudioPlaying).toBe(false);
        channel.EmitServer({ event_type: 'output.transcript.stop', transcript_id: '1' });
        expect(client.Sink.srcObject).toBe(stream);
        expect(channel.Sent).toEqual([]);
        await hangUp(client);
        expect(client.Sink.Removed).toBe(true);
        expect(client.GetRemoteMediaStream()).toBeNull();
    });

    it('releases the peer and microphone on handshake failure without exposing the token', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(new Response(config.EphemeralToken, { status: 403 }));
        const { connecting, peer, mic } = start();
        await expect(connecting).rejects.toThrow('HTTP 403');
        await expect(connecting).rejects.not.toThrow(config.EphemeralToken);
        expect(peer.Closed).toBe(true);
        expect(mic.Stopped).toBe(true);
    });

    it('tears down on a fatal event and ignores stale data-channel messages', async () => {
        const { client, channel, peer, events } = await connect();
        channel.EmitServer({ event_type: 'error', error: { code: 'PERMISSION_DENIED', message: 'Token expired' } });
        channel.EmitServer({ event_type: 'function_call', call_id: 'd', name: 'ignored' });
        expect(events.errors).toEqual([{ Fatal: true, Code: 'PERMISSION_DENIED', Message: 'Token expired' }]);
        expect(events.states.at(-1)).toBe('error');
        expect(events.toolCalls).toEqual([]);
        expect(peer.Closed).toBe(true);
        await client.Disconnect();
    });
});
