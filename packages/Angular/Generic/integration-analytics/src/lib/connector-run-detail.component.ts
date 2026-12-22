import { Component, EventEmitter, Input, Output } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
    BuildConnectorDriftRows,
    ConnectorDriftRow,
    ConnectorRunAnalyticsRow,
    FailureCauseLabel,
    HTTPStatusCount,
    HTTPStatusCounts,
} from './connector-run-analytics';

/**
 * Detail of one connector sync run: HTTP counts and response times, the count for each status
 * code, one row for each object, and the fields and objects the connector does not declare.
 */
@Component({
    selector: 'mj-connector-run-detail',
    standalone: true,
    imports: [DatePipe, DecimalPipe, MJButtonDirective],
    templateUrl: './connector-run-detail.component.html',
    styleUrls: ['./connector-run-detail.component.css'],
})
export class ConnectorRunDetailComponent {
    private _row: ConnectorRunAnalyticsRow | null = null;
    private statusCounts: HTTPStatusCount[] = [];
    private driftRows: ConnectorDriftRow[] = [];

    @Input()
    set Row(value: ConnectorRunAnalyticsRow | null) {
        this._row = value;
        this.statusCounts = value?.Analytics ? HTTPStatusCounts(value.Analytics) : [];
        this.driftRows = value?.Analytics ? BuildConnectorDriftRows(value.Analytics) : [];
    }
    get Row(): ConnectorRunAnalyticsRow | null {
        return this._row;
    }

    /** When false, omits the built-in title and close button (for embedded inspector tabs). */
    @Input() ShowHeader = true;

    /** Emitted when the user clicks the close button. */
    @Output() CloseRequested = new EventEmitter<void>();

    public CauseLabel = FailureCauseLabel;

    public get StatusCounts(): HTTPStatusCount[] {
        return this.statusCounts;
    }

    public get DriftRows(): ConnectorDriftRow[] {
        return this.driftRows;
    }

    public RequestClose(): void {
        this.CloseRequested.emit();
    }
}
