/**
 * Per-Actor Egress Quota Tracker & Circuit Breaker.
 *
 * Tracks sliding-window outbound traffic per Substrate Actor:
 *   - requests/min (60s sliding window)
 *   - requests/day (24h sliding window)
 *   - upload bytes/hr & per-request upload burst cap (strictly tighter than download)
 *   - download bytes/hr
 *   - unique new domains/hr (catches DGA & recon scanning)
 *   - active concurrent outbound connections
 *
 * Breaches transition cleanly from `allow` -> `throttle_429` -> `quarantine_egress`,
 * suspending outbound egress WITHOUT destroying the actor's disk/workspace/computer state.
 */

import {
    EgressQuotaPolicy,
    NormalizeEgressHostname,
} from '@memberjunction/ai-core-plus';

const ONE_MINUTE_MS = 60 * 1000; // 60-second sliding window for req/min rate limit
const ONE_HOUR_MS = 60 * 60 * 1000; // 1-hour sliding window for byte & unique-domain caps
const ONE_DAY_MS = 24 * 60 * 60 * 1000; // 24-hour sliding window for daily request cap
const DEFAULT_RETRY_AFTER_SECONDS = 60; // default HTTP 429 Retry-After backoff in seconds

/** Decision returned by quota evaluation and `EgressQuotaTracker.RecordAndEvaluate`. */
export type EgressQuotaDecision = 'allow' | 'throttle_429' | 'quarantine_egress';

/** Circuit-breaker lifecycle state for an actor's egress channel. */
export type ActorEgressCircuitState = 'active' | 'throttled' | 'quarantined';

/** Single outbound egress traffic sample recorded against an actor. */
export interface EgressQuotaRequestSample {
    ActorId: string;
    DestinationHost: string;
    UploadBytes: number;
    DownloadBytes: number;
    /** Optional epoch ms timestamp (defaults to tracker clock). */
    TimestampMs?: number;
}

/** Point-in-time sliding-window utilization snapshot for one actor. */
export interface ActorQuotaSnapshot {
    ActorId: string;
    CircuitState: ActorEgressCircuitState;
    QuarantineReason?: string;
    QuarantinedAtISO?: string;
    RequestsLastMinute: number;
    RequestsLastDay: number;
    UploadBytesLastHour: number;
    DownloadBytesLastHour: number;
    UniqueNewDomainsLastHour: number;
    ActiveConnections: number;
    /** Preserves computer/disk state when quarantined (always true for egress-only circuit breaker). */
    ComputerStatePreserved: boolean;
}

/** Result of evaluating a request sample against `EgressQuotaPolicy`. */
export interface EgressQuotaEvaluationResult {
    Decision: EgressQuotaDecision;
    Allowed: boolean;
    HttpStatus: 200 | 429 | 403;
    RetryAfterSeconds?: number;
    BreachedDimension?:
        | 'already_quarantined'
        | 'requests_per_minute'
        | 'requests_per_day'
        | 'upload_bytes_per_request'
        | 'upload_bytes_per_hour'
        | 'download_bytes_per_hour'
        | 'unique_new_domains_per_hour'
        | 'concurrent_connections';
    Reason: string;
    Snapshot: ActorQuotaSnapshot;
}

/** Audit record emitted when an operator releases a quarantined actor. */
export interface QuarantineReleaseRecord {
    ActorId: string;
    OperatorId: string;
    Reason: string;
    ReleasedAtISO: string;
    PreviousQuarantineReason?: string;
}

interface InternalRequestEvent {
    TimestampMs: number;
    Host: string;
    UploadBytes: number;
    DownloadBytes: number;
}

interface InternalActorState {
    ActorId: string;
    CircuitState: ActorEgressCircuitState;
    QuarantineReason?: string;
    QuarantinedAtMs?: number;
    Events: InternalRequestEvent[];
    FirstSeenDomainMs: Map<string, number>;
    ActiveConnections: number;
}

/**
 * Pure quota evaluator over an `ActorQuotaSnapshot` + prospective request + `EgressQuotaPolicy`.
 * Ideal for stateless checks, Admin UI simulator previews, and deterministic testing.
 */
