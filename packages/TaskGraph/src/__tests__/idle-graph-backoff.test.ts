/**
 * An idle workflow graph must not cost a full reload on every poll.
 *
 * Production (aidp-next, 7 days of RDS Performance Insights): the dispatcher's per-graph read of
 * `MJ: Tasks WHERE ParentID=…` was 67.5% of all database load — one or two graphs that stayed active
 * for days (waiting on a person, or on a step running elsewhere) re-read as full entity objects every
 * 5-second poll, 0.21–0.39 calls/s, with nothing in them changing.
 *
 * These tests drive `pollOnce` against a mocked provider and count the reads, with `Date` faked so
 * "60 seconds of polling" is a statement about the clock the dispatcher sees.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityEvent, RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import { BuildTaskGraphParentInputPayload, TaskGraphService } from '../TaskGraphService';
import { IdleGraphBackoff } from '../idle-graph-backoff';
import { RegisterTaskGraphKick } from '../task-graph-kick';
import type { TaskAgentRunner } from '../types';

const TEST_USER = { ID: '00000000-0000-4000-8000-000000000001', Name: 'Tester', IsActive: true } as UserInfo;
const WORKFLOW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const GRAPH_ID = 'AAAAAAAA-0000-4000-8000-000000007430';
const POLL_MS = 5_000;
const T0 = new Date('2026-12-08T12:00:00Z').getTime();

type MutableTask = Record<string, unknown> & { ID: string; Status: string; __mj_UpdatedAt: Date };

function makeChild(id: string, status: string, extra: Record<string, unknown> = {}): MutableTask {
    const row: MutableTask = {
        ID: id,
        ParentID: GRAPH_ID,
        TypeID: WORKFLOW_TYPE_ID,
        Name: `Step ${id}`,
        Status: status,
        StepType: 'Agent',
        AgentID: 'agent-1',
        ActionID: null,
        PromptID: null,
        UserID: TEST_USER.ID,
        ClaimedBy: status === 'In Progress' ? 'other-instance' : null,
        ClaimExpiresAt: null,
        NextAttemptAt: null,
        InputPayload: '{}',
        OutputPayload: null,
        Configuration: null,
        ConfigurationObject: null,
        __mj_UpdatedAt: new Date(T0 - 60_000),
        Save: vi.fn().mockResolvedValue(true),
        Load: vi.fn().mockResolvedValue(true),
        ...extra,
    };
    // A BaseEntity's GetAll(): its field values, without the methods.
    row.GetAll = () => Object.fromEntries(Object.entries(row).filter(([, v]) => typeof v !== 'function'));
    return row;
}

/** One workflow graph whose only live step is running on ANOTHER instance — nothing for this one to do. */
function buildHarness(options: { maxConcurrent?: number; idleMaxBackoffSeconds?: number; children?: MutableTask[] } = {}) {
    const parent = {
        ID: GRAPH_ID,
        TypeID: WORKFLOW_TYPE_ID,
        ParentID: null,
        Name: 'Long-running workflow',
        Status: 'In Progress',
        PercentComplete: 50,
        StartedAt: new Date(T0 - 3_600_000),
        CompletedAt: null,
        UserID: TEST_USER.ID,
        AgentID: 'agent-owner-1',
        AgentRunID: 'run-1',
        ConversationDetailID: null,
        __mj_UpdatedAt: new Date(T0 - 60_000),
        InputPayload: JSON.stringify(BuildTaskGraphParentInputPayload({
            continuation: 'none',
            reinvokeDepth: 0,
            failureSemantics: 'block',
            submittedByAgentRunID: 'run-1',
            submittedByUserID: TEST_USER.ID,
        })),
        Load: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
    };
    const children: MutableTask[] = options.children ?? [makeChild('C1', 'Complete'), makeChild('C2', 'In Progress')];

    let childReads = 0;
    const rv = {
        RunView: vi.fn(async (params: RunViewParams) => {
            const filter = params.ExtraFilter ?? '';
            if (params.EntityName === 'MJ: Tasks' && filter === `ParentID='${GRAPH_ID}'`) {
                childReads++;
                return { Success: true, Results: children };
            }
            return { Success: true, Results: [] };
        }),
        RunViews: vi.fn(async () => [
            { Success: true, Results: children.filter((c) => c.Status === 'Pending' || c.Status === 'In Progress').map(() => ({ ParentID: GRAPH_ID })) },
            { Success: true, Results: [{ ID: GRAPH_ID }] },
            { Success: true, Results: [] },
        ]),
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);

    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Tasks') {
                const holder: Record<string, unknown> = {
                    Load: async (id: string) => {
                        if (id !== GRAPH_ID) return false;
                        Object.assign(holder, parent);
                        return true;
                    },
                };
                return holder;
            }
            return { Load: vi.fn().mockResolvedValue(false), Save: vi.fn().mockResolvedValue(true) };
        }),
    } as unknown as IMetadataProvider;

    const agentRunner: TaskAgentRunner = {
        RunAgentForTask: vi.fn().mockResolvedValue({ Success: true, AgentRunID: 'ar-1', Output: {} }),
    };
    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => provider },
        agentRunner,
        TEST_USER,
        {
            InstanceID: 'idle-test',
            MaxConcurrentTasks: options.maxConcurrent ?? 5,
            PollIntervalSeconds: POLL_MS / 1000,
            ...(options.idleMaxBackoffSeconds !== undefined ? { IdleGraphMaxBackoffSeconds: options.idleMaxBackoffSeconds } : {}),
        },
    );
    const internals = dispatcher as unknown as {
        cachedWorkflowTaskTypeID: string;
        running: boolean;
        pollOnce(): Promise<void>;
        claims: Record<string, ReturnType<typeof vi.fn>>;
    };
    internals.cachedWorkflowTaskTypeID = WORKFLOW_TYPE_ID;
    internals.running = true;
    internals.claims.TryClaim = vi.fn().mockResolvedValue(false);
    internals.claims.TryUpdateParentProgress = vi.fn().mockResolvedValue(true);
    internals.claims.TrySettleParent = vi.fn().mockResolvedValue(true);

    /** Advance the clock one poll interval and run one pass. */
    const tick = async () => {
        vi.setSystemTime(Date.now() + POLL_MS);
        await internals.pollOnce();
    };
    return { dispatcher, children, parent, rv, tick, childReads: () => childReads, pollOnce: () => internals.pollOnce() };
}

