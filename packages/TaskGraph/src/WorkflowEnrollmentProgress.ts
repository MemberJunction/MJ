/**
 * @fileoverview Keeps `MJ: Workflow Enrollments` in step with the task graph each enrollment runs.
 *
 * Three entry points, one rule set:
 *
 * - {@link WorkflowEnrollmentProgressSync.ApplyFrame} — driven by the dispatcher's observer frames
 *   (`TaskStarted` → Active on that step, `TaskWaiting` / `TaskAwaitingHuman` → Waiting,
 *   `GraphResumed` → re-derived from the graph's rows, `GraphSettled` → Completed / Failed / Cancelled).
 * - {@link WorkflowEnrollmentProgressSync.ReconcileFromGraph} — reads the graph's durable rows and
 *   derives the same state. Run when a graph is first linked (the first frame can land before the
 *   link is saved) and callable any time an enrollment is suspected stale.
 * - {@link WorkflowEnrollmentProgressSync.ReconcileLiveEnrollments} — the durable backstop for
 *   frames that were dropped (a host died mid-apply) or whose save failed: re-derives every live,
 *   linked enrollment from its graph, AND retries every outstanding goal-exit cancellation
 *   ({@link WorkflowEnrollmentProgressSync.ReconcilePendingGoalCancellations}) — independently of any
 *   new event or frame, so a cancel that failed on an idle graph (parked on a long Wait) is still
 *   retried until it is confirmed.
 *
 * **A frame is only as good as the durable rows behind it.** Frames can arrive out of order (a
 * delayed `TaskWaiting` for task A after task B already started). Under the enrollment lock a `Step`
 * frame is checked against the graph's durable task rows: it is applied only while its task is still
 * the graph's current work (running / parked, not finished, not superseded by a newer running task);
 * otherwise the enrollment is re-derived from the rows instead. And when the graph SETTLES, the
 * enrollment's final step is taken from the graph's last-active task, so a stale or missing
 * `CurrentStepID` never becomes the permanent funnel attribution.
 *
 * **Every write is conditional on CURRENT durable state.** Each enrollment is re-read under its
 * enrollment lock (see `workflow-enrollment-lock.ts`) immediately before the write, and only a row
 * that is still live is changed. A stale `Active` frame therefore cannot overwrite an `Exited Goal`
 * or `Cancelled` that another host, a goal exit, or a link reconcile wrote after this frame's
 * reader looked — the lock is shared by every writer of the row, on every host.
 *
 * **No negative caching.** Every frame looks its owner up. A "this graph has no enrollment" memory
 * is process-local, so a graph linked on host A after host B remembered it as unlinked had its
 * frames silently discarded on host B; the per-frame lookup is one indexed read, and correctness
 * across hosts is worth it.
 *
 * **A running graph of an exited enrollment is cancelled.** If a frame reports more work on a graph
 * whose enrollment already exited (its goal-exit cancel failed, or raced the link), the graph is
 * cancelled on the spot — the durable cancel intent is retried by the work itself.
 *
 * `CurrentStepID` is set only when the task's `Configuration.stepId` names a step of the enrollment's
 * own agent (compiled Flow graphs use the `MJ: AI Agent Steps` ID as the step's stable identity), so
 * the FK can never be pointed at a stranger's step or at an ad-hoc graph's non-UUID tempId.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import type { MJAIAgentStepEntity, MJTaskEntity, MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, NormalizeUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { HUMAN_TASK_NOTIFIED_MARKER } from './TaskGraphDispatcher';
import { ResolveServiceUser } from './queue-dispatch';
import type { TaskGraphFrame } from './types';
import { ParseStepConfiguration, WAITING_STEP_MARKER } from './waiting-steps';
import {
    CancelExitedEnrollmentGraphHeld,
    EXITED_ENROLLMENT_STATUSES,
    HasPendingCancelMarker,
    IsExitedEnrollmentStatus,
    TaskGraphServiceEnrollmentCanceller,
    WithoutPendingCancelMarker,
} from './WorkflowEnrollmentGoalExit';
import { EnrollmentRowLockResource, RunUnderEnrollmentLock } from './workflow-enrollment-lock';
import { EnrollmentTransitionForFrame, IsLiveEnrollmentStatus, SettledEnrollmentStatus, type EnrollmentFrameTransition } from './workflow-enrollment-policy';
import { GOAL_EXIT_CANCEL_PENDING_MARKER } from './workflow-enrollment-types';
import { ReloadEnrollment, SaveEnrollment, WORKFLOW_ENROLLMENTS_ENTITY } from './workflow-enrollment-store';
import { LIVE_ENROLLMENT_STATUSES, type WorkflowEnrollmentGraphCanceller } from './workflow-enrollment-types';

/** `CurrentStepName` column width (NVARCHAR(200)). */
const MAX_STEP_NAME_LENGTH = 200;

