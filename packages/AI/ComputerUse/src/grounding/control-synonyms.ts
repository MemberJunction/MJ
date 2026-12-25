/**
 * App-agnostic UI control synonym matching, geometric row-proximity twin
 * disambiguation (`SettleTwinByRowProximity`), and task-relevance scoring
 * for dense page element shortlisting and serialization.
 *
 * Pure and DOM-free: operates solely on {@link InteractiveElement} and
 * {@link BoundingBox} snapshots extracted from any browser adapter.
 */

import type { BoundingBox, InteractiveElement } from '../types/browser.js';

/** Minimum vertical row band tolerance in CSS pixels when matching a twin to a sibling row anchor. */
export const MIN_ROW_BAND_PX = 28; // Typical compact data-grid row height (AG Grid / Material table row)

/** Vertical distance multiplier so same-row controls strictly outrank controls in adjacent rows. */
export const ROW_VERTICAL_DISTANCE_WEIGHT = 4; // Penalizes off-row vertical delta 4x vs horizontal distance

/** Minimum relative distance margin the winning twin must beat the runner-up by to break ambiguity. */
export const TWIN_DISAMBIGUATION_MARGIN_RATIO = 1.25; // Runner-up must be at least 25% farther than the winner

/** Minimum lexical token length considered meaningful for anchor / relevance matching. */
const MIN_MEANINGFUL_TOKEN_LENGTH = 2; // Filters single-character noise tokens like "a" or "x"

/** Numerically stable `log(exp(a) + exp(b))` shared by logprob scoring modules. */
export function LogAddExp(a: number, b: number): number {
    if (a === -Infinity) return b;
    if (b === -Infinity) return a;
    const maxVal = Math.max(a, b);
    return maxVal + Math.log(Math.exp(a - maxVal) + Math.exp(b - maxVal));
}

/**
 * High-precision app-agnostic UI control synonym groups.
 * Index 0 of each group is the canonical stem; every member in the group maps
 * to that canonical stem for deterministic synonym matching and task ranking.
 * Groups with divergent side effects (e.g. Discard vs Delete, Close vs Finish,
 * OK vs Send, Search vs Filter, Save vs Apply, Edit vs Rename, Next vs Proceed,
 * Sign Off vs Sign Out, Copy vs Duplicate) are intentionally excluded.
 */
const CONTROL_SYNONYM_GROUPS: readonly (readonly string[])[] = [
    ['delete', 'remove', 'trash', 'erase'],
    ['settings', 'preferences', 'options', 'configuration', 'config'],
    ['signin', 'sign in', 'log in', 'login'],
    ['signout', 'sign out', 'log out', 'logout', 'log off'],
    ['cancel', 'dismiss', 'abort'],
    ['edit', 'modify'],
    ['create', 'add', 'new', 'insert'],
    ['refresh', 'reload', 'sync'],
    ['search', 'find', 'lookup'],
    ['export', 'download'],
    ['import', 'upload'],
    ['next', 'continue', 'forward'],
    ['back', 'previous', 'prev'],
    ['duplicate', 'clone'],
    ['view', 'open', 'inspect', 'details'],
];

/** Destructive verb tokens that a non-destructive recorded control label may never be mapped into. */
const DESTRUCTIVE_CONTROL_TOKENS: ReadonlySet<string> = new Set(['delete', 'remove', 'trash', 'erase']);

/** Common UI instruction stop-words excluded when extracting row-anchor keywords. */
const ANCHOR_STOP_WORDS = new Set<string>([
    'the', 'for', 'row', 'item', 'record', 'line', 'entry', 'click', 'press', 'tap',
    'select', 'choose', 'button', 'link', 'icon', 'menu', 'field', 'input', 'textbox',
    'in', 'on', 'of', 'to', 'at', 'by', 'from', 'with', 'and', 'or', 'next', 'under',
    'inside', 'table', 'grid', 'list', 'panel', 'modal', 'dialog', 'page', 'section',
]);

/** Fast lookup table from normalized phrase/token -> canonical synonym stem. */
const SYNONYM_LOOKUP = buildSynonymLookup();

