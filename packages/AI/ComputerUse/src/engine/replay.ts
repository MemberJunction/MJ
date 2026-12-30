/**
 * The pure half of replay: rehydrating a recorded step into concrete browser
 * actions, evaluating its fail-fast guards, and re-resolving a drifted target
 * under a confidence gate. The engine's Replay() loop owns the async work.
 *
 * App-agnostic: operates only on the generic trace + browser types.
 */

import { TraceStep, StepPrecondition, StepPostcondition, TraceTarget, ComputerUseTrace, GoalPostcondition } from '../types/trace.js';
import { ResolveElementByBox, TraceUrlMatches } from './trace.js';
import {
    AreControlNamesSynonymous,
    GetBestPageRowAnchorQuality,
    GetRowAnchorMatchQuality,
    HasDestructiveControlToken,
    SettleTwinByRowProximity,
} from '../grounding/control-synonyms.js';
import {
    BrowserAction,
    ClickAction,
    TypeAction,
    KeypressAction,
    SelectOptionAction,
    HoverElementAction,
    NavigateAction,
    ScrollAction,
    WaitAction,
    GoBackAction,
    GoForwardAction,
    RefreshAction,
    InteractiveElement,
} from '../types/browser.js';

// ─── Action Rehydration & Guards ───────────────────────

/** Substitute `%name%` placeholders with fresh values (Stagehand replay discipline). */
export function SubstituteVariables(text: string | undefined, values: Record<string, string>): string | undefined {
    if (text === undefined) {
        return undefined;
    }
    return text.replace(/%([A-Za-z0-9_]+)%/g, (whole, name: string) => (name in values ? values[name] : whole));
}

/** @deprecated Use {@link SubstituteVariables}. */
export function substituteVariables(text: string | undefined, values: Record<string, string>): string | undefined {
    return SubstituteVariables(text, values);
}

/**
 * A copy of the trace for one replay, with the run's values in every `%name%` placeholder of its
 * steps and goal postconditions: target names, URLs, guards and typed text. The recorder puts a
 * placeholder in all of them, so the live page checks need the values back. Step instructions keep
 * their placeholders, so a value never goes into a heal prompt. The given trace does not change.
 */
export function WithVariableValues(trace: ComputerUseTrace, values: Record<string, string>): ComputerUseTrace {
    if (Object.keys(values).length === 0) {
        return trace;
    }
    const live = Object.assign(new ComputerUseTrace(), trace);
    live.Steps = trace.Steps.map(step =>
        Object.assign(new TraceStep(), substituteDeep(step, values), { Instruction: step.Instruction }));
    live.GoalPostconditions = trace.GoalPostconditions.map(goal =>
        Object.assign(new GoalPostcondition(), substituteDeep(goal, values)));
    return live;
}

/** Copies a recorded value, with the run's values in its `%name%` placeholders. Keeps class prototypes. */
function substituteDeep(node: unknown, values: Record<string, string>): unknown {
    if (typeof node === 'string') {
        return SubstituteVariables(node, values);
    }
    if (Array.isArray(node)) {
        return node.map(item => substituteDeep(item, values));
    }
    if (node && typeof node === 'object') {
        const copy: Record<string, unknown> = Object.create(Object.getPrototypeOf(node));
        for (const [key, value] of Object.entries(node)) {
            copy[key] = substituteDeep(value, values);
        }
        return copy;
    }
    return node;
}

/**
 * Rehydrate a recorded step's action into concrete browser action(s). Returns:
 * - one action for click/hover/keypress/navigate/scroll/wait/goBack/goForward/refresh,
 * - two for a `type` with PressEnter (`[TypeAction, Keypress Enter]`),
 * - an empty array when the step is NOT deterministically replayable (a click /
 *   type with no recorded selector — heal territory), which the engine
 *   treats as a divergence.
 */
export function PlanReplayActions(step: TraceStep, values: Record<string, string> = {}): BrowserAction[] {
    const a = step.Action;
    switch (a.Method) {
        case 'click': {
            const sel = a.Target?.Selector;
            if (!sel) {
                return [];
            }
            const click = new ClickAction();
            click.Selector = sel;
            click.Button = a.Button ?? 'left';
            click.ClickCount = a.ClickCount ?? 1;
            if (a.Modifiers?.length) {
                click.Modifiers = [...a.Modifiers];
            }
            return [click];
        }
        case 'type': {
            const type = new TypeAction();
            type.Text = SubstituteVariables(a.Text, values) ?? '';
            if (!a.Target) {
                // The recorded run typed into the element that had the focus from the step before.
                return [type];
            }
            const sel = a.Target.Selector;
            if (!sel) {
                return [];
            }
            type.Selector = sel;
            // The recorded run typed with fill semantics: the text replaced the field content.
            type.ReplaceContent = true;
            const out: BrowserAction[] = [type];
            if (a.PressEnter) {
                const key = new KeypressAction();
                key.Key = 'Enter';
                out.push(key);
            }
            return out;
        }
        case 'select': {
            const sel = a.Target?.Selector;
            if (!sel) {
                return [];
            }
            const select = new SelectOptionAction();
            select.Selector = sel;
            select.Option = SubstituteVariables(a.Text, values) ?? '';
            return [select];
        }
        case 'hover': {
            const sel = a.Target?.Selector;
            if (!sel) {
                return [];
            }
            const hover = new HoverElementAction();
            hover.Selector = sel;
            return [hover];
        }
        case 'keypress': {
            const key = new KeypressAction();
            key.Key = a.Key ?? '';
            return key.Key ? [key] : [];
        }
        case 'navigate': {
            const url = SubstituteVariables(a.Url, values);
            if (!url) {
                return [];
            }
            const nav = new NavigateAction();
            nav.Url = url;
            return [nav];
        }
        case 'scroll': {
            const scroll = new ScrollAction();
            if (a.Target?.Selector) {
                scroll.Selector = a.Target.Selector;
            }
            scroll.DeltaX = a.DeltaX ?? 0;
            scroll.DeltaY = a.DeltaY ?? 0;
            scroll.X = a.PointX;
            scroll.Y = a.PointY;
            return [scroll];
        }
        case 'wait': {
            const wait = new WaitAction();
            if (a.Target?.Selector) {
                wait.Selector = a.Target.Selector;
            }
            if (a.DurationMs) {
                wait.DurationMs = a.DurationMs;
            }
            return [wait];
        }
        case 'goBack':
            return [new GoBackAction()];
        case 'goForward':
            return [new GoForwardAction()];
        case 'refresh':
            return [new RefreshAction()];
        default: {
            const _exhaustive: never = a.Method;
            return _exhaustive;
        }
    }
}

