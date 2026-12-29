/**
 * Pure L0 collaboration, document segmentation, outline extraction, word stats,
 * slash-command filtering, awareness color sanitization, mention extraction, and
 * word-level redline diff helpers.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import { ComputeBoundedSequenceDiff, ComputeLineDiff } from '../diff/line-diff.js';
import { TokenizeDocument } from '../docs/document-tokenizer.js';
import { ParseDocumentBlocks } from '../docs/document-blocks.js';
import { ComputeDocumentStats } from '../docs/document-design-presets.js';
import type {
  DocumentDiffResult,
  DocumentOutlineItem,
  DocumentRenderSegment,
  DocumentSlashCommand,
  DocumentWordChangeHunk,
  DocumentWordDiffResult,
  DocumentWordDiffSpan,
} from './collab-types.js';

const ANCHORED_COMMENT_MENTION_SOURCE = '(?:^|[\\s([{"\'])@([A-Za-z][A-Za-z0-9_-]*)';
const SAFE_AWARENESS_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|var\(--mj-[a-zA-Z0-9-]+\)|(rgb|hsl)a?\([0-9.,\s%/]+\))$/;

/**
 * Default `/slash` commands available in the Docs editor.
 */
export const DEFAULT_DOCUMENT_SLASH_COMMANDS: ReadonlyArray<DocumentSlashCommand> = [
  {
    Command: '/ai',
    Label: 'Ask AI',
    Description: 'Open the slide-in AI Assistant to draft, rewrite, or summarize using this document',
    Category: 'AI Assistant',
    Icon: 'fa-wand-magic-sparkles',
  },
  {
    Command: '/paragraph',
    Label: 'Paragraph',
    Description: 'Standard body text paragraph block',
    Category: 'Structure',
    Icon: 'fa-paragraph',
    Snippet: '\n',
  },
  {
    Command: '/heading-1',
    Label: 'Heading 1',
    Description: 'Large top-level section heading (#)',
    Category: 'Structure',
    Icon: 'fa-heading',
    Snippet: '# Section Title\n',
  },
  {
    Command: '/heading-2',
    Label: 'Heading 2',
    Description: 'Medium subsection heading (##)',
    Category: 'Structure',
    Icon: 'fa-heading',
    Snippet: '## Subsection Title\n',
  },
  {
    Command: '/heading-3',
    Label: 'Heading 3',
    Description: 'Compact topic heading (###)',
    Category: 'Structure',
    Icon: 'fa-heading',
    Snippet: '### Topic Heading\n',
  },
  {
    Command: '/bullet-list',
    Label: 'Bulleted List',
    Description: 'Unordered bulleted list (- item)',
    Category: 'Structure',
    Icon: 'fa-list-ul',
    Snippet: '- \n',
  },
  {
    Command: '/numbered-list',
    Label: 'Numbered List',
    Description: 'Ordered numbered list (1. item)',
    Category: 'Structure',
    Icon: 'fa-list-ol',
    Snippet: '1. \n',
  },
  {
    Command: '/table',
    Label: 'Table',
    Description: 'Insert a Markdown data table with headers',
    Category: 'Structure',
    Icon: 'fa-table',
    Snippet: '| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Value 1 | Value 2 | Value 3 |\n',
  },
  {
    Command: '/callout',
    Label: 'Callout Box',
    Description: 'Highlighted note, tip, or warning callout block',
    Category: 'Structure',
    Icon: 'fa-circle-info',
    Snippet: '> [!NOTE]\n> Important context or decision takeaway for collaborators.\n',
  },
  {
    Command: '/task-list',
    Label: 'Task Checklist',
    Description: 'Actionable checklist with completion checkboxes',
    Category: 'Structure',
    Icon: 'fa-list-check',
    Snippet: '- [ ] First action item\n- [ ] Second action item\n',
  },
  {
    Command: '/code',
    Label: 'Code Block',
    Description: 'Syntax-highlighted fenced code snippet',
    Category: 'Structure',
    Icon: 'fa-code',
    Snippet: '```typescript\n// Code snippet\n```\n',
  },
  {
    Command: '/embed',
    Label: 'Embed View or Artifact',
    Description: 'Open the universal picker for any User View (all 10 ViewTypes), Artifact, Component, Query, or Sheet',
    Category: 'Embedded Artifact',
    Icon: 'fa-layer-group',
  },
  {
    Command: '/view',
    Label: 'Embed User View',
    Description: 'Pick any saved MemberJunction User View (Grid, Cards, Kanban, Chart, Pivot, Timeline, Map, Calendar, Cluster, TagCloud)',
    Category: 'Embedded Artifact',
    Icon: 'fa-table-cells-large',
  },
  {
    Command: '/entity-view',
    Label: 'Live View',
    Description: 'Embed a live MemberJunction View (Default View or Saved View)',
    Category: 'Live Data',
    Icon: 'fa-table-list',
    BlockType: 'EntityView',
  },
  {
    Command: '/saved-query',
    Label: 'Live Query',
    Description: 'Embed a parameterized MemberJunction Query with live refresh or snapshot',
    Category: 'Live Data',
    Icon: 'fa-database',
    BlockType: 'SavedQuery',
  },
  {
    Command: '/dashboard',
    Label: 'Dashboard Part',
    Description: 'Embed an interactive MemberJunction dashboard KPI or chart part',
    Category: 'Live Data',
    Icon: 'fa-chart-pie',
    BlockType: 'DashboardPart',
  },
  {
    Command: '/component',
    Label: 'Interactive Component',
    Description: 'Embed a registered MemberJunction interactive component spec',
    Category: 'Live Data',
    Icon: 'fa-puzzle-piece',
    BlockType: 'InteractiveComponent',
  },
  {
    Command: '/whiteboard',
    Label: 'Inline Whiteboard',
    Description: 'Embed an interactive Whiteboard canvas with inline editing',
    Category: 'Embedded Artifact',
    Icon: 'fa-chalkboard',
    BlockType: 'Artifact',
  },
  {
    Command: '/artifact',
    Label: 'Embed Existing Artifact',
    Description: 'Embed any MemberJunction Artifact with version pinning and inline rendering',
    Category: 'Embedded Artifact',
    Icon: 'fa-cube',
    BlockType: 'Artifact',
  },
  {
    Command: '/sheet-chart',
    Label: 'Spreadsheet Chart',
    Description: 'Embed a live chart from an MJ Spreadsheet workbook with version pinning',
    Category: 'Embedded Artifact',
    Icon: 'fa-chart-column',
    BlockType: 'Artifact',
  },
  {
    Command: '/sheet-range',
    Label: 'Spreadsheet Range',
    Description: 'Embed a live cell range (e.g. A1:D8) from an MJ Spreadsheet workbook',
    Category: 'Embedded Artifact',
    Icon: 'fa-table-cells',
    BlockType: 'Artifact',
  },
];

