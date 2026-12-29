/**
 * @fileoverview Feeds dispatcher frames into {@link WorkflowEnrollmentService.ApplyGraphFrame}.
 *
 * The dispatcher's observer contract is "never throw, never block", so `OnFrame` only filters and
 * enqueues; the database work runs asynchronously, SERIALIZED PER GRAPH so `TaskStarted` is always
 * applied before the same graph's `GraphSettled` (applying them out of order would leave a finished
 * enrollment showing Active on its last step).
 *
 * @module @memberjunction/task-graph
 */
import { LogError, type UserInfo } from '@memberjunction/core';
import { UUIDMap } from '@memberjunction/global';
import type { ProviderFactory, TaskGraphFrame, TaskGraphObserver } from './types';
import { EnrollmentTransitionForFrame } from './workflow-enrollment-policy';
import { WorkflowEnrollmentService } from './WorkflowEnrollmentService';

/** Observer that keeps workflow enrollments in step with the graphs they own. */
export class WorkflowEnrollmentTaskGraphObserver implements TaskGraphObserver {
    private chains = new UUIDMap<Promise<void>>();

    public constructor(
        private readonly providerFactory: ProviderFactory,
        private readonly contextUser: UserInfo,
    ) {}

    public OnFrame(frame: TaskGraphFrame): void {
        if (!EnrollmentTransitionForFrame(frame)) return;
        const prior = this.chains.Get(frame.ParentTaskID) ?? Promise.resolve();
        const next = prior.catch(() => undefined).then(() => this.apply(frame));
        this.chains.Set(frame.ParentTaskID, next);
        void next.then(() => {
            if (this.chains.Get(frame.ParentTaskID) === next) this.chains.Delete(frame.ParentTaskID);
        });
    }

    /** Resolves when every frame queued so far has been applied (tests, graceful shutdown). */
    public async Drain(): Promise<void> {
        while (this.chains.Size > 0) {
            await Promise.all(Array.from(this.chains.Values()));
        }
    }

    private async apply(frame: TaskGraphFrame): Promise<void> {
        let provider: Awaited<ReturnType<ProviderFactory['CreateProvider']>> | null = null;
        try {
            provider = await this.providerFactory.CreateProvider();
            await WorkflowEnrollmentService.Instance.ApplyGraphFrame(frame, provider, this.contextUser);
        } catch (e) {
            LogError(`[WorkflowEnrollmentObserver] ${frame.Kind} for graph ${frame.ParentTaskID} not applied: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            if (provider) {
                try {
                    await this.providerFactory.ReleaseProvider?.(provider);
                } catch {
                    // Best-effort cleanup: a synchronous throw or async rejection from ReleaseProvider
                    // must never leave the per-graph promise chain in a rejected state.
                }
            }
        }
    }
}

/**
 * Combines observers into one (the dispatcher accepts a single observer). Each is isolated: one
 * that throws cannot stop the others from seeing the frame. Returns `undefined` when none are given.
 */
export function CombineTaskGraphObservers(...observers: Array<TaskGraphObserver | null | undefined>): TaskGraphObserver | undefined {
    const live = observers.filter((o): o is TaskGraphObserver => !!o);
    if (live.length === 0) return undefined;
    if (live.length === 1) return live[0];
    return {
        OnFrame(frame: TaskGraphFrame): void {
            for (const observer of live) {
                try {
                    observer.OnFrame(frame);
                } catch (e) {
                    LogError(`[TaskGraphObserver] Observer threw on ${frame.Kind} (ignored): ${e instanceof Error ? e.message : String(e)}`);
                }
            }
        },
        async Drain(): Promise<void> {
            await Promise.all(
                live.map(async (observer) => {
                    if (typeof observer.Drain === 'function') {
                        try {
                            await Promise.resolve().then(() => observer.Drain?.());
                        } catch (e) {
                            LogError(`[TaskGraphObserver] Observer Drain threw (ignored): ${e instanceof Error ? e.message : String(e)}`);
                        }
                    }
                }),
            );
        },
    };
}
