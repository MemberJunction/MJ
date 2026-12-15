/**
 * @fileoverview Pure-TypeScript streaming layer for conversation progress + completion.
 *
 * Ported from `@memberjunction/ng-conversations/src/lib/services/conversation-streaming.service.ts`.
 * The original was largely framework-agnostic — the `@Injectable()` decorator was the only
 * Angular dep, and `OnDestroy` was its only Angular lifecycle hook. We strip both, replace
 * `OnDestroy` with an explicit `Dispose()` method, and route `removeByAgentRunId` calls
 * through the {@link IActiveTaskTracker} adapter instead of Angular DI.
 *
 * Maintains a single PubSub subscription to `GraphQLDataProvider.PushStatusUpdates()` and
 * routes progress + completion events to registered per-message callbacks. Handles late-
 * arrival replay (5-min window) so a component that mounts after an agent run finished can
 * still see the completion.
 *
 * @module @memberjunction/conversations-runtime
 */

import { BehaviorSubject, Subject, Subscription } from 'rxjs';
import { LogStatusEx } from '@memberjunction/core';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { NormalizeUUID } from '@memberjunction/global';

import { IConversationsRuntimeContext } from '../context/IConversationsRuntimeContext';

/**
 * Completion event broadcast when an agent finishes. Includes enriched result data from
 * the server's fire-and-forget completion event.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CompletionEvent {
    conversationDetailId: string;
    agentRunId: string;
    /** Whether the agent execution succeeded. */
    success?: boolean;
    /** Error message if the agent execution failed. */
    errorMessage?: string;
}

/**
 * Live task-graph frame event bridged from `TaskGraphFrameBroadcaster` over `PUSH_STATUS_UPDATES_TOPIC`.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TaskGraphStreamEvent {
    Kind?: string;
    ParentTaskID?: string;
    TaskID?: string;
    TaskName?: string;
    Status?: string;
    ErrorMessage?: string;
    ProgressMessage?: string;
    ProgressPercent?: number;
    CompletedCount?: number;
    TotalCount?: number;
    conversationDetailId?: string;
}

/** Metadata structure for message progress updates. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MessageProgressMetadata {
    /** Progress details (from RunAIAgentResolver). */
    progress?: {
        hierarchicalStep?: string;
        percentage?: number;
        message?: string;
        stepCount?: number;
        agentName?: string;
        agentType?: string;
    };
    /** Agent run information (from RunAIAgentResolver). */
    agentRun?: {
        Agent?: string;
        ConversationDetailID?: string;
        ID?: string;
    };
    /** Agent run ID (alternative to agentRun.ID). */
    agentRunId?: string;
}

/** Single progress update for a message. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MessageProgressUpdate {
    message: string;
    percentComplete?: number;
    taskName?: string;
    conversationDetailId: string;
    metadata?: MessageProgressMetadata;
    stepCount?: number;
    /** Which backend resolver published this update. */
    resolver?: 'TaskOrchestrator' | 'RunAIAgentResolver' | string;
    /**
     * Present when this update carries streamed final-response content (a
     * RunAIAgentResolver `type:'streaming'` message whose `kind` marks it as
     * user-facing reply text). Deltas are accumulated service-side, so
     * `content` is always the FULL reply text so far — renderers assign it,
     * they never need to append. `message` mirrors `content` so consumers
     * unaware of streaming still show something sensible.
     */
    streaming?: {
        /** Full accumulated reply text so far. */
        content: string;
        /** False on the final chunk of the stream. */
        isPartial: boolean;
        /** Content discriminator from the server (currently 'final-response'). */
        kind: string;
    };
}

/** Callback type for progress updates. */
export type MessageProgressCallback = (progress: MessageProgressUpdate) => Promise<void> | void;

/** Connection status for the streaming service. */
export type StreamingConnectionStatus = 'connected' | 'disconnected' | 'error' | 'reconnecting';

/** How long late-arrival completion events remain replayable. */
const RECENT_COMPLETION_TTL_MS = 5 * 60 * 1000;

