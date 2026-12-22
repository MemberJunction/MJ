/**
 * @fileoverview Deterministic PII and secret scrubber for Run Tape extraction and verification.
 * @module @memberjunction/testing-engine
 */

import type {
    RedactionCategory,
    RedactionHitsSummary,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';

/** Default strict PII/secret redaction profile applied when none is specified. */
export const DEFAULT_REDACTION_PROFILE_ID = 'mj-pii-strict-v2' as const;

/** A single regex-based redaction rule evaluated in priority order. */
export interface RedactionRule {
    /** Stable rule identifier. */
    Id: string;
    /** Category bucket incremented in {@link RedactionHitsSummary}. */
    Category: RedactionCategory;
    /** Placeholder prefix (formatted as `__<PREFIX>_<N>__`). */
    PlaceholderPrefix: string;
    /** Global regex matching sensitive substrings (never matches already-scrubbed tokens). */
    Pattern: RegExp;
    /** Optional post-match validator (e.g. Luhn check for credit cards). */
    ValidateMatch?: (match: string) => boolean;
}

/** Named redaction profile containing regex rules and sensitive object key names. */
export interface RedactionProfile {
    /** Profile identifier persisted on tapes and outputs. */
    Id: string;
    /** Regex rules applied sequentially to every string value. */
    Rules: RedactionRule[];
    /** Lower-cased property keys whose entire value is redacted unconditionally. */
    SensitiveKeys: ReadonlySet<string>;
}

/** Result returned by {@link PIIScrubber.ScrubValue}. */
export interface ScrubResult<T extends RunTapeValue = RunTapeValue> {
    /** Scrubbed, JSON-safe value. */
    Value: T;
    /** Aggregated count of replacements performed. */
    Hits: RedactionHitsSummary;
    /** Object paths that contained at least one redacted value. */
    RedactedPaths: string[];
    /** Whether a post-scrub verification scan confirmed zero remaining sensitive matches. */
    VerifiedClean: boolean;
}

/** Lower-cased object keys whose values are always redacted regardless of string pattern. */
export const DEFAULT_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
    'authorization',
    'proxy-authorization',
    'auth',
    'authheader',
    'auth_header',
    'authtoken',
    'auth_token',
    'apikey',
    'api_key',
    'api-key',
    'x-api-key',
    'token',
    'accesstoken',
    'access_token',
    'access-token',
    'refreshtoken',
    'refresh_token',
    'refresh-token',
    'sessiontoken',
    'session_token',
    'id_token',
    'clientsecret',
    'client_secret',
    'client-secret',
    'password',
    'passwd',
    'secret',
    'cookie',
    'set-cookie',
    'bearer',
    'ssn',
    'socialsecuritynumber',
    'taxid',
    'tax_id',
    'ein',
    'creditcard',
    'credit_card',
    'cardnumber',
    'card_number',
    'cvv',
    'privatekey',
    'private_key',
]);

const PLACEHOLDER_REGEX = /^__[A-Z_]+_\d+__$/;
const DEFAULT_MAX_DEPTH = 64; // Maximum JSON recursion depth to guard against pathological payloads

function parseJsonContainer(raw: string): Record<string, unknown> | unknown[] | undefined {
    const trimmed = raw.trim();
    const isObject = trimmed.startsWith('{') && trimmed.endsWith('}');
    const isArray = trimmed.startsWith('[') && trimmed.endsWith(']');
    if (!isObject && !isArray) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed !== null && typeof parsed === 'object') {
            return parsed as Record<string, unknown> | unknown[];
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function passesLuhnCheck(raw: string): boolean {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) {
        return false;
    }
    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let digit = Number(digits[i]);
        if (shouldDouble) {
            digit *= 2;
            if (digit > 9) {
                digit -= 9;
            }
        }
        sum += digit;
        shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
}

