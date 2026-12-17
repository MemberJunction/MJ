import debug, { Debugger } from 'debug';
import { MJGlobal } from '@memberjunction/global';
import type { IFileSystemProvider } from './interfaces';

// Create the default logger with the "MJGlobal" namespace.
const __defaultLogger: Debugger = debug('MJGlobal');

/**
 * Normalized severity level for structured diagnostic log sinks.
 */
export type LogSeverity = 'debug' | 'info' | 'warning' | 'error' | 'critical';

/**
 * Correlation and capture control context propagated across async boundaries
 * (via AsyncLocalStorage on Node.js or flight-recorder state in the browser).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DiagnosticContext {
    sessionId?: string;
    SessionID?: string;
    traceId?: string;
    TraceID?: string;
    spanId?: string;
    SpanID?: string;
    userId?: string;
    UserID?: string;
    userEmail?: string;
    CompanyID?: string;
    BrowserSessionID?: string;
    SessionEndsAtMs?: number;
    Level?: string;
    IsCaptured?: boolean;
    suppressCapture?: boolean;
    SuppressCapture?: boolean;
    captureStackTraces?: boolean;
    scrubLiterals?: boolean;
}

/**
 * Isomorphic provider interface for reading and scoping DiagnosticContext.
 * Registered by `@memberjunction/diagnostics-server` on Node.js.
 */
export interface IDiagnosticContextProvider {
    GetContext?(): DiagnosticContext | undefined;
    GetCurrentContext?(): DiagnosticContext | undefined;
    RunWithContext?<T>(ctx: DiagnosticContext | undefined, fn: () => T): T;
    WithoutDiagnosticCapture?<T>(fn: () => T): T;
    RunDetached?<T>(fn: () => T): T;
}

/**
 * Structured log entry delivered to registered diagnostic log sinks.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LogEntry {
    ts: number;
    timestamp: string;
    severity: LogSeverity;
    category?: string;
    message: string;
    error?: { name: string; message: string; stack?: string };
    metadata?: Record<string, unknown>;
    additionalArgsCount?: number;
    verboseOnly?: boolean;
    sessionId?: string;
    traceId?: string;
}

/**
 * Callback signature for a structured log sink.
 */
export type LogSink = (entry: LogEntry, context?: DiagnosticContext) => void;

const _logSinks = new Set<LogSink>();
let _diagnosticContextProvider: IDiagnosticContextProvider | null = null;
let _suppressCaptureDepth = 0;
let _inMJLogToConsole = false;
let _verboseLoggingOverride: boolean | null = null;

/**
 * Registers a structured log sink that receives all LogStatusEx / LogWarning / LogErrorEx entries,
 * including `verboseOnly: true` entries even when console verbose output is off.
 * Returns an unsubscribe function.
 */
export function RegisterLogSink(sink: LogSink): () => void {
    _logSinks.add(sink);
    return () => {
        _logSinks.delete(sink);
    };
}

/**
 * Sets or clears the ambient diagnostic context provider (e.g., Node AsyncLocalStorage).
 */
export function SetDiagnosticContextProvider(provider: IDiagnosticContextProvider | null): void {
    _diagnosticContextProvider = provider;
}

/**
 * Returns the active DiagnosticContext for the current async execution chain, if any.
 */
export function GetDiagnosticContext(): DiagnosticContext | undefined {
    return _diagnosticContextProvider?.GetContext?.() ?? _diagnosticContextProvider?.GetCurrentContext?.();
}

/**
 * Returns true when diagnostic capture is currently suppressed (to prevent recursion
 * when flushing diagnostic chunks or writing diagnostic records).
 */
export function IsDiagnosticCaptureSuppressed(): boolean {
    if (_suppressCaptureDepth > 0) {
        return true;
    }
    const ctx = GetDiagnosticContext();
    return ctx?.suppressCapture === true || ctx?.SuppressCapture === true;
}

/**
 * Executes `fn` with diagnostic capture suppressed for both synchronous and async work
 * inside the current context. Prevents infinite recursion when diagnostic writers
 * perform database or logging operations.
 *
 * With a context provider registered, suppression lives only in the async-local context, so
 * other requests keep capturing. Without one, a process-wide counter suppresses capture until `fn` settles.
 */