/**
 * How long a resolved step (name, owning agent) is trusted before it is read again. A step rename
 * shows on enrollments within one minute, while a busy dispatcher still reads each step at most
 * once a minute instead of once per frame.
 */
export const STEP_CACHE_TTL_MS = 60_000;

/** Enrollments read per page by {@link WorkflowEnrollmentProgressSync.ReconcileLiveEnrollments}. */
const RECONCILE_PAGE_SIZE = 500;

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
type SettledTaskRow = Pick<MJTaskEntity, 'ID' | 'Name' | 'Status' | 'StartedAt' | 'CompletedAt'>;
type StepTransition = Extract<EnrollmentFrameTransition, { Kind: 'Step' }>;
type SettledTransition = Extract<EnrollmentFrameTransition, { Kind: 'Settled' }>;
type CachedStep = { Row: StepRow | null; ExpiresAtMs: number };

/** Applies task-graph progress onto the enrollments that own the graph. */
export class WorkflowEnrollmentProgressSync {
    /** Step cache, scoped per provider (a different database is a different cache) and per reader. */
    private stepCaches = new WeakMap<IMetadataProvider, Map<string, UUIDMap<CachedStep>>>();

    public constructor(
        private readonly resolveCanceller: () => WorkflowEnrollmentGraphCanceller = () => new TaskGraphServiceEnrollmentCanceller(),
        private readonly now: () => number = () => Date.now(),
    ) {}

    /** Forgets cached step lookups (test isolation, metadata reload). */
    public ResetState(): void {
        this.stepCaches = new WeakMap();
    }

