/**
 * @fileoverview The Markdown text of a document file: the text a reader sees, without the marks that
 * the MJ document editor keeps for itself.
 */
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';
import { ProjectMarkdownFrozenBlocks } from '@memberjunction/artifacts-core';
import { ViewerExportData, type FrozenSnapshotViewerOptions } from './markdown-document-parts';

/** The mark that opens or closes a fenced code block. */
const CODE_FENCE = /^\s*(```|~~~)/;

/** True for a line that holds only an HTML comment, such as a block ID or a lock mark. Markdown does not show these. */
export function IsHtmlCommentLine(line: string): boolean {
    const trimmed = line.trim();
    return trimmed.length >= 7 && trimmed.startsWith('<!--') && trimmed.endsWith('-->');
}

/**
 * The document Markdown for a `.md` file. Record links become their labels, and lines that hold only
 * an HTML comment are left out. Lines in fenced code blocks stay as they are. When viewer options are
 * supplied, frozen entity snapshots inside `:::mj-block` directives are projected for that viewer.
 */
export function CleanMarkdownForExport(markdown: string, options?: FrozenSnapshotViewerOptions): string {
    const projected = ProjectMarkdownFrozenBlocks(markdown, ViewerExportData(options));
    const kept: string[] = [];
    let openFence: string | null = null;
    for (const line of StripDocRecordLinksToPlainText(projected).split('\n')) {
        const fence = CODE_FENCE.exec(line)?.[1];
        if (fence && (openFence === null || openFence === fence)) {
            openFence = openFence === null ? fence : null;
        }
        if (fence || openFence !== null || !IsHtmlCommentLine(line)) {
            kept.push(line);
        }
    }
    return kept.join('\n');
}