export function EvaluateEgressQuota(
    snapshot: ActorQuotaSnapshot,
    request: Pick<EgressQuotaRequestSample, 'DestinationHost' | 'UploadBytes' | 'DownloadBytes'> & {
        IsNewDomain?: boolean;
    },
    policy: EgressQuotaPolicy,
): EgressQuotaEvaluationResult {
    if (snapshot.CircuitState === 'quarantined') {
        return {
            Decision: 'quarantine_egress',
            Allowed: false,
            HttpStatus: 403,
            BreachedDimension: 'already_quarantined',
            Reason:
                snapshot.QuarantineReason ??
                `Actor "${snapshot.ActorId}" egress is quarantined (computer state preserved; awaiting operator release).`,
            Snapshot: snapshot,
        };
    }

    const uploadBytes = Math.max(0, request.UploadBytes);
    const downloadBytes = Math.max(0, request.DownloadBytes);

    // 1. Hard single-request upload burst check (immediate exfiltration guard)
    if (uploadBytes > policy.MaxUploadBytesPerRequest) {
        const action = policy.OnHardLimitExceeded;
        return buildBreachResult(
            action,
            'upload_bytes_per_request',
            `Single-request upload (${uploadBytes} B) exceeded cap (${policy.MaxUploadBytesPerRequest} B) — possible data exfiltration burst.`,
            snapshot,
        );
    }

    // 2. Hard hourly upload ceiling (intentionally tighter than download)
    if (snapshot.UploadBytesLastHour + uploadBytes > policy.MaxUploadBytesPerHour) {
        const action = policy.OnHardLimitExceeded;
        return buildBreachResult(
            action,
            'upload_bytes_per_hour',
            `Hourly upload total (${snapshot.UploadBytesLastHour + uploadBytes} B) exceeded cap (${policy.MaxUploadBytesPerHour} B).`,
            snapshot,
        );
    }

    // 3. Hard unique-new-domains/hr ceiling (reconnaissance / DGA scanning guard)
    const projectedNewDomains = snapshot.UniqueNewDomainsLastHour + (request.IsNewDomain ? 1 : 0);
    if (projectedNewDomains > policy.MaxUniqueNewDomainsPerHour) {
        const action = policy.OnHardLimitExceeded;
        return buildBreachResult(
            action,
            'unique_new_domains_per_hour',
            `Unique new domains/hour (${projectedNewDomains}) exceeded cap (${policy.MaxUniqueNewDomainsPerHour}).`,
            snapshot,
        );
    }

    // 4. Hard daily request ceiling
    if (snapshot.RequestsLastDay + 1 > policy.RequestsPerDay) {
        const action = policy.OnHardLimitExceeded;
        return buildBreachResult(
            action,
            'requests_per_day',
            `Daily request count (${snapshot.RequestsLastDay + 1}) exceeded cap (${policy.RequestsPerDay}).`,
            snapshot,
        );
    }

    // 5. Soft hourly download ceiling -> 429 throttle
    if (snapshot.DownloadBytesLastHour + downloadBytes > policy.MaxDownloadBytesPerHour) {
        return buildBreachResult(
            policy.OnSoftLimitExceeded,
            'download_bytes_per_hour',
            `Hourly download total (${snapshot.DownloadBytesLastHour + downloadBytes} B) exceeded cap (${policy.MaxDownloadBytesPerHour} B).`,
            snapshot,
        );
    }

    // 6. Soft per-minute rate limit -> 429 throttle
    if (snapshot.RequestsLastMinute + 1 > policy.RequestsPerMinute) {
        return buildBreachResult(
            policy.OnSoftLimitExceeded,
            'requests_per_minute',
            `Per-minute request rate (${snapshot.RequestsLastMinute + 1}) exceeded cap (${policy.RequestsPerMinute}/min).`,
            snapshot,
        );
    }

    // 7. Concurrent connections ceiling -> 429 throttle
    if (snapshot.ActiveConnections > policy.MaxConcurrentConnections) {
        return buildBreachResult(
            policy.OnSoftLimitExceeded,
            'concurrent_connections',
            `Concurrent connections (${snapshot.ActiveConnections}) exceeded cap (${policy.MaxConcurrentConnections}).`,
            snapshot,
        );
    }

    return {
        Decision: 'allow',
        Allowed: true,
        HttpStatus: 200,
        Reason: 'Within per-actor egress quota limits.',
        Snapshot: snapshot,
    };
}

/** Stateful per-actor sliding-window egress quota tracker with circuit-breaker management. */
export class EgressQuotaTracker {
    private readonly actors = new Map<string, InternalActorState>();
    private readonly releaseHistory: QuarantineReleaseRecord[] = [];
    private readonly clock: () => number;

    public constructor(options?: { Clock?: () => number }) {
        this.clock = options?.Clock ?? (() => Date.now());
    }

