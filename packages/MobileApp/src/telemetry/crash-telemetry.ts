/**
 * @fileoverview Pluggable crash telemetry hook for MJ Mobile.
 *
 * No-op by default with zero hardcoded DSNs or vendor SDKs. Production builds or
 * branded white-label wrappers can attach Sentry, Bugsnag, Datadog, or a custom
 * reporter at boot via `CrashTelemetry.Instance.SetAdapter(adapter)`.
 *
 * Every adapter invocation is fault-isolated (`try / catch`) so a misbehaving
 * telemetry backend can never crash the mobile app or mask the original error.
 */

import { BaseSingleton } from '@memberjunction/global';
import { CreateHttpTelemetrySinkFromEnv } from './http-telemetry-sink';
import { CreateMjApiTelemetrySinkFromEnv } from './mjapi-telemetry-sink';

/** Severity level for captured telemetry messages. */
export type CrashSeverity = 'fatal' | 'error' | 'warning' | 'info';

/** Structured context attached to an exception or message report. */
export interface CrashContext {
    /** React component stack captured by an error boundary, if available. */
    readonly ComponentStack?: string;
    /** Logical error boundary or subsystem name (e.g. `'RootErrorBoundary'`). */
    readonly BoundaryName?: string;
    /** Active route or screen identifier, if known. */
    readonly Screen?: string;
    /** Whether the error was caught and handled by a boundary or fallback. */
    readonly Handled?: boolean;
    /** Low-cardinality searchable tags. */
    readonly Tags?: Readonly<Record<string, string>>;
    /** Arbitrary non-PII diagnostic metadata. */
    readonly Extra?: Readonly<Record<string, string | number | boolean | null>>;
}

/** Minimal user identity attached to crash reports (cleared on sign-out). */
export interface CrashTelemetryUser {
    readonly Id: string;
    readonly Email?: string;
    readonly Name?: string;
}

/** Lightweight chronological diagnostic breadcrumb. */
export interface CrashBreadcrumb {
    readonly Category: string;
    readonly Message: string;
    readonly Level?: CrashSeverity;
    readonly TimestampMs?: number;
    readonly Data?: Readonly<Record<string, string | number | boolean | null>>;
}

/**
 * Pluggable crash telemetry backend contract.
 * Implement this interface to bridge Sentry, Crashlytics, Bugsnag, or custom logging.
 */
export interface ICrashTelemetryAdapter {
    /** Human-readable adapter name (e.g. `'noop'`, `'sentry'`). */
    readonly Name: string;
    /** Report a caught or uncaught error. */
    CaptureException(error: Error, context?: CrashContext): void;
    /** Report a non-exception diagnostic message. */
    CaptureMessage(message: string, severity?: CrashSeverity, context?: CrashContext): void;
    /** Associate or clear (`null`) the current signed-in user. */
    SetUser(user: CrashTelemetryUser | null): void;
    /** Record a diagnostic breadcrumb leading up to a potential crash. */
    AddBreadcrumb(breadcrumb: CrashBreadcrumb): void;
    /** Optional non-throwing flush hook for buffered network sinks. */
    Flush?(): Promise<unknown>;
    /** Optional teardown hook for releasing pending timers/resources. */
    Dispose?(): void;
}

/**
 * Fans out telemetry calls across multiple sinks with per-sink fault isolation so
 * one failing backend never blocks or breaks the remaining sinks or the app.
 */
export class CompositeCrashTelemetryAdapter implements ICrashTelemetryAdapter {
    public readonly Name: string;
    private readonly adapters: readonly ICrashTelemetryAdapter[];

    public constructor(adapters: readonly ICrashTelemetryAdapter[], name?: string) {
        this.adapters = adapters.slice();
        this.Name = name ?? `composite(${this.adapters.map((a) => a.Name).join(',')})`;
    }

    public CaptureException(error: Error, context?: CrashContext): void {
        for (const adapter of this.adapters) {
            try {
                adapter.CaptureException(error, context);
            } catch {
                // Isolate each sink failure.
            }
        }
    }

    public CaptureMessage(message: string, severity?: CrashSeverity, context?: CrashContext): void {
        for (const adapter of this.adapters) {
            try {
                adapter.CaptureMessage(message, severity, context);
            } catch {
                // Isolate each sink failure.
            }
        }
    }

    public SetUser(user: CrashTelemetryUser | null): void {
        for (const adapter of this.adapters) {
            try {
                adapter.SetUser(user);
            } catch {
                // Isolate each sink failure.
            }
        }
    }

    public AddBreadcrumb(breadcrumb: CrashBreadcrumb): void {
        for (const adapter of this.adapters) {
            try {
                adapter.AddBreadcrumb(breadcrumb);
            } catch {
                // Isolate each sink failure.
            }
        }
    }

    public async Flush(): Promise<void> {
        await Promise.allSettled(
            this.adapters.map(async (adapter) => {
                if (typeof adapter.Flush === 'function') {
                    await adapter.Flush();
                }
            }),
        );
    }

    public Dispose(): void {
        for (const adapter of this.adapters) {
            try {
                adapter.Dispose?.();
            } catch {
                // Isolate each sink failure.
            }
        }
    }
}

/** Default no-op adapter — zero network calls, zero vendor dependencies, zero DSNs. */
export class NoopCrashTelemetryAdapter implements ICrashTelemetryAdapter {
    public readonly Name = 'noop';

    public CaptureException(_error: Error, _context?: CrashContext): void {
        // Deliberately a no-op when no crash telemetry provider is configured.
    }

