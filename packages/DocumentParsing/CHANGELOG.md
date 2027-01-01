# @memberjunction/document-parsing

## 6.3.0-edge.9

## 6.3.0-edge.8

## 6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 1f4ce82: Documents keep their structure through the content pipeline, and agents can navigate it.
  - **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
  - **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
  - **Outlines, section reading, and automatic search hints.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach optional advisory `DocumentOutline` hints on hits from long/multi-section documents (handling IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) while leaving the call decision to the agent.
  - **Section summaries (opt-in, status-driven stage).** Added `SummaryStatus` and `LastSummarizedAt` columns (SQL Server + PostgreSQL) on `MJ: Content Item Chunks`, pluggable `BaseSectionSummarizer` contract and layered `ResolveSectionSummaryConfig` in `@memberjunction/content-pipeline-base`, and `@RegisterClass(BaseSectionSummarizer, 'ManagedPrompt')` `ManagedPromptSectionSummarizer`. `SegmentStage` leaves `SummaryStatus` `NULL` unless `SectionSummaries.Enabled` is `true`, in which case headed chunks start `'Pending'`; `SectionSummaryStage` (`StatusField = 'SummaryStatus'`) writes `Description` + `LastSummarizedAt` on each section's first chunk and settles continuation/short/empty chunks to `'Skipped'`; `Content Pipeline — Section Summary` polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
  - **Per-content-source Document Structure graphs.** A new derived `Contains` edge type and `EnsureContentSourceDocumentStructureGraph` (`@memberjunction/content-pipeline`) provision per-content-source (or multi-source) `Knowledge` graphs walking item → sections → subsections from `ContentItemID` and `ParentChunkID` so graph permissions follow source ownership. `ForeignKeyEdgeProvider` gains `ExtraFilter` and cross-dialect parent-entity `ScopeFilter` (`ForeignKeyScopeFilter`).
  - Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.

## 6.3.0-edge.5

### Minor Changes

- 7bb2acf: Implement MemberJunction framework-side Content Pipeline and Work Queue substrate fixes:
  - **RecordSetProcessor & Work Queue bridge (`S0`–`S2`, `S4`–`S6`, `N4`):** Enforce `MaxRecords` before calling `IRecordSetSource.NextBatch`, forward per-record `Signal`/`Attempt`/`MaxAttempts`/`DeliveryID`/`ReportProgress` and `IRecordSetSource.Close()`, refuse `DryRun` on queue-backed runs, settle per-record lease aborts immediately without tripping the run circuit breaker, add an open scope registry seam on `RecordProcessorRegistry` and `RecordProcessExecutor` (with `MaxRecords` on `RunRecordProcessOptions`), and implement `QueueRecordSetSource`, `QueueAwareProcessRunTracker`, and module-load `RegisterQueueScope()` in `@memberjunction/work-queue-engine`.
  - **Multimodal duration caps, streaming clip slicing, and model-aware fallback (`W1`):** Add `MaxVideoDurationSeconds` / `MaxAudioDurationSeconds` to `FileCapabilities` and optional `modelName` support on `BaseEmbeddings.GetFileCapabilities(modelName?)` (`GeminiEmbedding`: 120s / 80s for `gemini-embedding-2*`, text-only `null` for `gemini-embedding-001` / `text-embedding-004`); add bounded `ContentMediaLoader.DownloadFileToTempFile()` and pluggable `BaseMediaClipProcessor` / `FfmpegMediaClipProcessor` (with container/MIME transcode fallback and duration overshoot verification); probe and window textless audio/video via `FixedWindowSegmenter` (and clamp `TranscriptSegmenter` `MaxChapterMs`) in `SegmentStage`; slice `[StartMs, EndMs]` clips from a single per-`Finalize` temp file with inline byte clamping and capability-gated text fallback in `EmbedStage`.
  - **Item title in embedded text (`W3`):** Include the owning item's title in `protected EmbedStage.FormatEmbedText()`, deduplicated on whole-phrase boundaries against `Decorator` and `SegmentTitle`.
  - **Additional extractors & content file type metadata (`N5`):** Add OOXML `.pptx` (with `<p:sldIdLst>` slide ordering, `.rels` notes mapping, and pre-inflate entry filtering) and hardened legacy OLE2 `.doc` / `.ppt` support in `@memberjunction/document-parsing`; extend `WordExtractor` (`docx`, `doc`), register `PresentationExtractor` (`pptx`, `ppt`) and `XmlExtractor` (`xml` — namespace-aware JATS, NISO BITS, and generic XML fallback with `protected` extension points); wire `XML` (`Xml`), `DOC` (`Word`), `PPT` (`Presentation`), and `PPTX` (`Presentation`) in `metadata/content-file-types/.content-file-types.json`; and update `@memberjunction/server-bootstrap`'s class registration manifest.
  - **Pipeline stage & committer fixes (`#9`, `#10`, `#11`):** Promote `DiscoverStage.ResolveWalkSource` to `protected`, guard all persistence calls against aborted per-record leases, persist children and sweep orphans in `PipelineProcessor.finalizeBatch()`, thread per-record queue context through unique-`RecordID` batch waves in `ProcessBatch` and `finalizeBatch`, propagate `FailureKind` and final-attempt `Failed` commits in `PipelineProcessor`, preserve `DeliveryID` in `PipelineProcessRunTracker`, and set downstream statuses to `Pending` on first extraction in `WorkingRecordCommitter` only when all downstream statuses are null or `'Pending'`.