/**
 * How long a run's or message's last-heard time is kept. Cleared on completion; this only bounds
 * entries whose completion never arrived. Longer than any silence the UI still reports on.
 */
const RUN_ACTIVITY_TTL_MS = 15 * 60 * 1000;

/** The `type` the server's liveness pulse carries. It names a run but has no progress text. */
const HEARTBEAT_MESSAGE_TYPE = 'Heartbeat';

/** Base reconnection delay after a subscription error or completion. Doubles per attempt. */
const RECONNECTION_DELAY_MS = 5_000;

/**
 * Ceiling on the backoff, and the only bound on the retry rate. Retries never stop, so a
 * permanently unreachable server settles at one attempt per minute per tab rather than the
 * every-5s storm an uncapped base delay would produce.
 */
const MAX_RECONNECTION_DELAY_MS = 60_000;

/**
 * Up to this fraction is taken off each reconnection delay at random, so tabs that lost the same
 * server do not all retry at the same moment. Only ever subtracted: the ceiling stays a ceiling.
 */
const RECONNECTION_JITTER_RATIO = 0.2;

/**
 * Global streaming service that manages PubSub subscriptions for all conversations.
 *
 * Maintains a single GraphQL subscription and routes updates to registered per-message
 * callbacks, regardless of which conversation is currently visible. This ensures
 * messages update correctly even when users navigate away and return.
 *
 * Usually accessed via `ConversationsRuntime.Instance.Streaming`.
 */
export class ConversationStreaming {
    private pushStatusSubscription?: Subscription;
    /** Watches the socket for a server acknowledgement, which clears the backoff. */
    private socketStateSubscription?: Subscription;
    private readonly callbackRegistry = new Map<string, MessageProgressCallback[]>();
    /**
     * Per-message accumulation of streamed final-response deltas, keyed by
     * conversationDetailId and stamped with the producing agentRunId. The server
     * publishes token DELTAS (see BaseLLM's OnContent contract); we accumulate
     * here so every registered callback always receives the full reply text so
     * far. The run stamp guarantees a new run's stream can never splice onto a
     * dead run's leftovers on the same message. Entries are cleared on the
     * stream's final chunk, on completion, on reconnection, and on dispose.
     */
    private readonly streamingAccumulator = new Map<string, { agentRunId: string; text: string }>();
    private readonly recentCompletions = new Map<
        string,
        { conversationDetailId: string; agentRunId: string; timestamp: Date }
    >();
    /** Browser time (ms) of the last frame received for each agent run, keyed by normalized run ID. */
    private readonly lastHeardAtByRunId = new Map<string, number>();
    /** Browser time (ms) of the last frame that named each message, keyed by normalized detail ID. */
    private readonly lastHeardAtByDetailId = new Map<string, number>();
    private readonly connectionStatus$ = new BehaviorSubject<StreamingConnectionStatus>('disconnected');
    private initialized = false;
    private reconnectionTimeout?: ReturnType<typeof setTimeout>;
    /** Consecutive failed reconnects; drives the backoff. */
    private reconnectionAttempts = 0;
    /** True while recovering from a drop, so a successful re-subscribe can be told from first boot. */
    private reconnecting = false;

    /**
     * Fires when the push-status subscription is re-established after having dropped — never on
     * the first successful subscribe.
     *
     * Events published while the subscription was down are gone: the server's topic is an
     * in-memory `PubSub` with no replay, and the client's `Subject` is explicitly unbuffered.
     * A listener must therefore reconcile against durable state rather than assume the stream
     * resumed seamlessly. Consumed by `ConversationLiveness` (MJ #4222).
     */
    public readonly StreamReconnected$ = new Subject<void>();

    /**
     * Observable for components to subscribe to completion events in real-time.
     * Emits enriched completion data once per agent finish.
     */
    public readonly CompletionEvents$ = new Subject<CompletionEvent>();

    /**
     * Observable for components to subscribe to durable task-graph step & workflow frames in real-time.
     */
    public readonly TaskGraphEvents$ = new Subject<TaskGraphStreamEvent>();

    /** @deprecated Use {@link CompletionEvents$}. */
    public get completionEvents$() {
        return this.CompletionEvents$;
    }

