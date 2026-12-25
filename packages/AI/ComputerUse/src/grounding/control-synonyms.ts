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

/** Minimum vertical overlap ratio (fraction of shorter box height) required to treat two boxes as sharing a table row. */
const MIN_ROW_VERTICAL_OVERLAP_RATIO = 0.25; // Rejects adjacent non-overlapping rows while tolerating minor vertical misalignment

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
 * High-precision app-agnostic UI control synonym groups for automatic replay healing.
 * Index 0 of each group is the canonical stem. Groups with divergent side effects
 * (e.g. Discard vs Delete, Close vs Finish, OK vs Send, Search vs Filter,
 * Save vs Apply, Edit vs Rename, Next vs Proceed, Sign Off vs Sign Out,
 * Copy vs Duplicate, Refresh vs Sync) are intentionally excluded.
 */
const CONTROL_SYNONYM_GROUPS: readonly (readonly string[])[] = [
    ['delete', 'remove', 'trash', 'erase'],
    ['settings', 'preferences', 'options', 'configuration', 'config'],
    ['signin', 'sign in', 'log in', 'login'],
    ['signout', 'sign out', 'log out', 'logout', 'log off'],
    ['cancel', 'dismiss', 'abort'],
    ['edit', 'modify'],
    ['create', 'add', 'new', 'insert'],
    ['refresh', 'reload'],
    ['search', 'find', 'lookup'],
    ['export', 'download'],
    ['import', 'upload'],
    ['next', 'continue', 'forward'],
    ['back', 'previous', 'prev'],
    ['duplicate', 'clone'],
    ['view', 'inspect'],
];

/** Broader synonym groups used ONLY for soft task-relevance ranking (never automatic healing). */
const RANKING_EXTRA_SYNONYM_GROUPS: readonly (readonly string[])[] = [
    ['refresh', 'reload', 'sync'],
    ['view', 'open', 'inspect', 'details'],
];

/** Destructive verb tokens that a non-destructive recorded control label may never be mapped into. */
const DESTRUCTIVE_CONTROL_TOKENS: ReadonlySet<string> = new Set([
    'delete', 'remove', 'trash', 'erase', 'revoke', 'drop', 'purge', 'wipe', 'destroy', 'nuke', 'terminate',
]);

/** Return true when a control label contains a destructive verb token (delete, remove, trash, erase). */
export function HasDestructiveControlToken(name: string | undefined): boolean {
    if (!name?.trim()) {
        return false;
    }
    return TokenizeControlText(name).some(token => DESTRUCTIVE_CONTROL_TOKENS.has(token));
}

/** Structural UI nouns that are normally stop-words EXCEPT when paired with a qualifier (e.g. "Row 2", "Section B", "Section 3A", "Section II", "Section XL", "Section AB", "first row", "eleventh row"). */
const STRUCTURAL_ANCHOR_NOUNS = new Set<string>([
    'row', 'item', 'record', 'line', 'entry', 'table', 'grid', 'list',
    'panel', 'modal', 'dialog', 'page', 'section',
]);

/** Ordinal and positional adjectives that pair with a following structural noun (e.g. "first row", "eleventh row", "last item"). */
const ORDINAL_AND_POSITIONAL_WORDS = new Set<string>([
    'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
    'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth',
    'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'sixtieth', 'seventieth', 'eightieth', 'ninetieth', 'hundredth', 'thousandth',
    'last', 'top', 'bottom', 'previous', 'prev', 'next', 'current',
]);

/** Instruction action/determiner cues that can precede a leading target verb in multi-word target names. */
const INSTRUCTION_ACTION_CUES = new Set<string>([
    'click', 'press', 'tap', 'select', 'choose', 'the', 'a', 'to',
]);

/** Strong action cues immediately preceding a target-control mention ("click Delete", "to delete", "press Edit"). */
const STRONG_TARGET_ACTION_CUES = new Set<string>([
    'click', 'press', 'tap', 'to',
]);

/** Second-tier action cues ("In the Delete Records row, select Delete") used ONLY when no strong action/role cue matched (so "Select the Delete Records row and click Delete" still strips "click Delete"). */
const WEAK_TARGET_ACTION_CUES = new Set<string>([
    'select', 'choose',
]);

/** Bridging determiners/prepositions allowed between a strong action cue and the target ("click on Edit", "click the Delete", "click on the New"). */
const TARGET_CUE_BRIDGES = new Set<string>([
    'on', 'the', 'a', 'an',
]);

/** Role-noun suffixes immediately following a target-control mention ("Delete button", "Edit link", "Save icon"). */
const TARGET_ROLE_SUFFIX_CUES = new Set<string>([
    'button', 'link', 'icon', 'menu', 'tab', 'option', 'checkbox', 'switch', 'control',
]);