export function WithoutDiagnosticCapture<T>(fn: () => T): T {
    if (_diagnosticContextProvider?.WithoutDiagnosticCapture) {
        return _diagnosticContextProvider.WithoutDiagnosticCapture(fn);
    }
    if (_diagnosticContextProvider?.RunWithContext) {
        const current = GetDiagnosticContext();
        return _diagnosticContextProvider.RunWithContext(
            { ...(current ?? {}), suppressCapture: true, SuppressCapture: true, IsCaptured: false },
            fn
        );
    }
    return runWithSuppressionCounter(fn);
}

/** Runs `fn` with the process-wide suppression counter raised until it returns or its promise settles. */
function runWithSuppressionCounter<T>(fn: () => T): T {
    _suppressCaptureDepth++;
    const release = (): void => {
        _suppressCaptureDepth = Math.max(0, _suppressCaptureDepth - 1);
    };
    try {
        const result = fn();
        if (result != null && typeof (result as unknown as Promise<unknown>).then === 'function') {
            return (result as unknown as Promise<unknown>).finally(release) as unknown as T;
        }
        release();
        return result;
    } catch (err) {
        release();
        throw err;
    }
}

/**
 * Runs `fn` detached from any active request/session DiagnosticContext.
 * Use when spawning fire-and-forget background timers or daemons from inside a request
 * so they do not keep the request's diagnostic session context alive indefinitely.
 */
export function RunDetachedFromDiagnosticContext<T>(fn: () => T): T {
    if (_diagnosticContextProvider?.RunDetached) {
        return _diagnosticContextProvider.RunDetached(fn);
    }
    if (_diagnosticContextProvider?.RunWithContext) {
        return _diagnosticContextProvider.RunWithContext(undefined, fn);
    }
    return fn();
}

export const RunDetachedDiagnosticContext = RunDetachedFromDiagnosticContext;

/**
 * Returns true while `logToConsole()` is actively invoking `console.log` / `console.error`.
 * Used by the server console tap to avoid capturing duplicate entries for logs already
 * routed through `RegisterLogSink`.
 */
export function IsInMJLogToConsole(): boolean {
    return _inMJLogToConsole;
}

function dispatchToLogSinks(entry: Omit<LogEntry, 'timestamp'> & { timestamp?: string }): void {
    if (_logSinks.size === 0 || IsDiagnosticCaptureSuppressed()) {
        return;
    }
    const fullEntry: LogEntry = {
        ...entry,
        timestamp: entry.timestamp ?? new Date(entry.ts).toISOString(),
    };
    const ctx = GetDiagnosticContext();
    if (ctx) {
        if (fullEntry.sessionId === undefined && (ctx.sessionId ?? ctx.SessionID) !== undefined) {
            fullEntry.sessionId = ctx.sessionId ?? ctx.SessionID;
        }
        if (fullEntry.traceId === undefined && (ctx.traceId ?? ctx.TraceID) !== undefined) {
            fullEntry.traceId = ctx.traceId ?? ctx.TraceID;
        }
    }
    for (const sink of _logSinks) {
        try {
            sink(fullEntry, ctx);
        } catch {
            // Sinks must never disrupt application logging
        }
    }
}

/**
 * Logs a debug message using the default 'MJGlobal' namespace logger.
 *
 * This function wraps the debug library's logger for the 'MJGlobal' namespace.
 * It accepts any number of arguments and forwards them directly to the underlying
 * debug logger. This provides a simple, out-of-the-box logging function for the MJGlobal library.
 *
 * @param {...any} args - The messages or objects to be logged.
 *
 * @example
 * LogDebug('Initialization complete, version %s', '1.0.0');
 */
export function LogDebug(...args: any[]): void {
  // Using apply to avoid spread argument type issues.
  __defaultLogger.apply(undefined, args);
}

