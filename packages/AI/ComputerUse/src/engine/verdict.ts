/**
 * Scoring a run: deterministic postcondition and prelude-landing checks, sticky
 * checkpoint-tour latches, the cross-attempt judge-verdict cache, guards on the
 * `Impossible` verdict, and the failure memo a non-blind retry consumes.
 *
 * Pure — the engine supplies observed facts and owns the running counters.
 */

import { GoalPostcondition, TraceStep, TraceTarget } from '../types/trace.js';
import { StepRecord, JudgeVerdict } from '../types/judge.js';
import { RunCheckpoint } from '../types/params.js';
import type { CriterionVerdict } from '../judge/rubric.js';
import { InteractiveElement } from '../types/browser.js';
import { NormalizeTraceUrl, TraceUrlMatches } from './trace.js';

// ─── Goal Postconditions & Prelude Landing ─────────────

/** Cap on distilled landmark postconditions — a few stable anchors, not the whole page. */
const MAX_LANDMARK_POSTCONDITIONS = 3;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DistillOptions {
    /** The passing run's final step (source of the end-state element list). */
    finalStep?: StepRecord;
    /** The final URL (defaults to the final step's UrlAfter). */
    finalUrl?: string;
    /** The passing judge verdict (reserved for rubric-evidence enrichment). */
    finalVerdict?: JudgeVerdict;
    /** App-specific volatile query params to strip from the recorded URL. */
    volatileParams?: string[];
}

/**
 * Distill a passing run's end-state into deterministic goal postconditions:
 * one URL postcondition (final normalized URL) + up to {@link
 * MAX_LANDMARK_POSTCONDITIONS} `visible` postconditions for the end-state's
 * landmark headings (role/name presence). Returns [] when there's nothing to
 * distill.
 */
export function DistillGoalPostconditions(options: DistillOptions): GoalPostcondition[] {
    const posts: GoalPostcondition[] = [];
    const volatile = options.volatileParams ?? [];

    const url = NormalizeTraceUrl(options.finalUrl ?? options.finalStep?.UrlAfter ?? options.finalStep?.Url ?? '', volatile);
    if (url) {
        const p = new GoalPostcondition();
        p.Kind = 'url';
        p.UrlPattern = url;
        p.Description = 'final URL of the passing run';
        posts.push(p);
    }

    const elements = options.finalStep?.InteractiveElements ?? [];
    const headings = elements.filter(e => (e.Role ?? '').trim().toLowerCase() === 'heading' && (e.Name ?? '').trim());
    for (const h of headings.slice(0, MAX_LANDMARK_POSTCONDITIONS)) {
        const p = new GoalPostcondition();
        p.Kind = 'visible';
        const t = new TraceTarget();
        t.Role = h.Role;
        t.Name = h.Name;
        t.Selector = h.Selector || undefined;
        p.Target = t;
        p.Description = 'landmark heading present in the passing end-state';
        posts.push(p);
    }
    return posts;
}

