---
"@memberjunction/core": minor
"@memberjunction/document-parsing": minor
"@memberjunction/ai-segmentation": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/content-pipeline-base": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-actions": minor
---

Documents keep their structure through the content pipeline, and agents can navigate it.

- **Pages and headings survive extraction.** PDF text keeps its pages (joined by a form feed) and a trustworthy bookmark outline becomes Markdown headings (`ParsePdfPages`, `BuildStructuredPdfText`, `AssessPdfOutline`); Word keeps headings, lists and tables (`ParseWordToStructuredText`). Set `PreserveStructure: false` in the extractor options for the old flat text.
- **Page-aware chunks.** Segments are split at page breaks, so no chunk crosses a page and each chunk records its `PageNumber`. With no segmenter configured, Segment splits headed text by structure and paged text by page; HTML is split by its headings.
- **Outlines and section reading.** `BuildDocumentOutline`, `LoadDocumentOutline` and `ReadDocumentSection` in `@memberjunction/content-pipeline-base` turn an item's chunks into a numbered section tree with heading paths and page ranges and read it as the calling user. New actions `Get Document Outline` and `Read Document Section` expose them to agents and are granted to the Research, Database Research and File Research agents.
- **Section summaries (opt-in).** The new `SectionSummary` stage and `Content Pipeline — Section Summary` record process write a short summary on each section's first chunk with the `Content Section Summary` prompt, for sources whose configuration sets `SectionSummaries.Enabled`.
- **Document Structure graph.** A new derived `Contains` edge type and a `Document Structure` graph walk item → sections → subsections from the chunks' `ContentItemID` and `ParentChunkID`. `ForeignKeyEdgeProvider` gains an `ExtraFilter` setting for this.
- Graph extraction now gets each chunk's full heading path ("Policies > Retention") instead of only its nearest heading.
