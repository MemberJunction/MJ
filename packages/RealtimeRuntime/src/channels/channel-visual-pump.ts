/**
 * @fileoverview The **change-driven visual frame pump** — lifted out of the Whiteboard channel so
 * every channel that can show the model pixels does it the same, well-behaved way.
 *
 * The pump decides *when* a frame is worth sending, never *what* a frame looks like (that is the
 * channel's `GetLatestFrame`) and never *how* it reaches the model (that is the injected sink).
 * Its behavior is exactly what the Whiteboard shipped:
 *
 * - **Change-driven, no idle heartbeat.** A frame is produced only because state changed. A static
 *   surface costs nothing: no timer runs, no frame is rendered, no tokens are spent.
 * - **Negotiated cadence.** Frames are paced to the rate the inbound video track was negotiated at
 *   (a model-profile ceiling), clamped to a floor so a fast model never makes the channel spin.
 * - **Leading edge, then trailing settle.** The first change after quiet sends a frame immediately;
 *   changes inside the cooldown arm ONE trailing timer, so the model always ends up seeing the
 *   final resting state of a burst — not an intermediate frame it will never be corrected from.
 * - **Dedupe.** A frame identical to the last one sent is dropped (a user nudging a shape back to
 *   where it was costs nothing).
 * - **One confirmation frame after an agent edit**, with a note telling the model not to narrate
 *   its own change — the agent should *see* what it did without announcing it.
 * - **Only a frame the sink takes counts as sent.** The sink can refuse one: another video source
 *   holds the model's only stream, the channel's source is switched off, or the frame came too soon
 *   after the last. A refused frame is not the dedupe baseline, is not reported, and no confirmation
 *   note goes out without its frame. When the model can see the channel again, {@link VisualPerceptionPump.Refresh}
 *   sends the current picture even though it has not changed.
 *
 * Every frame the sink takes is reported with the **change id** of the state it was captured at, so a
 * consumer can verify that pixels and the state events describing the same moment agree.
 *
 * Standalone (injected clock-free: it reads `Date.now()` and `setTimeout`, both fakeable) so the
 * whole behavior is unit-testable with fake timers and no channel, session or DOM.
 *
 * @module @memberjunction/realtime-runtime
 */

/**
 * Longest time one capture may take. Twice the whiteboard's own 5 s render limit, so a channel's own limit ends a slow
 * capture first and this one only ends a capture that does not return.
 */
const MAX_CAPTURE_MS = 10_000;

/** Why a frame was pushed. */
export type VisualFrameReason = 'change' | 'settle' | 'confirmation';

/** The slice of the shared video bridge the pump writes to. */
export interface VisualFrameSink {
    /**
     * Pushes one base64 JPEG frame; returns whether it was dispatched to the model. `false` when the frame was refused
     * (the session's video source arbiter is sending the model another source, this source is off, or the frame came
     * inside the pacing interval), and the pump then treats it as never sent.
     */
    PushFrame(base64Jpeg: string): boolean;
}

/** How the pump reaches the channel and the session. */
export interface VisualPerceptionPumpHost {
    /** The sink frames are written to, creating it if needed; `null` when there is none (no session/client yet). */
    GetSink(): VisualFrameSink | null;
    /** Whether the session has an established inbound video track — without one the pump is inert. */
    IsInboundVideoEstablished(): boolean;
    /**
     * Whether exposure policy currently lets this channel show the model pixels. Optional: absent means
     * permitted. While `false` the pump captures and sends nothing and drops any pending settle.
     */
    IsPermitted?(): boolean;
    /** The frame cadence the track negotiated, in ms (the caller clamps it to its floor). */
    GetCadenceMs(): number;
    /** Renders the current frame as a base64 JPEG, or `null` when none is available. */
    CaptureFrame(): Promise<string | null>;
    /** The id of the latest state change — read at capture time to tag the frame. */
    GetChangeId(): number;
    /** Reports a frame the sink took (for `Events$`, diagnostics, tests). A refused frame is not reported. */
    OnFramePushed(frame: string, reason: VisualFrameReason, changeId: number): void;
    /** Sends the "do not narrate your own change" note after a confirmation frame the sink took. */
    SendConfirmationNote(changeId: number): void;
    /** Logs a problem; the pump never throws into a timer or an unawaited promise. */
    OnError(context: string, error: unknown): void;
}

