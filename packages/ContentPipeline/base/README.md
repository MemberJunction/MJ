# @memberjunction/content-pipeline-base

The working record, the stage contract, and the driver and extractor contracts shared by every content
pipeline stage. Nothing here touches a database. For the end-to-end architecture, `ContentAutotagging`
relationship, and retrieval integration, see the
**[Content Pipeline, Training, and Retrieval Guide](../../../guides/CONTENT_PIPELINE_GUIDE.md)**.

## The working record

One structure passes from stage to stage: an identity, a fixed set of well-known fields that map onto
real columns, and an in-memory extension space.

```ts
record.Propose('Title', parsed.heading, 6, 'Extract.Html');  // persisted, competes on confidence
record.SetExtension('Extract.Html', 'headingDepth', 2);      // in memory, for a later stage this run
record.MarkComplete();                                       // nothing further needs to happen
```

Stages read and write the record, while the hydrator and committer (in `@memberjunction/content-pipeline`)
persist the working record's fields and child items. Stages that perform direct side effects beyond the
working record (durable file copies, tag/attribute rows, embedding/vector store writes, and dependent
deletion marking) suppress those writes when `StageContext.IsTest` is true so the same stage code can
run live or as a dry-run test.

**Confidence, not order.** Each well-known field carries an integer confidence and the stage (`SetBy`) that
set it. Across different stages (or different `SetBy` sub-sources in the same run), a proposal wins only if
its confidence is strictly higher; when a stage re-executes on a hydrated field it previously wrote, it can
refresh its own prior value at any confidence, and repeated proposals from the exact same `SetBy` within one
run win at equal-or-higher confidence (`>=`). The baseline scores live in `ConfidenceScale`, can be
overridden per source type, per source, or per run under `Configuration.Confidence` via `ResolveConfidence`,
and are recorded per field in the `FieldConfidence` column:

```json
{ "Title": { "Score": 4, "SetBy": "Discover.RSS" } }
```

## Configuration precedence

Every stage resolves its driver keys (`ExtractorKey`, `SegmenterKey`, `ClassifierKey`, `AccessDriverKey`)
and confidence scale (`Confidence`) through one precedence order, from most specific to least specific:

1. **Item override** (e.g. `ExtractorKeyOverride` on an item)
2. **Run `Configuration`** (`StageContext.Configuration`, populated from `RecordProcessRun.Configuration.Options`)
3. **Content Source** (`ContentSource.Configuration` and per-extension `ContentSource.Configuration.Extractors`)
4. **Content Source Type / Content Type** (`ContentSourceType.Configuration` / `ContentType.Configuration`)
5. **File Type / Default** (`ContentFileType.ExtractorKey`, capability detection, or the built-in default)

Settings read from a source's own layers (web settings, access, `Tuning`, ...) use one order, implemented once in
`ConfigurationLayers.ts` (`ConfiguredValue`, `ConfiguredPath`, `MergedWebsiteConfiguration`, `TuningFor`, `SourceLayers`):
run, then source, then its `SourceSpecificConfiguration`, then the source type. A Discover driver gets the run's and
the type's configuration on `DiscoverRequest.RunConfiguration` / `TypeConfiguration`. Every registered driver class
(stages, access drivers, extractors, classifiers, synthesizers, renderers, render policies) is resolved by key
through `ResolveRegistered`.

## The stage contract

A stage extends `BasePipelineStage` and registers under its name; adding one is writing a class, never
editing a list.

```ts
@RegisterClass(BasePipelineStage, 'Extract')
export class ExtractStage extends BasePipelineStage {
    public readonly Name = 'Extract';
    public readonly Entity: WorkingRecordEntity = 'Content Item';
    public readonly StatusField = 'ExtractionStatus';

    public async Run(record: WorkingRecord, context: StageContext): Promise<StageOutcome> { ... }
}
```

- **Cold start is normal.** A stage gets a record hydrated moments ago, with no other stage run first;
  a missing optional field is a legitimate input.
- **Return an outcome.** `Outcome.Complete / Skipped / Fatal / Retry`, or throw `TransientStageError` /
  `FatalStageError`. Any other throw is treated as fatal.
- **Honour `context.Signal`.** It fires when the stage's time budget runs out.
- **Be idempotent.** A commit that lands twice must leave the record correct.
- `Finalize` is an optional batch step for work far cheaper in bulk (Embed). It runs when the stage is
  last in the run's list.

The contract's names (`Signal`, `Log`, transient vs fatal) follow MJ's Work Queue handler contract, so a
future Record Set Processing → Work Queue bridge is an adapter, not a change to any stage.

## Driver contracts

- **Access drivers** (`access/BaseAccessDriver.ts`): turn a Content Source's `Configuration.AccessCredentials`
  (resolved from `MJ: Credentials`) and driver configuration into an in-memory `AccessArtifact` (headers,
  query params, cookies, or a token), cached for the run and never persisted on a Content Item.
- **Source drivers** (`discover/SourceDriver.ts`): the request/response types a Content Source Type's
  driver (`ContentSourceType.DriverClass`) implements for Discover (`Discover`, with incremental `Since`
  filtering, `SupportsExhaustiveWalk` for orphan sync, custom `Columns`, and per-item `Request` recipes)
  and Extract (`Fetch`).
- **Extractors** (`extract/BaseContentExtractor.ts`): turn bytes into one or more text blocks, registered
  by key and chosen by the extractor cascade. A single document's block `Fields` (its `Date`, `Decorator`) apply to
  the item; a container's go to its children. `ExtractRequest.ContentType` carries the served content type (for a
  text document's charset).
