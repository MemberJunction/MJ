/**
 * @fileoverview Pure L0 HTML email sanitizer, sandboxed document builder, and WebView
 * policy engine for Mobile Unified Inbox rich HTML email rendering.
 *
 * Zero React / React Native / MJCore imports — runs identically in pure Node unit tests
 * and on iOS/Android mobile runtimes. Enforces defense-in-depth:
 * 1. Allowlist-based HTML tokenizer & serializer (strips `<script>`, `<iframe>`, `<object>`,
 *    `<embed>`, `<form>`, `<style>`, `<svg>`, `<math>`, `<meta>`, `<base>`, `<link>`,
 *    all `on*` event handlers, unsafe URL schemes, hidden preheaders, and 1x1 tracking pixels).
 * 2. WCAG 2.1 contrast-aware foreground/background resolution across both Dark and Light themes
 *    so white newsletter cards in dark mode and dark banners in light mode stay >= 4.5:1 legible.
 * 3. Strict CSP (`default-src 'none'; img-src https: data:; style-src 'unsafe-inline';
 *    base-uri 'none'; form-action 'none';`) with zero `<script>` tags inside the document.
 * 4. Strict external navigation guard permitting only user-initiated `https:` and `mailto:`
 *    links to open externally via `Linking.openURL`.
 */

import type { InboxChannel } from '@/inbox/inbox-triage-state';

/** Minimum WebView height (px) for rendered HTML email bodies. */
export const MIN_EMAIL_WEBVIEW_HEIGHT = 44; // Keeps short 1-line HTML emails legible without collapsing to 0px

/** Initial WebView height (px) prior to the first injected ResizeObserver height report. */
export const INITIAL_EMAIL_WEBVIEW_HEIGHT = 120; // Avoids abrupt 0px layout flash before content height arrives

/**
 * Maximum auto-expanded height (px) before enabling internal WebView scrolling.
 * Generous enough for full-length newsletters without nested scrollbars while capping
 * GPU backing-texture memory on ultra-long email chains.
 */
export const MAX_EMAIL_WEBVIEW_HEIGHT = 4800; // Caps backing-surface height to avoid GPU OOM while keeping newsletters single-scroll

/** Extra vertical buffer (px) added to measured content height to prevent bottom-line clipping. */
export const EMAIL_HEIGHT_BUFFER_PX = 8; // Compensates for subpixel font-descender rounding across iOS/Android WebViews

/**
 * Strict Content Security Policy placed at the top of `<head>` before any email markup.
 * `default-src 'none'` blocks all document scripts, XHR/fetch, frames, plugins, and media;
 * only `https:`/`data:` images and inline styles are permitted.
 */
export const EMAIL_SANDBOX_CSP =
    "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';";

/** Message type tag posted from the injected height reporter script. */
export const EMAIL_HEIGHT_MESSAGE_TYPE = 'mj-email-height';

/** Subset of semantic theme tokens required to style the sandboxed email document. */
export interface EmailHtmlPalette {
    readonly Bg: string;
    readonly Surface: string;
    readonly Surface2: string;
    readonly Ink: string;
    readonly Ink2: string;
    readonly Ink3: string;
    readonly Line2: string;
    readonly Line3: string;
    readonly Brand: string;
}

/** Options controlling HTML email sanitization and contrast adaptation. */
export interface SanitizeEmailHtmlOptions {
    /** When `true`, resolves base canvas and inherited contrast for dark mode. */
    readonly IsDark?: boolean;
    /** Optional base document surface CSS color used to compute inherited surface luminance. */
    readonly BaseSurfaceColor?: string;
    /** Optional high-contrast ink CSS color for light surfaces (defaults to WCAG AAA dark slate). */
    readonly OnLightInk?: string;
    /** Optional high-contrast ink CSS color for dark surfaces (defaults to WCAG AAA light slate). */
    readonly OnDarkInk?: string;
    /** Optional default link color from the active theme (used to verify link contrast on custom surfaces). */
    readonly BrandColor?: string;
}

/** Minimal navigation request shape evaluated by {@link EvaluateEmailWebViewNavigation}. */
export interface EmailWebViewNavigationRequest {
    readonly Url?: string;
    readonly IsTopFrame?: boolean;
    readonly NavigationType?: string;
}

const NON_EMAIL_CHANNELS = new Set<InboxChannel>(['teams', 'slack', 'sms', 'in-app']);

/** Raw `MJ: Inbox Messages.SourceChannelKind` values positively recognized as email channels. */
const POSITIVE_EMAIL_RAW_CHANNEL_RE =
    /(?:^|\b)(?:email|mail|outlook|gmail|exchange|imap|smtp|o365|office\s*365|microsoft\s*365|shared\s*mailbox|sharedmailbox|mailbox|newsletter)(?:\b|$)/i;

/** Rich HTML indicators distinguishing formatted HTML emails from trivial plain-text wrappers. */
const RICH_HTML_EMAIL_INDICATOR_RE =
    /<(?:!doctype\s+html|html|head|body|table|thead|tbody|tr|td|th|img|a|style|h[1-6]|ul|ol|li|blockquote|hr|strong|b|em|i|u|pre|code|section|article|header|footer|figure|figcaption|font|center|dl|dt|dd)\b|\bstyle\s*=/i;

/** Strips invisible email preheader spacer chars while preserving ZWJ emojis and intra-word ZWNJ. */
const INVISIBLE_SPACER_RE = /[\u034f\u200b\u2060\ufeff\u00ad]+/g;

