/**
 * @fileoverview Core encryption engine for MemberJunction field-level encryption.
 *
 * The EncryptionEngine is the central class for all encryption and decryption
 * operations. It provides:
 *
 * - AES-256-GCM/CBC encryption with authenticated encryption support
 * - Pluggable key sources via the ClassFactory pattern
 * - Multi-level caching for performance (delegated to EncryptionEngineBase)
 * - Self-describing encrypted value format
 * - Key rotation support with explicit lookup overrides
 *
 * ## Architecture
 *
 * This class uses composition (containment) rather than inheritance to avoid
 * duplicate entity registration with EncryptionEngineBase. It delegates all
 * metadata operations to EncryptionEngineBase.Instance while adding server-only
 * encryption/decryption capabilities.
 *
 * ## Usage
 *
 * ```typescript
 * import { EncryptionEngine } from '@memberjunction/encryption';
 *
 * // First, configure the engine to load metadata
 * await EncryptionEngine.Instance.Config(false, contextUser);
 *
 * // Encrypt a value
 * const encrypted = await EncryptionEngine.Instance.Encrypt(
 *   'sensitive-data',
 *   encryptionKeyId,
 *   contextUser
 * );
 *
 * // Decrypt a value
 * const decrypted = await EncryptionEngine.Instance.Decrypt(encrypted, contextUser);
 *
 * // Check if a value is encrypted
 * if (EncryptionEngine.Instance.IsEncrypted(someValue)) {
 *   // Handle encrypted value
 * }
 * ```
 *
 * ## Security Design
 *
 * - Keys are never stored in memory longer than needed
 * - Authenticated encryption (GCM) prevents tampering
 * - Random IVs for each encryption operation
 * - Self-describing format enables proper key lookup
 * - Secure defaults (fail-safe on errors)
 *
 * @module @memberjunction/encryption
 */

import * as crypto from 'crypto';
import { MJGlobal, ENCRYPTION_MARKER, IsValueEncrypted, UUIDsEqual } from '@memberjunction/global';
import { BaseSingleton } from '@memberjunction/global';
import { IMetadataProvider, LogError, LogErrorEx, WithoutDiagnosticCapture, Metadata, UserInfo } from '@memberjunction/core';
import { EncryptionEngineBase, EncryptionKeyConfiguration } from '@memberjunction/core-entities';
import { MJEncryptionKeyEntity, MJEncryptionAlgorithmEntity, MJEncryptionKeySourceEntity } from '@memberjunction/core-entities';
import { EncryptionKeySourceBase } from './EncryptionKeySourceBase';
import {
    EncryptedStoreRegistration,
    EncryptedValueParts,
    KeyConfiguration,
    VersionedEnvelopeWriteMode
} from './interfaces';
import { ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE, EncryptionKeyUnavailableError, ReportEncryptionKeyUnavailable, ResetEncryptionKeyUnavailableDiagnostic } from './EncryptionKeyUnavailableError';

/**
 * Cache entry with TTL for key material.
 *
 * @internal
 */
interface CacheEntry<T> {
    value: T;
    expiry: Date;
}

/**
 * Default cache time-to-live in milliseconds (5 minutes).
 * Balances security (key changes take effect) with performance.
 */
const DEFAULT_KEY_MATERIAL_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Core encryption engine for field-level encryption operations.
 *
 * This class uses composition to delegate metadata operations to EncryptionEngineBase
 * while adding encryption/decryption capabilities. This avoids duplicate entity
 * registration that occurred when using inheritance.
 *
 * Use `EncryptionEngine.Instance` to access the singleton.
 *
 * ## Thread Safety
 *
 * The engine is designed to be safe for concurrent use in async contexts.
 * Cache operations are atomic Map operations and crypto operations
 * use per-call state.
 *
 * ## Error Handling
 *
 * The engine throws descriptive errors for:
 * - Missing keys or configurations
 * - Invalid encrypted value format
 * - Decryption failures (including auth tag mismatch)
 * - Key length mismatches
 *
 * Callers should catch and handle errors appropriately.
 */
export class EncryptionEngine extends BaseSingleton<EncryptionEngine> {
    /**
     * Cache for decrypted key material.
     * Maps 'keyId:version' to Buffer.
     * This is separate from the base class caches since key material
     * is sensitive and needs different handling.
     *
     * @private
     */
    private _keyMaterialCache: Map<string, CacheEntry<Buffer>> = new Map();

    /**
     * Cache for initialized key source instances.
     * Maps driver class name to provider instance.
     *
     * @private
     */
    private _keySourceCache: Map<string, EncryptionKeySourceBase> = new Map();

    /**
     * Registry of out-of-band encrypted secret stores (e.g. `CredentialEngine`)
     * that store `$ENC$` ciphertexts outside standard `EntityField.Encrypt = 1` columns.
     *
     * @private
     */
    private _registeredStores: Map<string, EncryptedStoreRegistration> = new Map();

    /**
     * Explicit override for versioned envelope emission mode. When `null`, reads
     * `process.env.MJ_ENCRYPTION_VERSIONED_ENVELOPES` (`'always'` vs default `'on-rotation'`).
     *
     * @private
     */
    private _versionedEnvelopeWriteMode: VersionedEnvelopeWriteMode | null = null;

    /**
     * Cache TTL for key material in milliseconds.
     * Can be configured for testing or specific deployment needs.
     *
     * @private
     */
    private readonly _keyMaterialCacheTtlMs: number = DEFAULT_KEY_MATERIAL_CACHE_TTL_MS;

    /**
     * Access the contained EncryptionEngineBase instance for metadata operations.
     */
    protected get Base(): EncryptionEngineBase {
        return EncryptionEngineBase.Instance;
    }

    /**
     * Gets the singleton instance of the encryption engine.
     *
     * The instance is created on first access and reused thereafter.
     *
     * @example
     * ```typescript
     * const engine = EncryptionEngine.Instance;
     * await engine.Config(false, contextUser);
     * const encrypted = await engine.Encrypt(data, keyId, contextUser);
     * ```
     */
    public static get Instance(): EncryptionEngine {
        return super.getInstance<EncryptionEngine>();
    }

    // ========================================================================
    // DELEGATED METADATA PROPERTIES AND METHODS
    // ========================================================================

