/**
 * Server-keyed HMAC-SHA256 secret provider and operator for PII `Hash` redaction mode.
 *
 * Ensures built-in `Hash` redaction NEVER falls back to unsalted bare SHA-256 (which is vulnerable
 * to offline brute-force enumeration of low-entropy identifiers such as 9-digit SSNs or phone
 * numbers). Resolution order:
 * 1. Explicit per-call / `DefaultConfig` `HashSalt` (domain-separated HMAC key)
 * 2. Explicit `PIIHashSecretProvider.Instance.Configure({ Secret })` / `MJPIIProtectionEngine.Configure({ HashHmacSecret })`
 * 3. `MJ_PII_HASH_HMAC_KEY` environment variable (domain-separated)
 * 4. `MJ_PII_HASH_SALT` environment variable (domain-separated)
 * 5. `MJ_BASE_ENCRYPTION_KEY` environment variable (domain-separated with a distinct label from cache keys)
 * 6. Process-ephemeral 256-bit CSPRNG secret with a clear one-time warning (or throws
 *    `PIIHashSecretNotConfiguredError` when `RequireStableSecret` / `MJ_PII_HASH_REQUIRE_STABLE_SECRET=true` is enabled).
 */

import { createHmac, randomBytes } from 'node:crypto';
import { LogWarning } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import {
    DEFAULT_HASH_HEX_LENGTH,
    type IPIIRedactionOperator,
    MAX_HASH_HEX_LENGTH,
    MIN_HASH_HEX_LENGTH,
    type PIIOperatorApplyContext,
} from '@memberjunction/pii-protection';

const HASH_HMAC_SECRET_BYTES = 32; // 256-bit key length for server-keyed HMAC-SHA256 PII redaction hashes
const HASH_HMAC_DOMAIN_LABEL = 'mj:pii:redaction-hash-hmac:v1';
const HASH_EXPLICIT_SALT_DOMAIN_LABEL = 'mj:pii:redaction-hash-explicit-salt:v1';

/** Typed error thrown when strict stable-secret mode is enabled and no persistent hash secret is configured. */
export class PIIHashSecretNotConfiguredError extends Error {
    public readonly Code = 'HASH_SECRET_NOT_CONFIGURED';

    constructor(message: string) {
        super(message);
        this.name = 'PIIHashSecretNotConfiguredError';
    }
}

/** Configuration options for `PIIHashSecretProvider`. */
export interface PIIHashSecretConfig {
    /** Explicit server secret for HMAC-SHA256 PII hashing (`null` clears programmatic override). */
    Secret?: string | Buffer | null;
    /** When `true`, refuses to fall back to a process-ephemeral secret and throws `PIIHashSecretNotConfiguredError`. */
    RequireStableSecret?: boolean;
}

/** Resolved secret material for `KeyedHmacHashOperator`. */
export interface ResolvedPIIHashSecret {
    Key: Buffer;
    /** `true` when backed by an explicit or environment-configured secret stable across restarts. */
    IsStable: boolean;
}

function deriveDomainKey(raw: string | Buffer, domainLabel: string): Buffer {
    return createHmac('sha256', raw).update(domainLabel).digest();
}

function parseTruthyEnvFlag(raw: string | undefined): boolean {
    const norm = raw?.trim().toLowerCase();
    return norm === 'true' || norm === '1' || norm === 'yes';
}

/**
 * Singleton providing domain-separated HMAC-SHA256 key material for PII `Hash` redaction.
 */
export class PIIHashSecretProvider extends BaseSingleton<PIIHashSecretProvider> {
    private explicitSecret?: Buffer;
    private ephemeralSecret?: Buffer;
    private ephemeralWarningEmitted = false;
    private requireStableSecret?: boolean;

    protected constructor() {
        super();
    }

    public static get Instance(): PIIHashSecretProvider {
        return super.getInstance<PIIHashSecretProvider>();
    }

    /** Configures an explicit secret and/or strict stable-secret enforcement. */
    public Configure(options: PIIHashSecretConfig): void {
        if (options.Secret !== undefined) {
            this.explicitSecret =
                options.Secret === null
                    ? undefined
                    : deriveDomainKey(options.Secret, HASH_HMAC_DOMAIN_LABEL);
        }
        if (options.RequireStableSecret !== undefined) {
            this.requireStableSecret = options.RequireStableSecret;
        }
    }

    /** Resets provider state (explicit secret, ephemeral secret, warning flag) for deterministic unit tests. */
    public ResetForTesting(): void {
        this.explicitSecret = undefined;
        this.ephemeralSecret = undefined;
        this.ephemeralWarningEmitted = false;
        this.requireStableSecret = undefined;
    }

