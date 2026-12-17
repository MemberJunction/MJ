import { LogError, LogStatusEx } from "@memberjunction/core";
import { GraphQLDataProvider } from "./graphQLDataProvider";
import { Subscription } from "rxjs";

/**
 * Idle timeout for fire-and-forget operations (3 minutes).
 *
 * This is an *inactivity* window, not an absolute cap: it resets every time a
 * message (progress, streaming, liveness pulse, completion) arrives for the
 * operation. The server emits a liveness pulse every 60 seconds while the
 * operation runs, so as long as the work is alive the timer never fires. It
 * only expires when the server has gone genuinely silent — at which point the
 * optional reconciliation hook decides whether the operation is dead or still
 * running.
 *
 * WAS 12 MINUTES (MJ #4222). Paired with a 5-minute server pulse, that was ~2.4 missed
 * pulses before anyone grew suspicious — defensible for a 40-minute agent run, absurd for
 * the 20-second one that actually broke: a 36x horizon on a UI the user is watching. The
 * window and the pulse are a matched pair and must be changed together; this value must
 * stay at roughly 3x {@link DEFAULT_PULSE_INTERVAL_MS} in MJServer's FireAndForgetHeartbeat,
 * or a healthy long-running agent will trip reconciliation on every quiet stretch.
 *
 * DEPLOYMENT ORDER. The pair spans two independently deployable packages — this one and
 * `@memberjunction/server`. A client on this window talking to a server still pulsing every
 * 5 minutes times out on EVERY pulse gap, not merely on a dead transport, so the server must
 * ship first or with it. Combined with `DEFAULT_MAX_STALL_RECONCILES`, the give-up horizon is
 * 6 x this window: roughly 18 minutes.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * Maximum number of consecutive idle-timeout reconciliations that may return
 * 'continue' before we give up. Bounds the wait when a run record is stuck in a
 * non-terminal status but no live signal is arriving (e.g. a dead socket).
 */
const DEFAULT_MAX_STALL_RECONCILES = 6;

/**
 * Decision returned by the {@link FireAndForgetConfig.onStall} hook when the
 * client idle timer expires:
 * - `'continue'` — the operation is still running; keep waiting (re-arms the timer).
 * - `{ resolve }` — the operation finished (e.g. completion event was lost); resolve with this result.
 * - `{ reject }` — the operation failed/died; reject with this error.
 */
export type StallDecision<TResult> = 'continue' | { resolve: TResult } | { reject: Error };  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

