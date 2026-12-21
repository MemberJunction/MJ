import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
    ChromeContainerAcquireOptions,
    ChromeContainerHandle,
    IChromeContainerRunner,
} from './chrome-container-runner';

/** Default warm idle TTL in seconds before a suspended Chromium actor is reclaimed. */
const DEFAULT_WARM_IDLE_TTL_SECONDS = 300;
/** Max DNS-1123 actor name length. */
const MAX_DNS_LABEL_LENGTH = 63;
/** Short SHA-256 hex digest length for collision-resistant actor names. */
const HASH_SUFFIX_LENGTH = 8;

/**
 * How CDP traffic reaches the Chromium actor behind `atenet-router`:
 * - `'router-proxy'`: starts a lightweight loopback HTTP+WebSocket proxy on `127.0.0.1:0` that
 *   injects the pinned Substrate router header (`ate-target-actor: <atespace>/<actor>`) on every
 *   DevTools discovery (`GET /json/version`, `/json/list`) and WebSocket `Upgrade` request,
 *   rewriting `webSocketDebuggerUrl` back to the local proxy so unmodified Playwright
 *   `connectOverCDP(endpoint)` discovers Chromium's real browser WebSocket UUID and executes CDP
 *   commands through `atenet-router`. The proxy is closed automatically on `Release()`.
 * - `'gateway-path'`: returns a path-addressed WebSocket URL
 *   (`${wsBase}/devtools/browser/${atespace}/${actorName}`) for deployments where an external
 *   ingress/gateway translates the path into `ate-target-actor` and DevTools WebSocket discovery.
 */
export type SubstrateCdpRoutingMode = 'router-proxy' | 'gateway-path';

/** Configuration for {@link SubstrateChromeContainerRunner}. */
export interface SubstrateChromeContainerRunnerOptions {
    /** Base URL of `ate-api-server` (e.g. `http://127.0.0.1:8080`). */
    ateApiBaseUrl?: string;
    /** Optional bearer token for `ate-api-server` (`Authorization: Bearer <token>`). Defaults to `process.env.SUBSTRATE_ATE_API_TOKEN`. */
    ateApiToken?: string;
    /** Base URL of `atenet-router` exposing Chromium DevTools port (`:9222`) via `ate-target-actor`. */
    ateRouterBaseUrl?: string;
    /**
     * CDP routing strategy (`'router-proxy'` or `'gateway-path'`).
     * Defaults to `'router-proxy'` so Playwright `connectOverCDP` works directly against the pinned
     * Substrate `atenet-router` `ate-target-actor` header contract without an external gateway.
     */
    cdpRoutingMode?: SubstrateCdpRoutingMode;
    /** Substrate atespace for headless Chromium actors. Defaults to `'mj-browser'`. */
    atespace?: string;
    /** Atespace containing the `ActorTemplate` referenced on `CreateActor`. Defaults to `atespace`. */
    actorTemplateAtespace?: string;
    /** `ActorTemplate` containing a Chromium instance listening on `:9222`. */
    actorTemplateName?: string;
    /** Base URL of MJ's live-view screencast page. */
    viewerBaseUrl?: string;
    /** When true, `Release()` suspends the actor (preserving browser profile/storage) instead of deleting it. */
    suspendOnRelease?: boolean;
    /**
     * Warm idle TTL in seconds before a suspended actor (`suspendOnRelease: true`) is deleted to
     * reclaim cluster capacity. Defaults to `300` (5 min); `0` disables automatic cold deletion.
     */
    warmIdleTtlSeconds?: number;
    /** Optional callback invoked if a `Release()` attempt encounters a control-plane error before retry. */
    onReleaseError?: (error: Error, actorRef: string) => void;
    /** Optional fetch override for unit tests. */
    fetchImpl?: typeof fetch;
}