/** Unresolved template/variable placeholder matcher (`%member%`, `%1%`, `{{member}}`). */
const UNRESOLVED_PLACEHOLDER_RE = /%[A-Za-z0-9_.-]+%|\{\{[^{}]+\}\}/;

/** Common UI instruction stop-words excluded when extracting row-anchor keywords. */
const ANCHOR_STOP_WORDS = new Set<string>([
    'the', 'for', 'row', 'item', 'record', 'line', 'entry', 'click', 'press', 'tap',
    'select', 'choose', 'button', 'link', 'icon', 'menu', 'field', 'input', 'textbox',
    'in', 'on', 'of', 'to', 'at', 'by', 'from', 'with', 'and', 'or', 'next', 'under',
    'inside', 'table', 'grid', 'list', 'panel', 'modal', 'dialog', 'page', 'section',
]);

/** Minimal glue stop-words excluded from task-relevance ranking (never strips UI labels like "next", "back", "open", "menu"). */
const TASK_RANKING_STOP_WORDS = new Set<string>([
    'the', 'for', 'an', 'in', 'on', 'of', 'to', 'at', 'by', 'from', 'with', 'and', 'or',
    'is', 'are', 'be', 'click', 'press', 'tap', 'select', 'choose', 'button', 'link', 'icon',
]);

/** Fast lookup table from normalized phrase/token -> canonical synonym stem (automatic healing). */
const SYNONYM_LOOKUP = buildSynonymLookup(CONTROL_SYNONYM_GROUPS);

/** Broader lookup table used exclusively for task-relevance ranking. */
const RANKING_SYNONYM_LOOKUP = buildSynonymLookup([...CONTROL_SYNONYM_GROUPS, ...RANKING_EXTRA_SYNONYM_GROUPS]);

/** Multi-word synonym phrases sorted longest-first for phrase canonicalization. */
const MULTI_WORD_SYNONYMS = buildMultiWordSynonyms(CONTROL_SYNONYM_GROUPS);

/** Semantic operator and Unicode symbol matcher preserved during synonym equivalence checks so "Zoom +" != "Zoom -", "C++" != "C#", and "Add ⬆" != "Insert ⬇". */
const CONTROL_TOKEN_WITH_OPERATORS_RE = /[\p{L}\p{N}]+|\p{S}+|[-#*/%&!?]+/gu;

function buildSynonymLookup(groups: readonly (readonly string[])[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const group of groups) {
        const canonical = group[0];
        for (const phrase of group) {
            map.set(phrase, canonical);
        }
    }
    return map;
}

function buildMultiWordSynonyms(groups: readonly (readonly string[])[]): Array<{ Phrase: string; Canonical: string }> {
    const entries: Array<{ Phrase: string; Canonical: string }> = [];
    for (const group of groups) {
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

/** Split text into lowercase alphanumeric tokens while preserving semantic operator symbols (+, -, #, arrows, etc.). */
function tokenizePreservingOperators(text: string): string[] {
    return text.toLowerCase().match(CONTROL_TOKEN_WITH_OPERATORS_RE) ?? [];
}

/**
 * Canonicalize a control label by collapsing multi-word UI synonyms (e.g. "sign in" -> "signin")
 * and replacing single-word UI verbs/nouns with their canonical synonym stem, preserving
 * semantic operator tokens (`+`, `-`, `#`, arrows) so opposite controls never collapse together.
 */
export function CanonicalizeControlName(
    name: string,
    lookup: ReadonlyMap<string, string> = SYNONYM_LOOKUP
): string[] {
    let normalized = name.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!normalized) {
        return [];
    }
    for (const entry of MULTI_WORD_SYNONYMS) {
        const pattern = new RegExp(`\\b${entry.Phrase.replace(/\s+/g, '\\s+')}\\b`, 'g');
        normalized = normalized.replace(pattern, () => entry.Canonical);
    }
    return tokenizePreservingOperators(normalized).map(token => lookup.get(token) ?? token);
}

/**
 * Return true when two control names are semantically equivalent under the UI
 * control synonym table (e.g. "Delete Member" <-> "Remove Member",
 * "Settings" <-> "Preferences", "Sign In" <-> "Log In") while requiring:
 *  - Semantic operators (`+`, `-`, `#`, arrows) preserved verbatim
 *  - At least one genuine recognized synonym substitution
 *  - Exact agreement in order and cardinality on all remaining tokens
 *  - Never mapping a non-destructive recorded label to a destructive candidate
 */
export function AreControlNamesSynonymous(recordedName: string, candidateName: string): boolean {
    const rawRecorded = recordedName.trim().toLowerCase();
    const rawCandidate = candidateName.trim().toLowerCase();
    if (!rawRecorded || !rawCandidate || rawRecorded === rawCandidate) {
        return false;
    }
    const leftRaw = tokenizePreservingOperators(rawRecorded);
    const rightRaw = tokenizePreservingOperators(rawCandidate);
    if (leftRaw.length === 0 || rightRaw.length === 0) {
        return false;
    }
    // If raw operator-preserving tokens are already identical, no synonym substitution occurred.
    if (leftRaw.length === rightRaw.length && leftRaw.every((t, i) => t === rightRaw[i])) {
        return false;
    }

    const recordedIsDestructive = leftRaw.some(t => DESTRUCTIVE_CONTROL_TOKENS.has(t));
    const candidateIsDestructive = rightRaw.some(t => DESTRUCTIVE_CONTROL_TOKENS.has(t));
    if (!recordedIsDestructive && candidateIsDestructive) {
        return false;
    }

    const left = CanonicalizeControlName(rawRecorded);
    const right = CanonicalizeControlName(rawCandidate);
    if (left.length === 0 || left.length !== right.length) {
        return false;
    }
    let substituted = false;
    for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
            return false;
        }
        // Check whether either side underwent a recognized synonym transformation at this slot.
        if (leftRaw[i] !== rightRaw[i] || leftRaw.length !== left.length || rightRaw.length !== right.length) {
            substituted = true;
        }
    }
    return substituted;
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

/** Strip English possessive "'s" (preceded by a letter and not closed by a quote) so "Women's Health" -> ["women", "health"] while preserving quoted identifiers like "Team 'S'". */
function stripPossessiveSuffix(text: string): string {
    return text.replace(/(?<=\p{L})['’]s\b(?!['’])/giu, '');
}

