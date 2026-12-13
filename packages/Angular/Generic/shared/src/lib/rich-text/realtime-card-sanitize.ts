import DOMPurify from 'dompurify';

/**
 * Strict tag allowlist for Level 2 agent-authored realtime HTML cards.
 * Permits semantic HTML plus safe geometric inline `<svg>` visuals while strictly excluding
 * `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<input>`, `<textarea>`,
 * `<select>`, `<img>`, `<video>`, `<audio>`, `<link>`, `<meta>`, `<base>`, `<foreignObject>`,
 * `<use>`, `<image>`, `<set>`, `<animate*>`, and `<a>` so Level 2 cards cannot execute scripts,
 * exfiltrate data via external fetches, render spoofed forms, or navigate arbitrarily outside
 * validated `ProposedActions[]`.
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
    'svg',
    'g',
    'path',
    'circle',
    'ellipse',
    'rect',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'defs',
    'lineargradient',
    'radialgradient',
    'stop',
];

/**
 * Explicit tag denylist whose contents are also removed (prevents `<style>`, `<script>`, or
 * `<foreignObject>` text nodes from leaking into card prose when `KEEP_CONTENT` is enabled).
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
    'video',
    'audio',
    'link',
    'meta',
    'base',
    'foreignobject',
    'math',
    'template',
    'noscript',
    'a',
    'use',
    'image',
    'set',
    'animate',
    'animatemotion',
    'animatetransform',
    'mpath',
    'discard',
    'feimage',
];

/**
 * Strict attribute allowlist for Level 2 agent-authored realtime HTML cards and safe inline SVGs.
 * Zero `on*` handlers, zero `src`/`href`/`xlink:href`/`action`/`formaction`/`srcdoc`.
 */
export const REALTIME_CARD_ALLOWED_ATTR: readonly string[] = [
    'class',
    'style',
    'title',
    'role',
    'aria-label',
    'aria-hidden',
    'data-mj-action-id',
    'data-mj-variant',
    'colspan',
    'rowspan',
    'viewbox',
    'width',
    'height',
    'd',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'points',
    'fill',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'opacity',
    'fill-opacity',
    'stroke-opacity',
    'offset',
    'stop-color',
    'stop-opacity',
    'transform',
    'text-anchor',
    'font-size',
    'font-weight',
    'preserveaspectratio',
];

/** Explicitly forbidden navigation/external-fetch attributes (defense-in-depth alongside allowlist). */
const REALTIME_CARD_FORBIDDEN_ATTR: readonly string[] = [
    'href',
    'xlink:href',
    'src',
    'action',
    'formaction',
    'srcdoc',
];

/** Maximum recursion depth for nested CSS functions (`var()`, `color-mix()`, `repeat()`/`minmax()`). */
const MAX_CSS_NESTING_DEPTH = 4;

/** Strict pattern for MemberJunction CSS custom property identifiers (`--mj-...`). */
const MJ_CUSTOM_PROP_RE = /^--mj-[a-z0-9-]+$/i;

