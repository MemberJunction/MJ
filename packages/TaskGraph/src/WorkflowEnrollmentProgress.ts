/**
 * @fileoverview Keeps `MJ: Workflow Enrollments` in step with the task graph each enrollment runs.
 *
 * Two entry points, one rule set:
 *
 * - {@link WorkflowEnrollmentProgressSync.ApplyFrame} — driven by the dispatcher's observer frames
 *   (`TaskStarted` → Active on that step, `TaskWaiting` / `TaskAwaitingHuman` → Waiting,
 *   `GraphResumed` → Active, `GraphSettled` → Completed / Failed / Cancelled).
 * - {@link WorkflowEnrollmentProgressSync.ReconcileFromGraph} — reads the graph's durable rows and
 *   derives the same state. Run when a graph is first linked (the first frame can land before the
 *   link is saved) and callable any time an enrollment is suspected stale.
 *
 * Only LIVE enrollments (Active / Waiting) are ever loaded, so a goal exit or a manual cancel that
 * already settled an enrollment is never overwritten by a late frame from its cancelled graph.
 *
 * `CurrentStepID` is set only when the task's `Configuration.stepId` names a step of the enrollment's
 * own agent (compiled Flow graphs use the `MJ: AI Agent Steps` ID as the step's stable identity), so
 * the FK can never be pointed at a stranger's step or at an ad-hoc graph's non-UUID tempId.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentStepEntity, MJTaskEntity, MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { HUMAN_TASK_NOTIFIED_MARKER } from './TaskGraphDispatcher';
import { ResolveServiceUser } from './queue-dispatch';
import type { TaskGraphFrame } from './types';
import { ParseStepConfiguration, WAITING_STEP_MARKER } from './waiting-steps';
import { EnrollmentTransitionForFrame, SettledEnrollmentStatus, type EnrollmentFrameTransition } from './workflow-enrollment-policy';
import { LoadLiveEnrollmentsByRoot, SaveEnrollment } from './workflow-enrollment-store';

/**
 * How long a graph found to have NO enrollment is remembered before it is looked up again. Bounds
 * the per-frame lookup cost for the (vast majority of) graphs no journey owns, while a graph linked
 * on another host is still picked up within one window; `GraphSettled` always bypasses it.
 */
const UNLINKED_GRAPH_RECHECK_MS = 30_000;

/** `CurrentStepName` column width (NVARCHAR(200)). */
const MAX_STEP_NAME_LENGTH = 200;

/** What a task resolves to for display on an enrollment. */
export interface ResolvedTaskStep {
    TaskID: string;
    TaskName: string | null;
    StepID: string | null;
    StepName: string | null;
    StepAgentID: string | null;
}

type StepRow = Pick<MJAIAgentStepEntity, 'ID' | 'Name' | 'AgentID'>;
type GraphTaskRow = Pick<MJTaskEntity, 'ID' | 'Name' | 'Status' | 'ClaimedBy' | 'Configuration' | 'StartedAt'>;

/** Applies task-graph progress onto the enrollments that own the graph. */
export class WorkflowEnrollmentProgressSync {
    private stepCache = new UUIDMap<StepRow | null>();
    private unlinkedGraphs = new UUIDMap<number>();
    private lastUnlinkedSweepMs = 0;

    /** Forgets cached step lookups and unlinked-graph memory (test isolation, metadata reload). */
    public ResetState(): void {
        this.stepCache.Clear();
        this.unlinkedGraphs.Clear();
    }

    /** Records that `rootTaskID` now has an enrollment, so its frames are never skipped. */
    public MarkLinked(rootTaskID: string): void {
        this.unlinkedGraphs.Delete(rootTaskID);
    }