/**
 * Validates a CSS color or `--mj-*` design token from untrusted Yjs awareness state,
 * rejecting arbitrary CSS payloads such as `url(...)` exfiltration beacons.
 */
export function SanitizeAwarenessColor(rawColor: string | null | undefined): string {
  if (typeof rawColor !== 'string') {
    return 'var(--mj-brand-primary)';
  }
  const trimmed = rawColor.trim();
  return SAFE_AWARENESS_COLOR_RE.test(trimmed) ? trimmed : 'var(--mj-brand-primary)';
}

/**
 * Extracts unique `@handle` mentions from comment text while strictly ignoring email addresses
 * (such as `alice@example.com` or `foo.bar@baz.co`) by requiring `@` to appear at start-of-string
 * or immediately after whitespace or opening punctuation (`[\s([{"']`).
 */
export function ExtractAnchoredCommentMentions(text: string): string[] {
  if (!text) {
    return [];
  }
  const seen = new Set<string>();
  const handles: string[] = [];
  const matcher = new RegExp(ANCHORED_COMMENT_MENTION_SOURCE, 'g');
  for (const match of text.matchAll(matcher)) {
    const handle = match[1];
    if (handle && !seen.has(handle)) {
      seen.add(handle);
      handles.push(handle);
    }
  }
  return handles;
}

/**
 * Returns `/slash` commands filtered by an optional query string and AI-assistant availability flag.
 */
