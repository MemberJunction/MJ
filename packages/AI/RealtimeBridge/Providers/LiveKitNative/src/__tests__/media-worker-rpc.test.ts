import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
    NativeConnectArgs,
    NativeDataReceivedEvent,
    NativeRpcHandler,
    NativeRpcRequest,
    NativeTextStreamEvent,
} from '@memberjunction/ai-bridge-livekit';
import { LiveKitWorkerRoomClient } from '../livekit-worker-room-client';
import { MediaWorkerSession, type MediaWorkerPort } from '../media-worker-session';
import type { IMediaWorker, MediaWorkerCommand, MediaWorkerEvent } from '../media-worker-types';
import type { TelemetryRoomClient } from '../room-telemetry';

class InProcessWorkerBridge extends EventEmitter implements IMediaWorker {
    public readonly Port: MediaWorkerPort;
    private onCommandListener?: (msg: MediaWorkerCommand) => void;

    constructor() {
        super();
        this.Port = {
            postMessage: (event: MediaWorkerEvent) => {
                queueMicrotask(() => {
                    this.emit('message', event);
                });
            },
            on: (_event: 'message', listener: (msg: MediaWorkerCommand) => void) => {
                this.onCommandListener = listener;
                return this;
            },
        };
    }

    public postMessage(command: MediaWorkerCommand): void {
        queueMicrotask(() => {
            this.onCommandListener?.(command);
        });
    }

    public async terminate(): Promise<number> {
        return 0;
    }
}

function makeFakeNativeClient(): {
    client: TelemetryRoomClient;
    sentData: Array<{ text: string; topic?: string }>;
    sentTexts: Array<{ text: string; topic?: string; attributes?: Record<string, string> }>;
    attributeUpdates: Array<Record<string, string>>;
    rpcMethods: Map<string, NativeRpcHandler>;
    emitData: (msg: NativeDataReceivedEvent) => void;
    emitTextStream: (stream: NativeTextStreamEvent) => void;
    setPerformRpcHandler: (fn: (dest: string, method: string, payload: string, timeout?: number) => Promise<string>) => void;
} {
    const sentData: Array<{ text: string; topic?: string }> = [];
    const sentTexts: Array<{ text: string; topic?: string; attributes?: Record<string, string> }> = [];
    const attributeUpdates: Array<Record<string, string>> = [];
    const rpcMethods = new Map<string, NativeRpcHandler>();
    let dataCb: ((msg: NativeDataReceivedEvent) => void) | undefined;
    let textStreamCb: ((stream: NativeTextStreamEvent) => void) | undefined;
    let performRpcImpl = async (_dest: string, method: string, payload: string) => `ok:${method}:${payload}`;

    const client: TelemetryRoomClient = {
        connect: async (_args: NativeConnectArgs) => ({ BotIdentity: 'bot-w', RoomName: 'room-w' }),
        disconnect: async () => undefined,
        publishAudio: () => undefined,
        flushOutbound: () => undefined,
        onAudioFrame: () => undefined,
        onParticipantConnected: () => undefined,
        onParticipantDisconnected: () => undefined,
        getParticipants: async () => [],
        publishData: async (text: string, topic?: string) => {
            sentData.push({ text, topic });
        },
        sendText: async (text: string, topic?: string, attributes?: Record<string, string>) => {
            sentTexts.push({ text, topic, attributes });
        },
        setAttributes: async (attributes: Record<string, string>) => {
            attributeUpdates.push({ ...attributes });
        },
        onDataReceived: (cb) => {
            dataCb = cb;
        },
        onTextStream: (cb) => {
            textStreamCb = cb;
        },
        registerRpcMethod: (method, handler) => {
            rpcMethods.set(method, handler);
        },
        unregisterRpcMethod: (method) => {
            rpcMethods.delete(method);
        },
        performRpc: (dest, method, payload, timeout) => performRpcImpl(dest, method, payload, timeout),
        onDisconnected: () => undefined,
        GetTelemetry: () => ({ inboundGaps: {}, outbound: { captureCount: 0, underrunCount: 0 } }),
    };

    return {
        client,
        sentData,
        sentTexts,
        attributeUpdates,
        rpcMethods,
        emitData: (msg) => dataCb?.(msg),
        emitTextStream: (stream) => textStreamCb?.(stream),
        setPerformRpcHandler: (fn) => {
            performRpcImpl = fn;
        },
    };
}

