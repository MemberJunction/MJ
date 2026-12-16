/**
 * REQ-2.3.2 — enrollment progression synchronizes RootTaskID / CurrentTaskID / CurrentStepID /
 * CurrentStepName; ListDeltaEnrollmentWatcher auto-enrolls MJ: Lists membership deltas; the
 * EngagementEvent goal-exit hook sets Status = 'Exited Goal' and cancels pending waiting tasks;
 * GetStepFunnelCounts returns O(1) grouped counts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { ListDeltaEnrollmentWatcher, AdvanceWatermark, BuildWatermarkFilter } from '../ListDeltaEnrollmentWatcher';
import { TaskGraphQueueRegistry, type TaskGraphWorkQueuePublishRequest, type TaskGraphWorkQueuePublisher } from '../queue-dispatch';
import type { TaskGraphFrame } from '../types';
import { WAITING_STEP_MARKER } from '../waiting-steps';
import { HUMAN_TASK_NOTIFIED_MARKER } from '../TaskGraphDispatcher';
import { MatchGoalExitRule } from '../workflow-enrollment-policy';
import type { GoalExitEngagementEvent, WorkflowEnrollChunkPayload, WorkflowEnrollmentGraphCanceller } from '../workflow-enrollment-types';
import { BuildFunnelCounts } from '../WorkflowEnrollmentFunnel';
import { WithEnrollmentInputs } from '../WorkflowEnrollmentGraphStarter';
import { WorkflowEnrollmentService } from '../WorkflowEnrollmentService';
import { CombineTaskGraphObservers, WorkflowEnrollmentTaskGraphObserver } from '../WorkflowEnrollmentTaskGraphObserver';
import type { MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { AGENT_ID, CONTACT_ENTITY_ID, EnrollmentWorld, FakeEnrollment, LIST_ID, OTHER_AGENT_ID, PAGE_ENTITY_ID, TEST_USER, type EnrollmentRow } from './workflow-enrollment-world';

const STEP_WELCOME = '51000000-0000-4000-8000-000000000001';
const STEP_WAIT = '51000000-0000-4000-8000-000000000002';
const FOREIGN_STEP = '51000000-0000-4000-8000-000000000099';
const PRICING_PAGE = 'D1000000-0000-4000-8000-000000000001';

let world: EnrollmentWorld;

/** Seeds a linked enrollment whose graph has a root, a Welcome task and a Wait task. */
function seedLinkedEnrollment(over: Partial<EnrollmentRow> = {}) {
    const rootID = randomUUID().toUpperCase();
    const welcomeID = randomUUID().toUpperCase();
    const waitID = randomUUID().toUpperCase();
    world.Tasks.push(
        { ID: rootID, ParentID: null, Name: 'Nurture', Status: 'In Progress', ClaimedBy: null, Configuration: null, StartedAt: new Date() },
        { ID: welcomeID, ParentID: rootID, Name: 'Send welcome (task)', Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: STEP_WELCOME }), StartedAt: null },
        { ID: waitID, ParentID: rootID, Name: 'Wait 3 days (task)', Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: STEP_WAIT }), StartedAt: null },
    );
    const enrollment = world.SeedEnrollment({ RootTaskID: rootID.toLowerCase(), ...over });
    return { enrollment, rootID, welcomeID, waitID };
}

/** Loads a seeded row as the entity double the services receive. */
async function loadEnrollment(row: EnrollmentRow): Promise<MJWorkflowEnrollmentEntity> {
    const entity = new FakeEnrollment(world).Hydrate({ ...row });
    return entity as unknown as MJWorkflowEnrollmentEntity;
}

const frame = (over: Partial<TaskGraphFrame> & Pick<TaskGraphFrame, 'Kind' | 'ParentTaskID'>): TaskGraphFrame => ({ ...over });