interface PositionedToken {
    Raw: string;
    Lower: string;
    Start: number;
    End: number;
    PrevChar: string;
    NextChar: string;
}

/** Tokenize alphanumeric words while retaining original casing and adjacent punctuation for identifier vs article disambiguation. */
function tokenizeWithPositions(text: string): PositionedToken[] {
    const tokens: PositionedToken[] = [];
    for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
        const raw = match[0];
        const start = match.index ?? 0;
        const end = start + raw.length;
        tokens.push({
            Raw: raw,
            Lower: raw.toLowerCase(),
            Start: start,
            End: end,
            PrevChar: start > 0 ? text[start - 1] : '',
            NextChar: end < text.length ? text[end] : '',
        });
    }
    return tokens;
}

/** True when a token is immediately joined to identifier punctuation (e.g. "A.", "A-123", "'S'"). */
function hasIdentifierPunctuation(token: PositionedToken): boolean {
    return (
        token.NextChar === '.' ||
        token.NextChar === '-' ||
        token.NextChar === '/' ||
        token.PrevChar === '-' ||
        token.PrevChar === '/' ||
        token.PrevChar === "'" ||
        token.PrevChar === '’' ||
        token.PrevChar === '"'
    );
}

/** True when a token is a numeric, single-letter, short uppercase code ("AB", "XL", "II", "IV"), alphanumeric-code ("3A", "A1", "2B"), ordinal ("1st", "2nd"), or Roman-numeral qualifier after a structural noun. */
function isStructuralQualifier(token: PositionedToken): boolean {
    return (
        /^\p{N}+$/u.test(token.Lower) ||
        /^\p{L}$/u.test(token.Lower) ||
        /^[A-Z]{1,3}$/.test(token.Raw) ||
        /^(?=.*\p{N})(?=.*\p{L})[\p{L}\p{N}]+$/u.test(token.Lower) ||
        /^\d+(?:st|nd|rd|th)$/.test(token.Lower) ||
        (token.Lower.length > 0 && /^(?:m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))$/.test(token.Lower))
    );
}

/** True when a token is an ordinal or positional word before a structural noun (e.g. "first row", "eleventh row", "2nd row"). */
function isOrdinalOrPositionalWord(token: PositionedToken): boolean {
    return ORDINAL_AND_POSITIONAL_WORDS.has(token.Lower) || /^\d+(?:st|nd|rd|th)$/.test(token.Lower);
}

/**
 * Strip spans matching `phrase` preferring cue-positioned control mentions
 * (preceded by a strong action cue like `click`/`press`/`tap`/`to` OR immediately followed
 * by a role cue like `button`/`link`/`icon`):
 *  - "For Delete Records, click Delete" strips ONLY "Delete" after "click" -> keeps "Delete Records".
 *  - "For New York, click New" strips ONLY "New" after "click" -> keeps "New York".
 *  - "In the Edit Users row, click Edit" strips ONLY "Edit" after "click" -> keeps "Edit Users".
 *  - "Click the Delete button to delete Alice Chen" strips BOTH cue-positioned mentions -> "Alice Chen".
 * Falls back to stripping only the first match if no occurrence is cue-positioned.
 */
