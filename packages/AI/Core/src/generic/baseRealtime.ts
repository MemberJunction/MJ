import { BaseModel } from "./baseModel";
import { CreateCancellationError } from "./cancellation";
import type { RealtimeReasoningPlane, RealtimeTurnDetectionSettings } from "./modelConfiguration";
import {
    RealtimeConversationMemory,
    type RealtimeContextNoteOptions,
    type RealtimeMemoryEntry,
    type RealtimeMemorySeed,
} from "./realtimeConversationMemory";
import {
    DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS,
    DEFAULT_REALTIME_SOFT_RECONNECT_WINDOW_SECONDS,
    MAX_REALTIME_RAPID_RECONNECTS,
    REALTIME_RAPID_RECONNECT_WINDOW_MS,
    RealtimeReconnectController,
    type RealtimeReconnectContext,
    type RealtimeReconnectFailureCode,
    type RealtimeReconnectReason,
} from "./realtimeSessionResumption";
import type { RealtimeTrackDescriptor, RealtimeTrackUsageBasis } from "./realtimeTracks";
import type { RealtimeVideoFrame } from "./realtimeVideoOutput";

export {
    DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS,
    DEFAULT_REALTIME_SOFT_RECONNECT_WINDOW_SECONDS,
    MAX_REALTIME_RAPID_RECONNECTS,
    REALTIME_RAPID_RECONNECT_WINDOW_MS,
    RealtimeReconnectController,
    type RealtimeReconnectContext,
    type RealtimeReconnectFailureCode,
};

/** Extracted timing and resumption settings from a session or model configuration bag. */
export interface ExtractedRealtimeTimingConfig {
    readonly ConnectionMaxSeconds?: number;
    readonly SessionMaxSeconds?: number;
    readonly ReconnectBufferSeconds?: number;
    readonly TrustNativeResumption?: boolean;
    readonly ZeroDataRetention?: boolean;
}

/** Resolved effective timing and resumption settings for a server or client realtime session. */
export interface ResolvedRealtimeTiming {
    /** Effective single-connection duration in seconds (`min(driverDefault, configured, runtimeCap)`). */
    readonly ConnectionMaxSeconds?: number;
    /** Credential or session token lifetime in seconds (used to schedule credential/relay refresh). */
    readonly SessionMaxSeconds?: number;
    /** Buffer in seconds before `ConnectionMaxSeconds` at which proactive reconnect begins. */
    readonly ReconnectBufferSeconds: number;
    /** Whether native resumption handles are trusted on the active session/topology. */
    readonly TrustNativeResumption: boolean;
}

/**
 * A JSON-serializable value. Used to type open configuration bags and JSON-schema
 * objects at the Core layer without resorting to `any`.
 */
export type JSONValue =
    | string
    | number
    | boolean
    | null
    | JSONValue[]
    | { [key: string]: JSONValue };

/**
 * A JSON object — the common shape for a JSON-schema document or an open,
 * provider-specific configuration bag.
 */
export type JSONObject = { [key: string]: JSONValue };

/**
 * Closed configuration value accepted at realtime driver boundaries.
 */
export type RealtimeConfigValue = JSONValue;

/**
 * Open key-value configuration record accepted across realtime drivers and helpers.
 */
export type RealtimeConfigRecord = { [key: string]: RealtimeConfigValue | undefined };

function readRealtimeBagProperty(bag: object, key: string): RealtimeConfigValue | undefined {
    if (key in bag) {
        return Reflect.get(bag, key);
    }
    return undefined;
}

/**
 * Extracts `connectionMaxSeconds`, `sessionMaxSeconds`, `reconnectBufferSeconds`,
 * `trustNativeResumption`, and `zeroDataRetention` (in either camelCase or PascalCase) from an
 * open configuration bag. Non-integer fractions are rejected (never floored), matching
 * {@link ClampSessionSecondsValue}.
 */
export function ExtractRealtimeTimingConfig(
    bag: object | null | undefined
): ExtractedRealtimeTimingConfig {
    if (!bag || typeof bag !== 'object') {
        return {};
    }
    const rawConn = readRealtimeBagProperty(bag, 'connectionMaxSeconds') ?? readRealtimeBagProperty(bag, 'ConnectionMaxSeconds');
    const rawSess = readRealtimeBagProperty(bag, 'sessionMaxSeconds') ?? readRealtimeBagProperty(bag, 'SessionMaxSeconds');
    const rawBuf = readRealtimeBagProperty(bag, 'reconnectBufferSeconds') ?? readRealtimeBagProperty(bag, 'ReconnectBufferSeconds');
    const rawTrust = readRealtimeBagProperty(bag, 'trustNativeResumption') ?? readRealtimeBagProperty(bag, 'TrustNativeResumption');
    const rawZdr = readRealtimeBagProperty(bag, 'zeroDataRetention') ?? readRealtimeBagProperty(bag, 'ZeroDataRetention');

    const connectionMaxSeconds = ClampSessionSecondsValue(typeof rawConn === 'number' ? rawConn : undefined);
    const sessionMaxSeconds = ClampSessionSecondsValue(typeof rawSess === 'number' ? rawSess : undefined);
    const reconnectBufferSeconds = ClampSessionSecondsValue(typeof rawBuf === 'number' ? rawBuf : undefined);
    const trustNativeResumption = typeof rawTrust === 'boolean' ? rawTrust : undefined;
    const zeroDataRetention = typeof rawZdr === 'boolean' ? rawZdr : undefined;

    return {
        ...(connectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: connectionMaxSeconds } : {}),
        ...(sessionMaxSeconds !== undefined ? { SessionMaxSeconds: sessionMaxSeconds } : {}),
        ...(reconnectBufferSeconds !== undefined ? { ReconnectBufferSeconds: reconnectBufferSeconds } : {}),
        ...(trustNativeResumption !== undefined ? { TrustNativeResumption: trustNativeResumption } : {}),
        ...(zeroDataRetention !== undefined ? { ZeroDataRetention: zeroDataRetention } : {}),
    };
}

/**
 * Single Core timing resolver shared by `StartSession` (`BaseRealtimeSession`), `CreateClientSession`
 * (`BaseRealtimeModel`), and `RealtimeClientSessionService`.
 *
 * Rules:
 * - `ConnectionMaxSeconds`: metadata (`configured.ConnectionMaxSeconds`) narrows the driver's provider
 *   ceiling (`DriverDefaultConnectionSeconds`) and any state-dependent `RuntimeCapSeconds` via
 *   {@link ClampSessionSecondsValue}, never widening past a hard provider ceiling.
 * - `SessionMaxSeconds`: credential / session token lifetime in seconds, never conflated with
 *   `ConnectionMaxSeconds`.
 * - `TrustNativeResumption`: forced `false` when `ZeroDataRetention` is `true`; otherwise explicit
 *   `configured.TrustNativeResumption` overrides `DefaultTrustNativeResumption`.
 */
export function ResolveRealtimeTiming(options: {
    Config?: object | null;
    DriverDefaultConnectionSeconds?: number;
    RuntimeCapSeconds?: number;
    DriverDefaultBufferSeconds?: number;
    DefaultTrustNativeResumption?: boolean;
    ZeroDataRetention?: boolean;
}): ResolvedRealtimeTiming {
    const extracted = ExtractRealtimeTimingConfig(options.Config);
    const connectionMaxSeconds = ClampSessionSecondsValue(
        options.RuntimeCapSeconds,
        extracted.ConnectionMaxSeconds,
        options.DriverDefaultConnectionSeconds
    );
    const sessionMaxSeconds = extracted.SessionMaxSeconds;
    const reconnectBufferSeconds =
        extracted.ReconnectBufferSeconds ??
        options.DriverDefaultBufferSeconds ??
        DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS;
    const zeroDataRetention = options.ZeroDataRetention === true || extracted.ZeroDataRetention === true;
    const trustNativeResumption =
        zeroDataRetention
            ? false
            : (extracted.TrustNativeResumption ?? options.DefaultTrustNativeResumption ?? false);

    return {
        ...(connectionMaxSeconds !== undefined ? { ConnectionMaxSeconds: connectionMaxSeconds } : {}),
        ...(sessionMaxSeconds !== undefined ? { SessionMaxSeconds: sessionMaxSeconds } : {}),
        ReconnectBufferSeconds: reconnectBufferSeconds,
        TrustNativeResumption: trustNativeResumption,
    };
}

/** Narrows an optional `JSONValue` or record config bag without unsafe casts at call sites. */
export function AsConfigRecord(
    config: JSONValue | object | undefined
): RealtimeConfigRecord | undefined {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        return undefined;
    }
    return config as RealtimeConfigRecord;
}

/**
 * Base class for real-time, full-duplex, tool-calling models.
 *
 * `BaseRealtimeModel` is the lowest-level primitive for streaming, bidirectional models
 * (e.g. Google Gemini Live, OpenAI GPT Realtime, and — as a fast-follow — the Eleven Labs
 * stack). It is a sibling of {@link BaseModel}-derived capability classes such as `BaseLLM`
 * and `BaseAudioGenerator`, and is resolved through the MemberJunction `ClassFactory` by
 * `AIModelType` + `DriverClass`.
 *
 * The contract is deliberately **modality-agnostic** — *streaming, full-duplex, tool-calling* —
 * so the same primitive covers voice now and video later. It is distinct from
 * `BaseAudioGenerator`, which is request/response STT/TTS (a different shape, not the
 * real-time path).
 *
 * **Driver registration:** Concrete drivers ship in the respective `@memberjunction/ai-*`
 * provider packages and self-register via the class factory, e.g.
 * `@RegisterClass(BaseRealtimeModel, 'GeminiRealtime')`. The associated `MJ: AI Models`
 * are typed with the `AIModelType` value **`Realtime`**.
 *
 * ## DRIVER AUTHOR OBLIGATIONS
 *
 * Hard-won, provider-independent rules every server-side realtime driver (and its
 * client-direct twin — see `BaseRealtimeClient` in `@memberjunction/ai-realtime-client`)
 * MUST honor. Most were paid for in live debugging; do not relearn them:
 *
 * 1. **Silent exit from "speaking" after a tool call.** When the model emits a tool call,
 *    the host typically shows its own busy ("thinking") indicator while the tool executes.
 *    A driver that surfaces UI state must leave any "speaking" state *silently* (no state
 *    emission) at tool-call time so the turn's trailing frames don't clobber the host's
 *    indicator.
 * 2. **Busy-flag release on tool-call emission (deadlock guard).** A tool-call frame means
 *    the model has yielded the floor pending the result. Any internal "response active" /
 *    busy flag MUST be cleared at that point — otherwise the eventual `SendToolResult` (or
 *    a queued send) deadlocks waiting for a turn boundary that will never arrive until
 *    after the result is sent.
 * 3. **Playback flush + honest playback reporting on interruption.** On a true barge-in the
 *    driver (or its client twin) must flush any locally-owned audio playback and report
 *    "audio playing = false" promptly — stale queued audio after an interruption is a
 *    product bug, not a nicety.
 * 4. **Text injection must NOT echo a user transcript.** A "send typed text" capability
 *    must not synthesize a user-role transcript event for the injected text — the host owns
 *    the local echo and would render the message twice.
 * 5. **Tool-result delivery invariant.** Every tool result fed back via
 *    {@link IRealtimeSession.SendToolResult} must EVENTUALLY be voiced/processed by the
 *    model and must never be dropped. If the provider rejects overlapping generation
 *    triggers, the driver queues the result's trigger behind the in-flight response and
 *    flushes it at the next turn boundary. The result must also trigger generation where
 *    the provider holds it: Gemini continues after a tool result on its own, unless a
 *    context note's client content (`turnComplete: false`) left the turn open; then the
 *    driver closes the turn after the result, or the model stays silent.
 * 6. **Token/credential expiry surfaces as a FATAL error.** When the session's credential
 *    dies (ephemeral token expiry, auth revocation), the driver must surface it through
 *    {@link IRealtimeSession.OnError} with `Fatal: true` so the consumer finalizes cleanly
 *    instead of idling forever on a dead socket.
 * 7. **"Ready" only after the session config is applied.** A driver (or client twin) must
 *    not report the session as live/listening until the server-built session config
 *    (system prompt + tools) has actually been applied to the provider socket — otherwise
 *    early turns run against an unconfigured model.
 * 8. **`SessionConfig` is a private pact.** The {@link ClientRealtimeSessionConfig.SessionConfig}
 *    payload a server driver mints is consumed ONLY by the same-keyed client driver. Hosts
 *    and intermediaries treat it as an opaque blob; its shape may change between the two
 *    driver halves without notice.
 *
 * @abstract
 */

/**
 * Emits a realtime-driver diagnostic line, but ONLY when verbose logging is enabled
 * (`MJ_VERBOSE=true|1|yes`). These traces — turn boundaries, activity windows, response gating,
 * barge-in — are invaluable when debugging a live session but far too chatty for normal operation,
 * so they stay dark unless verbose mode is explicitly turned on. Shared here so every realtime driver
 * and its session twin (OpenAI, Gemini, …) gate diagnostics through one consistent switch. The truthy
 * set matches `@memberjunction/core`'s `IsVerboseLoggingEnabled` so a single `MJ_VERBOSE` flag governs
 * verbose output across the whole stack.
 *
 * @param message The diagnostic message, already prefixed by the caller (e.g. `[GeminiRealtime][diag] …`).
 */
