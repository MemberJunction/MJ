/**
 * A tool that names several scopes runs only when the session holds every one of them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { UserInfo } from '@memberjunction/core';
import type { MCPSessionContext, ToolConfig, ToolScopeInfo } from '../Server.js';

const { authorize } = vi.hoisted(() => ({ authorize: vi.fn() }));

vi.mock('@memberjunction/server', () => ({}));
vi.mock('@memberjunction/api-keys', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/api-keys')>()),
    GetAPIKeyEngine: () => ({ Authorize: authorize }),
}));

import { UserCache } from '@memberjunction/generic-database-provider';
import { CreateSessionToolRegistrar } from '../Server.js';

const user = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Key owner', Email: 'k@example.com', IsActive: true });
const FILES: ToolScopeInfo = { scopePath: 'entity:read', resource: 'MJ: Files' };
const RECORD: ToolScopeInfo = { scopePath: 'entity:read', resource: 'Payroll' };
const execute = vi.fn(async () => 'ran');

/** Calls a tool with these scopes through a session's registrar and returns the text it answers. */
async function call(scopeInfo: ToolConfig['scopeInfo'], session: MCPSessionContext): Promise<string> {
    const registerTool = vi.fn();
    const server = { registerTool } as unknown as McpServer;
    CreateSessionToolRegistrar(server, session, {})({ name: 'T', description: '', parameters: z.object({}), scopeInfo, execute });
    const handler = registerTool.mock.calls[0][2] as (params: object) => Promise<{ content: { text: string }[] }>;
    return (await handler({})).content[0].text;
}

/** An API key session whose key may use only these entities. */
function keyFor(...allowed: string[]): MCPSessionContext {
    authorize.mockImplementation(async (_hash: string, _app: string, _scope: string, resource: string) =>
        ({ Allowed: allowed.includes(resource), Reason: allowed.includes(resource) ? '' : 'not in the key' }));
    return { user, authMethod: 'apiKey', apiKeyHash: 'hash' };
}

beforeEach(() => {
    execute.mockClear();
    authorize.mockReset();
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(user);
});

describe('a tool that names several scopes', () => {
    it('refuses an API key that lacks any one of them, naming the one it lacks', async () => {
        expect(JSON.parse(await call([RECORD, FILES], keyFor('MJ: Files')))).toMatchObject({ error: 'Authorization denied', resource: 'Payroll' });
        expect(JSON.parse(await call([RECORD, FILES], keyFor('Payroll')))).toMatchObject({ error: 'Authorization denied', resource: 'MJ: Files' });
        expect(execute).not.toHaveBeenCalled();
    });

    it('runs for an API key that has them all', async () => {
        expect(await call(() => [RECORD, FILES], keyFor('Payroll', 'MJ: Files'))).toBe('ran');
    });

    it('refuses an empty list rather than skipping the check', async () => {
        expect(JSON.parse(await call([], keyFor('Payroll')))).toMatchObject({ error: 'Authorization denied' });
        expect(execute).not.toHaveBeenCalled();
    });

    it('still takes a single scope', async () => {
        expect(await call(FILES, keyFor('MJ: Files'))).toBe('ran');
        expect(JSON.parse(await call(FILES, keyFor()))).toMatchObject({ error: 'Authorization denied', resource: 'MJ: Files' });
    });
});
