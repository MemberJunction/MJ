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

/** Normalized sensitive key tokens (lowercase, punctuation stripped). */
const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
    /password$/,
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

/** Pattern scrubbing password userinfo inside URLs (e.g. `postgres://user:pass@host`, `redis://:secret@host`). */
const URL_USERINFO_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@"'<>]*):([^/\s@"'<>]+)@/gi;

/** Secret key alternation shared across JSON, escaped-JSON, query-string, header, and env assignments. */
const SECRET_KEY_NAMES =
    '(?:x-mj-api-key|x-api-key|x-amz-signature|x-amz-security-token|x-amz-credential|x-goog-signature|x-goog-credential|set-cookie|cookie|session[_-]?id|credentials?|signature|sig|[A-Za-z0-9_-]*(?:password|passwd|pwd)|[A-Za-z0-9_-]*secret|[A-Za-z0-9_-]*token|[A-Za-z0-9_]+_key|[A-Za-z0-9_-]*(?:api|secret|private|encryption|signing|access|auth|master|client|webhook|service|subscription|session|account|sharedaccess)[_-]?key)';

/** Pattern scrubbing escaped-JSON secret pairs (e.g. `{"body":"{\"password\":\"hunter2\"}"}` and escaped quotes within values). */
const ESCAPED_JSON_SECRET_PATTERN = new RegExp(
    `(\\\\+)"(proxy-authorization|authorization|${SECRET_KEY_NAMES})(\\\\+)"(\\s*:\\s*)(\\\\+)"((?:\\\\\\"|\\\\[^"]|[^"\\\\])*)(\\\\+)"`,
    'gi',
);

/** Pattern scrubbing `Authorization` / `Proxy-Authorization` headers including their auth scheme and escaped quotes. */
const AUTHORIZATION_HEADER_PATTERN =
    /(["']?)\b(proxy-authorization|authorization)\b\1(\s*[=:]\s*)(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(?!\[REDACTED(?:_[A-Z]+)?\])((?:(?:Bearer|Basic|Digest|ApiKey|Token|AWS4-HMAC-SHA256|Negotiate|NTLM)\s+)?[^\s,;&}\]"']+))/gi;

/** Pattern scrubbing standalone `Bearer <token>` values (case-insensitive). */
const BEARER_TOKEN_PATTERN = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

/** Pattern scrubbing standard 3-segment Base64URL JWTs. */
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

/** Pattern scrubbing common prefixed API keys / cloud tokens (including MJ `mj_sk_` and `upt_` upload tokens). */
const PREFIXED_API_KEY_PATTERN =
    /\b(?:mj_sk_[A-Za-z0-9]{16,}|upt_[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;

/** Pattern scrubbing semicolon-delimited connection-string passwords/keys that may contain spaces (e.g. `Password=My Secret Pass;`). */
const CONNECTION_STRING_SECRET_PATTERN =
    /(\b(?:password|passwd|pwd|client[_-]?secret|sharedaccesskey|accountkey)\b)(\s*=\s*)(?!(?:"|'|\[REDACTED))([^;\r\n"'&}]+)(?=;)/gi;

/** Pattern scrubbing trailing semicolon-preceded connection-string passwords/keys (e.g. `Server=db;Password=My Secret Pass`). */
const CONNECTION_STRING_TRAILING_SECRET_PATTERN =
    /(;\s*(?:password|passwd|pwd|client[_-]?secret|sharedaccesskey|accountkey)\b)(\s*=\s*)(?!(?:"|'|\[REDACTED))([^;\r\n"'&}]+)/gi;

/** Pattern scrubbing key=value, key: value, and JSON `"key":"value"` secret assignments (handling escaped quotes). */
const KEY_VALUE_SECRET_PATTERN = new RegExp(
    `(["']?)\\b(${SECRET_KEY_NAMES})\\b\\1(\\s*[=:]\\s*)(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)'|(?!\\[REDACTED(?:_[A-Z]+)?\\])([^\\s,;&}\\]"']+))`,
    'gi',
);

/** Pattern scrubbing email addresses. */
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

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
    let result = input;
    result = result.replace(
        URL_USERINFO_PATTERN,
        (_match, scheme: string, user: string) => `${scheme}${user}:${REDACTED_VALUE}@`,
    );
    result = result.replace(
        ESCAPED_JSON_SECRET_PATTERN,
        (_match, bs1: string, key: string, bs2: string, sep: string, bs3: string, _val: string, bs4: string) =>
            `${bs1}"${key}${bs2}"${sep}${bs3}"${REDACTED_VALUE}${bs4}"`,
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
    result = result.replace(JWT_PATTERN, REDACTED_JWT);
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
    result = result.replace(PREFIXED_API_KEY_PATTERN, REDACTED_KEY);
    result = result.replace(EMAIL_PATTERN, REDACTED_EMAIL);
    return result;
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
