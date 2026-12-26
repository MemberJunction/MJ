/**
 * @fileoverview Strict PII and secret redactor for MJ Mobile telemetry.
 *
 * Every telemetry sink scrubs exceptions, messages, contexts, breadcrumbs, and user
 * metadata through this module *before* buffering or transmitting anything off-device.
 */

import type { CrashBreadcrumb, CrashContext, CrashTelemetryUser } from './crash-telemetry';

/** Replacement token used for redacted secret or PII values. */
export const REDACTED_VALUE = '[REDACTED]';

/** Replacement token used specifically for redacted JWTs. */
export const REDACTED_JWT = '[REDACTED_JWT]';

/** Replacement token used specifically for redacted email addresses. */
export const REDACTED_EMAIL = '[REDACTED_EMAIL]';

/** Replacement token used specifically for redacted prefixed API keys. */
export const REDACTED_KEY = '[REDACTED_KEY]';

/** Default maximum recursion depth when scrubbing nested metadata objects. */
const DEFAULT_MAX_REDACT_DEPTH = 4; // prevents runaway recursion on deeply nested diagnostic objects

/**
 * Maximum string length accepted by {@link RedactString} before truncation (16 KB).
 * Bounds synchronous redaction latency on the JS thread even for adversarial/giant payloads.
 */
export const MAX_REDACT_STRING_LENGTH = 16_384; // bounds worst-case redaction latency on the UI thread

/** Suffix appended when an oversized string is truncated before redaction. */
const TRUNCATED_SUFFIX = '…[TRUNCATED]';

/** Normalized sensitive key tokens (lowercase, punctuation stripped). */
const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
    /password$/,
    /passphrase$/,
    /passwd$/,
    /^pwd$/,
    /secret$/,
    /token$/,
    /apikey$/,
    /privatekey$/,
    /encryptionkey$/,
    /signingkey$/,
    /masterkey$/,
    /accesskey$/,
    /secretkey$/,
    /accountkey$/,
    /sharedaccesskey$/,
    /^authorization$/,
    /^proxyauthorization$/,
    /^cookie$/,
    /^setcookie$/,
    /^credential$/,
    /^credentials$/,
    /^xamzcredential$/,
    /^xamzsignature$/,
    /^xamzsecuritytoken$/,
    /^xgoogsignature$/,
    /^xgoogcredential$/,
    /^signature$/,
    /^sig$/,
    /^sessionid$/,
    /^email$/,
    /^emailaddress$/,
    /^phone$/,
    /^phonenumber$/,
    /^ssn$/,
];

