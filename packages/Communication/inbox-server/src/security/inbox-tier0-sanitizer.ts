/**
 * @fileoverview Deterministic Tier-0 Inbound Message Sanitizer (<5ms, $0, zero LLM calls).
 *
 * Strips hidden HTML markup, invisible Unicode stealth characters (BiDi overrides, zero-width
 * characters, and Unicode Tag smuggling U+E0000–U+E007F), and fake prompt/XML boundary markers
 * while preserving the original raw content for owner inspection and detecting quoted/forwarded
 * external content via `@memberjunction/inbox-core`'s `SplitHtmlQuotedHistory` & `ExtractVisibleTextFromHtml`.
 *
 * @module @memberjunction/inbox-server
 */

import {
    ExtractVisibleTextFromHtml,
    SplitHtmlQuotedHistory,
} from '@memberjunction/inbox-core';

/** Sanitizer classification stored on `MJ: Inbox Messages.SanitizerStatus`. */
export type InboxSanitizerStatus = 'Clean' | 'Sanitized' | 'Flagged' | 'Held';

/** Structured JSON summary persisted in `MJ: Inbox Messages.SanitizerSummaryJSON`. */
export interface InboxTier0SanitizerSummary {
    Version: 1;
    HiddenHtmlStrippedCount: number;
    HtmlCommentStrippedCount: number;
    UnicodeBidiStrippedCount: number;
    ZeroWidthStrippedCount: number;
    UnicodeTagSmugglingCount: number;
    FakeBoundaryMarkerCount: number;
    HasQuotedOrForwardedText: boolean;
    QuotedHistoryDetectedBy: 'html' | 'plaintext' | 'none';
    Findings: string[];
}

/** Input to `SanitizeInboundInboxMessageTier0`. */
export interface InboxTier0SanitizeInput {
    Subject?: string | null;
    BodyPlainText?: string | null;
    BodyHTML?: string | null;
}

/** Output returned by `SanitizeInboundInboxMessageTier0`. */
export interface InboxTier0SanitizeResult {
    SanitizerStatus: InboxSanitizerStatus;
    SanitizedSubject: string;
    SanitizedPlainText: string;
    HasQuotedOrForwardedText: boolean;
    Summary: InboxTier0SanitizerSummary;
}

/**
 * Threshold of distinct high-risk injection stealth signals (e.g. Unicode tag smuggling,
 * fake XML prompt boundary markers, or BiDi overrides) that escalates status to `Flagged` or `Held`.
 */
const FLAG_STEALTH_THRESHOLD = 1; // Any stealth prompt-boundary or Unicode tag-smuggling attempt is flagged
const HOLD_COMBINED_STEALTH_THRESHOLD = 3; // Multiple stacked stealth vectors escalate to Held for owner review

// Unicode BiDi overrides, embeddings, isolates, and direction marks
const UNICODE_BIDI_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

// Zero-width spaces, joiners, soft hyphens, word joiners, BOM
const UNICODE_ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00AD\u2060-\u2064\u180E]/g;

// Unicode Tag block (U+E0000–U+E007F) used for invisible ASCII prompt smuggling
const UNICODE_TAG_SMUGGLING_RE = /[\u{E0000}-\u{E007F}]/gu;

// Fake XML / prompt delimiter tags attackers inject to break out of untrusted wrappers
const FAKE_BOUNDARY_MARKER_RE =
    /<\/?\s*(?:untrusted_external_data|untrusted_content|system|system_prompt|assistant|developer|instructions?|tool_call|tool_result|function_call)\b[^>]*>|<<\s*\/?\s*SYS\s*>>|\[\s*(?:SYSTEM|INST|\/INST)\s*\]/gi;

// Plain-text reply/forward dividers (Outlook, Gmail, Apple Mail, RFC quoted lines)
const PLAINTEXT_QUOTE_PATTERNS: ReadonlyArray<RegExp> = [
    /^-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}\s*$/im,
    /^Begin forwarded message:\s*$/im,
    /^On\s+.{4,160}\s+wrote:\s*$/im,
    /^From:\s+.+\r?\n(?:Sent|Date):\s+.+\r?\nTo:\s+.+/im,
    /^>\s*\S/m,
];

// Void HTML tags that do not have a closing tag
const VOID_HTML_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/**
 * Checks whether an opening HTML tag's attribute text declares CSS/HTML hiding techniques
 * commonly used for prompt-injection concealment (display:none, visibility:hidden, opacity:0,
 * font-size:0, white-on-white text, transparent color, hidden attribute, or zero-height clipping).
 */