    /**
     * @param context Runtime context providing live access to the registered
     *     {@link IActiveTaskTracker}. Read on every event dispatch so adapter swaps
     *     after construction are picked up immediately.
     */
    constructor(private readonly context: IConversationsRuntimeContext) {}

    /**
     * Initialize the global PubSub subscription. Idempotent — safe to call multiple
     * times. Should be called once at app startup (e.g., the Angular widget calls
     * this when the workspace mounts).
     */
    public Initialize(): void {
        if (this.initialized) {
            return;
        }

        try {
            const dataProvider = GraphQLDataProvider.Instance;
            this.watchSocketAcknowledgement(dataProvider);
            this.pushStatusSubscription = dataProvider.PushStatusUpdates().subscribe({
                next: (status: unknown) => {
                    // First frame on a new subscription is the only proof the transport actually
                    // works. Subscribing succeeds against a dead socket — graphql-ws accepts the
                    // request and returns an iterator that never yields — so this, not
                    // Initialize() returning, is what clears the backoff.
                    this.noteStreamAlive();
                    void this.handlePushStatusUpdate(status);
                },
                error: (error: unknown) => {
                    console.error('[ConversationStreaming] PubSub connection error:', error);
                    this.connectionStatus$.next('error');
                    this.scheduleReconnection();
                },
                complete: () => {
                    this.connectionStatus$.next('disconnected');
                    this.scheduleReconnection();
                },
            });

            this.initialized = true;
            this.connectionStatus$.next('connected');

            if (this.reconnecting) {
                // Ask for a reconcile: whatever the server published during the gap was dropped,
                // and reconciliation reads durable state over HTTP, so it is worth doing even if
                // this subscription turns out to be dead too.
                //
                // `reconnectionAttempts` is deliberately NOT cleared here. Re-subscribing proves
                // nothing — the call returns normally against a black-holed socket — so clearing it
                // here would reset the counter every cycle and pin the delay at its base value.
                // Only a delivered frame clears it; see noteStreamAlive().
                this.reconnecting = false;
                this.StreamReconnected$.next();
            }
        } catch (error) {
            console.error('[ConversationStreaming] Failed to initialize:', error);
            this.connectionStatus$.next('error');
            this.scheduleReconnection();
        }
    }

    /** @deprecated Use {@link Initialize}. */
    public initialize(): void {
        return this.Initialize();
    }

    /** Current connection status as an observable. */
    public GetConnectionStatus$() {
        return this.connectionStatus$.asObservable();
    }

    /** @deprecated Use {@link GetConnectionStatus$}. */
    public getConnectionStatus$() {
        return this.GetConnectionStatus$();
    }

    /** Current connection status value (synchronous). */
    public GetConnectionStatus(): StreamingConnectionStatus {
        return this.connectionStatus$.value;
    }

    /** @deprecated Use {@link GetConnectionStatus}. */
    public getConnectionStatus(): StreamingConnectionStatus {
        return this.GetConnectionStatus();
    }

    /**
     * Register a callback for a specific conversation detail (message). The callback
     * is invoked whenever progress updates arrive for that message.
     */
    public RegisterMessageCallback(
        conversationDetailId: string,
        callback: MessageProgressCallback
    ): void {
        const existing = this.callbackRegistry.get(conversationDetailId) ?? [];
        existing.push(callback);
        this.callbackRegistry.set(conversationDetailId, existing);
    }

    /** @deprecated Use {@link RegisterMessageCallback}. */
    public registerMessageCallback(
        conversationDetailId: string,
        callback: MessageProgressCallback
    ): void {
        return this.RegisterMessageCallback(conversationDetailId, callback);
    }

    /**
     * Unregister a callback for a specific conversation detail. When `callback` is
     * omitted, ALL callbacks for that message are removed.
     */
    public UnregisterMessageCallback(
        conversationDetailId: string,
        callback?: MessageProgressCallback
    ): void {
        if (callback) {
            const existing = this.callbackRegistry.get(conversationDetailId) ?? [];
            const filtered = existing.filter((cb) => cb !== callback);
            if (filtered.length > 0) {
                this.callbackRegistry.set(conversationDetailId, filtered);
            } else {
                this.callbackRegistry.delete(conversationDetailId);
            }
        } else {
            this.callbackRegistry.delete(conversationDetailId);
        }
    }

