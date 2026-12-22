/**
 * A Human step whose request cannot be raised, and a step nobody owns, must not be retried or logged
 * forever (MJ#7921).
 *
 * Production: a native row-level-security policy refused every insert into `AIAgentRequest` for about
 * four hours. Two Human steps produced 4,277 failed inserts, and two steps stuck `In Progress` produced
 * 908 identical error lines in fifteen hours.
 *
 * These tests drive whole passes (`pollOnce`, `reconcileOnce`) over an in-memory `Task` and
 * `AIAgentRequest` table, with the guarded procedures answered the way the database answers them, so
 * "how many attempts in an hour" is measured rather than read off one method.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@memberjunction/core';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { HUMAN_TASK_NOTIFIED_MARKER, TaskGraphDispatcher } from '../TaskGraphDispatcher';
import { NotificationEngine } from '@memberjunction/notifications';
import { BuildTaskGraphParentInputPayload } from '../TaskGraphService';
import type { TaskAgentRunner, TaskGraphEvent } from '../types';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn() };
});

const USER = { ID: '00000000-0000-4000-8000-000000000001', Name: 'Dispatcher', IsActive: true } as UserInfo;
const WORKFLOW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const GRAPH_ID = 'AAAAAAAA-0000-4000-8000-000000007921';
const STEP_ID = 'BBBBBBBB-0000-4000-8000-000000007921';
const POLL_MS = 5_000;
const HOUR_OF_POLLS = 720;
const T0 = new Date('2026-12-18T12:00:00Z').getTime();

const BLOCK_PREDICATE =
    "Error executing SQL\n    Error: The attempted operation failed because the target object 'db.__mj.AIAgentRequest' " +
    'has a block predicate that conflicts with this operation.';

type Row = Record<string, unknown> & { ID: string; Status: string };
type RequestRow = { ID: string; OriginatingTaskID: string; Status: string };

function taskRow(id: string, extra: Record<string, unknown> = {}): Row {
    const row: Row = {
        ID: id, ParentID: GRAPH_ID, TypeID: WORKFLOW_TYPE_ID, Name: 'Approve the plan', Description: 'Please approve',
        Status: 'Pending', StepType: 'Human', AgentID: null, ActionID: null, PromptID: null, UserID: null,
        ClaimedBy: null, ClaimExpiresAt: null, AttemptCount: 0, NextAttemptAt: null, ErrorMessage: null,
        InputPayload: '{}', OutputPayload: null, Configuration: null, ConfigurationObject: null,
        __mj_UpdatedAt: new Date(T0 - 60_000),
        Save: async () => true,
        ...extra,
    };
    row.GetAll = () => Object.fromEntries(Object.entries(row).filter(([, v]) => typeof v !== 'function'));
    return row;
}

/** What the database does with requests; a test changes it while the dispatcher runs. */
type World = {
    /** Why an insert of a request is refused, or null when it succeeds. */
    InsertError: string | null;
    /** The unique or foreign key an insert breaks, or null. */
    BreaksConstraint: boolean;
    /** True while a policy hides every request row from reads (the read succeeds, with no rows). */
    HideRequests: boolean;
    /** True while reading requests fails outright. */
    FailRequestReads: boolean;
    /** True while the procedure that records a failed raise cannot run. */
    FailRecordWrites: boolean;
    /** True while the procedure that marks a step as asked cannot run. */
    FailMarkerWrites: boolean;
    /** True when another server marks the step as asked just before this one tries to. */
    MarkedByAnotherServer: boolean;
    /** True while orphaned steps cannot be read. */
    FailOrphanReads: boolean;
};

