# Canon: grounded extraction and document structure

## Status

- **Status**: Part 1 is built in [MJ 7595](https://github.com/MemberJunction/MJ/pull/7595). Parts 2 to 5 are a plan; nothing is built yet.
- **Created**: 2026-12-12
- **Sponsor**: Amith Nagarajan (`AN-BC`)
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

## Where MJ stands today

| Need | Today |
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

## Part 3: sections, summaries and page ranges

- **A section is a run of chunks.** When a section is too long, `BaseSegmenter` splits it into several chunks with the same title, and its subsections point at the first one. The outline merges those runs into one section.
- **One short summary per section**, written by a cheap model, stored on the section's first chunk (the existing `Description` column, or a new column if `Description` must stay media-only).
- **Page range per section**: first chunk's start page to last chunk's end page, including subsections.
- **Shape the outline for reading** (later): PageIndex's `tree_optimize.py` merges or splits nodes by the worst-case number of pages an agent would read, and keeps merged-away titles as routing hints. Worth borrowing once outlines exist.

Summaries are re-made only when a section's text changes, using the same fingerprint approach as graph extraction, so re-runs don't re-pay.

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

## Part 5: measure it

Build the benchmark before tuning anything:

- **Questions with expected answers**: each has a reference answer, required key points, and the expected Content Item and pages.
- **Systems compared**: current hybrid search with reranking, and outline navigation (search → outline → read).
- **Measures**: recall@k against the expected pages, answer accuracy, tokens and cost per question.
- **Grading**, borrowed from PageIndex: an answer must state every key point and contradict nothing; a figure from the wrong period counts as a contradiction; a blind judge sees all systems' answers to a question at once, in random order.

`MJ: Search Scope Test Queries` can hold the questions. Part 1's effect on the Canon gold set (Wave 1b strong tier: 0.54 concept and 0.46 edge recall against targets of 0.70 and 0.50) is measured separately with the existing harness.

## Order of work

1. Part 1: done, in MJ 7595. Run the gold-set baseline before turning on `GraphExtractionPasses` or `GraphRejectUngroundedEvidence`.
2. Part 2, as its own PR. No schema change beyond what already exists, unless chunks need an end page.
3. Part 5's question set, so parts 3 and 4 are judged against a baseline.
4. Part 3.
5. Part 4.

## Open questions

1. Should section summaries live in `ContentItemChunk.Description`, or in a new column so media descriptions and text summaries stay separate?
2. Does a chunk need `EndPageNumber`, or is a page range computed from consecutive chunks enough?
3. Should outline navigation be offered automatically when a search hit lands in a long document, or only when the agent asks?
4. Is one `Document Structure` graph right for every tenant and content source, or one per content source so graph permissions can follow source ownership?
