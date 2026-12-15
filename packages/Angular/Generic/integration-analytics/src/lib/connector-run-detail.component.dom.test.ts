import { describe, it, expect } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ConnectorRunDetailComponent } from './connector-run-detail.component';
import { BuildConnectorRunAnalyticsRow } from './connector-run-analytics';

const OBJECT_ID = 'AAAAAAAA-1111-2222-3333-444444444444';

const SUMMARY = JSON.stringify({
    Http: { Calls: 12, StatusCodes: { '503': 1, '200': 10, '429': 1 }, Retries: 2, RateLimitHits: 1, RetryAfterSeen: 1, AuthFailures: 0, ResponseTimeP50Ms: 120, ResponseTimeP95Ms: 900 },
    Objects: [
        { ObjectName: 'Contacts', ObjectID: OBJECT_ID, Mode: 'Incremental', Direction: 'Pull', DurationMs: 1500, RecordsCreated: 3, RecordsUpdated: 4, RecordsDeleted: 0, RecordsSkipped: 1, RecordsErrored: 2, Incomplete: false, ErrorClasses: { TRANSFORM_ERROR: 2 }, FailureCause: 'connector' },
        { ObjectName: 'Events', ObjectID: null, Mode: 'Full', Direction: 'Push', DurationMs: 300, RecordsCreated: 0, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 0, Incomplete: true, ErrorClasses: {}, FailureCause: null },
    ],
    FailureCause: 'connector',
    Drift: [{ ObjectID: OBJECT_ID, UndeclaredFieldNames: ['nickname', 'pronouns'], UndeclaredFieldCount: 2, MissingDeclaredFieldIDs: ['F1'] }],
    UndeclaredObjectNames: ['Badges'],
    UndeclaredObjectCount: 1,
    ConnectorVersion: null,
    Trigger: null,
});

function render(analyticsJSON: string | null) {
    const fixture = TestBed.createComponent(ConnectorRunDetailComponent);
    fixture.componentInstance.Row = BuildConnectorRunAnalyticsRow({
        ID: 'RUN-1', CompanyIntegrationID: 'CI-1', Integration: 'PheedLoop', Status: 'Success', StartedAt: '2026-11-29T02:00:00Z', AnalyticsJSON: analyticsJSON,
    });
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
}

function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('ConnectorRunDetailComponent (DOM)', () => {
    it('shows the HTTP counts and each status code in numeric order', () => {
        const { host } = render(SUMMARY);
        const codes = Array.from(host.querySelectorAll('.status-code')).map(text);
        expect(codes).toEqual(['200 × 10', '429 × 1', '503 × 1']);
        expect(text(host.querySelector('[data-stat="calls"]'))).toContain('12');
        expect(text(host.querySelector('[data-stat="p95"]'))).toContain('900 ms');
    });

    it('lists each object with its direction, mode and record counts', () => {
        const { host } = render(SUMMARY);
        const rows = Array.from(host.querySelectorAll('.objects-table tbody tr')).map(r => text(r));
        expect(rows.length).toBe(2);
        expect(rows[0]).toContain('Contacts');
        expect(rows[0]).toContain('Pull');
        expect(rows[0]).toContain('Incremental');
        expect(rows[0]).toContain('Connector');
        expect(rows[1]).toContain('Push');
        expect(rows[1]).toContain('Incomplete');
    });

    it('lists the fields and objects that the connector does not declare', () => {
        const { host } = render(SUMMARY);
        const drift = text(host.querySelector('.drift-section'));
        expect(drift).toContain('Contacts');
        expect(drift).toContain('nickname, pronouns');
        expect(drift).toContain('Badges');
    });

    it('uses the singular label for one undeclared field and one missing field', () => {
        const summary = JSON.parse(SUMMARY);
        summary.Drift = [{ ObjectID: OBJECT_ID, UndeclaredFieldNames: ['nickname'], UndeclaredFieldCount: 1, MissingDeclaredFieldIDs: ['F1'] }];
        const { host } = render(JSON.stringify(summary));
        const drift = text(host.querySelector('.drift-section'));
        expect(drift).toContain('1 source field not declared');
        expect(drift).toContain('1 declared field not returned');
    });

    it('puts the objects table in its own horizontal scroll area', () => {
        const { host } = render(SUMMARY);
        expect(host.querySelector('.objects-scroll > .objects-table')).not.toBeNull();
    });

    it('shows the connector version', () => {
        const { host } = render(JSON.stringify({ ...JSON.parse(SUMMARY), ConnectorVersion: '1.1.7', Trigger: 'Scheduled' }));
        expect(text(host.querySelector('[data-meta="version"]'))).toContain('1.1.7');
    });

    it('says so when the run has no summary', () => {
        const { host } = render(null);
        expect(text(host.querySelector('.no-summary'))).toBe('This run has no connector summary.');
        expect(host.querySelector('.objects-table')).toBeNull();
    });

    it('emits CloseRequested when the close button is clicked', () => {
        const { fixture, host } = render(SUMMARY);
        let closed = 0;
        fixture.componentInstance.CloseRequested.subscribe(() => closed++);
        host.querySelector<HTMLButtonElement>('button.close-button')?.click();
        expect(closed).toBe(1);
    });
});
