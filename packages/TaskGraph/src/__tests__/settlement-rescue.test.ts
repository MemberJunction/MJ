/**
 * The crash-window rescue: which settled-but-undelivered graphs get a second look, and when a
 * second look is too late to pretend nothing happened. (P3, PR #3745.)
 *
 * The bug these defend against was invisible by construction. A graph settles in two steps — the
 * parent's terminal write, then cost rollup + run settlement + continuation delivery — and a process
 * that died between them left a graph that reads as finished to every query the dispatcher ran, with
 * its submitting agent run `Paused` forever and nothing that would ever look again. The metadata's
 * own doc comment promised "the next sweep retries"; that sweep did not exist.
 *
 * A fixed clock is passed in rather than mocked, so "23h59m is in, 24h01m is out" is a statement
 * about the function instead of a statement about how well the test froze `Date.now`.
 */
import { describe, it, expect, vi } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { UUIDMap } from '@memberjunction/global';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import { BuildTaskGraphParentInputPayload } from '../TaskGraphService';
import {
    IsSettlementExpired,
    IsSubmittingRunReady,
    SUBMITTER_PARK_GRACE_MS,
    SelectUnsettledGraphIDs,
    SweepCutoff,
    UNSETTLED_SWEEP_WINDOW_HOURS,
    UNSETTLED_STARTUP_WINDOW_HOURS,
} from '../settlement-rescue';

const NOW = new Date('2026-08-11T12:00:00.000Z');
const hoursBefore = (h: number): Date => new Date(NOW.getTime() - h * 3600_000);

describe('SelectUnsettledGraphIDs — what the third sweep arm rescues', () => {
    it('picks a terminal graph whose continuation never delivered', () => {
        // The crash window itself: the terminal write landed, the delivery did not.
        expect(SelectUnsettledGraphIDs([
            { ID: 'stranded', InputPayload: JSON.stringify({ continuation: 'reinvoke', submittedByAgentRunID: 'r1' }) },
        ])).toEqual(['stranded']);
    });

    it('leaves a graph that already delivered alone', () => {
        // Without this the rescue becomes the bug: every settled graph in the window re-delivers on
        // every poll. For `continuation: 'reinvoke'` that is a fresh billed agent turn each time.
        expect(SelectUnsettledGraphIDs([
            { ID: 'done', InputPayload: JSON.stringify({ continuationDeliveredAt: '2026-08-11T11:00:00.000Z' }) },
        ])).toEqual([]);
    });

    it('treats a payload it cannot read as undelivered, not as delivered', () => {
        // We cannot prove delivery, so we must not assume it. The claim's ISJSON guard then refuses
        // the row, and the sweep window is what keeps "cannot prove" from meaning "retry forever".
        expect(SelectUnsettledGraphIDs([
            { ID: 'garbled', InputPayload: 'not json' },
            { ID: 'empty', InputPayload: null },
        ])).toEqual(['garbled', 'empty']);
    });

    it('ignores a row with no ID rather than emitting a hole', () => {
        expect(SelectUnsettledGraphIDs([{ ID: null, InputPayload: '{}' }])).toEqual([]);
    });

    it('a marker written as an empty string does not count as delivery', () => {
        // JSON_MODIFY always writes a timestamp, so this shape means something else edited the bag.
        // Truthiness is the test precisely so a blank does not silently suppress the rescue.
        expect(SelectUnsettledGraphIDs([
            { ID: 'blank', InputPayload: JSON.stringify({ continuationDeliveredAt: '' }) },
        ])).toEqual(['blank']);
    });

    it('keeps the other metadata out of the decision entirely', () => {
        // Only the marker decides. A graph carrying a submitting run, a depth and a mode is judged
        // exactly like a bare one — otherwise the rescue's coverage depends on submission details.
        const rich = JSON.stringify({ continuation: 'reinvoke', reinvokeDepth: 3, submittedByAgentRunID: 'r9' });
        expect(SelectUnsettledGraphIDs([{ ID: 'g', InputPayload: rich }])).toEqual(['g']);
    });
});

