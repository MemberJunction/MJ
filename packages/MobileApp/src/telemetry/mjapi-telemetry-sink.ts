/**
 * @fileoverview Optional MJAPI client-error telemetry sink.
 *
 * Reports structured, PII-redacted client error envelopes to MJAPI using an explicit
 * configured base path (`ApiBaseUrl` + `EndpointPath`, default `/telemetry/client-errors`).
 *
 * NEVER derives the REST URL by stripping `/graphql` from a GraphQL URL: deployments may
 * mount MJAPI under arbitrary base paths (`MJAPI_BASE_PATH`) independent of `GRAPHQL_ROOT_PATH`.
 */

import type { CrashBreadcrumb, CrashContext, CrashSeverity, CrashTelemetryUser, ICrashTelemetryAdapter } from './crash-telemetry';
import {
    BufferedTelemetryTransport,
    JoinTelemetryEndpoint,
    type TelemetryFetchFn,
    type TelemetryFlushResult,
} from './telemetry-transport';

/** Default relative path joined onto the configured MJAPI base URL. */
export const DEFAULT_MJAPI_TELEMETRY_PATH = '/telemetry/client-errors';

/** Options for {@link MjApiTelemetrySink}. */
export interface MjApiTelemetrySinkOptions {
    /** Explicit MJAPI base URL (e.g. `https://api.acme.org` or `https://api.acme.org/mj-api`). */
    readonly ApiBaseUrl: string | null | undefined;
    /** Optional relative endpoint path appended to `ApiBaseUrl` (default `/telemetry/client-errors`). */
    readonly EndpointPath?: string;
    /** Optional callback supplying the active Bearer token for authenticated reporting. */
    readonly GetAuthToken?: () => Promise<string | null> | string | null;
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
    /** Optional deployment environment label. */
    readonly Environment?: string;
    /** Optional fetch override for deterministic testing. */
    readonly FetchFn?: TelemetryFetchFn;
    /** Optional clock override for deterministic testing. */
    readonly NowFn?: () => number;
}

/**
 * Optional crash telemetry sink that posts structured, redacted client error reports
 * to MJAPI using an explicit configured base path (never stripping `/graphql`).
 */
export class MjApiTelemetrySink implements ICrashTelemetryAdapter {
    public readonly Name = 'mjapi';
    private readonly transport: BufferedTelemetryTransport;

    public constructor(options: MjApiTelemetrySinkOptions) {
        const endpointUrl = options.ApiBaseUrl
            ? JoinTelemetryEndpoint(options.ApiBaseUrl, options.EndpointPath ?? DEFAULT_MJAPI_TELEMETRY_PATH)
            : null;

        this.transport = new BufferedTelemetryTransport({
            EndpointUrl: endpointUrl,
            Format: 'json',
            Headers: {
                'X-MJ-Telemetry-Source': 'mj-mobile',
            },
            GetDynamicHeaders: options.GetAuthToken
                ? async (): Promise<Readonly<Record<string, string>>> => {
                      const token = await options.GetAuthToken?.();
                      if (typeof token === 'string' && token.trim().length > 0) {
                          return { Authorization: `Bearer ${token.trim()}` };
                      }
                      return {};
                  }
                : undefined,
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

    /** Returns `true` when an explicit MJAPI base URL was configured and sink is active. */
    public get IsEnabled(): boolean {
        return this.transport.IsEnabled;
    }

    /** Returns the resolved target URL (base path preserved), or `null` when disabled. */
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

    /** Flushes buffered client-error events without throwing. */
    public Flush(): Promise<TelemetryFlushResult> {
        return this.transport.Flush();
    }

    /** Cancels pending retry timers and disables further sends. */
    public Dispose(): void {
        this.transport.Dispose();
    }
}

function parseOptInFlag(raw: string | undefined): boolean | null {
    const normalized = raw?.trim().toLowerCase() ?? '';
    if (!normalized) {
        return null;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
        return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
        return false;
    }
    return null;
}

/**
 * Constructs an opt-in {@link MjApiTelemetrySink} when `EXPO_PUBLIC_MJ_API_BASE_URL` is set
 * AND the deployment explicitly opts in via `EXPO_PUBLIC_MJ_TELEMETRY_ENABLED=true` or an
 * explicit `EXPO_PUBLIC_MJ_TELEMETRY_PATH` (never strips `/graphql`, and never auto-enables
 * just because `EXPO_PUBLIC_MJ_API_BASE_URL` is configured for non-inline uploads).
 *
 * Deployments enabling this sink must mount a matching server-side telemetry ingestion endpoint
 * at `<ApiBaseUrl><EndpointPath>`.
 */
export function CreateMjApiTelemetrySinkFromEnv(
    env: Readonly<Record<string, string | undefined>> = typeof process !== 'undefined' && process.env ? process.env : {},
    overrides: Partial<Omit<MjApiTelemetrySinkOptions, 'ApiBaseUrl'>> = {},
): MjApiTelemetrySink | null {
    const baseUrl = env.EXPO_PUBLIC_MJ_API_BASE_URL?.trim();
    if (!baseUrl) {
        return null;
    }
    const explicitFlag = parseOptInFlag(env.EXPO_PUBLIC_MJ_TELEMETRY_ENABLED);
    if (explicitFlag === false) {
        return null;
    }
    const explicitPath = overrides.EndpointPath?.trim() || env.EXPO_PUBLIC_MJ_TELEMETRY_PATH?.trim() || '';
    if (explicitFlag !== true && !explicitPath) {
        return null;
    }
    const sink = new MjApiTelemetrySink({
        ...overrides,
        ApiBaseUrl: baseUrl,
        EndpointPath: explicitPath || DEFAULT_MJAPI_TELEMETRY_PATH,
    });
    return sink.IsEnabled ? sink : null;
}
