# Architectural Recommendation: Selector-Free Main-Content Extraction (MJ #6995)

> **Decision:** **Adopt `defuddle` (synchronous `new Defuddle(document, { url }).parse()`) backed by `linkedom`** as MemberJunction's selector-free JavaScript main-content extractor across both `WebPageContentAction` (keeping the existing selector list as fallback) and `@memberjunction/ai-segmentation` (as a new opt-in keyed cleaner `'AutoHtml'`, keeping `HtmlContentCleaner` `'Html'` unchanged for selector-tuned sources). **Reject** adding a Python `trafilatura` sidecar and **reject** keeping the selector-only status quo.

---

## 1. Executive Decision & Hypothesis Evaluation

### 1.1 Decision Summary

| Option Evaluated | Decision | Evidence Grounded in 70-Page Bake-Off |
|---|---|---|
| **`defuddle` (sync) + `linkedom`** | **ADOPT** | **Comparable to Python `trafilatura-standard` overall (ties on Probe F1 at `0.9333` vs `0.9333`)** with `0%` failures (`70/70`), `+30.96 pp` Probe F1 over `mj-action-baseline` on non-semantic pages (`0.8929` vs `0.5833`), `+33.34 pp` over `mj-html-cleaner-baseline` (`0.8929` vs `0.5595`), `0.9762` on `forums` (vs `trafilatura-standard`'s `0.8572`), `100%` `title` and `siteName` resolution, **synchronous `parse()` compatibility with `BaseContentCleaner.CleanCore(): string`**, and **5.0× faster mean / 6.1× faster p95** than `defuddle-jsdom` (`75.5 ms` / `374.5 ms` vs `376.1 ms` / `2,270.3 ms`). *(On `no_landmark`, `trafilatura-standard` is slightly ahead at `0.9048` vs `0.8929` F1 and `0.9643` vs `0.9286` boilerplate rejection — 1–2 probes across 28 pages.)* |
| **`@mozilla/readability` + `linkedom`** | **SECONDARY REFERENCE** | Fastest selector-free JS extractor (`21.6 ms` mean, `8.2 ms` p50, `91.4 ms` p95) and highest `authorMatchRate` (`76.67%`), but trails `defuddle` by `-8.81 pp` overall Probe F1 (`0.8452` vs `0.9333`; `0.8595` on `jsdom`) with `5` total-recall collapses (`mustKeepRecall === 0`). |
| **Python `trafilatura` sidecar (`2.4.0`)** | **REJECT** | With upstream's real default `include_comments=True`, `trafilatura-standard` is strong (`0.9333` Probe F1, `70/70` OK, `52.5 ms` mean, `0.8500` metadata completeness; `precision` mode `0.9191`, `70/70` OK; slightly ahead on `no_landmark` at `0.9048` vs `0.8929`). However, because in-process `defuddle` + `linkedom` is **comparable overall (`0.9333` vs `0.9333`)**, adding Python 3.10+ + a `~36 MB` virtualenv + a sidecar process to [`docker/MJAPI/Dockerfile`](../../docker/MJAPI/Dockerfile) and breaking `BaseContentCleaner.CleanCore()`'s synchronous contract is not justified. |
| **Change nothing (current baselines)** | **REJECT** | Both baselines suffer severe boilerplate leakage on the 28 pages without `<main>`/`<article>` (`mj-action-baseline`: `0.6071` BP rejection / `0.5833` Probe F1; `mj-html-cleaner-baseline`: `0.5179` BP rejection / `0.5595` Probe F1), emit `1.93×` / `1.45×` the characters of `trafilatura-standard`, and resolve `0%` author / `0%` publication date (`mj-action-baseline` captures raw `<title>`/`<meta>`/`canonical` only). |

### 1.2 Secondary Alternatives

- **`@postlight/parser`**: Rejected without benchmarking — unmaintained upstream (last npm release `2.2.3` in October 2022) and relies on hand-authored domain extractors.
- **`trafilatura` npm (`napi-rs` native bindings)**: Rejected — Issue #6995 noted this was worth investigating only if pure-JS Readability and Defuddle fell short. Because pure-JS `defuddle` + `linkedom` is comparable to `trafilatura-standard` on Probe F1 (`0.9333`), a single-maintainer native N-API binding adds cross-platform build risk for no practical quality gain.

---

## 2. Quantitative Bake-Off Results (70 Pages × 9 Extractors = 630 Runs)

All numbers below come verbatim from [`results/summary-by-extractor.csv`](./results/summary-by-extractor.csv) and [`results/summary-by-category.csv`](./results/summary-by-category.csv), generated directly by `harness/run-bakeoff.mjs` with a 2-page JIT warm-up, `trafilatura` default `include_comments=True`, and faithful `extractHtmlMetadata()` behavior in `mj-action-baseline`.

### 2.1 Overall & Landmark-Segmented Comparison

| Extractor | Segment | OK / Total | Must-Keep Recall | BP Rejection | Probe F1 | Token F1 vs Ref | Char Ratio vs Ref | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) | Mean DOM Parse (ms) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `mj-action-baseline` *(text path)* | `overall` | 70 / 70 | 0.9857 | 0.8357 | 0.8286 | 0.8395 | 1.9301 | 60.53 | 23.75 | 367.58 | 589.72 | 49.30 |
| `mj-html-cleaner-baseline` | `overall` | 70 / 70 | **0.9929** | 0.7143 | 0.7524 | 0.8328 | 1.4482 | **10.42** | **4.72** | **49.31** | **106.75** | 6.79 |
| `readability-jsdom` | `overall` | 70 / 70 | 0.8714 | 0.9357 | 0.8595 | 0.8349 | 1.0411 | 79.80 | 28.52 | 363.08 | 441.13 | 31.07 |
| `readability-linkedom` | `overall` | 70 / 70 | 0.8571 | 0.9357 | 0.8452 | 0.8264 | 1.0765 | 21.60 | 8.16 | 91.45 | 130.66 | 5.02 |
| `defuddle` *(async `defuddle/node` + `linkedom`)* | `overall` | 70 / 70 | 0.9500 | 0.9643 | **0.9333** | **0.8833** | 1.1106 | 85.50 | 33.34 | 399.28 | 803.78 | 5.26 |
| **`defuddle-sync-linkedom`** *(sync `parse()`)* | `overall` | 70 / 70 | 0.9500 | 0.9643 | **0.9333** | **0.8833** | 1.1106 | 75.49 | 30.60 | 374.55 | 500.33 | **4.65** |
| `defuddle-jsdom` | `overall` | 70 / 70 | 0.9500 | 0.9643 | **0.9333** | 0.8833 | 1.1107 | 376.12 | 120.02 | 2,270.33 | 4,475.44 | 31.68 |
| `trafilatura-standard` *(`include_comments=True`)* | `overall` | 70 / 70 | 0.9286 | **0.9786** | **0.9333** | 1.0000 | 1.0000 | 52.46 | 15.05 | 215.61 | 997.91 | 0.00 |
| `trafilatura-precision` *(`include_comments=True`)* | `overall` | 70 / 70 | 0.9143 | **0.9786** | 0.9191 | 0.9306 | 0.9111 | 39.30 | 14.41 | 159.70 | 360.74 | 0.00 |
| `mj-action-baseline` | `no_landmark` (28) | 28 / 28 | 0.9643 | 0.6071 | 0.5833 | 0.8163 | 2.2424 | 81.61 | 16.27 | 422.96 | 589.72 | 61.56 |
| `mj-html-cleaner-baseline` | `no_landmark` (28) | 28 / 28 | **0.9821** | 0.5179 | 0.5595 | 0.8643 | 1.4219 | **13.46** | **2.48** | **80.06** | **106.75** | 8.12 |
| `readability-linkedom` | `no_landmark` (28) | 28 / 28 | 0.9107 | 0.9107 | 0.8691 | 0.8633 | 1.1597 | 29.91 | 6.13 | 110.33 | 130.66 | 6.18 |
| **`defuddle-sync-linkedom`** | `no_landmark` (28) | 28 / 28 | 0.9286 | 0.9286 | 0.8929 | **0.9151** | 1.1522 | 87.49 | 20.52 | 454.44 | 490.84 | **5.36** |
| `trafilatura-standard` | `no_landmark` (28) | 28 / 28 | 0.8929 | **0.9643** | **0.9048** | 1.0000 | 1.0000 | 54.08 | 11.08 | 215.61 | 526.96 | 0.00 |
| `mj-action-baseline` | `semantic_landmark` (42) | 42 / 42 | **1.0000** | **0.9881** | **0.9921** | 0.8550 | 1.7219 | 46.48 | 24.11 | 104.99 | 530.07 | 41.13 |
| `mj-html-cleaner-baseline` | `semantic_landmark` (42) | 42 / 42 | **1.0000** | 0.8452 | 0.8810 | 0.8117 | 1.4657 | **8.40** | **5.12** | **16.93** | **49.31** | 5.90 |
| **`defuddle-sync-linkedom`** | `semantic_landmark` (42) | 42 / 42 | 0.9643 | **0.9881** | 0.9603 | **0.8622** | 1.0829 | 67.49 | 40.16 | 220.62 | 500.33 | **4.18** |
| `trafilatura-standard` | `semantic_landmark` (42) | 42 / 42 | 0.9524 | **0.9881** | 0.9524 | 1.0000 | 1.0000 | 51.38 | 15.19 | 60.63 | 997.91 | 0.00 |