/** @deprecated Use {@link PlanReplayActions}. */
export function planReplayActions(step: TraceStep, values: Record<string, string> = {}): BrowserAction[] {
    return PlanReplayActions(step, values);
}

/** The selector a step's precondition should wait on, or undefined when it has no DOM target. */
export function TargetSelector(step: TraceStep): string | undefined {
    return step.Action.Target?.Selector;
}

/** @deprecated Use {@link TargetSelector}. */
export function targetSelector(step: TraceStep): string | undefined {
    return TargetSelector(step);
}

export interface GuardResult {
    pass: boolean;
    reason: string;
}

/**
 * Describe a URL guard failure in terms of both urls.
 *
 * "does not match expected pattern" is unactionable: it cannot distinguish app
 * drift (the route genuinely moved) from a state-dependent recording (the URL
 * encodes a prior selection, so it only ever matches in the order it was
 * recorded). Naming both makes that a one-line read instead of another
 * instrumented run.
 */
export function DescribeUrlMismatch(pattern: string, observed?: string): string {
    return observed ? `expected ${pattern} — saw ${observed}` : `expected pattern ${pattern}`;
}

/** @deprecated Use {@link DescribeUrlMismatch}. */
export function describeUrlMismatch(pattern: string, observed?: string): string {
    return DescribeUrlMismatch(pattern, observed);
}

/** Most frames a replay keeps for its end-state judge. */
export const MAX_REPLAY_JUDGE_FRAMES = 12;

/**
 * Screenshot history size for a replay. The end-state judge is the only judge call
 * of a replay, so it gets one frame for each step and one for the end state, up to
 * {@link MAX_REPLAY_JUDGE_FRAMES}. A larger configured depth is kept.
 */
export function ReplayScreenshotDepth(configuredDepth: number, stepCount: number): number {
    return Math.max(configuredDepth, Math.min(stepCount + 1, MAX_REPLAY_JUDGE_FRAMES));
}

/** Step text of a replayed step whose action has not completed. */
export const REPLAY_STEP_NOT_DONE = '[replay] NOT DONE: the action of this step did not complete.';

/**
 * Describes a replayed step for the judge: the action that replay completed, as a
 * fact. The reasoning of the recording run is left out, because it often claims a
 * checkpoint, and the judge must confirm a checkpoint only on what the screen shows.
 * Typed text is left out.
 */
export function DescribeReplayedStep(traceStep: TraceStep): string {
    const action = traceStep.Action;
    const target = action.Target;
    const label = target ? [target.Role, target.Name ? `"${target.Name.replace(/\s+/g, ' ').trim()}"` : ''].filter(Boolean).join(' ') : '';
    const on = label ? ` ${label}` : '';
    let done: string;
    switch (action.Method) {
        case 'click':
            done = `clicked${on || ' the recorded element'}${action.Modifiers?.length ? ` with ${action.Modifiers.join('+')} held` : ''}`;
            break;
        case 'type':
            done = `typed into${on || ' the recorded field'}`;
            break;
        case 'hover':
            done = `moved the mouse over${on || ' the recorded element'}`;
            break;
        case 'select':
            done = `chose the option "${action.Text ?? ''}"${on ? ` in${on}` : ''}`;
            break;
        case 'keypress':
            done = `pressed the key ${action.Key ?? ''}`.trimEnd();
            break;
        case 'navigate':
            done = `went to ${action.Url ?? 'the recorded URL'}`;
            break;
        default:
            done = `did the recorded action (${action.Method})`;
    }
    return `[replay] DONE: ${done}. This action was executed and it succeeded.`;
}

/** How the live element at a recorded selector compares with the recorded element. */
export type TargetIdentity = 'confirmed' | 'similar' | 'different' | 'absent' | 'unknown';

/**
 * Tokenize words, numbers, and semantic operator/directional symbols, keeping multi-char
 * compound operators (`!=`, `<>`, `<=`, `>=`, `==`, `>>`, `<<`, `++`, `--`, `&&`, `||`, `->`, `=>`)
 * intact while splitting distinct adjacent symbols (`$↑`, `#*`, `?*`). Decimal quantities (`10.00`)
 * are merged in linear time inside `tokenizeIdentityText` to avoid regex backtracking on long digit runs.
 */
