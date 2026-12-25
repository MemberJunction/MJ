/**
 * Pure L0 document import/export helpers: preflight validation, DOCX import fidelity
 * reporting & Word tracked-change/comment ingestion, Markdown inline/table/list parsing,
 * tracked-change word-diff spans, and preset-aligned printable PDF CSS generation.
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import type { DocumentAnchoredThread, DocumentSuggestionItem } from '../collab/collab-types.js';
import { ComputeBoundedSequenceDiff } from '../diff/line-diff.js';
import {
  ParseDocumentBlocks,
  ValidateFrozenBlockSnapshot,
  type DocumentBlockExecutionResult,
  type DocumentBlockSpec,
} from '../docs/document-blocks.js';
import {
  ApplyDocumentDesignConfigToMarkdown,
  ComputeDocumentStats,
  ExtractDocumentDesignConfig,
  GetDocumentDesignPreset,
  ParseDocumentFrontmatter,
  type DocumentDesignConfig,
  type DocumentPageOrientation,
  type DocumentStats,
} from '../docs/document-design-presets.js';
import { StripDocRecordLinksToPlainTextPure } from '../docs/doc-record-link.util.js';
import {
  RehydrateMjBlocksInMarkdown,
  type DocxArchiveInspection,
} from '../docs/docx-ooxml.util.js';

export type DocExportMode = 'clean' | 'markup';

export interface ExportPreflightIssue {
  Severity: 'error' | 'warning' | 'info';
  Code: string;
  Message: string;
  Line?: number;
  BlockID?: string;
}

export interface DocumentExportPreflightOptions {
  LiveBlockResults?: ReadonlyMap<string, DocumentBlockExecutionResult>;
  VerifyFrozenSnapshot?: (block: DocumentBlockSpec) => boolean;
  Suggestions?: readonly DocumentSuggestionItem[];
  AnchoredThreads?: readonly DocumentAnchoredThread[];
  Orientation?: DocumentPageOrientation;
  Strict?: boolean;
}

export interface DocumentExportPreflightReport {
  Passed: boolean;
  StrictFailed: boolean;
  ErrorCount: number;
  WarningCount: number;
  InfoCount: number;
  PendingSuggestionsCount: number;
  OpenCommentsCount: number;
  RecommendedOrientation: DocumentPageOrientation;
  Stats: DocumentStats;
  Issues: ExportPreflightIssue[];
}

export interface DocxImportFidelityWarning {
  Code: string;
  Count: number;
  Message: string;
}

export interface DocxImportFidelityReport {
  FileName: string;
  HeadingsCount: number;
  TablesCount: number;
  RestoredMjBlocksCount: number;
  ImportedTrackedChangesCount: number;
  ImportedCommentsCount: number;
  RestoredDesignPresetID: string | null;
  Warnings: DocxImportFidelityWarning[];
  SummaryText: string;
}

export interface DocxImportWithFidelityResult {
  Markdown: string;
  Report: DocxImportFidelityReport;
  ImportedSuggestions: DocumentSuggestionItem[];
  ImportedComments: DocumentAnchoredThread[];
  RestoredDesignConfig: Partial<DocumentDesignConfig> | null;
}

/** Options controlling `.docx` visual rasterization, live block rows, markup export, design presets, and strict preflight. */
export interface DocxExportOptions {
  /** Optional caller override supplying custom PNG bytes for an embedded chart or Whiteboard block. */
  RasterizeBlockToPng?: (block: DocumentBlockSpec) => Promise<Uint8Array | null>;
  /** Optional live execution results keyed by `BlockID` so Live blocks include current tabular data in DOCX exports. */
  LiveBlockResults?: ReadonlyMap<string, DocumentBlockExecutionResult>;
  /** Optional verifier callback returning whether a frozen block's snapshot signature/hash is verified. */
  VerifyFrozenSnapshot?: (block: DocumentBlockSpec) => boolean;
  /** `'clean'` (default) exports clean accepted prose; `'markup'` emits native Word Track Changes (`w:ins`/`w:del`) and margin Comments. */
  ExportMode?: DocExportMode;
  /** Pending MJ Docs suggestions exported as native Word revisions when `ExportMode === 'markup'`. */
  Suggestions?: readonly DocumentSuggestionItem[];
  /** Open anchored comment threads exported as native Word margin comments when `ExportMode === 'markup'`. */
  AnchoredThreads?: readonly DocumentAnchoredThread[];
  /** Optional design preset / page setup overrides merged over document YAML frontmatter. */
  DesignConfig?: Partial<DocumentDesignConfig>;
  /** When true (default), embeds `MJBlocks` + `MJDesignPreset` custom properties so `.docx` re-import recovers live blocks. */
  EmbedLiveBlockMetadata?: boolean;
  /** When true, aborts export with a descriptive error if preflight finds any `error`-severity issue. */
  Strict?: boolean;
}

