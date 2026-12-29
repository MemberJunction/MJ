/**
 * @module @memberjunction/messaging-adapters
 * @description Makes Excel and CSV files of a spreadsheet artifact, as MJ Explorer's Export menu does.
 */

import { LogStatus, UserInfo } from '@memberjunction/core';
import { SpreadsheetEngine, WorkbookSpec, WorksheetSpec } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { ReadStoredArtifactFile } from './stored-file-artifact-file-exporter.js';

/** The driver class of MJ Explorer's viewer for spreadsheets. */
const SPREADSHEET_VIEWER_DRIVER_CLASS = 'SpreadsheetArtifactViewerPlugin';

const EXCEL_FILE_TYPE: ArtifactFileType = { Key: 'xlsx', Name: 'Excel' };

/** The CSV file type of a workbook with one sheet with data. */
const CSV_FILE_TYPE: ArtifactFileType = { Key: 'csv', Name: 'CSV' };

/** The start of the file type key of one sheet's CSV file, followed by the sheet ID. */
const SHEET_CSV_KEY_PREFIX = 'csv:';

/** Sheets that get a CSV file. A Teams card shows six buttons: MJ Explorer, Excel and four sheets. */
const MAX_SHEET_CSV_FILES = 4;

/** A sheet with data, and its values as CSV text. */
export interface SheetCsv {
    Sheet: WorksheetSpec;
    Csv: string;
}

/**
 * Makes the Excel file of every sheet, with formulas and number formats, and a CSV file of each
 * sheet with data. The workbook comes from the version's JSON text or from an Excel file in MJ
 * storage. Formulas run through the spreadsheet engine's isolated calls, which use the server's
 * worker thread. The CSV files leave out values that depend on the viewer, such as live tables.
 */
@RegisterClass(BaseArtifactFileExporter, SPREADSHEET_VIEWER_DRIVER_CLASS)
export class SpreadsheetArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource, contextUser: UserInfo): Promise<ArtifactFileType[]> {
        const workbook = hasWorkbook(source) ? await LoadArtifactWorkbook(source, contextUser) : null;
        return workbook ? [EXCEL_FILE_TYPE, ...csvFileTypes(SheetsWithData(workbook))] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        const workbook = await LoadArtifactWorkbook(source, contextUser);
        if (!workbook) {
            return null;
        }
        const baseName = ArtifactFileBaseName(ArtifactTitle(source.Latest) || workbook.Title);
        if (fileType.Key === EXCEL_FILE_TYPE.Key) {
            const data = SpreadsheetEngine.Instance.ExportToXlsxBytes(workbook, true, { SkipEvaluate: true });
            return { FileName: `${baseName}.xlsx`, Data: data, Description: 'The workbook in Excel format, with every sheet.' };
        }
        const sheets = SheetsWithData(workbook);
        const sheet = sheetForKey(workbook, sheets, fileType.Key);
        if (!sheet) {
            return null;
        }
        const fileName = sheets.length === 1 ? baseName : ArtifactFileBaseName(`${baseName} - ${sheet.Sheet.Name}`);
        return {
            FileName: `${fileName}.csv`,
            Data: new TextEncoder().encode(sheet.Csv),
            Description: `The sheet "${sheet.Sheet.Name}" in CSV format.`,
        };
    }
}

/**
 * The workbook's sheets that have data, in tab order, each with its values as CSV text. Values
 * that depend on the viewer are left out. A sheet too large for a CSV file is left out.
 *
 * @param neutralizeFormulas - Put an apostrophe before text that a spreadsheet program would run as a formula.
 */
export function SheetsWithData(workbook: WorkbookSpec, neutralizeFormulas = true): SheetCsv[] {
    return workbook.Worksheets
        .map((sheet) => ({ Sheet: sheet, Csv: sheetCsv(workbook, sheet, neutralizeFormulas) }))
        .filter((entry) => entry.Csv.trim() !== '');
}

/** The active sheet when it has data, else the first sheet with data, or `null` when no sheet has data. */
export function PreferredSheet(workbook: WorkbookSpec, sheets: SheetCsv[]): SheetCsv | null {
    return sheets.find((entry) => entry.Sheet.SheetID === workbook.ActiveSheetID) ?? sheets[0] ?? null;
}

/** The workbook of a spreadsheet artifact with its formulas evaluated, or `null` when its file cannot be read. */
export async function LoadArtifactWorkbook(source: ArtifactFileSource, contextUser: UserInfo): Promise<WorkbookSpec | null> {
    const version = source.Latest.Version;
    const engine = SpreadsheetEngine.Instance;
    const text = ArtifactText(source);
    if (text) {
        return engine.ParseWorkbookIsolated(text, version.Configuration);
    }
    const bytes = await ReadStoredArtifactFile(source, contextUser);
    return bytes ? engine.ImportFromXlsxBytesIsolated(bytes, version.Configuration) : null;
}

/** True when the version has workbook text or keeps a workbook file in MJ storage. */
function hasWorkbook(source: ArtifactFileSource): boolean {
    const version = source.Latest.Version;
    return !!ArtifactText(source) || (version.ContentMode === 'File' && !!version.FileID);
}

/** "CSV" for the only sheet with data; else "<sheet name> CSV" for each of the first sheets with data. */
function csvFileTypes(sheets: SheetCsv[]): ArtifactFileType[] {
    if (sheets.length <= 1) {
        return sheets.length === 1 ? [CSV_FILE_TYPE] : [];
    }
    return sheets.slice(0, MAX_SHEET_CSV_FILES).map((entry) => ({
        Key: `${SHEET_CSV_KEY_PREFIX}${entry.Sheet.SheetID}`,
        Name: `${entry.Sheet.Name} CSV`,
    }));
}

/** The sheet a CSV file type names. The plain CSV type names the active sheet, else the first sheet with data. */
function sheetForKey(workbook: WorkbookSpec, sheets: SheetCsv[], key: string): SheetCsv | null {
    if (key === CSV_FILE_TYPE.Key) {
        return PreferredSheet(workbook, sheets);
    }
    if (!key.startsWith(SHEET_CSV_KEY_PREFIX)) {
        return null;
    }
    const sheetId = key.slice(SHEET_CSV_KEY_PREFIX.length);
    return sheets.find((entry) => entry.Sheet.SheetID === sheetId) ?? null;
}

/** The sheet's values as CSV text, or an empty text when the sheet is too large for a CSV file. */
function sheetCsv(workbook: WorkbookSpec, sheet: WorksheetSpec, neutralizeFormulas: boolean): string {
    try {
        return SpreadsheetEngine.Instance.ExportToCsv(workbook, sheet.SheetID, { SkipEvaluate: true, NeutralizeFormulas: neutralizeFormulas });
    } catch (error) {
        LogStatus(`No CSV file of sheet "${sheet.Name}": ${error instanceof Error ? error.message : String(error)}`);
        return '';
    }
}
