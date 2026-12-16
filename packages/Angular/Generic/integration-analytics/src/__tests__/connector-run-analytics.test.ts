import { describe, it, expect } from 'vitest';
import type { MJCompanyIntegrationRunEntity_IConnectorRunAnalytics } from '@memberjunction/core-entities';
import {
    BuildConnectorDriftRows,
    BuildConnectorRunAnalyticsRow,
    BuildConnectorRunAnalyticsRows,
    ConnectorRunRecord,
    FailureCauseLabel,
    HTTPStatusCounts,
    ParseConnectorRunAnalytics,
    SummarizeConnectorRuns,
} from '../lib/connector-run-analytics';

const OBJECT_ID = 'AAAAAAAA-1111-2222-3333-444444444444';

function analytics(overrides: Partial<MJCompanyIntegrationRunEntity_IConnectorRunAnalytics> = {}): MJCompanyIntegrationRunEntity_IConnectorRunAnalytics {
    return {
        Http: {
            Calls: 12,
            StatusCodes: { '200': 10, '429': 1, '503': 1 },
            Retries: 2,
            RateLimitHits: 1,
            RetryAfterSeen: 1,
            AuthFailures: 0,
            ResponseTimeP50Ms: 120,
            ResponseTimeP95Ms: 900,
        },
        Objects: [
            {
                ObjectName: 'Contacts', ObjectID: OBJECT_ID, Mode: 'Incremental', Direction: 'Pull', DurationMs: 1500,
                RecordsCreated: 3, RecordsUpdated: 4, RecordsDeleted: 0, RecordsSkipped: 1, RecordsErrored: 2,
                Incomplete: false, ErrorClasses: { TRANSFORM_ERROR: 2 }, FailureCause: 'connector',
            },
            {
                ObjectName: 'Events', ObjectID: null, Mode: 'Full', Direction: 'Pull', DurationMs: 300,
                RecordsCreated: 1, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 1,
                Incomplete: true, ErrorClasses: { CONNECTOR_ERROR: 1 }, FailureCause: 'connector',
            },
        ],
        FailureCause: 'connector',
        Drift: [{ ObjectID: OBJECT_ID, UndeclaredFieldNames: ['nickname'], UndeclaredFieldCount: 1, MissingDeclaredFieldIDs: ['F1', 'F2'] }],
        UndeclaredObjectNames: ['Badges'],
        UndeclaredObjectCount: 1,
        ConnectorVersion: null,
        Trigger: null,
        ...overrides,
    };
}

function run(overrides: Partial<ConnectorRunRecord> = {}): ConnectorRunRecord {
    return {
        ID: 'RUN-1',
        CompanyIntegrationID: 'CI-1',
        Integration: 'PheedLoop',
        Status: 'Success',
        StartedAt: '2026-11-29T02:00:00.000Z',
        AnalyticsJSON: JSON.stringify(analytics()),
        ...overrides,
    };
}

describe('ParseConnectorRunAnalytics', () => {
    it('returns null for null, empty or invalid JSON', () => {
        expect(ParseConnectorRunAnalytics(null)).toBeNull();
        expect(ParseConnectorRunAnalytics('')).toBeNull();
        expect(ParseConnectorRunAnalytics('{not json')).toBeNull();
    });

    it('returns null when Http or Objects is missing', () => {
        expect(ParseConnectorRunAnalytics(JSON.stringify({ Objects: [] }))).toBeNull();
        expect(ParseConnectorRunAnalytics(JSON.stringify({ Http: { Calls: 1 } }))).toBeNull();
        expect(ParseConnectorRunAnalytics('[]')).toBeNull();
    });

    it('fills missing drift and undeclared-object lists with empty values', () => {
        const parsed = ParseConnectorRunAnalytics(JSON.stringify({ Http: analytics().Http, Objects: [] }));
        expect(parsed).not.toBeNull();
        expect(parsed?.Drift).toEqual([]);
        expect(parsed?.UndeclaredObjectNames).toEqual([]);
        expect(parsed?.UndeclaredObjectCount).toBe(0);
        expect(parsed?.FailureCause).toBeNull();
    });
});

