/**
 * @fileoverview Pure, dependency-free parser, validator, and sanitizer for Chat App Navigation chips.
 *
 * Supports both formats agents naturally emit inside conversation messages:
 * - JSON mention syntax: `@{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}`
 *   (and strict JSON `@{"type":"app","app":"Inbox",...}` with optional `"_mode":"mention"`)
 * - Bracket citation syntax: `[[app:Inbox|Inbox|view=calendar|Open Calendar]]`
 *   (and `[[app:Inbox||view=calendar|Open Calendar]]`, `[[app:Inbox|Open Inbox]]`, `[[app:Inbox]]`)
 *
 * Enforces strict prototype-pollution rejection, primitive string coercion, control-character
 * filtering, and bounded lengths so untrusted LLM or user text can never inject unsafe keys or XSS.
 *
 * @module @memberjunction/ai-core-plus
 */

import { FindMarkdownCodeRanges, IsIndexInCodeRange, type TextRange } from './conversation-citation-scanner';

/** Maximum number of query parameters permitted on a single App Navigation chip to prevent URL/state bloat. */
export const MAX_APP_NAV_PARAMS = 20; // Bounds query param count embedded in untrusted message chips to prevent URL/state bloat

/** Maximum character length of a single App Navigation query parameter key for safe URL serialization. */
export const MAX_APP_NAV_PARAM_KEY_LENGTH = 64; // Bounds query param key length for safe URL serialization

/** Maximum character length of a single App Navigation query parameter value for safe URL serialization. */
export const MAX_APP_NAV_PARAM_VALUE_LENGTH = 512; // Bounds query param value length for safe URL serialization

/** Maximum character length of an app name/ID or nav item identifier in an App Navigation chip. */
export const MAX_APP_NAV_IDENTIFIER_LENGTH = 128; // Bounds app name/ID and nav item identifiers in chat chips

/** Maximum character length of the visible label rendered inside an App Navigation chip. */
export const MAX_APP_NAV_LABEL_LENGTH = 120; // Bounds display label length in chat navigation chips

const FORBIDDEN_PARAM_KEYS: ReadonlySet<string> = new Set([
    '__proto__',
    'constructor',
    'prototype',
]);

const UNSAFE_SCHEME_PATTERN = /^(?:javascript|data|vbscript)\s*:/i;

/**
 * Validated, sanitized payload extracted from an inline App Navigation chip.
 */
export interface AppNavChipPayload {
    /** Target application name, URL path slug, or UUID. */
    AppNameOrID: string;
    /** Optional navigation item name inside the target application. */
    NavItemName?: string;
    /** Optional sanitized query parameters (strictly string-valued, prototype-pollution-free). */
    QueryParams?: Record<string, string>;
    /** Display label shown inside the clickable chip. */
    Label: string;
}

/**
 * A parsed `[[app:...]]` token occurrence in message text.
 */
export interface RawWikiAppNavMatch {
    /** Inclusive start character offset in the source text. */
    StartIndex: number;
    /** Exclusive end character offset in the source text. */
    EndIndex: number;
    /** Exact raw token substring. */
    RawToken: string;
    /** Validated navigation payload. */
    Payload: AppNavChipPayload;
}

/** Returns true when `value` contains ASCII control characters (0x00–0x1F or 0x7F). */
function hasControlChars(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) {
            return true;
        }
    }
    return false;
}

/** Validates and normalizes an app or nav-item identifier string. */
function sanitizeIdentifier(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_APP_NAV_IDENTIFIER_LENGTH) {
        return undefined;
    }
    if (hasControlChars(trimmed) || UNSAFE_SCHEME_PATTERN.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}

/** Validates and normalizes a chip display label string. */
function sanitizeLabel(raw: unknown): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    if (!trimmed || hasControlChars(trimmed)) {
        return undefined;
    }
    return trimmed.length > MAX_APP_NAV_LABEL_LENGTH
        ? trimmed.slice(0, MAX_APP_NAV_LABEL_LENGTH).trim()
        : trimmed;
}