export function RealtimeDiagLog(message: string): void {
    // Browser client drivers (e.g. GeminiRealtimeClient's transport handlers) call this too, and a
    // browser has no `process`: an unguarded read throws and aborts the caller before it can surface
    // the provider's close/error. No `process` means no MJ_VERBOSE, so diagnostics stay dark.
    if (typeof process === 'undefined' || !process.env) {
        return;
    }
    const v = (process.env.MJ_VERBOSE ?? '').toLowerCase();
    if (v === 'true' || v === '1' || v === 'yes') {
        // Strip all control characters (C0/C1, incl. CR/LF/VT/FF/ESC/NEL) plus Unicode
        // line/paragraph separators, to prevent log injection (CWE-117).
        // The trailing `.replace(/\n|\r/g, '')` is a runtime no-op (CR/LF are already gone); it is
        // the exact form CodeQL's js/log-injection sanitizer model recognizes, which the
        // replace-with-space above is not.
        const sanitized = message.replace(/[\r\n\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/\n|\r/g, '');
        // eslint-disable-next-line no-console
        console.log(sanitized);
    }
}

/**
 * How faithfully a driver honours one normalized turn-detection field.
 * - `'exact'` — the value reaches the provider as the author wrote it (modulo spelling).
 * - `'approximate'` — the driver translates it onto a coarser or different provider quantity (a ladder,
 *   a bucket), so the provider behaves like the request but not to the same precision.
 */
export type TurnSettingFidelity = 'exact' | 'approximate';

/**
 * The normalized turn settings a driver honours, keyed by field, with fidelity. A field absent from
 * the map is ignored by the driver; an absent map means the driver maps none. A listed field can
 * still depend on `Mode`: OpenAI-protocol drivers (OpenAI, Eleven Realtime) apply `Eagerness` only
 * with `Mode: 'semanticVad'`.
 */
export type SupportedTurnSettingsMap = Readonly<Partial<Record<keyof RealtimeTurnDetectionSettings, TurnSettingFidelity>>>;

/**
 * Controls whether a realtime session synthesizes outbound speech audio or runs strictly silent (text/tool-only).
 * - `'audio-and-text'` (default): normal duplex voice session with audio output + captions.
 * - `'listen-only'`: inbound audio transcription + tool calls + text responses only, zero audible output playback.
 */
export type RealtimeOutputMode = 'audio-and-text' | 'listen-only';

/**
 * How turns are triggered when a realtime session runs in {@link RealtimeOutputMode} `'listen-only'`.
 * - `'vad-silent'`: provider VAD triggers silent text/tool responses automatically on speech pauses.
 * - `'transcript-cadence'` (default): provider auto-response is disabled; runtime schedules debounced silent analysis turns.
 * - `'manual'`: provider auto-response is disabled; only explicit host/user triggers initiate model responses.
 */
export type ListenOnlyTurnCadence = 'vad-silent' | 'transcript-cadence' | 'manual';

/** Configuration knobs for {@link RealtimeOutputMode} `'listen-only'` sessions. */
export interface RealtimeListenOnlyOptions {
    /** How turns trigger when audio output is disabled. Default `'transcript-cadence'`. */
    readonly TurnCadence?: ListenOnlyTurnCadence;
    /** Minimum quiet/batch window (ms) before triggering analysis in `'transcript-cadence'`. */
    readonly CadenceDebounceMs?: number;
    /** Minimum new transcript chars accumulated before a cadence turn runs. */
    readonly MinNewTranscriptChars?: number;
}

/** Type guard for {@link RealtimeOutputMode}. */
export function IsRealtimeOutputMode<T>(value: T): value is T & RealtimeOutputMode {
    return value === 'audio-and-text' || value === 'listen-only';
}

/**
 * Monotonic narrowing across {@link RealtimeOutputMode} layers: `'listen-only'` always wins over
 * `'audio-and-text'` so a downstream host or refresh can never widen a silent session back to spoken audio.
 */
export function MinRealtimeOutputMode(
    ...modes: ReadonlyArray<RealtimeOutputMode | null | undefined>
): RealtimeOutputMode {
    for (const mode of modes) {
        if (mode === 'listen-only') {
            return 'listen-only';
        }
    }
    return 'audio-and-text';
}

/**
 * Static, instance-free facts about a realtime driver, read before any session exists.
 * Open on purpose: later facts are added here.
 */
export interface RealtimeDriverFacts {
    /**
     * The longest one session can run, in seconds, as MJ runs it — after the driver's own
     * mitigations (reconnect, token refresh). `undefined` means unknown; never put a guess here.
     * Positive integers only.
     */
    ProviderMaxSessionSeconds?: number;

    /**
     * The normalized {@link RealtimeTurnDetectionSettings} fields this driver maps to its provider, with
     * fidelity. Declare only what the driver's mapping actually sends; leave the key off when it maps none.
     */
    SupportedTurnSettings?: SupportedTurnSettingsMap;

    /**
     * Whether this driver supports native provider-side text-only output (e.g. OpenAI `output_modalities: ['text']`)
     * without synthesizing/billing output audio tokens. Used by vendor/model selection to prefer text-only drivers
     * for `'listen-only'` sessions when no model is explicitly pinned.
     */
    SupportsTrueTextOnlyOutput?: boolean;
}

/**
 * The ONE place a driver instance's static {@link BaseRealtimeModel.DriverFacts} is read.
 * Runtime reads go through here so a subclass's own static wins over the base default.
 */
export function RealtimeDriverFactsOf(driver: BaseRealtimeModel): Readonly<RealtimeDriverFacts> {
    return (driver.constructor as typeof BaseRealtimeModel).DriverFacts;
}

/**
 * The ONE implementation of the session-cap rule, shared by the drivers ({@link BaseRealtimeModel.ClampSessionSeconds})
 * and the MJAPI relay: returns the smallest candidate that is a positive integer; ignores `undefined`,
 * `null`, `0`, negatives, fractions (rejected, never floored: no guessing), `NaN`, `Infinity` and non-numbers.
 * `undefined` when none qualifies.
 */
export function ClampSessionSecondsValue(...candidates: ReadonlyArray<number | null | undefined>): number | undefined {
    let smallest: number | undefined;
    for (const c of candidates) {
        if (typeof c !== 'number' || !Number.isInteger(c) || c <= 0) continue;
        if (smallest === undefined || c < smallest) smallest = c;
    }
    return smallest;
}

/** A tool result sent while a reconnect was moving the session; see `BaseRealtimeSession.holdToolResultDuringReconnect`. */
interface HeldRealtimeToolResult {
    readonly CallID: string;
    readonly Output: string;
    readonly TaskRevision?: number;
}

/** Readiness lifecycle state for a {@link RealtimeReadinessGate}. */
export type RealtimeReadinessState = 'pending' | 'ready' | 'failed';

interface ReadinessWaiter {
    readonly Resolve: () => void;
    readonly Reject: (error: Error) => void;
}

function unrefTimerIfSupported(timer: ReturnType<typeof setTimeout>): void {
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
        timer.unref();
    }
}

/**
 * Coordinates asynchronous connection/configuration readiness for realtime sessions with
 * per-caller timeout and {@link AbortSignal} cancellation.
 *
 * Each {@link Wait} call manages its own timer and `abort` listener independently and cleans
 * them up deterministically on every settlement path (ready, failure, timeout, or abort), so
 * one caller cancelling or timing out never affects other concurrent waiters.
 */
export class RealtimeReadinessGate {
    private state: RealtimeReadinessState;
    private failureError: Error | null = null;
    private readonly waiters = new Set<ReadinessWaiter>();

    /**
     * @param subject Human-readable label used in timeout and cancellation error messages.
     * @param initialState Starting readiness state (`'pending'` when awaiting an async handshake, `'ready'` when already live).
     */
    constructor(
        private readonly subject: string = 'Realtime session',
        initialState: Exclude<RealtimeReadinessState, 'failed'> = 'ready'
    ) {
        this.state = initialState;
    }

    /** Current readiness lifecycle state. */
    public get State(): RealtimeReadinessState {
        return this.state;
    }

    /** Whether the gate is currently ready. */
    public get IsReady(): boolean {
        return this.state === 'ready';
    }

    /** Transitions the gate to `'ready'` and resolves all waiting callers. */
    public MarkReady(): void {
        if (this.state === 'ready') {
            return;
        }
        this.state = 'ready';
        this.failureError = null;
        this.resolveAllWaiters();
    }

    /** Transitions the gate to `'failed'` and rejects all waiting callers. */
    public Fail(error: Error | string): void {
        const normalized = error instanceof Error ? error : new Error(error);
        this.state = 'failed';
        this.failureError = normalized;
        this.rejectAllWaiters(normalized);
    }

    /** Resets the gate back to `'pending'` (for example, before a reconnect attempt). */
    public Reset(): void {
        this.state = 'pending';
        this.failureError = null;
    }

    /**
     * Awaits readiness until {@link MarkReady} fires, {@link Fail} is called, `timeoutMs` expires,
     * or `signal` aborts.
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves when ready or rejects on timeout, abort, or failure.
     */
    public Wait(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) {
            return Promise.reject(CreateCancellationError({ signal, provider: this.subject }));
        }
        if (this.state === 'ready') {
            return Promise.resolve();
        }
        if (this.state === 'failed') {
            return Promise.reject(this.failureError ?? new Error(`${this.subject} failed before becoming ready`));
        }
        const immediateRejection = this.validateTimeoutWhilePending(timeoutMs);
        if (immediateRejection) {
            return Promise.reject(immediateRejection);
        }
        return this.awaitPendingReadiness(timeoutMs, signal);
    }

    private validateTimeoutWhilePending(timeoutMs: number | undefined): Error | null {
        if (timeoutMs === undefined) {
            return null;
        }
        if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs)) {
            return new RangeError(`${this.subject} WaitForReady timeoutMs must be a valid number`);
        }
        if (timeoutMs <= 0) {
            return new Error(`${this.subject} did not become ready within ${timeoutMs}ms`);
        }
        return null;
    }

    private awaitPendingReadiness(timeoutMs: number | undefined, signal: AbortSignal | undefined): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | null = null;
            let onAbort: (() => void) | null = null;

            const cleanup = (): void => {
                settled = true;
                this.waiters.delete(waiter);
                if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                }
                if (signal && onAbort) {
                    signal.removeEventListener('abort', onAbort);
                    onAbort = null;
                }
            };

            const waiter: ReadinessWaiter = {
                Resolve: (): void => {
                    if (settled) return;
                    cleanup();
                    resolve();
                },
                Reject: (err: Error): void => {
                    if (settled) return;
                    cleanup();
                    reject(err);
                },
            };

            this.waiters.add(waiter);

            if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) {
                timer = setTimeout(() => {
                    waiter.Reject(new Error(`${this.subject} did not become ready within ${timeoutMs}ms`));
                }, timeoutMs);
                unrefTimerIfSupported(timer);
            }

            if (signal) {
                onAbort = (): void => {
                    waiter.Reject(CreateCancellationError({ signal, provider: this.subject }));
                };
                signal.addEventListener('abort', onAbort, { once: true });
                if (signal.aborted) {
                    onAbort();
                }
            }
        });
    }

    private resolveAllWaiters(): void {
        const snapshot = Array.from(this.waiters);
        for (const waiter of snapshot) {
            waiter.Resolve();
        }
    }

    private rejectAllWaiters(error: Error): void {
        const snapshot = Array.from(this.waiters);
        for (const waiter of snapshot) {
            waiter.Reject(error);
        }
    }
}

/**
 * Shared base class for server-hosted `IRealtimeSession` instances returned by `BaseRealtimeModel.StartSession`.
 *
 * Holds per-session state (connection duration timer, `RealtimeConversationMemory`, resumption handle,
 * and reconnect retry loop) so `BaseRealtimeModel` remains stateless across concurrent sessions and so
 * callers holding the outer `IRealtimeSession` reference keep the exact same session object across
 * internal socket swaps.
 */
export abstract class BaseRealtimeSession implements IRealtimeSession {
    protected readonly readinessGate = new RealtimeReadinessGate('Realtime session', 'ready');
    protected readonly conversationMemory = new RealtimeConversationMemory({ Log: RealtimeDiagLog });
    protected configuredCallDurationSeconds: number | undefined;
    protected configuredSessionMaxSeconds: number | undefined;
    protected configuredReconnectBufferSeconds: number = DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS;
    protected configuredTrustNativeResumption: boolean | undefined;
    protected configuredZeroDataRetention: boolean | undefined;
    protected turnOpen = false;
    protected readonly pendingToolCallNames = new Map<string, string>();
    protected callsFromBeforeReseed = new Set<string>();
    protected closedByConsumer = false;
    protected readonly reconnectController: RealtimeReconnectController;
    /** Tool results held while a reconnect moved the session, oldest first; see {@link holdToolResultDuringReconnect}. */
    private heldToolResults: HeldRealtimeToolResult[] = [];
    /** Optional async hook run before a reconnect builds its seed (e.g. rolling call compaction). */
    private preRolloverHook: ((memory: RealtimeConversationMemory) => Promise<void>) | null = null;

    constructor(
        protected readonly model?: BaseRealtimeModel,
        config?: object | null
    ) {
        this.reconnectController = new RealtimeReconnectController({
            Reconnect: (context) => this.Reconnect(context),
            PrepareAttempt: () => (this.preRolloverHook ? this.runPreRolloverHook() : undefined),
            OnReconnectFailed: (error, code) => {
                this.dropHeldToolResults('the reconnect failed');
                this.onReconnectFailed(error, code);
            },
            OnReconnecting: (reason) => this.onReconnecting(reason),
            OnReconnected: (usedNativeResumption) => {
                if (!usedNativeResumption && this.pendingToolCallNames.size > 0) {
                    this.callsFromBeforeReseed = new Set(this.pendingToolCallNames.keys());
                }
                this.turnOpen = false;
                this.ArmConnectionDurationTimer();
                this.onReconnected(usedNativeResumption);
                // Last: after callsFromBeforeReseed is rebuilt (a reseeded connection gets a held result as a
                // late-result note) and after the driver's hook, which may reset the turn state the result sets.
                this.replayHeldToolResults();
            },
            BuildSeed: () => this.buildSeedOrNull(),
            IsIdle: () => !this.turnOpen && this.pendingToolCallNames.size === 0,
            TrustsNativeResumption: () => this.TrustsNativeResumption,
            RequiresPostTurnHandle: () => this.RequiresPostTurnResumptionHandle,
            Log: RealtimeDiagLog,
        });
        this.ApplySessionTimingConfig(config);
    }