    /** Evaluates and (if permitted) records an outbound request against the actor's sliding windows. */
    public RecordAndEvaluate(
        sample: EgressQuotaRequestSample,
        policy: EgressQuotaPolicy,
    ): EgressQuotaEvaluationResult {
        const nowMs = sample.TimestampMs ?? this.clock();
        const host = NormalizeEgressHostname(sample.DestinationHost) ?? sample.DestinationHost.trim().toLowerCase();
        const state = this.getOrCreateActor(sample.ActorId);
        this.pruneExpiredEvents(state, nowMs);

        const isNewDomain = !state.FirstSeenDomainMs.has(host);
        const preSnapshot = this.buildSnapshot(state, nowMs);
        const evalResult = EvaluateEgressQuota(
            preSnapshot,
            {
                DestinationHost: host,
                UploadBytes: sample.UploadBytes,
                DownloadBytes: sample.DownloadBytes,
                IsNewDomain: isNewDomain,
            },
            policy,
        );

        if (evalResult.Decision === 'quarantine_egress') {
            if (state.CircuitState !== 'quarantined') {
                state.CircuitState = 'quarantined';
                state.QuarantineReason = evalResult.Reason;
                state.QuarantinedAtMs = nowMs;
            }
            return {
                ...evalResult,
                Snapshot: this.buildSnapshot(state, nowMs),
            };
        }

        if (evalResult.Decision === 'throttle_429') {
            state.CircuitState = 'throttled';
            return {
                ...evalResult,
                Snapshot: this.buildSnapshot(state, nowMs),
            };
        }

        // Allowed: record traffic into sliding windows
        state.CircuitState = 'active';
        state.Events.push({
            TimestampMs: nowMs,
            Host: host,
            UploadBytes: Math.max(0, sample.UploadBytes),
            DownloadBytes: Math.max(0, sample.DownloadBytes),
        });
        if (isNewDomain) {
            state.FirstSeenDomainMs.set(host, nowMs);
        }

        return {
            ...evalResult,
            Snapshot: this.buildSnapshot(state, nowMs),
        };
    }

    /** Acquires a concurrent egress connection slot for an actor, enforcing `MaxConcurrentConnections`. */
    public AcquireConnection(actorId: string, policy: EgressQuotaPolicy): EgressQuotaEvaluationResult {
        const nowMs = this.clock();
        const state = this.getOrCreateActor(actorId);
        this.pruneExpiredEvents(state, nowMs);

        if (state.CircuitState === 'quarantined') {
            const snap = this.buildSnapshot(state, nowMs);
            return {
                Decision: 'quarantine_egress',
                Allowed: false,
                HttpStatus: 403,
                BreachedDimension: 'already_quarantined',
                Reason: state.QuarantineReason ?? `Actor "${actorId}" egress is quarantined.`,
                Snapshot: snap,
            };
        }

        if (state.ActiveConnections + 1 > policy.MaxConcurrentConnections) {
            state.CircuitState = 'throttled';
            const snap = this.buildSnapshot(state, nowMs);
            return buildBreachResult(
                policy.OnSoftLimitExceeded,
                'concurrent_connections',
                `Concurrent connections (${state.ActiveConnections + 1}) would exceed cap (${policy.MaxConcurrentConnections}).`,
                snap,
            );
        }

        state.ActiveConnections += 1;
        return {
            Decision: 'allow',
            Allowed: true,
            HttpStatus: 200,
            Reason: 'Connection slot acquired.',
            Snapshot: this.buildSnapshot(state, nowMs),
        };
    }

    /** Releases a previously acquired concurrent egress connection slot. */
    public ReleaseConnection(actorId: string): void {
        const state = this.actors.get(actorId);
        if (state && state.ActiveConnections > 0) {
            state.ActiveConnections -= 1;
        }
    }

    /** Externally quarantines an actor's egress (e.g. from collusion detector or small-model auditor). */
    public QuarantineActor(actorId: string, reason: string, nowMs?: number): ActorQuotaSnapshot {
        const ts = nowMs ?? this.clock();
        const state = this.getOrCreateActor(actorId);
        state.CircuitState = 'quarantined';
        state.QuarantineReason = reason;
        state.QuarantinedAtMs = ts;
        return this.buildSnapshot(state, ts);
    }

    /**
     * Releases a quarantined actor after operator review, optionally resetting its sliding counters
     * so legitimate work can resume without destroying the actor's disk/workspace state.
     */
    public ReleaseQuarantine(
        actorId: string,
        operatorId: string,
        reason: string,
        options?: { ResetWindowCounters?: boolean; NowMs?: number },
    ): QuarantineReleaseRecord {
        const ts = options?.NowMs ?? this.clock();
        const state = this.getOrCreateActor(actorId);
        const previousReason = state.QuarantineReason;

        state.CircuitState = 'active';
        state.QuarantineReason = undefined;
        state.QuarantinedAtMs = undefined;

        if (options?.ResetWindowCounters) {
            state.Events = [];
            state.FirstSeenDomainMs.clear();
        }

        const record: QuarantineReleaseRecord = {
            ActorId: actorId,
            OperatorId: operatorId,
            Reason: reason,
            ReleasedAtISO: new Date(ts).toISOString(),
            PreviousQuarantineReason: previousReason,
        };
        this.releaseHistory.push(record);
        return record;
    }

