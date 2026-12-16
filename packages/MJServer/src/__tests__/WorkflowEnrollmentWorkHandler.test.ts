/**
 * `workflow.enroll` WorkQueue worker + EngagementEvent goal-exit listener + enrollment lifecycle wiring.
 *
 * The enrollment rules themselves are covered in `@memberjunction/task-graph`; these specs pin the
 * server seam: strict payload validation off the wire (L1), retry/dead-letter outcomes by failure
 * class (H6), the listener's lifecycle — shutdown registration, draining, per-evaluation providers
 * (M6) — the lifecycle bootstrap that runs on every node (H12), and the publisher adapter's
 * de-duplication key and rejection details (H1 / H3).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityEvent, DatabaseProviderBase, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJEngagementEventEntity, type MJWorkQueueTopicEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal, ShutdownRegistry } from '@memberjunction/global';
import {
    TaskGraphQueueRegistry,
    WorkflowEnrollmentService,
    type GoalExitResult,
    type WorkflowEnrollChunkResult,
} from '@memberjunction/task-graph';
import { WorkQueueEngine } from '@memberjunction/work-queue-engine';
import { SuppressTaskGraphSubmission } from '@memberjunction/ai-core-plus';
import type { PublishRequest, PublishResult, WorkContext, WorkJson, WorkMessage } from '@memberjunction/work-queue-core';
import { EnsureWorkQueueConfigured, ToTaskGraphPublishResult, WorkQueueTaskGraphPublisherAdapter } from '../services/TaskGraphWorkQueueService.js';
import {
    ENROLLMENT_UNAVAILABLE_NO_DISPATCHER,
    EnrollmentUnavailableReasonFor,
    StartWorkflowEnrollmentLifecycle,
    StopWorkflowEnrollmentLifecycle,
} from '../services/WorkflowEnrollmentLifecycle.js';
import {
    EnrollmentChunkOutcome,
    ParseWorkflowEnrollChunkPayload,
    WorkflowEnrollmentGoalExitListener,
    WorkflowEnrollmentWorkHandler,
    type ReleasableProviderFactory,
} from '../services/WorkflowEnrollmentWorkHandler.js';

/** A topic row carrying only what the publisher reads (its Name); null-prototype so nothing else resolves. */
function topicRow(name: string): MJWorkQueueTopicEntity {
    const row: MJWorkQueueTopicEntity = Object.create(null);
    return Object.assign(row, { Name: name });
}

const TEST_USER = new UserInfo(null, { ID: '10000000-0000-4000-8000-0000000000E1', Name: 'Enroll Tester', Email: 'enroll@example.org', Type: 'Owner', IsActive: true, UserRoles: [] });

/** A real provider instance (prototype-built: the base is abstract). The handler only passes it through. */
function providerDouble(): IMetadataProvider {
    const provider: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
    return provider;
}
const PROVIDER = providerDouble();

const validPayload = (): { [key: string]: WorkJson } => ({
    Kind: 'Workflow.EnrollChunk',
    BatchID: 'F0000000-0000-4000-8000-000000000001',
    ChunkIndex: 1,
    ChunkCount: 2,
    AgentID: 'A0000000-0000-4000-8000-000000000001',
    SubjectEntityID: 'E0000000-0000-4000-8000-000000000001',
    EnrollmentSource: 'List',
    SourceListID: 'B0000000-0000-4000-8000-000000000001',
    BaseReenrollmentKey: 'q1',
    Configuration: { ReenrollmentPolicy: 'Multiple', GoalExitRules: [{ EventType: 'Form Submit' }] },
    Subjects: [
        { RecordID: 'c-1', ContextInputs: { Tier: 'Gold' } },
        { RecordID: 'c-2', ReenrollmentKey: 'k', EnrollmentEventID: 'D0000000-0000-4000-8000-000000000002' },
    ],
    RequestedByUserID: TEST_USER.ID,
    PublishedAt: '2026-12-15T00:00:00.000Z',
});

