/**
 * @fileoverview TestConnection on a connection that is not connected records its outcome on the
 * connection row and emits the failure events.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJMCPServerConnectionEntity } from '@memberjunction/core-entities';
import { MCPClientManager } from '../MCPClientManager.js';
import { OAuthAuthorizationRequiredError } from '../oauth/types.js';
import type { MCPClientEvent, MCPConnectionConfig, MCPServerConfig } from '../types.js';

const CONNECTION_ID = '11111111-2222-4333-8444-555555555555';

interface ManagerInternals {
    loadConnectionConfig: () => Promise<Partial<MCPConnectionConfig>>;
    loadServerConfig: () => Promise<Partial<MCPServerConfig>>;
    createTransport: () => Promise<{ close: () => Promise<void> }>;
}

interface ConnectionRow {
    Status: MJMCPServerConnectionEntity['Status'];
    LastConnectedAt: Date | null;
    LastErrorMessage: string | null;
}

describe('MCPClientManager.TestConnection outcome', () => {
    const contextUser = new UserInfo(undefined, { ID: 'user-1', Email: 'test@example.com' });
    let row: ConnectionRow;
    let provider: IMetadataProvider;
    let manager: MCPClientManager;
    let internals: ManagerInternals;
    let events: MCPClientEvent[];

    beforeEach(async () => {
        const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
        vi.spyOn(Client.prototype, 'connect').mockResolvedValue(undefined);
        vi.spyOn(Client.prototype, 'getServerCapabilities').mockReturnValue({});
        vi.spyOn(Client.prototype, 'getServerVersion').mockReturnValue({ name: 'mock-mcp', version: '2.0.0' });

        row = { Status: 'Active', LastConnectedAt: null, LastErrorMessage: null };
        const entity = Object.assign(row, { Load: async () => true, Save: vi.fn(async () => true) });
        provider = { GetEntityObject: async () => entity } as Partial<IMetadataProvider> as IMetadataProvider;

        manager = new MCPClientManager();
        internals = manager as unknown as ManagerInternals;
        vi.spyOn(internals, 'loadConnectionConfig').mockResolvedValue({ ID: CONNECTION_ID, MCPServerID: 's-1' });
        vi.spyOn(internals, 'loadServerConfig').mockResolvedValue({ Name: 'Mock', DefaultAuthType: 'None' });
        vi.spyOn(internals, 'createTransport').mockResolvedValue({ close: async () => undefined });
        events = [];
        for (const type of ['connected', 'disconnected', 'connectionError', 'authorizationRequired'] as const) {
            manager.AddEventListener(type, (event) => events.push(event));
        }
    });
    afterEach(() => { vi.restoreAllMocks(); });

    const test = () => manager.TestConnection(CONNECTION_ID, { contextUser, provider, skipPermissionCheck: true });

    it('saves the error and emits connectionError when the server cannot be reached', async () => {
        vi.spyOn(internals, 'createTransport').mockRejectedValue(new Error('connection refused'));
        const result = await test();
        expect(result).toMatchObject({ success: false, error: 'connection refused' });
        expect(row).toMatchObject({ Status: 'Error', LastErrorMessage: 'connection refused' });
        expect(events.map((e) => e.type)).toEqual(['connectionError']);
    });

    it('emits authorizationRequired with the URL and keeps the row when OAuth is needed', async () => {
        vi.spyOn(internals, 'createTransport').mockRejectedValue(
            new OAuthAuthorizationRequiredError('authorize first', 'https://auth.example.com/go', 'state-1', new Date())
        );
        expect((await test()).success).toBe(false);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: 'authorizationRequired',
            data: { authorizationUrl: 'https://auth.example.com/go', stateParameter: 'state-1' },
        });
        expect(row).toMatchObject({ Status: 'Active', LastErrorMessage: null });
    });

    it('clears an earlier error and saves the connection time when the test passes', async () => {
        row.Status = 'Error';
        row.LastErrorMessage = 'connection refused';
        expect((await test()).success).toBe(true);
        expect(row).toMatchObject({ Status: 'Active', LastErrorMessage: null });
        expect(row.LastConnectedAt).toBeInstanceOf(Date);
        expect(manager.IsConnected(CONNECTION_ID)).toBe(false);
    });

    it('keeps an inactive connection inactive when the test passes', async () => {
        row.Status = 'Inactive';
        expect((await test()).success).toBe(true);
        expect(row.Status).toBe('Inactive');
        expect(row.LastConnectedAt).toBeInstanceOf(Date);
    });
});
