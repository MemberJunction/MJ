import http from 'node:http';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubstrateChromeContainerRunner } from '../substrate-chrome-container-runner';
import { SelfHostSessionBackend } from '../selfhost-session-backend';

describe('SubstrateChromeContainerRunner', () => {
    const runnersToDispose: SubstrateChromeContainerRunner[] = [];

    afterEach(async () => {
        for (const r of runnersToDispose.splice(0)) {
            await r.Dispose();
        }
    });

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
            cdpRoutingMode: 'gateway-path',
            atespace: 'mj-browser',
            actorTemplateAtespace: 'mj-templates',
            actorTemplateName: 'mj-chromium-headless',
            suspendOnRelease: false,
            fetchImpl: fetchMock,
        });
        runnersToDispose.push(runner);

        expect(runner.WarmIdleTtlSeconds).toBe(300);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'User_Session_1' } });
        expect(handle.CdpEndpoint).toMatch(/^ws:\/\/127\.0\.0\.1:8000\/devtools\/browser\/mj-browser\/br-user-session-1-[a-f0-9]{8}$/);
        expect(handle.ViewerUrl).toContain('mj-browser%2Fbr-user-session-1-');
        expect(calls.map((c) => c.method)).toEqual(['GetActor', 'CreateActor', 'ResumeActor']);
        expect(calls[1].headers['Authorization']).toBe('Bearer secret-ate-token');
        const createdMeta = (calls[1].body.actor as { metadata: { atespace: string; name: string }; actorTemplate: { atespace: string; name: string } });
        expect(createdMeta.metadata.atespace).toBe('mj-browser');
        expect(createdMeta.actorTemplate).toEqual({ atespace: 'mj-templates', name: 'mj-chromium-headless' });

        await handle.Release();
        await handle.Release(); // idempotent once confirmed
        expect(handle.IsReleased?.()).toBe(true);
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

        const runnerNew = new SubstrateChromeContainerRunner({ cdpRoutingMode: 'gateway-path', fetchImpl: fetchNew });
        runnersToDispose.push(runnerNew);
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

        const runnerExisting = new SubstrateChromeContainerRunner({ cdpRoutingMode: 'gateway-path', fetchImpl: fetchExisting });
        runnersToDispose.push(runnerExisting);
        await expect(runnerExisting.Acquire({ Configuration: { sessionKey: 'existing' } })).rejects.toThrow(/ResumeActor failed/);
        expect(callsExisting).toEqual(['GetActor', 'ResumeActor']);
    });

    it('retries Release() after transient HTTP 503 both directly AND through SelfHostSessionBackend wrapper', async () => {
        let deleteAttempts = 0;
        const releaseErrors: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            if (method === 'DeleteActor') {
                deleteAttempts += 1;
                if (deleteAttempts === 1) {
                    return new Response('control plane busy', { status: 503 });
                }
                return new Response(JSON.stringify({}), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            cdpRoutingMode: 'gateway-path',
            fetchImpl: fetchMock,
            onReleaseError: (err, ref) => releaseErrors.push(`${ref}:${err.message}`),
        });
        runnersToDispose.push(runner);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'retry-backend-1' } });
        const sessionBackend = new SelfHostSessionBackend(handle);

        // First Release() through SelfHostSessionBackend hits 503 -> stays retryable and records pending cleanup
        await sessionBackend.Release();
        expect(deleteAttempts).toBe(1);
        expect(releaseErrors).toHaveLength(1);
        expect(handle.IsReleased?.()).toBe(false);
        expect(runner.GetPendingCleanups()).toHaveLength(1);

        // Second Release() through SelfHostSessionBackend retries DeleteActor and succeeds!
        await sessionBackend.Release();
        expect(deleteAttempts).toBe(2);
        expect(handle.IsReleased?.()).toBe(true);
        expect(runner.GetPendingCleanups()).toHaveLength(0);

        // Third Release() is now an idempotent no-op
        await sessionBackend.Release();
        expect(deleteAttempts).toBe(2);
    });

    it('validates warmIdleTtlSeconds and reclaims suspended actors after TTL unless re-acquired', async () => {
        expect(() => new SubstrateChromeContainerRunner({ warmIdleTtlSeconds: -1 })).toThrow(/non-negative/);

        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            methods.push(method);
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            cdpRoutingMode: 'gateway-path',
            atespace: 'mj-browser',
            suspendOnRelease: true,
            warmIdleTtlSeconds: 0.05,
            fetchImpl: fetchMock,
        });
        runnersToDispose.push(runner);

        const handle = await runner.Acquire({ Configuration: { sessionKey: 'durable-ttl' } });
        await handle.Release();
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'SuspendActor']);

        // Wait for warm idle TTL to expire and trigger DeleteActor reclamation
        await new Promise((r) => setTimeout(r, 120));
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'SuspendActor', 'DeleteActor']);
    });

    it('routes /json/version discovery and CDP WebSocket upgrade through router-proxy with ate-target-actor header', async () => {
        const observedHttpTargetHeaders: string[] = [];
        const observedWsTargetHeaders: string[] = [];
        let observedWsPath = '';

        const mockRouter = http.createServer((req, res) => {
            const targetHeader = String(req.headers['ate-target-actor'] ?? '');
            observedHttpTargetHeaders.push(targetHeader);
            if (req.url === '/json/version' && targetHeader === 'mj-browser/br-cdp-proxy') {
                const payload = JSON.stringify({
                    Browser: 'HeadlessChrome/130.0',
                    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/real-guid-1234',
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(payload);
                return;
            }
            res.writeHead(404);
            res.end('missing ate-target-actor');
        });

        const routerSockets = new Set<import('node:stream').Duplex>();
        mockRouter.on('upgrade', (req, socket) => {
            routerSockets.add(socket);
            socket.on('close', () => routerSockets.delete(socket));
            observedWsTargetHeaders.push(String(req.headers['ate-target-actor'] ?? ''));
            observedWsPath = req.url ?? '';
            if (req.headers['ate-target-actor'] !== 'mj-browser/br-cdp-proxy') {
                socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                socket.destroy();
                return;
            }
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
            const payload = Buffer.from(JSON.stringify({ id: 1, result: { product: 'HeadlessChrome/130.0' } }), 'utf8');
            const frame = Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
            socket.write(frame);
        });

        await new Promise<void>((resolve) => mockRouter.listen(0, '127.0.0.1', resolve));
        const addr = mockRouter.address();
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
                cdpRoutingMode: 'router-proxy',
                atespace: 'mj-browser',
                fetchImpl: fetchMock,
            });
            runnersToDispose.push(runner);

            const handle = await runner.Acquire({ Configuration: { sessionKey: 'cdp-proxy' } });
            expect(handle.CdpEndpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

            // Step 1: Playwright-style /json/version discovery hits proxy -> router with ate-target-actor
            const versionResp = await fetch(`${handle.CdpEndpoint}/json/version`);
            expect(versionResp.status).toBe(200);
            const versionJson = (await versionResp.json()) as { webSocketDebuggerUrl: string };
            expect(observedHttpTargetHeaders).toEqual(['mj-browser/br-cdp-proxy']);
            // Rewritten to point at local proxy so subsequent WS upgrade also carries ate-target-actor
            expect(versionJson.webSocketDebuggerUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/real-guid-1234$/);

            // Step 2: Connect to discovered WebSocket URL -> proxy injects ate-target-actor -> receives CDP frame
            const received = await new Promise<string>((resolve, reject) => {
                const ws = new WebSocket(versionJson.webSocketDebuggerUrl);
                ws.addEventListener('message', (event) => {
                    resolve(String(event.data));
                    ws.close();
                });
                ws.addEventListener('error', () => reject(new Error('WebSocket error')));
            });

            expect(observedWsTargetHeaders).toEqual(['mj-browser/br-cdp-proxy']);
            expect(observedWsPath).toBe('/devtools/browser/real-guid-1234');
            expect(JSON.parse(received)).toEqual({ id: 1, result: { product: 'HeadlessChrome/130.0' } });

            await handle.Release();
        } finally {
            for (const s of routerSockets) { s.destroy(); }
            mockRouter.closeAllConnections();
            await new Promise<void>((resolve) => mockRouter.close(() => resolve()));
        }
    });

    it('P1-10: rolls back newly created actor when router proxy startup fails (invalid router URL)', async () => {
        const methods: string[] = [];
        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            methods.push(method);
            if (method === 'GetActor') {
                return new Response('not found', { status: 404 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            ateRouterBaseUrl: 'ftp://invalid-router.local',
            cdpRoutingMode: 'router-proxy',
            fetchImpl: fetchMock,
        });
        runnersToDispose.push(runner);

        await expect(runner.Acquire({ Configuration: { sessionKey: 'bad-router' } })).rejects.toThrow(/Unsupported Substrate router protocol/);
        expect(methods).toEqual(['GetActor', 'CreateActor', 'ResumeActor', 'DeleteActor']);
    });

    it('P1-10 / P2-N05: serializes in-flight TTL deletion against reacquisition so active browser is never destroyed', async () => {
        let actorExists = false;
        let releaseSlowDelete!: () => void;
        let deleteStarted!: () => void;
        const deleteStartedPromise = new Promise<void>((r) => {
            deleteStarted = r;
        });

        const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
            const method = String(url).split('/').pop() ?? '';
            if (method === 'GetActor') {
                return actorExists ? new Response(JSON.stringify({}), { status: 200 }) : new Response('missing', { status: 404 });
            }
            if (method === 'CreateActor') {
                actorExists = true;
                return new Response(JSON.stringify({}), { status: 200 });
            }
            if (method === 'DeleteActor') {
                deleteStarted();
                await new Promise<void>((r) => {
                    releaseSlowDelete = r;
                });
                actorExists = false;
                return new Response(JSON.stringify({}), { status: 200 });
            }
            return new Response(JSON.stringify({}), { status: 200 });
        });

        const runner = new SubstrateChromeContainerRunner({
            cdpRoutingMode: 'gateway-path',
            suspendOnRelease: true,
            warmIdleTtlSeconds: 0.02,
            fetchImpl: fetchMock,
        });
        runnersToDispose.push(runner);

        const h1 = await runner.Acquire({ Configuration: { sessionKey: 'ttl-race' } });
        await h1.Release();

        // Wait until TTL DeleteActor starts in flight, then re-acquire the same session
        await deleteStartedPromise;
        const reacquirePromise = runner.Acquire({ Configuration: { sessionKey: 'ttl-race' } });
        // Finish the slow in-flight DeleteActor
        releaseSlowDelete();

        const h2 = await reacquirePromise;
        // Because Acquire serialized behind the in-flight DeleteActor, it cleanly recreated the actor after deletion
        expect(actorExists).toBe(true);
        await h2.Release();
    });
});
