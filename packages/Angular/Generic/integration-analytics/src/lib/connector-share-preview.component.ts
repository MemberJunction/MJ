import { Component, EventEmitter, Input, Output } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** The connector-run section of a share package: the rows of each table and the window it covers. */
export interface TelemetryPayloadSectionView {
    Tables: Record<string, unknown[]>;
    DroppedRowCount: number;
    WindowEndIso: string;
    /** The section as the package holds it, with every key. */
    Raw: Record<string, unknown>;
}

/** One table of the connector-run section and its row count. */
export interface ConnectorShareTableCount {
    Name: string;
    RowCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTableMap(value: unknown): value is Record<string, unknown[]> {
    return isRecord(value) && Object.values(value).every(rows => Array.isArray(rows));
}

/** Reads `Sections.ConnectorRuns` from a serialized share package. Returns null when the JSON is bad or the section is missing. */
export function ParseConnectorShareSection(payloadJson: string | null): TelemetryPayloadSectionView | null {
    if (!payloadJson) return null;
    let document: unknown;
    try {
        document = JSON.parse(payloadJson);
    } catch {
        return null;
    }
    if (!isRecord(document) || !isRecord(document['Sections'])) return null;
    const section = document['Sections']['ConnectorRuns'];
    if (!isRecord(section) || !isTableMap(section['Tables'])) return null;
    const dropped = section['DroppedRowCount'];
    const windowEnd = section['WindowEndIso'];
    return {
        Tables: section['Tables'],
        DroppedRowCount: typeof dropped === 'number' ? dropped : 0,
        WindowEndIso: typeof windowEnd === 'string' ? windowEnd : '',
        Raw: section,
    };
}

/**
 * Shows what the next telemetry send would share for connector runs: the row count of each
 * table and the JSON of the connector-run section. Other sections of the package are not shown.
 */
@Component({
    selector: 'mj-connector-share-preview',
    standalone: true,
    imports: [DatePipe, DecimalPipe, SharedGenericModule, MJButtonDirective],
    templateUrl: './connector-share-preview.component.html',
    styleUrls: ['./connector-share-preview.component.css'],
})
export class ConnectorSharePreviewComponent {
    private _payloadJson: string | null = null;
    private section: TelemetryPayloadSectionView | null = null;
    private sectionJson = '';
    private tableCounts: ConnectorShareTableCount[] = [];

    /** The serialized share package, as the preview operation returns it. */
    @Input()
    set PayloadJson(value: string | null) {
        this._payloadJson = value;
        this.section = ParseConnectorShareSection(value);
        this.sectionJson = this.section ? JSON.stringify(this.section.Raw, null, 2) : '';
        this.tableCounts = this.section
            ? Object.entries(this.section.Tables).map(([name, rows]) => ({ Name: name, RowCount: rows.length }))
            : [];
    }
    get PayloadJson(): string | null {
        return this._payloadJson;
    }

    /** True while the preview operation runs. */
    @Input() IsLoading = false;

    /** Emitted when the user clicks the close button. */
    @Output() CloseRequested = new EventEmitter<void>();

    public get Section(): TelemetryPayloadSectionView | null {
        return this.section;
    }

    public get SectionJson(): string {
        return this.sectionJson;
    }

    public get TableCounts(): ConnectorShareTableCount[] {
        return this.tableCounts;
    }

    public RequestClose(): void {
        this.CloseRequested.emit();
    }
}
