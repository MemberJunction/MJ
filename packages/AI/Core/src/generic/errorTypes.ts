/**
 * Categorizes error types that can occur during AI model operations.
 * These categories help determine appropriate retry and failover strategies.
 *
 * @typedef {'RateLimit' | 'NoCredit' | 'Authentication' | 'ServiceUnavailable' | 'InternalServerError' | 'NetworkError' | 'InvalidRequest' | 'VendorValidationError' | 'ContextLengthExceeded' | 'ModelError' | 'Cancelled' | 'Unknown'} AIErrorType
 *
 * @description
 * - `RateLimit`: Rate limit exceeded - typically HTTP 429. Suggests switching to another provider or waiting
 * - `NoCredit`: Insufficient credits or quota for billing - typically HTTP 402/403. Account has no credits/balance or quota exhausted. Suggests switching to another provider
 * - `Authentication`: Authentication or authorization failure - typically HTTP 401/403. Usually indicates invalid API key or permissions issue
 * - `NoCredentials`: No valid API credentials/keys configured for any model-vendor combination. This is a configuration error that cannot be resolved by retrying — the user must configure credentials
 * - `ServiceUnavailable`: Service temporarily unavailable - typically HTTP 503. Suggests the service is down or overloaded
 * - `InternalServerError`: Internal server error - typically HTTP 500. Indicates a problem on the provider's side
 * - `NetworkError`: Network connectivity issues. Connection timeouts, DNS failures, etc.
 * - `InvalidRequest`: Invalid request format or parameters - typically HTTP 400. Usually indicates a structural problem with the request (malformed JSON, invalid syntax)
 * - `VendorValidationError`: Vendor-specific schema or field validation error - typically HTTP 400/422. Field requirements, missing properties, schema validation that may be vendor-specific
 * - `ContextLengthExceeded`: Context length exceeded - typically HTTP 400 with context_length_exceeded code. Suggests switching to a model with larger context window
 * - `ModelError`: Model-specific errors. Model not found, model overloaded, etc.
 * - `Cancelled`: The caller cancelled the request through its abort signal. Fatal, and never failed over or retried: doing either would defeat the cancellation. An abort caused by a timeout is a `NetworkError` instead
 * - `Unknown`: Unknown or unclassified error
 *
 * @since 2.47.0
 */
export type AIErrorType =
    | 'RateLimit'
    | 'NoCredit'
    | 'Authentication'
    | 'NoCredentials'
    | 'ServiceUnavailable'
    | 'InternalServerError'
    | 'NetworkError'
    | 'InvalidRequest'
    | 'VendorValidationError'
    | 'ContextLengthExceeded'
    | 'ModelError'
    | 'Cancelled'
    | 'Unknown';

/**
 * Categorizes error severity levels to guide retry and failover strategies.
 * 
 * @typedef {'Transient' | 'Retriable' | 'Fatal'} ErrorSeverity
 * 
 * @description
 * - `Transient`: Temporary error that may resolve with immediate retry
 * - `Retriable`: Error that requires waiting or switching providers before retry
 * - `Fatal`: Fatal error that won't be resolved by retrying
 * 
 * @since 2.47.0
 */
export type ErrorSeverity = 
    | 'Transient'
    | 'Retriable'
    | 'Fatal';

/**
 * Provides detailed, structured error information for AI operations.
 * This interface enables intelligent error handling, retry logic, and provider failover decisions.
 * 
 * @interface AIErrorInfo
 * @since 2.47.0
 * 
 * @example
 * ```typescript
 * const errorInfo: AIErrorInfo = {
 *   httpStatusCode: 429,
 *   errorType: 'RateLimit',
 *   severity: 'Retriable',
 *   suggestedRetryDelaySeconds: 30,
 *   canFailover: true,
 *   providerErrorCode: 'rate_limit_exceeded'
 * };
 * ```
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AIErrorInfo {
    /**
     * HTTP status code returned by the provider's API.
     * Common codes include:
     * - 429: Rate limit exceeded
     * - 401/403: Authentication/Authorization failure
     * - 500: Internal server error
     * - 503: Service unavailable
     * 
     * @type {number | undefined}
     * @memberof AIErrorInfo
     */
    httpStatusCode?: number;
    
    /**
     * Categorized error type for standardized error handling.
     * This allows consistent error handling across different AI providers.
     * 
     * @type {AIErrorType}
     * @memberof AIErrorInfo
     */
    errorType: AIErrorType;
    
    /**
     * Severity level indicating how the error should be handled.
     * Used to determine whether to retry immediately, wait, or fail permanently.
     * 
     * @type {ErrorSeverity}
     * @memberof AIErrorInfo
     */
    severity: ErrorSeverity;
    
    /**
     * Suggested delay in seconds before retrying the operation.
     * For rate limits, this often comes from the provider's Retry-After header.
     * If undefined, the caller should use exponential backoff or default delays.
     * 
     * @type {number | undefined}
     * @memberof AIErrorInfo
     */
    suggestedRetryDelaySeconds?: number;
    
    /**
     * Indicates whether this error might be resolved by switching to another provider.
     * - `true`: Error is provider-specific (rate limit, service down)
     * - `false`: Error is request-specific (bad API key, invalid parameters)
     * 
     * @type {boolean}
     * @memberof AIErrorInfo
     */
    canFailover: boolean;
    
    /**
     * Original error code from the provider's SDK or API.
     * This preserves provider-specific error codes for debugging.
     * Examples: 'rate_limit_exceeded', 'model_not_found', 'invalid_api_key'
     * 
     * @type {string | undefined}
     * @memberof AIErrorInfo
     */
    providerErrorCode?: string;
    
    /**
     * Additional context or metadata about the error.
     * Can include provider name, error timestamps, request IDs, etc.
     * This field is flexible to accommodate provider-specific information.
     * 
     * @type {Record<string, any> | undefined}
     * @memberof AIErrorInfo
     */
    context?: Record<string, any>;

    /**
     * Original error object thrown by the provider's SDK or API.
     * This allows for deeper inspection if needed.
     * 
     * @type {any}
     * @memberof AIErrorInfo
     */
    error?: any;
}