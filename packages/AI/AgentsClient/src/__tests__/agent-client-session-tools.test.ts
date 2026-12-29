import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Subject, Observable } from 'rxjs';
import { AgentClientSession } from '../generic/AgentClientSession';
import { ClientToolRegistry } from '../generic/ClientToolRegistry';
import {
    ClientToolMetadata,
    ClientToolRequestEvent,
    ClientToolResultEvent,
    SessionError,
} from '../generic/AgentClientTypes';

// ---------------------------------------------------------------------------
// Mock helpers
// ---------------------------------------------------------------------------

/**
 * Create a fake GraphQLDataProvider with the methods AgentClientSession needs.
 * Exposes the underlying Subject so tests can push tool-request payloads.
 */
function createMockProvider() {
    const toolRequestSubject = new Subject<Record<string, unknown>>();
    return {
        ClientToolRequests: vi.fn((_sessionId: string): Observable<Record<string, unknown>> => {
            return toolRequestSubject.asObservable();
        }),
        ExecuteGQL: vi.fn().mockResolvedValue({ data: true }),
        /** Push tool requests into the subscription from test code */
        _toolRequestSubject: toolRequestSubject,
    };
}

/** The mock for GraphQLAIClient.RunAIAgentFromConversationDetail */
const mockRunAIAgentFromConversationDetail = vi.fn().mockResolvedValue({
    success: true,
    errorMessage: undefined,
    executionTimeMs: 42,
});

/**
 * Mock GraphQLAIClient constructor so RunAgent / RunAgentFromConversationDetail
 * don't hit a real GraphQL endpoint. Must use a real function (not arrow) so it
 * is new-able.
 */
vi.mock('@memberjunction/graphql-dataprovider', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/graphql-dataprovider');
    return {
        ...actual,
        GraphQLAIClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
            this.RunAIAgentFromConversationDetail = mockRunAIAgentFromConversationDetail;
        }),
    };
});

/** Suppress LogStatus / LogError console noise */
vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/core');
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

// ---------------------------------------------------------------------------
// Tests — Tool Decoration & Management (no provider needed)
// ---------------------------------------------------------------------------