/** Multi-word synonym phrases sorted longest-first for phrase canonicalization. */
const MULTI_WORD_SYNONYMS = buildMultiWordSynonyms();

function buildSynonymLookup(): Map<string, string> {
    const map = new Map<string, string>();
    for (const group of CONTROL_SYNONYM_GROUPS) {
        const canonical = group[0];
        for (const phrase of group) {
            map.set(phrase, canonical);
        }
    }
    return map;
}

function buildMultiWordSynonyms(): Array<{ Phrase: string; Canonical: string }> {
    const entries: Array<{ Phrase: string; Canonical: string }> = [];
    for (const group of CONTROL_SYNONYM_GROUPS) {
        const canonical = group[0];
        for (const phrase of group) {
            if (phrase.includes(' ')) {
                entries.push({ Phrase: phrase, Canonical: canonical });
            }
        }
    }
    entries.sort((a, b) => b.Phrase.length - a.Phrase.length);
    return entries;
}

/** Split text into lowercase alphanumeric tokens. */
export function TokenizeControlText(text: string): string[] {
    return text
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}

/**
 * Canonicalize a control label by collapsing multi-word UI synonyms (e.g. "sign in" -> "signin")
 * and replacing single-word UI verbs/nouns with their canonical synonym stem.
 */
export function CanonicalizeControlName(name: string): string[] {
    let normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!normalized) {
        return [];
    }
    for (const entry of MULTI_WORD_SYNONYMS) {
        const pattern = new RegExp(`\\b${entry.Phrase.replace(/\s+/g, '\\s+')}\\b`, 'g');
        normalized = normalized.replace(pattern, () => entry.Canonical);
    }
    return TokenizeControlText(normalized).map(token => SYNONYM_LOOKUP.get(token) ?? token);
}

/**
 * Return true when two control names are semantically equivalent under the UI
 * control synonym table (e.g. "Delete Member" <-> "Remove Member",
 * "Settings" <-> "Preferences", "Sign In" <-> "Log In") while requiring all
 * non-synonym tokens to match in order and cardinality.
 */
export function AreControlNamesSynonymous(recordedName: string, candidateName: string): boolean {
    const rawRecorded = recordedName.trim().toLowerCase();
    const rawCandidate = candidateName.trim().toLowerCase();
    if (!rawRecorded || !rawCandidate || rawRecorded === rawCandidate) {
        return false;
    }
    const leftRawTokens = TokenizeControlText(rawRecorded);
    const rightRawTokens = TokenizeControlText(rawCandidate);
    const recordedIsDestructive = leftRawTokens.some(t => DESTRUCTIVE_CONTROL_TOKENS.has(t));
    const candidateIsDestructive = rightRawTokens.some(t => DESTRUCTIVE_CONTROL_TOKENS.has(t));
    if (!recordedIsDestructive && candidateIsDestructive) {
        return false;
    }

    const left = CanonicalizeControlName(rawRecorded);
    const right = CanonicalizeControlName(rawCandidate);
    if (left.length === 0 || left.length !== right.length) {
        return false;
    }
    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
            return false;
        }
    }
    return true;
}

/** Compute the center point and height of a bounding box. */
function boxMetrics(box: BoundingBox): { CenterX: number; CenterY: number; Height: number } {
    return {
        CenterX: (box.XMin + box.XMax) / 2,
        CenterY: (box.YMin + box.YMax) / 2,
        Height: Math.max(0, box.YMax - box.YMin),
    };
}

/** Horizontal edge-to-edge gap between two boxes (0 if horizontally overlapping). */
function horizontalGap(a: BoundingBox, b: BoundingBox): number {
    if (a.XMax < b.XMin) {
        return b.XMin - a.XMax;
    }
    if (b.XMax < a.XMin) {
        return a.XMin - b.XMax;
    }
    return 0;
}

/**
 * Extract discriminating anchor tokens from an instruction / explicit anchor
 * text by excluding the target's own tokens and generic action stop-words.
 */
