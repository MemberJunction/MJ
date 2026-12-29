/**
 * Pure L0 Safe Markdown Document Parser & Serializer for Attachment Previews.
 * Zero DOM, zero Angular/React, zero external runtime dependencies.
 *
 * Parses rich Markdown documents (headings h1-h6, GFM tables with alignment, unordered/ordered/task
 * lists, blockquotes, fenced code blocks with language labels, horizontal rules, inline emphasis,
 * inline code, strikethrough, and strictly allowlisted links) into a typed AST so L1 DOM controllers
 * can construct DOM nodes purely via `createElement` / `createTextNode` (ZERO `innerHTML`).
 */

import {
  EscapeInboxHtml,
  IsSafeInboxHref,
  NormalizePlainTextBody,
} from './message-format.engine.js';

/** Horizontal text alignment for a GFM table column. */
export type MarkdownTableAlignment = 'left' | 'center' | 'right';

/** Strongly typed inline Markdown AST node. */
export type MarkdownInlineNode =
  | { Kind: 'text'; Text: string }
  | { Kind: 'code'; Text: string }
  | { Kind: 'strong'; Children: MarkdownInlineNode[] }
  | { Kind: 'em'; Children: MarkdownInlineNode[] }
  | { Kind: 'del'; Children: MarkdownInlineNode[] }
  | { Kind: 'link'; Href: string; Children: MarkdownInlineNode[] }
  | { Kind: 'image'; Alt: string; SafeHref: string | null };

/** Single item inside an unordered, ordered, or GFM task list. */
export interface MarkdownListItemNode {
  Checked: boolean | null;
  Children: MarkdownInlineNode[];
}

/** Strongly typed block-level Markdown AST node. */
export type MarkdownBlockNode =
  | { Kind: 'heading'; Level: 1 | 2 | 3 | 4 | 5 | 6; Children: MarkdownInlineNode[] }
  | { Kind: 'paragraph'; Lines: MarkdownInlineNode[][] }
  | { Kind: 'code'; Language: string; Code: string }
  | { Kind: 'hr' }
  | { Kind: 'blockquote'; Children: MarkdownBlockNode[] }
  | { Kind: 'list'; Ordered: boolean; Start: number; Items: MarkdownListItemNode[] }
  | {
      Kind: 'table';
      Headers: MarkdownInlineNode[][];
      Alignments: MarkdownTableAlignment[];
      Rows: MarkdownInlineNode[][][];
    };

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([a-zA-Z0-9_+-]*)[ \t]*$/;
const BLOCKQUOTE_RE = /^[ \t]{0,3}>[ \t]?(.*)$/;
const UL_ITEM_RE = /^[ \t]*[-*+][ \t]+(.*)$/;
const OL_ITEM_RE = /^[ \t]*(\d+)[.)][ \t]+(.*)$/;
const TASK_PREFIX_RE = /^\[([ xX])\][ \t]+(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;
const MAX_BLOCKQUOTE_DEPTH = 8; // prevents stack overflow on deeply nested adversarial `> > >` input
const MAX_INLINE_DEPTH = 12; // prevents stack overflow on deeply nested inline emphasis markers
const MAX_MARKDOWN_BLOCKS = 2_000; // bounds DOM node count on enormous generated Markdown dumps

/** Pure O(n) ATX heading parser (`#` through `######`) with zero regex backtracking. */
function parseHeadingLine(line: string): { Level: 1 | 2 | 3 | 4 | 5 | 6; Text: string } | null {
  let i = 0;
  while (i < line.length && i < 3 && (line[i] === ' ' || line[i] === '\t')) i++;
  const hashStart = i;
  while (i < line.length && line[i] === '#' && i - hashStart < 6) i++;
  const level = i - hashStart;
  if (level === 0 || i >= line.length || (line[i] !== ' ' && line[i] !== '\t')) {
    return null;
  }
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  let end = line.length;
  while (end > i && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
  // Strip optional closing `###` sequence when preceded by whitespace (CommonMark §4.2)
  let hashEnd = end;
  while (hashEnd > i && line[hashEnd - 1] === '#') hashEnd--;
  if (hashEnd < end && (hashEnd === i || line[hashEnd - 1] === ' ' || line[hashEnd - 1] === '\t')) {
    end = hashEnd;
    while (end > i && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
  }
  const text = line.slice(i, end);
  if (!text) return null;
  return { Level: level as 1 | 2 | 3 | 4 | 5 | 6, Text: text };
}

/** Pure O(n) thematic break / horizontal rule detector (`---`, `***`, `___`) with zero regex backtracking. */
function isHorizontalRuleLine(line: string): boolean {
  let i = 0;
  while (i < line.length && i < 3 && (line[i] === ' ' || line[i] === '\t')) i++;
  const marker = line[i];
  if (marker !== '-' && marker !== '*' && marker !== '_') {
    return false;
  }
  let count = 0;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === marker) {
      count++;
    } else if (ch !== ' ' && ch !== '\t') {
      return false;
    }
  }
  return count >= 3;
}

/** Parse a Markdown document string into a strongly typed, XSS-safe block AST. */
export function ParseMarkdownDocument(markdown: string): MarkdownBlockNode[] {
  const normalized = NormalizePlainTextBody(markdown);
  if (!normalized.trim()) {
    return [];
  }
  const lines = normalized.split('\n');
  return parseBlocks(lines, 0);
}

/** Render a Markdown document string into strictly escaped, allowlisted HTML (useful for SSR/tests). */
export function RenderMarkdownDocumentToSafeHtml(markdown: string): string {
  const blocks = ParseMarkdownDocument(markdown);
  return blocks.map((b) => serializeBlockToHtml(b)).join('');
}

function parseBlocks(lines: ReadonlyArray<string>, quoteDepth: number): MarkdownBlockNode[] {
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length && blocks.length < MAX_MARKDOWN_BLOCKS) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i++;
      continue;
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen) {
      const consumed = consumeFencedCode(lines, i, fenceOpen[1]!, fenceOpen[2] ?? '');
      blocks.push(consumed.Node);
      i = consumed.NextIndex;
      continue;
    }

    const headingMatch = parseHeadingLine(line);
    if (headingMatch) {
      blocks.push({
        Kind: 'heading',
        Level: headingMatch.Level,
        Children: parseInline(headingMatch.Text, 0, true),
      });
      i++;
      continue;
    }

    if (isHorizontalRuleLine(line)) {
      blocks.push({ Kind: 'hr' });
      i++;
      continue;
    }

    const tableConsumed = tryConsumeTable(lines, i);
    if (tableConsumed) {
      blocks.push(tableConsumed.Node);
      i = tableConsumed.NextIndex;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const consumed = consumeBlockquote(lines, i, quoteDepth);
      blocks.push(consumed.Node);
      i = consumed.NextIndex;
      continue;
    }

    if (UL_ITEM_RE.test(line)) {
      const consumed = consumeList(lines, i, false);
      blocks.push(consumed.Node);
      i = consumed.NextIndex;
      continue;
    }

    if (OL_ITEM_RE.test(line)) {
      const consumed = consumeList(lines, i, true);
      blocks.push(consumed.Node);
      i = consumed.NextIndex;
      continue;
    }

    const paraConsumed = consumeParagraph(lines, i);
    blocks.push(paraConsumed.Node);
    i = paraConsumed.NextIndex;
  }

  return blocks;
}