/**
 * Options for the enhanced LogErrorEx function
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LogErrorOptions {
    /** The error message */
    message: string;
    
    /** Optional file name to log to */
    logToFileName?: string;
    
    /** Additional arguments to pass to console.error (varargs) */
    additionalArgs?: any[];
    
    /** Error severity level */
    severity?: 'warning' | 'error' | 'critical';
    
    /** Category for filtering logs */
    category?: string;
    
    /** The actual error object */
    error?: Error;
    
    /** Additional metadata about the error */
    metadata?: Record<string, any>;
    
    /** Whether to include stack trace */
    includeStack?: boolean;
}

/**
 * Enhanced error logging function with structured error information.
 * 
 * Provides rich error logging capabilities including severity levels, categories,
 * error objects with stack traces, metadata, and varargs support.
 * 
 * @param options - Error logging options or a simple string message for backward compatibility
 * 
 * @example
 * // Simple string message
 * LogErrorEx('Something went wrong');
 * 
 * @example
 * // With error object and metadata
 * LogErrorEx({
 *   message: 'Failed to process request',
 *   error: new Error('Network timeout'),
 *   severity: 'critical',
 *   category: 'NetworkError',
 *   metadata: { 
 *     url: 'https://api.example.com',
 *     timeout: 5000 
 *   }
 * });
 * 
 * @example
 * // With additional arguments (varargs)
 * LogErrorEx({
 *   message: 'Multiple values failed',
 *   additionalArgs: [value1, value2, value3]
 * });
 */
export function LogErrorEx(options: LogErrorOptions | string): void {
    // Handle simple string message for backward compatibility
    if (typeof options === 'string') {
        dispatchToLogSinks({
            ts: Date.now(),
            severity: 'error',
            message: options,
        });
        logToConsole(options, true);
        return;
    }

    const severity: LogSeverity = options.severity === 'warning'
        ? 'warning'
        : options.severity === 'critical'
            ? 'critical'
            : 'error';

    dispatchToLogSinks({
        ts: Date.now(),
        severity,
        category: options.category,
        message: options.message,
        error: options.error
            ? {
                name: options.error.name || 'Error',
                message: options.error.message,
                stack: options.includeStack !== false ? options.error.stack : undefined,
            }
            : undefined,
        metadata: options.metadata,
        additionalArgsCount: options.additionalArgs?.length,
    });
    
    // Build the error message with optional metadata
    let fullMessage = options.message;
    
    // Add category if provided
    if (options.category) {
        fullMessage = `[${options.category}] ${fullMessage}`;
    }
    
    // Add severity if not default
    if (options.severity && options.severity !== 'error') {
        fullMessage = `[${options.severity.toUpperCase()}] ${fullMessage}`;
    }
    
    // Add error details if provided
    if (options.error) {
        fullMessage += `\n  Error: ${options.error.message}`;
        if (options.includeStack !== false && options.error.stack) {
            fullMessage += `\n  Stack: ${options.error.stack}`;
        }
    }
    
    // Add metadata if provided
    if (options.metadata && Object.keys(options.metadata).length > 0) {
        fullMessage += '\n  Metadata: ' + JSON.stringify(options.metadata, null, 2);
    }
    
    // Log the error using the internal logging mechanism
    if (options.logToFileName !== null && options.logToFileName !== undefined && options.logToFileName.length >= 0) {
        logToFile(fullMessage, true, options.logToFileName, ...(options.additionalArgs || []));
    } else {
        logToConsole(fullMessage, true, ...(options.additionalArgs || []));
    }
}

/**
 * Logs a warning that must stay visible in production.
 *
 * `LogStatus` output is dropped when production status is set (see {@link GetProductionStatus}),
 * which hides exactly the degradations an operator needs to see: a cache payload that could not
 * be applied, a config loaded empty because of a permission answer, a stale cache slot. This
 * writes through the error channel with a `[WARNING]` prefix, so it is always emitted.
 *
 * Use it for conditions that are handled but worth knowing about, not for routine events that
 * fire on every request.
 *
 * @param message - What happened and what the system did about it
 * @param category - Optional tag for filtering, e.g. `'Cache'`
 */
export function LogWarning(message: string, category?: string): void {
    LogErrorEx({ message, severity: 'warning', category });
}

export function LogError(message: any, logToFileName: string | null = null, ...args: any[]) {
    // Use LogErrorEx internally
    LogErrorEx({
        message: String(message),
        logToFileName,
        additionalArgs: args
    });
}