    /**
     * Registers (or clears) an optional async pre-rollover hook invoked before a reconnect builds its
     * conversation seed — e.g. to fold older turns into a pinned `rolling_call_summary` state note.
     */
    public SetPreRolloverHook(hook: ((memory: RealtimeConversationMemory) => Promise<void>) | null): void {
        this.preRolloverHook = hook;
    }

    /** Runs the optional pre-rollover hook, swallowing non-fatal errors so rollover never stalls. */
    private async runPreRolloverHook(): Promise<void> {
        if (!this.preRolloverHook) {
            return;
        }
        try {
            await this.preRolloverHook(this.conversationMemory);
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            RealtimeDiagLog(`[BaseRealtimeSession][diag] Pre-rollover compaction hook failed (continuing rollover): ${msg}`);
        }
    }

    /** Extracts timing and native-resumption overrides from a session configuration bag. */
    public ApplySessionTimingConfig(config: object | null | undefined): void {
        const extracted = ExtractRealtimeTimingConfig(config);
        if (extracted.ConnectionMaxSeconds !== undefined) {
            this.configuredCallDurationSeconds = extracted.ConnectionMaxSeconds;
        }
        if (extracted.SessionMaxSeconds !== undefined) {
            this.configuredSessionMaxSeconds = extracted.SessionMaxSeconds;
        }
        if (extracted.ReconnectBufferSeconds !== undefined) {
            this.configuredReconnectBufferSeconds = extracted.ReconnectBufferSeconds;
        }
        if (extracted.TrustNativeResumption !== undefined) {
            this.configuredTrustNativeResumption = extracted.TrustNativeResumption;
        }
        if (extracted.ZeroDataRetention !== undefined) {
            this.configuredZeroDataRetention = extracted.ZeroDataRetention;
        }
    }

    /**
     * Dynamic state-dependent duration cap in seconds (for example, returning `120` when
     * uncompressed video is active on Gemini Live, and `undefined` otherwise). Clamped with
     * `configuredCallDurationSeconds` via `ClampSessionSecondsValue` so neither a seeded `600s`
     * catalog value nor a tighter custom metadata value (e.g., `45s`) is shadowed.
     */
    protected get RuntimeCallDurationSeconds(): number | undefined {
        return this.model?.RuntimeCallDurationSeconds;
    }

    /** Static driver default connection duration in seconds when metadata does not specify one. */
    protected get DefaultCallDurationSeconds(): number | undefined {
        return this.model?.DefaultCallDurationSeconds;
    }

    /** Driver default for whether native resumption handles are trusted when metadata does not override. */
    protected get DefaultTrustsNativeResumption(): boolean {
        return this.model?.TrustsNativeResumption ?? false;
    }

    /**
     * Whether this session's provider emits a fresh resumable handle shortly after each `turnComplete`
     * (e.g. Gemini / Vertex AI Live), so a planned move (`goAway` or soft window) during a turn waits
     * for that post-turn handle (bounded by the deadline timer) rather than resuming from a pre-turn handle.
     */
    protected get RequiresPostTurnResumptionHandle(): boolean {
        return false;
    }

    /**
     * Effective single-connection duration in seconds, resolved via {@link ClampSessionSecondsValue}
     * so metadata (`configuredCallDurationSeconds`) narrows the driver's provider ceiling
     * (`DefaultCallDurationSeconds`) and any state-dependent `RuntimeCallDurationSeconds`, never widening it.
     */
    public get CallDurationSeconds(): number | undefined {
        return ClampSessionSecondsValue(
            this.RuntimeCallDurationSeconds,
            this.configuredCallDurationSeconds,
            this.DefaultCallDurationSeconds
        );
    }

    /** Configured credential/session lifetime in seconds, when distinct from `CallDurationSeconds`. */
    public get SessionMaxSeconds(): number | undefined {
        return this.configuredSessionMaxSeconds;
    }

    /** Buffer in seconds before `CallDurationSeconds` at which the framework initiates a reconnect. */
    public get ReconnectBufferSeconds(): number {
        return this.configuredReconnectBufferSeconds;
    }

    /** Whether native resumption is trusted on this session (always `false` under ZeroDataRetention). */
    public get TrustsNativeResumption(): boolean {
        if (this.configuredZeroDataRetention === true) {
            return false;
        }
        return this.configuredTrustNativeResumption ?? this.DefaultTrustsNativeResumption;
    }

    /** Accessor for the session's provider-neutral conversation memory ledger. */
    public get ConversationMemory(): RealtimeConversationMemory {
        return this.conversationMemory;
    }

    /** Latest recorded provider resumption handle, or `null` if none. */
    public get ResumptionHandle(): string | null {
        return this.reconnectController.Handle;
    }

    /** True while an in-place reconnect is currently running. */
    public get IsReconnecting(): boolean {
        return this.reconnectController.IsReconnecting;
    }

    /** True once the consumer has closed the session. */
    public get IsClosedByConsumer(): boolean {
        return this.closedByConsumer;
    }

    /** Records a provider resumption handle or conversation ID. */
    public RecordResumptionHandle(handle: string | null | undefined, resumable = true): void {
        this.reconnectController.RecordHandle(handle, resumable);
    }

    /** Clears the recorded resumption handle so subsequent reconnects fall back to history seeding. */
    public InvalidateResumptionHandle(): void {
        this.reconnectController.InvalidateHandle();
    }

    /** Records a finalized turn or tool entry in `conversationMemory`. */
    public RecordTurnEntry(entry: RealtimeMemoryEntry): void {
        this.conversationMemory.Record(entry);
    }

    /** Marks a turn as open so soft-window reconnects wait for the turn boundary. */
    public NotifyTurnStarted(): void {
        this.turnOpen = true;
        this.reconnectController.TurnStarted();
    }

    /** Marks a turn as ended and triggers a queued soft-window or `ConnectionEnding` reconnect if ready. */
    public NotifyTurnEnded(keepPostToolTurnWait = false): void {
        this.turnOpen = false;
        this.reconnectController.TurnEnded(keepPostToolTurnWait);
    }

    /**
     * Notifies the reconnect controller when pending tool calls drain on `SendToolResult`.
     * When `expectsReply` is `true` (default), a queued soft-window or `ConnectionEnding` move waits
     * for the model's post-tool turn (or a fresh trusted native handle) rather than reconnecting in
     * the gap between `SendToolResult` and the first model output frame.
     */
    protected NotifyToolCallsDrained(expectsReply = true): void {
        this.reconnectController.ToolResultSent(expectsReply);
    }

    /**
     * Holds a tool result that arrives while a reconnect is moving the session, and returns `true` when it did. Sent
     * then, the result would reach the connection being replaced after the attempt's seed was built, so the new
     * connection would have the call and never its result. A driver calls this first in `SendToolResult` and returns
     * when it is `true`. Once the move lands the result goes through `SendToolResult` again, after
     * {@link callsFromBeforeReseed} is rebuilt, so a reseeded connection gets it as a late-result note; a failed
     * reconnect or a close drops it with a warning. Outside a reconnect it returns `false` and changes nothing.
     */
    protected holdToolResultDuringReconnect(callID: string, output: string, taskRevision?: number): boolean {
        if (!this.IsReconnecting || this.closedByConsumer) {
            return false;
        }
        this.heldToolResults.push({ CallID: callID, Output: output, TaskRevision: taskRevision });
        RealtimeDiagLog(`[${this.constructor.name}] holding the tool result for ${callID} until the reconnect lands`);
        return true;
    }

    /** Sends the held tool results, oldest first, now that the session is on its new connection. */
    private replayHeldToolResults(): void {
        const held = this.heldToolResults;
        this.heldToolResults = [];
        for (const result of held) {
            // Each send starts synchronously, so the order holds; none can throw into the reconnect cycle that called this.
            void this.replayHeldToolResult(result);
        }
    }

    /** Sends one held result; a failure is reported as a warning, never thrown. */
    private async replayHeldToolResult(result: HeldRealtimeToolResult): Promise<void> {
        try {
            await this.SendToolResult(result.CallID, result.Output, result.TaskRevision);
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`[${this.constructor.name}] A tool result held during a reconnect could not be sent on the new connection: ${reason}`);
        }
    }

    /** Drops the held tool results: the session will reach no new connection to send them on. */
    private dropHeldToolResults(reason: string): void {
        if (this.heldToolResults.length === 0) {
            return;
        }
        console.warn(`[${this.constructor.name}] Dropped ${this.heldToolResults.length} tool result(s) held during a reconnect: ${reason}.`);
        this.heldToolResults = [];
    }

    /**
     * Handles a provider-initiated connection-ending advisory (`goAway` / `session.going_away`).
     * Reconnects immediately if idle and ready, or waits for the turn/handle boundary up to the scaled deadline.
     */
    public NotifyConnectionEnding(timeLeftMs?: number): void {
        if (this.closedByConsumer) {
            return;
        }
        this.reconnectController.ConnectionEnding(timeLeftMs);
    }

    /** Arms (or re-arms) the proactive connection-duration timer for the current connection. */
    public ArmConnectionDurationTimer(): void {
        if (this.closedByConsumer) {
            return;
        }
        this.reconnectController.ArmDurationTimers(this.CallDurationSeconds, this.ReconnectBufferSeconds);
    }

    /**
     * Initiates an in-place reconnect via the unified {@link RealtimeReconnectController}.
     */
    public TriggerReconnect(reason: RealtimeReconnectReason): Promise<boolean> {
        if (this.closedByConsumer) {
            return Promise.resolve(false);
        }
        return this.reconnectController.TriggerReconnect(reason);
    }

    /**
     * In-place transport reconnect. By default delegates to `this.model.InvokeReconnectSession(this, context)`
     * so drivers can implement either `BaseRealtimeModel.ReconnectSession` or override `BaseRealtimeSession.Reconnect`.
     */
    protected Reconnect(context: RealtimeReconnectContext): Promise<void> {
        if (!this.model) {
            return Promise.reject(new Error('BaseRealtimeSession.Reconnect must be overridden when constructed without a model'));
        }
        return this.model.InvokeReconnectSession(this, context);
    }

    /** Hook invoked when a reconnect cycle starts. */
    protected onReconnecting(_reason: RealtimeReconnectReason): void {
        // Optional hook for concrete session subclasses.
    }

    /** Hook invoked when a reconnect attempt succeeds. */
    protected onReconnected(_usedNativeResumption: boolean): void {
        // Optional hook for concrete session subclasses.
    }

    /**
     * Hook invoked when all reconnect attempts fail or the rapid-reconnect circuit breaker trips.
     * Formats the error message via {@link formatReconnectFailureMessage} and emits a fatal
     * {@link RealtimeSessionError} with `Code: code` via {@link emitSessionError}.
     */
    protected onReconnectFailed(error: Error, code: RealtimeReconnectFailureCode = 'reconnect-failed'): void {
        this.emitSessionError({
            Message: this.formatReconnectFailureMessage(error, code),
            Code: code,
            Fatal: true,
        });
    }

    /** Formats the fatal error message surfaced when all reconnect attempts fail. */
    protected formatReconnectFailureMessage(error: Error, _code: RealtimeReconnectFailureCode): string {
        return `Realtime session reconnect failed: ${error.message}`;
    }

    /** Emits a session error to the consumer's registered `OnError` handler(s). */
    protected abstract emitSessionError(error: RealtimeSessionError): void;

    /**
     * Cancels all reconnect and duration timers and abandons any in-flight attempt when closed by the consumer. Tool
     * results held for the attempt are dropped: no new connection will carry them.
     */
    protected DisposeReconnectTimers(): void {
        this.closedByConsumer = true;
        if (this.readinessGate.State === 'pending') {
            this.readinessGate.Fail(new Error('Realtime session closed before becoming ready'));
        }
        this.dropHeldToolResults('the session closed');
        this.reconnectController.Dispose();
    }

    /**
     * Awaits until the session is ready to accept input and produce output.
     *
     * Defaults to immediate readiness via {@link readinessGate} so existing drivers remain immediately ready
     * unless they opt into deferred readiness with {@link deferReadiness}, {@link markReady}, and {@link failReadiness}.
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves once the session is ready.
     */
    public WaitForReady(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        return this.readinessGate.Wait(timeoutMs, signal);
    }

    /** Current readiness lifecycle state (`'pending' | 'ready' | 'failed'`) for subclasses. */
    protected get readinessState(): RealtimeReadinessState {
        return this.readinessGate.State;
    }

    /** Marks the session readiness gate as pending until {@link markReady} or {@link failReadiness} is called. */
    protected deferReadiness(): void {
        this.readinessGate.Reset();
    }

    /** Marks the session as ready and resolves any pending {@link WaitForReady} callers. */
    protected markReady(): void {
        this.readinessGate.MarkReady();
    }

    /** Marks the session readiness gate as failed and rejects any pending {@link WaitForReady} callers. */
    protected failReadiness(error: Error | string): void {
        this.readinessGate.Fail(error);
    }

    private buildSeedOrNull(): RealtimeMemorySeed | null {
        const seed = this.conversationMemory.Seed();
        return seed.Entries.length > 0 ? seed : null;
    }

    public abstract SendInput(frame: RealtimeInputFrame): void;
    public abstract RegisterTools(tools: RealtimeToolDefinition[]): Promise<void>;
    public abstract OnOutput(handler: (chunk: ArrayBuffer) => void): void;
    public abstract OnTranscript(handler: (t: RealtimeTranscript) => void): void;
    public abstract OnToolCall(handler: (call: RealtimeToolCall) => void): void;
    public abstract SendToolResult(callID: string, output: string, taskRevision?: number): Promise<void>;
    public abstract OnInterruption(handler: () => void): void;
    public abstract OnError(handler: (error: RealtimeSessionError) => void): void;
    public abstract OnUsage(handler: (u: RealtimeUsage) => void): void;
    public abstract Close(): Promise<void>;
}

