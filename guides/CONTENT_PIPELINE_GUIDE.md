# Content Pipeline, Training, and Retrieval Guide

**Read this before building or customizing content ingestion, document extraction, classification/autotagging, segmentation, vector embedding, or RAG retrieval pipelines in MemberJunction.**

- **Packages**:
  - [`@memberjunction/content-pipeline-base`](../packages/ContentPipeline/base/README.md) — `WorkingRecord`, `BasePipelineStage`, `ConfidenceScale`, `BaseAccessDriver`, `BaseContentExtractor`, `BaseContentClassifier`, `BaseConceptSynthesizer`, `IGraphModelExtractor`, `ResolveGraphOverlayConfig`, byte-signature detection, and `PipelineTuning` (zero database dependencies)
  - [`@memberjunction/content-pipeline`](../packages/ContentPipeline/engine/README.md) — `PipelineProcessor` (`WorkType = 'Pipeline Stage'`), `WorkingRecordHydrator`, `WorkingRecordCommitter`, `AccessResolver`, `ExtractorCascade`, `ManagedPromptClassifier`, `ManagedPromptConceptSynthesizer`, `ValidateModelExtractionOutput`, and the built-in stages (`Discover`, `Extract`, `Tag`, `Segment`, `Embed`, `Graph`, `Delete`, `DeleteContentItem`, `NoOp`)
  - [`@memberjunction/content-autotagging`](../packages/ContentAutotagging/README.md) — Source-type drivers (`AutotagBase` subclasses: `AutotagLocalFileSystem`, `AutotagCloudStorage`, `AutotagRSSFeed`, `AutotagWebsite`, `AutotagEntity`) and shared vector/prompt infrastructure (`ContentVectorInfrastructure`, `ContentVectorMetadata`, `ContentAutotagPrompt`)
  - [`@memberjunction/document-parsing`](../packages/DocumentParsing/src/index.ts) — Shared PDF, Word (`docx`), and Excel (`xlsx`) text extraction helpers
- **Companion Guides**:
  - **[Canon-First Methodology & Semantic Graphs Guide](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)** — How `ContentSource.GraphID` and `GraphStage` project document chunks and tags into `MJ: Graphs`, `MJ: Graph Concepts`, and `MJ: Graph Edges`
  - **[Record Set Processing & Record Processes Guide](RECORD_SET_PROCESSING_GUIDE.md)** — The execution substrate (`MJ: Record Processes`, batching, concurrency, rate limiting, resume, and `DryRun`)
  - **[Content Segmentation Guide](CONTENT_SEGMENTATION_GUIDE.md)** — How text and media are split into meaningful chunks via [`@memberjunction/ai-segmentation`](../packages/AI/Segmentation/README.md)
  - **[Taxonomy & Tagging Guide](TAXONOMY_TAGGING_GUIDE.md)** — How the formal `MJ: Tags` taxonomy is governed, scoped, embedded, and resolved
  - **[Search Overview Guide](SEARCH_OVERVIEW_GUIDE.md)** & **[Search Scopes & RAG+ Guide](SEARCH_SCOPES_AND_RAG_GUIDE.md)** — How trained content and vectors are queried by `SearchEngine.Search` and injected into AI agents

---

## 1. Overview: Content Training to Retrieval

MemberJunction treats **content training (ingestion and indexing)** and **retrieval (search and RAG)** as two halves of one lifecycle:

1. **Content Training (`ContentPipeline`)**: Discovers items across external and internal sources, extracts normalized text and metadata, classifies items into the governed tag taxonomy, segments content into semantic chunks, and embeds those chunks into vector indexes — while tracking per-stage state so re-runs, incremental updates, metadata-only refreshes, and deletions are idempotent.
2. **Retrieval (`SearchEngine` & Agent RAG+)**: Queries the resulting vector indexes, full-text indexes, entity rows, and `MJ: Tagged Items` inside governed **[Search Scopes](SEARCH_SCOPES_AND_RAG_GUIDE.md)**, fuses results via Reciprocal Rank Fusion (RRF), enforces entity row-level permissions and scope filters, and injects cited context into AI agent runs.

```mermaid
flowchart LR
    subgraph "1. Content Training (ContentPipeline)"
        S["MJ: Content Sources"] --> D["Discover / Sync"]
        D --> CI["MJ: Content Items"]
        CI --> E["Extract"]
        E --> T["Tag"]
        E --> SEG["Segment"]
        T --> TAGS["MJ: Content Item Tags<br/>& MJ: Tagged Items"]
        SEG --> CH["MJ: Content Item Chunks"]
        CH --> EMB["Embed"]
        EMB --> VEC[("Vector Index<br/>(Pinecone / Qdrant / pgvector)")]
        CI -. "Orphan / Removed" .-> DEL["Delete / Delete Chunks"]
        DEL -. "Purge vectors & rows" .-> VEC
    end

    subgraph "2. Retrieval (SearchEngine & RAG+)"
        VEC --> SE["SearchEngine.Search<br/>(Scoped RRF + Rerank)"]
        TAGS --> SE
        CI --> SE
        SE --> AG["AI Agents (RAG+)<br/>& Explorer Search"]
    end
```

---

## 2. Consolidation of `ContentAutotagging` into `ContentPipeline`

Historically, [`@memberjunction/content-autotagging`](../packages/ContentAutotagging/README.md) ran source crawling, file parsing, LLM keyword extraction, and vectorization inside a single monolithic loop (`AutotagBaseEngine` + `AutotagAndVectorizeContentAction`), where each provider's `Autotag()` method executed the entire pipeline start-to-finish.

The **Content Pipeline Framework** (`@memberjunction/content-pipeline-base` and `@memberjunction/content-pipeline`) replaces that monolithic loop with **six independent, observable, resumable stages** (`Discover`, `Extract`, `Tag`, `Segment`, `Embed`, `Delete`) orchestrated by **[Record Set Processing](RECORD_SET_PROCESSING_GUIDE.md)** (`WorkType = 'Pipeline Stage'`).

All active source drivers and shared AI/vector helpers have been unified with the pipeline, and `ContentPipeline` has **zero runtime dependency on legacy `AutotagBaseEngine`**:

| Capability | Active Pipeline Component | Legacy Status |
|---|---|---|
| **Source Drivers** | `AutotagBase` subclasses (`AutotagLocalFileSystem`, `AutotagCloudStorage`, `AutotagRSSFeed`, `AutotagWebsite`, `AutotagEntity`) implement `Discover(request)` for `DiscoverStage` and `Fetch(request)` for `ExtractStage` | `Autotag()` and `SetContentItemsToProcess()` are marked `@deprecated` |
| **Document Parsing** | [`@memberjunction/document-parsing`](../packages/DocumentParsing/src/index.ts) (`ParsePdf`, `ParseWord`, `ParseSpreadsheet`) invoked by `DocumentExtractor` in `ExtractStage` | Legacy `AutotagBaseEngine` parse methods delegate here |
| **Metadata Caching** | `KnowledgeHubMetadataEngine` (`@memberjunction/core-entities`) caches `MJ: Content Sources`, `MJ: Content Types`, `MJ: Content Type Attributes`, `MJ: Content Source Types`, `MJ: Content File Types`, and `MJ: Entity Documents` | `AutotagBaseEngine` delegates to `KnowledgeHubMetadataEngine` |
| **LLM Classification & Custom Attributes** | `ManagedPromptClassifier` (`TagStage`) calls `ContentAutotagPrompt` (`GetContentAutotagPrompt`, `BuildContentAutotagPromptData`, `GetContentTypeAttributePrompt`, `RunContentAutotagPrompt` with `ContentType.AIModelID` override) and persists `MJ: Content Item Tags` + `MJ: Content Item Attributes` | `AutotagBaseEngine` is marked `@deprecated` |
| **Taxonomy Promotion** | `ContentItemTagBridge` & `TagEngine` (`@memberjunction/tag-engine`) resolve free-text tags into `MJ: Tags` and create `MJ: Tagged Items` during `TagStage` | Unified into `@memberjunction/tag-engine` |
| **Vector Routing & Metadata** | `ContentVectorInfrastructure` & `ContentVectorMetadata` (`@memberjunction/content-autotagging`) resolve the vector index, embedding model, credential, namespace, and vector metadata payload for `EmbedStage` and `DeleteStage` | `AutotagAndVectorizeContentAction` is marked `@deprecated` |

---

## 3. Architecture, Schema, & Execution Model

### Database Schema (ER Diagram)

```mermaid
erDiagram
    ContentSourceType {
        uuid ID PK
        string Name
        string DriverClass
    }
    ContentSource {
        uuid ID PK
        uuid ContentSourceTypeID FK
        uuid ContentTypeID FK
        uuid ContentFileTypeID FK
        uuid EntityID FK
        uuid EntityDocumentID FK
        uuid VectorIndexID FK
        uuid EmbeddingModelID FK
        string Name
        string URL
        bit ForceDiscovery
        datetimeoffset LastDiscoveredAt
        datetimeoffset LastSyncedAt
        text Configuration
    }
    ContentType {
        uuid ID PK
        string Name
        uuid AIModelID FK
        uuid VectorIndexID FK
        uuid EmbeddingModelID FK
        int MinTags
        int MaxTags
    }
    ContentFileType {
        uuid ID PK
        string Name
        string FileExtension
        string ExtractorKey
        text ByteSignature
        bit IsText
    }
    ContentItem {
        uuid ID PK
        uuid ContentSourceID FK
        uuid ContentTypeID FK
        uuid ContentFileTypeID FK
        uuid ContentSourceTypeID FK
        uuid ParentID FK
        uuid EntityRecordDocumentID FK
        uuid FileID FK
        string VectorRecordID
        string ExtractorKey
        string ExtractorKeyOverride
        string Name
        string URL
        text Text
        string Checksum
        string ExtractionStatus
        string TaggingStatus
        string SegmentationStatus
        string EmbeddingStatus
        string DeleteStatus
        text FieldConfidence
    }
    ContentItemChunk {
        uuid ID PK
        uuid ContentItemID FK
        int Sequence
        text Text
        text Decorator
        string VectorRecordID
        string EmbeddingStatus
        string DeleteStatus
    }
    ContentItemTag {
        uuid ID PK
        uuid ItemID FK
        uuid TagID FK
        uuid AIPromptRunID FK
        string Tag
        float Weight
        text Reasoning
    }
    ContentItemAttribute {
        uuid ID PK
        uuid ContentItemID FK
        string Name
        text Value
    }
    Tag {
        uuid ID PK
        uuid ParentID FK
        string Name
        string DisplayName
    }
    TaggedItem {
        uuid ID PK
        uuid TagID FK
        uuid EntityID FK
        string RecordID
        float Weight
    }

    ContentSourceType ||--o{ ContentSource : "types"
    ContentSource }o--|| ContentType : "content type"
    ContentSource ||--o{ ContentItem : "items"
    ContentFileType ||--o{ ContentItem : "file type"
    ContentItem ||--o{ ContentItemChunk : "chunks"
    ContentItem ||--o{ ContentItemTag : "tags"
    ContentItem ||--o{ ContentItemAttribute : "attributes"
    ContentItemTag }o--o| Tag : "resolved tag"
    Tag ||--o{ Tag : "parent/child"
    Tag ||--o{ TaggedItem : "tagged items"
```

### Record Set Processing Integration