/** Safely decodes a single URL-encoded component, falling back to raw text on malformed escape sequences. */
function safeDecodeComponent(raw: string): string {
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

/**
 * Validates and sanitizes an arbitrary params object into a safe `Record<string, string>`.
 *
 * - Rejects arrays, null, primitives, and non-plain values.
 * - Rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
 * - Accepts only primitive `string | number | boolean` values, coerced to trimmed strings.
 * - Filters out control characters and enforces bounded key/value lengths and total entry count.
 * - Returns `undefined` when no valid parameters remain.
 */
export function SanitizeAppNavParams(raw: unknown): Record<string, string> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }

    const entries: Array<[string, string]> = [];
    const source = raw as Record<string, unknown>;

    for (const rawKey of Object.keys(source)) {
        if (entries.length >= MAX_APP_NAV_PARAMS) {
            break;
        }
        const key = rawKey.trim();
        if (!key || key.length > MAX_APP_NAV_PARAM_KEY_LENGTH) {
            continue;
        }
        if (FORBIDDEN_PARAM_KEYS.has(key) || FORBIDDEN_PARAM_KEYS.has(key.toLowerCase())) {
            continue;
        }
        if (hasControlChars(key)) {
            continue;
        }

        const rawVal = source[rawKey];
        if (typeof rawVal !== 'string' && typeof rawVal !== 'number' && typeof rawVal !== 'boolean') {
            continue;
        }
        const val = String(rawVal).trim();
        if (hasControlChars(val) || val.length > MAX_APP_NAV_PARAM_VALUE_LENGTH) {
            continue;
        }

        entries.push([key, val]);
    }

    if (entries.length === 0) {
        return undefined;
    }

    return Object.fromEntries(entries);
}

/**
 * Parses a bracket-chip parameter string (`view=calendar&thread=abc` or `view=calendar;thread=abc`)
 * into a strictly sanitized `Record<string, string>` (or `undefined` when empty/invalid).
 */
export function ParseAppNavQueryString(rawParams: string): Record<string, string> | undefined {
    const trimmed = rawParams.trim();
    if (!trimmed) {
        return undefined;
    }

    const rawMap = Object.create(null) as Record<string, string>;
    const segments = trimmed.split(/[&;]/);
    for (const segment of segments) {
        const eqIdx = segment.indexOf('=');
        if (eqIdx <= 0) {
            continue;
        }
        const key = safeDecodeComponent(segment.slice(0, eqIdx)).trim();
        const val = safeDecodeComponent(segment.slice(eqIdx + 1)).trim();
        if (!key || FORBIDDEN_PARAM_KEYS.has(key) || FORBIDDEN_PARAM_KEYS.has(key.toLowerCase())) {
            continue;
        }
        rawMap[key] = val;
    }

    return SanitizeAppNavParams(rawMap);
}

/**
 * Normalizes a parsed `@{type:"app",...}` object into a strictly validated {@link AppNavChipPayload}.
 * Returns `null` when the target application identifier is missing or invalid.
 */
export function NormalizeAppNavPayload(raw: Record<string, unknown>): AppNavChipPayload | null {
    const appNameOrId = sanitizeIdentifier(
        raw['app'] ?? raw['appName'] ?? raw['appId'] ?? raw['AppNameOrID']
    );
    if (!appNameOrId) {
        return null;
    }

    const rawNav = raw['nav'] ?? raw['navItem'] ?? raw['navItemName'] ?? raw['NavItemName'];
    const hasExplicitNav = rawNav !== undefined && rawNav !== null && (typeof rawNav !== 'string' || rawNav.trim().length > 0);
    const navItemName = sanitizeIdentifier(rawNav);
    if (hasExplicitNav && !navItemName) {
        return null;
    }

    const rawParams = raw['params'] ?? raw['queryParams'] ?? raw['QueryParams'];
    const queryParams = typeof rawParams === 'string'
        ? ParseAppNavQueryString(rawParams)
        : SanitizeAppNavParams(rawParams);

    const label = sanitizeLabel(raw['label'] ?? raw['name'] ?? raw['Label'])
        ?? navItemName
        ?? appNameOrId;

    return {
        AppNameOrID: appNameOrId,
        ...(navItemName ? { NavItemName: navItemName } : {}),
        ...(queryParams ? { QueryParams: queryParams } : {}),
        Label: label,
    };
}