/**
 * Options for the enhanced LogStatusEx function
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LogStatusOptions {
    /** The message to log */
    message: string;
    
    /** Optional file name to log to */
    logToFileName?: string;
    
    /** Additional arguments to pass to console.log (varargs) */
    additionalArgs?: any[];
    
    /** If true, only logs when verbose mode is enabled */
    verboseOnly?: boolean;
    
    /** Optional custom function to check if verbose logging is enabled */
    isVerboseEnabled?: () => boolean;
    
    /** Severity level for future extensibility */
    severity?: SeverityType;
    
    /** Category for filtering logs */
    category?: string;
}

/**
 * Enhanced status logging function with verbose control and extensibility.
 * 
 * Provides flexible logging with verbose mode support, custom verbose checks,
 * categories, severity levels, and varargs support. Messages can be conditionally
 * logged based on global or custom verbose settings.
 * 
 * @param options - Logging options or a simple string message for backward compatibility
 * 
 * @example
 * // Simple string message
 * LogStatusEx('Operation completed');
 * 
 * @example
 * // Verbose-only message with global check
 * LogStatusEx({
 *   message: 'Detailed trace information',
 *   verboseOnly: true
 * });
 * 
 * @example
 * // With custom verbose check and additional args
 * LogStatusEx({
 *   message: 'Processing items:',
 *   verboseOnly: true,
 *   isVerboseEnabled: () => params.verbose === true,
 *   additionalArgs: [item1, item2, item3]
 * });
 * 
 * @example
 * // With category and file logging
 * LogStatusEx({
 *   message: 'Batch processing complete',
 *   category: 'BatchJob',
 *   logToFileName: '/logs/batch.log'
 * });
 */
function mapStatusSeverity(sev?: SeverityType, verboseOnly?: boolean): LogSeverity {
    switch (sev) {
        case SeverityType.Trace:
        case SeverityType.Debug:
            return 'debug';
        case SeverityType.Warning:
            return 'warning';
        case SeverityType.Critical:
            return 'critical';
        case SeverityType.Info:
            return 'info';
        default:
            return verboseOnly ? 'debug' : 'info';
    }
}

export function LogStatusEx(options: LogStatusOptions | string): void {
    // Handle simple string message for backward compatibility
    if (typeof options === 'string') {
        dispatchToLogSinks({
            ts: Date.now(),
            severity: 'info',
            message: options,
        });
        logToConsole(options, false);
        return;
    }

    dispatchToLogSinks({
        ts: Date.now(),
        severity: mapStatusSeverity(options.severity, options.verboseOnly),
        category: options.category,
        message: options.message,
        additionalArgsCount: options.additionalArgs?.length,
        verboseOnly: options.verboseOnly,
    });
    
    // Check if this is a verbose-only message
    if (options.verboseOnly) {
        const checkVerbose = options.isVerboseEnabled || IsVerboseLoggingEnabled;
        if (!checkVerbose()) {
            // In a real browser (non-Node) dev session, emit verbose-only messages via
            // console.debug so Chrome DevTools' native "Verbose" log level filter controls
            // their visibility while keeping the default "Info" console clean.
            if (!options.isVerboseEnabled && !runningOnNode() && runningInBrowser() && !GetProductionStatus() && (options.logToFileName === null || options.logToFileName === undefined)) {
                console.debug(options.message, ...(options.additionalArgs || []));
            }
            return; // Skip standard console.log when verbose mode is off
        }
    }
    
    // Log the message using the internal logging mechanism
    if (options.logToFileName !== null && options.logToFileName !== undefined && options.logToFileName.length >= 0) {
        logToFile(options.message, false, options.logToFileName, ...(options.additionalArgs || []));
    } else {
        logToConsole(options.message, false, ...(options.additionalArgs || []));
    }
}

/**
 * Checks if verbose logging is enabled globally
 * Works in both Node.js and Browser environments
 * @returns true if verbose logging is enabled
 */