/** The dispatcher's private parts these tests reach into. */
type DispatcherInternals = {
    idleGraphs: IdleGraphBackoff;
    claims: Record<string, ReturnType<typeof vi.fn>>;
    governance: { HasPendingPausePersistence(id: string): boolean; FlushPendingPausePersistence(...args: unknown[]): Promise<unknown> };
    reconcileOnce(): Promise<void>;
    announceReclaims(...args: unknown[]): Promise<void>;
};

describe('TaskGraphDispatcher — idle graphs are not reloaded on every poll', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(T0);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('reads an unchanged graph far fewer than once per poll over a minute', async () => {
        const h = buildHarness();
        for (let i = 0; i < 12; i++) await h.tick();
        // Without backoff this is 12 — one full child read per 5s poll. With a 60s cap the graph is
        // re-read at +5s, +10s (unchanged twice → rest), then after 10s, 20s and 40s rests.
        expect(h.childReads()).toBeLessThanOrEqual(5);
        expect(h.childReads()).toBeGreaterThanOrEqual(3);
    });

    it('still notices a change made by someone else within the backoff cap', async () => {
        const h = buildHarness();
        for (let i = 0; i < 12; i++) await h.tick();
        const before = h.childReads();
        // Another instance finishes the step — no event reaches this process.
        h.children[1].Status = 'Complete';
        h.children[1].__mj_UpdatedAt = new Date(Date.now());
        for (let i = 0; i < 12; i++) await h.tick(); // one full cap (60s)
        expect(h.childReads()).toBeGreaterThan(before);
    });

    it('wakes a resting graph at once when the dispatcher is kicked (a local submit, retry or resume)', async () => {
        const h = buildHarness();
        for (let i = 0; i < 6; i++) await h.tick();
        const before = h.childReads();
        await h.tick(); // still resting
        expect(h.childReads()).toBe(before);
        h.dispatcher.Kick();
        await vi.waitFor(() => expect(h.childReads()).toBe(before + 1));
    });

    it('wakes resting graphs when an AI Agent Request is saved in this process (a person answered a step)', async () => {
        const h = buildHarness();
        for (let i = 0; i < 6; i++) await h.tick();
        const before = h.childReads();
        const unsubscribe = (h.dispatcher as unknown as { subscribeToWakeEvents(): () => void }).subscribeToWakeEvents();
        try {
            MJGlobal.Instance.RaiseEvent({
                event: MJEventType.ComponentEvent,
                eventCode: BaseEntity.BaseEventCode,
                component: null as unknown as BaseEntity,
                args: { type: 'save', entityName: 'MJ: AI Agent Requests', baseEntity: null, payload: null } as BaseEntityEvent,
            });
            await h.pollOnce(); // same instant: only a wake can explain a read now
            expect(h.childReads()).toBe(before + 1);
        } finally {
            unsubscribe();
        }
    });

    it('never rests past a scheduled retry', async () => {
        const due = new Date(T0 + 30_000);
        const h = buildHarness({
            children: [makeChild('C1', 'Complete'), makeChild('C2', 'In Progress'), makeChild('C3', 'Pending', { NextAttemptAt: due, AgentID: null, ActionID: 'act-1' })],
        });
        const readsAt = new Map<number, number>();
        for (let i = 0; i < 9; i++) {
            await h.tick();
            readsAt.set(Date.now() - T0, h.childReads());
        }
        // The pass at +30s (the retry's moment) or the first one after it must read the graph.
        expect(readsAt.get(35_000)! - readsAt.get(25_000)!).toBeGreaterThanOrEqual(1);
    });

    it('does not rest any graph on a pass that ran out of capacity', async () => {
        const h = buildHarness({ maxConcurrent: 0 });
        for (let i = 0; i < 6; i++) await h.tick();
        expect(h.childReads()).toBe(6);
    });

    it('polls every tick when IdleGraphMaxBackoffSeconds is 0 (backoff off)', async () => {
        const h = buildHarness({ idleMaxBackoffSeconds: 0 });
        for (let i = 0; i < 6; i++) await h.tick();
        expect(h.childReads()).toBe(6);
    });
});