/** Positively identified open-tracking pixel and beacon URL patterns. */
const TRACKING_PIXEL_OR_BEACON_URL_RE =
    /(?:^https?:\/\/[^/]*substackcdn\.com\/o\/|\/wf\/open(?:\?|$)|list-manage\.com\/track\/open(?:\.php)?(?:[?#]|$)|mailchimp\.com\/[^?\s]*\/open(?:[/?#]|$)|\/(?:track|email|mail)\/open(?:[/?#]|$)|(?:^|\/)(?:p|pixel|open|track|tracking|beacon|spacer|blank|transparent|1x1|t|o)\.(?:gif|png)(?:[?#]|$)|^https?:\/\/(?:open|track|pixel|beacon)\.[^/]+\/(?:o|open|pixel|track|beacon|p\.gif)(?:[/?#]|$)|\.(?:gif|png)\?[^#\s]*(?:pixel|beacon|open_id|track_id)=)/i;

/** Safe raster base64 data URI pattern for inline email images (explicitly excludes SVG). */
const SAFE_RASTER_DATA_IMAGE_RE =
    /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;

/** ASCII control characters (C0 + DEL) disallowed inside sanitized URLs. */
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/** Dangerous container elements whose entire opening-to-closing subtrees are stripped. */
const FORBIDDEN_CONTAINER_TAGS = new Set([
    'applet',
    'audio',
    'button',
    'canvas',
    'dialog',
    'embed',
    'form',
    'frame',
    'frameset',
    'head',
    'iframe',
    'math',
    'noframes',
    'noscript',
    'object',
    'option',
    'plaintext',
    'portal',
    'script',
    'select',
    'style',
    'svg',
    'template',
    'textarea',
    'title',
    'video',
    'xmp',
]);

/** Strict allowlist of safe HTML email layout and typography tags. */
const ALLOWED_HTML_TAGS = new Set([
    'a',
    'abbr',
    'address',
    'article',
    'aside',
    'b',
    'blockquote',
    'br',
    'caption',
    'center',
    'cite',
    'code',
    'col',
    'colgroup',
    'dd',
    'del',
    'details',
    'div',
    'dl',
    'dt',
    'em',
    'figcaption',
    'figure',
    'font',
    'footer',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
    'hr',
    'i',
    'img',
    'ins',
    'kbd',
    'li',
    'main',
    'mark',
    'ol',
    'p',
    'pre',
    'q',
    's',
    'samp',
    'section',
    'small',
    'span',
    'strong',
    'sub',
    'summary',
    'sup',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'time',
    'tr',
    'u',
    'ul',
    'wbr',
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
    'keygen',
    'link',
    'meta',
    'param',
    'source',
    'track',
    'wbr',
]);

/** HTML5 block-level tags that implicitly close an open `<p>`. */
const P_CLOSING_BLOCK_TAGS = new Set([
    'address',
    'article',
    'aside',
    'blockquote',
    'dd',
    'details',
    'div',
    'dl',
    'dt',
    'figcaption',
    'figure',
    'footer',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'header',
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

/** HTML5 scope barrier tags stopping implicit `<p>` closure searches. */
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

/** Global safe attributes permitted on all allowed tags. */
const GLOBAL_ALLOWED_ATTRS = new Set([
    'align',
    'aria-hidden',
    'aria-label',
    'dir',
    'lang',
    'role',
    'style',
    'title',
    'valign',
]);

/** Tag-specific safe attributes beyond {@link GLOBAL_ALLOWED_ATTRS}. */
const TAG_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
    a: new Set(['href']),
    blockquote: new Set(['cite']),
    col: new Set(['span', 'width']),
    colgroup: new Set(['span', 'width']),
    font: new Set(['color', 'face', 'size']),
    img: new Set(['alt', 'height', 'src', 'width']),
    ol: new Set(['start', 'type']),
    table: new Set(['bgcolor', 'border', 'cellpadding', 'cellspacing', 'width']),
    td: new Set(['bgcolor', 'colspan', 'height', 'rowspan', 'width']),
    th: new Set(['bgcolor', 'colspan', 'height', 'rowspan', 'scope', 'width']),
    tr: new Set(['bgcolor']),
};

/** Allowlist of safe inline CSS visual/typography properties. */
const ALLOWED_CSS_PROPERTIES = new Set([
    'background',
    'background-color',
    'border',
    'border-bottom',
    'border-bottom-color',
    'border-bottom-style',
    'border-bottom-width',
    'border-collapse',
    'border-color',
    'border-left',
    'border-left-color',
    'border-left-style',
    'border-left-width',
    'border-radius',
    'border-right',
    'border-right-color',
    'border-right-style',
    'border-right-width',
    'border-spacing',
    'border-style',
    'border-top',
    'border-top-color',
    'border-top-style',
    'border-top-width',
    'border-width',
    'box-sizing',
    'color',
    'display',
    'font',
    'font-family',
    'font-size',
    'font-style',
    'font-variant',
    'font-weight',
    'height',
    'letter-spacing',
    'line-height',
    'list-style',
    'list-style-type',
    'margin',
    'margin-bottom',
    'margin-left',
    'margin-right',
    'margin-top',
    'max-height',
    'max-width',
    'min-height',
    'min-width',
    'overflow-wrap',
    'overflow-x',
    'padding',
    'padding-bottom',
    'padding-left',
    'padding-right',
    'padding-top',
    'text-align',
    'text-decoration',
    'text-indent',
    'text-transform',
    'vertical-align',
    'white-space',
    'width',
    'word-break',
    'word-wrap',
]);

const ALLOWED_DISPLAY_VALUES = new Set([
    'block',
    'flex',
    'inline',
    'inline-block',
    'inline-flex',
    'list-item',
    'table',
    'table-caption',
    'table-cell',
    'table-row',
]);

/** Patterns banned inside any inline CSS value (prevents CSS exfiltration and script execution). */
const UNSAFE_CSS_VALUE_RE =
    /(?:url\s*\(|image-set\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|@import|-moz-binding|behavior\s*:|var\s*\(|attr\s*\(|<\/|[<>])/i;

/** Maximum fixed pixel `width` / `min-width` preserved on layout containers so 600px desktop emails fit mobile screens. */
const MAX_MOBILE_LAYOUT_WIDTH_PX = 320; // Prevents 600px desktop newsletter tables from forcing horizontal scroll on mobile

/** WCAG 2.1 AA minimum contrast ratio for normal body copy (4.5:1). */
const MIN_WCAG_AA_CONTRAST_RATIO = 4.5; // Ensures inherited/explicit email foreground & background pairs stay readable

/** Default high-contrast ink for light surfaces when caller omits `OnLightInk` (zero hardcoded hex). */
const DEFAULT_ON_LIGHT_INK = 'rgb(26, 43, 56)';

/** Default high-contrast ink for dark surfaces when caller omits `OnDarkInk` (zero hardcoded hex). */
const DEFAULT_ON_DARK_INK = 'rgb(241, 245, 248)';

/** Default dark-mode canvas luminance when `BaseSurfaceColor` is omitted (approximates MJ dark surface). */
const DEFAULT_DARK_SURFACE_LUMINANCE = 0.025; // Matches dark-theme slate card surface luminance

/** Default light-mode canvas luminance when `BaseSurfaceColor` is omitted (approximates MJ light surface). */
const DEFAULT_LIGHT_SURFACE_LUMINANCE = 1.0; // Matches light-theme white card surface luminance

/** Pure black guaranteed-contrast fallback for mid-tone surfaces where themed slate inks fall below 4.5:1. */
const PURE_BLACK_INK = 'rgb(0, 0, 0)';

/** Pure white guaranteed-contrast fallback for mid-tone surfaces where themed slate inks fall below 4.5:1. */
const PURE_WHITE_INK = 'rgb(255, 255, 255)';

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
    AElig: 'Æ',
    Aacute: 'Á',
    Acirc: 'Â',
    Agrave: 'À',
    Aring: 'Å',
    Atilde: 'Ã',
    Auml: 'Ä',
    Ccedil: 'Ç',
    Eacute: 'É',
    Ecirc: 'Ê',
    Egrave: 'È',
    Euml: 'Ë',
    Iacute: 'Í',
    Icirc: 'Î',
    Igrave: 'Ì',
    Iuml: 'Ï',
    Ntilde: 'Ñ',
    OElig: 'Œ',
    Oacute: 'Ó',
    Ocirc: 'Ô',
    Ograve: 'Ò',
    Otilde: 'Õ',
    Ouml: 'Ö',
    Uacute: 'Ú',
    Ucirc: 'Û',
    Ugrave: 'Ù',
    Uuml: 'Ü',
    Yacute: 'Ý',
    aacute: 'á',
    acirc: 'â',
    aelig: 'æ',
    agrave: 'à',
    amp: '&',
    apos: "'",
    aring: 'å',
    atilde: 'ã',
    auml: 'ä',
    bull: '•',
    ccedil: 'ç',
    cent: '¢',
    check: '✓',
    copy: '©',
    darr: '↓',
    deg: '°',
    divide: '÷',
    eacute: 'é',
    ecirc: 'ê',
    egrave: 'è',
    emsp: '\u2003',
    ensp: '\u2002',
    euml: 'ë',
    euro: '€',
    frac12: '½',
    frac14: '¼',
    frac34: '¾',
    gt: '>',
    hearts: '♥',
    hellip: '…',
    iacute: 'í',
    icirc: 'î',
    iexcl: '¡',
    igrave: 'ì',
    iquest: '¿',
    iuml: 'ï',
    laquo: '«',
    larr: '←',
    ldquo: '“',
    lsaquo: '‹',
    lsquo: '‘',
    lt: '<',
    mdash: '—',
    middot: '·',
    nbsp: '\u00a0',
    ndash: '–',
    ntilde: 'ñ',
    oacute: 'ó',
    ocirc: 'ô',
    oelig: 'œ',
    ograve: 'ò',
    otilde: 'õ',
    ouml: 'ö',
    para: '¶',
    plusmn: '±',
    pound: '£',
    quot: '"',
    raquo: '»',
    rarr: '→',
    rdquo: '”',
    reg: '®',
    rsaquo: '›',
    rsquo: '’',
    sect: '§',
    shy: '',
    sup2: '²',
    sup3: '³',
    szlig: 'ß',
    thinsp: '\u2009',
    times: '×',
    trade: '™',
    uacute: 'ú',
    uarr: '↑',
    ucirc: 'û',
    ugrave: 'ù',
    uuml: 'ü',
    yacute: 'ý',
    yen: '¥',
    yuml: 'ÿ',
    zwj: '\u200d',
    zwnj: '\u200c',
};

const NAMED_COLOR_RGB: Readonly<Record<string, readonly [number, number, number]>> = {
    beige: [245, 245, 220],
    black: [0, 0, 0],
    blue: [0, 0, 255],
    brown: [165, 42, 42],
    charcoal: [54, 69, 79],
    darkblue: [0, 0, 139],
    darkgray: [169, 169, 169],
    darkgreen: [0, 100, 0],
    darkgrey: [169, 169, 169],
    darkred: [139, 0, 0],
    darkslategray: [47, 79, 79],
    dimgray: [105, 105, 105],
    dimgrey: [105, 105, 105],
    gainsboro: [220, 220, 220],
    ghostwhite: [248, 248, 255],
    gray: [128, 128, 128],
    green: [0, 128, 0],
    grey: [128, 128, 128],
    ivory: [255, 255, 240],
    lightgray: [211, 211, 211],
    lightgrey: [211, 211, 211],
    linen: [250, 240, 230],
    maroon: [128, 0, 0],
    midnightblue: [25, 25, 112],
    navy: [0, 0, 128],
    offwhite: [248, 248, 248],
    purple: [128, 0, 128],
    red: [255, 0, 0],
    silver: [192, 192, 192],
    snow: [255, 250, 250],
    teal: [0, 128, 128],
    white: [255, 255, 255],
    whitesmoke: [245, 245, 245],
    yellow: [255, 255, 0],
};

interface ParsedAttribute {
    readonly Name: string;
    readonly Value: string;
}

interface ParsedCssDeclaration {
    readonly Value: string;
    readonly Important: boolean;
}

interface ContrastConfig {
    readonly OnLightInk: string;
    readonly OnLightInkLuminance: number;
    readonly OnDarkInk: string;
    readonly OnDarkInkLuminance: number;
    readonly BrandLuminance: number | null;
}

interface SanitizerStackFrame {
    readonly Tag: string;
    readonly Hidden: boolean;
    readonly Emitted: boolean;
    readonly SurfaceLuminance: number;
    readonly ForegroundLuminance: number;
}

function safeCodePoint(code: number): string {
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
    if (code >= 0xd800 && code <= 0xdfff) return '';
    return String.fromCodePoint(code);
}

function decodeHtmlEntities(input: string, allowUnterminatedNumeric: boolean = false): string {
    const pattern = allowUnterminatedNumeric
        ? /&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[a-zA-Z][a-zA-Z0-9]*;)/g
        : /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g;
    return input.replace(pattern, (full, rawEntity: string) => {
        const entity = rawEntity.endsWith(';') ? rawEntity.slice(0, -1) : rawEntity;
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            return safeCodePoint(Number.parseInt(entity.slice(2), 16));
        }
        if (entity.startsWith('#')) {
            return safeCodePoint(Number.parseInt(entity.slice(1), 10));
        }
        const exact = NAMED_HTML_ENTITIES[entity];
        if (exact !== undefined) return exact;
        if (/^[A-Z]+$/.test(entity)) {
            const lower = NAMED_HTML_ENTITIES[entity.toLowerCase()];
            if (lower !== undefined) return lower;
        }
        return full;
    });
}

function escapeHtmlText(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function stripInvisibleSpacers(text: string): string {
    return text
        .replace(/\u200c{2,}/g, '')
        .replace(
            /(?:^|[\s\u00a0\u034f\u200b\u2060\ufeff\u00ad])\u200c+|\u200c+(?=$|[\s\u00a0\u034f\u200b\u2060\ufeff\u00ad])/g,
            (match) => match.replace(/\u200c/g, ''),
        )
        .replace(INVISIBLE_SPACER_RE, '');
}

function linearizeSrgbChannel(channel255: number): number {
    const s = Math.min(255, Math.max(0, channel255)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * Computes WCAG 2.1 relative luminance (`0..1`) for a CSS color string (`#rgb`, `#rrggbb`,
 * `rgb()`, `rgba()`, or common named color), or returns `null` when unrecognized/transparent.
 */
export function ComputeCssColorLuminance(rawColor: string | undefined): number | null {
    if (!rawColor) return null;
    const cleaned = rawColor.trim().toLowerCase();
    if (!cleaned || cleaned === 'transparent' || cleaned === 'inherit' || cleaned === 'initial') {
        return null;
    }
    let rgb: readonly [number, number, number] | null = null;
    if (cleaned in NAMED_COLOR_RGB) {
        rgb = NAMED_COLOR_RGB[cleaned];
    } else {
        const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(cleaned);
        if (hexMatch) {
            const hex = hexMatch[1];
            if (hex.length === 3 || hex.length === 4) {
                const alpha = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
                if (alpha < 0.99) return null;
                rgb = [
                    Number.parseInt(hex[0] + hex[0], 16),
                    Number.parseInt(hex[1] + hex[1], 16),
                    Number.parseInt(hex[2] + hex[2], 16),
                ];
            } else {
                const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
                if (alpha < 0.99) return null;
                rgb = [
                    Number.parseInt(hex.slice(0, 2), 16),
                    Number.parseInt(hex.slice(2, 4), 16),
                    Number.parseInt(hex.slice(4, 6), 16),
                ];
            }
        } else {
            const rgbMatch =
                /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/.exec(
                    cleaned,
                );
            if (rgbMatch) {
                const alpha = rgbMatch[4] !== undefined ? Number.parseFloat(rgbMatch[4]) : 1;
                if (!Number.isFinite(alpha) || alpha < 0.99) return null;
                rgb = [
                    Number.parseInt(rgbMatch[1], 10),
                    Number.parseInt(rgbMatch[2], 10),
                    Number.parseInt(rgbMatch[3], 10),
                ];
            }
        }
    }
    if (!rgb) return null;
    return (
        0.2126 * linearizeSrgbChannel(rgb[0]) +
        0.7152 * linearizeSrgbChannel(rgb[1]) +
        0.0722 * linearizeSrgbChannel(rgb[2])
    );
}

/** Computes the WCAG 2.1 contrast ratio (`1..21`) between two relative luminance values. */
export function ComputeWcagContrastRatio(lumA: number, lumB: number): number {
    const lighter = Math.max(lumA, lumB);
    const darker = Math.min(lumA, lumB);
    return (lighter + 0.05) / (darker + 0.05);
}

function selectBestInkForSurface(
    surfaceLuminance: number,
    contrast: ContrastConfig,
): { readonly Color: string; readonly Luminance: number } {
    const onLightRatio = ComputeWcagContrastRatio(contrast.OnLightInkLuminance, surfaceLuminance);
    const onDarkRatio = ComputeWcagContrastRatio(contrast.OnDarkInkLuminance, surfaceLuminance);
    const themedBest =
        onLightRatio >= onDarkRatio
            ? { Color: contrast.OnLightInk, Luminance: contrast.OnLightInkLuminance, Ratio: onLightRatio }
            : { Color: contrast.OnDarkInk, Luminance: contrast.OnDarkInkLuminance, Ratio: onDarkRatio };
    if (themedBest.Ratio >= MIN_WCAG_AA_CONTRAST_RATIO) {
        return { Color: themedBest.Color, Luminance: themedBest.Luminance };
    }
    // Mid-tone surfaces (e.g. mid-gray) where themed slate inks fall below 4.5:1 fall back to
    // pure black or pure white, mathematically guaranteeing >= sqrt(21) (~4.58:1) on every surface.
    const blackRatio = ComputeWcagContrastRatio(0, surfaceLuminance);
    const whiteRatio = ComputeWcagContrastRatio(1, surfaceLuminance);
    return blackRatio >= whiteRatio
        ? { Color: PURE_BLACK_INK, Luminance: 0 }
        : { Color: PURE_WHITE_INK, Luminance: 1 };
}

/**
 * Returns `true` when `rawUrl` matches a known email open-tracking pixel or beacon URL.
 */
export function IsTrackingPixelOrBeaconUrl(rawUrl: string): boolean {
    const compact = rawUrl.replace(/\s+/g, '');
    return TRACKING_PIXEL_OR_BEACON_URL_RE.test(compact);
}

/**
 * Returns `true` ONLY for safe external email link destinations (`https:` or `mailto:`),
 * rejecting `javascript:`, `vbscript:`, `data:`, `file:`, `http:`, custom app schemes,
 * embedded credentials (`https://user:pass@...`), and control characters.
 */
export function IsSafeExternalEmailUrl(rawUrl: string): boolean {
    const trimmed = decodeHtmlEntities(rawUrl, true).trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:') {
            return Boolean(parsed.hostname) && !parsed.username && !parsed.password;
        }
        if (parsed.protocol === 'mailto:') {
            const remainder = trimmed.slice('mailto:'.length).trim();
            return remainder.length > 0;
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Returns `true` ONLY for safe email image sources (`https:` non-tracking URLs or
 * safe raster `data:image/(png|jpeg|jpg|gif|webp|avif);base64,...` URIs).
 */
export function IsSafeEmailImageUrl(rawUrl: string): boolean {
    const trimmed = decodeHtmlEntities(rawUrl, true).trim();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
    if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) {
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
            return false;
        }
        return !IsTrackingPixelOrBeaconUrl(trimmed);
    } catch {
        return false;
    }
}

function parseCssDeclarations(styleAttr: string): Map<string, ParsedCssDeclaration> {
    const resolved = new Map<string, ParsedCssDeclaration>();
    const withoutComments = styleAttr.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\\/g, '');
    for (const rawDecl of withoutComments.split(';')) {
        const colonIdx = rawDecl.indexOf(':');
        if (colonIdx <= 0) continue;
        const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase();
        let rawVal = rawDecl.slice(colonIdx + 1).trim();
        if (!prop || !rawVal) continue;
        const important = /\s*!important\s*$/i.test(rawVal);
        if (important) {
            rawVal = rawVal.replace(/\s*!important\s*$/i, '').trim();
        }
        const existing = resolved.get(prop);
        if (!existing || important || !existing.Important) {
            resolved.set(prop, { Value: rawVal, Important: important });
        }
    }
    return resolved;
}

function isInlineStyleHidden(decls: ReadonlyMap<string, ParsedCssDeclaration>): boolean {
    const display = decls.get('display')?.Value.toLowerCase();
    if (display === 'none') return true;
    if (decls.get('visibility')?.Value.toLowerCase() === 'hidden') return true;
    if (decls.get('mso-hide')?.Value.toLowerCase() === 'all') return true;
    const maxHeight = decls.get('max-height')?.Value.toLowerCase();
    if (maxHeight !== undefined && /^0(?:\.0+)?(?:px|em|rem|%|pt|cm|mm|in|vh|vw)?$/.test(maxHeight)) {
        return true;
    }
    const opacity = decls.get('opacity')?.Value.toLowerCase();
    if (opacity !== undefined && /^0(?:\.0+)?$/.test(opacity)) return true;
    return false;
}

function parsePixelMeasure(raw: string | undefined): number | null {
    if (!raw) return null;
    const trimmed = raw.trim().toLowerCase();
    const match = /^(\d+(?:\.\d+)?)(?:px)?$/.exec(trimmed);
    if (!match) return null;
    const parsed = Number.parseFloat(match[1]);
    return Number.isFinite(parsed) ? parsed : null;
}

function isOneByOneOrZeroTrackingImage(
    attrs: ReadonlyMap<string, string>,
    styleDecls: ReadonlyMap<string, ParsedCssDeclaration>,
): boolean {
    if (attrs.has('hidden')) return true;
    const width =
        parsePixelMeasure(styleDecls.get('width')?.Value) ??
        parsePixelMeasure(styleDecls.get('max-width')?.Value) ??
        parsePixelMeasure(attrs.get('width'));
    const height =
        parsePixelMeasure(styleDecls.get('height')?.Value) ??
        parsePixelMeasure(styleDecls.get('max-height')?.Value) ??
        parsePixelMeasure(attrs.get('height'));

    if (width === 0 || height === 0) return true;
    if (width !== null && height !== null && width <= 1 && height <= 1) return true;
    return false;
}

function isSafeCssColorValue(raw: string): boolean {
    const cleaned = raw.trim().toLowerCase();
    if (!cleaned || UNSAFE_CSS_VALUE_RE.test(cleaned)) return false;
    return (
        /^#[0-9a-f]{3,8}$/.test(cleaned) ||
        /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(
            cleaned,
        ) ||
        /^[a-z]{3,24}$/.test(cleaned)
    );
}

function sanitizeInlineStyleDeclarations(
    tagName: string,
    decls: ReadonlyMap<string, ParsedCssDeclaration>,
    surfaceLuminance: number,
    forcedForegroundColor: string | null,
): { readonly Style: string; readonly EmittedColorLuminance: number | null } {
    const safeParts: string[] = [];
    let emittedColorLuminance: number | null = null;
    let emittedExplicitColor = false;

    for (const [prop, entry] of decls.entries()) {
        if (!ALLOWED_CSS_PROPERTIES.has(prop)) continue;
        const val = entry.Value.trim();
        if (!val || UNSAFE_CSS_VALUE_RE.test(val)) continue;
        if (prop === 'display' && !ALLOWED_DISPLAY_VALUES.has(val.toLowerCase())) continue;
        if (prop === 'background' && !isSafeCssColorValue(val)) continue;
        if (prop === 'min-width') {
            const px = parsePixelMeasure(val);
            if (px !== null && px > MAX_MOBILE_LAYOUT_WIDTH_PX) continue;
        }
        if (prop === 'width' && tagName !== 'img') {
            const px = parsePixelMeasure(val);
            if (px !== null && px > MAX_MOBILE_LAYOUT_WIDTH_PX) {
                safeParts.push('width: 100%');
                continue;
            }
        }
        if (prop === 'color') {
            const colorLum = ComputeCssColorLuminance(val);
            if (
                colorLum === null ||
                ComputeWcagContrastRatio(colorLum, surfaceLuminance) < MIN_WCAG_AA_CONTRAST_RATIO
            ) {
                // Drop unrecognized, translucent, or low-contrast foregrounds so guaranteed-contrast ink applies.
                continue;
            }
            emittedExplicitColor = true;
            emittedColorLuminance = colorLum;
        }
        safeParts.push(`${prop}: ${val}`);
    }

    if (!emittedExplicitColor && forcedForegroundColor) {
        safeParts.push(`color: ${forcedForegroundColor}`);
        emittedColorLuminance = ComputeCssColorLuminance(forcedForegroundColor);
    }

    return { Style: safeParts.join('; '), EmittedColorLuminance: emittedColorLuminance };
}

function parseTagAttributes(rawAttrs: string): ParsedAttribute[] {
    const result: ParsedAttribute[] = [];
    const len = rawAttrs.length;
    let i = 0;

    while (i < len) {
        while (i < len && /[\s/]/.test(rawAttrs[i])) i += 1;
        if (i >= len) break;

        const nameStart = i;
        while (i < len && !/[\s=/>]/.test(rawAttrs[i])) i += 1;
        const name = rawAttrs.slice(nameStart, i).toLowerCase();
        if (!name) {
            i += 1;
            continue;
        }

        while (i < len && /\s/.test(rawAttrs[i])) i += 1;
        let value = '';
        if (i < len && rawAttrs[i] === '=') {
            i += 1;
            while (i < len && /\s/.test(rawAttrs[i])) i += 1;
            if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
                const quote = rawAttrs[i];
                i += 1;
                const valStart = i;
                while (i < len && rawAttrs[i] !== quote) i += 1;
                value = rawAttrs.slice(valStart, i);
                if (i < len && rawAttrs[i] === quote) i += 1;
            } else {
                const valStart = i;
                while (i < len && !/[\s>]/.test(rawAttrs[i])) i += 1;
                value = rawAttrs.slice(valStart, i);
            }
        }
        result.push({ Name: name, Value: value });
    }
    return result;
}

function findTagCloseIndex(html: string, startAfterLt: number): number {
    let quote: string | null = null;
    for (let i = startAfterLt; i < html.length; i += 1) {
        const ch = html[i];
        if (quote) {
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '>') return i;
        if (ch === '<') return -1;
    }
    return -1;
}

function findMatchingForbiddenClose(html: string, tagName: string, searchStart: number): number {
    const lower = html.toLowerCase();
    const openPrefix = `<${tagName}`;
    const closePrefix = `</${tagName}`;
    let depth = 1;
    let pos = searchStart;

    while (pos < lower.length && depth > 0) {
        const nextOpen = lower.indexOf(openPrefix, pos);
        const nextClose = lower.indexOf(closePrefix, pos);
        if (nextClose < 0) return html.length;

        if (nextOpen >= 0 && nextOpen < nextClose) {
            const afterOpen = lower[nextOpen + openPrefix.length];
            if (!afterOpen || /[\s>/]/.test(afterOpen)) {
                const openEnd = html.indexOf('>', nextOpen + openPrefix.length);
                if (openEnd < 0) return html.length;
                const isSelfClosing = html.slice(nextOpen, openEnd).trimEnd().endsWith('/');
                if (!isSelfClosing && tagName !== 'script' && tagName !== 'style') {
                    depth += 1;
                }
                pos = openEnd + 1;
                continue;
            }
            pos = nextOpen + openPrefix.length;
            continue;
        }

        const afterClose = lower[nextClose + closePrefix.length];
        if (afterClose && !/[\s>]/.test(afterClose)) {
            pos = nextClose + closePrefix.length;
            continue;
        }
        const closeEnd = html.indexOf('>', nextClose + closePrefix.length);
        if (closeEnd < 0) return html.length;
        depth -= 1;
        pos = closeEnd + 1;
    }
    return pos;
}

function popMatchingStackFrame(
    stack: SanitizerStackFrame[],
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
        return { NextDepth: hiddenDepth, MatchedEmitted: false };
    }
    let nextDepth = hiddenDepth;
    let matchedEmitted = false;
    while (stack.length > matchIndex) {
        const frame = stack.pop();
        if (!frame) break;
        if (frame.Hidden) nextDepth -= 1;
        if (stack.length === matchIndex) {
            matchedEmitted = frame.Emitted;
        }
    }
    return { NextDepth: nextDepth, MatchedEmitted: matchedEmitted };
}

function closeOpenParagraphIfNeeded(
    stack: SanitizerStackFrame[],
    output: string[],
    tagName: string,
    hiddenDepth: number,
): number {
    if (!P_CLOSING_BLOCK_TAGS.has(tagName)) return hiddenDepth;
    let pIndex = -1;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].Tag === 'p') {
            pIndex = i;
            break;
        }
        if (P_SCOPE_BARRIER_TAGS.has(stack[i].Tag)) break;
    }
    if (pIndex < 0) return hiddenDepth;

    let nextDepth = hiddenDepth;
    while (stack.length > pIndex) {
        const frame = stack.pop();
        if (!frame) break;
        if (frame.Hidden) nextDepth -= 1;
        if (stack.length === pIndex && frame.Emitted) {
            output.push('</p>');
        }
    }
    return nextDepth;
}