/**
 * Quotes bare ASCII identifier keys inside a relaxed JSON object literal so that tokens such as
 * `{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}`
 * parse cleanly with standard `JSON.parse` without using `eval`.
 *
 * String literal contents are preserved verbatim.
 */
export function QuoteUnquotedJsonObjectKeys(jsonText: string): string {
    let out = '';
    let i = 0;
    const len = jsonText.length;
    let inString = false;
    let expectKey = false;

    while (i < len) {
        const ch = jsonText[i];

        if (inString) {
            out += ch;
            if (ch === '\\' && i + 1 < len) {
                out += jsonText[i + 1];
                i += 2;
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            i++;
            continue;
        }

        if (ch === '"') {
            inString = true;
            expectKey = false;
            out += ch;
            i++;
            continue;
        }

        if (ch === '{' || ch === ',') {
            expectKey = true;
            out += ch;
            i++;
            continue;
        }

        if (expectKey && (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n')) {
            out += ch;
            i++;
            continue;
        }

        if (expectKey && /[A-Za-z_$]/.test(ch)) {
            let end = i + 1;
            while (end < len && /[A-Za-z0-9_$]/.test(jsonText[end])) {
                end++;
            }
            let ws = end;
            while (ws < len && (jsonText[ws] === ' ' || jsonText[ws] === '\t')) {
                ws++;
            }
            if (ws < len && jsonText[ws] === ':') {
                out += `"${jsonText.slice(i, end)}"`;
                expectKey = false;
                i = end;
                continue;
            }
            expectKey = false;
        } else if (expectKey && ch !== '}') {
            expectKey = false;
        }

        out += ch;
        i++;
    }

    return out;
}

/**
 * Parses a single `[[app:...]]` inner string into a validated {@link AppNavChipPayload}.
 *
 * Supported bracket shapes:
 * - `app:Inbox|Inbox|view=calendar|Open Calendar` (4+ parts: app, nav, params, label)
 * - `app:Inbox||view=calendar|Open Calendar` (4 parts with empty nav)
 * - `app:Inbox|view=calendar|Open Calendar` (3 parts where part 2 contains `=` → params + label)
 * - `app:Inbox|Inbox|Open Inbox` (3 parts without `=` → nav + label)
 * - `app:Inbox|Open Inbox` (2 parts → label) or `app:Inbox|view=calendar` (2 parts with `=` → params)
 * - `app:Inbox` (1 part → app only)
 */
function parseWikiAppNavInner(inner: string): AppNavChipPayload | null {
    const parts = inner.split('|');
    const head = parts[0]?.trim() ?? '';
    const colonIdx = head.indexOf(':');
    if (colonIdx < 3 || head.slice(0, colonIdx).trim().toLowerCase() !== 'app') {
        return null;
    }

    const rawAppTarget = head.slice(colonIdx + 1).trim();
    if (!rawAppTarget) {
        return null;
    }

    const appNameOrId = sanitizeIdentifier(rawAppTarget);
    if (!appNameOrId) {
        return null;
    }

    let navItemName: string | undefined;
    let queryParams: Record<string, string> | undefined;
    let rawLabel: string | undefined;

    if (parts.length >= 4) {
        const rawNavPart = (parts[1] ?? '').trim();
        if (rawNavPart.length > 0) {
            navItemName = sanitizeIdentifier(rawNavPart);
            if (!navItemName) {
                return null;
            }
        }
        queryParams = ParseAppNavQueryString(parts[2] ?? '');
        rawLabel = parts.slice(3).join('|');
    } else if (parts.length === 3) {
        const second = (parts[1] ?? '').trim();
        if (second.includes('=')) {
            queryParams = ParseAppNavQueryString(second);
        } else if (second.length > 0) {
            navItemName = sanitizeIdentifier(second);
            if (!navItemName) {
                return null;
            }
        }
        rawLabel = parts[2];
    } else if (parts.length === 2) {
        const second = (parts[1] ?? '').trim();
        if (second.includes('=')) {
            queryParams = ParseAppNavQueryString(second);
        } else {
            rawLabel = second;
        }
    }

    const label = sanitizeLabel(rawLabel) ?? navItemName ?? appNameOrId;
    return {
        AppNameOrID: appNameOrId,
        ...(navItemName ? { NavItemName: navItemName } : {}),
        ...(queryParams ? { QueryParams: queryParams } : {}),
        Label: label,
    };
}

/**
 * Scans `text` for valid `[[app:...]]` navigation chips outside fenced code blocks
 * and inline backtick code spans.
 */
export function ScanWikiAppNavTokens(
    text: string,
    precomputedCodeRanges?: readonly TextRange[]
): RawWikiAppNavMatch[] {
    if (!text || !text.includes('[[')) {
        return [];
    }

    const codeRanges = precomputedCodeRanges ?? FindMarkdownCodeRanges(text);
    const matches: RawWikiAppNavMatch[] = [];
    const regex = /\[\[([^\]\[\r\n]+)\]\]/g;

    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
        const startIndex = match.index;
        const rawToken = match[0];
        const endIndex = startIndex + rawToken.length;

        if (IsIndexInCodeRange(startIndex, codeRanges)) {
            continue;
        }

        const payload = parseWikiAppNavInner(match[1]);
        if (!payload) {
            continue;
        }

        matches.push({
            StartIndex: startIndex,
            EndIndex: endIndex,
            RawToken: rawToken,
            Payload: payload,
        });
    }

    return matches;
}

/**
 * Precomputed $O(N)$ brace-matching index so repeated {@link FindMatchingClosingBrace}
 * lookups across a message with arbitrary malformed or partially balanced `@{` prefixes
 * execute in $O(1)$ per candidate (strictly linear overall).
 */
export interface BraceScanIndex {
    /**
     * For every opening `{` index `i` with a string-aware balanced closing `}`, holds
     * the closing `}` index; otherwise `-1`.
     */
    readonly MatchingCloseBraces: Int32Array;
}

export function BuildBraceScanIndex(text: string): BraceScanIndex {
    const len = text.length;
    const matching = new Int32Array(len);
    matching.fill(-1);
    const codeRanges = text.includes('`') || text.includes('~') ? FindMarkdownCodeRanges(text) : [];
    const stack: number[] = [];
    let codeCursor = 0;
    let inString = false;

    for (let i = 0; i < len; i++) {
        // When outside any active @{...} token, skip protected markdown code blocks and inline
        // backtick spans so malformed fragments such as `@{broken "unterminated` cannot enter
        // string mode and mask valid JSON mentions later on the same line.
        if (stack.length === 0 && codeRanges.length > 0) {
            while (codeCursor < codeRanges.length && codeRanges[codeCursor].End <= i) {
                codeCursor++;
            }
            if (codeCursor < codeRanges.length && i >= codeRanges[codeCursor].Start && i < codeRanges[codeCursor].End) {
                i = codeRanges[codeCursor].End - 1;
                continue;
            }
        }

        const ch = text[i];

        if (inString) {
            if (ch === '\\') {
                i++; // Skip escaped character inside string literal
                continue;
            }
            if (ch === '"') {
                inString = false;
                continue;
            }
            // Valid JSON string literals never contain unescaped raw line breaks; reset on
            // CR/LF so an unclosed quote on one line cannot mask valid tokens on later lines.
            if (ch === '\n' || ch === '\r') {
                inString = false;
            }
            continue;
        }

        if (ch === '"') {
            if (stack.length > 0) {
                inString = true;
            }
            continue;
        }

        if (ch === '{') {
            // Only start tracking at an actual `@{` token prefix (or nested `{` inside one) so
            // unrelated literal braces in surrounding prose or code cannot open string mode and
            // mask subsequent valid mentions.
            if (stack.length > 0 || (i > 0 && text[i - 1] === '@')) {
                stack.push(i);
            }
        } else if (ch === '}' && stack.length > 0) {
            const openIdx = stack.pop()!;
            matching[openIdx] = i;
        }
    }

    return { MatchingCloseBraces: matching };
}

/**
 * Finds the matching `}` for an opening `{` at `openBraceIndex` while respecting
 * JSON double-quoted string literals and backslash escape sequences.
 * Returns `-1` when no balanced closing brace exists.
 */
export function FindMatchingClosingBrace(
    text: string,
    openBraceIndex: number,
    scanIndex?: BraceScanIndex
): number {
    if (openBraceIndex < 0 || openBraceIndex >= text.length || text[openBraceIndex] !== '{') {
        return -1;
    }

    if (scanIndex) {
        return scanIndex.MatchingCloseBraces[openBraceIndex] ?? -1;
    }

    let depth = 0;
    let inString = false;

    for (let i = openBraceIndex; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (ch === '\\') {
                i++; // Skip escaped character
                continue;
            }
            if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            continue;
        }
        if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }

    return -1;
}

