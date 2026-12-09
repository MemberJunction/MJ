import DOMPurify from 'dompurify';

/**
 * Strict tag allowlist for Level 2 agent-authored realtime HTML cards.
 * Deliberately excludes `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`,
 * `<form>`, `<input>`, `<textarea>`, `<select>`, `<img>`, `<svg>`, `<video>`,
 * `<audio>`, `<link>`, `<meta>`, `<base>`, `<foreignObject>`, and `<a>` so Level 2
 * cards cannot execute scripts, exfiltrate data via external fetches, render spoofed
 * forms, or navigate arbitrarily outside validated `ProposedActions[]`.
 */
export const REALTIME_CARD_ALLOWED_TAGS: readonly string[] = [
    'div',
    'span',
    'p',
    'h1',
    'h2',
    'h3',
    'h4',
    'ul',
    'ol',
    'li',
    'strong',
    'em',
    'b',
    'i',
    'code',
    'pre',
    'br',
    'hr',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'dl',
    'dt',
    'dd',
    'blockquote',
    'small',
    'sup',
    'sub',
    'button',
];

/**
 * Explicit tag denylist whose contents are also removed (prevents `<style>` or `<script>`
 * text nodes from leaking into card prose when `KEEP_CONTENT` is enabled).
 */
export const REALTIME_CARD_FORBIDDEN_TAGS: readonly string[] = [
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'form',
    'input',
    'textarea',
    'select',
    'img',
    'svg',
    'video',
    'audio',
    'link',
    'meta',
    'base',
    'foreignobject',
    'math',
    'template',
    'noscript',
];

/**
 * Strict attribute allowlist for Level 2 agent-authored realtime HTML cards.
 * Zero `on*` handlers, zero `src`/`href`/`action`/`formaction`/`srcdoc`.
 */
export const REALTIME_CARD_ALLOWED_ATTR: readonly string[] = [
    'class',
    'style',
    'title',
    'role',
    'aria-label',
    'data-mj-action-id',
    'data-mj-variant',
    'colspan',
    'rowspan',
];

/** Strict pattern for MemberJunction semantic CSS custom property references (`var(--mj-...)`). */
const MJ_CSS_VAR_RE = /^var\(\s*--mj-[a-z0-9-]+\s*\)$/i;

/** Pattern matching any `var(...)` call inside a compound CSS declaration value. */
const ANY_VAR_CALL_RE = /var\([^)]*\)/gi;