    /** Whether the base engine has been loaded/configured. */
    public get Loaded(): boolean {
        return this.Base.Loaded;
    }

    /** Gets all cached encryption keys. */
    public get EncryptionKeys(): MJEncryptionKeyEntity[] {
        return this.Base.EncryptionKeys;
    }

    /** Gets only active encryption keys. */
    public get ActiveEncryptionKeys(): MJEncryptionKeyEntity[] {
        return this.Base.ActiveEncryptionKeys;
    }

    /** Gets all cached encryption algorithms. */
    public get EncryptionAlgorithms(): MJEncryptionAlgorithmEntity[] {
        return this.Base.EncryptionAlgorithms;
    }

    /** Gets only active encryption algorithms. */
    public get ActiveEncryptionAlgorithms(): MJEncryptionAlgorithmEntity[] {
        return this.Base.ActiveEncryptionAlgorithms;
    }

    /** Gets all cached encryption key sources. */
    public get EncryptionKeySources(): MJEncryptionKeySourceEntity[] {
        return this.Base.EncryptionKeySources;
    }

    /** Gets only active encryption key sources. */
    public get ActiveEncryptionKeySources(): MJEncryptionKeySourceEntity[] {
        return this.Base.ActiveEncryptionKeySources;
    }

    /** Gets an encryption key by its ID. */
    public GetKeyByID(keyId: string): MJEncryptionKeyEntity | undefined {
        return this.Base.GetKeyByID(keyId);
    }

    /** Gets an encryption key by its name (case-insensitive). */
    public GetKeyByName(name: string): MJEncryptionKeyEntity | undefined {
        return this.Base.GetKeyByName(name);
    }

    /** Gets an encryption algorithm by its ID. */
    public GetAlgorithmByID(algorithmId: string): MJEncryptionAlgorithmEntity | undefined {
        return this.Base.GetAlgorithmByID(algorithmId);
    }

    /** Gets an encryption algorithm by its name. */
    public GetAlgorithmByName(name: string): MJEncryptionAlgorithmEntity | undefined {
        return this.Base.GetAlgorithmByName(name);
    }

    /** Gets an encryption key source by its ID. */
    public GetKeySourceByID(sourceId: string): MJEncryptionKeySourceEntity | undefined {
        return this.Base.GetKeySourceByID(sourceId);
    }

    /** Gets an encryption key source by its driver class name. */
    public GetKeySourceByDriverClass(driverClass: string): MJEncryptionKeySourceEntity | undefined {
        return this.Base.GetKeySourceByDriverClass(driverClass);
    }

    /** Gets the full configuration for an encryption key, including its algorithm and source. */
    public GetKeyConfiguration(keyId: string): EncryptionKeyConfiguration | undefined {
        return this.Base.GetKeyConfiguration(keyId);
    }

    /** Validates that a key is usable for encryption operations. */
    public ValidateKey(keyId: string): { isValid: boolean; error?: string } {
        return this.Base.ValidateKey(keyId);
    }

    /** Gets the marker prefix for a specific encryption key. */
    public GetKeyMarker(keyId: string): string {
        return this.Base.GetKeyMarker(keyId);
    }

    /** Refreshes all cached items in the base engine. */
    public async RefreshAllItems(): Promise<void> {
        return this.Base.RefreshAllItems();
    }

    // ========================================================================
    // CONFIG
    // ========================================================================

    /**
     * Configures the engine by loading encryption metadata from the database.
     *
     * Delegates to EncryptionEngineBase to load metadata.
     * Must be called before performing encryption/decryption operations.
     *
     * @param forceRefresh - If true, reloads data even if already loaded
     * @param contextUser - User context for database access (required server-side)
     * @param provider - Optional metadata provider override
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await this.Base.Config(forceRefresh, contextUser, provider);
    }

    // ========================================================================
    // ENCRYPTION / DECRYPTION OPERATIONS
    // ========================================================================

    /**
     * Encrypts a value using the specified encryption key.
     *
     * The method:
     * 1. Gets the key configuration from cached metadata
     * 2. Retrieves key material from the configured source (cached)
     * 3. Generates a random IV
     * 4. Encrypts the data using the configured algorithm
     * 5. Returns a self-describing encrypted string
     *
     * ## Encrypted Format
     *
     * The result format is:
     * `$ENC$<keyId>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`
     *
     * This format contains all information needed for decryption.
     *
     * @param plaintext - The value to encrypt (string or Buffer)
     * @param encryptionKeyId - UUID of the encryption key to use
     * @param contextUser - User context for database access
     * @returns The encrypted value as a string
     *
     * @throws Error if the key cannot be found or is invalid
     * @throws Error if key material retrieval fails
     *
     * @example
     * ```typescript
     * const encrypted = await engine.Encrypt(
     *   'secret-api-key',
     *   '550e8400-e29b-41d4-a716-446655440000',
     *   currentUser
     * );
     * // Returns: $ENC$550e8400-....$AES-256-GCM$<iv>$<ciphertext>$<authTag>
     * ```
     */
    async Encrypt(
        plaintext: string | Buffer,
        encryptionKeyId: string,
        contextUser?: UserInfo
    ): Promise<string> {
        // Handle null/undefined - return as-is (cannot encrypt nothing)
        if (plaintext === null || plaintext === undefined) {
            return plaintext as unknown as string;
        }

        // Validate the key ID format
        if (!encryptionKeyId || !this.isValidUUID(encryptionKeyId)) {
            throw new Error(
                `Invalid encryption key ID: "${encryptionKeyId}". ` +
                'Must be a valid UUID.'
            );
        }

        // Ensure engine is configured
        await this.ensureConfigured(contextUser);

        // Get key configuration from cached metadata
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);

        // Get the key material
        const keyMaterial = await this.getKeyMaterial(keyConfig, 'Write');