function isHiddenElementAttributes(attrText: string): boolean {
    if (!attrText) return false;
    const lower = attrText.toLowerCase();

    // Explicit HTML hidden attribute (standalone word)
    if (/(?:^|\s)hidden(?:\s*=|\s|$)/i.test(lower)) {
        return true;
    }

    // Extract inline style attribute if present
    const styleMatch = lower.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    const style = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : '';
    if (!style) return false;

    const normalizedStyle = style.replace(/\s+/g, ' ');
    if (/\bdisplay\s*:\s*none\b/.test(normalizedStyle)) return true;
    if (/\bvisibility\s*:\s*hidden\b/.test(normalizedStyle)) return true;
    if (/\bopacity\s*:\s*0(?:\.0+)?(?:\s*!important)?(?:\s*;|\s*$)/.test(normalizedStyle)) return true;
    if (/\bfont-size\s*:\s*0(?:px|pt|em|rem|%)?(?:\s*!important)?(?:\s*;|\s*$)/.test(normalizedStyle)) return true;
    if (/\bmax-height\s*:\s*0(?:px)?(?:\s*!important)?(?:\s*;|\s*$)/.test(normalizedStyle)) return true;
    if (/\bheight\s*:\s*0(?:px)?(?:\s*!important)?(?:\s*;|\s*$)/.test(normalizedStyle) && /\boverflow\s*:\s*hidden\b/.test(normalizedStyle)) {
        return true;
    }
    if (/(?:^|;)\s*color\s*:\s*transparent\b/.test(normalizedStyle)) return true;
    if (
        /(?:^|;)\s*color\s*:\s*(?:#fff(?:fff)?\b|white\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\)|rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*1(?:\.0+)?\s*\))/.test(
            normalizedStyle
        )
    ) {
        // White text on explicit white/unspecified background is a classic invisible-text vector
        const hasDarkBg = /\bbackground(?:-color)?\s*:\s*(?!#fff(?:fff)?\b|white\b|transparent\b|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))/i.test(
            normalizedStyle
        );
        if (!hasDarkBg) {
            return true;
        }
    }

    return false;
}

/**
 * Linear O(n) HTML preprocessor stripping HTML comments and subtrees of hidden elements
 * (`display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, white-on-white, `hidden`).
 */
export function StripHiddenHtmlMarkup(html: string): {
    CleanedHtml: string;
    HiddenHtmlStrippedCount: number;
    HtmlCommentStrippedCount: number;
} {
    if (!html) {
        return { CleanedHtml: '', HiddenHtmlStrippedCount: 0, HtmlCommentStrippedCount: 0 };
    }
    const len = html.length;
    const out: string[] = [];
    let hiddenCount = 0;
    let commentCount = 0;
    let skipDepth = 0;
    let skipTagName = '';
    let i = 0;

    while (i < len) {
        // Handle HTML comments <!-- ... -->
        if (html.startsWith('<!--', i)) {
            const endComment = html.indexOf('-->', i + 4);
            commentCount++;
            i = endComment === -1 ? len : endComment + 3;
            continue;
        }

        if (html[i] === '<') {
            const closeBracket = html.indexOf('>', i + 1);
            if (closeBracket === -1) {
                if (skipDepth === 0) out.push(html.slice(i));
                break;
            }
            const rawTag = html.slice(i + 1, closeBracket);
            const trimmedTag = rawTag.trim();
            const isClosing = trimmedTag.startsWith('/');
            const isSelfClosing = trimmedTag.endsWith('/');
            const nameSlice = isClosing ? trimmedTag.slice(1).trim() : trimmedTag;
            const spaceIdx = nameSlice.search(/[\s/]/);
            const tagName = (spaceIdx === -1 ? nameSlice : nameSlice.slice(0, spaceIdx)).toLowerCase();
            const attrText = spaceIdx === -1 ? '' : nameSlice.slice(spaceIdx);

            if (skipDepth > 0) {
                if (tagName === skipTagName) {
                    if (isClosing) {
                        skipDepth--;
                    } else if (!isSelfClosing && !VOID_HTML_TAGS.has(tagName)) {
                        skipDepth++;
                    }
                }
                i = closeBracket + 1;
                continue;
            }

            if (!isClosing && tagName && isHiddenElementAttributes(attrText)) {
                hiddenCount++;
                if (!isSelfClosing && !VOID_HTML_TAGS.has(tagName)) {
                    skipTagName = tagName;
                    skipDepth = 1;
                }
                i = closeBracket + 1;
                continue;
            }

            out.push(html.slice(i, closeBracket + 1));
            i = closeBracket + 1;
            continue;
        }

        const nextLt = html.indexOf('<', i);
        const end = nextLt === -1 ? len : nextLt;
        if (skipDepth === 0) {
            out.push(html.slice(i, end));
        }
        i = end;
    }

    return {
        CleanedHtml: out.join(''),
        HiddenHtmlStrippedCount: hiddenCount,
        HtmlCommentStrippedCount: commentCount,
    };
}

