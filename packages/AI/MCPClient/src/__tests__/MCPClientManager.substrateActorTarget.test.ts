import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';
import type { MCPConnectionConfig, MCPServerConfig } from '../types.js';

describe('MCPClientManager runtime SubstrateActorTarget propagation (P1-11)', () => {
    const activeServers: http.Server[] = [];

    afterEach(async () => {
        vi.restoreAllMocks();
        for (const srv of activeServers.splice(0)) {
            srv.closeAllConnections(); await new Promise<void>((resolve) => srv.close(() => resolve()));
        }
    });

    function createStreamableHttpMockServer(observedTargets: Array<string | undefined>): http.Server {
        const server = http.createServer((req, res) => {
            const target = req.headers['ate-target-actor'];
            if (req.method === 'POST') {
                observedTargets.push(typeof target === 'string' ? target : undefined);
            }
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                let rpcId: number | string | null = 1;
                try {
                    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                        id?: number | string;
                        method?: string;
                    };
                    if (parsed.id !== undefined) {
                        rpcId = parsed.id;
                    }
                    if (parsed.method === 'notifications/initialized') {
                        res.writeHead(202);
                        res.end();
                        return;
                    }
                } catch {
                    // ignore
                }
                const body = JSON.stringify({
                    jsonrpc: '2.0',
                    id: rpcId,
                    result: {
                        protocolVersion: '2025-03-26',
                        capabilities: {},
                        serverInfo: { name: 'mock-substrate-mcp', version: '1.0.0' },
                    },
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(body);
            });
        });
        activeServers.push(server);
        return server;
    }

    it('propagates target A -> B -> default without mutating loaded config and reconnects on default restore', async () => {
        const observedTargets: Array<string | undefined> = [];
        const server = createStreamableHttpMockServer(observedTargets);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const connectionId = '11111111-2222-4333-8444-555555555555';
        const serverId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const sharedLoadedConfig: MCPConnectionConfig = {
            ID: connectionId,
            MCPServerID: serverId,
            Name: 'Substrate MCP Connection',
            CompanyID: '00000000-0000-0000-0000-000000000001',
            Status: 'Active',
            AutoSyncTools: false,
            AutoGenerateActions: false,
            LogToolCalls: false,
            LogInputParameters: false,
            LogOutputContent: false,
        };
        const serverConfig: MCPServerConfig = {
            ID: serverId,
            Name: 'Substrate Router MCP',
            ServerURL: `http://127.0.0.1:${port}/mcp`,
            TransportType: 'StreamableHTTP',
            DefaultAuthType: 'None',
            Status: 'Active',
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                // Return the SAME object reference to prove connect() never mutates loaded config
                return {
                    Success: true,
                    Results: [sharedLoadedConfig],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: MCP Servers') {
                return {
                    Success: true,
                    Results: [{ ...serverConfig }],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const manager = new MCPClientManager();
        const contextUser = new UserInfo(undefined, { ID: 'user-mcp-1', Email: 'mcp@example.com' });

        // 1. Explicit target A
        const connA = await manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
            SubstrateActorTarget: 'mj-default/actor-alpha',
        });
        expect(connA.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-alpha');
        expect(sharedLoadedConfig.SubstrateActorTarget).toBeUndefined();
        expect(observedTargets).toContain('mj-default/actor-alpha');

        // 2. Explicit target B replaces A
        const connB = await manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
            SubstrateActorTarget: 'mj-default/actor-beta',
        });
        expect(connB.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-beta');
        expect(sharedLoadedConfig.SubstrateActorTarget).toBeUndefined();
        expect(observedTargets).toContain('mj-default/actor-beta');

        // 3. Default connect (omitting SubstrateActorTarget) replaces B and restores default (undefined)
        observedTargets.length = 0;
        const connDefault = await manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
        });
        expect(connDefault.connectionConfig.SubstrateActorTarget).toBeUndefined();
        expect(observedTargets.length).toBeGreaterThan(0);
        expect(observedTargets.every((t) => t === undefined)).toBe(true);

        await manager.disconnect(connectionId, { contextUser, force: true });
    });

    it('propagates ate-target-actor on SSE transport (GET stream and POST messages)', async () => {
        const observedGetTargets: Array<string | undefined> = [];
        const observedPostTargets: Array<string | undefined> = [];
        const openSseResponses: http.ServerResponse[] = [];

        const server = http.createServer((req, res) => {
            const target = typeof req.headers['ate-target-actor'] === 'string' ? req.headers['ate-target-actor'] : undefined;
            if (req.method === 'GET' && req.url === '/sse') {
                observedGetTargets.push(target);
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    Connection: 'keep-alive',
                });
                res.write('event: endpoint\ndata: /messages\n\n');
                openSseResponses.push(res);
                return;
            }
            if (req.method === 'POST' && req.url === '/messages') {
                observedPostTargets.push(target);
                const chunks: Buffer[] = [];
                req.on('data', (c: Buffer) => chunks.push(c));
                req.on('end', () => {
                    try {
                        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                            id?: number | string;
                            method?: string;
                        };
                        if (parsed.id !== undefined) {
                            const reply = JSON.stringify({
                                jsonrpc: '2.0',
                                id: parsed.id,
                                result: {
                                    protocolVersion: '2025-03-26',
                                    capabilities: {},
                                    serverInfo: { name: 'mock-sse-mcp', version: '1.0.0' },
                                },
                            });
                            for (const sseRes of openSseResponses) {
                                if (!sseRes.writableEnded) {
                                    sseRes.write(`event: message\ndata: ${reply}\n\n`);
                                }
                            }
                        }
                    } catch {
                        // ignore
                    }
                    res.writeHead(202);
                    res.end();
                });
                return;
            }
            res.writeHead(404);
            res.end();
        });
        activeServers.push(server);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const connectionId = '22222222-3333-4444-8555-666666666666';
        const serverId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: connectionId,
                            MCPServerID: serverId,
                            Name: 'SSE Substrate MCP',
                            CompanyID: '00000000-0000-0000-0000-000000000001',
                            Status: 'Active',
                            AutoSyncTools: false,
                            AutoGenerateActions: false,
                            LogToolCalls: false,
                            LogInputParameters: false,
                            LogOutputContent: false,
                        } satisfies MCPConnectionConfig,
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: serverId,
                        Name: 'SSE Router MCP',
                        ServerURL: `http://127.0.0.1:${port}/sse`,
                        TransportType: 'SSE',
                        DefaultAuthType: 'None',
                        Status: 'Active',
                    } satisfies MCPServerConfig,
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const manager = new MCPClientManager();
        const contextUser = new UserInfo(undefined, { ID: 'user-mcp-sse', Email: 'sse@example.com' });

        try {
            const conn = await manager.connect(connectionId, {
                contextUser,
                skipAutoSync: true,
                skipPermissionCheck: true,
                SubstrateActorTarget: 'mj-default/actor-sse-1',
            });
            expect(conn.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-sse-1');
            expect(observedGetTargets).toEqual(['mj-default/actor-sse-1']);
            expect(observedPostTargets).toContain('mj-default/actor-sse-1');
        } finally {
            await manager.disconnect(connectionId, { contextUser, force: true });
            for (const sseRes of openSseResponses) {
                if (!sseRes.writableEnded) {
                    sseRes.end();
                }
            }
        }
    });

    it('serializes concurrent connect() replacements and disposes superseded transports', async () => {
        const observedTargets: Array<string | undefined> = [];
        const server = createStreamableHttpMockServer(observedTargets);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const connectionId = '33333333-4444-4555-8666-777777777777';
        const serverId = 'cccccccc-dddd-4eee-8fff-000000000000';
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams): Promise<RunViewResult> => {
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: connectionId,
                            MCPServerID: serverId,
                            Name: 'Concurrent Substrate MCP',
                            CompanyID: '00000000-0000-0000-0000-000000000001',
                            Status: 'Active',
                            AutoSyncTools: false,
                            AutoGenerateActions: false,
                            LogToolCalls: false,
                            LogInputParameters: false,
                            LogOutputContent: false,
                        } satisfies MCPConnectionConfig,
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: serverId,
                        Name: 'Concurrent Router MCP',
                        ServerURL: `http://127.0.0.1:${port}/mcp`,
                        TransportType: 'StreamableHTTP',
                        DefaultAuthType: 'None',
                        Status: 'Active',
                    } satisfies MCPServerConfig,
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const manager = new MCPClientManager();
        const contextUser = new UserInfo(undefined, { ID: 'user-mcp-race', Email: 'race@example.com' });
        const disconnectedEvents: string[] = [];
        manager.addEventListener('disconnected', (evt) => {
            disconnectedEvents.push(evt.connectionId);
        });

        const [c1, c2] = await Promise.all([
            manager.connect(connectionId, {
                contextUser,
                skipAutoSync: true,
                skipPermissionCheck: true,
                SubstrateActorTarget: 'mj-default/actor-1',
            }),
            manager.connect(connectionId, {
                contextUser,
                skipAutoSync: true,
                skipPermissionCheck: true,
                SubstrateActorTarget: 'mj-default/actor-2',
            }),
        ]);

        // Serialized: c1 connected first, then was cleanly disconnected before c2 became active
        expect(c1.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-1');
        expect(c2.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-2');
        expect(disconnectedEvents).toContain(connectionId);
        expect(manager.getActiveConnections()).toContain(connectionId);
        const reused = await manager.connect(connectionId, { contextUser, skipAutoSync: true, skipPermissionCheck: true, SubstrateActorTarget: 'mj-default/actor-2' });
        expect(reused).toBe(c2);

        await manager.disconnect(connectionId, { contextUser, force: true });
    });

    it('P1-11: serializes disconnect() behind an in-flight connect() so connect cannot reactivate after disconnect returns', async () => {
        const observedTargets: Array<string | undefined> = [];
        const server = createStreamableHttpMockServer(observedTargets);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const connectionId = '44444444-5555-4666-8777-888888888888';
        const serverId = 'dddddddd-eeee-4fff-8000-111111111111';
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params: RunViewParams): Promise<RunViewResult> => {
            // Delay config lookup slightly so disconnect() arrives while connect() is in flight
            await new Promise((r) => setTimeout(r, 20));
            if (params.EntityName === 'MJ: MCP Server Connections') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: connectionId,
                            MCPServerID: serverId,
                            Name: 'Race Disconnect MCP',
                            CompanyID: '00000000-0000-0000-0000-000000000001',
                            Status: 'Active',
                            AutoSyncTools: false,
                            AutoGenerateActions: false,
                            LogToolCalls: false,
                            LogInputParameters: false,
                            LogOutputContent: false,
                        } satisfies MCPConnectionConfig,
                    ],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [
                    {
                        ID: serverId,
                        Name: 'Race Disconnect Router',
                        ServerURL: `http://127.0.0.1:${port}/mcp`,
                        TransportType: 'StreamableHTTP',
                        DefaultAuthType: 'None',
                        Status: 'Active',
                    } satisfies MCPServerConfig,
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });

        const manager = new MCPClientManager();
        const contextUser = new UserInfo(undefined, { ID: 'user-mcp-disc', Email: 'disc@example.com' });

        const connectPromise = manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
            SubstrateActorTarget: 'mj-default/actor-race',
        });
        const disconnectPromise = manager.disconnect(connectionId, { contextUser, force: true });

        await Promise.all([connectPromise, disconnectPromise]);
        expect(manager.getActiveConnections()).not.toContain(connectionId);
    });
});
