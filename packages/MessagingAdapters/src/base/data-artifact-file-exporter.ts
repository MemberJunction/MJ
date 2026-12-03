/**
 * @module @memberjunction/messaging-adapters
 * @description Makes Excel, CSV and JSON files with all rows of a data artifact. The artifact's SQL
 * runs again as the user, with the checks MJ Explorer applies to an ad hoc query.
 */

import { ActionEngineServer } from '@memberjunction/actions';
import { DataTable, LogError, LogStatus, UserInfo } from '@memberjunction/core';
import { ExportColumn, ExportEngine, ExportFormat } from '@memberjunction/export-engine';
import { RegisterClass, SQLExpressionValidator } from '@memberjunction/global';
import {
    ArtifactFile, ArtifactFileBaseName, ArtifactFileSource, ArtifactFileType, BaseArtifactFileExporter,
} from './artifact-file-exporter.js';
import { DATA_VIEWER_DRIVER_CLASS, DescribeRowCount, ReadDataArtifactContent } from './artifact-preview.js';
import { FirstText } from './artifact-source.js';

/** The rows that go in the file. */
interface FileRows {
    Rows: Record<string, unknown>[];
    /** What the file leaves out, or `null` when it holds every row. */
    Note: string | null;
}

/** The file types of a data artifact, in the order of MJ Explorer's Export menu. */
const DATA_FILE_TYPES: ReadonlyArray<ArtifactFileType & { Key: ExportFormat }> = [
    { Key: 'excel', Name: 'Excel' },
    { Key: 'csv', Name: 'CSV' },
    { Key: 'json', Name: 'JSON' },
];

/** Rows a data file holds. MJ Explorer's export of a data artifact uses the same limit. */
const DATA_FILE_MAX_ROWS = 100_000;

/**
 * Makes files of the first table of a data artifact, read with the user's permissions. When the table
 * has SQL, the SQL runs again as the user to get all rows, up to {@link DATA_FILE_MAX_ROWS}. When the
 * SQL cannot run again, the file holds the rows saved in the artifact, and its description says so.
 */
@RegisterClass(BaseArtifactFileExporter, DATA_VIEWER_DRIVER_CLASS)
export class DataArtifactFileExporter extends BaseArtifactFileExporter {
    public async FileTypes(source: ArtifactFileSource): Promise<ArtifactFileType[]> {
        return ReadDataArtifactContent(source.Latest) ? DATA_FILE_TYPES.map(({ Key, Name }) => ({ Key, Name })) : [];
    }

    public async BuildFile(source: ArtifactFileSource, fileType: ArtifactFileType, contextUser: UserInfo): Promise<ArtifactFile | null> {
        const format = DATA_FILE_TYPES.find((type) => type.Key === fileType.Key);
        const content = ReadDataArtifactContent(source.Latest);
        if (!format || !content) {
            return null;
        }
        const table = content.Tables[0];
        const rows = await fileRows(table, contextUser, DATA_FILE_MAX_ROWS);
        return writeDataFile(format, content.Title, table, rows);
    }
}

/** All rows from the SQL, run again as the user, or the saved rows when it cannot run. */
async function fileRows(table: DataTable, contextUser: UserInfo, maxRows: number): Promise<FileRows> {
    const sql = FirstText(table.metadata?.sql);
    if (!sql) {
        return { Rows: table.rows, Note: null };
    }
    const rows = await runQueryAgain(sql, contextUser, maxRows);
    if (!rows) {
        const count = table.rows.length;
        return { Rows: table.rows, Note: `Could not run the query again, so the file has only the ${count.toLocaleString('en-US')} saved ${count === 1 ? 'row' : 'rows'}.` };
    }
    if (rows.length > maxRows) {
        return { Rows: rows.slice(0, maxRows), Note: `The file has the first ${DescribeRowCount(maxRows)}. The query returns more.` };
    }
    return { Rows: rows, Note: null };
}

/**
 * Runs the SQL on the read-only database as the user, with the checks of an ad hoc query: no
 * scope-limited user, the dangerous-keyword screen, and the host's authorizer, which accepts only one
 * read statement that reads only entity views the user may read in full. Asks for one row more than
 * `maxRows`, so the caller can tell when the query returns more.
 *
 * @returns The rows, or `null` when the SQL may not run or fails.
 */
async function runQueryAgain(sql: string, contextUser: UserInfo, maxRows: number): Promise<Record<string, unknown>[] | null> {
    if (isScopeLimited(contextUser)) {
        return null;
    }
    const authorizer = ActionEngineServer.Instance.AdhocSQLAuthorizer;
    const provider = authorizer ? await ActionEngineServer.Instance.GetReadOnlyProvider() : null;
    if (!authorizer || !provider) {
        LogStatus('Data file: ad hoc queries are not configured on this server, so the file has the saved rows');
        return null;
    }
    const screen = SQLExpressionValidator.Instance.validateFullQuery(sql);
    const refusal = screen.valid ? authorizer.Authorize(sql, provider, contextUser) : screen.error ?? 'SQL validation failed';
    if (refusal) {
        LogStatus(`Data file: the query may not run again: ${refusal}`);
        return null;
    }
    const result = await provider.RunQuery({
        SQL: sql,
        StartRow: 0,
        MaxRows: maxRows + 1,
        TimeoutSeconds: authorizer.ClampTimeoutSeconds(undefined),
    }, contextUser);
    if (!result.Success) {
        LogError(`Data file: the query failed: ${result.ErrorMessage}`);
        return null;
    }
    return result.Results;
}

/**
 * True when the user's access is narrower than their roles: an anonymous magic-link or widget guest,
 * or a session for one shared item. Raw SQL does not apply the row filters that limit such a user.
 */
function isScopeLimited(user: UserInfo): boolean {
    const scope = user.MagicLinkScope;
    return !!(user.IsMagicLinkAnonymous || scope?.ResourceID || scope?.ResourceType);
}

/** Writes the rows in the file format, with the table's column names as the header. */
async function writeDataFile(format: ArtifactFileType & { Key: ExportFormat }, title: string, table: DataTable, rows: FileRows): Promise<ArtifactFile | null> {
    const exporter = await ExportEngine.CreateExporterAsync(format.Key, { fileName: ArtifactFileBaseName(title), columns: fileColumns(table, rows.Rows) });
    const result = await exporter.export(rows.Rows);
    if (!result.success || !result.data || !result.fileName) {
        LogError(`Data file: the ${format.Name} export failed: ${result.error ?? 'no data'}`);
        return null;
    }
    const description = [`${DescribeRowCount(rows.Rows.length)} in ${format.Name} format.`, rows.Note].filter(Boolean).join(' ');
    return { FileName: result.fileName, Data: result.data, Description: description };
}

/** The table's columns, or the first row's fields when the table describes no columns. */
function fileColumns(table: DataTable, rows: Record<string, unknown>[]): ExportColumn[] {
    if (table.columns.length > 0) {
        return table.columns.map((column) => ({ name: column.field, displayName: FirstText(column.displayName) ?? column.field }));
    }
    return Object.keys(rows[0] ?? {}).map((field) => ({ name: field }));
}
