import { AIErrorInfo, AIErrorType, ErrorSeverity } from './errorTypes.js';
import { IsAbortError, REQUEST_CANCELLED_CODE } from './cancellation.js';
import { ContainsInOrderOnOneLine, FirstBraceSpanOnOneLine } from './linearTextScan.js';

/**
 * Utility class for analyzing errors from various AI providers and mapping them to standardized error information.
 * This class provides a consistent way to interpret errors across different provider SDKs.
 * 
 * @class ErrorAnalyzer
 * @since 2.47.0
 * 
 * @example
 * ```typescript
 * try {
 *   const result = await provider.chat(params);
 * } catch (error) {
 *   const errorInfo = ErrorAnalyzer.analyzeError(error, 'OpenAI');
 *   if (errorInfo.canFailover) {
 *     // Try another provider
 *   }
 * }
 * ```
 */
export class ErrorAnalyzer {
    /**
     * Analyzes an error from an AI provider and returns standardized error information.
     * This method extracts relevant details from provider-specific error formats and
     * maps them to a consistent structure for easier handling.
     * 
     * @static
     * @param {any} error - The error object thrown by the provider SDK
     * @param {string} [providerName] - Optional name of the provider for context
     * @returns {AIErrorInfo} Standardized error information
     * 
     * @example
     * ```typescript
     * const errorInfo = ErrorAnalyzer.analyzeError(error, 'Anthropic');
     * console.log(`Error type: ${errorInfo.errorType}`);
     * console.log(`Can retry: ${errorInfo.severity !== 'Fatal'}`);
     * ```
     */
    static AnalyzeError(error: any, providerName?: string): AIErrorInfo {
        // A failed result that already carries its driver's classification keeps it. A streaming call
        // rejects with its failed ChatResult (BaseLLM), not an Error; analyzed afresh, that object has
        // no message and no status, so an invalid key classified 'Authentication'/'Fatal' by the driver
        // came out 'Unknown'/'Transient' — failover kept going and agents retried a fatal error.
        const carried = this.carriedErrorInfo(error);
        if (carried) {
            return carried;
        }

        // Extract HTTP status code if available
        const httpStatusCode = this.extractHttpStatusCode(error);
        
        // Determine error type based on status code and error properties
        const errorType = this.determineErrorType(error, httpStatusCode);
        
        // Determine severity
        const severity = this.determineSeverity(errorType);
        
        // Check if failover is appropriate
        const canFailover = this.canFailoverForError(errorType);
        
        // Extract retry delay if available
        const suggestedRetryDelaySeconds = this.extractRetryDelay(error);
        
        // Extract provider error code
        const providerErrorCode = this.extractProviderErrorCode(error);
        
        // Check provider error code for context length exceeded (in case message parsing missed it)
        if (providerErrorCode === 'context_length_exceeded') {
            return {
                error,
                httpStatusCode,
                errorType: 'ContextLengthExceeded',
                severity: 'Fatal',
                canFailover: true,
                suggestedRetryDelaySeconds,
                providerErrorCode,
                context: {
                    provider: providerName,
                    errorName: error?.name,
                    errorConstructor: error?.constructor?.name
                }
            };
        }
        
        return {
            error,
            httpStatusCode,
            errorType,
            severity,
            canFailover,
            suggestedRetryDelaySeconds,
            providerErrorCode,
            context: {
                provider: providerName,
                errorName: error?.name,
                errorConstructor: error?.constructor?.name
            }
        };
    }

    /** @deprecated Use {@link AnalyzeError}. */
    static analyzeError(error: any, providerName?: string): AIErrorInfo {
        return this.AnalyzeError(error, providerName);
    }
    
    /**
     * The classification a failed result already carries on `errorInfo`, if it has a complete one.
     */
    private static carriedErrorInfo(error: { errorInfo?: Partial<AIErrorInfo> } | null | undefined): AIErrorInfo | undefined {
        const info = error?.errorInfo;
        return info && typeof info.errorType === 'string' && typeof info.severity === 'string' && typeof info.canFailover === 'boolean'
            ? info as AIErrorInfo
            : undefined;
    }

    /**
     * Extracts HTTP status code from various error object structures.
     * Different provider SDKs store status codes in different locations.
     * 
     * @private
     * @static
     * @param {any} error - The error object to extract status code from
     * @returns {number | undefined} The HTTP status code if found, undefined otherwise
     */
    private static extractHttpStatusCode(error: any): number | undefined {
        // Common patterns across different provider SDKs
        const candidates = [error?.status, error?.statusCode, error?.response?.status, error?.response?.statusCode, error?.code];
        // `code` is also where Node puts a system error code ('ECONNRESET') and a DOMException its
        // legacy number (20 for an abort), so only a number in the HTTP range counts as a status.
        return candidates.find((c): c is number => typeof c === 'number' && c >= 100 && c <= 599);
    }

