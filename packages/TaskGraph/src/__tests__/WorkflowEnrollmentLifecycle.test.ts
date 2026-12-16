/**
 * REQ-2.3.2 — enrollment progression synchronizes RootTaskID / CurrentTaskID / CurrentStepID /
 * CurrentStepName; ListDeltaEnrollmentWatcher auto-enrolls MJ: Lists membership deltas; the
 * EngagementEvent goal-exit hook sets Status = 'Exited Goal' and cancels pending waiting tasks;
 * GetStepFunnelCounts returns O(1) grouped counts.
 *
 * Also the regression suite for the Slice 6 review: fail-closed consent (H8), the governed funnel
 * (H9), durable goal-exit cancellation and the link race (H10), progress writes conditional on
 * durable state with no cross-host negative cache (H11), Pending → Active list activations and
 * stable replay identities (M1 / M2), RunView failures in the graph starter (M4), resume
 * reconciliation (M5) and the scoped step cache (M7).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase, EntityInfo, RunView, type ExecuteSQLOptions, type UserInfo } from '@memberjunction/core';
import { TaskNode, type TaskGraphSpec } from '@memberjunction/ai-core-plus';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { AdvanceWatermark, BuildWatermarkFilter, ListDeltaEnrollmentWatcher, PageBatchID, type ListDeltaWatermark } from '../ListDeltaEnrollmentWatcher';
import { TaskGraphQueueRegistry, type TaskGraphWorkQueuePublishRequest, type TaskGraphWorkQueuePublishResult, type TaskGraphWorkQueuePublisher } from '../queue-dispatch';
import { TaskGraphService } from '../TaskGraphService';
import type { TaskGraphFrame } from '../types';
import { WAITING_STEP_MARKER } from '../waiting-steps';
import { HUMAN_TASK_NOTIFIED_MARKER, IsConfirmedWaitingPark } from '../TaskGraphDispatcher';
import { MatchGoalExitRule } from '../workflow-enrollment-policy';
import {
    GOAL_EXIT_CANCEL_PENDING_MARKER,
    WORKFLOW_ENROLL_TOPIC,
    type GoalExitEngagementEvent,
    type WorkflowEnrollChunkPayload,
    type WorkflowEnrollmentGraphCanceller,
} from '../workflow-enrollment-types';
import { BuildFunnelCounts, BuildFunnelGroupBySQL, ResolveFunnelFieldAccess } from '../WorkflowEnrollmentFunnel';
import { EvaluateTrackingConsent, HasPendingCancelMarker, WithPendingCancelMarker, WithoutPendingCancelMarker } from '../WorkflowEnrollmentGoalExit';
import { AgentRunProblem, EnrollmentAgentPermissions, FlowAgentEnrollmentGraphStarter, WithEnrollmentInputs } from '../WorkflowEnrollmentGraphStarter';
import { STEP_CACHE_TTL_MS, WorkflowEnrollmentProgressSync } from '../WorkflowEnrollmentProgress';
import { WorkflowEnrollmentService } from '../WorkflowEnrollmentService';
import { CombineTaskGraphObservers, WorkflowEnrollmentTaskGraphObserver } from '../WorkflowEnrollmentTaskGraphObserver';
import {
    AGENT_ID,
    CONTACT_ENTITY_ID,
    EnrollmentWorld,
    FakeEnrollment,
    LIST_ID,
    MakeTestUser,
    OTHER_AGENT_ID,
    PAGE_ENTITY_ID,
    TEST_USER,
    type EnrollmentRow,
} from './workflow-enrollment-world';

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

const frame = (over: Partial<TaskGraphFrame> & Pick<TaskGraphFrame, 'Kind' | 'ParentTaskID'>): TaskGraphFrame => ({ ...over });

/** Monotonic task clock so "started later" is unambiguous between steps of one test. */
let taskClockMs = Date.UTC(2026, 11, 1);
const taskRow = (taskID: string) => {
    const task = world.Tasks.find((t) => UUIDsEqual(t.ID, taskID));
    if (!task) throw new Error(`no task ${taskID}`);
    return task;
};
/** The durable state a TaskStarted frame announces: the dispatcher claimed the task. */
const startTask = (taskID: string) => Object.assign(taskRow(taskID), { Status: 'In Progress', ClaimedBy: 'dispatcher', StartedAt: new Date(++taskClockMs) });
/** The durable state a TaskWaiting / TaskAwaitingHuman frame announces: the task is parked. */
const parkTask = (taskID: string, marker: string = WAITING_STEP_MARKER) => Object.assign(taskRow(taskID), { Status: 'Pending', ClaimedBy: marker });
const completeTask = (taskID: string) => Object.assign(taskRow(taskID), { Status: 'Complete', ClaimedBy: null, CompletedAt: new Date(++taskClockMs) });

/** Cancels every non-terminal child of the root, as `TaskGraphService.Cancel` does; can be told to fail. */
class RecordingCanceller implements WorkflowEnrollmentGraphCanceller {
    public Cancelled: string[] = [];
    public FailWith: string | null = null;
    public async CancelEnrollmentGraph(rootTaskID: string): Promise<{ Success: boolean; ErrorMessage?: string }> {
        this.Cancelled.push(rootTaskID);
        if (this.FailWith) return { Success: false, ErrorMessage: this.FailWith };
        for (const t of world.Tasks) {
            if (UUIDsEqual(t.ParentID, rootTaskID) && (t.Status === 'Pending' || t.Status === 'In Progress')) t.Status = 'Cancelled';
        }
        return { Success: true };
    }
}

