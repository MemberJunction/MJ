/**
 * @fileoverview Carrier-neutral helpers shared by the REST-based SMS/MMS providers (Telnyx, SignalWire, …):
 * E.164 normalization, phone-number masking for logs, secret redaction for error text, `Retry-After`
 * parsing, and a `fetch` wrapper that honours `Retry-After` on throttled requests.
 *
 * Everything here is transport-neutral (`fetch` + timers only, no Node built-ins), so it is safe in any
 * package that already depends on `@memberjunction/communication-types`.
 *
 * @module @memberjunction/communication-types
 */

/** ITU-T E.164: a `+`, a non-zero country-code digit, and at most 15 digits in total (7 is the shortest real-world number). */
const E164_PATTERN = /^\+[1-9]\d{6,14}$/;

/** Characters people put in phone numbers for readability that carry no meaning. */
const PHONE_FORMATTING_CHARACTERS = /[\s().\-/]/g;

/** A NANP national significant number (area code + subscriber number) is exactly 10 digits. */
const NANP_NATIONAL_NUMBER_LENGTH = 10;

/** Secrets shorter than this are not credentials; replacing them everywhere would garble the message being redacted. */
const MIN_REDACTABLE_SECRET_LENGTH = 4;

/** The marker that replaces a secret in redacted text. */
export const REDACTED_MARKER = '[REDACTED]';

/** Whether a string is a plausible E.164 number: `+`, a non-zero first digit, 7–15 digits total. */
export function IsValidE164(value: string | null | undefined): boolean {
    return typeof value === 'string' && E164_PATTERN.test(value);
}

/**
 * Normalizes a phone number to E.164, or returns `null` when it cannot be made into one.
 *
 * - Formatting characters (spaces, dots, dashes, slashes, parentheses) are dropped.
 * - A leading `00` international access prefix becomes `+`.
 * - A number without a `+` gets `defaultCountryCallingCode` prepended (e.g. `'1'` for NANP). Without one, a bare
 *   number is ambiguous and is rejected rather than guessed. For NANP, a leading trunk `1` on an 11-digit number is
 *   not doubled.
 *
 * @param value The number as stored or typed.
 * @param defaultCountryCallingCode Country calling code digits (no `+`) applied to numbers that carry none.
 */
export function NormalizeE164(value: string | null | undefined, defaultCountryCallingCode?: string | null): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const compact = value.trim().replace(PHONE_FORMATTING_CHARACTERS, '');
    if (compact.length === 0) {
        return null;
    }
    const candidate = toInternationalForm(compact, defaultCountryCallingCode);
    return candidate && IsValidE164(candidate) ? candidate : null;
}

/** Turns a compacted number into `+<digits>` form, or `null` when the country cannot be known. */
function toInternationalForm(compact: string, defaultCountryCallingCode?: string | null): string | null {
    if (compact.startsWith('+')) {
        return compact;
    }
    if (compact.startsWith('00')) {
        return `+${compact.slice(2)}`;
    }
    const countryCode = (defaultCountryCallingCode ?? '').trim().replace(/^\+/, '');
    if (!/^[1-9]\d{0,2}$/.test(countryCode) || !/^\d+$/.test(compact)) {
        return null;
    }
    const alreadyHasNanpTrunkPrefix = countryCode === '1' && compact.length === NANP_NATIONAL_NUMBER_LENGTH + 1 && compact.startsWith('1');
    return alreadyHasNanpTrunkPrefix ? `+${compact}` : `+${countryCode}${compact}`;
}

/** Masks a phone number (or any identifier) for logs: everything but the last four characters becomes `*`. */
export function MaskPhoneNumber(value: string | null | undefined): string {
    const trimmed = (value ?? '').trim();
    const visibleSuffixLength = 4; // the last four digits are the conventional, non-identifying log suffix
    if (trimmed.length <= visibleSuffixLength) {
        return '*'.repeat(trimmed.length);
    }
    return '*'.repeat(trimmed.length - visibleSuffixLength) + trimmed.slice(-visibleSuffixLength);
}

/**
 * Replaces every occurrence of each secret in `text` with {@link REDACTED_MARKER}. Use it on any provider error text
 * before it is logged or returned: carriers and HTTP stacks sometimes echo request headers or credentials back.
 * Empty and very short values are ignored (they are not credentials).
 */
export function RedactSecrets(text: string, secrets: ReadonlyArray<string | null | undefined>): string {
    let redacted = text;
    const ordered = secrets
        .filter((s): s is string => typeof s === 'string' && s.length >= MIN_REDACTABLE_SECRET_LENGTH)
        .sort((a, b) => b.length - a.length); // longest first, so a secret that contains another is replaced whole
    for (const secret of ordered) {
        redacted = redacted.split(secret).join(REDACTED_MARKER);
    }
    return redacted;
}

/**
 * Parses an HTTP `Retry-After` header (RFC 9110 §10.2.3): either delta-seconds or an HTTP-date.
 *
 * @returns The wait in milliseconds (never negative), or `null` when the header is absent or unparseable.
 */
