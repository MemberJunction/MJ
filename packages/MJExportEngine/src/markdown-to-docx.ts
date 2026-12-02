/**
 * @fileoverview Converts a Markdown document, with its `:::mj-block` directives, to a Word (`.docx`)
 * file with the `docx` library. MJ Explorer and server-side exports use the same converter, so both
 * make the same file.
 */

import type * as DocxModule from 'docx';
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';
import {
  DocumentLiveBlockEngine,
  ValidateFrozenBlockSnapshot,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
} from '@memberjunction/core-entities';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from './diagram-png-encoder';
import { IsHtmlCommentLine } from './markdown-export';

/** Options for pictures, live block rows, snapshot checks and live block notes in a `.docx` export. */
export interface DocxExportOptions {
  /** Supplies the PNG bytes of a chart or whiteboard block. Without it, or when it returns nothing, a built-in drawing is used. */
  RasterizeBlockToPng?: (block: DocumentBlockSpec) => Promise<Uint8Array | null>;
  /** Live execution results keyed by `BlockID`, so live blocks include their current rows. */
  LiveBlockResults?: ReadonlyMap<string, DocumentBlockExecutionResult>;
  /** Returns whether a frozen block's snapshot signature is valid. */
  VerifyFrozenSnapshot?: (block: DocumentBlockSpec) => boolean;
  /** Text written under a live block that has no rows in `LiveBlockResults`. */
  LiveBlockNote?: string;
}

type Docx = typeof DocxModule;
type DocxChild = DocxModule.Paragraph | DocxModule.Table;
type DocxInlineRun = DocxModule.TextRun | DocxModule.ExternalHyperlink;
type BlockRows = NonNullable<DocumentBlockSpec['FrozenSnapshot']>['Rows'];

/** Size of a block picture in the Word file, in pixels: about the text width of a page, at 2:1. */
const BLOCK_PICTURE_WIDTH = 520;
const BLOCK_PICTURE_HEIGHT = 260;

/** Text of a horizontal rule. Word has no Markdown rule, so a line of box-drawing characters stands in. */
const HORIZONTAL_RULE_TEXT = '────────────────────────────────────────';

// dynamic-import: docx (~250KB OOXML archive builder) is deferred until .docx export is invoked to avoid eager bundle cost (Rule 8 #3)
let docxModulePromise: Promise<Docx> | null = null;
function loadDocxModule(): Promise<Docx> {
  if (!docxModulePromise) {
    docxModulePromise = import('docx').catch((err) => {
      docxModulePromise = null;
      throw err;
    });
  }
  return docxModulePromise;
}

/**
 * Converts a Markdown document, including `:::mj-block` directives, to `.docx` bytes. Record links
 * become their labels. A block gets a heading line, its picture when it is a chart or whiteboard, and
 * its rows when it has a frozen snapshot or a live result.
 *
 * @param markdown Document Markdown content
 * @param title Document title
 * @returns The bytes of the `.docx` archive
 */
export async function ConvertMarkdownToDocxBytes(
  markdown: string,
  title = 'Document',
  options?: DocxExportOptions,
): Promise<Uint8Array> {
  const docx = await loadDocxModule();
  const children = await buildDocumentChildren(docx, markdown, options);
  const doc = new docx.Document({
    title,
    sections: [{ properties: {}, children: children.length > 0 ? children : [new docx.Paragraph({ text: '' })] }],
  });
  return new Uint8Array(await docx.Packer.toArrayBuffer(doc));
}

/** The paragraphs and tables of the document, in order. */
async function buildDocumentChildren(docx: Docx, markdown: string, options?: DocxExportOptions): Promise<DocxChild[]> {
  const normalizedMarkdown = StripDocRecordLinksToPlainText((markdown ?? '').replace(/\r\n?/g, '\n'));
  const lines = normalizedMarkdown.split('\n');
  const segments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(normalizedMarkdown);
  const blockByStartLine = new Map(segments.filter((s) => s.Type === 'mj-block' && s.BlockSpec).map((s) => [s.StartLine, s]));
  const children: DocxChild[] = [];
  let lineIdx = 0;
  while (lineIdx < lines.length) {
    const blockSeg = blockByStartLine.get(lineIdx + 1);
    if (blockSeg?.BlockSpec) {
      children.push(...(await buildBlockChildren(docx, blockSeg.BlockSpec, options)));
      lineIdx = blockSeg.EndLine;
      continue;
    }
    lineIdx = appendMarkdownLines(docx, lines, lineIdx, children);
  }
  return children;
}

