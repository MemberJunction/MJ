/**
 * @module @memberjunction/messaging-adapters
 * @description Builds the short preview of an artifact that a chat reply shows, with the previewer
 * registered for the artifact's MJ Explorer viewer. The full artifact opens in MJ Explorer.
 */

import { DataTable, LogError, NormalizeToTables, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, MJArtifactTypeEntity } from '@memberjunction/core-entities';
import { MJGlobal, RegisterClass, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import { ArtifactFileSource } from './artifact-file-exporter.js';
import { BaseArtifactPreviewer, BuildTablePreview, ContentTypePreviewerKey } from './artifact-previewer.js';
import { FirstText, LatestArtifact, LoadLatestArtifact, ResolveViewerDriverClass } from './artifact-source.js';
import { ArtifactPreview, DataPreview } from './types.js';
// The previewers of this package register themselves when their modules load.
import './document-artifact-previewers.js';
import './media-artifact-previewers.js';
import './table-artifact-previewers.js';
import './text-artifact-previewers.js';

/** The artifact viewer class MJ Explorer uses for query results. */
export const DATA_VIEWER_DRIVER_CLASS = 'DataArtifactViewerPlugin';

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
        const type = ArtifactMetadataEngine.Instance.FindArtifactTypeByID(latest.Artifact.TypeID);
        const previewer = type ? createPreviewer(driverClass, type) : null;
        return previewer && type ? await previewer.BuildPreview({ Latest: latest, Type: type }, contextUser) : null;
    } catch (error) {
        LogError(`Could not make a preview of artifact ${artifactId}`, undefined, error);
        return null;
    }
}

/**
 * The previewer registered for the viewer, or for the content type of a type with no viewer. The
 * content type is the type's own, else the nearest parent type's.
 */
function createPreviewer(driverClass: string | null, type: MJArtifactTypeEntity): BaseArtifactPreviewer | null {
    const key = driverClass ?? contentTypeKey(type);
    // Many viewers have no previewer, so look for a registration first: a miss is not an error here.
    const factory = MJGlobal.Instance.ClassFactory;
    if (!key || !factory.GetRegistration(BaseArtifactPreviewer, key)) {
        return null;
    }
    return factory.CreateInstance<BaseArtifactPreviewer>(BaseArtifactPreviewer, key);
}

function contentTypeKey(type: MJArtifactTypeEntity): string | null {
    const engine = ArtifactMetadataEngine.Instance;
    const visited = new UUIDSet();
    let current: MJArtifactTypeEntity | undefined = type;
    while (current && !current.ContentType && current.ParentID && !visited.Has(current.ID)) {
        visited.Add(current.ID);
        current = engine.FindArtifactTypeByID(current.ParentID);
    }
    return current?.ContentType ? ContentTypePreviewerKey(current.ContentType) : null;
}

/** "361 rows", or "1 row". */
export function DescribeRowCount(count: number): string {
    return `${count.toLocaleString('en-US')} ${count === 1 ? 'row' : 'rows'}`;
}

/**
 * The note under a data preview that tells what the reply leaves out, for example
 * "First 25 of 361 rows. 3 more columns not shown. 2 more sheets not shown." Tables are named with
 * the preview's `TableNoun`. Empty when the reply shows all the data.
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
        const noun = preview.TableNoun ?? 'table';
        notes.push(`${preview.MoreTableCount} more ${preview.MoreTableCount === 1 ? noun : `${noun}s`} not shown.`);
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

/** Previews query results: the first table's first rows. */
@RegisterClass(BaseArtifactPreviewer, DATA_VIEWER_DRIVER_CLASS)
export class DataArtifactPreviewer extends BaseArtifactPreviewer {
    public async BuildPreview(source: ArtifactFileSource): Promise<ArtifactPreview | null> {
        const content = ReadDataArtifactContent(source.Latest);
        if (!content) {
            return null;
        }
        const [table, ...otherTables] = content.Tables;
        const columns = previewColumns(table);
        return BuildTablePreview({
            Title: content.Title,
            Columns: columns.map((column) => column.Name),
            Rows: table.rows.map((row) => columns.map((column) => row[column.Field])),
            TotalRowCount: table.metadata?.totalAvailableRows ?? table.metadata?.rowCount ?? table.rows.length,
            SQL: FirstText(table.metadata?.sql),
            MoreTableCount: otherTables.length,
        });
    }
}

/** The table's columns, or the first row's fields when the table describes no columns. */
function previewColumns(table: DataTable): Array<{ Field: string; Name: string }> {
    if (table.columns.length > 0) {
        return table.columns.map((column) => ({ Field: column.field, Name: FirstText(column.displayName) ?? column.field }));
    }
    return Object.keys(table.rows[0] ?? {}).map((field) => ({ Field: field, Name: field }));
}