/** Pattern detecting dangerous CSS functions, protocols, directives, or escape sequences. */
const FORBIDDEN_CSS_VALUE_RE =
    /(?:url\s*\(|expression\s*\(|@import|-moz-binding|behavior\s*:|https?:\/\/|data:|javascript:|vbscript:|\\)/i;

/** Pattern detecting raw CSS color literals (`#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `hwb()`, `oklch()`, `oklab()`, `lab()`, `lch()`, `color()`). */
const RAW_COLOR_LITERAL_RE =
    /(?:#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color(?!-mix))\s*\()/i;

/** Safe color-property keywords allowed alongside `var(--mj-*)`. */
const SAFE_COLOR_KEYWORDS = new Set<string>(['transparent', 'inherit', 'currentcolor', 'none']);

/** Safe color keywords allowed as operands inside `color-mix()` and gradients. */
const SAFE_MIX_COLOR_KEYWORDS = new Set<string>(['transparent', 'currentcolor']);

/** Safe percentage token (0% - 100%) for `color-mix()` operands. */
const SAFE_MIX_PERCENT_RE = /^(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)%$/;

/** Safe gradient color-stop position token (percentage or length). */
const SAFE_STOP_POSITION_RE = /^-?\d+(?:\.\d+)?(?:%|px|rem|em)$/i;

/** Safe `linear-gradient()` angle token (`deg`, `rad`, `grad`, `turn`). */
const SAFE_GRADIENT_ANGLE_RE = /^-?\d+(?:\.\d+)?(?:deg|rad|grad|turn)$/i;

/** Safe `linear-gradient()` directional prelude (`to right`, `to bottom left`, etc.). */
const SAFE_LINEAR_DIRECTION_RE = /^to\s+(?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?$/i;

/** Safe keywords inside a `radial-gradient()` shape/size/position prelude. */
const SAFE_RADIAL_PRELUDE_KEYWORDS = new Set<string>([
    'circle',
    'ellipse',
    'closest-side',
    'closest-corner',
    'farthest-side',
    'farthest-corner',
    'at',
    'top',
    'bottom',
    'left',
    'right',
    'center',
]);

/** Pure color properties that accept `var(--mj-*)`, `color-mix(in srgb, ...)`, or safe color keywords. */
const STRICT_COLOR_PROPERTIES = new Set<string>([
    'color',
    'background-color',
    'border-color',
    'border-top-color',
    'border-right-color',
    'border-bottom-color',
    'border-left-color',
    'outline-color',
    'fill',
    'stroke',
]);

/** Border/outline shorthands that may combine width + style + tokenized color. */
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
const SAFE_LENGTH_OR_NUMBER_RE =
    /^(?:0|-?\d+(?:\.\d+)?(?:px|rem|em|%|ch|vh|vw|fr)?|auto|inherit|normal|none|min-content|max-content|fit-content)$/i;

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

/** SVG color presentation attributes restricted strictly to `var(--mj-*)`, `none`, `currentColor`, or `transparent`. */
const SVG_COLOR_ATTRS = new Set<string>(['fill', 'stroke', 'stop-color']);

/** SVG numeric / length presentation attributes. */
const SVG_NUMERIC_OR_LENGTH_ATTRS = new Set<string>([
    'width',
    'height',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'stroke-width',
    'opacity',
    'fill-opacity',
    'stroke-opacity',
    'offset',
    'stop-opacity',
    'font-size',
]);

const SAFE_SVG_VIEWBOX_RE =
    /^\s*-?\d+(?:\.\d+)?(?:\s+|,\s*)-?\d+(?:\.\d+)?(?:\s+|,\s*)\d+(?:\.\d+)?(?:\s+|,\s*)\d+(?:\.\d+)?\s*$/;
const SAFE_SVG_PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\sEe]+$/;
const SAFE_SVG_POINTS_RE = /^[0-9.,+\-\sEe]+$/;
const SAFE_SVG_TRANSFORM_RE =
    /^(?:\s*(?:translate|scale|rotate|skewX|skewY|matrix)\(\s*[-+0-9.,\s]+\s*\)\s*)+$/i;
const SAFE_SVG_PRESERVE_ASPECT_RE = /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?:\s+(?:meet|slice))?)$/i;
const SAFE_SVG_DASHARRAY_RE = /^(?:none|[0-9.,%\s]+)$/i;
const SAFE_SVG_LINECAP = new Set<string>(['butt', 'round', 'square']);
const SAFE_SVG_LINEJOIN = new Set<string>(['miter', 'round', 'bevel', 'arcs', 'miter-clip']);
const SAFE_SVG_TEXT_ANCHOR = new Set<string>(['start', 'middle', 'end']);
const SAFE_SVG_FONT_WEIGHT_RE = /^(?:normal|bold|bolder|lighter|[1-9]00)$/i;

/** Returns `true` iff parentheses in `value` are properly balanced. */
function hasBalancedParens(value: string): boolean {
    let depth = 0;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === '(') {
            depth++;
        } else if (value[i] === ')') {
            depth--;
            if (depth < 0) {
                return false;
            }
        }
    }
    return depth === 0;
}