/** @deprecated Use {@link DistillGoalPostconditions}. */
export function distillGoalPostconditions(options: DistillOptions): GoalPostcondition[] {
    return DistillGoalPostconditions(options);
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GoalPostconditionResult {
    post: GoalPostcondition;
    met: boolean;
    detail: string;
}

/**
 * Execute distilled goal postconditions against an observed end-state (URL +
 * interactive-element list). Pure — the engine supplies the observed facts.
 */
export function ExecuteGoalPostconditions(
    posts: GoalPostcondition[],
    observed: { url: string; elements: InteractiveElement[]; volatileParams?: string[] }
): { passed: boolean; results: GoalPostconditionResult[] } {
    const volatile = observed.volatileParams ?? [];
    const results = posts.map(post => evaluateOne(post, observed.url, observed.elements, volatile));
    return { passed: results.every(r => r.met), results };
}

/** @deprecated Use {@link ExecuteGoalPostconditions}. */
export function executeGoalPostconditions(
    posts: GoalPostcondition[],
    observed: { url: string; elements: InteractiveElement[]; volatileParams?: string[] }
): { passed: boolean; results: GoalPostconditionResult[] } {
    return ExecuteGoalPostconditions(posts, observed);
}

function evaluateOne(
    post: GoalPostcondition,
    url: string,
    elements: InteractiveElement[],
    volatile: string[]
): GoalPostconditionResult {
    if (post.Kind === 'url') {
        const met = post.UrlPattern ? TraceUrlMatches(post.UrlPattern, url, volatile) : true;
        return { post, met, detail: met ? 'URL matched' : `URL did not match: expected ${post.UrlPattern} — saw ${url}` };
    }
    const present = post.Target ? elementPresent(post.Target, elements) : false;
    if (post.Kind === 'visible') {
        return { post, met: present, detail: present ? 'element present' : 'expected element not present' };
    }
    // 'absent'
    return { post, met: !present, detail: present ? 'element unexpectedly present' : 'element absent as expected' };
}

/** Presence by role (exact) + name (substring) — robust to minor label drift. */
function elementPresent(target: TraceTarget, elements: InteractiveElement[]): boolean {
    const role = target.Role?.trim().toLowerCase();
    const name = target.Name?.trim().toLowerCase();
    if (!role && !name) {
        return false;
    }
    return elements.some(e =>
        (!role || (e.Role ?? '').trim().toLowerCase() === role) &&
        (!name || (e.Name ?? '').trim().toLowerCase().includes(name))
    );
}

/** What the engine observed about where a deterministic prelude landed. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PreludeLandingObserved {
    /** Whether a landing selector was declared. */
    hasSelector: boolean;
    /** Whether that selector became visible after the prelude. */
    selectorVisible: boolean;
    /** Whether a landing URL pattern was declared. */
    hasUrl: boolean;
    /** Whether the post-prelude URL matched that pattern. */
    urlMatched: boolean;
}

/**
 * Whether a prelude reached its declared landing. Declaring nothing trivially
 * lands — the prelude was fire-and-forget setup with no assertion.
 */
export function EvaluatePreludeLanding(o: PreludeLandingObserved): { landed: boolean; reason: string } {
    if (o.hasSelector && !o.selectorVisible) {
        return { landed: false, reason: 'expected landing element not visible after prelude' };
    }
    if (o.hasUrl && !o.urlMatched) {
        return { landed: false, reason: 'landed on an unexpected URL after prelude' };
    }
    return { landed: true, reason: 'prelude landed as expected' };
}

/** @deprecated Use {@link EvaluatePreludeLanding}. */
export function evaluatePreludeLanding(o: PreludeLandingObserved): { landed: boolean; reason: string } {
    return EvaluatePreludeLanding(o);
}

// ─── Checkpoint Tours ──────────────────────────────────

/** Sticky per-checkpoint latch state accumulated across a run. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CheckpointLatch {
    /** The checkpoint's {@link RunCheckpoint.Name}. */
    name: string;
    /** All declared deterministic assertions have passed (true when none declared). */
    assertionsMet: boolean;
    /** All declared visual criteria have been judged met (true when none declared). */
    visualMet: boolean;
    /** `assertionsMet && visualMet` — the checkpoint is fully satisfied. */
    met: boolean;
    /** Evidence accumulated as sub-conditions latched (for triage / the final reason). */
    evidence: string;
    /** Step at which `met` first became true (0 while pending). */
    stepLatched: number;
}

/** Observed end-state facts for a deterministic latch pass. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CheckpointObservation {
    url: string;
    elements: InteractiveElement[];
    volatileParams?: string[];
}

/** Whether this run is a checkpoint tour (has ≥1 checkpoint). */
export function IsCheckpointRun(checkpoints?: RunCheckpoint[]): checkpoints is RunCheckpoint[] {
    return Array.isArray(checkpoints) && checkpoints.length > 0;
}

/** @deprecated Use {@link IsCheckpointRun}. */
export function isCheckpointRun(checkpoints?: RunCheckpoint[]): checkpoints is RunCheckpoint[] {
    return IsCheckpointRun(checkpoints);
}

function hasAssertions(cp: RunCheckpoint): boolean {
    return Array.isArray(cp.Assertions) && cp.Assertions.length > 0;
}

function hasVisual(cp: RunCheckpoint): boolean {
    return Array.isArray(cp.VisualCriteria) && cp.VisualCriteria.length > 0;
}