/** Pattern detecting dangerous CSS functions, protocols, directives, or escape sequences. */
const FORBIDDEN_CSS_VALUE_RE =
    /(?:url\s*\(|expression\s*\(|@import|-moz-binding|behavior\s*:|https?:\/\/|data:|javascript:|vbscript:|\\)/i;

/** Pattern detecting raw CSS color literals (`#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `oklch()`, `oklab()`, `lab()`, `lch()`, `color()`). */
const RAW_COLOR_LITERAL_RE =
    /(?:#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color|color-mix)\s*\()/i;

/** Safe color-property keywords allowed alongside `var(--mj-*)`. */
const SAFE_COLOR_KEYWORDS = new Set<string>(['transparent', 'inherit', 'currentcolor', 'none']);

/** Pure color properties that ONLY accept `var(--mj-*)` or {@link SAFE_COLOR_KEYWORDS}. */
const STRICT_COLOR_PROPERTIES = new Set<string>([
    'color',
    'background',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
]);

/** Border/outline shorthands that may combine width + style + MJ token color. */
const BORDER_SHORTHAND_PROPERTIES = new Set<string>([
    'border',
    'border-top',
    'border-right',
    'border-bottom',
    'border-left',
    'outline',
]);

/** Safe border styles allowed inside border/outline declarations. */
const SAFE_BORDER_STYLES = new Set<string>(['none', 'solid', 'dashed', 'dotted', 'double']);

/** Safe `display` values (no `fixed`/`sticky` positioning, no exotic layout escapes). */
const SAFE_DISPLAY_VALUES = new Set<string>([
    'block',
    'inline',
    'inline-block',
    'flex',
    'inline-flex',
    'grid',
    'inline-grid',
    'table',
    'table-row',
    'table-cell',
    'none',
    'contents',
]);

/** Safe CSS length / percentage / numeric / keyword token for layout, spacing, and typography. */
const SAFE_LENGTH_OR_NUMBER_RE = /^(?:0|-?\d+(?:\.\d+)?(?:px|rem|em|%|ch|vh|vw|fr)?|auto|inherit|normal|none|min-content|max-content|fit-content)$/i;

/** Allowlist of safe non-color layout, spacing, and typography CSS properties. */
const ALLOWED_LAYOUT_PROPERTIES = new Set<string>([
    'display',
    'flex',
    'flex-direction',
    'flex-wrap',
    'flex-grow',
    'flex-shrink',
    'flex-basis',
    'align-items',
    'align-self',
    'align-content',
    'justify-content',
    'justify-items',
    'justify-self',
    'grid-template-columns',
    'grid-template-rows',
    'grid-column',
    'grid-row',
    'grid-auto-flow',
    'gap',
    'row-gap',
    'column-gap',
    'padding',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'width',
    'min-width',
    'max-width',
    'height',
    'min-height',
    'max-height',
    'box-sizing',
    'border-width',
    'border-style',
    'border-radius',
    'border-collapse',
    'font-size',
    'font-weight',
    'font-style',
    'line-height',
    'letter-spacing',
    'text-align',
    'text-transform',
    'text-decoration',
    'white-space',
    'word-break',
    'overflow-wrap',
    'text-overflow',
    'overflow',
    'overflow-x',
    'overflow-y',
    'opacity',
    'vertical-align',
]);

/** Safe keyword vocabulary for non-length layout/typography properties. */
const SAFE_LAYOUT_KEYWORDS = new Set<string>([
    'row',
    'row-reverse',
    'column',
    'column-reverse',
    'wrap',
    'nowrap',
    'wrap-reverse',
    'flex-start',
    'flex-end',
    'center',
    'stretch',
    'baseline',
    'space-between',
    'space-around',
    'space-evenly',
    'start',
    'end',
    'left',
    'right',
    'justify',
    'top',
    'middle',
    'bottom',
    'border-box',
    'content-box',
    'collapse',
    'separate',
    'bold',
    'bolder',
    'lighter',
    'italic',
    'oblique',
    'uppercase',
    'lowercase',
    'capitalize',
    'underline',
    'line-through',
    'pre',
    'pre-wrap',
    'pre-line',
    'break-word',
    'break-all',
    'anywhere',
    'ellipsis',
    'clip',
    'hidden',
    'visible',
    'scroll',
    'dense',
    'span',
]);

/** Splits a CSS value by whitespace while keeping parenthesized expressions (`var(...)`, `repeat(...)`) intact. */
function tokenizeCssValue(value: string): string[] {
    const tokens: string[] = [];
    let current = '';
    let depth = 0;
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch === '(') {
            depth++;
            current += ch;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
            current += ch;
        } else if (/\s/.test(ch) && depth === 0) {
            if (current.length > 0) {
                tokens.push(current);
                current = '';
            }
        } else {
            current += ch;
        }
    }
    if (current.length > 0) {
        tokens.push(current);
    }
    return tokens;
}

/** Verifies that every `var(...)` in `value` references exclusively `--mj-*` tokens. */
function allVarsAreMjTokens(value: string): boolean {
    const matches = value.match(ANY_VAR_CALL_RE);
    if (!matches) {
        return true;
    }
    return matches.every((token) => MJ_CSS_VAR_RE.test(token));
}

/** Checks whether a single token is a valid MJ CSS token color or safe color keyword. */
function isAllowedColorToken(token: string): boolean {
    const lower = token.trim().toLowerCase();
    return SAFE_COLOR_KEYWORDS.has(lower) || MJ_CSS_VAR_RE.test(token.trim());
}

/** Validates a border/outline shorthand (`1px solid var(--mj-border-default)` or `none`). */
function isAllowedBorderShorthand(value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value)) {
        return false;
    }
    const tokens = tokenizeCssValue(value);
    if (tokens.length === 0 || tokens.length > 3) {
        return false;
    }
    return tokens.every((token) => {
        const lower = token.toLowerCase();
        return (
            SAFE_BORDER_STYLES.has(lower) ||
            SAFE_LENGTH_OR_NUMBER_RE.test(token) ||
            isAllowedColorToken(token)
        );
    });
}

