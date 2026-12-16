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
 * ## PostgreSQL dispatcher limitation
 *
 * The task-graph DISPATCHER (which executes graphs) still boots only against a SQL Server pool. On a
 * host where it is unavailable, enrollment publishing, the `workflow.enroll` worker, goal exits and
 * progress reconciliation all still work: graphs are submitted durably and wait `Pending` until a
 * dispatcher attached to the same database claims them. A deployment with NO SQL Server dispatcher
 * therefore enrolls subjects whose journeys never advance — the startup log says so explicitly.
 *
 * @module @memberjunction/server
 */
import { LogError, LogStatus, type UserInfo } from '@memberjunction/core';
import { ShutdownRegistry, type IShutdownable } from '@memberjunction/global';
import { WorkflowEnrollmentService } from '@memberjunction/task-graph';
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

let current: WorkflowEnrollmentLifecycle | null = null;

/**
 * Starts the enrollment lifecycle for this process (idempotent — a second call returns the running
 * one). Never throws: a failure here must not stop the API from serving.
 */
export function StartWorkflowEnrollmentLifecycle(
    providerFactory: ReleasableProviderFactory,
    contextUser: UserInfo,
    options: WorkflowEnrollmentLifecycleOptions,
): WorkflowEnrollmentLifecycle {
    if (current) return current;
    RegisterTaskGraphWorkQueueBridge();
    const listener = new WorkflowEnrollmentGoalExitListener(providerFactory, contextUser);
    listener.Start();
    const reconciler = options.RunReconciler ? new WorkflowEnrollmentReconciler(providerFactory, contextUser) : null;
    reconciler?.Start();
    if (!options.DispatcherSupported) {
        LogStatus(
            '[WorkflowEnrollment] This host cannot run the task-graph dispatcher (it boots only against SQL Server). ' +
            'Enrollments are accepted and their graphs submitted durably, but journeys advance only when a dispatcher ' +
            'attached to this database is running.',
        );
    }
    current = { Listener: listener, Reconciler: reconciler };
    return current;
}

/** Stops and forgets the running lifecycle (tests, controlled restarts). */
export async function StopWorkflowEnrollmentLifecycle(): Promise<void> {
    const running = current;
    current = null;
    if (!running) return;
    running.Reconciler?.Stop();
    await running.Listener.Stop();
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

    /** `ShutdownRegistry` hook: stop the timer and wait for a running sweep. */
    public async Shutdown(): Promise<void> {
        this.Stop();
        await this.running;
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