export function FilterDocumentSlashCommands(
  query = '',
  includeAiAssistant = true,
  commands: ReadonlyArray<DocumentSlashCommand> = DEFAULT_DOCUMENT_SLASH_COMMANDS,
): DocumentSlashCommand[] {
  const enabledCommands = includeAiAssistant
    ? commands
    : commands.filter((cmd) => cmd.Command !== '/ai');
  const trimmed = query.trim().toLowerCase().replace(/^\//, '');
  if (!trimmed) {
    return [...enabledCommands];
  }
  return enabledCommands.filter(
    (cmd) =>
      cmd.Command.toLowerCase().includes(trimmed) ||
      cmd.Label.toLowerCase().includes(trimmed) ||
      cmd.Description.toLowerCase().includes(trimmed) ||
      cmd.Category.toLowerCase().includes(trimmed),
  );
}

/**
 * Segments a Markdown document into discrete blocks and `:::mj-block` directives
 * so each block can be rendered, edited, anchored with `DocBlock` comments, or toggled inline.
 */
export function ParseDocumentSegments(markdown: string): DocumentRenderSegment[] {
  const segments: DocumentRenderSegment[] = [];
  const prose: string[] = [];
  let firstLine = 1;
  function flushProse(): void {
    if (prose.length) segments.push(...splitProseIntoLogicalBlocks(prose.join('\n'), firstLine));
    prose.length = 0;
  }
  for (const token of TokenizeDocument(markdown)) {
    if (token.Kind === 'markdown') {
      if (!prose.length) firstLine = token.StartLine;
      prose.push(token.RawText);
      continue;
    }
    flushProse();
    segments.push({
      SegmentID: token.BlockSpec?.BlockID ?? `${token.Kind}-${token.StartLine}`,
      Kind: token.Kind === 'code' ? 'markdown' : token.Kind,
      BlockKind: token.Kind,
      StartLine: token.StartLine,
      EndLine: token.EndLine,
      RawMarkdown: token.RawText,
      Fence: token.Fence,
      Descriptor: token.BlockSpec,
    });
  }
  flushProse();
  return segments;
}

/**
 * Extracts the Table of Contents (headings + embedded MJ blocks) from the Markdown document.
 */
export function ExtractDocumentOutline(markdown: string): DocumentOutlineItem[] {
  const segments = ParseDocumentSegments(markdown);
  const items: DocumentOutlineItem[] = [];

  for (const seg of segments) {
    if (seg.Kind === 'mj-block' && seg.Descriptor) {
      const desc = seg.Descriptor;
      items.push({
        ID: desc.BlockID,
        Kind: 'block',
        Level: 2,
        Title: desc.Title ?? desc.EntityName ?? desc.QueryName ?? desc.ArtifactType ?? desc.Kind,
        StartLine: seg.StartLine,
        BlockType: desc.Kind,
        BlockMode: desc.Mode,
      });
    } else if (seg.BlockKind === 'heading' && seg.HeadingText) {
      items.push({
        ID: seg.SegmentID,
        Kind: 'heading',
        Level: seg.HeadingLevel ?? 1,
        Title: seg.HeadingText,
        StartLine: seg.StartLine,
      });
    }
  }

  return items;
}

/**
 * Summary counts for the document status bar.
 */
export interface DocumentWordStats {
  Words: number;
  Characters: number;
  Lines: number;
  LiveBlocks: number;
  EmbeddedArtifacts: number;
}

/**
 * Computes live word, character, line, and embedded block counts for the document status bar.
 */
export function ComputeDocumentWordStats(markdown: string): DocumentWordStats {
  const normalized = (markdown ?? '').replace(/\r\n/g, '\n');
  const parsed = ParseDocumentBlocks(normalized);
  const blockSegs = parsed.filter((d) => d.Type === 'mj-block' && d.BlockSpec);
  const lines = normalized.length === 0 ? 0 : normalized.split('\n').length;
  const liveBlocks = blockSegs.filter((d) => d.BlockSpec?.Kind !== 'Artifact').length;
  const embeddedArtifacts = blockSegs.filter((d) => d.BlockSpec?.Kind === 'Artifact').length;

  return {
    Words: ComputeDocumentStats(normalized).WordCount,
    Characters: normalized.length,
    Lines: lines,
    LiveBlocks: liveBlocks,
    EmbeddedArtifacts: embeddedArtifacts,
  };
}

/**
 * Computes a deterministic line-by-line diff between two document versions.
 */
export function ComputeDocumentLineDiff(oldContent: string, newContent: string): DocumentDiffResult {
  return ComputeLineDiff(oldContent, newContent);
}

/**
 * Computes a Word / Google-Docs-style token-level redline diff and granular word/phrase change hunks
 * between an original block and a proposed block using bounded Myers + prefix/suffix trimming.
 */
export function ComputeDocumentWordDiff(oldContent: string, newContent: string): DocumentWordDiffResult {
  const tokenize = (text: string): string[] =>
    (text ?? '').replace(/\r\n/g, '\n').match(/[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]+/g) ?? [];

  const oldTokens = tokenize(oldContent);
  const newTokens = tokenize(newContent);

  const seqOps = ComputeBoundedSequenceDiff(
    oldTokens,
    newTokens,
    (a, b) => a === b,
    (tok) => tok,
  );

  const rawOps: Array<{ Type: 'equal' | 'delete' | 'insert'; Text: string }> = seqOps.map((op) => {
    if (op.Kind === 'equal') {
      return { Type: 'equal', Text: oldTokens[op.OldIndex] };
    }
    if (op.Kind === 'delete') {
      return { Type: 'delete', Text: oldTokens[op.OldIndex] };
    }
    return { Type: 'insert', Text: newTokens[op.NewIndex] };
  });

  const coalesced: DocumentWordDiffSpan[] = [];
  for (const op of rawOps) {
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.Type === op.Type) {
      prev.Text += op.Text;
    } else {
      coalesced.push({ Type: op.Type, Text: op.Text });
    }
  }

  interface HunkGroup {
    HunkID: string;
    StartIdx: number;
    EndIdx: number;
    DeletedText: string;
    InsertedText: string;
  }

  const groups: HunkGroup[] = [];
  let idx = 0;
  let hunkCounter = 1;
  while (idx < coalesced.length) {
    if (coalesced[idx].Type === 'equal') {
      idx++;
      continue;
    }
    const startIdx = idx;
    let endIdx = idx;
    let deletedText = '';
    let insertedText = '';

    while (endIdx < coalesced.length) {
      const span = coalesced[endIdx];
      if (span.Type === 'delete') {
        deletedText += span.Text;
        endIdx++;
        continue;
      }
      if (span.Type === 'insert') {
        insertedText += span.Text;
        endIdx++;
        continue;
      }
      if (
        span.Type === 'equal' &&
        /^[ \t]+$/.test(span.Text) &&
        endIdx + 1 < coalesced.length &&
        coalesced[endIdx + 1].Type !== 'equal'
      ) {
        deletedText += span.Text;
        insertedText += span.Text;
        endIdx++;
        continue;
      }
      break;
    }

    const hunkId = `hunk-${hunkCounter++}`;
    for (let k = startIdx; k < endIdx; k++) {
      if (coalesced[k].Type !== 'equal') {
        coalesced[k].HunkID = hunkId;
      }
    }
    groups.push({
      HunkID: hunkId,
      StartIdx: startIdx,
      EndIdx: endIdx,
      DeletedText: deletedText,
      InsertedText: insertedText,
    });
    idx = endIdx;
  }

  const hunks: DocumentWordChangeHunk[] = groups
    .filter((g) => g.DeletedText.trim() !== g.InsertedText.trim())
    .map((g) => buildWordChangeHunk(g, coalesced));

  return {
    Spans: coalesced,
    Hunks: hunks,
  };
}