/**
 * Configuration for a fire-and-forget GraphQL mutation execution.
 *
 * Fire-and-forget avoids Azure's ~230s HTTP proxy timeout by:
 * 1. Sending the mutation with `fireAndForget: true`
 * 2. Server validates input, starts background execution, returns immediately
 * 3. Client listens for completion via WebSocket PubSub subscription
 * 4. Server publishes result through PubSub when execution finishes
 *
 * @template TResult The type of the final result
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FireAndForgetConfig<TResult> {
    /** The GraphQL data provider instance */
    dataProvider: GraphQLDataProvider;

    /** The GraphQL mutation document (gql tagged template) */
    mutation: string;

    /** Variables for the mutation (should include fireAndForget: true) */
    variables: Record<string, unknown>;

    /** The mutation field name to extract the acknowledgement from the result
     *  e.g., 'RunTest', 'RunAIAgent', 'RunAIAgentFromConversationDetail' */
    mutationFieldName: string;

    /**
     * Check if the server accepted the fire-and-forget request.
     * The ack result comes from `result[mutationFieldName]`.
     * Return true if accepted, false if rejected.
     */
    validateAck: (ackResult: Record<string, unknown>) => boolean;

    /**
     * Check if a parsed PubSub message is the matching completion event.
     * Called for every PubSub message received on the session.
     * Return true only for the completion event that matches this specific request.
     */
    isCompletionEvent: (parsed: Record<string, unknown>) => boolean;

    /**
     * Extract the final result from a matching completion event.
     * Called when isCompletionEvent returns true.
     */
    extractResult: (parsed: Record<string, unknown>) => TResult;

    /**
     * Optional SYNCHRONOUS-fallback extractor for headless / non-browser clients.
     *
     * The fire-and-forget pattern delivers its result over a WebSocket PubSub channel
     * ({@link GraphQLDataProvider.PushStatusUpdates}). A headless client — the integration
     * GraphQL client, a Node/MCP consumer, any provider without a subscription surface —
     * does not implement `PushStatusUpdates`, so it can never hear the completion event.
     * Historically this crashed with `PushStatusUpdates is not a function`.
     *
     * When this extractor is supplied AND the data provider has no `PushStatusUpdates`
     * method, {@link FireAndForgetHelper.Execute} instead runs the mutation in SYNCHRONOUS
     * mode (it forces `fireAndForget: false`), so the resolver awaits the run and returns the
     * full result inline in the mutation's own return payload. This function receives that
     * ack payload (`result[mutationFieldName]`) and produces the final `TResult`.
     *
     * When omitted, a provider lacking `PushStatusUpdates` degrades to a clear error result
     * via {@link createErrorResult} rather than crashing.
     */
    extractSyncResult?: (ackResult: Record<string, unknown>) => TResult;

    /**
     * Optional handler for all PubSub messages (progress, streaming, etc.).
     * Called for every message, not just completion events.
     * Use this to forward progress updates to UI callbacks.
     */
    onMessage?: (parsed: Record<string, unknown>) => void;

    /**
     * Optional predicate deciding whether a PubSub message belongs to THIS operation.
     *
     * The push-status subscription is per-SESSION, not per-operation, so without this every
     * message for every concurrent run resets every pending operation's idle timer. With
     * several agents in flight, one chatty run holds a dead run's timer open indefinitely —
     * the "idle" window silently means "the whole session went quiet", which is not what any
     * caller intends (MJ #4222).
     *
     * MUST FAIL OPEN: return `true` for anything not positively identifiable as another
     * operation's. Wrongly ignoring a message that IS ours shortens the window and causes a
     * spurious reconcile; wrongly accepting one that is not merely preserves the old
     * behaviour. When omitted, every message counts as activity, exactly as before.
     */
    isRelevantMessage?: (parsed: Record<string, unknown>) => boolean;

    /**
     * Optional reconciliation hook invoked when the idle timer expires (no message
     * received within the idle window) or the PubSub stream drops. Should query the
     * authoritative server-side run record and return a {@link StallDecision}.
     * When omitted, an idle expiry rejects with a timeout message (legacy behavior).
     */
    onStall?: () => Promise<StallDecision<TResult>>;

    /** Idle timeout in milliseconds — resets on activity (default: 12 minutes) */
    timeoutMs?: number;

    /** Max consecutive 'continue' reconciliations before giving up (default: 6) */
    maxStallReconciles?: number;

    /** Custom timeout error message */
    timeoutErrorMessage?: string;
    /**
     * Hold PubSub messages that arrive before the acknowledgement, then route them, in arrival order, once
     * {@link validateAck} has accepted it. For an operation whose identity comes FROM the acknowledgement (the server
     * names the record it created), so a message that beats the ack over the WebSocket can still be attributed rather
     * than lost. Off by default: messages are routed as they arrive, exactly as before.
     */
    deferMessagesUntilAck?: boolean;

    /**
     * Create an error result when the server rejects the request
     * or when a non-exception error occurs.
     */
    createErrorResult: (errorMessage: string) => TResult;

    /** Label for logging (e.g., 'RunTest', 'RunAIAgent') */
    operationLabel?: string;
}

/** What the PubSub subscription calls for one operation. */
interface PubSubHandlers<TResult> {
    onActivity: () => void;
    onCompletion: (value: TResult) => void;
    onStreamEnd: () => void;
    /** Takes a message to route later and returns true; returns false to have it routed now. */
    hold: (message: string) => boolean;
}

/** Internal resettable inactivity timer. */
interface IdleTimer {
    /** (Re)start the countdown. */
    reset(): void;
    /** Cancel the countdown. */
    clear(): void;
}