describe('IsSettlementExpired — deliver late, but say that it was late', () => {
    it('is false for a graph that never settled', () => {
        // No CompletedAt means the graph has not settled at all, so nothing has expired. Reading
        // this as expired would downgrade every live graph the sweep touches.
        expect(IsSettlementExpired(null, NOW)).toBe(false);
        expect(IsSettlementExpired(undefined, NOW)).toBe(false);
    });

    it('is false inside the window — a normal, if slightly late, delivery', () => {
        expect(IsSettlementExpired(hoursBefore(1), NOW)).toBe(false);
        expect(IsSettlementExpired(hoursBefore(23.9), NOW)).toBe(false);
    });

    it('is false exactly AT the boundary, true past it', () => {
        // Stated because the comparison is strict: a graph settled exactly one window ago still
        // delivers normally. An off-by-one here silently downgrades a whole cohort.
        expect(IsSettlementExpired(hoursBefore(UNSETTLED_SWEEP_WINDOW_HOURS), NOW)).toBe(false);
        expect(IsSettlementExpired(hoursBefore(UNSETTLED_SWEEP_WINDOW_HOURS + 0.001), NOW)).toBe(true);
    });

    it('is true for the outage case the startup sweep exists to find', () => {
        // Found weeks later by the wide startup scan: still worth settling the run and clearing
        // `Paused`, not worth re-invoking an agent on context that old.
        expect(IsSettlementExpired(hoursBefore(24 * 20), NOW)).toBe(true);
    });

    it('honours a caller-supplied window rather than hardcoding the steady-state one', () => {
        expect(IsSettlementExpired(hoursBefore(30), NOW, UNSETTLED_STARTUP_WINDOW_HOURS)).toBe(false);
    });

    it('does not call a future timestamp expired', () => {
        // Clock skew between an app server and the database is ordinary. A negative age must read as
        // "just settled", never wrap into expiry.
        expect(IsSettlementExpired(new Date(NOW.getTime() + 3600_000), NOW)).toBe(false);
    });
});

describe('IsSubmittingRunReady — the graph can finish before its submitter parks (R2-2)', () => {
    // `finalizeAgentRun` parks the run AFTER the graph is durable and dispatchable, so a fast graph
    // settles first. Both of the settled branch's writes then land wrong — the lifecycle write
    // silently returns on its `Paused` guard, and the cost write is overwritten by finalize's own
    // full-row save — and the pass then claims the delivery marker, making itself the last pass ever
    // to look at the graph. The run stays Paused forever, with nothing logged.

    it('defers while the run is still Running', () => {
        expect(IsSubmittingRunReady('Running', 0)).toBe(false);
        expect(IsSubmittingRunReady('Running', 1_000)).toBe(false);
    });

    it('proceeds once the run has parked — the case settlement exists for', () => {
        expect(IsSubmittingRunReady('Paused', 0)).toBe(true);
    });

    it('proceeds for a run that already reached its own terminal state', () => {
        // Completed/Failed/Cancelled happened for the run's own reasons; the lifecycle write's guard
        // declines them, which is right. Delivery must not be held hostage to that.
        for (const status of ['Completed', 'Failed', 'Cancelled']) {
            expect(IsSubmittingRunReady(status, 0)).toBe(true);
        }
    });

    it('stops waiting once the grace period is past — a dead submitter must not eat the outcome', () => {
        // "Not parked yet" and "the submitting process died before parking" are indistinguishable
        // from here. Waiting forever on the second loses the outcome of work that actually
        // completed, which is strictly worse than announcing it late.
        expect(IsSubmittingRunReady('Running', SUBMITTER_PARK_GRACE_MS)).toBe(false);
        expect(IsSubmittingRunReady('Running', SUBMITTER_PARK_GRACE_MS + 1)).toBe(true);
    });

    it('honours a caller-supplied grace rather than hardcoding it', () => {
        expect(IsSubmittingRunReady('Running', 500, 1_000)).toBe(false);
        expect(IsSubmittingRunReady('Running', 1_500, 1_000)).toBe(true);
    });

    it('does not read a negative age as ready — clock skew is ordinary', () => {
        expect(IsSubmittingRunReady('Running', -60_000)).toBe(false);
    });

    it('reads as a GATE, not as a report — the sense of the answer is the fix', () => {
        // The one this suite could not catch, recorded so it cannot come back. `IsSubmittingRunReady`
        // was always correct; the dispatcher inverted it at the call site and returned 'ready' from
        // both branches, so the gate never deferred and R2-2 was inert. A decision extracted for
        // testability is only half the job — the wiring is the other half, and only IT74's TX13
        // could see it. Pinning the sense here at least makes a future inversion a two-place change.
        expect(IsSubmittingRunReady('Running', 0)).toBe(false);   // false ⇒ DEFER
        expect(IsSubmittingRunReady('Paused', 0)).toBe(true);     // true  ⇒ PROCEED
    });

    it('the grace is short relative to the delivery window it sits inside', () => {
        // If the grace ever exceeded the rescue window, a deferred graph would age out of the sweep
        // before it was ever allowed to proceed — deferral would become permanent loss.
        expect(SUBMITTER_PARK_GRACE_MS).toBeLessThan(UNSETTLED_SWEEP_WINDOW_HOURS * 3600_000);
    });
});

