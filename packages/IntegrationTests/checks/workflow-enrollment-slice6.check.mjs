/**
 * Slice 6 — Workflows enrollment: dual-DBMS (SQL Server / PostgreSQL) integration check.
 *
 * Exercises the real `@memberjunction/task-graph` enrollment stack end to end against a provider,
 * through the PRODUCTION seams rather than around them:
 *   1. chunked `workflow.enroll` dispatch, each chunk round-tripped through JSON (the wire) and run by
 *      the real `WorkflowEnrollmentWorkHandler` (strict parser + outcome classification) + `Once` dedup
 *   2. a LEGACY mixed-case UUID subject row (`AaAa…`, stored verbatim) still dedups a `Once`
 *      re-enrollment of the canonical lower-case spelling — on PostgreSQL, where text compares exactly
 *   3. ListDeltaEnrollmentWatcher list-membership deltas (`EnrollmentSource = 'List'`, no duplicates),
 *      including a `Pending → Active` approval picked up by the next pass, and the late-commit sweep
 *      re-publishing already-enrolled members without enrolling any of them twice
 *   4. live step synchronization: a Wait / External task is reached by a REAL `TaskGraphDispatcher`
 *      (`loadGraphState` → `reachWaitingStep`), which durably parks it (`Pending` + `ClaimedBy =
 *      WAITING_STEP_MARKER`) and itself emits the `TaskWaiting` frame into the production
 *      `WorkflowEnrollmentTaskGraphObserver` — the check never fabricates the frame of a park. A frame
 *      for an UNPARKED task (the one synthetic frame, deliberately) must change nothing
 *   5. EngagementEvent goal exit through the post-save `WorkflowEnrollmentGoalExitListener` →
 *      `'Exited Goal'` + cancellation of the graph's pending waits
 *   6. goal-exit cancel RECOVERY: a refused cancel leaves the pending-cancel marker; a later
 *      `ReconcileLiveEnrollments` — no new event, no frame — confirms the cancel and clears it
 *   8. the PRODUCTION publisher: `RegisterTaskGraphWorkQueueBridge` registers the real
 *      `WorkQueueTaskGraphPublisherAdapter`; its engine-level envelopes (topic, real `DeduplicationKey`
 *      field, correlation, `handlerKey` attribute, JSON payload) are captured at the
 *      `WorkQueueEngine.PublishAs` boundary and each one is run through the production handler
 *   7. GetStepFunnelCounts: on a `DatabaseProviderBase` it MUST answer with one GROUP BY statement
 *      (a `ViewFallback` there fails the check); a role-less reader is refused outright; a reader with
 *      an effective ROW filter sees only matching rows; a reader denied `CurrentStepID` (but not
 *      `CurrentStepName`) gets separate per-name buckets with no step IDs
 *
 * Steps 1–7 replace the WorkQueue transport with an in-process capturing publisher (the check drives
 * the worker itself, so it needs neither MJAPI nor a running WorkQueue host). Step 8 proves the
 * production adapter in front of it; it stops at the engine's `PublishAs` boundary on purpose —
 * enqueueing for real would hand the check's chunks to whatever WorkQueue host shares the database,
 * and the engine's own persistence is covered by the WorkQueue packages. Every seeded row carries a
 * random tag and is removed in `finally`. A sub-assertion that cannot run against the target database
 * is reported in `skipped` with its reason (and logged) — never passed silently.
 *
 * Usage: `node test-harnesses/integration.mjs --check workflow-enrollment-slice6`
 *        (DB_PLATFORM=postgresql for the PostgreSQL leg)
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { DatabaseProviderBase, EntityPermissionType, SetProvider, RunView, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import {
    ApplyRequesterScope,
    TaskGraphDispatcher,
    BuildFunnelGroupBySQL,
    GOAL_EXIT_CANCEL_PENDING_MARKER,
    ListDeltaEnrollmentWatcher,
    ResolveFunnelFieldAccess,
    TaskGraphQueueRegistry,
    WAITING_STEP_MARKER,
    WORKFLOW_ENROLL_TOPIC,
    WorkflowEnrollmentService,
    WorkflowEnrollmentTaskGraphObserver,
} from '../../TaskGraph/dist/index.js';
import { WorkflowEnrollmentGoalExitListener, WorkflowEnrollmentWorkHandler } from '../../MJServer/dist/services/WorkflowEnrollmentWorkHandler.js';
import { EngagementEventService } from '../../MJServer/dist/visitors/EngagementEventService.js';
import { RegisterTaskGraphWorkQueueBridge, WorkQueueTaskGraphPublisherAdapter } from '../../MJServer/dist/services/TaskGraphWorkQueueService.js';
import { WorkQueueEngine } from '../../WorkQueue/Engine/dist/index.js';

const require = createRequire(import.meta.url);

const ENROLLMENTS = 'MJ: Workflow Enrollments';

/** Subjects enrolled directly in step 1, and the chunk size that splits them into three messages. */
const DIRECT_SUBJECT_COUNT = 5;
const DIRECT_CHUNK_SIZE = 2;

/** Members the list watcher enrolls: two Active at seed time, one added late, one approved from Pending. */
const LIST_ENROLLED_COUNT = 4;

/** The single legacy mixed-case row seeded by the legacy-subject step (Status `Completed`). */
const LEGACY_ROW_COUNT = 1;

/** Enrollments that exit on a goal: one through the post-save listener, one through the recovered cancel. */
const GOAL_EXITED_COUNT = 2;

/** Enrollments left Waiting at funnel time: the one parked on the External step (the Wait one exited). */
const WAITING_COUNT = 1;

/** How long the check waits for the post-save goal-exit listener to finish evaluating an event. */
const LISTENER_TIMEOUT_MS = 10_000;

/** Subjects enrolled through the PRODUCTION publisher adapter in step 8 (after the funnel, so its totals are unaffected). */
const PRODUCTION_PUBLISH_SUBJECT_COUNT = 2;

/** The seeded Wait step's duration: one day, so the parked step is still waiting long after the check ends. */
const WAIT_DURATION_SECONDS = 86_400;

/**
 * Claim lease handed to the check's `TaskGraphDispatcher`. Parking (`spTaskGraphMarkWaiting`) takes no
 * lease and the check's dispatcher never claims a task to RUN it, so zero states exactly that.
 */
const PARK_ONLY_CLAIM_TTL_SECONDS = 0;

/**
 * Legacy spelling of a UUID subject key: mixed case on purpose, as an older writer could have stored
 * it before keys were canonicalized. The tail is random so parallel runs never collide.
 */
const LEGACY_SUBJECT_PREFIX = 'AaAaAAAA-0000-4000-8000-';
/** Hex digits in a UUID's final group. */
const UUID_FINAL_GROUP_LENGTH = 12;

/** Step names seeded on the journey — the funnel's bucket keys when `CurrentStepID` is hidden. */
const WAIT_STEP_NAME = 'Cool Off';
const REPLY_STEP_NAME = 'Await Reply';
const GOAL_EXIT_REASON = 'Converted on the demo form';

