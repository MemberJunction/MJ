/**
 * @fileoverview Converts a Markdown document, with its `:::mj-block` directives, to a Word (`.docx`)
 * file with the `docx` library. MJ Explorer and server-side exports use the same converter, so both
 * make the same file.
 */

import type * as DocxModule from 'docx';
import { IsProtectedDiagramArtifactBlock } from '@memberjunction/artifacts-core';
import type { DocumentBlockExecutionResult, DocumentBlockSpec } from '@memberjunction/core-entities';
import {
  BuildLabeledDiagramStructuralFallback,
  BuildOoxmlSvgFallbackPng,
  ResolveProtectedDiagramEmbedForExport,
} from './diagram-embed-export.js';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from './diagram-png-encoder';
import { IsHtmlCommentLine } from './markdown-export';
import {
  IsHorizontalRuleLine,
  IsMarkdownTableStart,
  ParseMarkdownDocumentLines,
  ParseMarkdownHeading,
  ParseMarkdownListItem,
  ReadFencedCode,
  ReadMarkdownTable,
  PrepareViewerExport,
  type ViewerBlockResolver,
  SplitInlineMarkdown,
  type BlockRows,
  type FrozenSnapshotViewerOptions,
  type InlineMarkdownToken,
} from './markdown-document-parts';

/** Options for pictures, live block rows, snapshot checks and live block notes in a `.docx` export. */
export interface DocxExportOptions extends FrozenSnapshotViewerOptions {
  /** Supplies the PNG bytes of a chart or whiteboard block. Without it, or when it returns nothing, a built-in drawing is used. */
  RasterizeBlockToPng?: (block: DocumentBlockSpec, result?: DocumentBlockExecutionResult) => Promise<Uint8Array | null>;
  /** Text written under a live block that has no rows in `LiveBlockResults`. */
  LiveBlockNote?: string;
  /** Refuse to write Word bytes if the document fails preflight. */
  Strict?: boolean;
}

type Docx = typeof DocxModule;
type DocxChild = DocxModule.Paragraph | DocxModule.Table;
type DocxInlineRun = DocxModule.TextRun | DocxModule.ExternalHyperlink;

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

/** XML 1.0 forbids C0 control characters other than tab, LF, and CR, plus U+FFFE/U+FFFF. */
const ILLEGAL_XML_CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function sanitizeXmlText(text: string): string {
  return text.replace(ILLEGAL_XML_CONTROL_CHARS, '');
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
  const safeMarkdown = sanitizeXmlText(markdown);
  const prepared = PrepareViewerExport(safeMarkdown, options);
  const docx = await loadDocxModule();
  const safeTitle = sanitizeXmlText(title);
  const safeOptions = options?.LiveBlockNote ? { ...options, LiveBlockNote: sanitizeXmlText(options.LiveBlockNote) } : options;
  const children = await buildDocumentChildren(docx, prepared.Markdown, prepared.Resolve, safeOptions);
  const doc = new docx.Document({
    title: safeTitle,
    sections: [{ properties: {}, children: children.length > 0 ? children : [new docx.Paragraph({ text: '' })] }],
  });
  return new Uint8Array(await docx.Packer.toArrayBuffer(doc));
}

/** The paragraphs and tables of the document, in order. */
async function buildDocumentChildren(docx: Docx, markdown: string, resolve: ViewerBlockResolver, options?: DocxExportOptions): Promise<DocxChild[]> {
  const { Lines: lines, BlockByStartLine: blockByStartLine } = ParseMarkdownDocumentLines(markdown);
  const children: DocxChild[] = [];
  let lineIdx = 0;
  while (lineIdx < lines.length) {
    const blockSeg = blockByStartLine.get(lineIdx + 1);
    if (blockSeg?.BlockSpec) {
      children.push(...(await buildBlockChildren(docx, blockSeg.BlockSpec, resolve, options)));
      lineIdx = blockSeg.EndLine;
      continue;
    }
    lineIdx = appendMarkdownLines(docx, lines, lineIdx, children);
  }
  return children;
}