/**
 * The change-driven pump. One per channel instance, created by `EnableVisualPerception`.
 */
export class VisualPerceptionPump {
    /**
     * Epoch ms of the last frame offered to the sink, taken or not; 0 before the first. It paces the next capture, so a
     * burst of changes while the sink refuses frames still costs one capture per cadence.
     */
    private lastPushTimestamp = 0;
    /** The last frame the sink took, for dedupe: the picture the model has. */
    private lastPushedFrame: string | null = null;
    /** The trailing settle timer; non-null while armed. */
    private trailingTimer: ReturnType<typeof setTimeout> | null = null;
    /** Monotonic generation counter for in-flight captures. */
    private captureSeq = 0;
    /** True while a CaptureFrame() call for the active generation is in progress. */
    private captureInFlight = false;
    /** True when a change arrived during an active capture and needs a trailing settle once it completes. */
    private pendingSettleAfterCapture = false;
    /** True once Dispose() has been called. */
    private disposed = false;

    constructor(private readonly host: VisualPerceptionPumpHost) {}

    /**
     * A user-originated (or scene-replacing) change happened: push a frame, respecting the cadence.
     * Resolves once the decision has been carried out; never rejects.
     */
    public async OnChange(): Promise<void> {
        try {
            if (!this.canPush()) {
                return;
            }
            if (this.captureInFlight) {
                this.pendingSettleAfterCapture = true;
                return;
            }
            const elapsed = Date.now() - this.lastPushTimestamp;
            const cadenceMs = this.host.GetCadenceMs();
            if (elapsed >= cadenceMs) {
                this.cancelTrailing();
                await this.captureAndPush('change');
            } else {
                this.armTrailing(Math.max(0, cadenceMs - elapsed));
            }
        } catch (error) {
            this.host.OnError('change', error);
        }
    }

    /**
     * An AGENT change succeeded: push exactly one confirmation frame immediately (cancelling any
     * pending settle — the confirmation IS the settled state) and tell the model not to narrate it.
     * No frame, no note, when nothing could be captured; no note when the sink refused the frame, since
     * the model would be told to look at a change it was not shown. When there is no frame and the confirmation
     * replaced a change capture or a pending settle, a trailing settle shows that change.
     */
    public async Confirm(): Promise<void> {
        try {
            if (!this.canPush()) {
                return;
            }
            const replacesChange = this.captureInFlight || this.pendingSettleAfterCapture || this.trailingTimer !== null;
            this.cancelTrailing();
            this.pendingSettleAfterCapture = false;
            const seq = ++this.captureSeq;
            this.captureInFlight = true;
            let frame: string | null = null;
            try {
                const changeId = this.host.GetChangeId();
                frame = await this.captureFrame();
                if (this.disposed || seq !== this.captureSeq || !this.canPush()) {
                    return;
                }
                if (frame && this.push(frame, 'confirmation', changeId) && !this.disposed && seq === this.captureSeq) {
                    this.host.SendConfirmationNote(changeId);
                }
            } finally {
                if (seq === this.captureSeq) {
                    this.captureInFlight = false;
                    this.pendingSettleAfterCapture ||= replacesChange && !frame;
                    this.schedulePendingSettle();
                }
            }
        } catch (error) {
            this.host.OnError('confirmation', error);
        }
    }

    /**
     * The model can see this channel again after a time it could not: the channel's video source is being sent to the
     * model again, after another source held its only stream or after the source was off. The model's picture of the
     * channel is stale, so the dedupe frame is forgotten and the current picture is pushed even if it has not changed,
     * respecting the cadence. Resolves once the decision has been carried out; never rejects.
     */
    public Refresh(): Promise<void> {
        if (this.disposed) {
            return Promise.resolve();
        }
        this.lastPushedFrame = null;
        return this.OnChange();
    }

    /** Cancels pending trailing settles and invalidates any in-flight capture without forgetting the dedupe frame. */
    public CancelPending(): void {
        this.captureSeq++;
        this.captureInFlight = false;
        this.pendingSettleAfterCapture = false;
        this.cancelTrailing();
    }