/**
 * Centralized utility for executing long-running GraphQL mutations using
 * the fire-and-forget pattern. This avoids Azure's ~230s HTTP proxy timeout
 * by returning immediately from the HTTP request and delivering results
 * via WebSocket PubSub subscriptions.
 *
 * ## How it works:
 * 1. Subscribes to PubSub updates for the current session
 * 2. Sends the mutation with `fireAndForget: true`
 * 3. Server validates, starts background work, returns ACK immediately
 * 4. Client waits for a matching completion event via WebSocket, kept alive by
 *    an idle timer that resets on every message (including the server's ~5min
 *    liveness pulse)
 * 5. On idle expiry or stream drop, an optional reconciliation hook checks the
 *    authoritative run record to decide resolve / continue / reject
 *
 * ## Usage:
 * ```typescript
 * const result = await FireAndForgetHelper.Execute<RunTestResult>({
 *     dataProvider: this._dataProvider,
 *     mutation: runTestMutation,
 *     variables: { testId: '...', fireAndForget: true },
 *     mutationFieldName: 'RunTest',
 *     validateAck: (ack) => ack?.success === true,
 *     isCompletionEvent: (parsed) =>
 *         parsed.resolver === 'RunTestResolver' &&
 *         parsed.data?.type === 'complete' &&
 *         parsed.data?.testId === testId,
 *     extractResult: (parsed) => parseTestResult(parsed.data),
 *     createErrorResult: (msg) => ({ success: false, errorMessage: msg, result: null }),
 * });
 * ```
 */
export class FireAndForgetHelper {

    /**
     * Execute a long-running mutation using fire-and-forget pattern.
     * Returns when the server publishes a matching completion event via PubSub,
     * or when the reconciliation hook resolves/rejects after an idle stall.
     */
    public static async Execute<TResult>(
        config: FireAndForgetConfig<TResult>
    ): Promise<TResult> {
        const label = config.operationLabel ?? config.mutationFieldName;

        // Feature-detect the browser-only PubSub push-status channel. Fire-and-forget delivers
        // its result over `PushStatusUpdates` (a WebSocket subscription). Headless / non-Angular
        // clients (integration GraphQL client, Node/MCP consumers) use a data provider with no
        // subscription surface — calling `PushStatusUpdates` there throws
        // "PushStatusUpdates is not a function". For those providers, run the mutation
        // synchronously instead (the resolver awaits the run and returns the result inline).
        const supportsPushStatus =
            typeof (config.dataProvider as unknown as { PushStatusUpdates?: unknown }).PushStatusUpdates === 'function';
        if (!supportsPushStatus) {
            return FireAndForgetHelper.executeSynchronously(config);
        }

        const idleMs = config.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
        const maxStalls = config.maxStallReconciles ?? DEFAULT_MAX_STALL_RECONCILES;

        let subscription: Subscription | undefined;
        let settled = false;
        let stallCount = 0;

        const { promise, resolve, reject } = FireAndForgetHelper.createCompletionPromise<TResult>();

        // settle helpers guarantee we resolve/reject exactly once and always clear the timer
        const finish = (fn: () => void): void => {
            if (settled) return;
            settled = true;
            idleTimer.clear();
            fn();
        };
        const settleResolve = (value: TResult) => finish(() => resolve(value));
        const settleReject = (error: Error) => finish(() => reject(error));

        // Invoked when the idle window elapses or the stream drops.
        const onStall = async (): Promise<void> => {
            if (settled) return;

            if (!config.onStall) {
                settleReject(new Error(FireAndForgetHelper.timeoutMessage(config.timeoutErrorMessage, idleMs)));
                return;
            }

            let decision: StallDecision<TResult>;
            try {
                LogStatusEx({ message: `[FireAndForget:${label}] Idle window elapsed, reconciling against server run record`, verboseOnly: true });
                decision = await config.onStall();
            } catch (e) {
                settleReject(e as Error);
                return;
            }
            if (settled) return; // a message may have arrived while awaiting reconciliation

            if (decision === 'continue') {
                if (++stallCount > maxStalls) {
                    settleReject(new Error(
                        `The operation is still reported as running but no signal has arrived after ${stallCount} checks. ` +
                        `Please refresh the page to check the latest status.`
                    ));
                } else {
                    idleTimer.reset();
                }
            } else if ('resolve' in decision) {
                LogStatusEx({ message: `[FireAndForget:${label}] Reconciliation recovered a completed run`, verboseOnly: true });
                settleResolve(decision.resolve);
            } else {
                settleReject(decision.reject);
            }
        };

        const idleTimer = FireAndForgetHelper.createIdleTimer(idleMs, () => { void onStall(); });
        // Messages held until the ack (deferMessagesUntilAck); null when messages route as they arrive.
        let held: string[] | null = config.deferMessagesUntilAck ? [] : null;
        const handlers: PubSubHandlers<TResult> = {
            onActivity: () => { stallCount = 0; idleTimer.reset(); },
            onCompletion: (value) => settleResolve(value),
            onStreamEnd: () => { void onStall(); },
            hold: (message) => {
                held?.push(message);
                return held !== null;
            },
        };

        try {
            idleTimer.reset();

            subscription = FireAndForgetHelper.subscribeToPubSub(config, handlers);

            // Execute the mutation (server returns immediately in fire-and-forget mode)
            const ackResult = await FireAndForgetHelper.executeMutation(config);

            if (!config.validateAck(ackResult)) {
                idleTimer.clear();
                const errorMsg = (ackResult as Record<string, unknown>)?.errorMessage as string
                    ?? 'Server rejected the request';
                LogError(`[FireAndForget:${label}] Server rejected: ${errorMsg}`);
                return config.createErrorResult(errorMsg);
            }

            // The ack has named the operation: route what arrived before it, then everything as it comes.
            const early = held ?? [];
            held = null;
            for (const message of early) {
                FireAndForgetHelper.routeMessage(config, handlers, message);
            }

            LogStatusEx({ message: `[FireAndForget:${label}] Server accepted, waiting for completion via WebSocket`, verboseOnly: true });

            return await promise;

        } catch (e) {
            const error = e as Error;
            LogError(`[FireAndForget:${label}] Error: ${error.message}`);
            throw e;
        } finally {
            idleTimer.clear();
            if (subscription) {
                subscription.unsubscribe();
            }
        }
    }

