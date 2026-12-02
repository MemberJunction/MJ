/**
 * @module @memberjunction/messaging-adapters
 * @description Makes Excel and CSV files of a spreadsheet artifact, as MJ Explorer's Export menu does.
 */

import type { UserInfo } from '@memberjunction/core';
import { SpreadsheetEngine, WorkbookSpec } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, ArtifactText, ArtifactTitle, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { ReadStoredArtifactFile } from './stored-file-artifact-file-exporter.js';

/** The driver class of MJ Explorer's viewer for spreadsheets. */
const SPREADSHEET_VIEWER_DRIVER_CLASS = 'SpreadsheetArtifactViewerPlugin';

const EXCEL_FILE_TYPE: ArtifactFileType = { Key: 'xlsx', Name: 'Excel' };
const CSV_FILE_TYPE: ArtifactFileType = { Key: 'csv', Name: 'CSV' };

/**
 * Makes the Excel file of every sheet, with formulas and number formats, and the CSV file of the
 * active sheet. The workbook comes from the version's JSON text or from an Excel file in MJ storage.
 * Formulas run through the spreadsheet engine's isolated calls, which use the server's worker thread.
 * The CSV file leaves out values that depend on the viewer, such as live tables.
 */
@RegisterClass(BaseArtifactFileExporter, SPREADSHEET_VIEWER_DRIVER_CLASS)
export class SpreadsheetArtifactFileExporter extends BaseArtifactFileExporter {
    public FileTypes(source: ArtifactFileSource): ArtifactFileType[] {
        return hasWorkbook(source) ? [EXCEL_FILE_TYPE, CSV_FILE_TYPE] : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        if (fileType.Key !== EXCEL_FILE_TYPE.Key && fileType.Key !== CSV_FILE_TYPE.Key) {
            return null;
        }
        const workbook = await loadWorkbook(source, contextUser);
        if (!workbook) {
            return null;
        }
        const baseName = ArtifactFileBaseName(ArtifactTitle(source.Latest) || workbook.Title);
        const engine = SpreadsheetEngine.Instance;
        if (fileType.Key === EXCEL_FILE_TYPE.Key) {
            const data = engine.ExportToXlsxBytes(workbook, true, { SkipEvaluate: true });
            return { FileName: `${baseName}.xlsx`, Data: data, Description: 'The workbook in Excel format, with every sheet.' };
        }
        const csv = engine.ExportToCsv(workbook, undefined, { SkipEvaluate: true });
        return { FileName: `${baseName}.csv`, Data: new TextEncoder().encode(csv), Description: 'The active sheet in CSV format.' };
    }
}

/** True when the version has workbook text or keeps a workbook file in MJ storage. */
function hasWorkbook(source: ArtifactFileSource): boolean {
    const version = source.Latest.Version;
    return !!ArtifactText(source) || (version.ContentMode === 'File' && !!version.FileID);
}

/** The workbook with its formulas evaluated, or `null` when its file cannot be read. */
async function loadWorkbook(source: ArtifactFileSource, contextUser: UserInfo): Promise<WorkbookSpec | null> {
    const version = source.Latest.Version;
    const engine = SpreadsheetEngine.Instance;
    const text = ArtifactText(source);
    if (text) {
        return engine.ParseWorkbookIsolated(text, version.Configuration);
    }
    const bytes = await ReadStoredArtifactFile(source, contextUser);
    return bytes ? engine.ImportFromXlsxBytesIsolated(bytes, version.Configuration) : null;
}
