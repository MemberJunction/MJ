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
    /** Optional post-match validator (e.g. Luhn + IIN check for credit cards). */
    ValidateMatch?: (match: string, groups: string[]) => boolean;
    /**
     * Optional 1-based capture group index holding ONLY the secret value when the regex
     * includes a readable prefix (e.g. `X-API-Key: <val>` or `api_key=<val>`). When set,
     * the prefix is preserved and only the captured value is replaced/verified.
     */
    ValueGroup?: number;
    /**
     * Optional embedded-span finder invoked when a full match fails {@link ValidateMatch}.
     * Returns non-overlapping character ranges within the match that should be redacted/flagged
     * while preserving surrounding text.
     */
    FindSpans?: (match: string) => Array<{ Start: number; End: number; Raw: string }>;
    /**
     * Optional linear-time full-text scanner used instead of {@link Pattern} by
     * {@link PIIScrubber} when a rule cannot be expressed cleanly without regex backtracking
     * risk while preserving exact boundary semantics.
     */
    ScanText?: (text: string) => Array<{ Start: number; End: number; Raw: string }>;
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
    'proxyauthorization',
    'auth',
    'authheader',
    'auth_header',
    'authorizationheader',
    'authorization_header',
    'authtoken',
    'auth_token',
    'auth-token',
    'x-auth-token',
    'x-access-token',
    'x-webhook-secret',
    'x-goog-api-key',
    'ocp-apim-subscription-key',
    'private-token',
    'apikey',
    'api_key',
    'api-key',
    'x-api-key',
    'x-api-token',
    'apisecret',
    'api_secret',
    'api-secret',
    'apitoken',
    'api_token',
    'api-token',
    'token',
    'accesstoken',
    'access_token',
    'access-token',
    'refreshtoken',
    'refresh_token',
    'refresh-token',
    'sessiontoken',
    'session_token',
    'session-token',
    'id_token',
    'idtoken',
    'id-token',
    'bearertoken',
    'bearer_token',
    'oauthtoken',
    'oauth_token',
    'csrftoken',
    'csrf_token',
    'clientsecret',
    'client_secret',
    'client-secret',
    'webhooksecret',
    'webhook_secret',
    'webhook-secret',
    'signingsecret',
    'signing_secret',
    'signing-secret',
    'sharedsecret',
    'shared_secret',
    'appsecret',
    'app_secret',
    'consumersecret',
    'consumer_secret',
    'jwtsecret',
    'jwt_secret',
    'totpsecret',
    'totp_secret',
    'mfasecret',
    'mfa_secret',
    'otpsecret',
    'otp_secret',
    'password',
    'passwordhash',
    'password_hash',
    'passwordsalt',
    'password_salt',
    'passwd',
    'passphrase',
    'pwd',
    'dbpassword',
    'db_password',
    'smtppassword',
    'smtp_password',
    'userpassword',
    'user_password',
    'secret',
    'secrets',
    'secretkey',
    'secret_key',
    'secret-key',
    'secretaccesskey',
    'secret_access_key',
    'accesskeyid',
    'access_key_id',
    'signingkey',
    'signing_key',
    'encryptionkey',
    'encryption_key',
    'masterkey',
    'master_key',
    'subscriptionkey',
    'subscription_key',
    'serviceaccountkey',
    'service_account_key',
    'licensekey',
    'license_key',
    'sshkey',
    'ssh_key',
    'pemkey',
    'pem_key',
    'credential',
    'credentials',
    'connectionstring',
    'connection_string',
    'connstr',
    'conn_str',
    'databaseurl',
    'database_url',
    'dburl',
    'db_url',
    'redisurl',
    'redis_url',
    'mongouri',
    'mongo_uri',
    'mongodburi',
    'mongodb_uri',
    'dsn',
    'basicauth',
    'basic_auth',
    'cookie',
    'cookies',
    'set-cookie',
    'setcookie',
    'bearer',
    'ssn',
    'socialsecuritynumber',
    'social_security_number',
    'taxid',
    'tax_id',
    'ein',
    'creditcard',
    'credit_card',
    'cardnumber',
    'card_number',
    'ccnumber',
    'cc_number',
    'cvv',
    'cvc',
    'securitycode',
    'security_code',
    'iban',
    'routingnumber',
    'routing_number',
    'accountnumber',
    'account_number',
    'privatekey',
    'private_key',
    'private-key',
]);