export interface PrintablePdfExportOptions {
  DesignConfig?: Partial<DocumentDesignConfig>;
  ExportMode?: DocExportMode;
  MarkdownSource?: string;
}

export interface WordTrackedDiffSpan {
  Kind: 'equal' | 'delete' | 'insert';
  Text: string;
}

export type InlineMarkdownRunToken =
  | { Kind: 'text'; Text: string }
  | { Kind: 'bold'; Text: string }
  | { Kind: 'italic'; Text: string }
  | { Kind: 'strike'; Text: string }
  | { Kind: 'code'; Text: string }
  | { Kind: 'link'; Text: string; Url: string };

const PORTRAIT_WIDE_TABLE_COLUMN_THRESHOLD = 6; // Portrait Letter/A4 pages wrap tightly beyond 6 columns

export function TokenizeWordsForDocxDiff(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const isSpace = ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
    if (i === 0) {
      inSpace = isSpace;
      current = ch;
    } else if (isSpace === inSpace) {
      current += ch;
    } else {
      tokens.push(current);
      current = ch;
      inSpace = isSpace;
    }
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

export function NormalizeMarkdownForMatch(
  text: string,
  stripRecordLinks: (raw: string) => string = StripDocRecordLinksToPlainTextPure,
): string {
  return stripRecordLinks(text ?? '')
    .replace(/\*\*|__|\*|_|~~|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function BuildWordTrackedDiffSpans(
  originalMarkdown: string,
  proposedMarkdown: string,
  stripRecordLinks: (raw: string) => string = StripDocRecordLinksToPlainTextPure,
): WordTrackedDiffSpan[] {
  const origNorm = NormalizeMarkdownForMatch(originalMarkdown, stripRecordLinks);
  const propNorm = NormalizeMarkdownForMatch(proposedMarkdown, stripRecordLinks);
  const origTokens = TokenizeWordsForDocxDiff(origNorm);
  const propTokens = TokenizeWordsForDocxDiff(propNorm);
  const diffOps = ComputeBoundedSequenceDiff(
    origTokens,
    propTokens,
    (a, b) => a === b,
    (s) => s,
  );
  const coalesced: WordTrackedDiffSpan[] = [];
  for (const op of diffOps) {
    const text = op.Kind === 'insert' ? (propTokens[op.NewIndex] ?? '') : (origTokens[op.OldIndex] ?? '');
    if (!text) continue;
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.Kind === op.Kind) {
      prev.Text += text;
    } else {
      coalesced.push({ Kind: op.Kind, Text: text });
    }
  }
  return coalesced;
}

export function IsMarkdownHeadingLine(line: string): boolean {
  let hashes = 0;
  while (hashes < line.length && hashes < 6 && line[hashes] === '#') {
    hashes++;
  }
  return hashes >= 1 && hashes < line.length && line[hashes] === ' ';
}

export function ParseOrderedListPrefix(trimmed: string): { prefix: string; body: string } | null {
  let i = 0;
  while (i < trimmed.length && trimmed[i] >= '0' && trimmed[i] <= '9') {
    i++;
  }
  if (i === 0 || i + 1 >= trimmed.length || trimmed[i] !== '.') {
    return null;
  }
  let spaceEnd = i + 1;
  while (spaceEnd < trimmed.length && (trimmed[spaceEnd] === ' ' || trimmed[spaceEnd] === '\t')) {
    spaceEnd++;
  }
  if (spaceEnd === i + 1 || spaceEnd >= trimmed.length) {
    return null;
  }
  return { prefix: trimmed.slice(0, i), body: trimmed.slice(spaceEnd) };
}

export function ParseBulletListLine(trimmed: string): { checkbox: string; body: string } | null {
  if (trimmed.length < 3 || (trimmed[0] !== '-' && trimmed[0] !== '*' && trimmed[0] !== '+')) {
    return null;
  }
  if (trimmed[1] !== ' ' && trimmed[1] !== '\t') {
    return null;
  }
  const rest = trimmed.slice(2).trimStart();
  if (!rest) {
    return null;
  }
  if (
    rest.length >= 4 &&
    rest[0] === '[' &&
    (rest[1] === ' ' || rest[1] === 'x' || rest[1] === 'X') &&
    rest[2] === ']' &&
    (rest[3] === ' ' || rest[3] === '\t')
  ) {
    const checkbox = rest[1].toLowerCase() === 'x' ? '☑ ' : '☐ ';
    return { checkbox, body: rest.slice(4).trimStart() };
  }
  return { checkbox: '', body: rest };
}

export function IsHorizontalRuleLine(trimmed: string): boolean {
  let marker = '';
  let count = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === ' ' || ch === '\t') continue;
    if (ch === '-' || ch === '*' || ch === '_') {
      if (!marker) {
        marker = ch;
      } else if (marker !== ch) {
        return false;
      }
      count++;
    } else {
      return false;
    }
  }
  return count >= 3;
}

