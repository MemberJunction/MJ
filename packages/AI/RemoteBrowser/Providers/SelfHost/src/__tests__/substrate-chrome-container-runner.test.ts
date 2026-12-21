import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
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


    it('P1-10: CONNECT tunnel uses upstream actor DNS authority on outer CONNECT and Chromium-compatible Host 127.0.0.1:9222 inside tunnel for HTTP and WS', async () => {
        const observedConnectLines: string[] = [];
        const observedConnectHeaders: string[] = [];
        const observedInnerHttpHosts: string[] = [];
        const observedInnerWsHosts: string[] = [];
        const tunnelSockets = new Set<net.Socket>();

        const mockConnectRouter = net.createServer((sock) => {
            tunnelSockets.add(sock);
            sock.on('close', () => tunnelSockets.delete(sock));
            let phase: 'connect' | 'inner' = 'connect';
            let buf = Buffer.alloc(0);

            sock.on('data', (chunk: Buffer) => {
                buf = Buffer.concat([buf, chunk]);
                if (phase === 'connect') {
                    const idx = buf.indexOf('\r\n\r\n');
                    if (idx < 0) return;
                    const head = buf.subarray(0, idx).toString('utf8');
                    const lines = head.split('\r\n');
                    observedConnectLines.push(lines[0] ?? '');
                    observedConnectHeaders.push(head);
                    buf = buf.subarray(idx + 4);
                    phase = 'inner';
                    sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                    if (buf.length === 0) return;
                }
                if (phase === 'inner') {
                    const idx = buf.indexOf('\r\n\r\n');
                    if (idx < 0) return;
                    const head = buf.subarray(0, idx).toString('utf8');
                    buf = buf.subarray(idx + 4);
                    const lines = head.split('\r\n');
                    const reqLine = lines[0] ?? '';
                    const hostHeader = lines.find((l) => l.toLowerCase().startsWith('host:'))?.slice(5).trim() ?? '';
                    const isUpgrade = lines.some((l) => l.toLowerCase().startsWith('upgrade:') && l.toLowerCase().includes('websocket'));

                    if (isUpgrade) {
                        observedInnerWsHosts.push(hostHeader);
                        const wsKey = lines.find((l) => l.toLowerCase().startsWith('sec-websocket-key:'))?.slice(18).trim() ?? '';
                        const accept = crypto
                            .createHash('sha1')
                            .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
                            .digest('base64');
                        sock.write(
                            'HTTP/1.1 101 Switching Protocols\r\n' +
                                'Upgrade: websocket\r\n' +
                                'Connection: Upgrade\r\n' +
                                `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
                        );
                        const payload = Buffer.from(JSON.stringify({ id: 1, result: { ok: true } }), 'utf8');
                        sock.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
                    } else if (reqLine.includes('/json/version')) {
                        observedInnerHttpHosts.push(hostHeader);
                        const body = JSON.stringify({
                            Browser: 'HeadlessChrome/130.0',
                            webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/tunneled-guid',
                        });
                        sock.write(
                            'HTTP/1.1 200 OK\r\n' +
                                'Content-Type: application/json\r\n' +
                                `Content-Length: ${Buffer.byteLength(body)}\r\n` +
                                'Connection: close\r\n\r\n' +
                                body,
                        );
                        sock.end();
                    }
                }
            });
        });

        await new Promise<void>((resolve) => mockConnectRouter.listen(0, '127.0.0.1', () => resolve()));
        const routerAddr = mockConnectRouter.address();
        const routerPort = typeof routerAddr === 'object' && routerAddr ? routerAddr.port : 0;

        try {
            const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
                const method = String(url).split('/').pop() ?? '';
                if (method === 'GetActor') return new Response('not found', { status: 404 });
                return new Response(JSON.stringify({}), { status: 200 });
            });
            const runner = new SubstrateChromeContainerRunner({
                ateRouterBaseUrl: `http://127.0.0.1:${routerPort}`,
                cdpRoutingMode: 'router-proxy',
                useConnectTunnel: true,
                cdpActorPort: 9222,
                fetchImpl: fetchMock,
            });
            runnersToDispose.push(runner);

            const handle = await runner.Acquire({ Configuration: { sessionKey: 'tunnel-cdp' } });
            const versionResp = await fetch(`${handle.CdpEndpoint}/json/version`);
            expect(versionResp.status).toBe(200);
            const versionJson = (await versionResp.json()) as { webSocketDebuggerUrl: string };
            expect(versionJson.webSocketDebuggerUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/tunneled-guid$/);

            const msg = await new Promise<string>((resolve, reject) => {
                const ws = new WebSocket(versionJson.webSocketDebuggerUrl);
                ws.addEventListener('message', (ev) => {
                    resolve(String(ev.data));
                    ws.close();
                });
                ws.addEventListener('error', () => reject(new Error('WS tunnel error')));
            });
            expect(JSON.parse(msg)).toEqual({ id: 1, result: { ok: true } });

            // Outer CONNECT uses pinned atenet-router actor DNS authority + ate-target-actor header
            expect(observedConnectLines).toEqual([
                'CONNECT br-tunnel-cdp.mj-browser.actors.resources.substrate.ate.dev:9222 HTTP/1.1',
                'CONNECT br-tunnel-cdp.mj-browser.actors.resources.substrate.ate.dev:9222 HTTP/1.1',
            ]);
            expect(observedConnectHeaders[0]).toContain('ate-target-actor: mj-browser/br-tunnel-cdp');

            // Inner HTTP discovery AND WS upgrade emit Chromium-compatible IP Host header (NOT actor-upstream:9222)
            expect(observedInnerHttpHosts).toEqual(['127.0.0.1:9222']);
            expect(observedInnerWsHosts).toEqual(['127.0.0.1:9222']);

            await handle.Release();
        } finally {
            for (const s of tunnelSockets) s.destroy();
            await new Promise<void>((resolve) => mockConnectRouter.close(() => resolve()));
        }
    });


    it('P1-10: authenticates via mTLS client certificate over TLS CONNECT listener (:8444 contract)', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mtls-test-'));
        const runOpenssl = (args: string[]): void => {
            execFileSync('openssl', args, { cwd: tmpDir, stdio: 'pipe' });
        };
        const mtlsSockets = new Set<tls.TLSSocket>();
        let mtlsServer: tls.Server | undefined;

        try {
            // Generate ephemeral test CA, server cert (SAN: IP:127.0.0.1, DNS:atenet-router.ate-system.svc), and client cert
            runOpenssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '1', '-subj', '/CN=test-ca']);
            fs.writeFileSync(
                path.join(tmpDir, 'server.ext'),
                'subjectAltName=IP:127.0.0.1,DNS:atenet-router.ate-system.svc\nextendedKeyUsage=serverAuth\n',
            );
            runOpenssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=atenet-router.ate-system.svc']);
            runOpenssl(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '1', '-extfile', 'server.ext']);
            fs.writeFileSync(path.join(tmpDir, 'client.ext'), 'extendedKeyUsage=clientAuth\n');
            runOpenssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'client.key', '-out', 'client.csr', '-subj', '/CN=spiffe-atenet-client']);
            runOpenssl(['x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'client.crt', '-days', '1', '-extfile', 'client.ext']);

            const caPem = fs.readFileSync(path.join(tmpDir, 'ca.crt'));
            const serverCertPem = fs.readFileSync(path.join(tmpDir, 'server.crt'));
            const serverKeyPem = fs.readFileSync(path.join(tmpDir, 'server.key'));
            const clientCertPem = fs.readFileSync(path.join(tmpDir, 'client.crt'));
            const clientKeyPem = fs.readFileSync(path.join(tmpDir, 'client.key'));

            const verifiedClientSubjects: string[] = [];
            const observedInnerHosts: string[] = [];

            mtlsServer = tls.createServer(
                {
                    key: serverKeyPem,
                    cert: serverCertPem,
                    ca: caPem,
                    requestCert: true,
                    rejectUnauthorized: true,
                },
                (sock) => {
                    mtlsSockets.add(sock);
                    sock.on('close', () => mtlsSockets.delete(sock));
                    const peer = sock.getPeerCertificate();
                    verifiedClientSubjects.push(String(peer.subject?.CN ?? ''));

                    let phase: 'connect' | 'inner' = 'connect';
                    let buf = Buffer.alloc(0);
                    sock.on('data', (chunk: Buffer) => {
                        buf = Buffer.concat([buf, chunk]);
                        if (phase === 'connect') {
                            const idx = buf.indexOf('\r\n\r\n');
                            if (idx < 0) return;
                            buf = buf.subarray(idx + 4);
                            phase = 'inner';
                            sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                            if (buf.length === 0) return;
                        }
                        if (phase === 'inner') {
                            const idx = buf.indexOf('\r\n\r\n');
                            if (idx < 0) return;
                            const head = buf.subarray(0, idx).toString('utf8');
                            buf = buf.subarray(idx + 4);
                            const lines = head.split('\r\n');
                            const hostHeader = lines.find((l) => l.toLowerCase().startsWith('host:'))?.slice(5).trim() ?? '';
                            observedInnerHosts.push(hostHeader);
                            const body = JSON.stringify({
                                Browser: 'HeadlessChrome/130.0',
                                webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/mtls-guid',
                            });
                            sock.write(
                                'HTTP/1.1 200 OK\r\n' +
                                    'Content-Type: application/json\r\n' +
                                    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
                                    'Connection: close\r\n\r\n' +
                                    body,
                            );
                            sock.end();
                        }
                    });
                },
            );

            await new Promise<void>((resolve) => mtlsServer!.listen(0, '127.0.0.1', () => resolve()));
            const addr = mtlsServer.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;

            const fetchMock: typeof fetch = vi.fn(async (url: string | URL | Request) => {
                const method = String(url).split('/').pop() ?? '';
                if (method === 'GetActor') return new Response('not found', { status: 404 });
                return new Response(JSON.stringify({}), { status: 200 });
            });

            const runner = new SubstrateChromeContainerRunner({
                ateRouterBaseUrl: `https://127.0.0.1:${port}`,
                connectRouterBaseUrl: `https://127.0.0.1:${port}`,
                cdpRoutingMode: 'router-proxy',
                useConnectTunnel: true,
                cdpActorPort: 9222,
                routerTls: {
                    caCertPem: caPem,
                    clientCertPem,
                    clientKeyPem,
                    servername: 'atenet-router.ate-system.svc',
                },
                fetchImpl: fetchMock,
            });
            runnersToDispose.push(runner);

            const handle = await runner.Acquire({ Configuration: { sessionKey: 'mtls-cdp' } });
            const resp = await fetch(`${handle.CdpEndpoint}/json/version`);
            expect(resp.status).toBe(200);
            const json = (await resp.json()) as { webSocketDebuggerUrl: string };
            expect(json.webSocketDebuggerUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/mtls-guid$/);
            expect(verifiedClientSubjects).toEqual(['spiffe-atenet-client']);
            expect(observedInnerHosts).toEqual(['127.0.0.1:9222']);

            await handle.Release();
        } finally {
            for (const s of mtlsSockets) s.destroy();
            if (mtlsServer) {
                await new Promise<void>((resolve) => mtlsServer!.close(() => resolve()));
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
