/**
 * @fileoverview Pure L0 sanitizer for Mobile Unified Inbox snippets and email/message bodies.
 *
 * Outlook, Exchange, Substack, SharePoint, and newsletter plain-text exports embed raw
 * tracking-pixel image URLs (`[https://eotrx.substackcdn.com/o/.../p.gif?token=...]`),
 * inline CID tokens (`[cid:a99fb3aa-...]`), zero-width preheader padding characters, and
 * raw HTML fragments. This module strips those artifacts cleanly while preserving readable
 * prose, paragraph breaks, and short human-meaningful links.
 */

/** Maximum length for an inline angle-bracketed URL kept in a message body before treating it as noise. */
const MAX_READABLE_INLINE_URL_LENGTH = 60; // Keeps short human links while stripping long tracking/redirect URLs

/** Maximum length for a bare URL kept in a snippet before stripping it as tracking/redirect noise. */
const MAX_READABLE_SNIPPET_URL_LENGTH = 48; // Prevents raw query-string URLs from dominating 2-line list previews

/** Invisible zero-width and email preheader spacer characters commonly injected by marketing mailers. */
const INVISIBLE_SPACER_RE = /[\u034f\u200b\u200c\u200d\u2060\ufeff\u00ad]+/g;

/** Bracketed image/tracking URLs (including multiline-wrapped tokens inside `[https://...]`). */
const BRACKETED_URL_RE = /\[\s*https?:\/\/[^\]]+\]/gi;

/** Truncated leading bracketed URLs cut off by server snippet truncation (`[https://url6380...`). */
const TRUNCATED_BRACKETED_URL_RE = /\[\s*https?:\/\/\S+(?:\s+\S+){0,2}(?:\u2026|\.{3})?$/gi;

/** Inline CID image tokens (`[cid:abc-123@namprd...]`, including truncated snippets). */
const BRACKETED_CID_RE = /\[\s*cid:[^\]]*(?:\]|$)/gi;

/** Bare `cid:...` tokens outside brackets. */
const BARE_CID_RE = /\bcid:[a-z0-9._@+-]+/gi;

/** Angle-bracketed URLs (`<https://...>`). */
const ANGLE_URL_RE = /<\s*(https?:\/\/[^>]+)>/gi;

/** Bare HTTP(S) URLs in plain text. */
const BARE_URL_RE = /https?:\/\/[^\s<>)\]]+/gi;

/** Tracking-pixel / click-redirect / image-asset URL patterns. */
const TRACKING_OR_IMAGE_URL_RE =
    /(?:\/(?:o|open|wf\/open|track|pixel|beacon|click|redirect|unsubscribe)\b|[?&](?:token|upn|utm_[a-z]+|mc_cid|mc_eid|sig|signature|trk)=|\.(?:gif|png|jpe?g|webp|ico|svg)(?:[?#]|$)|substackcdn\.com|sendgrid\.net|mailchimp|list-manage\.com|safelinks\.protection\.outlook\.com)/i;

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    zwnj: '',
    zwj: '',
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

function isNoiseUrl(url: string, maxReadableLength: number): boolean {
    const compact = url.replace(/\s+/g, '');
    if (compact.length > maxReadableLength) {
        return true;
    }
    return TRACKING_OR_IMAGE_URL_RE.test(compact);
}

function looksLikeHtmlDocument(text: string): boolean {
    return /<\s*(?:!doctype\s+html|html|head|body|table|tr|td|div|p|br|span|a\s+href|img\s+src|style)\b[^>]*>/i.test(
        text,
    );
}

/**
 * Converts HTML email content into clean, readable plain text while stripping
 * `<head>`, `<style>`, `<script>`, `<img>`, and hidden preheader blocks.
 */
export function StripHtmlToCleanPlainText(html: string | null | undefined): string {
    if (!html) return '';
    const cleaned = html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<head[\s\S]*?<\/head>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(
            /<(?:div|span|p|td)[^>]*style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|max-height\s*:\s*0|opacity\s*:\s*0)[^"']*["'][^>]*>[\s\S]*?<\/(?:div|span|p|td)>/gi,
            ' ',
        )
        .replace(/<img\b[^>]*>/gi, ' ')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\s*hr\b[^>]*\/?>/gi, '\n')
        .replace(/<\s*li\b[^>]*>/gi, '\n• ')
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

function stripInlineTrackingTokens(text: string, maxUrlLength: number): string {
    return text
        .replace(INVISIBLE_SPACER_RE, '')
        .replace(/\u00a0/g, ' ')
        .replace(BRACKETED_URL_RE, ' ')
        .replace(TRUNCATED_BRACKETED_URL_RE, ' ')
        .replace(BRACKETED_CID_RE, ' ')
        .replace(BARE_CID_RE, ' ')
        .replace(ANGLE_URL_RE, (_match, rawUrl: string) => {
            const compact = rawUrl.replace(/\s+/g, '');
            return isNoiseUrl(compact, maxUrlLength) ? ' ' : compact;
        })
        .replace(BARE_URL_RE, (rawUrl) => (isNoiseUrl(rawUrl, maxUrlLength) ? ' ' : rawUrl));
}

/**
 * Cleans a raw inbox thread snippet for crisp 1–2 line list card previews:
 * removes `[https://...]` tracking pixels, `[cid:...]` image tokens, zero-width
 * preheader fillers, HTML tags/entities, and collapses whitespace into one clean line.
 */
export function SanitizeInboxSnippet(raw: string | null | undefined): string {
    if (!raw) return '';
    const base = looksLikeHtmlDocument(raw) ? StripHtmlToCleanPlainText(raw) : decodeHtmlEntities(raw);
    const cleaned = stripInlineTrackingTokens(base, MAX_READABLE_SNIPPET_URL_LENGTH)
        .replace(/\s*\(\s*\)\s*/g, ' ')
        .replace(/\s*\[\s*\]\s*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    return cleaned;
}

/**
 * Cleans an inbox message body (plain text and/or HTML fallback) for readable mobile
 * thread presentation: strips tracking pixels, inline CID tokens, invisible preheader
 * spacers, and raw HTML noise while preserving clean paragraph breaks and readable links.
 */
export function SanitizeInboxMessageBody(
    rawPlainText: string | null | undefined,
    rawHtml?: string | null,
): string {
    const plainCandidate = (rawPlainText ?? '').trim();
    const cleanFromPlain = plainCandidate
        ? formatCleanBody(plainCandidate)
        : '';
    if (cleanFromPlain.length > 0) {
        return cleanFromPlain;
    }

    const htmlCandidate = (rawHtml ?? '').trim();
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
    const stripped = stripInlineTrackingTokens(base, MAX_READABLE_INLINE_URL_LENGTH);

    return stripped
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) =>
            line
                .replace(/\s*\(\s*\)\s*/g, ' ')
                .replace(/\s*\[\s*\]\s*/g, ' ')
                .replace(/[ \t]{2,}/g, ' ')
                .trim(),
        )
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
