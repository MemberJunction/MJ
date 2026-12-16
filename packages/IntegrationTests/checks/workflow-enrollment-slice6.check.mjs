/**
 * Slice 6 — Workflows enrollment: dual-DBMS (SQL Server / PostgreSQL) integration check.
 *
 * Exercises the real `@memberjunction/task-graph` enrollment stack end to end against a provider,
 * through the PRODUCTION seams rather than around them:
 *   1. chunked `workflow.enroll` dispatch, each chunk round-tripped through JSON (the wire) and run by
 *      the real `WorkflowEnrollmentWorkHandler` (strict parser + outcome classification) + `Once` dedup
 *   2. ListDeltaEnrollmentWatcher list-membership deltas (`EnrollmentSource = 'List'`, no duplicates),
 *      including a `Pending → Active` approval picked up by the next pass
 *   3. live step synchronization fed through the dispatcher's `WorkflowEnrollmentTaskGraphObserver`
 *      (TaskWaiting frame → Waiting on the compiled Flow step), plus the durable reconcile backstop
 *   4. EngagementEvent goal exit through the post-save `WorkflowEnrollmentGoalExitListener` →
 *      `'Exited Goal'` + cancellation of the graph's pending waits
 *   5. GetStepFunnelCounts: on a `DatabaseProviderBase` it MUST answer with one GROUP BY statement
 *      (a `ViewFallback` there fails the check); a restricted reader is refused
 *
 * The WorkQueue transport is replaced by an in-process capturing publisher (the check drives the
 * worker itself, so it needs neither MJAPI nor a running WorkQueue host). Every seeded row carries a
 * random tag and is removed in `finally`.
 *
 * Usage: `node test-harnesses/integration.mjs --check workflow-enrollment-slice6`
 *        (DB_PLATFORM=postgresql for the PostgreSQL leg)
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { DatabaseProviderBase, SetProvider, RunView, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import {
    ListDeltaEnrollmentWatcher,
    TaskGraphQueueRegistry,
    WORKFLOW_ENROLL_TOPIC,
    WorkflowEnrollmentService,
    WorkflowEnrollmentTaskGraphObserver,
} from '../../TaskGraph/dist/index.js';
import { WorkflowEnrollmentGoalExitListener, WorkflowEnrollmentWorkHandler } from '../../MJServer/dist/services/WorkflowEnrollmentWorkHandler.js';

const require = createRequire(import.meta.url);

/** Subjects enrolled directly in step 1, and the chunk size that splits them into three messages. */
const DIRECT_SUBJECT_COUNT = 5;
const DIRECT_CHUNK_SIZE = 2;

/** How long the check waits for the post-save goal-exit listener to finish evaluating an event. */
const LISTENER_TIMEOUT_MS = 10_000;

/**
 * Captures `workflow.enroll` publishes so the check can run the worker in-process. Every chunk is
 * JSON round-tripped (what the queue stores) and handed to the REAL `WorkflowEnrollmentWorkHandler`,
 * so the strict wire parser and the Complete / Retry / DeadLetter classification are exercised too.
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
            const process = WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk.bind(WorkflowEnrollmentService.Instance);
            let chunkResult = null;
            WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk = async (...args) => (chunkResult = await process(...args));
            try {
                const handler = new WorkflowEnrollmentWorkHandler();
                handler.BindExecutionContext({ ContextUser: user, Provider: provider });
                const wire = JSON.parse(JSON.stringify(req.Payload));
                const outcome = await handler.Handle(
                    { MessageID: req.IdempotencyKey, Topic: req.Topic, Attributes: { handlerKey: req.HandlerKey }, Payload: wire, PublishedAt: wire.PublishedAt },
                    { Attempt: 1, MaxAttempts: 3, SubscriptionName: 'check', DeliveryID: req.IdempotencyKey, IsReplay: false, Signal: new AbortController().signal, Heartbeat: async () => true, Log: { Info() {}, Warn() {}, Error() {} } },
                );
                assert.equal(outcome.Kind, 'Complete', `workflow.enroll handler outcome: ${JSON.stringify(outcome)}`);
            } finally {
                delete WorkflowEnrollmentService.Instance.ProcessEnrollmentChunk;
            }
            assert.ok(chunkResult, 'the handler must have processed the chunk');
            results.push(chunkResult);
        }
        return results;
    }
}

const sum = (results, pick) => results.reduce((n, r) => n + pick(r), 0);
const eqId = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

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
        AgentID: agent.ID, Name: 'Cool Off', StepType: 'Wait', StartingStep: true, Status: 'Active',
        Configuration: JSON.stringify({ durationSeconds: 86400 }),
    });
    track('MJ: AI Agent Steps', waitStep.ID);
    const replyStep = await newEntity(provider, user, 'MJ: AI Agent Steps', {
        AgentID: agent.ID, Name: 'Await Reply', StepType: 'External', StartingStep: false, Status: 'Active',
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
    GoalExitRules: [{ EventType: 'Form Submit', ExitReason: 'Converted on the demo form' }],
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
    const first = await publisher.Drain(provider, user);
    assert.equal(sum(first, (r) => r.EnrolledIDs.length), DIRECT_SUBJECT_COUNT, JSON.stringify(first.flatMap((r) => r.Failed)));
    assert.equal(sum(first, (r) => r.StartedGraphCount), DIRECT_SUBJECT_COUNT);

    await WorkflowEnrollmentService.Instance.EnrollAudience(request);
    const again = await publisher.Drain(provider, user);
    assert.equal(sum(again, (r) => r.EnrolledIDs.length), 0);
    assert.equal(sum(again, (r) => r.Skipped.filter((s) => s.Reason === 'DuplicateKey').length), DIRECT_SUBJECT_COUNT);

    const rows = await loadRows(provider, user, 'MJ: Workflow Enrollments', `AgentID='${world.agent.ID}'`);
    assert.equal(rows.length, DIRECT_SUBJECT_COUNT);
    assert.ok(rows.every((r) => r.RootTaskID && r.Status === 'Active' && r.ReenrollmentKey === 'default'));
    return rows;
}

/** Step 2 — list-membership deltas enroll once each, Active members only. */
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
    assert.equal(publisher.Requests.length, 0);

    const late = await newEntity(provider, user, 'MJ: List Details', { ListID: world.list.ID, RecordID: randomUUID(), Status: 'Active' });
    track('MJ: List Details', late.ID);
    const third = await watch(idle.Watermark);
    assert.equal(third.QueuedCount, 1);
    assert.equal(sum(await publisher.Drain(provider, user), (r) => r.EnrolledIDs.length), 1);

    const fromList = await loadRows(provider, user, 'MJ: Workflow Enrollments', `AgentID='${world.agent.ID}' AND EnrollmentSource='List'`);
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