function build(options: { Steps?: Row[]; Requests?: RequestRow[]; ParentAgentID?: string | null; OtherTasks?: Row[] } = {}) {
    const world: World = {
        InsertError: null, BreaksConstraint: false, HideRequests: false, FailRequestReads: false, FailRecordWrites: false,
        FailMarkerWrites: false, MarkedByAnotherServer: false, FailOrphanReads: false,
    };
    const steps = options.Steps ?? [taskRow(STEP_ID)];
    const requests: RequestRow[] = options.Requests ?? [];
    const insertTimes: number[] = [];
    const events: TaskGraphEvent[] = [];
    const parent: Record<string, unknown> = {
        ID: GRAPH_ID, TypeID: WORKFLOW_TYPE_ID, ParentID: null, Name: 'Plan approval', Status: 'In Progress', PercentComplete: 0,
        StartedAt: new Date(T0 - 3_600_000), CompletedAt: null, UserID: USER.ID,
        AgentID: options.ParentAgentID === undefined ? 'agent-owner' : options.ParentAgentID, AgentRunID: null,
        ConversationDetailID: null, __mj_UpdatedAt: new Date(T0 - 60_000),
        InputPayload: JSON.stringify(BuildTaskGraphParentInputPayload({
            continuation: 'none', reinvokeDepth: 0, failureSemantics: 'block', submittedByAgentRunID: null, submittedByUserID: USER.ID,
        })),
    };

    const readRequests = (filter: string) => {
        if (world.FailRequestReads) return { Success: false, ErrorMessage: 'connection reset', Results: [] };
        // No request here carries an expiry, so the overdue sweep's read matches none of them.
        const rows = world.HideRequests || filter.includes('ExpiresAt') ? [] : requests.filter((r) =>
            filter.includes(r.OriginatingTaskID) && (!filter.includes('Status') || filter.includes(`'${r.Status}'`)));
        return { Success: true, Results: rows.map((r) => Object.assign(r, { Save: async () => true })) };
    };
    const rv = {
        RunView: vi.fn(async (params: RunViewParams) => {
            const filter = String(params.ExtraFilter ?? '');
            if (params.EntityName === 'MJ: AI Agent Requests') return readRequests(filter);
            if (params.EntityName === 'MJ: Tasks' && filter === `ParentID='${GRAPH_ID}'`) return { Success: true, Results: steps };
            if (params.EntityName === 'MJ: Tasks' && filter.includes('ClaimedBy IS NULL')) {
                if (world.FailOrphanReads) return { Success: false, ErrorMessage: 'connection reset', Results: [] };
                // Every task in the database, the graph's own row and tasks outside workflows included.
                return { Success: true, Results: [parent as Row, ...steps, ...(options.OtherTasks ?? [])].filter((s) =>
                    s.Status === 'In Progress' && !s.ClaimedBy && !!(s.AgentID || s.ActionID || s.PromptID)
                    && (!filter.includes('ParentID IS NOT NULL') || !!s.ParentID)
                    && (!filter.includes('TypeID=') || filter.includes(`TypeID='${s.TypeID}'`))) };
            }
            return { Success: true, Results: [] };
        }),
        RunViews: vi.fn(async () => {
            const live = steps.filter((s) => s.Status === 'Pending' || s.Status === 'In Progress');
            return [
                { Success: true, Results: live.map(() => ({ ParentID: GRAPH_ID })) },
                { Success: true, Results: live.length > 0 ? [{ ID: GRAPH_ID }] : [] },
                { Success: true, Results: [] },
            ];
        }),
    };
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rv as unknown as RunView);

    const newRequest = () => {
        const request: Record<string, unknown> = {
            NewRecord: () => { request.ID = `request-${requests.length + 1}`; },
            LatestResult: null,
            Save: async () => {
                insertTimes.push(Date.now());
                if (world.InsertError) {
                    request.LatestResult = { CompleteMessage: world.InsertError, AccessDenied: core.ParseAccessDenied(world.InsertError) };
                    return false;
                }
                if (world.BreaksConstraint) {
                    request.LatestResult = {
                        CompleteMessage: 'One of the values refers to a record that does not exist.',
                        ConstraintViolation: { Kind: 'missing-reference', FieldNames: [], RelatedEntityName: null },
                    };
                    return false;
                }
                requests.push(request as unknown as RequestRow);
                if (world.HideRequests) {
                    // The insert commits; the provider then finds no row to load the entity from.
                    request.LatestResult = { CompleteMessage: 'Error creating new record, no rows returned from SQL:', CreatedRowNotReturned: true };
                    return false;
                }
                return true;
            },
        };
        return request;
    };
    const provider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: AI Agent Requests') return newRequest();
            const holder: Record<string, unknown> = {
                Load: async (id: string) => (id === GRAPH_ID ? !!Object.assign(holder, parent) : false),
            };
            return holder;
        }),
    } as unknown as IMetadataProvider;

    const newDispatcher = (instanceID: string) => {
        const runner: TaskAgentRunner = { RunAgentForTask: vi.fn() };
        const dispatcher = new TaskGraphDispatcher(
            { CreateProvider: async () => provider }, runner, USER,
            { InstanceID: instanceID, PollIntervalSeconds: POLL_MS / 1000 },
        );
        const internals = dispatcher as unknown as {
            cachedWorkflowTaskTypeID: string;
            running: boolean;
            observer: { OnTaskGraphEvent(e: TaskGraphEvent): void };
            emit(e: TaskGraphEvent): void;
            pollOnce(): Promise<void>;
            reconcileOnce(): Promise<void>;
            claims: Record<string, unknown>;
            unrecordedRaises: { Size: number };
            reportedNoRunner: { Size: number };
            reportedRequestNotSeen: { Size: number };
        };
        internals.cachedWorkflowTaskTypeID = WORKFLOW_TYPE_ID;
        internals.running = true;
        internals.emit = (e) => { events.push(e); };
        installGuardedWrites(internals.claims, steps, world);
        return internals;
    };

    let dispatcher = newDispatcher('one');
    return {
        world, steps, requests, insertTimes, events,
        /** Replaces the dispatcher with a new process: nothing held in memory survives. */
        Restart: () => { dispatcher = newDispatcher('two'); },
        Poll: async (passes: number) => {
            for (let i = 0; i < passes; i++) {
                vi.setSystemTime(Date.now() + POLL_MS);
                await dispatcher.pollOnce();
            }
        },
        /** How many steps this process still remembers something about. */
        Remembered: () => dispatcher.unrecordedRaises.Size + dispatcher.reportedNoRunner.Size + dispatcher.reportedRequestNotSeen.Size,
        Reconcile: async (passes: number) => {
            for (let i = 0; i < passes; i++) await dispatcher.reconcileOnce();
        },
    };
}