const IDENTITY_WORD_OR_OPERATOR_RE = /[\p{L}\p{N}]+|(?:!=|<>|<=|>=|==|>>|<<|\+\+|--|&&|\|\||->|=>)|\p{S}|[+\-#*/<>=%&!?]/gu;

/**
 * Directional and comparison operators whose meaning depends on which shared operand/field
 * precedes them ("Sort Name ↑ Date ↓", "Convert 10.00 → 20.00", "Transfer 100 USD → 200 USD").
 * Ordinary separators/punctuation (`-`, `/`, `$`, `#`, `&`, `*`, `%`, `?`, `!`, `+`) are NOT
 * anchored to operands so dynamic date/counter changes ("Week of Dec 31 - Jan 6", "Page 1/10",
 * "Due 2026-01-02") remain `'similar'`.
 */
const OPERAND_ANCHORED_OPERATOR_RE = /^(?:!=|<>|<=|>=|==|>>|<<|->|=>|[<>=\u2190-\u21FF\u25B2\u25BC\u25C0\u25B6\u2B05-\u2B07])$/u;

/** Negating prefix before a substring match ("Don't Save", "Do not Save", "Never Save") that inverts intent. */
const SUBSTRING_NEGATION_PREFIX_RE = /(?:^|[\s,:(\-])(?:don['’]?t|do\s+not|not|never|no|cancel|undo|disable|cannot|can['’]?t)\s+$/i;

/** Mass-destructive scope qualifiers ("Delete All", "Delete Permanently") that must never match a singular recorded label. */
const MASS_DESTRUCTIVE_QUALIFIER_RE = /\b(all|everything|every|permanently|forever)\b/i;

/** Standalone negating words ("Don't Save Changes", "Do not submit", "Never Delete") that invert control intent. */
const IDENTITY_NEGATION_TOKEN_RE = /\b(?:don['’]?t|do\s+not|not|never|cannot|can['’]?t)\b/i;

interface IdentityToken {
    Text: string;
    IsWord: boolean;
}

/** Count leading ASCII digits (`0`-`9`) in `token`. */
function countLeadingAsciiDigits(token: string): number {
    let i = 0;
    while (i < token.length) {
        const code = token.charCodeAt(i);
        if (code < 48 || code > 57) {
            break;
        }
        i++;
    }
    return i;
}

/** True when `token` is a dotted ASCII digit sequence (`10.00`, `10.5.2`) with no leading, trailing, or repeated dots. */
function isDecimalNumericToken(token: string): boolean {
    let hasDot = false;
    let segmentHasDigit = false;
    for (let i = 0; i < token.length; i++) {
        const code = token.charCodeAt(i);
        if (code >= 48 && code <= 57) {
            segmentHasDigit = true;
        } else if (code === 46 && segmentHasDigit) {
            hasDot = true;
            segmentHasDigit = false;
        } else {
            return false;
        }
    }
    return hasDot && segmentHasDigit;
}

/** Normalize a decimal/integer token to canonical numeric form ("10.00" -> "10", "200.50" -> "200.5") so formatting changes cannot mask operand swaps. */
function normalizeIdentityOperandToken(token: string): string {
    if (isDecimalNumericToken(token)) {
        const parsed = Number(token);
        return Number.isFinite(parsed) ? String(parsed) : token;
    }
    return token;
}

/** Linear-time tokenizer for identity comparison that merges immediately adjacent `digits.digits` decimal runs (including attached units like `1.25kg` -> `['1.25', 'kg']`). */
function tokenizeIdentityText(text: string): IdentityToken[] {
    const lower = text.toLowerCase();
    const result: IdentityToken[] = [];
    let prevEnd = -1;
    let prevIsNumeric = false;
    for (const match of lower.matchAll(IDENTITY_WORD_OR_OPERATOR_RE)) {
        const raw = match[0];
        const start = match.index ?? 0;
        const end = start + raw.length;
        const isWord = /^[\p{L}\p{N}]/u.test(raw);
        if (isWord && prevIsNumeric && start === prevEnd + 1 && lower.charCodeAt(prevEnd) === 46 /* '.' */) {
            const digitCount = countLeadingAsciiDigits(raw);
            if (digitCount > 0) {
                result[result.length - 1].Text += `.${raw.slice(0, digitCount)}`;
                if (digitCount < raw.length) {
                    result.push({ Text: raw.slice(digitCount), IsWord: true });
                }
                prevEnd = end;
                prevIsNumeric = digitCount === raw.length;
                continue;
            }
        }
        const isDigits = isWord && raw.length > 0 && countLeadingAsciiDigits(raw) === raw.length;
        result.push({ Text: raw, IsWord: isWord });
        prevEnd = end;
        prevIsNumeric = isDigits;
    }
    return result;
}

/** Collect normalized alphanumeric/decimal tokens (excluding am/pm) shared by BOTH labels. */
function collectSharedIdentityTokens(left: string, right: string): Set<string> {
    const extract = (text: string): Set<string> => {
        const set = new Set<string>();
        for (const tok of tokenizeIdentityText(text)) {
            if (tok.IsWord && tok.Text !== 'am' && tok.Text !== 'pm') {
                set.add(normalizeIdentityOperandToken(tok.Text));
            }
        }
        return set;
    };
    const leftSet = extract(left);
    const rightSet = extract(right);
    const shared = new Set<string>();
    for (const tok of leftSet) {
        if (rightSet.has(tok)) {
            shared.add(tok);
        }
    }
    return shared;
}

/**
 * Return semantic operator/directional symbol signatures:
 *  - Directional/comparison operators (`↑`, `↓`, `→`, `!=`, `<>`, `<`, `>`, `=`, etc.) are
 *    anchored to the sequence of SHARED operand tokens accumulated immediately before them
 *    (with decimal normalization so `"Convert 10.00 → 20.00"` vs `"Convert 20 → 10"` and
 *    `"Transfer 100 USD → 200 USD"` vs `"Transfer 200.00 USD → 100.00 USD"` are opposing).
 *  - Separators/badges/signs (`-`, `/`, `$`, `#`, `&`, `*`, `%`, `+`, `?`) stay unanchored so date/counter
 *    changes (`"Week of Dec 31 - Jan 6"` -> `"Week of Jan 7 - Jan 13"`, `"Page 1/10"` -> `"Page 10/10"`,
 *    `"Due 2026-01-02"` -> `"Due 2026-02-02"`) remain `'similar'`, while `"Qty +1"` vs `"Qty -1"`
 *    still opposes (`['+']` vs `['-']`).
 */
function extractIdentityOperatorSymbols(text: string, sharedTokens: ReadonlySet<string>): string[] {
    const tokens = tokenizeIdentityText(text);
    const symbols: string[] = [];
    let pendingSharedOperand: string[] = [];
    let lastAnchor = '';
    for (const token of tokens) {
        if (token.IsWord) {
            const norm = normalizeIdentityOperandToken(token.Text);
            if (sharedTokens.has(norm)) {
                pendingSharedOperand.push(norm);
            }
        } else if (OPERAND_ANCHORED_OPERATOR_RE.test(token.Text)) {
            if (pendingSharedOperand.length > 0) {
                lastAnchor = pendingSharedOperand.join(' ');
                pendingSharedOperand = [];
            }
            symbols.push(`${lastAnchor}:${token.Text}`);
        } else {
            symbols.push(token.Text);
        }
    }
    return symbols;
}

/** Share of words two names have in common, from 0 to 1. Numbers and time-of-day markers do not count when other words exist. */
function nameSimilarity(a: string, b: string): number {
    const words = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    // Numbers are counts, dates or page numbers, and "am" / "pm" belong to a time of day.
    // They are compared only when a name has no other words.
    const withoutNumbers = (all: Set<string>) => {
        const kept = new Set([...all].filter(word => !/^\p{N}+$/u.test(word) && word !== 'am' && word !== 'pm'));
        return kept.size > 0 ? kept : all;
    };
    const left = withoutNumbers(words(a));
    const right = withoutNumbers(words(b));
    if (left.size === 0 || right.size === 0) {
        return left.size === right.size ? 1 : 0;
    }
    let shared = 0;
    for (const word of left) {
        if (right.has(word)) {
            shared++;
        }
    }
    return shared / (left.size + right.size - shared);
}

/** Lowest name similarity at which a changed name still counts as the same element. */
const SIMILAR_NAME_THRESHOLD = 0.5;

/** True when every symbol in `sub` appears in `sup` in the same relative order. */
function isOrderedSubsequence(sub: readonly string[], sup: readonly string[]): boolean {
    let i = 0;
    for (let j = 0; j < sup.length && i < sub.length; j++) {
        if (sup[j] === sub[i]) {
            i++;
        }
    }
    return i === sub.length;
}

/**
 * True when two symbol sequences contain genuinely opposing or transposed symbols —
 * i.e. NEITHER sequence is an ordered subsequence of the other.
 * - One-sided markers/decorations (including adjacent symbols like "Price $" -> "Price $↑",
 *   "Order #" -> "Order #*", "Required?" -> "Required?*", "Save & Close" -> "Save & Close *",
 *   "E-mail" -> "E-mail ↑") keep the shorter sequence as an ordered subsequence -> false.
 * - Opposing or transposed operators ("Zoom +" vs "Zoom -", "C++" vs "C#", "Sort ↑ *" vs "Sort ↓ *",
 *   "Sort Name ↑ Date ↓" vs "Sort Name ↓ Date ↑") fail both subsequence checks -> true.
 */
function hasOpposingOperatorSymbols(liveOps: readonly string[], targetOps: readonly string[]): boolean {
    if (liveOps.length === 0 || targetOps.length === 0) {
        return false;
    }
    return !isOrderedSubsequence(liveOps, targetOps) && !isOrderedSubsequence(targetOps, liveOps);
}

// The per-run clock is incidental when the rest of a row still identifies it.
// Keep time-only controls (e.g. calendar days) distinct and retain operators,
// negations, counts and other text outside the timestamp.
function stableTargetName(name: string): string {
    return name
        .replace(/\b\d{1,2}\/\d{1,2}\/\d{4}(?:,\s*\d{1,2}:\d{2}(?::\d{2})?\s*[ap]m)?\b/gi, '\0')
        .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?\b/gi, '\0')
        .replace(/\b\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|days?|weeks?|months?|years?)\s+ago\b/gi, '\0');
}