    /**
     * Creates a promise with externalized resolve/reject controls.
     */
    private static createCompletionPromise<TResult>(): {
        promise: Promise<TResult>;
        resolve: (value: TResult) => void;
        reject: (reason: Error) => void;
    } {
        let resolve!: (value: TResult) => void;
        let reject!: (reason: Error) => void;
        const promise = new Promise<TResult>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    }

    /**
     * Creates a resettable inactivity timer. `reset()` (re)starts the countdown;
     * `onExpire` fires if the countdown completes without another reset.
     */
    private static createIdleTimer(ms: number, onExpire: () => void): IdleTimer {
        let id: ReturnType<typeof setTimeout> | undefined;
        return {
            reset: () => {
                if (id) clearTimeout(id);
                id = setTimeout(onExpire, ms);
            },
            clear: () => {
                if (id) clearTimeout(id);
                id = undefined;
            },
        };
    }

    /**
     * Builds the idle-timeout error message used when no reconciliation hook is provided.
     */
    private static timeoutMessage(custom: string | undefined, idleMs: number): string {
        const minutes = Math.round(idleMs / 60000);
        return custom ??
            `The operation may still be running on the server but the client received no updates for ${minutes} minutes. ` +
            'Please refresh the page to check the latest status.';
    }

    /**
     * Subscribes to PubSub and wires up message handling, idle-timer resets, and
     * completion detection. Stream end/error triggers reconciliation.
     */
    private static subscribeToPubSub<TResult>(
        config: FireAndForgetConfig<TResult>,
        handlers: PubSubHandlers<TResult>
    ): Subscription {
        const sessionId = config.dataProvider.sessionId;

        return config.dataProvider.PushStatusUpdates(sessionId)
            .subscribe({
                next: (message: string) => {
                    if (!handlers.hold(message)) {
                        FireAndForgetHelper.routeMessage(config, handlers, message);
                    }
                },
                // Stream dropping mid-operation is itself a "we've gone silent" signal —
                // reconcile immediately rather than waiting out the full idle window.
                error: () => handlers.onStreamEnd(),
                complete: () => handlers.onStreamEnd(),
            });
    }

