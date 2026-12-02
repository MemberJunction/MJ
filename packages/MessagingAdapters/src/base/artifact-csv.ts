/**
 * @module @memberjunction/messaging-adapters
 * @description Builds a CSV file with all rows of a data artifact. The artifact's SQL runs again as
 * the user, with the checks MJ Explorer applies to an ad hoc query.
 */

import { ActionEngineServer } from '@memberjunction/actions';
import { DataTable, LogError, LogStatus, UserInfo } from '@memberjunction/core';
import { CSVExporter, ExportColumn } from '@memberjunction/export-engine';
import { SQLExpressionValidator } from '@memberjunction/global';
import { DATA_VIEWER_DRIVER_CLASS, DescribeRowCount, ReadDataArtifactContent } from './artifact-preview.js';
import { FirstText, LoadLatestArtifact, ResolveViewerDriverClass } from './artifact-source.js';

/** The name a user knows the file type of {@link BuildDataArtifactCsv} by. */
export const CSV_FILE_TYPE_NAME = 'CSV';

/** A CSV file with the rows of a data artifact. */
export interface DataFile {
    /** The file name, with the `.csv` extension. */
    FileName: string;
    /** UTF-8 text with a byte order mark, so Excel reads every character correctly. */
    Data: Uint8Array;
    /** Rows in the file. */
    RowCount: number;
    /** What the file leaves out, or `null` when it holds every row. */
    Note: string | null;
}

/** The rows that go in the file. */
interface FileRows {
    Rows: Record<string, unknown>[];
    Note: string | null;
}

/** File name when the artifact has no usable title. MJ Explorer's export uses the same name. */
const DEFAULT_FILE_NAME = 'query-results';

/** Characters a file name keeps, so the name stays readable in the chat. */
const MAX_FILE_NAME_CHARS = 100;

/** Characters that OneDrive and Windows do not allow in a file name. */
const FILE_NAME_FORBIDDEN_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;

/**
 * Builds a CSV file of the first table of a data artifact, read with the user's permissions. When the
 * table has SQL, the SQL runs again as the user to get up to `maxRows` rows. When the SQL cannot run
 * again, the file holds the rows saved in the artifact, and its note says so.
 *
 * @returns The file, or `null` when the artifact is not data or cannot be read.
 */
export async function BuildDataArtifactCsv(artifactId: string, contextUser: UserInfo, maxRows: number): Promise<DataFile | null> {
    try {
        const latest = await LoadLatestArtifact(artifactId, contextUser);
        if (!latest || await ResolveViewerDriverClass(latest.Artifact.TypeID, contextUser) !== DATA_VIEWER_DRIVER_CLASS) {
            return null;
        }
        const content = ReadDataArtifactContent(latest);
        if (!content) {
            return null;
        }
        const table = content.Tables[0];
        const rows = await fileRows(table, contextUser, maxRows);
        return await writeCsv(content.Title, table, rows);
    } catch (error) {
        LogError(`Could not make a CSV file of artifact ${artifactId}`, undefined, error);
        return null;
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
        LogStatus('CSV file: ad hoc queries are not configured on this server, so the file has the saved rows');
        return null;
    }
    const screen = SQLExpressionValidator.Instance.validateFullQuery(sql);
    const refusal = screen.valid ? authorizer.Authorize(sql, provider, contextUser) : screen.error ?? 'SQL validation failed';
    if (refusal) {
        LogStatus(`CSV file: the query may not run again: ${refusal}`);
        return null;
    }
    const result = await provider.RunQuery({
        SQL: sql,
        StartRow: 0,
        MaxRows: maxRows + 1,
        TimeoutSeconds: authorizer.ClampTimeoutSeconds(undefined),
    }, contextUser);
    if (!result.Success) {
        LogError(`CSV file: the query failed: ${result.ErrorMessage}`);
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

/** Writes the rows as CSV, with the table's column names as the header. */
async function writeCsv(title: string, table: DataTable, rows: FileRows): Promise<DataFile | null> {
    const exporter = new CSVExporter({ fileName: fileBaseName(title), columns: fileColumns(table, rows.Rows) });
    const result = await exporter.export(rows.Rows);
    if (!result.success || !result.data || !result.fileName) {
        LogError(`CSV file: the export failed: ${result.error ?? 'no data'}`);
        return null;
    }
    return { FileName: result.fileName, Data: result.data, RowCount: rows.Rows.length, Note: rows.Note };
}

/** The table's columns, or the first row's fields when the table describes no columns. */
function fileColumns(table: DataTable, rows: Record<string, unknown>[]): ExportColumn[] {
    if (table.columns.length > 0) {
        return table.columns.map((column) => ({ name: column.field, displayName: FirstText(column.displayName) ?? column.field }));
    }
    return Object.keys(rows[0] ?? {}).map((field) => ({ name: field }));
}

/** The title as a file name without the extension: forbidden characters become hyphens. */
function fileBaseName(title: string): string {
    const name = title.replace(FILE_NAME_FORBIDDEN_CHARACTERS, '-').replace(/\s+/g, ' ').trim().slice(0, MAX_FILE_NAME_CHARS).trim();
    return name.replace(/^\.+|\.+$/g, '') || DEFAULT_FILE_NAME;
}