/**
 * Fetch (creating on first touch) the latch for a checkpoint. A checkpoint with
 * no declared checks of a kind starts with that sub-condition already satisfied;
 * one with no checks at all is vacuously met (a misconfig the engine warns about).
 */
function ensureLatch(cp: RunCheckpoint, latches: Map<string, CheckpointLatch>): CheckpointLatch {
    let latch = latches.get(cp.Name);
    if (!latch) {
        const assertionsMet = !hasAssertions(cp);
        const visualMet = !hasVisual(cp);
        latch = { name: cp.Name, assertionsMet, visualMet, met: assertionsMet && visualMet, evidence: '', stepLatched: 0 };
        latches.set(cp.Name, latch);
    }
    return latch;
}

function appendEvidence(existing: string, addition: string): string {
    const add = addition.trim();
    if (!add) return existing;
    return existing ? `${existing}; ${add}` : add;
}

/** Recompute `met` and stamp `stepLatched` on the transition to met. */
function finalize(latch: CheckpointLatch, stepNumber: number): void {
    const nowMet = latch.assertionsMet && latch.visualMet;
    if (nowMet && !latch.met) {
        latch.stepLatched = stepNumber;
    }
    latch.met = nowMet;
}

/**
 * Latch checkpoints whose deterministic assertions now hold, against an observed
 * state. Free (no LLM); call every step. Sticky — a satisfied sub-condition is
 * never re-evaluated. Mutates and returns `latches`.
 */
export function LatchDeterministic(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    observed: CheckpointObservation,
    stepNumber: number
): Map<string, CheckpointLatch> {
    for (const cp of checkpoints) {
        const latch = ensureLatch(cp, latches);
        if (latch.assertionsMet) continue; // already satisfied (or none declared)
        const { passed, results } = ExecuteGoalPostconditions(cp.Assertions ?? [], observed);
        if (passed) {
            latch.assertionsMet = true;
            latch.evidence = appendEvidence(latch.evidence, results.map(r => r.detail).join('; '));
            finalize(latch, stepNumber);
        }
    }
    return latches;
}

/** @deprecated Use {@link LatchDeterministic}. */
export function latchDeterministic(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    observed: CheckpointObservation,
    stepNumber: number
): Map<string, CheckpointLatch> {
    return LatchDeterministic(checkpoints, latches, observed, stepNumber);
}

/**
 * Latch checkpoints whose visual criteria are all reported met by a judge verdict
 * (keyed by criterion text). Call after each judge evaluation in checkpoint mode.
 * Mutates and returns `latches`.
 *
 * Scalar fallback: when the verdict carries NO per-criterion breakdown, the
 * verdict's `Done` decides. `LLMJudge.applyRubric` leaves `CriteriaVerdicts`
 * undefined whenever the model omits or malforms the `criteria` array — a real LLM
 * failure mode — and without this fallback a judge that plainly said "done" would
 * latch nothing and fail the tour. In checkpoint mode the judge is only ever asked
 * about the PENDING visual criteria, so `Done` is precisely an assertion that
 * those are met. This also matches the trust the scalar-rubric replay path already
 * places in `Done`; the per-criterion breakdown is still preferred when present.
 *
 * `onlyCheckpoint` narrows the pass to a single section — required whenever the
 * judge call itself was narrowed, so a scalar `Done` cannot vouch for sections
 * the judge was never shown.
 */
export function LatchVisualFromVerdict(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    verdict: JudgeVerdict,
    stepNumber: number,
    onlyCheckpoint?: string
): Map<string, CheckpointLatch> {
    const criteriaVerdicts = verdict.CriteriaVerdicts ?? [];
    const scalarOnly = criteriaVerdicts.length === 0;
    const scope = onlyCheckpoint?.trim().toLowerCase();
    for (const cp of checkpoints) {
        // A judge call scoped to ONE section must latch only that section. The
        // scalar fallback below reads `Done` as "all the criteria I was asked
        // about are met" — true only while the call covered every pending
        // criterion, which per-frame judging no longer does.
        if (scope !== undefined && cp.Name.trim().toLowerCase() !== scope) continue;
        const latch = ensureLatch(cp, latches);
        if (latch.visualMet) continue; // already satisfied (or none declared)
        const criteria = cp.VisualCriteria ?? [];
        const byCriterion = matchCriteriaVerdicts(criteria, criteriaVerdicts, scope !== undefined);
        const allMet = scalarOnly
            ? verdict.Done === true
            : criteria.every(c => byCriterion.get(c)?.met === true);
        if (allMet) {
            latch.visualMet = true;
            const ev = scalarOnly
                ? (verdict.Reason || 'confirmed by the judge (no per-criterion breakdown)')
                : criteria.map(c => byCriterion.get(c)?.evidence ?? '').filter(Boolean).join('; ');
            latch.evidence = appendEvidence(latch.evidence, ev);
            finalize(latch, stepNumber);
        }
    }
    return latches;
}