    /**
     * Applies one dispatcher frame. Returns how many enrollments changed.
     * Never throws for a missing enrollment — most graphs have none.
     */
    public async ApplyFrame(frame: TaskGraphFrame, provider: IMetadataProvider, contextUser: UserInfo): Promise<number> {
        const transition = EnrollmentTransitionForFrame(frame);
        if (!transition || !IsValidUUID(frame.ParentTaskID)) return 0;
        const serviceUser = ResolveServiceUser(contextUser);
        const owners = await this.loadOwners(provider, serviceUser, frame.ParentTaskID);
        if (owners.length === 0) return 0;
        const step = transition.Kind === 'Step' ? await this.resolveTaskStep(provider, serviceUser, transition.TaskID, transition.TaskName) : null;
        let updated = 0;
        for (const owner of owners) {
            try {
                if (await this.applyToOne(owner.ID, frame.ParentTaskID, transition, step, provider, serviceUser)) updated++;
            } catch (e) {
                LogError(`[WorkflowEnrollmentProgress] ${frame.Kind} not applied to enrollment ${owner.ID}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return updated;
    }

    /**
     * Derives an enrollment's state from its graph's durable rows and saves any difference, under the
     * enrollment lock against a fresh read. Returns `true` when the enrollment changed.
     */
    public async ReconcileFromGraph(enrollment: Pick<MJWorkflowEnrollmentEntity, 'ID'>, provider: IMetadataProvider, contextUser: UserInfo): Promise<boolean> {
        const serviceUser = ResolveServiceUser(contextUser);
        return RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollment.ID), async () => {
            const current = await ReloadEnrollment(provider, serviceUser, enrollment.ID);
            return current ? this.ReconcileHeld(current, provider, serviceUser) : false;
        });
    }

    /**
     * {@link ReconcileFromGraph} for a caller that ALREADY holds the enrollment lock and passes a
     * fresh copy of the row (graph linking). Never takes the lock itself.
     */
    public async ReconcileHeld(enrollment: MJWorkflowEnrollmentEntity, provider: IMetadataProvider, serviceUser: UserInfo, onResume = false): Promise<boolean> {
        if (!enrollment.RootTaskID || !IsLiveEnrollmentStatus(enrollment.Status)) return false;
        const rows = await this.loadGraphRows(provider, serviceUser, enrollment.RootTaskID);
        const root = rows.find((r) => UUIDsEqual(r.ID, enrollment.RootTaskID));
        const derived = this.transitionFromRows(root, rows.filter((r) => r !== root));
        // A resumed graph with nothing running and nothing parked is about to run — it is Active.
        const transition: EnrollmentFrameTransition | null = derived ?? (onResume ? { Kind: 'Resumed' } : null);
        if (!transition) return false;
        if (transition.Kind === 'Settled') return this.settleHeld(enrollment, transition, provider, serviceUser);
        const step = transition.Kind === 'Step' ? await this.resolveTaskStep(provider, serviceUser, transition.TaskID, transition.TaskName) : null;
        return this.saveTransition(enrollment, transition, step);
    }

    /**
     * Cancels the graph of an enrollment that is no longer live, for a caller that ALREADY holds the
     * enrollment lock (graph linking after a goal exit won the race).
     */
    public async CancelGraphOfSettledEnrollment(enrollment: MJWorkflowEnrollmentEntity, provider: IMetadataProvider, serviceUser: UserInfo): Promise<void> {
        if (!IsExitedEnrollmentStatus(enrollment.Status)) return;
        const cancelled = await CancelExitedEnrollmentGraphHeld(enrollment, this.resolveCanceller(), provider, serviceUser);
        if (!cancelled.Cancelled) {
            LogError(`[WorkflowEnrollmentProgress] Graph ${enrollment.RootTaskID} of exited enrollment ${enrollment.ID} could not be cancelled yet: ${cancelled.ErrorMessage}`);
        }
    }

    /**
     * Re-derives every live, linked enrollment (optionally of one agent) from its graph — the durable
     * backstop for dropped frames and failed progress saves. Keyset-paged, so it covers any volume.
     * Returns how many enrollments changed.
     */
    public async ReconcileLiveEnrollments(provider: IMetadataProvider, contextUser: UserInfo, agentID?: string): Promise<number> {
        const live = await this.reconcileLiveOnly(provider, contextUser, agentID);
        const cancelled = await this.ReconcilePendingGoalCancellations(provider, contextUser, agentID);
        return live + cancelled;
    }

    /**
     * Retries the graph cancellation of every EXITED enrollment still carrying the pending-cancel
     * marker (see `GOAL_EXIT_CANCEL_PENDING_MARKER`) — the independent recovery for a goal-exit cancel
     * that failed. Nothing else has to happen first: no new engagement event, no graph frame. Each
     * row is re-read under its enrollment lock; the marker is cleared only once the cancel is
     * CONFIRMED. Keyset-paged. Returns how many cancellations were confirmed.
     */
    public async ReconcilePendingGoalCancellations(provider: IMetadataProvider, contextUser: UserInfo, agentID?: string): Promise<number> {
        const serviceUser = ResolveServiceUser(contextUser);
        const statusList = EXITED_ENROLLMENT_STATUSES.map((s) => `'${s}'`).join(',');
        const agentFilter = agentID && IsValidUUID(agentID) ? ` AND AgentID='${agentID}'` : '';
        const markerFilter = ` AND ExitReason LIKE '%${EscapeSQLString(GOAL_EXIT_CANCEL_PENDING_MARKER)}'`;
        let afterID: string | null = null;
        let confirmed = 0;
        for (;;) {
            const keyset: string = afterID ? ` AND ID > '${EscapeSQLString(afterID)}'` : '';
            const page = await RunView.FromMetadataProvider(provider).RunView<Pick<MJWorkflowEnrollmentEntity, 'ID' | 'RootTaskID'>>(
                {
                    EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
                    ExtraFilter: `Status IN (${statusList}) AND RootTaskID IS NOT NULL${markerFilter}${agentFilter}${keyset}`,
                    OrderBy: 'ID ASC',
                    Fields: ['ID', 'RootTaskID'],
                    MaxRows: RECONCILE_PAGE_SIZE,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                serviceUser,
            );
            if (!page.Success) throw new Error(`Reading enrollments with outstanding cancellations failed: ${page.ErrorMessage}`);
            const rows = page.Results ?? [];
            for (const row of rows) {
                try {
                    if (await this.retryPendingCancellation(row.ID, provider, serviceUser)) confirmed++;
                } catch (e) {
                    LogError(`[WorkflowEnrollmentProgress] Cancel retry for enrollment ${row.ID} failed: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
            if (rows.length < RECONCILE_PAGE_SIZE) return confirmed;
            afterID = rows[rows.length - 1].ID;
        }
    }

    /** One outstanding cancellation: lock, re-read, re-check, cancel, clear the marker on confirmation. */
    private async retryPendingCancellation(enrollmentID: string, provider: IMetadataProvider, serviceUser: UserInfo): Promise<boolean> {
        return RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollmentID), async () => {
            const current = await ReloadEnrollment(provider, serviceUser, enrollmentID);
            if (!current || !current.RootTaskID || !IsExitedEnrollmentStatus(current.Status) || !HasPendingCancelMarker(current.ExitReason)) return false;
            const cancelled = await CancelExitedEnrollmentGraphHeld(current, this.resolveCanceller(), provider, serviceUser);
            if (!cancelled.Cancelled) {
                LogError(`[WorkflowEnrollmentProgress] Graph ${current.RootTaskID} of exited enrollment ${current.ID} still not cancelled: ${cancelled.ErrorMessage}`);
                return false;
            }
            return true;
        });
    }