/** Step 3 — a TaskWaiting frame, fed through the dispatcher's observer, parks the enrollment on the compiled Wait step. */
async function checkStepSync(ctx, enrollmentRow) {
    const { provider, user, world } = ctx;
    const children = await loadRows(provider, user, 'MJ: Tasks', `ParentID='${enrollmentRow.RootTaskID}'`, { Fields: ['ID', 'Name', 'Configuration', 'Status'] });
    const waitTask = children.find((t) => eqId(JSON.parse(t.Configuration ?? '{}').stepId, world.waitStep.ID));
    assert.ok(waitTask, 'Compiled graph must contain the Wait step keyed by its AI Agent Step ID');
    const observer = new WorkflowEnrollmentTaskGraphObserver({ CreateProvider: async () => provider }, user);
    observer.OnFrame({ Kind: 'TaskWaiting', ParentTaskID: enrollmentRow.RootTaskID, TaskID: waitTask.ID, TaskName: waitTask.Name });
    await observer.Drain();
    // The durable backstop agrees and changes nothing further.
    assert.equal(await WorkflowEnrollmentService.Instance.ReconcileLiveEnrollments(provider, user, world.agent.ID) >= 0, true);
    const [after] = await loadRows(provider, user, 'MJ: Workflow Enrollments', `ID='${enrollmentRow.ID}'`);
    assert.equal(after.Status, 'Waiting');
    assert.ok(eqId(after.CurrentStepID, world.waitStep.ID));
    assert.equal(after.CurrentStepName, 'Cool Off');
    assert.ok(eqId(after.CurrentTaskID, waitTask.ID));
}

/**
 * Step 4 — a Form Submit engagement event, picked up by the production post-save listener, exits the
 * enrollment and cancels its pending waits.
 */