### 2.2 Category Breakdown (Probe F1, 14 Pages per Category)

| Extractor | Association | News | Documentation | Forums | Product |
|---|---:|---:|---:|---:|---:|
| `mj-action-baseline` | 0.9286 | **1.0000** | 0.7857 | 0.6429 | 0.7857 |
| `mj-html-cleaner-baseline` | 0.6667 | 0.9286 | 0.6905 | 0.6905 | 0.7857 |
| `readability-jsdom` | 0.8810 | 0.9286 | 0.8810 | 0.8333 | 0.7738 |
| `readability-linkedom` | 0.8810 | 0.9286 | 0.8810 | 0.7619 | 0.7738 |
| **`defuddle-sync-linkedom`** | 0.9048 | **1.0000** | **1.0000** | **0.9762** | 0.7857 |
| `trafilatura-standard` | **0.9762** | **1.0000** | **1.0000** | 0.8572 | **0.8333** |
| `trafilatura-precision` | **0.9762** | **1.0000** | **1.0000** | 0.8333 | 0.7857 |

*(Methodological note: Each page's Probe F1 is computed from 2 must-keep phrases and 1–2 boilerplate phrases, so 1–2 percentage point gaps overall or on 14-page categories correspond to one or two probes. An earlier draft inadvertently passed `include_comments=False` to `trafilatura`, dropping `trafilatura-standard` to `0.5238` on `forums` and causing 5 empty outputs in `precision` mode. Re-running with Trafilatura's real default `include_comments=True` restores 70/70 success for both Trafilatura modes and shows `defuddle-sync-linkedom` and `trafilatura-standard` comparable overall (`0.9333` vs `0.9333`), with `trafilatura-standard` slightly ahead on `no_landmark` (`0.9048` vs `0.8929`) and `association`/`product`, and `defuddle` ahead on `forums`.)*

