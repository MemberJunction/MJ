# Incremental Document Authoring, Extraction & Compression

> [Core Actions Root](../../../../README.md) / [Files](../README.md) / **Document Authoring & Parsing**

All 8 actions in this group inherit from [`BaseFileHandlerAction`](../../utilities/docs/document-renderers-and-vectors.md) (`src/custom/utilities/base-file-handler.ts`), which supports reading input files from MJ Storage (`FileID`, strictly permission-gated as `ContextUser`), HTTP URLs (`FileURL`), or inline data.

---

## 1. Multi-Turn Binary Document Builder

Backed by [`ArtifactBuilderService`](../../utilities/docs/document-renderers-and-vectors.md) (`pdf-renderer.ts`, `docx-renderer.ts`, `xlsx-renderer.ts`), this 5-step workflow lets agents assemble large `.pdf`, `.docx`, or `.xlsx` files incrementally across turns without blowing up single-turn JSON payload limits:

1. **`__CreateDocument`** (`create-document.action.ts`) — Initializes a document (`DocumentType`, `FileName`, `Options`) and returns a UUID `Handle`.
2. **`__AddDocumentContent`** (`add-document-content.action.ts`) — Appends a JSON array of `Operations` to `Handle`, creating a tracked `SectionID`.
3. **`__PreviewDocument`** (`preview-document.action.ts`) — Returns a structured summary (document type, filename, section IDs, block counts) so the agent can review progress.
4. **`__ModifyDocumentSection`** (`modify-document-section.action.ts`) — Replaces or deletes a specific `SectionID` on `Handle` (`Action`: replace/remove + `Operations`).
5. **`__FinalizeDocument`** (`finalize-document.action.ts`) — Renders the binary file, writes it to MJ Storage (`StorageAccountName`, `StoragePath`, optional `FileName`), outputs `FileOutput` for automatic artifact attachment, and disposes `Handle`.

> **Note:** Handles live in-memory inside `ArtifactBuilderService` for the Node.js process lifetime. Always finalize within the same server session.

---

## 2. Document Extraction & Archive Compression

- **`__PDFExtractor`** (`pdf-extractor.action.ts`): Uses **`pdfjs-dist`** (Mozilla PDF.js) for broad PDF compatibility (including `pdfkit`-generated PDFs) and accurate per-page extraction. Inputs: `ExtractType`, `PageNumbers`, `MergePages`, `IncludePageBreaks`.
- **`__ExcelReader`** (`excel-reader.action.ts`): Uses **`exceljs`** to convert workbooks to JSON. Inputs: `SheetName`, `SheetIndex`, `Range`, `HasHeaders`, `DateFormat`, `EmptyCellValue`, `IncludeHidden`.
- **`File Compress`** (`file-compress.action.ts`): Compresses (`Operation = 'compress'`) or decompresses (`Operation = 'decompress'`) ZIP archives via `archiver` / `unzipper`. Inputs: `Operation`, `CompressionLevel`, `Format`, `OutputFileID`, `FileName`.

---

## Navigation

- [Back to Files README](../README.md)
- [Cloud File Storage Guide](./cloud-storage.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