/** The heading line of a block, then its picture, then its rows or the live block note. */
async function buildBlockChildren(docx: Docx, block: DocumentBlockSpec, options?: DocxExportOptions): Promise<DocxChild[]> {
  const { Paragraph, TextRun } = docx;
  const children: DocxChild[] = [
    new Paragraph({
      children: [new TextRun({ text: `[MJ ${block.Kind} Block: ${blockTitle(block)}] (${blockModeText(block, options)})`, bold: true })],
      spacing: { before: 160, after: 80 },
    }),
  ];
  const picture = await buildBlockPicture(docx, block, options);
  if (picture) {
    children.push(picture);
  }
  const table = buildBlockTable(docx, block, options);
  if (table) {
    children.push(table);
  } else if (block.Mode !== 'Frozen' && options?.LiveBlockNote) {
    children.push(new Paragraph({ children: [new TextRun({ text: options.LiveBlockNote, italics: true })], spacing: { after: 120 } }));
  }
  return children;
}

function blockTitle(block: DocumentBlockSpec): string {
  return block.Title ?? block.EntityName ?? block.QueryName ?? block.ArtifactType ?? block.BlockID;
}

/** "Live MJ Block", or the frozen snapshot's date, with who froze it when the snapshot is verified. */
function blockModeText(block: DocumentBlockSpec, options?: DocxExportOptions): string {
  if (block.Mode !== 'Frozen') {
    return 'Live MJ Block';
  }
  const frozenAt = block.FrozenSnapshot?.FrozenAt ?? 'recorded';
  if (!isFrozenSnapshotVerified(block, options)) {
    return `Frozen snapshot (${frozenAt}) — Unverified Snapshot (signature missing or invalid)`;
  }
  const frozenBy = block.FrozenSnapshot?.FrozenByUserName || block.FrozenSnapshot?.FrozenByUserID;
  return `Frozen snapshot (${frozenAt}${frozenBy ? ` by ${frozenBy}` : ''})`;
}

function isFrozenSnapshotVerified(block: DocumentBlockSpec, options?: DocxExportOptions): boolean {
  if (options?.VerifyFrozenSnapshot) {
    return options.VerifyFrozenSnapshot(block);
  }
  return (
    ValidateFrozenBlockSnapshot(block.FrozenSnapshot).Valid &&
    Boolean(block.FrozenSnapshot?.SnapshotContentHash?.startsWith('hmac-sha256:'))
  );
}

/** The picture of a chart or whiteboard block, or `null` for other blocks. */
async function buildBlockPicture(
  docx: Docx,
  block: DocumentBlockSpec,
  options?: DocxExportOptions,
): Promise<DocxModule.Paragraph | null> {
  if (!IsVisualDiagramOrChartBlock(block)) {
    return null;
  }
  let pngBytes = (await options?.RasterizeBlockToPng?.(block)) ?? null;
  if (!pngBytes || pngBytes.byteLength === 0) {
    pngBytes = RasterizeBlockDiagramToPng(block);
  }
  if (!pngBytes || pngBytes.byteLength === 0 || !docx.ImageRun) {
    return null;
  }
  return new docx.Paragraph({
    children: [
      new docx.ImageRun({
        type: 'png',
        data: pngBytes,
        transformation: { width: BLOCK_PICTURE_WIDTH, height: BLOCK_PICTURE_HEIGHT },
      }),
    ],
    spacing: { before: 80, after: 120 },
  });
}

/** The rows of a frozen snapshot, or of a live result, as a table. `null` when there are none. */
function buildBlockTable(docx: Docx, block: DocumentBlockSpec, options?: DocxExportOptions): DocxModule.Table | null {
  const snapshot = block.FrozenSnapshot;
  if (snapshot && snapshot.Columns.length > 0) {
    return buildDocxTable(docx, snapshot.Columns.map((c) => c.Name), snapshot.Rows);
  }
  const liveResult = block.Mode !== 'Frozen' ? options?.LiveBlockResults?.get(block.BlockID) : undefined;
  if (liveResult?.Success && liveResult.Columns.length > 0 && liveResult.Rows.length > 0) {
    return buildDocxTable(docx, liveResult.Columns.map((c) => c.Name), liveResult.Rows);
  }
  return null;
}