function buildWordChangeHunk(
  g: { HunkID: string; StartIdx: number; EndIdx: number; DeletedText: string; InsertedText: string },
  coalesced: ReadonlyArray<DocumentWordDiffSpan>,
): DocumentWordChangeHunk {
  const delTrim = g.DeletedText.trim();
  const insTrim = g.InsertedText.trim();
  const kind: DocumentWordChangeHunk['Kind'] =
    delTrim && insTrim ? 'replace' : insTrim ? 'insert' : 'delete';

  let beforeText = '';
  for (let k = 0; k < g.StartIdx; k++) {
    if (coalesced[k].Type !== 'insert') {
      beforeText += coalesced[k].Text;
    }
  }
  let afterText = '';
  for (let k = g.EndIdx; k < coalesced.length; k++) {
    if (coalesced[k].Type !== 'insert') {
      afterText += coalesced[k].Text;
    }
  }

  let acceptedMd = '';
  let rejectedProposedMd = '';
  for (let k = 0; k < coalesced.length; k++) {
    const inCurrentHunk = k >= g.StartIdx && k < g.EndIdx;
    const s = coalesced[k];
    if (inCurrentHunk) {
      if (s.Type === 'equal' || s.Type === 'insert') {
        acceptedMd += s.Text;
      }
      if (s.Type === 'equal' || s.Type === 'delete') {
        rejectedProposedMd += s.Text;
      }
    } else {
      if (s.Type === 'equal' || s.Type === 'delete') {
        acceptedMd += s.Text;
      }
      if (s.Type === 'equal' || s.Type === 'insert') {
        rejectedProposedMd += s.Text;
      }
    }
  }

  return {
    HunkID: g.HunkID,
    Kind: kind,
    DeletedText: delTrim || g.DeletedText,
    InsertedText: insTrim || g.InsertedText,
    ContextBefore: beforeText.slice(-36).replace(/^\S*\s/, ''),
    ContextAfter: afterText.slice(0, 36).replace(/\s\S*$/, ''),
    AcceptedMarkdown: acceptedMd,
    RejectedProposedMarkdown: rejectedProposedMd,
  };
}

