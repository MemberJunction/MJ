import { describe, it, expect } from 'vitest';
import { ErrorAnalyzer } from '../generic/errorAnalyzer';

describe('ErrorAnalyzer', () => {
    describe('analyzeError', () => {
        it('should detect rate limit errors from message', () => {
            const error = { message: 'Rate limit exceeded', status: 429 };
            const info = ErrorAnalyzer.analyzeError(error, 'OpenAI');

            expect(info.errorType).toBe('RateLimit');
            expect(info.severity).toBe('Retriable');
            expect(info.canFailover).toBe(true);
        });

        it('should detect rate limit from "too many requests" message', () => {
            const error = { message: 'Too many requests, please try again' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('RateLimit');
        });

        it('should detect authentication errors', () => {
            const error = { message: 'Invalid API key provided', status: 401 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('Authentication');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(true);
        });

        it("should detect Google's invalid-key 400 as authentication, which stops failover", () => {
            // The shape @google/genai surfaces: the vendor's JSON error body as the message, HTTP 400.
            const error = {
                status: 400,
                message: JSON.stringify({
                    error: {
                        code: 400,
                        message: 'API key not valid. Please pass a valid API key.',
                        status: 'INVALID_ARGUMENT',
                        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }]
                    }
                })
            };
            const info = ErrorAnalyzer.analyzeError(error, 'Google');

            expect(info.errorType).toBe('Authentication');
            expect(info.severity).toBe('Fatal');
        });

        it("should detect Google's expired-key 400 as authentication, which stops failover", () => {
            // Same shape as the invalid key, but reason API_KEY_EXPIRED. It read as InvalidRequest before.
            const error = {
                status: 400,
                message: JSON.stringify({
                    error: {
                        code: 400,
                        message: 'API key expired. Please renew the API key.',
                        status: 'INVALID_ARGUMENT',
                        details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_EXPIRED' }]
                    }
                })
            };
            const info = ErrorAnalyzer.analyzeError(error, 'Google');

            expect(info.errorType).toBe('Authentication');
            expect(info.severity).toBe('Fatal');
        });

        it("does not read Google's FAILED_PRECONDITION 400 (unsupported user location) as authentication", () => {
            const error = {
                status: 400,
                message: JSON.stringify({
                    error: {
                        code: 400,
                        message: 'User location is not supported for the API use.',
                        status: 'FAILED_PRECONDITION'
                    }
                })
            };
            const info = ErrorAnalyzer.analyzeError(error, 'Google');

            expect(info.errorType).not.toBe('Authentication');
        });

        it('keeps the classification a failed result already carries — a rejected streaming ChatResult', () => {
            // BaseLLM rejects a failed stream with its ChatResult; analyzed afresh that is 'Unknown'/'Transient'.
            const driverInfo = { error: { name: 'ApiError', status: 400 }, errorType: 'Authentication', severity: 'Fatal', canFailover: true };
            const rejected = { success: false, errorMessage: 'API key not valid. Please pass a valid API key.', errorInfo: driverInfo };

            const info = ErrorAnalyzer.analyzeError(rejected, 'AIPromptRunner');

            expect(info.errorType).toBe('Authentication');
            expect(info.severity).toBe('Fatal');
        });

        it('should detect context length exceeded', () => {
            const error = { message: 'context_length_exceeded: maximum context length is 128k' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('ContextLengthExceeded');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(true);
        });

        it('should detect NoCredit errors from billing message', () => {
            const error = { message: 'Insufficient credit balance', status: 402 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NoCredit');
            expect(info.severity).toBe('Retriable');
            expect(info.canFailover).toBe(true);
        });

        // Anthropic reports an account spend cap as a 400 invalid_request_error. Read by status
        // alone it looked like a malformed request (no failover), so every prompt whose top
        // candidate was a capped vendor failed outright instead of moving to the next vendor.
        // Found by IT56/IT57 in the 6.2.0-edge.0 release gate.
        it('treats a vendor spend cap reported as HTTP 400 as NoCredit, so failover runs', () => {
            const error = {
                status: 400,
                message: '400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2026-10-01 at 00:00 UTC."}}',
            };
            const info = ErrorAnalyzer.analyzeError(error, 'Anthropic');

            expect(info.errorType).toBe('NoCredit');
            expect(info.canFailover).toBe(true);
        });

        it('still treats a genuinely malformed 400 as InvalidRequest (no failover)', () => {
            const error = { status: 400, message: 'Malformed JSON in request body' };
            const info = ErrorAnalyzer.analyzeError(error, 'Anthropic');

            expect(info.errorType).toBe('InvalidRequest');
            expect(info.canFailover).toBe(false);
        });

        it('should detect service unavailable', () => {
            const error = { message: 'Service unavailable, try again later', status: 503 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('ServiceUnavailable');
            expect(info.severity).toBe('Retriable');
        });

        it('should detect network errors', () => {
            const error = { message: 'Network timeout, request failed' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NetworkError');
        });

        it('should detect model errors', () => {
            const error = { message: 'Model gpt-5 not found' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('ModelError');
            expect(info.severity).toBe('Transient');
        });

        it('should detect vendor validation errors', () => {
            const error = { message: 'PartListUnion is required for this operation' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('VendorValidationError');
            expect(info.canFailover).toBe(true);
        });

        it('should detect invalid request (structural)', () => {
            const error = { message: 'Malformed JSON in request body' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('InvalidRequest');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(false);
        });

        it('should detect error type from constructor name', () => {
            // A subclass rather than renaming error.constructor, which is the global Error and would
            // turn every later plain Error in this file into a rate limit.
            class RateLimitError extends Error {}
            const error = new RateLimitError('some error');
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('RateLimit');
        });

        it('should fall back to status code analysis', () => {
            const error = { message: '', status: 500 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('InternalServerError');
        });

        it('should detect 403 as ServiceUnavailable when message is ambiguous', () => {
            const error = { message: '', status: 403 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('ServiceUnavailable');
        });

        it('should return Unknown for unrecognized errors', () => {
            const error = { message: '' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('Unknown');
        });

        it('should extract retry delay from Retry-After header', () => {
            const error = {
                message: 'Rate limit exceeded',
                response: { headers: { 'retry-after': '30' } }
            };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.suggestedRetryDelaySeconds).toBe(30);
        });

        it('should provide default retry delay for 429 status', () => {
            const error = { message: '', status: 429 };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.suggestedRetryDelaySeconds).toBe(30);
        });

        it('should extract provider error code', () => {
            const error = {
                message: 'something failed',
                code: 'rate_limit_exceeded'
            };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.providerErrorCode).toBe('rate_limit_exceeded');
        });

        it('should handle context_length_exceeded provider error code', () => {
            const error = {
                message: 'Some error',
                code: 'context_length_exceeded'
            };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('ContextLengthExceeded');
            expect(info.severity).toBe('Fatal');
        });

        it('should include provider name in context', () => {
            const error = { message: 'Test error' };
            const info = ErrorAnalyzer.analyzeError(error, 'Anthropic');

            expect(info.context?.provider).toBe('Anthropic');
        });

        it('should extract provider code from nested JSON in error message', () => {
            const error = {
                message: 'Error occurred: {"error":{"code":"invalid_model"}}'
            };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.providerErrorCode).toBe('invalid_model');
        });
    });

    describe('connection failures from Node fetch', () => {
        /** Builds the error Node's fetch throws: a TypeError whose real reason sits on `cause`. */
        function fetchFailure(message: string, causeCode: string, causeName = 'Error'): TypeError {
            const cause = Object.assign(new Error(`${causeCode} reason`), { code: causeCode, name: causeName });
            return new TypeError(message, { cause });
        }

        it.each([
            ['connection refused', fetchFailure('fetch failed', 'ECONNREFUSED')],
            ['connection reset', fetchFailure('fetch failed', 'ECONNRESET')],
            ['DNS lookup failed', fetchFailure('fetch failed', 'ENOTFOUND')],
            ['DNS temporarily unavailable', fetchFailure('fetch failed', 'EAI_AGAIN')],
            ['socket closed mid-response', fetchFailure('terminated', 'UND_ERR_SOCKET', 'SocketError')],
            ['connect timeout', fetchFailure('fetch failed', 'UND_ERR_CONNECT_TIMEOUT', 'ConnectTimeoutError')],
        ])('classifies %s as a retriable NetworkError that fails over', (_label, error) => {
            const info = ErrorAnalyzer.AnalyzeError(error, 'Gemini');

            expect(info.errorType).toBe('NetworkError');
            expect(info.severity).toBe('Retriable');
            expect(info.canFailover).toBe(true);
        });

        it('reads the code through an SDK wrapper two levels down', () => {
            const wrapped = new Error('exception TypeError: fetch failed sending request', { cause: fetchFailure('fetch failed', 'ECONNRESET') });

            expect(ErrorAnalyzer.AnalyzeError(wrapped).errorType).toBe('NetworkError');
        });

        it('classifies a bare "fetch failed" with no cause as NetworkError', () => {
            expect(ErrorAnalyzer.AnalyzeError(new TypeError('fetch failed')).errorType).toBe('NetworkError');
        });

        it('classifies an AbortSignal.timeout() TimeoutError as NetworkError, by its message', () => {
            const error = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError', code: 23 });

            expect(ErrorAnalyzer.AnalyzeError(error).errorType).toBe('NetworkError');
        });

        it('classifies a plain AbortError as Cancelled — Fatal and never failed over — not as a network failure', () => {
            const error = Object.assign(new Error('This operation was aborted'), { name: 'AbortError', code: 20 });

            expect(ErrorAnalyzer.AnalyzeError(error)).toMatchObject({ errorType: 'Cancelled', severity: 'Fatal', canFailover: false });
        });

        it('classifies an SDK abort class (APIUserAbortError, RequestAbortedError) as Cancelled by its class name', () => {
            class APIUserAbortError extends Error {}
            class RequestAbortedError extends Error {}

            expect(ErrorAnalyzer.AnalyzeError(new APIUserAbortError('Request was aborted.')).errorType).toBe('Cancelled');
            expect(ErrorAnalyzer.AnalyzeError(new RequestAbortedError('Request aborted by client')).errorType).toBe('Cancelled');
        });

        it('does not treat an unrelated TypeError as a network failure', () => {
            expect(ErrorAnalyzer.AnalyzeError(new TypeError("Cannot read properties of undefined (reading 'text')")).errorType).toBe('Unknown');
        });

        it('stops at a cause cycle', () => {
            const a = new Error('first');
            const b = new Error('second', { cause: a });
            (a as Error & { cause?: Error }).cause = b;

            expect(ErrorAnalyzer.AnalyzeError(a).errorType).toBe('Unknown');
        });

        it('reports no HTTP status for a system error code or a DOMException code', () => {
            expect(ErrorAnalyzer.AnalyzeError(fetchFailure('fetch failed', 'ECONNRESET').cause).httpStatusCode).toBeUndefined();
            expect(ErrorAnalyzer.AnalyzeError(Object.assign(new Error('aborted'), { name: 'AbortError', code: 20 })).httpStatusCode).toBeUndefined();
        });

        it('still reads a numeric HTTP status from code', () => {
            expect(ErrorAnalyzer.AnalyzeError({ message: '', code: 503 }).httpStatusCode).toBe(503);
        });
    });

    describe('NoCredentials error type', () => {
        it('should detect "No suitable model found" as NoCredentials', () => {
            const error = { message: 'No suitable model found for prompt System Prompt' };
            const info = ErrorAnalyzer.analyzeError(error, 'AIPromptRunner');

            expect(info.errorType).toBe('NoCredentials');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(false);
        });

        it('should detect "No credentials found" as NoCredentials', () => {
            const error = { message: 'No credentials found for any model-vendor combination' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NoCredentials');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(false);
        });

        it('should detect "No API keys found" as NoCredentials', () => {
            const error = { message: 'No API keys found for any model-vendor combination' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NoCredentials');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(false);
        });

        it('should detect NoCredentials with mixed-case message', () => {
            const error = { message: 'NO SUITABLE MODEL FOUND for prompt My Prompt' };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NoCredentials');
        });

        it('should detect NoCredentials with detailed credential message', () => {
            const error = {
                message: 'No suitable model found for prompt Sage - System Prompt. ' +
                    'No valid API credentials/keys are configured for any of the candidate ' +
                    'model-vendor combinations. Tried: GPT-4/OpenAI, Claude/Anthropic.'
            };
            const info = ErrorAnalyzer.analyzeError(error);

            expect(info.errorType).toBe('NoCredentials');
            expect(info.severity).toBe('Fatal');
            expect(info.canFailover).toBe(false);
        });

        it('should distinguish NoCredentials from Authentication errors', () => {
            // "No suitable model found" = NoCredentials (no keys configured at all)
            const noCredsError = { message: 'No suitable model found for prompt X' };
            const noCredsInfo = ErrorAnalyzer.analyzeError(noCredsError);
            expect(noCredsInfo.errorType).toBe('NoCredentials');

            // "Invalid API key" = Authentication (key exists but is wrong)
            const authError = { message: 'Invalid API key provided' };
            const authInfo = ErrorAnalyzer.analyzeError(authError);
            expect(authInfo.errorType).toBe('Authentication');
        });

        it('should not allow failover for NoCredentials (no provider has keys)', () => {
            const error = { message: 'No suitable model found for prompt Test' };
            const info = ErrorAnalyzer.analyzeError(error);

            // NoCredentials means NO provider has credentials, so failover is pointless
            expect(info.canFailover).toBe(false);

            // Contrast with Authentication where a different provider may have valid keys
            const authError = { message: 'Invalid API key' };
            const authInfo = ErrorAnalyzer.analyzeError(authError);
            expect(authInfo.canFailover).toBe(true);
        });

        it('classifies Node undici UND_ERR_HEADERS_TIMEOUT and UND_ERR_BODY_TIMEOUT fetch failures as retriable NetworkError', () => {
            const headersCause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
            const headersErr = new TypeError('fetch failed', { cause: headersCause });
            const headersInfo = ErrorAnalyzer.AnalyzeError(headersErr, 'Google');
            expect(headersInfo.errorType).toBe('NetworkError');
            expect(headersInfo.severity).toBe('Retriable');
            expect(headersInfo.canFailover).toBe(true);

            const bodyCause = Object.assign(new Error('Body Timeout Error'), { code: 'UND_ERR_BODY_TIMEOUT' });
            const bodyErr = new TypeError('fetch failed', { cause: bodyCause });
            const bodyInfo = ErrorAnalyzer.AnalyzeError(bodyErr, 'Anthropic');
            expect(bodyInfo.errorType).toBe('NetworkError');
            expect(bodyInfo.severity).toBe('Retriable');
            expect(bodyInfo.canFailover).toBe(true);
        });

        it('preserves carried errorInfo directly on Error subclasses such as CLI harness errors', () => {
            class CliHarnessUnavailableError extends Error {
                public readonly errorInfo = {
                    errorType: 'ServiceUnavailable' as const,
                    severity: 'Retriable' as const,
                    canFailover: true,
                    providerErrorCode: 'cli_not_installed',
                    context: {
                        provider: 'Antigravity CLI',
                        skipVendorInFailover: true,
                        immediateFailover: true,
                    },
                };

                constructor(message: string) {
                    super(message);
                    this.name = 'CliHarnessUnavailableError';
                }
            }

            class CliHarnessQuotaError extends Error {
                public readonly errorInfo = {
                    httpStatusCode: 429,
                    errorType: 'RateLimit' as const,
                    severity: 'Retriable' as const,
                    canFailover: true,
                    providerErrorCode: 'cli_quota_exhausted',
                    context: {
                        provider: 'Claude Code CLI',
                        skipVendorInFailover: true,
                        immediateFailover: true,
                    },
                };

                constructor(message: string) {
                    super(message);
                    this.name = 'CliHarnessQuotaError';
                }
            }

            const unavailable = new CliHarnessUnavailableError('CLI binary not found on PATH');
            const analyzedUnavailable = ErrorAnalyzer.AnalyzeError(unavailable, 'Antigravity CLI');
            expect(analyzedUnavailable).toBe(unavailable.errorInfo);
            expect(analyzedUnavailable.providerErrorCode).toBe('cli_not_installed');
            expect(analyzedUnavailable.context?.skipVendorInFailover).toBe(true);
            expect(analyzedUnavailable.context?.immediateFailover).toBe(true);

            const quota = new CliHarnessQuotaError('Subscription quota exhausted');
            const analyzedQuota = ErrorAnalyzer.AnalyzeError(quota, 'Claude Code CLI');
            expect(analyzedQuota).toBe(quota.errorInfo);
            expect(analyzedQuota.httpStatusCode).toBe(429);
            expect(analyzedQuota.providerErrorCode).toBe('cli_quota_exhausted');
        });

        it('preserves carried errorInfo for missing LLM provider registration errors (single-driver failover vs process-wide Fatal)', () => {
            const processWide = Object.assign(
                new Error("Missing LLM provider registration for driver class 'OpenAILLM'. No BaseLLM providers are registered in this process."),
                { errorInfo: { errorType: 'InvalidRequest' as const, severity: 'Fatal' as const, canFailover: false } }
            );
            const analyzedFatal = ErrorAnalyzer.AnalyzeError(processWide, 'OpenAILLM');
            expect(analyzedFatal.errorType).toBe('InvalidRequest');
            expect(analyzedFatal.severity).toBe('Fatal');
            expect(analyzedFatal.canFailover).toBe(false);

            const singleDriver = Object.assign(
                new Error("Missing LLM provider registration for driver class 'GroqLLM'."),
                { errorInfo: { errorType: 'ModelError' as const, severity: 'Retriable' as const, canFailover: true, context: { skipVendorInFailover: true, immediateFailover: true } } }
            );
            const analyzedRetriable = ErrorAnalyzer.AnalyzeError(singleDriver, 'GroqLLM');
            expect(analyzedRetriable.errorType).toBe('ModelError');
            expect(analyzedRetriable.severity).toBe('Retriable');
            expect(analyzedRetriable.canFailover).toBe(true);
            expect(analyzedRetriable.context?.skipVendorInFailover).toBe(true);

            // Generic driver bugs ("is not a function") stay failover-eligible so switching vendors can recover
            const perDriverBug = ErrorAnalyzer.AnalyzeError(new TypeError('response.foo is not a function'), 'SomeVendorLLM');
            expect(perDriverBug.canFailover).toBe(true);
        });
    });
});
