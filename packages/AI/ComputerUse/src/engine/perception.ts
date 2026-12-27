/**
 * Formatting what the controller and judge see each step, all bounded so prompt
 * cost stays flat: the indexed interactive-element block, a signal-only digest of
 * browser diagnostics, and a one-line summary of steps that have scrolled out of
 * the verbatim window.
 */

import type { InteractiveElement, BrowserDiagnosticEvent } from '../types/browser.js';
import type { StepRecord } from '../types/judge.js';
import { ScoreElementTaskRelevance } from '../grounding/control-synonyms.js';

// ─── Interactive-Element List ──────────────────────────

/** Default budget for the serialized block — formatting alone is worth a large token cut. */
export const DEFAULT_ELEMENT_LIST_MAX_CHARS = 12_000;

/** Stable identity of an element across steps, for the "new since last step" (`*`) marker. */
function elementKey(el: InteractiveElement): string {
    return `${el.Role}\u0001${el.Name}\u0001${el.Selector}`;
}

/** Most options of one dropdown that the element list shows. */
const MAX_LISTED_OPTIONS = 25;

/** Render the option labels of a dropdown, bounded by {@link MAX_LISTED_OPTIONS}. */
function describeOptions(options: string[]): string {
    const listed = options.slice(0, MAX_LISTED_OPTIONS).map(o => `"${o}"`).join(' | ');
    const more = options.length - MAX_LISTED_OPTIONS;
    return more > 0 ? `${listed} | (+${more} more)` : listed;
}


const SENSITIVE_FIELD_PATTERN = /(password|passcode|otp|one[-_ ]?time|pin|cvv|cvc|ssn|secret|token|api[-_ ]?key)/i;

function isSensitiveElement(el: InteractiveElement): boolean {
    if ((el.Role ?? '').toLowerCase() === 'password') {
        return true;
    }
    const haystack = `${el.Name ?? ''} ${el.Selector ?? ''}`;
    return SENSITIVE_FIELD_PATTERN.test(haystack);
}

/** Render one element's line (without the leading index/`*`, which the caller adds). */
function describeElement(el: InteractiveElement): string {
    const parts: string[] = [];
    if (el.Scrollable) {
        parts.push('|SCROLL|');
    }
    parts.push(el.Role || 'element');
    // Name in quotes; empty name still renders "" so indices stay unambiguous.
    parts.push(`"${el.Name}"`);
    // Inputs: surface the current value (or "(empty)") unless the field is sensitive/private (G19/G7).
    if (el.Value !== undefined) {
        if (isSensitiveElement(el)) {
            parts.push(el.Value.length > 0 ? '= "[REDACTED]"' : '(empty)');
        } else {
            parts.push(el.Value.length > 0 ? `= "${el.Value}"` : '(empty)');
        }
    }
    if (el.Options && el.Options.length > 0) {
        parts.push(`options: ${describeOptions(el.Options)}`);
    }
    if (el.Disabled) {
        parts.push('(disabled)');
    }
    return parts.join(' ');
}

/** Optional settings for {@link SerializeInteractiveElements}. */
export interface SerializeElementsOptions {
    /**
     * Optional goal/task text used to rank elements by relevance when the page
     * exceeds `maxChars`, preserving goal-relevant controls instead of blindly
     * dropping the bottom of the DOM.
     */
    TaskContext?: string;
}

/** Format the task-ranked truncation notice for `dropped` omitted elements. */
function formatTaskRankedOmissionNotice(dropped: number, maxChars: number): string {
    return `… ${dropped} more element(s) omitted (task-ranked to ${maxChars} chars — scroll or narrow the view)`;
}

/** Truncate a single serialized element line to fit within `maxLen` chars while preserving `[idx] role "name"`. */
function truncateElementLine(line: string, maxLen: number): string {
    if (line.length <= maxLen) {
        return line;
    }
    if (maxLen <= 1) {
        return line.slice(0, Math.max(0, maxLen));
    }
    return `${line.slice(0, maxLen - 1)}…`;
}