describe('TaskGraphDispatcher — a resting graph is never slept through real work (PR #7440 review)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(T0);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('a wake that lands while a pass is in flight is not overwritten by that pass', async () => {
        const h = buildHarness();
        const internals = h.dispatcher as unknown as DispatcherInternals;
        await h.tick(); // first observation
        // The next pass loads the graph; while it is still running, a step of it finishes here.
        const realRunView = h.rv.RunView.getMockImplementation()!;
        h.rv.RunView.mockImplementationOnce(async (params: RunViewParams) => {
            const result = await realRunView(params);
            internals.idleGraphs.Wake(GRAPH_ID);
            return result;
        });
        await h.tick();
        const before = h.childReads();
        await h.tick(); // the poll right after the wake must read the graph
        expect(h.childReads()).toBe(before + 1);
    });

    it('a claim heartbeat (ClaimExpiresAt and __mj_UpdatedAt only) does not reset the rest', async () => {
        const h = buildHarness();
        for (let i = 0; i < 12; i++) {
            // Worst case: the running step's owner heartbeats before every poll.
            h.children[1].ClaimExpiresAt = new Date(Date.now() + 120_000);
            h.children[1].__mj_UpdatedAt = new Date(Date.now());
            await h.tick();
        }
        expect(h.childReads()).toBeLessThanOrEqual(5);
    });

    it('keeps reading a graph whose scheduled retry is past due but was not claimed (app clock ahead of the DB)', async () => {
        const due = new Date(T0 + 30_000);
        const h = buildHarness({
            children: [makeChild('C1', 'Complete'), makeChild('C2', 'In Progress'), makeChild('C3', 'Pending', { NextAttemptAt: due, AgentID: null, ActionID: 'act-1' })],
        });
        // TryClaim is refused (the harness default) — the database clock says the retry is not due yet.
        for (let i = 0; i < 7; i++) await h.tick(); // to +35s
        const before = h.childReads();
        for (let i = 0; i < 5; i++) await h.tick(); // +40s..+60s
        expect(h.childReads()).toBe(before + 5);
    });

    it('keeps reading a graph whose governance pause checkpoint is not yet persisted', async () => {
        const h = buildHarness();
        const internals = h.dispatcher as unknown as DispatcherInternals;
        vi.spyOn(internals.governance, 'HasPendingPausePersistence').mockReturnValue(true);
        vi.spyOn(internals.governance, 'FlushPendingPausePersistence').mockResolvedValue({});
        for (let i = 0; i < 6; i++) await h.tick();
        expect(h.childReads()).toBe(6);
    });

    it('wakes resting graphs when reconciliation releases an expired claim', async () => {
        const h = buildHarness();
        const internals = h.dispatcher as unknown as DispatcherInternals;
        for (let i = 0; i < 6; i++) await h.tick();
        const before = h.childReads();
        await h.tick();
        expect(h.childReads()).toBe(before); // resting
        internals.claims.ReleaseExpiredClaims = vi.fn().mockResolvedValue([{ TaskID: 'C2', ParentID: GRAPH_ID }]);
        internals.claims.FindOrphanedInProgress = vi.fn().mockResolvedValue([]);
        vi.spyOn(internals, 'announceReclaims').mockResolvedValue(undefined);
        await internals.reconcileOnce();
        await h.pollOnce(); // same instant: only a wake explains a read
        expect(h.childReads()).toBe(before + 1);
    });
});

