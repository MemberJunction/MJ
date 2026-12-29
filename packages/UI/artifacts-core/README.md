# `@memberjunction/artifacts-core`

Framework-free, MemberJunction-free artifact engines and utilities lifted from `@memberjunction/core-entities` and `@memberjunction/ng-artifacts`.

## Entry Points

- **`@memberjunction/artifacts-core` (`L0`)**: Pure TypeScript engines with zero DOM, Angular, React, Node, or MemberJunction runtime dependencies:
  - **Sheets (`sheets/`)**: Full production `SpreadsheetEngine` (90 formula functions, `RawValue`, dynamic arrays, spill ranges, conditional formatting, data validation, sorts/filters, charts, freeze panes, XLSX/ODS/CSV import/export) + `SpreadsheetHostAdapter` contract.
  - **Slides (`slides/`)**: Full production `SlideDeckEngine` (16 slide layouts, `SLIDE_LAYOUT_CATALOG`, 8 theme presets, Markdown deck parser with speaker notes and live-data slides, offline HTML export), `SlideDeckPptxEngine` (PPTX import/export), and `SlideDeckHostAdapter` contract.
  - **Docs (`docs/`)**: `DocumentDesignPresets` (`ParseDocumentFrontmatter`, `SerializeDocumentFrontmatter`, `DOCUMENT_DESIGN_PRESETS`, `ResolveDocumentDesignPreset`), `:::mj-block` fence parsing/serialization (`ParseDocumentBlocks`, `SerializeDocumentBlock`, `ReplaceDocumentBlock`), lock validation helpers, and frozen-snapshot identity/HMAC/validation utilities.
  - **Brand (`brand/`)**: Pure brand-kit theme derivation, WCAG contrast correction, logo selection, image/CSS sanitization (`MAX_BRAND_IMAGE_URL_CHARS`), and generation policy resolution.
  - **Office (`office/`)**: Pure ZIP archive utilities (`OfficeZipUtil`, `BuildSafeZipArchive`, `ExtractSafeZipArchive`) and round-trip binary/XML adapters (`DocxOpenXmlAdapter`, `OdfOpenDocumentAdapter`, `PptxPatchAdapter`, `XlsxCommentSyncAdapter`).
  - **Diff (`diff/`)**: Bounded Myers `O((M+N)D)` sequence and line diff engine with Patience-style linear anchor fallback (`ComputeBoundedSequenceDiff`, `ComputeLineDiff`).
- **`@memberjunction/artifacts-core/dom` (`L1`)**: DOMPurify HTML/SVG sanitization and CSP-hardened sandboxed preview/print helpers (`EscapeHtml`, `SanitizeHtmlForSandboxedFrame`, `SanitizeSvgForSandboxedFrame`, `BuildSandboxedHtmlDocument`, `OpenHtmlInSandboxedWindow`, `PrintHtmlInSandboxedIframe`).

## Host Adapter Contract (Important for MJ Callers)

Engines constructed directly from `@memberjunction/artifacts-core` (`new SpreadsheetEngine()`, `new SlideDeckEngine()`) run **without a MemberJunction host adapter by default**:

- `=MJ.*` spreadsheet formulas and slide live blocks return explicit host-unavailable errors when no `SpreadsheetHostAdapter` / `SlideDeckHostAdapter` is supplied.
- Entity-backed frozen block snapshots fail closed when no host field-security/entity resolver is injected.
- MemberJunction application and server code should continue using the `@memberjunction/core-entities` `.Instance` facades (`SpreadsheetEngine.Instance`, `SlideDeckEngine.Instance`, `DocumentLiveBlockEngine.Instance`, `BrandKitEngine.Instance`), which automatically inject the MJ `RunView` / `RunQuery` / `ArtifactPermissionEngine` / FLS adapters.

## Consumers

- [`@memberjunction/core-entities`](../../MJCoreEntities) (MJ data-bound engine facades and Office adapters)
- [`@memberjunction/ng-artifacts`](../../Angular/Generic/artifacts) (`L3A`)
