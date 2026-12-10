import { describe, it, expect } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ConnectorRunTableComponent, ConnectorRunSelectedEventArgs } from './connector-run-table.component';
import { BuildConnectorRunAnalyticsRows } from './connector-run-analytics';

const SUMMARY = JSON.stringify({
    Http: { Calls: 1904, StatusCodes: { '200': 1900, '503': 4 }, Retries: 4, RateLimitHits: 0, RetryAfterSeen: 0, AuthFailures: 0, ResponseTimeP50Ms: 80, ResponseTimeP95Ms: 400 },
    Objects: [
        { ObjectName: 'Accounts', ObjectID: null, Mode: 'Full', Direction: 'Pull', DurationMs: 10, RecordsCreated: 1, RecordsUpdated: 0, RecordsDeleted: 0, RecordsSkipped: 0, RecordsErrored: 2, Incomplete: true, ErrorClasses: {}, FailureCause: 'vendor' },
    ],
    FailureCause: 'vendor',
    Drift: [],
    UndeclaredObjectNames: [],
    UndeclaredObjectCount: 0,
});

const ROWS = BuildConnectorRunAnalyticsRows([
    { ID: 'RUN-1', CompanyIntegrationID: 'CI-1', Integration: 'NetSuite', Status: 'Success', StartedAt: '2026-11-29T01:30:00Z', AnalyticsJSON: SUMMARY },
    { ID: 'RUN-2', CompanyIntegrationID: 'CI-2', Integration: 'PheedLoop', Status: 'Failed', StartedAt: '2026-11-30T02:00:00Z', AnalyticsJSON: null },
]);

function render(selectedRunID: string | null = null) {
    const fixture = TestBed.createComponent(ConnectorRunTableComponent);
    fixture.componentInstance.Rows = ROWS;
    fixture.componentInstance.SelectedRunID = selectedRunID;
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const rows = Array.from(host.querySelectorAll<HTMLTableRowElement>('tbody tr'));
    return { fixture, host, rows };
}

function cells(row: HTMLTableRowElement): string[] {
    return Array.from(row.querySelectorAll('td')).map(td => (td.textContent ?? '').replace(/\s+/g, ' ').trim());
}

describe('ConnectorRunTableComponent (DOM)', () => {
    it('renders one row for each run with its connector, cause and counts', () => {
        const { rows } = render();
        expect(rows.length).toBe(2);
        const first = cells(rows[0]);
        expect(first).toContain('NetSuite');
        expect(first).toContain('Vendor');
        expect(first).toContain('1,904');
        expect(first).toContain('1');
        expect(first).toContain('2');
    });

    it('shows dashes for a run that has no summary', () => {
        const { rows } = render();
        const second = cells(rows[1]);
        expect(second).toContain('PheedLoop');
        expect(second.filter(c => c === '—').length).toBe(4);
    });

    it('emits RunSelected with the run ID when a row is clicked', () => {
        const { fixture, rows } = render();
        const emitted: ConnectorRunSelectedEventArgs[] = [];
        fixture.componentInstance.RunSelected.subscribe(e => emitted.push(e));
        rows[1].click();
        expect(emitted.length).toBe(1);
        expect(emitted[0].RunID).toBe('RUN-2');
    });

    it('marks the selected run, whatever the case of its ID', () => {
        const { rows } = render('run-1');
        expect(rows[0].classList.contains('is-selected')).toBe(true);
        expect(rows[1].classList.contains('is-selected')).toBe(false);
    });

    it('shows an empty message when there are no runs', () => {
        const fixture = TestBed.createComponent(ConnectorRunTableComponent);
        fixture.componentInstance.Rows = [];
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('tbody tr')).toBeNull();
        expect(host.querySelector('.empty-message')?.textContent?.trim()).toBe('No runs to show.');
    });
});
