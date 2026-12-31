/**
 * Extended OpenAI driver coverage: out-of-order / duplicate / malformed inbound frames,
 * response-state-machine edges, narration flag lifecycle, queueing under concurrency,
 * Connect failure paths, Disconnect idempotency, and the PRODUCTION seam implementations
 * (postSdpOffer via a stubbed fetch, createAudioSink via a stubbed document,
 * createPeerConnection via a stubbed RTCPeerConnection, attachRemoteAudio's ontrack).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OpenAIRealtimeClient } from '../drivers/openAIRealtimeClient';
import {
    collect,
    FakeDataChannel,
    FakeMediaStream,
    FakeTrack,
    makeOpenAIConfig,
    OpenAIChannelTestClient,
    OpenAIConnectTestClient,
} from './helpers/realtime-fakes';

describe('OpenAIRealtimeClient (extended)', () => {
    let channel: FakeDataChannel;
    let client: OpenAIChannelTestClient;

    beforeEach(() => {
        channel = new FakeDataChannel();
        client = new OpenAIChannelTestClient();
    });

    /** Init + open the channel and clear the session.update frame for clean send assertions. */
    function openChannel(): void {
        client.InitChannel(channel);
        channel.Open();
        channel.Sent = [];
    }

    // ── Out-of-order / duplicate / malformed inbound frames ───────────────────

    describe('inbound robustness (out-of-order, duplicate, malformed frames)', () => {
        beforeEach(openChannel);

        it('should tolerate response.done without a preceding response.created', () => {
            const { errors } = collect(client);
            expect(() => channel.EmitServer({ type: 'response.done' })).not.toThrow();
            expect(client.IsBusy).toBe(false);
            expect(errors).toEqual([]);
        });

        it('should flush a queued tool-result trigger exactly once across duplicate response.done frames', () => {
            client.RequestSpokenUpdate('narrating');
            channel.EmitServer({ type: 'response.created' });
            channel.Sent = [];

            client.SendToolResult('call_dup', '{"ok":true}');
            // only the function_call_output item so far
            expect(channel.SentEvents().map((e) => e.type)).toEqual(['conversation.item.create']);

            channel.EmitServer({ type: 'response.done' });
            channel.EmitServer({ type: 'response.done' }); // duplicate / out-of-order
            channel.EmitServer({ type: 'response.done' });

            const triggers = channel.SentEvents().filter((e) => e.type === 'response.create');
            expect(triggers).toHaveLength(1);
        });

        it('should tolerate output_audio_buffer.stopped without a preceding started', () => {
            const { states } = collect(client);
            expect(() => channel.EmitServer({ type: 'output_audio_buffer.stopped' })).not.toThrow();
            expect(client.IsAudioPlaying).toBe(false);
            // not in 'speaking', so no state emission
            expect(states).toEqual([]);
        });

        it('should keep IsAudioPlaying coherent across duplicate started/stopped frames', () => {
            channel.EmitServer({ type: 'output_audio_buffer.started' });
            channel.EmitServer({ type: 'output_audio_buffer.started' });
            expect(client.IsAudioPlaying).toBe(true);
            channel.EmitServer({ type: 'output_audio_buffer.stopped' });
            channel.EmitServer({ type: 'output_audio_buffer.stopped' });
            expect(client.IsAudioPlaying).toBe(false);
        });

        it('should ignore unknown event types without emitting anything', () => {
            const collected = collect(client);
            channel.EmitServer({ type: 'session.created' });
            channel.EmitServer({ type: 'rate_limits.updated' });
            channel.EmitServer({ type: 'response.output_item.added' });
            expect(collected.transcripts).toEqual([]);
            expect(collected.toolCalls).toEqual([]);
            expect(collected.states).toEqual([]);
            expect(collected.errors).toEqual([]);
        });

        it('should ignore valid-JSON scalar frames (null, number, string, boolean, array)', () => {
            const collected = collect(client);
            // BUG FIX REGRESSION: a bare "null" frame used to throw
            // "Cannot read properties of null (reading 'type')" inside onmessage.
            expect(() => {
                channel.EmitRaw('null');
                channel.EmitRaw('42');
                channel.EmitRaw('"hello"');
                channel.EmitRaw('true');
            }).not.toThrow();
            // an array parses to an object without a known type → default no-op
            expect(() => channel.EmitRaw('[1,2,3]')).not.toThrow();
            expect(collected.transcripts).toEqual([]);
            expect(collected.errors).toEqual([]);
            expect(client.IsBusy).toBe(false);
        });

        it('should tolerate a response.done carrying cancelled/failed status payloads', () => {
            channel.EmitServer({ type: 'response.created' });
            expect(client.IsBusy).toBe(true);
            channel.EmitServer({ type: 'response.done', response: { status: 'cancelled' } });
            expect(client.IsBusy).toBe(false);

            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.done', response: { status: 'failed' } });
            expect(client.IsBusy).toBe(false);
        });

        it('should flush a queued tool result even when the blocking response ends cancelled', () => {
            client.RequestSpokenUpdate('narrating');
            channel.EmitServer({ type: 'response.created' });
            channel.Sent = [];
            client.SendToolResult('call_c', '{"ok":true}');

            channel.EmitServer({ type: 'response.done', response: { status: 'cancelled' } });
            const triggers = channel.SentEvents().filter((e) => e.type === 'response.create');
            expect(triggers).toHaveLength(1);
            expect(client.IsBusy).toBe(true);
        });
    });

    // ── Narration flag lifecycle ───────────────────────────────────────────────

    describe('narration flag lifecycle', () => {
        beforeEach(openChannel);

        it('should tag user transcripts arriving mid-narration as normal', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('progress');
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'wait' });
            expect(transcripts).toEqual([{ Role: 'User', Text: 'wait', IsFinal: true, Kind: 'normal' }]);
        });

        it('should tag narration transcripts via the beta event names too', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('progress');
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.audio_transcript.delta', delta: 'On it' });
            channel.EmitServer({ type: 'response.audio_transcript.done', transcript: 'On it' });
            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: 'On it', IsFinal: false, Kind: 'narration' },
                { Role: 'Assistant', Text: 'On it', IsFinal: true, Kind: 'narration' },
            ]);
        });

        it('should reset the response kind on response.done even when no transcript-done frame arrived', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('progress');
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.delta', delta: 'half-spoken' });
            channel.EmitServer({ type: 'response.done' }); // no transcript-done — e.g. cancelled mid-utterance

            // the next, ordinary turn must NOT inherit the narration kind
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.delta', delta: 'normal turn' });
            const last = transcripts[transcripts.length - 1];
            expect(last.Kind).toBe('normal');
        });

        it('should keep IsBusy true on barge-in mid-narration until response.done arrives', () => {
            const { states } = collect(client);
            client.RequestSpokenUpdate('progress');
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.delta', delta: 'speaking' });
            channel.EmitServer({ type: 'input_audio_buffer.speech_started' }); // barge-in
            expect(states[states.length - 1]).toBe('listening');
            expect(client.IsBusy).toBe(true); // provider cancels via its own response.done

            channel.EmitServer({ type: 'response.done' });
            expect(client.IsBusy).toBe(false);
        });

        it('should leave the pending narration flag intact for the NEXT response.created only', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('only this turn');
            channel.EmitServer({ type: 'response.created' }); // consumes the flag
            channel.EmitServer({ type: 'response.done' });
            channel.EmitServer({ type: 'response.created' }); // flag already consumed
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'plain reply' });
            expect(transcripts).toEqual([{ Role: 'Assistant', Text: 'plain reply', IsFinal: true, Kind: 'normal' }]);
        });

        it('preserves FIFO narration/normal kinds when SendText cancels an unconfirmed narration create', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('narration update'); // s0: unconfirmed local narration
            client.SendText('user typed turn'); // cancels s0, queues s1: local normal

            // s0 response.created arrives first and must be tagged narration
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Working on it.' });
            channel.EmitServer({ type: 'response.done' });

            // s1 response.created arrives second and must be tagged normal
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Here is your answer.' });
            channel.EmitServer({ type: 'response.done' });

            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: 'Working on it.', IsFinal: true, Kind: 'narration' },
                { Role: 'Assistant', Text: 'Here is your answer.', IsFinal: true, Kind: 'normal' },
            ]);
        });

        it('preserves FIFO normal/narration kinds when RequestSpokenUpdate follows CancelActiveResponse on an unconfirmed normal create', () => {
            const { transcripts } = collect(client);
            client.SendText('user typed turn'); // s0: unconfirmed local normal
            client.CancelActiveResponse();
            client.RequestSpokenUpdate('narration update'); // s1: unconfirmed local narration

            // s0 response.created arrives first and must stay normal
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Normal answer.' });
            channel.EmitServer({ type: 'response.done' });

            // s1 response.created arrives second and must be narration
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Progress note.' });
            channel.EmitServer({ type: 'response.done' });

            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: 'Normal answer.', IsFinal: true, Kind: 'normal' },
                { Role: 'Assistant', Text: 'Progress note.', IsFinal: true, Kind: 'narration' },
            ]);
        });

        it('keeps trailing transcript of a confirmed narration tagged narration after SendText cancels it', () => {
            const { transcripts } = collect(client);
            client.RequestSpokenUpdate('narration update');
            channel.EmitServer({ type: 'response.created' }); // narration confirmed active
            client.SendText('interrupt with typed turn'); // cancels draining narration + sends normal create

            // Trailing transcript of the cancelled narration arrives before its response.done
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Almost done…' });
            channel.EmitServer({ type: 'response.done', response: { status: 'cancelled' } });

            // The replacement normal response arrives
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'Typed reply.' });
            channel.EmitServer({ type: 'response.done' });

            expect(transcripts).toEqual([
                { Role: 'Assistant', Text: 'Almost done…', IsFinal: true, Kind: 'narration' },
                { Role: 'Assistant', Text: 'Typed reply.', IsFinal: true, Kind: 'normal' },
            ]);
        });

        it('does not clear busy lock or pending local create on response_cancel_not_active or item-delete errors', () => {
            const { states } = collect(client);
            channel.EmitServer({ type: 'response.created' }); // s0: VAD response active
            client.SendText('follow up'); // sends response.cancel + response.create (s1)
            states.length = 0;

            // s0 finishes on the wire before response.cancel reaches the server
            channel.EmitServer({ type: 'response.done' });
            expect(client.IsBusy).toBe(true);

            // Server reports response_cancel_not_active for the raced cancel, plus an unrelated item-delete error
            channel.EmitServer({
                type: 'error',
                error: { code: 'response_cancel_not_active', message: 'Cancellation failed: no active response found' },
            });
            channel.EmitServer({
                type: 'error',
                error: { code: 'item_delete_invalid_item_id', message: 'Item not found' },
            });

            // s1 is still pending on the server: busy lock must remain held and state must not flip to listening
            expect(client.IsBusy).toBe(true);
            expect(states).not.toContain('listening');

            // s1 completes normally
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.done' });
            expect(client.IsBusy).toBe(false);
            expect(states.at(-1)).toBe('listening');
        });
    });

    // ── Send queueing under concurrency ────────────────────────────────────────

    describe('send queueing under concurrency', () => {
        beforeEach(openChannel);

        it('should coalesce queued result triggers into ONE response.create — a typed barge-in consumes the queued debt', () => {
            client.RequestSpokenUpdate('narrating');
            channel.EmitServer({ type: 'response.created' });
            channel.Sent = [];

            client.SendToolResult('call_a', '{"a":1}');
            client.SendToolResult('call_b', '{"b":2}');
            client.SendText('and a typed message'); // implies barge-in: cancel + immediate trigger

            // both tool-result items queue their trigger; the typed text cancels the narration
            // and fires ONE response.create that voices everything already in the conversation
            expect(channel.SentEvents().map((e) => e.type)).toEqual([
                'conversation.item.create',
                'conversation.item.create',
                'response.cancel',
                'conversation.item.create',
                'response.create',
            ]);

            // the cancelled narration's trailing done must NOT fire a second trigger
            channel.EmitServer({ type: 'response.done', response: { status: 'cancelled' } });
            const triggers = channel.SentEvents().filter((e) => e.type === 'response.create');
            expect(triggers).toHaveLength(1);
        });

        it('should deliver each tool-result payload exactly once (never resent on later turns)', () => {
            client.SendToolResult('call_x', '{"x":true}');
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.done' });
            channel.EmitServer({ type: 'response.created' });
            channel.EmitServer({ type: 'response.done' });

            const outputs = channel
                .SentEvents()
                .filter((e) => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output');
            expect(outputs).toHaveLength(1);
            expect(outputs[0].item?.call_id).toBe('call_x');
        });
    });

    // ── No-channel / not-open guards ───────────────────────────────────────────

    describe('guards when the data channel is absent or not open', () => {
        it('should no-op SendText with no channel adopted', () => {
            expect(() => client.SendText('void')).not.toThrow();
            expect(client.IsBusy).toBe(false);
        });

        it('should no-op SendContextNote with no channel adopted', () => {
            expect(() => client.SendContextNote('void')).not.toThrow();
        });

        it('should no-op RequestSpokenUpdate with no channel adopted (and stay idle)', () => {
            expect(() => client.RequestSpokenUpdate('void')).not.toThrow();
            expect(client.IsBusy).toBe(false);
        });

        it('should no-op SendToolResult with no channel adopted (and stay idle)', () => {
            expect(() => client.SendToolResult('c1', '{}')).not.toThrow();
            expect(client.IsBusy).toBe(false);
        });

        it('should drop a SendContextNote on a channel that is not yet open', () => {
            client.InitChannel(channel); // adopted but readyState 'connecting'
            client.SendContextNote('too early');
            expect(channel.Sent).toHaveLength(0);
        });

        it('RequestSpokenUpdate on a non-open channel neither sends NOR flags busy (guard improved by the shared protocol brain)', () => {
            // Known quirk: RequestSpokenUpdate only guards on channel presence, not readyState.
            // The response.create is silently dropped by sendEvent, but responseActive flips
            // true with no response.done ever coming to clear it. Hosts gate narration on
            // session state, so this window (adopted-but-not-open) is not hit in practice.
            client.InitChannel(channel);
            client.RequestSpokenUpdate('too early');
            expect(channel.Sent).toHaveLength(0);
            expect(client.IsBusy).toBe(false);
        });

        it('should no-op SetMuted before any Connect (no mic stream)', () => {
            expect(() => client.SetMuted(true)).not.toThrow();
        });
    });

    // ── Error frames ───────────────────────────────────────────────────────────

    describe('error frame edge shapes', () => {
        beforeEach(openChannel);

        it('should fall back to a generic message for an error frame without an error body', () => {
            const { errors } = collect(client);
            channel.EmitServer({ type: 'error' });
            expect(errors).toEqual([{ Message: 'Unknown provider error', Code: undefined, Fatal: false }]);
        });

        it('should neither end the call nor emit closed when a live channel errors and then closes', () => {
            const reconnect = vi.spyOn(client, 'TriggerReconnect').mockResolvedValue(true);
            const { states, errors } = collect(client);
            channel.onerror?.(new Event('error'));
            channel.onclose?.(new Event('close'));
            // Both go to the connection-lost reconnect (it coalesces repeat triggers); nothing ends the call.
            expect(reconnect).toHaveBeenCalledWith('connection-lost');
            expect(errors).toEqual([]);
            expect(states.filter((s) => s === 'closed' || s === 'error')).toEqual([]);
        });
    });

    // ── Connect failure paths + Disconnect lifecycle ───────────────────────────

    describe('Connect failure paths', () => {
        it('should reject Connect when the SDP POST fails and stay in connecting', async () => {
            const connectClient = new OpenAIConnectTestClient();
            connectClient.PostError = new Error('OpenAI WebRTC handshake failed (401): bad token');
            const { states } = collect(connectClient);

            await expect(connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]))).rejects.toThrow(
                /handshake failed/
            );
            expect(states).toEqual(['connecting']);
            expect(connectClient.IsBusy).toBe(false);
        });

        it('should still tear down cleanly after a failed Connect', async () => {
            const connectClient = new OpenAIConnectTestClient();
            connectClient.PostError = new Error('boom');
            const track = new FakeTrack();
            await expect(connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([track]))).rejects.toThrow();

            const { states } = collect(connectClient);
            await connectClient.Disconnect();
            expect(track.Stopped).toBe(true);
            expect(connectClient.Pc.Closed).toBe(true);
            expect(states[states.length - 1]).toBe('closed');
        });

        it('should reject Connect when createOffer fails', async () => {
            const connectClient = new OpenAIConnectTestClient();
            connectClient.Pc.OfferError = new Error('no offer for you');
            await expect(connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]))).rejects.toThrow(
                'no offer for you'
            );
        });

        it('should post an empty offer SDP when createOffer returns no sdp field', async () => {
            const connectClient = new OpenAIConnectTestClient();
            connectClient.Pc.Offer = { type: 'offer' }; // no sdp
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            expect(connectClient.PostedOffers).toEqual([{ sdp: '', token: 'ek_test_123' }]);
        });
    });

    describe('Disconnect lifecycle', () => {
        it('should be idempotent — a second Disconnect must not throw and ends closed', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            connectClient.Pc.Channel.Open();

            await connectClient.Disconnect();
            const { states } = collect(connectClient);
            await expect(connectClient.Disconnect()).resolves.toBeUndefined();
            expect(states[states.length - 1]).toBe('closed');
            expect(connectClient.IsBusy).toBe(false);
        });

        it('should NOT emit closed when disconnecting after a fatal transport error', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            const { states } = collect(connectClient);

            // Before the channel opens the call is not live, so a transport error is fatal (a live one reconnects).
            connectClient.Pc.Channel.onerror?.(new Event('error'));
            expect(states[states.length - 1]).toBe('error');

            await connectClient.Disconnect();
            expect(states.filter((s) => s === 'closed')).toEqual([]);
        });

        it('should reset the full response state machine mid-call (busy, narration, queued result)', async () => {
            openChannel();
            client.RequestSpokenUpdate('narrating'); // busy + pending narration kind
            channel.EmitServer({ type: 'response.created' });
            client.SendToolResult('call_q', '{"ok":true}'); // queued result trigger
            channel.EmitServer({ type: 'output_audio_buffer.started' });
            expect(client.IsBusy).toBe(true);
            expect(client.IsAudioPlaying).toBe(true);

            await client.Disconnect();
            expect(client.IsBusy).toBe(false);
            expect(client.IsAudioPlaying).toBe(false);

            // a fresh channel sees no leakage: the next response is tagged normal and no
            // stale queued response.create fires on response.done
            const freshChannel = new FakeDataChannel();
            const { transcripts } = collect(client);
            client.InitChannel(freshChannel);
            freshChannel.Open();
            freshChannel.Sent = [];
            freshChannel.EmitServer({ type: 'response.created' });
            freshChannel.EmitServer({ type: 'response.output_audio_transcript.done', transcript: 'fresh' });
            freshChannel.EmitServer({ type: 'response.done' });
            expect(transcripts).toEqual([{ Role: 'Assistant', Text: 'fresh', IsFinal: true, Kind: 'normal' }]);
            expect(freshChannel.SentEvents().filter((e) => e.type === 'response.create')).toHaveLength(0);
        });

        it('should not send a session.update when the session config is null', () => {
            client.InitChannel(channel, null);
            channel.Open();
            expect(channel.Sent).toHaveLength(0);
        });
    });

    // ── Remote audio routing (ontrack) ─────────────────────────────────────────

    describe('remote audio routing', () => {
        it('should route the provider audio stream into the sink on ontrack', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));

            const remoteStream = new FakeMediaStream([new FakeTrack()]);
            const trackEvent = Object.assign(new Event('track'), {
                streams: [remoteStream] as ReadonlyArray<MediaStream>,
            }) as RTCTrackEvent;
            connectClient.Pc.ontrack?.(trackEvent);
            expect(connectClient.Sink.srcObject).toBe(remoteStream);
        });

        it('should ignore a track event with no stream', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));

            const trackEvent = Object.assign(new Event('track'), {
                streams: [] as ReadonlyArray<MediaStream>,
            }) as RTCTrackEvent;
            connectClient.Pc.ontrack?.(trackEvent);
            expect(connectClient.Sink.srcObject).toBeNull();
        });

        it('should be safe to receive a track event after Disconnect removed the sink', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            const ontrack = connectClient.Pc.ontrack;
            await connectClient.Disconnect();

            const trackEvent = Object.assign(new Event('track'), {
                streams: [new FakeMediaStream([])] as ReadonlyArray<MediaStream>,
            }) as RTCTrackEvent;
            expect(() => ontrack?.(trackEvent)).not.toThrow();
        });
    });

    // ── OnRemoteMediaStream (recording regression fix) ─────────────────────────

    describe('OnRemoteMediaStream', () => {
        /** Fires the peer connection's `ontrack` with `stream`, mirroring a landed remote track. */
        function fireTrack(connectClient: OpenAIConnectTestClient, stream: MediaStream): void {
            const trackEvent = Object.assign(new Event('track'), {
                streams: [stream] as ReadonlyArray<MediaStream>,
            }) as RTCTrackEvent;
            connectClient.Pc.ontrack?.(trackEvent);
        }

        it('invokes the handler IMMEDIATELY when the remote stream has already landed', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            const remoteStream = new FakeMediaStream([new FakeTrack()]);
            fireTrack(connectClient, remoteStream); // track lands BEFORE the host registers

            const received: MediaStream[] = [];
            connectClient.OnRemoteMediaStream((s) => received.push(s));
            // Registered after the track — must fire synchronously with the already-captured stream.
            expect(received).toEqual([remoteStream]);
        });

        it('does NOT fire on registration when no remote stream has landed yet, then fires on the later ontrack', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));

            const received: MediaStream[] = [];
            connectClient.OnRemoteMediaStream((s) => received.push(s));
            expect(received).toEqual([]); // nothing landed yet — deferred

            const remoteStream = new FakeMediaStream([new FakeTrack()]);
            fireTrack(connectClient, remoteStream);
            expect(received).toEqual([remoteStream]); // delivered when the track arrives
        });

        it('fans a freshly-landed stream out to MULTIPLE registered handlers', async () => {
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));

            const a: MediaStream[] = [];
            const b: MediaStream[] = [];
            connectClient.OnRemoteMediaStream((s) => a.push(s));
            connectClient.OnRemoteMediaStream((s) => b.push(s));

            const remoteStream = new FakeMediaStream([new FakeTrack()]);
            fireTrack(connectClient, remoteStream);
            expect(a).toEqual([remoteStream]);
            expect(b).toEqual([remoteStream]);
        });

        it('isolates a throwing handler so siblings still fire (and never disturbs the call)', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));

            const sibling: MediaStream[] = [];
            connectClient.OnRemoteMediaStream(() => {
                throw new Error('host handler blew up');
            });
            connectClient.OnRemoteMediaStream((s) => sibling.push(s));

            const remoteStream = new FakeMediaStream([new FakeTrack()]);
            expect(() => fireTrack(connectClient, remoteStream)).not.toThrow();
            expect(sibling).toEqual([remoteStream]); // sibling unaffected by the thrower
            expect(warn).toHaveBeenCalled();
            warn.mockRestore();
        });

        it('isolates a handler that throws on IMMEDIATE (already-landed) invocation', async () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            const connectClient = new OpenAIConnectTestClient();
            await connectClient.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
            fireTrack(connectClient, new FakeMediaStream([new FakeTrack()]));

            expect(() =>
                connectClient.OnRemoteMediaStream(() => {
                    throw new Error('boom on immediate');
                }),
            ).not.toThrow();
            expect(warn).toHaveBeenCalled();
            warn.mockRestore();
        });
    });

    // ── Production seam implementations ────────────────────────────────────────

    describe('production seams (stubbed globals)', () => {
        /** Exposes the protected production seams for direct testing. */
        class SeamExposedClient extends OpenAIRealtimeClient {
            public PostOffer(sdp: string, token: string): Promise<string> {
                return this.postSdpOffer(sdp, token);
            }
            public CreateSink(): ReturnType<OpenAIRealtimeClient['createAudioSink']> {
                return this.createAudioSink();
            }
            public CreatePc(): ReturnType<OpenAIRealtimeClient['createPeerConnection']> {
                return this.createPeerConnection();
            }
        }

        afterEach(() => {
            vi.unstubAllGlobals();
        });

        it('postSdpOffer should POST raw SDP with bearer auth and return the answer SDP', async () => {
            const calls: Array<{ url: string; init: RequestInit }> = [];
            vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
                calls.push({ url, init });
                return { ok: true, status: 200, text: async () => 'ANSWER_SDP' };
            });

            const seamClient = new SeamExposedClient();
            const answer = await seamClient.PostOffer('OFFER_SDP', 'ek_secret');

            expect(answer).toBe('ANSWER_SDP');
            expect(calls).toHaveLength(1);
            // GA flow: no query params, no OpenAI-Beta header
            expect(calls[0].url).toBe('https://api.openai.com/v1/realtime/calls');
            expect(calls[0].init.method).toBe('POST');
            expect(calls[0].init.body).toBe('OFFER_SDP');
            expect(calls[0].init.headers).toEqual({
                Authorization: 'Bearer ek_secret',
                'Content-Type': 'application/sdp',
            });
        });

        it('postSdpOffer should throw with status + detail when the POST fails', async () => {
            vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, text: async () => 'invalid token' }));
            const seamClient = new SeamExposedClient();
            await expect(seamClient.PostOffer('OFFER', 'bad')).rejects.toThrow(
                'OpenAI WebRTC handshake failed (401): invalid token'
            );
        });

        it('postSdpOffer should tolerate an unreadable error body', async () => {
            vi.stubGlobal('fetch', async () => ({
                ok: false,
                status: 500,
                text: async () => {
                    throw new Error('body stream broken');
                },
            }));
            const seamClient = new SeamExposedClient();
            await expect(seamClient.PostOffer('OFFER', 'tok')).rejects.toThrow('OpenAI WebRTC handshake failed (500): ');
        });

        it('createAudioSink should append a hidden autoplaying <audio> element', () => {
            interface FakeAudioEl {
                autoplay: boolean;
                style: { display: string };
                srcObject: MediaProvider | null;
                remove(): void;
            }
            const created: FakeAudioEl[] = [];
            const appended: FakeAudioEl[] = [];
            vi.stubGlobal('document', {
                createElement: (tag: string): FakeAudioEl => {
                    expect(tag).toBe('audio');
                    const el: FakeAudioEl = { autoplay: false, style: { display: '' }, srcObject: null, remove: () => {} };
                    created.push(el);
                    return el;
                },
                body: { appendChild: (el: FakeAudioEl) => appended.push(el) },
            });

            const seamClient = new SeamExposedClient();
            const sink = seamClient.CreateSink();
            expect(created).toHaveLength(1);
            expect(appended[0]).toBe(created[0]);
            expect(created[0].autoplay).toBe(true);
            expect(created[0].style.display).toBe('none');
            expect(sink.srcObject).toBeNull();
        });

        it('createPeerConnection should construct a real RTCPeerConnection', () => {
            class FakeRTCPeerConnection {}
            vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection);
            const seamClient = new SeamExposedClient();
            expect(seamClient.CreatePc()).toBeInstanceOf(FakeRTCPeerConnection);
        });
    });
});

describe('QA hardening: B4 remote-stream handler lifecycle', () => {
    function fireTrack(client: OpenAIConnectTestClient): FakeMediaStream {
        const remoteStream = new FakeMediaStream([new FakeTrack()]);
        const trackEvent = Object.assign(new Event('track'), {
            streams: [remoteStream] as ReadonlyArray<MediaStream>,
        }) as RTCTrackEvent;
        client.Pc.ontrack?.(trackEvent);
        return remoteStream;
    }

    it('handlers registered in session 1 do NOT fire for session 2 on a reused instance', async () => {
        const client = new OpenAIConnectTestClient();
        await client.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
        const stale = vi.fn();
        client.OnRemoteMediaStream(stale);
        await client.Disconnect();
        // Session 2 on the SAME instance:
        await client.Connect(makeOpenAIConfig(), new FakeMediaStream([new FakeTrack()]));
        fireTrack(client); // remote track lands for session 2
        expect(stale).not.toHaveBeenCalled();
        // A fresh handler registered in session 2 works (stream already landed → immediate invoke):
        const fresh = vi.fn();
        client.OnRemoteMediaStream(fresh);
        expect(fresh).toHaveBeenCalledTimes(1);
    });
});