### 2.3 Metadata Resolution & Match Rates (All 70 Pages)

| Extractor | `title` Res | `title` Match | `author` Res | `author` Match | `date` Res | `date` Match | `siteName` Res | Expected Completeness |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `mj-action-baseline` *(faithful `extractHtmlMetadata`)* | **100.00%** | **98.57%** | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.6524 |
| `mj-html-cleaner-baseline` | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.0000 |
| `readability-jsdom` | **100.00%** | **98.57%** | **47.14%** | **76.67%** | 25.71% | 34.38% | 58.57% | 0.8333 |
| `readability-linkedom` | 98.57% | 97.14% | **47.14%** | **76.67%** | 25.71% | 34.38% | 58.57% | 0.8191 |
| **`defuddle-sync-linkedom`** | **100.00%** | 94.29% | 37.14% | 73.33% | 38.57% | 50.00% | **100.00%** | 0.8405 |
| `trafilatura-standard` | **100.00%** | 95.71% | 40.00% | 70.00% | **95.71%** | **65.63%** | **100.00%** | **0.8500** |

*(Methodological caveat: `mj-action-baseline` mirrors the `'text'` (`HtmlToText`) path in `web-content-transforms.ts` rather than the default `'markdown'` (`TurndownService`) path, and closes its `JSDOM` instances; production `TransformHtml` constructs separate `JSDOM` instances for metadata and main-content extraction plus `TurndownService`, so real production action latency is higher than the `60.5 ms` text-only baseline above.)*