/**
 * Captures `workflow.enroll` publishes so the check can run the worker in-process. Every chunk is
 * JSON round-tripped (what the queue stores) and handed to the REAL `WorkflowEnrollmentWorkHandler`,
 * so the strict wire parser and the Complete / Retry / DeadLetter classification are exercised too.
 * Any outcome other than `Complete` fails the check — a transient per-subject failure surfaces as
 * `Retry`, so nothing the worker hit can hide behind the capture.
 */
export class CapturingEnrollmentPublisher {
    constructor() {
        this.Requests = [];
    }
    async Publish(requests) {
        this.Requests.push(...requests);
        return requests.map((r) => ({ WorkItemId: r.IdempotencyKey, Status: 'Accepted' }));
    }
    /** Runs every captured chunk through the production handler; returns per-chunk results + outcomes. */
    async Drain(provider, user) {
        const results = [];
        const pending = this.Requests.splice(0, this.Requests.length);
        for (const req of pending) {
            assert.ok(req.DeduplicationKey, 'every workflow.enroll publish must carry the queue DeduplicationKey');
            const wire = JSON.parse(JSON.stringify(req.Payload));
            assert.ok('RequesterScope' in wire, 'every workflow.enroll chunk must carry RequesterScope (null when the request had no API-key scope)');
            let chunkResult = null;
            const service = WorkflowEnrollmentService.Instance;
            await withIntercept(service, 'ProcessEnrollmentChunk', (process) => async (...args) => (chunkResult = await process.apply(service, args)), async () => {
                const handler = new WorkflowEnrollmentWorkHandler();
                handler.BindExecutionContext({ ContextUser: user, Provider: provider });
                const outcome = await handler.Handle(
                    { MessageID: req.IdempotencyKey, Topic: req.Topic, Attributes: { handlerKey: req.HandlerKey }, Payload: wire, PublishedAt: wire.PublishedAt },
                    { Attempt: 1, MaxAttempts: 3, SubscriptionName: 'check', DeliveryID: req.IdempotencyKey, IsReplay: false, Signal: new AbortController().signal, Heartbeat: async () => true, Log: { Info() {}, Warn() {}, Error() {} } },
                );
                assert.equal(outcome.Kind, 'Complete', `workflow.enroll handler outcome: ${JSON.stringify(outcome)}`);
            });
            assert.ok(chunkResult, 'the handler must have processed the chunk');
            results.push(chunkResult);
        }
        return results;
    }
}

const sum = (results, pick) => results.reduce((n, r) => n + pick(r), 0);
const eqId = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const timeMs = (v) => (v instanceof Date ? v.getTime() : Date.parse(String(v)));

/**
 * Temporarily replaces `target[name]` with `wrap(original)` for the duration of `fn`, then restores
 * EXACTLY what was there: an own property is put back, an inherited one is uncovered again.
 */
async function withIntercept(target, name, wrap, fn) {
    const own = Object.getOwnPropertyDescriptor(target, name);
    const original = target[name];
    target[name] = wrap(original);
    try {
        return await fn();
    } finally {
        if (own) Object.defineProperty(target, name, own);
        else delete target[name];
    }
}

async function saveOrThrow(entity, label) {
    const ok = await entity.Save();
    assert.equal(ok, true, `Saving ${label} failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown'}`);
    return entity;
}

async function newEntity(provider, user, entityName, fields) {
    const entity = await provider.GetEntityObject(entityName, user);
    entity.NewRecord();
    Object.assign(entity, fields);
    return saveOrThrow(entity, entityName);
}

async function loadRows(provider, user, entityName, filter, extra = {}) {
    const res = await RunView.FromMetadataProvider(provider).RunView(
        { EntityName: entityName, ExtraFilter: filter, ResultType: 'simple', BypassCache: true, ...extra },
        user,
    );
    assert.equal(res.Success, true, res.ErrorMessage);
    return res.Results ?? [];
}

async function loadEnrollment(ctx, id) {
    const [row] = await loadRows(ctx.provider, ctx.user, ENROLLMENTS, `ID='${id}'`);
    assert.ok(row, `enrollment ${id} must exist`);
    return row;
}

/** A copy of `user` that is NOT the shared instance — what MJ stamps per-request restrictions on. */
function cloneUser(user, provider) {
    return new UserInfo(provider, { ...user, _UserRoles: undefined, UserRoles: user.UserRoles });
}

/** Seeds a two-step Flow agent (Wait → External), a list of the subject entity, and its members. */
async function seedWorld(provider, user, tag, track) {
    const subjectEntity = provider.EntityByName('MJ: Users');
    assert.ok(subjectEntity, 'MJ: Users entity metadata must be loaded');
    const flowType = (await loadRows(provider, user, 'MJ: AI Agent Types', "Name='Flow'", { Fields: ['ID'], MaxRows: 1 }))[0];

    const agent = await newEntity(provider, user, 'MJ: AI Agents', {
        Name: `Slice6 Journey ${tag}`,
        Description: 'Workflow enrollment integration check journey.',
        TypeID: flowType?.ID ?? null,
        Status: 'Active',
    });
    track('MJ: AI Agents', agent.ID);
    const waitStep = await newEntity(provider, user, 'MJ: AI Agent Steps', {
        AgentID: agent.ID, Name: WAIT_STEP_NAME, StepType: 'Wait', StartingStep: true, Status: 'Active',
        Configuration: JSON.stringify({ durationSeconds: WAIT_DURATION_SECONDS }),
    });
    track('MJ: AI Agent Steps', waitStep.ID);
    const replyStep = await newEntity(provider, user, 'MJ: AI Agent Steps', {
        AgentID: agent.ID, Name: REPLY_STEP_NAME, StepType: 'External', StartingStep: false, Status: 'Active',
        Configuration: JSON.stringify({ domain: 'email-reply' }),
    });
    track('MJ: AI Agent Steps', replyStep.ID);
    const path = await newEntity(provider, user, 'MJ: AI Agent Step Paths', { OriginStepID: waitStep.ID, DestinationStepID: replyStep.ID, Priority: 0 });
    track('MJ: AI Agent Step Paths', path.ID);

    const list = await newEntity(provider, user, 'MJ: Lists', { Name: `Slice6 Audience ${tag}`, EntityID: subjectEntity.ID, UserID: user.ID });
    track('MJ: Lists', list.ID);
    const members = [];
    for (const status of ['Active', 'Active', 'Pending']) {
        const detail = await newEntity(provider, user, 'MJ: List Details', { ListID: list.ID, RecordID: randomUUID(), Status: status });
        track('MJ: List Details', detail.ID);
        members.push(detail);
    }
    return { subjectEntityID: subjectEntity.ID, agent, waitStep, replyStep, list, members };
}

const JOURNEY_CONFIG = {
    ReenrollmentPolicy: 'Once',
    GoalExitRules: [{ EventType: 'Form Submit', ExitReason: GOAL_EXIT_REASON }],
};