describe('AgentClientSession — Tool Decoration & Management', () => {
    let session: AgentClientSession;
    let registry: ClientToolRegistry;

    beforeEach(() => {
        registry = new ClientToolRegistry();
        session = new AgentClientSession(registry);

        // Simulate session ID assignment (normally set by StartSession)
        (session as unknown as { _sessionId: string })._sessionId = 'test-session';

        // Mock the private sendToolDefinitionsToServer method since we don't have
        // a real GraphQL provider in unit tests
        vi.spyOn(
            session as unknown as { sendToolDefinitionsToServer: (id: string, tools: ClientToolMetadata[]) => Promise<void> },
            'sendToolDefinitionsToServer'
        ).mockResolvedValue(undefined);
    });

    afterEach(() => {
        session.Dispose();
    });

    describe('RegisterToolDecorator + DecorateAndSendTools', () => {
        it('should decorate a tool with runtime context and send to server', async () => {
            const baseTool: ClientToolMetadata = {
                Name: 'ShowEntityForm',
                Description: 'Open an entity form',
                InputSchema: {
                    type: 'object',
                    properties: {
                        EntityName: { type: 'string' },
                        RecordID: { type: 'string' }
                    },
                    required: ['EntityName', 'RecordID']
                },
                Category: 'display'
            };

            session.RegisterToolDecorator('ShowEntityForm', (tool, ctx) => ({
                ...tool,
                Description: `Open an entity form. Available: ${ctx.AvailableEntities.join(', ')}`,
                InputSchema: {
                    ...tool.InputSchema,
                    properties: {
                        EntityName: {
                            type: 'string',
                            enum: ctx.AvailableEntities,
                            description: 'Entity to display'
                        },
                        RecordID: { type: 'string' }
                    }
                }
            }));

            session.SetDecoratorContext({
                AvailableEntities: ['Members', 'Organizations'],
                CurrentAppName: 'Knowledge Hub',
                CustomContext: {}
            });

            await session.DecorateAndSendTools([baseTool]);

            const spy = vi.mocked(
                (session as unknown as { sendToolDefinitionsToServer: (id: string, tools: ClientToolMetadata[]) => Promise<void> })
                    .sendToolDefinitionsToServer
            );
            expect(spy).toHaveBeenCalledTimes(1);
            const [sessionID, tools] = spy.mock.calls[0];
            expect(sessionID).toBe('test-session');
            expect(tools).toHaveLength(1);
            expect(tools[0].Description).toContain('Members');
            expect(tools[0].Description).toContain('Organizations');
            expect((tools[0].InputSchema as Record<string, unknown>).properties).toHaveProperty('EntityName');
        });

        it('should pass through undecorated tools unchanged', async () => {
            const baseTool: ClientToolMetadata = {
                Name: 'NavigateToRecord',
                Description: 'Open a record',
                InputSchema: { type: 'object' }
            };

            await session.DecorateAndSendTools([baseTool]);

            const spy = vi.mocked(
                (session as unknown as { sendToolDefinitionsToServer: (id: string, tools: ClientToolMetadata[]) => Promise<void> })
                    .sendToolDefinitionsToServer
            );
            expect(spy).toHaveBeenCalledTimes(1);
            const tools = spy.mock.calls[0][1];
            expect(tools[0].Description).toBe('Open a record');
        });
    });

    describe('AddClientTool / RemoveClientTool', () => {
        it('should register a tool handler and notify server', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true, Data: 'ok' });

            await session.AddClientTool({
                Name: 'CustomTool',
                Description: 'A custom tool',
                InputSchema: { type: 'object' },
                Handler: handler
            });

            const tool = registry.GetTool('CustomTool');
            expect(tool).toBeDefined();
            expect(tool!.Name).toBe('CustomTool');

            const spy = vi.mocked(
                (session as unknown as { sendToolDefinitionsToServer: (id: string, tools: ClientToolMetadata[]) => Promise<void> })
                    .sendToolDefinitionsToServer
            );
            expect(spy).toHaveBeenCalledTimes(1);
            const tools = spy.mock.calls[0][1] as ClientToolMetadata[];
            expect(tools.some(t => t.Name === 'CustomTool')).toBe(true);
        });

        it('should remove a tool and notify server', async () => {
            registry.Register({
                Name: 'ToRemove',
                Description: 'Will be removed',
                ParameterSchema: {},
                Handler: vi.fn().mockResolvedValue({ Success: true })
            });

            await session.RemoveClientTool('ToRemove');

            expect(registry.GetTool('ToRemove')).toBeUndefined();

            const spy = vi.mocked(
                (session as unknown as { sendToolDefinitionsToServer: (id: string, tools: ClientToolMetadata[]) => Promise<void> })
                    .sendToolDefinitionsToServer
            );
            expect(spy).toHaveBeenCalledTimes(1);
            const tools = spy.mock.calls[0][1] as ClientToolMetadata[];
            expect(tools.find(t => t.Name === 'ToRemove')).toBeUndefined();
        });

        it('should allow re-registration of an existing tool', async () => {
            const handler1 = vi.fn().mockResolvedValue({ Success: true, Data: 'v1' });
            const handler2 = vi.fn().mockResolvedValue({ Success: true, Data: 'v2' });

            registry.Register({
                Name: 'Upgradeable',
                Description: 'v1',
                ParameterSchema: {},
                Handler: handler1
            });

            await session.AddClientTool({
                Name: 'Upgradeable',
                Description: 'v2',
                InputSchema: {},
                Handler: handler2
            });

            const tool = registry.GetTool('Upgradeable');
            expect(tool!.Description).toBe('v2');
        });
    });

    describe('RegisterTool / UnregisterTool / GetRegisteredTools', () => {
        it('should register a tool via the public API', () => {
            session.RegisterTool({
                Name: 'TestTool',
                Description: 'A test tool',
                ParameterSchema: { type: 'object' },
                Handler: vi.fn().mockResolvedValue({ Success: true })
            });

            const tools = session.GetRegisteredTools();
            expect(tools).toHaveLength(1);
            expect(tools[0].Name).toBe('TestTool');
        });

        it('should allow re-registration without throwing', () => {
            const handler1 = vi.fn().mockResolvedValue({ Success: true });
            const handler2 = vi.fn().mockResolvedValue({ Success: true });

            session.RegisterTool({
                Name: 'DupTool',
                Description: 'v1',
                ParameterSchema: {},
                Handler: handler1
            });

            session.RegisterTool({
                Name: 'DupTool',
                Description: 'v2',
                ParameterSchema: {},
                Handler: handler2
            });

            const tool = registry.GetTool('DupTool');
            expect(tool!.Description).toBe('v2');
        });

        it('should unregister a tool', () => {
            session.RegisterTool({
                Name: 'Removable',
                Description: 'Will be removed',
                ParameterSchema: {},
                Handler: vi.fn().mockResolvedValue({ Success: true })
            });

            session.UnregisterTool('Removable');
            expect(registry.GetTool('Removable')).toBeUndefined();
        });

        it('should return all registered tools via GetRegisteredTools', () => {
            session.RegisterTool({
                Name: 'ToolA',
                Description: 'First',
                ParameterSchema: {},
                Handler: vi.fn().mockResolvedValue({ Success: true })
            });
            session.RegisterTool({
                Name: 'ToolB',
                Description: 'Second',
                ParameterSchema: {},
                Handler: vi.fn().mockResolvedValue({ Success: true })
            });

            const tools = session.GetRegisteredTools();
            expect(tools).toHaveLength(2);
            const names = tools.map(t => t.Name);
            expect(names).toContain('ToolA');
            expect(names).toContain('ToolB');
        });

        it('should return empty array when nothing is registered', () => {
            expect(session.GetRegisteredTools()).toHaveLength(0);
        });
    });
});

