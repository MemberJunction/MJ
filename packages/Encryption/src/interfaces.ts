/**
 * @fileoverview Type definitions and interfaces for the MemberJunction encryption system.
 *
 * This module defines the core types used throughout the encryption package:
 * - Configuration interfaces for key sources
 * - Parsed encrypted value structure
 * - Key configuration for runtime operations
 *
 * @module @memberjunction/encryption
 * @see {@link EncryptionEngine} for the main encryption/decryption API
 * @see {@link EncryptionKeySourceBase} for implementing custom key sources
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

/**
 * Configuration passed to encryption key source providers during instantiation.
 *
 * Key sources use this configuration to understand how to retrieve key material.
 * The specific properties used depend on the key source implementation.
 *
 * @example
 * ```typescript
 * // Environment variable source config
 * const envConfig: EncryptionKeySourceConfig = {
 *   lookupValue: 'MJ_ENCRYPTION_KEY_PII'
 * };
 *
 * // Config file source config
 * const fileConfig: EncryptionKeySourceConfig = {
 *   lookupValue: 'pii_master_key'
 * };
 * ```
 */
export interface EncryptionKeySourceConfig {
    /**
     * The identifier used to look up the key from the source.
     * - For env vars: the environment variable name
     * - For config files: the key name in the encryptionKeys section
     * - For vaults: the secret path
     */
    lookupValue?: string;

    /**
     * Optional additional configuration specific to the key source.
     * Providers can cast this to their specific config type.
     */
    additionalConfig?: Record<string, unknown>;
}

/**
 * Represents the parsed components of an encrypted value string.
 *
 * Encrypted values follow the format:
 * - Versioned (v2+ envelope): `$ENC$<keyId>:<keyVersion>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`
 * - Legacy (v1 envelope): `$ENC$<keyId>$<algorithm>$<iv>$<ciphertext>[$<authTag>]`
 *
 * This structure allows the encryption engine to:
 * 1. Identify which key and key version were used for encryption
 * 2. Determine the algorithm for decryption
 * 3. Extract the IV and ciphertext for the crypto operation
 * 4. Verify authenticity with the auth tag (for AEAD algorithms)
 *
 * @example
 * ```typescript
 * const parts = engine.ParseEncryptedValue(encryptedValue);
 * console.log(parts.keyId); // UUID of the encryption key
 * console.log(parts.keyVersion); // '1', '2', or undefined for legacy envelopes
 * console.log(parts.algorithm); // 'AES-256-GCM'
 * ```
 */
export interface EncryptedValueParts {
    /**
     * The encryption marker prefix (default '$ENC$' or a configured per-key custom marker).
     * Used for quick detection of encrypted values.
     */
    marker: string;

    /**
     * The UUID of the encryption key used.
     * References the EncryptionKey entity in the database.
     */
    keyId: string;

    /**
     * The version of the encryption key embedded in the ciphertext envelope.
     * Present on versioned envelopes (`$ENC$<keyId>:<keyVersion>$...` or `$ENC$<keyId>$v<keyVersion>$...`),
     * and `undefined` on legacy unversioned v1 envelopes.
     */
    keyVersion?: string;

    /**
     * The algorithm name used for encryption.
     * Matches the Name field in the EncryptionAlgorithm entity.
     * @example 'AES-256-GCM', 'AES-256-CBC'
     */
    algorithm: string;

    /**
     * Base64-encoded initialization vector.
     * Randomly generated for each encryption operation.
     */
    iv: string;

    /**
     * Base64-encoded encrypted data.
     */
    ciphertext: string;

    /**
     * Base64-encoded authentication tag for AEAD algorithms.
     * Only present for algorithms like AES-GCM that provide authentication.
     * Undefined for non-AEAD algorithms like AES-CBC.
     */
    authTag?: string;
}

/**
 * Complete key configuration loaded from the database.
 *
 * This structure contains everything needed to perform encryption
 * or decryption operations, cached for performance.
 *
 * @internal Used by EncryptionEngine for key management
 */