function sanitizeAllowedTagAttribute(
    tagName: string,
    attrName: string,
    rawValue: string,
    surfaceLuminance: number,
): string | null {
    if (attrName.startsWith('on')) return null;
    const isGlobal = GLOBAL_ALLOWED_ATTRS.has(attrName);
    const isTagSpecific = Boolean(TAG_ALLOWED_ATTRS[tagName]?.has(attrName));
    if (!isGlobal && !isTagSpecific) return null;

    if (attrName === 'href' || attrName === 'cite') {
        const decoded = decodeHtmlEntities(rawValue, true).trim();
        return IsSafeExternalEmailUrl(decoded) ? decoded : null;
    }
    if (attrName === 'src') {
        const decoded = decodeHtmlEntities(rawValue, true).trim();
        return IsSafeEmailImageUrl(decoded) ? decoded : null;
    }
    if (attrName === 'bgcolor' || attrName === 'color') {
        const decoded = decodeHtmlEntities(rawValue, true).trim();
        if (!isSafeCssColorValue(decoded)) return null;
        if (attrName === 'color') {
            const lum = ComputeCssColorLuminance(decoded);
            if (
                lum === null ||
                ComputeWcagContrastRatio(lum, surfaceLuminance) < MIN_WCAG_AA_CONTRAST_RATIO
            ) {
                return null;
            }
        }
        return decoded;
    }
    if (
        attrName === 'width' ||
        attrName === 'height' ||
        attrName === 'colspan' ||
        attrName === 'rowspan' ||
        attrName === 'cellpadding' ||
        attrName === 'cellspacing' ||
        attrName === 'border' ||
        attrName === 'start'
    ) {
        const decoded = decodeHtmlEntities(rawValue).trim();
        if (!/^\d{1,4}(?:%|px)?$/i.test(decoded)) return null;
        if (attrName === 'width' && tagName !== 'img') {
            const px = parsePixelMeasure(decoded);
            if (px !== null && px > MAX_MOBILE_LAYOUT_WIDTH_PX) {
                return tagName === 'table' ? '100%' : null;
            }
        }
        return decoded;
    }
    if (attrName === 'dir') {
        const lower = rawValue.trim().toLowerCase();
        return lower === 'ltr' || lower === 'rtl' || lower === 'auto' ? lower : null;
    }
    return decodeHtmlEntities(rawValue).trim();
}