    /**
     * Error codes Node and its built-in fetch (undici) put on a failure to reach the server or to
     * read its response. They describe the connection, never the request, so another attempt or
     * another vendor can succeed.
     */
    private static readonly TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set([
        'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT',
        'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'EHOSTDOWN',
        'UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
    ]);

    /** How far down an error's `cause` chain to look; SDKs wrap at most two or three levels deep. */
    private static readonly MAX_CAUSE_DEPTH = 5;

    /**
     * Whether the error is a connection failure that its message does not name. Node's fetch
     * reports one as `TypeError: fetch failed` (or `terminated` when the socket closes mid-response)
     * and keeps the real reason — `ECONNRESET`, `ENOTFOUND` — on `cause`. SDKs built on fetch,
     * such as `@google/genai`, rethrow that error unchanged, so the message alone reads as unknown.
     *
     * A plain `AbortError` is deliberately not a transport failure: it is also what a caller's
     * cancellation looks like, and a cancellation must not fail over.
     */
    private static isTransportFailure(error: Error | null | undefined): boolean {
        return this.causeChain(error).some((link) =>
            (typeof link.code === 'string' && this.TRANSPORT_ERROR_CODES.has(link.code)) ||
            (link.name === 'TypeError' && (link.message === 'fetch failed' || link.message === 'terminated'))
        );
    }

    /** The error followed by each `cause` beneath it, stopping at a non-error, a cycle or the depth limit. */
    private static causeChain(error: Error | null | undefined): Array<Error & { code?: string | number }> {
        const chain: Array<Error & { code?: string | number }> = [];
        let current: Error['cause'] = error;
        while (current instanceof Error && chain.length < this.MAX_CAUSE_DEPTH && !chain.includes(current)) {
            chain.push(current);
            current = current.cause;
        }
        return chain;
    }
    