function removeTargetPhraseSpans(
    tokens: readonly PositionedToken[],
    phrase: readonly string[],
    matcher: (tok: PositionedToken, word: string) => boolean
): { Tokens: PositionedToken[]; RemovedAny: boolean } {
    if (phrase.length === 0 || phrase.length > tokens.length) {
        return { Tokens: [...tokens], RemovedAny: false };
    }
    const matches: Array<{ Start: number; End: number; StrongCue: boolean; WeakCue: boolean; SpatialProtected: boolean }> = [];
    let i = 0;
    while (i <= tokens.length - phrase.length) {
        let matched = true;
        for (let offset = 0; offset < phrase.length; offset++) {
            if (!matcher(tokens[i + offset], phrase[offset])) {
                matched = false;
                break;
            }
        }
        if (matched) {
            const end = i + phrase.length;
            // Look back past bridging articles/prepositions ("click on Edit", "click the Delete",
            // "click on the New"), while protecting spatial "next to" ("Click Delete next to Delete Account").
            let lookback = i - 1;
            while (lookback >= 0 && TARGET_CUE_BRIDGES.has(tokens[lookback].Lower)) {
                lookback--;
            }
            const cueTok = lookback >= 0 ? tokens[lookback].Lower : '';
            const isNextToSpatial = cueTok === 'to' && lookback > 0 && tokens[lookback - 1].Lower === 'next';
            const prevIsStrongCue = Boolean(cueTok) && STRONG_TARGET_ACTION_CUES.has(cueTok) && !isNextToSpatial;
            const prevIsWeakCue = Boolean(cueTok) && WEAK_TARGET_ACTION_CUES.has(cueTok);
            const nextIsRoleCue = end < tokens.length && TARGET_ROLE_SUFFIX_CUES.has(tokens[end].Lower);
            matches.push({
                Start: i,
                End: end,
                StrongCue: prevIsStrongCue || nextIsRoleCue,
                WeakCue: prevIsWeakCue && !isNextToSpatial,
                SpatialProtected: isNextToSpatial && !nextIsRoleCue,
            });
            i = end;
        } else {
            i++;
        }
    }
    if (matches.length === 0) {
        return { Tokens: [...tokens], RemovedAny: false };
    }
    const strongMatches = matches.filter(m => m.StrongCue);
    const weakMatches = matches.filter(m => m.WeakCue);
    const unprotectedMatches = matches.filter(m => !m.SpatialProtected);
    const toRemove = strongMatches.length > 0
        ? strongMatches
        : weakMatches.length > 0
            ? [weakMatches[weakMatches.length - 1]]
            : unprotectedMatches.length > 0
                ? [unprotectedMatches[0]]
                : [];
    if (toRemove.length === 0) {
        return { Tokens: [...tokens], RemovedAny: false };
    }
    const result: PositionedToken[] = [];
    let removeIdx = 0;
    for (let idx = 0; idx < tokens.length; idx++) {
        while (removeIdx < toRemove.length && idx >= toRemove[removeIdx].End) {
            removeIdx++;
        }
        if (removeIdx < toRemove.length && idx >= toRemove[removeIdx].Start && idx < toRemove[removeIdx].End) {
            continue;
        }
        result.push(tokens[idx]);
    }
    return { Tokens: result, RemovedAny: true };
}

/**
 * Strip `targetName` from an instruction token stream using exact-first matching so:
 *  - Exact target phrases anywhere in the instruction are always stripped BEFORE synonym matches
 *    (preventing "For Trash, click Delete" from consuming "Trash" before exact "Delete").
 *  - Only the first exact occurrence + cue-preceded repeats ("to delete Alice Chen") are stripped,
 *    preserving row names that contain the verb ("Click New for New York", "Click Edit for Edit Users").
 *  - Words inside a multi-word target name like "Add a note" never leak out globally to strip
 *    unrelated row tokens (e.g. "Team A").
 */
