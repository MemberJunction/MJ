/**
 * @module @memberjunction/messaging-adapters
 * @description The base class of the previewers that make the short preview a chat reply shows for an
 * artifact. Each MJ Explorer artifact viewer has at most one previewer, registered with
 * `@RegisterClass(BaseArtifactPreviewer, '<viewer driver class>')`. A type with no viewer is
 * previewed by content type, registered with the key from {@link ContentTypePreviewerKey}.
 */

import type { UserInfo } from '@memberjunction/core';
import { RequiresSubclass } from '@memberjunction/global';
import { ArtifactFileSource, ArtifactTitle } from './artifact-file-exporter.js';
import type { ArtifactPreview, DataPreview, PicturePreview, SummaryPreview } from './types.js';

/** Rows a table preview holds. The reply shows a sample, and MJ Explorer shows all rows. */
export const PREVIEW_MAX_ROWS = 25;

/** Characters a table preview value keeps, so one long value cannot fill the reply. */
const PREVIEW_MAX_VALUE_CHARS = 100;

/** Bytes in one KB, one MB and one GB, as file sizes are shown in Windows and macOS Finder lists. */
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * 1024;
const BYTES_PER_GB = BYTES_PER_MB * 1024;

/** List items a summary preview shows, so the list stays short in a chat reply. */
const SUMMARY_MAX_ITEMS = 10;

/** Title of a preview when the artifact has none. */
const DEFAULT_PREVIEW_TITLE = 'Artifact';

/** Makes the preview of the artifacts that one MJ Explorer viewer shows. */
@RequiresSubclass()
export abstract class BaseArtifactPreviewer {
    /**
     * Makes the preview of the artifact's latest version, reading stored files with the user's permissions.
     *
     * @returns The preview, or `null` when the artifact has nothing to preview.
     */
    public abstract BuildPreview(source: ArtifactFileSource, contextUser: UserInfo): Promise<ArtifactPreview | null>;
}

/** The registration key of the previewer for artifact types with this content type and no viewer. */
export function ContentTypePreviewerKey(contentType: string): string {
    return `content-type:${contentType.trim().toLowerCase()}`;
}

/** The title a preview shows: the latest version's name, else the artifact's name. */
export function PreviewTitle(source: ArtifactFileSource): string {
    return ArtifactTitle(source.Latest) || DEFAULT_PREVIEW_TITLE;
}

/** "68 bytes", "240 KB", "1.2 MB" or "3.4 GB". */
export function DescribeFileSize(bytes: number): string {
    if (bytes < BYTES_PER_KB) {
        return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
    }
    if (bytes < BYTES_PER_MB) {
        return `${Math.round(bytes / BYTES_PER_KB)} KB`;
    }
    return bytes < BYTES_PER_GB ? `${(bytes / BYTES_PER_MB).toFixed(1)} MB` : `${(bytes / BYTES_PER_GB).toFixed(1)} GB`;
}

/** "1 slide", "12 slides". */
export function DescribeCount(count: number, singular: string, plural = `${singular}s`): string {
    return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

/** The stored size of the artifact's latest version as a fact, or `null` when the size is not stored. */
export function FileSizeFact(source: ArtifactFileSource): string | null {
    const size = source.Latest.Version.ContentSizeBytes;
    return typeof size === 'number' && size >= 0 ? DescribeFileSize(size) : null;
}

/** The preview of an HTML page: a picture of its first screen. */
export function BuildHtmlPicturePreview(title: string, html: string): PicturePreview {
    return { Kind: 'picture', Title: title, Facts: ['HTML page'], Picture: { Format: 'html', Html: html } };
}

/**
 * A summary preview. Facts that are `null` are left out; the list shows its first
 * {@link SUMMARY_MAX_ITEMS} items, each as one line, and the note counts the others.
 *
 * @param itemNoun - What one list item is, for example "slide".
 */
export function BuildSummaryPreview(title: string, facts: Array<string | null>, items: string[] = [], itemNoun = 'item'): SummaryPreview {
    const shown = items.slice(0, SUMMARY_MAX_ITEMS).map(PreviewDisplayValue);
    const more = items.length - shown.length;
    return {
        Kind: 'summary',
        Title: title,
        Facts: facts.filter((fact): fact is string => !!fact),
        Items: shown,
        Note: more > 0 ? `${DescribeCount(more, `more ${itemNoun}`, `more ${itemNoun}s`)}.` : null,
    };
}

/** A table to preview: column names and every row, as cell values. */
export interface PreviewTable {
    Title: string;
    Columns: string[];
    /** The rows after the column names. Each row has one value for each column. */
    Rows: unknown[][];
    /** Rows in the full table, when the table holds only some of them. Defaults to the row count. */
    TotalRowCount?: number;
    SQL?: string | null;
    MoreTableCount?: number;
    TableNoun?: DataPreview['TableNoun'];
}

/** The preview of a table: its first rows, each value as one line of text. */
export function BuildTablePreview(table: PreviewTable): DataPreview {
    const preview: DataPreview = {
        Kind: 'data',
        Title: table.Title,
        TotalRowCount: table.TotalRowCount ?? table.Rows.length,
        SQL: table.SQL ?? null,
        Columns: table.Columns,
        Rows: table.Rows.slice(0, PREVIEW_MAX_ROWS).map((row) => table.Columns.map((_, i) => PreviewDisplayValue(row[i]))),
        MoreTableCount: table.MoreTableCount ?? 0,
    };
    if (table.TableNoun) {
        preview.TableNoun = table.TableNoun;
    }
    return preview;
}

/** A value as one line of text, shortened to {@link PREVIEW_MAX_VALUE_CHARS}. */
export function PreviewDisplayValue(value: unknown): string {
    if (value === null || value === undefined) {
        return '';
    }
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const oneLine = text.replace(/\s+/g, ' ').trim();
    return oneLine.length > PREVIEW_MAX_VALUE_CHARS
        ? `${oneLine.slice(0, PREVIEW_MAX_VALUE_CHARS - 1).trimEnd()}…`
        : oneLine;
}