/**
 * Agent Substrate implementation of {@link IChromeContainerRunner}.
 *
 * Creates/resumes a headless Chromium Actor from an `ActorTemplate` (`mj-chromium-headless`),
 * exposes its CDP endpoint via either a local `ate-target-actor`-injecting router proxy
 * (`cdpRoutingMode: 'router-proxy'`, default) or a gateway path (`'gateway-path'`), and either
 * suspends (with `warmIdleTtlSeconds` idle reclamation) or deletes the Actor on `Release()`.
 *
 * Lifecycle guarantees:
 * - Compensating `DeleteActor` executes if `ResumeActor` fails after creating a new actor
 *   (preserving pre-existing durable actors).
 * - `Release()` is single-flight and retryable: `IsReleased()` returns `true` ONLY after a
 *   confirmed remote success or confirmed absence (HTTP 404). Failed attempts remain non-throwing
 *   per the `IChromeContainerRunner` contract, record the actor in `GetPendingCleanups()`, invoke
 *   `onReleaseError` if provided, and allow a subsequent `Release()` or `ReconcilePendingCleanups()`
 *   call to retry cleanly.
 */
export class SubstrateChromeContainerRunner implements IChromeContainerRunner {
    private readonly ateApiBaseUrl: string;
    private readonly ateApiToken: string | undefined;
    private readonly ateRouterBaseUrl: string;
    private readonly cdpRoutingMode: SubstrateCdpRoutingMode;
    private readonly atespace: string;
    private readonly actorTemplateAtespace: string;
    private readonly actorTemplateName: string;
    private readonly viewerBaseUrl: string;
    private readonly suspendOnRelease: boolean;
    private readonly warmIdleTtlSeconds: number;
    private readonly onReleaseError?: (error: Error, actorRef: string) => void;
    private readonly fetchImpl: typeof fetch;
    private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly pendingCleanups = new Map<string, 'SuspendActor' | 'DeleteActor'>();
    private readonly activeProxies = new Map<http.Server, Set<net.Socket>>();

