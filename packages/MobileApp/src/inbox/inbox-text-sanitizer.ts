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

/** Invisible preheader padding characters injected by marketing mailers (explicitly excludes `\u200d` ZWJ and `\u200c` ZWNJ so emojis and Persian/Indic scripts stay intact). */
const INVISIBLE_SPACER_RE = /[\u034f\u200b\u2060\ufeff\u00ad]+/g;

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

/** Extracts `style` attribute value from an HTML element's attribute string. */
const STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

/** Matches HTML open/close tags without crossing quoted attribute values. */
const HTML_TAG_TOKEN_RE = /<(\/?)([a-z][a-z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

/** HTML5 block-level opening tags that implicitly close an open `<p>` element. */
const P_CLOSING_BLOCK_TAGS = new Set([
    'address',
    'article',
    'aside',
    'blockquote',
    'dd',
    'details',
    'dialog',
    'div',
    'dl',
    'dt',
    'fieldset',
    'figcaption',
    'figure',
    'footer',
    'form',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
    'hgroup',
    'hr',
    'li',
    'main',
    'menu',
    'nav',
    'ol',
    'p',
    'pre',
    'search',
    'section',
    'table',
    'ul',
]);

/** HTML5 button-scope barriers that prevent an implicit `<p>` search from crossing outer containers. */
const P_SCOPE_BARRIER_TAGS = new Set([
    'applet',
    'button',
    'caption',
    'html',
    'marquee',
    'object',
    'table',
    'td',
    'template',
    'th',
]);

/** HTML void elements that never push onto the open-element stack. */
const VOID_HTML_TAGS = new Set([
    'area',
    'base',
    'br',
    'col',
    'embed',
    'hr',
    'img',
    'input',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr',
]);

/** Matches HTML anchor tags so non-tracking destination URLs can be preserved in plain text. */
const HTML_ANCHOR_RE = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi;

/** Extracts `href` from an anchor element's attribute string. */
const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

/** Matches `<img>` elements so image-only anchors can extract human-readable `alt` labels. */
const IMG_TAG_RE = /<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

/** Extracts `alt` from an `<img>` element's attribute string. */
const ALT_ATTR_RE = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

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
    zwnj: '\u200c',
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

function stripInvisibleSpacers(text: string): string {
    // Strip ZWNJ (\u200c) ONLY when used as email preheader spacer padding (repeated runs,
    // adjacent to other invisible spacers, adjacent to whitespace/NBSP, or at string edges).
    // Preserves legitimate single ZWNJ inside words (e.g. Persian "می‌خواهم").
    return text
        .replace(/\u200c{2,}/g, '')
        .replace(
            /(?:^|[\s\u00a0\u034f\u200b\u2060\ufeff\u00ad])\u200c+|\u200c+(?=$|[\s\u00a0\u034f\u200b\u2060\ufeff\u00ad])/g,
            (match) => match.replace(/\u200c/g, ''),
        )
        .replace(INVISIBLE_SPACER_RE, '');
}

function parseCssDeclarations(
    styleAttr: string,
): Map<string, { readonly Value: string; readonly Important: boolean }> {
    const resolved = new Map<string, { readonly Value: string; readonly Important: boolean }>();
    for (const rawDecl of styleAttr.split(';')) {
        const colonIdx = rawDecl.indexOf(':');
        if (colonIdx <= 0) continue;
        const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase();
        let rawVal = rawDecl.slice(colonIdx + 1).trim();
        if (!prop || !rawVal) continue;
        const important = /\s*!important\s*$/i.test(rawVal);
        if (important) {
            rawVal = rawVal.replace(/\s*!important\s*$/i, '').trim();
        }
        const value = rawVal.toLowerCase();
        const existing = resolved.get(prop);
        // Standard inline CSS cascade: later declaration wins unless earlier was !important and later is not.
        if (!existing || important || !existing.Important) {
            resolved.set(prop, { Value: value, Important: important });
        }
    }
    return resolved;
}

function isInlineStyleHidden(styleAttr: string): boolean {
    const decls = parseCssDeclarations(styleAttr);
    if (decls.get('display')?.Value === 'none') return true;
    if (decls.get('visibility')?.Value === 'hidden') return true;
    if (decls.get('mso-hide')?.Value === 'all') return true;
    const maxHeight = decls.get('max-height')?.Value;
    if (maxHeight !== undefined && /^0(?:\.0+)?(?:px|em|rem|%|pt|cm|mm|in|vh|vw)?$/.test(maxHeight)) {
        return true;
    }
    const opacity = decls.get('opacity')?.Value;
    if (opacity !== undefined && /^0(?:\.0+)?$/.test(opacity)) return true;
    return false;
}

interface HtmlStackFrame {
    readonly Tag: string;
    readonly Hidden: boolean;
    readonly Emitted: boolean;
}

function popMatchingTag(
    stack: HtmlStackFrame[],
    tagName: string,
    hiddenDepth: number,
): { readonly NextDepth: number; readonly MatchedEmitted: boolean } {
    let matchIndex = -1;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].Tag === tagName) {
            matchIndex = i;
            break;
        }
    }
    if (matchIndex < 0) {
        return { NextDepth: hiddenDepth, MatchedEmitted: hiddenDepth === 0 };
    }
    let nextDepth = hiddenDepth;
    let matchedEmitted = false;
    while (stack.length > matchIndex) {
        const frame = stack.pop();
        if (!frame) break;
        if (frame.Hidden) {
            nextDepth -= 1;
        }
        if (stack.length === matchIndex) {
            matchedEmitted = frame.Emitted;
        }
    }
    return { NextDepth: nextDepth, MatchedEmitted: matchedEmitted };
}