const SENSITIVE_SUFFIX_TOKENS: ReadonlySet<string> = new Set([
    'password',
    'passwd',
    'passphrase',
    'secret',
    'token',
    'authorization',
    'credential',
    'credentials',
    'cookie',
    'ssn',
    'cvv',
    'cvc',
    'apikey',
    'passcode',
    'pin',
    'connectionstring',
]);

const SENSITIVE_TWO_TOKEN_SUFFIXES: ReadonlySet<string> = new Set([
    'api_key',
    'api_key_hash',
    'api_secret',
    'password_hash',
    'password_salt',
    'secret_hash',
    'token_hash',
    'private_key',
    'secret_key',
    'access_key',
    'signing_key',
    'encryption_key',
    'decryption_key',
    'master_key',
    'auth_key',
    'auth_header',
    'authorization_header',
    'subscription_key',
    'license_key',
    'consumer_key',
    'client_key',
    'ssh_key',
    'pem_key',
    'hmac_key',
    'kms_key',
    'rsa_key',
    'symmetric_key',
    'service_key',
    'account_key',
    'session_key',
    'bearer_key',
    'connection_string',
    'database_url',
    'db_url',
    'redis_url',
    'mongo_uri',
    'mongodb_uri',
    'amqp_url',
    'smtp_url',
    'basic_auth',
    'card_number',
    'credit_card',
    'security_code',
    'tax_id',
    'routing_number',
    'account_number',
    'set_cookie',
]);

const NON_SECRET_KEY_PREFIXES: ReadonlySet<string> = new Set([
    'has',
    'is',
    'requires',
    'require',
    'allow',
    'supports',
    'enable',
    'use',
]);

const NON_SECRET_TOKEN_QUALIFIERS: ReadonlySet<string> = new Set([
    'next',
    'page',
    'pagination',
    'continuation',
    'cursor',
    'cancel',
    'cancellation',
]);

const PAIR_NAME_KEYS: ReadonlySet<string> = new Set([
    'name',
    'key',
    'paramname',
    'param_name',
    'parametername',
    'parameter_name',
    'headername',
    'header_name',
    'fieldname',
    'field_name',
]);

const PAIR_VALUE_KEYS: ReadonlySet<string> = new Set([
    'value',
    'paramvalue',
    'param_value',
    'parametervalue',
    'parameter_value',
    'headervalue',
    'header_value',
    'fieldvalue',
    'field_value',
]);

const PLACEHOLDER_REGEX = /^__[A-Z_]+_\d+__$/;
const LITERAL_NON_SECRET_VALUE_REGEX = /^(?:""|''|null|undefined|true|false)$/i;
const DEFAULT_MAX_DEPTH = 64; // Maximum JSON recursion depth to guard against pathological payloads

function tokenizeKey(key: string): string[] {
    return key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 0);
}

function matchesSensitiveKeyTokens(key: string, value?: unknown): boolean {
    const tokens = tokenizeKey(key);
    if (tokens.length === 0) {
        return false;
    }
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    if (typeof value === 'boolean' && NON_SECRET_KEY_PREFIXES.has(first)) {
        return false;
    }
    if (last === 'token' && tokens.length >= 2 && NON_SECRET_TOKEN_QUALIFIERS.has(tokens[tokens.length - 2])) {
        return false;
    }
    if (tokens.length >= 2 && SENSITIVE_TWO_TOKEN_SUFFIXES.has(`${tokens[tokens.length - 2]}_${last}`)) {
        return true;
    }
    if (SENSITIVE_SUFFIX_TOKENS.has(last)) {
        // Avoid redacting metadata descriptors like tokenType/tokenCount/maxTokens/apiKeyConfigured (handled by last token)
        return true;
    }
    return false;
}

