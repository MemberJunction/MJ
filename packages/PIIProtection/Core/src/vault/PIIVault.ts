/**
 * Reversible coreference-preserving `PIIVault` issuing `[[PII:TYPE_N]]` tokens.
 *
 * Normalizes values per entity type so equivalent surface forms (e.g., `(555) 234-5678`
 * and `555-234-5678`, or `Jane Doe` and `jane   doe`) receive the exact same token.
 */

import type { PIIEntityType, PIIRehydrateOptions, PIIRehydrateResult } from '../types.js';
import type { PIIVaultEntry, PIIVaultSnapshot } from './InMemoryPIIVaultStorage.js';

/** Configuration metadata when creating a new `PIIVault`. */
export interface PIIVaultOptions {
    VaultID?: string;
    OwnerUserID?: string;
    ConversationID?: string;
    TTLMs?: number;
    ExpiresAt?: number;
    CreatedAt?: number;
}

/** Maximum body length inside `[[PII:<body>]]` placeholders (shared across vault, immunity mask, and streaming rehydrator). */
export const MAX_PLACEHOLDER_BODY_LENGTH = 48; // Matches `[[PII:[A-Z0-9_:]{1,48}]]` bounded-holdback token body limit

/** Maximum decimal digit width for placeholder counter indexes (`1..99_999_999`), keeping indexes below 9+-digit numeric PII widths. */
export const MAX_PLACEHOLDER_INDEX_DIGITS = 8; // Keeps indexes strictly below 9-digit SSN/ITIN/EIN/ABA and 10-digit NPI/phone widths

/** Maximum placeholder counter index (`10^8 - 1`) that `PIIVault` can reserve or mint and `ImmunityMask` recognizes. */
export const MAX_PLACEHOLDER_INDEX = 99_999_999; // Largest 8-digit positive integer matching `MAX_PLACEHOLDER_INDEX_DIGITS`

const TOKEN_REGEX = new RegExp(`\\[\\[PII:[A-Z0-9_:]{1,${MAX_PLACEHOLDER_BODY_LENGTH}}\\]\\]`, 'g');
const DIGIT_COREF_TYPES: ReadonlySet<string> = new Set([
    'PHONE_NUMBER',
    'US_SSN',
    'US_ITIN',
    'US_EIN',
    'CREDIT_CARD',
    'US_NPI',
    'US_ABA_ROUTING',
]);
const CASE_FOLD_COREF_TYPES: ReadonlySet<string> = new Set([
    'PERSON',
    'LOCATION',
    'ORGANIZATION',
    'DATE_TIME',
    'MEDICAL_CONDITION',
    'MEDICAL_MEDICATION',
]);
const MAX_TOKEN_TYPE_LABEL_LENGTH = 36; // Leaves room for `_${N}` (up to 8 digits) inside the 48-char streaming token body limit
const FULLWIDTH_DIGIT_REGEX = /[\uFF10-\uFF19]/g;
const ZERO_WIDTH_STRIP_REGEX = /[\u200B-\u200D\uFEFF\u00AD]+/g;
const IBAN_SEPARATOR_REGEX = /[\s\-\u2010-\u2015\u2212\uFF0D]+/g;
const POSITIVE_INT_REGEX = /^[1-9]\d*$/;

/** Converts Unicode full-width ASCII digits (`\uFF10-\uFF19`) to standard ASCII `0-9`. */
function normalizeFullWidthDigits(value: string): string {
    return value.replace(FULLWIDTH_DIGIT_REGEX, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xff10 + 0x30));
}

