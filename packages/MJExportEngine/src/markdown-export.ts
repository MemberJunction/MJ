/**
 * @fileoverview The Markdown text of a document file: the text a reader sees, without the marks that
 * the MJ document editor keeps for itself.
 */
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine } from '@memberjunction/core-entities';
import { ResolveExportFrozenSnapshot, type FrozenSnapshotViewerOptions } from './markdown-document-parts';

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
    const projected = options?.ContextUser || options?.Provider
        ? projectMarkdownFrozenBlocks(markdown, options)
        : markdown;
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

function projectMarkdownFrozenBlocks(markdown: string, options: FrozenSnapshotViewerOptions): string {
    const normalized = (markdown ?? '').replace(/\r\n?/g, '\n');
    const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(normalized);
    const blockByStartLine = new Map(
        segments.filter((s) => s.Type === 'mj-block' && s.BlockSpec?.FrozenSnapshot).map((s) => [s.StartLine, s]),
    );
    if (blockByStartLine.size === 0) {
        return normalized;
    }
    const lines = normalized.split('\n');
    const output: string[] = [];
    let lineIdx = 0;
    while (lineIdx < lines.length) {
        const seg = blockByStartLine.get(lineIdx + 1);
        if (seg?.BlockSpec?.FrozenSnapshot) {
            const resolved = ResolveExportFrozenSnapshot(seg.BlockSpec, options);
            const scrubbedSnapshot = resolved.Restricted || !resolved.Snapshot
                ? { ...seg.BlockSpec.FrozenSnapshot, Columns: [], Rows: [], TotalRowCount: 0 }
                : resolved.Snapshot;
            output.push(
                DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
                    ...seg.BlockSpec,
                    FrozenSnapshot: scrubbedSnapshot,
                }),
            );
            lineIdx = seg.EndLine;
            continue;
        }
        output.push(lines[lineIdx]);
        lineIdx++;
    }
    return output.join('\n');
}
