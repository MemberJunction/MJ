/**
 * @fileoverview Generic HTTP POST crash telemetry sink (OTLP / Sentry-compatible JSON).
 *
 * Configured via `EXPO_PUBLIC_TELEMETRY_ENDPOINT` (and optional `EXPO_PUBLIC_TELEMETRY_FORMAT`
 * of `'json'` or `'otlp'`). All payloads are PII/secret-redacted before entering the bounded
 * offline ring-buffer. Every call is non-blocking and fault-isolated.
 */

import type { CrashBreadcrumb, CrashContext, CrashSeverity, CrashTelemetryUser, ICrashTelemetryAdapter } from './crash-telemetry';
import {
    BufferedTelemetryTransport,
    type TelemetryFetchFn,
    type TelemetryFlushResult,
    type TelemetryPayloadFormat,
} from './telemetry-transport';

/** Options for {@link HttpTelemetrySink}. */
export interface HttpTelemetrySinkOptions {
    /** Destination HTTP(S) URL for telemetry POST payloads. Empty/invalid disables network sends. */
    readonly Endpoint: string | null | undefined;
    /** Wire format: `'json'` (Sentry/webhook-compatible, default) or `'otlp'` (OpenTelemetry JSON). */
    readonly Format?: TelemetryPayloadFormat;
    /** Optional static request headers (e.g. collector auth headers). */
    readonly Headers?: Readonly<Record<string, string>>;
    /** Request timeout in milliseconds (default 5s). */
    readonly TimeoutMs?: number;
    /** Maximum queued events retained in the offline ring-buffer (default 100). */
    readonly MaxBufferSize?: number;
    /** Maximum chronological breadcrumbs retained per event (default 25). */
    readonly MaxBreadcrumbs?: number;
    /** Maximum consecutive retry attempts before dropping a batch (default 4). */
    readonly MaxRetries?: number;
    /** Initial exponential backoff delay in milliseconds (default 1s). */
    readonly RetryBaseDelayMs?: number;
    /** Ceiling on exponential backoff delay in milliseconds (default 30s). */
    readonly RetryMaxDelayMs?: number;
    /** Optional app version metadata attached to envelopes. */
    readonly AppVersion?: string;
    /** Optional platform identifier (e.g. `'ios'`, `'android'`). */
    readonly Platform?: string;
    /** Optional deployment environment label (e.g. `'production'`). */
    readonly Environment?: string;
    /** Optional fetch override for deterministic testing. */
    readonly FetchFn?: TelemetryFetchFn;
    /** Optional clock override for deterministic testing. */
    readonly NowFn?: () => number;
}

/**
 * Concrete HTTP POST telemetry adapter supporting OTLP/JSON and Sentry-compatible JSON
 * endpoints with timeout, bounded offline ring-buffer, exponential retry backoff, and
 * strict PII/secret redaction.
 */
export class HttpTelemetrySink implements ICrashTelemetryAdapter {
    public readonly Name = 'http';
    private readonly transport: BufferedTelemetryTransport;

    public constructor(options: HttpTelemetrySinkOptions) {
        this.transport = new BufferedTelemetryTransport({
            EndpointUrl: options.Endpoint ?? null,
            Format: options.Format ?? 'json',
            Headers: options.Headers,
            TimeoutMs: options.TimeoutMs,
            MaxBufferSize: options.MaxBufferSize,
            MaxBreadcrumbs: options.MaxBreadcrumbs,
            MaxRetries: options.MaxRetries,
            RetryBaseDelayMs: options.RetryBaseDelayMs,
            RetryMaxDelayMs: options.RetryMaxDelayMs,
            AppVersion: options.AppVersion,
            Platform: options.Platform,
            Environment: options.Environment,
            FetchFn: options.FetchFn,
            NowFn: options.NowFn,
        });
    }

    /** Returns `true` when a valid HTTP(S) endpoint is configured and sink is active. */
    public get IsEnabled(): boolean {
        return this.transport.IsEnabled;
    }

    /** Returns the resolved endpoint URL, or `null` when disabled. */
    public GetEndpointUrl(): string | null {
        return this.transport.GetEndpointUrl();
    }

    /** Returns the current number of buffered events awaiting delivery. */
    public GetBufferSize(): number {
        return this.transport.GetBufferSize();
    }

    /** Returns total events dropped due to ring-buffer overflow or exhausted retries. */
    public GetDroppedCount(): number {
        return this.transport.GetDroppedCount();
    }

    /** Returns the current consecutive retry attempt counter. */
    public GetRetryAttempt(): number {
        return this.transport.GetRetryAttempt();
    }

    public CaptureException(error: Error, context?: CrashContext): void {
        this.transport.CaptureException(error, context);
    }

    public CaptureMessage(message: string, severity: CrashSeverity = 'info', context?: CrashContext): void {
        this.transport.CaptureMessage(message, severity, context);
    }

    public SetUser(user: CrashTelemetryUser | null): void {
        this.transport.SetUser(user);
    }

    public AddBreadcrumb(breadcrumb: CrashBreadcrumb): void {
        this.transport.AddBreadcrumb(breadcrumb);
    }

    /** Flushes buffered telemetry events without throwing. */
    public Flush(): Promise<TelemetryFlushResult> {
        return this.transport.Flush();
    }

    /** Cancels pending retry timers and disables further sends. */
    public Dispose(): void {
        this.transport.Dispose();
    }
}

/** Parses `EXPO_PUBLIC_TELEMETRY_FORMAT` safely into a valid {@link TelemetryPayloadFormat}. */
export function ParseTelemetryFormat(raw: string | undefined): TelemetryPayloadFormat {
    return raw?.trim().toLowerCase() === 'otlp' ? 'otlp' : 'json';
}

/**
 * Constructs an {@link HttpTelemetrySink} from environment variables
 * (`EXPO_PUBLIC_TELEMETRY_ENDPOINT`, optional `EXPO_PUBLIC_TELEMETRY_FORMAT`), or returns
 * `null` when no endpoint is configured.
 */
export function CreateHttpTelemetrySinkFromEnv(
    env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' && process.env ? process.env : {},
    overrides: Partial<Omit<HttpTelemetrySinkOptions, 'Endpoint'>> = {},
): HttpTelemetrySink | null {
    const endpoint = env.EXPO_PUBLIC_TELEMETRY_ENDPOINT?.trim();
    if (!endpoint) {
        return null;
    }
    const sink = new HttpTelemetrySink({
        ...overrides,
        Endpoint: endpoint,
        Format: overrides.Format ?? ParseTelemetryFormat(env.EXPO_PUBLIC_TELEMETRY_FORMAT),
    });
    return sink.IsEnabled ? sink : null;
}