/** Parses a top-level CSS function call `name(inner)` with balanced parentheses. */
function parseFunctionCall(expr: string): { Name: string; Inner: string } | null {
    const trimmed = expr.trim();
    const openIdx = trimmed.indexOf('(');
    if (openIdx <= 0 || !trimmed.endsWith(')')) {
        return null;
    }
    const name = trimmed.slice(0, openIdx).trim().toLowerCase();
    if (!/^[a-z-]+$/.test(name)) {
        return null;
    }
    let depth = 0;
    for (let i = openIdx; i < trimmed.length; i++) {
        if (trimmed[i] === '(') {
            depth++;
        } else if (trimmed[i] === ')') {
            depth--;
            if (depth === 0 && i !== trimmed.length - 1) {
                return null;
            }
            if (depth < 0) {
                return null;
            }
        }
    }
    if (depth !== 0) {
        return null;
    }
    return { Name: name, Inner: trimmed.slice(openIdx + 1, -1).trim() };
}

/** Splits a CSS argument list by top-level commas (outside nested parentheses). */
function splitTopLevelComma(input: string): string[] {
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '(') {
            depth++;
            current += ch;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
            current += ch;
        } else if (ch === ',' && depth === 0) {
            parts.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim().length > 0 || parts.length > 0) {
        parts.push(current.trim());
    }
    return parts;
}

/** Splits a CSS value by whitespace while keeping parenthesized expressions (`var(...)`, `color-mix(...)`, `repeat(...)`) intact. */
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

/**
 * Validates `var(--mj-...)` with an optional safe fallback (`var(--mj-a, var(--mj-b))`,
 * `var(--mj-a, transparent)`, or on layout properties a safe length/number fallback).
 */
function isAllowedMjVar(token: string, allowLengthFallback = false, depth = 0): boolean {
    if (depth > MAX_CSS_NESTING_DEPTH) {
        return false;
    }
    const call = parseFunctionCall(token);
    if (!call || call.Name !== 'var') {
        return false;
    }
    const args = splitTopLevelComma(call.Inner);
    if (args.length < 1 || args.length > 2) {
        return false;
    }
    if (!MJ_CUSTOM_PROP_RE.test(args[0])) {
        return false;
    }
    if (args.length === 1) {
        return true;
    }
    const fallback = args[1];
    if (fallback.length === 0) {
        return false;
    }
    if (isAllowedMjVar(fallback, allowLengthFallback, depth + 1)) {
        return true;
    }
    if (SAFE_COLOR_KEYWORDS.has(fallback.toLowerCase())) {
        return true;
    }
    return allowLengthFallback && SAFE_LENGTH_OR_NUMBER_RE.test(fallback);
}

/** Extracts and validates every `var(...)` call (including nested fallbacks) inside a CSS value. */
function allVarsAreMjTokens(value: string, allowLengthFallback = false): boolean {
    if (!hasBalancedParens(value)) {
        return false;
    }
    const lower = value.toLowerCase();
    let idx = 0;
    while (idx < lower.length) {
        const matchIdx = lower.indexOf('var(', idx);
        if (matchIdx < 0) {
            break;
        }
        // Ignore identifiers ending in `var(` such as `myvar(`.
        if (matchIdx > 0 && /[a-z0-9_-]/.test(lower[matchIdx - 1])) {
            idx = matchIdx + 4;
            continue;
        }
        let depth = 0;
        let endIdx = -1;
        for (let i = matchIdx + 3; i < value.length; i++) {
            if (value[i] === '(') {
                depth++;
            } else if (value[i] === ')') {
                depth--;
                if (depth === 0) {
                    endIdx = i;
                    break;
                }
            }
        }
        if (endIdx < 0) {
            return false;
        }
        const span = value.slice(matchIdx, endIdx + 1);
        if (!isAllowedMjVar(span, allowLengthFallback)) {
            return false;
        }
        idx = endIdx + 1;
    }
    return true;
}

/** Checks whether a color-mix operand token is a safe `--mj-*` var, safe keyword, or nested `color-mix()`. */
function isAllowedColorMixBaseColor(token: string, depth: number): boolean {
    const lower = token.trim().toLowerCase();
    return (
        SAFE_MIX_COLOR_KEYWORDS.has(lower) ||
        isAllowedMjVar(token, false, depth + 1) ||
        isAllowedColorMix(token, depth + 1)
    );
}