const message = (payload: WorkJson): WorkMessage<WorkJson> => ({
    MessageID: 'm-1', Topic: 'workflow.enroll', Attributes: { handlerKey: 'workflow.enroll' }, Payload: payload, PublishedAt: '2026-12-15T00:00:00.000Z',
});

/** A typed WorkContext — only Attempt / MaxAttempts matter to the handler. */
function context(attempt: number, max = 3): WorkContext {
    return {
        SubscriptionName: 'workflow.enroll.default',
        DeliveryID: 'd-1',
        Attempt: attempt,
        MaxAttempts: max,
        IsReplay: false,
        Signal: new AbortController().signal,
        Heartbeat: async () => true,
        Log: { Info: () => undefined, Warn: () => undefined, Error: () => undefined },
    };
}

function handler(): WorkflowEnrollmentWorkHandler {
    const h = new WorkflowEnrollmentWorkHandler();
    h.BindExecutionContext({ ContextUser: TEST_USER, Provider: PROVIDER });
    return h;
}

const chunkResult = (over: Partial<WorkflowEnrollChunkResult> = {}): WorkflowEnrollChunkResult => ({
    EnrolledIDs: [], Skipped: [], Failed: [], StartedGraphCount: 0, RecoveredIDs: [], ...over,
});
const transient = { RecordID: 'c-1', ErrorMessage: 'deadlock', Retryable: true };
const permanent = { RecordID: 'c-2', ErrorMessage: 'agent is Disabled', Retryable: false };

afterEach(async () => {
    vi.restoreAllMocks();
    await StopWorkflowEnrollmentLifecycle();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
});

describe('ParseWorkflowEnrollChunkPayload (L1 — strict, shared validation)', () => {
    it('narrows a valid chunk, field by field', () => {
        const parsed = ParseWorkflowEnrollChunkPayload(validPayload());
        if ('Error' in parsed) throw new Error(parsed.Error);
        expect(parsed.Payload).toMatchObject({ BatchID: 'F0000000-0000-4000-8000-000000000001', EnrollmentSource: 'List', BaseReenrollmentKey: 'q1' });
        expect(parsed.Payload.Subjects).toEqual([
            { RecordID: 'c-1', ContextInputs: { Tier: 'Gold' } },
            { RecordID: 'c-2', ReenrollmentKey: 'k', EnrollmentEventID: 'D0000000-0000-4000-8000-000000000002' },
        ]);
        expect(parsed.Payload.Configuration).toEqual({ ReenrollmentPolicy: 'Multiple', GoalExitRules: [{ EventType: 'Form Submit' }] });
    });

    it.each([
        ['wrong kind', { Kind: 'TaskGraph.RunGraph' }, 'Kind'],
        ['unknown source', { EnrollmentSource: 'Webhook' }, 'EnrollmentSource'],
        ['missing agent', { AgentID: null }, 'AgentID'],
        ['non-UUID batch', { BatchID: 'batch-1' }, 'BatchID'],
        ['non-UUID requester', { RequestedByUserID: 'system' }, 'RequestedByUserID'],
        ['malformed list ID', { SourceListID: "x' OR 1=1" }, 'SourceListID'],
        ['missing PublishedAt', { PublishedAt: null }, 'PublishedAt'],
        ['subjects not an array', { Subjects: 'c-1' }, 'Subjects'],
        ['empty subjects', { Subjects: [] }, 'Subjects'],
        ['a blank subject', { Subjects: [{ RecordID: ' ' }] }, 'Subjects[0]'],
        ['a non-object subject', { Subjects: [{ RecordID: 'c-1' }, 'junk'] }, 'Subjects[1]'],
        ['a non-UUID event ID', { Subjects: [{ RecordID: 'c-1', EnrollmentEventID: 'evt' }] }, 'EnrollmentEventID'],
        ['a non-string delivery ID', { Subjects: [{ RecordID: 'c-1', DeliveryID: 7 }] }, 'DeliveryID'],
        ['a non-UUID delivery ID', { Subjects: [{ RecordID: 'c-1', DeliveryID: 'page-1' }] }, 'DeliveryID'],
        ['an unknown policy', { Configuration: { ReenrollmentPolicy: 'Always' } }, 'ReenrollmentPolicy'],
        ['a Cooldown without hours', { Configuration: { ReenrollmentPolicy: 'Cooldown' } }, 'CooldownHours'],
        ['a rule that matches nothing', { Configuration: { GoalExitRules: [{}] } }, 'matches nothing'],
        ['an unrecognized requester-scope key', { RequesterScope: { APIKeyRowFilters: [], Bypass: true } }, "unrecognized key 'Bypass'"],
        ['a tampered row-filter binding', { RequesterScope: { APIKeyRowFilters: [{ EntityID: 'E1000000-0000-4000-8000-000000000001', PermissionType: 'Read', FilterID: "x' OR 1=1" }] } }, 'FilterID'],
        ['a non-object requester scope', { RequesterScope: 'admin' }, 'RequesterScope'],
    ])('refuses %s (the whole envelope, never a silent partial)', (_label, over, expected) => {
        const parsed = ParseWorkflowEnrollChunkPayload({ ...validPayload(), ...over });
        expect('Error' in parsed && parsed.Error).toContain(expected);
    });
});