    /** The live-enrollment half of {@link ReconcileLiveEnrollments}. */
    private async reconcileLiveOnly(provider: IMetadataProvider, contextUser: UserInfo, agentID?: string): Promise<number> {
        const serviceUser = ResolveServiceUser(contextUser);
        const statusList = LIVE_ENROLLMENT_STATUSES.map((s) => `'${s}'`).join(',');
        const agentFilter = agentID && IsValidUUID(agentID) ? ` AND AgentID='${agentID}'` : '';
        let afterID: string | null = null;
        let changed = 0;
        for (;;) {
            const keyset: string = afterID ? ` AND ID > '${EscapeSQLString(afterID)}'` : '';
            const page = await RunView.FromMetadataProvider(provider).RunView<Pick<MJWorkflowEnrollmentEntity, 'ID' | 'RootTaskID'>>(
                {
                    EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
                    ExtraFilter: `Status IN (${statusList})${agentFilter}${keyset}`,
                    OrderBy: 'ID ASC',
                    Fields: ['ID', 'RootTaskID'],
                    MaxRows: RECONCILE_PAGE_SIZE,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                serviceUser,
            );
            if (!page.Success) throw new Error(`Reading live enrollments failed: ${page.ErrorMessage}`);
            const rows = page.Results ?? [];
            for (const row of rows.filter((r) => !!r.RootTaskID)) {
                try {
                    if (await this.ReconcileFromGraph(row, provider, serviceUser)) changed++;
                } catch (e) {
                    LogError(`[WorkflowEnrollmentProgress] Reconcile of enrollment ${row.ID} failed: ${e instanceof Error ? e.message : String(e)}`);
                }
            }
            if (rows.length < RECONCILE_PAGE_SIZE) return changed;
            afterID = rows[rows.length - 1].ID;
        }
    }

    /** The enrollments that own a graph — live ones, plus exited ones whose graph must stop. */
    private async loadOwners(provider: IMetadataProvider, user: UserInfo, rootTaskID: string): Promise<Array<Pick<MJWorkflowEnrollmentEntity, 'ID'>>> {
        const statuses = [...LIVE_ENROLLMENT_STATUSES, ...EXITED_ENROLLMENT_STATUSES].map((s) => `'${s}'`).join(',');
        const result = await RunView.FromMetadataProvider(provider).RunView<Pick<MJWorkflowEnrollmentEntity, 'ID'>>(
            {
                EntityName: WORKFLOW_ENROLLMENTS_ENTITY,
                ExtraFilter: `RootTaskID='${rootTaskID}' AND Status IN (${statuses})`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!result.Success) throw new Error(`Loading enrollments of graph ${rootTaskID} failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    /** One frame onto one enrollment: lock, re-read, re-check, write. */
    private async applyToOne(
        enrollmentID: string,
        rootTaskID: string,
        transition: EnrollmentFrameTransition,
        step: ResolvedTaskStep | null,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
    ): Promise<boolean> {
        return RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollmentID), async () => {
            const current = await ReloadEnrollment(provider, serviceUser, enrollmentID);
            if (!current || !UUIDsEqual(current.RootTaskID, rootTaskID)) return false;
            if (IsExitedEnrollmentStatus(current.Status)) {
                await this.onFrameForExitedEnrollment(current, transition, provider, serviceUser);
                return false;
            }
            if (!IsLiveEnrollmentStatus(current.Status)) return false;
            if (transition.Kind === 'Resumed') return this.ReconcileHeld(current, provider, serviceUser, true);
            if (transition.Kind === 'Settled') return this.settleHeld(current, transition, provider, serviceUser);
            return this.applyStepFrameHeld(current, transition, step, provider, serviceUser);
        });
    }

    /**
     * A `Step` frame, validated against the graph's DURABLE rows (caller holds the enrollment lock).
     * Applied only while its task is still the graph's current work; a stale / superseded frame
     * re-derives the enrollment from the rows instead, so a delayed frame never moves it backwards.
     */
    private async applyStepFrameHeld(
        current: MJWorkflowEnrollmentEntity,
        transition: StepTransition,
        step: ResolvedTaskStep | null,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
    ): Promise<boolean> {
        if (!current.RootTaskID) return false;
        const rows = await this.loadGraphRows(provider, serviceUser, current.RootTaskID);
        const root = rows.find((r) => UUIDsEqual(r.ID, current.RootTaskID));
        const children = rows.filter((r) => r !== root);
        if (IsStepFrameCurrent(transition, children)) return this.saveTransition(current, transition, step);
        const derived = this.transitionFromRows(root, children);
        if (!derived) return false;
        if (derived.Kind === 'Settled') return this.settleHeld(current, derived, provider, serviceUser);
        const derivedStep = derived.Kind === 'Step' ? await this.resolveTaskStep(provider, serviceUser, derived.TaskID, derived.TaskName) : null;
        return this.saveTransition(current, derived, derivedStep);
    }

    /**
     * Settles an enrollment (caller holds the enrollment lock), first pointing it at the graph's
     * LAST-ACTIVE task — the step the journey actually ended on — when its current step is missing or
     * stale (an out-of-order frame, a dropped frame, a failed save).
     */
    private async settleHeld(current: MJWorkflowEnrollmentEntity, transition: SettledTransition, provider: IMetadataProvider, serviceUser: UserInfo): Promise<boolean> {
        if (!IsLiveEnrollmentStatus(current.Status)) return false;
        if (current.RootTaskID) {
            const last = LastActiveTask(await this.loadAllChildren(provider, serviceUser, current.RootTaskID));
            if (last && !UUIDsEqual(last.ID, current.CurrentTaskID)) {
                const step = await this.resolveTaskStep(provider, serviceUser, last.ID, last.Name);
                ApplyEnrollmentTransition(current, { Kind: 'Step', Status: 'Active', TaskID: last.ID, TaskName: last.Name }, step);
            }
        }
        return this.saveTransition(current, transition, null);
    }

    /** Every child task of a graph, any status — the input to settle-time step attribution. */
    private async loadAllChildren(provider: IMetadataProvider, user: UserInfo, rootTaskID: string): Promise<SettledTaskRow[]> {
        const result = await RunView.FromMetadataProvider(provider).RunView<SettledTaskRow>(
            {
                EntityName: 'MJ: Tasks',
                ExtraFilter: `ParentID='${rootTaskID}'`,
                Fields: ['ID', 'Name', 'Status', 'StartedAt', 'CompletedAt'],
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!result.Success) throw new Error(`Loading the tasks of graph ${rootTaskID} failed: ${result.ErrorMessage}`);
        return result.Results ?? [];
    }

    /**
     * An exited enrollment's graph reported something. More work → its cancellation is outstanding
     * (or raced), so cancel now. Settled `Cancelled` → the outstanding cancel has taken effect.
     */
    private async onFrameForExitedEnrollment(
        current: MJWorkflowEnrollmentEntity,
        transition: EnrollmentFrameTransition,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
    ): Promise<void> {
        if (transition.Kind !== 'Settled') {
            await this.CancelGraphOfSettledEnrollment(current, provider, serviceUser);
            return;
        }
        if (transition.Status === 'Cancelled' && HasPendingCancelMarker(current.ExitReason)) {
            current.ExitReason = WithoutPendingCancelMarker(current.ExitReason);
            const saved = await SaveEnrollment(current);
            if (!saved.Success) LogError(`[WorkflowEnrollmentProgress] Could not clear cancel marker on ${current.ID}: ${saved.ErrorMessage}`);
        }
    }

    private async saveTransition(enrollment: MJWorkflowEnrollmentEntity, transition: EnrollmentFrameTransition, step: ResolvedTaskStep | null): Promise<boolean> {
        if (!ApplyEnrollmentTransition(enrollment, transition, step)) return false;
        const saved = await SaveEnrollment(enrollment);
        if (saved.Success) return true;
        // Not lost: ReconcileLiveEnrollments re-derives this enrollment from its graph's rows.
        LogError(`[WorkflowEnrollmentProgress] Could not save enrollment ${enrollment.ID}: ${saved.ErrorMessage}`);
        return false;
    }

    /** The transition a graph's current rows imply: settled root, a running task, or a parked one. */
    private transitionFromRows(root: GraphTaskRow | undefined, children: GraphTaskRow[]): EnrollmentFrameTransition | null {
        if (root && (root.Status === 'Complete' || root.Status === 'Failed' || root.Status === 'Cancelled')) {
            return { Kind: 'Settled', Status: SettledEnrollmentStatus(root.Status) };
        }
        const current = SelectCurrentTask(children);
        if (!current) return null;
        return { Kind: 'Step', Status: current.Status === 'In Progress' ? 'Active' : 'Waiting', TaskID: current.ID, TaskName: current.Name };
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
        if (!result.Success) throw new Error(`Loading task ${taskID} failed: ${result.ErrorMessage}`);
        const task = result.Results?.[0];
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
        const cache = this.stepCacheFor(provider, user);
        const cached = cache.Get(stepID);
        const nowMs = this.now();
        if (cached && cached.ExpiresAtMs > nowMs) return cached.Row;
        const result = await RunView.FromMetadataProvider(provider).RunView<StepRow>(
            { EntityName: 'MJ: AI Agent Steps', ExtraFilter: `ID='${stepID}'`, Fields: ['ID', 'Name', 'AgentID'], ResultType: 'simple', BypassCache: true },
            user,
        );
        if (!result.Success) throw new Error(`Loading step ${stepID} failed: ${result.ErrorMessage}`);
        const row = result.Results?.[0] ?? null;
        cache.Set(stepID, { Row: row, ExpiresAtMs: nowMs + STEP_CACHE_TTL_MS });
        return row;
    }

    private stepCacheFor(provider: IMetadataProvider, user: UserInfo): UUIDMap<CachedStep> {
        let byUser = this.stepCaches.get(provider);
        if (!byUser) {
            byUser = new Map();
            this.stepCaches.set(provider, byUser);
        }
        const userKey = user.ID ?? '';
        let cache = byUser.get(userKey);
        if (!cache) {
            cache = new UUIDMap<CachedStep>();
            byUser.set(userKey, cache);
        }
        return cache;
    }
}

function startedMs(row: Pick<GraphTaskRow, 'StartedAt'>): number {
    return timeMs(row.StartedAt);
}

function timeMs(value: Date | string | null | undefined): number {
    if (!value) return 0;
    const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
    return Number.isFinite(ms) ? ms : 0;
}

/** Whether a durable task row is parked (`Pending` + a waiting / human-notified marker). */
function isParked(row: Pick<GraphTaskRow, 'Status' | 'ClaimedBy'>): boolean {
    return row.Status === 'Pending' && (row.ClaimedBy === WAITING_STEP_MARKER || row.ClaimedBy === HUMAN_TASK_NOTIFIED_MARKER);
}

/**
 * THE ordering of concurrent current-work candidates — one rule, used by frame validation AND by
 * reconciliation, so both always agree on which task an enrollment shows. Latest `StartedAt` first;
 * on a tie (or no `StartedAt`), the larger NORMALIZED task ID first — an ordinal comparison of the
 * lower-cased UUID, so neither the database's row order, its UUID casing, nor the host locale can
 * change the answer. Negative when `a` ranks ahead of `b`. Exported for tests.
 */
export function CompareCurrentWork(a: Pick<GraphTaskRow, 'ID' | 'StartedAt'>, b: Pick<GraphTaskRow, 'ID' | 'StartedAt'>): number {
    const byStart = startedMs(b) - startedMs(a);
    if (byStart !== 0) return byStart;
    const idA = NormalizeUUID(a.ID);
    const idB = NormalizeUUID(b.ID);
    return idA === idB ? 0 : idA > idB ? -1 : 1;
}

/**
 * The single task an enrollment's live state is attributed to, from the graph's durable child rows:
 * the top-ranked RUNNING task (see {@link CompareCurrentWork}); when nothing runs, the top-ranked
 * PARKED one — a running task is newer progress than any parked one. `null` when neither exists.
 * Several Wait steps can be parked at once (parallel branches); this picks the same one whatever
 * order the rows or their frames arrive in. Exported for tests.
 */
export function SelectCurrentTask<T extends GraphTaskRow>(children: ReadonlyArray<T>): T | null {
    const running = children.filter((c) => c.Status === 'In Progress');
    const candidates = running.length > 0 ? running : children.filter(isParked);
    if (candidates.length === 0) return null;
    return candidates.slice().sort(CompareCurrentWork)[0];
}

/**
 * Whether a `Step` frame still describes the graph's current work, judged against the graph's
 * durable child rows (only `In Progress` / `Pending` children — a finished task is absent). Exported
 * for tests.
 *
 * The frame is current only when its task IS the task {@link SelectCurrentTask} picks, in the state
 * the frame claims: `Active` (`TaskStarted`) ↔ `In Progress`, `Waiting` (`TaskWaiting` /
 * `TaskAwaitingHuman`) ↔ parked. Any other frame — a finished or foreign task, one superseded by a
 * newer running task, or the lower-ranked of two concurrently parked tasks — is stale, and the
 * enrollment is re-derived from the rows instead, which selects by the same rule.
 */
export function IsStepFrameCurrent(transition: StepTransition, children: ReadonlyArray<GraphTaskRow>): boolean {
    const current = SelectCurrentTask(children);
    if (!current || !UUIDsEqual(current.ID, transition.TaskID)) return false;
    return transition.Status === 'Active' ? current.Status === 'In Progress' : isParked(current);
}

/**
 * Deterministic ordering of settled tasks for final funnel attribution: latest activity timestamp
 * (`max(CompletedAt, StartedAt)`), then latest `CompletedAt`, then latest `StartedAt`, then larger
 * normalized UUID — independent of DB row order, UUID casing, or locale. Exported for tests.
 */
function compareSettledTasks(a: Pick<SettledTaskRow, 'ID' | 'StartedAt' | 'CompletedAt'>, b: Pick<SettledTaskRow, 'ID' | 'StartedAt' | 'CompletedAt'>): number {
    const aCompleted = timeMs(a.CompletedAt);
    const bCompleted = timeMs(b.CompletedAt);
    const aStarted = timeMs(a.StartedAt);
    const bStarted = timeMs(b.StartedAt);
    const byActivity = Math.max(bCompleted, bStarted) - Math.max(aCompleted, aStarted);
    if (byActivity !== 0) return byActivity;
    const byCompleted = bCompleted - aCompleted;
    if (byCompleted !== 0) return byCompleted;
    const byStarted = bStarted - aStarted;
    if (byStarted !== 0) return byStarted;
    const idA = NormalizeUUID(a.ID);
    const idB = NormalizeUUID(b.ID);
    return idA === idB ? 0 : idA > idB ? -1 : 1;
}

/**
 * The task a settled graph last worked on — deterministically the latest by completion (else start)
 * time, breaking ties by `StartedAt` then normalized task ID among tasks that ever started.
 * `null` when none did. Exported for tests.
 */
export function LastActiveTask<T extends Pick<SettledTaskRow, 'ID' | 'StartedAt' | 'CompletedAt'>>(children: ReadonlyArray<T>): T | null {
    const started = children.filter((c) => Math.max(timeMs(c.CompletedAt), timeMs(c.StartedAt)) > 0);
    if (started.length === 0) return null;
    return started.slice().sort(compareSettledTasks)[0];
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