beforeEach(() => {
    world = new EnrollmentWorld();
    world.InstallRunView();
    world.Steps.push(
        { ID: STEP_WELCOME, Name: 'Send Welcome Email', AgentID: AGENT_ID },
        { ID: STEP_WAIT, Name: 'Wait 3 Days', AgentID: AGENT_ID },
        { ID: FOREIGN_STEP, Name: 'Someone else', AgentID: OTHER_AGENT_ID },
    );
    WorkflowEnrollmentService.Instance.ResetState();
});

afterEach(() => {
    WorkflowEnrollmentService.Instance.ResetState();
    TaskGraphQueueRegistry.Instance.RegisterPublisher(null);
    vi.restoreAllMocks();
});

describe('Enrollment progress synchronization (RootTaskID / CurrentTaskID / CurrentStepID / CurrentStepName)', () => {
    it('TaskStarted → Active on the Flow step the task compiled from', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        const changed = await WorkflowEnrollmentService.Instance.ApplyGraphFrame(
            frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID, TaskName: 'Send welcome (task)' }), world.Provider, TEST_USER);

        expect(changed).toBe(1);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Active', CurrentTaskID: welcomeID, CurrentStepID: STEP_WELCOME, CurrentStepName: 'Send Welcome Email' });
    });

    it('TaskWaiting → Waiting, GraphResumed → Active, GraphSettled → Completed with CompletedAt', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment();
        const svc = WorkflowEnrollmentService.Instance;
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: waitID, TaskName: 'Wait 3 days (task)' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days' });

        await svc.ApplyGraphFrame(frame({ Kind: 'GraphResumed', ParentTaskID: rootID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Active');

        await svc.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }), world.Provider, TEST_USER);
        const settled = world.EnrollmentByID(enrollment.ID);
        expect(settled?.Status).toBe('Completed');
        expect(settled?.CompletedAt).toBeInstanceOf(Date);
    });

    it('TaskAwaitingHuman → Waiting; a failed graph settles Failed with an exit reason', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskAwaitingHuman', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Waiting');
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Failed' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Failed', ExitReason: 'Workflow failed.' });
    });

    it('never points CurrentStepID at another agent\'s step or at a non-UUID tempId', async () => {
        const { enrollment, rootID } = seedLinkedEnrollment();
        const foreignTask = randomUUID();
        const adHocTask = randomUUID();
        world.Tasks.push(
            { ID: foreignTask, ParentID: rootID, Name: 'Borrowed', Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: FOREIGN_STEP }), StartedAt: null },
            { ID: adHocTask, ParentID: rootID, Name: 'Ad hoc', Status: 'Pending', ClaimedBy: null, Configuration: JSON.stringify({ stepId: 'step1' }), StartedAt: null },
        );
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: foreignTask }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ CurrentStepID: null, CurrentStepName: 'Borrowed', CurrentTaskID: foreignTask });
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: adHocTask }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ CurrentStepID: null, CurrentStepName: 'Ad hoc' });
    });

    it('ignores chatter frames and graphs no enrollment owns, remembering the miss so later frames cost nothing', async () => {
        const stranger = randomUUID();
        const svc = WorkflowEnrollmentService.Instance;
        expect(await svc.ApplyGraphFrame(frame({ Kind: 'PassCompleted', ParentTaskID: stranger }), world.Provider, TEST_USER)).toBe(0);
        expect(world.RunViewCalls).toHaveLength(0);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: stranger, TaskID: randomUUID() }), world.Provider, TEST_USER);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: stranger, TaskID: randomUUID() }), world.Provider, TEST_USER);
        expect(world.RunViewCalls).toHaveLength(1);
    });

    it('LinkEnrollmentToGraph sets RootTaskID and reconciles frames that landed before the link', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment({ RootTaskID: null });
        // The graph parked on its Wait before the link was written — its TaskWaiting frame found nobody.
        const wait = world.Tasks.find((t) => t.ID === waitID);
        if (wait) wait.ClaimedBy = WAITING_STEP_MARKER;
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: waitID }), world.Provider, TEST_USER);

        const linked = await WorkflowEnrollmentService.Instance.LinkEnrollmentToGraph(await loadEnrollment(enrollment), rootID, world.Provider, TEST_USER);

        expect(linked).toBe(true);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ RootTaskID: rootID, Status: 'Waiting', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT });
    });

    it('reconciles a human step parked by the inbox as Waiting', async () => {
        const { enrollment, welcomeID } = seedLinkedEnrollment();
        const welcome = world.Tasks.find((t) => t.ID === welcomeID);
        if (welcome) welcome.ClaimedBy = HUMAN_TASK_NOTIFIED_MARKER;
        expect(await WorkflowEnrollmentService.Instance.Progress.ReconcileFromGraph(await loadEnrollment(enrollment), world.Provider, TEST_USER)).toBe(true);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WELCOME });
    });

    it('the dispatcher observer applies frames in order per graph and survives a throwing sibling observer', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        const observer = new WorkflowEnrollmentTaskGraphObserver({ CreateProvider: async () => world.Provider }, TEST_USER);
        const combined = CombineTaskGraphObservers({ OnFrame: () => { throw new Error('broadcaster down'); } }, observer, undefined);

        combined?.OnFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }));
        combined?.OnFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }));
        await observer.Drain();

        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Completed', CurrentStepID: STEP_WELCOME });
        expect(CombineTaskGraphObservers()).toBeUndefined();
    });
});