    /**
     * Determines the standardized error type based on status code and error properties.
     * Uses a combination of HTTP status codes, error messages, and error class names.
     * 
     * @private
     * @static
     * @param {any} error - The error object to analyze
     * @param {number} [statusCode] - The HTTP status code if available
     * @returns {AIErrorType} The categorized error type
     */
    private static determineErrorType(error: any, statusCode?: number): AIErrorType {
        // An aborted request is a cancellation, whatever its message says. A timeout abort is named
        // TimeoutError, not AbortError, and is classified as a network error below.
        if (IsAbortError(error) || error?.code === REQUEST_CANCELLED_CODE) {
            return 'Cancelled';
        }

        // IMPORTANT: Check error message patterns FIRST before status codes
        // This allows us to correctly classify vendor-specific errors that may use
        // non-standard status codes (e.g., xAI using 403 for billing/quota issues)
        const errorString = (error?.message || error?.name || '').toLowerCase();

        // Check for context length exceeded errors first (highest priority)
        if (errorString.includes('context_length_exceeded') ||
            errorString.includes('context length exceeded') ||
            errorString.includes('reduce the length of the messages') ||
            errorString.includes('maximum context length')) {
            return 'ContextLengthExceeded';
        }

        // Check for rate limit errors
        if (errorString.includes('rate limit') ||
            errorString.includes('too many requests')) {
            return 'RateLimit';
        }

        // Check for billing/credit/quota errors (separate from rate limits)
        if (errorString.includes('credit') ||       // xAI "no credits" errors
            errorString.includes('billing') ||      // Generic billing issues
            errorString.includes('payment') ||      // Payment required errors
            errorString.includes('insufficient funds') ||
            errorString.includes('quota exceeded') ||
            errorString.includes('usage limits') || // Anthropic spend cap — sent as a 400 invalid_request_error, which the status fallback would misread as a malformed request
            errorString.includes('balance') ||      // Account balance issues
            errorString.includes('no funds')) {
            return 'NoCredit';
        }

        // Check for missing credentials/API keys (no valid credentials configured)
        if (errorString.includes('no suitable model found') ||
            errorString.includes('no credentials found') ||
            errorString.includes('no api keys found')) {
            return 'NoCredentials';
        }

        // Check for clear authentication/authorization errors (must be specific)
        if (errorString.includes('unauthorized') ||
            errorString.includes('authentication failed') ||
            errorString.includes('invalid api key') ||
            errorString.includes('invalid key') ||
            errorString.includes('api key is invalid') ||
            // Google: HTTP 400 "API key not valid. Please pass a valid API key." with reason
            // API_KEY_INVALID. None of the phrases above match it, so it fell through to the
            // permissive VendorValidationError and failed over to another vendor instead of failing.
            errorString.includes('api key not valid') ||
            errorString.includes('api_key_invalid') ||
            // Google's expired key: HTTP 400 "API key expired. Please renew the API key." with reason
            // API_KEY_EXPIRED. It read as InvalidRequest, which stops failover with the wrong reason.
            errorString.includes('api key expired') ||
            errorString.includes('api_key_expired')) {
            return 'Authentication';
        }

        // Check for service availability issues
        if (errorString.includes('service unavailable') ||
            errorString.includes('service is down') ||
            errorString.includes('maintenance') ||
            errorString.includes('temporarily unavailable')) {
            return 'ServiceUnavailable';
        }

        // Check for network errors
        if (errorString.includes('network') ||
            errorString.includes('timeout') ||
            errorString.includes('econnrefused') ||
            errorString.includes('dns') ||
            errorString.includes('connection reset') ||
            this.isTransportFailure(error)) {
            return 'NetworkError';
        }

        // Check for model-specific errors
        if (errorString.includes('model') &&
            (errorString.includes('not found') ||
             errorString.includes('does not exist') ||
             errorString.includes('overloaded') ||
             errorString.includes('not available'))) {
            return 'ModelError';
        }

        // Check for vendor-specific validation errors
        // These are field/schema validation errors that may be vendor-specific
        // Examples: "PartListUnion is required", "field X is missing", "property Y must be..."
        if (errorString.includes('required') ||
            errorString.includes('validation') ||
            errorString.includes('schema') ||
            // "X is required" is already covered by includes('required') above.
            // Linear scans rather than /missing.*(?:field|property)/ and its reverse, which are polynomial
            // on provider-controlled text (CodeQL js/polynomial-redos).
            ContainsInOrderOnOneLine(errorString, ['missing'], ['field', 'property']) || // "missing field/property X"
            ContainsInOrderOnOneLine(errorString, ['field', 'property'], ['missing']) || // "field/property X missing"
            /must\s+(?:be|have|contain)/.test(errorString)) {  // Matches "X must be/have/contain Y"
            return 'VendorValidationError';
        }

        // Check for missing provider registration or callable/constructor TypeErrors (config/registration bug).
        // Retrying or failing over across 300+ candidates will never fix a missing driver registration
        // or a synchronous TypeError such as "this.nonStreamingChatCompletion is not a function".
        if (errorString.includes('missing llm provider registration') ||
            (!this.isTransportFailure(error) &&
             (errorString.includes('is not a function') ||
              errorString.includes('is not a constructor')))) {
            return 'InvalidRequest';
        }

        // Check for structural invalid request patterns (truly malformed requests)
        if (errorString.includes('malformed json') ||
            errorString.includes('invalid json') ||
            errorString.includes('json parse') ||
            errorString.includes('syntax error') ||
            errorString.includes('malformed request')) {
            return 'InvalidRequest';
        }

        // Generic "bad request" or "invalid request" - if no specific patterns matched above,
        // default to VendorValidationError to allow failover (permissive approach)
        if (errorString.includes('invalid request') ||
            errorString.includes('bad request')) {
            return 'VendorValidationError';
        }

        // Check for specific error types from provider SDKs
        const errorTypeName = error?.constructor?.name || error?.name || '';

        if (errorTypeName.includes('RateLimit')) return 'RateLimit';
        if (errorTypeName.includes('Authentication')) return 'Authentication';
        if (errorTypeName.includes('APIError') && statusCode === 500) return 'InternalServerError';

        // NOW check status codes as fallback (lower priority than message content)
        if (statusCode) {
            switch (statusCode) {
                case 429:
                    return 'RateLimit';
                case 401:
                    // 401 is almost always authentication
                    return 'Authentication';
                case 403:
                    // 403 can be auth OR quota/billing - if we got here, message didn't clarify,
                    // so treat as retriable ServiceUnavailable to allow failover
                    return 'ServiceUnavailable';
                case 503:
                    return 'ServiceUnavailable';
                case 500:
                case 502:
                case 504:
                    return 'InternalServerError';
                case 400:
                case 422:
                    // Only treat as InvalidRequest if we have a status code but message didn't match
                    // anything more specific above
                    return 'InvalidRequest';
            }
        }

        return 'Unknown';
    }
    