/** A criterion text reduced to lower-case letters and digits, for comparison with the text the judge returned. */
function criterionKey(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Pairs each criterion of one checkpoint with the judge's verdict for it.
 *
 * The judge returns the criterion text itself, often with small differences, so
 * the texts are compared without case, spacing and punctuation. When the judge
 * call asked about a single-criterion checkpoint (`scoped` and `criteria.length === 1`)
 * and returned one verdict, that verdict matches even if reworded.
 */
function matchCriteriaVerdicts(
    criteria: string[],
    verdicts: CriterionVerdict[],
    scoped: boolean
): Map<string, CriterionVerdict> {
    const byKey = new Map<string, CriterionVerdict>();
    for (const cv of verdicts) {
        byKey.set(criterionKey(cv.criterion), cv);
    }
    const byPosition = scoped && criteria.length === 1 && verdicts.length === 1;
    const matched = new Map<string, CriterionVerdict>();
    criteria.forEach((criterion, i) => {
        const found = byKey.get(criterionKey(criterion)) ?? (byPosition ? verdicts[i] : undefined);
        if (found) {
            matched.set(criterion, found);
        }
    });
    return matched;
}

/** @deprecated Use {@link LatchVisualFromVerdict}. */
export function latchVisualFromVerdict(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    verdict: JudgeVerdict,
    stepNumber: number,
    onlyCheckpoint?: string
): Map<string, CheckpointLatch> {
    return LatchVisualFromVerdict(checkpoints, latches, verdict, stepNumber, onlyCheckpoint);
}

/**
 * The union of visual criteria for checkpoints whose visual sub-condition is not
 * yet latched — what the judge should evaluate next in checkpoint mode. Empty
 * when every remaining checkpoint is deterministic-only (⇒ skip the judge).
 */
export function UnlatchedVisualCriteria(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): string[] {
    const out: string[] = [];
    for (const cp of checkpoints) {
        if (!hasVisual(cp)) continue;
        if (ensureLatch(cp, latches).visualMet) continue;
        for (const c of cp.VisualCriteria ?? []) {
            if (!out.includes(c)) out.push(c);
        }
    }
    return out;
}

/** @deprecated Use {@link UnlatchedVisualCriteria}. */
export function unlatchedVisualCriteria(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): string[] {
    return UnlatchedVisualCriteria(checkpoints, latches);
}

/** One frame of a replayed trajectory: where the run was, and what it looked like. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ReplayFrame {
    /** 1-based replay step this frame was captured at. */
    stepNumber: number;
    /** URL at capture time. */
    url: string;
    /** Base64 screenshot. */
    screenshot: string;
}

/**
 * The frame to judge a checkpoint's visual criteria against.
 *
 * A tour visits each section in turn, so a section is on screen for a few steps
 * and then gone. Judging every pending criterion against the single end-state
 * frame therefore asks the judge to confirm eleven things in a picture that can
 * show at most the last one — which is why a tour that replayed every step
 * perfectly still scored 0/11 and was reported incomplete.
 *
 * When the script stores the step where the recording run saw the checkpoint
 * ({@link TraceStep.CheckpointsSeen}), the frame of that step is used. A checkpoint
 * the recording run saw after the last step has no frame: the end state shows it.
 *
 * Otherwise selection is by the checkpoint's own URL assertion rather than by step index,
 * because replay captures frames PRE-action: the frame showing what step N did is
 * the one captured at step N+1. Matching on URL sidesteps that offset entirely.
 * The LAST match wins — later frames of the same section have had more time to
 * settle. Returns undefined when the checkpoint names no URL, or when the
 * trajectory never reached it; the caller then falls back to the end state.
 */