/** Validates a `box-shadow` value: allows `none`, or lengths + optional `inset` + `var(--mj-*)`/`transparent`. */
function isAllowedBoxShadow(value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value)) {
        return false;
    }
    const lower = value.trim().toLowerCase();
    if (lower === 'none' || lower === 'inherit') {
        return true;
    }
    const layers = value.split(',');
    for (const layer of layers) {
        const tokens = tokenizeCssValue(layer.trim());
        if (tokens.length === 0) {
            return false;
        }
        const allValid = tokens.every((token) => {
            const t = token.toLowerCase();
            return t === 'inset' || SAFE_LENGTH_OR_NUMBER_RE.test(token) || isAllowedColorToken(token);
        });
        if (!allValid) {
            return false;
        }
    }
    return true;
}

/** Validates a layout/spacing/typography value (allows safe lengths, keywords, `--mj-*` vars, and `repeat(...)`/`minmax(...)`). */
function isAllowedLayoutValue(prop: string, value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value) || !allVarsAreMjTokens(value)) {
        return false;
    }
    const trimmed = value.trim();
    if (prop === 'display') {
        return SAFE_DISPLAY_VALUES.has(trimmed.toLowerCase());
    }
    if (prop === 'border-style') {
        return tokenizeCssValue(trimmed).every((t) => SAFE_BORDER_STYLES.has(t.toLowerCase()));
    }
    const tokens = tokenizeCssValue(trimmed);
    if (tokens.length === 0) {
        return false;
    }
    return tokens.every((token) => {
        const lower = token.toLowerCase();
        if (
            SAFE_LENGTH_OR_NUMBER_RE.test(token) ||
            SAFE_LAYOUT_KEYWORDS.has(lower) ||
            MJ_CSS_VAR_RE.test(token) ||
            token === '/'
        ) {
            return true;
        }
        if (/^(?:repeat|minmax)\(\s*[0-9a-z.,%\s/-]+\s*\)$/i.test(token)) {
            return !RAW_COLOR_LITERAL_RE.test(token) && !FORBIDDEN_CSS_VALUE_RE.test(token);
        }
        return false;
    });
}

/** Validates a single CSS `property: value` declaration against the strict MJ-token-only policy. */
function isAllowedStyleDeclaration(prop: string, rawValue: string): boolean {
    // Strip CSS comments first so `u/*x*/rl(...)` cannot evade pattern checks.
    const value = rawValue.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (value.length === 0 || FORBIDDEN_CSS_VALUE_RE.test(value)) {
        return false;
    }
    if (!allVarsAreMjTokens(value)) {
        return false;
    }
    if (STRICT_COLOR_PROPERTIES.has(prop)) {
        return isAllowedColorToken(value);
    }
    if (BORDER_SHORTHAND_PROPERTIES.has(prop)) {
        return isAllowedBorderShorthand(value);
    }
    if (prop === 'box-shadow') {
        return isAllowedBoxShadow(value);
    }
    if (ALLOWED_LAYOUT_PROPERTIES.has(prop)) {
        return isAllowedLayoutValue(prop, value);
    }
    return false;
}

