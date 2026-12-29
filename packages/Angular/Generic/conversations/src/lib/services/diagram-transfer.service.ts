import { Injectable } from '@angular/core';
import { CreateDiagramArchiveAdapter } from '@memberjunction/artifacts-core';
import {
  DIAGRAM_SCHEMA_VERSION,
  NormalizeDiagramDocument,
  ParseDiagramJson,
  SerializeDiagramJson,
  type DiagramDocument,
} from '@memberjunction/diagram-core';
import {
  DEFAULT_DIAGRAM_FORMAT_LIMITS,
  DetectDiagramFormat,
  ExportDiagram,
  ExportDiagramToPdf,
  ImportDiagram,
  type DiagramFormatDiagnostic,
  type DiagramFormatId,
  type DiagramMermaidDialect,
} from '@memberjunction/diagram-core/formats';

/** Supported diagram export formats for Connected Drive and Library transfer. */
export type DiagramDriveTransferFormat = 'vsdx' | 'drawio' | 'lucid' | 'mmd' | 'svg' | 'pdf' | 'json';

/** Maximum diagram import size accepted by browser/Library conversion (50 MiB, matching §3.1). */
export const MAX_LIBRARY_DIAGRAM_IMPORT_BYTES = DEFAULT_DIAGRAM_FORMAT_LIMITS.ZipMaxCompressedBytes; // 50 MiB DoS ceiling (§3.1)

const DIAGRAM_SPECIFIC_EXTENSIONS: ReadonlySet<string> = new Set([
  'vsdx',
  'drawio',
  'lucid',
  'mmd',
  'mermaid',
  'svg',
]);

export interface DiagramConversionOutcome {
  Content: string;
  DetectedFormat: DiagramFormatId;
  Title: string;
  Warnings: DiagramFormatDiagnostic[];
  Losses: DiagramFormatDiagnostic[];
}

export interface DiagramExportBytesOutcome {
  Bytes: Uint8Array;
  MimeType: string;
  Extension: string;
  Warnings: DiagramFormatDiagnostic[];
  Losses: DiagramFormatDiagnostic[];
}

/**
 * Angular service wrapping L0 `@memberjunction/diagram-core/formats` and
 * `@memberjunction/artifacts-core`'s strict archive adapter for local file conversion,
 * Connected Drive import/export, and Diagram starter generation (§3, §5.1, PR1-S39).
 */
