# Main-Content Extraction Bake-Off Analysis

> Empirical evaluation of MemberJunction's existing HTML extraction baselines against selector-free JavaScript extractors (`@mozilla/readability` on `jsdom` and `linkedom`, `defuddle`) and Python `trafilatura` (`standard` and `favor_precision=True` modes) over the frozen 70-page benchmark corpus.

---

## 1. Benchmark Methodology & Corpus Coverage

- **Corpus**: 70 pre-fetched UTF-8 HTML snapshots (`14` per category across `association`, `news`, `documentation`, `forums`, and `product`), ranging from `4,712` bytes to `2,035,674` bytes.
- **Non-semantic coverage**: **28 pages (40.0%)** contain neither `<main>` nor `<article>` landmarks (`3` association, `0` news, `8` documentation, `9` forums, `8` product), exercising legacy table/div layouts alongside modern semantic HTML5 documents (**42 pages, 60.0%**).
- **Configured extractors (7 × 70 = 490 primary runs)**:
  1. `mj-action-baseline`: Mirrors `WebPageContentAction` (`packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`), stripping `script, style, nav, header, footer, aside`, selecting the first match among `main, article, [role="main"], .content, #content, .post, .article` with `> 100` trimmed chars, else falling back to `body.innerHTML`.
  2. `mj-html-cleaner-baseline`: Mirrors `HtmlContentCleaner` (`packages/AI/Segmentation/src/generic/HtmlContentCleaner.ts`) with default exclusions via `cheerio` (no per-site `IncludeSelectors`).
  3. `readability-jsdom`: `@mozilla/readability` (`0.6.0`) backed by `jsdom` (`26.1.0`).
  4. `readability-linkedom`: `@mozilla/readability` (`0.6.0`) backed by `linkedom` (`0.18.15`).
  5. `defuddle`: `defuddle/node` (`0.19.13`) backed by `linkedom` (`useAsync: false`).
  6. `trafilatura-standard`: Python `trafilatura` (`2.4.0`, `favor_precision=False`, `include_comments=False`).
  7. `trafilatura-precision`: Python `trafilatura` (`2.4.0`, `favor_precision=True`, `include_comments=False`).
- **Warm-up protocol**: Before timed measurement, 5 representative pages (1 per category) were executed through every JS adapter and prepended in-process to the Python `trafilatura` batch so V8 JIT, DOM parser caches, and `lxml`/`htmldate` modules reflect steady-state worker throughput rather than cold process startup.
- **Supplementary DOM engine benchmark**: `defuddle-jsdom` (`defuddle/node` on `jsdom`) was also executed across all 70 pages to isolate the DOM engine cost independent of extractor algorithm.
- **Metrics reported**:
  - **Content Recall (`mustKeepRecall`)**: Fraction of per-page ground-truth `mustKeepPhrases` present in normalized extracted text (`0.0` on failed/empty runs).
  - **Boilerplate Rejection (`boilerplateRejectionRate`)**: Fraction of per-page `boilerplatePhrases` absent from extracted text (`0.0` on failed/empty runs so empty output is never rewarded).
  - **Probe F1**: Harmonic mean of `mustKeepRecall` and `boilerplateRejectionRate`.
  - **Token Overlap / F1 vs `trafilatura-standard`**: Word-token multiset `tokenPrecisionVsRef`, `tokenRecallVsRef`, `tokenF1VsRef`, and `tokenJaccardVsRef` computed against `trafilatura-standard` output, paired with `charRatioVsRef` and `tokenRatioVsRef`.
  - **Metadata Resolution & Ground-Truth Match**: Non-empty population rate across all pages for `title`, `author`, `date`, and `siteName`, alongside accuracy (`titleMatchRate`, `authorMatchRate`, `dateMatchRate`) on pages with non-null `expectedMetadata`.
  - **Failure Rate & Latency**: Failure fraction (`success === false`) and wall-clock `mean`, `p50`, `p95`, and `max` milliseconds per page.

---

## 2. Overall Comparative Results (All 70 Pages)

### 2.1 Quality, Token Overlap & Latency