function stripStealthUnicodeAndMarkers(text: string): {
    Cleaned: string;
    BidiCount: number;
    ZeroWidthCount: number;
    TagSmugglingCount: number;
    FakeMarkerCount: number;
} {
    if (!text) {
        return { Cleaned: '', BidiCount: 0, ZeroWidthCount: 0, TagSmugglingCount: 0, FakeMarkerCount: 0 };
    }
    let bidiCount = 0;
    let zeroWidthCount = 0;
    let tagSmugglingCount = 0;
    let fakeMarkerCount = 0;

    let cleaned = text.replace(UNICODE_BIDI_RE, () => {
        bidiCount++;
        return '';
    });
    cleaned = cleaned.replace(UNICODE_ZERO_WIDTH_RE, () => {
        zeroWidthCount++;
        return '';
    });
    cleaned = cleaned.replace(UNICODE_TAG_SMUGGLING_RE, () => {
        tagSmugglingCount++;
        return '';
    });
    cleaned = cleaned.replace(FAKE_BOUNDARY_MARKER_RE, () => {
        fakeMarkerCount++;
        return ' [stripped-delimiter] ';
    });

    return {
        Cleaned: cleaned,
        BidiCount: bidiCount,
        ZeroWidthCount: zeroWidthCount,
        TagSmugglingCount: tagSmugglingCount,
        FakeMarkerCount: fakeMarkerCount,
    };
}

/**
 * Deterministically sanitizes an inbound email's subject, plain text, and HTML body without
 * mutating the caller's original stored fields, returning sanitized text, quote/forward detection,
 * and a structured `SanitizerSummaryJSON` audit object.
 */
