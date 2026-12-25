/**
 * @fileoverview Shared buffered HTTP transport for MJ Mobile telemetry sinks.
 *
 * Provides:
 *  - Bounded ring-buffer for offline events (oldest evicted when full)
 *  - Bounded ring-buffer for diagnostic breadcrumbs
 *  - Request timeout via `AbortController`
 *  - Exponential retry backoff for transient failures (`408`, `429`, `5xx`, network)
 *  - Non-blocking background flush with single-flight coalescing
 *  - OTLP (`resourceLogs`) and Sentry-compatible JSON payload formatting
 *  - Explicit base-path-preserving URL join helper (NEVER strips `/graphql`)
 */

import type { CrashBreadcrumb, CrashContext, CrashSeverity, CrashTelemetryUser } from './crash-telemetry';
import {
    RedactBreadcrumb,
    RedactContext,
    RedactError,
    RedactString,
    RedactUser,
    type RedactedTelemetryError,
    type RedactedTelemetryUser,
} from './redactor';

/** Default HTTP request timeout in milliseconds when sending telemetry batches. */
export const DEFAULT_TELEMETRY_TIMEOUT_MS = 5_000; // 5s fallback keeps background flushes responsive on mobile networks

/** Default maximum number of buffered events retained while offline or retrying. */
export const DEFAULT_TELEMETRY_MAX_BUFFER_SIZE = 100; // bounded ring-buffer fallback to avoid unbounded device memory use

/** Default maximum number of chronological breadcrumbs attached to each event. */
export const DEFAULT_TELEMETRY_MAX_BREADCRUMBS = 25; // keeps payload size compact while retaining recent navigation/UI history

/** Default maximum retry attempts per failing batch before dropping it. */
export const DEFAULT_TELEMETRY_MAX_RETRIES = 4; // limits battery and radio spend on persistently failing endpoints

/** Default initial exponential retry backoff delay in milliseconds. */
export const DEFAULT_TELEMETRY_RETRY_BASE_MS = 1_000; // 1s initial backoff step before doubling

/** Default ceiling on exponential retry backoff delay in milliseconds. */
export const DEFAULT_TELEMETRY_RETRY_MAX_MS = 30_000; // 30s upper cap so recovery remains timely after connectivity returns

/** Wire payload format supported by HTTP telemetry sinks. */
export type TelemetryPayloadFormat = 'json' | 'otlp';

/** Kind of captured telemetry event. */
export type TelemetryEventKind = 'exception' | 'message';

/** Normalized, already-redacted telemetry event stored in the ring-buffer. */
export interface TelemetryEventRecord {
    readonly EventId: string;
    readonly SchemaVersion: '1.0';
    readonly Kind: TelemetryEventKind;
    readonly TimestampMs: number;
    readonly TimestampIso: string;
    readonly Severity: CrashSeverity;
    readonly Source: 'mj-mobile';
    readonly Message: string;
    readonly Exception?: RedactedTelemetryError;
    readonly Context?: CrashContext;
    readonly User: RedactedTelemetryUser | null;
    readonly Breadcrumbs: readonly CrashBreadcrumb[];
    readonly AppVersion?: string;
    readonly Platform?: string;
    readonly Environment?: string;
}

/** Minimal fetch response shape needed by telemetry transport (test-friendly). */
export interface TelemetryHttpResponse {
    readonly ok: boolean; // case-violation-ok-legacy-back-compat: matches standard Web Fetch Response shape
    readonly status: number; // case-violation-ok-legacy-back-compat: matches standard Web Fetch Response shape
}

/** Injectable fetch function signature for telemetry transport. */
export type TelemetryFetchFn = (url: string, init: RequestInit) => Promise<TelemetryHttpResponse>;

/** Summary returned by {@link BufferedTelemetryTransport.Flush}. */
export interface TelemetryFlushResult {
    readonly Sent: number;
    readonly Failed: number;
    readonly Dropped: number;
    readonly Remaining: number;
}

