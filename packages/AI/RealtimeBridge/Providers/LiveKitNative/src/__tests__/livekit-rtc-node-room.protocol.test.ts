import { describe, expect, it, vi } from 'vitest';
import type { NativeDataReceivedEvent, NativeTextStreamEvent } from '@memberjunction/ai-bridge-livekit';
import { LiveKitRtcNodeRoomClient, type RtcNodeModule, type RtcOptionsBag, type RtcRoom } from '../livekit-rtc-node-room';
import { flush, makeFakeRtc } from './fake-rtc-node';

type TextStreamCallback = NonNullable<RtcRoom['registerTextStreamHandler']> extends (topic: string, cb: infer C) => void
    ? C
    : never;

function wrapRoomWithOverrides(
    origRoomCtor: RtcNodeModule['Room'],
    configure: (room: RtcRoom) => void,
): RtcNodeModule['Room'] {
    return class ExtendedRoom implements RtcRoom {
        private readonly inner: RtcRoom;
        public get name() { return this.inner.name; }
        public get localParticipant() { return this.inner.localParticipant; }
        public get remoteParticipants() { return this.inner.remoteParticipants; }
        public constructor() {
            this.inner = new origRoomCtor();
            configure(this);
        }
        public connect(url: string, token: string, options?: RtcOptionsBag): Promise<void> {
            return this.inner.connect(url, token, options);
        }
        public disconnect(): Promise<void> {
            return this.inner.disconnect();
        }
        public on(event: string, listener: (...args: never[]) => void): void {
            this.inner.on(event, listener);
        }
        public registerTextStreamHandler?: RtcRoom['registerTextStreamHandler'];
        public unregisterTextStreamHandler?: RtcRoom['unregisterTextStreamHandler'];
    };
}

describe('LiveKitRtcNodeRoomClient protocol listeners & emitters (F1 repro-first)', () => {
    it('wires DataReceived listener and forwards decoded text, bytes, topic, and senderIdentity', async () => {
        const fake = makeFakeRtc();
        const client = new LiveKitRtcNodeRoomClient(24000, 24000, 1, async () => fake.module);

        const received: NativeDataReceivedEvent[] = [];
        client.onDataReceived((msg) => received.push(msg));

        await client.connect({ url: 'wss://lk.test', token: 'tok', name: 'Bot' });

        const payload = new TextEncoder().encode('hello bot');
        fake.emit('dataReceived', payload, { identity: 'alice', name: 'Alice' }, undefined, 'mj.chat');
        await flush();

        expect(received).toHaveLength(1);
        expect(received[0].text).toBe('hello bot');
        expect(received[0].topic).toBe('mj.chat');
        expect(received[0].senderIdentity).toBe('alice');
        expect(Array.from(received[0].bytes ?? [])).toEqual(Array.from(payload));

        await client.disconnect();
    });

    it('registers TextStream handlers for canonical and legacy topics and forwards incoming streams', async () => {
        const fake = makeFakeRtc();
        const textHandlers = new Map<
            string,
            (
                reader: { info: { id: string; topic?: string; attributes?: Record<string, string> }; readAll(): Promise<string> },
                participantInfo: { identity?: string },
            ) => Promise<void>
        >();
        const origRoomCtor = fake.module.Room;
        const extendedModule: RtcNodeModule = {
            ...fake.module,
            Room: wrapRoomWithOverrides(origRoomCtor, (r) => {
                r.registerTextStreamHandler = (topic, cb) => {
                    textHandlers.set(topic, cb as TextStreamCallback);
                };
            }),
        };

        const client = new LiveKitRtcNodeRoomClient(24000, 24000, 1, async () => extendedModule);
        const streams: NativeTextStreamEvent[] = [];
        client.onTextStream((s) => streams.push(s));

        await client.connect({ url: 'wss://lk.test', token: 'tok', name: 'Bot' });

        const chatHandler = textHandlers.get('mj.chat');
        expect(chatHandler).toBeDefined();
        await chatHandler!(
            {
                info: { id: 'stream-1', topic: 'mj.chat', attributes: { source: 'web' } },
                readAll: async () => 'stream text payload',
            },
            { identity: 'bob' },
        );

        expect(streams).toEqual([
            {
                streamId: 'stream-1',
                topic: 'mj.chat',
                text: 'stream text payload',
                senderIdentity: 'bob',
                attributes: { source: 'web' },
            },
        ]);

        await client.disconnect();
    });

    it('forwards topic on publishData, setAttributes on localParticipant, and sendText / RPC methods', async () => {
        const fake = makeFakeRtc();
        const sendTextMock = vi.fn(async () => ({ id: 'tx-1' }));
        const rpcRegistered = new Map<string, (data: { requestId: string; callerIdentity: string; payload: string; responseTimeout: number }) => Promise<string>>();
        const origRoomCtor = fake.module.Room;
        const extendedModule: RtcNodeModule = {
            ...fake.module,
            Room: wrapRoomWithOverrides(origRoomCtor, (r) => {
                r.localParticipant.sendText = sendTextMock;
                r.localParticipant.registerRpcMethod = (method, handler) => {
                    rpcRegistered.set(method, handler);
                };
                r.localParticipant.unregisterRpcMethod = (method) => {
                    rpcRegistered.delete(method);
                };
                r.localParticipant.performRpc = vi.fn(async (p) => `rpc-ok:${p.method}:${p.payload}`);
            }),
        };

        const client = new LiveKitRtcNodeRoomClient(24000, 24000, 1, async () => extendedModule);
        client.registerRpcMethod('bot.status', async (req) => `status:${req.callerIdentity}:${req.payload}`);
        await client.connect({ url: 'wss://lk.test', token: 'tok', name: 'Bot' });

        await client.publishData('chat line', 'mj.chat');
        const publishSpy = vi.mocked((new extendedModule.Room()).localParticipant.publishData);
        expect(publishSpy).toHaveBeenCalledWith(expect.any(Uint8Array), expect.objectContaining({ reliable: true, topic: 'mj.chat' }));

        await client.setAttributes({ 'lk.agent.state': 'listening' });
        expect(fake.cap.attributeSets).toContainEqual({ 'lk.agent.state': 'listening' });

        await client.sendText('hello stream', 'mj.chat', { role: 'agent' });
        expect(sendTextMock).toHaveBeenCalledWith('hello stream', { topic: 'mj.chat', attributes: { role: 'agent' } });

        const rpcFn = rpcRegistered.get('bot.status');
        expect(rpcFn).toBeDefined();
        expect(
            await rpcFn!({ requestId: 'r-1', callerIdentity: 'alice', payload: 'ping', responseTimeout: 8000 }),
        ).toBe('status:alice:ping');
        expect(await client.performRpc('alice', 'client.ack', '{"ok":true}', 8000)).toBe('rpc-ok:client.ack:{"ok":true}');

        await client.disconnect();
    });
});
