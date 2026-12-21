import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { MCPClientManager } from '../MCPClientManager.js';
import type { MCPConnectionConfig, MCPServerConfig } from '../types.js';

describe('MCPClientManager.connect SubstrateActorTarget routing', () => {
    const activeServers: http.Server[] = [];

    afterEach(async () => {
        vi.restoreAllMocks();
        for (const s of activeServers.splice(0)) {
            await new Promise<void>((resolve) => s.close(() => resolve()));
        }
    });

    it('propagates runtime SubstrateActorTarget from public connect() into ate-target-actor HTTP headers and reconnects on target change', async () => {
        const observedTargets: string[] = [];
        const server = http.createServer((req, res) => {
            const target = req.headers['ate-target-actor'];
            if (typeof target === 'string') {
                observedTargets.push(target);
            }
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                let rpcId: number | string | null = 1;
                try {
                    const parsed = JSON.parse(raw) as { id?: number | string; method?: string };
                    rpcId = parsed.id ?? null;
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
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        const connectionId = '11111111-2222-4333-8444-555555555555';
        const serverId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
        const baseConnConfig: MCPConnectionConfig = {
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
                return {
                    Success: true,
                    Results: [{ ...baseConnConfig }],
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

        // First public connect() with runtime SubstrateActorTarget
        const connA = await manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
            SubstrateActorTarget: 'mj-default/actor-alpha',
        });
        expect(connA.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-alpha');
        expect(observedTargets).toContain('mj-default/actor-alpha');

        // Calling connect() again with a DIFFERENT runtime SubstrateActorTarget replaces the transport
        const connB = await manager.connect(connectionId, {
            contextUser,
            skipAutoSync: true,
            skipPermissionCheck: true,
            SubstrateActorTarget: 'mj-default/actor-beta',
        });
        expect(connB.connectionConfig.SubstrateActorTarget).toBe('mj-default/actor-beta');
        expect(observedTargets).toContain('mj-default/actor-beta');

        await manager.disconnect(connectionId, { contextUser, force: true });
    });
});