        // Perform encryption
        return this.performEncryption(plaintext, keyConfig, keyMaterial);
    }

    /**
     * Decrypts an encrypted value.
     *
     * If the value is not encrypted (doesn't start with marker), returns it unchanged.
     *
     * The method:
     * 1. Parses the encrypted value to extract key ID and parameters
     * 2. Gets the key configuration from cached metadata
     * 3. Retrieves key material from the configured source (cached)
     * 4. Decrypts using the algorithm and IV from the encrypted value
     * 5. Verifies the auth tag for AEAD algorithms
     *
     * @param value - The value to decrypt (may or may not be encrypted)
     * @param contextUser - User context for database access
     * @returns The decrypted plaintext, or original value if not encrypted
     *
     * @throws Error if decryption fails (invalid key, corrupted data, auth tag mismatch)
     *
     * @example
     * ```typescript
     * // Decrypt an encrypted value
     * const plaintext = await engine.Decrypt(encryptedValue, contextUser);
     *
     * // Non-encrypted values pass through unchanged
     * const same = await engine.Decrypt('plain-text', contextUser);
     * // Returns: 'plain-text'
     * ```
     */
    async Decrypt(
        value: string,
        contextUser?: UserInfo,
        encryptionMarker?: string
    ): Promise<string> {
        const matchedMarker = encryptionMarker
            ? (this.IsEncrypted(value, encryptionMarker) ? encryptionMarker : null)
            : this.findMatchingMarker(value);

        if (!matchedMarker) {
            // Preserve sentinel rejection path while passing through non-encrypted plaintext
            if (!this.IsEncrypted(value, encryptionMarker)) {
                return value;
            }
        }

        const parsed = this.ParseEncryptedValue(value, matchedMarker ?? encryptionMarker);

        await this.ensureConfigured(contextUser);

        const keyConfig = this.buildKeyConfiguration(parsed.keyId);

        if (parsed.marker !== keyConfig.marker) {
            throw new Error(
                `Encryption marker mismatch for key "${keyConfig.keyId}": ` +
                `expected "${keyConfig.marker}", got "${parsed.marker}".`
            );
        }

        if (parsed.algorithm.toLowerCase() !== keyConfig.algorithm.name.toLowerCase()) {
            throw new Error(
                `Encryption algorithm mismatch for key "${keyConfig.keyId}": ` +
                `expected "${keyConfig.algorithm.name}", got "${parsed.algorithm}".`
            );
        }

        // Case 1: Self-describing versioned envelope.
        if (parsed.keyVersion) {
            const keyMaterial = parsed.keyVersion !== keyConfig.keyVersion
                ? await this.getHistoricalKeyMaterial(keyConfig, parsed.keyVersion)
                : await this.getKeyMaterial(keyConfig);
            return this.performDecryption(parsed, keyConfig, keyMaterial);
        }

        // Case 2: Legacy unversioned envelope.
        // Try current key material first (handles unrotated v1 keys and legacy values rotated prior
        // to envelope versioning). When the key has rotated past v1 and uses an authenticated (AEAD)
        // cipher (e.g. AES-256-GCM), fall back through historical versions descending down to v1;
        // GCM's 128-bit authentication tag cryptographically rejects every wrong key.
        // For non-AEAD ciphers (e.g. AES-256-CBC), never guess historical keys because CBC does not
        // authenticate plaintext.
        const currentMaterial = await this.getKeyMaterial(keyConfig);
        try {
            return this.performDecryption(parsed, keyConfig, currentMaterial);
        } catch (currentErr) {
            const currentVerNum = /^[1-9]\d*$/.test(keyConfig.keyVersion)
                ? Number.parseInt(keyConfig.keyVersion, 10)
                : 1;
            if (!keyConfig.algorithm.isAEAD || currentVerNum <= 1) {
                throw currentErr;
            }

            for (let v = currentVerNum - 1; v >= 1; v--) {
                try {
                    const historicalMaterial = await this.getHistoricalKeyMaterial(keyConfig, String(v));
                    return this.performDecryption(parsed, keyConfig, historicalMaterial);
                } catch {
                    // Continue trying earlier historical versions; GCM auth tag ensures no false positives.
                }
            }

            throw currentErr;
        }
    }

    /**
     * Checks if a value is encrypted.
     *
     * Encrypted values start with the marker prefix (default: '$ENC$').
     * This also checks for the encrypted sentinel value.
     * This is a fast, synchronous check that doesn't require database access.
     *
     * @param value - The value to check
     * @param encryptionMarker - Optional custom marker to check for (defaults to '$ENC$')
     * @returns `true` if the value appears to be encrypted or is the sentinel value
     */
    IsEncrypted(value: unknown, encryptionMarker?: string): boolean {
        return IsValueEncrypted(value as string, encryptionMarker);
    }

    /**
     * Parses an encrypted value string into its component parts.
     *
     * Supports both versioned envelopes (`$ENC$<keyId>:<keyVersion>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`
     * and `$ENC$<keyId>$v<keyVersion>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`) and legacy v1
     * unversioned envelopes (`$ENC$<keyId>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`).
     *
     * @param value - The encrypted value string
     * @returns Parsed components (marker, keyId, keyVersion, algorithm, iv, ciphertext, authTag)
     *
     * @throws Error if the format is invalid
     */
    ParseEncryptedValue(value: string, expectedMarker?: string): EncryptedValueParts {
        if (!value || typeof value !== 'string') {
            throw new Error('Cannot parse encrypted value: input is null or not a string');
        }

        const resolvedMarker = expectedMarker ?? this.findMatchingMarker(value);
        if (!resolvedMarker || !value.startsWith(resolvedMarker)) {
            const rawParts = value.split('$').filter(p => p !== '');
            if (rawParts.length < 5) {
                throw new Error(
                    `Invalid encrypted value format: expected at least 5 parts ` +
                    `(marker, keyId, algorithm, iv, ciphertext), got ${rawParts.length}. ` +
                    `Value may be corrupted or not properly encrypted.`
                );
            }
            const expectedLabel = expectedMarker ? expectedMarker.replace(/^\$|\$$/g, '') : 'ENC';
            throw new Error(
                `Invalid encryption marker: expected "${expectedLabel}", got "${rawParts[0]}". ` +
                `Value may not be a properly encrypted MemberJunction field.`
            );
        }

        // Strip marker and at most one optional legacy separator `$` (from older writers that joined
        // `['$ENC$', ...]` with `'$'`, producing `$ENC$$<uuid>$...`). Do NOT globally filter empty
        // segments so legitimate empty GCM ciphertexts (encrypting `""`) stay intact positionally.
        let remainder = value.slice(resolvedMarker.length);
        if (remainder.startsWith('$')) {
            remainder = remainder.slice(1);
        }

        const restParts = remainder.split('$');
        if (restParts.length < 4) {
            throw new Error(
                `Invalid encrypted value format: expected at least 5 parts ` +
                `(marker, keyId, algorithm, iv, ciphertext), got ${restParts.length + 1}. ` +
                `Value may be corrupted or not properly encrypted.`
            );
        }

        const rawKeySegment = restParts[0];
        const colonIdx = rawKeySegment.indexOf(':');
        const keyId = colonIdx >= 0 ? rawKeySegment.slice(0, colonIdx) : rawKeySegment;
        const inlineVersion = colonIdx >= 0 ? rawKeySegment.slice(colonIdx + 1) : undefined;

        if (!this.isValidUUID(keyId)) {
            throw new Error(
                `Invalid key ID in encrypted value: "${rawKeySegment}". ` +
                `Expected a valid UUID.`
            );
        }

        if (inlineVersion !== undefined && !/^[1-9]\d*$/.test(inlineVersion)) {
            throw new Error(
                `Invalid key version in encrypted value: "${rawKeySegment}". ` +
                `Expected a positive integer version after ":".`
            );
        }

        // Support optional explicit $v<version>$ segment if present; reject conflicting dual versions.
        let keyVersion = inlineVersion;
        let offset = 1;
        if (restParts.length >= 5 && /^v(\d+)$/i.test(restParts[1])) {
            const explicitVersion = restParts[1].slice(1);
            if (!/^[1-9]\d*$/.test(explicitVersion)) {
                throw new Error(
                    `Invalid key version segment in encrypted value: "${restParts[1]}". ` +
                    `Expected a positive integer version.`
                );
            }
            if (inlineVersion !== undefined) {
                throw new Error(
                    `Conflicting key version specifications in encrypted value: ` +
                    `both inline ":${inlineVersion}" and segment "${restParts[1]}" were present.`
                );
            }
            keyVersion = explicitVersion;
            offset = 2;
        }

        if (restParts.length > offset + 4) {
            throw new Error(
                `Invalid encrypted value format: unexpected extra segments (got ${restParts.length - offset} payload parts after keyId).`
            );
        }

        const algorithm = restParts[offset];
        const iv = restParts[offset + 1];
        const ciphertext = restParts[offset + 2];
        const authTag = restParts[offset + 3];

        if (!algorithm || !iv || ciphertext === undefined || (authTag !== undefined && authTag === '')) {
            throw new Error(
                `Invalid encrypted value format: missing required algorithm, IV, ciphertext, or auth tag component.`
            );
        }

        return {
            marker: resolvedMarker,
            keyId,
            ...(keyVersion !== undefined ? { keyVersion } : {}),
            algorithm,
            iv,
            ciphertext,
            authTag
        };
    }

    /**
     * Validates that the key material for an encryption key can be loaded for writing, through
     * the same resolution {@link Encrypt} uses: the key's configured source (environment variable,
     * config file, vault, ...) with the key's own `KeyLookupValue` and current `KeyVersion`.
     *
     * @param encryptionKeyId - UUID of the encryption key
     * @param contextUser - User context for database access
     *
     * @throws Error if the key, its algorithm or its source is missing or inactive, or the key
     *   material cannot be loaded or has the wrong length
     */
    async ValidateKeyForWrite(encryptionKeyId: string, contextUser?: UserInfo): Promise<void> {
        await this.ensureConfigured(contextUser);
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);
        await this.getKeyMaterial(keyConfig, 'Write');
    }

    /**
     * Validates that key material is accessible at a given lookup value.
     *
     * Used before key rotation to verify the new key exists and is valid.
     *
     * @param lookupValue - The key source lookup value to validate
     * @param encryptionKeyId - The key ID (to get source configuration)
     * @param contextUser - User context for database access
     * @param keyVersion - Optional key version to resolve the lookup value at. Rotation passes
     *   the version it is rotating into, so the material validated is the material it will use.
     *
     * @throws Error if the key material cannot be accessed or is invalid
     */
    async ValidateKeyMaterial(
        lookupValue: string,
        encryptionKeyId: string,
        contextUser?: UserInfo,
        keyVersion?: string
    ): Promise<void> {
        if (!lookupValue || typeof lookupValue !== 'string') {
            throw new Error(
                'Invalid lookup value for key validation. ' +
                'Provide the environment variable name or config key for the new key.'
            );
        }

        // Ensure engine is configured
        await this.ensureConfigured(contextUser);

        // Get the key configuration to know the source type and algorithm
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);

        // Get or create the key source
        const source = await this.getOrCreateKeySource(keyConfig.source.driverClass);

        await this.loadMaterial({ ...keyConfig, source: { ...keyConfig.source, lookupValue } },
            keyVersion, 'Write', () => source.GetKey(lookupValue, keyVersion));
    }

    /**
     * Encrypts a value using a specific key lookup (for key rotation).
     *
     * During key rotation, we need to encrypt with the new key material
     * before updating the key metadata. This method allows specifying
     * an alternate lookup value and optional target key version for the
     * serialized envelope.
     *
     * @param plaintext - The value to encrypt
     * @param encryptionKeyId - The key ID (for algorithm/marker config)
     * @param keyLookupValue - Alternate lookup value for key material
     * @param contextUser - User context for database access
     * @param targetKeyVersion - Optional key version to stamp on the new envelope
     * @returns The encrypted value string
     */
    async EncryptWithLookup(
        plaintext: string | Buffer,
        encryptionKeyId: string,
        keyLookupValue: string,
        contextUser?: UserInfo,
        targetKeyVersion?: string
    ): Promise<string> {
        // Handle null/undefined
        if (plaintext === null || plaintext === undefined) {
            return plaintext as unknown as string;
        }

        // Ensure engine is configured
        await this.ensureConfigured(contextUser);

        // Get the base configuration
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);
        const effectiveConfig: KeyConfiguration = targetKeyVersion
            ? { ...keyConfig, keyVersion: targetKeyVersion }
            : keyConfig;

        // Get key material using the overridden lookup value
        const keyMaterial = await this.getKeyMaterialWithLookup(
            effectiveConfig,
            keyLookupValue
        );

        // Perform encryption with the overridden key and target version
        return this.performEncryption(plaintext, effectiveConfig, keyMaterial);
    }

    /**
     * Registers an out-of-band encrypted secret store (such as `CredentialEngine`
     * or custom encrypted JSON columns) so `RotateEncryptionKeyAction` can rotate
     * its ciphertexts or explicitly report it in `RotateKeyResult.skippedStores`.
     */
    /**
     * Returns the active versioned envelope write mode (`'on-rotation'` by default, or
     * `'always'` when explicitly set or `MJ_ENCRYPTION_VERSIONED_ENVELOPES=always`).
     */
    public GetVersionedEnvelopeWriteMode(): VersionedEnvelopeWriteMode {
        if (this._versionedEnvelopeWriteMode !== null) {
            return this._versionedEnvelopeWriteMode;
        }
        const envMode = process.env.MJ_ENCRYPTION_VERSIONED_ENVELOPES?.trim().toLowerCase();
        return envMode === 'always' || envMode === 'true' ? 'always' : 'legacy';
    }

    /**
     * Overrides the versioned envelope write mode for this process (pass `null` to restore
     * environment-driven default behavior).
     */
    public SetVersionedEnvelopeWriteMode(mode: VersionedEnvelopeWriteMode | null): void {
        this._versionedEnvelopeWriteMode = mode;
    }

    /**
     * Verifies during rotation preflight that key material for `targetHistoricalVersion` remains
     * resolvable from `newKeyLookupValue` through the key's configured source.
     *
     * Key material is validated for expected length and zeroed immediately after the check.
     */
    /**
     * Returns whether the encryption key's configured algorithm is authenticated (AEAD, e.g. AES-256-GCM).
     */
    public async IsKeyAlgorithmAEAD(encryptionKeyId: string, contextUser?: UserInfo): Promise<boolean> {
        await this.ensureConfigured(contextUser);
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);
        return Boolean(keyConfig.algorithm.isAEAD);
    }

    /**
     * Verifies during rotation preflight that key material for `targetHistoricalVersion` remains
     * resolvable from `newKeyLookupValue` AND matches the active key's current bytes via
     * constant-time comparison (prevents unrelated key collisions from passing preflight).
     */
    public async ValidateHistoricalKeyAccess(
        encryptionKeyId: string,
        newKeyLookupValue: string,
        targetHistoricalVersion: string,
        contextUser?: UserInfo
    ): Promise<void> {
        if (!newKeyLookupValue || typeof newKeyLookupValue !== 'string') {
            throw new Error('Invalid lookup value: must be a non-empty string');
        }
        if (!/^[1-9]\d*$/.test(targetHistoricalVersion)) {
            throw new Error(`Invalid historical key version "${targetHistoricalVersion}".`);
        }

        await this.ensureConfigured(contextUser);
        const keyConfig = this.buildKeyConfiguration(encryptionKeyId);
        const source = await this.getOrCreateKeySource(keyConfig.source.driverClass);
        const maxHistoricalVersion = Number.parseInt(targetHistoricalVersion, 10);

        // Verify EVERY retained version from `targetHistoricalVersion` down to v1 resolves to the
        // exact same key bytes under `newKeyLookupValue` as under the current lookup value.
        for (let v = maxHistoricalVersion; v >= 1; v--) {
            const verStr = String(v);
            const expectedMaterial = verStr === keyConfig.keyVersion
                ? await this.getKeyMaterial(keyConfig)
                : await this.getHistoricalKeyMaterial(keyConfig, verStr);
            const resolvedMaterial = await this.loadMaterial(
                { ...keyConfig, source: { ...keyConfig.source, lookupValue: newKeyLookupValue } },
                verStr, 'Write', () => source.GetHistoricalKey(newKeyLookupValue, verStr)
            );
            try {
                const matches =
                    resolvedMaterial.length === expectedMaterial.length &&
                    crypto.timingSafeEqual(Uint8Array.from(resolvedMaterial), Uint8Array.from(expectedMaterial));
                if (!matches) {
                    throw new Error(
                        `Historical key material resolved for version ${verStr} ` +
                        `does not match the active key material for encryption key ${encryptionKeyId}. ` +
                        `Keep the same naming stem (e.g. <BASE>_V${maxHistoricalVersion + 1}) so historical values remain decryptable.`
                    );
                }
            } finally {
                this.zeroBuffer(resolvedMaterial);
            }
        }
    }

    public RegisterEncryptedStore(registration: EncryptedStoreRegistration): void {
        if (!registration || !registration.storeName || registration.storeName.trim() === '') {
            throw new Error('EncryptedStoreRegistration requires a non-empty storeName.');
        }
        this._registeredStores.set(registration.storeName, registration);
    }

    /**
     * Unregisters a previously registered out-of-band encrypted store by name.
     */
    public UnregisterEncryptedStore(storeName: string): boolean {
        return this._registeredStores.delete(storeName);
    }

    /**
     * Returns all registered out-of-band encrypted stores, optionally filtered
     * to those matching `encryptionKeyId` (plus stores that do not pin a single key ID).
     */
    public GetRegisteredEncryptedStores(encryptionKeyId?: string): EncryptedStoreRegistration[] {
        const all = Array.from(this._registeredStores.values());
        if (!encryptionKeyId) {
            return all;
        }
        return all.filter(
            s => !s.encryptionKeyId || UUIDsEqual(s.encryptionKeyId, encryptionKeyId)
        );
    }

    /**
     * Clears all registered out-of-band encrypted stores.
     */
    public ClearRegisteredEncryptedStores(): void {
        this._registeredStores.clear();
    }

    /**
     * Clears key material and source caches.
     *
     * Call after key rotation or configuration changes to ensure
     * fresh data is loaded. The base class metadata caches are
     * handled separately via RefreshAllItems().
     *
     * Key material buffers are explicitly zeroed before removal
     * to minimize the window where sensitive bytes linger in memory.
     */
    ClearCaches(): void {
        this.zeroAndClearKeyMaterialCache();
        // Don't clear source cache - sources can be reused
    }

    /**
     * Clears all caches including base class metadata caches.
     *
     * This is more aggressive than ClearCaches() and should be used
     * when you need to completely refresh all cached data.
     */
    async ClearAllCaches(): Promise<void> {
        this.zeroAndClearKeyMaterialCache();
        await this.RefreshAllItems();
    }

    // ========================================================================
    // PRIVATE METHODS
    // ========================================================================

    /**
     * Resolves the encryption marker prefix matching `value`, checking the default marker first
     * and then any configured custom key markers (longest-first to prevent prefix collisions).
     */
    private findMatchingMarker(value: string): string | null {
        if (!value || typeof value !== 'string') {
            return null;
        }
        if (value.startsWith(ENCRYPTION_MARKER)) {
            return ENCRYPTION_MARKER;
        }
        if (this.Loaded) {
            const customMarkers: string[] = [];
            for (const key of this.EncryptionKeys) {
                if (key.Marker && key.Marker !== ENCRYPTION_MARKER && !customMarkers.includes(key.Marker)) {
                    customMarkers.push(key.Marker);
                }
            }
            customMarkers.sort((a, b) => b.length - a.length);
            for (const marker of customMarkers) {
                if (value.startsWith(marker)) {
                    return marker;
                }
            }
        }
        return null;
    }

    /**
     * Zeros all key material buffers and clears the cache.
     *
     * Overwrites each cached Buffer with 0x00 bytes before removing
     * references, reducing the window where key material persists
     * in process memory awaiting garbage collection.
     *
     * @private
     */
    private zeroAndClearKeyMaterialCache(): void {
        for (const entry of this._keyMaterialCache.values()) {
            entry.value.fill(0);
        }
        this._keyMaterialCache.clear();
    }

    /**
     * Zeros a single key material buffer (e.g. when replacing a stale cache entry).
     *
     * @private
     */
    private zeroBuffer(buf: Buffer): void {
        buf.fill(0);
    }

    /**
     * Ensures the engine is configured before operations.
     *
     * @private
     */
    private async ensureConfigured(contextUser?: UserInfo): Promise<void> {
        if (!this.Loaded) {
            await this.Config(false, contextUser);
        }
    }

    /**
     * Builds a KeyConfiguration object from the cached metadata.
     *
     * @private
     */
    private buildKeyConfiguration(keyId: string): KeyConfiguration {
        const keyConfig = this.GetKeyConfiguration(keyId);
        if (!keyConfig) {
            throw new Error(
                `Encryption key not found: ${keyId}. ` +
                'Ensure the key exists and the engine is configured.'
            );
        }

        const { key, algorithm, source } = keyConfig;

        // Validate key is usable
        if (key.Status === 'Expired') {
            throw new Error(
                `Encryption key "${key.Name}" has expired. ` +
                'Please rotate to a new key or update the expiration.'
            );
        }

        if (!key.IsActive) {
            throw new Error(
                `Encryption key "${key.Name}" is not active. ` +
                'Activate the key or select a different active key.'
            );
        }

        if (!algorithm.IsActive) {
            throw new Error(
                `Encryption algorithm "${algorithm.Name}" is not active. ` +
                'The key is configured to use a disabled algorithm.'
            );
        }

        if (!source.IsActive) {
            throw new Error(
                `Encryption key source "${source.Name}" is not active. ` +
                'The key is configured to use a disabled source type.'
            );
        }

        return {
            keyId: key.ID,
            keyVersion: key.KeyVersion || '1',
            marker: key.Marker || ENCRYPTION_MARKER,
            algorithm: {
                name: algorithm.Name,
                nodeCryptoName: algorithm.NodeCryptoName,
                keyLengthBits: algorithm.KeyLengthBits,
                ivLengthBytes: algorithm.IVLengthBytes,
                isAEAD: !!algorithm.IsAEAD
            },
            source: {
                driverClass: source.DriverClass,
                lookupValue: key.KeyLookupValue
            }
        };
    }

    /**
     * Performs the actual encryption operation.
     *
     * @private
     */
    private performEncryption(
        plaintext: string | Buffer,
        keyConfig: KeyConfiguration,
        keyMaterial: Buffer
    ): string {
        // Generate random IV
        const iv = crypto.randomBytes(keyConfig.algorithm.ivLengthBytes);

        // Create cipher options
        const cipherOptions: crypto.CipherGCMOptions | undefined =
            keyConfig.algorithm.isAEAD ? { authTagLength: 16 } : undefined;

        // Create cipher - use Uint8Array.from() for TS 5.9 Buffer compatibility
        const cipher = crypto.createCipheriv(
            keyConfig.algorithm.nodeCryptoName,
            Uint8Array.from(keyMaterial),
            Uint8Array.from(iv),
            cipherOptions
        );

        // Convert plaintext to buffer
        const data = typeof plaintext === 'string'
            ? Buffer.from(plaintext, 'utf8')
            : plaintext;

        // Encrypt
        const ciphertext = Buffer.concat([
            cipher.update(Uint8Array.from(data)),
            cipher.final()
        ] as unknown as Uint8Array[]);

        // Reader-first envelope emission (H7) + strict version grammar check (M2):
        // Embed <keyId>:<keyVersion> only when explicitly enabled ('always') AND the configured
        // keyVersion is a valid positive integer string that ParseEncryptedValue accepts.
        const writeMode = this.GetVersionedEnvelopeWriteMode();
        const isNumericVersion = typeof keyConfig.keyVersion === 'string' && /^[1-9]\d*$/.test(keyConfig.keyVersion);
        const includeVersion = writeMode === 'always' && isNumericVersion;
        const keySegment = includeVersion
            ? `${keyConfig.keyId}:${keyConfig.keyVersion}`
            : keyConfig.keyId;
        const body: string[] = [
            keySegment,
            keyConfig.algorithm.name,
            iv.toString('base64'),
            ciphertext.toString('base64')
        ];

        // Add auth tag for AEAD algorithms
        if (keyConfig.algorithm.isAEAD) {
            const authTag = (cipher as crypto.CipherGCM).getAuthTag();
            body.push(authTag.toString('base64'));
        }

        const joinedBody = body.join('$');
        return keyConfig.marker.endsWith('$')
            ? `${keyConfig.marker}${joinedBody}`
            : `${keyConfig.marker}$${joinedBody}`;
    }

    /**
     * Performs the actual decryption operation.
     *
     * @private
     */
    private performDecryption(
        parsed: EncryptedValueParts,
        keyConfig: KeyConfiguration,
        keyMaterial: Buffer
    ): string {
        // Decode IV from base64
        const iv = Buffer.from(parsed.iv, 'base64');

        // Validate IV length
        if (iv.length !== keyConfig.algorithm.ivLengthBytes) {
            throw new Error(
                `IV length mismatch: expected ${keyConfig.algorithm.ivLengthBytes} bytes, ` +
                `got ${iv.length} bytes. The encrypted value may be corrupted.`
            );
        }

        // Create decipher options
        const decipherOptions: crypto.CipherGCMOptions | undefined =
            keyConfig.algorithm.isAEAD ? { authTagLength: 16 } : undefined;

        // Create decipher - use Uint8Array.from() for TS 5.9 Buffer compatibility
        const decipher = crypto.createDecipheriv(
            keyConfig.algorithm.nodeCryptoName,
            Uint8Array.from(keyMaterial),
            Uint8Array.from(iv),
            decipherOptions
        );

        // Set auth tag for AEAD algorithms
        if (keyConfig.algorithm.isAEAD) {
            if (!parsed.authTag) {
                throw new Error(
                    `Missing authentication tag for ${keyConfig.algorithm.name}. ` +
                    `The encrypted value may be corrupted or was encrypted with a different algorithm.`
                );
            }

            const authTag = Buffer.from(parsed.authTag, 'base64');
            (decipher as crypto.DecipherGCM).setAuthTag(Uint8Array.from(authTag));
        }

        // Decode ciphertext
        const ciphertext = Buffer.from(parsed.ciphertext, 'base64');

        // Decrypt
        try {
            const plaintext = Buffer.concat([
                decipher.update(Uint8Array.from(ciphertext)),
                decipher.final()
            ] as unknown as Uint8Array[]);

            return plaintext.toString('utf8');
        } catch (err) {
            // Decryption errors - could be wrong key, corrupted data, or auth tag mismatch
            const message = err instanceof Error ? err.message : String(err);

            if (message.includes('Unsupported state') || message.includes('auth')) {
                throw new Error(
                    'Decryption failed: authentication tag mismatch. ' +
                    'This could mean the data was tampered with, the wrong key was used, ' +
                    'or the encrypted value is corrupted.'
                );
            }

            throw new Error(
                `Decryption failed: ${message}. ` +
                'The key may be incorrect or the encrypted value may be corrupted.'
            );
        }
    }

    private async loadMaterial(config: KeyConfiguration,
        version: string | undefined, operation: 'Read' | 'Write', load: () => Promise<Buffer>): Promise<Buffer> {
        const diagnostic = new EncryptionKeyUnavailableError(config.keyId,
            this.GetKeyConfiguration(config.keyId)?.key.Name ?? config.keyId,
            config.source.driverClass, config.source.lookupValue, version ?? null, operation);
        let reason: 'Missing' | 'InvalidLength' | 'SourceError' = 'SourceError';
        try {
            const material = await load();
            reason = material?.length ? 'InvalidLength' : 'Missing';
            try {
                this.validateKeyLength(material, config);
            } catch (error) {
                this.zeroBuffer(material);
                throw error;
            }
            ResetEncryptionKeyUnavailableDiagnostic(diagnostic);
            return material;
        } catch (error) {
            if (reason === 'SourceError' && error instanceof Error &&
                (error.message === ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE || /not found|missing|does not exist/i.test(error.message))) {
                reason = 'Missing';
            }
            ReportEncryptionKeyUnavailable(diagnostic, {
                Reason: reason,
                ErrorClass: error instanceof Error ? error.constructor.name : 'Unknown',
            });
            throw diagnostic;
        }
    }

    /**
     * Gets key material from cache or source.
     *
     * @private
     */
    private async getKeyMaterial(config: KeyConfiguration, operation: 'Read' | 'Write' = 'Read'): Promise<Buffer> {
        const cacheKey = `${config.keyId}:${config.keyVersion}`;

        // Check cache
        const cached = this.readCachedKeyMaterial(cacheKey);
        if (cached) {
            return cached;
        }

        // Get or create the key source
        const source = await this.getOrCreateKeySource(config.source.driverClass);

        const keyMaterial = await this.loadMaterial(config, config.keyVersion, operation,
            () => source.GetKey(config.source.lookupValue, config.keyVersion));

        // Cache it
        this.cacheKeyMaterial(cacheKey, keyMaterial);

        return keyMaterial;
    }

    /**
     * Gets key material for a version older than the key's current one, from cache or source.
     *
     * Cached under its own key so it can never be served as a current-version lookup.
     *
     * @private
     */
    private async getHistoricalKeyMaterial(config: KeyConfiguration, keyVersion: string): Promise<Buffer> {
        const cacheKey = `${config.keyId}:${keyVersion}:historical`;
        const cached = this.readCachedKeyMaterial(cacheKey);
        if (cached) {
            return cached;
        }

        const source = await this.getOrCreateKeySource(config.source.driverClass);
        const keyMaterial = await this.loadMaterial(config, keyVersion, 'Read',
            () => source.GetHistoricalKey(config.source.lookupValue, keyVersion));
        this.cacheKeyMaterial(cacheKey, keyMaterial);
        return keyMaterial;
    }

    /**
     * Returns unexpired cached key material, zeroing an expired buffer before it is replaced.
     *
     * @private
     */
    private readCachedKeyMaterial(cacheKey: string): Buffer | null {
        const cached = this._keyMaterialCache.get(cacheKey);
        if (!cached) {
            return null;
        }
        if (cached.expiry > new Date()) {
            return cached.value;
        }
        this.zeroBuffer(cached.value);
        return null;
    }

    /**
     * Caches key material for the configured TTL.
     *
     * @private
     */
    private cacheKeyMaterial(cacheKey: string, keyMaterial: Buffer): void {
        this._keyMaterialCache.set(cacheKey, {
            value: keyMaterial,
            expiry: new Date(Date.now() + this._keyMaterialCacheTtlMs)
        });
    }

    /**
     * Gets key material using an overridden lookup value (for rotation).
     *
     * @private
     */
    private async getKeyMaterialWithLookup(
        config: KeyConfiguration,
        lookupValue: string
    ): Promise<Buffer> {
        // Don't cache - this is for rotation with temporary lookup values
        const source = await this.getOrCreateKeySource(config.source.driverClass);

        return this.loadMaterial({ ...config, source: { ...config.source, lookupValue } },
            config.keyVersion, 'Write', () => source.GetKey(lookupValue, config.keyVersion));
    }

    /**
     * Gets or creates a key source instance.
     *
     * @private
     */
    private async getOrCreateKeySource(
        driverClass: string
    ): Promise<EncryptionKeySourceBase> {
        // Check cache
        let source = this._keySourceCache.get(driverClass);

        if (source) {
            return source;
        }

        // Create new instance via ClassFactory
        try {
            const result = MJGlobal.Instance.ClassFactory.CreateInstance<EncryptionKeySourceBase>(
                EncryptionKeySourceBase,
                driverClass
            );
            if (result) {
                source = result;
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new Error(
                `Failed to create key source "${driverClass}": ${message}. ` +
                'Ensure the key source provider is properly registered.'
            );
        }

        if (!source) {
            throw new Error(
                `Key source "${driverClass}" not found. ` +
                'Ensure the provider class is registered with @RegisterClass.'
            );
        }

        // Initialize the source
        await source.Initialize();

        // Validate configuration — fail closed so misconfigured sources are never cached or used
        if (!source.ValidateConfiguration()) {
            const errorMessage =
                `Key source "${driverClass}" configuration validation failed. ` +
                'Ensure all required configuration settings are provided for this key source.';
            LogError(errorMessage);
            await source.Dispose().catch(() => {});
            throw new Error(errorMessage);
        }

        // Cache it only after initialization and configuration validation both succeed
        this._keySourceCache.set(driverClass, source);

        return source;
    }

    /**
     * Validates that key material has the correct length for the algorithm.
     *
     * @private
     */
    private validateKeyLength(keyMaterial: Buffer, config: KeyConfiguration): void {
        const expectedBytes = config.algorithm.keyLengthBits / 8;

        if (keyMaterial.length !== expectedBytes) {
            throw new Error(
                `Key length mismatch for "${config.algorithm.name}": ` +
                `expected ${expectedBytes} bytes (${config.algorithm.keyLengthBits} bits), ` +
                `got ${keyMaterial.length} bytes (${keyMaterial.length * 8} bits). ` +
                `Generate a correct key with: openssl rand -base64 ${expectedBytes}`
            );
        }
    }

    /**
     * Validates that a string is a valid UUID.
     *
     * @private
     */
    private isValidUUID(value: string): boolean {
        if (!value || typeof value !== 'string') {
            return false;
        }

        // Standard UUID format
        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        return uuidPattern.test(value);
    }

    // ========================================================================
    // KEY VALIDATION
    // ========================================================================

    /**
     * Validates that ALL active encryption keys have accessible key material.
     *
     * This method iterates through every active encryption key in the system,
     * instantiates the appropriate key source provider, and delegates validation
     * to each provider's `ValidateKeyAccessibility()` method. Each provider
     * encapsulates its own validation logic and generates source-specific
     * error messages with actionable remediation steps.
     *
     * The engine never touches key material during validation — that stays
     * encapsulated within each provider.
     *
     * A failed result also says whether the source holds the key at all (`IsConfigured`), so a
     * key this install was never given can be told from one that is present but unusable.
     *
     * @param contextUser - User context for database access
     * @returns Array of validation results, one per active key
     */
    async ValidateAllKeys(contextUser?: UserInfo): Promise<Array<{
        KeyName: string;
        KeyId: string;
        SourceType: string;
        KeyVersion: string | null;
        LookupValue: string;
        IsAccessible: boolean;
        IsConfigured?: boolean;
        Error?: string;
    }>> {
        await this.ensureConfigured(contextUser);

        const activeKeys = this.ActiveEncryptionKeys;

        // Validate all keys concurrently — each validation is independent
        return Promise.all(activeKeys.map(key => this.validateSingleKey(key)));
    }

    /**
     * Validates a single encryption key by delegating to its source provider.
     *
     * @private
     */
    private async validateSingleKey(key: { ID: string; Name: string; KeyLookupValue?: string; KeyVersion?: string }): Promise<{
        KeyName: string;
        KeyId: string;
        SourceType: string;
        KeyVersion: string | null;
        LookupValue: string;
        IsAccessible: boolean;
        IsConfigured?: boolean;
        Error?: string;
    }> {
        const result = {
            KeyName: key.Name,
            KeyId: key.ID,
            SourceType: '',
            KeyVersion: key.KeyVersion || '1',
            LookupValue: key.KeyLookupValue || '',
            IsAccessible: false,
            IsConfigured: undefined as boolean | undefined,
            Error: undefined as string | undefined
        };

        try {
            // Validate metadata configuration (key, algorithm, source all active)
            const keyConfig = this.buildKeyConfiguration(key.ID);
            result.SourceType = keyConfig.source.driverClass;
            result.LookupValue = keyConfig.source.lookupValue;

            // Get or create the key source provider
            const source = await this.getOrCreateKeySource(keyConfig.source.driverClass);

            // Delegate validation entirely to the provider — each provider
            // encapsulates its own validation logic, error messages, and
            // remediation guidance. Key material never flows back to the engine.
            const expectedBytes = keyConfig.algorithm.keyLengthBits / 8;
            const validation = await source.ValidateKeyAccessibility(
                keyConfig.source.lookupValue,
                keyConfig.keyVersion,
                expectedBytes
            );

            result.IsAccessible = validation.IsAccessible;
            result.Error = validation.IsAccessible ? undefined : ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE;
            // Whether the source holds the key at all, as opposed to holding one that fails
            // validation. Asked only on failure, so a remote source costs nothing extra.
            if (!validation.IsAccessible) {
                try {
                    result.IsConfigured = await source.KeyExists(keyConfig.source.lookupValue);
                } catch {
                    result.IsConfigured = true; // can't tell: keep the validation error as the whole story
                }
            }
        } catch {
            result.Error = ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE;
        }

        return result;
    }
}
