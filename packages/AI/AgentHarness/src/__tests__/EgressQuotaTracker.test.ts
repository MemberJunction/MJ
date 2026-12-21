import { describe, expect, it } from 'vitest';
import { EgressQuotaPolicy } from '@memberjunction/ai-core-plus';
import { EgressQuotaTracker, EvaluateEgressQuota } from '../egress/EgressQuotaTracker.js';

function makeStrictPolicy(overrides?: Partial<EgressQuotaPolicy>): EgressQuotaPolicy {
    return {
        RequestsPerMinute: 3,
        RequestsPerDay: 10,
        MaxUploadBytesPerHour: 10_000, // strict 10 KB upload cap
        MaxDownloadBytesPerHour: 100_000, // 10x larger download allowance
        MaxUploadBytesPerRequest: 4_000, // 4 KB burst cap
        MaxUniqueNewDomainsPerHour: 3,
        MaxConcurrentConnections: 2,
        OnSoftLimitExceeded: 'throttle_429',
        OnHardLimitExceeded: 'quarantine_egress',
        ...(overrides ?? {}),
    };
}

describe('EgressQuotaTracker & EvaluateEgressQuota', () => {
    it('throttles with HTTP 429 on per-minute rate limit and recovers once the 60s window slides', () => {
        let now = 1_700_000_000_000;
        const tracker = new EgressQuotaTracker({ Clock: () => now });
        const policy = makeStrictPolicy({ RequestsPerMinute: 2, RequestsPerDay: 20 });

        expect(tracker.RecordAndEvaluate({ ActorId: 'a1', DestinationHost: 'api.github.com', UploadBytes: 100, DownloadBytes: 500 }, policy).Allowed).toBe(true);
        expect(tracker.RecordAndEvaluate({ ActorId: 'a1', DestinationHost: 'api.github.com', UploadBytes: 100, DownloadBytes: 500 }, policy).Allowed).toBe(true);

        const third = tracker.RecordAndEvaluate({ ActorId: 'a1', DestinationHost: 'api.github.com', UploadBytes: 100, DownloadBytes: 500 }, policy);
        expect(third.Allowed).toBe(false);
        expect(third.Decision).toBe('throttle_429');
        expect(third.HttpStatus).toBe(429);
        expect(third.RetryAfterSeconds).toBeGreaterThan(0);
        expect(third.BreachedDimension).toBe('requests_per_minute');
        expect(third.Snapshot.CircuitState).toBe('throttled');

        // Advance past 60s sliding window -> allowed again
        now += 61_000;
        const afterSlide = tracker.RecordAndEvaluate({ ActorId: 'a1', DestinationHost: 'api.github.com', UploadBytes: 100, DownloadBytes: 500 }, policy);
        expect(afterSlide.Allowed).toBe(true);
        expect(afterSlide.Snapshot.CircuitState).toBe('active');
    });

    it('enforces asymmetric upload vs download caps and triggers quarantine_egress on upload exfil burst while preserving computer state', () => {
        const tracker = new EgressQuotaTracker({ Clock: () => 1_700_000_000_000 });
        const policy = makeStrictPolicy();

        // Large legitimate download (50 KB) succeeds while upload cap is only 10 KB
        const dl = tracker.RecordAndEvaluate({
            ActorId: 'actor-cos',
            DestinationHost: 'registry.npmjs.org',
            UploadBytes: 256,
            DownloadBytes: 50_000,
        }, policy);
        expect(dl.Allowed).toBe(true);

        // Single-request upload burst > MaxUploadBytesPerRequest (4 KB) immediately quarantines egress
        const burst = tracker.RecordAndEvaluate({
            ActorId: 'actor-cos',
            DestinationHost: 'api.external.example',
            UploadBytes: 4_500,
            DownloadBytes: 100,
        }, policy);
        expect(burst.Allowed).toBe(false);
        expect(burst.Decision).toBe('quarantine_egress');
        expect(burst.HttpStatus).toBe(403);
        expect(burst.BreachedDimension).toBe('upload_bytes_per_request');
        expect(burst.Snapshot.CircuitState).toBe('quarantined');
        expect(burst.Snapshot.ComputerStatePreserved).toBe(true);

        // Subsequent benign requests remain blocked until explicit operator release
        const blockedFollowUp = tracker.RecordAndEvaluate({
            ActorId: 'actor-cos',
            DestinationHost: 'registry.npmjs.org',
            UploadBytes: 10,
            DownloadBytes: 10,
        }, policy);
        expect(blockedFollowUp.Allowed).toBe(false);
        expect(blockedFollowUp.BreachedDimension).toBe('already_quarantined');

        // Operator releases quarantine with audit record -> resumes cleanly
        const release = tracker.ReleaseQuarantine('actor-cos', 'demo.admin@example.com', 'Verified false alarm after review', {
            ResetWindowCounters: true,
        });
        expect(release.OperatorId).toBe('demo.admin@example.com');
        expect(release.PreviousQuarantineReason).toContain('exfiltration');

        const resumed = tracker.RecordAndEvaluate({
            ActorId: 'actor-cos',
            DestinationHost: 'registry.npmjs.org',
            UploadBytes: 100,
            DownloadBytes: 500,
        }, policy);
        expect(resumed.Allowed).toBe(true);
        expect(resumed.Snapshot.CircuitState).toBe('active');
    });

    it('triggers quarantine_egress on cumulative hourly upload cap and unique-new-domains/hr recon scanning', () => {
        const now = 1_700_000_000_000;
        const tracker = new EgressQuotaTracker({ Clock: () => now });
        const policy = makeStrictPolicy({ RequestsPerMinute: 50, RequestsPerDay: 100, MaxUploadBytesPerHour: 6_000, MaxUploadBytesPerRequest: 3_500 });

        // Actor 1: cumulative upload 3000 + 3000 ok, then +500 breaches 6000/hr
        expect(tracker.RecordAndEvaluate({ ActorId: 'exfil-1', DestinationHost: 'a.example.com', UploadBytes: 3_000, DownloadBytes: 0 }, policy).Allowed).toBe(true);
        expect(tracker.RecordAndEvaluate({ ActorId: 'exfil-1', DestinationHost: 'a.example.com', UploadBytes: 3_000, DownloadBytes: 0 }, policy).Allowed).toBe(true);
        const thirdUpload = tracker.RecordAndEvaluate({ ActorId: 'exfil-1', DestinationHost: 'a.example.com', UploadBytes: 500, DownloadBytes: 0 }, policy);
        expect(thirdUpload.Decision).toBe('quarantine_egress');
        expect(thirdUpload.BreachedDimension).toBe('upload_bytes_per_hour');

        // Actor 2: scanning 4 unique new domains within 1 hour breaches MaxUniqueNewDomainsPerHour=3
        expect(tracker.RecordAndEvaluate({ ActorId: 'recon-1', DestinationHost: 'd1.example.com', UploadBytes: 10, DownloadBytes: 10 }, policy).Allowed).toBe(true);
        expect(tracker.RecordAndEvaluate({ ActorId: 'recon-1', DestinationHost: 'd2.example.com', UploadBytes: 10, DownloadBytes: 10 }, policy).Allowed).toBe(true);
        expect(tracker.RecordAndEvaluate({ ActorId: 'recon-1', DestinationHost: 'd3.example.com', UploadBytes: 10, DownloadBytes: 10 }, policy).Allowed).toBe(true);
        // Repeating an already-seen domain is allowed
        expect(tracker.RecordAndEvaluate({ ActorId: 'recon-1', DestinationHost: 'd2.example.com', UploadBytes: 10, DownloadBytes: 10 }, policy).Allowed).toBe(true);
        // 4th brand new domain triggers quarantine
        const fourthNewDomain = tracker.RecordAndEvaluate({ ActorId: 'recon-1', DestinationHost: 'd4.example.com', UploadBytes: 10, DownloadBytes: 10 }, policy);
        expect(fourthNewDomain.Decision).toBe('quarantine_egress');
        expect(fourthNewDomain.BreachedDimension).toBe('unique_new_domains_per_hour');
    });

    it('enforces concurrent connection caps and releases slots cleanly', () => {
        const tracker = new EgressQuotaTracker();
        const policy = makeStrictPolicy({ MaxConcurrentConnections: 2 });

        expect(tracker.AcquireConnection('a-conn', policy).Allowed).toBe(true);
        expect(tracker.AcquireConnection('a-conn', policy).Allowed).toBe(true);
        const third = tracker.AcquireConnection('a-conn', policy);
        expect(third.Allowed).toBe(false);
        expect(third.Decision).toBe('throttle_429');
        expect(third.BreachedDimension).toBe('concurrent_connections');

        tracker.ReleaseConnection('a-conn');
        expect(tracker.AcquireConnection('a-conn', policy).Allowed).toBe(true);
    });

    it('supports pure stateless evaluation via EvaluateEgressQuota', () => {
        const policy = makeStrictPolicy({ RequestsPerDay: 5 });
        const result = EvaluateEgressQuota(
            {
                ActorId: 'stateless',
                CircuitState: 'active',
                RequestsLastMinute: 1,
                RequestsLastDay: 5,
                UploadBytesLastHour: 0,
                DownloadBytesLastHour: 0,
                UniqueNewDomainsLastHour: 1,
                ActiveConnections: 0,
                ComputerStatePreserved: true,
            },
            { DestinationHost: 'api.github.com', UploadBytes: 10, DownloadBytes: 10 },
            policy,
        );
        expect(result.Decision).toBe('quarantine_egress');
        expect(result.BreachedDimension).toBe('requests_per_day');
    });
});
