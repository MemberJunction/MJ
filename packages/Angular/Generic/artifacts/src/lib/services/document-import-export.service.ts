/**
 * Thin `@Injectable()` Angular service for MJ Docs bidirectional import/export.
 * Pure preflight validation, DOCX import fidelity post-processing, printable PDF CSS,
 * Markdown inline/table/list parsing, and tracked-change word diffing are lifted to
 * `@memberjunction/artifacts-core` (L0). This adapter retains dynamic `docx`/`mammoth`/`turndown`
 * loading, `@memberjunction/export-engine` rasterization, sandboxed iframe printing, and
 * browser `Blob` downloads.
 */

import { Injectable } from '@angular/core';
import type * as DocxModule from 'docx';
import type TurndownService from 'turndown';
import {
  BuildDocumentPrintablePdfCss,
  BuildDocxImportFidelityResult,
  BuildWordTrackedDiffSpans,
  IsHorizontalRuleLine,
  IsMarkdownHeadingLine,
  IsMarkdownTableSeparatorLine,
  NormalizeMarkdownForMatch,
  ParseBulletListLine,
  ParseMarkdownTableLines,
  ParseOrderedListPrefix,
  RunDocumentExportPreflight,
  TokenizeInlineMarkdownRuns,
  type DocExportMode as CoreDocExportMode,
  type DocumentExportPreflightOptions as CoreDocumentExportPreflightOptions,
  type DocumentExportPreflightReport as CoreDocumentExportPreflightReport,
  type DocxExportOptions as CoreDocxExportOptions,
  type DocxImportFidelityReport as CoreDocxImportFidelityReport,
  type DocxImportFidelityWarning as CoreDocxImportFidelityWarning,
  type DocxImportWithFidelityResult as CoreDocxImportWithFidelityResult,
  type ExportPreflightIssue as CoreExportPreflightIssue,
  type PrintablePdfExportOptions as CorePrintablePdfExportOptions,
} from '@memberjunction/artifacts-core';
import {
  DocumentLiveBlockEngine,
  ExtractDocumentDesignConfig,
  GetDocumentDesignPreset,
  ParseDocumentFrontmatter,
  ValidateFrozenBlockSnapshot,
  type DocumentBlockSpec,
  type DocumentDesignConfig,
} from '@memberjunction/core-entities';
import { ConvertDocxToHtml, type MammothModuleShim } from '../components/previews/office-preview.logic';
import type { DocumentAnchoredThread, DocumentSuggestionItem } from './document-collaboration.service';
import { IsVisualDiagramOrChartBlock, RasterizeBlockDiagramToPng } from '@memberjunction/export-engine';
import { StripDocRecordLinksToPlainText } from '@memberjunction/ai-core-plus';
import {
  InspectDocxArchive,
  MJ_DOCX_BLOCK_MARKER_PREFIX,
  MJ_DOCX_CUSTOM_PROP_BLOCKS,
  MJ_DOCX_CUSTOM_PROP_DESIGN,
} from '../utils/docx-ooxml.util';
import { PrintHtmlInSandboxedIframe, SanitizeHtmlForSandboxedFrame } from '../utils/html-sandbox.util';

export type DocExportMode = CoreDocExportMode;
export type ExportPreflightIssue = CoreExportPreflightIssue;
export type DocumentExportPreflightOptions = CoreDocumentExportPreflightOptions;
export type DocumentExportPreflightReport = CoreDocumentExportPreflightReport;
export type DocxImportFidelityWarning = CoreDocxImportFidelityWarning;
export type DocxImportFidelityReport = CoreDocxImportFidelityReport;
export type DocxImportWithFidelityResult = CoreDocxImportWithFidelityResult;
export type DocxExportOptions = CoreDocxExportOptions;
export type PrintablePdfExportOptions = CorePrintablePdfExportOptions;

// dynamic-import: docx (~250KB OOXML archive builder) is deferred until .docx export is invoked to avoid eager bundle cost (Rule 8 #3)
let docxModulePromise: Promise<typeof DocxModule> | null = null;
function loadDocxModule(): Promise<typeof DocxModule> {
  if (!docxModulePromise) {
    docxModulePromise = import('docx').catch((err) => {
      docxModulePromise = null;
      throw err;
    });
  }
  return docxModulePromise;
}

type TurndownServiceConstructor = typeof TurndownService;

// dynamic-import: turndown (HTML-to-Markdown parser) is deferred until .docx/HTML import is invoked to avoid eager bundle cost (Rule 8 #3)
let turndownServicePromise: Promise<TurndownServiceConstructor> | null = null;
function loadTurndownService(): Promise<TurndownServiceConstructor> {
  if (!turndownServicePromise) {
    turndownServicePromise = import('turndown')
      .then((mod) => (typeof mod === 'function' ? mod : mod.default))
      .catch((err) => {
        turndownServicePromise = null;
        throw err;
      });
  }
  return turndownServicePromise;
}