    /** Returns `true` when a restart-stable secret is configured programmatically or via environment variables. */
    public HasStableSecret(): boolean {
        return this.explicitSecret !== undefined || this.readEnvSecret() !== undefined;
    }

    /**
     * Resolves the domain-separated 256-bit HMAC key for PII hashing.
     * Emits a clear one-time warning when falling back to a process-ephemeral CSPRNG secret, or throws
     * `PIIHashSecretNotConfiguredError` when strict stable-secret mode is enabled.
     */
    public ResolveSecret(): ResolvedPIIHashSecret {
        if (this.explicitSecret) {
            return { Key: this.explicitSecret, IsStable: true };
        }
        const envSecret = this.readEnvSecret();
        if (envSecret) {
            return { Key: deriveDomainKey(envSecret, HASH_HMAC_DOMAIN_LABEL), IsStable: true };
        }

        if (this.isRequireStableSecret()) {
            throw new PIIHashSecretNotConfiguredError(
                'PII Hash redaction requires a stable server secret (set MJ_PII_HASH_HMAC_KEY, ' +
                    'MJ_PII_HASH_SALT, or MJ_BASE_ENCRYPTION_KEY, or configure MJPIIProtectionEngine.Configure({ HashHmacSecret })) ' +
                    'because MJ_PII_HASH_REQUIRE_STABLE_SECRET / RequireStableSecret is enabled.'
            );
        }

        if (!this.ephemeralWarningEmitted) {
            this.ephemeralWarningEmitted = true;
            LogWarning(
                'No stable server secret configured for PII Hash redaction ' +
                    '(set MJ_PII_HASH_HMAC_KEY or MJ_BASE_ENCRYPTION_KEY). Using a process-ephemeral 256-bit ' +
                    'HMAC-SHA256 secret so hashed PII cannot be brute-forced, but cross-record hash correlation ' +
                    'will change after server restarts. Set MJ_PII_HASH_REQUIRE_STABLE_SECRET=true to fail closed.',
                'PIIProtection'
            );
        }
        this.ephemeralSecret ??= randomBytes(HASH_HMAC_SECRET_BYTES);
        return { Key: this.ephemeralSecret, IsStable: false };
    }

    /** Derives a domain-separated 256-bit HMAC key from an explicit per-call or row-level `HashSalt`. */
    public DeriveExplicitSaltKey(salt: string): Buffer {
        return deriveDomainKey(salt, HASH_EXPLICIT_SALT_DOMAIN_LABEL);
    }

    private readEnvSecret(): string | undefined {
        const candidates = [
            process.env.MJ_PII_HASH_HMAC_KEY,
            process.env.MJ_PII_HASH_SALT,
            process.env.MJ_BASE_ENCRYPTION_KEY,
        ];
        for (const candidate of candidates) {
            const trimmed = candidate?.trim();
            if (trimmed && trimmed.length > 0) {
                return trimmed;
            }
        }
        return undefined;
    }

    private isRequireStableSecret(): boolean {
        if (this.requireStableSecret !== undefined) {
            return this.requireStableSecret;
        }
        return parseTruthyEnvFlag(process.env.MJ_PII_HASH_REQUIRE_STABLE_SECRET);
    }
}

/**
 * Server-keyed deterministic HMAC-SHA256 redaction operator (`[HASH:{TYPE}:{hex}]`).
 * Replaces the unsalted L0 `HashOperator` across both `HashPIIRedactionMode` and the default
 * `MJPIIProtectionEngine` `'hash'` operator path so low-entropy PII (SSNs, phones) cannot be
 * recovered by offline SHA-256 dictionary enumeration.
 */
export class KeyedHmacHashOperator implements IPIIRedactionOperator {
    public readonly Name = 'hash';
    public readonly IsReversible = false;
    public readonly Description =
        'Replaces sensitive spans with a deterministic server-keyed HMAC-SHA256 digest preserving coreference without exposing plaintext.';

    public Apply(context: PIIOperatorApplyContext): string {
        const requestedLen = context.Config.HashLength ?? DEFAULT_HASH_HEX_LENGTH;
        const hexLen = Math.max(MIN_HASH_HEX_LENGTH, Math.min(MAX_HASH_HEX_LENGTH, requestedLen));
        const explicitSalt = context.Config.HashSalt?.trim();
        const key =
            explicitSalt && explicitSalt.length > 0
                ? PIIHashSecretProvider.Instance.DeriveExplicitSaltKey(explicitSalt)
                : PIIHashSecretProvider.Instance.ResolveSecret().Key;
        const digest = createHmac('sha256', key)
            .update(`${context.EntityType}\0${context.OriginalValue}`)
            .digest('hex')
            .slice(0, hexLen);
        return `[HASH:${context.EntityType}:${digest}]`;
    }
}
