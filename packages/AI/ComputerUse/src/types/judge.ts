/**
 * Judge-related types for the Computer Use engine.
 *
 * The Judge is the sole authority on whether a goal is met or a run is stuck.
 * The Controller proposes actions; the Judge evaluates outcomes.
 *
 * JudgeFrequency controls when the Judge is consulted:
 * - EveryStep: maximum accuracy, highest cost
 * - EveryNSteps: balance of cost and accuracy
 * - OnStagnation: only when heuristics detect potential stuckness
 */

import { BrowserAction, ActionExecutionResult, BrowserDiagnosticEvent, InteractiveElement } from './browser.js';
import type { CriterionVerdict } from '../judge/rubric.js';
import { ToolCallRecord } from './tools.js';
import { ComputerUseError } from './errors.js';
import { SettleReason } from './app-profile.js';

// ─── Judge Context ─────────────────────────────────────────
/**
 * Everything the judge needs to evaluate whether the goal is met.
 * Uses a "pull" pattern — the judge receives all context in one object
 * rather than the engine pushing individual pieces.
 */
export class JudgeContext {
    /** The natural-language goal being pursued */
    public Goal: string = '';
    /** Current screenshot as base64 PNG */
    public CurrentScreenshot: string = '';
    /**
     * Perceptual (dHash) fingerprint of the current screenshot. Lets the
     * heuristic judge detect stagnation across near-identical frames — including
     * animated spinners, which byte-equality never catches — without re-decoding
     * the PNG (the engine computes the hash once at capture). '' when unavailable.
     */
    public CurrentScreenshotHash: string = '';
    /** Recent screenshots as base64 PNGs (bounded by ScreenshotHistoryDepth) */
    public ScreenshotHistory: string[] = [];
    /**
     * When true, the judge prompt gets the history frames as images, not only the
     * current frame. A replay sets this for its end-state judge call, which is the
     * only chance to see states that were on screen in the middle of the run.
     */
    public IncludeScreenshotHistory: boolean = false;
    /** History of all steps executed so far */
    public StepHistory: StepRecord[] = [];
    /** Current step number (1-indexed) */
    public StepNumber: number = 0;
    /** Maximum steps configured for this run */
    public MaxSteps: number = 0;
    /** Current URL of the browser */
    public CurrentUrl: string = '';
    /** Whether the controller explicitly requested this judgement evaluation. */
    public ControllerRequestedJudgement: boolean = false;
    /**
     * Compact digest of the current step's browser diagnostics — console
     * errors, failed requests, crashes. Lets the judge explain an infrastructure
     * state (blank page = `ChunkLoadError`) instead of hallucinating a reason. '' when clean.
     */
    public CurrentDiagnosticsDigest: string = '';

    /**
     * Validation-criteria rubric for this run — the test's authored
     * pass criteria. When present, the judge returns a per-criterion verdict and
     * `Done` is derived as all-criteria-met. Empty → the judge uses its scalar
     * assessment of the goal.
     */
    public ValidationCriteria?: string[];

    /** Free-form application context, threaded through to the judge prompt. */
    public ApplicationContext?: string;

    /**
     * Whether this run is a checkpoint tour. Tours are scored by latching
     * sections as the trajectory passes through them, so the judge is the ONLY way
     * a visual criterion can ever latch. The navigation-shape heuristics
     * (stuck-frame, URL loop) must therefore not preempt the LLM judge here — see
     * {@link HeuristicJudge}.
     */
    public IsCheckpointTour: boolean = false;

    /**
     * Cancellation signal, passed through to the judge prompt request so
     * an in-flight judge LLM call aborts promptly when the run is stopped.
     */
    public Signal?: AbortSignal;
}

// ─── Judge Verdict ─────────────────────────────────────────
/**
 * The judge's evaluation of the current state.
 *
 * `Done` controls engine flow (stop or continue).
 * `Confidence` (0.0-1.0) is available for logging and adaptive strategies.
 * `Feedback` is injected into the Controller's next prompt if the run continues.
 */
export class JudgeVerdict {
    /** Whether the goal has been accomplished */
    public Done: boolean = false;
    /** Whether the judge has determined the goal is impossible to accomplish */
    public Impossible: boolean = false;
    /** Confidence in the verdict (0.0 = no confidence, 1.0 = certain) */
    public Confidence: number = 0;
    /** Actionable feedback for the Controller if the run should continue */
    public Feedback: string = '';
    /** Explanation of why this verdict was reached */
    public Reason: string = '';
    /** Suggested next action for the Controller (optional guidance) */
    public SuggestedNextAction?: string;
    /**
     * Per-criterion verdicts when the run supplied a validation-criteria rubric
     *. When present, `Done` is derived as all-criteria-met and the
     * evidence strings feed triage + postcondition distillation. Empty
     * when no rubric was supplied (the scalar verdict stands).
     */
    public CriteriaVerdicts?: CriterionVerdict[];
}

// ─── Judge Frequency ───────────────────────────────────────
/**
 * Controls how often the Judge is consulted.
 * Discriminated union on the `Type` field.
 */
export type JudgeFrequency =
    | EveryStepFrequency
    | EveryNStepsFrequency
    | OnStagnationFrequency;

export class EveryStepFrequency {
    public readonly Type = 'EveryStep' as const;
}

export class EveryNStepsFrequency {
    public readonly Type = 'EveryNSteps' as const;
    /** Evaluate every N steps */
    public N: number;

    constructor(n: number) {
        this.N = n;
    }
}