function stripTargetNamePhrase(tokens: readonly PositionedToken[], targetName: string): PositionedToken[] {
    const rawTarget = TokenizeControlText(stripPossessiveSuffix(targetName));
    if (rawTarget.length === 0 || tokens.length === 0) {
        return [...tokens];
    }

    const exactMatch = (tok: PositionedToken, word: string): boolean => tok.Lower === word;
    const synonymMatch = (tok: PositionedToken, word: string): boolean => {
        if (tok.Lower === word) {
            return true;
        }
        const tokCanon = SYNONYM_LOOKUP.get(tok.Lower);
        const wordCanon = SYNONYM_LOOKUP.get(word);
        return Boolean(tokCanon && wordCanon && tokCanon === wordCanon);
    };

    // Pass 1: Strip exact contiguous occurrence(s) of the full targetName phrase first.
    const exactPass = removeTargetPhraseSpans(tokens, rawTarget, exactMatch);
    if (exactPass.RemovedAny) {
        return exactPass.Tokens;
    }

    // Pass 2a: Exact multi-word synonym group phrases (e.g. "Sign In" <-> "Log In").
    const joinedRaw = rawTarget.join(' ');
    const groupCanonical = SYNONYM_LOOKUP.get(joinedRaw);
    if (groupCanonical) {
        for (const group of CONTROL_SYNONYM_GROUPS) {
            if (group[0] === groupCanonical) {
                for (const phrase of group) {
                    const phraseTokens = TokenizeControlText(phrase);
                    const synGroupPass = removeTargetPhraseSpans(tokens, phraseTokens, exactMatch);
                    if (synGroupPass.RemovedAny) {
                        return synGroupPass.Tokens;
                    }
                }
                break;
            }
        }
    }

    // Pass 2b: Synonym match of the full targetName phrase (e.g. "Click Delete" for live button "Remove").
    const synonymPass = removeTargetPhraseSpans(tokens, rawTarget, synonymMatch);
    if (synonymPass.RemovedAny) {
        return synonymPass.Tokens;
    }

    // Pass 2c: Non-stop core tokens of multi-word targetName (e.g. "Edit Record" -> ["edit"]).
    if (rawTarget.length > 1) {
        const coreTokens = rawTarget.filter(t => t !== 'a' && !ANCHOR_STOP_WORDS.has(t));
        if (coreTokens.length > 0 && coreTokens.length < rawTarget.length) {
            const coreExact = removeTargetPhraseSpans(tokens, coreTokens, exactMatch);
            if (coreExact.RemovedAny) {
                return coreExact.Tokens;
            }
            const coreSyn = removeTargetPhraseSpans(tokens, coreTokens, synonymMatch);
            if (coreSyn.RemovedAny) {
                return coreSyn.Tokens;
            }
        }

        // Pass 2d: Leading action verb of a multi-word targetName ("Save changes" -> "Save", "Remove User" -> "Remove")
        // using the exact same cue-positioned span remover (respecting "next to" exclusion and strong action cues).
        const leadWord = rawTarget[0];
        if (leadWord.length >= MIN_MEANINGFUL_TOKEN_LENGTH) {
            const leadPass = removeTargetPhraseSpans(tokens, [leadWord], synonymMatch);
            if (leadPass.RemovedAny) {
                return leadPass.Tokens;
            }
        }
    }

    return [...tokens];
}

/**
 * Filter a positioned token stream for row-anchor matching: drops UI/glue stop-words
 * while preserving:
 *  - Structural noun + qualifier pairs ("Row 2", "Section B", "Section 3A", "Section II", "first row", "second row")
 *  - Numeric qualifiers ("Order 7") and token multiplicity ("John Q Q Smith")
 *  - Distinguishing single-letter initials/identifiers ("John Q Smith", "Team A", "A. Smith", "A-123", "Team 'S'")
 * Drops English indefinite article "a" ONLY when it is unpunctuated, precedes another token,
 * does not follow a kept identifier, and is either lowercase or a sentence-initial "A" before an excluded word.
 */
function filterRowAnchorTokens(tokens: readonly PositionedToken[], excluded: ReadonlySet<string>): string[] {
    const isExcluded = (tok: PositionedToken): boolean => {
        const canonical = SYNONYM_LOOKUP.get(tok.Lower) ?? tok.Lower;
        return excluded.has(tok.Lower) || excluded.has(canonical);
    };

    const kept: string[] = [];
    let prevKept = false;
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const prevTok = i > 0 ? tokens[i - 1] : undefined;
        const nextTok = i + 1 < tokens.length ? tokens[i + 1] : undefined;

        // Keep ordinal/positional words paired with a following structural noun ("first row", "second row", "last item").
        if (isOrdinalOrPositionalWord(tok) && nextTok && STRUCTURAL_ANCHOR_NOUNS.has(nextTok.Lower)) {
            kept.push(tok.Lower);
            prevKept = true;
            continue;
        }

        // Keep structural nouns paired with an immediately following qualifier ("Row 2",
        // "Section B", "Section IN", "Section OR", "Section 3A", "Section II") AND consume the
        // qualifier immediately so stop-word codes like "IN" or "OR" are never discarded.
        if (STRUCTURAL_ANCHOR_NOUNS.has(tok.Lower) && nextTok && isStructuralQualifier(nextTok)) {
            kept.push(tok.Lower, nextTok.Lower);
            prevKept = true;
            i++;
            continue;
        }

        // Keep structural nouns paired with a preceding ordinal/positional word ("first row", "eleventh row").
        if (STRUCTURAL_ANCHOR_NOUNS.has(tok.Lower) && prevTok && isOrdinalOrPositionalWord(prevTok)) {
            kept.push(tok.Lower);
            prevKept = true;
            continue;
        }

        if (isExcluded(tok)) {
            prevKept = false;
            continue;
        }

        if (
            tok.Lower === 'a' &&
            !prevKept &&
            nextTok !== undefined &&
            !hasIdentifierPunctuation(tok) &&
            (tok.Raw === 'a' || (tok.Start === 0 && isExcluded(nextTok)))
        ) {
            prevKept = false;
            continue;
        }

        kept.push(tok.Lower);
        prevKept = true;
    }
    return kept;
}

