import type { AIErrorInfo } from '@memberjunction/ai';

/**
 * Categorized failure reasons for local CLI harness execution.
 */
export type CliHarnessFailureReason =
    | 'not_installed'
    | 'not_authenticated'
    | 'quota_exhausted'
    | 'timeout'
    | 'spawn_failed'
    | 'protocol_error'
    | 'process_error';

/**
 * Base error thrown by CLI harness LLM drivers, carrying structured {@link AIErrorInfo}
 * so `ErrorAnalyzer.AnalyzeError` and `BaseModelRunner` preserve vendor-level failover metadata.
 */
export class CliHarnessError extends Error {
    public readonly VendorKey: string;
    public readonly Reason: CliHarnessFailureReason;
    // case-violation-ok-legacy-back-compat: matches ErrorAnalyzer.carriedErrorInfo contract
    public readonly errorInfo: AIErrorInfo;

    constructor(
        vendorKey: string,
        reason: CliHarnessFailureReason,
        message: string,
        errorInfo: AIErrorInfo
    ) {
        super(message);
        this.name = 'CliHarnessError';
        this.VendorKey = vendorKey;
        this.Reason = reason;
        this.errorInfo = errorInfo;
    }
}

/**
 * Raised when a local CLI harness binary is missing, unauthenticated, or cannot be launched.
 * Instructs failover to skip this CLI vendor immediately without consuming retry slots.
 */
export class CliHarnessUnavailableError extends CliHarnessError {
    constructor(vendorKey: string, reason: CliHarnessFailureReason, message: string) {
        const providerErrorCode =
            reason === 'not_installed'
                ? 'cli_not_installed'
                : reason === 'not_authenticated'
                    ? 'cli_not_authenticated'
                    : 'cli_unavailable';
        const errorInfo: AIErrorInfo = {
            errorType: 'ServiceUnavailable',
            severity: 'Retriable',
            canFailover: true,
            providerErrorCode,
            context: {
                provider: vendorKey,
                reason,
                skipVendorInFailover: true,
                immediateFailover: true,
            },
        };
        super(vendorKey, reason, message, errorInfo);
        this.name = 'CliHarnessUnavailableError';
    }
}

/**
 * Raised when a local CLI subscription hits a rate limit or usage quota ceiling.
 * Instructs failover to skip this vendor immediately (`suggestedRetryDelaySeconds: 0`)
 * rather than sleeping and retrying on the same exhausted subscription.
 */
export class CliHarnessQuotaError extends CliHarnessError {
    constructor(vendorKey: string, message: string) {
        const errorInfo: AIErrorInfo = {
            httpStatusCode: 429,
            errorType: 'RateLimit',
            severity: 'Retriable',
            suggestedRetryDelaySeconds: 0,
            canFailover: true,
            providerErrorCode: 'cli_quota_exhausted',
            context: {
                provider: vendorKey,
                reason: 'quota_exhausted',
                skipVendorInFailover: true,
                immediateFailover: true,
            },
        };
        super(vendorKey, 'quota_exhausted', message, errorInfo);
        this.name = 'CliHarnessQuotaError';
    }
}

const NOT_INSTALLED_SHELL_PATTERNS: readonly string[] = [
    'command not found',
    'not recognized as an internal or external command',
];

const NOT_INSTALLED_ENOENT_PATTERNS: readonly string[] = [
    'enoent',
    'no such file or directory',
];

const AUTH_FAILURE_PATTERNS: readonly string[] = [
    'not logged in',
    'login required',
    'please log in',
    'please login',
    'please sign in',
    'unauthenticated',
    'unauthorized',
    'authentication failed',
    'authentication required',
    'invalid token',
    'expired token',
    'oauth token',
    're-authenticate',
    'status 401',
    'http 401',
    ' 401 ',
    'status 403',
    'http 403',
    ' 403 ',
];

const QUOTA_FAILURE_PATTERNS: readonly string[] = [
    'status 429',
    'http 429',
    ' 429 ',
    'error 429',
    'code 429',
    'code":429',
    'status":429',
    'status": 429',
    'code": 429',
    'rate limit',
    'rate_limit',
    'ratelimit',
    'too many requests',
    'quota exceeded',
    'quota_exceeded',
    'usage limit',
    'usage_limit',
    'limit reached',
    'capacity exhausted',
    'resource_exhausted',
    'exhausted',
    'credit limit',
];