/** The guarded procedures, with the predicates the migrations give them. */
function installGuardedWrites(claims: Record<string, unknown>, steps: Row[], world: World): void {
    const pendingUnclaimed = (id: string) => steps.find((s) => s.ID === id && s.Status === 'Pending' && s.ClaimedBy === null);
    Object.assign(claims, {
        ReleaseExpiredClaims: async () => [],
        TryUpdateParentProgress: async () => true,
        TrySettleParent: async () => true,
        TryClaimContinuation: async () => false,
        TryMarkHumanNotified: async (_p: IMetadataProvider, id: string, marker: string) => {
            Object.defineProperty(claims, 'LastWriteFailed', { value: world.FailMarkerWrites, configurable: true });
            if (world.FailMarkerWrites) return false;
            if (world.MarkedByAnotherServer) Object.assign(pendingUnclaimed(id) ?? {}, { ClaimedBy: marker });
            const row = pendingUnclaimed(id);
            if (!row) return false;
            Object.assign(row, { ClaimedBy: marker, AttemptCount: 0, NextAttemptAt: null, ErrorMessage: null });
            return true;
        },
        TryRecordRaiseFailure: async (
            _p: IMetadataProvider, id: string,
            failure: { ExpectedAttemptCount: number; RetryDelayMs: number | null; ErrorMessage: string },
        ) => {
            if (world.FailRecordWrites) {
                Object.defineProperty(claims, 'LastWriteFailed', { value: true, configurable: true });
                return false;
            }
            const row = pendingUnclaimed(id);
            if (!row || row.AttemptCount !== failure.ExpectedAttemptCount) return false;
            Object.assign(row, {
                AttemptCount: failure.ExpectedAttemptCount + 1,
                ErrorMessage: failure.ErrorMessage,
                Status: failure.RetryDelayMs === null ? 'Failed' : 'Pending',
                NextAttemptAt: failure.RetryDelayMs === null ? null : new Date(Date.now() + failure.RetryDelayMs),
            });
            return true;
        },
    });
}

