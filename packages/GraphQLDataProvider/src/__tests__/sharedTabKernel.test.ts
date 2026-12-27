/**
 * Comprehensive unit, stress, failover, fallback, and BEFORE-vs-AFTER benchmark suite for the
 * Wave 6B Multi-Tab SharedWorker & Cache Multiplexing Kernel
 * ({@link SharedTabKernelClient}, {@link SharedTabKernelHost}, {@link SharedTabKernelStorageProvider},
 * and {@link GraphQLDataProvider} integration).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    CacheCategory,
    EntityInfo,
    getGraphQLTypeNameBase,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    Metadata,
    type RunViewParams,
} from '@memberjunction/core';
import { GetGlobalObjectStore, MJGlobal, MJEventType, UUIDsEqual } from '@memberjunction/global';
import type { BaseEntityEvent } from '@memberjunction/core';
import {
    GraphQLDataProvider,
    GraphQLProviderConfigData,
} from '../graphQLDataProvider';
import { SharedTabKernelStorageProvider } from '../SharedTabKernelStorageProvider';
import {
    SharedTabKernelHost,
} from '../SharedTabKernelHost';
import {
    PostKernelHostMessage,
    PostKernelClientMessage,
    WrapNativeMessagePortForKernel,
    type KernelRunViewAcquireAckMessage,
} from '../SharedTabKernelProtocol';
import {
    SharedTabKernelClient,
    CloneKernelValue,
    type KernelPortMessageEventLike,
    type KernelWsClientConfig,
    type KernelWsClientLike,
    type KernelWsSink,
    type KernelWsSubscribePayload,
    type SharedTabKernelEnvironment,
    type TabKernelWorkerLike,
    type TabPortLike,
} from '../index';
import type {
    BroadcastChannelLike,
    MessageEventLike,
    TabInvalidationMessage,
    WebLocksLike,
} from '../ClientTabInvalidationMultiplexer';
import { COLUMNAR_OMITTED_SENTINEL } from '../columnarWireFormat';
import { GraphQLWire } from './support/graphQLWire';
import { FakeCreateClient, GraphQLWsWire } from './support/graphQLWs';
import {
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

// Fallback leaders open a direct provider socket outside the host's injected WS factory.
vi.mock('graphql-ws', () => ({
    createClient: (options: Parameters<typeof FakeCreateClient>[0]) => FakeCreateClient(options),
}));

// ── Test Fakes: MessageChannel Port Pairs, WebSocket Client, Storage & Fallback Hubs ──

class FakeTabPort implements TabPortLike {
    public Peer: FakeTabPort | null = null;
    public IsClosed = false;
    public OnMessage: ((ev: KernelPortMessageEventLike) => void) | null = null;
    private _listeners = new Set<(ev: KernelPortMessageEventLike) => void>();
    private _started = false;
    private _queue: unknown[] = [];

    public Start(): void {
        if (this._started) return;
        this._started = true;
        while (this._queue.length > 0 && !this.IsClosed) {
            const msg = this._queue.shift();
            this.deliverNow(msg);
        }
    }

    public Close(): void {
        this.IsClosed = true;
        this._listeners.clear();
        this.OnMessage = null;
        this._queue = [];
    }

    public PostMessage(message: unknown): void {
        if (this.IsClosed || !this.Peer || this.Peer.IsClosed) {
            return;
        }
        const cloned = CloneKernelValue(message);
        const target = this.Peer;
        queueMicrotask(() => {
            if (!target.IsClosed) {
                target.receive(cloned);
            }
        });
    }

    public AddEventListener(type: string, listener: (ev: KernelPortMessageEventLike) => void): void {
        if (type === 'message') {
            this._listeners.add(listener);
        }
    }

    public RemoveEventListener(type: string, listener: (ev: KernelPortMessageEventLike) => void): void {
        if (type === 'message') {
            this._listeners.delete(listener);
        }
    }

    private receive(data: unknown): void {
        if (!this._started && this._listeners.size === 0 && !this.OnMessage) {
            this._queue.push(data);
            return;
        }
        this._started = true;
        this.deliverNow(data);
    }

    private deliverNow(data: unknown): void {
        const event: KernelPortMessageEventLike = { Data: data };
        this.OnMessage?.(event);
        for (const listener of Array.from(this._listeners)) {
            listener(event);
        }
    }
}

function createPortPair(): { ClientPort: FakeTabPort; HostPort: FakeTabPort } {
    const clientPort = new FakeTabPort();
    const hostPort = new FakeTabPort();
    clientPort.Peer = hostPort;
    hostPort.Peer = clientPort;
    return { ClientPort: clientPort, HostPort: hostPort };
}

interface ActiveFakeWsSubscription {
    Id: number;
    Payload: KernelWsSubscribePayload;
    Sink: KernelWsSink;
    Disposed: boolean;
}

class FakeKernelWsClient implements KernelWsClientLike {
    public readonly ClientIndex: number;
    public Disposed = false;
    public Terminated = false;
    public ActiveSubscriptions = new Map<number, ActiveFakeWsSubscription>();
    private _eventListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    private _nextSubId = 1;

    constructor(
        public readonly Config: KernelWsClientConfig,
        private readonly _registry: FakeWsServerRegistry
    ) {
        this.ClientIndex = _registry.RegisterClient(this);
        queueMicrotask(() => {
            if (!this.Disposed) {
                this.EmitEvent('connected', {}, {}, false);
            }
        });
    }

    public On(event: 'connected' | 'closed' | 'ping' | 'pong', listener: (...args: unknown[]) => void): () => void {
        let set = this._eventListeners.get(event);
        if (!set) {
            set = new Set();
            this._eventListeners.set(event, set);
        }
        set.add(listener);
        return () => set?.delete(listener);
    }

    public EmitEvent(event: 'connected' | 'closed' | 'ping' | 'pong', ...args: unknown[]): void {
        const set = this._eventListeners.get(event);
        if (!set) return;
        for (const listener of Array.from(set)) {
            listener(...args);
        }
    }

    public Subscribe(payload: KernelWsSubscribePayload, sink: KernelWsSink): () => void {
        const id = this._nextSubId++;
        const entry: ActiveFakeWsSubscription = { Id: id, Payload: payload, Sink: sink, Disposed: false };
        this.ActiveSubscriptions.set(id, entry);
        return () => {
            entry.Disposed = true;
            this.ActiveSubscriptions.delete(id);
        };
    }

    public Dispose(): void {
        this.Disposed = true;
        this.ActiveSubscriptions.clear();
        this._registry.OnClientDisposed(this);
    }

    public Terminate(): void {
        this.Terminated = true;
        this.EmitEvent('closed', { code: 4499 });
    }
}

class FakeWsServerRegistry {
    public CreatedClients: FakeKernelWsClient[] = [];
    public ActiveClients = new Set<FakeKernelWsClient>();

    public CreateFactory(): (config: KernelWsClientConfig) => KernelWsClientLike {
        return (config: KernelWsClientConfig) => {
            const client = new FakeKernelWsClient(config, this);
            return client;
        };
    }

    public RegisterClient(client: FakeKernelWsClient): number {
        this.CreatedClients.push(client);
        this.ActiveClients.add(client);
        return this.CreatedClients.length - 1;
    }

    public OnClientDisposed(client: FakeKernelWsClient): void {
        this.ActiveClients.delete(client);
    }

    public GetLatestClient(): FakeKernelWsClient | undefined {
        return this.CreatedClients[this.CreatedClients.length - 1];
    }

    public PushStatusUpdate(sessionId: string, message: string, date: string = new Date().toISOString()): number {
        let delivered = 0;
        for (const client of this.ActiveClients) {
            for (const sub of client.ActiveSubscriptions.values()) {
                if (
                    sub.Payload.Query.includes('statusUpdates') &&
                    sub.Payload.Variables?.sessionId === sessionId
                ) {
                    sub.Sink.Next({
                        data: {
                            statusUpdates: {
                                date,
                                message,
                                sessionId,
                            },
                        },
                    });
                    delivered++;
                }
            }
        }
        return delivered;
    }

    public PushCacheInvalidation(event: {
        EntityName: string;
        PrimaryKeyValues: string;
        Action: string;
        SourceServerID: string;
        Timestamp: string;
        OriginSessionID?: string;
        Sequence?: number;
    }): number {
        let delivered = 0;
        for (const client of this.ActiveClients) {
            for (const sub of client.ActiveSubscriptions.values()) {
                if (sub.Payload.Query.includes('cacheInvalidation')) {
                    sub.Sink.Next({
                        data: {
                            cacheInvalidation: event,
                        },
                    });
                    delivered++;
                }
            }
        }
        return delivered;
    }

    public PushTaskGraphFrame(parentTaskId: string, frame: Record<string, unknown>): number {
        let delivered = 0;
        for (const client of this.ActiveClients) {
            for (const sub of client.ActiveSubscriptions.values()) {
                if (
                    sub.Payload.Query.includes('taskGraphFrames') &&
                    sub.Payload.Variables?.parentTaskId === parentTaskId
                ) {
                    sub.Sink.Next({
                        data: {
                            taskGraphFrames: frame,
                        },
                    });
                    delivered++;
                }
            }
        }
        return delivered;
    }

    public TriggerJwtExpiredError(): number {
        let triggered = 0;
        for (const client of this.ActiveClients) {
            for (const sub of Array.from(client.ActiveSubscriptions.values())) {
                const err = new Error('JWT_EXPIRED: token has expired') as Error & {
                    extensions?: { code?: string };
                };
                err.extensions = { code: 'JWT_EXPIRED' };
                sub.Sink.Error(err);
                triggered++;
            }
        }
        return triggered;
    }
}

class InstrumentedStorageProvider extends InMemoryLocalStorageProvider {
    public PhysicalReads = 0;
    public PhysicalWrites = 0;
    public PhysicalRemoves = 0;

    public override async GetItem<T = unknown>(key: string, category?: string): Promise<T | null> {
        this.PhysicalReads++;
        return super.GetItem<T>(key, category);
    }

    public override async GetItems<T = unknown>(keys: string[], category?: string): Promise<Map<string, T | null>> {
        this.PhysicalReads += keys.length > 0 ? 1 : 0;
        return super.GetItems<T>(keys, category);
    }

    public override async SetItem<T = unknown>(key: string, value: T, category?: string): Promise<void> {
        this.PhysicalWrites++;
        return super.SetItem<T>(key, value, category);
    }

    public override async Remove(key: string, category?: string): Promise<void> {
        this.PhysicalRemoves++;
        return super.Remove(key, category);
    }
}

class FakeFallbackBroadcastChannel implements BroadcastChannelLike {
    public IsClosed = false;
    public OnMessage: ((ev: MessageEventLike) => void) | null = null;
    private _listeners = new Set<(ev: MessageEventLike) => void>();

    constructor(
        public readonly Name: string,
        private readonly _hub: FakeFallbackBroadcastHub
    ) {}

    public PostMessage(message: TabInvalidationMessage): void {
        if (!this.IsClosed) {
            this._hub.Broadcast(this, message);
        }
    }

    public AddEventListener(type: string, listener: (ev: MessageEventLike) => void): void {
        if (type === 'message') {
            this._listeners.add(listener);
        }
    }

    public RemoveEventListener(type: string, listener: (ev: MessageEventLike) => void): void {
        if (type === 'message') {
            this._listeners.delete(listener);
        }
    }

    public Deliver(ev: MessageEventLike): void {
        if (this.IsClosed) return;
        this.OnMessage?.(ev);
        for (const l of this._listeners) {
            l(ev);
        }
    }

    public Close(): void {
        if (this.IsClosed) return;
        this.IsClosed = true;
        this._hub.Remove(this);
    }
}

class FakeFallbackBroadcastHub {
    private _channels = new Map<string, Set<FakeFallbackBroadcastChannel>>();

    public CreateChannel(name: string): BroadcastChannelLike {
        const ch = new FakeFallbackBroadcastChannel(name, this);
        let set = this._channels.get(name);
        if (!set) {
            set = new Set();
            this._channels.set(name, set);
        }
        set.add(ch);
        return ch;
    }

    public Broadcast(sender: FakeFallbackBroadcastChannel, message: TabInvalidationMessage): void {
        const set = this._channels.get(sender.Name);
        if (!set) return;
        const cloned = CloneKernelValue(message);
        queueMicrotask(() => {
            for (const target of set) {
                if (target !== sender && !target.IsClosed) {
                    target.Deliver({ Data: cloned });
                }
            }
        });
    }

    public Remove(channel: FakeFallbackBroadcastChannel): void {
        this._channels.get(channel.Name)?.delete(channel);
    }
}

class FakeWebLocks implements WebLocksLike {
    private _held = new Set<string>();
    private _waiters = new Map<string, Array<() => void>>();

    public Request(name: string, callback: () => Promise<void>): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const acquire = () => {
                this._held.add(name);
                Promise.resolve()
                    .then(() => callback())
                    .then(
                        () => {
                            this.release(name);
                            resolve();
                        },
                        (err) => {
                            this.release(name);
                            reject(err);
                        }
                    );
            };
            if (!this._held.has(name)) {
                acquire();
            } else {
                let q = this._waiters.get(name);
                if (!q) {
                    q = [];
                    this._waiters.set(name, q);
                }
                q.push(acquire);
            }
        });
    }

    private release(name: string): void {
        this._held.delete(name);
        const q = this._waiters.get(name);
        if (q && q.length > 0) {
            const next = q.shift()!;
            queueMicrotask(next);
        }
    }
}

async function flushMicrotasksAndTimers(ms: number = 15): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Builds an unsigned test JWT whose `exp` claim is `expSeconds` (epoch seconds). */
function makeTestJwt(expSeconds: number, subject: string): string {
    const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: subject, exp: expSeconds })}.sig`;
}

function createKernelWorkerEnv(
    host: SharedTabKernelHost,
    overrides?: Partial<SharedTabKernelEnvironment>
): SharedTabKernelEnvironment {
    return {
        CreateKernelPort: () => {
            const { ClientPort, HostPort } = createPortPair();
            host.AttachPort(HostPort);
            return ClientPort;
        },
        HeartbeatIntervalMs: 30,
        KernelHandshakeTimeoutMs: 250,
        ...overrides,
    };
}

function makeTestEntity(id: string, name: string, baseView: string, fieldNames: string[]): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseView: baseView,
        BaseTable: name.replace(/[^a-zA-Z0-9]/g, ''),
        SchemaName: '__mj',
        IncludeInAPI: true,
        AllowAllRowsAPI: true,
        Fields: fieldNames.map((fname, idx) => ({
            ID: `${id}-f-${idx}`,
            EntityID: id,
            Name: fname,
            Type: 'nvarchar',
            IsPrimaryKey: idx === 0,
            AllowsNull: idx > 0,
            AllowUpdateAPI: idx > 0,
            AutoIncrement: false,
            IsVirtual: false,
            Sequence: idx + 1,
            Status: 'Active',
        })),
    });
}

function createTestTabProvider(options: {
    sessionId: string;
    token?: string;
    wsUrl?: string;
    url?: string;
    refreshTokenFn?: () => Promise<string>;
    onAuthError?: (err: Error) => void;
    kernelEnv?: SharedTabKernelEnvironment | null;
}): WireTestGraphQLProvider {
    const provider = new WireTestGraphQLProvider(true);
    const config = new GraphQLProviderConfigData(
        options.token ?? 'token-initial',
        options.url ?? 'http://localhost:4000/graphql',
        options.wsUrl ?? 'ws://localhost:4000/graphql',
        options.refreshTokenFn ?? (async () => 'token-refreshed'),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        options.onAuthError
    );
    provider.InitForWire(config, options.sessionId);
    if (options.kernelEnv !== undefined) {
        provider.SetSharedTabKernelEnvironment(options.kernelEnv);
    }
    provider.RegisterTestEntity(
        makeTestEntity('10000000-0000-4000-8000-000000000001', 'Users', 'vwUsers', ['ID', 'Name', 'Email'])
    );
    provider.RegisterTestEntity(
        makeTestEntity('10000000-0000-4000-8000-000000000002', 'Roles', 'vwRoles', ['ID', 'Name'])
    );
    provider.RegisterTestEntity(
        makeTestEntity('10000000-0000-4000-8000-000000000003', 'Entities', 'vwEntities', ['ID', 'Name'])
    );
    return provider;
}

// ────────────────────────────────────────────────────────────────────────────
// Test Suite
// ────────────────────────────────────────────────────────────────────────────

describe('SharedTabKernel — Cross-Tab SharedWorker WS, Cache & IDB Multiplexing', () => {
    const hostsToDispose: SharedTabKernelHost[] = [];
    const providersToDispose: WireTestGraphQLProvider[] = [];

    beforeEach(() => {
        GraphQLWire.Reset();
        GraphQLWsWire.Reset();
        GraphQLDataProvider.SetSharedWorkerFactory(null);
        GraphQLDataProvider.EnableSharedTabKernel = true;
        GraphQLDataProvider.EnableMultiTabInvalidationMultiplexing = true;
    });

    afterEach(async () => {
        for (const p of providersToDispose) {
            try {
                p.DisposeWebSocketResources();
            } catch {
                // Ignore cleanup error
            }
        }
        providersToDispose.length = 0;

        for (const h of hostsToDispose) {
            try {
                h.Dispose();
            } catch {
                // Ignore cleanup error
            }
        }
        hostsToDispose.length = 0;

        GraphQLDataProvider.SetSharedWorkerFactory(null);
        ResetGraphQLProviderSingleton();
    });

    // ── 1. 10 Concurrent Tabs -> 1 Origin WebSocket ─────────────────────────

    it('multiplexes 10 concurrent tabs over 1 origin WebSocket for cacheInvalidation, PushStatusUpdates, and TaskGraphFrames', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const storage = new InstrumentedStorageProvider();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => storage,
        });
        hostsToDispose.push(host);

        const tabs: WireTestGraphQLProvider[] = [];
        const statusMessagesByTab: string[][] = [];
        const remoteInvalidationsByTab: string[][] = [];
        const graphFramesByTab: Array<Array<Record<string, unknown>>> = [];
        const subscriptions: Array<{ unsubscribe: () => void }> = [];

        const globalSub = MJGlobal.Instance.GetEventListener(false).subscribe((ev) => {
            if (ev.event === MJEventType.ComponentEvent) {
                const baseEv = ev.args as BaseEntityEvent;
                if (baseEv?.type === 'remote-invalidate') {
                    const idx = tabs.findIndex((t) => t === baseEv.provider);
                    if (idx >= 0) {
                        remoteInvalidationsByTab[idx].push(baseEv.entityName);
                    }
                }
            }
        });
        subscriptions.push(globalSub);

        try {
            for (let i = 0; i < 10; i++) {
                statusMessagesByTab.push([]);
                remoteInvalidationsByTab.push([]);
                graphFramesByTab.push([]);
                const tab = createTestTabProvider({
                    sessionId: `session-tab-${i}`,
                    kernelEnv: createKernelWorkerEnv(host),
                });
                providersToDispose.push(tab);
                tabs.push(tab);
                tab.SubscribeToCacheInvalidation();
                subscriptions.push(
                    tab.PushStatusUpdates(`session-tab-${i}`).subscribe((msg) => {
                        statusMessagesByTab[i].push(msg);
                    })
                );
            }

            // Also subscribe 3 tabs to the SAME PushStatusUpdates session and TaskGraphFrames graph
            const sharedStatusSubTab0: string[] = [];
            const sharedStatusSubTab5: string[] = [];
            subscriptions.push(
                tabs[0].PushStatusUpdates('shared-agent-session').subscribe((m) => sharedStatusSubTab0.push(m)),
                tabs[5].PushStatusUpdates('shared-agent-session').subscribe((m) => sharedStatusSubTab5.push(m)),
                tabs[0].TaskGraphFrames('graph-123').subscribe((f) => graphFramesByTab[0].push(f as unknown as Record<string, unknown>)),
                tabs[7].TaskGraphFrames('graph-123').subscribe((f) => graphFramesByTab[7].push(f as unknown as Record<string, unknown>))
            );

            await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
            await flushMicrotasksAndTimers(25);

            // Exactly ONE origin WebSocket was created for all 10 tabs combined
            expect(wsRegistry.CreatedClients).toHaveLength(1);
            expect(wsRegistry.ActiveClients.size).toBe(1);

            const stats = await tabs[0].GetSharedTabKernelStats();
            expect(stats).not.toBeNull();
            expect(stats!.ActiveTabCount).toBe(10);
            expect(stats!.WsClientCreatedCount).toBe(1);
            expect(stats!.ActiveWsClientCount).toBe(1);
            // 1 cacheInvalidation + 10 per-tab statusUpdates + 1 shared statusUpdates + 1 taskGraphFrames = 13 upstream subs on 1 socket
            expect(stats!.ActiveWsSubscriptionCount).toBe(13);

            // Route targeted per-session status updates + shared status + task graph + invalidation
            for (let i = 0; i < 10; i++) {
                wsRegistry.PushStatusUpdate(`session-tab-${i}`, `hello-tab-${i}`);
            }
            wsRegistry.PushStatusUpdate('shared-agent-session', 'shared-progress-50%');
            wsRegistry.PushTaskGraphFrame('graph-123', { kind: 'TaskCompleted', taskId: 't1', parentTaskId: 'graph-123' });
            wsRegistry.PushCacheInvalidation({
                EntityName: 'Users',
                PrimaryKeyValues: '["u-1"]',
                Action: 'Update',
                SourceServerID: 'srv-1',
                Timestamp: new Date().toISOString(),
                OriginSessionID: 'session-tab-0',
                Sequence: 101,
            });

            await flushMicrotasksAndTimers(25);

            for (let i = 0; i < 10; i++) {
                expect(statusMessagesByTab[i]).toEqual([`hello-tab-${i}`]);
                expect(tabs[i].LastCacheInvalidationSequence).toBe(101);
            }
            expect(sharedStatusSubTab0).toEqual(['shared-progress-50%']);
            expect(sharedStatusSubTab5).toEqual(['shared-progress-50%']);
            expect(graphFramesByTab[0]).toHaveLength(1);
            expect(graphFramesByTab[7]).toHaveLength(1);

            // Tab 0 originated the save so Tab 0 suppresses local duplicate dispatch; Tabs 1..9 receive it
            expect(remoteInvalidationsByTab[0]).toEqual([]);
            for (let i = 1; i < 10; i++) {
                expect(remoteInvalidationsByTab[i]).toEqual(['Users']);
            }
        } finally {
            for (const sub of subscriptions) {
                sub.unsubscribe();
            }
        }
    });

    // ── 2. Tab 1 Close, Rapid Churn & Heartbeat Drop Under Active Streaming ─

    // Real-timer churn test (heartbeats, handshake timeouts, sweeper): on loaded shared CI runners the origin
    // WS bookkeeping occasionally races (ActiveClients 0 vs 1; failed on next at be69d8c1c3 and fa4900ff80, passes
    // locally 5/5). Retry so the single-runner publish gate doesn't lose a ~80 min attempt to it.
    it('survives Tab 1 close, rapid tab churn, and abrupt dead-tab timeout with 0 dropped messages on 1 origin WS', { retry: 2 }, async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            HeartbeatTimeoutMs: 70,
            HeartbeatSweepIntervalMs: 20,
        });
        hostsToDispose.push(host);

        const tabPorts = new Map<WireTestGraphQLProvider, FakeTabPort>();
        const makeTab = (id: number, heartbeatIntervalMs: number = 25): WireTestGraphQLProvider => {
            const p = createTestTabProvider({
                sessionId: `churn-session-${id}`,
                kernelEnv: {
                    CreateKernelPort: () => {
                        const { ClientPort, HostPort } = createPortPair();
                        tabPorts.set(p, ClientPort);
                        host.AttachPort(HostPort);
                        return ClientPort;
                    },
                    HeartbeatIntervalMs: heartbeatIntervalMs,
                    KernelHandshakeTimeoutMs: 250,
                },
            });
            providersToDispose.push(p);
            return p;
        };

        const initialTabs = Array.from({ length: 6 }, (_, i) => makeTab(i + 1));
        const receivedByTab = new Map<number, string[]>();
        const subs = initialTabs.map((tab, idx) => {
            const arr: string[] = [];
            receivedByTab.set(idx + 1, arr);
            tab.SubscribeToCacheInvalidation();
            return tab.PushStatusUpdates(`churn-session-${idx + 1}`).subscribe((m) => arr.push(m));
        });

        await Promise.all(initialTabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(25);
        expect(wsRegistry.CreatedClients).toHaveLength(1);

        // Stream batch 1 (50 msgs each) before closing Tab 1
        for (let seq = 1; seq <= 50; seq++) {
            for (let t = 1; t <= 6; t++) {
                wsRegistry.PushStatusUpdate(`churn-session-${t}`, `msg-${seq}`);
            }
        }
        await flushMicrotasksAndTimers(20);

        // Gracefully close Tab 1 (first tab) AND Tab 2 mid-stream
        subs[0].unsubscribe();
        subs[1].unsubscribe();
        initialTabs[0].DisposeWebSocketResources();
        initialTabs[1].DisposeWebSocketResources();

        // Abruptly crash Tab 3 (close its port without sending disconnect so heartbeat sweeper reaps it)
        tabPorts.get(initialTabs[2])!.Close();

        // Churn in two brand new tabs (Tabs 7 and 8) while streaming continues
        const tab7 = makeTab(7);
        const tab8 = makeTab(8);
        receivedByTab.set(7, []);
        receivedByTab.set(8, []);
        tab7.SubscribeToCacheInvalidation();
        tab8.SubscribeToCacheInvalidation();
        const sub7 = tab7.PushStatusUpdates('churn-session-7').subscribe((m) => receivedByTab.get(7)!.push(m));
        const sub8 = tab8.PushStatusUpdates('churn-session-8').subscribe((m) => receivedByTab.get(8)!.push(m));
        await Promise.all([tab7.SharedTabKernel!.WaitUntilReady(), tab8.SharedTabKernel!.WaitUntilReady()]);

        // Wait enough for heartbeat sweeper to detect dead Tab 3
        await flushMicrotasksAndTimers(130);

        // Stream batch 2 (50 more msgs) to surviving tabs 4, 5, 6, 7, 8
        for (let seq = 51; seq <= 100; seq++) {
            for (const t of [4, 5, 6, 7, 8]) {
                wsRegistry.PushStatusUpdate(`churn-session-${t}`, `msg-${seq}`);
            }
        }
        await flushMicrotasksAndTimers(25);

        // Still ONLY 1 origin WS client ever created!
        expect(wsRegistry.CreatedClients).toHaveLength(1);
        expect(wsRegistry.ActiveClients.size).toBe(1);

        const statsAfterChurn = await tab7.GetSharedTabKernelStats();
        expect(statsAfterChurn!.DroppedTabCleanupCount).toBeGreaterThanOrEqual(1);
        expect(statsAfterChurn!.ActiveTabCount).toBe(5); // tabs 4, 5, 6, 7, 8

        // ZERO dropped messages for all surviving original tabs (4, 5, 6) AND churned-in tabs (7, 8)
        for (const t of [4, 5, 6]) {
            expect(receivedByTab.get(t)).toHaveLength(100);
        }
        for (const t of [7, 8]) {
            expect(receivedByTab.get(t)).toHaveLength(50);
        }

        // Dispose all remaining tabs -> single WS cleans up cleanly
        subs[3].unsubscribe();
        subs[4].unsubscribe();
        subs[5].unsubscribe();
        sub7.unsubscribe();
        sub8.unsubscribe();
        for (const t of [initialTabs[3], initialTabs[4], initialTabs[5], tab7, tab8]) {
            t.DisposeWebSocketResources();
        }
        await flushMicrotasksAndTimers(30);
        expect(wsRegistry.ActiveClients.size).toBe(0);
    });

    // ── 3. Concurrent JWT Expiry & Single-Flight Refresh Across Tabs + Failover ─

    it('coalesces concurrent 4403 / JWT_EXPIRED refreshes into 1 OAuth call, syncs tokens, seamlessly re-subscribes WS, and fails over if owner closes', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        let refreshCalls = 0;
        const makeTab = (idx: number, refreshFn?: () => Promise<string>): WireTestGraphQLProvider => {
            const p = createTestTabProvider({
                sessionId: `auth-tab-${idx}`,
                token: 'jwt-v1',
                refreshTokenFn: refreshFn ?? (async () => {
                    refreshCalls++;
                    await flushMicrotasksAndTimers(10);
                    return `jwt-v${refreshCalls + 1}`;
                }),
                kernelEnv: createKernelWorkerEnv(host),
            });
            providersToDispose.push(p);
            return p;
        };

        const tabs = Array.from({ length: 5 }, (_, i) => makeTab(i));
        for (const t of tabs) {
            t.SubscribeToCacheInvalidation();
        }
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        const received: string[] = [];
        const sub = tabs[2].PushStatusUpdates('auth-stream').subscribe((m) => received.push(m));
        await flushMicrotasksAndTimers(20);

        // Concurrent RefreshToken() across all 5 tabs simultaneously
        await Promise.all(tabs.map((t) => t.RefreshToken()));
        expect(refreshCalls).toBe(1);
        for (const t of tabs) {
            expect(t.ConfigData.Token).toBe('jwt-v2');
        }

        // Now trigger JWT_EXPIRED on the active WebSocket subscription
        wsRegistry.TriggerJwtExpiredError();
        await flushMicrotasksAndTimers(40);

        // Worker refreshed ONCE (refreshCalls === 2), recreated WS with jwt-v3, and seamlessly kept stream alive!
        expect(refreshCalls).toBe(2);
        expect(wsRegistry.CreatedClients).toHaveLength(2);
        const newConnParams = wsRegistry.GetLatestClient()!.Config.ConnectionParams();
        expect(newConnParams.Authorization).toBe('Bearer jwt-v3');
        for (const t of tabs) {
            expect(t.ConfigData.Token).toBe('jwt-v3');
        }

        // Push message after JWT_EXPIRED reconnect -> Tab 2 still receives it with zero dropped events
        wsRegistry.PushStatusUpdate('auth-stream', 'post-refresh-event');
        await flushMicrotasksAndTimers(20);
        expect(received).toEqual(['post-refresh-event']);

        // Test failover when the delegated refresh-owner tab closes mid-refresh!
        let releaseSlowRefresh!: (t: string) => void;
        let slowOwnerStarted = false;
        const slowTab0 = createTestTabProvider({
            sessionId: 'slow-owner',
            token: 'jwt-v3',
            refreshTokenFn: () => {
                slowOwnerStarted = true;
                return new Promise<string>((resolve) => {
                    releaseSlowRefresh = resolve;
                });
            },
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(slowTab0);

        // Close existing WS client with 4403 while slowTab0 is connected, or invoke refresh directly via 4403
        // Trigger 4403 close on WS -> host delegates refresh, let's test owner disconnect failover cleanly:
        const failoverHost = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(failoverHost);

        let fallbackOwnerCalls = 0;
        const ownerTab = createTestTabProvider({
            sessionId: 'failover-owner',
            token: 'old-tok',
            refreshTokenFn: () => new Promise<string>(() => {
                // Intentionally never resolves because ownerTab closes mid-flight
            }),
            kernelEnv: createKernelWorkerEnv(failoverHost),
        });
        const backupTab = createTestTabProvider({
            sessionId: 'failover-backup',
            token: 'old-tok',
            refreshTokenFn: async () => {
                fallbackOwnerCalls++;
                return 'failover-jwt-success';
            },
            kernelEnv: createKernelWorkerEnv(failoverHost),
        });
        providersToDispose.push(ownerTab, backupTab);

        ownerTab.SubscribeToCacheInvalidation();
        backupTab.SubscribeToCacheInvalidation();
        await Promise.all([ownerTab.SharedTabKernel!.WaitUntilReady(), backupTab.SharedTabKernel!.WaitUntilReady()]);
        await flushMicrotasksAndTimers(20);

        const refreshPromise = backupTab.RefreshToken();
        await flushMicrotasksAndTimers(10);
        // Kill ownerTab (the tab delegated the refresh) before it resolves -> worker fails over to backupTab!
        ownerTab.DisposeWebSocketResources();
        await refreshPromise;

        expect(fallbackOwnerCalls).toBe(1);
        expect(backupTab.ConfigData.Token).toBe('failover-jwt-success');

        sub.unsubscribe();
        void slowOwnerStarted;
        void releaseSlowRefresh;
    });

    it('keeps the newer token of a tab that joins a kernel holding an older token, and shares it with the other tabs', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const expiredToken = makeTestJwt(nowSeconds - 3600, 'user');
        const freshToken = makeTestJwt(nowSeconds + 3600, 'user');

        const oldTab = createTestTabProvider({
            sessionId: 'stale-token-old-tab',
            token: expiredToken,
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(oldTab);
        oldTab.SubscribeToCacheInvalidation();
        await oldTab.SharedTabKernel!.WaitUntilReady();

        const newTab = createTestTabProvider({
            sessionId: 'stale-token-new-tab',
            token: freshToken,
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(newTab);
        newTab.SubscribeToCacheInvalidation();
        await newTab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);

        expect(newTab.ConfigData.Token).toBe(freshToken);
        expect(oldTab.ConfigData.Token).toBe(freshToken);
    });

    it('keeps the newer token already held by the kernel when a tab with an older token joins, and updates the joining tab', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const freshToken = makeTestJwt(nowSeconds + 3600, 'user');
        const expiredToken = makeTestJwt(nowSeconds - 3600, 'user');

        const freshTab = createTestTabProvider({
            sessionId: 'fresh-first-tab',
            token: freshToken,
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(freshTab);
        freshTab.SubscribeToCacheInvalidation();
        await freshTab.SharedTabKernel!.WaitUntilReady();

        const staleTab = createTestTabProvider({
            sessionId: 'stale-joining-tab',
            token: expiredToken,
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(staleTab);
        staleTab.SubscribeToCacheInvalidation();
        await staleTab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);

        expect(freshTab.ConfigData.Token).toBe(freshToken);
        expect(staleTab.ConfigData.Token).toBe(freshToken);
    });

    it('rejects a delayed kernel_token_update carrying an older JWT so host and sibling tabs do not roll back', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const olderToken = makeTestJwt(nowSeconds + 300, 'user');
        const newerToken = makeTestJwt(nowSeconds + 3600, 'user');

        const tabAPort = createPortPair();
        host.AttachPort(tabAPort.HostPort);
        const tabA = createTestTabProvider({
            sessionId: 'rollback-tab-a',
            token: olderToken,
            refreshTokenFn: async () => newerToken,
            kernelEnv: {
                CreateKernelPort: () => tabAPort.ClientPort,
                HeartbeatIntervalMs: 30,
                KernelHandshakeTimeoutMs: 250,
            },
        });

        const tabBPort = createPortPair();
        host.AttachPort(tabBPort.HostPort);
        const tabB = createTestTabProvider({
            sessionId: 'rollback-tab-b',
            token: olderToken,
            refreshTokenFn: async () => newerToken,
            kernelEnv: {
                CreateKernelPort: () => tabBPort.ClientPort,
                HeartbeatIntervalMs: 30,
                KernelHandshakeTimeoutMs: 250,
            },
        });
        providersToDispose.push(tabA, tabB);
        tabA.SubscribeToCacheInvalidation();
        tabB.SubscribeToCacheInvalidation();
        await Promise.all([tabA.SharedTabKernel!.WaitUntilReady(), tabB.SharedTabKernel!.WaitUntilReady()]);

        // Tab A refreshes the scope token to newerToken
        await tabA.RefreshToken();
        await flushMicrotasksAndTimers(20);
        expect(tabA.ConfigData.Token).toBe(newerToken);
        expect(tabB.ConfigData.Token).toBe(newerToken);

        // Observe messages delivered to Tab A after this point
        const tabASyncedTokens: string[] = [];
        tabAPort.ClientPort.AddEventListener('message', (ev) => {
            const msg = ev.Data as { Type?: string; Token?: string };
            if (msg?.Type === 'kernel_token_synced' && msg.Token) {
                tabASyncedTokens.push(msg.Token);
            }
        });

        // A delayed kernel_token_update carrying olderToken arrives from Tab B
        tabBPort.ClientPort.PostMessage({
            Type: 'kernel_token_update',
            TabId: tabB.SharedTabKernel!.TabId,
            ScopeKey: tabB.SharedTabKernel!.ScopeKey,
            Token: olderToken,
        });
        await flushMicrotasksAndTimers(20);

        // Host must not broadcast olderToken back to Tab A or roll back its scope token
        expect(tabASyncedTokens).toEqual([]);
        expect(tabA.ConfigData.Token).toBe(newerToken);

        // A newly joining Tab C must receive newerToken from the host handshake
        const tabC = createTestTabProvider({
            sessionId: 'rollback-tab-c',
            token: makeTestJwt(nowSeconds + 60, 'user'),
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(tabC);
        tabC.SubscribeToCacheInvalidation();
        await tabC.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);
        expect(tabC.ConfigData.Token).toBe(newerToken);
    });

    it('adopts a refreshed token that expires sooner than the token the server rejected, on every tab', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const rejectedToken = makeTestJwt(nowSeconds + 5400, 'user');
        const refreshedToken = makeTestJwt(nowSeconds + 3600, 'user');
        const connectTab = async (sessionId: string, token: string) => {
            const tab = createTestTabProvider({
                sessionId,
                token,
                refreshTokenFn: async () => refreshedToken,
                kernelEnv: createKernelWorkerEnv(host),
            });
            providersToDispose.push(tab);
            tab.SubscribeToCacheInvalidation();
            await tab.SharedTabKernel!.WaitUntilReady();
            return tab;
        };

        const refreshingTab = await connectTab('shorter-refresh-tab-a', rejectedToken);
        const initiatingTab = await connectTab('shorter-refresh-tab-b', rejectedToken);
        const idleTab = await connectTab('shorter-refresh-tab-c', rejectedToken);
        await initiatingTab.RefreshToken();
        await flushMicrotasksAndTimers(20);
        const newTab = await connectTab('shorter-refresh-tab-d', makeTestJwt(nowSeconds + 60, 'user'));
        await flushMicrotasksAndTimers(20);

        for (const tab of [refreshingTab, initiatingTab, idleTab, newTab]) {
            expect(tab.ConfigData.Token).toBe(refreshedToken);
        }
    });

    it('uses a different user\'s token for the shared WebSocket even when it expires sooner', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const guestToken = makeTestJwt(nowSeconds + 86_400, 'guest');
        const loginToken = makeTestJwt(nowSeconds + 3600, 'login-user');
        const tab = createTestTabProvider({
            sessionId: 'login-upgrade-tab',
            token: guestToken,
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(tab);
        tab.SubscribeToCacheInvalidation();
        await tab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);

        tab.SharedTabKernel!.UpdateAuthToken(loginToken);
        await flushMicrotasksAndTimers(20);

        expect(wsRegistry.GetLatestClient()!.Config.ConnectionParams()).toMatchObject({
            Authorization: `Bearer ${loginToken}`,
        });
    });

    it('does not share a token between two users whose CurrentUser is not loaded yet', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const firstUserToken = makeTestJwt(nowSeconds + 7200, 'user-a');
        const secondUserToken = makeTestJwt(nowSeconds + 3600, 'User-A');
        const tabs = [firstUserToken, secondUserToken].map((token, index) =>
            createTestTabProvider({ sessionId: `two-user-tab-${index}`, token, kernelEnv: createKernelWorkerEnv(host) })
        );
        for (const tab of tabs) {
            providersToDispose.push(tab);
            tab.SubscribeToCacheInvalidation();
            await tab.SharedTabKernel!.WaitUntilReady();
        }
        await flushMicrotasksAndTimers(20);

        expect(tabs.map((tab) => tab.ConfigData.Token)).toEqual([firstUserToken, secondUserToken]);
    });

    it('moves to the new user\'s scope and keeps receiving cache invalidations after a login change', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);

        const nowSeconds = Math.floor(Date.now() / 1000);
        const loginToken = makeTestJwt(nowSeconds + 3600, 'login-user');
        const buildConfig = (token: string) =>
            new GraphQLProviderConfigData(token, 'http://localhost:4000/graphql', 'ws://localhost:4000/graphql', async () => token);
        ResetGraphQLProviderSingleton();
        const tab = new WireTestGraphQLProvider();
        providersToDispose.push(tab);
        tab.InitForWire(buildConfig(makeTestJwt(nowSeconds + 86_400, 'guest')), 'login-change-tab');
        tab.SetSharedTabKernelEnvironment(createKernelWorkerEnv(host));
        tab.SubscribeToCacheInvalidation();
        await tab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);
        const guestScopeKey = tab.SharedTabKernel!.ScopeKey;

        await tab.Connect(buildConfig(loginToken));
        await tab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);

        expect(tab.SharedTabKernel!.ScopeKey).not.toBe(guestScopeKey);
        const active = Array.from(wsRegistry.ActiveClients);
        expect(active.map((client) => client.Config.ConnectionParams().Authorization)).toEqual([`Bearer ${loginToken}`]);
        expect(active[0].ActiveSubscriptions.size).toBe(1);
    });

    it('ignores stale JWT and out-of-order generation kernel_token_synced messages on the client', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        const olderJwt = makeTestJwt(nowSeconds + 300, 'older');
        const newerJwt = makeTestJwt(nowSeconds + 3600, 'newer');

        const makeManualClient = (initialToken: string) => {
            const { ClientPort, HostPort } = createPortPair();
            const synced: string[] = [];
            HostPort.AddEventListener('message', (ev) => {
                const msg = ev.Data as { Type?: string; RequestId?: string; TabId?: string; ScopeKey?: string };
                if (msg?.Type === 'kernel_hello') {
                    HostPort.PostMessage({
                        Type: 'kernel_hello_ack',
                        RequestId: msg.RequestId,
                        TabId: msg.TabId,
                        ScopeKey: msg.ScopeKey,
                        CurrentSequence: 0,
                        ServerProcessId: null,
                        SocketState: 'connected',
                        LatestToken: initialToken,
                        HostInstanceId: 'manual-host',
                    });
                }
            });
            HostPort.Start();
            const client = new SharedTabKernelClient({
                ScopeKey: 'manual-token-scope',
                SessionId: 'manual-session',
                WsUrl: 'ws://localhost:4000/graphql',
                GraphQLUrl: 'http://localhost:4000/graphql',
                Token: initialToken,
                Environment: { CreateKernelPort: () => ClientPort, HeartbeatIntervalMs: 60_000 },
                Callbacks: {
                    OnRemoteInvalidation: () => {},
                    GetCurrentSequence: () => 0,
                    GetServerProcessId: () => null,
                },
                OnTokenSynced: (tok) => synced.push(tok),
            });
            return { client, HostPort, synced };
        };

        // 1. JWT case: a kernel_token_synced carrying an earlier-expiring JWT must be ignored
        const jwtCase = makeManualClient(olderJwt);
        jwtCase.client.Start();
        try {
            expect(await jwtCase.client.WaitUntilReady()).toBe(true);
            jwtCase.HostPort.PostMessage({
                Type: 'kernel_token_synced',
                ScopeKey: 'manual-token-scope',
                Token: newerJwt,
                Generation: 2,
                OriginTabId: 'other-tab',
            });
            await flushMicrotasksAndTimers(10);
            expect(jwtCase.synced).toEqual([newerJwt]);

            jwtCase.HostPort.PostMessage({
                Type: 'kernel_token_synced',
                ScopeKey: 'manual-token-scope',
                Token: olderJwt,
                Generation: 3,
                OriginTabId: 'stale-tab',
            });
            await flushMicrotasksAndTimers(10);
            expect(jwtCase.synced).toEqual([newerJwt]);
        } finally {
            await jwtCase.client.Dispose();
        }

        // 2. Opaque token case: out-of-order Generation must be ignored while strictly higher Generation still syncs
        const opaqueCase = makeManualClient('tok-1');
        opaqueCase.client.Start();
        try {
            expect(await opaqueCase.client.WaitUntilReady()).toBe(true);
            opaqueCase.HostPort.PostMessage({
                Type: 'kernel_token_synced',
                ScopeKey: 'manual-token-scope',
                Token: 'tok-3',
                Generation: 3,
                OriginTabId: 'other-tab',
            });
            await flushMicrotasksAndTimers(10);
            expect(opaqueCase.synced).toEqual(['tok-3']);

            // Delayed lower-generation sync must not roll back tok-3 -> tok-2
            opaqueCase.HostPort.PostMessage({
                Type: 'kernel_token_synced',
                ScopeKey: 'manual-token-scope',
                Token: 'tok-2',
                Generation: 2,
                OriginTabId: 'other-tab',
            });
            await flushMicrotasksAndTimers(10);
            expect(opaqueCase.synced).toEqual(['tok-3']);

            // Strictly higher generation still updates opaque tokens
            opaqueCase.HostPort.PostMessage({
                Type: 'kernel_token_synced',
                ScopeKey: 'manual-token-scope',
                Token: 'tok-4',
                Generation: 4,
                OriginTabId: 'other-tab',
            });
            await flushMicrotasksAndTimers(10);
            expect(opaqueCase.synced).toEqual(['tok-3', 'tok-4']);
        } finally {
            await opaqueCase.client.Dispose();
        }
    });

    // ── 4. Cross-Tab RunView L1, In-Flight Coalescing, Batch Splitting & Failover ─

    it.each(['native', 'structural', 'decorated wrapper', 'decorated port'])('snapshots outgoing storage and view data on a %s sender', async kind => {
        const { port1, port2 } = new MessageChannel();
        const delivered: object[] = [];
        const capture = (message: object) => { delivered.push(message); };
        const port = WrapNativeMessagePortForKernel(kind === 'structural' ? { postMessage: capture } : port1);
        const clone = vi.spyOn(globalThis, 'structuredClone');
        try {
            port2.onmessage = event => capture(event.data);
            if (kind === 'decorated wrapper') port.PostMessage = capture;
            if (kind === 'decorated port') port1.postMessage = capture;
            const common = { RequestId: 'req', ScopeKey: 'scope', TabId: 'tab' };
            const data = { rows: [{ id: 1 }] };
            const names = ['x'];
            PostKernelClientMessage(port, { ...common, Type: 'kernel_storage_request', Operation: 'set_item', Keys: names, Value: data });
            PostKernelClientMessage(port, {
                ...common, Type: 'kernel_rv_complete', EntityNames: names, Data: data,
                CacheKey: 'k', AllowL1Write: true, Epoch: 0, Success: true,
            });
            if (kind === 'native') expect(clone).not.toHaveBeenCalledWith(data);
            data.rows[0].id = 2;
            names.push('changed');
            if (kind === 'native') await vi.waitFor(() => expect(delivered).toHaveLength(2));
            expect(delivered[0]).toMatchObject({ Value: { rows: [{ id: 1 }] }, Keys: ['x'] });
            expect(delivered[1]).toMatchObject({ Data: { rows: [{ id: 1 }] }, EntityNames: ['x'] });
        } finally {
            clone.mockRestore();
            port1.close();
            port2.close();
        }
    });

    function resultReply() {
        return {
            Type: 'kernel_rv_acquire_ack', Outcome: 'l1_hit', ScopeKey: 'test', RequestId: 'hit',
            Data: { Results: [{ Name: 'Ada' }], AggregateResults: [{ value: 1 }] },
        } satisfies KernelRunViewAcquireAckMessage;
    }

    it('uses the native port snapshot for L1 replies and retains recursive fallback for proxies from custom owners', async () => {
        const { port1, port2 } = new MessageChannel();
        const hostPort = WrapNativeMessagePortForKernel(port1);
        const deliver = (reply: KernelRunViewAcquireAckMessage) => new Promise<KernelRunViewAcquireAckMessage>(resolve => {
            port2.onmessage = event => resolve(event.data);
            PostKernelHostMessage(hostPort, reply);
        });
        const clone = vi.spyOn(globalThis, 'structuredClone');
        try {
            const reply = resultReply();
            const delivered = deliver(reply);
            expect(clone).not.toHaveBeenCalledWith(reply.Data);
            reply.Data.Results[0].Name = 'changed';
            reply.Data.AggregateResults[0].value = 9;
            expect(await delivered).toEqual(resultReply());

            const proxied = { ...reply, Outcome: 'coalesced_result' as const, Data: new Proxy({ Name: 'Ada' }, {}) };
            expect(await deliver(proxied)).toEqual({ ...proxied, Data: { Name: 'Ada' } });
            expect(clone).toHaveBeenCalledWith(proxied.Data);
        } finally {
            clone.mockRestore();
            port1.close();
            port2.close();
        }
    });

    it.each(['structural', 'decorated wrapper', 'decorated port'])('isolates the cached reply before a %s sender can observe it', (kind) => {
        const { port1, port2 } = new MessageChannel();
        const capture = vi.fn<(message: ReturnType<typeof resultReply>) => void>();
        const port = WrapNativeMessagePortForKernel(kind === 'structural' ? { postMessage: capture } : port1);
        try {
            if (kind === 'decorated wrapper') port.PostMessage = capture;
            if (kind === 'decorated port') port1.postMessage = capture;
            const reply = resultReply();
            PostKernelHostMessage(port, reply);
            expect(capture).toHaveBeenCalledWith(reply);
            const observed = capture.mock.calls[0][0].Data;
            observed.Results[0].Name = 'changed';
            observed.AggregateResults[0].value = 9;
            expect(reply).toEqual(resultReply());
        } finally {
            port1.close();
            port2.close();
        }
    });

    it.each(['structural', 'decorated wrapper', 'decorated port'])('protects single and batched storage hits on a %s sender', kind => {
        const { port1, port2 } = new MessageChannel();
        const data = { nested: { value: 4 }, when: new Date(9876) };
        const header = { Type: 'kernel_storage_response', ScopeKey: 'test', RequestId: 'get', Success: true } as const;
        const single = { ...header, Value: data };
        const pair = (key: string): [string, typeof data] => [key, data];
        const batch = { ...header, Items: [pair('A'), pair('B')] };
        const capture = vi.fn<(message: typeof single | typeof batch) => void>();
        const port = WrapNativeMessagePortForKernel(kind === 'structural' ? { postMessage: capture } : port1);
        try {
            if (kind === 'decorated wrapper') port.PostMessage = capture;
            if (kind === 'decorated port') port1.postMessage = capture;
            PostKernelHostMessage(port, single);
            PostKernelHostMessage(port, batch);
            const first = capture.mock.calls[0][0];
            const second = capture.mock.calls[1][0];
            if (!('Value' in first) || !('Items' in second)) throw new Error('Missing storage values');
            first.Value.nested.value = 9;
            second.Items[0][1].when.setTime(1);
            expect(data.nested.value).toBe(4);
            expect(data.when.getTime()).toBe(9876);
            expect(second.Items[1][1].when.getTime()).toBe(9876);
        } finally {
            port1.close();
            port2.close();
        }
    });

    it('keeps native storage snapshots independent on warm single and batch replies without another clone', async () => {
        const { host } = await createRunViewTabs(1);
        const { port1, port2 } = new MessageChannel();
        host.AttachPort(WrapNativeMessagePortForKernel(port1));
        const tab = createTestTabProvider({
            sessionId: 'native-storage', kernelEnv: { CreateKernelPort: () => WrapNativeMessagePortForKernel(port2) },
        });
        providersToDispose.push(tab);
        tab.SubscribeToCacheInvalidation();
        const client = tab.SharedTabKernel!;
        await client.WaitUntilReady();
        const value = { nested: { name: 'Ada' }, when: new Date(123456) };
        for (const Key of ['A', 'B']) await client.SendStorageRequest('set_item', { Key, Value: value });
        const before = host.GetStats().StorageL1HitCount;
        const clone = vi.spyOn(globalThis, 'structuredClone');
        try {
            const one = await client.SendStorageRequest('get_item', { Key: 'A' });
            const two = await client.SendStorageRequest('get_items', { Keys: ['A', 'A', 'B'] });
            expect(clone).not.toHaveBeenCalledWith(value);
            expect(host.GetStats().StorageL1HitCount - before).toBe(3);
            expect(two.Items).toEqual([['A', value], ['B', value]]);
            const first = one.Value as typeof value;
            first.nested.name = 'modified';
            first.when.setTime(1);
            expect(two.Items?.[0][1]).toEqual(value);
            expect((await client.SendStorageRequest('get_item', { Key: 'A' })).Value).toEqual(value);
        } finally {
            clone.mockRestore();
            port1.close();
            port2.close();
        }
    });

    async function createRunViewTabs(count: number) {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hostsToDispose.push(host);
        const tabs = Array.from({ length: count }, (_, index) => {
            const tab = createTestTabProvider({ sessionId: `columnar-${index}`, kernelEnv: createKernelWorkerEnv(host) });
            providersToDispose.push(tab);
            tab.SubscribeToCacheInvalidation();
            return tab;
        });
        await Promise.all(tabs.map((tab) => tab.SharedTabKernel!.WaitUntilReady()));
        return { tabs, host };
    }

    // Both ports and the scripted network run entirely on microtasks. A pending read
    // at the next task boundary has no further work queued to deliver its response.
    function expectMicrotaskCompletion<T>(read: Promise<T>): Promise<T> {
        return Promise.race([read, new Promise<never>((_, reject) => {
            setImmediate(() => reject(new Error('Read stalled after all worker messages were delivered')));
        })]);
    }

    it('dispatches cold [Users, Roles, Users] once per key and gives both Users slots independent rows', async () => {
        const { tabs: [tab] } = await createRunViewTabs(1);
        const response = (name: string) => ({
            Success: true, Columns: ['Name'], RowsJSON: JSON.stringify([[name]]), RowCount: 1, TotalRowCount: 1,
        });
        GraphQLWire.EnqueueResponse({ RunViews: [response('Ada'), response('Admin')] });
        const users = { EntityName: 'Users' };
        const views = await expectMicrotaskCompletion(tab.CallInternalRunViews<{ Name: string }>([
            users, { EntityName: 'Roles' }, users,
        ]));
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastInput).toMatchObject([users, { EntityName: 'Roles' }]);
        views[0].Results[0].Name = 'changed';
        expect(views.map(view => view.Results[0].Name)).toEqual(['changed', 'Admin', 'Ada']);
    });

    it('dispatches repeated cold cache checks once and restores the index of each isolated result', async () => {
        const { tabs: [tab] } = await createRunViewTabs(1);
        const params = { params: { EntityName: 'Users' } };
        GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: {
            success: true,
            results: [{ viewIndex: 0, status: 'stale', Columns: ['Name'], RowsJSON: '[["Ada"]]' }],
        } });
        const batch = await expectMicrotaskCompletion(tab.RunViewsWithCacheCheck<{ Name: string }>([params, params]));
        expect(GraphQLWire.LastInput).toHaveLength(1);
        expect(batch.results.map(item => item.viewIndex)).toEqual([0, 1]);
        batch.results[1].results![0].Name = 'changed';
        expect(batch.results[0].results![0].Name).toBe('Ada');
    });

    it.each([
        { CacheLocal: false },
        { DataSource: 'Materialized' as const },
        { AlternateBaseView: 'NoSuchAlternate' },
    ])('skips kernel reads and publication for excluded views ($CacheLocal, $DataSource, $AlternateBaseView)', async options => {
        const { tabs: [tab] } = await createRunViewTabs(1);
        const params: RunViewParams = { EntityName: 'Users', ...options };
        const spy = vi.spyOn(tab.SharedTabKernel!, 'AcquireRunViewSlot');
        for (const value of ['old', 'new']) {
            const wire = { Columns: ['Name'], RowsJSON: JSON.stringify([[value]]) };
            GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: { success: true, results: [
                { status: 'stale', viewIndex: 0, ...wire },
            ] } });
            const result = await tab.RunViewsWithCacheCheck([{ params }]);
            expect(result.results[0]?.results).toEqual([{ Name: value }]);
            GraphQLWire.EnqueueResponse({ RunViews: [{ Success: true, RowCount: 1, ...wire }] });
            const [view] = await tab.CallInternalRunViews([params]);
            expect(view.Results).toEqual([{ Name: value }]);
        }
        expect(spy).not.toHaveBeenCalled();
        expect(GraphQLWire.Requests).toHaveLength(4);
        spy.mockRestore();
    });

    it('stores one checked tuple representation and keeps view positions, scopes and aggregates private', async () => {
        const { tabs: [owner, waiter, reader] } = await createRunViewTabs(3);
        const aggregate = { alias: 'total', expression: 'COUNT(*)' };
        const params = { params: { EntityName: 'Users', Aggregates: [aggregate] },
            cacheStatus: { maxUpdatedAt: '2026-01-01', rowCount: 1, fieldSecurityKey: 'a' } };
        const profile = { Names: ['Ada'] };
        const Columns = ['ID', 'Profile'];
        const RowsJSON = JSON.stringify([['u-1', profile]]);
        GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: {
            success: true, results: [{
                viewIndex: 0, status: 'stale', Columns, RowsJSON,
                aggregateResults: [{ ...aggregate, value: '7' }], rowCount: 1, maxUpdatedAt: '2026-01-02',
            }],
        } });
        const acquire = vi.spyOn(reader.SharedTabKernel!, 'AcquireRunViewSlot');
        type Row = { ID: string; Profile: typeof profile };
        const [first, other] = await Promise.all([
            owner.RunViewsWithCacheCheck<Row>([params, params]),
            waiter.RunViewsWithCacheCheck<Row>([params]),
        ]);
        expect(GraphQLWire.Requests).toHaveLength(1);
        first.results[0].results![0].Profile.Names.push('first');
        first.results[0].aggregateResults![0].value = 8;
        expect(first.results[1].viewIndex).toBe(1);
        expect(first.results[1].results![0].Profile).toEqual(profile);
        expect(first.results[1].aggregateResults![0].value).toBe(7);
        expect(other.results[0].results![0].Profile).toEqual(profile);
        other.results[0].results!.pop();
        const warm = await reader.RunViewsWithCacheCheck<Row>([params]);
        const hit = acquire.mock.settledResults[0];
        expect(acquire.mock.calls[0][0]).toMatch(/^rvcc2:/);
        expect(hit.type).toBe('fulfilled');
        if (hit.type === 'fulfilled') {
            expect(hit.value.Outcome).toBe('l1_hit');
            expect(hit.value.Data).toMatchObject({ Columns, RowsJSON });
            expect(hit.value.Data).not.toHaveProperty('results');
        }
        expect(warm.results[0]).not.toHaveProperty('RowsJSON');
        expect(warm.results[0]).not.toHaveProperty('Columns');
        expect(warm.results[0].results).toEqual([{ ID: 'u-1', Profile: profile }]);
        expect(warm.results[0].aggregateResults![0].value).toBe(7);
        GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: { success: true,
            results: [{ viewIndex: 0, status: 'stale', Columns: ['ID'], RowsJSON: '[["u-1"]]' }],
        } });
        const limited = await reader.RunViewsWithCacheCheck([{ ...params, cacheStatus: { ...params.cacheStatus, fieldSecurityKey: 'b' } }]);
        expect(limited.results[0].results).toEqual([{ ID: 'u-1' }]);
        expect(GraphQLWire.Requests).toHaveLength(2);
        acquire.mockRestore();
    });

    it('restores caller indices across shared current, differential, stale, and bypassed checks', async () => {
        const { tabs: [first, second] } = await createRunViewTabs(2);
        const inputs = ['Users', 'Roles', 'Entities'].map(EntityName => ({ params: { EntityName } }));
        const bypass = { params: { EntityName: 'Users', BypassCache: true } };
        GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: { success: true, results: [
            { status: 'current', viewIndex: 0 },
            { status: 'differential', viewIndex: 1, differentialData: { Columns: ['ID'], RowsJSON: '[["r1"]]', deletedRecordIDs: ['old'] } },
            { status: 'stale', viewIndex: 2, Columns: ['ID'], RowsJSON: '[["e1"]]' },
            { status: 'stale', viewIndex: 3, Columns: ['ID'], RowsJSON: '[["before"]]' },
        ] } });
        await first.RunViewsWithCacheCheck([...inputs, bypass]);
        GraphQLWire.EnqueueResponse({ RunViewsWithCacheCheck: { success: true, results: [
            { status: 'stale', viewIndex: 0, Columns: ['ID'], RowsJSON: '[["after"]]' },
        ] } });
        const next = await second.RunViewsWithCacheCheck([bypass, inputs[2], inputs[0], inputs[1], inputs[2]]);
        expect(GraphQLWire.LastInput).toHaveLength(1);
        expect(next.results.map(r => [r.viewIndex, r.status])).toEqual([
            [0, 'stale'], [1, 'stale'], [2, 'current'], [3, 'differential'], [4, 'stale'],
        ]);
        expect(next.results[0].results).toEqual([{ ID: 'after' }]);
        expect(next.results[1].results).toEqual([{ ID: 'e1' }]);
        expect(next.results[3].differentialData).toEqual({ updatedRows: [{ ID: 'r1' }], deletedRecordIDs: ['old'] });
        expect(next.results[4].results).toEqual([{ ID: 'e1' }]);
    });

    it.each([
        { indices: [0] }, { indices: [1, 1] }, { indices: [0, 2] }, { indices: [-1, 0] }, { indices: [0, 0.5] },
    ])('rejects invalid checked positions ($indices) and caches a reordered retry correctly', async ({ indices }) => {
        const { tabs: [owner, waiter] } = await createRunViewTabs(2);
        const inputs = ['Users', 'Roles'].map(EntityName => ({ params: { EntityName } }));
        const response = (positions: number[]) => ({ RunViewsWithCacheCheck: { success: true, results: positions.map(viewIndex => ({
            viewIndex, status: 'stale', Columns: ['Name'], RowsJSON: JSON.stringify([[viewIndex === 0 ? 'Ada' : 'Admin']]),
        })) } });
        GraphQLWire.EnqueueResponse(response(indices));
        const invalid = await Promise.all([owner, waiter].map(tab => tab.RunViewsWithCacheCheck(inputs)));
        expect(invalid.every(result => !result.success)).toBe(true);
        GraphQLWire.EnqueueResponse(response([1, 0]));
        const retry = await owner.RunViewsWithCacheCheck(inputs);
        expect(retry.results.map(x => x.results)).toEqual([[{ Name: 'Ada' }], [{ Name: 'Admin' }]]);
        const warm = await waiter.RunViewsWithCacheCheck([...inputs].reverse());
        expect(warm.results.map(x => x.results)).toEqual([[{ Name: 'Admin' }], [{ Name: 'Ada' }]]);
        expect(GraphQLWire.Requests).toHaveLength(2);
    });

    it('rejects malformed checked tuples before fan-out and permits a retry', async () => {
        const { tabs: [owner, waiter] } = await createRunViewTabs(2);
        const item = { params: { EntityName: 'Users' } };
        const response = (RowsJSON: string) => ({ RunViewsWithCacheCheck: { success: true,
            results: [{ viewIndex: 0, status: 'stale', Columns: ['Name'], RowsJSON }],
        } });
        GraphQLWire.EnqueueResponse(response('['));
        const bad = await Promise.all([owner, waiter].map(tab => tab.RunViewsWithCacheCheck([item])));
        expect(bad.every(batch => !batch.success)).toBe(true);
        expect(GraphQLWire.Requests).toHaveLength(1);
        GraphQLWire.EnqueueResponse(response('[["Ada"]]'));
        expect((await waiter.RunViewsWithCacheCheck([item])).results[0].results).toEqual([{ Name: 'Ada' }]);
        expect(GraphQLWire.Requests).toHaveLength(2);
    });

    it('propagates a cold duplicate decode failure to every tab and lets the next batch retry', async () => {
        const { tabs: [owner, waiter] } = await createRunViewTabs(2);
        const users = { EntityName: 'Users' };
        const read = (tab: WireTestGraphQLProvider) => tab.CallInternalRunViews<{ Name: string }>([users, users]);
        GraphQLWire.EnqueueResponse({ RunViews: [{ Success: true, Columns: ['Name'], RowsJSON: '[[' }] });
        const [first, second] = await expectMicrotaskCompletion(Promise.allSettled([read(owner), read(waiter)]));
        if (first.status !== 'rejected' || second.status !== 'rejected') {
            throw new Error('Both tabs should have received a decoding error');
        }
        expect(first.reason).toBeInstanceOf(SyntaxError);
        expect(second.reason.message).toBe(first.reason.message);
        expect(GraphQLWire.Requests).toHaveLength(1);

        GraphQLWire.EnqueueResponse({ RunViews: [{ Success: true, Columns: ['Name'], RowsJSON: '[["Ada"]]' }] });
        const retry = await expectMicrotaskCompletion(read(waiter));
        expect(retry.map(view => view.Results[0].Name)).toEqual(['Ada', 'Ada']);
        expect(GraphQLWire.Requests).toHaveLength(2);
    });

    it('promotes the single waiter representing two duplicate views when the original tab closes', async () => {
        const { tabs: [owner, waiter], host } = await createRunViewTabs(2);
        const users = { EntityName: 'Users' };
        const read = () => waiter.CallInternalRunViews<{ Name: string }>([users, users]);
        const response = (name: string) => ({
            RunViews: [{ Success: true, Columns: ['Name'], RowsJSON: JSON.stringify([[name]]) }],
        });
        let finishOriginal!: () => void;
        GraphQLWire.EnqueueResponder(() => new Promise(resolve => {
            finishOriginal = () => resolve(response('late'));
        }));
        GraphQLWire.EnqueueResponse(response('promoted'));
        const original = owner.CallInternalRunViews([users]);
        const waiting = read();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(host.GetStats().RunViewCoalescedCount).toBe(1);
        await owner.SharedTabKernel!.Dispose();
        const promoted = await expectMicrotaskCompletion(waiting);
        expect(GraphQLWire.LastInput).toHaveLength(1);
        expect(promoted.map(view => view.Results[0].Name)).toEqual(['promoted', 'promoted']);
        finishOriginal();
        await original;
        expect(await read()).toEqual(promoted);
        expect(GraphQLWire.Requests).toHaveLength(2);
    });

    it.each(['owner', 'waiter'])('batches pending views once per key when the %s disconnects mid-batch', async (departing) => {
        const { tabs: [owner, waiter] } = await createRunViewTabs(2);
        const users = { EntityName: 'Users' };
        const roles = { EntityName: 'Roles' };
        const entities = { EntityName: 'Entities' };
        const bypass = { ...users, BypassCache: true };
        const response = (...names: string[]) => ({
            RunViews: names.map(name => ({ Success: true, Columns: ['Name'], RowsJSON: JSON.stringify([[name]]) })),
        });
        let release!: () => void;
        GraphQLWire.EnqueueResponder(() => new Promise(resolve => {
            release = () => resolve(response('late user', 'late role'));
        }));
        const original = owner.CallInternalRunViews([users, roles]);
        await new Promise<void>(resolve => setImmediate(resolve));

        GraphQLWire.EnqueueResponse(response('Entity', 'first bypass', 'second bypass'));
        const waiting = waiter.CallInternalRunViews<{ Name: string }>([users, entities, roles, users, bypass, bypass, roles]);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(GraphQLWire.LastInput).toMatchObject([entities, users, users]);
        // Provide enough responses to count the requests even if every waiting slot dispatches separately.
        for (let i = 0; i < 4; i++) GraphQLWire.EnqueueResponse(response('Ada', 'Admin'));
        await (departing === 'owner' ? owner : waiter).SharedTabKernel!.Dispose();
        const recovered = await expectMicrotaskCompletion(waiting);
        release();
        await original;
        expect(GraphQLWire.Requests).toHaveLength(3);
        expect(GraphQLWire.LastInput).toMatchObject([users, roles]);
        recovered[0].Results[0].Name = 'changed';
        expect(recovered.map(view => view.Results[0].Name)).toEqual([
            'changed', 'Entity', 'Admin', 'Ada', 'first bypass', 'second bypass', 'Admin',
        ]);
    });

    it.each(['current', 'legacy'])('recovers three views across a native channel with a %s handshake', async version => {
        const { tabs: [owner], host } = await createRunViewTabs(1);
        const views = ['Users', 'Roles', 'Entities'].map(EntityName => ({ EntityName }));
        const { port1, port2 } = new MessageChannel();
        const clientPort = WrapNativeMessagePortForKernel(port2);
        host.AttachPort(WrapNativeMessagePortForKernel(port1));
        if (version === 'legacy') {
            const send = clientPort.PostMessage;
            clientPort.PostMessage = message => {
                if (message && typeof message === 'object' && 'SupportsRunViewPromotionBatch' in message) {
                    delete message.SupportsRunViewPromotionBatch;
                }
                send(message);
            };
        }

        const promotions: KernelRunViewAcquireAckMessage[] = [];
        let waitCount = 0;
        const registered = new Promise<void>(resolve => {
            port2.addEventListener('message', event => {
                const ack = event.data as KernelRunViewAcquireAckMessage;
                if (ack.Type !== 'kernel_rv_acquire_ack') return;
                if (ack.Outcome === 'execute') promotions.push(ack);
                if (ack.Outcome === 'wait' && ++waitCount === views.length) resolve();
            });
        });
        const waiter = createTestTabProvider({
            sessionId: 'native-waiter',
            kernelEnv: { CreateKernelPort: () => clientPort },
        });
        providersToDispose.push(waiter);
        waiter.SubscribeToCacheInvalidation();
        await waiter.SharedTabKernel!.WaitUntilReady();
        const response = (input: typeof views) => ({
            RunViews: input.map(view => ({ Success: true, Columns: ['Name'], RowsJSON: JSON.stringify([[view.EntityName]]) })),
        });
        let release!: () => void;
        GraphQLWire.EnqueueResponder(() => new Promise(resolve => {
            release = () => resolve(response(views));
        }));
        const original = owner.CallInternalRunViews(views);
        await new Promise<void>(resolve => setImmediate(resolve));
        for (const _view of views) {
            GraphQLWire.EnqueueResponder((_query, variables) => response(variables!.input as typeof views));
        }
        const waiting = waiter.CallInternalRunViews<{ Name: string }>([views[2], views[0], views[1], views[2]]);
        await registered;
        await owner.SharedTabKernel!.Dispose();
        const recovered = await waiting;
        release();
        await original;

        expect(recovered.map(view => view.Results[0].Name)).toEqual(['Entities', 'Users', 'Roles', 'Entities']);
        if (version === 'current') {
            expect(GraphQLWire.Requests).toHaveLength(2);
            expect(promotions).toHaveLength(1);
        } else {
            expect(promotions).toHaveLength(views.length);
        }
    });

    it.each(['success', 'error', 'failover', 'dispose'])('captures early %s before a waiter starts reading', async (outcome) => {
        const { tabs: [first, second] } = await createRunViewTabs(2);
        const owner = first.SharedTabKernel!;
        const waiter = second.SharedTabKernel!;
        const primary = await owner.AcquireRunViewSlot('key', ['Users'], true, true);
        const slot = await waiter.AcquireRunViewSlot('key', ['Users'], true, true);
        expect(slot.Outcome).toBe('wait');
        if (outcome === 'failover') {
            await owner.Dispose();
        } else if (outcome === 'dispose') {
            await waiter.Dispose();
        } else {
            owner.CompleteRunViewSlot(primary.RequestId, 'key', ['Users'], true, primary.Epoch, outcome === 'success'
                ? { Success: true, Data: { Name: 'Ada' } }
                : { Success: false, ErrorMessage: 'original failure' });
        }
        // Delay consumption as if another slot in this batch is still being acquired.
        await new Promise<void>(resolve => setImmediate(resolve));
        const result = expectMicrotaskCompletion(slot.WaitForCoalescedOrFailover!());
        if (outcome === 'success') {
            await expect(result).resolves.toMatchObject({ Outcome: 'coalesced_result', Data: { Name: 'Ada' } });
        } else if (outcome === 'failover') {
            await expect(result).resolves.toMatchObject({ Outcome: 'execute', Epoch: primary.Epoch });
        } else {
            await expect(result).rejects.toThrow(outcome === 'dispose' ? 'disposed' : 'original failure');
        }
    });

    it('keeps only the dense wire representation in the worker and isolates decoded rows and aggregates', async () => {
        const { tabs, host } = await createRunViewTabs(3);
        const aggregate = { expression: 'COUNT(*)', alias: 'total' };
        const metadata = {
            Success: true, RowCount: 1, TotalRowCount: 12, ExecutionTime: 3, UserViewRunID: 'view-run',
            Columns: ['ID', 'Profile'], PrimaryKeyColumnIndices: [0],
            AggregateResults: [{ ...aggregate, value: 12 }], AggregateExecutionTime: 2,
        };
        const row = { ID: 'u-1', Profile: { Names: ['Ada'] } };
        const expected = { ...metadata, Results: [row] };
        GraphQLWire.EnqueueResponse({
            RunViews: [{ ...structuredClone(metadata), RowsJSON: JSON.stringify([[row.ID, row.Profile]]) }],
        });
        const read = (tab: WireTestGraphQLProvider) => tab.CallInternalRunViews<typeof row>([
            { EntityName: 'Users', Aggregates: [aggregate] },
        ]);

        const [[owner], [waiter], [sibling]] = await Promise.all(tabs.map(read));
        expect(host.GetStats().RunViewCoalescedCount).toBe(2);
        owner.Results[0].Profile.Names.push('owner change');
        owner.AggregateResults![0].value = 21;
        expect(waiter).toStrictEqual(expected);
        waiter.Results[0].Profile.Names[0] = 'waiter change';
        waiter.AggregateResults![0].value = 34;
        expect(sibling).toStrictEqual(expected);

        const acquire = vi.spyOn(tabs[1].SharedTabKernel!, 'AcquireRunViewSlot');
        const [warm] = await read(tabs[1]);
        const hit = acquire.mock.settledResults[0];
        const key = acquire.mock.calls[0][0];
        acquire.mockRestore();
        expect(key).toMatch(/^rvs2:/);
        expect(hit.type).toBe('fulfilled');
        if (hit.type === 'fulfilled') {
            expect(hit.value.Outcome).toBe('l1_hit');
            expect(hit.value.Data).toStrictEqual({ ...metadata, RowsJSON: JSON.stringify([[row.ID, row.Profile]]) });
            expect(warm).not.toHaveProperty('RowsJSON');
        }
        expect(warm).toStrictEqual(expected);
        warm.Results.splice(0);
        warm.AggregateResults!.splice(0);
        expect(await read(tabs[2])).toStrictEqual([expected]);
        expect(GraphQLWire.Requests).toHaveLength(1);
    });

    it('avoids expanding escaped and mixed-width text while keeping long plain tuples compact', async () => {
        const { tabs: [owner, reader] } = await createRunViewTabs(2);
        const values = ['x'.repeat(2048), '"'.repeat(2048), '\x01'.repeat(2048), 'x'.repeat(2048) + '羊'];
        const inputs = values.map((_, index) => ({ EntityName: 'Users', ExtraFilter: 'case-' + index }));
        const responses = values.map(value => ({
            Success: true, Columns: ['ID', 'Note'], RowCount: 2,
            RowsJSON: JSON.stringify([[1, value], [2, 'x'.repeat(2048)]]),
        }));
        GraphQLWire.EnqueueResponse({ RunViews: responses });
        const complete = vi.spyOn(owner.SharedTabKernel!, 'CompleteRunViewSlot');
        const first = await owner.CallInternalRunViews(inputs);
        const messages = complete.mock.calls.map(call => call[5]);
        complete.mockRestore();
        expect(messages[0]).toEqual({ Success: true, Data: responses[0] });
        expect(messages.slice(1)).toEqual(first.slice(1).map(Data => ({ Success: true, Data })));
        expect(await reader.CallInternalRunViews(inputs)).toStrictEqual(first);
        expect(GraphQLWire.Requests).toHaveLength(1);
    });

    it('keeps sparse, failed and legacy items decoded while compacting dense views in the same batch', async () => {
        const { tabs: [owner, reader] } = await createRunViewTabs(2);
        const users = { EntityName: 'Users' };
        const inputs = ['dense', 'sparse', 'legacy', 'failed'].map(ExtraFilter => ({ ...users, ExtraFilter }));
        const metadata = { Success: true, RowCount: 1, Columns: ['ID', 'RowsJSON'] };
        GraphQLWire.EnqueueResponse({ RunViews: [
            { ...metadata, RowsJSON: '[[1,"row value"]]' },
            { ...metadata, RowsJSON: JSON.stringify([[2, COLUMNAR_OMITTED_SENTINEL]]) },
            { ...metadata, Results: [{ Data: '{"ID":3}' }] },
            { ...metadata, Success: false, RowsJSON: '[]', ErrorMessage: 'failed' },
        ] });
        const complete = vi.spyOn(owner.SharedTabKernel!, 'CompleteRunViewSlot');
        const first = await owner.CallInternalRunViews(inputs);
        const messages = complete.mock.calls.map(call => call[5]);
        complete.mockRestore();
        expect(messages[0]).toEqual({ Success: true, Data: { ...metadata, RowsJSON: '[[1,"row value"]]' } });
        expect(messages.slice(1)).toEqual(first.slice(1).map(Data => ({ Success: true, Data })));
        expect(first.map(item => item.Results)).toEqual([[{ ID: 1, RowsJSON: 'row value' }], [{ ID: 2 }], [{ ID: 3 }], []]);
        const warm = await reader.CallInternalRunViews(inputs.slice(0, 3));
        expect(warm).toStrictEqual(first.slice(0, 3));
        expect(GraphQLWire.Requests).toHaveLength(1);
    });

    it('coalesces 10 concurrent RunView/RunViewsWithCacheCheck requests to 1 backend query, splits partial batches, isolates mutations, and invalidates on mutation', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            RunViewL1TtlMs: 5_000,
        });
        hostsToDispose.push(host);

        const tabs = Array.from({ length: 10 }, (_, i) => {
            const t = createTestTabProvider({
                sessionId: `rv-tab-${i}`,
                kernelEnv: createKernelWorkerEnv(host),
            });
            providersToDispose.push(t);
            t.SubscribeToCacheInvalidation();
            return t;
        });
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        // Hold the first backend GraphQL response open until all 10 tabs queue their requests
        let releaseBackend!: (val: unknown) => void;
        let backendHoldCount = 0;
        GraphQLWire.EnqueueResponder(async () => {
            backendHoldCount++;
            return new Promise((resolve) => {
                releaseBackend = resolve;
            });
        });

        const concurrentPromises = tabs.map((tab) =>
            tab.CallInternalRunView<{ ID: string; Name: string }>({
                EntityName: 'Users',
                ExtraFilter: 'IsActive=1',
            })
        );
        await flushMicrotasksAndTimers(15);

        expect(backendHoldCount).toBe(1);
        const usersQName = 'RunDynamicView';
        releaseBackend({
            [usersQName]: {
                Success: true,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 4,
                Columns: ['ID', 'Name', 'Email'],
                PrimaryKeyColumnIndices: [0],
                RowsJSON: JSON.stringify([['u-1', 'Ada Lovelace', 'ada@example.com']]),
            },
        });

        const concurrentResults = await Promise.all(concurrentPromises);
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(concurrentResults).toHaveLength(10);
        for (const r of concurrentResults) {
            expect(r.Results[0].Name).toBe('Ada Lovelace');
            expect(r).not.toHaveProperty('RowsJSON');
        }

        // Copy-on-read isolation: mutating Tab 0's result MUST NOT corrupt Tab 1 or Worker L1
        concurrentResults[0].Results[0].Name = 'MUTATED_ON_TAB_0';
        concurrentResults[0].Results.push({ ID: 'u-999', Name: 'Injected', Email: 'bad@example.com' });

        // Warm L1 hit from Tab 3 -> ZERO backend requests, returns unmutated data
        GraphQLWire.Reset();
        const l1HitResult = await tabs[3].CallInternalRunView<{ ID: string; Name: string }>({
            EntityName: 'Users',
            ExtraFilter: 'IsActive=1',
        });
        expect(GraphQLWire.Requests).toHaveLength(0);
        expect(l1HitResult.Results).toHaveLength(1);
        expect(l1HitResult.Results[0].Name).toBe('Ada Lovelace');

        // Partial batch splitting in InternalRunViews: [Users (L1 hit), Roles (miss)] -> wire sees ONLY Roles!
        // Prime Users in InternalRunViews L1 first, then run batch [Users, Roles]
        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            RunViews: [
                {
                    Success: true,
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 2,
                    Results: [{ PrimaryKey: [], EntityID: 'u-entity', Data: JSON.stringify({ ID: 'u-1', Name: 'Ada' }) }],
                },
            ],
        });
        await tabs[1].CallInternalRunViews([{ EntityName: 'Users', ExtraFilter: '1=1' }]);
        expect(GraphQLWire.Requests).toHaveLength(1);

        GraphQLWire.EnqueueResponse({
            RunViews: [
                {
                    Success: true,
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 2,
                    Results: [{ PrimaryKey: [], EntityID: 'r-entity', Data: JSON.stringify({ ID: 'role-1', Name: 'Admin' }) }],
                },
            ],
        });
        const splitBatchResult = await tabs[2].CallInternalRunViews<{ ID: string; Name: string }>([
            { EntityName: 'Users', ExtraFilter: '1=1' },
            { EntityName: 'Roles', ExtraFilter: '1=1' },
        ]);
        // Only ONE additional network call sent, containing ONLY Roles (input array length 1)
        expect(GraphQLWire.Requests).toHaveLength(2);
        const secondVariables = GraphQLWire.LastRequest.variables as { input: Array<{ EntityName: string }> };
        expect(secondVariables.input).toHaveLength(1);
        expect(secondVariables.input[0].EntityName).toBe('Roles');
        expect(splitBatchResult[0].Results[0].Name).toBe('Ada');
        expect(splitBatchResult[1].Results[0].Name).toBe('Admin');

        // Mutation on Users evicts Users L1 across all tabs while leaving Roles L1 intact!
        tabs[0].InvalidateRunViewDedupCache(['Users']);
        await flushMicrotasksAndTimers(20);

        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            RunViews: [
                {
                    Success: true,
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 2,
                    Results: [{ PrimaryKey: [], EntityID: 'u-entity', Data: JSON.stringify({ ID: 'u-1', Name: 'Ada Updated' }) }],
                },
            ],
        });
        const postInvalidationBatch = await tabs[4].CallInternalRunViews<{ ID: string; Name: string }>([
            { EntityName: 'Users', ExtraFilter: '1=1' },
            { EntityName: 'Roles', ExtraFilter: '1=1' },
        ]);
        expect(GraphQLWire.Requests).toHaveLength(1);
        const postInvVars = GraphQLWire.LastRequest.variables as { input: Array<{ EntityName: string }> };
        expect(postInvVars.input).toHaveLength(1);
        expect(postInvVars.input[0].EntityName).toBe('Users');
        expect(postInvalidationBatch[0].Results[0].Name).toBe('Ada Updated');
        expect(postInvalidationBatch[1].Results[0].Name).toBe('Admin'); // Roles stayed cached!

        // RunViewsWithCacheCheck coalescing + BypassCache escape hatch
        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            RunViewsWithCacheCheck: {
                success: true,
                results: [
                    {
                        viewIndex: 0,
                        status: 'stale',
                        maxUpdatedAt: '2026-11-16T10:00:00Z',
                        rowCount: 1,
                        Results: [{ PrimaryKey: [], EntityID: 'e-ent', Data: JSON.stringify({ ID: 'e-1', Name: 'Contacts' }) }],
                    },
                ],
            },
        });
        const ccResults = await Promise.all(
            tabs.slice(0, 5).map((t) =>
                t.RunViewsWithCacheCheck<{ ID: string; Name: string }>([{ params: { EntityName: 'Entities' } }])
            )
        );
        expect(GraphQLWire.Requests).toHaveLength(1);
        for (const r of ccResults) {
            expect(r.success).toBe(true);
            expect(r.results[0].viewIndex).toBe(0);
            expect(r.results[0].results?.[0].Name).toBe('Contacts');
        }
        ccResults[1].results[0].viewIndex = 7;
        ccResults[1].results[0].results![0].Name = 'waiter change';
        expect(ccResults[2].results[0]).toMatchObject({ viewIndex: 0, results: [{ Name: 'Contacts' }] });
        const cached = await tabs[2].RunViewsWithCacheCheck<{ ID: string; Name: string }>([
            { params: { EntityName: 'Entities' } },
            { params: { EntityName: 'Entities' } },
        ]);
        cached.results[0].results![0].Name = 'first slot change';
        expect(cached.results[1]).toMatchObject({ viewIndex: 1, results: [{ Name: 'Contacts' }] });
        expect(GraphQLWire.Requests).toHaveLength(1);

        // BypassCache=true always goes to server directly
        GraphQLWire.EnqueueResponse({
            [usersQName]: {
                Success: true,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                Results: [{ ID: 'u-bypass', Name: 'FreshDB' }],
            },
        });
        const bypassRes = await tabs[0].CallInternalRunView<{ ID: string; Name: string }>({
            EntityName: 'Users',
            ExtraFilter: 'IsActive=1',
            BypassCache: true,
        });
        expect(bypassRes.Results[0].Name).toBe('FreshDB');

        // Failover test: if owner tab executing an in-flight RunView closes mid-flight, waiter takes over cleanly!
        GraphQLWire.Reset();
        let rejectOrIgnoreFirst = false;
        GraphQLWire.EnqueueResponder(async () => {
            return new Promise(() => {
                rejectOrIgnoreFirst = true;
            });
        });
        GraphQLWire.EnqueueResponder(async () => ({
            [usersQName]: {
                Success: true,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 2,
                Results: [{ ID: 'u-failover', Name: 'Recovered By Tab 2' }],
            },
        }));

        const ownerRunView = tabs[8].CallInternalRunView<{ ID: string; Name: string }>({
            EntityName: 'Users',
            ExtraFilter: 'Failover=1',
        });
        const waiterRunView = tabs[9].CallInternalRunView<{ ID: string; Name: string }>({
            EntityName: 'Users',
            ExtraFilter: 'Failover=1',
        });
        await flushMicrotasksAndTimers(15);
        expect(rejectOrIgnoreFirst).toBe(true);
        // Tab 8 closes abruptly -> worker hands execute slot to Tab 9
        tabs[8].DisposeWebSocketResources();
        const recovered = await waiterRunView;
        expect(recovered.Results[0].Name).toBe('Recovered By Tab 2');
        void ownerRunView;
    });

    // ── 5. Single IDB Owner: RAM L1, Read Coalescing & Write Deduplication ────

    it('never caches a failed view result in the worker L1: a batch that failed as a whole does not poison its healthy views (#6278)', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            RunViewL1TtlMs: 5_000,
        });
        hostsToDispose.push(host);
        const tabs = [0, 1].map((i) => {
            const t = createTestTabProvider({ sessionId: `rv-fail-tab-${i}`, kernelEnv: createKernelWorkerEnv(host) });
            providersToDispose.push(t);
            t.SubscribeToCacheInvalidation();
            return t;
        });
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        // MJServer answers a batch it could not run with every view failed: Roles fails only
        // because Users carried a filter the server rejected.
        const batchFailure = { Success: false, RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, Results: [], ErrorMessage: 'Invalid ExtraFilter' };
        GraphQLWire.EnqueueResponse({ RunViews: [batchFailure, batchFailure] });
        const failedBatch = await tabs[0].CallInternalRunViews([
            { EntityName: 'Users', ExtraFilter: "Name = 'x' --" },
            { EntityName: 'Roles', ExtraFilter: '1=1' },
        ]);
        expect(failedBatch.map((r) => r.Success)).toEqual([false, false]);

        // Roles asked alone, from another tab, must reach the server, not the failed copy.
        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            RunViews: [
                { Success: true, RowCount: 1, TotalRowCount: 1, ExecutionTime: 2, Results: [{ PrimaryKey: [], EntityID: 'r-entity', Data: JSON.stringify({ ID: 'role-1', Name: 'Admin' }) }] },
            ],
        });
        const rolesAlone = await tabs[1].CallInternalRunViews<{ ID: string; Name: string }>([{ EntityName: 'Roles', ExtraFilter: '1=1' }]);

        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(rolesAlone[0].Success).toBe(true);
        expect(rolesAlone[0].Results[0].Name).toBe('Admin');
    });

    it('a tab waiting on a failed view keeps its other views, and the failure is not cached for the next ask (#6278)', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            RunViewL1TtlMs: 5_000,
        });
        hostsToDispose.push(host);
        const tabs = [0, 1].map((i) => {
            const t = createTestTabProvider({ sessionId: `rv-wait-tab-${i}`, kernelEnv: createKernelWorkerEnv(host) });
            providersToDispose.push(t);
            t.SubscribeToCacheInvalidation();
            return t;
        });
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        const batchFailure = { Success: false, RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, Results: [], ErrorMessage: 'Invalid ExtraFilter' };
        const roleRow = (name: string) => ({ Success: true, RowCount: 1, TotalRowCount: 1, ExecutionTime: 2, Results: [{ PrimaryKey: [], EntityID: 'r-entity', Data: JSON.stringify({ ID: `role-${name}`, Name: name }) }] });
        let releaseBackend!: (val: unknown) => void;
        GraphQLWire.EnqueueResponder(() => new Promise((resolve) => { releaseBackend = resolve; }));
        GraphQLWire.EnqueueResponse({ RunViews: [roleRow('Second')] });

        const tab0 = tabs[0].CallInternalRunViews([
            { EntityName: 'Users', ExtraFilter: "Name = 'x' --" },
            { EntityName: 'Roles', ExtraFilter: '1=1' },
        ]);
        await flushMicrotasksAndTimers(15);
        const tab1 = tabs[1].CallInternalRunViews<{ ID: string; Name: string }>([
            { EntityName: 'Roles', ExtraFilter: '1=1' },
            { EntityName: 'Roles', ExtraFilter: '2=2' },
        ]);
        await flushMicrotasksAndTimers(15);
        releaseBackend({ RunViews: [batchFailure, batchFailure] });

        const [tab0Outcome, tab1Outcome] = await Promise.allSettled([tab0, tab1]);
        expect(tab0Outcome.status).toBe('fulfilled');
        // The waiting tab is never rejected as a whole: its own view still runs and succeeds.
        expect(tab1Outcome.status).toBe('fulfilled');
        const tab1Results = (tab1Outcome as PromiseFulfilledResult<Awaited<typeof tab1>>).value;
        expect(tab1Results[1].Success).toBe(true);
        expect(tab1Results[1].Results[0].Name).toBe('Second');
        expect(GraphQLWire.Requests).toHaveLength(2);

        // The failure it borrowed was not cached: asking again reaches the server.
        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({ RunViews: [roleRow('Admin')] });
        const again = await tabs[1].CallInternalRunViews<{ ID: string; Name: string }>([{ EntityName: 'Roles', ExtraFilter: '1=1' }]);
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(again[0].Results[0].Name).toBe('Admin');
    });

    it('never caches a cache-check item that failed, so the next tab asks the server (#6278)', async () => {
        const wsRegistry = new FakeWsServerRegistry();
        const host = new SharedTabKernelHost({
            CreateWsClient: wsRegistry.CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            RunViewL1TtlMs: 5_000,
        });
        hostsToDispose.push(host);
        const tabs = [0, 1].map((i) => {
            const t = createTestTabProvider({ sessionId: `cc-fail-tab-${i}`, kernelEnv: createKernelWorkerEnv(host) });
            providersToDispose.push(t);
            t.SubscribeToCacheInvalidation();
            return t;
        });
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        GraphQLWire.EnqueueResponse({
            RunViewsWithCacheCheck: { success: true, results: [{ viewIndex: 0, status: 'error', errorMessage: 'Invalid ExtraFilter' }] },
        });
        const failed = await tabs[0].RunViewsWithCacheCheck([{ params: { EntityName: 'Entities', ExtraFilter: '1=1' } }]);
        expect(failed.results[0].status).toBe('error');

        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            RunViewsWithCacheCheck: {
                success: true,
                results: [{ viewIndex: 0, status: 'stale', maxUpdatedAt: '2026-12-01T10:00:00Z', rowCount: 1,
                    Results: [{ PrimaryKey: [], EntityID: 'e-ent', Data: JSON.stringify({ ID: 'e-1', Name: 'Contacts' }) }] }],
            },
        });
        const fresh = await tabs[1].RunViewsWithCacheCheck<{ ID: string; Name: string }>([{ params: { EntityName: 'Entities', ExtraFilter: '1=1' } }]);
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(fresh.results[0].status).toBe('stale');
        expect(fresh.results[0].results?.[0].Name).toBe('Contacts');
    });

    it('ignores an orphaned kernel_rv_complete after mutation and tab disconnect so stale data does not poison RunView L1', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
            RunViewL1TtlMs: 5_000,
        });
        hostsToDispose.push(host);

        const tab1Port = createPortPair();
        host.AttachPort(tab1Port.HostPort);
        const tab1 = createTestTabProvider({
            sessionId: 'orphan-rv-tab-1',
            kernelEnv: {
                CreateKernelPort: () => tab1Port.ClientPort,
                HeartbeatIntervalMs: 30,
                KernelHandshakeTimeoutMs: 250,
            },
        });

        const tab2Port = createPortPair();
        host.AttachPort(tab2Port.HostPort);
        const tab2 = createTestTabProvider({
            sessionId: 'orphan-rv-tab-2',
            kernelEnv: {
                CreateKernelPort: () => tab2Port.ClientPort,
                HeartbeatIntervalMs: 30,
                KernelHandshakeTimeoutMs: 250,
            },
        });
        providersToDispose.push(tab1, tab2);
        tab1.SubscribeToCacheInvalidation();
        tab2.SubscribeToCacheInvalidation();
        await Promise.all([tab1.SharedTabKernel!.WaitUntilReady(), tab2.SharedTabKernel!.WaitUntilReady()]);

        const cacheKey = 'rv-orphan-epoch-key';
        const scopeKey = tab1.SharedTabKernel!.ScopeKey;

        // 1. Tab 1 acquires an in-flight RunView slot at epoch 0
        const acquired = await tab1.SharedTabKernel!.AcquireRunViewSlot(cacheKey, ['Users'], true, true);
        expect(acquired.Outcome).toBe('execute');

        // 2. A mutation on Users bumps the entity epoch while Tab 1 is in flight
        tab2.SharedTabKernel!.NotifyMutation(['Users']);
        await flushMicrotasksAndTimers(10);

        // 3. Tab 1 disconnects, removing acquired.RequestId from InFlightRunViewsByRequestId
        await tab1.SharedTabKernel!.Dispose();
        await flushMicrotasksAndTimers(10);

        // 4. An orphaned/late kernel_rv_complete for acquired.RequestId arrives at the host
        tab2Port.ClientPort.PostMessage({
            Type: 'kernel_rv_complete',
            RequestId: acquired.RequestId,
            TabId: tab1.SharedTabKernel!.TabId,
            ScopeKey: scopeKey,
            CacheKey: cacheKey,
            EntityNames: ['Users'],
            AllowL1Write: true,
            Epoch: acquired.Epoch,
            Success: true,
            Data: { Results: [{ ID: 'u-1', Name: 'StalePreMutation' }] },
        });
        await flushMicrotasksAndTimers(10);

        // 5. Tab 2 acquiring the same cache key must miss L1 (Outcome: 'execute'), not receive poisoned stale data
        const nextSlot = await tab2.SharedTabKernel!.AcquireRunViewSlot(cacheKey, ['Users'], true, true);
        expect(nextSlot.Outcome).toBe('execute');
        expect(nextSlot.Data).toBeUndefined();

        // 6. Clean up Tab 2's slot, mutate again, and verify a duplicate kernel_rv_complete cannot repopulate L1
        tab2.SharedTabKernel!.CompleteRunViewSlot(nextSlot.RequestId, cacheKey, ['Users'], true, nextSlot.Epoch, {
            Success: true,
            Data: { Results: [{ ID: 'u-1', Name: 'FreshV1' }] },
        });
        await flushMicrotasksAndTimers(10);
        tab2.SharedTabKernel!.NotifyMutation(['Users']);
        await flushMicrotasksAndTimers(10);
        tab2.SharedTabKernel!.CompleteRunViewSlot(nextSlot.RequestId, cacheKey, ['Users'], true, nextSlot.Epoch, {
            Success: true,
            Data: { Results: [{ ID: 'u-1', Name: 'StaleDuplicateV1' }] },
        });
        await flushMicrotasksAndTimers(10);

        const afterDup = await tab2.SharedTabKernel!.AcquireRunViewSlot(cacheKey, ['Users'], true, true);
        expect(afterDup.Outcome).toBe('execute');
        expect(afterDup.Data).toBeUndefined();
    });

    it('routes 10 tabs through a single IDB owner with RAM L1 hits, read coalescing, write deduplication, and reference isolation', async () => {
        const storage = new InstrumentedStorageProvider();
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => storage,
        });
        hostsToDispose.push(host);

        const tabs = Array.from({ length: 10 }, (_, i) => {
            const t = createTestTabProvider({
                sessionId: `idb-tab-${i}`,
                kernelEnv: createKernelWorkerEnv(host),
            });
            providersToDispose.push(t);
            t.SubscribeToCacheInvalidation();
            return t;
        });
        await Promise.all(tabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        expect(tabs[0].LocalStorageProvider.SupportsCrossProcessPersistence).toBe(true);
        expect(tabs[0].LocalStorageProvider.SharedAcrossProcesses).toBe(false);
        expect(tabs[0].LocalStorageProvider.ProcessLocalRegistry).toBe(true);
        expect(tabs[0].LocalStorageProvider.SharesReferences).toBe(false);

        const metadataPayload = { version: 42, entities: [{ Name: 'Users' }, { Name: 'Roles' }] };
        await tabs[0].LocalStorageProvider.SetObject('MJ_Metadata', metadataPayload, 'metadata');
        expect(storage.PhysicalWrites).toBe(1);

        // Identical writes from Tabs 1..9 MUST be deduplicated -> 0 additional IDB writes!
        await Promise.all(
            tabs.slice(1).map((t) => t.LocalStorageProvider.SetObject('MJ_Metadata', { version: 42, entities: [{ Name: 'Users' }, { Name: 'Roles' }] }, 'metadata'))
        );
        expect(storage.PhysicalWrites).toBe(1);

        // Cold pre-seeded key read concurrently across 10 tabs -> 1 physical IDB read (coalesced)
        await storage.SetItem('ColdSeedKey', JSON.stringify({ boot: 'fast' }), 'metadata');
        const readsBeforeCold = storage.PhysicalReads;
        const coldReads = await Promise.all(
            tabs.map((t) => t.LocalStorageProvider.GetObject<{ boot: string }>('ColdSeedKey', 'metadata'))
        );
        expect(storage.PhysicalReads - readsBeforeCold).toBe(1);
        for (const r of coldReads) {
            expect(r).toEqual({ boot: 'fast' });
        }

        // Subsequent Tab 1..9 reads of MJ_Metadata -> 0 physical IDB reads (100% Worker L1 RAM)
        const readsBeforeWarm = storage.PhysicalReads;
        const warmMetas = await Promise.all(
            tabs.slice(1).map((t) => t.LocalStorageProvider.GetObject<typeof metadataPayload>('MJ_Metadata', 'metadata'))
        );
        expect(storage.PhysicalReads - readsBeforeWarm).toBe(0);

        // Mutating Tab 1's hydrated object does not affect Tab 2 or Worker L1
        warmMetas[0]!.entities.push({ Name: 'Tampered' });
        const checkMeta = await tabs[2].LocalStorageProvider.GetObject<typeof metadataPayload>('MJ_Metadata', 'metadata');
        expect(checkMeta!.entities).toHaveLength(2);

        const stats = await tabs[0].GetSharedTabKernelStats();
        expect(stats!.StorageL1HitCount).toBeGreaterThanOrEqual(9);
        expect(stats!.StorageCoalescedReadCount).toBeGreaterThanOrEqual(1);
        expect(stats!.StorageIdbDeduplicatedWriteCount).toBe(9);
    });

    async function openStorageTab(storage: InstrumentedStorageProvider, maxEntries = 8) {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => storage,
            StorageL1MaxEntries: maxEntries,
        });
        hostsToDispose.push(host);
        const tab = createTestTabProvider({ sessionId: 'storage-writer', kernelEnv: createKernelWorkerEnv(host) });
        providersToDispose.push(tab);
        tab.SubscribeToCacheInvalidation();
        const client = tab.SharedTabKernel!;
        await client.WaitUntilReady();
        return client;
    }

    it('persists differences that a sampled content digest cannot distinguish', async () => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage);
        const bytes = new Uint8Array(128);
        const changed = bytes.slice();
        changed[1] = 42;
        const cases = [
            [bytes, changed],
            [bytes.buffer, changed.buffer],
            [{ id: BigInt(1) }, { id: BigInt(2) }],
            [{ a: undefined }, {}],
            [[undefined], new Array(1)],
            [{ n: 0 }, { n: -0 }],
        ];
        for (const [index, values] of cases.entries()) {
            const Key = 'item-' + index;
            for (const Value of values) await client.SendStorageRequest('set_item', { Key, Value });
            expect(await storage.GetItem(Key)).toStrictEqual(values[1]);
        }
        expect(storage.PhysicalWrites).toEqual(2 * cases.length);
    });

    it('deduplicates only confirmed identical resident writes, including after a failed write', async () => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage, 1);
        const write = (n: number) => client.SendStorageRequest('set_item', {
            Key: 'one', Value: { rows: [{ n, created: new Date(1234) }] },
        });
        await Promise.all([write(1), write(1)]);
        expect(storage.PhysicalWrites).toBe(1);
        vi.spyOn(storage, 'SetItem').mockRejectedValueOnce(new Error('disk full'));
        await expect(write(2)).rejects.toThrow('disk full');
        const read = await client.SendStorageRequest('get_item', { Key: 'one' });
        expect(read.Value).toEqual({ rows: [{ n: 1, created: new Date(1234) }] });
        await write(2);
        expect(storage.PhysicalWrites).toBe(2);
        await client.SendStorageRequest('set_item', { Key: 'two', Value: 1 });
        // A different writer can change backing storage after eviction.
        await storage.SetItem('one', 'other');
        await write(2);
        expect(storage.PhysicalWrites).toBe(5);
        expect(await storage.GetItem('one')).toEqual({ rows: [{ n: 2, created: new Date(1234) }] });
    });

    it('does not replay a rejected worker mutation outside the queue while newer writes proceed', async () => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage);
        const fallback = new InstrumentedStorageProvider();
        const proxy = new SharedTabKernelStorageProvider(() => client, () => fallback);
        vi.spyOn(storage, 'SetItem').mockRejectedValueOnce(new Error('write failed'));
        const failed = expect(proxy.SetObject('key', 'old')).rejects.toThrow('write failed');
        await Promise.all([failed, proxy.SetItem('key', 'new')]);
        expect(fallback.PhysicalWrites).toBe(0);
        expect(await storage.GetItem('key')).toBe('new');
        vi.spyOn(storage, 'Remove').mockRejectedValueOnce(new Error('remove failed'));
        await expect(proxy.Remove('key')).rejects.toThrow('remove failed');
        expect(fallback.PhysicalRemoves).toBe(0);
        vi.spyOn(client, 'SendStorageRequest').mockRejectedValueOnce(new Error('disconnected'));
        await proxy.SetItem('offline', 42);
        expect(await fallback.GetItem('offline')).toBe(42);
    });

    it.each(['get_item', 'get_items'] as const)('does not let a late %s replace a newer write', async operation => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const single = vi.spyOn(storage, 'GetItem').mockReturnValueOnce(gate.then(() => 'old'));
        const batch = vi.spyOn(storage, 'GetItems').mockReturnValueOnce(gate.then(() => new Map([['key', 'old']])));
        const pending = client.SendStorageRequest(operation, { Key: 'key', Keys: ['key'] });
        await vi.waitFor(() => expect(operation === 'get_item' ? single : batch).toHaveBeenCalled());
        await client.SendStorageRequest('set_item', { Key: 'key', Value: 'new' });
        release();
        await pending;
        expect((await client.SendStorageRequest('get_item', { Key: 'key' })).Value).toBe('new');
    });

    it.each(['remove', 'clear_category'] as const)('orders %s with writes and keeps distinct categories independent', async operation => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage);
        const target = { Key: 'b::c', Category: 'a' };
        const separate = { Key: 'c', Category: 'a::b' };
        await client.SendStorageRequest('set_item', { ...target, Value: 'first' });
        await client.SendStorageRequest('set_item', { ...separate, Value: 'other' });
        expect((await client.SendStorageRequest('get_item', target)).Value).toEqual('first');

        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const save = storage.SetItem.bind(storage);
        const write = vi.spyOn(storage, 'SetItem').mockImplementationOnce(async (key, value, category) => {
            await gate;
            await save(key, value, category);
        });
        const slow = client.SendStorageRequest('set_item', { ...target, Value: 'second' });
        await vi.waitFor(() => expect(write).toHaveBeenCalled());
        const remove = client.SendStorageRequest(operation, target);
        await client.SendStorageRequest('set_item', { ...separate, Value: 'other2' });
        release();
        await Promise.all([slow, remove]);
        expect((await client.SendStorageRequest('get_item', target)).Value).toBeNull();
        expect((await client.SendStorageRequest('get_item', separate)).Value).toBe('other2');
        await client.SendStorageRequest('set_item', { ...target, Value: 'second' });
        expect(await storage.GetItem(target.Key, target.Category)).toBe('second');
    });

    it.each([0, 4])('isolates cold keys and coalesced waiters from a sharing provider at L1 capacity %i', async capacity => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage, capacity);
        const shared = { version: 1 };
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const batch = vi.spyOn(storage, 'GetItems').mockReturnValueOnce(gate.then(() => new Map([['a', shared], ['b', shared]])));
        const first = client.SendStorageRequest('get_items', { Keys: ['a', 'b'] });
        await vi.waitFor(() => expect(batch).toHaveBeenCalled());
        const second = client.SendStorageRequest('get_item', { Key: 'a' });
        await vi.waitFor(async () => expect((await client.GetKernelStats())?.StorageCoalescedReadCount).toBe(1));
        release();
        const [result, waiter] = await Promise.all([first, second]);
        const a = result.Items![0][1] as typeof shared;
        a.version++;
        expect(result.Items![1][1]).toEqual({ version: 1 });
        expect(waiter.Value).toEqual({ version: 1 });
        expect(shared.version).toBe(1);
        shared.version = 3;
        if (capacity) expect((await client.SendStorageRequest('get_item', { Key: 'a' })).Value).toEqual({ version: 1 });
    });

    it('touches identical writes without retaining signatures for evicted keys', async () => {
        const storage = new InstrumentedStorageProvider();
        const client = await openStorageTab(storage, 2);
        for (const Key of ['a', 'b', 'a', 'c', 'a', 'b']) await client.SendStorageRequest('set_item', { Key, Value: 'v' });
        expect(storage.PhysicalWrites).toBe(4);
    });

    it('drops and replaces a stale-schema RunView slot immediately via LocalCacheManager without a 60s write hold', async () => {
        const storage = new InstrumentedStorageProvider();
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => storage,
        });
        hostsToDispose.push(host);

        const tab = createTestTabProvider({
            sessionId: 'schema-stale-tab-0',
            kernelEnv: createKernelWorkerEnv(host),
        });
        providersToDispose.push(tab);
        tab.SubscribeToCacheInvalidation();
        await tab.SharedTabKernel!.WaitUntilReady();
        await flushMicrotasksAndTimers(20);

        const provider = tab.LocalStorageProvider;
        expect(provider.SharedAcrossProcesses).toBe(false);
        expect(provider.ProcessLocalRegistry).toBe(true);

        const entityName = 'Users';
        const fp = `${entityName}|_|_|-1|0|_|_`;
        const params: RunViewParams = { EntityName: entityName };
        const staleRows = [{ ID: 'u-1', Name: 'StaleRow' }];
        const freshRows = [{ ID: 'u-1', Name: 'FreshRow', NewCol: 'v2' }];

        const oldMetadata = {
            AllowCaching: true,
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
            Fields: [
                { Name: 'ID', __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z') },
                { Name: 'Name', __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z') },
            ],
        };
        const newMetadata = {
            AllowCaching: true,
            __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
            Fields: [
                ...oldMetadata.Fields,
                { Name: 'NewCol', __mj_UpdatedAt: new Date('2026-02-01T00:00:00Z') },
            ],
        };

        const g = GetGlobalObjectStore();
        const previousManager = g['___SINGLETON__LocalCacheManager'];
        const spy = vi.spyOn(Metadata.prototype, 'EntityByName');
        try {
            delete g['___SINGLETON__LocalCacheManager'];
            const cacheManager = LocalCacheManager.Instance;
            await cacheManager.Initialize(provider, { evictionSweepIntervalMs: 0 });

            // 1. Seed a cached RunView slot under the pre-migration schema.
            spy.mockReturnValue(oldMetadata as unknown as ReturnType<Metadata['EntityByName']>);
            await cacheManager.SetRunViewResult(fp, params, staleRows, '2026-01-01T00:00:00Z');
            const oldHash = cacheManager.ComputeSchemaHash(undefined, entityName)!;
            const seeded = await cacheManager.GetRunViewResult(fp);
            expect(seeded?.schemaHash).toBe(oldHash);
            expect(seeded?.results).toEqual(staleRows);

            // Registry stays process-local (never written to the worker-owned store).
            expect(await storage.GetItem('__MJ_CACHE_REGISTRY__', CacheCategory.Metadata)).toBeNull();

            // 2. Simulate post-migration reload with a new column in entity metadata.
            delete g['___SINGLETON__LocalCacheManager'];
            const postMigrationManager = LocalCacheManager.Instance;
            await postMigrationManager.Initialize(provider, { evictionSweepIntervalMs: 0 });
            spy.mockReturnValue(newMetadata as unknown as ReturnType<Metadata['EntityByName']>);
            const newHash = postMigrationManager.ComputeSchemaHash(undefined, entityName)!;
            expect(newHash).not.toBe(oldHash);

            // First serving read misses on schema hash and immediately drops the stale slot.
            const miss = await postMigrationManager.GetRunViewResult(fp);
            expect(miss).toBeNull();
            await flushMicrotasksAndTimers(20);
            expect(storage.PhysicalRemoves).toBeGreaterThanOrEqual(1);

            // Immediate write-back lands right away (no 60s rolling-deploy write hold).
            await postMigrationManager.SetRunViewResult(fp, params, freshRows, '2026-02-01T00:00:00Z');

            // Subsequent read hits cache with fresh rows and the new schema hash.
            const hit = await postMigrationManager.GetRunViewResult(fp);
            expect(hit).not.toBeNull();
            expect(hit?.schemaHash).toBe(newHash);
            expect(hit?.results).toEqual(freshRows);
        } finally {
            spy.mockRestore();
            if (previousManager !== undefined) {
                g['___SINGLETON__LocalCacheManager'] = previousManager;
            } else {
                delete g['___SINGLETON__LocalCacheManager'];
            }
        }
    });

    // ── 6. Graceful Fallback to BroadcastChannel + Web Locks ─────────────────

    it('automatically falls back to BroadcastChannel + Web Locks when SharedWorker is unavailable, errors, or times out', async () => {
        const fallbackHub = new FakeFallbackBroadcastHub();
        const locks = new FakeWebLocks();

        // Case A: SharedWorker unavailable (Mobile Safari / DisableSharedWorker=true)
        const makeFallbackEnv = (extra?: Partial<SharedTabKernelEnvironment>): SharedTabKernelEnvironment => ({
            DisableSharedWorker: true,
            CreateBroadcastChannel: (name: string) => fallbackHub.CreateChannel(name),
            Locks: locks,
            HeartbeatIntervalMs: 30,
            ...extra,
        });

        const tabA = createTestTabProvider({
            sessionId: 'safari-tab-a',
            kernelEnv: makeFallbackEnv(),
        });
        const tabB = createTestTabProvider({
            sessionId: 'safari-tab-b',
            kernelEnv: makeFallbackEnv(),
        });
        // Case B: SharedWorker errors before handshake
        const errorWorkerEnv: SharedTabKernelEnvironment = {
            CreateKernelWorker: () => {
                const { ClientPort } = createPortPair();
                const worker: TabKernelWorkerLike = {
                    Port: ClientPort,
                    AddEventListener: (type, cb) => {
                        if (type === 'error') {
                            queueMicrotask(() => cb(new Error('worker script blocked by CSP')));
                        }
                    },
                };
                return worker;
            },
            CreateBroadcastChannel: (name: string) => fallbackHub.CreateChannel(name),
            Locks: locks,
        };
        const tabC = createTestTabProvider({
            sessionId: 'csp-error-tab-c',
            kernelEnv: errorWorkerEnv,
        });
        // Case C: Handshake timeout fallback
        const silentPortEnv: SharedTabKernelEnvironment = {
            CreateKernelPort: () => {
                const { ClientPort } = createPortPair();
                return ClientPort; // Never attached to any host -> triggers timeout!
            },
            KernelHandshakeTimeoutMs: 25,
            CreateBroadcastChannel: (name: string) => fallbackHub.CreateChannel(name),
            Locks: locks,
        };
        const tabD = createTestTabProvider({
            sessionId: 'timeout-tab-d',
            kernelEnv: silentPortEnv,
        });
        providersToDispose.push(tabA, tabB, tabC, tabD);
        tabA.SubscribeToCacheInvalidation();
        tabB.SubscribeToCacheInvalidation();
        tabC.SubscribeToCacheInvalidation();
        tabD.SubscribeToCacheInvalidation();

        const [readyA, readyB, readyC, readyD] = await Promise.all([
            tabA.SharedTabKernel!.WaitUntilReady(),
            tabB.SharedTabKernel!.WaitUntilReady(),
            tabC.SharedTabKernel!.WaitUntilReady(),
            tabD.SharedTabKernel!.WaitUntilReady(),
        ]);

        expect(readyA).toBe(false);
        expect(readyB).toBe(false);
        expect(readyC).toBe(false);
        expect(readyD).toBe(false);
        expect(tabA.SharedTabKernel!.Mode).toBe('fallback');
        expect(tabB.SharedTabKernel!.Mode).toBe('fallback');
        expect(tabC.SharedTabKernel!.Mode).toBe('fallback');
        expect(tabD.SharedTabKernel!.Mode).toBe('fallback');

        await flushMicrotasksAndTimers(25);
        // BroadcastChannel + Web Locks elected strictly 1 leader among Tabs A..D sharing the same scope
        const leaders = [tabA, tabB, tabC, tabD].filter((t) => t.SharedTabKernel!.IsLeader);
        expect(leaders).toHaveLength(1);
        expect(GraphQLWsWire.Clients).toHaveLength(1);
    });

    // ── 7. Reproducible BEFORE vs AFTER 10-Tab Stress Benchmark ──────────────

    it('captures reproducible BEFORE vs AFTER benchmark improvements across 10 concurrent tabs', async () => {
        const tabCount = 10;

        // ── BEFORE: 10 isolated tabs with no SharedTabKernel (1 WS per tab, 10 backend calls, 10 IDB reads & writes)
        const beforeWsRegistry = new FakeWsServerRegistry();
        const beforeIdb = new InstrumentedStorageProvider();
        const beforeMetaPayload = { version: 99, entities: Array.from({ length: 120 }, (_, i) => ({ Name: `Entity_${i}` })) };
        await beforeIdb.SetItem('MJ_Metadata', JSON.stringify(beforeMetaPayload), 'metadata');
        beforeIdb.PhysicalReads = 0;
        beforeIdb.PhysicalWrites = 0;

        const beforeTabs: Array<{ Provider: WireTestGraphQLProvider; DirectWs: KernelWsClientLike }> = [];
        const beforeStatusReceived: number[] = Array(tabCount).fill(0);
        const beforeSubs: Array<{ unsubscribe: () => void }> = [];

        const beforeT0 = performance.now();
        for (let i = 0; i < tabCount; i++) {
            const p = createTestTabProvider({
                sessionId: `before-tab-${i}`,
                kernelEnv: null,
            });
            providersToDispose.push(p);
            const wsFactory = beforeWsRegistry.CreateFactory();
            const directWs = wsFactory({
                Url: 'ws://localhost:4000/graphql',
                ConnectionParams: () => ({ Authorization: 'Bearer tok' }),
                KeepAliveMs: 30_000,
                ConnectionAckWaitTimeoutMs: 10_000,
                RetryAttempts: 3,
                ShouldRetry: () => true,
            });
            beforeSubs.push(
                { unsubscribe: directWs.Subscribe({ Query: 'subscription CacheInvalidation { cacheInvalidation { EntityName } }' }, { Next: () => {}, Error: () => {}, Complete: () => {} }) },
                { unsubscribe: directWs.Subscribe({ Query: `subscription StatusUpdates($sessionId: String!) { statusUpdates(sessionId: $sessionId) { message } }`, Variables: { sessionId: `before-tab-${i}` } }, { Next: () => { beforeStatusReceived[i]++; }, Error: () => {}, Complete: () => {} }) }
            );
            beforeTabs.push({ Provider: p, DirectWs: directWs });
        }

        const beforeHydrateT0 = performance.now();
        await Promise.all(
            beforeTabs.slice(1).map(async () => {
                const raw = await beforeIdb.GetItem<string>('MJ_Metadata', 'metadata');
                return raw ? JSON.parse(raw) : null;
            })
        );
        const beforeHydrateMs = Math.max(0.01, performance.now() - beforeHydrateT0);
        const beforeIdbHydrateReads = beforeIdb.PhysicalReads;

        const benchUsersQName = 'RunDynamicView';
        GraphQLWire.Reset();
        for (let i = 0; i < tabCount; i++) {
            GraphQLWire.EnqueueResponse({
                [benchUsersQName]: {
                    Success: true,
                    RowCount: 5,
                    TotalRowCount: 5,
                    ExecutionTime: 3,
                    Columns: ['ID', 'Name'],
                    PrimaryKeyColumnIndices: [0],
                    RowsJSON: JSON.stringify([['1', 'Row']]),
                },
            });
        }
        await Promise.all(
            beforeTabs.map(({ Provider }) =>
                Provider.CallInternalRunView({ EntityName: 'Users', ExtraFilter: 'IsActive=1' })
            )
        );
        const beforeBackendCalls = GraphQLWire.Requests.length;

        const beforeWriteStart = beforeIdb.PhysicalWrites;
        await Promise.all(
            beforeTabs.map(() =>
                beforeIdb.SetItem('UserState', JSON.stringify(beforeMetaPayload), 'state')
            )
        );
        const beforeIdbWrites = beforeIdb.PhysicalWrites - beforeWriteStart;

        const beforeStreamT0 = performance.now();
        for (let m = 0; m < 100; m++) {
            for (let i = 0; i < tabCount; i++) {
                beforeWsRegistry.PushStatusUpdate(`before-tab-${i}`, `msg-${m}`);
            }
        }
        const beforeStreamMs = Math.max(0.01, performance.now() - beforeStreamT0);
        const beforeTotalMs = performance.now() - beforeT0;

        for (const s of beforeSubs) s.unsubscribe();
        for (const { DirectWs } of beforeTabs) DirectWs.Dispose();

        // ── AFTER: 10 concurrent tabs multiplexed through SharedTabKernelHost ──
        const afterWsRegistry = new FakeWsServerRegistry();
        const afterIdb = new InstrumentedStorageProvider();
        const afterHost = new SharedTabKernelHost({
            CreateWsClient: afterWsRegistry.CreateFactory(),
            CreateStorageProvider: () => afterIdb,
        });
        hostsToDispose.push(afterHost);

        const afterStatusReceived: number[] = Array(tabCount).fill(0);
        const afterSubs: Array<{ unsubscribe: () => void }> = [];
        const afterTabs: WireTestGraphQLProvider[] = [];

        const afterT0 = performance.now();
        for (let i = 0; i < tabCount; i++) {
            const tab = createTestTabProvider({
                sessionId: `after-tab-${i}`,
                kernelEnv: createKernelWorkerEnv(afterHost),
            });
            providersToDispose.push(tab);
            tab.SubscribeToCacheInvalidation();
            afterSubs.push(
                tab.PushStatusUpdates(`after-tab-${i}`).subscribe(() => {
                    afterStatusReceived[i]++;
                })
            );
            afterTabs.push(tab);
        }
        await Promise.all(afterTabs.map((t) => t.SharedTabKernel!.WaitUntilReady()));
        await flushMicrotasksAndTimers(20);

        // Tab 0 writes MJ_Metadata once; Tab 1..9 hydrate from SharedWorker L1 RAM
        await afterTabs[0].LocalStorageProvider.SetObject('MJ_Metadata', beforeMetaPayload, 'metadata');
        const afterReadsBeforeHydrate = afterIdb.PhysicalReads;
        const afterHydrateT0 = performance.now();
        await Promise.all(
            afterTabs.slice(1).map((t) => t.LocalStorageProvider.GetObject('MJ_Metadata', 'metadata'))
        );
        const afterHydrateMs = Math.max(0.01, performance.now() - afterHydrateT0);
        const afterIdbHydrateReads = afterIdb.PhysicalReads - afterReadsBeforeHydrate;

        GraphQLWire.Reset();
        GraphQLWire.EnqueueResponse({
            [benchUsersQName]: {
                Success: true,
                RowCount: 5,
                TotalRowCount: 5,
                ExecutionTime: 3,
                Results: [{ ID: '1', Name: 'Row' }],
            },
        });
        await Promise.all(
            afterTabs.map((tab) => tab.CallInternalRunView({ EntityName: 'Users', ExtraFilter: 'IsActive=1' }))
        );
        const afterBackendCalls = GraphQLWire.Requests.length;

        const afterWritesBefore = afterIdb.PhysicalWrites;
        await Promise.all(
            afterTabs.map((tab) => tab.LocalStorageProvider.SetObject('UserState', beforeMetaPayload, 'state'))
        );
        const afterIdbWrites = afterIdb.PhysicalWrites - afterWritesBefore;

        const afterStreamT0 = performance.now();
        for (let m = 0; m < 100; m++) {
            for (let i = 0; i < tabCount; i++) {
                afterWsRegistry.PushStatusUpdate(`after-tab-${i}`, `msg-${m}`);
            }
        }
        await flushMicrotasksAndTimers(15);
        const afterStreamMs = Math.max(0.01, performance.now() - afterStreamT0);
        const afterTotalMs = performance.now() - afterT0;

        for (const s of afterSubs) s.unsubscribe();

        const beforeStatsSnapshot = {
            OriginWebSockets: beforeWsRegistry.CreatedClients.length,
            DuplicateBackendRunViews: beforeBackendCalls,
            Tab2To10IdbHydrateReads: beforeIdbHydrateReads,
            Tab2To10HydrateMs: Number(beforeHydrateMs.toFixed(2)),
            IdbWritesForIdenticalPayload: beforeIdbWrites,
            StatusMessagesDelivered: beforeStatusReceived.reduce((a, b) => a + b, 0),
            StreamFanoutMs: Number(beforeStreamMs.toFixed(2)),
            TotalHarnessMs: Number(beforeTotalMs.toFixed(2)),
        };

        const kernelStats = await afterTabs[0].GetSharedTabKernelStats();
        const afterStatsSnapshot = {
            OriginWebSockets: kernelStats!.WsClientCreatedCount,
            DuplicateBackendRunViews: afterBackendCalls,
            Tab2To10IdbHydrateReads: afterIdbHydrateReads,
            Tab2To10HydrateMs: Number(afterHydrateMs.toFixed(2)),
            IdbWritesForIdenticalPayload: afterIdbWrites,
            StatusMessagesDelivered: afterStatusReceived.reduce((a, b) => a + b, 0),
            StreamFanoutMs: Number(afterStreamMs.toFixed(2)),
            TotalHarnessMs: Number(afterTotalMs.toFixed(2)),
        };

        // Emit structured BEFORE vs AFTER summary for benchmark reporting
        console.log('[Wave6B SharedTabKernel 10-Tab Benchmark] BEFORE:', JSON.stringify(beforeStatsSnapshot));
        console.log('[Wave6B SharedTabKernel 10-Tab Benchmark] AFTER :', JSON.stringify(afterStatsSnapshot));

        // Verify massive structural reductions
        expect(beforeStatsSnapshot.OriginWebSockets).toBe(10);
        expect(afterStatsSnapshot.OriginWebSockets).toBe(1);
        expect(beforeStatsSnapshot.DuplicateBackendRunViews).toBe(10);
        expect(afterStatsSnapshot.DuplicateBackendRunViews).toBe(1);
        expect(beforeStatsSnapshot.Tab2To10IdbHydrateReads).toBe(9);
        expect(afterStatsSnapshot.Tab2To10IdbHydrateReads).toBe(0);
        expect(beforeStatsSnapshot.IdbWritesForIdenticalPayload).toBe(10);
        expect(afterStatsSnapshot.IdbWritesForIdenticalPayload).toBe(1);
        expect(afterStatsSnapshot.StatusMessagesDelivered).toBe(1000);
        expect(UUIDsEqual('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001')).toBe(true);
    });
});

// ────────────────────────────────────────────────────────────────────────────
// A tab the worker dropped while it was silent (machine asleep, tab throttled)
// ────────────────────────────────────────────────────────────────────────────

describe('SharedTabKernel — a tab the worker dropped', () => {
    const hosts: SharedTabKernelHost[] = [];
    const providers: WireTestGraphQLProvider[] = [];

    beforeEach(() => {
        GraphQLWire.Reset();
        GraphQLDataProvider.SetSharedWorkerFactory(null);
        GraphQLDataProvider.EnableSharedTabKernel = true;
        GraphQLDataProvider.EnableMultiTabInvalidationMultiplexing = true;
    });

    afterEach(() => {
        for (const p of providers) {
            try {
                p.DisposeWebSocketResources();
            } catch {
                // Ignore cleanup error
            }
        }
        providers.length = 0;
        for (const h of hosts) {
            try {
                h.Dispose();
            } catch {
                // Ignore cleanup error
            }
        }
        hosts.length = 0;
        GraphQLDataProvider.SetSharedWorkerFactory(null);
        ResetGraphQLProviderSingleton();
    });

    it('stops waiting on the worker and runs requests itself once the worker has gone silent', async () => {
        const host = new SharedTabKernelHost({
            CreateWsClient: new FakeWsServerRegistry().CreateFactory(),
            CreateStorageProvider: () => new InstrumentedStorageProvider(),
        });
        hosts.push(host);
        const tab = createTestTabProvider({ sessionId: 'dropped-tab', kernelEnv: createKernelWorkerEnv(host) });
        providers.push(tab);
        tab.SubscribeToCacheInvalidation();
        const kernel = tab.SharedTabKernel!;
        expect(await kernel.WaitUntilReady()).toBe(true);
        expect(kernel.Mode).toBe('worker');

        // The worker's sweep drops the tab as if its heartbeats had stopped for longer than the
        // timeout; it closes the port without telling the tab, which still looks connected.
        host.SweepExpiredTabs(Date.now() + 60_000);
        expect(kernel.IsKernelConnected).toBe(true);

        // A request sent now would wait forever for an acknowledgement from the closed port.
        const NEVER = Symbol('never settled');
        const slot = await Promise.race([
            kernel.AcquireRunViewSlot('dropped-tab-key', ['Users'], true, true),
            new Promise<typeof NEVER>((resolve) => setTimeout(() => resolve(NEVER), 1_000)),
        ]);

        expect(slot).not.toBe(NEVER);
        expect(slot).toMatchObject({ Outcome: 'execute' });
        expect(kernel.Mode).toBe('fallback');
    });
});