/** The heading line of a block, then its picture, then its rows or the live block note. */
async function buildBlockChildren(docx: Docx, block: DocumentBlockSpec, resolve: ViewerBlockResolver, options?: DocxExportOptions): Promise<DocxChild[]> {
  const { Paragraph, TextRun } = docx;
  const { Block: safe, Issue, Result } = resolve(block);
  const snap = safe.FrozenSnapshot;
  const mode = snap ? `Frozen snapshot (${snap.FrozenAt} by ${snap.FrozenByUserName || snap.FrozenByUserID})`
    : block.Mode === 'Frozen' ? 'Frozen snapshot restricted.' : 'Live MJ Block';
  const title = safe.Title ?? safe.EntityName ?? safe.QueryName ?? safe.ArtifactType ?? safe.BlockID;
  const children: DocxChild[] = [
    new Paragraph({
      children: [new TextRun({ text: `[MJ ${safe.Kind} Block: ${title}] (${mode})`, bold: true })],
      spacing: { before: 160, after: 80 },
    }),
  ];
  if (Issue) children.push(new Paragraph({ text: Issue.Message }));
  if (IsProtectedDiagramArtifactBlock(block)) {
    const resolved = ResolveProtectedDiagramEmbedForExport(safe, Result, {
      HostArtifactID: options?.HostArtifactID,
      Strict: options?.Strict,
      VerifyFrozenSnapshot: options?.VerifyFrozenSnapshot,
    });
    if (resolved.SvgMarkup && docx.ImageRun) {
      const svgBytes = new TextEncoder().encode(resolved.SvgMarkup);
      const fallbackPng = BuildOoxmlSvgFallbackPng(resolved.Scene);
      children.push(
        new Paragraph({
          children: [
            new docx.ImageRun({
              type: 'svg',
              data: svgBytes,
              fallback: {
                type: 'png',
                data: fallbackPng,
              },
              transformation: { width: BLOCK_PICTURE_WIDTH, height: BLOCK_PICTURE_HEIGHT },
            }),
          ],
          spacing: { before: 80, after: 80 },
        }),
      );
      for (const summaryLine of resolved.SummaryLines) {
        children.push(
          new Paragraph({
            children: [new TextRun({ text: sanitizeXmlText(summaryLine), italics: true })],
            spacing: { after: 60 },
          }),
        );
      }
    } else if (resolved.Scene) {
      const fallback = BuildLabeledDiagramStructuralFallback(resolved, 'docx', safe);
      children.push(new Paragraph({ children: [new TextRun({ text: sanitizeXmlText(fallback.Heading), bold: true })] }));
      for (const line of fallback.Lines) {
        children.push(new Paragraph({ text: sanitizeXmlText(line) }));
      }
      children.push(new Paragraph({ children: [new TextRun({ text: sanitizeXmlText(fallback.Warning), italics: true })] }));
    } else if (!Issue && resolved.BlockedReason) {
      children.push(new Paragraph({ text: sanitizeXmlText(resolved.BlockedReason) }));
    }
  } else if (Result) {
    const picture = await buildBlockPicture(docx, safe, Result, options);
    if (picture) children.push(picture);
  }
  if (Result?.Columns.length && Result.Rows.length) {
    children.push(buildDocxTable(docx, Result.Columns.map((c) => sanitizeXmlText(c.Name)), Result.Rows));
  } else if (block.Mode !== 'Frozen' && options?.LiveBlockNote) {
    children.push(new Paragraph({ children: [new TextRun({ text: options.LiveBlockNote, italics: true })], spacing: { after: 120 } }));
  }
  return children;
}