function serializeAllowedOpenTag(
    tagName: string,
    rawAttrs: string,
    parentSurfaceLum: number,
    parentFgLum: number,
    baseSurfaceLum: number,
    contrast: ContrastConfig,
): {
    readonly Markup: string | null;
    readonly IsHidden: boolean;
    readonly SurfaceLuminance: number;
    readonly ForegroundLuminance: number;
} {
    const parsedAttrs = parseTagAttributes(rawAttrs);
    const attrMap = new Map<string, string>();
    for (const attr of parsedAttrs) {
        if (!attrMap.has(attr.Name)) {
            attrMap.set(attr.Name, attr.Value);
        }
    }

    const styleDecls = parseCssDeclarations(decodeHtmlEntities(attrMap.get('style') ?? '', true));
    const hidden = attrMap.has('hidden') || isInlineStyleHidden(styleDecls);
    if (hidden) {
        return {
            Markup: null,
            IsHidden: true,
            SurfaceLuminance: parentSurfaceLum,
            ForegroundLuminance: parentFgLum,
        };
    }

    if (tagName === 'img') {
        const src = attrMap.get('src') ?? '';
        if (!IsSafeEmailImageUrl(src) || isOneByOneOrZeroTrackingImage(attrMap, styleDecls)) {
            return {
                Markup: null,
                IsHidden: false,
                SurfaceLuminance: parentSurfaceLum,
                ForegroundLuminance: parentFgLum,
            };
        }
    }

    const ownBgRaw =
        styleDecls.get('background-color')?.Value ??
        (styleDecls.get('background')?.Value && isSafeCssColorValue(styleDecls.get('background')!.Value)
            ? styleDecls.get('background')!.Value
            : undefined) ??
        attrMap.get('bgcolor');
    const ownBgLum = ComputeCssColorLuminance(ownBgRaw);
    const effectiveSurfaceLum = ownBgLum !== null ? ownBgLum : parentSurfaceLum;

    // If this element establishes a surface background whose contrast with the inherited foreground
    // drops below WCAG AA 4.5:1 (e.g. white card in dark mode, dark banner in light mode, or mid-gray),
    // or if an <a> tag sits on a custom surface where the document's default brand link color would
    // drop below 4.5:1, automatically establish a guaranteed-contrast local foreground.
    const needsSurfaceInk =
        ownBgLum !== null &&
        ComputeWcagContrastRatio(parentFgLum, effectiveSurfaceLum) < MIN_WCAG_AA_CONTRAST_RATIO;
    const isCustomSurface = Math.abs(effectiveSurfaceLum - baseSurfaceLum) > 0.01;
    const needsLinkInk =
        tagName === 'a' &&
        (contrast.BrandLuminance !== null
            ? ComputeWcagContrastRatio(contrast.BrandLuminance, effectiveSurfaceLum) <
              MIN_WCAG_AA_CONTRAST_RATIO
            : isCustomSurface);
    const localInkChoice =
        needsSurfaceInk || needsLinkInk
            ? selectBestInkForSurface(effectiveSurfaceLum, contrast)
            : null;

    const sanitizedStyle = sanitizeInlineStyleDeclarations(
        tagName,
        styleDecls,
        effectiveSurfaceLum,
        localInkChoice?.Color ?? null,
    );

    const outAttrs: string[] = [];
    let hasSafeHref = false;
    let effectiveFgLum =
        sanitizedStyle.EmittedColorLuminance ??
        (tagName === 'a' && contrast.BrandLuminance !== null
            ? contrast.BrandLuminance
            : parentFgLum);

    for (const [name, rawVal] of attrMap.entries()) {
        if (name === 'style') continue;
        const safeVal = sanitizeAllowedTagAttribute(tagName, name, rawVal, effectiveSurfaceLum);
        if (safeVal === null) continue;
        if (tagName === 'a' && name === 'href') hasSafeHref = true;
        if (name === 'color' && sanitizedStyle.EmittedColorLuminance === null) {
            const attrColorLum = ComputeCssColorLuminance(safeVal);
            if (attrColorLum !== null) effectiveFgLum = attrColorLum;
        }
        outAttrs.push(`${name}="${escapeHtmlAttr(safeVal)}"`);
    }

    if (sanitizedStyle.Style) {
        outAttrs.push(`style="${escapeHtmlAttr(sanitizedStyle.Style)}"`);
    }
    if (tagName === 'a' && hasSafeHref) {
        outAttrs.push('rel="noopener noreferrer"');
    }

    const attrSuffix = outAttrs.length > 0 ? ` ${outAttrs.join(' ')}` : '';
    const markup = VOID_HTML_TAGS.has(tagName)
        ? `<${tagName}${attrSuffix} />`
        : `<${tagName}${attrSuffix}>`;
    return {
        Markup: markup,
        IsHidden: false,
        SurfaceLuminance: effectiveSurfaceLum,
        ForegroundLuminance: effectiveFgLum,
    };
}

