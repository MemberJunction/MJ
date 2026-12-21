# Ready-to-File Follow-Up Issue Drafts (MJ #6995)

Per [MemberJunction/MJ#6995](https://github.com/MemberJunction/MJ/issues/6995) and [`recommendation.md`](./recommendation.md), these two follow-up issues are ready to be filed on `MemberJunction/MJ` once the recommendation is approved in PR review.

---

## Draft Issue 1: Adopt `defuddle` + `linkedom` in `WebPageContentAction` (`TransformHtml`)

- **Suggested Title:** `feat(core-actions): use defuddle + linkedom for selector-free main-content extraction in WebPageContentAction`
- **Labels:** `enhancement`, `actions`
- **References:** Follow-up to #6995

### Problem
When `ExtractMainContent: true` is passed to `WebPageContentAction` (`packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`), `extractMainContent()` strips a fixed tag list and returns the first matching CSS selector (`main, article, [role="main"], .content, #content, .post, .article`) or falls back to `<body>`. On the 28 non-semantic pages in the #6995 bake-off, boilerplate rejection drops to `60.7%` (`0.5833` Probe F1), `extractHtmlMetadata()` resolves `0%` author/date/siteName, and `TransformHtml` constructs multiple `JSDOM` trees per call.

### Proposed Implementation
1. Add `defuddle` (`>= 0.19.1`, e.g. `^0.19.13` — required to stay past site-extractor XSS advisories [`CVE-2026-61824`](https://osv.dev/vulnerability/CVE-2026-61824) fixed in `0.19.1` and `CVE-2026-30830` below `0.9.0`) and `linkedom` to `packages/Actions/CoreActions/package.json`.
2. Pass optional `Url?: string` into `HtmlTransformOptions` from `WebPageContentAction.processHtml()`.
3. Inside `TransformHtml()` (already isolated inside `WebContentWorkerHost` per #5510):
   - When `ExtractMainContent: true`, parse once with `linkedom` (with the verified fragment/URL/`styleSheets`/`getComputedStyle` shims) and run synchronous `new Defuddle(document, { url }).parse()`.
   - If `defuddle` throws, returns empty HTML, or returns `< 100` trimmed chars on a non-trivial body, fall back to the existing selector cascade (`main`, `article`, ..., `body.innerHTML`).
   - Feed extracted HTML through existing `GetTurndown()` (default `'markdown'`) or `HtmlToText()` (`'text'`). Note in code/docs that when `OutputType` is `'html'`, `defuddle`'s returned HTML is still untrusted and must not be rendered unsanitized in a browser.
   - When `IncludeMetadata: true` and `ExtractMainContent: true`, preserve all raw `<title>`/`<meta>`/`canonical` keys and add normalized `author`, `published` (`date`), `siteName`, and `description` (preferring structured `<meta>`/OG/JSON-LD over `defuddle` heuristics; never fabricating dates). Leave `ExtractMainContent: false` output shape unchanged.
4. Decide default policy on `WebPageContentAction` (`web-page-content.action.ts:90`, documented at `:66`): default `ExtractMainContent` to `false` for backward compatibility with non-agent callers expecting full-page output while opting `SummarizeContentAction` (`packages/Actions/CoreActions/src/custom/ai/summarize-content.action.ts:189-193`) into `ExtractMainContent: true` — or flip the action default to `true` for agent-first ergonomics (`web-content-transforms.test.ts:20-21` hard-codes `ExtractMainContent: false`, so existing unit tests are unaffected either way).

### Acceptance Criteria
- Unit tests cover semantic pages, non-semantic pages, `< 100`-char selector fallback, metadata backward compatibility (`ExtractMainContent: false`), and normalized author/date/siteName (`ExtractMainContent: true`).
- `WebContentWorkerHost` worker-thread isolation remains intact; zero network calls inside `defuddle`.
- Benchmark confirms worker-thread p95 latency stays well below the #5510 stall budget (`~375 ms` p95 on `linkedom` vs `~2,270 ms` on `jsdom`).

---

## Draft Issue 2: Add opt-in `'AutoHtml'` `BaseContentCleaner` using synchronous `defuddle` + `linkedom`

- **Suggested Title:** `feat(ai-segmentation): add opt-in 'AutoHtml' selector-free HTML content cleaner (defuddle + linkedom)`
- **Labels:** `enhancement`, `ai`, `content-pipeline`
- **References:** Follow-up to #6995

### Problem
`HtmlContentCleaner` (`Key = 'Html'`) works well for curated sources with `IncludeSelectors` / `ExcludeSelectors`, but on untuned sources without `<main>`/`<article>` landmarks its boilerplate rejection drops to `51.8%` (`0.5595` Probe F1), repeating navigation/cookie chrome across chunks and vectors.

### Proposed Implementation
1. Add `defuddle` (`>= 0.19.1`, e.g. `^0.19.13` — past `CVE-2026-61824` and `CVE-2026-30830`) and `linkedom` (never `jsdom`) to `packages/AI/Segmentation/package.json`. *(Keeping the small ~25-line `linkedom` shim + `Defuddle` helper local avoids introducing a new published package, since `@memberjunction/core-actions` does not depend on `@memberjunction/ai-segmentation`.)*
2. Add optional `URL?: string` to `ContentCleaningParams` in `packages/AI/Segmentation/src/generic/BaseContentCleaner.ts` (preserving the synchronous `CleanCore(params): string` contract with zero breaking changes).
3. Implement `AutoHtmlContentCleaner extends BaseContentCleaner` registered with `@RegisterClass(BaseContentCleaner, 'AutoHtml')`, exported from `packages/AI/Segmentation/src/index.ts`:
   - Parse HTML with `linkedom` (with fragment/URL/`styleSheets`/`getComputedStyle` shims) and run synchronous `new Defuddle(document, { url }).parse()`.
   - Fall back to `HtmlContentCleaner` defaults if `defuddle` returns empty or `< 100` trimmed chars on a non-trivial body.
   - Normalize extracted HTML to block-separated plain text preserving `\n\n` paragraph breaks for `StructuralTextSegmenter` / `AdaptiveBoundarySegmenter`.
4. In `packages/ContentPipeline/engine/src/stages/SegmentStage.ts`, forward the item's URL (from `record.Identity.EphemeralID`, per `WorkingRecordHydrator.ts:103`) into `ContentCleaningParams.URL`.
5. Keep `'Html'` (`HtmlContentCleaner`) unchanged; document opt-in rollout via `CleanerKey = 'AutoHtml'` and targeted re-segmentation (`SegmentationStatus = 'Pending'`) without re-fetching (`HtmlExtractor` retains raw HTML).
6. Regenerate the `ServerBootstrap` class-registration manifest so `'AutoHtml'` is registered (`ServerBootstrapLite` does not include `@memberjunction/ai-segmentation`).

### Acceptance Criteria
- `BaseContentCleaner.CleanCore()` remains synchronous; all existing `HtmlContentCleaner` tests pass unchanged.
- Unit tests cover `'AutoHtml'` on semantic pages, non-semantic pages, fragments, fallback path, and `ClassFactory` resolution.
- `pnpm run check:guards` and `pnpm run check:standards` pass cleanly.