/** The picture of a chart or whiteboard block, or `null` for other blocks. */
async function buildBlockPicture(
  docx: Docx,
  block: DocumentBlockSpec,
  result: DocumentBlockExecutionResult,
  options?: DocxExportOptions,
): Promise<DocxModule.Paragraph | null> {
  if (!IsVisualDiagramOrChartBlock(block)) {
    return null;
  }
  let pngBytes = (await options?.RasterizeBlockToPng?.(block, result)) ?? null;
  if (!pngBytes || pngBytes.byteLength === 0) {
    pngBytes = RasterizeBlockDiagramToPng(block, undefined, result);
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
  if (IsMarkdownTableStart(lines, lineIdx)) {
    return appendMarkdownTable(docx, lines, lineIdx, children);
  }
  if (trimmed.startsWith('```')) {
    return appendFencedCodeBlock(docx, lines, lineIdx, children);
  }
  children.push(buildLineParagraph(docx, trimmed));
  return lineIdx + 1;
}

function appendMarkdownTable(docx: Docx, lines: string[], lineIdx: number, children: DocxChild[]): number {
  const { Value: table, NextLineIndex } = ReadMarkdownTable(lines, lineIdx);
  if (table.Headers.length > 0) {
    children.push(buildDocxTableFromCells(docx, table.Headers, table.Rows));
  }
  return NextLineIndex;
}

function appendFencedCodeBlock(docx: Docx, lines: string[], lineIdx: number, children: DocxChild[]): number {
  const { Value: code, NextLineIndex } = ReadFencedCode(lines, lineIdx);
  children.push(
    new docx.Paragraph({
      children: [new docx.TextRun({ text: code, font: 'Courier New', size: 20 })],
      spacing: { before: 120, after: 120 },
    }),
  );
  return NextLineIndex;
}

/** One Markdown line as a paragraph: a rule, heading, list item, quote or plain text. */
function buildLineParagraph(docx: Docx, trimmed: string): DocxModule.Paragraph {
  const { Paragraph, TextRun } = docx;
  if (IsHorizontalRuleLine(trimmed)) {
    return new Paragraph({
      children: [new TextRun({ text: HORIZONTAL_RULE_TEXT, color: '999999' })],
      spacing: { before: 120, after: 120 },
    });
  }
  const heading = ParseMarkdownHeading(trimmed);
  if (heading) {
    return new Paragraph({
      children: parseInlineTextRuns(docx, heading.Text),
      heading: mapHeadingLevel(docx, heading.Level),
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
  const item = ParseMarkdownListItem(trimmed);
  if (!item) {
    return null;
  }
  if (!item.Ordered) {
    const checkbox = item.Checked === undefined ? '' : item.Checked ? '☑ ' : '☐ ';
    return new Paragraph({ children: parseInlineTextRuns(docx, `${checkbox}${item.Text}`), bullet: { level: 0 } });
  }
  return new Paragraph({
    children: [new TextRun({ text: `${item.Number}. `, bold: true }), ...parseInlineTextRuns(docx, item.Text)],
    indent: { left: 360 },
    spacing: { after: 60 },
  });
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
  const runs = SplitInlineMarkdown(text).map((token) => inlineRun(docx, token));
  return runs.length > 0 ? runs : [new docx.TextRun({ text })];
}

/** The run of one inline Markdown token. */
function inlineRun(docx: Docx, token: InlineMarkdownToken): DocxInlineRun {
  const { TextRun, ExternalHyperlink } = docx;
  switch (token.Kind) {
    case 'bold':
      return new TextRun({ text: token.Text, bold: true });
    case 'italic':
      return new TextRun({ text: token.Text, italics: true });
    case 'strike':
      return new TextRun({ text: token.Text, strike: true });
    case 'code':
      return new TextRun({ text: token.Text, font: 'Courier New' });
    case 'link':
      return token.Url && ExternalHyperlink
        ? new ExternalHyperlink({ link: token.Url, children: [new TextRun({ text: token.Text, style: 'Hyperlink' })] })
        : new TextRun({ text: token.Text });
    default:
      return new TextRun({ text: token.Text });
  }
}

function buildDocxTable(docx: Docx, columns: string[], rows: BlockRows): DocxModule.Table {
  const cellMatrix = rows.map((r) => columns.map((col) => (r[col] == null ? '' : sanitizeXmlText(String(r[col])))));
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
