import http from 'node:http';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SubstrateChromeContainerRunner } from '../substrate-chrome-container-runner';

describe('SubstrateChromeContainerRunner', () => {
    it('creates & resumes a Chromium actor with ObjectRef actorTemplate and bearer token, deleting on ephemeral Release (idempotent)', async () => {
        const calls: Array<{ method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            calls.push({ method, headers, body });
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            ateApiBaseUrl: 'http://127.0.0.1:8080',
            ateApiToken: 'secret-ate-token',
            ateRouterBaseUrl: 'http://127.0.0.1:8000',
            atespace: 'mj-browser',
            actorTemplateAtespace: 'mj-templates',
            actorTemplateName: 'mj-chromium-headless',
            suspendOnRelease: false,
            fetchImpl: fetchMock,
        });

        expect(runner.WarmIdleTtlSeconds).toBe(300);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'User_Session_1' } });
        expect(handle.CdpEndpoint).toBe('ws://127.0.0.1:8000/devtools/browser/mj-browser/br-user-session-1');
        expect(handle.ViewerUrl).toContain('mj-browser%2Fbr-user-session-1');
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);
        expect(calls[1].headers['Authorization']).toBe('Bearer secret-ate-token');
        expect(calls[1].body).toEqual({
            actor: {
                metadata: { atespace: 'mj-browser', name: 'br-user-session-1' },
                actorTemplate: { atespace: 'mj-templates', name: 'mj-chromium-headless' },
            },
        });

        await handle.Release();
        await handle.Release(); // idempotent once confirmed
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);
    });

    it('cleans up newly created Chromium actor when ResumeActor fails, while preserving pre-existing actors', async () => {
        const callsNew: string[] = [];
        const fetchNew: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            callsNew.push(method);
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (method === 'ResumeActor') {
                return new Response('resume failed', { status: 503 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runnerNew = new SubstrateChromeContainerRunner({ fetchImpl: fetchNew });
        await expect(runnerNew.Acquire({ Configuration: { sessionKey: 'fail-new' } })).rejects.toThrow(/ResumeActor failed/);
        expect(callsNew).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);

        // Pre-existing durable actor must NOT be deleted if ResumeActor fails
        const callsExisting: string[] = [];
        const fetchExisting: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            callsExisting.push(method);
            if (method === 'GetActor') {
                return new Response(JSON.stringify({ metadata: { atespace: 'mj-browser', name: 'br-existing' } }), { status: 200 });
            }
            if (method === 'ResumeActor') {
                return new Response('resume failed', { status: 503 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runnerExisting = new SubstrateChromeContainerRunner({ fetchImpl: fetchExisting });
        await expect(runnerExisting.Acquire({ Configuration: { sessionKey: 'existing' } })).rejects.toThrow(/ResumeActor failed/);
        expect(callsExisting).toEqual(['GetActor', 'ResumeActor']);
    });

    it('makes Release single-flight and retryable after transient failure until confirmed success or 404', async () => {
        let deleteAttempts = 0;
        let resolveFirstDelete!: () => void;
        const firstDeleteGate = new Promise<void>((r) => {
            resolveFirstDelete = r;
        });

        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (method === 'DeleteActor') {
                deleteAttempts += 1;
                if (deleteAttempts === 1) {
                    await firstDeleteGate;
                    return new Response('transient 503', { status: 503 });
                }
                return new Response(JSON.stringify({}), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const releaseErrors: Array<{ message: string; actorRef: string }> = [];
        const runner = new SubstrateChromeContainerRunner({
            atespace: 'mj-browser',
            suspendOnRelease: false,
            onReleaseError: (err, actorRef) => releaseErrors.push({ message: err.message, actorRef }),
            fetchImpl: fetchMock,
        });

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'retry-release' } });

        // Concurrent calls share one in-flight request (single-flight)
        const r1 = handle.Release();
        const r2 = handle.Release();
        resolveFirstDelete();
        await Promise.all([r1, r2]);
        expect(deleteAttempts).toBe(1);
        expect(releaseErrors).toHaveLength(1);
        expect(releaseErrors[0].actorRef).toBe('mj-browser/br-retry-release');

        // Subsequent Release() retries because prior attempt failed
        await handle.Release();
        expect(deleteAttempts).toBe(2);

        // Once confirmed, further Release() calls are no-ops
        await handle.Release();
        expect(deleteAttempts).toBe(2);
    });

    it('defaults actorTemplate atespace to actor atespace and calls SuspendActor on Release when suspendOnRelease is true', async () => {
        const calls: Array<{ method: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            const method = String(url).split('/').pop() ?? '';
            const headers = (init?.headers ?? {}) as Record<string, string>;
            const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
            calls.push({ method, headers, body });
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({ actor: { state: 'SUSPENDED' } }), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            atespace: 'mj-browser',
            suspendOnRelease: true,
            warmIdleTtlSeconds: 600,
            fetchImpl: fetchMock,
        });

        expect(runner.WarmIdleTtlSeconds).toBe(600);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'durable-1' } });
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);
        expect(calls[1].headers['Authorization']).toBeUndefined();
        expect(calls[1].body).toEqual({
            actor: {
                metadata: { atespace: 'mj-browser', name: 'br-durable-1' },
                actorTemplate: { atespace: 'mj-browser', name: 'mj-chromium-headless' },
            },
        });

        await handle.Release();
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'SuspendActor']);
    });

    it('establishes a real WebSocket CDP handshake against the constructed CdpEndpoint', async () => {
        let upgradePath = '';
        const server = http.createServer();
        server.on('upgrade', (req, socket) => {
            upgradePath = req.url ?? '';
            const key = req.headers['sec-websocket-key'];
            const accept = crypto
                .createHash('sha1')
                .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
                .digest('base64');
            socket.write(
                'HTTP/1.1 101 Switching Protocols\r\n' +
                    'Upgrade: websocket\r\n' +
                    'Connection: Upgrade\r\n' +
                    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
            );
            // Send a small unmasked text frame representing a CDP Browser.getVersion response
            const payload = Buffer.from(JSON.stringify({ id: 1, result: { product: 'HeadlessChrome' } }), 'utf8');
            const frame = Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
            socket.write(frame);
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        try {
            const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
                const method = String(url).split('/').pop() ?? '';
                if (method === 'GetActor') {
                    return new Response('not found', { status: 404 });
                }
                return new Response(JSON.stringify({}), { status: 200 });
            });
            const runner = new SubstrateChromeContainerRunner({
                ateRouterBaseUrl: `http://127.0.0.1:${port}`,
                atespace: 'mj-browser',
                fetchImpl: fetchMock,
            });

            const handle = await runner.Acquire({ Configuration: { sessionKey: 'cdp-live' } });
            const received = await new Promise<string>((resolve, reject) => {
                const ws = new WebSocket(handle.CdpEndpoint);
                ws.addEventListener('message', (event) => {
                    resolve(String(event.data));
                    ws.close();
                });
                ws.addEventListener('error', () => reject(new Error('WebSocket error')));
            });

            expect(upgradePath).toBe('/devtools/browser/mj-browser/br-cdp-live');
            expect(JSON.parse(received)).toEqual({ id: 1, result: { product: 'HeadlessChrome' } });
            await handle.Release();
        } finally {
            server.close();
        }
    });
});
