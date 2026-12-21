import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {
    ChromeContainerAcquireOptions,
    ChromeContainerHandle,
    IChromeContainerRunner,
} from './chrome-container-runner';

/** Default warm idle TTL in seconds before a suspended Chromium actor is reclaimed. */
const DEFAULT_WARM_IDLE_TTL_SECONDS = 300;
/** Default Chromium DevTools port inside the actor workload. */
const DEFAULT_CDP_ACTOR_PORT = 9222;
/**
 * Default actor DNS suffix used in outer HTTP `CONNECT <actor>.<atespace>.<suffix>:<port>`
 * authorities matching upstream `atenet-router` (`cmd/atenet/internal/router/ingress/ingress_test.go`).
 */
const DEFAULT_ACTOR_DNS_SUFFIX = 'actors.resources.substrate.ate.dev';
/** Max DNS-1123 actor name length. */
const MAX_DNS_LABEL_LENGTH = 63;
/** Short SHA-256 hex digest length for collision-resistant actor names. */
const HASH_SUFFIX_LENGTH = 8;

/**
 * How CDP traffic reaches the Chromium actor behind `atenet-router`:
 * - `'router-proxy'`: starts a lightweight loopback HTTP+WebSocket proxy on `127.0.0.1:0` that
 *   injects the pinned Substrate router header (`ate-target-actor: <atespace>/<actor>`) on every
 *   DevTools discovery (`GET /json/version`, `/json/list`) and WebSocket `Upgrade` request
 *   (TLS-aware for `https://` routers, and supporting HTTP `CONNECT` tunneling via
 *   `useConnectTunnel: true` for non-default actor port `9222` per upstream `atenet-router` docs),
 *   rewriting `webSocketDebuggerUrl` back to the local proxy so unmodified Playwright
 *   `connectOverCDP(endpoint)` attaches cleanly.
 * - `'gateway-path'`: returns a path-addressed WebSocket URL
 *   (`${wsBase}/devtools/browser/${atespace}/${actorName}`) for deployments where an external
 *   ingress/gateway translates the path into `ate-target-actor` and DevTools WebSocket discovery.
 */
export type SubstrateCdpRoutingMode = 'router-proxy' | 'gateway-path';

/**
 * TLS / mTLS transport credentials for authenticating against pinned upstream `atenet-router`
 * HTTPS (`:443`) and CONNECT TLS (`:8444`) listeners (which require SPIFFE client certificates).
 */
export interface SubstrateRouterTlsOptions {
    /** PEM-encoded CA trust bundle for verifying the router's serving certificate (`servicedns.podcert.ate.dev/identity`). */
    caCertPem?: string | Buffer;
    /** PEM-encoded SPIFFE client certificate chain presented to `atenet-router` for mTLS authentication. */
    clientCertPem?: string | Buffer;
    /** PEM-encoded private key corresponding to `clientCertPem`. */
    clientKeyPem?: string | Buffer;
    /** Optional TLS SNI server name override (e.g. `atenet-router.ate-system.svc`). */
    servername?: string;
    /** Whether to reject untrusted router server certificates. Defaults to `true`. */
    rejectUnauthorized?: boolean;
}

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
     * Defaults to `'router-proxy'`.
     */
    cdpRoutingMode?: SubstrateCdpRoutingMode;
    /**
     * When `true` in `'router-proxy'` mode, opens an HTTP `CONNECT <actor>.<atespace>.<actorDnsSuffix>:<cdpActorPort>`
     * tunnel to `connectRouterBaseUrl` (or `ateRouterBaseUrl`) carrying `ate-target-actor: <atespace>/<actor>`
     * on the outer `CONNECT` request (matching upstream `atenet-router` non-default actor port routing for `:9222`),
     * while sending Chromium-compatible `Host: 127.0.0.1:<cdpActorPort>` inside the tunnel so Chromium's
     * DevTools HTTP handler accepts both `/json/version` discovery and WebSocket upgrade requests.
     * Defaults to `false` (direct HTTP/WS forwarding when the router/sidecar targets port `9222` directly).
     */
    useConnectTunnel?: boolean;
    /** Optional dedicated `atenet-router` CONNECT listener URL (`--port-connect-tls`). Defaults to `ateRouterBaseUrl`. */
    connectRouterBaseUrl?: string;
    /** Actor DNS suffix for outer CONNECT authority (`<actor>.<atespace>.<suffix>:<port>`). Defaults to `'actors.resources.substrate.ate.dev'`. */
    actorDnsSuffix?: string;
    /** Target Chromium DevTools port inside the actor when `useConnectTunnel` is enabled. Defaults to `9222`. */
    cdpActorPort?: number;
    /** Optional TLS/mTLS client-certificate configuration for direct `atenet-router` `:443` / `:8444` CONNECT authentication. */
    routerTls?: SubstrateRouterTlsOptions;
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
 * Lifecycle guarantees:
 * - Proxy startup is wrapped inside acquisition compensation: if `ResumeActor` or local proxy
 *   initialization fails after creating a new actor, compensating `DeleteActor` cleans up the
 *   newly created actor (preserving pre-existing durable actors).
 * - `Release()` is single-flight and retryable (`IsReleased()` becomes `true` only after confirmed
 *   remote success or 404).
 * - Warm-idle TTL reclamation is generation-fenced and serialized per actor against `Acquire()`
 *   so an already-started TTL deletion can never complete after reacquisition and destroy an
 *   active browser session.
 */