/**
 * Native selects without a separate label can be named by the selected option
 * or by the (possibly truncated) list of option texts. Require evidence for BOTH
 * names in this same select. A different field label must still fail identity.
 */
function matchesSelectOptions(recorded: string, live: InteractiveElement): boolean {
    if (!live.Options?.length) return false;
    const fold = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
    const options = live.Options.map(fold).filter(Boolean);
    if (!options.length) return false;
    const isOptionList = (text: string) => text.startsWith(options[0])
        && (options.join(' ').startsWith(text) || options.join('').startsWith(text));
    const before = fold(recorded);
    const now = fold(live.Name);
    return (options.includes(before) || isOptionList(before))
        && ((now === fold(live.Value ?? '') && options.includes(now)) || isOptionList(now));
}

/**
 * Compares the live element at the recorded selector with the recorded role and name.
 *  - confirmed: same role and name.
 *  - similar: same role, and the name changed only in a small part (a count, a date).
 *  - different: another element now sits at the selector.
 *  - absent: no perceived element has the selector.
 *  - unknown: nothing to compare (no selector, no role or name, or an empty element list).
 */
export function ClassifyTargetIdentity(target: TraceTarget, elements: InteractiveElement[]): TargetIdentity {
    if (!target.Selector || (!target.Role && !target.Name) || elements.length === 0) {
        return 'unknown';
    }
    const live = elements.find(e => e.Selector === target.Selector);
    if (!live) {
        return 'absent';
    }
    const fold = (text: string | undefined) => (text ?? '').trim().toLowerCase();
    if (target.Role && fold(live.Role) !== fold(target.Role)) {
        return 'different';
    }
    if (!target.Name || fold(live.Name) === fold(target.Name)) {
        return 'confirmed';
    }
    // Never treat a non-destructive recorded control that turned destructive ("New User Account" ->
    // "Delete New User Account"), escalated from singular to mass-destructive ("Delete" -> "Delete All",
    // "Delete Users" -> "Delete All Users", "Remove" -> "Remove All"), or gained/flipped a negation
    // ("Save Changes" -> "Don't Save Changes") as similar.
    const recordedIsDestructive = HasDestructiveControlToken(target.Name);
    const liveIsDestructive = HasDestructiveControlToken(live.Name);
    if (!recordedIsDestructive && liveIsDestructive) {
        return 'different';
    }
    if (recordedIsDestructive && !MASS_DESTRUCTIVE_QUALIFIER_RE.test(target.Name) && MASS_DESTRUCTIVE_QUALIFIER_RE.test(live.Name ?? '')) {
        return 'different';
    }
    if (IDENTITY_NEGATION_TOKEN_RE.test(target.Name) !== IDENTITY_NEGATION_TOKEN_RE.test(live.Name ?? '')) {
        return 'different';
    }
    const stable = stableTargetName(fold(target.Name));
    if (stable.includes('\0') && /\p{L}/u.test(stable) && stable === stableTargetName(fold(live.Name))) {
        return 'confirmed';
    }
    if (fold(target.Role) === 'combobox' && matchesSelectOptions(target.Name, live)) {
        return 'confirmed';
    }
    const sharedTokens = collectSharedIdentityTokens(live.Name ?? '', target.Name);
    const liveOps = extractIdentityOperatorSymbols(live.Name ?? '', sharedTokens);
    const targetOps = extractIdentityOperatorSymbols(target.Name, sharedTokens);
    if (hasOpposingOperatorSymbols(liveOps, targetOps)) {
        return 'different';
    }
    return nameSimilarity(live.Name ?? '', target.Name) >= SIMILAR_NAME_THRESHOLD ? 'similar' : 'different';
}

