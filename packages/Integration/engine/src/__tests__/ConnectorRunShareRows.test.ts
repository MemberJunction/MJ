import { describe, expect, it } from 'vitest';
import { CheckTelemetrySchemaAllowlist, ValidateTelemetryRecord } from '@memberjunction/health';
import { BuildConnectorRunShareRows, CONNECTOR_RUN_TABLES } from '../telemetry/ConnectorRunShareRows';

const INTEGRATION_ID = '71EC4CCB-107C-4ABC-962E-649C3F5B4ED6';
const OBJECT_ID = '0A0A0A0A-0000-4000-8000-000000000001';
const FIELD_ID = '0B0B0B0B-0000-4000-8000-000000000002';

const ANALYTICS = {
    Http: { Calls: 120, StatusCodes: { '200': 118, '429': 1, '503': 1 }, Retries: 2, RateLimitHits: 1, RetryAfterSeen: 1, AuthFailures: 0, ResponseTimeP50Ms: 234, ResponseTimeP95Ms: 378 },
    Objects: [
        { ObjectName: 'contacts', ObjectID: OBJECT_ID, Mode: 'Incremental' as const, Direction: 'Pull' as const, DurationMs: 900, RecordsCreated: 5, RecordsUpdated: 7, RecordsDeleted: 0, RecordsSkipped: 1, RecordsErrored: 0, Incomplete: false, ErrorClasses: {}, FailureCause: null },
        { ObjectName: 'my_custom_object', ObjectID: null, Mode: 'Full' as const, Direction: 'Pull' as const, DurationMs: 10, RecordsCreated: 0, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 0, Incomplete: false, ErrorClasses: {}, FailureCause: null },
    ],
    FailureCause: null,
    Drift: [{ ObjectID: OBJECT_ID, UndeclaredFieldNames: ['nickname', 'score'], UndeclaredFieldCount: 2, MissingDeclaredFieldIDs: [FIELD_ID] }],
    UndeclaredObjectNames: ['my_custom_object'],
    UndeclaredObjectCount: 1,
    ConnectorVersion: '1.1.7',
    Trigger: 'Scheduled' as const,
};

const INPUT = {
    RunNumber: 1,
    IntegrationID: INTEGRATION_ID,
    StartedAt: new Date('2026-12-11T09:17:42.123Z'),
    EndedAt: new Date('2026-12-11T09:19:02.123Z'),
    Status: 'Success',
    Analytics: ANALYTICS,
    MJVersion: '6.3.0',
    DatabaseType: 'SQLServer' as const,
    PagingTypeByObjectID: (id: string) => (id === OBJECT_ID ? 'Cursor' : null),
};

describe('BuildConnectorRunShareRows', () => {
    it('has schemas that pass the allowlist', () => {
        for (const schema of Object.values(CONNECTOR_RUN_TABLES)) {
            expect(CheckTelemetrySchemaAllowlist(schema)).toEqual([]);
        }
    });

    it('builds one valid run row with no names and the start hour only', () => {
        const rows = BuildConnectorRunShareRows(INPUT);
        expect(rows?.Runs).toEqual([{
            RunNumber: 1, IntegrationID: INTEGRATION_ID, ConnectorVersion: '1.1.7', MJVersion: '6.3.0', DatabaseType: 'SQLServer',
            StartHour: '2026-12-11T09:00:00.000Z', Trigger: 'Scheduled', Status: 'Success', DurationMs: 80000,
            HTTPCalls: 120, Retries: 2, RateLimitHits: 1, RetryAfterSeen: 1, AuthFailures: 0,
            ResponseTimeP50Ms: 234, ResponseTimeP95Ms: 378, StatusCodes: { '200': 118, '429': 1, '503': 1 },
            FailureCause: 'none', ObjectCount: 1, UndeclaredObjectCount: 1, UndeclaredFieldCount: 2,
        }]);
        expect(ValidateTelemetryRecord(CONNECTOR_RUN_TABLES.Runs, rows!.Runs[0]).Valid).toBe(true);
        expect(JSON.stringify(rows)).not.toMatch(/contacts|nickname|score|my_custom_object|09:17/);
    });

    it('builds object rows only for declared objects', () => {
        const rows = BuildConnectorRunShareRows(INPUT);
        expect(rows?.Objects).toEqual([{
            RunNumber: 1, IntegrationObjectID: OBJECT_ID, PagingType: 'Cursor', Mode: 'Incremental', Direction: 'Pull',
            DurationMs: 900, RecordsCreated: 5, RecordsUpdated: 7, RecordsDeleted: 0, RecordsSkipped: 1, RecordsErrored: 0,
            Incomplete: false, ErrorClasses: {}, FailureCause: 'none',
        }]);
        expect(ValidateTelemetryRecord(CONNECTOR_RUN_TABLES.Objects, rows!.Objects[0]).Valid).toBe(true);
    });

    it('builds one missing-field row for each missing declared field', () => {
        const rows = BuildConnectorRunShareRows(INPUT);
        expect(rows?.MissingFields).toEqual([{ RunNumber: 1, IntegrationObjectID: OBJECT_ID, IntegrationObjectFieldID: FIELD_ID }]);
    });

    it('does not share a run whose connector version is unknown', () => {
        expect(BuildConnectorRunShareRows({ ...INPUT, Analytics: { ...ANALYTICS, ConnectorVersion: null } })).toBeNull();
    });

    it('shares no row of a run when one of its rows fails the schema', () => {
        const objects = [{ ...ANALYTICS.Objects[0], ObjectID: 'not-a-uuid' }];
        expect(BuildConnectorRunShareRows({ ...INPUT, Analytics: { ...ANALYTICS, Objects: objects } })).toBeNull();
    });

    it('sends only major.minor.patch of the connector version', () => {
        for (const version of ['1.2.3-acme.1', '1.2.3+build.5', '1.2.3-acme.1+build.5']) {
            const rows = BuildConnectorRunShareRows({ ...INPUT, Analytics: { ...ANALYTICS, ConnectorVersion: version } });
            expect(rows?.Runs[0].ConnectorVersion).toBe('1.2.3');
        }
    });

    it('does not share a summary that has no Drift array', () => {
        const { Drift: _drift, ...noDrift } = ANALYTICS;
        expect(BuildConnectorRunShareRows({ ...INPUT, Analytics: noDrift as typeof ANALYTICS })).toBeNull();
    });

    it('sends zero response times when the run made no HTTP calls', () => {
        const noHttp = { ...ANALYTICS, Http: { ...ANALYTICS.Http, Calls: 0, StatusCodes: {}, ResponseTimeP50Ms: null, ResponseTimeP95Ms: null } };
        const row = BuildConnectorRunShareRows({ ...INPUT, Analytics: noHttp })!.Runs[0];
        expect([row.ResponseTimeP50Ms, row.ResponseTimeP95Ms]).toEqual([0, 0]);
    });
});
