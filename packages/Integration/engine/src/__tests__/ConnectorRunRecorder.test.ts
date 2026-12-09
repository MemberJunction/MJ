import { describe, it, expect } from 'vitest';
import {
    ClassifyFailureCause,
    ConnectorRunRecorder,
    type ConnectorObjectOutcome,
} from '../ConnectorRunRecorder.js';

function objectOutcome(overrides: Partial<ConnectorObjectOutcome> = {}): ConnectorObjectOutcome {
    return {
        ObjectName: 'contacts',
        ObjectID: 'obj-1',
        Mode: 'Full',
        Direction: 'Pull',
        DurationMs: 100,
        RecordsCreated: 0,
        RecordsUpdated: 0,
        RecordsDeleted: 0,
        RecordsSkipped: 0,
        RecordsErrored: 0,
        Incomplete: false,
        ErrorCodes: [],
        ...overrides,
    };
}

describe('ClassifyFailureCause', () => {
    it('maps HTTP 401 and 403 to credential, whatever the error code', () => {
        expect(ClassifyFailureCause('CONNECTOR_ERROR', 401)).toBe('credential');
        expect(ClassifyFailureCause('UNKNOWN_ERROR', 403)).toBe('credential');
    });

    it('maps HTTP 5xx and network timeouts to vendor', () => {
        expect(ClassifyFailureCause('CONNECTOR_ERROR', 503)).toBe('vendor');
        expect(ClassifyFailureCause('NETWORK_TIMEOUT')).toBe('vendor');
    });

    it('maps a rate limit that reached the engine as an error to connector', () => {
        expect(ClassifyFailureCause('RATE_LIMIT_EXCEEDED')).toBe('connector');
        expect(ClassifyFailureCause('UNKNOWN_ERROR', 429)).toBe('connector');
    });

    it('maps configuration codes to configuration', () => {
        expect(ClassifyFailureCause('CONFIGURATION_ERROR')).toBe('configuration');
        expect(ClassifyFailureCause('WATERMARK_INVALID')).toBe('configuration');
    });

    it('maps database codes to platform', () => {
        expect(ClassifyFailureCause('DATABASE_ERROR')).toBe('platform');
        expect(ClassifyFailureCause('FK_CONSTRAINT_VIOLATION')).toBe('platform');
        expect(ClassifyFailureCause('DUPLICATE_KEY')).toBe('platform');
        expect(ClassifyFailureCause('WRITE_VERIFICATION_ERROR')).toBe('platform');
    });

    it('maps connector and transform codes to connector', () => {
        expect(ClassifyFailureCause('CONNECTOR_ERROR')).toBe('connector');
        expect(ClassifyFailureCause('TRANSFORM_ERROR')).toBe('connector');
    });

    it('maps codes with no clear owner to unknown', () => {
        expect(ClassifyFailureCause('UNKNOWN_ERROR')).toBe('unknown');
        expect(ClassifyFailureCause('VALIDATION_ERROR')).toBe('unknown');
        expect(ClassifyFailureCause('MATCH_RESOLUTION_ERROR')).toBe('unknown');
    });
});

describe('ConnectorRunRecorder', () => {
    it('gives an empty summary when nothing was recorded', () => {
        const summary = new ConnectorRunRecorder().BuildSummary();
        expect(summary.Http.Calls).toBe(0);
        expect(summary.Http.StatusCodes).toEqual({});
        expect(summary.Http.ResponseTimeP50Ms).toBeNull();
        expect(summary.Http.ResponseTimeP95Ms).toBeNull();
        expect(summary.Objects).toEqual([]);
        expect(summary.FailureCause).toBeNull();
        expect(summary.Drift).toEqual([]);
    });

    it('counts HTTP calls, status codes, retries and rate-limit hits', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordHTTPCall({ Status: 200, DurationMs: 100 });
        recorder.RecordHTTPCall({ Status: 200, DurationMs: 120, IsRetry: true });
        recorder.RecordHTTPCall({ Status: 429, DurationMs: 30, RetryAfterSeen: true });
        recorder.RecordHTTPCall({ Status: 401, DurationMs: 20 });

        const http = recorder.BuildSummary().Http;
        expect(http.Calls).toBe(4);
        expect(http.StatusCodes).toEqual({ '200': 2, '401': 1, '429': 1 });
        expect(http.Retries).toBe(1);
        expect(http.RateLimitHits).toBe(1);
        expect(http.RetryAfterSeen).toBe(1);
        expect(http.AuthFailures).toBe(1);
    });

    it('computes the response time p50 and p95 with the nearest-rank method', () => {
        const recorder = new ConnectorRunRecorder();
        for (let ms = 100; ms >= 1; ms--) {
            recorder.RecordHTTPCall({ Status: 200, DurationMs: ms });
        }
        const http = recorder.BuildSummary().Http;
        expect(http.ResponseTimeP50Ms).toBe(50);
        expect(http.ResponseTimeP95Ms).toBe(95);
    });

    it('keeps one entry for each object and adds the cause of its first error', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordObjectOutcome(objectOutcome({ ObjectID: 'a', RecordsCreated: 5 }));
        recorder.RecordObjectOutcome(objectOutcome({
            ObjectID: 'b',
            RecordsErrored: 2,
            ErrorCodes: ['DATABASE_ERROR', 'DATABASE_ERROR', 'TRANSFORM_ERROR'],
        }));

        const objects = recorder.BuildSummary().Objects;
        expect(objects).toHaveLength(2);
        expect(objects[0]).toMatchObject({ ObjectID: 'a', RecordsCreated: 5, FailureCause: null, ErrorClasses: {} });
        expect(objects[1]).toMatchObject({
            ObjectID: 'b',
            FailureCause: 'platform',
            ErrorClasses: { DATABASE_ERROR: 2, TRANSFORM_ERROR: 1 },
        });
    });

    it('uses the cause of the run failure for the run, before the causes of its objects', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordObjectOutcome(objectOutcome({ RecordsErrored: 1, ErrorCodes: ['TRANSFORM_ERROR'] }));
        expect(recorder.BuildSummary().FailureCause).toBe('connector');

        recorder.RecordRunFailure('CONNECTOR_ERROR', 401);
        expect(recorder.BuildSummary().FailureCause).toBe('credential');
    });

    it('records drift for an object as counts and declared field IDs', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordDrift({
            ObjectID: 'a',
            UndeclaredFieldNames: ['custom_color__c', 'legacy_code'],
            MissingDeclaredFieldIDs: ['field-9'],
        });
        recorder.RecordUndeclaredObjects(['Custom_Thing__c']);

        const summary = recorder.BuildSummary();
        expect(summary.Drift).toEqual([{
            ObjectID: 'a',
            UndeclaredFieldNames: ['custom_color__c', 'legacy_code'],
            UndeclaredFieldCount: 2,
            MissingDeclaredFieldIDs: ['field-9'],
        }]);
        expect(summary.UndeclaredObjectNames).toEqual(['Custom_Thing__c']);
        expect(summary.UndeclaredObjectCount).toBe(1);
    });

    it('returns a summary that later recording does not change', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordHTTPCall({ Status: 200, DurationMs: 10 });
        const first = recorder.BuildSummary();
        recorder.RecordHTTPCall({ Status: 500, DurationMs: 10 });
        expect(first.Http.Calls).toBe(1);
        expect(first.Http.StatusCodes).toEqual({ '200': 1 });
    });
});