    public constructor(options: SubstrateChromeContainerRunnerOptions = {}) {
        const ttl = options.warmIdleTtlSeconds ?? DEFAULT_WARM_IDLE_TTL_SECONDS;
        if (!Number.isFinite(ttl) || ttl < 0) {
            throw new Error(`SubstrateChromeContainerRunner: warmIdleTtlSeconds must be a non-negative finite number (got ${ttl}).`);
        }

        this.ateApiBaseUrl = (
            options.ateApiBaseUrl ??
            process.env.SUBSTRATE_ATE_API_URL ??
            'http://127.0.0.1:8080'
        ).replace(/\/+$/, '');
        this.ateApiToken = options.ateApiToken ?? process.env.SUBSTRATE_ATE_API_TOKEN;
        this.ateRouterBaseUrl = (
            options.ateRouterBaseUrl ??
            process.env.SUBSTRATE_ATE_ROUTER_URL ??
            'http://127.0.0.1:8000'
        ).replace(/\/+$/, '');
        this.cdpRoutingMode = options.cdpRoutingMode ?? 'router-proxy';
        this.atespace = options.atespace ?? process.env.SUBSTRATE_BROWSER_ATESPACE ?? 'mj-browser';
        this.actorTemplateAtespace = options.actorTemplateAtespace ?? this.atespace;
        this.actorTemplateName = options.actorTemplateName ?? 'mj-chromium-headless';
        this.viewerBaseUrl = (options.viewerBaseUrl ?? 'http://localhost:4200/remote-browser/live').replace(/\/+$/, '');
        this.suspendOnRelease = options.suspendOnRelease ?? false;
        this.warmIdleTtlSeconds = ttl;
        this.onReleaseError = options.onReleaseError;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    /** Configured warm idle TTL in seconds (Day-1 baseline default: 300s / 5 min). */
    public get WarmIdleTtlSeconds(): number {
        return this.warmIdleTtlSeconds;
    }

    /** Returns actor names whose release/teardown previously failed and remain pending reconciliation. */
    public GetPendingCleanups(): Array<{ ActorName: string; Method: 'SuspendActor' | 'DeleteActor' }> {
        return Array.from(this.pendingCleanups.entries()).map(([ActorName, Method]) => ({ ActorName, Method }));
    }

    /** Retries any failed `SuspendActor`/`DeleteActor` cleanups recorded during earlier releases. */
    public async ReconcilePendingCleanups(): Promise<{ Reconciled: string[]; Remaining: string[] }> {
        const reconciled: string[] = [];
        for (const [actorName, method] of Array.from(this.pendingCleanups.entries())) {
            try {
                await this.rpc(method, { actor: { atespace: this.atespace, name: actorName } }, true);
                this.pendingCleanups.delete(actorName);
                reconciled.push(actorName);
            } catch {
                // Keep recorded for next reconciliation pass.
            }
        }
        return { Reconciled: reconciled, Remaining: Array.from(this.pendingCleanups.keys()) };
    }

    /** Clears scheduled idle-reclamation timers and closes any open local CDP router proxies. */
    public async Dispose(): Promise<void> {
        for (const timer of this.idleTimers.values()) {
            clearTimeout(timer);
        }
        this.idleTimers.clear();
        const closures = Array.from(this.activeProxies.keys()).map((srv) => this.closeProxyServer(srv));
        await Promise.all(closures);
    }

    /** @inheritdoc */
    public async Acquire(opts: ChromeContainerAcquireOptions): Promise<ChromeContainerHandle> {
        const cfg = opts.Configuration ?? {};
        const sessionKey = typeof cfg.sessionKey === 'string' && cfg.sessionKey.trim().length > 0
            ? cfg.sessionKey.trim()
            : `chrome-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const actorName = this.normalizeActorName(sessionKey);
        const actorRef = `${this.atespace}/${actorName}`;
        const suspendOnRelease =
            typeof cfg.suspendOnRelease === 'boolean' ? cfg.suspendOnRelease : this.suspendOnRelease;

        // Re-acquiring a warm/suspended actor cancels any pending idle-reclamation timer.
        this.cancelIdleTimer(actorName);

        let createdInThisAttempt = false;
        try {
            // 1. Ensure Actor exists from ActorTemplate (aligned with api/ateapi/v1/ateapi.proto ObjectRef)
            const getRes = await this.rpc('GetActor', { actor: { atespace: this.atespace, name: actorName } }, true);
            if (!getRes) {
                await this.rpc('CreateActor', {
                    actor: {
                        metadata: { atespace: this.atespace, name: actorName },
                        actorTemplate: {
                            atespace: this.actorTemplateAtespace,
                            name: this.actorTemplateName,
                        },
                    },
                });
                createdInThisAttempt = true;
            }

            // 2. Resume Actor onto a warm Worker pod
            await this.rpc('ResumeActor', { actor: { atespace: this.atespace, name: actorName } });
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await this.rpc('DeleteActor', { actor: { atespace: this.atespace, name: actorName } }, true);
                } catch {
                    this.pendingCleanups.set(actorName, 'DeleteActor');
                }
            }
            throw error;
        }

        let proxyServer: http.Server | null = null;
        let cdpEndpoint: string;
        if (this.cdpRoutingMode === 'router-proxy') {
            const started = await this.startRouterCdpProxy(actorRef);
            proxyServer = started.server;
            cdpEndpoint = started.endpoint;
        } else {
            const wsBase = this.ateRouterBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
            cdpEndpoint = `${wsBase}/devtools/browser/${this.atespace}/${actorName}`;
        }

        const viewerUrl = `${this.viewerBaseUrl}?actor=${encodeURIComponent(actorRef)}`;

        let released = false;
        let inFlightRelease: Promise<void> | null = null;

        const runRelease = async (): Promise<void> => {
            if (proxyServer) {
                const srv = proxyServer;
                proxyServer = null;
                await this.closeProxyServer(srv);
            }
            const method: 'SuspendActor' | 'DeleteActor' = suspendOnRelease ? 'SuspendActor' : 'DeleteActor';
            try {
                // `allowNotFound = true` treats confirmed absence (HTTP 404) as released.
                await this.rpc(method, { actor: { atespace: this.atespace, name: actorName } }, true);
                this.pendingCleanups.delete(actorName);
                released = true;
                if (suspendOnRelease && this.warmIdleTtlSeconds > 0) {
                    this.scheduleIdleReclamation(actorName);
                }
            } catch (error) {
                // Keep `released = false` so callers/wrappers can retry; preserve non-throwing contract.
                this.pendingCleanups.set(actorName, method);
                const err = error instanceof Error ? error : new Error(String(error));
                if (this.onReleaseError) {
                    this.onReleaseError(err, actorRef);
                }
            } finally {
                inFlightRelease = null;
            }
        };

        return {
            CdpEndpoint: cdpEndpoint,
            ViewerUrl: viewerUrl,
            IsReleased: (): boolean => released,
            Release: async (): Promise<void> => {
                if (released) {
                    return;
                }
                if (inFlightRelease) {
                    return inFlightRelease;
                }
                inFlightRelease = runRelease();
                return inFlightRelease;
            },
        };
    }

    /**
     * Starts a loopback HTTP+WebSocket proxy on `127.0.0.1:0` that injects the Substrate
     * `ate-target-actor` header on every CDP discovery and WebSocket upgrade request forwarded to
     * `ateRouterBaseUrl`, rewriting `webSocketDebuggerUrl` back to the local proxy port.
     */
    private async startRouterCdpProxy(actorRef: string): Promise<{ server: http.Server; endpoint: string }> {
        const routerUrl = new URL(this.ateRouterBaseUrl);
        const isHttps = routerUrl.protocol === 'https:';
        const upstreamPort = routerUrl.port ? Number(routerUrl.port) : isHttps ? 443 : 80;
        const upstreamHost = routerUrl.hostname;
        const routerBasePath = routerUrl.pathname.replace(/\/+$/, '');

        const server = http.createServer((req, res) => {
            const reqPath = req.url ?? '/';
            const fullPath = `${routerBasePath}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;
            const forwardHeaders: http.OutgoingHttpHeaders = {
                ...req.headers,
                host: routerUrl.host,
                'ate-target-actor': actorRef,
            };
            delete forwardHeaders['accept-encoding'];

            const transport = isHttps ? https : http;
            const upstreamReq = transport.request(
                {
                    hostname: upstreamHost,
                    port: upstreamPort,
                    path: fullPath,
                    method: req.method,
                    headers: forwardHeaders,
                },
                (upstreamRes) => {
                    const chunks: Buffer[] = [];
                    upstreamRes.on('data', (chunk: Buffer) => chunks.push(chunk));
                    upstreamRes.on('end', () => {
                        const addr = server.address();
                        const localPort = typeof addr === 'object' && addr ? addr.port : 0;
                        let bodyBuf = Buffer.concat(chunks);
                        const contentType = String(upstreamRes.headers['content-type'] ?? '');
                        if (contentType.includes('application/json') || reqPath.startsWith('/json')) {
                            const rewritten = this.rewriteDevToolsJsonUrls(bodyBuf.toString('utf8'), localPort);
                            bodyBuf = Buffer.from(rewritten, 'utf8');
                        }
                        const outHeaders: http.OutgoingHttpHeaders = { ...upstreamRes.headers };
                        delete outHeaders['transfer-encoding'];
                        outHeaders['content-length'] = String(bodyBuf.length);
                        res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
                        res.end(bodyBuf);
                    });
                },
            );
            upstreamReq.on('error', (err) => {
                if (!res.headersSent) {
                    res.writeHead(502, { 'Content-Type': 'text/plain' });
                }
                res.end(`Substrate CDP proxy upstream error: ${err.message}`);
            });
            req.pipe(upstreamReq);
        });