/** True when the pattern is a full URL that names only the root of a site. */
function isSiteRoot(url: URL): boolean {
    return (url.pathname === '/' || url.pathname === '') && url.search === '' && url.hash === '';
}

/**
 * The URL that the app's own redirect of the site root is expected to reach before the step acts.
 * Defined for a step that was recorded from the site root, is not a navigation, and ended on
 * another page, while the app is still on the site root. Undefined in every other case.
 */
export function SiteRootRedirectTarget(traceStep: TraceStep, liveUrl: string): string | undefined {
    const entry = traceStep.Precondition?.UrlPattern;
    const exit = traceStep.Postcondition?.UrlPattern;
    if (!entry || !exit || traceStep.Action.Method === 'navigate') {
        return undefined;
    }
    try {
        const onRoot = isSiteRoot(new URL(entry)) && isSiteRoot(new URL(liveUrl));
        return onRoot && !isSiteRoot(new URL(exit)) ? exit : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Decides whether the live page is an acceptable end page for a recorded step.
 * The recorded end URL always passes. A step recorded from the site root also passes
 * while the app is still on the site root: a single-page app redirects its root to a
 * default route at a time that changes between runs, so a recording can hold that
 * redirect as the result of the step. The next step's own guards check the page.
 */
export function ExitUrlMatches(traceStep: TraceStep, liveUrl: string, volatileParams: string[] = []): boolean {
    const pattern = traceStep.Postcondition?.UrlPattern;
    if (!pattern || TraceUrlMatches(pattern, liveUrl, volatileParams)) {
        return true;
    }
    const entry = traceStep.Precondition?.UrlPattern;
    if (!entry) {
        return false;
    }
    try {
        const recordedEntry = new URL(entry);
        const live = new URL(liveUrl);
        return recordedEntry.origin === live.origin && isSiteRoot(recordedEntry) && isSiteRoot(live);
    } catch {
        return false;
    }
}

/** Path prefixes that represent auth/error detours rather than valid SPA app-root routes. */
const ENTRY_URL_DISALLOWED_PREFIX_RE = /^\/(?:u\/login|login|logout|signin|sign-in|callback|auth|oauth|authorize|sso|mfa|consent|error|login-error|unauthorized|forbidden|not-found|401|403|404|500)(?:\/|$)/i;

/**
 * True when `livePath` is a non-auth app-root path (at least two segments, e.g.
 * `/app/rubrics` — never bare `/` or `/app`) that is the immediate parent of
 * `recordedPath` by a single default-tab segment (e.g. `/app/rubrics/Catalog`).
 * Deeper multi-segment descendants, sibling routes (`/app/home` vs `/app/data`),
 * and partial segment names (`/app/data` vs `/app/data-archive`) return false.
 */
function isAppRootAncestorPath(livePath: string, recordedPath: string): boolean {
    const normalizedLive = livePath.length > 1 && livePath.endsWith('/') ? livePath.slice(0, -1) : livePath;
    const liveSegments = normalizedLive.split('/').filter(Boolean);
    if (liveSegments.length < 2 || ENTRY_URL_DISALLOWED_PREFIX_RE.test(normalizedLive)) {
        return false;
    }
    if (!recordedPath.startsWith(`${normalizedLive}/`)) {
        return false;
    }
    const remainder = recordedPath.slice(normalizedLive.length + 1).replace(/\/+$/, '');
    return remainder.length > 0 && !remainder.includes('/');
}

/**
 * Decides whether the live page is an acceptable entry page for a recorded step.
 * A navigate step can start from any page. A step recorded on the site root accepts
 * any page of the same origin, because a single-page app redirects its root to a
 * default route at a time that changes between runs. A step that names its element
 * (role and name) can also start on the site root: an app sends a deep link there
 * when the user must log in, and the element identity check guards the action.
 * Such a step can also start on the page where it ends: a recording can read the
 * address before the app has updated it after the step before, or on its immediate
 * app-root parent (at least two segments) before the SPA appends a default-tab child segment.
 * All other steps must match the recorded pattern.
 */
export function EntryUrlMatches(traceStep: TraceStep, liveUrl: string, volatileParams: string[] = []): boolean {
    const pattern = traceStep.Precondition?.UrlPattern;
    if (!pattern || traceStep.Action.Method === 'navigate') {
        return true;
    }
    if (TraceUrlMatches(pattern, liveUrl, volatileParams)) {
        return true;
    }
    try {
        const recorded = new URL(pattern);
        const live = new URL(liveUrl);
        if (recorded.origin !== live.origin) {
            return false;
        }
        const target = traceStep.Action.Target;
        const namesElement = Boolean(target?.Role && target?.Name);
        if (isSiteRoot(recorded) || (isSiteRoot(live) && namesElement)) {
            return true;
        }
        if (namesElement && isAppRootAncestorPath(live.pathname, recorded.pathname)) {
            return true;
        }
        const endPattern = traceStep.Postcondition?.UrlPattern;
        return namesElement && Boolean(endPattern) && TraceUrlMatches(endPattern as string, liveUrl, volatileParams);
    } catch {
        return false;
    }
}

/**
 * Pure precondition decision from observed facts. Fail-fast: a declared URL
 * pattern that doesn't match, or a required target that never became visible
 * within the bound, FAILS the step (the engine then heals or diverges).
 */
export function EvaluatePrecondition(
    pre: StepPrecondition,
    observed: { urlMatched: boolean; targetVisible: boolean; targetChecked: boolean; url?: string }
): GuardResult {
    if (pre.UrlPattern && !observed.urlMatched) {
        return { pass: false, reason: `entry URL does not match ${DescribeUrlMismatch(pre.UrlPattern, observed.url)}` };
    }
    if (pre.WaitForTarget && observed.targetChecked && !observed.targetVisible) {
        return { pass: false, reason: PRECONDITION_TARGET_MISSING };
    }
    return { pass: true, reason: 'precondition satisfied' };
}

/** @deprecated Use {@link EvaluatePrecondition}. */
export function evaluatePrecondition(
    pre: StepPrecondition,
    observed: { urlMatched: boolean; targetVisible: boolean; targetChecked: boolean; url?: string }
): GuardResult {
    return EvaluatePrecondition(pre, observed);
}

/**
 * Pure postcondition decision from observed facts. A missing postcondition
 * always passes (nothing recorded to assert).
 */
export function EvaluatePostcondition(
    post: StepPostcondition | undefined,
    observed: { urlMatched: boolean; expectVisibleOk: boolean; expectChecked: boolean; url?: string }
): GuardResult {
    if (!post) {
        return { pass: true, reason: 'no postcondition recorded' };
    }
    if (post.UrlPattern && !observed.urlMatched) {
        return { pass: false, reason: `post-action URL does not match ${DescribeUrlMismatch(post.UrlPattern, observed.url)}` };
    }
    if (post.ExpectVisible && observed.expectChecked && !observed.expectVisibleOk) {
        return { pass: false, reason: 'expected element not visible after the action' };
    }
    return { pass: true, reason: 'postcondition satisfied' };
}

/** @deprecated Use {@link EvaluatePostcondition}. */
export function evaluatePostcondition(
    post: StepPostcondition | undefined,
    observed: { urlMatched: boolean; expectVisibleOk: boolean; expectChecked: boolean; url?: string }
): GuardResult {
    return EvaluatePostcondition(post, observed);
}

// ─── Self-Heal ─────────────────────────────────────────

/** Confidence at/above which a heal is accepted (mabl's gate). */
export const DEFAULT_HEAL_CONFIDENCE_THRESHOLD = 0.6;

export interface HealResolution {
    /** The re-resolved selector, when a confident match exists. */
    selector?: string;
    /** The matched element, when one was found. */
    element?: InteractiveElement;
    /** Confidence 0..1 in the re-resolution. */
    confidence: number;
    /** Human-readable explanation for the run log / drift report. */
    reason: string;
}


/**
 * Candidates that live in the recorded region, or ALL candidates when no region
 * was recorded or none of them match it.
 */
function narrowByScope(candidates: InteractiveElement[], scope?: string): InteractiveElement[] {
    const want = scope?.trim().toLowerCase();
    if (!want) {
        return candidates;
    }
    const scoped = candidates.filter(e => (e.Scope ?? '').trim().toLowerCase() === want);
    return scoped.length > 0 ? scoped : candidates;
}

/** Optional context hints and feature toggles for {@link ReresolveTarget}. */
export interface ReresolveTargetOptions {
    /** Recorded step instruction (e.g. "Click Delete for Alice Chen") for row-anchor disambiguation. */
    Instruction?: string;
    /** Explicit sibling anchor text (overrides {@link Instruction} when provided). */
    AnchorText?: string;
    /** Enable app-agnostic UI control synonym matching at 0.60 confidence (default false unless opted in by caller/engine). */
    EnableSynonyms?: boolean;
    /** Enable geometric row-proximity twin disambiguation at 0.78 confidence (default false unless opted in by caller/engine). */
    EnableRowProximity?: boolean;
}

/**
 * Resolve multiple matching twin candidates via semantic row-anchor proximity
 * first when opted in (survives table row reordering, requiring an exact full-token
 * sibling anchor match), then recorded bounding-box overlap.
 */
function disambiguateTwins(
    target: TraceTarget,
    twins: InteractiveElement[],
    allElements: InteractiveElement[],
    options?: ReresolveTargetOptions,
    allowPositionalFallback: boolean = true
): HealResolution {
    const anchorContext = options?.AnchorText ?? options?.Instruction ?? '';
    if (options?.EnableRowProximity === true && anchorContext) {
        const settled = SettleTwinByRowProximity(twins, allElements, anchorContext, target.Name, target.Role);
        if (settled) {
            return {
                selector: settled.Element.Selector,
                element: settled.Element,
                confidence: 0.78,
                reason: `${twins.length} elements match — disambiguated by row proximity (${settled.MatchQuality})`,
            };
        }
    }
    if (allowPositionalFallback) {
        const positioned = ResolveElementByBox(target.BoundingBox, twins);
        if (positioned) {
            return {
                selector: positioned.Selector,
                element: positioned,
                confidence: 0.75,
                reason: `${twins.length} elements match role+name — disambiguated by recorded position`,
            };
        }
    }
    return { confidence: 0.3, reason: `${twins.length} elements match role+name — ambiguous` };
}

/** True when `needle` appears in `haystack` on full word boundaries without an inverting negation prefix ("Don't Save"). */
function matchesOnWordBoundarySafe(haystack: string, needle: string): boolean {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped})(?=$|[^\\p{L}\\p{N}])`, 'gu');
    const needleHasNegation = /\b(?:don['’]?t|do\s+not|not|never|no|cancel|undo|disable)\b/i.test(needle);
    let match: RegExpExecArray | null;
    while ((match = re.exec(haystack)) !== null) {
        const prefix = haystack.slice(0, match.index + match[1].length);
        if (!needleHasNegation && SUBSTRING_NEGATION_PREFIX_RE.test(prefix)) {
            continue;
        }
        return true;
    }
    return false;
}

/**
 * Deterministically re-resolve a recorded target against a fresh element list by
 * accessible role + name. Confidence tiers:
 *  - 0.9  — a UNIQUE exact role+name match (the common "element moved" drift),
 *           after narrowing to the recorded region when one survives.
 *  - 0.78 — MULTIPLE role+name matches disambiguated by row-proximity to a
 *           unique full-token sibling row anchor from step context (opt-in via `EnableRowProximity`).
 *  - 0.75 — MULTIPLE role+name matches, one of which sits where the recording
 *           clicked (position breaks the tie; see below).
 *  - 0.6  — a UNIQUE name-substring match (label lightly reworded), checked BEFORE
 *           synonyms; OR a UNIQUE UI control-synonym match (e.g. "Delete" <-> "Remove",
 *           "Settings" <-> "Preferences") when opted in via `EnableSynonyms`.
 *  - 0.3  — MULTIPLE role+name matches and no positional/anchor evidence (ambiguous;
 *           the LLM seam must disambiguate).
 *  - 0    — nothing plausible, or the recorded target had no role/name.
 */
export function ReresolveTarget(
    target: TraceTarget,
    elements: InteractiveElement[],
    options?: ReresolveTargetOptions
): HealResolution {
    const role = target.Role?.trim().toLowerCase();
    const name = target.Name?.trim().toLowerCase();
    if (!role && !name) {
        return { confidence: 0, reason: 'recorded target has no role/name to re-resolve' };
    }

    const all = elements.filter(e =>
        (!role || (e.Role ?? '').trim().toLowerCase() === role) &&
        (!name || (e.Name ?? '').trim().toLowerCase() === name)
    );
    // Narrow by the region the element was recorded in, when one was recorded and
    // the page still has it. Position goes stale on any relayout; a region is
    // semantic and survives both reordering and relayout, so it is tried first.
    // A region that matches nothing is a renamed or removed region — not evidence
    // that the element is gone — so the unnarrowed candidates stand.
    const exact = narrowByScope(all, target.Scope);
    if (exact.length === 1) {
        return { selector: exact[0].Selector, element: exact[0], confidence: 0.9, reason: 'unique role+name match' };
    }
    if (exact.length > 1) {
        return disambiguateTwins(target, exact, elements, options);
    }

    // No exact match — try a unique word-bounded, role-compatible, safety-preserving
    // name-substring match BEFORE synonyms so a literal label extension ("Save" -> "Save Record")
    // always outranks a synonym, while blocking:
    //  - prefix-inverted ("Subscribe" -> "Unsubscribe") and negated ("Save" -> "Don't Save") matches
    //  - non-destructive -> destructive ("New User Account" -> "Delete New User Account")
    //  - singular -> mass-destructive escalation ("Delete" -> "Delete All")
    //  - opposing operator mutations ("Next >" -> "Next >>", "C+" -> "C++", "Price <" -> "Price <>")
    if (name) {
        const recordedIsDestructive = HasDestructiveControlToken(name);
        const recordedHasMassQualifier = MASS_DESTRUCTIVE_QUALIFIER_RE.test(name);
        const loose = elements.filter(e => {
            if (role && (e.Role ?? '').trim().toLowerCase() !== role) {
                return false;
            }
            const candName = (e.Name ?? '').trim().toLowerCase();
            if (!matchesOnWordBoundarySafe(candName, name)) {
                return false;
            }
            if (!recordedIsDestructive && HasDestructiveControlToken(candName)) {
                return false;
            }
            if (recordedIsDestructive && !recordedHasMassQualifier && MASS_DESTRUCTIVE_QUALIFIER_RE.test(candName)) {
                return false;
            }
            const shared = collectSharedIdentityTokens(candName, name);
            if (hasOpposingOperatorSymbols(extractIdentityOperatorSymbols(candName, shared), extractIdentityOperatorSymbols(name, shared))) {
                return false;
            }
            return true;
        });
        if (loose.length === 1) {
            return { selector: loose[0].Selector, element: loose[0], confidence: 0.6, reason: 'unique name-substring match' };
        }
    }

    // No exact or substring match — try app-agnostic UI control synonym matching
    // (e.g. Delete <-> Remove, Settings <-> Preferences) when explicitly opted in.
    if (name && options?.EnableSynonyms === true) {
        const roleScoped = elements.filter(e =>
            (!role || (e.Role ?? '').trim().toLowerCase() === role) &&
            AreControlNamesSynonymous(name, e.Name ?? '')
        );
        // If the recorded Scope STILL EXISTS on the page (even on non-synonymous controls like "Users/Alice/View"),
        // never let a synonym escape into a different scope ("Archive/Alice/Remove").
        const recordedScopeLower = target.Scope?.trim().toLowerCase();
        const scopeStillExistsOnPage = Boolean(
            recordedScopeLower && elements.some(e => (e.Scope ?? '').trim().toLowerCase() === recordedScopeLower)
        );
        const synonymous = scopeStillExistsOnPage
            ? roleScoped.filter(e => (e.Scope ?? '').trim().toLowerCase() === recordedScopeLower)
            : narrowByScope(roleScoped, target.Scope);
        if (synonymous.length === 1) {
            // Never accept a sole synonym when row-anchor evidence proves a strictly better target
            // row exists elsewhere on the page (e.g. Bob's "Remove" + Alice's "View", OR
            // Alice Jr.'s "Remove" + exact Alice's "View").
            const anchorContext = options?.AnchorText ?? options?.Instruction ?? '';
            if (options?.EnableRowProximity === true && anchorContext) {
                const synQuality = GetRowAnchorMatchQuality(synonymous[0], elements, anchorContext, target.Name, target.Role);
                const bestOtherQuality = GetBestPageRowAnchorQuality(elements, anchorContext, synonymous[0].Selector, target.Name, target.Role);
                if (
                    (synQuality === 'none' && bestOtherQuality !== 'none') ||
                    (synQuality === 'contiguous' && bestOtherQuality === 'exact')
                ) {
                    return { confidence: 0, reason: 'unique synonym does not match target row anchor' };
                }
            }
            return {
                selector: synonymous[0].Selector,
                element: synonymous[0],
                confidence: 0.6,
                reason: `unique control-synonym match ("${target.Name}" -> "${synonymous[0].Name}")`,
            };
        }
        if (synonymous.length > 1) {
            // Never fall back to stale recorded BoundingBox on synonym twins: if row proximity
            // cannot settle which renamed row matches, stay ambiguous rather than guessing by coordinates.
            const twin = disambiguateTwins(target, synonymous, elements, options, false);
            if (twin.selector) {
                return {
                    ...twin,
                    confidence: 0.6,
                    reason: `${synonymous.length} synonym matches — ${twin.reason}`,
                };
            }
        }
    }

    return { confidence: 0, reason: 'no element matches the recorded role+name' };
}

/** @deprecated Use {@link ReresolveTarget}. */
export function reresolveTarget(
    target: TraceTarget,
    elements: InteractiveElement[],
    options?: ReresolveTargetOptions
): HealResolution {
    return ReresolveTarget(target, elements, options);
}

/** Whether a re-resolution's confidence clears the acceptance gate. */
export function ShouldAcceptHeal(confidence: number, threshold: number = DEFAULT_HEAL_CONFIDENCE_THRESHOLD): boolean {
    return confidence >= threshold;
}

/** @deprecated Use {@link ShouldAcceptHeal}. */
export function shouldAcceptHeal(confidence: number, threshold: number = DEFAULT_HEAL_CONFIDENCE_THRESHOLD): boolean {
    return ShouldAcceptHeal(confidence, threshold);
}

/**
 * Whether a divergence is selector drift, and so in scope for re-resolution.
 *
 * This is an ALLOWLIST, and deliberately so. Exactly two divergences mean "the
 * element I recorded is not where I recorded it": the target never appeared, and
 * the action against it failed. Everything else is flow drift — the run is not
 * where it should be — and re-resolving a selector there finds a same-named
 * control on the wrong page, clicks it, and reports the run Completed from
 * somewhere it was never meant to be.
 *
 * It used to exclude reasons starting with `postcondition`, which let a URL
 * PREcondition failure through: a step recorded at /app/data, replayed at
 * /app/home with a `button "Save"` present, healed and passed.
 *
 * An exclusion list also fails open — every divergence reason added later is
 * healable until someone remembers to exclude it. This fails closed.
 */
/** Marker present in action errors produced by {@link VetoOnlySafetyGate} (terminal safety veto, never selector drift). */
export const VETO_SAFETY_GATE_ERROR_MARKER = 'VetoOnlySafetyGate';

export function IsSelectorHealable(divergenceReason: string): boolean {
    if (divergenceReason.includes(VETO_SAFETY_GATE_ERROR_MARKER)) {
        return false;
    }
    return divergenceReason.includes(PRECONDITION_TARGET_MISSING) || ACTION_FAILED.test(divergenceReason);
}

/** @deprecated Use {@link IsSelectorHealable}. */
export function isSelectorHealable(divergenceReason: string): boolean {
    return IsSelectorHealable(divergenceReason);
}

/**
 * The precondition failure that means selector drift: the recorded target never
 * became attached and visible. Shared with {@link isSelectorHealable} so the
 * producer and the predicate cannot drift apart — the wording is load-bearing.
 */
export const PRECONDITION_TARGET_MISSING = 'target never became attached+visible within the bound';

/** `action Click failed — …`, as built by the replay loop. */
const ACTION_FAILED = /(^|\s)action \S+ failed —/;
