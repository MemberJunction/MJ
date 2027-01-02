/**
 * @fileoverview Pure L0 sanitizer for Mobile Unified Inbox snippets and email/message bodies.
 *
 * Separates 1-line list preview cleanup (`SanitizeInboxSnippet`) from full message body
 * rendering (`SanitizeInboxMessageBody`):
 * - Preserves legitimate URLs (verification links, meeting invites, docs links, >60-char URLs),
 *   Unicode ZWJ sequences (e.g. `👨‍👩‍👧‍👦`), code tokens (`foo()`, `[]`), and visible HTML
 *   (`opacity:0.9`).
 * - Strips ONLY positively identified tracking pixels / open-tracking beacons (`p.gif?token=...`,
 *   `/wf/open?...`, `substackcdn.com/o/...`, `list-manage.com/track/open`, 1x1 hidden tags),
 *   inline `cid:` image placeholders, and invisible email preheader spacer floods.
 * - Reflows ragged email line breaks (`Subscribe here / for more`, `READ IN / APP`) so full
 *   email threads read cleanly like a native iOS mail client.
 */

/** Invisible preheader padding characters injected by marketing mailers (explicitly excludes `\u200d` ZWJ so emojis stay intact). */
const INVISIBLE_SPACER_RE = /[\u034f\u200b\u200c\u2060\ufeff\u00ad]+/g;

/** Bracketed URLs (including multiline-wrapped tokens inside `[https://...]`). */
const BRACKETED_URL_RE = /\[\s*(https?:\/\/[^\]]+)\]/gi;

/** Truncated trailing bracketed URL cut off by server snippet truncation (`[https://url6380...`). */
const TRUNCATED_BRACKETED_URL_RE = /\[\s*(https?:\/\/\S+(?:\s+\S+){0,2})(?:\u2026|\.{3})?$/gi;

/** Inline CID image tokens (`[cid:abc-123@namprd...]`, including truncated snippets). */
const BRACKETED_CID_RE = /\[\s*cid:[^\]]*(?:\]|$)/gi;

/** Bare `cid:...` tokens outside brackets. */
const BARE_CID_RE = /\bcid:[a-z0-9._@+-]+/gi;

/** Angle-bracketed URLs (`<https://...>`). */
const ANGLE_URL_RE = /<\s*(https?:\/\/[^>]+)>/gi;

/** Bare HTTP(S) URLs in plain text. */
const BARE_URL_RE = /https?:\/\/[^\s<>)\]]+/gi;

/**
 * Positively identified email open-tracking pixel and beacon URL patterns.
 * Deliberately narrow so legitimate verification links (`/verify?token=...`),
 * meeting links, docs links, and ordinary `/open/123` URLs are NEVER matched.
 */