/** Select the highest task-relevance lines that fit within `maxChars` (including omission notice), preserving DOM order. */
function serializeTaskRankedElements(
    rendered: Array<{ Element: InteractiveElement; Line: string; IsNew: boolean; DomPos: number }>,
    taskContext: string,
    maxChars: number
): string {
    if (maxChars <= 0) {
        return '';
    }
    const scored = rendered.map(item => ({
        ...item,
        Score: ScoreElementTaskRelevance(item.Element, taskContext, item.IsNew),
    }));
    scored.sort((a, b) => (b.Score !== a.Score ? b.Score - a.Score : a.DomPos - b.DomPos));

    // Reserve space for the worst-case omission notice so final output stays within maxChars.
    const maxNoticeChars = rendered.length > 1
        ? formatTaskRankedOmissionNotice(rendered.length, maxChars).length + 1
        : 0;
    const contentBudget = Math.max(0, maxChars - maxNoticeChars);

    const kept: Array<typeof scored[number] & { FinalLine: string }> = [];
    let used = 0;
    for (const item of scored) {
        const sep = kept.length > 0 ? 1 : 0;
        const remaining = contentBudget - used - sep;
        if (kept.length === 0) {
            const lineBudget = Math.max(1, contentBudget);
            const finalLine = truncateElementLine(item.Line, lineBudget);
            kept.push({ ...item, FinalLine: finalLine });
            used += finalLine.length;
            continue;
        }
        if (item.Line.length <= remaining) {
            kept.push({ ...item, FinalLine: item.Line });
            used += sep + item.Line.length;
        }
    }

    kept.sort((a, b) => a.DomPos - b.DomPos);
    const lines = kept.map(item => item.FinalLine);
    const dropped = rendered.length - kept.length;
    if (dropped > 0) {
        const notice = formatTaskRankedOmissionNotice(dropped, maxChars);
        if (used + 1 + notice.length <= maxChars) {
            lines.push(notice);
        } else {
            const shortNotice = `… ${dropped} more element(s) omitted`;
            if (used + 1 + shortNotice.length <= maxChars) {
                lines.push(shortNotice);
            } else {
                const avail = maxChars - shortNotice.length - 1;
                if (avail > 0 && lines.length > 0) {
                    lines[lines.length - 1] = truncateElementLine(lines[lines.length - 1], avail);
                    lines.push(shortNotice);
                }
            }
        }
    }
    return lines.join('\n');
}

/**
 * Serialize the interactive-element list for a step. `prevElements` (the prior
 * step's list) drives the `*` "new element" marker; omit it on the first step.
 * Output is capped at `maxChars` — once the budget is hit, remaining elements
 * are dropped and a truncation note is appended (never a silent cap). When
 * `options.TaskContext` is provided and the list exceeds `maxChars`, elements
 * are prioritized by lexical/synonym relevance to the task (with `*` new
 * elements pinned) and emitted in original DOM order.
 */
export function SerializeInteractiveElements(
    elements: InteractiveElement[],
    prevElements?: InteractiveElement[],
    maxChars: number = DEFAULT_ELEMENT_LIST_MAX_CHARS,
    options?: SerializeElementsOptions
): string {
    if (elements.length === 0) {
        return '(no interactive elements detected)';
    }

    const prevKeys = new Set((prevElements ?? []).map(elementKey));
    const rendered = elements.map((el, domPos) => {
        const isNew = prevElements !== undefined && !prevKeys.has(elementKey(el));
        return {
            Element: el,
            IsNew: isNew,
            DomPos: domPos,
            Line: `[${el.Index}]${isNew ? '*' : ''} ${describeElement(el)}`,
        };
    });

    const totalChars = rendered.reduce((sum, item) => sum + item.Line.length + 1, 0);
    const taskContext = options?.TaskContext?.trim();
    if (taskContext && totalChars > maxChars) {
        return serializeTaskRankedElements(rendered, taskContext, maxChars);
    }

    const lines: string[] = [];
    let used = 0;
    let dropped = 0;

    for (const item of rendered) {
        // +1 for the newline join. Keep at least one line even if it alone exceeds budget.
        if (lines.length > 0 && used + item.Line.length + 1 > maxChars) {
            dropped = rendered.length - lines.length;
            break;
        }
        lines.push(item.Line);
        used += item.Line.length + 1;
    }

    if (dropped > 0) {
        lines.push(`… ${dropped} more element(s) omitted (list truncated at ${maxChars} chars — scroll or narrow the view)`);
    }
    return lines.join('\n');
}