// ===========================================================================
// Session lifecycle tests — spy on private getProvider() to inject mock
// ===========================================================================

describe('AgentClientSession — Session Lifecycle', () => {
    let session: AgentClientSession;
    let registry: ClientToolRegistry;
    let mockProvider: ReturnType<typeof createMockProvider>;

    beforeEach(() => {
        registry = new ClientToolRegistry();
        session = new AgentClientSession(registry);
        mockProvider = createMockProvider();
        mockRunAIAgentFromConversationDetail.mockClear();

        // Spy on the private getProvider() to return our mock
        vi.spyOn(
            session as unknown as { getProvider: () => unknown },
            'getProvider'
        ).mockReturnValue(mockProvider);
    });

    afterEach(() => {
        session.Dispose();
    });

    describe('StartSession', () => {
        it('should subscribe to ClientToolRequests via provider', () => {
            session.StartSession('sess-001');

            expect(mockProvider.ClientToolRequests).toHaveBeenCalledWith('sess-001');
            expect(session.SessionId).toBe('sess-001');
            expect(session.IsActive).toBe(true);
        });

        it('should emit SessionActive$ true on start', () => {
            const values: boolean[] = [];
            session.SessionActive$.subscribe(v => values.push(v));

            session.StartSession('sess-002');

            // StartSession calls StopSession first (emits false) then emits true
            expect(values).toContain(true);
        });

        it('should emit error if provider is not available', () => {
            // Override getProvider to return null
            vi.spyOn(
                session as unknown as { getProvider: () => unknown },
                'getProvider'
            ).mockReturnValue(null);

            const errors: SessionError[] = [];
            session.Error$.subscribe(e => errors.push(e));

            session.StartSession('sess-bad');

            expect(errors).toHaveLength(1);
            expect(errors[0].Message).toContain('provider not available');
        });

        it('should stop previous session when starting a new one', () => {
            session.StartSession('sess-first');
            expect(session.IsActive).toBe(true);

            session.StartSession('sess-second');
            expect(session.SessionId).toBe('sess-second');
            expect(session.IsActive).toBe(true);
        });
    });

    describe('StopSession', () => {
        it('should unsubscribe and deactivate', () => {
            session.StartSession('sess-stop');
            expect(session.IsActive).toBe(true);

            session.StopSession();
            expect(session.IsActive).toBe(false);
            expect(session.SessionId).toBeNull();
        });

        it('should emit SessionActive$ false on stop', () => {
            session.StartSession('sess-stop2');

            const values: boolean[] = [];
            session.SessionActive$.subscribe(v => values.push(v));

            session.StopSession();
            expect(values).toContain(false);
        });

        it('should be safe to call when no session is active', () => {
            expect(() => session.StopSession()).not.toThrow();
        });
    });

    describe('local and subscription dispatch', () => {
        const context = { ReadOnly: true, AgentRunID: 'realtime', TimeoutMs: 50 };
        const params = { ReadOnly: false, AgentRunID: 'untrusted' };
        function register() {
            const Handler = vi.fn(async () => ({ Success: true }));
            const tool = { Name: 'Inspect', Description: 'Inspect', ParameterSchema: {}, Handler };
            session.RegisterTool(tool);
            return tool;
        }

        function subscribeRequest() {
            session.StartSession('session');
            mockProvider._toolRequestSubject.next({
                ClientToolRequest: { RequestID: 'server-id', ToolName: 'Inspect', Params: params, AgentRunID: 'run', TimeoutMs: 50 },
            });
        }

        it('shares registry execution and events but sends exactly one response for the subscription', async () => {
            const tool = register();
            const execute = vi.spyOn(registry, 'Execute');
            const requested: ClientToolRequestEvent[] = [];
            const executed: ClientToolResultEvent[] = [];
            session.ToolRequested$.subscribe(event => requested.push(event));
            session.ToolExecuted$.subscribe(event => executed.push(event));

            subscribeRequest();
            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledOnce());
            await session.InvokeClientTool(tool, params, context);
            await session.InvokeClientTool(tool, params, context);

            expect(execute).toHaveBeenCalledTimes(3);
            expect(tool.Handler.mock.calls).toEqual([[params], [params, context], [params, context]]);
            expect(requested.map(e => e.AgentRunID)).toEqual(['run', 'realtime', 'realtime']);
            expect(new Set(requested.map(e => e.Request.RequestID)).size).toBe(3);
            expect(executed.map(e => e.Request)).toEqual(requested.map(e => e.Request));
            expect(mockProvider.ExecuteGQL).toHaveBeenCalledOnce();
            expect(mockProvider.ExecuteGQL.mock.calls[0][1]).toMatchObject({ requestID: 'server-id', success: true });
        });

        it('honors the synchronous local veto without executing or posting a response', async () => {
            const tool = register();
            const after = vi.fn();
            session.ToolExecuted$.subscribe(after);
            session.ToolRequested$.subscribe(event => {
                event.Cancel = true;
                event.CancelReason = 'Policy';
            });
            expect(await session.InvokeClientTool(tool, params, context)).toEqual({
                Success: false, ErrorMessage: 'Tool dispatch canceled by host: Policy',
            });
            expect(tool.Handler).not.toHaveBeenCalled();
            expect(after).not.toHaveBeenCalled();
            expect(mockProvider.ExecuteGQL).not.toHaveBeenCalled();
        });

        it.each(['missing', 'replaced', 'replaced in hook'])('rejects a local registration that is %s', async mode => {
            const tool = register();
            const replacement = { ...tool, Handler: vi.fn(async () => ({ Success: true })) };
            if (mode === 'missing') session.UnregisterTool(tool.Name);
            if (mode === 'replaced') session.RegisterTool(replacement);
            const before = vi.fn(() => session.RegisterTool(replacement));
            const after = vi.fn();
            session.ToolRequested$.subscribe(before);
            session.ToolExecuted$.subscribe(after);
            expect(await session.InvokeClientTool(tool, params, context)).toMatchObject({ Success: false });
            expect(before).toHaveBeenCalledTimes(mode === 'replaced in hook' ? 1 : 0);
            expect(after).not.toHaveBeenCalled();
            expect(tool.Handler).not.toHaveBeenCalled();
            expect(replacement.Handler).not.toHaveBeenCalled();
            expect(mockProvider.ExecuteGQL).not.toHaveBeenCalled();
        });

        it('does not redirect an inbound request when a synchronous subscriber replaces its tool', async () => {
            const original = register();
            const replacement = { ...original, Handler: vi.fn(async () => ({ Success: true })) };
            session.ToolRequested$.subscribe(() => session.RegisterTool(replacement));
            const after = vi.fn();
            session.ToolExecuted$.subscribe(after);
            subscribeRequest();
            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledOnce());
            expect(mockProvider.ExecuteGQL.mock.calls[0][1]).toMatchObject({ requestID: 'server-id', success: false });
            expect(original.Handler).not.toHaveBeenCalled();
            expect(replacement.Handler).not.toHaveBeenCalled();
            expect(after).not.toHaveBeenCalled();
        });

        it.each(['local', 'subscription'])('settles %s once on timeout, even if the handler resolves later', async route => {
            vi.useFakeTimers();
            try {
                const tool = register();
                let finish = () => {};
                tool.Handler.mockImplementationOnce(() => new Promise(resolve => {
                    finish = () => resolve({ Success: true });
                }));
                const after = vi.fn();
                session.ToolExecuted$.subscribe(after);
                const pending = route === 'local' ? session.InvokeClientTool(tool, params, context) : subscribeRequest();
                await vi.advanceTimersByTimeAsync(context.TimeoutMs);
                if (pending) expect(await pending).toMatchObject({ Success: false, ErrorMessage: expect.stringContaining('timed out') });
                finish();
                await vi.advanceTimersByTimeAsync(0);
                expect(after).toHaveBeenCalledOnce();
                expect(after.mock.calls[0][0].Result).toMatchObject({ Success: false, ErrorMessage: expect.stringContaining('timed out') });
                expect(mockProvider.ExecuteGQL).toHaveBeenCalledTimes(route === 'local' ? 0 : 1);
            } finally {
                vi.useRealTimers();
            }
        });

        it('converts synchronous throws to a failure on both paths', async () => {
            const tool = register();
            tool.Handler.mockImplementation(() => { throw new Error('failed immediately'); });
            const result = await session.InvokeClientTool(tool, params, context);
            expect(result).toMatchObject({ Success: false, ErrorMessage: expect.stringContaining('failed immediately') });
            subscribeRequest();
            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledOnce());
            expect(mockProvider.ExecuteGQL.mock.calls[0][1]).toMatchObject({
                requestID: 'server-id', success: false, errorMessage: result.ErrorMessage,
            });
        });
    });

    describe('handleToolRequest (via subscription)', () => {
        it('should dispatch ToolRequested$ and ToolExecuted$ for incoming requests', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true, Data: 'navigated' });
            session.RegisterTool({
                Name: 'NavigateToRecord',
                Description: 'Navigate',
                ParameterSchema: {},
                Handler: handler,
            });

            const requested: ClientToolRequestEvent[] = [];
            const executed: ClientToolResultEvent[] = [];
            session.ToolRequested$.subscribe(e => requested.push(e));
            session.ToolExecuted$.subscribe(e => executed.push(e));

            session.StartSession('sess-tool');

            // Simulate server sending a tool request
            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-001',
                    ToolName: 'NavigateToRecord',
                    Params: JSON.stringify({ EntityName: 'Users', RecordID: '123' }),
                    TimeoutMs: 5000,
                    AgentRunID: 'run-abc',
                }
            });

            // Wait for async handler execution
            await vi.waitFor(() => expect(executed).toHaveLength(1));

            expect(requested).toHaveLength(1);
            expect(requested[0].Request.ToolName).toBe('NavigateToRecord');
            expect(requested[0].Request.RequestID).toBe('req-001');
            expect(requested[0].AgentRunID).toBe('run-abc');

            expect(executed[0].Result.Success).toBe(true);
            expect(executed[0].Result.Data).toBe('navigated');

            // Handler was called with parsed params
            expect(handler).toHaveBeenCalledWith({
                EntityName: 'Users',
                RecordID: '123',
            });

            // Response sent to server
            expect(mockProvider.ExecuteGQL).toHaveBeenCalledTimes(1);
        });

        it('should handle tool request with object params (not stringified)', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true, Data: 'ok' });
            session.RegisterTool({
                Name: 'MyTool',
                Description: 'test',
                ParameterSchema: {},
                Handler: handler,
            });

            session.StartSession('sess-obj-params');

            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-002',
                    ToolName: 'MyTool',
                    Params: { key: 'value' },
                    TimeoutMs: 5000,
                    AgentRunID: 'run-xyz',
                }
            });

            await vi.waitFor(() => expect(handler).toHaveBeenCalled());
            expect(handler).toHaveBeenCalledWith({ key: 'value' });
        });

        it('should emit error on subscription error', () => {
            const errors: SessionError[] = [];
            session.Error$.subscribe(e => errors.push(e));

            session.StartSession('sess-err');

            mockProvider._toolRequestSubject.error(new Error('connection lost'));

            expect(errors).toHaveLength(1);
            expect(errors[0].Message).toContain('connection lost');
        });

        // ────────────────────────────────────────────────────────────────────
        // Cancel-enforcement: a synchronous ToolRequested$ subscriber can flip
        // event.Cancel = true to veto dispatch. Handler does NOT run,
        // ToolExecuted$ does NOT fire, server receives a failure response.
        // ────────────────────────────────────────────────────────────────────

        it('cancel-enforcement: when subscriber sets Cancel=true, handler does NOT run', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true, Data: 'should not see this' });
            session.RegisterTool({
                Name: 'DeleteRecord',
                Description: 'Destructive',
                ParameterSchema: {},
                Handler: handler,
            });

            // Veto every dispatch
            session.ToolRequested$.subscribe((event) => {
                event.Cancel = true;
                event.CancelReason = 'User declined';
            });

            const executed: ClientToolResultEvent[] = [];
            session.ToolExecuted$.subscribe(e => executed.push(e));

            session.StartSession('sess-cancel');

            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-cancel-001',
                    ToolName: 'DeleteRecord',
                    Params: { recordId: 'abc' },
                    TimeoutMs: 5000,
                    AgentRunID: 'run-cancel-1',
                }
            });

            // Wait for the cancel path's sendToolResponse() to fire (it's async).
            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledTimes(1));

            expect(handler).not.toHaveBeenCalled();
            expect(executed).toHaveLength(0);

            const respVars = mockProvider.ExecuteGQL.mock.calls[0][1] as {
                requestID: string;
                success: boolean;
                errorMessage: string;
            };
            expect(respVars.requestID).toBe('req-cancel-001');
            expect(respVars.success).toBe(false);
            expect(respVars.errorMessage).toBe('Tool dispatch canceled by host: User declined');
        });

        it('cancel-enforcement: Cancel=true without reason produces bare canceled message', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true });
            session.RegisterTool({
                Name: 'SomeTool',
                Description: 'X',
                ParameterSchema: {},
                Handler: handler,
            });

            session.ToolRequested$.subscribe((event) => {
                event.Cancel = true;
                // No CancelReason set
            });

            session.StartSession('sess-cancel-noreason');

            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-cancel-002',
                    ToolName: 'SomeTool',
                    Params: {},
                    TimeoutMs: 5000,
                    AgentRunID: 'run-cancel-2',
                }
            });

            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledTimes(1));

            expect(handler).not.toHaveBeenCalled();
            const respVars = mockProvider.ExecuteGQL.mock.calls[0][1] as { errorMessage: string };
            expect(respVars.errorMessage).toBe('Tool dispatch canceled by host');
        });

        it('cancel-enforcement: Cancel=false (default) still runs the tool — no regression', async () => {
            const handler = vi.fn().mockResolvedValue({ Success: true, Data: 'ran' });
            session.RegisterTool({
                Name: 'NoOpTool',
                Description: 'Y',
                ParameterSchema: {},
                Handler: handler,
            });

            // Subscriber that observes but does NOT cancel
            const observed: ClientToolRequestEvent[] = [];
            session.ToolRequested$.subscribe((event) => {
                observed.push(event);
                // Cancel stays false
            });

            const executed: ClientToolResultEvent[] = [];
            session.ToolExecuted$.subscribe(e => executed.push(e));

            session.StartSession('sess-no-cancel');

            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-nocancel-001',
                    ToolName: 'NoOpTool',
                    Params: {},
                    TimeoutMs: 5000,
                    AgentRunID: 'run-nocancel-1',
                }
            });

            await vi.waitFor(() => expect(executed).toHaveLength(1));

            expect(observed).toHaveLength(1);
            expect(observed[0].Cancel).toBe(false);
            expect(handler).toHaveBeenCalledTimes(1);
            expect(executed[0].Result.Data).toBe('ran');
        });

        it('cancel-enforcement: late mutation (after sync notify) is ignored', async () => {
            // Defensive: an async subscriber that sets Cancel on a microtask
            // shouldn't affect the already-decided dispatch — handleToolRequest
            // reads event.Cancel synchronously after .next() returns.
            const handler = vi.fn().mockResolvedValue({ Success: true });
            session.RegisterTool({
                Name: 'AsyncToolTest',
                Description: 'Z',
                ParameterSchema: {},
                Handler: handler,
            });

            session.ToolRequested$.subscribe((event) => {
                // Mutate on a microtask — too late for handleToolRequest's sync check.
                Promise.resolve().then(() => {
                    event.Cancel = true;
                });
            });

            session.StartSession('sess-late');

            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-late-001',
                    ToolName: 'AsyncToolTest',
                    Params: {},
                    TimeoutMs: 5000,
                    AgentRunID: 'run-late-1',
                }
            });

            await vi.waitFor(() => expect(handler).toHaveBeenCalled());
            // Tool ran — cancel was too late.
            expect(handler).toHaveBeenCalledTimes(1);
        });

        /** Runs one tool request whose handler returns `result`, and gives the variables of the response mutation. */
        async function respondWith(result: { Success: boolean; Data?: Record<string, unknown>; Media?: Array<{ MimeType: string; Base64: string; Width?: number; Height?: number }> }) {
            session.RegisterTool({
                Name: 'GetDashboardScreenshot',
                Description: 'Captures the dashboard',
                ParameterSchema: {},
                Handler: vi.fn().mockResolvedValue(result),
            });
            session.StartSession('sess-media');
            mockProvider._toolRequestSubject.next({
                ClientToolRequest: {
                    RequestID: 'req-media-001',
                    ToolName: 'GetDashboardScreenshot',
                    Params: {},
                    TimeoutMs: 5000,
                    AgentRunID: 'run-media-1',
                }
            });
            await vi.waitFor(() => expect(mockProvider.ExecuteGQL).toHaveBeenCalledTimes(1));
            const [mutation, variables] = mockProvider.ExecuteGQL.mock.calls[0] as [string, Record<string, unknown>];
            return { mutation, variables };
        }

        it('sends the handler result\'s Media as the media JSON of the response', async () => {
            const media = [{ MimeType: 'image/jpeg', Base64: 'QUJD', Width: 1280, Height: 720 }];

            const { mutation, variables } = await respondWith({ Success: true, Data: { width: 1280 }, Media: media });

            expect(mutation).toContain('media: $media');
            expect(variables).toEqual({
                requestID: 'req-media-001',
                success: true,
                result: JSON.stringify({ width: 1280 }),
                errorMessage: undefined,
                media: JSON.stringify(media),
            });
        });

        it.each([
            ['no Media', { Success: true, Data: { width: 1280 } }],
            ['an empty Media list', { Success: true, Data: { width: 1280 }, Media: [] }],
        ])('sends no media when the handler result has %s', async (_case, result) => {
            const { variables } = await respondWith(result);

            expect(variables['media']).toBeUndefined();
            expect(variables['result']).toBe(JSON.stringify({ width: 1280 }));
        });
    });

    describe('RunAgent', () => {
        it('should call GraphQLAIClient.RunAIAgentFromConversationDetail', async () => {
            const result = await session.RunAgent({
                AgentId: 'agent-123',
                Messages: [{ role: 'user', content: 'Hello' }],
            });

            expect(result.Success).toBe(true);
            expect(mockRunAIAgentFromConversationDetail).toHaveBeenCalledTimes(1);

            const callArgs = mockRunAIAgentFromConversationDetail.mock.calls[0][0];
            expect(callArgs.agentId).toBe('agent-123');
        });

        it('should return error when provider is unavailable', async () => {
            vi.spyOn(
                session as unknown as { getProvider: () => unknown },
                'getProvider'
            ).mockReturnValue(null);

            const result = await session.RunAgent({
                AgentId: 'agent-123',
                Messages: [{ role: 'user', content: 'Hello' }],
            });

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('provider not available');
        });

        it('should handle exceptions from GraphQLAIClient gracefully', async () => {
            mockRunAIAgentFromConversationDetail.mockRejectedValueOnce(
                new Error('network failure')
            );

            const result = await session.RunAgent({
                AgentId: 'agent-err',
                Messages: [{ role: 'user', content: 'boom' }],
            });

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('network failure');
        });

        it('should forward progress events to AgentProgress$ and OnProgress callback', async () => {
            const progressEvents: Array<{ StatusMessage: string }> = [];
            session.AgentProgress$.subscribe(p => progressEvents.push(p));

            const onProgress = vi.fn();

            mockRunAIAgentFromConversationDetail.mockImplementationOnce(
                async (params: Record<string, unknown>) => {
                    const cb = params['onProgress'] as (p: Record<string, unknown>) => void;
                    if (cb) {
                        cb({ message: 'Step 1', percentage: 50 });
                    }
                    return { success: true };
                }
            );

            await session.RunAgent({
                AgentId: 'agent-progress',
                Messages: [{ role: 'user', content: 'go' }],
                OnProgress: onProgress,
            });

            expect(progressEvents).toHaveLength(1);
            expect(progressEvents[0].StatusMessage).toBe('Step 1');
            expect(onProgress).toHaveBeenCalledTimes(1);
        });
    });

    describe('RunAgentFromConversationDetail', () => {
        it('should call GraphQLAIClient with correct params', async () => {
            const result = await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-abc',
                AgentId: 'agent-456',
                MaxHistoryMessages: 10,
            });

            expect(result.Success).toBe(true);
            expect(mockRunAIAgentFromConversationDetail).toHaveBeenCalledTimes(1);

            const callArgs = mockRunAIAgentFromConversationDetail.mock.calls[0][0];
            expect(callArgs.userMessageId).toBe('detail-abc');
            expect(callArgs).not.toHaveProperty('conversationDetailId');
            expect(callArgs.agentId).toBe('agent-456');
            expect(callArgs.maxHistoryMessages).toBe(10);
        });

        it('should pass where the reply sits through to the GraphQL client', async () => {
            await session.RunAgentFromConversationDetail({
                UserMessageId: 'user-msg-1',
                AgentId: 'agent-1',
                ReplyParentId: 'manager-reply-1',
                AnnouncedByAgentId: 'manager-1',
            });

            const callArgs = mockRunAIAgentFromConversationDetail.mock.calls.at(-1)![0];
            expect(callArgs.replyParentId).toBe('manager-reply-1');
            expect(callArgs.announcedByAgentId).toBe('manager-1');
        });

        it("should hand the server's reply row to OnAccepted", async () => {
            const onAccepted = vi.fn();
            const reply = { ConversationDetailId: 'reply-1', CreatedAt: new Date('2026-10-12T10:00:00.000Z') };
            mockRunAIAgentFromConversationDetail.mockImplementationOnce(async (params: Record<string, unknown>) => {
                (params['onAccepted'] as (r: typeof reply) => void)(reply);
                return { success: true };
            });

            await session.RunAgentFromConversationDetail({ UserMessageId: 'user-msg-1', AgentId: 'agent-1', OnAccepted: onAccepted });

            expect(onAccepted).toHaveBeenCalledWith(reply);
        });

        it('should forward a history floor, and leave it unset when none is given', async () => {
            const floor = new Date('2026-09-01T12:00:00.000Z');
            await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-floor',
                AgentId: 'agent-floor',
                AgentHistoryFrom: floor,
            });
            await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-no-floor',
                AgentId: 'agent-floor',
                AgentHistoryFrom: null,
            });

            const [withFloor, withoutFloor] = mockRunAIAgentFromConversationDetail.mock.calls.slice(-2).map(c => c[0]);
            expect(withFloor.agentHistoryFrom).toBe(floor);
            expect(withoutFloor.agentHistoryFrom).toBeUndefined();
        });

        it('should return error when provider is unavailable', async () => {
            vi.spyOn(
                session as unknown as { getProvider: () => unknown },
                'getProvider'
            ).mockReturnValue(null);

            const result = await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-xyz',
                AgentId: 'agent-nope',
            });

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('provider not available');
        });

        it('should handle exceptions gracefully', async () => {
            mockRunAIAgentFromConversationDetail.mockRejectedValueOnce(
                new Error('timeout')
            );

            const result = await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-err',
                AgentId: 'agent-err',
            });

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('timeout');
        });

        it('should forward progress events', async () => {
            const progressEvents: Array<{ StatusMessage: string }> = [];
            session.AgentProgress$.subscribe(p => progressEvents.push(p));

            const onProgress = vi.fn();

            mockRunAIAgentFromConversationDetail.mockImplementationOnce(
                async (params: Record<string, unknown>) => {
                    const cb = params['onProgress'] as (p: Record<string, unknown>) => void;
                    if (cb) {
                        cb({ message: 'Loading history', percentage: 25, currentStep: 'load', metadata: {} });
                    }
                    return { success: true };
                }
            );

            await session.RunAgentFromConversationDetail({
                UserMessageId: 'detail-prog',
                AgentId: 'agent-prog',
                OnProgress: onProgress,
            });

            expect(progressEvents).toHaveLength(1);
            expect(progressEvents[0].StatusMessage).toBe('Loading history');
            expect(onProgress).toHaveBeenCalledTimes(1);
            expect(onProgress.mock.calls[0][0]).toHaveProperty('Message', 'Loading history');
        });
    });

    describe('Dispose', () => {
        it('should complete all subjects on dispose', () => {
            const completions = {
                toolRequested: false,
                toolExecuted: false,
                error: false,
                sessionActive: false,
                agentProgress: false,
            };

            session.ToolRequested$.subscribe({ complete: () => { completions.toolRequested = true; } });
            session.ToolExecuted$.subscribe({ complete: () => { completions.toolExecuted = true; } });
            session.Error$.subscribe({ complete: () => { completions.error = true; } });
            session.SessionActive$.subscribe({ complete: () => { completions.sessionActive = true; } });
            session.AgentProgress$.subscribe({ complete: () => { completions.agentProgress = true; } });

            session.Dispose();

            expect(completions.toolRequested).toBe(true);
            expect(completions.toolExecuted).toBe(true);
            expect(completions.error).toBe(true);
            expect(completions.sessionActive).toBe(true);
            expect(completions.agentProgress).toBe(true);
        });

        it('should deactivate the session', () => {
            session.StartSession('sess-dispose');
            expect(session.IsActive).toBe(true);

            session.Dispose();
            expect(session.IsActive).toBe(false);
            expect(session.SessionId).toBeNull();
        });
    });
});
