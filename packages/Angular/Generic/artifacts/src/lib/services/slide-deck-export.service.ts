import { Injectable } from '@angular/core';
import {
  SpreadsheetEngine,
  type SlideDeckSpec,
  type DocumentBlockExecutionResult,
} from '@memberjunction/core-entities';
import {
  BuildPrintableSlideDeckHtml,
  BuildPrintableSlideDeckParts,
  BuildSlideDeckPptx,
  type SlideDeckPptxOptions,
  type SlideDeckPptxPackage,
} from '@memberjunction/export-engine';
import { PrintHtmlInSandboxedIframe } from '../utils/html-sandbox.util';

/**
 * Service handling presentation export for MJ Slides in the browser. The `.pptx` file and the
 * printable HTML come from `@memberjunction/export-engine`; this service adds the file download
 * and the print dialog.
 * - **`.pptx`**: freezes live MJ blocks with the viewer's data and makes an OpenXML archive with
 *   editable text, native tables and charts, pictures and speaker notes.
 * - **`.pdf`**: prints a 16:9 or 4:3 deck with optional speaker notes through the browser.
 */
@Injectable({
  providedIn: 'root',
})
export class SlideDeckExportService {
  /**
   * Freezes all live MJ blocks in `deck` and makes the `.pptx` archive.
   */
  public ExportToPptxPackage(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    user?: { ID: string; Name: string } | null,
    options?: SlideDeckPptxOptions,
  ): SlideDeckPptxPackage {
    return BuildSlideDeckPptx(deck, blockResultsByBlockId, {
      ...options,
      ExportedBy: user ?? options?.ExportedBy ?? null,
    });
  }

  /**
   * Makes a `.pptx` archive and starts a browser file download.
   */
  public DownloadPptxFile(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    fileName = 'presentation.pptx',
    user?: { ID: string; Name: string } | null,
    options?: SlideDeckPptxOptions,
  ): SlideDeckPptxPackage {
    const pkg = this.ExportToPptxPackage(deck, blockResultsByBlockId, user, options);
    const normalizedName = fileName.toLowerCase().endsWith('.pptx') ? fileName : `${fileName}.pptx`;
    const arrayBuffer = pkg.Bytes.buffer.slice(
      pkg.Bytes.byteOffset,
      pkg.Bytes.byteOffset + pkg.Bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    });
    this.triggerBlobDownload(blob, normalizedName);
    return pkg;
  }

  /**
   * Parses a `.pptx` archive into a map of `filePath -> utf8XmlString` for inspection in tests.
   */
  public InspectPptxArchiveEntries(pptxBytes: Uint8Array): Map<string, string> {
    const entries = new Map<string, string>();
    const decoder = new TextDecoder('utf-8');
    this.InspectPptxArchiveBinaryEntries(pptxBytes).forEach((dataBytes, fileName) => {
      entries.set(fileName, decoder.decode(dataBytes));
    });
    return entries;
  }

  /**
   * Builds the 16:9 or 4:3 printable HTML document for `.pdf` export.
   */
  public BuildPrintableDeckHtml(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | null,
  ): string {
    return BuildPrintableSlideDeckHtml(deck, blockResultsByBlockId, {
      IncludeSpeakerNotes: includeSpeakerNotes,
      ExportedBy: user,
    });
  }

  /**
   * Prints the deck through a sandboxed, CSP-isolated hidden iframe and returns the printable HTML markup.
   */
  public ExportPrintablePdf(
    deck: SlideDeckSpec,
    blockResultsByBlockId: ReadonlyMap<string, DocumentBlockExecutionResult>,
    includeSpeakerNotes = true,
    user?: { ID: string; Name: string } | null,
  ): string {
    const parts = BuildPrintableSlideDeckParts(deck, blockResultsByBlockId, {
      IncludeSpeakerNotes: includeSpeakerNotes,
      ExportedBy: user,
    });
    PrintHtmlInSandboxedIframe(parts.BodyHtml, {
      Title: parts.Title,
      TrustedPrintCss: parts.Css,
    });
    return this.BuildPrintableDeckHtml(deck, blockResultsByBlockId, includeSpeakerNotes, user);
  }

  /**
   * Parses a `.pptx` archive into raw `filePath -> Uint8Array` entries, so tests can inspect
   * embedded PNG files (`ppt/media/image*.png`).
   */
  public InspectPptxArchiveBinaryEntries(pptxBytes: Uint8Array): Map<string, Uint8Array> {
    return SpreadsheetEngine.Instance.ExtractZipArchive(pptxBytes);
  }

  private triggerBlobDownload(blob: Blob, fileName: string): void {
    if (
      typeof document === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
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