interface SanitizerCursorState {
    readonly Stack: SanitizerStackFrame[];
    readonly Output: string[];
    readonly BaseSurfaceLuminance: number;
    readonly BaseForegroundLuminance: number;
    readonly Contrast: ContrastConfig;
    HiddenDepth: number;
}

function processOpenTagToken(state: SanitizerCursorState, tagName: string, rawAttrs: string): void {
    state.HiddenDepth = closeOpenParagraphIfNeeded(
        state.Stack,
        state.Output,
        tagName,
        state.HiddenDepth,
    );
    const isVoidOrSelfClosing = VOID_HTML_TAGS.has(tagName) || rawAttrs.trimEnd().endsWith('/');
    const top = state.Stack.length > 0 ? state.Stack[state.Stack.length - 1] : null;
    const parentSurfaceLum = top ? top.SurfaceLuminance : state.BaseSurfaceLuminance;
    const parentFgLum = top ? top.ForegroundLuminance : state.BaseForegroundLuminance;

    if (state.HiddenDepth > 0) {
        if (!isVoidOrSelfClosing) {
            state.Stack.push({
                Tag: tagName,
                Hidden: false,
                Emitted: false,
                SurfaceLuminance: parentSurfaceLum,
                ForegroundLuminance: parentFgLum,
            });
        }
        return;
    }

    if (!ALLOWED_HTML_TAGS.has(tagName)) {
        const wrapperAttrs = parseTagAttributes(rawAttrs);
        const styleAttr = wrapperAttrs.find((a) => a.Name === 'style')?.Value ?? '';
        const wrapperHidden =
            wrapperAttrs.some((a) => a.Name === 'hidden') ||
            (styleAttr.length > 0 &&
                isInlineStyleHidden(parseCssDeclarations(decodeHtmlEntities(styleAttr, true))));
        if (!isVoidOrSelfClosing) {
            state.Stack.push({
                Tag: tagName,
                Hidden: wrapperHidden,
                Emitted: false,
                SurfaceLuminance: parentSurfaceLum,
                ForegroundLuminance: parentFgLum,
            });
            if (wrapperHidden) state.HiddenDepth += 1;
        }
        return;
    }

    const serialized = serializeAllowedOpenTag(
        tagName,
        rawAttrs,
        parentSurfaceLum,
        parentFgLum,
        state.BaseSurfaceLuminance,
        state.Contrast,
    );
    if (serialized.IsHidden) {
        if (!isVoidOrSelfClosing) {
            state.Stack.push({
                Tag: tagName,
                Hidden: true,
                Emitted: false,
                SurfaceLuminance: serialized.SurfaceLuminance,
                ForegroundLuminance: serialized.ForegroundLuminance,
            });
            state.HiddenDepth += 1;
        }
        return;
    }

    if (serialized.Markup) {
        state.Output.push(serialized.Markup);
    }
    if (!isVoidOrSelfClosing) {
        state.Stack.push({
            Tag: tagName,
            Hidden: false,
            Emitted: Boolean(serialized.Markup),
            SurfaceLuminance: serialized.SurfaceLuminance,
            ForegroundLuminance: serialized.ForegroundLuminance,
        });
    }
}