    /** @deprecated Use {@link UnregisterMessageCallback}. */
    public unregisterMessageCallback(
        conversationDetailId: string,
        callback?: MessageProgressCallback
    ): void {
        return this.UnregisterMessageCallback(conversationDetailId, callback);
    }

    /** Total number of registered callbacks (diagnostic). */
    public GetRegisteredCallbackCount(): number {
        let count = 0;
        for (const callbacks of this.callbackRegistry.values()) {
            count += callbacks.length;
        }
        return count;
    }

    /** @deprecated Use {@link GetRegisteredCallbackCount}. */
    public getRegisteredCallbackCount(): number {
        return this.GetRegisteredCallbackCount();
    }

    /** Number of distinct messages currently being tracked (diagnostic). */
    public GetTrackedMessageCount(): number {
        return this.callbackRegistry.size;
    }

    /** @deprecated Use {@link GetTrackedMessageCount}. */
    public getTrackedMessageCount(): number {
        return this.GetTrackedMessageCount();
    }

    /**
     * Replay a recently completed event so a late-mounting component can pick it up.
     * Returns `undefined` if no completion is in the 5-minute replay window.
     */
    public GetRecentCompletion(conversationDetailId: string): { agentRunId: string } | undefined {
        const completion = this.recentCompletions.get(conversationDetailId);
        return completion ? { agentRunId: completion.agentRunId } : undefined;
    }

    /** @deprecated Use {@link GetRecentCompletion}. */
    public getRecentCompletion(conversationDetailId: string): { agentRunId: string } | undefined {
        return this.GetRecentCompletion(conversationDetailId);
    }

    /**
     * Browser time (ms since epoch) at which the last push frame for this agent run arrived:
     * progress, streamed content, or the server's liveness pulse.
     *
     * This is the reliable "still running" signal. The run object inside progress frames is the
     * server's in-memory entity, whose timestamps do not move until the run ends.
     *
     * @returns `undefined` when nothing has been heard for the run, or it has completed.
     */
    public LastHeardFromRun(agentRunId: string): number | undefined {
        return this.lastHeardAtByRunId.get(NormalizeUUID(agentRunId));
    }

    /**
     * Browser time (ms since epoch) at which the last push frame that names this message arrived.
     *
     * Covers a row with no MJ agent run to look up, such as one written by a host's own turn
     * handler that reports progress through the same publisher.
     *
     * @returns `undefined` when nothing has named the message, or it has completed.
     */
    public LastHeardForMessage(conversationDetailId: string): number | undefined {
        return this.lastHeardAtByDetailId.get(NormalizeUUID(conversationDetailId));
    }

    /** Clear a recent completion after the late-mounting component has handled it. */
    public ClearRecentCompletion(conversationDetailId: string): void {
        this.recentCompletions.delete(conversationDetailId);
    }

    /** @deprecated Use {@link ClearRecentCompletion}. */
    public clearRecentCompletion(conversationDetailId: string): void {
        return this.ClearRecentCompletion(conversationDetailId);
    }

    /**
     * Diagnostic snapshot for a specific message — used by debugging tools to dump
     * live in-memory state.
     */
    public GetDiagnosticSnapshot(messageId: string): {
        hasCallbacks: boolean;
        callbackCount: number;
        recentCompletion: { conversationDetailId: string; agentRunId: string; timestamp: Date } | undefined;
        connectionStatus: StreamingConnectionStatus;
    } {
        const callbacks = this.callbackRegistry.get(messageId);
        return {
            hasCallbacks: !!callbacks && callbacks.length > 0,
            callbackCount: callbacks?.length ?? 0,
            recentCompletion: this.recentCompletions.get(messageId),
            connectionStatus: this.connectionStatus$.getValue(),
        };
    }

