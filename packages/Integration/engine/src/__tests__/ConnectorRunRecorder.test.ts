import { describe, it, expect } from 'vitest';
import {
    ClassifyFailureCause,
    ConnectorRunRecorder,
    HTTPStatusFromError,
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

    it('maps UNKNOWN_ERROR to unknown', () => {
        expect(ClassifyFailureCause('UNKNOWN_ERROR')).toBe('unknown');
    });

    it('gives a cause other than unknown for the object, cap, validation and match codes', () => {
        expect(ClassifyFailureCause('OBJECT_UNAVAILABLE')).toBe('configuration');
        expect(ClassifyFailureCause('BATCH_CAP_REACHED')).toBe('platform');
        expect(ClassifyFailureCause('VALIDATION_ERROR')).toBe('configuration');
        expect(ClassifyFailureCause('MATCH_RESOLUTION_ERROR')).toBe('configuration');
    });
});

describe('HTTPStatusFromError', () => {
    it('reads the status from the message that the REST base connector throws', () => {
        expect(HTTPStatusFromError(new Error('HTTP 401 from https://api.test/contacts: {}'))).toBe(401);
    });

    it('reads a numeric status or statusCode property of the error', () => {
        expect(HTTPStatusFromError(Object.assign(new Error('denied'), { status: 403 }))).toBe(403);
        expect(HTTPStatusFromError(Object.assign(new Error('busy'), { statusCode: 503 }))).toBe(503);
    });

    it('returns undefined when the error has no HTTP status', () => {
        expect(HTTPStatusFromError(new Error('socket hang up'))).toBeUndefined();
        expect(HTTPStatusFromError('plain text')).toBeUndefined();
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

    it('uses the HTTP status of the error that stopped an object for its cause', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.RecordObjectOutcome(objectOutcome({
            RecordsErrored: 1,
            ErrorCodes: ['CONNECTOR_ERROR'],
            FailureHTTPStatus: 401,
        }));

        const object = recorder.BuildSummary().Objects[0];
        expect(object.FailureCause).toBe('credential');
        expect('FailureHTTPStatus' in object).toBe(false);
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

describe('ConnectorRunRecorder drift', () => {
    const objectID = '0A0A0A0A-0000-4000-8000-000000000001';
    const declared = [
        { Name: 'email', SharedFieldID: '0B0B0B0B-0000-4000-8000-000000000001' },
        { Name: 'first_name', SharedFieldID: '0B0B0B0B-0000-4000-8000-000000000002' },
        { Name: 'hs_object_id', SharedFieldID: null },
    ];

    it('records undeclared and missing fields from the observed records', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.ObserveSourceFields('contacts', [{ Fields: { email: 'x', nickname: 'y' } }, { Fields: { email: 'z', score: 1 } }]);
        recorder.CompleteObjectDrift('contacts', objectID, declared);
        const drift = recorder.BuildSummary().Drift;
        expect(drift).toEqual([{
            ObjectID: objectID,
            UndeclaredFieldNames: ['nickname', 'score'],
            UndeclaredFieldCount: 2,
            MissingDeclaredFieldIDs: ['0B0B0B0B-0000-4000-8000-000000000002'],
        }]);
    });

    it('records no drift when no record was seen', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.CompleteObjectDrift('contacts', objectID, declared);
        expect(recorder.BuildSummary().Drift).toEqual([]);
    });

    it('records no drift for an object with no fixed ID', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.ObserveSourceFields('custom_thing', [{ Fields: { a: 1 } }]);
        recorder.CompleteObjectDrift('custom_thing', null, []);
        expect(recorder.BuildSummary().Drift).toEqual([]);
    });

    it('keeps at most 500 undeclared field names and counts all of them', () => {
        const recorder = new ConnectorRunRecorder();
        const fields: Record<string, unknown> = {};
        for (let i = 0; i < 600; i++) fields[`f${i}`] = i;
        recorder.ObserveSourceFields('wide', [{ Fields: fields }]);
        recorder.CompleteObjectDrift('wide', objectID, []);
        const drift = recorder.BuildSummary().Drift[0];
        expect(drift.UndeclaredFieldNames).toHaveLength(500);
        expect(drift.UndeclaredFieldCount).toBe(600);
    });

    it('does not report a declared field as missing when it is the 600th key of a record', () => {
        const recorder = new ConnectorRunRecorder();
        const fields: Record<string, unknown> = {};
        for (let i = 0; i < 599; i++) fields[`f${i}`] = i;
        fields['email'] = 'x';
        recorder.ObserveSourceFields('wide', [{ Fields: fields }]);
        recorder.CompleteObjectDrift('wide', objectID, [declared[0]]);
        expect(recorder.BuildSummary().Drift[0].MissingDeclaredFieldIDs).toEqual([]);
    });

    it('records each pull of the same object with only its own fields', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.ObserveSourceFields('contacts', [{ Fields: { email: 'x', first_name: 'a', nickname: 'y' } }]);
        recorder.CompleteObjectDrift('contacts', objectID, declared);
        recorder.ObserveSourceFields('contacts', [{ Fields: { email: 'z', first_name: 'b', score: 1 } }]);
        recorder.CompleteObjectDrift('contacts', objectID, declared);
        const drift = recorder.BuildSummary().Drift;
        expect(drift.map(d => d.UndeclaredFieldNames)).toEqual([['nickname'], ['score']]);
    });

    it('counts a synced object with no fixed ID as an undeclared object, one time', () => {
        const recorder = new ConnectorRunRecorder();
        const outcome = {
            ObjectName: 'custom_thing', ObjectID: null, Mode: 'Full' as const, Direction: 'Pull' as const, DurationMs: 1,
            RecordsCreated: 0, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 0,
            Incomplete: false, ErrorCodes: [],
        };
        recorder.RecordObjectOutcome(outcome);
        recorder.RecordObjectOutcome({ ...outcome, Direction: 'Push' });
        const summary = recorder.BuildSummary();
        expect(summary.UndeclaredObjectNames).toEqual(['custom_thing']);
        expect(summary.UndeclaredObjectCount).toBe(1);
    });
});

describe('ConnectorRunRecorder run context', () => {
    it('puts the run context in the summary', () => {
        const recorder = new ConnectorRunRecorder();
        recorder.SetRunContext({ ConnectorVersion: '1.1.7', Trigger: 'Scheduled' });
        const summary = recorder.BuildSummary();
        expect(summary.ConnectorVersion).toBe('1.1.7');
        expect(summary.Trigger).toBe('Scheduled');
    });

    it('gives null run context when none was set', () => {
        const summary = new ConnectorRunRecorder().BuildSummary();
        expect(summary.ConnectorVersion).toBeNull();
        expect(summary.Trigger).toBeNull();
    });
});
