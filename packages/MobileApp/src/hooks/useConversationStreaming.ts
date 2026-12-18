/**
 * @fileoverview React Native hook binding a chat thread to `@memberjunction/conversations-runtime`'s
 * `ConversationStreaming`, `ConversationTail`, and `ConversationLiveness`.
 *
 * Replaces status polling (`GetConversationDetailStatus`) with:
 * - Real-time progress + token streaming via `ConversationStreaming.RegisterMessageCallback`
 * - Real-time completion notifications via `ConversationStreaming.CompletionEvents$`
 * - Resilient HTTP event tailing (`ConversationTail.Tail`) triggered by `ConversationLiveness`
 *   whenever the WebSocket reconnects or the app returns from background (`AppState -> 'active'`).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import {
    ConversationsRuntime,
    type CompletionEvent,
    type MessageProgressCallback,
    type MessageProgressUpdate,
    type StreamingConnectionStatus,
} from '@memberjunction/conversations-runtime';
import { UUIDsEqual } from '@memberjunction/global';

/** Options for {@link UseConversationStreaming}. */
export interface UseConversationStreamingOptions {
    /** Active conversation ID (hook stays idle when omitted). */
    readonly ConversationId: string | undefined;
    /** Called when an active reply finishes (via push completion or HTTP tail catch-up). */
    readonly OnReplyComplete: (event: CompletionEvent) => void;
    /** Called when liveness signals a reconnect or foreground resume requiring thread reconciliation. */
    readonly OnReconcile: () => void;
}

/** Reactive streaming + liveness state returned by {@link UseConversationStreaming}. */
export interface ConversationStreamingState {
    /** Current streaming connection status from `ConversationStreaming`. */
    readonly ConnectionStatus: StreamingConnectionStatus;
    /** Latest progress message received for the actively tracked reply. */
    readonly ProgressMessage: string | null;
    /** Latest accumulated streamed reply text (when the agent streams final-response deltas). */
    readonly StreamedText: string | null;
    /** Begin tracking a newly accepted AI reply row (`ConversationDetailId`). */
    readonly TrackMessage: (conversationDetailId: string) => void;
    /** Stop tracking the current reply and clear its streaming state + tail cursor. */
    readonly StopTracking: (conversationDetailId?: string) => void;
    /** Explicitly reconcile a tracked message via `ConversationTail.Tail()` over HTTP. */
    readonly TailNow: (conversationDetailId?: string) => Promise<void>;
}

/**
 * Pure helper inspecting a `ConversationTail.Tail()` result and forwarding the newest
 * progress or completion signal to the UI without touching React hooks.
 */
export async function ReconcileMessageWithTail(
    conversationDetailId: string,
    callbacks: {
        OnProgress?: (message: string) => void;
        OnComplete?: (event: CompletionEvent) => void;
        OnReconcile?: () => void;
    },
): Promise<{ StillInFlight: boolean }> {
    const runtime = ConversationsRuntime.Instance;
    const tailResult = await runtime.Tail.Tail(conversationDetailId);

    if (tailResult.Success && tailResult.Events.length > 0) {
        const latest = tailResult.Events[tailResult.Events.length - 1];
        const summary = latest.StepName?.trim() || latest.StepType?.trim();
        if (summary) {
            callbacks.OnProgress?.(summary);
        }
    }

    if (tailResult.Success && !tailResult.IsInFlight) {
        runtime.Tail.Forget(conversationDetailId);
        const failed = tailResult.RunStatus === 'Failed' || tailResult.DetailStatus === 'Error';
        const lastError = [...tailResult.Events].reverse().find((ev) => ev.ErrorMessage)?.ErrorMessage;
        callbacks.OnComplete?.({
            conversationDetailId,
            agentRunId: tailResult.RunID ?? '',
            success: !failed,
            ...(failed && lastError ? { errorMessage: lastError } : {}),
        });
        return { StillInFlight: false };
    }

    callbacks.OnReconcile?.();
    return { StillInFlight: true };
}

/**
 * Wires `ConversationStreaming`, `ConversationTail`, and `ConversationLiveness` for a mobile
 * conversation screen.
 */