describe('ParseWorkflowEnrollChunkPayload — M2 per-membership DeliveryID survives the wire', () => {
    it('carries a subject\'s stable DeliveryID through to the service payload', () => {
        const deliveryID = 'D1000000-0000-4000-8000-0000000000AA';
        const parsed = ParseWorkflowEnrollChunkPayload({ ...validPayload(), Subjects: [{ RecordID: 'c-1', EnrollmentEventID: 'D0000000-0000-4000-8000-000000000002', DeliveryID: deliveryID }] });
        if ('Error' in parsed) throw new Error(parsed.Error);
        expect(parsed.Payload.Subjects).toEqual([{ RecordID: 'c-1', EnrollmentEventID: 'D0000000-0000-4000-8000-000000000002', DeliveryID: deliveryID }]);
    });
});

describe('ParseWorkflowEnrollChunkPayload — H7 requester scope survives the wire', () => {
    it('carries the request\'s API-key row filters and acting context through to the service payload', () => {
        const scope = {
            APIKeyRowFilters: [{ EntityID: 'E1000000-0000-4000-8000-000000000001', PermissionType: 'Read', FilterID: 'F1000000-0000-4000-8000-000000000001' }],
            APIKeyActingContext: { ActingOrganizationID: 'org-1', ActingCompanyIDs: ['c1'] },
        };
        const parsed = ParseWorkflowEnrollChunkPayload({ ...validPayload(), RequesterScope: scope });
        if ('Error' in parsed) throw new Error(parsed.Error);
        expect(parsed.Payload.RequesterScope).toEqual(scope);
        const none = ParseWorkflowEnrollChunkPayload(validPayload());
        if ('Error' in none) throw new Error(none.Error);
        expect(none.Payload.RequesterScope).toBeNull();
    });
});