function closeOpenParagraphIfNeeded(
    stack: HtmlStackFrame[],
    output: string[],
    tagName: string,
    hiddenDepth: number,
): number {
    if (!P_CLOSING_BLOCK_TAGS.has(tagName)) {
        return hiddenDepth;
    }
    let pIndex = -1;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].Tag === 'p') {
            pIndex = i;
            break;
        }
        if (P_SCOPE_BARRIER_TAGS.has(stack[i].Tag)) {
            break;
        }
    }
    if (pIndex < 0) {
        return hiddenDepth;
    }
    let nextDepth = hiddenDepth;
    while (stack.length > pIndex) {
        const frame = stack.pop();
        if (!frame) break;
        if (frame.Hidden) {
            nextDepth -= 1;
        }
        if (stack.length === pIndex && frame.Emitted) {
            output.push('</p>');
        }
    }
    return nextDepth;
}

function handleOpenHtmlTag(
    stack: HtmlStackFrame[],
    output: string[],
    rawTag: string,
    tagName: string,
    attrs: string,
    hiddenDepth: number,
): number {
    let nextDepth = closeOpenParagraphIfNeeded(stack, output, tagName, hiddenDepth);
    const styleMatch = STYLE_ATTR_RE.exec(attrs);
    const styleAttr = styleMatch ? (styleMatch[1] ?? styleMatch[2] ?? '') : '';
    const isHidden = styleAttr.length > 0 && isInlineStyleHidden(styleAttr);
    const isVoidOrSelfClosing = VOID_HTML_TAGS.has(tagName) || attrs.trimEnd().endsWith('/');

    if (nextDepth === 0) {
        output.push(isHidden ? ' ' : rawTag);
    }
    if (!isVoidOrSelfClosing) {
        const emitted = nextDepth === 0 && !isHidden;
        stack.push({ Tag: tagName, Hidden: isHidden, Emitted: emitted });
        if (isHidden) {
            nextDepth += 1;
        }
    }
    return nextDepth;
}