// dynamic-import: mammoth is a heavy Office parser deferred until DOCX import/preview is invoked (Rule 8 #3)
let mammothModulePromise: Promise<MammothModuleShim> | null = null;
function loadMammothModule(): Promise<MammothModuleShim> {
  if (!mammothModulePromise) {
    mammothModulePromise = import('mammoth')
      .then((mod): MammothModuleShim => {
        const candidate = mod as Partial<MammothModuleShim> & { default?: Partial<MammothModuleShim> };
        const convertFn =
          typeof candidate.convertToHtml === 'function'
            ? candidate.convertToHtml.bind(candidate)
            : typeof candidate.default?.convertToHtml === 'function'
              ? candidate.default.convertToHtml.bind(candidate.default)
              : null;
        if (!convertFn) {
          throw new Error('mammoth.convertToHtml is unavailable in the loaded module.');
        }
        return {
          convertToHtml: (input) => convertFn(input),
        };
      })
      .catch((err) => {
        mammothModulePromise = null;
        throw err;
      });
  }
  return mammothModulePromise;
}

function sanitizePrintableHtmlFragment(rawHtml: string): string {
  return SanitizeHtmlForSandboxedFrame(rawHtml ?? '', {
    AdditionalForbidTags: ['link', 'form'],
  });
}

@Injectable({
  providedIn: 'root',
})
export class DocumentImportExportService {
  /**
   * Runs a non-mutating preflight check before `.docx` or PDF export.
   */
  public RunExportPreflight(
    markdown: string,
    options?: DocumentExportPreflightOptions,
  ): DocumentExportPreflightReport {
    return RunDocumentExportPreflight(markdown, options);
  }

  /**
   * Imports a `.md` file or raw string while preserving all `:::mj-block` directives.
   */
  public async ImportMarkdown(source: File | string): Promise<string> {
    const raw = typeof source === 'string' ? source : await source.text();
    return raw.replace(/\r\n/g, '\n');
  }

  /**
   * Converts `.docx` binary bytes to clean Markdown using `mammoth` + `turndown`,
   * automatically rehydrating any embedded `:::mj-block` metadata.
   */
  public async ConvertDocxBytesToMarkdown(
    arrayBuffer: ArrayBuffer,
    mammothOverride?: MammothModuleShim,
  ): Promise<string> {
    const result = await this.ConvertDocxBytesToMarkdownWithReport(arrayBuffer, 'document.docx', mammothOverride);
    return result.Markdown;
  }

  /**
   * Converts `.docx` binary bytes to Markdown AND returns a rich fidelity report,
   * restored `:::mj-block` directives, restored design preset config, and ingested
   * Word tracked changes & comments.
   */
  public async ConvertDocxBytesToMarkdownWithReport(
    arrayBuffer: ArrayBuffer,
    fileName = 'document.docx',
    mammothOverride?: MammothModuleShim,
  ): Promise<DocxImportWithFidelityResult> {
    const inspection = await InspectDocxArchive(arrayBuffer).catch(() => ({
      MJBlocks: [] as DocumentBlockSpec[],
      DesignConfig: null as Partial<DocumentDesignConfig> | null,
      TrackedChanges: [],
      Comments: [],
      FootnotesCount: 0,
      EndnotesCount: 0,
      ChartsCount: 0,
      SmartArtCount: 0,
      TextBoxesCount: 0,
      FloatingDrawingsCount: 0,
      EmbeddedMediaCount: 0,
    }));

    const mammothModule = mammothOverride ?? (await loadMammothModule());
    const html = await ConvertDocxToHtml(arrayBuffer, mammothModule);
    const baseMarkdown = await this.ConvertHtmlToMarkdown(html);
    return BuildDocxImportFidelityResult(baseMarkdown, inspection, fileName);
  }

  /**
   * Converts sanitized or raw HTML into GFM-compatible Markdown, preserving headings,
   * lists, emphasis, code blocks, blockquotes, and HTML tables.
   */
  public async ConvertHtmlToMarkdown(html: string): Promise<string> {
    const TurndownCtor = await loadTurndownService();
    const turndown = new TurndownCtor({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '*',
      strongDelimiter: '**',
    });

    turndown.addRule('htmlTable', {
      filter: 'table',
      replacement: (_content: string, node: Node): string => {
        const tableEl = node as HTMLElement;
        const rows = Array.from(tableEl.querySelectorAll('tr'));
        if (rows.length === 0) {
          return '';
        }
        const matrix: string[][] = rows.map((tr) =>
          Array.from(tr.querySelectorAll('th, td')).map((cell) =>
            (cell.textContent ?? '').replace(/\s+/g, ' ').trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|'),
          ),
        );
        const colCount = Math.max(...matrix.map((r) => r.length), 1);
        const normalizeRow = (r: string[]): string => {
          const padded = [...r];
          while (padded.length < colCount) {
            padded.push('');
          }
          return `| ${padded.join(' | ')} |`;
        };
        const headerLine = normalizeRow(matrix[0]);
        const dividerLine = `| ${Array(colCount).fill('---').join(' | ')} |`;
        const bodyLines = matrix.slice(1).map(normalizeRow);
        return `\n\n${[headerLine, dividerLine, ...bodyLines].join('\n')}\n\n`;
      },
    });

    return turndown.turndown(html).trim();
  }

