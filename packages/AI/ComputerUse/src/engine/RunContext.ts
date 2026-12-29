/**
 * Internal mutable state for a single Computer Use engine run.
 *
 * RunContext is created at the start of Run() and passed through
 * the step loop. It owns:
 *
 * - Screenshot ring buffer (bounded by ScreenshotHistoryDepth)
 * - Step history accumulation
 * - Current URL tracking
 * - Judge feedback from the previous step
 *
 * This class is NOT exported from the package — it's an internal
 * implementation detail of ComputerUseEngine. Layer 2 accesses
 * run state through the engine's protected methods, not directly.
 */

import { RunComputerUseParams } from '../types/params.js';
import { StepRecord, JudgeVerdict } from '../types/judge.js';
import type { InteractiveElement } from '../types/browser.js';
import type { BaseBrowserAdapter } from '../browser/BaseBrowserAdapter.js';
import type { CheckpointLatch } from './verdict.js';
import { SummarizeOlderSteps, DEFAULT_MAX_VERBATIM_STEPS } from './perception.js';
import { DistillActionError } from './step-control.js';

export class RunContext {
    /** Immutable reference to the original run parameters */
    public readonly Params: RunComputerUseParams;

    /** Current URL the browser is on */
    public CurrentUrl: string = '';

    /** All steps executed so far */
    public StepHistory: StepRecord[] = [];

    /** Judge feedback from the previous step (injected into the next controller prompt) */
    public LastJudgeFeedback?: string;

    /** Engine-computed loop evidence, injected into the next controller prompt. */
    public LoopEvidence?: string;

    /** Compact diagnostics digest from the previous step, injected into the next controller prompt. */
    public LastDiagnosticsDigest?: string;

    /** How many identity-provider detours the watchdog has recovered this run. */
    public AuthDetourCount: number = 0;

    /** Previous step's extracted interactive elements, for the "new since last step" diff. */
    public LastInteractiveElements?: InteractiveElement[];

    /** Controller's durable memory + plan from the previous step, echoed into the next prompt. */
    public LastMemory?: string;
    public LastPlan?: string;

    /**
     * Perceptual hash of the screenshot the judge last evaluated.
     * Used to skip re-judging an unchanged visible state.
     */
    public LastJudgedHash?: string;

    /** The last judge verdict, reused when the state is unchanged. */
    public LastJudgeVerdict?: JudgeVerdict;

    /**
     * Sticky per-checkpoint latch state for a checkpoint tour, keyed by
     * checkpoint name. Empty for non-tour runs. Once a checkpoint latches met it
     * stays met, so a run is scored on every section it reached, not just the
     * final frame.
     */
    public CheckpointState: Map<string, CheckpointLatch> = new Map();

    /** Run start timestamp (for total duration calculation) */
    public readonly StartTime: number;

    /** Per-run cancellation controller scoped exclusively to this invocation. */
    private readonly runAbortController: AbortController = new AbortController();

    /** Originating engine invocation token for cooperative cancellation isolation on reused engines. */
    public RunToken?: number;

    /** Browser adapter bound at the start of this run invocation. */
    public Adapter?: BaseBrowserAdapter;

    /** Whether this run has been permanently cancelled. */
    public get IsCancelled(): boolean {
        return this.runAbortController.signal.aborted;
    }

    /** AbortSignal scoped to this run's in-flight operations. */
    public get AbortSignal(): AbortSignal {
        return this.runAbortController.signal;
    }

    /** Permanently cancel this run and abort its in-flight operations. */
    public Cancel(): void {
        if (!this.runAbortController.signal.aborted) {
            this.runAbortController.abort();
        }
    }

    /**
     * Ring buffer of recent screenshots (base64 PNG strings).
     * Bounded by ScreenshotHistoryDepth to prevent memory growth.
     * Oldest screenshots are evicted when the buffer is full.
     */
    private screenshotBuffer: string[] = [];
    private readonly maxScreenshots: number;

    /**
     * @param screenshotDepth Size of the screenshot history. Defaults to the depth set on the params.
     */
    constructor(params: RunComputerUseParams, screenshotDepth?: number) {
        this.Params = params;
        this.maxScreenshots = screenshotDepth ?? params.ScreenshotHistoryDepth;
        this.StartTime = performance.now();
    }

    // ─── Screenshot Ring Buffer ─────────────────────────────

    /**
     * Add a screenshot to the ring buffer.
     * If the buffer is full, the oldest screenshot is evicted.
     */
    public AddScreenshot(screenshot: string): void {
        if (this.screenshotBuffer.length >= this.maxScreenshots) {
            this.screenshotBuffer.shift();
        }
        this.screenshotBuffer.push(screenshot);
    }

