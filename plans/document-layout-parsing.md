# Document layout parsing: scanned PDFs and images into structured text (Nemotron Parse and peers)

**Status:** implemented (Phases 1–4; live model fixture capture pending GPU/API credentials). Owner: Colin.

MJ reads born-digital PDFs, Word files and spreadsheets well (`@memberjunction/document-parsing`), but
it reads **nothing** from a scanned PDF or a page image. This plan adds a provider-agnostic
*document parser* model type, a content-pipeline extractor that uses it, and a core action that
exposes it to agents. NVIDIA's [Nemotron Parse 2.0](https://huggingface.co/nvidia/NVIDIA-Nemotron-Parse-2.0)
is the first driver, but nothing in MJ may depend on it specifically: the same seam must take a local
model served by Ollama or vLLM, NVIDIA's hosted API, a self-hosted NIM container, or another vendor.

---

## 1. What is wrong today

**Scanned PDFs yield nothing, silently.** `PdfExtractor`
(`packages/ContentPipeline/engine/src/extractors/DocumentExtractor.ts`) calls `ParsePdf`; a scanned
PDF has no text layer, so it returns `{ Blocks: [] }`. The item completes with no text, no chunks and
no vector. Nothing reports that the document was unreadable.

**Images never reach an extractor.** `ExtractStage.detectAndRead`
(`packages/ContentPipeline/engine/src/stages/ExtractStage.ts:185`) checks
`rules.NonTextFileTypes.has(fileType)` **before** it consults the extractor cascade. PNG, JPG and
TIFF are non-text (`IsText: false` in `metadata/content-file-types/.content-file-types.json`), so they
are routed to multi-modal handling, their bytes are kept, and no text is produced. Even a registered
image extractor would never be called.

**Layout is thrown away when text *is* found.** pdf-parse returns one flat string: page headers and
footers repeat on every page, tables become whitespace soup, and section boundaries are lost — so
`SegmentStage` chunks by size, not by structure.

**Agents have no equivalent.** The `PDF Extractor` core action
(`packages/Actions/CoreActions/src/custom/files/pdf-extractor.action.ts`) uses pdfjs-dist text
extraction and has the same blind spot for scans.

## 2. The model, briefly