describe('WorkflowEnrollmentWorkHandler (H6 — outcomes by failure class)', () => {
    it('completes a processed chunk, acting as the bound worker identity', async () => {
        const spy = vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ EnrolledIDs: ['e1'] }));
        const outcome = await handler().Handle(message(validPayload()), context(1));
        expect(outcome).toEqual({ Kind: 'Complete' });
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ BatchID: 'F0000000-0000-4000-8000-000000000001' }), PROVIDER, TEST_USER);
    });

    it('retries transient subject failures while attempts remain, then DEAD-LETTERS on the last attempt (never Complete)', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ Failed: [transient] }));
        expect((await handler().Handle(message(validPayload()), context(1))).Kind).toBe('Retry');
        const last = await handler().Handle(message(validPayload()), context(3));
        expect(last.Kind).toBe('DeadLetter');
        expect(last.Kind === 'DeadLetter' && last.Reason).toContain('transient failure(s) after 3 attempt(s)');
    });

    it('dead-letters permanent failures immediately, without burning retries', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ Failed: [permanent] }));
        const outcome = await handler().Handle(message(validPayload()), context(1));
        expect(outcome.Kind).toBe('DeadLetter');
        expect(outcome.Kind === 'DeadLetter' && outcome.Reason).toContain('agent is Disabled');
    });

    it('retries a mixed chunk while transient failures can still clear', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockResolvedValue(chunkResult({ Failed: [transient, permanent] }));
        expect((await handler().Handle(message(validPayload()), context(2))).Kind).toBe('Retry');
        expect(EnrollmentChunkOutcome(chunkResult({ Failed: [transient, permanent] }), 'b', { Attempt: 3, MaxAttempts: 3 })).toMatchObject({
            Kind: 'DeadLetter', Reason: expect.stringMatching(/1 permanent failure\(s\).*1 transient failure\(s\)/),
        });
    });

    it('retries a thrown error and dead-letters it once attempts are exhausted', async () => {
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk').mockRejectedValue(new Error('db down'));
        expect(await handler().Handle(message(validPayload()), context(1))).toEqual({ Kind: 'Retry', Reason: 'db down' });
        expect(await handler().Handle(message(validPayload()), context(3))).toEqual({ Kind: 'DeadLetter', Reason: 'db down' });
    });

    it('N6: a requester lookup that FAILS (infrastructure) retries — it never dead-letters on attempt 1 (review repro)', async () => {
        WorkflowEnrollmentService.Instance.RegisterUserResolver({ ResolveUser: async () => { throw new Error('Reading user failed: connection reset'); } });
        try {
            const first = await handler().Handle(message(validPayload()), context(1, 5));
            expect(first.Kind).toBe('Retry');
            expect(first.Kind === 'Retry' && first.Reason).toContain('connection reset');
        } finally {
            WorkflowEnrollmentService.Instance.RegisterUserResolver(null);
        }
    });

    it('N6: an AUTHORITATIVELY unknown requester still dead-letters at once', async () => {
        WorkflowEnrollmentService.Instance.RegisterUserResolver({ ResolveUser: async () => null });
        try {
            const outcome = await handler().Handle(message(validPayload()), context(1, 5));
            expect(outcome.Kind).toBe('DeadLetter');
            expect(outcome.Kind === 'DeadLetter' && outcome.Reason).toContain('was not found');
        } finally {
            WorkflowEnrollmentService.Instance.RegisterUserResolver(null);
        }
    });

    it('dead-letters an invalid payload without touching the service', async () => {
        const spy = vi.spyOn(WorkflowEnrollmentService.Instance, 'ProcessEnrollmentChunk');
        const outcome = await handler().Handle(message({ ...validPayload(), Subjects: [{ RecordID: '' }] }), context(1));
        expect(outcome.Kind).toBe('DeadLetter');
        expect(spy).not.toHaveBeenCalled();
    });
});