/**
 * Adds the Word content of the Markdown line at `lineIdx`, and of the lines after it when it starts
 * a table or a fenced code block.
 *
 * @returns The index of the next line to read.
 */
function appendMarkdownLines(docx: Docx, lines: string[], lineIdx: number, children: DocxChild[]): number {
  const trimmed = lines[lineIdx].trim();
  if (trimmed.length === 0 || IsHtmlCommentLine(trimmed)) {
    return lineIdx + 1;
  }
  if (isMarkdownTableStart(lines, lineIdx)) {
    return appendMarkdownTable(docx, lines, lineIdx, children);
  }
  if (trimmed.startsWith('```')) {
    return appendFencedCodeBlock(docx, lines, lineIdx, children);
  }
  children.push(buildLineParagraph(docx, trimmed));
  return lineIdx + 1;
}

function isMarkdownTableStart(lines: string[], lineIdx: number): boolean {
  const trimmed = lines[lineIdx].trim();
  return (
    trimmed.startsWith('|') &&
    trimmed.includes('|', 1) &&
    (trimmed.endsWith('|') ||
      (lineIdx + 1 < lines.length && isMarkdownTableSeparatorLine(lines[lineIdx + 1].trim())))
  );
}

function appendMarkdownTable(docx: Docx, lines: string[], lineIdx: number, children: DocxChild[]): number {
  const tableLines: string[] = [];
  let next = lineIdx;
  while (next < lines.length && lines[next].trim().startsWith('|')) {
    tableLines.push(lines[next].trim());
    next++;
  }
  const parsedTable = parseMarkdownTableLines(tableLines);
  if (parsedTable.headers.length > 0) {
    children.push(buildDocxTableFromCells(docx, parsedTable.headers, parsedTable.rows));
  }
  return next;
}

function appendFencedCodeBlock(docx: Docx, lines: string[], lineIdx: number, children: DocxChild[]): number {
  const codeLines: string[] = [];
  let next = lineIdx + 1;
  while (next < lines.length && !lines[next].trim().startsWith('```')) {
    codeLines.push(lines[next]);
    next++;
  }
  if (next < lines.length) {
    next++; // skip the closing fence
  }
  children.push(
    new docx.Paragraph({
      children: [new docx.TextRun({ text: codeLines.join('\n'), font: 'Courier New', size: 20 })],
      spacing: { before: 120, after: 120 },
    }),
  );
  return next;
}

/** One Markdown line as a paragraph: a rule, heading, list item, quote or plain text. */
function buildLineParagraph(docx: Docx, trimmed: string): DocxModule.Paragraph {
  const { Paragraph, TextRun } = docx;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
    return new Paragraph({
      children: [new TextRun({ text: HORIZONTAL_RULE_TEXT, color: '999999' })],
      spacing: { before: 120, after: 120 },
    });
  }
  const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  if (headingMatch) {
    return new Paragraph({
      children: parseInlineTextRuns(docx, headingMatch[2].trim()),
      heading: mapHeadingLevel(docx, headingMatch[1].length),
      spacing: { before: 200, after: 100 },
    });
  }
  const listItem = buildListItemParagraph(docx, trimmed);
  if (listItem) {
    return listItem;
  }
  if (trimmed.startsWith('>')) {
    return new Paragraph({
      children: parseInlineTextRuns(docx, trimmed.replace(/^>\s*/, '')),
      indent: { left: 480 },
      spacing: { before: 80, after: 80 },
    });
  }
  return new Paragraph({ children: parseInlineTextRuns(docx, trimmed), spacing: { after: 120 } });
}