  /**
   * Imports a `.docx` file selected by the user and returns its Markdown representation.
   */
  public async ImportDocxFile(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    return this.ConvertDocxBytesToMarkdown(buffer);
  }

  /**
   * Imports a `.docx` file selected by the user with full fidelity report, restored `:::mj-block`s,
   * Word tracked changes, and Word comments.
   */
  public async ImportDocxFileWithReport(file: File): Promise<DocxImportWithFidelityResult> {
    const buffer = await file.arrayBuffer();
    return this.ConvertDocxBytesToMarkdownWithReport(buffer, file.name);
  }

  /**
   * Exports a Markdown document (including `:::mj-block` directives, design preset styling,
   * optional native Word Track Changes & Comments, and recoverable `:::mj-block` metadata) into `.docx` bytes.
   */
  public async ConvertMarkdownToDocxBytes(
    markdown: string,
    title = 'Document',
    options?: DocxExportOptions,
  ): Promise<Uint8Array> {
    const normalizedMarkdown = (markdown ?? '').replace(/\r\n?/g, '\n');
    const baseDesign = ExtractDocumentDesignConfig(normalizedMarkdown);
    const designConfig: DocumentDesignConfig = {
      ...baseDesign,
      ...(options?.DesignConfig ?? {}),
    };
    const preset = GetDocumentDesignPreset(designConfig.PresetID);
    const exportMode: DocExportMode = options?.ExportMode ?? 'clean';
    const embedMetadata = options?.EmbedLiveBlockMetadata !== false;

    if (options?.Strict) {
      const preflight = this.RunExportPreflight(normalizedMarkdown, {
        LiveBlockResults: options.LiveBlockResults,
        VerifyFrozenSnapshot: options.VerifyFrozenSnapshot,
        Suggestions: options.Suggestions,
        AnchoredThreads: options.AnchoredThreads,
        Orientation: designConfig.Orientation,
        Strict: true,
      });
      if (preflight.StrictFailed) {
        const errorSummary = preflight.Issues.filter((i) => i.Severity === 'error')
          .map((i) => i.Message)
          .join('; ');
        throw new Error(`Strict export preflight failed (${preflight.ErrorCount} error(s)): ${errorSummary}`);
      }
    }

    const docx = await loadDocxModule();
    const {
      AlignmentType,
      BorderStyle,
      CommentRangeEnd,
      CommentRangeStart,
      CommentReference,
      DeletedTextRun,
      Document: DocxDocument,
      Footer,
      Header,
      ImageRun,
      InsertedTextRun,
      Packer,
      PageNumber,
      PageOrientation,
      Paragraph,
      ShadingType,
      TextRun,
    } = docx;

    const parsedFm = ParseDocumentFrontmatter(normalizedMarkdown);
    const bodyMarkdown = parsedFm.Body;
    const lines = bodyMarkdown.split('\n');
    const parsedSegments = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(bodyMarkdown);
    const blockByStartLine = new Map(
      parsedSegments.filter((s) => s.Type === 'mj-block' && s.BlockSpec).map((s) => [s.StartLine, s]),
    );
    const exportedBlocks: DocumentBlockSpec[] = [];

    const pendingSuggestions =
      exportMode === 'markup'
        ? (options?.Suggestions ?? []).filter((s) => s.Status === 'Pending')
        : [];
    const matchedSuggestionIds = new Set<string>();
    let revisionSeq = 1;

    const openThreads =
      exportMode === 'markup'
        ? (options?.AnchoredThreads ?? []).filter((t) => t.Status === 'Open' && t.Messages.length > 0)
        : [];
    const commentDefs: Array<{
      id: number;
      author: string;
      date: Date;
      thread: DocumentAnchoredThread;
      matched: boolean;
    }> = openThreads.map((thread, idx) => {
      const firstMsg = thread.Messages[0];
      const parsedDate = new Date(firstMsg?.CreatedAt || thread.CreatedAt);
      return {
        id: idx + 1,
        author: firstMsg?.UserName || 'Reviewer',
        date: Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate,
        thread,
        matched: false,
      };
    });

    const buildSuggestionTrackedRuns = (
      rawLine: string,
      sug: DocumentSuggestionItem,
    ): Array<DocxModule.ParagraphChild> => {
      const spans = BuildWordTrackedDiffSpans(
        sug.OriginalMarkdown,
        sug.ProposedMarkdown,
        StripDocRecordLinksToPlainText,
      );
      if (spans.length === 0) {
        return this.parseInlineTextRuns(docx, rawLine, preset.BodyFont, preset.BodyFontSizePt);
      }
      const dateStr = sug.CreatedAt || new Date().toISOString();
      const author = sug.AuthorName || 'MJ Reviewer';
      const runs: Array<DocxModule.ParagraphChild> = [];
      for (const span of spans) {
        if (span.Kind === 'equal') {
          runs.push(
            new TextRun({
              text: span.Text,
              font: preset.BodyFont,
              size: Math.round(preset.BodyFontSizePt * 2),
            }),
          );
        } else if (span.Kind === 'delete') {
          runs.push(
            new DeletedTextRun({
              id: revisionSeq++,
              text: span.Text,
              author,
              date: dateStr,
              font: preset.BodyFont,
              size: Math.round(preset.BodyFontSizePt * 2),
            }),
          );
        } else {
          runs.push(
            new InsertedTextRun({
              id: revisionSeq++,
              text: span.Text,
              author,
              date: dateStr,
              font: preset.BodyFont,
              size: Math.round(preset.BodyFontSizePt * 2),
            }),
          );
        }
      }
      return runs;
    };

    const wrapWithMatchingComments = (
      plainLine: string,
      runs: Array<DocxModule.ParagraphChild>,
    ): Array<DocxModule.ParagraphChild> => {
      if (commentDefs.length === 0) {
        return runs;
      }
      const normLine = NormalizeMarkdownForMatch(plainLine, StripDocRecordLinksToPlainText).toLowerCase();
      if (!normLine) {
        return runs;
      }
      const matchedIds: number[] = [];
      for (const c of commentDefs) {
        if (c.matched) continue;
        const quote = NormalizeMarkdownForMatch(c.thread.QuotedText, StripDocRecordLinksToPlainText).toLowerCase();
        const label = NormalizeMarkdownForMatch(c.thread.AnchorLabel, StripDocRecordLinksToPlainText).toLowerCase();
        if (
          (quote.length >= 4 && (normLine.includes(quote) || quote.includes(normLine))) ||
          (label.length >= 4 && normLine.includes(label))
        ) {
          c.matched = true;
          matchedIds.push(c.id);
        }
      }
      if (matchedIds.length === 0) {
        return runs;
      }
      const starts = matchedIds.map((id) => new CommentRangeStart(id));
      const ends = matchedIds.flatMap((id) => [new CommentRangeEnd(id), new CommentReference(id)]);
      return [...starts, ...runs, ...ends];
    };

    const findMatchingSuggestion = (lineText: string): DocumentSuggestionItem | null => {
      if (pendingSuggestions.length === 0) {
        return null;
      }
      const normLine = NormalizeMarkdownForMatch(lineText, StripDocRecordLinksToPlainText);
      if (!normLine) {
        return null;
      }
      for (const sug of pendingSuggestions) {
        if (matchedSuggestionIds.has(sug.SuggestionID)) {
          continue;
        }
        const origNorm = NormalizeMarkdownForMatch(sug.OriginalMarkdown, StripDocRecordLinksToPlainText);
        if (origNorm && (origNorm === normLine || origNorm.includes(normLine) || normLine.includes(origNorm))) {
          matchedSuggestionIds.add(sug.SuggestionID);
          return sug;
        }
      }
      return null;
    };

    const children: Array<DocxModule.Paragraph | DocxModule.Table> = [];

    if (designConfig.Watermark) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [
            new TextRun({
              text: `[${designConfig.Watermark.toUpperCase()}]`,
              bold: true,
              color: preset.AccentHex,
              font: preset.HeadingFont,
              size: 18,
            }),
          ],
          spacing: { after: 140 },
        }),
      );
    }

    let lineIdx = 0;
    while (lineIdx < lines.length) {
      const oneBasedLine = lineIdx + 1;
      const blockSeg = blockByStartLine.get(oneBasedLine);
      if (blockSeg && blockSeg.BlockSpec) {
        const block = blockSeg.BlockSpec;
        exportedBlocks.push(block);
        const isFrozen = block.Mode === 'Frozen';
        const isFrozenVerified = isFrozen
          ? options?.VerifyFrozenSnapshot
            ? options.VerifyFrozenSnapshot(block)
            : ValidateFrozenBlockSnapshot(block.FrozenSnapshot).Valid &&
              Boolean(block.FrozenSnapshot?.SnapshotContentHash?.startsWith('hmac-sha256:'))
          : false;
        const frozenAttribution =
          isFrozenVerified && (block.FrozenSnapshot?.FrozenByUserName || block.FrozenSnapshot?.FrozenByUserID)
            ? ` by ${block.FrozenSnapshot?.FrozenByUserName || block.FrozenSnapshot?.FrozenByUserID}`
            : '';
        const modeText = isFrozen
          ? isFrozenVerified
            ? `Frozen snapshot (${block.FrozenSnapshot?.FrozenAt ?? 'recorded'}${frozenAttribution})`
            : `Frozen snapshot (${block.FrozenSnapshot?.FrozenAt ?? 'recorded'}) — Unverified Snapshot (signature missing or invalid)`
          : 'Live MJ Block';
        const markerSuffix = embedMetadata ? ` [${MJ_DOCX_BLOCK_MARKER_PREFIX}${block.BlockID}]` : '';
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: `[MJ ${block.Kind} Block: ${block.Title ?? block.EntityName ?? block.QueryName ?? block.ArtifactType ?? block.BlockID}] (${modeText})${markerSuffix}`,
                bold: true,
                color: preset.PrimaryHex,
                font: preset.HeadingFont,
                size: Math.round(preset.BodyFontSizePt * 2),
              }),
            ],
            shading: {
              type: ShadingType.CLEAR,
              color: 'auto',
              fill: preset.CalloutBgHex,
            },
            spacing: { before: 160, after: 80 },
          }),
        );
        if (IsVisualDiagramOrChartBlock(block)) {
          let pngBytes = (await options?.RasterizeBlockToPng?.(block)) ?? null;
          if (!pngBytes || pngBytes.byteLength === 0) {
            pngBytes = RasterizeBlockDiagramToPng(block);
          }
          if (pngBytes && pngBytes.byteLength > 0 && ImageRun) {
            children.push(
              new Paragraph({
                children: [
                  new ImageRun({
                    type: 'png',
                    data: pngBytes,
                    transformation: { width: 520, height: 260 },
                  }),
                ],
                spacing: { before: 80, after: 120 },
              }),
            );
          }
        }
        const liveExecResult = !isFrozen ? options?.LiveBlockResults?.get(block.BlockID) : undefined;
        if (block.FrozenSnapshot && block.FrozenSnapshot.Columns.length > 0) {
          const colNames = block.FrozenSnapshot.Columns.map((c) => c.Name);
          children.push(this.buildDocxTable(docx, colNames, block.FrozenSnapshot.Rows, preset));
        } else if (
          liveExecResult?.Success &&
          liveExecResult.Columns.length > 0 &&
          liveExecResult.Rows.length > 0
        ) {
          const colNames = liveExecResult.Columns.map((c) => c.Name);
          children.push(this.buildDocxTable(docx, colNames, liveExecResult.Rows, preset));
        }
        lineIdx = blockSeg.EndLine;
        continue;
      }

      const line = lines[lineIdx];
      const trimmed = line.trim();

      if (trimmed.length === 0 || (trimmed.startsWith('<!--') && trimmed.endsWith('-->'))) {
        lineIdx++;
        continue;
      }

      if (IsHorizontalRuleLine(trimmed)) {
        children.push(
          new Paragraph({
            border: {
              bottom: { style: BorderStyle.SINGLE, size: 6, color: preset.MutedHex, space: 4 },
            },
            children: [],
            spacing: { before: 120, after: 120 },
          }),
        );
        lineIdx++;
        continue;
      }

      if (IsMarkdownHeadingLine(trimmed)) {
        let level = 0;
        while (level < trimmed.length && level < 6 && trimmed[level] === '#') {
          level++;
        }
        const text = StripDocRecordLinksToPlainText(trimmed.slice(level).trim());
        const matchedSug = findMatchingSuggestion(trimmed);
        const baseRuns = matchedSug
          ? buildSuggestionTrackedRuns(text, matchedSug)
          : this.parseInlineTextRuns(docx, text, preset.HeadingFont, level === 1 ? 18 : level === 2 ? 14 : 12, preset.PrimaryHex);
        const runs = wrapWithMatchingComments(text, baseRuns);
        children.push(
          new Paragraph({
            children: runs,
            heading: this.mapHeadingLevel(docx, level),
            border:
              preset.HeadingUnderline && level <= 2
                ? { bottom: { style: BorderStyle.SINGLE, size: level === 1 ? 8 : 4, color: preset.AccentHex, space: 4 } }
                : undefined,
            spacing: { before: level === 1 ? 260 : 200, after: 100 },
          }),
        );
        lineIdx++;
        continue;
      }

      if (
        trimmed.startsWith('|') &&
        trimmed.includes('|', 1) &&
        (trimmed.endsWith('|') ||
          (lineIdx + 1 < lines.length &&
            IsMarkdownTableSeparatorLine(lines[lineIdx + 1].trim())))
      ) {
        const tableLines: string[] = [];
        while (lineIdx < lines.length && lines[lineIdx].trim().startsWith('|')) {
          tableLines.push(lines[lineIdx].trim());
          lineIdx++;
        }
        const parsedTable = ParseMarkdownTableLines(tableLines);
        if (parsedTable.headers.length > 0) {
          children.push(this.buildDocxTableFromCells(docx, parsedTable.headers, parsedTable.rows, preset));
        }
        continue;
      }

      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        lineIdx++;
        while (lineIdx < lines.length && !lines[lineIdx].trim().startsWith('```')) {
          codeLines.push(lines[lineIdx]);
          lineIdx++;
        }
        if (lineIdx < lines.length) {
          lineIdx++;
        }
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: codeLines.join('\n'),
                font: 'Courier New',
                size: 19,
              }),
            ],
            shading: {
              type: ShadingType.CLEAR,
              color: 'auto',
              fill: preset.TableStripeBgHex,
            },
            spacing: { before: 120, after: 120 },
          }),
        );
        continue;
      }

      const bulletParsed = ParseBulletListLine(trimmed);
      if (bulletParsed) {
        const plain = StripDocRecordLinksToPlainText(`${bulletParsed.checkbox}${bulletParsed.body}`);
        const matchedSug = findMatchingSuggestion(trimmed);
        const baseRuns = matchedSug
          ? buildSuggestionTrackedRuns(plain, matchedSug)
          : this.parseInlineTextRuns(docx, plain, preset.BodyFont, preset.BodyFontSizePt);
        children.push(
          new Paragraph({
            children: wrapWithMatchingComments(plain, baseRuns),
            bullet: { level: 0 },
          }),
        );
        lineIdx++;
        continue;
      }

      const orderedParsed = ParseOrderedListPrefix(trimmed);
      if (orderedParsed) {
        const plainBody = StripDocRecordLinksToPlainText(orderedParsed.body);
        const matchedSug = findMatchingSuggestion(trimmed);
        const baseRuns = matchedSug
          ? buildSuggestionTrackedRuns(plainBody, matchedSug)
          : [
              new TextRun({
                text: `${orderedParsed.prefix}. `,
                bold: true,
                font: preset.BodyFont,
                size: Math.round(preset.BodyFontSizePt * 2),
              }),
              ...this.parseInlineTextRuns(docx, plainBody, preset.BodyFont, preset.BodyFontSizePt),
            ];
        children.push(
          new Paragraph({
            children: wrapWithMatchingComments(plainBody, baseRuns),
            indent: { left: 360 },
            spacing: { after: 60 },
          }),
        );
        lineIdx++;
        continue;
      }

      if (trimmed.startsWith('>')) {
        const quoteText = StripDocRecordLinksToPlainText(trimmed.slice(1).trimStart());
        children.push(
          new Paragraph({
            children: wrapWithMatchingComments(
              quoteText,
              this.parseInlineTextRuns(docx, quoteText, preset.BodyFont, preset.BodyFontSizePt),
            ),
            indent: { left: 360 },
            border: {
              left: { style: BorderStyle.SINGLE, size: 18, color: preset.AccentHex, space: 10 },
            },
            shading: {
              type: ShadingType.CLEAR,
              color: 'auto',
              fill: preset.CalloutBgHex,
            },
            spacing: { before: 100, after: 100 },
          }),
        );
        lineIdx++;
        continue;
      }

      const plainPara = StripDocRecordLinksToPlainText(trimmed);
      const matchedSug = findMatchingSuggestion(trimmed);
      const baseRuns = matchedSug
        ? buildSuggestionTrackedRuns(plainPara, matchedSug)
        : this.parseInlineTextRuns(docx, plainPara, preset.BodyFont, preset.BodyFontSizePt);
      children.push(
        new Paragraph({
          children: wrapWithMatchingComments(plainPara, baseRuns),
          spacing: { after: 120, line: Math.round(preset.LineHeight * 240) },
        }),
      );
      lineIdx++;
    }

    const unmatchedSuggestions = pendingSuggestions.filter((s) => !matchedSuggestionIds.has(s.SuggestionID));
    if (unmatchedSuggestions.length > 0) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: 'Pending Tracked Suggestions',
              bold: true,
              color: preset.PrimaryHex,
              font: preset.HeadingFont,
              size: 26,
            }),
          ],
          spacing: { before: 240, after: 100 },
        }),
      );
      for (const sug of unmatchedSuggestions) {
        children.push(
          new Paragraph({
            children: buildSuggestionTrackedRuns(sug.OriginalMarkdown, sug),
            spacing: { after: 100 },
          }),
        );
      }
    }

    const unmatchedComments = commentDefs.filter((c) => !c.matched);
    if (unmatchedComments.length > 0) {
      const anchorRuns: Array<DocxModule.ParagraphChild> = [
        ...unmatchedComments.map((c) => new CommentRangeStart(c.id)),
        new TextRun({
          text: `${title} — Review Notes`,
          italics: true,
          color: preset.MutedHex,
          font: preset.BodyFont,
          size: 18,
        }),
        ...unmatchedComments.flatMap((c) => [new CommentRangeEnd(c.id), new CommentReference(c.id)]),
      ];
      children.push(
        new Paragraph({
          children: anchorRuns,
          spacing: { before: 140, after: 80 },
        }),
      );
    }

    const customProperties: Array<{ name: string; value: string }> = [];
    if (embedMetadata) {
      customProperties.push({
        name: MJ_DOCX_CUSTOM_PROP_DESIGN,
        value: JSON.stringify(designConfig),
      });
      if (exportedBlocks.length > 0) {
        customProperties.push({
          name: MJ_DOCX_CUSTOM_PROP_BLOCKS,
          value: JSON.stringify(exportedBlocks),
        });
      }
    }

    const marginTwips = Math.round((preset.MarginMm / 25.4) * 1440);
    const pageWidthTwips = designConfig.PageSize === 'a4' ? 11906 : 12240;
    const pageHeightTwips = designConfig.PageSize === 'a4' ? 16838 : 15840;
    const headerText = designConfig.RunningHeader || (preset.ShowRunningHeader ? title : '');
    const footerPrefix = designConfig.RunningFooter ? `${designConfig.RunningFooter}   ·   ` : '';

    const doc = new DocxDocument({
      title,
      customProperties: customProperties.length > 0 ? customProperties : undefined,
      comments:
        commentDefs.length > 0
          ? {
              children: commentDefs.map((c) => ({
                id: c.id,
                author: c.author,
                date: c.date,
                children: c.thread.Messages.map(
                  (msg) =>
                    new Paragraph({
                      children: [
                        new TextRun({
                          text:
                            c.thread.Messages.length > 1
                              ? `${msg.UserName}: ${msg.Message}`
                              : msg.Message,
                          font: preset.BodyFont,
                          size: 18,
                        }),
                      ],
                    }),
                ),
              })),
            }
          : undefined,
      sections: [
        {
          properties: {
            page: {
              size: {
                width: pageWidthTwips,
                height: pageHeightTwips,
                orientation:
                  designConfig.Orientation === 'landscape'
                    ? PageOrientation.LANDSCAPE
                    : PageOrientation.PORTRAIT,
              },
              margin: {
                top: marginTwips,
                right: marginTwips,
                bottom: marginTwips,
                left: marginTwips,
              },
            },
          },
          headers: headerText
            ? {
                default: new Header({
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.RIGHT,
                      children: [
                        new TextRun({
                          text: headerText,
                          color: preset.MutedHex,
                          font: preset.BodyFont,
                          size: 18,
                        }),
                      ],
                    }),
                  ],
                }),
              }
            : undefined,
          footers:
            designConfig.ShowPageNumbers || designConfig.RunningFooter
              ? {
                  default: new Footer({
                    children: [
                      new Paragraph({
                        alignment: AlignmentType.RIGHT,
                        children: [
                          ...(footerPrefix
                            ? [
                                new TextRun({
                                  text: footerPrefix,
                                  color: preset.MutedHex,
                                  font: preset.BodyFont,
                                  size: 18,
                                }),
                              ]
                            : []),
                          ...(designConfig.ShowPageNumbers
                            ? [
                                new TextRun({
                                  text: 'Page ',
                                  color: preset.MutedHex,
                                  font: preset.BodyFont,
                                  size: 18,
                                }),
                                new TextRun({
                                  children: [PageNumber.CURRENT],
                                  color: preset.MutedHex,
                                  font: preset.BodyFont,
                                  size: 18,
                                }),
                                new TextRun({
                                  text: ' of ',
                                  color: preset.MutedHex,
                                  font: preset.BodyFont,
                                  size: 18,
                                }),
                                new TextRun({
                                  children: [PageNumber.TOTAL_PAGES],
                                  color: preset.MutedHex,
                                  font: preset.BodyFont,
                                  size: 18,
                                }),
                              ]
                            : []),
                        ],
                      }),
                    ],
                  }),
                }
              : undefined,
          children: children.length > 0 ? children : [new Paragraph({ text: '' })],
        },
      ],
    });

    return new Uint8Array(await Packer.toArrayBuffer(doc));
  }

  /**
   * Triggers a browser download of the Markdown document as a `.md` file.
   */
  public DownloadMarkdownFile(markdown: string, fileName = 'document.md'): void {
    const normalizedName = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    this.triggerBlobDownload(blob, normalizedName);
  }

  /**
   * Generates a `.docx` file from the Markdown document and triggers a browser download.
   */
  public async DownloadDocxFile(
    markdown: string,
    fileName = 'document.docx',
    title = 'Document',
    options?: DocxExportOptions,
  ): Promise<void> {
    const normalizedName = fileName.endsWith('.docx') ? fileName : `${fileName}.docx`;
    const bytes = await this.ConvertMarkdownToDocxBytes(markdown, title, options);
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    this.triggerBlobDownload(blob, normalizedName);
  }

  /**
   * Builds trusted print stylesheet CSS synchronized with the document's active design preset.
   */
  public BuildPrintablePdfCss(
    designConfig: DocumentDesignConfig,
    exportMode: DocExportMode = 'clean',
  ): string {
    return BuildDocumentPrintablePdfCss(designConfig, exportMode);
  }

  /**
   * Prints a sanitized HTML document inside an isolated `<iframe sandbox="allow-modals">`.
   */
  public ExportPrintablePdf(
    renderedHtml: string,
    title: string,
    orientation: 'portrait' | 'landscape' = 'portrait',
    options?: PrintablePdfExportOptions,
  ): void {
    if (typeof document === 'undefined') {
      return;
    }
    const baseDesign = ExtractDocumentDesignConfig(options?.MarkdownSource ?? '');
    const defaultPageSize = options?.MarkdownSource || options?.DesignConfig?.PageSize ? baseDesign.PageSize : 'a4';
    const designConfig: DocumentDesignConfig = {
      ...baseDesign,
      PageSize: defaultPageSize,
      Orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
      ...(options?.DesignConfig ?? {}),
    };
    const exportMode: DocExportMode = options?.ExportMode ?? 'clean';
    const sanitizedBody = sanitizePrintableHtmlFragment(renderedHtml);
    const trustedPrintCss = this.BuildPrintablePdfCss(designConfig, exportMode);

    PrintHtmlInSandboxedIframe(sanitizedBody, {
      Title: title || 'Document',
      TrustedPrintCss: trustedPrintCss,
      DocumentRef: document,
    });
  }

  private mapHeadingLevel(
    docx: typeof DocxModule,
    level: number,
  ): (typeof DocxModule.HeadingLevel)[keyof typeof DocxModule.HeadingLevel] {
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

  private parseInlineTextRuns(
    docx: typeof DocxModule,
    text: string,
    fontFamily?: string,
    fontSizePt = 11,
    colorHex?: string,
  ): Array<DocxModule.TextRun | DocxModule.ExternalHyperlink> {
    const { TextRun, ExternalHyperlink } = docx;
    const sizeHalfPt = Math.round(fontSizePt * 2);
    const baseRunOpts = {
      ...(fontFamily ? { font: fontFamily } : {}),
      size: sizeHalfPt,
      ...(colorHex ? { color: colorHex } : {}),
    };
    const tokens = TokenizeInlineMarkdownRuns(text);
    return tokens.map((tok) => {
      switch (tok.Kind) {
        case 'bold':
          return new TextRun({ text: tok.Text, bold: true, ...baseRunOpts });
        case 'italic':
          return new TextRun({ text: tok.Text, italics: true, ...baseRunOpts });
        case 'strike':
          return new TextRun({ text: tok.Text, strike: true, ...baseRunOpts });
        case 'code':
          return new TextRun({ text: tok.Text, font: 'Courier New', size: Math.max(18, sizeHalfPt - 2) });
        case 'link':
          if (ExternalHyperlink) {
            return new ExternalHyperlink({
              link: tok.Url,
              children: [new TextRun({ text: tok.Text, style: 'Hyperlink', ...baseRunOpts })],
            });
          }
          return new TextRun({ text: tok.Text, ...baseRunOpts });
        default:
          return new TextRun({ text: tok.Text, ...baseRunOpts });
      }
    });
  }

  private buildDocxTable(
    docx: typeof DocxModule,
    columns: string[],
    rows: NonNullable<DocumentBlockSpec['FrozenSnapshot']>['Rows'],
    preset: ReturnType<typeof GetDocumentDesignPreset>,
  ): DocxModule.Table {
    const cellMatrix = rows.map((r) => columns.map((col) => (r[col] == null ? '' : String(r[col]))));
    return this.buildDocxTableFromCells(docx, columns, cellMatrix, preset);
  }

  private buildDocxTableFromCells(
    docx: typeof DocxModule,
    headers: string[],
    rows: string[][],
    preset: ReturnType<typeof GetDocumentDesignPreset>,
  ): DocxModule.Table {
    const {
      Table: DocxTable,
      TableRow: DocxTableRow,
      TableCell: DocxTableCell,
      Paragraph,
      TextRun,
      WidthType,
      BorderStyle,
      ShadingType,
    } = docx;

    const headerRow = new DocxTableRow({
      tableHeader: true,
      children: headers.map(
        (h) =>
          new DocxTableCell({
            shading: {
              type: ShadingType.CLEAR,
              color: 'auto',
              fill: preset.TableHeaderBgHex,
            },
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: StripDocRecordLinksToPlainText(h),
                    bold: true,
                    color: preset.PrimaryHex,
                    font: preset.HeadingFont,
                    size: Math.round(preset.BodyFontSizePt * 2),
                  }),
                ],
              }),
            ],
          }),
      ),
    });

    const dataRows = rows.map(
      (r, rowIdx) =>
        new DocxTableRow({
          children: headers.map(
            (_, idx) =>
              new DocxTableCell({
                shading:
                  rowIdx % 2 === 1
                    ? {
                        type: ShadingType.CLEAR,
                        color: 'auto',
                        fill: preset.TableStripeBgHex,
                      }
                    : undefined,
                children: [
                  new Paragraph({
                    children: this.parseInlineTextRuns(
                      docx,
                      StripDocRecordLinksToPlainText(r[idx] ?? ''),
                      preset.BodyFont,
                      preset.BodyFontSizePt,
                    ),
                  }),
                ],
              }),
          ),
        }),
    );

    return new DocxTable({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 1, color: preset.MutedHex },
        bottom: { style: BorderStyle.SINGLE, size: 1, color: preset.MutedHex },
        left: { style: BorderStyle.SINGLE, size: 1, color: preset.MutedHex },
        right: { style: BorderStyle.SINGLE, size: 1, color: preset.MutedHex },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: preset.TableHeaderBgHex },
        insideVertical: { style: BorderStyle.SINGLE, size: 1, color: preset.TableHeaderBgHex },
      },
      rows: [headerRow, ...dataRows],
    });
  }

  private triggerBlobDownload(blob: Blob, fileName: string): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    const hostContainer = document.querySelector('dialog:modal') ?? document.body;
    hostContainer.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