`ContentPipelineStartup` registers the `'Pipeline Stage'` work type and `PipelineProcessRunTracker` with [`@memberjunction/record-set-processor`](RECORD_SET_PROCESSING_GUIDE.md). Each stage is configured as an `MJ: Record Processes` row whose `ScopeFilter` selects records ready for that stage:

```mermaid
sequenceDiagram
    participant RSP as RecordSetProcessor
    participant PP as PipelineProcessor
    participant Hyd as WorkingRecordHydrator
    participant Stg as BasePipelineStage (e.g. ExtractStage)
    participant Com as WorkingRecordCommitter
    participant DB as MJ Database

    RSP->>PP: ProcessRecord / ProcessBatch (BaseEntity[], StageConfiguration)
    PP->>Hyd: Hydrate(entity, stageContext)
    Hyd->>DB: Load lookup names, FieldConfidence, chunk/item state
    Hyd-->>PP: WorkingRecord (in-memory)
    PP->>Stg: Run(workingRecord, stageContext)
    Stg-->>PP: StageOutcome (Complete | Skipped | Retry | Fatal)
    alt Finalize supported (e.g. EmbedStage batch)
        PP->>Stg: Finalize(records, stageContext)
    end
    alt IsTest === false && DryRun === false
        PP->>Com: Commit(workingRecord, outcome, stageContext)
        Com->>DB: Save entity, child items/chunks, tags, status & FieldConfidence
    else IsTest === true or DryRun === true
        PP-->>RSP: Withhold all DB writes; report in-memory preview
    end
```

### Strict Separation of Concerns

1. **Stages never touch the database directly** for the working record. They read and mutate an in-memory `WorkingRecord` (`Propose`, `SetExtension`, `AddChild`) and return a `StageOutcome`.
2. **`WorkingRecordHydrator` and `WorkingRecordCommitter` own persistence.** Only the hydrator and committer translate between `WorkingRecord` fields and `MJContentSourceEntity`, `MJContentItemEntity`, and `MJContentItemChunkEntity`.
3. **Cold-start resilience.** Every stage runs against a freshly hydrated `WorkingRecord` with no assumption that an earlier stage ran in the same process. When `Stages` chains multiple stages in a test run (e.g. `["Discover", "Extract"]`), `PipelineProcessor` passes produced records in memory from stage to stage without writing to the database.

---

## 4. The `WorkingRecord` & Confidence Scoring

### Well-Known Fields and Competition on Merit

Multiple stages can discover values for the same field — for example, a directory or RSS listing provides an item title during `Discover`, while an HTML `<title>` or PDF header provides one during `Extract`.

Instead of letting whichever stage runs last blindly overwrite earlier values, `WorkingRecord.Propose(field, value, confidence, source)` resolves shared fields **by integer confidence score**:

```typescript
const confidence = ResolveConfidence(context.Configuration);

// In DiscoverStage (title from source listing, default score 4):
record.Propose('Title', discoveredTitle, confidence.DiscoveredTitle, 'Discover');

// In ExtractStage (title found inside the document itself, default score 6):
record.Propose('Title', extractedTitle, confidence.ExtractorTitle, 'Extract');
```

`WorkingRecord.Propose(field, value, confidence, setBy)` resolves proposals using three rules:
1. **Cross-stage (or different `SetBy` sub-sources in the same run, such as `'Extract.Html'` vs. `'Extract.PlainTextFallback'`)**: A proposal wins **only if its confidence score is strictly greater (`>`)** than the current score in `FieldConfidence` (a JSON column persisted on `MJ: Content Items`).
2. **Re-execution refresh on a hydrated field**: When a field has not yet been modified in the current run and the proposing stage's `SetBy` prefix (`setBy.split('.')[0]`) matches the hydrated `SetBy` prefix from a prior run, the proposal is accepted at **any** confidence (including lower) so a stage can refresh its own previous output when re-run.
3. **Same `SetBy` within the same run**: Once a field has been modified in the current run, a subsequent proposal with the exact same `SetBy` string wins at **equal-or-higher (`>=`)** confidence.

Because `ExtractorTitle` (`6`) outranks `DiscoveredTitle` (`4`) by default, a title extracted from the document body upgrades a raw filename discovered from a directory listing — while a source that has authoritative listing titles (like an Entity or curated RSS feed) can override `"Confidence": { "DiscoveredTitle": 8 }` on the `ContentSource` so the listing title wins.

### Default `ConfidenceScale`

Defined in [`packages/ContentPipeline/base/src/ConfidenceScale.ts`](../packages/ContentPipeline/base/src/ConfidenceScale.ts):

| Scale Key | Default Score | Meaning |
|---|---|---|
| `FileTypeByteCorrection` | `9` | Byte signature that unambiguously contradicts a declared file type |
| `FileTypeDeclared` | `7` | File type explicitly declared for the item |
| `ContentTypeStructural` | `7` | Content type recognized from the document's own structure |
| `ExtractorText` | `6` | Text extracted by a format-aware extractor |
| `ExtractorTitle` | `6` | Title found inside the document by an extractor |
| `SegmentText` | `6` | Verbatim chunk slice produced by `SegmentStage` |
| `Modality` | `6` | Modality detected from a recognized non-text format |
| `FileTypeSignature` | `5` | Magic byte signature match when no file type was declared |
| `DiscoveredTitle` | `4` | Title reported by a source listing during `Discover` |
| `DiscoveredDate` | `4` | Date reported by a source listing during `Discover` |
| `DiscoveredFileType` | `3` | File type reported by a source listing before bytes are seen |
| `DiscoveredContentType` | `3` | Content type declared by a source listing |
| `FileTypeExtension` | `2` | File type inferred from a filename extension |
| `FallbackText` | `2` | Text from a last-resort plain-text read (loses to any format-aware extractor) |
| `FileTypeSourceDefault` | `1` | The `ContentSource`'s default file type |

Any scale key can be overridden under `Configuration.Confidence` (at the Source Type, Content Type, Source, or Run level) via `ResolveConfidence(...configurations)`. When an item's extracted content checksum changes on re-extraction, `WorkingRecordCommitter` resets `FieldConfidence` entries so stale metadata from old content does not block fresh extraction proposals.

---

## 5. Five-Level Configuration Precedence

Each stage resolves its driver keys (`ExtractorKey`, `SegmenterKey`, `ClassifierKey`, `AccessDriverKey`), confidence overrides (`Confidence`), and operational tuning (`Tuning`) through a 5-level cascade backed by [`ContentSourceConfigurationResolver`](../packages/ContentPipeline/engine/src/ContentSourceConfigurationResolver.ts):

```
1. Item Override          (ContentItem.ExtractorKeyOverride for ExtractStage)
       ↓
2. Run Configuration      (StageContext.Configuration, from RecordProcess.Configuration.Options)
       ↓
3. Content Source         (ContentSource.Configuration JSON + per-extension Configuration.Extractors)
       ↓
4. Source Type / Type     (ContentSourceType.Configuration / ContentType.Configuration JSON)
       ↓
5. File Type / Default    (ContentFileType.ExtractorKey, capability auto-detection, or built-in default)
```

*(Note: For archive unpacking limits — `MaxArchiveMembers`, `MaxArchiveBytes`, and `MaxArchiveDepth` — explicit `MJ: Content Source Params` rows passed via `Parameters` take precedence over the `Tuning` cascade.)*