    /** Routes one PubSub message: liveness, the operation's own message handler, then completion detection. */
    private static routeMessage<TResult>(
        config: FireAndForgetConfig<TResult>,
        handlers: PubSubHandlers<TResult>,
        message: string
    ): void {
        const label = config.operationLabel ?? config.mutationFieldName;
        let parsed: Record<string, unknown> | undefined;
        try {
            parsed = JSON.parse(message) as Record<string, unknown>;
        } catch (e) {
            // Unparseable, so it cannot be attributed to another operation. Treat it
            // as liveness (fail open) and stop — there is nothing further to route.
            console.error(`[FireAndForget:${label}] Failed to parse PubSub message:`, e);
            handlers.onActivity();
            return;
        }

        // Only traffic for THIS operation counts as proof that THIS operation is
        // alive. Absent a predicate, any message does — the historical behaviour.
        if (!config.isRelevantMessage || config.isRelevantMessage(parsed)) {
            handlers.onActivity();
        }

        try {
            if (config.onMessage) {
                config.onMessage(parsed);
            }

            if (config.isCompletionEvent(parsed)) {
                LogStatusEx({ message: `[FireAndForget:${label}] Completion event received`, verboseOnly: true });
                handlers.onCompletion(config.extractResult(parsed));
            }
        } catch (e) {
            console.error(`[FireAndForget:${label}] Failed to route PubSub message:`, e);
        }
    }

    /**
     * Executes the mutation and returns the ack result for validation.
     */
    private static async executeMutation<TResult>(
        config: FireAndForgetConfig<TResult>
    ): Promise<Record<string, unknown>> {
        const result = await config.dataProvider.ExecuteGQL(
            config.mutation,
            config.variables
        );
        return (result as Record<string, unknown>)[config.mutationFieldName] as Record<string, unknown>;
    }

    /**
     * Synchronous fallback used when the data provider has no PubSub push-status channel
     * (headless / non-browser clients). Forces `fireAndForget: false` so the resolver awaits
     * the run and returns the full result inline, then extracts it via `config.extractSyncResult`.
     * The final result is delivered in the mutation's own return payload — no WebSocket needed.
     */
    private static async executeSynchronously<TResult>(
        config: FireAndForgetConfig<TResult>
    ): Promise<TResult> {
        const label = config.operationLabel ?? config.mutationFieldName;
        LogStatusEx({
            message: `[FireAndForget:${label}] Provider has no PushStatusUpdates channel — running synchronously (fireAndForget disabled)`,
            verboseOnly: true
        });

        // Override fireAndForget so the server runs the operation inline and returns the result,
        // rather than acking immediately and publishing the result over a channel we can't hear.
        const syncVariables: Record<string, unknown> = { ...config.variables, fireAndForget: false };
        const raw = await config.dataProvider.ExecuteGQL(config.mutation, syncVariables);
        const ack = (raw as Record<string, unknown>)?.[config.mutationFieldName] as Record<string, unknown> | undefined;

        if (!ack) {
            LogError(`[FireAndForget:${label}] Synchronous execution returned no '${config.mutationFieldName}' payload`);
            return config.createErrorResult(`Server returned no '${config.mutationFieldName}' result for ${label}`);
        }

        if (!config.extractSyncResult) {
            // No synchronous extractor wired for this operation — degrade clearly instead of crashing.
            return config.createErrorResult(
                `${label} cannot run on this data provider: it has no PushStatusUpdates channel and no ` +
                `synchronous result extractor is configured for this operation.`
            );
        }

        LogStatusEx({ message: `[FireAndForget:${label}] Synchronous execution completed`, verboseOnly: true });
        return config.extractSyncResult(ack);
    }
}