describe('WorkflowEnrollmentGoalExitListener (M6 — owned lifecycle)', () => {
    function raise(type: BaseEntityEvent['type'], subType: BaseEntityEvent['saveSubType'], entity: BaseEntity): void {
        const event = new BaseEntityEvent();
        event.type = type;
        event.saveSubType = subType;
        event.baseEntity = entity;
        event.provider = PROVIDER;
        MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: event, component: entity });
    }
    const engagementEvent = (): MJEngagementEventEntity => {
        const entity: MJEngagementEventEntity = Object.create(MJEngagementEventEntity.prototype);
        return entity;
    };
    const empty: GoalExitResult = { ExitedEnrollmentIDs: [], CancelledRootTaskIDs: [], PendingCancelEnrollmentIDs: [], Failures: [] };

    function factory(): ReleasableProviderFactory & { Created: IMetadataProvider[]; Released: IMetadataProvider[]; FailNext: boolean } {
        const state = {
            Created: [] as IMetadataProvider[],
            Released: [] as IMetadataProvider[],
            FailNext: false,
            CreateProvider: async (): Promise<IMetadataProvider> => {
                if (state.FailNext) {
                    state.FailNext = false;
                    throw new Error('pool exhausted');
                }
                const p = providerDouble();
                state.Created.push(p);
                return p;
            },
            ReleaseProvider: async (p: IMetadataProvider): Promise<void> => {
                state.Released.push(p);
            },
        };
        return state;
    }

    it('sends only newly created engagement events to the goal-exit hook, each with its own released provider', async () => {
        const hook = vi.spyOn(WorkflowEnrollmentService.Instance, 'HandleEngagementEvent').mockResolvedValue(empty);
        const providers = factory();
        const listener = new WorkflowEnrollmentGoalExitListener(providers, TEST_USER);
        listener.Start();
        listener.Start(); // idempotent
        const engagement = engagementEvent();
        const other: BaseEntity = Object.create(BaseEntity.prototype);
        raise('save', 'create', engagement);
        raise('save', 'update', engagement);
        raise('delete', undefined, engagement);
        raise('save', 'create', other);
        await listener.Drain();
        expect(hook).toHaveBeenCalledTimes(1);
        expect(hook).toHaveBeenCalledWith(engagement, providers.Created[0], TEST_USER);
        expect(providers.Released).toEqual(providers.Created);

        await listener.Stop();
        raise('save', 'create', engagementEvent());
        await listener.Drain();
        expect(hook).toHaveBeenCalledTimes(1);
    });

    it('a provider-factory failure affects only that event (no sticky rejected promise)', async () => {
        const hook = vi.spyOn(WorkflowEnrollmentService.Instance, 'HandleEngagementEvent').mockResolvedValue(empty);
        const providers = factory();
        const listener = new WorkflowEnrollmentGoalExitListener(providers, TEST_USER);
        listener.Start();
        try {
            providers.FailNext = true;
            raise('save', 'create', engagementEvent());
            await listener.Drain();
            raise('save', 'create', engagementEvent());
            await listener.Drain();
            expect(hook).toHaveBeenCalledTimes(1);
        } finally {
            await listener.Stop();
        }
    });

    it('registers with ShutdownRegistry, and Stop()/Shutdown() drains in-flight evaluations before resolving', async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let finished = false;
        vi.spyOn(WorkflowEnrollmentService.Instance, 'HandleEngagementEvent').mockImplementation(async () => {
            await gate;
            finished = true;
            return empty;
        });
        const listener = new WorkflowEnrollmentGoalExitListener(factory(), TEST_USER);
        listener.Start();
        expect(ShutdownRegistry.Instance.List()).toContain(listener);
        raise('save', 'create', engagementEvent());
        await vi.waitFor(() => expect(listener.InFlightCount).toBe(1));

        const stopping = listener.Shutdown();
        setTimeout(release, 5);
        await stopping;
        expect(finished).toBe(true);
        expect(listener.IsRunning).toBe(false);
        expect(ShutdownRegistry.Instance.List()).not.toContain(listener);
    });
});

