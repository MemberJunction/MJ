/**
 * @fileoverview Regression tests for MCPClientManager.TestConnection concurrency safety.
 * Verifies that TestConnection never tears down an active caller's connection under concurrent
 * connect/test interleavings and probes via an isolated ephemeral transport when disconnected.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';
import type { MCPActiveConnection, MCPConnectionConfig, MCPServerConfig } from '../types.js';

const CONNECTION_ID = '11111111-2222-4333-8444-555555555555';
const SERVER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface MockTransport {
    id: number;
    closed: boolean;
    close: ReturnType<typeof vi.fn>;
}

interface ManagerInternals {
    connections: Map<string, MCPActiveConnection>;
    loadConnectionConfig: (connectionId: string, contextUser: UserInfo) => Promise<MCPConnectionConfig | null>;
    loadServerConfig: (serverId: string, contextUser: UserInfo) => Promise<MCPServerConfig | null>;
    createTransport: (
        serverConfig: MCPServerConfig,
        connectionConfig: MCPConnectionConfig,
        credentials?: unknown
    ) => Promise<MockTransport>;
    updateConnectionStatus: (...args: unknown[]) => Promise<void>;
}

function makeConnectionConfig(): MCPConnectionConfig {
    return {
        ID: CONNECTION_ID,
        MCPServerID: SERVER_ID,
        Name: 'Test MCP Connection',
        CompanyID: '00000000-0000-0000-0000-000000000001',
        Status: 'Active',
        AutoSyncTools: false,
        AutoGenerateActions: false,
        LogToolCalls: false,
        LogInputParameters: false,
        LogOutputContent: false,
    };
}

function makeServerConfig(): MCPServerConfig {
    return {
        ID: SERVER_ID,
        Name: 'Mock MCP Server',
        ServerURL: 'http://127.0.0.1:9999/mcp',
        TransportType: 'StreamableHTTP',
        DefaultAuthType: 'None',
        Status: 'Active',
    };
}

/**
 * Stubs @modelcontextprotocol/sdk Client.prototype methods so tests exercise real
 * MCPClientManager connection/queue/teardown logic without opening network sockets.
 */
async function stubSdkClient(): Promise<void> {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    vi.spyOn(Client.prototype, 'connect').mockImplementation(async function (this: Record<string, unknown>, transport: unknown) {
        this._mockTransport = transport;
        Object.defineProperty(this, 'transport', {
            value: transport,
            configurable: true,
            writable: true,
        });
    });
    vi.spyOn(Client.prototype, 'close').mockImplementation(async function (this: Record<string, unknown>) {
        const transport = this._mockTransport as MockTransport | undefined;
        if (transport) {
            await transport.close();
        }
    });
    vi.spyOn(Client.prototype, 'getServerCapabilities').mockReturnValue({ tools: { listChanged: true } });
    vi.spyOn(Client.prototype, 'getServerVersion').mockReturnValue({ name: 'mock-mcp', version: '2.0.0' });
}