export abstract class BaseRealtimeModel extends BaseModel {
    /**
     * Static facts about this driver, readable before a session instance exists.
     * Default is a frozen `{}` (everything unknown), shared by every driver without an override, so it must never be mutated.
     * Subclasses declare `public static override readonly DriverFacts: Readonly<RealtimeDriverFacts> = { ... }`.
     * Read at runtime via {@link RealtimeDriverFactsOf}, not directly, so subclass statics win.
     */
    public static readonly DriverFacts: Readonly<RealtimeDriverFacts> = Object.freeze({});

    /**
     * Returns the smallest candidate that is a positive integer; see {@link ClampSessionSecondsValue}.
     * The rule "the caller's bag wins only if smaller" lives there, once: pass the provider
     * cap and the bag cap together.
     */
    protected ClampSessionSeconds(...candidates: ReadonlyArray<number | null | undefined>): number | undefined {
        return ClampSessionSecondsValue(...candidates);
    }

    /**
     * Static driver default for a single connection's duration in seconds (for example, `600` on
     * `GeminiRealtime` and `GeminiEnterpriseRealtime`, `3600` on `OpenAIRealtime` and
     * `OpenAILiveRealtime`, `7200` on `xAIRealtime`). Defaults to `DriverFacts.ProviderMaxSessionSeconds`.
     */
    public get DefaultCallDurationSeconds(): number | undefined {
        return RealtimeDriverFactsOf(this).ProviderMaxSessionSeconds;
    }

    /**
     * Dynamic runtime override hook on the model driver (returns `undefined` unless overridden by a subclass).
     */
    public get RuntimeCallDurationSeconds(): number | undefined {
        return undefined;
    }

    /**
     * Readonly getter returning the model driver's connection duration in seconds.
     */
    public get CallDurationSeconds(): number | undefined {
        return ClampSessionSecondsValue(this.RuntimeCallDurationSeconds, this.DefaultCallDurationSeconds);
    }

    /**
     * Buffer in seconds before `CallDurationSeconds` at which the framework initiates a
     * proactive reconnect. Defaults to `DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS` (10s).
     */
    public get ReconnectBufferSeconds(): number {
        return DEFAULT_REALTIME_RECONNECT_BUFFER_SECONDS;
    }

    /**
     * Whether this driver supports and trusts the provider's native session resumption on the
     * active endpoint when a handle is present. Subclasses override as needed (e.g., `true` on
     * server-side `GeminiRealtime`, `GeminiEnterpriseRealtime`, and `xAIRealtime`; `false` on
     * `OpenAIRealtime`).
     */
    public get TrustsNativeResumption(): boolean {
        return false;
    }

    /**
     * Resolves whether native resumption is trusted for a client-direct session minted by this driver,
     * given the transport (`'direct'` vs `'relay'`). Subclasses override when client-direct trust
     * differs from server-bridged trust (e.g., `GeminiRealtime` is `true` on server `v1beta` keys
     * but `false` on browser-direct `v1alpha` ephemeral tokens).
     */
    public ClientSessionTrustsNativeResumption(_transport: RealtimeClientTransport = 'direct'): boolean {
        return this.TrustsNativeResumption;
    }

    /**
     * Resolves the effective single-connection duration in seconds from an open config bag
     * (`connectionMaxSeconds`), narrowing `this.CallDurationSeconds` via {@link ResolveRealtimeTiming}.
     */
    public ResolveConnectionDurationSeconds(config?: object | null): number | undefined {
        return ResolveRealtimeTiming({
            Config: config,
            DriverDefaultConnectionSeconds: this.DefaultCallDurationSeconds,
            RuntimeCapSeconds: this.RuntimeCallDurationSeconds,
        }).ConnectionMaxSeconds;
    }

    /**
     * Resolves the effective reconnect buffer in seconds from an open config bag
     * (`reconnectBufferSeconds`), falling back to `this.ReconnectBufferSeconds`.
     */
    public ResolveReconnectBufferSeconds(config?: object | null): number {
        return ResolveRealtimeTiming({
            Config: config,
            DriverDefaultBufferSeconds: this.ReconnectBufferSeconds,
        }).ReconnectBufferSeconds;
    }

    /**
     * Resolves whether native session resumption is trusted for a session from an open config bag
     * (`trustNativeResumption`), falling back to `defaultTrust` (or `this.TrustsNativeResumption`).
     */
    public ResolveTrustsNativeResumption(
        config?: object | null,
        defaultTrust: boolean = this.TrustsNativeResumption
    ): boolean {
        return ResolveRealtimeTiming({
            Config: config,
            DefaultTrustNativeResumption: defaultTrust,
        }).TrustNativeResumption;
    }

    /**
     * Reconnect hook for server-hosted `IRealtimeSession` instances created by `StartSession`.
     * Called by `BaseRealtimeSession`'s duration timer (`CallDurationSeconds - ReconnectBufferSeconds`)
     * or on unexpected transport close when resumable. Concrete provider drivers override this method.
     */
    protected async ReconnectSession(
        _session: IRealtimeSession,
        _context: RealtimeReconnectContext
    ): Promise<void> {
        throw new Error(`${this.constructor.name} does not implement ReconnectSession.`);
    }

    /**
     * Internal bridge allowing `BaseRealtimeSession` to invoke the model driver's protected `ReconnectSession`.
     */
    public InvokeReconnectSession(
        session: IRealtimeSession,
        context: RealtimeReconnectContext
    ): Promise<void> {
        return this.ReconnectSession(session, context);
    }

    /**
     * Whether this driver subclass supports dynamic, multi-tool sets projected into the realtime
     * session (e.g. direct action invocation on realtime co-agents).
     *
     * Static capability descriptor read before a session instance exists.
     * Default: absent / false. Subclasses that support dynamic toolsets declare `public static readonly SupportsDynamicToolSet = true;`.
     */
    public static readonly SupportsDynamicToolSet?: boolean = false;

    /**
     * Opens a stateful duplex session with the provider.
     *
     * The returned {@link IRealtimeSession} is the long-lived handle that streams media and
     * transcripts in both directions, surfaces tool calls and usage telemetry, and reports
     * provider-detected interruptions (barge-in). The caller is responsible for closing the
     * session via {@link IRealtimeSession.Close}.
     *
     * @param params Configuration for the session (system prompt, tools, initial context, model, and an open config bag).
     * @returns A promise resolving to the live session handle.
     */
    public abstract StartSession(params: RealtimeSessionParams): Promise<IRealtimeSession>;

    /**
     * Whether this driver can mint an ephemeral, server-scoped client credential for a
     * **client-direct** realtime session (the browser opens its own provider socket using a
     * short-lived token the server minted).
     *
     * Defaults to `false`. Providers that support browser-direct sessions override this to `true`
     * and implement {@link CreateClientSession}. The server-bridged topology (where the provider
     * socket lives on the server, via {@link StartSession}) is supported by every driver regardless
     * of this flag.
     *
     * @returns `true` if {@link CreateClientSession} is supported; `false` otherwise.
     */
    public get SupportsClientDirect(): boolean {
        return false;
    }

    /**
     * Mints an ephemeral, server-scoped client credential plus a provider-native session config for
     * a **client-direct** realtime session.
     *
     * In the client-direct topology the browser owns the provider socket (e.g. WebRTC), but the
     * **server** still controls the prompt and tool set: it mints a short-lived token and hands back
     * a {@link ClientRealtimeSessionConfig} whose `SessionConfig` the matching client driver applies
     * when it opens its socket. This keeps prompt/tool authority server-side even though the media
     * plane is client-direct.
     *
     * Not every provider supports this (some only expose a server-bridged socket), so this is a
     * concrete method that throws by default rather than an abstract one — that would force every
     * existing and future driver to implement it. Providers that support it override
     * {@link SupportsClientDirect} to `true` and override this method.
     *
     * @param _params The session parameters (system prompt, tools, model, config bag).
     * @returns A promise resolving to the minted {@link ClientRealtimeSessionConfig}.
     * @throws Always, unless overridden by a provider that supports client-direct sessions.
     */
    public async CreateClientSession(_params: RealtimeSessionParams): Promise<ClientRealtimeSessionConfig> {
        throw new Error(`${this.constructor.name} does not support client-direct realtime sessions`);
    }

    /**
     * Mints a fresh client credential (ephemeral token or signed URL) for an already-running
     * client-direct session during a mid-call credential refresh or reconnect.
     *
     * Defaults to delegating to {@link CreateClientSession}. Drivers where `CreateClientSession`
     * has side effects beyond credential minting (such as `ElevenLabsRealtime`, which provisions
     * a managed agent when no `agentId` is given) override this to mint a credential for the
     * existing resource in `existingSessionConfig` without creating duplicate vendor resources.
     */
    public async RefreshClientSessionCredential(
        params: RealtimeSessionParams,
        _existingSessionConfig?: JSONObject | null
    ): Promise<ClientRealtimeSessionConfig> {
        return this.CreateClientSession(params);
    }

    /**
     * Whether this driver's sessions carry a **video** track in addition to audio.
     *
     * @deprecated Nothing reads it, and no driver overrides it: it is `false` for Gemini Live, which takes camera video
     * and renders avatars. What a session does with video is declared on its {@link IRealtimeSession.Capabilities}:
     * {@link RealtimeSessionCapabilities.SupportedInboundTracks} for video in and
     * {@link RealtimeSessionCapabilities.SupportedOutboundTracks} for video out, each track with its encoding. Whether a
     * model renders a live avatar is {@link SupportsAvatarOutput}. A driver declares video there, not here.
     *
     * @returns `false` in every MJ driver.
     */
    public get SupportsVideo(): boolean {
        return false;
    }

    /**
     * Whether this driver's sessions can render a live avatar for the model, on the endpoint the driver serves.
     *
     * Defaults to `false`: a driver whose models render no avatar says nothing more, and may ignore an avatar request. A
     * driver that renders one for some models (Gemini Enterprise) overrides it. The client-session service reads it to
     * tell a call or a meeting that asked for an avatar "this voice model can't show an avatar"
     * ({@link RealtimeAvatarUnavailableReason} `'endpoint'`), whichever driver serves it.
     *
     * @param _model The provider's API name for the model.
     * @returns `true` when sessions on this model can render a live avatar; `false` otherwise.
     */
    public SupportsAvatarOutput(_model: string): boolean {
        return false;
    }

    /**
     * Static fallback list of provider-native voices supported by this driver when metadata personas
     * are not present or sparse.
     *
     * NOTE: Database metadata (`MJ: AI Personas` + `AI Model Personas`) is authoritative where configured.
     * At runtime, `GetRealtimeModelVoices` unions metadata personas with this driver fallback list so that
     * newly uncatalogued provider voices remain selectable while catalogued personas carry curated names/descriptions.
     *
     * @returns The supported voice ids (id + human label), or `[]` when none are declared.
     */
    public get SupportedVoices(): RealtimeVoiceOption[] {
        return [];
    }

    /**
     * Optional WebRTC SDP exchange seam for drivers that support server-brokered WebRTC topologies.
     *
     * @param _offerSdp The local SDP offer generated by the browser.
     * @param _sessionConfig The session configuration to initialize the session with.
     * @returns The answer SDP, provider session ID, and any prebill accounting.
     */
    public async ExchangeWebRtcSdp?(
        _offerSdp: string,
        _sessionConfig?: Record<string, unknown>
    ): Promise<{ answerSdp: string; sessionId: string; prebillSeconds: number }>;

    /**
     * Optional WebRTC Instant Connect ticket creation seam (e.g. OpenAI Live `POST /v1/live/connections`).
     * Prepares a pre-negotiated connection ticket without starting inference or incurring pre-bill charges.
     */
    public async CreateInstantConnectTicket?(
        _offerSdp: string,
        _sessionConfig?: Record<string, unknown>,
        _appMetadata?: Record<string, unknown>
    ): Promise<RealtimeInstantConnectTicket>;

    /**
     * Optional WebRTC Instant Connect ticket refresh seam (e.g. OpenAI Live `POST /v1/live/connections/{id}`).
     * Returns `'kept'` when the server extends the existing ticket (`200 OK`) or `'replaced'` when a new
     * ticket and SDP answer are returned (`201 Created`).
     */
    public async RefreshInstantConnectTicket?(
        _ticketId: string,
        _offerSdp: string,
        _sessionConfig?: Record<string, unknown>,
        _appMetadata?: Record<string, unknown>
    ): Promise<RealtimeInstantConnectRefreshResult>;
}

/** A pre-negotiated WebRTC Instant Connect ticket returned by `POST /v1/live/connections`. */
export interface RealtimeInstantConnectTicket {
    /** Provider connection ticket ID used for subsequent refresh calls. */
    TicketId: string;
    /** Ticket expiry timestamp in Unix seconds. */
    ExpiresAt: number;
    /** Remote WebRTC SDP answer to apply when activating the connection. */
    AnswerSdp: string;
}

/** Outcome of refreshing a pre-negotiated WebRTC Instant Connect ticket via `POST /v1/live/connections/{id}`. */
export interface RealtimeInstantConnectRefreshResult {
    /** `'kept'` on HTTP 200 (keep original PC/answer); `'replaced'` on HTTP 201 (use new ticket and answer). */
    Status: 'kept' | 'replaced';
    /** Current or replacement ticket ID. */
    TicketId: string;
    /** Updated expiry timestamp in Unix seconds. */
    ExpiresAt: number;
    /** Replacement SDP answer when `Status === 'replaced'`. */
    AnswerSdp?: string;
}