    /** @deprecated Use {@link GetDiagnosticSnapshot}. */
    public getDiagnosticSnapshot(messageId: string): {
        hasCallbacks: boolean;
        callbackCount: number;
        recentCompletion: { conversationDetailId: string; agentRunId: string; timestamp: Date } | undefined;
        connectionStatus: StreamingConnectionStatus;
    } {
        return this.GetDiagnosticSnapshot(messageId);
    }

    /**
     * Tear down subscriptions and clear state. Call at app shutdown or in tests
     * between cases.
     */
    public Dispose(): void {
        if (this.reconnectionTimeout) {
            clearTimeout(this.reconnectionTimeout);
            this.reconnectionTimeout = undefined;
        }
        if (this.pushStatusSubscription) {
            this.pushStatusSubscription.unsubscribe();
            this.pushStatusSubscription = undefined;
        }
        this.socketStateSubscription?.unsubscribe();
        this.socketStateSubscription = undefined;
        this.callbackRegistry.clear();
        this.recentCompletions.clear();
        this.streamingAccumulator.clear();
        this.lastHeardAtByRunId.clear();
        this.lastHeardAtByDetailId.clear();
        this.CompletionEvents$.complete();
        this.TaskGraphEvents$.complete();
        this.connectionStatus$.complete();
        this.initialized = false;
    }

    // ────────────────────────────────────────────────────────────────────
    // Internals
    // ────────────────────────────────────────────────────────────────────

    /**
     * Route an incoming PubSub status update to the right handler based on which
     * resolver published it.
     */
    private async handlePushStatusUpdate(status: unknown): Promise<void> {
        if (status == null) {
            console.warn('[ConversationStreaming] PubSub status is null or undefined');
            return;
        }

        try {
            // GraphQL subscription may emit JSON strings or already-parsed objects.
            const statusObj =
                typeof status === 'string'
                    ? (JSON.parse(status) as Record<string, unknown>)
                    : (status as Record<string, unknown>);

            if (statusObj.resolver === 'TaskOrchestrator') {
                this.noteActivity(statusObj);
                await this.routeTaskProgress(statusObj);
            } else if (statusObj.resolver === 'RunAIAgentResolver') {
                this.noteActivity(statusObj);
                if (statusObj.type === HEARTBEAT_MESSAGE_TYPE) {
                    // A pulse only proves the run is alive; it has nothing to route.
                    return;
                }
                await this.routeAgentProgress(statusObj);
            }
        } catch (error) {
            console.error('[ConversationStreaming] Error processing push status update:', error);
        }
    }

    /**
     * Route a TaskOrchestrator progress update to the message-scoped callback set,
     * keyed by `conversationDetailId`, and emit on `TaskGraphEvents$`.
     */
    private async routeTaskProgress(statusObj: Record<string, unknown>): Promise<void> {
        try {
            const data = (statusObj.data as Record<string, unknown> | undefined) ?? {};
            const taskName = data.taskName as string | undefined;
            const message = data.message as string | undefined;
            const percentComplete = data.percentComplete as number | undefined;
            const metadata = data.metadata as MessageProgressMetadata | undefined;
            const conversationDetailId = data.conversationDetailId as string | undefined;

            this.TaskGraphEvents$.next({
                Kind: (data.Kind as string | undefined) ?? (statusObj.type as string | undefined),
                ParentTaskID: data.ParentTaskID as string | undefined,
                TaskID: data.TaskID as string | undefined,
                TaskName: (data.TaskName as string | undefined) ?? taskName,
                Status: data.Status as string | undefined,
                ErrorMessage: data.ErrorMessage as string | undefined,
                ProgressMessage: (data.ProgressMessage as string | undefined) ?? message,
                ProgressPercent: (data.ProgressPercent as number | undefined) ?? percentComplete,
                CompletedCount: data.CompletedCount as number | undefined,
                TotalCount: data.TotalCount as number | undefined,
                conversationDetailId,
            });

            if (!message) {
                if (!data.ParentTaskID) {
                    LogStatusEx({ message: '[ConversationStreaming] No message content in TaskOrchestrator update', verboseOnly: true });
                }
                return;
            }
            if (!conversationDetailId) {
                if (!data.ParentTaskID) {
                    LogStatusEx({
                        message: '[ConversationStreaming] TaskOrchestrator update missing conversationDetailId',
                        verboseOnly: true,
                        additionalArgs: [{ taskName, message }],
                    });
                }
                return;
            }

            const callbacks = this.callbackRegistry.get(conversationDetailId) ?? [];
            if (callbacks.length === 0) {
                // Expected when progress is handled directly by the GraphQLAIClient
                // fire-and-forget subscription or the message is in a hidden conversation.
                return;
            }

            const progressUpdate: MessageProgressUpdate = {
                message,
                percentComplete,
                taskName,
                conversationDetailId,
                metadata,
                resolver: 'TaskOrchestrator',
            };

            await this.dispatchCallbacks(callbacks, progressUpdate, conversationDetailId);
        } catch (error) {
            console.error('[ConversationStreaming] Error routing TaskOrchestrator progress:', error);
        }
    }