/** Step 1 — chunked dispatch, worker processing, and Once dedup. */
async function checkChunkedEnrollment(ctx) {
    const { provider, user, world, publisher } = ctx;
    const subjects = Array.from({ length: DIRECT_SUBJECT_COUNT }, () => ({ RecordID: randomUUID() }));
    const request = {
        AgentID: world.agent.ID, SubjectEntityID: world.subjectEntityID, Subjects: subjects, ChunkSize: DIRECT_CHUNK_SIZE,
        Configuration: JOURNEY_CONFIG, ContextUser: user, Provider: provider,
    };
    const queued = await WorkflowEnrollmentService.Instance.EnrollAudience(request);
    assert.equal(queued.Success, true, queued.ErrorMessage);
    assert.equal(queued.QueuedCount, DIRECT_SUBJECT_COUNT);
    assert.equal(queued.ChunkCount, Math.ceil(DIRECT_SUBJECT_COUNT / DIRECT_CHUNK_SIZE));
    assert.ok(publisher.Requests.every((r) => r.Topic === WORKFLOW_ENROLL_TOPIC && r.CorrelationId === queued.BatchID));
    assert.ok(publisher.Requests.every((r) => r.Payload.RequesterScope === null), 'a request with no API-key scope carries RequesterScope: null');
    const first = await publisher.Drain(provider, user);
    assert.equal(sum(first, (r) => r.EnrolledIDs.length), DIRECT_SUBJECT_COUNT, JSON.stringify(first.flatMap((r) => r.Failed)));
    assert.equal(sum(first, (r) => r.StartedGraphCount), DIRECT_SUBJECT_COUNT);

    await WorkflowEnrollmentService.Instance.EnrollAudience(request);
    const again = await publisher.Drain(provider, user);
    assert.equal(sum(again, (r) => r.EnrolledIDs.length), 0);
    assert.equal(sum(again, (r) => r.Skipped.filter((s) => s.Reason === 'DuplicateKey').length), DIRECT_SUBJECT_COUNT);

    // A blank subject key is refused at the request, never silently dropped and reported as success.
    const blank = await WorkflowEnrollmentService.Instance.EnrollAudience({ ...request, Subjects: [{ RecordID: '   ' }] });
    assert.equal(blank.Success, false, 'EnrollAudience must refuse a blank subject RecordID');
    assert.equal(publisher.Requests.length, 0, 'a refused request must publish nothing');

    const rows = await loadRows(provider, user, ENROLLMENTS, `AgentID='${world.agent.ID}'`);
    assert.equal(rows.length, DIRECT_SUBJECT_COUNT);
    assert.ok(rows.every((r) => r.RootTaskID && r.Status === 'Active' && r.ReenrollmentKey === 'default'));
    // Keep the enrollment order stable across dialects (rows come back in storage order).
    const bySubject = new Map(rows.map((r) => [String(r.SubjectRecordID).toLowerCase(), r]));
    return subjects.map((s) => bySubject.get(s.RecordID.toLowerCase()));
}

/**
 * Step 2 — a LEGACY row whose UUID subject key was stored in mixed case still blocks a `Once`
 * re-enrollment of the canonical lower-case spelling. On PostgreSQL text compares exactly, so only the
 * production `LOWER(SubjectRecordID)` lookup can find the row; an exact-match lookup would miss it
 * and the unique constraint (also exact there) would let a second journey start.
 */
async function checkLegacyMixedCaseSubject(ctx) {
    const { provider, user, world, publisher, track, platform } = ctx;
    const tail = randomUUID().replace(/-/g, '').slice(0, UUID_FINAL_GROUP_LENGTH).toUpperCase();
    const legacyID = `${LEGACY_SUBJECT_PREFIX}${tail}`;
    const canonical = legacyID.toLowerCase();
    const legacy = await newEntity(provider, user, ENROLLMENTS, {
        AgentID: world.agent.ID, SubjectEntityID: world.subjectEntityID, SubjectRecordID: legacyID, EnrollmentSource: 'Manual',
        Status: 'Completed', ReenrollmentKey: 'default', RootTaskID: null, EnrolledAt: new Date(), CompletedAt: new Date(),
    });
    track(ENROLLMENTS, legacy.ID);
    const stored = await loadEnrollment(ctx, legacy.ID);
    assert.equal(stored.SubjectRecordID, legacyID, 'the legacy subject key must be stored verbatim (mixed case) for this step to prove anything');

    const exact = await loadRows(provider, user, ENROLLMENTS, `AgentID='${world.agent.ID}' AND SubjectRecordID='${canonical}'`, { Fields: ['ID'] });
    if (platform === 'postgresql') {
        assert.equal(exact.length, 0, 'PostgreSQL compares text exactly: the canonical spelling must NOT match the legacy row without LOWER()');
    }

    const queued = await WorkflowEnrollmentService.Instance.EnrollAudience({
        AgentID: world.agent.ID, SubjectEntityID: world.subjectEntityID, Subjects: [{ RecordID: canonical }],
        Configuration: JOURNEY_CONFIG, ContextUser: user, Provider: provider,
    });
    assert.equal(queued.Success, true, queued.ErrorMessage);
    const drained = await publisher.Drain(provider, user);
    assert.equal(sum(drained, (r) => r.EnrolledIDs.length), 0, 'a Once re-enrollment of a legacy mixed-case subject must not start a second journey');
    assert.deepEqual(drained.flatMap((r) => r.Failed), []);
    assert.deepEqual(drained.flatMap((r) => r.Skipped.map((s) => s.Reason)), ['DuplicateKey']);

    const all = await loadRows(provider, user, ENROLLMENTS, `AgentID='${world.agent.ID}' AND LOWER(SubjectRecordID)='${canonical}'`, { Fields: ['ID', 'SubjectRecordID'] });
    assert.equal(all.length, LEGACY_ROW_COUNT, 'exactly one enrollment row may exist for the subject (no case-variant duplicate)');
    assert.ok(eqId(all[0].ID, legacy.ID));
}

