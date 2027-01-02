// Core engine
export { CredentialEngine } from './CredentialEngine';

// Expiration policy, evaluation, and typed resolution errors
export {
    EvaluateExpiration,
    IsExpired,
    DEFAULT_EXPIRATION_CONFIG,
    DEFAULT_EXPIRATION_WARNING_WINDOW_MS,
    CredentialResolutionError,
    CredentialExpiredError,
    CredentialInactiveError,
    CredentialTypeMismatchError,
    CredentialAccessDeniedError,
    CredentialNotFoundError,
    CredentialOwnerMismatchError,
    CredentialValuesUnreadableError
} from './expiration';

export type {
    CredentialExpirationPolicy,
    CredentialExpirationStatus,
    CredentialExpirationConfig,
    CredentialExpirationEvaluation
} from './expiration';

// Types
export {
    CredentialResolutionOptions,
    ResolvedCredential,
    StoreCredentialOptions,
    UpdateCredentialOptions,
    CredentialValidationResult,
    CredentialAccessDetails,
    // Pre-defined credential value interfaces for type safety
    APIKeyCredentialValues,
    APIKeyWithEndpointCredentialValues,
    OAuth2ClientCredentialValues,
    BasicAuthCredentialValues,
    AzureServicePrincipalCredentialValues,
    AWSIAMCredentialValues,
    DatabaseConnectionCredentialValues,
    TwilioCredentialValues,
    UserDelegatedOAuthCredentialValues,
    StoreUserDelegatedCredentialOptions,
    GitHubAppCredentialValues,
    GitHubPATCredentialValues
} from './types';

// Re-export entity types for convenience
export {
    MJCredentialEntity,
    MJCredentialTypeEntity,
    MJCredentialCategoryEntity
} from '@memberjunction/core-entities';