describe('SweepCutoff — the bound is on abandonment, not on age', () => {
    it('subtracts the window and hands SQL an ISO 8601 string', () => {
        expect(SweepCutoff(NOW, UNSETTLED_SWEEP_WINDOW_HOURS)).toBe('2026-08-10T12:00:00.000Z');
    });

    it('reaches a month back for the one startup sweep', () => {
        // The realistic producer of a >24h-stale unsettled graph is the dispatcher being down — so
        // the steady-state window alone would leave exactly those runs Paused forever, invisibly.
        expect(SweepCutoff(NOW, UNSETTLED_STARTUP_WINDOW_HOURS)).toBe('2026-07-12T12:00:00.000Z');
        expect(UNSETTLED_STARTUP_WINDOW_HOURS).toBeGreaterThan(UNSETTLED_SWEEP_WINDOW_HOURS);
    });

    it('produces a format SQL Server compares as a datetime, not as text', () => {
        expect(SweepCutoff(NOW, 1)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });
});

describe('TaskGraphDispatcher — ancestor ParentRunID readiness and settlement', () => {
    it('defers submittingRunReadiness until both sub-agent and parent conversation agent runs have parked, then settles both', async () => {
        const { TaskGraphDispatcher } = await import('../TaskGraphDispatcher');

        type MockRunRow = {
            ID: string;
            Status: string;
            ParentRunID: string | null;
            Load: (id: string) => Promise<boolean>;
        };

        const runStore = new Map<string, { ID: string; Status: string; ParentRunID: string | null }>([
            ['subagent-run', { ID: 'subagent-run', Status: 'Paused', ParentRunID: 'parent-sage-run' }],
            ['parent-sage-run', { ID: 'parent-sage-run', Status: 'Running', ParentRunID: null }],
        ]);

        const provider = {
            GetEntityObject: async (): Promise<MockRunRow> => {
                const row: MockRunRow = {
                    ID: '',
                    Status: '',
                    ParentRunID: null,
                    Load: async (id: string) => {
                        const found = runStore.get(id);
                        if (!found) return false;
                        row.ID = found.ID;
                        row.Status = found.Status;
                        row.ParentRunID = found.ParentRunID;
                        return true;
                    },
                };
                return row;
            },
        };

        const settledIDs: string[] = [];
        const dispatcherStub = Object.create(TaskGraphDispatcher.prototype) as {
            contextUser: { ID: string };
            claims: { TrySettleRun: (_p: unknown, runId: string) => Promise<boolean> };
            submittingRunReadiness: (
                p: unknown,
                parent: { ID: string; Name: string; CompletedAt: Date | null; InputPayload: string },
            ) => Promise<{ Verdict: 'ready' | 'defer'; SubmitterCancelled: boolean }>;
            settleSubmittingRun: (
                p: unknown,
                parent: { ID: string; Name: string; CompletedAt: Date | null; InputPayload: string },
                status: 'Complete' | 'Failed',
            ) => Promise<'done' | 'defer'>;
        };
        dispatcherStub.contextUser = { ID: 'sys-user' };
        dispatcherStub.claims = {
            TrySettleRun: async (_p: unknown, runId: string) => {
                settledIDs.push(runId);
                return true;
            },
        };

        const parentTask = {
            ID: 'parent-graph-1',
            Name: 'Order Analysis Workflow',
            CompletedAt: new Date(),
            InputPayload: JSON.stringify({
                continuation: 'reinvoke',
                submittedByAgentRunID: 'subagent-run',
            }),
        };

        // 1. Sub-agent is Paused, but parent Sage run is still Running -> must defer!
        const firstCheck = await dispatcherStub.submittingRunReadiness(provider, parentTask);
        expect(firstCheck.Verdict).toBe('defer');

        // 2. Parent Sage run parks as Paused -> now ready!
        runStore.set('parent-sage-run', { ID: 'parent-sage-run', Status: 'Paused', ParentRunID: null });
        const secondCheck = await dispatcherStub.submittingRunReadiness(provider, parentTask);
        expect(secondCheck.Verdict).toBe('ready');

        // 3. settleSubmittingRun settles BOTH the sub-agent run and the parent Sage run!
        const settleResult = await dispatcherStub.settleSubmittingRun(provider, parentTask, 'Complete');
        expect(settleResult).toBe('done');
        expect(settledIDs).toEqual(['subagent-run', 'parent-sage-run']);
    });

    it('defers peer-deliverable graphs without retryingSettlement or re-settling them after every reconcile when continuationDeliverer is absent', async () => {
        const WORKFLOW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
        const GRAPH_ID = 'AAAAAAAA-0000-4000-8000-000000000099';
        const TASK_ID = 'BBBBBBBB-0000-4000-8000-000000000099';
        const RUN_ID = 'CCCCCCCC-0000-4000-8000-000000000099';
        const USER = { ID: '00000000-0000-4000-8000-000000000001', Name: 'Tester', IsActive: true } as UserInfo;

        const completedAt = new Date();
        const inputPayload = JSON.stringify(BuildTaskGraphParentInputPayload({
            continuation: 'message',
            reinvokeDepth: 0,
            failureSemantics: 'block',
            submittedByAgentRunID: RUN_ID,
            submittedByUserID: USER.ID,
        }));

        const parentRecord = {
            ID: GRAPH_ID,
            TypeID: WORKFLOW_TYPE_ID,
            ParentID: null,
            Name: 'Demo Flow Agent',
            Status: 'Complete',
            PercentComplete: 100,
            StartedAt: completedAt,
            CompletedAt: completedAt,
            UserID: USER.ID,
            AgentID: 'agent-1',
            AgentRunID: RUN_ID,
            ConversationDetailID: null,
            InputPayload: inputPayload,
            OutputPayload: null,
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const childRecord = {
            ID: TASK_ID,
            ParentID: GRAPH_ID,
            Name: 'Child Step',
            Status: 'Complete',
            StepType: 'Action',
            ActionID: 'act-1',
            AgentID: null,
            PromptID: null,
            UserID: USER.ID,
            StartedAt: completedAt,
            CompletedAt: completedAt,
            PercentComplete: 100,
            Configuration: JSON.stringify({ layout: { x: 0, y: 0 } }),
            InputPayload: '{}',
            OutputPayload: '{}',
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };

        let pendingWorkRows: Array<{ ParentID: string }> = [];
        let runQueryCalls = 0;

        const spyFrom = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Task Types') {
                    return { Success: true, Results: [{ ID: WORKFLOW_TYPE_ID }] };
                }
                // The reconcile-cadence rescue scan (queueUnsettledRescues): terminal parents in the window.
                if (params.EntityName === 'MJ: Tasks' && params.ExtraFilter?.includes('ParentID IS NULL')) {
                    return { Success: true, Results: [{ ID: GRAPH_ID, InputPayload: inputPayload }] };
                }
                if (params.EntityName === 'MJ: Tasks') {
                    return { Success: true, Results: [childRecord] };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async () => [
                { Success: true, Results: pendingWorkRows },
                { Success: true, Results: [] },
                { Success: true, Results: [{ ID: GRAPH_ID, InputPayload: inputPayload }] },
            ]),
        } as unknown as InstanceType<typeof RunView>);

        const provider = {
            PlatformKey: 'postgresql',
            MJCoreSchemaName: '__mj',
            RunQuery: vi.fn(async () => {
                runQueryCalls++;
                return {
                    Success: true,
                    Results: [
                        {
                            NodeID: RUN_ID,
                            ParentNodeID: null,
                            Depth: 0,
                            Sequence: 0,
                            NodeType: 'Run',
                            Name: 'Demo Flow Agent',
                            Status: 'Completed',
                            SourceEntity: 'MJ: AI Agent Runs',
                            SourceID: RUN_ID,
                        },
                        {
                            NodeID: GRAPH_ID,
                            ParentNodeID: RUN_ID,
                            Depth: 2,
                            Sequence: 0,
                            NodeType: 'TaskGraph',
                            Name: 'Demo Flow Agent',
                            Status: 'Complete',
                            SourceEntity: 'MJ: Tasks',
                            SourceID: GRAPH_ID,
                        },
                    ],
                };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Tasks') {
                    const holder: Record<string, unknown> = {
                        Load: async () => {
                            Object.assign(holder, parentRecord);
                            return true;
                        },
                    };
                    return holder;
                }
                if (entityName === 'MJ: AI Agent Runs') {
                    return {
                        ID: RUN_ID,
                        Status: 'Completed',
                        ParentRunID: null,
                        Load: vi.fn().mockResolvedValue(true),
                    };
                }
                return { Load: vi.fn().mockResolvedValue(false), Save: vi.fn().mockResolvedValue(true) };
            }),
        } as unknown as IMetadataProvider;

        const dispatcher = new TaskGraphDispatcher(
            { CreateProvider: async () => provider },
            { RunAgentForTask: vi.fn() },
            USER,
            { InstanceID: 'worker-no-deliverer', MaxConcurrentTasks: 4 },
            undefined, // no continuationDeliverer
        );
        const internals = dispatcher as unknown as {
            cachedWorkflowTaskTypeID: string;
            running: boolean;
            retryingSettlement: Map<string, number>;
            undeliverableDeferredToPeer: UUIDMap<{ CompletedAt: Date }>;
            claims: {
                TrySettleParent: ReturnType<typeof vi.fn>;
                TrySetRunCostRollup: ReturnType<typeof vi.fn>;
                TrySettleRun: ReturnType<typeof vi.fn>;
            };
            findActiveGraphIDs: (p: IMetadataProvider) => Promise<string[]>;
            queueUnsettledRescues: (p: IMetadataProvider) => Promise<void>;
            pollOnce: () => Promise<void>;
        };
        internals.cachedWorkflowTaskTypeID = WORKFLOW_TYPE_ID;
        internals.running = true;
        internals.claims.TrySettleParent = vi.fn().mockResolvedValue(false);
        internals.claims.TrySetRunCostRollup = vi.fn().mockResolvedValue(true);
        internals.claims.TrySettleRun = vi.fn().mockResolvedValue(true);

        try {
            // A reconcile finds the unsettled graph; the next poll settles cost/lifecycle once and defers
            // continuation delivery to a capable peer.
            await internals.queueUnsettledRescues(provider);
            await internals.pollOnce();
            expect(runQueryCalls).toBe(1);
            expect(internals.retryingSettlement.size).toBe(0);
            expect(internals.undeliverableDeferredToPeer.Has(GRAPH_ID)).toBe(true);

            // Later reconciles still find it unsettled (delivery is the peer's), but the polls that follow
            // must NOT re-run GetAgentRunTree for the deferred graph.
            await internals.queueUnsettledRescues(provider);
            await internals.pollOnce();
            await internals.queueUnsettledRescues(provider);
            await internals.pollOnce();
            expect(runQueryCalls).toBe(1);
            expect(internals.undeliverableDeferredToPeer.Has(GRAPH_ID)).toBe(true);

            // If a step inside that graph later becomes Pending/In Progress again, it leaves the deferral set.
            pendingWorkRows = [{ ParentID: GRAPH_ID }];
            const reopened = await internals.findActiveGraphIDs(provider);
            expect(reopened).toEqual([GRAPH_ID]);
            expect(internals.undeliverableDeferredToPeer.Has(GRAPH_ID)).toBe(false);

            // Once deferred again with an expired completion timestamp, findActiveGraphIDs allows expiry claim.
            pendingWorkRows = [];
            internals.undeliverableDeferredToPeer.Set(GRAPH_ID, {
                CompletedAt: new Date(Date.now() - (UNSETTLED_SWEEP_WINDOW_HOURS + 1) * 3600_000),
            });
            await internals.queueUnsettledRescues(provider);
            const expired = await internals.findActiveGraphIDs(provider);
            expect(expired).toEqual([GRAPH_ID]);

            // Meanwhile, a capable peer WITH a continuationDeliverer never skips terminal unsettled graphs.
            const capableDispatcher = new TaskGraphDispatcher(
                { CreateProvider: async () => provider },
                { RunAgentForTask: vi.fn() },
                USER,
                { InstanceID: 'api-with-deliverer' },
                { PostMessage: vi.fn(async () => undefined) },
            ) as unknown as typeof internals;
            capableDispatcher.cachedWorkflowTaskTypeID = WORKFLOW_TYPE_ID;
            capableDispatcher.undeliverableDeferredToPeer.Set(GRAPH_ID, { CompletedAt: completedAt });
            await capableDispatcher.queueUnsettledRescues(provider);
            expect(await capableDispatcher.findActiveGraphIDs(provider)).toEqual([GRAPH_ID]);
        } finally {
            spyFrom.mockRestore();
        }
    });
});