function consumeFencedCode(
  lines: ReadonlyArray<string>,
  startIndex: number,
  fenceChars: string,
  language: string,
): { Node: MarkdownBlockNode; NextIndex: number } {
  const fenceChar = fenceChars[0]!;
  const minLen = fenceChars.length;
  let closeIndex = lines.length;
  for (let i = startIndex + 1; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.length >= minLen && isAllChar(trimmed, fenceChar)) {
      closeIndex = i;
      break;
    }
  }
  const codeLines = lines.slice(startIndex + 1, closeIndex);
  return {
    Node: {
      Kind: 'code',
      Language: language.trim(),
      Code: codeLines.join('\n'),
    },
    NextIndex: closeIndex < lines.length ? closeIndex + 1 : lines.length,
  };
}

function isAllChar(text: string, ch: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ch) return false;
  }
  return text.length > 0;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(separatorLine: string): MarkdownTableAlignment[] | null {
  if (!separatorLine.includes('-')) return null;
  const cells = splitTableCells(separatorLine);
  if (cells.length === 0) return null;
  const alignments: MarkdownTableAlignment[] = [];
  for (const cell of cells) {
    const cleaned = cell.replace(/\s+/g, '');
    if (!TABLE_SEP_CELL_RE.test(cleaned)) {
      return null;
    }
    const leftColon = cleaned.startsWith(':');
    const rightColon = cleaned.endsWith(':');
    if (leftColon && rightColon) {
      alignments.push('center');
    } else if (rightColon) {
      alignments.push('right');
    } else {
      alignments.push('left');
    }
  }
  return alignments;
}