    /**
     * Route a RunAIAgentResolver progress update. Handles both progress messages and
     * completion messages (which include enriched result data and trigger the
     * `completionEvents$` broadcast + active-task cleanup).
     */
    private async routeAgentProgress(statusObj: Record<string, unknown>): Promise<void> {
        try {
            const data = (statusObj.data as Record<string, unknown> | undefined) ?? {};
            const agentRun = data.agentRun as Record<string, unknown> | undefined;
            const progress = data.progress as Record<string, unknown> | undefined;
            const type = data.type as string | undefined;

            // Streamed content chunk — accumulate + surface final-response text.
            if (type === 'streaming') {
                await this.routeStreamingContent(data, agentRun);
                return;
            }

            // Completion message — clear the task, broadcast, and remember for replay.
            if (type === 'complete') {
                const agentRunId = (data.agentRunId as string | undefined) ?? '';
                const conversationDetailId = data.conversationDetailId as string | undefined;
                const success = data.success as boolean | undefined;
                const errorMessage = data.errorMessage as string | undefined;

                if (agentRunId) {
                    const removed = this.context.Tasks.RemoveByAgentRunId(agentRunId);
                    if (removed) {
                        LogStatusEx({
                            message: `[ConversationStreaming] Agent run ${agentRunId} completed, removed from active tasks`,
                            verboseOnly: true,
                        });
                    }
                }

                if (conversationDetailId) {
                    // The run is over — drop any partial stream accumulation for the message.
                    this.streamingAccumulator.delete(conversationDetailId);

                    this.recentCompletions.set(conversationDetailId, {
                        conversationDetailId,
                        agentRunId,
                        timestamp: new Date(),
                    });

                    this.CompletionEvents$.next({
                        conversationDetailId,
                        agentRunId,
                        success,
                        errorMessage,
                    });

                    this.cleanupOldCompletions();

                    LogStatusEx({
                        message: `[ConversationStreaming] Completion broadcast for message ${conversationDetailId} (success: ${String(success)})`,
                        verboseOnly: true,
                    });
                } else {
                    console.warn(
                        `[ConversationStreaming] Completion received without conversationDetailId for agentRunId: ${agentRunId}`
                    );
                }

                return;
            }

            // Regular progress message. The run's own detail wins; the reply row the server stamps on every
            // message covers a run whose payload doesn't carry one.
            const conversationDetailId = (agentRun?.ConversationDetailID ?? data.conversationDetailId) as string | undefined;
            const message = progress?.message as string | undefined;
            const percentComplete = progress?.percentage as number | undefined;
            const stepCount = progress?.stepCount as number | undefined;

            if (!message) {
                LogStatusEx({ message: '[ConversationStreaming] No message content in agent progress update', verboseOnly: true });
                return;
            }
            if (!conversationDetailId) {
                console.warn(
                    '[ConversationStreaming] Agent progress update missing conversationDetailId',
                    { agentName: agentRun?.Agent, message }
                );
                return;
            }

            const callbacks = this.callbackRegistry.get(conversationDetailId) ?? [];
            if (callbacks.length === 0) return;

            const progressUpdate: MessageProgressUpdate = {
                message,
                percentComplete,
                taskName: (agentRun?.Agent as string | undefined) ?? 'Agent',
                conversationDetailId,
                metadata: { agentRun, progress } as MessageProgressMetadata,
                stepCount,
                resolver: 'RunAIAgentResolver',
            };

            await this.dispatchCallbacks(callbacks, progressUpdate, conversationDetailId);
        } catch (error) {
            console.error('[ConversationStreaming] Error routing RunAIAgentResolver progress:', error);
        }
    }