/**
 * Timing and session-resumption config keys shared across server/client config bags and
 * `ClientRealtimeSessionConfig.SessionConfig` that must never be sent to provider wire endpoints.
 */
export const REALTIME_TIMING_CONFIG_KEYS: readonly string[] = [
    'connectionMaxSeconds',
    'ConnectionMaxSeconds',
    'sessionMaxSeconds',
    'SessionMaxSeconds',
    'maxSessionSeconds',
    'MaxSessionSeconds',
    'reconnectBufferSeconds',
    'ReconnectBufferSeconds',
    'trustNativeResumption',
    'TrustNativeResumption',
    'zeroDataRetention',
    'ZeroDataRetention',
] as const;

const REALTIME_TIMING_CONFIG_KEY_SET: ReadonlySet<string> = new Set(REALTIME_TIMING_CONFIG_KEYS);

/**
 * The MJ-side Config-bag keys shared across the realtime driver family that are NEVER provider
 * wire fields: feature knobs the OpenAI-protocol family translates (and gates per profile) plus
 * transport settings for self-hosted/proxied drivers. Every server and client driver scrubs these
 * via {@link ScrubRealtimeSharedConfigKeys} before forwarding an open config bag to its SDK/wire.
 */
export const REALTIME_SHARED_CONFIG_KEYS: readonly string[] = [
    'effortLevel',
    'reasoningEffort',
    'parallelToolCalls',
    'mcpTools',
    'inputTranscriptionModel',
    'transcriptionLanguages',
    'transcriptionKeyterms',
    'voice',
    'voiceSpeed',
    'providerTools',
    'firstMessage',
    'disableAutoResponse',
    'turnDetection',
    'reasoning',
    'endpoint',
    'sampleRate',
    'proxyBaseUrl',
    'brokerBaseUrl',
    'tooling',
    'toolBehavior',
    'outputMode',
    'listenOnly',
    ...REALTIME_TIMING_CONFIG_KEYS,
] as const;

const REALTIME_SHARED_CONFIG_KEY_SET: ReadonlySet<string> = new Set(REALTIME_SHARED_CONFIG_KEYS);

/**
 * Returns a shallow copy of `bag` with all {@link REALTIME_TIMING_CONFIG_KEYS} (plus any caller-supplied
 * `extraKeys`) removed while preserving already-translated wire fields such as `voice`. Does not mutate `bag`.
 */
export function ScrubRealtimeTimingConfigKeys(
    bag: object | null | undefined,
    extraKeys?: ReadonlyArray<string>
): JSONObject {
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
        return {};
    }
    const extraSet = extraKeys && extraKeys.length > 0 ? new Set(extraKeys) : null;
    const clean: JSONObject = {};
    for (const [key, value] of Object.entries(bag)) {
        if (!REALTIME_TIMING_CONFIG_KEY_SET.has(key) && !extraSet?.has(key) && value !== undefined) {
            clean[key] = value as JSONValue;
        }
    }
    return clean;
}

/**
 * Returns a shallow copy of `bag` with all {@link REALTIME_SHARED_CONFIG_KEYS} (plus any caller-supplied
 * `extraKeys`) removed so MJ-only framework settings never leak into provider wire payloads. Does not mutate `bag`.
 */
export function ScrubRealtimeSharedConfigKeys(
    bag: object | null | undefined,
    extraKeys?: ReadonlyArray<string>
): JSONObject {
    if (!bag || typeof bag !== 'object' || Array.isArray(bag)) {
        return {};
    }
    const extraSet = extraKeys && extraKeys.length > 0 ? new Set(extraKeys) : null;
    const clean: JSONObject = {};
    for (const [key, value] of Object.entries(bag)) {
        if (!REALTIME_SHARED_CONFIG_KEY_SET.has(key) && !extraSet?.has(key) && value !== undefined) {
            clean[key] = value as JSONValue;
        }
    }
    return clean;
}

/** A selectable provider-native voice — `ID` is sent to the provider, `Name` is the human label. */
export interface RealtimeVoiceOption {
    /** The provider-native voice id (e.g. `echo`) — what gets written to the session config. */
    ID: string;
    /** The human-friendly label for the picker (e.g. `Echo`). */
    Name: string;
}

/**
 * The media plane a realtime frame belongs to. The realtime contract is otherwise media-agnostic — a
 * `video` session reuses every method (tools, transcript, usage, turn-taking); only the media frames
 * carry this tag so audio and video can be disambiguated on the same session.
 */
export type RealtimeMediaKind = 'audio' | 'video';

/**
 * One frame of media a host streams into a realtime session through {@link IRealtimeSession.SendInput}.
 */
export interface RealtimeInputFrame {
    /** The frame's bytes: raw audio samples, or one encoded video frame (for example a JPEG image). */
    Data: ArrayBuffer;
    /** The media plane the frame belongs to. */
    Kind: RealtimeMediaKind;
    /**
     * The frame's format, for example `'audio/pcm;rate=16000'` or `'image/jpeg'`. When absent, an
     * audio frame is in the session's declared input format ({@link IRealtimeSession.AudioFormat}); a
     * video frame with no type cannot be sent by a driver that needs one, and is dropped.
     */
    MimeType?: string;
    /** Epoch-millisecond capture time, when the host knows it. */
    TimestampMs?: number;
}

/**
 * How a client-direct session's browser reaches the provider ({@link ClientRealtimeSessionConfig.Transport}):
 * - `'direct'`: the browser opens the provider's socket itself, authenticated with
 *   {@link ClientRealtimeSessionConfig.EphemeralToken};
 * - `'relay'`: the browser connects to MJAPI's realtime relay at {@link ClientRealtimeSessionConfig.RelayUrl}, and
 *   MJAPI holds the provider credential and opens the provider's socket.
 */
export type RealtimeClientTransport = 'direct' | 'relay';

/**
 * Discriminated union returned by a client-session credential/relay refresh operation.
 * - `'token'`: a fresh ephemeral token was minted for a direct connection.
 * - `'relay'`: an existing MJAPI relay session ticket was extended in place (no ephemeral token is used).
 */
export type ClientRealtimeCredentialRefreshResult =
    | {
          readonly Kind: 'token';
          readonly EphemeralToken: string;
          readonly ExpiresAt: string;
      }
    | {
          readonly Kind: 'relay';
          readonly ExpiresAt: string;
          readonly RelayUrl?: string;
      };

/**
 * Reads a {@link RealtimeClientTransport} from untyped data, such as the mint result's `Transport` field.
 *
 * @param value The value to read.
 * @returns The transport, or `undefined` when the value is absent or not a known transport (read as direct).
 */
export function ParseRealtimeClientTransport<T>(value: T): RealtimeClientTransport | undefined {
    if (value === 'direct') {
        return 'direct';
    }
    if (value === 'relay') {
        return 'relay';
    }
    return undefined;
}

/**
 * The server-minted configuration a browser needs to open a **client-direct** realtime session.
 *
 * Returned by {@link BaseRealtimeModel.CreateClientSession}. The browser authenticates to the
 * provider with {@link ClientRealtimeSessionConfig.EphemeralToken} (or, on a relay session, connects to
 * {@link ClientRealtimeSessionConfig.RelayUrl}) and hands {@link ClientRealtimeSessionConfig.SessionConfig}
 * to the matching client driver — so the server retains control of the prompt and tool set even though the
 * browser owns the socket.
 *
 * **`SessionConfig` is a private pact between same-keyed driver halves.** The server driver that
 * minted it (selected by {@link ClientRealtimeSessionConfig.Provider}) and the client driver
 * registered under the same key are the ONLY parties that understand its shape. Hosts and any
 * transport in between must treat it as an opaque, serializable blob — never inspect, edit, or
 * depend on its fields. {@link ClientRealtimeSessionConfig.Transport} and
 * {@link ClientRealtimeSessionConfig.RelayUrl} are not part of the pact: hosts carry them to the client
 * driver as they are.
 */
export interface ClientRealtimeSessionConfig {
    /**
     * The provider that minted the credential (e.g. `'openai'`). Lets the browser select the
     * correct provider-direct client implementation.
     */
    Provider: string;

    /**
     * The provider realtime model id the session is scoped to (e.g. `gpt-realtime`).
     */
    Model: string;

    /**
     * The short-lived client secret the browser presents to the provider to authenticate its
     * direct session. Server-scoped and expiring (see {@link ClientRealtimeSessionConfig.ExpiresAt}).
     * Empty on a relay session ({@link ClientRealtimeSessionConfig.Transport} `'relay'`): the browser
     * holds no provider credential, and {@link ClientRealtimeSessionConfig.RelayUrl} carries the relay's ticket.
     */
    EphemeralToken: string;

    /**
     * ISO-8601 timestamp at which {@link ClientRealtimeSessionConfig.EphemeralToken} (or a relay
     * session's ticket) expires.
     */
    ExpiresAt: string;

    /**
     * How the browser reaches the provider (see {@link RealtimeClientTransport}). Absent means `'direct'`,
     * as for every session minted before this field existed.
     */
    Transport?: RealtimeClientTransport;

    /**
     * Where a relay session's browser connects: MJAPI's realtime relay, `wss://<mjapi>/realtime/relay/<ticket>`.
     * Present only when {@link ClientRealtimeSessionConfig.Transport} is `'relay'`. The URL carries the
     * session's ticket, so it is a credential: never log it or put it in an error message.
     */
    RelayUrl?: string;

    /**
     * The provider-native session config the matching client driver applies when it opens its
     * socket (instructions/system prompt, tools, audio formats, turn detection). Because the server
     * builds this, prompt and tool authority stay server-side even in the client-direct topology.
     * Typed as a JSON object so it stays serializable across the server→client boundary — but its
     * SHAPE is a private pact between the same-keyed server and client drivers; hosts must treat it
     * opaquely and never read or rewrite its fields.
     */
    SessionConfig: JSONObject;

    /**
     * The session's prompt, tools and provider config stay on the MJAPI instance that minted it: the browser is given
     * none of them (a driver whose agent runs inside MJAPI). They are then not saved on the session row either, which its
     * owner can read, so only that instance can refresh the session's credential.
     */
    ServerHeldConfig?: boolean;

    /**
     * The driver's decision at mint about the live avatar the session asked for: granted, or audio only and why. Unlike
     * {@link SessionConfig} it is not part of the driver pact, so the server can merge it with its own reasons and hand
     * it to the call. Absent when the session asked for no avatar, and from drivers that render none.
     */
    AvatarStatus?: RealtimeAvatarStatus;

    /**
     * The effective session cap in seconds for this minted session: `min(provider ceiling, host cap)`.
     * With no host cap it reports the provider ceiling; `undefined` when the driver does not know the cap that
     * applies. ElevenLabs Agents is that case without a host cap (or with a verbatim agent id): the agent's own
     * `max_duration_seconds` applies, which ElevenLabs sets to 600 s on a new agent, not the 7200 s ceiling.
     * Server-side information carried on the prep result — the GraphQL resolver does not forward it
     * to the browser today — and never an input: the cap on the wire is the driver's own decision.
     */
    MaxSessionSeconds?: number;

    /**
     * Single provider connection duration in seconds (from `AIModel.ModelConfiguration.Realtime`
     * -> `AIModelVendor.ModelConfiguration.Realtime` -> `BaseRealtimeModel.CallDurationSeconds`).
     */
    ConnectionMaxSeconds?: number;

    /**
     * Credential or relay session token lifetime in seconds (`ModelConfiguration.Realtime.SessionMaxSeconds`),
     * used by the client runtime to schedule proactive credential/relay refresh.
     */
    SessionMaxSeconds?: number;

    /** Buffer in seconds before `ConnectionMaxSeconds` at which `BaseRealtimeClient` reconnects. */
    ReconnectBufferSeconds?: number;

    /** Whether native resumption is trusted on this model/vendor endpoint. */
    TrustNativeResumption?: boolean;

    /**
     * Server-stamped output modality for this session. When `'listen-only'`, browser drivers MUST NOT
     * create or play audio output sinks and MUST keep `IsAudioPlaying === false`.
     */
    OutputMode?: RealtimeOutputMode;

    /** Listen-only turn cadence configuration when {@link OutputMode} is `'listen-only'`. */
    ListenOnly?: RealtimeListenOnlyOptions;
}

/**
 * Static capability flags of a live {@link IRealtimeSession}, for container introspection (the realtime-
 * session analogue of `IBridgeProviderFeatures`). Grow this as providers gain runtime abilities — each new
 * flag defaults to "unsupported" for any driver that hasn't declared it, so the container stays safe.
 */
export interface RealtimeSessionCapabilities {
    /** Mirrors {@link RealtimeDriverFacts.ProviderMaxSessionSeconds} for this session's driver; `undefined` = unknown. */
    ProviderMaxSessionSeconds?: number;

    /** Mirrors {@link RealtimeDriverFacts.SupportedTurnSettings} for this session's driver; `undefined` = none declared. */
    SupportedTurnSettings?: SupportedTurnSettingsMap;

    /**
     * Whether the session can change its turn-taking / auto-response mode on a **live** socket (no
     * reconnect) via {@link IRealtimeSession.Reconfigure}. `true` for providers with a runtime-mutable
     * session config (OpenAI `session.update`); `false` where it's fixed at connect (Gemini Live).
     */
    CanReconfigureTurnMode: boolean;

    /**
     * Which reasoning planes this driver supports (e.g. `['local']`, `['remote']`, or `['local', 'remote']`).
     */
    SupportedReasoningPlanes?: readonly RealtimeReasoningPlane[];

    /**
     * Whether delegation mode can be reconfigured mid-session.
     */
    CanReconfigureDelegationMode?: boolean;