/** Step 3 — list-membership deltas enroll once each, Active members only. */
async function checkListDelta(ctx) {
    const { provider, user, world, publisher, track } = ctx;
    const watcher = new ListDeltaEnrollmentWatcher();
    // SettleLagMs 0: nothing else writes this freshly seeded list, so the late-commit horizon is moot here.
    const watch = (watermark) => watcher.RunOnce({
        ListID: world.list.ID, AgentID: world.agent.ID, Watermark: watermark, PageSize: 2, SettleLagMs: 0,
        Configuration: JOURNEY_CONFIG, Provider: provider, ContextUser: user,
    });
    const first = await watch(null);
    assert.equal(first.Success, true, first.ErrorMessage);
    assert.equal(first.DeltaCount, 3);
    assert.equal(first.QueuedCount, 2);
    assert.equal(sum(await publisher.Drain(provider, user), (r) => r.EnrolledIDs.length), 2);

    const idle = await watch(first.Watermark);
    assert.equal(idle.DeltaCount, 0);
    assert.equal(idle.QueuedCount, 0);
    // The late-commit sweep (production default) re-reads the window just below the cursor and
    // re-publishes its members; against a real database the worker must absorb every one of them.
    assert.equal(idle.LateCommitRescanCount, first.DeltaCount, 'the late-commit sweep must re-read the recently processed memberships');
    const idleDrain = await publisher.Drain(provider, user);
    assert.equal(sum(idleDrain, (r) => r.EnrolledIDs.length), 0, 'the late-commit sweep must never re-enroll an already-enrolled member');
    assert.deepEqual(idleDrain.flatMap((r) => r.Failed), []);

    const late = await newEntity(provider, user, 'MJ: List Details', { ListID: world.list.ID, RecordID: randomUUID(), Status: 'Active' });
    track('MJ: List Details', late.ID);
    const third = await watch(idle.Watermark);
    assert.equal(third.QueuedCount, 1);
    assert.equal(sum(await publisher.Drain(provider, user), (r) => r.EnrolledIDs.length), 1);

    const fromList = await loadRows(provider, user, ENROLLMENTS, `AgentID='${world.agent.ID}' AND EnrollmentSource='List'`);
    assert.equal(fromList.length, 3);
    assert.ok(fromList.every((r) => eqId(r.SourceListID, world.list.ID)));
    assert.equal(fromList.some((r) => eqId(r.SubjectRecordID, world.members[2].RecordID)), false, 'Pending member must not enroll');

    // A Pending membership approved later is a fresh delta (the cursor follows __mj_UpdatedAt).
    const pending = await provider.GetEntityObject('MJ: List Details', user);
    assert.equal(await pending.Load(world.members[2].ID), true);
    await new Promise((r) => setTimeout(r, 5));
    pending.Status = 'Active';
    await saveOrThrow(pending, 'MJ: List Details (approve)');
    const approved = await watch(third.Watermark);
    assert.equal(approved.Success, true, approved.ErrorMessage);
    assert.equal(approved.QueuedCount, 1, 'an approved (Pending → Active) membership must enroll on the next pass');
    assert.equal(sum(await publisher.Drain(provider, user), (r) => r.EnrolledIDs.length), 1);
}

/** The compiled task of `stepID` in an enrollment's graph (compiled Flow tasks carry `Configuration.stepId`). */
async function compiledTask(ctx, enrollmentRow, stepID) {
    const children = await loadRows(ctx.provider, ctx.user, 'MJ: Tasks', `ParentID='${enrollmentRow.RootTaskID}'`, { Fields: ['ID', 'Name', 'Configuration', 'Status', 'ClaimedBy'] });
    const task = children.find((t) => eqId(JSON.parse(t.Configuration ?? '{}').stepId, stepID));
    assert.ok(task, `Compiled graph ${enrollmentRow.RootTaskID} must contain the task of step ${stepID}`);
    return task;
}

/** A dispatcher agent runner that must never be called: Wait / External steps run nothing. */
const NO_AGENT_RUNNER = {
    async RunAgentForTask() {
        throw new Error('the slice6 check reaches only waiting steps; no agent may run');
    },
};

/**
 * Reaches a waiting task through a REAL `TaskGraphDispatcher` — its own `loadGraphState` and
 * `reachWaitingStep`, the code path a running dispatcher takes for an eligible Wait / External step —
 * with the production `WorkflowEnrollmentTaskGraphObserver` attached as the dispatcher's observer.
 * The dispatcher parks the row (the guarded `spTaskGraphMarkWaiting` write) and itself emits the
 * `TaskWaiting` frame; nothing here constructs one. Proves the DURABLE row is parked and that exactly
 * one `TaskWaiting` frame was announced for it.
 */
async function reachThroughTheDispatcher(ctx, rootTaskID, taskID) {
    const { provider, user } = ctx;
    const task = await provider.GetEntityObject('MJ: Tasks', user);
    assert.equal(await task.Load(taskID), true, `task ${taskID} must load`);
    assert.equal(task.Status, 'Pending', `task ${taskID} must still be Pending before it is reached`);
    assert.equal(task.ClaimedBy ?? null, null, `task ${taskID} is already claimed — is a live dispatcher running against this database?`);

    const frames = [];
    const enrollmentObserver = new WorkflowEnrollmentTaskGraphObserver({ CreateProvider: async () => provider }, user);
    const observer = {
        OnFrame(frame) {
            frames.push(frame);
            enrollmentObserver.OnFrame(frame);
        },
    };
    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => provider },
        NO_AGENT_RUNNER,
        user,
        { InstanceID: `slice6-check-${randomUUID()}`, ClaimTTLSeconds: PARK_ONLY_CLAIM_TTL_SECONDS },
        undefined,
        observer,
    );
    // The dispatcher's own graph read (TS-private, reachable from JS) — the state a poll pass builds.
    const graph = await dispatcher.loadGraphState(provider, rootTaskID);
    const entity = Array.from(graph.entityById.values()).find((e) => eqId(e.ID, taskID));
    assert.ok(entity, `the dispatcher's graph state for ${rootTaskID} must include task ${taskID} — is the root a workflow task?`);
    await dispatcher.reachWaitingStep(entity, graph, provider);
    await enrollmentObserver.Drain();

    const announced = frames.filter((f) => f.Kind === 'TaskWaiting' && eqId(f.TaskID, taskID));
    assert.equal(announced.length, 1, `the dispatcher's reachWaitingStep must durably park task ${taskID} and announce it with exactly one TaskWaiting frame (got ${announced.length})`);
    assert.ok(eqId(announced[0].ParentTaskID, rootTaskID), 'the TaskWaiting frame must name the graph root');

    const [durable] = await loadRows(provider, user, 'MJ: Tasks', `ID='${taskID}'`, { Fields: ['ID', 'Status', 'ClaimedBy', 'DueAt'] });
    assert.equal(durable.Status, 'Pending', 'a parked task stays Pending');
    assert.equal(durable.ClaimedBy, WAITING_STEP_MARKER, 'a parked task carries the waiting-step marker durably');
    return { durable, frame: announced[0] };
}

/** Feeds frames through the dispatcher's enrollment observer and waits until they are applied. */
async function deliverFrames(ctx, frames) {
    const observer = new WorkflowEnrollmentTaskGraphObserver({ CreateProvider: async () => ctx.provider }, ctx.user);
    for (const frame of frames) observer.OnFrame(frame);
    await observer.Drain();
}

/**
 * Step 4 — progress sync on REAL parking evidence. An unparked task's `TaskWaiting` frame must not
 * move the enrollment (validation against the durable rows is real); once the dispatcher's own park
 * write has landed, the same frame parks the enrollment on the compiled step. A second enrollment is
 * parked on the External step, giving the funnel two distinct step names.
 */