function splitProseIntoLogicalBlocks(raw: string, baseStartLine: number): DocumentRenderSegment[] {
  const lines = raw.split('\n');
  const result: DocumentRenderSegment[] = [];
  let idx = 0;

  while (idx < lines.length) {
    while (idx < lines.length && lines[idx].trim().length === 0) {
      idx++;
    }
    if (idx >= lines.length) {
      break;
    }

    const blockStartIdx = idx;
    const rawFirstLine = lines[idx].trimStart().replace(/\r$/, '');
    const firstLine = lines[idx].trim();

    const headingMatch = /^(#{1,6})(?:\s+(.*)|$)$/.exec(rawFirstLine);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = (headingMatch[2] ?? '').trim();
      const slug = text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const startLine = baseStartLine + blockStartIdx;
      result.push({
        SegmentID: `heading-${startLine}-${slug || 'section'}`,
        Kind: 'markdown',
        BlockKind: 'heading',
        StartLine: startLine,
        EndLine: startLine,
        RawMarkdown: lines[idx],
        HeadingLevel: level,
        HeadingText: text,
      });
      idx++;
      continue;
    }

    const chunkLines: string[] = [];
    while (
      idx < lines.length &&
      lines[idx].trim().length > 0 &&
      !/^#{1,6}(?:\s+|$)/.test(lines[idx].trimStart())
    ) {
      chunkLines.push(lines[idx]);
      idx++;
    }

    const chunkRaw = chunkLines.join('\n');
    const startLine = baseStartLine + blockStartIdx;
    const endLine = baseStartLine + idx - 1;
    let blockKind: DocumentRenderSegment['BlockKind'] = 'paragraph';
    if (firstLine.startsWith('>')) {
      blockKind = 'callout';
    } else if (firstLine.startsWith('|')) {
      blockKind = 'table';
    } else if (/^[-*+](?:\s+|$)/.test(rawFirstLine) || /^\d+\.(?:\s+|$)/.test(rawFirstLine)) {
      blockKind = 'list';
    }

    result.push({
      SegmentID: `${blockKind}-${startLine}`,
      Kind: 'markdown',
      BlockKind: blockKind,
      StartLine: startLine,
      EndLine: endLine,
      RawMarkdown: chunkRaw,
    });
  }

  return result;
}

/**
 * Apply ordinary edits to their original lines. Structural edits use the editor's
 * paragraph separator, except at comment boundaries where the marker owns its EOL.
 */
export function ComposeDocumentSegments(source: string, previous: DocumentRenderSegment[], blocks: string[]): string {
  const content = blocks.filter(block => block.trim().length > 0);
  const originals = previous.filter(segment => segment.RawMarkdown.trim().length > 0);
  const markers = new Set(originals.filter(segment => segment.Kind === 'comment').map(segment => segment.RawMarkdown));

  if (source && originals.length === content.length &&
      originals.every((seg, i) => seg.Kind !== 'comment' || seg.RawMarkdown === content[i])) {
    const lines = source.split('\n');
    for (let i = originals.length - 1; i >= 0; i--) {
      const seg = originals[i];
      if (seg.RawMarkdown !== content[i]) {
        lines.splice(seg.StartLine - 1, seg.EndLine - seg.StartLine + 1, content[i]);
      }
    }
    return lines.join('\n');
  }

  return content.map((block, i) => {
    if (!i) return block;
    const previousBlock = content[i - 1];
    if (markers.has(previousBlock)) return previousBlock.endsWith('\n') ? block : '\n' + block;
    return (markers.has(block) ? '\n' : '\n\n') + block;
  }).join('');
}