    /**
     * Whether the model is **full-duplex**: it keeps listening while it speaks, can emit short
     * backchannel acknowledgements, and judges for itself whether speech was directed at it. A bridge uses
     * this to prefer the model's own addressing judgement over a name-pattern match and to treat the room's
     * floor coordinator as a safety net rather than the primary gate. Absent/`false` = turn-based.
     */
    FullDuplex?: boolean;

    /**
     * Whether the provider emits a discrete user-interruption signal when user barge-in occurs.
     */
    EmitsUserInterruptionSignal?: boolean;

    /**
     * Whether the provider emits a discrete signal when model generation is cut off.
     */
    EmitsProviderCutoffSignal?: boolean;

    /**
     * Whether the provider emits a response-complete signal when a turn ends.
     */
    EmitsResponseComplete?: boolean;

    /**
     * The units this provider uses to measure and bill usage.
     *
     * A LIST rather than an enum because a provider can meter in more than one basis at once —
     * GPT-Live reports voice seconds and delegated reasoning tokens from different places, so an
     * exclusive enum would force us to drop one. Shares
     * {@link import('./realtimeTracks').RealtimeTrackUsageBasis} with the media plane so cost has one
     * vocabulary; `'frames'` and `'bytes'` exist for non-audio tracks.
     */
    UsageBases?: readonly RealtimeTrackUsageBasis[];

    /**
     * Whether this driver provides speech-to-text transcript events for user audio input.
     */
    ProvidesInputTranscription?: boolean;

    /**
     * Whether this driver provides text transcript events for model audio output.
     */
    ProvidesOutputTranscription?: boolean;

    /**
     * Whether this driver surfaces model-authored summaries of the model's own reasoning
     * (Gemini `thinkingConfig.includeThoughts`).
     *
     * Sibling of {@link ProvidesInputTranscription} / {@link ProvidesOutputTranscription}: it
     * declares a transcript STREAM the driver can produce. Thought summaries are narration, not
     * spoken response — a host rendering them as assistant speech would attribute the model's
     * scratch reasoning to it as an answer.
     */
    ProvidesThoughtSummaries?: boolean;

    /**
     * Whether this driver correctly handles a session whose reasoning outlives its turn — i.e.
     * where a turn-terminal frame does NOT mean the server is idle, and further tool calls or
     * audio may still arrive.
     *
     * This is a statement about the DRIVER, not the model: a driver that keys "work finished" off
     * the turn-terminal frame must declare `false`, because on such a model it would flush deferred
     * work early and report itself not-busy while the server is still going. Which signal a given
     * model actually uses is model metadata
     * (`ModelConfiguration.Realtime.IdleSignal`), not a driver capability.
     */
    SupportsAsynchronousReasoning?: boolean;

    /**
     * Whether the provider supports receiving multiple parallel tool calls and batched results (gpt-live-1.md §4.2).
     */
    SupportsParallelToolCalls?: boolean;

    /**
     * Whether this driver supports dynamic, multi-tool sets projected into the realtime session
     * (e.g. direct action invocation on realtime co-agents).
     *
     * When `true`, allowed target agent actions can be registered as direct tools on the realtime model.
     * When absent or `false`, only single/co-agent delegation tools (`invoke-target-agent`) are registered.
     */
    SupportsDynamicToolSet?: boolean;

    /**
     * Maximum number of concurrent delegations supported by the provider, or undefined if unbounded.
     */
    MaxConcurrentDelegations?: number;

    /**
     * Media tracks this model can RECEIVE (user -> model).
     *
     * Absent or empty is read as "inbound audio only", which is every model MJ spoke to before
     * Gemini 3.8 Live — so an existing driver that declares nothing keeps working unchanged.
     *
     * This is the supply side of track negotiation: the caller requests
     * (`ModelConfiguration.Realtime.RequestedTracks`), this declares, and
     * {@link import('./realtimeTracks').ResolveRequestedTracks} intersects them. A requested track
     * absent here resolves to `'unsupported'` rather than being dropped, so a host can fall back
     * deliberately instead of wondering why no samples arrive.
     */
    SupportedInboundTracks?: readonly RealtimeTrackDescriptor[];

    /**
     * How many concurrent inbound VIDEO streams this model accepts: `0` when it accepts none, `1` for every
     * model shipped so far, more for a future model that can look at several things at once. Absent
     * means "derive it from {@link SupportedInboundTracks}" — one when an inbound video track is
     * declared, none otherwise (see `ResolveMaxInboundVideoStreams`).
     *
     * A source arbiter maps however many live video sources exist onto this many streams: with `1` it
     * picks one and tells the model when it switches; with enough streams for every source it passes
     * them through untouched.
     */
    MaxInboundVideoStreams?: number;

    /**
     * Media tracks this model can EMIT (model -> user). Absent or empty is read as "outbound audio
     * only". Non-audio outbound tracks (avatar video, haptics) are admitted by the contract because
     * direction is a property of a track rather than part of its type. A session that emits video
     * through {@link IRealtimeSession.OnVideoFrame} declares an outbound video track whose `Encoding`
     * names its frames' type, such as `'video/mp4; codecs="avc1.42c01f, mp4a.40.2"'` for a Gemini avatar.
     */
    SupportedOutboundTracks?: readonly RealtimeTrackDescriptor[];

    /**
     * Whether this session's model/provider natively supports text-only responses without generating
     * output audio tokens (e.g. OpenAI GA Realtime `output_modalities: ['text']`).
     */
    SupportsTextOnlyOutput?: boolean;

    /**
     * Whether this session supports silent listen-only operation (either via native text-only output
     * or by suppressing audio playback locally while surfacing transcripts/tools).
     */
    SupportsSilentAudioMode?: boolean;
}

/** Parameters for {@link IRealtimeSession.Reconfigure} — a live turn-taking change. */
export interface RealtimeReconfigureParams {
    /** Switch the model's blind auto-response OFF (meeting mode) or ON (1:1). */
    DisableAutoResponse?: boolean;
}

/**
 * A long-lived, full-duplex session handle returned by {@link BaseRealtimeModel.StartSession}.
 *
 * All `On*` methods register a single handler invoked as the corresponding provider events
 * arrive. Drivers must be written against this interface so a mock provider socket can be
 * substituted for deterministic, network-free testing.
 */
export interface IRealtimeSession {
    /**
     * The PCM sample rate (Hz) this model **consumes** on {@link IRealtimeSession.SendInput} — its audio
     * INPUT format. Optional; consumers default to 24000 (OpenAI Realtime). **Gemini Live = 16000.** A
     * server-bridged host (LiveKit/Zoom/Teams) MUST resample inbound room audio to this rate or the model
     * receives mis-rated audio it can't parse (the symptom: the agent never responds on the bridge while
     * the same model works client-direct, where the browser negotiates the rate itself).
     */
    InputSampleRate?: number;

    /**
     * The PCM sample rate (Hz) this model **emits** on {@link IRealtimeSession.OnOutput} — its audio OUTPUT
     * format. Optional; consumers default to 24000 (both OpenAI and Gemini Live emit 24 kHz today).
     */
    OutputSampleRate?: number;

    /**
     * Audio encoding and sample rate format supported or negotiated for this session.
     */
    AudioFormat?: { Codec: 'pcm16' | 'g711_ulaw' | 'g711_alaw'; SampleRate: number } | 'negotiated';

    /**
     * Sends a client media frame to the model.
     *
     * Fire-and-forget: frames are streamed straight to the provider with no JSON intermediation.
     * {@link RealtimeInputFrame.Kind} tags the media plane: `'audio'`, or `'video'` for a camera or
     * screen frame to a model that takes video (its session declares an inbound video track in
     * {@link RealtimeSessionCapabilities.SupportedInboundTracks}).
     * {@link RealtimeInputFrame.MimeType} says what format the frame is in. A driver drops a frame
     * it cannot send rather than sending it as something else.
     *
     * @param frame The media frame, with its kind and (when known) its format.
     */
    SendInput(frame: RealtimeInputFrame): void;

    /**
     * **Optional capability** — clears any active inbound-video connection duration limit
     * (for example, Gemini Live's 2-minute uncompressed video limit) when the last inbound
     * video stream ends, re-arming the session's audio connection duration timer.
     */
    ClearVideoLimit?(): void;

    /**
     * Registers the set of tools the model may call, translating them into the provider's
     * native function-calling format.
     *
     * The Core-level {@link RealtimeToolDefinition} is intentionally minimal: `BaseRealtimeModel`
     * lives in the lowest AI layer and cannot depend on the richer tool metadata defined in
     * higher packages (the agent layer) — doing so would create an illegal upward/circular
     * dependency. The agent layer is responsible for **mapping its richer tool metadata down**
     * to this Core type before calling `RegisterTools`, and the concrete driver maps this Core
     * type **up** to the provider's native function-calling schema.
     *
     * Note that some providers (e.g. Eleven Labs) bind to a pre-declared tool set on a
     * server-side agent configuration; for those, the driver maps these definitions onto the
     * pre-declared tool names rather than registering arbitrary schemas at session start.
     *
     * **Idempotency rule:** a post-start registration of a set IDENTICAL to the set supplied at
     * connect time (via {@link RealtimeSessionParams.Tools}) MUST be a no-op. Providers that bind
     * their tool set at connect time and cannot re-declare schemas on an open session MUST no-op
     * (and may log) rather than degrade the conversation — e.g. by injecting schema text into the
     * conversation as content. A genuinely DIFFERENT post-start set on such a provider is
     * unsupported and should be surfaced as a warning, not silently mangled.
     *
     * @param tools The tools to expose to the model.
     */
    RegisterTools(tools: RealtimeToolDefinition[]): Promise<void>;

    /**
     * Registers a handler for model **audio** output frames (the audio media plane).
     *
     * @param handler Invoked with each output audio frame as an `ArrayBuffer`.
     */
    OnOutput(handler: (chunk: ArrayBuffer) => void): void;

    /**
     * Registers a handler for the model's **video** output as typed frames ({@link RealtimeVideoFrame}): pieces of
     * fragmented MP4, encoded chunks or images, in the order the model sent them. A driver that emits them declares an
     * outbound video track in {@link RealtimeSessionCapabilities.SupportedOutboundTracks} whose `Encoding` names the
     * frames' type. A Gemini Live session whose avatar was granted for a host that publishes it
     * ({@link RealtimeAvatarSettings.Delivery} `'room'`) sends the avatar's MP4 pieces here.
     *
     * An fMP4 piece may carry the voice on its audio track; while it does, the voice does not also come through
     * {@link OnOutput}. A driver that can tell the model's answer from the video it streams between answers marks the
     * latter `Idle` (see {@link RealtimeVideoFrame}): the host plays it, but never counts it as the agent speaking.
     * After {@link OnInterruption} the host drops video not yet shown, and the driver drops the interrupted turn's late
     * frames. The seconds of video the model generated reach {@link OnUsage} (`OutputTokenDetails.VideoSeconds`).
     *
     * Optional: audio-only drivers don't implement it; call it null-safely (`session.OnVideoFrame?.(...)`).
     *
     * @param handler Invoked with each frame, in the order the model sent them.
     */
    OnVideoFrame?(handler: (frame: RealtimeVideoFrame) => void): void;

    /**
     * Registers a handler for the model's video output as untyped bytes. A driver implements this or
     * {@link OnVideoFrame}, not both.
     *
     * @deprecated Use {@link OnVideoFrame}, whose frames say what they are: a host can't tell an MP4 piece from an encoded
     * chunk or an image by its bytes. Hosts still forward it. Removed in the next major version.
     *
     * @param handler Invoked with each output video chunk as an `ArrayBuffer`.
     */
    OnVideoOutput?(handler: (chunk: ArrayBuffer) => void): void;

    /**
     * What became of the session's avatar request, as decided when the session opened. Its driver decides, except when
     * the driver has nothing to report: the session prep asked it for no avatar, or it renders no avatar and ignored the
     * request. The agent runtime then says why: a phone call (`'phone'`), no face for the model's vendor
     * (`'no-binding'`), an unknown avatar (`'unknown-avatar'`), a model that shows none (`'endpoint'`), or a host that
     * publishes no avatar into a room (`'bridged'`). Absent when the session asked for no avatar (the voiced agent's video
     * setting is off), or its driver reported nothing about one on a model that shows avatars.
     */
    AvatarStatus?: RealtimeAvatarStatus;

    /**
     * Registers a handler for transcript events (the text stream).
     *
     * Consumers typically forward these to the control plane and persist them as
     * `ConversationDetail` records.
     *
     * @param handler Invoked with each {@link RealtimeTranscript} (partial or final).
     */
    OnTranscript(handler: (t: RealtimeTranscript) => void): void;

    /**
     * Registers a handler for model tool-call requests.
     *
     * Consumers execute the requested tool (under the session's context user) and feed the
     * result back to the model.
     *
     * @param handler Invoked with each {@link RealtimeToolCall}.
     */
    OnToolCall(handler: (call: RealtimeToolCall) => void): void;

    /**
     * Send the result of an executed tool/function call back to the model so it can continue the
     * turn. `output` is the JSON-stringified tool result. Called by the agent layer after it handles
     * an {@link IRealtimeSession.OnToolCall}.
     *
     * @param callID The `CallID` from the originating {@link RealtimeToolCall}, used to correlate the result.
     * @param output The tool's result as a JSON-stringified string.
     * @param taskRevision Optional task revision counter from the tool call. If supplied and mismatched, stale results are discarded.
     * @returns A promise that resolves once the result has been sent to the provider.
     */
    SendToolResult(callID: string, output: string, taskRevision?: number): Promise<void>;

    /**
     * Current task revision counter for cancellation and supersede-and-discard.
     */
    CurrentTaskRevision?: number;

    /**
     * Advances the task revision counter, causing in-flight tool results from prior revisions to be discarded.
     */
    BumpTaskRevision?(): number;