/**
 * Extract discriminating anchor tokens from an instruction / explicit anchor
 * text by stripping unresolved placeholders and the target's name as a whole phrase
 * and excluding generic action stop-words, while preserving token multiplicity,
 * structural noun + qualifier pairs ("Row 2", "first row", "Section 3A", "Section II"),
 * numeric qualifiers ("Order 7"), and distinguishing single-letter initials/identifiers
 * ("John Q Smith", "Team A", "A. Smith", "A-123", "Team 'S'").
 */
export function ExtractAnchorTokens(anchorContext: string, targetName?: string, targetRole?: string): string[] {
    // If the instruction still contains an unresolved placeholder (%member%, %1%, {{var}}),
    // never fabricate partial or spliced anchor tokens around it (e.g. "John %middle% Smith" -> "John Smith").
    if (UNRESOLVED_PLACEHOLDER_RE.test(anchorContext)) {
        return [];
    }
    const excluded = new Set<string>(ANCHOR_STOP_WORDS);
    if (targetRole) {
        for (const token of TokenizeControlText(targetRole)) {
            excluded.add(token);
        }
    }
    let tokens = tokenizeWithPositions(stripPossessiveSuffix(anchorContext));
    if (targetName) {
        tokens = stripTargetNamePhrase(tokens, targetName);
    }
    return filterRowAnchorTokens(tokens, excluded);
}

/** Match quality between a single element field and `anchorTokens`: `'exact'` when every filtered token matches 1-for-1, `'contiguous'` when `anchorTokens` is a proper contiguous subsequence, `'none'` otherwise. */
function matchFieldAnchorQuality(fieldText: string | undefined, anchorTokens: readonly string[]): 'exact' | 'contiguous' | 'none' {
    if (!fieldText?.trim() || anchorTokens.length === 0) {
        return 'none';
    }
    const fieldTokens = filterRowAnchorTokens(tokenizeWithPositions(stripPossessiveSuffix(fieldText)), ANCHOR_STOP_WORDS);
    if (fieldTokens.length < anchorTokens.length) {
        return 'none';
    }
    const maxStart = fieldTokens.length - anchorTokens.length;
    for (let start = 0; start <= maxStart; start++) {
        let matched = true;
        for (let offset = 0; offset < anchorTokens.length; offset++) {
            if (fieldTokens[start + offset] !== anchorTokens[offset]) {
                matched = false;
                break;
            }
        }
        if (matched) {
            return fieldTokens.length === anchorTokens.length ? 'exact' : 'contiguous';
        }
    }
    return 'none';
}

/** Return the best row-anchor match quality (`'exact'`, `'contiguous'`, or `'none'`) found among other elements on the page (excluding `excludeSelector`). */
export function GetBestPageRowAnchorQuality(
    allElements: readonly InteractiveElement[],
    anchorContext: string,
    excludeSelector?: string,
    targetName?: string,
    targetRole?: string
): 'exact' | 'contiguous' | 'none' {
    if (!anchorContext.trim()) {
        return 'none';
    }
    const anchorTokens = ExtractAnchorTokens(anchorContext, targetName, targetRole);
    if (anchorTokens.length === 0) {
        return 'none';
    }
    let best: 'exact' | 'contiguous' | 'none' = 'none';
    for (const el of allElements) {
        if (el.Selector === excludeSelector || !el.BoundingBox) {
            continue;
        }
        const quality = elementAnchorMatchQuality(el, anchorTokens);
        if (quality === 'exact') {
            return 'exact';
        }
        if (quality === 'contiguous') {
            best = 'contiguous';
        }
    }
    return best;
}

/** True when another element on the page (distinct from `excludeSelector`) coherently matches the discriminating row-anchor tokens extracted from `anchorContext`. */
export function PageHasMatchingRowAnchor(
    allElements: readonly InteractiveElement[],
    anchorContext: string,
    excludeSelector?: string,
    targetName?: string,
    targetRole?: string
): boolean {
    return GetBestPageRowAnchorQuality(allElements, anchorContext, excludeSelector, targetName, targetRole) !== 'none';
}