describe('TaskGraphService — control verbs that write by stored procedure kick the dispatchers', () => {
    type ServiceInternals = {
        ensureTaskType(): Promise<string>;
        cancelOpenRequests(): Promise<void>;
        cancelWithDepth(): Promise<{ Success: boolean }>;
        loadWorkflowParent(): Promise<{ inputPayload: string | null; typeID: string } | null>;
        writeDebugFields(id: string, context: unknown, build: () => { Fields: readonly unknown[]; Next: unknown }): Promise<{ Success: boolean }>;
        debugWrites: Record<string, ReturnType<typeof vi.fn>>;
    };
    const context = {
        Provider: { GetEntityObject: vi.fn(async () => ({ Load: vi.fn().mockResolvedValue(true), UserID: null })) },
        ContextUser: TEST_USER,
    } as unknown as Parameters<TaskGraphService['SkipTask']>[1];

    let kick: ReturnType<typeof vi.fn>;
    let unregister: () => void;
    let service: TaskGraphService;
    let internals: ServiceInternals;
    beforeEach(() => {
        kick = vi.fn();
        unregister = RegisterTaskGraphKick(kick);
        service = new TaskGraphService();
        internals = service as unknown as ServiceInternals;
        internals.ensureTaskType = vi.fn().mockResolvedValue(WORKFLOW_TYPE_ID);
        internals.cancelOpenRequests = vi.fn().mockResolvedValue(undefined);
        internals.loadWorkflowParent = vi.fn().mockResolvedValue({ inputPayload: null, typeID: WORKFLOW_TYPE_ID });
        internals.debugWrites = {
            TrySkipPending: vi.fn().mockResolvedValue(true),
            TryForceComplete: vi.fn().mockResolvedValue(true),
            TryUpdateInputPayload: vi.fn().mockResolvedValue(true),
            TryWriteDebugFields: vi.fn().mockResolvedValue(true),
        };
    });
    afterEach(() => {
        unregister();
        vi.restoreAllMocks();
    });

    it('SkipTask, ForceCompleteTask and UpdateTaskInput kick on success', async () => {
        expect((await service.SkipTask('C1', context)).Success).toBe(true);
        expect((await service.ForceCompleteTask('C1', { done: true }, context)).Success).toBe(true);
        expect((await service.UpdateTaskInput('C1', { brief: 'x' }, context)).Success).toBe(true);
        expect(kick).toHaveBeenCalledTimes(3);
    });

    it('a debug-state write (pause, resume, step, breakpoints, edge override) kicks on success', async () => {
        const result = await internals.writeDebugFields(GRAPH_ID, context, () => ({ Fields: [], Next: {} }));
        expect(result.Success).toBe(true);
        expect(kick).toHaveBeenCalledTimes(1);
    });

    it('Cancel kicks on success', async () => {
        internals.cancelWithDepth = vi.fn().mockResolvedValue({ Success: true, Cancelled: true, UncancelledTaskNames: [] });
        await service.Cancel(GRAPH_ID, context);
        expect(kick).toHaveBeenCalledTimes(1);
    });

    it('a refused write does not kick', async () => {
        internals.debugWrites.TrySkipPending = vi.fn().mockResolvedValue(false);
        expect((await service.SkipTask('C1', context)).Success).toBe(false);
        expect(kick).not.toHaveBeenCalled();
    });
});

