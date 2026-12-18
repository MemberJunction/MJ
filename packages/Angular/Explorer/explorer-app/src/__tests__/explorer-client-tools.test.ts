import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { AgentClientSession, type ClientToolDefinition } from '@memberjunction/ai-agent-client';
import { AgentComponentRegistry } from '@memberjunction/ui-primitives-core/core';
import type { RealtimeSessionService } from '@memberjunction/ng-conversations';
import { BuildComponentUITool } from '../lib/component-ui-tool';
import { ExplorerClientTools } from '../lib/explorer-client-tools';

// Only the subscription transport is simulated. The handler, dispatcher, registry, component
// directory, veto events, response encoding and realtime mirror are all production code.
const provider = { ClientToolRequests: vi.fn(), ExecuteGQL: vi.fn() };

type Registration = Parameters<RealtimeSessionService['RegisterAppClientTools']>[0][number];

function setup() {
    const inbound = new Subject<Record<string, object>>();
    provider.ClientToolRequests.mockReturnValue(inbound.asObservable());
    const session = new AgentClientSession();
    Object.defineProperty(session, 'Provider', { get: () => provider });
    const routes = new Map<string, readonly Registration[]>();
    const voice: Pick<RealtimeSessionService, 'ActiveToolPolicy' | 'RegisterAppClientTools' | 'UnregisterAppClientTools'> = {
        get ActiveToolPolicy() { return 'full' as const; },
        RegisterAppClientTools: (tools, owner) => { routes.set(owner ?? '', tools); },
        UnregisterAppClientTools: owner => { routes.delete(owner); },
    };
    const tools = new ExplorerClientTools(session, voice);
    const registry = new AgentComponentRegistry('view');
    const Execute = vi.fn(() => ({ Success: true, Data: { sorted: true } }));
    const grid = registry.Register({
        Type: 'grid', Label: () => 'Orders', State: () => ({ count: 2 }),
        Actions: () => [{ Name: 'sort', Description: 'Sort by order date', Execute }],
    }, { Active: () => true });
    tools.Install([BuildComponentUITool(registry)]);
    session.StartSession('test-session');
    const handler = routes.get('explorer.global')?.[0]?.Handler;
    if (!handler) throw new Error('No realtime binding');
    const request = async (params: object) => {
        const before = provider.ExecuteGQL.mock.calls.length;
        inbound.next({ ClientToolRequest: { RequestID: 'request', ToolName: 'ComponentUI', Params: JSON.stringify(params) } });
        await vi.waitFor(() => expect(provider.ExecuteGQL).toHaveBeenCalledTimes(before + 1));
        const variables = provider.ExecuteGQL.mock.calls[before][1];
        expect(variables.requestID).toBe('request');
        return {
            Success: variables.success,
            ...(variables.result ? { Data: JSON.parse(variables.result) } : { ErrorMessage: variables.errorMessage }),
        };
    };
    return { session, registry, grid, tools, voice, routes, handler, request, Execute };
}

afterEach(() => vi.clearAllMocks());

describe('Explorer browser client tools', () => {
    it('converges subscription and local requests on one registered widget, veto and stale target check', async () => {
        const { session, tools, grid, handler, request, Execute, registry } = setup();
        const after = vi.fn();
        session.ToolExecuted$.subscribe(after);
        expect(tools.Manifest).toHaveLength(1);
        const same = async (params: Record<string, string>) => {
            const fromServer = await request(params);
            expect(await handler(params)).toEqual(fromServer);
            return fromServer;
        };
        expect((await same({ operation: 'describe' })).Success).toBe(true);
        const component = grid.ID;
        for (const operation of ['inspect', 'capabilities']) {
            expect((await same({ operation, component })).Success).toBe(true);
        }
        const command = { operation: 'execute', component, action: 'sort' };
        expect(await same(command)).toMatchObject({ Success: true, Data: { sorted: true } });
        expect(Execute).toHaveBeenCalledTimes(2);
        const veto = session.ToolRequested$.subscribe(event => { event.Cancel = true; });
        expect((await same(command)).Success).toBe(false);
        expect(after).toHaveBeenCalledTimes(8);
        veto.unsubscribe();
        registry.Invalidate();
        expect((await same(command)).Success).toBe(false);
        expect(Execute).toHaveBeenCalledTimes(2);
        expect(provider.ExecuteGQL).toHaveBeenCalledTimes(6);
        session.Dispose();
    });

    it('uses the host policy on each call and never accepts a grant in the argument bag', async () => {
        const { handler, grid, voice, Execute, session } = setup();
        await handler({ operation: 'describe' });
        const component = grid.ID;
        const command = { operation: 'execute', component, action: 'sort' };
        vi.spyOn(voice, 'ActiveToolPolicy', 'get').mockReturnValue('read-only');
        expect(await handler({ operation: 'capabilities', component })).toMatchObject({ Data: { Actions: [] } });
        expect(await handler(command)).toMatchObject({ Success: false });
        expect(await handler({ ...command, ReadOnly: false })).toMatchObject({ Success: false });
        expect(Execute).not.toHaveBeenCalled();
        session.Dispose();
    });

    it('retires a surface handler and restores its shadowed global for both transports', async () => {
        const { tools, routes, session, handler } = setup();
        const override: ClientToolDefinition = {
            Name: 'ComponentUI', Description: 'Temporary', ParameterSchema: {},
            Handler: vi.fn(async () => ({ Success: true })),
        };
        tools.ReplaceSurface([override]);
        const previous = routes.get('explorer.surface')?.[0];
        expect(tools.Manifest).toMatchObject([{ Description: 'Temporary' }]);
        expect(await handler({ operation: 'describe' })).toMatchObject({ Success: false });
        expect(await previous?.Handler({})).toMatchObject({ Success: true });
        tools.ReplaceSurface([]);
        expect(await previous?.Handler({})).toMatchObject({ Success: false });
        expect(await handler({ operation: 'describe' })).toMatchObject({ Success: true });
        expect(override.Handler).toHaveBeenCalledTimes(1);
        tools.Dispose();
        expect(session.GetRegisteredTools()).toEqual([]);
        expect(routes.size).toBe(0);
        session.Dispose();
    });
});