const TRACKING_PIXEL_OR_BEACON_URL_RE =
    /(?:^https?:\/\/[^/]*substackcdn\.com\/o\/|\/wf\/open(?:\?|$)|list-manage\.com\/track\/open(?:\.php)?(?:[?#]|$)|mailchimp\.com\/[^?\s]*\/open(?:[/?#]|$)|(?:^|\/)(?:p|pixel|open|track|tracking|beacon|spacer|blank|1x1|t|o)\.gif(?:[?#]|$)|^https?:\/\/(?:open|track|pixel|beacon)\.[^/]+\/(?:o|open|pixel|track|beacon|p\.gif)(?:[/?#]|$)|\.(?:gif|png)\?[^#\s]*(?:pixel|beacon|open_id|track_id)=)/i;

/** CSS declarations that genuinely hide preheader/tracking blocks (never matches `opacity:0.9` or `max-height:0.5em`). */
const HIDDEN_STYLE_DECL =
    '(?:display\\s*:\\s*none|visibility\\s*:\\s*hidden|mso-hide\\s*:\\s*all|max-height\\s*:\\s*0(?:\\.0+)?(?:px|em|rem|%)?|opacity\\s*:\\s*0(?:\\.0+)?)(?=\\s*(?:;|!important|["\']|$))';

const HIDDEN_BLOCK_TAG_RE = new RegExp(
    `<(div|span|p|td)\\b[^>]*style\\s*=\\s*(?:"[^"]*${HIDDEN_STYLE_DECL}[^"]*"|'[^']*${HIDDEN_STYLE_DECL}[^']*')[^>]*>[\\s\\S]*?<\\/\\1>`,
    'gi',
);

/** 1x1 hidden tracking tags (e.g., `<img width="1" height="1" ...>` or `<iframe width="1" height="1">`). */
const ONE_BY_ONE_TRACKING_TAG_RE =
    /<(iframe|object)\b[^>]*(?:width\s*=\s*["']?[01](?:px)?["']?[^>]*height\s*=\s*["']?[01](?:px)?["']?|height\s*=\s*["']?[01](?:px)?["']?[^>]*width\s*=\s*["']?[01](?:px)?["']?)[^>]*>(?:[\s\S]*?<\/\1>)?/gi;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    zwnj: '',
    zwj: '\u200d',
    shy: '',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    bull: '•',
    copy: '©',
    reg: '®',
    trade: '™',
};

function safeCodePoint(code: number): string {
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
    if (code >= 0xd800 && code <= 0xdfff) return '';
    return String.fromCodePoint(code);
}

function decodeHtmlEntities(input: string): string {
    return input.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            return safeCodePoint(Number.parseInt(entity.slice(2), 16));
        }
        if (entity.startsWith('#')) {
            return safeCodePoint(Number.parseInt(entity.slice(1), 10));
        }
        const mapped = NAMED_HTML_ENTITIES[entity.toLowerCase()];
        return mapped !== undefined ? mapped : full;
    });
}

function isTrackingPixelOrBeaconUrl(url: string): boolean {
    const compact = url.replace(/\s+/g, '');
    return TRACKING_PIXEL_OR_BEACON_URL_RE.test(compact);
}

function looksLikeHtmlDocument(text: string): boolean {
    return /<\s*(?:!doctype\s+html|html|head|body|table|tr|td|div|p|br|span|a\s+href|img\s+src|style)\b[^>]*>/i.test(
        text,
    );
}

function containsEmailExportTrackingArtifacts(text: string): boolean {
    return (
        /\[\s*cid:|\bcid:[a-z0-9._@+-]+/i.test(text) ||
        TRACKING_PIXEL_OR_BEACON_URL_RE.test(text.replace(/\s+/g, ''))
    );
}

/**
 * Converts HTML email content into clean, readable plain text while stripping
 * `<head>`, `<style>`, `<script>`, `<img>`, 1x1 hidden tracking tags, and truly
 * hidden preheader blocks (preserving visible elements such as `opacity:0.9` and ZWJ emojis).
 */
export function StripHtmlToCleanPlainText(html: string | null | undefined): string {
    if (!html) return '';
    const cleaned = html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<head[\s\S]*?<\/head>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(HIDDEN_BLOCK_TAG_RE, ' ')
        .replace(ONE_BY_ONE_TRACKING_TAG_RE, ' ')
        .replace(/<img\b[^>]*>/gi, ' ')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\s*hr\b[^>]*\/?>/gi, '\n')
        .replace(/<\s*li\b[^>]*>/gi, '\n• ')
        .replace(/<\/(td|th)>/gi, ' ')
        .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|header|footer)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');

    return decodeHtmlEntities(cleaned)
        .replace(INVISIBLE_SPACER_RE, '')
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function stripTrackingArtifactsOnly(text: string, allowTruncatedTrailingUrl: boolean): string {
    let out = text
        .replace(INVISIBLE_SPACER_RE, '')
        .replace(/\u00a0/g, ' ')
        .replace(BRACKETED_CID_RE, ' ')
        .replace(BARE_CID_RE, ' ')
        .replace(BRACKETED_URL_RE, (full, rawUrl: string) =>
            isTrackingPixelOrBeaconUrl(rawUrl) ? '' : full,
        );

    if (allowTruncatedTrailingUrl) {
        out = out.replace(TRUNCATED_BRACKETED_URL_RE, (full, rawUrl: string) =>
            isTrackingPixelOrBeaconUrl(rawUrl) ? '' : full,
        );
    }

    return out
        .replace(ANGLE_URL_RE, (full, rawUrl: string) =>
            isTrackingPixelOrBeaconUrl(rawUrl) ? '' : full,
        )
        .replace(BARE_URL_RE, (rawUrl) => (isTrackingPixelOrBeaconUrl(rawUrl) ? '' : rawUrl));
}

function isStructuredLine(line: string): boolean {
    return (
        /^(?:[-*•–—]|\d+[.)]|>)\s/.test(line) ||
        /^https?:\/\//i.test(line) ||
        /^(?:from|to|cc|bcc|date|subject|sent)\s*:/i.test(line)
    );
}

function isAllCapsFragment(line: string): boolean {
    const letters = line.replace(/[^A-Za-z]/g, '');
    return letters.length >= 2 && letters === letters.toUpperCase();
}

