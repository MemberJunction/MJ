# Canon: grounded extraction and document structure

## Status

- **Status**: Parts 1 to 5 are built in [MJ 7595](https://github.com/MemberJunction/MJ/pull/7595). Each part below says what shipped and where it departs from the plan. What is left is listed under [Open questions](#open-questions) and [Not built](#not-built).
- **Created**: 2026-12-12
- **Sponsor**: Alex Morgan (`@mj-maintainer`)
- **Checked against**: `next` at `dea38d449`. Paths are relative to the repo root.
- **Sources studied**:
  - Google's [LangExtract](https://github.com/google/langextract): grounded extraction (part 1).
  - VectifyAI's [PageIndex](https://github.com/vectifyai/pageindex): outline-based retrieval (parts 2 to 5).
- **Related plans**: [multimodal-rag-semantic-chunking.md](multimodal-rag-semantic-chunking.md) (the segmentation framework this builds on), [search-scopes-rag-plus.md](search-scopes-rag-plus.md) (hybrid retrieval), [living-canon-continuous-ingest.md](living-canon-continuous-ingest.md).

## The idea

Canon and search both start from the same thing: a document cut into chunks. Today that cut loses most of what makes a long document readable. A PDF arrives as one flat string with no pages and no headings. Most content is cut into fixed token windows. Nothing records which section a chunk belongs to, what a section is about, or which pages it spans.

Two consequences follow:

- **Extraction can't prove where a claim came from.** Before part 1, provenance stopped at "somewhere in this chunk".
- **Retrieval can only find chunks, not read documents.** An agent can search for similar text, but it can't open a document's outline, pick the section that answers the question, and read it the way a person would.

This plan keeps the structure documents already have, turns it into a navigable outline, and connects that outline to the Canon graph. The result is one traversal from a concept, to the passage that defines it, to its section, to the document's outline.

The table under [Where MJ stood](#where-mj-stood) describes the code before this work. Each part below then says what shipped.

## Part 1: grounded extraction (built in MJ 7595)

Four changes, each from LangExtract:

1. **Verbatim evidence quotes, checked without an LLM.** The extraction prompt asks for an `evidenceQuote` on every concept and edge. `EvidenceAligner` (`packages/ContentPipeline/engine/src/graph/EvidenceAligner.ts`) locates it in the chunk as `Exact`, `Normalized` or `Fuzzy`, or reports `NotFound`. The result, with character offsets, is stored on the edge's `Attributes.Evidence`. Ungrounded items have their confidence capped, or are rejected when `GraphRejectUngroundedEvidence` is on.
2. **Optional multi-pass extraction** (`GraphExtractionPasses`, 1 to 3). Each later pass sees what earlier passes found and is asked only for what they missed.
3. **Worked examples in the prompt**, set in a fictional domain, with a test that every quote is verbatim and nothing overlaps the gold set.
4. **Highlighted evidence for reviewers** in the Steward Review Queue and the graph explorer.

Part 1's offsets are chunk-relative. Parts 2 and 3 make them resolvable to a page and a section, which is what turns a highlight into a citation a person can check.

## What PageIndex shows, and what it doesn't

PageIndex builds one outline tree per document: title, page range and a short summary per node. It takes the tree from the PDF's bookmarks and layout without a model, uses a cheap model only for summaries and for splitting oversized sections (about $0.001 per page), and lets an agent read with three tools: list documents, get a document's outline, read pages.

**What holds up:** on its own benchmark (63 questions over five NVIDIA 10-K filings) it scored 100% against 54–87% for plain vector search, at a similar input size (about 47k tokens per question against about 51k at top-100). Well-chosen sections beat a pile of similar chunks.

**What is oversold:**

- The vector baseline had no keyword search, no reranker and no fiscal-year filter, although 48 of the 63 questions name the year and wrong-year answers were its main failure.
- "No vectors" doesn't scale. Finding a document means browsing names and descriptions across the whole library, and the vendor now sells a separate page-search index.
- It costs several model turns per question (about $0.11).

**Conclusion:** keep hybrid search for *finding* documents, and add outlines for *reading* them.

## Where MJ stood

| Need | Before MJ 7595 |
|---|---|
| Page numbers on chunks | `ContentItemChunk.PageNumber` exists but is never set for PDFs. `ParsePdf` (`packages/DocumentParsing/src/parse.ts`, pdf-parse 1.1.4) returns one flat string. |
| PDF bookmarks | Not read. |
| Word headings | Lost. `WordExtractor` calls `ParseWord` (mammoth `extractRawText`); `ParseWordToHtml` exists but isn't used. |
| Heading tree | `StructuralTextSegmenter` builds one (`ParentChunkID` + `SegmentTitle`), but only for markdown or HTML input, and only when configured. With nothing configured, prose gets `FixedWindow`. `SuggestSegmenterKey` exists but `SegmentStage` never calls it. |
| Section summaries | None for text. `ContentItemChunk.Description` exists but only media uses it. |
| Outline tools for agents | None. Agents have `Search`, `Scoped Search`, `Get Graph Context` and the standalone `PDF Extractor` action, which reads pages from a file but isn't tied to Content Items. |
| Document structure in the graph | None. `SourcedFrom` links concepts to chunks; containment lives only in foreign keys. |
| Retrieval benchmark | None end to end. The gold set measures graph extraction; the embedding benchmark measures embedding models. `MJ: Search Scope Test Queries` exists with no runner. |

## Part 2: keep pages and headings at extraction

No model needed, and it helps everything downstream.

- **PDF**: extract per page (pdfjs-dist, already used by the `PDF Extractor` action) and pass pages to segmentation so `PageNumber` is set. Read the embedded outline when it can be trusted; PageIndex's `embedded_toc.py` has good rules for that (reject non-monotonic targets, generic "Page 12" titles and enumerations; use a chapter-only outline as a frame and keep detected headings under it).
- **Word**: use `ParseWordToHtml`, so headings survive into `StructuralTextSegmenter`.
- **Segmentation default**: when content has headings, segment by structure; call `SuggestSegmenterKey` from `SegmentStage` when nothing is configured.
- **Pages within sections**: a section spans pages, so each chunk records its start and end page, not just one.

Scanned PDFs (no text layer) stay out of scope here; they need the multimodal path.

**Shipped:**

- **PDF**: `ParsePdfPages` and `BuildStructuredPdfText` (`packages/DocumentParsing/src/pdf-structure.ts`) read each page's text and the outline through pdf-parse's page renderer (pdf.js inside pdf-parse), not pdfjs-dist. Pages are joined with a form feed (`PAGE_SEPARATOR`). `AssessPdfOutline` trusts an outline unless it has fewer than two entries (`TooFewEntries`), mostly "Page 12" titles (`GenericTitles`), targets that go backwards (`NonMonotonic`), or one numbered template across 80% of its entries (`Enumeration`; "Chapter 1"-style templates are exempt). A trusted outline becomes Markdown headings, replacing the printed heading line when `NormalizeHeadingText` finds it on the page, else inserted at that point. `PdfExtractor` uses it unless `ExtractorOptions.Pdf.PreserveStructure` is `false`.
- **Word**: `ParseWordToStructuredText` (`packages/DocumentParsing/src/structured-text.ts`) converts to HTML with mammoth, then to Markdown headings with `HtmlToStructuredText`. `WordExtractor` uses it unless `ExtractorOptions.Word.PreserveStructure` is `false`.
- **Segmentation default**: `SegmentStage` checks the text with `DetectTextStructure` (`packages/AI/Segmentation/src/PageBreaks.ts`) instead of calling `SuggestSegmenterKey`. With no segmenter configured, headed text goes to `StructuralText` and paged text without headings to the new `PagedContent` segmenter; a configured key always wins. HTML split by structure is cleaned with `HeadingsAsMarkdown`.
- **Pages**: every segmenter splits at form feeds (`BaseSegmenter`), so each chunk lies on one page and records it in `PageNumber`. `SegmentationParams.FirstPageNumber` handles text that starts mid-document.

**Deviations:** no `EndPageNumber` column; a chunk never crosses a page, so a section's page range comes from its chunks (open question 2 is settled that way). The "chapter-only outline as a frame, detected headings under it" rule was not built: an outline is used whole or not at all, and the extractor does not detect headings from layout.

## Part 3: sections, summaries and page ranges

- **A section is a run of chunks.** When a section is too long, `BaseSegmenter` splits it into several chunks with the same title, and its subsections point at the first one. The outline merges those runs into one section.
- **One short summary per section**, written by a cheap model, stored on the section's first chunk (the existing `Description` column, or a new column if `Description` must stay media-only).
- **Page range per section**: first chunk's start page to last chunk's end page, including subsections.
- **Shape the outline for reading** (later): PageIndex's `tree_optimize.py` merges or splits nodes by the worst-case number of pages an agent would read, and keeps merged-away titles as routing hints. Worth borrowing once outlines exist.

Summaries are re-made only when a section's text changes, using the same fingerprint approach as graph extraction, so re-runs don't re-pay.

**Shipped:**

- **Outline**: `BuildDocumentOutline` in `packages/ContentPipeline/base/src/outline/` merges each run of same-titled chunks into one section, numbers the sections, nests them by `ParentChunkID`, widens a parent's page range over its subsections, and adds a preview of each section's opening text. Text before the first heading becomes an untitled section. `BuildHeadingPaths` gives each chunk its full heading path; `LoadDocumentOutline` and `ReadDocumentSection` read a stored item as the calling user.
- **Summaries**: `SectionSummaryStage` (`packages/ContentPipeline/engine/src/stages/SectionSummaryStage.ts`) writes one summary per section to `Description` on the section's first chunk, with `ManagedPromptSectionSummarizer` and the `Content Section Summary` prompt. It runs under the `Content Pipeline — Section Summary` record process, opt-in per content source with `Configuration.SectionSummaries.Enabled`. Sections under 400 characters are skipped (the preview shows them whole).
- **Full heading paths in graph extraction**: `ApplyFullHeadingPaths` (`packages/ContentPipeline/engine/src/graph/GraphStageSectionLoader.ts`) gives the extraction prompt "Policies > Retention > Appeals" instead of only the nearest heading.

**Deviations:** summaries use `Description` (open question 1 is settled that way). There is no fingerprint: re-segmenting recreates the chunks, so a changed section has no summary and is selected again, while an unchanged item is never re-segmented. Outline shaping (`tree_optimize.py`) was not built.

## Part 4: the outline as a graph, plus two agent actions

### One shared structure graph, built from foreign keys

Add one `Document Structure` graph whose `Contains` edges are projected by `ForeignKeyEdgeProvider` (`packages/MJCoreEntities/src/graph/providers/ForeignKeyEdgeProvider.ts`) from two existing columns, configured as `MJ: Graph Edge Providers` rows:

- `ContentItemChunk.ContentItemID`: Content Item contains Chunk.
- `ContentItemChunk.ParentChunkID`: parent section contains child section.

That needs a `Contains` edge type and `MJ: Graph Edge Type Endpoints` rows allowing Content Items and Content Item Chunks as endpoints. It stores no edge rows, so nothing goes stale when a document is re-segmented, and the chunks' own row-level security decides who sees what.

**What this buys:** concepts already link to chunks through `SourcedFrom`. With `Contains`, one traversal runs concept → the chunk that defines it → its section → the document. `Get Graph Context` and `GraphSearchProvider` could then be extended to return the surrounding section, not just a concept's neighbours.

### Agent actions

Graph traversal expands an unordered neighbourhood, so the outline itself is an ordered read, not a graph walk:

- **Get Document Outline**: for a Content Item, its sections in order with title, depth, summary and page range. Long outlines come back in parts.
- **Read Document Section**: a section's text, or a page range, with its pages, so answers can cite pages.

Both read as the calling user. Each result also suggests next steps (read a section, request the next part), a pattern PageIndex uses on every tool response, errors included.

The intended flow: **Search** finds the documents → **Get Document Outline** shows their structure → **Read Document Section** reads the right part → the answer cites pages.

### Alternatives considered

- **One `MJ: Graphs` row per Content Item**: rejected. A graph is a governed container (type, load mode, stale-member policy, approval settings, permissions); thousands of them would carry governance an outline doesn't need.
- **Outline nodes as Graph Concepts**: rejected. A concept is canonical, deduplicated and approved; "Section 3.2" of one filing is a location, not a concept.
- **Stored `Contains` edges**: rejected. They duplicate the foreign keys and must be rewritten on every re-segmentation.
- **Where stored edges do fit, later**: cross-references inside a document ("see Section 4.2") as `References` edges between sections. That structure isn't in any foreign key, and PageIndex doesn't capture it.

### Shipped

- **Graph (per-content-source)**: Instead of one global `Document Structure` graph, each Content Source (or tenant/org group of sources) provisions its own `Knowledge` (`OnDemand`) graph via `EnsureContentSourceDocumentStructureGraph` (`packages/ContentPipeline/engine/src/graph/DocumentStructureGraphProvisioner.ts`) with two `ForeignKeyEdgeProvider` rows: `Document Sections` (`ContentItemID`, `ExtraFilter` `[ParentChunkID] IS NULL AND [DeleteStatus] IS NULL`) and `Subsections` (`ParentChunkID`, `ExtraFilter` `[DeleteStatus] IS NULL`), both `Reverse` with `MaxRowsPerStep` 1000 and cross-dialect `ScopeFilter` scoping `ContentItemID` → `MJ: Content Items.ContentSourceID`. The `Contains` edge type has inverse `Contained In` and cannot be stored. Permissions follow source ownership (no global `UI`/`Developer`/`Integration` grants).
- **`ForeignKeyEdgeProvider` gained `ExtraFilter` and `ScopeFilter`**: `ExtraFilter` ANDs an administrator predicate on the source entity; `ScopeFilter` scopes edges through a parent FK entity (`MJ: Content Items.ContentSourceID`) via batched caller-scoped `RunView` on both SQL Server and PostgreSQL.
- **Actions & automatic outline offer**: `Get Document Outline` and `Read Document Section` (`packages/Actions/CoreActions/src/custom/data/document-outline.action.ts`, metadata in `metadata/actions/.document-outline-actions.json`), granted to the Research, Database Research and File Research agents. `Search` and `Scoped Search` automatically attach an optional advisory `DocumentOutline` hint (section count, page count, `HasHeadings`, `ContentItemID`) on hits from long/multi-section documents (supporting IS-A subtypes and explicit-metadata vector hits, skipped under `Audience`, fail-soft) so agents can decide whether to call `Get Document Outline` / `Read Document Section`.

**Deviations:**

- `Contains` has no `MJ: Graph Edge Type Endpoints` rows, like the other derived edge types; the providers fix the endpoints.
- `ForeignKeyEdgeProvider` did not gain an `InverseTypeName` setting; the edge type's own inverse name is used.
- The outline is cut at `MaxSections` with `Truncated`, not returned in parts. Next steps are in the result messages (an outline is the indented text; a cut-short read says how to continue), not a structured field.
- `Get Graph Context` and `GraphSearchProvider` were not extended to return a concept's surrounding section. Walking `Document Structure` by name in `Get Graph Context` works.

## Part 5: measure it

Build the benchmark before tuning anything:

- **Questions with expected answers**: each has a reference answer, required key points, and the expected Content Item and pages.
- **Systems compared**: current hybrid search with reranking, and outline navigation (search → outline → read).
- **Measures**: recall@k against the expected pages, answer accuracy, tokens and cost per question.
- **Grading**, borrowed from PageIndex: an answer must state every key point and contradict nothing; a figure from the wrong period counts as a contradiction; a blind judge sees all systems' answers to a question at once, in random order.

`MJ: Search Scope Test Queries` can hold the questions. Part 1's effect on the Canon gold set (Wave 1b strong tier: 0.54 concept and 0.46 edge recall against targets of 0.70 and 0.50) is measured separately with the existing harness.

### Shipped

- **Harness**: `packages/ContentPipeline/engine/src/evaluation/document-retrieval/` (see its README). Any retriever implementing `IDocumentRetriever` returns `k` hits per question; the scorer reports `SectionHitAt1`, `SectionHitAtK`, `SectionMRR`, `PageHitAtK` and `AnswerFoundAtK`.
- **Baselines**: `PassageSearchRetriever` (BM25 over chunks) and `OutlineRetriever` (BM25 over heading paths, summaries and previews), plus a headings-only variant.
- **World model**: the CWRS Volunteer and Facility Handbook, an 11-page PDF with a 15-entry outline, built from a committed spec (`metadata-optional/canon-eval-demo/documents/`), with 12 questions in `document-structure-questions-v1.json` and a fifth CWRS content source with `SectionSummaries.Enabled`.
- **Integration**: `IT240 - Document Structure: Pages, Outlines and Sections` (checks DS1 to DS6) runs the handbook through the real pipeline and the benchmark over its chunks. At `k` = 3: `Search` and `Outline` both score 100% on every measure; `Outline (headings only)` scores 67% section@1, 83% section@3, 0.74 MRR, 83% page@3 and 83% answer@3.

**Deviations:**

- The baselines are offline and lexical. There is no LLM navigator, no hybrid-search-with-reranking baseline, no answer grading and no token or cost measure yet. An LLM navigator is the next step: it plugs in as an `IDocumentRetriever`.
- The questions live in a JSON file, not `MJ: Search Scope Test Queries`.
- The handbook's sections are short, so previews cover nearly all their text and `Outline` reads almost what `Search` reads. The result shows that headings alone are not enough, not that outline navigation beats search. A document with long sections is needed for that comparison.

## Order of work

All five parts shipped together in MJ 7595 (Part 4 adds the opt-in `SummaryStatus` and `LastSummarizedAt` columns on `MJ: Content Item Chunks` for the status-driven `SectionSummary` stage). Before turning on `GraphExtractionPasses` or `GraphRejectUngroundedEvidence`, run the gold-set baseline.

## Not built

- An LLM retriever for the benchmark, a longer test document, answer grading and cost per question (part 5).
- Outline shaping by pages read (part 3).
- A chapter-only outline used as a frame for detected headings (part 2).
- Returning a concept's surrounding section from `Get Graph Context` (part 4).
- `References` edges for cross-references inside a document (part 4).

## Open questions

1. ~~Should section summaries live in `ContentItemChunk.Description`?~~ Settled: they do, driven by first-class `SummaryStatus` and `LastSummarizedAt` columns on `ContentItemChunk` (opt-in via `ContentSource.Configuration.SectionSummaries.Enabled`).
2. ~~Does a chunk need `EndPageNumber`?~~ Settled: no. Chunks never cross a page, so ranges come from consecutive chunks.
3. ~~Should outline navigation be offered automatically when a search hit lands in a long document, or only when the agent asks?~~ Settled: offered automatically as an optional advisory `DocumentOutline` hint on `Search` and `Scoped Search` results (and concise message tip), leaving the decision to call `Get Document Outline` / `Read Document Section` to the agent.
4. ~~Is one `Document Structure` graph right for every tenant and content source, or one per content source so graph permissions can follow source ownership?~~ Settled: per-content-source (or per-org multi-source) graphs provisioned via `EnsureContentSourceDocumentStructureGraph` using `ForeignKeyEdgeProvider`'s cross-dialect `ScopeFilter`, with no shared global graph or global role grants.