/** Configuration for {@link BufferedTelemetryTransport}. */
export interface BufferedTelemetryTransportOptions {
    readonly EndpointUrl: string | null;
    readonly Format?: TelemetryPayloadFormat;
    readonly Headers?: Readonly<Record<string, string>>;
    readonly GetDynamicHeaders?: () => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;
    readonly TimeoutMs?: number;
    readonly MaxBufferSize?: number;
    readonly MaxBreadcrumbs?: number;
    readonly MaxRetries?: number;
    readonly RetryBaseDelayMs?: number;
    readonly RetryMaxDelayMs?: number;
    readonly AppVersion?: string;
    readonly Platform?: string;
    readonly Environment?: string;
    readonly FetchFn?: TelemetryFetchFn;
    readonly NowFn?: () => number;
    readonly DropOnNonRetryableStatuses?: readonly number[];
}

/** Serialized Sentry/webhook-compatible JSON envelope for a single event. */
interface SentryCompatibleEventJson {
    event_id: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    timestamp: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    level: CrashSeverity; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    platform: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    environment?: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    release?: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    message: string; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    exception?: {
        values: Array<{
            type: string;
            value: string;
            stacktrace?: string;
        }>;
    }; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    tags?: Readonly<Record<string, string>>; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    extra?: Readonly<Record<string, string | number | boolean | null>>; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    contexts?: {
        mj: {
            source: string;
            schemaVersion: string;
            boundaryName?: string;
            componentStack?: string;
            screen?: string;
            handled?: boolean;
        };
    }; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    user?: { id: string }; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
    breadcrumbs: Array<{
        category: string;
        message: string;
        level?: CrashSeverity;
        timestamp?: number;
        data?: Readonly<Record<string, string | number | boolean | null>>;
    }>; // case-violation-ok-legacy-back-compat: external Sentry-compatible wire JSON shape
}

/** OTLP key-value attribute shape. */
interface OtlpAttribute {
    key: string; // case-violation-ok-legacy-back-compat: OpenTelemetry OTLP/JSON wire spec
    value: {
        stringValue?: string;
        intValue?: string;
        doubleValue?: number;
        boolValue?: boolean;
    }; // case-violation-ok-legacy-back-compat: OpenTelemetry OTLP/JSON wire spec
}

/** OTLP severity mapping per OpenTelemetry Logs Data Model. */
const OTLP_SEVERITY_MAP: Readonly<Record<CrashSeverity, { readonly Number: number; readonly Text: string }>> = {
    info: { Number: 9, Text: 'INFO' },
    warning: { Number: 13, Text: 'WARN' },
    error: { Number: 17, Text: 'ERROR' },
    fatal: { Number: 21, Text: 'FATAL' },
};

/** Generates a lightweight collision-resistant event ID without native crypto dependencies. */
function generateEventId(nowMs: number, sequence: number): string {
    const rand = Math.random().toString(16).slice(2, 10);
    return `mj-${nowMs.toString(36)}-${sequence.toString(36)}-${rand}`;
}

/** Validates that an endpoint string is an absolute `http://` or `https://` URL. */
export function NormalizeTelemetryEndpoint(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return trimmed;
    } catch {
        return null;
    }
}

/**
 * Joins an explicit API base URL with a relative route path while preserving any
 * deployment base-path prefix (e.g. `https://host/custom/api` + `/telemetry/client-errors`).
 *
 * Deliberately NEVER strips `/graphql` or mutates the caller's configured base path.
 */
export function JoinTelemetryEndpoint(baseUrl: string, routePath: string): string | null {
    const normalizedBase = NormalizeTelemetryEndpoint(baseUrl);
    if (!normalizedBase) {
        return null;
    }
    const cleanBase = normalizedBase.replace(/\/+$/, '');
    const cleanPath = routePath.trim().replace(/^\/+/, '');
    if (!cleanPath) {
        return cleanBase;
    }
    return `${cleanBase}/${cleanPath}`;
}

/** Computes exponential retry backoff delay in ms for a 1-based attempt number. */
export function ComputeRetryBackoffMs(
    attempt: number,
    baseDelayMs: number = DEFAULT_TELEMETRY_RETRY_BASE_MS,
    maxDelayMs: number = DEFAULT_TELEMETRY_RETRY_MAX_MS,
): number {
    const exponent = Math.max(0, attempt - 1);
    const delay = baseDelayMs * 2 ** exponent;
    return Math.min(delay, maxDelayMs);
}