- **Page renderers and render policies** (`render/`): `BasePageRenderer` loads a page as a browser builds it
  (`PageRenderer`); `BasePageRenderPolicy` decides when (`PageRenderMode`: `Always` or `WhenEmpty`), with `IsDocumentContentType` (network-utils), `RendersAfterRefusal` and `LooksLikeEmptyPage`
  (`Tuning.EmptyPageTextChars`). An `AccessArtifact` may carry a browser's `SessionStorageState`
  (`Extensions.StorageState`) for a renderer to restore.
- **Classifiers** (`tag/BaseContentClassifier.ts`): turn extracted text and an active taxonomy into tag
  observations and summary proposals, registered by key (`ManagedPrompt` by default).
- **Graph overlay & concept synthesis** (`graph/`):
  - `GraphOverlay.types.ts` — `ContentSourceGraphOverlayConfig` & `ResolvedGraphOverlayConfig` (including `MaxCostPerRunUSD` with `DEFAULT_GRAPH_OVERLAY_MAX_COST_USD = 5.0`, `AIConfigurationID`, `ExtractionPromptName` defaulting to `DEFAULT_GRAPH_EXTRACTION_PROMPT_NAME`), `ResolveGraphOverlayConfig`, `GraphTypeDescriptor` (`MJ: Graph Types` with `IsCanon` & `Rank`), `GraphConceptTypeDescriptor`, `GraphAuthorityTierDescriptor`, `SemanticGraphType`, `GraphConceptType`, `ConceptTaxonomyMode`, and `GraphGroundingMode`.
  - `GraphExtractionInputs.ts` — the inputs `GraphStage` gathers before extraction (`ContentChunkSeedInput`, `ExistingGraphConceptSeed`, `SchemaGroundingTarget`). They are context for the model and for validating its output; none of them creates a concept on its own (D56).
  - `BaseConceptSynthesizer.ts` — the model-extraction contracts (`IGraphModelExtractor`, `ExtractSectionConceptsRequest`, `ExtractSectionConceptsResult`, `GraphExtractionSectionInput`, `SynthesizedGraphConcept`, `SynthesizedGraphEdge`, `GraphModelExtractionError`). Extraction is done by a model, one section at a time; when no model or AI configuration resolves, `GraphStage` skips with no writes (D58). There is no rule-based synthesis path. See the **[Canon-First Methodology & Semantic Graphs Guide](../../../guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)**.
- **Detection helpers** (`extract/`): byte signatures and file-type resolution over rules loaded from
  `MJ: Content File Types`, plus the fail-closed object-key template for durable copies.
- **Tuning** (`PipelineTuning`): operational knobs a run may set under `Options.Tuning`.

## Document outlines (`outline/`)

A long document is easier to search, cite and read when you know its sections and pages. Segment
already records them on every chunk — `SegmentTitle`, `ParentChunkID` (the first chunk of the
enclosing section) and `PageNumber` — so an outline is built from the chunks, with no extra storage.

- **`BuildDocumentOutline(rows, { PreviewChars })`** — pure. Turns chunk rows (`OutlineChunkRow`) into a
  `DocumentOutline`: sections in reading order, each with a 1-based `Number`, `Title`, `HeadingPath`
  (titles from the top down, joined by `" > "`), `Depth`, `ParentSectionID`, its own `ChunkIDs`, a page
  range, `Summary`, `Preview` and `Children`. A chunk continues the section before it when it has the
  same title and parent; untitled text before the first heading is its own untitled section, and a
  document with no headings is one untitled section (`HasHeadings: false`). A section's `SectionID` is
  its first chunk's ID. Its `StartPage`/`EndPage` cover its subsections too. `Summary` is the first
  chunk's `Description`, written by the opt-in Section Summary stage; `Preview` is the first
  `PreviewChars` characters (default `DEFAULT_OUTLINE_PREVIEW_CHARS`, 240) of the section's own text.
- **`BuildHeadingPaths(rows)`** — each chunk's heading path, keyed by chunk ID (`UUIDMap`). A chunk in an
  untitled section gets its nearest titled ancestor's path; one under no heading at all gets none.
- **`FindOutlineSection(outline, idOrNumber)`** — a section by its number, its section ID, or any of its
  chunk IDs.
- **`SectionChunkIDs(section, includeSubsections)`** — the chunk IDs to read, in order.

Two readers load an item's live chunks (`DeleteStatus IS NULL`) **as the calling user** through
`RunView`, so row-level and field-level security apply and an item the user cannot read is reported as
not found:

- **`LoadDocumentOutline(provider, user, contentItemID, { IncludePreviews })`** — the item and its
  chunks' structure fields in one `RunViews`, then, unless `IncludePreviews` is false, the text of each
  section's first chunk for previews. Because only first chunks are read, `CharacterCount` is null on
  this path.
- **`ReadDocumentSection(provider, user, request)`** — the text of one section (by number, section ID or
  chunk ID, with or without subsections) or of a page range, in reading order, up to `MaxCharacters`.
  The first chunk is always returned even when it alone exceeds the budget. When the budget stops the
  read, `Truncated` is true and `LastChunkID` names where to resume (`StartAfterChunkID` on the next call).

Content-shaped problems throw `DocumentOutlineReadError` with a `Code`: `ITEM_NOT_FOUND`, `NO_CHUNKS`
(not segmented yet, or no readable chunks), `SECTION_NOT_FOUND` (also when neither a section nor a page
range is given), `NO_PAGES` (a page range on a document without page numbers) and `READ_FAILED`. The
`Get Document Outline` and `Read Document Section` actions in `@memberjunction/core-actions` return
these codes as their result codes.
