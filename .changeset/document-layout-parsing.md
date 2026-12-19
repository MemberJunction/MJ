---
"@memberjunction/ai": minor
"@memberjunction/ai-nvidia": minor
"@memberjunction/ai-ollama": minor
"@memberjunction/ai-openai": minor
"@memberjunction/ai-prompts": minor
"@memberjunction/ai-provider-bundle": minor
"@memberjunction/content-pipeline": minor
"@memberjunction/content-pipeline-base": minor
"@memberjunction/core-actions": minor
"@memberjunction/document-parsing": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
---

Add provider-agnostic document layout parsing across MJ's AI, document-parsing, content-pipeline, and core-actions layers:

- **L1 (`@memberjunction/ai`)**: Add `BaseDocumentParser`, normalized `DocumentElementClass` / `ParsedLayoutElement` / `ParsePageParams` / `ParsePageResult` types, credential parsing, and linear-time parsers for NVIDIA Nemotron Parse control tokens, NIM JSON blocks, simple LaTeX tables, and Markdown fallbacks.
- **L2 (`@memberjunction/ai-nvidia`, `@memberjunction/ai-openai`, `@memberjunction/ai-ollama`)**: Add `NvidiaNimDocumentParser` (hosted NVIDIA API and self-hosted NIM `/v1/chat/completions` + `/v1/parse`), `OpenAICompatibleDocumentParser` (vLLM serving Nemotron Parse or vision OCR endpoints), and `OllamaDocumentParser` (local keyless Ollama OCR models such as `glm-ocr`, with `SupportsBoundingBoxes = false`).
- **L4 (`@memberjunction/document-parsing`)**: Add pure, MJ-free `RenderPdfPages`, `ParsePageRange`, and `PrepareImagePages` using `pdfjs-dist` with `@napi-rs/canvas` as an optional peer dependency.
- **Model resolution & shared service (`@memberjunction/ai-prompts`)**: Add `AIDocumentParserRunner` and `DocumentLayoutService` for `AIEngine` model selection, credential resolution, failover, PDF text-layer fallback, concurrency control, and cancellation.
- **L3a (`@memberjunction/content-pipeline`, `@memberjunction/content-pipeline-base`)**: Add opt-in `DocumentLayoutExtractor` (text-layer first in `Fallback` mode, section-level blocks with `p{page}-s{n}` keys, `PageHeader`/`PageFooter` removal, `DocumentLayout.regions` bounding-box extensions, required page cap) and update `ExtractStage` so non-text image files route to an explicitly selected image extractor while leaving existing sources unchanged.
- **L3b (`@memberjunction/core-actions`)**: Add the `Parse Document Layout` action (`__ParseDocumentLayout`) and an opt-in `FallbackToLayoutParser` (default `false`) parameter on `PDF Extractor`.
- **Metadata**: Add `Document Parser` AI Model Type, `Self-Hosted OpenAI-Compatible` and `Ollama` AI Vendors, `Nemotron 3.5 Parse`, `Nemotron Parse 2.0`, and `GLM-OCR (Ollama)` AI Models, and `Parse Document Layout` / `PDF Extractor` action metadata.