/** Validates one operand inside `color-mix(in srgb, op1, op2)` (color + optional percentage). */
function isAllowedColorMixOperand(operand: string, depth: number): boolean {
    const parts = tokenizeCssValue(operand);
    if (parts.length === 1) {
        return isAllowedColorMixBaseColor(parts[0], depth);
    }
    if (parts.length === 2) {
        return (
            (isAllowedColorMixBaseColor(parts[0], depth) && SAFE_MIX_PERCENT_RE.test(parts[1])) ||
            (SAFE_MIX_PERCENT_RE.test(parts[0]) && isAllowedColorMixBaseColor(parts[1], depth))
        );
    }
    return false;
}

/** Validates `color-mix(in srgb, ...)` where every operand uses `var(--mj-...)` or safe keywords + percentages. */
function isAllowedColorMix(token: string, depth = 0): boolean {
    if (depth > MAX_CSS_NESTING_DEPTH) {
        return false;
    }
    const call = parseFunctionCall(token);
    if (!call || call.Name !== 'color-mix') {
        return false;
    }
    const args = splitTopLevelComma(call.Inner);
    if (args.length !== 3) {
        return false;
    }
    const space = args[0].replace(/\s+/g, ' ').toLowerCase();
    if (space !== 'in srgb' && space !== 'in srgb-linear') {
        return false;
    }
    return isAllowedColorMixOperand(args[1], depth) && isAllowedColorMixOperand(args[2], depth);
}

/** Checks whether a single token is a valid MJ token color, `color-mix()`, or safe color keyword. */
function isAllowedColorExpression(token: string): boolean {
    const trimmed = token.trim();
    const lower = trimmed.toLowerCase();
    return SAFE_COLOR_KEYWORDS.has(lower) || isAllowedMjVar(trimmed, false) || isAllowedColorMix(trimmed);
}

/** Checks whether a prelude argument is a safe `radial-gradient()` shape/size/position specification. */
function isSafeRadialPrelude(arg: string): boolean {
    const parts = tokenizeCssValue(arg);
    if (parts.length === 0) {
        return false;
    }
    return parts.every((part) => {
        const lower = part.toLowerCase();
        return SAFE_RADIAL_PRELUDE_KEYWORDS.has(lower) || SAFE_LENGTH_OR_NUMBER_RE.test(part);
    });
}

/** Validates a single gradient color stop (`var(--mj-...) [pos [pos]]` or `color-mix(...) [pos]` or `transparent [pos]`). */
function isAllowedGradientStop(stop: string): boolean {
    const parts = tokenizeCssValue(stop);
    if (parts.length < 1 || parts.length > 3) {
        return false;
    }
    const colorPart = parts[0];
    const colorLower = colorPart.toLowerCase();
    const validColor =
        SAFE_MIX_COLOR_KEYWORDS.has(colorLower) || isAllowedMjVar(colorPart, false) || isAllowedColorMix(colorPart);
    if (!validColor) {
        return false;
    }
    return parts.slice(1).every((pos) => SAFE_STOP_POSITION_RE.test(pos));
}

/** Validates `linear-gradient(...)` or `radial-gradient(...)` with strictly tokenized color stops. */
function isAllowedGradient(value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value) || FORBIDDEN_CSS_VALUE_RE.test(value)) {
        return false;
    }
    const call = parseFunctionCall(value);
    if (!call || (call.Name !== 'linear-gradient' && call.Name !== 'radial-gradient')) {
        return false;
    }
    const args = splitTopLevelComma(call.Inner);
    if (args.length < 2) {
        return false;
    }
    const first = args[0];
    const isLinearPrelude =
        call.Name === 'linear-gradient' &&
        (SAFE_GRADIENT_ANGLE_RE.test(first) || SAFE_LINEAR_DIRECTION_RE.test(first));
    const isRadialPrelude =
        call.Name === 'radial-gradient' && !isAllowedGradientStop(first) && isSafeRadialPrelude(first);
    const stops = isLinearPrelude || isRadialPrelude ? args.slice(1) : args;
    if (stops.length < 2) {
        return false;
    }
    return stops.every((stop) => isAllowedGradientStop(stop));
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
            isAllowedColorExpression(token)
        );
    });
}