function findNamedValuePair(obj: Record<string, unknown>): { name: string; valueKey: string } | undefined {
    const entries = Object.keys(obj);
    let nameValue: string | undefined;
    let valueKey: string | undefined;
    for (const key of entries) {
        const lower = key.trim().toLowerCase();
        if (nameValue === undefined && PAIR_NAME_KEYS.has(lower) && typeof obj[key] === 'string') {
            nameValue = obj[key] as string;
        } else if (valueKey === undefined && PAIR_VALUE_KEYS.has(lower)) {
            valueKey = key;
        }
    }
    if (nameValue !== undefined && valueKey !== undefined) {
        return { name: nameValue, valueKey };
    }
    return undefined;
}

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

function matchesCardNetworkIIN(digits: string): boolean {
    const len = digits.length;
    if (digits.startsWith('4')) {
        return len === 13 || len === 16 || len === 19;
    }
    const prefix2 = Number(digits.slice(0, 2));
    const prefix3 = Number(digits.slice(0, 3));
    const prefix4 = Number(digits.slice(0, 4));
    const prefix6 = Number(digits.slice(0, 6));
    // Mastercard
    if (len === 16 && ((prefix2 >= 51 && prefix2 <= 55) || (prefix4 >= 2221 && prefix4 <= 2720))) {
        return true;
    }
    // American Express
    if (len === 15 && (prefix2 === 34 || prefix2 === 37)) {
        return true;
    }
    // Discover
    if (
        (len === 16 || len === 19)
        && (prefix4 === 6011 || prefix2 === 65 || (prefix3 >= 644 && prefix3 <= 649) || (prefix6 >= 622126 && prefix6 <= 622925))
    ) {
        return true;
    }
    // Diners Club
    if ((len === 14 || len === 16) && ((prefix3 >= 300 && prefix3 <= 305) || prefix2 === 36 || prefix2 === 38 || prefix2 === 39)) {
        return true;
    }
    // JCB
    if (len >= 16 && len <= 19 && prefix4 >= 3528 && prefix4 <= 3589) {
        return true;
    }
    // UnionPay
    if (len >= 16 && len <= 19 && prefix2 === 62) {
        return true;
    }
    // Maestro
    if (
        len >= 13 && len <= 19
        && (prefix4 === 5018 || prefix4 === 5020 || prefix4 === 5038 || prefix4 === 5893
            || prefix4 === 6304 || prefix4 === 6759 || prefix4 === 6761 || prefix4 === 6762 || prefix4 === 6763)
    ) {
        return true;
    }
    return false;
}

interface DigitGroup {
    Start: number;
    End: number;
    Digits: string;
}

const CREDIT_CARD_MIN_DIGITS = 13; // Shortest valid PAN length (Visa/Maestro)
const CREDIT_CARD_MAX_DIGITS = 19; // Longest valid PAN length (ISO/IEC 7812)
const CARD_IIN_FIRST_DIGITS: ReadonlySet<string> = new Set(['2', '3', '4', '5', '6']);
const JWT_PREFIX = 'eyJ';
const JWT_MIN_PREFIXED_SEGMENT_LEN = 11; // 'eyJ' (3 chars) + minimum 8-char base64url segment body
const JWT_MIN_SIGNATURE_LEN = 8; // Minimum base64url signature length matching legacy jwt rule