export function SelectCheckpointFrame(
    checkpoint: RunCheckpoint,
    frames: ReplayFrame[],
    volatileParams: string[] = [],
    traceSteps: TraceStep[] = [],
    endCheckpoints: string[] = []
): ReplayFrame | undefined {
    const key = checkpoint.Name.trim().toLowerCase();
    if (endCheckpoints.some(n => n.trim().toLowerCase() === key)) {
        return undefined;
    }
    const seenAt = traceSteps.findIndex(s => (s.CheckpointsSeen ?? []).some(n => n.trim().toLowerCase() === key));
    const recorded = seenAt >= 0 ? frames.find(f => f.stepNumber === seenAt + 1) : undefined;
    if (recorded) {
        return recorded;
    }
    const patterns = checkpointUrlPatterns(checkpoint);
    if (patterns.length === 0) {
        return undefined;
    }
    for (let i = frames.length - 1; i >= 0; i--) {
        if (patterns.every(p => TraceUrlMatches(p, frames[i].url, volatileParams))) {
            return frames[i];
        }
    }
    return undefined;
}

/** The URL patterns of a checkpoint's `url` assertions. */
function checkpointUrlPatterns(checkpoint: RunCheckpoint): string[] {
    return (checkpoint.Assertions ?? [])
        .filter(a => a.Kind === 'url' && a.UrlPattern)
        .map(a => a.UrlPattern as string);
}

/** Most frames judged for one checkpoint in {@link SelectCheckpointWindowFrames}. */
export const CHECKPOINT_WINDOW_MAX_FRAMES = 8;

/** Options of {@link SelectCheckpointWindowFrames}. */
export interface CheckpointWindowOptions {
    /** Step of a frame that was already judged for this checkpoint. */
    SkipStep?: number;
    /** Query parameters to ignore when a frame URL is compared with a URL assertion. */
    VolatileParams?: string[];
    /** Most frames to give. Default {@link CHECKPOINT_WINDOW_MAX_FRAMES}. */
    MaxFrames?: number;
}

/**
 * The frames on which to judge a checkpoint that its own frame did not confirm, or
 * that has no frame of its own.
 *
 * A tour walks its checkpoints in order. So a checkpoint is on screen at or after
 * the frame where the nearest earlier checkpoint was confirmed, and at or before the
 * frame where the nearest later checkpoint was confirmed (`confirmedAt`: checkpoint
 * name → frame step). With no such checkpoint, the window starts at the first frame
 * or ends at the last frame. When the earlier frame comes after the later frame, every
 * frame is in the window. A checkpoint that names a URL is judged only on frames with
 * that URL. Gives the frames oldest first, at most `MaxFrames` of them.
 */
export function SelectCheckpointWindowFrames(
    checkpoint: RunCheckpoint,
    checkpoints: RunCheckpoint[],
    frames: ReplayFrame[],
    confirmedAt: Map<string, number>,
    options: CheckpointWindowOptions = {}
): ReplayFrame[] {
    if (frames.length === 0) {
        return [];
    }
    const [first, last] = [frames[0].stepNumber, frames[frames.length - 1].stepNumber];
    const [earlier, later] = neighborFrameSteps(checkpoint, checkpoints, confirmedAt);
    const inOrder = (earlier ?? first) <= (later ?? last);
    const low = inOrder ? (earlier ?? first) : first;
    const high = inOrder ? (later ?? last) : last;
    const patterns = checkpointUrlPatterns(checkpoint);
    const volatile = options.VolatileParams ?? [];
    return frames
        .filter(f => f.stepNumber >= low && f.stepNumber <= high && f.stepNumber !== options.SkipStep)
        .filter(f => patterns.every(p => TraceUrlMatches(p, f.url, volatile)))
        .slice(0, options.MaxFrames ?? CHECKPOINT_WINDOW_MAX_FRAMES);
}