async function checkStepSync(ctx, waitingRow, replyRow) {
    const { provider, user, world } = ctx;
    const waitTask = await compiledTask(ctx, waitingRow, world.waitStep.ID);
    assert.equal(waitTask.ClaimedBy ?? null, null, 'the Wait task must start unparked — is a live dispatcher running against this database?');

    // 1. A TaskWaiting frame for a task that is NOT durably parked changes nothing.
    await deliverFrames(ctx, [{ Kind: 'TaskWaiting', ParentTaskID: waitingRow.RootTaskID, OwnerUserID: user.ID, TaskID: waitTask.ID, TaskName: waitTask.Name, Status: 'Pending' }]);
    const unparked = await loadEnrollment(ctx, waitingRow.ID);
    assert.equal(unparked.Status, 'Active', 'a TaskWaiting frame for an unparked task must NOT move the enrollment to Waiting');
    assert.equal(eqId(unparked.CurrentTaskID, waitTask.ID), false, 'an unparked task must not become the enrollment\'s current task');

    // 2. A real dispatcher reaches each step: it parks the row and announces the park itself, and its
    //    observer moves the enrollment to Waiting on the compiled step.
    const parkedWait = await reachThroughTheDispatcher(ctx, waitingRow.RootTaskID, waitTask.ID);
    assert.ok(timeMs(parkedWait.durable.DueAt) > Date.now(), 'a one-day Wait must be due in the future');
    const replyTask = await compiledTask(ctx, replyRow, world.replyStep.ID);
    await reachThroughTheDispatcher(ctx, replyRow.RootTaskID, replyTask.ID);

    // 3. The durable backstop agrees and changes nothing further.
    await WorkflowEnrollmentService.Instance.ReconcileLiveEnrollments(provider, user, world.agent.ID);
    const after = await loadEnrollment(ctx, waitingRow.ID);
    assert.equal(after.Status, 'Waiting');
    assert.ok(eqId(after.CurrentStepID, world.waitStep.ID));
    assert.equal(after.CurrentStepName, WAIT_STEP_NAME);
    assert.ok(eqId(after.CurrentTaskID, waitTask.ID));
    const reply = await loadEnrollment(ctx, replyRow.ID);
    assert.equal(reply.Status, 'Waiting');
    assert.ok(eqId(reply.CurrentStepID, world.replyStep.ID));
    assert.equal(reply.CurrentStepName, REPLY_STEP_NAME);
}

/** Tasks of a graph that are still pending or running. */
async function liveTasks(ctx, rootTaskID) {
    return loadRows(ctx.provider, ctx.user, 'MJ: Tasks', `ParentID='${rootTaskID}' AND Status IN ('Pending','In Progress')`, { Fields: ['ID'] });
}

/**
 * Step 5 — a Form Submit engagement event, picked up by the production post-save listener, exits the
 * enrollment and cancels its pending waits.
 */