export function UseConversationStreaming(
    options: UseConversationStreamingOptions,
): ConversationStreamingState {
    const { ConversationId, OnReplyComplete, OnReconcile } = options;

    const [connectionStatus, setConnectionStatus] = useState<StreamingConnectionStatus>(() =>
        ConversationsRuntime.Instance.Streaming.GetConnectionStatus(),
    );
    const [progressMessage, setProgressMessage] = useState<string | null>(null);
    const [streamedText, setStreamedText] = useState<string | null>(null);

    const trackedIdRef = useRef<string | null>(null);
    const activeCallbackRef = useRef<MessageProgressCallback | null>(null);
    const onReplyCompleteRef = useRef(OnReplyComplete);
    const onReconcileRef = useRef(OnReconcile);
    onReplyCompleteRef.current = OnReplyComplete;
    onReconcileRef.current = OnReconcile;

    const StopTracking = useCallback((detailId?: string) => {
        const runtime = ConversationsRuntime.Instance;
        const targetId = detailId ?? trackedIdRef.current;
        if (targetId && activeCallbackRef.current) {
            runtime.Streaming.UnregisterMessageCallback(targetId, activeCallbackRef.current);
        }
        if (targetId) {
            runtime.Tail.Forget(targetId);
        }
        if (!detailId || (trackedIdRef.current && UUIDsEqual(trackedIdRef.current, detailId))) {
            trackedIdRef.current = null;
            activeCallbackRef.current = null;
            setProgressMessage(null);
            setStreamedText(null);
        }
    }, []);

    const TailNow = useCallback(async (detailId?: string) => {
        const targetId = detailId ?? trackedIdRef.current;
        if (!targetId) {
            onReconcileRef.current();
            return;
        }
        const { StillInFlight } = await ReconcileMessageWithTail(targetId, {
            OnProgress: (msg) => setProgressMessage(msg),
            OnComplete: (ev) => {
                StopTracking(targetId);
                onReplyCompleteRef.current(ev);
            },
            OnReconcile: () => onReconcileRef.current(),
        });
        if (!StillInFlight) {
            StopTracking(targetId);
        }
    }, [StopTracking]);

    const TrackMessage = useCallback((conversationDetailId: string) => {
        const runtime = ConversationsRuntime.Instance;
        if (trackedIdRef.current && !UUIDsEqual(trackedIdRef.current, conversationDetailId)) {
            StopTracking(trackedIdRef.current);
        }

        trackedIdRef.current = conversationDetailId;

        // Handle late-arrival completion if the server finished before registration.
        const recent = runtime.Streaming.GetRecentCompletion(conversationDetailId);
        if (recent) {
            runtime.Streaming.ClearRecentCompletion(conversationDetailId);
            runtime.Tail.Forget(conversationDetailId);
            trackedIdRef.current = null;
            onReplyCompleteRef.current({
                conversationDetailId,
                agentRunId: recent.agentRunId,
                success: true,
            });
            return;
        }

        const cb: MessageProgressCallback = (update: MessageProgressUpdate) => {
            if (update.streaming?.content) {
                setStreamedText(update.streaming.content);
            }
            if (update.message) {
                setProgressMessage(update.message);
            }
        };
        activeCallbackRef.current = cb;
        runtime.Streaming.RegisterMessageCallback(conversationDetailId, cb);
    }, [StopTracking]);

    useEffect(() => {
        if (!ConversationId) return;

        const runtime = ConversationsRuntime.Instance;
        runtime.Streaming.Initialize();
        runtime.Liveness.Initialize(runtime.Streaming.StreamReconnected$);

        const statusSub = runtime.Streaming.GetConnectionStatus$().subscribe((status) => {
            setConnectionStatus(status);
        });

        const completionSub = runtime.Streaming.CompletionEvents$.subscribe((event) => {
            const tracked = trackedIdRef.current;
            if (tracked && UUIDsEqual(tracked, event.conversationDetailId)) {
                runtime.Streaming.ClearRecentCompletion(event.conversationDetailId);
                StopTracking(event.conversationDetailId);
                onReplyCompleteRef.current(event);
            }
        });

        const livenessSub = runtime.Liveness.ReconciliationRequired$.subscribe(() => {
            void TailNow();
        });

        // RN equivalent of browser visibilitychange: returning from background notifies Liveness.
        let prevAppState: AppStateStatus = AppState.currentState;
        const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
            if (prevAppState !== 'active' && nextState === 'active') {
                runtime.Liveness.NotifyTabVisible();
            }
            prevAppState = nextState;
        });

        return () => {
            statusSub.unsubscribe();
            completionSub.unsubscribe();
            livenessSub.unsubscribe();
            appStateSub.remove();
            StopTracking();
        };
    }, [ConversationId, StopTracking, TailNow]);

    return {
        ConnectionStatus: connectionStatus,
        ProgressMessage: progressMessage,
        StreamedText: streamedText,
        TrackMessage,
        StopTracking,
        TailNow,
    };
}