export function ParseRetryAfterMs(header: string | null | undefined, nowMs: number = Date.now()): number | null {
    const value = (header ?? '').trim();
    if (value.length === 0) {
        return null;
    }
    if (/^\d+$/.test(value)) {
        return Number(value) * 1000;
    }
    // An HTTP-date always names the weekday/month; this also stops Date.parse from reading '-1' as the year -1.
    const at = /[a-z]/i.test(value) ? Date.parse(value) : Number.NaN;
    if (Number.isNaN(at)) {
        return null;
    }
    return Math.max(0, at - nowMs);
}

/** HTTP statuses after which a carrier has told us the request was NOT processed, so resending cannot duplicate a message. */
export const RETRYABLE_THROTTLE_STATUSES: ReadonlySet<number> = new Set([429, 503]);

/** Options for {@link FetchWithRetryAfter}. */
export interface RetryAfterFetchOptions {
    /** Total attempts including the first. */
    MaxAttempts?: number;
    /** A `Retry-After` longer than this is not waited out; the throttled response is returned to the caller instead. */
    MaxRetryDelayMs?: number;
    /** Wait used when a throttled response carries no usable `Retry-After`. */
    DefaultRetryDelayMs?: number;
    /** Injectable sleep (tests). */
    Sleep?: (ms: number) => Promise<void>;
    /** Injectable clock (tests), used to resolve HTTP-date `Retry-After` values. */
    Now?: () => number;
    /** Injectable fetch (tests); defaults to the global `fetch`. */
    FetchImpl?: typeof fetch;
}

/** Fallback attempt budget: the first try plus two retries is enough to ride out a short carrier rate-limit window. */
export const DEFAULT_RETRY_AFTER_MAX_ATTEMPTS = 3;
/** Fallback ceiling on a single wait (30s): longer than that, an interactive send should fail fast and surface the throttle. */
export const DEFAULT_RETRY_AFTER_MAX_DELAY_MS = 30_000;
/** Fallback wait (1s) when a 429/503 omits `Retry-After`; carriers' per-second rate limits reset on that boundary. */
export const DEFAULT_RETRY_AFTER_FALLBACK_DELAY_MS = 1_000;

/**
 * `fetch` that retries ONLY on 429 / 503 — the statuses where the carrier declares the request unprocessed — waiting
 * for `Retry-After` (bounded by {@link RetryAfterFetchOptions.MaxRetryDelayMs}). Any other status, and any network
 * error, is returned/thrown as-is: retrying a POST whose outcome is unknown could send an SMS twice.
 */
export async function FetchWithRetryAfter(url: string, init: RequestInit, options: RetryAfterFetchOptions = {}): Promise<Response> {
    const maxAttempts = Math.max(1, options.MaxAttempts ?? DEFAULT_RETRY_AFTER_MAX_ATTEMPTS);
    const maxDelay = options.MaxRetryDelayMs ?? DEFAULT_RETRY_AFTER_MAX_DELAY_MS;
    const fallbackDelay = options.DefaultRetryDelayMs ?? DEFAULT_RETRY_AFTER_FALLBACK_DELAY_MS;
    const sleep = options.Sleep ?? defaultSleep;
    const now = options.Now ?? Date.now;
    const doFetch = options.FetchImpl ?? fetch;

    let attempt = 1;
    for (;;) {
        const response = await doFetch(url, init);
        if (!RETRYABLE_THROTTLE_STATUSES.has(response.status) || attempt >= maxAttempts) {
            return response;
        }
        const delay = ParseRetryAfterMs(response.headers.get('retry-after'), now()) ?? fallbackDelay;
        if (delay > maxDelay) {
            return response;
        }
        await drainBody(response);
        await sleep(delay);
        attempt++;
    }
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Releases a discarded response's body so the underlying connection can be reused. */
async function drainBody(response: Response): Promise<void> {
    try {
        await response.arrayBuffer();
    } catch {
        // The body was already consumed or the stream errored; nothing to release.
    }
}

/** Reads a `string[]` of http(s) media URLs from untyped message context data (`ContextData.mediaUrls`). */
export function ReadMediaUrls(contextData: Record<string, unknown> | null | undefined): string[] {
    const raw = contextData?.mediaUrls;
    if (!Array.isArray(raw)) {
        return [];
    }
    return raw.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u.trim())).map((u) => u.trim());
}

/**
 * Provider slugs (the `:providerKey` of `/comms/inbound/...`) of SMS carriers MJ ships or recognizes. Used where a
 * webhook's channel must be inferred from the provider alone (no subscription says which base message type it is).
 */
export const SMS_CARRIER_PROVIDER_KEYS: ReadonlySet<string> = new Set(['twilio', 'telnyx', 'signalwire', 'vonage', 'plivo', 'bandwidth', 'sinch']);

/** True when a provider slug names an SMS carrier (case-insensitive). */
export function IsSmsCarrierProviderKey(providerKey: string | null | undefined): boolean {
    return SMS_CARRIER_PROVIDER_KEYS.has((providerKey ?? '').trim().toLowerCase());
}