/** @deprecated Use {@link SerializeInteractiveElements}. */
export function serializeInteractiveElements(
    elements: InteractiveElement[],
    prevElements?: InteractiveElement[],
    maxChars: number = DEFAULT_ELEMENT_LIST_MAX_CHARS,
    options?: SerializeElementsOptions
): string {
    return SerializeInteractiveElements(elements, prevElements, maxChars, options);
}

// ─── Prompt Digests ────────────────────────────────────

/** Default diagnostics digest cap, in characters. */
export const DEFAULT_DIGEST_MAX_CHARS = 500;

/** Default number of most-recent steps kept verbatim; older ones are digested. */
export const DEFAULT_MAX_VERBATIM_STEPS = 8;

/** Console warnings are dropped as noise; errors, page errors, failed requests and crashes are kept. */
function isSignal(e: BrowserDiagnosticEvent): boolean {
    if (e.type === 'console') {
        return e.level === 'error';
    }
    return true;
}

/**
 * Digest a step's diagnostics oldest-first, capped to `maxChars` with a trailing
 * ellipsis when truncated. Returns '' when nothing signal-bearing was captured.
 */
export function FormatDiagnosticsDigest(
    events: readonly BrowserDiagnosticEvent[],
    maxChars: number = DEFAULT_DIGEST_MAX_CHARS
): string {
    const signal = events.filter(isSignal);
    if (signal.length === 0) {
        return '';
    }

    const lines: string[] = [];
    let used = 0;
    for (const e of signal) {
        const label = e.type === 'console' ? 'console.error' : e.type;
        const line = `${label}: ${e.message}`;
        if (used + line.length + 1 > maxChars) {
            if (lines.length === 0 && maxChars > 1) {
                let prefix = line.slice(0, maxChars - 1);
                const lastCode = prefix.charCodeAt(prefix.length - 1);
                if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
                    prefix = prefix.slice(0, -1);
                }
                lines.push(`${prefix}…`);
            } else {
                lines.push('…');
            }
            break;
        }
        lines.push(line);
        used += line.length + 1;
    }
    return lines.join('\n');
}

/** @deprecated Use {@link FormatDiagnosticsDigest}. */
export function formatDiagnosticsDigest(
    events: readonly BrowserDiagnosticEvent[],
    maxChars: number = DEFAULT_DIGEST_MAX_CHARS
): string {
    return FormatDiagnosticsDigest(events, maxChars);
}

/** Path + query only (origin dropped), for compact per-path counting. */
function compactPath(url: string): string {
    if (!url) return '';
    try {
        const u = new URL(url);
        return `${u.pathname}${u.search}`;
    } catch {
        return url;
    }
}

/**
 * Collapse older steps into a one-line digest: step range, per-path visit counts
 * (paths seen more than once are marked `×N`, preserving the loop signal), and an
 * error count. Returns '' for an empty input.
 */
export function SummarizeOlderSteps(steps: StepRecord[]): string {
    if (steps.length === 0) {
        return '';
    }
    const pathCounts = new Map<string, number>();
    let errorCount = 0;
    for (const step of steps) {
        const path = compactPath(step.UrlAfter || step.Url);
        if (path) {
            pathCounts.set(path, (pathCounts.get(path) ?? 0) + 1);
        }
        if (step.Error) {
            errorCount++;
        }
    }
    const paths = [...pathCounts.entries()]
        .map(([p, n]) => (n > 1 ? `${p} (×${n})` : p))
        .join(', ');
    const first = steps[0].StepNumber;
    const last = steps[steps.length - 1].StepNumber;
    const errNote = errorCount > 0 ? `; ${errorCount} error(s)` : '';
    const pathNote = paths ? `visited ${paths}` : 'no navigation';
    return `Steps ${first}–${last} (summarized): ${pathNote}${errNote}`;
}

/** @deprecated Use {@link SummarizeOlderSteps}. */
export function summarizeOlderSteps(steps: StepRecord[]): string {
    return SummarizeOlderSteps(steps);
}