function tryConsumeTable(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { Node: MarkdownBlockNode; NextIndex: number } | null {
  if (startIndex + 1 >= lines.length) return null;
  const headerLine = lines[startIndex] ?? '';
  const sepLine = lines[startIndex + 1] ?? '';
  if (!headerLine.includes('|')) return null;

  const alignments = parseTableAlignments(sepLine);
  if (!alignments) return null;

  const rawHeaders = splitTableCells(headerLine);
  if (rawHeaders.length !== alignments.length) return null;

  const headers = rawHeaders.map((cell) => parseInline(cell, 0, true));
  const rows: MarkdownInlineNode[][][] = [];
  let i = startIndex + 2;

  while (i < lines.length) {
    const rowLine = lines[i] ?? '';
    if (!rowLine.trim() || !rowLine.includes('|')) {
      break;
    }
    if (
      parseHeadingLine(rowLine) !== null ||
      FENCE_OPEN_RE.test(rowLine) ||
      BLOCKQUOTE_RE.test(rowLine)
    ) {
      break;
    }
    const rawCells = splitTableCells(rowLine);
    const normalizedRow: MarkdownInlineNode[][] = [];
    for (let c = 0; c < alignments.length; c++) {
      normalizedRow.push(parseInline(rawCells[c] ?? '', 0, true));
    }
    rows.push(normalizedRow);
    i++;
  }

  return {
    Node: {
      Kind: 'table',
      Headers: headers,
      Alignments: alignments,
      Rows: rows,
    },
    NextIndex: i,
  };
}

function consumeBlockquote(
  lines: ReadonlyArray<string>,
  startIndex: number,
  quoteDepth: number,
): { Node: MarkdownBlockNode; NextIndex: number } {
  const quoted: string[] = [];
  let i = startIndex;
  while (i < lines.length) {
    const match = BLOCKQUOTE_RE.exec(lines[i] ?? '');
    if (!match) break;
    quoted.push(match[1] ?? '');
    i++;
  }
  const children: MarkdownBlockNode[] =
    quoteDepth < MAX_BLOCKQUOTE_DEPTH
      ? parseBlocks(quoted, quoteDepth + 1)
      : [{ Kind: 'paragraph', Lines: quoted.map((l) => parseInline(l, 0, true)) }];

  return {
    Node: { Kind: 'blockquote', Children: children },
    NextIndex: i,
  };
}

function consumeList(
  lines: ReadonlyArray<string>,
  startIndex: number,
  ordered: boolean,
): { Node: MarkdownBlockNode; NextIndex: number } {
  const items: MarkdownListItemNode[] = [];
  let startNumber = 1;
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (ordered) {
      const match = OL_ITEM_RE.exec(line);
      if (!match) break;
      if (items.length === 0) {
        const parsedStart = Number.parseInt(match[1] ?? '1', 10);
        if (Number.isFinite(parsedStart) && parsedStart >= 1) {
          startNumber = parsedStart;
        }
      }
      items.push(buildListItem(match[2] ?? ''));
    } else {
      const match = UL_ITEM_RE.exec(line);
      if (!match) break;
      items.push(buildListItem(match[1] ?? ''));
    }
    i++;
  }

  return {
    Node: { Kind: 'list', Ordered: ordered, Start: startNumber, Items: items },
    NextIndex: i,
  };
}

function buildListItem(rawContent: string): MarkdownListItemNode {
  const trimmed = rawContent.trim();
  const taskMatch = TASK_PREFIX_RE.exec(trimmed);
  if (taskMatch) {
    return {
      Checked: taskMatch[1]!.toLowerCase() === 'x',
      Children: parseInline(taskMatch[2] ?? '', 0, true),
    };
  }
  return {
    Checked: null,
    Children: parseInline(trimmed, 0, true),
  };
}

function isBlockStarter(lines: ReadonlyArray<string>, index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.trim()) return true;
  if (
    parseHeadingLine(line) !== null ||
    isHorizontalRuleLine(line) ||
    FENCE_OPEN_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UL_ITEM_RE.test(line) ||
    OL_ITEM_RE.test(line)
  ) {
    return true;
  }
  return index + 1 < lines.length && line.includes('|') && parseTableAlignments(lines[index + 1] ?? '') !== null;
}

function consumeParagraph(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { Node: MarkdownBlockNode; NextIndex: number } {
  const paraLines: MarkdownInlineNode[][] = [];
  let i = startIndex;
  while (i < lines.length) {
    if (i > startIndex && isBlockStarter(lines, i)) {
      break;
    }
    paraLines.push(parseInline(lines[i] ?? '', 0, true));
    i++;
  }
  return {
    Node: { Kind: 'paragraph', Lines: paraLines },
    NextIndex: i,
  };
}

function pushText(nodes: MarkdownInlineNode[], text: string): void {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last && last.Kind === 'text') {
    last.Text += text;
  } else {
    nodes.push({ Kind: 'text', Text: text });
  }
}