function buildContrastConfig(options?: SanitizeEmailHtmlOptions): {
    readonly BaseSurfaceLuminance: number;
    readonly BaseForegroundLuminance: number;
    readonly Contrast: ContrastConfig;
} {
    const isDark = options?.IsDark === true;
    const onLightInk = options?.OnLightInk?.trim() || DEFAULT_ON_LIGHT_INK;
    const onDarkInk = options?.OnDarkInk?.trim() || DEFAULT_ON_DARK_INK;
    const onLightInkLum = ComputeCssColorLuminance(onLightInk) ?? 0.02;
    const onDarkInkLum = ComputeCssColorLuminance(onDarkInk) ?? 0.92;
    const baseSurfaceLum =
        ComputeCssColorLuminance(options?.BaseSurfaceColor) ??
        (isDark ? DEFAULT_DARK_SURFACE_LUMINANCE : DEFAULT_LIGHT_SURFACE_LUMINANCE);
    const baseFgLum = isDark ? onDarkInkLum : onLightInkLum;
    const brandLum = ComputeCssColorLuminance(options?.BrandColor);

    return {
        BaseSurfaceLuminance: baseSurfaceLum,
        BaseForegroundLuminance: baseFgLum,
        Contrast: {
            OnLightInk: onLightInk,
            OnLightInkLuminance: onLightInkLum,
            OnDarkInk: onDarkInk,
            OnDarkInkLuminance: onDarkInkLum,
            BrandLuminance: brandLum,
        },
    };
}