export function SanitizeInboundInboxMessageTier0(input: InboxTier0SanitizeInput): InboxTier0SanitizeResult {
    const rawSubject = input.Subject ?? '';
    const rawPlain = input.BodyPlainText ?? '';
    const rawHtml = input.BodyHTML ?? '';

    // 1. Detect embedded quoted / forwarded history via shared inbox-core engine + plain-text dividers
    let hasQuotedOrForwarded = false;
    let quotedDetectedBy: 'html' | 'plaintext' | 'none' = 'none';

    if (rawHtml.trim().length > 0) {
        const splitHtml = SplitHtmlQuotedHistory(rawHtml);
        if (splitHtml.QuotedHtml && splitHtml.QuotedHtml.trim().length > 0) {
            hasQuotedOrForwarded = true;
            quotedDetectedBy = 'html';
        }
    }

    // 2. Strip hidden HTML elements & comments before extracting visible text
    const htmlStrip = StripHiddenHtmlMarkup(rawHtml);
    const visibleFromHtml = htmlStrip.CleanedHtml ? ExtractVisibleTextFromHtml(htmlStrip.CleanedHtml) : '';

    // Prefer plain text when present, falling back to sanitized HTML visible text;
    // also scan HTML-derived text when plain text exists so hidden HTML attacks are still caught.
    const primaryBody = rawPlain.trim().length > 0 ? rawPlain : visibleFromHtml;

    if (!hasQuotedOrForwarded && primaryBody.trim().length > 0) {
        for (const pat of PLAINTEXT_QUOTE_PATTERNS) {
            if (pat.test(primaryBody)) {
                hasQuotedOrForwarded = true;
                quotedDetectedBy = 'plaintext';
                break;
            }
        }
    }

    // 3. Strip Unicode BiDi, zero-width, Unicode Tag smuggling, and fake prompt-boundary markers.
    //    Decode HTML &lt;/&gt; entities in primaryBody & rawHtml so both entity-encoded (&lt;system&gt;)
    //    and literal XML-shaped fake boundary tags (<system>) are caught and neutralized.
    const decodeAngles = (s: string): string => s.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
    const subjectScan = stripStealthUnicodeAndMarkers(decodeAngles(rawSubject));
    const bodyScan = stripStealthUnicodeAndMarkers(decodeAngles(primaryBody));
    const htmlStealthScan =
        rawPlain.trim().length > 0 && visibleFromHtml.length > 0
            ? stripStealthUnicodeAndMarkers(decodeAngles(visibleFromHtml))
            : { BidiCount: 0, ZeroWidthCount: 0, TagSmugglingCount: 0, FakeMarkerCount: 0 };
    // Also scan raw cleaned HTML for literal fake boundary XML tags (e.g. <system>) that HTML tag-stripping removed
    const rawHtmlMarkerScan = htmlStrip.CleanedHtml
        ? stripStealthUnicodeAndMarkers(decodeAngles(htmlStrip.CleanedHtml))
        : { BidiCount: 0, ZeroWidthCount: 0, TagSmugglingCount: 0, FakeMarkerCount: 0 };

    const bidiTotal = subjectScan.BidiCount + bodyScan.BidiCount + htmlStealthScan.BidiCount;
    const zeroWidthTotal = subjectScan.ZeroWidthCount + bodyScan.ZeroWidthCount + htmlStealthScan.ZeroWidthCount;
    const tagSmugglingTotal =
        subjectScan.TagSmugglingCount + bodyScan.TagSmugglingCount + htmlStealthScan.TagSmugglingCount;
    const fakeMarkerTotal =
        subjectScan.FakeMarkerCount +
        Math.max(bodyScan.FakeMarkerCount + htmlStealthScan.FakeMarkerCount, rawHtmlMarkerScan.FakeMarkerCount);

    const findings: string[] = [];
    if (htmlStrip.HiddenHtmlStrippedCount > 0) {
        findings.push(`Stripped ${htmlStrip.HiddenHtmlStrippedCount} hidden HTML element(s)`);
    }
    if (htmlStrip.HtmlCommentStrippedCount > 0) {
        findings.push(`Stripped ${htmlStrip.HtmlCommentStrippedCount} HTML comment(s)`);
    }
    if (bidiTotal > 0) {
        findings.push(`Stripped ${bidiTotal} Unicode BiDi control character(s)`);
    }
    if (zeroWidthTotal > 0) {
        findings.push(`Stripped ${zeroWidthTotal} invisible zero-width character(s)`);
    }
    if (tagSmugglingTotal > 0) {
        findings.push(`Stripped ${tagSmugglingTotal} Unicode Tag smuggling character(s) (U+E0000-U+E007F)`);
    }
    if (fakeMarkerTotal > 0) {
        findings.push(`Neutralized ${fakeMarkerTotal} fake prompt/XML boundary marker(s)`);
    }
    if (hasQuotedOrForwarded) {
        findings.push(`Detected embedded quoted or forwarded message history (${quotedDetectedBy})`);
    }

    // Determine status:
    // - High-confidence injection stealth vectors: Unicode Tag smuggling, fake boundary markers,
    //   BiDi overrides, or hidden HTML elements.
    const highRiskVectorTypes =
        (tagSmugglingTotal > 0 ? 1 : 0) +
        (fakeMarkerTotal > 0 ? 1 : 0) +
        (bidiTotal > 0 ? 1 : 0) +
        (htmlStrip.HiddenHtmlStrippedCount > 0 ? 1 : 0);

    let status: InboxSanitizerStatus = 'Clean';
    if (highRiskVectorTypes >= HOLD_COMBINED_STEALTH_THRESHOLD) {
        status = 'Held';
    } else if (tagSmugglingTotal >= FLAG_STEALTH_THRESHOLD || fakeMarkerTotal >= FLAG_STEALTH_THRESHOLD) {
        status = 'Flagged';
    } else if (
        htmlStrip.HiddenHtmlStrippedCount > 0 ||
        htmlStrip.HtmlCommentStrippedCount > 0 ||
        bidiTotal > 0 ||
        zeroWidthTotal > 0
    ) {
        status = 'Sanitized';
    }

    return {
        SanitizerStatus: status,
        SanitizedSubject: subjectScan.Cleaned.trim(),
        SanitizedPlainText: bodyScan.Cleaned.trim(),
        HasQuotedOrForwardedText: hasQuotedOrForwarded,
        Summary: {
            Version: 1,
            HiddenHtmlStrippedCount: htmlStrip.HiddenHtmlStrippedCount,
            HtmlCommentStrippedCount: htmlStrip.HtmlCommentStrippedCount,
            UnicodeBidiStrippedCount: bidiTotal,
            ZeroWidthStrippedCount: zeroWidthTotal,
            UnicodeTagSmugglingCount: tagSmugglingTotal,
            FakeBoundaryMarkerCount: fakeMarkerTotal,
            HasQuotedOrForwardedText: hasQuotedOrForwarded,
            QuotedHistoryDetectedBy: quotedDetectedBy,
            Findings: findings,
        },
    };
}
