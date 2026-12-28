/**
 * @fileoverview Boots the workflow-enrollment lifecycle on EVERY MJServer node.
 *
 * Enrollment used to be wired inside `StartTaskGraphDispatcher`, which only runs on background-worker
 * nodes backed by a SQL Server pool. That left three holes:
 *
 * - **API-only replicas** had no WorkQueue publisher, so `EnrollAudience` could not publish there.
 * - **Engagement events saved on API-only replicas** never reached a goal-exit listener (the listener
 *   is process-local, and none ran there).
 * - **PostgreSQL hosts** never acquired any of it.
 *
 * {@link StartWorkflowEnrollmentLifecycle} is called from server startup on every node with a
 * server-side database provider, whatever its platform. It registers the TaskGraph ⇄ WorkQueue bridge
 * (publisher + `workflow.enroll` handler), starts the goal-exit listener, and — on nodes that run
 * background workers — a periodic progress reconciler. Each piece registers with `ShutdownRegistry`.
 *
 * ## WorkQueue on API-only nodes
 *
 * The publisher bridge does not depend on the background WorkQueue HOST: the publisher adapter
 * configures `WorkQueueEngine` on demand the first time it publishes (the same pattern the Comms
 * enqueue hook uses), so an API-only replica that never runs `StartWorkQueueHost` can still publish
 * `workflow.enroll` cold.
 *
 * ## PostgreSQL: enrollment is REFUSED, not silently stranded
 *
 * The task-graph DISPATCHER (which executes graphs) boots only against a SQL Server pool — there is
 * no PostgreSQL dispatcher yet. A host whose database cannot be dispatched (`DispatcherSupported:
 * false`) would otherwise accept enrollments whose journeys never advance. So such a host marks
 * enrollment UNAVAILABLE (`WorkflowEnrollmentService.SetEnrollmentUnavailable`): `EnrollAudience`
 * refuses with the reason, and a `workflow.enroll` chunk that reaches its worker fails retryably
 * without writing anything. Everything else stays registered — the WorkQueue bridge (other TaskGraph
 * queue work on PostgreSQL is untouched), the goal-exit listener, and the reconciler, which keep
 * existing enrollments correct. When PostgreSQL dispatcher parity lands, the host passes
 * `DispatcherSupported: true` and enrollment opens with no other change.
 *
 * ## Explicit suppression (`MJ_DISABLE_TASK_GRAPH_DISPATCHER=1`)
 *
 * Distinct from "this node runs no dispatcher": an ordinary API-only replica relies on a dispatcher
 * ELSEWHERE in the fleet and keeps enrolling. A host that EXPLICITLY suppressed task-graph submission
 * (`SuppressTaskGraphSubmission`, set at startup by the flag) has said it will neither accept nor run
 * graphs, so it marks enrollment unavailable too — otherwise its enrollment worker would start graphs
 * by calling `TaskGraphService.Submit` directly, bypassing the suppressed submitter seam. The graph
 * starter re-checks the same switch, so a starter used outside this lifecycle refuses as well.
 *
 * ## Stop / restart
 *
 * {@link StopWorkflowEnrollmentLifecycle} resolves only after the listener has drained AND any
 * in-flight reconcile sweep has finished (and released its provider). A process-wide
 * `ShutdownRegistry.ShutdownAll()` also forgets the cached lifecycle, so a later
 * {@link StartWorkflowEnrollmentLifecycle} starts a fresh, running one instead of returning the
 * stopped instance.
 *
 * @module @memberjunction/server
 */
import { LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import { ShutdownRegistry, type IShutdownable } from '@memberjunction/global';
import { WorkflowEnrollmentService } from '@memberjunction/task-graph';
import { TaskGraphSubmissionSuppressedBecause } from '@memberjunction/ai-core-plus';
import { RegisterTaskGraphWorkQueueBridge } from './TaskGraphWorkQueueService.js';
import { WorkflowEnrollmentGoalExitListener, type ReleasableProviderFactory } from './WorkflowEnrollmentWorkHandler.js';

/**
 * How often background-worker nodes re-derive live enrollments from their graphs. Frames are the
 * primary signal; this only repairs ones lost to a crash or a failed save, so a few minutes of lag
 * is acceptable and keeps the sweep's reads negligible.
 */
export const WORKFLOW_ENROLLMENT_RECONCILE_INTERVAL_MS = 5 * 60_000;

/** Options for {@link StartWorkflowEnrollmentLifecycle}. */
export interface WorkflowEnrollmentLifecycleOptions {
    /** Run the periodic progress reconciler (background-worker nodes only — one sweep per fleet is enough). */
    RunReconciler: boolean;
    /** Whether a task-graph dispatcher can run against this database (SQL Server today). */
    DispatcherSupported: boolean;
}

/** The running lifecycle pieces of this process. */
export interface WorkflowEnrollmentLifecycle {
    Listener: WorkflowEnrollmentGoalExitListener;
    Reconciler: WorkflowEnrollmentReconciler | null;
}

/** Reason recorded when this host's database cannot be dispatched (see the module doc). */
export const ENROLLMENT_UNAVAILABLE_NO_DISPATCHER =
    'no task-graph dispatcher can run against this database (requires a SQL Server pool or a provider supporting independent instances), ' +
    'so enrolled journeys would never advance.';

/**
 * Why this host must refuse enrollment, or `null` when it accepts it: no dispatcher can run against
 * its database, or task-graph submission was EXPLICITLY suppressed here (see the module doc). An
 * ordinary API-only node (no local dispatcher, nothing suppressed) accepts. Exported for tests.
 */
export function EnrollmentUnavailableReasonFor(options: Pick<WorkflowEnrollmentLifecycleOptions, 'DispatcherSupported'>): string | null {
    if (!options.DispatcherSupported) return ENROLLMENT_UNAVAILABLE_NO_DISPATCHER;
    const suppressed = TaskGraphSubmissionSuppressedBecause();
    return suppressed ? `task-graph submission is suppressed on this host (${suppressed}), so enrolled journeys would never start.` : null;
}

let current: WorkflowEnrollmentLifecycle | null = null;
let currentShutdown: IShutdownable | null = null;

/**
 * Registered with `ShutdownRegistry` alongside the pieces: a process-wide `ShutdownAll()` stops
 * everything AND forgets the cached lifecycle, so the next start is a fresh one.
 */
class WorkflowEnrollmentLifecycleShutdown implements IShutdownable {
    public readonly ShutdownName = 'WorkflowEnrollmentLifecycle';
    public constructor(private readonly lifecycle: WorkflowEnrollmentLifecycle) {}
    public async Shutdown(): Promise<void> {
        if (current === this.lifecycle) await StopWorkflowEnrollmentLifecycle();
    }
}

/**
 * Starts the enrollment lifecycle for this process (idempotent — a second call returns the running
 * one). Never throws: a failure here must not stop the API from serving.
 */
export function StartWorkflowEnrollmentLifecycle(
    providerFactory: ReleasableProviderFactory,
    contextUser: UserInfo,
    options: WorkflowEnrollmentLifecycleOptions,
): WorkflowEnrollmentLifecycle {
    if (current && current.Listener.IsRunning) return current;
    if (current) {
        // A stale lifecycle whose pieces were shut down out from under it: discard it, start fresh.
        current.Reconciler?.Stop();
        current = null;
    }
    RegisterTaskGraphWorkQueueBridge();
    const listener = new WorkflowEnrollmentGoalExitListener(providerFactory, contextUser);
    listener.Start();
    const reconciler = options.RunReconciler ? new WorkflowEnrollmentReconciler(providerFactory, contextUser) : null;
    reconciler?.Start();
    const unavailable = EnrollmentUnavailableReasonFor(options);
    WorkflowEnrollmentService.Instance.SetEnrollmentUnavailable(unavailable);
    if (unavailable) {
        LogStatus(`[WorkflowEnrollment] Enrollment is DISABLED on this host: ${unavailable} EnrollAudience will refuse requests here.`);
    }
    const lifecycle: WorkflowEnrollmentLifecycle = { Listener: listener, Reconciler: reconciler };
    current = lifecycle;
    currentShutdown = new WorkflowEnrollmentLifecycleShutdown(lifecycle);
    ShutdownRegistry.Instance.Register(currentShutdown);
    return lifecycle;
}

/**
 * Stops and forgets the running lifecycle (tests, controlled restarts). Resolves only after the
 * listener has drained and any in-flight reconcile sweep has completed.
 */
export async function StopWorkflowEnrollmentLifecycle(): Promise<void> {
    const running = current;
    current = null;
    if (currentShutdown) {
        ShutdownRegistry.Instance.Unregister(currentShutdown);
        currentShutdown = null;
    }
    if (!running) return;
    WorkflowEnrollmentService.Instance.SetEnrollmentUnavailable(null);
    await Promise.all([running.Reconciler?.Shutdown() ?? Promise.resolve(), running.Listener.Stop()]);
}

/** Periodically re-derives live enrollments from their graphs (dropped frames, failed saves). */
export class WorkflowEnrollmentReconciler implements IShutdownable {
    public readonly ShutdownName = 'WorkflowEnrollmentReconciler';
    private timer: ReturnType<typeof setInterval> | null = null;
    private running: Promise<void> | null = null;

    public constructor(
        private readonly providerFactory: ReleasableProviderFactory,
        private readonly contextUser: UserInfo,
        private readonly intervalMs: number = WORKFLOW_ENROLLMENT_RECONCILE_INTERVAL_MS,
    ) {}

    /** Starts the timer (idempotent) and registers for graceful shutdown. */
    public Start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => {
            void this.RunOnce();
        }, this.intervalMs);
        this.timer.unref?.();
        ShutdownRegistry.Instance.Register(this);
    }

    /** Stops the timer. An in-flight sweep finishes on its own. */
    public Stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
            ShutdownRegistry.Instance.Unregister(this);
        }
    }

    /** `ShutdownRegistry` hook (and explicit stop): stop the timer and wait for a running sweep to finish. */
    public async Shutdown(): Promise<void> {
        this.Stop();
        await this.running;
    }

    /** Whether a sweep is in flight. */
    public get IsSweeping(): boolean {
        return this.running !== null;
    }

    /** One sweep (skipped when the previous one is still running). Returns how many enrollments changed. */
    public async RunOnce(): Promise<number> {
        if (this.running) return 0;
        let changed = 0;
        this.running = (async () => {
            const provider = await this.providerFactory.CreateProvider();
            try {
                changed = await WorkflowEnrollmentService.Instance.ReconcileLiveEnrollments(provider, this.contextUser);
                if (changed > 0) LogStatus(`[WorkflowEnrollment] Reconciled ${changed} enrollment(s) from their graphs.`);
            } finally {
                await this.providerFactory.ReleaseProvider?.(provider);
            }
        })().catch((e: unknown) => {
            LogError(`[WorkflowEnrollment] Reconcile sweep failed: ${e instanceof Error ? e.message : String(e)}`);
        });
        try {
            await this.running;
        } finally {
            this.running = null;
        }
        return changed;
    }
}