function isWordCharCode(code: number): boolean {
    return (code >= 48 && code <= 57)
        || (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || code === 95;
}

function isJwtBase64UrlCharCode(code: number): boolean {
    return isWordCharCode(code) || code === 45;
}

function scanJwtSegmentEnd(text: string, start: number): number {
    let idx = start;
    while (idx < text.length && isJwtBase64UrlCharCode(text.charCodeAt(idx))) {
        idx++;
    }
    return idx;
}

function hasJwtPrefixAt(text: string, index: number): boolean {
    return index + 3 <= text.length
        && text.charCodeAt(index) === 101
        && text.charCodeAt(index + 1) === 121
        && text.charCodeAt(index + 2) === 74;
}

/**
 * Strictly linear O(n) JWT span scanner matching `\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`
 * without regex backtracking when `-` appears repeatedly inside base64url-like runs.
 */
function findJwtSpans(text: string): Array<{ Start: number; End: number; Raw: string }> {
    const spans: Array<{ Start: number; End: number; Raw: string }> = [];
    const len = text.length;
    let cursor = 0;

    while (cursor < len) {
        const eyjIdx = text.indexOf(JWT_PREFIX, cursor);
        if (eyjIdx === -1) {
            break;
        }
        if (eyjIdx > 0 && isWordCharCode(text.charCodeAt(eyjIdx - 1))) {
            cursor = eyjIdx + JWT_PREFIX.length;
            continue;
        }
        const seg1End = scanJwtSegmentEnd(text, eyjIdx);
        if (seg1End - eyjIdx < JWT_MIN_PREFIXED_SEGMENT_LEN || seg1End >= len || text.charCodeAt(seg1End) !== 46) {
            cursor = seg1End;
            continue;
        }
        const seg2Start = seg1End + 1;
        if (!hasJwtPrefixAt(text, seg2Start)) {
            cursor = seg2Start;
            continue;
        }
        const seg2End = scanJwtSegmentEnd(text, seg2Start);
        if (seg2End - seg2Start < JWT_MIN_PREFIXED_SEGMENT_LEN || seg2End >= len || text.charCodeAt(seg2End) !== 46) {
            cursor = seg2Start;
            continue;
        }
        const seg3Start = seg2End + 1;
        const seg3End = scanJwtSegmentEnd(text, seg3Start);
        if (seg3End - seg3Start < JWT_MIN_SIGNATURE_LEN) {
            cursor = seg2Start;
            continue;
        }
        spans.push({ Start: eyjIdx, End: seg3End, Raw: text.slice(eyjIdx, seg3End) });
        cursor = seg3End;
    }
    return spans;
}

function passesCreditCardDigits(digits: string): boolean {
    if (digits.length < CREDIT_CARD_MIN_DIGITS || digits.length > CREDIT_CARD_MAX_DIGITS) {
        return false;
    }
    if (!matchesCardNetworkIIN(digits)) {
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

function passesCreditCardCheck(raw: string): boolean {
    return passesCreditCardDigits(raw.replace(/\D/g, ''));
}

function extractDigitGroups(text: string): DigitGroup[] {
    const groups: DigitGroup[] = [];
    const groupRegex = /\d+/g;
    let groupMatch: RegExpExecArray | null = groupRegex.exec(text);
    while (groupMatch !== null) {
        groups.push({
            Start: groupMatch.index,
            End: groupMatch.index + groupMatch[0].length,
            Digits: groupMatch[0],
        });
        groupMatch = groupRegex.exec(text);
    }
    return groups;
}

function findLongestCardEndGroup(groups: DigitGroup[], startIdx: number): number {
    let digitCount = 0;
    let bestEndIdx = -1;
    let digits: string | undefined;
    for (let endIdx = startIdx; endIdx < groups.length; endIdx++) {
        digitCount += groups[endIdx].Digits.length;
        if (digitCount > CREDIT_CARD_MAX_DIGITS) {
            break;
        }
        if (digitCount >= CREDIT_CARD_MIN_DIGITS) {
            if (digits === undefined) {
                digits = '';
                for (let k = startIdx; k <= endIdx; k++) {
                    digits += groups[k].Digits;
                }
            } else {
                digits += groups[endIdx].Digits;
            }
            if (passesCreditCardDigits(digits)) {
                bestEndIdx = endIdx;
            }
        }
    }
    return bestEndIdx;
}

function findCreditCardSpans(text: string): Array<{ Start: number; End: number; Raw: string }> {
    const spans: Array<{ Start: number; End: number; Raw: string }> = [];
    const groups = extractDigitGroups(text);
    let groupIdx = 0;

    while (groupIdx < groups.length) {
        if (!CARD_IIN_FIRST_DIGITS.has(groups[groupIdx].Digits[0])) {
            groupIdx++;
            continue;
        }
        const matchedEndIdx = findLongestCardEndGroup(groups, groupIdx);
        if (matchedEndIdx !== -1) {
            const start = groups[groupIdx].Start;
            const end = groups[matchedEndIdx].End;
            spans.push({ Start: start, End: end, Raw: text.slice(start, end) });
            groupIdx = matchedEndIdx + 1;
        } else {
            groupIdx++;
        }
    }
    return spans;
}

function unwrapQuotedValue(raw: string): { inner: string; quote: string } {
    if (raw.length >= 4 && raw.startsWith('\\"') && raw.endsWith('\\"')) {
        return { inner: raw.slice(2, -2), quote: '\\"' };
    }
    if (raw.length >= 4 && raw.startsWith("\\'") && raw.endsWith("\\'")) {
        return { inner: raw.slice(2, -2), quote: "\\'" };
    }
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
        return { inner: raw.slice(1, -1), quote: '"' };
    }
    if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
        return { inner: raw.slice(1, -1), quote: "'" };
    }
    return { inner: raw, quote: '' };
}

function isSkippableInlineValue(rawValue: string): boolean {
    const { inner } = unwrapQuotedValue(rawValue.trim());
    const unwrapped = inner.trim();
    if (!unwrapped || PLACEHOLDER_REGEX.test(unwrapped) || LITERAL_NON_SECRET_VALUE_REGEX.test(unwrapped)) {
        return true;
    }
    return false;
}

/** Strict default redaction rules covering credentials, tokens, emails, SSNs, cards, and phones. */
export function CreateDefaultRedactionRules(): RedactionRule[] {
    return [
        {
            Id: 'pem-private-key',
            Category: 'secret_field',
            PlaceholderPrefix: 'SECRET',
            Pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g,
        },
        {
            Id: 'connection-string-credentials',
            Category: 'secret_field',
            PlaceholderPrefix: 'SECRET',
            Pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver|https?):\/\/[^:\s'"\/@]{1,128}:[^@\s'"\/?#]{1,256}@[^\s'"\\]{1,2048}/gi,
        },
        {
            Id: 'bearer-header',
            Category: 'token',
            PlaceholderPrefix: 'TOKEN',
            Pattern: /\bBearer\s+(?!__[A-Z_]+_\d+__)[A-Za-z0-9._~+/=-]{8,}(?![A-Za-z0-9._~+/=-])/gi,
        },
        {
            Id: 'basic-auth-header',
            Category: 'token',
            PlaceholderPrefix: 'TOKEN',
            Pattern: /\bBasic\s+(?!__[A-Z_]+_\d+__)[A-Za-z0-9+/=]{8,}(?![A-Za-z0-9+/=])/gi,
        },
        {
            Id: 'jwt',
            Category: 'token',
            PlaceholderPrefix: 'TOKEN',
            // Non-backtracking pattern for direct rule inspection; PIIScrubber uses ScanText for O(n) \beyJ parity.
            Pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g,
            ScanText: findJwtSpans,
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
            Pattern: /(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{25,}|ya29\.[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|xox[baprs]-[A-Za-z0-9-]{16,}|xapp-[A-Za-z0-9-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,})(?![A-Za-z0-9_-])/g,
        },
        {
            Id: 'http-auth-header',
            Category: 'secret_field',
            PlaceholderPrefix: 'SECRET',
            Pattern: /(?<![A-Za-z0-9_-])((?:\\?["'])?(?:(?:proxy-)?authorization(?:[_-]?header)?|auth[_-]?header|x-api-key|x-api-token|x-auth-token|x-access-token|x-webhook-secret|x-secret|x-hub-signature(?:-256)?|x-goog-api-key|ocp-apim-subscription-key|private-token|set-cookie|cookie)(?:\\?["'])?\s*:\s*)(\\"(?:[^"\\\r\n]|\\[^"\r\n])+\\"|\\'(?:[^'\\\r\n]|\\[^'\r\n])+\\'|"[^"\r\n]+"|'[^'\r\n]+'|[^\r\n,}"'\\]+)/gi,
            ValueGroup: 2,
            ValidateMatch: (_match, groups) => !isSkippableInlineValue(groups[1] ?? ''),
        },
        {
            Id: 'query-param-secret',
            Category: 'secret_field',
            PlaceholderPrefix: 'SECRET',
            Pattern: /([?&](?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|client[_-]?secret|webhook[_-]?secret|secret|password|passwd|passphrase|pwd|authorization|cookie|sig|signature|x-amz-signature|x-amz-security-token)=)([^&\s'"#<>]+)/gi,
            ValueGroup: 2,
            ValidateMatch: (_match, groups) => !isSkippableInlineValue(groups[1] ?? ''),
        },
        {
            Id: 'inline-secret-assignment',
            Category: 'secret_field',
            PlaceholderPrefix: 'SECRET',
            Pattern: /((?:(?:\\?["'])token(?:\\?["'])|(?:\\?["'])?(?:(?:proxy[_-])?authorization(?:[_-]?header)?|auth[_-]?header|x[_-]api[_-](?:key|token)|x[_-]auth[_-]token|x[_-]access[_-]token|x[_-]webhook[_-]secret|x[_-]goog[_-]api[_-]key|ocp[_-]apim[_-]subscription[_-]key|private[_-]token|set[_-]cookie|cookie|api[_-]?key|apikey|api[_-]?secret|client[_-]?secret|webhook[_-]?secret|signing[_-]?secret|access[_-]?token|refresh[_-]?token|session[_-]?token|auth[_-]?token|id[_-]?token|bearer[_-]?token|password|passwd|passphrase|pwd|private[_-]?key|secret[_-]?access[_-]?key|shared[_-]?access[_-]?key|account[_-]?key|secret[_-]?key|secret|connection[_-]?string|database[_-]?url)(?:\\?["'])?)\s*[:=]\s*)(\\"(?:[^"\\\r\n]|\\[^"\r\n])+\\"|\\'(?:[^'\\\r\n]|\\[^'\r\n])+\\'|"[^"\r\n]+"|'[^'\r\n]+'|[^\s,;}\]"'&\\]+)/gi,
            ValueGroup: 2,
            ValidateMatch: (_match, groups) => !isSkippableInlineValue(groups[1] ?? ''),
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
            Pattern: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,63}\b/g,
        },
        {
            Id: 'phone-e164',
            Category: 'phone',
            PlaceholderPrefix: 'PHONE',
            Pattern: /(?<![A-Za-z0-9+])\+[1-9]\d{6,14}(?![A-Za-z0-9]|\.\d)/g,
        },
        {
            Id: 'credit-card',
            Category: 'credit_card',
            PlaceholderPrefix: 'CARD',
            Pattern: /\b\d(?:[ -]?\d){12,}\b/g,
            ValidateMatch: (match) => passesCreditCardCheck(match),
            FindSpans: findCreditCardSpans,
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
     * no sensitive regex rule matches any string inside the value, no sensitive object key
     * carries a non-placeholder value, and no MJ Name/Value parameter pair exposes a secret.
     */
    public VerifyClean(value: RunTapeValue): boolean {
        const seen = new WeakSet<object>();
        return this.verifyRecursive(value, seen, 0);
    }

    private applyRule(text: string, rule: RedactionRule, path: string): string {
        if (rule.ScanText) {
            return this.applyScannedSpans(text, rule.ScanText(text), rule, path);
        }
        const regex = cloneGlobalRegex(rule.Pattern);
        return text.replace(regex, (...args: unknown[]) => {
            const match = args[0] as string;
            const groups = args.slice(1, -2).map((g) => (typeof g === 'string' ? g : ''));
            if (PLACEHOLDER_REGEX.test(match)) {
                return match;
            }
            if (rule.ValidateMatch && !rule.ValidateMatch(match, groups)) {
                return rule.FindSpans ? this.applySpanMatches(match, rule, path) : match;
            }
            if (rule.ValueGroup !== undefined && rule.ValueGroup >= 1) {
                const rawTarget = groups[rule.ValueGroup - 1] ?? '';
                const { inner: unwrapped, quote } = unwrapQuotedValue(rawTarget);
                if (!unwrapped || PLACEHOLDER_REGEX.test(unwrapped)) {
                    return match;
                }
                const placeholder = this.getOrCreatePlaceholder(rule.PlaceholderPrefix, unwrapped);
                incrementHit(this.hits, rule.Category);
                this.redactedPaths.add(path);
                const replacement = quote ? `${quote}${placeholder}${quote}` : placeholder;
                const valueIdx = match.lastIndexOf(rawTarget);
                return valueIdx >= 0
                    ? `${match.slice(0, valueIdx)}${replacement}${match.slice(valueIdx + rawTarget.length)}`
                    : placeholder;
            }
            const placeholder = this.getOrCreatePlaceholder(rule.PlaceholderPrefix, match);
            incrementHit(this.hits, rule.Category);
            this.redactedPaths.add(path);
            return placeholder;
        });
    }

    private applySpanMatches(match: string, rule: RedactionRule, path: string): string {
        const spans = rule.FindSpans ? rule.FindSpans(match) : [];
        return this.applyScannedSpans(match, spans, rule, path);
    }

    private applyScannedSpans(
        text: string,
        spans: Array<{ Start: number; End: number; Raw: string }>,
        rule: RedactionRule,
        path: string,
    ): string {
        if (spans.length === 0) {
            return text;
        }
        let rebuilt = '';
        let cursor = 0;
        for (const span of spans) {
            rebuilt += text.slice(cursor, span.Start);
            if (PLACEHOLDER_REGEX.test(span.Raw)) {
                rebuilt += span.Raw;
            } else {
                rebuilt += this.getOrCreatePlaceholder(rule.PlaceholderPrefix, span.Raw);
                incrementHit(this.hits, rule.Category);
                this.redactedPaths.add(path);
            }
            cursor = span.End;
        }
        rebuilt += text.slice(cursor);
        return rebuilt;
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
            return this.scrubObject(value as Record<string, unknown>, path, seen, depth);
        } finally {
            seen.delete(value);
        }
    }

    private scrubObject(
        record: Record<string, unknown>,
        path: string,
        seen: WeakSet<object>,
        depth: number,
    ): { [key: string]: RunTapeValue } {
        const pair = findNamedValuePair(record);
        const originalKeys = Object.keys(record);
        const sortedKeys = [...originalKeys].sort();
        const scrubbedEntries = new Map<string, { key: string; value: RunTapeValue }>();
        const usedKeys = new Set<string>();

        // Scrub in sorted key order so placeholder numbering and digests stay
        // invariant across key reorderings, then emit in original order so
        // default exact-match JSON comparison still matches identical content.
        for (const key of sortedKeys) {
            const rawChild = record[key];
            const isSensitive = this.isSensitiveKey(key, rawChild)
                || (pair !== undefined && key === pair.valueKey && this.isSensitiveKey(pair.name, rawChild));
            const scrubbedKey = this.scrubObjectKey(key, `${path}.$key`, usedKeys);
            usedKeys.add(scrubbedKey);
            const childPath = `${path}.${scrubbedKey}`;
            const scrubbedValue = isSensitive && rawChild !== null && rawChild !== undefined && rawChild !== ''
                ? this.redactSecretField(pair !== undefined && key === pair.valueKey ? pair.name : key, rawChild, childPath)
                : this.scrubRecursive(rawChild, childPath, seen, depth + 1);
            scrubbedEntries.set(key, { key: scrubbedKey, value: scrubbedValue });
        }

        const out: { [key: string]: RunTapeValue } = {};
        for (const key of originalKeys) {
            const entry = scrubbedEntries.get(key);
            if (entry) {
                out[entry.key] = entry.value;
            }
        }
        return out;
    }

    private redactSecretField(key: string, rawValue: unknown, path: string): string {
        const serialized = typeof rawValue === 'string' ? rawValue : JSON.stringify(rawValue);
        if (PLACEHOLDER_REGEX.test(serialized)) {
            return serialized;
        }
        const lowerKey = key.toLowerCase();
        const prefix = lowerKey.includes('token') || lowerKey.includes('auth')
            ? 'TOKEN'
            : lowerKey.includes('ssn') || lowerKey.includes('tax')
                ? 'SSN'
                : 'SECRET';
        const placeholder = this.getOrCreatePlaceholder(prefix, `${key}:${serialized}`);
        incrementHit(this.hits, 'secret_field');
        this.redactedPaths.add(path);
        return placeholder;
    }

    private isSensitiveKey(key: string, value?: unknown): boolean {
        const normalized = key.trim().toLowerCase();
        if (this.profile.SensitiveKeys.has(normalized)) {
            return true;
        }
        return matchesSensitiveKeyTokens(key, value);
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
        usedKeys: Set<string>,
    ): string {
        const scrubbed = this.ScrubString(rawKey, keyPath);
        if (scrubbed === rawKey || !usedKeys.has(scrubbed)) {
            return scrubbed;
        }
        let suffix = 2;
        while (usedKeys.has(`${scrubbed}#${suffix}`)) {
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
            return this.verifyObject(value, seen, depth);
        } finally {
            seen.delete(value);
        }
    }

    private verifyObject(
        record: { [key: string]: RunTapeValue },
        seen: WeakSet<object>,
        depth: number,
    ): boolean {
        const pair = findNamedValuePair(record);
        for (const [key, child] of Object.entries(record)) {
            if (!this.isStringClean(key)) {
                return false;
            }
            const isSensitive = this.isSensitiveKey(key, child)
                || (pair !== undefined && key === pair.valueKey && this.isSensitiveKey(pair.name, child));
            if (isSensitive && child !== null && child !== '') {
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
    }

    private isStringClean(text: string): boolean {
        if (!text || PLACEHOLDER_REGEX.test(text)) {
            return true;
        }
        for (const rule of this.profile.Rules) {
            if (rule.ScanText) {
                if (rule.ScanText(text).some((span) => !PLACEHOLDER_REGEX.test(span.Raw))) {
                    return false;
                }
                continue;
            }
            const regex = cloneGlobalRegex(rule.Pattern);
            let match: RegExpExecArray | null = regex.exec(text);
            while (match !== null) {
                const candidate = match[0];
                const groups = match.slice(1).map((g) => (typeof g === 'string' ? g : ''));
                if (!PLACEHOLDER_REGEX.test(candidate)) {
                    if (!rule.ValidateMatch || rule.ValidateMatch(candidate, groups)) {
                        if (rule.ValueGroup !== undefined && rule.ValueGroup >= 1) {
                            const { inner: rawTarget } = unwrapQuotedValue(groups[rule.ValueGroup - 1] ?? '');
                            if (rawTarget && !PLACEHOLDER_REGEX.test(rawTarget)) {
                                return false;
                            }
                        } else {
                            return false;
                        }
                    } else if (rule.FindSpans && rule.FindSpans(candidate).length > 0) {
                        return false;
                    }
                }
                match = regex.exec(text);
            }
        }
        return true;
    }
}