describe('IdleGraphBackoff', () => {
    const G = 'AAAAAAAA-0000-4000-8000-000000000001';
    const idle = { Fingerprint: 'f1', CanRest: true, NextDueAt: null };

    it('rests only after two identical observations, doubling up to the cap', () => {
        const b = new IdleGraphBackoff(5_000, 60_000);
        b.Observe(G, idle, 0);
        expect(b.IsResting(G, 1)).toBe(false);
        b.Observe(G, idle, 5_000);
        expect(b.RestUntil(G)).toBe(15_000); // 10s
        b.Observe(G, idle, 15_000);
        expect(b.RestUntil(G)).toBe(35_000); // 20s
        b.Observe(G, idle, 35_000);
        expect(b.RestUntil(G)).toBe(75_000); // 40s
        b.Observe(G, idle, 75_000);
        expect(b.RestUntil(G)).toBe(135_000); // capped at 60s
    });

    it('resets on a changed fingerprint or a graph that cannot rest', () => {
        const b = new IdleGraphBackoff(5_000, 60_000);
        b.Observe(G, idle, 0);
        b.Observe(G, idle, 5_000);
        b.Observe(G, { ...idle, Fingerprint: 'f2' }, 15_000);
        expect(b.IsResting(G, 15_001)).toBe(false);
        b.Observe(G, { ...idle, Fingerprint: 'f2' }, 20_000);
        expect(b.IsResting(G, 20_001)).toBe(true);
        b.Observe(G, { ...idle, Fingerprint: 'f2', CanRest: false }, 30_000);
        expect(b.IsResting(G, 30_001)).toBe(false);
    });

    it('caps a rest at the next due moment', () => {
        const b = new IdleGraphBackoff(5_000, 60_000);
        b.Observe(G, idle, 0);
        b.Observe(G, { ...idle, NextDueAt: 8_000 }, 5_000);
        expect(b.RestUntil(G)).toBe(8_000);
    });

    it('Wake and WakeAll end a rest; Forget drops the graph; matching is case-insensitive', () => {
        const b = new IdleGraphBackoff(5_000, 60_000);
        b.Observe(G, idle, 0);
        b.Observe(G, idle, 5_000);
        b.Wake(G.toLowerCase());
        expect(b.IsResting(G, 5_001)).toBe(false);
        b.Observe(G, idle, 6_000);
        b.WakeAll();
        expect(b.IsResting(G, 6_001)).toBe(false);
        b.Forget(G);
        expect(b.RestUntil(G)).toBeNull();
    });

    it('is disabled when the cap does not exceed the poll interval', () => {
        const b = new IdleGraphBackoff(5_000, 5_000);
        b.Observe(G, idle, 0);
        b.Observe(G, idle, 5_000);
        expect(b.IsResting(G, 5_001)).toBe(false);
    });

    it('a zero poll interval never rests and never produces NaN, however long the streak', () => {
        const b = new IdleGraphBackoff(0, 60_000);
        for (let i = 0; i < 1_100; i++) b.Observe(G, idle, i);
        expect(b.RestUntil(G)).toBe(0);
    });

    it('a woken graph needs two fresh identical observations before it rests again', () => {
        const b = new IdleGraphBackoff(5_000, 60_000);
        b.Observe(G, idle, 0);
        b.Wake(G);
        b.Observe(G, idle, 5_000); // may be a snapshot taken before the wake
        expect(b.IsResting(G, 5_001)).toBe(false);
    });

    it('rejects a negative or non-finite interval', () => {
        expect(() => new IdleGraphBackoff(-1, 60_000)).toThrow(/poll interval/);
        expect(() => new IdleGraphBackoff(5_000, Number.NaN)).toThrow(/max backoff/);
    });
});
