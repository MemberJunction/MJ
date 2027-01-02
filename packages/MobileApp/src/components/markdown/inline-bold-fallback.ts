/**
 * @fileoverview Hermes-safe inline bold (`**...**`) fallback parser for plain markdown text runs.
 *
 * CommonMark 0.31.2+ (and `marked` v16/v17) treats Unicode Symbol (`\p{S}`) characters — which
 * include emoji such as `🚀` and `🧀` — as punctuation in emphasis delimiter rules. As a result,
 * otherwise valid LLM-generated spans like `**Turbo Cheese-Powered Order Rollercoaster 🚀🧀**s`,
 * `**Title 🚀🧀 **`, or `** 🚀 Title**` fail `marked`'s right- or left-flanking delimiter check
 * and leak literal `**` markers into plain `text` tokens.
 *
 * This pure, zero-DOM, Hermes-safe helper runs ONLY on decoded plain `text` tokens (never on
 * `codespan`, `code`, `escape`, or `math` tokens) and splits balanced inline `**...**` spans into
 * bold and plain segments while leaving unmatched `**` untouched.
 */

/** One inline text segment emitted by {@link ParseInlineBoldFallback}. */
export interface InlineBoldSegment {
    readonly Bold: boolean;
    readonly Text: string;
}

/**
 * Matches a balanced single-line `**...**` span whose inner body contains at least one
 * non-whitespace character and no stray asterisks or newlines.
 */
const INLINE_BOLD_PATTERN = /\*\*([^*\r\n]+?)\*\*/g;

/** Detects emoji (surrogate pairs) or Unicode symbol blocks without relying on `Intl.Segmenter`. */
const EMOJI_OR_SYMBOL_PATTERN = /[\uD800-\uDFFF\u2600-\u27BF]/;

/**
 * Splits residual balanced `**...**` spans out of a plain text run so emoji-adjacent or
 * whitespace-padded bold spans render cleanly without literal `**` delimiters.
 *
 * Only converts spans where either both `**` delimiters directly touch non-whitespace
 * (`**Title 🚀**`) OR the span contains an emoji/symbol (`** Title 🚀 **`), preventing
 * false positives on exponent/math expressions like `2 ** 3 ** 4`.
 *
 * @param text Decoded plain text from a markdown `text` token.
 * @returns Ordered segments preserving exact character order.
 */
export function ParseInlineBoldFallback(text: string): InlineBoldSegment[] {
    if (!text || !text.includes('**')) {
        return text ? [{ Bold: false, Text: text }] : [];
    }

    const segments: InlineBoldSegment[] = [];
    INLINE_BOLD_PATTERN.lastIndex = 0;
    let cursor = 0;
    let match: RegExpExecArray | null = INLINE_BOLD_PATTERN.exec(text);

    while (match !== null) {
        const inner = match[1];
        const trimmedInner = inner.trim();

        // Ignore empty/whitespace-only `** **` markers and plain math/exponent text like `2 ** 3 ** 4`
        // where delimiters are space-separated without an emoji/symbol boundary issue.
        const touchesBothDelimiters = !/^\s/.test(inner) && !/\s$/.test(inner);
        const hasEmojiOrSymbol = EMOJI_OR_SYMBOL_PATTERN.test(trimmedInner);
        if (trimmedInner.length === 0 || (!touchesBothDelimiters && !hasEmojiOrSymbol)) {
            match = INLINE_BOLD_PATTERN.exec(text);
            continue;
        }

        if (match.index > cursor) {
            segments.push({ Bold: false, Text: text.slice(cursor, match.index) });
        }

        // Preserve any leading/trailing whitespace outside the bold span when an LLM wrote
        // `** Title 🚀 **` so surrounding words never glue together.
        const leadingSpace = inner.match(/^\s+/)?.[0] ?? '';
        const trailingSpace = inner.match(/\s+$/)?.[0] ?? '';
        if (leadingSpace) {
            segments.push({ Bold: false, Text: leadingSpace });
        }
        segments.push({ Bold: true, Text: trimmedInner });
        if (trailingSpace) {
            segments.push({ Bold: false, Text: trailingSpace });
        }

        cursor = match.index + match[0].length;
        match = INLINE_BOLD_PATTERN.exec(text);
    }

    if (cursor === 0) {
        return [{ Bold: false, Text: text }];
    }

    if (cursor < text.length) {
        segments.push({ Bold: false, Text: text.slice(cursor) });
    }

    return segments;
}
