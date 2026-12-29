# @memberjunction/content-pipeline

The processor that runs content pipeline stages under Record Set Processing, the hydrator and committer,
and the built-in stages and extractors. Start with
[`@memberjunction/content-pipeline-base`](../base/README.md) if you are writing a stage, and see the
**[Content Pipeline, Training, and Retrieval Guide](../../../guides/CONTENT_PIPELINE_GUIDE.md)** for the
end-to-end architecture, configuration precedence, `ContentAutotagging` relationship, and retrieval integration.

## How a stage runs

```
Record Set Processing     selects records with the Record Process's filter
      ↓ ProcessRecord / ProcessBatch
PipelineProcessor         hydrate → run the configured stage(s) → commit unless a test
      ↓ Run(workingRecord, context)
Stages                    Discover · Extract · Tag · Segment · Embed · Graph · Delete (and NoOp)
```

`ContentPipelineStartup` registers the `Pipeline Stage` work type and its paired
`PipelineProcessRunTracker`, which opens a Process Run Detail row when a record starts and updates it in
place as the stage reports progress. `ServerBootstrap` depends on this package so the startup class loads;
outside a server, call `RegisterPipelineWorkType()` and `LoadContentPipelineStages()` yourself.

## Configuring a Record Process

```json
{
  "Stages": ["Extract"],
  "IsTest": false,
  "StageBudgetMs": 30000,
  "Options": { "Tuning": { "MaxArchiveMembers": 10000 }, "ObjectKeyTemplate": "{ContentSourceID}/{RecordID}-{Name}" }
}
```

- `Stages` names one stage in production. A test run may chain several (`["Discover", "Extract"]`); the
  processor hands each stage's output straight to the next, in memory.
- `IsTest` (or a dry run) withholds every commit. Produced records are still reported, under their URL.
- `StageBudgetMs` time-boxes each stage per record by aborting its signal.

## The stages, and what they reuse