    /** Stops the pump, cancels pending timers, invalidates in-flight captures, and forgets the dedupe frame. Call at teardown. */
    public Dispose(): void {
        this.disposed = true;
        this.captureSeq++;
        this.captureInFlight = false;
        this.pendingSettleAfterCapture = false;
        this.cancelTrailing();
        this.lastPushedFrame = null;
    }

    /** Whether a frame can be pushed right now (active, permitted, a sink exists and the video track is up). */
    private canPush(): boolean {
        return !this.disposed && this.isPermitted() && this.host.GetSink() !== null && this.host.IsInboundVideoEstablished();
    }

    /** Exposure policy's verdict; a host that has no policy permits everything. */
    private isPermitted(): boolean {
        return this.host.IsPermitted ? this.host.IsPermitted() : true;
    }

    /** Asks the host for the current frame; rejects when the host does not answer within {@link MAX_CAPTURE_MS}. */
    private async captureFrame(): Promise<string | null> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeLimit = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`Frame capture did not return within ${MAX_CAPTURE_MS} ms`)), MAX_CAPTURE_MS);
        });
        try {
            return await Promise.race([this.host.CaptureFrame(), timeLimit]);
        } finally {
            clearTimeout(timer);
        }
    }

    /** Captures the current frame and pushes it unless it duplicates the last one or was superseded. */
    private async captureAndPush(reason: VisualFrameReason): Promise<void> {
        const seq = ++this.captureSeq;
        this.captureInFlight = true;
        try {
            const changeId = this.host.GetChangeId();
            const frame = await this.captureFrame();
            if (this.disposed || seq !== this.captureSeq || !this.canPush()) {
                return;
            }
            if (frame && frame !== this.lastPushedFrame) {
                this.push(frame, reason, changeId);
            }
        } finally {
            if (seq === this.captureSeq) {
                this.captureInFlight = false;
                this.schedulePendingSettle();
            }
        }
    }

    /** Arms a trailing settle when a change arrived during an active capture. */
    private schedulePendingSettle(): void {
        if (!this.pendingSettleAfterCapture) {
            return;
        }
        this.pendingSettleAfterCapture = false;
        if (!this.canPush()) {
            return;
        }
        const elapsed = Date.now() - this.lastPushTimestamp;
        const cadenceMs = this.host.GetCadenceMs();
        this.armTrailing(Math.max(0, cadenceMs - elapsed));
    }

    /** Arms the single trailing settle timer if it is not already armed. */
    private armTrailing(delayMs: number): void {
        if (this.trailingTimer !== null) {
            return;
        }
        this.trailingTimer = setTimeout(() => {
            this.trailingTimer = null;
            void this.settle();
        }, delayMs);
    }

    /** The trailing settle: push the resting frame if the track is still up and it changed. */
    private async settle(): Promise<void> {
        try {
            if (!this.canPush()) {
                return;
            }
            if (this.captureInFlight) {
                this.pendingSettleAfterCapture = true;
                return;
            }
            const elapsed = Date.now() - this.lastPushTimestamp;
            const cadenceMs = this.host.GetCadenceMs();
            if (elapsed < cadenceMs) {
                this.armTrailing(Math.max(0, cadenceMs - elapsed));
                return;
            }
            await this.captureAndPush('settle');
        } catch (error) {
            this.host.OnError('settle', error);
        }
    }

    private cancelTrailing(): void {
        if (this.trailingTimer !== null) {
            clearTimeout(this.trailingTimer);
            this.trailingTimer = null;
        }
    }

    /**
     * Offers a frame to the sink. Only a frame the sink took becomes the dedupe baseline and is reported; the attempt
     * paces the next one either way.
     *
     * @returns Whether the sink took the frame.
     */
    private push(frame: string, reason: VisualFrameReason, changeId: number): boolean {
        this.lastPushTimestamp = Date.now();
        if (!this.host.GetSink()?.PushFrame(frame)) {
            return false;
        }
        this.lastPushedFrame = frame;
        this.host.OnFramePushed(frame, reason, changeId);
        return true;
    }
}