/** Returns `true` when an HTTP status code represents a transient failure worth retrying. */
export function IsRetryableHttpStatus(status: number): boolean {
    return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/** Converts a {@link TelemetryEventRecord} to a Sentry/JSON-compatible envelope entry. */
function toSentryCompatibleEvent(event: TelemetryEventRecord): SentryCompatibleEventJson {
    return {
        event_id: event.EventId,
        timestamp: event.TimestampIso,
        level: event.Severity,
        platform: event.Platform ?? 'react-native',
        ...(event.Environment ? { environment: event.Environment } : {}),
        ...(event.AppVersion ? { release: event.AppVersion } : {}),
        message: event.Message,
        ...(event.Exception
            ? {
                  exception: {
                      values: [
                          {
                              type: event.Exception.Type,
                              value: event.Exception.Message,
                              ...(event.Exception.Stack ? { stacktrace: event.Exception.Stack } : {}),
                          },
                      ],
                  },
              }
            : {}),
        ...(event.Context?.Tags ? { tags: event.Context.Tags } : {}),
        ...(event.Context?.Extra ? { extra: event.Context.Extra } : {}),
        contexts: {
            mj: {
                source: event.Source,
                schemaVersion: event.SchemaVersion,
                ...(event.Context?.BoundaryName ? { boundaryName: event.Context.BoundaryName } : {}),
                ...(event.Context?.ComponentStack ? { componentStack: event.Context.ComponentStack } : {}),
                ...(event.Context?.Screen ? { screen: event.Context.Screen } : {}),
                ...(event.Context?.Handled !== undefined ? { handled: event.Context.Handled } : {}),
            },
        },
        ...(event.User ? { user: { id: event.User.Id } } : {}),
        breadcrumbs: event.Breadcrumbs.map((crumb) => ({
            category: crumb.Category,
            message: crumb.Message,
            ...(crumb.Level ? { level: crumb.Level } : {}),
            ...(crumb.TimestampMs !== undefined ? { timestamp: crumb.TimestampMs } : {}),
            ...(crumb.Data ? { data: crumb.Data } : {}),
        })),
    };
}

/** Converts a scalar value to an OTLP attribute entry. */
function toOtlpAttribute(key: string, value: string | number | boolean | null): OtlpAttribute {
    if (typeof value === 'boolean') {
        return { key, value: { boolValue: value } };
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Number.isInteger(value)
            ? { key, value: { intValue: String(value) } }
            : { key, value: { doubleValue: value } };
    }
    return { key, value: { stringValue: value === null ? '' : String(value) } };
}

/** Builds OTLP/JSON `resourceLogs` payload for a batch of telemetry events. */
function formatOtlpPayload(events: readonly TelemetryEventRecord[]): Record<string, unknown> {
    const first = events[0];
    const resourceAttributes: OtlpAttribute[] = [
        toOtlpAttribute('service.name', 'mj-mobile'),
        ...(first?.AppVersion ? [toOtlpAttribute('service.version', first.AppVersion)] : []),
        ...(first?.Platform ? [toOtlpAttribute('os.type', first.Platform)] : []),
        ...(first?.Environment ? [toOtlpAttribute('deployment.environment', first.Environment)] : []),
    ];

    const logRecords = events.map((event) => {
        const severity = OTLP_SEVERITY_MAP[event.Severity];
        const attrs: OtlpAttribute[] = [
            toOtlpAttribute('event.id', event.EventId),
            toOtlpAttribute('event.kind', event.Kind),
        ];
        if (event.Exception) {
            attrs.push(toOtlpAttribute('exception.type', event.Exception.Type));
            attrs.push(toOtlpAttribute('exception.message', event.Exception.Message));
            if (event.Exception.Stack) {
                attrs.push(toOtlpAttribute('exception.stacktrace', event.Exception.Stack));
            }
        }
        if (event.User) {
            attrs.push(toOtlpAttribute('user.id', event.User.Id));
        }
        if (event.Context?.BoundaryName) {
            attrs.push(toOtlpAttribute('mj.boundary', event.Context.BoundaryName));
        }
        if (event.Context?.Screen) {
            attrs.push(toOtlpAttribute('mj.screen', event.Context.Screen));
        }
        if (event.Context?.Handled !== undefined) {
            attrs.push(toOtlpAttribute('mj.handled', event.Context.Handled));
        }
        if (event.Context?.Tags) {
            for (const [k, v] of Object.entries(event.Context.Tags)) {
                attrs.push(toOtlpAttribute(`tag.${k}`, v));
            }
        }
        if (event.Context?.Extra) {
            for (const [k, v] of Object.entries(event.Context.Extra)) {
                attrs.push(toOtlpAttribute(`extra.${k}`, v));
            }
        }
        return {
            timeUnixNano: `${event.TimestampMs}000000`,
            severityNumber: severity.Number,
            severityText: severity.Text,
            body: { stringValue: event.Message },
            attributes: attrs,
        };
    });

    return {
        resourceLogs: [
            {
                resource: { attributes: resourceAttributes },
                scopeLogs: [
                    {
                        scope: { name: '@memberjunction/mobile-app', version: first?.AppVersion ?? '0.0.0' },
                        logRecords,
                    },
                ],
            },
        ],
    };
}

/**
 * Formats a batch of redacted telemetry events into either `'json'` (Sentry/webhook
 * compatible) or `'otlp'` (OpenTelemetry `resourceLogs` JSON) payload form.
 */
export function FormatTelemetryPayload(
    events: readonly TelemetryEventRecord[],
    format: TelemetryPayloadFormat = 'json',
): Record<string, unknown> {
    if (format === 'otlp') {
        return formatOtlpPayload(events);
    }
    return {
        schemaVersion: '1.0',
        source: 'mj-mobile',
        events: events.map(toSentryCompatibleEvent),
    };
}

/**
 * Shared fault-isolated, ring-buffered HTTP telemetry transport reused by
 * {@link HttpTelemetrySink} and {@link MjApiTelemetrySink}.
 */
export class BufferedTelemetryTransport {
    private readonly endpointUrl: string | null;
    private readonly format: TelemetryPayloadFormat;
    private readonly headers: Readonly<Record<string, string>>;
    private readonly getDynamicHeaders?: () => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;
    private readonly timeoutMs: number;
    private readonly maxBufferSize: number;
    private readonly maxBreadcrumbs: number;
    private readonly maxRetries: number;
    private readonly retryBaseDelayMs: number;
    private readonly retryMaxDelayMs: number;
    private readonly appVersion?: string;
    private readonly platform?: string;
    private readonly environment?: string;
    private readonly fetchFn: TelemetryFetchFn | null;
    private readonly nowFn: () => number;

    private buffer: TelemetryEventRecord[] = [];
    private breadcrumbs: CrashBreadcrumb[] = [];
    private currentUser: RedactedTelemetryUser | null = null;
    private droppedCount = 0;
    private retryAttempt = 0;
    private sequence = 0;
    private inFlightFlush: Promise<TelemetryFlushResult> | null = null;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;

    public constructor(options: BufferedTelemetryTransportOptions) {
        this.endpointUrl = NormalizeTelemetryEndpoint(options.EndpointUrl);
        this.format = options.Format ?? 'json';
        this.headers = options.Headers ? { ...options.Headers } : {};
        this.getDynamicHeaders = options.GetDynamicHeaders;
        this.timeoutMs = Math.max(100, options.TimeoutMs ?? DEFAULT_TELEMETRY_TIMEOUT_MS);
        this.maxBufferSize = Math.max(1, options.MaxBufferSize ?? DEFAULT_TELEMETRY_MAX_BUFFER_SIZE);
        this.maxBreadcrumbs = Math.max(0, options.MaxBreadcrumbs ?? DEFAULT_TELEMETRY_MAX_BREADCRUMBS);
        this.maxRetries = Math.max(0, options.MaxRetries ?? DEFAULT_TELEMETRY_MAX_RETRIES);
        this.retryBaseDelayMs = Math.max(1, options.RetryBaseDelayMs ?? DEFAULT_TELEMETRY_RETRY_BASE_MS);
        this.retryMaxDelayMs = Math.max(this.retryBaseDelayMs, options.RetryMaxDelayMs ?? DEFAULT_TELEMETRY_RETRY_MAX_MS);
        this.appVersion = options.AppVersion;
        this.platform = options.Platform;
        this.environment = options.Environment;
        this.fetchFn = options.FetchFn ?? (typeof fetch === 'function' ? (url, init) => fetch(url, init) : null);
        this.nowFn = options.NowFn ?? (() => Date.now());
    }

    /** Returns `true` when an endpoint URL and fetch implementation are available. */
    public get IsEnabled(): boolean {
        return !this.disposed && this.endpointUrl !== null && this.fetchFn !== null;
    }

    /** Returns the resolved target URL (or `null` when disabled). */
    public GetEndpointUrl(): string | null {
        return this.endpointUrl;
    }

    /** Returns the number of events currently queued in the ring-buffer. */
    public GetBufferSize(): number {
        return this.buffer.length;
    }

    /** Returns the total number of events evicted due to ring-buffer overflow or exhausted retries. */
    public GetDroppedCount(): number {
        return this.droppedCount;
    }

    /** Returns the current consecutive retry attempt counter. */
    public GetRetryAttempt(): number {
        return this.retryAttempt;
    }

    /** Returns a copy of the currently buffered (already-redacted) events. */
    public PeekBuffer(): readonly TelemetryEventRecord[] {
        return this.buffer.slice();
    }

    /** Returns a copy of the currently buffered (already-redacted) breadcrumbs. */
    public PeekBreadcrumbs(): readonly CrashBreadcrumb[] {
        return this.breadcrumbs.slice();
    }

    /** Stores the redacted user identity (`Id` only; `Email`/`Name` stripped). */
    public SetUser(user: CrashTelemetryUser | null): void {
        this.currentUser = RedactUser(user);
    }

    /** Appends a redacted breadcrumb into the bounded breadcrumb ring-buffer. */
    public AddBreadcrumb(breadcrumb: CrashBreadcrumb): void {
        if (this.maxBreadcrumbs === 0) {
            return;
        }
        const redacted = RedactBreadcrumb({
            ...breadcrumb,
            TimestampMs: breadcrumb.TimestampMs ?? this.nowFn(),
        });
        if (this.breadcrumbs.length >= this.maxBreadcrumbs) {
            this.breadcrumbs.shift();
        }
        this.breadcrumbs.push(redacted);
    }

    /** Redacts and enqueues an exception event, then triggers a non-blocking flush. */
    public CaptureException(error: Error, context?: CrashContext): void {
        const redactedError = RedactError(error);
        const event = this.buildEvent('exception', redactedError.Message, 'error', context, redactedError);
        this.enqueue(event);
    }

    /** Redacts and enqueues a diagnostic message event, then triggers a non-blocking flush. */
    public CaptureMessage(message: string, severity: CrashSeverity = 'info', context?: CrashContext): void {
        const event = this.buildEvent('message', RedactString(message), severity, context);
        this.enqueue(event);
    }

    /**
     * Flushes all queued events in FIFO order. Coalesces concurrent flush calls so only
     * one network request is active at a time. Never throws.
     */
    public async Flush(): Promise<TelemetryFlushResult> {
        if (!this.IsEnabled) {
            return { Sent: 0, Failed: 0, Dropped: 0, Remaining: this.buffer.length };
        }
        if (this.inFlightFlush) {
            return this.inFlightFlush;
        }
        this.clearRetryTimer();
        this.inFlightFlush = this.drainBuffer().finally(() => {
            this.inFlightFlush = null;
        });
        return this.inFlightFlush;
    }

    /** Cancels any scheduled retry timer and prevents further network sends. */
    public Dispose(): void {
        this.disposed = true;
        this.clearRetryTimer();
    }

    private buildEvent(
        kind: TelemetryEventKind,
        message: string,
        severity: CrashSeverity,
        context?: CrashContext,
        exception?: RedactedTelemetryError,
    ): TelemetryEventRecord {
        this.sequence += 1;
        const timestampMs = this.nowFn();
        return {
            EventId: generateEventId(timestampMs, this.sequence),
            SchemaVersion: '1.0',
            Kind: kind,
            TimestampMs: timestampMs,
            TimestampIso: new Date(timestampMs).toISOString(),
            Severity: severity,
            Source: 'mj-mobile',
            Message: message,
            ...(exception ? { Exception: exception } : {}),
            ...(context ? { Context: RedactContext(context) } : {}),
            User: this.currentUser,
            Breadcrumbs: this.breadcrumbs.slice(),
            ...(this.appVersion ? { AppVersion: this.appVersion } : {}),
            ...(this.platform ? { Platform: this.platform } : {}),
            ...(this.environment ? { Environment: this.environment } : {}),
        };
    }

    private enqueue(event: TelemetryEventRecord): void {
        if (this.buffer.length >= this.maxBufferSize) {
            this.buffer.shift();
            this.droppedCount += 1;
        }
        this.buffer.push(event);
        if (this.IsEnabled && !this.retryTimer) {
            // Non-blocking flush: swallow any unexpected rejection so telemetry never crashes the app.
            void this.Flush().catch(() => undefined);
        }
    }

    private async drainBuffer(): Promise<TelemetryFlushResult> {
        let sent = 0;
        let failed = 0;
        let dropped = 0;

        while (!this.disposed && this.buffer.length > 0) {
            const batch = this.buffer.slice();
            const outcome = await this.sendBatch(batch);

            if (outcome === 'ok') {
                this.removeEventsById(batch);
                sent += batch.length;
                this.retryAttempt = 0;
                continue;
            }

            if (outcome === 'drop') {
                const removed = this.removeEventsById(batch);
                dropped += removed;
                this.droppedCount += removed;
                this.retryAttempt = 0;
                continue;
            }

            // Retryable failure: increment retry counter and either schedule backoff or drop.
            failed += batch.length;
            this.retryAttempt += 1;
            if (this.retryAttempt > this.maxRetries) {
                const removed = this.removeEventsById(batch);
                dropped += removed;
                this.droppedCount += removed;
                this.retryAttempt = 0;
                break;
            }
            this.scheduleRetry();
            break;
        }

        return { Sent: sent, Failed: failed, Dropped: dropped, Remaining: this.buffer.length };
    }

    /**
     * Removes only the specific events from `batch` (by `EventId`) that are still present in
     * the ring buffer. Prevents deleting newer events when concurrent enqueues shift the buffer
     * during an in-flight network send.
     */
    private removeEventsById(batch: readonly TelemetryEventRecord[]): number {
        if (batch.length === 0 || this.buffer.length === 0) {
            return 0;
        }
        const ids = new Set<string>(batch.map((event) => event.EventId));
        let writeIdx = 0;
        let removed = 0;
        for (let i = 0; i < this.buffer.length; i++) {
            const entry = this.buffer[i];
            if (ids.has(entry.EventId)) {
                removed += 1;
            } else {
                this.buffer[writeIdx] = entry;
                writeIdx += 1;
            }
        }
        this.buffer.length = writeIdx;
        return removed;
    }

    private async sendBatch(batch: readonly TelemetryEventRecord[]): Promise<'ok' | 'retry' | 'drop'> {
        if (!this.endpointUrl || !this.fetchFn) {
            return 'drop';
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
            const dynamicHeaders = this.getDynamicHeaders ? await this.safeReadDynamicHeaders() : {};
            const body = JSON.stringify(FormatTelemetryPayload(batch, this.format));
            const response = await this.fetchFn(this.endpointUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...this.headers,
                    ...dynamicHeaders,
                },
                body,
                signal: controller.signal,
            });
            if (response.ok) {
                return 'ok';
            }
            return IsRetryableHttpStatus(response.status) ? 'retry' : 'drop';
        } catch {
            return 'retry';
        } finally {
            clearTimeout(timer);
        }
    }

    private async safeReadDynamicHeaders(): Promise<Readonly<Record<string, string>>> {
        if (!this.getDynamicHeaders) {
            return {};
        }
        try {
            return (await this.getDynamicHeaders()) ?? {};
        } catch {
            return {};
        }
    }

    private scheduleRetry(): void {
        if (this.disposed || this.retryTimer) {
            return;
        }
        const delayMs = ComputeRetryBackoffMs(this.retryAttempt, this.retryBaseDelayMs, this.retryMaxDelayMs);
        const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
            this.retryTimer = null;
            if (!this.disposed && this.buffer.length > 0) {
                void this.Flush().catch(() => undefined);
            }
        }, delayMs);
        const maybeUnref = Reflect.get(Object(timer), 'unref') as (() => void) | undefined;
        if (typeof maybeUnref === 'function') {
            maybeUnref.call(timer);
        }
        this.retryTimer = timer;
    }

    private clearRetryTimer(): void {
        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
        }
    }
}