export function IsVerboseLoggingEnabled(): boolean {
    if (_verboseLoggingOverride !== null) {
        return _verboseLoggingOverride;
    }

    // Node.js environment
    if (runningOnNode()) {
        const verbose = process.env.MJ_VERBOSE;
        if (verbose !== undefined) {
            return ['true', '1', 'yes'].includes(verbose.toLowerCase());
        }
    }
    
    // Browser environment
    if (runningInBrowser()) {
        // Check global variable
        if ((window as unknown as Record<string, unknown>).MJ_VERBOSE !== undefined) {
            return (window as unknown as Record<string, unknown>).MJ_VERBOSE === true;
        }
        
        // Check localStorage
        try {
            const stored = localStorage.getItem('MJ_VERBOSE');
            if (stored !== null) {
                return ['true', '1', 'yes'].includes(stored.toLowerCase());
            }
        } catch {
            // localStorage might be blocked
        }
        
        // Check URL parameter
        if (typeof URLSearchParams !== 'undefined') {
            const params = new URLSearchParams(window.location.search);
            const verbose = params.get('MJ_VERBOSE');
            if (verbose) {
                return ['true', '1', 'yes'].includes(verbose.toLowerCase());
            }
        }
    }
    
    return false; // Default to non-verbose
}

/**
 * Sets verbose logging mode in both Node.js and browser environments
 * @param enabled Whether to enable verbose logging
 */
export function SetVerboseLogging(enabled: boolean): void {
    _verboseLoggingOverride = enabled;
    if (runningOnNode()) {
        process.env.MJ_VERBOSE = enabled ? 'true' : 'false';
    }
    if (runningInBrowser()) {
        (window as unknown as Record<string, unknown>).MJ_VERBOSE = enabled;
        try {
            localStorage.setItem('MJ_VERBOSE', enabled ? 'true' : 'false');
        } catch {
            // localStorage might be blocked
        }
    }
}

export function LogStatus(message: any, logToFileName: string = null, ...args: any[]) {
    // Use LogStatusEx internally
    LogStatusEx({
        message: String(message),
        logToFileName,
        additionalArgs: args,
        verboseOnly: false
    });
}

function logToConsole(message: any, isError: boolean, ...args: any[]) {
    _inMJLogToConsole = true;
    try {
        if (isError) // always do console.error() for errors even in production
            console.error(message, ...args);
        else if (!GetProductionStatus()) // only do console.log() if we're not in production
            console.log(message, ...args);
    } finally {
        _inMJLogToConsole = false;
    }
}
/**
 * Retrieves the FileSystemProvider from the global Metadata provider.
 * Accesses MJGlobal's object store directly (rather than importing Metadata)
 * to avoid circular dependency — logging.ts is imported by many core modules.
 */
function getFileSystemProvider(): IFileSystemProvider | null {
    const g = MJGlobal.Instance.GetGlobalObjectStore();
    if (!g) return null;
    const provider = g['MJ_MetadataProvider'];
    return provider?.FileSystemProvider ?? null;
}

function logToFile(message: string, isError: boolean, logToFileName: string, ...args: unknown[]) {
    const provider = getFileSystemProvider();
    if (!provider) {
        console.error('Attempting to log to file, but FileSystemProvider is not available, logging to console instead');
        logToConsole(message, isError, ...args);
        return;
    }

    const formattedMessage = `${isError ? 'ERROR' : 'STATUS'} (${new Date()}: ${message}${args && args.length > 0 && args.join('').length > 0 ? '\n   ARGS' + args.join('\n   ') : ''}` + '\n';
    provider.AppendToFile(logToFileName, formattedMessage).catch(err => {
        console.error('Failed to log to file:', err);
        logToConsole(message, isError, ...args);
    });
}

let _productionStatus: boolean = null;
export function GetProductionStatus(): boolean {
    if (_productionStatus)
        return _productionStatus;
    else {
        if (runningOnNode()) {
            return (process.env.NODE_ENV === 'production')
        }
        else if (runningInBrowser()) {
            // no status set if we get here, so return false, default to false to be safe and log stuff
            // for debug scenarios on staging environments/etc.
            return false;
        }
    }
}

export function SetProductionStatus(isProduction: boolean) {
    _productionStatus = isProduction;
}

function runningInBrowser(): boolean {
    return (typeof window !== 'undefined' && window.location !== null)
}