| Stage | Runs over | Reuses |
|---|---|---|
| Discover | Content Source | The source type's existing driver (`ContentSourceType.DriverClass`, an `AutotagBase` subclass) and its `Discover` method (`Options.Mode`: `'Discover'` incremental via `LastDiscoveredAt` minus `ClockSkewOverlapMs`, or `'Sync'` exhaustive orphan sweep via `LastSyncedAt`); session access via `AccessResolver` (`BaseAccessDriver`, including `CredentialAccessDriver`) |
| Extract | Content Item | Detection rules from `MJ: Content File Types`; `AccessResolver` + the driver's `Fetch` or `HttpGet`; `@memberjunction/document-parsing`; SHA-256 content checksum reconciliation; durable copies through `FileStorageEngine.UploadFile` |
| Tag | Content Item | `BaseContentClassifier` registry (`ClassifierKey`), defaulting to `ManagedPromptClassifier` wrapping the shared Content Autotagging prompt (`ContentAutotagPrompt`), plus `DecisionTaxonomyClassifier` (`ClassifierKey: 'DecisionTaxonomy'`, `SupportsMedia = true`) for single-pass multimodal (video, audio, image, PDF, text) taxonomy classification, closed-set attributes, triage flags, and shadow evaluation (`ShadowDecisionClassifier: true`) via `AIDecisionRunner` / `GeminiDecision`; media loaded through `ContentMediaLoader`; tags promoted through `TagEngine` |
| Segment | Content Item | `@memberjunction/ai-segmentation` (`SegmenterKey`); with no key configured, headed text goes to `StructuralText` and paged text without headings to `PagedContent` (see [Document structure](#document-structure-pages-headings-and-section-summaries)) |
| SectionSummary | Content Item Chunk | `BaseSectionSummarizer` registry (`SummarizerKey`, default `ManagedPrompt` → `ManagedPromptSectionSummarizer` running `Content Section Summary`) and `BuildDocumentOutline` from `content-pipeline-base`; opt-in via `SummaryStatus = 'Pending'` (seeded by `Segment`), writes `Description` + `LastSummarizedAt` on each section's first chunk |
| Embed / Delete | Chunk or Item | `ContentVectorInfrastructure` (shared with the autotagger) for index, model, credential and namespace; `AIEmbeddingRunner`; the vector providers |
| Graph | Content Item | `ResolveGraphOverlayConfig` (`ContentSource.GraphID` + `Configuration.GraphOverlay`), model-backed `ManagedPromptConceptSynthesizer` (`Graph Concept Extraction` managed prompt via `AIPromptRunner` + `AIConfigurationID`), `ValidateModelExtractionOutput` (prompt-injection safe, `Status = 'Proposed'`, edge-type endpoint checks, no document tags in `Synonyms`), SHA-256 section caching (`MJ: Content Item Attributes`), `MaxCostPerRunUSD` cap, full heading paths on each section (`ApplyFullHeadingPaths`), and `Outcome.Skipped` when unconfigured so upstream ingestion & vectorization still complete. See the **[Canon-First Methodology & Semantic Graphs Guide](../../../guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)** |

Every stage resolves its settings in the same precedence order:
**Item override → Run `Configuration` (`Options`) → Content Source → Content Source Type / Content Type → File Type / Default**.

## Reading the web

Web settings (`PageRenderer`, `PageRenderMode`, `PageRendererOptions`, `Website.*`) resolve through
`ResolveWebFetchSettings` (in `content-pipeline-base`): run, then source, then its `SourceSpecificConfiguration`,
then the source type, the same in Extract and the website crawl. This package provides:

- **`HeadlessPageRenderer`** (`PageRenderer: 'Headless'`): Playwright Chromium with every request and redirect hop
  checked by the SSRF guard, the session restored per page, and `PageRendererOptions` honoured. Launch arguments come
  from `MJ_HEADLESS_CHROMIUM_ARGS` (or `HeadlessPageRenderer.LaunchArgs`).
- **`FormLoginAccessDriver`** (`AccessDriverKey: 'FormLogin'`) and **`BrowserLoginAccessDriver`**
  (`'BrowserLogin'`): sign in to a members-only site and hand the session on as cookies (and, for a browser login,
  the browser's storage state for the session's origins). `LoginSession.ts` holds what they share; cookies are kept in a `tough-cookie` jar, and a form login's redirects go through `HttpRequest`'s SSRF-checked `OnRedirect` hook.
- **`HtmlExtractor`** (charset from the BOM, the served `Content-Type`, then `<meta charset>`; `ExtractorOptions.Html.TitleSelector`)
  and **`ManifestExtractor`** (`DetectByHeader`, `FallbackLinkColumns`, `KeyColumns`, `KeyAsURL`).

When a page is rendered is the source's `BasePageRenderPolicy` (`PageRenderMode`, in `content-pipeline-base`).
An extractor reading a single document may return its `Date` and `Decorator` as block `Fields`; Extract applies them
to the item. Details: the guide's Stage 2.

## Document structure: pages, headings and section summaries

PDF and Word text keeps its structure through extraction and segmentation, so chunks know their page and
their heading, and an item's chunks form an outline (`BuildDocumentOutline` in `content-pipeline-base`).

- **Extract.** `PdfExtractor` uses `BuildStructuredPdfText` from `@memberjunction/document-parsing`: pages are
  separated by a form feed, and a trusted PDF outline (bookmarks) becomes Markdown headings. `WordExtractor`
  uses `ParseWordToStructuredText`, which turns Word heading styles into Markdown headings. Set
  `ExtractorOptions.Pdf.PreserveStructure: false` (or `ExtractorOptions.Word.PreserveStructure: false`) for
  the old flat text.
- **Segment.** When no `SegmenterKey` is configured, `SegmentStage` looks at the text: Markdown headings (or
  `<h1>`-`<h6>` in HTML) go to `StructuralText`; page breaks without headings go to `PagedContent`; anything
  else, and every caption transcript, keeps `FixedWindow`. A configured key always wins. HTML split by
  structure is cleaned with `HeadingsAsMarkdown` and segmented with `HeadingSyntax: 'markdown'`, so the
  cleaner does not flatten the headings the segmenter needs. Every segmenter splits at page breaks and stamps
  `PageNumber` on each chunk.
- **Section summaries (opt-in).** `SectionSummaryStage` (`SectionSummary`, runs over `MJ: Content Item
  Chunks`, `StatusField = 'SummaryStatus'`) summarizes each section and writes `Description` and
  `LastSummarizedAt` onto the section's first chunk. `SegmentStage` leaves `SummaryStatus` `NULL` unless
  `SectionSummaries.Enabled` is `true` in the configuration cascade, in which case headed chunks start
  `'Pending'`. Continuation chunks, items without headings, chunks that already have a summary, sections
  shorter than `MinSectionCharacters`, and empty/`NONE` replies settle to `SummaryStatus = 'Skipped'` without
  re-polling. A dry run (`IsTest`) calls no model. Summarization delegates to a registered
  `BaseSectionSummarizer` (`SummarizerKey`); the default, `ManagedPromptSectionSummarizer` (`'ManagedPrompt'`),
  runs the `Content Section Summary` prompt (overridable via `PromptName` / `AIConfigurationID`). Re-segmenting
  mints new chunks, so a changed section is summarized again.

  The `Content Pipeline — Section Summary` record process selects `(SummaryStatus = 'Pending') AND
  (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`. Settings layer across
  `ContentSourceType → ContentType → ContentSource.Settings → ContentSource.Configuration → Run.Configuration`
  under `SectionSummaries` (or top-level in Record Process `Options`):

  | Option | Default | Meaning |
  |---|---|---|
  | `Enabled` | `false` | Opt-in switch (`SectionSummaries.Enabled`); `Segment` sets `SummaryStatus = 'Pending'` on headed chunks |
  | `SummarizerKey` | `'ManagedPrompt'` | Registered `BaseSectionSummarizer` driver key |
  | `PromptName` | `'Content Section Summary'` | Managed prompt executed by `ManagedPromptSectionSummarizer` |
  | `AIConfigurationID` | `null` | Optional `MJ: AI Configurations` ID selecting the model tier |
  | `MinSectionCharacters` | 400 | Shorter sections are skipped; the outline preview already shows them whole |
  | `MaxInputCharacters` | 12000 | How much of the section the model reads |
  | `MaxWords` | 60 | The summary's word budget |

- **Graph extraction.** When an item's chunks form a heading tree, the Graph stage gives each section its
  full heading path ("Policies > Retention > Appeals") instead of only its nearest heading
  (`ApplyFullHeadingPaths` in `graph/GraphStageSectionLoader.ts`).

Agents read the outline and individual sections through the `Get Document Outline` and `Read Document
Section` actions in `@memberjunction/core-actions`.

## Hydrate and commit

`WorkingRecordHydrator` and `WorkingRecordCommitter` are the only code that touches the database.

- **Lookup fields carry a name.** A stage sees `FileType = 'pdf'`; the column is `ContentFileTypeID`,
  resolved by name from the cached Knowledge Hub metadata. A name that matches nothing leaves the column unset.
- **Produced records are matched, not duplicated.** A Content Item is matched by URL within its source.
  Extract computes the SHA-256 checksum of the extracted text: an unchanged checksum is a no-op (or promotes
  `EmbeddingStatus` to `'MetadataOnly'` when item metadata changed); a changed checksum resets downstream
  statuses. Re-segmenting mints new chunks and marks the old ones for the Delete stage.

## Graph evidence retraction and concept governance (`GraphEvidenceRetractor`)

When content items or chunks are deleted, `DeleteStage` / `DeleteContentItemStage` invoke `GraphEvidenceRetractor`
to remove pipeline-inferred evidence without leaving edgeless approved concepts behind:

- **Pre-validated, transactional retraction**: `GraphEvidenceRetractor` runs inside `RunInEntityTransaction` and
  `GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION` (scoped to both `'MJ: Graph Edges'` and `'MJ: Graph Concepts'`).
  Before removing any remaining `Inferred` edges from an orphaned concept, it batches remaining-edge lookups and
  verifies concept deletability (`Origin === 'Inferred'`, `Status !== 'Deprecated'`, `CheckDeleteRefusal()`, and
  entity `Delete` permissions). If a concept is non-deletable (or has any `Declared` edge), its remaining edges are
  preserved. If `concept.Delete()` fails mid-flight, the transaction rolls back so edges are never orphaned.
- **Pipeline-originated vs. curated concepts**: `MJGraphConceptEntityServer.Delete()` allows deleting `Inferred`
  (non-`Deprecated`) concepts inside `GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION`, reading persisted `Status` and
  `Origin` (`OldValue`). Manually curated (`Declared`) concepts and `Deprecated` tombstones remain gated behind
  `Graph: Approve Edges`.
- **Inverted concept field governance**: `MJGraphConceptEntityServer` governs every updatable non-`Status`,
  non-`__mj*` column on `Approved`, `Deprecated`, and `Provisional` concepts by default (`IsGovernedConceptFieldName` /
  `HasGovernedConceptFieldChanges`) so newly added schema columns cannot bypass governance.

## Document retrieval benchmark

`src/evaluation/document-retrieval/` measures how well a retriever finds the section of a document that
answers a question: search over chunks, against navigation by outline. It runs offline, with no model, and
takes any retriever that implements `IDocumentRetriever`. See its
[README](src/evaluation/document-retrieval/README.md) for the metrics, the baselines and the measured numbers.

## Related Guides

- [Content Pipeline Guide](../../../guides/CONTENT_PIPELINE_GUIDE.md)
- [Content Autotagging Guide](../../../guides/CONTENT_AUTOTAGGING_GUIDE.md)
- [Content Segmentation Guide](../../../guides/CONTENT_SEGMENTATION_GUIDE.md)