**Settings read from a source's layers** (web settings, `AccessDriverKey`, `AccessCredentials`, `MultiModalEnabled`, `ObjectKeyTemplate`, `Tuning`...) all use one precedence order, implemented once in `ConfigurationLayers.ts` (`@memberjunction/content-pipeline-base`: `ConfiguredValue`, `ConfiguredPath`, `MergedWebsiteConfiguration`, `TuningFor`), so Extract, Discover drivers and access agree on them. Each key comes from the first layer that sets it: the run's `Configuration`, then the source's `Configuration`, then its `SourceSpecificConfiguration`, then the source type's `Configuration`. (`Tuning` now follows this order too; before, a source's `SourceSpecificConfiguration.Tuning` outranked its own `Configuration.Tuning`.) `ResolveWebFetchSettings` reads the web settings from them. An object (`PageRendererOptions`, `Website.RateLimit`) is taken whole from that layer, not merged; a value of the wrong shape is ignored rather than passed through to a lower layer. `DiscoverStage` hands a driver the run's and the source type's configuration (`DiscoverRequest.RunConfiguration`, `TypeConfiguration`) for this.

---

## 6. Stage-by-Stage Reference

### Stage 1: `Discover` and `Sync`

- **Class**: [`DiscoverStage`](../packages/ContentPipeline/engine/src/stages/DiscoverStage.ts) (`@RegisterClass(BasePipelineStage, 'Discover')`)
- **Entity**: `MJ: Content Sources`
- **Drivers**: Resolves `ContentSourceType.DriverClass` via `ClassFactory.CreateInstance<AutotagBase>(AutotagBase, driverClass)` and calls `driver.Discover(request)`.

#### Incremental `Discover` vs Exhaustive `Sync`

`DiscoverStage` supports two modes controlled by `Options.Mode`:

| Mode | Record Process | Watermark Passed (`request.Since`) | Orphan Reconciliation | Timestamps Updated on Source |
|---|---|---|---|---|
| `'Discover'` (default) | `Content Pipeline — Discover` | `LastDiscoveredAt - ClockSkewOverlapMs` (or `null` on first run) | None — only upserts discovered items | Stamps `LastDiscoveredAt`, clears `ForceDiscovery = 0` |
| `'Sync'` | `Content Pipeline — Sync` | `null` (forces an exhaustive walk of the source) | Marks existing top-level items missing from the walk as `DeleteStatus = 'Pending'` (when `driver.SupportsExhaustiveWalk === true`) | Stamps both `LastDiscoveredAt` and `LastSyncedAt` (leaves `ForceDiscovery` untouched) |

#### Safeguards in `Discover` and `Sync`

- **Clock-Skew Overlap (`ClockSkewOverlapMs`)**: Defaults to `60,000` ms (60 seconds). Subtracted from `LastDiscoveredAt` when computing `request.Since` so items committed just before the watermark on a clock-drifted remote server are never missed. Also subtracted from `walkStartedAt` during `Sync` so items created concurrently during the walk are never falsely marked as orphans.
- **Mass-Deletion Circuit Breaker (`MaxSyncRemovalShare`)**: Defaults to `0.5` (50%). If a `Sync` walk would mark more than 50% of a source's active top-level items as `DeleteStatus = 'Pending'` (for example, when an upstream API returns a partial outage response), `PipelineProcessor.reconcileSyncOrphans` returns `Outcome.Fatal(...)`, failing the run-detail record for that source without queuing mass deletions (because `DiscoverStage.StatusField` is `null`, no status column is written on `MJ: Content Sources`).
- **Inline Text Checksum Optimization**: When a driver supplies inline `Text` during `Discover`, `DiscoverStage` computes its SHA-256 `Checksum` immediately. If the item already exists with the identical SHA-256 checksum and `ExtractionStatus = 'Complete'`, `WorkingRecordCommitter` skips resetting `ExtractionStatus` to `'Pending'` — avoiding redundant downstream work on every `Sync` or `Discover` pass. If item metadata (`Name`, `Description`, or driver `Columns`) changed while the text checksum stayed the same and `EmbeddingStatus = 'Complete'`, it promotes `EmbeddingStatus` to `'MetadataOnly'`.
- **Driver Channels (`Columns` and `Request`)**:
  - `DiscoveredItem.Columns`: Whitelisted entity columns on `MJ: Content Items` (`EntityRecordDocumentID` and custom schema columns; framework-owned status, checksum, and audit columns are blocked by `FRAMEWORK_OWNED_COLUMNS`).
  - `DiscoveredItem.Request`: Explicit reprocessing hint (`'MetadataChanged' | 'Reextract' | 'Reprocess'`) telling the committer how far back in the pipeline to reset an existing item.

#### The Website Crawl (`AutotagWebsite`)

`AutotagWebsite.Discover` walks a site breadth-first within its root URL and `URLPattern` ([`WebsiteCrawl`](../packages/ContentAutotagging/src/Websites/generic/WebsiteCrawl.ts)), optionally seeded from its sitemaps, and returns a resume token when its walk budget runs out.

- **Only live pages are reported.** A link is fetched before it becomes an item. A lasting client error (a 4xx other than 408, 425 and 429) marks it dead and it is never reported; a bot challenge (`cf-mitigated`), a server error or no answer is tried once more at the end of the queue and then reported, for Extract and its retry schedule to decide. A file that is not HTML is reported without its links being read. The start page is depth 0, pages up to `MaxDepth` have their links read, and the pages one level deeper are fetched (to know they are alive) but not read. `Website.CheckLeafPages: false` reports those deeper pages unfetched instead, as found: one request fewer per page, but a dead link becomes an item that fails in Extract.
- **`MaxPages`** is the most pages whose links one walk reads. Once reached, the pages already found are still checked and reported, unread; dead pages, files and retries do not count.
- **Incremental.** A page whose `Last-Modified` (or sitemap `lastmod`) is at or before the walk's `Since` is not reported; its links are still followed.
- **Politeness**, with `@memberjunction/network-utils`' shared `RateLimiter` (one bucket per host) and `WithRetry`. A host that answers 429, or 503 with `Retry-After`, is slowed (its rate halves, and refills stop for as long as `Retry-After` asks), and the fetch is retried after the longer of that and an exponential backoff. A page still limited goes to the back of the queue rather than losing its links. `Website.RateLimit` (`MaxRetries` 3, `BackoffMs` 2000, `MaxBackoffMs` 60000, `RequestsPerSecond` 10, `MinRequestsPerSecond` 0.5) tunes it; `Website.Concurrency` (default 1) fetches that many pages at a time.
- **Scope** ([`CrawlScope`](../packages/ContentAutotagging/src/Websites/generic/CrawlScope.ts)), every option off by default: `MergeWwwAndScheme`, `StripTrackingParams` / `StripQueryParams`, `DedupCanonical`, `DedupRedirects`, `LoopLimit` (distinct query strings per path), `SkipCalendarPaths`, `IncludePatterns` / `ExcludePatterns` (substrings, or `re:` regular expressions; the start page is always visited for its links). `Website.UserAgent` and `Website.MaxResponseBytes` apply to its plain requests; a sitemap is held to the protocol's 50 MB instead.
- **Rendering**: pages go through the source's `PageRenderer` as its render policy decides (see Stage 2, *Page rendering*).
- **Resume tokens** are version 2; a token from an earlier crawler restarts the walk from the start page.

**Extension points.** A product changes the crawl by subclassing, not forking: `AutotagWebsite.CreateCrawl(options, fetchers)` returns the crawl a walk runs and `CreateCrawlFetchers(request, web, tuning)` how it reads the web; a `WebsiteCrawl` subclass overrides `ParsePage` (how a page's links are read, e.g. links a script builds), `CreateScope` or `CreateRateLimiter`.

#### Registering a Custom Source Driver

To add a new content source type:
1. Create a database record in `MJ: Content Source Types` with a unique `DriverClass` value (e.g., `'AutotagSlack'`).
2. Create a TypeScript class extending `AutotagBase` with `@RegisterClass(AutotagBase, 'AutotagSlack')` and implement `Discover` (and optionally `Fetch`):

```typescript
import { RegisterClass } from '@memberjunction/global';
import { AutotagBase } from '@memberjunction/content-autotagging';
import {
    ConfidenceScale,
    DiscoverRequest,
    DiscoveredItem,
    LocatorFetchRequest,
    LocatorFetchResponse,
} from '@memberjunction/content-pipeline-base';

@RegisterClass(AutotagBase, 'AutotagSlack')
export class AutotagSlack extends AutotagBase {
    public override readonly SupportsExhaustiveWalk = true;

    public override async *Discover(request: DiscoverRequest): AsyncIterable<DiscoveredItem> {
        const confidence = request.Confidence ?? ConfidenceScale;
        // Yield discovered items (filtering by request.Since when provided)
        yield {
            URL: 'slack://channel/C123/msg/456',
            Fields: [{ Field: 'Title', Value: 'Thread summary', Confidence: confidence.DiscoveredTitle }],
        };
    }

    public override async Fetch(request: LocatorFetchRequest): Promise<LocatorFetchResponse> {
        // Return raw bytes for ExtractStage (or omit Fetch if URL is directly HTTP-fetchable)
        return {
            Content: new TextEncoder().encode('Message body'),
            ContentType: 'text/plain',
            ResolvedURL: `${request.URL}.txt`,
        };
    }
}
```

---

### Stage 2: `Extract`

- **Class**: [`ExtractStage`](../packages/ContentPipeline/engine/src/stages/ExtractStage.ts) (`@RegisterClass(BasePipelineStage, 'Extract')`)
- **Entity**: `MJ: Content Items`
- **Status Column**: `ExtractionStatus` (`Pending` → `Complete` | `Failed` | `Skipped`)

#### Step 1: Session Access & Fetching (`AccessResolver` & `ContentFetcher`)

Before fetching bytes, `AccessResolver` resolves any `AccessCredentials` configured on the `ContentSource` (via `BaseAccessDriver`, defaulting to `CredentialAccessDriver` backed by `MJ: Credentials`).
- Session artifacts (Bearer tokens, Basic auth headers, API key headers/query params, cookies) are cached in memory per `(ContentSourceID, AccessDriverKey, CredentialID)` for the duration of the run and **never written to `MJ: Content Items`**.
- **Origin-Scoped Header Security**: `ContentFetcher` attaches session headers only when the target URL's origin matches the `ContentSource.URL` origin, and strips session headers if an HTTP redirect crosses to a different origin. All outbound HTTP requests pass through `@memberjunction/network-utils` (`SafeFetch` / `HttpGet`) to block SSRF against private/loopback networks.

#### Signing In: the `FormLogin` and `BrowserLogin` Access Drivers

For a members-only site, `Configuration.AccessDriverKey` selects a login driver; the user name and password come from `MJ: Credentials` (mapped by `Configuration.AccessCredentials`, as for `Credential`), everything else from the source's settings (`SourceSpecificConfiguration`). Both return the session as one `Cookie` header per session origin (`AccessArtifact.OriginHeaders`, read with `AccessHeadersFor`; each origin gets exactly the cookies RFC 6265 sends it, so a host-only or `Secure` cookie never reaches another origin) for `SessionOrigins` (default: the source URL's origin), expiring with its first cookie or `SessionTtlMinutes`, whichever is sooner, so the run signs in again before the site starts answering with its login page.

- **`FormLogin`** ([`FormLoginAccessDriver`](../packages/ContentPipeline/engine/src/FormLoginAccessDriver.ts)) posts the login form: `LoginURL`, `LoginActionURL`, `LoginSeedGet` (GET the page first for its cookies), `LoginHiddenFields` (carry a CSRF token), `LoginUsernameField` / `LoginPasswordField`, `LoginBodyFormat` (`form` or `json`), `LoginExtraFields`, `LoginSuccessMarker` / `LoginFailureMarker`, `LoginUserAgent`, `LoginTimeoutMs`. Every hop goes through the SSRF guard and its cookies are kept; a 307/308 that would carry the posted credentials to another origin is refused. A seed GET that answers an error fails the login before anything is posted, a relative `LoginActionURL` resolves against where the login page's redirects ended, and running out of `LoginTimeoutMs` is reported as a timeout. Set a success marker: a site that answers a refused login with its login page still hands out anonymous cookies.
- **`BrowserLogin`** ([`BrowserLoginAccessDriver`](../packages/ContentPipeline/engine/src/BrowserLoginAccessDriver.ts)) drives the login page in the Headless renderer's browser, for script-built forms and single sign-on: `LoginPreClickSelector`, `LoginUsernameSelector`, `LoginContinueSelector` (two-step forms), `LoginPasswordSelector`, `LoginSubmitSelector`, `LoginConfirmSelector`, `LoginSuccessSelector`, `LoginCookieMarker`, `LoginStorageState`. Every request and every redirect hop is checked by the SSRF guard (a redirected navigation is replaced by a checked one); no request that still carries its body (the form's, or a script's) is followed by a 307/308 to another origin, a hop to another origin drops the browser's cookie and authorization headers, and WebSockets are refused. `LoginCookieMarker` must be a cookie that goes to the session's origins. Besides the per-origin `Cookie` headers it returns the browser's state for the session's origins (their cookies and `localStorage`; an identity provider's own cookies stay behind) in `AccessArtifact.Extensions.StorageState`, its cookies stored host-only per session host; a login whose session lives only in `localStorage` works too. The `Headless` renderer restores that state into each page it renders, only for the access hosts (so a `.domain` cookie cannot reach another subdomain), and a subresource redirect to another origin carries no cookie or authorization header.

Both are registered `BaseAccessDriver` classes; another login method is another registered driver.

#### Page Rendering: `PageRenderer`, `PageRenderMode` and `PageRendererOptions`

A source naming `PageRenderer: 'Headless'` loads its pages in a headless Chromium (Playwright, an optional peer dependency), for sites built by script. When a page is rendered is the source's **render policy**, a [`BasePageRenderPolicy`](../packages/ContentPipeline/base/src/render/PageRenderPolicy.ts) selected by `PageRenderMode`; Extract and the website crawl ask the same policy:

| `PageRenderMode` | What happens |
|---|---|
| `Always` (default) | A HEAD asks what the address is; a document file (`IsDocumentContentType` in `@memberjunction/network-utils`: PDF, Word, Excel, PowerPoint, OpenDocument, an image...) is fetched plainly, anything else is rendered |
| `WhenEmpty` | The page is fetched plainly; it is rendered only when that finds an empty, script-only page (under `Tuning.EmptyPageTextChars` characters of text, default 200) or when the site refused the plain fetch (a 401, 403 or 5xx; not a 404, 410 or 429) |

Any other value is treated as `Always`. `PageRendererOptions` (`WaitUntil`, `WaitSelector`, `WaitSelectorTimeoutMs`, `ScrollToBottom`, `UserAgent`) tune how the renderer loads a page; Chromium's launch arguments (e.g. `--no-sandbox` in a container) come from `MJ_HEADLESS_CHROMIUM_ARGS`. A rendered page reaches the extractor as UTF-8.