function shouldJoinWrappedLine(prev: string, next: string, separatedByBlankLine: boolean): boolean {
    if (!prev || !next) return false;
    if (isStructuredLine(prev) || isStructuredLine(next)) return false;
    if (/[.!?:;…]["')\]]*$/.test(prev)) return false;

    const nextStartsLower = /^[a-z]/.test(next);
    if (separatedByBlankLine) {
        // Rejoin sentence fragments split by a stripped inline image/tracking line (e.g. "Subscribe here\n\nfor more").
        return nextStartsLower && next.length <= 60;
    }

    // Rejoin fragmented ALL-CAPS newsletter buttons/headings ("READ IN" + "APP", "THE MORE... IS" + "WORTH").
    if (isAllCapsFragment(prev) && isAllCapsFragment(next) && prev.length <= 60 && next.length <= 32) {
        return true;
    }

    // Rejoin hard-wrapped email prose lines ("...for the insane speed\nof AI to come in 2027.").
    if (nextStartsLower) {
        return true;
    }
    return prev.length >= 45 && !/[)\]]$/.test(prev);
}

function reflowEmailParagraphs(text: string): string {
    const rawLines = text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/[ \t]{2,}/g, ' ').trim());

    const output: string[] = [];
    let pendingBlank = false;

    for (const line of rawLines) {
        if (!line) {
            if (output.length > 0) {
                pendingBlank = true;
            }
            continue;
        }

        if (output.length > 0) {
            const prev = output[output.length - 1];
            if (shouldJoinWrappedLine(prev, line, pendingBlank)) {
                output[output.length - 1] = `${prev} ${line}`;
                pendingBlank = false;
                continue;
            }
        }

        if (pendingBlank) {
            output.push('');
            pendingBlank = false;
        }
        output.push(line);
    }

    return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Cleans a raw inbox thread snippet for crisp 1–2 line list card previews:
 * strips positively identified tracking pixels (including truncated trailing beacons),
 * `[cid:...]` image tokens, zero-width preheader fillers, and HTML markup while preserving
 * legitimate URLs, ZWJ emojis, and code tokens (`foo()`, `[]`).
 */
export function SanitizeInboxSnippet(raw: string | null | undefined): string {
    if (!raw) return '';
    const base = looksLikeHtmlDocument(raw) ? StripHtmlToCleanPlainText(raw) : decodeHtmlEntities(raw);
    return stripTrackingArtifactsOnly(base, true).replace(/\s+/g, ' ').trim();
}

/**
 * Cleans an inbox message body (plain text and/or HTML fallback) for readable mobile
 * thread presentation:
 * - Preserves ALL legitimate URLs, ZWJ emojis (`👨‍👩‍👧‍👦`), `foo()`, `[]`, and visible HTML.
 * - Strips ONLY positively identified tracking pixels/open-tracking beacons, `cid:` inline
 *   image placeholders, invisible preheader spacers, and genuinely hidden HTML blocks.
 * - Reflows ragged newsletter line wraps and excessive blank spacing cleanly.
 */
export function SanitizeInboxMessageBody(
    rawPlainText: string | null | undefined,
    rawHtml?: string | null,
): string {
    const plainCandidate = (rawPlainText ?? '').trim();
    const htmlCandidate = (rawHtml ?? '').trim();

    // When an inbound multipart newsletter carries both full HTML and an auto-generated
    // plain-text export containing tracking/CID artifacts, render clean text from the HTML
    // body so wrapped redirect/image placeholders don't fracture paragraphs.
    if (
        htmlCandidate &&
        looksLikeHtmlDocument(htmlCandidate) &&
        plainCandidate &&
        containsEmailExportTrackingArtifacts(plainCandidate)
    ) {
        const cleanFromHtml = formatCleanBody(StripHtmlToCleanPlainText(htmlCandidate));
        if (cleanFromHtml.length > 0) {
            return cleanFromHtml;
        }
    }

    if (plainCandidate) {
        const cleanFromPlain = formatCleanBody(plainCandidate);
        if (cleanFromPlain.length > 0) {
            return cleanFromPlain;
        }
    }

    if (htmlCandidate) {
        const cleanFromHtml = formatCleanBody(StripHtmlToCleanPlainText(htmlCandidate));
        if (cleanFromHtml.length > 0) {
            return cleanFromHtml;
        }
    }

    return '';
}

function formatCleanBody(raw: string): string {
    const base = looksLikeHtmlDocument(raw) ? StripHtmlToCleanPlainText(raw) : decodeHtmlEntities(raw);
    const stripped = stripTrackingArtifactsOnly(base, false);
    return reflowEmailParagraphs(stripped);
}