const errorLines = (containing: string) =>
    vi.mocked(core.LogError).mock.calls.filter(([message]) => String(message).includes(containing));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    vi.mocked(core.LogError).mockClear();
    vi.mocked(core.LogStatus).mockClear();
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('a Human step whose request cannot be raised', () => {
    const maxAttempts = 10;

    it('stops after a bounded number of attempts and fails the step with the reason', async () => {
        const h = build();
        h.world.InsertError = 'Timeout: the request failed to complete';
        await h.Poll(HOUR_OF_POLLS);

        expect(h.insertTimes.length).toBe(maxAttempts);
        expect(h.steps[0].Status).toBe('Failed');
        expect(String(h.steps[0].ErrorMessage)).toContain('Timeout: the request failed to complete');
        expect(errorLines(STEP_ID)).toHaveLength(1);
        expect(h.events.filter((e) => e.Kind === 'TaskFailed' && e.TaskID === STEP_ID)).toHaveLength(1);
    });

    it('waits longer after each failed attempt', async () => {
        const h = build();
        h.world.InsertError = 'Timeout';
        await h.Poll(HOUR_OF_POLLS);
        const gaps = h.insertTimes.slice(1).map((t, i) => t - h.insertTimes[i]);
        expect(gaps.length).toBeGreaterThan(3);
        expect(gaps[3]).toBeGreaterThan(gaps[0]);
        for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1]);
    });

    it('keeps its count across restarts', async () => {
        const h = build();
        h.world.InsertError = 'Timeout';
        for (let i = 0; i < 12; i++) {
            await h.Poll(HOUR_OF_POLLS / 12);
            h.Restart();
        }
        expect(h.insertTimes.length).toBe(maxAttempts);
    });

    it('fails the step at once when a database security policy refuses the insert', async () => {
        const h = build();
        h.world.InsertError = BLOCK_PREDICATE;
        await h.Poll(HOUR_OF_POLLS);
        expect(h.insertTimes.length).toBe(1);
        expect(h.steps[0].Status).toBe('Failed');
        expect(String(h.steps[0].ErrorMessage)).toContain('block predicate');
    });

    it('fails the step at once when the insert breaks a constraint', async () => {
        const h = build();
        h.world.BreaksConstraint = true;
        await h.Poll(HOUR_OF_POLLS);
        expect(h.insertTimes.length).toBe(1);
        expect(h.steps[0].Status).toBe('Failed');
    });

    it('asks once when the request is stored but cannot be read back, and a retry uses that request', async () => {
        const h = build();
        h.world.HideRequests = true;
        await h.Poll(HOUR_OF_POLLS);
        expect(h.requests).toHaveLength(1);
        expect(h.steps[0].Status).toBe('Failed');
        expect(String(h.steps[0].ErrorMessage)).toContain('may be stored');

        h.world.HideRequests = false;
        Object.assign(h.steps[0], { Status: 'Pending', AttemptCount: 0, ErrorMessage: null });
        await h.Poll(3);
        expect(h.requests).toHaveLength(1);
        expect(h.steps[0].ClaimedBy).toBe(HUMAN_TASK_NOTIFIED_MARKER);
    });

    it('asks the person once the fault clears, and leaves no trace of it on the step', async () => {
        const h = build();
        h.world.InsertError = 'Timeout';
        await h.Poll(4);
        h.world.InsertError = null;
        await h.Poll(60);
        expect(h.requests).toHaveLength(1);
        expect(h.steps[0]).toMatchObject({ Status: 'Pending', ClaimedBy: HUMAN_TASK_NOTIFIED_MARKER, AttemptCount: 0, ErrorMessage: null });
    });

    it('does not insert when it could not read whether the step already has a request', async () => {
        const h = build({ Requests: [{ ID: 'existing', OriginatingTaskID: STEP_ID, Status: 'Requested' }] });
        h.world.FailRequestReads = true;
        await h.Poll(3);
        expect(h.insertTimes).toHaveLength(0);
        h.world.FailRequestReads = false;
        await h.Poll(120);
        expect(h.requests).toHaveLength(1);
        expect(h.steps[0].ClaimedBy).toBe(HUMAN_TASK_NOTIFIED_MARKER);
    });

    it('is still bounded when the failure itself cannot be recorded', async () => {
        const h = build();
        h.world.InsertError = 'Timeout';
        h.world.FailRecordWrites = true;
        await h.Poll(HOUR_OF_POLLS);
        expect(h.insertTimes.length).toBeLessThanOrEqual(12); // one per five-minute back-off
    });
});