## 6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 09041a8: The Html extractor decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`, new), else its own `<meta>` declaration (a declared UTF-16 means UTF-8, per the HTML standard; a declaration in a comment or inside another attribute's text does not count), else UTF-8, so a windows-1252 page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element instead of `<title>` when the site's `<title>` is the same on every page; a selector that is not valid CSS is reported. `network-utils` gains `KnownCharset` and `CharsetOfContentType`, the one charset reader the HTTP client, the Html extractor and the website crawl share.

  The content-type helpers (`IsImageContentType`, `IsTextContentType`, `IsPdfContentType`, `IsSpreadsheetContentType`, `IsWordContentType`) move from `@memberjunction/document-parsing`, which never used them itself, to `@memberjunction/network-utils` (no dependencies), with a new `IsDocumentContentType` built from them. **document-parsing no longer exports them: code that imported them from `@memberjunction/document-parsing` must import them from `@memberjunction/network-utils`** (Get File Content now does).

  The `<meta>` prescan reads a tag to its first `>` outside a quoted value, drops a self-closing slash from an unquoted value (`charset=iso-8859-1/`), lets a blank `charset=""` defer to the tag's `http-equiv`, and, like `CharsetOfContentType`, takes `charset` only as a parameter of its own (not `x-charset=`).

## 6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 31c2439: The Web Page Content action no longer blocks the server while it converts a page. HTML-to-Markdown/text conversion (jsdom + turndown) and PDF text extraction (pdf-parse) now run on a worker thread, so a large page no longer holds every HTTP request and WebSocket on the process (MJ #5510); on an 870KB page the worst `/healthcheck` wait dropped from about 0.6s to 15ms. The output is unchanged. If the worker cannot start or keeps crashing, conversion runs in-process as before; set `MJ_WEB_CONTENT_IN_PROCESS=true` to force that. Also fixes PDF extraction that failed with "bad XRef entry" or "Command token too long" for some PDFs, depending on their size and the Node version: the bytes now reach pdf-parse as a plain `Uint8Array`, the one input shape its bundled pdf.js 1.10 reads correctly everywhere.

## 6.3.0-edge.0

## 6.2.0

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).

### Patch Changes

- 63e6af4: Installer and CLI fixes. `mj install` without `--tag` now pins the CLI, migrate and codegen to the release the scaffold resolved (persisted for resume) instead of npm's `latest` dist-tag, and warns when it has to fall back to `latest`. `--dir` is resolved to an absolute path, the resume guidance names that directory, and Windows gets a 30-minute dependency-install timeout. Monorepo installs clone the release tag with `git clone --depth 1` instead of extracting the zipball, and force pnpm. `mj migrate` defaults its request timeout to 30 minutes and names `MJ_MIGRATION_REQUEST_TIMEOUT` when a request times out. pdf-parse is raised to `^1.1.4`.

## 6.2.0-edge.8

### Patch Changes

- 63e6af4: Installer and CLI fixes. `mj install` without `--tag` now pins the CLI, migrate and codegen to the release the scaffold resolved (persisted for resume) instead of npm's `latest` dist-tag, and warns when it has to fall back to `latest`. `--dir` is resolved to an absolute path, the resume guidance names that directory, and Windows gets a 30-minute dependency-install timeout. Monorepo installs clone the release tag with `git clone --depth 1` instead of extracting the zipball, and force pnpm. `mj migrate` defaults its request timeout to 30 minutes and names `MJ_MIGRATION_REQUEST_TIMEOUT` when a request times out. pdf-parse is raised to `^1.1.4`.

## 6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 1090caa: Add the content pipeline framework: Discover, Extract, Tag, Segment, Embed and Delete stages that run over
  Content Sources, Items and Chunks through Record Set Processing's new `Pipeline Stage` work type. One
  working record passes between stages, each well-known field carrying a confidence score so stages resolve
  a shared field on merit. Only the hydrator and committer touch the database, so a test run is the same
  code with commits withheld.

  The stages reuse what MJ already has. Discover and Extract call the Content Source Type's existing driver
  (new optional `Discover` and `Fetch` on `AutotagBase`); file-type detection reads `MJ: Content File Types`
  (new `ByteSignature`, `IsText`, `ExtractorKey` columns, seeded in metadata); durable copies go through
  `FileStorageEngine.UploadFile`; Tag, Embed and Delete share the autotagger's prompt helpers and its new
  `ContentVectorInfrastructure`, which also routes a source or content type that names only a `VectorIndexID`
  (with no `EmbeddingModelID`) to that index using the index's own `EmbeddingModelID`. Document parsing moves
  into `@memberjunction/document-parsing`, used by Get File Content (which now trims extracted PDF and Word
  text) and the pipeline. Record Set Processing gains a per-work-type tracker pairing, so scheduled and
  on-change runs record the same detail rows as manual ones. Additionally, `AutotagLocalFileSystem` skips
  symbolic links and recurses into subfolders during tagging; `AutotagCloudStorage` normalizes extensions
  written with or without a leading dot and prefers the provider's first configured `MJ: File Storage Accounts`
  row over environment variables; `NormalizeAutotagKeywords` in `@memberjunction/content-autotagging` drops blank
  tag names; and `ContentItemTagBridge` in `@memberjunction/tag-engine` delegates `MJ: Tagged Items` creation to
  `TagEngine.CreateTaggedItem` (updating the stored weight on re-tagging).