function runningOnNode(): boolean {
    // Use loose `!= null` so this is safe in React Native / Hermes, where `process`
    // exists as a shim but `process.versions` is undefined (strict `!== null` would
    // pass and then throw on `.node`).
    return (typeof process !== 'undefined' && process.versions != null && process.versions.node != null)
}

export function FormatConsoleMessage(message: string, serverity: SeverityType): string {
    switch (serverity) {
        case 'Trace':
        case 'Debug':
        case 'Info':
            return formatConsoleMessageInternal(ConsoleColor.white, message);
        case 'Warning':
            return formatConsoleMessageInternal(ConsoleColor.yellow, message);
        case 'Critical':
            return formatConsoleMessageInternal(ConsoleColor.red, message);
        default:
            return message;
    }
}

function formatConsoleMessageInternal(color: ConsoleColor, message: string) {
    return `\r\x1b[${GetAnsiColorCode(ConsoleColor.white)}m${message}\x1b[0m`;
}

export function FormatFileMessage(message: string, serverity: SeverityType): string {
    switch (serverity) {
        case 'Trace':
            return `[Trace] ${message}`;
        case 'Debug':
            return `[Debug] ${message}`;
        case 'Info':
            return `[Info] ${message}`;
        case 'Warning':
            return `[Warning] ${message}`;
        case 'Critical':
            return `[Critical] ${message}`;
        default:
            return message;
    }
}

export const SeverityType = {
    Trace: 'Trace',
    Debug: 'Debug',
    Info: 'Info',
    Warning: 'Warning',
    Critical: 'Critical'
} as const;

export type SeverityType = typeof SeverityType[keyof typeof SeverityType];

/**
 * Enum of console colors that can be used to update the console line color.
 */
export const ConsoleColor = {
    black: 'black',
    red: 'red',
    green: 'green',
    yellow: 'yellow',
    blue: 'blue',
    magenta: 'magenta',
    cyan: 'cyan',
    white: 'white',
    gray: 'gray',
    crimson: 'crimson',
} as const;
type ConsoleColor = typeof ConsoleColor[keyof typeof ConsoleColor];


/**
 * Helper function to get the ANSI color code for the given console color.
 * @param color
 */
export function GetAnsiColorCode(color: ConsoleColor): number {
    switch (color) {
        case ConsoleColor.black: return 30;
        case ConsoleColor.red: return 31;
        case ConsoleColor.green: return 32;
        case ConsoleColor.yellow: return 33;
        case ConsoleColor.blue: return 34;
        case ConsoleColor.magenta: return 35;
        case ConsoleColor.cyan: return 36;
        case ConsoleColor.white: return 37;
        case ConsoleColor.gray: return 90;
        case ConsoleColor.crimson: return 38;
        default: return 37;
    }
}

/** @deprecated Use {@link GetAnsiColorCode}. */
export function getAnsiColorCode(color: ConsoleColor): number {
  return GetAnsiColorCode(color);
}

/**
 * Utility function that udpates the current console line with the provided message and color.
 * @param message
 * @param color
 */
export function UpdateCurrentConsoleLine(message: string, color: ConsoleColor = ConsoleColor.white) {
    if (runningOnNode()) {
        // Running in Node.js environment
        //console.log(`\r\x1b[${getAnsiColorCode(color)}m${message}\x1b[0m`);
        //process.stdout.write(`\r\x1b[${getAnsiColorCode(color)}m${message}\x1b[0m`);
//        console.log(`\x1b[2K\r\x1b[${getAnsiColorCode(color)}m${message}\x1b[0m`);
        console.log(`\x1b[${GetAnsiColorCode(color)}m${message}\x1b[0m`);
    }
    else {
        // Running in browser environment
        console.log(`\r%c${message}`, `color: ${color}`);
    }
}

export function UpdateCurrentConsoleProgress(message: string, current: number, total: number, color: ConsoleColor = ConsoleColor.white) {
    // show the message, current count of total count, and % complete formated as 0.0%
    UpdateCurrentConsoleLine(`${message} ${current} of ${total} (${(current/total*100).toFixed(1)}%)`, color);
}
