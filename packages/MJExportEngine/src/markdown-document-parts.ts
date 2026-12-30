/**
 * @fileoverview Markdown parsing that the document converters share: the lines and MJ blocks of a
 * document, tables, fenced code, list items, headings, inline marks and the frozen snapshot check.
 */

import {
  BuildBlockIdentityBinding,
  IsProtectedDiagramArtifactBlock,
  PrepareDocumentExport,
  ValidateFrozenBlockSnapshot,
  VerifyProtectedDiagramFrozenBlock,
  type DocumentExportDataOptions,
} from '@memberjunction/artifacts-core';
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';
import {
  DocumentLiveBlockEngine,
  type DocumentBlockSpec,
  type ParsedDocumentSegment,
  type SlideDeckPptxExportOptions,
} from '@memberjunction/core-entities';

/** Viewer identity and metadata provider used to project frozen snapshots for export. */
export interface FrozenSnapshotViewerOptions extends DocumentExportDataOptions {
  /** Viewer user context for frozen entity snapshot field-level projection. */
  ContextUser?: SlideDeckPptxExportOptions['ContextUser'];
  /** Optional metadata provider for resolving entity field permissions. */
  Provider?: SlideDeckPptxExportOptions['Provider'];
  /** Optional host artifact ID used to verify bound frozen snapshot signatures. */
  HostArtifactID?: string;
}

/** Bind the same viewer projection to preflight and all three export formats. */
export function ViewerExportData(options?: FrozenSnapshotViewerOptions): DocumentExportDataOptions {
  const verifyFrozenSnapshot = (spec: DocumentBlockSpec): boolean => {
    if (IsProtectedDiagramArtifactBlock(spec)) {
      // Pass 2B Patch 6: protected Diagram/Workflow frozen snapshots fail closed when HostArtifactID
      // is absent or host-bound signature/selector verification fails.
      if (!VerifyProtectedDiagramFrozenBlock(spec, options?.HostArtifactID).Valid) {
        return false;
      }
      return options?.VerifyFrozenSnapshot ? options.VerifyFrozenSnapshot(spec) : true;
    }
    if (options?.VerifyFrozenSnapshot) {
      return options.VerifyFrozenSnapshot(spec);
    }
    if (options?.HostArtifactID) {
      return ValidateFrozenBlockSnapshot(
        spec.FrozenSnapshot,
        undefined,
        BuildBlockIdentityBinding(spec, options.HostArtifactID),
      ).Valid;
    }
    return ValidateFrozenBlockSnapshot(
      spec.FrozenSnapshot,
      undefined,
      BuildBlockIdentityBinding(spec),
    ).Valid;
  };
  return {
    ...options,
    VerifyFrozenSnapshot: verifyFrozenSnapshot,
    ProjectFrozenSnapshot: options?.ProjectFrozenSnapshot ?? ((spec) =>
      DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(
        spec,
        options?.ContextUser,
        options?.Provider,
        options?.HostArtifactID,
      )),
  };
}

export function PrepareViewerExport(markdown: string, options?: FrozenSnapshotViewerOptions) {
  return PrepareDocumentExport(markdown, ViewerExportData(options));
}

export type ViewerBlockResolver = ReturnType<typeof PrepareViewerExport>['Resolve'];

/** The rows of a frozen snapshot or a live block result. */
export type BlockRows = NonNullable<DocumentBlockSpec['FrozenSnapshot']>['Rows'];

/** The lines of a document and its MJ block segments, keyed by their 1-based start line. */
export interface MarkdownDocumentLines {
  Lines: string[];
  BlockByStartLine: Map<number, ParsedDocumentSegment>;
}

/** The header cells and body rows of a Markdown table. */
export interface MarkdownTable {
  Headers: string[];
  Rows: string[][];
}

/** A part of a document that starts at one line, and the index of the line after it. */
export interface MarkdownLineRead<T> {
  Value: T;
  NextLineIndex: number;
}

/** A bullet, task or numbered list item. `Checked` is `undefined` when the item is not a task. */
export interface MarkdownListItem {
  Ordered: boolean;
  Number?: string;
  Checked?: boolean;
  Text: string;
}

/** One piece of a line of Markdown text: plain text or a marked part. */
export interface InlineMarkdownToken {
  Kind: 'text' | 'bold' | 'italic' | 'strike' | 'code' | 'link';
  Text: string;
  /** The target of a `link` token. */
  Url?: string;
}