async function checkGoalExit(ctx, enrollmentRow) {
    const { provider, user, world, track } = ctx;
    const results = [];
    const service = WorkflowEnrollmentService.Instance;
    await withIntercept(service, 'HandleEngagementEvent', (hook) => async (...args) => {
        const r = await hook.apply(service, args);
        results.push(r);
        return r;
    }, async () => {
        const listener = new WorkflowEnrollmentGoalExitListener({ CreateProvider: async () => provider }, user);
        listener.Start();
        try {
            const eventEntityInfo = provider.EntityByName?.('MJ: Engagement Events');
            if (eventEntityInfo?.AllowCreateAPI === false) {
                const eventId = randomUUID();
                const ingestRes = await EngagementEventService.Instance.ProcessIngestBatch(
                    [{
                        EventID: eventId,
                        EventType: 'Form Submit',
                        Channel: 'Web',
                        VisitorID: null,
                        VisitorKeyHash: null,
                        PrincipalEntityID: world.subjectEntityID,
                        PrincipalRecordID: enrollmentRow.SubjectRecordID,
                        SourceEntityID: null,
                        SourceRecordID: null,
                        SplitTestID: null,
                        SplitTestVariantID: null,
                        CampaignCode: null,
                        UTMSource: null,
                        UTMMedium: null,
                        UTMCampaign: null,
                        UTMTerm: null,
                        UTMContent: null,
                        ClickID: null,
                        ReferrerHost: null,
                        PageURL: null,
                        SessionID: null,
                        IsMachineEvent: false,
                        Properties: null,
                        OccurredAt: new Date().toISOString(),
                        JurisdictionCode: null,
                        GlobalPrivacyControl: false,
                    }],
                    user,
                    provider,
                );
                assert.equal(ingestRes.PersistedCount, 1, `EngagementEventService.ProcessIngestBatch failed: ${JSON.stringify(ingestRes)}`);
                track('MJ: Engagement Events', eventId);
            } else {
                const event = await newEntity(provider, user, 'MJ: Engagement Events', {
                    EventType: 'Form Submit', Channel: 'Web', PrincipalEntityID: world.subjectEntityID, PrincipalRecordID: enrollmentRow.SubjectRecordID,
                    IsMachineEvent: false,
                });
                track('MJ: Engagement Events', event.ID);
            }
            const deadline = Date.now() + LISTENER_TIMEOUT_MS;
            while (results.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
            await listener.Drain();
        } finally {
            await listener.Stop();
        }
    });
    assert.equal(results.length, 1, 'the post-save goal-exit listener must evaluate the created engagement event exactly once');
    const [result] = results;
    assert.deepEqual(result.Failures, []);
    assert.equal(result.ExitedEnrollmentIDs.length, 1);
    assert.ok(eqId(result.ExitedEnrollmentIDs[0], enrollmentRow.ID));
    assert.ok(eqId(result.CancelledRootTaskIDs[0], enrollmentRow.RootTaskID));

    const after = await loadEnrollment(ctx, enrollmentRow.ID);
    assert.equal(after.Status, 'Exited Goal');
    assert.equal(after.ExitReason, GOAL_EXIT_REASON);
    assert.ok(after.CompletedAt);
    assert.equal((await liveTasks(ctx, enrollmentRow.RootTaskID)).length, 0, 'Goal exit must cancel every pending/waiting task in the journey graph');
}

/**
 * Step 6 — goal-exit cancel recovery. The graph cancel is refused once: the enrollment still exits,
 * durably carrying the pending-cancel marker, and its graph keeps its pending tasks. Then, with NO
 * new engagement event and NO graph frame, `ReconcileLiveEnrollments` retries the cancel through the
 * real canceller, confirms it, and clears the marker.
 */
async function checkGoalExitCancelRecovery(ctx, enrollmentRow) {
    const { provider, user, world } = ctx;
    const service = WorkflowEnrollmentService.Instance;
    const realCanceller = service.GraphCanceller;
    let refuse = true;
    service.RegisterGraphCanceller({
        async CancelEnrollmentGraph(rootTaskID, p, u) {
            return refuse ? { Success: false, ErrorMessage: 'injected cancel outage' } : realCanceller.CancelEnrollmentGraph(rootTaskID, p, u);
        },
    });
    try {
        const result = await service.HandleEngagementEvent({
            ID: randomUUID(), EventType: 'Form Submit', PrincipalEntityID: world.subjectEntityID, PrincipalRecordID: enrollmentRow.SubjectRecordID,
            SourceEntityID: null, SourceRecordID: null, VisitorID: null, IsMachineEvent: false,
        }, provider, user);
        assert.deepEqual(result.ExitedEnrollmentIDs.map((id) => id.toLowerCase()), [String(enrollmentRow.ID).toLowerCase()]);
        assert.deepEqual(result.CancelledRootTaskIDs, [], 'a refused cancel must not be reported as cancelled');
        assert.deepEqual(result.PendingCancelEnrollmentIDs.map((id) => id.toLowerCase()), [String(enrollmentRow.ID).toLowerCase()]);
        assert.match(result.Failures[0]?.ErrorMessage ?? '', /injected cancel outage/);

        const marked = await loadEnrollment(ctx, enrollmentRow.ID);
        assert.equal(marked.Status, 'Exited Goal');
        assert.equal(marked.ExitReason, `${GOAL_EXIT_REASON}${GOAL_EXIT_CANCEL_PENDING_MARKER}`, 'a refused cancel must leave the durable pending-cancel marker');
        assert.ok((await liveTasks(ctx, enrollmentRow.RootTaskID)).length > 0, 'the refused cancel must have left the journey graph running');

        refuse = false;
        const confirmed = await service.ReconcileLiveEnrollments(provider, user, world.agent.ID);
        assert.ok(confirmed >= 1, `the reconcile sweep must confirm the outstanding cancel (reported ${confirmed})`);
        const cleared = await loadEnrollment(ctx, enrollmentRow.ID);
        assert.equal(cleared.Status, 'Exited Goal');
        assert.equal(cleared.ExitReason, GOAL_EXIT_REASON, 'a confirmed cancel must clear the pending-cancel marker');
        assert.equal((await liveTasks(ctx, enrollmentRow.RootTaskID)).length, 0, 'the recovered cancel must stop every pending task');
    } finally {
        service.RegisterGraphCanceller(ctx.registeredCanceller);
    }
}

/**
 * Runs the funnel as `user`, capturing what answered it: the SQL statements on a
 * `DatabaseProviderBase`, the enrollment view projections otherwise.
 */
async function runFunnel(ctx, user) {
    const { provider, world, isSQL } = ctx;
    const statements = [];
    const views = [];
    const run = () => WorkflowEnrollmentService.Instance.GetStepFunnelCounts(world.agent.ID, provider, user);
    const funnel = isSQL
        ? await withIntercept(provider, 'ExecuteSQL', (execute) => async (sql, ...rest) => {
            statements.push(sql);
            return execute.call(provider, sql, ...rest);
        }, run)
        : await withIntercept(provider, 'RunView', (runView) => async (params, ...rest) => {
            if (params?.EntityName === ENROLLMENTS) views.push(params);
            return runView.call(provider, params, ...rest);
        }, run);
    if (isSQL) {
        assert.equal(funnel.Strategy, 'GroupBy', 'a DatabaseProviderBase must answer the funnel with the aggregate, never the view fallback');
        const grouped = statements.filter((sql) => /GROUP BY/i.test(sql));
        assert.equal(grouped.length, 1, `expected exactly one GROUP BY statement, saw: ${statements.join(' | ')}`);
        assert.match(grouped[0], /COUNT\(\*\)/i);
        return { funnel, statement: grouped[0], views };
    }
    assert.equal(funnel.Strategy, 'ViewFallback');
    return { funnel, statement: null, views };
}

/**
 * The aggregate statement the funnel runs for `user`: the one actually executed on a SQL provider;
 * otherwise the production builder's rendering for the same entity, user and field access.
 */
function groupByStatement(ctx, entity, user, captured) {
    return captured ?? BuildFunnelGroupBySQL(ctx.provider, entity, user, ResolveFunnelFieldAccess(entity, user));
}

/**
 * A row filter that PARTIALLY restricts this agent's enrollments for an API-key-scoped clone of the
 * check user, or the reason none exists. Candidates are the `MJ: Row Level Security Filters` loaded
 * in metadata; one qualifies when its effective clause renders (no unresolved token collapsing it to
 * `1=0`) and a read under it succeeds and returns some, but not all, of the agent's rows.
 */
async function findPartialRowFilter(ctx, entity, unrestrictedTotal) {
    const { provider, user, world } = ctx;
    const filters = provider.RowLevelSecurityFilters ?? [];
    if (filters.length === 0) return { Skip: 'no MJ: Row Level Security Filters rows are loaded in metadata' };
    for (const filter of filters) {
        const scoped = ApplyRequesterScope(user, {
            APIKeyRowFilters: [{ EntityID: entity.ID, PermissionType: 'Read', FilterID: filter.ID }],
            APIKeyActingContext: null,
        }, provider);
        let clause;
        try {
            clause = entity.GetEffectiveRowFilterWhereClause(scoped, EntityPermissionType.Read, '', undefined, provider.PlatformKey);
        } catch {
            continue;
        }
        if (!clause || clause.includes('1=0')) continue;
        const probe = await RunView.FromMetadataProvider(provider).RunView(
            { EntityName: ENROLLMENTS, ExtraFilter: `AgentID='${world.agent.ID}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true },
            scoped,
        ).catch(() => null);
        const matched = probe?.Success ? (probe.Results ?? []).length : -1;
        if (matched > 0 && matched < unrestrictedTotal) return { User: scoped, Clause: clause, Matched: matched, FilterName: filter.Name };
    }
    return { Skip: `none of the ${filters.length} loaded row-level security filter(s) renders a clause that partially restricts ${ENROLLMENTS} for this agent` };
}

/**
 * Step 7 — funnel counts match the rows written above, governed like any read:
 *   - the owner sees everything, and on a SQL provider the answer MUST come from one GROUP BY
 *   - a role-less reader is refused outright
 *   - (a) a reader with an effective ROW filter sees only the matching rows, and the aggregate
 *     carries that filter
 *   - (b) a reader denied `CurrentStepID` but allowed `CurrentStepName` gets per-NAME buckets: step
 *     A and step B stay separate, no bucket exposes a step ID, and nothing groups on `CurrentStepID`
 */
async function checkFunnel(ctx, expected) {
    const { provider, user, world, isSQL, skipped } = ctx;
    const entity = provider.EntityByName(ENROLLMENTS);
    assert.ok(entity, `${ENROLLMENTS} entity metadata must be loaded`);

    const { funnel } = await runFunnel(ctx, user);
    assert.equal(funnel.Totals.TotalCount, expected.Total);
    assert.equal(funnel.Totals.ExitedGoalCount, expected.ExitedGoal);
    assert.equal(funnel.Totals.CompletedCount, expected.Completed);
    assert.equal(funnel.Totals.WaitingCount, expected.Waiting);
    assert.equal(funnel.Totals.ActiveCount, expected.Total - expected.ExitedGoal - expected.Completed - expected.Waiting);
    assert.equal(funnel.Steps.find((s) => eqId(s.CurrentStepID, world.waitStep.ID))?.ExitedGoalCount, 1);
    assert.equal(funnel.Steps.find((s) => eqId(s.CurrentStepID, world.replyStep.ID))?.WaitingCount, 1);

    const restricted = new UserInfo(null, { ID: randomUUID(), Name: 'Slice6 Restricted', Email: 'slice6-restricted@example.org', Type: 'User', IsActive: true, UserRoles: [] });
    await assert.rejects(WorkflowEnrollmentService.Instance.GetStepFunnelCounts(world.agent.ID, provider, restricted), /cannot read/);

    // (a) Effective row filter.
    const rowFilter = await findPartialRowFilter(ctx, entity, expected.Total);
    if ('Skip' in rowFilter) {
        skipped.push({ Assertion: 'funnel-row-filter-governance', Reason: rowFilter.Skip });
        console.warn(`[workflow-enrollment-slice6] SKIPPED funnel row-filter governance: ${rowFilter.Skip}`);
    } else {
        const filtered = await runFunnel(ctx, rowFilter.User);
        const sql = groupByStatement(ctx, entity, rowFilter.User, filtered.statement);
        assert.ok(sql.includes(rowFilter.Clause), `the funnel aggregate must carry the effective row filter "${rowFilter.Clause}": ${sql}`);
        assert.equal(filtered.funnel.Totals.TotalCount, rowFilter.Matched, `row filter "${rowFilter.FilterName}" must limit the funnel to the ${rowFilter.Matched} matching row(s)`);
        assert.ok(filtered.funnel.Totals.TotalCount < funnel.Totals.TotalCount, 'a row-filtered reader must see fewer enrollments than an unrestricted one');
    }

    // (b) Field-level security: CurrentStepID hidden, CurrentStepName readable.
    const flsUser = cloneUser(user, provider);
    const fls = await withIntercept(entity, 'GetEffectiveDeniedReadFields', (denied) => function (u) {
        const set = new Set(denied.call(this, u));
        if (u === flsUser) set.add('currentstepid');
        return set;
    }, async () => {
        const run = await runFunnel(ctx, flsUser);
        return { ...run, sql: groupByStatement(ctx, entity, flsUser, run.statement) };
    });
    assert.equal(fls.funnel.Totals.TotalCount, expected.Total, 'hiding a column must not hide rows');
    assert.ok(fls.funnel.Steps.every((s) => s.CurrentStepID === null), 'no bucket may expose a step ID the reader cannot read');
    const stepA = fls.funnel.Steps.find((s) => s.CurrentStepName === WAIT_STEP_NAME);
    const stepB = fls.funnel.Steps.find((s) => s.CurrentStepName === REPLY_STEP_NAME);
    assert.ok(stepA && stepB && stepA !== stepB, 'with the step ID hidden, steps A and B must stay in separate (name-keyed) buckets');
    assert.equal(stepA.ExitedGoalCount, 1);
    assert.equal(stepA.TotalCount, 1);
    assert.equal(stepB.WaitingCount, 1);
    assert.equal(stepB.TotalCount, 1);
    assert.doesNotMatch(fls.sql, /CurrentStepID/i, `the aggregate must not reference a column the reader cannot read: ${fls.sql}`);
    assert.match(fls.sql, /CurrentStepName/i);
    if (!isSQL) {
        assert.ok(fls.views.length > 0 && fls.views.every((v) => !v.Fields.includes('CurrentStepID')), 'the view fallback must not project CurrentStepID');
    }
    return funnel.Strategy;
}

/**
 * Step 8 — the PRODUCTION publisher. `RegisterTaskGraphWorkQueueBridge` (what every MJServer node
 * calls) registers the real `WorkQueueTaskGraphPublisherAdapter`; `EnrollAudience` publishes through
 * it; the adapter's ENGINE-level envelopes are captured at `WorkQueueEngine.PublishAs` and each is
 * delivered, exactly as the engine would hand it over, to the production handler. A broken adapter
 * (a throw, a lost `DeduplicationKey`, a wrong `handlerKey`, a payload the strict parser refuses)
 * fails here.
 */
async function checkProductionPublisher(ctx) {
    const { provider, user, world, publisher } = ctx;
    const engine = WorkQueueEngine.Instance;
    const engineCalls = [];
    try {
        RegisterTaskGraphWorkQueueBridge();
        assert.ok(TaskGraphQueueRegistry.Instance.Publisher instanceof WorkQueueTaskGraphPublisherAdapter, 'the bridge must register the production WorkQueue publisher adapter');
        await withIntercept(engine, 'PublishAs', () => async (topic, requests, options) => {
            engineCalls.push({ topic, requests, options });
            return requests.map(() => ({ MessageID: randomUUID(), Status: 'Accepted' }));
        }, async () => {
            const subjects = Array.from({ length: PRODUCTION_PUBLISH_SUBJECT_COUNT }, () => ({ RecordID: randomUUID() }));
            const queued = await WorkflowEnrollmentService.Instance.EnrollAudience({
                AgentID: world.agent.ID, SubjectEntityID: world.subjectEntityID, Subjects: subjects, ChunkSize: 1,
                Configuration: JOURNEY_CONFIG, ContextUser: user, Provider: provider,
            });
            assert.equal(queued.Success, true, `EnrollAudience through the production adapter: ${queued.ErrorMessage}`);
            assert.equal(queued.QueuedCount, PRODUCTION_PUBLISH_SUBJECT_COUNT);
            const envelopes = engineCalls.flatMap((call) => call.requests.map((request) => ({ topic: call.topic, request, options: call.options })));
            assert.equal(envelopes.length, PRODUCTION_PUBLISH_SUBJECT_COUNT, 'one engine envelope per chunk');

            let enrolled = 0;
            for (const { topic, request, options } of envelopes) {
                assert.equal(topic, WORKFLOW_ENROLL_TOPIC, 'the adapter must publish on the workflow.enroll topic');
                assert.ok(request.DeduplicationKey, 'the adapter must set the engine\'s REAL DeduplicationKey field');
                assert.ok(eqId(request.CorrelationID, queued.BatchID), 'the adapter must carry the batch as the correlation ID');
                assert.equal(request.Attributes?.handlerKey, WORKFLOW_ENROLL_TOPIC, 'the adapter must route to the workflow.enroll handler');
                assert.equal(options?.ContextUser, user, 'the adapter must publish as the requesting user');
                const wire = JSON.parse(JSON.stringify(request.Payload));
                const handler = new WorkflowEnrollmentWorkHandler();
                handler.BindExecutionContext({ ContextUser: user, Provider: provider });
                let chunkResult = null;
                const service = WorkflowEnrollmentService.Instance;
                await withIntercept(service, 'ProcessEnrollmentChunk', (process) => async (...args) => (chunkResult = await process.apply(service, args)), async () => {
                    const outcome = await handler.Handle(
                        { MessageID: randomUUID(), Topic: topic, Attributes: request.Attributes, Payload: wire, PublishedAt: wire.PublishedAt },
                        { Attempt: 1, MaxAttempts: 3, SubscriptionName: 'check', DeliveryID: randomUUID(), IsReplay: false, Signal: new AbortController().signal, Heartbeat: async () => true, Log: { Info() {}, Warn() {}, Error() {} } },
                    );
                    assert.equal(outcome.Kind, 'Complete', `workflow.enroll handler outcome for a production envelope: ${JSON.stringify(outcome)}`);
                });
                assert.ok(chunkResult, 'the handler must have processed the production envelope');
                enrolled += chunkResult.EnrolledIDs.length;
            }
            assert.equal(enrolled, PRODUCTION_PUBLISH_SUBJECT_COUNT, 'every subject published through the production adapter must enroll');
        });
    } finally {
        TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
    }
}

/** Cancels any live graphs and deletes every tracked row (children first). */
async function cleanup(provider, user, created) {
    const enrollments = created.find((c) => c.entityName === 'MJ: AI Agents')
        ? await loadRows(provider, user, ENROLLMENTS, `AgentID='${created.find((c) => c.entityName === 'MJ: AI Agents').id}'`)
        : [];
    const canceller = WorkflowEnrollmentService.Instance.GraphCanceller;
    const doomed = [];
    for (const row of enrollments) {
        if (row.RootTaskID) {
            await canceller.CancelEnrollmentGraph(row.RootTaskID, provider, user).catch(() => undefined);
        }
        doomed.push({ entityName: ENROLLMENTS, id: row.ID });
    }
    for (const row of enrollments.filter((r) => r.RootTaskID)) {
        const children = await loadRows(provider, user, 'MJ: Tasks', `ParentID='${row.RootTaskID}'`, { Fields: ['ID'] });
        for (const child of children) {
            const deps = await loadRows(provider, user, 'MJ: Task Dependencies', `TaskID='${child.ID}' OR DependsOnTaskID='${child.ID}'`, { Fields: ['ID'] });
            doomed.push(...deps.map((d) => ({ entityName: 'MJ: Task Dependencies', id: d.ID, late: true })));
        }
        doomed.push(...children.map((c) => ({ entityName: 'MJ: Tasks', id: c.ID, late: true, tasks: true })));
        doomed.push({ entityName: 'MJ: Tasks', id: row.RootTaskID, late: true, tasks: true, root: true });
    }
    const order = [
        ...doomed.filter((d) => !d.late),
        ...doomed.filter((d) => d.entityName === 'MJ: Task Dependencies'),
        ...doomed.filter((d) => d.tasks && !d.root),
        ...doomed.filter((d) => d.root),
        ...created.slice().reverse(),
    ];
    for (const rec of order) {
        try {
            const ent = await provider.GetEntityObject(rec.entityName, user);
            if (await ent.Load(rec.id)) await ent.Delete();
        } catch {
            // best-effort test cleanup
        }
    }
}

/**
 * Runs the Slice 6 check. `providerOverride` + `hooks` let the unit harness drive the same check
 * against an in-memory world (with a test graph starter/canceller); the real run uses neither.
 */
export async function runWorkflowEnrollmentSlice6DbCheck(providerOverride = null, hooks = {}) {
    const conn = providerOverride
        ? { platform: providerOverride.PlatformKey ?? 'custom', provider: providerOverride, close: async () => {} }
        : await createRealPlatformProvider();
    const { provider, platform } = conn;
    const assertions = [];
    const skipped = [];
    const created = [];
    const track = (entityName, id) => id && created.push({ entityName, id });
    const publisher = new CapturingEnrollmentPublisher();
    let user = null;
    try {
        SetProvider(provider);
        if (!providerOverride) await UserCache.Instance.Refresh(provider);
        user = hooks.User
            ?? UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner')
            ?? UserCache.Instance?.Users?.find((u) => u.IsActive)
            ?? provider.CurrentUser;
        assert.ok(user, 'An active Owner/System user must exist for the DB integration check');

        TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
        WorkflowEnrollmentService.Instance.ResetState();
        if (hooks.GraphStarter) WorkflowEnrollmentService.Instance.RegisterGraphStarter(hooks.GraphStarter);
        if (hooks.GraphCanceller) WorkflowEnrollmentService.Instance.RegisterGraphCanceller(hooks.GraphCanceller);
        // A harness-supplied user is not in the server UserCache: resolve the requester explicitly.
        if (hooks.User) {
            WorkflowEnrollmentService.Instance.RegisterUserResolver({
                ResolveUser: async (id) => (eqId(id, hooks.User.ID) ? hooks.User : null),
            });
        }

        const tag = randomUUID().slice(0, 8);
        const world = await seedWorld(provider, user, tag, track);
        const ctx = {
            provider, user, world, publisher, track, platform, skipped,
            isSQL: provider instanceof DatabaseProviderBase,
            registeredCanceller: hooks.GraphCanceller ?? null,
        };

        const direct = await checkChunkedEnrollment(ctx);
        assertions.push('chunked-workflow-enroll-dispatch-and-once-dedup');
        await checkLegacyMixedCaseSubject(ctx);
        assertions.push('legacy-mixed-case-subject-dedups-once');
        await checkListDelta(ctx);
        assertions.push('list-delta-auto-enroll-without-duplicates');
        await checkStepSync(ctx, direct[0], direct[1]);
        assertions.push('live-step-sync-dispatcher-parks-and-emits-task-waiting');
        await checkGoalExit(ctx, direct[0]);
        assertions.push('goal-exit-sets-exited-goal-and-cancels-waits');
        await checkGoalExitCancelRecovery(ctx, direct[3]);
        assertions.push('goal-exit-cancel-recovered-by-reconcile');
        const strategy = await checkFunnel(ctx, {
            Total: DIRECT_SUBJECT_COUNT + LIST_ENROLLED_COUNT + LEGACY_ROW_COUNT,
            ExitedGoal: GOAL_EXITED_COUNT,
            Completed: LEGACY_ROW_COUNT,
            Waiting: WAITING_COUNT,
        });
        assertions.push(`funnel-counts-${strategy === 'GroupBy' ? 'group-by' : 'view-fallback'}`);
        if (!skipped.some((s) => s.Assertion === 'funnel-row-filter-governance')) assertions.push('funnel-row-filter-governance');
        assertions.push('funnel-field-security-step-name-buckets');
        await checkProductionPublisher(ctx);
        assertions.push('production-publisher-adapter-envelopes-enroll');

        return { check: 'workflow-enrollment-slice6', platform, passed: true, assertionsPassed: assertions.length, assertions, skipped, funnelStrategy: strategy };
    } finally {
        if (user) await cleanup(provider, user, created).catch(() => undefined);
        TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
        WorkflowEnrollmentService.Instance.ResetState();
        await conn.close();
    }
}

async function createRealPlatformProvider() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? process.env.PG_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? process.env.PG_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';
    const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';

    if (platform === 'postgresql') {
        const cfg = new PostgreSQLProviderConfigData({ Host: host, Port: port, Database: database, User: user, Password: password }, coreSchema, 30, undefined, undefined, false);
        const provider = new PostgreSQLDataProvider();
        assert.equal(await provider.Config(cfg), true, 'PostgreSQLDataProvider.Config must succeed');
        return {
            platform,
            provider,
            async close() {
                if (typeof provider.Dispose === 'function') await provider.Dispose();
                else if (provider.Pool && typeof provider.Pool.end === 'function') await provider.Pool.end();
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
        server: host, port, database, user, password, options: { encrypt: false, trustServerCertificate: true },
    }).connect();
    const provider = new SQLServerDataProvider();
    await provider.Config(new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false));
    return { platform: 'sqlserver', provider, async close() { await pool.close(); } };
}