/** Best match quality across an element's Name and Value fields (never mixing Name + Scope). */
function elementAnchorMatchQuality(el: InteractiveElement, anchorTokens: readonly string[]): 'exact' | 'contiguous' | 'none' {
    const nameQ = matchFieldAnchorQuality(el.Name, anchorTokens);
    if (nameQ === 'exact') {
        return 'exact';
    }
    const valueQ = matchFieldAnchorQuality(el.Value, anchorTokens);
    if (valueQ === 'exact') {
        return 'exact';
    }
    return nameQ === 'contiguous' || valueQ === 'contiguous' ? 'contiguous' : 'none';
}

/**
 * Return the best row-anchor match quality (`'exact'`, `'contiguous'`, or `'none'`) between
 * `targetEl`'s same-row siblings in `allElements` and the discriminating tokens from `anchorContext`.
 */
export function GetRowAnchorMatchQuality(
    targetEl: InteractiveElement,
    allElements: readonly InteractiveElement[],
    anchorContext: string,
    targetName?: string,
    targetRole?: string
): 'exact' | 'contiguous' | 'none' {
    if (!targetEl.BoundingBox || !anchorContext.trim()) {
        return 'none';
    }
    const anchorTokens = ExtractAnchorTokens(anchorContext, targetName, targetRole);
    if (anchorTokens.length === 0) {
        return 'none';
    }
    let best: 'exact' | 'contiguous' | 'none' = 'none';
    for (const candidate of allElements) {
        if (candidate.Selector === targetEl.Selector || !candidate.BoundingBox) {
            continue;
        }
        if (!scopesAreCompatible(targetEl.Scope, candidate.Scope)) {
            continue;
        }
        if (boxesShareRowBand(targetEl.BoundingBox, candidate.BoundingBox)) {
            const quality = elementAnchorMatchQuality(candidate, anchorTokens);
            if (quality === 'exact') {
                return 'exact';
            }
            if (quality === 'contiguous') {
                best = 'contiguous';
            }
        }
    }
    return best;
}

/**
 * True when `targetEl` already shares a horizontal row band with an element in `allElements`
 * that coherently matches the discriminating row-anchor tokens extracted from `anchorContext`.
 */
export function ElementHasRowAnchorMatch(
    targetEl: InteractiveElement,
    allElements: readonly InteractiveElement[],
    anchorContext: string,
    targetName?: string,
    targetRole?: string
): boolean {
    return GetRowAnchorMatchQuality(targetEl, allElements, anchorContext, targetName, targetRole) !== 'none';
}

/** True when an element coherently matches ALL `anchorTokens` contiguously within its Name OR Value (never mixing Name + Scope). */
function elementMatchesRowAnchor(el: InteractiveElement, anchorTokens: readonly string[]): boolean {
    return elementAnchorMatchQuality(el, anchorTokens) !== 'none';
}

/** True when two boxes share actual vertical row-band overlap (rejecting adjacent non-overlapping rows). */
function boxesShareRowBand(a: BoundingBox, b: BoundingBox): boolean {
    const overlap = Math.min(a.YMax, b.YMax) - Math.max(a.YMin, b.YMin);
    if (overlap > 0) {
        const minHeight = Math.min(Math.max(0, a.YMax - a.YMin), Math.max(0, b.YMax - b.YMin));
        return minHeight === 0 ? true : overlap >= minHeight * MIN_ROW_VERTICAL_OVERLAP_RATIO;
    }
    // Zero-height degenerate boxes sitting on the exact same Y line
    const aHeight = Math.max(0, a.YMax - a.YMin);
    const bHeight = Math.max(0, b.YMax - b.YMin);
    return aHeight === 0 && bHeight === 0 && a.YMin === b.YMin;
}

/** True when an anchor and a twin live in compatible scopes (when both carry explicit Scope labels). */
function scopesAreCompatible(twinScope: string | undefined, anchorScope: string | undefined): boolean {
    const left = twinScope?.trim().toLowerCase();
    const right = anchorScope?.trim().toLowerCase();
    if (!left || !right) {
        return true;
    }
    return left === right;
}

/** Result returned by {@link SettleTwinByRowProximity}. */
export interface TwinDisambiguationResult {
    /** The winning twin element. */
    Element: InteractiveElement;
    /** The sibling anchor element whose row geometry disambiguated the twin. */
    Anchor: InteractiveElement;
    /** Combined weighted distance score (lower is closer). */
    Distance: number;
    /** Whether the anchor matched all tokens 1-for-1 (`'exact'`) or as a proper contiguous subsequence (`'contiguous'`). */
    MatchQuality: 'exact' | 'contiguous';
}

/**
 * Find the single anchor element among `allElements` (excluding the identical
 * twin candidates themselves) that coherently matches ALL discriminating
 * `anchorTokens` in order within a single identifying field (`Name` or `Value`).
 * Prevents split-field false matches (e.g. `Name: "Alice Wong"` + `Scope: "group:Chen"`)
 * and cross-region leakage.
 */