---

## 3. Architectural Constraints Matrix

| # | Constraint | Current Codebase State | Recommendation |
|---|---|---|---|
| **1** | **Synchronous `BaseContentCleaner.CleanCore(): string` contract** | [`BaseContentCleaner`](../../packages/AI/Segmentation/src/generic/BaseContentCleaner.ts) defines `CleanCore(params): string` synchronously. [`SegmentStage.clean()`](../../packages/ContentPipeline/engine/src/stages/SegmentStage.ts) invokes it synchronously. | **Keep `CleanCore(): string` 100% synchronous — no breaking change or `CleanCoreAsync` needed.** Verified across all 70 corpus pages: synchronous `new Defuddle(document, { url }).parse()` from `'defuddle'` on `linkedom` produces bit-identical metrics (`0.9333` Probe F1, `70/70` OK) and runs faster (`75.5 ms` mean) than the async `defuddle/node` wrapper (`85.5 ms`). Add optional `URL?: string` to `ContentCleaningParams` (in `SegmentStage`, note [`WorkingRecordHydrator.ts:103`](../../packages/ContentPipeline/engine/src/WorkingRecordHydrator.ts) stores the URL on `record.Identity.EphemeralID`, not `record.Get('URL')`). |
| **2** | **`cheerio` vs `jsdom`/`linkedom` in `@memberjunction/ai-segmentation`** | [`packages/AI/Segmentation/package.json`](../../packages/AI/Segmentation/package.json) depends only on `cheerio` (`HtmlContentCleaner` = `10.4 ms` mean). | **Keep `cheerio` in `HtmlContentCleaner` (`'Html'`) and add `defuddle` + `linkedom` (never `jsdom`) for `'AutoHtml'`.** On `linkedom`, `defuddle` runs 5.0× faster mean / 6.1× faster p95 than `defuddle-jsdom` (`75.5 ms` / `374.5 ms` vs `376.1 ms` / `2,270.3 ms`) with identical `0.9333` Probe F1. Apply the 3 verified `linkedom` shims from `harness/adapters/js-candidates.mjs` (fragment wrapper, `URL`/`baseURI`/`documentURI`, `styleSheets = []` & `getComputedStyle` stub). |
| **3** | **Action worker-thread latency (`#5510`), selector fallback, and `ExtractMainContent` default** | [`WebPageContentAction`](../../packages/Actions/CoreActions/src/custom/web/web-page-content.action.ts) isolates [`TransformHtml`](../../packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts) inside [`WebContentWorkerHost`](../../packages/Actions/CoreActions/src/custom/web/worker/WebContentWorkerHost.ts). Today `TransformHtml` creates up to 3–4 `JSDOM` instances (`extractHtmlMetadata`, `extractMainContent`, `HtmlToText`, and line 74 for `'json'` structure) and **`ExtractMainContent` defaults to `false`** (`web-page-content.action.ts:90`, documented at `:66`; `SummarizeContentAction` omits it at `summarize-content.action.ts:189-193`). | **Keep `WebContentWorkerHost`; run synchronous `defuddle` + `linkedom` inside `TransformHtml` with the existing selector list as fallback** (whenever `defuddle` throws or yields `< 100` trimmed chars on a non-trivial body, e.g. sparse marketing pages like `prod-redis-oss`). **Default policy:** Keep `ExtractMainContent` default `false` on `WebPageContentAction` so existing non-agent callers expecting full-page HTML/Markdown do not silently lose header/nav/footer content, and explicitly pass `ExtractMainContent: true` from `SummarizeContentAction` plus document it in the action description for agents. *(Trade-off to confirm in Follow-up Issue 1: existing unit tests in `web-content-transforms.test.ts:20-21` hard-code `ExtractMainContent: false`, so flipping the action default to `true` would not break them and would immediately benefit agents calling `Get Web Page Content` without passing the flag.)* |
| **4** | **Rollout policy & chunk/embedding invalidation** | [`HtmlExtractor`](../../packages/ContentPipeline/engine/src/extractors/HtmlExtractor.ts) stores raw HTML in `MJ: Content Items.Text` and hashes raw HTML into `Checksum`. On re-segmentation, `SegmentStage.toChunk()` mints new `MJ: Content Item Chunks` (`EmbeddingStatus = 'Pending'`), `PipelineProcessor.supersededChunks()` identifies prior live chunks, `markOrphansForDeletion()` sets `DeleteStatus = 'Pending'`, and [`DeleteStage`](../../packages/ContentPipeline/engine/src/stages/DeleteStage.ts) removes old vectors. | **Two-phase opt-in rollout (zero schema changes):** Register `'AutoHtml'` alongside `'Html'` (`HtmlContentCleaner` stays untouched for sources with `IncludeSelectors`/`ExcludeSelectors`). Operators opt untuned sources in via `CleanerKey = 'AutoHtml'` and trigger targeted re-segmentation (`SegmentationStatus = 'Pending'`, keeping `ExtractionStatus = 'Complete'`) without re-fetching. |
| **5** | **Python footprint in `docker/MJAPI`** | [`docker/MJAPI/Dockerfile`](../../docker/MJAPI/Dockerfile) ships Node 24 + JRE 17 + Flyway with no Python runtime and purges `build-essential`. | **Zero Python needed.** Pure-JS `defuddle` + `linkedom` runs directly in Node 24 inside existing MJAPI images and worker threads. |
| **6** | **Metadata resolution (author/date/siteName)** | `extractHtmlMetadata()` returns `<title>`, raw `<meta>`, and `canonical` only (`0%` author/date/siteName resolution). | Preserve all existing raw `<title>`/`<meta>`/`canonical` keys when `IncludeMetadata: true` (never mutating `ExtractMainContent: false` output shape), and layer structured `<meta>` / OpenGraph / JSON-LD ahead of `defuddle`'s `author`/`published`/`site` fields without fabricating `YYYY-01-01` placeholder dates. |

