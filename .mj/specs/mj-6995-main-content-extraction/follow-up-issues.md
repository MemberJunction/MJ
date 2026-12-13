# Follow-Up Implementation Issues (MJ #6995)

> Based on the empirical findings in [`recommendation.md`](./recommendation.md), MemberJunction is **adopting `defuddle` (`defuddle/node`, `useAsync: false`) backed by `linkedom`** for both integration points. Below are two complete, ready-to-file GitHub issue drafts covering the two target subsystems.

---

## Issue 1: Upgrade `Get Web Page Content` (`Web Page Content` / `__WebPageContent`) HTML Extraction to `defuddle` + `linkedom`

**Suggested Title:** `feat(core-actions): replace naive main-content selectors in Get Web Page Content with defuddle + linkedom`  
**Suggested Labels:** `enhancement`, `actions`, `ai`, `performance`  
**Related Issues:** `#6995`, `#5510`

### Summary

Replace the brittle CSS selector list in `extractMainContent()` inside `packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts` with `defuddle` (`defuddle/node`, `useAsync: false`) backed by `linkedom`, retaining the existing selector/body cascade as a fallback when `defuddle` returns empty or trivially short output. Also consolidate redundant `JSDOM` parses inside `TransformHtml()` onto a single `linkedom` parse while preserving `WebContentWorkerHost` worker-thread isolation (`#5510`).

### Background & Evidence

In the MJ #6995 70-page benchmark corpus (`.mj/specs/mj-6995-main-content-extraction/`):

- The current `WebPageContentAction` logic (`mj-action-baseline`) scored **`0.8286` overall Probe F1** (`0.8357` boilerplate rejection) and collapsed to **`0.5833` Probe F1** (`0.6071` boilerplate rejection) across the 28 corpus pages lacking `<main>` or `<article>` landmarks—emitting **`3.15×`** more characters than `trafilatura-standard` and falling into inner-selector traps (e.g., matching a `466`-character `.content` synopsis box on `docs-git-commit` with `0.0000` recall).
- **`defuddle` + `linkedom`** achieved the highest overall Probe F1 (**`0.9333`**), **`0.8929` Probe F1 on non-semantic pages** (`+30.96 pp` over the baseline), **`0%` failure rate (`70/70`)**, and **`100%` `title` and `siteName` resolution**.
- Running `defuddle` on `linkedom` instead of `jsdom` yields identical quality (`0.9333` vs `0.9333` Probe F1) while cutting mean latency **4.72×** (`422.82 ms` → `89.55 ms`, `52.22 ms` p50, `274.35 ms` p95, `717.30 ms` max vs `6,238.20 ms` max on `jsdom`), keeping worker-thread execution safely within `#5510` latency budgets.

### Scope & Technical Requirements

1. **Dependencies (`packages/Actions/CoreActions/package.json`)**:
   - Declare `"defuddle": "^0.19.13"` and `"linkedom": "^0.18.15"` in `packages/Actions/CoreActions/package.json` and run `pnpm install` at the repository root.
2. **Thread URL Context into `TransformHtml()`**:
   - Add optional `Url?: string` to `HtmlTransformOptions` in `packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`.
   - Pass the fetched `url` from `WebPageContentAction.processHtml()` (`web-page-content.action.ts`) into `HtmlTransformOptions`.
3. **Replace `extractMainContent()` with `defuddle` + `linkedom` + Fallback**:
   - Parse HTML with `linkedom`'s `parseHTML` (wrapping fragments missing `<html` in a `<!DOCTYPE html><html><head></head><body>...</body></html>` envelope, configuring `doc.URL` / `doc.baseURI` / `doc.documentURI`, and polyfilling `doc.styleSheets = []` and `doc.defaultView.getComputedStyle` as verified in `.mj/specs/mj-6995-main-content-extraction/harness/adapters/js-candidates.mjs`).
   - Run `Defuddle(document, pageUrl, { useAsync: false })` — **must keep `useAsync: false`** so `defuddle` performs zero secondary network fetches outside `SafeFetch` SSRF protections.
   - If `defuddle` throws, returns empty HTML/text, or yields trivially short text (`< 100` trimmed chars when the underlying body holds substantial text), fall back cleanly to the existing selector cascade (`main`, `article`, `[role="main"]`, `.content`, `#content`, `.post`, `.article` → `body.innerHTML`).
   - Convert extracted main-content HTML to Markdown using `GetTurndown()` so the existing `headingStyle: 'atx'`, `codeBlockStyle: 'fenced'`, and `emDelimiter: '*'` formatting contract is preserved.