/**
 * Strictly sanitizes raw untrusted email HTML using an allowlist-based tokenizer & serializer:
 * - Strips `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<style>`, `<svg>`,
 *   `<math>`, `<head>`, `<meta>`, `<base>`, `<link>`, comments, and all `on*` event handlers.
 * - Strips `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, `http:`,
 *   `cid:`, and custom URL schemes.
 * - Strips hidden preheader blocks and 1x1 / open-tracking beacon images.
 * - Resolves WCAG 2.1 AA (`>= 4.5:1`) contrast across both Light and Dark themes, including
 *   explicitly colored newsletter cards without explicit local foreground colors.
 */
export function SanitizeEmailHtml(
    rawHtml: string | null | undefined,
    options?: SanitizeEmailHtmlOptions,
): string {
    if (!rawHtml) return '';
    const html = stripInvisibleSpacers(rawHtml);
    const contrastSetup = buildContrastConfig(options);
    const state: SanitizerCursorState = {
        Stack: [],
        Output: [],
        BaseSurfaceLuminance: contrastSetup.BaseSurfaceLuminance,
        BaseForegroundLuminance: contrastSetup.BaseForegroundLuminance,
        Contrast: contrastSetup.Contrast,
        HiddenDepth: 0,
    };
    let pos = 0;

    while (pos < html.length) {
        const lt = html.indexOf('<', pos);
        if (lt < 0) {
            if (state.HiddenDepth === 0) {
                state.Output.push(escapeHtmlText(decodeHtmlEntities(html.slice(pos))));
            }
            break;
        }
        if (lt > pos && state.HiddenDepth === 0) {
            state.Output.push(escapeHtmlText(decodeHtmlEntities(html.slice(pos, lt))));
        }

        if (html.startsWith('<!--', lt)) {
            const commentEnd = html.indexOf('-->', lt + 4);
            pos = commentEnd < 0 ? html.length : commentEnd + 3;
            continue;
        }
        if (html[lt + 1] === '!' || html[lt + 1] === '?') {
            const declEnd = html.indexOf('>', lt + 2);
            pos = declEnd < 0 ? html.length : declEnd + 1;
            continue;
        }

        const closeIdx = findTagCloseIndex(html, lt + 1);
        const tagMatch =
            closeIdx >= 0
                ? /^(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)([\s\S]*)$/.exec(html.slice(lt + 1, closeIdx))
                : null;
        if (!tagMatch) {
            if (state.HiddenDepth === 0) state.Output.push('&lt;');
            pos = lt + 1;
            continue;
        }

        const isClosing = tagMatch[1] === '/';
        const tagName = tagMatch[2].toLowerCase();
        const rawAttrs = tagMatch[3] ?? '';
        pos = closeIdx + 1;

        if (!isClosing && FORBIDDEN_CONTAINER_TAGS.has(tagName)) {
            const isSelfClosing = rawAttrs.trimEnd().endsWith('/') || VOID_HTML_TAGS.has(tagName);
            if (!isSelfClosing) pos = findMatchingForbiddenClose(html, tagName, pos);
            continue;
        }
        if (isClosing) {
            const popped = popMatchingStackFrame(state.Stack, tagName, state.HiddenDepth);
            state.HiddenDepth = popped.NextDepth;
            if (popped.MatchedEmitted) state.Output.push(`</${tagName}>`);
            continue;
        }
        processOpenTagToken(state, tagName, rawAttrs);
    }

    while (state.Stack.length > 0) {
        const frame = state.Stack.pop();
        if (frame?.Emitted) state.Output.push(`</${frame.Tag}>`);
    }
    return state.Output.join('').trim();
}

/**
 * Returns `true` when sanitized HTML email markup contains at least one visible character
 * or at least one surviving safe `<img>` tag.
 */
export function HasRenderableEmailHtmlContent(sanitizedHtml: string): boolean {
    if (!sanitizedHtml.trim()) return false;
    if (/<img\b/i.test(sanitizedHtml)) return true;
    const textOnly = decodeHtmlEntities(sanitizedHtml.replace(/<[^>]+>/g, ' '))
        .replace(/[\s\u00a0]+/g, '')
        .trim();
    return textOnly.length > 0;
}

/**
 * Positively checks whether a message's normalized and raw channel metadata represent an
 * email channel (excluding Teams, Slack, SMS, In-App, Collaboration, Google Chat, and Other).
 */
export function IsEmailSourceChannel(
    sourceChannelKind?: InboxChannel | null,
    rawSourceChannelKind?: string | null,
): boolean {
    if (sourceChannelKind && NON_EMAIL_CHANNELS.has(sourceChannelKind)) {
        return false;
    }
    const rawTrimmed = (rawSourceChannelKind ?? '').trim();
    if (rawTrimmed.length > 0) {
        return POSITIVE_EMAIL_RAW_CHANNEL_RE.test(rawTrimmed);
    }
    return !sourceChannelKind || sourceChannelKind === 'email' || sourceChannelKind === 'outlook';
}

/**
 * Prepares sanitized HTML for rich email rendering in a single pass, returning the sanitized
 * markup string when the message qualifies for rich HTML email viewing or `null` when it
 * should fall back to clean plain text (`SanitizeInboxMessageBody`).
 */
export function PrepareRenderableEmailHtml(
    bodyHtml: string | null | undefined,
    sourceChannelKind?: InboxChannel | null,
    rawSourceChannelKind?: string | null,
    options?: SanitizeEmailHtmlOptions,
): string | null {
    if (!IsEmailSourceChannel(sourceChannelKind, rawSourceChannelKind)) {
        return null;
    }
    const trimmed = (bodyHtml ?? '').trim();
    if (!trimmed || !RICH_HTML_EMAIL_INDICATOR_RE.test(trimmed)) {
        return null;
    }
    const sanitized = SanitizeEmailHtml(trimmed, options);
    return HasRenderableEmailHtmlContent(sanitized) ? sanitized : null;
}