    /**
     * Applies one dispatcher frame. Returns how many enrollments changed.
     * Never throws for a missing enrollment — most graphs have none.
     */
    public async ApplyFrame(frame: TaskGraphFrame, provider: IMetadataProvider, contextUser: UserInfo): Promise<number> {
        const transition = EnrollmentTransitionForFrame(frame);
        if (!transition || !IsValidUUID(frame.ParentTaskID)) return 0;
        if (transition.Kind !== 'Settled' && this.isKnownUnlinked(frame.ParentTaskID)) return 0;

        const serviceUser = ResolveServiceUser(contextUser);
        const enrollments = await LoadLiveEnrollmentsByRoot(provider, serviceUser, frame.ParentTaskID);
        if (enrollments.length === 0) {
            if (transition.Kind === 'Settled') this.unlinkedGraphs.Delete(frame.ParentTaskID);
            else this.rememberUnlinked(frame.ParentTaskID);
            return 0;
        }
        if (transition.Kind === 'Settled') this.unlinkedGraphs.Delete(frame.ParentTaskID);
        const step = transition.Kind === 'Step' ? await this.resolveTaskStep(provider, serviceUser, transition.TaskID, transition.TaskName) : null;
        return this.applyAndSave(enrollments, transition, step);
    }

    /**
     * Derives an enrollment's state from its graph's durable rows and saves any difference.
     * Returns `true` when the enrollment changed.
     */
    public async ReconcileFromGraph(enrollment: MJWorkflowEnrollmentEntity, provider: IMetadataProvider, contextUser: UserInfo): Promise<boolean> {
        if (!enrollment.RootTaskID || (enrollment.Status !== 'Active' && enrollment.Status !== 'Waiting')) return false;
        const serviceUser = ResolveServiceUser(contextUser);
        const rows = await this.loadGraphRows(provider, serviceUser, enrollment.RootTaskID);
        const root = rows.find((r) => UUIDsEqual(r.ID, enrollment.RootTaskID));
        const transition = this.transitionFromRows(root, rows.filter((r) => r !== root));
        if (!transition) return false;
        const step = transition.Kind === 'Step' ? await this.resolveTaskStep(provider, serviceUser, transition.TaskID, transition.TaskName) : null;
        return (await this.applyAndSave([enrollment], transition, step)) > 0;
    }

    private async applyAndSave(
        enrollments: MJWorkflowEnrollmentEntity[],
        transition: EnrollmentFrameTransition,
        step: ResolvedTaskStep | null,
    ): Promise<number> {
        let updated = 0;
        for (const enrollment of enrollments) {
            if (!ApplyEnrollmentTransition(enrollment, transition, step)) continue;
            const saved = await SaveEnrollment(enrollment);
            if (saved.Success) updated++;
            else LogError(`[WorkflowEnrollmentProgress] Could not save enrollment ${enrollment.ID}: ${saved.ErrorMessage}`);
        }
        return updated;
    }

    /** The transition a graph's current rows imply: settled root, a running task, or a parked one. */
    private transitionFromRows(root: GraphTaskRow | undefined, children: GraphTaskRow[]): EnrollmentFrameTransition | null {
        if (root && (root.Status === 'Complete' || root.Status === 'Failed' || root.Status === 'Cancelled')) {
            return { Kind: 'Settled', Status: SettledEnrollmentStatus(root.Status) };
        }
        const running = children
            .filter((c) => c.Status === 'In Progress')
            .sort((a, b) => startedMs(b) - startedMs(a))[0];
        if (running) return { Kind: 'Step', Status: 'Active', TaskID: running.ID, TaskName: running.Name };
        const parked = children.find(
            (c) => c.Status === 'Pending' && (c.ClaimedBy === WAITING_STEP_MARKER || c.ClaimedBy === HUMAN_TASK_NOTIFIED_MARKER),
        );
        return parked ? { Kind: 'Step', Status: 'Waiting', TaskID: parked.ID, TaskName: parked.Name } : null;
    }