    /**
     * Determines the error severity based on the error type.
     * This helps decide whether to retry immediately, wait, or fail permanently.
     * 
     * @private
     * @static
     * @param {AIErrorType} errorType - The categorized error type
     * @returns {ErrorSeverity} The severity level of the error
     */
    private static determineSeverity(errorType: AIErrorType): ErrorSeverity {
        switch (errorType) {
            case 'RateLimit':
            case 'NoCredit':              // Billing/credit errors are retriable with another provider
            case 'ServiceUnavailable':
            case 'NetworkError':
            case 'VendorValidationError': // Vendor-specific validation is retriable with another vendor
                return 'Retriable';

            case 'InternalServerError':
            case 'ModelError':
                return 'Transient';

            case 'Authentication':
            case 'NoCredentials':         // No credentials configured - cannot resolve by retrying
            case 'InvalidRequest':        // Structural errors (malformed JSON, etc.)
                return 'Fatal';

            case 'ContextLengthExceeded':
                return 'Fatal';

            case 'Cancelled':             // The caller's decision - retrying would defeat it
                return 'Fatal';

            default:
                return 'Transient';
        }
    }
    
    /**
     * Determines whether an error can potentially be resolved by switching providers.
     *
     * Strategy: We're permissive with failover - most errors should allow trying another
     * provider/model since vendors may use different status codes and error messages.
     * Only block failover for clear client-side structural errors that won't be fixed by switching.
     *
     * @private
     * @static
     * @param {AIErrorType} errorType - The categorized error type
     * @returns {boolean} True if failover might help, false otherwise
     */
    private static canFailoverForError(errorType: AIErrorType): boolean {
        switch (errorType) {
            // Provider-specific errors - ALWAYS allow failover
            case 'RateLimit':              // Different provider may have capacity
            case 'NoCredit':               // Different provider may have credits/quota
            case 'ServiceUnavailable':     // Different provider may be available
            case 'InternalServerError':    // Different provider may be stable
            case 'NetworkError':           // Different provider/region may be reachable
            case 'ModelError':             // Different provider may have working model
            case 'ContextLengthExceeded':  // Different model may have larger context
            case 'Authentication':         // Different vendor may have valid API key
            case 'VendorValidationError':  // Vendor-specific validation, different vendor may accept
                return true;

            // Clear client-side structural/configuration errors - DO NOT failover (won't help)
            case 'InvalidRequest':         // Malformed JSON/syntax won't work anywhere
            case 'NoCredentials':          // No credentials configured for ANY provider - failover won't help
            case 'Cancelled':              // The caller cancelled - another provider must not be tried
                return false;

            // Unknown errors - DEFAULT to allowing failover (permissive approach)
            default:
                return true;
        }
    }
    
    /**
     * Extracts suggested retry delay from error response.
     * Looks for Retry-After headers and provider-specific retry delay fields.
     * 
     * @private
     * @static
     * @param {any} error - The error object to extract retry delay from
     * @returns {number | undefined} Suggested retry delay in seconds, or undefined
     */
    private static extractRetryDelay(error: any): number | undefined {
        // Check for Retry-After header (can be in seconds or HTTP date)
        const retryAfter = error?.response?.headers?.['retry-after'] || 
                          error?.headers?.['retry-after'];
        
        if (retryAfter) {
            const seconds = parseInt(retryAfter);
            if (!isNaN(seconds)) {
                return seconds;
            }
            // Could be an HTTP date - for now, just return a default
            return 60; // Default to 1 minute
        }
        
        // Some providers include retry delay in error object
        if (error?.retryDelay) {
            return error.retryDelay;
        }
        
        // Default retry delays based on error type
        const statusCode = this.extractHttpStatusCode(error);
        if (statusCode === 429) {
            return 30; // Default 30 seconds for rate limits
        }
        
        return undefined;
    }
    
    /**
     * Extracts the provider-specific error code from the error object.
     * Different providers store error codes in different locations.
     * 
     * @private
     * @static
     * @param {any} error - The error object to extract provider code from
     * @returns {string | undefined} The provider error code if found, undefined otherwise
     */
    private static extractProviderErrorCode(error: any): string | undefined {
        // Try to extract from various common locations
        const code = error?.code || 
               error?.errorCode || 
               error?.error?.code ||
               error?.response?.data?.error?.code ||
               undefined;
               
        if (code) {
            return code;
        }
        
        // Try to parse from error message if it contains JSON
        const errorMessage = error?.message || error?.errorMessage || '';
        if (errorMessage.includes('{') && errorMessage.includes('}')) {
            try {
                // Extract JSON from error message: a linear scan rather than /\{.*\}/, which is polynomial
                // on provider-controlled text (CodeQL js/polynomial-redos).
                const jsonSpan = FirstBraceSpanOnOneLine(errorMessage);
                if (jsonSpan) {
                    const parsed = JSON.parse(jsonSpan);
                    return parsed?.error?.code || parsed?.code || undefined;
                }
            } catch (parseError) {
                // If JSON parsing fails, continue with undefined
            }
        }
        
        return undefined;
    }
}