function stripHiddenHtmlBlocks(html: string): string {
    const stack: HtmlStackFrame[] = [];
    const output: string[] = [];
    let hiddenDepth = 0;
    let cursor = 0;

    const tagRe = new RegExp(HTML_TAG_TOKEN_RE.source, 'gi');
    let match = tagRe.exec(html);
    while (match) {
        const tagStart = match.index;
        const tagEnd = tagStart + match[0].length;
        if (hiddenDepth === 0 && tagStart > cursor) {
            output.push(html.slice(cursor, tagStart));
        }
        cursor = tagEnd;

        const isClosing = match[1] === '/';
        const tagName = match[2].toLowerCase();
        const attrs = match[3] ?? '';

        if (isClosing) {
            const popped = popMatchingTag(stack, tagName, hiddenDepth);
            hiddenDepth = popped.NextDepth;
            if (popped.MatchedEmitted) {
                output.push(match[0]);
            }
        } else {
            hiddenDepth = handleOpenHtmlTag(stack, output, match[0], tagName, attrs, hiddenDepth);
        }

        match = tagRe.exec(html);
    }

    if (hiddenDepth === 0 && cursor < html.length) {
        output.push(html.slice(cursor));
    }

    return output.join('');
}

function extractImgAltText(html: string): string {
    const alts: string[] = [];
    const imgRe = new RegExp(IMG_TAG_RE.source, 'gi');
    let match = imgRe.exec(html);
    while (match) {
        const altMatch = ALT_ATTR_RE.exec(match[1] ?? '');
        const rawAlt = altMatch ? (altMatch[1] ?? altMatch[2] ?? altMatch[3] ?? '') : '';
        const cleaned = decodeHtmlEntities(rawAlt).replace(/\s+/g, ' ').trim();
        if (cleaned) {
            alts.push(cleaned);
        }
        match = imgRe.exec(html);
    }
    return alts.join(' ').trim();
}

interface ParsedHtmlAnchor {
    readonly Href: string;
    readonly TextLabel: string;
    readonly ImgAltLabel: string;
    readonly HasImage: boolean;
    readonly IsActionable: boolean;
}

