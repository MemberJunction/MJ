/**
 * Windowed context-word score booster (Presidio-inspired).
 *
 * Extracts lowercased word tokens and phrase windows around each candidate span plus
 * caller-supplied context hints (e.g., JSON property or database column names) to boost
 * positive matches and penalize false-positive contexts (`order`, `invoice`, `ticket`, `zip`, `commit`, `build`, `port`).
 */

/** Default lookbehind character window before a candidate span for context extraction. */
export const DEFAULT_CONTEXT_LOOKBEHIND_CHARS = 80; // Captures preceding labels/sentences without pulling unrelated paragraphs

/** Default lookahead character window after a candidate span for context extraction. */
export const DEFAULT_CONTEXT_LOOKAHEAD_CHARS = 40; // Captures trailing qualifiers (e.g., "(SSN)") tightly adjacent to the span

/** Default negative context words that penalize ambiguous numeric candidates. */
export const DEFAULT_NEGATIVE_CONTEXT_WORDS: readonly string[] = [
    'order',
    'invoice',
    'ticket',
    'zip',
    'zipcode',
    'postal',
    'commit',
    'build',
    'port',
    'version',
    'release',
    'issue',
    'pr',
    'sha',
];

/** Options controlling context-window extraction. */
export interface ContextBoosterOptions {
    LookbehindChars?: number;
    LookaheadChars?: number;
    CallerContextWords?: readonly string[];
}

/** Result of evaluating context words around a single candidate span. */
export interface ContextBoostResult {
    FinalScore: number;
    ContextBoost: number;
    MatchedPositiveWords: string[];
    MatchedNegativeWords: string[];
}

const WORD_TOKEN_REGEX = /[a-z0-9#]+/g;

/** Normalizes a phrase into space-collapsed lowercase text for boundary-safe matching. */
function normalizeWindowText(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim();
}

/** Extracts the lowercased window surrounding `[start, end)` plus caller-supplied context words. */
export function ExtractContextWindow(
    normalizedText: string,
    start: number,
    end: number,
    options?: ContextBoosterOptions
): { NormalizedWindow: string; Tokens: Set<string> } {
    const lookbehind = options?.LookbehindChars ?? DEFAULT_CONTEXT_LOOKBEHIND_CHARS;
    const lookahead = options?.LookaheadChars ?? DEFAULT_CONTEXT_LOOKAHEAD_CHARS;

    const before = normalizedText.slice(Math.max(0, start - lookbehind), start);
    const after = normalizedText.slice(end, Math.min(normalizedText.length, end + lookahead));
    const callerPart = options?.CallerContextWords?.length ? ` ${options.CallerContextWords.join(' ')}` : '';
    const combined = `${before} ${after}${callerPart}`;
    const normalizedWindow = normalizeWindowText(combined);

    const tokens = new Set<string>();
    WORD_TOKEN_REGEX.lastIndex = 0;
    let match = WORD_TOKEN_REGEX.exec(normalizedWindow);
    while (match !== null) {
        tokens.add(match[0]);
        match = WORD_TOKEN_REGEX.exec(normalizedWindow);
    }
    return { NormalizedWindow: normalizedWindow, Tokens: tokens };
}

/** Returns true if a single word or multi-word phrase appears on token boundaries inside the context window. */
function matchesContextEntry(entry: string, normalizedWindow: string, tokens: ReadonlySet<string>): boolean {
    const normalizedEntry = normalizeWindowText(entry);
    if (normalizedEntry.length === 0) {
        return false;
    }
    if (!normalizedEntry.includes(' ')) {
        return tokens.has(normalizedEntry);
    }
    return ` ${normalizedWindow} `.includes(` ${normalizedEntry} `);
}

/**
 * Evaluates positive and negative context words around a candidate span and computes the adjusted score in `[0, 1]`.
 */
export function ApplyContextBoost(
    normalizedText: string,
    start: number,
    end: number,
    baseScore: number,
    positiveWords: readonly string[],
    negativeWords: readonly string[],
    boostDelta: number,
    negativePenalty: number,
    options?: ContextBoosterOptions
): ContextBoostResult {
    const { NormalizedWindow, Tokens } = ExtractContextWindow(normalizedText, start, end, options);

    const matchedPositive: string[] = [];
    for (const word of positiveWords) {
        if (matchesContextEntry(word, NormalizedWindow, Tokens)) {
            matchedPositive.push(word);
        }
    }

    const matchedNegative: string[] = [];
    for (const word of negativeWords) {
        if (matchesContextEntry(word, NormalizedWindow, Tokens)) {
            matchedNegative.push(word);
        }
    }

    let delta = 0;
    if (matchedPositive.length > 0) {
        delta = boostDelta;
    } else if (matchedNegative.length > 0) {
        delta = -negativePenalty;
    }

    const clamped = Math.max(0, Math.min(1, Number((baseScore + delta).toFixed(4))));
    return {
        FinalScore: clamped,
        ContextBoost: Number((clamped - baseScore).toFixed(4)),
        MatchedPositiveWords: matchedPositive,
        MatchedNegativeWords: matchedNegative,
    };
}