export class SubstrateChromeContainerRunner implements IChromeContainerRunner {
    private readonly ateApiBaseUrl: string;
    private readonly ateApiToken: string | undefined;
    private readonly ateRouterBaseUrl: string;
    private readonly cdpRoutingMode: SubstrateCdpRoutingMode;
    private readonly useConnectTunnel: boolean;
    private readonly connectRouterBaseUrl: string;
    private readonly actorDnsSuffix: string;
    private readonly cdpActorPort: number;
    private readonly routerTls?: SubstrateRouterTlsOptions;
    private readonly atespace: string;
    private readonly actorTemplateAtespace: string;
    private readonly actorTemplateName: string;
    private readonly viewerBaseUrl: string;
    private readonly suspendOnRelease: boolean;
    private readonly warmIdleTtlSeconds: number;
    private readonly onReleaseError?: (error: Error, actorRef: string) => void;
    private readonly fetchImpl: typeof fetch;
    private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly actorGenerations = new Map<string, number>();
    private readonly actorQueues = new Map<string, Promise<void>>();
    private readonly pendingCleanups = new Map<string, { Method: 'SuspendActor' | 'DeleteActor'; Generation: number }>();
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
        this.useConnectTunnel = options.useConnectTunnel ?? false;
        this.connectRouterBaseUrl = (options.connectRouterBaseUrl ?? this.ateRouterBaseUrl).replace(/\/+$/, '');
        this.actorDnsSuffix = (options.actorDnsSuffix ?? DEFAULT_ACTOR_DNS_SUFFIX).replace(/^\.+|\.+$/g, '');
        this.cdpActorPort = options.cdpActorPort ?? DEFAULT_CDP_ACTOR_PORT;
        const envCa = process.env.SUBSTRATE_ROUTER_CA_CERT;
        const envCert = process.env.SUBSTRATE_ROUTER_CLIENT_CERT;
        const envKey = process.env.SUBSTRATE_ROUTER_CLIENT_KEY;
        const envServername = process.env.SUBSTRATE_ROUTER_SERVERNAME;
        if (options.routerTls || envCa || envCert || envKey || envServername) {
            this.routerTls = {
                caCertPem: options.routerTls?.caCertPem ?? envCa,
                clientCertPem: options.routerTls?.clientCertPem ?? envCert,
                clientKeyPem: options.routerTls?.clientKeyPem ?? envKey,
                servername: options.routerTls?.servername ?? envServername,
                rejectUnauthorized: options.routerTls?.rejectUnauthorized ?? true,
            };
        }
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
        return Array.from(this.pendingCleanups.entries()).map(([ActorName, entry]) => ({
            ActorName,
            Method: entry.Method,
        }));
    }

    /**
     * Retries any failed `SuspendActor`/`DeleteActor` cleanups whose actor generation has NOT
     * advanced (reacquired actors retire stale cleanup records automatically).
     */
    public async ReconcilePendingCleanups(): Promise<{ Reconciled: string[]; Remaining: string[] }> {
        const reconciled: string[] = [];
        for (const [actorName, entry] of Array.from(this.pendingCleanups.entries())) {
            await this.serializeActorOp(actorName, async () => {
                const currentGen = this.actorGenerations.get(actorName) ?? 0;
                if (currentGen > entry.Generation) {
                    this.pendingCleanups.delete(actorName);
                    return;
                }
                try {
                    await this.rpc(entry.Method, { actor: { atespace: this.atespace, name: actorName } }, true);
                    this.pendingCleanups.delete(actorName);
                    reconciled.push(actorName);
                } catch {
                    // Keep recorded for next reconciliation pass.
                }
            });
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

        // Cancel any pending idle timer immediately and advance generation BEFORE waiting in queue
        // so any not-yet-started queued TTL reclamation sees the newer generation and aborts.
        this.cancelIdleTimer(actorName);
        const generation = (this.actorGenerations.get(actorName) ?? 0) + 1;
        this.actorGenerations.set(actorName, generation);

        // Serialize against any already-in-flight TTL deletion or release on the same actor so
        // an in-flight deletion finishes BEFORE we call GetActor/CreateActor/ResumeActor.
        const acquired = await this.serializeActorOp(actorName, async () => {
            let createdInThisAttempt = false;
            let proxyServer: http.Server | null = null;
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

                // 3. Start local CDP routing proxy INSIDE compensation boundary so invalid router
                //    configuration or bind failures clean up newly created actors cleanly.
                let cdpEndpoint: string;
                if (this.cdpRoutingMode === 'router-proxy') {
                    const started = await this.startRouterCdpProxy(actorName, actorRef);
                    proxyServer = started.server;
                    cdpEndpoint = started.endpoint;
                } else {
                    const wsBase = this.ateRouterBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
                    cdpEndpoint = `${wsBase}/devtools/browser/${this.atespace}/${actorName}`;
                }

                // Retire any stale failed-cleanup record now that the actor is active under `generation`.
                this.pendingCleanups.delete(actorName);
                return { cdpEndpoint, proxyServer };
            } catch (error) {
                if (proxyServer) {
                    await this.closeProxyServer(proxyServer);
                }
                if (createdInThisAttempt) {
                    try {
                        await this.rpc('DeleteActor', { actor: { atespace: this.atespace, name: actorName } }, true);
                    } catch {
                        this.pendingCleanups.set(actorName, { Method: 'DeleteActor', Generation: generation });
                    }
                }
                throw error;
            }
        });

        let proxyServer: http.Server | null = acquired.proxyServer;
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
                await this.serializeActorOp(actorName, async () => {
                    // Do not tear down an actor that has already been reacquired by a newer generation.
                    if ((this.actorGenerations.get(actorName) ?? 0) !== generation) {
                        released = true;
                        return;
                    }
                    await this.rpc(method, { actor: { atespace: this.atespace, name: actorName } }, true);
                    this.pendingCleanups.delete(actorName);
                    released = true;
                    if (suspendOnRelease && this.warmIdleTtlSeconds > 0) {
                        this.scheduleIdleReclamation(actorName, generation);
                    }
                });
            } catch (error) {
                // Keep `released = false` so callers/wrappers can retry; preserve non-throwing contract.
                this.pendingCleanups.set(actorName, { Method: method, Generation: generation });
                const err = error instanceof Error ? error : new Error(String(error));
                if (this.onReleaseError) {
                    this.onReleaseError(err, actorRef);
                }
            } finally {
                inFlightRelease = null;
            }
        };

        return {
            CdpEndpoint: acquired.cdpEndpoint,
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

    /** Serializes acquisition, release, and idle-reclamation operations per actor name. */
    private serializeActorOp<T>(actorName: string, op: () => Promise<T>): Promise<T> {
        const previous = this.actorQueues.get(actorName) ?? Promise.resolve();
        const result = previous.catch(() => undefined).then(op);
        const tail = result.then(
            () => undefined,
            () => undefined,
        );
        this.actorQueues.set(actorName, tail);
        void tail.finally(() => {
            if (this.actorQueues.get(actorName) === tail) {
                this.actorQueues.delete(actorName);
            }
        });
        return result;
    }

    /**
     * Opens a TCP or TLS socket to `ateRouterBaseUrl`, optionally establishing an HTTP `CONNECT`
     * tunnel to `actor-upstream:<cdpActorPort>` with `ate-target-actor` on the outer `CONNECT`
     * request for non-default actor ports (`:9222`).
     */
    private openUpstreamSocket(
        routerUrl: URL,
        actorName: string,
        actorRef: string,
        onConnected: (socket: net.Socket) => void,
        onError: (err: Error) => void,
    ): void {
        const isHttps = routerUrl.protocol === 'https:';
        const upstreamPort = routerUrl.port ? Number(routerUrl.port) : isHttps ? 443 : 80;
        const upstreamHost = routerUrl.hostname;

        const baseSocket: net.Socket = isHttps
            ? tls.connect({
                  host: upstreamHost,
                  port: upstreamPort,
                  servername: this.routerTls?.servername ?? upstreamHost,
                  ...(this.routerTls?.caCertPem ? { ca: this.routerTls.caCertPem } : {}),
                  ...(this.routerTls?.clientCertPem ? { cert: this.routerTls.clientCertPem } : {}),
                  ...(this.routerTls?.clientKeyPem ? { key: this.routerTls.clientKeyPem } : {}),
                  ...(this.routerTls?.rejectUnauthorized !== undefined
                      ? { rejectUnauthorized: this.routerTls.rejectUnauthorized }
                      : {}),
              })
            : net.connect(upstreamPort, upstreamHost);

        baseSocket.once('error', onError);

        const connectEvent = isHttps ? 'secureConnect' : 'connect';
        baseSocket.once(connectEvent, () => {
            if (!this.useConnectTunnel) {
                baseSocket.removeListener('error', onError);
                onConnected(baseSocket);
                return;
            }

            // Establish HTTP CONNECT tunnel to Chromium's non-default port inside the actor using
            // the pinned upstream atenet-router actor DNS authority (`<actor>.<atespace>.<suffix>:<port>`).
            const authority = `${actorName}.${this.atespace}.${this.actorDnsSuffix}:${this.cdpActorPort}`;
            const connectReq =
                `CONNECT ${authority} HTTP/1.1\r\n` +
                `Host: ${authority}\r\n` +
                `ate-target-actor: ${actorRef}\r\n\r\n`;
            baseSocket.write(connectReq);

            let headerBuf = Buffer.alloc(0);
            const onData = (chunk: Buffer): void => {
                headerBuf = Buffer.concat([headerBuf, chunk]);
                const sepIdx = headerBuf.indexOf('\r\n\r\n');
                if (sepIdx < 0) {
                    return;
                }
                baseSocket.removeListener('data', onData);
                const statusLine = headerBuf.subarray(0, sepIdx).toString('utf8').split('\r\n')[0] ?? '';
                if (!/^HTTP\/1\.[01]\s+200\b/.test(statusLine)) {
                    baseSocket.destroy();
                    onError(new Error(`Substrate router CONNECT tunnel rejected: ${statusLine}`));
                    return;
                }
                const remainder = headerBuf.subarray(sepIdx + 4);
                baseSocket.removeListener('error', onError);
                if (remainder.length > 0) {
                    baseSocket.unshift(remainder);
                }
                onConnected(baseSocket);
            };
            baseSocket.on('data', onData);
        });
    }

    /**
     * Starts a loopback HTTP+WebSocket proxy on `127.0.0.1:0` that injects the Substrate
     * `ate-target-actor` header on every CDP discovery and WebSocket upgrade request forwarded to
     * `ateRouterBaseUrl` (TLS-aware for `https://`, optional HTTP `CONNECT` tunnel for `:9222`),
     * rewriting `webSocketDebuggerUrl` back to the local proxy port.
     */
    private async startRouterCdpProxy(
        actorName: string,
        actorRef: string,
    ): Promise<{ server: http.Server; endpoint: string }> {
        const effectiveRouterBase = this.useConnectTunnel ? this.connectRouterBaseUrl : this.ateRouterBaseUrl;
        const routerUrl = new URL(effectiveRouterBase);
        if (routerUrl.protocol !== 'http:' && routerUrl.protocol !== 'https:') {
            throw new Error(`Unsupported Substrate router protocol '${routerUrl.protocol}' in '${effectiveRouterBase}'.`);
        }
        const isHttps = routerUrl.protocol === 'https:';
        const upstreamPort = routerUrl.port ? Number(routerUrl.port) : isHttps ? 443 : 80;
        const upstreamHost = routerUrl.hostname;
        const routerBasePath = routerUrl.pathname.replace(/\/+$/, '');
        // Chromium's DevTools HTTP handler rejects non-IP, non-localhost Host headers on both
        // `/json/version` discovery and WebSocket upgrades (devtools_http_handler.cc:503).
        const innerCdpHost = `127.0.0.1:${this.cdpActorPort}`;

        const server = http.createServer((req, res) => {
            const reqPath = req.url ?? '/';
            const fullPath = this.useConnectTunnel
                ? reqPath
                : `${routerBasePath}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;
            const forwardHeaders: http.OutgoingHttpHeaders = {
                ...req.headers,
                host: this.useConnectTunnel ? innerCdpHost : routerUrl.host,
                'ate-target-actor': actorRef,
            };
            delete forwardHeaders['accept-encoding'];

            const handleUpstreamResponse = (upstreamRes: http.IncomingMessage): void => {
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
            };

            if (this.useConnectTunnel) {
                this.openUpstreamSocket(
                    routerUrl,
                    actorName,
                    actorRef,
                    (tunnelSocket) => {
                        const upstreamReq = http.request(
                            {
                                createConnection: () => tunnelSocket,
                                path: fullPath,
                                method: req.method,
                                headers: forwardHeaders,
                            },
                            handleUpstreamResponse,
                        );
                        upstreamReq.on('error', (err) => {
                            if (!res.headersSent) {
                                res.writeHead(502, { 'Content-Type': 'text/plain' });
                            }
                            res.end(`Substrate CDP proxy tunnel error: ${err.message}`);
                        });
                        req.pipe(upstreamReq);
                    },
                    (err) => {
                        if (!res.headersSent) {
                            res.writeHead(502, { 'Content-Type': 'text/plain' });
                        }
                        res.end(`Substrate CDP proxy CONNECT error: ${err.message}`);
                    },
                );
                return;
            }

            const upstreamReq = isHttps
                ? https.request(
                      {
                          hostname: upstreamHost,
                          port: upstreamPort,
                          path: fullPath,
                          method: req.method,
                          headers: forwardHeaders,
                          servername: this.routerTls?.servername ?? upstreamHost,
                          ...(this.routerTls?.caCertPem ? { ca: this.routerTls.caCertPem } : {}),
                          ...(this.routerTls?.clientCertPem ? { cert: this.routerTls.clientCertPem } : {}),
                          ...(this.routerTls?.clientKeyPem ? { key: this.routerTls.clientKeyPem } : {}),
                          ...(this.routerTls?.rejectUnauthorized !== undefined
                              ? { rejectUnauthorized: this.routerTls.rejectUnauthorized }
                              : {}),
                      },
                      handleUpstreamResponse,
                  )
                : http.request(
                      {
                          hostname: upstreamHost,
                          port: upstreamPort,
                          path: fullPath,
                          method: req.method,
                          headers: forwardHeaders,
                      },
                      handleUpstreamResponse,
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
            const fullPath = this.useConnectTunnel
                ? reqPath
                : `${routerBasePath}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;

            this.openUpstreamSocket(
                routerUrl,
                actorName,
                actorRef,
                (upstreamSocket) => {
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
                    headerLines.push(`Host: ${this.useConnectTunnel ? innerCdpHost : routerUrl.host}`);
                    headerLines.push(`ate-target-actor: ${actorRef}`);
                    headerLines.push('', '');
                    upstreamSocket.write(headerLines.join('\r\n'));
                    if (head.length > 0) {
                        upstreamSocket.write(head);
                    }
                    upstreamSocket.pipe(clientSocket);
                    clientSocket.pipe(upstreamSocket);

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
                },
                () => {
                    clientSocket.destroy();
                },
            );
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

    private scheduleIdleReclamation(actorName: string, expectedGeneration: number): void {
        this.cancelIdleTimer(actorName);
        const timer = setTimeout(() => {
            this.idleTimers.delete(actorName);
            void this.serializeActorOp(actorName, async () => {
                // Generation check INSIDE the serialized actor slot ensures an already-queued or
                // delayed reclamation NEVER deletes an actor reacquired under a newer generation.
                if ((this.actorGenerations.get(actorName) ?? 0) !== expectedGeneration) {
                    return;
                }
                try {
                    await this.rpc('DeleteActor', { actor: { atespace: this.atespace, name: actorName } }, true);
                } catch {
                    this.pendingCleanups.set(actorName, { Method: 'DeleteActor', Generation: expectedGeneration });
                }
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
