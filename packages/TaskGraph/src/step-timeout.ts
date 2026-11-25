/**
 * @fileoverview Enforcement of a step's `policy.timeoutSeconds`.
 *
 * `TaskGraphService` persists `node.policy.timeoutSeconds` into `Task.Configuration.policy`, and the
 * generated contract for it reads "how long the step may run before the dispatcher abandons it".
 * This module is the pure half of honouring that: reading the budget off a step's configuration and
 * racing a step body against it.
 *
 * **What a timeout is.** A step that runs past its budget is abandoned and treated as a FAILED run
 * — not a separate status. Everything the dispatcher already decides about a failure then applies
 * unchanged: the step's retry policy (`retryCount`, idempotent actions and model calls only, never
 * an agent), and `onError` for what the failure means to dependents. Fitting it into the failure
 * model rather than beside it is what keeps a timed-out step from being a third kind of outcome
 * every sweep, rollup and saga would have to learn.
 *
 * **Why the dispatcher stops waiting rather than stopping the work.** The runners take no
 * cancellation signal, so the body cannot be interrupted — but the CLAIM can be let go of. The
 * claim's heartbeat runs on its own timer, independent of the body, so a body that never resolves
 * used to renew its lease forever and the step sat `In Progress` with nothing able to take it back.
 * Recording the failure through the guarded completion write releases the claim and stops the
 * heartbeat; whatever the abandoned body later produces is never written, because its outcome was
 * only ever going to be recorded by the code that has already moved on.
 *
 * **The body still runs, and that has two consequences.** First, it is still work on the process:
 * the dispatcher keeps the step's concurrency slot (`MaxConcurrentTasks`) until the body settles, and
 * `Stop()` waits for it up to its drain deadline. Second, **its side effects may still happen**. A
 * timed-out action can go on to commit its writes, send its message or call its API after the step
 * reads `Failed`. The step model has no "outcome unknown" status, so `Failed` with result code
 * `TIMEOUT` is that signal: it means "stopped waiting", not "did nothing". Retry is offered only to
 * steps whose policy allows it (idempotent actions and model calls), where a second run is safe by
 * definition; for any other step, check the action's own effects before re-running it by hand.
 *
 * **Which steps it applies to.** Only the steps a dispatcher executes under a claim: Action, Agent,
 * Prompt, Decision, and ForEach/While loops (for a loop, the budget covers the whole loop, every
 * pass). Waiting steps — Human, Wait and External — are never executed under a claim, and each
 * already carries its own deadline (`human.expiresInHours`, the Wait's moment, the external
 * expiry), so `policy.timeoutSeconds` does not apply to them. The spec does not define a meaning for
 * it there, and inventing one would put two deadlines on one step.
 *
 * @module @memberjunction/task-graph
 */
import type { MJTaskEntity_ITaskStepConfiguration } from '@memberjunction/core-entities';

/** The `ResultCode` a timed-out step's outcome carries. */
export const STEP_TIMEOUT_RESULT_CODE = 'TIMEOUT';

/**
 * The largest delay `setTimeout` honours. Past it Node fires the timer after 1ms instead — a budget
 * of a month would otherwise time a step out immediately.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * A step's timeout budget in milliseconds, or `null` when it has none.
 *
 * Absent, non-numeric, non-finite, zero and negative values all mean "no timeout" — the engine's
 * default, as `NodeExecutionPolicy` documents for every absent policy field. A budget beyond what a
 * timer can represent is clamped rather than dropped.
 */
export function StepTimeoutMs(config: MJTaskEntity_ITaskStepConfiguration | null | undefined): number | null {
    const seconds = config?.policy?.timeoutSeconds;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
    return Math.min(Math.ceil(seconds * 1000), MAX_TIMER_DELAY_MS);
}

/** Why a timed-out step failed, worded for the step's `ErrorMessage`. */
export function StepTimeoutMessage(stepName: string, timeoutMs: number): string {
    const seconds = timeoutMs / 1000;
    return (
        `Step '${stepName}' exceeded its timeout of ${seconds} second${seconds === 1 ? '' : 's'} and was abandoned. ` +
        `Its work could not be stopped and may still complete, so its effects are unknown rather than absent.`
    );
}

/**
 * Races a step body against its timeout budget.
 *
 * Resolves with the body's own result when it settles first (a rejection propagates exactly as it
 * would without a budget), or with `onTimeout()` when the budget elapses first. The timer is always
 * cleared, so a body that finishes in time leaves nothing behind keeping the process alive.
 *
 * A body that loses the race keeps running — nothing here can stop it — and a rejection it raises
 * later is swallowed: it belongs to work the caller has already recorded as failed, and left
 * unhandled it would crash the process.
 *
 * @param body       the step body, already started
 * @param timeoutMs  the budget from {@link StepTimeoutMs}; `null` waits for the body however long it takes
 * @param onTimeout  the outcome to resolve with when the budget elapses first
 */
export async function RaceStepTimeout<T>(body: Promise<T>, timeoutMs: number | null, onTimeout: () => T): Promise<T> {
    if (timeoutMs === null) return body;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<{ Kind: 'timeout' }>((resolve) => {
        timer = setTimeout(() => resolve({ Kind: 'timeout' }), timeoutMs);
    });
    const finished = body.then((value): { Kind: 'done'; Value: T } => ({ Kind: 'done', Value: value }));
    try {
        const winner = await Promise.race([finished, expired]);
        if ('Value' in winner) return winner.Value;
        finished.catch(() => { /* abandoned body; its failure was already recorded as the timeout */ });
        return onTimeout();
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}
