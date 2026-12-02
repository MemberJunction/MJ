import { Injectable } from '@angular/core';
import type TurndownService from 'turndown';
import { ConvertMarkdownToDocxBytes, type DocxExportOptions } from '@memberjunction/export-engine';
import { ConvertDocxToHtml, type MammothModuleShim } from '../components/previews/office-preview.logic';
import { PrintHtmlInSandboxedIframe, SanitizeHtmlForSandboxedFrame } from '../utils/html-sandbox.util';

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
      .then((mod) => ({
        convertToHtml: (input) => mod.convertToHtml(input),
      }))
      .catch((err) => {
        mammothModulePromise = null;
        throw err;
      });
  }
  return mammothModulePromise;
}

/**
 * Sanitizes a printable HTML fragment using the shared DOMPurify sandbox sanitizer and additionally
 * removes `<link>` and `<form>` tags before printing inside a sandboxed iframe.
 */
function sanitizePrintableHtmlFragment(rawHtml: string): string {
  return SanitizeHtmlForSandboxedFrame(rawHtml ?? '', {
    AdditionalForbidTags: ['link', 'form'],
  });
}

/**
 * Service handling bidirectional document import and export for MJ Docs (§ 4.4):
 * - `.md` (Markdown with lossless `:::mj-block` directives)
 * - `.docx` (Microsoft Word via `mammoth` + `turndown` on import, `docx` on export)
 * - `.pdf` (Printable A4/Letter layout with rendered live blocks and embedded artifacts)
 */
@Injectable({
  providedIn: 'root',
})
export class DocumentImportExportService {
  /**
   * Imports a `.md` file or raw string while preserving all `:::mj-block` directives.
   *
   * @param source File object or raw Markdown string
   * @returns Normalized Markdown content
   */
  public async ImportMarkdown(source: File | string): Promise<string> {
    const raw = typeof source === 'string' ? source : await source.text();
    return raw.replace(/\r\n/g, '\n');
  }

  /**
   * Converts `.docx` binary bytes to clean Markdown using `mammoth` (DOCX -> HTML)
   * followed by `turndown` (HTML -> Markdown), including custom table conversion rules.
   *
   * @param arrayBuffer Raw `.docx` bytes
   * @param mammothOverride Optional mammoth shim for deterministic testing
   * @returns Converted Markdown string
   */
  public async ConvertDocxBytesToMarkdown(
    arrayBuffer: ArrayBuffer,
    mammothOverride?: MammothModuleShim,
  ): Promise<string> {
    const mammothModule = mammothOverride ?? (await loadMammothModule());
    const html = await ConvertDocxToHtml(arrayBuffer, mammothModule);
    return this.ConvertHtmlToMarkdown(html);
  }

  /**
   * Converts sanitized or raw HTML into GFM-compatible Markdown, preserving headings,
   * lists, emphasis, code blocks, blockquotes, and HTML tables.
   *
   * @param html HTML string to convert
   * @returns Markdown string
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
   *
   * @param file Browser `File` object for a `.docx` document
   * @returns Markdown string
   */
  public async ImportDocxFile(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    return this.ConvertDocxBytesToMarkdown(buffer);
  }

  /**
   * Exports a Markdown document (including `:::mj-block` directives) into a `.docx`
   * binary buffer using the `docx` library.
   *
   * @param markdown Document Markdown content
   * @param title Document display title
   * @returns `Uint8Array` containing the `.docx` archive bytes
   */
  public async ConvertMarkdownToDocxBytes(
    markdown: string,
    title = 'Document',
    options?: DocxExportOptions,
  ): Promise<Uint8Array> {
    return ConvertMarkdownToDocxBytes(markdown, title, options);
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
   * Prints a sanitized HTML document inside an isolated `<iframe sandbox="allow-modals">`
   * with strict CSP metadata and escaped title (P0-19).
   */
  public ExportPrintablePdf(
    renderedHtml: string,
    title: string,
    orientation: 'portrait' | 'landscape' = 'portrait',
  ): void {
    if (typeof document === 'undefined') {
      return;
    }
    const safeOrientation: 'landscape' | 'portrait' = orientation === 'landscape' ? 'landscape' : 'portrait';
    const sanitizedBody = sanitizePrintableHtmlFragment(renderedHtml);
    const trustedPrintCss = [
      `@page { size: A4 ${safeOrientation}; margin: 18mm; }`,
      'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; line-height: 1.65; font-size: 13px; color: #111; }',
      'h1, h2, h3, h4 { margin-top: 1.4em; margin-bottom: 0.45em; font-weight: 700; }',
      'table { border-collapse: collapse; width: 100%; margin: 12px 0; }',
      'th, td { border: 1px solid rgba(0, 0, 0, 0.25); padding: 6px 10px; text-align: left; }',
      'th { background: rgba(0, 0, 0, 0.05); font-weight: 600; }',
      'pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(0, 0, 0, 0.05); border-radius: 4px; }',
      'pre { padding: 10px 12px; overflow-x: auto; }',
      'blockquote { border-left: 3px solid rgba(0, 0, 0, 0.4); margin: 10px 0; padding: 6px 12px; background: rgba(0, 0, 0, 0.03); }',
    ].join('\n');

    PrintHtmlInSandboxedIframe(sanitizedBody, {
      Title: title || 'Document',
      TrustedPrintCss: trustedPrintCss,
      DocumentRef: document,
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
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }
}