/**
 * Determines whether a message should be rendered with the rich sandboxed HTML email viewer
 * instead of the plain-text fallback:
 * - Returns `false` for non-email chat channels (Teams, Slack, SMS, In-App, Collaboration, Other/Google Chat).
 * - Returns `false` when `bodyHtml` is absent, plain text, or trivial unformatted text.
 * - Returns `false` when sanitized HTML has no visible text or images (e.g. script/tracker-only).
 */
export function ShouldRenderHtmlEmailBody(
    bodyHtml: string | null | undefined,
    sourceChannelKind?: InboxChannel | null,
    rawSourceChannelKind?: string | null,
): boolean {
    return (
        PrepareRenderableEmailHtml(bodyHtml, sourceChannelKind, rawSourceChannelKind) !== null
    );
}

/**
 * Wraps sanitized email HTML inside a strictly sandboxed HTML5 document with:
 * - Leading strict CSP (`default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';`)
 * - Zero `<script>` tags inside the document
 * - `no-referrer` policy for external images
 * - Responsive typography, tables, blockquotes, links, and `max-width: 100%; height: auto;` images
 * - Theme token alignment (zero hardcoded hex colors)
 */
export function BuildSandboxedEmailHtmlDocument(
    sanitizedBodyHtml: string,
    palette: EmailHtmlPalette,
    isDark: boolean,
): string {
    const colorScheme = isDark ? 'dark' : 'light';
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${EMAIL_SANDBOX_CSP}">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="${colorScheme}">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=3.0">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    overflow-x: hidden;
    background: ${palette.Surface};
    color: ${palette.Ink};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 15px;
    line-height: 1.55;
    -webkit-text-size-adjust: 100%;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  #mj-email-root {
    display: flow-root;
    width: 100%;
    max-width: 100%;
    overflow-x: auto;
    padding: 2px 0 4px 0;
  }
  #mj-email-root > :first-child { margin-top: 0; }
  #mj-email-root > :last-child { margin-bottom: 0; }
  h1, h2, h3, h4, h5, h6 {
    color: inherit;
    line-height: 1.3;
    margin: 14px 0 8px 0;
  }
  h1 { font-size: 21px; }
  h2 { font-size: 18px; }
  h3 { font-size: 16px; }
  p { margin: 0 0 10px 0; }
  a { color: ${palette.Brand}; text-decoration: underline; word-break: break-word; }
  img {
    max-width: 100% !important;
    height: auto !important;
    border: 0;
  }
  table {
    max-width: 100% !important;
    border-collapse: collapse;
  }
  td, th {
    max-width: 100% !important;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  ul, ol { margin: 0 0 10px 0; padding-left: 22px; }
  li { margin: 3px 0; }
  blockquote {
    margin: 10px 0;
    padding: 8px 12px;
    border-left: 3px solid ${palette.Line3};
    background: ${palette.Surface2};
    color: ${palette.Ink2};
    border-radius: 4px;
  }
  hr {
    border: 0;
    border-top: 1px solid ${palette.Line2};
    margin: 14px 0;
  }
  pre, code {
    background: ${palette.Surface2};
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 13px;
  }
  pre { padding: 10px; overflow-x: auto; }
  code { padding: 1px 4px; }
</style>
</head>
<body><div id="mj-email-root">${sanitizedBodyHtml}</div></body>
</html>`;
}

/**
 * Builds the native-injected height reporter script executed via `WebView`'s
 * `injectedJavaScript` prop (outside document CSP so the email document itself
 * enforces `default-src 'none'` with zero allowed document scripts).
 */
export function BuildEmailHeightReporterScript(messageToken: string): string {
    const safeToken = JSON.stringify(messageToken);
    const safeType = JSON.stringify(EMAIL_HEIGHT_MESSAGE_TYPE);
    return `(function(){
  var lastHeight = 0;
  var token = ${safeToken};
  function measureHeight(){
    try {
      var root = document.getElementById('mj-email-root');
      var rootRect = root ? root.getBoundingClientRect().height : 0;
      var rootScroll = root ? root.scrollHeight : 0;
      var bodyScroll = document.body ? document.body.scrollHeight : 0;
      var h = Math.ceil(Math.max(rootRect, rootScroll, root ? 0 : bodyScroll));
      if (h > 0 && Math.abs(h - lastHeight) >= 2 && window.ReactNativeWebView) {
        lastHeight = h;
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: ${safeType}, token: token, height: h }));
      }
    } catch (_) {}
  }
  function bindImages(){
    try {
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length; i++) {
        if (!imgs[i].complete) {
          imgs[i].addEventListener('load', measureHeight, { once: true });
          imgs[i].addEventListener('error', measureHeight, { once: true });
        }
      }
    } catch (_) {}
  }
  bindImages();
  measureHeight();
  window.addEventListener('load', measureHeight);
  if (typeof ResizeObserver !== 'undefined') {
    var target = document.getElementById('mj-email-root') || document.documentElement;
    if (target) {
      new ResizeObserver(measureHeight).observe(target);
    }
  }
  setTimeout(measureHeight, 50);
  setTimeout(measureHeight, 250);
  setTimeout(measureHeight, 800);
})(); true;`;
}

/**
 * Parses and validates an auto-height message emitted by {@link BuildEmailHeightReporterScript}.
 * Returns a clamped height in pixels (`MIN_EMAIL_WEBVIEW_HEIGHT..MAX_EMAIL_WEBVIEW_HEIGHT`)
 * along with whether internal scrolling should activate, or `null` for malformed/untrusted payloads.
 */
export function ParseEmailHeightMessage(
    rawData: string,
    expectedToken?: string,
): { readonly Height: number; readonly IsCapped: boolean } | null {
    if (!rawData || typeof rawData !== 'string') return null;
    try {
        const parsed: unknown = JSON.parse(rawData);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const msg = parsed as Record<string, unknown>;
        if (msg['type'] !== EMAIL_HEIGHT_MESSAGE_TYPE) return null;
        if (expectedToken !== undefined && msg['token'] !== expectedToken) return null;
        const rawHeight = msg['height'];
        if (typeof rawHeight !== 'number' || !Number.isFinite(rawHeight) || rawHeight <= 0) {
            return null;
        }
        const desired = Math.max(MIN_EMAIL_WEBVIEW_HEIGHT, Math.ceil(rawHeight) + EMAIL_HEIGHT_BUFFER_PX);
        const isCapped = desired > MAX_EMAIL_WEBVIEW_HEIGHT;
        return {
            Height: isCapped ? MAX_EMAIL_WEBVIEW_HEIGHT : desired,
            IsCapped: isCapped,
        };
    } catch {
        return null;
    }
}

/**
 * Evaluates a WebView navigation request for an email body:
 * - Allows ONLY `about:blank` initial document load inside the WebView.
 * - Opens `https:` and `mailto:` links externally via `Linking.openURL` for top-frame
 *   navigations (requiring `NavigationType === 'click'` on iOS; Android reports `'other'`
 *   in `shouldOverrideUrlLoading`, while script/meta redirects are already blocked by CSP).
 * - Blocks all other schemes (`http:`, `javascript:`, `data:`, `file:`, `blob:`, `tel:`, custom schemes)
 *   and all subframe navigations.
 */
export function EvaluateEmailWebViewNavigation(
    request: EmailWebViewNavigationRequest,
    platformOS: string = 'ios',
): 'allow' | 'open-external' | 'block' {
    const url = (request.Url ?? '').trim();
    if (url === 'about:blank' || url.startsWith('about:blank#')) {
        return 'allow';
    }
    if (request.IsTopFrame === false) {
        return 'block';
    }
    if (!IsSafeExternalEmailUrl(url)) {
        return 'block';
    }
    if (platformOS === 'ios' && request.NavigationType !== 'click') {
        return 'block';
    }
    return 'open-external';
}