    /**
     * Route a RunAIAgentResolver `type:'streaming'` chunk. Only chunks the server
     * marked with a renderable `kind` (currently 'final-response' — deltas of the
     * user-facing reply) are surfaced; unmarked chunks are raw prompt output (e.g.
     * a Loop agent's streamed JSON turn envelope) and are dropped, preserving the
     * pre-streaming behavior for agents that don't opt in.
     *
     * Deltas are accumulated per message so callbacks always receive the FULL
     * reply text so far (renderers assign, never append). The accumulator entry
     * is cleared on the stream's final chunk and again on run completion.
     */
    private async routeStreamingContent(
        data: Record<string, unknown>,
        agentRun: Record<string, unknown> | undefined
    ): Promise<void> {
        const streaming = data.streaming as
            | { content?: string; isPartial?: boolean; kind?: string }
            | undefined;

        if (streaming?.kind !== 'final-response') {
            return; // raw prompt stream — not user-facing content; keep dropping it
        }

        const conversationDetailId = (agentRun?.ConversationDetailID ?? data.conversationDetailId) as string | undefined;
        if (!conversationDetailId) {
            console.warn('[ConversationStreaming] Streaming chunk missing conversationDetailId', {
                agentName: agentRun?.Agent,
            });
            return;
        }

        // A message can be re-streamed by a different run (retry; overlapping runs;
        // a chunk landing after 'complete' re-created the entry) — key accumulation
        // to the producing run so a dead run's leftover prefix can never splice onto
        // a new stream. agentRunId rides on every streaming payload.
        const agentRunId = (data.agentRunId as string | undefined) ?? '';
        const isPartial = streaming.isPartial !== false;
        const prev = this.streamingAccumulator.get(conversationDetailId);
        const prefix = prev && prev.agentRunId === agentRunId ? prev.text : '';
        const accumulated = prefix + (streaming.content ?? '');
        if (isPartial) {
            this.streamingAccumulator.set(conversationDetailId, { agentRunId, text: accumulated });
        } else {
            this.streamingAccumulator.delete(conversationDetailId);
        }

        // Nothing renderable yet (e.g. a lone empty final chunk) — dispatching an
        // empty string would blank the progress text already in the bubble.
        if (!accumulated) return;

        const callbacks = this.callbackRegistry.get(conversationDetailId) ?? [];
        if (callbacks.length === 0) return;

        const progressUpdate: MessageProgressUpdate = {
            message: accumulated,
            taskName: (agentRun?.Agent as string | undefined) ?? 'Agent',
            conversationDetailId,
            resolver: 'RunAIAgentResolver',
            streaming: {
                content: accumulated,
                isPartial,
                kind: streaming.kind,
            },
        };

        await this.dispatchCallbacks(callbacks, progressUpdate, conversationDetailId);
    }

    /** Invoke every callback registered for `conversationDetailId`, swallowing per-callback errors. */
    private async dispatchCallbacks(
        callbacks: MessageProgressCallback[],
        progressUpdate: MessageProgressUpdate,
        conversationDetailId: string
    ): Promise<void> {
        for (const callback of callbacks) {
            try {
                await callback(progressUpdate);
            } catch (error) {
                console.error(
                    `[ConversationStreaming] Callback error for message ${conversationDetailId}:`,
                    error
                );
                // Continue with other callbacks — one failure shouldn't block the rest.
            }
        }
    }

    /**
     * Record evidence that the transport is genuinely alive: a delivered frame, or the server's
     * connection acknowledgement. Clears the reconnection backoff so the next outage starts from
     * scratch. A bare re-subscribe is not evidence; it succeeds against a dead socket.
     */
    private noteStreamAlive(): void {
        if (this.reconnectionAttempts !== 0) {
            this.reconnectionAttempts = 0;
        }
    }

