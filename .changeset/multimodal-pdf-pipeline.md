---
"@memberjunction/ai": patch
"@memberjunction/ai-gemini": patch
"@memberjunction/document-parsing": patch
"@memberjunction/content-pipeline": patch
---

Add native multimodal zero-text PDF support across document parsing and the content pipeline:

- `@memberjunction/ai` & `@memberjunction/ai-gemini`: add `MaxPdfPages` to `FileCapabilities` and declare `MaxPdfPages: 6` on `GeminiEmbedding.GetFileCapabilities` for `gemini-embedding-2*`.
- `@memberjunction/document-parsing`: add pure-JS `pdf-lib` PDF inspection, page-range label formatting/parsing, reusable `OpenPdfDocument`, `SlicePdfPages`, and byte-verified `PlanVerifiedPdfPageWindows` helpers.
- `@memberjunction/content-pipeline`: route valid zero-text PDFs to `Modality = 'multimodal'` with durable PDF copies when `MultiModalEnabled` is on in `ExtractStage`, window textless multimodal PDFs into byte-verified `MultimodalPdf` chunks in `SegmentStage`, and cache/slice PDF page windows once per `Finalize` batch with capability-gated fallback in `EmbedStage`.