describe('telling the person they were asked', () => {
    const assigned = () => taskRow(STEP_ID, { UserID: USER.ID });
    const notifications = () => {
        const send = vi.fn(async () => undefined);
        vi.spyOn(NotificationEngine, 'Instance', 'get').mockReturnValue(
            { Config: async () => undefined, SendNotification: send } as unknown as NotificationEngine);
        return send;
    };

    it('is done by the server that marked the step as asked', async () => {
        const send = notifications();
        await build({ Steps: [assigned()] }).Poll(3);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('is not done by a server that lost the marker to another one', async () => {
        const send = notifications();
        const h = build({ Steps: [assigned()] });
        h.world.MarkedByAnotherServer = true;
        await h.Poll(3);
        expect(send).not.toHaveBeenCalled();
        expect(h.events.filter((e) => e.Kind === 'TaskAwaitingHuman')).toHaveLength(0);
    });

    it('is not repeated, and the step is left alone for a while, when the marker cannot be written', async () => {
        const send = notifications();
        const h = build({ Steps: [assigned()] });
        h.world.FailMarkerWrites = true;
        await h.Poll(2);
        expect(h.Remembered()).toBe(1);
        await h.Poll(HOUR_OF_POLLS);
        expect(send).not.toHaveBeenCalled();
        expect(h.requests).toHaveLength(1);
    });
});

describe('what a server remembers about a step', () => {
    it.each<[string, () => ReturnType<typeof build>]>([
        ['a raise that could not be recorded', () => {
            const h = build();
            h.world.InsertError = 'Timeout';
            h.world.FailRecordWrites = true;
            return h;
        }],
        ['a step with no runner', () => build({ Steps: [taskRow(STEP_ID, { StepType: 'Agent' })] })],
        ['an asked step whose request is not visible', () => build({ Steps: [taskRow(STEP_ID, { ClaimedBy: HUMAN_TASK_NOTIFIED_MARKER })] })],
    ])('%s is forgotten once its workflow is no longer active', async (_name, arrange) => {
        const h = arrange();
        await h.Poll(2);
        expect(h.Remembered()).toBe(1);
        h.steps[0].Status = 'Complete';
        await h.Poll(2);
        expect(h.Remembered()).toBe(0);
    });
});

describe('a Human step that was already asked', () => {
    const waiting = () => taskRow(STEP_ID, { ClaimedBy: HUMAN_TASK_NOTIFIED_MARKER });

    it('is left waiting while a security policy hides its request', async () => {
        const h = build({ Steps: [waiting()], Requests: [{ ID: 'asked', OriginatingTaskID: STEP_ID, Status: 'Requested' }] });
        h.world.HideRequests = true;
        h.world.InsertError = BLOCK_PREDICATE;
        await h.Poll(HOUR_OF_POLLS);
        expect(h.insertTimes).toHaveLength(0);
        expect(h.steps[0]).toMatchObject({ Status: 'Pending', ClaimedBy: HUMAN_TASK_NOTIFIED_MARKER });
        expect(errorLines(STEP_ID)).toHaveLength(1);
    });

    it('is asked again when its request was cancelled', async () => {
        const h = build({ Steps: [waiting()], Requests: [{ ID: 'asked', OriginatingTaskID: STEP_ID, Status: 'Canceled' }] });
        await h.Poll(3);
        expect(h.requests.map((r) => r.Status)).toEqual(['Canceled', 'Requested']);
    });
});

describe('a Human step whose workflow has no agent to ask for it', () => {
    it('says so once, and is not tried again', async () => {
        const h = build({ ParentAgentID: null });
        await h.Poll(HOUR_OF_POLLS);
        expect(h.insertTimes).toHaveLength(0);
        expect(errorLines('no agent to ask on behalf of')).toHaveLength(1);
        expect(h.steps[0].Status).toBe('Pending');
    });
});

describe('a step In Progress that no dispatcher owns', () => {
    const orphan = () => taskRow(STEP_ID, { Status: 'In Progress', StepType: 'Agent', AgentID: 'agent-1', Name: 'Draft' });

    it('is reported once, not on every reconciliation pass', async () => {
        const h = build({ Steps: [orphan()] });
        await h.Reconcile(30);
        expect(errorLines('Draft')).toHaveLength(1);
        expect(vi.mocked(core.LogStatus).mock.calls.filter(([m]) => String(m).includes('Reconciliation:'))).toHaveLength(1);
    });

    it('is not reported again after a pass that could not read the orphans', async () => {
        const h = build({ Steps: [orphan()] });
        await h.Reconcile(1);
        h.world.FailOrphanReads = true;
        await h.Reconcile(1);
        h.world.FailOrphanReads = false;
        await h.Reconcile(1);
        expect(errorLines('Draft')).toHaveLength(1);
    });

    it('is named for what happened, and says what to do', async () => {
        const h = build({ Steps: [orphan()] });
        await h.Reconcile(1);
        const [[line]] = errorLines('Draft');
        expect(String(line)).toContain('OrphanedInProgressReported');
        expect(String(line)).not.toContain('Released');
        expect(String(line)).toContain('TaskGraph.ForceCompleteTask');
        expect(String(line)).toContain(STEP_ID);
    });

    it('is reported again when it was resolved and then happened again', async () => {
        const h = build({ Steps: [orphan()] });
        await h.Reconcile(2);
        h.steps[0].Status = 'Pending';
        await h.Reconcile(1);
        h.steps[0].Status = 'In Progress';
        await h.Reconcile(2);
        expect(errorLines('Draft')).toHaveLength(2);
    });

    it('is not the workflow itself, which is In Progress without a claim for as long as it runs', async () => {
        const h = build(); // healthy: one step waiting for a person, under a workflow that names its agent
        await h.Reconcile(2);
        expect(errorLines('OrphanedInProgress')).toHaveLength(0);
    });

    it('is not a task outside workflows, which no dispatcher ever claims', async () => {
        const todo = taskRow('cccccccc-0000-4000-8000-000000000009', {
            ParentID: 'dddddddd-0000-4000-8000-000000000009', TypeID: 'eeeeeeee-0000-4000-8000-000000000009',
            Status: 'In Progress', AgentID: 'agent-1', Name: 'Ordinary to-do',
        });
        const h = build({ OtherTasks: [todo] });
        await h.Reconcile(2);
        expect(errorLines('Ordinary to-do')).toHaveLength(0);
    });
});

describe('a step nothing can run', () => {
    it('is reported once, not on every poll', async () => {
        const h = build({ Steps: [taskRow(STEP_ID, { StepType: 'Agent' })] });
        await h.Poll(HOUR_OF_POLLS);
        expect(errorLines('has no runner')).toHaveLength(1);
    });
});