4. **Consolidate DOM Parsing & Enrich Metadata**:
   - Reuse the `linkedom` document across `extractHtmlMetadata()`, `HtmlToText()`, and `extractStructure()` rather than instantiating multiple `JSDOM` instances per `TransformHtml()` call.
   - Preserve all existing raw `<title>`, `<meta>`, and `link[rel="canonical"]` properties on `result.metadata`, while backfilling normalized `siteName`, `author`, `publishedDate` (without fabricating `2000-01-01` placeholders), and `description` from `defuddle` when structured tags omit them (guarding against CLI-flag false positives such as leading `--`).
5. **Worker Thread Compatibility (`#5510`)**:
   - Keep `web-content-transforms.ts` free of `@memberjunction/*` runtime imports other than `@memberjunction/document-parsing` so `WebContentWorker.ts` continues running off the MJAPI event loop.
   - If `TransformHtml()` becomes `async`, update `HandleWebContentRequest()` (`WebContentWorkerHandler.ts`) and `WebPageContentAction.processHtml()` (`web-page-content.action.ts`) to `await TransformHtml(...)` (matching `await TransformPdf(...)`).
6. **Schema, Migrations & Metadata Sync**:
   - **No SQL Server (`migrations/`) or PostgreSQL (`migrations-pg/`) migrations, `mj codegen` runs, or `metadata/` entity changes are required.** `TransformHtml()` emits an unstructured JSON `metadata` payload and existing action parameters (`URL`, `ContentType`, `ExtractMainContent`, `IncludeMetadata`, `MaxContentLength`) stay unchanged.

### Acceptance Criteria

- [ ] `TransformHtml()` with `ExtractMainContent: true` uses `defuddle` (`useAsync: false`) on `linkedom` and removes navigation/footer/sidebar boilerplate on both semantic and non-semantic HTML pages.
- [ ] Empty or failed `defuddle` extractions fall back automatically to the legacy selector/body cascade without throwing.
- [ ] `WebContentWorkerHost` worker-thread execution and `MJ_WEB_CONTENT_IN_PROCESS=true` fallback both pass end-to-end.
- [ ] `result.metadata` preserves backward compatibility for existing keys (`title`, `description`, `og:*`, `canonical`) while enriching `siteName`, `author`, and `date` when available.
- [ ] `packages/Actions/CoreActions/src/__tests__/web-content-transforms.test.ts` and `web-content-worker-handler.test.ts` cover semantic pages, non-semantic `<div>`/`<table>` pages, fragment inputs, fallback on empty `defuddle` output, and metadata enrichment.
- [ ] Package README (`packages/Actions/CoreActions/src/custom/web/docs/content-extraction-and-workers.md`) and changeset (`.changeset/*.md`) are updated; `pnpm build`, `pnpm test`, `npm run check:esm`, `npm run check:guards`, and `npm run check:standards` pass.

---

## Issue 2: Add Keyed Selector-Free `AutoHtmlContentCleaner` (`BaseContentCleaner`) in `@memberjunction/ai-segmentation`

**Suggested Title:** `feat(ai-segmentation): add keyed selector-free AutoHtmlContentCleaner (defuddle + linkedom) for untuned HTML sources`  
**Suggested Labels:** `enhancement`, `ai`, `rag`, `content-pipeline`  
**Related Issues:** `#6995`

### Summary