export interface KeyConfiguration {
    /** The encryption key's unique identifier (UUID) */
    keyId: string;

    /**
     * Current version of the key for this configuration.
     * Incremented during key rotation operations.
     */
    keyVersion: string;

    /**
     * Prefix marker for encrypted values.
     * Defaults to '$ENC$' but can be customized per key.
     */
    marker: string;

    /** Algorithm configuration */
    algorithm: {
        /** Display name of the algorithm (e.g., 'AES-256-GCM') */
        name: string;

        /** Node.js crypto module algorithm identifier (e.g., 'aes-256-gcm') */
        nodeCryptoName: string;

        /** Required key length in bits (e.g., 256 for AES-256) */
        keyLengthBits: number;

        /** Required IV length in bytes (e.g., 12 for GCM, 16 for CBC) */
        ivLengthBytes: number;

        /**
         * Whether the algorithm provides Authenticated Encryption with Associated Data.
         * AEAD algorithms (like AES-GCM) provide both confidentiality and integrity.
         */
        isAEAD: boolean;
    };

    /** Key source configuration for retrieving key material */
    source: {
        /**
         * The registered class name of the key source provider.
         * Used with ClassFactory to instantiate the provider.
         */
        driverClass: string;

        /**
         * The lookup value passed to the key source.
         * Interpretation depends on the source type.
         */
        lookupValue: string;
    };
}

/**
 * Result of validating whether a specific encryption key's material is accessible.
 *
 * Returned by {@link EncryptionKeySourceBase.ValidateKeyAccessibility}.
 * Each key source provider generates source-specific error messages with
 * actionable remediation steps, keeping that knowledge encapsulated
 * within the provider rather than in the engine.
 */
export interface KeyValidationResult {
    /** Whether the key material was successfully accessed and validated */
    IsAccessible: boolean;

    /**
     * Human-readable error with source-specific remediation steps.
     * Only present when IsAccessible is false.
     *
     * Examples:
     * - EnvVar: 'Environment variable "MJ_BASE_ENCRYPTION_KEY" is not set. Set it with: export MJ_BASE_ENCRYPTION_KEY=$(openssl rand -base64 32)'
     * - ConfigFile: 'Key "pii_master" not found in mj.config.cjs. Add it to the "encryptionKeys" section.'
     * - AWS KMS: 'AWS KMS access denied. Ensure kms:Decrypt permission is granted.'
     * - Azure: 'Azure Key Vault secret not accessible. Check vault URL and credentials.'
     */
    Error?: string;
}

/**
 * Context supplied to a registered out-of-band encrypted store during key rotation.
 */
export interface EncryptedStoreRotationContext {
    /** UUID of the encryption key being rotated. */
    encryptionKeyId: string;
    /** Lookup value for the new key material. */
    newKeyLookupValue: string;
    /** Target key version being rotated into (e.g. `'2'`). */
    newKeyVersion: string;
    /** Configured batch size for rotation operations. */
    batchSize: number;
    /** Server-side user context for database operations. */
    contextUser?: UserInfo;
    /** Optional metadata provider override. */
    provider?: IMetadataProvider;
    /**
     * Convenience callback that decrypts a single `$ENC$...` ciphertext with the key's
     * historical version and re-encrypts it using the new key material and version.
     */
    reEncrypt: (ciphertext: string) => Promise<string>;
}

/**
 * Registration descriptor for subsystems that store `$ENC$` ciphertexts outside
 * standard `EntityField.Encrypt = 1` columns (for example, `CredentialEngine` JSON
 * `Values` blobs or custom encrypted configuration payloads).
 *
 * Registering a store with `EncryptionEngine.Instance.RegisterEncryptedStore(...)`
 * allows `RotateEncryptionKeyAction` to include it in key rotation or explicitly
 * report it in `skippedStores` if no `rotate` callback is supplied.
 */