/**
 * Formats a validated {@link AppNavChipPayload} into a concise agent-context string
 * shared across both `@{type:"app",...}` and `[[app:...]]` syntaxes.
 */
export function FormatAppNavAgentContext(payload: AppNavChipPayload): string {
    const details: string[] = [`app=${payload.AppNameOrID}`];
    if (payload.NavItemName) {
        details.push(`nav=${payload.NavItemName}`);
    }
    if (payload.QueryParams) {
        const paramPairs = Object.entries(payload.QueryParams).map(([k, v]) => `${k}=${v}`);
        if (paramPairs.length > 0) {
            details.push(paramPairs.join('&'));
        }
    }
    return `${payload.Label} [${details.join('; ')}]`;
}

/**
 * Replaces `[[app:...]]` tokens outside markdown code blocks/spans with their plain-text display label.
 */
export function ReplaceWikiAppNavTokensWithPlainText(text: string): string {
    const matches = ScanWikiAppNavTokens(text);
    if (matches.length === 0) {
        return text;
    }

    const parts: string[] = [];
    let cursor = 0;
    for (const m of matches) {
        if (m.StartIndex > cursor) {
            parts.push(text.slice(cursor, m.StartIndex));
        }
        parts.push(m.Payload.Label);
        cursor = m.EndIndex;
    }
    if (cursor < text.length) {
        parts.push(text.slice(cursor));
    }
    return parts.join('');
}

/**
 * Replaces `[[app:...]]` tokens outside markdown code blocks/spans with their structured agent-context form.
 */
export function ReplaceWikiAppNavTokensForAgentContext(text: string): string {
    const matches = ScanWikiAppNavTokens(text);
    if (matches.length === 0) {
        return text;
    }

    const parts: string[] = [];
    let cursor = 0;
    for (const m of matches) {
        if (m.StartIndex > cursor) {
            parts.push(text.slice(cursor, m.StartIndex));
        }
        parts.push(FormatAppNavAgentContext(m.Payload));
        cursor = m.EndIndex;
    }
    if (cursor < text.length) {
        parts.push(text.slice(cursor));
    }
    return parts.join('');
}
