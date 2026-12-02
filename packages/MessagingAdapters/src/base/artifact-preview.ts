/**
 * @module @memberjunction/messaging-adapters
 * @description Builds the short preview of an artifact that a chat reply shows. The full artifact
 * opens in MJ Explorer.
 */

import { DataTable, LogError, NormalizeToTables, UserInfo } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import { FirstText, LatestArtifact, LoadLatestArtifact, ResolveViewerDriverClass } from './artifact-source.js';
import { ArtifactPreview, DataPreview } from './types.js';

/** The artifact viewer class MJ Explorer uses for query results. */
export const DATA_VIEWER_DRIVER_CLASS = 'DataArtifactViewerPlugin';

/** Rows a data preview holds. The reply shows a sample, and MJ Explorer shows all rows. */
const PREVIEW_MAX_ROWS = 25;

/** Characters a preview value keeps, so one long value cannot fill the reply. */
const PREVIEW_MAX_VALUE_CHARS = 100;

/**
 * Makes the preview of an artifact, read with the user's permissions.
 *
 * @returns The preview, or `null` when the artifact type has no preview or the artifact cannot be read.
 */
export async function LoadArtifactPreview(artifactId: string, contextUser: UserInfo): Promise<ArtifactPreview | null> {
    try {
        const latest = await LoadLatestArtifact(artifactId, contextUser);
        if (!latest) {
            return null;
        }
        const driverClass = await ResolveViewerDriverClass(latest.Artifact.TypeID, contextUser);
        return driverClass === DATA_VIEWER_DRIVER_CLASS ? buildDataPreview(latest) : null;
    } catch (error) {
        LogError(`Could not make a preview of artifact ${artifactId}`, undefined, error);
        return null;
    }
}

/** "361 rows", or "1 row". */
export function DescribeRowCount(count: number): string {
    return `${count.toLocaleString('en-US')} ${count === 1 ? 'row' : 'rows'}`;
}

/**
 * The note under a data preview that tells what the reply leaves out, for example
 * "First 25 of 361 rows. 3 more columns not shown." Empty when the reply shows all the data.
 *
 * @param shownRows - Rows the reply shows.
 * @param shownColumns - Columns the reply shows.
 */
export function DescribeDataPreviewLimits(preview: DataPreview, shownRows: number, shownColumns: number): string {
    const notes: string[] = [];
    if (shownRows === 0 && preview.TotalRowCount > 0) {
        notes.push('The rows do not fit in this message.');
    } else if (shownRows < preview.TotalRowCount) {
        notes.push(`First ${shownRows.toLocaleString('en-US')} of ${DescribeRowCount(preview.TotalRowCount)}.`);
    }
    const hiddenColumns = preview.Columns.length - shownColumns;
    if (hiddenColumns > 0) {
        notes.push(`${hiddenColumns} more ${hiddenColumns === 1 ? 'column' : 'columns'} not shown.`);
    }
    if (preview.MoreTableCount > 0) {
        notes.push(`${preview.MoreTableCount} more ${preview.MoreTableCount === 1 ? 'table' : 'tables'} not shown.`);
    }
    return notes.join(' ');
}

/** The title and tables of a data artifact. */
export interface DataArtifactContent {
    Title: string;
    /** The tables, at least one. */
    Tables: DataTable[];
}

/** Reads the title and tables of a data artifact's latest version, or `null` when it holds no table. */
export function ReadDataArtifactContent(latest: LatestArtifact): DataArtifactContent | null {
    const content = latest.Version.Content ? SafeJSONParse<Record<string, unknown>>(latest.Version.Content) : null;
    if (!content || typeof content !== 'object') {
        return null;
    }
    const tables = NormalizeToTables(content);
    if (tables.length === 0) {
        return null;
    }
    return { Title: FirstText(content.title, latest.Version.Name, latest.Artifact.Name) ?? 'Data', Tables: tables };
}

/** The preview of a data artifact: its first table, or `null` when the content holds no table. */
function buildDataPreview(latest: LatestArtifact): DataPreview | null {
    const content = ReadDataArtifactContent(latest);
    if (!content) {
        return null;
    }
    const [table, ...otherTables] = content.Tables;
    const columns = previewColumns(table);
    return {
        Kind: 'data',
        Title: content.Title,
        TotalRowCount: table.metadata?.totalAvailableRows ?? table.metadata?.rowCount ?? table.rows.length,
        SQL: FirstText(table.metadata?.sql),
        Columns: columns.map((column) => column.Name),
        Rows: table.rows.slice(0, PREVIEW_MAX_ROWS).map((row) => columns.map((column) => displayValue(row[column.Field]))),
        MoreTableCount: otherTables.length,
    };
}

/** The table's columns, or the first row's fields when the table describes no columns. */
function previewColumns(table: DataTable): Array<{ Field: string; Name: string }> {
    if (table.columns.length > 0) {
        return table.columns.map((column) => ({ Field: column.field, Name: FirstText(column.displayName) ?? column.field }));
    }
    return Object.keys(table.rows[0] ?? {}).map((field) => ({ Field: field, Name: field }));
}

/** A value as one line of text, shortened to {@link PREVIEW_MAX_VALUE_CHARS}. */
function displayValue(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const oneLine = text.replace(/\s+/g, ' ').trim();
    return oneLine.length > PREVIEW_MAX_VALUE_CHARS
        ? `${oneLine.slice(0, PREVIEW_MAX_VALUE_CHARS - 1).trimEnd()}…`
        : oneLine;
}