    /**
     * **Optional capability** — injects background context (e.g. delegated-run progress, freshly
     * retrieved data, or a state change the model should be aware of) into the model's
     * conversation **without** forcing a spoken reply. The model simply has the note available
     * the next time it speaks.
     *
     * This is the server-side counterpart of the client-direct `BaseRealtimeClient.SendContextNote`
     * capability: in the server-bridged topology, the agent layer (e.g. a session runner observing
     * a delegated agent run) calls this to keep the realtime model informed of long-running work
     * so it can narrate naturally when asked or when it next takes the floor.
     *
     * Optionality models **capability**, not laziness: not every provider supports injecting
     * conversation items into an already-open session (some only accept media frames and tool
     * results mid-session). Drivers that cannot inject mid-session omit the member entirely, and
     * callers must feature-detect (`if (session.SendContextNote) { ... }`) rather than assume it.
     *
     * @param text The context note to append to the conversation (plain text; the caller owns any
     * prefixing/framing policy such as "[progress]" markers).
     * @param options Optional retention policy (`StateKey`, `Ephemeral`, `MemoryText`) controlling how
     * the note is recorded in `RealtimeConversationMemory` across mid-call reconnects.
     */
    SendContextNote?(text: string, options?: RealtimeContextNoteOptions): void;

    /**
     * **Optional capability** — asks the model to voice **one brief interim update** following the
     * given instructions (e.g. "In one short sentence, tell the user the report agent has finished
     * gathering data and is now drafting"). Used by the agent layer to narrate delegated-run
     * progress while a long-running tool/agent call is still in flight.
     *
     * Implementations **must not collide with an in-flight model response**: providers reject or
     * garble overlapping generation requests. A driver must either queue the request until the
     * current response completes or skip it outright — skipping is explicitly acceptable because
     * interim updates are disposable by contract (a stale "still working…" line has no value once
     * the real result lands; the next update or the final result supersedes it).
     *
     * Like {@link IRealtimeSession.SendContextNote}, this is optional because it models provider
     * capability: drivers whose provider cannot trigger an instructed, one-off spoken response
     * mid-session omit the member, and callers must feature-detect before invoking.
     *
     * @param instructions Instructions for the single spoken update (tone, brevity, content).
     * @returns `true` when a response was actually triggered, `false` when it was skipped (e.g. a response
     *   is already in flight). A bridge that claimed the speaking floor for this turn uses this to release the
     *   floor immediately on a skip — otherwise a skipped trigger would wedge the room until the safety timer.
     *   `void`/`undefined` from legacy drivers is treated as "triggered" for backward compatibility.
     */
    RequestSpokenUpdate?(instructions: string): boolean | void;

    /**
     * **Optional capability** — asks the model to speak ONE turn that is part of the conversation:
     * captioned, transcribed and PERSISTED like any turn the model takes on its own.
     *
     * The contrast with {@link RequestSpokenUpdate} beside it is the whole point. A spoken UPDATE is
     * disposable by contract — interim delegation chatter a driver may skip and a container may throw
     * away. A spoken TURN is the conversation: an interviewer greeting a candidate, a guide opening a
     * task. Routing one through the other loses it from the record (MJ#4591).
     *
     * Same wire mechanics and collision rule as the driver's spoken update, minus the narration
     * stamp. Optional for the same reason as its sibling; callers feature-detect.
     *
     * @param instructions What to say, in the host's words; the model speaks in its own persona.
     * @returns `true` when a response was triggered, `false` when it was skipped; `void` from a legacy
     *   driver is treated as triggered.
     */
    RequestSpokenTurn?(instructions: string): boolean | void;

    /**
     * Mid-session instruction update (e.g. OpenAI `session.instructions.append`).
     *
     * @param instructions New or appended instructions for the ongoing session.
     */
    SendInstructions?(instructions: string): Promise<void>;

    /**
     * **Capability introspection.** A small, static description of what THIS live session can do, so the
     * container can ask "is it safe to call X?" instead of invoking optional methods that silently no-op (or
     * can't be supported) on some providers — the same role `IBridgeProviderFeatures` plays for bridges and
     * {@link BaseRealtimeModel.SupportsClientDirect} plays for minting. Optional: a driver that hasn't
     * declared its capabilities is treated **conservatively** (everything unsupported). As models gain
     * abilities, drivers just flip a flag — no container changes.
     */
    Capabilities?: RealtimeSessionCapabilities;

    /**
     * **Optional capability** (gate on {@link RealtimeSessionCapabilities.CanReconfigureTurnMode}) —
     * reconfigures a **live** session's turn-taking without reconnecting: e.g. switch a 1:1 agent to
     * meeting mode (auto-response off) when its room becomes multi-agent. Providers whose runtime config is
     * mutable mid-socket (OpenAI: `session.update`) implement this and report the capability `true`;
     * providers whose turn config is fixed at connect (Gemini Live's activity detection) report `false` and
     * omit the method. The container **must** check the capability before calling — never blind-invoke.
     *
     * @param params The reconfiguration to apply (e.g. `DisableAutoResponse`).
     */
    Reconfigure?(params: RealtimeReconfigureParams): void;

    /**
     * Registers a handler for provider-detected interruptions (barge-in).
     *
     * **True barge-in only:** the handler fires ONLY when user speech interrupts ACTIVE model
     * output — NOT on every user utterance. A user simply taking their normal turn while the
     * model is idle is not an interruption, and drivers must not report it as one (e.g. a raw
     * "speech started" frame must be gated on whether a model response is actually in flight).
     *
     * Turn detection / VAD is owned by the provider. The agent layer uses this hook to cancel
     * the model's current turn **and** to fire the `cancellationToken` of any in-flight
     * delegated agent run — a stale delegated result must never be narrated into a conversation
     * that has moved on.
     *
     * @param handler Invoked when the provider reports a true barge-in interruption.
     */
    OnInterruption(handler: () => void): void;

    /**
     * Registers a handler for session errors.
     *
     * Fatality semantics mirror the client-side `BaseRealtimeClient` contract:
     * - `Fatal: true` — the session is unusable (transport/socket failure, credential/token
     *   expiry, unexpected connection loss). The consumer should finalize the session (e.g.
     *   `RealtimeSessionRunner` calls `Stop()`) instead of idling forever on a dead socket.
     * - `Fatal: false` — a provider-reported, recoverable error frame; the session stays open
     *   and the consumer should log and continue.
     *
     * @param handler Invoked with each {@link RealtimeSessionError}.
     */
    OnError(handler: (error: RealtimeSessionError) => void): void;

    /**
     * **Optional capability** — registers a handler invoked when the underlying provider
     * connection closes WITHOUT the consumer having called {@link IRealtimeSession.Close}
     * (provider-side hangup, network drop). Not fired for a consumer-initiated `Close()` —
     * the caller already knows about that one.
     *
     * Optional because not every provider surface exposes a close signal cheaply; callers
     * must feature-detect (`if (session.OnClose) { ... }`). An unexpected close is typically
     * ALSO surfaced as a `Fatal` {@link IRealtimeSession.OnError}, which is the signal
     * consumers should drive finalization from.
     *
     * @param handler Invoked when the provider connection closes unexpectedly.
     */
    OnClose?(handler: () => void): void;

    /**
     * Registers a handler for usage/telemetry updates.
     *
     * Usage is checkpointed incrementally by the agent layer (debounced onto the prompt run) so
     * partial usage is never lost if the session is force-closed after a crash.
     *
     * @param handler Invoked with each {@link RealtimeUsage} update.
     */
    OnUsage(handler: (u: RealtimeUsage) => void): void;

    /**
     * Optional wire-level pruning helper for providers that support deleting individual conversation
     * items from the active socket context (e.g. OpenAI `conversation.item.delete`) after turns have
     * been folded into a rolling summary.
     *
     * @param itemId Provider conversation item ID to delete.
     * @returns `true` if the delete frame was sent; `false` if unsupported or socket not open.
     */
    DeleteConversationItem?(itemId: string): boolean;

    /**
     * **Optional capability** — awaits until the session's underlying connection and initial configuration
     * are ready to accept input and produce output.
     *
     * Drivers whose handshake or session-config application completes asynchronously after `StartSession`
     * returns implement this method so hosts can wait deterministically before streaming turns or triggering
     * an initial greeting. Drivers that omit it are treated as ready immediately upon return from
     * `StartSession`; callers must feature-detect (`await session.WaitForReady?.(timeoutMs, signal)`).
     *
     * Implementations must honor `timeoutMs` and `signal` (`AbortSignal`) and clean up any timers or signal
     * listeners when the wait settles.
     *
     * @param timeoutMs Optional maximum wait duration in milliseconds before rejecting with a timeout error.
     * @param signal Optional {@link AbortSignal} to cancel waiting early.
     * @returns A promise that resolves once the session is ready, or rejects on timeout, abort, or fatal session failure.
     */
    WaitForReady?(timeoutMs?: number, signal?: AbortSignal): Promise<void>;

    /**
     * Closes the session and releases the underlying provider connection.
     *
     * @returns A promise that resolves once the session is fully closed.
     */
    Close(): Promise<void>;
}

/**
 * Parameters used to open a {@link IRealtimeSession} via {@link BaseRealtimeModel.StartSession}.
 */
export interface RealtimeSessionParams {
    /**
     * The API name of the realtime model to use (the `MJ: AI Model Vendors` API name for the
     * driver's provider).
     */
    Model: string;

    /**
     * The system prompt that establishes the model's persona and behavior for the session.
     */
    SystemPrompt: string;

    /**
     * Optional set of tools to register at session start. Equivalent to calling
     * {@link IRealtimeSession.RegisterTools} immediately after the session opens; drivers may
     * register these eagerly when the provider accepts tool schemas at session start.
     */
    Tools?: RealtimeToolDefinition[];

    /**
     * Optional initial context to seed the conversation (e.g. the prior conversation history
     * and retrieved memory) so the model starts with the same context a loop agent assembles.
     */
    InitialContext?: string;

    /**
     * Optional open, provider-specific configuration bag (e.g. voice, language, turn-taking
     * settings, or per-conversation override fields). Typed as a JSON object rather than `any`
     * so it stays serializable and inspectable.
     */
    Config?: JSONObject;

    /**
     * Optional server-authoritative hard ceiling on the session's wall-clock duration, in seconds.
     * Set for abuse-sensitive deployments (e.g. a public web-widget guest's `VoiceMaxSessionMinutes`).
     * Drivers that support a provider-side session-duration / token-expiry bound SHOULD apply
     * `min(providerDefault, MaxSessionSeconds)` so the provider drops the connection at the cap;
     * drivers that don't simply ignore it. Independently, the server stamps the absolute deadline on
     * the session and the session janitor hard-closes (finalizing runs) at the cap regardless of
     * driver support, so this is enforced server-side even when the provider can't be told.
     *
     * When unset (`undefined`/null) there is NO MJ-imposed duration cap: drivers apply no `min(...)`
     * bound and the janitor stamps no extra deadline, so the session runs under the provider's own
     * default session/token limits and MJ's normal session lifecycle (manual end, disconnect, idle
     * cleanup). This is the default for authenticated/internal sessions, which don't need an abuse cap.
     *
     * Honoured by: the Vertex relay (it hands the cap to the relay ticket, which bounds the relayed
     * session), ElevenRealtime and ElevenLabsRealtime.
     */
    MaxSessionSeconds?: number;

    /**
     * Optional ID of the user requesting or owning the realtime session.
     * Used for auditing, rate limiting, and proxy ticket attribution.
     */
    UserID?: string;

    /**
     * Optional boolean indicating that the SystemPrompt already provides its own tool framing
     * (e.g. from BuildRealtimeAgentFraming in co-agent sessions). When true, drivers MUST NOT
     * append their own standalone delegation policy. When false or omitted, drivers may fall back
     * to heuristic substring sniffing or default policy compilation.
     */
    HasToolFraming?: boolean;

    /**
     * Whether the session model is served under zero data retention: its effective catalog
     * configuration declares `Privacy.ZeroDataRetention: true`. Drivers must not turn on provider
     * features that store session content when this is `true`. Gemini Live session resumption keeps
     * resumable session state on Google's side, so the Gemini driver leaves it off and such a
     * session ends at the provider's connection limit instead. Absent or `false` means "not declared".
     */
    ZeroDataRetention?: boolean;

    /**
     * A live avatar the session asks the model to render. A driver renders it only where its model and endpoint can;
     * anywhere else the session runs audio-only and the driver logs why ({@link RealtimeAvatarUnavailableReason}). Absent
     * means no avatar.
     */
    Avatar?: RealtimeAvatarSettings;

    /**
     * Output modality for the session. Defaults to `'audio-and-text'`. When `'listen-only'`, providers
     * configure native text-only output where supported (omitting voice synthesis) or silent playback mode.
     */
    OutputMode?: RealtimeOutputMode;

    /** Optional turn-cadence configuration when {@link OutputMode} is `'listen-only'`. */
    ListenOnly?: RealtimeListenOnlyOptions;
}

/**
 * A live avatar a session asks for. The tuning members carry the same names as a persona's avatar settings
 * (`IAIPersonaVendorSettings.Avatar`), which is where a request usually comes from.
 */