export class OnStagnationFrequency {
    public readonly Type = 'OnStagnation' as const;
    /** Number of identical screenshots before considering the run stagnant */
    public StagnationThreshold: number;

    constructor(threshold: number) {
        this.StagnationThreshold = threshold;
    }
}

// ─── Step Record ───────────────────────────────────────────
/**
 * Complete record of a single step in the engine's main loop.
 * Captures everything that happened: screenshot, controller decision,
 * actions executed, tool calls, judge verdict, and timing.
 *
 * This is the primary data structure that flows through:
 * - Judge evaluation (via JudgeContext.StepHistory)
 * - OnStepComplete hook (for Layer 2 persistence)
 * - ComputerUseResult.Steps (final output)
 */
export class StepRecord {
    /** Step number (1-indexed) */
    public StepNumber: number = 0;
    /** Screenshot captured at the start of this step (base64 PNG) */
    public Screenshot: string = '';
    /**
     * Perceptual (dHash) fingerprint of this step's screenshot.
     * 16-char hex, or '' when the frame could not be hashed. Shared signal for
     * loop/stagnation detection, screenshot dedupe, judge-call gating, and
     * failure classification. App-agnostic — derived from pixels only.
     */
    public ScreenshotHash: string = '';
    /**
     * Perceptual (dHash) fingerprint captured before this step's actions executed.
     * Retained when post-action observation overwrites {@link ScreenshotHash} so
     * trace recording can tell whether a step produced any visible change.
     */
    public PreActionScreenshotHash?: string;
    /** The controller's reasoning for this step */
    public ControllerReasoning: string = '';
    /** Browser actions the controller requested */
    public ActionsRequested: BrowserAction[] = [];
    /** Results of executing each browser action */
    public ActionResults: ActionExecutionResult[] = [];
    /** Tool calls executed during this step */
    public ToolCalls: ToolCallRecord[] = [];
    /** Judge verdict (if the judge was consulted this step) */
    public JudgeVerdict?: JudgeVerdict;
    /**
     * Whether the controller explicitly requested judgement this step.
     * Such a step is a deliberate "am I done?" checkpoint, not a stuck/misconfigured
     * empty step — the main loop must not count it toward the empty-step abort.
     */
    public RequestedJudgement: boolean = false;
    /**
     * The tour checkpoint the controller reported reaching this step, if
     * any — telemetry, and the trigger for a scoped judge call this step.
     */
    public CheckpointReached?: string;
    /** The one tour checkpoint this step's judge call asked about; undefined when the call covered all pending criteria. */
    public JudgedCheckpoint?: string;
    /** Names of the tour checkpoints whose visual criteria the judge confirmed on this step. */
    public CheckpointsConfirmed?: string[];
    /** Total duration of this step in milliseconds */
    public DurationMs: number = 0;
    /** Error that occurred during this step (if applicable) */
    public Error?: ComputerUseError;
    /**
     * URL of the page at the START of this step (before this step's actions ran).
     * Retained as `Url` for back-compat; prefer `UrlBefore`/`UrlAfter`.
     */
    public Url: string = '';

    // ─── Before/after URLs ─────────────────────────────
    /** URL at the start of the step (== `Url`). */
    public UrlBefore: string = '';
    /** URL after this step's actions executed. Use this for loop detection and judge context. */
    public UrlAfter: string = '';

    // ─── Split-phase timings (ms), for "app slow vs LLM slow vs agent lost" ───
    /** Wall-clock epoch (ms) when this step began. */
    public StartedAt: number = 0;
    /** Time spent waiting for the page to settle before perceiving (engine-side; not agent reasoning). */
    public SettleMs: number = 0;
    /** Why the settle loop stopped waiting this step — e.g. 'beacon-ready', 'stable', 'budget'. */
    public SettleReason: SettleReason = 'none';
 /** Browser diagnostics captured during this step (console errors, failed requests, crashes). */
    public Diagnostics: BrowserDiagnosticEvent[] = [];
    /**
     * Pre-action elements observed by the controller or replay engine. Resolve
     * action indices and click coordinates against this snapshot only, since
     * an action can remove an element or change the meaning of its index.
     * Empty when element grounding is off.
     */
    public InteractiveElements: InteractiveElement[] = [];
    /**
     * Elements observed after this step's actions for checkpoints, goal
     * postconditions and DOM assertions. Fall back to {@link InteractiveElements}
     * only when no refresh was captured. An empty array is a valid end state.
     */
    public PostActionInteractiveElements?: InteractiveElement[];
    /**
     * Set when a multi-action batch stopped before running every requested action
     * — e.g. "executed 3/5 actions, stopped: url-changed". Surfaced to the
     * next step's summary so the controller knows exactly what did NOT run.
     */
    public BatchStopReason?: string;
    /** Controller self-tracked state emitted this step: outcome eval, durable memory, plan checklist. */
    public Evaluation?: string;
    public Memory?: string;
    public Plan?: string;
    /** Time spent capturing (and hashing) the screenshot. */
    public ScreenshotMs: number = 0;
    /** Time spent in the controller LLM call. */
    public LlmMs: number = 0;
    /** Time spent executing this step's browser actions + tool calls. */
    public ActionMs: number = 0;
    /** Time spent in the judge (heuristic + LLM) this step. */
    public JudgeMs: number = 0;

    // ─── Correlation IDs (opaque strings; populated by Layer 2) ───
    /** Correlation id for the controller LLM invocation (e.g. an MJ AIPromptRun ID). */
    public ControllerPromptRunId?: string;
    /** Correlation id for the judge LLM invocation, when the judge ran this step. */
    public JudgePromptRunId?: string;
}