    /**
     * Clear the backoff whenever the socket reports `connected`. That state follows the server's
     * connection acknowledgement, a real round trip, so a quiet but healthy stream does not start
     * its next outage at the ceiling. Subscribes once for the life of the service.
     */
    private watchSocketAcknowledgement(dataProvider: GraphQLDataProvider): void {
        if (this.socketStateSubscription || !dataProvider.SocketConnectivity$) {
            return;
        }
        this.socketStateSubscription = dataProvider.SocketConnectivity$.subscribe((state) => {
            if (state === 'connected') {
                this.noteStreamAlive();
            }
        });
    }

    /** Schedule a reconnection attempt after a connection error or completion. */
    private scheduleReconnection(): void {
        if (this.reconnectionTimeout) {
            clearTimeout(this.reconnectionTimeout);
        }
        // Chunks published while the subscription is down are gone — appending
        // post-reconnect deltas onto the kept prefix would render a reply with a
        // silent hole in the middle. Drop partial accumulations (the completion
        // flow still delivers the correct final message), which also keeps
        // abandoned entries from lingering for the session.
        this.streamingAccumulator.clear();

        // Exponential backoff with a ceiling, retried for as long as the page lives. Recovery has
        // to be autonomous: no host calls Initialize() outside ngOnInit, so a stream that stopped
        // retrying would stay stopped until a reload.
        const capped = Math.min(
            RECONNECTION_DELAY_MS * 2 ** this.reconnectionAttempts,
            MAX_RECONNECTION_DELAY_MS
        );
        const delay = capped - Math.random() * capped * RECONNECTION_JITTER_RATIO;
        this.reconnectionAttempts++;
        this.reconnecting = true;
        this.connectionStatus$.next('reconnecting');
        this.reconnectionTimeout = setTimeout(() => {
            LogStatusEx({
                message: `[ConversationStreaming] Attempting to reconnect (attempt ${this.reconnectionAttempts})...`,
                verboseOnly: true,
            });
            this.initialized = false;
            this.Initialize();
        }, delay);
    }

    /** Evict completions older than the replay window to bound memory. */
    private cleanupOldCompletions(): void {
        const cutoff = Date.now() - RECENT_COMPLETION_TTL_MS;
        for (const [id, data] of this.recentCompletions) {
            if (data.timestamp.getTime() < cutoff) {
                this.recentCompletions.delete(id);
            }
        }

        const activityCutoff = Date.now() - RUN_ACTIVITY_TTL_MS;
        for (const map of [this.lastHeardAtByRunId, this.lastHeardAtByDetailId]) {
            for (const [id, heardAt] of map) {
                if (heardAt < activityCutoff) {
                    map.delete(id);
                }
            }
        }
    }

    /**
     * Record that a frame naming an agent run or a message arrived, or forget both when the frame
     * completes them.
     *
     * Progress, streaming and completion frames name the run as `data.agentRunId`; the liveness
     * pulse names it as `data.runId`. The message is `data.conversationDetailId`, or the
     * `ConversationDetailID` of the run a progress frame carries.
     */
    private noteActivity(statusObj: Record<string, unknown>): void {
        const data = statusObj.data as Record<string, unknown> | undefined;
        if (!data) {
            return;
        }
        const agentRun = data.agentRun as Record<string, unknown> | undefined;
        const rawRunId = (data.agentRunId ?? data.runId) as string | undefined;
        const rawDetailId = (data.conversationDetailId ?? agentRun?.ConversationDetailID) as string | undefined;
        const isComplete = data.type === 'complete';

        const record = (map: Map<string, number>, rawId: string | undefined): void => {
            if (!rawId || rawId === 'unknown') {
                return;
            }
            const id = NormalizeUUID(rawId);
            if (isComplete) {
                map.delete(id);
            } else {
                map.set(id, Date.now());
            }
        };
        record(this.lastHeardAtByRunId, rawRunId);
        record(this.lastHeardAtByDetailId, rawDetailId);
    }
}