| Extractor | OK / Total | Failure Rate | Must-Keep Recall | Boilerplate Rejection | Probe F1 | Token Prec vs Ref | Token Recall vs Ref | Token F1 vs Ref | Char Ratio vs Ref | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) | Mean DOM Parse (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 70 / 70 | 0.00% | 0.9857 | 0.8357 | 0.8286 | 0.7135 | 0.9545 | 0.7735 | 3.1501 | 81.10 | 48.68 | 272.32 | 855.75 | 70.63 |
| `mj-html-cleaner-baseline` | 70 / 70 | 0.00% | **0.9929** | 0.7143 | 0.7524 | 0.6951 | **0.9625** | 0.7686 | 2.4115 | **15.66** | **6.52** | **62.70** | 272.36 | 11.31 |
| `readability-jsdom` | 70 / 70 | 0.00% | 0.8714 | 0.9357 | 0.8595 | 0.8114 | 0.8097 | 0.7847 | 1.4955 | 108.36 | 53.35 | 368.61 | 785.93 | 47.09 |
| `readability-linkedom` | 70 / 70 | 0.00% | 0.8571 | 0.9357 | 0.8452 | 0.8060 | 0.8087 | 0.7762 | 1.5309 | 27.78 | 11.04 | 113.03 | **187.29** | 7.04 |
| `defuddle` | 70 / 70 | 0.00% | 0.9500 | **0.9643** | **0.9333** | 0.7929 | 0.8847 | 0.8094 | 2.0017 | 89.55 | 52.22 | 274.35 | 717.30 | **5.52** |
| `trafilatura-standard` | 70 / 70 | 0.00% | 0.8643 | 0.9429 | 0.8667 | 1.0000 | 1.0000 | 1.0000 | 1.0000 | 82.42 | 25.03 | 353.35 | 1570.41 | 0.00 |
| `trafilatura-precision` | 65 / 70 | 7.14% | 0.8500 | 0.9071 | 0.8571 | 0.9203 | 0.8485 | 0.8686 | 0.8534 | 69.94 | 26.06 | 291.18 | 604.90 | 0.00 |

### 2.2 Metadata Resolution & Accuracy (All 70 Pages)

| Extractor | `title` Res | `author` Res | `date` Res | `siteName` Res | `title` Match | `author` Match | `date` Match | Expected Completeness |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | **100.00%** | 14.29% | 17.14% | 57.14% | **98.57%** | 26.67% | 31.25% | 0.7524 |
| `mj-html-cleaner-baseline` | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.00% | 0.0000 |
| `readability-jsdom` | **100.00%** | **47.14%** | 25.71% | 58.57% | **98.57%** | **76.67%** | 34.38% | 0.8333 |
| `readability-linkedom` | 98.57% | **47.14%** | 25.71% | 58.57% | 97.14% | **76.67%** | 34.38% | 0.8191 |
| `defuddle` | **100.00%** | 37.14% | 38.57% | **100.00%** | 94.29% | 73.33% | 50.00% | 0.8405 |
| `trafilatura-standard` | **100.00%** | 40.00% | **95.71%** | **100.00%** | 95.71% | 70.00% | **65.63%** | **0.8500** |
| `trafilatura-precision` | 92.86% | 37.14% | 88.57% | 92.86% | 88.57% | 63.33% | 59.38% | 0.8000 |

**Key overall takeaways**:
1. **Baselines keep prose by keeping everything**: `mj-action-baseline` extracts **3.15×** the characters of `trafilatura-standard` (`2.30×` tokens), and `mj-html-cleaner-baseline` extracts **2.41×** characters (`2.38×` tokens), explaining their low token precision (`0.7135` and `0.6951`) and low boilerplate rejection (`0.8357` and `0.7143`).
2. **`defuddle` achieves the highest overall Probe F1 (`0.9333`) and zero failures (`70/70`)**, combining `0.9500` must-keep recall with `0.9643` boilerplate rejection and `100%` `title` / `siteName` resolution.
3. **`readability-linkedom` delivers the best latency envelope among selector-free extractors**: `11.04 ms` p50 and `113.03 ms` p95 (with `187.29 ms` max across the entire 70-page corpus), compared to `368.61 ms` p95 for `readability-jsdom` and `353.35 ms` p95 (`1,570.41 ms` max) for `trafilatura-standard`.
4. **`trafilatura-standard` vs `trafilatura-precision`**: `favor_precision=True` reduces recall (`0.8643` → `0.8500`), lowers boilerplate rejection score (`0.9429` → `0.9071` due to empty-output penalties), and introduces a **`7.14%` (5/70) total failure rate** on discussion pages.

---

## 3. Non-Semantic Pages (Without `<main>` or `<article>`) vs Semantic Landmarks

This breakdown exposes why selector-driven baselines fail silently on legacy web pages and unconfigured sources:

| Segment | Extractor | Pages | Fail Rate | Must-Keep Recall | Boilerplate Rejection | Probe F1 | Token F1 vs Ref | `title` Res | `author` Res | `date` Res | `siteName` Res | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `no_landmark` | `mj-action-baseline` | 28 | 0.00% | 0.9643 | **0.6071** | **0.5833** | 0.7414 | 1.0000 | 0.0714 | 0.1786 | 0.3214 | 95.45 | 24.41 | 603.44 | 855.75 |
| `no_landmark` | `mj-html-cleaner-baseline` | 28 | 0.00% | **0.9821** | **0.5179** | **0.5595** | 0.7818 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | **12.57** | **2.95** | **63.97** | **131.57** |
| `no_landmark` | `readability-jsdom` | 28 | 0.00% | 0.9107 | 0.9107 | 0.8691 | 0.7640 | 1.0000 | 0.2857 | 0.1786 | 0.3214 | 138.36 | 28.26 | 743.64 | 785.93 |
| `no_landmark` | `readability-linkedom` | 28 | 0.00% | 0.9107 | 0.9107 | 0.8691 | 0.7641 | 0.9643 | 0.2857 | 0.1786 | 0.3214 | 34.78 | 6.34 | 179.34 | 187.29 |
| `no_landmark` | `defuddle` | 28 | 0.00% | 0.9286 | **0.9286** | **0.8929** | 0.8206 | 1.0000 | 0.2857 | 0.2857 | **1.0000** | 92.63 | 25.85 | 480.80 | 717.30 |
| `no_landmark` | `trafilatura-standard` | 28 | 0.00% | 0.8214 | 0.9107 | 0.8214 | 1.0000 | 1.0000 | 0.2500 | **0.8929** | **1.0000** | 84.51 | 16.02 | 353.35 | 631.11 |
| `no_landmark` | `trafilatura-precision` | 28 | **10.71%** | 0.8036 | 0.8571 | 0.8095 | 0.8242 | 0.8929 | 0.2500 | 0.7857 | 0.8929 | 94.59 | 18.04 | 404.89 | 604.90 |
| `semantic_landmark` | `mj-action-baseline` | 42 | 0.00% | **1.0000** | **0.9881** | **0.9921** | 0.7949 | 1.0000 | 0.1905 | 0.1667 | 0.7381 | 71.53 | 52.26 | 173.98 | 440.48 |
| `semantic_landmark` | `mj-html-cleaner-baseline` | 42 | 0.00% | **1.0000** | 0.8452 | 0.8810 | 0.7598 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | **17.71** | **8.68** | **39.84** | 272.36 |
| `semantic_landmark` | `readability-jsdom` | 42 | 0.00% | 0.8452 | 0.9524 | 0.8532 | 0.7985 | 1.0000 | **0.5952** | 0.3095 | 0.7619 | 88.35 | 59.82 | 290.12 | 368.61 |
| `semantic_landmark` | `readability-linkedom` | 42 | 0.00% | 0.8214 | 0.9524 | 0.8294 | 0.7843 | 1.0000 | **0.5952** | 0.3095 | 0.7619 | 23.12 | 14.80 | 58.26 | **128.80** |
| `semantic_landmark` | `defuddle` | 42 | 0.00% | 0.9643 | **0.9881** | 0.9603 | 0.8019 | 1.0000 | 0.4286 | 0.4524 | **1.0000** | 87.49 | 66.34 | 252.25 | 334.61 |
| `semantic_landmark` | `trafilatura-standard` | 42 | 0.00% | 0.8929 | 0.9643 | 0.8968 | 1.0000 | 1.0000 | 0.5000 | **1.0000** | **1.0000** | 81.02 | 25.28 | 96.65 | 1570.41 |
| `semantic_landmark` | `trafilatura-precision` | 42 | 4.76% | 0.8810 | 0.9405 | 0.8889 | 0.8982 | 0.9524 | 0.4524 | 0.9524 | 0.9524 | 53.50 | 26.06 | 149.56 | 435.76 |

**Diagnosis of the landmark cliff**:
- When `<main>` or `<article>` is present, `mj-action-baseline` isolates that element directly (`0.9921` Probe F1), though it still passes through nested promo cards, newsletter rails, and share widgets inside `<main>` (leading to `3.39×` char ratio vs `trafilatura-standard`).
- When `<main>` and `<article>` are **absent** (`28` pages), `mj-action-baseline` either falls back to `body.innerHTML` (leaking top navbars, cookie banners, and footers — dropping boilerplate rejection by **38.1 percentage points** from `0.9881` to **`0.6071`**) or hits a false `.content`/`#content` sub-container (`docs-git-commit`, `466` chars).
- Selector-free algorithms (`defuddle` at `0.8929` F1, `readability-*` at `0.8691` F1) maintain >0.91 boilerplate rejection even with zero landmarks.

---

## 4. Per-Category Breakdown

Full metrics are persisted in [`summary-by-category.csv`](./summary-by-category.csv); condensed per-vertical comparisons appear below (`14` pages per category).

### 4.1 `association` (14 pages, 3 non-semantic)

| Extractor | Fail Rate | Recall | BP Reject | Probe F1 | Token F1 vs Ref | `title` / `siteName` Res | Mean (ms) | p50 (ms) | p95 / Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 0.00% | **1.0000** | 0.9286 | 0.9286 | 0.9323 | 1.0000 / 0.5714 | 30.00 | 23.80 | 57.58 |
| `mj-html-cleaner-baseline` | 0.00% | **1.0000** | 0.6429 | 0.6667 | 0.8868 | 0.0000 / 0.0000 | **4.82** | **3.73** | **11.29** |
| `readability-jsdom` | 0.00% | 0.8571 | 0.9643 | 0.8810 | 0.8638 | 1.0000 / 0.5714 | 46.26 | 30.58 | 136.56 |
| `readability-linkedom` | 0.00% | 0.8571 | 0.9643 | 0.8810 | 0.8638 | 1.0000 / 0.5714 | 11.17 | 7.79 | 35.43 |
| `defuddle` | 0.00% | 0.9643 | 0.9286 | 0.9048 | 0.9283 | **1.0000 / 1.0000** | 49.16 | 35.49 | 101.96 |
| `trafilatura-standard` | 0.00% | 0.9643 | **1.0000** | **0.9762** | 1.0000 | **1.0000 / 1.0000** | 24.32 | 18.76 | 48.50 |
| `trafilatura-precision` | 0.00% | 0.9643 | **1.0000** | **0.9762** | 0.9788 | **1.0000 / 1.0000** | 25.95 | 19.94 | 69.91 |

### 4.2 `news` (14 pages, 0 non-semantic)

| Extractor | Fail Rate | Recall | BP Reject | Probe F1 | Token F1 vs Ref | `author` / `date` Match | Mean (ms) | p50 (ms) | p95 / Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 0.7883 | 0.0769 / 0.4286 | 69.74 | 53.44 | 163.50 |
| `mj-html-cleaner-baseline` | 0.00% | **1.0000** | 0.8929 | 0.9286 | 0.7515 | 0.0000 / 0.0000 | **11.54** | **9.78** | **23.01** |
| `readability-jsdom` | 0.00% | 0.9286 | **1.0000** | 0.9286 | 0.9415 | 0.9231 / 0.5000 | 69.34 | 58.71 | 151.92 |
| `readability-linkedom` | 0.00% | 0.9286 | **1.0000** | 0.9286 | 0.9415 | 0.9231 / 0.5000 | 13.69 | 11.52 | 24.27 |
| `defuddle` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 0.8979 | 0.7692 / **0.6429** | 86.25 | 91.00 | 192.30 |
| `trafilatura-standard` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 1.0000 | **1.0000 / 0.6429** | 20.33 | 19.63 | 29.60 |
| `trafilatura-precision` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 0.9966 | **1.0000 / 0.6429** | 23.40 | 21.14 | 39.03 |

### 4.3 `documentation` (14 pages, 8 non-semantic)

| Extractor | Fail Rate | Recall | BP Reject | Probe F1 | Token F1 vs Ref | `title` / `siteName` Res | Mean (ms) | p50 (ms) | p95 / Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 0.00% | 0.9286 | 0.8571 | 0.7857 | 0.8866 | 1.0000 / 0.4286 | 173.37 | 78.31 | 855.75 |
| `mj-html-cleaner-baseline` | 0.00% | **1.0000** | 0.6429 | 0.6905 | 0.9608 | 0.0000 / 0.0000 | **26.15** | **12.05** | **131.57** |
| `readability-jsdom` | 0.00% | 0.9286 | 0.9286 | 0.8810 | 0.9445 | 1.0000 / 0.4286 | 200.68 | 104.11 | 785.93 |
| `readability-linkedom` | 0.00% | 0.9286 | 0.9286 | 0.8810 | 0.9051 | 0.9286 / 0.4286 | 50.48 | 31.30 | 179.34 |
| `defuddle` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 0.9707 | **1.0000 / 1.0000** | 194.77 | 125.73 | 717.30 |
| `trafilatura-standard` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 1.0000 | **1.0000 / 1.0000** | 122.65 | 79.12 | 631.11 |
| `trafilatura-precision` | 0.00% | **1.0000** | **1.0000** | **1.0000** | 0.9863 | **1.0000 / 1.0000** | 129.27 | 96.45 | 604.90 |

### 4.4 `forums` (14 pages, 9 non-semantic)

| Extractor | Fail Rate | Recall | BP Reject | Probe F1 | Token F1 vs Ref | `author` / `date` Res | Mean (ms) | p50 (ms) | p95 / Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 0.00% | **1.0000** | 0.6429 | 0.6429 | 0.5314 | 0.2143 / 0.2143 | 43.44 | 16.88 | 129.64 |
| `mj-html-cleaner-baseline` | 0.00% | 0.9643 | 0.6786 | 0.6905 | 0.5282 | 0.0000 / 0.0000 | **4.93** | **1.62** | **18.90** |
| `readability-jsdom` | 0.00% | 0.8571 | 0.9286 | 0.8333 | 0.4531 | 0.5714 / 0.2857 | 144.67 | 25.74 | 645.37 |
| `readability-linkedom` | 0.00% | 0.7857 | 0.9286 | 0.7619 | 0.4498 | 0.5714 / 0.2857 | 36.27 | 5.46 | 187.29 |
| `defuddle` | 0.00% | 0.9643 | **1.0000** | **0.9762** | 0.5303 | **0.6429** / 0.7143 | 22.64 | 19.89 | 45.14 |
| `trafilatura-standard` | 0.00% | 0.5000 | 0.8214 | 0.5238 | 1.0000 | 0.5000 / **1.0000** | 37.22 | 7.60 | 120.35 |
| `trafilatura-precision` | **35.71%** | 0.5000 | 0.6429 | 0.5238 | 0.6071 | 0.3571 / 0.6429 | 50.80 | 15.33 | 177.47 |

### 4.5 `product` (14 pages, 8 non-semantic)

| Extractor | Fail Rate | Recall | BP Reject | Probe F1 | Token F1 vs Ref | `title` / `siteName` Res | Mean (ms) | p50 (ms) | p95 / Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `mj-action-baseline` | 0.00% | **1.0000** | 0.7500 | 0.7857 | 0.7288 | 1.0000 / 0.4286 | 88.92 | 29.85 | 440.48 |
| `mj-html-cleaner-baseline` | 0.00% | **1.0000** | 0.7143 | 0.7857 | 0.7156 | 0.0000 / 0.0000 | 30.83 | **5.99** | 272.36 |
| `readability-jsdom` | 0.00% | 0.7857 | 0.8571 | 0.7738 | 0.7206 | 1.0000 / 0.4286 | 80.83 | 36.60 | 290.12 |
| `readability-linkedom` | 0.00% | 0.7857 | 0.8571 | 0.7738 | 0.7209 | 1.0000 / 0.4286 | **27.31** | 8.86 | **107.01** |
| `defuddle` | 0.00% | 0.8214 | **0.8929** | 0.7857 | 0.7197 | **1.0000 / 1.0000** | 94.91 | 57.75 | 263.21 |
| `trafilatura-standard` | 0.00% | 0.8571 | **0.8929** | **0.8333** | 1.0000 | **1.0000 / 1.0000** | 207.57 | 54.88 | 1570.41 |
| `trafilatura-precision` | 0.00% | 0.7857 | **0.8929** | 0.7857 | 0.7741 | **1.0000 / 1.0000** | 120.27 | 48.09 | 435.76 |

---

## 5. `jsdom` vs `linkedom` Latency, Fidelity, Memory & Footprint Tradeoffs

| Extractor + DOM Engine | Probe F1 | Token F1 vs Ref | Mean (ms) | p50 (ms) | p95 (ms) | Max (ms) | Mean DOM Parse (ms) | Transitive Closure |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `readability-jsdom` | 0.8595 | 0.7847 | 108.36 | 53.35 | 368.61 | 785.93 | 47.09 | 40 pkgs / 16,792 KB |
| `readability-linkedom` | 0.8452 | 0.7762 | **27.78** | **11.04** | **113.03** | **187.29** | 7.04 | 15 pkgs / 9,120 KB |
| `defuddle` (`linkedom`) | **0.9333** | **0.8094** | 89.55 | 52.22 | 274.35 | 717.30 | **5.52** | 4 direct + `linkedom` |
| `defuddle-jsdom` (`jsdom`) | **0.9333** | 0.8093 | 422.82 | 213.62 | **1438.68** | **6238.20** | 44.79 | 4 direct + `jsdom` |

**Concrete findings on DOM engines & MJ worker-thread constraints**:
1. **Latency & worker-thread impact (`WebContentWorkerHost`, MJ #5510)**:
   - `jsdom` accounts for `43.5%` of `readability-jsdom` total time (`47.09 ms` of `108.36 ms` mean) and causes `defuddle-jsdom` to hit **`1,438.68 ms` p95 and `6,238.20 ms` max** — exceeding the `1.4 s` event-loop stall profile documented in `packages/Actions/CoreActions/src/custom/web/web-content-transforms.ts`.
   - Switching `defuddle` to `linkedom` produces **identical quality (`0.9333` Probe F1, `0.8094` vs `0.8093` Token F1)** while cutting mean latency by **4.72×** (`422.82 ms` → `89.55 ms`) and max latency by **8.70×** (`6,238.20 ms` → `717.30 ms`).
   - `readability-linkedom` cuts mean latency by **3.90×** (`108.36 ms` → `27.78 ms`) and p95 by **3.26×** (`368.61 ms` → `113.03 ms`, `187.29 ms` max) with no page exceeding `200 ms`.
2. **Fidelity divergence (`readability-jsdom` vs `readability-linkedom`)**:
   - Across `59 / 70` pages, `readability-jsdom` and `readability-linkedom` returned byte-identical character lengths and identical probe scores.
   - Minor whitespace/attribute normalization differences (`1–147` chars, identical probe recall) appeared on `8` pages (`news-infoq-cloudflare`, `docs-ts-everyday-types`, `docs-pg-select`, `docs-sqlite-select`, `docs-sqlite-wal`, `docs-go-effective`, `forum-gnu-bash-list`, `prod-sqlite-support`).
   - Three material divergences occurred:
     - **`forum-gh-node-issue`**: `readability-jsdom` isolated the PR body (`2,063` chars, `1.0000` recall), whereas `readability-linkedom` selected GitHub's timeline activity feed (`1,638` chars, `0.0000` recall).
     - **`docs-mdn-html`**: `readability-jsdom` extracted `6,817` chars (`0.9972` Token F1 vs `trafilatura`), whereas `readability-linkedom` retained `24,150` chars (`0.4459` Token F1) including extra reference tables.
     - **`docs-nodejs-events`**: `readability-jsdom` resolved `title = "Events | Node.js v26.15.0 Documentation"`, whereas `readability-linkedom` returned `title = null` (identical body text at `64,754` vs `64,761` chars).
3. **Install footprint & runtime memory**:
   - Transitive dependency closures on disk: `jsdom` = **39 packages / 16,604 KB**, `cheerio` = **21 packages / 9,232 KB**, `linkedom` = **14 packages / 8,932 KB**, `defuddle` = **4 packages / 4,472 KB**, `@mozilla/readability` = **1 package / 188 KB** (zero runtime dependencies). By contrast, the Python `trafilatura` virtualenv requires **13 packages / 36,432 KB** plus a separate Python runtime/sidecar process.
   - Memory delta across the combined 70-page Node sweep (including `jsdom` DOM builds): RSS grew from `501.84 MB` to `3,002.22 MB` (`heapUsed`: `242.64 MB` → `2,649.05 MB`), reinforcing why heavy DOM parsing must remain isolated in `WebContentWorkerHost` and why `linkedom` reduces GC pressure.

---

## 6. Metadata Resolution & Reliability

- **`mj-html-cleaner-baseline`** performs text cleaning only (`0%` across all metadata fields).
- **`siteName`**: `defuddle` and `trafilatura-standard` achieve **`100.00%`** resolution across all 70 pages by falling back cleanly from `og:site_name` / `application-name` to hostname attribution (e.g., `sqlite.org`, `git-scm.com`). `mj-action-baseline` (`57.14%`) and `readability-*` (`58.57%`) return `null` whenever `og:site_name` is absent.
- **`author`**: `readability-jsdom` and `readability-linkedom` deliver the highest ground-truth `authorMatchRate` (**`76.67%`** overall, **`95.00%`** on semantic pages). All JS extractors occasionally capture false-positive bylines when CSS classes or CLI flags match author heuristics (e.g., `readability` extracted `author: "--reset-author"` on `docs-git-commit` and `"Author fast-loading HTML pages"` on `docs-mdn-html`).
- **`date` (`htmldate` caveat)**: `trafilatura-standard` resolves a `date` on **`95.71%`** of pages, but its ground-truth `dateMatchRate` is **`65.63%`** — inspection shows `htmldate` synthesizes `YYYY-01-01` or `2000-01-01` fallback dates from copyright notices or missing date headers (e.g., `date: "2026-01-01"` on `assoc-owasp-about` and `date: "2000-01-01"` on `prod-posthog-analytics`, both of which have `publishedDate: null`). `defuddle` resolves dates conservatively (`38.57%` resolution, `50.00%` match rate) without fabricating `2000-01-01` placeholders.

---

## 7. Qualitative Kept-vs-Dropped Diff Samples

### Sample 1: `docs-git-commit` (`documentation`, no `<main>`, no `<article>` — Selector Trap)
- **URL**: `https://git-scm.com/docs/git-commit`
- **`mj-action-baseline`** (`matchedSelector: ".content"`, `466` chars, `0.0000` recall):
  - **Kept**: Only the synopsis box: `"git commit [-a | --interactive | --patch] [-s] [-v] ... [--] [<pathspec>…​]"`
  - **Dropped**: The entire `DESCRIPTION` (`"Create a new commit containing the current contents of the index..."`) and all `OPTIONS`/`FILES` sections because an inner `.content` wrapper matched `> 100` chars first.
- **`mj-html-cleaner-baseline`** (`29,452` chars, `1.0000` recall):
  - **Kept**: Full man-page prose plus leading UI navigation: `"English ▾ English Español Français ... Topics ▾ Setup and Config git config help bugreport ..."`
- **`readability-jsdom` / `readability-linkedom`** (`13,446` chars, `0.0000` recall):
  - **Kept**: Only the `<dl>` option definitions starting at `"-a --all Automatically stage files..."` (and misparsed `author: "--reset-author"`).
  - **Dropped**: `NAME`, `SYNOPSIS`, and `DESCRIPTION` paragraphs above the `<dl>`.
- **`defuddle`** (`26,573` chars, `1.0000` recall, `1.0000` BP rejection, `0.9505` Token F1):
  - **Kept**: `"git-commit last updated in 2.55.0 NAME git-commit - Record changes to the repository SYNOPSIS ... DESCRIPTION Create a new commit containing the current contents of the index..."` through `FILES`.
  - **Dropped**: Language dropdown, left topic sidebar, version-diff history table, and footer.
- **`trafilatura-standard`** (`28,204` chars, `1.0000` recall):
  - **Kept**: Body prose plus leaked sidebar/changelog header (`"Setup and Config Getting and Creating Projects ... - 2.55.1 → 2.56.1 no changes - 2.55.0 2026-06-29..."`).

### Sample 2: `docs-sqlite-select` (`documentation`, no `<main>`, no `<article>` — Legacy Table/Div Layout)
- **URL**: `https://www.sqlite.org/lang_select.html`
- **`mj-action-baseline`** (`matchedSelector: null` → `body` fallback, `68,485` chars, `0.0000` BP rejection, `855.75 ms`):
  - **Kept (leaked)**: `"Small. Fast. Reliable.Choose any three. Home Menu About Documentation Download License Support Purchase Search ..."` and repeated submenu bar (`"About Documentation Download Support Purchase Search Documentation Search"`).
- **`mj-html-cleaner-baseline`** (`38,171` chars, `0.5000` BP rejection):
  - **Kept (leaked)**: Top tagline and nav link row (`"Small. Fast. Reliable. Choose any three. Home Menu About Documentation Download License Support Purchase Search"`).
- **`readability-jsdom` / `readability-linkedom`** (`35,686` / `35,689` chars, `1.0000` recall, `1.0000` BP rejection, `0.9805` Token F1):
  - **Kept**: Starts cleanly at `"SELECT Table Of Contents 1. Overview select-stmt: The SELECT statement is used to query the database..."`.
  - **Dropped**: Tagline banner and entire top navigation/search bar.
- **`defuddle`** (`35,776` chars, `1.0000` recall, `1.0000` BP rejection, `0.9598` Token F1):
  - **Kept**: Clean TOC and prose; retained the 6-word tagline `"Small. Fast. Reliable. Choose any three."` while dropping the navigation menu (`"Home Menu About Documentation..."`).
- **`trafilatura-standard`** (`33,177` chars, `1.0000` recall, `1.0000` BP rejection):
  - **Kept**: Jumps straight to `"The SELECT statement is used to query the database..."` (dropping both nav chrome and TOC header).

### Sample 3: `forum-hn-50875702` (`forums`, no `<main>`, no `<article>` — Nested Table Thread & `trafilatura` Failure)
- **URL**: `https://news.ycombinator.com/item?id=50875702`
- **`mj-action-baseline`** (`38,314` chars, `0.0000` BP rejection) & **`mj-html-cleaner-baseline`** (`37,168` chars, `0.0000` BP rejection):
  - **Kept (leaked)**: Full HN header (`"Hacker Newsnew | past | comments | ask | show | jobs | submitlogin"`) and footer (`"Consider applying for YC's Spring 2027 batch! ... Guidelines | FAQ | Lists | API | Security | Legal | Apply to YC | Contact Search:"`).
- **`defuddle`** (`35,176` chars, `1.0000` recall, `1.0000` BP rejection, `30.71 ms`):
  - **Kept**: Story URL, formatted comments with author & date (`"mrbuttons454 · 2026-12-13 Someone I work with had a family member fall for a phishing scam..."`), and resolved `author: "sandebert"`, `siteName: "Hacker News"`.
  - **Dropped**: Top HN navbar, upvote/reply chrome, and bottom YC/footer links.
- **`readability-linkedom`** (`29,848` chars, `1.0000` recall, `1.0000` BP rejection, `187.29 ms`):
  - **Kept**: Comment prose cleanly without header/footer chrome; dropped comment author/timestamp metadata headers.
- **`trafilatura-standard`** (`5,196` chars, `0.0000` recall, `0.5000` BP rejection):
  - **Kept**: Only the HN chrome + collapsed comment metadata links (`"mrbuttons454 1 hour ago | next [–] CobaltFire 1 hour ago | parent | next..."`) and leaked footer `"Guidelines | FAQ | Lists..."`.
  - **Dropped**: Almost every actual comment paragraph (`include_comments=False` + table-density heuristic stripped the entire discussion).
- **`trafilatura-precision`** (`0` chars, **`success: false`**, `error: "Trafilatura returned empty content"`):
  - **Dropped**: 100% of page content.

### Sample 4: `prod-videolan-vlc` (`product`, no `<main>`, no `<article>` — Product Chrome vs Legal Footer)
- **URL**: `https://www.videolan.org/vlc/`
- **`mj-action-baseline`** (`10,517` chars) & **`mj-html-cleaner-baseline`** (`4,633` chars, both `0.5000` BP rejection):
  - **Kept (leaked)**: Bottom attribution (`"Design by Made By Argon. Some icons are licensed under the CC BY-SA 3.0+."`).
- **`readability-linkedom`** (`1,245` chars, `0.5000` recall, `1.0000` BP rejection) & **`defuddle`** (`1,491` chars, `0.5000` recall, `1.0000` BP rejection):
  - **Kept**: `"VLC is a free and open source cross-platform multimedia player..."`, feature bullets (`Plays everything`, `Plays most codecs`, `Runs on all platforms`), and download list (`defuddle`).
  - **Dropped**: Top navigation (`"Toggle navigation VideoLAN Team & Organization"`), footer design credit (`"Design by Made By Argon"`), AND the bottom trademark notice (`"VideoLAN, VLC, VLC media player and x264 are trademarks..."`).
- **`trafilatura-precision`** (`320` chars, `0.5000` recall, `1.0000` BP rejection):
  - **Kept**: Only the 2-sentence hero intro (`"VLC is a free and open source cross-platform multimedia player..."`), dropping feature lists and platform download links.

### Sample 5: `prod-posthog-analytics` (`product`, `<article>` present — Noisy Cookie/CTA/Marketing Chrome)
- **URL**: `https://posthog.com/product-analytics`
- **All extractors** (`0.5000` BP rejection): Retained `"Get started – free No credit card required. You get the first 1,000,000 events free every month..."` because the CTA banner sits inside `<article>`.
- **`mj-html-cleaner-baseline`** (`7,841` chars): Also leaked top navigation (`"ProductsPricingDocsCommunityCompanyMore"`) because the menu resides outside `<nav>` in a generic header container.
- **`readability-jsdom` / `readability-linkedom`** (`1,277` chars, `0.5000` recall):
  - **Dropped**: Mid-page interactive feature tab content (`"Find where people drop off across a series of actions – then jump from any step into the matching session recordings"`), keeping only the top intro and bottom CTA block.
- **`defuddle`** (`6,145` chars, `1.0000` recall) & **`trafilatura-standard`** (`2,665` chars, `1.0000` recall):
  - **Kept**: Both hero and feature-tab explanations while dropping top mega-menu chrome (`"HomeMCPSelf-drivingPricingDocsDemo"`).

### Sample 6: `assoc-owasp-about` (`association`, `<main>` present — Readability Collapse to Copyright Footer)
- **URL**: `https://owasp.org/about`
- **`readability-jsdom` & `readability-linkedom`** (`277` chars, `0.0000` recall, `0.5000` BP rejection, `0.1155` Token F1):
  - **Kept (collapsed)**: Only the bottom trademark paragraph: `"OWASP, the OWASP logo, and Global AppSec are registered trademarks ... © 2026, OWASP Foundation Inc. All rights reserved."`
  - **Dropped**: Every `mustKeepPhrase` and all main organizational prose inside `<main>` (modern Tailwind/React card grid had low per-node link/text density compared to the single long trademark `<p>`).
- **`defuddle`** (`3,331` chars, `1.0000` recall, `1.0000` BP rejection) & **`trafilatura-standard`** (`2,205` chars, `1.0000` recall, `1.0000` BP rejection):
  - **Kept**: Full organizational mission, history (`"December 1st, 2001"`), and impact statistics while dropping trademark footer boilerplate.

### Sample 7: `news-ars-vmware` (`news`, `<main>` + `<article>` present — Readability Lead Truncation)
- **URL**: `https://arstechnica.com/information-technology/2026/12/vmware-now-requires-entitlement-verified-logins-to-access-support-articles/`
- **`mj-action-baseline`** (`6,706` chars, `0.5482` Token F1) & **`mj-html-cleaner-baseline`** (`4,231` chars, `0.5536` Token F1):
  - **Kept (leaked)**: Story font-settings widget (`"Text settings Story text Size Small Standard Large..."`) and "Next story / Trending" sidebar list (`"1. Trump FCC repeal... 2. Voyager 1..."`).
- **`readability-jsdom` / `readability-linkedom`** (`1,588` chars, `0.0000` recall, `0.3478` Token F1):
  - **Dropped**: Opening 3 lead paragraphs (`"Broadcom is limiting access to VMware Knowledge Base (KB) articles..."` and `"For decades, VMware KB has served as a centralized repository..."`), starting mid-article at `"Limiting access to support articles, however, could complicate troubleshooting..."`.
- **`defuddle`** (`3,492` chars, `1.0000` recall, `1.0000` BP rejection):
  - **Kept**: Complete article prose plus image caption credit (`"Credit: Bildagentur-online/Schoening/..."`) and quoted Reddit user reaction at the tail.
- **`trafilatura-standard` / `trafilatura-precision`** (`1,734` chars, `1.0000` recall, `1.0000` BP rejection):
  - **Kept**: Clean lead and body prose without photo credit or UI widgets (stopped before the embedded Reddit quote block).

### Sample 8: `forum-gh-node-issue` (`forums`, `<main>` present — `jsdom` vs `linkedom` Divergence)
- **URL**: `https://github.com/nodejs/node/pull/50000`
- **`readability-jsdom`** (`2,063` chars, `1.0000` recall, `364.60 ms`):
  - **Kept**: Dependabot PR description (`"Bumps actions/upload-artifact from 3.1.2 to 3.1.3... Dependabot will resolve any conflicts with this PR as long as you don't alter it yourself"`).
- **`readability-linkedom`** (`1,638` chars, `0.0000` recall, `36.80 ms`):
  - **Kept**: Only GitHub PR timeline events and Unicode warning banner (`"Bot added the dependencies PRs... bnb approved these changes... targos pushed a commit... This file contains hidden or bidirectional Unicode text..."`).
  - **Dropped**: The entire PR body because `linkedom` node cloning/scoring ranked the timeline container above the PR comment body.
- **`defuddle`** (`2,203` chars, `1.0000` recall, `1.0000` BP rejection, `21.45 ms`):
  - **Kept**: Full Dependabot PR description plus review/merge comments (`"Comments nodejs-github-bot · 2023-10-01..."`) with zero navigation or suggestion-editor chrome.
- **`trafilatura-standard` / `trafilatura-precision`** (`5,509` / `3,523` chars, `0.0000` recall):
  - **Dropped**: Truncated/collapsed the Dependabot markdown details/summary block and kept GitHub's inline suggestion widget notice (`"Suggestions cannot be applied from pending reviews..."`).

### Sample 9: `prod-redis-oss` (`product`, `<main>` present — `defuddle` Miss)
- **URL**: `https://redis.io/open-source/`
- **`defuddle`** (`942` chars, `0.0000` recall):
  - **Kept**: Hero pricing block (`"Redis 8.12 is free. Seriously... Always $0/month..."`) and comparison bullet summary.
  - **Dropped**: Lower feature cards containing `"Upgrade to Redis 8.4 to use the new FT.HYBRID command..."` and `"Multi-threaded I/O handling for distributed queries yields up to 4.7x higher throughput"`.
- **`readability-jsdom` / `readability-linkedom`** (`2,129` chars, `1.0000` recall) & **`trafilatura-standard` / `trafilatura-precision`** (`1,521` / `1,365` chars, `1.0000` recall):
  - **Kept**: Both the hero pricing overview and the technical feature cards.

---

## 8. Failure & Empty-Output Catalog

### 8.1 Hard Extraction Failures (`success: false`)

Across all `490` `(page, extractor)` runs, **5 hard failures (1.02% overall)** occurred — **all 5 from `trafilatura-precision` (`favor_precision=True`) on `forums` pages**:

| Page ID | Category | Landmarks (`<main>` / `<article>`) | Size (bytes) | Extractor | Elapsed (ms) | Error | Root Cause |
| --- | --- | --- | ---: | --- | ---: | --- | --- |
| `forum-hn-50875702` | `forums` | `false` / `false` | 154,662 | `trafilatura-precision` | 167.78 | `Trafilatura returned empty content` | Nested Hacker News `<table>` comment layout + `include_comments=False` + strict `favor_precision=True` pruning removes all candidate blocks. |
| `forum-hn-50876644` | `forums` | `false` / `false` | 86,102 | `trafilatura-precision` | 177.47 | `Trafilatura returned empty content` | Same Hacker News nested table + comment pruning behavior (`trafilatura-standard` drops to nav/metadata links only). |
| `forum-hn-50875205` | `forums` | `false` / `false` | 82,028 | `trafilatura-precision` | 152.39 | `Trafilatura returned empty content` | Same Hacker News nested table + comment pruning behavior. |
| `forum-lobsters-rust` | `forums` | `true` / `false` | 23,027 | `trafilatura-precision` | 21.01 | `Trafilatura returned empty content` | Lobsters link-post has no article body; with `include_comments=False` and `favor_precision=True`, only short comment blocks remain and fall below threshold. |
| `forum-lobsters-realloc` | `forums` | `true` / `false` | 17,364 | `trafilatura-precision` | 17.59 | `Trafilatura returned empty content` | Same Lobsters link-post + comment suppression under `favor_precision=True`. |

### 8.2 Soft Failures (`mustKeepRecall === 0` or `boilerplateRejectionRate === 0` on `success: true`)

- **Total recall collapse (`mustKeepRecall === 0` despite `success: true`)**:
  - `mj-action-baseline`: `1` page (`docs-git-commit` — matched `.content` synopsis stub of `466` chars).
  - `readability-jsdom`: `4` pages (`assoc-owasp-about` [footer collapse], `news-ars-vmware` [lead cut], `docs-git-commit` [options-only cut], `forum-lobsters-realloc` [partial thread]).
  - `readability-linkedom`: `5` pages (same 4 as `jsdom` plus `forum-gh-node-issue` timeline divergence).
  - `defuddle`: `1` page (`prod-redis-oss`, stopped after hero/comparison section).
  - `trafilatura-standard`: `7` pages (`forum-hn-50875702`, `forum-hn-50876644`, `forum-hn-50875205`, `forum-lobsters-rust`, `forum-lobsters-realloc`, `forum-gh-node-issue`, `prod-ffmpeg-about`).
  - `trafilatura-precision`: `2` successful pages (`forum-gh-node-issue`, `prod-ffmpeg-about`) plus the `5` hard failures above (`7` pages with `0.0000` recall total).
- **Complete boilerplate leak (`boilerplateRejectionRate === 0`)**:
  - `mj-action-baseline`: `10` pages (`assoc-unicode-consortium`, `docs-sqlite-select`, `docs-sqlite-wal`, `forum-hn-50875702`, `forum-hn-50876644`, `forum-hn-50875205`, `forum-gnu-emacs-list`, `forum-gnu-bash-list`, `prod-sqlite-support`, `prod-7zip` — all 10 are non-semantic pages without `<main>`/`<article>`).
  - `mj-html-cleaner-baseline`: `11` pages (`assoc-ietf-rfc8259`, `assoc-unicode-consortium`, `assoc-eff-about`, `assoc-debian-about`, `docs-nodejs-events`, `docs-python-json`, `docs-rust-ownership`, `forum-hn-50875702`, `forum-hn-50876644`, `forum-hn-50875205`, `prod-7zip`).
  - `defuddle`: `1` page (`assoc-unicode-consortium`, which had 1 boilerplate probe matched inside its extracted body).
  - `readability-jsdom`, `readability-linkedom`, `trafilatura-standard`, `trafilatura-precision`: `0` pages with `boilerplateRejectionRate === 0` among successful runs.

---

## 9. Reproducibility

Verify the frozen corpus, isolated extractor adapters, and compiled result matrix/CSVs/analysis:

```bash
node --test .mj/specs/mj-6995-main-content-extraction/corpus/validate-corpus.test.mjs
node --test .mj/specs/mj-6995-main-content-extraction/harness/extractors.test.mjs
node --test .mj/specs/mj-6995-main-content-extraction/results/validate-results.test.mjs
```