async function checkGoalExit(ctx, enrollmentRow) {
    const { provider, user, world, track } = ctx;
    const results = [];
    const hook = WorkflowEnrollmentService.Instance.HandleEngagementEvent.bind(WorkflowEnrollmentService.Instance);
    WorkflowEnrollmentService.Instance.HandleEngagementEvent = async (...args) => {
        const r = await hook(...args);
        results.push(r);
        return r;
    };
    const listener = new WorkflowEnrollmentGoalExitListener({ CreateProvider: async () => provider }, user);
    listener.Start();
    try {
        const event = await newEntity(provider, user, 'MJ: Engagement Events', {
            EventType: 'Form Submit', Channel: 'Web', PrincipalEntityID: world.subjectEntityID, PrincipalRecordID: enrollmentRow.SubjectRecordID,
            IsMachineEvent: false,
        });
        track('MJ: Engagement Events', event.ID);
        const deadline = Date.now() + LISTENER_TIMEOUT_MS;
        while (results.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
        await listener.Drain();
    } finally {
        await listener.Stop();
        delete WorkflowEnrollmentService.Instance.HandleEngagementEvent;
    }
    assert.equal(results.length, 1, 'the post-save goal-exit listener must evaluate the created engagement event exactly once');
    const [result] = results;
    assert.deepEqual(result.Failures, []);
    assert.equal(result.ExitedEnrollmentIDs.length, 1);
    assert.ok(eqId(result.ExitedEnrollmentIDs[0], enrollmentRow.ID));
    assert.ok(eqId(result.CancelledRootTaskIDs[0], enrollmentRow.RootTaskID));

    const [after] = await loadRows(provider, user, 'MJ: Workflow Enrollments', `ID='${enrollmentRow.ID}'`);
    assert.equal(after.Status, 'Exited Goal');
    assert.equal(after.ExitReason, 'Converted on the demo form');
    assert.ok(after.CompletedAt);
    const live = await loadRows(provider, user, 'MJ: Tasks', `ParentID='${enrollmentRow.RootTaskID}' AND Status IN ('Pending','In Progress')`);
    assert.equal(live.length, 0, 'Goal exit must cancel every pending/waiting task in the journey graph');
    assert.equal(after.ExitReason.endsWith('(graph cancellation pending)'), false, 'a confirmed cancel must clear the pending-cancel marker');
}

/**
 * Step 5 — funnel counts match the rows written above. On a SQL provider the answer MUST come from
 * one GROUP BY statement (a ViewFallback there means the aggregate broke and fails the check), and a
 * restricted reader is refused.
 */
async function checkFunnel(ctx, expectedTotal) {
    const { provider, user, world } = ctx;
    const isSQL = provider instanceof DatabaseProviderBase;
    const statements = [];
    const execute = isSQL ? provider.ExecuteSQL : null;
    if (isSQL) {
        provider.ExecuteSQL = async (sql, ...rest) => {
            statements.push(sql);
            return execute.call(provider, sql, ...rest);
        };
    }
    let funnel;
    try {
        funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(world.agent.ID, provider, user);
    } finally {
        if (isSQL) delete provider.ExecuteSQL;
    }
    if (isSQL) {
        assert.equal(funnel.Strategy, 'GroupBy', 'a DatabaseProviderBase must answer the funnel with the aggregate, never the view fallback');
        const grouped = statements.filter((sql) => /GROUP BY/i.test(sql));
        assert.equal(grouped.length, 1, `expected exactly one GROUP BY statement, saw: ${statements.join(' | ')}`);
        assert.match(grouped[0], /COUNT\(\*\)/i);
    }
    const restricted = new UserInfo(null, { ID: randomUUID(), Name: 'Slice6 Restricted', Email: 'slice6-restricted@example.org', Type: 'User', IsActive: true, UserRoles: [] });
    await assert.rejects(WorkflowEnrollmentService.Instance.GetStepFunnelCounts(world.agent.ID, provider, restricted), /cannot read/);
    assert.equal(funnel.Totals.TotalCount, expectedTotal);
    assert.equal(funnel.Totals.ExitedGoalCount, 1);
    assert.equal(funnel.Totals.ActiveCount + funnel.Totals.WaitingCount, expectedTotal - 1);
    const waitBucket = funnel.Steps.find((s) => eqId(s.CurrentStepID, world.waitStep.ID));
    assert.equal(waitBucket?.ExitedGoalCount, 1);
    return funnel.Strategy;
}

/** Cancels any live graphs and deletes every tracked row (children first). */
async function cleanup(provider, user, created) {
    const enrollments = created.find((c) => c.entityName === 'MJ: AI Agents')
        ? await loadRows(provider, user, 'MJ: Workflow Enrollments', `AgentID='${created.find((c) => c.entityName === 'MJ: AI Agents').id}'`)
        : [];
    const canceller = WorkflowEnrollmentService.Instance.GraphCanceller;
    const doomed = [];
    for (const row of enrollments) {
        if (row.RootTaskID) {
            await canceller.CancelEnrollmentGraph(row.RootTaskID, provider, user).catch(() => undefined);
        }
        doomed.push({ entityName: 'MJ: Workflow Enrollments', id: row.ID });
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
        const ctx = { provider, user, world, publisher, track };

        const direct = await checkChunkedEnrollment(ctx);
        assertions.push('chunked-workflow-enroll-dispatch-and-once-dedup');
        await checkListDelta(ctx);
        assertions.push('list-delta-auto-enroll-without-duplicates');
        await checkStepSync(ctx, direct[0]);
        assertions.push('live-step-sync-waiting-on-compiled-flow-step');
        await checkGoalExit(ctx, direct[0]);
        assertions.push('goal-exit-sets-exited-goal-and-cancels-waits');
        const strategy = await checkFunnel(ctx, DIRECT_SUBJECT_COUNT + 4);
        assertions.push(`funnel-counts-${strategy === 'GroupBy' ? 'group-by' : 'view-fallback'}`);

        return { check: 'workflow-enrollment-slice6', platform, passed: true, assertionsPassed: assertions.length, assertions, funnelStrategy: strategy };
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