export function SplitEscapedPipeRow(line: string): string[] {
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
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

export function IsMarkdownTableSeparatorLine(line: string): boolean {
  const cells = SplitEscapedPipeRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function ParseMarkdownTableLines(lines: string[]): { headers: string[]; rows: string[][] } {
  if (lines.length === 0) {
    return { headers: [], rows: [] };
  }
  const headers = SplitEscapedPipeRow(lines[0]);
  const bodyStart = lines.length > 1 && IsMarkdownTableSeparatorLine(lines[1]) ? 2 : 1;
  const rows = lines.slice(bodyStart).map((line) => SplitEscapedPipeRow(line));
  return { headers, rows };
}

/**
 * Tokenizes inline Markdown emphasis, strike, inline code, and http(s) links into structured runs.
 */
export function TokenizeInlineMarkdownRuns(text: string): InlineMarkdownRunToken[] {
  const runs: InlineMarkdownRunToken[] = [];
  const tokenRegex = /(\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ Kind: 'text', Text: text.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      runs.push({ Kind: 'bold', Text: match[2] });
    } else if (match[3] !== undefined) {
      runs.push({ Kind: 'italic', Text: match[3] });
    } else if (match[4] !== undefined) {
      runs.push({ Kind: 'strike', Text: match[4] });
    } else if (match[5] !== undefined) {
      runs.push({ Kind: 'code', Text: match[5] });
    } else if (match[6] !== undefined && match[7] !== undefined) {
      runs.push({ Kind: 'link', Text: match[6], Url: match[7] });
    } else if (match[6] !== undefined) {
      runs.push({ Kind: 'text', Text: match[6] });
    }
    lastIndex = tokenRegex.lastIndex;
  }
  if (lastIndex < text.length) {
    runs.push({ Kind: 'text', Text: text.slice(lastIndex) });
  }
  return runs.length > 0 ? runs : [{ Kind: 'text', Text: text }];
}

/**
 * Runs a non-mutating preflight check before `.docx` or PDF export to surface broken media,
 * unresolved live blocks, unverified frozen snapshots, wide portrait tables, and pending markup.
 */
export function RunDocumentExportPreflight(
  markdown: string,
  options?: DocumentExportPreflightOptions,
): DocumentExportPreflightReport {
  const normalized = (markdown ?? '').replace(/\r\n?/g, '\n');
  const design = ExtractDocumentDesignConfig(normalized);
  const orientation: DocumentPageOrientation = options?.Orientation ?? design.Orientation;
  const stats = ComputeDocumentStats(normalized);
  const issues: ExportPreflightIssue[] = [];

  const segments = ParseDocumentBlocks(normalized);
  const seenBlockIds = new Set<string>();
  let hasWideTable = false;

  for (const seg of segments) {
    if (seg.Type !== 'mj-block') {
      continue;
    }
    const spec = seg.BlockSpec;
    if (!spec) {
      issues.push({
        Severity: 'error',
        Code: 'malformed_mj_block',
        Message: `Malformed :::mj-block directive at line ${seg.StartLine} could not be parsed.`,
        Line: seg.StartLine,
      });
      continue;
    }
    if (spec.BlockID) {
      if (seenBlockIds.has(spec.BlockID)) {
        issues.push({
          Severity: 'warning',
          Code: 'duplicate_block_id',
          Message: `Duplicate block ID "${spec.BlockID}" at line ${seg.StartLine} may affect .docx round-trip recovery.`,
          Line: seg.StartLine,
          BlockID: spec.BlockID,
        });
      }
      seenBlockIds.add(spec.BlockID);
    }

    if (spec.Mode === 'Frozen') {
      const verified = options?.VerifyFrozenSnapshot
        ? options.VerifyFrozenSnapshot(spec)
        : ValidateFrozenBlockSnapshot(spec.FrozenSnapshot).Valid &&
          Boolean(spec.FrozenSnapshot?.SnapshotContentHash?.startsWith('hmac-sha256:'));
      if (!verified) {
        issues.push({
          Severity: 'warning',
          Code: 'unverified_frozen_snapshot',
          Message: `Frozen block "${spec.Title || spec.BlockID}" has an unverified or missing snapshot signature.`,
          Line: seg.StartLine,
          BlockID: spec.BlockID,
        });
      }
    } else if (options?.LiveBlockResults) {
      const exec = options.LiveBlockResults.get(spec.BlockID);
      if (exec && !exec.Success) {
        issues.push({
          Severity: 'error',
          Code: 'failed_live_block',
          Message: `Live block "${spec.Title || spec.BlockID}" failed to load (${exec.ErrorMessage || 'execution error'}).`,
          Line: seg.StartLine,
          BlockID: spec.BlockID,
        });
      }
    }
  }

  const { Body, EndLine } = ParseDocumentFrontmatter(normalized);
  const lines = Body.split('\n');
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const docLine = EndLine + i + 1;
    if (trimmed.startsWith('```') || trimmed.startsWith(':::mj-block')) {
      inFence = !inFence;
      continue;
    }
    if (inFence && trimmed === ':::') {
      inFence = false;
      continue;
    }
    if (inFence) {
      continue;
    }

    let searchFrom = 0;
    while (searchFrom < trimmed.length) {
      const bang = trimmed.indexOf('![', searchFrom);
      if (bang < 0) break;
      const closeBracket = trimmed.indexOf('](', bang + 2);
      if (closeBracket < 0) break;
      const closeParen = trimmed.indexOf(')', closeBracket + 2);
      if (closeParen < 0) break;
      const rawUrl = trimmed.slice(closeBracket + 2, closeParen).trim();
      const lowerUrl = rawUrl.toLowerCase();
      if (!rawUrl) {
        issues.push({
          Severity: 'error',
          Code: 'empty_image_url',
          Message: `Image at line ${docLine} has an empty URL and will be omitted on export.`,
          Line: docLine,
        });
      } else if (
        !lowerUrl.startsWith('https://') &&
        !lowerUrl.startsWith('http://') &&
        !lowerUrl.startsWith('data:image/')
      ) {
        issues.push({
          Severity: 'error',
          Code: 'untrusted_or_relative_image_url',
          Message: `Image URL "${rawUrl.slice(0, 72)}" at line ${docLine} is relative or non-http(s) and may not render in exported files.`,
          Line: docLine,
        });
      }
      searchFrom = closeParen + 1;
    }

    if (
      trimmed.startsWith('|') &&
      trimmed.includes('|', 1) &&
      i + 1 < lines.length &&
      IsMarkdownTableSeparatorLine(lines[i + 1].trim())
    ) {
      const colCount = SplitEscapedPipeRow(trimmed).filter((c) => c.length > 0).length;
      if (colCount > PORTRAIT_WIDE_TABLE_COLUMN_THRESHOLD && orientation === 'portrait') {
        hasWideTable = true;
        issues.push({
          Severity: 'warning',
          Code: 'wide_table_portrait',
          Message: `Table at line ${docLine} has ${colCount} columns; portrait pages may wrap tightly (landscape recommended).`,
          Line: docLine,
        });
      }
    }
  }

  const pendingSuggestions = (options?.Suggestions ?? []).filter((s) => s.Status === 'Pending');
  const openComments = (options?.AnchoredThreads ?? []).filter((t) => t.Status === 'Open');

  if (pendingSuggestions.length > 0 || openComments.length > 0) {
    issues.push({
      Severity: 'info',
      Code: 'pending_review_markup',
      Message: `${pendingSuggestions.length} pending suggestion${pendingSuggestions.length === 1 ? '' : 's'} and ${openComments.length} open comment thread${openComments.length === 1 ? '' : 's'} — choose "With Markup" to preserve redlines & comments in Word/PDF, or "Clean Final" to omit them.`,
    });
  }

  const errorCount = issues.filter((i) => i.Severity === 'error').length;
  const warningCount = issues.filter((i) => i.Severity === 'warning').length;
  const infoCount = issues.filter((i) => i.Severity === 'info').length;

  return {
    Passed: errorCount === 0,
    StrictFailed: Boolean(options?.Strict && errorCount > 0),
    ErrorCount: errorCount,
    WarningCount: warningCount,
    InfoCount: infoCount,
    PendingSuggestionsCount: pendingSuggestions.length,
    OpenCommentsCount: openComments.length,
    RecommendedOrientation: hasWideTable ? 'landscape' : orientation,
    Stats: stats,
    Issues: issues,
  };
}