@Injectable({
  providedIn: 'root',
})
export class DiagramTransferService {
  /** Builds a valid, empty v2 `DiagramDocument` JSON string with one default page and layer. */
  public BuildStarterDiagramContent(title: string): string {
    const cleanTitle = title.trim() || 'Untitled Diagram';
    const id = `diagram-${Date.now().toString(36)}`;
    const doc: DiagramDocument = NormalizeDiagramDocument({
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: id,
      Title: cleanTitle,
      Direction: 'vertical',
      DefaultRouting: 'orthogonal',
      GridSize: 8,
      Pages: [{ ID: 'page-1', Name: 'Page 1', Order: 0 }],
      Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false }],
      Nodes: [],
      Edges: [],
      Groups: [],
      Annotations: [],
    });
    return SerializeDiagramJson(doc, true);
  }

  /** Validates and canonicalizes raw Diagram JSON submitted via custom creation flows. */
  public ValidateAndNormalizeCustomDiagramContent(rawContent: string): string {
    const parsed = ParseDiagramJson(rawContent);
    const normalized = NormalizeDiagramDocument(parsed);
    return SerializeDiagramJson(normalized, true);
  }

  /** Returns true when a filename extension belongs directly to a Diagram format. */
  public IsDiagramFileExtension(extension: string): boolean {
    return DIAGRAM_SPECIFIC_EXTENSIONS.has(extension.trim().toLowerCase());
  }

  /**
   * Sniffs bytes + filename to determine whether an uploaded or remote file should convert
   * into a native MJ Diagram (`null` when it is a non-diagram file such as generic JSON/XML).
   */
  public SniffDiagramFormat(bytes: Uint8Array, fileName: string): DiagramFormatId | null {
    if (bytes.byteLength > MAX_LIBRARY_DIAGRAM_IMPORT_BYTES) {
      throw new Error(
        `File "${fileName}" (${bytes.byteLength} bytes) exceeds the ${MAX_LIBRARY_DIAGRAM_IMPORT_BYTES}-byte diagram import limit.`,
      );
    }
    const ext = this.extractExtension(fileName);
    if (ext === 'png' || ext === 'pdf') {
      throw new Error(`Importing ".${ext}" files as editable diagrams is not supported.`);
    }

    const archive = CreateDiagramArchiveAdapter();
    if (DIAGRAM_SPECIFIC_EXTENSIONS.has(ext)) {
      return DetectDiagramFormat(bytes, fileName, archive);
    }

    if (ext === 'xml' || ext === 'json') {
      try {
        const detected = DetectDiagramFormat(bytes, fileName, archive);
        if (detected === 'drawio' || detected === 'lucid') {
          return detected;
        }
        if (detected === 'json') {
          const text = archive.DecodeUtf8(bytes);
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            Array.isArray(parsed.Nodes) &&
            Array.isArray(parsed.Edges)
          ) {
            return 'json';
          }
        }
      } catch {
        return null;
      }
    }

    return null;
  }

  /** Converts bounded local or Connected Drive file bytes into normalized v2 Diagram JSON. */
  public ConvertBytesToDiagramJson(
    buffer: ArrayBuffer | Uint8Array,
    fileName: string,
    fallbackTitle: string,
    explicitFormat?: DiagramFormatId,
  ): DiagramConversionOutcome {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength === 0) {
      throw new Error(`File "${fileName}" is empty and cannot be imported as a diagram.`);
    }
    if (bytes.byteLength > MAX_LIBRARY_DIAGRAM_IMPORT_BYTES) {
      throw new Error(
        `File "${fileName}" (${bytes.byteLength} bytes) exceeds the ${MAX_LIBRARY_DIAGRAM_IMPORT_BYTES}-byte diagram import limit.`,
      );
    }

    const archive = CreateDiagramArchiveAdapter();
    const format = explicitFormat ?? this.SniffDiagramFormat(bytes, fileName);
    if (!format) {
      throw new Error(`Unable to detect a supported diagram format for "${fileName}".`);
    }

    const imported = ImportDiagram(bytes, {
      Format: format,
      FileName: fileName,
      Archive: archive,
    });
    const normalized = NormalizeDiagramDocument(imported.Document);
    const title = normalized.Title?.trim() || fallbackTitle.trim() || 'Untitled Diagram';
    normalized.Title = title;

    return {
      Content: SerializeDiagramJson(normalized, true),
      DetectedFormat: imported.Format,
      Title: title,
      Warnings: imported.Warnings,
      Losses: imported.Losses,
    };
  }

  /** Serializes a native Diagram artifact into bytes for Connected Drive or local download export. */
  public ExportDiagramBytes(
    content: string,
    artifactName: string,
    format: DiagramDriveTransferFormat,
    mermaidDialect?: DiagramMermaidDialect,
  ): DiagramExportBytesOutcome {
    const doc = NormalizeDiagramDocument(ParseDiagramJson(content));
    const stem = (artifactName || doc.Title || 'diagram').trim();

    if (format === 'pdf') {
      const pdf = ExportDiagramToPdf(doc, { Title: stem });
      return {
        Bytes: pdf.Bytes,
        MimeType: 'application/pdf',
        Extension: 'pdf',
        Warnings: pdf.Warnings.map((w) => ({ Code: w.Code, Message: w.Message, PageID: w.PageID })),
        Losses: [],
      };
    }

    const targetFormat: DiagramFormatId = format === 'mmd' ? 'mermaid' : format;
    const archive = CreateDiagramArchiveAdapter();
    const exported = ExportDiagram(doc, {
      Format: targetFormat,
      FileName: stem,
      MermaidDialect: mermaidDialect,
      Archive: archive,
    });

    return {
      Bytes: exported.Bytes,
      MimeType: exported.MimeType,
      Extension: format,
      Warnings: exported.Warnings,
      Losses: exported.Losses,
    };
  }

  private extractExtension(fileName: string): string {
    const clean = (fileName ?? '').trim();
    const dot = clean.lastIndexOf('.');
    return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
  }
}