/** Bold, italic, strikethrough, code and `http(s)` link marks. */
const INLINE_TOKEN_PATTERN = /(\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;

/**
 * The lines of a document, with record links changed to their labels and line ends normalized,
 * and its parsed `:::mj-block` segments.
 */
export function ParseMarkdownDocumentLines(markdown: string): MarkdownDocumentLines {
  const normalizedMarkdown = (markdown ?? '').replace(/\r\n?/g, '\n');
  const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(normalizedMarkdown);
  return {
    Lines: normalizedMarkdown.split('\n').map(line => StripDocRecordLinksToPlainText(line)),
    BlockByStartLine: new Map(segments.filter((s) => s.Type === 'mj-block' && s.BlockSpec).map((s) => [s.StartLine, s])),
  };
}

/** True when the line at `lineIdx` starts a Markdown table. */
export function IsMarkdownTableStart(lines: string[], lineIdx: number): boolean {
  const trimmed = lines[lineIdx].trim();
  return (
    trimmed.startsWith('|') &&
    trimmed.includes('|', 1) &&
    (trimmed.endsWith('|') || (lineIdx + 1 < lines.length && isMarkdownTableSeparatorLine(lines[lineIdx + 1].trim())))
  );
}

/** The table that starts at `lineIdx`. */
export function ReadMarkdownTable(lines: string[], lineIdx: number): MarkdownLineRead<MarkdownTable> {
  const tableLines: string[] = [];
  let next = lineIdx;
  while (next < lines.length && lines[next].trim().startsWith('|')) {
    tableLines.push(lines[next].trim());
    next++;
  }
  return { Value: parseMarkdownTableLines(tableLines), NextLineIndex: next };
}

/** The code of the fenced code block whose opening fence is at `lineIdx`. */
export function ReadFencedCode(lines: string[], lineIdx: number): MarkdownLineRead<string> {
  const codeLines: string[] = [];
  let next = lineIdx + 1;
  while (next < lines.length && !lines[next].trim().startsWith('```')) {
    codeLines.push(lines[next]);
    next++;
  }
  if (next < lines.length) {
    next++; // skip the closing fence
  }
  return { Value: codeLines.join('\n'), NextLineIndex: next };
}

/** True for a horizontal rule line such as `---` or `* * *`. */
export function IsHorizontalRuleLine(trimmed: string): boolean {
  return /^(?:[-*_]\s*){3,}$/.test(trimmed);
}

/** The level and text of a heading line, or `null` when the line is not a heading. */
export function ParseMarkdownHeading(trimmed: string): { Level: number; Text: string } | null {
  const match = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  return match ? { Level: match[1].length, Text: match[2].trim() } : null;
}

/** The list item of a line, or `null` when the line is not a list item. */
export function ParseMarkdownListItem(trimmed: string): MarkdownListItem | null {
  const bulletMatch = /^[-*+]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(trimmed);
  if (bulletMatch) {
    const checked = bulletMatch[1] !== undefined ? bulletMatch[1].toLowerCase() === 'x' : undefined;
    return { Ordered: false, Checked: checked, Text: bulletMatch[2] };
  }
  const orderedMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
  return orderedMatch ? { Ordered: true, Number: orderedMatch[1], Text: orderedMatch[2] } : null;
}

/** The plain and marked parts of one line of Markdown text, in order. */
export function SplitInlineMarkdown(text: string): InlineMarkdownToken[] {
  const tokens: InlineMarkdownToken[] = [];
  const tokenRegex = new RegExp(INLINE_TOKEN_PATTERN.source, 'g');
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ Kind: 'text', Text: text.slice(lastIndex, match.index) });
    }
    tokens.push(inlineToken(match));
    lastIndex = tokenRegex.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push({ Kind: 'text', Text: text.slice(lastIndex) });
  }
  return tokens;
}

/** The token of one inline mark found by {@link SplitInlineMarkdown}. */
function inlineToken(match: RegExpExecArray): InlineMarkdownToken {
  if (match[2] !== undefined) {
    return { Kind: 'bold', Text: match[2] };
  }
  if (match[3] !== undefined) {
    return { Kind: 'italic', Text: match[3] };
  }
  if (match[4] !== undefined) {
    return { Kind: 'strike', Text: match[4] };
  }
  if (match[5] !== undefined) {
    return { Kind: 'code', Text: match[5] };
  }
  return { Kind: 'link', Text: match[6], Url: match[7] };
}

function isMarkdownTableSeparatorLine(line: string): boolean {
  const cells = splitEscapedPipeRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/** The cells of a Markdown table row. `\|` is a pipe inside a cell. */
function splitEscapedPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseMarkdownTableLines(lines: string[]): MarkdownTable {
  if (lines.length === 0) {
    return { Headers: [], Rows: [] };
  }
  const headers = splitEscapedPipeRow(lines[0]);
  const bodyStart = lines.length > 1 && isMarkdownTableSeparatorLine(lines[1]) ? 2 : 1;
  return { Headers: headers, Rows: lines.slice(bodyStart).map((line) => splitEscapedPipeRow(line)) };
}