describe("EngagementEvent goal-exit hook → Status = 'Exited Goal'", () => {
    const pricingRule = { EventType: 'Form Submit', SourceEntityID: PAGE_ENTITY_ID, SourceRecordID: PRICING_PAGE, ExitReason: 'Requested a demo' };
    const goalEvent = (over: Partial<GoalExitEngagementEvent> = {}): GoalExitEngagementEvent => ({
        ID: randomUUID(),
        EventType: 'Form Submit',
        PrincipalEntityID: CONTACT_ENTITY_ID,
        PrincipalRecordID: 'contact-7',
        SourceEntityID: PAGE_ENTITY_ID.toLowerCase(),
        SourceRecordID: PRICING_PAGE.toLowerCase(),
        VisitorID: null,
        IsMachineEvent: false,
        ...over,
    });

    class RecordingCanceller implements WorkflowEnrollmentGraphCanceller {
        public Cancelled: string[] = [];
        public async CancelEnrollmentGraph(rootTaskID: string): Promise<{ Success: boolean }> {
            this.Cancelled.push(rootTaskID);
            for (const t of world.Tasks) {
                if (UUIDsEqual(t.ParentID, rootTaskID) && (t.Status === 'Pending' || t.Status === 'In Progress')) t.Status = 'Cancelled';
            }
            return { Success: true };
        }
    }

    it('exits a Waiting enrollment, cancels its pending waits, and a late GraphSettled cannot overwrite the exit', async () => {
        const canceller = new RecordingCanceller();
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
        const { enrollment, rootID } = seedLinkedEnrollment({
            SubjectRecordID: 'contact-7', Status: 'Waiting', Configuration: JSON.stringify({ GoalExitRules: [pricingRule] }),
        });

        const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);

        expect(result.ExitedEnrollmentIDs).toEqual([enrollment.ID]);
        expect(result.CancelledRootTaskIDs).toEqual([enrollment.RootTaskID]);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Exited Goal', ExitReason: 'Requested a demo' });
        expect(world.EnrollmentByID(enrollment.ID)?.CompletedAt).toBeInstanceOf(Date);
        expect(world.Tasks.filter((t) => t.ParentID === rootID).every((t) => t.Status === 'Cancelled')).toBe(true);

        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Cancelled' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Exited Goal');
    });

    it('leaves enrollments whose rules do not match, settled ones, and other subjects untouched', async () => {
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(new RecordingCanceller());
        const config = JSON.stringify({ GoalExitRules: [pricingRule] });
        const noRules = seedLinkedEnrollment({ SubjectRecordID: 'contact-7' }).enrollment;
        const settled = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Status: 'Completed', Configuration: config, ReenrollmentKey: 'k2' }).enrollment;
        const otherSubject = seedLinkedEnrollment({ SubjectRecordID: 'contact-8', Configuration: config }).enrollment;

        const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);
        expect(result.ExitedEnrollmentIDs).toEqual([]);
        expect([noRules, settled, otherSubject].map((e) => world.EnrollmentByID(e.ID)?.Status)).toEqual(['Active', 'Completed', 'Active']);
    });

    it('honours tracking consent and ignores machine traffic and anonymous events', async () => {
        seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: JSON.stringify({ GoalExitRules: [pricingRule] }) });
        const deniedVisitor = randomUUID();
        world.Visitors.push({ ID: deniedVisitor, TrackingConsentState: 'Denied' });
        const svc = WorkflowEnrollmentService.Instance;
        expect((await svc.HandleEngagementEvent(goalEvent({ VisitorID: deniedVisitor }), world.Provider, TEST_USER)).SkippedReason).toBe('TrackingDenied');
        expect((await svc.HandleEngagementEvent(goalEvent({ IsMachineEvent: true }), world.Provider, TEST_USER)).SkippedReason).toBe('MachineEvent');
        expect((await svc.HandleEngagementEvent(goalEvent({ PrincipalRecordID: null }), world.Provider, TEST_USER)).SkippedReason).toBe('NoPrincipal');
    });

    it('matches rules field-by-field: UUID-insensitive IDs, exact text keys, empty rules never match', () => {
        const ev = goalEvent();
        expect(MatchGoalExitRule([pricingRule], ev)).toBe(pricingRule);
        expect(MatchGoalExitRule([{ EventType: 'Checkout Complete' }], ev)).toBeNull();
        expect(MatchGoalExitRule([{ SourceRecordID: 'slug-ABC' }], goalEvent({ SourceRecordID: 'slug-abc' }))).toBeNull();
        expect(MatchGoalExitRule([{}], ev)).toBeNull();
        expect(MatchGoalExitRule(null, ev)).toBeNull();
    });
});