export function ExtractAnchorTokens(anchorContext: string, targetName?: string, targetRole?: string): string[] {
    const excluded = new Set<string>(ANCHOR_STOP_WORDS);
    if (targetName) {
        for (const token of TokenizeControlText(targetName)) {
            excluded.add(token);
        }
        for (const canonical of CanonicalizeControlName(targetName)) {
            excluded.add(canonical);
        }
    }
    if (targetRole) {
        for (const token of TokenizeControlText(targetRole)) {
            excluded.add(token);
        }
    }
    const seen = new Set<string>();
    const result: string[] = [];
    for (const token of TokenizeControlText(anchorContext)) {
        const canonical = SYNONYM_LOOKUP.get(token) ?? token;
        if (
            token.length >= MIN_MEANINGFUL_TOKEN_LENGTH &&
            !excluded.has(token) &&
            !excluded.has(canonical) &&
            !seen.has(token)
        ) {
            seen.add(token);
            result.push(token);
        }
    }
    return result;
}

/** Count how many anchor tokens match an element's Name, Value, or Scope. */
function countAnchorMatches(el: InteractiveElement, anchorTokens: readonly string[]): number {
    const haystackTokens = new Set<string>([
        ...TokenizeControlText(el.Name ?? ''),
        ...TokenizeControlText(el.Value ?? ''),
        ...TokenizeControlText(el.Scope ?? ''),
    ]);
    let hits = 0;
    for (const token of anchorTokens) {
        if (haystackTokens.has(token)) {
            hits++;
        }
    }
    return hits;
}

/** Result returned by {@link SettleTwinByRowProximity}. */
export interface TwinDisambiguationResult {
    /** The winning twin element. */
    Element: InteractiveElement;
    /** The sibling anchor element whose row geometry disambiguated the twin. */
    Anchor: InteractiveElement;
    /** Combined weighted distance score (lower is closer). */
    Distance: number;
}

/**
 * Find the single anchor element among `allElements` (excluding the identical
 * twin candidates themselves) that matches ALL discriminating `anchorTokens`.
 * Requiring a full token match prevents partial matches (e.g. matching
 * "Alice Wong" when "Alice Chen" is absent, or matching a stray word from a
 * multi-clause sentence) from overriding recorded position evidence.
 */
function findUniqueRowAnchor(
    twins: readonly InteractiveElement[],
    allElements: readonly InteractiveElement[],
    anchorTokens: readonly string[]
): InteractiveElement | undefined {
    const twinSelectors = new Set(twins.map(t => t.Selector));
    const exactAnchors: InteractiveElement[] = [];

    for (const candidate of allElements) {
        if (twinSelectors.has(candidate.Selector) || !candidate.BoundingBox) {
            continue;
        }
        const hits = countAnchorMatches(candidate, anchorTokens);
        if (hits === anchorTokens.length) {
            exactAnchors.push(candidate);
        }
    }

    return exactAnchors.length === 1 ? exactAnchors[0] : undefined;
}

/**
 * Disambiguate identical twin controls (e.g. 15 "Edit" or "Delete" buttons in
 * a data table) using geometric row proximity (`Y`-band alignment + horizontal
 * distance) to a unique sibling anchor element identified by `anchorContext`.
 *
 * Returns `undefined` whenever no unique row anchor exists or no twin sits on
 * the anchor's row with a clear geometric margin (fail-closed).
 *
 * Inspired by Kamil Pyć's `PycKamil/skyfall` (`KamilPyc/gemma-4-E2B-skyfall-coreai`).
 */