---

## 4. Residual Risks & Guardrails

1. **Sparse marketing / card-grid pages (`prod-redis-oss`)**: `defuddle` stopped after the hero block (`0.0000` recall on `prod-redis-oss`). The `< 100`-char / empty fallback to `extractMainContent`'s selector cascade (`WebPageContentAction`) and keeping `HtmlContentCleaner` (`IncludeSelectors`) for curated sources mitigate this cleanly.
2. **Offline / SSRF safety & `defuddle` XSS version floor**: Synchronous `new Defuddle(document, { url }).parse()` never performs network fetches, preserving `WebPageContentAction`'s `SafeFetch` SSRF guard and offline `SegmentStage` determinism. Both follow-up implementations MUST require **`defuddle >= 0.19.1`** (harness uses `^0.19.13`) to stay past site-extractor XSS advisories [`CVE-2026-61824`](https://osv.dev/vulnerability/CVE-2026-61824) (fixed in `0.19.1`) and `CVE-2026-30830` (`< 0.9.0`), and treat `defuddle`'s HTML output as untrusted whenever `OutputType` is `'html'`.
3. **ClassFactory manifest registration**: The new `'AutoHtml'` cleaner must use `@RegisterClass(BaseContentCleaner, 'AutoHtml')`, be exported from `packages/AI/Segmentation/src/index.ts`, and appear in the `ServerBootstrap` generated class-registration manifest (`ServerBootstrapLite` does not include `@memberjunction/ai-segmentation`).
4. **Shared helper vs local setup**: `@memberjunction/core-actions` does not depend on `@memberjunction/ai-segmentation`, and their common dependencies (`@memberjunction/core`, `@memberjunction/global`) are browser-isomorphic and must not pull in DOM/extraction libraries. Keeping the ~25-line `linkedom` shim + `Defuddle` invocation + `< 100`-char fallback helper local in each server package avoids introducing a new published npm package for two callers; extract a small shared server utility if a third server caller is added later.