Implement a new `@RegisterClass(BaseContentCleaner, 'AutoHtml')` cleaner in `packages/AI/Segmentation` powered by `defuddle` (`useAsync: false`) + `linkedom`, preserving the existing `cheerio`-based `HtmlContentCleaner` (`Key = 'Html'`) for sources with explicit `IncludeSelectors` / `ExcludeSelectors` configuration and documenting the `SegmentStage` opt-in rollout and re-segmentation invalidation workflow.

### Background & Evidence

In the MJ #6995 70-page benchmark corpus (`.mj/specs/mj-6995-main-content-extraction/`):

- The current `HtmlContentCleaner` baseline (`mj-html-cleaner-baseline`, default `cheerio` exclusions with no `IncludeSelectors`) scored **`0.7524` overall Probe F1** (`0.7143` boilerplate rejection) and dropped to **`0.5595` Probe F1** (`0.5179` boilerplate rejection) on non-semantic pages without `<main>`/`<article>` landmarks, emitting **`2.41×`** excess characters relative to `trafilatura-standard`.
- Navigation chrome and cookie banners that survive cleaning are embedded across every crawled page, creating repeated boilerplate vectors that crowd out real retrieval answers.
- **`defuddle` + `linkedom`** raised Probe F1 to **`0.9333` overall** (`0.9643` boilerplate rejection) and **`0.8929` on non-semantic pages** (`+33.34 pp`), with `0%` failures across all 70 pages and a compact `13.4 MB` pure-JS transitive footprint (`linkedom` uses `14` packages / `8,932 KB` vs `jsdom`'s `39` packages / `16,604 KB`).

### Scope & Technical Requirements

1. **Dependencies (`packages/AI/Segmentation/package.json`)**:
   - Declare `"defuddle": "^0.19.13"` and `"linkedom": "^0.18.15"` in `packages/AI/Segmentation/package.json` and run `pnpm install` at the repository root.
   - Keep `cheerio` in `HtmlContentCleaner.ts` (`Key = 'Html'`) and do **not** add `jsdom`.
2. **Preserve Synchronous `BaseContentCleaner.CleanCore()` Contract**:
   - `BaseContentCleaner.CleanCore(params): string` and `BaseContentCleaner.Clean(params): ContentCleaningResult` MUST remain synchronous so existing direct callers and registered subclasses do not break.
   - Verify whether `defuddle` provides a synchronous `parse()` entrypoint usable directly inside `CleanCore()`. If the packaged ESM/Node entrypoint requires a `Promise`, keep `CleanCore()` synchronous (throwing or delegating only when called synchronously if needed, or wrapping the core synchronous class) and add a **non-breaking additive** `protected CleanCoreAsync?(params): Promise<string>` / `public async CleanAsync(params): Promise<ContentCleaningResult>` on `BaseContentCleaner` (defaulting to `Promise.resolve(this.Clean(params))`) and `await cleaner.CleanAsync(...)` inside `SegmentStage.clean()` (`packages/ContentPipeline/engine/src/stages/SegmentStage.ts`).
   - Add optional `URL?: string` to `ContentCleaningParams` (`BaseContentCleaner.ts`) and forward the item's `URL` from `SegmentStage` so `defuddle` resolves domain attribution and relative links cleanly.
3. **Implement `AutoHtmlContentCleaner` (`Key = 'AutoHtml'`)**:
   - Create `packages/AI/Segmentation/src/generic/AutoHtmlContentCleaner.ts` decorated with `@RegisterClass(BaseContentCleaner, AUTO_HTML_CONTENT_CLEANER_KEY)` (`'AutoHtml'`).
   - Parse HTML via `linkedom` with fragment wrapping (`<!DOCTYPE html><html><head></head><body>...</body></html>`), URL property setup (`URL`, `baseURI`, `documentURI`), and `styleSheets`/`getComputedStyle` stubs; execute `defuddle` with `useAsync: false` (zero network access).
   - Convert extracted main-content HTML to plain text preserving `\n\n` block boundaries between `<p>`, `<div>`, `<section>`, `<article>`, `<li>`, `<tr>`, `<h1>`–`<h6>`, `<blockquote>`, `<pre>`, and `\n` for `<br>`, matching `HtmlContentCleaner`'s paragraph-break contract for `StructuralTextSegmenter` and `AdaptiveBoundarySegmenter`.
   - Support optional `HtmlContentCleaningOptions` (`ExcludeSelectors`, `IncludeImageAltText`, `MaxLength`, `NormalizeWhitespace`) and preserve `BaseContentCleaner`'s fail-safe fallback (returning cleaned-fallback/original content with a warning if extraction empties the document, never throwing for content-shaped issues).
   - Export from `packages/AI/Segmentation/src/index.ts` and ensure `LoadContentSegmenters()` retains the class against bundler tree-shaking (plus regenerate server bootstrap manifests if required by `check:standards`).
4. **Rollout & Chunk/Embedding Invalidation Policy (`ContentPipeline`)**:
   - Keep `SuggestCleanerKey('text/html')` returning `'Html'` initially so existing tuned/untuned sources suffer zero unexpected chunk churn until opted in via `CleanerKey = 'AutoHtml'` or `Cleaners: { "html": "AutoHtml", "htm": "AutoHtml", "xhtml": "AutoHtml" }` on a Content Source, Content Type, or Run configuration (no schema migration required).
   - Document in `guides/CONTENT_SEGMENTATION_GUIDE.md` and `packages/AI/Segmentation/README.md` that switching a Content Source from `'Html'` to `'AutoHtml'` does **not** alter `MJ: Content Items.Checksum` (which hashes raw HTML stored by `HtmlExtractor`), so existing items require setting `SegmentationStatus = 'Pending'` (and optionally `TaggingStatus = 'Pending'`) to re-segment and trigger `PipelineProcessor.supersededChunks()` + `DeleteStage` vector cleanup.
5. **Schema, Migrations & Metadata Sync**:
   - **No additive SQL Server (`migrations/`) or PostgreSQL (`migrations-pg/`) migrations or `mj codegen` entity updates are required.** `AutoHtmlContentCleaner` reuses existing configuration JSON fields (`CleanerKey`, `Cleaners`) on `MJ: Content Sources`, `MJ: Content Types`, and `MJ: Content Runs`, and `SegmentStage` emits `Segment.cleanerKey` via existing `Pipeline` extensions (`WorkingRecord`). Only declarative `metadata/` updates would be needed if an explicit UI preset or default content-type record is later added.

### Acceptance Criteria

- [ ] `BaseContentCleaner.Resolve('AutoHtml')` resolves `AutoHtmlContentCleaner` and `LoadContentSegmenters()` prevents tree-shaking.
- [ ] `BaseContentCleaner.Clean()` / `CleanCore()` synchronous contract remains 100% backward-compatible for all existing cleaners and callers.
- [ ] `AutoHtmlContentCleaner` strips navigation, sidebars, cookie banners, and footers on both semantic and non-semantic HTML snapshots while preserving `\n\n` paragraph breaks and falling back safely on empty/malformed HTML.
- [ ] `SegmentStage` forwards item `URL` into `ContentCleaningParams` and works seamlessly when `CleanerKey: 'AutoHtml'` or `Cleaners: { html: 'AutoHtml' }` is configured.
- [ ] Unit tests in `packages/AI/Segmentation/src/__tests__/ContentCleaners.test.ts`, `SegmentationResolver.test.ts`, and `packages/ContentPipeline/engine/src/__tests__/SegmentCleaning.test.ts` cover registration, non-semantic boilerplate removal, paragraph boundary preservation, empty/invalid fallback, and `SegmentStage` cleaner resolution.
- [ ] `packages/AI/Segmentation/README.md`, `guides/CONTENT_SEGMENTATION_GUIDE.md`, and `.changeset/*.md` are updated; `pnpm build`, `pnpm test`, `npm run check:esm`, `npm run check:guards`, and `npm run check:standards` pass.