    public CaptureMessage(_message: string, _severity?: CrashSeverity, _context?: CrashContext): void {
        // Deliberately a no-op when no crash telemetry provider is configured.
    }

    public SetUser(_user: CrashTelemetryUser | null): void {
        // Deliberately a no-op when no crash telemetry provider is configured.
    }

    public AddBreadcrumb(_breadcrumb: CrashBreadcrumb): void {
        // Deliberately a no-op when no crash telemetry provider is configured.
    }
}

/** Normalizes any thrown value into a standard `Error` instance. */
export function NormalizeCrashError(thrown: Error | string | object | null | undefined): Error {
    if (thrown instanceof Error) {
        return thrown;
    }
    if (typeof thrown === 'string' && thrown.trim().length > 0) {
        return new Error(thrown);
    }
    if (thrown && typeof thrown === 'object') {
        const messageCandidate = Reflect.get(thrown, 'message');
        if (typeof messageCandidate === 'string' && messageCandidate.trim().length > 0) {
            return new Error(messageCandidate);
        }
        try {
            return new Error(JSON.stringify(thrown));
        } catch {
            return new Error('Unknown non-serializable error object');
        }
    }
    return new Error('Unknown error');
}

/**
 * Process-wide crash telemetry hub backed by {@link BaseSingleton}.
 * Defaults to {@link NoopCrashTelemetryAdapter}.
 */
export class CrashTelemetry extends BaseSingleton<CrashTelemetry> {
    private readonly defaultAdapter: ICrashTelemetryAdapter = new NoopCrashTelemetryAdapter();
    private adapter: ICrashTelemetryAdapter = this.defaultAdapter;

    public constructor() {
        super();
    }

    public static get Instance(): CrashTelemetry {
        return CrashTelemetry.getInstance<CrashTelemetry>();
    }

    /** Registers a crash telemetry adapter, or restores the no-op default when `null`. */
    public SetAdapter(adapter: ICrashTelemetryAdapter | null): void {
        this.adapter = adapter ?? this.defaultAdapter;
    }

    /** Returns the currently active crash telemetry adapter. */
    public GetAdapter(): ICrashTelemetryAdapter {
        return this.adapter;
    }

    /** Captures an exception through the active adapter without ever throwing. */
    public CaptureException(error: Error | string | object | null | undefined, context?: CrashContext): void {
        const normalized = NormalizeCrashError(error);
        try {
            this.adapter.CaptureException(normalized, context);
        } catch {
            // Telemetry failures must never cascade into the application.
        }
    }

    /** Captures a diagnostic message through the active adapter without ever throwing. */
    public CaptureMessage(message: string, severity: CrashSeverity = 'info', context?: CrashContext): void {
        try {
            this.adapter.CaptureMessage(message, severity, context);
        } catch {
            // Telemetry failures must never cascade into the application.
        }
    }

    /** Associates or clears the active user identity without ever throwing. */
    public SetUser(user: CrashTelemetryUser | null): void {
        try {
            this.adapter.SetUser(user);
        } catch {
            // Telemetry failures must never cascade into the application.
        }
    }

    /** Appends a diagnostic breadcrumb without ever throwing. */
    public AddBreadcrumb(breadcrumb: CrashBreadcrumb): void {
        try {
            this.adapter.AddBreadcrumb({
                ...breadcrumb,
                TimestampMs: breadcrumb.TimestampMs ?? Date.now(),
            });
        } catch {
            // Telemetry failures must never cascade into the application.
        }
    }

    /** Flushes any buffered events on the active adapter without ever throwing. */
    public async Flush(): Promise<void> {
        try {
            if (typeof this.adapter.Flush === 'function') {
                await this.adapter.Flush();
            }
        } catch {
            // Telemetry failures must never cascade into the application.
        }
    }

    /**
     * Configures the active telemetry adapter from `EXPO_PUBLIC_*` environment variables:
     * wires {@link HttpTelemetrySink} when `EXPO_PUBLIC_TELEMETRY_ENDPOINT` is set, and/or
     * opt-in {@link MjApiTelemetrySink} when `EXPO_PUBLIC_MJ_API_BASE_URL` is set alongside
     * `EXPO_PUBLIC_MJ_TELEMETRY_ENABLED=true` or `EXPO_PUBLIC_MJ_TELEMETRY_PATH` (never
     * strips `/graphql`). Keeps {@link NoopCrashTelemetryAdapter} when neither is enabled.
     */
    public ConfigureFromEnv(
        env?: Readonly<Record<string, string | undefined>>,
        options?: {
            readonly AppVersion?: string;
            readonly Platform?: string;
            readonly Environment?: string;
            readonly GetAuthToken?: () => Promise<string | null> | string | null;
        },
    ): ICrashTelemetryAdapter {
        const sinks: ICrashTelemetryAdapter[] = [];
        const httpSink = CreateHttpTelemetrySinkFromEnv(env, {
            AppVersion: options?.AppVersion,
            Platform: options?.Platform,
            Environment: options?.Environment,
        });
        if (httpSink) {
            sinks.push(httpSink);
        }
        const mjApiSink = CreateMjApiTelemetrySinkFromEnv(env, {
            AppVersion: options?.AppVersion,
            Platform: options?.Platform,
            Environment: options?.Environment,
            GetAuthToken: options?.GetAuthToken,
        });
        if (mjApiSink) {
            sinks.push(mjApiSink);
        }
        const next: ICrashTelemetryAdapter =
            sinks.length === 0
                ? this.defaultAdapter
                : sinks.length === 1
                  ? sinks[0]
                  : new CompositeCrashTelemetryAdapter(sinks);
        this.SetAdapter(next);
        return next;
    }
}