/** Validates a `box-shadow` value: allows `none`, or lengths + optional `inset` + `var(--mj-*)`/`color-mix(...)`/`transparent`. */
function isAllowedBoxShadow(value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value)) {
        return false;
    }
    const lower = value.trim().toLowerCase();
    if (lower === 'none' || lower === 'inherit') {
        return true;
    }
    const layers = splitTopLevelComma(value);
    if (layers.length === 0) {
        return false;
    }
    for (const layer of layers) {
        const tokens = tokenizeCssValue(layer);
        if (tokens.length === 0) {
            return false;
        }
        const allValid = tokens.every((token) => {
            const t = token.toLowerCase();
            return t === 'inset' || SAFE_LENGTH_OR_NUMBER_RE.test(token) || isAllowedColorExpression(token);
        });
        if (!allValid) {
            return false;
        }
    }
    return true;
}

/** Validates a grid track token (`1fr`, `minmax(120px, 1fr)`, `repeat(3, 1fr)`, `repeat(auto-fit, minmax(120px, 1fr))`). */
function isAllowedGridTrackToken(token: string, depth = 0): boolean {
    if (depth > MAX_CSS_NESTING_DEPTH) {
        return false;
    }
    if (SAFE_LENGTH_OR_NUMBER_RE.test(token) || isAllowedMjVar(token, true, depth + 1)) {
        return true;
    }
    const call = parseFunctionCall(token);
    if (!call) {
        return false;
    }
    if (call.Name === 'minmax') {
        const args = splitTopLevelComma(call.Inner);
        return args.length === 2 && args.every((arg) => SAFE_LENGTH_OR_NUMBER_RE.test(arg) || isAllowedMjVar(arg, true, depth + 1));
    }
    if (call.Name === 'fit-content') {
        return SAFE_LENGTH_OR_NUMBER_RE.test(call.Inner);
    }
    if (call.Name === 'repeat') {
        const args = splitTopLevelComma(call.Inner);
        if (args.length !== 2) {
            return false;
        }
        if (!/^(?:[1-9]\d?|auto-fill|auto-fit)$/i.test(args[0])) {
            return false;
        }
        const tracks = tokenizeCssValue(args[1]);
        return tracks.length > 0 && tracks.every((track) => isAllowedGridTrackToken(track, depth + 1));
    }
    return false;
}

