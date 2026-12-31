import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock @memberjunction/global before importing the manager
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        BaseSingleton: class MockBaseSingleton<T> {
            private static _instances = new Map<object, object>();
            protected constructor() {}
            static getInstance<U extends object>(): U {
                let instance = MockBaseSingleton._instances.get(this);
                if (!instance) {
                    const ctor = this as { prototype: U } & (new () => U);
                    instance = new ctor();
                    MockBaseSingleton._instances.set(this, instance);
                }
                return instance as U;
            }
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogStatus: vi.fn(),
        LogError: vi.fn(),
    };
});

import { ClientToolOwnersMatch, ClientToolRequestManager, ResolveClientToolOwnerKey } from '../ClientToolRequestManager';

describe('ClientToolRequestManager', () => {
    let manager: ClientToolRequestManager;
    let mockPublish: ReturnType<typeof vi.fn>;
    const testOwner = '11111111-0000-4000-8000-000000000001';

    beforeEach(() => {
        // Get the singleton (fresh due to mock)
        manager = ClientToolRequestManager.Instance;
        mockPublish = vi.fn();
        manager.SetPublishFunction(mockPublish);
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    describe('RequestClientTool', () => {
        it('should publish a tool request via PubSub', async () => {
            // Start the request but don't await — simulate immediate client response
            const promise = manager.RequestClientTool(
                'req-1', 'NavigateToRecord', { EntityName: 'Members', RecordID: '123' },
                'session-abc', 'run-xyz', 5000, 'Navigate to member', testOwner
            );

            // Verify the publish was called
            expect(mockPublish).toHaveBeenCalledTimes(1);
            const [topic, payload] = mockPublish.mock.calls[0];
            expect(topic).toBe('CLIENT_TOOL_REQUEST');
            expect(payload.RequestID).toBe('req-1');
            expect(payload.ToolName).toBe('NavigateToRecord');
            expect(payload.SessionID).toBe('session-abc');
            expect(payload.AgentRunID).toBe('run-xyz');
            expect(payload.TimeoutMs).toBe(5000);
            expect(JSON.parse(payload.Params)).toEqual({ EntityName: 'Members', RecordID: '123' });

            // Simulate client response
            manager.ReceiveResponse({
                RequestID: 'req-1',
                Success: true,
                Result: { navigated: true }
            }, testOwner);

            const result = await promise;
            expect(result.Success).toBe(true);
            expect(result.Result).toEqual({ navigated: true });
        });

        it('should time out if client does not respond', async () => {
            vi.useFakeTimers();

            const promise = manager.RequestClientTool(
                'req-timeout', 'SlowTool', {},
                'session-1', 'run-1', 100, undefined, testOwner
            );

            // Advance past the timeout
            vi.advanceTimersByTime(150);

            const result = await promise;
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('timed out');
            expect(result.ErrorMessage).toContain('SlowTool');

            vi.useRealTimers();
        });

        it('should return error when PubSub is not configured', async () => {
            manager.SetPublishFunction(null as unknown as (topic: string, payload: Record<string, unknown>) => void);
            // Override to simulate no publish function
            const freshManager = new (ClientToolRequestManager as unknown as new () => ClientToolRequestManager)();

            const result = await freshManager.RequestClientTool(
                'req-no-pubsub', 'SomeTool', {},
                'session-1', 'run-1', 5000
            );

            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('PubSub not configured');
        });
    });

    describe('ReceiveResponse', () => {
        it('should resolve the pending promise when response matches', async () => {
            const promise = manager.RequestClientTool(
                'req-match', 'Tool', {},
                'session-1', 'run-1', 5000, undefined, testOwner
            );

            const found = manager.ReceiveResponse({
                RequestID: 'req-match',
                Success: true,
                Result: 'done'
            }, testOwner);

            expect(found).toBe(true);
            const result = await promise;
            expect(result.Success).toBe(true);
            expect(result.Result).toBe('done');
        });

        it('should return false for unknown request IDs', () => {
            const found = manager.ReceiveResponse({
                RequestID: 'unknown-id',
                Success: true
            }, testOwner);
            expect(found).toBe(false);
        });

        it('should handle error responses', async () => {
            const promise = manager.RequestClientTool(
                'req-err', 'FailTool', {},
                'session-1', 'run-1', 5000, undefined, testOwner
            );

            manager.ReceiveResponse({
                RequestID: 'req-err',
                Success: false,
                ErrorMessage: 'Tool not found on client'
            }, testOwner);

            const result = await promise;
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toBe('Tool not found on client');
        });
    });

    describe('PendingRequestCount', () => {
        it('should track pending requests and decrement on response', async () => {
            expect(manager.PendingRequestCount).toBe(0);

            const promise = manager.RequestClientTool(
                'req-count', 'CountTool', {},
                'session-1', 'run-1', 5000, undefined, testOwner
            );

            expect(manager.PendingRequestCount).toBe(1);

            manager.ReceiveResponse({ RequestID: 'req-count', Success: true }, testOwner);
            await promise;

            expect(manager.PendingRequestCount).toBe(0);
        });

        it('should decrement pending count on timeout', async () => {
            vi.useFakeTimers();

            manager.RequestClientTool(
                'req-count-timeout', 'TimeoutTool', {},
                'session-1', 'run-1', 50, undefined, testOwner
            );

            expect(manager.PendingRequestCount).toBe(1);

            vi.advanceTimersByTime(60);

            // Allow microtask queue to flush
            await vi.runAllTimersAsync();
            expect(manager.PendingRequestCount).toBe(0);

            vi.useRealTimers();
        });
    });

    describe('Session Tools', () => {
        it('should store and retrieve session tools', () => {
            const tools = [
                { Name: 'ToolA', Description: 'Test A', InputSchema: {} },
                { Name: 'ToolB', Description: 'Test B', InputSchema: {} }
            ];

            expect(manager.SetSessionTools('session-1', tools, testOwner)).toBe(true);
            const retrieved = manager.GetSessionTools('session-1');
            expect(retrieved).toHaveLength(2);
            expect(retrieved[0].Name).toBe('ToolA');
        });

        it('should return empty array for unknown sessions', () => {
            const tools = manager.GetSessionTools('unknown-session');
            expect(tools).toEqual([]);
        });

        it('should clear session tools', () => {
            expect(manager.SetSessionTools('session-clear', [{ Name: 'X', Description: 'X', InputSchema: {} }], testOwner)).toBe(true);
            expect(manager.GetSessionTools('session-clear')).toHaveLength(1);

            manager.ClearSession('session-clear');
            expect(manager.GetSessionTools('session-clear')).toEqual([]);
        });

        it('should evict the least-recently-used session beyond the session cap', () => {
            const tool = { Name: 'X', Description: 'X', InputSchema: {} };
            const max = (ClientToolRequestManager as unknown as { MAX_SESSIONS: number }).MAX_SESSIONS;
            for (let i = 0; i < max + 5; i++) {
                manager.SetSessionTools(`cap-${i}`, [tool], testOwner);
            }
            expect(manager.GetSessionTools('cap-0')).toEqual([]);
            expect(manager.GetSessionTools(`cap-${max + 4}`)).toHaveLength(1);
        });

        it('should cap the number of tool definitions stored per session', () => {
            const tools = Array.from({ length: ClientToolRequestManager.MAX_TOOLS_PER_SESSION + 50 }, (_, i) => (
                { Name: `T${i}`, Description: 'd', InputSchema: {} }
            ));
            expect(manager.SetSessionTools('big-session', tools, testOwner)).toBe(true);
            expect(manager.GetSessionTools('big-session')).toHaveLength(ClientToolRequestManager.MAX_TOOLS_PER_SESSION);
        });
    });

    describe('Ownership binding', () => {
        const owner = 'AA11BB22-0000-4000-8000-000000000001';
        const attacker = 'CC33DD44-0000-4000-8000-000000000002';

        it('rejects cross-user responses without resolving the pending request', async () => {
            const promise = manager.RequestClientTool(
                'req-owned', 'Tool', {},
                'session-owned-1', 'run-1', 5000, 'desc', owner
            );

            expect(mockPublish.mock.calls[0][1].OwnerUserID).toBe(owner);
            expect(manager.GetRequestOwner('req-owned')).toBe(owner);
            expect(manager.ReceiveResponse({ RequestID: 'req-owned', Success: false }, attacker)).toBe(false);
            expect(manager.ReceiveResponse({ RequestID: 'req-owned', Success: false })).toBe(false);
            expect(manager.PendingRequestCount).toBe(1);

            expect(manager.ReceiveResponse({ RequestID: 'req-owned', Success: true, Result: 'ok' }, owner.toLowerCase())).toBe(true);
            const result = await promise;
            expect(result.Success).toBe(true);
            expect(result.Result).toBe('ok');
            manager.ClearSession('session-owned-1');
        });

        it('binds session owner on SetSessionTools and rejects conflicting writers until cleared', () => {
            const toolA = [{ Name: 'A', Description: 'A', InputSchema: {} }];
            const toolB = [{ Name: 'B', Description: 'B', InputSchema: {} }];

            expect(manager.SetSessionTools('session-owned-2', toolA, owner)).toBe(true);
            expect(manager.GetSessionOwner('session-owned-2')).toBe(owner);
            expect(manager.SetSessionTools('session-owned-2', toolB, attacker)).toBe(false);
            expect(manager.GetSessionTools('session-owned-2')).toEqual(toolA);

            expect(manager.SetSessionTools('session-owned-2', toolB, owner.toLowerCase())).toBe(true);
            expect(manager.GetSessionTools('session-owned-2')).toEqual(toolB);

            manager.ClearSession('session-owned-2');
            expect(manager.GetSessionOwner('session-owned-2')).toBeUndefined();
        });

        it('isolates scoped anonymous guests sharing the same user ID (case-sensitive scopes)', async () => {
            const sharedAnonId = '99999999-0000-4000-8000-000000000009';
            const guestA = ResolveClientToolOwnerKey({
                ID: sharedAnonId,
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: 'VisitorAbC',
            });
            const guestB = ResolveClientToolOwnerKey({
                ID: sharedAnonId,
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: 'Visitorabc',
            });
            const scopedGuest = ResolveClientToolOwnerKey({
                ID: sharedAnonId,
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: 'VisitorAbC',
                MagicLinkScope: { ResourceID: 'res-scope-1' },
            });
            const unscopedGuest = ResolveClientToolOwnerKey({
                ID: sharedAnonId,
                IsMagicLinkAnonymous: true,
            });

            expect(guestA).toBe(`anon:${sharedAnonId}:VisitorAbC`);
            expect(guestB).toBe(`anon:${sharedAnonId}:Visitorabc`);
            expect(scopedGuest).toBe(`anon:${sharedAnonId}:res-scope-1`);
            expect(unscopedGuest).toBeNull();
            expect(ClientToolOwnersMatch(guestA, guestB)).toBe(false);
            expect(ClientToolOwnersMatch(guestA, guestA)).toBe(true);
            expect(ClientToolOwnersMatch(guestA, sharedAnonId)).toBe(false);

            const toolA = [{ Name: 'GuestTool', Description: 'A', InputSchema: {} }];
            expect(manager.SetSessionTools('session-guest-a', toolA, guestA!)).toBe(true);
            expect(manager.SetSessionTools('session-guest-a', [], guestB!)).toBe(false);

            const promise = manager.RequestClientTool(
                'req-guest-a', 'GuestTool', {},
                'session-guest-a', 'run-g', 5000, 'desc', guestA!
            );
            expect(manager.ReceiveResponse({ RequestID: 'req-guest-a', Success: false }, guestB!)).toBe(false);
            expect(manager.ReceiveResponse({ RequestID: 'req-guest-a', Success: true, Result: 'guest-ok' }, guestA!)).toBe(true);
            expect((await promise).Result).toBe('guest-ok');
            manager.ClearSession('session-guest-a');
        });

        it('rejects RequestClientTool when session is already owned by another user and does not re-bind it', async () => {
            const systemUserId = '55555555-0000-4000-8000-000000000005';
            const sharedAnonId = '99999999-0000-4000-8000-000000000009';
            const guestA = ResolveClientToolOwnerKey({
                ID: sharedAnonId,
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: 'VisitorA',
            })!;

            expect(manager.SetSessionTools('session-owned-by-guest', [{ Name: 'T', Description: 'd', InputSchema: {} }], guestA)).toBe(true);
            mockPublish.mockClear();

            const rejected = await manager.RequestClientTool(
                'req-hijack', 'T', {},
                'session-owned-by-guest', 'run-sys', 5000, 'desc', systemUserId
            );
            expect(rejected.Success).toBe(false);
            expect(rejected.ErrorMessage).toContain('owned by another user');
            expect(mockPublish).not.toHaveBeenCalled();
            expect(manager.GetSessionOwner('session-owned-by-guest')).toBe(guestA);
            expect(manager.PendingRequestCount).toBe(0);
            manager.ClearSession('session-owned-by-guest');
        });

        it('fails closed in ReceiveResponse when the pending request has no owner', async () => {
            vi.useFakeTimers();
            const promise = manager.RequestClientTool(
                'req-unowned', 'Tool', {},
                'session-unowned-req', 'run-u', 50
            );

            expect(manager.GetRequestOwner('req-unowned')).toBeUndefined();
            expect(manager.ReceiveResponse({ RequestID: 'req-unowned', Success: true, Result: 'spoofed' }, attacker)).toBe(false);
            expect(manager.ReceiveResponse({ RequestID: 'req-unowned', Success: true, Result: 'spoofed' })).toBe(false);
            expect(manager.PendingRequestCount).toBe(1);

            vi.advanceTimersByTime(60);
            const result = await promise;
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('timed out');
            vi.useRealTimers();
        });

        it('fails closed in SetSessionTools when ownerUserID is missing or blank', () => {
            const toolA = [{ Name: 'A', Description: 'A', InputSchema: {} }];

            expect(manager.SetSessionTools('session-no-owner', toolA)).toBe(false);
            expect(manager.SetSessionTools('session-no-owner', toolA, '   ')).toBe(false);
            expect(manager.GetSessionTools('session-no-owner')).toEqual([]);
            expect(manager.GetSessionOwner('session-no-owner')).toBeUndefined();
        });

        it('fails closed in RequestClientTool when an existing session is owned and ownerUserID is missing', async () => {
            const toolA = [{ Name: 'A', Description: 'A', InputSchema: {} }];
            expect(manager.SetSessionTools('session-owned-no-caller', toolA, owner)).toBe(true);

            const noOwnerResult = await manager.RequestClientTool(
                'req-no-owner', 'A', {},
                'session-owned-no-caller', 'run-no-owner', 5000
            );
            expect(noOwnerResult.Success).toBe(false);
            expect(noOwnerResult.ErrorMessage).toContain('owned by another user');
            expect(mockPublish).not.toHaveBeenCalled();
            manager.ClearSession('session-owned-no-caller');
        });

        it('keeps owner and tools bound together when GetSessionTools is interleaved with >MaxClientToolSessions registrations', async () => {
            const toolA = [{ Name: 'A', Description: 'A', InputSchema: {} }];
            const toolB = [{ Name: 'B', Description: 'B', InputSchema: {} }];
            const max = (ClientToolRequestManager as unknown as { MAX_SESSIONS: number }).MAX_SESSIONS;

            expect(manager.SetSessionTools('session-active-lru', toolA, owner)).toBe(true);

            // Flood past MaxClientToolSessions while actively reading tools from the victim session.
            for (let i = 0; i < max + 50; i++) {
                expect(manager.SetSessionTools(`flood-${i}`, toolB, attacker)).toBe(true);
                expect(manager.GetSessionTools('session-active-lru')).toEqual(toolA);
            }

            // Owner must still be intact alongside tools (no LRU drift or ownerless session).
            expect(manager.GetSessionOwner('session-active-lru')).toBe(owner);
            expect(manager.GetSessionTools('session-active-lru')).toEqual(toolA);

            // Real owner can still update tools and issue client tool requests.
            expect(manager.SetSessionTools('session-active-lru', toolB, owner)).toBe(true);
            expect(manager.GetSessionTools('session-active-lru')).toEqual(toolB);

            const ownerPromise = manager.RequestClientTool(
                'req-active-owner', 'B', {},
                'session-active-lru', 'run-active-owner', 5000, undefined, owner
            );
            expect(mockPublish).toHaveBeenCalledTimes(1);
            expect(manager.ReceiveResponse({ RequestID: 'req-active-owner', Success: true, Result: 'ok' }, owner)).toBe(true);
            expect((await ownerPromise).Success).toBe(true);

            // Another user is still rejected by both SetSessionTools and RequestClientTool.
            mockPublish.mockClear();
            expect(manager.SetSessionTools('session-active-lru', toolA, attacker)).toBe(false);
            expect(manager.GetSessionTools('session-active-lru')).toEqual(toolB);

            const attackerResult = await manager.RequestClientTool(
                'req-active-attacker', 'A', {},
                'session-active-lru', 'run-active-attacker', 5000, undefined, attacker
            );
            expect(attackerResult.Success).toBe(false);
            expect(attackerResult.ErrorMessage).toContain('owned by another user');
            expect(mockPublish).not.toHaveBeenCalled();

            manager.ClearSession('session-active-lru');
        });

        it('evicts owner and tools atomically on LRU overflow so an inactive session can be re-registered cleanly', () => {
            const toolA = [{ Name: 'A', Description: 'A', InputSchema: {} }];
            const toolB = [{ Name: 'B', Description: 'B', InputSchema: {} }];
            const max = (ClientToolRequestManager as unknown as { MAX_SESSIONS: number }).MAX_SESSIONS;

            expect(manager.SetSessionTools('session-idle-evict', toolA, owner)).toBe(true);
            for (let i = 0; i < max + 5; i++) {
                expect(manager.SetSessionTools(`evict-flood-${i}`, toolB, attacker)).toBe(true);
            }

            expect(manager.GetSessionTools('session-idle-evict')).toEqual([]);
            expect(manager.GetSessionOwner('session-idle-evict')).toBeUndefined();
            expect(manager.SetSessionTools('session-idle-evict', toolB, owner)).toBe(true);
            expect(manager.GetSessionOwner('session-idle-evict')).toBe(owner);
            expect(manager.GetSessionTools('session-idle-evict')).toEqual(toolB);
            manager.ClearSession('session-idle-evict');
        });

        it('binds a session entry with empty Tools when RequestClientTool runs on a brand-new session', async () => {
            const promise = manager.RequestClientTool(
                'req-fresh-bind', 'FreshTool', {},
                'session-fresh-bind', 'run-fresh', 5000, undefined, owner
            );
            expect(manager.GetSessionOwner('session-fresh-bind')).toBe(owner);
            expect(manager.GetSessionTools('session-fresh-bind')).toEqual([]);

            expect(manager.SetSessionTools('session-fresh-bind', [{ Name: 'X', Description: 'd', InputSchema: {} }], attacker)).toBe(false);
            expect(manager.ReceiveResponse({ RequestID: 'req-fresh-bind', Success: true, Result: 'done' }, owner)).toBe(true);
            expect((await promise).Success).toBe(true);
            manager.ClearSession('session-fresh-bind');
        });
    });
});