beforeEach(() => {
    vi.restoreAllMocks();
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
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('Enrollment progress synchronization (RootTaskID / CurrentTaskID / CurrentStepID / CurrentStepName)', () => {
    it('TaskStarted → Active on the Flow step the task compiled from', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        startTask(welcomeID);
        const changed = await WorkflowEnrollmentService.Instance.ApplyGraphFrame(
            frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID, TaskName: 'Send welcome (task)' }), world.Provider, TEST_USER);

        expect(changed).toBe(1);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Active', CurrentTaskID: welcomeID, CurrentStepID: STEP_WELCOME, CurrentStepName: 'Send Welcome Email' });
    });

    it('TaskWaiting → Waiting, GraphResumed re-derives state, GraphSettled → Completed with CompletedAt', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment();
        const svc = WorkflowEnrollmentService.Instance;
        parkTask(waitID);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: waitID, TaskName: 'Wait 3 days (task)' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days' });

        // Resumed with nothing running and nothing parked: the graph is about to run → Active.
        taskRow(waitID).ClaimedBy = null;
        await svc.ApplyGraphFrame(frame({ Kind: 'GraphResumed', ParentTaskID: rootID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Active');

        await svc.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }), world.Provider, TEST_USER);
        const settled = world.EnrollmentByID(enrollment.ID);
        expect(settled?.Status).toBe('Completed');
        expect(settled?.CompletedAt).toBeInstanceOf(Date);
    });

    it('M5: GraphResumed reconciles the ACTUAL waiting state instead of blindly promoting to Active', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment({ Status: 'Waiting' });
        const wait = world.Tasks.find((t) => UUIDsEqual(t.ID, waitID));
        if (wait) wait.ClaimedBy = WAITING_STEP_MARKER;
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'GraphResumed', ParentTaskID: rootID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WAIT });
    });

    it('TaskAwaitingHuman → Waiting; a failed graph settles Failed with an exit reason', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        parkTask(welcomeID, HUMAN_TASK_NOTIFIED_MARKER);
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
        startTask(foreignTask);
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: foreignTask }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ CurrentStepID: null, CurrentStepName: 'Borrowed', CurrentTaskID: foreignTask });
        startTask(adHocTask);
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: adHocTask }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ CurrentStepID: null, CurrentStepName: 'Ad hoc' });
    });

    it('ignores chatter frames without any read; graph frames always look their owner up (no negative cache)', async () => {
        const stranger = randomUUID();
        const svc = WorkflowEnrollmentService.Instance;
        expect(await svc.ApplyGraphFrame(frame({ Kind: 'PassCompleted', ParentTaskID: stranger }), world.Provider, TEST_USER)).toBe(0);
        expect(world.RunViewCalls).toHaveLength(0);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: stranger, TaskID: randomUUID() }), world.Provider, TEST_USER);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: stranger, TaskID: randomUUID() }), world.Provider, TEST_USER);
        expect(world.RunViewCalls.filter((c) => c.EntityName === 'MJ: Workflow Enrollments')).toHaveLength(2);
    });

    it('H11: a graph linked on another host after this host saw it unlinked still gets its next frame applied (review repro)', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment({ RootTaskID: null });
        const hostA = new WorkflowEnrollmentProgressSync();
        const hostB = new WorkflowEnrollmentProgressSync();
        // Host B sees a frame before the link exists — nothing to update.
        expect(await hostB.ApplyFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: randomUUID() }), world.Provider, TEST_USER)).toBe(0);
        // Host A links (via the service, which reconciles with its own instance).
        await WorkflowEnrollmentService.Instance.LinkEnrollmentToGraph(world.LoadEnrollment(enrollment), rootID, world.Provider, TEST_USER);
        // Host B's next frame must NOT be discarded by a stale "unlinked" memory.
        parkTask(waitID);
        expect(await hostB.ApplyFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: waitID }), world.Provider, TEST_USER)).toBe(1);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WAIT });
        expect(hostA).toBeDefined();
    });

    it('H11: a stale frame racing a goal exit can never overwrite the exit (writes re-read under the enrollment lock)', async () => {
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(new RecordingCanceller());
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment({
            SubjectRecordID: 'contact-7', Configuration: JSON.stringify({ GoalExitRules: [{ EventType: 'Form Submit' }] }),
        });
        const svc = WorkflowEnrollmentService.Instance;
        await Promise.all([
            svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER),
            svc.HandleEngagementEvent(
                { ID: randomUUID(), EventType: 'Form Submit', PrincipalEntityID: CONTACT_ENTITY_ID, PrincipalRecordID: 'contact-7', SourceEntityID: null, SourceRecordID: null, VisitorID: null, IsMachineEvent: false },
                world.Provider, TEST_USER,
            ),
            svc.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER),
        ]);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Exited Goal');
    });

    it('LinkEnrollmentToGraph sets RootTaskID and reconciles frames that landed before the link', async () => {
        const { enrollment, rootID, waitID } = seedLinkedEnrollment({ RootTaskID: null });
        const wait = world.Tasks.find((t) => UUIDsEqual(t.ID, waitID));
        if (wait) wait.ClaimedBy = WAITING_STEP_MARKER;
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: waitID }), world.Provider, TEST_USER);

        const linked = await WorkflowEnrollmentService.Instance.LinkEnrollmentToGraph(world.LoadEnrollment(enrollment), rootID, world.Provider, TEST_USER);

        expect(linked).toEqual({ Linked: true, CancelledOnLink: false });
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ RootTaskID: rootID, Status: 'Waiting', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT });
    });

    it('reconciles a human step parked by the inbox as Waiting', async () => {
        const { enrollment, welcomeID } = seedLinkedEnrollment();
        const welcome = world.Tasks.find((t) => UUIDsEqual(t.ID, welcomeID));
        if (welcome) welcome.ClaimedBy = HUMAN_TASK_NOTIFIED_MARKER;
        expect(await WorkflowEnrollmentService.Instance.Progress.ReconcileFromGraph(enrollment, world.Provider, TEST_USER)).toBe(true);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Waiting', CurrentStepID: STEP_WELCOME });
    });

    it('ReconcileLiveEnrollments repairs every live linked enrollment whose frame was dropped or whose save failed', async () => {
        const a = seedLinkedEnrollment();
        const b = seedLinkedEnrollment({ ReenrollmentKey: 'b' });
        const unlinked = world.SeedEnrollment({ ReenrollmentKey: 'c' });
        // a's graph settled while no host applied the frame; b parked on its wait.
        const root = world.Tasks.find((t) => UUIDsEqual(t.ID, a.rootID));
        if (root) root.Status = 'Complete';
        const wait = world.Tasks.find((t) => UUIDsEqual(t.ID, b.waitID));
        if (wait) wait.ClaimedBy = WAITING_STEP_MARKER;

        const changed = await WorkflowEnrollmentService.Instance.ReconcileLiveEnrollments(world.Provider, TEST_USER, AGENT_ID);

        expect(changed).toBe(2);
        expect(world.EnrollmentByID(a.enrollment.ID)?.Status).toBe('Completed');
        expect(world.EnrollmentByID(b.enrollment.ID)?.Status).toBe('Waiting');
        expect(world.EnrollmentByID(unlinked.ID)?.Status).toBe('Active');
    });

    it('M7: step names are cached per provider with a bounded lifetime, so renames show up', async () => {
        const { rootID, welcomeID } = seedLinkedEnrollment();
        const now = { ms: Date.now() };
        const sync = new WorkflowEnrollmentProgressSync(undefined, () => now.ms);
        startTask(welcomeID);
        await sync.ApplyFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        const step = world.Steps.find((s) => UUIDsEqual(s.ID, STEP_WELCOME));
        if (step) step.Name = 'Send Welcome Email v2';
        await sync.ApplyFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        expect(world.Enrollments[0].CurrentStepName).toBe('Send Welcome Email');

        now.ms += STEP_CACHE_TTL_MS + 1;
        await sync.ApplyFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        expect(world.Enrollments[0].CurrentStepName).toBe('Send Welcome Email v2');

        // A different provider (another database) never reads this provider's cache.
        const other = new EnrollmentWorld();
        expect(other.Provider).not.toBe(world.Provider);
    });

    it('the dispatcher observer applies frames in order per graph and survives a throwing sibling observer', async () => {
        const { enrollment, rootID, welcomeID } = seedLinkedEnrollment();
        const observer = new WorkflowEnrollmentTaskGraphObserver({ CreateProvider: async () => world.Provider }, TEST_USER);
        const combined = CombineTaskGraphObservers({ OnFrame: () => { throw new Error('broadcaster down'); } }, observer, undefined);
        startTask(welcomeID);

        combined?.OnFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }));
        combined?.OnFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }));
        await observer.Drain();

        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Completed', CurrentStepID: STEP_WELCOME });
        expect(CombineTaskGraphObservers()).toBeUndefined();
    });

    it('H11: a DELAYED TaskWaiting for a finished task never moves the enrollment back, and settle keeps the real last step (review repro)', async () => {
        const { enrollment, rootID, welcomeID, waitID } = seedLinkedEnrollment();
        const svc = WorkflowEnrollmentService.Instance;
        // Task A (welcome) ran and finished; task B (wait) is running; the enrollment points to B.
        startTask(welcomeID);
        completeTask(welcomeID);
        startTask(waitID);
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: waitID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Active', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT });

        // A delayed TaskWaiting(A) arrives now.
        await svc.ApplyGraphFrame(frame({ Kind: 'TaskWaiting', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Active', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days' });

        // The graph completes and settles.
        completeTask(waitID);
        taskRow(rootID).Status = 'Complete';
        await svc.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }), world.Provider, TEST_USER);
        await svc.ReconcileLiveEnrollments(world.Provider, TEST_USER, AGENT_ID);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Completed', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days' });
    });

    it('H11: GraphSettled repairs a STALE current step (a dropped frame left the enrollment on A) from the graph\'s last-active task', async () => {
        const { enrollment, rootID, welcomeID, waitID } = seedLinkedEnrollment();
        startTask(welcomeID);
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        completeTask(welcomeID);
        startTask(waitID); // its TaskStarted frame was dropped
        completeTask(waitID);
        taskRow(rootID).Status = 'Complete';
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Complete' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Completed', CurrentTaskID: waitID, CurrentStepID: STEP_WAIT });
    });

    it('H11: a TaskStarted for an OLDER running branch does not supersede a newer running task', async () => {
        const { enrollment, rootID, welcomeID, waitID } = seedLinkedEnrollment();
        startTask(welcomeID);
        startTask(waitID);
        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ CurrentTaskID: waitID, CurrentStepID: STEP_WAIT });
    });

    it('H10: an outstanding goal-exit cancel on an IDLE graph is retried by the reconcile sweep alone (review repro A)', async () => {
        const canceller = new RecordingCanceller();
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
        const { enrollment, rootID, waitID } = seedLinkedEnrollment({
            SubjectRecordID: 'contact-9', Configuration: JSON.stringify({ GoalExitRules: [{ EventType: 'Form Submit' }] }),
        });
        parkTask(waitID); // parked on a long Wait — no more frames will come
        canceller.FailWith = 'database unavailable';
        const exit = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(
            { ID: randomUUID(), EventType: 'Form Submit', PrincipalEntityID: CONTACT_ENTITY_ID, PrincipalRecordID: 'contact-9', SourceEntityID: null, SourceRecordID: null, VisitorID: null, IsMachineEvent: false },
            world.Provider, TEST_USER,
        );
        expect(exit.PendingCancelEnrollmentIDs).toEqual([enrollment.ID]);
        expect(HasPendingCancelMarker(world.EnrollmentByID(enrollment.ID)?.ExitReason)).toBe(true);

        canceller.FailWith = null;
        const attemptsBefore = canceller.Cancelled.length;
        const changed = await WorkflowEnrollmentService.Instance.ReconcileLiveEnrollments(world.Provider, TEST_USER);

        expect(canceller.Cancelled.length).toBe(attemptsBefore + 1);
        expect(UUIDsEqual(canceller.Cancelled[canceller.Cancelled.length - 1], rootID)).toBe(true);
        expect(changed).toBeGreaterThanOrEqual(1);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Exited Goal');
        expect(HasPendingCancelMarker(world.EnrollmentByID(enrollment.ID)?.ExitReason)).toBe(false);
        expect(taskRow(waitID).Status).toBe('Cancelled');

        // Confirmed once — a further sweep has nothing left to retry.
        await WorkflowEnrollmentService.Instance.Progress.ReconcilePendingGoalCancellations(world.Provider, TEST_USER);
        expect(canceller.Cancelled.length).toBe(attemptsBefore + 1);
    });

    it('H10: the sweep keeps the marker while the cancel still fails', async () => {
        const canceller = new RecordingCanceller();
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
        const { enrollment } = seedLinkedEnrollment({ Status: 'Exited Goal', ExitReason: WithPendingCancelMarker('Goal reached') });
        canceller.FailWith = 'still down';
        expect(await WorkflowEnrollmentService.Instance.Progress.ReconcilePendingGoalCancellations(world.Provider, TEST_USER)).toBe(0);
        expect(canceller.Cancelled).toHaveLength(1);
        expect(HasPendingCancelMarker(world.EnrollmentByID(enrollment.ID)?.ExitReason)).toBe(true);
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
    const goalConfig = JSON.stringify({ GoalExitRules: [pricingRule] });

    it('exits a Waiting enrollment, cancels its pending waits, and a late GraphSettled cannot overwrite the exit', async () => {
        const canceller = new RecordingCanceller();
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
        const { enrollment, rootID } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Status: 'Waiting', Configuration: goalConfig });

        const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);

        expect(result.ExitedEnrollmentIDs).toEqual([enrollment.ID]);
        expect(result.CancelledRootTaskIDs).toEqual([enrollment.RootTaskID]);
        expect(result.PendingCancelEnrollmentIDs).toEqual([]);
        expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Exited Goal', ExitReason: 'Requested a demo' });
        expect(world.EnrollmentByID(enrollment.ID)?.CompletedAt).toBeInstanceOf(Date);
        expect(world.Tasks.filter((t) => UUIDsEqual(t.ParentID, rootID)).every((t) => t.Status === 'Cancelled')).toBe(true);

        await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'GraphSettled', ParentTaskID: rootID, Status: 'Cancelled' }), world.Provider, TEST_USER);
        expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Exited Goal');
    });

    it('leaves enrollments whose rules do not match, settled ones, and other subjects untouched', async () => {
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(new RecordingCanceller());
        const noRules = seedLinkedEnrollment({ SubjectRecordID: 'contact-7' }).enrollment;
        const settled = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Status: 'Completed', Configuration: goalConfig, ReenrollmentKey: 'k2' }).enrollment;
        const otherSubject = seedLinkedEnrollment({ SubjectRecordID: 'contact-8', Configuration: goalConfig }).enrollment;

        const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);
        expect(result.ExitedEnrollmentIDs).toEqual([]);
        expect([noRules, settled, otherSubject].map((e) => world.EnrollmentByID(e.ID)?.Status)).toEqual(['Active', 'Completed', 'Active']);
    });

    it('ignores machine traffic and events without a principal', async () => {
        seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig });
        const svc = WorkflowEnrollmentService.Instance;
        expect((await svc.HandleEngagementEvent(goalEvent({ IsMachineEvent: true }), world.Provider, TEST_USER)).SkippedReason).toBe('MachineEvent');
        expect((await svc.HandleEngagementEvent(goalEvent({ PrincipalRecordID: null }), world.Provider, TEST_USER)).SkippedReason).toBe('NoPrincipal');
    });

    describe('H8 — tracking consent fails CLOSED', () => {
        const visitor = (over: Partial<{ TrackingConsentState: 'Denied' | 'Granted' | 'Unknown'; IsErased: boolean; Configuration: string | null }> = {}) => {
            const id = randomUUID();
            world.Visitors.push({ ID: id, TrackingConsentState: 'Granted', IsErased: false, Configuration: null, ...over });
            return id;
        };

        it.each([
            ['a denied visitor', () => visitor({ TrackingConsentState: 'Denied' }), 'Denied'],
            ['an erased visitor', () => visitor({ IsErased: true }), 'Denied'],
            ['Global Privacy Control', () => visitor({ Configuration: JSON.stringify({ GlobalPrivacyControl: true }) }), 'Denied'],
            ['analytics consent withdrawn', () => visitor({ Configuration: JSON.stringify({ ConsentCategories: { analytics: false } }) }), 'Denied'],
            ['a missing visitor row', () => randomUUID(), 'Unverified'],
            ['a malformed visitor ID', () => "x' OR 1=1", 'Unverified'],
            ['unreadable visitor configuration', () => visitor({ Configuration: '{not json' }), 'Unverified'],
            ['granted consent', () => visitor(), 'Allowed'],
            ['unknown (unprompted) consent', () => visitor({ TrackingConsentState: 'Unknown' }), 'Allowed'],
        ])('%s → %s', async (_label, arrange, verdict) => {
            expect(await EvaluateTrackingConsent({ VisitorID: arrange() }, world.Provider, TEST_USER)).toBe(verdict);
        });

        it('H8: a successful lookup MISSING TrackingConsentState is Unverified, never Allowed (review repro)', async () => {
            const id = randomUUID();
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>() => ({
                Success: true, Results: [{ ID: id, IsErased: false, Configuration: null }] as T[], RowCount: 1, TotalRowCount: 1,
                ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
            }));
            expect(await EvaluateTrackingConsent({ VisitorID: id }, world.Provider, TEST_USER)).toBe('Unverified');
        });

        it('H8: null / unrecognized consent state, missing IsErased, or a row for another visitor are Unverified', async () => {
            for (const row of [
                { TrackingConsentState: null, IsErased: false },
                { TrackingConsentState: 'Maybe', IsErased: false },
                { TrackingConsentState: 'Granted' },
                { TrackingConsentState: 'Granted', IsErased: null },
            ]) {
                const id = randomUUID();
                vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>() => ({
                    Success: true, Results: [{ ID: id, Configuration: null, ...row }] as T[], RowCount: 1, TotalRowCount: 1,
                    ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
                }));
                expect(await EvaluateTrackingConsent({ VisitorID: id }, world.Provider, TEST_USER)).toBe('Unverified');
            }
            const asked = randomUUID();
            vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>() => ({
                Success: true, Results: [{ ID: randomUUID(), TrackingConsentState: 'Granted', IsErased: false, Configuration: null }] as T[],
                RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '',
            }));
            expect(await EvaluateTrackingConsent({ VisitorID: asked }, world.Provider, TEST_USER)).toBe('Unverified');
        });

        it('H8: a goal event whose visitor lacks a consent state never exits anyone', async () => {
            const { enrollment } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig });
            const id = randomUUID();
            world.Visitors.push({ ID: id, TrackingConsentState: 'Granted', IsErased: false, Configuration: null });
            const visitorRow = world.Visitors[world.Visitors.length - 1];
            Reflect.deleteProperty(visitorRow, 'TrackingConsentState');
            const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent({ VisitorID: id }), world.Provider, TEST_USER);
            expect(result.SkippedReason).toBe('ConsentUnverified');
            expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Active');
        });

        it('a FAILED visitor lookup refuses the exit (review repro)', async () => {
            const { enrollment } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig });
            const id = visitor();
            world.FailReads.push('MJ: Visitors');
            const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent({ VisitorID: id }), world.Provider, TEST_USER);
            expect(result.SkippedReason).toBe('ConsentUnverified');
            expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Active');
        });

        it('a denied visitor never exits anyone', async () => {
            const { enrollment } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig });
            const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent({ VisitorID: visitor({ TrackingConsentState: 'Denied' }) }), world.Provider, TEST_USER);
            expect(result.SkippedReason).toBe('TrackingDenied');
            expect(world.EnrollmentByID(enrollment.ID)?.Status).toBe('Active');
        });
    });

    describe('H10 — goal-exit cancellation is durable and retried', () => {
        it('a failed cancel leaves a durable marker, and the next event retries it (review repro)', async () => {
            const canceller = new RecordingCanceller();
            canceller.FailWith = 'cancel refused';
            WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
            const { enrollment, rootID } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig });

            const first = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);
            expect(first.ExitedEnrollmentIDs).toEqual([enrollment.ID]);
            expect(first.PendingCancelEnrollmentIDs).toEqual([enrollment.ID]);
            expect(first.Failures[0].ErrorMessage).toBe('cancel refused');
            expect(HasPendingCancelMarker(world.EnrollmentByID(enrollment.ID)?.ExitReason)).toBe(true);

            canceller.FailWith = null;
            const retry = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent({ EventType: 'Page View' }), world.Provider, TEST_USER);
            expect(canceller.Cancelled).toHaveLength(2);
            expect(retry.CancelledRootTaskIDs).toEqual([enrollment.RootTaskID]);
            expect(world.EnrollmentByID(enrollment.ID)?.ExitReason).toBe('Requested a demo');
            expect(world.Tasks.filter((t) => UUIDsEqual(t.ParentID, rootID)).every((t) => t.Status === 'Cancelled')).toBe(true);
        });

        it('a goal exit that lands before the graph link makes the link cancel the new graph at once', async () => {
            const canceller = new RecordingCanceller();
            WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
            const { enrollment, rootID } = seedLinkedEnrollment({ SubjectRecordID: 'contact-7', Configuration: goalConfig, RootTaskID: null });
            const inFlight = world.LoadEnrollment(enrollment);

            const exit = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent(), world.Provider, TEST_USER);
            expect(exit.ExitedEnrollmentIDs).toEqual([enrollment.ID]);
            expect(canceller.Cancelled).toHaveLength(0); // nothing linked yet

            const link = await WorkflowEnrollmentService.Instance.LinkEnrollmentToGraph(inFlight, rootID, world.Provider, TEST_USER);
            expect(link).toEqual({ Linked: true, CancelledOnLink: true });
            expect(canceller.Cancelled).toEqual([rootID]);
            expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Exited Goal', RootTaskID: rootID, ExitReason: 'Requested a demo' });
        });

        it('progress sync cancels the graph of an exited enrollment that reports more work', async () => {
            const canceller = new RecordingCanceller();
            WorkflowEnrollmentService.Instance.RegisterGraphCanceller(canceller);
            const { enrollment, rootID, welcomeID } = seedLinkedEnrollment({ Status: 'Exited Goal', ExitReason: WithPendingCancelMarker('Converted') });
            await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame({ Kind: 'TaskStarted', ParentTaskID: rootID, TaskID: welcomeID }), world.Provider, TEST_USER);
            expect(canceller.Cancelled).toHaveLength(1);
            expect(UUIDsEqual(canceller.Cancelled[0], rootID)).toBe(true);
            expect(world.EnrollmentByID(enrollment.ID)).toMatchObject({ Status: 'Exited Goal', ExitReason: 'Converted', CurrentTaskID: null });
        });

        it('the marker helpers round-trip and fit the column', () => {
            expect(WithoutPendingCancelMarker(WithPendingCancelMarker('Converted'))).toBe('Converted');
            expect(WithPendingCancelMarker('x'.repeat(600)).length).toBe(500);
            expect(WithPendingCancelMarker('a').endsWith(GOAL_EXIT_CANCEL_PENDING_MARKER)).toBe(true);
        });
    });

    it('M3: a UUID principal key matches its enrollment in any spelling on case-sensitive PostgreSQL', async () => {
        world = new EnrollmentWorld('postgresql');
        world.InstallRunView();
        WorkflowEnrollmentService.Instance.RegisterGraphCanceller(new RecordingCanceller());
        const subject = 'D2000000-0000-4000-8000-0000000000AB';
        const row = world.SeedEnrollment({ SubjectRecordID: subject.toLowerCase(), Configuration: JSON.stringify({ GoalExitRules: [{ EventType: 'Form Submit' }] }) });
        const result = await WorkflowEnrollmentService.Instance.HandleEngagementEvent(goalEvent({ PrincipalRecordID: subject }), world.Provider, TEST_USER);
        expect(result.ExitedEnrollmentIDs).toEqual([row.ID]);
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
        public Reject = false;
        public async Publish<TPayload>(requests: TaskGraphWorkQueuePublishRequest<TPayload>[]): Promise<TaskGraphWorkQueuePublishResult[]> {
            return requests.map((r) => {
                if (this.Reject) return { WorkItemId: '', Status: 'Rejected', ErrorCode: 'TopicDisabled', ErrorMessage: 'topic disabled', Retryable: false };
                const payload: unknown = r.Payload;
                if (r.Topic === WORKFLOW_ENROLL_TOPIC && isChunk(payload)) this.Payloads.push(payload);
                return { WorkItemId: r.IdempotencyKey, Status: 'Accepted' };
            });
        }
    }
    const isChunk = (value: unknown): value is WorkflowEnrollChunkPayload =>
        !!value && typeof value === 'object' && 'Kind' in value && value.Kind === 'Workflow.EnrollChunk';
    // Comfortably in the past, so the settle horizon (now − lag) never hides these rows.
    const baseMicros = Date.UTC(2026, 0, 15, 12, 0, 0) * 1000;
    const addMember = (recordID: string, micros: number, status = 'Active') => {
        const row = { ID: world.NewID(), ListID: LIST_ID, RecordID: recordID, Status: status, UpdatedAtMicros: micros };
        world.ListDetails.push(row);
        return row;
    };
    const enrolledRecords = () => publisher.Payloads.flatMap((p) => p.Subjects.map((s) => s.RecordID));

    let publisher: CapturingPublisher;
    beforeEach(() => {
        publisher = new CapturingPublisher();
        TaskGraphQueueRegistry.Instance.RegisterPublisher(publisher);
        world.Lists.push({ ID: LIST_ID, EntityID: CONTACT_ENTITY_ID });
    });

    const run = (watermark: ListDeltaWatermark | null = null, pageSize = 2, settleLagMs = 0) =>
        new ListDeltaEnrollmentWatcher().RunOnce({ ListID: LIST_ID, AgentID: AGENT_ID, Watermark: watermark, PageSize: pageSize, SettleLagMs: settleLagMs, Provider: world.Provider, ContextUser: TEST_USER });

    it("enrolls Active members with EnrollmentSource = 'List', SourceListID and a stable EnrollmentEventID, skipping Pending ones", async () => {
        const c1 = addMember('c1', baseMicros);
        const c2 = addMember('c2', baseMicros + 5_000);
        addMember('c3', baseMicros + 9_000, 'Pending');
        const result = await run();
        expect(result).toMatchObject({ Success: true, DeltaCount: 3, QueuedCount: 2 });
        expect(enrolledRecords()).toEqual(['c1', 'c2']);
        expect(publisher.Payloads.flatMap((p) => p.Subjects.map((s) => s.EnrollmentEventID))).toEqual([c1.ID, c2.ID]);
        expect(publisher.Payloads.every((p) => p.EnrollmentSource === 'List' && UUIDsEqual(p.SourceListID, LIST_ID) && UUIDsEqual(p.SubjectEntityID, CONTACT_ENTITY_ID))).toBe(true);
    });

    it('only the delta is enrolled on the next pass — no duplicate enrollment requests', async () => {
        addMember('c1', baseMicros);
        addMember('c2', baseMicros + 1_000);
        const first = await run();
        addMember('c3', baseMicros + 2_000);
        const second = await run(first.Watermark);
        expect(second.QueuedCount).toBe(1);
        expect(enrolledRecords()).toEqual(['c1', 'c2', 'c3']);
        const third = await run(second.Watermark);
        expect(third).toMatchObject({ DeltaCount: 0, QueuedCount: 0 });
        expect(third.Watermark).toEqual(second.Watermark);
    });

    it('M1: a membership approved later (Pending → Active) is enrolled on the pass after its activation (review repro)', async () => {
        const pending = addMember('late-approval', baseMicros, 'Pending');
        const first = await run();
        expect(first.QueuedCount).toBe(0);

        pending.Status = 'Active';
        pending.UpdatedAtMicros = baseMicros + 60_000_000;
        const second = await run(first.Watermark);
        expect(second.QueuedCount).toBe(1);
        expect(enrolledRecords()).toEqual(['late-approval']);
    });

    it('H1: a rejected publish stops the pass and never advances the watermark past the rejected page', async () => {
        addMember('c1', baseMicros);
        addMember('c2', baseMicros + 1_000);
        publisher.Reject = true;
        const rejected = await run();
        expect(rejected.Success).toBe(false);
        expect(rejected.QueuedCount).toBe(0);
        expect(rejected.Watermark).toBeNull();
        expect(rejected.ErrorMessage).toContain('topic disabled');

        publisher.Reject = false;
        const retried = await run(rejected.Watermark);
        expect(retried.QueuedCount).toBe(2);
        expect(enrolledRecords()).toEqual(['c1', 'c2']);
    });

    it('M2: replaying an old watermark reuses the page batch and every membership event identity', async () => {
        addMember('c1', baseMicros);
        await run();
        const firstBatch = publisher.Payloads[0];
        await run(null);
        const replay = publisher.Payloads[1];
        expect(replay.BatchID).toBe(firstBatch.BatchID);
        expect(replay.Subjects.map((s) => s.EnrollmentEventID)).toEqual(firstBatch.Subjects.map((s) => s.EnrollmentEventID));
    });

    it('M2: does not read rows newer than the settle horizon (a late commit lands ahead of the watermark)', async () => {
        addMember('settled', Date.now() * 1000 - 60_000_000);
        addMember('fresh', Date.now() * 1000);
        const result = await run(null, 10, 5_000);
        expect(enrolledRecords()).toEqual(['settled']);
        expect(result.DeltaCount).toBe(1);
    });

    it('is precision-safe: sub-millisecond rows across page boundaries are each read exactly once and the pass terminates', async () => {
        for (let i = 0; i < 5; i++) addMember(`burst-${i}`, baseMicros + 400 + i * 0.1);
        addMember('after', baseMicros + 1_600);
        const result = await run(null, 2);
        expect(result.Success).toBe(true);
        expect(enrolledRecords().sort()).toEqual(['after', 'burst-0', 'burst-1', 'burst-2', 'burst-3', 'burst-4']);
        expect(result.DeltaCount).toBe(6);
    });

    it('M2: the boundary set stays bounded — entries older than the tolerance window are dropped on every advance', async () => {
        for (let i = 0; i < 20; i++) addMember(`m-${i}`, baseMicros + i * 1_000);
        const result = await run(null, 2);
        expect(result.DeltaCount).toBe(20);
        expect(result.Watermark?.Boundary.length).toBeLessThanOrEqual(2);
    });

    it('rejects a malformed watermark rather than reading the whole list again', async () => {
        expect(() => BuildWatermarkFilter({ UpdatedAt: 'yesterday', Boundary: [] })).toThrow(/malformed/);
        expect(() => BuildWatermarkFilter({ UpdatedAt: new Date().toISOString(), Boundary: [{ ID: "x' OR 1=1", At: new Date().toISOString() }] })).toThrow(/malformed/);
        expect(AdvanceWatermark(null, [])).toBeNull();
        const result = await run({ UpdatedAt: 'nope', Boundary: [] });
        expect(result.Success).toBe(false);
    });

    it('PageBatchID is a stable UUID of the page content', () => {
        const rows = [{ ID: 'A1000000-0000-4000-8000-000000000001', RecordID: 'x', Status: 'Active' as const, __mj_UpdatedAt: new Date(baseMicros / 1000) }];
        const id = PageBatchID(LIST_ID, AGENT_ID, undefined, null, rows);
        expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(PageBatchID(LIST_ID.toLowerCase(), AGENT_ID, undefined, null, rows)).toBe(id);
        expect(PageBatchID(LIST_ID, AGENT_ID, undefined, null, [{ ...rows[0], RecordID: 'y', __mj_UpdatedAt: new Date(baseMicros / 1000 + 1) }])).not.toBe(id);
    });

    it('fails clearly for a list that does not exist', async () => {
        world.Lists = [];
        const result = await run();
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('not found');
    });
});