describe('BuildConnectorRunAnalyticsRow', () => {
    it('maps a run with a summary to a table row', () => {
        const row = BuildConnectorRunAnalyticsRow(run());
        expect(row.RunID).toBe('RUN-1');
        expect(row.CompanyIntegrationID).toBe('CI-1');
        expect(row.Connector).toBe('PheedLoop');
        expect(row.Status).toBe('Success');
        expect(row.StartedAt?.toISOString()).toBe('2026-11-29T02:00:00.000Z');
        expect(row.FailureCause).toBe('connector');
        expect(row.HTTPCalls).toBe(12);
        expect(row.ObjectCount).toBe(2);
        expect(row.RecordsErrored).toBe(3);
        expect(row.Analytics?.Http.Calls).toBe(12);
    });

    it('keeps the run but leaves the counts empty when the summary cannot be read', () => {
        const row = BuildConnectorRunAnalyticsRow(run({ AnalyticsJSON: 'broken', StartedAt: null }));
        expect(row.Analytics).toBeNull();
        expect(row.StartedAt).toBeNull();
        expect(row.FailureCause).toBeNull();
        expect(row.HTTPCalls).toBeNull();
        expect(row.ObjectCount).toBeNull();
        expect(row.RecordsErrored).toBeNull();
    });

    it('accepts a Date for StartedAt', () => {
        const started = new Date('2026-11-30T02:00:00.000Z');
        expect(BuildConnectorRunAnalyticsRow(run({ StartedAt: started })).StartedAt?.getTime()).toBe(started.getTime());
    });
});

describe('SummarizeConnectorRuns', () => {
    it('counts failures by cause and the share of runs the connector did not fail', () => {
        const rows = BuildConnectorRunAnalyticsRows([
            run({ ID: 'R1' }),
            run({ ID: 'R2', AnalyticsJSON: JSON.stringify(analytics({ FailureCause: 'credential' })) }),
            run({ ID: 'R3', AnalyticsJSON: JSON.stringify(analytics({ FailureCause: null })) }),
            run({ ID: 'R4', AnalyticsJSON: null }),
        ]);
        const summary = SummarizeConnectorRuns(rows);
        expect(summary.RunCount).toBe(4);
        expect(summary.AnalyzedRunCount).toBe(3);
        expect(summary.FailedRunCount).toBe(2);
        expect(summary.ConnectorFailureCount).toBe(1);
        expect(summary.ConnectorSuccessRate).toBe(66.7);
        expect(summary.HTTPCallCount).toBe(36);
    });

    it('returns a null success rate when no run has a summary', () => {
        const summary = SummarizeConnectorRuns(BuildConnectorRunAnalyticsRows([run({ AnalyticsJSON: null })]));
        expect(summary.ConnectorSuccessRate).toBeNull();
        expect(summary.HTTPCallCount).toBe(0);
    });
});

describe('HTTPStatusCounts', () => {
    it('lists each status code with its count in numeric order', () => {
        expect(HTTPStatusCounts(analytics({ Http: { ...analytics().Http, StatusCodes: { '503': 1, '0': 2, '200': 10 } } }))).toEqual([
            { Status: '0', Count: 2 },
            { Status: '200', Count: 10 },
            { Status: '503', Count: 1 },
        ]);
    });
});

describe('BuildConnectorDriftRows', () => {
    it('names each drift entry by its object and counts the missing declared fields', () => {
        const lowerCaseID = analytics({ Drift: [{ ...analytics().Drift[0], ObjectID: OBJECT_ID.toLowerCase() }] });
        expect(BuildConnectorDriftRows(lowerCaseID)).toEqual([
            { ObjectID: OBJECT_ID.toLowerCase(), ObjectName: 'Contacts', UndeclaredFieldNames: ['nickname'], UndeclaredFieldCount: 1, MissingDeclaredFieldCount: 2 },
        ]);
    });

    it('uses the object ID when the run has no entry for that object', () => {
        const rows = BuildConnectorDriftRows(analytics({ Objects: [] }));
        expect(rows[0].ObjectName).toBe(OBJECT_ID);
    });
});

describe('FailureCauseLabel', () => {
    it('returns a display label for each cause and a dash for none', () => {
        expect(FailureCauseLabel('credential')).toBe('Credential');
        expect(FailureCauseLabel('vendor')).toBe('Vendor');
        expect(FailureCauseLabel('configuration')).toBe('Configuration');
        expect(FailureCauseLabel('platform')).toBe('Platform');
        expect(FailureCauseLabel('connector')).toBe('Connector');
        expect(FailureCauseLabel('unknown')).toBe('Unknown');
        expect(FailureCauseLabel(null)).toBe('—');
    });
});