/**
 * Pure L0 post-processor turning converted DOCX Markdown + {@link DocxArchiveInspection}
 * into a full {@link DocxImportWithFidelityResult} (rehydrated `:::mj-block` directives,
 * restored design preset frontmatter, ingested Word tracked changes & comments, and report).
 */
export function BuildDocxImportFidelityResult(
  baseMarkdown: string,
  inspection: DocxArchiveInspection,
  fileName = 'document.docx',
  nowTimestamp = Date.now(),
): DocxImportWithFidelityResult {
  const rehydrated = RehydrateMjBlocksInMarkdown(baseMarkdown, inspection.MJBlocks);
  let finalMarkdown = rehydrated.Markdown;

  if (inspection.DesignConfig?.Watermark) {
    const wmMarker = `[${inspection.DesignConfig.Watermark.toUpperCase()}]`;
    const mdLines = finalMarkdown.split('\n');
    if (mdLines.length > 0) {
      const normalizedFirstLine = mdLines[0]
        .trim()
        .replace(/\\([[\]])/g, '$1')
        .replace(/\*/g, '')
        .trim();
      if (normalizedFirstLine === wmMarker) {
        finalMarkdown = mdLines.slice(1).join('\n').trimStart();
      }
    }
  }

  if (inspection.DesignConfig) {
    finalMarkdown = ApplyDocumentDesignConfigToMarkdown(finalMarkdown, inspection.DesignConfig);
  }

  const importedSuggestions: DocumentSuggestionItem[] = inspection.TrackedChanges.map((tc, index) => ({
    SuggestionID: `docx-import-sug-${nowTimestamp}-${index + 1}`,
    BlockID: `docx-para-${index + 1}`,
    Quote: tc.ParagraphOriginalText.slice(0, 120),
    AuthorName: tc.Author,
    CreatedAt: tc.Date,
    OriginalMarkdown: tc.ParagraphOriginalText,
    ProposedMarkdown: tc.ParagraphProposedText,
    Rationale: 'Imported from Word Track Changes',
    Status: 'Pending',
  }));

  const importedComments: DocumentAnchoredThread[] = inspection.Comments.map((c, index) => ({
    ConversationID: `docx-import-comment-${nowTimestamp}-${index + 1}`,
    AnchorKey: 'doc-root',
    AnchorLabel: c.QuotedText ? `Word Comment: "${c.QuotedText.slice(0, 48)}"` : 'Imported Word Comment',
    QuotedText: c.QuotedText,
    Status: 'Open',
    AgentMode: 'comment',
    CreatedAt: c.Date,
    Messages: [
      {
        DetailID: `docx-import-msg-${index + 1}`,
        UserName: c.Author,
        Role: 'User',
        Message: c.BodyText,
        CreatedAt: c.Date,
        Mentions: [],
      },
    ],
  }));

  const warnings: DocxImportFidelityWarning[] = [];
  if (inspection.FootnotesCount > 0) {
    warnings.push({
      Code: 'footnotes_flattened',
      Count: inspection.FootnotesCount,
      Message: `${inspection.FootnotesCount} footnote${inspection.FootnotesCount === 1 ? '' : 's'} flattened inline`,
    });
  }
  if (inspection.EndnotesCount > 0) {
    warnings.push({
      Code: 'endnotes_flattened',
      Count: inspection.EndnotesCount,
      Message: `${inspection.EndnotesCount} endnote${inspection.EndnotesCount === 1 ? '' : 's'} flattened inline`,
    });
  }
  if (inspection.ChartsCount > 0) {
    warnings.push({
      Code: 'charts_omitted',
      Count: inspection.ChartsCount,
      Message: `${inspection.ChartsCount} native Word chart${inspection.ChartsCount === 1 ? '' : 's'} omitted`,
    });
  }
  if (inspection.SmartArtCount > 0) {
    warnings.push({
      Code: 'smartart_omitted',
      Count: inspection.SmartArtCount,
      Message: `${inspection.SmartArtCount} SmartArt diagram${inspection.SmartArtCount === 1 ? '' : 's'} omitted`,
    });
  }
  if (inspection.TextBoxesCount > 0) {
    warnings.push({
      Code: 'textboxes_flattened',
      Count: inspection.TextBoxesCount,
      Message: `${inspection.TextBoxesCount} text box${inspection.TextBoxesCount === 1 ? '' : 'es'} flattened`,
    });
  }
  if (inspection.FloatingDrawingsCount > 0) {
    warnings.push({
      Code: 'floating_layout_simplified',
      Count: inspection.FloatingDrawingsCount,
      Message: `${inspection.FloatingDrawingsCount} floating graphic${inspection.FloatingDrawingsCount === 1 ? '' : 's'} placed inline`,
    });
  }

  const mdStats = ComputeDocumentStats(finalMarkdown);
  const tableLinesCount = finalMarkdown
    .split('\n')
    .filter(
      (l, idx, arr) =>
        l.trim().startsWith('|') &&
        idx + 1 < arr.length &&
        IsMarkdownTableSeparatorLine(arr[idx + 1].trim()),
    ).length;

  const summaryParts: string[] = [];
  summaryParts.push(`${mdStats.HeadingCount} heading${mdStats.HeadingCount === 1 ? '' : 's'}`);
  if (tableLinesCount > 0) {
    summaryParts.push(`${tableLinesCount} table${tableLinesCount === 1 ? '' : 's'}`);
  }
  if (rehydrated.RestoredCount > 0) {
    summaryParts.push(
      `${rehydrated.RestoredCount} live MJ block${rehydrated.RestoredCount === 1 ? '' : 's'} restored`,
    );
  }
  if (importedSuggestions.length > 0) {
    summaryParts.push(
      `${importedSuggestions.length} Word tracked change${importedSuggestions.length === 1 ? '' : 's'} → Suggestions`,
    );
  }
  if (importedComments.length > 0) {
    summaryParts.push(
      `${importedComments.length} Word comment${importedComments.length === 1 ? '' : 's'} imported`,
    );
  }
  if (inspection.DesignConfig?.PresetID) {
    summaryParts.push(`preset "${GetDocumentDesignPreset(inspection.DesignConfig.PresetID).Name}" restored`);
  }
  const warningClause = warnings.length > 0 ? ` · Note: ${warnings.map((w) => w.Message).join(', ')}` : '';
  const summaryText = `Imported "${fileName}": ${summaryParts.join(', ')}${warningClause}.`;

  return {
    Markdown: finalMarkdown,
    Report: {
      FileName: fileName,
      HeadingsCount: mdStats.HeadingCount,
      TablesCount: tableLinesCount,
      RestoredMjBlocksCount: rehydrated.RestoredCount,
      ImportedTrackedChangesCount: importedSuggestions.length,
      ImportedCommentsCount: importedComments.length,
      RestoredDesignPresetID: inspection.DesignConfig?.PresetID ?? null,
      Warnings: warnings,
      SummaryText: summaryText,
    },
    ImportedSuggestions: importedSuggestions,
    ImportedComments: importedComments,
    RestoredDesignConfig: inspection.DesignConfig,
  };
}

