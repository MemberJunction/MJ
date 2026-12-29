---
"@memberjunction/core-actions": patch
"@memberjunction/ai-segmentation": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/server-bootstrap": patch
---

Adopt synchronous `defuddle` (`^0.19.13`) backed by `linkedom` (`^0.18.15`) for selector-free HTML main-content extraction (#7825, #7826):

- **`@memberjunction/core-actions`**: Update `TransformHtml` to run synchronous `new Defuddle(document, { url, useAsync: false }).parse()` on `linkedom` when `ExtractMainContent: true`, falling back to the legacy selector cascade when output is empty or under 100 trimmed characters on a non-trivial body; preserve all raw `<title>`/`<meta>`/`canonical` metadata keys and layer normalized `author`, `published`, `siteName`, and `description` (preferring structured `<meta>`/OpenGraph/JSON-LD) while keeping `ExtractMainContent: false` output unchanged; pass `Url` from `WebPageContentAction.processHtml()`; opt `SummarizeContentAction` into `ExtractMainContent: true`.
- **`@memberjunction/ai-segmentation`**: Add optional `URL?: string` to `ContentCleaningParams` (keeping `BaseContentCleaner.CleanCore()` 100% synchronous) and register opt-in `AutoHtmlContentCleaner` (`'AutoHtml'`) using synchronous `defuddle` + `linkedom` with fallback to `HtmlContentCleaner`.
- **`@memberjunction/content-pipeline`**: Forward the item's HTTP(S) `record.Identity.EphemeralID` into `ContentCleaningParams.URL` in `SegmentStage.clean()`.
- **`@memberjunction/server-bootstrap`**: Regenerate `mj-class-registrations.ts` so `AutoHtmlContentCleaner` is registered for `ClassFactory` resolution.