describe('MediaWorkerSession & LiveKitWorkerRoomClient RPC/Data/TextStream forwarding', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('forwards worker->main RPC calls, respects timeouts when main hangs, and forwards unregisterRpcMethod', async () => {
        const bridge = new InProcessWorkerBridge();
        const fakeNative = makeFakeNativeClient();
        const session = new MediaWorkerSession(bridge.Port, {
            clientFactory: () => fakeNative.client,
        });
        bridge.Port.on('message', (cmd) => {
            void session.HandleCommand(cmd);
        });

        const workerClient = new LiveKitWorkerRoomClient({
            workerFactory: () => bridge,
            telemetryPollMs: 0,
        });

        // Pre-register before connect so replay attaches handler in worker
        workerClient.registerRpcMethod('room.ping', async (req: NativeRpcRequest) => `pong:${req.callerIdentity}:${req.payload}`);
        await workerClient.connect({ url: 'wss://lk.test', token: 'tok', name: 'Bot' });
        await new Promise((r) => setTimeout(r, 20));

        const registered = fakeNative.rpcMethods.get('room.ping');
        expect(registered).toBeDefined();
        const reply = await registered!({
            requestId: 'req-fast',
            callerIdentity: 'alice',
            method: 'room.ping',
            payload: 'hello',
            responseTimeoutMs: 500,
        });
        expect(reply).toBe('pong:alice:hello');

        // Register a slow main-thread handler and verify worker honors responseTimeoutMs
        workerClient.registerRpcMethod('room.slow', () => new Promise<string>(() => undefined));
        await new Promise((r) => setTimeout(r, 20));

        const slowHandler = fakeNative.rpcMethods.get('room.slow');
        expect(slowHandler).toBeDefined();
        await expect(
            slowHandler!({
                requestId: 'req-timeout',
                callerIdentity: 'alice',
                method: 'room.slow',
                payload: '{}',
                responseTimeoutMs: 40,
            }),
        ).rejects.toThrow(/timed out after 40ms/i);

        workerClient.unregisterRpcMethod('room.ping');
        await new Promise((r) => setTimeout(r, 15));
        expect(fakeNative.rpcMethods.has('room.ping')).toBe(false);
        await workerClient.disconnect();
    });

    it('forwards publishData topic, sendText, setAttributes, performRpc, dataReceived, and textStream across worker boundary', async () => {
        const bridge = new InProcessWorkerBridge();
        const fakeNative = makeFakeNativeClient();
        const session = new MediaWorkerSession(bridge.Port, {
            clientFactory: () => fakeNative.client,
        });
        bridge.Port.on('message', (cmd) => {
            void session.HandleCommand(cmd);
        });

        const workerClient = new LiveKitWorkerRoomClient({
            workerFactory: () => bridge,
            telemetryPollMs: 0,
        });
        const receivedData: NativeDataReceivedEvent[] = [];
        const receivedStreams: NativeTextStreamEvent[] = [];
        workerClient.onDataReceived((msg) => receivedData.push(msg));
        workerClient.onTextStream((s) => receivedStreams.push(s));

        await workerClient.connect({ url: 'wss://lk.test', token: 'tok', name: 'Bot' });
        await workerClient.publishData('chat body', 'mj.chat');
        await workerClient.sendText('stream body', 'mj.chat', { lang: 'en' });
        await workerClient.setAttributes({ 'lk.agent.state': 'listening' });

        expect(fakeNative.sentData).toEqual([{ text: 'chat body', topic: 'mj.chat' }]);
        expect(fakeNative.sentTexts).toEqual([{ text: 'stream body', topic: 'mj.chat', attributes: { lang: 'en' } }]);
        expect(fakeNative.attributeUpdates).toEqual([{ 'lk.agent.state': 'listening' }]);

        expect(await workerClient.performRpc('host-1', 'host.action', '{"k":1}', 300)).toBe('ok:host.action:{"k":1}');

        fakeNative.emitData({ text: 'raised', topic: 'mj.handRaised', senderIdentity: 'alice' });
        fakeNative.emitTextStream({ streamId: 'ts-1', topic: 'mj.chat', text: 'streamed', senderIdentity: 'alice' });
        await new Promise((r) => setTimeout(r, 20));

        expect(receivedData).toEqual([{ text: 'raised', topic: 'mj.handRaised', senderIdentity: 'alice' }]);
        expect(receivedStreams).toEqual([{ streamId: 'ts-1', topic: 'mj.chat', text: 'streamed', senderIdentity: 'alice' }]);

        // Verify main->worker performRpc honors responseTimeoutMs when worker never answers
        fakeNative.setPerformRpcHandler(() => new Promise<string>(() => undefined));
        await expect(workerClient.performRpc('host-1', 'host.hang', '{}', 45)).rejects.toThrow(/timed out after 45ms/i);

        await workerClient.disconnect();
    });
});