/**
 * Builds trusted print stylesheet CSS synchronized with the document's active design preset,
 * page size, orientation, watermark, and clean-vs-markup redline styling.
 */
export function BuildDocumentPrintablePdfCss(
  designConfig: DocumentDesignConfig,
  exportMode: DocExportMode = 'clean',
): string {
  const preset = GetDocumentDesignPreset(designConfig.PresetID);
  const safeOrientation: 'landscape' | 'portrait' =
    designConfig.Orientation === 'landscape' ? 'landscape' : 'portrait';
  const safePageSize = designConfig.PageSize === 'a4' ? 'A4' : 'letter';
  const headingBorder = preset.HeadingUnderline
    ? `border-bottom: 1.5px solid #${preset.AccentHex}; padding-bottom: 4px;`
    : '';

  const rules: string[] = [
    `@page { size: ${safePageSize} ${safeOrientation}; margin: ${preset.MarginMm}mm; }`,
    `body { font-family: ${preset.BodyFont}; line-height: ${preset.LineHeight}; font-size: ${preset.BodyFontSizePt}pt; color: #111827; margin: 0; }`,
    `h1, h2, h3, h4 { font-family: ${preset.HeadingFont}; color: #${preset.PrimaryHex}; margin-top: 1.35em; margin-bottom: 0.45em; font-weight: 700; page-break-after: avoid; }`,
    `h1 { font-size: 1.8em; ${headingBorder} }`,
    `h2 { font-size: 1.35em; ${headingBorder} }`,
    'table { border-collapse: collapse; width: 100%; margin: 12px 0; page-break-inside: auto; }',
    'tr { page-break-inside: avoid; }',
    `th, td { border: 1px solid rgba(15, 23, 42, 0.2); padding: 6px 10px; text-align: left; }`,
    `th { background: #${preset.TableHeaderBgHex}; color: #${preset.PrimaryHex}; font-weight: 600; }`,
    `tbody tr:nth-child(even) td { background: #${preset.TableStripeBgHex}; }`,
    `pre, code { font-family: ${preset.MonoFont}; background: #${preset.TableStripeBgHex}; border-radius: 4px; }`,
    'pre { padding: 10px 12px; overflow-x: auto; border: 1px solid rgba(15, 23, 42, 0.12); }',
    `blockquote { border-left: 3.5px solid #${preset.AccentHex}; margin: 12px 0; padding: 8px 14px; background: #${preset.CalloutBgHex}; }`,
    `.mj-print-header { display: flex; justify-content: space-between; align-items: center; font-size: 9pt; color: #${preset.MutedHex}; border-bottom: 1px solid rgba(15, 23, 42, 0.14); padding-bottom: 6px; margin-bottom: 14px; }`,
    `.mj-print-watermark { display: inline-block; font-size: 8.5pt; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: #${preset.AccentHex}; border: 1px solid #${preset.AccentHex}; border-radius: 4px; padding: 1px 6px; }`,
    `.mj-print-footer { margin-top: 24px; padding-top: 8px; border-top: 1px solid rgba(15, 23, 42, 0.14); font-size: 8.5pt; color: #${preset.MutedHex}; display: flex; justify-content: space-between; }`,
    '.mj-print-block { border: 1px solid rgba(15, 23, 42, 0.16); border-radius: 6px; padding: 10px 14px; margin: 12px 0; page-break-inside: avoid; }',
  ];

  if (exportMode === 'markup') {
    rules.push(
      'ins.mj-print-ins { background: #dcfce7; color: #166534; text-decoration: underline; padding: 0 2px; border-radius: 2px; }',
      'del.mj-print-del { background: #fee2e2; color: #991b1b; text-decoration: line-through; padding: 0 2px; border-radius: 2px; }',
      `.mj-print-markup-meta { font-size: 8.5pt; color: #${preset.MutedHex}; margin: 2px 0 8px; }`,
      `.mj-print-comments-section { margin-top: 24px; padding-top: 12px; border-top: 1.5px solid #${preset.AccentHex}; }`,
      `.mj-print-comment-card { background: #${preset.CalloutBgHex}; border-left: 3px solid #${preset.AccentHex}; padding: 8px 12px; margin: 8px 0; border-radius: 4px; page-break-inside: avoid; }`,
    );
  }

  return rules.join('\n');
}