describe('MCPClientManager.TestConnection concurrency safety', () => {
    const contextUser = new UserInfo(undefined, { ID: 'user-1', Email: 'test@example.com' });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not tear down a concurrent caller connection established while TestConnection is racing', async () => {
        await stubSdkClient();

        const manager = new MCPClientManager();
        const internals = manager as unknown as ManagerInternals;

        let transportSeq = 0;
        const createdTransports: MockTransport[] = [];
        let releaseCallerConfigLoad!: () => void;
        let callerConfigLoadStarted!: () => void;
        const callerConfigStarted = new Promise<void>((resolve) => {
            callerConfigLoadStarted = resolve;
        });
        const callerConfigGate = new Promise<void>((resolve) => {
            releaseCallerConfigLoad = resolve;
        });

        let loadCount = 0;
        vi.spyOn(internals, 'loadConnectionConfig').mockImplementation(async () => {
            loadCount++;
            if (loadCount === 1) {
                callerConfigLoadStarted();
                await callerConfigGate;
            }
            return makeConnectionConfig();
        });
        vi.spyOn(internals, 'loadServerConfig').mockResolvedValue(makeServerConfig());
        vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);
        vi.spyOn(internals, 'createTransport').mockImplementation(async () => {
            const t: MockTransport = {
                id: ++transportSeq,
                closed: false,
                close: vi.fn(async () => {
                    t.closed = true;
                }),
            };
            createdTransports.push(t);
            return t;
        });

        const disconnectedEvents: unknown[] = [];
        manager.AddEventListener('disconnected', (evt) => disconnectedEvents.push(evt));

        // 1. Real caller starts connect(); holds the per-connection queue before registering in `connections`.
        const callerConnectPromise = manager.connect(CONNECTION_ID, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
        });
        await callerConfigStarted;

        // 2. While caller's connect() is in flight (IsConnected === false), TestConnection starts concurrently.
        const testPromise = manager.TestConnection(CONNECTION_ID, {
            contextUser,
            skipPermissionCheck: true,
        });

        // 3. Let the caller finish connecting and register conn1.
        releaseCallerConfigLoad();
        const [callerConn, testResult] = await Promise.all([callerConnectPromise, testPromise]);

        // TestConnection succeeded, AND the caller's active connection is still alive and registered.
        expect(testResult.success).toBe(true);
        expect(testResult.serverName).toBe('mock-mcp');
        expect(testResult.serverVersion).toBe('2.0.0');
        expect(manager.IsConnected(CONNECTION_ID)).toBe(true);
        expect((callerConn.transport as unknown as MockTransport).closed).toBe(false);
        expect(disconnectedEvents).toHaveLength(0);
    });

    it('probes with an isolated ephemeral transport when disconnected without mutating active connections', async () => {
        await stubSdkClient();

        const manager = new MCPClientManager();
        const internals = manager as unknown as ManagerInternals;

        let transportSeq = 0;
        const createdTransports: MockTransport[] = [];
        let observedConnectedDuringConnect = false;

        vi.spyOn(internals, 'loadConnectionConfig').mockResolvedValue(makeConnectionConfig());
        vi.spyOn(internals, 'loadServerConfig').mockResolvedValue(makeServerConfig());
        vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);
        vi.spyOn(internals, 'createTransport').mockImplementation(async () => {
            const t: MockTransport = {
                id: ++transportSeq,
                closed: false,
                close: vi.fn(async () => {
                    t.closed = true;
                }),
            };
            createdTransports.push(t);
            observedConnectedDuringConnect = manager.IsConnected(CONNECTION_ID);
            return t;
        });

        const connectedEvents: unknown[] = [];
        const disconnectedEvents: unknown[] = [];
        manager.AddEventListener('connected', (evt) => connectedEvents.push(evt));
        manager.AddEventListener('disconnected', (evt) => disconnectedEvents.push(evt));

        const result = await manager.TestConnection(CONNECTION_ID, {
            contextUser,
            skipPermissionCheck: true,
        });

        expect(result.success).toBe(true);
        expect(result.serverName).toBe('mock-mcp');
        expect(result.serverVersion).toBe('2.0.0');
        expect(result.capabilities?.tools?.listChanged).toBe(true);
        expect(observedConnectedDuringConnect).toBe(false);
        expect(manager.IsConnected(CONNECTION_ID)).toBe(false);
        expect(createdTransports).toHaveLength(1);
        expect(createdTransports[0].closed).toBe(true);
        expect(connectedEvents).toHaveLength(0);
        expect(disconnectedEvents).toHaveLength(0);
    });

    it('reuses an already-active connection without disconnecting it', async () => {
        await stubSdkClient();

        const manager = new MCPClientManager();
        const internals = manager as unknown as ManagerInternals;

        let transportSeq = 0;
        const createdTransports: MockTransport[] = [];

        vi.spyOn(internals, 'loadConnectionConfig').mockResolvedValue(makeConnectionConfig());
        vi.spyOn(internals, 'loadServerConfig').mockResolvedValue(makeServerConfig());
        vi.spyOn(internals, 'updateConnectionStatus').mockResolvedValue(undefined);
        vi.spyOn(internals, 'createTransport').mockImplementation(async () => {
            const t: MockTransport = {
                id: ++transportSeq,
                closed: false,
                close: vi.fn(async () => {
                    t.closed = true;
                }),
            };
            createdTransports.push(t);
            return t;
        });

        const activeConn = await manager.connect(CONNECTION_ID, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
        });
        expect(createdTransports).toHaveLength(1);

        const result = await manager.TestConnection(CONNECTION_ID, {
            contextUser,
            skipPermissionCheck: true,
        });

        expect(result.success).toBe(true);
        expect(result.serverName).toBe('mock-mcp');
        expect(createdTransports).toHaveLength(1);
        expect((activeConn.transport as unknown as MockTransport).closed).toBe(false);
        expect(manager.IsConnected(CONNECTION_ID)).toBe(true);
    });
});