function findUniqueRowAnchor(
    twins: readonly InteractiveElement[],
    allElements: readonly InteractiveElement[],
    anchorTokens: readonly string[]
): { Anchor: InteractiveElement; MatchQuality: 'exact' | 'contiguous' } | undefined {
    const twinSelectors = new Set(twins.map(t => t.Selector));
    const exactFullAnchors: InteractiveElement[] = [];
    const contiguousAnchors: InteractiveElement[] = [];

    for (const candidate of allElements) {
        if (twinSelectors.has(candidate.Selector) || !candidate.BoundingBox) {
            continue;
        }
        const quality = elementAnchorMatchQuality(candidate, anchorTokens);
        if (quality === 'exact') {
            exactFullAnchors.push(candidate);
        } else if (quality === 'contiguous') {
            contiguousAnchors.push(candidate);
        }
    }

    // Prefer exact full-field matches ("John Q Smith", "Order 7") over superstring matches
    // ("John Q Smith Jr.", "Order 7-1") so an exact row always beats a suffix-extended sibling.
    if (exactFullAnchors.length > 0) {
        return exactFullAnchors.length === 1 ? { Anchor: exactFullAnchors[0], MatchQuality: 'exact' } : undefined;
    }
    return contiguousAnchors.length === 1 ? { Anchor: contiguousAnchors[0], MatchQuality: 'contiguous' } : undefined;
}

/**
 * Disambiguate identical twin controls (e.g. 15 "Edit" or "Delete" buttons in
 * a data table) using geometric row proximity (strict vertical row-band overlap
 * + horizontal distance) to a unique sibling anchor element identified by `anchorContext`.
 *
 * Returns `undefined` whenever no unique row anchor exists or no twin shares
 * the anchor's horizontal row band with a clear geometric margin (fail-closed).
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
    const anchorMatch = findUniqueRowAnchor(twins, allElements, anchorTokens);
    const anchor = anchorMatch?.Anchor;
    if (!anchor?.BoundingBox || !anchorMatch) {
        return undefined;
    }
    const anchorBox = anchor.BoundingBox;
    const anchorGeo = boxMetrics(anchorBox);
    const scored: Array<{ Element: InteractiveElement; Distance: number }> = [];

    for (const twin of twins) {
        if (!twin.BoundingBox) {
            continue;
        }
        if (!scopesAreCompatible(twin.Scope, anchor.Scope)) {
            continue;
        }
        if (!boxesShareRowBand(twin.BoundingBox, anchorBox)) {
            continue;
        }
        const twinGeo = boxMetrics(twin.BoundingBox);
        const yDelta = Math.abs(twinGeo.CenterY - anchorGeo.CenterY);
        const distance = horizontalGap(twin.BoundingBox, anchorBox) + ROW_VERTICAL_DISTANCE_WEIGHT * yDelta;
        scored.push({ Element: twin, Distance: distance });
    }

    if (scored.length === 0) {
        return undefined;
    }
    scored.sort((a, b) => a.Distance - b.Distance);
    if (scored.length === 1) {
        return { Element: scored[0].Element, Anchor: anchor, Distance: scored[0].Distance, MatchQuality: anchorMatch.MatchQuality };
    }
    const best = scored[0];
    const runnerUp = scored[1];
    const hasMargin = best.Distance === 0
        ? runnerUp.Distance > 0
        : runnerUp.Distance >= best.Distance * TWIN_DISAMBIGUATION_MARGIN_RATIO;
    return hasMargin ? { Element: best.Element, Anchor: anchor, Distance: best.Distance, MatchQuality: anchorMatch.MatchQuality } : undefined;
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
    const taskTokens = new Set(TokenizeControlText(taskContext).filter(t => t.length >= MIN_MEANINGFUL_TOKEN_LENGTH && !TASK_RANKING_STOP_WORDS.has(t)));
    const taskStems = new Set(CanonicalizeControlName(taskContext, RANKING_SYNONYM_LOOKUP).filter(t => t.length >= MIN_MEANINGFUL_TOKEN_LENGTH && !TASK_RANKING_STOP_WORDS.has(t)));

    if (taskTokens.size === 0 && taskStems.size === 0) {
        return score;
    }

    const combinedText = `${el.Name ?? ''} ${el.Scope ?? ''} ${el.Value ?? ''} ${el.Role ?? ''}`;
    const elTokens = new Set(TokenizeControlText(combinedText));
    const elStems = new Set(CanonicalizeControlName(combinedText, RANKING_SYNONYM_LOOKUP));

    // Exact match on element's own visible Name gets priority over incidental scope/value overlap
    const normalizedName = (el.Name ?? '').trim().toLowerCase();
    if (normalizedName && taskTokens.has(normalizedName)) {
        score += EXACT_TOKEN_WEIGHT;
    }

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
