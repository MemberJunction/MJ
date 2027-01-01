/**
 * @fileoverview MemberJunction Field-Level Encryption Package
 *
 * This package provides field-level encryption capabilities for MemberJunction
 * entities. It enables encrypting sensitive data at rest in the database while
 * providing transparent decryption for authorized access.
 *
 * ## Features
 *
 * - **AES-256-GCM/CBC encryption** - Industry-standard authenticated encryption
 * - **Pluggable key sources** - Environment variables, config files, or custom providers
 * - **Declarative configuration** - Enable encryption via EntityField metadata
 * - **Transparent operation** - Automatic encrypt on save, decrypt on load
 * - **Key rotation support** - Full re-encryption with transactional safety
 *
 * ## Quick Start
 *
 * ```typescript
 * import { EncryptionEngine } from '@memberjunction/encryption';
 *
 * const engine = EncryptionEngine.Instance;
 *
 * // Encrypt a value
 * const encrypted = await engine.Encrypt(
 *   'sensitive-data',
 *   encryptionKeyId,
 *   contextUser
 * );
 *
 * // Decrypt a value
 * const decrypted = await engine.Decrypt(encrypted, contextUser);
 *
 * // Check if value is encrypted
 * if (engine.IsEncrypted(someValue)) {
 *   // Handle encrypted value
 * }
 * ```
 *
 * ## Key Source Providers
 *
 * Built-in providers:
 * - `EnvVarKeySource` - Reads keys from environment variables
 * - `ConfigFileKeySource` - Reads keys from mj.config.cjs
 *
 * To create a custom provider, extend `EncryptionKeySourceBase`.
 *
 * ## Security Considerations
 *
 * - Keys are never stored in the database
 * - Authenticated encryption (GCM) prevents tampering
 * - Random IVs for each encryption operation
 * - Cached key material has configurable TTL
 *
 * ## API Key Management
 *
 * API key functionality has been moved to the `@memberjunction/api-keys` package.
 * Use that package for API key generation, validation, and scope-based authorization.
 *
 * @module @memberjunction/encryption
 * @packageDocumentation
 */

// Core interfaces and types
export {
    EncryptionKeySourceConfig,
    EncryptedValueParts,
    KeyConfiguration,
    KeyValidationResult,
    EncryptedStoreRegistration,
    EncryptedStoreRotationContext,
    RotateKeyParams,
    RotateKeyResult,
    VersionedEnvelopeWriteMode,
    EnableFieldEncryptionParams,
    EnableFieldEncryptionResult
} from './interfaces';

// Base class for key source providers
export { EncryptionKeySourceBase } from './EncryptionKeySourceBase';

// Core encryption engine
export { EncryptionEngine } from './EncryptionEngine';
export {
    EncryptionKeyUnavailableError,
    IsEncryptionKeyUnavailable,
    ReportEncryptionKeyUnavailable,
    ENCRYPTION_KEY_UNAVAILABLE
} from './EncryptionKeyUnavailableError';

// Startup validation (auto-registered via @RegisterForStartup)
export { EncryptionStartupValidator } from './EncryptionStartupValidator';

// Built-in key source providers
export { EnvVarKeySource } from './providers/EnvVarKeySource';
export { ConfigFileKeySource } from './providers/ConfigFileKeySource';

// Cloud key source providers (require optional dependencies)
export { AWSKMSKeySource } from './providers/AWSKMSKeySource';
export { AzureKeyVaultKeySource } from './providers/AzureKeyVaultKeySource';

// Actions for key management and data migration
export { RotateEncryptionKeyAction } from './actions/RotateEncryptionKeyAction';
export { EnableFieldEncryptionAction } from './actions/EnableFieldEncryptionAction';
export { ScrubEncryptedRecordChangesAction } from './actions/ScrubEncryptedRecordChangesAction';
export {
    RecordChangeEncryptionScrubber,
    DEFAULT_SCRUB_BATCH_SIZE,
    type RecordChangeScrubOptions,
    type EntityScrubSummary,
    type RecordChangeScrubResult,
} from './RecordChangeEncryptionScrubber';

// Reusable salted scrypt password hashing and memorable password generation
export {
    PASSWORD_SCRYPT_N,
    PASSWORD_SCRYPT_R,
    PASSWORD_SCRYPT_P,
    PASSWORD_SCRYPT_KEY_LEN,
    PASSWORD_SCRYPT_SALT_BYTES,
    DEFAULT_MIN_PASSWORD_LENGTH,
    DEFAULT_MAX_PASSWORD_LENGTH,
    PasswordValidationOptions,
    PasswordValidationResult,
    ValidatePasswordInput,
    IsValidPasswordHash,
    HashPassword,
    VerifyPassword,
    GenerateMemorablePassword
} from './PasswordHashUtility';