/** Generates an isomorphic random vault handle using Web Crypto when available, with pure-TS fallback. */
export function GenerateVaultID(): string {
    const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
    if (webCrypto && typeof webCrypto.randomUUID === 'function') {
        return webCrypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
        webCrypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i++) {
            bytes[i] = Math.floor(Math.random() * 256);
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Normalizes a raw detected value per entity type to preserve coreference across formatting variants.
 * Case-sensitive credentials (`API_KEY`, `JWT`, `BEARER_TOKEN`, `PEM_PRIVATE_KEY`), opaque IDs, and
 * `CUSTOM:*` types retain their exact value so case-distinct secrets never collide on one token.
 */
export function NormalizeCoreferenceValue(entityType: PIIEntityType, rawValue: string): string {
    if (entityType === 'EMAIL_ADDRESS' || entityType === 'IP_ADDRESS') {
        return normalizeFullWidthDigits(rawValue).replace(ZERO_WIDTH_STRIP_REGEX, '').trim().toLowerCase();
    }
    if (DIGIT_COREF_TYPES.has(entityType)) {
        const digits = normalizeFullWidthDigits(rawValue).replace(/\D+/g, '');
        if (entityType === 'PHONE_NUMBER' && digits.length === 11 && digits.startsWith('1')) {
            return digits.slice(1);
        }
        return digits.length > 0 ? digits : rawValue;
    }
    if (entityType === 'IBAN_CODE') {
        return normalizeFullWidthDigits(rawValue)
            .replace(ZERO_WIDTH_STRIP_REGEX, '')
            .replace(IBAN_SEPARATOR_REGEX, '')
            .toUpperCase();
    }
    if (CASE_FOLD_COREF_TYPES.has(entityType)) {
        return rawValue.trim().replace(/\s+/g, ' ').toLowerCase();
    }
    return rawValue;
}

/** Sanitizes an entity type (including `CUSTOM:*`) into `[A-Z0-9_]` token label characters. */
function formatTokenTypeLabel(entityType: PIIEntityType): string {
    const collapsed = entityType.toUpperCase().replace(/[^A-Z0-9_]+/g, '_');
    let start = 0;
    let end = collapsed.length;
    while (start < end && collapsed.charCodeAt(start) === 0x5f /* '_' */) {
        start++;
    }
    while (end > start && collapsed.charCodeAt(end - 1) === 0x5f /* '_' */) {
        end--;
    }
    const sanitized = collapsed.slice(start, end);
    return (sanitized.length > 0 ? sanitized : 'VALUE').slice(0, MAX_TOKEN_TYPE_LABEL_LENGTH);
}

/**
 * Reversible pseudonymization vault mapping normalized PII values to `[[PII:TYPE_N]]` placeholders.
 */
export class PIIVault {
    public readonly VaultID: string;
    public readonly OwnerUserID?: string;
    public readonly ConversationID?: string;
    public readonly CreatedAt: number;
    public readonly ExpiresAt?: number;

    private readonly counters = new Map<string, number>();
    private readonly tokenByKey = new Map<string, string>();
    private readonly entryByToken = new Map<string, PIIVaultEntry>();
    private readonly reservedTokens = new Set<string>();

    constructor(options?: PIIVaultOptions) {
        this.VaultID = options?.VaultID ?? GenerateVaultID();
        this.OwnerUserID = options?.OwnerUserID;
        this.ConversationID = options?.ConversationID;
        this.CreatedAt = options?.CreatedAt ?? Date.now();
        if (options?.ExpiresAt !== undefined) {
            this.ExpiresAt = options.ExpiresAt;
        } else if (options?.TTLMs !== undefined) {
            this.ExpiresAt = this.CreatedAt + options.TTLMs;
        }
    }

    /** Returns `true` if this vault has an expiration timestamp that has passed. */
    public IsExpired(nowMs: number = Date.now()): boolean {
        return this.ExpiresAt !== undefined && nowMs >= this.ExpiresAt;
    }

    /** Returns the number of distinct entries stored in this vault. */
    public get Size(): number {
        return this.entryByToken.size;
    }

    /**
     * Reserves all `[[PII:...]]` placeholders already present in `text` that this vault does not own,
     * advancing internal counters so newly minted tokens can never collide with pre-existing tokens.
     */
    public ReserveTokens(text: string): void {
        if (!text.includes('[[PII:')) {
            return;
        }
        TOKEN_REGEX.lastIndex = 0;
        let match = TOKEN_REGEX.exec(text);
        while (match !== null) {
            const token = match[0];
            if (!this.entryByToken.has(token)) {
                this.reservedTokens.add(token);
                const body = token.slice(6, -2);
                const lastUnderscore = body.lastIndexOf('_');
                if (lastUnderscore > 0) {
                    const label = body.slice(0, lastUnderscore);
                    const indexStr = body.slice(lastUnderscore + 1);
                    if (POSITIVE_INT_REGEX.test(indexStr) && indexStr.length <= MAX_PLACEHOLDER_INDEX_DIGITS) {
                        const parsed = Number(indexStr);
                        // Advance only strictly below `MAX_PLACEHOLDER_INDEX` so the next minted index stays within the shared 8-digit width.
                        if (Number.isSafeInteger(parsed) && parsed < MAX_PLACEHOLDER_INDEX) {
                            const current = this.counters.get(label) ?? 0;
                            if (parsed > current) {
                                this.counters.set(label, parsed);
                            }
                        }
                    }
                }
            }
            match = TOKEN_REGEX.exec(text);
        }
    }

    /**
     * Returns the existing `[[PII:TYPE_N]]` token for `(entityType, originalValue)` if already vaulted,
     * or mints a new sequential token and stores the original display value.
     */
    public GetOrCreateToken(entityType: PIIEntityType, originalValue: string): string {
        const normalizedKey = `${entityType}::${NormalizeCoreferenceValue(entityType, originalValue)}`;
        const existing = this.tokenByKey.get(normalizedKey);
        if (existing !== undefined) {
            return existing;
        }

        const label = formatTokenTypeLabel(entityType);
        const nextIndex = this.nextAvailableIndex(label);
        const token = `[[PII:${label}_${nextIndex}]]`;
        this.counters.set(label, nextIndex);

        const entry: PIIVaultEntry = {
            Token: token,
            EntityType: entityType,
            NormalizedKey: normalizedKey,
            OriginalValue: originalValue,
            CreatedAt: Date.now(),
        };

        this.tokenByKey.set(normalizedKey, token);
        this.entryByToken.set(token, entry);
        return token;
    }

    /** Finds the next unused counter index in `[1, MAX_PLACEHOLDER_INDEX]`, wrapping around to `1` at the ceiling. */
    private nextAvailableIndex(label: string): number {
        const rawStart = (this.counters.get(label) ?? 0) + 1;
        const start =
            Number.isSafeInteger(rawStart) && rawStart >= 1 && rawStart <= MAX_PLACEHOLDER_INDEX
                ? rawStart
                : 1;
        let candidate = start;
        for (let attempts = 0; attempts < MAX_PLACEHOLDER_INDEX; attempts++) {
            const token = `[[PII:${label}_${candidate}]]`;
            if (!this.entryByToken.has(token) && !this.reservedTokens.has(token)) {
                return candidate;
            }
            candidate = candidate >= MAX_PLACEHOLDER_INDEX ? 1 : candidate + 1;
        }
        throw new Error(
            `PIIVault exhausted all ${MAX_PLACEHOLDER_INDEX} placeholder indexes for entity label '${label}'.`
        );
    }

    /**
     * Looks up a vault entry by its exact placeholder token (e.g., `[[PII:PERSON_1]]`).
     * Returns `undefined` once this vault has expired (`IsExpired(nowMs) === true`).
     */
    public ResolveToken(token: string, nowMs: number = Date.now()): PIIVaultEntry | undefined {
        if (this.IsExpired(nowMs)) {
            return undefined;
        }
        return this.entryByToken.get(token);
    }

    /** Returns all stored vault entries in insertion order. */
    public GetEntries(): readonly PIIVaultEntry[] {
        return Array.from(this.entryByToken.values());
    }

    /**
     * Restores `[[PII:TYPE_N]]` placeholders in `text` back to their original values,
     * respecting optional `AllowedEntityTypes`, `UnknownTokenBehavior`, and vault expiration (`ExpiresAt`).
     */
    public Rehydrate(text: string, options?: PIIRehydrateOptions): PIIRehydrateResult {
        if (!text.includes('[[PII:')) {
            return { Text: text, TokensRestoredCount: 0, UnresolvedTokens: [] };
        }
        const expired = this.IsExpired();
        const allowedSet = options?.AllowedEntityTypes ? new Set<PIIEntityType>(options.AllowedEntityTypes) : null;
        const unknownBehavior = options?.UnknownTokenBehavior ?? 'KeepLiteral';
        let restoredCount = 0;
        const unresolved: string[] = [];

        TOKEN_REGEX.lastIndex = 0;
        const restored = text.replace(TOKEN_REGEX, (token: string) => {
            const entry = expired ? undefined : this.entryByToken.get(token);
            if (entry && (!allowedSet || allowedSet.has(entry.EntityType))) {
                restoredCount++;
                return entry.OriginalValue;
            }
            unresolved.push(token);
            return unknownBehavior === 'Redact' ? '[REDACTED_UNKNOWN]' : token;
        });

        return {
            Text: restored,
            TokensRestoredCount: restoredCount,
            UnresolvedTokens: unresolved,
        };
    }

    /** Serializes this vault to a plain JSON-safe snapshot for `IPIIVaultStorage`. */
    public ExportSnapshot(): PIIVaultSnapshot {
        const countersObj: Record<string, number> = {};
        for (const [k, v] of this.counters.entries()) {
            countersObj[k] = v;
        }
        return {
            VaultID: this.VaultID,
            OwnerUserID: this.OwnerUserID,
            ConversationID: this.ConversationID,
            CreatedAt: this.CreatedAt,
            ExpiresAt: this.ExpiresAt,
            Counters: countersObj,
            Entries: Array.from(this.entryByToken.values()).map((e) => ({ ...e })),
        };
    }

    /** Restores a `PIIVault` instance from a persisted `PIIVaultSnapshot`. */
    public static FromSnapshot(snapshot: PIIVaultSnapshot): PIIVault {
        const vault = new PIIVault({
            VaultID: snapshot.VaultID,
            OwnerUserID: snapshot.OwnerUserID,
            ConversationID: snapshot.ConversationID,
            CreatedAt: snapshot.CreatedAt,
            ExpiresAt: snapshot.ExpiresAt,
        });
        for (const [label, count] of Object.entries(snapshot.Counters)) {
            vault.counters.set(label, count);
        }
        for (const entry of snapshot.Entries) {
            const cloned = { ...entry };
            vault.tokenByKey.set(cloned.NormalizedKey, cloned.Token);
            vault.entryByToken.set(cloned.Token, cloned);
        }
        return vault;
    }
}