/** A bullet, task or numbered list item, or `null` when the line is not one. */
function buildListItemParagraph(docx: Docx, trimmed: string): DocxModule.Paragraph | null {
  const { Paragraph, TextRun } = docx;
  const bulletMatch = /^[-*+]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(trimmed);
  if (bulletMatch) {
    const checkbox = bulletMatch[1] !== undefined ? (bulletMatch[1].toLowerCase() === 'x' ? '☑ ' : '☐ ') : '';
    return new Paragraph({ children: parseInlineTextRuns(docx, `${checkbox}${bulletMatch[2]}`), bullet: { level: 0 } });
  }
  const orderedMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
  if (orderedMatch) {
    return new Paragraph({
      children: [new TextRun({ text: `${orderedMatch[1]}. `, bold: true }), ...parseInlineTextRuns(docx, orderedMatch[2])],
      indent: { left: 360 },
      spacing: { after: 60 },
    });
  }
  return null;
}

function mapHeadingLevel(docx: Docx, level: number): (typeof DocxModule.HeadingLevel)[keyof typeof DocxModule.HeadingLevel] {
  const { HeadingLevel } = docx;
  switch (level) {
    case 1:
      return HeadingLevel.HEADING_1;
    case 2:
      return HeadingLevel.HEADING_2;
    case 3:
      return HeadingLevel.HEADING_3;
    case 4:
      return HeadingLevel.HEADING_4;
    case 5:
      return HeadingLevel.HEADING_5;
    default:
      return HeadingLevel.HEADING_6;
  }
}

/** Bold, italic, strikethrough, code and link runs of one line of Markdown text. */
function parseInlineTextRuns(docx: Docx, text: string): DocxInlineRun[] {
  const { TextRun } = docx;
  const runs: DocxInlineRun[] = [];
  const tokenRegex = /(\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(new TextRun({ text: text.slice(lastIndex, match.index) }));
    }
    runs.push(inlineRun(docx, match));
    lastIndex = tokenRegex.lastIndex;
  }
  if (lastIndex < text.length) {
    runs.push(new TextRun({ text: text.slice(lastIndex) }));
  }
  return runs.length > 0 ? runs : [new TextRun({ text })];
}

/** The run of one inline Markdown token found by {@link parseInlineTextRuns}. */
function inlineRun(docx: Docx, match: RegExpExecArray): DocxInlineRun {
  const { TextRun, ExternalHyperlink } = docx;
  if (match[2] !== undefined) {
    return new TextRun({ text: match[2], bold: true });
  }
  if (match[3] !== undefined) {
    return new TextRun({ text: match[3], italics: true });
  }
  if (match[4] !== undefined) {
    return new TextRun({ text: match[4], strike: true });
  }
  if (match[5] !== undefined) {
    return new TextRun({ text: match[5], font: 'Courier New' });
  }
  if (match[7] !== undefined && ExternalHyperlink) {
    return new ExternalHyperlink({ link: match[7], children: [new TextRun({ text: match[6], style: 'Hyperlink' })] });
  }
  return new TextRun({ text: match[6] });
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

function parseMarkdownTableLines(lines: string[]): { headers: string[]; rows: string[][] } {
  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = splitEscapedPipeRow(lines[0]);
  const bodyStart = lines.length > 1 && isMarkdownTableSeparatorLine(lines[1]) ? 2 : 1;
  const rows = lines.slice(bodyStart).map((line) => splitEscapedPipeRow(line));
  return { headers, rows };
}

function buildDocxTable(docx: Docx, columns: string[], rows: BlockRows): DocxModule.Table {
  const cellMatrix = rows.map((r) => columns.map((col) => (r[col] == null ? '' : String(r[col]))));
  return buildDocxTableFromCells(docx, columns, cellMatrix);
}

/** A full-width table with a bold header row and single borders. */
function buildDocxTableFromCells(docx: Docx, headers: string[], rows: string[][]): DocxModule.Table {
  const { Table, TableRow, TableCell, Paragraph, TextRun, WidthType, BorderStyle } = docx;
  const headerRow = new TableRow({
    children: headers.map((h) => new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: h, bold: true })] })] })),
  });
  const dataRows = rows.map(
    (r) =>
      new TableRow({
        children: headers.map(
          (_, idx) => new TableCell({ children: [new Paragraph({ children: parseInlineTextRuns(docx, r[idx] ?? '') })] }),
        ),
      }),
  );
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 1 },
      bottom: { style: BorderStyle.SINGLE, size: 1 },
      left: { style: BorderStyle.SINGLE, size: 1 },
      right: { style: BorderStyle.SINGLE, size: 1 },
    },
    rows: [headerRow, ...dataRows],
  });
}