describe('ListDeltaEnrollmentWatcher — MJ: Lists membership deltas auto-enroll', () => {
    class CapturingPublisher implements TaskGraphWorkQueuePublisher {
        public Payloads: WorkflowEnrollChunkPayload[] = [];
        public async Publish<TPayload>(requests: TaskGraphWorkQueuePublishRequest<TPayload>[]) {
            for (const r of requests) this.Payloads.push(r.Payload as unknown as WorkflowEnrollChunkPayload);
            return requests.map((r) => ({ WorkItemId: r.IdempotencyKey, Status: 'Queued' }));
        }
    }
    const baseMicros = Date.UTC(2026, 11, 15, 12, 0, 0) * 1000;
    const addMember = (recordID: string, micros: number, status = 'Active') =>
        world.ListDetails.push({ ID: randomUUID().toUpperCase(), ListID: LIST_ID, RecordID: recordID, Status: status, CreatedAtMicros: micros });

    let publisher: CapturingPublisher;
    beforeEach(() => {
        publisher = new CapturingPublisher();
        TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
        world.Lists.push({ ID: LIST_ID, EntityID: CONTACT_ENTITY_ID });
    });

    const run = (watermark: Parameters<ListDeltaEnrollmentWatcher['RunOnce']>[0]['Watermark'] = null, pageSize = 2) =>
        new ListDeltaEnrollmentWatcher().RunOnce({ ListID: LIST_ID, AgentID: AGENT_ID, Watermark: watermark, PageSize: pageSize, Provider: world.Provider, ContextUser: TEST_USER });

    it("enrolls Active members with EnrollmentSource = 'List' and SourceListID, skipping Pending ones", async () => {
        addMember('c1', baseMicros);
        addMember('c2', baseMicros + 5_000);
        addMember('c3', baseMicros + 9_000, 'Pending');
        const result = await run();
        expect(result).toMatchObject({ Success: true, DeltaCount: 3, QueuedCount: 2 });
        const subjects = publisher.Payloads.flatMap((p) => p.Subjects.map((s) => s.RecordID));
        expect(subjects).toEqual(['c1', 'c2']);
        expect(publisher.Payloads.every((p) => p.EnrollmentSource === 'List' && p.SourceListID === LIST_ID && p.SubjectEntityID === CONTACT_ENTITY_ID)).toBe(true);
    });

    it('only the delta is enrolled on the next pass — no duplicate enrollment requests', async () => {
        addMember('c1', baseMicros);
        addMember('c2', baseMicros + 1_000);
        const first = await run();
        addMember('c3', baseMicros + 2_000);
        const second = await run(first.Watermark);
        expect(second.QueuedCount).toBe(1);
        expect(publisher.Payloads.flatMap((p) => p.Subjects.map((s) => s.RecordID))).toEqual(['c1', 'c2', 'c3']);
        const third = await run(second.Watermark);
        expect(third).toMatchObject({ DeltaCount: 0, QueuedCount: 0 });
        expect(third.Watermark).toEqual(second.Watermark);
    });

    it('is precision-safe: sub-millisecond rows across page boundaries are each read exactly once and the pass terminates', async () => {
        // Five rows inside one millisecond (100 ns apart in the database), one row in the next.
        for (let i = 0; i < 5; i++) addMember(`burst-${i}`, baseMicros + 400 + i * 0.1);
        addMember('after', baseMicros + 1_600);
        const result = await run(null, 2);
        const enrolled = publisher.Payloads.flatMap((p) => p.Subjects.map((s) => s.RecordID));
        expect(result.Success).toBe(true);
        expect(enrolled.sort()).toEqual(['after', 'burst-0', 'burst-1', 'burst-2', 'burst-3', 'burst-4']);
        expect(result.DeltaCount).toBe(6);
    });

    it('rejects a malformed watermark rather than reading the whole list again', async () => {
        expect(() => BuildWatermarkFilter({ CreatedAt: 'yesterday', BoundaryIDs: [] })).toThrow(/malformed/);
        expect(() => BuildWatermarkFilter({ CreatedAt: new Date().toISOString(), BoundaryIDs: ["x' OR 1=1"] })).toThrow(/malformed/);
        expect(AdvanceWatermark(null, [])).toBeNull();
        const result = await run({ CreatedAt: 'nope', BoundaryIDs: [] });
        expect(result.Success).toBe(false);
    });

    it('fails clearly for a list that does not exist', async () => {
        world.Lists = [];
        const result = await run();
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('not found');
    });
});