export interface RealtimeAvatarSettings {
    /** The vendor's avatar id: a preset name (for example Gemini's "Ben"), or a custom avatar's id. */
    AvatarID: string;
    /** `'preset'` (default): an avatar from the vendor's catalog. `'custom'`: one made from a reference image. */
    Kind?: 'preset' | 'custom';
    /** The MJ Storage file id of the reference image, when {@link Kind} is `'custom'`. */
    ReferenceImageFileID?: string;
    /** The preferred video resolution; a driver uses the nearest its vendor offers. */
    Resolution?: 'low' | 'standard' | 'high';
    /** What shows behind the avatar, when the vendor can change it: a named treatment, or an image from MJ Storage. */
    Background?: 'default' | 'transparent' | 'blur' | { ImageFileID: string };
    /** The persona the avatar belongs to, for logs. */
    PersonaName?: string;
    /** Where the request came from: the voiced agent's persona, or an explicit override. */
    Source?: 'persona' | 'override';
    /**
     * Who shows the avatar's video. `'room'`: a server-side session whose host publishes it into a meeting room (the
     * meeting bot decodes it and publishes a camera track), so the driver may render it there. `'client'` or absent: the
     * browser that opened the session shows it; a server-side session without `'room'` stays audio only (reason
     * `'bridged'`). A phone call never carries a request (reason `'phone'`).
     */
    Delivery?: 'client' | 'room';
}

/**
 * Why a session that asked for an avatar runs audio-only:
 * - `'endpoint'`: the model, on the endpoint serving it, renders no avatar;
 * - `'bridged'`: the session runs on the server (a meeting bot) and its host can't publish video into the room;
 * - `'phone'`: the session is a phone call (a carrier call, or one that reaches a meeting room through SIP): the caller
 *   hears the agent and sees no video, so the session asks the model for no avatar;
 * - `'custom-disabled'`: custom avatars are not enabled;
 * - `'unknown-avatar'`: the request names no avatar the vendor knows;
 * - `'no-binding'`: the persona has no avatar on this vendor;
 * - `'host'`: the app showing the call shows no agent video: it told the mint so (the embeddable widgets and the mobile
 *   app have no channel that shows it), so the session asked the model for none, or the avatar was granted and the app
 *   asked for no agent video when it connected;
 * - `'browser'`: the avatar was granted and the app asked for it, but the browser could not play it;
 * - `'decoder-missing'`: the meeting host has no usable decoder (no ffmpeg, one too old, or one without the H.264 and
 *   AAC decoders), so the meeting session asked for audio;
 * - `'decoder-failed'`: the meeting bot's decoders kept failing, so the avatar was taken down mid-meeting;
 * - `'publish-failed'`: the meeting room refused the bot's video track;
 * - `'video-off'`: the call picked an avatar (a voice that comes with one), and the voiced agent's own video setting is
 *   off, so the session asked the model for none.
 */
export type RealtimeAvatarUnavailableReason =
    | 'endpoint'
    | 'bridged'
    | 'phone'
    | 'custom-disabled'
    | 'unknown-avatar'
    | 'no-binding'
    | 'host'
    | 'browser'
    | 'decoder-missing'
    | 'decoder-failed'
    | 'publish-failed'
    | 'video-off';

/**
 * Whether a session asked for a live avatar and got one, and why not when it didn't. The mint returns it
 * ({@link ClientRealtimeSessionConfig.AvatarStatus}) and a server-side session reports it
 * ({@link IRealtimeSession.AvatarStatus}), so a call or a meeting that shows no avatar can say why.
 */
export interface RealtimeAvatarStatus {
    /** Whether the session asked for an avatar: the voiced agent's video setting is on, or the call picked one. */
    Requested: boolean;
    /** Whether the model renders the avatar in this session. */
    Granted: boolean;
    /** Why the session runs audio-only, when it asked for an avatar and was not granted one. */
    Reason?: RealtimeAvatarUnavailableReason;
}

/**
 * A transcript event emitted by the model for either the user's speech or the assistant's
 * response.
 */
export interface RealtimeTranscript {
    /**
     * Whose turn this transcript belongs to.
     */
    Role: 'user' | 'assistant';

    /**
     * The transcribed text. For `IsFinal: false` events this is the incremental **DELTA** for
     * the in-flight turn (drivers emit each new fragment, not a re-send of the accumulated
     * text); for `IsFinal: true` it is the complete turn text.
     */
    Text: string;

    /**
     * Whether this is the final transcript for the turn (`true`) or an interim delta (`false`).
     */
    IsFinal: boolean;

    /**
     * When true, this FINAL transcript REPLACES the previous final for the same in-flight turn —
     * providers that STREAM their "completed" transcription (each event carrying the full growing
     * text, e.g. Grok) set this so consumers collapse the stream into one in-place-updating turn
     * instead of a stack of growing duplicates. Absent/false: a normal, append-worthy final.
     */
    ReplacesPrevious?: boolean;

    /**
     * `'normal'` for a regular conversation turn; `'narration'` for an ephemeral
     * spoken-progress update or model-authored reasoning thought. Absent/undefined defaults to `'normal'`.
     */
    Kind?: 'normal' | 'narration';

    /**
     * `true` when this transcript represents model-authored reasoning / thoughts rather than
     * spoken audio.
     */
    IsThought?: boolean;
}

/**
 * An error surfaced by a realtime session via {@link IRealtimeSession.OnError}.
 *
 * Mirrors the client-side `RealtimeClientError` shape: `Fatal: true` means the session is
 * unusable (transport failure, credential expiry, unexpected close) and the consumer should
 * finalize; `Fatal: false` is a provider-reported, recoverable error frame.
 */
export interface RealtimeSessionError {
    /** Human-readable error message. */
    Message: string;

    /** Optional provider-specific error code. */
    Code?: string;

    /** Whether the error terminated the session. */
    Fatal: boolean;
}

/**
 * A tool-call request emitted by the model.
 */
export interface RealtimeToolCall {
    /**
     * Provider-assigned identifier for this call, used to correlate the eventual tool result.
     */
    CallID: string;

    /**
     * The name of the tool the model is requesting to invoke.
     */
    ToolName: string;

    /**
     * The arguments for the call as a JSON string, exactly as the provider emitted them.
     * Consumers parse this into the tool's expected parameter shape.
     */
    Arguments: string;

    /**
     * Optional task revision at the time the tool call was emitted. Used to detect stale/superseded results.
     */
    TaskRevision?: number;
}

/**
 * Incremental usage/telemetry reported during a realtime session.
 *
 * This is the realtime-specific counterpart to Core's request/response `ModelUsage`. Because a
 * realtime session is long-lived and usage is reported in increments (and checkpointed
 * incrementally), this type carries the token deltas a provider emits over the life of the
 * session rather than a single final tally.
 */
export interface RealtimeUsage {
    /**
     * Number of input tokens reported in this usage update.
     */
    InputTokens: number;

    /**
     * Number of output tokens reported in this usage update.
     */
    OutputTokens: number;

    /**
     * Number of voice-duration seconds reported in this usage update (cumulative snapshot).
     */
    DurationSeconds?: number;

    /**
     * Cumulative seconds spent actively sharing inbound video/screen during the session.
     * Used for video surcharge pricing (e.g. GPT-Live 1.2: `+$0.02/min` while video is shared).
     */
    ActiveVideoSeconds?: number;

    /**
     * Cumulative seconds spent in WebRTC standby mode (`session.paused` → `session.resumed`).
     * Used for standby pricing (e.g. GPT-Live 1.2: `$0.02/min` instead of `$0.05/min`).
     */
    StandbySeconds?: number;

    /**
     * Per-modality breakdown of the input tokens, when the provider reports one. Realtime models
     * bill audio and text tokens at very different rates (e.g. GPT Realtime 2.1: $32/M audio in
     * vs $4/M text in), so cost attribution REQUIRES this split — the totals alone force a wrong
     * blended rate. Absent when the provider reports only totals.
     */
    InputTokenDetails?: RealtimeUsageModalityDetail;

    /**
     * Per-modality breakdown of the output tokens, when the provider reports one, and the seconds of
     * avatar video generated since the last update (`VideoSeconds`). An update may carry only those
     * seconds, with both token totals 0. See {@link RealtimeUsage.InputTokenDetails}.
     */
    OutputTokenDetails?: RealtimeUsageModalityDetail;
}

/**
 * Per-modality token counts inside a {@link RealtimeUsage} update. All fields optional — providers
 * report different subsets (OpenAI GA: text/audio/cached on input, text/audio on output; Gemini Live:
 * text/audio/image on input, text/audio/video on output).
 *
 * Every token field is an amount for this update, like the totals. The video fields differ by
 * direction: inbound they are the session's running totals (snapshots), outbound `VideoSeconds` is
 * an amount for this update.
 */
export interface RealtimeUsageModalityDetail {
    /** Text-modality tokens. */
    TextTokens?: number;
    /** Audio-modality tokens. */
    AudioTokens?: number;
    /**
     * Image-modality tokens (input only on current providers).
     * Authoritative financial billing basis reported by inference providers (e.g. Gemini Live reports
     * inbound video frames under promptTokensDetails.IMAGE).
     */
    ImageTokens?: number;
    /**
     * Video-modality tokens, as the provider reports them (Gemini Live: `responseTokensDetails` VIDEO for
     * a generated avatar's video). Part of the update's output total when the provider counts them there.
     */
    VideoTokens?: number;
    /**
     * Tokens served from the provider's prompt cache (billed at the cached rate), of every modality. A subset of the
     * update's input total, not added to it (OpenAI: `input_token_details.cached_tokens`).
     */
    CachedTokens?: number;
    /**
     * The audio tokens served from the provider's prompt cache: a subset of both `AudioTokens` and `CachedTokens`
     * (OpenAI: `input_token_details.cached_tokens_details.audio_tokens`). `AudioTokens` less this is the uncached audio.
     */
    CachedAudioTokens?: number;
    /**
     * Inbound only: the video frames sent so far on the session's video tracks (usage basis 'frames'),
     * a running total rather than an amount for this update. Client-side telemetry; comparing it
     * against ImageTokens surfaces dropped frames.
     */
    VideoFrames?: number;
    /**
     * Seconds of video (usage basis 'seconds'). The two directions mean different things:
     * - **Inbound** (`InputTokenDetails`): the wall-clock span between the first and last frame sent so
     *   far (span-not-sum), a running total for telemetry. Provider-reported ImageTokens remain the
     *   billing basis.
     * - **Outbound** (`OutputTokenDetails`): the seconds of video the model generated since the last
     *   update (an avatar's video, from its fragment durations), an amount like the token fields.
     *   Consumers add the updates up.
     */
    VideoSeconds?: number;
}

/**
 * Minimal, Core-level definition of a tool exposed to a realtime model.
 *
 * This type lives in the lowest AI layer and is intentionally provider- and agent-agnostic.
 * The agent layer maps its richer tool metadata **down** to this type before registering tools,
 * and each concrete driver maps this type **up** to the provider's native function-calling
 * schema. Keeping the Core type minimal avoids an illegal upward dependency from Core onto the
 * agent packages.
 */
export interface RealtimeToolDefinition {
    /**
     * The tool's name, used to match provider tool-call frames back to MJ tool execution.
     */
    Name: string;

    /**
     * A human-readable description of what the tool does. Surfaced to the model so it can decide
     * when to call the tool.
     */
    Description: string;

    /**
     * A JSON-schema object describing the tool's parameters. Drivers translate this into the
     * provider's native function-parameter schema.
     */
    ParametersSchema: JSONObject;

    /**
     * When `true`, this tool only reads or inspects state without mutating the channel's surface
     * or presenting new visual content to the user. The realtime runtime uses this to skip
     * auto-revealing a channel's surface panel (and marking the channel visually used) on passive
     * inspection calls such as `browser_GetPageText` or `Whiteboard_InspectWidget`.
     * Omit or set `false` for mutating or visual-output tools (the default).
     */
    ReadsOnly?: boolean;
}

/**
 * Normalized representation of a realtime tool execution scheduling hint.
 *
 * Directs how the model should schedule its generation following a tool result:
 * - `'silent'`: Execute without model speaking response.
 * - `'whenIdle'`: Deliver tool output to model when conversational turn goes idle.
 * - `'interrupt'`: Immediately interrupt active generation to deliver tool output.
 */
export type RealtimeToolSchedulingHint = 'silent' | 'whenIdle' | 'interrupt';

/**
 * Extracts and normalizes scheduling hints (`__mj_scheduling` or legacy `scheduling`)
 * from a tool's parsed return dictionary.
 *
 * Strips both keys from `parsed` in-place so neither key leaks into the model's response payload.
 * Validates the value case-insensitively, accepting:
 * - 'SILENT' -> 'silent'
 * - 'WHEN_IDLE' -> 'whenIdle'
 * - 'INTERRUPT' | 'INTERRUPTED' -> 'interrupt'
 *
 * Warns on unrecognized values with `loggerTag` and returns `undefined`.
 *
 * @param parsed The tool output dictionary (mutated in-place to strip scheduling keys).
 * @param toolName The name of the tool being executed, for logging context.
 * @param loggerTag Optional logging tag prefix (defaults to 'Realtime').
 * @returns The normalized scheduling hint, or `undefined` if absent or unrecognized.
 */
export function ExtractToolSchedulingHint(
    parsed: object,
    toolName: string,
    loggerTag: string = 'Realtime'
): RealtimeToolSchedulingHint | undefined {
    const raw = readRealtimeBagProperty(parsed, '__mj_scheduling') ?? readRealtimeBagProperty(parsed, 'scheduling');
    if ('__mj_scheduling' in parsed) {
        Reflect.deleteProperty(parsed, '__mj_scheduling');
    }
    if ('scheduling' in parsed) {
        Reflect.deleteProperty(parsed, 'scheduling');
    }

    if (typeof raw !== 'string') {
        return undefined;
    }

    const schedStr = raw.trim().toUpperCase();
    if (schedStr.length === 0) {
        return undefined;
    }

    if (schedStr === 'SILENT') {
        return 'silent';
    } else if (schedStr === 'WHEN_IDLE') {
        return 'whenIdle';
    } else if (schedStr === 'INTERRUPT' || schedStr === 'INTERRUPTED') {
        return 'interrupt';
    } else {
        console.warn(`[${loggerTag}] Unrecognized function scheduling value "${raw}" for tool "${toolName}".`);
        return undefined;
    }
}