function findBalancedParen(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n' || ch === '\r') return -1;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseInline(raw: string, depth: number, allowLinks: boolean): MarkdownInlineNode[] {
  if (!raw) return [];
  if (depth >= MAX_INLINE_DEPTH) {
    return [{ Kind: 'text', Text: raw }];
  }
  const nodes: MarkdownInlineNode[] = [];
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i]!;

    // Backslash escape for Markdown punctuation
    if (ch === '\\' && i + 1 < raw.length && /[`*_~[\]()#+-|!\\]/.test(raw[i + 1]!)) {
      pushText(nodes, raw[i + 1]!);
      i += 2;
      continue;
    }

    // Inline code span (`code`)
    if (ch === '`') {
      const closeIdx = raw.indexOf('`', i + 1);
      if (closeIdx > i + 1) {
        nodes.push({ Kind: 'code', Text: raw.slice(i + 1, closeIdx) });
        i = closeIdx + 1;
        continue;
      }
    }

    // Markdown image `![alt](url)` — never fires external fetches; renders safe alt/link badge
    if (ch === '!' && raw[i + 1] === '[') {
      const closeBracket = raw.indexOf(']', i + 2);
      if (closeBracket !== -1 && raw[closeBracket + 1] === '(') {
        const closeParen = findBalancedParen(raw, closeBracket + 2);
        if (closeParen !== -1) {
          const alt = raw.slice(i + 2, closeBracket).trim();
          const url = raw.slice(closeBracket + 2, closeParen).trim();
          nodes.push({
            Kind: 'image',
            Alt: alt || 'Image',
            SafeHref: IsSafeInboxHref(url) ? url : null,
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Markdown link `[label](url)`
    if (allowLinks && ch === '[') {
      const closeBracket = raw.indexOf(']', i + 1);
      if (closeBracket > i + 1 && raw[closeBracket + 1] === '(') {
        const closeParen = findBalancedParen(raw, closeBracket + 2);
        if (closeParen !== -1) {
          const label = raw.slice(i + 1, closeBracket);
          const url = raw.slice(closeBracket + 2, closeParen).trim();
          const labelChildren = parseInline(label, depth + 1, false);
          if (IsSafeInboxHref(url)) {
            nodes.push({ Kind: 'link', Href: url, Children: labelChildren });
          } else {
            nodes.push(...labelChildren);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold + italic `***text***`
    if (raw.startsWith('***', i)) {
      const closeIdx = raw.indexOf('***', i + 3);
      if (closeIdx > i + 3 && !/\s/.test(raw[i + 3]!) && !/\s/.test(raw[closeIdx - 1]!)) {
        nodes.push({
          Kind: 'strong',
          Children: [{ Kind: 'em', Children: parseInline(raw.slice(i + 3, closeIdx), depth + 1, allowLinks) }],
        });
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold `**text**`
    if (raw.startsWith('**', i)) {
      const closeIdx = raw.indexOf('**', i + 2);
      if (closeIdx > i + 2 && !/\s/.test(raw[i + 2]!) && !/\s/.test(raw[closeIdx - 1]!)) {
        nodes.push({
          Kind: 'strong',
          Children: parseInline(raw.slice(i + 2, closeIdx), depth + 1, allowLinks),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough `~~text~~`
    if (raw.startsWith('~~', i)) {
      const closeIdx = raw.indexOf('~~', i + 2);
      if (closeIdx > i + 2 && !/\s/.test(raw[i + 2]!) && !/\s/.test(raw[closeIdx - 1]!)) {
        nodes.push({
          Kind: 'del',
          Children: parseInline(raw.slice(i + 2, closeIdx), depth + 1, allowLinks),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic `*text*` or `_text_`
    if (ch === '*' || ch === '_') {
      const prevCh = i > 0 ? raw[i - 1]! : '';
      const validBoundaryBefore = !prevCh || !/\w/.test(prevCh);
      if (validBoundaryBefore && i + 1 < raw.length && !/\s/.test(raw[i + 1]!) && raw[i + 1] !== ch) {
        const closeIdx = findClosingEmphasis(raw, ch, i + 1);
        if (closeIdx > i + 1) {
          nodes.push({
            Kind: 'em',
            Children: parseInline(raw.slice(i + 1, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Bare https:// or http:// URL
    if (allowLinks && (raw.startsWith('https://', i) || raw.startsWith('http://', i))) {
      const prevCh = i > 0 ? raw[i - 1]! : '';
      if (!prevCh || /[\s([{]/.test(prevCh)) {
        let end = i;
        while (end < raw.length && !/[\s<>'"]/.test(raw[end]!)) {
          end++;
        }
        let candidate = raw.slice(i, end);
        while (candidate.length > 0 && /[.,;:!?]$/.test(candidate)) {
          candidate = candidate.slice(0, -1);
        }
        while (candidate.endsWith(')') && countOccurrences(candidate, ')') > countOccurrences(candidate, '(')) {
          candidate = candidate.slice(0, -1);
        }
        if (IsSafeInboxHref(candidate)) {
          nodes.push({
            Kind: 'link',
            Href: candidate,
            Children: [{ Kind: 'text', Text: candidate }],
          });
          i += candidate.length;
          continue;
        }
      }
    }

    pushText(nodes, ch);
    i++;
  }

  return nodes;
}

function findClosingEmphasis(text: string, marker: '*' | '_', fromIndex: number): number {
  for (let i = fromIndex; i < text.length; i++) {
    if (text[i] === marker && text[i - 1] !== '\\' && !/\s/.test(text[i - 1]!)) {
      const nextCh = i + 1 < text.length ? text[i + 1]! : '';
      if (nextCh === marker) {
        i++;
        continue;
      }
      if (!nextCh || !/\w/.test(nextCh)) {
        return i;
      }
    }
  }
  return -1;
}

function countOccurrences(text: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch) count++;
  }
  return count;
}

function serializeBlockToHtml(block: MarkdownBlockNode): string {
  switch (block.Kind) {
    case 'heading':
      return `<h${block.Level}>${serializeInlinesToHtml(block.Children)}</h${block.Level}>`;
    case 'paragraph':
      return `<p>${block.Lines.map((line) => serializeInlinesToHtml(line)).join('<br>')}</p>`;
    case 'code': {
      const langAttr = block.Language ? ` data-language="${EscapeInboxHtml(block.Language)}"` : '';
      return `<pre${langAttr}><code>${EscapeInboxHtml(block.Code)}</code></pre>`;
    }
    case 'hr':
      return '<hr>';
    case 'blockquote':
      return `<blockquote>${block.Children.map((c) => serializeBlockToHtml(c)).join('')}</blockquote>`;
    case 'list': {
      const tag = block.Ordered ? 'ol' : 'ul';
      const startAttr = block.Ordered && block.Start > 1 ? ` start="${block.Start}"` : '';
      const itemsHtml = block.Items.map((item) => {
        const prefix =
          item.Checked !== null ? `<span data-task-checked="${String(item.Checked)}"></span>` : '';
        return `<li>${prefix}${serializeInlinesToHtml(item.Children)}</li>`;
      }).join('');
      return `<${tag}${startAttr}>${itemsHtml}</${tag}>`;
    }
    case 'table': {
      const headCells = block.Headers.map(
        (h, idx) => `<th style="text-align:${block.Alignments[idx] ?? 'left'}">${serializeInlinesToHtml(h)}</th>`,
      ).join('');
      const bodyRows = block.Rows.map((row) => {
        const cells = row
          .map(
            (cell, idx) =>
              `<td style="text-align:${block.Alignments[idx] ?? 'left'}">${serializeInlinesToHtml(cell)}</td>`,
          )
          .join('');
        return `<tr>${cells}</tr>`;
      }).join('');
      return `<table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
    }
  }
}

function serializeInlinesToHtml(nodes: ReadonlyArray<MarkdownInlineNode>): string {
  return nodes
    .map((node) => {
      switch (node.Kind) {
        case 'text':
          return EscapeInboxHtml(node.Text);
        case 'code':
          return `<code>${EscapeInboxHtml(node.Text)}</code>`;
        case 'strong':
          return `<strong>${serializeInlinesToHtml(node.Children)}</strong>`;
        case 'em':
          return `<em>${serializeInlinesToHtml(node.Children)}</em>`;
        case 'del':
          return `<del>${serializeInlinesToHtml(node.Children)}</del>`;
        case 'link':
          return `<a href="${EscapeInboxHtml(node.Href)}" target="_blank" rel="noopener noreferrer">${serializeInlinesToHtml(node.Children)}</a>`;
        case 'image':
          return node.SafeHref
            ? `<a href="${EscapeInboxHtml(node.SafeHref)}" target="_blank" rel="noopener noreferrer">[Image: ${EscapeInboxHtml(node.Alt)}]</a>`
            : `<span>[Image: ${EscapeInboxHtml(node.Alt)}]</span>`;
      }
    })
    .join('');
}