/** Validates a layout/spacing/typography value (allows safe lengths, keywords, `--mj-*` vars, and `repeat(...)`/`minmax(...)`). */
function isAllowedLayoutValue(prop: string, value: string): boolean {
    if (RAW_COLOR_LITERAL_RE.test(value) || !allVarsAreMjTokens(value, true)) {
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
    if (prop === 'grid-template-columns' || prop === 'grid-template-rows') {
        return tokens.every((token) => token.toLowerCase() === 'subgrid' || isAllowedGridTrackToken(token));
    }
    return tokens.every((token) => {
        const lower = token.toLowerCase();
        return (
            SAFE_LENGTH_OR_NUMBER_RE.test(token) ||
            SAFE_LAYOUT_KEYWORDS.has(lower) ||
            isAllowedMjVar(token, true) ||
            token === '/'
        );
    });
}

/** Validates a single CSS `property: value` declaration against the strict MJ-token-only policy. */
function isAllowedStyleDeclaration(prop: string, rawValue: string): boolean {
    // Strip CSS comments first so `u/*x*/rl(...)` cannot evade pattern checks.
    const value = rawValue.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (value.length === 0 || FORBIDDEN_CSS_VALUE_RE.test(value) || !hasBalancedParens(value)) {
        return false;
    }
    const allowLengthVarFallback = ALLOWED_LAYOUT_PROPERTIES.has(prop);
    if (!allVarsAreMjTokens(value, allowLengthVarFallback)) {
        return false;
    }
    if (prop === 'background-image') {
        const lower = value.toLowerCase();
        return lower === 'none' || lower === 'inherit' || isAllowedGradient(value);
    }
    if (prop === 'background') {
        return isAllowedColorExpression(value) || isAllowedGradient(value);
    }
    if (STRICT_COLOR_PROPERTIES.has(prop)) {
        return isAllowedColorExpression(value);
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

/** Validates an SVG color presentation attribute (`fill`, `stroke`, `stop-color`) — strictly `--mj-*` tokens or safe keywords, zero `url()` / raw hex. */
function isAllowedSvgColorAttribute(rawValue: string): boolean {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0 || FORBIDDEN_CSS_VALUE_RE.test(trimmed) || RAW_COLOR_LITERAL_RE.test(trimmed)) {
        return false;
    }
    const lower = trimmed.toLowerCase();
    return lower === 'none' || lower === 'currentcolor' || lower === 'transparent' || isAllowedMjVar(trimmed, false);
}

/** Validates SVG presentation and geometry attributes in DOMPurify's `uponSanitizeAttribute` hook. */
function isAllowedSvgAttributeValue(attrName: string, rawValue: string): boolean {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0 || FORBIDDEN_CSS_VALUE_RE.test(trimmed)) {
        return false;
    }
    if (SVG_COLOR_ATTRS.has(attrName)) {
        return isAllowedSvgColorAttribute(trimmed);
    }
    if (SVG_NUMERIC_OR_LENGTH_ATTRS.has(attrName)) {
        return SAFE_LENGTH_OR_NUMBER_RE.test(trimmed);
    }
    switch (attrName) {
        case 'viewbox':
            return SAFE_SVG_VIEWBOX_RE.test(trimmed);
        case 'd':
            return SAFE_SVG_PATH_D_RE.test(trimmed);
        case 'points':
            return SAFE_SVG_POINTS_RE.test(trimmed);
        case 'transform':
            return SAFE_SVG_TRANSFORM_RE.test(trimmed);
        case 'preserveaspectratio':
            return SAFE_SVG_PRESERVE_ASPECT_RE.test(trimmed);
        case 'stroke-dasharray':
            return SAFE_SVG_DASHARRAY_RE.test(trimmed);
        case 'stroke-linecap':
            return SAFE_SVG_LINECAP.has(trimmed.toLowerCase());
        case 'stroke-linejoin':
            return SAFE_SVG_LINEJOIN.has(trimmed.toLowerCase());
        case 'text-anchor':
            return SAFE_SVG_TEXT_ANCHOR.has(trimmed.toLowerCase());
        case 'font-weight':
            return SAFE_SVG_FONT_WEIGHT_RE.test(trimmed);
        case 'aria-hidden':
            return trimmed === 'true' || trimmed === 'false';
        default:
            return true;
    }
}

/**
 * Sanitizes an inline `style` attribute value for Level 2 realtime HTML cards:
 * - Hard-rejects `url(...)`, `expression(...)`, `@import`, `-moz-binding`, `position`, `z-index`,
 *   backslash escapes, and `http:`/`https:`/`data:`/`javascript:`/`vbscript:` schemes.
 * - Restricts color properties strictly to `var(--mj-[a-z0-9-]+)` (with optional safe token fallback),
 *   `color-mix(in srgb, ...)` using `--mj-*` / `transparent` / `currentColor`, safe tokenized gradients
 *   on `background`/`background-image`, or safe keywords (`transparent`, `inherit`, `currentColor`, `none`),
 *   stripping raw `#hex`, `rgb()`, `hsl()`, and named colors.
 * - Allowlists safe layout, spacing, grid (`repeat`/`minmax`/`fr`), `box-shadow`, and typography properties.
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
 * - Zero scripts, styles, iframes, objects, embeds, forms, inputs, external images, `<foreignObject>`,
 *   `<use>`, `<animate*>`, `<a>`, or media elements.
 * - Safe inline `<svg>` geometric visuals are permitted with strictly validated token-only colors.
 * - Zero `on*` handlers, zero `src`/`href`/`xlink:href`/`action`/`formaction`, zero external URLs or fonts.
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
            return;
        }
        if (!isAllowedSvgAttributeValue(attrName, data.attrValue)) {
            data.keepAttr = false;
        }
    };

    DOMPurify.addHook('uponSanitizeAttribute', hook);
    try {
        return DOMPurify.sanitize(raw, {
            ALLOWED_TAGS: [...REALTIME_CARD_ALLOWED_TAGS],
            FORBID_TAGS: [...REALTIME_CARD_FORBIDDEN_TAGS],
            ALLOWED_ATTR: [...REALTIME_CARD_ALLOWED_ATTR],
            FORBID_ATTR: [...REALTIME_CARD_FORBIDDEN_ATTR],
            ALLOW_DATA_ATTR: false,
            ALLOW_ARIA_ATTR: false,
            ALLOW_UNKNOWN_PROTOCOLS: false,
            KEEP_CONTENT: true,
        });
    } finally {
        DOMPurify.removeHook('uponSanitizeAttribute', hook);
    }
}
