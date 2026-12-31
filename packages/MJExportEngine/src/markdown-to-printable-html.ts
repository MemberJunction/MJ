/**
 * @fileoverview Converts a Markdown document, with its `:::mj-block` directives, to a complete HTML
 * page for printing to PDF. The page has the same structure and print styles as the PDF export of
 * MJ Explorer. It holds no scripts and loads nothing from outside the page.
 */

import { IsProtectedDiagramArtifactBlock } from '@memberjunction/artifacts-core';
import type { DocumentBlockExecutionResult, DocumentBlockSpec } from '@memberjunction/core-entities';
import { ResolveProtectedDiagramEmbedForExport } from './diagram-embed-export.js';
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
  type MarkdownLineRead,
  type MarkdownTable,
} from './markdown-document-parts';

/** Options for the printable HTML page of a Markdown document. */
export interface PrintableHtmlOptions extends FrozenSnapshotViewerOptions {
  /** Text shown under the title of a live MJ block, which has no data on the server. */
  LiveBlockNote?: string;
  /** Page orientation of the A4 pages. Default 'portrait'. */
  Orientation?: 'portrait' | 'landscape';
}

/** The callout types of MJ documents. A quote with no type mark is a `NOTE`. */
const CALLOUT_TYPES = new Set(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']);

/** The page allows only inline styles and `data:` images. */
const PAGE_CONTENT_SECURITY_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

/**
 * Converts a Markdown document, including `:::mj-block` directives, to a complete HTML page with
 * A4 print styles. Record links become their labels and lines that hold only an HTML comment are
 * left out. A block shows its title, its picture when it is a chart or whiteboard, and its frozen
 * rows or the live block note. All document text is HTML-escaped.
 *
 * @param markdown Document Markdown content
 * @param title Document title, used as the page title
 * @param options Live block note and page orientation
 * @returns The HTML page
 */
export async function ConvertMarkdownToPrintableHtml(markdown: string, title: string, options?: PrintableHtmlOptions): Promise<string> {
  const prepared = PrepareViewerExport(markdown, options);
  const body = buildPrintableBody(prepared.Markdown, prepared.Resolve, options);
  const orientation = options?.Orientation === 'landscape' ? 'landscape' : 'portrait';
  return [
    '<!DOCTYPE html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_CONTENT_SECURITY_POLICY}">`,
    `<title>${escapeHtml(title || 'Document')}</title>`,
    `<style>\n${buildPrintCss(orientation)}\n</style>`,
    '</head>',
    `<body>\n${body}\n</body>`,
    '</html>',
  ].join('\n');
}

/** The print styles of the MJ Explorer PDF export, for the given page orientation. */
function buildPrintCss(orientation: 'portrait' | 'landscape'): string {
  return [
    `@page { size: A4 ${orientation}; margin: 18mm; }`,
    'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.65; font-size: 13px; color: #111; }',
    'h1, h2, h3, h4 { margin-top: 1.4em; margin-bottom: 0.45em; font-weight: 700; }',
    'table { border-collapse: collapse; width: 100%; margin: 12px 0; }',
    'th, td { border: 1px solid rgba(0, 0, 0, 0.25); padding: 6px 10px; text-align: left; }',
    'th { background: rgba(0, 0, 0, 0.05); font-weight: 600; }',
    'pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(0, 0, 0, 0.05); border-radius: 4px; }',
    'pre { padding: 10px 12px; overflow-x: auto; }',
    'blockquote { border-left: 3px solid rgba(0, 0, 0, 0.4); margin: 10px 0; padding: 6px 12px; background: rgba(0, 0, 0, 0.03); }',
    'img { max-width: 100%; }',
  ].join('\n');
}

/** The HTML elements of the document, one per line. */
function buildPrintableBody(markdown: string, resolve: ViewerBlockResolver, options?: PrintableHtmlOptions): string {
  const { Lines: lines, BlockByStartLine: blockByStartLine } = ParseMarkdownDocumentLines(markdown);
  const isBlockStart = (lineIdx: number): boolean => blockByStartLine.has(lineIdx + 1);
  const parts: string[] = [];
  let lineIdx = 0;
  while (lineIdx < lines.length) {
    const blockSeg = blockByStartLine.get(lineIdx + 1);
    if (blockSeg?.BlockSpec) {
      parts.push(buildBlockHtml(blockSeg.BlockSpec, resolve, options));
      lineIdx = blockSeg.EndLine;
      continue;
    }
    const read = readMarkdownElement(lines, lineIdx, isBlockStart);
    if (read.Value) {
      parts.push(read.Value);
    }
    lineIdx = read.NextLineIndex;
  }
  return parts.join('\n');
}

/**
 * The HTML element of the Markdown that starts at `lineIdx`. The value is empty for a blank line
 * or a line that holds only an HTML comment.
 */
function readMarkdownElement(lines: string[], lineIdx: number, isBlockStart: (lineIdx: number) => boolean): MarkdownLineRead<string> {
  const trimmed = lines[lineIdx].trim();
  if (trimmed.length === 0 || IsHtmlCommentLine(trimmed)) {
    return { Value: '', NextLineIndex: lineIdx + 1 };
  }
  if (IsMarkdownTableStart(lines, lineIdx)) {
    const table = ReadMarkdownTable(lines, lineIdx);
    return { Value: table.Value.Headers.length > 0 ? markdownTableHtml(table.Value) : '', NextLineIndex: table.NextLineIndex };
  }
  if (trimmed.startsWith('```')) {
    const code = ReadFencedCode(lines, lineIdx);
    return { Value: `<pre><code>${escapeHtml(code.Value)}</code></pre>`, NextLineIndex: code.NextLineIndex };
  }
  if (IsHorizontalRuleLine(trimmed)) {
    return { Value: '<hr>', NextLineIndex: lineIdx + 1 };
  }
  const heading = ParseMarkdownHeading(trimmed);
  if (heading) {
    return { Value: `<h${heading.Level}>${inlineHtml(heading.Text)}</h${heading.Level}>`, NextLineIndex: lineIdx + 1 };
  }
  if (ParseMarkdownListItem(trimmed)) {
    return readListHtml(lines, lineIdx);
  }
  if (trimmed.startsWith('>')) {
    return readCalloutHtml(lines, lineIdx);
  }
  return readParagraphHtml(lines, lineIdx, isBlockStart);
}

/** The list of the list items that start at `lineIdx`, as `<ul>` or `<ol>`. */
function readListHtml(lines: string[], lineIdx: number): MarkdownLineRead<string> {
  const first = ParseMarkdownListItem(lines[lineIdx].trim());
  const ordered = Boolean(first?.Ordered);
  const items: string[] = [];
  let next = lineIdx;
  let item = first;
  while (item && item.Ordered === ordered) {
    const checkbox = item.Checked === undefined ? '' : `[${item.Checked ? 'x' : ' '}] `;
    items.push(`<li>${escapeHtml(checkbox)}${inlineHtml(item.Text)}</li>`);
    next++;
    item = next < lines.length ? ParseMarkdownListItem(lines[next].trim()) : null;
  }
  const tag = ordered ? 'ol' : 'ul';
  return { Value: `<${tag}>${items.join('')}</${tag}>`, NextLineIndex: next };
}

/** The quote lines that start at `lineIdx`, as a callout with its type. */
function readCalloutHtml(lines: string[], lineIdx: number): MarkdownLineRead<string> {
  const quoteLines: string[] = [];
  let next = lineIdx;
  while (next < lines.length && lines[next].trim().startsWith('>')) {
    quoteLines.push(lines[next].trim().replace(/^>\s?/, ''));
    next++;
  }
  let calloutType = 'NOTE';
  const typeMatch = /^\[!([A-Za-z]+)\]\s*(.*)$/.exec(quoteLines[0].trim());
  if (typeMatch && CALLOUT_TYPES.has(typeMatch[1].toUpperCase())) {
    calloutType = typeMatch[1].toUpperCase();
    quoteLines[0] = typeMatch[2];
  }
  const bodyLines = quoteLines.map((line) => line.trim()).filter((line) => line.length > 0);
  const body = bodyLines.map((line) => inlineHtml(line)).join('<br>');
  return { Value: `<blockquote><strong>${calloutType}:</strong> ${body}</blockquote>`, NextLineIndex: next };
}

/** The plain text lines that start at `lineIdx`, as one paragraph with a `<br>` between lines. */
function readParagraphHtml(lines: string[], lineIdx: number, isBlockStart: (lineIdx: number) => boolean): MarkdownLineRead<string> {
  const textLines = [inlineHtml(lines[lineIdx].trim())];
  let next = lineIdx + 1;
  while (next < lines.length && !isBlockStart(next) && isParagraphContinuation(lines, next)) {
    textLines.push(inlineHtml(lines[next].trim()));
    next++;
  }
  return { Value: `<p>${textLines.join('<br>')}</p>`, NextLineIndex: next };
}

/** True when the line at `lineIdx` is plain text that continues the paragraph above it. */
function isParagraphContinuation(lines: string[], lineIdx: number): boolean {
  const trimmed = lines[lineIdx].trim();
  return (
    trimmed.length > 0 &&
    !IsHtmlCommentLine(trimmed) &&
    !IsMarkdownTableStart(lines, lineIdx) &&
    !trimmed.startsWith('```') &&
    !trimmed.startsWith('>') &&
    !IsHorizontalRuleLine(trimmed) &&
    !ParseMarkdownHeading(trimmed) &&
    !ParseMarkdownListItem(trimmed)
  );
}

/** A Markdown table as `<table>` with a `<thead>` row. */
function markdownTableHtml(table: MarkdownTable): string {
  const headerCells = table.Headers.map((h) => `<th>${inlineHtml(h)}</th>`).join('');
  const bodyRows = table.Rows.map((row) => `<tr>${table.Headers.map((_, idx) => `<td>${inlineHtml(row[idx] ?? '')}</td>`).join('')}</tr>`);
  return `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows.join('')}</tbody></table>`;
}

/** An MJ block: its title, its mode or artifact type, its picture, and its rows or the live block note. */
function buildBlockHtml(block: DocumentBlockSpec, resolve: ViewerBlockResolver, options?: PrintableHtmlOptions): string {
  const parts = [`<h3>${escapeHtml(block.Title || block.EntityName || block.QueryName || block.Kind)}</h3>`];
  const { Block: safe, Result, Issue } = resolve(block);
  if (block.Kind === 'Artifact') {
    parts.push(`<p>Embedded ${escapeHtml(block.ArtifactType?.trim() || 'Whiteboard')} Artifact</p>`);
  } else if (safe.FrozenSnapshot) {
    const snap = safe.FrozenSnapshot;
    parts.push(`<p><em>Frozen snapshot (${escapeHtml(snap.FrozenAt)} by ${escapeHtml(snap.FrozenByUserName || snap.FrozenByUserID)})</em></p>`);
  } else if (block.Mode === 'Frozen') {
    parts.push('<p><em>Frozen snapshot restricted.</em></p>');
  } else {
    parts.push(`<p><em>Live MJ Block (${escapeHtml(block.Kind)})</em></p>`);
  }
  if (Issue) parts.push(`<p><em>${escapeHtml(Issue.Message)}</em></p>`);
  if (IsProtectedDiagramArtifactBlock(block)) {
    const resolved = ResolveProtectedDiagramEmbedForExport(safe, Result, {
      HostArtifactID: options?.HostArtifactID,
      Strict: options?.Strict,
      VerifyFrozenSnapshot: options?.VerifyFrozenSnapshot,
    });
    if (resolved.SvgMarkup) {
      const caption = resolved.SummaryLines.join(' · ');
      parts.push(
        `<figure class="mj-print-diagram" role="img" aria-label="${escapeHtml(block.Title || resolved.LeafType || 'Diagram')}">` +
        `${resolved.SvgMarkup}` +
        (caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : '') +
        `</figure>`,
      );
    } else if (!Issue && resolved.BlockedReason) {
      parts.push(`<p><em>${escapeHtml(resolved.BlockedReason)}</em></p>`);
    }
  } else if (Result) {
    parts.push(blockPictureHtml(safe, Result));
  }
  if (block.Kind !== 'Artifact' && Result?.Columns.length) {
    parts.push(blockRowsTableHtml(Result.Columns, Result.Rows));
  } else if (block.Kind !== 'Artifact' && block.Mode !== 'Frozen' && options?.LiveBlockNote) {
    parts.push(`<p><em>${escapeHtml(options.LiveBlockNote)}</em></p>`);
  }
  return `<div class="mj-print-block">${parts.join('')}</div>`;
}

/** The rows of a block as `<table>`, with the column display names as headers. */
function blockRowsTableHtml(columns: ReadonlyArray<{ Name: string; DisplayName?: string }>, rows: BlockRows): string {
  const headerCells = columns.map((c) => `<th>${escapeHtml(c.DisplayName || c.Name)}</th>`).join('');
  const bodyRows = rows.map((r) => `<tr>${columns.map((c) => `<td>${escapeHtml(String(r[c.Name] ?? ''))}</td>`).join('')}</tr>`);
  return `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows.join('')}</tbody></table>`;
}

/** The PNG picture of a chart or whiteboard block as a `data:` image, or an empty string. */
function blockPictureHtml(block: DocumentBlockSpec, result: DocumentBlockExecutionResult): string {
  if (!IsVisualDiagramOrChartBlock(block)) {
    return '';
  }
  let pngBytes: Uint8Array;
  try {
    pngBytes = RasterizeBlockDiagramToPng(block, undefined, result);
  } catch {
    return '';
  }
  if (pngBytes.byteLength === 0) {
    return '';
  }
  return `<p><img src="data:image/png;base64,${bytesToBase64(pngBytes)}" alt="${escapeHtml(block.Title || block.Kind)}"></p>`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** One line of Markdown text as escaped HTML with bold, italic, strikethrough and code marks. Links show their label. */
function inlineHtml(text: string): string {
  return SplitInlineMarkdown(text).map((token) => inlineTokenHtml(token)).join('');
}

function inlineTokenHtml(token: InlineMarkdownToken): string {
  const text = escapeHtml(token.Text);
  switch (token.Kind) {
    case 'bold':
      return `<strong>${text}</strong>`;
    case 'italic':
      return `<em>${text}</em>`;
    case 'strike':
      return `<s>${text}</s>`;
    case 'code':
      return `<code>${text}</code>`;
    default:
      return text;
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