const TIMEOUT_PATTERNS: readonly string[] = [
    'timed out',
    'timeout',
    'etimedout',
];

const POSIX_COMMAND_NOT_FOUND_EXIT_CODE = 127; // POSIX shell exit status indicating executable was not found
const MAX_FAILURE_SNIPPET_CHARS = 500; // Bounds stderr/stdout diagnostic snippets embedded in error messages

function matchesAnyPattern(haystack: string, patterns: readonly string[]): boolean {
    return patterns.some((pattern) => haystack.includes(pattern));
}

function summarizeDiagnosticText(stderr: string, stdout: string, spawnError?: NodeJS.ErrnoException): string {
    const raw = (spawnError?.message || stderr || stdout || '').trim();
    if (!raw) {
        return 'no diagnostic output';
    }
    return raw.length > MAX_FAILURE_SNIPPET_CHARS
        ? `${raw.slice(0, MAX_FAILURE_SNIPPET_CHARS)}...`
        : raw;
}

function buildTimeoutError(vendorKey: string, exitCode: number | null, detail: string): CliHarnessError {
    return new CliHarnessError(
        vendorKey,
        'timeout',
        `${vendorKey} CLI request timed out: ${detail}`,
        {
            errorType: 'NetworkError',
            severity: 'Retriable',
            canFailover: true,
            providerErrorCode: 'cli_timeout',
            context: {
                provider: vendorKey,
                reason: 'timeout',
                exitCode,
                immediateFailover: true,
            },
        }
    );
}

/**
 * Classifies a failed CLI harness execution into a strongly typed {@link CliHarnessError}
 * carrying the appropriate failover hints for `BaseModelRunner`.
 */
export function ClassifyCliFailure(
    vendorKey: string,
    exitCode: number | null,
    stderr: string,
    stdout: string,
    spawnError?: NodeJS.ErrnoException,
    timedOut?: boolean
): CliHarnessError {
    const detail = summarizeDiagnosticText(stderr, stdout, spawnError);
    if (timedOut === true) {
        return buildTimeoutError(vendorKey, exitCode, detail);
    }

    const combinedLower = `${spawnError?.code ?? ''} ${spawnError?.message ?? ''} ${stderr} ${stdout}`.toLowerCase();

    if (
        spawnError?.code === 'ENOENT' ||
        matchesAnyPattern(combinedLower, NOT_INSTALLED_SHELL_PATTERNS) ||
        (exitCode === POSIX_COMMAND_NOT_FOUND_EXIT_CODE && matchesAnyPattern(combinedLower, NOT_INSTALLED_ENOENT_PATTERNS))
    ) {
        return new CliHarnessUnavailableError(
            vendorKey,
            'not_installed',
            `${vendorKey} CLI binary is not installed or not found on PATH: ${detail}`
        );
    }

    if (spawnError) {
        return new CliHarnessUnavailableError(
            vendorKey,
            'spawn_failed',
            `${vendorKey} CLI failed to start (${spawnError.code ?? 'spawn_error'}): ${detail}`
        );
    }

    if (matchesAnyPattern(combinedLower, AUTH_FAILURE_PATTERNS)) {
        return new CliHarnessUnavailableError(
            vendorKey,
            'not_authenticated',
            `${vendorKey} CLI is not authenticated: ${detail}`
        );
    }

    if (matchesAnyPattern(combinedLower, QUOTA_FAILURE_PATTERNS)) {
        return new CliHarnessQuotaError(
            vendorKey,
            `${vendorKey} CLI quota or rate limit exceeded: ${detail}`
        );
    }

    if (matchesAnyPattern(combinedLower, TIMEOUT_PATTERNS)) {
        return buildTimeoutError(vendorKey, exitCode, detail);
    }

    return new CliHarnessError(
        vendorKey,
        'process_error',
        `${vendorKey} CLI exited with code ${exitCode ?? 'null'}: ${detail}`,
        {
            errorType: 'ServiceUnavailable',
            severity: 'Retriable',
            canFailover: true,
            providerErrorCode: 'cli_process_error',
            context: {
                provider: vendorKey,
                reason: 'process_error',
                exitCode,
                immediateFailover: true,
            },
        }
    );
}