Facts below are from NVIDIA's [build.nvidia.com card](https://build.nvidia.com/nvidia/nemotron-parse-2.0/modelcard),
[NGC](https://catalog.ngc.nvidia.com/orgs/nim/nvidia/containers/nemotron-parse-v2.0/-) and
[NIM release notes](https://docs.nvidia.com/nim/ingestion/parse/latest/release-notes.html). The
Hugging Face card could not be read from the environment this plan was written in — **verify the
items marked ⚠ against it before building.**

- 905M parameters: C-RADIO ViT-H encoder + adapter + 10-block mBART decoder. One GPU; not runnable
  inside Node.
- Input: **one page image per request.** Output: a string encoding text (markdown), a semantic class
  per element, and normalized bounding boxes. Driven by control tokens (`<predict_bbox>`,
  `<predict_classes>`, …). 2.0 adds chart parsing (`<class_Chart>`) and ~20k multilingual tokens.
- Serving: Hugging Face transformers / vLLM (prompt is free), NIM container (prompt is **fixed**;
  newer NIMs use `POST /v1/parse`, older ones OpenAI chat-completions), NVIDIA hosted API.
- ✓ License (verified 2026-12-17 against Hugging Face): both **Nemotron Parse 2.0** and **Nemotron
  3.5 Parse** weights/code are licensed under **OpenMDW-1.1** (commercial use permitted); tokenizer
  is **CC-BY-4.0**. Older v1.1/v1.2 used the NVIDIA Open Model License.
- ✓ Class vocabulary & table format: 13 standard classes (`Title`, `Section-header`, `Text`,
  `List-item`, `Table`, `Picture`/`Figure`, `Caption`, `Formula`, `Footnote`, `Page-header`,
  `Page-footer`, `TOC`, `Bibliography`) plus `<class_Chart>` in 2.0/3.5. Drivers parse NIM JSON
  blocks (`markdown_bbox` / `POST /v1/parse`), raw `<x_...><y_...><class_...>` token streams,
  simple LaTeX tabular tables (converted to GFM Markdown), and plain Markdown fallback.
- ✓ Version choice: drivers and metadata support **both** Nemotron 3.5 Parse (0.63B, highest
  default rank) and Nemotron Parse 2.0 (0.9B) through the same normalized wire parser.

**Ollama.** Nemotron Parse is not packaged in the Ollama library; `glm-ocr` (and `ibm/granite-docling`)
are available for local Ollama OCR. `OllamaDocumentParser` defaults to `glm-ocr` with
`SupportsBoundingBoxes = false` and `RequiresExplicitVendorOptIn = true`.

## 3. Design

Four layers, each usable without the ones above it.

```
L1  @memberjunction/ai              BaseDocumentParser + types        (no I/O)
L2  @memberjunction/ai-<vendor>     drivers: NvidiaNim, OpenAICompatible (vLLM), Ollama, …
L3  content pipeline                DocumentLayoutExtractor  ──┐
    core actions                    "Parse Document Layout"  ──┴─ both resolve a model via AIEngine
L4  @memberjunction/document-parsing   page rasterization helper (pure, MJ-free)
```

### 3.1 L1 — a model type, not a hard-wired vendor

Add `BaseDocumentParser extends BaseModel` in `packages/AI/Core/src/generic/`, next to
`BaseReranker` and `BaseSpeechToText`, following their shape (`@RegisterClass(BaseDocumentParser,
'<DriverClass>')`, a protected `doParse`, a public `ParsePage` that validates, handles cancellation
and standardizes the response).

```typescript
export interface ParsePageParams {
    Image: Uint8Array;               // one rendered page, PNG
    MimeType: 'image/png' | 'image/jpeg';
    PageNumber: number;              // 1-based, for the result
    Signal?: AbortSignal;
    Options?: { IncludeBoundingBoxes?: boolean; IncludeClasses?: boolean };
}

export interface ParsedLayoutElement {
    Class: DocumentElementClass;     // normalized vocabulary, below
    VendorClass: string;             // the model's own label, kept for debugging
    Text: string;                    // markdown; tables as markdown tables
    BoundingBox?: { X: number; Y: number; Width: number; Height: number }; // 0..1, page-relative
}

export interface ParsePageResult {
    PageNumber: number;
    Elements: ParsedLayoutElement[];
    Markdown: string;                // elements joined in reading order
    Usage?: { InputTokens?: number; OutputTokens?: number; Milliseconds: number };
}

export type DocumentElementClass =
    | 'Title' | 'SectionHeader' | 'Text' | 'ListItem' | 'Table' | 'Picture' | 'Chart'
    | 'Caption' | 'Formula' | 'Footnote' | 'PageHeader' | 'PageFooter' | 'Other';
```

Each driver maps its own labels onto `DocumentElementClass`. Callers never see a vendor string except
in `VendorClass`. A driver that cannot locate elements (most vision LLMs) returns one `Text` element
per page with no box; callers must cope.

Metadata (`metadata/ai-model-types`, `ai-vendors`, `ai-models`, via `mj sync push` — never a SQL
insert): a **`Document Parser`** model type; models such as *Nemotron Parse 2.0* with vendor rows for
*NVIDIA* (hosted, `DriverClass: NvidiaNimDocumentParser`) and *Self-hosted / vLLM*
(`OpenAICompatibleDocumentParser`); an Ollama-served vision model with `OllamaDocumentParser`. Cost
tracking, priority and vendor fail-over then come from `AIEngine` for free.

**Design it twice — rejected alternative:** reuse `BaseLLM` with a vision prompt and parse its reply.
That works for the Ollama path, but it puts Nemotron's control-token protocol, its fixed NIM prompt
and its box format inside prompt templates, and it loses typed boxes and classes. A dedicated type
keeps the protocol in the driver. The Ollama driver may *internally* call the existing
`OllamaLLM` (which already sends images as base64) — that is an implementation detail.

### 3.2 L2 — drivers

| Driver | Package | Endpoint | Notes |
|---|---|---|---|
| `NvidiaNimDocumentParser` | new `@memberjunction/ai-nvidia` (or under an existing provider if one fits) | NVIDIA hosted API, or a self-hosted NIM at a configured base URL | Handle both `/v1/parse` and chat-completions; fixed prompt |
| `OpenAICompatibleDocumentParser` | `@memberjunction/ai-openai` or a small new package | vLLM serving Nemotron Parse | Sends the control-token prompt itself |
| `OllamaDocumentParser` | `@memberjunction/ai-ollama` | local Ollama | Vision/OCR model, markdown out, no boxes |

Drivers read endpoints and keys through the standard `AI_VENDOR_API_KEY__<DriverClass>` /
credential path — no new configuration mechanism. Every driver gets a parser test fed by **recorded
real responses** (§2 ⚠): the output format has already changed across v1.2 → 2.0 → 3.5.

### 3.3 L4 — page rasterization

Both consumers need "PDF bytes → PNG per page". Add `RenderPdfPages(bytes, { Dpi, MaxPages })` to
`@memberjunction/document-parsing` so it stays MJ-free and shared. Options to evaluate:
`pdfjs-dist` (already used by the PDF Extractor action) + `@napi-rs/canvas`, or Playwright (already an
optional peer of the content pipeline via `HeadlessPageRenderer`). Prefer the one with no browser;
make the heavy dependency optional and fail with a clear message when it is absent. Images pass
through (TIFF may need splitting into frames).

### 3.4 L3a — `DocumentLayoutExtractor` (content pipeline)

`@RegisterClass(BaseContentExtractor, 'DocumentLayout')` in
`packages/ContentPipeline/engine/src/extractors/`, `SupportedFileTypes = ['pdf','png','jpg','jpeg','tiff']`,
selected through the existing cascade (`ExtractorCascade.ts`): per item, run, source, content type or
file type. No new selection mechanism.

Behaviour:

1. **Text-layer first for PDFs (default `Mode: 'Fallback'`).** Run `ParsePdf`. If it yields
   meaningful text (threshold in options, e.g. chars per page), return what `PdfExtractor` would —
   zero model cost for born-digital PDFs. Otherwise rasterize and parse. `Mode: 'Always'` skips the
   text layer, for sources where layout matters more than cost.
2. **One block per section**, not per page: split at `Title`/`SectionHeader` elements, use the header
   as `ContentBlock.Title`, keep tables intact as markdown, **drop `PageHeader`/`PageFooter`**.
   Stable `Key` (`p{page}-s{n}`) so re-extraction matches existing child records.
3. **Keep the boxes** for citation highlighting: per block, page number + boxes in an extension
   (`DocumentLayout.regions`) or `Columns` if a column is warranted later. No schema change in phase 1.
4. **Respect the run.** Check `request.Signal` between pages, `ReportProgress` per page, page cap and
   concurrency from `request.Tuning` / `Options` (an extractor that needs a limit and finds none must
   refuse — see `ExtractRequest.Tuning`). A per-page failure is a `TransientStageError` for the item,
   not a silent empty page.
5. **Model selection** via `AIEngine` by model type `Document Parser`, overridable by
   `Options.ModelName` / vendor. Server-side, pass the run's `contextUser`.

**Images.** Fix the routing gap in `ExtractStage.detectAndRead`: before returning `NonText`, run the
cascade; if an extractor is selected that supports the image type, extract instead of routing to
multi-modal. Sources with no such extractor keep today's behaviour exactly. This is the only change
to existing pipeline code and needs its own tests (image + no extractor → NonText unchanged; image +
`DocumentLayout` selected → Read).

**Data egress.** A hosted driver sends tenant documents off-box. The extractor must be **opt-in per
source** (never the file-type default for PDF), and the plan's docs must say plainly which drivers
keep data local.

### 3.5 L3b — `Parse Document Layout` core action

A thin action in `packages/Actions/CoreActions/src/custom/files/` (actions are boundaries — it calls
the same L1/L4 code the extractor uses, never the extractor or another action).

- Inputs: `FileURL` *or* `FileID` (MJ Storage) *or* base64 `Content`; `Pages` (e.g. `1-5`);
  `Mode` (`Fallback`|`Always`); optional `ModelName`; `IncludeBoundingBoxes`.
- Outputs: `Markdown`, `Elements` (JSON, typed as above), `PageCount`, `UsedModel`, `UsedTextLayer`.
- Result codes: `SUCCESS`, `NO_PARSER_CONFIGURED`, `UNSUPPORTED_FILE_TYPE`, `PAGE_LIMIT_EXCEEDED`,
  `PARSER_ERROR`.
- Metadata in `metadata/actions/` (JSON, `primaryKey` from `uuidgen`, no `sync` block, no
  `Metadata_Sync.sql` — release work).
- The existing `PDF Extractor` action gains an optional `FallbackToLayoutParser` param that calls
  the same code when its text extraction comes back empty. Default off; no behaviour change.

## 4. Phases

| Phase | Delivers | Done when |
|---|---|---|
| 0 | Verify §2 ⚠ items; record real responses from at least Nemotron Parse (NIM or vLLM) and one Ollama model | Fixtures committed under the driver tests; license recorded here |
| 1 | L1 types + `BaseDocumentParser`, L4 rasterizer, one driver (`NvidiaNim` or `OpenAICompatible`) | Unit tests green on fixtures; a script parses a real scanned PDF end to end |
| 2 | `DocumentLayoutExtractor` + the `ExtractStage` image-routing change + metadata | A content source with `DocumentLayout` selected ingests a scanned PDF and a PNG into searchable chunks; born-digital PDFs still cost zero model calls |
| 3 | `Parse Document Layout` action + PDF Extractor fallback param | An agent can call it; integration test bundle covers success and `NO_PARSER_CONFIGURED` |
| 4 | `OllamaDocumentParser` (+ any other vendor) | Same extractor/action tests pass with the local driver, boxes absent |
| later | Citation highlighting in the artifact viewer from stored regions; structure-aware segmentation that reads element classes directly | Separate plan |

## 5. Tests

- **Driver parsers:** recorded responses → normalized `ParsePageResult`, per driver, per model version.
- **Extractor:** fake `BaseDocumentParser` (no network): fallback vs always; header/footer dropping;
  section splitting and stable keys; abort mid-document; page cap refusal; per-page failure surfaces.
- **ExtractStage:** the two image-routing cases in §3.4.
- **Action:** param validation and each result code with a fake parser.
- **Integration (local, with a model running):** one scanned PDF and one PNG through a real content
  source, per `guides/INTEGRATION_TESTING_QUICKSTART.md`.

## 6. Open questions

1. Nemotron Parse 2.0 or 3.5 for the first driver?
2. Rasterizer: pdfjs-dist + canvas, or Playwright?
3. Does a vendor package `@memberjunction/ai-nvidia` already make sense (other NVIDIA models later), or
   should the NIM driver live in an existing package?
4. Should `DocumentLayout` eventually become the default PDF extractor in `Fallback` mode once a
   *local* driver is configured, given it costs nothing for born-digital files?
5. Where do regions live long-term — extension data, a column on `MJ: Content Item Chunks`, or a child
   entity — once the artifact viewer needs them?

## 7. Key files

- `packages/DocumentParsing/src/parse.ts` — current parsers; home of the rasterizer
- `packages/ContentPipeline/base/src/extract/BaseContentExtractor.ts` — `ExtractRequest`, `ContentBlock`
- `packages/ContentPipeline/engine/src/extractors/DocumentExtractor.ts` — `PdfExtractor` (empty on scans)
- `packages/ContentPipeline/engine/src/ExtractorCascade.ts` — extractor selection
- `packages/ContentPipeline/engine/src/stages/ExtractStage.ts` — non-text routing (`detectAndRead`)
- `packages/AI/Core/src/generic/baseReranker.ts`, `baseSpeechToText.ts` — model-type pattern to copy
- `packages/AI/Providers/Ollama/src/models/ollama-llm.ts` — existing image handling
- `packages/Actions/CoreActions/src/custom/files/pdf-extractor.action.ts` — action to extend
- `guides/CONTENT_PIPELINE_GUIDE.md`, `guides/CONTENT_SEGMENTATION_GUIDE.md`
