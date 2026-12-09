/**
 * @module @memberjunction/messaging-adapters
 * @description Builds the Markdown table that shows a data preview's rows in a Teams message.
 * Teams lets the reader scroll a message table sideways, so the table holds every column.
 */

import { DescribeDataPreviewLimits } from '../base/artifact-preview.js';
import { DataPreview } from '../base/types.js';

/**
 * Characters a table message holds. Teams asks bots to keep a message under 80 KB, counted in
 * UTF-16, which uses 2 bytes for each character.
 */
const TEAMS_MAX_TABLE_MESSAGE_CHARS = 40_000;

/** A value that is a plain number. Number columns align to the right. */
const NUMBER_TEXT = /^-?\d+(\.\d+)?$/;

/** Characters that Markdown reads as formatting, links, HTML, entities or math. */
const MARKDOWN_SPECIAL_CHARACTERS = /[\\`*_[\]<>|~$&]/g;

/**
 * The preview's rows as a Markdown table, with a note on what the table leaves out. Send it with
 * the `extendedmarkdown` text format. When the table does not fit in one message, it leaves out
 * rows from the end.
 */
export function BuildDataTableMarkdown(preview: DataPreview): string {
    const header = [tableLine(preview.Columns), alignmentLine(preview)];
    const rows = preview.Rows.map(tableLine);
    let rowCount = rows.length;
    let markdown = assembleTable(preview, header, rows, rowCount);
    while (rowCount > 0 && markdown.length > TEAMS_MAX_TABLE_MESSAGE_CHARS) {
        rowCount--;
        markdown = assembleTable(preview, header, rows, rowCount);
    }
    return markdown;
}

/** The header lines and the first `rowCount` rows, then the note when the table leaves something out. */
function assembleTable(preview: DataPreview, header: string[], rows: string[], rowCount: number): string {
    const note = DescribeDataPreviewLimits(preview, rowCount, preview.Columns.length);
    return [...header, ...rows.slice(0, rowCount), ...(note ? ['', `_${note}_`] : [])].join('\n');
}

/** One table row. */
function tableLine(values: string[]): string {
    return `| ${values.map(escapeCell).join(' | ')} |`;
}

/** The line under the header that aligns number columns to the right. */
function alignmentLine(preview: DataPreview): string {
    return `| ${preview.Columns.map((_, index) => (isNumberColumn(preview.Rows, index) ? '---:' : '---')).join(' | ')} |`;
}

/** True when the column holds at least one value and every value in it is a plain number. */
function isNumberColumn(rows: string[][], index: number): boolean {
    const filled = rows.map((row) => row[index] ?? '').filter((value) => value !== '');
    return filled.length > 0 && filled.every((value) => NUMBER_TEXT.test(value));
}

/** A value as one line of text that Markdown shows as written. */
function escapeCell(value: string): string {
    return value.replace(/\s+/g, ' ').trim().replace(MARKDOWN_SPECIAL_CHARACTERS, '\\$&');
}