export interface EncryptedStoreRegistration {
    /** Unique human-readable store identifier (e.g., `'MJ: Credentials.Values'`). */
    storeName: string;
    /**
     * Optional UUID of the encryption key this store uses. When omitted, the store
     * is evaluated for every key rotation (since individual JSON keys inside the store
     * may reference any encryption key).
     */
    encryptionKeyId?: string;
    /**
     * Optional rotation callback that re-encrypts values in this store and returns
     * the number of records rotated. When omitted, `RotateEncryptionKeyAction`
     * records `storeName` in `RotateKeyResult.skippedStores`.
     */
    rotate?: (context: EncryptedStoreRotationContext) => Promise<number>;
    /**
     * Set to `true` when `rotate` performs all writes through `context.provider` inside the
     * active database transaction started by `RotateEncryptionKeyAction`, guaranteeing atomic
     * rollback if any subsequent step fails.
     *
     * Stores that write outside the provider transaction MUST supply a {@link rollback}
     * handler or they will be rejected in rotation preflight.
     */
    participatesInProviderTransaction?: boolean;
    /**
     * Compensating rollback handler invoked in reverse order if a later step in key rotation
     * fails after this store's `rotate` callback completed outside the database transaction.
     */
    rollback?: (context: EncryptedStoreRotationContext) => Promise<void>;
}

/**
 * Result structure returned by key rotation operations.
 *
 * @see {@link RotateEncryptionKeyAction} for the rotation action
 */
export interface RotateKeyResult {
    /** Whether the rotation completed successfully */
    success: boolean;

    /** Total number of records that were re-encrypted */
    recordsProcessed: number;

    /**
     * List of fields and registered stores that were processed.
     * Format: `'EntityName.FieldName'` or registered `storeName`.
     */
    fieldsProcessed: string[];

    /**
     * Registered out-of-band encrypted stores that did not provide a `rotate` handler
     * and therefore still hold ciphertexts under their historical key version.
     */
    skippedStores?: string[];

    /**
     * Optional warning when the rotation transaction committed successfully but
     * post-commit in-memory cache refresh failed.
     */
    cacheRefreshWarning?: string;

    /** Error message if rotation failed */
    error?: string;
}

/**
 * Controls when {@link EncryptionEngine} emits versioned `<keyId>:<keyVersion>` envelopes:
 * - `'legacy'` (default, reader-first): readers parse both versioned and unversioned envelopes,
 *   while writers continue emitting legacy-compatible `<keyId>` envelopes for all versions
 *   (including pre-existing version 2+ deployments) so rolling upgrades never break older pods.
 * - `'always'`: emits self-describing `<keyId>:<keyVersion>` envelopes for every positive-integer
 *   key version. Enable via `MJ_ENCRYPTION_VERSIONED_ENVELOPES=always` once all readers are upgraded.
 */
export type VersionedEnvelopeWriteMode = 'legacy' | 'always';

/**
 * Parameters for key rotation operations.
 *
 * @see {@link RotateEncryptionKeyAction} for the rotation action
 */
export interface RotateKeyParams {
    /** UUID of the encryption key to rotate */
    encryptionKeyId: string;

    /**
     * Lookup value for the new key material.
     * The new key must be accessible via the key source before rotation.
     */
    newKeyLookupValue: string;

    /**
     * Number of records to process per batch.
     * Larger batches are faster but use more memory.
     * @default 100
     */
    batchSize?: number;
}

/**
 * Result structure for field encryption operations.
 *
 * @see {@link EnableFieldEncryptionAction}
 */
export interface EnableFieldEncryptionResult {
    /** Whether the operation completed successfully */
    success: boolean;

    /** Number of records that were encrypted */
    recordsEncrypted: number;

    /** Number of records that were already encrypted (skipped) */
    recordsSkipped: number;

    /** Error message if the operation failed */
    error?: string;
}

/**
 * Parameters for enabling encryption on existing data.
 *
 * @see {@link EnableFieldEncryptionAction}
 */
export interface EnableFieldEncryptionParams {
    /** UUID of the EntityField to encrypt */
    entityFieldId: string;

    /**
     * Number of records to process per batch.
     * @default 100
     */
    batchSize?: number;
}