describe('GetStepFunnelCounts — O(1) grouped counts', () => {
    function sqlProvider(rows: Array<Record<string, unknown>>, capture: { sql?: string; params?: unknown[] }): IMetadataProvider {
        const db = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(db, 'PlatformKey', { value: 'sqlserver' });
        Object.assign(db, {
            EntityByName: world.Provider.EntityByName,
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async (sql: string, params: unknown[]) => {
                capture.sql = sql;
                capture.params = params;
                return rows;
            },
        });
        return db;
    }

    it('answers from ONE GROUP BY statement on SQL providers, merging step IDs across case', async () => {
        const capture: { sql?: string; params?: unknown[] } = {};
        const rows = [
            { CurrentStepID: STEP_WELCOME, CurrentStepName: 'Send Welcome Email', Status: 'Active', EnrollmentCount: 40 },
            { CurrentStepID: STEP_WELCOME.toLowerCase(), CurrentStepName: 'Send Welcome Email', Status: 'Completed', EnrollmentCount: '7' },
            { CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days', Status: 'Waiting', EnrollmentCount: 120 },
            { CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days', Status: 'Exited Goal', EnrollmentCount: 12 },
            { CurrentStepID: null, CurrentStepName: null, Status: 'Active', EnrollmentCount: 3 },
        ];
        const funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, sqlProvider(rows, capture), TEST_USER);

        expect(funnel.Strategy).toBe('GroupBy');
        expect(capture.sql).toContain('GROUP BY [CurrentStepID], [CurrentStepName], [Status]');
        expect(capture.sql).toContain('FROM [__mj].[vwWorkflowEnrollments]');
        expect(capture.params).toEqual([AGENT_ID]);
        expect(world.RunViewCalls).toHaveLength(0);
        expect(funnel.Steps).toHaveLength(3);
        const welcome = funnel.Steps.find((s) => UUIDsEqual(s.CurrentStepID, STEP_WELCOME));
        expect(welcome).toMatchObject({ ActiveCount: 40, CompletedCount: 7, TotalCount: 47 });
        expect(funnel.Steps.find((s) => UUIDsEqual(s.CurrentStepID, STEP_WAIT))).toMatchObject({ WaitingCount: 120, ExitedGoalCount: 12 });
        expect(funnel.Totals).toMatchObject({ ActiveCount: 43, WaitingCount: 120, CompletedCount: 7, ExitedGoalCount: 12, TotalCount: 182 });
    });

    it('falls back to the entity view (same shape) on a provider that cannot run SQL', async () => {
        world.SeedEnrollment({ CurrentStepID: STEP_WELCOME, CurrentStepName: 'Send Welcome Email', Status: 'Active' });
        world.SeedEnrollment({ CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days', Status: 'Waiting', ReenrollmentKey: 'b' });
        world.SeedEnrollment({ CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days', Status: 'Exited Goal', ReenrollmentKey: 'c' });
        world.SeedEnrollment({ AgentID: OTHER_AGENT_ID, Status: 'Active' });
        const funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, world.Provider, TEST_USER);
        expect(funnel.Strategy).toBe('ViewFallback');
        expect(funnel.Totals).toMatchObject({ ActiveCount: 1, WaitingCount: 1, ExitedGoalCount: 1, CompletedCount: 0, TotalCount: 3 });
    });

    it('refuses a non-UUID agent ID and a caller without read permission', async () => {
        await expect(WorkflowEnrollmentService.Instance.GetStepFunnelCounts("x' OR 1=1", world.Provider, TEST_USER)).rejects.toThrow(/UUID/);
        const noRead = { EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: false }) }) } as unknown as IMetadataProvider;
        await expect(WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, noRead, TEST_USER as UserInfo)).rejects.toThrow(/cannot read/);
    });

    it('BuildFunnelCounts is empty-safe', () => {
        expect(BuildFunnelCounts(AGENT_ID, 'GroupBy', []).Totals.TotalCount).toBe(0);
    });
});