    private async loadGraphRows(provider: IMetadataProvider, user: UserInfo, rootTaskID: string): Promise<GraphTaskRow[]> {
        const result = await RunView.FromMetadataProvider(provider).RunView<GraphTaskRow>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ID='${rootTaskID}' OR (ParentID='${rootTaskID}' AND Status IN ('In Progress','Pending'))`,
                Fields: ['ID', 'Name', 'Status', 'ClaimedBy', 'Configuration', 'StartedAt'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!result.Success) throw new Error(`Loading graph ${rootTaskID} failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    /** Resolves a task to its Flow step (when it has one) — cached per step, one task read per call. */
    private async resolveTaskStep(provider: IMetadataProvider, user: UserInfo, taskID: string, frameTaskName: string | null): Promise<ResolvedTaskStep> {
        if (!IsValidUUID(taskID)) {
            return { TaskID: taskID, TaskName: frameTaskName, StepID: null, StepName: null, StepAgentID: null };
        }
        const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJTaskEntity, 'ID' | 'Name' | 'Configuration'>>(
            { EntityName: 'MJ: Tasks', ExtraFilter: `ID='${taskID}'`, Fields: ['ID', 'Name', 'Configuration'], ResultType: 'simple', BypassCache: true },
            user,
        );
        const task = result.Success ? result.Results?.[0] : undefined;
        const stepID = ParseStepConfiguration(task?.Configuration).stepId;
        const step = stepID && IsValidUUID(stepID) ? await this.loadStep(provider, user, stepID) : null;
        return {
            TaskID: taskID,
            TaskName: task?.Name ?? frameTaskName,
            StepID: step?.ID ?? null,
            StepName: step?.Name ?? null,
            StepAgentID: step?.AgentID ?? null,
        };
    }

    private async loadStep(provider: IMetadataProvider, user: UserInfo, stepID: string): Promise<StepRow | null> {
        if (this.stepCache.Has(stepID)) return this.stepCache.Get(stepID) ?? null;
        const result = await RunView.FromMetadataProvider(provider).RunView<StepRow>(
            { EntityName: 'MJ: AI Agent Steps', ExtraFilter: `ID='${stepID}'`, Fields: ['ID', 'Name', 'AgentID'], ResultType: 'simple' },
            user,
        );
        const row = result.Success ? (result.Results?.[0] ?? null) : null;
        if (result.Success) this.stepCache.Set(stepID, row);
        return row;
    }

    private isKnownUnlinked(rootTaskID: string): boolean {
        const until = this.unlinkedGraphs.Get(rootTaskID);
        return until !== undefined && until > Date.now();
    }

    /** Remembers an unlinked graph; expired memories are swept at most once per window. */
    private rememberUnlinked(rootTaskID: string): void {
        const now = Date.now();
        if (now - this.lastUnlinkedSweepMs >= UNLINKED_GRAPH_RECHECK_MS) {
            for (const [id, until] of this.unlinkedGraphs) {
                if (until <= now) this.unlinkedGraphs.Delete(id);
            }
            this.lastUnlinkedSweepMs = now;
        }
        this.unlinkedGraphs.Set(rootTaskID, now + UNLINKED_GRAPH_RECHECK_MS);
    }
}

function startedMs(row: GraphTaskRow): number {
    const value = row.StartedAt;
    if (!value) return 0;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : 0;
}

/**
 * Applies a transition to one enrollment in memory. Returns `true` when anything changed.
 * Exported for unit tests of the mapping rules.
 */
export function ApplyEnrollmentTransition(
    enrollment: MJWorkflowEnrollmentEntity,
    transition: EnrollmentFrameTransition,
    step: ResolvedTaskStep | null,
): boolean {
    if (enrollment.Status !== 'Active' && enrollment.Status !== 'Waiting') return false;
    switch (transition.Kind) {
        case 'Step': {
            const ownStep = step?.StepID && UUIDsEqual(step.StepAgentID, enrollment.AgentID) ? step : null;
            enrollment.Status = transition.Status;
            enrollment.CurrentTaskID = transition.TaskID;
            enrollment.CurrentStepID = ownStep?.StepID ?? null;
            enrollment.CurrentStepName = truncate(ownStep?.StepName ?? step?.TaskName ?? transition.TaskName);
            break;
        }
        case 'Resumed':
            if (enrollment.Status === 'Waiting') enrollment.Status = 'Active';
            break;
        case 'Settled':
            enrollment.Status = transition.Status;
            enrollment.CompletedAt = enrollment.CompletedAt ?? new Date();
            if (transition.Status !== 'Completed' && !enrollment.ExitReason) {
                enrollment.ExitReason = `Workflow ${transition.Status === 'Failed' ? 'failed' : 'was cancelled'}.`;
            }
            break;
    }
    return enrollment.Dirty;
}

function truncate(value: string | null | undefined): string | null {
    if (!value) return null;
    return value.length > MAX_STEP_NAME_LENGTH ? value.slice(0, MAX_STEP_NAME_LENGTH) : value;
}