/** The confirmed frame steps of the nearest earlier and the nearest later checkpoint that have one. */
function neighborFrameSteps(
    checkpoint: RunCheckpoint,
    checkpoints: RunCheckpoint[],
    confirmedAt: Map<string, number>
): [number | undefined, number | undefined] {
    const known = new Map([...confirmedAt].map(([name, step]) => [name.trim().toLowerCase(), step]));
    const stepOf = (cp: RunCheckpoint) => known.get(cp.Name.trim().toLowerCase());
    const index = checkpoints.findIndex(cp => cp.Name.trim().toLowerCase() === checkpoint.Name.trim().toLowerCase());
    if (index < 0) {
        return [undefined, undefined];
    }
    const earlier = checkpoints.slice(0, index).reverse().map(stepOf).find(s => s !== undefined);
    const later = checkpoints.slice(index + 1).map(stepOf).find(s => s !== undefined);
    return [earlier, later];
}

/** @deprecated Use {@link SelectCheckpointFrame}. */
export function selectCheckpointFrame(
    checkpoint: RunCheckpoint,
    frames: ReplayFrame[],
    volatileParams: string[] = []
): ReplayFrame | undefined {
    return SelectCheckpointFrame(checkpoint, frames, volatileParams);
}

/** Names of the checkpoints that declare visual criteria and have them confirmed. */
export function VisualMetCheckpointNames(checkpoints: RunCheckpoint[], latches: Map<string, CheckpointLatch>): string[] {
    return checkpoints.filter(cp => hasVisual(cp) && latches.get(cp.Name)?.visualMet === true).map(cp => cp.Name);
}

/** Find a checkpoint by name (case-insensitive, trimmed) — tolerant of LLM casing drift. */
export function FindCheckpoint(checkpoints: RunCheckpoint[], name: string): RunCheckpoint | undefined {
    const key = name.trim().toLowerCase();
    return checkpoints.find(cp => cp.Name.trim().toLowerCase() === key);
}

/** @deprecated Use {@link FindCheckpoint}. */
export function findCheckpoint(checkpoints: RunCheckpoint[], name: string): RunCheckpoint | undefined {
    return FindCheckpoint(checkpoints, name);
}

/**
 * The not-yet-latched visual criteria for a SINGLE named checkpoint (Phase
 * B) — what a controller-signaled judge call should evaluate, scoped to that
 * section so it can't cross-contaminate other sections' criteria. Empty when the
 * name is unknown, the checkpoint has no visual criteria, or they're already latched.
 */
export function CheckpointVisualCriteria(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    name: string
): string[] {
    const cp = FindCheckpoint(checkpoints, name);
    if (!cp || !hasVisual(cp)) {
        return [];
    }
    if (latches.get(cp.Name)?.visualMet) {
        return [];
    }
    return [...(cp.VisualCriteria ?? [])];
}

/** @deprecated Use {@link CheckpointVisualCriteria}. */
export function checkpointVisualCriteria(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>,
    name: string
): string[] {
    return CheckpointVisualCriteria(checkpoints, latches, name);
}

/** True iff every checkpoint is fully met. */
export function AllCheckpointsMet(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): boolean {
    return checkpoints.every(cp => ensureLatch(cp, latches).met);
}

/** @deprecated Use {@link AllCheckpointsMet}. */
export function allCheckpointsMet(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): boolean {
    return AllCheckpointsMet(checkpoints, latches);
}

/**
 * How many checkpoints are fully met. The engine samples this before and after
 * each step's latch pass: an increase is TOUR progress, which is the only
 * progress signal a tour has. Pixel-level change is not — a tour section
 * can latch while the frame looks identical (a tree expanding inside a narrow
 * panel, a chip toggling), and returning to a prior state is often *required*
 * (open→cancel, A→B→A). See the loop-reset in the engine's main loop.
 */
export function CountMetCheckpoints(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): number {
    return checkpoints.filter(cp => ensureLatch(cp, latches).met).length;
}

/** @deprecated Use {@link CountMetCheckpoints}. */
export function countMetCheckpoints(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): number {
    return CountMetCheckpoints(checkpoints, latches);
}

/**
 * Synthesize the run's final {@link JudgeVerdict} from the latch state — one
 * per-criterion verdict per checkpoint, `Done` = all met, `Confidence` = coverage.
 * This rides the existing verdict → `FinalJudgeVerdict` → `GoalCompletionOracle`
 * path with no oracle change.
 */