    /** Returns the current sliding-window snapshot for one actor. */
    public GetActorTelemetry(actorId: string, nowMs?: number): ActorQuotaSnapshot {
        const ts = nowMs ?? this.clock();
        const state = this.getOrCreateActor(actorId);
        this.pruneExpiredEvents(state, ts);
        return this.buildSnapshot(state, ts);
    }

    /** Returns snapshots for all tracked actors across the fleet. */
    public GetFleetTelemetry(nowMs?: number): ActorQuotaSnapshot[] {
        const ts = nowMs ?? this.clock();
        const out: ActorQuotaSnapshot[] = [];
        for (const state of this.actors.values()) {
            this.pruneExpiredEvents(state, ts);
            out.push(this.buildSnapshot(state, ts));
        }
        return out;
    }

    /** Returns immutable copy of operator quarantine release audit records. */
    public GetReleaseHistory(): QuarantineReleaseRecord[] {
        return this.releaseHistory.map((r) => ({ ...r }));
    }

    private getOrCreateActor(actorId: string): InternalActorState {
        let state = this.actors.get(actorId);
        if (!state) {
            state = {
                ActorId: actorId,
                CircuitState: 'active',
                Events: [],
                FirstSeenDomainMs: new Map<string, number>(),
                ActiveConnections: 0,
            };
            this.actors.set(actorId, state);
        }
        return state;
    }

    private pruneExpiredEvents(state: InternalActorState, nowMs: number): void {
        const dayCutoff = nowMs - ONE_DAY_MS;
        if (state.Events.length > 0) {
            state.Events = state.Events.filter((e) => e.TimestampMs > dayCutoff);
        }
        const hourCutoff = nowMs - ONE_HOUR_MS;
        for (const [domain, seenMs] of state.FirstSeenDomainMs.entries()) {
            if (seenMs <= hourCutoff) {
                state.FirstSeenDomainMs.delete(domain);
            }
        }
    }

    private buildSnapshot(state: InternalActorState, nowMs: number): ActorQuotaSnapshot {
        const minCutoff = nowMs - ONE_MINUTE_MS;
        const hourCutoff = nowMs - ONE_HOUR_MS;

        let reqMin = 0;
        let uploadHour = 0;
        let downloadHour = 0;

        for (const ev of state.Events) {
            if (ev.TimestampMs > minCutoff) {
                reqMin += 1;
            }
            if (ev.TimestampMs > hourCutoff) {
                uploadHour += ev.UploadBytes;
                downloadHour += ev.DownloadBytes;
            }
        }

        return {
            ActorId: state.ActorId,
            CircuitState: state.CircuitState,
            QuarantineReason: state.QuarantineReason,
            QuarantinedAtISO: state.QuarantinedAtMs ? new Date(state.QuarantinedAtMs).toISOString() : undefined,
            RequestsLastMinute: reqMin,
            RequestsLastDay: state.Events.length,
            UploadBytesLastHour: uploadHour,
            DownloadBytesLastHour: downloadHour,
            UniqueNewDomainsLastHour: state.FirstSeenDomainMs.size,
            ActiveConnections: state.ActiveConnections,
            ComputerStatePreserved: true,
        };
    }
}

function buildBreachResult(
    action: EgressQuotaDecision,
    dimension: EgressQuotaEvaluationResult['BreachedDimension'],
    reason: string,
    snapshot: ActorQuotaSnapshot,
): EgressQuotaEvaluationResult {
    if (action === 'quarantine_egress') {
        return {
            Decision: 'quarantine_egress',
            Allowed: false,
            HttpStatus: 403,
            BreachedDimension: dimension,
            Reason: `${reason} Circuit breaker engaged: quarantine_egress (computer state preserved).`,
            Snapshot: {
                ...snapshot,
                CircuitState: 'quarantined',
                QuarantineReason: reason,
            },
        };
    }

    return {
        Decision: 'throttle_429',
        Allowed: false,
        HttpStatus: 429,
        RetryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
        BreachedDimension: dimension,
        Reason: `${reason} Throttled with HTTP 429.`,
        Snapshot: {
            ...snapshot,
            CircuitState: 'throttled',
        },
    };
}