export function SettleTwinByRowProximity(
    twins: readonly InteractiveElement[],
    allElements: readonly InteractiveElement[],
    anchorContext: string,
    targetName?: string,
    targetRole?: string
): TwinDisambiguationResult | undefined {
    if (twins.length < 2 || !anchorContext.trim()) {
        return undefined;
    }
    const anchorTokens = ExtractAnchorTokens(anchorContext, targetName, targetRole);
    if (anchorTokens.length === 0) {
        return undefined;
    }
    const anchor = findUniqueRowAnchor(twins, allElements, anchorTokens);
    if (!anchor?.BoundingBox) {
        return undefined;
    }
    const anchorBox = anchor.BoundingBox;
    const anchorGeo = boxMetrics(anchorBox);
    const scored: Array<{ Element: InteractiveElement; Distance: number }> = [];

    for (const twin of twins) {
        if (!twin.BoundingBox) {
            continue;
        }
        const twinGeo = boxMetrics(twin.BoundingBox);
        const yDelta = Math.abs(twinGeo.CenterY - anchorGeo.CenterY);
        const rowTolerance = Math.max(twinGeo.Height, anchorGeo.Height, MIN_ROW_BAND_PX);
        if (yDelta > rowTolerance) {
            continue;
        }
        const distance = horizontalGap(twin.BoundingBox, anchorBox) + ROW_VERTICAL_DISTANCE_WEIGHT * yDelta;
        scored.push({ Element: twin, Distance: distance });
    }

    if (scored.length === 0) {
        return undefined;
    }
    scored.sort((a, b) => a.Distance - b.Distance);
    if (scored.length === 1) {
        return { Element: scored[0].Element, Anchor: anchor, Distance: scored[0].Distance };
    }
    const best = scored[0];
    const runnerUp = scored[1];
    const hasMargin = best.Distance === 0
        ? runnerUp.Distance > 0
        : runnerUp.Distance >= best.Distance * TWIN_DISAMBIGUATION_MARGIN_RATIO;
    return hasMargin ? { Element: best.Element, Anchor: anchor, Distance: best.Distance } : undefined;
}

/** Boost weight applied to newly-appeared elements so modal/menu transitions stay visible. */
const NEW_ELEMENT_RELEVANCE_BOOST = 25; // Ensures newly-opened dialogs/menus outrank background nav links

/** Boost weight per exact token hit between element label/scope and task context. */
const EXACT_TOKEN_WEIGHT = 10; // Primary lexical relevance signal

/** Boost weight per canonical synonym stem match between element and task context. */
const SYNONYM_STEM_WEIGHT = 7; // Secondary semantic match (e.g. "Delete" <-> "Remove")

/** Slight boost for interactive input fields when the task mentions typing/searching/filtering. */
const INPUT_ROLE_TASK_BOOST = 3; // Helps search/filter boxes survive truncation on dense grids

const INPUT_ACTION_PATTERN = /\b(type|enter|fill|search|filter|input|write|query)\b/i;
const INPUT_ROLES = new Set<string>(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/**
 * Score an {@link InteractiveElement}'s relevance to a natural-language task or
 * target description using lexical + canonical-synonym overlap.
 */
export function ScoreElementTaskRelevance(
    el: InteractiveElement,
    taskContext: string,
    isNew: boolean = false
): number {
    let score = isNew ? NEW_ELEMENT_RELEVANCE_BOOST : 0;
    const taskTokens = new Set(TokenizeControlText(taskContext).filter(t => t.length >= MIN_MEANINGFUL_TOKEN_LENGTH && !ANCHOR_STOP_WORDS.has(t)));
    const taskStems = new Set(CanonicalizeControlName(taskContext).filter(t => t.length >= MIN_MEANINGFUL_TOKEN_LENGTH && !ANCHOR_STOP_WORDS.has(t)));

    if (taskTokens.size === 0 && taskStems.size === 0) {
        return score;
    }

    const combinedText = `${el.Name ?? ''} ${el.Scope ?? ''} ${el.Value ?? ''} ${el.Role ?? ''}`;
    const elTokens = new Set(TokenizeControlText(combinedText));
    const elStems = new Set(CanonicalizeControlName(combinedText));

    for (const token of taskTokens) {
        if (elTokens.has(token)) {
            score += EXACT_TOKEN_WEIGHT;
        }
    }
    for (const stem of taskStems) {
        if (elStems.has(stem) && !taskTokens.has(stem)) {
            score += SYNONYM_STEM_WEIGHT;
        } else if (elStems.has(stem) && !elTokens.has(stem)) {
            score += SYNONYM_STEM_WEIGHT;
        }
    }
    if (INPUT_ACTION_PATTERN.test(taskContext) && INPUT_ROLES.has((el.Role ?? '').toLowerCase())) {
        score += INPUT_ROLE_TASK_BOOST;
    }
    return score;
}