function parseHtmlAnchor(attrs: string, innerHtml: string): ParsedHtmlAnchor {
    const hrefMatch = HREF_ATTR_RE.exec(attrs);
    const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
    const href = decodeHtmlEntities(rawHref).trim();
    const textLabel = decodeHtmlEntities(innerHtml.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
    const hasImage = /<img\b/i.test(innerHtml);
    const imgAltLabel = !textLabel && hasImage ? extractImgAltText(innerHtml) : '';
    const isActionable = /^https?:\/\//i.test(href) && !isTrackingPixelOrBeaconUrl(href);
    return {
        Href: href,
        TextLabel: textLabel,
        ImgAltLabel: imgAltLabel,
        HasImage: hasImage,
        IsActionable: isActionable,
    };
}

function preserveHtmlAnchorDestinations(html: string): string {
    return html.replace(HTML_ANCHOR_RE, (_full, attrs: string, innerHtml: string) => {
        const anchor = parseHtmlAnchor(attrs, innerHtml);
        if (!anchor.IsActionable) {
            return innerHtml;
        }
        if (anchor.TextLabel) {
            return anchor.TextLabel.includes(anchor.Href)
                ? innerHtml
                : `${innerHtml} (${anchor.Href})`;
        }
        if (anchor.ImgAltLabel) {
            return anchor.ImgAltLabel.includes(anchor.Href)
                ? anchor.ImgAltLabel
                : `${anchor.ImgAltLabel} (${anchor.Href})`;
        }
        return anchor.HasImage ? anchor.Href : '';
    });
}

/** Linear-time HTML comment stripper (avoids regex backtracking and CodeQL js/bad-tag-filter). */
function stripHtmlComments(html: string): string {
    let out = '';
    let pos = 0;
    while (pos < html.length) {
        const start = html.indexOf('<!--', pos);
        if (start < 0) {
            out += html.slice(pos);
            break;
        }
        out += html.slice(pos, start) + ' ';
        const end = html.indexOf('-->', start + 4);
        if (end < 0) {
            break;
        }
        pos = end + 3;
    }
    return out;
}

/**
 * Linear-time stripper for raw-content HTML blocks (`head`, `style`, `script`),
 * handling whitespace inside closing tags like `</script >` without regexes.
 */
function stripNamedHtmlBlocks(html: string, tagNames: ReadonlyArray<string>): string {
    let current = html;
    for (const tag of tagNames) {
        const lower = current.toLowerCase();
        const openPrefix = `<${tag}`;
        const closePrefix = `</${tag}`;
        let out = '';
        let pos = 0;
        while (pos < current.length) {
            const start = lower.indexOf(openPrefix, pos);
            if (start < 0) {
                out += current.slice(pos);
                break;
            }
            const nextChar = lower[start + openPrefix.length];
            if (nextChar && !/[\s>/]/.test(nextChar)) {
                out += current.slice(pos, start + openPrefix.length);
                pos = start + openPrefix.length;
                continue;
            }
            out += current.slice(pos, start) + ' ';
            const openClose = current.indexOf('>', start + openPrefix.length);
            if (openClose < 0) {
                break;
            }
            let searchFrom = openClose + 1;
            let matchedEnd = -1;
            while (searchFrom < lower.length) {
                const closeIdx = lower.indexOf(closePrefix, searchFrom);
                if (closeIdx < 0) {
                    break;
                }
                const afterClose = lower[closeIdx + closePrefix.length];
                if (afterClose && !/[\s>]/.test(afterClose)) {
                    searchFrom = closeIdx + closePrefix.length;
                    continue;
                }
                const closeGt = current.indexOf('>', closeIdx + closePrefix.length);
                matchedEnd = closeGt >= 0 ? closeGt + 1 : current.length;
                break;
            }
            pos = matchedEnd >= 0 ? matchedEnd : current.length;
        }
        current = out;
    }
    return current;
}

function stripHtmlBoilerplateAndHidden(html: string): string {
    const withoutComments = stripHtmlComments(html);
    const withoutBoilerplate = stripNamedHtmlBlocks(withoutComments, ['head', 'style', 'script']);
    return stripHiddenHtmlBlocks(withoutBoilerplate).replace(ONE_BY_ONE_TRACKING_TAG_RE, ' ');
}

interface ActionableHtmlLink {
    readonly Label: string;
    readonly Url: string;
}

function extractActionableHtmlLinks(html: string): ActionableHtmlLink[] {
    const visibleHtml = stripHtmlBoilerplateAndHidden(html);
    const byUrl = new Map<string, string>();
    const anchorRe = new RegExp(HTML_ANCHOR_RE.source, 'gi');
    let match = anchorRe.exec(visibleHtml);
    while (match) {
        const anchor = parseHtmlAnchor(match[1] ?? '', match[2] ?? '');
        if (anchor.IsActionable && (anchor.TextLabel || anchor.ImgAltLabel || anchor.HasImage)) {
            const label = anchor.TextLabel || anchor.ImgAltLabel;
            const existing = byUrl.get(anchor.Href);
            if (existing === undefined || (!existing && label)) {
                byUrl.set(anchor.Href, label);
            }
        }
        match = anchorRe.exec(visibleHtml);
    }
    return Array.from(byUrl.entries(), ([url, label]) => ({ Label: label, Url: url }));
}

function normalizeComparableUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim().replace(/[.,;:!?'"\u2019\u201d]+$/g, '');
    try {
        return new URL(trimmed).href.replace(/\/$/, '');
    } catch {
        return trimmed.replace(/\/$/, '');
    }
}

function extractPlainTextComparableUrls(text: string): Set<string> {
    const urls = new Set<string>();
    const urlRe = new RegExp(BARE_URL_RE.source, 'gi');
    let match = urlRe.exec(text);
    while (match) {
        urls.add(normalizeComparableUrl(match[0]));
        match = urlRe.exec(text);
    }
    return urls;
}

function isUrlPresentInText(text: string, comparableUrls: ReadonlySet<string>, url: string): boolean {
    if (comparableUrls.has(normalizeComparableUrl(url))) {
        return true;
    }
    let idx = text.indexOf(url);
    while (idx >= 0) {
        const after = text[idx + url.length];
        const afterNext = text[idx + url.length + 1];
        const isHardBoundary = !after || /[\s<>)\],'"!]/.test(after);
        const isSentencePunctuation = Boolean(after && /[.;:?]/.test(after) && (!afterNext || /[\s<>)\],'"]/.test(afterNext)));
        if (isHardBoundary || isSentencePunctuation) {
            return true;
        }
        idx = text.indexOf(url, idx + 1);
    }
    return false;
}

function appendMissingHtmlLinks(cleanFromPlain: string, htmlCandidate: string): string {
    if (!htmlCandidate) {
        return cleanFromPlain;
    }
    const existingUrls = extractPlainTextComparableUrls(cleanFromPlain);
    const missingLinks = extractActionableHtmlLinks(htmlCandidate).filter(
        (link) => !isUrlPresentInText(cleanFromPlain, existingUrls, link.Url),
    );
    if (missingLinks.length === 0) {
        return cleanFromPlain;
    }
    if (
        missingLinks.length === 1 &&
        missingLinks[0].Label &&
        missingLinks[0].Label.toLowerCase() === cleanFromPlain.toLowerCase()
    ) {
        return `${cleanFromPlain} (${missingLinks[0].Url})`;
    }
    const formatted = missingLinks.map((link) =>
        link.Label && !link.Label.includes(link.Url) ? `${link.Label} (${link.Url})` : link.Url,
    );
    return `${cleanFromPlain}\n${formatted.join('\n')}`;
}

/**
 * Converts HTML email content into clean, readable plain text while stripping
 * `<head>`, `<style>`, `<script>`, `<img>`, 1x1 hidden tracking tags, and truly
 * hidden preheader blocks (evaluating CSS cascade order so `display:none;display:block`
 * and `opacity:0.9` remain visible, while preserving non-tracking anchor destinations,
 * ZWJ emojis, and intra-word ZWNJ).
 */
export function StripHtmlToCleanPlainText(html: string | null | undefined): string {
    if (!html) return '';
    const withoutHidden = stripHtmlBoilerplateAndHidden(html);
    const withAnchorUrls = preserveHtmlAnchorDestinations(withoutHidden);
    const cleaned = withAnchorUrls
        .replace(/<img\b[^>]*>/gi, ' ')
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\s*hr\b[^>]*\/?>/gi, '\n')
        .replace(/<\s*li\b[^>]*>/gi, '\n• ')
        .replace(/<\/(td|th)>/gi, ' ')
        .replace(/<\/(p|div|li|tr|h[1-6]|section|article|blockquote|header|footer)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');

    return stripInvisibleSpacers(decodeHtmlEntities(cleaned))
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
}

function stripTrackingArtifactsOnly(text: string, allowTruncatedTrailingUrl: boolean): string {
    let out = stripInvisibleSpacers(text)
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

function looksLikeCodeLine(line: string): boolean {
    return (
        /[{}[\];=<>]/.test(line) ||
        /\b[A-Za-z_$][\w$]*\([^)]*\)/.test(line) ||
        /^(?:const|let|var|function|class|import|export|async|def|fn)\s+[A-Za-z_$]/.test(line) ||
        /^(?:if|for|while|switch|catch)\s*\(/.test(line) ||
        (/[)\]}]$/.test(line) && !/\s/.test(line))
    );
}

function shouldJoinWrappedLine(prev: string, next: string, separatedByBlankLine: boolean): boolean {
    if (!prev || !next) return false;
    if (isStructuredLine(prev) || isStructuredLine(next)) return false;
    if (looksLikeCodeLine(prev) || looksLikeCodeLine(next)) return false;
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

    // Always sanitize plain text first (stripping only [cid:...] / tracking beacons) so
    // actionable plain-text URLs and content are never discarded in favor of HTML.
    // Append any actionable non-tracking HTML links whose URLs are missing from sanitized plain text.
    if (plainCandidate) {
        const cleanFromPlain = formatCleanBody(plainCandidate);
        if (cleanFromPlain.length > 0) {
            return appendMissingHtmlLinks(cleanFromPlain, htmlCandidate);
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
