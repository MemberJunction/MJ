import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { describe, it, expect, vi } from 'vitest';
import { OpenAI } from 'openai';
import { OpenAIRealtimeWebSocket } from 'openai/realtime/websocket';
import type { IRealtimeSession } from '@memberjunction/ai';
import { OpenAIRealtime, type IOpenAIRealtimeConnection } from '../models/openAIRealtime';

class LocalWsOpenAIRealtime extends OpenAIRealtime {
    constructor(baseURL: string) {
        super('test-key', baseURL);
    }
    protected override createConnection(model: string, resumptionHandle?: string): IOpenAIRealtimeConnection {
        return new OpenAIRealtimeWebSocket(
            {
                model,
                onURL: (url) => {
                    url.protocol = 'ws:';
                    if (resumptionHandle) {
                        url.searchParams.set('conversation_id', resumptionHandle);
                    }
                },
            },
            this.OpenAI,
        );
    }
}

/** Minimal in-process RFC 6455 WebSocket server for testing real OpenAIRealtimeWebSocket handshakes. */
function encodeWsTextFrame(payload: string): Buffer {
    const body = Buffer.from(payload, 'utf8');
    if (body.length < 126) {
        return Buffer.concat([Buffer.from([0x81, body.length]), body]);
    }
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
    return Buffer.concat([header, body]);
}

function decodeWsClientFrames(buf: Buffer): { messages: string[]; remaining: Buffer } {
    const messages: string[] = [];
    let offset = 0;
    while (offset + 2 <= buf.length) {
        const opcode = buf[offset] & 0x0f;
        const masked = (buf[offset + 1] & 0x80) !== 0;
        let payloadLen = buf[offset + 1] & 0x7f;
        let pos = offset + 2;
        if (payloadLen === 126) {
            if (pos + 2 > buf.length) break;
            payloadLen = buf.readUInt16BE(pos);
            pos += 2;
        } else if (payloadLen === 127) {
            if (pos + 8 > buf.length) break;
            payloadLen = Number(buf.readBigUInt64BE(pos));
            pos += 8;
        }
        const maskLen = masked ? 4 : 0;
        if (pos + maskLen + payloadLen > buf.length) break;
        const mask = masked ? buf.subarray(pos, pos + 4) : null;
        pos += maskLen;
        const raw = Buffer.from(buf.subarray(pos, pos + payloadLen));
        if (mask) {
            for (let i = 0; i < raw.length; i++) {
                raw[i] ^= mask[i & 3];
            }
        }
        if (opcode === 0x1) {
            messages.push(raw.toString('utf8'));
        }
        offset = pos + payloadLen;
    }
    return { messages, remaining: buf.subarray(offset) };
}

async function startLocalRealtimeWsServer(upgradeDelayMs: number): Promise<{
    baseURL: string;
    receivedTypes: string[];
    close: () => Promise<void>;
}> {
    const receivedTypes: string[] = [];
    const sockets = new Set<Duplex>();
    const server: Server = createServer();
    server.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        const key = req.headers['sec-websocket-key'];
        if (!key) {
            socket.destroy();
            return;
        }
        const accept = createHash('sha1')
            .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest('base64');
        const protoHeader = req.headers['sec-websocket-protocol'];
        const firstProto = typeof protoHeader === 'string' ? protoHeader.split(',')[0]?.trim() : undefined;
        let pending = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
            pending = Buffer.concat([pending, chunk]);
            const decoded = decodeWsClientFrames(pending);
            pending = decoded.remaining;
            for (const msg of decoded.messages) {
                try {
                    const parsed = JSON.parse(msg) as { type?: string };
                    if (parsed.type) receivedTypes.push(parsed.type);
                } catch {
                    // ignore non-json
                }
            }
        });
        setTimeout(() => {
            if (socket.destroyed) return;
            const lines = [
                'HTTP/1.1 101 Switching Protocols',
                'Upgrade: websocket',
                'Connection: Upgrade',
                `Sec-WebSocket-Accept: ${accept}`,
                ...(firstProto ? [`Sec-WebSocket-Protocol: ${firstProto}`] : []),
                '',
                '',
            ];
            socket.write(lines.join('\r\n'));
            socket.write(encodeWsTextFrame(JSON.stringify({ type: 'session.created', session: { id: 'sess_local_1' } })));
        }, upgradeDelayMs);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind local WebSocket test server');
    }
    return {
        baseURL: `http://127.0.0.1:${addr.port}/v1`,
        receivedTypes,
        close: async () => {
            for (const s of sockets) s.destroy();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

describe('OpenAIRealtime WaitForReady against real local WebSockets', () => {
    it('defers readiness on a slow-connecting socket until session.created and session.update complete, so greeting arrives after session.update', async () => {
        const srv = await startLocalRealtimeWsServer(150);
        let session: IRealtimeSession | null = null;
        try {
            const driver = new LocalWsOpenAIRealtime(srv.baseURL);
            const t0 = Date.now();
            session = await driver.StartSession({
                Model: 'gpt-realtime',
                SystemPrompt: 'Be concise.',
            });
            session.OnError(() => { /* non-fatal listener */ });

            await session.WaitForReady!(5_000);
            expect(Date.now() - t0).toBeGreaterThanOrEqual(120);

            session.RequestSpokenUpdate!('Say hello.');
            await vi.waitFor(() => {
                expect(srv.receivedTypes).toContain('session.update');
                expect(srv.receivedTypes).toContain('response.create');
            }, { timeout: 3_000 });

            expect(srv.receivedTypes.indexOf('session.update')).toBeLessThan(srv.receivedTypes.indexOf('response.create'));
        } finally {
            await session?.Close();
            await srv.close();
        }
    });

    it('rejects WaitForReady when the WebSocket connection is refused', async () => {
        const closedServer = createServer();
        await new Promise<void>((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
        const addr = closedServer.address();
        if (!addr || typeof addr === 'string') {
            throw new Error('Failed to allocate closed test port');
        }
        const refusedURL = `http://127.0.0.1:${addr.port}/v1`;
        await new Promise<void>((resolve) => closedServer.close(() => resolve()));

        const driver = new LocalWsOpenAIRealtime(refusedURL);
        const session = await driver.StartSession({
            Model: 'gpt-realtime',
            SystemPrompt: 'Be concise.',
        });
        session.OnError(() => { /* swallow expected connection-refused event */ });
        const t0 = Date.now();
        try {
            let caught: Error | null = null;
            try {
                await session.WaitForReady!(3_000);
            } catch (err) {
                caught = err instanceof Error ? err : new Error(String(err));
            }
            expect(caught).not.toBeNull();
            expect(caught!.message).not.toMatch(/timed?\s*out/i);
            expect(Date.now() - t0).toBeLessThan(1_500);
        } finally {
            await session.Close();
        }
    });
});