    /** Replaces the whole screenshot history (oldest first) and returns the history it held before. */
    public ReplaceScreenshots(screenshots: string[]): string[] {
        const previous = this.screenshotBuffer;
        this.screenshotBuffer = [...screenshots];
        return previous;
    }

    /**
     * Get the most recent screenshot (the one just captured).
     * Returns empty string if no screenshots have been taken.
     */
    public get CurrentScreenshot(): string {
        return this.screenshotBuffer.length > 0
            ? this.screenshotBuffer[this.screenshotBuffer.length - 1]
            : '';
    }

    /**
     * Get all screenshots in the ring buffer (oldest to newest).
     * Returns a copy to prevent external mutation.
     */
    public get ScreenshotHistory(): string[] {
        return [...this.screenshotBuffer];
    }

    // ─── Step History ───────────────────────────────────────

    /**
     * Add a completed step to the history.
     */
    public AddStep(step: StepRecord): void {
        this.StepHistory.push(step);
    }

    /**
     * Get the current step count (1-indexed — step 1 is the first step).
     */
    public get StepCount(): number {
        return this.StepHistory.length;
    }

    // ─── Step Summary ───────────────────────────────────────

    /**
     * Build a human-readable summary of all previous steps.
     * Included in the controller prompt for action history context.
     */
    public BuildStepSummary(): string {
        if (this.StepHistory.length === 0) return '';

        // Compaction: keep the most recent N steps verbatim; collapse
        // older ones into a one-line digest so the summary stays bounded on long
        // runs (the per-path counts keep the loop signal alive after a step
        // scrolls out of the verbatim window).
        const total = this.StepHistory.length;
        if (total <= DEFAULT_MAX_VERBATIM_STEPS) {
            return this.StepHistory.map(step => this.formatStepSummary(step)).join('\n');
        }
        const splitAt = total - DEFAULT_MAX_VERBATIM_STEPS;
        const digest = SummarizeOlderSteps(this.StepHistory.slice(0, splitAt));
        const recent = this.StepHistory.slice(splitAt).map(step => this.formatStepSummary(step));
        return [digest, ...recent].join('\n');
    }

    /**
     * Format a single step into a human-readable summary line.
     */
    private formatStepSummary(step: StepRecord): string {
        // Include the step's URL so the controller can see navigation
        // history in-context — "you have been on /app/x 4 times" becomes a
        // lookup, the prompt-side complement to engine loop detection.
        const url = this.compactUrl(step.UrlAfter || step.Url);
        const parts: string[] = [
            `Step ${step.StepNumber}${url ? ` [${url}]` : ''}: ${step.ControllerReasoning || 'No reasoning'}`,
        ];

        // Browser actions
        if (step.ActionsRequested.length > 0) {
            const actions = step.ActionsRequested.map(a => a.Type).join(', ');
            // Distilled, not raw: a Playwright call log dumped verbatim buries the
            // only actionable fact (something covered the target) in ~15 lines.
            const results = step.ActionResults
                .map(r => r.Success ? 'OK' : `FAIL: ${DistillActionError(r.Error)}`)
                .join(', ');
            parts.push(`Actions: [${actions}] → [${results}]`);
        }

        // Tool calls — include results so the LLM knows what happened
        for (const tc of step.ToolCalls) {
            const resultText = tc.Success
                ? this.truncateToolResult(tc.Result)
                : `FAIL: ${tc.Error ?? 'unknown'}`;
            parts.push(`Tool ${tc.ToolName}: ${resultText}`);
        }

        // Batch stop note: tell the controller exactly what did NOT run
        // when a multi-action batch halted early, so it can re-issue the rest.
        if (step.BatchStopReason) {
            parts.push(`[BATCH: ${step.BatchStopReason}]`);
        }

        if (step.Error) {
            parts.push(`[ERROR: ${step.Error.Message}]`);
        }

        return parts.join(' | ');
    }

    /** Compact URL for the step summary — path + query, origin dropped for brevity. */
    private compactUrl(url: string): string {
        if (!url) return '';
        try {
            const u = new URL(url);
            return `${u.pathname}${u.search}`;
        } catch {
            return url;
        }
    }

    /**
     * Truncate a tool result to a reasonable size for the controller prompt.
     * Large results (e.g., full API responses) are trimmed to avoid
     * blowing up the prompt context window.
     */
    private truncateToolResult(result: unknown, maxLength: number = 1000): string {
        if (result == null) return 'OK (no data)';
        const text = typeof result === 'string' ? result : JSON.stringify(result);
        if (text.length <= maxLength) return text;
        return text.slice(0, maxLength) + '... [truncated]';
    }

    // ─── Duration ───────────────────────────────────────────

    /**
     * Get the elapsed time since the run started (milliseconds).
     */
    public get ElapsedMs(): number {
        return performance.now() - this.StartTime;
    }
}