Plain fetches send `Website.UserAgent` (default `Mozilla/5.0 (compatible; MemberJunction/1.0)`, since many sites refuse a runtime's own) and read at most `Website.MaxResponseBytes`: a successful answer past it fails as a lasting error, while an error answer past it keeps its status (a large 503 page is still retried).

#### Step 2: File-Type Detection & `ExtractorCascade`

If the driver did not already supply inline text, `ExtractStage` inspects magic byte signatures (`DetectByteSignature`) and filename extension mappings (`ResolveFileType`) loaded from the 39 rows in `MJ: Content File Types` (`DetectionCatalog`), then selects an extractor via `ExtractorCascade` (HTTP `content-type` headers captured by `ContentFetcher` are not file-type detection input; they are used as the `mimeType` when saving a durable copy, as the charset an HTML page is decoded with (see *Html* below), and, for a source with a page renderer, to tell a document file from a page):

| Extractor Key | Class | Supported Formats |
|---|---|---|
| `PlainText` | `PlainTextExtractor` | UTF-8 / text formats (`.txt`, `.md`, `.csv`, `.json`, `.yaml`, source code) validated by `IsPlausibleText` |
| `Html` | `HtmlExtractor` | HTML / XHTML pages (strips script/style chrome, extracts title & structural text) |
| `Pdf` / `Word` / `Spreadsheet` | `DocumentExtractor` | PDF, `.docx`, and `.xlsx` via [`@memberjunction/document-parsing`](../packages/DocumentParsing/src/index.ts) |
| `Archive` | `ArchiveExtractor` | `.zip` and `.gz` archives — recursively extracts members as child `WorkingRecord` items under a shared whole-tree `ArchiveBudget` (`MaxArchiveMembers`, `MaxArchiveBytes`, `MaxArchiveDepth`; `MaxArchiveMembers` and `MaxArchiveBytes` have no default and must be configured on the source `Parameters` or run/source `Tuning`, failing closed if unset or exceeded) |

- **`Html`** decodes a page by its byte-order mark, else the charset it was served with (`ExtractRequest.ContentType`), else its own `<meta>` declaration (a `<meta charset>` or an `http-equiv="Content-Type"` meta, not one in a comment; a declared UTF-16 means UTF-8, as the HTML standard says), else UTF-8, so a `windows-1252` page keeps its accented letters. `ExtractorOptions.Html.TitleSelector` takes the title from an element when a site's `<title>` is the same on every page; a selector that is not valid CSS is reported.
- **`Manifest`** reads a CSV or TSV listing documents (`ExtractorOptions.Manifest`: `LinkColumn`, `TextColumn`, `TitleColumn`, `DateColumn`, `DecoratorColumn`, `KeyColumn`, `Columns`, `Delimiter`), one child item per row with a `ParentID`. Selected through `Configuration.Extractors` (e.g. `{ "csv": "Manifest" }`). `DetectByHeader` (with `DetectionColumns`) reads a CSV whose header names no manifest column as one ordinary document, so a source can receive both; `FallbackLinkColumns` give a row without text more columns to fetch from; `KeyColumns` identify a row without a link by the first column (or composite of columns joined by `KeySeparator`) that has a value; `KeyAsURL` makes that key the child's URL instead of `<manifest URL>#<key>`.
- **`Pdf` and `Word` keep the document's structure** for Segment to use ([`DocumentExtractor`](../packages/ContentPipeline/engine/src/extractors/DocumentExtractor.ts)):
  - A PDF is read page by page (`ParsePdfPages` in `@memberjunction/document-parsing`) and stored with a form feed (`\f`) on its own line between pages. Its bookmark outline is checked by `AssessPdfOutline`, after PageIndex's rules: at least 2 entries pointing inside the document, pages that never go backwards, no more than half the titles page labels ("Page 3"), and not an enumeration ("Slide 1", "Slide 2"). A trusted outline becomes Markdown headings (`#` per bookmark level, up to 6) on the page each bookmark points at, replacing the heading line the page already prints when there is one and inserting it when there is not. A page line that already starts with `#` is escaped as `\#`, so only bookmarks become headings. `BuildStructuredPdfText` does this and reports the verdict.
  - A Word document is converted through HTML (`ParseWordToStructuredText`): heading styles become Markdown headings, list items `- ` lines, table rows tab-separated cells.
  - Set `ExtractorOptions.Pdf.PreserveStructure: false` or `ExtractorOptions.Word.PreserveStructure: false` for the earlier flat text (one run of text, no page breaks, no headings).
- **A single document's `Fields`.** An extractor that reads one document can return its `Date`, `Decorator` or other well-known fields as the block's `Fields`; Extract proposes each on the item at its own confidence (`Extract.Block`), so a re-extraction replaces them and another stage's value competes on confidence. A container's `Fields` go to its children instead.

Non-text binary media (images, audio, video) that are not archives can be persisted as durable copies in `FileStorageEngine` (`ExtractStage.persistDurableCopy` using `ResolveObjectKey` from `@memberjunction/content-pipeline-base`) and routed down the multimodal path.

- **Zero-text / scanned PDFs (`MultiModalEnabled: true`)**: When `PdfExtractor` finds no extractable text in a valid, unencrypted PDF (up to 50 MiB compressed, with a 64 MiB best-effort pre-parse safety guard against compressed `/ObjStm` and `/XRef` stream bombs — not an OS-enforced memory limit on untrusted PDFs), `ExtractStage` routes the item to `Modality = 'multimodal'` and persists a durable copy when an `ObjectKeyTemplate` is configured (or when the item already has an immutable `upload://` / archive-member `FileID`). When `MultiModalEnabled` is `false` (or no `ObjectKeyTemplate` / `FileID` is available), zero-text PDFs remain `Skipped` without clearing any prior prose.
- **Re-extraction & superseded copy cleanup**: Remote multimodal PDFs refetch from their source URL on re-extraction (skipping re-upload when the SHA-256 `Checksum` is unchanged). Replacement copies use a nonce-suffixed object key so live and superseded `MJ: Files` rows never alias the same `ProviderKey`. Once `WorkingRecordCommitter` commits a replaced or cleared `FileID` (e.g. a scanned PDF replaced by v2 or OCR'd to searchable text), it deletes the superseded pipeline-created `MJ: Files` row and its backing object after verifying no other `MJ: Files` row on the same provider references that canonical key. User-uploaded root files (`upload://<FileID>`) are never deleted or refetched.

#### Step 3: SHA-256 Content Checksum Reconciliation

`WorkingRecordCommitter` computes the SHA-256 hex digest of the extracted text:
- **Unchanged Checksum**: If the item's previous `Checksum` matches the new SHA-256 digest, downstream `TaggingStatus`, `SegmentationStatus`, and `EmbeddingStatus` are **not** reset. If item-level metadata (`Name`, `Description`, or custom columns) changed while `EmbeddingStatus === 'Complete'`, `EmbeddingStatus` transitions to `'MetadataOnly'` so vector metadata is updated in place without re-chunking or re-embedding.
- **Legacy Non-SHA-256 Checksum Upgrade**: Items previously ingested by the legacy autotagger have their `Checksum` upgraded in place to SHA-256 when the extracted text matches, without triggering unnecessary re-tagging or re-embedding.
- **Changed Checksum**: Updates `Text` and `Checksum`, resets `FieldConfidence` entries, and sets `TaggingStatus = 'Pending'`, `SegmentationStatus = 'Pending'`, and `EmbeddingStatus = 'Pending'`.

---

### Stage 3: `Tag` (Managed Prompt Classification & Taxonomy Bridge)

- **Class**: [`TagStage`](../packages/ContentPipeline/engine/src/stages/TagStage.ts) (`@RegisterClass(BasePipelineStage, 'Tag')`)
- **Entity**: `MJ: Content Items`
- **Status Column**: `TaggingStatus` (`Pending` → `Complete` | `Failed` | `Skipped`)

`TagStage` resolves a `BaseContentClassifier` via `ClassifierKey` (defaulting to `ManagedPromptClassifier`, registered under `'ManagedPrompt'`):
1. Runs the managed **"Content Autotagging"** AI prompt via `ContentAutotagPrompt` (honoring `ContentType.AIModelID` when set, custom attribute prompts from `MJ: Content Type Attributes` via `KnowledgeHubMetadataEngine`, and taxonomy context from `TagEngine`).
2. Diff-updates `MJ: Content Item Tags` (preserving existing tag rows and updating weights) and bridges newly added tags into the governed `MJ: Tags` taxonomy and `MJ: Tagged Items` via `ContentItemTagBridge` and `TagEngine`.
3. Upserts any custom attributes extracted by the prompt into `MJ: Content Item Attributes`.
4. If the item's `EmbeddingStatus` is already `'Complete'` and tagging changed its tags, `TagStage` flags the item and its `Complete` chunks as `EmbeddingStatus = 'MetadataOnly'` so the vector store's metadata payload picks up the new tags on the next `Embed` run without re-running the embedding model.

#### Managed `"Content Autotagging"` Prompt Structure

The prompt is stored as the `"Content Autotagging"` AI Prompt record (`metadata/prompts/templates/knowledge-hub/content-autotagging.template.md`) and receives:

| Template Variable | Source | Description |
|---|---|---|
| `contentType` | `ContentType.Name` | Expected content type (e.g., `"Article"`, `"Documentation"`), omitted when `RequiresContentType === false` |
| `contentSourceType` | `ContentSourceType.Name` | Source type name (e.g., `"Entity"`, `"RSS Feed"`, `"Website"`) |
| `minTags` / `maxTags` | `ContentType.MinTags` / `MaxTags` | Minimum and maximum number of tags to extract |
| `additionalAttributePrompts` | `MJ: Content Type Attributes` | Extra JSON key-value extraction instructions configured for the content type |
| `existingTaxonomy` | `TagEngine.GetTaxonomyMarkdown()` | Live taxonomy tree so the LLM prefers existing tags and valid parent names |
| `classificationContext` | `ClassificationContextResolver` | Optional organization, content-type, and content-source classification instructions |
| `contentText` | `WorkingRecord.Get('Text')` | The extracted text to classify |

The template places static instructions first, the taxonomy section second, and dynamic per-item text last to maximize **LLM prefix caching** across batches.

#### Tag Weight Tiers & Response Format

The prompt instructs the model to assign relevance weights (`0.0`–`1.0`) and optional hierarchical `parentTag` links:

| Weight Range | Tier | Meaning |
|---|---|---|
| `1.0` | Central topic | The content is primarily about this concept |
| `0.7` – `0.9` | Major theme | Strongly discussed throughout the content |
| `0.4` – `0.6` | Moderate relevance | Mentioned meaningfully but not a primary focus |
| `0.1` – `0.3` | Tangential | Briefly touched on or loosely related |

```json
{
    "title": "extracted or generated title",
    "description": "short summary",
    "keywords": [
        { "tag": "keyword", "weight": 0.95, "parentTag": null, "reasoning": "central topic" },
        { "tag": "child concept", "weight": 0.7, "parentTag": "existing parent tag name" }
    ],
    "isValidContent": true
}
```

#### Taxonomy Bridging (`ContentItemTagBridge` vs `AutotagEntity`)

In `TagStage`, `ContentItemTagBridge.Bridge` resolves each newly saved `MJ: Content Item Tags` row into `MJ: Tags` by calling `TagEngine.Instance.ResolveTag` in `'auto-grow'` mode across the global taxonomy (`rootID = null`, cosine similarity threshold `0.8`), nesting newly created tags under the LLM-suggested `parentTag` when present, and then links the formal tag to the underlying entity record (when `EntityRecordDocumentID` is set) or the `MJ: Content Items` row via `TagEngine.Instance.CreateTaggedItem` (which also updates the stored weight on `MJ: Tagged Items` when re-tagging an existing pair).

For direct entity autotagging via `AutotagEntity`, `TagEngine.ResolveTag` honors the source's configured `TagTaxonomyMode` (`'constrained'`, `'auto-grow'`, or `'free-flow'`), `TagRootID`, and `TagMatchThreshold` (default `0.9`):

| Mode | Behavior | Use Case |
|---|---|---|
| `'constrained'` | Only matches existing tags in `MJ: Tags`. Returns `null` if no match meets `TagMatchThreshold`. | Strict corporate taxonomies where tag creation requires manual approval |
| `'auto-grow'` | Matches existing tags first (exact case-insensitive name match, then semantic cosine similarity ≥ threshold). If no match, creates a new tag under the LLM-suggested `parentTag` or `TagRootID`. | Recommended default — expands organically under a governed root |
| `'free-flow'` | Matches existing tags first; if no match, creates a new root-level tag when no parent was suggested. | Exploratory tagging where any concept can become a top-level tag |

See the **[Taxonomy & Tagging Guide](TAXONOMY_TAGGING_GUIDE.md)** for full details on taxonomy governance, scoping, and the suggestion queue.

#### Multimodal & Decision-Model Classification (`DecisionTaxonomy` / Gemini Decision 1)

`ManagedPromptClassifier` is text-only (`SupportsMedia = false`), so textless binary items (video, audio, images, or scanned PDFs routed through `ExtractStage` with `MultiModalEnabled`) are skipped by default at `TagStage`.

[`DecisionTaxonomyClassifier`](../packages/ContentPipeline/engine/src/DecisionTaxonomyClassifier.ts) (`ClassifierKey: 'DecisionTaxonomy'`, `SupportsMedia = true`) closes that gap using MemberJunction's typed Decision Model layer (`AIDecisionRunner` + `GeminiDecision` / `gemini-decision-1` or any configured `BaseDecision` provider):

- **Direct video, audio, image, PDF, and text classification**: `TagStage` loads resolved media blocks via `ContentMediaLoader.LoadForWorkingRecord` whenever the selected classifier declares `SupportsMedia = true` and passes them in `ClassifyRequest.Media`. `DecisionTaxonomyClassifier` converts inline `data:` URIs and validated `https://` / `gs://` URLs into `DecisionMedia` (`image`, `audio`, `video`, `document`). When `ModelName` is omitted on a multimodal request, it automatically selects an active `Decision` model/vendor whose registered `BaseDecision` driver declares `SupportedMediaTypes` covering the request's media (such as `Gemini Decision 1` on `Google`).
- **Single forward pass, input tokens only**: In one call over the text/media payload, `DecisionTaxonomyClassifier` bundles:
  1. **Content validity** (`__valid_content` `Likelihood` check against the `ContentType`),
  2. **Governed taxonomy scoring** (up to `MaxTaxonomyTags` active `MJ: Tags` rows as `Likelihood` questions, honoring `TaxonomyRootTagID`, `MinTagProbability`, `FallbackMinTagProbability`, `ContentType.MinTags`, and `ContentType.MaxTags`, mapping calibrated probabilities onto `ClassifiedTag.Score` / `Weight`),
  3. **Closed-set `MJ: Content Item Attributes`** (`AttributeQuestions` using `Choice`, `Score`, or `Likelihood`, persisted automatically by `TagStage`; `Likelihood` attributes use `Threshold` for `'true'`/`'false'` and winning confidence against `MinProbability`), and
  4. **Ingestion triage & governance flags** (`TriageQuestions` for PII, sensitivity, quality rubrics, or downstream routing hints, stored under `Tag.DecisionTaxonomy.triage` and optionally persisted to `MJ: Content Item Attributes` via `AttributeName` or `PersistTriageAttributes: true`).
- **Graceful media error handling**: If `ContentMediaLoader` rejects an item with `OVERSIZED_MEDIA`, `UNSUPPORTED_MIME`, or `REMOTE_FETCH_BLOCKED`, `TagStage` falls back to text-only classification when `Text` is present, or returns `Outcome.Skipped` when the item has no text. `STORAGE_UNAVAILABLE` always retries (`TransientStageError`), and `FILE_NOT_FOUND` on textless items fails fast (`FatalStageError`). Run-level `AllowedRemoteMediaHosts` and media-size caps are forwarded to `ContentMediaLoader` (remote URL blocks without pre-populated `ByteLength` require `AllowedRemoteMediaHosts`).
- **Exact governed taxonomy linkage & cleanup**: Because `DecisionTaxonomyClassifier` scores existing `MJ: Tags` rows directly and returns each tag's `TagID`, `TagStage` keys governed rows by `TagID` (preventing collisions when two tags share a `DisplayName`), writes `MJ: Content Item Tags.TagID`, upserts `MJ: Tagged Items` directly without triggering `ResolveTag('auto-grow')`, and unlinks orphaned `MJ: Tagged Items` rows when tags are removed or replaced.
- **Zero-risk Shadow Mode rollout**: Set `"ShadowDecisionClassifier": true` on a Run, `ContentSource`, `ContentType`, or `ContentSourceType` configuration while keeping `ClassifierKey: 'ManagedPrompt'` (an explicit `false` at a higher layer overrides `true` below). `TagStage` starts `DecisionTaxonomyClassifier.StartShadow` concurrently with the primary classifier via `StartShadowDecision` (`RunName = 'Shadow: content-pipeline-tag'`), cancelling the shadow call if the primary fails or aborts, and logging validity and tag-set overlap (Jaccard score) on the shadow `MJ: AI Prompt Runs` row without altering production tags. `DecisionTaxonomy` config layers merge in `ContentSourceType → ContentType → SourceSpecificConfiguration → ContentSource → Run → Parameters` precedence order.

Example `ContentSource.Configuration` for multimodal video/audio tagging with Gemini Decision 1:

```json
{
  "MultiModalEnabled": true,
  "ClassifierKey": "DecisionTaxonomy",
  "DecisionTaxonomy": {
    "ModelName": "Gemini Decision 1",
    "VendorName": "Google",
    "MinTagProbability": 0.55,
    "CheckContentValidity": true,
    "PersistTriageAttributes": true,
    "AttributeQuestions": [
      {
        "Name": "Audience",
        "Question": {
          "Kind": "Choice",
          "Instructions": "Who is the primary intended audience?",
          "Options": [
            { "Value": "developers", "Description": "Engineers, architects, and technical builders" },
            { "Value": "business", "Description": "Executives, operations, and business stakeholders" }
          ]
        }
      }
    ],
    "TriageQuestions": [
      {
        "Key": "contains_pii",
        "Threshold": 0.5,
        "Question": {
          "Kind": "Likelihood",
          "Instructions": "Does this video, audio, or document disclose sensitive personal data (PII)?"
        }
      }
    ]
  }
}
```

---

### Stage 4: `Segment`

- **Class**: [`SegmentStage`](../packages/ContentPipeline/engine/src/stages/SegmentStage.ts) (`@RegisterClass(BasePipelineStage, 'Segment')`)
- **Entity**: `MJ: Content Items`
- **Status Column**: `SegmentationStatus` (`Pending` → `Complete` | `Failed` | `Skipped`)

`SegmentStage` splits `ContentItem.Text` into `MJ: Content Item Chunks` using [`@memberjunction/ai-segmentation`](CONTENT_SEGMENTATION_GUIDE.md):
1. Resolves `SegmenterKey` through the 5-level configuration cascade (`StructuralText`, `AdaptiveBoundary`, `SemanticText`, `Transcript`, `PagedContent`, `FixedWindow`, or `SuggestSegmenterKey` auto-selection). When nothing in the cascade names a segmenter, the text decides (`DetectTextStructure`): text with Markdown headings (or an HTML page with `<h1>`–`<h6>`) is split by structure with `StructuralText`; text with page breaks but no headings is split by page with `PagedContent`; anything else keeps `FixedWindow`. Captions and media cues still go to `Transcript`. For an HTML page split by structure, the HTML cleaner is told to keep its headings as Markdown (`HeadingsAsMarkdown`) and the segmenter to read Markdown headings, so the page's own headings become the sections.
2. Cleans the stored text first. The cleaner follows the item's detected file type, through `Cleaners` maps (`{ "html": "Html", "pdf": "…" }`): the run's entry or `CleanerKey`, then the Content Source's entry for the file type, then the Content Type's (then the Content Source Type's), then the source's `CleanerKey` (its default), then the content type's (then the source type's), then `Html` for markup and `PlainText` otherwise. A cleaner key that is not registered is skipped with a warning. See [Cleaning](CONTENT_SEGMENTATION_GUIDE.md#cleaning-the-stage-before-segmentation).
3. Calls `segmenter.Segment(...)` using the target embedding model's token budget. When the text has page breaks, chunks are page-aware: no chunk crosses a page, each records its `PageNumber`, and two pieces on different pages are never merged. Cleaning trims leading blank pages, so `FirstPageNumber` is passed to keep page numbers matching the source document.
   - Each chunk records the heading it sits under (`SegmentTitle`) and, under a nested heading, the first chunk of the enclosing section (`ParentChunkID`). Together they are the document's outline (see [Document outlines and section reading](#document-outlines-and-section-reading)).
4. **Multimodal zero-text PDF windowing (`MultimodalPdf`)**:
   - Textless `Modality = 'multimodal'` PDF items with a persisted `FileID` are windowed into byte-verified `MultimodalPdf` chunks (`PageNumber`, `SegmentTitle = "Pages N–M"`, `SegmenterKey = 'MultimodalPdf'`) capped by the routed embedding model's `FileCapabilities.MaxPdfPages` (6 for `gemini-embedding-2*`), inline byte cap (14 MiB raw per window so base64 stays within 20 MiB), and total page cap (default 120, hard-capped at 500).
   - Optional run/source settings: `MaxPdfPagesPerWindow`, `MaxPdfBytesPerWindow`, and `MaxPdfTotalPages` (always clamped to model and safety ceilings). If the routed embedding model does not support `application/pdf`, `SegmentStage` and `EmbedStage` skip without downloading the PDF.
   - Note on PDF bytes sent to models: PDFs fitting in a single window (`≤ 6` pages and `≤ 14 MiB`) pass their original bytes unchanged (including embedded metadata/attachments); multi-window PDFs are re-serialized per page window via `pdf-lib` (preserving page content and link/annotation actions while dropping document-level attachments and form dictionaries).
5. **Chunk Replacement & Retirement (`PipelineProcessor.supersededChunks`)**:
   - Before committing the new chunk rows (`MJ: Content Item Chunks` with `EmbeddingStatus = 'Pending'`), `PipelineProcessor.supersededChunks` queries all existing live chunks for the item (`ContentItemID` where `DeleteStatus IS NULL`).
   - After the new chunks commit without error, `PipelineProcessor.markOrphansForDeletion` passes every superseded chunk ID to `ContentPipelineDeleteMarker.MarkForDeletion`, setting `DeleteStatus = 'Pending'` on all prior chunks so the `Content Pipeline — Delete Chunks` process removes any stored vectors and hard-deletes unreferenced rows on its next run.

---

### Stage 4b: `SectionSummary` (optional)

- **Class**: [`SectionSummaryStage`](../packages/ContentPipeline/engine/src/stages/SectionSummaryStage.ts) (`@RegisterClass(BasePipelineStage, 'SectionSummary')`)
- **Entity**: `MJ: Content Item Chunks`
- **Status Column**: `SummaryStatus` (`NULL` = opted out; `'Pending'` → `'Complete'` | `'Failed'` | `'Skipped'`), plus `LastSummarizedAt` receipt

Writes a short summary of each document section onto the section's first chunk (`Description`), so a document outline shows what each section says, not only its heading. It is opt-in because every section costs one model call, delegated to a registered [`BaseSectionSummarizer`](../packages/ContentPipeline/base/src/outline/BaseSectionSummarizer.ts) resolved through the pipeline's configuration cascade (default `'ManagedPrompt'`, [`ManagedPromptSectionSummarizer`](../packages/ContentPipeline/engine/src/ManagedPromptSectionSummarizer.ts), which runs the `Content Section Summary` prompt and answers `NONE` when there is nothing to summarize).

- **Opt-in handoff**: `SegmentStage` leaves `SummaryStatus` `NULL` unless the source, content type, source type, or run sets `SectionSummaries.Enabled = true`, in which case headed chunks start with `SummaryStatus = 'Pending'`. The `Content Pipeline — Section Summary` record process polls `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL) AND (RetryAfter IS NULL OR RetryAfter <= GETUTCDATE())`.
- **Per chunk**: the stage reads the item's chunks once per run and builds its outline. It skips (settling `SummaryStatus = 'Skipped'`) a chunk that already has a summary, a document with no headings, a chunk that continues a section (only a section's first chunk is summarized, from the whole section's own text), a section shorter than `MinSectionCharacters`, and empty/`NONE` model replies. A dry run calls no model.
- **Settings** (layered `ContentSourceType → ContentType → ContentSource.Settings → ContentSource.Configuration → Run.Configuration`, under `SectionSummaries` or top-level in Record Process `Options`): `Enabled` (default `false`), `SummarizerKey` (default `'ManagedPrompt'`), `PromptName` (default `'Content Section Summary'`), `AIConfigurationID` (optional model tier), `MinSectionCharacters` (default 400), `MaxInputCharacters` (how much of the section the model reads, default 12000), `MaxWords` (default 60).
- **Freshness**: re-segmenting an item mints new chunks with `SummaryStatus = 'Pending'` (when opted in) and no `Description`, so a changed section is summarized again and a summary never describes old text.

---

### Stage 5: `Embed`

- **Class**: [`EmbedStage`](../packages/ContentPipeline/engine/src/stages/EmbedStage.ts) (`@RegisterClass(BasePipelineStage, 'Embed')`)
- **Entity**: `MJ: Content Item Chunks` (also supports item-level media embeddings)
- **Status Column**: `EmbeddingStatus` (`Pending` | `MetadataOnly` → `Complete` | `Failed` | `Skipped`)

`EmbedStage` uses `Finalize` to batch embedding model calls and vector database upserts across each page of chunks:

#### Five-Step Vector Index Resolution Cascade

`ContentVectorInfrastructure.Resolve` resolves the target `MJ: Vector Indexes` row and embedding `MJ: AI Models` row in strict priority order:

1. **Content Source**: `ContentSource.VectorIndexID` (using `ContentSource.EmbeddingModelID` if set, otherwise falling back to the vector index's own `VectorIndex.EmbeddingModelID`).
2. **Content Type**: `ContentType.VectorIndexID` (using `ContentType.EmbeddingModelID` if set, otherwise `VectorIndex.EmbeddingModelID`).
3. **System-Wide Default AI Configuration**: A `ContentPipeline.DefaultVectorIndexID` parameter on the active default `MJ: AI Configurations` row (`IsDefault = 1`, read through `AIEngine`'s cached configurations). In strict pipeline mode, if more than one active `MJ: AI Configurations` row is marked `IsDefault = 1`, resolution fails closed with a descriptive error naming the conflicting configurations.
4. **Sole Vector Index**: When the database has exactly one `MJ: Vector Indexes` row (`VectorIndexes.length === 1`), that index and its `EmbeddingModelID` are used automatically.
5. **Fail Closed**: Throws a clear configuration error naming steps 1–4.

#### Full Embed vs `MetadataOnly` Refresh

- **`EmbeddingStatus = 'Pending'`**: Calls `AIEmbeddingRunner` once per batch, writes vectors + rich metadata (`ContentVectorMetadata`: `Entity`, `RecordID`, `ContentItemID`, `ContentSourceID`, `ContentTypeID`, `Title`, `Description`, `URL`, `Tags`, plus any custom columns) via `vectorDB.CreateRecords(records, namespace)`, and records `VectorRecordID` on each `MJ: Content Item Chunks` (or `MJ: Content Items`) row.
- **`EmbeddingStatus = 'MetadataOnly'`**: Skips the embedding model call entirely and calls `vectorDB.UpdateRecords(updates, indexName, providerConfig)` to refresh the vector's metadata payload in place (supported across Pinecone, Qdrant, and pgvector).

---

### Stage 6: `Graph` (Semantic Graph & Canon Overlay)

- **Class**: [`GraphStage`](../packages/ContentPipeline/engine/src/stages/GraphStage.ts) (`@RegisterClass(BasePipelineStage, 'Graph')`)
- **Entity**: `MJ: Content Items`
- **Synthesizer Registry**: `BaseConceptSynthesizer` (`@memberjunction/content-pipeline-base`), defaulting to `ManagedPromptConceptSynthesizer` (`@RegisterClass(BaseConceptSynthesizer, 'ManagedPrompt')`, in [`ManagedPromptConceptSynthesizer.ts`](../packages/ContentPipeline/engine/src/ManagedPromptConceptSynthesizer.ts)). Legacy `'Deterministic'` configurations are routed to `'ManagedPrompt'` model extraction with zero rule-based fallback; when no model or AI configuration resolves, `GraphStage` returns `Outcome.Skipped` cleanly without blocking upstream ingestion or vectorization.

When a `ContentSource` has `GraphID` set (or `Configuration.GraphOverlay.EnableGraphOverlay = true`), `GraphStage` runs model-backed concept/edge extraction over `MJ: Content Item Chunks` into `MJ: Graph Concepts` and `MJ: Graph Edges`:

1. **Resolves `ResolvedGraphOverlayConfig`**: merges the source type, source, and run configuration (including `MaxCostPerRunUSD`, `AIConfigurationID`, and `ExtractionPromptName`), then fills what the source leaves unset from the target graph's `MJ: Graph Types` row.
2. **Checks Model Availability & Content-Hash Cache**: if no AI configuration / runnable model resolves, returns `Outcome.Skipped`; computes per-section SHA-256 hashes (stored in `MJ: Content Item Attributes`) so unchanged sections make zero model calls on subsequent runs, and halts at `MaxCostPerRunUSD` (`$5.00` default) reporting the cap stop on the outcome.
3. **Extracts & Validates Strictly (`ValidateModelExtractionOutput`)**: passes section text as delimited untrusted data with weak metadata hints (`Tags` never populate `Synonyms`), rejects invalid `MJ: Graph Edge Type Endpoints`, forces every newly extracted concept and edge to `Status = 'Proposed'`, and attaches `GraphStageExecutionSummary` to `record.SetExtension('Graph', 'summary', summary)`.
4. **Gives each section its place in the document**: a chunk's `HeadingPath` is its full heading path (`Policies > Retention > Appeals`, built with `BuildHeadingPaths` from `SegmentTitle` and `ParentChunkID`), not only its nearest heading, so the extraction prompt describes where a section sits.
5. **Supports both single-source dedicated graphs and multi-source shared graphs**: Multiple `MJ: Content Sources` (e.g., *Association Bylaws*, *Board Policies*, and *Department SOPs*) can point to the same `GraphID` while declaring different `AuthorityTier`s.

See the **[Canon-First Methodology & Semantic Graphs Guide](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md)** for full details.

---

### Stage 7: `Delete` and `DeleteContentItem`

- **Classes**:
  - [`DeleteContentItemStage`](../packages/ContentPipeline/engine/src/stages/DeleteStage.ts) (`@RegisterClass(BasePipelineStage, 'DeleteContentItem')`) — runs over `MJ: Content Items` where `DeleteStatus = 'Pending'`
  - [`DeleteStage`](../packages/ContentPipeline/engine/src/stages/DeleteStage.ts) (`@RegisterClass(BasePipelineStage, 'Delete')`) — runs over `MJ: Content Item Chunks` where `DeleteStatus = 'Pending'`

Deletion is two-phased (`DeleteStatus = 'Pending'` → vector & storage cleanup → row delete or `'Deleted'` tombstone) so external vectors and stored files are never orphaned when a database row is removed:

1. **`Content Pipeline — Delete` (`DeleteContentItemStage`)**:
   - Removes any item-level vector from the vector index (`VectorRecordID` in the resolved namespace) and deletes any durable copy from `FileStorageEngine` (first clearing `FileID = null` on the `MJ: Content Items` row so `FK_ContentItem_File` does not block `spDeleteFile`).
   - Marks all child `MJ: Content Item Chunks` and archive-member child `MJ: Content Items` as `DeleteStatus = 'Pending'` via `ContentPipelineDeleteMarker`.
   - Transitions the item's `DeleteStatus` to `'Deleted'`. If external vector removal, durable-copy detach, or dependent marking fails, the stage throws `TransientStageError` and leaves the item `DeleteStatus = 'Pending'` so the next run retries.
2. **`Content Pipeline — Delete Chunks` (`DeleteStage`)**:
   - Calls `vectorDB.DeleteRecords([vector], indexName, providerConfig)` for each pending chunk.
   - Attempts to hard-delete the `MJ: Content Item Chunks` row. If a foreign key reference exists (for example, an audit or citation log pointing to the chunk), it falls back to keeping the row as a tombstone with `DeleteStatus = 'Deleted'` and `VectorRecordID = null`.

---

## 7. Content Source Configuration & UI Panels

Each `MJ: Content Sources` record has a `Configuration` JSON column that controls stage driver keys, confidence scores, operational tuning, direct-entity taxonomy settings, and website crawler behavior:

| Property | Type | Default | Description |
|---|---|---|---|
| `ExtractorKey` / `SegmenterKey` / `ClassifierKey` / `AccessDriverKey` | `string` | stage default | Per-source stage driver overrides (level 3 in the 5-level cascade) |
| `Confidence` | `Partial<Record<ConfidenceScaleKey, number>>` | `ConfidenceScale` | Per-source confidence score overrides |
| `Tuning` | `PipelineTuning` | `DefaultPipelineTuning` | Per-source operational tuning (`ClockSkewOverlapMs`, `MaxSyncRemovalShare`, `MaxArchiveMembers`, `MaxArchiveBytes`, `MaxArchiveDepth`, `MinimumPrintableRatio`, `EmptyPageTextChars`) |
| `TagTaxonomyMode` | `'constrained' \| 'auto-grow' \| 'free-flow'` | `'auto-grow'` | Controls how unmatched tags are handled in `AutotagEntity` (`ContentItemTagBridge` in `TagStage` always uses `'auto-grow'`) |
| `TagRootID` | `string \| null` | `null` | Root `MJ: Tags` ID for taxonomy scoping in `AutotagEntity` (`ContentItemTagBridge` searches globally with `rootID = null`) |
| `TagMatchThreshold` | `number` | `0.9` (`0.8` in `ContentItemTagBridge`) | Minimum cosine similarity score (`0`–`1`) for semantic tag matching (`0.9` in `AutotagEntity`, fixed at `0.8` in `ContentItemTagBridge`) |
| `ShareTaxonomyWithLLM` | `boolean` | `true` | Whether `AutotagEntity` injects the existing tag taxonomy into its classification prompt |
| `MaxItemsPerRun` / `MaxNewTagsPerRun` / `MaxNewTagsPerItem` / `MaxTokensPerRun` / `MaxCostPerRun` | `number` | unlimited | Per-run / per-item budget caps used by `AutotagEntity` (`RunBudget`) |
| `GraphOverlay` | `ContentSourceGraphOverlayConfig` | — | Opt-in Semantic Graph / Canon overlay settings (`EnableGraphOverlay`, `GraphID`, `TargetGraphType` = `'Canon' \| 'Knowledge' \| 'Network' \| 'Custom'`, `ConceptTaxonomyMode` = `'constrained' \| 'propose-only' \| 'auto-grow'`, `AuthorityTier`, `GroundingMode` = `'none' \| 'schema-and-queries' \| 'full-canon'`, `ConceptMatchThreshold`, `MaxNewConceptsPerRun`, `SynthesizerKey`) |
| `Website` | `IContentSourceWebsiteConfiguration` | — | Website crawler settings: `MaxDepth`, `CrawlSitesInLowerLevelDomain`, `CrawlOtherSitesInTopLevelDomain`, `URLPattern`, `RootURL`, `UseSitemaps` / `SitemapURLs`, `CrawlDelayMs`, `MaxPages`, `RenderTimeoutMs`, `Concurrency`, `CheckLeafPages`, `RateLimit`, `UserAgent`, `MaxResponseBytes` and the scope options (see Stage 1, *The Website Crawl*) |
| `PageRenderer` / `PageRenderMode` / `PageRendererOptions` | `string` / `string` / `IContentSourcePageRendererOptions` | plain HTTP / `Always` / renderer defaults | Page rendering (see Stage 2, *Page Rendering*) |
| `ExtractorOptions` | `Record<string, Record<string, unknown>>` | — | Per-extractor options by extractor key, e.g. `Manifest`, `Html` |

In MJ Explorer, these settings are surfaced automatically on the `MJ: Content Sources` form via two dynamically injected `BaseFormPanel` components in `@memberjunction/ng-core-entity-forms`:
- **`TagPipelineConfigurationPanel`** (`sortKey: 100`) — taxonomy mode, root scope, match thresholds, and run-budget caps.
- **`WebsiteCrawlerSettingsPanel`** (`sortKey: 80`) — `MaxDepth`, crawl domain toggles, `URLPattern`, and `RootURL` (rendered only when `ContentSourceType = "Website"`).

---

## 8. From Content Training to Retrieval (Search & RAG+)

Once `EmbedStage` and `TagStage` complete, trained content is immediately live across MemberJunction's retrieval stack:

| Artifact Written by Pipeline | How Retrieval Uses It |
|---|---|
| **Vector Records** (in Pinecone / Qdrant / pgvector, keyed by `VectorRecordID` with `ContentVectorMetadata`) | Queried by the `Semantic` (`VectorSearchProvider`) lane in `SearchEngine.Search`. Hits return the chunk text, score, parent `ContentItem` metadata, and tags. |
| **`MJ: Content Items` & `MJ: Content Item Chunks`** | Queried for full chunk context, citation URLs, and origin promotion. When a `ContentItem` originated from an MJ Entity record (via `EntityRecordDocumentID`), `SearchEngine` promotes the hit to the source entity record and enforces that entity's row-level permissions and scope `ExtraFilter`. |
| **`MJ: Content Item Tags` & `MJ: Tagged Items`** | Queried by the `Tag` search provider in `SearchEngine.Search` and used for faceted filtering in Knowledge Hub. |

### Document outlines and section reading

Search finds passages anywhere; an outline places a passage in its document and lets an agent read the part it needs, the way a person uses a table of contents. Both read the same chunks.

- **Building an outline** (`@memberjunction/content-pipeline-base`, [`outline/`](../packages/ContentPipeline/base/src/outline/)): `BuildDocumentOutline(rows)` turns an item's chunks into a numbered section tree. A section is a run of consecutive chunks with the same `SegmentTitle` and parent; each section has its `HeadingPath`, `Depth`, parent, its own chunk IDs, a page range (a section's range covers its subsections), its summary (`Description` on its first chunk) and a short preview of its text. `FindOutlineSection` finds a section by number or by any of its chunk IDs; `SectionChunkIDs` lists its chunks with or without subsections; `BuildHeadingPaths` gives every chunk its heading path.
- **Reading as a user**: `LoadDocumentOutline(provider, user, contentItemID)` and `ReadDocumentSection(provider, user, request)` read as the calling user, leaving out chunks marked for deletion. `ReadDocumentSection` returns one section (by number or section ID) or a page range, in reading order, up to `MaxCharacters`; when cut short it returns `Truncated` and the last chunk read, so the caller can continue after it. Problems a caller can act on are thrown as `DocumentOutlineReadError` with a `Code`: `ITEM_NOT_FOUND`, `NO_CHUNKS`, `SECTION_NOT_FOUND`, `NO_PAGES` or `READ_FAILED`. An item the user cannot read is reported as not found.
- **Agent actions** ([`document-outline.action.ts`](../packages/Actions/CoreActions/src/custom/data/document-outline.action.ts), granted to the Research, Database Research and File Research agents):
  - **Get Document Outline** (`ContentItemID`, `IncludePreviews`, `MaxSections` 1–1000, default 200) returns `Outline` (each section's `Number`, `SectionID`, `Title`, `HeadingPath`, `Depth`, `ParentNumber`, `StartPage`, `EndPage`, `Summary`, `Preview`, `ChunkCount`), `DocumentName`, `SectionCount`, `PageCount`, `HasHeadings` and `Truncated`; its message is the outline as indented text.
  - **Read Document Section** (`ContentItemID`; `Section` or `StartPage`/`EndPage`; `IncludeSubsections`; `MaxCharacters` 1–50000, default 8000; `ContinueAfterChunkID`) returns `Text`, the section's `SectionNumber`, `SectionTitle` and `HeadingPath`, the `FirstPage` and `LastPage` the text is on, `Chunks` (ID, page, title, for citing), `Truncated` and `ContinueAfterChunkID` (a `Both` parameter: pass back what it returned to read on).
- **Automatic advisory outline hints on search hits**: `Search` and `Scoped Search` automatically inspect content hits (including IS-A subtypes and explicit-metadata chunk hits) in a single lightweight `RunView` and attach an optional `DocumentOutline` hint (`ContentItemID`, `SectionCount`, `PageCount`, `HasHeadings`, `Hint`) plus a concise advisory tip when a hit lands in a long/multi-section document, leaving the decision to call `Get Document Outline` or `Read Document Section` up to the agent (skipped under `Audience`, fail-soft).
- **Per-content-source Document Structure graphs** project the same tree as `Contains` edges (item → top-level sections → subsections), derived on read from the chunks' `ContentItemID` and `ParentChunkID` and scoped to a Content Source (or source list) via `ForeignKeyEdgeProvider`'s `ScopeFilter` and `EnsureContentSourceDocumentStructureGraph`, so graph permissions follow source ownership. See [Canon & Semantic Graphs](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md#per-content-source-document-structure-graphs).
- **Older items**: an item extracted before pages and headings were kept has a flat outline (one untitled section) until it is extracted and segmented again.

#### Measuring retrieval: the document retrieval benchmark

`@memberjunction/content-pipeline` ships a small benchmark ([`evaluation/document-retrieval/`](../packages/ContentPipeline/engine/src/evaluation/document-retrieval/)) for asking whether a way of finding an answer lands on the right section and pages. A question names the expected section (its heading path), the expected pages and, optionally, a phrase the answer contains. Anything implementing `IDocumentRetriever` returns ranked hits; `RunDocumentRetrievalBenchmark` scores every retriever on every question (section hit at 1 and at k, mean reciprocal rank, page hit at k, answer found at k) and `FormatDocumentRetrievalReport` prints them side by side. Two deterministic, model-free baselines come with it:

- `PassageSearchRetriever` ranks chunks by shared rarer words (BM25-style), one hit per section: it sees text, not structure.
- `OutlineRetriever` ranks sections by their heading paths, summaries and previews; `new OutlineRetriever({ UseSummaries: false, UsePreviews: false })` uses headings alone.

On the CWRS Volunteer and Facility Handbook (12 questions, `metadata-optional/canon-eval-demo/documents/document-structure-questions-v1.json`), at k=3: search and the full outline find every answer's section and page; headings alone find the right section first for 67% of questions and within three for 83%, missing answers whose section heading shares no words with the question. A model-driven retriever (an agent using the two actions) can be scored the same way.

### Connecting a Content Source to an Agent's Search Scope

To make a trained `ContentSource` searchable by an AI Agent (or a scoped search UI):

1. Ensure the source's target `MJ: Vector Indexes` row is included in the scope's `MJ: Search Scope External Indexes` child table (and the `Semantic` provider is enabled in `MJ: Search Scope Providers`).
2. If using `AutotagEntity` (entity-backed content sources), include the source entity in `MJ: Search Scope Entities` (with an optional `ExtraFilter` boundary).
3. Bind the `MJ: Search Scope` to the agent. During execution, the agent's RAG+ pipeline queries `SearchEngine.Search`, fuses vector + lexical + tag results with RRF, and injects cited chunks into the prompt context.

For full retrieval configuration, see:
- **[Search Overview Guide](SEARCH_OVERVIEW_GUIDE.md)** — Decision tree across `EntityByName`, `SearchEntity`, `FullTextSearch`, `SearchEngine.Search`, and `WebSearchEngine`.
- **[Search Scopes & RAG+ Guide](SEARCH_SCOPES_AND_RAG_GUIDE.md)** — Configuring `MJ: Search Scopes`, lane filters, origin promotion, RRF fusion, and agent RAG+ bindings.

---

## Uploads

`ContentUploadIngestor` (`@memberjunction/content-pipeline`) is the server-side entry point for pushing caller-stored `MJ: Files` records into an `Upload` content source (`DriverClass: 'AutotagUpload'`). `ContentUploadIngestor.Ingest({ ContentSourceID, FileID, Name, Description, Origin, RunNow, ContextUser, Provider })` idempotently creates (or revives the existing) `MJ: Content Items` row with `FileID`, `URL = UploadItemURL(FileID)` (`upload://<normalized-file-id>`), `FieldConfidence` recording `Title` at `ConfidenceScale.CallerTitle` so extraction never overwrites the caller's `Name`, and all stage statuses set to `'Pending'`; when `RunNow` is `true`, it runs `Extract`, `Segment`, `Tag`, and `Embed` in order through `RecordProcessExecutor.RunByID` with a `records` scope and logs stage failures without throwing past the caller. If the resolved vector index is read-only, `EmbedStage` marks chunks `EmbeddingStatus = 'Skipped'`; to re-embed them after switching to a writable vector index, set `EmbeddingStatus = 'Pending'` on those `MJ: Content Item Chunks` rows and run `Content Pipeline — Embed`. `ContentUploadIngestor.Remove({ ContentItemID, FileID, ContentSourceID, RunNow, ContextUser, Provider })` marks the `MJ: Content Items` row, its descendants, and their chunks as `DeleteStatus = 'Pending'` via `ContentPipelineDeleteMarker`, detaching `FileID = null` on each root `upload://<FileID>` item right after its mark (a root that cannot be marked keeps its file) (and runs `DeleteContentItem` and `Delete` when `RunNow` is `true`). A stored `MJ: Files` row is treated as the caller's if and only if the item's locator is exactly `upload://<FileID>` (no `#member` suffix and matching `FileID`); push-only sources get no special case and there is no "keep when unsure" path, so archive members' durable copies (`upload://<rootFileID>#member`) and any other pipeline-written copies are deleted by `DeleteContentItemStage`. Items moved onto an `Upload` source must be (re)ingested through `ContentUploadIngestor` so they receive the `upload://<FileID>` locator; otherwise their `FileID` is treated as a pipeline copy.

When `Origin: { EntityName, RecordID }` is supplied to `Ingest`, `ContentUploadIngestor` finds or creates one `MJ: Entity Record Documents` row with `EntityID`, `RecordID` formatted with `CompositeKey.FromURLSegment(entityInfo, Origin.RecordID).ToCompactURLSegment()` (matching `AutotagEntity`, while also matching legacy `ToRecordID()` rows when looking up an existing ERD), `EntityDocumentID` taken from `ContentSource.EntityDocumentID`, and `VectorIndexID` resolved via `ContentVectorInfrastructure.ResolveVectorIndexID`, then sets `ContentItem.EntityRecordDocumentID` to that row so `SearchEngine` promotes hits to the origin entity and enforces its row-level permissions and scope filters. When `Origin` is omitted, no `MJ: Entity Record Documents` row is created and `ContentItem.EntityRecordDocumentID` remains `null`. Such an item is not promoted to an origin entity, so `SearchEngine` gates it only by `MJ: Content Items` permissions: anyone who can read Content Items can find it in search. Supply `Origin` when the upload belongs to a record whose permissions should apply.

Because uploaded content is pushed rather than crawled, `AutotagUpload` declares `IsPushOnly = true` and `SupportsExhaustiveWalk = false`. Both `Discover` and `Sync` runs in `DiscoverStage` return `Outcome.Skipped` for any driver where `IsPushOnly === true` before walking or running `PipelineProcessor.reconcileSyncOrphans`, ensuring a scheduled `Sync` never fails the source or marks uploaded `MJ: Content Items` as orphans for deletion.

---

## 9. Shipped Record Processes & Testing

### The 12 Shipped Record Processes

Defined in [`metadata/record-processes/.content-pipeline.json`](../metadata/record-processes/.content-pipeline.json) (all shipped `Status = 'Active'`, `OnDemandEnabled = true`, `ScheduleEnabled = false` so operators can schedule them per environment or trigger them on demand from the Bulk Operations / Feature Pipelines studio). Scope filters below are summarized; every item-level filter except Delete also waits out a pending retry (`RetryAfter`).

| Record Process Name | Target Entity | Stages | Scope Filter |
|---|---|---|---|
| `Content Pipeline — Discover` | `MJ: Content Sources` | `["Discover"]` | `ForceDiscovery = 1` |
| `Content Pipeline — Sync` | `MJ: Content Sources` | `["Discover"]` (`Mode: "Sync"`) | `LastSyncedAt IS NULL OR LastSyncedAt < DATEADD(day, -30, GETUTCDATE())` |
| `Content Pipeline — Extract` | `MJ: Content Items` | `["Extract"]` | `(ExtractionStatus IS NULL OR ExtractionStatus = 'Pending') AND (DeleteStatus IS NULL)` |
| `Content Pipeline — Tag` | `MJ: Content Items` | `["Tag"]` | `(TaggingStatus IS NULL OR TaggingStatus = 'Pending') AND (DeleteStatus IS NULL)` |
| `Content Pipeline — Segment` | `MJ: Content Items` | `["Segment"]` | `(SegmentationStatus IS NULL OR SegmentationStatus = 'Pending') AND (DeleteStatus IS NULL)` |
| `Content Pipeline — Embed` | `MJ: Content Item Chunks` | `["Embed"]` | `(EmbeddingStatus IS NULL OR EmbeddingStatus IN ('Pending','MetadataOnly')) AND (DeleteStatus IS NULL)` |
| `Content Pipeline — Section Summary` | `MJ: Content Item Chunks` | `["SectionSummary"]` (`Options`: `MinSectionCharacters` 400, `MaxInputCharacters` 12000, `MaxWords` 60) | `(SummaryStatus = 'Pending') AND (DeleteStatus IS NULL)` (seeded by `Segment` when `SectionSummaries.Enabled = true`) |
| `Content Pipeline — Settle Item Embedding` | `MJ: Content Items` | `["SettleItemEmbedding"]` | Segmented items not yet settled whose live chunks have all settled |
| `Content Pipeline — Graph` | `MJ: Content Items` | `["Graph"]` | Segmented and embedded items from sources with `Configuration.GraphOverlay.Enabled = true`, not already extracted for the current source configuration and prompts |
| `Content Pipeline — Delete` | `MJ: Content Items` | `["DeleteContentItem"]` | `DeleteStatus = 'Pending'` |
| `Content Pipeline — Delete Chunks` | `MJ: Content Item Chunks` | `["Delete"]` | `DeleteStatus = 'Pending'` |
| `Content Pipeline — Test (Discover then Extract)` | `MJ: Content Sources` | `["Discover", "Extract"]` (`IsTest: true`) | `SingleRecord` (on-demand chained dry run) |

### Test & Dry-Run Mode (`IsTest` / `DryRun`)

Setting `"IsTest": true` in `RecordProcess.Configuration` (or running a Record Process with `DryRun = true`) executes the full stage logic — including multi-stage in-memory chaining such as `["Discover", "Extract"]` and read-only vector index routing — while **withholding working-record commits and stage-level external writes**. Produced child records and extracted fields are reported in `ProcessRunDetails` keyed by their URL so operators can preview discovery and extraction rules safely before running live.

### Automated Test Coverage

- **Unit Tests**:
  - `packages/ContentPipeline/base/src/__tests__/` — `WorkingRecord.test.ts`, `ByteSignature.test.ts`, `FileTypeResolution.test.ts`, `DurableCopy.test.ts`, `PipelineTuning.test.ts`, `Stage.test.ts`, `DocumentOutline.test.ts` (outline building, heading paths, section and page reads), and `graph/GraphOverlay.types.test.ts`.
  - `packages/ContentPipeline/engine/src/__tests__/` — `PipelineProcessor.test.ts`, `AccessResolver.test.ts`, `ContentFetcher.test.ts`, `ContentSourceConfigurationResolver.test.ts`, `ContentUploadIngestor.test.ts`, `DetectionCatalog.test.ts`, `ExtractorCascade.test.ts`, `ArchiveExtractor.test.ts`, `DiscoverStage.test.ts`, `ExtractStage.test.ts`, `TagSegmentStages.test.ts`, `EmbedStage.test.ts`, `EmbedRouting.test.ts`, `GraphStage.test.ts`, `DeleteStage.test.ts`, `DocumentExtractor.test.ts` (PDF pages and bookmarks, Word structure, the `PreserveStructure` opt-out), `SectionSummaryStage.test.ts`, `GraphHeadingPaths.test.ts`, `evaluation/DocumentRetrieval.test.ts` (the retrieval benchmark), `Filters.test.ts`, `Reprocessing.test.ts`, `ReviewFixes.test.ts`, and `TestMode.test.ts`.
  - `packages/DocumentParsing/src/__tests__/` — `pdf-structure.test.ts` (`AssessPdfOutline`, `BuildStructuredPdfText`) and `structured-text.test.ts`; `packages/AI/Segmentation/src/__tests__/` — `PageBreaks.test.ts` and `PagedContentSegmenter.test.ts`.
  - `packages/ContentAutotagging/src/__tests__/` — `AutotagBaseEngine.test.ts`, `AutotagEntity.test.ts`, `AutotagWebsite.test.ts`, `LocalFileSystemFetch.test.ts`, `ContentAutotagPrompt.test.ts`, `ContentDeduplication.test.ts`, `ContentVectorInfrastructure.test.ts`, `FieldPathResolver.test.ts`, `RunBudget.test.ts`, `ScopeContextResolver.test.ts`, and `content-types.test.ts`.
- **Integration Tests (`@memberjunction/integration-test-suite`)**:
  - [`content-pipeline.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/content-pipeline.checks.ts) (`IT137`, checks `CP1`–`CP17`, `CP19`–`CP26`, `RequiresMutation: true`) — Validates end-to-end `Discover` item creation and `ForceDiscovery` clearing, `Extract` + `Segment` chunk production, `Embed` namespace routing and `VectorRecordID` receipts, unchanged walk/extract no-ops, re-segmentation superseding all prior chunks, `Delete` vector removal and unreferenced chunk row purge, `MetadataOnly` in-place vector updates, item cascade deletion, incremental `Since` window, `Columns` whitelist and framework-owned column refusal, nested archive depth limit, `Sync` orphan removal/revival/empty-walk circuit breaker, `Access` session resolution plus cross-origin header stripping, and `DecisionTaxonomy` multimodal classification + shadow mode against SQL Server.
  - [`content-vectorization.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/content-vectorization.checks.ts) (`IT67`, checks `CV1`–`CV10`) — Validates vector index resolution cascade, `ContentVectorMetadata`, and end-to-end vectorization infrastructure.
  - [`document-structure.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/document-structure.checks.ts) (`IT240`, checks `DS1`–`DS6`, `RequiresMutation: true`, so run with `RUN_MUTATION_TESTS=1`) — Runs the CWRS Volunteer and Facility Handbook (an 11-page PDF with a two-level bookmark outline) through `Discover`, `Extract` and `Segment` and checks each chunk's page, title and parent; `Get Document Outline` and `Read Document Section` through `ActionEngineServer` (by section, by page range, and in parts); a per-content-source Document Structure graph's `Contains` edges, cross-source isolation, and deleted-chunk removal; the shipped `Section Summary` record process with only the model call stubbed; and every CWRS document-structure question against what was extracted, ending with the retrieval benchmark over the real chunks.
  - `canon-wave1b-extraction.checks.ts` (`IT201`) check `W1B_24` — a model's evidence quote is located in the chunk text and stored on the `SourcedFrom` edge's `Attributes` with offsets that slice the chunk back to the passage; a fabricated quote is stored as `NotFound` with its confidence capped.
  - [`semantic-graph.checks.ts`](../packages/TestingFramework/integration-test-suite/src/checks/semantic-graph.checks.ts) (`IT162`, checks `SG1`–`SG7`) — Validates the Semantic Graph substrate, `ContentSource.GraphID`, `GraphStage` multi-source clustering + authority-tier conflict detection + live `Provider.Entities` grounding, and Executable Canon DAG similarity & telemetry.

---

## Related Guides & Package References

- [Content Segmentation Guide](CONTENT_SEGMENTATION_GUIDE.md) — Chunking strategies within the content pipeline
- [Content Autotagging Guide](CONTENT_AUTOTAGGING_GUIDE.md) — Automated tagging downstream of content ingestion
- [Taxonomy & Tagging Guide](TAXONOMY_TAGGING_GUIDE.md) — Tag hierarchies and suggestion review
- [Search Scopes & RAG+ Guide](SEARCH_SCOPES_AND_RAG_GUIDE.md) — Making ingested content searchable via RAG+
- [`packages/ContentPipeline/base/README.md`](../packages/ContentPipeline/base/README.md) — Pipeline base types and stage contracts
- [`packages/ContentPipeline/engine/README.md`](../packages/ContentPipeline/engine/README.md) — Pipeline execution engine
