/**
 * @fileoverview CSS custom-property safety for `ThemeTokenOverrides` and compiled BrandKit tokens.
 * Only `--mj-*` property names and a conservative value grammar are allowed, so an override can
 * never break out of its declaration (`;`, `{`, `}`), load remote content (`url(`, `@import`),
 * or execute legacy script (`expression(`, `javascript:`).
 * @module @memberjunction/public-pages-core
 */

/** Longest accepted custom-property value. Theme tokens are short; this blocks payload stuffing. */
export const MAX_CSS_VALUE_LENGTH = 256; // ResourceGuard: real token values (colors, font stacks, lengths) stay well under 256 chars

/** Allowed custom-property names: `--mj-` followed by lowercase words joined by single hyphens. */
const CSS_VARIABLE_NAME_PATTERN = /^--mj-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Allowed value characters: letters, digits, space, `#`, `.`, `,`, `%`, `-`, `+`, `(`, `)`, `/`, `'`, `"`. */
const CSS_VALUE_CHARSET_PATTERN = /^[a-zA-Z0-9 #.,%+\-()/'"]*$/;

/** Substrings that are never allowed in a value, even inside an otherwise legal charset. */
const CSS_VALUE_DENYLIST: readonly RegExp[] = [/url\s*\(/i, /expression\s*\(/i, /javascript/i, /vbscript/i, /import/i, /image-set\s*\(/i, /element\s*\(/i, /\/\*/, /\*\//];

/** Functions a value may call (colors, math, and font fallbacks). */
const CSS_ALLOWED_FUNCTIONS = new Set<string>(['rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'calc', 'min', 'max', 'clamp', 'var', 'color-mix']);

/** True when the name is a safe `--mj-*` custom property. */
export function IsSafeCssVariableName(name: string): boolean {
    return typeof name === 'string' && CSS_VARIABLE_NAME_PATTERN.test(name);
}

/** True when the value is safe to emit inside `name: value;` in a `<style>` block. */
export function IsSafeCssValue(value: string): boolean {
    if (typeof value !== 'string') {
        return false;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_CSS_VALUE_LENGTH || !CSS_VALUE_CHARSET_PATTERN.test(trimmed)) {
        return false;
    }
    if (CSS_VALUE_DENYLIST.some((pattern) => pattern.test(trimmed)) || !hasBalancedQuotesAndParens(trimmed)) {
        return false;
    }
    return usesOnlyAllowedFunctions(trimmed);
}

function hasBalancedQuotesAndParens(value: string): boolean {
    let depth = 0;
    for (const ch of value) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (depth < 0) return false;
    }
    const doubleQuotes = (value.match(/"/g) ?? []).length;
    const singleQuotes = (value.match(/'/g) ?? []).length;
    return depth === 0 && doubleQuotes % 2 === 0 && singleQuotes % 2 === 0;
}

function usesOnlyAllowedFunctions(value: string): boolean {
    const functionPattern = /([a-zA-Z-]+)\s*\(/g;
    let match: RegExpExecArray | null;
    while ((match = functionPattern.exec(value)) !== null) {
        if (!CSS_ALLOWED_FUNCTIONS.has(match[1].toLowerCase())) {
            return false;
        }
    }
    return true;
}

/** Result of {@link SanitizeThemeTokenOverrides}. */
export interface ThemeTokenSanitizeResult {
    /** Accepted overrides (name → trimmed value). */
    Tokens: Record<string, string>;
    /** Names whose name or value was rejected. */
    Rejected: string[];
}

/** Keeps only safe `--mj-*` overrides; reports every rejected entry. */
export function SanitizeThemeTokenOverrides(overrides: Record<string, string> | null | undefined): ThemeTokenSanitizeResult {
    const result: ThemeTokenSanitizeResult = { Tokens: {}, Rejected: [] };
    if (!overrides || typeof overrides !== 'object') {
        return result;
    }
    for (const [name, value] of Object.entries(overrides)) {
        if (IsSafeCssVariableName(name) && typeof value === 'string' && IsSafeCssValue(value)) {
            result.Tokens[name] = value.trim();
        } else {
            result.Rejected.push(name);
        }
    }
    return result;
}

/** Quotes a font family name for safe CSS emission (strips quotes/backslashes/semicolons/braces). */
export function QuoteCssFontFamily(family: string): string | null {
    if (/[;{}<>()\\]/.test(family)) {
        return null; // Declaration/markup break-out attempt: reject instead of repairing.
    }
    const cleaned = family.replace(/["']/g, '').trim();
    if (cleaned.length === 0 || cleaned.length > MAX_CSS_VALUE_LENGTH || !/^[a-zA-Z0-9 \-_.]+$/.test(cleaned)) {
        return null;
    }
    return `"${cleaned}"`;
}