describe('StartWorkflowEnrollmentLifecycle (H12 — every node, any platform)', () => {
    it('registers the WorkQueue publisher bridge and starts one goal-exit listener, idempotently', async () => {
        TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
        const providers: ReleasableProviderFactory = { CreateProvider: async () => PROVIDER };
        const first = StartWorkflowEnrollmentLifecycle(providers, TEST_USER, { RunReconciler: false, DispatcherSupported: false });
        const second = StartWorkflowEnrollmentLifecycle(providers, TEST_USER, { RunReconciler: true, DispatcherSupported: true });

        expect(second).toBe(first);
        expect(TaskGraphQueueRegistry.Instance.Publisher).toBeInstanceOf(WorkQueueTaskGraphPublisherAdapter);
        expect(first.Listener.IsRunning).toBe(true);
        expect(first.Reconciler).toBeNull();

        await StopWorkflowEnrollmentLifecycle();
        expect(first.Listener.IsRunning).toBe(false);
    });

    it('N5: an explicit stop resolves only after an in-flight reconcile sweep finished and released its provider (review repro)', async () => {
        let releaseSweep: () => void = () => undefined;
        const sweepGate = new Promise<void>((resolve) => { releaseSweep = resolve; });
        vi.spyOn(WorkflowEnrollmentService.Instance, 'ReconcileLiveEnrollments').mockImplementation(async () => { await sweepGate; return 0; });
        const released: IMetadataProvider[] = [];
        const lifecycle = StartWorkflowEnrollmentLifecycle(
            { CreateProvider: async () => PROVIDER, ReleaseProvider: async (p) => { released.push(p); } },
            TEST_USER,
            { RunReconciler: true, DispatcherSupported: true },
        );
        const sweep = lifecycle.Reconciler?.RunOnce();
        await new Promise((resolve) => setImmediate(resolve));
        expect(lifecycle.Reconciler?.IsSweeping).toBe(true);

        let stopped = false;
        const stopping = StopWorkflowEnrollmentLifecycle().then(() => { stopped = true; });
        await new Promise((resolve) => setImmediate(resolve));
        expect(stopped).toBe(false);
        expect(released).toEqual([]);

        releaseSweep();
        await stopping;
        await sweep;
        expect(stopped).toBe(true);
        expect(released).toEqual([PROVIDER]);
        expect(lifecycle.Reconciler?.IsSweeping).toBe(false);
    });

    it('N5: after ShutdownRegistry.ShutdownAll(), starting again yields a FRESH running listener (review repro)', async () => {
        const providers: ReleasableProviderFactory = { CreateProvider: async () => PROVIDER };
        const first = StartWorkflowEnrollmentLifecycle(providers, TEST_USER, { RunReconciler: false, DispatcherSupported: true });
        await ShutdownRegistry.Instance.ShutdownAll();
        ShutdownRegistry.Instance.ResetForTests();
        expect(first.Listener.IsRunning).toBe(false);

        const restarted = StartWorkflowEnrollmentLifecycle(providers, TEST_USER, { RunReconciler: false, DispatcherSupported: true });
        expect(restarted).not.toBe(first);
        expect(restarted.Listener.IsRunning).toBe(true);
    });

    it('H12: a host whose database cannot be dispatched (PostgreSQL today) REFUSES enrollment instead of stranding journeys', async () => {
        StartWorkflowEnrollmentLifecycle({ CreateProvider: async () => PROVIDER }, TEST_USER, { RunReconciler: false, DispatcherSupported: false });
        expect(WorkflowEnrollmentService.Instance.EnrollmentUnavailableReason).toBe(ENROLLMENT_UNAVAILABLE_NO_DISPATCHER);
        const publish = vi.spyOn(WorkQueueEngine.Instance, 'PublishAs');
        const result = await WorkflowEnrollmentService.Instance.EnrollAudience({
            AgentID: 'A0000000-0000-4000-8000-000000000001', SubjectEntityID: 'E0000000-0000-4000-8000-000000000001',
            Subjects: [{ RecordID: 'c-1' }], ContextUser: TEST_USER,
        });
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('no task-graph dispatcher');
        expect(publish).not.toHaveBeenCalled();

        const parsed = ParseWorkflowEnrollChunkPayload(validPayload());
        if ('Error' in parsed) throw new Error(parsed.Error);
        const chunk = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(parsed.Payload, PROVIDER, TEST_USER);
        expect(chunk.Failed.every((f) => f.Retryable)).toBe(true);
        expect(chunk.StartedGraphCount).toBe(0);

        await StopWorkflowEnrollmentLifecycle();
        expect(WorkflowEnrollmentService.Instance.EnrollmentUnavailableReason).toBeNull();
    });

    it('R3-3: MJ_DISABLE_TASK_GRAPH_DISPATCHER=1 (explicit submission suppression) REFUSES enrollment even on a SQL Server host (review repro)', async () => {
        SuppressTaskGraphSubmission('MJ_DISABLE_TASK_GRAPH_DISPATCHER=1 is set on this host');
        try {
            StartWorkflowEnrollmentLifecycle({ CreateProvider: async () => PROVIDER }, TEST_USER, { RunReconciler: false, DispatcherSupported: true });
            expect(WorkflowEnrollmentService.Instance.EnrollmentUnavailableReason).toContain('MJ_DISABLE_TASK_GRAPH_DISPATCHER=1');
            const publish = vi.spyOn(WorkQueueEngine.Instance, 'PublishAs');
            const refused = await WorkflowEnrollmentService.Instance.EnrollAudience({
                AgentID: 'A0000000-0000-4000-8000-000000000001', SubjectEntityID: 'E0000000-0000-4000-8000-000000000001',
                Subjects: [{ RecordID: 'c-1' }], ContextUser: TEST_USER,
            });
            expect(refused.Success).toBe(false);
            expect(refused.ErrorMessage).toContain('suppressed');
            expect(publish).not.toHaveBeenCalled();

            // A chunk that still reaches this host's worker writes nothing and starts no graph.
            const parsed = ParseWorkflowEnrollChunkPayload(validPayload());
            if ('Error' in parsed) throw new Error(parsed.Error);
            const chunk = await WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk(parsed.Payload, PROVIDER, TEST_USER);
            expect(chunk.StartedGraphCount).toBe(0);
            expect(chunk.EnrolledIDs).toEqual([]);
            expect(chunk.Failed.every((f) => f.Retryable)).toBe(true);
        } finally {
            SuppressTaskGraphSubmission('');
            await StopWorkflowEnrollmentLifecycle();
        }
    });

    it('R3-3: an ordinary API-only replica (dispatcher elsewhere, nothing suppressed) still accepts enrollment', () => {
        expect(EnrollmentUnavailableReasonFor({ DispatcherSupported: true })).toBeNull();
        SuppressTaskGraphSubmission('MJ_DISABLE_TASK_GRAPH_DISPATCHER=1 is set on this host');
        try {
            expect(EnrollmentUnavailableReasonFor({ DispatcherSupported: true })).toContain('suppressed');
        } finally {
            SuppressTaskGraphSubmission('');
        }
        expect(EnrollmentUnavailableReasonFor({ DispatcherSupported: false })).toBe(ENROLLMENT_UNAVAILABLE_NO_DISPATCHER);
    });

    it('runs the progress reconciler where asked, registered for shutdown', async () => {
        const reconcile = vi.spyOn(WorkflowEnrollmentService.Instance, 'ReconcileLiveEnrollments').mockResolvedValue(2);
        const released: IMetadataProvider[] = [];
        const lifecycle = StartWorkflowEnrollmentLifecycle(
            { CreateProvider: async () => PROVIDER, ReleaseProvider: async (p) => { released.push(p); } },
            TEST_USER,
            { RunReconciler: true, DispatcherSupported: true },
        );
        expect(lifecycle.Reconciler).not.toBeNull();
        expect(ShutdownRegistry.Instance.List()).toContain(lifecycle.Reconciler);
        expect(await lifecycle.Reconciler?.RunOnce()).toBe(2);
        expect(reconcile).toHaveBeenCalledWith(PROVIDER, TEST_USER);
        expect(released).toEqual([PROVIDER]);
    });
});