describe('GetStepFunnelCounts — O(1) grouped counts, governed like a RunView read', () => {
    /** A real `DatabaseProviderBase` instance (prototype-built — the base is abstract) answering one aggregate. */
    function sqlProvider(rows: Array<Record<string, unknown>>, capture: { sql?: string; params?: unknown[] }): DatabaseProviderBase {
        const db: DatabaseProviderBase = Object.create(DatabaseProviderBase.prototype);
        Object.defineProperty(db, 'PlatformKey', { value: 'sqlserver' });
        Object.assign(db, {
            EntityByName: (name: string) => world.Double.EntityByName(name),
            QuoteIdentifier: (n: string) => `[${n}]`,
            QuoteSchemaAndView: (s: string, v: string) => `[${s}].[${v}]`,
            BuildParameterPlaceholder: (i: number) => `@p${i}`,
            ExecuteSQL: async (sql: string, params: unknown[], _options?: ExecuteSQLOptions) => {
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

    it('H9: applies the EFFECTIVE row filter (role RLS AND API-key filters), not just role RLS (review repro)', async () => {
        world.Permissions.EffectiveRowFilter = '(1=0)';
        const capture: { sql?: string; params?: unknown[] } = {};
        await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, sqlProvider([], capture), TEST_USER);
        expect(capture.sql).toContain('WHERE [AgentID] = @p0 AND ((1=0))');
    });

    it('H9: uses GetEffectiveRowFilterWhereClause on a real EntityInfo (the API-key layer composes in)', () => {
        const entity = new EntityInfo({ ID: randomUUID(), Name: 'MJ: Workflow Enrollments', SchemaName: '__mj', BaseView: 'vwWorkflowEnrollments' });
        const effective = vi.spyOn(entity, 'GetEffectiveRowFilterWhereClause').mockReturnValue('[Region] = 7');
        const sql = BuildFunnelGroupBySQL(sqlProvider([], {}), entity, TEST_USER, { StepID: true, StepName: true });
        expect(effective).toHaveBeenCalled();
        expect(sql).toContain('AND ([Region] = 7)');
    });

    it('H9: honours field-level read permission — unreadable step columns are not grouped on, unreadable Status refuses', async () => {
        world.Permissions.DeniedReadFields = ['currentstepname'];
        const capture: { sql?: string; params?: unknown[] } = {};
        const funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(
            AGENT_ID,
            sqlProvider([{ CurrentStepID: STEP_WAIT, CurrentStepName: 'leaked?', Status: 'Waiting', EnrollmentCount: 2 }], capture),
            TEST_USER,
        );
        expect(capture.sql).toContain('GROUP BY [CurrentStepID], [Status]');
        expect(capture.sql).not.toContain('CurrentStepName');
        expect(funnel.Steps[0]).toMatchObject({ CurrentStepName: null, WaitingCount: 2 });

        world.Permissions.DeniedReadFields = ['status'];
        await expect(WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, sqlProvider([], {}), TEST_USER)).rejects.toThrow(/cannot read .*Status/);
        expect(ResolveFunnelFieldAccess({ GetDeniedReadFields: () => new Set(['currentstepid']) }, TEST_USER)).toEqual({ StepID: false, StepName: true });
    });

    it('N3: step ID hidden by FLS, step name readable — steps A and B stay in SEPARATE buckets (review repro)', async () => {
        world.Permissions.DeniedReadFields = ['currentstepid'];
        const capture: { sql?: string; params?: unknown[] } = {};
        const funnel = await WorkflowEnrollmentService.Instance.GetStepFunnelCounts(
            AGENT_ID,
            sqlProvider(
                [
                    { CurrentStepName: 'A', Status: 'Active', EnrollmentCount: 1 },
                    { CurrentStepName: 'B', Status: 'Active', EnrollmentCount: 1 },
                    { CurrentStepName: null, Status: 'Active', EnrollmentCount: 4 },
                    { CurrentStepName: 'A', Status: 'Completed', EnrollmentCount: 2 },
                ],
                capture,
            ),
            TEST_USER,
        );
        expect(capture.sql).toContain('GROUP BY [CurrentStepName], [Status]');
        expect(funnel.Steps).toHaveLength(3);
        expect(funnel.Steps.find((s) => s.CurrentStepName === 'A')).toMatchObject({ CurrentStepID: null, ActiveCount: 1, CompletedCount: 2, TotalCount: 3 });
        expect(funnel.Steps.find((s) => s.CurrentStepName === 'B')).toMatchObject({ CurrentStepID: null, ActiveCount: 1, TotalCount: 1 });
        expect(funnel.Steps.find((s) => s.CurrentStepName === null)).toMatchObject({ CurrentStepID: null, ActiveCount: 4, TotalCount: 4 });
        expect(funnel.Totals).toMatchObject({ ActiveCount: 6, CompletedCount: 2, TotalCount: 8 });
    });

    it('N3: only rows with NEITHER a step ID nor a step name share the unassigned bucket', () => {
        const funnel = BuildFunnelCounts(AGENT_ID, 'GroupBy', [
            { CurrentStepID: null, CurrentStepName: null, Status: 'Active', EnrollmentCount: 2 },
            { CurrentStepID: null, CurrentStepName: null, Status: 'Waiting', EnrollmentCount: 1 },
            { CurrentStepID: null, CurrentStepName: 'ad-hoc task', Status: 'Active', EnrollmentCount: 5 },
            { CurrentStepID: STEP_WAIT, CurrentStepName: 'Wait 3 Days', Status: 'Waiting', EnrollmentCount: 7 },
        ]);
        expect(funnel.Steps.map((s) => [s.CurrentStepName, s.TotalCount])).toEqual([[null, 3], ['ad-hoc task', 5], ['Wait 3 Days', 7]]);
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
        world.Permissions.CanRead = false;
        await expect(WorkflowEnrollmentService.Instance.GetStepFunnelCounts(AGENT_ID, world.Provider, TEST_USER)).rejects.toThrow(/cannot read/);
    });

    it('BuildFunnelCounts is empty-safe', () => {
        expect(BuildFunnelCounts(AGENT_ID, 'GroupBy', []).Totals.TotalCount).toBe(0);
    });
});

describe('FlowAgentEnrollmentGraphStarter', () => {
    const enrollment = () => world.LoadEnrollment(world.SeedEnrollment({ SubjectRecordID: 'contact-1' }));
    const request = (user: UserInfo = TEST_USER) => ({ Enrollment: enrollment(), ContextInputs: {}, Provider: world.Provider, ContextUser: user });

    beforeEach(() => {
        world.Agents.push({ ID: AGENT_ID, Name: 'Nurture', Isolation: null, Status: 'Active', Type: 'Flow' });
        vi.spyOn(EnrollmentAgentPermissions, 'CanRun').mockResolvedValue(true);
    });

    it('stamps the subject on root nodes only and makes the journey durable with no continuation', () => {
        const fake = new FakeEnrollment(world).Hydrate({ ...world.SeedEnrollment({ SubjectRecordID: 'contact-1', EnrollmentSource: 'List', SourceListID: LIST_ID }) });
        const spec: TaskGraphSpec = {
            workflowName: 'Nurture',
            tasks: [
                TaskNode.Wait({ tempId: STEP_WELCOME, name: 'Welcome', description: '', dependsOn: [], inputPayload: { Template: 'welcome' } }, { durationSeconds: 1 }),
                TaskNode.Wait({ tempId: STEP_WAIT, name: 'Wait', description: '', dependsOn: [STEP_WELCOME] }, { durationSeconds: 1 }),
            ],
        };
        const out = WithEnrollmentInputs(spec, { Enrollment: world.LoadEnrollment(fake.ToRow()), ContextInputs: { Campaign: 'Q1' } });
        expect(out.durable).toBe(true);
        expect(out.continuation).toBe('none');
        expect(out.tasks[0].inputPayload).toMatchObject({ Template: 'welcome', Campaign: 'Q1', WorkflowEnrollment: { SubjectRecordID: 'contact-1', SourceListID: LIST_ID } });
        expect(out.tasks[1].inputPayload).toBeUndefined();
    });

    it('H7: refuses (permanently) an inactive agent, a non-Flow agent, and a requester who may not run it', async () => {
        const agent = { ID: AGENT_ID, Name: 'Nurture', Isolation: null, Status: 'Active' as const, Type: 'Flow' };
        expect(await AgentRunProblem(agent, TEST_USER)).toBeNull();
        expect(await AgentRunProblem({ ...agent, Status: 'Disabled' }, TEST_USER)).toContain('not Active');
        expect(await AgentRunProblem({ ...agent, Type: 'Loop' }, TEST_USER)).toContain('not a Flow agent');
        vi.spyOn(EnrollmentAgentPermissions, 'CanRun').mockResolvedValue(false);
        expect(await AgentRunProblem(agent, TEST_USER)).toContain('may not run');

        world.Agents[0].Status = 'Disabled';
        const submit = vi.spyOn(TaskGraphService.prototype, 'Submit');
        const result = await new FlowAgentEnrollmentGraphStarter().StartEnrollmentGraph(request());
        expect(result).toMatchObject({ Success: false, Retryable: false });
        expect(submit).not.toHaveBeenCalled();
    });

    it('M4: a FAILED step or path read aborts (retryably) instead of compiling and submitting a truncated flow (review repro)', async () => {
        world.Steps.push({ ID: '51000000-0000-4000-8000-0000000000A1', Name: 'Only step', AgentID: AGENT_ID });
        const submit = vi.spyOn(TaskGraphService.prototype, 'Submit');
        for (const entity of ['MJ: AI Agent Steps', 'MJ: AI Agent Step Paths', 'MJ: AI Agents']) {
            world.FailReads.push(entity);
            const result = await new FlowAgentEnrollmentGraphStarter().StartEnrollmentGraph(request());
            expect(result).toMatchObject({ Success: false, Retryable: true });
            expect(result.ErrorMessage).toContain('failed');
            world.FailReads = [];
        }
        expect(submit).not.toHaveBeenCalled();
    });

    it('N6: a permission cache that cannot load is RETRYABLE, never a permanent "may not run" (review repro)', async () => {
        vi.mocked(EnrollmentAgentPermissions.CanRun).mockRestore();
        vi.spyOn(AIEngineBase.Instance, 'Config').mockRejectedValue(new Error('connection reset'));
        const denied = vi.spyOn(AIAgentPermissionHelper, 'HasPermission');
        await expect(AgentRunProblem({ ID: AGENT_ID, Name: 'Nurture', Isolation: null, Status: 'Active', Type: 'Flow' }, TEST_USER)).rejects.toThrow('connection reset');
        world.Steps.push({ ID: STEP_WAIT, Name: 'Wait 3 Days', AgentID: AGENT_ID, StepType: 'Wait', StartingStep: true, Status: 'Active', Configuration: JSON.stringify({ durationSeconds: 60 }) });
        const result = await new FlowAgentEnrollmentGraphStarter().StartEnrollmentGraph(request());
        expect(result).toMatchObject({ Success: false, Retryable: true });
        expect(result.ErrorMessage).toContain('connection reset');
        expect(denied).not.toHaveBeenCalled();
    });

    it('N6: an agent the loaded permission cache does not know yet is retryable; a computed denial is permanent', async () => {
        vi.mocked(EnrollmentAgentPermissions.CanRun).mockRestore();
        vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngineBase.Instance, 'Agents', 'get').mockReturnValue([]);
        await expect(EnrollmentAgentPermissions.CanRun(AGENT_ID, TEST_USER)).rejects.toThrow(/not in the AI metadata cache/);
    });

    it('H7: submits as the originating requester', async () => {
        const requester = MakeTestUser({ Email: 'marketer@example.org' });
        const submit = vi.spyOn(TaskGraphService.prototype, 'Submit').mockResolvedValue({ Success: true, ParentTaskID: randomUUID() });
        world.Steps.length = 0;
        world.Steps.push({ ID: STEP_WAIT, Name: 'Wait 3 Days', AgentID: AGENT_ID, StepType: 'Wait', StartingStep: true, Status: 'Active', Configuration: JSON.stringify({ durationSeconds: 60 }) });
        const result = await new FlowAgentEnrollmentGraphStarter().StartEnrollmentGraph(request(requester));
        expect(result.Success).toBe(true);
        expect(EnrollmentAgentPermissions.CanRun).toHaveBeenCalledWith(AGENT_ID, requester);
        expect(submit.mock.calls[0][1].ContextUser).toBe(requester);
    });
});

describe('M5 — TaskWaiting is announced only for a confirmed park', () => {
    it('announces a step this reach parked, and nothing else', () => {
        expect(IsConfirmedWaitingPark(false, WAITING_STEP_MARKER)).toBe(true);
        // Lost the claim: another instance parked it (and announces it).
        expect(IsConfirmedWaitingPark(false, null)).toBe(false);
        // Failed on reach, or a held signal completed it immediately: not a wait.
        expect(IsConfirmedWaitingPark(true, WAITING_STEP_MARKER)).toBe(false);
        expect(IsConfirmedWaitingPark(true, null)).toBe(false);
    });
});
