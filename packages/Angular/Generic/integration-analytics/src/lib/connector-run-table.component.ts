import { Component, EventEmitter, Input, Output } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { UUIDsEqual } from '@memberjunction/global';
import { ConnectorRunAnalyticsRow, FailureCauseLabel } from './connector-run-analytics';

/** Sent when the user selects a run in the table. */
export class ConnectorRunSelectedEventArgs {
    constructor(public readonly RunID: string) {}
}

/**
 * Table of connector sync runs: start time, connector, status, failure cause, HTTP calls,
 * objects and errored records. Rows in, a selection event out.
 */
@Component({
    selector: 'mj-connector-run-table',
    standalone: true,
    imports: [DatePipe, DecimalPipe],
    templateUrl: './connector-run-table.component.html',
    styleUrls: ['./connector-run-table.component.css'],
})
export class ConnectorRunTableComponent {
    @Input() Rows: ConnectorRunAnalyticsRow[] = [];
    @Input() SelectedRunID: string | null = null;

    /** Emitted when the user clicks a row or presses Enter on it. */
    @Output() RunSelected = new EventEmitter<ConnectorRunSelectedEventArgs>();

    public CauseLabel = FailureCauseLabel;

    public IsSelected(row: ConnectorRunAnalyticsRow): boolean {
        return this.SelectedRunID !== null && UUIDsEqual(row.RunID, this.SelectedRunID);
    }

    public SelectRun(row: ConnectorRunAnalyticsRow): void {
        this.RunSelected.emit(new ConnectorRunSelectedEventArgs(row.RunID));
    }

    /** CSS modifier for a status badge. */
    public StatusClass(status: ConnectorRunAnalyticsRow['Status']): string {
        switch (status) {
            case 'Success': return 'status-success';
            case 'Failed': return 'status-error';
            case 'Cancelled': return 'status-muted';
            default: return 'status-info';
        }
    }
}
