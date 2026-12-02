/**
 * @fileoverview The Markdown text of a document file: the text a reader sees, without the marks that
 * the MJ document editor keeps for itself.
 */
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';

/** A line that holds only an HTML comment, such as `<!-- mj-block-id: blk-1 -->`. */
const HTML_COMMENT_LINE = /^\s*<!--.*-->\s*$/;

/** The mark that opens or closes a fenced code block. */
const CODE_FENCE = /^\s*(```|~~~)/;

/** True for a line that holds only an HTML comment, such as a block ID or a lock mark. Markdown does not show these. */
export function IsHtmlCommentLine(line: string): boolean {
    return HTML_COMMENT_LINE.test(line);
}

/**
 * The document Markdown for a `.md` file. Record links become their labels, and lines that hold only
 * an HTML comment are left out. Lines in fenced code blocks stay as they are.
 */
export function CleanMarkdownForExport(markdown: string): string {
    const kept: string[] = [];
    let openFence: string | null = null;
    for (const line of StripDocRecordLinksToPlainText(markdown).split('\n')) {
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
