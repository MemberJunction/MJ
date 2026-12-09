/**
 * @module @memberjunction/messaging-adapters
 * @description Previews of table artifacts other than query data: CSV files and spreadsheets.
 */

import { UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { ArtifactFileSource, ArtifactText } from './artifact-file-exporter.js';
import { BaseArtifactPreviewer, BuildTablePreview, ContentTypePreviewerKey, PREVIEW_MAX_ROWS, PreviewTable, PreviewTitle } from './artifact-previewer.js';
import { LoadArtifactWorkbook, PreferredSheet, SheetsWithData } from './spreadsheet-artifact-file-exporter.js';
import { DataPreview } from './types.js';

/** Previews a CSV file: the first row gives the column names. */
@RegisterClass(BaseArtifactPreviewer, ContentTypePreviewerKey('text/csv'))
export class CsvArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<DataPreview | null> {
        const csv = ArtifactText(source);
        return csv ? BuildCsvTablePreview(PreviewTitle(source), csv) : null;
    }
}

/**
 * Previews a spreadsheet: the active sheet when it has data, else the first sheet with data, with
 * its first row as the column names. The note counts the other sheets with data. Live data that MJ
 * reads for each viewer is left out, the same as in the CSV files.
 */
@RegisterClass(BaseArtifactPreviewer, 'SpreadsheetArtifactViewerPlugin')
export class SpreadsheetArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<DataPreview | null> {
        const workbook = await LoadArtifactWorkbook(source, contextUser);
        const sheets = workbook ? SheetsWithData(workbook, false) : [];
        const sheet = workbook ? PreferredSheet(workbook, sheets) : null;
        if (!sheet) {
            return null;
        }
        return BuildCsvTablePreview(PreviewTitle(source), sheet.Csv, { MoreTableCount: sheets.length - 1, TableNoun: 'sheet' });
    }
}

/** The preview of a CSV text whose first row gives the column names, or `null` when it has no rows. */
export function BuildCsvTablePreview(
    title: string,
    csv: string,
    extra?: Pick<PreviewTable, 'MoreTableCount' | 'TableNoun'>,
): DataPreview | null {
    // Keep the column-name row and one row more than the preview shows.
    const { Rows: rows, RowCount: rowCount } = new CsvRowReader(PREVIEW_MAX_ROWS + 1).Read(csv);
    if (rows.length === 0) {
        return null;
    }
    const [header, ...dataRows] = rows;
    const width = Math.max(...rows.map((row) => row.length));
    const columns = Array.from({ length: width }, (_, i) => header[i]?.trim() || `Column ${i + 1}`);
    return BuildTablePreview({ Title: title, Columns: columns, Rows: dataRows, TotalRowCount: rowCount - 1, ...extra });
}

/**
 * Reads CSV text (RFC 4180): fields in double quotes can hold commas, line breaks and doubled
 * quotes. Keeps the first rows and counts all of them; empty lines are not rows.
 */
class CsvRowReader {
    private rows: string[][] = [];
    private rowCount = 0;
    private row: string[] = [];
    private field = '';

    public constructor(private readonly keepRows: number) {}

    public Read(text: string): { Rows: string[][]; RowCount: number } {
        let quoted = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (quoted) {
                quoted = this.readQuoted(ch, text[i + 1]);
                i += ch === '"' && text[i + 1] === '"' ? 1 : 0;
            } else if (ch === '"' && this.field === '') {
                quoted = true;
            } else if (ch === ',') {
                this.endField();
            } else if (ch === '\n' || ch === '\r') {
                i += ch === '\r' && text[i + 1] === '\n' ? 1 : 0;
                this.endRow();
            } else {
                this.field += ch;
            }
        }
        this.endRow();
        return { Rows: this.rows, RowCount: this.rowCount };
    }

    /** Adds a character inside quotes. Returns false when the character ends the quoted field. */
    private readQuoted(ch: string, next: string | undefined): boolean {
        if (ch !== '"') {
            this.field += ch;
            return true;
        }
        if (next === '"') {
            this.field += '"';
            return true;
        }
        return false;
    }

    private endField(): void {
        this.row.push(this.field);
        this.field = '';
    }

    private endRow(): void {
        this.endField();
        const isEmpty = this.row.length === 1 && this.row[0] === '';
        if (!isEmpty) {
            this.rowCount++;
            if (this.rows.length < this.keepRows) {
                this.rows.push(this.row);
            }
        }
        this.row = [];
    }
}
