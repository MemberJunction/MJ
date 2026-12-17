/**
 * @fileoverview HTML escaping, URL safety, and JSON-LD script-safe serialization.
 * @module @memberjunction/public-pages-core
 */
import type { PageJsonValue } from './types.js';

const HTML_ESCAPES: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
    '`': '&#96;',
};

/** Escapes text for safe insertion into HTML element content or a double-quoted attribute value. */
export function EscapeHtml(value: string | number | boolean | null | undefined): string {
    if (value === null || value === undefined) {
        return '';
    }
    return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Alias of {@link EscapeHtml} used for attribute values (always double-quoted by this package). */
export function EscapeAttribute(value: string | number | boolean | null | undefined): string {
    return EscapeHtml(value);
}

/** Safe raster image `data:` URL: PNG/JPEG/WEBP/GIF base64 only (never SVG, never HTML). */
const SAFE_DATA_IMAGE_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/]+=*$/i;

/** Characters that are never legal inside an emitted URL (controls, whitespace, quotes, angle brackets). */
const URL_FORBIDDEN_CHARS = /[\u0000-\u001f\u007f\s"'<>\\`]/;

/** Which URL kinds a caller accepts. */
export interface SafeUrlOptions {
    /** Allow `mailto:` and `tel:` links (default true). */
    AllowContactSchemes?: boolean;
    /** Allow `data:image/(png|jpeg|webp|gif);base64,...` (default false — enable for image `src`). */
    AllowDataImages?: boolean;
    /** Allow `http:` (default true; `https:` is always allowed). */
    AllowHttp?: boolean;
}

/**
 * Returns a normalized safe URL, or `null` when the URL is unsafe.
 *
 * Allowed: `https://`, `http://` (unless disabled), site-relative `/path` (never protocol-relative
 * `//host`), fragment `#id`, query `?x`, `mailto:`/`tel:` (unless disabled), and — only when
 * {@link SafeUrlOptions.AllowDataImages} — base64 raster image data URLs.
 * Rejected: `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, `file:`, any other
 * scheme, control characters, whitespace, quotes, and backslashes (scheme-smuggling vectors).
 */
export function SanitizeUrl(raw: string | null | undefined, options: SafeUrlOptions = {}): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const url = raw.trim();
    if (url.length === 0 || URL_FORBIDDEN_CHARS.test(url)) {
        return null;
    }
    if (url.startsWith('#') || url.startsWith('?')) {
        return url;
    }
    if (url.startsWith('/')) {
        return url.startsWith('//') ? null : url;
    }
    const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(url);
    if (!schemeMatch) {
        // Bare relative path such as `pricing` or `./pricing` — no scheme, so it cannot execute.
        return /^[a-z0-9._~\-/%]+(?:[?#].*)?$/i.test(url) ? url : null;
    }
    return sanitizeSchemedUrl(url, schemeMatch[1].toLowerCase(), options);
}

function sanitizeSchemedUrl(url: string, scheme: string, options: SafeUrlOptions): string | null {
    if (scheme === 'https') {
        return isParsableAbsoluteUrl(url) ? url : null;
    }
    if (scheme === 'http') {
        return options.AllowHttp === false || !isParsableAbsoluteUrl(url) ? null : url;
    }
    if (scheme === 'mailto' || scheme === 'tel') {
        return options.AllowContactSchemes === false ? null : url;
    }
    if (scheme === 'data') {
        return options.AllowDataImages === true && SAFE_DATA_IMAGE_PATTERN.test(url) ? url : null;
    }
    return null;
}

function isParsableAbsoluteUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return parsed.hostname.length > 0;
    } catch {
        return false;
    }
}

/** True when {@link SanitizeUrl} accepts the URL. */
export function IsSafeUrl(raw: string | null | undefined, options: SafeUrlOptions = {}): boolean {
    return SanitizeUrl(raw, options) !== null;
}

/**
 * Serializes a JSON value for inline `<script type="application/ld+json">` emission. `<`, `>`, `&`,
 * U+2028 and U+2029 are escaped as `\uXXXX`, so `</script>` or `<!--` inside a string can never
 * terminate the script element.
 */
export function SerializeJsonForScript(value: PageJsonValue): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/**
 * Strips every HTML tag and stray angle bracket in a single linear pass and decodes nothing —
 * produces plain text safe to escape and render.
 */
export function StripHtmlTags(value: string): string {
    let out = '';
    let inTag = false;
    for (let i = 0; i < value.length; i++) {
        const ch = value[i];
        if (ch === '<') {
            inTag = true;
        } else if (ch === '>') {
            inTag = false;
        } else if (!inTag) {
            out += ch;
        }
    }
    return out;
}