/**
 * Sanitizes an inline `style` attribute value for Level 2 realtime HTML cards:
 * - Hard-rejects `url(...)`, `expression(...)`, `@import`, `-moz-binding`, `position`, `z-index`,
 *   backslash escapes, and `http:`/`https:`/`data:`/`javascript:`/`vbscript:` schemes.
 * - Restricts color properties strictly to `var(--mj-[a-z0-9-]+)` or safe keywords (`transparent`,
 *   `inherit`, `currentColor`, `none`), stripping raw `#hex`, `rgb()`, `hsl()`, and named colors.
 * - Allowlists safe layout, spacing, and typography properties.
 */
export function SanitizeRealtimeCardStyleValue(styleText: string | null | undefined): string {
    if (typeof styleText !== 'string' || styleText.trim().length === 0) {
        return '';
    }
    const cleanText = styleText.replace(/\/\*[\s\S]*?\*\//g, '');
    const declarations = cleanText.split(';');
    const kept: string[] = [];
    for (const rawDecl of declarations) {
        const trimmed = rawDecl.trim();
        if (trimmed.length === 0) {
            continue;
        }
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx <= 0) {
            continue;
        }
        const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
        // Strip `!important` rather than letting agent HTML escalate specificity.
        const val = trimmed
            .slice(colonIdx + 1)
            .replace(/!\s*important\b/gi, '')
            .trim();
        if (isAllowedStyleDeclaration(prop, val)) {
            kept.push(`${prop}: ${val}`);
        }
    }
    return kept.join('; ');
}

/**
 * Strictly sanitizes Level 2 agent-authored HTML cards using DOMPurify with a narrow
 * tag/attribute allowlist and a CSS-token-only `uponSanitizeAttribute` guard.
 *
 * Guarantees:
 * - Zero scripts, styles, iframes, objects, embeds, forms, inputs, images, SVGs, or media elements.
 * - Zero `on*` handlers, zero `src`/`href`/`action`/`formaction`, zero external URLs or fonts.
 * - Inline `style` declarations are filtered through {@link SanitizeRealtimeCardStyleValue}.
 * - Only explicitly allowlisted `data-mj-action-id` and `data-mj-variant` data attributes survive.
 *
 * @param raw Raw HTML string from a Level 2 card (`null`/`undefined` → `''`).
 * @returns Sanitized HTML safe for `[innerHTML]` via `bypassSecurityTrustHtml`.
 */
export function SanitizeRealtimeCardHtml(raw: string | null | undefined): string {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return '';
    }

    const hook = (_node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }): void => {
        const attrName = data.attrName.toLowerCase();
        if (attrName === 'style') {
            const sanitizedStyle = SanitizeRealtimeCardStyleValue(data.attrValue);
            if (sanitizedStyle.length === 0) {
                data.keepAttr = false;
            } else {
                data.attrValue = sanitizedStyle;
            }
            return;
        }
        if (attrName === 'data-mj-action-id' || attrName === 'data-mj-variant') {
            const cleaned = data.attrValue.trim();
            if (cleaned.length === 0 || !/^[a-zA-Z0-9_.:-]+$/.test(cleaned)) {
                data.keepAttr = false;
            } else {
                data.attrValue = cleaned;
            }
        }
    };

    DOMPurify.addHook('uponSanitizeAttribute', hook);
    try {
        return DOMPurify.sanitize(raw, {
            ALLOWED_TAGS: [...REALTIME_CARD_ALLOWED_TAGS],
            FORBID_TAGS: [...REALTIME_CARD_FORBIDDEN_TAGS],
            ALLOWED_ATTR: [...REALTIME_CARD_ALLOWED_ATTR],
            ALLOW_DATA_ATTR: false,
            ALLOW_ARIA_ATTR: false,
            ALLOW_UNKNOWN_PROTOCOLS: false,
            KEEP_CONTENT: true,
        });
    } finally {
        DOMPurify.removeHook('uponSanitizeAttribute', hook);
    }
}