        const proxySockets = new Set<net.Socket>();
        server.on('connection', (sock) => {
            proxySockets.add(sock);
            sock.on('close', () => proxySockets.delete(sock));
        });

        server.on('upgrade', (req, clientSocket, head) => {
            const reqPath = req.url ?? '/';
            const fullPath = `${routerBasePath}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;
            const upstreamSocket = net.connect(upstreamPort, upstreamHost, () => {
                const headerLines: string[] = [`${req.method ?? 'GET'} ${fullPath} HTTP/1.1`];
                for (let i = 0; i < req.rawHeaders.length; i += 2) {
                    const name = req.rawHeaders[i];
                    const value = req.rawHeaders[i + 1];
                    const lower = name.toLowerCase();
                    if (lower === 'host' || lower === 'ate-target-actor') {
                        continue;
                    }
                    headerLines.push(`${name}: ${value}`);
                }
                headerLines.push(`Host: ${routerUrl.host}`);
                headerLines.push(`ate-target-actor: ${actorRef}`);
                headerLines.push('', '');
                upstreamSocket.write(headerLines.join('\r\n'));
                if (head.length > 0) {
                    upstreamSocket.write(head);
                }
                upstreamSocket.pipe(clientSocket);
                clientSocket.pipe(upstreamSocket);
            });
            upstreamSocket.on('error', () => {
                clientSocket.destroy();
            });
            clientSocket.on('error', () => {
                upstreamSocket.destroy();
            });
            clientSocket.on('close', () => {
                upstreamSocket.destroy();
            });
            upstreamSocket.on('close', () => {
                clientSocket.destroy();
            });
        });

        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                server.removeListener('error', reject);
                resolve();
            });
        });
        server.unref();
        this.activeProxies.set(server, proxySockets);

        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        return { server, endpoint: `http://127.0.0.1:${port}` };
    }

    private rewriteDevToolsJsonUrls(rawJson: string, localPort: number): string {
        if (localPort <= 0) {
            return rawJson;
        }
        return rawJson.replace(/wss?:\/\/[^"'\s/]+/gi, `ws://127.0.0.1:${localPort}`);
    }

    private async closeProxyServer(server: http.Server): Promise<void> {
        const sockets = this.activeProxies.get(server);
        this.activeProxies.delete(server);
        if (sockets) {
            for (const sock of sockets) {
                sock.destroy();
            }
            sockets.clear();
        }
        server.closeAllConnections();
        await new Promise<void>((resolve) => {
            server.close(() => resolve());
        });
    }

    private scheduleIdleReclamation(actorName: string): void {
        this.cancelIdleTimer(actorName);
        const timer = setTimeout(() => {
            this.idleTimers.delete(actorName);
            void this.rpc('DeleteActor', { actor: { atespace: this.atespace, name: actorName } }, true).catch(() => {
                this.pendingCleanups.set(actorName, 'DeleteActor');
            });
        }, this.warmIdleTtlSeconds * 1000);
        timer.unref();
        this.idleTimers.set(actorName, timer);
    }

    private cancelIdleTimer(actorName: string): void {
        const existing = this.idleTimers.get(actorName);
        if (existing) {
            clearTimeout(existing);
            this.idleTimers.delete(actorName);
        }
    }

    private normalizeActorName(raw: string): string {
        const safe = raw
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '');
        const needsHash = safe !== raw.toLowerCase() || safe.length > MAX_DNS_LABEL_LENGTH - 3 || safe.length === 0;
        if (!needsHash) {
            return `br-${safe}`;
        }
        const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, HASH_SUFFIX_LENGTH);
        const maxSlug = MAX_DNS_LABEL_LENGTH - 3 - 1 - HASH_SUFFIX_LENGTH;
        const truncated = safe.slice(0, maxSlug).replace(/-+$/g, '') || 'session';
        return `br-${truncated}-${hash}`;
    }

    private async rpc(
        method: string,
        body: Record<string, unknown>,
        allowNotFound = false,
    ): Promise<Record<string, unknown> | null> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.ateApiToken) {
            headers['Authorization'] = `Bearer ${this.ateApiToken}`;
        }
        const res = await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/${method}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        if (allowNotFound && res.status === 404) {
            return null;
        }
        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(`Substrate ${method} failed (${res.status}): ${detail}`);
        }
        const text = await res.text();
        return text ? (JSON.parse(text) as Record<string, unknown>) : {};
    }
}