export function SynthesizeCheckpointVerdict(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): JudgeVerdict {
    const criteria: CriterionVerdict[] = checkpoints.map(cp => {
        const latch = ensureLatch(cp, latches);
        return {
            criterion: cp.Instruction?.trim() || cp.Name,
            met: latch.met,
            evidence: latch.evidence || (latch.met ? 'reached' : 'not reached'),
        };
    });
    const metCount = criteria.filter(c => c.met).length;
    const total = criteria.length;
    const unmet = criteria.filter(c => !c.met).map(c => c.criterion);

    const verdict = new JudgeVerdict();
    verdict.Done = total > 0 && metCount === total;
    verdict.Confidence = total > 0 ? metCount / total : 0;
    verdict.CriteriaVerdicts = criteria;
    verdict.Reason = `${metCount}/${total} checkpoints reached` + (unmet.length ? `; unmet: ${unmet.join(', ')}` : '');
    verdict.Feedback = unmet.length ? `Not yet reached: ${unmet.join(', ')}` : '';
    return verdict;
}

/** @deprecated Use {@link SynthesizeCheckpointVerdict}. */
export function synthesizeCheckpointVerdict(
    checkpoints: RunCheckpoint[],
    latches: Map<string, CheckpointLatch>
): JudgeVerdict {
    return SynthesizeCheckpointVerdict(checkpoints, latches);
}

// ─── Judge-Verdict Cache ───────────────────────────────

/** Build a stable cache key from the goal hash, current URL, and state hash. */
export function MakeJudgeCacheKey(
    goalHash: string,
    url: string,
    stateHash: string,
    volatileParams: string[] = []
): string {
    return `${goalHash}|${NormalizeTraceUrl(url, volatileParams)}|${stateHash}`;
}

/** @deprecated Use {@link MakeJudgeCacheKey}. */
export function makeJudgeCacheKey(
    goalHash: string,
    url: string,
    stateHash: string,
    volatileParams: string[] = []
): string {
    return MakeJudgeCacheKey(goalHash, url, stateHash, volatileParams);
}

/** An in-memory verdict cache keyed by {@link makeJudgeCacheKey}. */
export class JudgeVerdictCache {
    private store = new Map<string, JudgeVerdict>();

    public Get(key: string): JudgeVerdict | undefined {
        return this.store.get(key);
    }

    /** @deprecated Use {@link Get}. */
    public get(key: string): JudgeVerdict | undefined {
        return this.Get(key);
    }
    public Set(key: string, verdict: JudgeVerdict): void {
        this.store.set(key, verdict);
    }

    /** @deprecated Use {@link Set}. */
    public set(key: string, verdict: JudgeVerdict): void {
        return this.Set(key, verdict);
    }
    public Has(key: string): boolean {
        return this.store.has(key);
    }

    /** @deprecated Use {@link Has}. */
    public has(key: string): boolean {
        return this.Has(key);
    }
    public get Size(): number {
        return this.store.size;
    }

    /** @deprecated Use {@link Size}. */
    public get size(): number {
        return this.Size;
    }
    public Clear(): void {
        this.store.clear();
    }

    /** @deprecated Use {@link Clear}. */
    public clear(): void {
        return this.Clear();
    }
}

// ─── Terminal-Verdict Guards ───────────────────────────

/** Default number of concurring Impossible verdicts required to end a run. */
export const DEFAULT_IMPOSSIBLE_QUORUM = 2;

/** The outcome of gating an Impossible verdict. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ImpossibleGateResult {
    /** End the run as Impossible now (quorum reached). */
    accept: boolean;
    /** The running concurring-Impossible count to carry into the next step. */
    newCount: number;
    /** The verdict was withheld because the page was still loading. */
    suppressed: boolean;
}

/**
 * Gate an Impossible verdict. `priorCount` is how many concurring
 * Impossible verdicts have accumulated on prior steps; the caller carries the
 * returned `newCount` forward. A non-Impossible verdict resets the count. While
 * the page is loading the verdict is suppressed and the count is held (not
 * incremented, not reset) — a boot screen shouldn't build toward *or* clear the
 * quorum.
 */