describe('FlowAgentEnrollmentGraphStarter.WithEnrollmentInputs', () => {
    it('stamps the subject on root nodes only and makes the journey durable with no continuation', () => {
        const spec = WithEnrollmentInputs(
            {
                workflowName: 'Nurture',
                tasks: [
                    { tempId: STEP_WELCOME, name: 'Welcome', dependsOn: [], inputPayload: { Template: 'welcome' } },
                    { tempId: STEP_WAIT, name: 'Wait', dependsOn: [STEP_WELCOME] },
                ],
            } as unknown as Parameters<typeof WithEnrollmentInputs>[0],
            {
                Enrollment: { ID: 'E1', AgentID: AGENT_ID, SubjectEntityID: CONTACT_ENTITY_ID, SubjectRecordID: 'contact-1', EnrollmentSource: 'List', SourceListID: LIST_ID } as unknown as Parameters<typeof WithEnrollmentInputs>[1]['Enrollment'],
                ContextInputs: { Campaign: 'Q1' },
            },
        );
        expect(spec.durable).toBe(true);
        expect(spec.continuation).toBe('none');
        expect(spec.tasks[0].inputPayload).toMatchObject({ Template: 'welcome', Campaign: 'Q1', WorkflowEnrollment: { SubjectRecordID: 'contact-1', SourceListID: LIST_ID } });
        expect(spec.tasks[1].inputPayload).toBeUndefined();
    });
});