describe('WorkQueueTaskGraphPublisherAdapter (H1 / H3)', () => {
    it('hands the producer\'s DeduplicationKey to the engine\'s real field, and preserves rejection details', async () => {
        const captured: Array<PublishRequest<WorkJson>> = [];
        vi.spyOn(WorkQueueEngine.Instance, 'Topics', 'get').mockReturnValue([topicRow('workflow.enroll')]);
        vi.spyOn(WorkQueueEngine.Instance, 'PublishAs').mockImplementation(async <T extends WorkJson>(_topic: string, requests: PublishRequest<T>[]) => {
            captured.push(...requests);
            const results: PublishResult[] = [
                { MessageID: 'm-1', Status: 'Accepted' },
                { MessageID: '', Status: 'Rejected', Error: { Code: 'PayloadTooLarge', Message: 'Envelope is 300000 bytes', Retryable: false } },
            ];
            return results;
        });
        const base = { Topic: 'workflow.enroll', HandlerKey: 'workflow.enroll', CorrelationId: 'c', SubjectType: 'MJ: AI Agents', SubjectId: 'a', Payload: { x: 1 } };
        const out = await new WorkQueueTaskGraphPublisherAdapter().Publish(
            [{ ...base, IdempotencyKey: 'k-0', DeduplicationKey: 'k-0' }, { ...base, IdempotencyKey: 'k-1' }],
            TEST_USER,
        );
        expect(captured[0].DeduplicationKey).toBe('k-0');
        expect(captured[1].DeduplicationKey).toBeUndefined();
        expect(captured[0].Attributes?.idempotencyKey).toBe('k-0');
        expect(out[0]).toEqual({ WorkItemId: 'm-1', Status: 'Accepted', MessageId: 'k-0' });
        expect(out[1]).toEqual({ WorkItemId: '', Status: 'Rejected', MessageId: 'k-1', ErrorCode: 'PayloadTooLarge', ErrorMessage: 'Envelope is 300000 bytes', Retryable: false });
    });

    it('H12: configures WorkQueueEngine ON DEMAND so an API-only node publishes cold (review repro)', async () => {
        const topics: MJWorkQueueTopicEntity[] = [];
        vi.spyOn(WorkQueueEngine.Instance, 'Topics', 'get').mockImplementation(() => topics);
        const config = vi.spyOn(WorkQueueEngine.Instance, 'Config').mockImplementation(async () => { topics.push(topicRow('workflow.enroll')); });
        vi.spyOn(WorkQueueEngine.Instance, 'PublishAs').mockResolvedValue([{ MessageID: 'm-1', Status: 'Accepted' }]);
        const base = { Topic: 'workflow.enroll', HandlerKey: 'workflow.enroll', CorrelationId: 'c', SubjectType: 'MJ: AI Agents', SubjectId: 'a', Payload: { x: 1 } };
        const out = await new WorkQueueTaskGraphPublisherAdapter().Publish([{ ...base, IdempotencyKey: 'k-0' }], TEST_USER, PROVIDER);
        expect(config).toHaveBeenCalledTimes(1);
        expect(config).toHaveBeenCalledWith(false, TEST_USER, PROVIDER);
        expect(out[0].Status).toBe('Accepted');

        // Already configured and the topic is known: no further configuration.
        await EnsureWorkQueueConfigured('workflow.enroll', TEST_USER, PROVIDER);
        expect(config).toHaveBeenCalledTimes(1);
    });

    it('H12: a topic missing from an already-loaded engine triggers exactly one refresh', async () => {
        const topics: MJWorkQueueTopicEntity[] = [topicRow('comms.send')];
        vi.spyOn(WorkQueueEngine.Instance, 'Topics', 'get').mockImplementation(() => topics);
        const config = vi.spyOn(WorkQueueEngine.Instance, 'Config').mockResolvedValue(undefined);
        await EnsureWorkQueueConfigured('workflow.enroll', TEST_USER, PROVIDER);
        expect(config).toHaveBeenCalledTimes(1);
        expect(config).toHaveBeenCalledWith(true, TEST_USER, PROVIDER);
    });

    it('ToTaskGraphPublishResult keeps a Duplicate as a non-rejection', () => {
        expect(ToTaskGraphPublishResult({ MessageID: 'orig', Status: 'Duplicate' }, 'k')).toEqual({ WorkItemId: 'orig', Status: 'Duplicate', MessageId: 'k' });
    });
});