export function GateImpossibleVerdict(params: {
    impossible: boolean;
    pageLoading: boolean;
    priorCount: number;
    quorum: number;
}): ImpossibleGateResult {
    if (!params.impossible) {
        return { accept: false, newCount: 0, suppressed: false };
    }
    if (params.pageLoading) {
        return { accept: false, newCount: params.priorCount, suppressed: true };
    }
    const newCount = params.priorCount + 1;
    return { accept: newCount >= params.quorum, newCount, suppressed: false };
}

/** @deprecated Use {@link GateImpossibleVerdict}. */
export function gateImpossibleVerdict(params: {
    impossible: boolean;
    pageLoading: boolean;
    priorCount: number;
    quorum: number;
}): ImpossibleGateResult {
    return GateImpossibleVerdict(params);
}

// ─── Failure Memo ──────────────────────────────────────

/** The facts a failure memo is distilled from — supplied by the engine at terminal. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FailureMemoInput {
    /** Terminal status (e.g. 'MaxStepsReached', 'Failed', 'Impossible', 'TimeBudgetExceeded'). */
    status: string;
    /** Machine failure reason when known (e.g. 'LoopDetected', 'AuthDetour'). */
    failureReason?: string;
    /** URL the run ended on. */
    finalUrl?: string;
    /** The last few distinct URLs visited (most recent last). */
    recentUrls?: string[];
    /** The final judge verdict's reason, when judged. */
    judgeReason?: string;
    /** The final judge verdict's actionable feedback, when any. */
    judgeFeedback?: string;
    /** Engine loop evidence (repeated states) — approaches to avoid on retry. */
    loopEvidence?: string;
}

/** Default cap so the memo stays within the next attempt's prompt budget. */
export const DEFAULT_FAILURE_MEMO_MAX_CHARS = 500;

/**
 * Build a compact, structured memo of why an attempt failed. Returns '' when
 * there is nothing useful to say (e.g. a clean pass — callers only emit it on
 * non-passing terminals). Always bounded to `maxChars`.
 */
export function BuildFailureMemo(input: FailureMemoInput, maxChars: number = DEFAULT_FAILURE_MEMO_MAX_CHARS): string {
    const parts: string[] = [];

    const reason = input.failureReason ? `${input.status} (${input.failureReason})` : input.status;
    parts.push(`Previous attempt ended: ${reason}.`);

    const path = shortUrl(input.finalUrl);
    if (path) {
        parts.push(`Ended on ${path}.`);
    }
    if (input.judgeReason?.trim()) {
        parts.push(`Judge: ${input.judgeReason.trim()}`);
    }
    if (input.judgeFeedback?.trim() && input.judgeFeedback.trim() !== input.judgeReason?.trim()) {
        parts.push(`Feedback: ${input.judgeFeedback.trim()}`);
    }
    if (input.loopEvidence?.trim()) {
        parts.push(`Avoid repeating: ${input.loopEvidence.trim()}`);
    }
    const trail = dedupeTrail(input.recentUrls, input.finalUrl);
    if (trail) {
        parts.push(`Recent path: ${trail}.`);
    }

    return truncate(parts.join(' '), maxChars);
}

/** @deprecated Use {@link BuildFailureMemo}. */
export function buildFailureMemo(input: FailureMemoInput, maxChars: number = DEFAULT_FAILURE_MEMO_MAX_CHARS): string {
    return BuildFailureMemo(input, maxChars);
}

// ─── Internals ─────────────────────────────────────────────

/** Path + query of a URL (origin dropped for brevity); '' on empty/unparseable. */
function shortUrl(url: string | undefined): string {
    if (!url) {
        return '';
    }
    try {
        const u = new URL(url);
        return `${u.pathname}${u.search}`;
    } catch {
        return url;
    }
}

/** A compact "a → b → c" trail of the recent distinct paths (excludes the final, already stated). */
function dedupeTrail(urls: string[] | undefined, finalUrl: string | undefined): string {
    if (!urls || urls.length === 0) {
        return '';
    }
    const finalPath = shortUrl(finalUrl);
    const paths: string[] = [];
    for (const u of urls) {
        const p = shortUrl(u);
        if (p && p !== finalPath && paths[paths.length - 1] !== p) {
            paths.push(p);
        }
    }
    return paths.slice(-4).join(' → ');
}

function truncate(text: string, maxChars: number): string {
    if (text.length <= maxChars) {
        return text;
    }
    return text.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}