/** Strict default redaction rules covering credentials, tokens, emails, SSNs, cards, and phones. */
export function CreateDefaultRedactionRules(): RedactionRule[] {
    return [
        {
            Id: 'bearer-header',
            Category: 'token',
            PlaceholderPrefix: 'TOKEN',
            Pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
        },
        {
            Id: 'jwt',
            Category: 'token',
            PlaceholderPrefix: 'TOKEN',
            Pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
        },
        {
            Id: 'mj-api-key',
            Category: 'api_key',
            PlaceholderPrefix: 'APIKEY',
            Pattern: /(?<![A-Za-z0-9])mj_sk_[A-Za-z0-9_-]{6,}(?![A-Za-z0-9_-])/g,
        },
        {
            Id: 'provider-api-key',
            Category: 'api_key',
            PlaceholderPrefix: 'APIKEY',
            Pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{25,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g,
        },
        {
            Id: 'ssn',
            Category: 'ssn',
            PlaceholderPrefix: 'SSN',
            Pattern: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
        },
        {
            Id: 'email',
            Category: 'email',
            PlaceholderPrefix: 'EMAIL',
            Pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
        },
        {
            Id: 'credit-card',
            Category: 'credit_card',
            PlaceholderPrefix: 'CARD',
            Pattern: /\b(?:\d[ -]*?){13,19}\b/g,
            ValidateMatch: passesLuhnCheck,
        },
        {
            Id: 'phone-us-intl',
            Category: 'phone',
            PlaceholderPrefix: 'PHONE',
            Pattern: /(?<![A-Za-z0-9])(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?![A-Za-z0-9])/g,
        },
    ];
}

/** Returns the default strict redaction profile (`mj-pii-strict-v2`). */
export function CreateDefaultRedactionProfile(profileId: string = DEFAULT_REDACTION_PROFILE_ID): RedactionProfile {
    return {
        Id: profileId,
        Rules: CreateDefaultRedactionRules(),
        SensitiveKeys: DEFAULT_SENSITIVE_KEYS,
    };
}

/** Creates a zeroed {@link RedactionHitsSummary}. */
export function EmptyRedactionHits(): RedactionHitsSummary {
    return {
        Emails: 0,
        Ssns: 0,
        Tokens: 0,
        ApiKeys: 0,
        Phones: 0,
        CreditCards: 0,
        SecretFields: 0,
        Custom: 0,
        Total: 0,
    };
}

function incrementHit(hits: RedactionHitsSummary, category: RedactionCategory): void {
    switch (category) {
        case 'email':
            hits.Emails++;
            break;
        case 'ssn':
            hits.Ssns++;
            break;
        case 'token':
            hits.Tokens++;
            break;
        case 'api_key':
            hits.ApiKeys++;
            break;
        case 'phone':
            hits.Phones++;
            break;
        case 'credit_card':
            hits.CreditCards++;
            break;
        case 'secret_field':
            hits.SecretFields++;
            break;
        case 'custom':
        default:
            hits.Custom++;
            break;
    }
    hits.Total++;
}

function cloneGlobalRegex(pattern: RegExp): RegExp {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    return new RegExp(pattern.source, flags);
}

/**
 * Deterministic, stateful-per-tape PII scrubber. Identical raw values map to the same
 * placeholder index (e.g. `__EMAIL_1__`) within one scrubber instance so side-by-side
 * base vs. replay diffs stay readable and reproducible without exposing raw PII.
 */
export class PIIScrubber {
    private readonly profile: RedactionProfile;
    private readonly placeholderMaps = new Map<string, Map<string, string>>();
    private readonly hits: RedactionHitsSummary = EmptyRedactionHits();
    private readonly redactedPaths = new Set<string>();
    private readonly maxDepth: number;

    constructor(profile?: RedactionProfile, maxDepth: number = DEFAULT_MAX_DEPTH) {
        this.profile = profile ?? CreateDefaultRedactionProfile();
        this.maxDepth = maxDepth;
    }

    /** Profile identifier used by this scrubber. */
    public get ProfileId(): string {
        return this.profile.Id;
    }

    /** Current cumulative redaction hit counts. */
    public GetHits(): RedactionHitsSummary {
        return { ...this.hits };
    }

    /** Sorted list of unique property paths redacted by this scrubber. */
    public GetRedactedPaths(): string[] {
        return Array.from(this.redactedPaths).sort();
    }

    /**
     * Scrubs a single string value using all rules in the active profile.
     * Already-emitted placeholders (`__EMAIL_1__`, etc.) are left untouched.
     */
    public ScrubString(input: string, path: string = 'value'): string {
        if (!input || PLACEHOLDER_REGEX.test(input)) {
            return input;
        }
        let result = input;
        for (const rule of this.profile.Rules) {
            result = this.applyRule(result, rule, path);
        }
        return result;
    }

    /**
     * Deeply scrubs an arbitrary value into a cycle-safe, JSON-compatible {@link RunTapeValue}.
     */
    public ScrubJsonValue(value: unknown, path: string = 'root'): RunTapeValue {
        const seen = new WeakSet<object>();
        return this.scrubRecursive(value, path, seen, 0);
    }

    /**
     * Convenience wrapper that scrubs a value and immediately executes a post-scrub
     * verification pass to guarantee `VerifiedClean`.
     */
    public ScrubValue(value: unknown, path: string = 'root'): ScrubResult {
        const scrubbed = this.ScrubJsonValue(value, path);
        return {
            Value: scrubbed,
            Hits: this.GetHits(),
            RedactedPaths: this.GetRedactedPaths(),
            VerifiedClean: this.VerifyClean(scrubbed),
        };
    }

    /**
     * Performs a read-only verification scan over a scrubbed value. Returns `true` only when
     * no sensitive regex rule matches any string inside the value and no sensitive object key
     * carries a non-placeholder value.
     */
    public VerifyClean(value: RunTapeValue): boolean {
        const seen = new WeakSet<object>();
        return this.verifyRecursive(value, seen, 0);
    }

    private applyRule(text: string, rule: RedactionRule, path: string): string {
        const regex = cloneGlobalRegex(rule.Pattern);
        return text.replace(regex, (match) => {
            if (PLACEHOLDER_REGEX.test(match)) {
                return match;
            }
            if (rule.ValidateMatch && !rule.ValidateMatch(match)) {
                return match;
            }
            const placeholder = this.getOrCreatePlaceholder(rule.PlaceholderPrefix, match);
            incrementHit(this.hits, rule.Category);
            this.redactedPaths.add(path);
            return placeholder;
        });
    }

    private getOrCreatePlaceholder(prefix: string, rawMatch: string): string {
        let bucket = this.placeholderMaps.get(prefix);
        if (!bucket) {
            bucket = new Map<string, string>();
            this.placeholderMaps.set(prefix, bucket);
        }
        const normalized = rawMatch.trim().toLowerCase();
        const existing = bucket.get(normalized);
        if (existing) {
            return existing;
        }
        const placeholder = `__${prefix}_${bucket.size + 1}__`;
        bucket.set(normalized, placeholder);
        return placeholder;
    }

    private scrubRecursive(
        value: unknown,
        path: string,
        seen: WeakSet<object>,
        depth: number,
    ): RunTapeValue {
        if (value === null || value === undefined) {
            return null;
        }
        if (typeof value === 'string') {
            return this.scrubStringOrJson(value, path, seen, depth);
        }
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
                return null;
            }
            const asText = String(value);
            const scrubbed = this.ScrubString(asText, path);
            return scrubbed !== asText ? scrubbed : value;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? null : value.toISOString();
        }
        if (typeof value !== 'object') {
            return this.ScrubString(String(value), path);
        }
        if (depth >= this.maxDepth || seen.has(value)) {
            return '[TRUNCATED_CYCLE]';
        }
        seen.add(value);
        try {
            if (Array.isArray(value)) {
                return value.map((item, idx) => this.scrubRecursive(item, `${path}[${idx}]`, seen, depth + 1));
            }
            const out: { [key: string]: RunTapeValue } = {};
            const keys = Object.keys(value as Record<string, unknown>).sort();
            for (const key of keys) {
                const isSensitive = this.isSensitiveKey(key);
                const scrubbedKey = this.scrubObjectKey(key, `${path}.$key`, out);
                const childPath = `${path}.${scrubbedKey}`;
                const rawChild = (value as Record<string, unknown>)[key];
                if (isSensitive && rawChild !== null && rawChild !== undefined && rawChild !== '') {
                    out[scrubbedKey] = this.redactSecretField(key, rawChild, childPath);
                } else {
                    out[scrubbedKey] = this.scrubRecursive(rawChild, childPath, seen, depth + 1);
                }
            }
            return out;
        } finally {
            seen.delete(value);
        }
    }

    private redactSecretField(key: string, rawValue: unknown, path: string): string {
        const serialized = typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue);
        if (PLACEHOLDER_REGEX.test(serialized)) {
            return serialized;
        }
        const prefix = key.toLowerCase().includes('token') || key.toLowerCase().includes('auth')
            ? 'TOKEN'
            : key.toLowerCase().includes('ssn') || key.toLowerCase().includes('tax')
                ? 'SSN'
                : 'SECRET';
        const placeholder = this.getOrCreatePlaceholder(prefix, `${key}:${serialized}`);
        incrementHit(this.hits, 'secret_field');
        this.redactedPaths.add(path);
        return placeholder;
    }

    private isSensitiveKey(key: string): boolean {
        return this.profile.SensitiveKeys.has(key.trim().toLowerCase());
    }

    private scrubStringOrJson(
        text: string,
        path: string,
        seen: WeakSet<object>,
        depth: number,
    ): string {
        if (!text || PLACEHOLDER_REGEX.test(text)) {
            return text;
        }
        if (depth < this.maxDepth) {
            const parsed = parseJsonContainer(text);
            if (parsed !== undefined) {
                const hitsBefore = this.hits.Total;
                const scrubbed = this.scrubRecursive(parsed, `${path}.$json`, seen, depth + 1);
                if (this.hits.Total > hitsBefore) {
                    return JSON.stringify(scrubbed);
                }
            }
        }
        return this.ScrubString(text, path);
    }

    private scrubObjectKey(
        rawKey: string,
        keyPath: string,
        target: { [key: string]: RunTapeValue },
    ): string {
        const scrubbed = this.ScrubString(rawKey, keyPath);
        if (scrubbed === rawKey || !Object.prototype.hasOwnProperty.call(target, scrubbed)) {
            return scrubbed;
        }
        let suffix = 2;
        while (Object.prototype.hasOwnProperty.call(target, `${scrubbed}#${suffix}`)) {
            suffix++;
        }
        return `${scrubbed}#${suffix}`;
    }

    private verifyRecursive(value: RunTapeValue, seen: WeakSet<object>, depth: number): boolean {
        if (value === null || typeof value === 'boolean') {
            return true;
        }
        if (typeof value === 'number') {
            return !Number.isFinite(value) || this.isStringClean(String(value));
        }
        if (typeof value === 'string') {
            if (!this.isStringClean(value)) {
                return false;
            }
            if (depth < this.maxDepth) {
                const parsed = parseJsonContainer(value);
                if (parsed !== undefined) {
                    return this.verifyRecursive(parsed as RunTapeValue, seen, depth + 1);
                }
            }
            return true;
        }
        if (depth >= this.maxDepth || seen.has(value)) {
            return true;
        }
        seen.add(value);
        try {
            if (Array.isArray(value)) {
                return value.every((item) => this.verifyRecursive(item, seen, depth + 1));
            }
            for (const [key, child] of Object.entries(value)) {
                if (!this.isStringClean(key)) {
                    return false;
                }
                if (this.isSensitiveKey(key) && child !== null && child !== '') {
                    if (typeof child !== 'string' || !PLACEHOLDER_REGEX.test(child)) {
                        return false;
                    }
                    continue;
                }
                if (!this.verifyRecursive(child, seen, depth + 1)) {
                    return false;
                }
            }
            return true;
        } finally {
            seen.delete(value);
        }
    }

    private isStringClean(text: string): boolean {
        if (!text || PLACEHOLDER_REGEX.test(text)) {
            return true;
        }
        for (const rule of this.profile.Rules) {
            const regex = cloneGlobalRegex(rule.Pattern);
            let match: RegExpExecArray | null = regex.exec(text);
            while (match !== null) {
                const candidate = match[0];
                if (!PLACEHOLDER_REGEX.test(candidate)) {
                    if (!rule.ValidateMatch || rule.ValidateMatch(candidate)) {
                        return false;
                    }
                }
                match = regex.exec(text);
            }
        }
        return true;
    }
}