/** Pattern scrubbing password userinfo inside URLs with bounded scheme/userinfo lengths to stay linear-time. */
const URL_USERINFO_PATTERN = /([a-z][a-z0-9+.-]{0,30}:\/\/)([^/\s:@"'<>]{0,128}):([^/\s@"'<>]{1,512})@/gi;

/** Secret key alternation shared across JSON, escaped-JSON, query-string, header, and env assignments (bounded prefixes prevent quadratic backtracking). */
const SECRET_KEY_NAMES =
    '(?:x-mj-api-key|x-api-key|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|set-cookie|cookie|session[_-]?id|credentials?|signature|sig|[A-Za-z0-9_-]{0,48}(?:password|passphrase|passwd|pwd)|[A-Za-z0-9_-]{0,48}secret|[A-Za-z0-9_-]{0,48}token|[A-Za-z0-9_]{1,48}_key|[A-Za-z0-9_-]{0,48}(?:api|secret|private|encryption|signing|access|auth|master|client|webhook|service|subscription|session|account|sharedaccess)[_-]?key)';

/** Pattern locating escaped-JSON secret keys (linear scanner handles matching escape-depth closing quote and unquoted values). */
const ESCAPED_JSON_KEY_PATTERN = new RegExp(
    `(?<!\\\\)(\\\\+)"(proxy-authorization|authorization|${SECRET_KEY_NAMES})\\1"(\\s*:\\s*)`,
    'gi',
);

/** Pattern scrubbing unquoted `Cookie:` / `Set-Cookie:` headers through end-of-line so multi-pair headers never leak trailing cookies. */
const COOKIE_HEADER_PATTERN =
    /\b(set-cookie|cookie)\b(\s*:\s*)(?!(?:"|'|\[REDACTED))([^\r\n]+)/gi;

/** Pattern scrubbing `Authorization` / `Proxy-Authorization` headers including auth scheme, escaped quotes, and unterminated trailing quotes. */
const AUTHORIZATION_HEADER_PATTERN =
    /(["']?)\b(proxy-authorization|authorization)\b\1(\s*[=:]\s*)(?:"((?:\\.|[^"\\])*)(?:"|$)|'((?:\\.|[^'\\]*)(?:'|$))|(?!\[REDACTED(?:_[A-Z]+)?\])((?:(?:Bearer|Basic|Digest|ApiKey|Token|AWS4-HMAC-SHA256|Negotiate|NTLM)\s+)?[^\s,;&}\]"']+))/gi;

/** Pattern scrubbing standalone `Bearer <token>` values (case-insensitive). */
const BEARER_TOKEN_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

/** Pattern scrubbing standard 3-segment Base64URL JWTs. */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

/** Pattern scrubbing common prefixed API keys / cloud tokens (including MJ `mj_sk_`, `upt_`, and GitHub `github_pat_`). */
const PREFIXED_API_KEY_PATTERN =
    /\b(?:mj_sk_[A-Za-z0-9]{16,}|upt_[A-Za-z0-9_-]{8,}|github_pat_[A-Za-z0-9_]{20,}|sk-proj-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;

/** Pattern scrubbing semicolon-delimited connection-string passwords/keys that may contain spaces (e.g. `Password=My Secret Pass;`). */
const CONNECTION_STRING_SECRET_PATTERN =
    /(\b(?:password|passphrase|passwd|pwd|client[_-]?secret|sharedaccesskey|accountkey)\b)(\s*=\s*)(?!(?:"|'|\[REDACTED))([^;\r\n"'&}]+)(?=;)/gi;

/** Pattern scrubbing trailing semicolon-preceded connection-string passwords/keys (e.g. `Server=db;Password=My Secret Pass`). */
const CONNECTION_STRING_TRAILING_SECRET_PATTERN =
    /(;\s*(?:password|passphrase|passwd|pwd|client[_-]?secret|sharedaccesskey|accountkey)\b)(\s*=\s*)(?!(?:"|'|\[REDACTED))([^;\r\n"'&}]+)/gi;

/** Pattern locating plain JSON array/object values for sensitive keys (e.g. `{"set-cookie":["a=1","b=2"]}`). */
const PLAIN_JSON_STRUCTURED_KEY_PATTERN = new RegExp(
    `"(proxy-authorization|authorization|${SECRET_KEY_NAMES})"(\\s*:\\s*)(?=[\\[{])`,
    'gi',
);

/** Pattern scrubbing key=value, key: value, and JSON `"key":"value"` secret assignments (handling escaped quotes and unterminated quotes at EOF). */
const KEY_VALUE_SECRET_PATTERN = new RegExp(
    `(["']?)\\b(${SECRET_KEY_NAMES})\\b\\1(\\s*[=:]\\s*)(?:"((?:\\\\.|[^"\\\\])*)(?:"|$)|'((?:\\\\.|[^'\\\\])*)(?:'|$)|(?!\\[REDACTED(?:_[A-Z]+)?\\])([^\\s,;&}\\]"']+))`,
    'gi',
);

/** Pattern scrubbing a truncated trailing JWT prefix at the truncation boundary. */
const TRUNCATED_JWT_TAIL_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_.-]*$/g;

/** Pattern scrubbing email addresses with RFC-5321 bounded lengths to prevent quadratic backtracking. */
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g;

/**
 * Scans linearly from an opening `[` or `{` at `startIdx` to the index immediately after
 * its matching closing bracket (or `input.length` if unterminated), respecting quoted strings
 * at the given `escapeBackslashCount` (0 for plain JSON, >=1 for escaped JSON).
 */
function findMatchingBracketEnd(
    input: string,
    startIdx: number,
    escapeBackslashCount: number,
): number {
    const openChar = input[startIdx];
    const closeChar = openChar === '[' ? ']' : '}';
    let depth = 0;
    let inString = false;
    let i = startIdx;

    while (i < input.length) {
        const ch = input[i];
        if (escapeBackslashCount === 0) {
            if (inString) {
                if (ch === '\\') {
                    i += 2;
                    continue;
                }
                if (ch === '"') {
                    inString = false;
                }
                i += 1;
                continue;
            }
            if (ch === '"') {
                inString = true;
                i += 1;
                continue;
            }
        } else {
            if (ch === '\\') {
                let run = 0;
                while (i + run < input.length && input[i + run] === '\\') {
                    run += 1;
                }
                if (i + run < input.length && input[i + run] === '"') {
                    if (run === escapeBackslashCount) {
                        inString = !inString;
                    }
                    i += run + 1;
                    continue;
                }
                i += run;
                continue;
            }
            if (ch === '"') {
                // Outer JSON string closed unexpectedly; stop safely.
                return i;
            }
        }

        if (!inString) {
            if (ch === openChar) {
                depth += 1;
            } else if (ch === closeChar) {
                depth -= 1;
                if (depth === 0) {
                    return i + 1;
                }
            }
        }
        i += 1;
    }
    return input.length;
}

/**
 * Redacts plain JSON array/object values attached to sensitive keys
 * (e.g. `{"set-cookie":["sid=SECRETX; Path=/","b=SECRETY"]}`).
 */
function redactStructuredJsonSecrets(input: string): string {
    if (!input.includes('[') && !input.includes('{')) {
        return input;
    }
    PLAIN_JSON_STRUCTURED_KEY_PATTERN.lastIndex = 0;
    let out = '';
    let cursor = 0;
    let match: RegExpExecArray | null = PLAIN_JSON_STRUCTURED_KEY_PATTERN.exec(input);
    while (match !== null) {
        const valStart = match.index + match[0].length;
        if (match.index < cursor) {
            match = PLAIN_JSON_STRUCTURED_KEY_PATTERN.exec(input);
            continue;
        }
        if (input.startsWith(REDACTED_VALUE, valStart)) {
            match = PLAIN_JSON_STRUCTURED_KEY_PATTERN.exec(input);
            continue;
        }
        const valEnd = findMatchingBracketEnd(input, valStart, 0);
        out += input.slice(cursor, valStart) + REDACTED_VALUE;
        cursor = valEnd;
        PLAIN_JSON_STRUCTURED_KEY_PATTERN.lastIndex = cursor;
        match = PLAIN_JSON_STRUCTURED_KEY_PATTERN.exec(input);
    }
    return cursor === 0 ? input : out + input.slice(cursor);
}

/**
 * Linear-time scanner for escaped-JSON secret pairs (`{\"password\":\"x\",\"a\":1}`,
 * escaped quotes inside values like `{\"password\":\"a\\\"b\",\"a\":1}`, array/object
 * values like `{\"password\":[\"hunter2\"]}`, unquoted primitive values like
 * `{\"password\":12345}`, and unterminated trailing values at EOF).
 */
function redactEscapedJsonSecrets(input: string): string {
    if (!input.includes('\"')) {
        return input;
    }
    ESCAPED_JSON_KEY_PATTERN.lastIndex = 0;
    let out = '';
    let cursor = 0;
    let match: RegExpExecArray | null = ESCAPED_JSON_KEY_PATTERN.exec(input);
    while (match !== null) {
        const bs = match[1];
        const keyHeaderEnd = match.index + match[0].length;
        if (match.index < cursor) {
            match = ESCAPED_JSON_KEY_PATTERN.exec(input);
            continue;
        }
        const openDelim = `${bs}"`;
        if (input.startsWith(openDelim, keyHeaderEnd)) {
            let i = keyHeaderEnd + openDelim.length;
            let closedEnd = -1;
            let outerClosedAt = -1;
            while (i < input.length) {
                if (input[i] === '\\') {
                    let run = 0;
                    while (i + run < input.length && input[i + run] === '\\') {
                        run += 1;
                    }
                    if (i + run < input.length && input[i + run] === '"') {
                        if (run === bs.length) {
                            closedEnd = i + run + 1;
                            break;
                        }
                        i += run + 1;
                        continue;
                    }
                    i += run;
                    continue;
                }
                if (input[i] === '"') {
                    outerClosedAt = i;
                    break;
                }
                i += 1;
            }
            if (closedEnd !== -1) {
                out += input.slice(cursor, keyHeaderEnd) + openDelim + REDACTED_VALUE + openDelim;
                cursor = closedEnd;
                ESCAPED_JSON_KEY_PATTERN.lastIndex = cursor;
                match = ESCAPED_JSON_KEY_PATTERN.exec(input);
                continue;
            }
            // Unterminated escaped-JSON string (e.g. cut at truncation/EOF): redact through boundary.
            const stopAt = outerClosedAt !== -1 ? outerClosedAt : input.length;
            out += input.slice(cursor, keyHeaderEnd) + openDelim + REDACTED_VALUE;
            cursor = stopAt;
            ESCAPED_JSON_KEY_PATTERN.lastIndex = cursor;
            match = ESCAPED_JSON_KEY_PATTERN.exec(input);
            continue;
        }

        const nextCh = input[keyHeaderEnd];
        if (nextCh === '[' || nextCh === '{') {
            if (!input.startsWith(REDACTED_VALUE, keyHeaderEnd)) {
                const valEnd = findMatchingBracketEnd(input, keyHeaderEnd, bs.length);
                out += input.slice(cursor, keyHeaderEnd) + REDACTED_VALUE;
                cursor = valEnd;
                ESCAPED_JSON_KEY_PATTERN.lastIndex = cursor;
                match = ESCAPED_JSON_KEY_PATTERN.exec(input);
                continue;
            }
        } else {
            let end = keyHeaderEnd;
            while (end < input.length && !/[\s,}\]"\\]/.test(input[end])) {
                end += 1;
            }
            if (end > keyHeaderEnd) {
                const rawVal = input.slice(keyHeaderEnd, end);
                if (!rawVal.startsWith('[REDACTED')) {
                    out += input.slice(cursor, keyHeaderEnd) + REDACTED_VALUE;
                    cursor = end;
                    ESCAPED_JSON_KEY_PATTERN.lastIndex = cursor;
                    match = ESCAPED_JSON_KEY_PATTERN.exec(input);
                    continue;
                }
            }
        }
        match = ESCAPED_JSON_KEY_PATTERN.exec(input);
    }
    return cursor === 0 ? input : out + input.slice(cursor);
}

/**
 * Truncates an oversized string at `MAX_REDACT_STRING_LENGTH` and trims any trailing partial
 * token back to the last delimiter (within a bounded tail window) so a secret or JWT straddling
 * the cut boundary never leaks its leading half.
 */
function truncateSafelyForRedaction(input: string): string {
    const slice = input.slice(0, MAX_REDACT_STRING_LENGTH);
    const searchWindow = 1024;
    const minIndex = Math.max(0, slice.length - searchWindow);
    for (let i = slice.length - 1; i >= minIndex; i--) {
        const ch = slice[i];
        if (/[\s,;{}[\]&"'()=:]/.test(ch)) {
            return slice.slice(0, i + 1);
        }
    }
    return slice;
}

/** Minimal user identity retained after stripping PII (`Email`, `Name`). */
export interface RedactedTelemetryUser {
    readonly Id: string;
}

/** Redacted exception summary safe to serialize off-device. */
export interface RedactedTelemetryError {
    readonly Type: string;
    readonly Message: string;
    readonly Stack?: string;
}

/** Scalar metadata value supported by crash context and breadcrumb payloads. */
export type TelemetryScalarValue = string | number | boolean | null;

/** Recursive JSON-compatible diagnostic value accepted by {@link RedactValue}. */
export type TelemetryDiagnosticValue =
    | TelemetryScalarValue
    | undefined
    | readonly TelemetryDiagnosticValue[]
    | { readonly [key: string]: TelemetryDiagnosticValue };

/**
 * Returns `true` when an object key names a secret, credential, token, or PII field.
 */
export function IsSensitiveTelemetryKey(key: string): boolean {
    if (/[A-Za-z0-9]_key$/i.test(key.trim())) {
        return true;
    }
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normalized.length === 0) {
        return false;
    }
    return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Scrubs Bearer tokens, JWTs, API keys, upload tokens, URL credentials, escaped/nested JSON
 * secrets, connection-string passwords, cloud signatures, key-value secret assignments, and
 * email addresses from arbitrary text.
 */
export function RedactString(input: string): string {
    if (!input) {
        return input;
    }
    const truncated = input.length > MAX_REDACT_STRING_LENGTH;
    let result = truncated ? truncateSafelyForRedaction(input) : input;
    result = result.replace(
        URL_USERINFO_PATTERN,
        (_match, scheme: string, user: string) => `${scheme}${user}:${REDACTED_VALUE}@`,
    );
    result = redactEscapedJsonSecrets(result);
    result = redactStructuredJsonSecrets(result);
    result = result.replace(
        COOKIE_HEADER_PATTERN,
        (_match, key: string, sep: string) => `${key}${sep}${REDACTED_VALUE}`,
    );
    result = result.replace(
        AUTHORIZATION_HEADER_PATTERN,
        (_match, quote: string, key: string, sep: string, dq?: string, sq?: string) => {
            if (dq !== undefined) {
                return `${quote}${key}${quote}${sep}"${REDACTED_VALUE}"`;
            }
            if (sq !== undefined) {
                return `${quote}${key}${quote}${sep}'${REDACTED_VALUE}'`;
            }
            return `${quote}${key}${quote}${sep}${REDACTED_VALUE}`;
        },
    );
    result = result.replace(BEARER_TOKEN_PATTERN, (_match, scheme: string) => `${scheme} ${REDACTED_VALUE}`);
    result = result.replace(JWT_PATTERN, () => REDACTED_JWT);
    if (truncated) {
        result = result.replace(TRUNCATED_JWT_TAIL_PATTERN, () => REDACTED_JWT);
    }
    result = result.replace(
        CONNECTION_STRING_SECRET_PATTERN,
        (_match, key: string, sep: string) => `${key}${sep}${REDACTED_VALUE}`,
    );
    result = result.replace(
        CONNECTION_STRING_TRAILING_SECRET_PATTERN,
        (_match, key: string, sep: string) => `${key}${sep}${REDACTED_VALUE}`,
    );
    result = result.replace(
        KEY_VALUE_SECRET_PATTERN,
        (_match, quote: string, key: string, sep: string, dq?: string, sq?: string) => {
            if (dq !== undefined) {
                return `${quote}${key}${quote}${sep}"${REDACTED_VALUE}"`;
            }
            if (sq !== undefined) {
                return `${quote}${key}${quote}${sep}'${REDACTED_VALUE}'`;
            }
            return `${quote}${key}${quote}${sep}${REDACTED_VALUE}`;
        },
    );
    result = result.replace(PREFIXED_API_KEY_PATTERN, () => REDACTED_KEY);
    result = result.replace(EMAIL_PATTERN, () => REDACTED_EMAIL);
    return truncated ? `${result}${TRUNCATED_SUFFIX}` : result;
}

/**
 * Scrubs a flat string-valued tag dictionary. Sensitive keys have their values
 * replaced entirely; non-sensitive keys still have their values string-redacted.
 */
export function RedactStringMap(
    input: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
    if (!input) {
        return undefined;
    }
    const output: Record<string, string> = {};
    for (const [key, value] of Object.entries(input)) {
        output[key] = IsSensitiveTelemetryKey(key) ? REDACTED_VALUE : RedactString(String(value));
    }
    return output;
}

/**
 * Scrubs a scalar diagnostic metadata dictionary (`Extra` / breadcrumb `Data`).
 */
export function RedactScalarMap(
    input: Readonly<Record<string, TelemetryScalarValue>> | undefined,
): Record<string, TelemetryScalarValue> | undefined {
    if (!input) {
        return undefined;
    }
    const output: Record<string, TelemetryScalarValue> = {};
    for (const [key, value] of Object.entries(input)) {
        if (IsSensitiveTelemetryKey(key)) {
            output[key] = REDACTED_VALUE;
        } else if (typeof value === 'string') {
            output[key] = RedactString(value);
        } else {
            output[key] = value;
        }
    }
    return output;
}

/**
 * Recursively scrubs strings and sensitive keys in a JSON-compatible value while
 * bounding depth and guarding against circular references.
 */
export function RedactValue(
    value: TelemetryDiagnosticValue,
    maxDepth: number = DEFAULT_MAX_REDACT_DEPTH,
    seen: WeakSet<object> = new WeakSet<object>(),
): TelemetryDiagnosticValue {
    if (value === null || value === undefined) {
        return null;
    }
    if (typeof value === 'string') {
        return RedactString(value);
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    if (maxDepth <= 0) {
        return REDACTED_VALUE;
    }
    if (seen.has(value)) {
        return '[CIRCULAR]';
    }
    seen.add(value);
    if (Array.isArray(value)) {
        return value.map((item) => RedactValue(item, maxDepth - 1, seen));
    }
    const result: Record<string, TelemetryDiagnosticValue> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (IsSensitiveTelemetryKey(key)) {
            result[key] = REDACTED_VALUE;
        } else {
            result[key] = RedactValue(entry, maxDepth - 1, seen);
        }
    }
    return result;
}

/**
 * Scrubs user identity, dropping `Email` and `Name` completely so PII never leaves device.
 */
export function RedactUser(user: CrashTelemetryUser | null): RedactedTelemetryUser | null {
    if (!user) {
        return null;
    }
    return {
        Id: RedactString(user.Id),
    };
}

/**
 * Scrubs an error object's type, message, and stack trace.
 */
export function RedactError(error: Error): RedactedTelemetryError {
    return {
        Type: RedactString(error.name || 'Error'),
        Message: RedactString(error.message || ''),
        ...(error.stack ? { Stack: RedactString(error.stack) } : {}),
    };
}

/**
 * Scrubs a structured {@link CrashContext}.
 */
export function RedactContext(context: CrashContext | undefined): CrashContext | undefined {
    if (!context) {
        return undefined;
    }
    return {
        ...(context.ComponentStack !== undefined ? { ComponentStack: RedactString(context.ComponentStack) } : {}),
        ...(context.BoundaryName !== undefined ? { BoundaryName: RedactString(context.BoundaryName) } : {}),
        ...(context.Screen !== undefined ? { Screen: RedactString(context.Screen) } : {}),
        ...(context.Handled !== undefined ? { Handled: context.Handled } : {}),
        ...(context.Tags !== undefined ? { Tags: RedactStringMap(context.Tags) } : {}),
        ...(context.Extra !== undefined ? { Extra: RedactScalarMap(context.Extra) } : {}),
    };
}

/**
 * Scrubs a {@link CrashBreadcrumb} before storing it in the ring buffer.
 */
export function RedactBreadcrumb(breadcrumb: CrashBreadcrumb): CrashBreadcrumb {
    return {
        Category: RedactString(breadcrumb.Category),
        Message: RedactString(breadcrumb.Message),
        ...(breadcrumb.Level !== undefined ? { Level: breadcrumb.Level } : {}),
        ...(breadcrumb.TimestampMs !== undefined ? { TimestampMs: breadcrumb.TimestampMs } : {}),
        ...(breadcrumb.Data !== undefined ? { Data: RedactScalarMap(breadcrumb.Data) } : {}),
    };
}
